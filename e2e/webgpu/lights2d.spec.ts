import { test } from "../fixtures";
import { expectLamps, expectRelief } from "../lights2d";

test("2D lights reach their layers and fade with the distance, on WebGPU", async ({ page }) => {
    await expectLamps(page, "webgpu");
});

test("normal maps show the relief of sprites under 2D lights, on WebGPU", async ({ page }) => {
    await expectRelief(page, "webgpu");
});
