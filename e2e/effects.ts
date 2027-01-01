import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Camera effects (R-06) beyond their pictures: what they allocate, and what happens when something is missing. Shared by
// the WebGL2 and WebGPU projects.

const PARITY = "/e2e/pages/parity.js";

/** Registers the tests of the effects on `backend`. */
export function testEffects(backend: "webgl2" | "webgpu"): void {
    test("a chain without enabled effects allocates nothing, and frees its images when it is turned off", async ({
        page,
    }) => {
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(
            async ({ path, backend }) => {
                const parity = (await import(path)) as ParityPage;
                const game = await parity.start(parity.scenes.standard, backend);
                const { BrioBloom, BrioPixelate } = parity.B;
                const camera = window.__must(game.cameras3D.get("cam"), "camera");
                const memory = () => ({ ...game.renderStats.memory });
                const draw = (frames: number) => {
                    for (let i = 0; i < frames; i++) game.renderFrame();
                    return memory();
                };
                const without = draw(2);
                camera.effects = [
                    new BrioBloom({ enabled: false }),
                    new BrioBloom({ intensity: 0 }),
                    new BrioPixelate({ enabled: false }),
                ];
                const disabled = draw(2);
                camera.effects = [new BrioBloom(), new BrioPixelate()];
                const first = draw(3);
                const later = draw(100);
                camera.renderScale = 0.5;
                draw(70);
                camera.renderScale = 1;
                const resized = draw(70);
                camera.effects = [];
                return { without, disabled, first, later, resized, off: draw(70) };
            },
            { path: PARITY, backend },
        );
        expect(result.disabled).toEqual(result.without);
        expect(result.first.textures).toBeGreaterThan(result.without.textures + 4);
        expect(result.first.bytes).toBeGreaterThan(result.without.bytes + 240 * 180 * 8);
        expect(result.later).toEqual(result.first);
        expect(result.resized).toEqual(result.first);
        expect(result.off).toEqual(result.without);
    });

    test("an effect that does not compile is left out, and keeps its last good source after that", async ({
        page,
        pageErrors,
    }) => {
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(
            async ({ path, backend }) => {
                const parity = (await import(path)) as ParityPage;
                const { BrioScreenEffect, BrioShader } = parity.B;
                const game = await parity.start(parity.scenes["effect-none"], backend);
                const camera = window.__must(game.cameras3D.get("cam"), "camera");
                const paint = (color: string) => ({
                    glsl: { fragment: `void fragment(inout vec4 c) { c.rgb = vec3(${color}); }` },
                    wgsl: {
                        fragment: `fn fragment(c: ptr<function, vec4f>) { *c = vec4f(vec3f(${color}), 1.0); }`,
                    },
                });
                const repaint = (color: string) => {
                    const { glsl, wgsl } = paint(color);
                    shader.fragment = glsl.fragment;
                    shader.wgsl = wgsl;
                };
                const draw = async () => {
                    game.renderFrame();
                    await parity.settle(game.renderBackend);
                    game.renderFrame();
                    return [...parity.pixels(game).data.slice(0, 3)];
                };
                const plain = await draw();
                const shader = new BrioShader("shd_paint", {
                    domain: "screen",
                    ...paint("missing"),
                });
                camera.effects = [new BrioScreenEffect({ shader })];
                const broken = await draw();
                repaint("1.0, 0.0, 0.0");
                const fixed = await draw();
                repaint("missing");
                const brokenAgain = await draw();
                repaint("0.0, 0.0, 1.0");
                return { plain, broken, fixed, brokenAgain, last: await draw() };
            },
            { path: PARITY, backend },
        );
        expect(result.broken).toEqual(result.plain);
        expect(result.fixed).toEqual([255, 0, 0]);
        expect(result.brokenAgain).toEqual([255, 0, 0]);
        expect(result.last).toEqual([0, 0, 255]);
        // One report per broken source
        expect(pageErrors).toHaveLength(2);
        expect(pageErrors.join("\n")).toContain("BrioShader 'shd_paint' failed to compile");
        pageErrors.length = 0;
    });

    test("antialias chooses how the edges look, with effects and without", async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const colors = await page.evaluate(
            async ({ path, backend }) => {
                const parity = (await import(path)) as ParityPage;
                // One flat color on another: every other color comes from an edge
                const scene = (effects: boolean) => ({
                    preload: () => [
                        parity.B.BrioMesh.createBox("box"),
                        new parity.B.BrioMaterial("mat", { color: "#ffffff", shading: "unlit" }),
                    ],
                    load: () => [
                        new parity.B.BrioCamera3D("cam", {
                            position: { x: 1, y: 2, z: 3 },
                            clearColor: "#000000",
                            effects: effects ? [new parity.B.BrioVignette({ strength: 0 })] : [],
                        }),
                        new parity.B.BrioObject3D("box", "box", "mat"),
                    ],
                });
                const count = async (effects: boolean) => {
                    const game = await parity.start(scene(effects), backend);
                    const { data } = parity.pixels(game);
                    return new Set(new Uint32Array(data.buffer)).size;
                };
                const counts: Record<string, number[]> = {};
                for (const mode of ["msaa", "fxaa", "none"] as const) {
                    parity.setAntialias(mode);
                    counts[mode] = [await count(false), await count(true)];
                }
                return counts;
            },
            { path: PARITY, backend },
        );
        expect(Math.min(...colors.msaa)).toBeGreaterThan(2);
        expect(Math.min(...colors.fxaa)).toBeGreaterThan(4);
        expect(colors.none).toEqual([2, 2]);
    });
}

/** Warnings and errors that the page prints. */
export function collect(page: Page): string[] {
    const messages: string[] = [];
    page.on("console", (message) => {
        if (message.type() === "warning" || message.type() === "error")
            messages.push(message.text());
    });
    return messages;
}
