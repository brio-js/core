import type { NineSliceInsets } from "../../objects/BrioNineSlice";
import type { BrioTextOptions } from "../../objects/BrioText";

/** How the box of a canvas widget looks: an image, or a rectangle drawn in code. */
export interface BrioUIBoxStyle {
    /** Name of the sprite drawn as the box. The colors below are then not used. */
    readonly sprite?: string;
    /** Borders of the sprite that keep their size (see `BrioNineSlice`); without them the image is stretched. */
    readonly insets?: number | NineSliceInsets;
    /** Size of a border on screen for each pixel of its image (defaults to `1`). */
    readonly borderScale?: number;
    /** Color inside. Nothing inside when omitted. */
    readonly fill?: string;
    /** Color of the outline, drawn inside the box. No outline when omitted. */
    readonly stroke?: string;
    /** Width of the outline in pixels (defaults to `1`). */
    readonly strokeWidth?: number;
    /** Radius of round corners (defaults to `0`). */
    readonly radius?: number;
}

/** How the text of a canvas widget looks. */
export type BrioUITextStyle = Pick<
    BrioTextOptions,
    | "font"
    | "size"
    | "weight"
    | "style"
    | "color"
    | "align"
    | "lineHeight"
    | "strokeColor"
    | "strokeWidth"
    | "shadowColor"
    | "shadowBlur"
    | "shadowOffset"
>;

/** Space at each side of a widget, in pixels. A side that is left out has none. */
export interface BrioUISides {
    /** Space at the left. */
    readonly left?: number;
    /** Space above. */
    readonly top?: number;
    /** Space at the right. */
    readonly right?: number;
    /** Space below. */
    readonly bottom?: number;
}

/** How a `BrioUIButton` looks in each state. A state that is left out looks like `normal`. */
export interface BrioUIButtonStyle {
    /** At rest. */
    readonly normal: BrioUIBoxStyle;
    /** Under the mouse. */
    readonly hovered?: BrioUIBoxStyle;
    /** Held down. */
    readonly pressed?: BrioUIBoxStyle;
    /** While it or a widget around it is not `enabled`. */
    readonly disabled?: BrioUIBoxStyle;
    /** Its text. What is left out comes from the `text` of the theme. */
    readonly text?: BrioUITextStyle;
    /** Color of the text while the button is not enabled. */
    readonly disabledTextColor?: BrioUITextStyle["color"];
    /** Space between the box and what is inside. */
    readonly padding?: number | BrioUISides;
}

/** How a `BrioUIProgressBar` looks. */
export interface BrioUIProgressBarStyle {
    /** The whole bar. */
    readonly track: BrioUIBoxStyle;
    /** The part that shows the value. */
    readonly fill: BrioUIBoxStyle;
    /** Space between the track and the fill. */
    readonly padding?: number | BrioUISides;
}

/** How a `BrioUISlider` looks. */
export interface BrioUISliderStyle {
    /** The line that the knob moves on. */
    readonly track: BrioUIBoxStyle;
    /** The part of the line before the knob. */
    readonly fill: BrioUIBoxStyle;
    /** The knob. */
    readonly knob: BrioUIBoxStyle;
    /** Thickness of the line in pixels. */
    readonly trackSize: number;
    /** Width of the knob in pixels. Its height is that of the slider. */
    readonly knobSize: number;
}

/** How a `BrioUIVirtualButton` looks. Its boxes are round unless they say otherwise. */
export interface BrioUIVirtualButtonStyle {
    /** Without a finger on it. */
    readonly normal: BrioUIBoxStyle;
    /** While a finger holds it. Like `normal` when omitted. */
    readonly pressed?: BrioUIBoxStyle;
    /** Its text. What is left out comes from the `text` of the theme, and its size from the radius. */
    readonly text?: BrioUITextStyle;
}

/** How a `BrioUIVirtualStick` looks. Its boxes are round unless they say otherwise. */
export interface BrioUIVirtualStickStyle {
    /** The circle that the knob moves in. */
    readonly base: BrioUIBoxStyle;
    /** The knob. */
    readonly knob: BrioUIBoxStyle;
}

/** Looks of the canvas widgets of a `BrioUICanvas`. A widget changes its own with its `style` option. */
export interface BrioUITheme {
    /** Texts. */
    readonly text: BrioUITextStyle;
    /** Boxes of `BrioUIPanel`. */
    readonly panel: BrioUIBoxStyle;
    /** Space inside `BrioUIPanel`. */
    readonly panelPadding: number | BrioUISides;
    /** Buttons. */
    readonly button: BrioUIButtonStyle;
    /** Progress bars. */
    readonly progressBar: BrioUIProgressBarStyle;
    /** Sliders. */
    readonly slider: BrioUISliderStyle;
    /** On-screen buttons. */
    readonly virtualButton: BrioUIVirtualButtonStyle;
    /** On-screen sticks. */
    readonly virtualStick: BrioUIVirtualStickStyle;
    /** Box drawn around the widget that the keyboard or a gamepad has focused. */
    readonly focus: BrioUIBoxStyle;
}

/** What a `BrioUICanvas` changes in the default theme: whole entries, or some fields of an entry. */
export type BrioUIThemeOptions = {
    readonly [K in keyof BrioUITheme]?: BrioUITheme[K] extends number | BrioUISides
        ? BrioUITheme[K]
        : Partial<BrioUITheme[K]>;
};

/** The look of canvas widgets without a theme: plain dark boxes, with no image to load. */
export const DEFAULT_UI_THEME: BrioUITheme = {
    text: { size: 16, color: "#f1f5f9" },
    panel: { fill: "rgba(15, 23, 42, 0.88)", stroke: "#475569" },
    panelPadding: 12,
    button: {
        normal: { fill: "#334155", stroke: "#64748b" },
        hovered: { fill: "#475569", stroke: "#94a3b8" },
        pressed: { fill: "#1e293b", stroke: "#94a3b8" },
        disabled: { fill: "#1e293b", stroke: "#334155" },
        disabledTextColor: "#64748b",
        padding: { left: 16, top: 6, right: 16, bottom: 6 },
    },
    progressBar: {
        track: { fill: "#1e293b", stroke: "#64748b" },
        fill: { fill: "#22c55e" },
        padding: 2,
    },
    slider: {
        track: { fill: "#1e293b", stroke: "#64748b" },
        fill: { fill: "#38bdf8" },
        knob: { fill: "#f1f5f9", stroke: "#475569" },
        trackSize: 6,
        knobSize: 10,
    },
    virtualButton: {
        normal: {
            fill: "rgba(255, 255, 255, 0.25)",
            stroke: "rgba(255, 255, 255, 0.6)",
            strokeWidth: 2,
        },
        pressed: { fill: "rgba(255, 255, 255, 0.5)", stroke: "#ffffff", strokeWidth: 2 },
        text: { weight: "bold", color: "#ffffff" },
    },
    virtualStick: {
        base: {
            fill: "rgba(255, 255, 255, 0.15)",
            stroke: "rgba(255, 255, 255, 0.5)",
            strokeWidth: 2,
        },
        knob: { fill: "rgba(255, 255, 255, 0.5)" },
    },
    focus: { stroke: "#facc15", strokeWidth: 2 },
};

/**
 * The default theme with the changes of `options`.
 *
 * @internal
 */
export function mergeTheme(options: BrioUIThemeOptions = {}): BrioUITheme {
    const base = DEFAULT_UI_THEME;
    return {
        text: { ...base.text, ...options.text },
        panel: options.panel ?? base.panel,
        panelPadding: options.panelPadding ?? base.panelPadding,
        button: { ...base.button, ...options.button },
        progressBar: { ...base.progressBar, ...options.progressBar },
        slider: { ...base.slider, ...options.slider },
        virtualButton: { ...base.virtualButton, ...options.virtualButton },
        virtualStick: { ...base.virtualStick, ...options.virtualStick },
        focus: options.focus ?? base.focus,
    };
}
