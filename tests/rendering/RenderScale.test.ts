import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { DynamicResolution } from "../../src/game/DynamicResolution";
import { Matrix4 } from "../../src/math/index";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type {
    RenderBackend,
    RenderCapabilities,
    RenderPassDescriptor,
} from "../../src/rendering/contracts/RenderBackend";
import { clampRenderScale, scaledSize } from "../../src/rendering/gpu/SceneSize";
import { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { WebGPUBackend } from "../../src/rendering/WebGPUBackend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { installFakeWebGPU, type FakeGPU } from "../helpers/fakeWebGPU";
import { createRecordingContext } from "../helpers/recordingContext";

function pass(over: Partial<RenderPassDescriptor> = {}): RenderPassDescriptor {
    return {
        viewport: { x: 0.5, y: 0, width: 0.5, height: 1 },
        clearColor: "#000000",
        viewProjection: Matrix4.create(),
        parameters: {
            cameraX: 0,
            cameraY: 0,
            cameraZ: 0,
            targetX: 0,
            targetY: 0,
            targetZ: -1,
            time: 0,
            toneMapping: "none",
            exposure: 1,
            fogMode: 0,
            fogColor: "#c8d2dc",
            fogNear: 10,
            fogFar: 50,
            fogDensity: 0.04,
        },
        ...over,
    };
}

function drawBox(backend: RenderBackend, descriptor: RenderPassDescriptor): void {
    const submission = new RenderSubmission();
    submission.add(
        BrioMesh.createBox("msh"),
        new BrioMaterial("mat"),
        Matrix4.create(),
        1,
        0,
        false,
    );
    backend.beginPass(descriptor);
    backend.submit(submission);
    backend.endPass();
}

function surface(): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = 320;
    canvas.height = 240;
    return canvas;
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("render scale sizes", () => {
    it("stays between a quarter and full resolution", () => {
        expect(clampRenderScale(0.1)).toBe(0.25);
        expect(clampRenderScale(0.5)).toBe(0.5);
        expect(clampRenderScale(2)).toBe(1);
        expect(clampRenderScale(NaN)).toBe(1);
        expect(scaledSize(1, 0.25, 100)).toBe(1);
        expect(scaledSize(301, 0.5, 100)).toBe(100);
    });
});

describe("WebGL2Backend render scale", () => {
    let gl: ReturnType<typeof createFakeWebGL2>;
    let canvas: ReturnType<typeof createRecordingContext>;
    let backend: WebGL2Backend;

    beforeEach(async () => {
        gl = createFakeWebGL2();
        canvas = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? gl.gl : canvas.ctx));
        backend = new WebGL2Backend();
        await backend.init(surface());
        gl.clear();
        canvas.clear();
    });

    it("draws a pass into a smaller image and enlarges it into its viewport", () => {
        drawBox(backend, pass({ renderScale: 0.5, upscale: "nearest" }));
        backend.present();
        expect(gl.callsOf("renderbufferStorageMultisample").map((a) => a.slice(3))).toEqual([
            [80, 120],
            [80, 120],
        ]);
        expect(gl.callsOf("viewport")).toEqual([
            [0, 0, 80, 120],
            [160, 0, 160, 240],
        ]);
        expect(gl.callsOf("blitFramebuffer")).toHaveLength(1);
        const filters = gl
            .callsOf("texParameteri")
            .filter(([, name]) => name === GL.TEXTURE_MAG_FILTER)
            .map(([, , value]) => value);
        expect(filters).toEqual([GL.NEAREST]);
        // The 2D canvas receives the viewport, not the smaller image
        expect(canvas.calls.filter((c) => c.name === "drawImage")[0].args.slice(1)).toEqual([
            160, 0, 160, 240, 160, 0, 160, 240,
        ]);
        // The colors are encoded like those of the canvas, so both look the same
        expect(backend.passData[13]).toBe(1);
    });

    it("keeps its image while passes shrink and grows it for a larger one", () => {
        const sizes = [0.5, 0.25, 0.5, 0.75];
        for (const renderScale of sizes) drawBox(backend, pass({ renderScale }));
        expect(gl.callsOf("renderbufferStorageMultisample")).toHaveLength(4);
        expect(gl.callsOf("uniform4f").map((a) => a.slice(1))).toEqual([
            [80, 120, 80, 120],
            [40, 60, 80, 120],
            [80, 120, 80, 120],
            [120, 180, 120, 180],
        ]);
    });

    it("blends a pass that keeps what is under it", () => {
        drawBox(backend, pass({ renderScale: 0.5, keepColor: true }));
        const clears = gl.callsOf("clear").map(([bits]) => bits);
        expect(clears.at(-1)).toBe(GL.COLOR_BUFFER_BIT | GL.DEPTH_BUFFER_BIT);
        expect(gl.callsOf("enable").map(([what]) => what)).toContain(GL.BLEND);
    });

    it("allocates nothing at full resolution, and none for a presentation target", () => {
        drawBox(backend, pass({ renderScale: 1 }));
        backend.setPresentationTarget({ framebuffer: null, width: 64, height: 64 });
        drawBox(backend, pass({ renderScale: 0.5 }));
        expect(gl.count("createRenderbuffer")).toBe(0);
        expect(gl.count("blitFramebuffer")).toBe(0);
    });

    it("draws at full resolution when the context cannot provide the image", () => {
        gl.stub("checkFramebufferStatus", () => 0);
        drawBox(backend, pass({ renderScale: 0.5 }));
        drawBox(backend, pass({ renderScale: 0.5 }));
        expect(gl.count("blitFramebuffer")).toBe(0);
        expect(gl.callsOf("viewport")).toEqual([
            [160, 0, 160, 240],
            [160, 0, 160, 240],
        ]);
        expect(gl.count("createRenderbuffer")).toBe(2);
        expect(gl.count("deleteRenderbuffer")).toBe(2);
    });
});

describe("WebGPUBackend render scale", () => {
    let gpu: FakeGPU;

    beforeEach(() => {
        gpu = installFakeWebGPU();
    });

    it("draws the scene in a smaller image, then the viewport", async () => {
        const backend = new WebGPUBackend();
        expect(await backend.init(surface())).toBe(true);
        const device = gpu.devices[0];
        const before = device.submits();
        device.passes.length = 0;
        drawBox(backend, pass({ renderScale: 0.5 }));
        await backend.shadersSettled();
        expect(device.submits() - before).toBe(1);
        expect(device.passes.map((p) => p.viewport?.slice(0, 4))).toEqual([
            [0, 0, 80, 120],
            [160, 0, 160, 240],
        ]);
        expect(device.passes[1].draws).toHaveLength(1);
        expect(device.passes[1].draws[0].count).toBe(3);
        backend.dispose();
        expect(device.live()).toBe(0);
    });
});

describe("game render scale", () => {
    const passes: { scale: number | undefined; upscale: string | undefined }[] = [];

    async function start(capabilities: Partial<RenderCapabilities>): Promise<BrioGame> {
        passes.length = 0;
        stubCanvasContext(() => createRecordingContext().ctx);
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            capabilities: fake<RenderCapabilities>(capabilities),
            stats: { drawCalls: 0, triangles: 0, programs: 0 },
            init: async () => true,
            beginPass: (p: RenderPassDescriptor) => {
                passes.push({ scale: p.renderScale, upscale: p.upscale });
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
        return game;
    }

    it("multiplies the scale of the game and of each camera", async () => {
        const game = await start({ gpu: true, renderScale: true });
        game.addCamera(new BrioCamera3D("cam_a"));
        game.addCamera(new BrioCamera3D("cam_b", { renderScale: 0.5, upscale: "linear" }));
        game.rendering.renderScale = 0.8;
        game.rendering.upscale = "nearest";
        game.renderFrame();
        expect(passes.slice(-2)).toEqual([
            { scale: 0.8, upscale: "nearest" },
            { scale: 0.4, upscale: "linear" },
        ]);
        expect(game.renderStats.renderScale3D).toBe(0.4);
    });

    it("says once that a backend draws at full resolution only", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => undefined);
        const game = await start({ gpu: false });
        game.addCamera(new BrioCamera3D("cam_a", { renderScale: 0.5 }));
        game.renderFrame();
        game.renderFrame();
        expect(must(passes.at(-1)).scale).toBe(1);
        expect(game.renderStats.renderScale3D).toBe(1);
        const said = report.mock.calls.map(([, text]) => String(text));
        expect(said.filter((text) => text.includes("full resolution"))).toHaveLength(1);
    });
});

describe("DynamicResolution", () => {
    const settings = { targetFrameTime: 16, minScale: 0.5 };

    function run(dynamic: DynamicResolution, seconds: number, frame: number): void {
        for (let t = 0; t < seconds; t += frame) dynamic.update(frame, settings);
    }

    it("goes down while frames are late, no further than the smallest scale", () => {
        const dynamic = new DynamicResolution();
        run(dynamic, 0.2, 0.033);
        expect(dynamic.scale).toBe(1);
        run(dynamic, 0.2, 0.033);
        expect(dynamic.scale).toBe(0.9);
        run(dynamic, 5, 0.033);
        expect(dynamic.scale).toBe(0.5);
    });

    it("ignores one late frame, and a gap from a hidden page", () => {
        const dynamic = new DynamicResolution();
        for (let i = 0; i < 20; i++) {
            dynamic.update(0.05, settings);
            run(dynamic, 0.3, 0.016);
        }
        dynamic.update(30, settings);
        expect(dynamic.scale).toBe(1);
    });

    it("goes up after a calm period, and waits longer after a try that failed", () => {
        const dynamic = new DynamicResolution();
        run(dynamic, 0.3, 0.033);
        expect(dynamic.scale).toBe(0.9);
        run(dynamic, 2.1, 0.016);
        expect(dynamic.scale).toBe(1);
        run(dynamic, 0.3, 0.033);
        expect(dynamic.scale).toBe(0.9);
        run(dynamic, 2.1, 0.016);
        expect(dynamic.scale).toBe(0.9);
        run(dynamic, 2.1, 0.016);
        expect(dynamic.scale).toBe(1);
    });
});

describe('useFullScreen("integer") and containers', () => {
    function gameAt(width: number, height: number, density: number): BrioGame {
        stubCanvasContext(() => createRecordingContext().ctx);
        vi.spyOn(window, "innerWidth", "get").mockReturnValue(width);
        vi.spyOn(window, "innerHeight", "get").mockReturnValue(height);
        vi.stubGlobal("devicePixelRatio", density);
        const container = document.createElement("div");
        return new BrioGame({ width: 320, height: 180, container });
    }

    it("covers a whole number of screen pixels per logical pixel", () => {
        const game = gameAt(1100, 700, 1);
        game.useFullScreen("integer");
        expect(game.pixelRatio).toBe(3);
        expect([game.canvas.width, game.canvas.height]).toEqual([960, 540]);
        expect(game.canvas.style.width).toBe("960px");

        const dense = gameAt(1100, 700, 2);
        dense.useFullScreen("integer");
        expect(dense.pixelRatio).toBe(6);
        expect(dense.canvas.width).toBe(1920);
        expect(dense.canvas.style.width).toBe("960px");
    });

    it("fits a window smaller than the game, and leaves the mode with the next one", () => {
        const game = gameAt(160, 90, 1);
        game.useFullScreen("integer");
        expect(game.canvas.style.width).toBe("160px");
        const large = gameAt(1100, 700, 1);
        large.useFullScreen("integer");
        large.useFullScreen("resize");
        expect(large.pixelRatio).toBe(1);
        expect(large.width).toBe(1100);
    });

    it("follows an element until end()", () => {
        const observed: { apply: () => void; target?: Element; stopped?: boolean }[] = [];
        vi.stubGlobal(
            "ResizeObserver",
            class {
                #entry: (typeof observed)[number];
                constructor(apply: () => void) {
                    this.#entry = { apply };
                    observed.push(this.#entry);
                }
                observe(target: Element): void {
                    this.#entry.target = target;
                }
                disconnect(): void {
                    this.#entry.stopped = true;
                }
            },
        );
        const game = gameAt(1100, 700, 1);
        const panel = document.createElement("div");
        let width = 640;
        vi.spyOn(panel, "clientWidth", "get").mockImplementation(() => width);
        vi.spyOn(panel, "clientHeight", "get").mockReturnValue(1000);
        game.useFullScreen("fit", panel);
        expect(game.canvas.style.width).toBe("640px");
        expect(observed[0].target).toBe(panel);
        width = 480;
        observed[0].apply();
        expect(game.canvas.style.width).toBe("480px");
        game.end();
        expect(observed[0].stopped).toBe(true);
    });
});

describe("BrioCamera2D.pixelSnap", () => {
    function box(name: string, x: number): BrioObject2D {
        const object = new BrioObject2D(name, "", 1);
        object.transform.position = { x, y: 0 };
        object.transform.size = { x: 16, y: 16 };
        return object;
    }

    function translations(snap: boolean, build: (game: BrioGame) => void): number[] {
        const recorded = createRecordingContext();
        stubCanvasContext(() => recorded.ctx);
        const container = document.createElement("div");
        const game = new BrioGame({ width: 320, height: 180, container, pixelRatio: 2 });
        const camera = new BrioCamera2D("cam", { x: 10.3, y: 0 });
        game.addCamera(camera);
        camera.pixelSnap = snap;
        build(game);
        recorded.clear();
        game.renderFrame();
        return recorded.calls
            .filter((c) => c.name === "translate")
            .map((c) => Number(c.args[0]))
            .filter((x) => x !== 0);
    }

    it("draws the view and its objects at whole canvas pixels", () => {
        const build = (game: BrioGame): void => {
            game.addObject(box("obj", 20.2));
        };
        expect(translations(false, build)[1]).toBeCloseTo(20.2);
        // Two canvas pixels per unit: halves are whole
        expect(translations(true, build)).toEqual([-10.5, 20]);
    });

    it("moves a family with its topmost member", () => {
        const [, root, childShift] = translations(true, (game) => {
            const parent = game.addObject(box("obj", 20.2));
            const child = box("child", 5.1);
            parent.transform.addChild(child.transform);
            game.addObject(child);
        });
        expect(root).toBe(20);
        expect(childShift).toBeCloseTo(-0.2);
    });
});
