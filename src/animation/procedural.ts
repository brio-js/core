/**
 * Procedural animation (`@brio-js/core/procedural`): solvers that edit the pose of a character after its clips are mixed.
 * They are a separate entry so games without them do not download them.
 *
 * Each solver runs from `animator.postPose()`, in the order the game registers them, and allocates nothing.
 *
 * @packageDocumentation
 */
import { stepSprings, type BrioSpringOptions } from "../math/BrioSpring";
import type { BrioObject3D } from "../objects/BrioObject3D";
import { BONE_FLOATS, type BrioPose, type BrioSkeleton } from "./BrioSkeleton";

/** A point or a direction. */
export interface ProceduralPoint {
    readonly x: number;
    readonly y: number;
    readonly z: number;
}

/** Axis of a bone in its own space. */
export type BoneAxis = "x" | "-x" | "y" | "-y" | "z" | "-z";

// Scratch vectors (3 numbers) and quaternions (4), shared by the solvers: they run one at a time
const A = new Float64Array(3);
const B = new Float64Array(3);
const C = new Float64Array(3);
const T = new Float64Array(3);
const P = new Float64Array(3);
const U = new Float64Array(3);
const V = new Float64Array(3);
const N = new Float64Array(3);
const Q1 = new Float64Array(4);
const Q2 = new Float64Array(4);
const Q3 = new Float64Array(4);
/** World to character space: a 3x3 (column-major) and a translation. */
const TO_MODEL = new Float64Array(12);
/** An angle handed to a function without boxing it. */
const ANGLE = new Float64Array(1);

/** Results of `dot()`. A function that V8 does not inline would box a number it returns. */
const D = new Float64Array(4);

/** `D[slot] = a . b`. */
function dot(slot: number, a: Float64Array, b: Float64Array): void {
    D[slot] = a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

/** Length of `v`, for constructors. */
const length = (v: Float64Array): number => Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);

/** Scales `v` to length 1; `false` when it is too short to have a direction. */
function normalize(v: Float64Array): boolean {
    const l = Math.sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
    if (l < 1e-9) return false;
    for (let c = 0; c < 3; c++) v[c] /= l;
    return true;
}

function cross(out: Float64Array, a: Float64Array, b: Float64Array): void {
    const x = a[1] * b[2] - a[2] * b[1];
    const y = a[2] * b[0] - a[0] * b[2];
    out[2] = a[0] * b[1] - a[1] * b[0];
    out[0] = x;
    out[1] = y;
}

function subtract(out: Float64Array, a: Float64Array, b: Float64Array): void {
    for (let c = 0; c < 3; c++) out[c] = a[c] - b[c];
}

/** Rotation by `ANGLE[0]` around the unit `axis`. */
function turn(out: Float64Array, axis: Float64Array): void {
    const s = Math.sin(ANGLE[0] / 2);
    for (let c = 0; c < 3; c++) out[c] = axis[c] * s;
    out[3] = Math.cos(ANGLE[0] / 2);
}

/** Shortest rotation from the unit vector `a` to the unit vector `b`. */
function arc(out: Float64Array, a: Float64Array, b: Float64Array): void {
    dot(0, a, b);
    const d = D[0];
    if (d < -0.999999) {
        // Opposite directions: half a turn around anything perpendicular
        const flat = Math.abs(a[0]) > 0.9;
        const x = flat ? 0 : 1;
        const y = flat ? 1 : 0;
        const nx = -a[2] * y;
        const ny = a[2] * x;
        const nz = a[0] * y - a[1] * x;
        const l = Math.sqrt(nx * nx + ny * ny + nz * nz);
        out[0] = nx / l;
        out[1] = ny / l;
        out[2] = nz / l;
        out[3] = 0;
        return;
    }
    cross(out, a, b);
    out[3] = 1 + d;
    const l = Math.sqrt(out[0] ** 2 + out[1] ** 2 + out[2] ** 2 + out[3] ** 2);
    for (let c = 0; c < 4; c++) out[c] /= l;
}

/** `out = a * b` (first `b`, then `a`). */
function multiply(out: Float64Array, a: Float64Array, b: Float64Array): void {
    const x = a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1];
    const y = a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0];
    const z = a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3];
    out[3] = a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2];
    out[0] = x;
    out[1] = y;
    out[2] = z;
}

/** Removes from `v` the part along the unit vector `axis`. */
function flatten(v: Float64Array, axis: Float64Array): void {
    dot(0, v, axis);
    const along = D[0];
    for (let c = 0; c < 3; c++) v[c] -= axis[c] * along;
}

/** Rotates `v` by the unit quaternion `q`. */
function rotate(v: Float64Array, q: Float64Array): void {
    const tx = 2 * (q[1] * v[2] - q[2] * v[1]);
    const ty = 2 * (q[2] * v[0] - q[0] * v[2]);
    const tz = 2 * (q[0] * v[1] - q[1] * v[0]);
    const x = v[0] + q[3] * tx + q[1] * tz - q[2] * ty;
    const y = v[1] + q[3] * ty + q[2] * tx - q[0] * tz;
    v[2] += q[3] * tz + q[0] * ty - q[1] * tx;
    v[0] = x;
    v[1] = y;
}

/** Position of a bone in the space of the character. */
function placeOf(out: Float64Array, pose: BrioPose, bone: number): void {
    for (let c = 0; c < 3; c++) out[c] = pose.world[bone * 16 + 12 + c];
}

/**
 * Turns a bone, and all below it, by a rotation given in the space of the character. Uses the matrix its parent has in
 * `pose.world`.
 */
function turnBone(pose: BrioPose, bone: number, q: Float64Array): void {
    const parent = pose.skeleton.parents[bone];
    let x = q[0];
    let y = q[1];
    let z = q[2];
    if (parent >= 0) {
        // The axis in the space of the parent. A mirrored parent also mirrors the sense of the turn
        const m = pose.world;
        const p = parent * 16;
        const lx = Math.sqrt(m[p] ** 2 + m[p + 1] ** 2 + m[p + 2] ** 2) || 1;
        const ly = Math.sqrt(m[p + 4] ** 2 + m[p + 5] ** 2 + m[p + 6] ** 2) || 1;
        const lz = Math.sqrt(m[p + 8] ** 2 + m[p + 9] ** 2 + m[p + 10] ** 2) || 1;
        const det =
            m[p] * (m[p + 5] * m[p + 10] - m[p + 6] * m[p + 9]) -
            m[p + 4] * (m[p + 1] * m[p + 10] - m[p + 2] * m[p + 9]) +
            m[p + 8] * (m[p + 1] * m[p + 6] - m[p + 2] * m[p + 5]);
        const sign = det < 0 ? -1 : 1;
        x = ((m[p] * q[0] + m[p + 1] * q[1] + m[p + 2] * q[2]) / lx) * sign;
        y = ((m[p + 4] * q[0] + m[p + 5] * q[1] + m[p + 6] * q[2]) / ly) * sign;
        z = ((m[p + 8] * q[0] + m[p + 9] * q[1] + m[p + 10] * q[2]) / lz) * sign;
    }
    const w = q[3];
    const l = pose.local;
    const o = bone * BONE_FLOATS + 3;
    const bx = l[o];
    const by = l[o + 1];
    const bz = l[o + 2];
    const bw = l[o + 3];
    l[o] = w * bx + x * bw + y * bz - z * by;
    l[o + 1] = w * by - x * bz + y * bw + z * bx;
    l[o + 2] = w * bz + x * by - y * bx + z * bw;
    l[o + 3] = w * bw - x * bx - y * by - z * bz;
}

/** Computes `TO_MODEL` for the place the character is at now. */
function readFrame(root: BrioObject3D): void {
    const m = root.transform.worldMatrix;
    const a = m[5] * m[10] - m[6] * m[9];
    const b = m[6] * m[8] - m[4] * m[10];
    const c = m[4] * m[9] - m[5] * m[8];
    const k = 1 / (m[0] * a + m[1] * b + m[2] * c || 1);
    const i = TO_MODEL;
    i[0] = a * k;
    i[1] = (m[2] * m[9] - m[1] * m[10]) * k;
    i[2] = (m[1] * m[6] - m[2] * m[5]) * k;
    i[3] = b * k;
    i[4] = (m[0] * m[10] - m[2] * m[8]) * k;
    i[5] = (m[2] * m[4] - m[0] * m[6]) * k;
    i[6] = c * k;
    i[7] = (m[1] * m[8] - m[0] * m[9]) * k;
    i[8] = (m[0] * m[5] - m[1] * m[4]) * k;
    for (let r = 0; r < 3; r++) i[9 + r] = -(i[r] * m[12] + i[3 + r] * m[13] + i[6 + r] * m[14]);
}

/** Moves a world point into the space of the character; `TO_MODEL` is up to date. */
function toModel(out: Float64Array, point: ProceduralPoint): void {
    const { x, y, z } = point;
    const i = TO_MODEL;
    for (let r = 0; r < 3; r++) out[r] = i[r] * x + i[3 + r] * y + i[6 + r] * z + i[9 + r];
}

function skeletonOf(root: BrioObject3D, solver: string): BrioSkeleton {
    const animator = root.animator;
    if (!animator) throw new Error(`${solver}: the object '${root.name}' has no animator.`);
    return animator.skeleton;
}

function boneOf(skeleton: BrioSkeleton, name: string, solver: string): number {
    const bone = skeleton.boneIndex(name);
    if (bone < 0) {
        throw new Error(`${solver}: the skeleton '${skeleton.name}' has no bone '${name}'.`);
    }
    return bone;
}

/** Options of `BrioTwoBoneIK`. */
export interface BrioTwoBoneIKOptions {
    /** Bone brought to the target: a hand or a foot. */
    end: string;
    /** Joint that bends: the elbow or the knee (defaults to the parent of `end`). */
    middle?: string;
    /** Joint the limb hangs from: the shoulder or the hip (defaults to the parent of `middle`). */
    start?: string;
    /** World point the joint that bends points to. Without it the limb bends the way the clip bends it. */
    pole?: ProceduralPoint;
    /** Share of the solver, from 0 (the clip) to 1 (default). */
    weight?: number;
    /** Whether the end keeps the direction it has in the clip (default), or turns with the limb. */
    keepRotation?: boolean;
}

/**
 * Bends a limb of two bones so its end reaches a point: feet on uneven ground, a hand on a door handle. The lengths of
 * the bones do not change; a target out of reach is pointed at with a straight limb.
 *
 * @example
 * ```ts
 * import { BrioTwoBoneIK } from "@brio-js/core/procedural";
 *
 * const foot = new BrioTwoBoneIK(hero, { end: "Foot.L" });
 * hero.animator?.postPose((pose) => foot.solve(pose));
 * // Every frame, in world coordinates
 * foot.target = { x: 1, y: groundHeight(1, 2) + 0.08, z: 2 };
 * ```
 */
export class BrioTwoBoneIK {
    /** World point the end goes to; while `undefined`, the solver does nothing. */
    public target: ProceduralPoint | undefined;
    /** World point the joint that bends points to; `undefined` keeps the plane of the clip. */
    public pole: ProceduralPoint | undefined;
    /** World direction of the ground under the end: the end is tilted from upright (+Y) to it. */
    public normal: ProceduralPoint | undefined;
    /** Share of the solver, from 0 (the clip) to 1. */
    public weight: number;
    /** Whether the end keeps the direction it has in the clip, or turns with the limb. */
    public keepRotation: boolean;
    readonly #root: BrioObject3D;
    readonly #start: number;
    readonly #middle: number;
    readonly #end: number;

    /**
     * Creates a solver. Call `solve()` from `animator.postPose()`.
     *
     * @param root Character with an animator
     * @param options Bones of the limb
     * @throws {Error} When a bone does not exist or the three are not above each other
     */
    constructor(root: BrioObject3D, options: BrioTwoBoneIKOptions) {
        const solver = "BrioTwoBoneIK";
        const skeleton = skeletonOf(root, solver);
        const { parents } = skeleton;
        this.#root = root;
        this.#end = boneOf(skeleton, options.end, solver);
        this.#middle =
            options.middle === undefined
                ? parents[this.#end]
                : boneOf(skeleton, options.middle, solver);
        this.#start =
            options.start === undefined
                ? (parents[this.#middle] ?? -1)
                : boneOf(skeleton, options.start, solver);
        const isAbove = (bone: number, below: number): boolean => {
            let at = below < 0 ? -1 : parents[below];
            while (at >= 0 && at !== bone) at = parents[at];
            return at >= 0;
        };
        if (!isAbove(this.#start, this.#middle) || !isAbove(this.#middle, this.#end)) {
            throw new Error(
                `${solver}: '${options.end}' needs two bones above it (the start above the middle, the middle above the end).`,
            );
        }
        this.pole = options.pole;
        this.weight = options.weight ?? 1;
        this.keepRotation = options.keepRotation ?? true;
    }

    /**
     * Bends the limb in `pose`.
     *
     * @param pose Pose given by `animator.postPose()`
     */
    public solve(pose: BrioPose): void {
        const weight = Math.min(1, Math.max(0, this.weight));
        if (!this.target || weight === 0) return;
        pose.updateWorld();
        readFrame(this.#root);
        placeOf(A, pose, this.#start);
        placeOf(B, pose, this.#middle);
        placeOf(C, pose, this.#end);
        toModel(T, this.target);
        for (let c = 0; c < 3; c++) T[c] = C[c] + (T[c] - C[c]) * weight;

        if (!this.#bend() || !this.#aim()) return;
        // The matrices of the pose are still those of the clip, which is what every turn is relative to
        turnBone(pose, this.#start, Q2);
        turnBone(pose, this.#middle, Q1);
        multiply(Q3, Q2, Q1);
        for (let c = 0; c < 3; c++) Q3[c] = -Q3[c];
        if (this.normal) this.#tilt(this.normal);
        if (this.keepRotation || this.normal) turnBone(pose, this.#end, Q3);
        pose.markChanged();
    }

    /** Opens or closes the joint (`Q1`) until the end (`C`) is as far from the start as the target. */
    #bend(): boolean {
        subtract(U, A, B);
        subtract(V, C, B);
        dot(0, U, U);
        dot(1, V, V);
        if (!normalize(U) || !normalize(V)) return false;
        subtract(P, T, A);
        dot(2, P, P);
        dot(3, U, V);
        const upper = Math.sqrt(D[0]);
        const lower = Math.sqrt(D[1]);
        // Never quite straight or quite folded: the bending plane would be lost
        const reach = Math.min(
            (upper + lower) * 0.9999,
            Math.max(Math.abs(upper - lower) * 1.0001 + 1e-6, Math.sqrt(D[2])),
        );
        const cosine = (upper * upper + lower * lower - reach * reach) / (2 * upper * lower);
        ANGLE[0] =
            Math.acos(Math.min(1, Math.max(-1, D[3]))) -
            Math.acos(Math.min(1, Math.max(-1, cosine)));
        cross(N, V, U);
        if (N[0] * N[0] + N[1] * N[1] + N[2] * N[2] < 1e-8 || !normalize(N)) this.#straightAxis();
        turn(Q1, N);
        subtract(V, C, B);
        rotate(V, Q1);
        for (let c = 0; c < 3; c++) C[c] = B[c] + V[c];
        return true;
    }

    /** Turns the whole limb (`Q2`) until the end lies on the line to the target and the joint points to the pole. */
    #aim(): boolean {
        subtract(U, C, A);
        subtract(V, T, A);
        if (!normalize(U)) return false;
        if (!normalize(V)) V.set(U);
        arc(Q2, U, V);
        if (!this.pole) return true;
        subtract(U, B, A);
        rotate(U, Q2);
        toModel(P, this.pole);
        subtract(P, P, A);
        flatten(U, V);
        flatten(P, V);
        cross(N, U, P);
        dot(0, U, U);
        dot(1, P, P);
        dot(2, N, V);
        dot(3, U, P);
        if (D[0] < 1e-12 || D[1] < 1e-12) return true;
        ANGLE[0] = Math.atan2(D[2], D[3]) * Math.min(1, this.weight);
        turn(Q3, V);
        multiply(Q2, Q3, Q2);
        return true;
    }

    /** Adds the slope of the ground to the turn of the end (`Q3`). */
    #tilt(normal: ProceduralPoint): void {
        // A direction goes into the space of the character by the transposed matrix, not by the inverse
        const m = this.#root.transform.worldMatrix;
        for (let c = 0; c < 3; c++) {
            const o = c * 4;
            V[c] = m[o] * normal.x + m[o + 1] * normal.y + m[o + 2] * normal.z;
            U[c] = m[o + 1];
        }
        if (!normalize(U) || !normalize(V)) return;
        const weight = Math.min(1, this.weight);
        for (let c = 0; c < 3; c++) V[c] = U[c] + (V[c] - U[c]) * weight;
        if (!normalize(V)) return;
        arc(Q1, U, V);
        if (this.keepRotation) multiply(Q3, Q3, Q1);
        else Q3.set(Q1);
    }

    /** Axis to bend a straight limb around: toward the pole, or else toward the front (+Z) of the character. */
    #straightAxis(): void {
        if (this.pole) {
            toModel(P, this.pole);
            subtract(P, P, B);
        } else {
            P[0] = P[1] = 0;
            P[2] = 1;
        }
        cross(N, P, V);
        dot(0, N, N);
        if (D[0] > 1e-12 && normalize(N)) return;
        // The pole is on the line of the limb: any plane will do
        P[0] = Math.abs(V[0]) > 0.9 ? 0 : 1;
        P[1] = 1 - P[0];
        P[2] = 0;
        cross(N, P, V);
        normalize(N);
    }
}

/** Options of `BrioLookAt`. */
export interface BrioLookAtOptions {
    /** Bone that turns, usually the head. */
    bone: string;
    /** Side of the bone that faces the target, in its own space (defaults to `"z"`). */
    forward?: BoneAxis;
    /** Side of the bone that stays up, in its own space (defaults to `"y"`). */
    up?: BoneAxis;
    /** Most radians the bone turns to the sides from its direction in the clip (defaults to `1.2`). */
    maxYaw?: number;
    /** Most radians the bone turns up or down (defaults to `0.7`). */
    maxPitch?: number;
    /** Share of the solver, from 0 (the clip) to 1 (default). */
    weight?: number;
    /** Oscillations per second of the spring that turns the bone (defaults to `2`; `0` turns it at once). */
    frequency?: number;
}

const AXES: Readonly<Record<BoneAxis, readonly [number, number, number]>> = {
    x: [1, 0, 0],
    "-x": [-1, 0, 0],
    y: [0, 1, 0],
    "-y": [0, -1, 0],
    z: [0, 0, 1],
    "-z": [0, 0, -1],
};

/**
 * Turns a bone toward a point, within limits and with a soft start and stop, on top of what the clip does. A target
 * beyond the limits is followed as far as the neck goes; without a target the bone returns to the clip.
 *
 * @example
 * ```ts
 * const look = new BrioLookAt(hero, { bone: "Head" });
 * hero.animator?.postPose((pose, dt) => look.solve(pose, dt));
 * look.target = enemy.transform.position;
 * ```
 */
export class BrioLookAt {
    /** World point to look at; `undefined` looks where the clip looks. */
    public target: ProceduralPoint | undefined;
    /** Share of the solver, from 0 (the clip) to 1. */
    public weight: number;
    /** Most radians the bone turns to the sides. */
    public maxYaw: number;
    /** Most radians the bone turns up or down. */
    public maxPitch: number;
    readonly #root: BrioObject3D;
    readonly #bone: number;
    readonly #forward: Float64Array;
    readonly #up: Float64Array;
    readonly #side = new Float64Array(3);
    readonly #spring: Required<BrioSpringOptions>;
    /** Yaw and pitch now, how fast they change, and where they go. */
    readonly #angles = new Float64Array(2);
    readonly #speeds = new Float64Array(2);
    readonly #wanted = new Float64Array(2);
    readonly #step = new Float64Array(1);

    /**
     * Creates a solver. Call `solve()` from `animator.postPose()`.
     *
     * @param root Character with an animator
     * @param options Bone, its axes and the limits
     * @throws {Error} When the bone does not exist, or `forward` and `up` lie on one line
     */
    constructor(root: BrioObject3D, options: BrioLookAtOptions) {
        const solver = "BrioLookAt";
        this.#root = root;
        this.#bone = boneOf(skeletonOf(root, solver), options.bone, solver);
        const { forward = "z", up = "y" } = options;
        this.#forward = Float64Array.from(AXES[forward]);
        this.#up = Float64Array.from(AXES[up]);
        cross(this.#side, this.#up, this.#forward);
        if (length(this.#side) === 0) {
            throw new Error(`${solver}: 'forward' (${forward}) and 'up' (${up}) lie on one line.`);
        }
        this.maxYaw = options.maxYaw ?? 1.2;
        this.maxPitch = options.maxPitch ?? 0.7;
        this.weight = options.weight ?? 1;
        this.#spring = { frequency: options.frequency ?? 2, damping: 1 };
    }

    /**
     * Turns the bone in `pose`.
     *
     * @param pose Pose given by `animator.postPose()`
     * @param deltaTime Seconds since the last call, also given by `postPose()`
     */
    public solve(pose: BrioPose, deltaTime: number): void {
        const wanted = this.#wanted;
        wanted.fill(0);
        const o = this.#bone * 16;
        if (this.target) {
            pose.updateWorld();
            readFrame(this.#root);
            toModel(T, this.target);
            placeOf(B, pose, this.#bone);
            subtract(T, T, B);
            // The direction in the space of the bone
            const m = pose.world;
            for (let c = 0; c < 3; c++) {
                const a = o + c * 4;
                const l = Math.sqrt(m[a] ** 2 + m[a + 1] ** 2 + m[a + 2] ** 2) || 1;
                V[c] = (m[a] * T[0] + m[a + 1] * T[1] + m[a + 2] * T[2]) / l;
            }
            dot(0, V, this.#forward);
            dot(1, V, this.#side);
            dot(2, V, this.#up);
            const front = D[0];
            const side = D[1];
            wanted[0] = Math.atan2(side, front);
            wanted[1] = Math.atan2(D[2], Math.sqrt(front * front + side * side));
        }
        const weight = Math.min(1, Math.max(0, this.weight));
        wanted[0] = Math.min(this.maxYaw, Math.max(-this.maxYaw, wanted[0])) * weight;
        wanted[1] = Math.min(this.maxPitch, Math.max(-this.maxPitch, wanted[1])) * weight;
        if (this.#spring.frequency > 0) {
            this.#step[0] = deltaTime;
            stepSprings(this.#angles, this.#speeds, wanted, this.#step, this.#spring);
        } else this.#angles.set(wanted);

        ANGLE[0] = this.#angles[0];
        turn(Q1, this.#up);
        // Around the side axis a positive turn goes down
        ANGLE[0] = -this.#angles[1];
        turn(Q2, this.#side);
        multiply(Q1, Q1, Q2);
        const l = pose.local;
        const r = this.#bone * BONE_FLOATS + 3;
        for (let c = 0; c < 4; c++) Q2[c] = l[r + c];
        multiply(Q2, Q2, Q1);
        for (let c = 0; c < 4; c++) l[r + c] = Q2[c];
        pose.markChanged();
    }
}

/** Options of `BrioSpringBones`. */
export interface BrioSpringBonesOptions extends BrioSpringOptions {
    /** First bone that swings; all bones below it swing too. */
    from: string;
    /** World acceleration that pulls the bones, in units per second squared (defaults to none). */
    gravity?: ProceduralPoint;
    /** Length of the last bones of each branch, which have no child to measure (defaults to that of the bone above). */
    tipLength?: number;
}

/** Longest step of a swing, in seconds; longer frames are cut into equal parts. */
const LONGEST_STEP = 1 / 60;
/** Most parts a frame is cut into: after a long pause the bones only settle. */
const MOST_STEPS = 12;

/**
 * Lets bones swing behind the movement of a character: hair, a tail, an antenna, a cape made of bones. Each bone pulls
 * back to where the clip puts it, like a weight on a damped spring. The bones keep their lengths and do not collide.
 *
 * @example
 * ```ts
 * const tail = new BrioSpringBones(fox, { from: "Tail.1", frequency: 2.5, damping: 0.3 });
 * fox.animator?.postPose((pose, dt) => tail.solve(pose, dt));
 * ```
 */
export class BrioSpringBones {
    /** Frequency and damping; they may change at any time. */
    public readonly options: Required<BrioSpringOptions>;
    /** World acceleration that pulls the bones. */
    public gravity: ProceduralPoint | undefined;
    readonly #root: BrioObject3D;
    readonly #bones: Int32Array;
    /** Tip of each bone in its own space. */
    readonly #tips: Float64Array;
    /** Where the tips are and how fast they move, in the world. */
    readonly #places: Float64Array;
    readonly #speeds: Float64Array;
    #started: boolean = false;

    /**
     * Creates a solver. Call `solve()` from `animator.postPose()`.
     *
     * @param root Character with an animator
     * @param options First bone, stiffness, damping and gravity
     * @throws {Error} When the bone does not exist or a last bone has no length
     */
    constructor(root: BrioObject3D, options: BrioSpringBonesOptions) {
        const solver = "BrioSpringBones";
        const skeleton = skeletonOf(root, solver);
        const { parents, rest } = skeleton;
        const first = boneOf(skeleton, options.from, solver);
        const bones = [first];
        for (let i = first + 1; i < parents.length; i++)
            if (bones.includes(parents[i])) bones.push(i);
        this.#root = root;
        this.#bones = Int32Array.from(bones);
        this.#places = new Float64Array(bones.length * 3);
        this.#speeds = new Float64Array(bones.length * 3);
        this.#tips = new Float64Array(bones.length * 3);
        bones.forEach((bone, i) => {
            // The tip is the first child. A last bone points the way it hangs from the bone above
            const child = parents.indexOf(bone);
            const o = (child >= 0 ? child : bone) * BONE_FLOATS;
            const offset = Float64Array.from(rest.subarray(o, o + 3));
            const size = length(offset);
            if (child < 0 && options.tipLength !== undefined && size > 0) {
                for (let c = 0; c < 3; c++) offset[c] *= options.tipLength / size;
            }
            if (!(length(offset) > 0)) {
                throw new Error(
                    `${solver}: the bone '${skeleton.boneNames[bone]}' has no length, so it cannot swing.`,
                );
            }
            this.#tips.set(offset, i * 3);
        });
        this.options = { frequency: options.frequency ?? 2, damping: options.damping ?? 0.5 };
        this.gravity = options.gravity;
    }

    /** Puts the bones back to rest, for a character that was moved to another place at once. */
    public reset(): void {
        this.#started = false;
    }

    /**
     * Swings the bones in `pose`.
     *
     * @param pose Pose given by `animator.postPose()`
     * @param deltaTime Seconds since the last call, also given by `postPose()`
     */
    public solve(pose: BrioPose, deltaTime: number): void {
        pose.updateWorld();
        readFrame(this.#root);
        const m = this.#root.transform.worldMatrix;
        const places = this.#places;
        const speeds = this.#speeds;
        const steps = Math.min(MOST_STEPS, Math.ceil(Math.max(0, deltaTime) / LONGEST_STEP - 1e-6));
        const dt = steps > 0 ? Math.min(deltaTime / steps, LONGEST_STEP) : 0;
        // Slow enough for the step to stay stable
        const w = Math.min(2 * Math.PI * this.options.frequency, 1 / LONGEST_STEP);
        const drag = 2 * Math.max(0, this.options.damping) * w;
        const gx = this.gravity?.x ?? 0;
        const gy = this.gravity?.y ?? 0;
        const gz = this.gravity?.z ?? 0;
        for (let i = 0; i < this.#bones.length; i++) {
            const bone = this.#bones[i];
            // The bones above may have swung already
            pose.updateBoneWorld(bone);
            const o = bone * 16;
            const b = pose.world;
            const t = i * 3;
            // Joint and tip of the clip, in the character (B, V) and in the world (A, T)
            for (let r = 0; r < 3; r++) {
                B[r] = b[o + 12 + r];
                V[r] =
                    b[o + r] * this.#tips[t] +
                    b[o + 4 + r] * this.#tips[t + 1] +
                    b[o + 8 + r] * this.#tips[t + 2];
            }
            for (let r = 0; r < 3; r++) {
                A[r] = m[r] * B[0] + m[4 + r] * B[1] + m[8 + r] * B[2] + m[12 + r];
                U[r] = m[r] * V[0] + m[4 + r] * V[1] + m[8 + r] * V[2];
                T[r] = A[r] + U[r];
            }
            dot(0, U, U);
            const reach = Math.sqrt(D[0]);
            if (!this.#started) {
                for (let c = 0; c < 3; c++) {
                    places[t + c] = T[c];
                    speeds[t + c] = 0;
                }
            }
            for (let s = 0; s < steps; s++) {
                for (let c = 0; c < 3; c++) {
                    const pull = c === 0 ? gx : c === 1 ? gy : gz;
                    const speed =
                        (speeds[t + c] + (w * w * (T[c] - places[t + c]) + pull) * dt) /
                        (1 + drag * dt);
                    P[c] = places[t + c] + speed * dt;
                    U[c] = P[c] - A[c];
                }
                dot(1, U, U);
                const far = Math.sqrt(D[1]);
                for (let c = 0; c < 3; c++) {
                    // Back to the length of the bone; the speed is what is left of the movement
                    const next = far > 1e-9 ? A[c] + (U[c] / far) * reach : T[c];
                    speeds[t + c] = (next - places[t + c]) / dt;
                    places[t + c] = next;
                }
            }
            for (let r = 0; r < 3; r++) {
                C[r] =
                    TO_MODEL[r] * places[t] +
                    TO_MODEL[3 + r] * places[t + 1] +
                    TO_MODEL[6 + r] * places[t + 2] +
                    TO_MODEL[9 + r] -
                    B[r];
            }
            if (normalize(V) && normalize(C)) {
                arc(Q1, V, C);
                turnBone(pose, bone, Q1);
                pose.updateBoneWorld(bone);
            }
        }
        this.#started = true;
        pose.markChanged();
    }
}
