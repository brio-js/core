import type { LayerView } from "../cameras/layerView";
import type { Vec2 } from "../math/vec2";
import { parseCanvasColor } from "../rendering/color";
import type { SpriteDraw } from "../rendering/contracts/RenderBackend";
import { Affine2D } from "../rendering/gpu/Affine2D";
import { NO_TINT } from "../rendering/tintedImages";
import { BrioObject2D } from "./BrioObject2D";
import { applyParentFrame } from "./objectFrame";
import type { SelfDrawn2D } from "./SelfDrawn2D";

type DrawContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = HTMLCanvasElement | OffscreenCanvas;

/** What a `BrioShape2D` draws. Positions are in pixels from the top left corner of the object. */
export type BrioShapeGeometry =
    /** A rectangle, with round corners when it has a `radius`. */
    | {
          readonly type: "rectangle";
          readonly width: number;
          readonly height: number;
          readonly radius?: number;
      }
    /** An ellipse that touches the four sides of its box; a circle when the box is a square. */
    | { readonly type: "ellipse"; readonly width: number; readonly height: number }
    /** A straight line. */
    | { readonly type: "line"; readonly from: Vec2; readonly to: Vec2 }
    /** Straight sides between points, closed unless `closed` is `false`. */
    | { readonly type: "polygon"; readonly points: readonly Vec2[]; readonly closed?: boolean };

/** How a `BrioShape2D` looks. */
export interface BrioShapeStyle {
    /** Color inside, `"#rrggbb"`, `"#rgb"`, `"rgb()"` or `"rgba()"`. Nothing inside when omitted. */
    readonly fill?: string;
    /** Color of the outline, or of the line. No outline when omitted. */
    readonly stroke?: string;
    /**
     * Width of the outline, centered on the edge.
     *
     * @default 1
     */
    readonly strokeWidth?: number;
    /** Render order in its layer (`1` when omitted). */
    readonly depth?: number;
}

/** Largest side of the picture kept of a shape, in pixels; larger shapes draw on the 2D canvas. */
const MAX_SURFACE = 2048;
/** Steps between two sizes of that picture, so a zoom does not draw it again in every frame. */
const SCALE_STEP = 2 ** 0.25;

/** A color without its opacity, as `0xRRGGBB`, and its opacity. */
interface Ink {
    readonly rgb: number;
    readonly alpha: number;
    readonly css: string;
}

interface ShapeRaster {
    readonly surface: Surface;
    readonly ctx: DrawContext;
    version: number;
    scale: number;
    /** `#revision` of the shape it shows. */
    revision: number;
    /** Where the picture starts, in its own pixels from the origin of the shape. */
    left: number;
    top: number;
    width: number;
    height: number;
}

interface ShapeState {
    geometry: BrioShapeGeometry;
    fill: string;
    stroke: string;
    strokeWidth: number;
}

let rasterVersion = 0;
/** One white pixel, stretched and tinted into rectangles and lines: they share batches with sprites. */
let whitePixel: Surface | undefined;
const frame = new Affine2D();
/**
 * The parallelogram being queued, in the pixels of its shape: a corner, then two sides. Numbers passed as arguments
 * would each be an object in every frame.
 */
const quad = new Float64Array(6);

function setBox(x: number, y: number, width: number, height: number): void {
    quad[0] = x;
    quad[1] = y;
    quad[2] = width;
    quad[3] = quad[4] = 0;
    quad[5] = height;
}

function createSurface(): Surface {
    if (typeof OffscreenCanvas !== "undefined") return new OffscreenCanvas(1, 1);
    return document.createElement("canvas");
}

function contextOf(surface: Surface): DrawContext | null {
    return surface.getContext("2d") as DrawContext | null;
}

function whiteImage(): Surface | undefined {
    if (whitePixel) return whitePixel;
    const surface = createSurface();
    surface.width = surface.height = 1;
    const ctx = contextOf(surface);
    if (!ctx) return undefined;
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, 1, 1);
    whitePixel = surface;
    return surface;
}

/** Reads `color` multiplied by `tint`; `undefined` for no color. */
function inkOf(color: string, tint: number): Ink | undefined {
    if (color === "") return undefined;
    const channels = parseCanvasColor(color);
    if (!channels) {
        throw new TypeError(
            `'${color}' is not a color. Use "#rrggbb", "#rgb", "rgb(r, g, b)" or "rgba(r, g, b, a)".`,
        );
    }
    const r = Math.round((channels[0] * ((tint >> 16) & 255)) / 255);
    const g = Math.round((channels[1] * ((tint >> 8) & 255)) / 255);
    const b = Math.round((channels[2] * (tint & 255)) / 255);
    const alpha = channels[3];
    if (alpha <= 0) return undefined;
    return { rgb: (r << 16) | (g << 8) | b, alpha, css: `rgba(${r}, ${g}, ${b}, ${alpha})` };
}

/**
 * A rectangle, ellipse, line or polygon drawn in code: health bars, zones, laser beams, debug marks. `fill`, `stroke`,
 * `strokeWidth` and `geometry` can change at any time.
 *
 * Rectangles without round corners and lines draw in the batches of the sprites. The other shapes keep a picture of
 * themselves, drawn again when they change or grow on screen.
 *
 * @example
 * ```ts
 * const bar = BrioShape2D.rectangle("obj_health", 100, 8, { fill: "#2a9d8f", stroke: "#000000" });
 * game.addObject(bar);
 * bar.geometry = { type: "rectangle", width: player.health, height: 8 };
 *
 * const zone = BrioShape2D.circle("obj_zone", 40, { fill: "rgba(230, 57, 70, 0.3)" });
 * ```
 */
export class BrioShape2D extends BrioObject2D implements SelfDrawn2D {
    /** @internal */
    public readonly isLive: boolean = false;
    #geometry: BrioShapeGeometry;
    #fill: string;
    #stroke: string;
    #strokeWidth: number = 1;
    /** Grows when what the shape looks like changes. */
    #revision: number = 0;
    #inkTint: number = -1;
    #fillInk: Ink | undefined;
    #strokeInk: Ink | undefined;
    /** Box of the shape with its outline, in its own pixels: left, top, right, bottom. */
    readonly #bounds = new Float64Array(4);
    #raster: ShapeRaster | undefined;

    /**
     * Creates a shape.
     *
     * @param name Unique identifier of the object
     * @param geometry What it draws
     * @param style How it looks
     * @throws {TypeError} When a color cannot be read
     */
    constructor(name: string, geometry: BrioShapeGeometry, style: BrioShapeStyle = {}) {
        super(name, "", style.depth ?? 1);
        this.#geometry = geometry;
        this.#fill = style.fill ?? "";
        this.#stroke = style.stroke ?? "";
        this.#strokeWidth = Math.max(0, style.strokeWidth ?? 1);
        this.#measure();
        this.#mixInks();
    }

    /**
     * Creates a rectangle.
     *
     * @param name Unique identifier of the object
     * @param width Width in pixels
     * @param height Height in pixels
     * @param style How it looks, and the `radius` of its corners
     */
    public static rectangle(
        name: string,
        width: number,
        height: number,
        style: BrioShapeStyle & { readonly radius?: number } = {},
    ): BrioShape2D {
        const { radius } = style;
        return new BrioShape2D(
            name,
            { type: "rectangle", width, height, ...(radius !== undefined ? { radius } : {}) },
            style,
        );
    }

    /**
     * Creates a circle. Its position is the top left corner of the square around it, as for every object.
     *
     * @param name Unique identifier of the object
     * @param radius Radius in pixels
     * @param style How it looks
     */
    public static circle(name: string, radius: number, style: BrioShapeStyle = {}): BrioShape2D {
        return new BrioShape2D(
            name,
            { type: "ellipse", width: radius * 2, height: radius * 2 },
            style,
        );
    }

    /**
     * Creates a line.
     *
     * @param name Unique identifier of the object
     * @param from One end, from the position of the object
     * @param to The other end
     * @param style Its `stroke` and `strokeWidth`
     */
    public static line(
        name: string,
        from: Vec2,
        to: Vec2,
        style: BrioShapeStyle = {},
    ): BrioShape2D {
        return new BrioShape2D(name, { type: "line", from, to }, style);
    }

    /**
     * Creates a polygon.
     *
     * @param name Unique identifier of the object
     * @param points Corners, from the position of the object
     * @param style How it looks
     */
    public static polygon(
        name: string,
        points: readonly Vec2[],
        style: BrioShapeStyle = {},
    ): BrioShape2D {
        return new BrioShape2D(name, { type: "polygon", points }, style);
    }

    /** What the shape draws. Replace it to change the shape: it also sets `transform.size`. */
    public get geometry(): BrioShapeGeometry {
        return this.#geometry;
    }
    public set geometry(value: BrioShapeGeometry) {
        this.#geometry = value;
        this.#measure();
        this.#reshaped();
    }

    /** Color inside, or `""` for none. */
    public get fill(): string {
        return this.#fill;
    }
    public set fill(color: string) {
        if (color === this.#fill) return;
        inkOf(color, NO_TINT);
        this.#fill = color;
        this.#recolored();
    }

    /** Color of the outline, or `""` for none. */
    public get stroke(): string {
        return this.#stroke;
    }
    public set stroke(color: string) {
        if (color === this.#stroke) return;
        inkOf(color, NO_TINT);
        this.#stroke = color;
        this.#recolored();
    }

    /** Width of the outline, centered on the edge. */
    public get strokeWidth(): number {
        return this.#strokeWidth;
    }
    public set strokeWidth(value: number) {
        if (value === this.#strokeWidth) return;
        this.#strokeWidth = Math.max(0, value);
        this.#measure();
        this.#reshaped();
    }

    /** @internal */
    public override get selfDrawn(): SelfDrawn2D {
        return this;
    }

    /** @internal */
    public advance(): void {}

    /** @internal */
    public isVisibleIn(view: Readonly<LayerView>): boolean {
        const transform = this.transform;
        if (!transform.visibility || transform.opacity <= 0) return false;
        frame.set(1, 0, 0, 1, 0, 0);
        applyParentFrame(frame, transform);
        const { a, b, c, d, e, f } = frame;
        const box = this.#bounds;
        const x = (box[0] + box[2]) / 2;
        const y = (box[1] + box[3]) / 2;
        const halfWidth = (box[2] - box[0]) / 2;
        const halfHeight = (box[3] - box[1]) / 2;
        // Box in the world around the box of the shape, turned as it may be
        const cx = a * x + c * y + e;
        const cy = b * x + d * y + f;
        const reachX = Math.abs(a) * halfWidth + Math.abs(c) * halfHeight;
        const reachY = Math.abs(b) * halfWidth + Math.abs(d) * halfHeight;
        return (
            cx + reachX >= view.left &&
            cx - reachX <= view.right &&
            cy + reachY >= view.top &&
            cy - reachY <= view.bottom
        );
    }

    /** @internal */
    public queue(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        matrix: Affine2D,
        draw: SpriteDraw,
    ): number {
        this.#mixInks();
        const fill = this.#fillInk;
        const stroke = this.#strokeWidth > 0 ? this.#strokeInk : undefined;
        const shape = this.#geometry;
        const box = this.#bounds;
        if ((!fill && !stroke) || !(box[2] > box[0] || box[3] > box[1])) return 0;
        applyParentFrame(matrix, this.transform);
        draw.material = undefined;
        draw.additive = this.blendMode === "additive";
        const opacity = Math.min(1, this.transform.opacity);
        const smooth = draw.smooth;
        let queued: number;
        // A see-through outline over a fill shows the fill under half of it, as on the 2D canvas: four sides that do not
        // overlap give the same picture
        if (shape.type === "line") {
            queued = stroke
                ? this.#queueLine(queue, matrix, draw, shape.from, shape.to, opacity)
                : 0;
        } else if (shape.type === "rectangle" && !(shape.radius && shape.radius > 0)) {
            queued = this.#queueRectangle(queue, matrix, draw, opacity);
        } else queued = this.#queueRaster(queue, matrix, draw, opacity);
        // The record is shared with the sprites
        draw.additive = false;
        draw.tint = NO_TINT;
        draw.smooth = smooth;
        return queued;
    }

    /** @internal */
    public drawOn(ctx: DrawContext): void {
        this.#mixInks();
        ctx.save();
        applyParentFrame(ctx, this.transform);
        ctx.globalAlpha = Math.min(1, this.transform.opacity);
        if (this.blendMode === "additive") ctx.globalCompositeOperation = "lighter";
        this.#paint(ctx);
        ctx.restore();
    }

    /** @internal */
    protected override createCopy(name: string): BrioObject2D {
        return new BrioShape2D(name, this.#geometry, {
            fill: this.#fill,
            stroke: this.#stroke,
            strokeWidth: this.#strokeWidth,
            depth: this.transform.depth,
        });
    }

    /** @internal */
    protected override captureExtraState(): unknown {
        const state: ShapeState = {
            geometry: this.#geometry,
            fill: this.#fill,
            stroke: this.#stroke,
            strokeWidth: this.#strokeWidth,
        };
        return state;
    }

    /** @internal */
    protected override restoreExtraState(extra: unknown): void {
        const state = extra as ShapeState | undefined;
        if (!state) return;
        this.fill = state.fill;
        this.stroke = state.stroke;
        this.strokeWidth = state.strokeWidth;
        if (this.#geometry !== state.geometry) this.geometry = state.geometry;
    }

    /** The shape changed, and its colors did not: a bar that grows in every frame does not read them again. */
    #reshaped(): void {
        this.#revision++;
        this.transform.markDirty();
    }

    /** A color changed. */
    #recolored(): void {
        this.#inkTint = -1;
        this.#reshaped();
    }

    /** Colors multiplied by the tint of the object, read again when one of them changed. */
    #mixInks(): void {
        const tint = this.tintValue;
        if (tint === this.#inkTint) return;
        this.#inkTint = tint;
        this.#fillInk = inkOf(this.#fill, tint);
        this.#strokeInk = inkOf(this.#stroke, tint);
        this.#revision++;
    }

    #measure(): void {
        const shape = this.#geometry;
        let left = 0;
        let top = 0;
        let right = 0;
        let bottom = 0;
        if (shape.type === "rectangle" || shape.type === "ellipse") {
            right = Math.max(0, shape.width);
            bottom = Math.max(0, shape.height);
        } else {
            const points = shape.type === "line" ? [shape.from, shape.to] : shape.points;
            for (const [i, point] of points.entries()) {
                left = i === 0 ? point.x : Math.min(left, point.x);
                top = i === 0 ? point.y : Math.min(top, point.y);
                right = i === 0 ? point.x : Math.max(right, point.x);
                bottom = i === 0 ? point.y : Math.max(bottom, point.y);
            }
        }
        const size = this.transform.size;
        size.x = Math.max(0, right);
        size.y = Math.max(0, bottom);
        const margin = this.#strokeWidth / 2;
        this.#bounds[0] = left - margin;
        this.#bounds[1] = top - margin;
        this.#bounds[2] = right + margin;
        this.#bounds[3] = bottom + margin;
    }

    /** Draws the shape on `ctx`, which holds its frame. */
    #paint(ctx: DrawContext): void {
        const shape = this.#geometry;
        const fill = shape.type === "line" ? undefined : this.#fillInk;
        const stroke = this.#strokeWidth > 0 ? this.#strokeInk : undefined;
        if (!fill && !stroke) return;
        ctx.beginPath();
        if (shape.type === "rectangle") {
            const { width, height } = shape;
            const radius = Math.min(shape.radius ?? 0, width / 2, height / 2);
            if (radius > 0) {
                ctx.moveTo(radius, 0);
                ctx.arcTo(width, 0, width, height, radius);
                ctx.arcTo(width, height, 0, height, radius);
                ctx.arcTo(0, height, 0, 0, radius);
                ctx.arcTo(0, 0, width, 0, radius);
                ctx.closePath();
            } else ctx.rect(0, 0, width, height);
        } else if (shape.type === "ellipse") {
            const { width, height } = shape;
            ctx.ellipse(width / 2, height / 2, width / 2, height / 2, 0, 0, Math.PI * 2);
        } else {
            const points = shape.type === "line" ? [shape.from, shape.to] : shape.points;
            for (const [i, point] of points.entries()) {
                if (i === 0) ctx.moveTo(point.x, point.y);
                else ctx.lineTo(point.x, point.y);
            }
            if (shape.type === "polygon" && shape.closed !== false) ctx.closePath();
        }
        if (fill) {
            ctx.fillStyle = fill.css;
            ctx.fill();
        }
        if (stroke) {
            ctx.strokeStyle = stroke.css;
            ctx.lineWidth = this.#strokeWidth;
            // A miter would leave the box of the shape at sharp corners
            ctx.lineJoin = shape.type === "polygon" ? "round" : "miter";
            ctx.stroke();
        }
    }

    /** Queues the parallelogram in `quad` in one color. */
    #queueBox(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        m: Readonly<Affine2D>,
        draw: SpriteDraw,
        ink: Ink,
        opacity: number,
    ): number {
        const image = whiteImage();
        if (!image) return -1;
        const x = quad[0];
        const y = quad[1];
        const ux = quad[2];
        const uy = quad[3];
        const vx = quad[4];
        const vy = quad[5];
        if ((ux === 0 && uy === 0) || (vx === 0 && vy === 0)) return 0;
        draw.image = image;
        draw.version = 0;
        draw.smooth = false;
        draw.sx = draw.sy = 0;
        draw.sw = draw.sh = 1;
        draw.tint = ink.rgb;
        draw.opacity = opacity * ink.alpha;
        draw.x = m.a * x + m.c * y + m.e;
        draw.y = m.b * x + m.d * y + m.f;
        draw.ux = m.a * ux + m.c * uy;
        draw.uy = m.b * ux + m.d * uy;
        draw.vx = m.a * vx + m.c * vy;
        draw.vy = m.b * vx + m.d * vy;
        return queue(draw) ? 1 : -1;
    }

    #queueLine(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        m: Readonly<Affine2D>,
        draw: SpriteDraw,
        from: Vec2,
        to: Vec2,
        opacity: number,
    ): number {
        const ink = this.#strokeInk;
        const dx = to.x - from.x;
        const dy = to.y - from.y;
        const length = Math.sqrt(dx * dx + dy * dy);
        if (!ink || length === 0) return 0;
        const nx = (-dy / length) * this.#strokeWidth;
        const ny = (dx / length) * this.#strokeWidth;
        quad[0] = from.x - nx / 2;
        quad[1] = from.y - ny / 2;
        quad[2] = dx;
        quad[3] = dy;
        quad[4] = nx;
        quad[5] = ny;
        return this.#queueBox(queue, m, draw, ink, opacity);
    }

    #queueRectangle(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        m: Readonly<Affine2D>,
        draw: SpriteDraw,
        opacity: number,
    ): number {
        const size = this.transform.size;
        const width = size.x;
        const height = size.y;
        let queued = 0;
        const fill = this.#fillInk;
        if (fill) {
            setBox(0, 0, width, height);
            const drawn = this.#queueBox(queue, m, draw, fill, opacity);
            if (drawn < 0) return -1;
            queued += drawn;
        }
        const stroke = this.#strokeInk;
        const w = this.#strokeWidth;
        if (!stroke || w === 0) return queued;
        const h = w / 2;
        const across = width + w;
        // An outline wider than the rectangle covers it whole
        if (w >= width || w >= height) {
            setBox(-h, -h, across, height + w);
            return queued + Math.max(0, this.#queueBox(queue, m, draw, stroke, opacity));
        }
        const inside = height - w;
        setBox(-h, -h, across, w);
        queued += Math.max(0, this.#queueBox(queue, m, draw, stroke, opacity));
        setBox(-h, height - h, across, w);
        this.#queueBox(queue, m, draw, stroke, opacity);
        setBox(-h, h, w, inside);
        this.#queueBox(queue, m, draw, stroke, opacity);
        setBox(width - h, h, w, inside);
        this.#queueBox(queue, m, draw, stroke, opacity);
        return queued + 3;
    }

    /** Queues the picture of the shape, drawn again when it does not fit any more. */
    #queueRaster(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        m: Readonly<Affine2D>,
        draw: SpriteDraw,
        opacity: number,
    ): number {
        const size = Math.sqrt(Math.max(m.a * m.a + m.b * m.b, m.c * m.c + m.d * m.d));
        if (!(size > 0)) return 0;
        const raster = this.#raster;
        // Up to a step larger than needed: never enlarged, and drawn again only when the size changes by a step
        const fits =
            raster !== undefined &&
            raster.revision === this.#revision &&
            raster.scale >= size &&
            raster.scale < size * SCALE_STEP * SCALE_STEP;
        const kept = fits ? raster : this.#rasterize(size);
        if (!kept) return -1;
        const scale = kept.scale;
        const x = kept.left / scale;
        const y = kept.top / scale;
        const width = kept.width / scale;
        const height = kept.height / scale;
        draw.image = kept.surface;
        draw.version = kept.version;
        draw.smooth = true;
        draw.sx = draw.sy = 0;
        draw.sw = kept.width;
        draw.sh = kept.height;
        draw.tint = NO_TINT;
        draw.opacity = opacity;
        draw.x = m.a * x + m.c * y + m.e;
        draw.y = m.b * x + m.d * y + m.f;
        draw.ux = m.a * width;
        draw.uy = m.b * width;
        draw.vx = m.c * height;
        draw.vy = m.d * height;
        return queue(draw) ? 1 : -1;
    }

    #rasterize(size: number): ShapeRaster | undefined {
        const box = this.#bounds;
        // A size that is a whole number stays exact
        const scale = Number.isInteger(size)
            ? size
            : SCALE_STEP ** Math.ceil(Math.log(size) / Math.log(SCALE_STEP) - 1e-9);
        // One empty pixel around, so the edge of the picture is never the edge of the shape. It starts at a whole
        // pixel from the origin: at a whole position on the canvas, nothing is filtered
        const left = Math.floor(box[0] * scale) - 1;
        const top = Math.floor(box[1] * scale) - 1;
        const width = Math.ceil(box[2] * scale) + 1 - left;
        const height = Math.ceil(box[3] * scale) + 1 - top;
        if (width > MAX_SURFACE || height > MAX_SURFACE) return undefined;
        let raster = this.#raster;
        if (!raster) {
            const surface = createSurface();
            const ctx = contextOf(surface);
            if (!ctx) return undefined;
            raster = { surface, ctx, version: 0, scale, revision: 0, left, top, width, height };
            this.#raster = raster;
        }
        const { surface, ctx } = raster;
        if (surface.width < width) surface.width = width;
        if (surface.height < height) surface.height = height;
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.clearRect(0, 0, surface.width, surface.height);
        ctx.setTransform(scale, 0, 0, scale, -left, -top);
        this.#paint(ctx);
        raster.scale = scale;
        raster.revision = this.#revision;
        raster.left = left;
        raster.top = top;
        raster.width = width;
        raster.height = height;
        raster.version = ++rasterVersion;
        return raster;
    }
}
