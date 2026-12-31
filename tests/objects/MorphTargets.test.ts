import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { configureModelLoaderLimits } from "../../src/assets/loaders/limits";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { MorphState } from "../../src/objects/MorphState";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { buildGLB, packBuffers } from "../helpers/glb";
import { createRecordingContext } from "../helpers/recordingContext";

/** A plane of four vertices, whose target "up" lifts the last one, and "out" moves the first one along x. */
function plane(): BrioMesh {
    const mesh = BrioMesh.createPlane("mesh_plane", 2, 2, 1);
    const up = new Float32Array(12);
    up[10] = 2;
    const out = new Float32Array(12);
    out[0] = -1;
    const turn = new Float32Array(12);
    turn[9] = 1;
    return mesh.setMorphTargets([
        { name: "up", positions: up, normals: turn },
        { name: "out", positions: out, weight: 0.5 },
    ]);
}

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    configureModelLoaderLimits();
    vi.restoreAllMocks();
});

describe("BrioMesh.setMorphTargets()", () => {
    it("refuses targets of another size, and names used twice", () => {
        const mesh = plane();
        const positions = new Float32Array(12);
        expect(() => mesh.setMorphTargets([{ name: "a", positions: new Float32Array(9) }])).toThrow(
            RangeError,
        );
        expect(() =>
            mesh.setMorphTargets([{ name: "a", positions, normals: new Float32Array(3) }]),
        ).toThrow(RangeError);
        expect(() =>
            mesh.setMorphTargets([
                { name: "a", positions },
                { name: "a", positions },
            ]),
        ).toThrow(/two morph targets/);
        expect(mesh.morphTargets).toHaveLength(2);
    });

    it("makes a target from another shape", () => {
        const small = BrioMesh.createBox("small", 1, 1, 1);
        const large = BrioMesh.createBox("large", 3, 1, 1);
        small.setMorphTargets([small.morphTargetTo("wide", large)]);
        const state = new MorphState();
        state.set("wide", 1);
        expect(state.apply(small).positions).toEqual(large.positions);
        state.set("wide", 0.5);
        expect(state.apply(small).computeBoundingBox().size.x).toBeCloseTo(2);
        expect(() => small.morphTargetTo("x", BrioMesh.createSphere("s", 1))).toThrow(RangeError);
    });
});

describe("MorphState", () => {
    it("gives the mesh itself while no target has a weight", () => {
        const mesh = plane();
        const state = new MorphState();
        expect(state.apply(mesh)).toBe(mesh);
        state.set("up", 1);
        expect(state.apply(mesh)).not.toBe(mesh);
        state.set("up", 0);
        expect(state.apply(mesh)).toBe(mesh);
        expect(state.reach).toBe(0);
    });

    it("mixes targets, leaves the source alone, and undoes the former shape", () => {
        const mesh = plane();
        const before = mesh.positions.slice();
        const state = new MorphState();
        state.set("up", 0.5);
        state.set("out", 1);
        const shape = state.apply(mesh);
        expect(shape.positions[10]).toBeCloseTo(before[10] + 1);
        expect(shape.positions[0]).toBeCloseTo(before[0] - 1);
        expect(shape.normals[9]).toBeCloseTo(0.5);
        expect(state.reach).toBeCloseTo(2);
        state.set("up", 0);
        expect(state.apply(mesh)).toBe(shape);
        expect(shape.positions[10]).toBe(before[10]);
        expect(shape.normals).toEqual(mesh.normals);
        expect(mesh.positions).toEqual(before);
    });

    it("marks only the vertices that changed", () => {
        const mesh = plane();
        const state = new MorphState();
        state.set("up", 1);
        const shape = state.apply(mesh);
        const { version } = shape;
        expect(state.apply(mesh).version).toBe(version);
        state.set("up", 0.2);
        state.apply(mesh);
        const range = { start: 0, end: 0 };
        expect(shape.changedSince("positions", version, range)).toBe(true);
        expect(range).toEqual({ start: 3, end: 4 });
    });

    it("follows a mesh that changes", () => {
        const mesh = plane();
        const state = new MorphState();
        state.set("up", 1);
        const shape = state.apply(mesh);
        mesh.positions[1] = 5;
        mesh.markAttributeDirty("positions");
        expect(state.apply(mesh)).toBe(shape);
        expect(shape.positions[1]).toBe(5);
        expect(shape.positions[10]).toBe(2);
    });
});

/** A node with a plane of two targets, whose animation moves them with keys of `times`. */
function animatedFile(interpolation = "LINEAR"): ArrayBuffer {
    const cubic = interpolation === "CUBICSPLINE";
    const weights = cubic
        ? // Per key: in-tangents, weights, out-tangents, each for both targets
          [0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0]
        : [0, 1, 1, 0];
    const { bin, views } = packBuffers([
        new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
        new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        new Float32Array([0, 0, 0, 0, 0, 0, 0, 3, 0]),
        new Float32Array([0, 1]),
        new Float32Array(weights),
    ]);
    const vec3 = (bufferView: number) => ({
        bufferView,
        componentType: 5126,
        count: 3,
        type: "VEC3",
    });
    return buildGLB(
        {
            asset: { version: "2.0" },
            buffers: [{ byteLength: bin.byteLength }],
            bufferViews: views,
            accessors: [
                vec3(0),
                vec3(1),
                vec3(2),
                { bufferView: 3, componentType: 5126, count: 2, type: "SCALAR" },
                { bufferView: 4, componentType: 5126, count: weights.length, type: "SCALAR" },
            ],
            meshes: [
                {
                    name: "Head",
                    primitives: [
                        {
                            attributes: { POSITION: 0, NORMAL: 1 },
                            targets: [{ POSITION: 2 }, { POSITION: 2, NORMAL: 1 }],
                        },
                    ],
                    weights: [0, 0.25],
                    extras: { targetNames: ["smile"] },
                },
            ],
            nodes: [{ name: "Face", mesh: 0 }],
            animations: [
                {
                    name: "talk",
                    channels: [{ sampler: 0, target: { node: 0, path: "weights" } }],
                    samplers: [{ input: 3, output: 4, interpolation }],
                },
            ],
        },
        bin,
    );
}

function load(bytes: ArrayBuffer | Uint8Array<ArrayBuffer>, name = "m"): Promise<BrioModel> {
    globalThis.fetch = () => Promise.resolve(new Response(bytes));
    return new BrioModel(name, "file.glb").load();
}

describe("glTF morph targets", () => {
    it("reads targets, names and default weights", async () => {
        const model = await load(animatedFile());
        expect(model.warnings).toEqual([]);
        const [mesh] = model.meshes.values();
        expect(mesh.morphTargets.map(({ name, weight }) => [name, weight])).toEqual([
            ["smile", 0],
            ["morph_1", 0.25],
        ]);
        expect(mesh.morphTargets[0].normals).toBeUndefined();
        const face = model.instantiate("hero");
        expect(face.morphNames).toEqual(["smile", "morph_1"]);
        expect(face.getMorph("morph_1")).toBe(0.25);
        expect(() => face.setMorph("frown", 1)).toThrow(/smile, morph_1/);
        expect(() => face.setMorph("smile", NaN)).toThrow(RangeError);
    });

    it.each(["LINEAR", "CUBICSPLINE"])("plays %s weights", async (interpolation) => {
        const face = (await load(animatedFile(interpolation))).instantiate("hero");
        const animator = must(face.animator);
        animator.play("talk");
        animator.update(0.5);
        expect(face.getMorph("smile")).toBeCloseTo(0.5);
        expect(face.getMorph("morph_1")).toBeCloseTo(0.5);
        animator.update(0.25);
        expect(face.getMorph("smile")).toBeGreaterThan(0.7);
        expect(face.getMorph("morph_1")).toBeLessThan(0.3);
    });

    it("keeps a weight set by hand while no clip moves it, and gives each clone its own", async () => {
        const face = (await load(animatedFile())).instantiate("hero");
        const animator = must(face.animator);
        animator.addClip(new BrioAnimationClip("blink").morph("Face:morph_1", [0, 1], [0, 1]));
        const twin = BrioObject3D.clone(face, "twin");
        face.setMorph("smile", 0.7);
        animator.play("blink");
        animator.update(0.5);
        expect(face.getMorph("smile")).toBeCloseTo(0.7);
        expect(face.getMorph("morph_1")).toBeCloseTo(0.5);
        expect(twin.getMorph("smile")).toBe(0);
        const own = must(twin.animator);
        own.play("talk");
        own.update(0.25);
        expect(twin.getMorph("smile")).toBeCloseTo(0.25);
        expect(face.getMorph("smile")).toBeCloseTo(0.7);
    });

    it("writes them with toGLB(), animations included", async () => {
        const model = await load(animatedFile());
        // Keys of its own for one target only
        must(model.clips.get("talk")).morph("Face:smile", [0, 0.5, 1], [0, 1, 0]);
        const copy = await load(await model.toGLB(), "m");
        expect(copy.warnings).toEqual([]);
        const [mesh] = copy.meshes.values();
        const [source] = model.meshes.values();
        expect(mesh.morphTargets).toEqual(source.morphTargets);
        const face = copy.instantiate("hero");
        const animator = must(face.animator);
        animator.play("talk");
        animator.update(0.25);
        expect(face.getMorph("smile")).toBeCloseTo(0.5);
        expect(face.getMorph("morph_1")).toBeCloseTo(0.75);
    });

    it("limits the number of targets", () => {
        configureModelLoaderLimits({ maxMorphTargets: 1 });
        expect(() => GLBLoader.parse(animatedFile(), "m")).toThrow(/2 morph targets/);
    });
});

describe("morph targets in a game", () => {
    beforeEach(() => {
        const { gl } = createFakeWebGL2();
        const { ctx } = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? gl : ctx));
    });

    async function start(object: BrioObject3D): Promise<BrioGame> {
        const game = new BrioGame({
            width: 320,
            height: 240,
            container: document.createElement("div"),
            dimension: "3d",
            renderBackend: "webgl2",
        });
        game.preload(() => [plane(), new BrioMaterial("mat")]);
        const camera = new BrioCamera3D("camera", {
            position: { x: 0, y: 0, z: 5 },
            target: { x: 0, y: 0, z: 0 },
        });
        game.load(() => [object, camera]);
        await game.ready();
        return game;
    }

    it("goes back with a checkpoint, and through a save", async () => {
        const object = new BrioObject3D("face", "mesh_plane", "mat");
        const game = await start(object);
        object.setMorph("up", 0.5);
        game.createCheckpoint();
        game.saves.configure({ storage: BrioStorage.namespace("morph_targets_test") });
        await game.saves.save("slot");
        object.setMorph("up", 1).setMorph("out", 1);
        game.restoreCheckpoint();
        expect([object.getMorph("up"), object.getMorph("out")]).toEqual([0.5, 0]);
        object.setMorph("up", 0);
        await game.saves.load("slot");
        expect(object.getMorph("up")).toBe(0.5);
    });

    it("grows the bounds used for culling by the way the vertices go", async () => {
        const object = new BrioObject3D("face", "mesh_plane", "mat");
        object.transform.position = { x: 9, y: 0, z: 0 };
        const game = await start(object);
        game.renderFrame();
        expect(game.renderStats.objects3DCulled).toBe(1);
        object.setMorph("out", 8);
        game.renderFrame();
        expect(game.renderStats.objects3DCulled).toBe(0);
    });
});
