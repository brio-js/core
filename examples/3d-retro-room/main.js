// Retro Room: the techniques that gave old 3D games their look, each with a switch.
// Shows: a surface shader with a clip() hook, a varying and the <brio/retro> include (vertex snapping, texture
// coordinates without perspective, three-point filtering), `shading: "vertex"`, `renderScale` with `upscale: "nearest"`
// and the effect `BrioDither`. There is no "retro mode" in the engine: a game picks the pieces it wants.
import {
    BrioGame,
    BrioMesh,
    BrioMaterial,
    BrioObject3D,
    BrioCamera3D,
    BrioLight,
    BrioDither,
} from "../../dist/index.js";
import { retro } from "./shader.js";
import { textures } from "./textures.js";

const WIDTH = 960;
const HEIGHT = 720;
/** One pixel of the low-resolution picture covers this many canvas pixels: 240x180. */
const PIXEL = 4;

const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    dimension: "3d",
    renderBackend:
        /** @type {any} */ (new URLSearchParams(location.search).get("backend")) ?? "auto",
    antialias: "none",
});
game.useKeyboard();

// -> ASSETS
/** Repeats the texture of `mesh` `u` times across and `v` times up. */
function tiled(mesh, u, v) {
    for (let i = 0; i < mesh.uvs.length; i += 2) {
        mesh.uvs[i] *= u;
        mesh.uvs[i + 1] *= v;
    }
    return mesh;
}

/** A material of the room. The color multiplies the texture. */
const material = (name, texture, color = "#ffffff", more = {}) =>
    new BrioMaterial(`mat_${name}`, {
        texture: textures[texture],
        color,
        shader: retro,
        shading: "vertex",
        parameters: { uGrid: [0, 0], uAffine: 0, uThreePoint: 0 },
        ...more,
    });

const BOOKS = ["#b04a3a", "#3f6f8f", "#d9a441", "#5d8a4e", "#8a5a9a"];
const materials = [
    material("floor", "planks"),
    material("bricks", "bricks"),
    material("plaster", "plaster"),
    material("wood", "wood"),
    material("rug", "rug"),
    material("quilt", "quilt"),
    material("globe", "globe"),
    material("linen", "plain", "#e8dcc4"),
    material("iron", "plain", "#4a4c55"),
    material("shade", "plain", "#f0b060", { emissive: "#c06a20", doubleSided: true }),
    material("fire", "plain", "#ff8030", { emissive: "#ff6010", emissiveIntensity: 1.4 }),
    material("night", "plain", "#30507a", { emissive: "#27436e" }),
    ...BOOKS.map((color, i) => material(`book${i}`, "plain", color)),
];

game.preload(() => [
    retro,
    ...materials,
    // Few segments: the light is computed at the corners, and the texture bends inside each triangle
    tiled(BrioMesh.createPlane("mesh_floor", 6, 6, 4), 3, 3),
    tiled(BrioMesh.createPlane("mesh_wall", 6, 3, 4), 4, 2),
    tiled(BrioMesh.createPlane("mesh_side", 3, 6, 4), 2, 4),
    BrioMesh.createPlane("mesh_rug", 2.6, 2, 2),
    BrioMesh.createBox("mesh_box", 1, 1, 1),
    BrioMesh.createCylinder("mesh_post", 0.5, 0.5, 1, 6),
    BrioMesh.createCylinder("mesh_shade", 0.5, 1, 1, 8),
    BrioMesh.createSphere("mesh_globe", 0.5, 8),
]);

// -> ROOM
let parts = 0;
/** An object of the room: a mesh at `[x, y, z]`, scaled to `[width, height, depth]` and turned by `rotation`. */
function part(mesh, look, [x, y, z], [width, height, depth] = [1, 1, 1], rotation = {}) {
    const object = new BrioObject3D(`obj_${parts++}`, `mesh_${mesh}`, `mat_${look}`);
    object.transform.position = { x, y, z };
    object.transform.scale = { x: width, y: height, z: depth };
    object.transform.rotation = { x: 0, y: 0, z: 0, ...rotation };
    return object;
}

const QUARTER = Math.PI / 2;
const shell = () => [
    part("floor", "floor", [0, 0, 0]),
    part("floor", "plaster", [0, 3, 0], [1, 1, 1], { x: Math.PI }),
    part("wall", "bricks", [0, 1.5, -3], [1, 1, 1], { x: QUARTER }),
    part("side", "plaster", [-3, 1.5, 0], [1, 1, 1], { z: -QUARTER }),
    part("side", "plaster", [3, 1.5, 0], [1, 1, 1], { z: QUARTER }),
    part("rug", "rug", [0.2, 0.02, 0.4]),
];

const table = () => [
    part("box", "wood", [0.9, 0.85, -1.9], [1.7, 0.1, 0.9]),
    ...[-1, 1].flatMap((x) =>
        [-1, 1].map((z) =>
            part("box", "wood", [0.9 + x * 0.75, 0.4, -1.9 + z * 0.35], [0.1, 0.8, 0.1]),
        ),
    ),
    part("post", "iron", [1.4, 0.93, -2], [0.3, 0.06, 0.3]),
    part("post", "iron", [1.4, 1.1, -2], [0.06, 0.35, 0.06]),
    part("shade", "shade", [1.4, 1.4, -2], [0.26, 0.3, 0.26]),
    part("box", "book1", [0.8, 0.94, -1.8], [0.4, 0.07, 0.3], { y: 0.4 }),
    part("box", "book2", [0.8, 1.0, -1.8], [0.36, 0.06, 0.28], { y: 0.1 }),
];

const bed = () => [
    part("box", "wood", [-2.2, 0.25, 0.4], [1.3, 0.3, 2.6]),
    part("box", "quilt", [-2.2, 0.48, 0.7], [1.34, 0.22, 2]),
    part("box", "linen", [-2.2, 0.55, -0.55], [1, 0.2, 0.45]),
    part("box", "wood", [-2.2, 0.6, -0.95], [1.3, 0.9, 0.1]),
];

const stove = () => [
    part("post", "iron", [-1.9, 0.6, -2.2], [0.9, 1, 0.9]),
    part("post", "iron", [-1.9, 2.1, -2.4], [0.22, 2, 0.22]),
    part("box", "fire", [-1.9, 0.55, -1.8], [0.34, 0.26, 0.1]),
];

const shelf = () => [
    part("box", "wood", [2.8, 1.5, 0.3], [0.36, 0.06, 1.8]),
    part("box", "wood", [2.8, 2.1, 0.3], [0.36, 0.06, 1.8]),
    ...Array.from({ length: 11 }, (_, i) =>
        part(
            "box",
            `book${(i * 3) % 5}`,
            [2.8, 1.72 - (i % 3) * 0.03, -0.45 + i * 0.13],
            [0.26, 0.4 - (i % 3) * 0.06, 0.1],
        ),
    ),
];

const nightWindow = () => [
    part("box", "night", [0.9, 1.95, -2.98], [1.1, 0.9, 0.04]),
    part("box", "wood", [0.9, 1.95, -2.94], [0.06, 0.9, 0.06]),
    part("box", "wood", [0.9, 1.95, -2.94], [1.1, 0.06, 0.06]),
    part("box", "wood", [0.9, 1.47, -2.9], [1.3, 0.08, 0.2]),
    part("box", "wood", [0.9, 2.43, -2.94], [1.3, 0.08, 0.1]),
];

const globeBall = part("globe", "globe", [0.3, 1.25, -2.05], [0.55, 0.55, 0.55], { z: 0.4 });
const lamp = new BrioLight("lit_lamp", "point", {
    position: { x: 1.4, y: 1.55, z: -1.6 },
    color: "#ffc070",
    intensity: 5,
    range: 7,
});
const fire = new BrioLight("lit_fire", "point", {
    position: { x: -1.9, y: 0.6, z: -1.4 },
    color: "#ff6a20",
    intensity: 3,
    range: 4,
});

const camera = new BrioCamera3D("cam", { fov: 1, near: 0.1, far: 20, clearColor: "#05060a" });

game.load(() => [
    camera,
    new BrioLight("lit_night", "hemisphere", {
        color: "#4a5a80",
        groundColor: "#3a2a22",
        intensity: 0.55,
    }),
    lamp,
    fire,
    ...shell(),
    ...table(),
    ...bed(),
    ...stove(),
    ...shelf(),
    ...nightWindow(),
    part("post", "wood", [0.3, 0.96, -2.05], [0.3, 0.08, 0.3]),
    globeBall,
]);

// -> TECHNIQUES
const dither = new BrioDither({ levels: 24, size: PIXEL });
camera.effects = [dither];

/** Sets a parameter of the shader on every material. */
const set = (name, value) => materials.forEach((item) => item.set(name, value));

const TECHNIQUES = [
    ["Vertex snapping", (on) => set("uGrid", on ? [WIDTH / PIXEL, HEIGHT / PIXEL] : [0, 0])],
    ["Affine textures", (on) => set("uAffine", on ? 1 : 0)],
    ["Vertex light", (on) => materials.forEach((m) => (m.shading = on ? "vertex" : "lambert"))],
    ["Three-point filter", (on) => set("uThreePoint", on ? 1 : 0)],
    [
        "Low resolution",
        (on) => {
            camera.renderScale = on ? 1 / PIXEL : 1;
            camera.upscale = "nearest";
        },
    ],
    ["Dithering", (on) => (dither.enabled = on)],
];

const switches = TECHNIQUES.map(([label, apply], i) => {
    const button = document.createElement("button");
    button.textContent = `${i + 1} ${label}`;
    const toggle = (on) => {
        button.setAttribute("aria-pressed", String(on));
        apply(on);
    };
    button.addEventListener("click", () => toggle(button.getAttribute("aria-pressed") !== "true"));
    document.getElementById("techniques")?.append(button);
    toggle(true);
    return button;
});

// -> LOOP
let yaw = 0;
let pitch = 0;
let time = 0;
game.update((_, dt) => {
    time += dt;
    const keys = game.keyboard;
    for (let i = 0; i < switches.length; i++) {
        if (keys.isPressed(/** @type {any} */ (String(i + 1)))) switches[i].click();
    }
    yaw += (Number(keys.isDown("ArrowRight")) - Number(keys.isDown("ArrowLeft"))) * dt;
    pitch += (Number(keys.isDown("ArrowUp")) - Number(keys.isDown("ArrowDown"))) * dt;
    yaw = Math.max(-0.9, Math.min(0.9, yaw));
    pitch = Math.max(-0.5, Math.min(0.5, pitch));

    // The view never rests: standing still would hide the jitter of snapped vertices
    const turn = yaw + Math.sin(time * 0.35) * 0.16;
    camera.position = { x: Math.sin(time * 0.22) * 0.35, y: 1.6, z: 2.7 };
    camera.target = {
        x: camera.position.x + Math.sin(turn) * 4,
        y: 1.2 + Math.sin(time * 0.5) * 0.05 + pitch * 4,
        z: camera.position.z - Math.cos(turn) * 4,
    };

    globeBall.transform.rotation = { x: 0, y: time * 0.6, z: 0.4 };
    fire.intensity = 3 + Math.sin(time * 11) * 0.3 + Math.sin(time * 7.3) * 0.4;
});

Object.assign(window, { brioGame: game, retroRoom: { switches } });
