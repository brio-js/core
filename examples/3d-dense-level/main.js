// Night Post: a walk through a covered market at night, with a letter for each of its six letterboxes.
// Shows how a dense level stays cheap. Only the districts near the visitor are loaded (`BrioScene`, additive loading), only
// the rooms in sight are drawn (`BrioSectors`), the thousands of stones, pots and lanterns of a room are a few instanced
// meshes with levels of detail (`BrioInstancedMesh`, `BrioLOD`), every stall has a point light and each part of a mesh takes
// the strongest ones, and every stall has a sound but only the loudest play (`BrioAudioMixer.voiceBudget`).
//
// layout.js    the measures of the street
// kit.js       the parts everything is made of
// styles.js    the three districts as data
// district.js  builds a district as a scene
// street.js    which districts are loaded, and the gates between them
// CONTENT.md   where the content comes from
import {
    BrioAudio,
    BrioAudioMixer,
    BrioBloom,
    BrioCamera3D,
    BrioCharacterBody3D,
    BrioFirstPersonControls,
    BrioGame,
    BrioInputMap,
    BrioLayer,
    BrioLight,
    BrioMaterial,
    BrioObject3D,
    BrioScene,
    BrioText,
} from "../../dist/index.js";
import { synthWav } from "../shared/procedural-assets.js";
import { markDelivered } from "./district.js";
import { kit } from "./kit.js";
import { LETTER_ROOMS, letterboxAt } from "./layout.js";
import { Street } from "./street.js";
import { STYLES } from "./styles.js";

const WIDTH = 960;
const HEIGHT = 540;
const WALK_SPEED = 5;
const ACCELERATION = 40;
const TURN_SPEED = 2.4;
/** How near a letterbox one must be to put the letter in. */
const REACH = 2.2;
/** Sounds that play at once. The market has far more, and the quietest ones wait for their turn. */
const VOICES = 8;

const query = new URLSearchParams(location.search);
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    renderBackend: /** @type {any} */ (query.get("backend")) ?? "auto",
    dimension: "hybrid",
    fixedTimestep: 1 / 60,
    interpolate: true,
    seed: 5,
});
game.useFullScreen("fit");
BrioAudioMixer.voiceBudget = VOICES;
const detail = { enabled: true };
game.rendering.lod = detail;

const { padAxis } = BrioInputMap;
game.useKeyboard();
game.useMouse();
game.useGamepad();
game.input
    .bind("left", "a", padAxis(0, -1))
    .bind("right", "d", padAxis(0, 1))
    .bind("forward", "w", "ArrowUp", padAxis(1, -1))
    .bind("back", "s", "ArrowDown", padAxis(1, 1))
    .bind("turnLeft", "q", "ArrowLeft", padAxis(2, -1))
    .bind("turnRight", "e", "ArrowRight", padAxis(2, 1))
    .bind("sectors", "x")
    .bind("detail", "l");

// -> THE STREET: the scene that stays, with the visitor, the gates and what the districts share
const state = { time: 0, finished: false };
const letters = STYLES.flatMap((_, district) =>
    LETTER_ROOMS.map((room) => ({
        district,
        name: `letterbox_${district}_${room}`,
        at: letterboxAt(district, room),
    })),
);
const camera = new BrioCamera3D("cam_eyes", {
    fov: 1.15,
    near: 0.08,
    far: 70,
    position: { x: 1.4, y: 1.6, z: 2.8 },
    target: { x: 6, y: 1.5, z: 1.6 },
    clearColor: "#0b0d14",
    toneMapping: "neutral",
    effects: [new BrioBloom({ intensity: 0.9 })],
});
const hud = new BrioText("txt_hud", "", {
    size: 15,
    color: "#ffffff",
    strokeColor: "#0b0d14",
    strokeWidth: 4,
});
const ding = new BrioAudio(
    "aud_ding",
    synthWav({ duration: 0.9, frequency: (t) => (t < 0.18 ? 880 : 1320), volume: 0.3 }),
    { priority: 1 },
);
const visitor = new BrioObject3D("obj_visitor");
let body;
let eyes;

const streetScene = new BrioScene("street");
streetScene.preload(() => [
    ...kit(),
    ding,
    new BrioMaterial("mat_gate", {
        shading: "standard",
        color: "#7b2f2a",
        roughness: 0.5,
    }),
    new BrioMaterial("mat_gatehouse", { shading: "standard", color: "#6a625c", roughness: 0.9 }),
    new BrioMaterial("mat_letterbox", { shading: "standard", color: "#c0392b", roughness: 0.4 }),
    new BrioMaterial("mat_waiting", { shading: "unlit", color: "#ffd75e" }),
    new BrioMaterial("mat_delivered", { shading: "unlit", color: "#59d98a" }),
]);
game.addScene(streetScene);
const street = new Street(game);
streetScene.load(() => {
    visitor.transform.position = { x: 1.4, y: 0.05, z: 2.8 };
    visitor.addCollider3D(
        "capsule",
        "solid",
        { x: -0.3, y: 0, z: -0.3 },
        { x: 0.6, y: 1.75, z: 0.6 },
    );
    body = new BrioCharacterBody3D(visitor, game.physics, { stepHeight: 0.3, floorSnap: 0.2 });
    eyes = new BrioFirstPersonControls(camera, game.mouse, { object: visitor });

    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 14, y: 12 };
    ui.addObject(hud);
    const night = new BrioLight("light_night", "hemisphere", {
        color: "#8c9bc4",
        groundColor: "#3a332e",
        intensity: 0.5,
    });
    return [camera, night, ui, hud, visitor, ...street.build()];
});
game.canvas.addEventListener("click", () => eyes?.lock());

// -> SOUNDS: each stall starts to sound when its district opens, and stops when it closes
for (const scene of street.districts) {
    const objects = scene.objects3D;
    const voices = [];
    scene.onUpdate(() => {
        if (voices.length > 0) return;
        for (const object of objects.values()) {
            if (!object.noise) continue;
            voices.push(
                game.audio.playOn(object, object.noise.name, {
                    loop: true,
                    refDistance: 1.2,
                    maxDistance: 16,
                    occlusion: true,
                }),
            );
        }
    });
}

// -> THE VISITOR
const wish = { x: 0, z: 0 };
const approach = (value, target, most) =>
    value < target ? Math.min(target, value + most) : Math.max(target, value - most);

/** Puts the letter in a letterbox that is near and still waits for it. */
function deliver(at) {
    for (const letter of letters) {
        if (street.delivered.has(letter.name)) continue;
        if (Math.hypot(at.x - letter.at.x, at.z - letter.at.z) > REACH) continue;
        const scene = street.districts[letter.district];
        street.delivered.add(letter.name);
        markDelivered(
            scene.objects3D.get(`${letter.name}_flag`),
            scene.lights.get(`${letter.name}_light`),
        );
        game.audio.playAt(ding, { x: letter.at.x, y: 1.4, z: letter.at.z });
        state.finished = street.delivered.size === letters.length;
    }
}

game.fixedUpdate((updater, dt) => {
    if (!body) return;
    const v = body.velocity;
    v.x = approach(v.x, wish.x * WALK_SPEED, ACCELERATION * dt);
    v.z = approach(v.z, wish.z * WALK_SPEED, ACCELERATION * dt);
    v.y = body.isOnFloor ? 0 : v.y - 20 * dt;
    // The first district may still be on its way, and the floor with it
    if (street.isOpen(street.current)) body.moveAndSlide(dt);
    const at = visitor.transform.position;
    street.step(dt, at.x);
    deliver(at);
});

game.update((updater, dt) => {
    if (!eyes) return;
    const { input, renderStats } = game;
    eyes.look(input.axis("turnRight", "turnLeft") * TURN_SPEED * dt, 0);
    let x = input.axis("left", "right");
    let z = input.axis("back", "forward");
    const length = Math.hypot(x, z);
    if (length > 1) {
        x /= length;
        z /= length;
    }
    wish.x = eyes.right.x * x + eyes.forward.x * z;
    wish.z = eyes.right.z * x + eyes.forward.z * z;
    eyes.update(dt);

    if (input.isPressed("sectors")) {
        for (const { sectors } of street.districts) sectors.enabled = !sectors.enabled;
    }
    if (input.isPressed("detail")) detail.enabled = !detail.enabled;

    if (!state.finished) state.time += dt;
    const { real, virtual } = BrioAudioMixer.voiceStats;
    const lights = game.scenes.open.reduce((sum, scene) => sum + scene.lights.size, 0);
    const title = state.finished ? "Every letter has arrived" : STYLES[street.current].title;
    hud.text =
        `${title}   Letters ${street.delivered.size}/${letters.length}   ${state.time.toFixed(1)} s\n` +
        "WASD: walk   Mouse (click) or Q / E: look   X: sectors   L: detail\n" +
        `${renderStats.instances3D} copies in ${renderStats.drawCalls3D} draws, ` +
        `${Math.round(renderStats.triangles3D / 1000)}k triangles   ${lights} lights   ` +
        `Sounds ${real} (${virtual} wait)`;
});

// For the console and the tests
window.brioGame = game;
window.market = { state, street, letters, visitor, eyes: () => eyes };
