import { marshResult, playMarsh } from "./action";
import { expect, hideTexts, openExample, skipFrames, test } from "./fixtures";
import { replayOnNewPage, STEP } from "./replay";

test.describe("2d-action", () => {
    const PAGE = "/examples/2d-action/";

    test("matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await skipFrames(page, 90);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("marsh.png");
    });

    test("is played to the crystal, and a replay of the input plays the same game", async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await openExample(page, PAGE, { frozen: true });
        const { recording, sights } = await page.evaluate(playMarsh, STEP);
        const played = await page.evaluate(marshResult);
        expect(played).toMatchObject({ finished: true, lit: 5, retries: 0 });
        expect(sights.fight).toBeGreaterThan(0);
        await replayOnNewPage(page, recording, sights);
        expect(await page.evaluate(marshResult)).toEqual(played);
    });
});
