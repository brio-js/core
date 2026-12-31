/**
 * Tools for rigs made in code (`@brio-js/core/rigging`), a separate entry so games that load finished characters do not
 * download them.
 *
 * @packageDocumentation
 */
import { BrioMesh } from "../assets/BrioMesh";
import { normalizeInfluences } from "../assets/loaders/gltfAnimation";
import { BrioPose, BrioSkin, type BrioSkeleton } from "./BrioSkeleton";

/** Options of `BrioSkinBinder.bind()`. */
export interface BrioSkinBindOptions {
    /**
     * `"smooth"` (default) shares each vertex between the bones near it; `"rigid"` gives it to the nearest one, for
     * robots and armor.
     */
    mode?: "smooth" | "rigid";
    /** Most bones that move one vertex, from 1 to 4 (defaults to `4`). */
    maxInfluences?: number;
    /** How fast the weight of a bone drops with the distance (defaults to `4`); higher bends more sharply. */
    falloff?: number;
    /** Names of the bones that may move vertices (defaults to all), to leave out a root on the floor, for example. */
    bones?: readonly string[];
    /** Length of a bone without children (defaults to that of the bone above). */
    tipLength?: number;
    /** Name of the new mesh (defaults to the name of the mesh plus `_skinned`). */
    name?: string;
}

/** Result of `BrioSkinBinder.bind()`. */
export interface BrioSkinBinding {
    /** Copy of the mesh with `joints` and `weights`; it shares the other arrays with the original. */
    readonly mesh: BrioMesh;
    /** Skin to draw it with, whose joints are the bones of the skeleton in the same order. */
    readonly skin: BrioSkin;
    /** Time the binding took, in milliseconds. */
    readonly milliseconds: number;
}

/** Segments of the bones in model space: the bone, a start and an end (7 numbers each). */
const SEGMENT = 7;

function boneSegments(skeleton: BrioSkeleton, options: BrioSkinBindOptions): Float64Array {
    const pose = new BrioPose(skeleton);
    pose.updateWorld();
    const { parents, boneNames } = skeleton;
    for (const name of options.bones ?? []) {
        if (skeleton.boneIndex(name) < 0) {
            throw new Error(
                `BrioSkinBinder: the skeleton '${skeleton.name}' has no bone '${name}'.`,
            );
        }
    }
    const at = (bone: number): number[] =>
        Array.from(pose.world.subarray(bone * 16 + 12, bone * 16 + 15));
    const out: number[] = [];
    for (let bone = 0; bone < parents.length; bone++) {
        if (options.bones && !options.bones.includes(boneNames[bone])) continue;
        const start = at(bone);
        let children = 0;
        for (let child = bone + 1; child < parents.length; child++) {
            if (parents[child] !== bone) continue;
            out.push(bone, ...start, ...at(child));
            children++;
        }
        if (children > 0) continue;
        // Nothing says where a last bone ends: it goes on in the direction of the bone above
        const above = parents[bone] < 0 ? start : at(parents[bone]);
        const way = start.map((v, c) => v - above[c]);
        const length = Math.hypot(...way);
        const scale = length > 0 ? (options.tipLength ?? length) / length : 0;
        out.push(bone, ...start, ...start.map((v, c) => v + way[c] * scale));
    }
    return Float64Array.from(out);
}

/** Bone on the other side: `Arm.L` and `Arm.R`, `left_hand` and `right_hand`, `LeftFoot` and `RightFoot`. */
function otherSide(name: string): string {
    const swapped = name.replace(/([._-])([lr])$/i, (_, dot: string, side: string) => {
        const other = side.toLowerCase() === "l" ? "r" : "l";
        return dot + (side === side.toLowerCase() ? other : other.toUpperCase());
    });
    if (swapped !== name) return swapped;
    return name.replace(/left|right/i, (side) => {
        const other = side.toLowerCase() === "left" ? "right" : "left";
        if (side === side.toUpperCase()) return other.toUpperCase();
        return side[0] === side[0].toUpperCase() ? other[0].toUpperCase() + other.slice(1) : other;
    });
}

/** The joints and weights of a skinned mesh. */
function influencesOf(mesh: BrioMesh): { joints: Uint16Array; weights: Float32Array } {
    const { joints, weights } = mesh;
    if (!joints || !weights) {
        throw new Error(`BrioSkinBinder: the mesh '${mesh.name}' has no joints and weights.`);
    }
    return { joints, weights };
}

function withInfluences(
    mesh: BrioMesh,
    joints: Uint16Array,
    weights: Float32Array,
    name: string = mesh.name,
): BrioMesh {
    return new BrioMesh(
        name,
        mesh.positions,
        mesh.normals,
        mesh.uvs,
        mesh.indices,
        joints,
        weights,
    ).setColors(mesh.colors);
}

/**
 * Binds a mesh to a skeleton, so its bones bend it. The weights come from the distance of each vertex to the bones, which
 * is enough for tubes, creatures and robots made in code. It does not know what is inside the mesh, so limbs that are
 * close to each other pull on one another: rig production characters in a modeling program.
 *
 * It runs when it is called, usually while loading, and never during a frame.
 *
 * @example
 * ```ts
 * import { BrioSkinBinder } from "@brio-js/core/rigging";
 *
 * const { mesh, skin } = BrioSkinBinder.bind(BrioMesh.createCylinder("mesh_tail", 0.1, 0.2, 3), tail);
 * const model = BrioModel.fromData("mdl_tail", [mesh], [material], { skeleton: tail, skin, clips });
 * ```
 */
export class BrioSkinBinder {
    /**
     * Gives every vertex of a mesh the bones that move it.
     *
     * @param mesh Mesh modeled around the rest pose of the skeleton
     * @param skeleton Bones
     * @param options Mode, number of bones per vertex and falloff
     * @returns The skinned mesh, its skin and the time taken
     * @throws {Error} When `bones` names an unknown bone or leaves none
     * @throws {RangeError} When `maxInfluences` or `falloff` is out of range
     */
    public static bind(
        mesh: BrioMesh,
        skeleton: BrioSkeleton,
        options: BrioSkinBindOptions = {},
    ): BrioSkinBinding {
        const started = performance.now();
        const { maxInfluences = 4, falloff = 4 } = options;
        if (!Number.isInteger(maxInfluences) || maxInfluences < 1 || maxInfluences > 4) {
            throw new RangeError(
                `BrioSkinBinder: maxInfluences must be a whole number from 1 to 4, got ${maxInfluences}.`,
            );
        }
        if (!(falloff > 0) || !Number.isFinite(falloff)) {
            throw new RangeError(
                `BrioSkinBinder: falloff must be a positive number, got ${falloff}.`,
            );
        }
        const segments = boneSegments(skeleton, options);
        if (segments.length === 0) {
            throw new Error(`BrioSkinBinder: there are no bones to bind '${mesh.name}' to.`);
        }
        const most = options.mode === "rigid" ? 1 : maxInfluences;
        const p = mesh.positions;
        const joints = new Uint16Array(mesh.vertexCount * 4);
        const weights = new Float32Array(mesh.vertexCount * 4);
        // Squared distance of the vertex to each bone, and the nearest bones in order
        const distances = new Float64Array(skeleton.boneCount);
        const nearest: number[] = [];
        for (let v = 0; v < mesh.vertexCount; v++) {
            distances.fill(Infinity);
            for (let s = 0; s < segments.length; s += SEGMENT) {
                const bone = segments[s];
                let along = 0;
                let length = 0;
                for (let c = 0; c < 3; c++) {
                    const way = segments[s + 4 + c] - segments[s + 1 + c];
                    along += (p[v * 3 + c] - segments[s + 1 + c]) * way;
                    length += way * way;
                }
                const t = length > 0 ? Math.min(1, Math.max(0, along / length)) : 0;
                let distance = 0;
                for (let c = 0; c < 3; c++) {
                    const start = segments[s + 1 + c];
                    const d = p[v * 3 + c] - start - (segments[s + 4 + c] - start) * t;
                    distance += d * d;
                }
                distances[bone] = Math.min(distances[bone], distance);
            }
            nearest.length = 0;
            for (let bone = 0; bone < distances.length; bone++) {
                if (distances[bone] === Infinity) continue;
                let k = nearest.length;
                while (k > 0 && distances[bone] < distances[nearest[k - 1]]) k--;
                if (k < most) nearest.splice(k, 0, bone);
                if (nearest.length > most) nearest.length = most;
            }
            // Relative to the nearest bone, so a vertex on a bone does not divide by zero
            const first = distances[nearest[0]];
            for (let k = 0; k < nearest.length; k++) {
                const distance = distances[nearest[k]];
                joints[v * 4 + k] = nearest[k];
                weights[v * 4 + k] =
                    distance === first ? 1 : Math.pow(first / distance, falloff / 2);
            }
        }
        dropSmall(weights);
        normalizeInfluences(joints, weights);
        const name = options.name ?? `${mesh.name}_skinned`;
        return {
            mesh: withInfluences(mesh, joints, weights, name),
            skin: BrioSkin.fromRestPose(`${name}_skin`, skeleton),
            milliseconds: performance.now() - started,
        };
    }

    /**
     * A copy of a skinned mesh whose weights add up to 1 at every vertex, after editing them.
     *
     * @param mesh Mesh with `joints` and `weights`
     * @returns The new mesh, with the same name
     * @throws {Error} When the mesh is not skinned
     */
    public static normalize(mesh: BrioMesh): BrioMesh {
        const { joints, weights } = influencesOf(mesh);
        const copies = { joints: joints.slice(), weights: weights.slice() };
        normalizeInfluences(copies.joints, copies.weights);
        return withInfluences(mesh, copies.joints, copies.weights);
    }

    /**
     * Copies the weights of one side of a symmetric mesh to the other side, swapping the bones by name (`Arm.L` and
     * `Arm.R`, `LeftArm` and `RightArm`). Each vertex takes the weights of the vertex nearest to its mirror image.
     *
     * @param mesh Mesh whose `joints` are the bones of `skeleton`, as `bind()` makes them
     * @param skeleton Bones
     * @param axis Axis the sides are mirrored on
     * @param from Side to copy: `1` (default) for the positive side of the axis, `-1` for the negative one
     * @returns The new mesh, with the same name
     * @throws {Error} When the mesh is not skinned
     */
    public static mirror(
        mesh: BrioMesh,
        skeleton: BrioSkeleton,
        axis: "x" | "y" | "z" = "x",
        from: 1 | -1 = 1,
    ): BrioMesh {
        const source = influencesOf(mesh);
        const joints = source.joints.slice();
        const weights = source.weights.slice();
        const swap = skeleton.boneNames.map((name, bone) => {
            const other = skeleton.boneIndex(otherSide(name));
            return other < 0 ? bone : other;
        });
        const a = "xyz".indexOf(axis);
        const p = mesh.positions;
        for (let v = 0; v < mesh.vertexCount; v++) {
            if (p[v * 3 + a] * from >= 0) continue;
            let best = -1;
            let least = Infinity;
            for (let u = 0; u < mesh.vertexCount; u++) {
                if (p[u * 3 + a] * from < 0) continue;
                let distance = 0;
                for (let c = 0; c < 3; c++) {
                    const d = p[u * 3 + c] - (c === a ? -p[v * 3 + c] : p[v * 3 + c]);
                    distance += d * d;
                }
                if (distance < least) {
                    least = distance;
                    best = u;
                }
            }
            if (best < 0) break;
            for (let k = 0; k < 4; k++) {
                const joint = source.joints[best * 4 + k];
                const weight = source.weights[best * 4 + k];
                joints[v * 4 + k] = weight > 0 ? (swap[joint] ?? joint) : 0;
                weights[v * 4 + k] = weight;
            }
        }
        return withInfluences(mesh, joints, weights);
    }

    /**
     * A rigid mesh that shows how much one joint moves each vertex, to check weights by eye: `u` goes from `0` (not at
     * all) to `1`. Draw it with a texture that goes from one color to another.
     *
     * @param mesh Mesh with `joints` and `weights`
     * @param joint Joint to show: with `bind()`, the index of the bone
     * @param name Name of the new mesh (defaults to the name of the mesh plus `_weights`)
     * @returns The new mesh
     * @throws {Error} When the mesh is not skinned
     */
    public static weightMesh(
        mesh: BrioMesh,
        joint: number,
        name: string = `${mesh.name}_weights`,
    ): BrioMesh {
        const { joints, weights } = influencesOf(mesh);
        const uvs = new Float32Array(mesh.vertexCount * 2).fill(0.5);
        for (let v = 0; v < mesh.vertexCount; v++) {
            uvs[v * 2] = 0;
            for (let k = v * 4; k < v * 4 + 4; k++) {
                if (joints[k] === joint) uvs[v * 2] += weights[k];
            }
        }
        return new BrioMesh(name, mesh.positions, mesh.normals, uvs, mesh.indices);
    }
}

/** Removes influences too small to see, which would cost the same as the others. */
function dropSmall(weights: Float32Array): void {
    for (let i = 0; i < weights.length; i++) if (weights[i] < 0.002) weights[i] = 0;
}
