import { expect, test } from "./fixtures";
import { expectAmbientOnCanvas, expectLamps, expectRelief } from "./lights2d";

test("2D lights reach their layers and fade with the distance", async ({ page }) => {
    await expectLamps(page, "webgl2");
});

test("normal maps show the relief of sprites under 2D lights", async ({ page }) => {
    await expectRelief(page, "webgl2");
});

test("the 2D canvas draws global lights like the GPU", async ({ page }) => {
    await expectAmbientOnCanvas(page, "webgl2");
});

test("lamps over walls with a normal map match the golden frame", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(async () => {
        const lights = (await import("/e2e/pages/lights2d.js" as string)) as {
            show(backend: string): Promise<void>;
        };
        await lights.show("webgl2");
    });
    await expect(page.locator("canvas").first()).toHaveScreenshot("lights2d.png");
});
