import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Light and sky of an environment (R-05) beyond their pictures: a file that is loaded, used, unloaded and loaded again.
// Shared by the WebGL2 and WebGPU projects.

const PARITY = "/e2e/pages/parity.js";

/** Radiance picture of 64x32 pixels, green everywhere and twice as bright as white. */
function greenSky(): Buffer {
    const pixels = Buffer.alloc(64 * 32 * 4);
    for (let i = 0; i < pixels.length; i += 4) pixels.set([0, 128, 0, 130], i);
    return Buffer.concat([
        Buffer.from("#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 32 +X 64\n"),
        pixels,
    ]);
}

/** Registers the tests of the environment on `backend`. */
export function testEnvironment(backend: "webgl2" | "webgpu"): void {
    test("an .hdr file lights the scene and fills its background until it is unloaded", async ({
        page,
    }) => {
        await page.route("**/green.hdr", (route) => route.fulfill({ body: greenSky() }));
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(
            async ({ path, backend }) => {
                const parity = (await import(path)) as ParityPage;
                const { B } = parity;
                const sky = new B.BrioEnvironment("env_green", "/green.hdr", { intensity: 0.5 });
                const game = await parity.start(
                    {
                        preload: () => [
                            sky,
                            B.BrioMesh.createSphere("mesh_ball", 1, 24),
                            new B.BrioMaterial("mat", {
                                color: "#ffffff",
                                shading: "standard",
                                metalness: 1,
                                roughness: 0.5,
                            }),
                        ],
                        load: () => [
                            new B.BrioCamera3D("cam", {
                                position: { x: 0, y: 0, z: 4 },
                                target: { x: 0, y: 0, z: 0 },
                                clearColor: "#000080",
                            }),
                            new B.BrioLight("none", "ambient", { intensity: 0 }),
                            new B.BrioObject3D("ball", "mesh_ball", "mat"),
                        ],
                    },
                    backend,
                );
                const camera = window.__must(game.cameras3D.get("cam"), "camera");
                const look = () => {
                    game.renderFrame();
                    const { data, width, height } = parity.pixels(game);
                    const at = (x: number, y: number) => {
                        const i = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
                        return Array.from(data.subarray(i, i + 3));
                    };
                    const { textures, bytes } = game.renderStats.memory;
                    return { ball: at(0.5, 0.5), corner: at(0.02, 0.02), textures, bytes };
                };
                const plain = look();
                camera.environment = sky;
                const lit = look();
                camera.sky = sky;
                const around = look();
                const calls = game.renderStats.drawCalls3D;
                game.unloadAsset("env_green");
                const unloaded = look();
                await sky.load();
                const again = look();
                game.end();
                return { plain, lit, around, calls, unloaded, again };
            },
            { path: PARITY, backend },
        );
        const { plain, lit, around, calls, unloaded, again } = result;
        expect(plain.ball).toEqual([0, 0, 0]);
        expect(plain.corner).toEqual([0, 0, 128]);
        // The light of the file is 2, halved by the option. Metal this rough sends 72% of it to the camera, which is 221 in
        // the picture, and takes no other color
        expect(Math.abs(lit.ball[1] - 221)).toBeLessThanOrEqual(3);
        expect([lit.ball[0], lit.ball[2]]).toEqual([0, 0]);
        expect(lit.corner).toEqual([0, 0, 128]);
        expect(around.corner[1]).toBeGreaterThan(250);
        expect([around.corner[0], around.corner[2]]).toEqual([0, 0]);
        expect(calls).toBe(2);
        expect(around.textures).toBe(plain.textures + 2);
        // Without its picture it lights nothing, and its two images are gone
        expect(unloaded).toEqual(plain);
        expect(again).toEqual(around);
    });

    test("a camera over another one fills its part with its sky", async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const corners = await page.evaluate(
            async ({ path, backend }) => {
                const parity = (await import(path)) as ParityPage;
                const { B } = parity;
                const plain = (name: string, color: string) =>
                    B.BrioEnvironment.gradient(name, { top: color, horizon: color, bottom: color });
                const game = await parity.start(
                    {
                        preload: () => [],
                        load: () => [
                            new B.BrioCamera3D("whole", { sky: plain("red", "#ff0000") }),
                            new B.BrioCamera3D("part", {
                                sky: plain("blue", "#0000ff"),
                                viewport: new B.BrioViewport(0.5, 0.5, 0.5, 0.5),
                            }),
                        ],
                    },
                    backend,
                );
                game.renderFrame();
                const { data, width, height } = parity.pixels(game);
                const at = (x: number, y: number) => {
                    const i = (Math.floor(y * height) * width + Math.floor(x * width)) * 4;
                    return Array.from(data.subarray(i, i + 3));
                };
                const seen = [at(0.1, 0.1), at(0.9, 0.1), at(0.1, 0.9), at(0.9, 0.9)];
                game.end();
                return seen;
            },
            { path: PARITY, backend },
        );
        const red = [255, 0, 0];
        expect(corners.filter((color) => String(color) === String(red))).toHaveLength(3);
        expect(corners).toContainEqual([0, 0, 255]);
    });
}
