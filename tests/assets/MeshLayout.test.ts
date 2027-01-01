import { describe, expect, it } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { packUVs, UVUpdates } from "../../src/rendering/gpu/VertexUVs";
import {
    FEATURE_TANGENTS,
    FEATURE_UVS2,
    FEATURE_VERTEX_COLORS,
    meshFeatures,
} from "../../src/rendering/gpu/MaterialFeatures";
import { MorphState } from "../../src/objects/MorphState";
import { must } from "../helpers/fake";
import { buildGLB } from "../helpers/glb";

/** One triangle on the ground whose `u` grows along `+x`, and `v` along `v`. */
function triangle(v: 1 | -1 = 1): BrioMesh {
    return new BrioMesh(
        "mesh_triangle",
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1]),
        new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
        new Float32Array([0, 0, 1, 0, 0, v]),
        new Uint16Array([0, 2, 1]),
    );
}

const cross = (a: ArrayLike<number>, b: ArrayLike<number>): number[] => [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
];

describe("BrioMesh.computeTangents()", () => {
    it("points along u, with the third axis against v", () => {
        for (const v of [1, -1] as const) {
            const tangents = must(triangle(v).computeTangents().tangents, "tangents");
            expect([...tangents.slice(0, 3)]).toEqual([1, 0, 0]);
            const up = cross([0, 1, 0], tangents).map((c) => c * tangents[3]);
            expect(up[2]).toBe(-v);
        }
    });

    it("gives unit tangents across the normals, on the shapes of the engine", () => {
        for (const mesh of [
            BrioMesh.createBox("a", 1, 2, 3),
            BrioMesh.createSphere("b", 1, 8),
            BrioMesh.createTorus("c", 1, 0.3),
        ]) {
            const { tangents, normals, vertexCount } = mesh.computeTangents();
            const t = must(tangents, "tangents");
            for (let i = 0; i < vertexCount; i++) {
                const [x, y, z, w] = t.subarray(i * 4, i * 4 + 4);
                expect(Math.hypot(x, y, z)).toBeCloseTo(1, 5);
                expect(Math.abs(w)).toBe(1);
                const lean = x * normals[i * 3] + y * normals[i * 3 + 1] + z * normals[i * 3 + 2];
                expect(lean).toBeCloseTo(0, 5);
            }
        }
    });

    it("still gives a direction where there is no texture, and keeps its array", () => {
        const mesh = triangle();
        mesh.uvs.fill(0);
        const first = must(mesh.computeTangents().tangents, "tangents");
        expect(Math.hypot(first[0], first[1], first[2])).toBeCloseTo(1, 6);
        expect(mesh.computeTangents().tangents).toBe(first);
    });
});

describe("second texture coordinates", () => {
    it("checks the sizes and counts the changes of the layout", () => {
        const mesh = triangle();
        expect(() => mesh.setUVs2(new Float32Array(4))).toThrow(RangeError);
        expect(() => mesh.setTangents(new Float32Array(9))).toThrow(RangeError);
        const before = mesh.layoutVersion;
        mesh.setUVs2(new Float32Array(6));
        mesh.setUVs2(new Float32Array(6));
        expect(mesh.layoutVersion).toBe(before + 1);
        mesh.setUVs2(undefined);
        expect(mesh.uvs2).toBeUndefined();
        expect(mesh.layoutVersion).toBe(before + 2);
    });

    it("packs both coordinates, and only the vertices of which one changed", () => {
        const mesh = triangle().setUVs2(new Float32Array([5, 6, 7, 8, 9, 10]));
        const all = new Float32Array(12);
        packUVs(mesh, 0, 3, all);
        expect([...all]).toEqual([0, 0, 5, 6, 1, 0, 7, 8, 0, 1, 9, 10]);

        const updates = new UVUpdates();
        const range = { start: 0, end: 0 };
        let version = mesh.version;
        expect(updates.read(mesh, version, range)).toBe(false);
        mesh.markAttributeDirty("positions");
        expect(updates.read(mesh, version, range)).toBe(false);
        mesh.markAttributeDirty("uvs2", 2, 1);
        expect(updates.read(mesh, version, range)).toBe(true);
        expect(range).toEqual({ start: 2, end: 3 });
        expect([...updates.data]).toEqual([0, 1, 9, 10]);
        version = mesh.version;
        mesh.markAttributeDirty("uvs", 0, 1).markAttributeDirty("uvs2", 1, 1);
        expect(updates.read(mesh, version, range)).toBe(true);
        expect(range).toEqual({ start: 0, end: 2 });
    });

    it("adds to the shader only what the draw reads", () => {
        const mesh = triangle().computeTangents().setUVs2(new Float32Array(6));
        mesh.setColors(["#fff", "#fff", "#fff"]);
        const plain = new BrioMaterial("mat_plain");
        expect(meshFeatures(mesh, plain)).toBe(FEATURE_UVS2 | FEATURE_VERTEX_COLORS);
        plain.normalMap = new BrioTexture("tex_relief");
        expect(meshFeatures(mesh, plain) & FEATURE_TANGENTS).toBe(FEATURE_TANGENTS);
        plain.wireframe = true;
        expect(meshFeatures(mesh, plain)).toBe(FEATURE_UVS2);
    });

    it("keeps its own list of the maps that read them", () => {
        const maps: ("occlusionMap" | "texture")[] = ["occlusionMap"];
        const material = new BrioMaterial("mat_room", { uvs2Maps: maps });
        maps.push("texture");
        expect(material.uvs2Maps).toEqual(["occlusionMap"]);
        expect(material.uvs2Mask).toBe(8);
        material.uvs2Maps = ["texture", "emissiveMap"];
        expect(material.uvs2Mask).toBe(17);
    });
});

/** A triangle with both texture coordinates and tangents along +x, drawn by a node with `matrix`. */
function file(material: Record<string, unknown>, matrix?: number[]): ArrayBuffer {
    const bin = new ArrayBuffer(136);
    new Float32Array(bin).set([
        ...[0, 0, 0, 1, 0, 0, 0, 1, 0],
        ...[0, 0, 1, 0, 0, 1],
        ...[0.2, 0.2, 0.4, 0.2, 0.2, 0.4],
        ...[1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0, 1],
    ]);
    const view = (byteOffset: number, byteLength: number): object => ({
        buffer: 0,
        byteOffset,
        byteLength,
    });
    const accessor = (bufferView: number, type: string): object => ({
        bufferView,
        componentType: 5126,
        count: 3,
        type,
    });
    const json = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: 136 }],
        bufferViews: [view(0, 36), view(36, 24), view(60, 24), view(84, 48), view(132, 4)],
        accessors: [
            accessor(0, "VEC3"),
            accessor(1, "VEC2"),
            accessor(2, "VEC2"),
            accessor(3, "VEC4"),
        ],
        images: [{ bufferView: 4, mimeType: "image/png" }],
        textures: [{ source: 0 }],
        materials: [material],
        meshes: [
            {
                primitives: [
                    {
                        attributes: { POSITION: 0, TEXCOORD_0: 1, TEXCOORD_1: 2, TANGENT: 3 },
                        material: 0,
                    },
                ],
            },
        ],
        nodes: [{ mesh: 0, ...(matrix && { matrix }) }],
        scenes: [{ nodes: [0] }],
        scene: 0,
    };
    return buildGLB(json, new Uint8Array(bin));
}

const placed = (texCoord: number, transform: object): object => ({
    index: 0,
    texCoord,
    extensions: { KHR_texture_transform: transform },
});

describe("glTF tangents and second texture coordinates", () => {
    it("say which maps read the second ones, each set with its own placement", () => {
        const { meshes, materials, warnings } = GLBLoader.parse(
            file({
                pbrMetallicRoughness: { baseColorTexture: placed(0, { scale: [2, 2] }) },
                occlusionTexture: placed(1, { offset: [0.5, 0] }),
                emissiveTexture: placed(1, { offset: [0.5, 0] }),
            }),
        );
        expect(materials[0].uvs2Maps).toEqual(["occlusionMap", "emissiveMap"]);
        expect([...meshes[0].uvs]).toEqual([0, 0, 2, 0, 0, 2]);
        const uvs2 = must(meshes[0].uvs2, "uvs2");
        [0.7, 0.2, 0.9, 0.2, 0.7, 0.4].forEach((value, i) => expect(uvs2[i]).toBeCloseTo(value));
        expect(warnings).toEqual([]);
    });

    it("warns about a third set, and reads the first", () => {
        const { materials, warnings } = GLBLoader.parse(
            file({ occlusionTexture: { index: 0, texCoord: 2 } }),
        );
        expect(materials[0].uvs2Maps).toEqual([]);
        expect(must(warnings)[0]).toMatch(/texture coordinates 2/);
    });

    it("leaves out tangents that a turned normal map no longer follows", () => {
        const tangentsOf = (transform: object): Float32Array | undefined =>
            GLBLoader.parse(file({ normalTexture: placed(0, transform) })).meshes[0].tangents;
        expect(tangentsOf({ scale: [3, 2], offset: [1, 1] })).toBeDefined();
        expect(tangentsOf({ rotation: 1 })).toBeUndefined();
        expect(tangentsOf({ scale: [-1, 1] })).toBeUndefined();
    });

    it("bakes the transform of a node into the tangents", () => {
        // x goes to y and y to x, twice as large: a mirror
        const matrix = [0, 2, 0, 0, 2, 0, 0, 0, 0, 0, 2, 0, 0, 0, 0, 1];
        const { meshes } = GLBLoader.parse(file({}, matrix), "m", [], { bake: true });
        expect([...must(meshes[0].tangents, "tangents").slice(0, 4)]).toEqual([0, 1, 0, -1]);
    });

    it("go into a file and come back", async () => {
        const mesh = triangle()
            .computeTangents()
            .setUVs2(new Float32Array([0, 0, 0.5, 0, 0, 0.5]));
        const model = BrioModel.fromData("mdl_a", [mesh], [new BrioMaterial("mat_a")]);
        const read = GLBLoader.parse((await model.toGLB()).buffer, "mdl_a").meshes[0];
        expect(read.uvs2).toEqual(mesh.uvs2);
        expect(read.tangents).toEqual(mesh.tangents);
        expect(read.uvs).toEqual(mesh.uvs);
    });
});

describe("a morphed mesh", () => {
    it("has the second texture coordinates and the tangents of its source", () => {
        const mesh = triangle().computeTangents().setUVs2(new Float32Array(6));
        mesh.setMorphTargets([{ name: "up", positions: new Float32Array(9).fill(1) }]);
        const state = new MorphState();
        state.set("up", 1);
        const shape = state.apply(mesh);
        expect(shape).not.toBe(mesh);
        expect([shape.uvs2, shape.tangents]).toEqual([mesh.uvs2, mesh.tangents]);
    });
});
