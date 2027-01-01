import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioShader } from "../../src/assets/BrioShader";
import { Matrix4 } from "../../src/math/index";
import { BrioLight } from "../../src/objects/BrioLight";
import { DrawQueue, type DrawItem } from "../../src/rendering/gpu/DrawQueue";
import { SHADOW_CAST, SHADOW_RECEIVE } from "../../src/rendering/contracts/RenderBackend";
import {
    casterFeatures,
    FEATURE_ALPHA_TEST,
    FEATURE_CAST,
    FEATURE_ENVIRONMENT,
    FEATURE_MAP,
    FEATURE_SHADOW,
    FEATURE_SHADOW_ATLAS,
    FEATURE_SKINNED,
} from "../../src/rendering/gpu/MaterialFeatures";
import { MAX_SHADOW_ATLAS, ShadowAtlas } from "../../src/rendering/gpu/ShadowAtlas";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    MAX_SHADOW_VIEWS,
    PUNCTUAL_SHADOW_FLOATS,
} from "../../src/rendering/lighting";
import { fake } from "../helpers/fake";

const MESH = BrioMesh.createBox("crate");
const MATERIAL = new BrioMaterial("mat");
const BEND = "void vertex(inout vec3 position, inout vec3 normal) { position.x += TIME; }";

function caster(x: number, y: number, z: number, radius = 1): DrawItem {
    const world = new Float32Array(Matrix4.create());
    world[12] = x;
    world[13] = y;
    world[14] = z;
    return fake<DrawItem>({
        mesh: MESH,
        material: MATERIAL,
        castsShadow: true,
        instances: undefined,
        world,
        worldBits: new Int32Array(world.buffer),
        sphere: new Float64Array([x, y, z, radius]),
        poseId: 0,
        poseVersion: 0,
        castFeatures: 0,
        castShader: undefined,
    });
}

function queueOf(items: DrawItem[]): DrawQueue {
    return fake<DrawQueue>({
        list: fake({ opaque: items, opaqueCount: items.length }),
        meshId: () => 1,
        materialId: () => 1,
        textureId: () => 1,
    });
}

function atlasOf(...lights: BrioLight[]): ShadowAtlas {
    const atlas = new ShadowAtlas();
    atlas.configure(buildLightingEnvironment(lights, createLightingEnvironment()));
    return atlas;
}

/** A camera at `(0, 5, 10)` that looks at the origin. */
function viewProjection(x = 0): Float32Array {
    const view = Matrix4.lookAt(
        Matrix4.create(),
        { x, y: 5, z: 10 },
        { x, y: 0, z: 0 },
        { x: 0, y: 1, z: 0 },
    );
    const projection = Matrix4.perspective(Matrix4.create(), 1, 4 / 3, 0.1, 200);
    return new Float32Array(Matrix4.multiply(Matrix4.create(), projection, view));
}

/** Runs a pass and lists the tiles it draws. */
function pass(atlas: ShadowAtlas, items: DrawItem[], camera = viewProjection()): number[] {
    if (!atlas.collect(queueOf(items))) return [];
    atlas.fit(camera, 0, false);
    atlas.plan();
    return Array.from({ length: atlas.viewCount }, (_, v) => v).filter((v) => atlas.stale[v] === 1);
}

const lamp = (name: string, x = 0, shadow = {}): BrioLight =>
    new BrioLight(name, "point", {
        position: { x, y: 3, z: 0 },
        range: 8,
        castShadow: true,
        shadow,
    });
const spot = (name: string, shadow = {}): BrioLight =>
    new BrioLight(name, "spot", {
        position: { x: 0, y: 6, z: 0 },
        direction: { x: 0, y: -1, z: 0 },
        angle: 0.5,
        range: 10,
        castShadow: true,
        shadow,
    });
const sun = (shadow = {}): BrioLight =>
    new BrioLight("sun", "directional", {
        direction: { x: 0.3, y: -1, z: 0.2 },
        castShadow: true,
        shadow,
    });

afterEach(() => vi.restoreAllMocks());

describe("ShadowAtlas", () => {
    it("gives the whole texture to a directional light that is alone", () => {
        const atlas = atlasOf(sun({ resolution: 1024 }));
        expect([atlas.viewCount, atlas.size, atlas.multiple]).toEqual([1, 1024, false]);
        expect([...atlas.tiles.subarray(0, 3)]).toEqual([0, 0, 1024]);
        expect(atlasOf().viewCount).toBe(0);
    });

    it.each([
        ["a lamp", [lamp("a")]],
        ["a sun with cascades, lamps and a spot", [sun({ cascades: 4 }), lamp("a"), spot("s")]],
        [
            "tiles of several sizes",
            [sun({ cascades: 2, resolution: 2048 }), lamp("a", 0, { resolution: 128 }), spot("s")],
        ],
    ])("places the tiles of %s without overlaps", (_, lights) => {
        const atlas = atlasOf(...lights);
        expect(atlas.multiple).toBe(true);
        expect(atlas.size).toBeLessThanOrEqual(MAX_SHADOW_ATLAS);
        const { tiles } = atlas;
        for (let a = 0; a < atlas.viewCount; a++) {
            const [x, y, size] = tiles.subarray(a * 3, a * 3 + 3);
            expect(size).toBeGreaterThan(0);
            expect(Math.max(x, y) + size).toBeLessThanOrEqual(atlas.size);
            for (let b = 0; b < a; b++) {
                const [x2, y2, size2] = tiles.subarray(b * 3, b * 3 + 3);
                const apart =
                    x + size <= x2 || x2 + size2 <= x || y + size <= y2 || y2 + size2 <= y;
                expect(apart, `tiles ${a} and ${b}`).toBe(true);
            }
        }
    });

    it("halves the largest tiles until all of them fit", () => {
        const atlas = atlasOf(
            sun({ cascades: 4, resolution: 4096 }),
            lamp("a", 0, { resolution: 256 }),
        );
        expect(atlas.size).toBe(MAX_SHADOW_ATLAS);
        expect(atlas.tiles[2]).toBe(1024);
        expect(atlas.tiles[4 * 3 + 2]).toBe(256);
    });

    it("draws a tile again only when a caster inside it or its light changes", () => {
        const atlas = atlasOf(lamp("a"));
        const below = caster(0, 0, 0);
        const right = caster(5, 3, 0);
        expect(pass(atlas, [below, right])).toEqual([0, 1, 2, 3, 4, 5]);
        expect(pass(atlas, [below, right])).toEqual([]);
        // The camera changes the order of the draws
        expect(pass(atlas, [right, below], viewProjection(3))).toEqual([]);
        below.world[12] = 0.2;
        below.sphere[0] = 0.2;
        expect(pass(atlas, [below, right])).toEqual([3]);
        below.poseVersion++;
        expect(pass(atlas, [below, right])).toEqual([3]);
        // One that leaves the scene
        expect(pass(atlas, [below])).toEqual([0]);
        // Out of reach of the lamp
        expect(pass(atlas, [below, caster(40, 0, 0)])).toEqual([]);
        atlas.invalidate();
        expect(pass(atlas, [below])).toHaveLength(6);
    });

    it("draws again for a shader that bends a caster, and for another cutoff", () => {
        const atlas = atlasOf(sun());
        const item = caster(0, 0, 0);
        const stale = (): boolean => {
            atlas.collect(queueOf([item]));
            atlas.fit(viewProjection(), 0, false);
            atlas.plan();
            return atlas.stale[0] === 1;
        };
        item.castFeatures = FEATURE_CAST | FEATURE_ALPHA_TEST | FEATURE_MAP;
        item.material = new BrioMaterial("mat_cut", { alphaCutoff: 0.5 });
        expect([stale(), stale()]).toEqual([true, false]);
        item.material.alphaCutoff = 0.25;
        expect([stale(), stale()]).toEqual([true, false]);
        item.castShader = new BrioShader("shd", { vertex: BEND });
        expect([stale(), stale()]).toEqual([true, true]);
    });

    it("keeps the tiles of a light without automatic updates until it asks", () => {
        const light = spot("s", { autoUpdate: false });
        const environment = createLightingEnvironment();
        const atlas = new ShadowAtlas();
        atlas.configure(buildLightingEnvironment([light], environment));
        const box = caster(0, 0, 0);
        expect(pass(atlas, [box])).toEqual([0]);
        box.world[12] = 0.5;
        expect(pass(atlas, [box])).toEqual([]);
        light.updateShadow();
        atlas.configure(buildLightingEnvironment([light], environment));
        expect(pass(atlas, [box])).toEqual([0]);
        expect(pass(atlas, [box])).toEqual([]);
    });

    it("draws again on request, whatever changed", () => {
        const light = lamp("a");
        const environment = createLightingEnvironment();
        const atlas = new ShadowAtlas();
        atlas.configure(buildLightingEnvironment([light], environment));
        const box = caster(0, 0, 0);
        pass(atlas, [box]);
        light.updateShadow();
        atlas.configure(buildLightingEnvironment([light], environment));
        expect(pass(atlas, [box])).toHaveLength(6);
        expect(pass(atlas, [box])).toEqual([]);
    });

    it("selects the casters that reach a tile, and those of unknown size", () => {
        const atlas = atlasOf(lamp("a"));
        const right = caster(5, 3, 0);
        const unknown = caster(-5, 3, 0, -1);
        pass(atlas, [right, unknown]);
        expect(atlas.select(0)).toBe(2);
        expect(atlas.selected[0]).toBe(right);
        expect(atlas.select(1)).toBe(1);
        expect(atlas.selected[0]).toBe(unknown);
    });

    it("says when nothing casts", () => {
        const atlas = atlasOf(lamp("a"));
        const glass = caster(0, 0, 0);
        glass.castsShadow = false;
        expect(atlas.collect(queueOf([glass]))).toBe(false);
    });

    it("covers the view with cascades that grow with the distance, whatever the clip depth", () => {
        const atlas = atlasOf(sun({ cascades: 3, range: 60 }));
        const camera = viewProjection();
        const widths = (): number[] =>
            [0, 1, 2].map(
                (v) =>
                    2 /
                    Math.hypot(atlas.matrices[v][0], atlas.matrices[v][4], atlas.matrices[v][8]),
            );
        atlas.fit(camera, 0, false);
        const [a, b, c] = widths();
        expect(a).toBeLessThan(b);
        expect(b).toBeLessThan(c);
        // A point 12 units ahead of the camera is inside one of the maps
        const inside = (v: number, x: number, y: number, z: number): boolean => {
            const m = atlas.matrices[v];
            return [0, 1, 2].every(
                (row) => Math.abs(m[row] * x + m[4 + row] * y + m[8 + row] * z + m[12 + row]) <= 1,
            );
        };
        expect([0, 1, 2].some((v) => inside(v, 0, 0, 0))).toBe(true);
        expect(inside(0, 0, 0, -40)).toBe(false);
        expect(inside(2, 0, 0, -40)).toBe(true);
        // The size of a cascade does not follow the camera, so that its texels do not either
        atlas.fit(viewProjection(7.3), 0, false);
        const moved = widths();
        expect(moved[0]).toBeCloseTo(a, 3);
        expect(moved[1]).toBeCloseTo(b, 3);
        expect(moved[2]).toBeCloseTo(c, 3);
    });

    it("writes matrices that lead to the tile of the view", () => {
        const atlas = atlasOf(spot("s"), lamp("a", 20));
        for (const zeroToOne of [false, true]) {
            atlas.fit(viewProjection(), 0, zeroToOne);
            const m = atlas.block.subarray(4, 20);
            // The axis of the spot is the middle of its tile, and its range the end of the depth
            const at = [0, 1, 2, 3].map((row) => m[4 + row] * -4 + m[12 + row]);
            const [x, y, size] = atlas.tiles;
            expect(at[0] / at[3]).toBeCloseTo((x + size / 2) / atlas.size, 5);
            expect(at[1] / at[3]).toBeCloseTo((y + size / 2) / atlas.size, 5);
            expect(at[2] / at[3]).toBeCloseTo(1, 4);
        }
    });
});

describe("lights with shadows", () => {
    it("gives shadow maps in list order and warns about the lights left without", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const environment = buildLightingEnvironment(
            [sun({ cascades: 3 }), lamp("a"), lamp("b"), lamp("c"), spot("s")],
            createLightingEnvironment(),
        );
        // 3 cascades, 6 + 6 sides, and the spot: the third lamp does not fit
        expect(environment.punctualShadowCount).toBe(3);
        expect([0, 1, 2, 3].map((i) => environment.punctualCones[i * 4 + 2])).toEqual([
            4, 10, 0, 16,
        ]);
        expect(MAX_SHADOW_VIEWS).toBe(16);
        expect(warn).toHaveBeenCalledTimes(1);
        expect(String(warn.mock.calls[0])).toContain("'c'");
    });

    it("reaches as far as the light, or its shadow distance without a range", () => {
        const far = new BrioLight("far", "point", { castShadow: true, shadow: { distance: 25 } });
        const environment = buildLightingEnvironment(
            [lamp("near"), far],
            createLightingEnvironment(),
        );
        expect(environment.punctualShadows[1]).toBe(8);
        expect(environment.punctualShadows[PUNCTUAL_SHADOW_FLOATS + 1]).toBe(25);
    });
});

describe("casters of a DrawQueue", () => {
    const IDENTITY = Matrix4.create();

    /** A queue of a backend with GLSL, whose materials all have a texture that is loaded. */
    function queueWith(...draws: { material: BrioMaterial; only?: boolean; flags?: number }[]) {
        const queue = new DrawQueue({
            mapFeatures: () => FEATURE_MAP,
            shaderOf: ({ shader }) => (typeof shader === "object" ? shader : undefined),
            vertexHook: (shader) => shader.vertex,
            onSkinsFull: () => {},
        });
        queue.litFeatures = FEATURE_ENVIRONMENT;
        const shadows = FEATURE_SHADOW | FEATURE_SHADOW_ATLAS;
        for (const { material, only, flags = SHADOW_CAST | SHADOW_RECEIVE } of draws) {
            if (only) queue.addCaster(MESH, material, IDENTITY);
            else
                queue.add(
                    MESH,
                    material,
                    IDENTITY,
                    1,
                    flags,
                    new Float32Array(IDENTITY),
                    0,
                    shadows,
                );
        }
        queue.list.sort();
        return queue;
    }
    const features = (queue: DrawQueue): number[] =>
        queue.list.opaque.slice(0, queue.list.opaqueCount).map((item) => item.castFeatures);

    it("have a program of their own when a shader bends them or their texture cuts them out", () => {
        const bent = new BrioMaterial("bent", { shader: new BrioShader("shd", { vertex: BEND }) });
        const cut = new BrioMaterial("cut", { alphaCutoff: 0.5 });
        const colored = new BrioMaterial("colored", {
            shader: new BrioShader("shd", { fragment: "void surface(inout BrioSurface s) {}" }),
        });
        const clipped = new BrioMaterial("clipped", {
            shader: new BrioShader("shd", { vertex: "void clip(inout vec4 position) {}" }),
        });
        for (const only of [false, true]) {
            expect(features(queueWith({ material: MATERIAL, only }))).toEqual([0]);
            expect(features(queueWith({ material: colored, only }))).toEqual([0]);
            expect(features(queueWith({ material: clipped, only }))).toEqual([0]);
            expect(features(queueWith({ material: bent, only }))).toEqual([FEATURE_CAST]);
            expect(features(queueWith({ material: cut, only }))).toEqual([
                FEATURE_CAST | FEATURE_ALPHA_TEST | FEATURE_MAP,
            ]);
        }
        expect(casterFeatures(FEATURE_SKINNED | FEATURE_MAP, true)).toBe(
            FEATURE_CAST | FEATURE_SKINNED,
        );
        expect(casterFeatures(FEATURE_ALPHA_TEST, false)).toBe(0);
    });

    it("merge across materials only while their meshes are their shapes", () => {
        const plain = [new BrioMaterial("a"), new BrioMaterial("b")];
        const cut = ["a", "b"].map((name) => new BrioMaterial(name, { alphaCutoff: 0.5 }));
        const runs = (materials: BrioMaterial[]): number => {
            const queue = queueWith(...materials.map((material) => ({ material })));
            return queue.casterRunEnd(queue.list.opaque, 0, queue.list.opaqueCount);
        };
        expect(runs(plain)).toBe(2);
        expect(runs(cut)).toBe(1);
        expect(runs([cut[0], cut[0]])).toBe(2);
    });

    it("do not merge with an object of the same material that receives no shadow", () => {
        const queue = queueWith(
            { material: MATERIAL },
            { material: MATERIAL, flags: SHADOW_CAST },
            { material: MATERIAL },
        );
        // The two that receive shadows are next to each other, whatever the order of the draws
        const first = queue.list.opaque[0].features & FEATURE_SHADOW ? 2 : 1;
        expect(queue.opaqueRunEnd(0)).toBe(first);
        expect(queue.opaqueRunEnd(first)).toBe(3);
    });
});
