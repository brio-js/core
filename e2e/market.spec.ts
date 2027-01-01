import { expect, hideTexts, openExample, skipFrames, test } from "./fixtures";
import { marketResult, walkMarket } from "./market";
import { replayOnNewPage, STEP } from "./replay";

test.describe("3d-dense-level", () => {
    const PAGE = "/examples/3d-dense-level/";

    test("matches its golden frame, and draws only the rooms in sight", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        // The first district is loaded from the first step on
        await skipFrames(page, 2);
        await page.evaluate(() => window.__loads());
        await skipFrames(page, 30);
        const drawn = await page.evaluate(() => {
            const game = window.__game();
            const counts = () => {
                game.renderFrame();
                const { objects3DHiddenBySector, drawCalls3D, triangles3D } = game.renderStats;
                return { hidden: objects3DHiddenBySector, draws: drawCalls3D, triangles3D };
            };
            const both = counts();
            game.rendering.lod = { enabled: false };
            const fullDetail = counts();
            game.rendering.lod = { enabled: true };
            return { both, fullDetail };
        });
        expect(drawn.both.hidden).toBeGreaterThan(0);
        expect(drawn.both.draws).toBeLessThan(60);
        expect(drawn.fullDetail.triangles3D).toBeGreaterThan(drawn.both.triangles3D * 1.5);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("market.png");
    });

    test("is walked to the last letter, and a replay of the input walks the same way", async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await openExample(page, PAGE, { frozen: true });
        const { recording, open, sounds, sights } = await page.evaluate(walkMarket, STEP);
        const walked = await page.evaluate(marketResult);
        expect(walked).toMatchObject({ finished: true, letters: 6 });
        // Each district comes well before its gate, when the one before goes: never more than two
        expect(open).toEqual([
            "street district_fruit",
            "street district_fruit district_glass",
            "street district_glass district_copper",
            "street district_copper",
        ]);
        // Sixteen stalls in a district, whose sounds end with it
        expect(sounds).toEqual({ most: 32, end: 16 });
        await replayOnNewPage(page, recording, sights);
        expect(await page.evaluate(marketResult)).toEqual(walked);
    });
});
