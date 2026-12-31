import { expectCameraTarget } from "./cameraTarget";
import { test } from "./fixtures";

test("a material shows what another camera sees", async ({ page }) => {
    await expectCameraTarget(page, "webgl2");
});
