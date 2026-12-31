import { test } from "../fixtures";
import { breakAndRepair } from "../shaderLab";

test("the shader lab survives broken WGSL: it names the line and keeps the last good source on screen", async ({
    page,
    pageErrors,
}) => {
    test.setTimeout(90_000);
    await breakAndRepair(page, pageErrors, "?backend=webgpu", "wgsl");
});
