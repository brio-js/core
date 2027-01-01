import { advanceFrames, expect, openExample, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// One picture per technique of the low-fidelity kit (R-13); `webgpu/parity.spec.ts` compares them with WebGPU, and
// `effects.spec.ts` has the one of `BrioDither`
for (const name of ["vertex-light", "retro-snap", "retro-affine", "retro-filter"]) {
    test(name, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (scene) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            await parity.start(parity.scenes[scene], "webgl2");
        }, name);
        await expect(page.locator("canvas")).toHaveScreenshot(`${name}.png`);
    });
}

test.describe("3d-retro-room", () => {
    const PAGE = "/examples/3d-retro-room/";

    test("matches its golden frames with the techniques on and off", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 30);
        const canvas = page.locator("#game canvas");
        await expect(canvas).toHaveScreenshot("room.png");
        for (let key = 1; key <= 6; key++) {
            await page.keyboard.press(String(key));
            await advanceFrames(page, 1);
        }
        await expect(page.locator('button[aria-pressed="false"]')).toHaveCount(6);
        await expect(canvas).toHaveScreenshot("room-plain.png");
    });

    test("is drawn plain on Canvas2D, which says once what it leaves out", async ({ page }) => {
        const warnings: string[] = [];
        page.on("console", (message) => {
            if (message.type() === "warning") warnings.push(message.text());
        });
        await openExample(page, `${PAGE}?backend=canvas2d`, { frozen: true });
        await advanceFrames(page, 10);
        const stats = await page.evaluate(() => window.__game().renderStats.objects3DDrawn);
        expect(stats).toBeGreaterThan(20);
        expect(warnings.filter((text) => text.includes("camera effects"))).toHaveLength(1);
        expect(warnings.filter((text) => text.includes("full resolution"))).toHaveLength(1);
        expect(warnings).toHaveLength(2);
    });
});
