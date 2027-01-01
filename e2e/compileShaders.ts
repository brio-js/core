import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/**
 * `game.compileShaders()` leaves nothing to compile for what is out of view, hidden or still to come, reports its progress
 * and does not touch the page (R-04).
 *
 * @param page Page of the test
 * @param renderBackend Backend of the games
 */
export async function expectCompiledAhead(
    page: Page,
    renderBackend: "webgl2" | "webgpu",
): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async (renderBackend) => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        let made = 0;
        const gl = WebGL2RenderingContext.prototype;
        const { linkProgram } = gl;
        gl.linkProgram = function (program) {
            made++;
            linkProgram.call(this, program);
        };
        if (renderBackend === "webgpu") {
            const gpu = GPUDevice.prototype;
            const { createRenderPipeline } = gpu;
            gpu.createRenderPipeline = function (descriptor) {
                made++;
                return createRenderPipeline.call(this, descriptor);
            };
        }

        const play = async (ahead: boolean) => {
            made = 0;
            const container = document.createElement("div");
            document.body.append(container);
            const game = new B.BrioGame({
                width: 160,
                height: 120,
                container,
                dimension: "3d",
                renderBackend,
            });
            const shader = new B.BrioShader("shd_glow", {
                glsl: { fragment: "void surface(inout BrioSurface s) { s.emissive.r += 0.5; }" },
                wgsl: {
                    fragment:
                        "fn surface(s: ptr<function, BrioSurface>) { (*s).emissive.r += 0.5; }",
                },
            });
            game.preload(() => [
                shader,
                B.BrioMesh.createBox("box", 1, 1, 1),
                new B.BrioMaterial("plain", { color: "#4488cc" }),
                new B.BrioMaterial("glow", { shading: "standard", shader: "shd_glow" }),
                new B.BrioMaterial("toon", { shading: "toon" }),
                new B.BrioMaterial("glass", { shading: "vertex", opacity: 0.5 }),
            ]);
            const camera = new B.BrioCamera3D("cam", { position: { x: 0, y: 0, z: 0 } });
            camera.target = { x: 0, y: 0, z: -5 };
            const sun = new B.BrioLight("sun", "directional", { castShadow: true });
            const place = (name: string, material: string, z: number) => {
                const object = new B.BrioObject3D(name, "box", material);
                object.transform.position = { x: 0, y: 0, z };
                return object;
            };
            const hidden = place("hidden", "toon", -4);
            hidden.transform.visibility = false;
            const behind = [0, 1, 2].map((i) => place(`behind_${i}`, "glow", 5 + i * 2));
            const prefab = place("prefab", "glass", 4);
            game.load(() => [camera, sun, place("front", "plain", -5), hidden, ...behind]);
            await game.ready();
            const blank = game.canvas.toDataURL();
            const progress: number[] = [];
            if (ahead) {
                await game.compileShaders({
                    objects: [prefab],
                    onProgress: ({ compiled, total }) => progress.push(compiled / total),
                });
            }
            const before = made;
            const untouched = game.canvas.toDataURL() === blank;
            game.update(() => {});
            await game.ready();
            game.pause();
            game.step(1 / 60);
            const first = made;
            hidden.transform.visibility = true;
            game.step(1 / 60);
            camera.target = { x: 0, y: 0, z: 5 };
            game.addObject(prefab);
            game.step(1 / 60);
            // Nearer, only one of the three is in view
            camera.position = { x: 0, y: 0, z: 8 };
            game.step(1 / 60);
            const picture = game.canvas.toDataURL();
            const later = made - first;
            game.end();
            container.remove();
            return { before, first: first - before, later, progress, untouched, picture };
        };
        const ahead = await play(true);
        const plain = await play(false);
        gl.linkProgram = linkProgram;
        return { ahead, plain, same: ahead.picture === plain.picture };
    }, renderBackend);

    const { ahead, plain } = result;
    expect(plain.later).toBeGreaterThan(2);
    expect(ahead.before).toBeGreaterThanOrEqual(plain.first + plain.later);
    expect(ahead.first).toBe(0);
    expect(ahead.later).toBe(0);
    expect(ahead.untouched).toBe(true);
    expect(ahead.progress.length).toBeGreaterThan(0);
    expect(ahead.progress.at(-1)).toBe(1);
    expect(ahead.progress.slice().sort((a, b) => a - b)).toEqual(ahead.progress);
    expect(result.same).toBe(true);
}
