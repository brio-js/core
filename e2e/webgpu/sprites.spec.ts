import { test } from "../fixtures";
import { expectCanvasShaders } from "../canvasShaderScene";
import { expectDissolves } from "../dissolveScene";
import { expectSpritesMatchCanvas, SPRITE_VARIANTS } from "../spriteScene";

// GPU 2D renderer (T-01) on WebGPU: the GPU sprite batcher and the 2D canvas draw the same image
for (const variant of SPRITE_VARIANTS) {
    test(`the WebGPU 2D renderer draws the same image as the 2D canvas (${variant})`, async ({
        page,
    }) => {
        await expectSpritesMatchCanvas(page, variant, "webgpu");
    });
}

test("custom shaders draw sprites and texts on WebGPU", async ({ page }) => {
    await expectCanvasShaders(page, "webgpu");
});

test("shaders draw the cover of a scene transition on WebGPU", async ({ page }) => {
    await expectDissolves(page, "webgpu");
});
