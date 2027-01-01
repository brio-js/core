import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// 3D at a lower resolution (Q-01): each filter, and 2D that stays at full resolution

for (const [scene, file] of [
    ["scaled", "scaled-linear.png"],
    ["scaled-nearest", "scaled-nearest.png"],
] as const) {
    test(`${scene}: half resolution under a sharp interface`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(async (name) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            const game = await parity.start(parity.scenes[name], "webgl2");
            const camera = window.__must(game.cameras3D.get("cam_scaled"), "camera");
            const context = window.__must(game.canvas.getContext("2d"), "context");
            // The sign of the interface is opaque and covers the scaled view
            const sign = () => [...context.getImageData(9, 9, 62, 30).data];
            const size = () => [game.canvas.width, game.canvas.height, game.canvas.style.width];
            const reduced = { scale: game.renderStats.renderScale3D, sign: sign(), size: size() };
            camera.renderScale = 1;
            game.renderFrame();
            const full = { scale: game.renderStats.renderScale3D, sign: sign(), size: size() };
            camera.renderScale = 0.5;
            game.renderFrame();
            return {
                scales: [reduced.scale, full.scale],
                sameSign: reduced.sign.every((value, i) => value === full.sign[i]),
                sizes: [reduced.size, full.size],
            };
        }, scene);
        expect(result.scales).toEqual([0.5, 1]);
        expect(result.sameSign).toBe(true);
        // Pointer positions are taken against the size of the canvas
        expect(result.sizes[0]).toEqual(result.sizes[1]);
        await expect(page.locator("canvas")).toHaveScreenshot(file);
    });
}

test("the quality of the game changes while it runs, and back", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const game = await parity.start(parity.scenes["quality-low"], "webgl2");
        const context = window.__must(game.canvas.getContext("2d"), "context");
        const picture = (quality: typeof game.rendering.quality): number[] => {
            game.rendering.quality = quality;
            game.renderFrame();
            return [...context.getImageData(0, 0, game.canvas.width, game.canvas.height).data];
        };
        const same = (a: number[], b: number[]) => a.every((value, i) => value === b[i]);
        const low = picture("low");
        const high = picture("high");
        const flat = picture({ shadows: false });
        return {
            highDiffers: !same(low, high),
            shadowsDiffer: !same(high, flat),
            highAgain: same(high, picture(undefined)),
            lowAgain: same(low, picture("low")),
        };
    });
    expect(result).toEqual({
        highDiffers: true,
        shadowsDiffer: true,
        highAgain: true,
        lowAgain: true,
    });
    await expect(page.locator("canvas")).toHaveScreenshot("quality-low.png");
});
