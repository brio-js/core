import type { BrioInputListener, BrioTouchInputEvent } from "./BrioInputEvents";
import { Vec2 } from "../math/vec2";
import { InputLogicalSize, mapClientToTarget } from "./InputSpace";

/**
 * Represents a single active touch contact point on the screen.
 */
export interface TouchPoint {
    /** Unique touch identifier from `Touch.identifier`. */
    id: number;
    /** Current X position in canvas/element pixels. */
    x: number;
    /** Current Y position in canvas/element pixels. */
    y: number;
    /** Initial X position where this touch started. */
    startX: number;
    /** Initial Y position where this touch started. */
    startY: number;
}

/**
 * Multi-touch input controller (`BrioTouch`) for Web Mobile and Capacitor environments.
 * Tracks active `TouchPoint` contacts, primary touch coordinates, and touch count. Active contacts are
 * cleared when the window loses focus or the page is hidden. On a canvas, positions are canvas pixels: the
 * backing store size by default, or `logicalSize` when set (HiDPI canvases).
 *
 * @example
 * ```ts
 * const touch = new BrioTouch(canvas);
 * if (touch.isTouching) {
 *     player.transform.position.x = touch.primaryPosition.x;
 * }
 * ```
 */
export class BrioTouch {
    /** Attached controller per event target, so a second controller on the same target replaces the first. */
    static #activeByTarget: WeakMap<HTMLElement | Window, BrioTouch> = new WeakMap();

    readonly #target: HTMLElement | Window;
    readonly #touches = new Map<number, TouchPoint>();
    readonly #mapped: { x: number; y: number } = { x: 0, y: 0 };
    #attached: boolean = false;
    /** Touches that started since the last `endFrame()` (kept even when they already ended). */
    readonly #started = new Set<number>();
    /** Touches that ended since the last `endFrame()`. */
    readonly #ended = new Set<number>();
    /** Touches that landed on a canvas widget and are still down: the game does not see them. */
    readonly #claimed = new Map<number, TouchPoint>();
    #logicalSize: InputLogicalSize | undefined = undefined;

    #inputListener?: BrioInputListener;
    readonly #onTouchStart: (e: TouchEvent) => void;
    readonly #onTouchMove: (e: TouchEvent) => void;
    readonly #onTouchEnd: (e: TouchEvent) => void;
    readonly #onBlur: () => void;
    readonly #onVisibilityChange: () => void;

    /**
     * Creates a new `BrioTouch` controller bound to `target` and attaches its listeners. If another controller
     * is attached to the same `target`, that controller is detached first, so creating a second controller for
     * the same canvas never doubles the listeners.
     *
     * @param target Target DOM element or `window` (defaults to `window`)
     * @param logicalSize Optional logical coordinate space for canvas positions (see `logicalSize`)
     */
    constructor(target: HTMLElement | Window = window, logicalSize?: InputLogicalSize) {
        this.#target = target;
        this.#logicalSize = logicalSize;

        this.#onTouchStart = (e: TouchEvent) => {
            const pt = this.#mapped;
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                mapClientToTarget(this.#target, this.#logicalSize, t.clientX, t.clientY, pt);
                this.#apply("start", t.identifier, pt.x, pt.y);
            }
        };

        this.#onTouchMove = (e: TouchEvent) => {
            const pt = this.#mapped;
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                mapClientToTarget(this.#target, this.#logicalSize, t.clientX, t.clientY, pt);
                this.#apply("move", t.identifier, pt.x, pt.y);
            }
        };

        this.#onTouchEnd = (e: TouchEvent) => {
            for (let i = 0; i < e.changedTouches.length; i++) {
                const t = e.changedTouches[i];
                const existing = this.#claimed.get(t.identifier) ?? this.#touches.get(t.identifier);
                this.#apply("end", t.identifier, existing?.x ?? 0, existing?.y ?? 0);
            }
        };

        this.#onBlur = () => {
            this.releaseAll();
        };

        this.#onVisibilityChange = () => {
            if (typeof document !== "undefined" && document.visibilityState === "hidden") {
                this.releaseAll();
            }
        };

        this.attach();
    }

    /** Whether this controller currently has its DOM listeners attached. */
    public get isAttached(): boolean {
        return this.#attached;
    }

    /**
     * Logical coordinate space for canvas positions. When set, client coordinates are scaled by
     * `logicalSize.width / rect.width` (and height) instead of the canvas backing store size, so a HiDPI
     * canvas still reports touches in game pixels. It is read on every event, so pass a live object (such as
     * the game) rather than a copy of its numbers.
     *
     * @default undefined (backing store `canvas.width` / `canvas.height`)
     * @example
     * ```ts
     * game.touch.logicalSize = game;
     * ```
     */
    public get logicalSize(): InputLogicalSize | undefined {
        return this.#logicalSize;
    }
    public set logicalSize(value: InputLogicalSize | undefined) {
        this.#logicalSize = value;
    }

    /**
     * Attaches the DOM listeners. Idempotent: calling it while attached does nothing. Any other controller
     * attached to the same target is detached first.
     *
     * @example
     * ```ts
     * game.touch.detach();
     * game.touch.attach();
     * ```
     */
    public attach(): void {
        if (this.#attached) return;
        const previous = BrioTouch.#activeByTarget.get(this.#target);
        if (previous && previous !== this) previous.detach();

        this.#target.addEventListener("touchstart", this.#onTouchStart as EventListener, {
            passive: true,
        });
        this.#target.addEventListener("touchmove", this.#onTouchMove as EventListener, {
            passive: true,
        });
        window.addEventListener("touchend", this.#onTouchEnd, { passive: true });
        window.addEventListener("touchcancel", this.#onTouchEnd, { passive: true });
        window.addEventListener("blur", this.#onBlur);
        if (typeof document !== "undefined") {
            document.addEventListener("visibilitychange", this.#onVisibilityChange);
        }
        this.#attached = true;
        BrioTouch.#activeByTarget.set(this.#target, this);
    }

    /**
     * Clears every active touch contact, as if all fingers were lifted. Called automatically on window
     * `blur` and when the page becomes hidden.
     *
     * @example
     * ```ts
     * game.touch.releaseAll();
     * ```
     */
    public releaseAll(): void {
        this.#touches.clear();
        this.#claimed.clear();
    }

    /**
     * Whether a touch started during the current frame. Latched until `endFrame()`, so a tap shorter than one frame
     * (start and end between two frames) is still reported once.
     */
    public get isPressed(): boolean {
        return this.#started.size > 0;
    }

    /** Whether a touch ended during the current frame (latched like `isPressed`). */
    public get isReleased(): boolean {
        return this.#ended.size > 0;
    }

    /**
     * Consumes the latched `isPressed` and `isReleased` edges. Must run once per frame after game code; `BrioGame`
     * does it.
     *
     * @example
     * ```ts
     * touch.endFrame(); // at the end of a custom frame loop
     * ```
     */
    public endFrame(): void {
        this.#started.clear();
        this.#ended.clear();
    }

    /**
     * Hides the touch `id` from the game until it ends: it landed on a canvas widget.
     *
     * @internal
     */
    public claim(id: number): void {
        this.#started.delete(id);
        this.#ended.delete(id);
        const touch = this.#touches.get(id);
        if (!touch) return;
        this.#touches.delete(id);
        this.#claimed.set(id, touch);
    }

    /** Whether the touch `id` is down, claimed or not. @internal */
    public isHeld(id: number): boolean {
        return this.#touches.has(id) || this.#claimed.has(id);
    }

    /** Indicates whether at least one finger is currently touching the screen. */
    public get isTouching(): boolean {
        return this.#touches.size > 0;
    }

    /** Number of simultaneous active touch contacts. */
    public get touchCount(): number {
        return this.#touches.size;
    }

    /** Array of all active `TouchPoint` contacts. */
    public get touches(): TouchPoint[] {
        return Array.from(this.#touches.values());
    }

    /** Position `{ x, y }` of the first active touch contact, or `{ x: 0, y: 0 }` if none. */
    public get primaryPosition(): Vec2 {
        const first = this.#touches.values().next().value as TouchPoint | undefined;
        return first ? { x: first.x, y: first.y } : { x: 0, y: 0 };
    }

    /**
     * Same as `detach()`.
     *
     * @deprecated Use `detach()`, the counterpart of `attach()` and `isAttached`; `removeListener()` reads like
     * removing one event listener and will be removed before 1.0.
     */
    public removeListener(): void {
        this.detach();
    }

    /**
     * Detaches all touch event listeners. Idempotent.
     *
     * @example
     * ```ts
     * game.touch.detach();
     * ```
     */
    public detach(): void {
        if (!this.#attached) return;
        this.#target.removeEventListener("touchstart", this.#onTouchStart as EventListener);
        this.#target.removeEventListener("touchmove", this.#onTouchMove as EventListener);
        window.removeEventListener("touchend", this.#onTouchEnd);
        window.removeEventListener("touchcancel", this.#onTouchEnd);
        window.removeEventListener("blur", this.#onBlur);
        if (typeof document !== "undefined") {
            document.removeEventListener("visibilitychange", this.#onVisibilityChange);
        }
        this.#attached = false;
        if (BrioTouch.#activeByTarget.get(this.#target) === this) {
            BrioTouch.#activeByTarget.delete(this.#target);
        }
    }

    /**
     * Applies a touch event without a DOM event, exactly as a real one would, at a logical position (the space of
     * `touches`). `game.input.inject()` and replays use it.
     *
     * @param event Touch event to apply
     * @example
     * ```ts
     * game.touch.inject({ device: "touch", type: "start", id: 1, x: 40, y: 300 });
     * ```
     */
    public inject(event: BrioTouchInputEvent): void {
        this.#apply(event.type, event.id, event.x, event.y);
    }

    /**
     * Receives every touch event this controller applies (DOM or injected), for input recording.
     *
     * @internal
     */
    public set inputListener(listener: BrioInputListener | undefined) {
        this.#inputListener = listener;
    }

    #apply(type: "start" | "move" | "end", id: number, x: number, y: number): void {
        this.#inputListener?.({ device: "touch", type, id, x, y });
        if (type === "end") {
            if (!this.#claimed.delete(id) && this.#touches.delete(id)) this.#ended.add(id);
            return;
        }
        if (type === "start") this.#claimed.delete(id);
        const existing = this.#claimed.get(id) ?? this.#touches.get(id);
        if (existing === undefined) this.#started.add(id);
        if (existing && type === "move") {
            existing.x = x;
            existing.y = y;
        } else {
            this.#touches.set(id, { id, x, y, startX: x, startY: y });
        }
    }
}
