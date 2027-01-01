import { must } from "../tests/helpers/fake";
import { expect, openExample, test } from "./fixtures";
import { novelResult, readNovel } from "./novel";
import { replayOnNewPage, STEP } from "./replay";

// The visual novel example (U-05): lines reveal over game time, a choice sets a flag through the published
// dialogue requests, and a save made in the middle of a line restores that line, its reveal and the flags after a
// reload.

const PAGE = "/examples/2d-visual-novel/";

test("plays a branch, saves in the middle of a line and restores it after a reload", async ({
    page,
}) => {
    await page.goto(PAGE);
    await page.evaluate(() => localStorage.clear());
    await page.reload();
    const text = page.locator(".vn-text");
    const speaker = page.locator(".vn-speaker");

    const revealDone = () =>
        page.waitForFunction(
            () => window.__must(window.brioReveal, "window.brioReveal").isFinished,
        );
    /** Waits for the line to be shown whole, then moves on. */
    const next = async () => {
        await revealDone();
        await page.keyboard.press(" ");
    };

    // The first line reveals by itself; Space while it reveals shows it whole
    await expect(speaker).toHaveText("Keeper");
    await page.waitForFunction(() => {
        const reveal = window.__must(window.brioReveal, "window.brioReveal");
        return reveal.visibleCount > 0 && !reveal.isFinished;
    });
    await page.keyboard.press(" ");
    await expect(text).toHaveText(
        "The storm came early tonight. It always does when the lamp is low.",
    );
    await next();
    await expect(speaker).toHaveText("Traveler");
    await revealDone();
    await expect(text).toHaveText("Is there room by the fire? My boat is gone. Just... gone.");
    await next();
    await expect(speaker).toHaveText("Keeper");
    await revealDone();
    await expect(text).toHaveText(/last can is at the top of the tower\.$/);
    await next();

    const choices = page.locator(".vn-choices button");
    await expect(choices).toHaveText(["Carry the oil up the tower", "Rest by the fire"]);
    await choices.first().click();
    await expect(speaker).toHaveText("Traveler");
    const full = "Then let me carry it. I owe the sea a favour.";
    // Save while the line is still revealing
    await page.waitForFunction(() => {
        const reveal = window.__must(window.brioReveal, "window.brioReveal");
        return reveal.visibleCount >= 5;
    });
    await page.keyboard.press("s");
    // Keys are read by the next frame
    await page.waitForFunction(
        () => localStorage.getItem("brio:brio-example-visual-novel-save") !== null,
    );
    const saved = await page.evaluate(() => {
        const raw = window.__must(
            localStorage.getItem("brio:brio-example-visual-novel-save"),
            "the visual novel save",
        );
        const value: unknown = JSON.parse(raw);
        return value;
    });
    expect(saved).toMatchObject({
        dialogue: { status: "line", node: "help", line: 0 },
        flags: { helped: true },
    });
    const elapsed =
        typeof saved === "object" && saved !== null && "elapsed" in saved ? saved.elapsed : -1;
    expect(elapsed).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(1);

    await page.reload();
    await expect(speaker).toHaveText("Keeper");
    await page.keyboard.press("o");
    await expect(speaker).toHaveText("Traveler");
    // Restored mid-line: a prefix of the line that keeps revealing
    const restored = await text.textContent();
    expect(full.startsWith(must(restored))).toBe(true);
    await expect(text).toHaveText(full);

    await next();
    await expect(speaker).toHaveText("Keeper");
    await revealDone();
    await expect(text).toHaveText(/ninth step/);
    await next();
    // The flag restored with the save picks the dawn line
    await expect(text).toHaveText("The light held all night. Two boats came home by it.");
    await expect(page.locator(".vn-text span[style*='color']")).toHaveText("Two");

    // The backlog lists the lines read since the save
    await page.keyboard.press("l");
    await expect(page.locator(".vn-log")).toContainText("Traveler: Then let me carry it.");
});

test("a replay of the recorded clicks reads the same story", async ({ page }) => {
    // The pictures show where things are, without the letters, whose shapes depend on the host
    await page.addInitScript(() => {
        document.addEventListener("DOMContentLoaded", () => {
            const style = document.createElement("style");
            style.textContent = `
                [data-brio-ui] * { color: transparent !important; outline: none !important; }
                .vn-box { height: 92px; box-sizing: border-box; overflow: hidden; }
                .vn-tools { display: none !important; }
                .vn-choices button { height: 38px; width: 300px; overflow: hidden; }`;
            document.head.append(style);
        });
    });
    await openExample(page, PAGE, { frozen: true });
    const { recording, sights } = await page.evaluate(readNovel, STEP);
    const read = await page.evaluate(novelResult);
    expect(read).toMatchObject({
        dialogue: { status: "ended" },
        flags: { helped: false },
        shown: "The end. Load brings back your save.",
    });
    // The line that the save brought back was read twice, and the log has it once
    expect(read.backlog).toHaveLength(7);
    expect(read.backlog[3]).toBe("Traveler: I could not climb another step tonight.");
    await page.evaluate(() => localStorage.clear());
    await replayOnNewPage(page, recording, sights);
    expect(await page.evaluate(novelResult)).toEqual(read);
});

test.describe("on a phone", () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 844, height: 390 } });

    test("is read, saved and answered with taps", async ({ page }) => {
        await page.goto(PAGE);
        await page.waitForFunction(() => window.brioGame !== undefined);
        const box = page.locator(".vn-box");
        const text = page.locator(".vn-text");
        /** Shows the line whole with a tap, whatever it has shown so far, and goes on with another. */
        const read = async (line: string | RegExp) => {
            await page.waitForFunction(() => (window.brioReveal?.visibleCount ?? 0) > 0);
            await box.tap();
            await expect(text).toHaveText(line);
            await box.tap();
        };
        await read(/^The storm came early/);
        await read(/^Is there room by the fire/);
        await read(/^There is always room/);

        // Every control is large enough for a finger, as it is on the screen
        for (const button of await page.locator("[data-brio-ui] button").all()) {
            const { width, height } = must(await button.boundingBox());
            expect(Math.min(width, height)).toBeGreaterThanOrEqual(44);
        }
        await page.locator(".vn-choices button").first().tap();
        await expect(text).toHaveText("Then let me carry it. I owe the sea a favour.");
        await page.locator('[data-tool="save"]').tap();
        await box.tap();
        await expect(text).toHaveText(/ninth step/);
        await page.locator('[data-tool="load"]').tap();
        await expect(text).toHaveText("Then let me carry it. I owe the sea a favour.");
        // The whole game fits the screen, and quick taps did not zoom the page
        const fit = await page.evaluate(() => {
            const { width, height } = window
                .__must(document.querySelector("#game canvas"), "canvas")
                .getBoundingClientRect();
            return { width, height, zoom: window.visualViewport?.scale };
        });
        expect(fit.height).toBeCloseTo(390, 0);
        expect(fit.width).toBeLessThanOrEqual(844);
        expect(fit.zoom).toBe(1);
    });
});
