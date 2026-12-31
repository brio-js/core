// The same content in one scene, and split between two scenes that share a view. Used by `e2e/scenes.ts`.
import * as B from "/dist/index.js";

const SIZE = 240;

function box(name, material, x, y, z, turn) {
    const object = new B.BrioObject3D(name, "mesh_box", material);
    object.transform.position = { x, y, z };
    object.transform.rotation = { x: 0, y: turn, z: 0 };
    return object;
}

function square(name, sprite, x, y) {
    const object = new B.BrioObject2D(name, sprite, 1);
    object.transform.position = { x, y };
    object.transform.size = { x: 60, y: 60 };
    return object;
}

function flat(color) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 8, 8);
    return canvas.toDataURL();
}

/** What the first scene has. */
function room() {
    const floor = new B.BrioObject3D("floor", "mesh_floor", "mat_floor");
    floor.receiveShadow = true;
    const camera = new B.BrioCamera3D("cam", {
        position: { x: 3, y: 4, z: 7 },
        target: { x: 0, y: 0.4, z: 0 },
        clearColor: "#203040",
        layerOrder: -1,
    });
    const view = new B.BrioCamera2D("cam_2d");
    view.position = { x: 20, y: 10 };
    return [
        camera,
        view,
        new B.BrioLight("sun", "directional", {
            direction: { x: -0.5, y: -1, z: -0.4 },
            intensity: 1.2,
            castShadow: true,
        }),
        floor,
        box("crate", "mat_red", -0.4, 0.5, 0, 0.4),
        square("mark", "spr_blue", 40, 30),
    ];
}

/** What the second one adds: a crate that goes through the first, a lamp and a sprite over the other. */
function guests() {
    return [
        new B.BrioLight("lamp", "point", {
            position: { x: 1.5, y: 1.5, z: 1.5 },
            color: "#ffb040",
            intensity: 3,
            range: 6,
        }),
        box("guest", "mat_green", 0.3, 0.6, 0.3, 1.1),
        square("badge", "spr_yellow", 70, 50),
    ];
}

async function start(backend) {
    const game = new B.BrioGame({
        width: SIZE,
        height: SIZE,
        container: document.body,
        dimension: "hybrid",
        rendering: { backend },
    });
    game.preload(() => [
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        B.BrioMesh.createPlane("mesh_floor", 8, 8, 2),
        new B.BrioMaterial("mat_floor", { color: "#b8b8b8", shading: "standard" }),
        new B.BrioMaterial("mat_red", { color: "#e63946", shading: "standard" }),
        new B.BrioMaterial("mat_green", { color: "#2a9d8f", shading: "standard" }),
        new B.BrioSprite("spr_blue", flat("#3a86ff")),
        new B.BrioSprite("spr_yellow", flat("#e9c46a")),
    ]);
    await game.ready();
    return game;
}

function pixels(game) {
    game.renderFrame();
    const copy = new OffscreenCanvas(SIZE, SIZE);
    const ctx = copy.getContext("2d");
    ctx.drawImage(game.canvas, 0, 0, SIZE, SIZE);
    return ctx.getImageData(0, 0, SIZE, SIZE).data;
}

function different(a, b) {
    let count = 0;
    for (let i = 0; i < a.length; i += 4) {
        if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2]) count++;
    }
    return count;
}

/** Counts the pixels that differ between one scene with everything and two scenes, joined and apart. */
export async function compare(backend) {
    const game = await start(backend);
    game.addScene(new B.BrioScene("whole").load(() => [...room(), ...guests()]));
    await game.ready();
    const whole = pixels(game);

    const second = new B.BrioScene("second").load(guests);
    game.addScene(new B.BrioScene("first").load(room)).addScene(second);
    game.setScene("first");
    await game.ready();
    const alone = pixels(game);
    second.view = "active";
    await game.scenes.load("second", { mode: "additive" }).done;
    const joined = pixels(game);
    const passes = game.renderStats.passes3D;
    second.visible = false;
    const hidden = pixels(game);
    second.visible = true;

    // Over a menu that stops them, the two scenes stay on screen
    game.addScene(new B.BrioScene("menu"));
    await game.scenes.push("menu").done;
    const paused = pixels(game);
    game.scenes.pop();
    await game.scenes.unload("second");
    const unloaded = pixels(game);
    const result = {
        backend: game.renderBackend?.backendType,
        added: different(whole, alone),
        joined: different(whole, joined),
        hidden: different(alone, hidden),
        paused: different(whole, paused),
        unloaded: different(alone, unloaded),
        passes,
    };
    game.end();
    return result;
}
