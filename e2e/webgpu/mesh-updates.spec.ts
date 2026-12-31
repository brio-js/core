import { test } from "../fixtures";
import { expectMeshUpdates } from "../meshUpdates";

test("a mesh changed after it was drawn looks like one made that way on WebGPU", async ({
    page,
}) => {
    await expectMeshUpdates(page, "webgpu");
});
