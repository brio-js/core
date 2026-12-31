import type { BrioStateBinding } from "../BrioStateStore";
import type { BrioUIProgressBarStyle } from "./BrioUITheme";
import {
    BrioUIWidget,
    readSides,
    type BrioUIPart,
    type BrioUIWidgetHost,
    type BrioUIWidgetOptions,
} from "./BrioUIWidget";
import { UIBox } from "./UIBox";

/** Options of `BrioUIProgressBar`. It is 120 by 12 pixels unless `width` and `height` say otherwise. */
export interface BrioUIProgressBarOptions extends BrioUIWidgetOptions {
    /** Value it shows, or a binding to a state store (defaults to `0`). */
    readonly value?: number | BrioStateBinding<number>;
    /** Value of a full bar, or a binding (defaults to `1`). */
    readonly max?: number | BrioStateBinding<number>;
    /**
     * Side that the bar grows to.
     *
     * @default "right"
     */
    readonly direction?: "right" | "left" | "up" | "down";
    /** Its look. What is left out comes from `progressBar` of the theme. */
    readonly style?: Partial<BrioUIProgressBarStyle>;
}

/**
 * A bar that shows a part of a whole in a canvas interface: health, loading, time left.
 *
 * @example
 * ```ts
 * new BrioUIProgressBar({ value: hud.bind("hp"), max: hud.bind("maxHp"), width: 200 });
 * ```
 */
export class BrioUIProgressBar extends BrioUIWidget {
    readonly #options: BrioUIProgressBarOptions;
    #value: number = 0;
    #max: number = 1;
    readonly #padding = new Float64Array(4);
    #track: UIBox | undefined = undefined;
    #fill: UIBox | undefined = undefined;
    #parts: readonly BrioUIPart[] = [];
    #opacity: number = 1;

    /**
     * Creates a progress bar.
     *
     * @param options Its value, look, size and place
     */
    constructor(options: BrioUIProgressBarOptions = {}) {
        super(options);
        this.#options = options;
        this.follow(options.value ?? 0, (value) => (this.value = value));
        this.follow(options.max ?? 1, (max) => (this.max = max));
    }

    /** Value it shows. */
    public get value(): number {
        return this.#value;
    }
    public set value(value: number) {
        if (value === this.#value) return;
        this.#value = value;
        this.#placeFill();
    }

    /** Value of a full bar. */
    public get max(): number {
        return this.#max;
    }
    public set max(value: number) {
        if (value === this.#max) return;
        this.#max = value;
        this.#placeFill();
    }

    /** Part of the bar that is filled, in `[0, 1]`. */
    public get ratio(): number {
        return this.#max > 0 ? Math.min(1, Math.max(0, this.#value / this.#max)) || 0 : 0;
    }

    /** @internal */
    public override get parts(): readonly BrioUIPart[] {
        return this.#parts;
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const style = { ...host.theme.progressBar, ...this.#options.style };
        readSides(style.padding, this.#padding);
        this.#track = new UIBox(host, style.track);
        this.#fill = new UIBox(host, style.fill);
        this.#parts = [this.#track, this.#fill];
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#track = this.#fill = undefined;
        this.#parts = [];
    }

    /** @internal */
    protected override measureContent(out: Float64Array): void {
        out[0] = 120;
        out[1] = 12;
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        const box = this.box;
        this.#opacity = opacity;
        this.#track?.place(box[0], box[1], box[2], box[3], visible, opacity);
        this.#placeFill();
    }

    /** Only the fill moves with the value: nothing else has to be placed again. */
    #placeFill(): void {
        const fill = this.#fill;
        if (!fill) return;
        const padding = this.#padding;
        const { direction = "right" } = this.#options;
        const [left, top, boxWidth, boxHeight] = this.box;
        const width = Math.max(0, boxWidth - padding[0] - padding[2]);
        const height = Math.max(0, boxHeight - padding[1] - padding[3]);
        const ratio = this.ratio;
        const across = direction === "right" || direction === "left";
        const w = across ? width * ratio : width;
        const h = across ? height : height * ratio;
        fill.place(
            left + padding[0] + (direction === "left" ? width - w : 0),
            top + padding[1] + (direction === "up" ? height - h : 0),
            w,
            h,
            this.isShown,
            this.#opacity,
        );
    }
}
