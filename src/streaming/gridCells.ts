import type { BrioStreamCell } from "./BrioWorldStreamer";

/** Measures of a world that is cut into equal cells, for `gridCells()`. */
export interface BrioCellGrid {
    /** Cells along X. */
    readonly columns: number;
    /** Cells along Z in a 3D world, and along Y in a 2D one. */
    readonly rows: number;
    /** Size of a cell, in world units: one number for square cells. */
    readonly cellSize: number | { readonly width: number; readonly length: number };
    /** Corner of the first cell, where both coordinates are lowest (the origin of the world by default). */
    readonly origin?: { readonly x: number; readonly y?: number; readonly z?: number };
    /** `"xz"` for the ground of a 3D world (default), `"xy"` for a 2D one. */
    readonly plane?: "xz" | "xy";
}

/** Place of one cell of a grid. */
export interface BrioGridPlace {
    /** Column, from `0`. */
    readonly column: number;
    /** Row, from `0`. */
    readonly row: number;
    /** X of its lowest corner. */
    readonly x: number;
    /** Z of its lowest corner in a 3D world, and Y in a 2D one. */
    readonly y: number;
}

/**
 * Cuts a world into the cells of a grid, for a `BrioWorldStreamer`.
 *
 * @param grid Measures of the grid
 * @param describe Gives what one cell holds
 * @returns The cells, named `cell_<column>_<row>` unless `describe` names them
 * @throws {RangeError} When the grid has no cells or a cell has no size
 * @example
 * ```ts
 * const cells = gridCells({ columns: 4, rows: 4, cellSize: 32 }, ({ column, row, x, y }) => ({
 *     *build() {
 *         for (let i = 0; i < 40; i++) yield tree(`tree_${column}_${row}_${i}`, x, y);
 *     },
 * }));
 * ```
 */
export function gridCells(
    grid: BrioCellGrid,
    describe: (place: BrioGridPlace) => Omit<BrioStreamCell, "name" | "min" | "max"> & {
        readonly name?: string;
    },
): BrioStreamCell[] {
    const { columns, rows, cellSize, origin, plane = "xz" } = grid;
    const width = typeof cellSize === "number" ? cellSize : cellSize.width;
    const length = typeof cellSize === "number" ? cellSize : cellSize.length;
    if (!(columns >= 1 && rows >= 1 && width > 0 && length > 0)) {
        throw new RangeError("gridCells: a grid needs cells, and the cells a size.");
    }
    const flat = plane === "xy";
    const cells: BrioStreamCell[] = [];
    for (let row = 0; row < rows; row++) {
        for (let column = 0; column < columns; column++) {
            const x = (origin?.x ?? 0) + column * width;
            const y = ((flat ? origin?.y : origin?.z) ?? 0) + row * length;
            cells.push({
                name: `cell_${column}_${row}`,
                min: flat ? { x, y } : { x, z: y },
                max: flat ? { x: x + width, y: y + length } : { x: x + width, z: y + length },
                ...describe({ column, row, x, y }),
            });
        }
    }
    return cells;
}
