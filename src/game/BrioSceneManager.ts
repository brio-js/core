import type { BrioScene } from "../core/BrioScene";
import type { BrioSceneState } from "../core/BrioScene";
import { BrioSceneLoad, type BrioSceneLoadMode } from "./BrioSceneLoad";
import {
    BrioSceneTransition,
    type BrioSceneTransitionOptions,
    type SceneTransitionHost,
} from "./BrioSceneTransition";
import type { PreloadAsset } from "./BrioGame";

/** Options of `game.scenes.load()`. */
export interface BrioSceneLoadOptions {
    /**
     * `"single"` (the default) closes the other scenes when this one opens, like `game.setScene()`. `"additive"` opens
     * it next to them.
     */
    readonly mode?: "single" | "additive";
    /**
     * Whether the scene opens as soon as it is ready. With `false` it waits for `allowActivation()`, and the loads
     * asked for after it wait too.
     *
     * @default true
     */
    readonly activate?: boolean;
}

/** Options of `game.scenes.push()`. */
export interface BrioScenePushOptions {
    /**
     * Whether the scenes below stop until the `pop()`.
     *
     * @default true
     */
    readonly pause?: boolean;
}

/** What `BrioSceneManager` needs from the game. @internal */
export interface BrioSceneHost {
    /** Settles after the lifecycle stages queued so far (`game.preload()`, ...); rejects when one failed. */
    lifecycle(): Promise<void>;
    /** Loads the assets of a scene, telling the share that is loaded. */
    preload(
        scene: BrioScene,
        assets: readonly PreloadAsset[],
        onProgress: (ratio: number) => void,
    ): Promise<void>;
    /** Runs `scene.load()` when it did not run yet. */
    mount(scene: BrioScene): void;
    /** Frees the assets that only `scene` asked for. */
    release(scene: BrioScene): void;
    /** Called after the open scenes or the active one changed. */
    changed(): void;
    /** Writes to the game console. */
    log(level: "info" | "error", message: string): void;
}

/** A scene opened by `push()`, with what `pop()` gives back. */
interface Overlay {
    readonly scene: BrioScene;
    readonly pauses: boolean;
    /** Active scene before it. */
    previous: BrioScene | undefined;
    /** Scenes it paused. */
    readonly paused: BrioScene[];
}

/** The content of a scene on its way, for every load that waits for it. */
interface ContentLoad {
    readonly followers: BrioSceneLoad[];
    ratio: number;
    done: Promise<void>;
}

/** The open scenes at a moment, for checkpoints and saves. @internal */
export interface BrioSceneSetState {
    readonly active: BrioScene | undefined;
    readonly scenes: ReadonlyArray<{
        readonly scene: BrioScene;
        readonly paused: boolean;
        readonly state: BrioSceneState;
    }>;
}

function toError(error: unknown): Error {
    return error instanceof Error ? error : new Error(String(error));
}

/**
 * The scenes of a game (`game.scenes`): the registered ones by name, like a `Map`, and those that are open, which run
 * and are drawn together.
 *
 * One of the open scenes is the active one: its cameras, sounds and requests come first. `game.setScene(name)` opens a
 * scene alone; `load()` can also open it next to the others, for a world that streams in, and `push()` on top of them,
 * for a pause menu. A scene that closes keeps its content, so it opens again at once; `unload()` frees it.
 *
 * Changes asked for during a frame apply when it ends, so a frame never mixes two scenes.
 *
 * @example
 * ```ts
 * const cave = game.scenes.load("cave", { mode: "additive" });
 * await cave.done; // the first scene kept running
 * game.scenes.setActive("cave");
 * await game.scenes.unload("forest"); // frees its assets
 *
 * game.scenes.push("pause_menu"); // the cave stops
 * game.scenes.pop(); // and goes on
 * ```
 */
export class BrioSceneManager implements Iterable<[string, BrioScene]> {
    readonly #scenes = new Map<string, BrioScene>();
    readonly #host: BrioSceneHost;
    /** Open scenes from the first drawn to the last. A new array for each change: loops over it are not disturbed. */
    #open: readonly BrioScene[] = [];
    #active: BrioScene | undefined = undefined;
    #overlays: Overlay[] = [];
    /** Loads that did not settle yet, in the order they were asked for. */
    #loads: BrioSceneLoad[] = [];
    /** Settles when the last load of `load()` did. */
    #tail: Promise<void> = Promise.resolve();
    /** The same for `push()`, so a held load does not keep a pause menu from opening. */
    #overlayTail: Promise<void> = Promise.resolve();
    readonly #contents = new Map<BrioScene, ContentLoad>();
    readonly #unloads = new Map<BrioScene, Promise<void>>();
    #transition: BrioSceneTransition | undefined = undefined;
    readonly #transitionHost: SceneTransitionHost = {
        push: (name) => this.push(name),
        pop: () => this.pop(),
    };
    #inFrame: boolean = false;
    #deferred: Array<() => void> = [];

    /** @internal Created by `BrioGame`. */
    public constructor(host: BrioSceneHost) {
        this.#host = host;
    }

    // #region --> REGISTERED SCENES

    /** Number of registered scenes. */
    public get size(): number {
        return this.#scenes.size;
    }

    /**
     * Returns the registered scene named `name`.
     *
     * @param name Scene name
     * @returns The scene, or `undefined`
     */
    public get(name: string): BrioScene | undefined {
        return this.#scenes.get(name);
    }

    /**
     * Whether a scene named `name` is registered.
     *
     * @param name Scene name
     * @returns `true` when it is
     */
    public has(name: string): boolean {
        return this.#scenes.has(name);
    }

    /** Names of the registered scenes. */
    public keys(): IterableIterator<string> {
        return this.#scenes.keys();
    }

    /** The registered scenes. */
    public values(): IterableIterator<BrioScene> {
        return this.#scenes.values();
    }

    /** The registered scenes with their names. */
    public entries(): IterableIterator<[string, BrioScene]> {
        return this.#scenes.entries();
    }

    /**
     * Calls `callback` for each registered scene.
     *
     * @param callback Receives the scene and its name
     */
    public forEach(callback: (scene: BrioScene, name: string) => void): void {
        this.#scenes.forEach((scene, name) => callback(scene, name));
    }

    /** Iterates over the registered scenes with their names. */
    public [Symbol.iterator](): IterableIterator<[string, BrioScene]> {
        return this.#scenes.entries();
    }

    // #endregion

    // #region --> OPEN SCENES

    /** The open scenes, from the first drawn to the last: by `scene.order`, then as they opened, overlays on top. */
    public get open(): readonly BrioScene[] {
        return this.#open;
    }

    /** The scene whose cameras, sounds and requests come first (`game.activeScene`). */
    public get active(): BrioScene | undefined {
        return this.#active;
    }

    /** The loads that did not settle yet, in the order they were asked for. */
    public get loading(): readonly BrioSceneLoad[] {
        return this.#loads;
    }

    /**
     * Whether the scene named `name` is open.
     *
     * @param name Scene name
     * @returns `true` while it runs and is drawn
     */
    public isOpen(name: string): boolean {
        const scene = this.#scenes.get(name);
        return scene !== undefined && this.#open.includes(scene);
    }

    /**
     * Loads a scene while the open ones keep running, and opens it.
     *
     * Loads happen one after the other. One held by `activate: false` makes the later ones wait until its
     * `allowActivation()` or `cancel()`, except those of `push()`. A `"single"` one, `game.setScene()` included, waits
     * for none: it takes the place of every earlier load. Asking again for a scene that is on its way returns the same load.
     *
     * @param name Name of a registered scene
     * @param options How it opens
     * @returns The load, to follow it
     * @throws {Error} When no scene has that name
     * @example
     * ```ts
     * await game.scenes.load("level_2", { mode: "additive" }).done;
     * ```
     */
    public load(name: string, options: BrioSceneLoadOptions = {}): BrioSceneLoad {
        return this.#enqueue(this.#find(name), options.mode ?? "single", options.activate ?? true);
    }

    /**
     * Opens a scene alone, like `game.setScene()`, behind a cover: the canvas is covered while the scene loads, and
     * uncovered once it is open. The cover is drawn over the whole canvas, the `"ui"` layers included; interface elements of
     * the page (`game.ui`) stay above it. Another change of scene takes its place, and a transition to a third one goes on
     * from what is covered.
     *
     * @param name Name of a registered scene
     * @param options How the canvas is covered
     * @returns The transition, to follow it
     * @throws {Error} When no scene has that name, or no scene has the name of `options.loading`
     * @example
     * ```ts
     * await game.scenes.transition("level_2", { type: "fade", duration: 0.5, loading: "loading" }).done;
     * ```
     */
    public transition(name: string, options: BrioSceneTransitionOptions = {}): BrioSceneTransition {
        const scene = this.#find(name);
        if (options.loading !== undefined) this.#find(options.loading);
        const running = this.#transition;
        if (running && !running.load.isSettled && running.load.scene === scene) return running;
        const load = this.#enqueue(scene, "single", false);
        const cover = running?.cover ?? 0;
        running?.finish();
        this.#transition = new BrioSceneTransition(load, this.#transitionHost, options, cover);
        return this.#transition;
    }

    /** The transition under way, or `undefined`. */
    public get currentTransition(): BrioSceneTransition | undefined {
        return this.#transition;
    }

    /**
     * Makes an open scene the active one. The others keep running.
     *
     * @param name Name of an open scene
     * @throws {Error} When the scene is not open
     * @example
     * ```ts
     * game.scenes.setActive("cave");
     * ```
     */
    public setActive(name: string): void {
        const scene = this.#find(name);
        // A scene that closes before the end of the frame cannot be active
        const activate = (): void => {
            if (!this.#open.includes(scene) || this.#active === scene) return;
            this.#active = scene;
            this.#host.changed();
        };
        if (!this.#open.includes(scene)) {
            throw new Error(`Scene '${name}' is not open; open it with game.scenes.load() first.`);
        }
        this.#atBoundary(activate);
    }

    /**
     * Closes a scene, destroys its content and frees the assets that only it asked for. The scene stays registered, and
     * loads again from its `preload()` and `load()`; content added by hand is gone. Its loads on the way are cancelled.
     * When it was the active one, the open scene drawn last becomes active.
     *
     * @param name Name of a registered scene
     * @returns Resolves once everything is freed
     * @throws {Error} When no scene has that name
     * @example
     * ```ts
     * await game.scenes.unload("level_1");
     * ```
     */
    public unload(name: string): Promise<void> {
        const scene = this.#find(name);
        const running = this.#unloads.get(scene);
        if (running) return running;
        for (const load of this.#loads.slice()) if (load.scene === scene) load.cancel();
        const unload = this.#unload(scene).finally(() => this.#unloads.delete(scene));
        this.#unloads.set(scene, unload);
        return unload;
    }

    /**
     * Opens a scene on top of the others and makes it active, for a pause menu or a dialog. `pop()` closes it.
     * Checkpoints and saves leave out scenes opened this way, so a game saved from its pause menu goes on without it.
     *
     * @param name Name of a registered scene
     * @param options Whether the scenes below stop
     * @returns The load, already done when the scene needed no loading
     * @throws {Error} When no scene has that name
     * @example
     * ```ts
     * if (game.input.wasPressed("pause")) game.scenes.push("pause_menu");
     * ```
     */
    public push(name: string, options: BrioScenePushOptions = {}): BrioSceneLoad {
        const scene = this.#find(name);
        const pauses = options.pause ?? true;
        return this.#enqueue(scene, "overlay", true, pauses);
    }

    /**
     * Closes the scene opened by the last `push()`, or gives up opening it, and lets the scenes it paused go on. Does
     * nothing when there is none.
     *
     * @example
     * ```ts
     * resumeButton.onClick(() => game.scenes.pop());
     * ```
     */
    public pop(): void {
        this.#atBoundary(() => {
            const pending = this.#loads.findLast((load) => load.mode === "overlay");
            if (pending) {
                pending.supersede();
                this.#settled(pending);
                return;
            }
            const overlay = this.#overlays.at(-1);
            if (overlay) this.#close(overlay.scene);
        });
    }

    // #endregion

    // #region --> USED BY THE GAME

    /** @internal */
    public add(scene: BrioScene): void {
        this.#scenes.set(scene.name, scene);
    }

    /** Whether a scene is active or about to be. @internal */
    public get hasActive(): boolean {
        return this.#active !== undefined || this.#loads.some((load) => load.mode === "single");
    }

    /** Unregisters `scene` and frees everything it has. @internal */
    public remove(scene: BrioScene): void {
        for (const load of this.#loads.slice()) if (load.scene === scene) this.#drop(load);
        if (this.#open.includes(scene)) this.#close(scene);
        this.#scenes.delete(scene.name);
        scene.destroy();
        this.#host.release(scene);
    }

    /**
     * Opens `scene` alone, now when its content is loaded (`undefined`), or with the returned load, which the game runs
     * as a stage of its lifecycle (`run()`).
     *
     * @internal
     */
    public switchTo(scene: BrioScene): BrioSceneLoad | undefined {
        this.#supersedeAll();
        if (scene.isLoaded && !this.#unloads.has(scene)) {
            this.#atBoundary(() => this.#show(scene, "single", false));
            return undefined;
        }
        const load = this.#create(scene, "single", true);
        return load;
    }

    /** Loads the content of `load` and opens its scene. Rejects when it failed. @internal */
    public async run(load: BrioSceneLoad, pauses: boolean = false): Promise<void> {
        try {
            if (load.isAbandoned) return;
            load.begin();
            await this.#loadContent(load);
            load.markReady();
            await load.permission;
            if (load.isSettled) return;
            this.#show(load.scene, load.mode, pauses);
            load.finish();
        } catch (error) {
            load.fail(toError(error));
            throw error;
        } finally {
            this.#settled(load);
        }
    }

    /** Moves the transition on, before the frame. @internal */
    public advanceTransition(deltaTime: number): void {
        const transition = this.#transition;
        if (!transition) return;
        transition.advance(deltaTime);
        if (transition.phase === "done" && this.#transition === transition) {
            this.#transition = undefined;
        }
    }

    /** Opens the frame: changes asked for from now on wait for `endFrame()`. Also puts the scenes in order. @internal */
    public beginFrame(): void {
        this.#inFrame = true;
        this.sort();
    }

    /** Closes the frame and applies the changes asked for during it. @internal */
    public endFrame(): void {
        this.#inFrame = false;
        if (this.#deferred.length === 0) return;
        const changes = this.#deferred;
        this.#deferred = [];
        for (const change of changes) change();
    }

    /** Sorts the open scenes when an `order` changed. @internal */
    public sort(): void {
        const open = this.#open;
        for (let i = 1; i < open.length; i++) {
            if (this.#compare(open[i - 1], open[i]) > 0) {
                this.#open = this.#sorted(open);
                return;
            }
        }
    }

    /** The scene whose view the others may join: the active one, or the one an overlay covered. @internal */
    public get base(): BrioScene | undefined {
        const active = this.#active;
        return active && this.#isOverlay(active) ? this.#overlays[0].previous : active;
    }

    /** The open scenes that are not overlays, as they were before those opened. @internal */
    public captureState(): BrioSceneSetState {
        const scenes = this.#open
            .filter((scene) => !this.#isOverlay(scene) && !scene.isIncomplete)
            .map((scene) => ({
                scene,
                paused:
                    scene.isPaused &&
                    !this.#overlays.some((overlay) => overlay.paused.includes(scene)),
                state: scene.captureState(),
            }));
        return { active: this.base, scenes };
    }

    /**
     * Opens the captured scenes again, those that are still registered, and restores their content. Every other scene
     * closes, and the loads on the way are given up.
     *
     * @internal
     */
    public restoreState(state: BrioSceneSetState): void {
        const kept = state.scenes.filter((entry) => this.#isRegistered(entry.scene));
        if (kept.length === 0) return;
        this.#supersedeAll();
        this.#deferred.length = 0;
        const scenes = kept.map((entry) => entry.scene);
        for (const scene of this.#open) if (!scenes.includes(scene)) scene.pause();
        this.#overlays = [];
        for (const { scene, paused } of kept) {
            this.#host.mount(scene);
            if (paused) scene.pause();
            else scene.resume();
        }
        this.#open = this.#sorted(scenes);
        this.#active = state.active && scenes.includes(state.active) ? state.active : scenes[0];
        this.#host.changed();
        for (const entry of kept) entry.scene.restoreState(entry.state);
    }

    /** Closes the overlays and returns every open scene to its state right after `load()`. @internal */
    public restart(): void {
        while (this.#overlays.length > 0)
            this.#close(this.#overlays[this.#overlays.length - 1].scene);
        for (const scene of this.#open) scene.restart();
    }

    /** Gives up every load (`game.end()`). @internal */
    public end(): void {
        this.#supersedeAll();
        this.#transition?.finish();
        this.#transition = undefined;
        this.#deferred.length = 0;
        this.#inFrame = false;
    }

    // #endregion

    #find(name: string): BrioScene {
        const scene = this.#scenes.get(name);
        if (!scene) throw new Error(`Scene '${name}' is not registered in BrioGame.`);
        return scene;
    }

    #isRegistered(scene: BrioScene): boolean {
        return this.#scenes.get(scene.name) === scene;
    }

    #isOverlay(scene: BrioScene): boolean {
        for (let i = 0; i < this.#overlays.length; i++) {
            if (this.#overlays[i].scene === scene) return true;
        }
        return false;
    }

    readonly #compare = (a: BrioScene, b: BrioScene): number => {
        const onTop = Number(this.#isOverlay(a)) - Number(this.#isOverlay(b));
        // Overlays keep the order they were pushed in
        if (onTop !== 0 || this.#isOverlay(a)) return onTop;
        return a.order - b.order;
    };

    #sorted(scenes: readonly BrioScene[]): readonly BrioScene[] {
        return [...scenes].sort(this.#compare);
    }

    #atBoundary(change: () => void): void {
        if (this.#inFrame) this.#deferred.push(change);
        else change();
    }

    #create(scene: BrioScene, mode: BrioSceneLoadMode, activate: boolean): BrioSceneLoad {
        const load = new BrioSceneLoad(scene, mode, activate, this.#onCancel);
        this.#loads = [...this.#loads, load];
        return load;
    }

    #enqueue(
        scene: BrioScene,
        mode: BrioSceneLoadMode,
        activate: boolean,
        pauses: boolean = false,
    ): BrioSceneLoad {
        const same = this.#loads.find((load) => load.scene === scene && load.mode === mode);
        if (same) {
            // Everything asked for before a single load gives way to it, also when it was asked for already
            if (mode === "single") {
                for (const load of this.#loads.slice()) if (load !== same) this.#drop(load);
            }
            return activate ? same.allowActivation() : same;
        }
        if (mode === "single") this.#supersedeAll();
        const first = !this.#loads.some((load) => load.mode === "overlay");
        const load = this.#create(scene, mode, activate);
        if (mode === "overlay" && first && scene.isLoaded && !this.#unloads.has(scene)) {
            // A menu that needs no loading opens in this frame, not after the promises of the queue
            this.#atBoundary(() => {
                if (!load.isSettled) {
                    this.#show(scene, mode, pauses);
                    load.finish();
                }
                this.#settled(load);
            });
            return load;
        }
        const lifecycle = this.#host.lifecycle();
        // A single load waits for no other: the earlier ones gave way to it
        const waitFor = {
            single: Promise.resolve(),
            additive: this.#tail,
            overlay: this.#overlayTail,
        };
        const settled = waitFor[mode]
            .then(() => lifecycle)
            .then(() => this.run(load, pauses))
            .catch((error: unknown) => {
                load.fail(toError(error));
                this.#settled(load);
                if (!scene.isLoaded) this.#host.release(scene);
                this.#host.log(
                    "error",
                    `Scene '${scene.name}' could not be loaded: ${toError(error).message}`,
                );
            });
        if (mode === "overlay") this.#overlayTail = settled;
        else this.#tail = settled;
        return load;
    }

    #settled(load: BrioSceneLoad): void {
        if (this.#loads.includes(load)) this.#loads = this.#loads.filter((one) => one !== load);
    }

    #drop(load: BrioSceneLoad): void {
        load.supersede();
        this.#settled(load);
    }

    #supersedeAll(): void {
        for (const load of this.#loads) load.supersede();
        this.#loads = [];
    }

    /** Frees what a cancelled load brought, unless the scene is open or another load wants it. */
    readonly #onCancel = (load: BrioSceneLoad): void => {
        this.#settled(load);
        const scene = load.scene;
        // A load on its way sees that nobody wants it any more when its assets arrive
        if (this.#contents.has(scene) || this.#open.includes(scene) || !load.isContentOwner) return;
        if (this.#loads.some((one) => one.scene === scene)) return;
        void this.unload(scene.name);
    };

    /** Loads the assets of a scene and runs its `load()`, once for all the loads that ask at the same time. */
    async #loadContent(load: BrioSceneLoad): Promise<void> {
        const scene = load.scene;
        await this.#unloads.get(scene);
        if (scene.isLoaded) return;
        let content = this.#contents.get(scene);
        if (content) {
            content.followers.push(load);
            load.advance(content.ratio);
        } else {
            const started: ContentLoad = { followers: [load], ratio: 0, done: Promise.resolve() };
            this.#contents.set(scene, started);
            started.done = this.#readContent(scene, started).finally(() =>
                this.#contents.delete(scene),
            );
            content = started;
            load.ownContent();
        }
        await content.done;
    }

    async #readContent(scene: BrioScene, content: ContentLoad): Promise<void> {
        const assets = scene.collectPreloadAssets();
        if (assets.length > 0) {
            await this.#host.preload(scene, assets, (ratio) => {
                content.ratio = ratio;
                for (const load of content.followers) load.advance(ratio);
            });
        }
        const wanted = content.followers.some((load) => !load.isAbandoned);
        if (!wanted || !this.#isRegistered(scene)) {
            this.#host.release(scene);
            return;
        }
        this.#host.mount(scene);
        this.#host.log("info", `Scene '${scene.name}' loaded.`);
    }

    async #unload(scene: BrioScene): Promise<void> {
        // Its loads were cancelled: they free their assets when these arrive, and a failure is theirs to report. Awaiting
        // also leaves the current frame, if any
        await this.#contents.get(scene)?.done.catch(() => {});
        if (!this.#isRegistered(scene)) return;
        if (this.#open.includes(scene)) this.#close(scene);
        scene.destroy();
        this.#host.release(scene);
    }

    #show(scene: BrioScene, mode: BrioSceneLoadMode, pauses: boolean): void {
        this.#host.mount(scene);
        if (mode === "single") {
            for (const other of this.#open) if (other !== scene) other.pause();
            this.#overlays = [];
            this.#open = [scene];
            this.#active = scene;
            scene.resume();
        } else if (mode === "overlay") {
            if (this.#open.includes(scene)) this.#close(scene);
            const paused: BrioScene[] = [];
            if (pauses) {
                for (const other of this.#open) {
                    if (other.isPaused) continue;
                    other.pause();
                    paused.push(other);
                }
            }
            this.#overlays.push({ scene, pauses, previous: this.#active, paused });
            this.#open = this.#sorted([...this.#open, scene]);
            this.#active = scene;
            scene.resume();
        } else if (!this.#open.includes(scene)) {
            const top = this.#overlays.findLast((overlay) => overlay.pauses);
            if (top) {
                // Arrives below a pause menu, and waits like the scenes that were there
                scene.pause();
                top.paused.push(scene);
            } else scene.resume();
            this.#open = this.#sorted([...this.#open, scene]);
            this.#active ??= scene;
        }
        this.#host.changed();
    }

    /** Takes `scene` out of the open ones. Its content stays. */
    #close(scene: BrioScene): void {
        const index = this.#overlays.findIndex((overlay) => overlay.scene === scene);
        const overlay = index >= 0 ? this.#overlays[index] : undefined;
        if (index >= 0) this.#overlays.splice(index, 1);
        for (const other of this.#overlays) {
            const i = other.paused.indexOf(scene);
            if (i >= 0) other.paused.splice(i, 1);
            if (other.previous === scene) other.previous = overlay?.previous;
        }
        scene.pause();
        this.#open = this.#open.filter((open) => open !== scene);
        if (overlay) {
            // Another overlay above it that pauses keeps them stopped
            const above = this.#overlays.slice(index).find((other) => other.pauses);
            for (const paused of overlay.paused) {
                if (above) above.paused.push(paused);
                else if (this.#open.includes(paused)) paused.resume();
            }
        }
        if (this.#active === scene) {
            const previous = overlay?.previous;
            this.#active = previous && this.#open.includes(previous) ? previous : this.#open.at(-1);
        }
        this.#host.changed();
    }
}
