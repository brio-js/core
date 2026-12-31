import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

interface Seen {
    text: string[];
    before: string[];
    after: string[];
    backend: string | undefined;
    gpuSprites: number;
}

/** Module `e2e/pages/pixelArt.js`. */
interface PixelArtPage {
    measure(backend: string): Promise<{ gpu: Seen; canvas: Seen }>;
}

/**
 * Bitmap texts keep every pixel of their font, and the colors of a palette move, drawn by the GPU and by the 2D canvas
 * (T-02).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectPixelArt(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const { gpu, canvas } = await page.evaluate(async (name) => {
        const pixelArt = (await import("/e2e/pages/pixelArt.js" as string)) as PixelArtPage;
        return pixelArt.measure(name);
    }, backend);
    const twice = (rows: string[]): string[] =>
        rows.flatMap((row) => {
            const wide = [...row].map((ink) => ink + ink).join("");
            return [wide, wide];
        });
    const drawing = {
        text: twice(["Y...Y.YYY", "Y...Y..Y.", "YY..Y..Y.", "Y........", "Y........", "Y........"]),
        before: ["RGB", "RGB", "RRGGBB"],
        after: ["RGB", "BRG", "BBRRGG"],
    };
    // Four characters, two sprites and a nine-slice of one part
    expect(gpu).toEqual({ ...drawing, backend, gpuSprites: 7 });
    expect(canvas).toEqual({ ...drawing, backend: canvas.backend, gpuSprites: 0 });
}
