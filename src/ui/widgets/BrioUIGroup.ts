import type { BrioUISides } from "./BrioUITheme";
import {
    BrioUIWidget,
    readSides,
    type BrioUIWidgetHost,
    type BrioUIWidgetOptions,
} from "./BrioUIWidget";

/**
 * How a container places its widgets:
 * - `"column"` and `"row"`: one after the other.
 * - `"grid"`: in rows of `columns` widgets. A column is as wide as its widest widget.
 * - `"free"`: each one by its `anchor`, over the others.
 */
export type BrioUILayout = "column" | "row" | "grid" | "free";

/** Options of `BrioUIGroup`, and of the widgets made from it. */
export interface BrioUIGroupOptions extends BrioUIWidgetOptions {
    /**
     * How it places its widgets.
     *
     * @default "column"
     */
    readonly layout?: BrioUILayout;
    /** Pixels between two widgets (defaults to `8`). */
    readonly gap?: number;
    /** Space inside it, around its widgets. */
    readonly padding?: number | BrioUISides;
    /**
     * Where the widgets of a row or column go when there is space left along it.
     *
     * @default "start"
     */
    readonly justify?: "start" | "center" | "end";
    /**
     * Where they go across it. `"stretch"` gives them the whole width of the column or height of the row, unless
     * they have a size in pixels.
     *
     * @default "stretch"
     */
    readonly align?: "start" | "center" | "end" | "stretch";
    /** Number of columns of the `"grid"` layout (defaults to `2`). */
    readonly columns?: number;
}

const FRACTIONS = { start: 0, stretch: 0, center: 0.5, end: 1 } as const;

/**
 * A container that is not drawn: it places other canvas widgets in a row, a column, a grid or by their anchors.
 *
 * @example
 * ```ts
 * const bar = new BrioUIGroup({ layout: "row", gap: 4 }, [
 *     new BrioUIImage("spr_heart"),
 *     new BrioUILabel(hud.bind("lives")),
 * ]);
 * ```
 */
export class BrioUIGroup extends BrioUIWidget {
    readonly #children: BrioUIWidget[] = [];
    readonly #layout: BrioUILayout;
    readonly #gap: number;
    readonly #justify: number;
    readonly #align: "start" | "center" | "end" | "stretch";
    readonly #columns: number;
    /** Space inside it: left, top, right, bottom. @internal */
    protected readonly padding = new Float64Array(4);
    /** Widths of the columns, then heights of the rows. */
    #tracks = new Float64Array(0);

    /**
     * Creates a container.
     *
     * @param options Its layout, size and place
     * @param children Its first widgets
     */
    constructor(options: BrioUIGroupOptions = {}, children: readonly BrioUIWidget[] = []) {
        super(options);
        this.#layout = options.layout ?? "column";
        this.#gap = options.gap ?? 8;
        this.#justify = FRACTIONS[options.justify ?? "start"];
        this.#align = options.align ?? "stretch";
        this.#columns = Math.max(1, Math.floor(options.columns ?? 2));
        readSides(options.padding, this.padding);
        this.add(...children);
    }

    /** The widgets inside it. */
    public override get children(): readonly BrioUIWidget[] {
        return this.#children;
    }

    /**
     * Adds widgets after those it has.
     *
     * @param widgets Widgets that are in no container
     * @returns This container
     * @throws Error when a widget is already in a container, or contains this one
     */
    public add(...widgets: readonly BrioUIWidget[]): this {
        for (const widget of widgets) {
            if (widget.container) {
                throw new Error(`BrioUIGroup: '${widget.name}' is already in a container`);
            }
            for (let up: BrioUIWidget | undefined = this; up; up = up.container) {
                if (up === widget) {
                    throw new Error(`BrioUIGroup: '${widget.name}' cannot go inside itself`);
                }
            }
            widget.container = this;
            this.#children.push(widget);
            if (this.host) {
                widget.mount(this.host);
                this.host.restack();
            }
        }
        return this;
    }

    /**
     * Removes a widget, which can be added again.
     *
     * @param widget Widget to remove
     * @returns Whether it was in this container
     */
    public remove(widget: BrioUIWidget): boolean {
        const i = this.#children.indexOf(widget);
        if (i < 0) return false;
        this.#children.splice(i, 1);
        widget.unmount();
        widget.container = undefined;
        this.host?.restack();
        return true;
    }

    /** Removes every widget. */
    public clear(): void {
        while (this.#children.length > 0) this.remove(this.#children[this.#children.length - 1]);
    }

    /** @internal */
    protected override onMount(_host: BrioUIWidgetHost): void {}

    /** @internal */
    protected override place(_visible: boolean, _opacity: number): void {}

    /** @internal */
    protected override measureContent(out: Float64Array): void {
        const children = this.#children;
        const layout = this.#layout;
        for (let i = 0; i < children.length; i++) children[i].measure();
        if (layout === "grid") {
            this.#measureGrid(out);
        } else {
            const main = layout === "row" ? 0 : 1;
            let count = 0;
            for (let i = 0; i < children.length; i++) {
                const child = children[i];
                if (!child.visible) continue;
                count++;
                const sides = child.sides;
                for (let axis = 0; axis < 2; axis++) {
                    const size = child.want[axis] + sides[axis] + sides[axis + 2];
                    if (layout !== "free" && axis === main) out[axis] += size;
                    else out[axis] = Math.max(out[axis], size);
                }
            }
            if (layout !== "free" && count > 1) out[main] += this.#gap * (count - 1);
        }
        out[0] += this.padding[0] + this.padding[2];
        out[1] += this.padding[1] + this.padding[3];
    }

    /** @internal */
    protected override arrangeChildren(visible: boolean, enabled: boolean, opacity: number): void {
        const layout = this.#layout;
        if (layout === "free") this.#placeFree();
        else if (layout === "grid") this.#placeGrid();
        else this.#placeLine(layout === "row" ? 0 : 1);
        const children = this.#children;
        for (let i = 0; i < children.length; i++) children[i].arrange(visible, enabled, opacity);
    }

    /**
     * Puts `child` along `axis` in `span`: where it starts and its length. `fraction` is the part of the free space that
     * goes before the child.
     */
    #fit(child: BrioUIWidget, axis: 0 | 1, fraction: number, stretch: boolean): void {
        const { sides, box } = child;
        const room = Math.max(0, span[1] - sides[axis] - sides[axis + 2]);
        const fills = child.fills(axis) || (stretch && !child.isFixed(axis));
        const own = fills ? room : child.want[axis];
        box[axis + 2] = own;
        // Whole pixels, or texts and thin lines blur
        box[axis] = Math.round(span[0] + sides[axis] + (room - own) * fraction);
    }

    #placeFree(): void {
        const { box, padding } = this;
        const children = this.#children;
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            for (let a = 0; a < 2; a++) {
                const axis = AXES[a];
                span[0] = box[axis] + padding[axis];
                span[1] = box[axis + 2] - padding[axis] - padding[axis + 2];
                this.#fit(child, axis, child.anchorAt(axis), false);
            }
        }
    }

    #placeLine(main: 0 | 1): void {
        const { box, padding } = this;
        const cross = main === 0 ? 1 : 0;
        const children = this.#children;
        const gap = this.#gap;
        let room = box[main + 2] - padding[main] - padding[main + 2] + gap;
        let fills = 0;
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (!child.visible) continue;
            room -= child.sides[main] + child.sides[main + 2] + gap;
            if (child.fills(main)) fills++;
            else room -= child.want[main];
        }
        const share = fills > 0 ? Math.max(0, room) / fills : 0;
        let at = box[main] + padding[main] + (fills > 0 ? 0 : room * this.#justify);
        const start = box[cross] + padding[cross];
        const size = box[cross + 2] - padding[cross] - padding[cross + 2];
        const stretch = this.#align === "stretch";
        const fraction = FRACTIONS[this.#align];
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (!child.visible) continue;
            const own = child.fills(main) ? share : child.want[main];
            const length = own + child.sides[main] + child.sides[main + 2];
            span[0] = at;
            span[1] = length;
            this.#fit(child, main, 0, false);
            span[0] = start;
            span[1] = size;
            this.#fit(child, cross, fraction, stretch);
            at += length + gap;
        }
    }

    #measureGrid(out: Float64Array): void {
        const children = this.#children;
        const columns = this.#columns;
        const rows = Math.ceil(children.length / columns);
        if (this.#tracks.length < columns + rows) this.#tracks = new Float64Array(columns + rows);
        const tracks = this.#tracks;
        tracks.fill(0);
        let cell = 0;
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (!child.visible) continue;
            const { want, sides } = child;
            const column = cell % columns;
            const row = columns + Math.floor(cell / columns);
            tracks[column] = Math.max(tracks[column], want[0] + sides[0] + sides[2]);
            tracks[row] = Math.max(tracks[row], want[1] + sides[1] + sides[3]);
            cell++;
        }
        const usedColumns = Math.min(cell, columns);
        const usedRows = Math.ceil(cell / columns);
        for (let i = 0; i < usedColumns; i++) out[0] += tracks[i];
        for (let i = 0; i < usedRows; i++) out[1] += tracks[columns + i];
        out[0] += this.#gap * Math.max(0, usedColumns - 1);
        out[1] += this.#gap * Math.max(0, usedRows - 1);
    }

    #placeGrid(): void {
        const { box, padding } = this;
        const children = this.#children;
        const columns = this.#columns;
        const tracks = this.#tracks;
        const gap = this.#gap;
        // A grid wider than its content shares the rest among its columns
        let room = box[2] - padding[0] - padding[2] + gap;
        for (let i = 0; i < columns; i++) room -= tracks[i] + gap;
        const extra = Math.max(0, room) / columns;
        const stretch = this.#align === "stretch";
        const fraction = FRACTIONS[this.#align];
        let cell = 0;
        let x = 0;
        let y = box[1] + padding[1];
        for (let i = 0; i < children.length; i++) {
            const child = children[i];
            if (!child.visible) continue;
            const column = cell % columns;
            const row = columns + Math.floor(cell / columns);
            if (column === 0) x = box[0] + padding[0];
            span[0] = x;
            span[1] = tracks[column] + extra;
            this.#fit(child, 0, fraction, stretch);
            span[0] = y;
            span[1] = tracks[row];
            this.#fit(child, 1, fraction, stretch);
            x += tracks[column] + extra + gap;
            if (column === columns - 1) y += tracks[row] + gap;
            cell++;
        }
    }
}

const AXES = [0, 1] as const;
/** Start and length of the space of the widget being placed: as arguments, each would be an object in every frame. */
const span = new Float64Array(2);
