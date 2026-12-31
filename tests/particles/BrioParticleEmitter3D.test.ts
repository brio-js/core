import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioRandom } from "../../src/math/BrioRandom";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import {
    BrioParticleEmitter3D,
    type BrioParticleEmitter3DOptions,
} from "../../src/particles/BrioParticleEmitter3D";
import { BrioAssetIdTable } from "../../src/ecs/BrioAssetIdTable";
import { INSTANCE_FLOATS } from "../../src/rendering/gpu/RenderSubmission";
import { stubCanvasContext } from "../helpers/canvas";
import { createRecordingContext } from "../helpers/recordingContext";

type Point = [x: number, y: number, z: number];

function loaded(name: string, src = "sheet.png", x = 0): BrioSprite {
    const sprite = new BrioSprite(name, src);
    Object.defineProperties(sprite.element, {
        complete: { value: true },
        naturalWidth: { value: 40 },
        naturalHeight: { value: 10 },
    });
    sprite.sourceRect = { x, y: 0, width: 20, height: 10 };
    return sprite;
}

const sprites = new Map(
    [loaded("spr"), loaded("spr_next", "sheet.png", 20), loaded("spr_other", "other.png")].map(
        (sprite) => [BrioAssetIdTable.shared.intern(sprite.name), sprite],
    ),
);
const assets = { byId: (id: number) => sprites.get(id) };
const random = new BrioRandom(1);

function emitter(options: Partial<BrioParticleEmitter3DOptions> = {}): BrioParticleEmitter3D {
    return new BrioParticleEmitter3D("fx", { sprite: "spr", seed: 1, spread: 0, ...options });
}

/** The records the GPU gets, one array of 16 numbers per particle. */
function records(target: BrioParticleEmitter3D): number[][] {
    if (!target.prepare(assets)) return [];
    const { data, count } = target.particles;
    return Array.from({ length: count }, (_, i) =>
        Array.from(data.subarray(i * INSTANCE_FLOATS, i * INSTANCE_FLOATS + 16)),
    );
}
const rounded = (value: number): number => Math.round(value * 1e3) / 1e3 + 0;
const places = (target: BrioParticleEmitter3D): Point[] =>
    records(target).map(([x, y, z]) => [rounded(x), rounded(y), rounded(z)]);

/** Where `count` particles are after `seconds`. */
function after(options: Partial<BrioParticleEmitter3DOptions>, seconds: number): Point[] {
    const fx = emitter({ lifetime: 9, capacity: 400, ...options });
    fx.emit(400).advance([0], random);
    fx.advance([seconds], random);
    return places(fx);
}

describe("BrioParticleEmitter3D", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("moves by direction, gravity and drag", () => {
        const fx = emitter({ speed: 2, gravity: { x: 0, y: 0, z: -4 }, lifetime: 9 });
        fx.transform.position = { x: 1, y: 2, z: 3 };
        fx.emit(1).advance([0], random);
        expect(places(fx)).toEqual([[1, 2, 3]]);
        fx.advance([0.5], random);
        // Up by default
        expect(places(fx)).toEqual([[1, 3, 2]]);
        const heavy = emitter({
            speed: 10,
            direction: { x: 5, y: 0, z: 0 },
            drag: Math.LN2,
            lifetime: 9,
        });
        heavy.emit(1).advance([0], random);
        heavy.advance([1], random);
        expect(places(heavy)[0][0]).toBeCloseTo(5);
    });

    it("spreads its directions in a cone, everywhere by default", () => {
        const all = after({ speed: 1, spread: undefined }, 1);
        for (const [x, y, z] of all) expect(Math.hypot(x, y, z)).toBeCloseTo(1, 2);
        // Evenly over the sphere: as many below as above
        const below = all.filter(([, y]) => y < 0).length;
        expect(below).toBeGreaterThan(160);
        expect(below).toBeLessThan(240);
        for (const direction of [
            { x: 1, y: 0, z: 0 },
            { x: 0, y: -1, z: 0 },
            { x: 0, y: 0, z: 1 },
        ]) {
            const cone = after({ speed: 1, direction, spread: 0.6 }, 1).map(
                ([x, y, z]) => x * direction.x + y * direction.y + z * direction.z,
            );
            expect(Math.min(...cone)).toBeGreaterThanOrEqual(Math.cos(0.3) - 1e-3);
            expect(Math.min(...cone)).toBeLessThan(Math.cos(0.25));
        }
    });

    it("gives birth inside its shape", () => {
        const ball = after({ shape: { type: "sphere", radius: 2 } }, 0);
        const reach = ball.map(([x, y, z]) => Math.hypot(x, y, z));
        expect(Math.max(...reach)).toBeLessThanOrEqual(2.001);
        // Evenly over the volume: half of them are outside 0.79 of the radius
        expect(reach.filter((r) => r > 1.587).length).toBeGreaterThan(160);
        for (const [x, y, z] of after({ shape: { type: "sphere", radius: 2, edge: true } }, 0))
            expect(Math.hypot(x, y, z)).toBeCloseTo(2, 2);
        const box = after({ shape: { type: "box", width: 4, height: 1, depth: 2 } }, 0);
        const widest = (axis: 0 | 1 | 2) => Math.max(...box.map((p) => Math.abs(p[axis])));
        expect([widest(0) > 1.8, widest(1) <= 0.5, widest(2) > 0.9]).toEqual([true, true, true]);
        const direction = { x: 1, y: 0, z: 0 };
        for (const [x, y, z] of after(
            { direction, shape: { type: "circle", radius: 3, edge: true } },
            0,
        )) {
            expect(x).toBe(0);
            expect(Math.hypot(y, z)).toBeCloseTo(3, 2);
        }
    });

    it("widens from a disc in the shape of a cone", () => {
        const shape = { type: "cone", radius: 1, angle: Math.PI / 2 } as const;
        const born = after({ shape, speed: 1 }, 0);
        const later = after({ shape, speed: 1 }, 1);
        born.forEach(([x, , z], i) => {
            const part = Math.hypot(x, z);
            // Leaves the axis by an angle that grows to 45 degrees at the rim, straight away from the middle
            const lean = (part * Math.PI) / 4;
            expect(later[i][1]).toBeCloseTo(Math.cos(lean), 2);
            expect(Math.hypot(later[i][0], later[i][2])).toBeCloseTo(part + Math.sin(lean), 2);
        });
    });

    it("leaves particles behind in world space and takes them along in local space", () => {
        for (const space of ["world", "local"] as const) {
            const cart = new BrioObject3D("cart", "");
            const fx = emitter({ space, speed: 1, size: 3, lifetime: 9 });
            cart.addChild(fx);
            cart.transform.position = { x: 10, y: 0, z: 0 };
            cart.transform.scale = { x: 2, y: 2, z: 2 };
            // Up is now toward the camera
            cart.transform.rotation = { x: Math.PI / 2, y: 0, z: 0 };
            fx.emit(1).advance([0], random);
            fx.advance([1], random);
            expect(places(fx)).toEqual([[10, 0, 2]]);
            expect(records(fx)[0][3]).toBeCloseTo(6);
            const version = fx.particles.version;
            fx.prepare(assets);
            // Written once for all the cameras of a frame
            expect(fx.particles.version).toBe(version);
            cart.transform.position = { x: 20, y: 0, z: 0 };
            expect(places(fx)).toEqual([[space === "world" ? 10 : 20, 0, 2]]);
            expect(fx.particles.version).toBe(space === "world" ? version : version + 1);
        }
    });

    it("writes size, turn, color, opacity and frames over the life", () => {
        const fx = emitter({
            sprite: ["spr", "spr_next"],
            size: 2,
            sizeOverLife: [1, 3],
            rotation: 1,
            spin: 2,
            colorOverLife: ["#ff0000", "#0000ff"],
            opacityOverLife: [1, 0],
            blend: "additive",
        });
        fx.emit(1).advance([0], random);
        const [young] = records(fx);
        expect(young.slice(3, 7)).toEqual([2, 1, 0.5, 1]);
        // Half a pixel inside the first cell of 40 by 10 pixels
        [0.0125, 0.05, 0.4875, 0.95].forEach((edge, i) => expect(young[8 + i]).toBeCloseTo(edge));
        expect(young.slice(12)).toEqual([1, 0, 0, 1]);
        fx.advance([0.5], random);
        const [old] = records(fx);
        expect(old.slice(3, 7)).toEqual([4, 2, 0.5, 0.5]);
        expect(old[8]).toBeCloseTo(0.5125);
        // Half of each in sRGB is a fifth of the light
        expect(old[12]).toBeCloseTo(0.216, 2);
        expect(old[14]).toBeCloseTo(0.216, 2);
    });

    it("reports the sphere around its particles", () => {
        const fx = emitter({ speed: 1, size: 0, lifetime: 9 });
        expect(fx.prepare(assets)).toBeUndefined();
        fx.emit(1).advance([0], random);
        fx.advance([4], random);
        fx.emit(1).advance([0], random);
        fx.prepare(assets);
        expect(Array.from(fx.sphere)).toEqual([0, 2, 0, 2]);
        expect(Array.from(fx.center.subarray(12, 15))).toEqual([0, 2, 0]);
    });

    it("draws the first sprite in place of one from another image, with one warning", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const fx = emitter({ sprite: ["spr", "spr_other"] });
        fx.emit(1).advance([0], random);
        const [before] = records(fx);
        fx.advance([0.6], random);
        const [later] = records(fx);
        fx.advance([0.1], random);
        records(fx);
        expect(later.slice(8, 12)).toEqual(before.slice(8, 12));
        expect(warn).toHaveBeenCalledTimes(1);
    });

    it("plays, stops and copies like the 2D emitter", () => {
        const fx = emitter({ rate: 10, capacity: 5, autoPlay: false, lifetime: 9 });
        fx.advance([1], random);
        expect([fx.count, fx.isPlaying, fx.isAlive]).toEqual([0, false, false]);
        fx.play().advance([1], random);
        expect([fx.count, fx.capacity, fx.isPlaying]).toEqual([5, 5, true]);
        fx.stop().advance([1], random);
        expect([fx.count, fx.isAlive]).toEqual([5, true]);
        fx.stop(true);
        expect([fx.count, fx.isAlive]).toEqual([0, false]);
        fx.rate = 7;
        const copy = BrioObject3D.clone(fx, "copy");
        expect(copy).toBeInstanceOf(BrioParticleEmitter3D);
        if (!(copy instanceof BrioParticleEmitter3D)) return;
        expect([copy.rate, copy.capacity, copy.count]).toEqual([7, 5, 0]);
        expect(() => emitter({ colorOverLife: ["tomato"] })).toThrow(
            /BrioParticleEmitter3D: 'tomato' is not a color/,
        );
    });
});

describe("3D particles in a game", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("advance once per frame wherever the emitter hangs, stop with their scene, and are drawn on 2D", async () => {
        const recorder = createRecordingContext();
        Object.assign(recorder.ctx, { canvas: { width: 100, height: 100 } });
        stubCanvasContext((type) => (type === "2d" ? recorder.ctx : null));
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
            renderBackend: "canvas2d",
            seed: 3,
        });
        const image = loaded("spr");
        game.loadedGameSprites.set("spr", image);
        const make = (name: string, x = 0) => {
            const fx = new BrioParticleEmitter3D(name, { sprite: "spr", lifetime: 9, size: 1 });
            fx.transform.position = { x, y: 0, z: 0 };
            return fx.emit(1);
        };
        const root = make("root");
        const cart = new BrioObject3D("cart", "");
        const child = make("child", 500);
        cart.addChild(child);
        const held = make("held");
        const camera = new BrioCamera3D("cam", {
            projection: "orthographic",
            orthoSize: 5,
            position: { x: 0, y: 0, z: 10 },
            target: { x: 0, y: 0, z: 0 },
        });
        const scene = new BrioScene("menu").load(() => [held]);
        game.load(() => [camera]);
        game.addScene(scene);
        game.addObject(root);
        game.addObject(cart);
        game.setScene("menu");
        await game.ready();
        game.pause();
        scene.pause();
        recorder.calls.length = 0;
        game.step(0.1);
        expect([root.count, child.count, held.count]).toEqual([1, 1, 0]);
        // One particle in view: ten pixels a unit, half as high as wide, in the middle of the canvas
        const drawn = recorder.calls.filter(
            (call) => call.name === "drawImage" && call.args[0] === image.element,
        );
        const sizes = drawn.map((call) => call.args.slice(5).map((edge) => rounded(Number(edge))));
        expect(sizes).toEqual([[-5, -2.5, 10, 5]]);
        expect(game.renderStats.objects3DCulled).toBe(1);
        scene.resume();
        game.step(0.1);
        expect(held.count).toBe(1);
    });
});
