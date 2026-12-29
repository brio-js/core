// Museum of Knots: nine rooms behind walls and sliding doors, of which only the ones in sight are drawn.
// Shows: BrioSectors (volumes, connect / disconnect as doors open and close), camera.sector for a map that follows the
// player, a default cull distance per render layer for the small plates, lights moved to the rooms in sight, and the
// counters of renderStats.
import {
    BrioGame,
    BrioLayer,
    BrioText,
    BrioMesh,
    BrioMaterial,
    BrioInstancedMesh,
    BrioObject3D,
    BrioCamera3D,
    BrioLight,
    BrioViewport,
} from "../../dist/index.js";

const WIDTH = 960;
const HEIGHT = 540;
/** Half the side of a room, height of the walls, and size of the doors. */
const HALF = 6;
const WALL = 4.2;
const DOOR = { width: 2.4, height: 2.9 };
const WALL_DEPTH = 0.15;
/** How far walls and doors reach into each other: parts that only touch let single pixels through at the seams. */
const LAP = 0.05;
/** Render layers: the building, its ceilings (hidden from the map), the marker of the map, and small plates. */
const LAYER = { building: 1, ceiling: 2, marker: 4, plate: 8 };

const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    renderBackend: new URLSearchParams(location.search).get("backend") ?? "auto",
    dimension: "hybrid",
    fixedTimestep: 1 / 60,
    seed: 9,
});
game.useFullScreen("fit");
game.useKeyboard();
game.input
    .bind("left", "a", "ArrowLeft")
    .bind("right", "d", "ArrowRight")
    .bind("forward", "w", "ArrowUp")
    .bind("back", "s", "ArrowDown")
    .bind("sectors", "x")
    .bind("map", "m");

// -> ROOMS AND DOORS
/** Name, wall and accent colors, and the turns of the knot in the middle of each room. */
const ROOMS = [
    ["Coral Hall", "#8c5a55", "#ff8a70", 2, 3],
    ["Amber Hall", "#8a6d43", "#ffc14d", 3, 4],
    ["Moss Hall", "#56704f", "#9fd46a", 2, 5],
    ["Slate Hall", "#566178", "#a9bfe8", 3, 5],
    ["Rotunda", "#75654f", "#ffe2a8", 2, 7],
    ["Teal Hall", "#3f6c70", "#5fe0d0", 4, 5],
    ["Plum Hall", "#6d4f74", "#d58cf0", 3, 7],
    ["Cobalt Hall", "#445a8c", "#6ea2ff", 4, 7],
    ["Rose Hall", "#855369", "#ff8fbd", 5, 6],
].map(([name, wall, accent, p, q], i) => ({
    name,
    wall,
    accent,
    p,
    q,
    id: `room_${i}`,
    x: ((i % 3) - 1) * HALF * 2,
    z: (Math.floor(i / 3) - 1) * HALF * 2,
}));
/** Pairs of rooms joined by a door. */
const DOORS = [
    [0, 1],
    [1, 2],
    [2, 5],
    [4, 5],
    [3, 4],
    [3, 6],
    [6, 7],
    [7, 8],
    [5, 8],
    [1, 4],
    [0, 3],
].map(([a, b]) => ({
    a: ROOMS[a],
    b: ROOMS[b],
    x: (ROOMS[a].x + ROOMS[b].x) / 2,
    z: (ROOMS[a].z + ROOMS[b].z) / 2,
    /** Whether one walks through it along X. */
    alongX: ROOMS[a].z === ROOMS[b].z,
    /** `0` closed, `1` open. */
    open: 0,
    panels: [],
}));
/** Order in which the tour visits the rooms, back to the first; it never leaves by the door it came in. */
const TOUR = [0, 1, 2, 5, 4, 1, 2, 5, 8, 7, 6, 3];

// -> MESHES
/** Mesh of a grid of `(columns + 1) * (rows + 1)` points given by `at(u, v)`, with smooth normals. */
function surface(name, columns, rows, at) {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    const e = 1e-3;
    for (let r = 0; r <= rows; r++) {
        for (let c = 0; c <= columns; c++) {
            const [u, v] = [c / columns, r / rows];
            const p = at(u, v);
            const [a, b, d, f] = [at(u + e, v), at(u - e, v), at(u, v + e), at(u, v - e)];
            const du = a.map((k, i) => k - b[i]);
            const dv = d.map((k, i) => k - f[i]);
            const n = [
                du[1] * dv[2] - du[2] * dv[1],
                du[2] * dv[0] - du[0] * dv[2],
                du[0] * dv[1] - du[1] * dv[0],
            ];
            const length = Math.hypot(...n) || 1;
            positions.push(...p);
            normals.push(...n.map((k) => k / length));
            uvs.push(u, v);
            if (c < columns && r < rows) {
                const i = r * (columns + 1) + c;
                indices.push(i, i + 1, i + columns + 1, i + 1, i + columns + 2, i + columns + 1);
            }
        }
    }
    return new BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array(uvs),
        new Uint16Array(indices),
    );
}

/** Tube that winds `p` times around the axis of a ring and `q` times around its body. */
function knot(name, p, q) {
    const center = (t) => {
        const r = 0.72 + 0.28 * Math.cos(q * t);
        return [r * Math.cos(p * t), 0.32 * Math.sin(q * t), r * Math.sin(p * t)];
    };
    return surface(name, 300, 14, (u, v) => {
        const t = u * Math.PI * 2;
        const c = center(t);
        const ahead = center(t + 1e-3);
        const tangent = ahead.map((k, i) => k - c[i]);
        const size = Math.hypot(...tangent);
        const [x, y, z] = tangent.map((k) => k / size);
        // Any two directions across the tube, steady along it: up, made square to the tangent, and their product
        const lift = [-y * x, 1 - y * y, -y * z];
        const l = Math.hypot(...lift);
        const up = lift.map((k) => k / l);
        const side = [y * up[2] - z * up[1], z * up[0] - x * up[2], x * up[1] - y * up[0]];
        const angle = -v * Math.PI * 2;
        const [cos, sin] = [Math.cos(angle) * 0.105, Math.sin(angle) * 0.105];
        return c.map((k, i) => k + up[i] * cos + side[i] * sin);
    });
}

/** Solid of revolution of a profile `radius(v)` one unit high. */
const lathe = (name, radius) =>
    surface(name, 40, 28, (u, v) => {
        const angle = -u * Math.PI * 2;
        const r = radius(Math.min(1, Math.max(0, v)));
        return [Math.cos(angle) * r, v, Math.sin(angle) * r];
    });

const SMALL = ["mesh_vase", "mesh_bell", "mesh_spindle", "mesh_ball"];
const material = (name, color, roughness = 0.85, metalness = 0) =>
    new BrioMaterial(name, { shading: "standard", color, roughness, metalness });

game.preload(() => [
    BrioMesh.createBox("mesh_box", 1, 1, 1),
    BrioMesh.createCylinder("mesh_drum", 0.5, 0.56, 1, 40),
    BrioMesh.createCylinder("mesh_lamp", 1, 1, 0.08, 40),
    BrioMesh.createCylinder("mesh_arrow", 0, 0.7, 1.9, 4),
    lathe("mesh_vase", (v) => 0.16 + 0.16 * Math.sin(v * 5.2 + 0.4) * (1 - v * 0.55)),
    lathe("mesh_bell", (v) => 0.36 * Math.pow(1 - v, 0.45) * (1 + 0.25 * Math.cos(v * 9))),
    lathe("mesh_spindle", (v) => 0.03 + 0.3 * Math.pow(Math.abs(Math.sin(v * Math.PI * 2)), 0.8)),
    lathe("mesh_ball", (v) => Math.sqrt(Math.max(0, 0.25 - (v - 0.5) ** 2))),
    ...ROOMS.flatMap((room, i) => [
        knot(`mesh_knot_${i}`, room.p, room.q),
        material(`mat_wall_${i}`, room.wall),
        material(`mat_accent_${i}`, room.accent, 0.3),
    ]),
    material("mat_floor", "#ffffff", 0.55),
    material("mat_ceiling", "#d9d4ca"),
    material("mat_plinth", "#ece7dc", 0.6),
    material("mat_trim", "#2a2f3a", 0.5),
    material("mat_door", "#c9a26a", 0.45),
    material("mat_brass", "#d6ad5c", 0.35, 0.6),
    new BrioMaterial("mat_lamp", { shading: "unlit", color: "#fff6dd" }),
    new BrioMaterial("mat_marker", { shading: "unlit", color: "#ff3b3b" }),
]);

// -> CAMERAS AND LIGHTS
const camera = new BrioCamera3D("cam_visitor", {
    fov: Math.PI / 2.7,
    near: 0.08,
    far: 60,
    clearColor: "#0f141d",
    toneMapping: "neutral",
    cullingMask: LAYER.building | LAYER.ceiling | LAYER.plate,
});
const mapCamera = new BrioCamera3D("cam_map", {
    projection: "orthographic",
    orthoSize: HALF * 3 + 0.6,
    near: 1,
    far: 60,
    up: { x: 0, y: 0, z: -1 },
    position: { x: 0, y: 40, z: 0 },
    target: { x: 0, y: 0, z: 0 },
    clearColor: "#0f141d",
    viewport: new BrioViewport(0.758, 0.03, 0.225, 0.4),
    cullingMask: LAYER.building | LAYER.marker,
});
const sky = new BrioLight("light_sky", "hemisphere", {
    color: "#fff4e2",
    groundColor: "#7a6a5c",
    intensity: 0.85,
});
/** One lamp for each room that can be in sight at once: the visitor's and its neighbors. */
const lamps = Array.from(
    { length: 5 },
    (_, i) =>
        new BrioLight(`light_lamp_${i}`, "point", { color: "#ffe9c4", intensity: 0, range: 11 }),
);

// -> SCENE
const hud = new BrioText("txt_hud", "", {
    size: 15,
    color: "#ffffff",
    strokeColor: "#0f141d",
    strokeWidth: 4,
});
const knots = [];
let marker;

/** A box of the building: `at` is its center and `size` its full size. */
function box(name, sector, look, at, size, layer = LAYER.building) {
    const object = new BrioObject3D(name, "mesh_box", look);
    object.transform.position = { x: at[0], y: at[1], z: at[2] };
    object.transform.scale = { x: size[0], y: size[1], z: size[2] };
    object.sector = sector;
    object.renderLayers = layer;
    object.castShadow = false;
    return object;
}

/** Everything in one room; each object names the sector of the room. */
function buildRoom(room, index) {
    const { id, x, z } = room;
    const wall = `mat_wall_${index}`;
    const accent = `mat_accent_${index}`;
    const objects = [];
    const add = (...args) => objects.push(box(`${id}_part_${objects.length}`, id, ...args));

    // Four walls, in two pieces and a lintel where there is a door
    for (const [dx, dz] of [
        [1, 0],
        [-1, 0],
        [0, 1],
        [0, -1],
    ]) {
        const reach = HALF - WALL_DEPTH / 2;
        const wide = (length, depth) => (dx ? [depth, length] : [length, depth]);
        const piece = (look, along, y, length, height, depth = WALL_DEPTH, off = 0) => {
            const [w, d] = wide(length, depth);
            const inward = reach - off;
            add(
                look,
                [x + dx * inward + (dx ? 0 : along), y, z + dz * inward + (dx ? along : 0)],
                [w, height, d],
            );
        };
        const door = DOORS.some(
            (d) => d.x === x + dx * HALF && d.z === z + dz * HALF && (d.a === room || d.b === room),
        );
        if (door) {
            const side = HALF - DOOR.width / 2;
            for (const s of [-1, 1]) {
                const along = s * (DOOR.width / 2 + side / 2);
                piece(wall, along, WALL / 2, side, WALL + LAP * 2);
                piece("mat_trim", along, 0.14, side, 0.28, 0.06, 0.1);
            }
            const lintel = WALL - DOOR.height;
            // Laps over the pieces beside it, in the same plane and color
            piece(wall, 0, DOOR.height + (lintel + LAP) / 2, DOOR.width + LAP * 2, lintel + LAP);
        } else {
            piece(wall, 0, WALL / 2, HALF * 2, WALL + LAP * 2);
            piece("mat_trim", 0, 0.14, HALF * 2, 0.28, 0.06, 0.1);
        }
        // Two pictures per wall, beside the door, each with a small plate under it
        for (const s of [-1, 1]) {
            const along = s * 3.3;
            piece("mat_trim", along, 2, 1.9, 1.4, 0.08, 0.12);
            piece("mat_plinth", along, 2, 1.7, 1.2, 0.08, 0.14);
            let left = -0.78;
            while (left < 0.5) {
                const width = game.random.float(0.16, 0.5);
                const height = game.random.float(0.25, 1);
                const look = game.random.float(0, 1) < 0.6 ? accent : wall;
                piece(look, along + left + width / 2, 1.5 + height / 2, width, height, 0.08, 0.16);
                left += width + 0.06;
            }
            piece("mat_brass", along, 1.05, 0.44, 0.16, 0.05, 0.12);
            // The plate is too small to be read from afar
            objects[objects.length - 1].renderLayers = LAYER.plate;
        }
    }
    add("mat_ceiling", [x, WALL + 0.05, z], [HALF * 2, 0.1, HALF * 2], LAYER.ceiling);

    // Checkered floor: one instanced mesh
    const floor = new BrioInstancedMesh(`${id}_floor`, "mesh_box", "mat_floor", 64);
    const matrix = new Float32Array(16);
    for (let i = 0; i < 64; i++) {
        const [c, r] = [i % 8, Math.floor(i / 8)];
        const tile = (HALF * 2) / 8;
        const at = [x - HALF + (c + 0.5) * tile, -0.05, z - HALF + (r + 0.5) * tile];
        matrix.set([tile, 0, 0, 0, 0, 0.1, 0, 0, 0, 0, tile, 0, ...at, 1]);
        floor.setMatrixAt(i, matrix);
        floor.setColorAt(i, (c + r) % 2 ? "#a79c8c" : "#6e6a68");
    }
    floor.sector = id;
    floor.castShadow = false;
    objects.push(floor);

    // The lamp, the knot in the middle and four smaller pieces in the corners
    const place = (name, mesh, look, at, scale, layer = LAYER.building) => {
        const object = new BrioObject3D(`${id}_${name}`, mesh, look);
        object.transform.position = { x: x + at[0], y: at[1], z: z + at[2] };
        object.transform.scale = { x: scale[0], y: scale[1], z: scale[2] };
        object.sector = id;
        object.renderLayers = layer;
        object.castShadow = false;
        objects.push(object);
        return object;
    };
    place("lamp", "mesh_lamp", "mat_lamp", [0, WALL - 0.04, 0], [0.9, 1, 0.9], LAYER.ceiling);
    place("plinth", "mesh_drum", "mat_plinth", [0, 0.35, 0], [2.4, 0.7, 2.4]);
    const piece = place("knot", `mesh_knot_${index}`, accent, [0, 1.95, 0], [1.15, 1.15, 1.15]);
    // Upright; the update turns it around its own axis
    piece.transform.rotation = { x: Math.PI / 2, y: 0, z: 0 };
    knots.push(piece);
    let corner = index;
    for (const cx of [-1, 1]) {
        for (const cz of [-1, 1]) {
            const at = [cx * 4.7, 0, cz * 4.7];
            place(`stand_${corner}`, "mesh_drum", "mat_plinth", [at[0], 0.5, at[2]], [0.9, 1, 0.9]);
            const mesh = SMALL[corner % 4];
            const look = corner % 2 ? "mat_brass" : accent;
            place(`small_${corner}`, mesh, look, [at[0], 1, at[2]], [1, 1, 1]);
            corner++;
        }
    }
    return objects;
}

game.load(() => {
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 14, y: 12 };
    ui.addObject(hud);

    // Volumes overlap a little in the doorways, where both rooms are in sight whatever the door does
    for (const { id, x, z } of ROOMS) {
        const reach = HALF + 0.2;
        game.sectors.define(id, {
            volume: {
                min: { x: x - reach, y: 0, z: z - reach },
                max: { x: x + reach, y: WALL, z: z + reach },
            },
        });
    }
    // Panels have no sector: a closed door is part of both rooms
    for (const [i, door] of DOORS.entries()) {
        const size = [DOOR.width / 2 + LAP * 2, DOOR.height + LAP * 2, 0.08];
        if (door.alongX) size.reverse();
        door.panels = [-1, 1].map((side) =>
            box(`door_${i}_${side}`, "", "mat_door", [door.x, DOOR.height / 2, door.z], size),
        );
    }
    // The cone lies along +Z inside a parent that turns with the visitor
    const arrow = new BrioObject3D("obj_marker_arrow", "mesh_arrow", "mat_marker");
    arrow.castShadow = false;
    arrow.transform.rotation = { x: Math.PI / 2, y: 0, z: 0 };
    arrow.transform.scale = { x: 1, y: 1.4, z: 0.3 };
    marker = new BrioObject3D("obj_marker");
    marker.renderLayers = LAYER.marker;
    marker.addChild(arrow);
    // Plates vanish past 9 units, without setting a distance on each
    game.rendering.layerCullDistances = [0, 0, 0, 9];
    return [
        camera,
        mapCamera,
        sky,
        ...lamps,
        ui,
        hud,
        ...ROOMS.flatMap(buildRoom),
        ...DOORS.flatMap((door) => door.panels),
        marker,
    ];
});

// -> VISITOR: the keyboard, or a tour until a key is pressed
const doorBetween = (a, b) =>
    DOORS.find((d) => (d.a === a && d.b === b) || (d.a === b && d.b === a));
/** Points of the tour: every door, and a point beside the knot of every room. */
const route = TOUR.flatMap((index, i) => {
    const room = ROOMS[index];
    const from = doorBetween(ROOMS[TOUR.at(i - 1)], room);
    const to = doorBetween(room, ROOMS[TOUR[(i + 1) % TOUR.length]]);
    const [ax, az] = [(from.x - room.x) / HALF, (from.z - room.z) / HALF];
    const [bx, bz] = [(to.x - room.x) / HALF, (to.z - room.z) / HALF];
    // Around the knot: the corner between both doors, or either side when they face each other
    const [ox, oz] = ax + bx || az + bz ? [ax + bx, az + bz] : [az, ax];
    return [from, { x: room.x + ox * 2.5, z: room.z + oz * 2.5 }];
});
/** Point of the closed curve through the route (Catmull-Rom) at `t`, one unit per point. */
function along(t) {
    const n = route.length;
    const i = Math.floor(t);
    const f = t - i;
    const [p, a, b, q] = [-1, 0, 1, 2].map((k) => route[(((i + k) % n) + n) % n]);
    const at = (axis) =>
        0.5 *
        (2 * a[axis] +
            (b[axis] - p[axis]) * f +
            (2 * p[axis] - 5 * a[axis] + 4 * b[axis] - q[axis]) * f * f +
            (3 * a[axis] - p[axis] - 3 * b[axis] + q[axis]) * f * f * f);
    return { x: at("x"), z: at("z") };
}
const visitor = { ...along(1), heading: 0, tour: 1, driven: false, speed: 0 };
visitor.heading = Math.atan2(along(1.4).x - visitor.x, along(1.4).z - visitor.z);

/** Whether the visitor can stand at a point: inside a room, or in a doorway wide enough open. */
function isFree(x, z) {
    const margin = 0.45;
    const inRoom = ROOMS.some(
        (room) =>
            Math.abs(x - room.x) < HALF - margin &&
            Math.abs(z - room.z) < HALF - margin &&
            Math.hypot(x - room.x, z - room.z) > 1.75 &&
            Math.hypot(4.7 - Math.abs(x - room.x), 4.7 - Math.abs(z - room.z)) > 0.9,
    );
    if (inRoom) return true;
    return DOORS.some((door) => {
        const [ahead, side] = door.alongX ? [x - door.x, z - door.z] : [z - door.z, x - door.x];
        return door.open > 0.7 && Math.abs(ahead) < 0.6 && Math.abs(side) < DOOR.width / 2 - 0.35;
    });
}

let mapFollows = true;

game.update((updater, dt) => {
    const input = game.input;
    const turn = input.axis("left", "right");
    const walk = input.axis("back", "forward");
    if (turn !== 0 || walk !== 0) visitor.driven = true;
    if (input.isPressed("sectors")) game.sectors.enabled = !game.sectors.enabled;
    if (input.isPressed("map")) mapFollows = !mapFollows;

    if (visitor.driven) {
        visitor.heading -= turn * dt * 2;
        visitor.speed += (walk * 3.6 - visitor.speed) * Math.min(1, dt * 8);
        const x = visitor.x + Math.sin(visitor.heading) * visitor.speed * dt;
        const z = visitor.z + Math.cos(visitor.heading) * visitor.speed * dt;
        // One axis at a time, to slide along walls
        if (isFree(x, visitor.z)) visitor.x = x;
        if (isFree(visitor.x, z)) visitor.z = z;
    } else {
        // Steady speed along the curve: the step is divided by its length per unit
        const here = along(visitor.tour);
        const near = along(visitor.tour + 0.01);
        visitor.tour += (2.1 * dt * 0.01) / Math.hypot(near.x - here.x, near.z - here.z);
        Object.assign(visitor, along(visitor.tour));
        const goal = along(visitor.tour + 0.45);
        const angle = Math.atan2(goal.x - visitor.x, goal.z - visitor.z) - visitor.heading;
        const shortest = Math.atan2(Math.sin(angle), Math.cos(angle));
        visitor.heading += shortest * Math.min(1, dt * 2.6);
    }

    // Doors slide open near the visitor. Two rooms see each other while their door is not shut
    for (const door of DOORS) {
        const near = Math.hypot(door.x - visitor.x, door.z - visitor.z) < 3.4;
        door.open = Math.min(1, Math.max(0, door.open + (near ? 2.4 : -1.6) * dt));
        if (door.open > 0) game.sectors.connect(door.a.id, door.b.id);
        else game.sectors.disconnect(door.a.id, door.b.id);
        const slide = door.open * door.open * (3 - 2 * door.open);
        for (const [i, panel] of door.panels.entries()) {
            const offset = (i * 2 - 1) * DOOR.width * (0.25 + slide * 0.49);
            panel.transform.position[door.alongX ? "z" : "x"] =
                (door.alongX ? door.z : door.x) + offset;
        }
    }
    for (const [i, knotted] of knots.entries()) {
        knotted.transform.rotation.z = game.time * (i % 2 ? 0.5 : -0.5);
    }

    const [sin, cos] = [Math.sin(visitor.heading), Math.cos(visitor.heading)];
    camera.position = { x: visitor.x, y: 1.68, z: visitor.z };
    camera.target = { x: visitor.x + sin, y: 1.66, z: visitor.z + cos };
    marker.transform.position = { x: visitor.x, y: 6, z: visitor.z };
    marker.transform.rotation.y = visitor.heading;

    // Lamps follow the rooms in sight, so nine rooms need five lights
    const current = game.sectors.sectorAt(camera.position) ?? ROOMS[0].id;
    let used = 0;
    for (const room of ROOMS) {
        if (used === lamps.length || !game.sectors.canSee(current, room.id)) continue;
        const lamp = lamps[used++];
        lamp.position = { x: room.x, y: WALL - 0.6, z: room.z };
        lamp.intensity = 9;
    }
    for (; used < lamps.length; used++) lamps[used].intensity = 0;
    // The map is far above the building: it draws what the visitor's sector sees, or all of it without a sector
    mapCamera.sector = mapFollows ? current : "";

    const stats = game.renderStats;
    hud.text =
        `Museum of Knots   ${ROOMS.find((room) => room.id === current).name}\n` +
        `sectors ${game.sectors.enabled ? "on" : "OFF"}   drawn: ${stats.objects3DDrawn}   ` +
        `hidden by sector: ${stats.objects3DHiddenBySector}   out of view: ${stats.objects3DCulled}\n` +
        `${stats.drawCalls3D} draw calls   ${Math.round(stats.triangles3D / 1000)}k triangles\n` +
        "WASD: walk   X: sectors on / off   M: whole map";
});

window.brioGame = game;
window.museum = { visitor, doors: DOORS, rooms: ROOMS };
