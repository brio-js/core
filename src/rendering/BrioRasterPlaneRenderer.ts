import { BrioSprite } from "../assets/BrioSprite";
import { BrioTileMap } from "../assets/BrioTileMap";
import {
    MAX_RASTER_LINES,
    RASTER_LINE_FLOATS,
    type BrioRasterPlane,
} from "../objects/BrioRasterPlane";
import { tileMapSurface } from "./BrioTileMapRenderer";
import { parseCanvasColor } from "./color";
import type { RasterPlaneDraw, SpriteImage } from "./contracts/RenderBackend";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = HTMLCanvasElement | OffscreenCanvas;

/** What the renderer keeps for a plane between frames. */
interface PlaneState {
    /** Record handed to the backend, reused every frame. */
    readonly draw: RasterPlaneDraw;
    /** `plane.version` and size the table was built for. */
    planeVersion: number;
    viewWidth: number;
    viewHeight: number;
    /** Color string the fog channels were parsed from. */
    fogColor: string | undefined;
    /** URL and region the image was taken from, to notice a new `src` or `sourceRect`. */
    src: string;
    regionX: number;
    regionY: number;
    regionW: number;
    regionH: number;
    /** Copy of the region of a sprite that shows part of its image. */
    region: Surface | undefined;
    /** Surface of the 2D canvas path, one row per line. */
    surface: Surface | undefined;
    ctx: Context2D | null;
    /** Pattern of `patternImage` at `patternVersion`. */
    pattern: CanvasPattern | null;
    patternImage: SpriteImage | undefined;
    patternVersion: number;
    patternRepeat: boolean;
}

const states = new WeakMap<BrioRasterPlane, PlaneState>();
/** Context that normalizes CSS colors, created on the first fog color. */
let colorContext: Context2D | null | undefined;

function createSurface(width: number, height: number): Surface {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(width, height);
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

function stateOf(plane: BrioRasterPlane, image: SpriteImage): PlaneState {
    let state = states.get(plane);
    if (!state) {
        state = {
            draw: {
                key: plane,
                image,
                imageVersion: 0,
                planeWidth: 0,
                planeHeight: 0,
                x: 0,
                y: 0,
                width: 0,
                height: 0,
                unitsPerPixel: 1,
                table: new Float32Array(0),
                lines: 0,
                tableVersion: 0,
                repeat: true,
                smooth: true,
                opacity: 1,
                fogR: 0,
                fogG: 0,
                fogB: 0,
            },
            planeVersion: -1,
            viewWidth: 0,
            viewHeight: 0,
            fogColor: undefined,
            src: "",
            regionX: 0,
            regionY: 0,
            regionW: 0,
            regionH: 0,
            region: undefined,
            surface: undefined,
            ctx: null,
            pattern: null,
            patternImage: undefined,
            patternVersion: -1,
            patternRepeat: true,
        };
        states.set(plane, state);
    }
    return state;
}

/**
 * Resolves the image of `plane` into `state.draw` (image, version and size in plane pixels).
 *
 * @returns `undefined` while the image has not loaded
 */
function resolveSource(plane: BrioRasterPlane): PlaneState | undefined {
    const source = plane.source;
    if (source instanceof BrioTileMap) {
        const map = tileMapSurface(source);
        if (!map) return undefined;
        const state = stateOf(plane, map.surface);
        const draw = state.draw;
        draw.image = map.surface;
        draw.imageVersion = map.version;
        draw.planeWidth = source.columns * source.tileWidth;
        draw.planeHeight = source.rows * source.tileHeight;
        return state;
    }
    const image = source instanceof BrioSprite ? source.element : source;
    const isElement = "naturalWidth" in image;
    if (isElement && !(image.complete && image.naturalWidth > 0)) return undefined;
    const width = isElement ? image.naturalWidth : image.width;
    const height = isElement ? image.naturalHeight : image.height;
    if (!(width > 0 && height > 0)) return undefined;
    const state = stateOf(plane, image);
    const draw = state.draw;
    const region = source instanceof BrioSprite ? source.sourceRect : undefined;
    const src = isElement ? image.src : "";
    if (!region) {
        if (state.src !== src || draw.image !== image) {
            state.src = src;
            state.region = undefined;
            draw.image = image;
            draw.imageVersion++;
        }
        if (!isElement) draw.imageVersion = plane.sourceVersion;
        draw.planeWidth = width;
        draw.planeHeight = height;
        return state;
    }
    // A repeating texture cannot repeat a part of an image, so the region gets a canvas of its own
    if (
        !state.region ||
        state.src !== src ||
        state.regionX !== region.x ||
        state.regionY !== region.y ||
        state.regionW !== region.width ||
        state.regionH !== region.height
    ) {
        const w = Math.max(1, Math.round(region.width));
        const h = Math.max(1, Math.round(region.height));
        const surface = createSurface(w, h);
        const ctx = surface.getContext("2d") as Context2D | null;
        if (!ctx) return undefined;
        ctx.drawImage(image, region.x, region.y, region.width, region.height, 0, 0, w, h);
        state.region = surface;
        state.src = src;
        state.regionX = region.x;
        state.regionY = region.y;
        state.regionW = region.width;
        state.regionH = region.height;
        draw.imageVersion++;
    }
    draw.image = state.region;
    draw.planeWidth = region.width;
    draw.planeHeight = region.height;
    return state;
}

function applyFog(state: PlaneState, color: string | undefined): void {
    if (color === undefined || color === state.fogColor) return;
    state.fogColor = color;
    colorContext ??= createSurface(1, 1).getContext("2d") as Context2D | null;
    let normalized = color;
    if (colorContext) {
        colorContext.fillStyle = "#000000";
        colorContext.fillStyle = color;
        const value = colorContext.fillStyle;
        if (typeof value === "string") normalized = value;
    }
    const rgba = parseCanvasColor(normalized) ?? [0, 0, 0, 1];
    state.draw.fogR = rgba[0] / 255;
    state.draw.fogG = rgba[1] / 255;
    state.draw.fogB = rgba[2] / 255;
}

/**
 * Describes `plane` for a viewport: resolves its image, lays out its rectangle and rebuilds its line table when the
 * plane or the viewport changed.
 *
 * @param plane Plane to draw
 * @param x Left edge of the viewport in canvas pixels
 * @param y Top edge of the viewport in canvas pixels
 * @param width Viewport width in canvas pixels
 * @param height Viewport height in canvas pixels
 * @param pixelsPerUnit Canvas pixels per game pixel (`game.scale` times the pixel ratio)
 * @param smooth Filter of the layer, for planes without their own
 * @returns The record to draw (reused on the next call for the same plane), or `undefined` when nothing shows: the
 * plane is hidden, or its image has not loaded
 * @internal
 */
export function rasterPlaneDrawOf(
    plane: BrioRasterPlane,
    x: number,
    y: number,
    width: number,
    height: number,
    pixelsPerUnit: number,
    smooth: boolean,
): RasterPlaneDraw | undefined {
    const viewWidth = width / pixelsPerUnit;
    const viewHeight = height / pixelsPerUnit;
    plane.layout(viewWidth, viewHeight);
    if (!plane.visible || plane.opacity <= 0) return undefined;
    const rect = plane.rect;
    const w = rect.width * width;
    const h = rect.height * height;
    if (!(w >= 1 && h >= 1)) return undefined;
    const state = resolveSource(plane);
    if (!state) return undefined;
    const draw = state.draw;
    const lines = Math.min(MAX_RASTER_LINES, plane.lines > 0 ? plane.lines : Math.round(h));
    if (
        plane.onLine ||
        state.planeVersion !== plane.version ||
        state.viewWidth !== viewWidth ||
        state.viewHeight !== viewHeight ||
        draw.lines !== lines
    ) {
        state.planeVersion = plane.version;
        state.viewWidth = viewWidth;
        state.viewHeight = viewHeight;
        if (draw.table.length < lines * RASTER_LINE_FLOATS) {
            draw.table = new Float32Array(lines * RASTER_LINE_FLOATS);
        }
        draw.lines = lines;
        plane.buildTable(draw.table, lines);
        draw.tableVersion++;
        applyFog(state, plane.fog?.color);
    }
    draw.x = x + rect.x * width;
    draw.y = y + rect.y * height;
    draw.width = w;
    draw.height = h;
    draw.unitsPerPixel = 1 / pixelsPerUnit;
    draw.repeat = plane.repeat;
    draw.smooth = plane.filter === undefined ? smooth : plane.filter === "smooth";
    draw.opacity = plane.opacity;
    return draw;
}

/**
 * Draws a raster plane on a 2D canvas: one pattern-filled row per line on a surface of its own, then the fog, then
 * the surface into the rectangle.
 *
 * @param ctx Destination context; its transform must be the identity on canvas pixels
 * @param plane Plane the record belongs to
 * @param draw Record of `rasterPlaneDrawOf()`
 * @internal
 */
export function drawRasterPlane2D(
    ctx: Context2D,
    plane: BrioRasterPlane,
    draw: Readonly<RasterPlaneDraw>,
): void {
    const state = states.get(plane);
    if (!state) return;
    const lines = draw.lines;
    const width = Math.max(1, Math.round(draw.width));
    if (!state.surface) {
        state.surface = createSurface(width, lines);
        state.ctx = state.surface.getContext("2d") as Context2D | null;
    }
    const surface = state.surface;
    const target = state.ctx;
    if (!target) return;
    if (surface.width !== width || surface.height !== lines) {
        surface.width = width;
        surface.height = lines;
    }
    target.setTransform(1, 0, 0, 1, 0, 0);
    target.globalAlpha = 1;
    target.globalCompositeOperation = "source-over";
    target.clearRect(0, 0, width, lines);
    if (
        state.patternImage !== draw.image ||
        state.patternVersion !== draw.imageVersion ||
        state.patternRepeat !== draw.repeat
    ) {
        state.pattern = target.createPattern(draw.image, draw.repeat ? "repeat" : "no-repeat");
        state.patternImage = draw.image;
        state.patternVersion = draw.imageVersion;
        state.patternRepeat = draw.repeat;
    }
    const pattern = state.pattern;
    if (!pattern) return;

    target.imageSmoothingEnabled = draw.smooth;
    target.fillStyle = pattern;
    const table = draw.table;
    const image = draw.image;
    const imageW = "naturalWidth" in image ? image.naturalWidth : image.width;
    const imageH = "naturalHeight" in image ? image.naturalHeight : image.height;
    const texX = imageW / draw.planeWidth;
    const texY = imageH / draw.planeHeight;
    const units = draw.unitsPerPixel * (draw.width / width);
    let fogged = false;
    for (let i = 0; i < lines; i++) {
        const o = i * RASTER_LINE_FLOATS;
        const opacity = table[o + 4];
        if (!(opacity > 0)) continue;
        if (table[o + 5] > 0) fogged = true;
        let u = table[o] * texX;
        let v = table[o + 1] * texY;
        if (draw.repeat) {
            // Keeps the matrix small: far positions would lose the fraction of a texel
            u -= Math.floor(u / imageW) * imageW;
            v -= Math.floor(v / imageH) * imageH;
        }
        const du = table[o + 2] * units * texX;
        const dv = table[o + 3] * units * texY;
        const length = du * du + dv * dv;
        if (!(length > 1e-12)) continue;
        // The path stays in pixels while the pattern turns: (u, v) lands on the left edge of the row and grows by
        // (du, dv) per pixel. The other axis only has to keep the matrix regular, as the row is one pixel tall.
        target.setTransform(1, 0, 0, 1, 0, 0);
        target.beginPath();
        target.rect(0, i, width, 1);
        target.globalAlpha = Math.min(1, opacity);
        const a = du / length;
        const c = dv / length;
        target.setTransform(a, -c, c, a, -(a * u + c * v), i + 0.5 + c * u - a * v);
        target.fill();
    }
    target.setTransform(1, 0, 0, 1, 0, 0);
    if (fogged) {
        target.globalCompositeOperation = "source-atop";
        target.fillStyle = plane.fog?.color ?? "#000000";
        for (let i = 0; i < lines; i++) {
            const fog = table[i * RASTER_LINE_FLOATS + 5];
            if (!(fog > 0)) continue;
            target.globalAlpha = Math.min(1, fog);
            target.fillRect(0, i, width, 1);
        }
        target.globalCompositeOperation = "source-over";
    }
    target.globalAlpha = 1;

    const alpha = ctx.globalAlpha;
    const smoothing = ctx.imageSmoothingEnabled;
    ctx.globalAlpha = alpha * draw.opacity;
    // Fewer lines than pixels stay thick lines
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(surface, draw.x, draw.y, draw.width, draw.height);
    ctx.imageSmoothingEnabled = smoothing;
    ctx.globalAlpha = alpha;
}
