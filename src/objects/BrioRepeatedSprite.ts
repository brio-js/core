import type { Vec2 } from "../math/vec2";
import type { BrioObject2D } from "./BrioObject2D";
import { PatchedObject2D, type PatchList } from "./imagePatches";

/** Options of `BrioRepeatedSprite`. */
export interface BrioRepeatedSpriteOptions {
    /** Size of the area to fill, in pixels. */
    readonly width: number;
    /** Size of the area to fill, in pixels. */
    readonly height: number;
    /**
     * Size of each copy for each pixel of the image.
     *
     * @default 1
     */
    readonly tileScale?: number;
    /** Where the first copy starts, in pixels from the top left corner (`{ x: 0, y: 0 }` when omitted). */
    readonly offset?: Vec2;
    /** Render order in its layer (`1` when omitted). */
    readonly depth?: number;
}

interface RepeatedState {
    offsetX: number;
    offsetY: number;
}

/**
 * An area filled with copies of a sprite, for skies, walls, water and scrolling backgrounds. Only the copies the camera
 * sees are drawn. The sprite may be a cell of a sheet.
 *
 * @example
 * ```ts
 * const clouds = new BrioRepeatedSprite("obj_clouds", "spr_cloud", { width: 640, height: 128 });
 * game.addObject(clouds);
 * game.update((_, dt) => clouds.scroll(-20 * dt, 0));
 * ```
 */
export class BrioRepeatedSprite extends PatchedObject2D {
    readonly #options: BrioRepeatedSpriteOptions;
    // Kept inside one copy of the image, so an endless scroll does not lose precision
    #offsetX: number = 0;
    #offsetY: number = 0;
    #tileScale: number = 1;

    /**
     * Creates a repeated sprite.
     *
     * @param name Unique identifier of the object
     * @param sprite Name of the sprite to repeat
     * @param options The area, and the size of the copies
     */
    constructor(name: string, sprite: string, options: BrioRepeatedSpriteOptions) {
        super(name, sprite, options.depth ?? 1);
        this.#options = options;
        this.#tileScale = options.tileScale ?? 1;
        this.#offsetX = options.offset?.x ?? 0;
        this.#offsetY = options.offset?.y ?? 0;
        this.transform.size = { x: options.width, y: options.height };
    }

    /** Where a copy starts, in pixels from the top left corner of the area. */
    public get offset(): Vec2 {
        return { x: this.#offsetX, y: this.#offsetY };
    }
    public set offset(value: Vec2) {
        if (value.x === this.#offsetX && value.y === this.#offsetY) return;
        this.#offsetX = value.x;
        this.#offsetY = value.y;
        this.transform.markDirty();
    }

    /** Size of each copy for each pixel of the image. */
    public get tileScale(): number {
        return this.#tileScale;
    }
    public set tileScale(value: number) {
        if (value === this.#tileScale) return;
        this.#tileScale = value;
        this.transform.markDirty();
    }

    /**
     * Moves the copies inside the area.
     *
     * @param x Pixels to the right
     * @param y Pixels down
     * @returns This object
     */
    public scroll(x: number, y: number): this {
        if (x === 0 && y === 0) return this;
        this.#offsetX += x;
        this.#offsetY += y;
        this.transform.markDirty();
        return this;
    }

    /** @internal */
    protected override arrange(
        list: PatchList,
        sx: number,
        sy: number,
        sw: number,
        sh: number,
    ): void {
        const size = this.transform.size;
        const stepX = sw * this.#tileScale;
        const stepY = sh * this.#tileScale;
        if (!(stepX > 0 && stepY > 0)) return;
        this.#offsetX %= stepX;
        this.#offsetY %= stepY;
        list.addTiled(
            0,
            0,
            size.x,
            size.y,
            sx,
            sy,
            sw,
            sh,
            stepX,
            stepY,
            this.#offsetX,
            this.#offsetY,
        );
    }

    /** @internal */
    protected override createCopy(name: string): BrioObject2D {
        return new BrioRepeatedSprite(name, this.sprite, {
            ...this.#options,
            tileScale: this.#tileScale,
            offset: this.offset,
            depth: this.transform.depth,
        });
    }

    /** @internal */
    protected override captureExtraState(): unknown {
        const state: RepeatedState = { offsetX: this.#offsetX, offsetY: this.#offsetY };
        return state;
    }

    /** @internal */
    protected override restoreExtraState(extra: unknown): void {
        const state = extra as RepeatedState | undefined;
        if (state) this.offset = { x: state.offsetX, y: state.offsetY };
    }
}
