import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Particles (T-03), tints and additive blending (T-02). The parity tests draw the same scenes on WebGPU

for (const scene of ["particles", "tints"]) {
    test(`WebGL2 draws the scene '${scene}'`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (name) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            await parity.start(parity.scenes[name], "webgl2");
        }, scene);
        await expect(page.locator("canvas")).toHaveScreenshot(`${scene}.png`);
    });

    test(`the 2D canvas draws the scene '${scene}' like WebGL2`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const far = await page.evaluate(async (name) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            const draw = async (backend: "webgl2" | "canvas2d") =>
                parity.pixels(await parity.start(parity.scenes[name], backend)).data;
            const gpu = await draw("webgl2");
            const canvas = await draw("canvas2d");
            let count = 0;
            for (let i = 0; i < gpu.length; i += 4) {
                const off = Math.max(
                    Math.abs(gpu[i] - canvas[i]),
                    Math.abs(gpu[i + 1] - canvas[i + 1]),
                    Math.abs(gpu[i + 2] - canvas[i + 2]),
                );
                if (off > 24) count++;
            }
            return count / (gpu.length / 4);
        }, scene);
        // Edges, the filtered borders of the squares of the image, and particle colors rounded to 8 steps
        expect(far).toBeLessThan(0.03);
    });
}
