import { BrioMesh, type BrioMorphTarget } from "../assets/BrioMesh";

/** What the engine measures of a morph target on its first use. */
interface MorphReach {
    /** Vertices the target moves or turns: a smile leaves most of a head alone. */
    vertices: Uint32Array;
    /** The longest way a vertex goes at weight `1`. */
    distance: number;
}

const reaches = new WeakMap<BrioMorphTarget, MorphReach>();

function reachOf(target: BrioMorphTarget): MorphReach {
    let reach = reaches.get(target);
    if (reach) return reach;
    const { positions: p, normals: n } = target;
    const vertices: number[] = [];
    let squared = 0;
    for (let i = 0; i < p.length; i += 3) {
        const d = p[i] * p[i] + p[i + 1] * p[i + 1] + p[i + 2] * p[i + 2];
        const turns = n !== undefined && (n[i] !== 0 || n[i + 1] !== 0 || n[i + 2] !== 0);
        if (d === 0 && !turns) continue;
        vertices.push(i / 3);
        squared = Math.max(squared, d);
    }
    reach = { vertices: Uint32Array.from(vertices), distance: Math.sqrt(squared) };
    reaches.set(target, reach);
    return reach;
}

/** The shape one object gives to one mesh. */
interface MorphedMesh {
    /** Copy with vertices of its own, made when a weight is first other than `0`. */
    mesh: BrioMesh | undefined;
    /** What the copy was made from. */
    targets: readonly BrioMorphTarget[];
    sourceVersion: number;
    version: number;
    /** Slot of the weight of each target, `-1` for a target without one. */
    slots: Int32Array;
    slotCount: number;
    /** Whether some target changes the shape. */
    active: boolean;
    /** Vertices that differ from the source: from `start` up to `end`. */
    start: number;
    end: number;
    /** The longest way a vertex can be from its place in the source, in an array so that writing it allocates nothing. */
    reach: Float64Array;
}

/**
 * Weights of the morph targets of one object, and the meshes they make. The vertices are mixed on the CPU, only those
 * that a target with a weight moves, and only when a weight changed. Every backend, shadow and skeleton then draws an
 * ordinary mesh.
 *
 * @internal
 */
export class MorphState {
    /** Whether the names are those of the meshes of a model, so another name is a mistake. */
    public readonly declared: boolean;
    readonly #reach = new Float64Array(1);
    readonly #slots = new Map<string, number>();
    #weights: Float32Array = new Float32Array(4);
    #version: number = 1;
    readonly #meshes = new WeakMap<BrioMesh, MorphedMesh>();

    constructor(targets?: Iterable<BrioMorphTarget>) {
        this.declared = targets !== undefined;
        for (const { name, weight } of targets ?? []) this.set(name, weight ?? 0);
    }

    /** The longest way a vertex can be from where the mesh has it, as of the last `apply()`. */
    public get reach(): number {
        return this.#reach[0];
    }

    /** Names of the targets with a weight here, in the order they were first set. */
    public get names(): string[] {
        return [...this.#slots.keys()];
    }

    /** Whether `name` has a weight here, `0` included. */
    public has(name: string): boolean {
        return this.#slots.has(name);
    }

    public get(name: string): number {
        const slot = this.#slots.get(name);
        return slot === undefined ? 0 : this.#weights[slot];
    }

    public set(name: string, weight: number): void {
        const slot = this.slotOf(name);
        if (this.#weights[slot] === Math.fround(weight)) return;
        this.#weights[slot] = weight;
        this.#version++;
    }

    /** Index of the weight of `name`, for `write()`. */
    public slotOf(name: string): number {
        let slot = this.#slots.get(name);
        if (slot === undefined) {
            slot = this.#slots.size;
            this.#slots.set(name, slot);
            if (slot >= this.#weights.length) {
                const grown = new Float32Array(slot * 2);
                grown.set(this.#weights);
                this.#weights = grown;
            }
        }
        return slot;
    }

    /** Sets the weight of `slot` to `values[at]`. The number stays in its array, so nothing is allocated. */
    public write(slot: number, values: Float32Array, at: number): void {
        if (this.#weights[slot] === values[at]) return;
        this.#weights[slot] = values[at];
        this.#version++;
    }

    public capture(): Record<string, number> {
        return Object.fromEntries(this.names.map((name) => [name, this.get(name)]));
    }

    public restore(weights: Readonly<Record<string, number>> | undefined): void {
        for (const name of this.#slots.keys()) this.set(name, weights?.[name] ?? 0);
        for (const [name, weight] of Object.entries(weights ?? {})) this.set(name, weight);
    }

    public clone(): MorphState {
        const copy = new MorphState(this.declared ? [] : undefined);
        copy.restore(this.capture());
        return copy;
    }

    /** The mesh to draw instead of `mesh`, which is `mesh` itself while every weight is `0`. */
    public apply(mesh: BrioMesh): BrioMesh {
        const targets = mesh.morphTargets;
        let shape = this.#meshes.get(mesh);
        if (!shape) {
            shape = {
                mesh: undefined,
                targets,
                sourceVersion: mesh.version,
                version: 0,
                slots: new Int32Array(0),
                slotCount: -1,
                active: false,
                start: 0,
                end: 0,
                reach: new Float64Array(1),
            };
            this.#meshes.set(mesh, shape);
        }
        if (
            shape.version !== this.#version ||
            shape.sourceVersion !== mesh.version ||
            shape.targets !== targets
        ) {
            this.#mix(mesh, shape);
        }
        this.#reach[0] = shape.reach[0];
        return (shape.active && shape.mesh) || mesh;
    }

    /** Apart from `#mix()`, where the closure would cost an allocation in every call. */
    #findSlots(shape: MorphedMesh, targets: readonly BrioMorphTarget[]): void {
        shape.slotCount = this.#slots.size;
        shape.targets = targets;
        shape.slots = Int32Array.from(targets, ({ name }) => this.#slots.get(name) ?? -1);
    }

    #mix(source: BrioMesh, shape: MorphedMesh): void {
        const targets = source.morphTargets;
        const weights = this.#weights;
        if (shape.slotCount !== this.#slots.size || shape.targets !== targets) {
            this.#findSlots(shape, targets);
        }
        const { slots } = shape;
        shape.version = this.#version;
        // Integers from the start: `Infinity` would make the engine box the range in every call
        let start = source.vertexCount | 0;
        let end = 0;
        let reach = 0;
        for (let t = 0; t < targets.length; t++) {
            if (slots[t] < 0 || weights[slots[t]] === 0) continue;
            const { vertices, distance } = reachOf(targets[t]);
            if (vertices.length === 0) continue;
            reach += Math.abs(weights[slots[t]]) * distance;
            if (vertices[0] < start) start = vertices[0] | 0;
            const last = vertices[vertices.length - 1] | 0;
            if (last >= end) end = last + 1;
        }
        shape.reach[0] = reach;
        shape.active = end > 0;
        if (!shape.active) return;
        const out = (shape.mesh ??= new BrioMesh(
            source.name,
            source.positions.slice(),
            source.normals.slice(),
            source.uvs,
            source.indices,
            source.joints,
            source.weights,
        ));
        out.shareAttributes(source);
        const { positions, normals } = out;
        // The vertices of the former shape go back, and those of the new one start from the source
        let from = start < shape.start ? start : shape.start;
        let to = end > shape.end ? end : shape.end;
        if (shape.sourceVersion !== source.version) {
            shape.sourceVersion = source.version;
            from = 0;
            to = source.vertexCount;
            out.markAttributeDirty("uvs").markAttributeDirty("colors");
            out.markAttributeDirty("uvs2").markAttributeDirty("tangents");
        }
        const hasNormals = normals.length >= positions.length;
        for (let i = from * 3; i < to * 3; i++) positions[i] = source.positions[i];
        if (hasNormals) for (let i = from * 3; i < to * 3; i++) normals[i] = source.normals[i];
        for (let t = 0; t < targets.length; t++) {
            if (slots[t] < 0) continue;
            const weight = weights[slots[t]];
            if (weight === 0) continue;
            const { vertices } = reachOf(targets[t]);
            const { positions: moves, normals: turns } = targets[t];
            for (let k = 0; k < vertices.length; k++) {
                const o = vertices[k] * 3;
                positions[o] += moves[o] * weight;
                positions[o + 1] += moves[o + 1] * weight;
                positions[o + 2] += moves[o + 2] * weight;
                if (!turns || !hasNormals) continue;
                // Not of length 1 any more: every shader normalizes what it interpolates
                normals[o] += turns[o] * weight;
                normals[o + 1] += turns[o + 1] * weight;
                normals[o + 2] += turns[o + 2] * weight;
            }
        }
        shape.start = start;
        shape.end = end;
        out.markAttributeDirty("positions", from, to - from);
        if (hasNormals) out.markAttributeDirty("normals", from, to - from);
    }
}
