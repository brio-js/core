import { BrioText } from "../../objects/BrioText";
import type { BrioStateBinding } from "../BrioStateStore";
import type { BrioUITextStyle } from "./BrioUITheme";
import {
    BrioUIWidget,
    type BrioUIPart,
    type BrioUIWidgetHost,
    type BrioUIWidgetOptions,
} from "./BrioUIWidget";

/** Options of `BrioUILabel`. */
export interface BrioUILabelOptions extends BrioUIWidgetOptions {
    /** Its look. What is left out comes from `text` of the theme. */
    readonly style?: BrioUITextStyle;
}

/**
 * A text in a canvas interface. With a `width` in pixels it breaks into lines, and in a box higher than the text it
 * goes in the middle.
 *
 * @example
 * ```ts
 * const score = new BrioUILabel(hud.bind("score", (score) => `Score ${score}`), { anchor: "top-right" });
 * ```
 */
export class BrioUILabel extends BrioUIWidget {
    /** What its container changes in the theme, then its own. */
    #base: BrioUITextStyle | undefined = undefined;
    readonly #style: BrioUITextStyle | undefined;
    #text: string = "";
    #color: BrioUITextStyle["color"];
    #object: BrioText | undefined = undefined;
    #parts: readonly BrioUIPart[] = [];

    /**
     * Creates a label.
     *
     * @param text Its text, or a binding to a state store
     * @param options Its look, size and place
     */
    constructor(
        text: string | number | BrioStateBinding<string | number>,
        options: BrioUILabelOptions = {},
    ) {
        super(options);
        this.#style = options.style;
        this.follow(text, (value) => (this.text = value));
    }

    /** Its text; `"\n"` starts a new line. */
    public get text(): string {
        return this.#text;
    }
    public set text(value: string | number) {
        this.#text = String(value);
        const object = this.#object;
        if (!object) return;
        const { x, y } = object.transform.size;
        object.text = this.#text;
        // A counter whose digits have one width does not move anything
        if (object.transform.size.x !== x || object.transform.size.y !== y) this.invalidate();
    }

    /** Its color, instead of the one of its style. */
    public get color(): BrioUITextStyle["color"] {
        return this.#color ?? this.#object?.color;
    }
    public set color(value: BrioUITextStyle["color"]) {
        this.#color = value;
        const color =
            value ?? this.#style?.color ?? this.#base?.color ?? this.host?.theme.text.color;
        if (this.#object && color !== undefined) this.#object.color = color;
    }

    /** Look between the theme and its own style, for the texts of buttons. @internal */
    public set baseStyle(value: BrioUITextStyle | undefined) {
        this.#base = value;
    }

    /** @internal */
    public override get parts(): readonly BrioUIPart[] {
        return this.#parts;
    }

    /** @internal */
    protected override onMount(host: BrioUIWidgetHost): void {
        const object = new BrioText("ui_text", this.#text, {
            ...host.theme.text,
            ...this.#base,
            ...this.#style,
        });
        this.#object = object;
        if (this.#color !== undefined) object.color = this.#color;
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
        const object = this.#object;
        if (!object) return;
        const wrap = typeof this.width === "number" ? this.width : 0;
        if (object.maxWidth !== wrap) object.maxWidth = wrap;
        out[0] = object.transform.size.x;
        out[1] = object.transform.size.y;
    }

    /** @internal */
    protected override place(visible: boolean, opacity: number): void {
        const object = this.#object;
        if (!object) return;
        const transform = object.transform;
        transform.visibility = visible;
        transform.opacity = opacity;
        const [x, y, width, height] = this.box;
        const align = object.align === "center" ? 0.5 : object.align === "right" ? 1 : 0;
        transform.position.x = Math.round(x + (width - transform.size.x) * align);
        transform.position.y = Math.round(y + (height - transform.size.y) / 2);
    }
}
