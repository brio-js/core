import { describe, expect, it, vi } from "vitest";
import { SKIN_FLOATS, type SubmittedSkin } from "../../src/rendering/gpu/RenderSubmission";
import { BONES_PER_ROW, SkinPalette } from "../../src/rendering/gpu/SkinPalette";

let nextId = 1;

function skin(
    count: number,
    value: number = 1,
): { -readonly [K in keyof SubmittedSkin]: SubmittedSkin[K] } {
    return {
        matrices: new Float32Array(count * SKIN_FLOATS).fill(value),
        count,
        version: 1,
        id: nextId++,
    };
}

/** One pass that draws `skins`; returns their places and the rows it copies. */
function pass(palette: SkinPalette, skins: readonly SubmittedSkin[]): [number[], number, number] {
    const bases = skins.map((s) => palette.assign(s));
    const rows: [number, number] = [palette.dirtyFrom, palette.dirtyTo];
    palette.uploaded();
    palette.reset();
    return [bases, ...rows];
}

describe("SkinPalette", () => {
    it("places each skin once per pass and copies its matrices", () => {
        const palette = new SkinPalette(() => {});
        const a = skin(3, 5);
        const b = skin(2, 7);
        expect(palette.used).toBe(false);
        expect([palette.assign(a), palette.assign(b), palette.assign(a)]).toEqual([0, 3, 0]);
        expect(palette.used).toBe(true);
        expect(palette.data[0]).toBe(5);
        expect(palette.data[3 * SKIN_FLOATS]).toBe(7);
        palette.reset();
        expect(palette.used).toBe(false);
    });

    it("copies nothing again while no skin changes", () => {
        const palette = new SkinPalette(() => {});
        const skins = [skin(BONES_PER_ROW), skin(BONES_PER_ROW), skin(BONES_PER_ROW)];
        expect(pass(palette, skins)).toEqual([[0, BONES_PER_ROW, 2 * BONES_PER_ROW], 0, 3]);
        const [, from, to] = pass(palette, skins);
        expect(to).toBeLessThanOrEqual(from);
    });

    it("copies only the rows of the skins that moved", () => {
        const palette = new SkinPalette(() => {});
        const skins = [skin(BONES_PER_ROW), skin(BONES_PER_ROW), skin(BONES_PER_ROW)];
        pass(palette, skins);
        skins[1].version++;
        skins[1].matrices.fill(9);
        expect(pass(palette, skins).slice(1)).toEqual([1, 2]);
        expect(palette.data[BONES_PER_ROW * SKIN_FLOATS]).toBe(9);
    });

    it("writes the skins after one that left again", () => {
        const palette = new SkinPalette(() => {});
        const [a, b, c] = [skin(BONES_PER_ROW, 1), skin(2, 2), skin(3, 3)];
        pass(palette, [a, b, c]);
        expect(pass(palette, [a, c])).toEqual([[0, BONES_PER_ROW], 1, 2]);
        expect(palette.data[BONES_PER_ROW * SKIN_FLOATS]).toBe(3);
        // The first pass is drawn again: what replaced its second skin must not be taken for it
        expect(pass(palette, [a, b, c])[0]).toEqual([0, BONES_PER_ROW, BONES_PER_ROW + 2]);
        expect(palette.data[BONES_PER_ROW * SKIN_FLOATS]).toBe(2);
        expect(palette.data[(BONES_PER_ROW + 2) * SKIN_FLOATS]).toBe(3);
    });

    it("copies every row in use into a new texture", () => {
        const palette = new SkinPalette(() => {});
        const skins = [skin(BONES_PER_ROW), skin(BONES_PER_ROW)];
        pass(palette, skins);
        for (const s of skins) palette.assign(s);
        palette.invalidate();
        expect([palette.dirtyFrom, palette.dirtyTo]).toEqual([0, 2]);
    });

    it("keeps its matrices when it grows", () => {
        const palette = new SkinPalette(() => {});
        palette.assign(skin(4, 4));
        const { rows } = palette;
        palette.assign(skin(rows * BONES_PER_ROW, 6));
        expect(palette.rows).toBeGreaterThan(rows);
        expect(palette.data[0]).toBe(4);
    });

    it("refuses what no texture can hold and says so once", () => {
        const full = vi.fn();
        const palette = new SkinPalette(full);
        const huge = { matrices: new Float32Array(0), count: 1e7, version: 1, id: 0 };
        expect(palette.assign(huge)).toBe(-1);
        expect(palette.assign(huge)).toBe(-1);
        expect(full).toHaveBeenCalledOnce();
        expect(palette.assign(skin(2))).toBe(0);
    });
});
