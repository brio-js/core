import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

interface Seen {
    backend: string | undefined;
    views: string[];
    height: string[];
    draws: number;
    turned: string;
    second: string;
    light: string;
    moved: string;
    count: number;
}

/** Module `e2e/pages/particles3d.js`. */
interface Particles3DPage {
    measure(backend: string): Promise<Seen>;
}

/**
 * One set of particles faces every camera of a frame, with their size, turn, tint and image, behind what is in front of
 * them (T-03).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectParticles3D(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const seen = await page.evaluate(async (name) => {
        const particles = (await import("/e2e/pages/particles3d.js" as string)) as Particles3DPage;
        return particles.measure(name);
    }, backend);
    const whole = ".WWWRRRR.";
    expect(seen).toEqual({
        backend,
        views: [whole, whole, whole, whole],
        height: [".........", whole, whole, "........."],
        draws: 4,
        turned: ".RRRWWWW.",
        // Only the second cell shows whole through a green tint: red is black there
        second: ".GGGGGGG.",
        // Added to the green of the wall, red is yellow
        light: "GWWWYYYBB",
        moved: "GGGGGWWWR",
        count: 1,
    });
}
