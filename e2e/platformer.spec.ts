import { expect, hideTexts, openExample, skipFrames, test } from "./fixtures";
import { islesResult, playIsles, replayIsles, STEP } from "./platformer";

test.describe("3d-platformer", () => {
    const PAGE = "/examples/3d-platformer/";

    test("matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await skipFrames(page, 30);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("start.png");
    });

    test("is played to the gate, and a replay of the input plays the same game", async ({
        page,
    }) => {
        test.setTimeout(120_000);
        await openExample(page, PAGE, { frozen: true });
        const { recording, wallJumps, sights } = await page.evaluate(playIsles, STEP);
        const played = await page.evaluate(islesResult);
        expect(played).toMatchObject({ finished: true, lamps: 8, falls: 0 });
        expect(wallJumps).toBeGreaterThanOrEqual(3);

        // A new page knows nothing of the first run. The recording goes through JSON, as a saved one would
        await page.reload();
        await page.waitForFunction(() => window.brioGame !== undefined);
        await page.evaluate(() => window.__game().ready());
        const saved = JSON.parse(JSON.stringify(recording)) as typeof recording;
        let from = 0;
        for (const [name, frame] of Object.entries(sights)) {
            await page.evaluate(replayIsles, [saved, from, frame] as [
                typeof recording,
                number,
                number,
            ]);
            from = frame;
            await hideTexts(page);
            await expect(page.locator("#game canvas")).toHaveScreenshot(`${name}.png`);
        }
        await page.evaluate(replayIsles, [saved, from, recording.deltas.length] as [
            typeof recording,
            number,
            number,
        ]);
        expect(await page.evaluate(islesResult)).toEqual(played);
    });

    test("is playable with the keyboard on Canvas2D", async ({ page }) => {
        await openExample(page, `${PAGE}?backend=canvas2d`, { frozen: true });
        await skipFrames(page, 20);
        const before = await page.evaluate(islesResult);
        await page.keyboard.down("w");
        await page.keyboard.down(" ");
        await skipFrames(page, 20);
        const after = await page.evaluate(islesResult);
        expect(after.place[1]).toBeGreaterThan(before.place[1] + 1);
        expect(after.place[2]).toBeLessThan(before.place[2] - 1);
    });
});
