import type { BrioMesh } from "../assets/BrioMesh";
import type { BrioModel } from "../assets/BrioModel";
import * as Matrix4 from "./mat4";
import type { Mat4 } from "./mat4";
import type { Vec3 } from "./vec3";

/** Triangles a leaf of the hierarchy may keep. */
const LEAF_TRIANGLES = 4;

/** Slices of a node along each axis among which the split is chosen. */
const BINS = 12;

/** Below this depth nodes are cut in half by count, which bounds the depth of the tree and of the search stacks. */
const BALANCED_DEPTH = 32;

/** Options of `BrioCollisionMesh.fromModel`. */
export interface BrioCollisionMeshModelOptions {
    /**
     * Return `false` to leave out the meshes of a node, by its name in the file: foliage and other parts a character
     * walks through, or everything but the simple shapes modelled for collision.
     */
    filter?: (nodeName: string) => boolean;
}

/**
 * The triangles of a piece of level geometry, sorted into a bounding volume hierarchy so that a query tests only the few
 * near it. Attach it with `object.addMeshCollider(mesh)`: rays, casts, overlaps, `BrioCharacterBody3D` and bodies then
 * meet the real surface instead of a box, at the object's position, rotation and scale.
 *
 * - Building it sorts every triangle, so do it while loading. It can be shared by any number of objects.
 * - It is a surface, not a volume: both sides are solid and nothing is "inside". Bodies that move further than their own
 *   size in one step can pass through it; character bodies and casts cannot.
 * - It holds a copy of the geometry. A mesh that changes later (skinning, morphing) does not change it.
 * - Two mesh colliders never touch each other: one side of a contact must be a simple shape.
 *
 * @example
 * ```ts
 * const level = await new BrioModel("level", "level.glb").load();
 * const ground = level.instantiate("ground");
 * ground.addMeshCollider(BrioCollisionMesh.fromModel(level));
 * ```
 */
export class BrioCollisionMesh {
    readonly #name: string;
    /** Corners of the triangles in the order of the leaves, 9 numbers each. */
    readonly #triangles: Float32Array;
    /** Bounds of the nodes, `min` then `max`. The first child of a node follows it. */
    readonly #bounds: Float32Array;
    /** Per node: first triangle and count of a leaf, or the second child and `0`. */
    readonly #links: Int32Array;

    /**
     * Builds the hierarchy of a list of triangles. Triangles without area are left out.
     *
     * @param name Name of the mesh; a save names its collider by it
     * @param positions Corners, `x`, `y`, `z` each
     * @param indices Three corners per triangle (defaults to the corners in order)
     * @throws When an index or a coordinate is not valid, or no triangle is left
     */
    constructor(name: string, positions: ArrayLike<number>, indices?: ArrayLike<number>) {
        this.#name = name;
        const corners = positions.length / 3;
        const total = (indices ? indices.length : corners) / 3;
        if (!Number.isInteger(total)) {
            throw new Error(`Collision mesh '${name}' has an incomplete triangle.`);
        }
        const soup = new Float32Array(total * 9);
        let count = 0;
        for (let i = 0; i < total; i++) {
            const at = count * 9;
            for (let k = 0; k < 3; k++) {
                const corner = indices ? indices[i * 3 + k] : i * 3 + k;
                if (!(corner >= 0 && corner < corners)) {
                    throw new Error(`Collision mesh '${name}' has no corner ${corner}.`);
                }
                for (let axis = 0; axis < 3; axis++) {
                    const value = positions[corner * 3 + axis];
                    if (!Number.isFinite(value)) {
                        throw new Error(`Collision mesh '${name}' has a corner that is no number.`);
                    }
                    soup[at + k * 3 + axis] = value;
                }
            }
            if (hasArea(soup, at)) count++;
        }
        if (count === 0) throw new Error(`Collision mesh '${name}' has no triangle with an area.`);

        const tree = buildTree(soup, count);
        this.#bounds = tree.bounds;
        this.#links = tree.links;
        this.#triangles = new Float32Array(count * 9);
        for (let i = 0; i < count; i++) {
            const from = tree.order[i] * 9;
            this.#triangles.set(soup.subarray(from, from + 9), i * 9);
        }
    }

    /**
     * Makes a collision mesh from one mesh, in the mesh's own space.
     *
     * @param mesh Mesh whose triangles are copied
     * @param name Name of the collision mesh (defaults to the mesh's)
     */
    public static fromMesh(mesh: BrioMesh, name: string = mesh.name): BrioCollisionMesh {
        const indexed = mesh.indices.length > 0;
        return new BrioCollisionMesh(name, mesh.positions, indexed ? mesh.indices : undefined);
    }

    /**
     * Makes one collision mesh from a whole loaded model, with every node at its place, for the object that
     * `model.instantiate()` returns. Skinned meshes are left out, and nodes with levels of detail give the finest one.
     *
     * @param model Loaded model
     * @param options Which nodes to take
     * @throws When no triangle is left
     */
    public static fromModel(
        model: BrioModel,
        options: BrioCollisionMeshModelOptions = {},
    ): BrioCollisionMesh {
        const meshes = [...model.meshes.values()];
        const corners: number[] = [];
        const add = (mesh: BrioMesh, matrix: Mat4 | undefined): void => {
            const p = mesh.positions;
            const count = mesh.indices.length > 0 ? mesh.indices.length : p.length / 3;
            for (let i = 0; i < count; i++) {
                const at = (mesh.indices.length > 0 ? mesh.indices[i] : i) * 3;
                const [x, y, z] = [p[at], p[at + 1], p[at + 2]];
                if (!matrix) {
                    corners.push(x, y, z);
                    continue;
                }
                for (let row = 0; row < 3; row++) {
                    corners.push(
                        matrix[row] * x +
                            matrix[4 + row] * y +
                            matrix[8 + row] * z +
                            matrix[12 + row],
                    );
                }
            }
        };
        const nodes = model.nodes;
        const worlds: Mat4[] = [];
        let drawn = false;
        for (const node of nodes) {
            const local = Matrix4.create();
            Matrix4.fromRotationTranslationScale(
                local,
                node.rotation,
                node.translation,
                node.scale,
            );
            // Parents come before their children
            const parent = worlds[node.parent];
            if (parent) Matrix4.multiply(local, parent, local);
            worlds.push(local);
            if (node.meshes.length > 0) drawn = true;
            if (node.skin !== undefined || options.filter?.(node.name) === false) continue;
            for (const index of node.meshes) if (meshes[index]) add(meshes[index], local);
        }
        // Formats without a scene tree draw every mesh as it is
        if (!drawn) {
            for (const mesh of meshes)
                if (options.filter?.(mesh.name) !== false) add(mesh, undefined);
        }
        return new BrioCollisionMesh(model.name, corners);
    }

    /** Name of the mesh; a save names its collider by it. */
    public get name(): string {
        return this.#name;
    }

    /** Number of triangles, without those that have no area. */
    public get triangleCount(): number {
        return this.#triangles.length / 9;
    }

    /** Smallest corner of the bounds, in the mesh's space. */
    public get min(): Vec3 {
        const b = this.#bounds;
        return { x: b[0], y: b[1], z: b[2] };
    }

    /** Largest corner of the bounds, in the mesh's space. */
    public get max(): Vec3 {
        const b = this.#bounds;
        return { x: b[3], y: b[4], z: b[5] };
    }

    /** Corners of the triangles in leaf order. @internal */
    public get triangles(): Float32Array {
        return this.#triangles;
    }

    /** Bounds of the nodes. @internal */
    public get nodeBounds(): Float32Array {
        return this.#bounds;
    }

    /** Links of the nodes. @internal */
    public get nodeLinks(): Int32Array {
        return this.#links;
    }

    /** The name: a save refers to a collision mesh and does not contain it. */
    public toJSON(): string {
        return this.#name;
    }
}

/** Whether the triangle at `at` spans an area. */
function hasArea(p: Float32Array, at: number): boolean {
    const ax = p[at + 3] - p[at];
    const ay = p[at + 4] - p[at + 1];
    const az = p[at + 5] - p[at + 2];
    const bx = p[at + 6] - p[at];
    const by = p[at + 7] - p[at + 1];
    const bz = p[at + 8] - p[at + 2];
    return Math.hypot(ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx) > 0;
}

/** Half the surface of a box, the measure of how often a query enters it. */
function surface(box: Float64Array, at: number): number {
    const x = box[at + 3] - box[at];
    const y = box[at + 4] - box[at + 1];
    const z = box[at + 5] - box[at + 2];
    return x < 0 ? 0 : x * y + y * z + z * x;
}

/** Grows the box at `at` by the box at `from` of `other`. */
function grow(box: Float64Array, at: number, other: Float64Array, from: number): void {
    for (let axis = 0; axis < 3; axis++) {
        box[at + axis] = Math.min(box[at + axis], other[from + axis]);
        box[at + 3 + axis] = Math.max(box[at + 3 + axis], other[from + 3 + axis]);
    }
}

/** Empties `count` boxes. */
function clearBoxes(boxes: Float64Array, count: number): void {
    for (let i = 0; i < count; i++) {
        boxes.fill(Infinity, i * 6, i * 6 + 3);
        boxes.fill(-Infinity, i * 6 + 3, i * 6 + 6);
    }
}

/**
 * Builds the tree from the root down. Each node is cut where the sum of the surfaces of its halves, weighted by their
 * triangles, is smallest: large floor triangles then end up apart from small props.
 */
function buildTree(
    soup: Float32Array,
    count: number,
): { bounds: Float32Array; links: Int32Array; order: Uint32Array } {
    const boxes = new Float64Array(count * 6);
    clearBoxes(boxes, count);
    for (let i = 0; i < count; i++) {
        for (let k = 0; k < 9; k++) {
            const value = soup[i * 9 + k];
            const low = i * 6 + (k % 3);
            if (value < boxes[low]) boxes[low] = value;
            if (value > boxes[low + 3]) boxes[low + 3] = value;
        }
    }
    const center = (triangle: number, axis: number): number =>
        (boxes[triangle * 6 + axis] + boxes[triangle * 6 + 3 + axis]) / 2;

    const order = new Uint32Array(count);
    for (let i = 0; i < count; i++) order[i] = i;
    const bounds: number[] = [];
    const links: number[] = [];
    const node = new Float64Array(6);
    const centers = new Float64Array(6);
    const bins = new Float64Array(BINS * 6);
    const binCounts = new Uint32Array(BINS);
    const side = new Float64Array(6);
    const right = new Float64Array(BINS);

    const split = (start: number, end: number): number => {
        let best = Infinity;
        let bestAxis = -1;
        let bestBin = 0;
        for (let axis = 0; axis < 3; axis++) {
            const low = centers[axis];
            const extent = centers[3 + axis] - low;
            if (!(extent > 0)) continue;
            const scale = BINS / extent;
            clearBoxes(bins, BINS);
            binCounts.fill(0);
            for (let i = start; i < end; i++) {
                const bin = Math.min(BINS - 1, Math.floor((center(order[i], axis) - low) * scale));
                binCounts[bin]++;
                grow(bins, bin * 6, boxes, order[i] * 6);
            }
            clearBoxes(side, 1);
            let behind = 0;
            for (let bin = BINS - 1; bin > 0; bin--) {
                grow(side, 0, bins, bin * 6);
                behind += binCounts[bin];
                right[bin] = surface(side, 0) * behind;
            }
            clearBoxes(side, 1);
            let before = 0;
            for (let bin = 0; bin < BINS - 1; bin++) {
                grow(side, 0, bins, bin * 6);
                before += binCounts[bin];
                if (before === 0 || before === end - start) continue;
                const cost = surface(side, 0) * before + right[bin + 1];
                if (cost < best) {
                    best = cost;
                    bestAxis = axis;
                    bestBin = bin;
                }
            }
        }
        if (bestAxis < 0) return -1;
        const low = centers[bestAxis];
        const scale = BINS / (centers[3 + bestAxis] - low);
        let middle = start;
        for (let i = start; i < end; i++) {
            const triangle = order[i];
            const bin = Math.min(BINS - 1, Math.floor((center(triangle, bestAxis) - low) * scale));
            if (bin > bestBin) continue;
            order[i] = order[middle];
            order[middle++] = triangle;
        }
        return middle;
    };

    const build = (start: number, end: number, depth: number): void => {
        const index = links.length / 2;
        clearBoxes(node, 1);
        clearBoxes(centers, 1);
        for (let i = start; i < end; i++) {
            grow(node, 0, boxes, order[i] * 6);
            for (let axis = 0; axis < 3; axis++) {
                const value = center(order[i], axis);
                centers[axis] = Math.min(centers[axis], value);
                centers[3 + axis] = Math.max(centers[3 + axis], value);
            }
        }
        bounds.push(...node);
        links.push(start, end - start);
        if (end - start <= LEAF_TRIANGLES) return;
        let middle = depth < BALANCED_DEPTH ? split(start, end) : -1;
        if (middle < 0) {
            // Triangles around one point, or a tree gone deep: half of them on each side
            let axis = 0;
            for (let k = 1; k < 3; k++) {
                if (node[3 + k] - node[k] > node[3 + axis] - node[axis]) axis = k;
            }
            order.subarray(start, end).sort((a, b) => center(a, axis) - center(b, axis));
            middle = (start + end) >> 1;
        }
        build(start, middle, depth + 1);
        links[index * 2] = links.length / 2;
        links[index * 2 + 1] = 0;
        build(middle, end, depth + 1);
    };
    build(0, count, 0);
    return { bounds: new Float32Array(bounds), links: new Int32Array(links), order };
}
