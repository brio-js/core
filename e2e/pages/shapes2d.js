// Nine-slices, repeated sprites and shapes, drawn by one backend. Used by `e2e/shapes2d.ts`.
import * as B from "/dist/index.js";

const WIDTH = 480;
const HEIGHT = 320;

/** A frame of 24 px with a border of 8, whose corners, edges and center are easy to tell apart. */
function frame() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 24;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#264653";
    ctx.fillRect(0, 0, 24, 24);
    ctx.fillStyle = "#e9c46a";
    for (const [x, y] of [
        [0, 0],
        [16, 0],
        [0, 16],
        [16, 16],
    ]) {
        ctx.fillRect(x, y, 8, 8);
    }
    ctx.fillStyle = "#2a9d8f";
    ctx.fillRect(8, 8, 8, 8);
    ctx.fillStyle = "#f4a261";
    ctx.fillRect(8, 0, 4, 4);
    ctx.fillRect(0, 8, 4, 4);
    ctx.fillRect(8, 8, 4, 4);
    return canvas.toDataURL();
}

function at(object, x, y, change) {
    object.transform.position = { x, y };
    change?.(object);
    return object;
}

function content() {
    const { BrioNineSlice, BrioRepeatedSprite, BrioShape2D } = B;
    return [
        at(new BrioNineSlice("panel", "spr", { width: 120, height: 64, insets: 8 }), 10, 10),
        at(
            new BrioNineSlice("tiles", "spr", {
                width: 116,
                height: 60,
                insets: 8,
                fill: "repeat",
            }),
            140,
            10,
        ),
        at(
            new BrioNineSlice("ring", "spr", {
                width: 96,
                height: 64,
                insets: 8,
                borderScale: 2,
                center: false,
            }),
            270,
            10,
            (o) => (o.tint = "#ff8080"),
        ),
        at(
            new BrioNineSlice("turned", "spr", { width: 60, height: 40, insets: 8 }),
            400,
            20,
            (o) => (o.transform.rotation = 0.3),
        ),
        at(new BrioRepeatedSprite("wall", "spr", { width: 130, height: 70 }), 10, 90, (o) =>
            o.scroll(-10, 5),
        ),
        at(
            new BrioRepeatedSprite("wall_2", "spr", { width: 100, height: 70, tileScale: 0.5 }),
            150,
            90,
            (o) => (o.transform.flip = { x: true, y: false }),
        ),
        at(
            BrioShape2D.rectangle("bar", 100, 30, {
                fill: "#e63946",
                stroke: "#ffffff",
                strokeWidth: 4,
            }),
            270,
            100,
        ),
        at(
            BrioShape2D.rectangle("round", 80, 40, {
                fill: "rgba(42, 157, 143, 0.5)",
                stroke: "#e9c46a",
                strokeWidth: 2,
                radius: 12,
            }),
            385,
            100,
        ),
        at(BrioShape2D.circle("disc", 40, { fill: "#457b9d", stroke: "#f1faee" }), 20, 190),
        at(
            BrioShape2D.line(
                "beam",
                { x: 0, y: 0 },
                { x: 100, y: 60 },
                { stroke: "#ffb703", strokeWidth: 6 },
            ),
            130,
            200,
        ),
        at(
            BrioShape2D.polygon(
                "star",
                Array.from({ length: 10 }, (_, i) => {
                    const r = i % 2 ? 18 : 42;
                    const a = (i / 10) * Math.PI * 2 - Math.PI / 2;
                    return { x: 42 + r * Math.cos(a), y: 42 + r * Math.sin(a) };
                }),
                { fill: "#fb8500", stroke: "#023047", strokeWidth: 3 },
            ),
            260,
            180,
        ),
        at(
            new BrioShape2D(
                "path",
                {
                    type: "polygon",
                    closed: false,
                    points: [
                        { x: 0, y: 60 },
                        { x: 30, y: 0 },
                        { x: 60, y: 60 },
                        { x: 90, y: 0 },
                    ],
                },
                { stroke: "#8ecae6", strokeWidth: 5 },
            ),
            370,
            190,
        ),
    ];
}

async function start(backend, mode, renderer2D) {
    const game = new B.BrioGame({
        width: WIDTH,
        height: HEIGHT,
        container: document.body,
        rendering: { backend },
        renderer2D,
        pauseWhenHidden: false,
    });
    game.rendering.mode = mode;
    game.preload(() => [new B.BrioSprite("spr", frame())]);
    game.load(() => [new B.BrioCamera2D("cam"), ...content()]);
    await game.ready();
    game.renderFrame();
    return game;
}

function pixels(game) {
    const copy = new OffscreenCanvas(WIDTH, HEIGHT);
    const ctx = copy.getContext("2d");
    ctx.drawImage(game.canvas, 0, 0, WIDTH, HEIGHT);
    return ctx.getImageData(0, 0, WIDTH, HEIGHT).data;
}

/** Draws the objects with the GPU and with the 2D canvas, and counts the pixels that differ. */
export async function compare(backend, mode) {
    const gpu = await start(backend, mode, "gpu");
    const canvas = await start(backend, mode, "canvas2d");
    const a = pixels(gpu);
    const b = pixels(canvas);
    let different = 0;
    let drawn = 0;
    for (let i = 0; i < a.length; i += 4) {
        const change = Math.max(
            Math.abs(a[i] - b[i]),
            Math.abs(a[i + 1] - b[i + 1]),
            Math.abs(a[i + 2] - b[i + 2]),
            Math.abs(a[i + 3] - b[i + 3]),
        );
        if (change > 48) different++;
        if (b[i + 3] > 0) drawn++;
    }
    return {
        backend: gpu.renderBackend?.backendType,
        images: gpu.renderStats.gpuSprites2D,
        onCanvas: canvas.renderStats.gpuSprites2D,
        drawn,
        different,
    };
}

/**
 * Draws a 3x3 tile that has another color in each corner, turned in the eight ways, from two sheets and with an animated
 * tile, and reads the corners of each one.
 */
export async function tiles(backend) {
    const sheet = (name, colors) => {
        const canvas = document.createElement("canvas");
        canvas.width = 32;
        canvas.height = 16;
        const ctx = canvas.getContext("2d");
        colors.forEach((color, i) => {
            ctx.fillStyle = color;
            ctx.fillRect((i % 2) * 8, Math.floor(i / 2) * 8, 8, 8);
        });
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(16, 0, 16, 16);
        return new B.BrioSpriteSheet(name, canvas.toDataURL(), 16, 16, 2, 1);
    };
    const first = sheet("sht_a", ["#ff0000", "#00ff00", "#0000ff", "#ffff00"]);
    const second = sheet("sht_b", ["#ff00ff", "#00ffff", "#000000", "#808080"]);
    const map = new B.BrioTileMap("map", 16, 16, { columns: 10, rows: 1, tiles: [] });
    map.tileset = first;
    map.addTileset(second, 3);
    for (let i = 0; i < 8; i++) {
        map.setTile(i, 0, 1, { x: (i & 1) > 0, y: (i & 2) > 0, diagonal: (i & 4) > 0 });
    }
    map.setTile(8, 0, 3);
    map.setTile(9, 0, 2);
    map.animateTile(2, [
        { tileId: 3, duration: 10 },
        { tileId: 2, duration: 10 },
    ]);
    const game = new B.BrioGame({
        width: 160,
        height: 16,
        container: document.body,
        rendering: { backend },
        pauseWhenHidden: false,
    });
    game.preload(() => [first, second]);
    game.load(() => [new B.BrioCamera2D("cam"), map]);
    await game.ready();
    const read = () => {
        game.renderFrame();
        const copy = new OffscreenCanvas(160, 16);
        const ctx = copy.getContext("2d");
        ctx.drawImage(game.canvas, 0, 0);
        const names = new Map(
            Object.entries({
                "255,0,0": "R",
                "0,255,0": "G",
                "0,0,255": "B",
                "255,255,0": "Y",
                "255,0,255": "M",
                "0,255,255": "C",
                "0,0,0": "K",
                "128,128,128": "S",
                "255,255,255": "W",
            }),
        );
        return Array.from({ length: 10 }, (_, i) =>
            [
                [4, 4],
                [12, 4],
                [4, 12],
                [12, 12],
            ]
                .map(([x, y]) => {
                    const [r, g, b] = ctx.getImageData(i * 16 + x, y, 1, 1).data;
                    return names.get(`${r},${g},${b}`) ?? "?";
                })
                .join(""),
        ).join(" ");
    };
    const before = read();
    map.advance([12]);
    return { before, after: read() };
}
