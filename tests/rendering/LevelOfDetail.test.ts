import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioPose, BrioSkeleton, BrioSkin } from "../../src/animation/BrioSkeleton";
import { BrioLOD } from "../../src/assets/BrioLOD";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import type { RenderBackend } from "../../src/index";
import { Matrix4 } from "../../src/math/index";
import { BrioInstancedMesh } from "../../src/objects/BrioInstancedMesh";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioSkinnedMesh } from "../../src/objects/BrioSkinnedMesh";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type { LegacyRenderBackend } from "../../src/rendering/contracts/RenderBackend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { buildGLB, packBuffers, type GLTFFixture } from "../helpers/glb";
import { createRecordingContext } from "../helpers/recordingContext";

const LEVELS = [
    { mesh: "mesh_full", screenSize: 0.3 },
    { mesh: "mesh_mid", material: "mat_mid", screenSize: 0.1 },
    { mesh: "mesh_low", screenSize: 0.02 },
];

describe("BrioLOD", () => {
    it("picks the first level whose size is reached", () => {
        const lod = new BrioLOD(LEVELS);
        const sizes = [0.5, 0.3, 0.29, 0.1, 0.05, 0.01];
        expect(sizes.map((_, i) => lod.select(sizes, i, -1))).toEqual([0, 0, 1, 1, 2, 3]);
    });

    it("keeps the current level inside the hysteresis band, both ways", () => {
        const lod = new BrioLOD(LEVELS);
        const at = (size: number, current: number): number => lod.select([size], 0, current);
        expect(at(0.28, 0)).toBe(0);
        expect(at(0.26, 0)).toBe(1);
        expect(at(0.32, 1)).toBe(1);
        expect(at(0.34, 1)).toBe(0);
        // A jump goes straight to its level
        expect(at(0.005, 0)).toBe(3);
        expect(at(0.9, 3)).toBe(0);
        // Not drawn, and back
        expect(at(0.021, 3)).toBe(3);
        expect(at(0.023, 3)).toBe(2);
    });

    it("rejects levels that do not get smaller", () => {
        expect(() => new BrioLOD([])).toThrow(/1 to 8/);
        expect(() => new BrioLOD([LEVELS[1], LEVELS[0]])).toThrow(/must decrease/);
        expect(() => new BrioLOD([{ mesh: "m", screenSize: Number.NaN }])).toThrow(RangeError);
    });
});

describe("visibility in a game", () => {
    beforeEach(() => stubCanvasContext(() => createRecordingContext().ctx));
    afterEach(() => vi.restoreAllMocks());

    async function start(objects: () => BrioObject3D[]) {
        const renderMesh3D = vi.fn();
        const backend = fake<LegacyRenderBackend>({
            backendType: "webgl2",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            setLights: vi.fn(),
            setPassParameters: vi.fn(),
            renderMesh3D,
            renderShadowCaster3D: vi.fn(),
            endFrame: vi.fn(),
            dispose: vi.fn(),
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(
            fake<RenderBackend>(backend as object),
        );
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        const camera = new BrioCamera3D("cam", { position: { x: 0, y: 0, z: 10 } });
        game.preload(() => [
            BrioMesh.createBox("mesh_full"),
            BrioMesh.createBox("mesh_mid"),
            BrioMesh.createBox("mesh_low"),
            BrioMesh.createBox("mesh_own", 1, 1, 1),
            BrioMesh.createBox("mesh_plain", 1, 1, 1),
            new BrioMaterial("mat_mid", { color: "#00ff00" }),
        ]).load(() => [camera, ...objects()]);
        await game.ready();
        /** Meshes drawn by one frame seen from `z`, with their materials. */
        const drawnFrom = (z: number): string[] => {
            camera.position.z = z;
            renderMesh3D.mockClear();
            game.renderFrame();
            return renderMesh3D.mock.calls.map((call) => {
                const [mesh, material] = call as [BrioMesh, BrioMaterial];
                return `${mesh.name}/${material.name}`;
            });
        };
        return { game, camera, drawnFrom };
    }

    it("tells a pose how large its character is, by its largest mesh", async () => {
        const pose = new BrioPose(BrioSkeleton.create("s", [{ name: "root" }]));
        const skin = new BrioSkin("k", Uint32Array.of(0));
        const { camera, drawnFrom } = await start(() =>
            [1, 2, 0.5].map((scale, i) => {
                const part = new BrioSkinnedMesh(`part${i}`, "mesh_plain", "", pose, skin);
                part.transform.scale = { x: scale, y: scale, z: scale };
                return part;
            }),
        );
        drawnFrom(10);
        const near = pose.screenSize[0];
        // The sphere around a box of 2 units, 10 units away in a view of 60 degrees or so
        expect(near).toBeGreaterThan(0.1);
        expect(near).toBeLessThan(0.5);
        drawnFrom(20);
        expect(pose.screenSize[0]).toBeCloseTo(near / 2);
        // Out of view it keeps its size
        camera.far = 5;
        expect(drawnFrom(10)).toEqual([]);
        expect(pose.screenSize[0]).toBeCloseTo(near / 2);
    });

    it("draws coarser meshes as an object gets smaller, then nothing", async () => {
        const { game, drawnFrom } = await start(() => {
            const box = new BrioObject3D("box", "mesh_full", "");
            box.lod = new BrioLOD(LEVELS);
            return [box];
        });
        expect(drawnFrom(4)).toEqual(["mesh_full/mat_brio_default"]);
        expect(game.renderStats.lodLevels.slice(0, 3)).toEqual([1, 0, 0]);
        expect(drawnFrom(10)).toEqual(["mesh_mid/mat_mid"]);
        expect(drawnFrom(40)).toEqual(["mesh_low/mat_brio_default"]);
        expect(game.renderStats.lodLevels.slice(0, 3)).toEqual([0, 0, 1]);
        expect(drawnFrom(200)).toEqual([]);
        expect(game.renderStats.objects3DTooFar).toBe(1);

        // No flicker while the camera swings around a threshold
        const swing = new Set<string>();
        drawnFrom(4);
        for (let i = 0; i < 20; i++) {
            for (const name of drawnFrom(5 + (i % 2) * 0.2)) swing.add(name);
        }
        expect(swing.size).toBe(1);

        game.rendering.lod = { bias: 10 };
        expect(drawnFrom(10)).toEqual(["mesh_full/mat_brio_default"]);
        game.rendering.lod = { maxLevel: 2 };
        expect(drawnFrom(4)).toEqual(["mesh_low/mat_brio_default"]);
        game.rendering.lod = { enabled: false };
        expect(drawnFrom(200)).toEqual(["mesh_full/mat_brio_default"]);
    });

    it("measures the size in an orthographic view without the distance", async () => {
        const { game, camera } = await start(() => {
            const box = new BrioObject3D("box", "mesh_full", "");
            box.lod = new BrioLOD(LEVELS);
            return [box];
        });
        camera.cullingMask = 0;
        const flat = new BrioCamera3D("flat", { projection: "orthographic", orthoSize: 5 });
        game.addCamera(flat);
        for (const z of [10, 90]) {
            flat.position.z = z;
            game.renderFrame();
            expect(game.renderStats.lodLevels.slice(0, 3)).toEqual([0, 1, 0]);
        }
    });

    it("picks a level for each group of instances", async () => {
        let field: BrioInstancedMesh | undefined;
        const { game, drawnFrom } = await start(() => {
            field = new BrioInstancedMesh("field", "mesh_full", "", 400);
            for (let i = 0; i < 400; i++) {
                const m = Matrix4.create();
                field.setMatrixAt(
                    i,
                    Matrix4.translate(m, m, { x: (i % 4) - 1.5, y: 0, z: -i * 0.5 }),
                );
            }
            field.lod = new BrioLOD(LEVELS);
            return [field];
        });
        const drawn = drawnFrom(4);
        const count = (mesh: string): number => drawn.filter((n) => n.startsWith(mesh)).length;
        expect(count("mesh_full")).toBeGreaterThan(0);
        expect(count("mesh_mid")).toBeGreaterThan(0);
        expect(count("mesh_low")).toBeGreaterThan(count("mesh_mid"));
        expect(drawn.length).toBeLessThanOrEqual(400);
        // Packed once per level while the camera rests
        const set = must(field);
        const versions = (): number[] => Array.from(set.allInstanceData(), (d) => d.version);
        const before = versions();
        expect(before).toHaveLength(3);
        drawnFrom(4);
        expect(versions()).toEqual(before);
        // Past the cull distance, whole groups go
        set.cullDistance = 30;
        expect(drawnFrom(4).length).toBeLessThan(drawn.length / 2);
        expect(game.renderStats.objects3DTooFar).toBeGreaterThan(0);
    });

    it("skips objects past their cull distance or outside the camera's layers, with their parts", async () => {
        let part: BrioObject3D | undefined;
        const { game, camera, drawnFrom } = await start(() => {
            const root = new BrioObject3D("root", "mesh_full", "");
            part = new BrioObject3D("part", "mesh_mid", "");
            root.addChild(part);
            root.cullDistance = 20;
            root.renderLayers = 2;
            return [root];
        });
        expect(drawnFrom(10)).toHaveLength(2);
        expect(drawnFrom(21)).toEqual([]);
        expect(game.renderStats.objects3DTooFar).toBe(1);
        camera.cullingMask = 1 | 4;
        expect(drawnFrom(10)).toEqual([]);
        // The part is on the layers of its parent
        expect(game.renderStats.objects3DMasked).toBe(2);
        camera.cullingMask = 2;
        expect(drawnFrom(10)).toHaveLength(2);
        must(part).renderLayers = 4;
        camera.cullingMask = 4;
        expect(drawnFrom(10)).toEqual(["mesh_mid/mat_brio_default"]);
    });

    it("takes the cull distance of the render layers when the object has none", async () => {
        const { game, drawnFrom } = await start(() => {
            const add = (name: string, layers: number, distance = 0): BrioObject3D => {
                const object = new BrioObject3D(name, name, "");
                object.renderLayers = layers;
                object.cullDistance = distance;
                return object;
            };
            const prop = add("mesh_full", 2);
            // A part that stays on the layers of its parent goes with it, not by its own position
            const part = add("mesh_mid", 0);
            part.transform.position.z = -30;
            prop.addChild(part);
            // On both layers, the highest one counts. Its own distance comes first
            return [prop, add("mesh_low", 2 | 4), add("mesh_own", 2, 80), add("mesh_plain", 0)];
        });
        const names = (z: number): string[] => drawnFrom(z).map((n) => n.split("/")[0]);
        const all = ["mesh_full", "mesh_mid", "mesh_low", "mesh_own", "mesh_plain"];
        expect(names(60)).toEqual(all);
        game.rendering.layerCullDistances = [0, 20, 50];
        expect(names(10)).toEqual(all);
        expect(names(30)).toEqual(["mesh_low", "mesh_own", "mesh_plain"]);
        expect(names(60)).toEqual(["mesh_own", "mesh_plain"]);
        expect(names(90)).toEqual(["mesh_plain"]);
        // A layer without a default has no limit
        game.rendering.layerCullDistances = [0, 20];
        expect(names(60)).toEqual(["mesh_low", "mesh_own", "mesh_plain"]);
    });

    it("draws only the sectors the camera's sector sees", async () => {
        let part: BrioObject3D | undefined;
        const { game, camera, drawnFrom } = await start(() => {
            const place = (mesh: string, sector: string): BrioObject3D => {
                const object = new BrioObject3D(mesh, mesh, "");
                object.sector = sector;
                return object;
            };
            const hall = place("mesh_full", "hall");
            part = new BrioObject3D("part", "mesh_mid", "");
            hall.addChild(part);
            return [hall, place("mesh_low", "vault")];
        });
        const names = (z: number): string[] => drawnFrom(z).map((n) => n.split("/")[0]);
        const box = (from: number, to: number) => ({
            min: { x: -5, y: -5, z: from },
            max: { x: 5, y: 5, z: to },
        });
        // Not defined yet: nothing is hidden
        expect(names(5)).toEqual(["mesh_full", "mesh_mid", "mesh_low"]);
        game.sectors
            .define("hall", { volume: box(-5, 10), sees: ["corridor"] })
            .define("corridor", { volume: box(9, 20), sees: ["vault"] })
            .define("vault", { volume: { center: { x: 0, y: 0, z: 30 }, radius: 5 } });
        expect(names(5)).toEqual(["mesh_full", "mesh_mid"]);
        expect(game.renderStats.objects3DHiddenBySector).toBe(1);
        expect(game.renderStats.objects3DCulled).toBe(0);
        // In both volumes, as in a doorway: what either sees
        expect(names(9.5)).toEqual(["mesh_full", "mesh_mid", "mesh_low"]);
        expect(names(30)).toEqual(["mesh_low"]);
        expect(game.renderStats.objects3DHiddenBySector).toBe(2);
        // Outside every sector, or with the test off, everything is drawn
        expect(names(60)).toHaveLength(3);
        game.sectors.enabled = false;
        expect(names(5)).toHaveLength(3);
        game.sectors.enabled = true;
        // A camera may name its sector, and a part its own
        camera.sector = "vault";
        expect(names(5)).toEqual(["mesh_low"]);
        must(part).sector = "vault";
        expect(names(5)).toEqual(["mesh_mid", "mesh_low"]);
        // Doors
        game.sectors.connect("vault", "hall");
        expect(names(5)).toHaveLength(3);
        game.sectors.disconnect("hall", "vault");
        expect(names(5)).toHaveLength(2);
        game.sectors.remove("hall");
        expect(names(5)).toHaveLength(3);
    });

    it("keeps the levels of each camera apart, so a second view does not make them flicker", async () => {
        const { game, drawnFrom } = await start(() => {
            const box = new BrioObject3D("box", "mesh_full", "");
            box.lod = new BrioLOD(LEVELS);
            const boxes = new BrioInstancedMesh("boxes", "mesh_full", "", 1);
            boxes.setMatrixAt(0, Matrix4.identity(new Float32Array(16)));
            boxes.lod = box.lod;
            return [box, boxes];
        });
        game.addCamera(new BrioCamera3D("cam_far", { position: { x: 0, y: 0, z: 40 } }));
        const swing = new Set<string>();
        drawnFrom(4);
        // Around the size at which an object drawn with the lowest level, as in the far view, returns to the first
        for (let i = 0; i < 6; i++) swing.add(drawnFrom(4.5 + (i % 2) * 0.2).join());
        expect(swing.size).toBe(1);
        expect([...swing][0]).toContain("mesh_low");
    });

    it("copies the visibility settings to clones", () => {
        const source = new BrioObject3D("a", "mesh_full", "");
        source.lod = new BrioLOD(LEVELS);
        source.cullDistance = 12;
        source.renderLayers = 6;
        source.sector = "hall";
        const copy = BrioObject3D.clone(source, "b");
        expect([copy.lod, copy.cullDistance, copy.renderLayers]).toEqual([source.lod, 12, 6]);
        expect(copy.sector).toBe("hall");
    });
});

describe("levels of detail in glTF files", () => {
    const realFetch = globalThis.fetch;
    afterEach(() => {
        globalThis.fetch = realFetch;
    });

    async function instantiate(names: string[]): Promise<BrioObject3D> {
        const { bin, views } = packBuffers([new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])]);
        const json: GLTFFixture = {
            asset: { version: "2.0" },
            buffers: [{ byteLength: bin.byteLength }],
            bufferViews: views,
            accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
            meshes: names.map((name) => ({ name, primitives: [{ attributes: { POSITION: 0 } }] })),
            nodes: names.map((name, mesh) => ({ name, mesh })),
            scenes: [{ nodes: names.map((_, i) => i) }],
        };
        globalThis.fetch = () => Promise.resolve(new Response(buildGLB(json, bin)));
        const model = await new BrioModel("mod", "levels.glb").load();
        return model.instantiate("obj");
    }

    it("turns sibling nodes named _LOD0, _LOD1 into one object with levels", async () => {
        const root = await instantiate(["rock_LOD0", "rock_LOD2", "tree", "rock_LOD1"]);
        expect(root.children.map((c) => c.name)).toEqual(["obj/rock_LOD0", "obj/tree"]);
        const levels = must(root.children[0].lod).levels;
        expect(levels).toHaveLength(3);
        expect(levels[1].mesh).toContain("LOD1");
        expect(levels[2].mesh).toContain("LOD2");
        expect(levels.at(-1)?.screenSize).toBe(0);
        expect(root.children[1].lod).toBeUndefined();
    });

    /** Three nodes over one triangle each; the first lists the others as its levels. */
    async function instantiateLevels(edit: (json: GLTFFixture) => void): Promise<{
        root: BrioObject3D;
        warnings: string;
    }> {
        const { bin, views } = packBuffers([new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])]);
        const names = ["high", "mid", "low"];
        const json: GLTFFixture = {
            asset: { version: "2.0" },
            extensionsUsed: ["MSFT_lod"],
            extensionsRequired: ["MSFT_lod"],
            buffers: [{ byteLength: bin.byteLength }],
            bufferViews: views,
            accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
            meshes: names.map((name) => ({ name, primitives: [{ attributes: { POSITION: 0 } }] })),
            nodes: [
                {
                    name: "rock",
                    mesh: 0,
                    extensions: { MSFT_lod: { ids: [1, 2] } },
                    extras: { MSFT_screencoverage: [0.5, 0.2, 0.01] },
                },
                { name: "rock_mid", mesh: 1 },
                { name: "rock_low", mesh: 2 },
            ],
            scenes: [{ nodes: [0] }],
        };
        edit(json);
        globalThis.fetch = () => Promise.resolve(new Response(buildGLB(json, bin)));
        const model = await new BrioModel("mod", "levels.glb").load();
        return { root: model.instantiate("obj"), warnings: model.warnings.join("\n") };
    }

    it("reads the levels and screen coverage of MSFT_lod", async () => {
        const { root, warnings } = await instantiateLevels(() => {});
        expect(root.children.map((c) => c.name)).toEqual(["obj/rock"]);
        const levels = must(root.children[0].lod).levels;
        expect(levels.map((level) => level.screenSize)).toEqual([0.5, 0.2, 0.01]);
        expect(levels).toHaveLength(3);
        for (const [i, name] of ["high", "mid", "low"].entries()) {
            expect(levels[i].mesh).toContain(name);
        }
        expect(warnings).toBe("");
    });

    it("uses default sizes for invalid coverage, and never draws a level on its own", async () => {
        for (const coverage of [undefined, [0.5, 0.2], [0.2, 0.5, 0.01], [0.5, "a", 0], "x"]) {
            const { root } = await instantiateLevels((json) => {
                must(json.nodes)[0].extras = { MSFT_screencoverage: coverage };
                // Some exporters list the levels in the scene too
                must(json.scenes)[0].nodes = [0, 1, 2];
            });
            expect(root.children).toHaveLength(1);
            const levels = must(root.children[0].lod).levels;
            expect(levels[0].screenSize).toBe(0.25);
            expect(levels[2].screenSize).toBe(0);
        }
    });

    it("draws only the detailed mesh when the levels cannot be swapped", async () => {
        const cases: [string, (nodes: NonNullable<GLTFFixture["nodes"]>) => void][] = [
            ["another transform", (nodes) => (nodes[1].translation = [1, 0, 0])],
            ["level 2 has no mesh", (nodes) => delete nodes[2].mesh],
            ["level 1 has children", (nodes) => (nodes[1].children = [2])],
            [
                "does not name another node",
                (nodes) => (nodes[0].extensions = { MSFT_lod: { ids: [0, 99, "x"] } }),
            ],
        ];
        for (const [reason, edit] of cases) {
            const { root, warnings } = await instantiateLevels((json) => edit(must(json.nodes)));
            expect(warnings).toContain(reason);
            const drawn = root.children[0] ?? root;
            expect(drawn.mesh).toContain("high");
            expect(drawn.lod).toBeUndefined();
        }
    });

    it("keeps at most eight levels", async () => {
        const { root } = await instantiateLevels((json) => {
            const nodes = must(json.nodes);
            for (let i = 3; i < 12; i++) nodes.push({ name: `n${i}`, mesh: 2 });
            nodes[0].extensions = { MSFT_lod: { ids: nodes.map((_, i) => i).slice(1) } };
        });
        expect(must(root.children[0].lod).levels).toHaveLength(8);
    });

    it("keeps nodes apart when a level is missing", async () => {
        const root = await instantiate(["rock_LOD0", "rock_LOD2", "far_LOD1"]);
        expect(root.children).toHaveLength(3);
        expect(root.children[0].lod).toBeUndefined();
    });
});
