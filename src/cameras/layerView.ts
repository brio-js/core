import type { Vec2 } from "../math/vec2";

/**
 * How a 2D layer follows the camera and is scaled (`BrioLayer` implements it). Pass a layer as
 * `CameraScreenSpace2D.layer` to convert coordinates of its objects.
 *
 * @example
 * ```ts
 * const screen = camera.worldToScreen(lantern.transform.position, { layer: backdrop, scale: game.scale });
 * ```
 */
export interface LayerProjection2D {
    /** Camera scroll multiplier (parallax). */
    readonly scrollFactor: Vec2;
    /** Extra scale of the layer around `scaleOrigin`. */
    readonly scale: Vec2;
    /** Point of the viewport that `scale` keeps still, as fractions of the viewport. */
    readonly scaleOrigin: Vec2;
    /** How much of the camera zoom the layer follows. */
    readonly zoomFactor: number;
}

/**
 * The part of a layer a camera sees, resolved once per layer and camera: world pixel `p` lands on viewport pixel
 * `(p - (x, y)) * (scaleX, scaleY)`, before the camera rotation around the viewport center.
 *
 * @internal
 */
export class LayerView {
    /** World point at the top-left corner of the viewport (before rotation). */
    public x: number = 0;
    /** World point at the top-left corner of the viewport (before rotation). */
    public y: number = 0;
    /** Viewport pixels per world pixel along X (camera zoom, `game.scale` and layer scale). */
    public scaleX: number = 1;
    /** Viewport pixels per world pixel along Y. */
    public scaleY: number = 1;
    /** Left edge of the world rectangle that covers the viewport, rotation included. */
    public left: number = 0;
    /** Top edge of the world rectangle that covers the viewport. */
    public top: number = 0;
    /** Right edge of the world rectangle that covers the viewport. */
    public right: number = 0;
    /** Bottom edge of the world rectangle that covers the viewport. */
    public bottom: number = 0;
}

/** The camera side of `resolveLayerView()`: `BrioCamera2D` implements it. */
interface ViewCamera {
    readonly renderX: number;
    readonly renderY: number;
    readonly zoom: number;
    readonly rotation: number;
}

/**
 * Resolves what `camera` sees of a layer in a viewport of `viewW x viewH` pixels.
 *
 * The layer takes a part of the camera zoom (`1 + (zoom - 1) * zoomFactor`). A factor of `1` zooms around the camera
 * position like every layer always did. With any other factor the layer zooms around the viewport center, so a distant
 * backdrop stays still when the camera zooms around what it looks at. `scale` then resizes the result around
 * `scaleOrigin`.
 *
 * @param out View written by the call
 * @param camera Camera that looks at the layer
 * @param layer Layer projection; `undefined` for plain world content
 * @param viewW Viewport width in pixels
 * @param viewH Viewport height in pixels
 * @param gameScale `game.scale`
 * @returns `out`
 * @internal
 */
export function resolveLayerView(
    out: LayerView,
    camera: ViewCamera,
    layer: LayerProjection2D | undefined,
    viewW: number,
    viewH: number,
    gameScale: number,
): LayerView {
    const zoom = camera.zoom;
    let x = camera.renderX;
    let y = camera.renderY;
    let sx = zoom * gameScale;
    let sy = sx;
    if (layer) {
        const scroll = layer.scrollFactor;
        const factor = layer.zoomFactor;
        x *= scroll.x;
        y *= scroll.y;
        if (factor !== 1 && zoom !== 1) {
            const own = Math.max(1e-6, 1 + (zoom - 1) * factor) * gameScale;
            // World half sizes of the viewport at zoom 1
            const halfW = (viewW * 0.5) / gameScale;
            const halfH = (viewH * 0.5) / gameScale;
            // Camera center times the scroll factor, plus where the viewport center falls at zoom 1
            const centerX = scroll.x / zoom + 1 - scroll.x;
            const centerY = scroll.y / zoom + 1 - scroll.y;
            x += halfW * (centerX - gameScale / own);
            y += halfH * (centerY - gameScale / own);
            sx = own;
            sy = own;
        }
        const scale = layer.scale;
        if (scale.x !== 1 || scale.y !== 1) {
            const origin = layer.scaleOrigin;
            const kx = Math.max(1e-6, scale.x);
            const ky = Math.max(1e-6, scale.y);
            x += ((viewW * origin.x) / sx) * (1 - 1 / kx);
            y += ((viewH * origin.y) / sy) * (1 - 1 / ky);
            sx *= kx;
            sy *= ky;
        }
    }
    out.x = x;
    out.y = y;
    out.scaleX = sx;
    out.scaleY = sy;
    if (camera.rotation === 0) {
        out.left = x;
        out.top = y;
        out.right = x + viewW / sx;
        out.bottom = y + viewH / sy;
    } else {
        // A rotated view fits in the circle around its center
        const half = Math.hypot(viewW, viewH) * 0.5;
        const cx = x + (viewW * 0.5) / sx;
        const cy = y + (viewH * 0.5) / sy;
        out.left = cx - half / sx;
        out.right = cx + half / sx;
        out.top = cy - half / sy;
        out.bottom = cy + half / sy;
    }
    return out;
}
