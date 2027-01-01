import { describe, expect, it } from "vitest";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioRenderTarget } from "../../src/rendering/BrioRenderTarget";
import {
    bindTextureParameters,
    textureParameters,
    textureValue,
} from "../../src/rendering/gpu/TextureParameters";

describe("textureParameters()", () => {
    it("finds the textures of both hooks, each once", () => {
        const glsl = {
            fragment: `uniform sampler2D uImage;
// uniform sampler2D uOld;
uniform highp sampler2D uHeight; // @linear
uniform float uAmount; uniform sampler2D uMask; // from 0 to 1`,
            vertex: "uniform sampler2D uHeight; // @linear\nuniform sampler2D uWind;",
        };
        expect(textureParameters(glsl, "glsl")).toEqual([
            { name: "uImage", linear: false },
            { name: "uHeight", linear: true },
            { name: "uMask", linear: false },
            { name: "uWind", linear: false },
        ]);
        const wgsl = { fragment: "var a: texture_2d<f32>;\nvar b : texture_2d< f32 >; // @linear" };
        expect(textureParameters(wgsl, "wgsl")).toEqual([
            { name: "a", linear: false },
            { name: "b", linear: true },
        ]);
        expect(textureParameters(undefined, "glsl")).toEqual([]);
    });

    it("rejects more than four", () => {
        const fragment = Array.from({ length: 5 }, (_, i) => `uniform sampler2D u${i};`).join("\n");
        expect(() => textureParameters({ fragment }, "glsl")).toThrow(/5 textures.*limit of 4/);
    });
});

describe("bindTextureParameters()", () => {
    it("gives each texture its bindings and a sampler, on its own line", () => {
        const fragment = "var a: texture_2d<f32>;\nvar<private> x: f32;";
        const vertex = "\nvar b: texture_2d<f32>; // @linear";
        const textures = textureParameters({ fragment, vertex }, "wgsl");
        expect(bindTextureParameters(fragment, textures, 13)).toBe(
            "@group(1) @binding(13) var a: texture_2d<f32>; @group(1) @binding(14) var aSampler: sampler;\nvar<private> x: f32;",
        );
        expect(bindTextureParameters(vertex, textures, 13)?.split("\n")[1]).toBe(
            "@group(1) @binding(15) var b: texture_2d<f32>; @group(1) @binding(16) var bSampler: sampler; // @linear",
        );
        expect(bindTextureParameters(undefined, textures, 13)).toBeUndefined();
    });
});

describe("textureValue()", () => {
    it("takes the texture of the material before that of the game, and no render target", () => {
        const [own, shared] = [new BrioTexture("own.png"), new BrioTexture("shared.png")];
        expect(textureValue("uImage", { uImage: own }, { uImage: shared })).toBe(own);
        expect(textureValue("uImage", {}, { uImage: shared })).toBe(shared);
        expect(textureValue("uImage", { uImage: "#ffffff" }, {})).toBeUndefined();
        const screen = new BrioRenderTarget("rt", { width: 8, height: 8 });
        expect(textureValue("uImage", { uImage: screen.texture() }, {})).toBeUndefined();
    });
});
