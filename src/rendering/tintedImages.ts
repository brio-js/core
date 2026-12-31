import type { BrioSprite } from "../assets/BrioSprite";

/** Tinted copies kept per image; the oldest one makes room. */
const COPIES_PER_IMAGE = 16;

/** Tint that leaves an image as it is. @internal */
export const NO_TINT = 0xffffff;

type Surface = HTMLCanvasElement | OffscreenCanvas;

interface TintedCopy {
    readonly version: number;
    readonly tint: number;
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    readonly surface: Surface;
}

/** Copies by image, dropped with it. */
const copies = new WeakMap<HTMLImageElement | Surface, TintedCopy[]>();

/**
 * The part of an image that `sprite` shows, multiplied with `tint` (`0xRRGGBB`), for the 2D canvas, which has no such
 * operation in `drawImage()`. Copies are made on first use and kept, so a color that changes in every frame costs one
 * copy per frame.
 *
 * @param sprite Sprite whose part of the image is copied
 * @param tint Color as `0xRRGGBB`
 * @param picture What stands for the image of the sprite, when a palette changed its colors
 * @param version Changes with the pixels of `picture`
 * @returns The copy, or `undefined` while the image has not loaded or without a 2D canvas
 * @internal
 */
export function tintedImage(
    sprite: BrioSprite,
    tint: number,
    picture: HTMLImageElement | Surface = sprite.element,
    version: number = -1,
): Surface | undefined {
    const element = sprite.element;
    if (!element.complete || !(element.naturalWidth > 0)) return undefined;
    const source = sprite.sourceRect;
    const x = source?.x ?? 0;
    const y = source?.y ?? 0;
    const width = source?.width ?? element.naturalWidth;
    const height = source?.height ?? element.naturalHeight;
    let list = copies.get(picture);
    if (!list) {
        list = [];
        copies.set(picture, list);
        const forget = list;
        // The element shows another picture from now on
        element.addEventListener("load", () => (forget.length = 0));
    }
    for (let i = 0; i < list.length; i++) {
        const copy = list[i];
        if (
            copy.tint === tint &&
            copy.version === version &&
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
    ctx.drawImage(picture, x, y, width, height, 0, 0, width, height);
    ctx.globalCompositeOperation = "multiply";
    ctx.fillStyle = `#${tint.toString(16).padStart(6, "0")}`;
    ctx.fillRect(0, 0, width, height);
    // The fill covered the transparent pixels too
    ctx.globalCompositeOperation = "destination-in";
    ctx.drawImage(picture, x, y, width, height, 0, 0, width, height);
    if (list.length >= COPIES_PER_IMAGE) list.shift();
    list.push({ version, tint, x, y, width, height, surface });
    return surface;
}
