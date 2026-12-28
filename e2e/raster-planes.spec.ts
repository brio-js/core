import { test } from "./fixtures";
import { expectPlanesMatchCanvas, PLANE_SCENES } from "./planeScene";

// Raster planes, layer scaling and the tile maps, static layers and texts of the GPU 2D renderer on WebGL2
for (const scene of PLANE_SCENES) {
    test(`WebGL2 draws the same ${scene} as the 2D canvas`, async ({ page }) => {
        await expectPlanesMatchCanvas(page, scene, "webgl2");
    });
}
