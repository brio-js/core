import type { Page } from "@playwright/test";
import { expect, openExample } from "./fixtures";

const PAGE = "/examples/3d-shader-lab/";

/** Fraction of the pixels of the game that are bright and blue, as the hologram is and the plain ball is not. */
function blueRatio(page: Page): Promise<number> {
    return page.evaluate(() => {
        const canvas = window.__must(
            document.querySelector<HTMLCanvasElement>("#game canvas"),
            "the game canvas",
        );
        const { width, height } = canvas;
        const ctx = window.__must(canvas.getContext("2d"), "the 2D context");
        const { data } = ctx.getImageData(0, 0, width, height);
        let blue = 0;
        for (let i = 0; i < data.length; i += 4) {
            if (data[i + 2] > 150 && data[i + 2] > data[i] + 60) blue++;
        }
        return blue / (width * height);
    });
}

/**
 * Breaks the shader of the lab and repairs it, on the backend that `query` picks.
 *
 * @param page Playwright page
 * @param pageErrors Errors of the page so far (the `pageErrors` fixture); the one this causes is checked and removed
 * @param query Query of the example
 * @param language Language the backend reads
 */
export async function breakAndRepair(
    page: Page,
    pageErrors: string[],
    query: string,
    language: "glsl" | "wgsl",
): Promise<void> {
    await openExample(page, PAGE + query);
    const status = page.locator("#status");
    const source = page.locator("#source");
    await expect(status).toContainText("Compiled for", { timeout: 30_000 });
    await expect(page.locator(`[data-language="${language}"]`)).toHaveAttribute(
        "aria-pressed",
        "true",
    );
    await expect.poll(() => blueRatio(page)).toBeGreaterThan(0.03);

    const good = await source.inputValue();
    const broken = good.replace("wave + rim)", "wave + nope)");
    const line = broken.split("\n").findIndex((text) => text.includes("nope")) + 1;
    await source.fill(broken);
    await expect(status).toContainText("The last one that compiled is still on screen.", {
        timeout: 30_000,
    });
    await expect(page.locator("#errors button").first()).toContainText(`fragment, line ${line}: `);
    await expect(page.locator("#lines .bad")).toHaveText(String(line));
    await expect.poll(() => blueRatio(page)).toBeGreaterThan(0.03);
    expect(pageErrors.join("\n")).toContain("BrioShader 'shd_lab' failed to compile");
    pageErrors.length = 0;

    // A new source is drawn: without the beam the ball turns red
    await source.fill(good.replace(/emissive = [^;]+;/, "emissive.x = 1.0;"));
    await expect(status).toContainText("Compiled for", { timeout: 30_000 });
    await expect(page.locator("#errors button")).toHaveCount(0);
    await expect.poll(() => blueRatio(page)).toBeLessThan(0.01);
}
