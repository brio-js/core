import { test } from "../fixtures";
import { expectParticles3D } from "../particles3d";

test("3D particles face every camera and hide behind solid objects on WebGPU", async ({ page }) => {
    await expectParticles3D(page, "webgpu");
});
