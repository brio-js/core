import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioInteractionField } from "../../src/rendering/BrioInteractionField";
import type { SpriteDraw } from "../../src/rendering/contracts/RenderBackend";
import {
    CANVAS_INFLUENCES,
    INFLUENCES_2D,
    INFLUENCES_3D,
    influencesGlsl,
    influencesWgsl,
    MAX_INFLUENCES,
    SURFACE_INFLUENCES,
} from "../../src/rendering/gpu/Influences";
import {
    FLOATS_PER_SPRITE,
    gridVertices,
    packSprite,
    spriteGrid,
} from "../../src/rendering/gpu/SpritePacking";
import { inverseView, VIEW_FLOATS } from "../../src/rendering/gpu/SpriteViews";
import { buildCanvasShaderSources } from "../../src/rendering/WebGL2CanvasShaders";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { buildCanvasWgsl, buildWgslSources } from "../../src/rendering/webgpu/WebGPUShaders";
import { stubCanvasContext } from "../helpers/canvas";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { createRecordingContext } from "../helpers/recordingContext";

/** An object of 10x10 pixels with its middle at (`x`, `y`), as if it were in a game. */
function at(x: number, y: number, name = "object"): BrioObject2D {
    const object = new BrioObject2D(name, "spr");
    object.transform.size = { x: 10, y: 10 };
    object.transform.position = { x: x - 5, y: y - 5 };
    object.entityId = 1;
    return object;
}

describe("BrioInteractionField", () => {
    it("writes the place, the reach and the strength of each object", () => {
        const field = new BrioInteractionField();
        const crate = new BrioObject3D("crate", "mesh", "mat");
        crate.transform.position = { x: 1, y: 2, z: 3 };
        crate.entityId = 2;
        field.add(at(30, 40), { radius: 20 }).add(crate, { radius: 2, strength: -0.5 });
        field.update(0, undefined, undefined);
        const { block } = field;
        expect([...block.subarray(0, 2)]).toEqual([1, 1]);
        expect([...block.subarray(INFLUENCES_2D, INFLUENCES_2D + 8)]).toEqual([
            30, 40, 0, 20, 0, 0, 0, 1,
        ]);
        expect([...block.subarray(INFLUENCES_3D, INFLUENCES_3D + 8)]).toEqual([
            1, 2, 3, 2, 0, 0, 0, -0.5,
        ]);
    });

    it("measures velocities, and changes its version only when something moves", () => {
        const field = new BrioInteractionField();
        const object = at(0, 0);
        field.add(object, { radius: 20 });
        field.update(0, undefined, undefined);
        const first = field.version;
        object.transform.position = { x: 5, y: -5 };
        field.update(0.5, undefined, undefined);
        const velocity = (): number[] => [
            ...field.block.subarray(INFLUENCES_2D + 4, INFLUENCES_2D + 6),
        ];
        expect(velocity()).toEqual([20, 0]);
        expect(field.version).toBe(first + 1);
        // A frame of a paused game keeps the speed; one where the object rests does not
        field.update(0.5, undefined, undefined);
        expect(velocity()).toEqual([20, 0]);
        expect(field.version).toBe(first + 1);
        field.update(1, undefined, undefined);
        expect(velocity()).toEqual([0, 0]);
        field.update(1.5, undefined, undefined);
        expect(field.version).toBe(first + 2);
    });

    it("takes the 16 influences nearest to the middle of the camera", () => {
        const field = new BrioInteractionField();
        for (let i = 0; i < 20; i++) field.add(at(i * 10, 0, `o${i}`), { radius: 5 });
        const camera = new BrioCamera2D("cam");
        camera.size = { x: 200, y: 100 };
        camera.position = { x: 90, y: -50 };
        field.update(0, camera, undefined);
        expect(field.block[0]).toBe(MAX_INFLUENCES);
        const places = Array.from(
            { length: MAX_INFLUENCES },
            (_, i) => field.block[INFLUENCES_2D + i * 8],
        );
        expect(Math.min(...places)).toBe(40);
        expect(places[0]).toBe(190);
        expect(field.size).toBe(20);
    });

    it("leaves out objects that are not in the game, and forgets their speed", () => {
        const field = new BrioInteractionField();
        const object = at(0, 0);
        field.add(object, { radius: 5 });
        field.update(0, undefined, undefined);
        object.entityId = -1;
        field.update(1, undefined, undefined);
        expect(field.block[0]).toBe(0);
        object.entityId = 1;
        object.transform.position = { x: 500, y: 0 };
        field.update(2, undefined, undefined);
        expect(field.block[0]).toBe(1);
        expect(field.block[INFLUENCES_2D + 4]).toBe(0);
    });

    it("changes an influence that is added again, removes it, and rejects a radius of zero", () => {
        const field = new BrioInteractionField();
        const object = at(0, 0);
        field.add(object, { radius: 5 }).add(object, { radius: 9, strength: 2 });
        expect(field.size).toBe(1);
        field.update(0, undefined, undefined);
        expect(field.block[INFLUENCES_2D + 3]).toBe(9);
        expect(field.has(object)).toBe(true);
        expect(field.remove(object)).toBe(true);
        expect(field.remove(object)).toBe(false);
        field.update(1, undefined, undefined);
        expect(field.block[0]).toBe(0);
        expect(() => field.add(object, { radius: 0 })).toThrow(RangeError);
        field.add(object, { radius: 1 }).clear();
        expect(field.size).toBe(0);
    });
});

describe("influences in shader sources", () => {
    it("are declared only for a hook that reads them", () => {
        expect(influencesGlsl("void vertex() {}", CANVAS_INFLUENCES)).toBe("");
        const glsl = influencesGlsl("BRIO_INFLUENCES[0]", SURFACE_INFLUENCES);
        expect(glsl).toContain("#define BRIO_INFLUENCES brio_influences3D");
        const wgsl = influencesWgsl("BRIO_INFLUENCES[BRIO_INFLUENCE_COUNT - 1]", CANVAS_INFLUENCES);
        expect(wgsl.code).toBe("brio_field.influences2D[i32(brio_field.counts.x) - 1]");
        expect(wgsl.declaration).toContain("@group(0) @binding(1)");
        expect(influencesWgsl("let a = 1;", SURFACE_INFLUENCES).declaration).toBe("");
    });

    it("come with <brio/sway>, and the lines of a hook keep their numbers", () => {
        const hook = "#include <brio/sway>\n// second\n";
        const canvas = buildCanvasWgsl({
            vertex: `${hook}fn vertex(c: ptr<function, vec2f>) { *c = brio_sway(*c, 4.0); }`,
        });
        const lines = canvas.vertex.split("\n");
        expect(lines[canvas.vertexHookOffset + 1]).toBe("// second");
        expect(canvas.vertex).toContain("fn brio_sway(corner: vec2f");
        expect(canvas.vertex).not.toContain("WORLD_MATRIX");
        expect(canvas.vertex).not.toContain("BRIO_INFLUENCE");
        const surface = buildWgslSources(0, {
            vertex: `${hook}fn vertex(p: ptr<function, vec3f>, n: ptr<function, vec3f>) { *p = brio_sway(*p, 1.0, 1.0); }`,
            fragment: `${hook}fn surface(s: ptr<function, BrioSurface>) { (*s).emissive = brio_push((*s).worldPosition); }`,
        });
        expect(surface.vertex.split("\n")[surface.vertexHookOffset + 1]).toBe("// second");
        expect(surface.fragment.split("\n")[surface.fragmentHookOffset + 1]).toBe("// second");
        expect(surface.vertex).toContain("fn brio_sway(position: vec3f");
        expect(surface.fragment).not.toContain("fn brio_sway");
        const glsl = buildCanvasShaderSources({
            vertex: `${hook}void vertex(inout vec2 c) { c = brio_sway(c, 4.0); }`,
        });
        expect(glsl.vertex).toContain("uniform BrioField");
        expect(glsl.fragment).not.toContain("uniform BrioField");
    });
});

describe("sprites with a grid", () => {
    /** The corners that the vertex shaders compute, in cells. */
    function strip(columns: number, rows: number): [number, number][] {
        const across = 2 * columns + 4;
        return Array.from({ length: gridVertices(columns + 256 * rows) }, (_, i) => {
            const id = i + 1;
            const k = Math.min(Math.max((id % across) - 1, 0), across - 3);
            return [k >> 1, Math.floor(id / across) + (k & 1)];
        });
    }

    it("cover every cell with two triangles, and one cell like a plain sprite", () => {
        expect(strip(1, 1)).toHaveLength(4);
        for (const [columns, rows] of [
            [1, 1],
            [3, 2],
            [1, 5],
            [64, 64],
        ]) {
            const points = strip(columns, rows);
            const cells = new Map<string, number>();
            for (let i = 2; i < points.length; i++) {
                const [a, b, c] = [points[i - 2], points[i - 1], points[i]];
                const area = (b[0] - a[0]) * (c[1] - a[1]) - (c[0] - a[0]) * (b[1] - a[1]);
                if (area === 0) continue;
                expect(Math.abs(area)).toBe(1);
                const key = `${Math.min(a[0], b[0], c[0])},${Math.min(a[1], b[1], c[1])}`;
                cells.set(key, (cells.get(key) ?? 0) + 1);
            }
            expect(cells.size).toBe(columns * rows);
            expect([...cells.values()].every((count) => count === 2)).toBe(true);
        }
    });

    it("carry their grid in the instance", () => {
        const sprite: SpriteDraw = {
            image: undefined,
            x: 0,
            y: 0,
            ux: 1,
            uy: 0,
            vx: 0,
            vy: 1,
            sx: 0,
            sy: 0,
            sw: 0,
            sh: 0,
            opacity: 1,
            version: -1,
            smooth: true,
            columns: 3,
            rows: 7,
        };
        const data = new Float32Array(FLOATS_PER_SPRITE);
        packSprite(data, 0, sprite, 8, 8, 0, spriteGrid(sprite));
        expect(data[FLOATS_PER_SPRITE - 1]).toBe(3 + 7 * 256);
        expect(spriteGrid({ ...sprite, columns: undefined, rows: undefined })).toBe(257);
    });

    it("keep the cells of an object in its copies and checkpoints, and reject others", () => {
        const object = new BrioObject2D("grass", "spr");
        const cells = { columns: 2, rows: 8 };
        object.meshSprite = cells;
        cells.rows = 1;
        expect(object.meshSprite).toEqual({ columns: 2, rows: 8 });
        expect(BrioObject2D.clone(object, "copy").meshSprite).toEqual({ columns: 2, rows: 8 });
        const state = object.captureState();
        object.meshSprite = undefined;
        object.restoreState(state);
        expect(object.meshSprite).toEqual({ columns: 2, rows: 8 });
        for (const rows of [0, 1.5, 65, NaN]) {
            expect(() => (object.meshSprite = { columns: 1, rows })).toThrow(RangeError);
        }
    });

    it("invert the view of a layer, and give zeros for one that shows nothing", () => {
        const out = inverseView(new Float32Array(VIEW_FLOATS), {
            a: 0,
            b: 2,
            c: -2,
            d: 0,
            e: 10,
            f: 20,
        });
        // (1, 3) goes to (-6 + 10, 2 + 20)
        expect(out[0] * 4 + out[2] * 22 + out[4]).toBeCloseTo(1);
        expect(out[1] * 4 + out[3] * 22 + out[5]).toBeCloseTo(3);
        const none = inverseView(out, { a: 0, b: 0, c: 0, d: 0, e: 1, f: 1 });
        expect([...none].every((value) => value === 0)).toBe(true);
    });
});

describe("shader inputs of a game", () => {
    let gl: ReturnType<typeof createFakeWebGL2>;

    beforeEach(() => {
        gl = createFakeWebGL2();
        const rec = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? gl.gl : rec.ctx));
    });

    afterEach(() => vi.restoreAllMocks());

    /** A decoded image element (jsdom never decodes one). */
    function picture(): HTMLImageElement {
        const image = new Image();
        Object.defineProperty(image, "complete", { value: true });
        Object.defineProperty(image, "naturalWidth", { value: 8 });
        Object.defineProperty(image, "naturalHeight", { value: 8 });
        return image;
    }

    async function createBackend(): Promise<WebGL2Backend> {
        const surface = document.createElement("canvas");
        surface.width = surface.height = 64;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        gl.clear();
        return backend;
    }

    it("draw each grid in a call of its own, and take the parameters that a material leaves out", async () => {
        const backend = await createBackend();
        backend.setShaderGlobals({ uWind: 12, uOther: 3 });
        const shader = new BrioShader("shd", {
            domain: "canvas",
            vertex: "uniform float uWind; uniform float uOther; void vertex(inout vec2 c) { c.x += uWind + uOther; }",
        });
        const material = new BrioMaterial("mat", { shader, parameters: { uOther: 5 } });
        const image = picture();
        backend.beginSprites(0, 0, 64, 64, true, 0);
        for (const rows of [4, 4, 2]) {
            backend.drawSprite({
                image,
                x: 0,
                y: 0,
                ux: 8,
                uy: 0,
                vx: 0,
                vy: 8,
                sx: 0,
                sy: 0,
                sw: 0,
                sh: 0,
                opacity: 1,
                version: -1,
                smooth: true,
                material,
                columns: 1,
                rows,
            });
        }
        backend.endSprites();
        expect(gl.callsOf("drawArraysInstanced")).toEqual([
            [GL.TRIANGLE_STRIP, 1, 22, 2],
            [GL.TRIANGLE_STRIP, 1, 10, 1],
        ]);
        // TIME, then the global and the value of the material, in both calls
        expect(gl.callsOf("uniform1f").map((args) => args[1])).toEqual([0, 12, 5, 0, 12, 5]);
    });

    it("upload the influences with one buffer write", async () => {
        const backend = await createBackend();
        const field = new BrioInteractionField();
        for (let i = 0; i < 12; i++) field.add(at(i, i, `o${i}`), { radius: 5 });
        field.update(0, undefined, undefined);
        backend.setInfluences(field.block);
        expect(gl.count("bufferSubData")).toBe(1);
        expect(gl.count("bufferData")).toBe(0);
    });

    it("belong to the game, which forgets a destroyed object", () => {
        const game = new BrioGame({
            width: 64,
            height: 64,
            dimension: "2d",
            container: document.createElement("div"),
        });
        const object = new BrioObject2D("hero", "spr");
        game.addObject(object);
        game.interaction.add(object, { radius: 10 });
        game.shaderGlobals.set("uWind", 2);
        expect(game.shaderGlobals.get("uWind")).toBe(2);
        game.destroy(object);
        expect(game.interaction.has(object)).toBe(false);
        game.end();
    });
});
