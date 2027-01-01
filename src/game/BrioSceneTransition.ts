import type { BrioMaterial } from "../assets/BrioMaterial";
import type { CSSColor } from "../tools/base_types";
import { Outcome, type BrioSceneLoad } from "./BrioSceneLoad";
import { createDissolveMaterial } from "./dissolveMaterial";

/** Way a transition moves across the canvas. */
export type SceneTransitionDirection = "left" | "right" | "up" | "down";

/** What a transition draws, for a `draw` function of your own. */
export interface SceneTransitionFrame {
    /** How much of the canvas is covered: from `0`, nothing, to `1`, all of it. */
    readonly cover: number;
    /** Whether the cover is going away. */
    readonly revealing: boolean;
    /** Width of the canvas in logical pixels. */
    readonly width: number;
    /** Height of the canvas in logical pixels. */
    readonly height: number;
}

/** Options of `game.scenes.transition()`. */
export interface BrioSceneTransitionOptions {
    /**
     * What covers the canvas: `"fade"` (the default), `"wipe"`, an edge that crosses the canvas, or `"iris"`, a circle
     * that closes, or `"dissolve"`, which covers it in patches. A function draws its own, over everything else on the canvas; at
     * `cover` `1` it must hide all of it.
     *
     * A `BrioMaterial` draws it with a shader: one with `domain: "canvas"`, over the whole canvas. Its hook may declare the
     * parameters `uCover`, which goes from 0 to 1 and back, and `uRevealing`, 1 while the cover goes away; the transition sets
     * both. At `uCover` 1 the color must be opaque. `"dissolve"` and materials need the GPU 2D renderer, and fade without it.
     */
    readonly type?: "fade" | "wipe" | "iris" | "dissolve" | BrioMaterial | SceneTransitionDraw;
    /** Seconds to cover the canvas, and again to uncover it (defaults to `0.5`). */
    readonly duration?: number;
    /** Color of the cover (defaults to `"#000000"`). */
    readonly color?: CSSColor;
    /** Where the edge of a `"wipe"` goes (defaults to `"right"`). */
    readonly direction?: SceneTransitionDirection;
    /** Center of an `"iris"`, as a part of the canvas (defaults to its middle, `{ x: 0.5, y: 0.5 }`). */
    readonly center?: Readonly<{ x: number; y: number }>;
    /**
     * Name of a loaded sprite, stretched over the canvas. For `"dissolve"`, its dark parts are covered first and its white ones
     * last, in place of the patches: a gradient, a spiral, a drawing. The shader of a `BrioMaterial` gets it as its image.
     */
    readonly image?: string;
    /** Width of the edge of a `"dissolve"`, from `0`, sharp, to `1` (defaults to `0.1`). */
    readonly softness?: number;
    /**
     * Scene to show when the new one is still loading once the canvas is covered. It is opened on top, with a transition of
     * its own, until the load ends. Load its assets early, for example with `game.scenes.load(name, { activate: false })`.
     */
    readonly loading?: string;
    /** Whether the actions of `game.input` report nothing until the new scene shows (defaults to `true`). */
    readonly blockInput?: boolean;
}

/** Draws the cover of a transition on the canvas. */
export type SceneTransitionDraw = (
    ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
    frame: SceneTransitionFrame,
) => void;

/**
 * Where a transition is: it covers the old scene, waits for the new one, perhaps showing the loading scene, and reveals
 * the new one.
 */
export type SceneTransitionPhase = "covering" | "waiting" | "loading" | "revealing" | "done";

/** Steps of a transition; the loading scene has a reveal and a cover of its own. */
type Step = "cover" | "wait" | "reveal-loading" | "loading" | "cover-loading" | "reveal" | "done";

const PHASES: Readonly<Record<Step, SceneTransitionPhase>> = {
    cover: "covering",
    wait: "waiting",
    "reveal-loading": "loading",
    loading: "loading",
    "cover-loading": "loading",
    reveal: "revealing",
    done: "done",
};

/** What a transition asks of the scene manager. @internal */
export interface SceneTransitionHost {
    /** Opens the loading scene on top. */
    push(name: string): BrioSceneLoad;
    /** Closes it. */
    pop(): void;
}

type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Draws covers with a shader. @internal */
export interface SceneCoverPainter {
    /**
     * Covers the canvas with `material` over the sprite named `image`.
     *
     * @returns `false` when it cannot, and nothing was drawn
     */
    drawCover(
        width: number,
        height: number,
        material: BrioMaterial,
        image: string | undefined,
    ): boolean;
}

/**
 * A change of scene behind a cover, returned by `game.scenes.transition()`. Its time is the time of the game loop, so
 * it advances with `game.step()` in a test.
 *
 * @example
 * ```ts
 * const change = game.scenes.transition("level_2", { type: "iris", duration: 0.4 });
 * change.load.onProgress((progress) => bar.setValue(progress));
 * await change.done;
 * ```
 */
export class BrioSceneTransition {
    /** Load of the new scene. */
    public readonly load: BrioSceneLoad;
    readonly #host: SceneTransitionHost;
    readonly #options: BrioSceneTransitionOptions;
    readonly #duration: number;
    readonly #outcome = new Outcome();
    readonly #frame = { cover: 0, revealing: false, width: 0, height: 0 };
    #step: Step = "cover";
    #cover: number = 0;
    #loadingScene: BrioSceneLoad | undefined = undefined;
    /** What draws the cover, when a shader does. */
    readonly #material: BrioMaterial | undefined;

    /** @internal Created by `game.scenes.transition()`. */
    public constructor(
        load: BrioSceneLoad,
        host: SceneTransitionHost,
        options: BrioSceneTransitionOptions,
        cover: number,
    ) {
        this.load = load;
        this.#host = host;
        this.#options = options;
        const duration = options.duration ?? 0.5;
        this.#duration = duration > 0 ? duration : 0;
        this.#cover = cover;
        const { type, image } = options;
        if (typeof type === "object") this.#material = type;
        else if (type === "dissolve") {
            const { color = "#000000", softness = 0.1 } = options;
            this.#material = createDissolveMaterial(color, softness, image !== undefined);
        }
    }

    /** What the transition is doing. */
    public get phase(): SceneTransitionPhase {
        return PHASES[this.#step];
    }

    /** How much of the canvas is covered, from `0` to `1`. */
    public get cover(): number {
        return this.#cover;
    }

    /**
     * Resolves when nothing is covered any more: with `true` when the new scene is open, with `false` when another change
     * of scene took its place. Rejects when the scene could not be loaded; the old one is then shown again.
     */
    public get done(): Promise<boolean> {
        return this.#outcome.promise;
    }

    /** Whether the actions of the player are held back. @internal */
    public get blocksInput(): boolean {
        return this.#step !== "done" && this.#options.blockInput !== false;
    }

    /** Moves on by `deltaTime` seconds. @internal */
    public advance(deltaTime: number): void {
        const change = this.#duration > 0 ? deltaTime / this.#duration : 1;
        const { load } = this;
        // The load ended early, by failing or by giving way to another one: nothing is worth hiding
        const lost = load.status === "cancelled" || load.status === "failed";
        if (lost && this.#step !== "reveal" && this.#step !== "done") {
            this.#closeLoading();
            this.#step = "reveal";
        }
        switch (this.#step) {
            case "cover":
                if (this.#moveCover(change)) this.#covered();
                break;
            case "wait":
                this.#wait();
                break;
            case "reveal-loading":
                if (this.#moveCover(-change)) this.#step = "loading";
                break;
            case "loading":
                if (load.status === "ready") this.#step = "cover-loading";
                break;
            case "cover-loading":
                if (this.#moveCover(change)) {
                    // The new scene takes the place of the loading one, which kept the old one still until now
                    load.allowActivation();
                    this.#step = "wait";
                }
                break;
            case "reveal":
                if (this.#moveCover(-change)) this.finish();
                break;
            case "done":
        }
    }

    /** Ends the transition as it is. @internal */
    public finish(): void {
        if (this.#step === "done") return;
        this.#closeLoading();
        this.#step = "done";
        this.#cover = 0;
        const { load } = this;
        if (load.error) this.#outcome.fail(load.error);
        else this.#outcome.settle(load.status === "open");
    }

    /** Draws the cover on `ctx`, in logical pixels. @internal */
    public draw(ctx: Context, width: number, height: number, painter: SceneCoverPainter): void {
        const cover = this.#cover;
        if (cover <= 0) return;
        const { type = "fade", color = "#000000" } = this.#options;
        const revealing = this.#step === "reveal" || this.#step === "reveal-loading";
        const material = this.#material;
        if (material) {
            material.parameters.uCover = cover;
            material.parameters.uRevealing = revealing ? 1 : 0;
            if (painter.drawCover(width, height, material, this.#options.image)) return;
        }
        ctx.save();
        ctx.fillStyle = color;
        if (typeof type === "function") {
            const frame = this.#frame;
            frame.cover = cover;
            frame.revealing = revealing;
            frame.width = width;
            frame.height = height;
            type(ctx, frame);
        } else if (cover >= 1) ctx.fillRect(0, 0, width, height);
        else if (type === "wipe") this.#drawWipe(ctx, width, height, revealing);
        else if (type === "iris") this.#drawIris(ctx, width, height);
        else {
            ctx.globalAlpha = cover;
            ctx.fillRect(0, 0, width, height);
        }
        ctx.restore();
    }

    /** The edge goes on in the same direction when it uncovers. */
    #drawWipe(ctx: Context, width: number, height: number, revealing: boolean): void {
        const { direction = "right" } = this.#options;
        const forward = direction === "right" || direction === "down";
        const horizontal = direction === "right" || direction === "left";
        const size = (horizontal ? width : height) * this.#cover;
        const start = forward === revealing ? (horizontal ? width : height) - size : 0;
        if (horizontal) ctx.fillRect(start, 0, size, height);
        else ctx.fillRect(0, start, width, size);
    }

    #drawIris(ctx: Context, width: number, height: number): void {
        const { center } = this.#options;
        const x = (center?.x ?? 0.5) * width;
        const y = (center?.y ?? 0.5) * height;
        const reach = Math.hypot(Math.max(x, width - x), Math.max(y, height - y));
        ctx.beginPath();
        ctx.rect(0, 0, width, height);
        ctx.arc(x, y, reach * (1 - this.#cover), 0, Math.PI * 2);
        ctx.fill("evenodd");
    }

    /** Whether the cover got to its end. */
    #moveCover(change: number): boolean {
        // The sum of many steps falls a little short of 1
        const cover = this.#cover + change;
        this.#cover = cover > 1 - 1e-9 ? 1 : cover < 1e-9 ? 0 : cover;
        return change > 0 ? this.#cover === 1 : this.#cover === 0;
    }

    #covered(): void {
        const { loading } = this.#options;
        this.#step = "wait";
        if (loading !== undefined && this.load.status !== "ready") {
            this.#loadingScene = this.#host.push(loading);
        } else this.load.allowActivation();
        this.#wait();
    }

    /** Behind the cover: until the new scene, or the loading one, is open. */
    #wait(): void {
        const { load } = this;
        const loading = this.#loadingScene;
        if (load.status === "open") {
            this.#loadingScene = undefined;
            this.#step = "reveal";
        } else if (loading && !load.isActivationAllowed) {
            // No time to show it, or no way to
            if (load.status === "ready" || (loading.isSettled && loading.status !== "open")) {
                if (loading.status !== "open") this.#closeLoading();
                load.allowActivation();
            } else if (loading.status === "open") this.#step = "reveal-loading";
        }
    }

    #closeLoading(): void {
        if (!this.#loadingScene) return;
        const { status } = this.#loadingScene;
        this.#loadingScene = undefined;
        if (status !== "cancelled" && status !== "failed") this.#host.pop();
    }
}
