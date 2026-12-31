import { expectCameraTarget } from "../cameraTarget";
import { test } from "../fixtures";

test("a material shows what another camera sees on WebGPU", async ({ page }) => {
    await expectCameraTarget(page, "webgpu");
});
