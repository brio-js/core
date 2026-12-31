import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioCamera3D, firstCanvasCamera } from "../../src/cameras/BrioCamera3D";
import { BrioViewport } from "../../src/core/BrioViewport";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { BrioRenderTarget } from "../../src/rendering/BrioRenderTarget";
import type {
    RenderBackend,
    RenderPassDescriptor,
} from "../../src/rendering/contracts/RenderBackend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

// Cameras that draw into a render target (P-05 slice 2)

let passes: { target: string | undefined; scale: number | undefined }[] = [];

async function start(textures: boolean): Promise<BrioGame> {
    const backend = fake<RenderBackend>({
        backendType: textures ? "webgl2" : "canvas2d",
        capabilities: fake({ textures, renderScale: true }),
        stats: { drawCalls: 0, triangles: 0, programs: 0 },
        init: async () => true,
        beginPass: (pass: RenderPassDescriptor) => {
            passes.push({ target: pass.target?.name, scale: pass.renderScale });
        },
        submit: () => undefined,
        endPass: () => undefined,
        present: () => undefined,
        dispose: () => undefined,
    });
    vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
    const container = document.createElement("div");
    const game = new BrioGame({ width: 320, height: 240, container, dimension: "3d" });
    await game.ready();
    passes = [];
    return game;
}

beforeEach(() => {
    stubCanvasContext(() => createRecordingContext().ctx);
});

afterEach(() => vi.restoreAllMocks());

describe("BrioCamera3D.renderTarget", () => {
    it("draws before the canvas, once a frame, with the shape and resolution of the image", async () => {
        const game = await start(true);
        const target = new BrioRenderTarget("map", { width: 200, height: 50 });
        const map = new BrioCamera3D("map", {
            renderTarget: target,
            renderScale: 0.5,
            layerOrder: 3,
            viewport: new BrioViewport(0, 0, 0.5, 1),
        });
        const eye = new BrioCamera3D("eye", { layerOrder: 1 });
        game.addCamera(eye).addCamera(map).addCamera(new BrioCamera2D("flat"));
        game.renderFrame();
        expect(passes).toEqual([
            { target: "map", scale: 1 },
            { target: undefined, scale: 1 },
        ]);
        expect([map.aspect, eye.aspect]).toEqual([2, 320 / 240]);
        expect(game.renderStats.passes3D).toBe(2);
    });

    it("is never the camera that a game sees or hears through", () => {
        const target = new BrioRenderTarget("map", { width: 8, height: 8 });
        const map = new BrioCamera3D("map", { renderTarget: target });
        const eye = new BrioCamera3D("eye");
        expect(firstCanvasCamera([map, eye])).toBe(eye);
        expect(firstCanvasCamera([map])).toBeUndefined();
    });

    it("says once that a backend cannot draw it", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => undefined);
        const game = await start(false);
        const target = new BrioRenderTarget("map", { width: 8, height: 8 });
        game.addCamera(new BrioCamera3D("map", { renderTarget: target }));
        game.renderFrame();
        game.renderFrame();
        expect(passes).toEqual([]);
        const said = report.mock.calls.map(([, text]) => String(text));
        expect(said.filter((text) => text.includes("renderTarget"))).toHaveLength(1);
    });
});
