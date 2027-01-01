import { collect, testEffects } from "../effects";
import { expect, test } from "../fixtures";
import type { ParityPage } from "./page";

testEffects("webgpu");

test("an effect without a WGSL variant is left out and reported once", async ({ page }) => {
    const messages = collect(page);
    await page.goto("/e2e/pages/blank.html");
    const same = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const { BrioScreenEffect, BrioShader } = parity.B;
        const game = await parity.start(parity.scenes["effect-none"], "webgpu");
        const plain = parity.pixels(game);
        const shader = new BrioShader("shd_old", {
            domain: "screen",
            glsl: { fragment: "void fragment(inout vec4 color) { color.rgb = vec3(1.0); }" },
        });
        window.__must(game.cameras3D.get("cam"), "camera").effects = [
            new BrioScreenEffect({ shader }),
        ];
        game.renderFrame();
        game.renderFrame();
        return parity.compare(plain, parity.pixels(game)).max;
    });
    expect(same).toBe(0);
    expect(messages.filter((text) => text.includes("'shd_old' has no WGSL variant"))).toHaveLength(
        1,
    );
});
