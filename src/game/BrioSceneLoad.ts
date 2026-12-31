import type { BrioScene } from "../core/BrioScene";

/**
 * How a loaded scene joins the open ones: alone (`"single"`), next to them (`"additive"`) or on top of them, as
 * `game.scenes.push()` does (`"overlay"`).
 */
export type BrioSceneLoadMode = "single" | "additive" | "overlay";

/** Where a scene load stands. */
export type BrioSceneLoadStatus = "queued" | "loading" | "ready" | "open" | "cancelled" | "failed";

/** Listener of `BrioSceneLoad.onProgress()`. */
export type BrioSceneProgressListener = (progress: number, load: BrioSceneLoad) => void;

/** A promise of whether something happened, with its settling functions. @internal */
export class Outcome {
    public readonly promise: Promise<boolean>;
    #resolve: (value: boolean) => void = () => {};
    #reject: (error: Error) => void = () => {};

    public constructor() {
        this.promise = new Promise((resolve, reject) => {
            this.#resolve = resolve;
            this.#reject = reject;
        });
        // The manager writes failures to the console, so a load that nobody awaits is not an unhandled rejection
        this.promise.catch(() => {});
    }

    public settle(value: boolean): void {
        this.#resolve(value);
    }

    public fail(error: Error): void {
        this.#reject(error);
    }
}

/**
 * A scene on its way, returned by `game.scenes.load()`: its progress, when it is ready, and when it opens.
 *
 * @example
 * ```ts
 * const cave = game.scenes.load("cave", { mode: "additive", activate: false });
 * cave.onProgress((progress) => bar.setValue(progress));
 * await cave.ready; // assets and load() done, nothing on screen yet
 * door.onOpen(() => cave.allowActivation());
 * ```
 */
export class BrioSceneLoad {
    /** Scene being loaded. */
    public readonly scene: BrioScene;
    /** How it joins the open scenes. */
    public readonly mode: BrioSceneLoadMode;
    readonly #listeners: BrioSceneProgressListener[] = [];
    readonly #ready = new Outcome();
    readonly #done = new Outcome();
    readonly #permission = new Outcome();
    readonly #onCancel: (load: BrioSceneLoad) => void;
    #allowed: boolean;
    #abandoned: boolean = false;
    #contentOwner: boolean = false;
    #status: BrioSceneLoadStatus = "queued";
    #progress: number = 0;
    #error: Error | undefined = undefined;

    /**
     * @param scene Scene to load
     * @param mode How it joins the open scenes
     * @param activate Whether it opens as soon as it is ready
     * @param onCancel Told when the game cancels it
     * @internal Created by `game.scenes`.
     */
    public constructor(
        scene: BrioScene,
        mode: BrioSceneLoadMode,
        activate: boolean,
        onCancel: (load: BrioSceneLoad) => void,
    ) {
        this.scene = scene;
        this.mode = mode;
        this.#allowed = activate;
        this.#onCancel = onCancel;
        if (activate) this.#permission.settle(true);
    }

    /** Where the load stands. */
    public get status(): BrioSceneLoadStatus {
        return this.#status;
    }

    /** Share of the scene's assets that is loaded, from `0` to `1`. It never goes back. */
    public get progress(): number {
        return this.#progress;
    }

    /** Why it failed, once `status` is `"failed"`. */
    public get error(): Error | undefined {
        return this.#error;
    }

    /** Whether the scene opens as soon as it is ready. `false` while it is held by `activate: false`. */
    public get isActivationAllowed(): boolean {
        return this.#allowed;
    }

    /**
     * Resolves with `true` once the assets are loaded and `scene.load()` ran, and with `false` when the load was
     * cancelled or another `setScene()` took its place. Rejects when it failed.
     */
    public get ready(): Promise<boolean> {
        return this.#ready.promise;
    }

    /** Resolves with `true` once the scene is open, and with `false` when it never will. Rejects when it failed. */
    public get done(): Promise<boolean> {
        return this.#done.promise;
    }

    /** Whether it opened, was cancelled or failed. */
    public get isSettled(): boolean {
        return this.#status === "open" || this.#status === "cancelled" || this.#status === "failed";
    }

    /**
     * Calls `listener` each time `progress` grows.
     *
     * @param listener Receives the progress from `0` to `1`
     * @returns This load
     * @example
     * ```ts
     * game.scenes.load("level_2").onProgress((progress) => bar.setValue(progress));
     * ```
     */
    public onProgress(listener: BrioSceneProgressListener): this {
        this.#listeners.push(listener);
        return this;
    }

    /**
     * Lets a load made with `activate: false` open its scene, now or when it is ready.
     *
     * @returns This load
     */
    public allowActivation(): this {
        if (!this.#allowed) {
            this.#allowed = true;
            this.#permission.settle(true);
        }
        return this;
    }

    /**
     * Gives the load up: the scene does not open, and what was loaded for it is freed. Does nothing once the scene is
     * open.
     *
     * @returns `true` when it was cancelled
     */
    public cancel(): boolean {
        if (this.isSettled) return false;
        this.#abandoned = true;
        this.supersede();
        this.#onCancel(this);
        return true;
    }

    /** Whether the game cancelled it, instead of another scene taking its place. @internal */
    public get isAbandoned(): boolean {
        return this.#abandoned;
    }

    /** Whether the content of the scene was loaded for this load, and not before it. @internal */
    public get isContentOwner(): boolean {
        return this.#contentOwner;
    }

    /** @internal */
    public ownContent(): void {
        this.#contentOwner = true;
    }

    /** Resolves once the scene may open, or will not. @internal */
    public get permission(): Promise<boolean> {
        return this.#permission.promise;
    }

    /** Another scene takes its place: the content still loads, and stays for the next time. @internal */
    public supersede(): void {
        if (this.isSettled) return;
        this.#status = "cancelled";
        this.#ready.settle(false);
        this.#done.settle(false);
        this.#permission.settle(false);
    }

    /** @internal */
    public begin(): void {
        if (this.#status === "queued") this.#status = "loading";
    }

    /** Moves `progress` forward. @internal */
    public advance(progress: number): void {
        if (this.isSettled || progress <= this.#progress) return;
        this.#progress = Math.min(1, progress);
        for (const listener of this.#listeners.slice()) listener(this.#progress, this);
    }

    /** @internal */
    public markReady(): void {
        if (this.isSettled) return;
        this.advance(1);
        this.#status = "ready";
        this.#ready.settle(true);
    }

    /** @internal */
    public finish(): void {
        if (this.isSettled) return;
        this.advance(1);
        this.#status = "open";
        this.#ready.settle(true);
        this.#done.settle(true);
    }

    /** @internal */
    public fail(error: Error): void {
        if (this.isSettled) return;
        this.#status = "failed";
        this.#error = error;
        this.#ready.fail(error);
        this.#done.fail(error);
    }
}
