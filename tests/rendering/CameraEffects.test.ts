import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { BrioRenderTarget } from "../../src/rendering/BrioRenderTarget";
import {
    BrioBloom,
    BrioColorGrading,
    BrioFXAA,
    BrioDither,
    BrioPixelate,
    BrioScreenEffect,
    BrioVignette,
} from "../../src/rendering/effects/index";
import type {
    AntialiasMode,
    RenderBackend,
    RenderCapabilities,
    RenderPassDescriptor,
} from "../../src/rendering/contracts/RenderBackend";
import {
    BLOOM_FLOATS,
    bloomLevels,
    EffectChain,
    hasActiveEffects,
    MAX_BLOOM_LEVELS,
    packBloom,
} from "../../src/rendering/gpu/EffectChain";
import { buildScreenGlsl, buildScreenWgsl } from "../../src/rendering/gpu/EffectShaders";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";

const HOOK = "void fragment(inout vec4 color) { color.rgb *= 0.5; }";

function screenShader(): BrioShader {
    return new BrioShader("shd_half", { domain: "screen", glsl: { fragment: HOOK } });
}

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("effects", () => {
    it("have defaults that can be seen", () => {
        expect(new BrioBloom()).toMatchObject({
            kind: "bloom",
            enabled: true,
            threshold: 1,
            softness: 0.5,
            intensity: 0.6,
            radius: 0.7,
        });
        expect(new BrioVignette()).toMatchObject({ strength: 0.5, start: 0.4, color: "#000000" });
        expect(new BrioPixelate()).toMatchObject({ size: 4, stage: "display" });
        expect(new BrioDither()).toMatchObject({
            levels: 32,
            strength: 1,
            size: 1,
            stage: "display",
        });
    });

    it("write their properties into the parameters of their shader", () => {
        const vignette = new BrioVignette({ strength: 0.2, start: 0.1, color: "#102030" });
        vignette.strength = 0.9;
        vignette.start = 0.3;
        vignette.color = "red";
        expect(vignette.parameters).toEqual({ uStrength: 0.9, uStart: 0.3, uColor: "red" });
        expect(vignette.color).toBe("red");
        const dither = new BrioDither({ levels: 8, strength: 0.5, size: 2 });
        dither.levels = 16;
        expect(dither.parameters).toEqual({ uLevels: 16, uStrength: 0.5, uSize: 2 });
        const pixelate = new BrioPixelate({ size: 8 });
        pixelate.size = 5;
        expect(pixelate.parameters).toEqual({ uSize: 5 });
        const fxaa = new BrioFXAA({ softness: 0.2 });
        expect(fxaa).toMatchObject({ softness: 0.2, stage: "picture" });
        fxaa.softness = 1;
        expect(fxaa.parameters).toEqual({ uSoftness: 1 });
        const image = new BrioTexture("lut.png");
        const grading = new BrioColorGrading({ image, strength: 0.4 });
        expect(grading.image).toBe(image);
        grading.strength = 0.6;
        expect(grading.strength).toBe(0.6);
    });

    it("share one shader per kind", () => {
        expect(new BrioVignette().shader).toBe(new BrioVignette().shader);
        expect(new BrioPixelate().shader).toBe(new BrioPixelate().shader);
    });

    it("refuse a shader of another domain", () => {
        const shader = new BrioShader("shd_surface", { glsl: { fragment: HOOK } });
        expect(() => new BrioScreenEffect({ shader })).toThrow(/domain: "screen"/);
    });
});

describe("EffectChain", () => {
    it("sorts the effects by stage, in the order of the list", () => {
        const bloom = new BrioBloom();
        const vignette = new BrioVignette();
        const pixelate = new BrioPixelate();
        const early = new BrioScreenEffect({ shader: screenShader(), stage: "scene" });
        const chain = new EffectChain();
        const fxaa = new BrioFXAA();
        chain.collect([vignette, early, pixelate, fxaa, bloom], true);
        expect(chain.scene.slice(0, chain.sceneCount)).toEqual([early, bloom]);
        expect(chain.display.slice(0, chain.displayCount)).toEqual([vignette, pixelate]);
        expect(chain.picture.slice(0, chain.pictureCount)).toEqual([fxaa]);
        expect(chain.active).toBe(true);
        chain.collect([bloom], false);
        expect(chain.active).toBe(false);
        chain.collect(undefined, true);
        expect(chain.active).toBe(false);
    });

    it("puts the anti-aliasing of the game before the effects of a camera, on the canvas only", () => {
        const always = new BrioFXAA();
        const own = new BrioScreenEffect({ shader: screenShader(), stage: "picture" });
        const chain = new EffectChain(always);
        chain.collect([own], true);
        expect(chain.picture.slice(0, chain.pictureCount)).toEqual([always, own]);
        chain.collect(undefined, true);
        expect(chain.active).toBe(true);
        chain.collect(undefined, false);
        expect(chain.active).toBe(false);
    });

    it("leaves out what draws nothing and what is still loading", () => {
        const off = [new BrioBloom({ intensity: 0 }), new BrioPixelate({ enabled: false })];
        expect(hasActiveEffects(off)).toBe(false);
        expect(hasActiveEffects([])).toBe(false);
        expect(hasActiveEffects(undefined)).toBe(false);
        const loading = new BrioScreenEffect({
            shader: new BrioShader("shd_file", { domain: "screen", url: "a.glsl" }),
        });
        const grading = new BrioColorGrading({ image: new BrioTexture("lut.png") });
        const chain = new EffectChain();
        chain.collect([...off, loading, grading], true);
        expect(chain.active).toBe(false);
    });
});

describe("bloom numbers", () => {
    it("halves the picture down to a few pixels", () => {
        expect(bloomLevels(1920, 1080)).toBe(8);
        expect(bloomLevels(240, 180)).toBe(5);
        expect(bloomLevels(1, 1)).toBe(1);
        expect(bloomLevels(1 << 14, 1 << 14)).toBe(MAX_BLOOM_LEVELS);
    });

    it("keeps the strength of the glow whatever its radius", () => {
        const out = new Float32Array(BLOOM_FLOATS);
        for (const radius of [0, 0.5, 1]) {
            packBloom(out, new BrioBloom({ radius, intensity: 2 }), 4);
            let light = 0;
            for (let i = 0; i < 4; i++) light += out[3] * out[2] ** i;
            expect(light).toBeCloseTo(2);
        }
        packBloom(out, new BrioBloom({ threshold: 2, softness: 3 }), 1);
        expect([...out.slice(0, 2)]).toEqual([2, 2]);
    });
});

describe("screen shaders", () => {
    it("hold the hook of the game in both languages", () => {
        expect(buildScreenGlsl({ fragment: HOOK })).toContain(HOOK);
        const hook = "fn fragment(color: ptr<function, vec4f>) { }";
        const built = buildScreenWgsl({ fragment: hook }, false);
        expect(built.code.split("\n")[built.hookOffset]).toBe(hook);
    });
});

describe("camera effects in a game", () => {
    const passes: RenderPassDescriptor[] = [];

    /** A game on a backend that records its passes, and the options of `initBackend()`. */
    async function start(effects: boolean, antialias?: AntialiasMode) {
        passes.length = 0;
        stubCanvasContext(() => createRecordingContext().ctx);
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            capabilities: fake<RenderCapabilities>({ gpu: true, effects }),
            stats: { drawCalls: 0, triangles: 0, objects: 0 },
            init: () => Promise.resolve(true),
            beginPass: (descriptor: RenderPassDescriptor) => passes.push({ ...descriptor }),
            submit: () => undefined,
            endPass: () => undefined,
            present: () => undefined,
            dispose: () => undefined,
        });
        const init = vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
        const game = new BrioGame({
            width: 320,
            height: 180,
            container: document.createElement("div"),
            dimension: "3d",
            renderBackend: "webgl2",
            antialias,
        });
        const camera = new BrioCamera3D("cam", { effects: [new BrioVignette()] });
        game.load(() => [camera]);
        await game.ready();
        return { game, camera, options: init.mock.calls.at(-1)?.[3] };
    }

    it("reach the pass only while one is enabled, and not in a render target", async () => {
        const { game, camera } = await start(true);
        game.renderFrame();
        expect(must(passes.at(-1)).effects).toBe(camera.effects);
        camera.effects[0].enabled = false;
        game.renderFrame();
        expect(must(passes.at(-1)).effects).toBeUndefined();
        camera.effects[0].enabled = true;
        camera.renderTarget = new BrioRenderTarget("rt", { width: 16, height: 16 });
        game.renderFrame();
        expect(must(passes.at(-1)).effects).toBeUndefined();
    });

    it("are reported once by a backend that cannot draw them", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => undefined);
        const { game } = await start(false);
        game.renderFrame();
        game.renderFrame();
        expect(must(passes.at(-1)).effects).toBeUndefined();
        const warnings = report.mock.calls.filter((call) => String(call[1]).includes("effects"));
        expect(warnings).toHaveLength(1);
    });

    it("come with the antialias option of the game", async () => {
        expect((await start(true)).options).toEqual({ antialias: "msaa" });
        expect((await start(true, "fxaa")).options).toEqual({ antialias: "fxaa" });
    });
});

describe("WebGL2Backend antialias", () => {
    it("asks the context for it", async () => {
        const asked: (boolean | undefined)[] = [];
        const { gl } = createFakeWebGL2();
        const getContext = (type: string, options?: WebGLContextAttributes): object => {
            if (type !== "webgl2") return createRecordingContext().ctx;
            asked.push(options?.antialias);
            return gl;
        };
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            fake<HTMLCanvasElement["getContext"]>(getContext),
        );
        await new WebGL2Backend().init(document.createElement("canvas"));
        await new WebGL2Backend({ antialias: "none" }).init(document.createElement("canvas"));
        expect(asked).toEqual([true, false]);
    });
});
