import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { expect, hideTexts, openExample, skipFrames, test } from "../fixtures";
import type { ParityPage } from "./page";

// Golden frames of the examples on WebGPU, which `renderBackend: "auto"` picks in this project. Each frame is compared
// with its own golden and with the WebGL2 golden of the same step, so neither backend can drift from the other.

interface Example {
    name: string;
    path: string;
    frames: number;
    /** Calls `game.step()` for the frames, drawing only the last one, instead of running the page clock, like the test of the WebGL2 golden. */
    stepped?: boolean;
    /** Waits for the scenes that the first frames ask for, before the frames. */
    loads?: boolean;
    /** Hides texts, whose fonts depend on the host. */
    hide: boolean;
    /** WebGL2 golden of the same step. */
    webgl2: string;
    /** Fraction of pixels that may differ from it (defaults to `0.02`). */
    limit?: number;
}

const EXAMPLES: readonly Example[] = [
    {
        name: "orbit-gallery",
        path: "/examples/3d-orbit-gallery/",
        frames: 60,
        hide: false,
        webgl2: "../orbit-gallery.spec.ts-snapshots/scene-webgl2-chromium-linux.png",
    },
    {
        name: "lantern-courtyard",
        path: "/examples/3d-lantern-courtyard/",
        frames: 20,
        hide: true,
        webgl2: "../lantern-courtyard.spec.ts-snapshots/courtyard-chromium-linux.png",
    },
    {
        name: "shader-lab",
        path: "/examples/3d-shader-lab/",
        frames: 30,
        hide: false,
        webgl2: "../shader-lab.spec.ts-snapshots/lab-chromium-linux.png",
    },
    {
        name: "tile-platformer",
        path: "/examples/2d-tile-platformer/",
        frames: 30,
        hide: true,
        webgl2: "../tile-platformer.spec.ts-snapshots/level-chromium-linux.png",
    },
    {
        name: "raster-rally",
        path: "/examples/2d-raster-rally/",
        frames: 150,
        hide: true,
        webgl2: "../feature-demos.spec.ts-snapshots/rally-race-chromium-linux.png",
        // The browser flags of the two projects change how the 2D canvas antialiases the curves of the track picture. In
        // one browser the backends differ by 0.02% here
        limit: 0.03,
    },
    {
        name: "scaling-arena",
        path: "/examples/2d-scaling-arena/",
        frames: 20,
        hide: true,
        webgl2: "../feature-demos.spec.ts-snapshots/arena-chromium-linux.png",
    },
    {
        name: "skeleton-parade",
        path: "/examples/3d-skeleton-parade/?dancers=6",
        frames: 50,
        hide: true,
        webgl2: "../feature-demos.spec.ts-snapshots/parade-chromium-linux.png",
    },
    {
        name: "uneven-steps",
        path: "/examples/3d-uneven-steps/",
        frames: 60,
        stepped: true,
        hide: true,
        webgl2: "../feature-demos.spec.ts-snapshots/steps-chromium-linux.png",
    },
    {
        name: "lod-forest",
        path: "/examples/3d-lod-forest/?trees=800",
        frames: 10,
        hide: true,
        webgl2: "../feature-demos.spec.ts-snapshots/forest-chromium-linux.png",
    },
    {
        name: "sector-museum",
        path: "/examples/3d-sector-museum/",
        frames: 88,
        stepped: true,
        hide: true,
        webgl2: "../feature-demos.spec.ts-snapshots/museum-chromium-linux.png",
    },
    {
        name: "retro-room",
        path: "/examples/3d-retro-room/",
        frames: 30,
        hide: false,
        webgl2: "../retro.spec.ts-snapshots/room-chromium-linux.png",
    },
    {
        name: "platformer",
        path: "/examples/3d-platformer/",
        frames: 30,
        hide: true,
        webgl2: "../platformer.spec.ts-snapshots/start-chromium-linux.png",
    },
    {
        name: "market",
        path: "/examples/3d-dense-level/",
        frames: 30,
        loads: true,
        hide: true,
        webgl2: "../market.spec.ts-snapshots/market-chromium-linux.png",
    },
    {
        name: "action",
        path: "/examples/2d-action/",
        frames: 90,
        hide: true,
        webgl2: "../action.spec.ts-snapshots/marsh-chromium-linux.png",
    },
    {
        name: "meadow",
        path: "/examples/2d-meadow/",
        frames: 90,
        hide: false,
        webgl2: "../sway.spec.ts-snapshots/meadow-chromium-linux.png",
    },
];

/** Fraction of pixels of the shown game canvas that differ by more than 8 levels from an image file. */
async function differenceFrom(page: Page, file: string): Promise<number> {
    const golden = readFileSync(fileURLToPath(new URL(file, import.meta.url)));
    const shown = await page.locator("#game canvas").screenshot({ scale: "css" });
    return page.evaluate(
        async ([golden, shown]) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            const result = parity.compare(
                await parity.decode(`data:image/png;base64,${golden}`),
                await parity.decode(`data:image/png;base64,${shown}`),
            );
            return result.off8 / result.pixels;
        },
        [golden.toString("base64"), shown.toString("base64")],
    );
}

for (const example of EXAMPLES) {
    test(`${example.name} matches its golden frame and the WebGL2 one`, async ({ page }) => {
        test.setTimeout(150_000);
        await openExample(page, example.path, { frozen: true });
        expect(await page.evaluate(() => window.__game().renderBackend?.backendType)).toBe(
            "webgpu",
        );
        if (example.loads) {
            await skipFrames(page, 2);
            await page.evaluate(() => window.__loads());
        }
        if (example.stepped) {
            await page.evaluate((count) => {
                const game = window.__game();
                const { renderFrame } = game;
                game.renderFrame = () => {};
                for (let i = 1; i < count; i++) game.step(1 / 60);
                game.renderFrame = renderFrame;
                game.step(1 / 60);
            }, example.frames);
        } else await skipFrames(page, example.frames);
        if (example.hide) await hideTexts(page);
        // The screenshot waits for the frames still queued on the GPU, which takes seconds on a CI runner: reading a pixel
        // waits for them here
        await page.evaluate(() => {
            const canvas = window.__must(document.querySelector("#game canvas"), "canvas");
            const context = (canvas as HTMLCanvasElement).getContext("2d");
            window.__must(context, "context").getImageData(0, 0, 1, 1);
        });
        await expect(page.locator("#game canvas")).toHaveScreenshot(`${example.name}.png`, {
            timeout: 30_000,
        });
        const difference = await differenceFrom(page, example.webgl2);
        console.log(
            `${example.name}: ${(100 * difference).toFixed(2)}% of the WebGL2 golden differs`,
        );
        expect(difference).toBeLessThan(example.limit ?? 0.02);
    });
}
