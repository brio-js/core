import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLight, type BrioLightOptions } from "../../src/objects/BrioLight";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import {
    SHADOW_RECEIVE,
    type RenderBackend,
    type RenderPassParameters,
} from "../../src/rendering/contracts/RenderBackend";
import { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    MAX_LIGHTS_PER_DRAW,
    MAX_PUNCTUAL_LIGHTS,
    type LightingEnvironment,
} from "../../src/rendering/lighting";
import { ALL_LIGHTS, LightPicker, writeLightSet } from "../../src/rendering/lightSelection";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createFakeWebGL2 } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";

/** `count` point lights along the x axis, one unit apart. */
function row(count: number, options: BrioLightOptions = {}): BrioLight[] {
    return Array.from(
        { length: count },
        (_, i) =>
            new BrioLight(`lamp_${i}`, "point", { ...options, position: { x: i, y: 0, z: 0 } }),
    );
}

/** Lights of a set, as shaders read them. */
function unpack(low: number, high: number): number[] {
    const out = new Float32Array(MAX_LIGHTS_PER_DRAW);
    writeLightSet(out, 0, low, high);
    return Array.from(out).filter((index) => index >= 0);
}

function pick(lights: BrioLight[], x: number, y: number, z: number, radius: number): number[] {
    const picker = new LightPicker();
    picker.begin(buildLightingEnvironment(lights, createLightingEnvironment()));
    picker.pick(Float64Array.of(x, y, z, radius));
    return unpack(picker.low, picker.high);
}

describe("LightPicker", () => {
    it("keeps the eight strongest of nine lights", () => {
        const lights = row(9);
        // Next to light 0: the farthest one is left out
        expect(pick(lights, 0, 0, 0, 0.5)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
        expect(pick(lights, 8, 0, 0, 0.5)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
        // A strong light counts from afar, and the weakest near one goes instead
        lights[8].intensity = 500;
        lights[3].intensity = 0.001;
        expect(pick(lights, 0, 0, 0, 0.5)).toEqual([0, 1, 2, 4, 5, 6, 7, 8]);
    });

    it("chooses nothing while every light fits in a draw", () => {
        const picker = new LightPicker();
        picker.begin(buildLightingEnvironment(row(8), createLightingEnvironment()));
        expect(picker.active).toBe(false);
        expect(picker.low).toBe(ALL_LIGHTS);
        expect(unpack(picker.low, picker.high)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
    });

    it("leaves out lights whose range or cone does not reach the sphere", () => {
        const lights = row(12, { range: 2 });
        expect(pick(lights, 0, 0, 0, 0.5)).toEqual([0, 1, 2]);
        expect(pick(lights, 50, 0, 0, 0.5)).toEqual([]);
        lights[0] = new BrioLight("up", "spot", {
            position: { x: 0, y: 1, z: 0 },
            direction: { x: 0, y: 1, z: 0 },
        });
        lights[1] = new BrioLight("down", "spot", {
            position: { x: 0, y: 3, z: 0 },
            direction: { x: 0, y: -1, z: 0 },
        });
        expect(pick(lights, 0, 0, 0, 0.5)).toEqual([1, 2]);
    });

    it("holds the last light of a full pass in each place of a set", () => {
        const lights = row(MAX_PUNCTUAL_LIGHTS);
        const last = Array.from({ length: 8 }, (_, i) => MAX_PUNCTUAL_LIGHTS - 8 + i);
        expect(pick(lights, 63, 0, 0, 0.1)).toEqual(last);
    });
});

describe("lights at scale", () => {
    let submitted: { low: number; high: number; x: number }[] = [];
    let environments: number[] = [];

    beforeEach(() => {
        submitted = [];
        environments = [];
        stubCanvasContext(() => createRecordingContext().ctx);
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            capabilities: {},
            init: async () => true,
            dispose: () => {},
            setLights: (environment: LightingEnvironment) => {
                environments.push(environment.punctualCount);
            },
            beginPass: () => {},
            submit: (submission: RenderSubmission) => {
                for (const draw of submission.draws.slice(0, submission.count)) {
                    submitted.push({
                        low: must(draw.lightsLow),
                        high: must(draw.lightsHigh),
                        x: draw.world[12],
                    });
                }
            },
            endPass: () => {},
            present: () => {},
            finish: () => {},
            stats: { drawCalls: 0, triangles: 0, programs: 0 },
        });
        vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(backend);
    });
    afterEach(() => vi.restoreAllMocks());

    async function game3D(lights: BrioLight[]): Promise<BrioGame> {
        const game = new BrioGame({
            width: 200,
            height: 100,
            container: document.createElement("div"),
            dimension: "3d",
            renderBackend: "webgl2",
        });
        const objects = [0, 10].map((x) => {
            const object = new BrioObject3D(`obj_${x}`, "box", "mat");
            object.transform.position = { x, y: 0, z: 0 };
            return object;
        });
        game.preload(() => [BrioMesh.createBox("box"), new BrioMaterial("mat")]).load(() => [
            new BrioCamera3D("cam", { position: { x: 5, y: 0, z: 30 } }),
            ...objects,
            ...lights,
        ]);
        await game.ready();
        submitted.length = 0;
        environments.length = 0;
        return game;
    }

    it("gives each object the lights around it", async () => {
        const game = await game3D(row(11));
        game.renderFrame();
        const sets = submitted.map((draw) => unpack(draw.low, draw.high));
        expect(sets).toEqual([
            [0, 1, 2, 3, 4, 5, 6, 7],
            [3, 4, 5, 6, 7, 8, 9, 10],
        ]);
        expect(environments).toEqual([11]);
    });

    it("takes the lights that reach the view when there are more than a pass holds", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        // Forty around the objects, and forty far behind the camera that cannot reach the view
        const lights = row(40, { range: 3 });
        for (const light of row(40, { range: 3 })) {
            const far = new BrioLight(`far_${light.name}`, "point", {
                range: 3,
                position: { x: light.position.x, y: 0, z: 200 },
            });
            lights.unshift(far);
        }
        const game = await game3D(lights);
        game.renderFrame();
        const [first] = submitted;
        expect(unpack(first.low, first.high).length).toBeGreaterThan(0);
        expect(must(environments.at(-1))).toBeLessThanOrEqual(40);
        expect(warn).not.toHaveBeenCalled();

        // Without a range every light reaches everything: the weakest at the camera go, and one line says so
        for (const light of lights) light.range = 0;
        game.renderFrame();
        game.renderFrame();
        expect(environments.at(-1)).toBe(MAX_PUNCTUAL_LIGHTS);
        const lines = warn.mock.calls.map((args) => args.join(" "));
        expect(lines.filter((line) => line.includes("80 point and spot lights"))).toHaveLength(1);
    });
});

describe("light sets in WebGL2Backend", () => {
    afterEach(() => vi.restoreAllMocks());

    it("merges draws of one set, and lights 64 of them without a new program", async () => {
        const gl = createFakeWebGL2();
        stubCanvasContext((type) => (type === "webgl2" ? gl.gl : createRecordingContext().ctx));
        const surface = document.createElement("canvas");
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        const mesh = BrioMesh.createBox("box");
        const material = new BrioMaterial("mat");
        const environment = createLightingEnvironment();
        const picker = new LightPicker();
        const draw = (lights: BrioLight[], xs: number[]): number[] => {
            buildLightingEnvironment(lights, environment);
            picker.begin(environment);
            backend.setLights(environment);
            const submission = new RenderSubmission();
            for (const x of xs) {
                const world = new Float32Array(16);
                world[0] = world[5] = world[10] = world[15] = 1;
                world[12] = x;
                if (picker.active) picker.pick(Float64Array.of(x, 0, 0, 0.5));
                submission.add(
                    mesh,
                    material,
                    world,
                    1,
                    SHADOW_RECEIVE,
                    false,
                    undefined,
                    undefined,
                    picker.low,
                    picker.high,
                );
            }
            gl.clear();
            const parameters: RenderPassParameters = {
                cameraX: 0,
                cameraY: 0,
                cameraZ: 0,
                targetX: 0,
                targetY: 0,
                targetZ: 0,
                time: 0,
                toneMapping: "none",
                exposure: 1,
                fogMode: 0,
                fogColor: "#000000",
                fogNear: 0,
                fogFar: 1,
                fogDensity: 0,
            };
            const viewProjection = new Float32Array(16);
            viewProjection[15] = 1;
            backend.beginPass({
                viewport: { x: 0, y: 0, width: 1, height: 1 },
                clearColor: "#000000",
                viewProjection,
                parameters,
            });
            backend.submit(submission);
            backend.endPass();
            return gl.callsOf("drawElementsInstanced").map((args) => args[4] as number);
        };
        expect(draw(row(1), [0, 40, 0, 40, 0, 40])).toEqual([6]);
        const programs = backend.stats.programs;
        // Two groups of lights: one instanced draw for each, whatever the order of the objects
        expect(draw(row(64), [0, 40, 0, 40, 0, 40])).toEqual([3, 3]);
        expect(backend.stats.programs).toBe(programs);
        expect(gl.count("linkProgram")).toBe(0);
        const sets = gl
            .callsOf("uniform4fv")
            .map((args) => Array.from(args[1] as Float32Array))
            .filter((values) => values.length === MAX_LIGHTS_PER_DRAW);
        expect(sets).toEqual([
            [0, 1, 2, 3, 4, 5, 6, 7],
            [36, 37, 38, 39, 40, 41, 42, 43],
        ]);
    });
});
