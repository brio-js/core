import { test } from "../fixtures";
import { expectJoinedScenes } from "../scenes";

test("two joined scenes draw like one on WebGPU", async ({ page }) => {
    await expectJoinedScenes(page, "webgpu");
});
