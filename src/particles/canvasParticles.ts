import type { BrioSprite } from "../assets/BrioSprite";
import { BrioConsole } from "../debugging/BrioConsole";
import { Affine2D } from "../rendering/gpu/Affine2D";
import { tintedImage } from "../rendering/tintedImages";
import { LIFE_STEPS } from "./particleTables";

/** Steps the colors over life are rounded to on the 2D canvas. */
const CANVAS_TINTS = 8;
/** Most particles of one emitter drawn on the 2D canvas. @internal */
export const CANVAS_LIMIT = 1000;

const place = new Affine2D();
const warned = new Set<string>();

/** Says once per kind of emitter that the 2D canvas leaves out part of `count` particles. @internal */
export function warnCanvasLimit(owner: string, name: string, count: number): void {
    if (count <= CANVAS_LIMIT || warned.has(owner)) return;
    warned.add(owner);
    BrioConsole.report(
        "warn",
        `${owner}: the 2D canvas draws ${CANVAS_LIMIT} particles of an emitter at most; '${name}' has ${count}.`,
    );
}

/**
 * Color of `life` (0 to 1) in the table `colors`, rounded to a few steps so few copies of the image are made.
 *
 * @internal
 */
export function canvasTint(colors: Uint32Array, life: number): number {
    const step = Math.min(CANVAS_TINTS - 1, Math.floor(life * CANVAS_TINTS));
    return colors[Math.round(((step + 0.5) / CANVAS_TINTS) * LIFE_STEPS)];
}

/**
 * Draws one particle on a 2D context: the image of `sprite`, `width` wide, centered on `(x, y)` and turned.
 *
 * @internal
 * @param tint Color from `canvasTint()`, or `undefined` for the colors of the image
 */
export function drawCanvasParticle(
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    sprite: BrioSprite,
    tint: number | undefined,
    x: number,
    y: number,
    width: number,
    turn: number,
    alpha: number,
): void {
    const element = sprite.element;
    if (!element.complete || !(element.naturalWidth > 0)) return;
    const source = sprite.sourceRect;
    const sw = source?.width ?? element.naturalWidth;
    const sh = source?.height ?? element.naturalHeight;
    const height = (width * sh) / sw;
    const cos = Math.cos(turn);
    const sin = Math.sin(turn);
    const m = place.set(cos, sin, -sin, cos, x, y);
    ctx.save();
    ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    ctx.globalAlpha = Math.min(1, alpha);
    const copy = tint === undefined ? undefined : tintedImage(sprite, tint);
    if (copy) ctx.drawImage(copy, -width / 2, -height / 2, width, height);
    else {
        ctx.drawImage(
            element,
            source?.x ?? 0,
            source?.y ?? 0,
            sw,
            sh,
            -width / 2,
            -height / 2,
            width,
            height,
        );
    }
    ctx.restore();
}
