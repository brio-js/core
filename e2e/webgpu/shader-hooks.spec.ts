import { test } from "../fixtures";
import { expectHookTwins } from "../shaderHooks";

test("light() and the textures of a shader match the built-in shading on WebGPU", async ({
    page,
}) => {
    await expectHookTwins(page, "webgpu");
});
