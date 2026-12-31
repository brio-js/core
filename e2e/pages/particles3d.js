// Particles in the 3D world, seen by several cameras (T-03). Used by `e2e/particles3d.ts`.
import * as B from "/dist/index.js";

const SIZE = 40;
const NAMES = {
    "0,0,0": ".",
    "255,0,0": "R",
    "0,255,0": "G",
    "0,0,255": "B",
    "255,255,0": "Y",
    "255,255,255": "W",
};

/** A sheet of two cells of 2 by 1 pixels: white and red, then white and green. */
function sheet() {
    const canvas = document.createElement("canvas");
    canvas.width = 4;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");
    ["#ffffff", "#ff0000", "#ffffff", "#00ff00"].forEach((color, x) => {
        ctx.fillStyle = color;
        ctx.fillRect(x, 0, 1, 1);
    });
    return canvas.toDataURL();
}

/** One particle that stands still at `position`. */
function still(name, options, position) {
    const emitter = new B.BrioParticleEmitter3D(name, {
        sprite: "spr_left",
        filter: "nearest",
        lifetime: 10,
        seed: 1,
        ...options,
    });
    emitter.transform.position = position;
    return emitter.emit(1);
}

/**
 * Letters of nine pixels in a row, around the middle of each of the four views of a frame: from the front, from the
 * side and from above under perspective, and from the front without it.
 */
export async function measure(backend) {
    const container = document.createElement("div");
    document.body.append(container);
    const game = new B.BrioGame({
        width: SIZE * 4,
        height: SIZE,
        container,
        dimension: "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
    });
    const src = sheet();
    const cell = (name, x) => {
        const sprite = new B.BrioSprite(name, src);
        sprite.sourceRect = { x, y: 0, width: 2, height: 1 };
        return sprite;
    };
    game.preload(() => [
        cell("spr_left", 0),
        cell("spr_right", 2),
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        new B.BrioMaterial("mat_green", { shading: "unlit", color: "#00ff00" }),
        new B.BrioMaterial("mat_blue", { shading: "unlit", color: "#0000ff" }),
    ]);
    const box = (name, material, position, scale) => {
        const object = new B.BrioObject3D(name, "mesh_box", material);
        object.transform.position = position;
        object.transform.scale = scale;
        return object;
    };
    const view = (index, position, up, orthographic) =>
        new B.BrioCamera3D(`cam_${index}`, {
            projection: orthographic ? "orthographic" : "perspective",
            // Two units are the height of the view, so one unit is 20 pixels
            fov: 2 * Math.atan(0.1),
            orthoSize: 1,
            position,
            up,
            target: { x: 0, y: 0, z: 0 },
            viewport: { x: index / 4, y: 0, width: 1 / 4, height: 1 },
            clearColor: "#000000",
        });
    const up = { x: 0, y: 1, z: 0 };
    const cameras = [
        view(0, { x: 0, y: 0, z: 10 }, up),
        view(1, { x: 10, y: 0, z: 0 }, up),
        view(2, { x: 0, y: 10, z: 0 }, { x: 0, y: 0, z: -1 }),
        view(3, { x: 0, y: 0, z: 10 }, up, true),
    ];
    // One unit wide and half a unit high
    const particle = still("particle", { size: 1 }, { x: 0, y: 0, z: 0 });
    game.load(() => [...cameras, particle]);
    await game.ready();
    game.pause();
    const actual = game.renderBackend?.backendType;
    if (backend !== "canvas2d" && actual !== backend) throw new Error(`the game runs on ${actual}`);
    const row = (index, y) => {
        const { data } = game.canvas
            .getContext("2d")
            .getImageData(index * SIZE + SIZE / 2 - 13, y, 26, 1);
        let letters = "";
        // Every third pixel: outside, then of each half, away from the edges
        for (let x = 1; x < 26; x += 3) {
            letters += NAMES[[...data.slice(x * 4, x * 4 + 3)].join()] ?? "?";
        }
        return letters;
    };
    const middle = SIZE / 2 - 1;
    const result = { backend: actual };
    game.step(0.01);
    result.views = cameras.map((_, i) => row(i, middle));
    result.height = [middle - 6, middle - 3, middle + 4, middle + 7].map((y) => row(0, y));
    result.draws = game.renderStats.drawCalls3D;

    // Turned by half a circle, then showing the second cell with a tint
    game.destroy(particle);
    const turned = still("turned", { size: 1, rotation: Math.PI }, { x: 0, y: 0, z: 0 });
    game.addObject(turned);
    game.step(0.01);
    result.turned = row(0, middle);
    game.destroy(turned);
    const tinted = still(
        "tinted",
        { size: 1, sprite: ["spr_left", "spr_right"], lifetime: 0.02, colorOverLife: ["#00ff00"] },
        { x: 0, y: 0, z: 0 },
    );
    game.addObject(tinted);
    game.step(0.01);
    game.step(0.01);
    result.second = row(0, middle);
    game.destroy(tinted);

    // Added to a green wall behind it, and hidden on the right by a blue box in front
    const light = still("light", { size: 1, blend: "additive" }, { x: 0, y: 0, z: 0 });
    game.addObject(light);
    game.addObject(box("wall", "mat_green", { x: 0, y: 0, z: -1 }, { x: 4, y: 4, z: 0.1 }));
    const front = box("front", "mat_blue", { x: 0.7, y: 0, z: 1 }, { x: 0.6, y: 1, z: 0.1 });
    game.addObject(front);
    game.step(0.01);
    result.light = row(3, middle);
    // The emitter moves with its parent
    game.destroy(light);
    game.destroy(front);
    const cart = new B.BrioObject3D("cart", "");
    const smoke = still("smoke", { size: 1, space: "local" }, { x: 0, y: 0, z: 0 });
    cart.addChild(smoke);
    game.addObject(cart);
    game.step(0.01);
    cart.transform.position = { x: 0.6, y: 0, z: 0 };
    game.renderFrame();
    result.moved = row(3, middle);
    result.count = smoke.count;
    game.end();
    container.remove();
    return result;
}
