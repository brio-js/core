// Drone over the Forest: thousands of trees whose detail follows their size on screen.
// Shows: BrioLOD on instanced meshes (each group of trees picks its level) and on single objects, game.rendering.lod
// (on / off, bias), cullDistance for grass, renderStats per level, and a map camera that sees markers the main camera
// does not (renderLayers and cullingMask).
import {
    BrioGame,
    BrioLayer,
    BrioText,
    BrioMesh,
    BrioMaterial,
    BrioLOD,
    BrioInstancedMesh,
    BrioObject3D,
    BrioCamera3D,
    BrioLight,
    BrioViewport,
} from "../../dist/index.js";

const WIDTH = 960;
const HEIGHT = 540;
const FIELD = 260;
/** Render layers: bit 1 is the world, bit 2 the markers of the map. */
const WORLD_LAYER = 1;
const MAP_LAYER = 2;

const query = new URLSearchParams(location.search);
const TREES = Math.min(20000, Number(query.get("trees") ?? 4000));
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    renderBackend: query.get("backend") ?? "auto",
    dimension: "hybrid",
    fixedTimestep: 1 / 60,
    seed: 21,
});
game.useFullScreen("fit");
game.useKeyboard();
game.input
    .bind("left", "a", "ArrowLeft")
    .bind("right", "d", "ArrowRight")
    .bind("forward", "w", "ArrowUp")
    .bind("back", "s", "ArrowDown")
    .bind("down", "q")
    .bind("up", "e")
    .bind("lod", "l")
    .bind("colors", "c")
    .bind("less", "-", "[")
    .bind("more", "=", "+", "]");

// -> ASSETS
const material = (name, color, roughness = 0.9) =>
    new BrioMaterial(name, { shading: "standard", color, roughness });

/** Joins meshes moved by `[x, y, z]` into one. */
function join(name, parts) {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    for (const [mesh, [x, y, z]] of parts) {
        const base = positions.length / 3;
        for (let i = 0; i < mesh.positions.length; i += 3) {
            positions.push(
                mesh.positions[i] + x,
                mesh.positions[i + 1] + y,
                mesh.positions[i + 2] + z,
            );
        }
        for (const v of mesh.normals) normals.push(v);
        for (const v of mesh.uvs) uvs.push(v);
        for (const i of mesh.indices) indices.push(i + base);
    }
    return new BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array(uvs),
        positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices),
    );
}

const cone = (radius, height, sides) =>
    BrioMesh.createCylinder("part", 0, radius, height, sides, sides > 8);
/** Crown of a fir: `tiers` cones of `sides` sides. */
const crown = (name, tiers, sides) =>
    join(
        name,
        Array.from({ length: tiers }, (_, i) => {
            const k = tiers === 1 ? 0.5 : i / (tiers - 1);
            const height = tiers === 1 ? 5 : 2.6;
            const y = tiers === 1 ? 4 : 2.3 + k * 2.9;
            return [cone(tiers === 1 ? 1.5 : 1.75 - k * 0.95, height, sides), [0, y, 0]];
        }),
    );
/** Round crown: one ball, or a cluster of them. */
const round = (name, segments, cluster) =>
    join(
        name,
        (cluster
            ? [
                  [1.35, [0, 3.7, 0]],
                  [0.95, [1, 3.1, 0.35]],
                  [0.9, [-0.85, 3.2, 0.6]],
                  [0.95, [0.1, 3.2, -1]],
                  [0.8, [0.3, 4.6, 0.3]],
              ]
            : [[1.75, [0, 3.6, 0]]]
        ).map(([radius, at]) => [BrioMesh.createSphere("part", radius, segments), at]),
    );
const trunk = (name, sides) =>
    join(name, [[BrioMesh.createCylinder("part", 0.14, 0.24, 2.2, sides), [0, 1.1, 0]]]);

const KINDS = {
    fir: {
        color: "#2f6b45",
        meshes: [crown("mesh_fir_0", 5, 28), crown("mesh_fir_1", 3, 9), crown("mesh_fir_2", 1, 4)],
    },
    oak: {
        color: "#6f9a3f",
        meshes: [
            round("mesh_oak_0", 18, true),
            round("mesh_oak_1", 7, true),
            round("mesh_oak_2", 4, false),
        ],
    },
    trunk: {
        color: "#6a4a32",
        meshes: [trunk("mesh_trunk_0", 14), trunk("mesh_trunk_1", 6), trunk("mesh_trunk_2", 3)],
    },
};
const LEVEL_SIZES = [0.17, 0.055, 0];
/** Two sets of levels: the real materials, and one color per level to see them switch. */
const levels = {};
for (const [kind, { meshes }] of Object.entries(KINDS)) {
    const make = (tinted) =>
        new BrioLOD(
            meshes.map((mesh, i) => ({
                mesh: mesh.name,
                screenSize: LEVEL_SIZES[i],
                ...(tinted ? { material: `mat_level_${i}` } : {}),
            })),
        );
    levels[kind] = { real: make(false), tinted: make(true) };
}

game.preload(() => [
    ...Object.values(KINDS).flatMap((kind) => kind.meshes),
    ...Object.entries(KINDS).map(([kind, { color }]) => material(`mat_${kind}`, color)),
    material("mat_level_0", "#f2545b"),
    material("mat_level_1", "#f6c344"),
    material("mat_level_2", "#4aa8ff"),
    BrioMesh.createPlane("mesh_ground", FIELD * 2.4, FIELD * 2.4, 40),
    BrioMesh.createPlane("mesh_lake", 1, 1, 1),
    BrioMesh.createCylinder("mesh_disc", 1, 1, 0.04, 48),
    join("mesh_grass", [
        [cone(0.09, 0.62, 3), [0, 0.3, 0]],
        [cone(0.08, 0.5, 3), [0.17, 0.24, 0.08]],
        [cone(0.08, 0.46, 3), [-0.12, 0.22, 0.14]],
    ]),
    BrioMesh.createSphere("mesh_body_0", 1, 28),
    BrioMesh.createSphere("mesh_body_1", 1, 8),
    BrioMesh.createCylinder("mesh_rotor", 1, 1, 0.05, 20),
    BrioMesh.createCylinder("mesh_arrow", 0, 1, 2.6, 4),
    material("mat_ground", "#5d8a4a"),
    material("mat_water", "#3d86b0", 0.25),
    material("mat_grass", "#93b858"),
    material("mat_drone", "#f3f5f8", 0.35),
    material("mat_dark", "#232a36", 0.5),
    new BrioMaterial("mat_marker", { shading: "unlit", color: "#ff4d4d" }),
]);

// -> LIGHTS AND CAMERAS
const sun = new BrioLight("light_sun", "directional", {
    color: "#fff1d6",
    intensity: 2,
    direction: { x: -0.6, y: -1, z: -0.35 },
    castShadow: true,
    shadow: { size: 60, resolution: 2048, distance: 160 },
});
const sky = new BrioLight("light_sky", "hemisphere", {
    color: "#c5dcec",
    groundColor: "#46523a",
    intensity: 0.65,
});
const camera = new BrioCamera3D("cam_drone", {
    fov: Math.PI / 3.6,
    near: 0.3,
    far: 330,
    clearColor: "#bcd6e2",
    toneMapping: "neutral",
    fog: { mode: "linear", color: "#bcd6e2", near: 90, far: 260 },
    cullingMask: WORLD_LAYER,
});
const mapCamera = new BrioCamera3D("cam_map", {
    projection: "orthographic",
    orthoSize: 70,
    near: 1,
    far: 400,
    up: { x: 0, y: 0, z: -1 },
    clearColor: "#20323a",
    viewport: new BrioViewport(0.765, 0.03, 0.22, 0.39),
    cullingMask: WORLD_LAYER | MAP_LAYER,
});

// -> SCENE
const hud = new BrioText("txt_hud", "", {
    size: 15,
    color: "#ffffff",
    strokeColor: "#1b2a33",
    strokeWidth: 4,
});
const LAKES = [
    { x: 28, z: -34, r: 17 },
    { x: -62, z: 38, r: 24 },
    { x: 95, z: 70, r: 28 },
];
const forest = [];
let drone;
let rotors = [];
let marker;

/** Fills `sets` (instanced meshes that share placements) with random spots off the lakes. */
function scatter(sets, count, area, clearing, scale, tint) {
    const matrix = new Float32Array(16);
    let placed = 0;
    while (placed < count) {
        const x = game.random.float(-area, area);
        const z = game.random.float(-area, area);
        if (Math.hypot(x, z) < clearing) continue;
        if (LAKES.some((lake) => Math.hypot(x - lake.x, z - lake.z) < lake.r + 2.5)) continue;
        const size = game.random.float(scale[0], scale[1]);
        const turn = game.random.float(0, Math.PI * 2);
        const [sin, cos] = [Math.sin(turn) * size, Math.cos(turn) * size];
        matrix.set([cos, 0, -sin, 0, 0, size, 0, 0, sin, 0, cos, 0, x, 0, z, 1]);
        const shade = Math.round(game.random.float(tint, 1) * 255);
        for (const set of sets) {
            set.setMatrixAt(placed, matrix);
            set.setColorAt(placed, `rgb(${shade}, ${shade}, ${Math.round(shade * 0.92)})`);
        }
        placed++;
    }
}

game.load(() => {
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 14, y: 12 };
    ui.addObject(hud);

    const ground = new BrioObject3D("obj_ground", "mesh_ground", "mat_ground");
    const lakes = LAKES.map((lake, i) => {
        const object = new BrioObject3D(`obj_lake_${i}`, "mesh_disc", "mat_water");
        object.transform.position = { x: lake.x, y: 0.02, z: lake.z };
        object.transform.scale = { x: lake.r, y: 1, z: lake.r };
        object.castShadow = false;
        return object;
    });

    // Three quarters firs, one quarter oaks; the trunks share the placements of the crowns
    for (const [kind, share] of [
        ["fir", 0.75],
        ["oak", 0.25],
    ]) {
        const count = Math.round(TREES * share);
        const crowns = new BrioInstancedMesh(
            `obj_${kind}`,
            KINDS[kind].meshes[0].name,
            `mat_${kind}`,
            count,
        );
        const trunks = new BrioInstancedMesh(
            `obj_${kind}_trunks`,
            "mesh_trunk_0",
            "mat_trunk",
            count,
        );
        crowns.lod = levels[kind].real;
        trunks.lod = levels.trunk.real;
        scatter([crowns, trunks], count, FIELD, 9, [0.75, 1.5], 0.68);
        forest.push({ object: crowns, kind }, { object: trunks, kind: "trunk" });
    }
    // Grass is too small to need levels: past 45 units it is not drawn at all
    const grass = new BrioInstancedMesh("obj_grass", "mesh_grass", "mat_grass", 9000);
    grass.cullDistance = 45;
    grass.castShadow = false;
    scatter([grass], 9000, 120, 0, [0.7, 1.5], 0.7);

    // The drone, with a level of its own for the map and long views
    drone = new BrioObject3D("obj_drone");
    const body = new BrioObject3D("obj_drone_body", "mesh_body_0", "mat_drone");
    body.lod = new BrioLOD([
        { mesh: "mesh_body_0", screenSize: 0.05 },
        { mesh: "mesh_body_1", screenSize: 0 },
    ]);
    body.transform.scale = { x: 0.42, y: 0.22, z: 0.58 };
    drone.addChild(body);
    rotors = [-1, 1].flatMap((x) =>
        [-1, 1].map((z) => {
            const rotor = new BrioObject3D(`obj_rotor_${x}_${z}`, "mesh_rotor", "mat_dark");
            rotor.transform.position = { x: x * 0.62, y: 0.16, z: z * 0.62 };
            rotor.transform.scale = { x: 0.36, y: 1, z: 0.36 };
            drone.addChild(rotor);
            return rotor;
        }),
    );
    // Only the map camera draws this arrow, although it is a part of the drone
    marker = new BrioObject3D("obj_marker", "mesh_arrow", "mat_marker");
    marker.renderLayers = MAP_LAYER;
    marker.castShadow = false;
    marker.transform.position = { x: 0, y: 14, z: 0 };
    marker.transform.rotation = { x: Math.PI / 2, y: 0, z: 0 };
    marker.transform.scale = { x: 3.4, y: 4, z: 3.4 };
    drone.addChild(marker);
    return [
        camera,
        mapCamera,
        sun,
        sky,
        ui,
        hud,
        ground,
        ...lakes,
        ...forest.map((f) => f.object),
        grass,
        drone,
    ];
});

// -> FLIGHT: the keyboard, or a tour until a key is pressed
const flight = { x: 0, y: 5, z: 0, heading: 0, speed: 0, bank: 0 };
let driven = false;
let tinted = query.has("tinted");
game.rendering.lod = { enabled: true, bias: 1, maxLevel: 0 };

game.update((updater, dt) => {
    const input = game.input;
    const turn = input.axis("left", "right");
    const thrust = input.axis("back", "forward");
    const lift = input.axis("down", "up");
    if (turn !== 0 || thrust !== 0 || lift !== 0) driven = true;
    const settings = game.rendering.lod;
    if (input.isPressed("lod")) settings.enabled = !settings.enabled;
    if (input.isPressed("less")) settings.bias = Math.max(0.25, settings.bias / 1.25);
    if (input.isPressed("more")) settings.bias = Math.min(4, settings.bias * 1.25);
    if (input.isPressed("colors")) tinted = !tinted;
    for (const { object, kind } of forest) object.lod = levels[kind][tinted ? "tinted" : "real"];

    const steer = driven ? turn : 0.32 + Math.sin(game.time * 0.4) * 0.3;
    const goal = driven ? thrust * 20 : 13;
    flight.speed += (goal - flight.speed) * Math.min(1, dt * 2);
    flight.heading -= steer * dt * 0.9;
    flight.bank += (steer * 0.35 - flight.bank) * Math.min(1, dt * 4);
    flight.y = driven ? flight.y + lift * 10 * dt : 9 + Math.sin(game.time * 0.35) * 3.5;
    flight.y = Math.min(60, Math.max(1.2, flight.y));
    const [sin, cos] = [Math.sin(flight.heading), Math.cos(flight.heading)];
    flight.x += sin * flight.speed * dt;
    flight.z += cos * flight.speed * dt;

    drone.transform.position = { x: flight.x, y: flight.y, z: flight.z };
    drone.transform.rotation = { x: flight.speed * 0.012, y: flight.heading, z: flight.bank };
    for (const rotor of rotors) rotor.transform.rotation.y += dt * 40;

    camera.position = { x: flight.x - sin * 7.5, y: flight.y + 2.3, z: flight.z - cos * 7.5 };
    // The shadow map covers the surroundings of the target, so it is where the line of sight meets the ground
    const reach = Math.min(48, (flight.y + 2.3) / (3.7 / 16.5)) - 7.5;
    const drop = ((reach + 7.5) * 3.7) / 16.5;
    camera.target = {
        x: flight.x + sin * reach,
        y: flight.y + 2.3 - drop,
        z: flight.z + cos * reach,
    };
    mapCamera.position = { x: flight.x, y: 200, z: flight.z };
    mapCamera.target = { x: flight.x, y: 0, z: flight.z };

    const stats = game.renderStats;
    const [a, b, c] = stats.lodLevels;
    hud.text =
        `Drone over the Forest   ${TREES} trees   ${stats.drawCalls3D} draw calls   ` +
        `${Math.round(stats.triangles3D / 1000)}k triangles\n` +
        `LOD ${settings.enabled ? "on" : "OFF"}   bias ${settings.bias.toFixed(2)}   ` +
        `groups per level: ${a} / ${b} / ${c}   beyond cull distance: ${stats.objects3DTooFar}\n` +
        "WASD: fly   Q / E: height   L: LOD on / off   C: color the levels   [ ]: bias";
});

window.brioGame = game;
window.forest = { flight, levels };
