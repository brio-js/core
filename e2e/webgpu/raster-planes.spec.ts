import { test } from "../fixtures";
import { expectPlanesMatchCanvas, PLANE_SCENES } from "../planeScene";

// Raster planes, layer scaling and the tile maps, static layers and texts of the GPU 2D renderer on WebGPU
for (const scene of PLANE_SCENES) {
    test(`WebGPU draws the same ${scene} as the 2D canvas`, async ({ page }) => {
        await expectPlanesMatchCanvas(page, scene, "webgpu");
    });
}
