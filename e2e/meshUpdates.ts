import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

/**
 * A plane whose vertices, normals and colors change after it was drawn looks like one made that way (R-02).
 *
 * @param page Page of the test
 * @param backend Backend of the games
 */
export async function expectMeshUpdates(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async (name) => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const made = parity.pixels(await parity.start(parity.scenes.waves, name));
        const changed = parity.pixels(await parity.start(parity.scenes["waves-late"], name));
        return parity.compare(made, changed);
    }, backend);
    expect(result.colors).toBeGreaterThan(50);
    expect(result.max).toBe(0);
}
