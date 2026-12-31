import { beforeEach, describe, expect, it, vi } from "vitest";
import { resolveWorld, type PersistedWorld } from "../../src/core/BrioPersistedState";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { invalid, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

let namespaceCount = 0;

/** The same game every time, as a page builds it after a reload: a sun, and a car with a lamp on its roof. */
async function buildGame(storage = BrioStorage.namespace(`lights_${namespaceCount++}`)) {
    const game = new BrioGame({
        width: 64,
        height: 64,
        container: document.createElement("div"),
        dimension: "hybrid",
    });
    game.saves.configure({ storage });
    const sun = new BrioLight("sun", "directional", { intensity: 1, castShadow: true });
    const car = new BrioObject3D("car");
    const roof = new BrioObject3D("roof");
    const lamp = new BrioLight("lamp", "point", { range: 5, color: "#ff0000" });
    car.addChild(roof.addLight(lamp));
    game.load(() => [car]);
    await game.ready();
    game.addLight(sun);
    return { game, sun, car, roof, lamp, storage };
}

describe("lights in snapshots (R-12)", () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(
            () => createRecordingContext().ctx as never,
        );
    });

    it("captures every setting as plain data", () => {
        const light = new BrioLight("a", "spot", { angle: 0.4, shadow: { size: 3 } });
        const state = light.captureState();
        const json: unknown = JSON.parse(JSON.stringify(state));
        expect(json).toEqual(state);
        const other = new BrioLight("b", "spot");
        const before = other.version;
        other.restoreState(state);
        expect(other.captureState()).toEqual(state);
        expect(other.version).toBeGreaterThan(before);
        light.position.x = 9;
        expect(state.position.x).toBe(0);
    });

    it("restores settings, removed lights and lights of objects, and drops those added since", async () => {
        const { game, sun, car, roof, lamp } = await buildGame();
        game.createCheckpoint();
        sun.intensity = 0.1;
        sun.shadow = { size: 4 };
        game.removeLight(sun);
        lamp.position.y = 50;
        car.addLight(lamp);
        roof.addLight(new BrioLight("extra", "point"));
        game.addLight(new BrioLight("flash", "point"));

        game.restoreCheckpoint();
        expect([...game.lights.keys()]).toEqual(["sun"]);
        expect([sun.intensity, sun.shadow.size]).toEqual([1, 15]);
        expect(car.lights).toEqual([]);
        expect(roof.lights).toEqual([lamp]);
        expect([lamp.parent, lamp.position.y]).toEqual([roof, 3]);
        game.end();
    });

    it("moves a light between the game and an object", async () => {
        const { game, sun, car } = await buildGame();
        game.createCheckpoint();
        game.removeLight(sun);
        car.addLight(sun);
        game.restoreCheckpoint();
        expect([sun.parent, car.lights.length, game.lights.get("sun")]).toEqual([
            undefined,
            0,
            sun,
        ]);
        game.end();
    });

    it("restores the lights of a scene", () => {
        const scene = new BrioScene("cave");
        const torch = new BrioLight("torch", "point", { intensity: 5 });
        scene.addLight(torch);
        const state = scene.captureState();
        torch.enabled = false;
        scene.removeLight(torch);
        scene.restoreState(state);
        expect(scene.lights.get("torch")).toBe(torch);
        expect(torch.enabled).toBe(true);
    });

    it("saves them: a reloaded page matches lights by name and makes the missing ones", async () => {
        const first = await buildGame();
        first.sun.intensity = 0.25;
        first.lamp.color = "#00ff00";
        first.game.addLight(new BrioLight("flare", "point", { position: { x: 7, y: 8, z: 9 } }));
        await first.game.saves.save("slot");
        first.game.end();

        const second = await buildGame(first.storage);
        const loaded = must(await second.game.saves.load("slot"));
        expect(loaded.warnings).toEqual([]);
        expect(second.game.lights.get("sun")).toBe(second.sun);
        expect(second.sun.intensity).toBe(0.25);
        expect(second.roof.lights).toEqual([second.lamp]);
        expect(second.lamp.color).toBe("#00ff00");
        const flare = must(second.game.lights.get("flare"));
        expect([flare.type, flare.position.x, flare.position.z]).toEqual(["point", 7, 9]);
        second.game.end();
    });

    describe("in save data", () => {
        const lookup = {
            object2D: () => undefined,
            object3D: () => undefined,
            layer: () => undefined,
            tileMap: () => undefined,
            light: () => undefined,
        };
        const world = (lights?: unknown): PersistedWorld => ({
            bytes: 0,
            objects2D: [],
            objects3D: [],
            parts3D: [],
            tileMaps: [],
            ...(lights === undefined ? {} : { lights: invalid(lights) }),
        });
        const state = new BrioLight("a", "point").captureState();
        const resolve = (lights?: unknown, warnings: string[] = []) =>
            resolveWorld(world(lights), [new Uint8Array(1)], lookup, warnings);

        it("may be missing, as in saves of older versions, which leave the lights alone", () => {
            expect(resolve().lights).toBeUndefined();
        });

        it("are refused when malformed", () => {
            const bad = (entry: unknown, message: RegExp) =>
                expect(() => resolve([entry])).toThrow(message);
            bad({ name: "a", type: "laser", state }, /no known type/);
            bad({ name: 3, type: "point", state }, /light name is not a string/);
            bad({ name: "a", type: "point" }, /color is not a string/);
            bad({ name: "a", type: "point", state: { ...state, range: null } }, /range/);
            bad(
                { name: "a", type: "point", state: { ...state, position: { x: 1 } } },
                /position.y/,
            );
            expect(() => resolve({})).toThrow(/lights is not a list/);
        });

        it("are left out with a warning when their object is missing", () => {
            const warnings: string[] = [];
            const entry = { name: "a", type: "point", object: "gone", state };
            expect(resolve([entry], warnings).lights).toEqual([]);
            expect(warnings).toEqual(["Object 'gone' of the light 'a' is missing; left out."]);
        });
    });
});
