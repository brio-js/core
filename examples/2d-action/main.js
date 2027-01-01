// Ember Marsh: a small side-scrolling action game. Throw embers into the cold lamps, keep the wisps away, and wake the
// crystal at the end of the marsh.
// Shows how the 2D parts of the engine work together in a game: a BrioCharacterBody2D with one-way platforms, a night made of
// BrioLight2D lamps over sprites with a normal map, reeds that bend for the keeper (`meshSprite`, `game.interaction`),
// BrioParticleEmitter2D, a pool of objects with collision events, hit stop and camera shake, parallax layers, and a crystal
// in 3D between the layers (`BrioCamera3D.pixelCamera` and `layerOrder`).
//
// keeper.js   the rules of the player's character
// wisps.js    the enemies
// stage.js    the stage as data, and the code that builds it
// art.js      every picture, drawn in code
// CONTENT.md  where the content comes from
import {
    BrioAudio,
    BrioCamera2D,
    BrioCamera3D,
    BrioGame,
    BrioInputMap,
    BrioLayer,
    BrioLight,
    BrioLight2D,
    BrioMaterial,
    BrioObject2D,
    BrioObject3D,
    BrioParticleEmitter2D,
    BrioText,
} from "../../dist/index.js";
import { growing } from "../2d-meadow/shader.js";
import { synthWav } from "../shared/procedural-assets.js";
import { createCrystal, createSprites } from "./art.js";
import { HEARTS, Keeper } from "./keeper.js";
import { ALTAR, createStage, DEPTH, isOverBank, STAGE, START } from "./stage.js";
import { Wisp } from "./wisps.js";

const WIDTH = 960;
const HEIGHT = 540;
/** Embers in the air at once. They are made once and used again, so throwing allocates nothing. */
const EMBERS = 5;
const EMBER_GRAVITY = 620;
/** The whole game stands still this long when an ember hits: the eye reads the hit, and it feels heavier. */
const HIT_STOP = 0.06;

const query = new URLSearchParams(location.search);
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    renderBackend: /** @type {any} */ (query.get("backend")) ?? "auto",
    dimension: "hybrid",
    fixedTimestep: 1 / 60,
    interpolate: true,
    seed: 23,
});
game.useFullScreen("fit");
game.background.color = "linear-gradient(#0e1530, #33406e 70%, #55598a)";

const { mouseButton, padAxis, padButton } = BrioInputMap;
game.useKeyboard();
game.useMouse();
game.useGamepad();
game.input
    .bind("left", "a", "ArrowLeft", padAxis(0, -1))
    .bind("right", "d", "ArrowRight", padAxis(0, 1))
    .bind("jump", " ", "w", "ArrowUp", padButton("south"))
    .bind("throw", "j", "x", mouseButton("left"), padButton("west"));

// -> ASSETS
const tone = (name, duration, frequency, volume, wave = "sine") =>
    new BrioAudio(`aud_${name}`, synthWav({ duration, frequency, volume, wave }));
const sounds = {
    jump: tone("jump", 0.14, (t) => 240 + t * 1300, 0.2),
    land: tone("land", 0.08, (t) => 120 - t * 500, 0.3),
    throw: tone("throw", 0.1, () => 0, 0.12, "noise"),
    hurt: tone("hurt", 0.25, (t) => 320 - t * 800, 0.22, "square"),
    hit: tone("hit", 0.12, (t) => 900 - t * 4000, 0.22),
    lamp: tone("lamp", 0.5, (t) => (t < 0.12 ? 523 : t < 0.24 ? 659 : 784), 0.24),
    wake: tone("wake", 1.2, (t) => [392, 523, 659, 784][Math.min(3, Math.floor(t / 0.2))], 0.26),
};
const crystalMaterial = new BrioMaterial("mat_crystal", {
    shading: "standard",
    color: "#6f86c8",
    roughness: 0.25,
    metalness: 0.1,
    emissive: "#ff9c4a",
    emissiveIntensity: 0,
});
game.preload(() => [
    growing,
    new BrioMaterial("mat_back", { shader: growing, parameters: { uShade: 0.5 } }),
    new BrioMaterial("mat_front", { shader: growing, parameters: { uShade: 0.35 } }),
    crystalMaterial,
    createCrystal("mesh_crystal"),
    ...createSprites(),
    ...Object.values(sounds),
]);

// -> LAYERS, CAMERAS AND LIGHTS
// From back to front: far, near, back, the 3D crystal, the characters (the default layer), front, ui
for (const [name, order, factor] of /** @type {const} */ ([
    ["far", -4, 0.12],
    ["near", -3, 0.35],
])) {
    const scrollFactor = { x: factor, y: 1 };
    game.addLayer(new BrioLayer({ name, order, policy: "parallax", scrollFactor }));
}
game.addLayer(new BrioLayer({ name: "back", order: -2 }));
game.addLayer(new BrioLayer({ name: "front", order: 1 }));
game.addLayer(new BrioLayer({ name: "ui", order: 100, policy: "ui" }));

const camera = new BrioCamera2D("cam");
camera.setBounds(0, 0, STAGE, HEIGHT);
const propsCamera = new BrioCamera3D("cam_props", { pixelCamera: camera, layerOrder: -1 });
const night = new BrioLight2D("lgt_night", { type: "global", color: "#4d5c96" });
const lantern = new BrioLight2D("lgt_lantern", {
    color: "#ffc27d",
    energy: 1,
    range: 230,
    height: 46,
});
const crystalLight = new BrioLight2D("lgt_crystal", { color: "#9fb4ff", energy: 0.5, range: 200 });
const moon = new BrioLight("light_moon", "directional", {
    color: "#cdd9ff",
    intensity: 1.6,
    direction: { x: -0.5, y: -0.7, z: -0.6 },
});
const dusk = new BrioLight("light_dusk", "hemisphere", {
    color: "#8fa0dd",
    groundColor: "#4a3a52",
    intensity: 0.8,
});

// -> PARTICLES
const sparks = new BrioParticleEmitter2D("fx_sparks", {
    sprite: "spr_glow",
    capacity: 160,
    autoPlay: false,
    lifetime: [0.25, 0.6],
    speed: [60, 260],
    gravity: { x: 0, y: 420 },
    size: [6, 16],
    colorOverLife: ["#fff0b8", "#ff8a3c"],
    opacityOverLife: [1, 0],
    blend: "additive",
});
const cold = new BrioParticleEmitter2D("fx_cold", {
    sprite: "spr_glow",
    capacity: 120,
    autoPlay: false,
    lifetime: [0.4, 0.9],
    speed: [30, 130],
    drag: 2,
    size: [10, 26],
    colorOverLife: ["#e6f2ff", "#5f8fe0"],
    opacityOverLife: [0.9, 0],
    blend: "additive",
});
const spores = new BrioParticleEmitter2D("fx_spores", {
    sprite: "spr_glow",
    capacity: 120,
    rate: 14,
    lifetime: [4, 7],
    speed: [4, 16],
    gravity: { x: 3, y: -3 },
    size: [3, 7],
    colorOverLife: ["#d9ffb0", "#9fe0a0"],
    opacityOverLife: [0, 0.8, 0],
    blend: "additive",
    shape: { type: "box", width: WIDTH, height: 260 },
});

// -> GAME
/** Everything the rules of the game change. */
const state = { lit: 0, retries: 0, awake: false, finished: false, freeze: 0, time: 0 };
const embers = [];
const wisps = [];
const hearts = [];
const hud = new BrioText("txt_hud", "", {
    size: 16,
    color: "#fdf0d8",
    strokeColor: "#141a33",
    strokeWidth: 4,
});
let keeper;
let stage;
let crystal;

function burst(emitter, x, y, count) {
    emitter.transform.position = { x, y };
    emitter.emit(count);
}

/** Puts an ember out of the game until it is thrown again. */
function putOut(ember) {
    ember.left = 0;
    ember.object.transform.visibility = false;
    ember.light.transform.visibility = false;
    if (ember.object.collision) ember.object.collision.enabled = false;
}

function throwEmber() {
    const ember = embers.find((one) => one.left <= 0);
    if (!ember || !keeper.throws()) return;
    ember.left = 1.4;
    ember.vx = keeper.facing * 430 + keeper.body.velocity.x * 0.4;
    ember.vy = -210;
    ember.object.transform.position = { x: keeper.x + keeper.facing * 18 - 9, y: keeper.feet - 46 };
    ember.object.transform.visibility = true;
    ember.light.transform.visibility = true;
    ember.object.collision.enabled = true;
}

/** An ember met `other`. */
function onEmberHit(ember, other) {
    if (ember.left <= 0 || other === keeper.object) return;
    const { x, y } = ember.object.transform.position;
    if (other.tag === "lamp") {
        const lamp = stage.lamps.find(({ post }) => post === other);
        if (lamp.lit) return;
        lamp.lit = true;
        lamp.flame.transform.visibility = true;
        state.lit++;
        sounds.lamp.play();
        burst(sparks, x + 9, y + 9, 30);
    } else if (other.tag === "wisp") {
        const wisp = wisps.find(({ object }) => object === other);
        wisp.hit(Math.sign(ember.vx));
        state.freeze = HIT_STOP;
        camera.shake(wisp.isGone ? 7 : 3, 0.16);
        sounds.hit.play();
        burst(cold, wisp.x, wisp.y, wisp.isGone ? 36 : 12);
    } else if (other.collision?.colliderType === "solid") burst(sparks, x + 9, y + 9, 8);
    else return;
    putOut(ember);
}

/** Back to the start with every heart. Lamps that burn keep burning. */
function retry() {
    state.retries++;
    keeper.hearts = HEARTS;
    keeper.placeAt(START.x, START.y);
    for (const wisp of wisps) wisp.reset();
}

game.load(() => {
    stage = createStage(game, game.random);

    const object = new BrioObject2D("obj_keeper", "spr_keeper0");
    object.transform.size = { x: 56, y: 64 };
    game.addObject(object);
    keeper = new Keeper(object, game.physics);
    keeper.placeAt(START.x, START.y);
    keeper.onAction = (name) => {
        sounds[name].play();
        if (name === "hurt") camera.shake(9, 0.25);
    };
    object.onCollisionEnter((other) => {
        if (other.tag !== "wisp") return;
        const wisp = wisps.find((one) => one.object === other);
        if (keeper.hurt(wisp.x)) burst(cold, keeper.x, keeper.feet - 32, 16);
        wisp.recoil(keeper.x);
    });
    // The reeds make way for the keeper
    game.interaction.add(object, { radius: 84, strength: 0.9 });

    stage.wisps.forEach((home, i) => wisps.push(new Wisp(game, `wisp_${i}`, home, i * 1.3)));
    for (let i = 0; i < EMBERS; i++) {
        const spark = new BrioObject2D(`obj_ember_${i}`, "spr_glow");
        spark.transform.size = { x: 18, y: 18 };
        spark.blendMode = "additive";
        spark.tint = "#ffb45c";
        spark.addCollisionMask("rectangle", "trigger", 4, 4, 10, 10);
        const light = new BrioLight2D(`lgt_ember_${i}`, {
            color: "#ff9a4a",
            energy: 0.8,
            range: 90,
        });
        const ember = { object: spark, light, left: 0, vx: 0, vy: 0 };
        spark.onCollisionEnter((other) => onEmberHit(ember, other));
        game.addObject(spark);
        game.addObject(light);
        putOut(ember);
        embers.push(ember);
    }

    crystal = new BrioObject3D("obj_crystal", "mesh_crystal", "mat_crystal");
    // The pixels of the 2D camera, with y pointing up
    crystal.transform.position = { x: ALTAR.x, y: -ALTAR.y, z: 0 };
    crystal.transform.scale = { x: 70, y: 70, z: 70 };
    crystalLight.transform.position = { ...ALTAR };

    for (let i = 0; i < HEARTS; i++) {
        const heart = new BrioObject2D(`obj_heart_${i}`, "spr_heart");
        heart.transform.size = { x: 24, y: 22 };
        heart.transform.position = { x: 18 + i * 30, y: 16 };
        game.addObject(heart, "ui");
        hearts.push(heart);
    }
    hud.transform.position = { x: 18, y: 46 };
    game.addObject(hud, "ui");

    for (const thing of [night, lantern, crystalLight, sparks, cold, spores]) game.addObject(thing);
    game.shaderGlobals.set("uWind", 9);
    camera.follow(object, 0.12, { x: 60, y: 0 });
    return [camera, propsCamera, moon, dusk, crystal];
});

game.fixedUpdate((updater, dt) => {
    if (state.freeze > 0) {
        state.freeze -= dt;
        return;
    }
    const steer = state.finished ? 0 : game.input.axis("left", "right");
    keeper.step(dt, steer, game.input.isDown("jump"));
    if (keeper.feet > DEPTH + 40) {
        // Out of the bog, on the bank it came from
        const back = keeper.x - keeper.facing * 90;
        const x = isOverBank(back) ? back : keeper.x + keeper.facing * 90;
        keeper.hurt(x);
        keeper.placeAt(x, START.y);
    }
    if (keeper.hearts <= 0) retry();
    const limit = Math.max(20, Math.min(STAGE - 20, keeper.x));
    if (limit !== keeper.x) keeper.placeAt(limit, keeper.feet);

    for (const wisp of wisps) wisp.step(dt, keeper);
    for (const ember of embers) {
        if (ember.left <= 0) continue;
        ember.left -= dt;
        ember.vy += EMBER_GRAVITY * dt;
        const { x, y } = ember.object.transform.position;
        ember.object.transform.position = { x: x + ember.vx * dt, y: y + ember.vy * dt };
        if (ember.left <= 0) putOut(ember);
    }

    if (!state.awake && state.lit === stage.lamps.length) {
        state.awake = true;
        sounds.wake.play();
    }
    const near = Math.abs(keeper.x - ALTAR.x) < 46 && keeper.body.isOnFloor;
    if (state.awake && near && !state.finished) {
        state.finished = true;
        burst(sparks, ALTAR.x, ALTAR.y, 90);
        camera.shake(6, 0.5);
    }
});

/** Moves `value` toward `target`, most of the way in a second. */
const ease = (value, target, dt) => value + (target - value) * (1 - Math.exp(-4 * dt));

game.update((updater, dt) => {
    const { input, time } = game;
    if (input.isPressed("jump")) keeper.pressJump();
    if (input.isPressed("throw") && !state.finished) throwEmber();

    keeper.draw();
    lantern.transform.position = { x: keeper.x, y: keeper.feet - 36 };
    lantern.energy = 1 + 0.06 * Math.sin(time * 11) + 0.04 * Math.sin(time * 17.3);
    for (const { object, light } of embers) {
        const { x, y } = object.transform.position;
        light.transform.position = { x: x + 9, y: y + 9 };
    }
    stage.lamps.forEach(({ lit, light, flame }, i) => {
        light.energy = ease(light.energy, lit ? 1.15 + 0.08 * Math.sin(time * 9 + i * 2) : 0, dt);
        flame.transform.scale = { x: 1, y: 1 + 0.1 * Math.sin(time * 13 + i) };
    });
    spores.transform.position = { x: camera.position.x + WIDTH / 2, y: 300 };

    // Every lamp warms the crystal, and the last one wakes it
    const warmth = state.awake ? 1.1 : (0.35 * state.lit) / stage.lamps.length;
    crystalMaterial.emissiveIntensity = ease(crystalMaterial.emissiveIntensity, warmth, dt);
    crystal.transform.rotation = { x: 0, y: time * (state.awake ? 2.2 : 0.5), z: 0.12 };
    crystal.transform.position = { x: ALTAR.x, y: -ALTAR.y + 6 * Math.sin(time * 1.4), z: 0 };
    crystalLight.color = state.awake ? "#ffbe7a" : "#9fb4ff";
    crystalLight.energy = ease(crystalLight.energy, state.awake ? 1.5 : 0.5, dt);

    hearts.forEach((heart, i) => (heart.transform.opacity = i < keeper.hearts ? 1 : 0.2));
    if (!state.finished) state.time += dt;
    hud.text = state.finished
        ? `The crystal is awake.   ${state.time.toFixed(1)} s`
        : `Lamps ${state.lit}/${stage.lamps.length}${state.awake ? "   The crystal calls" : ""}\n` +
          "A / D: run   Space: jump   J or click: throw an ember";
});

window.brioGame = game;
window.marsh = { state, wisps, embers, lamps: () => stage.lamps, keeper: () => keeper };
