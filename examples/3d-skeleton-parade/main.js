// Skeleton Parade: a character with bones, loaded from glTF, walks among dancing copies of itself.
// Shows: BrioModel with a skeleton and clips, BrioAnimator cross-fades between idle, walk and run, a masked layer that
// waves one arm on top of any motion, clip events for footsteps, postPose to look at the camera, an object attached to a
// hand, skinned shadows, and a crowd drawn with instancing while every dancer keeps its own pose.
import {
    BrioGame,
    BrioLayer,
    BrioText,
    BrioMesh,
    BrioMaterial,
    BrioModel,
    BrioObject3D,
    BrioCamera3D,
    BrioLight,
} from "../../dist/index.js";
import { buildRobotGLB } from "./robot-glb.js";

const WIDTH = 960;
const HEIGHT = 540;
const WALK_SPEED = 1.45;
const RUN_SPEED = 4.3;
const MARKS = 14;

const query = new URLSearchParams(location.search);
const DANCERS = Math.min(200, Number(query.get("dancers") ?? 24));
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    dimension: "hybrid",
    fixedTimestep: 1 / 60,
    seed: 3,
    renderBackend: query.get("backend") ?? "auto",
});
game.useFullScreen("fit");
game.useKeyboard();
game.useMouse();
game.input
    .bind("left", "a", "ArrowLeft")
    .bind("right", "d", "ArrowRight")
    .bind("forward", "w", "ArrowUp")
    .bind("back", "s", "ArrowDown")
    .bind("run", "Shift", " ")
    .bind("wave", "e")
    .bind("slow", "t")
    .bind("crowd", "c");

// -> ASSETS: the character goes through the GLB loader like any file from a modelling program
const robotUrl = URL.createObjectURL(new Blob([buildRobotGLB()], { type: "model/gltf-binary" }));
const robot = new BrioModel("mdl_robot", robotUrl, { format: "glb" });
const standard = (name, color, roughness, metalness = 0) =>
    new BrioMaterial(name, { shading: "standard", color, roughness, metalness });
game.preload(() => [
    robot,
    BrioMesh.createPlane("mesh_ground", 60, 60, 30),
    BrioMesh.createCylinder("mesh_stage", 9.2, 9.6, 0.3, 64),
    BrioMesh.createCylinder("mesh_ring", 6.35, 6.35, 0.02, 64),
    BrioMesh.createCylinder("mesh_mark", 0.13, 0.13, 0.012, 16),
    BrioMesh.createCylinder("mesh_pole", 0.022, 0.022, 1.15, 10),
    BrioMesh.createSphere("mesh_ball", 1, 18),
    BrioMesh.createBox("mesh_flag", 0.5, 0.32, 0.02),
    BrioMesh.createCylinder("mesh_pillar", 0.35, 0.45, 3.4, 20),
    standard("mat_ground", "#2a3350", 0.95),
    standard("mat_stage", "#4d5a80", 0.8),
    standard("mat_ring", "#5d6c99", 0.7),
    standard("mat_pole", "#d9dde6", 0.35, 0.8),
    standard("mat_flag", "#f2c14e", 0.7),
    standard("mat_pillar", "#6b769c", 0.8),
    new BrioMaterial("mat_mark", { shading: "unlit", color: "#7df5e6" }),
    new BrioMaterial("mat_lamp", {
        shading: "unlit",
        color: "#ffe2a8",
        emissive: "#ffb35c",
        emissiveIntensity: 1.5,
    }),
]);

// -> LIGHTS AND CAMERA
const sun = new BrioLight("light_sun", "directional", {
    color: "#fff0d8",
    intensity: 1.7,
    direction: { x: -0.55, y: -1, z: -0.5 },
    castShadow: true,
    shadow: { size: 12, resolution: 2048 },
});
const sky = new BrioLight("light_sky", "hemisphere", {
    color: "#aebadb",
    groundColor: "#2e2a3a",
    intensity: 0.55,
});
const camera = new BrioCamera3D("cam_parade", {
    fov: Math.PI / 4,
    near: 0.1,
    far: 90,
    clearColor: "#1a2140",
    toneMapping: "neutral",
    fog: { mode: "linear", color: "#1a2140", near: 18, far: 46 },
});

// -> SCENE
const hud = new BrioText("txt_hud", "", {
    size: 15,
    color: "#eef2ff",
    strokeColor: "#141a33",
    strokeWidth: 4,
});
const hero = {
    object: undefined,
    animator: undefined,
    heading: 0,
    speed: 0,
    x: 0,
    z: 2.5,
    wave: 0,
};
const dancers = [];
const marks = [];
let nextMark = 0;
let steps = 0;

/** Leaves a glowing print under a foot: called by the clip, at the frame the foot lands. */
function footstep(event) {
    const side = event.name === "step.L" ? 1 : -1;
    const mark = marks[nextMark];
    nextMark = (nextMark + 1) % marks.length;
    mark.object.transform.position = {
        x: hero.x + Math.cos(hero.heading) * side * 0.12,
        y: 0.012,
        z: hero.z - Math.sin(hero.heading) * side * 0.12,
    };
    mark.age = 0;
    steps++;
}

game.load(() => {
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 14, y: 12 };
    ui.addObject(hud);

    const props = [];
    const add = (name, mesh, material, x, y, z) => {
        const object = new BrioObject3D(name, mesh, material);
        object.transform.position = { x, y, z };
        props.push(object);
        return object;
    };
    add("obj_ground", "mesh_ground", "mat_ground", 0, -0.31, 0);
    add("obj_stage", "mesh_stage", "mat_stage", 0, -0.16, 0);
    add("obj_ring", "mesh_ring", "mat_ring", 0, -0.003, 0).castShadow = false;
    for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const [x, z] = [Math.cos(a) * 11.4, Math.sin(a) * 11.4];
        add(`obj_pillar_${i}`, "mesh_pillar", "mat_pillar", x, 1.4, z);
        const lamp = add(`obj_lamp_${i}`, "mesh_ball", "mat_lamp", x, 3.35, z);
        lamp.transform.scale = { x: 0.32, y: 0.32, z: 0.32 };
        lamp.castShadow = false;
    }
    for (let i = 0; i < MARKS; i++) {
        const object = add(`obj_mark_${i}`, "mesh_mark", "mat_mark", 0, -1, 0);
        object.castShadow = false;
        marks.push({ object, age: 10 });
    }

    // Events are part of the clip: every animator that plays it hears them
    robot.clips.get("Walk")?.addEvent(0.25, "step.L").addEvent(0.75, "step.R");
    robot.clips.get("Run")?.addEvent(0.15, "step.L").addEvent(0.46, "step.R");

    // The hero: a base layer that follows the speed, and an arm layer that waves on top of it
    hero.object = robot.instantiate("obj_hero");
    hero.animator = hero.object.animator;
    hero.animator.play("Idle");
    hero.animator.addLayer("arm", { weight: 0, mask: hero.animator.boneMask("UpperArm.L") });
    hero.animator.play("Wave", { layer: "arm" });
    hero.animator.onEvent("step.L", footstep);
    hero.animator.onEvent("step.R", footstep);
    const head = hero.animator.skeleton.boneIndex("Head");
    hero.animator.postPose((pose) => {
        // Turn the head toward the camera, as far as a neck allows
        const eye = camera.position;
        const toCamera = Math.atan2(eye.x - hero.x, eye.z - hero.z) - hero.heading;
        const yaw = Math.atan2(Math.sin(toCamera), Math.cos(toCamera));
        const turn = Math.abs(yaw) > 2.2 ? 0 : Math.max(-0.9, Math.min(0.9, yaw));
        hero.look = (hero.look ?? 0) + (turn - (hero.look ?? 0)) * 0.08;
        pose.rotate(head, 0, Math.sin(hero.look / 2), 0, Math.cos(hero.look / 2));
    });

    // A banner in the right hand: the grip follows the bone, the pole and flag are its parts
    const grip = new BrioObject3D("obj_grip");
    const pole = new BrioObject3D("obj_pole", "mesh_pole", "mat_pole");
    pole.transform.position = { x: 0, y: 0.05, z: 0.32 };
    pole.transform.rotation = { x: Math.PI / 2 - 0.35, y: 0, z: 0 };
    const flag = new BrioObject3D("obj_flag", "mesh_flag", "mat_flag");
    flag.transform.position = { x: -0.26, y: 0.4, z: 0 };
    pole.addChild(flag);
    grip.addChild(pole);
    hero.animator.attach(grip, "Hand.R");

    for (let i = 0; i < DANCERS; i++) {
        const ring = i % 2;
        const a = (i / DANCERS) * Math.PI * 2;
        const radius = 7 + ring * 1.35;
        const object = robot.instantiate(`obj_dancer_${i}`);
        object.transform.position = { x: Math.sin(a) * radius, y: 0, z: Math.cos(a) * radius };
        object.transform.rotation = { x: 0, y: a + Math.PI, z: 0 };
        object.animator.play("Dance", { time: (i * 0.37) % 1.6, speed: 0.9 + (i % 5) * 0.05 });
        dancers.push(object);
    }
    return [camera, sun, sky, ui, hud, ...props, hero.object, ...dancers];
});

// -> CONTROL: the keyboard, or a tour of every motion until a key is pressed
let yaw = 0.5;
let pitch = 0.3;
let distance = 5;
let driven = false;
let slow = false;

/** Speed and heading wanted by the tour: walk, run, stop and wave. */
function tour(time) {
    const t = time % 15;
    const radius = Math.hypot(hero.x, hero.z);
    // Around the ring, steering back to it when too close or too far from the center
    const heading = Math.atan2(hero.x, hero.z) + Math.PI / 2 + (radius - 4.2) * 0.5;
    if (t < 4.5) return { speed: WALK_SPEED, heading, wave: t > 2 && t < 4 };
    if (t < 10) return { speed: RUN_SPEED, heading, wave: false };
    if (t < 11.5) return { speed: WALK_SPEED, heading, wave: false };
    return { speed: 0, heading: hero.heading, wave: t > 12 && t < 14.4 };
}

function control() {
    const input = game.input;
    const x = input.axis("left", "right");
    const z = input.axis("forward", "back");
    if (x !== 0 || z !== 0 || input.isDown("wave")) driven = true;
    if (!driven) return tour(game.time);
    const speed = x === 0 && z === 0 ? 0 : input.isDown("run") ? RUN_SPEED : WALK_SPEED;
    // Up on the keyboard is away from the camera
    const heading = speed === 0 ? hero.heading : Math.atan2(x, z) + yaw;
    return { speed, heading, wave: input.isDown("wave") };
}

const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

game.update((updater, frame) => {
    const input = game.input;
    if (input.isPressed("slow")) slow = !slow;
    if (input.isPressed("crowd")) {
        for (const dancer of dancers) dancer.transform.visibility = !dancer.transform.visibility;
    }
    const dt = slow ? frame * 0.2 : frame;
    const want = control();
    hero.speed += (want.speed - hero.speed) * Math.min(1, dt * 6);
    hero.heading += wrap(want.heading - hero.heading) * Math.min(1, dt * 8);
    hero.x += Math.sin(hero.heading) * hero.speed * dt;
    hero.z += Math.cos(hero.heading) * hero.speed * dt;
    const radius = Math.hypot(hero.x, hero.z);
    if (radius > 5.9) {
        hero.x *= 5.9 / radius;
        hero.z *= 5.9 / radius;
    }
    hero.object.transform.position = { x: hero.x, y: 0, z: hero.z };
    hero.object.transform.rotation = { x: 0, y: hero.heading, z: 0 };

    // Same clip again is a no-op, so the state can be asked for on every frame
    const clip = want.speed === 0 ? "Idle" : want.speed > 2 ? "Run" : "Walk";
    hero.animator.crossFade(clip, 0.25);
    hero.wave += ((want.wave ? 1 : 0) - hero.wave) * Math.min(1, dt * 9);
    hero.animator.setLayerWeight("arm", hero.wave);
    const rate = slow ? 0.2 : 1;
    hero.animator.speed = rate;
    for (const dancer of dancers) dancer.animator.speed = rate;

    for (const mark of marks) {
        mark.age += dt;
        const size = Math.max(0.001, 1 - mark.age / 1.6);
        mark.object.transform.scale = { x: size, y: 1, z: size };
        mark.object.transform.visibility = mark.age < 1.6;
    }

    if (game.mouse.isDown("left")) {
        yaw -= game.mouse.delta.x * 0.006;
        pitch = Math.min(1.3, Math.max(0.06, pitch + game.mouse.delta.y * 0.006));
    } else if (!driven) yaw += frame * 0.12;
    distance = Math.min(16, Math.max(2.4, distance + game.mouse.wheelDelta * 0.01));
    camera.target = { x: hero.x, y: 0.95, z: hero.z };
    camera.position = {
        x: hero.x + Math.sin(yaw) * Math.cos(pitch) * distance,
        y: 0.95 + Math.sin(pitch) * distance,
        z: hero.z + Math.cos(yaw) * Math.cos(pitch) * distance,
    };

    const stats = game.renderStats;
    hud.text =
        `Skeleton Parade   ${game.renderBackend?.backendType ?? "starting"}   ${dancers.length + 1} skeletons of ` +
        `${hero.animator.skeleton.boneCount} bones   ${stats.drawCalls3D} draw calls   ` +
        `${Math.round(stats.triangles3D / 1000)}k triangles\n` +
        `clip: ${clip}${hero.wave > 0.5 ? " + Wave (arm layer)" : ""}   footsteps: ${steps}` +
        `${slow ? "   slow motion" : ""}${driven ? "" : "   tour"}\n` +
        "WASD: walk   Shift: run   E: wave   T: slow motion   C: crowd   Drag / wheel: camera";
});

window.brioGame = game;
window.parade = { hero, dancers, steps: () => steps };
