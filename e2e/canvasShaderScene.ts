import { expect, type Page } from "@playwright/test";

/** Color of the middle of a cell of the scene, `[r, g, b, a]`. */
type Pixel = number[];

/** Cells of the scene, 20 pixels wide, each with one object of 16x16 pixels at its top-left corner. */
const CELLS = [
    "tinted",
    "faded",
    "uv",
    "screen",
    "moved",
    "movedTo",
    "shifted",
    "broken",
    "static",
    "second",
    "surface",
    "plain",
] as const;

/**
 * Draws sprites and a text with `"canvas"` shaders (T-01) and checks what every built-in and parameter gives, on the
 * backend the browser project offers. Every shader has a GLSL and a WGSL variant that must draw the same.
 *
 * @param page Playwright page
 * @param backend Backend the game must run on
 */
export async function expectCanvasShaders(page: Page, backend: "webgl2" | "webgpu"): Promise<void> {
    await page.goto("/e2e/pages/blank.html");
    const result = await page.evaluate(async (cells) => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        // Two cells of 8x8 pixels: solid red, then solid green, which filtering must never bring in
        const art = document.createElement("canvas");
        art.width = 16;
        art.height = 8;
        const actx = window.__must(art.getContext("2d"), "2D context");
        actx.fillStyle = "#ff0000";
        actx.fillRect(0, 0, 8, 8);
        actx.fillStyle = "#00ff00";
        actx.fillRect(8, 0, 8, 8);
        const url = art.toDataURL("image/png");
        // A soft, half-transparent disc, to compare a shader that changes nothing with the plain sprite
        const disc = document.createElement("canvas");
        disc.width = disc.height = 64;
        const dctx = window.__must(disc.getContext("2d"), "2D context");
        const gradient = dctx.createRadialGradient(32, 32, 4, 32, 32, 32);
        gradient.addColorStop(0, "rgba(255, 180, 40, 0.9)");
        gradient.addColorStop(1, "rgba(40, 80, 255, 0)");
        dctx.fillStyle = gradient;
        dctx.fillRect(0, 0, 64, 64);

        const reports: string[] = [];
        const error = console.error;
        const warn = console.warn;
        console.error = (...args: unknown[]) => void reports.push(args.join(" "));
        console.warn = (...args: unknown[]) => void reports.push(args.join(" "));

        const shader = (
            name: string,
            glsl: { fragment?: string; vertex?: string },
            wgsl: { fragment?: string; vertex?: string },
            domain: "canvas" | "surface" = "canvas",
        ) => new B.BrioShader(name, { domain, glsl, wgsl });

        const build = async (shaded: boolean) => {
            const container = document.createElement("div");
            document.body.append(container);
            const game = new B.BrioGame({
                width: 320,
                height: 100,
                container,
                pixelRatio: 1,
                pauseWhenHidden: false,
            });
            game.preload(() => {
                const cell = new B.BrioSprite("spr_cell", url);
                cell.sourceRect = { x: 0, y: 0, width: 8, height: 8 };
                return [
                    cell,
                    new B.BrioSprite("spr_disc", disc.toDataURL("image/png")),
                    shader(
                        "shd_tint",
                        {
                            fragment: `uniform vec3 uTint;
                            uniform float uAmount;
                            void fragment(inout vec4 color) { color.rgb = mix(color.rgb, uTint, uAmount); }`,
                        },
                        {
                            fragment: `struct BrioParameters { uTint: vec3f, uAmount: f32 };
                            fn fragment(color: ptr<function, vec4f>) {
                                *color = vec4f(mix((*color).rgb, parameters.uTint, parameters.uAmount), (*color).a);
                            }`,
                        },
                    ),
                    shader(
                        "shd_uv",
                        {
                            fragment: `void fragment(inout vec4 color) {
                                color = vec4(UV, SPRITE_SIZE.x / 16.0, 1.0);
                            }`,
                        },
                        {
                            fragment: `fn fragment(color: ptr<function, vec4f>) {
                                *color = vec4f(UV, SPRITE_SIZE.x / 16.0, 1.0);
                            }`,
                        },
                    ),
                    shader(
                        "shd_screen",
                        {
                            fragment: `void fragment(inout vec4 color) {
                                color = vec4(SCREEN_UV, RESOLUTION.y / 200.0, step(0.0, TIME));
                            }`,
                        },
                        {
                            fragment: `fn fragment(color: ptr<function, vec4f>) {
                                *color = vec4f(SCREEN_UV, RESOLUTION.y / 200.0, step(0.0, TIME));
                            }`,
                        },
                    ),
                    shader(
                        "shd_move",
                        {
                            vertex: `uniform vec2 uMove;
                            void vertex(inout vec2 position) { position += uMove; }`,
                        },
                        {
                            vertex: `struct BrioParameters { uMove: vec2f };
                            fn vertex(position: ptr<function, vec2f>) { *position += parameters.uMove; }`,
                        },
                    ),
                    shader(
                        "shd_shift",
                        {
                            fragment: `void fragment(inout vec4 color) {
                                if (UV.y > 0.25) color = sampleSprite(UV + vec2(0.5, 0.0));
                            }`,
                        },
                        {
                            fragment: `fn fragment(color: ptr<function, vec4f>) {
                                if (UV.y > 0.25) { *color = sampleSprite(UV + vec2f(0.5, 0.0)); }
                            }`,
                        },
                    ),
                    shader(
                        "shd_broken",
                        { fragment: "\nvoid fragment(inout vec4 color) { color = missing; }" },
                        {
                            fragment:
                                "\nfn fragment(color: ptr<function, vec4f>) { *color = missing; }",
                        },
                    ),
                    shader(
                        "shd_surface",
                        { fragment: "void surface(inout BrioSurface s) { s.opacity = 0.0; }" },
                        {
                            fragment:
                                "fn surface(s: ptr<function, BrioSurface>) { (*s).opacity = 0.0; }",
                        },
                        "surface",
                    ),
                    shader(
                        "shd_same",
                        { fragment: "void fragment(inout vec4 color) {}" },
                        { fragment: "fn fragment(color: ptr<function, vec4f>) {}" },
                    ),
                    new B.BrioMaterial("mat_tint", {
                        shader: "shd_tint",
                        parameters: { uTint: "#336699", uAmount: 1 },
                    }),
                    new B.BrioMaterial("mat_half", {
                        shader: "shd_tint",
                        parameters: { uTint: [0, 0, 1], uAmount: 0.5 },
                    }),
                    new B.BrioMaterial("mat_move", {
                        shader: "shd_move",
                        parameters: { uMove: [1.25, 0] },
                    }),
                    ...["uv", "screen", "shift", "broken", "surface", "same"].map(
                        (name) => new B.BrioMaterial(`mat_${name}`, { shader: `shd_${name}` }),
                    ),
                ];
            });
            await game.ready();
            game.addLayer(new B.BrioLayer({ name: "still", order: 5, policy: "static" }));
            const add = (cell: number, sprite: string, material: string, layer?: string) => {
                const object = new B.BrioObject2D(`obj_${cell}`, sprite, cell);
                object.transform.position = { x: cell * 20, y: 0 };
                object.transform.size = { x: 16, y: 16 };
                object.material = shaded ? material : "";
                game.addObject(object, layer);
                return object;
            };
            add(0, "spr_cell", "mat_tint");
            add(1, "spr_cell", "mat_tint").transform.opacity = 0.5;
            add(2, "spr_cell", "mat_uv");
            add(3, "spr_cell", "mat_screen");
            add(4, "spr_cell", "mat_move");
            add(6, "spr_cell", "mat_shift");
            add(7, "spr_cell", "mat_broken");
            add(8, "spr_cell", "mat_half", "still");
            add(9, "spr_cell", "mat_half");
            add(10, "spr_cell", "mat_surface");
            add(11, "spr_cell", "");
            // Below: the soft disc shrunk and turned, and a text, with a shader that changes nothing
            const soft = add(12, "spr_disc", "mat_same");
            soft.transform.position = { x: 10, y: 40 };
            soft.transform.size = { x: 40, y: 40 };
            soft.transform.rotation = 0.4;
            const label = new B.BrioText("txt", "Shaded", { depth: 20 });
            label.transform.position = { x: 100, y: 50 };
            label.material = shaded ? "mat_same" : "";
            game.addObject(label);
            return { game, container };
        };

        const read = async (shaded: boolean) => {
            const { game, container } = await build(shaded);
            await new Promise((resolve) => setTimeout(resolve, 50));
            // The WebGPU compiler answers after the first draw of a shader
            for (let i = 0; i < 3; i++) {
                game.renderFrame();
                await new Promise((resolve) => setTimeout(resolve, 100));
            }
            const ctx = window.__must(game.canvas.getContext("2d"), "2D context");
            // renderFrame() draws over the last frame
            ctx.clearRect(0, 0, 320, 100);
            game.renderFrame();
            const data = ctx.getImageData(0, 0, 320, 100).data;
            const at = (x: number, y: number) =>
                Array.from(data.slice((y * 320 + x) * 4).slice(0, 4));
            const pixels = Object.fromEntries(cells.map((name, i) => [name, at(i * 20 + 8, 8)]));
            const out = {
                pixels,
                uvCorners: [at(41, 1), at(54, 1), at(41, 14)],
                shiftedRight: at(6 * 20 + 13, 10),
                shiftedTop: at(6 * 20 + 13, 1),
                lower: Array.from(data.slice(320 * 30 * 4)),
                backend: game.renderBackend?.backendType,
                gpuSprites: game.renderStats.gpuSprites2D,
                drawn: game.renderStats.objectsDrawn,
            };
            game.end();
            container.remove();
            return out;
        };
        const shaded = await read(true);
        const plain = await read(false);
        console.error = error;
        console.warn = warn;
        let lowerDiff = 0;
        let painted = 0;
        for (let i = 0; i < plain.lower.length; i++) {
            // Compared as they blend: the color of an almost transparent pixel has hardly any precision
            const alpha = i | 3;
            const weigh = ({ lower }: typeof plain) =>
                i === alpha ? lower[i] : (lower[i] * lower[alpha]) / 255;
            lowerDiff = Math.max(lowerDiff, Math.abs(weigh(plain) - weigh(shaded)));
            if (i % 4 === 3 && plain.lower[i] > 0) painted++;
        }
        return { ...shaded, lower: undefined, lowerDiff, painted, reports };
    }, CELLS);

    expect(result.backend).toBe(backend);
    expect(result.gpuSprites).toBe(result.drawn);
    const near = (pixel: Pixel, expected: Pixel, tolerance = 3) => {
        const off = pixel.map((value, i) => Math.abs(value - expected[i]));
        expect(Math.max(...off), `${pixel.join()} is not ${expected.join()}`).toBeLessThanOrEqual(
            tolerance,
        );
    };
    const { pixels } = result;
    // CSS colors reach a canvas shader as they are written
    near(pixels.tinted, [0x33, 0x66, 0x99, 255]);
    near(pixels.faded, [0x33, 0x66, 0x99, 128]);
    near(pixels.uv, [136, 136, 128, 255]);
    const [topLeft, topRight, bottomLeft] = result.uvCorners;
    near(topLeft, [24, 24, 128, 255], 4);
    near(topRight, [231, 24, 128, 255], 4);
    near(bottomLeft, [24, 231, 128, 255], 4);
    near(pixels.screen, [54, 22, 128, 255]);
    // The vertex hook moved the sprite from its own cell to the next
    near(pixels.moved, [0, 0, 0, 0]);
    near(pixels.movedTo, [255, 0, 0, 255]);
    // Outside its box a sprite is transparent, even where the sheet goes on
    near(result.shiftedRight, [0, 0, 0, 0]);
    near(result.shiftedTop, [255, 0, 0, 255]);
    near(pixels.broken, [255, 0, 0, 255]);
    near(pixels.static, [128, 0, 128, 255]);
    near(pixels.second, [128, 0, 128, 255]);
    near(pixels.surface, [255, 0, 0, 255]);
    near(pixels.plain, [255, 0, 0, 255]);
    // A shader that changes nothing draws what the plain sprite does
    expect(result.painted).toBeGreaterThan(1000);
    expect(result.lowerDiff).toBeLessThanOrEqual(2);
    const broken = result.reports.filter((line) => line.includes("'shd_broken' failed"));
    expect(broken).toHaveLength(1);
    expect(broken[0]).toMatch(backend === "webgpu" ? /hook, line 2/ : /1:2/);
    expect(result.reports.filter((line) => line.includes("'shd_surface'"))).toHaveLength(1);
    expect(result.reports).toHaveLength(2);
}
