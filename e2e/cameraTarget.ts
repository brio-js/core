import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

interface CameraTargetPage {
    measure(backend: string): Promise<string[]>;
}

/**
 * A material shows what a camera with a render target sees, the right way up, in the same frame (P-05).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectCameraTarget(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const colors = await page.evaluate(async (name) => {
        const target = (await import("/e2e/pages/cameraTarget.js" as string)) as CameraTargetPage;
        return target.measure(name);
    }, backend);
    expect(colors).toEqual(["255,0,0", "0,0,255", "0,0,255", "0,255,0"]);
}
