import { expect, test } from "../fixtures";
import { countShadowDraws, SHADOW_DRAWS } from "../shadowMaps";

test("a scene at rest draws no shadow after its first frame, and a moving object only its maps", async ({
    page,
}) => {
    expect(await countShadowDraws(page, "webgpu")).toEqual(SHADOW_DRAWS);
});
