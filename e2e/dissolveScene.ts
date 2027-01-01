import { expect, type Page } from "@playwright/test";

/**
 * Draws scene transitions whose cover is made by a shader (C-03) and checks where they cover the canvas, on the backend the
 * browser project offers.
 *
 * @param page Playwright page
 * @param backend Backend the game must run on
 */
export async function expectDissolves(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async () => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const warnings: string[] = [];
        console.warn = (...args: unknown[]) => void warnings.push(args.join(" "));
        console.error = () => undefined;
        // From black at the left to white at the right
        const ramp = document.createElement("canvas");
        ramp.width = 256;
        ramp.height = 1;
        const rampCtx = window.__must(ramp.getContext("2d"), "2D context");
        for (let x = 0; x < 256; x++) {
            rampCtx.fillStyle = `rgb(${x}, ${x}, ${x})`;
            rampCtx.fillRect(x, 0, 1, 1);
        }
        const game = new B.BrioGame({
            width: 160,
            height: 80,
            container: window.__must(document.getElementById("game"), "#game"),
            pixelRatio: 1,
            pauseWhenHidden: false,
        });
        game.preload(() => [new B.BrioSprite("spr_ramp", ramp.toDataURL("image/png"))]);
        const scene = (name: string, fill: string) =>
            new B.BrioScene(name).load(() => [
                new B.BrioShape2D(
                    `shp_${name}`,
                    { type: "rectangle", width: 160, height: 80 },
                    { fill },
                ),
            ]);
        game.addScene(scene("red", "#ff0000"));
        game.addScene(scene("green", "#00ff00"));
        game.setScene("red");
        await game.ready();
        const ctx = window.__must(game.canvas.getContext("2d"), "context");
        /** The middle of every cell of 10 pixels: what covers it, or the scene. */
        const look = (): string[] => {
            const rows: string[] = [];
            for (let y = 5; y < 80; y += 10) {
                let row = "";
                for (let x = 5; x < 160; x += 10) {
                    const [r, g, b] = ctx.getImageData(x, y, 1, 1).data;
                    row += b > 200 ? "#" : r > 200 ? "r" : g > 200 ? "g" : "?";
                }
                rows.push(row);
            }
            return rows;
        };
        type Options = NonNullable<Parameters<typeof game.scenes.transition>[1]>;
        /** Half covered, covered, and half uncovered. */
        const run = async (to: string, options: Options) => {
            const change = game.scenes.transition(to, {
                color: "#0000ff",
                duration: 1,
                softness: 0.001,
                ...options,
            });
            const steps = async (count: number) => {
                for (let i = 0; i < count; i++) {
                    game.step(0.1);
                    await new Promise((resolve) => setTimeout(resolve));
                }
                game.renderFrame();
                return look();
            };
            const half = await steps(5);
            const full = await steps(5);
            await change.load.done;
            while (change.phase !== "revealing") await steps(1);
            const back = await steps(5);
            await steps(6);
            return { half, full, back, last: look() };
        };
        const shader = (name: string, glsl: string, wgsl: string) =>
            new B.BrioMaterial(`mat_${name}`, {
                shader: new B.BrioShader(`shd_${name}`, {
                    domain: "canvas",
                    glsl: { fragment: glsl },
                    wgsl: { fragment: wgsl },
                }),
            });
        const rows = shader(
            "rows",
            `uniform float uCover;
             uniform float uRevealing;
             void fragment(inout vec4 color) {
                 float y = uRevealing > 0.5 ? 1.0 - UV.y : UV.y;
                 color = vec4(0.0, 0.0, 1.0, step(y, uCover));
             }`,
            `struct BrioParameters { uCover: f32, uRevealing: f32 };
             fn fragment(color: ptr<function, vec4f>) {
                 let y = select(UV.y, 1.0 - UV.y, parameters.uRevealing > 0.5);
                 *color = vec4f(0.0, 0.0, 1.0, step(y, parameters.uCover));
             }`,
        );
        const image = await run("green", { type: "dissolve", image: "spr_ramp" });
        const material = await run("red", { type: rows });
        const noise = await run("green", { type: "dissolve" });
        const quiet = [...warnings];
        const missing = await run("red", { type: "dissolve", image: "spr_missing" });
        const kind = game.renderBackend?.backendType;
        game.end();
        return { image, material, noise, quiet, missing, kind };
    });
    expect(result.kind).toBe(backend);
    expect(result.quiet).toEqual([]);
    const grid = (row: string) => new Array<string>(8).fill(row);
    const covered = grid("#".repeat(16));
    expect(result.image).toEqual({
        half: grid("########rrrrrrrr"),
        full: covered,
        // What was covered first is uncovered first
        back: grid("gggggggg########"),
        last: grid("g".repeat(16)),
    });
    const red = "r".repeat(16);
    const green = "g".repeat(16);
    const blue = "#".repeat(16);
    expect(result.material).toEqual({
        half: [blue, blue, blue, blue, green, green, green, green],
        full: covered,
        back: [red, red, red, red, blue, blue, blue, blue],
        last: grid(red),
    });
    // The patches are the same on both backends
    expect(result.noise.half).toEqual([
        "##rrrrrrr##r#r#r",
        "##r#rr#r#rrr##rr",
        "r#r#r####rr#rrrr",
        "r###r##rrrr##r##",
        "###r##rrrr##rrr#",
        "#r##rrr##r#####r",
        "#r##rr##rrr#####",
        "#####r#rrr##rrr#",
    ]);
    expect(result.noise.full).toEqual(covered);
    // Without the image it fades: half of both colors
    expect(result.missing.half).toEqual(grid("?".repeat(16)));
    expect(result.missing.full).toEqual(covered);
}
