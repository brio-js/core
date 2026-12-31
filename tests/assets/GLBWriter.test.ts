import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioSkeleton } from "../../src/animation/BrioSkeleton";
import { BrioSkinBinder } from "../../src/animation/BrioSkinBinder";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioSkinnedMesh } from "../../src/objects/BrioSkinnedMesh";
import { must } from "../helpers/fake";
import { buildFeatureGLB, buildSkinnedGLB } from "../helpers/glb";
import { jsonObject } from "../helpers/json";

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

function load(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>, name = "m"): Promise<BrioModel> {
    globalThis.fetch = () => Promise.resolve(new Response(bytes));
    return new BrioModel(name, "file.glb").load();
}

/** The JSON chunk of a GLB file. */
function jsonOf(bytes: Uint8Array<ArrayBuffer>): Record<string, unknown> {
    const length = new DataView(bytes.buffer).getUint32(12, true);
    return jsonObject(new TextDecoder().decode(bytes.subarray(20, 20 + length)));
}

/** Everything a model holds, as plain data. */
function contentOf(model: BrioModel) {
    return {
        meshes: [...model.meshes.values()].map((mesh) => ({
            name: mesh.name,
            arrays: [mesh.positions, mesh.normals, mesh.uvs, mesh.indices],
            skinning: [mesh.joints, mesh.weights],
        })),
        materials: [...model.materials.values()].map((material) => ({
            name: material.name,
            color: material.color,
            opacity: material.opacity,
            alphaCutoff: material.alphaCutoff,
            doubleSided: material.doubleSided,
            glow: [material.emissive, material.emissiveIntensity],
        })),
        // By name: a skinned mesh leaves its place in the tree of the file and is written as a root
        nodes: [...model.nodes]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map(({ light, parent, ...node }) => ({
                ...node,
                parent: model.nodes[parent]?.name,
                // The inner cone and the intensity go through another unit
                light: light && {
                    ...light,
                    intensity: light.intensity.toFixed(9),
                    penumbra: light.penumbra.toFixed(5),
                },
            })),
        skins: model.skins.map((skin) => [skin?.name, skin?.joints, skin?.inverseBind]),
        bones: [model.skeleton?.boneNames, model.skeleton?.parents, model.skeleton?.rest],
        clips: [...model.clips.values()].map((clip) => clip.toJSON()),
        box: model.boundingBox,
    };
}

describe("BrioModel.toGLB", () => {
    it.each([
        ["a skinned model", buildSkinnedGLB],
        ["a tree with lights, levels, shared meshes and all track kinds", buildFeatureGLB],
    ])("gives the same data when %s is written and loaded again", async (_, build) => {
        const first = await load(build());
        const second = await load(await first.toGLB());
        expect(second.warnings).toEqual([]);
        expect(contentOf(second)).toEqual(contentOf(first));
        expect(first.nodes.length).toBeGreaterThan(2);
    });

    it("saves a character made in code, with its events, loop and duration", async () => {
        const skeleton = BrioSkeleton.create("worm", [
            { name: "tail" },
            { name: "head", parent: "tail", position: [0, 1, 0] },
        ]);
        const nod = new BrioAnimationClip("nod", { loop: false, duration: 2 })
            .rotation("head", [0, 1], [0, 0, 0, 1, 0, 0, 0.6, 0.8])
            .addEvent(0.5, "crack");
        const { mesh, skin } = BrioSkinBinder.bind(
            BrioMesh.createCylinder("tube", 0.2, 0.2, 2),
            skeleton,
        );
        const model = BrioModel.fromData(
            "worm",
            [mesh, BrioMesh.createBox("hat")],
            [new BrioMaterial("skin", { color: "#336699" })],
            { skeleton, skin, clips: [nod] },
        );
        const direct = model.instantiate("a");
        const loaded = await load(await model.toGLB(), "worm");
        const again = loaded.instantiate("b");
        for (const root of [direct, again]) {
            const parts = root.children.filter((child) => child instanceof BrioSkinnedMesh);
            expect(parts).toHaveLength(1);
            const animator = must(root.animator, "animator");
            const events: string[] = [];
            animator.onEvent("crack", () => events.push("crack"));
            animator.play("nod").update(1);
            expect(events).toEqual(["crack"]);
            const bone = animator.skeleton.boneIndex("head");
            expect(animator.pose.local[bone * 10 + 5]).toBeCloseTo(0.6);
        }
        const clip = must(loaded.clips.get("nod"), "clip");
        expect([clip.loop, clip.duration]).toEqual([false, 2]);
        expect([...loaded.meshes.keys()]).toEqual(["worm/tube_skinned", "worm/hat"]);
        expect(must(loaded.materials.get("worm/skin")).color).toBe("#336699");
    });

    it("ignores saved clip data that is not valid", async () => {
        const model = BrioModel.fromData("m", [BrioMesh.createBox("box")], [], {
            skeleton: BrioSkeleton.create("s", [{ name: "a" }]),
            clips: [new BrioAnimationClip("c").translation("a", [0, 1], [0, 0, 0, 1, 0, 0])],
        });
        const bytes = await model.toGLB();
        const bad = {
            brio: { loop: "no", duration: -1, events: [1, { time: "x", name: "e" }, null] },
        };
        const text = JSON.stringify(jsonOf(bytes)).replace(
            '"name":"c"',
            `"name":"c","extras":${JSON.stringify(bad)}`,
        );
        const json = new TextEncoder().encode(text.padEnd(Math.ceil(text.length / 4) * 4));
        const rest = bytes.subarray(20 + new DataView(bytes.buffer).getUint32(12, true));
        const edited = new Uint8Array(20 + json.length + rest.length);
        edited.set(bytes.subarray(0, 20));
        edited.set(json, 20);
        edited.set(rest, 20 + json.length);
        const header = new DataView(edited.buffer);
        header.setUint32(8, edited.length, true);
        header.setUint32(12, json.length, true);
        const clip = must((await load(edited)).clips.get("c"), "clip");
        expect([clip.loop, clip.duration, clip.events]).toEqual([true, 1, []]);
    });

    it("writes the look of materials, and stores a shared array once", async () => {
        const box = BrioMesh.createBox("box");
        const twin = new BrioMesh("twin", box.positions, box.normals, box.uvs, box.indices);
        const bytes = await BrioModel.fromData(
            "m",
            [box, twin],
            [
                new BrioMaterial("metal", {
                    shading: "standard",
                    roughness: 0.25,
                    metalness: 0.75,
                }),
                new BrioMaterial("sign", { shading: "unlit", color: "#ff0000", opacity: 0.5 }),
            ],
        ).toGLB();
        const json = jsonOf(bytes);
        expect(json.accessors).toHaveLength(4);
        expect(json.extensionsUsed).toEqual(["KHR_materials_unlit"]);
        expect(json.materials).toMatchObject([
            {
                name: "metal",
                pbrMetallicRoughness: { roughnessFactor: 0.25, metallicFactor: 0.75 },
            },
            {
                name: "sign",
                alphaMode: "BLEND",
                extensions: { KHR_materials_unlit: {} },
                pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.5] },
            },
        ]);
        expect(json.meshes).toMatchObject([
            { primitives: [{ material: 0 }] },
            { primitives: [{ material: 1 }] },
        ]);
        expect(bytes.byteLength % 4).toBe(0);
    });

    it("writes a model without geometry", async () => {
        const model = await load(await new BrioModel("empty", "").toGLB());
        expect([model.meshes.size, model.nodes.length, model.warnings.length]).toEqual([0, 0, 0]);
    });

    it("copies image files, stores other pixels as PNG, and warns about what it cannot read", async () => {
        const png = new Uint8Array([137, 80, 78, 71]);
        const drawn: unknown[] = [];
        const shared = new BrioTexture("https://example.test/wood.png");
        shared.filter = "nearest";
        const bitmap = { width: 2, height: 2 } as ImageBitmap;
        const model = BrioModel.fromData(
            "m",
            [BrioMesh.createBox("box")],
            [
                new BrioMaterial("a", { texture: shared }),
                new BrioMaterial("b", { texture: shared }),
                new BrioMaterial("c", { texture: new BrioTexture("label", bitmap) }),
            ],
        );
        globalThis.fetch = () =>
            Promise.resolve(new Response(png, { headers: { "content-type": "image/png" } }));
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => {});
        const without = jsonOf(await model.toGLB());
        expect(without.images).toHaveLength(1);
        expect(without.samplers).toEqual([
            { magFilter: 9728, minFilter: 9728, wrapS: 10497, wrapT: 10497 },
        ]);
        expect(without.materials).toMatchObject([
            { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
            { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
            { pbrMetallicRoughness: { metallicFactor: 0 } },
        ]);
        expect(report).toHaveBeenCalledTimes(1);
        expect(report.mock.calls[0][1]).toMatch(/texture 'label' of model 'm' was left out/);

        vi.stubGlobal(
            "OffscreenCanvas",
            class {
                getContext() {
                    return { drawImage: (image: unknown) => drawn.push(image) };
                }
                convertToBlob(options: BlobPropertyBag) {
                    return Promise.resolve(new Blob([png], options));
                }
            },
        );
        expect(jsonOf(await model.toGLB()).images).toHaveLength(2);
        expect(drawn).toEqual([bitmap]);
    });
});
