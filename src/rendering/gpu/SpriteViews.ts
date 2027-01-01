import type { SpriteView } from "../contracts/RenderBackend";

/** Floats of a view: the axes of the canvas in the world (4) and its origin (2), then padding. @internal */
export const VIEW_FLOATS = 8;
/** The world is the canvas: what shaders read until a view is set. @internal */
export const IDENTITY_VIEW: SpriteView = { a: 1, b: 0, c: 0, d: 1, e: 0, f: 0 };

/**
 * Writes the inverse of `view`, from canvas pixels to the world. A view that shows nothing (no zoom) gives zeros.
 *
 * @internal
 */
export function inverseView(out: Float32Array, view: Readonly<SpriteView>): Float32Array {
    const { a, b, c, d, e, f } = view;
    const area = a * d - b * c;
    const scale = area === 0 ? 0 : 1 / area;
    out[0] = d * scale;
    out[1] = -b * scale;
    out[2] = -c * scale;
    out[3] = a * scale;
    out[4] = (c * f - d * e) * scale;
    out[5] = (b * e - a * f) * scale;
    return out;
}

/** Whether two views are the same. @internal */
export function sameView(a: Float32Array, b: Float32Array): boolean {
    for (let i = 0; i < 6; i++) if (a[i] !== b[i]) return false;
    return true;
}
