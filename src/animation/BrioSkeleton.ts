import { Matrix4 } from "../math/index";
import { SKIN_FLOATS, type SubmittedSkin } from "../rendering/gpu/RenderSubmission";

/** Floats of one bone in a pose: translation (3), rotation quaternion (4), scale (3). */
export const BONE_FLOATS = 10;

/** One bone of `BrioSkeleton.create()`. Omitted transforms are the identity. */
export interface BrioBoneDefinition {
    /** Unique name of the bone. */
    readonly name: string;
    /** Name of the parent bone, defined earlier in the list; omitted for a root bone. */
    readonly parent?: string;
    /** Rest translation relative to the parent. */
    readonly position?: readonly [number, number, number];
    /** Rest rotation relative to the parent, a unit quaternion `[x, y, z, w]`. */
    readonly rotation?: readonly [number, number, number, number];
    /** Rest scale relative to the parent. */
    readonly scale?: readonly [number, number, number];
}

/**
 * Hierarchy of named bones and their rest pose: the immutable part of a rig, shared by every character that uses it.
 * Bones are indices, never entities, and parents always come before their children, so one forward pass over the
 * arrays computes a pose. The pose of one character lives in a `BrioPose`.
 *
 * A glTF model with skins or animations builds its skeleton while loading (`BrioModel.skeleton`).
 *
 * @example
 * ```ts
 * const arm = BrioSkeleton.create("skl_arm", [
 *     { name: "root" },
 *     { name: "upper", parent: "root", position: [0, 1, 0] },
 *     { name: "lower", parent: "upper", position: [0, 1, 0] },
 * ]);
 * arm.boneIndex("lower"); // 2
 * ```
 */
export class BrioSkeleton {
    readonly #name: string;
    readonly #boneNames: readonly string[];
    readonly #indices = new Map<string, number>();
    /** Parent index of each bone (`-1` for a root); always lower than the bone's own index. */
    public readonly parents: Int32Array;
    /** Rest pose: `BONE_FLOATS` (10) floats per bone, translation, rotation and scale relative to the parent. */
    public readonly rest: Float32Array;

    /**
     * Creates a skeleton from its raw arrays (the loaders use it; `BrioSkeleton.create()` is the readable form).
     *
     * @param name Unique identifier
     * @param boneNames One name per bone; when a name repeats, `boneIndex()` finds the first bone holding it
     * @param parents Parent index per bone, `-1` for roots, parents first
     * @param rest Rest pose, 10 floats per bone
     * @throws {RangeError} When the arrays disagree in length or a parent does not come before its child
     */
    constructor(
        name: string,
        boneNames: readonly string[],
        parents: Int32Array,
        rest: Float32Array,
    ) {
        const count = boneNames.length;
        if (parents.length !== count || rest.length !== count * BONE_FLOATS) {
            throw new RangeError(
                `BrioSkeleton '${name}': ${count} bones need ${count} parents and ${count * BONE_FLOATS} rest values, got ${parents.length} and ${rest.length}.`,
            );
        }
        for (let i = 0; i < count; i++) {
            if (parents[i] >= i || parents[i] < -1) {
                throw new RangeError(
                    `BrioSkeleton '${name}': bone '${boneNames[i]}' must come after its parent.`,
                );
            }
            if (!this.#indices.has(boneNames[i])) this.#indices.set(boneNames[i], i);
        }
        this.#name = name;
        this.#boneNames = boneNames.slice();
        this.parents = parents;
        this.rest = rest;
    }

    /** Unique identifier of the skeleton. */
    public get name(): string {
        return this.#name;
    }

    /** Name of every bone, by index. */
    public get boneNames(): readonly string[] {
        return this.#boneNames;
    }

    /** Number of bones. */
    public get boneCount(): number {
        return this.#boneNames.length;
    }

    /**
     * Index of the bone called `name`.
     *
     * @param name Bone name
     * @returns The index, or `-1` when no bone has that name
     */
    public boneIndex(name: string): number {
        return this.#indices.get(name) ?? -1;
    }

    /**
     * Builds a skeleton from a readable list of bones, each naming its parent.
     *
     * @param name Unique identifier
     * @param bones Bones, parents before children
     * @returns The skeleton
     * @throws {Error} When a name repeats or a parent is unknown at that point of the list
     * @example
     * ```ts
     * const chain = BrioSkeleton.create("skl_chain", [
     *     { name: "a" },
     *     { name: "b", parent: "a", position: [0, 1, 0] },
     * ]);
     * ```
     */
    public static create(name: string, bones: readonly BrioBoneDefinition[]): BrioSkeleton {
        const parents = new Int32Array(bones.length);
        const rest = new Float32Array(bones.length * BONE_FLOATS);
        const seen = new Map<string, number>();
        bones.forEach((bone, i) => {
            if (seen.has(bone.name)) {
                throw new Error(`BrioSkeleton '${name}': bone '${bone.name}' is defined twice.`);
            }
            let parent = -1;
            if (bone.parent !== undefined) {
                const found = seen.get(bone.parent);
                if (found === undefined) {
                    throw new Error(
                        `BrioSkeleton '${name}': bone '${bone.name}' names the parent '${bone.parent}', which is not defined before it.`,
                    );
                }
                parent = found;
            }
            seen.set(bone.name, i);
            parents[i] = parent;
            const o = i * BONE_FLOATS;
            rest.set(bone.position ?? [0, 0, 0], o);
            rest.set(bone.rotation ?? [0, 0, 0, 1], o + 3);
            rest.set(bone.scale ?? [1, 1, 1], o + 7);
        });
        return new BrioSkeleton(
            name,
            bones.map((bone) => bone.name),
            parents,
            rest,
        );
    }

    /**
     * The bones as plain data, in the form `create()` takes: `BrioSkeleton.create(name, skeleton.toBones())` makes an
     * equal skeleton. Numbers keep the 32-bit precision of the arrays.
     *
     * @returns One definition per bone; transforms equal to the identity are left out
     * @throws {Error} When two bones share a name, which a list of names cannot describe
     */
    public toBones(): BrioBoneDefinition[] {
        const names = this.#boneNames;
        if (this.#indices.size !== names.length) {
            const twice = names.find((name, i) => this.#indices.get(name) !== i);
            throw new Error(`BrioSkeleton '${this.#name}': two bones are called '${twice}'.`);
        }
        return names.map((name, i) => {
            const parent = this.parents[i];
            const [x, y, z, qx, qy, qz, qw, sx, sy, sz] = this.rest.subarray(
                i * BONE_FLOATS,
                (i + 1) * BONE_FLOATS,
            );
            return {
                name,
                ...(parent < 0 ? {} : { parent: names[parent] }),
                ...(x === 0 && y === 0 && z === 0 ? {} : { position: [x, y, z] as const }),
                ...(qx === 0 && qy === 0 && qz === 0 && qw === 1
                    ? {}
                    : { rotation: [qx, qy, qz, qw] as const }),
                ...(sx === 1 && sy === 1 && sz === 1 ? {} : { scale: [sx, sy, sz] as const }),
            };
        });
    }
}

/**
 * How a mesh is bound to a skeleton: which bone each joint index of its vertices names, and the matrix that takes a
 * vertex from mesh space into the space of that bone in the pose the mesh was modeled in.
 */
export class BrioSkin {
    readonly #name: string;
    /** Bone index of each joint (`BrioMesh.joints` holds joint numbers, not bone indices). */
    public readonly joints: Uint32Array;
    /** Inverse bind matrix of each joint: 16 floats, column-major. */
    public readonly inverseBind: Float32Array;

    /**
     * Creates a skin.
     *
     * @param name Identifier used in messages
     * @param joints Bone index per joint
     * @param inverseBind 16 floats per joint; omitted, every matrix is the identity
     * @throws {RangeError} When `inverseBind` does not hold 16 floats per joint
     */
    constructor(name: string, joints: Uint32Array, inverseBind?: Float32Array) {
        if (inverseBind && inverseBind.length !== joints.length * 16) {
            throw new RangeError(
                `BrioSkin '${name}': ${joints.length} joints need ${joints.length * 16} inverse bind values, got ${inverseBind.length}.`,
            );
        }
        this.#name = name;
        this.joints = joints;
        this.inverseBind = inverseBind ?? identities(joints.length);
    }

    /** Identifier of the skin. */
    public get name(): string {
        return this.#name;
    }

    /** Number of joints. */
    public get jointCount(): number {
        return this.joints.length;
    }

    /**
     * Builds the skin of a mesh modeled around the rest pose of `skeleton`: every bone is a joint of the same index,
     * and the inverse bind matrices are computed from the rest pose.
     *
     * @param name Identifier used in messages
     * @param skeleton Skeleton whose rest pose the mesh was modeled in
     * @returns The skin
     * @example
     * ```ts
     * const skin = BrioSkin.fromRestPose("skin_arm", arm);
     * ```
     */
    public static fromRestPose(name: string, skeleton: BrioSkeleton): BrioSkin {
        const count = skeleton.boneCount;
        const pose = new BrioPose(skeleton);
        pose.updateWorld();
        const inverse = new Float32Array(count * 16);
        const joints = new Uint32Array(count);
        for (let i = 0; i < count; i++) {
            joints[i] = i;
            const one = Matrix4.invert(Matrix4.create(), pose.world.subarray(i * 16, i * 16 + 16));
            inverse.set(one, i * 16);
        }
        return new BrioSkin(name, joints, inverse);
    }
}

function identities(count: number): Float32Array {
    const out = new Float32Array(count * 16);
    for (let i = 0; i < out.length; i += 16) out[i] = out[i + 5] = out[i + 10] = out[i + 15] = 1;
    return out;
}

/** Joint matrices of one skin in one pose, rewritten in place. */
class PosedSkin implements SubmittedSkin {
    static #nextId = 1;
    readonly id: number = PosedSkin.#nextId++;
    readonly matrices: Float32Array;
    readonly count: number;
    /** `BrioPose.version` the matrices were computed from (`0`: never). */
    version: number = 0;

    constructor(count: number) {
        this.count = count;
        this.matrices = new Float32Array(count * SKIN_FLOATS);
    }
}

/**
 * The current pose of one character: a local transform per bone (`local`) and the model-space matrices computed from
 * them (`world`). Animators write `local`; code may too, followed by `markChanged()`.
 *
 * @example
 * ```ts
 * const pose = new BrioPose(arm);
 * pose.setRotation(arm.boneIndex("lower"), 0, 0, Math.SQRT1_2, Math.SQRT1_2);
 * pose.updateWorld();
 * ```
 */
export class BrioPose {
    /** Skeleton this pose belongs to. */
    public readonly skeleton: BrioSkeleton;
    /** Translation, rotation and scale of each bone relative to its parent (`BONE_FLOATS` floats per bone). */
    public readonly local: Float32Array;
    /** Model-space matrix of each bone (16 floats, column-major), valid after `updateWorld()`. */
    public readonly world: Float32Array;
    #version: number = 1;
    #worldVersion: number = 0;
    #seen: boolean = true;
    /** Frame `screenSize` belongs to. */
    #sizeFrame: number = -1;
    /**
     * Part of the height of the view that the character covered when it was last drawn.
     *
     * @internal
     */
    public readonly screenSize: Float64Array = new Float64Array(1);
    readonly #skins = new Map<BrioSkin, PosedSkin>();

    /**
     * Creates a pose holding the rest pose of `skeleton`.
     *
     * @param skeleton Skeleton to pose
     */
    constructor(skeleton: BrioSkeleton) {
        this.skeleton = skeleton;
        this.local = skeleton.rest.slice();
        this.world = new Float32Array(skeleton.boneCount * 16);
    }

    /**
     * A copy of the bones of this pose, independent of it.
     *
     * @returns A new pose of the same skeleton
     */
    public clone(): BrioPose {
        const copy = new BrioPose(this.skeleton);
        copy.local.set(this.local);
        return copy;
    }

    /** Changes with every `markChanged()`; readers that keep derived data compare it. */
    public get version(): number {
        return this.#version;
    }

    /** Tells the pose that `local` was written, so matrices are computed again. */
    public markChanged(): void {
        this.#version++;
    }

    /**
     * Records the size of a mesh that was drawn with this pose. The largest of a frame counts.
     *
     * @param size Part of the height of the view, in the first element
     * @param frame Number of the frame
     * @internal
     */
    public reportSize(size: Float64Array, frame: number): void {
        if (frame !== this.#sizeFrame || size[0] > this.screenSize[0]) {
            this.screenSize[0] = size[0];
        }
        this.#sizeFrame = frame;
    }

    /**
     * Records that something drew this pose, which `BrioAnimator.updateOffscreen = false` relies on.
     *
     * @internal
     */
    public markSeen(): void {
        this.#seen = true;
    }

    /**
     * Whether the pose was drawn since the last call.
     *
     * @internal
     */
    public takeSeen(): boolean {
        const seen = this.#seen;
        this.#seen = false;
        return seen;
    }

    /** Copies the rest pose of the skeleton into `local`. */
    public reset(): void {
        this.local.set(this.skeleton.rest);
        this.#version++;
    }

    /**
     * Sets the rotation of a bone relative to its parent (a unit quaternion).
     *
     * @param bone Bone index
     * @param x Quaternion x
     * @param y Quaternion y
     * @param z Quaternion z
     * @param w Quaternion w
     */
    public setRotation(bone: number, x: number, y: number, z: number, w: number): void {
        const o = bone * BONE_FLOATS + 3;
        this.local[o] = x;
        this.local[o + 1] = y;
        this.local[o + 2] = z;
        this.local[o + 3] = w;
        this.#version++;
    }

    /**
     * Rotates a bone further, after its current rotation in its own space (`local * q`).
     *
     * @param bone Bone index
     * @param x Quaternion x
     * @param y Quaternion y
     * @param z Quaternion z
     * @param w Quaternion w
     */
    public rotate(bone: number, x: number, y: number, z: number, w: number): void {
        const l = this.local;
        const o = bone * BONE_FLOATS + 3;
        const ax = l[o];
        const ay = l[o + 1];
        const az = l[o + 2];
        const aw = l[o + 3];
        l[o] = aw * x + ax * w + ay * z - az * y;
        l[o + 1] = aw * y - ax * z + ay * w + az * x;
        l[o + 2] = aw * z + ax * y - ay * x + az * w;
        l[o + 3] = aw * w - ax * x - ay * y - az * z;
        this.#version++;
    }

    /** Computes `world` from `local` when the pose changed since the last call. Allocates nothing. */
    public updateWorld(): void {
        if (this.#worldVersion === this.#version) return;
        this.#worldVersion = this.#version;
        this.#updateRange(0, this.skeleton.boneCount);
    }

    /**
     * Computes `world` of one bone again, for solvers that go down a chain. The bones above are up to date, and the
     * solver calls `markChanged()` at its end, since the bones below are not.
     *
     * @param bone Bone index
     * @internal
     */
    public updateBoneWorld(bone: number): void {
        this.#updateRange(bone, bone + 1);
    }

    #updateRange(from: number, to: number): void {
        const parents = this.skeleton.parents;
        const l = this.local;
        const w = this.world;
        for (let i = from; i < to; i++) {
            const s = i * BONE_FLOATS;
            const x = l[s + 3];
            const y = l[s + 4];
            const z = l[s + 5];
            const q = l[s + 6];
            const sx = l[s + 7];
            const sy = l[s + 8];
            const sz = l[s + 9];
            const xx = 2 * x * x;
            const yy = 2 * y * y;
            const zz = 2 * z * z;
            const xy = 2 * x * y;
            const xz = 2 * x * z;
            const yz = 2 * y * z;
            const wx = 2 * q * x;
            const wy = 2 * q * y;
            const wz = 2 * q * z;
            const m0 = (1 - yy - zz) * sx;
            const m1 = (xy + wz) * sx;
            const m2 = (xz - wy) * sx;
            const m4 = (xy - wz) * sy;
            const m5 = (1 - xx - zz) * sy;
            const m6 = (yz + wx) * sy;
            const m8 = (xz + wy) * sz;
            const m9 = (yz - wx) * sz;
            const m10 = (1 - xx - yy) * sz;
            const tx = l[s];
            const ty = l[s + 1];
            const tz = l[s + 2];
            const o = i * 16;
            w[o + 3] = 0;
            w[o + 7] = 0;
            w[o + 11] = 0;
            w[o + 15] = 1;
            const parent = parents[i];
            if (parent < 0) {
                w[o] = m0;
                w[o + 1] = m1;
                w[o + 2] = m2;
                w[o + 4] = m4;
                w[o + 5] = m5;
                w[o + 6] = m6;
                w[o + 8] = m8;
                w[o + 9] = m9;
                w[o + 10] = m10;
                w[o + 12] = tx;
                w[o + 13] = ty;
                w[o + 14] = tz;
                continue;
            }
            // Affine product parent * local: the bottom row stays (0, 0, 0, 1)
            const p = parent * 16;
            for (let r = 0; r < 3; r++) {
                const a = w[p + r];
                const b = w[p + 4 + r];
                const c = w[p + 8 + r];
                w[o + r] = a * m0 + b * m1 + c * m2;
                w[o + 4 + r] = a * m4 + b * m5 + c * m6;
                w[o + 8 + r] = a * m8 + b * m9 + c * m10;
                w[o + 12 + r] = a * tx + b * ty + c * tz + w[p + 12 + r];
            }
        }
    }

    /**
     * Joint matrices of `skin` in this pose (`world * inverseBind` per joint), computed again only when the pose
     * changed. Every mesh with this pose and skin gets the same object.
     *
     * @param skin Skin of a mesh drawn with this pose
     * @internal
     */
    public skinMatrices(skin: BrioSkin): SubmittedSkin {
        let out = this.#skins.get(skin);
        if (!out) this.#skins.set(skin, (out = new PosedSkin(skin.jointCount)));
        if (out.version === this.#version) return out;
        this.updateWorld();
        out.version = this.#version;
        const joints = skin.joints;
        const b = skin.inverseBind;
        const w = this.world;
        const m = out.matrices;
        for (let j = 0; j < joints.length; j++) {
            const p = joints[j] * 16;
            const q = j * 16;
            for (let r = 0; r < 3; r++) {
                const x = w[p + r];
                const y = w[p + 4 + r];
                const z = w[p + 8 + r];
                const o = j * SKIN_FLOATS + r * 4;
                m[o] = x * b[q] + y * b[q + 1] + z * b[q + 2];
                m[o + 1] = x * b[q + 4] + y * b[q + 5] + z * b[q + 6];
                m[o + 2] = x * b[q + 8] + y * b[q + 9] + z * b[q + 10];
                m[o + 3] = x * b[q + 12] + y * b[q + 13] + z * b[q + 14] + w[p + 12 + r];
            }
        }
        return out;
    }
}
