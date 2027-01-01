import type { SpriteDraw, SpriteImage } from "../contracts/RenderBackend";

/** Sprites per instance buffer (Godot's default batch size); a full buffer is drawn and refilled. @internal */
export const SPRITE_BATCH_CAPACITY = 16384;
/**
 * Images one draw call can mix. Eight fit the 16 textures every WebGL2 context and WebGPU device allows, and keep the
 * branch in the shader short.
 *
 * @internal
 */
export const SPRITE_TEXTURE_SLOTS = 8;
/**
 * Floats per sprite: origin (2), edges (4), UV rectangle (4), opacity (1), texture slot (1, plus `ADDITIVE_SLOT` for an
 * additive sprite) and tint (1, the 24 bits of `0xRRGGBB`, which a float holds exactly) or, for a sprite with a custom
 * shader, its grid (`spriteGrid()`).
 *
 * @internal
 */
export const FLOATS_PER_SPRITE = 13;
/** Added to the texture slot of additive sprites; above every slot. @internal */
export const ADDITIVE_SLOT = 16;
/** Added to the texture slot of sprites with a normal map, in batches with lights. @internal */
export const NORMAL_SLOT = 32;

/** Most columns and rows of the grid of a sprite. @internal */
export const MAX_SPRITE_GRID = 64;

/**
 * The cells of `sprite` in one number, `columns + 256 * rows`.
 *
 * @internal
 */
export function spriteGrid(sprite: Readonly<SpriteDraw>): number {
    return (sprite.columns ?? 1) + (sprite.rows ?? 1) * 256;
}

/**
 * Vertices of the strip that draws a grid, from vertex 1: rows of cells, whose first and last vertices are doubled so that
 * nothing is drawn between two rows. A grid of one cell is the strip of the plain sprites.
 *
 * @internal
 * @param grid A value of `spriteGrid()`
 */
export function gridVertices(grid: number): number {
    return (2 * (grid % 256) + 4) * Math.floor(grid / 256) - 2;
}

/** Natural width of `image`, `0` while an image element has not decoded. @internal */
export function imageWidth(image: SpriteImage): number {
    return "naturalWidth" in image ? (image.complete ? image.naturalWidth : 0) : image.width;
}

/** Natural height of `image`, `0` while an image element has not decoded. @internal */
export function imageHeight(image: SpriteImage): number {
    return "naturalHeight" in image ? (image.complete ? image.naturalHeight : 0) : image.height;
}

/** Whether the pixels of `image` can change without a `load` event (canvases; images and bitmaps cannot). @internal */
export function isDynamicImage(image: SpriteImage): boolean {
    return (
        !("naturalWidth" in image) &&
        !(typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap)
    );
}

/**
 * Writes `sprite` as instance `index` of `data` (`FLOATS_PER_SPRITE` floats): its parallelogram in canvas pixels, its
 * source rectangle in texture coordinates, its opacity, the slot of its texture, and its color.
 *
 * @internal
 * @param width Width of the image in pixels
 * @param height Height of the image in pixels
 * @param slot Slot of the image in the batch, plus `NORMAL_SLOT` when the batch has its normal map
 * @param look Last float: the tint, or the grid when a custom shader draws the sprite
 */
export function packSprite(
    data: Float32Array,
    index: number,
    sprite: Readonly<SpriteDraw>,
    width: number,
    height: number,
    slot: number,
    look: number,
): void {
    const whole = sprite.sw === 0 || sprite.sh === 0;
    const o = index * FLOATS_PER_SPRITE;
    data[o] = sprite.x;
    data[o + 1] = sprite.y;
    data[o + 2] = sprite.ux;
    data[o + 3] = sprite.uy;
    data[o + 4] = sprite.vx;
    data[o + 5] = sprite.vy;
    data[o + 6] = whole ? 0 : sprite.sx / width;
    data[o + 7] = whole ? 0 : sprite.sy / height;
    data[o + 8] = whole ? 1 : (sprite.sx + sprite.sw) / width;
    data[o + 9] = whole ? 1 : (sprite.sy + sprite.sh) / height;
    data[o + 10] = sprite.opacity;
    data[o + 11] = sprite.additive ? slot + ADDITIVE_SLOT : slot;
    data[o + 12] = look;
}

/**
 * The canvas rectangle of an open sprite run and the bounding box of what was drawn in it, so that ending the run
 * copies only the pixels the sprites can cover (a sparse run copies a small part of the canvas).
 *
 * @internal
 */
export class SpriteRunRect {
    /** Rectangle of the run in canvas pixels, clipped to the canvas. */
    public left: number = 0;
    public top: number = 0;
    public right: number = 0;
    public bottom: number = 0;
    /** Rectangle to copy, set by `close()`. */
    public x: number = 0;
    public y: number = 0;
    public width: number = 0;
    public height: number = 0;
    #inkLeft: number = Infinity;
    #inkTop: number = Infinity;
    #inkRight: number = -Infinity;
    #inkBottom: number = -Infinity;

    /**
     * Starts a run over a rectangle of a `canvasWidth` x `canvasHeight` canvas.
     *
     * @returns `false` when the rectangle holds no pixel of the canvas
     */
    public open(
        x: number,
        y: number,
        width: number,
        height: number,
        canvasWidth: number,
        canvasHeight: number,
    ): boolean {
        const left = Math.max(0, Math.round(x));
        const top = Math.max(0, Math.round(y));
        const right = Math.min(canvasWidth, Math.round(x + width));
        const bottom = Math.min(canvasHeight, Math.round(y + height));
        if (right <= left || bottom <= top) return false;
        this.left = left;
        this.top = top;
        this.right = right;
        this.bottom = bottom;
        this.#inkLeft = Infinity;
        this.#inkTop = Infinity;
        this.#inkRight = -Infinity;
        this.#inkBottom = -Infinity;
        return true;
    }

    /** Extends the bounding box by what `sprite` can cover: its corners, or the whole run when a shader moves them. */
    public include(sprite: Readonly<SpriteDraw>): void {
        const shader = sprite.material?.shader;
        if (typeof shader === "object" && (shader.vertex || shader.wgsl?.vertex)) {
            this.includeRect(this.left, this.top, this.right - this.left, this.bottom - this.top);
            return;
        }
        const x0 = sprite.x;
        const x1 = x0 + sprite.ux;
        const x2 = x0 + sprite.vx;
        const x3 = x1 + sprite.vx;
        const y0 = sprite.y;
        const y1 = y0 + sprite.uy;
        const y2 = y0 + sprite.vy;
        const y3 = y1 + sprite.vy;
        this.#inkLeft = Math.min(this.#inkLeft, x0, x1, x2, x3);
        this.#inkRight = Math.max(this.#inkRight, x0, x1, x2, x3);
        this.#inkTop = Math.min(this.#inkTop, y0, y1, y2, y3);
        this.#inkBottom = Math.max(this.#inkBottom, y0, y1, y2, y3);
    }

    /** Extends the bounding box by a rectangle. */
    public includeRect(x: number, y: number, width: number, height: number): void {
        this.#inkLeft = Math.min(this.#inkLeft, x);
        this.#inkRight = Math.max(this.#inkRight, x + width);
        this.#inkTop = Math.min(this.#inkTop, y);
        this.#inkBottom = Math.max(this.#inkBottom, y + height);
    }

    /**
     * Ends the run and computes the rectangle to copy (`x`, `y`, `width`, `height`).
     *
     * @returns `false` when the sprites cover no pixel
     */
    public close(): boolean {
        this.x = Math.max(this.left, Math.floor(this.#inkLeft));
        this.y = Math.max(this.top, Math.floor(this.#inkTop));
        this.width = Math.min(this.right, Math.ceil(this.#inkRight)) - this.x;
        this.height = Math.min(this.bottom, Math.ceil(this.#inkBottom)) - this.y;
        return this.width > 0 && this.height > 0;
    }
}
