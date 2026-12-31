import { test } from "./fixtures";
import { expectJoinedScenes } from "./scenes";

test("two joined scenes draw like one", async ({ page }) => {
    await expectJoinedScenes(page, "webgl2");
});
