/** Smallest area, in parts of the square around the points, that counts as a triangle. */
const FLAT = 1e-9;

/** Twice the signed area of the triangle of three points. */
function area(x: Float64Array, y: Float64Array, a: number, b: number, c: number): number {
    return (x[b] - x[a]) * (y[c] - y[a]) - (x[c] - x[a]) * (y[b] - y[a]);
}

/**
 * Joins points into triangles that cover the area between them without overlapping (Delaunay): no triangle has another
 * point inside the circle through its corners, so the three clips that mix are near each other. Points on one circle, such
 * as the corners of a grid, allow several choices, and the first that overlaps no other is taken.
 *
 * It tries every three points, which is fast enough for the tens of clips of a blend space.
 *
 * @param x First value of each point
 * @param y Second value of each point
 * @returns Indices of the points, three per triangle; empty when all points are on one line
 */
export function blendTriangles(x: Float64Array, y: Float64Array): Int32Array {
    const count = x.length;
    const width = Math.max(...x) - Math.min(...x);
    const height = Math.max(...y) - Math.min(...y);
    const flat = FLAT * Math.max(width, height) ** 2;
    const found: [number, number, number][] = [];
    for (let a = 0; a < count; a++) {
        for (let b = a + 1; b < count; b++) {
            for (let c = b + 1; c < count; c++) {
                const turn = area(x, y, a, b, c);
                if (Math.abs(turn) <= flat) continue;
                const corners: [number, number, number] = turn > 0 ? [a, b, c] : [a, c, b];
                if (!isEmpty(x, y, corners)) continue;
                if (found.some((other) => overlap(x, y, corners, other, flat))) continue;
                found.push(corners);
            }
        }
    }
    return Int32Array.from(found.flat());
}

/** Whether no point lies inside the circle through the corners, which turn to the left. */
function isEmpty(x: Float64Array, y: Float64Array, corners: readonly number[]): boolean {
    const [a, b, c] = corners;
    for (let p = 0; p < x.length; p++) {
        if (p === a || p === b || p === c) continue;
        const ax = x[a] - x[p];
        const ay = y[a] - y[p];
        const bx = x[b] - x[p];
        const by = y[b] - y[p];
        const cx = x[c] - x[p];
        const cy = y[c] - y[p];
        const aa = ax * ax + ay * ay;
        const bb = bx * bx + by * by;
        const cc = cx * cx + cy * cy;
        const inside =
            ax * (by * cc - cy * bb) - ay * (bx * cc - cx * bb) + aa * (bx * cy - cx * by);
        // Points on the circle itself count as outside, whatever the rounding says
        if (inside > 1e-9 * (aa + bb + cc) ** 2) return false;
    }
    return true;
}

/** Whether two triangles share more than an edge: no edge of either has the whole other triangle on its outer side. */
function overlap(
    x: Float64Array,
    y: Float64Array,
    a: readonly number[],
    b: readonly number[],
    flat: number,
): boolean {
    const parts = (one: readonly number[], other: readonly number[]): boolean =>
        one.some((from, i) => {
            const to = one[(i + 1) % 3];
            return other.every((p) => area(x, y, from, to, p) <= flat);
        });
    return !parts(a, b) && !parts(b, a);
}
