import type { BrioObject2D } from "./BrioObject2D";
import { PatchedObject2D, type PatchList } from "./imagePatches";

/** Widths of the borders of a `BrioNineSlice`, in pixels of its image. */
export interface NineSliceInsets {
    /** Width of the left border. */
    readonly left: number;
    /** Height of the top border. */
    readonly top: number;
    /** Width of the right border. */
    readonly right: number;
    /** Height of the bottom border. */
    readonly bottom: number;
}

/** Options of `BrioNineSlice`. */
export interface BrioNineSliceOptions {
    /** Size on screen, in pixels. */
    readonly width: number;
    /** Size on screen, in pixels. */
    readonly height: number;
    /** Borders that keep their size: one width for the four, or each one. */
    readonly insets: number | NineSliceInsets;
    /**
     * How the edges and the center fill the space between the corners: stretched, or repeated at their own size.
     *
     * @default "stretch"
     */
    readonly fill?: "stretch" | "repeat";
    /**
     * Whether the center is drawn. Without it only the frame is.
     *
     * @default true
     */
    readonly center?: boolean;
    /**
     * Size of a border on screen for each pixel of its image: `2` for pixel art drawn at twice its size.
     *
     * @default 1
     */
    readonly borderScale?: number;
    /** Render order in its layer (`1` when omitted). */
    readonly depth?: number;
}

/**
 * A sprite cut in nine parts, so a panel, a button or a speech bubble takes any size with borders that do not stretch:
 * the corners keep their size, the edges grow along one side and the center along both.
 *
 * Change `transform.size` to resize it. `transform.scale` also scales the borders.
 *
 * @example
 * ```ts
 * const panel = new BrioNineSlice("obj_panel", "spr_panel", { width: 320, height: 120, insets: 12 });
 * game.addObject(panel);
 * panel.transform.size.x = 400;
 * ```
 */
export class BrioNineSlice extends PatchedObject2D {
    readonly #options: BrioNineSliceOptions;
    readonly #insets: NineSliceInsets;

    /**
     * Creates a nine-slice.
     *
     * @param name Unique identifier of the object
     * @param sprite Name of the sprite with the frame
     * @param options Its size and its borders
     */
    constructor(name: string, sprite: string, options: BrioNineSliceOptions) {
        super(name, sprite, options.depth ?? 1);
        this.#options = options;
        const insets = options.insets;
        this.#insets =
            typeof insets === "number"
                ? { left: insets, top: insets, right: insets, bottom: insets }
                : { ...insets };
        this.transform.size = { x: options.width, y: options.height };
    }

    /** Widths of the borders, in pixels of the image. */
    public get insets(): NineSliceInsets {
        return this.#insets;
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
        const { fill = "stretch", center = true, borderScale = 1 } = this.#options;
        const insets = this.#insets;
        // Borders wider than the image or than the object shrink together, instead of crossing each other
        const cutX = Math.min(1, sw / Math.max(1e-9, insets.left + insets.right));
        const cutY = Math.min(1, sh / Math.max(1e-9, insets.top + insets.bottom));
        const sl = insets.left * cutX;
        const sr = insets.right * cutX;
        const st = insets.top * cutY;
        const sb = insets.bottom * cutY;
        const scale = Math.min(
            borderScale,
            size.x / Math.max(1e-9, sl + sr),
            size.y / Math.max(1e-9, st + sb),
        );
        const left = sl * scale;
        const right = sr * scale;
        const top = st * scale;
        const bottom = sb * scale;
        const innerWidth = size.x - left - right;
        const innerHeight = size.y - top - bottom;
        const innerSw = sw - sl - sr;
        const innerSh = sh - st - sb;
        const x1 = left;
        const x2 = size.x - right;
        const y1 = top;
        const y2 = size.y - bottom;
        const sx1 = sx + sl;
        const sx2 = sx + sw - sr;
        const sy1 = sy + st;
        const sy2 = sy + sh - sb;

        // The center first and the corners last, though nothing overlaps
        const repeat = fill === "repeat";
        const stepX = repeat ? innerSw * scale : innerWidth;
        const stepY = repeat ? innerSh * scale : innerHeight;
        if (center) {
            list.addTiled(
                x1,
                y1,
                innerWidth,
                innerHeight,
                sx1,
                sy1,
                innerSw,
                innerSh,
                stepX,
                stepY,
            );
        }
        list.addTiled(x1, 0, innerWidth, top, sx1, sy, innerSw, st, stepX, top);
        list.addTiled(x1, y2, innerWidth, bottom, sx1, sy2, innerSw, sb, stepX, bottom);
        list.addTiled(0, y1, left, innerHeight, sx, sy1, sl, innerSh, left, stepY);
        list.addTiled(x2, y1, right, innerHeight, sx2, sy1, sr, innerSh, right, stepY);
        list.add(0, 0, left, top, sx, sy, sl, st);
        list.add(x2, 0, right, top, sx2, sy, sr, st);
        list.add(0, y2, left, bottom, sx, sy2, sl, sb);
        list.add(x2, y2, right, bottom, sx2, sy2, sr, sb);
    }

    /** @internal */
    protected override createCopy(name: string): BrioObject2D {
        return new BrioNineSlice(name, this.sprite, {
            ...this.#options,
            depth: this.transform.depth,
        });
    }
}
