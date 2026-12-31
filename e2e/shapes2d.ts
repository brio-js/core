import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/** Module `e2e/pages/shapes2d.js`. */
interface Shapes2DPage {
    compare(
        backend: string,
        mode: "smooth" | "pixelated",
    ): Promise<{
        backend: string | undefined;
        images: number;
        onCanvas: number;
        drawn: number;
        different: number;
    }>;
    tiles(backend: string): Promise<{ before: string; after: string }>;
}

/**
 * Nine-slices, repeated sprites and shapes must look the same drawn by the GPU and by the 2D canvas, save for the
 * smoothing of slanted edges (T-02).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectShapesMatchCanvas(
    page: Page,
    backend: "webgl2" | "webgpu",
): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    // Where a small image is stretched, the smoothing of the 2D canvas reads texels beside the source rectangle
    for (const [mode, share] of [
        ["pixelated", 0.01],
        ["smooth", 0.02],
    ] as const) {
        const result = await page.evaluate(
            async ([name, filtering]) => {
                const shapes = (await import("/e2e/pages/shapes2d.js" as string)) as Shapes2DPage;
                return shapes.compare(name, filtering);
            },
            [backend, mode] as const,
        );
        expect(result.backend).toBe(backend);
        expect(result.images).toBeGreaterThan(80);
        expect(result.onCanvas).toBe(0);
        expect(result.drawn).toBeGreaterThan(40000);
        expect(result.different).toBeLessThan(result.drawn * share);
    }
}

/**
 * Tiles turned in the eight ways, from two sheets and animated: each name is the colors of the four corners of a tile, from
 * the top left (T-02).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectTurnedTiles(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async (name) => {
        const shapes = (await import("/e2e/pages/shapes2d.js" as string)) as Shapes2DPage;
        return shapes.tiles(name);
    }, backend);
    const turned = "RGBY GRYB BYRG YBGR RBGY BRYG GYRB YGBR MCKS";
    expect(result).toEqual({ before: `${turned} MCKS`, after: `${turned} WWWW` });
}
