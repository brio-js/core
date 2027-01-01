import { collect, testEffects } from "./effects";
import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// One picture per effect and per tone mapping operator (R-06); `webgpu/parity.spec.ts` compares them with WebGPU
for (const name of [
    "bloom",
    "vignette",
    "grading",
    "pixelate",
    "dither",
    "custom",
    "scene-stage",
    "split",
    "layers",
    "reinhard",
    "aces",
    "agx",
    "neutral",
]) {
    test(`effect-${name}`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (scene) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            await parity.start(parity.scenes[scene], "webgl2");
        }, `effect-${name}`);
        await expect(page.locator("canvas")).toHaveScreenshot(`${name}.png`);
    });
}

for (const mode of ["msaa", "fxaa", "none"] as const) {
    test(`antialias: "${mode}"`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (mode) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            parity.setAntialias(mode);
            await parity.start(parity.scenes.standard, "webgl2");
        }, mode);
        await expect(page.locator("canvas")).toHaveScreenshot(`antialias-${mode}.png`, {
            maxDiffPixels: 20,
        });
    });
}

test("effects that change nothing leave the picture as it was", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        parity.disableAntialiasing();
        const game = await parity.start(parity.scenes["tone-aces"], "webgl2");
        const camera = window.__must(game.cameras3D.get("cam"), "camera");
        // The clear color takes the tone mapping of the picture only with a chain
        camera.clearColor = "#000000";
        game.renderFrame();
        const plain = parity.pixels(game);
        camera.effects = [new parity.B.BrioVignette({ strength: 0 })];
        game.renderFrame();
        return parity.compare(plain, parity.pixels(game));
    });
    expect(result.colors).toBeGreaterThan(50);
    expect(result.max).toBeLessThanOrEqual(1);
});

test("without float images, the display effects are drawn and the others reported once", async ({
    page,
}) => {
    const messages = collect(page);
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const getExtension = WebGL2RenderingContext.prototype.getExtension;
        WebGL2RenderingContext.prototype.getExtension = function (this: unknown, name: string) {
            return name.startsWith("EXT_color_buffer")
                ? null
                : (getExtension.call(this as WebGL2RenderingContext, name) as unknown);
        } as typeof getExtension;
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const { BrioBloom, BrioPixelate } = parity.B;
        const game = await parity.start(parity.scenes["tone-aces"], "webgl2");
        const camera = window.__must(game.cameras3D.get("cam"), "camera");
        const plain = parity.pixels(game);
        camera.effects = [new BrioBloom()];
        game.renderFrame();
        game.renderFrame();
        const bloom = parity.compare(plain, parity.pixels(game)).flatMax;
        camera.effects = [new BrioBloom(), new BrioPixelate({ size: 8 })];
        game.renderFrame();
        return { bloom, pixelated: parity.compare(plain, parity.pixels(game)).off8 };
    });
    expect(result.bloom).toBeLessThanOrEqual(1);
    expect(result.pixelated).toBeGreaterThan(500);
    expect(messages.filter((text) => text.includes("effects"))).toHaveLength(1);
});

testEffects("webgl2");
