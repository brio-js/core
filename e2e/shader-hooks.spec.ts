import { test } from "./fixtures";
import { expectHookTwins } from "./shaderHooks";

test("light() and the textures of a shader match the built-in shading", async ({ page }) => {
    await expectHookTwins(page, "webgl2");
});
