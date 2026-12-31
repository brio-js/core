import { MIN_RENDER_SCALE } from "../contracts/RenderBackend";

/**
 * Pixels along one side of a pass drawn at a lower resolution.
 *
 * @param pixels Size of the viewport in canvas pixels
 * @param scale `RenderPassDescriptor.renderScale`
 * @param limit Largest size
 * @returns At least one pixel
 * @internal
 */
export function scaledSize(pixels: number, scale: number, limit: number): number {
    return Math.max(1, Math.min(limit, Math.round(pixels * scale)));
}

/**
 * Whether `scale` asks for fewer pixels than the viewport has.
 *
 * @internal
 */
export function isReduced(scale: number | undefined): scale is number {
    return scale !== undefined && scale < 1;
}

/**
 * `scale` within the limits of `RenderPassDescriptor.renderScale` (`1` for values that are not numbers).
 *
 * @internal
 */
export function clampRenderScale(scale: number): number {
    if (!(scale < 1)) return 1;
    return Math.max(MIN_RENDER_SCALE, scale);
}
