import { BrioObject2D } from "../../objects/BrioObject2D";
import {
    BrioUIWidget,
    type BrioUIPart,
    type BrioUIWidgetHost,
    type BrioUIWidgetOptions,
} from "./BrioUIWidget";

/** Options of `BrioUIImage`. */
export interface BrioUIImageOptions extends BrioUIWidgetOptions {
    /**
     * Size on screen of each pixel of the image, when `width` and `height` do not say it: `2` for pixel art.
     *
     * @default 1
     */
    readonly scale?: number;
    /** Color that multiplies the image, as `tint` of `BrioObject2D`. */
    readonly tint?: string;
}

/**
 * An image in a canvas interface. It has the size of its sprite unless `width` and `height` stretch it.
 *
 * @example
 * ```ts
 * const heart = new BrioUIImage("spr_heart", { scale: 2 });
 * ```
 */
export class BrioUIImage extends BrioUIWidget {
    readonly #scale: number;
    #sprite: string;
    #tint: string;
    #object: BrioObject2D | undefined = undefined;
    #parts: readonly BrioUIPart[] = [];

    /**
     * Creates an image.
     *
     * @param sprite Name of a loaded sprite
     * @param options Its size and place
     */
    constructor(sprite: string, options: BrioUIImageOptions = {}) {
        super(options);
        this.#sprite = sprite;
        this.#scale = options.scale ?? 1;
        this.#tint = options.tint ?? "";
    }

    /** Name of its sprite. */
    public get sprite(): string {
        return this.#sprite;
    }
    public set sprite(value: string) {
        if (value === this.#sprite) return;
        this.#sprite = value;
        if (this.#object) this.#object.sprite = value;
        this.invalidate();
    }

    /** Color that multiplies the image; `""` for none. */
    public get tint(): string {
        return this.#tint;
    }
    public set tint(value: string) {
        this.#tint = value;
        if (this.#object) this.#object.tint = value;
    }

    /** @internal */
    public override get parts(): readonly BrioUIPart[] {
        return this.#parts;
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const object = new BrioObject2D("ui_image", this.#sprite);
        object.tint = this.#tint;
        this.#object = object;
        host.show(object);
        this.#parts = [
            {
                get depth(): number {
                    return object.transform.depth;
                },
                set depth(value: number) {
                    object.transform.depth = value;
                },
                dispose: () => host.hide(object),
            },
        ];
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#object = undefined;
        this.#parts = [];
    }

    /** @internal */
    protected override measureContent(out: Float64Array): void {
        const size = this.host?.spriteSize(this.#sprite);
        out[0] = (size?.x ?? 0) * this.#scale;
        out[1] = (size?.y ?? 0) * this.#scale;
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        const object = this.#object;
        if (!object) return;
        const transform = object.transform;
        const box = this.box;
        transform.visibility = visible && box[2] > 0 && box[3] > 0;
        transform.opacity = opacity;
        transform.position.x = box[0];
        transform.position.y = box[1];
        transform.size.x = box[2];
        transform.size.y = box[3];
    }
}
