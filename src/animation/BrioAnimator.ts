import type { BrioObject3D } from "../objects/BrioObject3D";
import type { MorphState } from "../objects/MorphState";
import {
    normalizeQuat,
    sampleTrack,
    slerpInto,
    type BrioAnimationClip,
    type BrioClipEvent,
} from "./BrioAnimationClip";
import { blendTriangles } from "./blendTriangles";
import { BONE_FLOATS, BrioPose, type BrioSkeleton } from "./BrioSkeleton";

/** Offsets of translation, rotation and scale inside the 10 floats of a bone. */
const CHANNEL_OFFSET = { translation: 0, rotation: 3, scale: 7 } as const;
const CHANNEL_INDEX = { translation: 0, rotation: 1, scale: 2 } as const;
/** Most times a looping clip is wrapped in one update (a longer step skips the events of the extra loops). */
const MAX_WRAPS = 8;

/** When an animator advances. */
export type BrioAnimatorUpdateMode = "update" | "fixed" | "manual";

/** Options of `BrioAnimator.play()` and `crossFade()`. */
export interface BrioAnimatorPlayOptions {
    /** Layer to play on (defaults to `"base"`). */
    layer?: string;
    /** Whether the clip repeats (defaults to the clip's own `loop`). */
    loop?: boolean;
    /** Playback rate; negative plays backward (defaults to `1`). */
    speed?: number;
    /** Start position in seconds (defaults to `0`, or to the end when `speed` is negative). */
    time?: number;
    /** Starts the clip again when it is already the current one (defaults to `false`: the call does nothing). */
    restart?: boolean;
}

/** Options of `BrioAnimator.addLayer()`. */
export interface BrioAnimatorLayerOptions {
    /**
     * `"override"` replaces what the layers below produced (default); `"additive"` adds the difference between the
     * clip and its first frame, for breathing, recoil or leaning on top of any motion.
     */
    mode?: "override" | "additive";
    /** Weight of the layer in `[0, 1]` (defaults to `1`). */
    weight?: number;
    /** One weight per bone, from `boneMask()`; omitted, the layer moves every bone. */
    mask?: Float32Array;
}

/** One clip of a blend space and the value where it plays alone. */
export interface BrioBlendSpacePoint {
    /** Name of the clip. */
    readonly clip: string;
    /**
     * Value of the blend space at which only this clip plays, such as a speed in units per second, or two values, such as
     * the speed to the side and the speed forward.
     */
    readonly at: number | readonly [number, number];
}

/** One step of `BrioAnimator.updateRates`. */
export interface BrioAnimatorRate {
    /** Part of the height of the view (`1` is all of it) that the character covers less than, for this rate to apply. */
    readonly below: number;
    /** Times per second the pose is computed (`0` computes it in every update). */
    readonly rate: number;
}

/** Options of `BrioAnimator.setRootMotion()`. */
export interface BrioRootMotionOptions {
    /** Bone whose movement moves the character, usually the hips or a root bone above them. */
    readonly bone: string;
    /** Axes taken from the clip, in the space of the character (defaults to `"xz"`, the ground). */
    readonly axes?: "x" | "y" | "z" | "xy" | "xz" | "yz" | "xyz";
    /**
     * Whether the turning of the bone about the up axis of the character turns the character too (defaults to `false`:
     * the bone keeps its rotation in the pose). For clips that turn around or walk along a curve.
     */
    readonly turn?: boolean;
    /**
     * Whether the animator moves the character object itself (defaults to `true`). With `false`, read `rootDelta` after
     * each update, for example to turn it into the velocity of a body, and `rootTurn`.
     */
    readonly apply?: boolean;
}

/** Playback captured by `BrioAnimator.captureState()`. */
export interface BrioAnimatorState {
    readonly speed: number;
    /** Value of each blend space by name (the first one, if it has two); omitted without blend spaces. */
    readonly blends?: Readonly<Record<string, number>>;
    /** Second value of the blend spaces that have two; omitted without them. */
    readonly blendsY?: Readonly<Record<string, number>>;
    readonly layers: readonly {
        readonly name: string;
        readonly weight: number;
        readonly actions: readonly {
            readonly clip: string;
            readonly time: number;
            readonly speed: number;
            readonly loop: boolean;
            readonly weight: number;
            readonly fadeTo: number;
            readonly fadeRate: number;
            readonly finished: boolean;
        }[];
    }[];
}

/** A clip with its tracks resolved to bone indices of one skeleton, shared by the actions playing it. */
interface BoundClip {
    readonly clip: BrioAnimationClip;
    /** Tracks the clip had when it was bound, so tracks added later rebuild the binding. */
    readonly trackCount: number;
    /** Bone of each track, `-1` when the skeleton has no such bone. */
    readonly bones: Int32Array;
    /** First-frame value of each track (4 floats each), the reference of additive layers. */
    readonly reference: Float32Array;
}

/** Clips along one or two values; the ones around the value play mixed, at the same part of their length. */
interface BlendSpace {
    readonly clips: readonly BrioAnimationClip[];
    readonly x: Float64Array;
    /** Second value of each clip, `undefined` in a space with one value. */
    readonly y: Float64Array | undefined;
    /** Clips at the corners of each triangle of a space with two values. */
    readonly triangles: Int32Array;
    /**
     * The value, the length of the mix at this value, the length the time of an action is counted in, which is the one of
     * the longest clip, and the share of each clip of `active` (`BLEND_*`). In an array, so none of them is boxed.
     */
    readonly mix: Float64Array;
    /** Clips that play at this value. Those with a share of `0` stand for nothing. */
    readonly active: Int32Array;
}

const BLEND_X = 0;
const BLEND_Y = 1;
const BLEND_LENGTH = 2;
const BLEND_TOTAL = 3;
const BLEND_SHARES = 4;
/** Most clips of a blend space that play at once. */
const BLEND_PARTS = 3;

/** One clip, or one blend space, playing on a layer. */
interface Action {
    readonly name: string;
    readonly space: BlendSpace | undefined;
    /** The clip, or every clip of the space. */
    readonly bounds: readonly BoundClip[];
    /** One cursor list per clip. */
    readonly cursors: readonly Uint32Array[];
    time: number;
    speed: number;
    loop: boolean;
    weight: number;
    fadeTo: number;
    fadeRate: number;
    finished: boolean;
}

interface Layer {
    readonly name: string;
    readonly additive: boolean;
    weight: number;
    readonly mask: Float32Array | undefined;
    /** Clips playing, the newest last; the others are fading out. */
    readonly actions: Action[];
}

/** Root motion of an animator (`setRootMotion()`). */
interface RootMotion {
    readonly bone: number;
    /** `1` for each axis of the character the clips move it along. */
    readonly axes: readonly [number, number, number];
    readonly apply: boolean;
    readonly turn: boolean;
    /** Rest position of the bone in the space of the character, and the one of the bone above it. */
    readonly rest: Float64Array;
    readonly origin: Float64Array;
    /** Up axis of the character in the space of the bone's rotation. */
    readonly up: Float64Array;
    /** Column-major 3x3 from the space of the bone's translation to the space of the character, and back. */
    readonly toModel: Float64Array;
    readonly toBone: Float64Array;
}

/** Slots of `#clock` after the ones of the sampler: position in the clip and weight handed to `#mixClip()`. */
const CLIP_TIME = 3;
const CLIP_WEIGHT = 4;
/** Slots of `#travel`: position before and after an advance, and the rounds completed (negative backward). */
const FROM = 0;
const TO = 1;
const ROUNDS = 2;
/** Slots of `#travel` for the length an action counts in and the length of what it plays at this moment. */
const LENGTH = 3;
const MIXED = 4;
/** Places of the character in `#rootPlaces` (x, y, z and heading each): before and after the step, and at both ends. */
const PLACE_FROM = 0;
const PLACE_TO = 4;
const PLACE_START = 8;
const PLACE_END = 12;
/** Most rounds of a clip whose way is added up in one update. */
const MAX_ROUNDS = 1000;
/** Spreads the evaluations of animators with an `updateRate` over the frames (golden ratio). */
let spread = 0;

interface Attachment {
    readonly object: BrioObject3D;
    readonly bone: number;
}

/** The weight of a morph target of an object, and the bone whose `x` carries it. */
interface BoundMorph {
    readonly object: BrioObject3D;
    readonly state: MorphState;
    readonly bone: number;
    readonly target: string;
    readonly slot: number;
    /** The weight the pose had last, in an array so that writing it allocates nothing. */
    readonly last: Float32Array;
}

/** Listener of a clip event. */
export type BrioAnimatorEventListener = (event: Readonly<BrioClipEvent>, clip: string) => void;

class TransformScratch {
    x = 0.5;
    y = 0.5;
    z = 0.5;
}
class QuatScratch {
    x = 0.5;
    y = 0.5;
    z = 0.5;
    w = 0.5;
}
const T = new TransformScratch();
const S = new TransformScratch();
const Q = new QuatScratch();

/**
 * Plays skeletal clips on one character: a base layer and optional masked or additive layers, each fading between
 * clips. `BrioModel.instantiate()` creates one for every model with a skeleton (`object.animator`), and the game
 * advances the animators of its objects and of the active scene by itself, in the `"update"` phase or in the fixed
 * steps (`updateMode`). Playback allocates nothing per frame.
 *
 * @example
 * ```ts
 * const hero = game.assets.getModel("mod_hero").instantiate("hero");
 * hero.animator?.play("Idle");
 * // Later: blend into the run over a quarter of a second
 * hero.animator?.crossFade("Run", 0.25);
 * hero.animator?.onEvent("footstep", () => step.play());
 * ```
 */
export class BrioAnimator {
    readonly #root: BrioObject3D;
    readonly #pose: BrioPose;
    readonly #clips = new Map<string, BrioAnimationClip>();
    readonly #bound = new Map<BrioAnimationClip, BoundClip>();
    readonly #layers: Layer[] = [
        { name: "base", additive: false, weight: 1, mask: undefined, actions: [] },
    ];
    /** Objects that stand for a bone (kept model nodes): they receive its local transform. */
    readonly #nodes: Attachment[] = [];
    /** Weights of morph targets that a bone stands for. */
    readonly #morphs: BoundMorph[] = [];
    /** Objects following a bone in model space (`attach()`). */
    readonly #attachments: Attachment[] = [];
    readonly #postPose: ((pose: BrioPose, deltaTime: number) => void)[] = [];
    /** Seconds since the functions of `postPose()` last ran. */
    readonly #sinceEdit = new Float64Array(1);
    readonly #listeners = new Map<string, Set<BrioAnimatorEventListener>>();
    readonly #finishListeners = new Set<(clip: string, layer: string) => void>();
    /** Weighted mix of the layer being evaluated, and the weight each bone channel received. */
    readonly #mix: Float32Array;
    readonly #mixWeight: Float32Array;
    /** Bones a clip moved in the last evaluation. */
    readonly #animated: Uint8Array;
    readonly #sample = new Float32Array(4);
    /** Scratch numbers handed to the sampler: time, interpolation fraction, blend amount. */
    readonly #clock = new Float64Array(5);
    readonly #spaces = new Map<string, BlendSpace>();
    #rootMotion: RootMotion | undefined;
    readonly #travel = new Float64Array(5);
    readonly #rootCursors = new Uint32Array(8);
    /** Local translation and rotation of the root bone at one time (the 7 first floats of a bone). */
    readonly #rootSample = new Float32Array(8);
    readonly #rootPlaces = new Float64Array(16);
    readonly #rootTurn = new Float64Array(1);
    /** Part of the wait for the next evaluation that has passed (`updateRate`). */
    readonly #wait = new Float64Array(1);
    /** Whether the next update computes the pose whatever `updateRate` says. */
    #fresh: boolean = true;
    /**
     * Movement of the root bone in the last update, in the space of the character (x, y, z), when `setRootMotion()` is
     * on. The array is reused: read it, do not keep it.
     */
    public readonly rootDelta: Float32Array = new Float32Array(3);
    /** Scaled time of the update, in an array for the same reason. */
    readonly #step = new Float64Array(1);
    /** Events and finished clips of the update, reported once the pose is complete. */
    readonly #firedEvents: (BrioClipEvent | undefined)[] = [];
    readonly #firedClips: string[] = [];
    #fired: number = 0;
    readonly #finished: (Action | undefined)[] = [];
    readonly #finishedLayers: string[] = [];
    #finishedCount: number = 0;
    /** Playback rate of the whole animator (`1` is normal, `0` freezes it). */
    public speed: number = 1;
    /**
     * When the animator advances: every frame (`"update"`, default), with the fixed step (`"fixed"`, for motion
     * that drives physics), or only when the game calls `update()` (`"manual"`).
     */
    public updateMode: BrioAnimatorUpdateMode = "update";
    /**
     * Whether the pose is computed while no camera sees the character (defaults to `true`). With `false`, an
     * off-screen character only advances its clock and events, which saves most of its cost in a crowd; it is posed
     * again one frame after it comes back into view.
     */
    public updateOffscreen: boolean = true;
    /**
     * Times per second the pose is computed (`0`, the default, computes it in every update). Clocks, events, fades and
     * root motion still advance in every update. A far character at `15` costs a fraction of one posed in every frame,
     * and animators with a rate share the work over different frames. The pose does not move between evaluations.
     */
    public updateRate: number = 0;
    /**
     * Rates by the size of the character on screen: the one with the smallest `below` above its size replaces
     * `updateRate`. The size is the one that levels of detail use (`BrioLOD`), with the bias of the game's settings, in the
     * largest view that drew the character last. Out of view it keeps its last size.
     *
     * @example
     * ```ts
     * // Every frame up close, 30 times per second from a quarter of the view, 10 in the distance
     * animator.updateRates = [
     *     { below: 0.25, rate: 30 },
     *     { below: 0.06, rate: 10 },
     * ];
     * ```
     */
    public updateRates: readonly BrioAnimatorRate[] = [];

    /**
     * Creates an animator.
     *
     * @param root Object at the root of the character
     * @param pose Pose the clips move, shared with the skinned meshes of the character
     * @param clips Clips available to `play()`
     */
    constructor(root: BrioObject3D, pose: BrioPose, clips: Iterable<BrioAnimationClip> = []) {
        this.#root = root;
        this.#pose = pose;
        const bones = pose.skeleton.boneCount;
        this.#mix = new Float32Array(bones * BONE_FLOATS);
        this.#mixWeight = new Float32Array(bones * 3);
        this.#animated = new Uint8Array(bones);
        for (const clip of clips) this.#clips.set(clip.name, clip);
        this.#wait[0] = (spread += 0.6180339887498949) % 1;
    }

    /**
     * Angle in radians the root bone turned in the last update, about the up axis of the character, when `setRootMotion()`
     * is on with `turn`. Positive turns to the left.
     */
    public get rootTurn(): number {
        return this.#rootTurn[0];
    }

    /** Pose the clips move. Edit it from `postPose()`, or freely while no clip plays. */
    public get pose(): BrioPose {
        return this.#pose;
    }

    /** Skeleton of the character. */
    public get skeleton(): BrioSkeleton {
        return this.#pose.skeleton;
    }

    /** Names of the clips available to `play()`. */
    public get clipNames(): string[] {
        return [...this.#clips.keys()];
    }

    /**
     * Makes a clip available to `play()`; a clip with the same name is replaced.
     *
     * @param clip Clip, from another model with the same bone names or written in code
     * @returns This animator
     */
    public addClip(clip: BrioAnimationClip): this {
        this.#clips.set(clip.name, clip);
        return this;
    }

    /**
     * A copy of the pose as it is now, for `BrioAnimationClip.fromPoses()` or to compare with later.
     *
     * @returns A pose that the animator does not touch
     */
    public capturePose(): BrioPose {
        return this.#pose.clone();
    }

    /**
     * The clip called `name`.
     *
     * @param name Clip name
     * @returns The clip, or `undefined`
     */
    public getClip(name: string): BrioAnimationClip | undefined {
        return this.#clips.get(name);
    }

    /**
     * Name of the clip playing on a layer (the newest one during a fade).
     *
     * @param layer Layer name (defaults to `"base"`)
     * @returns The clip name, or `undefined` when nothing plays
     */
    public current(layer: string = "base"): string | undefined {
        const actions = this.#layer(layer).actions;
        const action = actions[actions.length - 1];
        return action && action.fadeTo > 0 ? action.name : undefined;
    }

    /**
     * Position of the clip playing on a layer, in seconds.
     *
     * @param layer Layer name (defaults to `"base"`)
     * @returns The time, `0` when nothing plays
     */
    public time(layer: string = "base"): number {
        const actions = this.#layer(layer).actions;
        return actions[actions.length - 1]?.time ?? 0;
    }

    /**
     * Plays a clip at once, replacing what the layer played.
     *
     * @param name Clip name
     * @param options Layer, loop, speed and start time
     * @returns This animator
     * @throws {Error} When the animator has no clip or layer with that name
     * @example
     * ```ts
     * animator.play("Jump", { loop: false });
     * ```
     */
    public play(name: string, options: BrioAnimatorPlayOptions = {}): this {
        return this.crossFade(name, 0, options);
    }

    /**
     * Fades from what the layer plays into another clip.
     *
     * @param name Clip name
     * @param seconds Length of the fade (`0` switches at once)
     * @param options Layer, loop, speed and start time
     * @returns This animator
     * @throws {Error} When the animator has no clip or layer with that name
     * @example
     * ```ts
     * animator.crossFade(speed > 3 ? "Run" : "Walk", 0.2);
     * ```
     */
    public crossFade(name: string, seconds: number, options: BrioAnimatorPlayOptions = {}): this {
        const layer = this.#layer(options.layer ?? "base");
        const space = this.#spaces.get(name);
        const clip = space ? undefined : this.#clipOrThrow(name);
        const speed = options.speed ?? 1;
        const loop = options.loop ?? clip?.loop ?? true;
        const actions = layer.actions;
        const current = actions[actions.length - 1];
        if (current && current.name === name && current.fadeTo > 0 && !options.restart) {
            current.speed = speed;
            current.loop = loop;
            if (options.time !== undefined) current.time = options.time;
            return this;
        }
        const fade = seconds > 0 ? 1 / seconds : 0;
        if (fade === 0) actions.length = 0;
        else {
            for (const action of actions) {
                action.fadeTo = 0;
                action.fadeRate = action.weight * fade;
            }
        }
        // A fade with nothing below it on the base layer would only blend with the rest pose: it starts whole
        const whole = fade === 0 || (actions.length === 0 && layer === this.#layers[0]);
        if (whole) this.#fresh = true;
        actions.push({
            ...this.#source(name),
            time:
                options.time ?? (speed < 0 ? (space?.mix[BLEND_TOTAL] ?? clip?.duration ?? 0) : 0),
            speed,
            loop,
            weight: whole ? 1 : 0,
            fadeTo: 1,
            fadeRate: fade,
            finished: false,
        });
        return this;
    }

    /**
     * Length of a clip or a blend space, in seconds at normal speed.
     *
     * @param name Name of a clip or a blend space
     * @returns The length (the one of its longest clip, for a blend space), or `undefined` when there is no such name
     */
    public duration(name: string): number | undefined {
        return this.#spaces.get(name)?.mix[BLEND_TOTAL] ?? this.#clips.get(name)?.duration;
    }

    /**
     * Adds a blend space: clips placed along one value, such as idle, walk and run along the speed. It is played by its
     * name like a clip, and `setBlend()` moves the value. The two clips around the value are mixed at the same part of
     * their length, so the feet of a walk and a run stay together when both start with the same foot.
     *
     * Clips placed by two values, such as walking in every direction, are joined into triangles, and the three clips around
     * the value are mixed. Values outside play the nearest mix at the border.
     *
     * Only the clip with the larger share reports its events. The time of a blend space counts in its longest clip.
     *
     * @param name Name for `play()`, `crossFade()` and `setBlend()`
     * @param points At least two clips, each with its own value, in any order; with two values, at least three clips that
     * are not on one line
     * @returns This animator
     * @throws {Error} When the name is taken, a clip does not exist, or two clips share a value
     * @example
     * ```ts
     * animator
     *     .addBlendSpace("Move", [
     *         { clip: "Idle", at: 0 },
     *         { clip: "Walk", at: 1.5 },
     *         { clip: "Run", at: 4.5 },
     *     ])
     *     .play("Move");
     * // Every frame
     * animator.setBlend("Move", speed);
     *
     * // Two values: to the side and forward
     * animator.addBlendSpace("Strafe", [
     *     { clip: "Idle", at: [0, 0] },
     *     { clip: "Walk", at: [0, 1] },
     *     { clip: "WalkBack", at: [0, -1] },
     *     { clip: "StepLeft", at: [-1, 0] },
     *     { clip: "StepRight", at: [1, 0] },
     * ]);
     * animator.setBlend("Strafe", side, forward);
     * ```
     */
    public addBlendSpace(name: string, points: readonly BrioBlendSpacePoint[]): this {
        const where = `BrioAnimator of '${this.#root.name}': blend space '${name}'`;
        if (this.#spaces.has(name) || this.#clips.has(name)) {
            throw new Error(`${where}: the name is already used.`);
        }
        const isPlane = points.every(({ at }) => typeof at !== "number");
        if (!isPlane && points.some(({ at }) => typeof at !== "number")) {
            throw new Error(`${where} has clips at one value and clips at two.`);
        }
        const places = points.map(({ clip, at }) => ({
            clip: this.#clipOrThrow(clip),
            x: typeof at === "number" ? at : at[0],
            y: typeof at === "number" ? 0 : at[1],
        }));
        if (!isPlane) places.sort((a, b) => a.x - b.x);
        if (
            places.length < 2 ||
            places.some(
                (a, i) =>
                    !Number.isFinite(a.x + a.y) ||
                    places.some((b, k) => k < i && a.x === b.x && a.y === b.y),
            )
        ) {
            throw new Error(`${where} needs two or more clips, each at a value of its own.`);
        }
        const clips = places.map(({ clip }) => clip);
        const x = Float64Array.from(places, (place) => place.x);
        const y = isPlane ? Float64Array.from(places, (place) => place.y) : undefined;
        const triangles = y ? blendTriangles(x, y) : new Int32Array(0);
        if (y && triangles.length === 0) {
            throw new Error(
                `${where} has every clip on one line: place them by one value, or add a clip beside the line.`,
            );
        }
        const longest = Math.max(...clips.map((clip) => clip.duration));
        const space: BlendSpace = {
            clips,
            x,
            y,
            triangles,
            mix: Float64Array.of(y ? 0 : x[0], 0, 0, longest, 0, 0, 0),
            active: new Int32Array(BLEND_PARTS),
        };
        locate(space);
        this.#spaces.set(name, space);
        return this;
    }

    /**
     * Moves the value of a blend space. Values beyond the first and last clip play that clip alone.
     *
     * @param name Name of the blend space
     * @param value New value
     * @param second New second value, for a space whose clips are placed by two (defaults to `0`)
     * @returns This animator
     * @throws {Error} When the animator has no such blend space
     */
    public setBlend(name: string, value: number, second: number = 0): this {
        const space = this.#spaces.get(name);
        if (!space) {
            throw new Error(`BrioAnimator of '${this.#root.name}' has no blend space '${name}'.`);
        }
        if (space.mix[BLEND_X] === value && space.mix[BLEND_Y] === second) return this;
        space.mix[BLEND_X] = value;
        space.mix[BLEND_Y] = second;
        locate(space);
        return this;
    }

    /**
     * Lets the clips move the character (root motion): the movement of one bone is taken out of the pose and moves the
     * object instead, so the feet do not slide and a lunge ends where the clip puts it. The clips of the base layer
     * count, by their weights. With `turn`, the character also turns with the bone.
     *
     * The bone stays at its rest position along the taken axes, and with `turn` it faces the way it does at rest. The bones above it are expected not to move.
     *
     * @param options Bone, axes and who moves the object; `undefined` turns root motion off
     * @returns This animator
     * @throws {Error} When the skeleton has no such bone
     * @example
     * ```ts
     * animator.setRootMotion({ bone: "Hips" }).play("Walk");
     * // A clip that turns around leaves the character facing the other way
     * animator.setRootMotion({ bone: "Hips", turn: true }).play("TurnBack", { loop: false });
     * ```
     */
    public setRootMotion(options: BrioRootMotionOptions | undefined): this {
        this.rootDelta.fill(0);
        this.#rootTurn[0] = 0;
        this.#rootMotion = undefined;
        if (!options) return this;
        const bone = this.#boneOrThrow(options.bone);
        const axes = options.axes ?? "xz";
        const parent = this.skeleton.parents[bone];
        const toModel = Float64Array.of(1, 0, 0, 0, 1, 0, 0, 0, 1);
        const pose = new BrioPose(this.skeleton);
        pose.updateWorld();
        const origin = new Float64Array(3);
        if (parent >= 0) {
            const at = parent * 16;
            for (let i = 0; i < 9; i++) toModel[i] = pose.world[at + ((i / 3) | 0) * 4 + (i % 3)];
            origin.set(pose.world.subarray(at + 12, at + 15));
        }
        // The rotation above the bone, turned back, takes the up axis of the character to this row
        const up = Float64Array.of(toModel[1], toModel[4], toModel[7]);
        const length = Math.sqrt(up[0] * up[0] + up[1] * up[1] + up[2] * up[2]);
        for (let c = 0; c < 3; c++) up[c] /= length;
        this.#rootMotion = {
            bone,
            axes: [
                Number(axes.includes("x")),
                Number(axes.includes("y")),
                Number(axes.includes("z")),
            ],
            apply: options.apply ?? true,
            turn: options.turn ?? false,
            rest: Float64Array.from(pose.world.subarray(bone * 16 + 12, bone * 16 + 15)),
            origin,
            up,
            toModel,
            toBone: invert3(toModel),
        };
        return this;
    }

    /**
     * Stops a layer. The base layer then holds its last pose; other layers stop contributing.
     *
     * @param layer Layer name (defaults to `"base"`)
     * @param seconds Fades out over this time instead of stopping at once
     * @returns This animator
     */
    public stop(layer: string = "base", seconds: number = 0): this {
        const actions = this.#layer(layer).actions;
        if (!(seconds > 0)) {
            actions.length = 0;
            return this;
        }
        for (const action of actions) {
            action.fadeTo = 0;
            action.fadeRate = action.weight / seconds;
        }
        return this;
    }

    /**
     * Adds a layer above the existing ones.
     *
     * @param name Layer name, used by `play({ layer })`
     * @param options Mode, weight and bone mask
     * @returns This animator
     * @throws {Error} When the name is taken or the mask has the wrong length
     * @example
     * ```ts
     * animator.addLayer("upper", { mask: animator.boneMask("Spine") });
     * animator.play("Shoot", { layer: "upper", loop: false });
     * ```
     */
    public addLayer(name: string, options: BrioAnimatorLayerOptions = {}): this {
        if (this.#layers.some((layer) => layer.name === name)) {
            throw new Error(`BrioAnimator of '${this.#root.name}' already has a layer '${name}'.`);
        }
        const mask = options.mask;
        if (mask && mask.length !== this.skeleton.boneCount) {
            throw new RangeError(
                `BrioAnimator layer '${name}': the mask needs ${this.skeleton.boneCount} weights, got ${mask.length}.`,
            );
        }
        this.#layers.push({
            name,
            additive: options.mode === "additive",
            weight: options.weight ?? 1,
            mask,
            actions: [],
        });
        return this;
    }

    /**
     * Sets the weight of a layer.
     *
     * @param name Layer name
     * @param weight Weight in `[0, 1]`
     * @returns This animator
     */
    public setLayerWeight(name: string, weight: number): this {
        this.#layer(name).weight = Math.min(1, Math.max(0, weight));
        return this;
    }

    /**
     * Mask that selects a bone and, by default, everything below it, for `addLayer()`.
     *
     * @param bone Bone name
     * @param options `recursive: false` selects that bone only
     * @returns One weight per bone (`1` selected, `0` not); weights in between may be written into it
     * @throws {Error} When the skeleton has no such bone
     */
    public boneMask(bone: string, options: { recursive?: boolean } = {}): Float32Array {
        const mask = new Float32Array(this.skeleton.boneCount);
        const start = this.#boneOrThrow(bone);
        mask[start] = 1;
        if (options.recursive ?? true) {
            const parents = this.skeleton.parents;
            for (let i = start + 1; i < mask.length; i++) {
                if (parents[i] >= 0 && mask[parents[i]] > 0) mask[i] = 1;
            }
        }
        return mask;
    }

    /**
     * Registers a listener of the events named `name` in any clip (see `BrioAnimationClip.addEvent()`). Listeners
     * run after the pose of the frame is complete, so they may change what plays.
     *
     * @param name Event name
     * @param listener Receives the event and the name of its clip
     * @returns Function that unregisters the listener
     */
    public onEvent(name: string, listener: BrioAnimatorEventListener): () => void {
        let set = this.#listeners.get(name);
        if (!set) this.#listeners.set(name, (set = new Set()));
        set.add(listener);
        return () => {
            this.#listeners.get(name)?.delete(listener);
        };
    }

    /**
     * Registers a listener called when a clip that does not loop reaches its end.
     *
     * @param listener Receives the clip name and the layer name
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * animator.onFinish((clip) => {
     *     if (clip === "Attack") animator.crossFade("Idle", 0.2);
     * });
     * ```
     */
    public onFinish(listener: (clip: string, layer: string) => void): () => void {
        this.#finishListeners.add(listener);
        return () => {
            this.#finishListeners.delete(listener);
        };
    }

    /**
     * Registers a function that edits the pose after the clips are mixed and before anything is drawn: the place
     * for looking at a target, inverse kinematics or springs. It runs on every evaluated frame.
     *
     * The solvers of `@brio-js/core/procedural` run here.
     *
     * @param edit Receives the pose and the seconds since its last call, at the speed of the animator;
     * `pose.updateWorld()` gives up-to-date matrices to read
     * @returns Function that unregisters it
     * @example
     * ```ts
     * const head = animator.skeleton.boneIndex("Head");
     * animator.postPose((pose) => pose.rotate(head, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)));
     * ```
     */
    public postPose(edit: (pose: BrioPose, deltaTime: number) => void): () => void {
        this.#postPose.push(edit);
        return () => {
            const at = this.#postPose.indexOf(edit);
            if (at >= 0) this.#postPose.splice(at, 1);
        };
    }

    /**
     * Makes an object follow a bone (a sword in a hand). The object becomes a child of the character, and its
     * transform is written every evaluated frame: give the visible part its own offset by nesting it in a group.
     *
     * @param object Object to attach
     * @param bone Bone name
     * @returns Function that stops following and detaches the object
     * @throws {Error} When the skeleton has no such bone
     * @example
     * ```ts
     * const grip = new BrioObject3D("grip").addChild(sword);
     * hero.animator?.attach(grip, "Hand.R");
     * ```
     */
    public attach(object: BrioObject3D, bone: string): () => void {
        const attachment: Attachment = { object, bone: this.#boneOrThrow(bone) };
        this.#root.addChild(object);
        this.#attachments.push(attachment);
        this.#pose.updateWorld();
        this.#follow(attachment);
        return () => {
            const at = this.#attachments.indexOf(attachment);
            if (at < 0) return;
            this.#attachments.splice(at, 1);
            this.#root.removeChild(object);
        };
    }

    /**
     * Links an object that stands for a bone in the object tree (a model node kept by `instantiate()`): clips that
     * move the bone move the object.
     *
     * @internal
     */
    public bindNode(object: BrioObject3D, bone: number): void {
        this.#nodes.push({ object, bone });
    }

    /**
     * Links the weight of a morph target of `object` to the bone that carries it, in its `x`.
     *
     * @internal
     */
    public bindMorph(object: BrioObject3D, bone: number, target: string): void {
        const state = object.useMorphs();
        const slot = state.slotOf(target);
        const last = new Float32Array(1).fill(this.#pose.local[bone * BONE_FLOATS]);
        this.#morphs.push({ object, state, bone, target, slot, last });
    }

    /**
     * Advances playback and computes the pose. The game calls it; call it yourself only with
     * `updateMode: "manual"`.
     *
     * @param deltaTime Seconds to advance
     */
    public update(deltaTime: number): void {
        this.#step[0] = deltaTime * this.speed;
        this.#sinceEdit[0] += Math.abs(this.#step[0]);
        this.rootDelta.fill(0);
        this.#rootTurn[0] = 0;
        const layers = this.#layers;
        let playing = false;
        for (let l = 0; l < layers.length; l++) {
            const layer = layers[l];
            this.#advance(layer);
            if (layer.actions.length > 0) playing = true;
        }
        if (this.#rootMotion?.apply) this.#moveRoot();
        if (!this.#isDue(deltaTime)) {
            if (this.#fired > 0 || this.#finishedCount > 0) this.#report();
            return;
        }
        const pose = this.#pose;
        const seen = pose.takeSeen();
        if ((playing || this.#postPose.length > 0) && (seen || this.updateOffscreen)) {
            if (playing) {
                this.#evaluate();
                // Before the edits too, which read the matrices of this pose
                pose.markChanged();
            }
            if (this.#postPose.length > 0) {
                const elapsed = this.#sinceEdit[0];
                this.#sinceEdit[0] = 0;
                for (let i = 0; i < this.#postPose.length; i++) this.#postPose[i](pose, elapsed);
            }
            pose.markChanged();
            this.#placeObjects(playing);
        }
        if (this.#fired > 0 || this.#finishedCount > 0) this.#report();
    }

    /**
     * Captures what plays, for `restoreState()`.
     *
     * @returns Plain data: clip names, times and weights
     */
    public captureState(): BrioAnimatorState {
        const blends: Record<string, number> = {};
        const blendsY: Record<string, number> = {};
        for (const [name, { mix, y }] of this.#spaces) {
            blends[name] = mix[BLEND_X];
            if (y) blendsY[name] = mix[BLEND_Y];
        }
        return {
            speed: this.speed,
            ...(this.#spaces.size > 0 && { blends }),
            ...(Object.keys(blendsY).length > 0 && { blendsY }),
            layers: this.#layers.map((layer) => ({
                name: layer.name,
                weight: layer.weight,
                actions: layer.actions.map((action) => ({
                    clip: action.name,
                    time: action.time,
                    speed: action.speed,
                    loop: action.loop,
                    weight: action.weight,
                    fadeTo: action.fadeTo,
                    fadeRate: action.fadeRate,
                    finished: action.finished,
                })),
            })),
        };
    }

    /**
     * Restores what `captureState()` captured and poses the character accordingly. Clips and layers the animator no
     * longer has are skipped.
     *
     * @param state State captured from this animator or from one of the same model
     */
    public restoreState(state: BrioAnimatorState): void {
        this.speed = state.speed;
        for (const [name, value] of Object.entries(state.blends ?? {})) {
            if (this.#spaces.has(name)) this.setBlend(name, value, state.blendsY?.[name]);
        }
        for (const layer of this.#layers) {
            layer.actions.length = 0;
            const saved = state.layers.find((entry) => entry.name === layer.name);
            if (!saved) continue;
            layer.weight = saved.weight;
            for (const action of saved.actions) {
                if (this.duration(action.clip) === undefined) continue;
                layer.actions.push({
                    ...this.#source(action.clip),
                    time: action.time,
                    speed: action.speed,
                    loop: action.loop,
                    weight: action.weight,
                    fadeTo: action.fadeTo,
                    fadeRate: action.fadeRate,
                    finished: action.finished,
                });
            }
        }
        this.#pose.markSeen();
        this.#fresh = true;
        if (this.#layers.some((layer) => layer.actions.length > 0)) this.update(0);
        else {
            this.#pose.reset();
            this.#placeObjects(false);
        }
    }

    /**
     * Creates the animator of a copy of this character: same clips, layers and playback position, its own pose.
     * Listeners and `postPose()` functions are not copied, since they usually refer to one character.
     *
     * @param root Root of the copy
     * @param counterpart Maps an object of this character to the same object of the copy
     * @returns The new animator
     * @internal
     */
    public cloneFor(
        root: BrioObject3D,
        counterpart: (object: BrioObject3D) => BrioObject3D | undefined,
    ): BrioAnimator {
        const pose = new BrioPose(this.skeleton);
        pose.local.set(this.#pose.local);
        const copy = new BrioAnimator(root, pose, this.#clips.values());
        copy.updateMode = this.updateMode;
        copy.updateOffscreen = this.updateOffscreen;
        copy.updateRate = this.updateRate;
        copy.updateRates = this.updateRates;
        copy.#rootMotion = this.#rootMotion;
        for (const [name, space] of this.#spaces) {
            copy.#spaces.set(name, {
                ...space,
                mix: space.mix.slice(),
                active: space.active.slice(),
            });
        }
        for (const layer of this.#layers.slice(1)) {
            copy.addLayer(layer.name, {
                mode: layer.additive ? "additive" : "override",
                weight: layer.weight,
                mask: layer.mask,
            });
        }
        for (const { object, bone } of this.#nodes) {
            const twin = counterpart(object);
            if (twin) copy.#nodes.push({ object: twin, bone });
        }
        for (const { object, bone, target } of this.#morphs) {
            const twin = counterpart(object);
            if (twin) copy.bindMorph(twin, bone, target);
        }
        for (const { object, bone } of this.#attachments) {
            const twin = counterpart(object);
            if (twin) copy.#attachments.push({ object: twin, bone });
        }
        const state = this.captureState();
        copy.speed = state.speed;
        if (state.layers.some((layer) => layer.actions.length > 0)) copy.restoreState(state);
        return copy;
    }

    #clipOrThrow(name: string): BrioAnimationClip {
        const clip = this.#clips.get(name);
        if (clip) return clip;
        const names = [...this.clipNames, ...this.#spaces.keys()].join(", ") || "none";
        throw new Error(
            `BrioAnimator of '${this.#root.name}' has no clip '${name}' (it has: ${names}).`,
        );
    }

    /** What an action plays, bound to this skeleton. The name is known to exist. */
    #source(name: string): Pick<Action, "name" | "space" | "bounds" | "cursors"> {
        const space = this.#spaces.get(name);
        const clips = space?.clips ?? [this.#clipOrThrow(name)];
        return {
            name,
            space,
            bounds: clips.map((clip) => this.#bind(clip)),
            cursors: clips.map((clip) => new Uint32Array(clip.tracks.length)),
        };
    }

    /** Whether this update computes the pose, under `updateRate` and `updateRates`. */
    #isDue(deltaTime: number): boolean {
        const wait = this.#wait;
        const size = this.#pose.screenSize;
        let rate = this.updateRate;
        let nearest = Infinity;
        for (let i = 0; i < this.updateRates.length; i++) {
            const step = this.updateRates[i];
            if (size[0] >= step.below || step.below >= nearest) continue;
            nearest = step.below;
            rate = step.rate;
        }
        if (rate > 0) {
            wait[0] += Math.abs(deltaTime) * rate;
            // A little early rather than a frame late when the frames add up to just under the wait
            if (wait[0] < 1 - 1e-6 && !this.#fresh) return false;
            wait[0] = Math.max(0, wait[0] - Math.floor(wait[0] + 1e-6));
        }
        this.#fresh = false;
        return true;
    }

    #layer(name: string): Layer {
        for (let i = 0; i < this.#layers.length; i++) {
            if (this.#layers[i].name === name) return this.#layers[i];
        }
        throw new Error(`BrioAnimator of '${this.#root.name}' has no layer '${name}'.`);
    }

    #boneOrThrow(bone: string): number {
        const index = this.skeleton.boneIndex(bone);
        if (index < 0) {
            throw new Error(
                `BrioAnimator of '${this.#root.name}': the skeleton '${this.skeleton.name}' has no bone '${bone}'.`,
            );
        }
        return index;
    }

    /** Resolves the tracks of `clip` to bone indices, once per clip. */
    #bind(clip: BrioAnimationClip): BoundClip {
        const cached = this.#bound.get(clip);
        const tracks = clip.tracks;
        if (cached && cached.trackCount === tracks.length) return cached;
        const skeleton = this.skeleton;
        const bones = new Int32Array(tracks.length);
        const reference = new Float32Array(tracks.length * 4);
        const cursor = new Uint32Array(1);
        this.#clock[0] = 0;
        for (let i = 0; i < tracks.length; i++) {
            const track = tracks[i];
            const known = track.boneIndex;
            bones[i] =
                known !== undefined && skeleton.boneNames[known] === track.bone
                    ? known
                    : skeleton.boneIndex(track.bone);
            if (track.reference) reference.set(track.reference, i * 4);
            else sampleTrack(track, this.#clock, cursor, 0, reference, i * 4);
        }
        const bound: BoundClip = { clip, trackCount: tracks.length, bones, reference };
        this.#bound.set(clip, bound);
        return bound;
    }

    /** Moves the clocks and fades of a layer, drops faded clips and records events. */
    #advance(layer: Layer): void {
        const elapsed = Math.abs(this.#step[0]);
        const actions = layer.actions;
        const motion = layer === this.#layers[0] ? this.#rootMotion : undefined;
        let kept = 0;
        let total = 0;
        for (let i = 0; i < actions.length; i++) {
            const action = actions[i];
            if (action.weight !== action.fadeTo) {
                const step = action.fadeRate * elapsed;
                if (action.weight < action.fadeTo) {
                    action.weight = Math.min(action.fadeTo, action.weight + step);
                } else {
                    action.weight = Math.max(action.fadeTo, action.weight - step);
                }
            }
            if (action.weight <= 0 && action.fadeTo <= 0) continue;
            actions[kept++] = action;
            this.#advanceClock(layer, action);
            total += action.weight;
            if (motion) this.#travelRoot(action, motion);
        }
        // The weights of three clips fading at once can add up to more than one, and the pose averages them too
        if (motion && total > 1) {
            this.#rootTurn[0] /= total;
            for (let c = 0; c < 3; c++) this.rootDelta[c] /= total;
        }
        if (kept < actions.length) actions.length = kept;
    }

    #advanceClock(layer: Layer, action: Action): void {
        const space = action.space;
        // A blend space counts in its longest clip and runs faster when the mix of this moment is shorter
        let heavier = 0;
        if (space) {
            const { mix, active } = space;
            let part = 0;
            for (let i = 1; i < BLEND_PARTS; i++) {
                if (mix[BLEND_SHARES + i] > mix[BLEND_SHARES + part]) part = i;
            }
            heavier = active[part];
        }
        const clip = action.bounds[heavier].clip;
        const travel = this.#travel;
        // Through the array: a value that is a field on one path and an array element on the other gets boxed
        travel[LENGTH] = travel[MIXED] = clip.duration;
        if (space) {
            travel[LENGTH] = space.mix[BLEND_TOTAL];
            travel[MIXED] = space.mix[BLEND_LENGTH];
        }
        const duration = travel[LENGTH];
        const mixed = travel[MIXED];
        const delta = mixed > 0 ? (this.#step[0] * action.speed * duration) / mixed : 0;
        travel[FROM] = travel[TO] = action.time;
        travel[ROUNDS] = 0;
        if (action.finished || delta === 0 || !(duration > 0)) return;
        // Only the clip fading in (or playing whole) reports events
        const events = clip.events.length > 0 && action.fadeTo > 0;
        // From the time of the action to the time of the clip that reports
        const scale = clip.duration / duration;
        let from = action.time;
        let to = from + delta;
        if (!action.loop) {
            if (to >= duration || to <= 0) {
                to = delta > 0 ? duration : 0;
                action.finished = true;
                if (action.fadeTo > 0) {
                    this.#finished[this.#finishedCount] = action;
                    this.#finishedLayers[this.#finishedCount++] = layer.name;
                }
            }
            if (events) this.#collect(clip, from * scale, to * scale, action.finished);
            action.time = travel[TO] = to;
            return;
        }
        for (let wraps = 0; wraps < MAX_WRAPS; wraps++) {
            if (to >= duration) {
                if (events) this.#collect(clip, from * scale, clip.duration, true);
                to -= duration;
                from = 0;
            } else if (to < 0) {
                if (events) this.#collect(clip, from * scale, 0, true);
                to += duration;
                from = duration;
            } else break;
        }
        // A step longer than the wraps above: only the position is kept
        if (to >= duration || to < 0) to = ((to % duration) + duration) % duration;
        if (events) this.#collect(clip, from * scale, to * scale, false);
        travel[ROUNDS] = Math.round((travel[FROM] + delta - to) / duration);
        action.time = travel[TO] = to;
    }

    /** Adds the way the root bone went in this step of `action` to `rootDelta`, by the weight of the action. */
    #travelRoot(action: Action, motion: RootMotion): void {
        const { space, bounds } = action;
        const clock = this.#clock;
        const travel = this.#travel;
        const places = this.#rootPlaces;
        for (let part = 0; part < BLEND_PARTS; part++) {
            const weight = space
                ? space.mix[BLEND_SHARES + part] * action.weight
                : part === 0
                  ? action.weight
                  : 0;
            if (weight <= 0) continue;
            const bound = bounds[space ? space.active[part] : 0];
            const moves = rootTrack(bound, motion.bone, "translation");
            const turns = motion.turn ? rootTrack(bound, motion.bone, "rotation") : -1;
            if (moves < 0 && turns < 0) continue;
            const length = bound.clip.duration;
            const scale = space ? length / space.mix[BLEND_TOTAL] : 1;
            clock[0] = travel[FROM] * scale;
            this.#placeRoot(bound, motion, moves, turns, PLACE_FROM);
            clock[0] = travel[TO] * scale;
            this.#placeRoot(bound, motion, moves, turns, PLACE_TO);
            clock[0] = 0;
            this.#placeRoot(bound, motion, moves, turns, PLACE_START);
            clock[0] = length;
            this.#placeRoot(bound, motion, moves, turns, PLACE_END);
            // Each round begins where the one before ended, so the place after the step follows from whole rounds
            const rounds = Math.min(MAX_ROUNDS, Math.abs(travel[ROUNDS]));
            const first = travel[ROUNDS] > 0 ? PLACE_START : PLACE_END;
            const last = travel[ROUNDS] > 0 ? PLACE_END : PLACE_START;
            for (let i = 0; i < rounds; i++) {
                relativeTo(places, first, PLACE_TO);
                placeIn(places, last, PLACE_TO);
            }
            relativeTo(places, PLACE_FROM, PLACE_TO);
            for (let c = 0; c < 3; c++) {
                this.rootDelta[c] += places[PLACE_TO + c] * weight * motion.axes[c];
            }
            const turn = places[PLACE_TO + 3];
            this.#rootTurn[0] += (turn - Math.round(turn / TURN) * TURN) * weight;
        }
    }

    /** Writes into `#rootPlaces` where the clip puts the character at the time in `#clock`. */
    #placeRoot(
        bound: BoundClip,
        motion: RootMotion,
        moves: number,
        turns: number,
        at: number,
    ): void {
        const sample = this.#rootSample;
        const rest = this.skeleton.rest;
        const o = motion.bone * BONE_FLOATS;
        const cursor = at >> 1;
        const tracks = bound.clip.tracks;
        for (let c = 0; c < 7; c++) sample[c] = rest[o + c];
        if (moves >= 0) {
            sampleTrack(tracks[moves], this.#clock, this.#rootCursors, cursor, sample, 0);
            sample[3] = rest[o + 3];
        }
        if (turns >= 0) {
            sampleTrack(tracks[turns], this.#clock, this.#rootCursors, cursor + 1, sample, 3);
        }
        characterPlace(motion, sample, 0, rest, this.#rootPlaces, at);
    }

    /** Moves the character object by `rootDelta`, turned and scaled like the object, and turns it by `rootTurn`. */
    #moveRoot(): void {
        this.#shiftRoot();
        const turn = this.#rootTurn[0];
        if (turn === 0) return;
        const transform = this.#root.transform;
        const q = transform.quaternion;
        const s = Math.sin(turn / 2);
        const c = Math.cos(turn / 2);
        const { x, y, z, w } = q;
        // Scaled back to length 1, or the error of thousands of small turns would add up
        const k = 1 / Math.sqrt(x * x + y * y + z * z + w * w);
        Q.x = (x * c - z * s) * k;
        Q.y = (y * c + w * s) * k;
        Q.z = (z * c + x * s) * k;
        Q.w = (w * c - y * s) * k;
        transform.quaternion = Q;
    }

    #shiftRoot(): void {
        const d = this.rootDelta;
        if (d[0] === 0 && d[1] === 0 && d[2] === 0) return;
        const transform = this.#root.transform;
        // The matrix holds the turn, the scale and the position, and reading it boxes nothing
        const m = transform.localMatrix;
        const buffer = transform.ecsBuffer;
        if (buffer) {
            // Straight into the slot of the object, like physics does: the setter would box three numbers
            const o = transform.ecsOffset;
            for (let r = 0; r < 3; r++) {
                buffer[o + r] += m[r] * d[0] + m[4 + r] * d[1] + m[8 + r] * d[2];
            }
            transform.positionWritten();
            return;
        }
        T.x = m[12] + m[0] * d[0] + m[4] * d[1] + m[8] * d[2];
        T.y = m[13] + m[1] * d[0] + m[5] * d[1] + m[9] * d[2];
        T.z = m[14] + m[2] * d[0] + m[6] * d[1] + m[10] * d[2];
        transform.position = T;
    }

    /** Puts the root bone back to its rest position along the axes that move the character, and to its heading. */
    #holdRoot(motion: RootMotion, local: Float32Array): void {
        const rest = this.skeleton.rest;
        const { bone, axes, toBone, up } = motion;
        const o = bone * BONE_FLOATS;
        const places = this.#rootPlaces;
        characterPlace(motion, local, o, rest, places, 0);
        // What the character does not take stays in the pose, seen from the character
        for (let c = 0; c < 3; c++) if (axes[c] === 1) places[c] = 0;
        const turn = places[3];
        const s = Math.sin(turn);
        const c = Math.cos(turn);
        const x = places[0] * c - places[2] * s;
        const y = places[1];
        const z = places[2] * c + places[0] * s;
        for (let i = 0; i < 3; i++) {
            local[o + i] = rest[o + i] + toBone[i] * x + toBone[3 + i] * y + toBone[6 + i] * z;
        }
        if (turn === 0) return;
        const k = -Math.sin(turn / 2);
        const w = Math.cos(turn / 2);
        const ax = up[0] * k;
        const ay = up[1] * k;
        const az = up[2] * k;
        const bx = local[o + 3];
        const by = local[o + 4];
        const bz = local[o + 5];
        const bw = local[o + 6];
        local[o + 3] = w * bx + ax * bw + ay * bz - az * by;
        local[o + 4] = w * by - ax * bz + ay * bw + az * bx;
        local[o + 5] = w * bz + ax * by - ay * bx + az * bw;
        local[o + 6] = w * bw - ax * bx - ay * by - az * bz;
    }

    /** Records the events crossed between two times: `[from, to)` forward, `(to, from]` backward. */
    #collect(clip: BrioAnimationClip, from: number, to: number, withEnd: boolean): void {
        const events = clip.events;
        for (let i = 0; i < events.length; i++) {
            const t = events[i].time;
            const crossed =
                to >= from
                    ? t >= from && (t < to || (withEnd && t === to))
                    : t <= from && (t > to || (withEnd && t === to));
            if (!crossed) continue;
            this.#firedEvents[this.#fired] = events[i];
            this.#firedClips[this.#fired++] = clip.name;
        }
    }

    /** Calls the listeners of the events and finished clips recorded in this update. */
    #report(): void {
        const fired = this.#fired;
        const finished = this.#finishedCount;
        this.#fired = 0;
        this.#finishedCount = 0;
        for (let i = 0; i < fired; i++) {
            const event = this.#firedEvents[i];
            this.#firedEvents[i] = undefined;
            const listeners = event && this.#listeners.get(event.name);
            if (!event || !listeners) continue;
            for (const listener of listeners) listener(event, this.#firedClips[i]);
        }
        for (let i = 0; i < finished; i++) {
            const action = this.#finished[i];
            this.#finished[i] = undefined;
            if (!action) continue;
            for (const listener of this.#finishListeners) {
                listener(action.name, this.#finishedLayers[i]);
            }
        }
    }

    /** Mixes the layers into the pose, starting from the rest pose. */
    #evaluate(): void {
        const local = this.#pose.local;
        local.set(this.skeleton.rest);
        this.#animated.fill(0);
        const layers = this.#layers;
        for (let l = 0; l < layers.length; l++) {
            const layer = layers[l];
            if (layer.actions.length === 0 || layer.weight <= 0) continue;
            this.#mixWeight.fill(0);
            for (let i = 0; i < layer.actions.length; i++) {
                this.#accumulate(layer.actions[i], layer.additive);
            }
            this.#applyLayer(layer, local);
        }
        if (this.#rootMotion) this.#holdRoot(this.#rootMotion, local);
    }

    /** Adds what an action plays to the layer mix. */
    #accumulate(action: Action, additive: boolean): void {
        if (action.weight <= 0) return;
        const { space, bounds, cursors } = action;
        const clock = this.#clock;
        if (!space) {
            clock[CLIP_TIME] = action.time;
            clock[CLIP_WEIGHT] = action.weight;
            this.#mixClip(bounds[0], cursors[0], additive);
            return;
        }
        for (let part = 0; part < BLEND_PARTS; part++) {
            const weight = space.mix[BLEND_SHARES + part];
            if (weight <= 0) continue;
            const at = space.active[part];
            clock[CLIP_TIME] =
                space.mix[BLEND_TOTAL] > 0
                    ? (action.time / space.mix[BLEND_TOTAL]) * bounds[at].clip.duration
                    : 0;
            clock[CLIP_WEIGHT] = action.weight * weight;
            this.#mixClip(bounds[at], cursors[at], additive);
        }
    }

    /**
     * Adds the sample of one clip to the layer mix, as a running weighted average per bone channel. The time and weight
     * travel in `#clock` (`CLIP_*`).
     */
    #mixClip(bound: BoundClip, cursors: Uint32Array, additive: boolean): void {
        const { clip, bones, reference } = bound;
        const tracks = clip.tracks;
        const sample = this.#sample;
        const clock = this.#clock;
        const mix = this.#mix;
        const weights = this.#mixWeight;
        const time = clock[CLIP_TIME];
        const weight = clock[CLIP_WEIGHT];
        const count = Math.min(tracks.length, bones.length);
        for (let i = 0; i < count; i++) {
            const bone = bones[i];
            if (bone < 0) continue;
            const track = tracks[i];
            clock[0] = time;
            sampleTrack(track, clock, cursors, i, sample, 0);
            if (additive) toDelta(sample, reference, i * 4, track.path);
            const o = bone * BONE_FLOATS + CHANNEL_OFFSET[track.path];
            const w = bone * 3 + CHANNEL_INDEX[track.path];
            const before = weights[w];
            const total = before + weight;
            weights[w] = total;
            const rotation = track.path === "rotation";
            if (before === 0) {
                for (let c = 0; c < (rotation ? 4 : 3); c++) mix[o + c] = sample[c];
                continue;
            }
            const k = weight / total;
            if (rotation) {
                clock[2] = k;
                slerpInto(mix, o, sample, 0, clock, 2);
            } else {
                for (let c = 0; c < 3; c++) mix[o + c] += (sample[c] - mix[o + c]) * k;
            }
        }
    }

    /** Blends the mix of a layer over `local`, by its weight, its mask and the weight each channel received. */
    #applyLayer(layer: Layer, local: Float32Array): void {
        const mix = this.#mix;
        const weights = this.#mixWeight;
        const mask = layer.mask;
        const clock = this.#clock;
        const bones = this.skeleton.boneCount;
        for (let bone = 0; bone < bones; bone++) {
            const strength = mask ? layer.weight * mask[bone] : layer.weight;
            if (strength <= 0) continue;
            const o = bone * BONE_FLOATS;
            const kt = Math.min(1, weights[bone * 3]) * strength;
            const kr = Math.min(1, weights[bone * 3 + 1]) * strength;
            const ks = Math.min(1, weights[bone * 3 + 2]) * strength;
            if (kt <= 0 && kr <= 0 && ks <= 0) continue;
            this.#animated[bone] = 1;
            if (layer.additive) {
                for (let c = 0; c < 3; c++) {
                    if (kt > 0) local[o + c] += mix[o + c] * kt;
                    if (ks > 0) local[o + 7 + c] *= 1 + (mix[o + 7 + c] - 1) * ks;
                }
                if (kr > 0) {
                    clock[2] = kr;
                    addRotation(local, o + 3, mix, o + 3, clock);
                }
                continue;
            }
            for (let c = 0; c < 3; c++) {
                if (kt > 0) local[o + c] += (mix[o + c] - local[o + c]) * kt;
                if (ks > 0) local[o + 7 + c] += (mix[o + 7 + c] - local[o + 7 + c]) * ks;
            }
            if (kr >= 1) {
                for (let c = 3; c < 7; c++) local[o + c] = mix[o + c];
            } else if (kr > 0) {
                clock[2] = kr;
                slerpInto(local, o + 3, mix, o + 3, clock, 2);
            }
        }
    }

    /** Writes the pose into the objects that follow bones. */
    #placeObjects(onlyAnimated: boolean): void {
        const local = this.#pose.local;
        for (let i = 0; i < this.#nodes.length; i++) {
            const { object, bone } = this.#nodes[i];
            if (onlyAnimated && this.#postPose.length === 0 && this.#animated[bone] === 0) continue;
            const o = bone * BONE_FLOATS;
            T.x = local[o];
            T.y = local[o + 1];
            T.z = local[o + 2];
            Q.x = local[o + 3];
            Q.y = local[o + 4];
            Q.z = local[o + 5];
            Q.w = local[o + 6];
            S.x = local[o + 7];
            S.y = local[o + 8];
            S.z = local[o + 9];
            writeTransform(object);
        }
        for (let i = 0; i < this.#morphs.length; i++) {
            const { state, bone, slot, last } = this.#morphs[i];
            const at = bone * BONE_FLOATS;
            // Only when the clips change it, so that a weight set by hand holds while they leave it alone
            if (last[0] === local[at]) continue;
            last[0] = local[at];
            state.write(slot, local, at);
        }
        if (this.#attachments.length === 0) return;
        this.#pose.updateWorld();
        for (let i = 0; i < this.#attachments.length; i++) this.#follow(this.#attachments[i]);
    }

    /** Places an attached object at the model-space transform of its bone. */
    #follow(attachment: Attachment): void {
        decompose(this.#pose.world, attachment.bone * 16);
        writeTransform(attachment.object);
    }
}

/** Finds the clips around the value of a blend space, the share of each and the length of their mix. */
function locate(space: BlendSpace): void {
    const { x, y, clips, mix, active } = space;
    if (y) locateInTriangles(space, x, y);
    else {
        const value = mix[BLEND_X];
        let lower = 0;
        while (lower < x.length - 2 && value >= x[lower + 1]) lower++;
        const share = Math.min(1, Math.max(0, (value - x[lower]) / (x[lower + 1] - x[lower])));
        active[0] = lower;
        active[1] = active[2] = lower + 1;
        mix[BLEND_SHARES] = 1 - share;
        mix[BLEND_SHARES + 1] = share;
        mix[BLEND_SHARES + 2] = 0;
    }
    // A clip without a length (a still pose) follows the rhythm of the others
    let length = 0;
    let moving = 0;
    let longest = 0;
    for (let part = 0; part < BLEND_PARTS; part++) {
        const duration = clips[active[part]].duration;
        if (!(duration > 0)) continue;
        length += duration * mix[BLEND_SHARES + part];
        moving += mix[BLEND_SHARES + part];
        longest = Math.max(longest, duration);
    }
    mix[BLEND_LENGTH] = moving > 0 ? length / moving : longest;
}

/** Finds the triangle around the value of a space with two, or the nearest point of its border. */
function locateInTriangles(space: BlendSpace, x: Float64Array, y: Float64Array): void {
    const { triangles, mix, active } = space;
    const px = mix[BLEND_X];
    const py = mix[BLEND_Y];
    let nearest = Infinity;
    for (let t = 0; t < triangles.length; t += 3) {
        const a = triangles[t];
        const b = triangles[t + 1];
        const c = triangles[t + 2];
        const ofA = (x[c] - x[b]) * (py - y[b]) - (px - x[b]) * (y[c] - y[b]);
        const ofB = (x[a] - x[c]) * (py - y[c]) - (px - x[c]) * (y[a] - y[c]);
        const ofC = (x[b] - x[a]) * (py - y[a]) - (px - x[a]) * (y[b] - y[a]);
        if (ofA >= 0 && ofB >= 0 && ofC >= 0) {
            const whole = ofA + ofB + ofC;
            active[0] = a;
            active[1] = b;
            active[2] = c;
            mix[BLEND_SHARES] = ofA / whole;
            mix[BLEND_SHARES + 1] = ofB / whole;
            mix[BLEND_SHARES + 2] = ofC / whole;
            return;
        }
        for (let edge = 0; edge < 3; edge++) {
            const from = triangles[t + edge];
            const to = triangles[t + ((edge + 1) % 3)];
            const dx = x[to] - x[from];
            const dy = y[to] - y[from];
            const along = ((px - x[from]) * dx + (py - y[from]) * dy) / (dx * dx + dy * dy);
            const share = Math.min(1, Math.max(0, along));
            const offX = px - x[from] - dx * share;
            const offY = py - y[from] - dy * share;
            const distance = offX * offX + offY * offY;
            if (distance >= nearest) continue;
            nearest = distance;
            active[0] = from;
            active[1] = active[2] = to;
            mix[BLEND_SHARES] = 1 - share;
            mix[BLEND_SHARES + 1] = share;
            mix[BLEND_SHARES + 2] = 0;
        }
    }
}

/** Track of `bound` that moves or turns `bone`, or `-1`. */
function rootTrack(bound: BoundClip, bone: number, path: "translation" | "rotation"): number {
    const { bones, clip } = bound;
    for (let i = 0; i < bones.length; i++) {
        if (bones[i] === bone && clip.tracks[i].path === path) return i;
    }
    return -1;
}

const TURN = Math.PI * 2;

/**
 * Where a character stands when its root bone has the translation and rotation at `bones[o]` and is at rest inside of it:
 * the position (x, y, z) and the heading about the up axis, `0` unless the motion turns.
 */
function characterPlace(
    motion: RootMotion,
    bones: Float32Array,
    o: number,
    restPose: Float32Array,
    places: Float64Array,
    at: number,
): void {
    const { toModel: m, rest, origin, up } = motion;
    const x = bones[o];
    const y = bones[o + 1];
    const z = bones[o + 2];
    let heading = 0;
    if (motion.turn) {
        const r = motion.bone * BONE_FLOATS + 3;
        const ax = bones[o + 3];
        const ay = bones[o + 4];
        const az = bones[o + 5];
        const aw = bones[o + 6];
        const bx = -restPose[r];
        const by = -restPose[r + 1];
        const bz = -restPose[r + 2];
        const bw = restPose[r + 3];
        // Part of the turn from the rest pose that is about the up axis
        const about =
            up[0] * (aw * bx + ax * bw + ay * bz - az * by) +
            up[1] * (aw * by - ax * bz + ay * bw + az * bx) +
            up[2] * (aw * bz + ax * by - ay * bx + az * bw);
        heading = 2 * Math.atan2(about, aw * bw - ax * bx - ay * by - az * bz);
    }
    const s = Math.sin(heading);
    const c = Math.cos(heading);
    places[at] = origin[0] + m[0] * x + m[3] * y + m[6] * z - (rest[0] * c + rest[2] * s);
    places[at + 1] = origin[1] + m[1] * x + m[4] * y + m[7] * z - rest[1];
    places[at + 2] = origin[2] + m[2] * x + m[5] * y + m[8] * z - (rest[2] * c - rest[0] * s);
    places[at + 3] = heading;
}

/** Turns the place at `p` into the one seen from the place at `from`. */
function relativeTo(places: Float64Array, from: number, p: number): void {
    const x = places[p] - places[from];
    const z = places[p + 2] - places[from + 2];
    const s = Math.sin(places[from + 3]);
    const c = Math.cos(places[from + 3]);
    places[p] = x * c - z * s;
    places[p + 1] -= places[from + 1];
    places[p + 2] = z * c + x * s;
    places[p + 3] -= places[from + 3];
}

/** The opposite: the place at `p`, seen from the place at `from`, becomes one in the space of both. */
function placeIn(places: Float64Array, from: number, p: number): void {
    const x = places[p];
    const z = places[p + 2];
    const s = Math.sin(places[from + 3]);
    const c = Math.cos(places[from + 3]);
    places[p] = places[from] + x * c + z * s;
    places[p + 1] += places[from + 1];
    places[p + 2] = places[from + 2] + z * c - x * s;
    places[p + 3] += places[from + 3];
}

/** Inverse of a column-major 3x3 matrix. */
function invert3(m: Float64Array): Float64Array {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h;
    const B = f * g - d * i;
    const C = d * h - e * g;
    const k = 1 / (a * A + b * B + c * C);
    return Float64Array.of(
        A * k,
        (c * h - b * i) * k,
        (b * f - c * e) * k,
        B * k,
        (a * i - c * g) * k,
        (c * d - a * f) * k,
        C * k,
        (b * g - a * h) * k,
        (a * e - b * d) * k,
    );
}

/** Writes the scratch transform (`T`, `Q`, `S`) into an object. */
function writeTransform(object: BrioObject3D): void {
    const transform = object.transform;
    transform.position = T;
    transform.quaternion = Q;
    transform.scale = S;
}

/** Splits the affine matrix at `m[o]` into the scratch transform (shear is lost, a mirror goes to the x scale). */
function decompose(m: Float32Array, o: number): void {
    let sx = Math.sqrt(m[o] * m[o] + m[o + 1] * m[o + 1] + m[o + 2] * m[o + 2]);
    const sy = Math.sqrt(m[o + 4] * m[o + 4] + m[o + 5] * m[o + 5] + m[o + 6] * m[o + 6]);
    const sz = Math.sqrt(m[o + 8] * m[o + 8] + m[o + 9] * m[o + 9] + m[o + 10] * m[o + 10]);
    const det =
        m[o] * (m[o + 5] * m[o + 10] - m[o + 6] * m[o + 9]) -
        m[o + 4] * (m[o + 1] * m[o + 10] - m[o + 2] * m[o + 9]) +
        m[o + 8] * (m[o + 1] * m[o + 6] - m[o + 2] * m[o + 5]);
    if (det < 0) sx = -sx;
    T.x = m[o + 12];
    T.y = m[o + 13];
    T.z = m[o + 14];
    S.x = sx;
    S.y = sy;
    S.z = sz;
    const ix = sx !== 0 ? 1 / sx : 0;
    const iy = sy !== 0 ? 1 / sy : 0;
    const iz = sz !== 0 ? 1 / sz : 0;
    const r00 = m[o] * ix;
    const r10 = m[o + 1] * ix;
    const r20 = m[o + 2] * ix;
    const r01 = m[o + 4] * iy;
    const r11 = m[o + 5] * iy;
    const r21 = m[o + 6] * iy;
    const r02 = m[o + 8] * iz;
    const r12 = m[o + 9] * iz;
    const r22 = m[o + 10] * iz;
    const trace = r00 + r11 + r22;
    if (trace > 0) {
        const s = Math.sqrt(trace + 1) * 2;
        Q.w = 0.25 * s;
        Q.x = (r21 - r12) / s;
        Q.y = (r02 - r20) / s;
        Q.z = (r10 - r01) / s;
    } else if (r00 > r11 && r00 > r22) {
        const s = Math.sqrt(1 + r00 - r11 - r22) * 2;
        Q.w = (r21 - r12) / s;
        Q.x = 0.25 * s;
        Q.y = (r01 + r10) / s;
        Q.z = (r02 + r20) / s;
    } else if (r11 > r22) {
        const s = Math.sqrt(1 + r11 - r00 - r22) * 2;
        Q.w = (r02 - r20) / s;
        Q.x = (r01 + r10) / s;
        Q.y = 0.25 * s;
        Q.z = (r12 + r21) / s;
    } else {
        const s = Math.sqrt(1 + r22 - r00 - r11) * 2;
        Q.w = (r10 - r01) / s;
        Q.x = (r02 + r20) / s;
        Q.y = (r12 + r21) / s;
        Q.z = 0.25 * s;
    }
}

/** Turns a sample into its difference from the reference: offset, rotation `inverse(ref) * sample`, scale ratio. */
function toDelta(
    sample: Float32Array,
    reference: Float32Array,
    at: number,
    path: "translation" | "rotation" | "scale",
): void {
    if (path === "translation") {
        for (let c = 0; c < 3; c++) sample[c] -= reference[at + c];
        return;
    }
    if (path === "scale") {
        for (let c = 0; c < 3; c++) {
            const r = reference[at + c];
            sample[c] = r !== 0 ? sample[c] / r : 1;
        }
        return;
    }
    const ax = -reference[at];
    const ay = -reference[at + 1];
    const az = -reference[at + 2];
    const aw = reference[at + 3];
    const x = sample[0];
    const y = sample[1];
    const z = sample[2];
    const w = sample[3];
    sample[0] = aw * x + ax * w + ay * z - az * y;
    sample[1] = aw * y - ax * z + ay * w + az * x;
    sample[2] = aw * z + ax * y - ay * x + az * w;
    sample[3] = aw * w - ax * x - ay * y - az * z;
}

/** `q = q * slerp(identity, delta, clock[2])`, in place. */
function addRotation(
    q: Float32Array,
    o: number,
    delta: Float32Array,
    d: number,
    clock: Float64Array,
): void {
    ADD_SCRATCH[0] = ADD_SCRATCH[1] = ADD_SCRATCH[2] = 0;
    ADD_SCRATCH[3] = 1;
    slerpInto(ADD_SCRATCH, 0, delta, d, clock, 2);
    const x = ADD_SCRATCH[0];
    const y = ADD_SCRATCH[1];
    const z = ADD_SCRATCH[2];
    const w = ADD_SCRATCH[3];
    const ax = q[o];
    const ay = q[o + 1];
    const az = q[o + 2];
    const aw = q[o + 3];
    q[o] = aw * x + ax * w + ay * z - az * y;
    q[o + 1] = aw * y - ax * z + ay * w + az * x;
    q[o + 2] = aw * z + ax * y - ay * x + az * w;
    q[o + 3] = aw * w - ax * x - ay * y - az * z;
    normalizeQuat(q, o);
}
const ADD_SCRATCH = new Float32Array(4);
