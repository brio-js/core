import type { BrioSprite } from "../assets/BrioSprite";

/** Tinted copies kept per image; the oldest one makes room. */
const COPIES_PER_IMAGE = 16;

/** Tint that leaves an image as it is. @internal */
export const NO_TINT = 0xffffff;

type Surface = HTMLCanvasElement | OffscreenCanvas;

interface TintedCopy {
    readonly tint: number;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly surface: Surface;
}

/** Copies by image, dropped with it. */
const copies = new WeakMap<HTMLImageElement, TintedCopy[]>();

/**
 * The part of an image that `sprite` shows, multiplied with `tint` (`0xRRGGBB`), for the 2D canvas, which has no such
 * operation in `drawImage()`. Copies are made on first use and kept, so a color that changes in every frame costs one
 * copy per frame.
 *
 * @returns The copy, or `undefined` while the image has not loaded or without a 2D canvas
 * @internal
 */
export function tintedImage(sprite: BrioSprite, tint: number): Surface | undefined {
    const element = sprite.element;
    if (!element.complete || !(element.naturalWidth > 0)) return undefined;
    const source = sprite.sourceRect;
    const x = source?.x ?? 0;
    const y = source?.y ?? 0;
    const width = source?.width ?? element.naturalWidth;
    const height = source?.height ?? element.naturalHeight;
    let list = copies.get(element);
    if (!list) {
        list = [];
        copies.set(element, list);
        const forget = list;
        // The element shows another picture from now on
        element.addEventListener("load", () => (forget.length = 0));
    }
    for (let i = 0; i < list.length; i++) {
        const copy = list[i];
        if (
            copy.tint === tint &&
            copy.x === x &&
            copy.y === y &&
            copy.width === width &&
            copy.height === height
        ) {
            return copy.surface;
        }
    }
    const surface =
        typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(width, height)
            : document.createElement("canvas");
    surface.width = width;
    surface.height = height;
    const ctx = surface.getContext("2d") as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
    if (!ctx) return undefined;
    ctx.drawImage(element, x, y, width, height, 0, 0, width, height);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = `#${tint.toString(16).padStart(6, "0")}`;
    ctx.fillRect(0, 0, width, height);
    // The fill covered the transparent pixels too
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(element, x, y, width, height, 0, 0, width, height);
    if (list.length >= COPIES_PER_IMAGE) list.shift();
    list.push({ tint, x, y, width, height, surface });
    return surface;
}
