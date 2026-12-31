// A dark wall with a relief under lamps, drawn by one backend. Used by `e2e/lights2d.ts`.
import * as B from "/dist/index.js";

const WIDTH = 240;
const HEIGHT = 160;

const urlOf = (size, draw) => {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size;
    draw(canvas.getContext("2d"));
    return canvas.toDataURL();
};

/** A picture of one color. */
const plain = (color) =>
    urlOf(16, (ctx) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 16, 16);
    });

/** Pyramids of 32 pixels: every side looks one way. */
const pyramids = () =>
    urlOf(64, (ctx) => {
        for (let y = 0; y < 64; y++) {
            for (let x = 0; x < 64; x++) {
                const u = (x % 32) - 15.5;
                const v = (y % 32) - 15.5;
                const side = Math.abs(u) > Math.abs(v);
                const nx = side ? Math.sign(u) * 0.7 : 0;
                const ny = side ? 0 : -Math.sign(v) * 0.7;
                const byte = (n) => Math.round((n * 0.5 + 0.5) * 255);
                ctx.fillStyle = `rgb(${byte(nx)}, ${byte(ny)}, ${byte(0.71)})`;
                ctx.fillRect(x, y, 1, 1);
            }
        }
    });

async function start(backend, renderer2D, content) {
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
    });
    game.preload(() => {
        const wall = new B.BrioSprite("spr_wall", plain("#c0b0a0"));
        const relief = new B.BrioSprite("spr_relief", plain("#c0b0a0"));
        relief.normalMap = new B.BrioTexture(pyramids());
        return [wall, relief, new B.BrioSprite("spr_white", plain("#ffffff"))];
    });
    game.load(() => {
        content(game);
        return [new B.BrioCamera2D("cam")];
    });
    await game.ready();
    game.renderFrame();
    return game;
}

function add(game, name, sprite, x, y, width, height, layer, change) {
    const object = new B.BrioObject2D(name, sprite);
    object.transform.position = { x, y };
    object.transform.size = { x: width, y: height };
    change?.(object);
    game.addObject(object, layer);
}

function lamp(game, name, x, y, options) {
    const light = new B.BrioLight2D(name, options);
    light.transform.position = { x, y };
    return game.addObject(light);
}

function read(game) {
    const ctx = game.canvas.getContext("2d", { willReadFrequently: true });
    return (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
}

/** The picture of the golden test: a lamp between walls with a relief, one turned and one mirrored. */
export async function show(backend) {
    await start(backend, "gpu", (game) => {
        game.addLayer(new B.BrioLayer({ name: "back", order: -1, policy: "static" }));
        add(game, "backdrop", "spr_wall", 0, 0, WIDTH, HEIGHT, "back");
        add(game, "left", "spr_relief", 10, 20, 64, 64);
        add(game, "right", "spr_relief", 160, 30, 64, 64, undefined, (object) => {
            object.transform.rotation = 0.5;
        });
        add(game, "low", "spr_relief", 84, 92, 64, 64, undefined, (object) => {
            object.transform.flip = { x: true, y: false };
        });
        lamp(game, "night", 0, 0, { type: "global", color: "#202a48" });
        lamp(game, "torch", 115, 60, { color: "#ffb464", energy: 1.4, range: 130, height: 24 });
        lamp(game, "moon", 230, 0, { color: "#6080ff", energy: 0.8, range: 90, height: 40 });
    });
}

/** Colors of a white wall under one lamp of each kind, and of what the lamps do not reach. */
export async function measure(backend) {
    const game = await start(backend, "gpu", (game) => {
        game.addLayer(new B.BrioLayer({ name: "sky", order: 1, lightMask: 2 }));
        game.addLayer(new B.BrioLayer({ name: "hud", order: 2, policy: "ui" }));
        add(game, "wall", "spr_white", 0, 0, WIDTH, HEIGHT);
        add(game, "cloud", "spr_white", 200, 0, 20, 20, "sky");
        add(game, "panel", "spr_white", 0, 140, 20, 20, "hud");
        lamp(game, "night", 0, 0, { type: "global", color: "#333333", layerMask: 1 });
        lamp(game, "torch", 60, 60, { color: "#ff0000", energy: 0.5, range: 40 });
        lamp(game, "hole", 160, 60, { color: "#ffffff", energy: 0.1, range: 40, blend: "sub" });
        lamp(game, "paint", 60, 120, { color: "#00ff00", energy: 1, range: 20, blend: "mix" });
    });
    const at = read(game);
    const colors = {
        ambient: at(120, 20),
        center: at(60, 60),
        // The center of the pixel is 20.5 of the 40 pixels away: (1 - 0.5125^2)^2 of the energy
        half: at(80, 60),
        outside: at(110, 60),
        hole: at(160, 60),
        paint: at(60, 120),
        cloud: at(210, 10),
        panel: at(10, 150),
        backend: game.renderBackend?.backendType,
    };
    game.destroy();
    return colors;
}

/** Colors of the four sides of a pyramid with a lamp to its left, drawn straight, turned by half a turn and mirrored. */
export async function sides(backend, policy) {
    const game = await start(backend, "gpu", (game) => {
        game.addLayer(new B.BrioLayer({ name: "wall", order: 1, policy }));
        const looks = {
            straight: () => {},
            turned: (object) => (object.transform.rotation = Math.PI),
            mirrored: (object) => (object.transform.flip = { x: true, y: false }),
        };
        Object.entries(looks).forEach(([name, change], i) => {
            add(game, name, "spr_relief", 60, i * 50, 48, 48, "wall", (object) => {
                object.transform.pivot = { x: 0.5, y: 0.5 };
                change(object);
            });
            lamp(game, `lamp_${name}`, 40, i * 50 + 24, {
                energy: 0.5,
                range: 60,
                height: 10,
                color: "#ffffff",
            });
        });
        lamp(game, "night", 0, 0, { type: "global", color: "#000000" });
    });
    const at = read(game);
    // One pyramid of the four covers 24x24 pixels
    const result = [0, 1, 2].map((i) => {
        const y = i * 50 + 12;
        return { left: at(63, y)[0], right: at(80, y)[0] };
    });
    game.destroy();
    return result;
}

/** Share of the pixels that differ between a dark scene drawn by the GPU and by the 2D canvas, which has no lamps. */
export async function compareAmbient(backend) {
    const content = (game) => {
        game.addLayer(new B.BrioLayer({ name: "back", order: -1, policy: "static" }));
        game.addLayer(new B.BrioLayer({ name: "sky", order: 1, lightMask: 0 }));
        add(game, "backdrop", "spr_wall", 10, 10, 200, 100, "back");
        add(game, "box", "spr_white", 60, 40, 60, 60, undefined, (object) => {
            object.transform.opacity = 0.5;
        });
        const disc = B.BrioShape2D.circle("disc", 20, { fill: "#40a0ff" });
        disc.transform.position = { x: 150, y: 60 };
        game.addObject(disc);
        add(game, "cloud", "spr_white", 30, 90, 40, 20, "sky");
        lamp(game, "night", 0, 0, { type: "global", color: "#6070a0" });
    };
    const [gpu, canvas] = [
        await start(backend, "gpu", content),
        await start(backend, "canvas2d", content),
    ].map((game) => {
        const { data } = game.canvas.getContext("2d").getImageData(0, 0, WIDTH, HEIGHT);
        game.destroy();
        return data;
    });
    let different = 0;
    for (let i = 0; i < gpu.length; i += 4) {
        let change = 0;
        for (let c = 0; c < 4; c++) change = Math.max(change, Math.abs(gpu[i + c] - canvas[i + c]));
        if (change > 3) different++;
    }
    const box = (90 * WIDTH + 100) * 4;
    return {
        different: different / (WIDTH * HEIGHT),
        wall: Array.from(canvas.slice(box, box + 4)),
    };
}
