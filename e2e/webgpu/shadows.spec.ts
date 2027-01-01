import { expect, test } from "../fixtures";
import { countShadowDraws, countShapedDraws, SHADOW_DRAWS, SHAPED_DRAWS } from "../shadowMaps";

test("a scene at rest draws no shadow after its first frame, and a moving object only its maps", async ({
    page,
}) => {
    expect(await countShadowDraws(page, "webgpu")).toEqual(SHADOW_DRAWS);
});

test("the map of a caster is drawn again when its shape may have changed", async ({
    page,
    pageErrors,
}) => {
    expect(await countShapedDraws(page, "webgpu")).toEqual(SHAPED_DRAWS);
    expect(pageErrors).toHaveLength(1);
    expect(pageErrors[0]).toContain("BrioShader 'broken' failed to compile");
    pageErrors.length = 0;
});
