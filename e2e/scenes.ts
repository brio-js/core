import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

/** Module `e2e/pages/scenes.js`. */
interface ScenesPage {
    compare(backend: string): Promise<{
        backend: string | undefined;
        added: number;
        joined: number;
        hidden: number;
        paused: number;
        unloaded: number;
        passes: number;
    }>;
}

/**
 * Two open scenes with `view: "active"` must draw the pixels of one scene that has the content of both: objects that go
 * through each other, shadows, the lights of both and 2D layers (C-02).
 *
 * @param page Page of the test
 * @param backend Backend of the game
 */
export async function expectJoinedScenes(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async (name) => {
        const scenes = (await import("/e2e/pages/scenes.js" as string)) as ScenesPage;
        return scenes.compare(name);
    }, backend);
    expect(result.backend).toBe(backend);
    // The second scene changes a good part of the image
    expect(result.added).toBeGreaterThan(3000);
    expect(result).toMatchObject({ joined: 0, hidden: 0, paused: 0, unloaded: 0, passes: 1 });
}
