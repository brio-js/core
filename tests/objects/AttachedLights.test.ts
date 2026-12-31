import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type { RenderBackend } from "../../src/rendering/contracts/RenderBackend";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    type LightingEnvironment,
} from "../../src/rendering/lighting";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { buildGLB, packBuffers, type GLTFFixture } from "../helpers/glb";
import { createRecordingContext } from "../helpers/recordingContext";

function headlight(name = "car_lamp"): BrioLight {
    return new BrioLight(name, "spot", {
        position: { x: 0, y: 1, z: -2 },
        direction: { x: 0, y: 0, z: -1 },
    });
}

function rounded(values: Float32Array, count = 3): number[] {
    return Array.from(values.subarray(0, count), (value) => Math.round(value * 1000) / 1000 + 0);
}

describe("lights of an object", () => {
    it("move and turn with it", () => {
        const car = new BrioObject3D("car");
        const lamp = headlight();
        car.addLight(lamp);
        const env = buildLightingEnvironment([lamp], createLightingEnvironment());
        expect(rounded(env.punctualPositions)).toEqual([0, 1, -2]);

        const still = env.version;
        expect(buildLightingEnvironment([lamp], env).version).toBe(still);
        car.transform.position = { x: 10, y: 0, z: 0 };
        car.transform.rotation = { x: 0, y: Math.PI / 2, z: 0 };
        buildLightingEnvironment([lamp], env);
        expect(env.version).not.toBe(still);
        expect(rounded(env.punctualPositions)).toEqual([8, 1, 0]);
        expect(rounded(env.punctualDirections)).toEqual([-1, 0, 0]);
        // Detached, it is back to where its own settings say
        expect(car.removeLight(lamp)).toBe(true);
        expect(car.removeLight(lamp)).toBe(false);
        buildLightingEnvironment([lamp], env);
        expect(rounded(env.punctualPositions)).toEqual([0, 1, -2]);
    });

    it("belong to one object, and are found through its parents", () => {
        const [car, bus, door] = ["car", "bus", "door"].map((name) => new BrioObject3D(name));
        const lamp = headlight();
        door.addLight(lamp);
        expect(car.hasLights).toBe(false);
        car.addChild(door);
        expect(car.hasLights).toBe(true);
        bus.addLight(lamp);
        expect([car.hasLights, door.lights.length, lamp.parent]).toEqual([false, 0, bus]);
        car.addLight(headlight("other"));
        car.removeChild(door);
        expect([car.hasLights, door.hasLights]).toEqual([true, false]);
    });

    it("are copied with the object", () => {
        const car = new BrioObject3D("car");
        const lamp = headlight();
        lamp.intensity = 7;
        lamp.range = 12;
        car.addLight(lamp);
        const copy = BrioObject3D.clone(car, "taxi");
        const own = must(copy.lights[0]);
        expect(own).not.toBe(lamp);
        expect([own.name, own.type, own.intensity, own.range]).toEqual([
            "taxi_lamp",
            "spot",
            7,
            12,
        ]);
        expect({ ...own.position }).toEqual({ x: 0, y: 1, z: -2 });
        expect(own.parent).toBe(copy);
    });
});

describe("lights of an object in a game", () => {
    let environment: LightingEnvironment | undefined;

    beforeEach(() => {
        environment = undefined;
        stubCanvasContext(() => createRecordingContext().ctx);
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(
            fake<RenderBackend>({
                backendType: "webgl2",
                capabilities: {},
                init: async () => true,
                dispose: () => {},
                setLights: (value: LightingEnvironment) => {
                    environment = value;
                },
                beginPass: () => {},
                submit: () => {},
                endPass: () => {},
                present: () => {},
                finish: () => {},
                stats: { drawCalls: 0, triangles: 0, programs: 0 },
            }),
        );
    });
    afterEach(() => vi.restoreAllMocks());

    it("light the scene while it is there and visible", async () => {
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
        });
        const car = new BrioObject3D("car", "box", "mat");
        const lamp = headlight();
        car.addLight(lamp);
        game.preload(() => [BrioMesh.createBox("box"), new BrioMaterial("mat")]).load(() => [
            new BrioCamera3D("cam"),
            car,
        ]);
        await game.ready();
        const drawn = (): [number, number] => {
            game.renderFrame();
            const { punctualCount, directionalCount } = must(environment);
            return [punctualCount, directionalCount];
        };
        expect(drawn()).toEqual([1, 0]);
        // Registered in the game too, it still counts once
        game.addLight(lamp);
        expect(drawn()).toEqual([1, 0]);
        game.removeLight(lamp);
        // A hidden object takes its lights with it, and the default ones do not come back
        car.transform.visibility = false;
        expect(drawn()).toEqual([0, 0]);
        car.transform.visibility = true;
        car.removeLight(lamp);
        expect(drawn()).toEqual([0, 1]);
    });
});

describe("KHR_lights_punctual", () => {
    async function load(edit: (json: GLTFFixture) => void): Promise<BrioModel> {
        const { bin, views } = packBuffers([new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0])]);
        const light = (index: number): Record<string, unknown> => ({
            KHR_lights_punctual: { light: index },
        });
        const json: GLTFFixture = {
            asset: { version: "2.0" },
            extensionsUsed: ["KHR_lights_punctual"],
            extensionsRequired: ["KHR_lights_punctual"],
            extensions: {
                KHR_lights_punctual: {
                    lights: [
                        { type: "point", color: [1, 0, 0], intensity: Math.PI * 4, range: 6 },
                        { type: "spot", spot: { innerConeAngle: 0.25, outerConeAngle: 0.5 } },
                    ],
                },
            },
            buffers: [{ byteLength: bin.byteLength }],
            bufferViews: views,
            accessors: [{ bufferView: 0, componentType: 5126, count: 3, type: "VEC3" }],
            meshes: [{ name: "tri", primitives: [{ attributes: { POSITION: 0 } }] }],
            nodes: [
                { name: "post", mesh: 0, children: [1, 2] },
                { name: "bulb", translation: [0, 3, 0], extensions: light(0) },
                {
                    name: "beam",
                    rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
                    extensions: light(1),
                },
            ],
            scenes: [{ nodes: [0] }],
        };
        edit(json);
        vi.stubGlobal("fetch", () => Promise.resolve(new Response(buildGLB(json, bin))));
        return new BrioModel("mod", "lamp.glb").load();
    }
    afterEach(() => vi.unstubAllGlobals());

    it("gives the objects of a model the lights of their nodes, when asked", async () => {
        const model = await load(() => {});
        expect(model.warnings).toEqual([]);
        expect(model.instantiate("plain").hasLights).toBe(false);
        const root = model.instantiate("obj", { lights: true, lightScale: 0.5 });
        const lights: BrioLight[] = [];
        expect(root.collectLights(lights, 0)).toBe(2);
        const [bulb, beam] = lights;
        expect([bulb.name, bulb.type, bulb.color, bulb.range]).toEqual([
            "obj/bulb_light",
            "point",
            "rgb(255, 0, 0)",
            6,
        ]);
        // Candela over PI, then the scale
        expect(bulb.intensity).toBeCloseTo(2);
        expect(beam.angle).toBeCloseTo(0.5);
        expect(beam.penumbra).toBeCloseTo(0.5);
        const env = buildLightingEnvironment(lights, createLightingEnvironment());
        expect(rounded(env.punctualPositions)).toEqual([0, 3, 0]);
        // A light shines along -z of its node: turned by -90 degrees around x, down
        expect(rounded(env.punctualDirections.subarray(4))).toEqual([0, -1, 0]);
    });

    it("keeps the light of a model with a single node", async () => {
        const model = await load((json) => {
            json.nodes = [{ mesh: 0, extensions: { KHR_lights_punctual: { light: 0 } } }];
        });
        expect(model.instantiate("obj", { lights: true }).hasLights).toBe(true);
    });

    it("ignores references and values that are not valid", async () => {
        const model = await load((json) => {
            json.nodes[1].extensions = { KHR_lights_punctual: { light: 9 } };
            json.extensions = {
                KHR_lights_punctual: {
                    lights: [
                        null,
                        { type: "spot", intensity: "a", color: [-1], spot: { outerConeAngle: 99 } },
                    ],
                },
            };
        });
        expect(model.warnings.join()).toContain("node 1: its light");
        const lights: BrioLight[] = [];
        expect(model.instantiate("obj", { lights: true }).collectLights(lights, 0)).toBe(1);
        expect(lights[0].color).toBe("rgb(255, 255, 255)");
        expect(lights[0].angle).toBeCloseTo(Math.PI / 2);
        expect(lights[0].intensity).toBeCloseTo(1 / Math.PI);
    });
});
