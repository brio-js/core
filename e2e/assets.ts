import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import type { BrioGame } from "../src/index";

interface Memory {
    geometries: number;
    textures: number;
    bytes: number;
}

/** Module `e2e/pages/assets.js`. */
interface AssetsPage {
    start(backend: string): Promise<BrioGame>;
    visit(
        game: BrioGame,
        times: number,
    ): Promise<{ inside: Memory[]; after: Memory[]; assets: number }>;
}

/** Visits before the first heap measure, so code and caches are warm. */
const WARM_UP = 5;
const VISITS = 20;
/**
 * Growth of the JavaScript heap over the measured visits that is not a leak: compiled code, and what the browser records
 * of each request for its developer tools. It falls with every round of visits.
 */
const HEAP_SLACK = 400_000;

/**
 * Loads and unloads a level again and again: what the GPU and the JavaScript heap hold must not grow (acceptance of
 * C-01).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectFlatMemory(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(async (name) => {
        const assets = (await import("/e2e/pages/assets.js" as string)) as AssetsPage;
        window.brioGame = await assets.start(name);
    }, backend);
    const visit = (times: number) =>
        page.evaluate(async (count) => {
            const assets = (await import("/e2e/pages/assets.js" as string)) as AssetsPage;
            return assets.visit(window.__game(), count);
        }, times);
    const cdp = await page.context().newCDPSession(page);
    const heap = async (): Promise<number> => {
        // Finalizers run in a task after the first collection and let go of more
        for (let i = 0; i < 3; i++) {
            await cdp.send("HeapProfiler.collectGarbage");
            await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 20)));
        }
        return (await cdp.send("Runtime.getHeapUsage")).usedSize;
    };

    const first = await visit(WARM_UP);
    const before = await heap();
    const { inside, after, assets } = await visit(VISITS);
    const grown = (await heap()) - before;
    console.log(
        `${backend}: ${JSON.stringify(inside[0])} in the level, ${JSON.stringify(after[0])} after; heap ${grown} B over ${VISITS} visits`,
    );

    expect(first.inside[0].geometries).toBeGreaterThanOrEqual(4);
    // The two models share no image; the sprite in 3D has its own copy of the one in 2D
    expect(first.inside[0].textures).toBeGreaterThanOrEqual(5);
    for (const memory of inside) expect(memory).toEqual(inside[0]);
    for (const memory of after) expect(memory).toEqual({ geometries: 0, textures: 0, bytes: 0 });
    expect(assets).toBe(0);
    expect(grown).toBeLessThan(HEAP_SLACK);
}
