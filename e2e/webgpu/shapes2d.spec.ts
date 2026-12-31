import { test } from "../fixtures";
import { expectShapesMatchCanvas, expectTurnedTiles } from "../shapes2d";

test("nine-slices, repeated sprites and shapes draw like on the 2D canvas, on WebGPU", async ({
    page,
}) => {
    await expectShapesMatchCanvas(page, "webgpu");
});

test("tiles are turned like in Tiled, come from two sheets and are animated on WebGPU", async ({
    page,
}) => {
    await expectTurnedTiles(page, "webgpu");
});
