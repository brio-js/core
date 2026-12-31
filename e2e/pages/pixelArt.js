// Bitmap texts and palettes, drawn by the GPU and by the 2D canvas. Used by `e2e/pixelArt.ts`.
import * as B from "/dist/index.js";

const WIDTH = 160;
const HEIGHT = 80;
const NAMES = { "0,0,0": ".", "255,0,0": "R", "0,255,0": "G", "0,0,255": "B", "255,255,0": "Y" };

/** An image of colored pixels, written as rows of the letters of `inks`. */
function image(rows, inks) {
    const canvas = document.createElement("canvas");
    canvas.width = rows[0].length;
    canvas.height = rows.length;
    const ctx = canvas.getContext("2d");
    rows.forEach((row, y) =>
        [...row].forEach((ink, x) => {
            if (!inks[ink]) return;
            ctx.fillStyle = inks[ink];
            ctx.fillRect(x, y, 1, 1);
        }),
    );
    return canvas.toDataURL();
}

const INKS = { w: "#ffffff", r: "#ff0000", g: "#00ff00", b: "#0000ff" };

/** Draws the scene and returns what a function sees of it, on the canvas made of the letters of `NAMES`. */
async function draw(backend, renderer2D) {
    const font = new B.BrioBitmapFont(
        "fnt",
        // "L", "I" and "T", in cells of 4 by 3
        image(["w...w...www.", "w...w....w..", "ww..w....w.."], INKS),
        { characters: "LIT", cellWidth: 4, cellHeight: 3, advances: { I: 2 } },
    );
    const text = new B.BrioBitmapText("text", "LIT\nI", font, { scale: 2 });
    text.tint = "#ffff00";
    text.transform.position = { x: 4, y: 4 };

    const water = new B.BrioPalette(["#ff0000", "#00ff00", "#0000ff"]).cycle(0, 2, 10);
    const still = new B.BrioObject2D("still", "spr_water");
    const moving = new B.BrioObject2D("moving", "spr_water");
    still.transform.position = { x: 40, y: 4 };
    moving.transform.position = { x: 40, y: 10 };
    moving.palette = water;
    const slice = new B.BrioNineSlice("slice", "spr_water", { width: 6, height: 2, insets: 0 });
    slice.transform.position = { x: 40, y: 16 };
    slice.palette = water;

    const container = document.createElement("div");
    document.body.append(container);
    const game = new B.BrioGame({
        width: WIDTH,
        height: HEIGHT,
        container,
        rendering: { backend },
        renderer2D,
        pixelRatio: 1,
        pauseWhenHidden: false,
        backgroundColor: "#000000",
    });
    game.rendering.mode = "pixelated";
    game.preload(() => [font, new B.BrioSprite("spr_water", image(["rgb", "rgb"], INKS))]);
    // A layer that keeps its picture must follow the palette too
    const layer = new B.BrioLayer({ name: "sea", policy: "static" });
    layer.addObject(still);
    layer.addObject(moving);
    game.load(() => [new B.BrioCamera2D("cam"), layer, still, moving, slice, text]);
    game.systems.add(water);
    await game.ready();
    const rows = (x, y, width, height) => {
        const copy = new OffscreenCanvas(WIDTH, HEIGHT);
        const ctx = copy.getContext("2d");
        ctx.fillRect(0, 0, WIDTH, HEIGHT);
        ctx.drawImage(game.canvas, 0, 0, WIDTH, HEIGHT);
        const { data } = ctx.getImageData(x, y, width, height);
        return Array.from({ length: height }, (_, row) =>
            Array.from({ length: width }, (_, column) => {
                const at = (row * width + column) * 4;
                return NAMES[data.slice(at, at + 3).join()] ?? "?";
            }).join(""),
        );
    };
    game.pause();
    const seen = () => [rows(40, 4, 3, 1), rows(40, 10, 3, 1), rows(40, 16, 6, 1)].flat();
    game.renderFrame();
    const result = { text: rows(4, 4, 18, 12), before: seen() };
    game.step(0.1);
    result.after = seen();
    result.backend = game.renderBackend?.backendType;
    result.gpuSprites = game.renderStats.gpuSprites2D;
    game.end();
    container.remove();
    return result;
}

/** What the GPU and the 2D canvas draw. */
export async function measure(backend) {
    return { gpu: await draw(backend, "gpu"), canvas: await draw(backend, "canvas2d") };
}
