import type { Page } from "@playwright/test";
import { expect } from "./fixtures";

type Color = number[];

/** Module `e2e/pages/lights2d.js`. */
interface Lights2DPage {
    show(backend: string): Promise<void>;
    measure(backend: string): Promise<{
        ambient: Color;
        center: Color;
        half: Color;
        outside: Color;
        hole: Color;
        paint: Color;
        cloud: Color;
        panel: Color;
        backend: string | undefined;
    }>;
    sides(backend: string, policy: string): Promise<{ left: number; right: number }[]>;
    compareAmbient(backend: string): Promise<{ different: number; wall: Color }>;
}

/** Whether every channel of `color` is within two levels of `expected`. */
function expectColor(color: Color, expected: Color): void {
    color.forEach((value, i) => {
        expect(Math.abs(value - expected[i]), `${color} for ${expected}`).toBeLessThanOrEqual(2);
    });
}

/** Lamps reach the layers of their mask with the strength of their distance, in the three blends (T-04). */
export async function expectLamps(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const colors = await page.evaluate(async (name) => {
        const lights = (await import("/e2e/pages/lights2d.js" as string)) as Lights2DPage;
        return lights.measure(name);
    }, backend);
    expect(colors.backend).toBe(backend);
    expectColor(colors.ambient, [51, 51, 51, 255]);
    expectColor(colors.center, [51 + 127, 51, 51, 255]);
    expectColor(colors.half, [51 + 69, 51, 51, 255]);
    expectColor(colors.outside, [51, 51, 51, 255]);
    expectColor(colors.hole, [51 - 25, 51 - 25, 51 - 25, 255]);
    expectColor(colors.paint, [0, 255, 0, 255]);
    expectColor(colors.cloud, [255, 255, 255, 255]);
    expectColor(colors.panel, [255, 255, 255, 255]);
}

/** The sides of a relief that look at the lamp are bright, however the sprite is turned or mirrored (T-04). */
export async function expectRelief(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    for (const policy of ["dynamic", "static"]) {
        const pyramids = await page.evaluate(
            async ([name, layer]) => {
                const lights = (await import("/e2e/pages/lights2d.js" as string)) as Lights2DPage;
                return lights.sides(name, layer);
            },
            [backend, policy] as const,
        );
        expect(pyramids).toHaveLength(3);
        for (const { left, right } of pyramids) {
            expect(left).toBeGreaterThan(right + 20);
        }
    }
}

/** The 2D canvas draws global lights like the GPU: opaque, translucent and static things, and none on other masks. */
export async function expectAmbientOnCanvas(
    page: Page,
    backend: "webgl2" | "webgpu",
): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async (name) => {
        const lights = (await import("/e2e/pages/lights2d.js" as string)) as Lights2DPage;
        return lights.compareAmbient(name);
    }, backend);
    // Only the edge of the disc
    expect(result.different).toBeLessThan(0.005);
    // White at half opacity over the wall (#c0b0a0), both under #6070a0
    expectColor(result.wall, [84, 95, 130, 255]);
}
