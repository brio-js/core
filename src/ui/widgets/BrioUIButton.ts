import type { BrioStateBinding } from "../BrioStateStore";
import { BrioUIGroup, type BrioUIGroupOptions } from "./BrioUIGroup";
import { BrioUILabel } from "./BrioUILabel";
import type { BrioUIButtonStyle } from "./BrioUITheme";
import {
    readSides,
    type BrioUIPart,
    type BrioUIWidget,
    type BrioUIWidgetHost,
} from "./BrioUIWidget";
import { UIBox } from "./UIBox";

/** Options of `BrioUIButton`. */
export interface BrioUIButtonOptions extends BrioUIGroupOptions {
    /**
     * Runs when the player presses and releases it, or accepts it with a key or a gamepad: at the start of a frame, so
     * it may change the game.
     */
    readonly onClick?: () => void;
    /** Its look. What is left out comes from `button` of the theme. */
    readonly style?: Partial<BrioUIButtonStyle>;
}

/**
 * A button in a canvas interface. Besides its text it may hold other widgets, such as an icon: it is a row.
 *
 * @example
 * ```ts
 * const play = new BrioUIButton("Play", { onClick: () => game.setScene("level") });
 * const buy = new BrioUIButton("Buy", { onClick: buyItem }, [new BrioUIImage("spr_coin")]);
 * ```
 */
export class BrioUIButton extends BrioUIGroup {
    /** Runs when the player activates the button. */
    public onClick: (() => void) | undefined;
    readonly #options: BrioUIButtonOptions;
    readonly #label: BrioUILabel | undefined;
    #style: BrioUIButtonStyle | undefined = undefined;
    #parts: readonly UIBox[] = [];

    /**
     * Creates a button.
     *
     * @param text Its text, or a binding to a state store; `""` for none
     * @param options What it does, its look, size and place
     * @param children Widgets before the text
     */
    constructor(
        text: string | BrioStateBinding<string | number>,
        options: BrioUIButtonOptions = {},
        children: readonly BrioUIWidget[] = [],
    ) {
        super({ layout: "row", justify: "center", align: "center", ...options }, children);
        this.#options = options;
        this.onClick = options.onClick;
        if (text !== "") {
            this.#label = new BrioUILabel(text);
            this.add(this.#label);
        }
    }

    /** Its text. */
    public get text(): string {
        return this.#label?.text ?? "";
    }
    public set text(value: string | number) {
        if (this.#label) this.#label.text = value;
    }

    /** Does what a click does, if it is enabled. */
    public click(): void {
        if (this.enabled) this.onClick?.();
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
    public override activate(): void {
        this.onClick?.();
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const style = { ...host.theme.button, ...this.#options.style };
        this.#style = style;
        readSides(this.#options.padding ?? style.padding, this.padding);
        this.#parts = [new UIBox(host, style.normal)];
        if (this.#label) this.#label.baseStyle = style.text;
    }

    /** @internal */
    protected override onUnmount(): void {
        this.#parts = [];
    }

    /** @internal */
    protected override restyle(): void {
        const style = this.#style;
        if (!style) return;
        const { normal } = style;
        const active = this.isActive;
        const box = !active
            ? style.disabled
            : this.isPressed
              ? style.pressed
              : this.isHovered
                ? style.hovered
                : normal;
        const [part] = this.#parts;
        if (part) part.style = box ?? normal;
        if (this.#label) {
            this.#label.color = active ? undefined : style.disabledTextColor;
        }
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        const box = this.box;
        this.restyle();
        this.#parts[0]?.place(box[0], box[1], box[2], box[3], visible, opacity);
    }
}
