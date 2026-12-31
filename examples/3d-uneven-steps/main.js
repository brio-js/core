// Uneven Steps: a robot walks around a ring of blocks of different heights and slopes, and its feet land on them.
// Shows: the solvers of "@brio-js/core/procedural" on top of an ordinary walk clip. BrioTwoBoneIK puts each foot on the
// block under it and tilts it with the slope, BrioLookAt makes the head follow a light, BrioSpringBones swings the
// antenna, and a BrioSpring moves the body up and down with the ground.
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
    BrioSpring,
} from "../../dist/index.js";
import { BrioLookAt, BrioSpringBones, BrioTwoBoneIK } from "../../dist/animation/procedural.js";
import { buildRobotGLB } from "../3d-skeleton-parade/robot-glb.js";

const RADIUS = 4;
const BLOCKS = 20;
const ARC = (Math.PI * 2) / BLOCKS;
/** Ground covered by one second of the walk clip. */
const WALK_SPEED = 1.45;

const query = new URLSearchParams(location.search);
const game = new BrioGame({
    width: 960,
    height: 540,
    container: document.getElementById("game"),
    renderBackend: query.get("backend") ?? "auto",
    dimension: "hybrid",
    seed: 5,
});
game.useFullScreen("fit");
game.useKeyboard();
game.useMouse();
game.input.bind("feet", "1").bind("look", "2").bind("antenna", "3").bind("stop", " ");

// -> GROUND: height in the middle of each block, and how much it rises per unit walked
const blocks = Array.from({ length: BLOCKS }, () => ({
    height: game.random.float(0, 0.34),
    slope: game.random.pick([0, 0, -0.3, 0.3, 0.18]),
}));

/** Block under a point of the ring, and how far the point is from its middle, along the walk. */
function blockAt(x, z) {
    const angle = Math.atan2(x, z);
    const turn = angle < 0 ? angle + Math.PI * 2 : angle;
    const index = Math.floor(turn / ARC) % BLOCKS;
    return { block: blocks[index], middle: (index + 0.5) * ARC, from: turn - (index + 0.5) * ARC };
}

/** Height of the ground at a point, and the direction it faces. */
function groundAt(x, z) {
    const { block, middle, from } = blockAt(x, z);
    const { height, slope } = block;
    const long = Math.sqrt(1 + slope * slope);
    return {
        height: height + slope * Math.sin(from) * Math.hypot(x, z),
        normal: {
            x: (-Math.cos(middle) * slope) / long,
            y: 1 / long,
            z: (Math.sin(middle) * slope) / long,
        },
    };
}

// -> ASSETS
const robotUrl = URL.createObjectURL(new Blob([buildRobotGLB()], { type: "model/gltf-binary" }));
const robot = new BrioModel("mdl_robot", robotUrl, { format: "glb" });
const standard = (name, color, roughness) =>
    new BrioMaterial(name, { shading: "standard", color, roughness, metalness: 0 });
game.preload(() => [
    robot,
    BrioMesh.createBox("mesh_block", 1.5, 0.6, RADIUS * ARC * 1.02),
    BrioMesh.createPlane("mesh_floor", 40, 40, 24),
    BrioMesh.createSphere("mesh_light", 0.1, 14),
    standard("mat_floor", "#232b45", 0.95),
    standard("mat_block_a", "#5b6a96", 0.8),
    standard("mat_block_b", "#7583ad", 0.8),
    new BrioMaterial("mat_light", {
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
    direction: { x: -0.5, y: -1, z: -0.4 },
    castShadow: true,
    shadow: { size: 7, resolution: 2048 },
});
const sky = new BrioLight("light_sky", "hemisphere", {
    color: "#aebadb",
    groundColor: "#2e2a3a",
    intensity: 0.6,
});
const camera = new BrioCamera3D("cam_steps", {
    fov: Math.PI / 4,
    near: 0.1,
    far: 60,
    clearColor: "#1a2140",
    toneMapping: "neutral",
    fog: { mode: "linear", color: "#1a2140", near: 12, far: 30 },
});

// -> SCENE
const hud = new BrioText("txt_hud", "", {
    size: 15,
    color: "#eef2ff",
    strokeColor: "#141a33",
    strokeWidth: 4,
});
const firefly = new BrioObject3D("obj_light", "mesh_light", "mat_light");
firefly.castShadow = false;
const solvers = { feet: true, look: true, antenna: true };
const body = new BrioSpring({ frequency: 2.4, damping: 1 });
let hero;
let look;
let walked = 0.3;
let walking = true;

game.load(() => {
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 14, y: 12 };
    ui.addObject(hud);

    const props = [new BrioObject3D("obj_floor", "mesh_floor", "mat_floor")];
    props[0].transform.position = { x: 0, y: -0.6, z: 0 };
    blocks.forEach(({ height, slope }, i) => {
        const angle = (i + 0.5) * ARC;
        const object = new BrioObject3D(`obj_block_${i}`, "mesh_block", `mat_block_${"ab"[i % 2]}`);
        const { normal } = groundAt(Math.sin(angle) * RADIUS, Math.cos(angle) * RADIUS);
        // The top of the block passes through its height in the middle
        object.transform.position = {
            x: Math.sin(angle) * RADIUS - normal.x * 0.3,
            y: height - normal.y * 0.3,
            z: Math.cos(angle) * RADIUS - normal.z * 0.3,
        };
        const [turn, tilt] = [(angle + Math.PI / 2) / 2, -Math.atan(slope) / 2];
        object.transform.quaternion = {
            x: Math.cos(turn) * Math.sin(tilt),
            y: Math.sin(turn) * Math.cos(tilt),
            z: -Math.sin(turn) * Math.sin(tilt),
            w: Math.cos(turn) * Math.cos(tilt),
        };
        props.push(object);
    });

    hero = robot.instantiate("obj_hero");
    const { animator } = hero;
    animator.play("Walk");

    const feet = ["Foot.L", "Foot.R"].map((end) => ({
        bone: animator.skeleton.boneIndex(end),
        ik: new BrioTwoBoneIK(hero, { end }),
    }));
    animator.postPose((pose) => {
        if (!solvers.feet) return;
        pose.updateWorld();
        const root = hero.transform.worldMatrix;
        let lowest = Infinity;
        for (const { bone, ik } of feet) {
            // Where the clip puts the foot, over a flat floor
            const [fx, fy, fz] = pose.world.subarray(bone * 16 + 12, bone * 16 + 15);
            const x = root[0] * fx + root[8] * fz + root[12];
            const z = root[2] * fx + root[10] * fz + root[14];
            const ground = groundAt(x, z);
            lowest = Math.min(lowest, ground.height);
            ik.target = { x, y: ground.height + fy, z };
            ik.normal = ground.normal;
        }
        // The body goes down with the lower foot, which could not reach the ground otherwise
        body.target = lowest;
        for (const { ik } of feet) ik.solve(pose);
    });
    look = new BrioLookAt(hero, { bone: "Head", maxYaw: 1.1, maxPitch: 0.6 });
    animator.postPose((pose, dt) => {
        look.target = solvers.look ? firefly.transform.position : undefined;
        look.solve(pose, dt);
    });
    const antenna = new BrioSpringBones(hero, {
        from: "Antenna",
        frequency: 3,
        damping: 0.12,
        gravity: { x: 0, y: -6, z: 0 },
    });
    animator.postPose((pose, dt) => {
        if (solvers.antenna) antenna.solve(pose, dt);
        else antenna.reset();
    });
    return [camera, sun, sky, ui, hud, ...props, hero, firefly];
});

// -> UPDATE
let yaw = 0.95;
let pitch = 0.2;
let distance = 4.4;
game.update((updater, dt) => {
    const { input } = game;
    for (const name of Object.keys(solvers)) {
        if (input.isPressed(name)) solvers[name] = !solvers[name];
    }
    if (input.isPressed("stop")) {
        walking = !walking;
        hero.animator.crossFade(walking ? "Walk" : "Idle", 0.25);
    }
    if (walking) walked += (WALK_SPEED * dt) / RADIUS;
    const [x, z] = [Math.sin(walked) * RADIUS, Math.cos(walked) * RADIUS];
    if (!solvers.feet) body.target = groundAt(x, z).height;
    hero.transform.position = { x, y: body.update(dt), z };
    hero.transform.rotation = { x: 0, y: walked + Math.PI / 2, z: 0 };

    const t = game.time;
    const ahead = walked + 0.45 + Math.sin(t * 0.7) * 0.25;
    const out = RADIUS + Math.sin(t * 1.1) * 1.3;
    firefly.transform.position = {
        x: Math.sin(ahead) * out,
        y: 1.6 + Math.sin(t * 1.7) * 0.7,
        z: Math.cos(ahead) * out,
    };

    if (game.mouse.isDown("left")) {
        yaw -= game.mouse.delta.x * 0.006;
        pitch = Math.min(1.3, Math.max(0.02, pitch + game.mouse.delta.y * 0.006));
    }
    distance = Math.min(14, Math.max(2, distance + game.mouse.wheelDelta * 0.01));
    const side = walked + yaw;
    camera.target = { x, y: 0.95, z };
    camera.position = {
        x: x + Math.sin(side) * Math.cos(pitch) * distance,
        y: 0.95 + Math.sin(pitch) * distance,
        z: z + Math.cos(side) * Math.cos(pitch) * distance,
    };
    const on = (name) => (solvers[name] ? "on" : "off");
    hud.text =
        `Uneven Steps   ${game.renderBackend?.backendType ?? "starting"}\n` +
        `1: feet on the ground (${on("feet")})   2: head follows the light (${on("look")})   ` +
        `3: springy antenna (${on("antenna")})\n` +
        "Space: walk or stand   Drag / wheel: camera";
});

window.brioGame = game;
window.steps = { groundAt, hero: () => hero };
