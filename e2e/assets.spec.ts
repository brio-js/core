import { test } from "./fixtures";
import { expectFlatMemory } from "./assets";

test("20 visits to a level leave nothing in memory", async ({ page }) => {
    await expectFlatMemory(page, "webgl2");
});
