import type { Page } from "@playwright/test";
import { expect } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

/** Scenes whose shader does by itself what the built-in one does in the other scene. */
const TWINS = [
    ["light-hook", "light-plain"],
    ["light-hook-vertex", "light-plain"],
    ["texture-hook", "texture"],
] as const;

/**
 * A `light()` with the built-in formula gets the same lights, shadows and ambient light as the built-in shading, and a
 * texture that the hooks declare is read like the one of the material (R-04).
 *
 * @param page Page of the test
 * @param backend Backend of the games
 */
export async function expectHookTwins(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    for (const scenes of TWINS) {
        const result = await page.evaluate(
            async ([backend, [own, builtIn]]) => {
                const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
                const a = parity.pixels(await parity.start(parity.scenes[own], backend));
                const b = parity.pixels(await parity.start(parity.scenes[builtIn], backend));
                return parity.compare(a, b);
            },
            [backend, scenes] as const,
        );
        expect(result.colors, scenes[0]).toBeGreaterThan(50);
        expect(result.max, scenes[0]).toBeLessThanOrEqual(2);
    }
}
