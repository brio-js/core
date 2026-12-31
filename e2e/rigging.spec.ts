import { expect, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Rigs made in code in a real browser: weights by distance (A-08) and the file a model is saved to (A-10)

test("a tube bound by distance bends without collapsing", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        await parity.start(parity.scenes.binding, "webgl2");
    });
    await expect(page.locator("canvas")).toHaveScreenshot("binding.png");
});

test("a model saved as GLB draws the same after loading it", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const { B } = parity;
        const model = parity.boundTube("tube");
        const draw = async (shown: typeof model) =>
            parity.pixels(await parity.start(parity.bentRow([shown]), "webgl2"));
        const before = await draw(model);
        const url = URL.createObjectURL(new Blob([await model.toGLB()]));
        const loaded = await new B.BrioModel("tube", url, { format: "glb" }).load();
        const { off2, colors } = parity.compare(before, await draw(loaded));
        const texture = window.__must(loaded.primaryMaterial?.texture, "texture");
        return { off2, colors, size: [texture.width, texture.height], warnings: loaded.warnings };
    });
    expect(result).toMatchObject({ off2: 0, size: [64, 32], warnings: [] });
    expect(result.colors).toBeGreaterThan(100);
});
