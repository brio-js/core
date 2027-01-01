import { testEnvironment } from "./environment";
import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Balls from mirror to rough that only an environment lights (R-05); `webgpu/parity.spec.ts` compares them with WebGPU
for (const name of ["environment", "environment-studio"]) {
    test(name, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (scene) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            await parity.start(parity.scenes[scene], "webgl2");
        }, name);
        await expect(page.locator("canvas")).toHaveScreenshot(`${name}.png`);
    });
}

testEnvironment("webgl2");

test("the software renderer takes the diffuse light, and says that it draws no sky", async ({
    page,
}) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const { B } = parity;
        const warnings: string[] = [];
        const { warn } = console;
        console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
        const sky = B.BrioEnvironment.studio("env", { intensity: 0.5 });
        const game = await parity.start(
            {
                preload: () => [
                    B.BrioMesh.createBox("mesh_box", 1.5),
                    new B.BrioMaterial("mat", { color: "#ffffff" }),
                ],
                load: () => [
                    new B.BrioCamera3D("cam", { position: { x: 0, y: 0, z: 4 } }),
                    new B.BrioLight("none", "ambient", { intensity: 0 }),
                    new B.BrioObject3D("box", "mesh_box", "mat"),
                ],
            },
            "canvas2d",
        );
        const camera = window.__must(game.cameras3D.get("cam"), "camera");
        const middle = () => {
            game.renderFrame();
            const { data, width, height } = parity.pixels(game);
            return data[((height >> 1) * width + (width >> 1)) * 4];
        };
        const dark = middle();
        camera.environment = camera.sky = sky;
        const lit = middle();
        middle();
        console.warn = warn;
        game.end();
        return { dark, lit, warnings: warnings.filter((text) => text.includes("sky")).length };
    });
    expect(result.dark).toBeLessThan(10);
    expect(result.lit).toBeGreaterThan(60);
    expect(result.warnings).toBe(1);
});
