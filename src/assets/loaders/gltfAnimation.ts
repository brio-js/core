import {
    BrioAnimationClip,
    type BrioAnimationClipOptions,
    type BrioClipEvent,
    type BrioTrackInterpolation,
    type BrioTrackPath,
} from "../../animation/BrioAnimationClip";
import { BONE_FLOATS, BrioSkeleton, BrioSkin } from "../../animation/BrioSkeleton";
import type { GLTFDocument } from "./GLBLoader";
import { BrioModelLimitError, getModelLoaderLimits } from "./limits";
import type { ParsedModelNode } from "./OBJLoader";

/** Rig of a glTF model: one skeleton for the whole model, its skins and its clips. */
export interface GLTFRig {
    skeleton: BrioSkeleton;
    /** One entry per glTF skin, `undefined` for a skin that cannot be used. */
    skins: (BrioSkin | undefined)[];
    clips: BrioAnimationClip[];
}

const PATHS: Readonly<Record<string, BrioTrackPath | undefined>> = {
    translation: "translation",
    rotation: "rotation",
    scale: "scale",
};
const INTERPOLATIONS: Readonly<Record<string, BrioTrackInterpolation | undefined>> = {
    LINEAR: "linear",
    STEP: "step",
    CUBICSPLINE: "cubic",
};

/** Property `key` of an untrusted value, or `undefined`. */
function property(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

/**
 * Values of a glTF `weights` channel for target `index` of `count`, as translations. A key holds one weight per target (a
 * cubic one all the in-tangents, then the weights, then the out-tangents), so every `count`-th value belongs to one.
 */
function weightsOf(values: Float32Array, index: number, count: number): Float32Array {
    const out = new Float32Array(Math.floor(values.length / count) * 3);
    for (let k = 0; k * 3 < out.length; k++) out[k * 3] = values[k * count + index];
    return out;
}

/** Most events read from a clip of a file. */
const MAX_EVENTS = 4096;

/** What `BrioModel.toGLB()` keeps of a clip in `extras.brio`; members that are not valid are ignored. */
function readSavedClip(extras: unknown): {
    options: BrioAnimationClipOptions;
    events: BrioClipEvent[];
} {
    const saved = property(extras, "brio");
    const duration = property(saved, "duration");
    const isTime = (value: unknown): value is number =>
        typeof value === "number" && Number.isFinite(value) && value >= 0;
    const events: BrioClipEvent[] = [];
    const list = property(saved, "events");
    for (const event of Array.isArray(list) ? (list as unknown[]).slice(0, MAX_EVENTS) : []) {
        const time = property(event, "time");
        const name = property(event, "name");
        if (isTime(time) && typeof name === "string") events.push({ time, name });
    }
    return {
        options: {
            ...(property(saved, "loop") === false ? { loop: false } : {}),
            ...(isTime(duration) && duration > 0 ? { duration } : {}),
        },
        events,
    };
}

/**
 * Builds the rig of a glTF document: the bones are the joints of every skin and the nodes some animation moves, with
 * their ancestors, so bone matrices are in model space. Each of those nodes gets its `bone` index.
 *
 * @param doc glTF document
 * @param nodes Scene tree, parents first; `bone` is written into it
 * @param nodeAt Index in `nodes` of each glTF node reached by the scene
 * @param readFloats Decodes an accessor as floats
 * @param morphsOf Names and default weights of the morph targets of a node
 * @param warnings Receives the problems found
 * @returns The rig, or `undefined` for a model without skins or animations
 * @throws {BrioModelLimitError} When channels or keyframes exceed `ModelLoaderLimits`
 * @internal
 */
export function buildGLTFRig(
    doc: GLTFDocument,
    nodes: ParsedModelNode[],
    nodeAt: ReadonlyMap<number, number>,
    readFloats: (accessor: number) => Float32Array,
    morphsOf: (node: ParsedModelNode) => readonly { name: string; weight: number }[],
    warnings: string[],
): GLTFRig | undefined {
    const skinDefs = Array.isArray(doc.skins) ? doc.skins : [];
    const animations = Array.isArray(doc.animations) ? doc.animations : [];
    const isBone = new Uint8Array(nodes.length);
    for (const skin of skinDefs) {
        for (const joint of Array.isArray(skin?.joints) ? skin.joints : []) {
            const at = nodeAt.get(joint);
            if (at !== undefined) isBone[at] = 1;
        }
    }
    let channels = 0;
    /** Nodes whose morph targets some animation moves. */
    const morphing = new Set<number>();
    for (const animation of animations) {
        for (const channel of Array.isArray(animation?.channels) ? animation.channels : []) {
            channels++;
            const at = nodeAt.get(channel?.target?.node ?? -1);
            if (at === undefined) continue;
            const path = String(channel.target?.path);
            if (PATHS[path]) isBone[at] = 1;
            if (path === "weights" && morphsOf(nodes[at]).length > 0) {
                isBone[at] = 1;
                morphing.add(at);
            }
        }
    }
    const limits = getModelLoaderLimits();
    if (channels > limits.maxAnimationChannels) {
        throw new BrioModelLimitError(
            `glTF document has ${channels} animation channels, above the limit of ${limits.maxAnimationChannels}.`,
        );
    }
    let count = 0;
    for (let i = nodes.length - 1; i >= 0; i--) {
        if (!isBone[i]) continue;
        count++;
        if (nodes[i].parent >= 0) isBone[nodes[i].parent] = 1;
    }
    if (count === 0) return undefined;

    const names: string[] = [];
    const morphs = [...morphing].flatMap((at) =>
        morphsOf(nodes[at]).map((morph) => ({ at, morph })),
    );
    const bones = count;
    count += morphs.length;
    const parents = new Int32Array(count);
    const rest = new Float32Array(count * BONE_FLOATS);
    for (let i = 0; i < nodes.length; i++) {
        if (!isBone[i]) continue;
        const node = nodes[i];
        const bone = names.length;
        node.bone = bone;
        names.push(node.name);
        parents[bone] = node.parent >= 0 ? (nodes[node.parent].bone ?? -1) : -1;
        const { translation: t, rotation: r, scale: s } = node;
        rest.set([t.x, t.y, t.z, r.x, r.y, r.z, r.w, s.x, s.y, s.z], bone * BONE_FLOATS);
    }
    // A weight is the x of a bone below its node, so that everything clips do with bones works for it
    morphs.forEach(({ at, morph }, k) => {
        const node = nodes[at];
        names.push(`${node.name}:${morph.name}`);
        parents[bones + k] = node.bone ?? -1;
        rest.set([morph.weight, 0, 0, 0, 0, 0, 1, 1, 1, 1], (bones + k) * BONE_FLOATS);
        node.morphBones = [...(node.morphBones ?? []), bones + k];
    });
    const skeleton = new BrioSkeleton("skeleton", names, parents, rest);

    const skins = skinDefs.map((def, i): BrioSkin | undefined => {
        const source = Array.isArray(def?.joints) ? def.joints : [];
        const joints = new Uint32Array(source.length);
        for (let k = 0; k < source.length; k++) {
            const bone = nodes[nodeAt.get(source[k]) ?? -1]?.bone;
            if (bone === undefined) {
                warnings.push(
                    `Skin ${i} ignored: its joint ${k} is not a node of the scene; its meshes keep their modeled pose.`,
                );
                return undefined;
            }
            joints[k] = bone;
        }
        let inverse: Float32Array | undefined;
        if (def.inverseBindMatrices !== undefined) {
            const values = readFloats(def.inverseBindMatrices);
            if (values.length >= joints.length * 16) {
                inverse = values.subarray(0, joints.length * 16);
            } else {
                warnings.push(
                    `Skin ${i}: its inverse bind matrices cover ${Math.floor(values.length / 16)} of ${joints.length} joints; identity matrices are used.`,
                );
            }
        }
        return new BrioSkin(def.name || `skin_${i}`, joints, inverse);
    });

    const clips: BrioAnimationClip[] = [];
    const used = new Set<string>();
    for (let a = 0; a < animations.length; a++) {
        const animation = animations[a];
        const base =
            typeof animation?.name === "string" && animation.name ? animation.name : `clip_${a}`;
        let name = base;
        for (let k = 1; used.has(name); k++) name = `${base}_${k}`;
        used.add(name);
        const saved = readSavedClip(animation?.extras);
        const clip = new BrioAnimationClip(name, saved.options);
        /** Channels that move the morph targets of a node that has none. */
        let without = 0;
        for (const channel of Array.isArray(animation?.channels) ? animation.channels : []) {
            const kind = String(channel?.target?.path);
            const path = PATHS[kind];
            const node = nodes[nodeAt.get(channel?.target?.node ?? -1) ?? -1];
            const bone = node?.bone;
            const sampler = animation.samplers?.[channel?.sampler ?? -1];
            const targets = kind === "weights" ? node?.morphBones : undefined;
            if (kind === "weights" && !targets) without++;
            if ((!path && !targets) || bone === undefined || !sampler) continue;
            const keys = Number(doc.accessors?.[sampler.input]?.count);
            if (keys > limits.maxKeyframes) {
                throw new BrioModelLimitError(
                    `glTF animation '${name}' has a channel with ${keys} keyframes, above the limit of ${limits.maxKeyframes}.`,
                );
            }
            try {
                const times = readFloats(sampler.input);
                const values = readFloats(sampler.output);
                const curve = INTERPOLATIONS[sampler.interpolation ?? "LINEAR"] ?? "linear";
                if (path) clip.addTrack(names[bone], path, times, values, curve, bone);
                targets?.forEach((target, k) => {
                    const own = weightsOf(values, k, targets.length);
                    clip.addTrack(names[target], "translation", times, own, curve, target);
                });
            } catch (err) {
                if (err instanceof BrioModelLimitError) throw err;
                warnings.push(`Animation channel ignored: ${(err as Error).message}`);
            }
        }
        if (without > 0) {
            warnings.push(
                `Animation '${name}': ${without} morph target channel(s) ignored, because their nodes have no morph targets.`,
            );
        }
        for (const event of saved.events) clip.addEvent(event.time, event.name);
        if (clip.tracks.length > 0) clips.push(clip);
    }
    return { skeleton, skins, clips };
}

/**
 * Checks the joint attributes of a primitive: weights are scaled to add up to 1 (quantized files round them), and the
 * joint of an empty weight becomes 0, so it never reads outside the skin.
 *
 * @param joints Four joints per vertex, changed in place
 * @param weights Four weights per vertex, changed in place
 * @internal
 */
export function normalizeInfluences(joints: Uint16Array, weights: Float32Array): void {
    for (let i = 0; i < weights.length; i += 4) {
        let sum = 0;
        for (let k = i; k < i + 4; k++) {
            if (!(weights[k] > 0)) {
                weights[k] = 0;
                joints[k] = 0;
            }
            sum += weights[k];
        }
        if (sum > 0) for (let k = i; k < i + 4; k++) weights[k] /= sum;
        else weights[i] = 1;
    }
}
