import type { BrioSprite } from "../assets/BrioSprite";
import type { BrioTileMap } from "../assets/BrioTileMap";
import { ViewportRect } from "../core/BrioViewport";
import { BrioVec2, Vec2 } from "../math/vec2";
import type { SpriteImage } from "../rendering/contracts/RenderBackend";
import type { CSSColor } from "../tools/base_types";
import type { BrioObject2D } from "./BrioObject2D";

/** Floats per line of the table built by `BrioRasterPlane.buildTable()`: u, v, du, dv, opacity, fog, 0, 0. */
export const RASTER_LINE_FLOATS = 8;
/** Upper bound of `lines`, the height of the largest texture every WebGL2 context supports. */
export const MAX_RASTER_LINES = 2048;

/** What a raster plane shows: a sprite, a tile map, or any image or canvas. */
export type RasterPlaneSource = BrioSprite | BrioTileMap | SpriteImage;

/**
 * How a raster plane maps its source to the screen:
 * - `"affine"`: seen from straight above, turned by `angle` and scaled by `scale` around `origin`;
 * - `"perspective"`: a floor seen from `height` above it, receding to the horizon.
 */
export type RasterPlaneProjection = "affine" | "perspective";

/** Color a perspective plane fades to with the distance from its camera. */
export interface RasterPlaneFog {
    /** Any CSS color. */
    color: CSSColor;
    /** Distance, in plane pixels, where the fade starts. */
    start: number;
    /** Distance, in plane pixels, where the plane reaches the fog color. */
    end: number;
}

/**
 * One line of a raster plane, handed to `BrioRasterPlane.onLine`. The line shows the plane from `(u, v)` at its left
 * edge, moving by `(du, dv)` per screen pixel.
 */
export interface RasterPlaneLine {
    /** Vertical center of the line, in game pixels from the top of the plane rectangle (read only). */
    y: number;
    /** Plane X at the left edge of the line. */
    u: number;
    /** Plane Y at the left edge of the line. */
    v: number;
    /** Plane X step per game pixel to the right. */
    du: number;
    /** Plane Y step per game pixel to the right. */
    dv: number;
    /** Opacity of the line in `[0, 1]`; `0` above the horizon. */
    opacity: number;
    /** Share of the fog color in `[0, 1]`. */
    fog: number;
}

/** A plane position on the screen, written by `BrioRasterPlane.project()`. */
export interface RasterPlanePoint {
    /** X in game pixels from the left of the viewport. */
    x: number;
    /** Y in game pixels from the top of the viewport. */
    y: number;
    /** Screen pixels per plane pixel at that position: the scale of a sprite standing there. */
    scale: number;
    /** Distance from the camera along its heading, in plane pixels (`0` for an affine plane). */
    distance: number;
}

/** Options of a `BrioRasterPlane`; every one is also a property. */
export interface BrioRasterPlaneOptions {
    /** Rectangle the plane fills, as fractions of the viewport (defaults to all of it). */
    rect?: ViewportRect;
    /** `"affine"` (default) or `"perspective"`. */
    projection?: RasterPlaneProjection;
    /** Plane point under `origin` (affine), or under the camera (perspective). */
    position?: Vec2;
    /** Clockwise turn of the camera in radians; at `0` the top of the source is up, or ahead. */
    angle?: number;
    /** Affine: screen pixels per plane pixel on each axis (defaults to `1`). */
    scale?: Vec2;
    /** Affine: point of the rectangle where `position` lands, as fractions (defaults to the center). */
    origin?: Vec2;
    /** Perspective: height of the camera over the plane in plane pixels (defaults to `64`). */
    height?: number;
    /** Perspective: horizontal field of view in degrees (defaults to `70`). */
    fov?: number;
    /** Perspective: Y of the horizon as a fraction of the rectangle (defaults to `0`, its top edge). */
    horizon?: number;
    /** Perspective: distance fade. */
    fog?: RasterPlaneFog;
    /** Whether the source repeats in every direction (default) or ends at its edges. */
    repeat?: boolean;
    /** Image filter (defaults to the filter of the layer, then `game.rendering.mode`). */
    filter?: "smooth" | "pixelated";
    /** Opacity in `[0, 1]`. */
    opacity?: number;
    /** Whether the plane is drawn (defaults to `true`). */
    visible?: boolean;
    /** Number of lines of the plane (defaults to one per canvas pixel row). */
    lines?: number;
    /** Changes each line after the projection placed it. */
    onLine?: (line: RasterPlaneLine, index: number) => void;
}

/** Shortest distance a perspective plane projects, in plane pixels. */
const NEAR = 1e-3;

/** Position reused by `place()`. */
const PLACED: RasterPlanePoint = { x: 0, y: 0, scale: 1, distance: 0 };

/**
 * An image or tile map drawn line by line, where every screen line has its own position, direction and step on the
 * source. One textured rectangle then draws rotating and zooming maps, floors that recede to a horizon, and
 * per-line waves and curves, the way background layers of 16-bit consoles did. Add it to a layer with
 * `layer.addPlane(plane)`.
 *
 * The plane has its own camera (`position`, `angle`, and `scale` or `height`, `fov` and `horizon`) and its own
 * rectangle of the viewport: the 2D camera and the scroll and scale of the layer do not move it. `project()` and
 * `place()` give the screen position and scale of anything that stands on it; draw those sprites on a layer that does
 * not scroll (`scrollFactor: { x: 0, y: 0 }`).
 *
 * @example
 * ```ts
 * const sea = new BrioRasterPlane("sea", seaTiles, {
 *     projection: "perspective",
 *     rect: { x: 0, y: 0.45, width: 1, height: 0.55 },
 *     height: 48,
 *     fog: { color: "#9ad1e8", start: 400, end: 1600 },
 * });
 * waterLayer.addPlane(sea);
 *
 * game.update((updater, dt) => {
 *     sea.angle += steering * dt;
 *     sea.moveForward(speed * dt);
 *     sea.place(buoy, { x: 900, y: 320 });
 * });
 * ```
 */
export class BrioRasterPlane {
    readonly #name: string;
    #source: RasterPlaneSource;
    #sourceVersion: number = 0;
    #rect: ViewportRect;
    #projection: RasterPlaneProjection;
    readonly #position: BrioVec2;
    readonly #scale: BrioVec2;
    readonly #origin: BrioVec2;
    #angle: number = 0;
    #height: number = 64;
    #fov: number = 70;
    #horizon: number = 0;
    #fog: RasterPlaneFog | undefined;
    #repeat: boolean;
    #filter: "smooth" | "pixelated" | undefined;
    #opacity: number = 1;
    #visible: boolean;
    #lines: number = 0;
    #onLine: ((line: RasterPlaneLine, index: number) => void) | undefined;
    #version: number = 0;
    /** Rectangle in game pixels of the last `layout()`. */
    #left: number = 0;
    #top: number = 0;
    #width: number = 0;
    #rectHeight: number = 0;
    readonly #line: RasterPlaneLine = { y: 0, u: 0, v: 0, du: 0, dv: 0, opacity: 1, fog: 0 };

    /**
     * Creates a raster plane.
     *
     * @param name Name of the plane, for messages and debugging
     * @param source Sprite, tile map, image or canvas to show
     * @param options Camera, rectangle and effects
     */
    constructor(name: string, source: RasterPlaneSource, options: BrioRasterPlaneOptions = {}) {
        const changed = (): void => this.markDirty();
        this.#name = name;
        this.#source = source;
        this.#rect = options.rect ?? { x: 0, y: 0, width: 1, height: 1 };
        this.#projection = options.projection ?? "affine";
        this.#position = new BrioVec2(options.position?.x ?? 0, options.position?.y ?? 0, changed);
        this.#scale = new BrioVec2(options.scale?.x ?? 1, options.scale?.y ?? 1, changed);
        this.#origin = new BrioVec2(options.origin?.x ?? 0.5, options.origin?.y ?? 0.5, changed);
        this.#angle = options.angle ?? 0;
        this.#height = options.height ?? 64;
        this.#fov = options.fov ?? 70;
        this.#horizon = options.horizon ?? 0;
        this.#fog = options.fog;
        this.#repeat = options.repeat ?? true;
        this.#filter = options.filter;
        this.#opacity = options.opacity ?? 1;
        this.#visible = options.visible ?? true;
        this.#lines = options.lines ?? 0;
        this.#onLine = options.onLine;
    }

    /** Name of the plane. */
    public get name(): string {
        return this.#name;
    }

    /** Sprite, tile map, image or canvas the plane shows. */
    public get source(): RasterPlaneSource {
        return this.#source;
    }
    public set source(value: RasterPlaneSource) {
        this.#source = value;
        this.markSourceDirty();
    }

    /** Rectangle the plane fills, as fractions of the viewport. */
    public get rect(): Readonly<ViewportRect> {
        return this.#rect;
    }
    public set rect(value: ViewportRect) {
        this.#rect = value;
        this.markDirty();
    }

    /** Whether the plane is seen from above (`"affine"`) or recedes to the horizon (`"perspective"`). */
    public get projection(): RasterPlaneProjection {
        return this.#projection;
    }
    public set projection(value: RasterPlaneProjection) {
        this.#projection = value;
        this.markDirty();
    }

    /** Plane point under `origin` (affine), or under the camera (perspective). */
    public get position(): Vec2 {
        return this.#position;
    }
    public set position(value: Vec2) {
        this.#position.set(value.x, value.y);
    }

    /** Clockwise turn of the camera in radians; at `0` the top of the source is up, or ahead. */
    public get angle(): number {
        return this.#angle;
    }
    public set angle(value: number) {
        this.#angle = value;
        this.markDirty();
    }

    /** Affine: screen pixels per plane pixel on each axis. */
    public get scale(): Vec2 {
        return this.#scale;
    }
    public set scale(value: Vec2) {
        this.#scale.set(value.x, value.y);
    }

    /** Affine: point of the rectangle where `position` lands, as fractions of it. */
    public get origin(): Vec2 {
        return this.#origin;
    }
    public set origin(value: Vec2) {
        this.#origin.set(value.x, value.y);
    }

    /** Perspective: height of the camera over the plane, in plane pixels. */
    public get height(): number {
        return this.#height;
    }
    public set height(value: number) {
        this.#height = value;
        this.markDirty();
    }

    /** Perspective: horizontal field of view in degrees. */
    public get fov(): number {
        return this.#fov;
    }
    public set fov(value: number) {
        this.#fov = Math.min(179, Math.max(1, value));
        this.markDirty();
    }

    /** Perspective: Y of the horizon as a fraction of the rectangle. Values outside `[0, 1]` put it out of view. */
    public get horizon(): number {
        return this.#horizon;
    }
    public set horizon(value: number) {
        this.#horizon = value;
        this.markDirty();
    }

    /** Perspective: distance fade, or `undefined`. Assign a new object to change it. */
    public get fog(): Readonly<RasterPlaneFog> | undefined {
        return this.#fog;
    }
    public set fog(value: RasterPlaneFog | undefined) {
        this.#fog = value;
        this.markDirty();
    }

    /** Whether the source repeats in every direction; when `false`, nothing is drawn past its edges. */
    public get repeat(): boolean {
        return this.#repeat;
    }
    public set repeat(value: boolean) {
        this.#repeat = value;
        this.markDirty();
    }

    /** Image filter of the plane; `undefined` follows the layer, then `game.rendering.mode`. */
    public get filter(): "smooth" | "pixelated" | undefined {
        return this.#filter;
    }
    public set filter(value: "smooth" | "pixelated" | undefined) {
        this.#filter = value;
        this.markDirty();
    }

    /** Opacity in `[0, 1]`. */
    public get opacity(): number {
        return this.#opacity;
    }
    public set opacity(value: number) {
        this.#opacity = Math.min(1, Math.max(0, value));
        this.markDirty();
    }

    /** Whether the plane is drawn. */
    public get visible(): boolean {
        return this.#visible;
    }
    public set visible(value: boolean) {
        this.#visible = value;
        this.markDirty();
    }

    /**
     * Number of lines of the plane, at most `2048`. `0` uses one line per pixel row of the canvas; a lower number,
     * such as `224`, draws thick lines like a low-resolution screen.
     */
    public get lines(): number {
        return this.#lines;
    }
    public set lines(value: number) {
        this.#lines = Math.max(0, Math.floor(value));
        this.markDirty();
    }

    /**
     * Changes each line after the projection placed it: shift `u` for a wave, scale the steps for a curved floor,
     * lower `opacity` for a fade. It runs for every line on every drawn frame, so read time and game state from
     * outside and allocate nothing. The line object is reused.
     *
     * On a `"static"` layer a running effect also needs `markDirty()`.
     *
     * @example
     * ```ts
     * water.onLine = (line) => {
     *     line.u += Math.sin(line.y * 0.15 + seconds * 3) * 4;
     * };
     * ```
     */
    public get onLine(): ((line: RasterPlaneLine, index: number) => void) | undefined {
        return this.#onLine;
    }
    public set onLine(value: ((line: RasterPlaneLine, index: number) => void) | undefined) {
        this.#onLine = value;
        this.markDirty();
    }

    /** Counter that changes with any property of the plane; layers compare it to redraw. */
    public get version(): number {
        return this.#version;
    }

    /** Counter that changes with the pixels of a canvas source; see `markSourceDirty()`. */
    public get sourceVersion(): number {
        return this.#sourceVersion;
    }

    /** Marks the plane as changed, so a `"static"` layer draws it again. */
    public markDirty(): void {
        this.#version++;
    }

    /**
     * Tells the plane that the pixels of its canvas source changed. Tile maps and images that load later are
     * followed without it.
     *
     * @example
     * ```ts
     * skidMarks.getContext("2d")?.fillRect(x, y, 2, 2);
     * track.markSourceDirty();
     * ```
     */
    public markSourceDirty(): void {
        this.#sourceVersion++;
        this.#version++;
    }

    /**
     * Moves `position` along the heading (`angle`), and to its right with `sideways`.
     *
     * @param distance Plane pixels ahead (negative: back)
     * @param sideways Plane pixels to the right (negative: left)
     * @example
     * ```ts
     * track.moveForward(speed * dt);
     * ```
     */
    public moveForward(distance: number, sideways: number = 0): void {
        const sin = Math.sin(this.#angle);
        const cos = Math.cos(this.#angle);
        this.#position.set(
            this.#position.x + sin * distance + cos * sideways,
            this.#position.y - cos * distance + sin * sideways,
        );
    }

    /**
     * Sets the size of the viewport that `rect` is a fraction of. The renderer calls it on every draw; call it only
     * to use `project()` before the first frame.
     *
     * @param viewWidth Viewport width in game pixels
     * @param viewHeight Viewport height in game pixels
     */
    public layout(viewWidth: number, viewHeight: number): void {
        const rect = this.#rect;
        this.#left = rect.x * viewWidth;
        this.#top = rect.y * viewHeight;
        this.#width = rect.width * viewWidth;
        this.#rectHeight = rect.height * viewHeight;
    }

    /**
     * Finds where a point of the plane is on the screen, with the rectangle of the last drawn frame.
     *
     * @param point Position on the plane, in plane pixels
     * @param out Result, reused by the caller
     * @param altitude Height over the plane, in plane pixels (perspective only)
     * @returns `false` (and `out` unchanged) when the point is behind the camera of a perspective plane
     * @example
     * ```ts
     * const at = { x: 0, y: 0, scale: 1, distance: 0 };
     * if (track.project(checkpoint, at)) marker.transform.position = at;
     * ```
     */
    public project(point: Readonly<Vec2>, out: RasterPlanePoint, altitude: number = 0): boolean {
        const dx = point.x - this.#position.x;
        const dy = point.y - this.#position.y;
        const sin = Math.sin(this.#angle);
        const cos = Math.cos(this.#angle);
        const across = dx * cos + dy * sin;
        if (this.#projection === "affine") {
            const down = -dx * sin + dy * cos;
            out.x = this.#left + this.#width * this.#origin.x + across * this.#scale.x;
            out.y = this.#top + this.#rectHeight * this.#origin.y + down * this.#scale.y;
            out.scale = (Math.abs(this.#scale.x) + Math.abs(this.#scale.y)) * 0.5;
            out.distance = 0;
            return true;
        }
        const distance = dx * sin - dy * cos;
        if (!(distance > NEAR)) return false;
        const scale = this.#focalLength() / distance;
        out.x = this.#left + this.#width * 0.5 + across * scale;
        out.y = this.#top + this.#rectHeight * this.#horizon + (this.#height - altitude) * scale;
        out.scale = scale;
        out.distance = distance;
        return true;
    }

    /**
     * Finds the point of the plane under a screen position (the inverse of `project()`), such as the mouse.
     *
     * @param screen Position in game pixels from the top-left corner of the viewport
     * @param out Result, reused by the caller
     * @returns `false` (and `out` unchanged) at or above the horizon of a perspective plane
     * @example
     * ```ts
     * if (field.unproject(game.mouse.position, target)) army.moveTo(target);
     * ```
     */
    public unproject(screen: Readonly<Vec2>, out: Vec2): boolean {
        const sin = Math.sin(this.#angle);
        const cos = Math.cos(this.#angle);
        let across: number;
        let ahead: number;
        if (this.#projection === "affine") {
            if (this.#scale.x === 0 || this.#scale.y === 0) return false;
            across = (screen.x - this.#left - this.#width * this.#origin.x) / this.#scale.x;
            ahead = -(screen.y - this.#top - this.#rectHeight * this.#origin.y) / this.#scale.y;
        } else {
            const below = screen.y - this.#top - this.#rectHeight * this.#horizon;
            if (!(below > 0)) return false;
            const focal = this.#focalLength();
            ahead = (this.#height * focal) / below;
            across = ((screen.x - this.#left - this.#width * 0.5) * ahead) / focal;
        }
        const x = this.#position.x + across * cos + ahead * sin;
        const y = this.#position.y + across * sin - ahead * cos;
        out.x = x;
        out.y = y;
        return true;
    }

    /**
     * Stands a sprite on the plane: its bottom center goes to the projected point, its `renderSize` becomes its
     * `size` times the scale there, and on a perspective plane its `depth` grows as it gets closer, so near sprites
     * cover far ones. A sprite behind the camera is hidden (`transform.visibility`).
     *
     * @param object Sprite on a layer that does not scroll (`scrollFactor: { x: 0, y: 0 }`)
     * @param point Position on the plane, in plane pixels
     * @param altitude Height over the plane, in plane pixels (perspective only)
     * @returns Whether the sprite is in front of the camera
     * @example
     * ```ts
     * for (const tree of trees) track.place(tree.sprite, tree.spot);
     * ```
     */
    public place(object: BrioObject2D, point: Readonly<Vec2>, altitude: number = 0): boolean {
        const transform = object.transform;
        const at = PLACED;
        const visible = this.project(point, at, altitude);
        if (transform.visibility !== visible) transform.visibility = visible;
        if (!visible) return false;
        const width = transform.size.x * at.scale;
        const height = transform.size.y * at.scale;
        transform.renderSize.x = width;
        transform.renderSize.y = height;
        transform.position.x = at.x - width * 0.5;
        transform.position.y = at.y - height;
        // Depths are positive: the scale already orders sprites from far to near
        if (this.#projection === "perspective") transform.depth = at.scale * 1000;
        return true;
    }

    /**
     * Writes the line table of the plane for the rectangle set by `layout()`.
     *
     * @param table Destination, `RASTER_LINE_FLOATS` per line
     * @param lines Number of lines to write
     * @internal Called by the renderers.
     */
    public buildTable(table: Float32Array, lines: number): void {
        const line = this.#line;
        const callback = this.#onLine;
        const width = this.#width;
        const step = this.#rectHeight / lines;
        const sin = Math.sin(this.#angle);
        const cos = Math.cos(this.#angle);
        const px = this.#position.x;
        const py = this.#position.y;
        const perspective = this.#projection === "perspective";
        const focal = this.#focalLength();
        const horizon = this.#rectHeight * this.#horizon;
        const fog = this.#fog;
        const fogStart = fog ? fog.start : 0;
        const fogRange = fog ? Math.max(1e-6, fog.end - fog.start) : 1;
        const invX = this.#scale.x === 0 ? 0 : 1 / this.#scale.x;
        const invY = this.#scale.y === 0 ? 0 : 1 / this.#scale.y;
        const shown = perspective || (invX !== 0 && invY !== 0) ? 1 : 0;
        for (let i = 0; i < lines; i++) {
            const y = (i + 0.5) * step;
            line.y = y;
            line.fog = 0;
            line.opacity = shown;
            if (perspective) {
                const below = y - horizon;
                if (below > 0) {
                    const distance = (this.#height * focal) / below;
                    const perPixel = distance / focal;
                    line.du = cos * perPixel;
                    line.dv = sin * perPixel;
                    line.u = px + sin * distance - line.du * width * 0.5;
                    line.v = py - cos * distance - line.dv * width * 0.5;
                    if (fog) {
                        const share = (distance - fogStart) / fogRange;
                        line.fog = share < 0 ? 0 : share > 1 ? 1 : share;
                    }
                } else {
                    line.du = 0;
                    line.dv = 0;
                    line.u = px;
                    line.v = py;
                    line.opacity = 0;
                }
            } else {
                const down = (y - this.#rectHeight * this.#origin.y) * invY;
                const across = -width * this.#origin.x * invX;
                line.du = cos * invX;
                line.dv = sin * invX;
                line.u = px + across * cos - down * sin;
                line.v = py + across * sin + down * cos;
            }
            if (callback) callback(line, i);
            const o = i * RASTER_LINE_FLOATS;
            table[o] = line.u;
            table[o + 1] = line.v;
            table[o + 2] = line.du;
            table[o + 3] = line.dv;
            table[o + 4] = line.opacity;
            table[o + 5] = line.fog;
        }
    }

    /** Distance from the eye to the screen, in game pixels, for the horizontal field of view. */
    #focalLength(): number {
        return (this.#width * 0.5) / Math.tan((this.#fov * Math.PI) / 360);
    }
}
