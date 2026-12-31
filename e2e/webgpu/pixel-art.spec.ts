import { test } from "../fixtures";
import { expectPixelArt } from "../pixelArt";

test("bitmap texts keep their pixels and palettes move their colors on WebGPU", async ({
    page,
}) => {
    await expectPixelArt(page, "webgpu");
});
