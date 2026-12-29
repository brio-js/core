/** Most levels a `BrioLOD` holds. */
export const MAX_LOD_LEVELS = 8;

/** One level of detail of a `BrioLOD`. */
export interface BrioLODLevel {
    /** Name of the mesh drawn at this level. */
    mesh: string;
    /** Name of the material of this level (defaults to the object's own). */
    material?: string;
    /**
     * Smallest size on screen that uses this level: the diameter of the object's bounding sphere over the height of
     * the viewport. `0.25` is a quarter of the view.
     */
    screenSize: number;
}

/** Options of a `BrioLOD`. */
export interface BrioLODOptions {
    /**
     * Width of the band around each threshold, as a fraction of it, where the current level is kept (defaults to
     * `0.1`), so an object at the edge of two levels does not flicker between them.
     */
    hysteresis?: number;
}

/**
 * Levels of detail of an object: simpler meshes for when it is small on the screen. Assign it to
 * `BrioObject3D.lod`; the compositor picks the level of every object in every view by its size on screen, so one set
 * of thresholds holds for any field of view, resolution or split screen. On a `BrioInstancedMesh` each group of
 * instances picks its own level.
 *
 * An object smaller than the last threshold is not drawn. Give the last level `screenSize: 0` to always draw it.
 * `game.rendering.lod` turns selection off or shifts every threshold.
 *
 * @example
 * ```ts
 * crate.lod = new BrioLOD([
 *     { mesh: "mesh_crate", screenSize: 0.25 },
 *     { mesh: "mesh_crate_mid", screenSize: 0.08 },
 *     { mesh: "mesh_crate_box", screenSize: 0 },
 * ]);
 * ```
 */
export class BrioLOD {
    readonly #levels: readonly Readonly<BrioLODLevel>[];
    readonly #hysteresis: number;
    /** Thresholds of the levels, read by the compositor for every object. */
    readonly #sizes: Float64Array;

    /**
     * Creates the levels.
     *
     * @param levels One to eight levels, from the largest `screenSize` to the smallest
     * @param options Hysteresis
     * @throws {RangeError} When there is no level, too many, or their sizes do not decrease
     */
    constructor(levels: readonly BrioLODLevel[], options: BrioLODOptions = {}) {
        if (levels.length === 0 || levels.length > MAX_LOD_LEVELS) {
            throw new RangeError(
                `BrioLOD needs 1 to ${MAX_LOD_LEVELS} levels, got ${levels.length}.`,
            );
        }
        for (let i = 0; i < levels.length; i++) {
            const size = levels[i].screenSize;
            if (!(size >= 0) || (i > 0 && size >= levels[i - 1].screenSize)) {
                throw new RangeError(
                    `BrioLOD level ${i} has screenSize ${size}; sizes start at 0 or more and must decrease.`,
                );
            }
        }
        this.#levels = levels.map((level) => ({ ...level }));
        this.#sizes = Float64Array.from(levels, (level) => level.screenSize);
        this.#hysteresis = Math.min(0.9, Math.max(0, options.hysteresis ?? 0.1));
    }

    /** The levels, most detailed first. */
    public get levels(): readonly Readonly<BrioLODLevel>[] {
        return this.#levels;
    }

    /** Fraction of each threshold where the current level is kept. */
    public get hysteresis(): number {
        return this.#hysteresis;
    }

    /**
     * Level for a size on screen.
     *
     * @param sizes Sizes on screen; an array, so calls in the render loop allocate nothing
     * @param index Entry of `sizes` to use
     * @param current Level used last, kept inside the hysteresis band (`-1`: none, or not drawn)
     * @returns The level, or `levels.length` when the object is too small to draw
     * @example
     * ```ts
     * lod.select([0.3], 0, -1); // 0
     * ```
     */
    public select(sizes: ArrayLike<number>, index: number, current: number): number {
        const size = sizes[index];
        const thresholds = this.#sizes;
        const count = thresholds.length;
        let level = 0;
        while (level < count && size < thresholds[level]) level++;
        if (current < 0 || level === current) return level;
        if (level > current) {
            // Shrinking: the current level holds until its threshold is missed by the whole band
            while (current < level && size < thresholds[current] * (1 - this.#hysteresis))
                current++;
            return current;
        }
        // Growing: a finer level needs its threshold passed by the whole band
        while (current > level && size >= thresholds[current - 1] * (1 + this.#hysteresis))
            current--;
        return current;
    }
}
