import { BrioText } from "../objects/BrioText";
import type { SpriteDraw } from "./contracts/RenderBackend";
import type { Affine2D } from "./gpu/Affine2D";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = HTMLCanvasElement | OffscreenCanvas;

/** Largest side of a text raster; longer texts draw on the 2D canvas. */
const MAX_TEXT_SURFACE = 2048;

/** Raster of one text, and everything its pixels depend on. */
interface TextRaster {
    readonly surface: Surface;
    readonly ctx: Context2D;
    version: number;
    text: string;
    font: string;
    fontEpoch: number;
    color: string;
    strokeColor: string;
    strokeWidth: number;
    shadowColor: string | undefined;
    shadowBlur: number;
    shadowX: number;
    shadowY: number;
    align: string;
    boxWidth: number;
    lineHeight: number;
    maxWidth: number;
    /** Canvas pixels per text pixel. */
    scaleX: number;
    scaleY: number;
    /** Fraction of a canvas pixel the glyphs were drawn at. */
    offsetX: number;
    offsetY: number;
    /** Fraction the text was last placed at. */
    seenX: number;
    seenY: number;
    /** Margin around the text box, in canvas pixels. */
    pad: number;
    width: number;
    height: number;
}

let rasterVersion = 0;
/** Grows when a web font finishes loading: texts drawn with its fallback are drawn again. */
let fontEpoch = 0;
let watchingFonts = false;

function watchFonts(): void {
    if (watchingFonts) return;
    watchingFonts = true;
    if (typeof document === "undefined" || !("fonts" in document)) return;
    document.fonts.addEventListener?.("loadingdone", () => {
        fontEpoch++;
    });
}

function createSurface(): Surface {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(1, 1);
    return document.createElement("canvas");
}

/**
 * Canvas images of `BrioText` objects for the GPU 2D renderer: a text draws as one sprite in the batch of its layer,
 * instead of ending the sprite run to draw on the 2D canvas. A text is rasterized again when it, its style or its
 * size on the canvas changes, not when it moves.
 *
 * @internal
 */
export class TextRasterCache {
    readonly #rasters = new WeakMap<BrioText, TextRaster>();

    /**
     * Describes `text` as a sprite, rasterizing it when needed.
     *
     * @param text Text to draw
     * @param frame Canvas-pixel matrix of the text, whose origin is the top-left corner of its box
     * @param scaleX Horizontal stretch of the box (`renderSize / size`)
     * @param scaleY Vertical stretch of the box
     * @param out Record to fill; its opacity is left to the caller
     * @returns `false` when the text must draw on the 2D canvas: turned, skewed or mirrored (its shadow would turn
     * along), longer than a texture, or drawn by a subclass
     */
    public describe(
        text: BrioText,
        frame: Readonly<Affine2D>,
        scaleX: number,
        scaleY: number,
        out: SpriteDraw,
    ): boolean {
        if (frame.b !== 0 || frame.c !== 0 || !(frame.a > 0 && frame.d > 0)) return false;
        // A subclass may draw anything, at any time
        if (text.drawText !== BrioText.prototype.drawText) return false;
        const sx = frame.a * scaleX;
        const sy = frame.d * scaleY;
        if (!(sx > 0 && sy > 0)) return false;
        let raster = this.#rasters.get(text);
        if (!raster) {
            watchFonts();
            const surface = createSurface();
            const ctx = surface.getContext("2d") as Context2D | null;
            if (!ctx) return false;
            raster = {
                surface,
                ctx,
                version: 0,
                text: "",
                font: "",
                fontEpoch: -1,
                color: "",
                strokeColor: "",
                strokeWidth: 0,
                shadowColor: undefined,
                shadowBlur: 0,
                shadowX: 0,
                shadowY: 0,
                align: "",
                boxWidth: 0,
                lineHeight: 0,
                maxWidth: 0,
                scaleX: 0,
                scaleY: 0,
                offsetX: 0,
                offsetY: 0,
                seenX: 0,
                seenY: 0,
                pad: 0,
                width: 0,
                height: 0,
            };
            this.#rasters.set(text, raster);
        }
        const x = frame.e;
        const y = frame.f;
        const fractionX = x - Math.floor(x);
        const fractionY = y - Math.floor(y);
        // A text at rest is drawn at its exact position; one that moves snaps to whole pixels until it stops
        const resting = fractionX === raster.seenX && fractionY === raster.seenY;
        const shifted = fractionX !== raster.offsetX || fractionY !== raster.offsetY;
        raster.seenX = fractionX;
        raster.seenY = fractionY;
        if (raster.version === 0 || !matches(raster, text, sx, sy) || (resting && shifted)) {
            raster.offsetX = fractionX;
            raster.offsetY = fractionY;
            if (!rasterize(raster, text, sx, sy)) return false;
        }
        out.image = raster.surface;
        out.version = raster.version;
        out.smooth = false;
        out.x = Math.round(x - raster.offsetX) - raster.pad;
        out.y = Math.round(y - raster.offsetY) - raster.pad;
        out.ux = raster.width;
        out.uy = 0;
        out.vx = 0;
        out.vy = raster.height;
        out.sx = 0;
        out.sy = 0;
        out.sw = raster.width;
        out.sh = raster.height;
        return true;
    }
}

/** Whether the pixels of `raster` are still those of `text` at this scale. */
function matches(raster: TextRaster, text: BrioText, scaleX: number, scaleY: number): boolean {
    return (
        raster.text === text.text &&
        raster.color === text.color &&
        raster.scaleX === scaleX &&
        raster.scaleY === scaleY &&
        raster.font === text.fontString &&
        raster.fontEpoch === fontEpoch &&
        raster.strokeWidth === text.strokeWidth &&
        raster.strokeColor === text.strokeColor &&
        raster.shadowColor === text.shadowColor &&
        raster.shadowBlur === text.shadowBlur &&
        raster.shadowX === text.shadowOffset.x &&
        raster.shadowY === text.shadowOffset.y &&
        raster.align === text.align &&
        raster.boxWidth === text.transform.size.x &&
        raster.lineHeight === text.lineHeight &&
        raster.maxWidth === text.maxWidth
    );
}

/** Draws `text` into the surface of `raster`; `false` when it does not fit. */
function rasterize(raster: TextRaster, text: BrioText, scaleX: number, scaleY: number): boolean {
    raster.text = text.text;
    raster.color = text.color;
    raster.scaleX = scaleX;
    raster.scaleY = scaleY;
    raster.font = text.fontString;
    raster.fontEpoch = fontEpoch;
    raster.strokeWidth = text.strokeWidth;
    raster.strokeColor = text.strokeColor;
    raster.shadowColor = text.shadowColor;
    raster.shadowBlur = text.shadowBlur;
    raster.shadowX = text.shadowOffset.x;
    raster.shadowY = text.shadowOffset.y;
    raster.align = text.align;
    raster.boxWidth = text.transform.size.x;
    raster.lineHeight = text.lineHeight;
    raster.maxWidth = text.maxWidth;
    // Glyphs lean and hang out of their box; canvas shadows are in canvas pixels, whatever the transform
    const shadow = text.shadowColor
        ? text.shadowBlur * 2 + Math.max(Math.abs(raster.shadowX), Math.abs(raster.shadowY))
        : 0;
    const overhang = (text.size * 0.4 + text.strokeWidth) * Math.max(scaleX, scaleY);
    const pad = Math.ceil(overhang + shadow) + 1;
    const width = Math.ceil(text.transform.size.x * scaleX) + pad * 2;
    const height = Math.ceil(text.transform.size.y * scaleY) + pad * 2;
    if (width > MAX_TEXT_SURFACE || height > MAX_TEXT_SURFACE) {
        raster.version = 0;
        return false;
    }
    raster.pad = pad;
    raster.width = width;
    raster.height = height;
    const surface = raster.surface;
    const ctx = raster.ctx;
    // Grows only, so a changing score keeps its surface
    if (surface.width < width) surface.width = width;
    if (surface.height < height) surface.height = height;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, surface.width, surface.height);
    ctx.save();
    ctx.translate(pad + raster.offsetX, pad + raster.offsetY);
    ctx.scale(scaleX, scaleY);
    text.drawText(ctx, 0, 0, 1, 1);
    ctx.restore();
    raster.version = ++rasterVersion;
    return true;
}
