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
     * Adds a track of any property (the loaders call it; `translation()`, `rotation()` and `scale()` read better).
     *
     * @param bone Bone name
     * @param path Property driven
     * @param times Key times in seconds, strictly increasing
     * @param values Key values, flat or one tuple per key
     * @param interpolation Interpolation
     * @param boneIndex Index of the bone in the skeleton the clip belongs to, when known
     * @returns This clip
     * @throws {Error} When times are not increasing or the value count does not match, naming the bone and key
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
