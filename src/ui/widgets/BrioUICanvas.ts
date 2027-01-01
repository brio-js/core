import { BrioLayer } from "../../core/BrioLayer";
import type { BrioScene } from "../../core/BrioScene";
import type { BrioGame } from "../../game/BrioGame";
import type { BrioInputEvent } from "../../input/BrioInputEvents";
import type { BrioVirtualInput } from "../../input/BrioVirtualInput";
import type { BrioObject2D } from "../../objects/BrioObject2D";
import type { Vec2 } from "../../math/vec2";
import type { BrioUISurface } from "../BrioUI";
import { BrioUIGroup } from "./BrioUIGroup";
import {
    mergeTheme,
    type BrioUISides,
    type BrioUITheme,
    type BrioUIThemeOptions,
} from "./BrioUITheme";
import type { BrioUIWidget, BrioUIWidgetHost } from "./BrioUIWidget";
import { UIBox } from "./UIBox";

/** Options of `BrioUICanvas`. */
export interface BrioUICanvasOptions {
    /** Name of the layer it is drawn in, which it creates (defaults to `"ui"`). */
    readonly name?: string;
    /** Order of its layer (defaults to `100`). Above another one, it also takes the pointer first. */
    readonly order?: number;
    /** Scene that owns it: it is shown and reacts while the scene is open, and is removed with it. */
    readonly scene?: BrioScene;
    /** Changes in the default look of its widgets. */
    readonly theme?: BrioUIThemeOptions;
    /** Space between its widgets and the edges of the screen. */
    readonly padding?: number | BrioUISides;
    /**
     * Whether nothing under it gets the pointer or the focus while it is shown, as for a dialog.
     *
     * @default false
     */
    readonly modal?: boolean;
    /**
     * Whether it is shown.
     *
     * @default true
     */
    readonly visible?: boolean;
}

/** A finger or the mouse button that went down on a widget. */
interface Hold {
    readonly widget: BrioUIWidget;
    /** Whether it was the first on the widget: others on it only keep it held. */
    readonly leads: boolean;
    x: number;
    y: number;
}

/** Id of the mouse among the fingers. */
const MOUSE = -1;
/** Seconds after a touch in which browsers report it again as a mouse press at the same place. */
const ECHO_TIME = 0.7;
/** Distance, in pixels, between a touch and its echo. */
const ECHO_DISTANCE = 30;
/** Space between the focused widget and the box around it. */
const FOCUS_GAP = 3;

/**
 * A tree of widgets drawn in the game itself, over its layers: menus, a HUD, a pause screen. Its widgets are in the
 * frames that the game captures, draw on every backend, and react to the mouse, to fingers and, with
 * `game.ui.focusNavigation`, to the keyboard and gamepads. For long texts, forms and readers for the blind, use a DOM root
 * (`game.ui.mount()`).
 *
 * A press on a button, a slider or a panel does not reach `game.mouse`, `game.touch` or the actions of `game.input`.
 * Handlers run at the start of a frame, before the game's code. Nothing reacts while `game.pause()` stops the frames: a pause
 * menu keeps them, with a `game.timeScale` of `0` or a paused scene.
 *
 * @example
 * ```ts
 * const hud = new BrioUICanvas(game, { name: "hud", padding: 16 });
 * hud.add(
 *     new BrioUILabel(state.bind("score"), { anchor: "top-right" }),
 *     new BrioUIProgressBar({ value: state.bind("hp"), max: 100, width: 200 }),
 * );
 * ```
 */
export class BrioUICanvas implements BrioUISurface, BrioUIWidgetHost {
    /** Looks of its widgets. */
    public readonly theme: BrioUITheme;
    /** The layer that holds what it draws. */
    public readonly layer: BrioLayer;
    /** Whether nothing under it gets the pointer or the focus. */
    public readonly isModal: boolean;
    readonly #game: BrioGame;
    readonly #scene: BrioScene | undefined;
    readonly #root: BrioUIGroup;
    readonly #ring: UIBox;
    #visible: boolean;
    #disposed: boolean = false;
    readonly #leaveScene: (() => void) | undefined;

    #dirty: boolean = true;
    #stacked: boolean = false;
    #width: number = 0;
    #height: number = 0;

    #focused: BrioUIWidget | undefined = undefined;
    /** Whether the focus is shown: it is when the keyboard or a gamepad moved it. */
    #ringShown: boolean = false;
    #hovered: BrioUIWidget | undefined = undefined;
    readonly #holds = new Map<number, Hold>();
    /** Mouse position on the screen while the events of a frame are read. */
    readonly #mouse = new Float64Array(2);
    /** Seconds since it was created; end of the last touch, its place, and whether it was on this canvas. */
    #time: number = 0;
    #echoEnd: number = -1;
    readonly #echo = new Float64Array(2);
    #echoOwned: boolean = false;
    /** Focus candidates of one navigation step. */
    readonly #candidates: BrioUIWidget[] = [];

    /**
     * Creates an empty canvas interface over a game. It turns on the mouse and touch input of the game.
     *
     * @param game Game it belongs to
     * @param options Its layer, scene and look
     */
    constructor(game: BrioGame, options: BrioUICanvasOptions = {}) {
        this.#game = game;
        this.#scene = options.scene;
        this.theme = mergeTheme(options.theme);
        this.isModal = options.modal ?? false;
        this.#visible = options.visible ?? true;
        this.layer = new BrioLayer({
            name: options.name ?? "ui",
            order: options.order ?? 100,
            policy: "ui",
            visible: this.#visible,
        });
        this.#root = new BrioUIGroup({
            layout: "free",
            ...(options.padding !== undefined ? { padding: options.padding } : {}),
        });
        this.#ring = new UIBox(this, this.theme.focus);
        this.#root.mount(this);
        if (this.#scene) this.#scene.addLayer(this.layer);
        else game.addLayer(this.layer);
        this.#leaveScene = this.#scene?.onDestroy(() => this.dispose());
        if (!game.input.mouse) game.useMouse();
        if (!game.input.touch) game.useTouch();
        game.ui.addSurface(this);
    }

    // #region --> WIDGETS

    /** Order of its layer. */
    public get order(): number {
        return this.layer.order;
    }

    /** Whether it is shown. A hidden one does not react. */
    public get visible(): boolean {
        return this.#visible;
    }
    public set visible(value: boolean) {
        if (value === this.#visible) return;
        this.#visible = value;
        this.layer.visible = value;
        if (!value) this.#letGo();
    }

    /** The widgets directly in it. */
    public get children(): readonly BrioUIWidget[] {
        return this.#root.children;
    }

    /**
     * Adds widgets, each placed by its `anchor`. Later ones are drawn over earlier ones.
     *
     * @param widgets Widgets that are in no container
     * @returns This canvas
     */
    public add(...widgets: readonly BrioUIWidget[]): this {
        this.#root.add(...widgets);
        return this;
    }

    /**
     * Removes a widget that is directly in it.
     *
     * @param widget Widget to remove
     * @returns Whether it was there
     */
    public remove(widget: BrioUIWidget): boolean {
        return this.#root.remove(widget);
    }

    /** Removes every widget. */
    public clear(): void {
        this.#root.clear();
    }

    /**
     * Finds a widget by its name, at any depth.
     *
     * @param name `name` option of the widget
     * @returns The first one, or `undefined`
     */
    public find(name: string): BrioUIWidget | undefined {
        const visit = (widget: BrioUIWidget): BrioUIWidget | undefined => {
            if (widget.name === name) return widget;
            for (const child of widget.children) {
                const found = visit(child);
                if (found) return found;
            }
            return undefined;
        };
        for (const child of this.#root.children) {
            const found = visit(child);
            if (found) return found;
        }
        return undefined;
    }

    /** Removes it from the game. */
    public dispose(): void {
        if (this.#disposed) return;
        this.#disposed = true;
        this.#root.unmount();
        this.#ring.dispose();
        this.layer.visible = false;
        this.#leaveScene?.();
        this.#game.ui.removeSurface(this);
    }

    // #endregion

    // #region --> FOCUS

    /** Widget that the accept action activates. */
    public get focused(): BrioUIWidget | undefined {
        return this.#focused;
    }

    /**
     * Focuses a button or a slider, so a menu opens with its first entry ready for the keyboard and gamepads.
     *
     * @param widget Widget to focus, or `undefined` for none
     */
    public focus(widget: BrioUIWidget | undefined): void {
        if (widget && !widget.isFocusable) return;
        this.#setFocus(widget, widget !== undefined);
    }

    #setFocus(widget: BrioUIWidget | undefined, ring: boolean): void {
        this.#focused = widget;
        this.#ringShown = ring;
        this.#dirty = true;
    }

    /** @internal */
    public get takesFocus(): boolean {
        return this.#isOpen() && hasFocusable(this.#root);
    }

    /** @internal */
    public navigate(dx: number, dy: number): void {
        const current = this.#focused;
        const isUsable = current !== undefined && canFocus(current);
        if (isUsable && this.#ringShown && current.adjust(dx, dy)) return;
        const candidates = this.#candidates;
        candidates.length = 0;
        collectFocusable(this.#root, candidates);
        if (candidates.length === 0) return;
        if (!isUsable) {
            this.#setFocus(candidates[0], true);
            return;
        }
        const from = current.box;
        const cx = from[0] + from[2] / 2;
        const cy = from[1] + from[3] / 2;
        let best: BrioUIWidget | undefined;
        let bestScore = Infinity;
        for (const widget of candidates) {
            if (widget === current) continue;
            const ox = widget.box[0] + widget.box[2] / 2 - cx;
            const oy = widget.box[1] + widget.box[3] / 2 - cy;
            const along = ox * dx + oy * dy;
            if (along <= 0.5) continue;
            // What is not in line with the current one counts double. A short slider below a wide button is in line with it,
            // though its center is not: centers only decide between two that are
            const isAcross = dx === 0;
            const sideways = Math.abs(isAcross ? ox : oy);
            const reach = isAcross ? (from[2] + widget.box[2]) / 2 : (from[3] + widget.box[3]) / 2;
            const score = along + 2 * Math.max(0, sideways - reach) + 0.1 * sideways;
            if (score < bestScore) {
                bestScore = score;
                best = widget;
            }
        }
        this.#setFocus(best ?? current, true);
    }

    /** @internal */
    public accept(): void {
        const widget = this.#focused;
        if (widget && canFocus(widget)) widget.activate();
    }

    // #endregion

    // #region --> POINTERS

    /** Whether the mouse or a finger is on one of its widgets, for a game that aims with the mouse. */
    public get hasPointer(): boolean {
        return this.#hovered !== undefined || this.#holds.size > 0;
    }

    /** @internal */
    public beginFrame(
        events: (BrioInputEvent | undefined)[],
        deltaTime: number,
        covered: boolean,
    ): boolean {
        this.#time += deltaTime;
        const open = this.#isOpen();
        if (!open && this.#holds.size > 0) this.#letGo();
        // Widgets created since the last frame have no place yet
        if (open) this.layout();
        for (let i = 0; i < events.length; i++) {
            const event = events[i];
            if (event && this.#handle(event, open)) events[i] = undefined;
        }
        const input = this.#game.input;
        const mouse = this.#mouse;
        const position = input.mouse?.position;
        if (position) {
            mouse[0] = position.x;
            mouse[1] = position.y;
        }
        // The browser says nothing of a press that ended while the page was hidden
        if (this.#holds.size > 0) this.#holds.forEach(this.#dropLost);
        const isTouch = this.#time < this.#echoEnd && this.#isEcho(mouse[0], mouse[1]);
        const under = open && !covered && !isTouch ? this.#hit(mouse[0], mouse[1]) : undefined;
        if (under !== this.#hovered) {
            this.#hovered?.setHovered(false);
            this.#hovered = under;
            under?.setHovered(true);
        }
        return under !== undefined || (open && this.isModal);
    }

    readonly #dropLost = (hold: Hold, id: number): void => {
        const { mouse, touch } = this.#game.input;
        const isHeld = id === MOUSE ? mouse?.isHeld(0) : touch?.isHeld(id);
        // A control that was hidden or disabled under the finger would stay down
        if (isHeld && canReact(hold.widget)) return;
        this.#end(id, hold.widget);
    };

    #isHeld(widget: BrioUIWidget): boolean {
        for (const hold of this.#holds.values()) if (hold.widget === widget) return true;
        return false;
    }

    /** Takes a pointer from the widget it held. */
    #end(id: number, widget: BrioUIWidget): void {
        this.#holds.delete(id);
        if (this.#isHeld(widget)) return;
        widget.setPressed(false);
        widget.letGo();
    }

    /** Reads one event; `true` when it stays in this canvas. */
    #handle(event: BrioInputEvent, open: boolean): boolean {
        const mouse = this.#mouse;
        if (event.device === "touch") {
            const { id, x, y } = event;
            if (event.type === "start") {
                if (!open || !this.#press(id, x, y)) return false;
                this.#game.input.touch?.claim(id);
                return true;
            }
            const hold = this.#holds.get(id);
            if (event.type === "move") {
                if (hold) this.#move(hold, x, y);
                return false;
            }
            this.#echoEnd = this.#time + ECHO_TIME;
            this.#echo[0] = x;
            this.#echo[1] = y;
            this.#echoOwned = hold !== undefined;
            if (hold) this.#release(id, hold);
            return false;
        }
        if (event.device !== "mouse") return false;
        if (event.type === "move") {
            mouse[0] = event.x;
            mouse[1] = event.y;
            const hold = this.#holds.get(MOUSE);
            if (hold) this.#move(hold, event.x, event.y);
            return false;
        }
        if (event.type === "down") {
            const [x, y] = mouse;
            const claimed = this.#isEcho(x, y)
                ? this.#echoOwned || (open && (this.isModal || this.#hit(x, y) !== undefined))
                : open && (event.button === 0 ? this.#press(MOUSE, x, y) : this.#covers(x, y));
            if (claimed) this.#game.input.mouse?.claim(event.button);
            return claimed;
        }
        if (event.type === "up" && event.button === 0) {
            const hold = this.#holds.get(MOUSE);
            if (hold) this.#release(MOUSE, hold);
        }
        return false;
    }

    /** Whether a mouse press at this place is a touch told twice. */
    #isEcho(x: number, y: number): boolean {
        if (this.#time > this.#echoEnd) return false;
        const [ex, ey] = this.#echo;
        return Math.abs(x - ex) < ECHO_DISTANCE && Math.abs(y - ey) < ECHO_DISTANCE;
    }

    #covers(x: number, y: number): boolean {
        return this.isModal || this.#hit(x, y) !== undefined;
    }

    /** A finger or the left button went down; `true` when the game must not see it. */
    #press(id: number, x: number, y: number): boolean {
        const widget = this.#hit(x, y);
        if (!widget) return this.isModal;
        // A panel or a disabled button only keeps the press from the game
        if (widget.isInteractive && widget.isActive) {
            const leads = !this.#isHeld(widget);
            this.#holds.set(id, { widget, leads, x, y });
            if (widget.isFocusable) this.#setFocus(widget, false);
            widget.setPressed(true);
            if (leads) {
                widget.grab(x, y);
                widget.drag(x, y);
            }
        }
        return true;
    }

    #move(hold: Hold, x: number, y: number): void {
        hold.x = x;
        hold.y = y;
        if (!hold.leads) return;
        hold.widget.setPressed(hold.widget.contains(x, y));
        hold.widget.drag(x, y);
    }

    #release(id: number, hold: Hold): void {
        const { widget, x, y } = hold;
        this.#end(id, widget);
        if (canReact(widget) && widget.contains(x, y)) widget.activate();
    }

    /** Ends what the pointers do, without a click. */
    #letGo(): void {
        this.#holds.forEach((hold, id) => this.#end(id, hold.widget));
        this.#hovered?.setHovered(false);
        this.#hovered = undefined;
    }

    /** Widget on top at this place, among those that take the pointer. */
    #hit(x: number, y: number): BrioUIWidget | undefined {
        return hitTest(this.#root, x, y);
    }

    #isOpen(): boolean {
        return this.#visible && (!this.#scene || this.#game.scenes.open.includes(this.#scene));
    }

    // #endregion

    // #region --> LAYOUT

    /** @internal */
    public layout(): void {
        const game = this.#game;
        if (game.width !== this.#width || game.height !== this.#height) {
            this.#width = game.width;
            this.#height = game.height;
            this.#dirty = true;
        }
        if (!this.#dirty || !this.#visible) return;
        if (!this.#stacked) {
            this.#stacked = true;
            this.#ring.depth = stack(this.#root, 0);
        }
        const root = this.#root;
        root.measure();
        root.box[2] = this.#width;
        root.box[3] = this.#height;
        root.arrange(true, true, 1);
        const focused = this.#focused;
        const shown = focused !== undefined && this.#ringShown && canFocus(focused);
        if (focused) {
            const [x, y, width, height] = focused.box;
            this.#ring.place(
                x - FOCUS_GAP,
                y - FOCUS_GAP,
                width + FOCUS_GAP * 2,
                height + FOCUS_GAP * 2,
                shown,
                1,
            );
        } else this.#ring.place(0, 0, 0, 0, false, 1);
        // What placing the widgets changed in them does not ask for another round
        this.#dirty = false;
    }

    /** @internal */
    public invalidate(): void {
        this.#dirty = true;
    }

    /** @internal */
    public restack(): void {
        this.#stacked = false;
        this.#dirty = true;
    }

    /** @internal */
    public show(object: BrioObject2D): void {
        this.layer.addObject(object);
    }

    /** @internal */
    public hide(object: BrioObject2D): void {
        this.layer.removeObject(object);
    }

    /** @internal */
    public spriteSize(name: string): Readonly<Vec2> | undefined {
        return this.#game.loadedGameSprites.get(name)?.size;
    }

    /** @internal */
    public get virtualInput(): BrioVirtualInput {
        return this.#game.input.virtual;
    }

    /** @internal */
    public forget(widget: BrioUIWidget): void {
        if (this.#focused === widget) this.#setFocus(undefined, false);
        if (this.#hovered === widget) this.#hovered = undefined;
        this.#holds.forEach((hold, id) => {
            if (hold.widget === widget) this.#end(id, widget);
        });
    }

    // #endregion
}

/** Numbers what the widgets draw, from back to front. */
function stack(widget: BrioUIWidget, depth: number): number {
    for (const part of widget.parts) part.depth = depth++;
    for (const child of widget.children) depth = stack(child, depth);
    return depth;
}

function canReact(widget: BrioUIWidget): boolean {
    return widget.isInteractive && widget.isShown && widget.isActive;
}

function canFocus(widget: BrioUIWidget): boolean {
    return widget.isFocusable && canReact(widget);
}

function hasFocusable(widget: BrioUIWidget): boolean {
    if (canFocus(widget)) return true;
    const children = widget.children;
    for (let i = 0; i < children.length; i++) if (hasFocusable(children[i])) return true;
    return false;
}

function collectFocusable(widget: BrioUIWidget, out: BrioUIWidget[]): void {
    if (canFocus(widget)) out.push(widget);
    for (const child of widget.children) collectFocusable(child, out);
}

function hitTest(widget: BrioUIWidget, x: number, y: number): BrioUIWidget | undefined {
    if (!widget.isShown) return undefined;
    // The label of a button takes no pointer, so the button behind it is found
    const children = widget.children;
    for (let i = children.length - 1; i >= 0; i--) {
        const found = hitTest(children[i], x, y);
        if (found) return found;
    }
    return widget.takesPointer && widget.contains(x, y) ? widget : undefined;
}
