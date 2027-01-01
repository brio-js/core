import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type {
    RenderBackend,
    RenderCapabilities,
    RenderPassDescriptor,
} from "../../src/rendering/contracts/RenderBackend";
import { BrioBloom, BrioVignette } from "../../src/rendering/effects/index";
import type { LightingEnvironment } from "../../src/rendering/lighting";
import { BRIO_QUALITY, type BrioQualityLevel } from "../../src/rendering/quality";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, invalid, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

/** What the last frame asked of the backend. */
interface Frame {
    scale: number | undefined;
    effects: string[];
    sun: number;
    lamps: number[];
}

describe("game.rendering.quality", () => {
    let frame: Frame = { scale: 1, effects: [], sun: 0, lamps: [] };

    beforeEach(() => {
        stubCanvasContext(() => createRecordingContext().ctx);
    });
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    async function start(): Promise<BrioGame> {
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            capabilities: fake<RenderCapabilities>({ gpu: true, renderScale: true, effects: true }),
            stats: { drawCalls: 0, triangles: 0, programs: 0 },
            init: async () => true,
            setLights: (lights: LightingEnvironment) => {
                frame.sun = lights.shadowLight < 0 ? 0 : lights.shadowSettings[2];
                frame.lamps = Array.from(
                    { length: lights.punctualShadowCount },
                    (_, i) => lights.punctualShadows[i * 9 + 2],
                );
            },
            beginPass: (pass: RenderPassDescriptor) => {
                frame.scale = pass.renderScale;
                frame.effects = (pass.effects ?? []).map((effect) => effect.constructor.name);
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
        const camera = new BrioCamera3D("cam", { renderScale: 0.5 });
        camera.effects.push(new BrioBloom(), new BrioVignette());
        game.addCamera(camera);
        game.addLight(
            new BrioLight("sun", "directional", { castShadow: true, shadow: { resolution: 2048 } }),
        );
        game.addLight(
            new BrioLight("lamp", "spot", { castShadow: true, shadow: { resolution: 256 } }),
        );
        return game;
    }

    function draw(game: BrioGame): Frame {
        frame = { scale: undefined, effects: [], sun: frame.sun, lamps: frame.lamps };
        game.renderFrame();
        return frame;
    }

    it("works on top of what the cameras and the lights ask for", async () => {
        const game = await start();
        const full = {
            scale: 0.5,
            effects: ["BrioBloom", "BrioVignette"],
            sun: 2048,
            lamps: [256],
        };
        expect(draw(game)).toEqual(full);
        game.rendering.quality = "low";
        const low = { scale: 0.3, effects: ["BrioVignette"], sun: 1024, lamps: [128] };
        expect(draw(game)).toEqual(low);
        expect(draw(game)).toEqual(low);
        game.rendering.quality = "high";
        expect(draw(game)).toEqual(full);
    });

    it("takes settings of the game's own", async () => {
        const game = await start();
        game.rendering.quality = { ...BRIO_QUALITY.low, shadows: false, effects: "none" };
        expect(draw(game)).toEqual({ scale: 0.3, effects: [], sun: 0, lamps: [] });
        game.rendering.quality = {};
        expect(draw(game).sun).toBe(2048);
        // A camera whose only effect is left out draws straight to the canvas
        must(game.cameras3D.get("cam")).effects = [new BrioBloom()];
        game.rendering.quality = { effects: "light" };
        expect(draw(game).effects).toEqual([]);
    });

    it("limits the pixels of the canvas, except where the game sets them", async () => {
        vi.stubGlobal("devicePixelRatio", 2);
        const game = await start();
        expect(game.canvas.width).toBe(640);
        game.rendering.quality = "medium";
        game.renderFrame();
        expect([game.canvas.width, game.canvas.height, game.pixelRatio]).toEqual([480, 360, 1.5]);
        game.pixelRatio = 2;
        game.rendering.quality = "low";
        game.renderFrame();
        expect(game.canvas.width).toBe(640);
    });

    it("keeps drawing with a stored value that it does not know, and says so once", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => undefined);
        const game = await start();
        game.rendering.quality = invalid<BrioQualityLevel>("ultra");
        expect(draw(game).sun).toBe(2048);
        game.rendering.quality = invalid<BrioQualityLevel>(null);
        draw(game);
        const said = report.mock.calls.map(([, text]) => String(text));
        expect(said.filter((text) => text.includes("game.rendering.quality"))).toHaveLength(1);
    });
});
