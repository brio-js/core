import { describe, expect, it } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { must } from "../helpers/fake";
import { buildGLB } from "../helpers/glb";

/** A triangle with texture coordinates, one image and the materials given. */
function model(...materials: Record<string, unknown>[]): ArrayBuffer {
    const bin = new ArrayBuffer(64);
    new Float32Array(bin, 0, 9).set([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    new Float32Array(bin, 36, 6).set([0, 0, 1, 0, 0, 1]);
    const json = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: 64 }],
        bufferViews: [
            { buffer: 0, byteOffset: 0, byteLength: 36 },
            { buffer: 0, byteOffset: 36, byteLength: 24 },
            { buffer: 0, byteOffset: 60, byteLength: 4 },
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 1, componentType: 5126, count: 3, type: "VEC2" },
        ],
        images: [{ bufferView: 2, mimeType: "image/png" }],
        textures: [{ source: 0 }],
        materials,
        meshes: [
            {
                primitives: materials.map((_, material) => ({
                    attributes: { POSITION: 0, TEXCOORD_0: 1 },
                    material,
                })),
            },
        ],
        nodes: [{ mesh: 0 }],
        scenes: [{ nodes: [0] }],
        scene: 0,
    };
    return buildGLB(json, new Uint8Array(bin));
}

describe("material maps (R-03)", () => {
    it("derives the alpha mode from the cutoff, and sets the cutoff from the mode", () => {
        const material = new BrioMaterial("m");
        expect(material.alphaMode).toBe("opaque");
        material.alphaCutoff = 0.2;
        expect(material.alphaMode).toBe("mask");
        material.alphaMode = "blend";
        expect(material.alphaMode).toBe("blend");
        material.alphaMode = "opaque";
        expect(material.alphaCutoff).toBe(0);
        material.alphaMode = "mask";
        expect(material.alphaCutoff).toBe(0.5);
        expect(new BrioMaterial("n", { alphaMode: "mask", alphaCutoff: 0.1 }).alphaCutoff).toBe(
            0.1,
        );
    });

    it("gives an emissive map light of its own, and lists every texture", () => {
        const map = new BrioTexture("./glow.png");
        const material = new BrioMaterial("m", { emissiveMap: map, occlusionStrength: 3 });
        expect(material.emissive).toBe("#ffffff");
        expect(material.occlusionStrength).toBe(1);
        expect(material.hasDetailMaps).toBe(true);
        expect(material.textures).toEqual([map]);
        expect(new BrioMaterial("n", { texture: map }).hasDetailMaps).toBe(false);
    });

    it("reads the maps, factors and alpha mode of a glTF material", () => {
        const data = GLBLoader.parse(
            model(
                {
                    name: "full",
                    alphaMode: "BLEND",
                    pbrMetallicRoughness: {
                        baseColorTexture: { index: 0 },
                        metallicRoughnessTexture: { index: 0 },
                        roughnessFactor: 0.4,
                    },
                    normalTexture: { index: 0, scale: 0.5 },
                    occlusionTexture: { index: 0, strength: 0.25 },
                    emissiveTexture: { index: 0 },
                    emissiveFactor: [1, 0, 0],
                },
                { name: "plain", normalTexture: { index: 0, scale: "2" } },
                { name: "sign", extensions: { KHR_materials_unlit: {} } },
                {
                    name: "broken",
                    emissiveFactor: [1, 1, 1],
                    emissiveTexture: { index: 9 },
                },
            ),
            "m",
        );
        const [full, plain, sign, broken] = data.materials;
        expect(full).toMatchObject({
            shading: "standard",
            alphaMode: "blend",
            alphaCutoff: 0,
            metalness: 1,
            roughness: 0.4,
            normalScale: 0.5,
            occlusionStrength: 0.25,
            emissive: "#ff0000",
        });
        expect([plain.shading, plain.normalScale]).toEqual(["lambert", 1]);
        expect(sign.shading).toBe("unlit");
        // The factor alone would light the whole surface
        expect(broken.emissive).toBe("#000000");
        expect(must(data.pendingTextures).map((item) => item.slot)).toEqual([
            "texture",
            "normalMap",
            "metallicRoughnessMap",
            "occlusionMap",
            "emissiveMap",
            "normalMap",
        ]);
    });

    it("shades the materials of a model as asked, except the unlit ones", () => {
        const file = model({ name: "a" }, { name: "b", extensions: { KHR_materials_unlit: {} } });
        const data = GLBLoader.parse(file, "m", [], { shading: "standard" });
        expect(data.materials.map((material) => material.shading)).toEqual(["standard", "unlit"]);
    });

    it("applies KHR_texture_transform to the texture coordinates of the meshes of the material", () => {
        const transform = { offset: [0.5, 0], scale: [2, 4], rotation: Math.PI / 2 };
        const placed = { index: 0, extensions: { KHR_texture_transform: transform } };
        const data = GLBLoader.parse(
            model(
                { pbrMetallicRoughness: { baseColorTexture: placed }, normalTexture: placed },
                { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
                { pbrMetallicRoughness: { baseColorTexture: placed }, normalTexture: { index: 0 } },
            ),
            "m",
        );
        // Scaled, then turned (V goes to U), then moved
        const uvs = Array.from(data.meshes[0].uvs, (value) => Math.round(value * 1e6) / 1e6 + 0);
        expect(uvs).toEqual([0.5, 0, 0.5, -2, 4.5, 0]);
        expect(Array.from(data.meshes[1].uvs)).toEqual([0, 0, 1, 0, 0, 1]);
        expect(data.warnings).toHaveLength(1);
        expect(must(data.warnings)[0]).toMatch(/normalMap follows the first one/);
    });
});
