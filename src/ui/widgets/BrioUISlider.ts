import type { BrioStateBinding } from "../BrioStateStore";
import type { BrioUISliderStyle } from "./BrioUITheme";
import {
    BrioUIWidget,
    type BrioUIPart,
    type BrioUIWidgetHost,
    type BrioUIWidgetOptions,
} from "./BrioUIWidget";
import { UIBox } from "./UIBox";

/** Options of `BrioUISlider`. It is 160 by 20 pixels unless `width` and `height` say otherwise. */
export interface BrioUISliderOptions extends BrioUIWidgetOptions {
    /** Its value, or a binding to a state store (defaults to `min`). */
    readonly value?: number | BrioStateBinding<number>;
    /** Value at the left end (defaults to `0`). */
    readonly min?: number;
    /** Value at the right end (defaults to `1`). */
    readonly max?: number;
    /**
     * Distance between two values. The player moves by it with the keyboard or a gamepad, and by a tenth of the range when
     * it is left out.
     */
    readonly step?: number;
    /** Runs when the player changes the value: at the start of a frame, so it may change the game. */
    readonly onChange?: (value: number) => void;
    /** Its look. What is left out comes from `slider` of the theme. */
    readonly style?: Partial<BrioUISliderStyle>;
}

/**
 * A knob on a line that picks a number in a canvas interface, such as a volume.
 *
 * @example
 * ```ts
 * new BrioUISlider({
 *     value: settings.bind("music"),
 *     onChange: (volume) => game.ui.send("setVolume", { bus: "music", volume }),
 * });
 * ```
 */
export class BrioUISlider extends BrioUIWidget {
    /** Runs when the player changes the value. */
    public onChange: ((value: number) => void) | undefined;
    readonly #options: BrioUISliderOptions;
    readonly #min: number;
    readonly #max: number;
    readonly #step: number;
    #value: number = 0;
    #style: BrioUISliderStyle | undefined = undefined;
    #parts: readonly UIBox[] = [];
    #opacity: number = 1;

    /**
     * Creates a slider.
     *
     * @param options Its range, what it does, its look, size and place
     * @throws RangeError when `max` is not above `min`
     */
    constructor(options: BrioUISliderOptions = {}) {
        super(options);
        this.#options = options;
        this.#min = options.min ?? 0;
        this.#max = options.max ?? 1;
        if (!(this.#max > this.#min)) throw new RangeError("BrioUISlider: max must be above min");
        this.#step = Math.max(0, options.step ?? 0);
        this.onChange = options.onChange;
        this.#value = this.#min;
        this.follow(options.value ?? this.#min, (value) => (this.value = value));
    }

    /** Its value, kept between `min` and `max` and on a `step`. Setting it does not call `onChange`. */
    public get value(): number {
        return this.#value;
    }
    public set value(value: number) {
        const next = this.#snap(value);
        if (next === this.#value) return;
        this.#value = next;
        this.#placeKnob();
    }

    /** @internal */
    public override get parts(): readonly BrioUIPart[] {
        return this.#parts;
    }

    /** @internal */
    public override get isInteractive(): boolean {
        return true;
    }

    /** @internal */
    public override drag(x: number): void {
        const box = this.box;
        const knob = this.#style?.knobSize ?? 0;
        const length = box[2] - knob;
        if (length <= 0) return;
        const ratio = Math.min(1, Math.max(0, (x - box[0] - knob / 2) / length));
        this.#change(this.#min + ratio * (this.#max - this.#min));
    }

    /** @internal */
    public override adjust(dx: number): boolean {
        if (dx === 0) return false;
        const step = this.#step || (this.#max - this.#min) / 10;
        this.#change(this.#value + dx * step);
        return true;
    }

    #change(value: number): void {
        const before = this.#value;
        this.value = value;
        if (this.#value !== before) this.onChange?.(this.#value);
    }

    #snap(value: number): number {
        const min = this.#min;
        const step = this.#step;
        let next = Number.isFinite(value) ? value : min;
        if (step > 0) {
            // The binary error of `count * step` (0.30000000000000004) would show in a label
            next = Number((min + Math.round((next - min) / step) * step).toPrecision(12));
        }
        return Math.min(this.#max, Math.max(min, next));
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const style = { ...host.theme.slider, ...this.#options.style };
        this.#style = style;
        this.#parts = [
            new UIBox(host, style.track),
            new UIBox(host, style.fill),
            new UIBox(host, style.knob),
        ];
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#parts = [];
    }

    /** @internal */
    protected override measureContent(out: Float64Array): void {
        out[0] = 160;
        out[1] = 20;
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        // A slider that cannot be moved looks faded: it has no look of its own for that
        this.#opacity = this.isActive ? opacity : opacity * 0.5;
        const thickness = this.#style?.trackSize ?? 0;
        const [x, y, width, height] = this.box;
        const top = Math.round(y + (height - thickness) / 2);
        this.#parts[0]?.place(x, top, width, thickness, visible, this.#opacity);
        this.#placeKnob();
    }

    #placeKnob(): void {
        const style = this.#style;
        const [, fill, knob] = this.#parts;
        if (!style || !fill || !knob) return;
        const [x, y, width, height] = this.box;
        const { knobSize, trackSize } = style;
        const ratio = (this.#value - this.#min) / (this.#max - this.#min);
        const at = Math.round(ratio * Math.max(0, width - knobSize));
        const top = Math.round(y + (height - trackSize) / 2);
        const shown = this.isShown;
        fill.place(x, top, at + knobSize / 2, trackSize, shown, this.#opacity);
        knob.place(x + at, y, knobSize, height, shown, this.#opacity);
    }
}
