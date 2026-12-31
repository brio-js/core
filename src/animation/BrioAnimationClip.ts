import { BONE_FLOATS, type BrioPose, type BrioSkeleton } from "./BrioSkeleton";

/** Bone property an animation track drives. */
export type BrioTrackPath = "translation" | "rotation" | "scale";

/**
 * How a track moves between two keys (glTF names): `"linear"` (rotations take the shortest arc), `"step"` (holds the
 * previous key) or `"cubic"` (a Hermite spline; each key stores in-tangent, value and out-tangent).
 */
export type BrioTrackInterpolation = "linear" | "step" | "cubic";

/** Keys of one property of one bone. */
export interface BrioAnimationTrack {
    /** Name of the bone (or model node) the track drives. */
    readonly bone: string;
    /** Property driven. */
    readonly path: BrioTrackPath;
    /** Interpolation between keys. */
    readonly interpolation: BrioTrackInterpolation;
    /** Key times in seconds, strictly increasing. */
    readonly times: Float32Array;
    /** Key values: 3 floats (4 for rotations) per key, three times as many with `"cubic"`. */
    readonly values: Float32Array;
    /**
     * Index of the bone in the skeleton the clip was loaded with, which tells apart bones that share a name.
     * Without it (or with another skeleton) the bone is found by name.
     */
    readonly boneIndex?: number;
    /** Value that an additive layer measures the track from (`additiveFrom()`); without it, the first frame. */
    readonly reference?: Float32Array;
}

/** A named moment of a clip, reported to `BrioAnimator.onEvent()` when playback crosses it. */
export interface BrioClipEvent {
    /** Time in seconds from the start of the clip. */
    readonly time: number;
    /** Name listeners register for. */
    readonly name: string;
}

/** Options of `BrioAnimationClip`. */
export interface BrioAnimationClipOptions {
    /** Length in seconds; by default the time of the last key. */
    duration?: number;
    /** Whether the clip repeats when played without an explicit `loop` option (defaults to `true`). */
    loop?: boolean;
    /** Skeleton the clip is written for: a track of a bone it does not have is then an error at once. */
    skeleton?: BrioSkeleton;
}

/** A `BrioAnimationClip` as plain data that `JSON.stringify()` takes (`toJSON()`, `fromJSON()`). */
export interface BrioAnimationClipData {
    readonly name: string;
    /** The fixed duration, when the clip has one. */
    readonly duration?: number;
    readonly loop: boolean;
    readonly tracks: readonly {
        readonly bone: string;
        readonly path: BrioTrackPath;
        readonly interpolation: BrioTrackInterpolation;
        readonly times: readonly number[];
        readonly values: readonly number[];
        readonly boneIndex?: number;
        readonly reference?: readonly number[];
    }[];
    readonly events: readonly BrioClipEvent[];
}

/** Values given to the track builders: a flat list, or one tuple per key. */
export type BrioKeyValues = ArrayLike<number> | readonly (readonly number[])[];

const COMPONENTS: Readonly<Record<BrioTrackPath, number>> = {
    translation: 3,
    rotation: 4,
    scale: 3,
};

/**
 * Skeletal animation clip: keyed tracks of bone translations, rotations and scales, plus named events. A clip is
 * immutable data while it plays and serves any number of characters; the playback state is in `BrioAnimator`. glTF
 * models bring their clips (`BrioModel.clips`); clips can also be written in code with the chained builders, which
 * check their input at once and name the bone and key at fault.
 *
 * Not to be confused with `BrioAnimation`, a sprite-frame clip.
 *
 * @example
 * ```ts
 * const nod = new BrioAnimationClip("nod", { loop: true })
 *     .rotation("head", [0, 0.5, 1], [[0, 0, 0, 1], [0.2, 0, 0, 0.98], [0, 0, 0, 1]])
 *     .addEvent(0.5, "down");
 * hero.animator?.addClip(nod);
 * ```
 */
export class BrioAnimationClip {
    readonly #name: string;
    readonly #tracks: BrioAnimationTrack[] = [];
    readonly #events: BrioClipEvent[] = [];
    readonly #fixedDuration: number | undefined;
    readonly #skeleton: BrioSkeleton | undefined;
    #lastKey: number = 0;
    /** Whether the clip repeats when `play()` is not told otherwise. */
    public loop: boolean;

    /**
     * Creates an empty clip.
     *
     * @param name Name used by `BrioAnimator.play()`
     * @param options Duration and looping
     */
    constructor(name: string, options: BrioAnimationClipOptions = {}) {
        const { duration } = options;
        if (duration !== undefined && !(duration > 0 && Number.isFinite(duration))) {
            throw new RangeError(
                `BrioAnimationClip '${name}': the duration must be a positive number, got ${duration}.`,
            );
        }
        this.#name = name;
        this.#fixedDuration = duration;
        this.#skeleton = options.skeleton;
        this.loop = options.loop ?? true;
    }

    /** Name of the clip. */
    public get name(): string {
        return this.#name;
    }

    /** Length in seconds: the `duration` option, or the time of the last key. */
    public get duration(): number {
        return this.#fixedDuration ?? this.#lastKey;
    }

    /** Tracks of the clip, in the order they were added. */
    public get tracks(): readonly BrioAnimationTrack[] {
        return this.#tracks;
    }

    /** Events of the clip, sorted by time. */
    public get events(): readonly BrioClipEvent[] {
        return this.#events;
    }

    /**
     * Adds a translation track.
     *
     * @param bone Bone name
     * @param times Key times in seconds
     * @param values One `[x, y, z]` per key (or a flat list)
     * @param interpolation Interpolation (defaults to `"linear"`)
     * @returns This clip
     */
    public translation(
        bone: string,
        times: ArrayLike<number>,
        values: BrioKeyValues,
        interpolation: BrioTrackInterpolation = "linear",
    ): this {
        return this.addTrack(bone, "translation", times, values, interpolation);
    }

    /**
     * Adds a rotation track.
     *
     * @param bone Bone name
     * @param times Key times in seconds
     * @param values One unit quaternion `[x, y, z, w]` per key (or a flat list)
     * @param interpolation Interpolation (defaults to `"linear"`, a shortest-arc slerp)
     * @returns This clip
     */
    public rotation(
        bone: string,
        times: ArrayLike<number>,
        values: BrioKeyValues,
        interpolation: BrioTrackInterpolation = "linear",
    ): this {
        return this.addTrack(bone, "rotation", times, values, interpolation);
    }

    /**
     * Adds a scale track.
     *
     * @param bone Bone name
     * @param times Key times in seconds
     * @param values One `[x, y, z]` per key (or a flat list)
     * @param interpolation Interpolation (defaults to `"linear"`)
     * @returns This clip
     */
    public scale(
        bone: string,
        times: ArrayLike<number>,
        values: BrioKeyValues,
        interpolation: BrioTrackInterpolation = "linear",
    ): this {
        return this.addTrack(bone, "scale", times, values, interpolation);
    }

    /**
     * Adds a track of the weight of a morph target (a smile, a closed eye). A weight is played as the `x` of a bone
     * that no vertex follows, so it fades, mixes and layers like the bones do.
     *
     * @param target Bone of the target: `"<node>:<target>"` in the skeleton of a glTF model (`skeleton.boneNames`)
     * @param times Key times in seconds
     * @param weights One weight per key
     * @param interpolation `"linear"` (default) or `"step"`
     * @returns This clip
     * @example
     * ```ts
     * clip.morph("Face:blink", [0, 0.05, 0.15], [0, 1, 0]);
     * ```
     */
    public morph(
        target: string,
        times: ArrayLike<number>,
        weights: ArrayLike<number>,
        interpolation: "linear" | "step" = "linear",
    ): this {
        const values = Array.from(weights, (weight) => [weight, 0, 0]);
        return this.addTrack(target, "translation", times, values, interpolation);
    }

    /**
     * Adds a track of any property (the loaders call it; `translation()`, `rotation()` and `scale()` read better).
     *
     * @param bone Bone name
     * @param path Property driven
     * @param times Key times in seconds, strictly increasing
     * @param values Key values, flat or one tuple per key
     * @param interpolation Interpolation
     * @param boneIndex Index of the bone in the skeleton the clip belongs to, when known
     * @returns This clip
     * @throws {Error} When times are not increasing, the value count does not match, or the clip has a `skeleton`
     *     without the bone, naming the bone and key
     */
    public addTrack(
        bone: string,
        path: BrioTrackPath,
        times: ArrayLike<number>,
        values: BrioKeyValues,
        interpolation: BrioTrackInterpolation = "linear",
        boneIndex?: number,
    ): this {
        const where = `BrioAnimationClip '${this.#name}': ${path} of bone '${bone}'`;
        if (this.#skeleton && (boneIndex ?? this.#skeleton.boneIndex(bone)) < 0) {
            throw new Error(`${where}: the skeleton '${this.#skeleton.name}' has no such bone.`);
        }
        const t = Float32Array.from(times);
        if (t.length === 0) throw new Error(`${where} has no keys.`);
        for (let i = 0; i < t.length; i++) {
            if (!Number.isFinite(t[i]) || t[i] < 0 || (i > 0 && t[i] <= t[i - 1])) {
                throw new Error(
                    `${where}: key ${i} is at ${t[i]} s; times must be finite, positive and increasing.`,
                );
            }
        }
        const v = flatten(values);
        const perKey = COMPONENTS[path] * (interpolation === "cubic" ? 3 : 1);
        if (v.length !== t.length * perKey) {
            throw new Error(
                `${where}: ${t.length} keys need ${t.length * perKey} values, got ${v.length}.`,
            );
        }
        for (let i = 0; i < v.length; i++) {
            if (!Number.isFinite(v[i])) {
                throw new Error(`${where}: key ${Math.floor(i / perKey)} is not a finite value.`);
            }
        }
        this.#tracks.push({ bone, path, interpolation, times: t, values: v, boneIndex });
        this.#lastKey = Math.max(this.#lastKey, t[t.length - 1]);
        return this;
    }

    /**
     * Adds a named event at a moment of the clip.
     *
     * @param time Seconds from the start
     * @param name Event name, as given to `BrioAnimator.onEvent()`
     * @returns This clip
     * @example
     * ```ts
     * walk.addEvent(0.2, "footstep").addEvent(0.7, "footstep");
     * ```
     */
    public addEvent(time: number, name: string): this {
        if (!(time >= 0)) {
            throw new RangeError(
                `BrioAnimationClip '${this.#name}': event '${name}' has an invalid time (${time}).`,
            );
        }
        this.#events.push({ time, name });
        this.#events.sort((a, b) => a.time - b.time);
        return this;
    }

    /**
     * The part of this clip between two moments, as a clip that starts at 0. The motion is the same: keys are added at
     * the cuts, and curves keep their shape. Events in the part come along.
     *
     * @param name Name of the new clip
     * @param start First moment, in seconds
     * @param end Last moment, in seconds
     * @throws {RangeError} When the part is empty or outside the clip
     * @example
     * ```ts
     * const swing = combo.subclip("swing", 0.4, 0.9);
     * ```
     */
    public subclip(name: string, start: number, end: number): BrioAnimationClip {
        if (!(start >= 0 && start < end && end <= this.duration + 1e-5)) {
            throw new RangeError(
                `BrioAnimationClip '${this.#name}': no part from ${start} to ${end} s in ${this.duration} s.`,
            );
        }
        const clip = new BrioAnimationClip(name, { duration: end - start, loop: this.loop });
        for (const track of this.#tracks) clip.#tracks.push(cut(track, start, end));
        for (const event of this.#events) {
            if (event.time >= start && event.time <= end) {
                clip.#events.push({ time: event.time - start, name: event.name });
            }
        }
        return clip;
    }

    /**
     * This clip played backwards, as a new clip.
     *
     * @param name Name of the new clip
     */
    public reverse(name: string): BrioAnimationClip {
        const duration = this.duration;
        const clip = new BrioAnimationClip(name, { duration, loop: this.loop });
        for (const track of this.#tracks) clip.#tracks.push(reversed(track, duration));
        for (let i = this.#events.length - 1; i >= 0; i--) {
            const { time, name: event } = this.#events[i];
            if (time <= duration) clip.#events.push({ time: duration - time, name: event });
        }
        return clip;
    }

    /**
     * This clip for another skeleton, as a new clip with the same name. Bones are matched by name; tracks of bones the
     * other skeleton does not have are left out.
     *
     * @param skeleton Skeleton that will play the clip
     * @param options `names` maps bone names of this clip to those of `skeleton`. `from` is the skeleton the clip was
     *     made for: translations are then moved to the rest pose of the new bones and scaled by their lengths, so a
     *     tall character does not shrink to the size of a short one.
     * @throws {Error} When no bone matches
     */
    public retarget(
        skeleton: BrioSkeleton,
        options: { names?: Readonly<Record<string, string>>; from?: BrioSkeleton } = {},
    ): BrioAnimationClip {
        const { names, from } = options;
        const clip = new BrioAnimationClip(this.#name, {
            duration: this.duration > 0 ? this.duration : undefined,
            loop: this.loop,
        });
        for (const track of this.#tracks) {
            const bone = names?.[track.bone] ?? track.bone;
            const boneIndex = skeleton.boneIndex(bone);
            if (boneIndex < 0) continue;
            const source = from ? from.boneIndex(track.bone) : -1;
            const moved = from && source >= 0 && track.path === "translation";
            const fit = (values: Float32Array, keyed: boolean): Float32Array =>
                moved
                    ? refit(values, keyed ? track : undefined, from, source, skeleton, boneIndex)
                    : values;
            clip.#tracks.push({
                ...track,
                bone,
                boneIndex,
                values: fit(track.values, true),
                reference: track.reference && fit(track.reference, false),
            });
        }
        if (this.#tracks.length > 0 && clip.#tracks.length === 0) {
            throw new Error(
                `BrioAnimationClip '${this.#name}': no bone of the skeleton '${skeleton.name}' has the name of one of its tracks.`,
            );
        }
        clip.#events.push(...this.#events);
        return clip;
    }

    /**
     * This clip measured from a moment of another one, as a new clip with the same name for an `"additive"` layer. A
     * layer adds the difference between the clip and its own first frame; with this it is the difference from
     * `reference`, such as an aiming pose measured from the idle pose. Tracks the other clip does not have keep their
     * first frame.
     *
     * @param reference Clip with the neutral pose
     * @param time Moment of it, in seconds (defaults to `0`)
     */
    public additiveFrom(reference: BrioAnimationClip, time: number = 0): BrioAnimationClip {
        const clip = new BrioAnimationClip(this.#name, {
            duration: this.duration > 0 ? this.duration : undefined,
            loop: this.loop,
        });
        for (const track of this.#tracks) {
            const other = reference.#tracks.find(
                ({ bone, path }) => bone === track.bone && path === track.path,
            );
            clip.#tracks.push(
                other
                    ? { ...track, reference: valueAt(other, time).slice(0, COMPONENTS[track.path]) }
                    : track,
            );
        }
        clip.#events.push(...this.#events);
        return clip;
    }

    /**
     * A clip that goes through poses, such as those of `BrioAnimator.capturePose()`. Only what moves, or differs from
     * the rest pose, becomes a track.
     *
     * @param name Name of the clip
     * @param poses Poses of one skeleton
     * @param times Time of each pose in seconds, increasing
     * @param options Duration and looping
     * @throws {Error} When the counts differ or a pose has another skeleton
     * @example
     * ```ts
     * const bend = BrioAnimationClip.fromPoses("bend", [standing, bent], [0, 0.4]);
     * ```
     */
    public static fromPoses(
        name: string,
        poses: readonly BrioPose[],
        times: ArrayLike<number>,
        options: BrioAnimationClipOptions = {},
    ): BrioAnimationClip {
        const clip = new BrioAnimationClip(name, options);
        if (poses.length === 0 || poses.length !== times.length) {
            throw new Error(
                `BrioAnimationClip '${name}': ${poses.length} poses and ${times.length} times; each pose needs one.`,
            );
        }
        const { skeleton } = poses[0];
        const other = poses.findIndex((pose) => pose.skeleton !== skeleton);
        if (other > 0) {
            throw new Error(
                `BrioAnimationClip '${name}': pose ${other} belongs to the skeleton '${poses[other].skeleton.name}', not '${skeleton.name}'.`,
            );
        }
        skeleton.boneNames.forEach((bone, index) => {
            let offset = index * BONE_FLOATS;
            for (const path of ["translation", "rotation", "scale"] as const) {
                const size = COMPONENTS[path];
                const rest = skeleton.rest.subarray(offset, offset + size);
                const keys = poses.map((pose) => pose.local.slice(offset, offset + size));
                offset += size;
                if (keys.every((key) => key.every((value, c) => value === rest[c]))) continue;
                const values = keys.flatMap((key) => Array.from(key));
                clip.addTrack(bone, path, times, values, "linear", index);
            }
        });
        return clip;
    }

    /**
     * The clip as plain data, for `JSON.stringify()`; `fromJSON()` reads it back. Numbers keep the 32-bit precision of
     * the arrays.
     */
    public toJSON(): BrioAnimationClipData {
        return {
            name: this.#name,
            ...(this.#fixedDuration === undefined ? {} : { duration: this.#fixedDuration }),
            loop: this.loop,
            tracks: this.#tracks.map(({ times, values, boneIndex, reference, ...track }) => ({
                ...track,
                times: Array.from(times),
                values: Array.from(values),
                ...(boneIndex === undefined ? {} : { boneIndex }),
                ...(reference === undefined ? {} : { reference: Array.from(reference) }),
            })),
            events: this.#events.map((event) => ({ ...event })),
        };
    }

    /**
     * Makes a clip from the data of `toJSON()`, with the checks of the builders.
     *
     * @param data Clip data
     * @param options `skeleton` checks the bone names
     * @throws {Error} When a track is not valid, naming the bone and key
     */
    public static fromJSON(
        data: BrioAnimationClipData,
        options: Pick<BrioAnimationClipOptions, "skeleton"> = {},
    ): BrioAnimationClip {
        const { duration, loop } = data;
        const clip = new BrioAnimationClip(data.name, { ...options, duration, loop });
        for (const track of data.tracks) {
            const { bone, path, times, values, interpolation, boneIndex, reference } = track;
            if (!(path in COMPONENTS)) {
                throw new Error(
                    `BrioAnimationClip '${data.name}': bone '${bone}' has a track of '${String(path)}'.`,
                );
            }
            clip.addTrack(bone, path, times, values, interpolation, boneIndex);
            if (reference) {
                const last = clip.#tracks.length - 1;
                clip.#tracks[last] = {
                    ...clip.#tracks[last],
                    reference: Float32Array.from(reference),
                };
            }
        }
        for (const { time, name } of data.events) clip.addEvent(time, name);
        return clip;
    }
}

/** Value of `track` at `time`, with the slope there after it when the track is cubic (per second). */
function valueAt(track: BrioAnimationTrack, time: number): Float32Array {
    const n = COMPONENTS[track.path];
    const { times, values } = track;
    const out = new Float32Array(n * 2);
    if (track.interpolation !== "cubic") {
        sampleTrack(track, Float64Array.of(time, 0), new Uint32Array(1), 0, out, 0);
        return out;
    }
    const last = times.length - 1;
    const stride = n * 3;
    if (time <= times[0] || time >= times[last]) {
        const o = (time <= times[0] ? 0 : last) * stride + n;
        out.set(values.subarray(o, o + n));
        return out;
    }
    let k = 0;
    while (times[k + 1] <= time) k++;
    const span = times[k + 1] - times[k];
    const u = (time - times[k]) / span;
    const a = k * stride + n;
    const b = a + stride;
    for (let c = 0; c < n; c++) {
        const p0 = values[a + c];
        const m0 = values[a + n + c] * span;
        const p1 = values[b + c];
        const m1 = values[b - n + c] * span;
        // The Hermite curve and its derivative
        const c2 = -3 * p0 - 2 * m0 + 3 * p1 - m1;
        const c3 = 2 * p0 + m0 - 2 * p1 + m1;
        out[c] = p0 + u * (m0 + u * (c2 + u * c3));
        out[n + c] = (m0 + u * (2 * c2 + u * 3 * c3)) / span;
    }
    return out;
}

/** The keys of `track` from `start` to `end`, with one at each cut. */
function cut(track: BrioAnimationTrack, start: number, end: number): BrioAnimationTrack {
    const n = COMPONENTS[track.path];
    const cubic = track.interpolation === "cubic";
    const stride = cubic ? n * 3 : n;
    const { times } = track;
    const newTimes: number[] = [];
    const values: number[] = [];
    const flat = new Array<number>(n).fill(0);
    const addCut = (at: number): void => {
        const value = valueAt(track, at);
        const slope = cubic ? Array.from(value.subarray(n)) : [];
        newTimes.push(at - start);
        values.push(...slope, ...value.subarray(0, n), ...slope);
    };
    addCut(start);
    for (let k = 0; k < times.length; k++) {
        // A key as close as this to a cut is the cut
        if (times[k] - start < 1e-5 || end - times[k] < 1e-5) continue;
        const key = Array.from(track.values.subarray(k * stride, (k + 1) * stride));
        // Outside its keys a track rests, whatever the unused tangents of its ends say
        if (cubic && k === 0) key.splice(0, n, ...flat);
        if (cubic && k === times.length - 1) key.splice(n * 2, n, ...flat);
        newTimes.push(times[k] - start);
        values.push(...key);
    }
    addCut(end);
    if (cubic) {
        // The slope of a curve that starts or ends exactly at a cut is that of the side that was kept
        for (let k = 0; k < times.length; k++) {
            const o = k * stride;
            if (Math.abs(times[k] - start) < 1e-5 && k < times.length - 1) {
                for (let c = 0; c < n; c++) values[n * 2 + c] = track.values[o + n * 2 + c];
            }
            if (Math.abs(times[k] - end) < 1e-5 && k > 0) {
                const e = values.length - stride;
                for (let c = 0; c < n; c++) values[e + c] = track.values[o + c];
            }
        }
    }
    return { ...track, times: Float32Array.from(newTimes), values: Float32Array.from(values) };
}

/** `track` played backwards inside a clip of `duration` seconds. */
function reversed(track: BrioAnimationTrack, duration: number): BrioAnimationTrack {
    const n = COMPONENTS[track.path];
    const { times, interpolation } = track;
    const count = times.length;
    const newTimes: number[] = [];
    const values: number[] = [];
    const read = (o: number, sign: number = 1): void => {
        for (let c = 0; c < n; c++) values.push(sign * track.values[o + c]);
    };
    if (interpolation === "step") {
        // Backwards, the value of a key begins where the next key was
        if (duration > times[count - 1] || count === 1) {
            newTimes.push(0);
            read((count - 1) * n);
        }
        for (let k = count - 2; k >= 0; k--) {
            newTimes.push(Math.max(0, duration - times[k + 1]));
            read(k * n);
        }
    } else {
        for (let k = count - 1; k >= 0; k--) {
            newTimes.push(Math.max(0, duration - times[k]));
            if (interpolation === "linear") {
                read(k * n);
                continue;
            }
            const o = k * n * 3;
            read(o + n * 2, -1);
            read(o + n);
            read(o, -1);
        }
    }
    return { ...track, times: Float32Array.from(newTimes), values: Float32Array.from(values) };
}

/** Moves the translations of a bone from the rest pose of one skeleton to that of another, scaled by their lengths. */
function refit(
    values: Float32Array,
    track: BrioAnimationTrack | undefined,
    from: BrioSkeleton,
    source: number,
    to: BrioSkeleton,
    target: number,
): Float32Array {
    const a = from.rest.subarray(source * BONE_FLOATS, source * BONE_FLOATS + 3);
    const b = to.rest.subarray(target * BONE_FLOATS, target * BONE_FLOATS + 3);
    const length = Math.hypot(a[0], a[1], a[2]);
    const scale = length > 1e-6 ? Math.hypot(b[0], b[1], b[2]) / length : 1;
    const cubic = track?.interpolation === "cubic";
    return values.map((value, i) => {
        // Tangents are differences: they scale, but do not move
        if (cubic && Math.floor(i / 3) % 3 !== 1) return value * scale;
        return b[i % 3] + (value - a[i % 3]) * scale;
    });
}

function isNested(values: BrioKeyValues): values is readonly (readonly number[])[] {
    return typeof values[0] === "object";
}

function flatten(values: BrioKeyValues): Float32Array {
    if (!isNested(values)) return Float32Array.from(values);
    let length = 0;
    for (const tuple of values) length += tuple.length;
    const out = new Float32Array(length);
    let at = 0;
    for (const tuple of values) {
        out.set(tuple, at);
        at += tuple.length;
    }
    return out;
}

/**
 * Samples `track` at `clock[0]` seconds into `out[at..]` (3 or 4 floats), clamping outside the keys. `cursors[slot]`
 * remembers the last key, so playing forward does not search. The time travels in an array because a fractional
 * argument of a call V8 does not inline is boxed.
 *
 * Cubic splines follow glTF 2.0 appendix C (Hermite basis over the key interval, tangents scaled by its length,
 * rotations normalized).
 *
 * @internal
 */
export function sampleTrack(
    track: BrioAnimationTrack,
    clock: Float64Array,
    cursors: Uint32Array,
    slot: number,
    out: Float32Array,
    at: number,
): void {
    const times = track.times;
    const values = track.values;
    const n = track.path === "rotation" ? 4 : 3;
    const cubic = track.interpolation === "cubic";
    const stride = cubic ? n * 3 : n;
    // Offset of the value inside a key (a cubic key stores in-tangent, value, out-tangent)
    const inner = cubic ? n : 0;
    const time = clock[0];
    const last = times.length - 1;
    if (last === 0 || time <= times[0]) {
        cursors[slot] = 0;
        for (let c = 0; c < n; c++) out[at + c] = values[inner + c];
        return;
    }
    if (time >= times[last]) {
        const o = last * stride + inner;
        for (let c = 0; c < n; c++) out[at + c] = values[o + c];
        return;
    }
    // times[k] <= time < times[k + 1]
    let k = cursors[slot];
    if (k >= last || times[k] > time) k = 0;
    if (times[k + 1] <= time) {
        if (times[k + 2] > time) {
            k++;
        } else {
            let lo = k + 1;
            let hi = last;
            while (hi - lo > 1) {
                const mid = (lo + hi) >> 1;
                if (times[mid] <= time) lo = mid;
                else hi = mid;
            }
            k = lo;
        }
    }
    cursors[slot] = k;
    const a = k * stride + inner;
    if (track.interpolation === "step") {
        for (let c = 0; c < n; c++) out[at + c] = values[a + c];
        return;
    }
    const span = times[k + 1] - times[k];
    const u = (time - times[k]) / span;
    const b = a + stride;
    if (cubic) {
        const u2 = u * u;
        const u3 = u2 * u;
        const h00 = 2 * u3 - 3 * u2 + 1;
        const h10 = (u3 - 2 * u2 + u) * span;
        const h01 = 3 * u2 - 2 * u3;
        const h11 = (u3 - u2) * span;
        for (let c = 0; c < n; c++) {
            out[at + c] =
                h00 * values[a + c] +
                h10 * values[a + n + c] +
                h01 * values[b + c] +
                h11 * values[b - n + c];
        }
        if (n === 4) normalizeQuat(out, at);
        return;
    }
    if (n === 3) {
        for (let c = 0; c < 3; c++) {
            out[at + c] = values[a + c] + (values[b + c] - values[a + c]) * u;
        }
        return;
    }
    for (let c = 0; c < 4; c++) out[at + c] = values[a + c];
    clock[1] = u;
    slerpInto(out, at, values, b, clock, 1);
}

/** Normalizes the quaternion at `q[o]` in place (a zero quaternion becomes the identity). @internal */
export function normalizeQuat(q: Float32Array, o: number): void {
    const x = q[o];
    const y = q[o + 1];
    const z = q[o + 2];
    const w = q[o + 3];
    const length = Math.sqrt(x * x + y * y + z * z + w * w);
    if (length < 1e-8) {
        q[o] = q[o + 1] = q[o + 2] = 0;
        q[o + 3] = 1;
        return;
    }
    const k = 1 / length;
    q[o] = x * k;
    q[o + 1] = y * k;
    q[o + 2] = z * k;
    q[o + 3] = w * k;
}

/**
 * Turns the quaternion at `q[o]` toward the one at `target[to]` by the fraction `amount[slot]`, along the shortest
 * arc.
 *
 * @internal
 */
export function slerpInto(
    q: Float32Array,
    o: number,
    target: Float32Array,
    to: number,
    amount: Float64Array,
    slot: number,
): void {
    const u = amount[slot];
    const ax = q[o];
    const ay = q[o + 1];
    const az = q[o + 2];
    const aw = q[o + 3];
    let bx = target[to];
    let by = target[to + 1];
    let bz = target[to + 2];
    let bw = target[to + 3];
    let cos = ax * bx + ay * by + az * bz + aw * bw;
    if (cos < 0) {
        cos = -cos;
        bx = -bx;
        by = -by;
        bz = -bz;
        bw = -bw;
    }
    let ka = 1 - u;
    let kb = u;
    // Nearly parallel quaternions: the linear mix is exact enough and avoids dividing by a tiny sine
    if (cos < 0.9995) {
        const angle = Math.acos(cos);
        const inv = 1 / Math.sin(angle);
        ka = Math.sin(ka * angle) * inv;
        kb = Math.sin(kb * angle) * inv;
    }
    q[o] = ax * ka + bx * kb;
    q[o + 1] = ay * ka + by * kb;
    q[o + 2] = az * ka + bz * kb;
    q[o + 3] = aw * ka + bw * kb;
    normalizeQuat(q, o);
}
