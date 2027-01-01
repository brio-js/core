import type { BrioVirtualInput } from "../../input/BrioVirtualInput";
import type { BrioObject2D } from "../../objects/BrioObject2D";
import type { Vec2 } from "../../math/vec2";
import type { BrioStateBinding } from "../BrioStateStore";
import type { BrioUISides, BrioUITheme } from "./BrioUITheme";

/** Size of a widget along one side: pixels, or `"fill"` for the space that its container has left. */
export type BrioUISize = number | "fill";

/** Place of a widget in a container with the `"free"` layout: a corner, the middle of a side, or the center. */
export type BrioUIAnchor =
    | "top-left"
    | "top"
    | "top-right"
    | "left"
    | "center"
    | "right"
    | "bottom-left"
    | "bottom"
    | "bottom-right";

/** Options of every canvas widget. */
export interface BrioUIWidgetOptions {
    /** Name for `canvas.find()`. */
    readonly name?: string;
    /** Width in pixels, or `"fill"`. As wide as its content when omitted. */
    readonly width?: BrioUISize;
    /** Height in pixels, or `"fill"`. As high as its content when omitted. */
    readonly height?: BrioUISize;
    /**
     * Where it goes in a container with the `"free"` layout, such as the canvas itself. Other layouts place it.
     *
     * @default "top-left"
     */
    readonly anchor?: BrioUIAnchor;
    /** Space kept around it: one number for the four sides, or each one. */
    readonly margin?: number | BrioUISides;
    /**
     * Whether it is shown. A hidden widget takes no space.
     *
     * @default true
     */
    readonly visible?: boolean;
    /**
     * Whether it and the widgets inside it react to the player.
     *
     * @default true
     */
    readonly enabled?: boolean;
    /** Opacity in `[0, 1]`, which multiplies that of the widgets inside it (defaults to `1`). */
    readonly opacity?: number;
    /** Whether a press on it stays in the interface. By default widgets with a box take it, and texts do not. */
    readonly blocksPointer?: boolean;
}

/** A piece of a widget that is drawn, in the order of the tree. @internal */
export interface BrioUIPart {
    depth: number;
    dispose(): void;
}

/** What widgets need from their canvas. @internal */
export interface BrioUIWidgetHost {
    readonly theme: BrioUITheme;
    /** Places every widget again before the next frame. */
    invalidate(): void;
    /** The same, after widgets came or went. */
    restack(): void;
    /** Adds an object to the layer of the canvas. */
    show(object: BrioObject2D): void;
    hide(object: BrioObject2D): void;
    /** Size of a loaded sprite. */
    spriteSize(name: string): Readonly<Vec2> | undefined;
    /** On-screen controls of the game. */
    readonly virtualInput: BrioVirtualInput;
    /** Forgets a widget that left: the focus, the mouse over it, the finger on it. */
    forget(widget: BrioUIWidget): void;
}

const ANCHORS: Readonly<Record<BrioUIAnchor, readonly [number, number]>> = {
    "top-left": [0, 0],
    top: [0.5, 0],
    "top-right": [1, 0],
    left: [0, 0.5],
    center: [0.5, 0.5],
    right: [1, 0.5],
    "bottom-left": [0, 1],
    bottom: [0.5, 1],
    "bottom-right": [1, 1],
};

let unnamed = 0;

function encodeSize(size: BrioUISize | undefined): number {
    return size === "fill" ? Infinity : (size ?? NaN);
}

function decodeSize(size: number): BrioUISize | undefined {
    if (size === Infinity) return "fill";
    return Number.isNaN(size) ? undefined : size;
}

/** Writes `sides` into `out` as left, top, right and bottom. @internal */
export function readSides(sides: number | BrioUISides | undefined, out: Float64Array): void {
    if (typeof sides === "number") {
        out.fill(sides);
        return;
    }
    out[0] = sides?.left ?? 0;
    out[1] = sides?.top ?? 0;
    out[2] = sides?.right ?? 0;
    out[3] = sides?.bottom ?? 0;
}

/** Whether `value` follows a state store. @internal */
export function isBinding<T>(value: T | BrioStateBinding<T>): value is BrioStateBinding<T> {
    return typeof value === "object" && value !== null && "subscribe" in value;
}

/**
 * Base of the canvas widgets: a box in the tree of a `BrioUICanvas`. The widgets are `BrioUIGroup`, `BrioUIPanel`,
 * `BrioUILabel`, `BrioUIImage`, `BrioUIButton`, `BrioUIProgressBar`, `BrioUISlider`, `BrioUIVirtualButton` and
 * `BrioUIVirtualStick`.
 */
export abstract class BrioUIWidget {
    /** Name for `canvas.find()`. */
    public readonly name: string;
    /** The widget it is in. @internal */
    public container: BrioUIWidget | undefined = undefined;
    /** Its canvas, while it is in one. @internal */
    protected host: BrioUIWidgetHost | undefined = undefined;
    /** Left, top, width and height on the screen, in game pixels. @internal */
    public readonly box = new Float64Array(4);
    /** Width and height it asks for. @internal */
    public readonly want = new Float64Array(2);
    /** Space around it: left, top, right, bottom. @internal */
    public readonly sides = new Float64Array(4);
    /** Width and height it was given: pixels, `Infinity` for `"fill"`, `NaN` for that of its content. */
    readonly #size = new Float64Array(2);
    #anchor: BrioUIAnchor;
    #margin: number | BrioUISides;
    #visible: boolean;
    #enabled: boolean;
    #opacity: number = 1;
    readonly #blocks: boolean | undefined;
    #active: boolean = true;
    #shown: boolean = false;
    #hovered: boolean = false;
    #pressed: boolean = false;
    readonly #links: {
        connect(): () => void;
    }[] = [];
    readonly #connected: (() => void)[] = [];

    /** @param options Size, place and state */
    protected constructor(options: BrioUIWidgetOptions) {
        this.name = options.name ?? `widget${++unnamed}`;
        this.#size[0] = encodeSize(options.width);
        this.#size[1] = encodeSize(options.height);
        this.#anchor = options.anchor ?? "top-left";
        this.#margin = options.margin ?? 0;
        readSides(this.#margin, this.sides);
        this.#visible = options.visible ?? true;
        this.#enabled = options.enabled ?? true;
        this.#opacity = Math.min(1, Math.max(0, options.opacity ?? 1));
        this.#blocks = options.blocksPointer;
    }

    // #region --> PROPERTIES

    /** Width in pixels, `"fill"`, or `undefined` for that of its content. */
    public get width(): BrioUISize | undefined {
        return decodeSize(this.#size[0]);
    }
    public set width(value: BrioUISize | undefined) {
        const size = encodeSize(value);
        if (Object.is(size, this.#size[0])) return;
        this.#size[0] = size;
        this.invalidate();
    }

    /** Height in pixels, `"fill"`, or `undefined` for that of its content. */
    public get height(): BrioUISize | undefined {
        return decodeSize(this.#size[1]);
    }
    public set height(value: BrioUISize | undefined) {
        const size = encodeSize(value);
        if (Object.is(size, this.#size[1])) return;
        this.#size[1] = size;
        this.invalidate();
    }

    /** Where it goes in a container with the `"free"` layout. */
    public get anchor(): BrioUIAnchor {
        return this.#anchor;
    }
    public set anchor(value: BrioUIAnchor) {
        if (value === this.#anchor) return;
        this.#anchor = value;
        this.invalidate();
    }

    /** Space kept around it. */
    public get margin(): number | BrioUISides {
        return this.#margin;
    }
    public set margin(value: number | BrioUISides) {
        this.#margin = value;
        readSides(value, this.sides);
        this.invalidate();
    }

    /** Whether it is shown. A hidden widget takes no space. */
    public get visible(): boolean {
        return this.#visible;
    }
    public set visible(value: boolean) {
        if (value === this.#visible) return;
        this.#visible = value;
        this.invalidate();
    }

    /** Whether it and the widgets inside it react to the player. */
    public get enabled(): boolean {
        return this.#enabled;
    }
    public set enabled(value: boolean) {
        if (value === this.#enabled) return;
        this.#enabled = value;
        this.invalidate();
    }

    /** Opacity in `[0, 1]`, which multiplies that of the widgets inside it. */
    public get opacity(): number {
        return this.#opacity;
    }
    public set opacity(value: number) {
        const next = Math.min(1, Math.max(0, value));
        if (next === this.#opacity) return;
        this.#opacity = next;
        this.invalidate();
    }

    /** Place and size on the screen, in game pixels, as of the last frame. */
    public get rect(): { x: number; y: number; width: number; height: number } {
        const [x, y, width, height] = this.box;
        return { x, y, width, height };
    }

    /** Whether the mouse is over it. */
    public get isHovered(): boolean {
        return this.#hovered;
    }

    /** Whether the mouse button or a finger holds it down. */
    public get isPressed(): boolean {
        return this.#pressed;
    }

    /** The widgets inside it. */
    public get children(): readonly BrioUIWidget[] {
        return NO_WIDGETS;
    }

    // #endregion

    // #region --> TREE

    /** What it draws, from back to front. The children come after it. @internal */
    public get parts(): readonly BrioUIPart[] {
        return NO_PARTS;
    }

    /** Enters the tree of a canvas. @internal */
    public mount(host: BrioUIWidgetHost): void {
        this.host = host;
        this.onMount(host);
        for (const link of this.#links) this.#connected.push(link.connect());
        for (const child of this.children) child.mount(host);
    }

    /** Leaves the canvas. @internal */
    public unmount(): void {
        const host = this.host;
        if (!host) return;
        for (const child of this.children) child.unmount();
        for (const disconnect of this.#connected) disconnect();
        this.#connected.length = 0;
        // First, because a control that a finger holds draws itself once more when it is let go
        host.forget(this);
        for (const part of this.parts) part.dispose();
        this.#hovered = this.#pressed = this.#shown = false;
        this.onUnmount();
        this.host = undefined;
    }

    /** Creates its parts. @internal */
    protected abstract onMount(host: BrioUIWidgetHost): void;

    /** Drops its parts, which are already disposed of. @internal */
    protected onUnmount(): void {}

    /** Sets `apply` to `value`, and again whenever its store changes while the widget is in a canvas. @internal */
    protected follow<T>(value: T | BrioStateBinding<T>, apply: (value: T) => void): void {
        if (!isBinding(value)) {
            apply(value);
            return;
        }
        apply(value.get());
        this.#links.push({
            connect: () => {
                apply(value.get());
                return value.subscribe(apply);
            },
        });
    }

    /** @internal */
    protected invalidate(): void {
        this.host?.invalidate();
    }

    // #endregion

    // #region --> LAYOUT

    /** Part of the free space before it along `axis`: `0`, `0.5` or `1`. @internal */
    public anchorAt(axis: 0 | 1): number {
        return ANCHORS[this.#anchor][axis];
    }

    /** Whether it takes the space that its container has left along `axis`. @internal */
    public fills(axis: 0 | 1): boolean {
        return this.#size[axis] === Infinity;
    }

    /** Whether its size along `axis` is given in pixels. @internal */
    public isFixed(axis: 0 | 1): boolean {
        return Number.isFinite(this.#size[axis]);
    }

    /** Finds the size it asks for (`want`). @internal */
    public measure(): void {
        const want = this.want;
        want[0] = want[1] = 0;
        this.measureContent(want);
        for (let axis = 0; axis < 2; axis++) {
            if (this.isFixed(axis === 0 ? 0 : 1)) want[axis] = this.#size[axis];
        }
    }

    /** Writes the size of its content. @internal */
    protected abstract measureContent(out: Float64Array): void;

    /**
     * Takes its place, already in `box`.
     *
     * @internal
     * @param visible Whether the widgets around it are shown
     * @param enabled Whether they are enabled
     * @param opacity Their opacity
     */
    public arrange(visible: boolean, enabled: boolean, opacity: number): void {
        this.#shown = visible && this.#visible;
        this.#active = enabled && this.#enabled;
        const total = opacity * this.#opacity;
        this.place(this.#shown, total);
        this.arrangeChildren(this.#shown, this.#active, total);
    }

    /** Puts its parts in `box`. @internal */
    protected abstract place(visible: boolean, opacity: number): void;

    /** @internal */
    protected arrangeChildren(_visible: boolean, _enabled: boolean, _opacity: number): void {}

    // #endregion

    // #region --> INTERACTION

    /** Whether it and the widgets around it are shown, as of the last layout. @internal */
    public get isShown(): boolean {
        return this.#shown;
    }

    /** Whether it and the widgets around it are enabled, as of the last layout. @internal */
    public get isActive(): boolean {
        return this.#active;
    }

    /** Whether it reacts to a press. @internal */
    public get isInteractive(): boolean {
        return false;
    }

    /** Whether the keyboard and gamepads can focus it. @internal */
    public get isFocusable(): boolean {
        return this.isInteractive;
    }

    /** Whether it has a box that takes presses by default. @internal */
    protected get hasSurface(): boolean {
        return false;
    }

    /** Whether a press on it stays in the interface. @internal */
    public get takesPointer(): boolean {
        return this.#blocks ?? (this.isInteractive || this.hasSurface);
    }

    /** Whether the point is inside its box. @internal */
    public contains(x: number, y: number): boolean {
        const box = this.box;
        return x >= box[0] && y >= box[1] && x < box[0] + box[2] && y < box[1] + box[3];
    }

    /** @internal */
    public setHovered(value: boolean): void {
        if (value === this.#hovered) return;
        this.#hovered = value;
        this.restyle();
    }

    /** @internal */
    public setPressed(value: boolean): void {
        if (value === this.#pressed) return;
        this.#pressed = value;
        this.restyle();
    }

    /** Changes its look after `isHovered`, `isPressed` or `isActive` changed. @internal */
    protected restyle(): void {}

    /** The first pointer went down on it. `drag()` follows. @internal */
    public grab(_x: number, _y: number): void {}

    /** The last pointer that held it left, or it can no longer react. @internal */
    public letGo(): void {}

    /** The first pointer went down on it, or moved while it holds it. @internal */
    public drag(_x: number, _y: number): void {}

    /** A press ended on it, or the accept action ran on it. @internal */
    public activate(): void {}

    /** Takes a focus direction for itself; `false` lets the focus move. @internal */
    public adjust(_dx: number, _dy: number): boolean {
        return false;
    }

    // #endregion
}

const NO_WIDGETS: readonly BrioUIWidget[] = [];
const NO_PARTS: readonly BrioUIPart[] = [];
