import type { BrioTileMap } from "../assets/BrioTileMap";
import { BrioVec2, Vec2 } from "../math/vec2";
import type { BrioLight2D } from "../objects/BrioLight2D";
import { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioRasterPlane } from "../objects/BrioRasterPlane";
import { applyParentFrame } from "../objects/objectFrame";
import { Affine2D } from "../rendering/gpu/Affine2D";
import { sortInPlace } from "../tools/sort";
import type { LayerProjection2D } from "../cameras/layerView";

/**
 * Rendering and update policy for a `BrioLayer`:
 * - `"static"`: Redraws only when marked dirty (ideal for static backgrounds or tilemaps).
 * - `"parallax"`: Scrolls relative to the active camera using `scrollFactor`.
 * - `"dynamic"`: Redraws every frame for moving gameplay entities.
 * - `"ui"`: Renders in Screen Space (ignoring world camera offset/zoom), ordered by `order` for stacked UI (e.g. dialogue boxes under HUD overlays).
 */
export type LayerPolicy = "static" | "parallax" | "dynamic" | "ui";

/**
 * How the images of a layer are sampled when they are drawn larger or smaller than their pixels: `"smooth"` filters
 * them, `"pixelated"` takes the nearest pixel (hard pixel edges, and rows and columns dropped when shrinking).
 */
export type LayerFilter = "smooth" | "pixelated";

/** Module-level comparator so in-place sorting never allocates a closure per frame. */
function compareDepth(a: BrioObject2D, b: BrioObject2D): number {
    return a.transform.depth - b.transform.depth;
}

/** Compares as integers: a comparator that returns a double allocates a heap number per call. */
function compareFeet(a: BrioObject2D, b: BrioObject2D): number {
    const depthA = a.transform.depth;
    const depthB = b.transform.depth;
    if (depthA !== depthB) return depthA < depthB ? -1 : 1;
    return a.sortY < b.sortY ? -1 : a.sortY > b.sortY ? 1 : 0;
}

const feetFrame = new Affine2D();

/** World `y` of the bottom edge of `object`, plus its `ySortOffset`. */
function feetOf(object: BrioObject2D): number {
    const transform = object.transform;
    const size = transform.renderSize;
    const y = transform.position.y + size.y + object.ySortOffset;
    const parent = transform.parent;
    if (!parent) return y;
    const m = feetFrame.set(1, 0, 0, 1, 0, 0);
    applyParentFrame(m, parent);
    return m.b * (transform.position.x + size.x * 0.5) + m.d * y + m.f;
}

/**
 * Configuration options for creating a `BrioLayer`.
 */
export interface BrioLayerOptions {
    /** Unique identifier of the layer. */
    name: string;
    /** Stacking order index (lower values render behind higher values). */
    order: number;
    /** Rendering update policy (defaults to `"dynamic"`). */
    policy?: LayerPolicy;
    /**
     * Camera scroll multiplier for `"parallax"` layers (defaults to `{ x: 1, y: 1 }`, or `{ x: 0, y: 0 }` for
     * `"ui"` layers).
     */
    scrollFactor?: Vec2;
    /**
     * Scale of the whole layer around `scaleOrigin`, without touching the objects (defaults to `{ x: 1, y: 1 }`).
     * The axes are independent.
     */
    scale?: Vec2;
    /**
     * Point of the viewport that `scale` keeps still, as fractions of the viewport size (defaults to the center,
     * `{ x: 0.5, y: 0.5 }`).
     */
    scaleOrigin?: Vec2;
    /**
     * How much of the camera zoom the layer follows (defaults to `1`). `0` keeps the size of the layer whatever the
     * zoom; `0.5` follows half of it, so distant layers grow less than near ones.
     */
    zoomFactor?: number;
    /** Image filter of the layer (defaults to `game.rendering.mode`). */
    filter?: LayerFilter;
    /** Whether this layer is visible (defaults to `true`). */
    visible?: boolean;
    /** Whether objects of one `depth` are drawn from top to bottom, by their feet (defaults to `false`). */
    ySort?: boolean;
    /** Bits that choose the 2D lights of the layer (defaults to `1`, or `0`, no light, for `"ui"` layers). */
    lightMask?: number;
}

/**
 * Discrete rendering plane (`BrioLayer`) with a defined update policy (`"static"`, `"parallax"`, `"dynamic"`, or `"ui"`)
 * and stacking `order`. Maintains a pre-sorted list of objects and a dirty flag so sorting and static redraws
 * happen only when needed rather than on every frame. Raster planes added with `addPlane` are drawn first, then the
 * tile maps added with `addTileMap`, then the layer's objects.
 *
 * @example
 * ```ts
 * const bgLayer = new BrioLayer({ name: "far_mountains", order: 0, policy: "parallax", scrollFactor: { x: 0.25, y: 0.1 } });
 * const groundLayer = new BrioLayer({ name: "ground", order: 10, policy: "static" });
 * groundLayer.addTileMap(levelMap);
 * const dialogueLayer = new BrioLayer({ name: "ui_dialogue", order: 100, policy: "ui" });
 * const hudLayer = new BrioLayer({ name: "ui_hud", order: 110, policy: "ui" });
 * ```
 */
export class BrioLayer implements LayerProjection2D {
    readonly #name: string;
    #order: number = 0;
    #policy: LayerPolicy;
    readonly #scrollFactor: BrioVec2;
    readonly #scale: BrioVec2;
    readonly #scaleOrigin: BrioVec2;
    #zoomFactor: number = 1;
    #filter: LayerFilter | undefined;
    #visible: boolean;
    #ySort: boolean;
    readonly #sortScratch: (BrioObject2D | undefined)[] = [];
    #dirty: boolean = true;
    #orderDirty: boolean = false;
    readonly #objects: BrioObject2D[] = [];
    /** The objects that are lights, in the order they were added. */
    readonly #lights: BrioLight2D[] = [];
    #lightMask: number = 1;
    readonly #tileMaps: BrioTileMap[] = [];
    /** `version` of each tile map (same index as `#tileMaps`) at the last `clearDirty()`. */
    readonly #tileMapVersions: number[] = [];
    readonly #planes: BrioRasterPlane[] = [];
    /** `version` of each plane at the last `clearDirty()`. */
    readonly #planeVersions: number[] = [];

    /**
     * Creates a new `BrioLayer`.
     *
     * @param options Layer configuration
     */
    constructor(options: BrioLayerOptions) {
        this.#name = options.name;
        this.#order = options.order;
        this.#policy = options.policy ?? "dynamic";
        const sf =
            options.scrollFactor ?? (this.#policy === "ui" ? { x: 0, y: 0 } : { x: 1, y: 1 });
        const markDirty = (): void => {
            this.#dirty = true;
        };
        this.#scrollFactor = new BrioVec2(sf.x, sf.y, markDirty);
        this.#scale = new BrioVec2(options.scale?.x ?? 1, options.scale?.y ?? 1, markDirty);
        this.#scaleOrigin = new BrioVec2(
            options.scaleOrigin?.x ?? 0.5,
            options.scaleOrigin?.y ?? 0.5,
            markDirty,
        );
        this.#zoomFactor = options.zoomFactor ?? 1;
        this.#filter = options.filter;
        this.#visible = options.visible ?? true;
        this.#ySort = options.ySort ?? false;
        this.lightMask = options.lightMask ?? (this.#policy === "ui" ? 0 : 1);
    }

    /** Unique name of the layer. */
    public get name(): string {
        return this.#name;
    }

    /** Stacking order index of the layer. */
    public get order(): number {
        return this.#order;
    }
    public set order(value: number) {
        this.#order = value;
        this.#dirty = true;
    }

    /**
     * Update policy (`"static"`, `"parallax"`, `"dynamic"`, or `"ui"`). Switching to `"ui"` resets `scrollFactor`
     * to `{ x: 0, y: 0 }`.
     */
    public get policy(): LayerPolicy {
        return this.#policy;
    }
    public set policy(value: LayerPolicy) {
        this.#policy = value;
        if (value === "ui") {
            this.#scrollFactor.set(0, 0);
        }
        this.#dirty = true;
    }

    /** Parallax scroll multiplier `{ x, y }` (`{ x: 0, y: 0 }` for Screen-Space UI). */
    public get scrollFactor(): Vec2 {
        return this.#scrollFactor;
    }
    public set scrollFactor(value: Vec2) {
        this.#scrollFactor.set(value.x, value.y);
    }

    /**
     * Scale of the whole layer around `scaleOrigin`: every object, tile map and text of the layer is drawn larger or
     * smaller, while the objects keep their positions and sizes for gameplay. The axes are independent, and `0` or a
     * negative value draws nothing visible.
     *
     * @example
     * ```ts
     * // The arena shrinks toward the ground line as the fighters move apart
     * arena.scaleOrigin = { x: 0.5, y: 0.85 };
     * arena.scale = { x: zoom, y: zoom };
     * ```
     */
    public get scale(): Vec2 {
        return this.#scale;
    }
    public set scale(value: Vec2) {
        this.#scale.set(value.x, value.y);
    }

    /** Point of the viewport that `scale` keeps still, as fractions of its size (`{ x: 0.5, y: 0.5 }`: the center). */
    public get scaleOrigin(): Vec2 {
        return this.#scaleOrigin;
    }
    public set scaleOrigin(value: Vec2) {
        this.#scaleOrigin.set(value.x, value.y);
    }

    /**
     * How much of the camera zoom the layer follows: `1` all of it, `0` none. The counterpart of `scrollFactor` for
     * zoom: distant layers with a low factor grow less than near ones. Below `1` the layer stays around the center of
     * the viewport when the camera zooms around what it looks at.
     */
    public get zoomFactor(): number {
        return this.#zoomFactor;
    }
    public set zoomFactor(value: number) {
        this.#zoomFactor = value;
        this.#dirty = true;
    }

    /** Image filter of the layer; `undefined` follows `game.rendering.mode`. */
    public get filter(): LayerFilter | undefined {
        return this.#filter;
    }
    public set filter(value: LayerFilter | undefined) {
        this.#filter = value;
        this.#dirty = true;
    }

    /**
     * Whether objects of the same `transform.depth` are drawn by the place of their bottom edge in the world, the lower
     * ones in front: characters walk behind and in front of trees in a game seen from above. The size of the object
     * counts, its rotation does not. `object.ySortOffset` moves the line.
     */
    public get ySort(): boolean {
        return this.#ySort;
    }
    public set ySort(value: boolean) {
        this.#ySort = value;
        this.markOrderDirty();
    }

    /**
     * Bits that choose the 2D lights of the layer: a `BrioLight2D` reaches it when its `layerMask` has one of them. `0`
     * keeps the full colors whatever the lights, the default of `"ui"` layers.
     *
     * @example
     * ```ts
     * // A sky that the lamps of the street do not reach
     * sky.lightMask = 2;
     * lamp.layerMask = 1;
     * ```
     */
    public get lightMask(): number {
        return this.#lightMask >>> 0;
    }
    public set lightMask(value: number) {
        this.#lightMask = value | 0;
    }

    /** Lights among the objects of this layer (the live list). @internal */
    public get lights(): readonly BrioLight2D[] {
        return this.#lights;
    }

    /** Controls whether this layer is rendered. */
    public get visible(): boolean {
        return this.#visible;
    }
    public set visible(value: boolean) {
        this.#visible = value;
        this.#dirty = true;
    }

    /**
     * Indicates whether this layer needs to be redrawn: always `true` for `"dynamic"` layers; otherwise `true`
     * after `markDirty`, a membership, order or visibility change, or when one of its tile maps changed
     * (its `version` differs from the one seen at the last `clearDirty()`), or one of its planes did.
     */
    public get isDirty(): boolean {
        if (this.#policy === "dynamic" || this.#dirty) return true;
        const maps = this.#tileMaps;
        for (let i = 0; i < maps.length; i++) {
            if (maps[i].version !== this.#tileMapVersions[i]) return true;
        }
        const planes = this.#planes;
        for (let i = 0; i < planes.length; i++) {
            if (planes[i].version !== this.#planeVersions[i]) return true;
        }
        return false;
    }

    /**
     * Marks this layer as dirty so `"static"` layers will redraw on the next frame.
     */
    public markDirty(): void {
        this.#dirty = true;
    }

    /**
     * Clears the dirty flag after a frame render completes and records the current `version` of every tile map.
     */
    public clearDirty(): void {
        this.#dirty = false;
        const maps = this.#tileMaps;
        for (let i = 0; i < maps.length; i++) {
            this.#tileMapVersions[i] = maps[i].version;
        }
        const planes = this.#planes;
        for (let i = 0; i < planes.length; i++) {
            this.#planeVersions[i] = planes[i].version;
        }
    }

    /**
     * Adds a `BrioTileMap` to this layer (once). Tile maps are drawn before the layer's objects, in insertion
     * order, and a change to any of them marks the layer dirty.
     *
     * @param map Tile map to add
     * @example
     * ```ts
     * groundLayer.addTileMap(BrioTileMap.fromTiled(json, { layer: "ground", tileset: tiles }));
     * ```
     */
    public addTileMap(map: BrioTileMap): void {
        if (this.#tileMaps.includes(map)) return;
        this.#tileMaps.push(map);
        this.#tileMapVersions.push(map.version);
        this.#dirty = true;
    }

    /**
     * Removes a `BrioTileMap` from this layer.
     *
     * @param map Tile map to remove
     * @returns `true` if removed
     * @example
     * ```ts
     * groundLayer.removeTileMap(oldMap);
     * ```
     */
    public removeTileMap(map: BrioTileMap): boolean {
        const idx = this.#tileMaps.indexOf(map);
        if (idx === -1) return false;
        this.#tileMaps.splice(idx, 1);
        this.#tileMapVersions.splice(idx, 1);
        this.#dirty = true;
        return true;
    }

    /**
     * Checks whether `map` is assigned to this layer.
     *
     * @param map Tile map to look up
     * @returns `true` if assigned
     * @example
     * ```ts
     * if (!groundLayer.hasTileMap(map)) groundLayer.addTileMap(map);
     * ```
     */
    public hasTileMap(map: BrioTileMap): boolean {
        return this.#tileMaps.includes(map);
    }

    /**
     * Tile maps of this layer in insertion order (the live list, mutated in place; do not modify it).
     *
     * @example
     * ```ts
     * for (const map of layer.tileMaps) console.log(map.name);
     * ```
     */
    public get tileMaps(): readonly BrioTileMap[] {
        return this.#tileMaps;
    }

    /**
     * Adds a `BrioRasterPlane` to this layer (once). Planes are drawn before the tile maps and the objects of the
     * layer, in insertion order. A plane fills its own rectangle of the viewport: the scroll, scale and zoom of the
     * layer do not move it.
     *
     * @param plane Plane to add
     * @example
     * ```ts
     * const track = new BrioRasterPlane("track", trackMap, { rect: { x: 0, y: 0.4, width: 1, height: 0.6 } });
     * groundLayer.addPlane(track);
     * ```
     */
    public addPlane(plane: BrioRasterPlane): void {
        if (this.#planes.includes(plane)) return;
        this.#planes.push(plane);
        this.#planeVersions.push(plane.version);
        this.#dirty = true;
    }

    /**
     * Removes a `BrioRasterPlane` from this layer.
     *
     * @param plane Plane to remove
     * @returns `true` if removed
     * @example
     * ```ts
     * groundLayer.removePlane(track);
     * ```
     */
    public removePlane(plane: BrioRasterPlane): boolean {
        const idx = this.#planes.indexOf(plane);
        if (idx === -1) return false;
        this.#planes.splice(idx, 1);
        this.#planeVersions.splice(idx, 1);
        this.#dirty = true;
        return true;
    }

    /** Raster planes of this layer in insertion order (the live list; do not modify it). */
    public get planes(): readonly BrioRasterPlane[] {
        return this.#planes;
    }

    /**
     * Adds a `BrioObject2D` to this layer and marks the internal object order as dirty.
     *
     * @param object Object to add
     * @example
     * ```ts
     * hudLayer.addObject(healthBar);
     * ```
     */
    public addObject(object: BrioObject2D): void {
        if (!this.#objects.includes(object)) {
            this.#objects.push(object);
            if (object.light2D) this.#lights.push(object.light2D);
            this.#orderDirty = true;
            this.#dirty = true;
        }
    }

    /**
     * Removes a `BrioObject2D` from this layer.
     *
     * @param object Object to remove
     * @returns `true` if removed
     */
    public removeObject(object: BrioObject2D): boolean {
        const idx = this.#objects.indexOf(object);
        if (idx !== -1) {
            this.#objects.splice(idx, 1);
            if (object.light2D) this.#lights.splice(this.#lights.indexOf(object.light2D), 1);
            this.#dirty = true;
            return true;
        }
        return false;
    }

    /** Number of objects assigned to this layer. */
    public get objectCount(): number {
        return this.#objects.length;
    }

    /**
     * Checks whether `object` is assigned to this layer.
     *
     * @param object Object to look up
     * @returns `true` if assigned
     */
    public hasObject(object: BrioObject2D): boolean {
        return this.#objects.includes(object);
    }

    /**
     * Returns the objects in this layer sorted by `transform.depth` (drawing order inside the layer).
     * Sorting happens in place and only when the order is dirty or a depth changed, detected by an
     * $O(n)$ allocation-free scan, so the game loop never allocates or sorts a fresh array per frame.
     *
     * @returns Read-only sorted array of `BrioObject2D` instances
     */
    public getSortedObjects(): readonly BrioObject2D[] {
        const objects = this.#objects;
        if (this.#ySort) return this.#sortByFeet();
        if (!this.#orderDirty) {
            for (let i = 1; i < objects.length; i++) {
                if (objects[i - 1].transform.depth > objects[i].transform.depth) {
                    this.#orderDirty = true;
                    break;
                }
            }
        }
        if (this.#orderDirty) {
            objects.sort(compareDepth);
            this.#orderDirty = false;
            this.#dirty = true;
        }
        return objects;
    }

    /** Sorts by depth, then by the bottom edge. Runs in every frame, so it takes the edges once and allocates nothing. */
    #sortByFeet(): readonly BrioObject2D[] {
        const objects = this.#objects;
        let sorted = true;
        for (let i = 0; i < objects.length; i++) {
            const object = objects[i];
            object.sortY = feetOf(object);
            if (sorted && i > 0 && compareFeet(objects[i - 1], object) > 0) sorted = false;
        }
        if (!sorted) {
            sortInPlace(objects, objects.length, compareFeet, this.#sortScratch);
            this.#dirty = true;
        }
        this.#orderDirty = false;
        return objects;
    }

    /**
     * Marks the internal object Z-order as needing a re-sort on the next `getSortedObjects()` call.
     */
    public markOrderDirty(): void {
        this.#orderDirty = true;
        this.#dirty = true;
    }
}
