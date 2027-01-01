import { advanceFrames, expect, openExample, skipFrames, test } from "./fixtures";
import type { ParityPage } from "./webgpu/page";

// Blades that bend with the wind and away from objects (T-05); `webgpu/parity.spec.ts` compares them with WebGPU
for (const name of ["sway", "sway-3d"]) {
    test(`${name} matches its golden frame`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        await page.evaluate(async (scene) => {
            const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
            await parity.start(parity.scenes[scene], "webgl2");
        }, name);
        await expect(page.locator("canvas")).toHaveScreenshot(`${name}.png`);
    });
}

test("the influences are one buffer write per frame, whatever the number of objects", async ({
    page,
}) => {
    await page.goto("/e2e/pages/blank.html");
    const writes = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const game = await parity.start(parity.scenes.sway, "webgl2");
        const { B } = parity;
        for (let i = 0; i < 200; i++) {
            const blade = new B.BrioObject2D(`more${i}`, "spr_blade");
            blade.transform.position = { x: (i * 13) % 220, y: (i * 29) % 160 };
            blade.transform.size = { x: 8, y: 30 };
            blade.material = "mat_grass";
            blade.meshSprite = { columns: 1, rows: 6 };
            game.addObject(blade);
        }
        const ball = new B.BrioObject2D("ball", "spr_ball");
        game.addObject(ball);
        game.interaction.add(ball, { radius: 30 });
        game.renderFrame();
        let count = 0;
        // The backend answers each call with one write (tests/rendering/Interaction.test.ts)
        const backend = window.__must(game.renderBackend, "backend");
        const upload = window.__must(backend.setInfluences, "setInfluences").bind(backend);
        backend.setInfluences = (block) => {
            count++;
            upload(block);
        };
        const frame = (): number => {
            count = 0;
            game.renderFrame();
            return count;
        };
        const still = frame();
        ball.transform.position = { x: 80, y: 90 };
        const moved = frame();
        game.end();
        return { still, moved };
    });
    expect(writes).toEqual({ still: 0, moved: 1 });
});

test("the 2D canvas draws the blades straight, and says so once", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const parity = (await import("/e2e/pages/parity.js" as string)) as ParityPage;
        const warnings: string[] = [];
        const { warn } = console;
        console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
        const game = await parity.start(parity.scenes.sway, "canvas2d");
        game.renderFrame();
        console.warn = warn;
        const { data } = parity.pixels(game);
        const shown = data.some((value, i) => i % 4 === 3 && value > 0);
        game.end();
        return { shown, warnings: warnings.filter((text) => text.includes("mat_grass")).length };
    });
    expect(result).toEqual({ shown: true, warnings: 1 });
});

test.describe("2d-meadow", () => {
    const PAGE = "/examples/2d-meadow/";

    test("matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await skipFrames(page, 90);
        await expect(page.locator("#game canvas")).toHaveScreenshot("meadow.png");
    });

    test("is walked with the keyboard, and its flowers swing after a touch", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 2);
        const state = () =>
            page.evaluate(() => {
                const meadow = window.__must(window.meadow, "meadow");
                const { x } = meadow.walk;
                const swings = meadow.flowers.map(({ swing }) => Math.abs(swing.value));
                return { x, wind: meadow.wind.value, swing: Math.max(...swings) };
            });
        const before = await state();
        expect(before.swing).toBe(0);
        await page.keyboard.press("3");
        await page.keyboard.down("ArrowLeft");
        await skipFrames(page, 90);
        await page.keyboard.up("ArrowLeft");
        const after = await state();
        expect(after.x).toBeLessThan(before.x - 200);
        expect(after.swing).toBeGreaterThan(0.05);
        expect(after.wind).toBeGreaterThan(25);
    });
});
