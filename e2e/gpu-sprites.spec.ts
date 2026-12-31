import { test } from "./fixtures";
import { expectCanvasShaders } from "./canvasShaderScene";
import { expectSpritesMatchCanvas, SPRITE_VARIANTS } from "./spriteScene";

// GPU 2D renderer (T-01) on WebGL2: the GPU sprite batcher and the 2D canvas draw the same image
for (const variant of SPRITE_VARIANTS) {
    test(`the GPU 2D renderer draws the same image as the 2D canvas (${variant})`, async ({
        page,
    }) => {
        await expectSpritesMatchCanvas(page, variant, "webgl2");
    });
}

test("custom shaders draw sprites and texts on WebGL2", async ({ page }) => {
    await expectCanvasShaders(page, "webgl2");
});
