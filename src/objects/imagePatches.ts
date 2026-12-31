import type { BrioSprite } from "../assets/BrioSprite";
import { BrioCamera2D } from "../cameras/BrioCamera2D";
import type { LayerView } from "../cameras/layerView";
import type { SpriteDraw } from "../rendering/contracts/RenderBackend";
import { Affine2D, type Transform2DSink } from "../rendering/gpu/Affine2D";
import { NO_TINT, tintedImage } from "../rendering/tintedImages";
import { BrioObject2D } from "./BrioObject2D";
import { applyParentFrame } from "./objectFrame";
import type { SelfDrawn2D, SpritesById } from "./SelfDrawn2D";

type DrawContext = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Numbers of one patch: its box in the object, then its box in the image of the sprite. */
const PATCH = 8;

/**
 * Parts of an image and where they go in an object, both in pixels. One list serves every object, so it grows to the
 * largest one and then allocates nothing.
 *
 * @internal
 */
export class PatchList {
    #values = new Float64Array(PATCH * 16);
    /** Patches in the list. */
    public count: number = 0;
    /** Part of the object that can be seen, for lists that would be long: left, top, right, bottom. */
    public readonly seen = new Float64Array(4);

    /** Numbers of the patches, `PATCH` for each. */
    public get values(): Float64Array {
        return this.#values;
    }

    /** Adds a patch, unless it is empty. */
    public add(
        x: number,
        y: number,
        width: number,
        height: number,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
    ): void {
        if (!(width > 0 && height > 0 && sw > 0 && sh > 0)) return;
        const at = this.count * PATCH;
        if (at + PATCH > this.#values.length) {
            const grown = new Float64Array(this.#values.length * 2);
            grown.set(this.#values);
            this.#values = grown;
        }
        const v = this.#values;
        v[at] = x;
        v[at + 1] = y;
        v[at + 2] = width;
        v[at + 3] = height;
        v[at + 4] = sx;
        v[at + 5] = sy;
        v[at + 6] = sw;
        v[at + 7] = sh;
        this.count++;
    }

    /**
     * Fills a box with copies of a part of the image, each `stepX` by `stepY`. The copies at the edges are cut, and
     * those out of `seen` left out.
     *
     * @param phaseX Where a copy starts, from the left of the box
     * @param phaseY Where a copy starts, from the top of the box
     */
    public addTiled(
        x: number,
        y: number,
        width: number,
        height: number,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
        stepX: number,
        stepY: number,
        phaseX: number = 0,
        phaseY: number = 0,
    ): void {
        if (!(stepX > 0 && stepY > 0 && sw > 0 && sh > 0)) return;
        const seen = this.seen;
        const left = Math.max(x, seen[0]);
        const top = Math.max(y, seen[1]);
        const right = Math.min(x + width, seen[2]);
        const bottom = Math.min(y + height, seen[3]);
        const firstColumn = Math.floor((left - x - phaseX) / stepX);
        const firstRow = Math.floor((top - y - phaseY) / stepY);
        for (let row = firstRow; y + phaseY + row * stepY < bottom; row++) {
            const y0 = Math.max(y, y + phaseY + row * stepY);
            const y1 = Math.min(y + height, y + phaseY + (row + 1) * stepY);
            const cutY = y0 - (y + phaseY + row * stepY);
            for (let column = firstColumn; x + phaseX + column * stepX < right; column++) {
                const x0 = Math.max(x, x + phaseX + column * stepX);
                const x1 = Math.min(x + width, x + phaseX + (column + 1) * stepX);
                const cutX = x0 - (x + phaseX + column * stepX);
                this.add(
                    x0,
                    y0,
                    x1 - x0,
                    y1 - y0,
                    sx + (cutX / stepX) * sw,
                    sy + (cutY / stepY) * sh,
                    ((x1 - x0) / stepX) * sw,
                    ((y1 - y0) / stepY) * sh,
                );
            }
        }
    }
}

const patches = new PatchList();
const inverse = new Affine2D();
const frame = new Affine2D();

/** Writes into `patches.seen` the box of an object that covers `view`. Returns `false` when the object has no size. */
function findSeen(frameOfObject: Readonly<Affine2D>, view: Readonly<LayerView>): boolean {
    const { a, b, c, d, e, f } = frameOfObject;
    const determinant = a * d - b * c;
    if (determinant === 0 || !Number.isFinite(determinant)) return false;
    inverse.set(
        d / determinant,
        -b / determinant,
        -c / determinant,
        a / determinant,
        (c * f - d * e) / determinant,
        (b * e - a * f) / determinant,
    );
    const seen = patches.seen;
    seen[0] = seen[1] = Infinity;
    seen[2] = seen[3] = -Infinity;
    for (let i = 0; i < 4; i++) {
        const x = i & 1 ? view.right : view.left;
        const y = i & 2 ? view.bottom : view.top;
        const lx = inverse.a * x + inverse.c * y + inverse.e;
        const ly = inverse.b * x + inverse.d * y + inverse.f;
        seen[0] = Math.min(seen[0], lx);
        seen[1] = Math.min(seen[1], ly);
        seen[2] = Math.max(seen[2], lx);
        seen[3] = Math.max(seen[3], ly);
    }
    return true;
}

/**
 * A 2D object made of several parts of the image of its sprite. A subclass says which part goes where.
 *
 * @internal
 */
export abstract class PatchedObject2D extends BrioObject2D implements SelfDrawn2D {
    /** View of the next draw, or `undefined` when the object is drawn whole. */
    #view: Readonly<LayerView> | undefined = undefined;

    /** It only changes when the game changes it, so a `"static"` layer can keep its picture. */
    public readonly isLive: boolean = false;

    /**
     * Adds the parts of the image to `list`.
     *
     * @param list Empty list
     * @param sx Left of the sprite in its image
     * @param sy Top of the sprite in its image
     * @param sw Width of the sprite in its image
     * @param sh Height of the sprite in its image
     */
    protected abstract arrange(
        list: PatchList,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
    ): void;

    /** Sprite whose image has the parts. */
    protected pickSprite(sprites: SpritesById): BrioSprite | undefined {
        return sprites.byId(this.spriteId);
    }

    public override get selfDrawn(): SelfDrawn2D {
        return this;
    }

    public advance(): void {}

    public isVisibleIn(view: Readonly<LayerView>): boolean {
        const visible = BrioCamera2D.isVisibleIn(this, view);
        this.#view = visible ? view : undefined;
        return visible;
    }

    #arrange(sprite: BrioSprite): void {
        const source = sprite.sourceRect;
        const element = sprite.element;
        patches.count = 0;
        const seen = patches.seen;
        seen[0] = seen[1] = -Infinity;
        seen[2] = seen[3] = Infinity;
        const view = this.#view;
        this.#view = undefined;
        if (view) {
            frame.set(1, 0, 0, 1, 0, 0);
            this.#enterBox(frame);
            if (!findSeen(frame, view)) return;
        }
        this.arrange(
            patches,
            source?.x ?? 0,
            source?.y ?? 0,
            source?.width ?? element.naturalWidth,
            source?.height ?? element.naturalHeight,
        );
    }

    /** Moves `sink` to the box of the object, mirrored when it is flipped. */
    #enterBox(sink: Transform2DSink): void {
        const transform = this.transform;
        applyParentFrame(sink, transform);
        const flip = transform.flip;
        if (!flip.x && !flip.y) return;
        sink.translate(flip.x ? transform.size.x : 0, flip.y ? transform.size.y : 0);
        sink.scale(flip.x ? -1 : 1, flip.y ? -1 : 1);
    }

    public queue(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        matrix: Affine2D,
        draw: SpriteDraw,
        sprites: SpritesById,
    ): number {
        const sprite = this.pickSprite(sprites);
        const image = sprite?.element;
        if (!sprite || !image || !image.complete || !(image.naturalWidth > 0)) return 0;
        this.#arrange(sprite);
        this.#enterBox(matrix);
        const m = matrix;
        const palette = this.palette;
        draw.image = palette ? palette.pictureOf(image) : image;
        draw.version = palette ? palette.version : -1;
        draw.material = undefined;
        draw.opacity = Math.min(1, this.transform.opacity);
        draw.tint = this.tintValue;
        draw.additive = this.blendMode === "additive";
        draw.normals = sprite.normalMap?.element;
        const v = patches.values;
        let queued = 0;
        for (let i = 0; i < patches.count; i++) {
            const at = i * PATCH;
            const x = v[at];
            const y = v[at + 1];
            const width = v[at + 2];
            const height = v[at + 3];
            draw.x = m.a * x + m.c * y + m.e;
            draw.y = m.b * x + m.d * y + m.f;
            draw.ux = m.a * width;
            draw.uy = m.b * width;
            draw.vx = m.c * height;
            draw.vy = m.d * height;
            draw.sx = v[at + 4];
            draw.sy = v[at + 5];
            draw.sw = v[at + 6];
            draw.sh = v[at + 7];
            if (!queue(draw)) break;
            queued++;
        }
        // The record is shared with the sprites
        draw.additive = false;
        draw.normals = undefined;
        draw.tint = NO_TINT;
        return queued > 0 || patches.count === 0 ? queued : -1;
    }

    public drawOn(ctx: DrawContext, sprites: SpritesById): void {
        const sprite = this.pickSprite(sprites);
        const element = sprite?.element;
        if (!sprite || !element || !element.complete || !(element.naturalWidth > 0)) return;
        this.#arrange(sprite);
        const source = sprite.sourceRect;
        const tint = this.tintValue;
        const picture = this.palette?.pictureOf(element) ?? element;
        const tinted =
            tint === NO_TINT
                ? undefined
                : tintedImage(sprite, tint, picture, this.palette?.version);
        // A tinted copy holds the sprite only, not its whole image
        const dx = tinted ? (source?.x ?? 0) : 0;
        const dy = tinted ? (source?.y ?? 0) : 0;
        ctx.save();
        this.#enterBox(ctx);
        ctx.globalAlpha = Math.min(1, this.transform.opacity);
        if (this.blendMode === "additive") ctx.globalCompositeOperation = "lighter";
        // The 2D canvas blends the edges of each image, which shows a line between two of them. Edges on whole canvas
        // pixels have nothing to blend
        const m = typeof ctx.getTransform === "function" ? ctx.getTransform() : undefined;
        const straight = m !== undefined && m.b === 0 && m.c === 0;
        if (straight) ctx.setTransform(1, 0, 0, 1, 0, 0);
        const v = patches.values;
        for (let i = 0; i < patches.count; i++) {
            const at = i * PATCH;
            let x = v[at];
            let y = v[at + 1];
            let width = v[at + 2];
            let height = v[at + 3];
            if (straight) {
                const right = Math.round(m.a * (x + width) + m.e);
                const bottom = Math.round(m.d * (y + height) + m.f);
                x = Math.round(m.a * x + m.e);
                y = Math.round(m.d * y + m.f);
                width = right - x;
                height = bottom - y;
                if (width === 0 || height === 0) continue;
                // `drawImage()` does not mirror for a negative size
                if (width < 0 || height < 0) {
                    ctx.save();
                    ctx.translate(x, y);
                    ctx.scale(Math.sign(width), Math.sign(height));
                    this.#drawPatch(ctx, tinted ?? picture, v, at, dx, dy, 0, 0, width, height);
                    ctx.restore();
                    continue;
                }
            }
            this.#drawPatch(ctx, tinted ?? picture, v, at, dx, dy, x, y, width, height);
        }
        ctx.restore();
    }

    #drawPatch(
        ctx: DrawContext,
        image: CanvasImageSource,
        v: Float64Array,
        at: number,
        dx: number,
        dy: number,
        x: number,
        y: number,
        width: number,
        height: number,
    ): void {
        ctx.drawImage(
            image,
            v[at + 4] - dx,
            v[at + 5] - dy,
            v[at + 6],
            v[at + 7],
            x,
            y,
            Math.abs(width),
            Math.abs(height),
        );
    }
}
