import type { Transform2DSink } from "../rendering/gpu/Affine2D";
import type { BrioTransform2D } from "../objects/BrioTransform2D";

/**
 * Applies the child frame of `transform` and of all its ancestors to `ctx`, root first: translation, rotation and
 * skew around the pivot, then scale (the same order as `BrioTransform2D.getWorldPosition`).
 *
 * @internal
 */
export function applyParentFrame(ctx: Transform2DSink, transform: BrioTransform2D): void {
    if (transform.parent) applyParentFrame(ctx, transform.parent);
    ctx.translate(transform.position.x, transform.position.y);
    const rotation = transform.rotation;
    const skew = transform.skew;
    if (rotation !== 0 || skew.x !== 0 || skew.y !== 0) {
        const px = transform.renderSize.x * transform.pivot.x;
        const py = transform.renderSize.y * transform.pivot.y;
        ctx.translate(px, py);
        if (rotation !== 0) ctx.rotate(rotation);
        if (skew.x !== 0 || skew.y !== 0)
            ctx.transform(1, Math.tan(skew.x), Math.tan(skew.y), 1, 0, 0);
        ctx.translate(-px, -py);
    }
    const scale = transform.scale;
    if (scale.x !== 1 || scale.y !== 1) ctx.scale(scale.x, scale.y);
}
