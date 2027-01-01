import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioAtlas } from "../../src/assets/BrioAtlas";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioSpriteSheet } from "../../src/assets/BrioSpriteSheet";
import { BrioTexture } from "../../src/assets/BrioTexture";
import { BrioLayer } from "../../src/core/BrioLayer";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLight2D } from "../../src/objects/BrioLight2D";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type { RenderBackend } from "../../src/rendering/contracts/RenderBackend";
import { Affine2D } from "../../src/rendering/gpu/Affine2D";
import {
    MAX_SPRITE_LIGHTS,
    SPRITE_LIGHT_FLOATS,
    spriteLightFloats,
} from "../../src/rendering/gpu/SpriteLights";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createRecordingContext, type RecordedCall } from "../helpers/recordingContext";

const AREA = [0, 0, 200, 100];

function block(): Float32Array {
    const data = new Float32Array(SPRITE_LIGHT_FLOATS);
    data.fill(1, 0, 3);
    return data;
}

const round = (values: ArrayLike<number>): number[] =>
    Array.from(values, (value) => Math.round(value * 1000) / 1000 + 0);

describe("BrioLight2D", () => {
    it("has the defaults of a white lamp for every layer", () => {
        const light = new BrioLight2D("lamp");
        expect([light.type, light.color, light.energy, light.range, light.height]).toEqual([
            "point",
            "#ffffff",
            1,
            128,
            32,
        ]);
        expect(light.layerMask).toBe(0xffffffff);
        expect(light.blend).toBe("add");
        expect(light.light2D).toBe(light);
        expect(new BrioObject2D("box").light2D).toBeUndefined();
    });

    it("rejects colors it cannot read and takes no negative amounts", () => {
        expect(() => new BrioLight2D("lamp", { color: "red" })).toThrow(TypeError);
        const light = new BrioLight2D("lamp", { color: "#123" });
        expect(() => (light.color = "nope")).toThrow(TypeError);
        expect(light.color).toBe("#123");
        light.energy = -1;
        light.range = Number.NaN;
        expect([light.energy, light.range]).toEqual([0, 0]);
        expect(light.reaches(1)).toBe(false);
    });

    it("reaches the layers of its mask while it can be seen", () => {
        const light = new BrioLight2D("lamp", { layerMask: 0b110 });
        expect([1, 2, 4, 8].map((mask) => light.reaches(mask))).toEqual([false, true, true, false]);
        light.layerMask = 0x80000000;
        expect(light.layerMask).toBe(0x80000000);
        expect(light.reaches(0x80000000 | 0)).toBe(true);
        light.transform.opacity = 0;
        expect(light.reaches(0x80000000 | 0)).toBe(false);
        light.transform.opacity = 1;
        light.transform.visibility = false;
        expect(light.reaches(0x80000000 | 0)).toBe(false);
    });

    it("copies and restores its settings", () => {
        const light = new BrioLight2D("lamp", {
            color: "#ff8000",
            energy: 2,
            range: 50,
            height: 10,
            layerMask: 3,
            blend: "mix",
        });
        const copy = BrioObject2D.clone(light, "copy") as BrioLight2D;
        expect(copy).toBeInstanceOf(BrioLight2D);
        const settings = (l: BrioLight2D) => [
            l.type,
            l.color,
            l.energy,
            l.range,
            l.height,
            l.layerMask,
            l.blend,
        ];
        expect(settings(copy)).toEqual(["point", "#ff8000", 2, 50, 10, 3, "mix"]);
        const state = light.captureState();
        light.color = "#000000";
        light.energy = 0;
        light.range = 1;
        light.height = 1;
        light.layerMask = 1;
        light.blend = "sub";
        light.restoreState(state);
        expect(settings(light)).toEqual(settings(copy));
        const night = new BrioLight2D("night", { type: "global" });
        expect((BrioObject2D.clone(night, "other") as BrioLight2D).type).toBe("global");
    });

    it("describes a lamp in the pixels of the canvas", () => {
        const parent = new BrioObject2D("hero");
        parent.transform.position = { x: 20, y: 10 };
        const light = new BrioLight2D("lamp", {
            color: "#ff8000",
            energy: 2,
            range: 40,
            height: 10,
        });
        light.transform.parent = parent.transform;
        light.transform.position = { x: 5, y: 0 };
        light.transform.opacity = 0.5;
        const data = block();
        // Two canvas pixels per world pixel
        expect(light.addPoint(data, new Affine2D().set(2, 0, 0, 2, 4, 0), AREA)).toBe(true);
        expect(data[3]).toBe(1);
        expect(spriteLightFloats(data)).toBe(16);
        expect(round(data.subarray(4, 16))).toEqual([
            ...[54, 20, 20, 0],
            // A distance of 80 canvas pixels is one range
            ...[0.013, 0, 0, 0.013],
            ...[1, 0.502, 0, 1],
        ]);
    });

    it("measures the range of a turned and stretched view", () => {
        const light = new BrioLight2D("lamp", { range: 10 });
        const data = block();
        const view = new Affine2D().set(2, 0, 0, 2, 50, 50);
        view.rotate(0.7);
        view.scale(1, 3);
        light.addPoint(data, view, AREA);
        const [m0, m1, m2, m3] = data.subarray(8, 12);
        // The end of the range along each axis of the world is one unit away
        for (const [x, y] of [
            [10, 0],
            [0, 10],
        ]) {
            const dx = view.a * x + view.c * y;
            const dy = view.b * x + view.d * y;
            expect(Math.hypot(m0 * dx + m1 * dy, m2 * dx + m3 * dy)).toBeCloseTo(1, 4);
        }
    });

    it("leaves out lamps that do not reach the view, and those beyond the capacity", () => {
        const view = new Affine2D();
        const data = block();
        const light = new BrioLight2D("lamp", { range: 30 });
        for (const [x, y] of [
            [-31, 50],
            [231, 50],
            [100, -31],
            [100, 131],
        ]) {
            light.transform.position = { x, y };
            expect(light.addPoint(data, view, AREA)).toBe(true);
        }
        expect(data[3]).toBe(0);
        light.transform.position = { x: -29, y: 50 };
        for (let i = 0; i < MAX_SPRITE_LIGHTS; i++)
            expect(light.addPoint(data, view, AREA)).toBe(true);
        expect(data[3]).toBe(MAX_SPRITE_LIGHTS);
        expect(light.addPoint(data, view, AREA)).toBe(false);
        light.range = 0;
        expect(light.addPoint(data, view, AREA)).toBe(true);
    });

    it("joins the ambient color in the three blends", () => {
        const ambient = (blend: "add" | "sub" | "mix", energy: number) => {
            const data = Float32Array.of(0.5, 0.5, 0.5, 0);
            new BrioLight2D("night", {
                type: "global",
                color: "#ff0000",
                energy,
                blend,
            }).addAmbient(data);
            return round(data);
        };
        expect(ambient("add", 0.25)).toEqual([0.75, 0.5, 0.5, 0]);
        expect(ambient("sub", 0.75)).toEqual([0, 0.5, 0.5, 0]);
        expect(ambient("mix", 0.5)).toEqual([0.75, 0.25, 0.25, 0]);
        expect(ambient("mix", 4)).toEqual([1, 0, 0, 0]);
    });
});

describe("lights of a layer", () => {
    it("follows the lights among its objects", () => {
        const layer = new BrioLayer({ name: "world", order: 0 });
        const lamp = new BrioLight2D("lamp");
        const other = new BrioLight2D("other");
        for (const object of [new BrioObject2D("box"), lamp, other]) layer.addObject(object);
        expect(layer.lights).toEqual([lamp, other]);
        layer.removeObject(lamp);
        expect(layer.lights).toEqual([other]);
    });

    it("keeps the interface out of the light by default", () => {
        expect(new BrioLayer({ name: "world", order: 0 }).lightMask).toBe(1);
        expect(new BrioLayer({ name: "hud", order: 0, policy: "ui" }).lightMask).toBe(0);
        const layer = new BrioLayer({ name: "sky", order: 0, lightMask: 0xffffffff });
        expect(layer.lightMask).toBe(0xffffffff);
    });
});

describe("normal maps of sprites", () => {
    it("come from the sheet or the atlas and stay with the copies", () => {
        const map = new BrioTexture("./relief.png");
        const sheet = new BrioSpriteSheet("sheet", "./sheet.png", 16, 16, 2, 1);
        sheet.normalMap = map;
        expect(sheet.createCellSprites().map((sprite) => sprite.normalMap)).toEqual([map, map]);
        const atlas = new BrioAtlas("atlas", 32, 32, "./atlas.png", {
            box: { x: 0, y: 0, width: 8, height: 8 },
        });
        expect(atlas.createSprite("box").normalMap).toBeUndefined();
        atlas.normalMap = map;
        const sprite = atlas.createSprite("box");
        expect(sprite.normalMap).toBe(map);
        expect(BrioSprite.clone(sprite).normalMap).toBe(map);
    });
});

describe("lights in a frame", () => {
    let calls: RecordedCall[];
    let sent: (number[] | undefined)[];

    beforeEach(() => {
        sent = [];
        const recording = createRecordingContext();
        calls = recording.calls;
        stubCanvasContext(() => recording.ctx);
    });
    afterEach(() => {
        vi.restoreAllMocks();
    });

    /** A game whose backend draws sprites, unless `gpu` is false. */
    async function start(gpu: boolean, content: (game: BrioGame) => void): Promise<BrioGame> {
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(
            fake<RenderBackend>({
                backendType: gpu ? "webgl2" : "canvas2d",
                capabilities: { gpu, sprites2D: gpu, textures: gpu },
                init: vi.fn(async () => true),
                beginSprites: () => true,
                drawSprite: () => true,
                endSprites: vi.fn(),
                present: vi.fn(),
                dispose: vi.fn(),
                setSpriteLights: (lights: Float32Array | undefined) =>
                    sent.push(lights && round(lights.subarray(0, spriteLightFloats(lights)))),
            }),
        );
        const game = new BrioGame({
            width: 200,
            height: 100,
            container: document.createElement("div"),
            pixelRatio: 1,
        });
        game.load(() => {
            content(game);
            return [];
        });
        await game.ready();
        sent.length = 0;
        calls.length = 0;
        game.renderFrame();
        return game;
    }

    it("gives every layer the lights of its mask, where they are seen on their own layer", async () => {
        await start(true, (game) => {
            game.addLayer(
                new BrioLayer({
                    name: "far",
                    order: -1,
                    policy: "parallax",
                    scrollFactor: { x: 0.5, y: 0.5 },
                }),
            );
            game.addLayer(new BrioLayer({ name: "sky", order: 1, lightMask: 2 }));
            game.addLayer(new BrioLayer({ name: "hud", order: 2, policy: "ui" }));
            const lamp = new BrioLight2D("lamp", { layerMask: 1, range: 20 });
            lamp.transform.position = { x: 60, y: 40 };
            game.addObject(lamp);
            game.addObject(new BrioLight2D("night", { type: "global", color: "#000000" }));
        });
        expect(sent).toHaveLength(4);
        const [far, world, sky, hud] = sent;
        expect(far).toEqual(world);
        expect(must(world).slice(0, 6)).toEqual([0, 0, 0, 1, 60, 40]);
        expect(sky).toEqual([0, 0, 0, 0]);
        expect(hud).toBeUndefined();
    });

    it("sends nothing while no light changes the colors", async () => {
        await start(true, (game) => {
            const lamp = new BrioLight2D("lamp");
            lamp.transform.position = { x: 5000, y: 0 };
            game.addObject(lamp);
            game.addObject(new BrioLight2D("day", { type: "global" }));
        });
        expect(sent).toEqual([undefined]);
    });

    it("warns once about the lamps that do not fit", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => {});
        const game = await start(true, (game) => {
            for (let i = 0; i <= MAX_SPRITE_LIGHTS; i++) game.addObject(new BrioLight2D(`l${i}`));
        });
        game.renderFrame();
        expect(must(sent[0])[3]).toBe(MAX_SPRITE_LIGHTS);
        expect(report.mock.calls.filter(([, text]) => text.includes("point lights"))).toHaveLength(
            1,
        );
    });

    it("multiplies the layer on the 2D canvas and warns about lamps", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => {});
        await start(false, (game) => {
            game.addObject(new BrioLight2D("night", { type: "global", color: "#334455" }));
            game.addObject(new BrioLight2D("lamp"));
        });
        expect(sent).toEqual([]);
        const fill = calls.find((call) => call.name === "fillRect" && call.args[2] === 200);
        expect(fill?.args).toEqual([0, 0, 200, 100]);
        expect(report.mock.calls.filter(([, text]) => text.includes("BrioLight2D"))).toHaveLength(
            1,
        );
    });
});
