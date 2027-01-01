import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioEnvironment, type EnvironmentData } from "../../src/assets/BrioEnvironment";
import type { AssetFiles } from "../../src/assets/assetFetch";
import {
    diffuseLuminance,
    ENVIRONMENT_HEIGHT,
    ENVIRONMENT_TILES,
    ENVIRONMENT_WIDTH,
    halfFloat,
} from "../../src/assets/environment/prefilter";
import { isRadianceFile, readRadianceFile } from "../../src/assets/environment/radianceFile";
import { BrioGame } from "../../src/game/BrioGame";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";
import { radianceFile } from "../helpers/radiance";

/** Number of a half float. */
function fromHalf(bits: number): number {
    const exponent = (bits >> 10) & 31;
    const fraction = bits & 1023;
    const size = exponent === 0 ? fraction / 2 ** 24 : (1 + fraction / 1024) * 2 ** (exponent - 15);
    return bits & 0x8000 ? -size : size;
}

const dataOf = (environment: BrioEnvironment): EnvironmentData =>
    must(environment.data, "environment data");

/** Color of `tile` in the direction, at the nearest pixel, as the shaders find it. */
function lightAt(environment: BrioEnvironment, tile: number, x: number, y: number, z: number) {
    const size = Math.abs(x) + Math.abs(y) + Math.abs(z);
    let u = x / size;
    let v = z / size;
    if (y < 0)
        [u, v] = [(1 - Math.abs(v)) * (u < 0 ? -1 : 1), (1 - Math.abs(u)) * (v < 0 ? -1 : 1)];
    const place = ENVIRONMENT_TILES[tile];
    const px = Math.floor(place.x + (u * 0.5 + 0.5) * place.size * 0.9999);
    const py = Math.floor(place.y + (v * 0.5 + 0.5) * place.size * 0.9999);
    const at = (py * ENVIRONMENT_WIDTH + px) * 4;
    return Array.from(dataOf(environment).light.subarray(at, at + 3), fromHalf);
}

/** Panorama with `light` at one turn of the picture (a quarter each) and black elsewhere. */
function quarter(index: number, light = 1): Float32Array {
    const data = new Float32Array(64 * 32 * 3);
    for (let i = 0; i < 64 * 32; i++) {
        if (Math.floor((((i % 64) + 8) % 64) / 16) === index) data.fill(light, i * 3, i * 3 + 3);
    }
    return data;
}

const files = (bytes: Uint8Array<ArrayBuffer> | undefined): AssetFiles =>
    fake<AssetFiles>({
        fetch: () => Promise.resolve(new Response(bytes, { status: bytes ? 200 : 404 })),
    });

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("Radiance files", () => {
    it("reads plain pixels, whose fourth byte is a shared exponent", () => {
        const bytes = radianceFile(2, 1, [128, 64, 0, 129, 255, 255, 255, 0]);
        expect(isRadianceFile(bytes)).toBe(true);
        const image = readRadianceFile(bytes);
        expect([image.width, image.height]).toEqual([2, 1]);
        expect(image.data[0]).toBeCloseTo(1, 1);
        expect(image.data[1]).toBeCloseTo(0.5, 1);
        // No exponent is black, whatever the other bytes say
        expect(Array.from(image.data.subarray(3))).toEqual([0, 0, 0]);
    });

    it("reads compressed rows, with their runs and their plain stretches", () => {
        const channel = (value: number): number[] => [128 + 6, value, 2, value, value];
        const row = [2, 2, 0, 8, ...channel(128), ...channel(64), ...channel(32), ...channel(130)];
        const image = readRadianceFile(radianceFile(8, 2, [...row, ...row]));
        expect(image.data).toHaveLength(48);
        for (let i = 0; i < 16; i++) {
            expect(image.data[i * 3]).toBeCloseTo(2, 1);
            expect(image.data[i * 3 + 1]).toBeCloseTo(1, 1);
            expect(image.data[i * 3 + 2]).toBeCloseTo(0.5, 1);
        }
    });

    it("takes the exposure of the file out of its light", () => {
        const image = readRadianceFile(radianceFile(1, 1, [128, 128, 128, 129], "EXPOSURE=2\n"));
        expect(image.data[0]).toBeCloseTo(0.5, 1);
    });

    it("refuses what it cannot read", () => {
        expect(isRadianceFile(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBe(false);
        expect(() => readRadianceFile(radianceFile(4, 4, [1, 2, 3]))).toThrow();
        expect(() => readRadianceFile(radianceFile(1, 1, [1, 1, 1, 1], "", "+Y 1 +X 1"))).toThrow();
        expect(() => readRadianceFile(radianceFile(8, 1, [2, 2, 0, 8, 200, 1]))).toThrow();
    });
});

describe("the prepared light", () => {
    it("writes half floats", () => {
        for (const value of [0, 1, 0.5, 60, 1000, 6e-5]) {
            expect(fromHalf(halfFloat(value))).toBeCloseTo(value, 1);
        }
        // Light past the format stays the brightest it has
        expect(fromHalf(halfFloat(1e9))).toBe(65504);
    });

    it("stays the same in a place with the same light all around", () => {
        const white = BrioEnvironment.fromData("e", new Float32Array(32 * 16 * 3).fill(1), 32, 16);
        expect(dataOf(white).light).toHaveLength(ENVIRONMENT_WIDTH * ENVIRONMENT_HEIGHT * 4);
        for (let tile = 0; tile < ENVIRONMENT_TILES.length; tile++) {
            for (const [x, y, z] of [
                [1, 0, 0],
                [0, -1, 0],
                [0.3, 0.8, -0.5],
            ]) {
                for (const channel of lightAt(white, tile, x, y, z)) {
                    expect(channel).toBeCloseTo(1, 1);
                }
            }
        }
        expect(diffuseLuminance(dataOf(white).diffuse, 0, 1, 0)).toBeCloseTo(1, 1);
    });

    it("has the middle of the picture at -Z and its right side at +X", () => {
        const sides = [
            [0, 0, 1],
            [-1, 0, 0],
            [0, 0, -1],
            [1, 0, 0],
        ];
        for (let lit = 0; lit < 4; lit++) {
            const environment = BrioEnvironment.fromData("e", quarter(lit), 64, 32);
            sides.forEach(([x, y, z], side) => {
                const [mirror] = lightAt(environment, 0, x, y, z);
                expect(mirror).toBeCloseTo(side === lit ? 1 : 0, 2);
            });
        }
    });

    it("spreads the light with the roughness, and most of all in the diffuse light", () => {
        const environment = BrioEnvironment.fromData("e", quarter(2), 64, 32);
        const beside = ENVIRONMENT_TILES.map((_, tile) => lightAt(environment, tile, 1, 0, 0)[0]);
        expect(beside[0]).toBe(0);
        for (let tile = 1; tile < 6; tile++) {
            expect(beside[tile]).toBeGreaterThanOrEqual(beside[tile - 1]);
        }
        expect(beside[5]).toBeGreaterThan(0.05);
        const { diffuse } = dataOf(environment);
        const ahead = diffuseLuminance(diffuse, 0, 0, -1);
        const side = diffuseLuminance(diffuse, 1, 0, 0);
        expect(ahead).toBeGreaterThan(side);
        expect(side).toBeGreaterThan(diffuseLuminance(diffuse, 0, 0, 1));
    });

    it("turns the picture and multiplies its light", () => {
        const turned = BrioEnvironment.fromData("e", quarter(2), 64, 32, {
            rotation: Math.PI / 2,
            intensity: 3,
        });
        const lights = [
            [0, 0, -1],
            [1, 0, 0],
            [-1, 0, 0],
        ].map(([x, y, z]) => lightAt(turned, 0, x, y, z)[0]);
        expect(lights[0]).toBe(0);
        expect(Math.max(...lights)).toBeCloseTo(3, 1);
        const back = BrioEnvironment.fromData("e", quarter(2), 64, 32, { rotation: -2 * Math.PI });
        expect(lightAt(back, 0, 0, 0, -1)[0]).toBeCloseTo(1, 2);
    });
});

describe("BrioEnvironment", () => {
    it("is ready at once when it is made in code", () => {
        const studio = BrioEnvironment.studio("env_studio");
        expect(studio.isLoaded).toBe(true);
        expect(studio.src).toBe("");
        const sky = BrioEnvironment.gradient("env_sky", {
            top: "#0000ff",
            horizon: "#ffffff",
            bottom: "#00ff00",
        });
        const [, , blue] = lightAt(sky, 0, 0, 1, 0);
        expect(blue).toBeCloseTo(1, 1);
        expect(lightAt(sky, 0, 0, -1, 0)[1]).toBeCloseTo(1, 1);
        expect(lightAt(sky, 0, 0, -1, 0)[2]).toBeLessThan(0.3);
        // What has no file to read again keeps its light
        sky.dispose();
        expect(sky.isLoaded).toBe(true);
    });

    it("refuses colors and numbers that it cannot use", () => {
        expect(() =>
            BrioEnvironment.gradient("e", { top: "blueish", horizon: "#fff", bottom: "#000" }),
        ).toThrow(TypeError);
        expect(() => BrioEnvironment.fromData("e", new Float32Array(5), 2, 1)).toThrow("2x1");
    });

    it("reads a file in steps, once for two callers, and again after dispose()", async () => {
        const pixels = Array.from({ length: 64 * 32 }, () => [128, 128, 128, 130]).flat();
        const source = files(radianceFile(64, 32, pixels));
        const fetched = vi.spyOn(source, "fetch");
        const environment = new BrioEnvironment("env", "sky.hdr", { intensity: 0.5 });
        expect(environment.isLoaded).toBe(false);
        await Promise.all([environment.load(source), environment.load(source)]);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect([dataOf(environment).skyWidth, dataOf(environment).skyHeight]).toEqual([64, 32]);
        expect(lightAt(environment, 3, 0, 1, 0)[0]).toBeCloseTo(1, 1);
        environment.dispose();
        expect(environment.isLoaded).toBe(false);
        await environment.load(source);
        expect(environment.isLoaded).toBe(true);
    });

    it("says which file could not be read, and can take a placeholder", async () => {
        const environment = new BrioEnvironment("env", "sky.hdr");
        await expect(environment.load(files(undefined))).rejects.toThrow("'env': HTTP 404");
        await expect(environment.load(files(radianceFile(4, 4, [1])))).rejects.toThrow("sky.hdr");
        expect(environment.isLoaded).toBe(false);
        environment.usePlaceholder();
        expect(environment.isLoaded).toBe(true);
    });

    it("is an asset of the game, until it is unloaded", async () => {
        const canvas = createRecordingContext();
        stubCanvasContext((type) => (type === "2d" ? canvas.ctx : null));
        const pixels = Array.from({ length: 8 * 4 }, () => [128, 128, 128, 129]).flat();
        vi.stubGlobal(
            "fetch",
            vi.fn(() => Promise.resolve(new Response(radianceFile(8, 4, pixels)))),
        );
        const game = new BrioGame({
            width: 64,
            height: 64,
            container: document.createElement("div"),
            dimension: "3d",
            renderBackend: "canvas2d",
        });
        const environment = new BrioEnvironment("env", "sky.hdr");
        game.preload(() => [environment]);
        await game.ready();
        expect(environment.isLoaded).toBe(true);
        game.unloadAsset("env");
        expect(environment.isLoaded).toBe(false);
        game.end();
    });
});
