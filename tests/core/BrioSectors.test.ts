import { describe, expect, it } from "vitest";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioSectors } from "../../src/core/BrioSectors";

const at = (x: number, y = 0, z = 0) => ({ x, y, z });

describe("BrioSectors", () => {
    it("finds the sector of a point in boxes, spheres and rooms of several volumes", () => {
        const sectors = new BrioSectors()
            .define("hall", {
                volume: [
                    { min: at(0, 0, 0), max: at(4, 3, 4) },
                    { min: at(4, 0, 0), max: at(8, 3, 1) },
                ],
            })
            .define("dome", { volume: { center: at(20), radius: 2 } })
            .define("nowhere");
        expect(sectors.sectorAt(at(2, 1, 3))).toBe("hall");
        expect(sectors.sectorAt(at(7, 1, 0.5))).toBe("hall");
        expect(sectors.sectorAt(at(7, 1, 3))).toBeUndefined();
        expect(sectors.sectorAt(at(21.9))).toBe("dome");
        expect(sectors.sectorAt(at(22.1))).toBeUndefined();
    });

    it("links sectors both ways, before or after they are defined", () => {
        const sectors = new BrioSectors().define("a", { sees: ["b"] }).define("b", { sees: ["c"] });
        expect(sectors.names).toEqual(["a", "b", "c"]);
        expect([sectors.canSee("a", "b"), sectors.canSee("b", "a")]).toEqual([true, true]);
        // Two links away
        expect(sectors.canSee("a", "c")).toBe(false);
        expect(sectors.canSee("a", "a")).toBe(true);
        expect(sectors.canSee("a", "unknown")).toBe(true);
        sectors.connect("a", "b").disconnect("b", "a");
        expect(sectors.canSee("a", "b")).toBe(false);
        expect(sectors.canSee("b", "c")).toBe(true);
    });

    it("forgets removed sectors and their links", () => {
        const sectors = new BrioSectors().define("a", { sees: ["b", "c"] });
        expect(sectors.remove("a")).toBe(true);
        expect(sectors.remove("a")).toBe(false);
        sectors.define("a");
        expect(sectors.canSee("a", "b")).toBe(false);
        sectors.clear();
        expect(sectors.size).toBe(0);
    });

    it("rejects empty names and volumes without a size", () => {
        const sectors = new BrioSectors();
        expect(() => sectors.define("")).toThrow(RangeError);
        const bad = [
            { center: at(0), radius: -1 },
            { center: at(Number.NaN), radius: 1 },
            { min: at(1), max: at(0) },
        ];
        for (const volume of bad) expect(() => sectors.define("a", { volume })).toThrow(RangeError);
        const high = { min: at(0, -Infinity, 0), max: at(1, Infinity, 1) };
        expect(sectors.define("a", { volume: high }).sectorAt(at(0.5, 900, 0.5))).toBe("a");
    });

    it("belongs to each scene and is cleared with it", () => {
        const scene = new BrioScene("level");
        scene.sectors.define("a");
        scene.destroy();
        expect(scene.sectors.size).toBe(0);
    });
});
