import { stickDeflection } from "../../input/stickDeflection";
import { hasTouchScreen, type BrioVirtualControlVisibility } from "../BrioVirtualControls";
import { BrioUIGroup } from "./BrioUIGroup";
import { BrioUILabel } from "./BrioUILabel";
import type { BrioUIVirtualButtonStyle, BrioUIVirtualStickStyle } from "./BrioUITheme";
import {
    BrioUIWidget,
    type BrioUIPart,
    type BrioUIWidgetHost,
    type BrioUIWidgetOptions,
} from "./BrioUIWidget";
import { UIBox } from "./UIBox";

/** Options of `BrioUIVirtualButton` and `BrioUIVirtualStick`. */
export interface BrioUIVirtualControlOptions extends BrioUIWidgetOptions {
    /** Control name that bindings read, as in `{ device: "virtual", control: "jump" }`. */
    readonly control: string;
    /** Radius in pixels (defaults to `36` for a button and `60` for a stick). */
    readonly radius?: number;
    /**
     * `"touch"` (the default): shown only on a device with a touch screen; `"always"`: shown everywhere, to try it with the
     * mouse. `visible` says it directly.
     */
    readonly show?: BrioVirtualControlVisibility;
}

/** Options of `BrioUIVirtualButton`. */
export interface BrioUIVirtualButtonOptions extends BrioUIVirtualControlOptions {
    /** Text on it. */
    readonly label?: string;
    /** Its look. What is left out comes from `virtualButton` of the theme. */
    readonly style?: Partial<BrioUIVirtualButtonStyle>;
}

/** Options of `BrioUIVirtualStick`. */
export interface BrioUIVirtualStickOptions extends BrioUIVirtualControlOptions {
    /** Part of the radius, from the center, that counts as no push (defaults to `0.15`). */
    readonly deadzone?: number;
    /**
     * Whether a touch anywhere in its box brings the stick under the finger. Give it a large box then, such as
     * `width: 320, height: "fill"`.
     *
     * @default false
     */
    readonly floating?: boolean;
    /** Center of the stick at rest, in pixels from the top left corner of its box (defaults to the middle). */
    readonly home?: {
        /** Distance from the left edge. */
        readonly x: number;
        /** Distance from the top edge. */
        readonly y: number;
    };
    /** Its look. What is left out comes from `virtualStick` of the theme. */
    readonly style?: Partial<BrioUIVirtualStickStyle>;
}

function isVisible({ visible, show }: BrioUIVirtualControlOptions): boolean {
    return visible ?? (show === "always" || hasTouchScreen());
}

/**
 * A round button for a finger, drawn in the game: its control of `game.input.virtual` is held while the finger is down, also
 * after it slid off. Use `BrioUIButton` for a button that does something once. `BrioVirtualButton` is the same as an HTML
 * element.
 *
 * @example
 * ```ts
 * const controls = new BrioUICanvas(game, { name: "controls", padding: 24 });
 * controls.add(new BrioUIVirtualButton({ control: "jump", label: "A", anchor: "bottom-right" }));
 * game.input.bind("jump", " ", { device: "virtual", control: "jump" });
 * ```
 */
export class BrioUIVirtualButton extends BrioUIGroup {
    /** Control name that bindings read. */
    public readonly control: string;
    readonly #radius: number;
    readonly #look: Partial<BrioUIVirtualButtonStyle> | undefined;
    readonly #label: BrioUILabel | undefined;
    #style: BrioUIVirtualButtonStyle | undefined = undefined;
    #parts: readonly UIBox[] = [];
    #down: boolean = false;

    /** @param options Control name, size, place and look */
    constructor(options: BrioUIVirtualButtonOptions) {
        const label = options.label ? new BrioUILabel(options.label) : undefined;
        super(
            {
                ...options,
                layout: "row",
                justify: "center",
                align: "center",
                visible: isVisible(options),
            },
            label ? [label] : [],
        );
        this.control = options.control;
        this.#radius = options.radius ?? 36;
        this.#look = options.style;
        this.#label = label;
    }

    /** Whether a finger holds it. */
    public get isDown(): boolean {
        return this.#down;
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
    public override get isFocusable(): boolean {
        return false;
    }

    /** @internal */
    public override grab(): void {
        this.#set(true);
    }

    /** @internal */
    public override letGo(): void {
        this.#set(false);
    }

    #set(down: boolean): void {
        if (down === this.#down) return;
        this.#down = down;
        this.host?.virtualInput.apply(this.control, down, 0, 0);
        this.restyle();
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const base = { ...host.theme.virtualButton, ...this.#look };
        const radius = this.#radius;
        this.#style = {
            ...base,
            normal: { radius, ...base.normal },
            ...(base.pressed ? { pressed: { radius, ...base.pressed } } : {}),
        };
        this.#parts = [new UIBox(host, this.#style.normal)];
        if (this.#label) this.#label.baseStyle = { size: Math.round(radius * 0.7), ...base.text };
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#parts = [];
    }

    /** @internal */
    protected override measureContent(out: Float64Array): void {
        super.measureContent(out);
        out[0] = out[1] = this.#radius * 2;
    }

    /** @internal */
    protected override restyle(): void {
        const style = this.#style;
        const [part] = this.#parts;
        if (style && part) part.style = (this.#down && style.pressed) || style.normal;
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        const [x, y, width, height] = this.box;
        this.restyle();
        this.#parts[0]?.place(x, y, width, height, visible, opacity);
    }
}

/** Radius of the knob, in radii of the stick. */
const KNOB = 0.45;

/**
 * A stick for a finger, drawn in the game: its control of `game.input.virtual` reports the push in `[-1, 1]` on both axes
 * (positive `y` down, as on gamepads). Only the first finger on it steers. `BrioVirtualStick` is the same as an HTML element.
 *
 * @example
 * ```ts
 * // The left part of the screen: the stick comes to where the finger lands
 * controls.add(
 *     new BrioUIVirtualStick({
 *         control: "move",
 *         floating: true,
 *         width: 320,
 *         height: "fill",
 *         home: { x: 90, y: 270 },
 *     }),
 * );
 * game.input.bind("left", "ArrowLeft", { device: "virtual", control: "move", axis: 0, direction: -1 });
 * game.input.bind("right", "ArrowRight", { device: "virtual", control: "move", axis: 0, direction: 1 });
 * ```
 */
export class BrioUIVirtualStick extends BrioUIWidget {
    /** Control name that bindings read. */
    public readonly control: string;
    readonly #radius: number;
    readonly #deadzone: number;
    readonly #floating: boolean;
    readonly #home: BrioUIVirtualStickOptions["home"];
    readonly #look: Partial<BrioUIVirtualStickStyle> | undefined;
    #parts: readonly UIBox[] = [];
    #down: boolean = false;
    #opacity: number = 1;
    /** Push on both axes, then the place of the knob in radii. */
    readonly #push = new Float64Array(4);
    /** Center while a finger holds it, relative to its box. */
    readonly #center = new Float64Array(2);

    /** @param options Control name, size, place, look, and whether it floats */
    constructor(options: BrioUIVirtualStickOptions) {
        super({ ...options, visible: isVisible(options) });
        this.control = options.control;
        this.#radius = options.radius ?? 60;
        this.#deadzone = Math.min(0.95, Math.max(0, options.deadzone ?? 0.15));
        this.#floating = options.floating ?? false;
        this.#home = options.home;
        this.#look = options.style;
    }

    /** Whether a finger holds it. */
    public get isDown(): boolean {
        return this.#down;
    }

    /** Push after the dead zone, each axis in `[-1, 1]` (positive `y` down). */
    public get value(): { x: number; y: number } {
        return { x: this.#push[0], y: this.#push[1] };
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
    public override get isFocusable(): boolean {
        return false;
    }

    /** @internal */
    public override grab(x: number, y: number): void {
        this.#down = true;
        const center = this.#center;
        if (this.#floating) {
            center[0] = x - this.box[0];
            center[1] = y - this.box[1];
        } else this.#rest();
    }

    /** @internal */
    public override drag(x: number, y: number): void {
        if (!this.#down) return;
        const { box } = this;
        const center = this.#center;
        const push = this.#push;
        const radius = this.#radius;
        const dx = (x - box[0] - center[0]) / radius;
        const dy = (y - box[1] - center[1]) / radius;
        stickDeflection(dx, dy, this.#deadzone, push);
        this.host?.virtualInput.apply(this.control, true, push[0], push[1]);
        this.#draw();
    }

    /** @internal */
    public override letGo(): void {
        if (!this.#down) return;
        this.#down = false;
        this.#push.fill(0);
        this.#rest();
        this.host?.virtualInput.apply(this.control, false, 0, 0);
        this.#draw();
    }

    /** Puts the center where it is without a finger. */
    #rest(): void {
        const home = this.#home;
        const box = this.box;
        this.#center[0] = home ? home.x : box[2] / 2;
        this.#center[1] = home ? home.y : box[3] / 2;
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const { base, knob } = { ...host.theme.virtualStick, ...this.#look };
        const radius = this.#radius;
        this.#parts = [
            new UIBox(host, { radius, ...base }),
            new UIBox(host, { radius: radius * KNOB, ...knob }),
        ];
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#parts = [];
    }

    /** @internal */
    protected override measureContent(out: Float64Array): void {
        out[0] = out[1] = this.#radius * 2;
    }

    /** @internal */
    protected override place(_visible: boolean, opacity: number): void {
        this.#opacity = opacity;
        if (!this.#down) this.#rest();
        this.#draw();
    }

    #draw(): void {
        const [base, knob] = this.#parts;
        if (!base || !knob) return;
        const radius = this.#radius;
        const x = this.box[0] + this.#center[0];
        const y = this.box[1] + this.#center[1];
        const shown = this.isShown;
        base.place(x - radius, y - radius, radius * 2, radius * 2, shown, this.#opacity);
        const size = radius * KNOB;
        const atX = x + this.#push[2] * radius;
        const atY = y + this.#push[3] * radius;
        knob.place(atX - size, atY - size, size * 2, size * 2, shown, this.#opacity);
    }
}
