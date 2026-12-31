import type { BrioObject3D, Collision3DType } from "../objects/BrioObject3D";
import type { BrioCollisionMesh } from "./BrioCollisionMesh";
import { ScratchVec3 } from "./scratch";

/*
 * Contacts between 3D collider shapes of every kind: capsules, turned boxes and triangle meshes, next to the upright
 * boxes and spheres that `BrioCollision`, `BrioPhysics` and `PhysicsStep` test with shorter code of their own.
 *
 * Every simple shape is a box (which may be flat: a point or a segment) grown by a radius: a sphere is a grown point and a
 * capsule a grown segment. A mesh is a set of triangles. One distance function and one overlap function then cover every
 * pair. All numbers travel in the typed arrays below instead of arguments and results, because V8 boxes a fractional
 * number that crosses a call it does not inline, and these run for every collider and triangle of a query.
 */

/**
 * A simple shape: center `0..2`, unit axes `3..11` (three vectors), half extents along them `12..14`, radius `15`.
 *
 * @internal
 */
export type ConvexShape = Float64Array;

/** Creates an empty shape. @internal */
export function createConvex(): ConvexShape {
    return new Float64Array(16);
}

/** The moving or asking shape of the contact functions. @internal */
export const SHAPE_A: ConvexShape = createConvex();

/** The simple shape it meets, when that is not a triangle. */
const SHAPE_B: ConvexShape = createConvex();

/**
 * Travel of a cast or ray: unit direction `0..2` and longest distance `3`. The origin of a ray is the center of `SHAPE_A`.
 *
 * @internal
 */
export const TRAVEL = new Float64Array(4);

/**
 * What the contact functions found: distance along the travel or depth `0`, unit normal toward `SHAPE_A` `1..3`, and point
 * on the other shape `4..6`.
 *
 * @internal
 */
export const CONTACT = new Float64Array(7);

/** Corners of the triangle that is tested, in world space. */
const TRIANGLE = new Float64Array(9);

/** Whether the shape that `SHAPE_A` meets is `TRIANGLE` rather than `SHAPE_B`. */
let againstTriangle = false;

/** Gap at which a cast counts as touching. */
const TOUCH = 1e-7;

/** Squared distance under which two cores overlap (`1e-9` units). */
const OVERLAP_SQ = 1e-18;

/** Steps of a cast; it converges in a handful, and stops short of the surface when it runs out. */
const CAST_STEPS = 64;

/** Overlapped triangles pushed out of, one after the other, before a mesh contact is given up. */
const PUSH_STEPS = 8;

// #region SHAPES

/** Whether a collider needs the functions of this module: anything but an upright box or sphere. @internal */
export function isShaped(collision: Collision3DType): boolean {
    return (
        collision.oriented === true || collision.shape === "capsule" || collision.shape === "mesh"
    );
}

const POSITION = new ScratchVec3();

/** World matrix of the collider in `readFrame`: linear part by columns `0..8`, translation `9..11`. */
const FRAME = new Float64Array(12);

/** Reads the place of `object` into `FRAME`. */
function readFrame(object: BrioObject3D): void {
    const transform = object.transform;
    const m = transform.worldMatrix;
    for (let column = 0; column < 3; column++) {
        FRAME[column * 3] = m[column * 4];
        FRAME[column * 3 + 1] = m[column * 4 + 1];
        FRAME[column * 3 + 2] = m[column * 4 + 2];
    }
    if (transform.parent) {
        FRAME[9] = m[12];
        FRAME[10] = m[13];
        FRAME[11] = m[14];
    } else {
        // The slot: the physics step moves it and rebuilds the matrix once at the end
        const p = transform.copyPosition(POSITION);
        FRAME[9] = p.x;
        FRAME[10] = p.y;
        FRAME[11] = p.z;
    }
}

/** Writes the world shape of a collider that is not a mesh into `out`. @internal */
export function readConvex(
    object: BrioObject3D,
    collision: Collision3DType,
    out: ConvexShape,
): void {
    readFrame(object);
    const { pos, size, shape } = collision;
    const round = shape !== "box";
    const width = size.x;
    const height = shape === "sphere" ? width : size.y;
    const depth = round ? width : size.z;
    const x = pos.x + width / 2;
    const y = pos.y + height / 2;
    const z = pos.z + depth / 2;
    out[12] = round ? 0 : Math.abs(width) / 2;
    out[13] = round ? Math.max(0, (height - width) / 2) : Math.abs(height) / 2;
    out[14] = round ? 0 : Math.abs(depth) / 2;
    out[15] = round ? width / 2 : 0;
    for (let k = 3; k < 12; k++) out[k] = (k - 3) % 4 === 0 ? 1 : 0;
    if (collision.oriented) {
        for (let axis = 0; axis < 9; axis += 3) {
            const ax = FRAME[axis];
            const ay = FRAME[axis + 1];
            const az = FRAME[axis + 2];
            const length = Math.sqrt(ax * ax + ay * ay + az * az);
            if (length === 0) continue;
            out[3 + axis] = ax / length;
            out[4 + axis] = ay / length;
            out[5 + axis] = az / length;
        }
    }
    for (let k = 0; k < 3; k++) {
        out[k] = FRAME[9 + k] + out[3 + k] * x + out[6 + k] * y + out[9 + k] * z;
    }
}

/** Half extents of the upright box around a shape, by axis, into `EXTENT`. */
const EXTENT = new Float64Array(3);
function readExtent(s: ConvexShape): void {
    for (let k = 0; k < 3; k++) {
        EXTENT[k] =
            Math.abs(s[3 + k]) * s[12] +
            Math.abs(s[6 + k]) * s[13] +
            Math.abs(s[9 + k]) * s[14] +
            s[15];
    }
}

/** Writes the upright world bounds of a collider of any shape into `out`: `min` `0..2`, `max` `3..5`. @internal */
export function readBounds(
    object: BrioObject3D,
    collision: Collision3DType,
    out: Float64Array,
): void {
    const mesh = collision.shape === "mesh" ? collision.mesh : undefined;
    if (!mesh) {
        readConvex(object, collision, SHAPE_B);
        readExtent(SHAPE_B);
        for (let k = 0; k < 3; k++) {
            out[k] = SHAPE_B[k] - EXTENT[k];
            out[3 + k] = SHAPE_B[k] + EXTENT[k];
        }
        return;
    }
    readFrame(object);
    const b = mesh.nodeBounds;
    for (let k = 0; k < 3; k++) {
        let low = FRAME[9 + k];
        let high = low;
        for (let axis = 0; axis < 3; axis++) {
            const one = FRAME[axis * 3 + k] * b[axis];
            const two = FRAME[axis * 3 + k] * b[3 + axis];
            low += Math.min(one, two);
            high += Math.max(one, two);
        }
        out[k] = low;
        out[3 + k] = high;
    }
}

// #endregion

// #region DISTANCE

/** Corners of the simplex: points of A minus points of B, and the points of B. */
const SIMPLEX = new Float64Array(12);
const POINTS = new Float64Array(12);
/** Weights of the corners at the point closest to the origin. */
const WEIGHTS = new Float64Array(4);
/** That point: from B to A, as long as their distance. */
const NEAREST = new Float64Array(3);
/** Best candidate of the faces of a tetrahedron: squared distance, point `1..3`, weights `4..6`. */
const FACE = new Float64Array(7);
const BEST_FACE = new Float64Array(7);
const FACES = new Uint8Array([0, 1, 2, 3, 0, 1, 3, 2, 0, 2, 3, 1, 1, 2, 3, 0]);

/** Writes the point of the triangle `i`, `j`, `k` of the simplex closest to the origin into `FACE`. */
function closestOnFace(i: number, j: number, k: number): void {
    const s = SIMPLEX;
    const ax = s[i * 3];
    const ay = s[i * 3 + 1];
    const az = s[i * 3 + 2];
    const abx = s[j * 3] - ax;
    const aby = s[j * 3 + 1] - ay;
    const abz = s[j * 3 + 2] - az;
    const acx = s[k * 3] - ax;
    const acy = s[k * 3 + 1] - ay;
    const acz = s[k * 3 + 2] - az;
    // Regions of the triangle by the signs of these products (Ericson, Real-Time Collision Detection, 5.1.5)
    const d1 = -(abx * ax + aby * ay + abz * az);
    const d2 = -(acx * ax + acy * ay + acz * az);
    const bb = abx * abx + aby * aby + abz * abz;
    const bc = abx * acx + aby * acy + abz * acz;
    const cc = acx * acx + acy * acy + acz * acz;
    const d3 = d1 - bb;
    const d4 = d2 - bc;
    const d5 = d1 - bc;
    const d6 = d2 - cc;
    let v = 0;
    let w = 0;
    const vc = d1 * d4 - d3 * d2;
    const vb = d5 * d2 - d1 * d6;
    const va = d3 * d6 - d5 * d4;
    if (d1 <= 0 && d2 <= 0) {
        v = 0;
    } else if (d3 >= 0 && d4 <= d3) {
        v = 1;
    } else if (d6 >= 0 && d5 <= d6) {
        w = 1;
    } else if (vc <= 0 && d1 >= 0 && d3 <= 0) {
        v = bb > 0 ? d1 / bb : 0;
    } else if (vb <= 0 && d2 >= 0 && d6 <= 0) {
        w = cc > 0 ? d2 / cc : 0;
    } else if (va <= 0 && d4 - d3 >= 0 && d5 - d6 >= 0) {
        const span = d4 - d3 + (d5 - d6);
        w = span > 0 ? (d4 - d3) / span : 0;
        v = 1 - w;
    } else {
        const sum = va + vb + vc;
        v = vb / sum;
        w = vc / sum;
    }
    const x = ax + abx * v + acx * w;
    const y = ay + aby * v + acy * w;
    const z = az + abz * v + acz * w;
    FACE[0] = x * x + y * y + z * z;
    FACE[1] = x;
    FACE[2] = y;
    FACE[3] = z;
    FACE[4] = 1 - v - w;
    FACE[5] = v;
    FACE[6] = w;
}

/** Whether the origin and corner `d` lie on different sides of the face `a`, `b`, `c` (or the corners are in a plane). */
function isOutside(a: number, b: number, c: number, d: number): boolean {
    const s = SIMPLEX;
    const ax = s[a * 3];
    const ay = s[a * 3 + 1];
    const az = s[a * 3 + 2];
    const bx = s[b * 3] - ax;
    const by = s[b * 3 + 1] - ay;
    const bz = s[b * 3 + 2] - az;
    const cx = s[c * 3] - ax;
    const cy = s[c * 3 + 1] - ay;
    const cz = s[c * 3 + 2] - az;
    const nx = by * cz - bz * cy;
    const ny = bz * cx - bx * cz;
    const nz = bx * cy - by * cx;
    const origin = -(ax * nx + ay * ny + az * nz);
    const dx = s[d * 3] - ax;
    const dy = s[d * 3 + 1] - ay;
    const dz = s[d * 3 + 2] - az;
    const corner = dx * nx + dy * ny + dz * nz;
    // Corners in a plane, as the faces of boxes give, leave only the sign of a rounding error
    const flat =
        corner * corner <= 1e-20 * (nx * nx + ny * ny + nz * nz) * (dx * dx + dy * dy + dz * dz);
    return flat || origin * corner <= 0;
}

/** Keeps the corners of the simplex that have a weight and returns their count. */
function reduce(count: number): number {
    let kept = 0;
    for (let i = 0; i < count; i++) {
        if (WEIGHTS[i] <= 0) continue;
        for (let k = 0; k < 3; k++) {
            SIMPLEX[kept * 3 + k] = SIMPLEX[i * 3 + k];
            POINTS[kept * 3 + k] = POINTS[i * 3 + k];
        }
        WEIGHTS[kept++] = WEIGHTS[i];
    }
    return kept;
}

/** Finds the point of the simplex closest to the origin and drops the corners it does not need; `0` when inside. */
function closestOnSimplex(count: number): number {
    const s = SIMPLEX;
    if (count === 1) {
        WEIGHTS[0] = 1;
        NEAREST[0] = s[0];
        NEAREST[1] = s[1];
        NEAREST[2] = s[2];
        return 1;
    }
    if (count === 2) {
        const x = s[3] - s[0];
        const y = s[4] - s[1];
        const z = s[5] - s[2];
        const length = x * x + y * y + z * z;
        const along = -(s[0] * x + s[1] * y + s[2] * z);
        const t = length > 0 ? Math.max(0, Math.min(1, along / length)) : 0;
        WEIGHTS[0] = 1 - t;
        WEIGHTS[1] = t;
        NEAREST[0] = s[0] + x * t;
        NEAREST[1] = s[1] + y * t;
        NEAREST[2] = s[2] + z * t;
        return reduce(2);
    }
    if (count === 3) {
        closestOnFace(0, 1, 2);
        for (let k = 0; k < 3; k++) {
            NEAREST[k] = FACE[1 + k];
            WEIGHTS[k] = FACE[4 + k];
        }
        return reduce(3);
    }
    let best = -1;
    for (let f = 0; f < 16; f += 4) {
        const a = FACES[f];
        const b = FACES[f + 1];
        const c = FACES[f + 2];
        if (!isOutside(a, b, c, FACES[f + 3])) continue;
        closestOnFace(a, b, c);
        if (best >= 0 && FACE[0] >= BEST_FACE[0]) continue;
        best = f;
        BEST_FACE.set(FACE);
    }
    if (best < 0) return 0;
    WEIGHTS[FACES[best + 3]] = 0;
    for (let k = 0; k < 3; k++) {
        NEAREST[k] = BEST_FACE[1 + k];
        WEIGHTS[FACES[best + k]] = BEST_FACE[4 + k];
    }
    return reduce(4);
}

/** Adds the corner of A minus B furthest against `NEAREST` to the simplex as corner `at`. */
function addSupport(at: number): void {
    const vx = NEAREST[0];
    const vy = NEAREST[1];
    const vz = NEAREST[2];
    const a = SHAPE_A;
    let x = a[0];
    let y = a[1];
    let z = a[2];
    for (let axis = 0; axis < 3; axis++) {
        const h = a[12 + axis];
        if (h === 0) continue;
        const i = 3 + axis * 3;
        const side = a[i] * vx + a[i + 1] * vy + a[i + 2] * vz > 0 ? -h : h;
        x += a[i] * side;
        y += a[i + 1] * side;
        z += a[i + 2] * side;
    }
    let bx: number;
    let by: number;
    let bz: number;
    if (againstTriangle) {
        const t = TRIANGLE;
        const d0 = t[0] * vx + t[1] * vy + t[2] * vz;
        const d1 = t[3] * vx + t[4] * vy + t[5] * vz;
        const d2 = t[6] * vx + t[7] * vy + t[8] * vz;
        const corner = d0 >= d1 && d0 >= d2 ? 0 : d1 >= d2 ? 3 : 6;
        bx = t[corner];
        by = t[corner + 1];
        bz = t[corner + 2];
    } else {
        const b = SHAPE_B;
        bx = b[0];
        by = b[1];
        bz = b[2];
        for (let axis = 0; axis < 3; axis++) {
            const h = b[12 + axis];
            if (h === 0) continue;
            const i = 3 + axis * 3;
            const side = b[i] * vx + b[i + 1] * vy + b[i + 2] * vz > 0 ? h : -h;
            bx += b[i] * side;
            by += b[i + 1] * side;
            bz += b[i + 2] * side;
        }
    }
    const i = at * 3;
    SIMPLEX[i] = x - bx;
    SIMPLEX[i + 1] = y - by;
    SIMPLEX[i + 2] = z - bz;
    POINTS[i] = bx;
    POINTS[i + 1] = by;
    POINTS[i + 2] = bz;
}

/**
 * Distance between the cores (the shapes without their radius) of `SHAPE_A` and the other shape, by the algorithm of
 * Gilbert, Johnson and Keerthi. Writes the distance into `CONTACT[0]`, the unit normal from the other shape to A and the
 * closest point of the other core. Returns `false`, with only the point written, when the cores overlap.
 */
function measure(): boolean {
    const b = againstTriangle ? TRIANGLE : SHAPE_B;
    for (let k = 0; k < 3; k++) NEAREST[k] = SHAPE_A[k] - b[k];
    let count = 0;
    let distanceSq = Infinity;
    for (let step = 0; step < 32; step++) {
        addSupport(count);
        const at = count * 3;
        if (count > 0) {
            // No corner is closer by more than rounding: done
            const gain =
                distanceSq -
                (NEAREST[0] * SIMPLEX[at] +
                    NEAREST[1] * SIMPLEX[at + 1] +
                    NEAREST[2] * SIMPLEX[at + 2]);
            if (gain <= 1e-12 * distanceSq) break;
        }
        const next = closestOnSimplex(count + 1);
        const nextSq = NEAREST[0] * NEAREST[0] + NEAREST[1] * NEAREST[1] + NEAREST[2] * NEAREST[2];
        if (next === 0 || nextSq <= OVERLAP_SQ) {
            writePoint(next === 0 ? 4 : next, next === 0);
            CONTACT[0] = 0;
            return false;
        }
        count = next;
        if (nextSq >= distanceSq) {
            distanceSq = nextSq;
            break;
        }
        distanceSq = nextSq;
    }
    const distance = Math.sqrt(distanceSq);
    writePoint(count, false);
    CONTACT[0] = distance;
    CONTACT[1] = NEAREST[0] / distance;
    CONTACT[2] = NEAREST[1] / distance;
    CONTACT[3] = NEAREST[2] / distance;
    return true;
}

/** Writes the point of the other core at the weights of the simplex, or the middle of its corners. */
function writePoint(count: number, middle: boolean): void {
    for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let i = 0; i < count; i++) sum += POINTS[i * 3 + k] * (middle ? 0.25 : WEIGHTS[i]);
        CONTACT[4 + k] = sum;
    }
}

// #endregion

// #region OVERLAP

/** Direction in which `separate` measures, not of unit length. */
const AXIS = new Float64Array(3);
/** Smallest push so far and its direction. */
const PUSH = new Float64Array(4);

/** Measures the push along `AXIS` that takes the core of A out of the other one, and keeps it when it is the smallest. */
function separate(bias: number): void {
    const x = AXIS[0];
    const y = AXIS[1];
    const z = AXIS[2];
    const length = Math.sqrt(x * x + y * y + z * z);
    if (length < 1e-9) return;
    const a = SHAPE_A;
    const center = a[0] * x + a[1] * y + a[2] * z;
    let reach = 0;
    for (let i = 0; i < 3; i++) {
        reach += a[12 + i] * Math.abs(a[3 + i * 3] * x + a[4 + i * 3] * y + a[5 + i * 3] * z);
    }
    let low: number;
    let high: number;
    if (againstTriangle) {
        const t = TRIANGLE;
        const d0 = t[0] * x + t[1] * y + t[2] * z;
        const d1 = t[3] * x + t[4] * y + t[5] * z;
        const d2 = t[6] * x + t[7] * y + t[8] * z;
        low = Math.min(d0, d1, d2);
        high = Math.max(d0, d1, d2);
    } else {
        const b = SHAPE_B;
        const middle = b[0] * x + b[1] * y + b[2] * z;
        let half = 0;
        for (let i = 0; i < 3; i++) {
            half += b[12 + i] * Math.abs(b[3 + i * 3] * x + b[4 + i * 3] * y + b[5 + i * 3] * z);
        }
        low = middle - half;
        high = middle + half;
    }
    const forward = Math.max(0, (high - (center - reach)) / length);
    const back = Math.max(0, (center + reach - low) / length);
    const depth = Math.min(forward, back);
    if (depth * bias >= PUSH[0]) return;
    const sign = (forward <= back ? 1 : -1) / length;
    PUSH[0] = depth;
    PUSH[1] = x * sign;
    PUSH[2] = y * sign;
    PUSH[3] = z * sign;
}

/** `AXIS` = the direction at `i` of `p` across the direction at `j` of `q`. */
function cross(p: Float64Array, i: number, q: Float64Array, j: number): void {
    AXIS[0] = p[i + 1] * q[j + 2] - p[i + 2] * q[j + 1];
    AXIS[1] = p[i + 2] * q[j] - p[i] * q[j + 2];
    AXIS[2] = p[i] * q[j + 1] - p[i + 1] * q[j];
}

/** Edges of `TRIANGLE`. */
const EDGES = new Float64Array(9);

/**
 * How deep `SHAPE_A` is in the other shape: writes the shortest push out of it into `CONTACT` (depth, unit normal toward
 * A, point) and returns whether they touch. Cores that are apart touch by their radius; cores that overlap are parted
 * along the face or pair of edges that needs the least (the separating axis test).
 */
function penetrate(): boolean {
    const radius = SHAPE_A[15] + (againstTriangle ? 0 : SHAPE_B[15]);
    if (measure()) {
        const depth = radius - CONTACT[0];
        if (depth < 0) return false;
        CONTACT[0] = depth;
        if (!againstTriangle)
            for (let k = 1; k < 4; k++) CONTACT[3 + k] += CONTACT[k] * SHAPE_B[15];
        return true;
    }
    PUSH[0] = Infinity;
    const a = SHAPE_A;
    for (let i = 3; i < 12; i += 3) {
        AXIS[0] = a[i];
        AXIS[1] = a[i + 1];
        AXIS[2] = a[i + 2];
        separate(1);
    }
    let other = SHAPE_B;
    let first = 3;
    if (againstTriangle) {
        for (let k = 0; k < 9; k++) EDGES[k] = TRIANGLE[(k + 3) % 9] - TRIANGLE[k];
        cross(EDGES, 0, EDGES, 3);
        separate(1);
        other = EDGES;
        first = 0;
    } else {
        for (let i = 3; i < 12; i += 3) {
            AXIS[0] = other[i];
            AXIS[1] = other[i + 1];
            AXIS[2] = other[i + 2];
            separate(1);
        }
    }
    // Edges have to win by a little, so a flat contact keeps the normal of its face
    for (let i = 3; i < 12; i += 3) {
        for (let j = 0; j < 9; j += 3) {
            cross(a, i, other, first + j);
            separate(1.0001);
        }
    }
    CONTACT[0] = PUSH[0] + radius;
    CONTACT[1] = PUSH[1];
    CONTACT[2] = PUSH[2];
    CONTACT[3] = PUSH[3];
    return true;
}

/** Whether `SHAPE_A` touches the other shape. */
function touches(): boolean {
    return !measure() || CONTACT[0] <= SHAPE_A[15] + (againstTriangle ? 0 : SHAPE_B[15]);
}

// #endregion

// #region TRAVEL

/** Center of `SHAPE_A` before a cast moved it. */
const START = new Float64Array(3);

/**
 * Moves `SHAPE_A` along `TRAVEL` until it touches the other shape: each step goes as far as the gap allows, which never
 * passes a convex shape. Writes travel, normal and point into `CONTACT`; `SHAPE_A` ends where it started.
 */
function advance(): boolean {
    const a = SHAPE_A;
    const radius = a[15] + (againstTriangle ? 0 : SHAPE_B[15]);
    for (let k = 0; k < 3; k++) START[k] = a[k];
    let t = 0;
    let hit = true;
    let nx = 0;
    let ny = 0;
    let nz = 0;
    for (let step = 0; step < CAST_STEPS; step++) {
        const apart = measure();
        const gap = CONTACT[0] - radius;
        if (!apart || gap <= TOUCH) {
            if (step === 0) {
                penetrateAtStart(apart);
            } else if (CONTACT[0] < 1e-5 || !apart) {
                // Too close to tell the direction: the one of the step before
                CONTACT[1] = nx;
                CONTACT[2] = ny;
                CONTACT[3] = nz;
            }
            break;
        }
        nx = CONTACT[1];
        ny = CONTACT[2];
        nz = CONTACT[3];
        const speed = -(nx * TRAVEL[0] + ny * TRAVEL[1] + nz * TRAVEL[2]);
        if (speed <= 1e-12) {
            hit = false;
            break;
        }
        t += gap / speed;
        if (t > TRAVEL[3]) {
            hit = false;
            break;
        }
        for (let k = 0; k < 3; k++) a[k] = START[k] + TRAVEL[k] * t;
    }
    for (let k = 0; k < 3; k++) a[k] = START[k];
    if (!hit) return false;
    CONTACT[0] = t;
    if (!againstTriangle) for (let k = 1; k < 4; k++) CONTACT[3 + k] += CONTACT[k] * SHAPE_B[15];
    return true;
}

/** Normal of a cast that starts in contact: the way out. */
function penetrateAtStart(apart: boolean): void {
    if (apart) return;
    const x = CONTACT[4];
    const y = CONTACT[5];
    const z = CONTACT[6];
    penetrate();
    CONTACT[4] = x;
    CONTACT[5] = y;
    CONTACT[6] = z;
}

/** Ray from the center of `SHAPE_A` along `TRAVEL` against `SHAPE_B`. */
function rayConvex(): boolean {
    const b = SHAPE_B;
    const d = TRAVEL;
    // In the axes of the shape
    let near = -Infinity;
    let far = Infinity;
    let entry = -1;
    let sign = 1;
    const round = b[15] > 0;
    let mm = 0;
    let md = 0;
    let along = 0;
    let slope = 0;
    for (let axis = 0; axis < 3; axis++) {
        const i = 3 + axis * 3;
        let o = 0;
        let v = 0;
        for (let k = 0; k < 3; k++) {
            o += (SHAPE_A[k] - b[k]) * b[i + k];
            v += d[k] * b[i + k];
        }
        if (round) {
            if (axis === 1) {
                along = o;
                slope = v;
            } else {
                mm += o * o;
                md += o * v;
            }
            continue;
        }
        const h = b[12 + axis];
        if (Math.abs(v) < 1e-15) {
            if (Math.abs(o) > h) return false;
            continue;
        }
        const one = (-h - o) / v;
        const two = (h - o) / v;
        const low = Math.min(one, two);
        if (low > near) {
            near = low;
            entry = i;
            sign = v > 0 ? -1 : 1;
        }
        far = Math.min(far, Math.max(one, two));
    }
    let t: number;
    if (round) {
        const r = b[15];
        const h = b[13];
        const cap = Math.max(-h, Math.min(h, along));
        if (mm + (along - cap) * (along - cap) <= r * r) return startInside();
        t = Infinity;
        // The side: a cylinder without ends
        const side = 1 - slope * slope;
        const disc = md * md - side * (mm - r * r);
        if (side > 1e-15 && disc >= 0) {
            const at = (-md - Math.sqrt(disc)) / side;
            if (at >= 0 && Math.abs(along + slope * at) <= h) t = at;
        }
        // The ends: spheres around the ends of the segment
        for (let end = -h; end <= h; end += h > 0 ? 2 * h : 1) {
            const m = along - end;
            const q = md + m * slope;
            const rest = q * q - (mm + m * m - r * r);
            if (rest < 0) continue;
            const at = -q - Math.sqrt(rest);
            if (at >= 0 && at < t) t = at;
        }
        if (t === Infinity || t > d[3]) return false;
        const c = Math.max(-h, Math.min(h, along + slope * t));
        CONTACT[0] = t;
        for (let k = 0; k < 3; k++) {
            CONTACT[4 + k] = SHAPE_A[k] + d[k] * t;
            CONTACT[1 + k] = (CONTACT[4 + k] - (b[k] + b[6 + k] * c)) / r;
        }
        return true;
    }
    if (near > far || far < 0) return false;
    if (near <= 0) return startInside();
    if (near > d[3]) return false;
    CONTACT[0] = near;
    for (let k = 0; k < 3; k++) {
        CONTACT[1 + k] = b[entry + k] * sign;
        CONTACT[4 + k] = SHAPE_A[k] + d[k] * near;
    }
    return true;
}

/** A ray that starts inside a shape hits it at once, facing back. */
function startInside(): boolean {
    CONTACT[0] = 0;
    for (let k = 0; k < 3; k++) {
        CONTACT[1 + k] = -TRAVEL[k];
        CONTACT[4 + k] = SHAPE_A[k];
    }
    return true;
}

/** Ray from the center of `SHAPE_A` along `TRAVEL` against `TRIANGLE`, both sides (Möller and Trumbore). */
function rayTriangle(): boolean {
    const p = TRIANGLE;
    const dx = TRAVEL[0];
    const dy = TRAVEL[1];
    const dz = TRAVEL[2];
    const ax = p[3] - p[0];
    const ay = p[4] - p[1];
    const az = p[5] - p[2];
    const bx = p[6] - p[0];
    const by = p[7] - p[1];
    const bz = p[8] - p[2];
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    const det = -(dx * nx + dy * ny + dz * nz);
    const length = Math.sqrt(nx * nx + ny * ny + nz * nz);
    if (Math.abs(det) <= 1e-12 * length) return false;
    const ox = SHAPE_A[0] - p[0];
    const oy = SHAPE_A[1] - p[1];
    const oz = SHAPE_A[2] - p[2];
    const t = (ox * nx + oy * ny + oz * nz) / det;
    if (t < 0 || t > TRAVEL[3]) return false;
    // A sliver of tolerance closes the seam between two triangles
    const ex = oy * dz - oz * dy;
    const ey = oz * dx - ox * dz;
    const ez = ox * dy - oy * dx;
    const u = (bx * ex + by * ey + bz * ez) / det;
    const v = -(ax * ex + ay * ey + az * ez) / det;
    if (u < -1e-9 || v < -1e-9 || u + v > 1 + 1e-9) return false;
    const side = det > 0 ? 1 / length : -1 / length;
    CONTACT[0] = t;
    CONTACT[1] = nx * side;
    CONTACT[2] = ny * side;
    CONTACT[3] = nz * side;
    CONTACT[4] = SHAPE_A[0] + dx * t;
    CONTACT[5] = SHAPE_A[1] + dy * t;
    CONTACT[6] = SHAPE_A[2] + dz * t;
    return true;
}

// #endregion

// #region MESH

/** What `searchMesh` asks of the triangles. */
const enum Search {
    /** The first one a ray meets. */
    Ray,
    /** The first one a moving shape touches. */
    Cast,
    /** Any one that is touched. */
    Any,
    /** The one the shape is deepest in. */
    Deepest,
}

/** The travel in the space of the mesh: origin `0..2`, direction `3..5`, half extents of the shape `6..8`. */
const LOCAL = new Float64Array(9);
/** Best contact of a search. */
const FOUND = new Float64Array(7);
/** Inverse of the linear part of `FRAME`, by rows. */
const INVERSE = new Float64Array(9);
/** Nodes left to visit. The tree is at most 32 levels deep, plus one per halving of the triangles below that. */
const STACK = new Int32Array(80);

/** Inverts the linear part of `FRAME`; `false` when the object is flat. */
function invertFrame(): boolean {
    const m = FRAME;
    const out = INVERSE;
    out[0] = m[4] * m[8] - m[5] * m[7];
    out[1] = m[5] * m[6] - m[3] * m[8];
    out[2] = m[3] * m[7] - m[4] * m[6];
    out[3] = m[2] * m[7] - m[1] * m[8];
    out[4] = m[0] * m[8] - m[2] * m[6];
    out[5] = m[1] * m[6] - m[0] * m[7];
    out[6] = m[1] * m[5] - m[2] * m[4];
    out[7] = m[2] * m[3] - m[0] * m[5];
    out[8] = m[0] * m[4] - m[1] * m[3];
    const det = m[0] * out[0] + m[1] * out[1] + m[2] * out[2];
    if (Math.abs(det) < 1e-18) return false;
    for (let k = 0; k < 9; k++) out[k] /= det;
    return true;
}

/** Whether the travel in `LOCAL` meets node `node` within `FOUND[0]`. */
function meetsNode(bounds: Float32Array, node: number): boolean {
    let near = 0;
    let far = FOUND[0];
    for (let axis = 0; axis < 3; axis++) {
        const reach = LOCAL[6 + axis];
        const low = bounds[node * 6 + axis] - reach - LOCAL[axis];
        const high = bounds[node * 6 + 3 + axis] + reach - LOCAL[axis];
        const v = LOCAL[3 + axis];
        if (Math.abs(v) < 1e-15) {
            if (low > 0 || high < 0) return false;
            continue;
        }
        const one = low / v;
        const two = high / v;
        near = Math.max(near, Math.min(one, two));
        far = Math.min(far, Math.max(one, two));
        if (near > far) return false;
    }
    return true;
}

/** Asks the triangles near `SHAPE_A` (and its travel) one of the questions of `Search`; the answer is in `CONTACT`. */
function searchMesh(mesh: BrioCollisionMesh, object: BrioObject3D, search: Search): boolean {
    readFrame(object);
    if (!invertFrame()) return false;
    const travels = search === Search.Ray || search === Search.Cast;
    if (search === Search.Ray) EXTENT.fill(0);
    else readExtent(SHAPE_A);
    for (let row = 0; row < 3; row++) {
        let origin = 0;
        let direction = 0;
        let reach = 0;
        for (let k = 0; k < 3; k++) {
            const m = INVERSE[row * 3 + k];
            origin += m * (SHAPE_A[k] - FRAME[9 + k]);
            direction += m * TRAVEL[k];
            reach += Math.abs(m) * EXTENT[k];
        }
        LOCAL[row] = origin;
        LOCAL[3 + row] = travels ? direction : 0;
        // The bounds are 32-bit numbers: a hair more than the shape
        LOCAL[6 + row] = reach + 1e-6 * (1 + Math.abs(origin));
    }
    againstTriangle = true;
    const bounds = mesh.nodeBounds;
    const links = mesh.nodeLinks;
    const corners = mesh.triangles;
    const longest = TRAVEL[3];
    FOUND[0] = travels ? longest : 0;
    let deepest = -1;
    let facing = 2;
    let found = false;
    let top = 0;
    STACK[top++] = 0;
    while (top > 0) {
        const node = STACK[--top];
        if (!meetsNode(bounds, node)) continue;
        const count = links[node * 2 + 1];
        if (count === 0) {
            STACK[top++] = links[node * 2];
            STACK[top++] = node + 1;
            continue;
        }
        const first = links[node * 2];
        for (let triangle = first; triangle < first + count; triangle++) {
            for (let corner = 0; corner < 9; corner += 3) {
                const x = corners[triangle * 9 + corner];
                const y = corners[triangle * 9 + corner + 1];
                const z = corners[triangle * 9 + corner + 2];
                for (let k = 0; k < 3; k++) {
                    TRIANGLE[corner + k] =
                        FRAME[k] * x + FRAME[3 + k] * y + FRAME[6 + k] * z + FRAME[9 + k];
                }
            }
            if (search === Search.Any) {
                if (touches()) return true;
                continue;
            }
            if (search === Search.Deepest) {
                if (!penetrate() || CONTACT[0] <= deepest) continue;
                deepest = CONTACT[0];
                PUSHED.set(CONTACT);
                found = true;
                continue;
            }
            TRAVEL[3] = FOUND[0];
            const hit = search === Search.Ray ? rayTriangle() : advance();
            TRAVEL[3] = longest;
            if (!hit) continue;
            // Among the triangles touched at the same time, the one that faces the travel most stops it
            const against =
                CONTACT[1] * TRAVEL[0] + CONTACT[2] * TRAVEL[1] + CONTACT[3] * TRAVEL[2];
            if (found && CONTACT[0] >= FOUND[0] - TOUCH && against >= facing) continue;
            facing = against;
            FOUND.set(CONTACT);
            found = true;
        }
    }
    if (travels && found) CONTACT.set(FOUND);
    return found;
}

/** Deepest contact of `searchMesh`. */
const PUSHED = new Float64Array(7);
/** Sum of the pushes out of a mesh. */
const TOTAL = new Float64Array(3);

/**
 * Pushes `SHAPE_A` out of every triangle it is in, the deepest first: on a floor of many triangles that lifts it, and the
 * sideways way out of the neighbours is never taken. Writes the whole push into `CONTACT` as depth and normal.
 */
function pushOutOfMesh(mesh: BrioCollisionMesh, object: BrioObject3D): boolean {
    let touched = false;
    TOTAL.fill(0);
    for (let k = 0; k < 3; k++) START[k] = SHAPE_A[k];
    for (let step = 0; step < PUSH_STEPS; step++) {
        if (!searchMesh(mesh, object, Search.Deepest)) break;
        if (touched && PUSHED[0] < TOUCH) break;
        touched = true;
        for (let k = 0; k < 3; k++) {
            TOTAL[k] += PUSHED[1 + k] * PUSHED[0];
            SHAPE_A[k] = START[k] + TOTAL[k];
        }
    }
    for (let k = 0; k < 3; k++) SHAPE_A[k] = START[k];
    if (!touched) return false;
    const x = TOTAL[0];
    const y = TOTAL[1];
    const z = TOTAL[2];
    const depth = Math.sqrt(x * x + y * y + z * z);
    CONTACT.set(PUSHED);
    CONTACT[0] = depth;
    if (depth > 0) for (let k = 0; k < 3; k++) CONTACT[1 + k] = TOTAL[k] / depth;
    return true;
}

// #endregion

// #region COLLIDERS

/** The mesh of a mesh collider that has one. */
function meshOf(collision: Collision3DType): BrioCollisionMesh | undefined {
    return collision.shape === "mesh" ? collision.mesh : undefined;
}

/** Whether a mesh collider was left without its mesh, so nothing can touch it. */
function isEmpty(collision: Collision3DType): boolean {
    return collision.shape === "mesh" && !collision.mesh;
}

/**
 * Casts a ray from the center of `SHAPE_A` along `TRAVEL` against a collider. The answer is in `CONTACT`.
 *
 * @internal
 */
export function rayCollider(object: BrioObject3D, collision: Collision3DType): boolean {
    const mesh = meshOf(collision);
    if (mesh) return searchMesh(mesh, object, Search.Ray);
    if (isEmpty(collision)) return false;
    readConvex(object, collision, SHAPE_B);
    return rayConvex();
}

/** Moves `SHAPE_A` along `TRAVEL` against a collider. The answer is in `CONTACT`. @internal */
export function castCollider(object: BrioObject3D, collision: Collision3DType): boolean {
    const mesh = meshOf(collision);
    if (mesh) return searchMesh(mesh, object, Search.Cast);
    if (isEmpty(collision)) return false;
    readConvex(object, collision, SHAPE_B);
    againstTriangle = false;
    return advance();
}

/** Whether `SHAPE_A` touches a collider. @internal */
export function touchesCollider(object: BrioObject3D, collision: Collision3DType): boolean {
    const mesh = meshOf(collision);
    if (mesh) return searchMesh(mesh, object, Search.Any);
    if (isEmpty(collision)) return false;
    readConvex(object, collision, SHAPE_B);
    againstTriangle = false;
    return touches();
}

/**
 * The push that takes collider `one` out of collider `two`: depth and unit normal in `CONTACT`. Returns `false` when they
 * do not touch, or when both are meshes.
 *
 * @internal
 */
export function pushOut(
    one: BrioObject3D,
    c1: Collision3DType,
    two: BrioObject3D,
    c2: Collision3DType,
): boolean {
    if (isEmpty(c1) || isEmpty(c2)) return false;
    const mesh = meshOf(c2);
    if (meshOf(c1)) {
        if (mesh || !pushOut(two, c2, one, c1)) return false;
        for (let k = 1; k < 4; k++) CONTACT[k] = -CONTACT[k];
        return true;
    }
    readConvex(one, c1, SHAPE_A);
    if (mesh) return pushOutOfMesh(mesh, two);
    readConvex(two, c2, SHAPE_B);
    againstTriangle = false;
    return penetrate();
}

/** Whether two colliders touch; two meshes never do. @internal */
export function collidersTouch(
    one: BrioObject3D,
    c1: Collision3DType,
    two: BrioObject3D,
    c2: Collision3DType,
): boolean {
    if (c1.shape === "mesh") {
        return c2.shape !== "mesh" && collidersTouch(two, c2, one, c1);
    }
    readConvex(one, c1, SHAPE_A);
    return touchesCollider(two, c2);
}

// #endregion
