import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

type Color = [number, number, number];

interface MaterialMapsPage {
    measure(backend: string): Promise<Record<string, [Color, Color]>>;
}

/**
 * Each map of a material looks like the plain material that it stands for, and textures blend by their alpha (R-03).
 *
 * @param page Page of the test
 * @param backend Backend of the games
 */
export async function expectMaterialMaps(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const pairs = await page.evaluate(async (name) => {
        const maps = (await import("/e2e/pages/materialMaps.js" as string)) as MaterialMapsPage;
        return maps.measure(name);
    }, backend);
    for (const [name, [color, expected]] of Object.entries(pairs)) {
        const difference = Math.max(...color.map((value, i) => Math.abs(value - expected[i])));
        expect(difference, `${name}: ${color} for ${expected}`).toBeLessThanOrEqual(3);
    }
}
