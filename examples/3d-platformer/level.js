// The level as data, and the code that builds it. Sizes are meters; the path goes toward -z.
//
// Each part asks for one more thing than the part before it: walk, climb steps, jump, ride, climb a slope, jump from wall
// to wall, dash.
import { BrioCollisionMesh, BrioMesh, BrioObject3D } from "../../dist/index.js";

/** Islands to stand on: center, height of the top, and size. `safe` ones are where a fall brings the robot back. */
const ISLANDS = [
    { at: [0, 0, 0], size: [10, 2.4, 10], top: "grass", safe: true },
    { at: [0, 1.2, -11], size: [8, 2.6, 6], top: "grass", safe: true },
    { at: [0, 2.8, -38], size: [9, 2.6, 6], top: "grass", safe: true },
    { at: [14, 6, -39], size: [8, 3, 8], top: "stone", safe: true },
    { at: [14.5, 6, -45.5], size: [3, 3, 5], top: "stone" },
    { at: [9, 11, -45.5], size: [6, 1.6, 5], top: "grass", safe: true },
    { at: [9, 11, -58], size: [10, 2.6, 8], top: "grass", safe: true },
];

/** Blocks of one material: center, height of the top, and size. */
const BLOCKS = [
    // Steps low enough to walk up
    ...[0.3, 0.6, 0.9, 1.2].map((top, i) => ({
        at: [0, top, -5.4 - i * 0.8],
        size: [4, 1.6, 0.8],
        look: "stone",
    })),
    // Posts to jump on
    { at: [0, 1.7, -16.8], size: [2, 5, 2], look: "stone" },
    { at: [2.2, 2.3, -20.2], size: [2, 5, 2], look: "stone" },
    { at: [0, 2.8, -23.6], size: [2.4, 5, 2.4], look: "stone" },
    // The shaft: two walls that face each other, one lower, which leads to the next island
    { at: [12.5, 11, -45.5], size: [1, 7, 5], look: "grooves" },
    { at: [16.5, 13, -45.5], size: [1, 9, 5], look: "grooves" },
    { at: [14.5, 13, -48.5], size: [5, 9, 1], look: "grooves" },
    // Gate at the end
    { at: [7, 14.4, -59.5], size: [0.8, 3.4, 0.8], look: "stone" },
    { at: [11, 14.4, -59.5], size: [0.8, 3.4, 0.8], look: "stone" },
    { at: [9, 15, -59.5], size: [5.4, 0.6, 1], look: "stone" },
];

/** Floors that move between two places: `seconds` for the way there and back. */
const FERRIES = [{ from: [0, 2.8, -26.8], to: [0, 2.8, -33], size: [2.6, 0.4, 2.6], seconds: 7 }];

/** A slope from one height to the next, which rises toward +x. */
const SLOPE = { from: [4.5, 2.8], to: [10, 6], z: -38.5, width: 3.4 };

/** Lights to collect. */
const LAMPS = [
    [3, 1, -2],
    [0, 2.3, -11],
    [2.2, 3.4, -20.2],
    [0, 4, -30],
    [-3, 3.9, -38],
    [7.25, 5.5, -38.5],
    [14.5, 9.4, -45.5],
    [9, 12.2, -51],
];

/** Trees: place and size. */
const TREES = [
    [-3.6, 0, 3.4, 1.2],
    [-4, 0, -3.2, 0.9],
    [4, 0, 3.8, 1],
    [-3, 1.2, -12.6, 1],
    [3.2, 1.2, -9.4, 0.8],
    [-3.6, 2.8, -36, 1.1],
    [3.6, 2.8, -40.2, 0.9],
    [7, 11, -44, 0.9],
    [5.2, 11, -61, 1.2],
    [13, 11, -60.6, 1],
    [13.2, 11, -55, 0.8],
];

export const START = { x: 0, y: 0, z: 3 };
export const GATE = { x: 9, y: 11, z: -59.5 };

/** Objects of the level that the game moves or asks about. */
export function createLevel() {
    /** @type {Map<string, BrioMesh>} */
    const meshes = new Map();
    const objects = [];

    /** A box whose texture repeats every `tile` meters, whatever its size. Equal sizes share one mesh. */
    function box(w, h, d, tile = 2) {
        const name = `mesh_box_${w}_${h}_${d}`;
        const known = meshes.get(name);
        if (known) return known;
        const mesh = BrioMesh.createBox(name, w, h, d);
        for (let i = 0; i < mesh.uvs.length / 2; i++) {
            const [nx, ny] = [Math.abs(mesh.normals[i * 3]), Math.abs(mesh.normals[i * 3 + 1])];
            mesh.uvs[i * 2] *= (nx > 0.5 ? d : w) / tile;
            mesh.uvs[i * 2 + 1] *= (ny > 0.5 ? d : h) / tile;
        }
        meshes.set(name, mesh);
        return mesh;
    }

    /** A solid box that hangs from its top, so the height in the data is the height to stand on. */
    function block([x, top, z], [w, h, d], look) {
        const name = `obj_block_${objects.length}`;
        const object = new BrioObject3D(name, box(w, h, d).name, `mat_${look}`);
        object.transform.position = { x, y: top - h / 2, z };
        // A collider is placed by its smallest corner
        const corner = { x: -w / 2, y: -h / 2, z: -d / 2 };
        object.addCollider3D("box", "solid", corner, { x: w, y: h, z: d });
        objects.push(object);
        return object;
    }

    /** Scenery: no collider. */
    function decorate(mesh, look, x, y, z, scale = 1) {
        const object = new BrioObject3D(`obj_scenery_${objects.length}`, mesh, `mat_${look}`);
        object.transform.position = { x, y, z };
        object.transform.scale = { x: scale, y: scale, z: scale };
        objects.push(object);
        return object;
    }

    for (const { at, size, top } of ISLANDS) {
        const [x, y, z] = at;
        const [w, h, d] = size;
        // A cap of 0.4 m over the earth, a little wider
        block(at, [w, 0.4, d], top);
        block([x, y - 0.4, z], [w - 0.4, h - 0.4, d - 0.4], "earth");
    }
    for (const { at, size, look } of BLOCKS) block(at, size, look);
    const ferries = FERRIES.map((ferry) => ({
        ...ferry,
        object: block(ferry.from, ferry.size, "planks"),
    }));

    // The slope is a mesh, so it collides with its real surface
    const wedge = createWedge(
        SLOPE.to[0] - SLOPE.from[0],
        SLOPE.to[1] - SLOPE.from[1],
        SLOPE.width,
    );
    meshes.set(wedge.name, wedge);
    const slope = new BrioObject3D("obj_slope", wedge.name, "mat_planks");
    slope.transform.position = { x: SLOPE.from[0], y: SLOPE.from[1], z: SLOPE.z };
    slope.addMeshCollider(BrioCollisionMesh.fromMesh(wedge));
    objects.push(slope);

    for (const [x, y, z, size] of TREES) {
        decorate("mesh_trunk", "bark", x, y + 0.5 * size, z, size);
        decorate("mesh_leaves", "leaves", x, y + 1.7 * size, z, size);
        decorate("mesh_leaves", "leaves", x, y + 2.5 * size, z, size * 0.7);
    }
    const sea = decorate("mesh_sea", "sea", 6, -14, -30);
    sea.castShadow = false;

    const lamps = LAMPS.map(([x, y, z], i) => {
        const object = new BrioObject3D(`obj_lamp_${i}`, "mesh_lamp", "mat_lamp");
        object.transform.position = { x, y, z };
        object.addCollider3D(
            "sphere",
            "trigger",
            { x: -0.65, y: -0.65, z: -0.65 },
            { x: 1.3, y: 1.3, z: 1.3 },
        );
        object.castShadow = false;
        objects.push(object);
        return object;
    });
    const gateLight = decorate("mesh_gate", "gate", GATE.x, GATE.y + 1.55, GATE.z);
    gateLight.castShadow = false;

    meshes.set("mesh_trunk", BrioMesh.createCylinder("mesh_trunk", 0.16, 0.22, 1, 6));
    meshes.set("mesh_leaves", BrioMesh.createCylinder("mesh_leaves", 0, 1, 1.5, 7));
    meshes.set("mesh_lamp", BrioMesh.createSphere("mesh_lamp", 0.28, 6));
    meshes.set("mesh_gate", BrioMesh.createBox("mesh_gate", 3.2, 3.1, 0.1));
    meshes.set("mesh_sea", BrioMesh.createPlane("mesh_sea", 240, 240, 12));

    return { meshes: [...meshes.values()], objects, ferries, lamps, gateLight };
}

/** A wedge that starts at its origin and rises by `height` along `length`, `width` across. */
function createWedge(length, height, width) {
    const [l, h, w] = [length, height, width / 2];
    const positions = [];
    const normals = [];
    const uvs = [];
    const face = (normal, ...corners) => {
        for (const [x, y, z] of corners) {
            positions.push(x, y, z);
            normals.push(...normal);
            uvs.push((normal[2] === 0 ? z : x) / 2, (normal[2] === 0 ? x : y) / 2);
        }
    };
    const size = Math.hypot(l, h);
    const up = [-h / size, l / size, 0];
    face(up, [0, 0, w], [l, h, w], [l, h, -w], [0, 0, w], [l, h, -w], [0, 0, -w]);
    face([0, 0, 1], [0, 0, w], [l, 0, w], [l, h, w]);
    face([0, 0, -1], [0, 0, -w], [l, h, -w], [l, 0, -w]);
    face([0, -1, 0], [0, 0, w], [0, 0, -w], [l, 0, -w], [0, 0, w], [l, 0, -w], [l, 0, w]);
    return new BrioMesh(
        "mesh_slope",
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array(uvs),
        new Uint16Array(positions.length / 3).map((_, i) => i),
    );
}

/** The island to come back to from `place`: the last one reached, which is the nearest safe one below the feet. */
export function safeIslandUnder(place) {
    return ISLANDS.find(
        ({ at, size, safe }) =>
            safe &&
            Math.abs(place.x - at[0]) < size[0] / 2 &&
            Math.abs(place.z - at[2]) < size[2] / 2 &&
            Math.abs(place.y - at[1]) < 0.3,
    );
}

/** Puts each ferry where it is at `time`. */
export function moveFerries(ferries, time) {
    for (const { object, from, to, size, seconds } of ferries) {
        // Slow at both ends, so the robot is not thrown off
        const way = 0.5 - 0.5 * Math.cos((time / seconds) * Math.PI * 2);
        object.transform.position = {
            x: from[0] + (to[0] - from[0]) * way,
            y: from[1] + (to[1] - from[1]) * way - size[1] / 2,
            z: from[2] + (to[2] - from[2]) * way,
        };
    }
}
