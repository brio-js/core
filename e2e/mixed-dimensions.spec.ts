import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Sprites in the 3D world and 3D cameras between 2D layers (T-07). The parity tests draw the same scenes on WebGPU

for (const scene of ["sprites", "layers"]) {
    test(`WebGL2 draws the scene '${scene}'`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (name) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            await parity.start(parity.scenes[name], "webgl2");
        }, scene);
        await expect(page.locator("canvas")).toHaveScreenshot(`${scene}.png`);
    });
}

for (const backend of ["webgl2", "canvas2d"] as const) {
    test(`a 3D prop stands between two 2D layers on ${backend}`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const colors = await page.evaluate(async (backend) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            const image = parity.pixels(await parity.start(parity.scenes.layers, backend));
            const at = (x: number, y: number): number[] => [
                ...image.data.subarray((y * image.width + x) * 4, (y * image.width + x) * 4 + 4),
            ];
            return { back: at(25, 53), prop: at(90, 80), front: at(103, 100), empty: at(5, 170) };
        }, backend);
        expect(colors).toEqual({
            back: [230, 57, 70, 255],
            prop: [208, 128, 64, 255],
            front: [230, 57, 70, 255],
            empty: [0, 0, 0, 0],
        });
    });
}
