import { test } from "./fixtures";
import { expectPixelArt } from "./pixelArt";

test("bitmap texts keep their pixels and palettes move their colors", async ({ page }) => {
    await expectPixelArt(page, "webgl2");
});
