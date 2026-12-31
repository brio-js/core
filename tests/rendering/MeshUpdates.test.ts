import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import type { RenderBackend } from "../../src/rendering/contracts/RenderBackend";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { WebGPUBackend } from "../../src/rendering/WebGPUBackend";
import { stubCanvasContext } from "../helpers/canvas";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { installFakeWebGPU, removeFakeWebGPU, type FakeGPU } from "../helpers/fakeWebGPU";
import { createRecordingContext } from "../helpers/recordingContext";
import { drawPass, placed } from "../helpers/renderScenes";

// A mesh whose vertices change after it was drawn: only what changed goes to the GPU.

const material = new BrioMaterial("mat", { shading: "lambert" });
const draw = (backend: RenderBackend, mesh: BrioMesh): void => {
    drawPass(backend, [[mesh, material, placed(0, 0, 0)]]);
    backend.present();
};

afterEach(() => vi.restoreAllMocks());

describe("mesh changes on WebGL2", () => {
    async function start() {
        const fake = createFakeWebGL2();
        const { ctx } = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? fake.gl : ctx));
        const backend = new WebGL2Backend();
        expect(await backend.init(document.createElement("canvas"))).toBe(true);
        return { backend, fake };
    }

    it("sends the changed vertices once", async () => {
        const { backend, fake } = await start();
        const mesh = BrioMesh.createSphere("sphere", 1, 8);
        const updates = (): unknown[][] =>
            fake
                .callsOf("bufferSubData")
                .filter((args) => args[0] === GL.ARRAY_BUFFER)
                .map((args) => [args[1], args[3], args[4]]);
        draw(backend, mesh);
        fake.clear();
        mesh.markAttributeDirty("positions", 4, 6);
        draw(backend, mesh);
        expect(updates()).toEqual([[48, 12, 18]]);
        fake.clear();
        draw(backend, mesh);
        expect(updates()).toEqual([]);
    });

    it("makes the buffers again when colors are added or removed", async () => {
        const { backend } = await start();
        const mesh = BrioMesh.createBox("box", 1, 1, 1);
        draw(backend, mesh);
        const plain = backend.memory.bytes;
        mesh.setColors(new Float32Array(mesh.vertexCount * 4).fill(1));
        draw(backend, mesh);
        expect(backend.memory.geometries).toBe(1);
        expect(backend.memory.bytes - plain).toBe(mesh.vertexCount * 16);
        mesh.setColors(undefined);
        draw(backend, mesh);
        expect(backend.memory.bytes).toBe(plain);
    });
});

describe("mesh changes and culling", () => {
    it("measures the mesh again when its positions change", async () => {
        const fake = createFakeWebGL2();
        const { ctx } = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? fake.gl : ctx));
        const mesh = BrioMesh.createBox("mesh", 1, 1, 1);
        const game = new BrioGame({
            width: 320,
            height: 240,
            container: document.createElement("div"),
            dimension: "3d",
            renderBackend: "webgl2",
        });
        game.preload(() => [mesh, material]);
        game.load(() => {
            const object = new BrioObject3D("object", "mesh", "mat");
            object.transform.position = { x: 40, y: 0, z: 0 };
            return [
                object,
                new BrioCamera3D("camera", {
                    position: { x: 0, y: 0, z: 5 },
                    target: { x: 0, y: 0, z: 0 },
                }),
            ];
        });
        await game.ready();
        game.renderFrame();
        expect(game.renderStats.objects3DCulled).toBe(1);
        // Moved back in front of the camera by its vertices alone
        for (let i = 0; i < mesh.positions.length; i += 3) mesh.positions[i] -= 40;
        mesh.markAttributeDirty("positions");
        game.renderFrame();
        expect(game.renderStats.objects3DCulled).toBe(0);
    });
});

describe("mesh changes on WebGPU", () => {
    let gpu: FakeGPU;
    beforeEach(() => {
        gpu = installFakeWebGPU();
    });
    afterEach(removeFakeWebGPU);

    it("writes the changed vertices, and makes the buffers again for colors", async () => {
        const backend = new WebGPUBackend();
        expect(await backend.init(document.createElement("canvas"))).toBe(true);
        const mesh = BrioMesh.createSphere("sphere", 1, 8);
        draw(backend, mesh);
        const write = vi.spyOn(gpu.devices[0].device.queue, "writeBuffer");
        mesh.markAttributeDirty("positions", 4, 6);
        draw(backend, mesh);
        const updates = write.mock.calls.filter((call) => call[2] === mesh.positions.buffer);
        expect(updates.map((call) => [call[1], call[3], call[4]])).toEqual([[48, 48, 72]]);
        const plain = backend.memory.bytes;
        mesh.setColors(new Float32Array(mesh.vertexCount * 4).fill(1));
        draw(backend, mesh);
        expect(backend.memory.geometries).toBe(1);
        expect(backend.memory.bytes - plain).toBe(mesh.vertexCount * 16);
    });
});
