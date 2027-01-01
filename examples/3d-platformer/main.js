// Lamp Isles: a small 3D platform game. Collect the lamps of the islands and reach the gate.
// Shows how the parts of the engine work together in a game: a skinned robot (BrioModel) led by a
// BrioAnimationStateMachine, a BrioCharacterBody3D with the movement rules of a platform game (`mover.js`), moving floors, a
// slope with a mesh collider, trigger colliders, a BrioThirdPersonControls camera that stays out of walls, particles, and
// the look of old consoles (low resolution, light at the corners, snapped corners, few colors).
//
// mover.js     the rules of the movement, to copy into other games
// level.js     the level as data, and the code that builds it
// clips.js     the state machine of the animations and two clips
// textures.js  pictures painted in code
// CONTENT.md   where the content comes from
import {
    BrioAnimationStateMachine,
    BrioAudio,
    BrioCamera3D,
    BrioDither,
    BrioEnvironment,
    BrioGame,
    BrioInputMap,
    BrioLayer,
    BrioLight,
    BrioMaterial,
    BrioModel,
    BrioParticleEmitter3D,
    BrioSprite,
    BrioText,
    BrioThirdPersonControls,
} from "../../dist/index.js";
import { retro } from "../3d-retro-room/shader.js";
import { buildRobotGLB } from "../3d-skeleton-parade/robot-glb.js";
import { svgSprite, synthWav } from "../shared/procedural-assets.js";
import { HERO_STATES, jumpClip, slideClip } from "./clips.js";
import { createLevel, GATE, moveFerries, safeIslandUnder, START } from "./level.js";
import { PlatformMover, RUN_SPEED } from "./mover.js";
import { textures } from "./textures.js";

const WIDTH = 960;
const HEIGHT = 540;
/** One pixel of the low-resolution picture covers this many canvas pixels: 320x180. */
const PIXEL = 3;
/** Height under which the robot has fallen off the islands. */
const ABYSS = -9;
/** How fast the camera turns when the robot runs to the side, in radians per second. */
const CAMERA_FOLLOW = 0.9;

const query = new URLSearchParams(location.search);
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    renderBackend: /** @type {any} */ (query.get("backend")) ?? "auto",
    dimension: "hybrid",
    fixedTimestep: 1 / 60,
    interpolate: true,
    antialias: "none",
    seed: 11,
});
game.useFullScreen("fit");

const { padAxis, padButton } = BrioInputMap;
game.useKeyboard();
game.useMouse();
game.useGamepad();
game.input
    .bind("left", "a", "ArrowLeft", padAxis(0, -1))
    .bind("right", "d", "ArrowRight", padAxis(0, 1))
    .bind("forward", "w", "ArrowUp", padAxis(1, -1))
    .bind("back", "s", "ArrowDown", padAxis(1, 1))
    .bind("jump", " ", padButton("south"))
    .bind("dash", "Shift", padButton("west"))
    .bind("turnLeft", "q", padAxis(2, -1))
    .bind("turnRight", "e", padAxis(2, 1))
    .bind("restart", "r", padButton("start"));

// -> ASSETS
const level = createLevel();

/** A material of the level. The shader snaps corners to a grid and blends texels as old consoles did. */
const look = (name, texture, color = "#ffffff", more = {}) =>
    new BrioMaterial(`mat_${name}`, {
        texture: textures[texture],
        color,
        shader: retro,
        shading: "vertex",
        parameters: { uGrid: [WIDTH / PIXEL, HEIGHT / PIXEL], uAffine: 0, uThreePoint: 1 },
        ...more,
    });

const robotUrl = URL.createObjectURL(new Blob([buildRobotGLB()], { type: "model/gltf-binary" }));
const robot = new BrioModel("mdl_robot", robotUrl, { format: "glb", shading: "vertex" });

const sounds = {
    jump: new BrioAudio(
        "aud_jump",
        synthWav({ duration: 0.16, frequency: (t) => 260 + t * 1500, volume: 0.25 }),
    ),
    walljump: new BrioAudio(
        "aud_walljump",
        synthWav({ duration: 0.18, frequency: (t) => 340 + t * 1700, volume: 0.25 }),
    ),
    dash: new BrioAudio(
        "aud_dash",
        synthWav({ duration: 0.2, frequency: () => 0, wave: "noise", volume: 0.16 }),
    ),
    land: new BrioAudio(
        "aud_land",
        synthWav({ duration: 0.09, frequency: (t) => 130 - t * 600, volume: 0.35 }),
    ),
    lamp: new BrioAudio(
        "aud_lamp",
        synthWav({ duration: 0.3, frequency: (t) => (t < 0.1 ? 784 : 1175), volume: 0.22 }),
    ),
    gate: new BrioAudio(
        "aud_gate",
        synthWav({
            duration: 1,
            frequency: (t) => [523, 659, 784, 1047][Math.min(3, Math.floor(t / 0.16))],
            volume: 0.3,
        }),
    ),
};

const puff = new BrioSprite(
    "spr_puff",
    svgSprite(16, 16, '<circle cx="8" cy="8" r="7" fill="#fff"/>'),
);

game.preload(() => [
    robot,
    retro,
    puff,
    ...Object.values(sounds),
    ...level.meshes,
    look("grass", "grass"),
    look("earth", "earth"),
    look("stone", "stone"),
    look("planks", "planks"),
    look("grooves", "grooves"),
    look("bark", "planks", "#9a7a66"),
    look("leaves", "grass", "#8fd0a0"),
    look("sea", "plain", "#e9a98f", { shading: "unlit" }),
    look("lamp", "plain", "#ffe08a", { emissive: "#ffb030", emissiveIntensity: 1 }),
    look("gate", "plain", "#5c6a9a", { emissive: "#1a2450" }),
]);

// -> LIGHT AND CAMERA
const sky = BrioEnvironment.gradient("env_dusk", {
    top: "#3c4a86",
    horizon: "#f3b08c",
    bottom: "#e39a84",
});
const sun = new BrioLight("light_sun", "directional", {
    color: "#ffe2c0",
    intensity: 1.5,
    direction: { x: -0.45, y: -1, z: -0.35 },
    castShadow: true,
    shadow: { size: 12, resolution: 1024 },
});
const ambient = new BrioLight("light_ambient", "hemisphere", {
    color: "#c4c8f0",
    groundColor: "#a06a70",
    intensity: 0.75,
});
const camera = new BrioCamera3D("cam_follow", {
    fov: Math.PI / 3.4,
    near: 0.1,
    far: 130,
    clearColor: "#f3b08c",
    fog: { mode: "linear", color: "#f0ac8c", near: 26, far: 110 },
});
camera.sky = sky;
camera.renderScale = 1 / PIXEL;
camera.upscale = "nearest";
camera.effects = [new BrioDither({ levels: 32, size: PIXEL })];

const sparks = new BrioParticleEmitter3D("fx_sparks", {
    sprite: "spr_puff",
    capacity: 64,
    autoPlay: false,
    lifetime: [0.35, 0.7],
    speed: [1.5, 3.5],
    size: [0.08, 0.2],
    colorOverLife: ["#fff2b0", "#ff9a30"],
    opacityOverLife: [1, 0],
    gravity: { x: 0, y: -5, z: 0 },
    blend: "additive",
});
const dust = new BrioParticleEmitter3D("fx_dust", {
    sprite: "spr_puff",
    capacity: 64,
    autoPlay: false,
    lifetime: [0.25, 0.5],
    speed: [0.6, 1.6],
    size: [0.14, 0.3],
    opacityOverLife: [0.7, 0],
    gravity: { x: 0, y: 1, z: 0 },
});

// -> GAME
const hud = new BrioText("txt_hud", "", {
    size: 17,
    color: "#fff4e2",
    strokeColor: "#2b2446",
    strokeWidth: 4,
});
/** Everything the rules of the game change. */
const state = { lamps: 0, falls: 0, time: 0, finished: false, home: { ...START } };
/** What the player asks for, in the directions of the world. */
const wish = { x: 0, z: 0 };
let hero;
let mover;
let machine;
let arm;

/** Plays `emitter` at the feet of the robot. */
function burst(emitter, count, height = 0.1) {
    const { x, y, z } = hero.transform.position;
    emitter.transform.position = { x, y: y + height, z };
    emitter.emit(count);
}

/** Puts the robot on the last island it stood on. */
function goHome() {
    hero.transform.position = { ...state.home };
    mover.stop();
}

game.load(() => {
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 16, y: 14 };
    ui.addObject(hud);

    robot.clips.set("Jump", jumpClip(robot.skeleton));
    robot.clips.set("Slide", slideClip(robot.skeleton));
    hero = robot.instantiate("obj_hero");
    hero.transform.position = { ...START };
    // A capsule slides along walls and edges, where the corners of a box would catch
    hero.addCollider3D("capsule", "solid", { x: -0.3, y: 0, z: -0.3 }, { x: 0.6, y: 1.7, z: 0.6 });
    machine = new BrioAnimationStateMachine(HERO_STATES, hero.animator);

    mover = new PlatformMover(hero, game.physics);
    mover.onAction = (name) => {
        sounds[name].play();
        burst(dust, name === "dash" ? 14 : 8, name === "dash" ? 0.8 : 0.1);
    };

    hero.onCollisionEnter((other) => {
        if (!level.lamps.includes(other)) return;
        other.transform.visibility = false;
        other.collision.enabled = false;
        state.lamps++;
        sounds.lamp.play();
        burst(sparks, 24, 1);
    });

    arm = new BrioThirdPersonControls(camera, hero, game.mouse, {
        physics: game.physics,
        distance: 6.5,
        pitch: 0.38,
        minPitch: -0.3,
        pivotOffset: { x: 0, y: 1.3, z: 0 },
    });
    return [camera, sun, ambient, ui, hud, hero, sparks, dust, ...level.objects];
});

game.fixedUpdate((updater, dt) => {
    // Floors first: the body then rides the one it stands on
    moveFerries(level.ferries, game.time);
    mover.step(dt, wish.x, wish.z, game.input.isDown("jump"));

    const at = hero.transform.position;
    const island = mover.body.isOnFloor ? safeIslandUnder(at) : undefined;
    if (island) state.home = { x: island.at[0], y: island.at[1], z: island.at[2] };
    if (at.y < ABYSS) {
        state.falls++;
        goHome();
    }
    const reachesGate = Math.abs(at.x - GATE.x) < 1.6 && Math.abs(at.z - GATE.z) < 0.6;
    if (!state.finished && reachesGate && at.y > GATE.y - 0.5) {
        state.finished = true;
        level.gateLight.transform.visibility = false;
        sounds.gate.play();
        burst(sparks, 40, 1.5);
    }
});

game.update((updater, dt) => {
    const { input } = game;
    if (input.isPressed("jump")) mover.pressJump();
    if (input.isPressed("dash")) mover.pressDash();
    if (input.isPressed("restart")) goHome();

    // From the stick to the world: up is away from the camera
    let x = input.axis("left", "right");
    let z = input.axis("back", "forward");
    const length = Math.hypot(x, z);
    if (length > 1) {
        x /= length;
        z /= length;
    }
    wish.x = arm.right.x * x + arm.forward.x * z;
    wish.z = arm.right.z * x + arm.forward.z * z;

    // Running to the side turns the camera a little, so the way ahead comes into view without touching it
    arm.rotate((input.axis("turnRight", "turnLeft") * 2.4 - x * CAMERA_FOLLOW) * dt, 0);

    hero.transform.rotation = { x: 0, y: mover.heading, z: 0 };
    machine
        .set("speed", mover.speed)
        .set("grounded", mover.body.isOnFloor)
        .set("sliding", mover.sliding)
        .update(dt);
    // The steps of the run follow the real speed
    hero.animator.speed =
        machine.state === "run" ? Math.max(0.6, mover.speed / RUN_SPEED) * 1.25 : 1;
    arm.update(dt);

    for (let i = 0; i < level.lamps.length; i++) {
        const { transform } = level.lamps[i];
        const size = 1 + 0.12 * Math.sin(game.time * 4 + i);
        transform.scale = { x: size, y: size, z: size };
        transform.rotation = { x: 0, y: game.time * 1.5 + i, z: 0 };
    }

    if (!state.finished) state.time += dt;
    hud.text = state.finished
        ? `The gate is open.   Lamps ${state.lamps}/${level.lamps.length}   ` +
          `Time ${state.time.toFixed(1)} s   Falls ${state.falls}`
        : `Lamps ${state.lamps}/${level.lamps.length}   ${state.time.toFixed(1)} s\n` +
          "WASD: run   Space: jump (again on a wall)   Shift: dash   Q / E or right drag: camera   R: back";
});

window.brioGame = game;
window.isles = { state, level, hero: () => hero, mover: () => mover, arm: () => arm };
