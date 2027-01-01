import { BrioScene, type SceneContent } from "../core/BrioScene";
import type { BrioGame, PreloadAsset } from "../game/BrioGame";
import type { BrioSceneLoad } from "../game/BrioSceneLoad";
import type { BrioSystem, BrioSystemPhase } from "../game/BrioSystems";
import type { Vec3 } from "../math/vec3";

/** Part of a world that loads and goes as one. */
export interface BrioStreamCell {
    /** Name of the cell and of its scene. */
    readonly name: string;
    /** Lowest corner of the space it takes. An axis that is left out does not count, such as the height. */
    readonly min?: Partial<Vec3>;
    /** Highest corner. */
    readonly max?: Partial<Vec3>;
    /** Names of the cells that are reached from this one, such as the rooms behind its doors. Each works both ways. */
    readonly links?: readonly string[];
    /** Gives the assets that only this cell needs. They are freed with it. */
    readonly preload?: () => PreloadAsset[];
    /**
     * Makes the content of the cell. As a generator, it is run a few objects per frame (`itemsPerFrame`), and a `yield`
     * without a value counts as one too, for work in between.
     */
    readonly build?: (scene: BrioScene) => Iterable<SceneContent | undefined>;
    /** A scene of its own in place of `preload` and `build`, such as one of `sceneFromDocument()`. It opens at once. */
    readonly scene?: BrioScene;
}

/** What the world loads around: a camera, an object, or anything with a position. */
export type BrioStreamSource =
    | { readonly position: Partial<Vec3> }
    | { readonly transform: { readonly position: Partial<Vec3> } };

/**
 * Where a cell stands: `"out"`, `"loading"` its assets, `"building"` its objects, `"open"`, or `"closing"` while it is
 * taken apart. `"failed"` is a cell that could not load; it is tried again after the sources left it.
 */
export type BrioStreamCellState = "out" | "loading" | "building" | "open" | "closing" | "failed";

/** Options of a `BrioWorldStreamer`. */
export interface BrioWorldStreamerOptions {
    /** The parts of the world. */
    readonly cells: readonly BrioStreamCell[];
    /**
     * The scene that stays, with the camera and the player. The cells open only while it is open, and wait while it is
     * paused.
     *
     * @default the scene that is active in the first frame
     */
    readonly scene?: BrioScene;
    /** What to load around. More can be added to `streamer.sources`. */
    readonly sources?: Iterable<BrioStreamSource>;
    /** Distance from a source, in world units, where a cell loads. Without it, distance loads nothing. */
    readonly loadDistance?: number;
    /**
     * Distance where a cell goes again. The band between both keeps cells from coming and going while the player walks
     * along their edge.
     *
     * @default 1.25 times `loadDistance`
     */
    readonly unloadDistance?: number;
    /**
     * How many `links` away from the cell around a source cells load: `1` for the rooms behind the doors of this one. They go
     * when they are one link further. Without it, links load nothing.
     */
    readonly linkDepth?: number;
    /**
     * Most objects that are added or removed in one frame. A count, and not a time, so a replay does the same in each frame.
     *
     * @default 32
     */
    readonly itemsPerFrame?: number;
    /** Called when a cell is complete and about to be seen. */
    readonly onOpen?: (scene: BrioScene, cell: BrioStreamCell) => void;
    /** Called before a cell that was open is taken apart. */
    readonly onClose?: (scene: BrioScene, cell: BrioStreamCell) => void;
}

/** A cell with where it stands. */
interface Slot {
    readonly cell: BrioStreamCell;
    readonly scene: BrioScene;
    readonly links: Slot[];
    state: BrioStreamCellState;
    load: BrioSceneLoad | undefined;
    /** What is left to build. */
    work: Iterator<SceneContent | undefined, unknown> | undefined;
    /** What was built, until the cell is complete. */
    made: SceneContent[];
    /** Links between it and the cells around the sources, `Infinity` for none. */
    hops: number;
    /** Squared distance to the nearest source. */
    distance: number;
    /** Whether the game is freeing what the cell had. */
    isFreeing: boolean;
}

const INSIDE = 1e-6;

/** Squared distance from a point to the space of a cell. */
function distanceTo({ min, max }: BrioStreamCell, point: Partial<Vec3>): number {
    if (!min || !max) return Infinity;
    return axis(min.x, max.x, point.x) + axis(min.y, max.y, point.y) + axis(min.z, max.z, point.z);
}

function axis(min: number = -Infinity, max: number = Infinity, at: number = 0): number {
    const away = at < min ? min - at : at > max ? at - max : 0;
    return away * away;
}

/**
 * A world that is larger than what is loaded: its cells open when a source, such as the player, comes near, and are freed
 * when every source is far. Each cell is a `BrioScene` that is drawn through the cameras of the active scene, so the
 * camera, the player and the lights of everywhere belong in a scene that stays open.
 *
 * Cells load one at a time, the nearest first. Their objects are added a few per frame, and a cell is shown when it is
 * complete. It is a system: add it to `game.systems`.
 *
 * @example
 * ```ts
 * import { BrioWorldStreamer, gridCells } from "@brio-js/core/streaming";
 *
 * const world = new BrioWorldStreamer(game, {
 *     cells: gridCells({ columns: 8, rows: 8, cellSize: 40 }, ({ column, row, x, y }) => ({
 *         preload: () => [new BrioModel(`mod_${column}_${row}`, `./world/${column}_${row}.glb`)],
 *         *build() {
 *             yield* plantTrees(x, y);
 *         },
 *     })),
 *     sources: [player],
 *     loadDistance: 60,
 * });
 * game.systems.add(world);
 * ```
 */
export class BrioWorldStreamer implements BrioSystem {
    public readonly name: string = "world streamer";
    public readonly phase: BrioSystemPhase = "postUpdate";
    public enabled: boolean = true;
    /** What the world loads around. Without sources, every cell goes. */
    public readonly sources: Set<BrioStreamSource>;
    /** Most objects that are added or removed in one frame. */
    public itemsPerFrame: number;
    readonly #game: BrioGame;
    readonly #options: BrioWorldStreamerOptions;
    readonly #slots: Slot[] = [];
    readonly #byName = new Map<string, Slot>();
    readonly #load2: number;
    readonly #unload2: number;
    readonly #linkDepth: number;
    /** The scene that stays. */
    #home: BrioScene | undefined;
    /** Cells to look at next while the links are followed. */
    readonly #queue: Slot[] = [];
    #isSettled: boolean = false;

    /**
     * Creates the streamer. Nothing loads before the first frame after `game.systems.add()`.
     *
     * @param game The game
     * @param options The cells and when they load
     * @throws {RangeError} When two cells have the same name, a link leads nowhere, or neither `loadDistance` nor `linkDepth`
     * is given
     */
    public constructor(game: BrioGame, options: BrioWorldStreamerOptions) {
        const { loadDistance, linkDepth = -1, itemsPerFrame = 32 } = options;
        if (loadDistance === undefined && linkDepth < 0) {
            throw new RangeError("BrioWorldStreamer: give loadDistance, linkDepth, or both.");
        }
        const near = loadDistance ?? -1;
        const far = loadDistance === undefined ? -1 : (options.unloadDistance ?? near * 1.25);
        if (!(far >= near)) {
            throw new RangeError("BrioWorldStreamer: unloadDistance is less than loadDistance.");
        }
        this.#game = game;
        this.#options = options;
        this.#home = options.scene;
        this.sources = new Set(options.sources);
        this.itemsPerFrame = itemsPerFrame;
        this.#load2 = near < 0 ? -1 : near * near;
        this.#unload2 = far < 0 ? -1 : far * far;
        this.#linkDepth = linkDepth;
        for (const cell of options.cells) this.#addSlot(cell);
        for (const slot of this.#slots) this.#link(slot);
    }

    #addSlot(cell: BrioStreamCell): void {
        if (this.#byName.has(cell.name)) {
            throw new RangeError(`BrioWorldStreamer: two cells are named "${cell.name}".`);
        }
        const scene = cell.scene ?? new BrioScene(cell.name);
        scene.view = "active";
        if (!cell.scene) {
            const { preload } = cell;
            if (preload) scene.preload(preload);
            // The content comes later, a few objects per frame
            scene.load(() => []);
        }
        const slot: Slot = {
            cell,
            scene,
            links: [],
            state: "out",
            load: undefined,
            work: undefined,
            made: [],
            hops: Infinity,
            distance: Infinity,
            isFreeing: false,
        };
        this.#slots.push(slot);
        this.#byName.set(cell.name, slot);
    }

    #link(slot: Slot): void {
        for (const name of slot.cell.links ?? []) {
            const other = this.#byName.get(name);
            if (!other) {
                throw new RangeError(
                    `BrioWorldStreamer: "${slot.cell.name}" links to "${name}", which is not a cell.`,
                );
            }
            if (!slot.links.includes(other)) slot.links.push(other);
            if (!other.links.includes(slot)) other.links.push(slot);
        }
    }

    /**
     * Where a cell stands.
     *
     * @param name Name of the cell
     * @returns Its state, or `undefined` when there is no such cell
     */
    public stateOf(name: string): BrioStreamCellState | undefined {
        return this.#byName.get(name)?.state;
    }

    /** Names of the cells that are open, in the order of `cells`. */
    public get open(): string[] {
        return this.#slots.filter((slot) => slot.state === "open").map((slot) => slot.cell.name);
    }

    /**
     * Whether everything that the sources need is open and nothing is on its way in or out: the moment to uncover the
     * screen after the player was moved far away. `false` before the first frame.
     */
    public get isSettled(): boolean {
        return this.#isSettled;
    }

    /** Moves the cells on, once per frame. Called by `game.systems`. */
    public update(): void {
        const home = (this.#home ??= this.#game.activeScene);
        // While a menu covers it, the world waits like everything in it
        if (!home || (home.isPaused && this.#game.scenes.isOpen(home.name))) return;
        this.#measure();

        let next: Slot | undefined;
        let loading = false;
        let settled = true;
        for (let i = 0; i < this.#slots.length; i++) {
            const slot = this.#slots[i];
            this.#follow(slot);
            if (slot.state === "loading") loading = true;
            if (slot.state === "out" && this.#isWanted(slot, 0)) {
                if (!next || slot.distance < next.distance) next = slot;
            }
            if (slot.state !== "out" && slot.state !== "open" && slot.state !== "failed") {
                settled = false;
            }
        }
        if (next) {
            settled = false;
            if (!loading) this.#start(next);
        }
        this.#isSettled = settled;
        this.#spend();
    }

    /**
     * Closes every cell at once and takes their scenes out of the game. The streamer cannot be used again; remove it from
     * `game.systems`.
     */
    public dispose(): void {
        this.enabled = false;
        this.sources.clear();
        for (const slot of this.#slots) {
            slot.load?.cancel();
            slot.load = slot.work = undefined;
            slot.made = [];
            slot.state = "out";
            slot.scene.isIncomplete = false;
            const { scenes } = this.#game;
            const isOurs = scenes.get(slot.scene.name) === slot.scene;
            if (isOurs && scenes.active !== slot.scene) this.#game.removeScene(slot.scene.name);
        }
    }

    // #region --> WHAT IS NEEDED

    /** Measures how far the cells are from the sources, in space and in links. Allocates nothing. */
    #measure(): void {
        const slots = this.#slots;
        for (let i = 0; i < slots.length; i++) slots[i].distance = slots[i].hops = Infinity;
        // Without the scene that stays, no cell is needed
        if (!this.#home || !this.#game.scenes.isOpen(this.#home.name)) return;
        for (const source of this.sources) {
            const point = "transform" in source ? source.transform.position : source.position;
            for (let i = 0; i < slots.length; i++) {
                const distance = distanceTo(slots[i].cell, point);
                if (distance < slots[i].distance) slots[i].distance = distance;
            }
        }
        if (this.#linkDepth < 0) return;
        const queue = this.#queue;
        queue.length = 0;
        for (let i = 0; i < slots.length; i++) {
            if (slots[i].distance > INSIDE) continue;
            slots[i].hops = 0;
            queue.push(slots[i]);
        }
        for (let i = 0; i < queue.length; i++) {
            const { links, hops } = queue[i];
            for (let k = 0; k < links.length; k++) {
                if (links[k].hops <= hops + 1) continue;
                links[k].hops = hops + 1;
                queue.push(links[k]);
            }
        }
    }

    /** Whether the sources need a cell; `slack` is `1` for one that is there, which stays a little longer. */
    #isWanted(slot: Slot, slack: 0 | 1): boolean {
        if (slot.distance <= (slack === 1 ? this.#unload2 : this.#load2)) return true;
        return this.#linkDepth >= 0 && slot.hops <= this.#linkDepth + slack;
    }

    // #endregion

    // #region --> MOVING CELLS ON

    /** Brings the state of a cell up to what its scene and the sources say. */
    #follow(slot: Slot): void {
        const { scenes } = this.#game;
        const { state, scene, load } = slot;
        if (state === "out") {
            // A checkpoint or a save opened it again
            if (scene.isLoaded && scenes.get(scene.name) === scene && scenes.isOpen(scene.name)) {
                slot.state = "open";
            }
            return;
        }
        if (state === "loading" && load) {
            if (load.status === "failed") slot.state = "failed";
            else if (load.isSettled && !scenes.isOpen(scene.name)) slot.state = "out";
            else if (!this.#isWanted(slot, 1)) {
                load.cancel();
                slot.state = "out";
            } else if (scenes.isOpen(scene.name)) this.#beginBuilding(slot);
            if (slot.state !== "loading") slot.load = undefined;
        } else if (state === "failed") {
            if (!this.#isWanted(slot, 1)) slot.state = "out";
        } else if (state !== "closing" && !scenes.isOpen(scene.name)) {
            // `setScene()` or a checkpoint closed it: what it holds is freed like that of a cell that goes
            this.#beginClosing(slot);
        } else if (state !== "closing" && !this.#isWanted(slot, 1)) this.#beginClosing(slot);
    }

    #start(slot: Slot): void {
        const { scene } = slot;
        if (this.#game.scenes.get(scene.name) !== scene) this.#game.addScene(scene);
        slot.load = this.#game.scenes.load(scene.name, { mode: "additive" });
        slot.state = "loading";
    }

    #beginBuilding(slot: Slot): void {
        const { cell, scene } = slot;
        slot.state = "building";
        if (cell.scene || !cell.build) {
            this.#finish(slot);
            return;
        }
        // Not seen and not running until it is complete
        scene.visible = false;
        scene.isIncomplete = true;
        scene.pause();
        slot.work = cell.build(scene)[Symbol.iterator]();
    }

    #finish(slot: Slot): void {
        const { cell, scene, made } = slot;
        if (slot.work) {
            // What a restart of the game took out meanwhile comes back
            for (const item of made) scene.addContent(item);
            scene.keepAsInitial();
            scene.isIncomplete = false;
            scene.visible = true;
            scene.resume();
        }
        slot.work = undefined;
        slot.made = [];
        slot.state = "open";
        this.#options.onOpen?.(scene, cell);
    }

    #beginClosing(slot: Slot): void {
        const { cell, scene } = slot;
        if (slot.state === "open") this.#options.onClose?.(scene, cell);
        slot.work = undefined;
        slot.made = [];
        slot.state = "closing";
        scene.isIncomplete = true;
        scene.visible = false;
        scene.pause();
    }

    /** Adds and removes objects, up to what a frame may cost. */
    #spend(): void {
        let left = Math.max(1, this.itemsPerFrame);
        for (let i = 0; i < this.#slots.length && left > 0; i++) {
            const slot = this.#slots[i];
            if (slot.state === "building") left = this.#build(slot, left);
        }
        for (let i = 0; i < this.#slots.length && left > 0; i++) {
            const slot = this.#slots[i];
            if (slot.state === "closing" && !slot.isFreeing) left = this.#takeApart(slot, left);
        }
    }

    #build(slot: Slot, left: number): number {
        const { work, scene, made } = slot;
        while (work && left > 0) {
            const step = work.next();
            if (step.done) {
                this.#finish(slot);
                return left;
            }
            left--;
            if (!step.value) continue;
            scene.addContent(step.value);
            made.push(step.value);
        }
        return left;
    }

    #takeApart(slot: Slot, left: number): number {
        const { scene } = slot;
        // A scene that somebody else made is freed whole
        if (!slot.cell.scene) {
            for (const objects of [scene.objects2D, scene.objects3D]) {
                for (const object of objects.values()) {
                    if (left === 0) return 0;
                    scene.removeObject(object);
                    left--;
                }
            }
        }
        const freed = (): void => {
            scene.visible = true;
            scene.isIncomplete = false;
            slot.isFreeing = false;
            if (slot.state === "closing") slot.state = "out";
        };
        slot.isFreeing = true;
        void this.#game.scenes.unload(scene.name).then(freed, freed);
        return left;
    }

    // #endregion
}
