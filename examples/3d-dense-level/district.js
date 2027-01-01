// One district of the market as a scene: built when the visitor comes near, and freed when they are far away.
import {
    BrioAudio,
    BrioInstancedMesh,
    BrioLight,
    BrioObject3D,
    BrioRandom,
    BrioScene,
} from "../../dist/index.js";
import { DETAIL, meshOf } from "./kit.js";
import {
    ARCH,
    archZ,
    DISTRICT,
    LETTER_ROOMS,
    letterboxAt,
    PITCH,
    ROOM,
    ROOMS,
    WALL,
} from "./layout.js";

/** Names of the sectors: a room each, and the outside at both ends, from where the gates show the rooms behind them. */
const roomSector = (room) => `room_${room}`;
export const WEST = "west";
export const EAST = "east";

/** Collects the copies of each part of a room, and makes one instanced mesh of each kind. */
class Batches {
    #kinds = new Map();
    #room;

    constructor(room) {
        this.#room = room;
    }

    /**
     * @param {string} part Part of the kit
     * @param {string} look Material
     * @param {string} color
     * @param {number[]} at Center of a box, or the middle of the foot of a turned part
     * @param {number[]} size
     * @param {{ turn?: number, tilt?: number }} [angles] Around the vertical axis, and then toward +Z
     */
    add(part, look, color, at, size, { turn = 0, tilt = 0 } = {}) {
        const kind = `${part}_${look}`;
        if (!this.#kinds.has(kind)) this.#kinds.set(kind, { part, look, copies: [] });
        const [s, c] = [Math.sin(turn), Math.cos(turn)];
        const [st, ct] = [Math.sin(tilt), Math.cos(tilt)];
        const [w, h, d] = size;
        this.#kinds.get(kind).copies.push({
            color,
            // The columns: the axes of the part, turned and stretched, and its place
            matrix: [
                ...[c * w, 0, -s * w, 0],
                ...[s * st * h, ct * h, c * st * h, 0],
                ...[s * ct * d, -st * d, c * ct * d, 0],
                ...[...at, 1],
            ],
        });
    }

    build(name) {
        return [...this.#kinds].map(([kind, { part, look, copies }]) => {
            const mesh = new BrioInstancedMesh(
                `${name}_${kind}`,
                meshOf(part),
                `mat_${look}`,
                copies.length,
            );
            copies.forEach(({ matrix, color }, i) => {
                mesh.setMatrixAt(i, matrix);
                mesh.setColorAt(i, color);
            });
            mesh.lod = DETAIL[part];
            mesh.sector = this.#room;
            return mesh;
        });
    }
}

/** An invisible solid box. */
function solid(name, x, y, z, w, h, d) {
    const object = new BrioObject3D(name);
    object.transform.position = { x, y, z };
    object.addCollider3D("box", "solid", { x: -w / 2, y: -h / 2, z: -d / 2 }, { x: w, y: h, z: d });
    return object;
}

/**
 * @param {number} index Place along the street
 * @param {object} style What the district sells, its colors and its sounds
 * @param {Set<string>} delivered Names of the letterboxes that have their letter. It outlives the district, which is built
 * again from it
 */
export function createDistrict(index, style, delivered) {
    const x0 = index * PITCH;
    const scene = new BrioScene(style.name);
    // Drawn by the camera of the street, in the same picture and under the lights of both
    scene.view = "active";
    // The sounds are only of this district: they are freed with it
    scene.preload(() =>
        style.sounds.map(({ name, wav }) => new BrioAudio(name, wav(), { volume: 0.5 })),
    );
    scene.load(() => {
        // The same district each time, whatever was built before it
        const random = new BrioRandom(style.name);
        defineSectors(scene, x0);
        const content = [];
        for (let room = 0; room < ROOMS; room++) {
            content.push(...buildRoom(x0 + room * ROOM.length, room, style, random));
        }
        content.push(...buildWalls(x0, index, style, random));
        for (const room of LETTER_ROOMS) {
            content.push(...buildLetterbox(index, room, style, delivered));
        }
        return content;
    });
    return scene;
}

/**
 * What can be seen from where. A room shows the next one through the opening, and the one after it from some places;
 * the openings wind too much to see three rooms away. The outside sees nothing until a gate opens (`street.js`).
 */
function defineSectors(scene, x0) {
    const { sectors } = scene;
    for (let room = 0; room < ROOMS; room++) {
        const from = x0 + room * ROOM.length;
        sectors.define(roomSector(room), {
            volume: {
                min: { x: from - WALL, y: -1, z: -ROOM.half },
                max: { x: from + ROOM.length + WALL, y: ROOM.height, z: ROOM.half },
            },
        });
        if (room > 0) sectors.connect(roomSector(room), roomSector(room - 1));
        if (room > 1) sectors.connect(roomSector(room), roomSector(room - 2));
    }
    const edge = { y: Infinity, z: Infinity };
    sectors.define(WEST, {
        volume: { min: { x: -Infinity, y: -Infinity, z: -Infinity }, max: { x: x0, ...edge } },
    });
    sectors.define(EAST, {
        volume: {
            min: { x: x0 + DISTRICT, y: -Infinity, z: -Infinity },
            max: { x: Infinity, ...edge },
        },
    });
}

/** Shows or hides the two rooms behind the gate at one end, and the outside from them. */
export function showThroughGate(scene, end, open) {
    const rooms = end === WEST ? [0, 1] : [ROOMS - 1, ROOMS - 2];
    for (const room of rooms) {
        if (open) scene.sectors.connect(end, roomSector(room));
        else scene.sectors.disconnect(end, roomSector(room));
    }
}

/** Floor, side walls, roof, stalls, and the pile in the middle. */
function buildRoom(x, room, style, random) {
    const name = `${style.name}_${room}`;
    const batches = new Batches(roomSector(room));
    const shade = (colors) => random.pick(colors);
    const { length, half, height } = ROOM;
    const objects = [solid(`${name}_floor`, x + length / 2, -0.5, 0, length, 1, half * 2)];

    // Paving stones, each a little higher or lower
    const [columns, rows] = [14, 17];
    const [w, d] = [length / columns, (half * 2) / rows];
    for (let i = 0; i < columns * rows; i++) {
        const at = [
            x + ((i % columns) + 0.5) * w,
            -0.1,
            (Math.floor(i / columns) + 0.5) * d - half,
        ];
        batches.add("box", "stone", shade(style.paving), at, [
            w - 0.03,
            0.2 + random.float(0, 0.03),
            d - 0.03,
        ]);
    }
    batches.add("box", "stone", style.mortar, [x + length / 2, -0.15, 0], [length, 0.2, half * 2]);
    for (const side of [-1, 1]) {
        objects.push(
            solid(
                `${name}_wall_${side}`,
                x + length / 2,
                height / 2,
                side * (half + 0.15),
                length,
                height,
                0.3,
            ),
        );
        bricks(batches, style, random, {
            from: x,
            to: x + length,
            place: (along, y, out) => [along, y, side * (half + 0.15 - out)],
            size: (long, high) => [long, high, WALL],
        });
        // Timber: posts along the wall and a rail on top
        for (let i = 0; i < 3; i++) {
            const at = [x + 0.35 + i * 4.65, height / 2, side * (half - 0.08)];
            batches.add("box", "wood", style.timber[0], at, [0.24, height, 0.22]);
        }
        batches.add(
            "box",
            "wood",
            style.timber[1],
            [x + length / 2, 3.7, side * (half - 0.1)],
            [length, 0.18, 0.2],
        );
    }
    // Roof boards, and the beams that carry them
    for (let i = 0; i < 20; i++) {
        batches.add(
            "box",
            "wood",
            shade(style.timber),
            [x + (i + 0.5) * 0.5, height + random.float(0, 0.05), 0],
            [0.49, 0.08, half * 2],
        );
    }
    for (let i = 0; i < 4; i++) {
        batches.add(
            "box",
            "wood",
            style.timber[0],
            [x + 1.25 + i * 2.5, height - 0.16, 0],
            [0.2, 0.28, half * 2],
        );
    }

    // Strings of small lanterns from wall to wall
    for (let line = 0; line < 2; line++) {
        for (let i = 0; i < 12; i++) {
            const t = (i + 0.5) / 12;
            const sag = 4 * t * (1 - t) * 0.5;
            const at = [x + 2.5 + line * 5 + (t - 0.5) * 1.6, 3.62 - sag, (t - 0.5) * half * 2];
            batches.add("lantern", "glow", shade(style.lights), at, [0.16, 0.2, 0.16]);
        }
    }

    // Two stalls on each side, each with a lantern that lights it and a sound of its own
    for (let stall = 0; stall < 4; stall++) {
        const side = stall % 2 ? 1 : -1;
        const sx = x + (stall < 2 ? 2.5 : 6.3);
        // The corner of the letterbox stays free
        const id = `${name}_stall_${stall}`;
        buildStall(batches, style, random, sx, side);
        const color = shade(style.lights);
        batches.add("lantern", "glow", color, [sx, 2.1, side * 3.95], [0.44, 0.52, 0.44]);
        batches.add("box", "wood", style.timber[0], [sx, 2.85, side * 3.95], [0.02, 0.5, 0.02]);
        const light = new BrioLight(`${id}_light`, "point", {
            color,
            intensity: 7,
            range: 7.5,
            position: { x: sx, y: 2.2, z: side * 3.7 },
        });
        const counter = solid(`${id}_counter`, sx, 1, side * 5.05, 2.5, 2, 1.5);
        counter.noise = style.sounds[(stall + room) % style.sounds.length];
        objects.push(light, counter);
    }

    // The pile in the middle, which also keeps one opening from showing the next
    const middle = x + length / 2;
    objects.push(solid(`${name}_pile`, middle, 1, 0, 1.9, 2, 1.9));
    for (let i = 0; i < 9; i++) {
        const at = [middle + ((i % 3) - 1) * 0.66, 0, (Math.floor(i / 3) - 1) * 0.66];
        batches.add("barrel", "wood", shade(style.timber), at, [0.8, 0.85, 0.8], {
            turn: random.float(0, 6),
        });
        if (i % 2) continue;
        const turn = random.float(-0.3, 0.3);
        batches.add("box", "wood", shade(style.crates), [at[0], 1.15, at[2]], [0.56, 0.56, 0.56], {
            turn,
        });
        batches.add("box", "wood", style.timber[0], [at[0], 1.15, at[2]], [0.6, 0.08, 0.6], {
            turn,
        });
        batches.add(
            style.goods,
            style.finish,
            shade(style.colors),
            [at[0], 1.43, at[2]],
            [0.42, 0.44, 0.42],
        );
    }
    objects.push(...batches.build(name));
    return objects;
}

/** Courses of bricks. `place` puts one at a distance along the wall, a height, and how far it stands out. */
function bricks(batches, style, random, { from, to, place, size, above = 0 }) {
    // Mortar behind the joints, so nothing shines through them
    const mortar = place((from + to) / 2, (above + ROOM.height) / 2, 0);
    const core = size(to - from, ROOM.height - above).map((side) => (side === WALL ? 0.2 : side));
    batches.add("box", "stone", style.mortar, mortar, core);
    const [long, high] = [0.85, 0.37];
    for (let row = 0; row * high < ROOM.height; row++) {
        const y = (row + 0.5) * high;
        if (y < above) continue;
        for (let at = from - (row % 2) * (long / 2); at < to - 0.01; at += long) {
            const [a, b] = [Math.max(at, from), Math.min(at + long, to)];
            if (b - a < 0.05) continue;
            const out = random.float(0, 0.035);
            const [w, h, d] = size(b - a - 0.02, high - 0.02);
            batches.add("box", "stone", random.pick(style.bricks), place((a + b) / 2, y, out), [
                w,
                h,
                d,
            ]);
        }
    }
}

/** A counter with its goods, a shelf behind it, and an awning on posts. */
function buildStall(batches, style, random, x, side) {
    const z = side * 5.05;
    const color = random.pick(style.awnings);
    batches.add(
        "box",
        "wood",
        random.pick(style.timber),
        [x, 0.45, z - side * 0.25],
        [2.4, 0.9, 0.9],
    );
    batches.add("box", "wood", style.timber[1], [x, 0.93, z - side * 0.25], [2.55, 0.07, 1.05]);
    batches.add(
        "box",
        "wood",
        style.timber[1],
        [x, 1.55, side * (ROOM.half - 0.2)],
        [2.3, 0.06, 0.36],
    );
    for (const end of [-1, 1]) {
        const at = [x + end * 1.2, 0, z - side * 0.72];
        batches.add("post", "wood", style.timber[0], at, [0.09, 2.5, 0.09]);
    }
    // Strips of cloth in two colors, which slope down toward the way
    for (let i = 0; i < 8; i++) {
        const at = [x + (i - 3.5) * 0.33, 2.68, z - side * 0.2];
        batches.add("box", "cloth", i % 2 ? color : style.awnings[0], at, [0.33, 0.03, 1.75], {
            tilt: side * -0.3,
        });
        const edge = [at[0], 2.33, z - side * 1.03];
        batches.add("box", "cloth", i % 2 ? color : style.awnings[0], edge, [0.33, 0.2, 0.02]);
    }
    for (let i = 0; i < 27; i++) {
        const at = [
            x - 1.05 + (i % 9) * 0.262 + random.float(-0.03, 0.03),
            0.965,
            z - side * (0.58 - Math.floor(i / 9) * 0.3),
        ];
        const size = random.float(0.2, 0.28);
        batches.add(
            style.goods,
            style.finish,
            random.pick(style.colors),
            at,
            [size, size * 1.1, size],
            {
                turn: random.float(0, 6),
            },
        );
    }
    for (let i = 0; i < 6; i++) {
        const size = random.float(0.28, 0.42);
        const at = [x - 0.95 + i * 0.38, 1.58, side * (ROOM.half - 0.22)];
        batches.add("pot", "glaze", random.pick(style.colors), at, [
            size * 0.8,
            size * 1.4,
            size * 0.8,
        ]);
    }
}

/** The walls across the street, with their openings. The first and the last of the street have none. */
function buildWalls(x0, index, style, random) {
    const objects = [];
    for (let wall = 0; wall <= ROOMS; wall++) {
        const end = wall === 0 ? 0.15 : wall === ROOMS ? -0.15 : 0;
        const x = x0 + wall * ROOM.length + end;
        const closed = (wall === 0 && index === 0) || (wall === ROOMS && style.last === true);
        const name = `${style.name}_cross_${wall}`;
        const batches = new Batches(roomSector(Math.min(wall, ROOMS - 1)));
        const { half, height } = ROOM;
        const course = (from, to, above = 0) =>
            bricks(batches, style, random, {
                from,
                to,
                above,
                place: (along, y, out) => [x + out * 0.5, y, along],
                size: (long, high) => [WALL, high, long],
            });
        if (closed) {
            course(-half, half);
            objects.push(solid(name, x, height / 2, 0, WALL, height, half * 2));
        } else {
            const [a, b] = [archZ(wall) - ARCH.width / 2, archZ(wall) + ARCH.width / 2];
            course(-half, a);
            course(b, half);
            course(a, b, ARCH.height + 0.1);
            for (const [k, [from, to]] of [
                [-half, a],
                [b, half],
            ].entries()) {
                objects.push(
                    solid(`${name}_${k}`, x, height / 2, (from + to) / 2, WALL, height, to - from),
                );
            }
            // Frame of the opening
            for (const z of [a, b]) {
                batches.add(
                    "box",
                    "wood",
                    style.timber[0],
                    [x, ARCH.height / 2, z],
                    [WALL + 0.1, ARCH.height, 0.16],
                );
            }
            const beam = [WALL + 0.14, 0.22, ARCH.width + 0.5];
            batches.add("box", "wood", style.timber[0], [x, ARCH.height + 0.05, archZ(wall)], beam);
        }
        // A wall between two rooms is seen from both, so it has no sector; those at the ends go with their room
        const meshes = batches.build(name);
        if (end === 0) for (const mesh of meshes) mesh.sector = "";
        objects.push(...meshes);
    }
    return objects;
}

/** A letterbox with a flag. It is lit until it has its letter. */
function buildLetterbox(index, room, style, delivered) {
    const { x, z } = letterboxAt(index, room);
    const name = `letterbox_${index}_${room}`;
    const box = new BrioObject3D(name, "mesh_box", "mat_letterbox");
    box.transform.position = { x, y: 1.15, z };
    box.transform.scale = { x: 0.5, y: 0.6, z: 0.5 };
    const post = new BrioObject3D(`${name}_post`, meshOf("post"), "mat_letterbox");
    post.transform.position = { x, y: 0, z };
    post.transform.scale = { x: 0.14, y: 0.9, z: 0.14 };
    const flag = new BrioObject3D(`${name}_flag`, "mesh_box", "mat_waiting");
    flag.transform.position = { x, y: 1.66, z };
    flag.transform.scale = { x: 0.34, y: 0.34, z: 0.06 };
    for (const part of [box, post, flag]) part.sector = roomSector(room);
    const light = new BrioLight(`${name}_light`, "point", {
        color: "#ffd75e",
        intensity: 5,
        range: 5,
        position: { x: x - 0.5, y: 2, z: z * 0.9 },
    });
    if (delivered.has(name)) markDelivered(flag, light);
    return [box, post, flag, light, solid(`${name}_solid`, x, 0.7, z, 0.5, 1.4, 0.5)];
}

/** What a letterbox looks like with its letter in it. */
export function markDelivered(flag, light) {
    flag.material = "mat_delivered";
    light.color = "#59d98a";
    light.intensity = 2;
}
