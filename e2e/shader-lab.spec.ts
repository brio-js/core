import { advanceFrames, expect, openExample, test } from "./fixtures";
import { breakAndRepair } from "./shaderLab";

const PAGE = "/examples/3d-shader-lab/";

test.describe("3d-shader-lab", () => {
    test("matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 30);
        await expect(page.locator("#game canvas")).toHaveScreenshot("lab.png");
    });

    test("survives broken GLSL: it names the line and keeps the last good source on screen", async ({
        page,
        pageErrors,
    }) => {
        test.setTimeout(90_000);
        await breakAndRepair(page, pageErrors, "?backend=webgl2", "glsl");
    });

    test("makes controls from the comments of the parameters", async ({ page }) => {
        await openExample(page, PAGE);
        await expect(page.locator("#parameters input")).toHaveCount(3);
        await page.locator("#parameter_uLines").fill("30");
        await page.locator("#parameter_uBeam").fill("#ff0000");
        const values = await page.evaluate(
            () =>
                window.__must(window.__game().loadedMaterials.get("mat_lab"), "mat_lab").parameters,
        );
        expect(values).toMatchObject({ uLines: 30, uBeam: "#ff0000" });
        // The other language has its own source
        await page.locator('[data-language="wgsl"]').click();
        await expect(page.locator("#source")).toHaveValue(/fn surface/);
        await page.locator("#preset").selectOption({ label: "Molten rock" });
        await expect(page.locator("#parameter_uHeat")).toBeVisible();
    });
});
