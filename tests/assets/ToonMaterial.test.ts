import { describe, expect, it } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import {
    FEATURE_LIT,
    FEATURE_TOON,
    materialFeatures,
    secondSurfaceParameter,
} from "../../src/rendering/gpu/MaterialFeatures";

describe("toon shading (R-03)", () => {
    it("has 3 steps, and keeps them whole and in range", () => {
        const material = new BrioMaterial("mat", { shading: "toon" });
        expect(material.toonSteps).toBe(3);
        material.toonSteps = 4.4;
        expect(material.toonSteps).toBe(4);
        material.toonSteps = 0;
        expect(material.toonSteps).toBe(2);
        expect(new BrioMaterial("many", { toonSteps: 99 }).toonSteps).toBe(16);
    });

    it("is a lit variant that sends its steps in the place of the metalness", () => {
        const material = new BrioMaterial("mat", { shading: "toon", toonSteps: 5, metalness: 1 });
        expect(materialFeatures(material, 0)).toBe(FEATURE_LIT | FEATURE_TOON);
        expect(secondSurfaceParameter(material)).toBe(5);
        material.shading = "standard";
        expect(secondSurfaceParameter(material)).toBe(1);
    });
});
