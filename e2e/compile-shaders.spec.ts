import { test } from "./fixtures";
import { expectCompiledAhead } from "./compileShaders";

test("compileShaders() leaves nothing to compile for what comes into view later", async ({
    page,
}) => {
    await expectCompiledAhead(page, "webgl2");
});
