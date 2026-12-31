// Skeleton Parade: a character with bones, loaded from glTF, walks among dancing copies of itself.
// Shows: BrioModel with a skeleton and clips, a BrioAnimationStateMachine that chooses between idle, walk, run and jump, a
// clip written in code (the jump), a masked layer that waves one arm on top of any motion, clip events for footsteps, postPose to look at the camera, an object attached to a
// hand, skinned shadows, and a crowd drawn with instancing while every dancer keeps its own pose.
import {
    BrioAnimationClip,
    BrioAnimationStateMachine,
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
const JUMP_SPEED = 3.4;
const GRAVITY = 9.8;

/** The motions of the hero: the game sets the parameters, and never starts a clip itself. */
const HERO_STATES = {
    initial: "idle",
    parameters: { speed: 0, grounded: true },
    states: {
        idle: { clip: "Idle" },
        walk: { clip: "Walk" },
        run: { clip: "Run" },
        jump: { clip: "Jump", loop: false },
    },
    transitions: [
        { from: "*", to: "jump", when: { grounded: false }, duration: 0.1, priority: 1 },
        { from: ["walk", "run"], to: "idle", when: { speed: 0 }, duration: 0.25 },
        {
            from: ["idle", "run"],
            to: "walk",
            when: { speed: { above: 0, below: 2 } },
            duration: 0.25,
        },
        { from: ["idle", "walk"], to: "run", when: { speed: { above: 2 } }, duration: 0.25 },
        { from: "jump", to: "run", when: { grounded: true, speed: { above: 2 } }, duration: 0.15 },
        { from: "jump", to: "idle", when: { grounded: true }, duration: 0.2 },
    ],
};

/** A jump, written in code: the knees come up and the arms go out, then everything stretches for the landing. */
function jumpClip(skeleton) {
    const bend = (angle) => [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];
    const swing = (angle) => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];
    const times = [0, 0.3, 0.7];
    const clip = new BrioAnimationClip("Jump", { skeleton, loop: false });
    clip.rotation("Spine", times, [0.2, 0.25, 0.1].map(bend));
    clip.rotation("Thigh.L", times, [-0.3, -1.2, -0.3].map(bend));
    clip.rotation("Shin.L", times, [0.5, 1.5, 0.3].map(bend));
    clip.rotation("Thigh.R", times, [0.2, -0.5, -0.1].map(bend));
    clip.rotation("Shin.R", times, [0.4, 1.2, 0.2].map(bend));
    clip.rotation("UpperArm.L", times, [0.3, 1.1, 0.6].map(swing));
    clip.rotation("LowerArm.L", times, [-0.4, -0.5, -0.3].map(bend));
    return clip;
}

const query = new URLSearchParams(location.search);
const DANCERS = Math.min(200, Number(query.get("dancers") ?? 24));
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    renderBackend: query.get("backend") ?? "auto",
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
    .bind("run", "Shift")
    .bind("jump", " ")
    .bind("wave", "e")
    .bind("slow", "t")
    .bind("crowd", "c");

// -> ASSETS: the character goes through the GLB loader like any file from a modelling program
const robotUrl = URL.createObjectURL(new Blob([buildRobotGLB()], { type: "model/gltf-binary" }));
const robot = new BrioModel("mdl_robot", robotUrl, { format: "glb" });
/**
 * A ring of ground between two radii, `drop` lower at the outer one. The floor is made of rings that never overlap, in
 * small triangles, so the software renderer (which sorts triangles) keeps the characters in front of it.
 */
function ring(name, inner, outer, drop = 0) {
    const [steps, sides] = [Math.ceil((outer - inner) * 2), 72];
    const positions = [];
    const indices = [];
    for (let r = 0; r <= steps; r++) {
        for (let s = 0; s < sides; s++) {
            const a = (s / sides) * Math.PI * 2;
            const at = inner + (r / steps) * (outer - inner);
            positions.push(Math.cos(a) * at, (-drop * r) / steps, Math.sin(a) * at);
            if (r === steps) continue;
            const [i, j] = [r * sides + s, r * sides + ((s + 1) % sides)];
            indices.push(i, j, i + sides, j, j + sides, i + sides);
        }
    }
    const normals = positions.map((_, i) => (i % 3 === 1 ? 1 : 0));
    return new BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array((positions.length / 3) * 2),
        new Uint16Array(indices),
    );
}

const standard = (name, color, roughness, metalness = 0) =>
    new BrioMaterial(name, { shading: "standard", color, roughness, metalness });
game.preload(() => [
    robot,
    ring("mesh_floor", 0, 6.6),
    ring("mesh_stage", 6.6, 10.2),
    ring("mesh_step", 10.2, 10.5, 0.3),
    ring("mesh_ground", 10.5, 40),
    BrioMesh.createCylinder("mesh_mark", 0.13, 0.13, 0.012, 16),
    BrioMesh.createCylinder("mesh_pole", 0.02, 0.02, 1.5, 10),
    BrioMesh.createSphere("mesh_ball", 1, 18),
    BrioMesh.createBox("mesh_flag", 0.5, 0.32, 0.02),
    BrioMesh.createCylinder("mesh_pillar", 0.35, 0.45, 3.4, 20),
    standard("mat_ground", "#1f2740", 0.95),
    standard("mat_stage", "#343d5c", 0.8),
    standard("mat_floor", "#4a557c", 0.7),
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
    machine: undefined,
    heading: 0,
    speed: 0,
    y: 0,
    rise: 0,
    x: 0,
    z: 3,
    wave: 0,
};
const dancers = [];
const marks = [];
/** Points of the skeleton other things follow: the soles, found with parts of objects attached to the feet. */
const soles = {
    "step.L": new BrioObject3D("obj_sole_l"),
    "step.R": new BrioObject3D("obj_sole_r"),
};
let nextMark = 0;
let steps = 0;

/** Leaves a glowing print under a foot: called by the clip, at the frame the foot lands. */
function footstep(event) {
    const at = soles[event.name].children[0].transform.worldPosition;
    const mark = marks[nextMark];
    nextMark = (nextMark + 1) % marks.length;
    mark.object.transform.position = { x: at.x, y: 0.014, z: at.z };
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
    add("obj_ground", "mesh_ground", "mat_ground", 0, -0.3, 0);
    add("obj_floor", "mesh_floor", "mat_floor", 0, 0, 0).castShadow = false;
    add("obj_stage", "mesh_stage", "mat_stage", 0, 0, 0).castShadow = false;
    add("obj_step", "mesh_step", "mat_stage", 0, 0, 0).castShadow = false;
    for (let i = 0; i < 10; i++) {
        const a = (i / 10) * Math.PI * 2;
        const [x, z] = [Math.cos(a) * 12.4, Math.sin(a) * 12.4];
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
    robot.clips.get("Run")?.addEvent(0.28, "step.L").addEvent(0.59, "step.R");

    robot.clips.set("Jump", jumpClip(robot.skeleton));

    // The hero: a base layer led by the state machine, and an arm layer that waves on top of it
    hero.object = robot.instantiate("obj_hero");
    hero.animator = hero.object.animator;
    hero.machine = new BrioAnimationStateMachine(HERO_STATES, hero.animator);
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

    for (const sole of Object.values(soles)) {
        const inner = new BrioObject3D(`${sole.name}_point`);
        inner.transform.position = { x: 0, y: -0.08, z: 0.05 };
        sole.addChild(inner);
    }
    hero.animator.attach(soles["step.L"], "Foot.L");
    hero.animator.attach(soles["step.R"], "Foot.R");

    // A banner in the right hand, which a second masked layer keeps in front of the body in every clip: the grip
    // follows the bone, the pole and flag are its parts
    hero.animator.addLayer("carry", { mask: hero.animator.boneMask("UpperArm.R") });
    hero.animator.play("Carry", { layer: "carry" });
    const grip = new BrioObject3D("obj_grip");
    const pole = new BrioObject3D("obj_pole", "mesh_pole", "mat_pole");
    pole.transform.position = { x: 0, y: -0.04, z: 0.42 };
    pole.transform.rotation = { x: Math.PI / 2, y: 0, z: 0 };
    const flag = new BrioObject3D("obj_flag", "mesh_flag", "mat_flag");
    flag.transform.position = { x: -0.26, y: 0.58, z: 0 };
    pole.addChild(flag);
    grip.addChild(pole);
    hero.animator.attach(grip, "Hand.R");

    for (let i = 0; i < DANCERS; i++) {
        const ring = i % 2;
        const a = (i / DANCERS) * Math.PI * 2;
        const radius = 8 + ring * 1.4;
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
let distance = 4.6;
let driven = false;
let slow = false;

/** Speed and heading wanted by the tour: walk, run, stop and wave. */
function tour(time) {
    const t = time % 15;
    const radius = Math.hypot(hero.x, hero.z);
    // Around the ring, steering back to it when too close or too far from the center
    const heading = Math.atan2(hero.x, hero.z) + Math.PI / 2 + (radius - 3) * 0.5;
    if (t < 4.5) return { speed: WALK_SPEED, heading, wave: t > 2 && t < 4 };
    if (t < 10) return { speed: RUN_SPEED, heading, wave: false };
    if (t < 11.5) return { speed: WALK_SPEED, heading, wave: false };
    // The end of the tour greets the camera
    return { speed: 0, heading: yaw - 0.3, wave: t > 12 && t < 14.4 };
}

function control() {
    const input = game.input;
    const x = input.axis("left", "right");
    const z = input.axis("forward", "back");
    if (x !== 0 || z !== 0 || input.isDown("wave") || input.isPressed("jump")) driven = true;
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
    if (hero.y === 0 && input.isPressed("jump")) hero.rise = JUMP_SPEED;
    hero.y = Math.max(0, hero.y + hero.rise * dt);
    hero.rise = hero.y > 0 ? hero.rise - GRAVITY * dt : 0;
    hero.object.transform.position = { x: hero.x, y: hero.y, z: hero.z };
    hero.object.transform.rotation = { x: 0, y: hero.heading, z: 0 };

    // Updated here and not by game.systems, so slow motion slows it too
    hero.machine
        .set("speed", want.speed)
        .set("grounded", hero.y === 0)
        .update(dt);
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
        `clip: ${hero.animator.current()}${hero.wave > 0.5 ? " + Wave (arm layer)" : ""}   footsteps: ${steps}` +
        `${slow ? "   slow motion" : ""}${driven ? "" : "   tour"}\n` +
        "WASD: walk   Shift: run   Space: jump   E: wave   T: slow motion   C: crowd   Drag / wheel: camera";
});

window.brioGame = game;
window.parade = { hero, dancers, steps: () => steps };
