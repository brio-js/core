import { afterEach, describe, expect, it } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { must } from "../helpers/fake";
import { buildGLB, packBuffers } from "../helpers/glb";

// `COLOR_0` of glTF: three or four components, as floats or normalized integers, linear.

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
});

/** A triangle whose vertices have `colors`, with a material of `alphaMode` when given. */
function triangle(colors: ArrayBufferView, accessor: object, alphaMode?: string): ArrayBuffer {
    const { bin, views } = packBuffers([new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]), colors]);
    const json = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            { bufferView: 0, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 1, count: 3, ...accessor },
        ],
        ...(alphaMode ? { materials: [{ alphaMode }] } : {}),
        meshes: [
            {
                primitives: [
                    {
                        attributes: { POSITION: 0, COLOR_0: 1 },
                        ...(alphaMode ? { material: 0 } : {}),
                    },
                ],
            },
        ],
        nodes: [{ mesh: 0 }],
    };
    return buildGLB(json, bin);
}

describe("glTF vertex colors", () => {
    it("reads three floats per vertex as opaque colors", async () => {
        const data = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 0.5]);
        const file = triangle(data, { componentType: 5126, type: "VEC3" });
        const { meshes } = await GLBLoader.parse(file, "m");
        expect([...must(meshes[0].colors)]).toEqual([1, 0, 0, 1, 0, 1, 0, 1, 0, 0, 0.5, 1]);
    });

    it("reads normalized bytes, whose alpha counts when the material blends", async () => {
        const data = new Uint8Array([255, 0, 0, 51, 0, 255, 0, 255, 0, 0, 255, 0]);
        const accessor = { componentType: 5121, type: "VEC4", normalized: true };
        const blend = await GLBLoader.parse(triangle(data, accessor, "BLEND"), "m");
        const colors = must(blend.meshes[0].colors);
        expect([colors[0], colors[7], colors[11]]).toEqual([1, 1, 0]);
        expect(colors[3]).toBeCloseTo(0.2);
        const opaque = await GLBLoader.parse(triangle(data, accessor, "OPAQUE"), "m");
        expect(must(opaque.meshes[0].colors)[3]).toBe(1);
    });

    it("warns about colors that do not match the vertices", async () => {
        const data = new Float32Array([1, 0, 0]);
        const file = triangle(data, { componentType: 5126, type: "SCALAR" });
        const { meshes, warnings } = await GLBLoader.parse(file, "m");
        expect(meshes[0].colors).toBeUndefined();
        expect(must(warnings).join()).toContain("vertex colors");
    });

    it("writes them with toGLB() and reads them back", async () => {
        const mesh = BrioMesh.createPlane("plane", 1, 1, 1);
        mesh.setColors(["#ff0000", "#00ff00", "#0000ff", "#808080"]);
        const model = BrioModel.fromData("m", [mesh], [new BrioMaterial("mat")]);
        const bytes = await model.toGLB();
        globalThis.fetch = () => Promise.resolve(new Response(bytes));
        const loaded = await new BrioModel("copy", "file.glb").load();
        const [copy] = [...loaded.meshes.values()];
        expect(copy.colors).toEqual(mesh.colors);
    });
});
