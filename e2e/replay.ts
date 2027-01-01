import { type Page } from "@playwright/test";
import type { BrioInputRecording } from "../src/index";
import { expect, hideTexts } from "./fixtures";

/** Step of every frame of a recorded run. */
export const STEP = 1 / 60;

/**
 * Page function: feeds frames `from` to `to` of a recording, and draws only the last one. No frame runs while a scene loads:
 * that takes as long as the machine needs, and has to end in the frame it ended in when the run was recorded.
 */
async function feed([recording, from, to]: [BrioInputRecording, number, number]): Promise<void> {
    const game = window.__game();
    if (from === 0) game.input.replay(recording);
    const { renderFrame } = game;
    game.renderFrame = () => {};
    for (let i = from; i < to; i++) {
        if (i === to - 1) game.renderFrame = renderFrame;
        game.step(recording.deltas[i]);
        await window.__loads();
    }
}

/**
 * Replays `recording` on a new page of the same example, which knows nothing of the run that was recorded. At each frame of
 * `sights` the picture is compared with the golden of that name.
 *
 * @param page Page that shows the example
 * @param recording What `game.input.stopRecording()` returned
 * @param sights Frames to compare, in order
 */
export async function replayOnNewPage(
    page: Page,
    recording: BrioInputRecording,
    sights: Readonly<Record<string, number>>,
) {
    await page.reload();
    await page.waitForFunction(() => window.brioGame !== undefined);
    await page.evaluate(() => window.__game().ready());
    // Through JSON, as a saved recording would
    const saved = JSON.parse(JSON.stringify(recording)) as BrioInputRecording;
    const play = (from: number, to: number) =>
        page.evaluate(feed, [saved, from, to] as [BrioInputRecording, number, number]);
    let from = 0;
    for (const [name, frame] of Object.entries(sights)) {
        await play(from, frame);
        from = frame;
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot(`${name}.png`);
    }
    await play(from, saved.deltas.length);
}
