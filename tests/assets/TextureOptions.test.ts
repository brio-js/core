import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioTexture } from "../../src/assets/BrioTexture";
import {
    applyGLTFSampler,
    gltfSamplerOf,
    type GLTFSampler,
} from "../../src/assets/loaders/gltfSampler";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { textureSampling } from "../../src/rendering/gpu/TextureSampling";
import { must } from "../helpers/fake";

afterEach(() => vi.unstubAllGlobals());

/** A texture that samples as the glTF `sampler` says. */
function sampled(sampler: GLTFSampler | undefined): BrioTexture {
    const texture = new BrioTexture("");
    applyGLTFSampler(texture, sampler);
    return texture;
}

describe("texture options", () => {
    it("follow filter and wrap until one is set by itself", () => {
        const texture = new BrioTexture("");
        expect(textureSampling(texture)).toEqual({
            magLinear: true,
            minLinear: true,
            mipmaps: true,
            anisotropic: true,
            wrapU: "repeat",
            wrapV: "repeat",
        });
        texture.filter = "nearest";
        texture.wrap = "clamp";
        expect(textureSampling(texture)).toMatchObject({
            magLinear: false,
            minLinear: false,
            mipmaps: false,
            anisotropic: false,
            wrapU: "clamp",
            wrapV: "clamp",
        });
        // Blocky up close and smooth far away; WebGPU has no anisotropy with a nearest filter
        texture.minFilter = "linear";
        texture.wrapV = "mirror";
        expect(textureSampling(texture)).toMatchObject({
            magLinear: false,
            minLinear: true,
            mipmaps: true,
            anisotropic: false,
            wrapU: "clamp",
            wrapV: "mirror",
        });
        texture.mipmaps = false;
        expect(textureSampling(texture).mipmaps).toBe(false);
    });

    it.each<[string, GLTFSampler]>([
        ["smooth", { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }],
        ["pixel art", { magFilter: 9728, minFilter: 9728, wrapS: 33071, wrapT: 33071 }],
        ["without mipmaps", { magFilter: 9729, minFilter: 9729, wrapS: 33648, wrapT: 10497 }],
        ["blocky up close", { magFilter: 9728, minFilter: 9987, wrapS: 10497, wrapT: 33071 }],
        ["nearest with mipmaps", { magFilter: 9728, minFilter: 9986, wrapS: 10497, wrapT: 33648 }],
    ])("read and write the glTF sampler of an image that is %s", (_, sampler) => {
        expect(gltfSamplerOf(sampled(sampler))).toEqual(sampler);
    });

    it("keep the defaults for what a sampler leaves out", () => {
        const defaults = { magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 };
        expect(gltfSamplerOf(sampled({}))).toEqual(defaults);
        expect(gltfSamplerOf(sampled(undefined))).toEqual(defaults);
        // Nearest both ways is pixel art for the rest of the engine too
        expect(sampled({ magFilter: 9728, minFilter: 9728 }).filter).toBe("nearest");
    });

    it("separate the textures of one glTF image that are sampled in different ways", async () => {
        vi.stubGlobal(
            "createImageBitmap",
            vi.fn(async () => ({ width: 1, height: 1, close() {} })),
        );
        const json = {
            asset: { version: "2.0" },
            images: [{ uri: "data:image/png;base64,AAAA" }],
            samplers: [{ wrapS: 33071, wrapT: 33071 }, { magFilter: 9728 }],
            textures: [
                { source: 0, sampler: 0 },
                { source: 0, sampler: 1 },
                { source: 0, sampler: 0 },
            ],
            materials: [0, 1, 2].map((index) => ({
                pbrMetallicRoughness: { baseColorTexture: { index } },
            })),
        };
        const data = GLBLoader.extractModelData(json, new ArrayBuffer(0), "m");
        expect(await GLBLoader.decodeTextures(data)).toEqual([]);
        const [a, b, c] = data.materials.map((material) => must(material.texture));
        expect(a).toBe(c);
        expect(a.wrap).toBe("clamp");
        expect([b.wrap, b.magFilter, b.minFilter]).toEqual(["repeat", "nearest", undefined]);
    });
});

describe("BrioTexture.fromData", () => {
    it("decodes pixels without touching them", async () => {
        class Pixels {
            constructor(
                readonly data: Uint8ClampedArray,
                readonly width: number,
                readonly height: number,
            ) {}
        }
        const decode = vi.fn(async (image: Pixels, _options: ImageBitmapOptions) => ({
            width: image.width,
            height: image.height,
        }));
        vi.stubGlobal("ImageData", Pixels);
        vi.stubGlobal("createImageBitmap", decode);
        const data = new Uint8Array([1, 2, 3, 4, 5, 6, 7, 0]);
        const texture = await BrioTexture.fromData("lut", data, 2, 1);
        expect([texture.src, texture.width, texture.height, texture.isDecoded]).toEqual([
            "lut",
            2,
            1,
            true,
        ]);
        expect([...decode.mock.calls[0][0].data]).toEqual([...data]);
        expect(decode.mock.calls[0][1]).toEqual({
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
        });
    });

    it("rejects pixels that do not fill the image", async () => {
        await expect(BrioTexture.fromData("lut", new Uint8Array(4), 2, 1)).rejects.toThrow(
            "2x1 pixels need 8 values, got 4",
        );
    });
});
