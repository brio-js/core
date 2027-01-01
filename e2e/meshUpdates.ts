import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

/**
 * A plane whose vertices, normals and colors change after it was drawn looks like one made that way, and so do meshes whose
 * texture coordinates and tangents change (R-02).
 *
 * @param page Page of the test
 * @param backend Backend of the games
 */
export async function expectMeshUpdates(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    for (const scene of ["waves", "mesh-layout"]) {
        const result = await page.evaluate(
            async ([name, scene]) => {
                const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
                const made = parity.pixels(await parity.start(parity.scenes[scene], name));
                const late = parity.scenes[`${scene}-late`];
                return parity.compare(made, parity.pixels(await parity.start(late, name)));
            },
            [backend, scene] as const,
        );
        expect(result.colors).toBeGreaterThan(50);
        expect(result.max, scene).toBe(0);
    }
}
