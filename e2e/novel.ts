import type { BrioInputRecording } from "../src/index";

/** Where the story stands, as values that a replay must reach. */
export interface NovelResult {
    dialogue: unknown;
    flags: unknown;
    elapsed: number;
    backlog: string[];
    shown: string;
}

export interface NovelRun {
    recording: BrioInputRecording;
    /** Frames worth a picture: the choice, and the morning. */
    sights: { choice: number; dawn: number };
}

/**
 * Page function: reads the story to its end through the buttons of the page, and records it. It saves in the middle of a line,
 * loads that save later, and leaves the last lines to the auto-advance.
 */
export function readNovel(step: number): NovelRun {
    const game = window.__game();
    const reveal = window.__must(window.brioReveal, "window.brioReveal");
    const story = window.__must(window.brioDialogue?.store, "the store of window.brioDialogue");
    const element = (selector: string) =>
        window.__must(document.querySelector<HTMLElement>(selector), selector);
    const { renderFrame } = game;
    game.renderFrame = () => {};
    let frames = 0;
    const run = (count: number) => {
        for (let i = 0; i < count; i++) {
            if (++frames > 6000)
                throw new Error(`The story stands still at '${reveal.visibleText}'`);
            game.step(step);
        }
    };
    const click = (selector: string) => {
        element(selector).click();
        run(2);
    };
    /** Lets the line show itself, or shows it whole with a click, and goes on. */
    const read = (patient: boolean) => {
        if (patient) while (!reveal.isFinished) run(1);
        else {
            run(12);
            click(".vn-box");
        }
        click(".vn-box");
    };

    game.input.record();
    read(true);
    read(false);
    read(false);
    const choice = frames;
    run(10);
    click(".vn-choices button:nth-child(2)");
    run(15);
    click('[data-tool="save"]');
    read(true);
    run(20);
    // Back to the middle of the line before, which goes on from there
    click('[data-tool="load"]');
    click('[data-tool="auto"]');
    while (story.getSnapshot().node !== "dawn") run(1);
    run(30);
    const dawn = frames;
    while (story.getSnapshot().status !== "ended") run(1);
    run(80);
    game.renderFrame = renderFrame;
    return { recording: game.input.stopRecording(), sights: { choice, dawn } };
}

/** Page function: where the story stands. */
export function novelResult(): NovelResult {
    const reveal = window.__must(window.brioReveal, "window.brioReveal");
    return {
        dialogue: window.__must(window.brioDialogue, "window.brioDialogue").save(),
        flags: window.__must(window.__game().state.get("flags"), "flags").getSnapshot(),
        elapsed: reveal.elapsed,
        backlog: window
            .__must(window.brioBacklog, "window.brioBacklog")
            .map(({ speaker, text }) => `${speaker}: ${text}`),
        shown: window.__must(document.querySelector(".vn-text"), ".vn-text").textContent ?? "",
    };
}
