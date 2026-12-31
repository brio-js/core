import type { BrioObject3D } from "../objects/BrioObject3D";
import {
    normalizeQuat,
    sampleTrack,
    slerpInto,
    type BrioAnimationClip,
    type BrioClipEvent,
} from "./BrioAnimationClip";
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

/** Playback captured by `BrioAnimator.captureState()`. */
export interface BrioAnimatorState {
    readonly speed: number;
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

/** One clip playing on a layer. */
interface Action {
    bound: BoundClip;
    readonly cursors: Uint32Array;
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

interface Attachment {
    readonly object: BrioObject3D;
    readonly bone: number;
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
    /** Objects following a bone in model space (`attach()`). */
    readonly #attachments: Attachment[] = [];
    readonly #postPose: ((pose: BrioPose) => void)[] = [];
    readonly #listeners = new Map<string, Set<BrioAnimatorEventListener>>();
    readonly #finishListeners = new Set<(clip: string, layer: string) => void>();
    /** Weighted mix of the layer being evaluated, and the weight each bone channel received. */
    readonly #mix: Float32Array;
    readonly #mixWeight: Float32Array;
    /** Bones a clip moved in the last evaluation. */
    readonly #animated: Uint8Array;
    readonly #sample = new Float32Array(4);
    /** Scratch numbers handed to the sampler: time, interpolation fraction, blend amount. */
    readonly #clock = new Float64Array(3);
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
        return action && action.fadeTo > 0 ? action.bound.clip.name : undefined;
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
        const clip = this.#clips.get(name);
        if (!clip) {
            throw new Error(
                `BrioAnimator of '${this.#root.name}' has no clip '${name}' (it has: ${this.clipNames.join(", ") || "none"}).`,
            );
        }
        const speed = options.speed ?? 1;
        const loop = options.loop ?? clip.loop;
        const actions = layer.actions;
        const current = actions[actions.length - 1];
        if (current && current.bound.clip === clip && current.fadeTo > 0 && !options.restart) {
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
        const bound = this.#bind(clip);
        actions.push({
            bound,
            cursors: new Uint32Array(clip.tracks.length),
            time: options.time ?? (speed < 0 ? clip.duration : 0),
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
     * @param edit Receives the pose; `pose.updateWorld()` gives it up-to-date matrices to read
     * @returns Function that unregisters it
     * @example
     * ```ts
     * const head = animator.skeleton.boneIndex("Head");
     * animator.postPose((pose) => pose.rotate(head, 0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)));
     * ```
     */
    public postPose(edit: (pose: BrioPose) => void): () => void {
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
     * Advances playback and computes the pose. The game calls it; call it yourself only with
     * `updateMode: "manual"`.
     *
     * @param deltaTime Seconds to advance
     */
    public update(deltaTime: number): void {
        this.#step[0] = deltaTime * this.speed;
        const layers = this.#layers;
        let playing = false;
        for (let l = 0; l < layers.length; l++) {
            const layer = layers[l];
            this.#advance(layer);
            if (layer.actions.length > 0) playing = true;
        }
        const pose = this.#pose;
        const seen = pose.takeSeen();
        if ((playing || this.#postPose.length > 0) && (seen || this.updateOffscreen)) {
            if (playing) this.#evaluate();
            for (let i = 0; i < this.#postPose.length; i++) this.#postPose[i](pose);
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
        return {
            speed: this.speed,
            layers: this.#layers.map((layer) => ({
                name: layer.name,
                weight: layer.weight,
                actions: layer.actions.map((action) => ({
                    clip: action.bound.clip.name,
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
        for (const layer of this.#layers) {
            layer.actions.length = 0;
            const saved = state.layers.find((entry) => entry.name === layer.name);
            if (!saved) continue;
            layer.weight = saved.weight;
            for (const action of saved.actions) {
                const clip = this.#clips.get(action.clip);
                if (!clip) continue;
                layer.actions.push({
                    bound: this.#bind(clip),
                    cursors: new Uint32Array(clip.tracks.length),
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
        for (const { object, bone } of this.#attachments) {
            const twin = counterpart(object);
            if (twin) copy.#attachments.push({ object: twin, bone });
        }
        const state = this.captureState();
        copy.speed = state.speed;
        if (state.layers.some((layer) => layer.actions.length > 0)) copy.restoreState(state);
        return copy;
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
        let kept = 0;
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
        }
        if (kept < actions.length) actions.length = kept;
    }

    #advanceClock(layer: Layer, action: Action): void {
        const clip = action.bound.clip;
        const duration = clip.duration;
        const delta = this.#step[0] * action.speed;
        if (action.finished || delta === 0 || !(duration > 0)) return;
        // Only the clip fading in (or playing whole) reports events
        const events = clip.events.length > 0 && action.fadeTo > 0;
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
            if (events) this.#collect(clip, from, to, action.finished);
            action.time = to;
            return;
        }
        for (let wraps = 0; wraps < MAX_WRAPS; wraps++) {
            if (to >= duration) {
                if (events) this.#collect(clip, from, duration, true);
                to -= duration;
                from = 0;
            } else if (to < 0) {
                if (events) this.#collect(clip, from, 0, true);
                to += duration;
                from = duration;
            } else break;
        }
        // A step longer than the wraps above: only the position is kept
        if (to >= duration || to < 0) to = ((to % duration) + duration) % duration;
        if (events) this.#collect(clip, from, to, false);
        action.time = to;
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
                listener(action.bound.clip.name, this.#finishedLayers[i]);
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
    }

    /** Adds the sample of one clip to the layer mix, as a running weighted average per bone channel. */
    #accumulate(action: Action, additive: boolean): void {
        if (action.weight <= 0) return;
        const { clip, bones, reference } = action.bound;
        const tracks = clip.tracks;
        const sample = this.#sample;
        const clock = this.#clock;
        const mix = this.#mix;
        const weights = this.#mixWeight;
        const count = Math.min(tracks.length, bones.length);
        for (let i = 0; i < count; i++) {
            const bone = bones[i];
            if (bone < 0) continue;
            const track = tracks[i];
            clock[0] = action.time;
            sampleTrack(track, clock, action.cursors, i, sample, 0);
            if (additive) toDelta(sample, reference, i * 4, track.path);
            const o = bone * BONE_FLOATS + CHANNEL_OFFSET[track.path];
            const w = bone * 3 + CHANNEL_INDEX[track.path];
            const before = weights[w];
            const total = before + action.weight;
            weights[w] = total;
            const rotation = track.path === "rotation";
            if (before === 0) {
                for (let c = 0; c < (rotation ? 4 : 3); c++) mix[o + c] = sample[c];
                continue;
            }
            const k = action.weight / total;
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
