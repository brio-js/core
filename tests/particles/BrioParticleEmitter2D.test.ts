import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { LayerView } from "../../src/cameras/layerView";
import { BrioLayer } from "../../src/core/BrioLayer";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioRandom } from "../../src/math/BrioRandom";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import {
    BrioParticleEmitter2D,
    type BrioParticleEmitter2DOptions,
} from "../../src/particles/BrioParticleEmitter2D";
import type { SpriteDraw } from "../../src/rendering/contracts/RenderBackend";
import { Affine2D } from "../../src/rendering/gpu/Affine2D";
import { stubCanvasContext } from "../helpers/canvas";
import { fake } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

function loaded(name: string, width = 20, height = 10): BrioSprite {
    const sprite = new BrioSprite(name, `./${name}.png`);
    Object.defineProperties(sprite.element, {
        complete: { value: true },
        naturalWidth: { value: width },
        naturalHeight: { value: height },
    });
    sprite.size = { x: width, y: height };
    return sprite;
}

const names = ["spr", "spr_a", "spr_b"];
const sprites = new Map(names.map((name) => [new BrioObject2D("o", name).spriteId, loaded(name)]));
const assets = { byId: (id: number) => sprites.get(id) };

/** An emitter seeded and advanced once by nothing, so `emit()` is the only source of particles. */
function emitter(options: Partial<BrioParticleEmitter2DOptions> = {}): BrioParticleEmitter2D {
    return new BrioParticleEmitter2D("fx", { sprite: "spr", seed: 1, spread: 0, ...options });
}
const random = new BrioRandom(1);

/** Copies of everything the emitter queues. */
function drawn(target: BrioParticleEmitter2D, matrix = new Affine2D()): SpriteDraw[] {
    const out: SpriteDraw[] = [];
    const record = fake<SpriteDraw>({ image: undefined, opacity: 1 });
    target.queue(
        (draw) => {
            out.push({ ...draw });
            return true;
        },
        matrix,
        record,
        assets,
    );
    // The record goes back to the sprites as it was
    expect([record.tint, record.additive]).toEqual([0xffffff, false]);
    return out;
}
const centerOf = (draw: SpriteDraw): [number, number] => [
    Math.round((draw.x + (draw.ux + draw.vx) / 2) * 1e3) / 1e3 + 0,
    Math.round((draw.y + (draw.uy + draw.vy) / 2) * 1e3) / 1e3 + 0,
];

describe("BrioParticleEmitter2D", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it("gives birth at its rate, whatever the length of the frames, and keeps to its capacity", () => {
        const steady = emitter({ rate: 100, lifetime: 10 });
        for (let i = 0; i < 60; i++) steady.advance([1 / 60], random);
        const slow = emitter({ rate: 100, lifetime: 10 });
        slow.advance([1], random);
        expect(Math.abs(steady.count - 100)).toBeLessThanOrEqual(1);
        expect(slow.count).toBe(100);
        slow.advance([5], random);
        expect(slow.count).toBe(slow.capacity);
        expect(slow.capacity).toBe(256);
    });

    it("spaces the births of one frame along the way", () => {
        const stream = emitter({ rate: 4, speed: 100, direction: 0, lifetime: 9 });
        stream.advance([1], random);
        expect(drawn(stream).map((draw) => centerOf(draw)[0])).toEqual([75, 50, 25, 0]);
    });

    it("kills particles at the end of their lives without changing the order", () => {
        const fx = emitter({ lifetime: [0.5, 1.5], capacity: 64 });
        fx.emit(64).advance([0], random);
        expect(fx.count).toBe(64);
        const before = drawn(fx).length;
        fx.advance([1], random);
        expect(fx.count).toBeGreaterThan(0);
        expect(fx.count).toBeLessThan(before);
        fx.advance([1], random);
        expect(fx.count).toBe(0);
    });

    it("runs bursts once per cycle, loops, and stops", () => {
        const bursts = [
            { time: 0, count: 3 },
            { time: 0.5, count: 2 },
        ];
        const once = emitter({ bursts, duration: 1, loop: false, lifetime: 100 });
        once.advance([0.25], random);
        expect(once.count).toBe(3);
        once.advance([0.5], random);
        expect(once.count).toBe(5);
        expect(once.isPlaying).toBe(true);
        once.advance([5], random);
        expect([once.count, once.isPlaying, once.isAlive]).toEqual([5, false, true]);
        once.play().advance([0.1], random);
        expect(once.count).toBe(8);

        const loop = emitter({ bursts, duration: 1, lifetime: 100 });
        loop.advance([2.75], random);
        expect(loop.count).toBe(15);
        loop.stop(true);
        loop.advance([1], random);
        expect([loop.count, loop.isAlive]).toEqual([0, false]);
        // A cycle of no length ends instead of running forever
        const empty = emitter({ bursts, duration: 0 });
        empty.advance([1], random);
        expect(empty.isPlaying).toBe(false);
    });

    it("moves by speed, gravity and drag", () => {
        const fx = emitter({ speed: 10, direction: 0, gravity: { x: 0, y: 20 }, lifetime: 9 });
        fx.transform.position = { x: 100, y: 50 };
        fx.emit(1).advance([0], random);
        expect(drawn(fx).map(centerOf)).toEqual([[100, 50]]);
        fx.advance([0.5], random);
        expect(drawn(fx).map(centerOf)).toEqual([[105, 55]]);

        const heavy = emitter({ speed: 100, direction: 0, drag: Math.LN2, lifetime: 9 });
        heavy.emit(1).advance([0], random);
        heavy.advance([1], random);
        expect(centerOf(drawn(heavy)[0])[0]).toBeCloseTo(50);
    });

    it("leaves particles behind in world space and takes them along in local space", () => {
        for (const space of ["world", "local"] as const) {
            const parent = new BrioObject2D("parent");
            const fx = emitter({ space, speed: 10, direction: 0, size: 8, lifetime: 9 });
            fx.transform.parent = parent.transform;
            parent.transform.position = { x: 10, y: 0 };
            parent.transform.scale = { x: 2, y: 2 };
            fx.transform.position = { x: 5, y: 5 };
            fx.emit(1).advance([0], random);
            fx.advance([1], random);
            // 10 px a second, twice as far under the scale
            expect(centerOf(drawn(fx)[0])).toEqual([40, 10]);
            expect(drawn(fx)[0].ux).toBeCloseTo(16);
            parent.transform.position = { x: 110, y: 0 };
            fx.advance([0], random);
            expect(centerOf(drawn(fx)[0])).toEqual([space === "world" ? 40 : 140, 10]);
        }
    });

    it("turns around its position, not around the middle of its sprite", () => {
        const fx = emitter({ speed: 10, direction: 0, lifetime: 9 });
        fx.transform.size = { x: 20, y: 10 };
        fx.transform.position = { x: 30, y: 40 };
        fx.transform.rotation = Math.PI / 2;
        fx.emit(1).advance([0], random);
        fx.advance([1], random);
        expect(centerOf(drawn(fx)[0])).toEqual([30, 50]);
    });

    it("draws size, color, opacity and sprites over the life", () => {
        const fx = emitter({
            sprite: ["spr_a", "spr_b"],
            size: 10,
            sizeOverLife: [1, 3],
            colorOverLife: ["#ff0000", "rgb(0, 0, 255)"],
            opacityOverLife: [1, 0],
            blend: "additive",
            lifetime: 1,
        });
        fx.transform.opacity = 0.5;
        fx.emit(1).advance([0], random);
        const [young] = drawn(fx);
        expect([young.ux, young.vy, young.opacity, young.tint, young.additive]).toEqual([
            10,
            5,
            0.5,
            0xff0000,
            true,
        ]);
        expect(young.image).toBe(assets.byId(new BrioObject2D("o", "spr_a").spriteId)?.element);
        fx.advance([0.5], random);
        const [old] = drawn(fx);
        expect([old.ux, old.opacity, old.tint]).toEqual([20, 0.25, 0x800080]);
        expect(old.image).toBe(assets.byId(new BrioObject2D("o", "spr_b").spriteId)?.element);
    });

    it("gives birth inside its shape", () => {
        const offsets = (options: Partial<BrioParticleEmitter2DOptions>): [number, number][] => {
            const fx = emitter({ capacity: 200, ...options });
            fx.emit(200).advance([0], random);
            return drawn(fx).map(centerOf);
        };
        const ring = offsets({ shape: { type: "circle", radius: 30, edge: true } });
        for (const [x, y] of ring) expect(Math.hypot(x, y)).toBeCloseTo(30, 1);
        const disc = offsets({ shape: { type: "circle", radius: 30 } }).map(([x, y]) =>
            Math.hypot(x, y),
        );
        expect(Math.max(...disc)).toBeLessThanOrEqual(30);
        // Evenly over the area: half of them are outside 0.7 of the radius
        expect(disc.filter((d) => d > 21.2).length).toBeGreaterThan(70);
        const box = offsets({ shape: { type: "box", width: 40, height: 10 } });
        expect(Math.max(...box.map(([x]) => Math.abs(x)))).toBeGreaterThan(15);
        expect(Math.max(...box.map(([, y]) => Math.abs(y)))).toBeLessThanOrEqual(5);
    });

    it("is culled by where its particles are, not by its own place", () => {
        const fx = emitter({ speed: 100, direction: 0, lifetime: 9, size: 10 });
        const view = new LayerView();
        Object.assign(view, { left: 200, right: 300, top: -50, bottom: 50 });
        expect(fx.isVisibleIn(view)).toBe(false);
        fx.emit(1).advance([0], random);
        drawn(fx);
        fx.advance([0], random);
        expect(fx.isVisibleIn(view)).toBe(false);
        fx.advance([2.5], random);
        expect(fx.isVisibleIn(view)).toBe(true);
        fx.transform.visibility = false;
        expect(fx.isVisibleIn(view)).toBe(false);
    });

    it("rejects a color it cannot read", () => {
        expect(() => emitter({ colorOverLife: ["tomato"] })).toThrow(/'tomato' is not a color/);
    });

    it("copies its settings, not its particles", () => {
        const fx = emitter({ rate: 5, capacity: 9 });
        fx.rate = 7;
        fx.emit(3).advance([0], random);
        const copy = BrioObject2D.clone(fx, "copy");
        expect(copy).toBeInstanceOf(BrioParticleEmitter2D);
        if (!(copy instanceof BrioParticleEmitter2D)) return;
        expect([copy.rate, copy.capacity, copy.count]).toEqual([7, 9, 0]);
    });

    it("hands the emitter to the 2D canvas when the GPU refuses its image", () => {
        const fx = emitter();
        fx.emit(2).advance([0], random);
        const record = fake<SpriteDraw>({ image: undefined, opacity: 1 });
        expect(fx.queue(() => false, new Affine2D(), record, assets)).toBe(-1);
    });

    it("draws on a 2D context, with at most 1000 particles and one warning", () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        const { ctx, calls } = createRecordingContext();
        const fx = emitter({ capacity: 1200, blend: "additive" });
        fx.emit(1200).advance([0], random);
        fx.drawOn(ctx, assets);
        fx.drawOn(ctx, assets);
        expect(calls.filter((call) => call.name === "drawImage")).toHaveLength(2000);
        expect(warn).toHaveBeenCalledTimes(1);
    });
});

describe("Particles in a game", () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    /** Where the particles are after a second of a game with `seed`, and what the canvas drew of them. */
    async function play(seed: number): Promise<{ at: [number, number][]; images: number }> {
        const recorder = createRecordingContext();
        stubCanvasContext((type) => (type === "2d" ? recorder.ctx : null));
        const game = new BrioGame({
            width: 320,
            height: 180,
            container: document.createElement("div"),
            dimension: "2d",
            renderBackend: "canvas2d",
            renderer2D: "canvas2d",
            seed,
        });
        const image = loaded("spr");
        game.loadedGameSprites.set("spr", image);
        // A static layer keeps no picture of what changes in every frame
        game.addLayer(new BrioLayer({ name: "fx", order: 1, policy: "static" }));
        const fx = new BrioParticleEmitter2D("fx", {
            sprite: "spr",
            rate: 60,
            speed: [10, 50],
            lifetime: [0.2, 2],
        });
        fx.transform.position = { x: 160, y: 90 };
        game.addObject(fx, "fx");
        game.load(() => []);
        await game.ready();
        for (let i = 0; i < 59; i++) game.step(1 / 60);
        recorder.calls.length = 0;
        game.step(1 / 60);
        const images = recorder.calls.filter(
            (call) => call.name === "drawImage" && call.args[0] === image.element,
        ).length;
        expect(images).toBe(fx.count);
        const at = drawn(fx).map(centerOf);
        return { at, images };
    }

    it("are the same in two runs with the same seed", async () => {
        const first = await play(5);
        expect(first.images).toBeGreaterThan(20);
        expect(await play(5)).toEqual(first);
        expect((await play(6)).at).not.toEqual(first.at);
    });
});
