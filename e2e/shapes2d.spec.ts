import { test } from "./fixtures";
import { expectShapesMatchCanvas, expectTurnedTiles } from "./shapes2d";

test("nine-slices, repeated sprites and shapes draw like on the 2D canvas", async ({ page }) => {
    await expectShapesMatchCanvas(page, "webgl2");
});

test("tiles are turned like in Tiled, come from two sheets and are animated", async ({ page }) => {
    await expectTurnedTiles(page, "webgl2");
});
