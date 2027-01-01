import {
    advanceFrames,
    expect,
    hideTexts,
    openExample,
    skipFrames,
    test,
    textOf,
} from "./fixtures";
import type { Page } from "@playwright/test";

// Whole flows of the demos of raster planes, layer scaling, glTF skeletons and level of detail: load, play by themselves,
// take input, and draw their golden frames.

/** Runs `count` frames of 1/60 s at once and draws the last one: on a CI runner each drawn frame can take 0.3 s. */
function step(page: Page, count: number) {
    return page.evaluate((n) => {
        const game = window.__game();
        const { renderFrame } = game;
        game.renderFrame = () => {};
        for (let i = 1; i < n; i++) game.step(1 / 60);
        game.renderFrame = renderFrame;
        game.step(1 / 60);
    }, count);
}

/** Position of a 2D or 3D object of the game. */
function positionOf(page: Page, name: string) {
    return page.evaluate((id) => {
        const game = window.__game();
        let found = game.gameObjects.get(id) ?? game.gameObjects3D.get(id);
        for (const root of game.gameObjects3D.values()) {
            root.forEachDescendant((part) => {
                if (part.name === id) found = part;
            });
        }
        const object = window.__must(found, id);
        const { x, y } = object.transform.position;
        return { x, y };
    }, name);
}

test.describe("2d-raster-rally", () => {
    const PAGE = "/examples/2d-raster-rally/";

    test("races by itself and matches its golden frames", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await skipFrames(page, 150);
        expect(await textOf(page, "txt_hud")).toMatch(/lap 1 .*autopilot\nperspective plane/);
        expect(await page.evaluate(() => window.__game().renderStats.rasterPlanes)).toBe(3);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("rally-race.png");
        await page.keyboard.press("v");
        await advanceFrames(page, 2);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("rally-map.png");
    });

    test("is driven with the keyboard", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 2);
        await page.keyboard.down("ArrowUp");
        await skipFrames(page, 60);
        await page.keyboard.up("ArrowUp");
        const text = await textOf(page, "txt_hud");
        expect(text).not.toContain("autopilot");
        expect(Number(/(\d+) km\/h/.exec(text)?.[1])).toBeGreaterThan(60);
        await page.keyboard.down("e");
        await skipFrames(page, 60);
        await page.keyboard.up("e");
        expect(Number(/height (\d+)/.exec(await textOf(page, "txt_hud"))?.[1])).toBeGreaterThan(80);
    });

    test("draws on the 2D canvas alone", async ({ page }) => {
        await openExample(page, `${PAGE}?backend=canvas2d`, { frozen: true });
        await skipFrames(page, 30);
        const stats = await page.evaluate(() => {
            const { rasterPlanes, gpuSprites2D } = window.__game().renderStats;
            return { rasterPlanes, gpuSprites2D };
        });
        expect(stats).toEqual({ rasterPlanes: 3, gpuSprites2D: 0 });
    });
});

test.describe("2d-scaling-arena", () => {
    const PAGE = "/examples/2d-scaling-arena/";
    const zoomOf = async (page: Page) =>
        Number(/zoom ([\d.]+)/.exec(await textOf(page, "txt_info"))?.[1]);

    test("zooms with the distance and matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await skipFrames(page, 20);
        const zooms = [await zoomOf(page)];
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("arena.png");
        for (let i = 0; i < 12; i++) {
            await step(page, 40);
            zooms.push(await zoomOf(page));
        }
        expect(Math.max(...zooms) - Math.min(...zooms)).toBeGreaterThan(0.3);
    });

    test("plays rounds to the end by itself", async ({ page }) => {
        // Thousands of steps: the 2D canvas is much faster than WebGL2 emulated on the CPU
        await openExample(page, `${PAGE}?backend=canvas2d`, { frozen: true });
        const messages = new Set<string>();
        for (let i = 0; i < 200 && !messages.has("ROUND 2"); i++) {
            await step(page, 40);
            messages.add(await textOf(page, "txt_message"));
        }
        expect([...messages]).toEqual(expect.arrayContaining(["ROUND 1", "K.O.", "ROUND 2"]));
    });

    test("walks and strikes with the keyboard", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await page.keyboard.down("d");
        await skipFrames(page, 60);
        const before = await positionOf(page, "obj_ember");
        await skipFrames(page, 40);
        expect((await positionOf(page, "obj_ember")).x).toBeGreaterThan(before.x + 40);
        await page.keyboard.up("d");
        await page.keyboard.down("j");
        await advanceFrames(page, 8);
        await page.keyboard.up("j");
        const sprite = await page.evaluate(
            () => window.__game().gameObjects.get("obj_ember")?.sprite,
        );
        expect(sprite).toMatch(/^spr_ember_punch/);
    });
});

test.describe("3d-skeleton-parade", () => {
    // SwiftShader renders these scenes on the CPU: few dancers, few frames
    const PAGE = "/examples/3d-skeleton-parade/?dancers=6";
    test.setTimeout(120_000);

    test("loads the skeleton, walks by itself and matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await skipFrames(page, 50);
        const text = await textOf(page, "txt_hud");
        expect(text).toContain("7 skeletons of 17 bones");
        expect(text).toContain("clip: Walk");
        expect(Number(/footsteps: (\d+)/.exec(text)?.[1])).toBeGreaterThan(0);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("parade.png");
    });

    test("runs and waves with the keyboard, the banner following the hand", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await page.keyboard.down("w");
        await page.keyboard.down("Shift");
        await advanceFrames(page, 6);
        const first = await positionOf(page, "obj_grip");
        await advanceFrames(page, 9);
        const second = await positionOf(page, "obj_grip");
        expect(Math.hypot(second.x - first.x, second.y - first.y)).toBeGreaterThan(0.01);
        expect(await textOf(page, "txt_hud")).toContain("clip: Run");
        await page.keyboard.up("Shift");
        await page.keyboard.up("w");
        await page.keyboard.down("e");
        await skipFrames(page, 15);
        await page.keyboard.up("e");
        expect(await textOf(page, "txt_hud")).toContain("clip: Idle + Wave (arm layer)");
        await page.keyboard.press("Space");
        await advanceFrames(page, 6);
        expect(await textOf(page, "txt_hud")).toContain("clip: Jump");
        expect((await positionOf(page, "obj_hero")).y).toBeGreaterThan(0.1);
        await skipFrames(page, 50);
        expect(await textOf(page, "txt_hud")).toContain("clip: Idle");
    });
});

test.describe("3d-uneven-steps", () => {
    const PAGE = "/examples/3d-uneven-steps/";
    test.setTimeout(120_000);

    test("puts the feet on the blocks, the same way in every run", async ({ page }) => {
        /** Smallest distance from each foot to the ground under it over some frames, and the last pose. */
        const walk = (frames: number) =>
            page.evaluate((frames) => {
                const game = window.__game();
                const { groundAt, hero } = window.__must(window.steps, "steps");
                const animator = window.__must(hero().animator, "animator");
                const { pose, skeleton } = animator;
                const lowest = [Infinity, Infinity];
                const draw = game.renderFrame;
                game.renderFrame = () => {};
                for (let i = 0; i < frames; i++) {
                    game.step(1 / 60);
                    pose.updateWorld();
                    const m = hero().transform.worldMatrix;
                    ["Foot.L", "Foot.R"].forEach((name, foot) => {
                        const o = skeleton.boneIndex(name) * 16 + 12;
                        const [x, y, z] = [0, 1, 2].map(
                            (r) =>
                                m[r] * pose.world[o] +
                                m[4 + r] * pose.world[o + 1] +
                                m[8 + r] * pose.world[o + 2] +
                                m[12 + r],
                        );
                        lowest[foot] = Math.min(lowest[foot], y - groundAt(x, z).height);
                    });
                }
                game.renderFrame = draw;
                return { lowest, pose: Array.from(pose.local) };
            }, frames);

        await openExample(page, PAGE, { frozen: true });
        await step(page, 60);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("steps.png");
        const first = await walk(400);
        // The ankle is 0.08 above the sole
        for (const gap of first.lowest) {
            expect(gap).toBeGreaterThan(0.04);
            expect(gap).toBeLessThan(0.1);
        }

        await openExample(page, PAGE, { frozen: true });
        await step(page, 60);
        expect(await walk(400)).toEqual(first);
        // Without the solver the feet go through the blocks
        await page.keyboard.press("1");
        await step(page, 1);
        expect(Math.min(...(await walk(400)).lowest)).toBeLessThan(0);
    });
});

test.describe("3d-lod-forest", () => {
    const PAGE = "/examples/3d-lod-forest/?trees=800";
    test.setTimeout(120_000);

    test("draws fewer triangles with levels of detail and matches its golden frame", async ({
        page,
    }) => {
        await openExample(page, PAGE, { frozen: true });
        await advanceFrames(page, 10);
        const stats = () =>
            page.evaluate(() => {
                const { triangles3D, lodLevels, objects3DMasked, objects3DTooFar } =
                    window.__game().renderStats;
                return { triangles3D, lodLevels: [...lodLevels], objects3DMasked, objects3DTooFar };
            });
        const on = await stats();
        expect(on.lodLevels[1] + on.lodLevels[2]).toBeGreaterThan(on.lodLevels[0]);
        expect(on.objects3DTooFar).toBeGreaterThan(0);
        // The arrow of the map is hidden from the main camera only
        expect(on.objects3DMasked).toBe(1);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("forest.png");
        await page.keyboard.press("l");
        await advanceFrames(page, 2);
        const off = await stats();
        expect(off.triangles3D).toBeGreaterThan(on.triangles3D * 2);
        expect(off.lodLevels.slice(1).every((n) => n === 0)).toBe(true);
    });
});

test.describe("3d-sector-museum", () => {
    const PAGE = "/examples/3d-sector-museum/";
    test.setTimeout(120_000);

    test("draws the same image with fewer objects when hidden sectors are skipped", async ({
        page,
    }) => {
        await openExample(page, PAGE, { frozen: true });
        // The whole map, so the two images only differ if something in sight was skipped
        await advanceFrames(page, 2);
        await page.keyboard.press("m");
        await advanceFrames(page, 2);
        /** Pixels that change when hidden sectors are drawn as well, and the counters of both frames. */
        const compare = () =>
            page.evaluate(() => {
                const game = window.__game();
                window.__must(game.gameObjects.get("txt_hud"), "hud").transform.visibility = false;
                const canvas = window.__must(document.querySelector("canvas"), "canvas");
                const copy = new OffscreenCanvas(canvas.width, canvas.height);
                const context = window.__must(copy.getContext("2d"), "context");
                const frame = (enabled: boolean) => {
                    game.sectors.enabled = enabled;
                    game.renderFrame();
                    context.drawImage(canvas, 0, 0);
                    const { objects3DDrawn, objects3DHiddenBySector } = game.renderStats;
                    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
                    return { pixels, drawn: objects3DDrawn, hidden: objects3DHiddenBySector };
                };
                const off = frame(false);
                const on = frame(true);
                let changed = 0;
                for (let i = 0; i < on.pixels.length; i += 4) {
                    let most = 0;
                    for (let c = 0; c < 3; c++) {
                        most = Math.max(most, Math.abs(on.pixels[i + c] - off.pixels[i + c]));
                    }
                    if (most > 2) changed++;
                }
                return { changed, hidden: on.hidden, drawn: on.drawn, drawnOff: off.drawn };
            });
        // A room missing from the picture, as when the game forgets that an open door joins two rooms
        await step(page, 47);
        await page.evaluate(() => window.__game().sectors.disconnect("room_0", "room_1"));
        expect((await compare()).changed).toBeGreaterThan(5000);
        // In rooms, at doors opening and closing, and through them
        for (let stop = 0; stop < 9; stop++) {
            await step(page, 47);
            const { changed, hidden, drawn, drawnOff } = await compare();
            expect(hidden).toBeGreaterThan(300);
            expect(drawn).toBeLessThan(drawnOff);
            // Walls seen edge-on leave lines one pixel wide through what is in front of them (multisampling), and
            // hidden rooms take theirs away
            expect(changed, `pixels changed at stop ${stop}`).toBeLessThan(300);
        }
    });

    test("walks through a door that opens, and matches its golden frame", async ({ page }) => {
        await openExample(page, PAGE, { frozen: true });
        await step(page, 88);
        await hideTexts(page);
        await expect(page.locator("#game canvas")).toHaveScreenshot("museum.png");
        const canSee = () =>
            page.evaluate(() => window.__game().sectors.canSee("room_0", "room_1"));
        expect(await canSee()).toBe(true);
        expect(await textOf(page, "txt_hud")).toContain("Coral Hall");
        const hold = async (key: string, frames: number) => {
            await page.keyboard.down(key);
            await step(page, frames);
            await page.keyboard.up(key);
        };
        await hold("w", 60);
        expect(await textOf(page, "txt_hud")).toContain("Amber Hall");
        // Around the knot and away from the door, which closes: the rooms stop seeing each other
        await hold("a", 47);
        await hold("w", 60);
        await hold("d", 47);
        await hold("w", 100);
        expect(await canSee()).toBe(false);
    });
});
