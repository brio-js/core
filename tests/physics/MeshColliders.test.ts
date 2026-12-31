import { describe, it, expect, vi, beforeEach } from "vitest";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioCollision } from "../../src/math/BrioCollision";
import { BrioCollisionMesh } from "../../src/math/BrioCollisionMesh";
import * as Quaternion from "../../src/math/quat";
import type { Vec3 } from "../../src/math/vec3";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioCharacterBody3D } from "../../src/physics/BrioCharacterBody";
import { BrioPhysics } from "../../src/physics/BrioPhysics";
import { BrioRigidBody } from "../../src/physics/BrioRigidBody";
import { SpatialHash3D } from "../../src/physics/SpatialHash3D";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { must } from "../helpers/fake";
import { buildGLB, packBuffers } from "../helpers/glb";
import { createRecordingContext } from "../helpers/recordingContext";

const DT = 1 / 60;

/** Repeatable random numbers. */
function seeded(seed: number) {
    let state = seed;
    const next = () => {
        state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
        return state / 2 ** 32;
    };
    const range = (low: number, high: number) => low + (high - low) * next();
    const vector = (reach: number): Vec3 => ({
        x: range(-reach, reach),
        y: range(-reach, reach),
        z: range(-reach, reach),
    });
    const turn = () => {
        const q = { x: 0, y: 0, z: 0, w: 1 };
        return Quaternion.fromEuler(q, range(-3, 3), range(-3, 3), range(-3, 3));
    };
    return { range, vector, turn };
}

function physicsOf(objects: BrioObject3D[]) {
    return new BrioPhysics({
        forEachObject2D: () => undefined,
        forEachObject3D: (visit) => objects.forEach(visit),
        mesh: () => undefined,
        camera3D: () => undefined,
        width: 1,
        height: 1,
    });
}

type Shape = "box" | "sphere" | "capsule";

/** An object whose collider is centered on it. */
function shaped(shape: Shape, size: Vec3, at: Vec3, oriented = false) {
    const object = new BrioObject3D(`obj_${shape}`);
    const height = shape === "sphere" ? size.x : size.y;
    const depth = shape === "box" ? size.z : size.x;
    object.addCollider3D(
        shape,
        "solid",
        { x: -size.x / 2, y: -height / 2, z: -depth / 2 },
        { ...size },
    );
    if (oriented) must(object.collision).oriented = true;
    object.transform.position = at;
    return object;
}

function meshed(mesh: BrioCollisionMesh, at: Vec3 = { x: 0, y: 0, z: 0 }) {
    const object = new BrioObject3D("obj_mesh");
    object.addMeshCollider(mesh);
    object.transform.position = at;
    return object;
}

/** A square of `cells` x `cells` tiles of side `side`, whose height at a corner is `height(x, z)`. */
function terrain(cells: number, side: number, height: (x: number, z: number) => number) {
    const positions: number[] = [];
    const indices: number[] = [];
    for (let i = 0; i <= cells; i++) {
        for (let j = 0; j <= cells; j++) {
            const [x, z] = [(j - cells / 2) * side, (i - cells / 2) * side];
            positions.push(x, height(x, z), z);
            if (i === cells || j === cells) continue;
            const a = i * (cells + 1) + j;
            indices.push(a, a + cells + 1, a + 1, a + 1, a + cells + 1, a + cells + 2);
        }
    }
    return new BrioCollisionMesh("terrain", positions, indices);
}

const length = (v: Vec3) => Math.hypot(v.x, v.y, v.z);
const dot = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;
const minus = (a: Vec3, b: Vec3): Vec3 => ({ x: a.x - b.x, y: a.y - b.y, z: a.z - b.z });
const plus = (a: Vec3, b: Vec3, t = 1): Vec3 => ({
    x: a.x + b.x * t,
    y: a.y + b.y * t,
    z: a.z + b.z * t,
});

function expectVector(actual: Vec3, wanted: Vec3, digits = 5) {
    expect(actual.x).toBeCloseTo(wanted.x, digits);
    expect(actual.y).toBeCloseTo(wanted.y, digits);
    expect(actual.z).toBeCloseTo(wanted.z, digits);
}

describe("3D shapes next to the upright boxes and spheres (P-04)", () => {
    /** The same object twice: as the short code reads it, and as the code for every shape does. */
    const twins = (shape: "box" | "sphere", size: Vec3, at: Vec3) => [
        shaped(shape, size, at),
        shaped(shape, size, at, true),
    ];

    it("gives the same rays, casts and overlaps when it does not turn", () => {
        const random = seeded(1);
        let hits = 0;
        for (let round = 0; round < 400; round++) {
            const shape = round % 2 ? "box" : "sphere";
            const size = {
                x: random.range(0.2, 3),
                y: random.range(0.2, 3),
                z: random.range(0.2, 3),
            };
            const [upright, turned] = twins(shape, size, random.vector(2)).map((o) =>
                physicsOf([o]),
            );
            const origin = random.vector(6);
            const direction = minus(random.vector(2), origin);
            const radius = random.range(0.1, 1);
            const extent = { x: radius, y: 2 * radius, z: radius / 2 };
            const casts = [
                (p: BrioPhysics) => p.raycast3D(origin, direction),
                (p: BrioPhysics) => p.sphereCast3D(origin, radius, direction),
                (p: BrioPhysics) => p.boxCast3D(origin, extent, direction),
            ];
            for (const cast of casts) {
                const a = cast(upright);
                const b = cast(turned);
                expect(b === null).toBe(a === null);
                if (!a || !b || a.distance === 0) continue;
                hits++;
                expect(b.distance).toBeCloseTo(a.distance, 4);
                // Where an edge or corner is hit, two boxes have more than one normal
                if (cast === casts[2] && shape === "box") continue;
                expectVector(b.normal, a.normal, 3);
                expectVector(b.point, a.point, 3);
            }
            const overlaps = [
                (p: BrioPhysics) => p.overlapSphere3D(origin, radius * 4),
                (p: BrioPhysics) =>
                    p.overlapBox3D(origin, { x: radius * 5, y: radius * 5, z: radius * 5 }),
                (p: BrioPhysics) => p.overlapCapsule3D(origin, plus(origin, direction), radius),
            ];
            for (const overlap of overlaps) {
                expect(overlap(turned).length).toBe(overlap(upright).length);
            }
        }
        expect(hits).toBeGreaterThan(200);
    });

    it("gives the same push when it does not turn", () => {
        const random = seeded(2);
        let touching = 0;
        for (let round = 0; round < 400; round++) {
            const pick = (n: number) => (n % 2 ? "box" : "sphere");
            const size = () => ({
                x: random.range(0.5, 2),
                y: random.range(0.5, 2),
                z: random.range(0.5, 2),
            });
            const one = twins(pick(round), size(), random.vector(1));
            const two = twins(pick(round >> 1), size(), random.vector(1));
            const a = BrioCollision.computeMTV3D(one[0], two[0]);
            const b = BrioCollision.computeMTV3D(one[1], two[1]);
            expect(b === null).toBe(a === null);
            expect(BrioCollision.isColliding3D(one[1], two[1])).toBe(
                BrioCollision.isColliding3D(one[0], two[0]),
            );
            if (!a || !b) continue;
            touching++;
            expect(length(b)).toBeCloseTo(length(a), 5);
            expectVector(b, a, 5);
        }
        expect(touching).toBeGreaterThan(100);
    });

    it("moves two shapes of any kind and turn apart by the shortest way", () => {
        const random = seeded(3);
        const shapes: Shape[] = ["box", "sphere", "capsule"];
        let touching = 0;
        for (let round = 0; round < 600; round++) {
            const make = (n: number) => {
                const object = shaped(
                    shapes[n % 3],
                    { x: random.range(0.5, 1), y: random.range(1, 2), z: random.range(0.5, 2) },
                    random.vector(0.8),
                    true,
                );
                object.transform.quaternion = random.turn();
                return object;
            };
            const one = make(round);
            const two = make(Math.floor(round / 3));
            const push = BrioCollision.computeMTV3D(one, two);
            expect(BrioCollision.isColliding3D(one, two)).toBe(push !== null);
            if (!push) continue;
            touching++;
            const depth = length(push);
            const start = { ...one.transform.position };
            const touchesAt = (shift: Vec3, scale: number) => {
                one.transform.position = plus(start, shift, scale);
                return BrioCollision.isColliding3D(one, two);
            };
            // Just out after the push, still in just before it, and still in after a shorter push any other way
            expect(touchesAt(push, 1 + 1e-4 / depth)).toBe(false);
            expect(touchesAt(push, 1 - 1e-3)).toBe(true);
            for (let k = 0; k < 8; k++) {
                const way = random.vector(1);
                expect(touchesAt(way, (0.99 * depth) / length(way))).toBe(true);
            }
        }
        expect(touching).toBeGreaterThan(200);
    });

    it("stops a cast where the shapes begin to touch", () => {
        const random = seeded(4);
        let hits = 0;
        for (let round = 0; round < 300; round++) {
            const target = shaped(
                (["box", "sphere", "capsule"] as const)[round % 3],
                { x: 1, y: 2, z: 1.5 },
                random.vector(1),
                true,
            );
            target.transform.quaternion = random.turn();
            const physics = physicsOf([target]);
            const a = plus(random.vector(1), { x: 6, y: 0, z: 0 });
            const b = plus(a, random.vector(1));
            const direction = minus(random.vector(1.5), a);
            const unit = plus({ x: 0, y: 0, z: 0 }, direction, 1 / length(direction));
            const hit = physics.capsuleCast3D(a, b, 0.3, direction, 12);
            const touches = (t: number) =>
                physics.overlapCapsule3D(plus(a, unit, t), plus(b, unit, t), 0.3).length > 0;
            if (!hit) {
                for (let t = 0; t < 12; t += 0.1) expect(touches(t)).toBe(false);
                continue;
            }
            hits++;
            const distance = hit.distance;
            expect(length(hit.normal)).toBeCloseTo(1, 6);
            expect(dot(hit.normal, unit)).toBeLessThan(0);
            // The point is on the target
            expect(physics.overlapSphere3D(hit.point, 1e-5).length).toBe(1);
            expect(touches(distance - 1e-4)).toBe(false);
            expect(touches(distance + 1e-3) || touches(distance + 1e-2)).toBe(true);
        }
        expect(hits).toBeGreaterThan(100);
    });

    it("casts rays at capsules and turned boxes", () => {
        const capsule = shaped("capsule", { x: 1, y: 3, z: 0 }, { x: 0, y: 0, z: 0 });
        const box = shaped("box", { x: 2, y: 2, z: 2 }, { x: 10, y: 0, z: 0 }, true);
        box.transform.rotation = { x: 0, y: 0, z: Math.PI / 4 };
        const physics = physicsOf([capsule, box]);

        const side = must(physics.raycast3D({ x: -5, y: 0.8, z: 0 }, { x: 1, y: 0, z: 0 }));
        expect(side.object).toBe(capsule);
        expect(side.distance).toBeCloseTo(4.5, 9);
        expectVector(side.normal, { x: -1, y: 0, z: 0 });
        const top = must(physics.raycast3D({ x: 0, y: 5, z: 0 }, { x: 0, y: -2, z: 0 }));
        expect(top.distance).toBeCloseTo(3.5, 9);
        expectVector(top.normal, { x: 0, y: 1, z: 0 });
        const inside = must(physics.raycast3D({ x: 0, y: 1.2, z: 0 }, { x: 0, y: 1, z: 0 }));
        expect(inside.distance).toBe(0);
        expectVector(inside.normal, { x: 0, y: -1, z: 0 });
        expect(physics.raycast3D({ x: 0.45, y: 5, z: 0.45 }, { x: 0, y: -1, z: 0 })).toBeNull();

        // The corner of the turned box points up
        const corner = must(physics.raycast3D({ x: 10, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }));
        expect(corner.distance).toBeCloseTo(5 - Math.SQRT2, 5);
        const slope = must(physics.raycast3D({ x: 10.5, y: 5, z: 0 }, { x: 0, y: -1, z: 0 }));
        expectVector(slope.normal, { x: Math.SQRT1_2, y: Math.SQRT1_2, z: 0 });
    });

    it("sweeps the bounds of a turned box in the spatial hash", () => {
        const plank = shaped("box", { x: 10, y: 0.5, z: 0.5 }, { x: 0, y: 0, z: 0 }, true);
        const ball = shaped("sphere", { x: 1, y: 1, z: 1 }, { x: 0, y: 4, z: 0 });
        const hash = new SpatialHash3D(1);
        expect(hash.getPotentialPairs([plank, ball])).toHaveLength(0);
        plank.transform.rotation = { x: 0, y: 0, z: Math.PI / 2 };
        expect(hash.getPotentialPairs([plank, ball])).toHaveLength(1);
        expect(BrioCollision.isColliding3D(plank, ball)).toBe(true);
    });
});

describe("BrioCollisionMesh (P-04)", () => {
    it("keeps every triangle once and checks its input", () => {
        const mesh = terrain(20, 1, (x, z) => Math.sin(x) + Math.cos(z));
        expect(mesh.triangleCount).toBe(800);
        expect(mesh.min.x).toBe(-10);
        expect(mesh.max.z).toBe(10);
        const links = mesh.nodeLinks;
        const seen = new Uint8Array(800);
        for (let node = 0; node < links.length; node += 2) {
            for (let i = 0; i < links[node + 1]; i++) seen[links[node] + i]++;
        }
        expect(seen.every((times) => times === 1)).toBe(true);

        const corner = [0, 0, 0, 1, 0, 0, 0, 0, 1];
        const flat = new BrioCollisionMesh("one", [...corner, 0, 0, 0, 1, 0, 0, 2, 0, 0]);
        expect(flat.triangleCount).toBe(1);
        expect(JSON.stringify({ flat })).toBe('{"flat":"one"}');
        expect(() => new BrioCollisionMesh("bad", corner, [0, 1, 3])).toThrow(/no corner 3/);
        expect(() => new BrioCollisionMesh("bad", corner, [0, 1])).toThrow(/incomplete/);
        expect(() => new BrioCollisionMesh("bad", [NaN, ...corner.slice(1)])).toThrow(/number/);
        expect(() => new BrioCollisionMesh("bad", [])).toThrow(/no triangle/);
    });

    it("stays balanced when many triangles share a center", () => {
        const positions: number[] = [];
        for (let i = 0; i < 5000; i++) positions.push(-1, 0, -1, 1, 0, -1, 0, 0, 2);
        const mesh = new BrioCollisionMesh("stack", positions);
        const physics = physicsOf([meshed(mesh)]);
        const hit = must(physics.raycast3D({ x: 0, y: 3, z: 0 }, { x: 0, y: -1, z: 0 }));
        expect(hit.distance).toBeCloseTo(3, 9);
    });

    it("answers like a test of every triangle, whatever the transform", () => {
        const random = seeded(5);
        const positions: number[] = [];
        for (let i = 0; i < 300; i++) {
            const center = random.vector(5);
            for (let k = 0; k < 3; k++) {
                const { x, y, z } = plus(center, random.vector(0.8));
                positions.push(x, y, z);
            }
        }
        const place = (mesh: BrioCollisionMesh) => {
            const object = meshed(mesh, { x: 3, y: -2, z: 1 });
            object.transform.rotation = { x: 0.4, y: 1.1, z: -0.7 };
            object.transform.scale = { x: 1.5, y: -0.6, z: 1 };
            return object;
        };
        const whole = physicsOf([place(new BrioCollisionMesh("all", positions))]);
        const parts = physicsOf(
            Array.from({ length: 300 }, (_, i) =>
                place(new BrioCollisionMesh(`t${i}`, positions.slice(i * 9, i * 9 + 9))),
            ),
        );
        let hits = 0;
        for (let round = 0; round < 300; round++) {
            const origin = random.vector(12);
            const direction = minus(random.vector(4), origin);
            const size = { x: 0.3, y: 0.6, z: 0.4 };
            const casts = [
                (p: BrioPhysics) => p.raycast3D(origin, direction),
                (p: BrioPhysics) => p.sphereCast3D(origin, 0.3, direction),
                (p: BrioPhysics) => p.boxCast3D(origin, size, direction, 20),
            ];
            for (const cast of casts) {
                const wanted = cast(parts);
                const hit = cast(whole);
                expect(hit === null).toBe(wanted === null);
                if (!hit || !wanted) continue;
                hits++;
                expect(hit.distance).toBeCloseTo(wanted.distance, 5);
            }
            const near = random.vector(6);
            expect(whole.overlapSphere3D(near, 0.7).length > 0).toBe(
                parts.overlapSphere3D(near, 0.7).length > 0,
            );
        }
        expect(hits).toBeGreaterThan(300);
    });

    it("pushes shapes up from a floor of many triangles, never sideways", () => {
        const floor = meshed(terrain(16, 0.37, () => 0));
        const random = seeded(6);
        for (let round = 0; round < 200; round++) {
            const shape = (["box", "sphere", "capsule"] as const)[round % 3];
            const height = shape === "sphere" ? 0.8 : 1.6;
            const sunk = random.range(0.001, 0.1);
            const object = shaped(
                shape,
                { x: 0.8, y: 1.6, z: 0.8 },
                { x: random.range(-2, 2), y: height / 2 - sunk, z: random.range(-2, 2) },
            );
            const push = must(BrioCollision.computeMTV3D(object, floor));
            expectVector(push, { x: 0, y: sunk, z: 0 }, 5);
            // The other way round, the floor would have to go down
            expectVector(must(BrioCollision.computeMTV3D(floor, object)), {
                x: 0,
                y: -sunk,
                z: 0,
            });
        }
        expect(BrioCollision.computeMTV3D(floor, floor)).toBeNull();
        expect(BrioCollision.isColliding3D(floor, floor)).toBe(false);
    });

    it("takes a model with its nodes in place, without skinned and filtered ones", async () => {
        const model = await levelModel();
        const mesh = BrioCollisionMesh.fromModel(model);
        expect(mesh.triangleCount).toBe(2 + 12 + 12 + 12);
        const some = BrioCollisionMesh.fromModel(model, { filter: (name) => name === "Floor" });
        expect(some.triangleCount).toBe(2);
        expect(() => BrioCollisionMesh.fromModel(model, { filter: () => false })).toThrow();
        const flat = BrioCollisionMesh.fromMesh(BrioMesh.createBox("mesh_box", 2, 2, 2));
        expect([flat.name, flat.triangleCount, flat.max.y]).toEqual(["mesh_box", 12, 1]);
    });
});

/**
 * A level as an editor exports it: a floor, a ramp of 30 degrees, a ledge 0.25 high and a thin wall, each a node with a
 * transform of its own under a parent that is turned and scaled.
 */
async function levelModel(): Promise<BrioModel> {
    const box = BrioMesh.createBox("box", 1, 1, 1);
    const plane = [-0.5, 0, -0.5, -0.5, 0, 0.5, 0.5, 0, 0.5, 0.5, 0, -0.5];
    const { bin, views } = packBuffers([
        box.positions,
        new Uint16Array(box.indices),
        new Float32Array(plane),
        new Uint16Array([0, 1, 2, 0, 2, 3]),
    ]);
    const angle = Math.PI / 6;
    const json = {
        asset: { version: "2.0" },
        scene: 0,
        scenes: [{ nodes: [0] }],
        nodes: [
            // A quarter turn around Y and half the size: the children are given in this space
            {
                name: "Level",
                rotation: [0, Math.SQRT1_2, 0, Math.SQRT1_2],
                scale: [2, 2, 2],
                children: [1, 2, 3, 4],
            },
            { name: "Floor", mesh: 1, scale: [20, 1, 20] },
            {
                name: "Ramp",
                mesh: 0,
                translation: [0, 0, 2.5],
                rotation: [-Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)],
                scale: [2, 0.1, 4],
            },
            { name: "Ledge", mesh: 0, translation: [0, 0, -1.5], scale: [2, 0.25, 1] },
            { name: "Wall", mesh: 0, translation: [-3, 1, 0], scale: [0.02, 2, 20] },
        ],
        meshes: [
            { primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] },
            { primitives: [{ attributes: { POSITION: 2 }, indices: 3 }] },
        ],
        accessors: [
            { bufferView: 0, componentType: 5126, count: box.positions.length / 3, type: "VEC3" },
            { bufferView: 1, componentType: 5123, count: box.indices.length, type: "SCALAR" },
            { bufferView: 2, componentType: 5126, count: 4, type: "VEC3" },
            { bufferView: 3, componentType: 5123, count: 6, type: "SCALAR" },
        ],
        bufferViews: views,
        buffers: [{ byteLength: bin.byteLength }],
    };
    const file = buildGLB(json, bin);
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(file)));
    const model = await new BrioModel("level", "level.glb").load();
    vi.unstubAllGlobals();
    return model;
}

describe("walking on an imported level (P-04)", () => {
    let game: BrioGame;

    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
        game = new BrioGame({
            width: 200,
            height: 200,
            container: document.createElement("div"),
            dimension: "3d",
        });
    });

    async function level() {
        const model = await levelModel();
        const ground = model.instantiate("obj_level");
        ground.addMeshCollider(BrioCollisionMesh.fromModel(model));
        return game.addObject(ground);
    }

    /** A capsule 0.6 wide and 1.8 high whose feet are at the position of its object. */
    function hero(at: Vec3) {
        const object = game.addObject(new BrioObject3D("obj_hero"));
        object.addCollider3D(
            "capsule",
            "solid",
            { x: -0.3, y: 0, z: -0.3 },
            { x: 0.6, y: 1.8, z: 0.6 },
        );
        object.transform.position = at;
        const body = new BrioCharacterBody3D(object, game.physics, { stepHeight: 0.3 });
        const walk = (x: number, z: number, steps: number, each?: () => void) => {
            for (let i = 0; i < steps; i++) {
                body.velocity.x = x;
                body.velocity.z = z;
                // As games do: the climb of the last step does not carry on
                body.velocity.y = (body.isOnFloor ? 0 : body.velocity.y) - 20 * DT;
                body.moveAndSlide(DT);
                each?.();
            }
        };
        return { object, body, walk, position: object.transform.position };
    }

    it("lands, keeps its height over the seams, and climbs the ramp", async () => {
        const ground = await level();
        const { body, walk, position } = hero({ x: 0, y: 2, z: 3 });
        walk(0, 0, 60);
        expect(body.isOnFloor).toBe(true);
        expect(body.floorObject).toBe(ground);
        expect(position.y).toBeCloseTo(0.001, 4);
        walk(0.7, -1.3, 60, () => {
            expect(body.isOnWall).toBe(false);
            expect(position.y).toBeCloseTo(0.001, 4);
        });
        expect(position.x).toBeCloseTo(0.7, 3);

        // The ramp climbs from x = 5 along +X in the world, where the turned parent puts the file's +Z
        position.x = 0.5;
        position.z = 0;
        walk(3, 0, 110);
        expect(body.isOnFloor).toBe(true);
        expect(body.isOnWall).toBe(false);
        expectVector(body.floorNormal, { x: -0.5, y: Math.cos(Math.PI / 6), z: 0 }, 3);
        const height = position.y;
        walk(2, 0, 30);
        expect(position.y - height).toBeGreaterThan(0.3);
        // And down again without leaving the ground
        walk(-2, 0, 100, () => expect(body.isOnFloor).toBe(true));
    });

    it("steps onto the ledge and stops at the wall at any speed", async () => {
        await level();
        const { body, walk, position } = hero({ x: 0, y: 0.1, z: 0 });
        walk(0, 0, 10);
        walk(-2, 0, 75);
        expect(position.x).toBeLessThan(-1.9);
        expect(position.y).toBeCloseTo(0.251, 3);
        position.x = 0;
        position.y = 0.01;
        walk(0, 5000, 1);
        // The wall is 0.04 thick and stands at z = 6
        expect(body.isOnWall).toBe(true);
        expect(position.z).toBeCloseTo(6 - 0.02 - 0.3 - 0.001, 3);
        body.velocity.y = -5000;
        body.moveAndSlide(DT);
        expect(position.y).toBeCloseTo(0.001, 4);
    });

    it("carries bodies, raises events and moves with its object", async () => {
        const ground = await level();
        const ball = game.addObject(shaped("sphere", { x: 1, y: 1, z: 1 }, { x: 0, y: 1, z: 3 }));
        ball.body = new BrioRigidBody({ gravity: { x: 0, y: -10, z: 0 } });
        const touched = vi.fn();
        ball.onCollisionEnter(touched);
        for (let i = 0; i < 90; i++) game.step(1 / 60);
        expect(ball.transform.position.y).toBeCloseTo(0.5, 2);
        expect(ball.transform.position.x).toBeCloseTo(0, 6);
        expect(touched).toHaveBeenCalledWith(ground, ball);

        ground.transform.position = { x: 0, y: -3, z: 0 };
        const hit = must(game.physics.raycast3D({ x: 1, y: 1, z: 4 }, { x: 0, y: -1, z: 0 }, 50));
        expect(hit.distance).toBeCloseTo(4, 5);
        expect(hit.object).toBe(ground);
    });

    it("is copied by reference and saved by name", async () => {
        const ground = await level();
        const mesh = must(ground.collision).mesh;
        expect(must(BrioObject3D.clone(ground, "obj_copy").collision).mesh).toBe(mesh);
        must(ground.collision).groups = 4;
        game.saves.configure({
            storage: BrioStorage.namespace("mesh_colliders"),
        });
        await game.ready();
        await game.saves.save("slot");
        must(ground.collision).groups = 2;
        expect(must(await game.saves.load("slot")).warnings).toEqual([]);
        expect(ground.collision).toMatchObject({ shape: "mesh", groups: 4 });
        expect(must(ground.collision).mesh).toBe(mesh);

        const other = terrain(1, 1, () => 0);
        ground.addMeshCollider(other);
        expect(must(await game.saves.load("slot")).warnings).toEqual([
            "'obj_level' was saved with the collision mesh 'level', which it does not have now; kept its collider.",
        ]);
        expect(must(ground.collision).mesh).toBe(other);
    });
});
