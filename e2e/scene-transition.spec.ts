import { expectDissolves } from "./dissolveScene";
import { expect, test } from "./fixtures";

// Scene transitions on a real canvas (C-03): the wipe crosses the canvas, and the new scene shows behind it.

test("a wipe covers the old scene and uncovers the new one", async ({ page }) => {
    await page.goto("/e2e/pages/blank.html");
    const seen = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const container = window.__must(document.getElementById("game"), "#game");
        const game = new B.BrioGame({
            width: 100,
            height: 50,
            container,
            pixelRatio: 1,
            pauseWhenHidden: false,
        });
        const scene = (name: string, fill: string) =>
            new B.BrioScene(name).load(() => [
                new B.BrioShape2D(
                    `shp_${name}`,
                    { type: "rectangle", width: 100, height: 50 },
                    { fill },
                ),
            ]);
        game.addScene(scene("red", "#ff0000"));
        game.addScene(scene("green", "#00ff00"));
        game.setScene("red");
        await game.ready();
        const ctx = window.__must(game.canvas.getContext("2d"), "context");
        const colors: string[] = [];
        /** Runs steps of a tenth of a second, the longest that a game takes. */
        const run = (steps: number) => {
            for (let i = 0; i < steps; i++) game.step(0.1);
        };
        const look = () => {
            game.renderFrame();
            colors.push(
                [10, 90]
                    .map((x) => ctx.getImageData(x, 25, 1, 1).data.slice(0, 3).join())
                    .join(" "),
            );
        };
        look();
        const change = game.scenes.transition("green", { type: "wipe", duration: 1 });
        run(5);
        look();
        run(5);
        await change.load.done;
        look();
        // One step to find the scene open
        run(6);
        look();
        run(6);
        look();
        const shown = await change.done;
        game.end();
        return { colors, shown };
    });
    expect(seen).toEqual({
        colors: [
            "255,0,0 255,0,0",
            "0,0,0 255,0,0",
            "0,0,0 0,0,0",
            "0,255,0 0,0,0",
            "0,255,0 0,255,0",
        ],
        shown: true,
    });
});

test("shaders draw the cover of a transition", async ({ page }) => {
    await expectDissolves(page, "webgl2");
});
