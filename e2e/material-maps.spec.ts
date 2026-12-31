import { test } from "./fixtures";
import { expectMaterialMaps } from "./materialMaps";

test("the maps of a material shade it, and textures blend by their alpha", async ({ page }) => {
    await expectMaterialMaps(page, "webgl2");
});
