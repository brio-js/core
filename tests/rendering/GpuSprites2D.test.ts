import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { Affine2D } from "../../src/rendering/gpu/Affine2D";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioAssetMap } from "../../src/game/BrioAssetMap";
import { BrioSpriteRenderer, SpriteDrawResult } from "../../src/game/BrioSpriteRenderer";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioText } from "../../src/objects/BrioText";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLayer } from "../../src/core/BrioLayer";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioViewport } from "../../src/core/BrioViewport";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { WebGL2Backend } from "../../src/rendering/WebGL2Backend";
import { SPRITE_BATCH_CAPACITY, SPRITE_TEXTURE_SLOTS } from "../../src/rendering/gpu/SpritePacking";
import { BrioCompositor, MAX_COMPOSITES_PER_FRAME } from "../../src/rendering/BrioCompositor";
import type {
    RenderBackend,
    RenderCapabilities,
    SpriteDraw,
} from "../../src/rendering/contracts/RenderBackend";
import type { BrioAssetManager } from "../../src/game/BrioAssetManager";
import { createRecordingContext, type RecordedCall } from "../helpers/recordingContext";
import { createFakeWebGL2, GL } from "../helpers/fakeWebGL2";
import { fake } from "../helpers/fake";
import { stubCanvasContext } from "../helpers/canvas";
import { PlatformAdapter } from "../../src/tools/PlatformAdapter";

function emptyDraw(): SpriteDraw {
    return {
        image: undefined,
        x: 0,
        y: 0,
        ux: 0,
        uy: 0,
        vx: 0,
        vy: 0,
        sx: 0,
        sy: 0,
        sw: 0,
        sh: 0,
        opacity: 1,
        version: -1,
        smooth: true,
    };
}

describe("Affine2D", () => {
    it("multiplies on the right, like the transform calls of a 2D context", () => {
        const m = new Affine2D().set(2, 0, 0, 2, 10, 20);
        m.translate(3, 4);
        expect([m.e, m.f]).toEqual([16, 28]);
        m.scale(-1, 0.5);
        expect([m.a, m.b, m.c, m.d].map((v) => v + 0)).toEqual([-2, 0, 0, 1]);
        const r = new Affine2D();
        r.rotate(Math.PI / 2);
        // A point on +x lands on +y (canvas rotation is clockwise on screen)
        expect(r.a).toBeCloseTo(0);
        expect(r.b).toBeCloseTo(1);
        expect(r.c).toBeCloseTo(-1);
        expect(r.d).toBeCloseTo(0);
        const t = new Affine2D().set(1, 0, 0, 1, 5, 0);
        t.transform(1, 0.5, 0.25, 1, 2, 3);
        expect([t.a, t.b, t.c, t.d, t.e, t.f]).toEqual([1, 0.5, 0.25, 1, 7, 3]);
    });
});

/** Replays the transform calls a 2D context recorded and returns the corners of its last `drawImage()`. */
function canvasCorners(calls: RecordedCall[]): number[] {
    const stack: Affine2D[] = [];
    let m = new Affine2D();
    let corners: number[] = [];
    for (const call of calls) {
        const a = call.args.map(Number);
        if (call.name === "save") stack.push(new Affine2D().copy(m));
        else if (call.name === "restore") m = stack.pop() ?? new Affine2D();
        else if (call.name === "translate") m.translate(a[0], a[1]);
        else if (call.name === "scale") m.scale(a[0], a[1]);
        else if (call.name === "rotate") m.rotate(a[0]);
        else if (call.name === "transform") m.transform(a[0], a[1], a[2], a[3], a[4], a[5]);
        else if (call.name === "drawImage") {
            const [dx, dy, w, h] = call.args.length === 9 ? a.slice(5) : a.slice(1);
            const at = (x: number, y: number): number[] => [
                m.a * x + m.c * y + m.e,
                m.b * x + m.d * y + m.f,
            ];
            corners = [...at(dx, dy), ...at(dx + w, dy), ...at(dx, dy + h)];
        }
    }
    return corners;
}

function gpuCorners(draw: SpriteDraw): number[] {
    return [draw.x, draw.y, draw.x + draw.ux, draw.y + draw.uy, draw.x + draw.vx, draw.y + draw.vy];
}

describe("BrioSpriteRenderer.spriteDrawOf", () => {
    function setup(scale: number, mode: "smooth" | "pixelated" = "smooth") {
        const { ctx, calls } = createRecordingContext();
        const sprite = new BrioSprite("spr", "./spr.png");
        const sheet = new BrioSprite("spr_cell", "./sheet.png");
        sheet.sourceRect = { x: 16, y: 8, width: 16, height: 8 };
        const game = { scale, rendering: { mode, smoothness: "high" } };
        const renderer = new BrioSpriteRenderer(
            fake<BrioGame>(game),
            fake<BrioAssetManager>({
                sprites: new BrioAssetMap(
                    new Map([
                        [sprite.name, sprite],
                        [sheet.name, sheet],
                    ]),
                ),
            }),
            ctx,
            scale,
            640,
            480,
            60,
        );
        return { renderer, calls, sheet };
    }

    const cases: [string, number, "smooth" | "pixelated", (obj: BrioObject2D) => void][] = [
        ["a plain sprite", 1, "smooth", () => {}],
        [
            "a flipped sprite at game scale 2",
            2,
            "smooth",
            (o) => (o.transform.flip = { x: true, y: false }),
        ],
        [
            "a rotated sprite around its pivot",
            1,
            "smooth",
            (o) => {
                o.transform.rotation = 0.7;
                o.transform.pivot = { x: 0.25, y: 0.75 };
            },
        ],
        [
            "a skewed and scaled sprite",
            1.5,
            "smooth",
            (o) => {
                o.transform.skew = { x: 0.2, y: -0.1 };
                o.transform.scale = { x: 2, y: 0.5 };
            },
        ],
        [
            "a sprite at a fractional position, pixelated",
            1,
            "pixelated",
            (o) => {
                o.transform.position = { x: 10.4, y: 7.6 };
            },
        ],
    ];

    for (const [name, scale, mode, configure] of cases) {
        it(`places ${name} where renderObject() draws it`, () => {
            const { renderer, calls } = setup(scale, mode);
            const obj = new BrioObject2D("obj", "spr");
            obj.transform.position = { x: 30, y: 40 };
            obj.transform.size = { x: 20, y: 10 };
            configure(obj);
            renderer.renderObject(obj);
            const draw = emptyDraw();
            const camera = new Affine2D();
            expect(renderer.spriteDrawOf(obj, camera, draw)).toBe(SpriteDrawResult.Sprite);
            const expected = canvasCorners(calls);
            const actual = gpuCorners(draw);
            for (let i = 0; i < 6; i++) expect(actual[i]).toBeCloseTo(expected[i], 9);
        });
    }

    it("follows the parent frame, applies the camera matrix and keeps the source rectangle", () => {
        const { renderer, calls, sheet } = setup(2);
        const parent = new BrioObject2D("obj_parent", "spr");
        parent.transform.position = { x: 50, y: 10 };
        parent.transform.rotation = 0.3;
        parent.transform.size = { x: 40, y: 40 };
        const child = new BrioObject2D("obj_child", "spr_cell");
        child.transform.position = { x: 5, y: 6 };
        child.transform.size = { x: 16, y: 8 };
        child.transform.parent = parent.transform;
        renderer.renderObject(child);
        const draw = emptyDraw();
        // Camera matrix: pixel ratio 2, then a viewport offset
        const camera = new Affine2D().set(2, 0, 0, 2, 0, 0);
        camera.translate(100, 50);
        renderer.spriteDrawOf(child, camera, draw);
        const base = canvasCorners(calls).map((v, i) => 2 * v + (i % 2 === 0 ? 200 : 100));
        const actual = gpuCorners(draw);
        for (let i = 0; i < 6; i++) expect(actual[i]).toBeCloseTo(base[i], 9);
        expect([draw.sx, draw.sy, draw.sw, draw.sh]).toEqual([16, 8, 16, 8]);
        expect(draw.image).toBe(sheet.element);
    });

    it("reports nothing for hidden or transparent objects and the 2D canvas for text", () => {
        const { renderer } = setup(1);
        const draw = emptyDraw();
        const hidden = new BrioObject2D("obj_hidden", "spr");
        hidden.transform.visibility = false;
        const clear = new BrioObject2D("obj_clear", "spr");
        clear.transform.opacity = 0;
        const text = new BrioText("txt", "hi");
        expect(renderer.spriteDrawOf(hidden, new Affine2D(), draw)).toBe(SpriteDrawResult.Nothing);
        expect(renderer.spriteDrawOf(clear, new Affine2D(), draw)).toBe(SpriteDrawResult.Nothing);
        expect(renderer.spriteDrawOf(text, new Affine2D(), draw)).toBe(SpriteDrawResult.Canvas);
    });
});

describe("WebGL2Backend sprite runs", () => {
    let gl: ReturnType<typeof createFakeWebGL2>;
    let rec: ReturnType<typeof createRecordingContext>;

    beforeEach(() => {
        gl = createFakeWebGL2();
        rec = createRecordingContext();
        stubCanvasContext((type) => (type === "webgl2" ? gl.gl : rec.ctx));
    });

    afterEach(() => vi.restoreAllMocks());

    async function createBackend(): Promise<WebGL2Backend> {
        const surface = document.createElement("canvas");
        surface.width = 320;
        surface.height = 240;
        const backend = new WebGL2Backend();
        expect(await backend.init(surface)).toBe(true);
        gl.clear();
        rec.clear();
        return backend;
    }

    function image(width = 16, height = 8): HTMLCanvasElement {
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        return canvas;
    }

    /** A decoded image element (jsdom never decodes one): cached on the GPU, unlike a canvas. */
    function loadedImage(width = 16, height = 8): HTMLImageElement {
        const img = new Image();
        Object.defineProperty(img, "complete", { value: true });
        Object.defineProperty(img, "naturalWidth", { value: width });
        Object.defineProperty(img, "naturalHeight", { value: height });
        return img;
    }

    function sprite(img: HTMLCanvasElement | HTMLImageElement, x = 0, y = 0): SpriteDraw {
        return { ...emptyDraw(), image: img, x, y, ux: 16, vy: 8 };
    }

    it("reports sprites2D and draws a run of one image in one instanced call", async () => {
        const backend = await createBackend();
        expect(backend.capabilities.sprites2D).toBe(true);
        const img = image();
        expect(backend.beginSprites(10, 20, 100, 50)).toBe(true);
        for (let i = 0; i < 3; i++)
            expect(backend.drawSprite(sprite(img, 10 + i * 16, 20))).toBe(true);
        backend.endSprites();

        // The first run of a frame clears the whole canvas, then draws in its rectangle (GL origin is bottom-left)
        expect(gl.callsOf("scissor")).toEqual([
            [0, 0, 320, 240],
            [10, 240 - 70, 100, 50],
        ]);
        expect(gl.callsOf("clear")).toEqual([[GL.COLOR_BUFFER_BIT]]);
        expect(gl.count("texImage2D")).toBe(1);
        expect(gl.callsOf("drawArraysInstanced")).toEqual([[GL.TRIANGLE_STRIP, 0, 4, 3]]);
        expect(backend.stats.drawCalls).toBe(1);
        // Depth testing is restored for the 3D passes
        expect(gl.callsOf("disable")).toContainEqual([GL.DEPTH_TEST]);
        expect(gl.callsOf("enable").at(-1)).toEqual([GL.DEPTH_TEST]);
        // What the sprites cover is blended over the 2D canvas by present(), in canvas pixels
        expect(rec.count("drawImage")).toBe(0);
        backend.present();
        const composite = rec.calls.filter((c) => c.name === "drawImage");
        expect(composite).toHaveLength(1);
        expect(composite[0].args.slice(1)).toEqual([10, 20, 48, 8, 10, 20, 48, 8]);
        // Sprites are refused once the run has ended
        expect(backend.drawSprite(sprite(img))).toBe(false);
    });

    it("composites the sprites' bounding box clipped to the run, rotated corners included", async () => {
        const backend = await createBackend();
        const img = loadedImage();
        backend.beginSprites(10, 20, 100, 50);
        // Rotated 90 degrees around its origin: covers x 92..100, y 15..31; the run clips the top
        backend.drawSprite({ ...sprite(img, 100, 15), ux: 0, uy: 16, vx: -8, vy: 0 });
        backend.endSprites();
        backend.present();
        const composite = rec.calls.filter((c) => c.name === "drawImage");
        expect(composite[0].args.slice(1)).toEqual([92, 20, 8, 11, 92, 20, 8, 11]);
    });

    it("draws an image larger than MAX_TEXTURE_SIZE through the caller", async () => {
        const backend = await createBackend();
        backend.beginSprites(0, 0, 320, 240);
        expect(backend.drawSprite(sprite(image(4097, 8)))).toBe(false);
        expect(backend.drawSprite(sprite(image(16, 8)))).toBe(true);
        backend.endSprites();
        expect(gl.count("texImage2D")).toBe(1);
        expect(gl.callsOf("drawArraysInstanced")).toEqual([[GL.TRIANGLE_STRIP, 0, 4, 1]]);
    });

    it("uploads image elements once and canvases once per run, with mipmaps", async () => {
        const backend = await createBackend();
        const picture = loadedImage();
        const canvas = image();
        for (let run = 0; run < 2; run++) {
            backend.beginSprites(0, 0, 320, 240);
            backend.drawSprite(sprite(picture));
            backend.drawSprite(sprite(canvas));
            backend.drawSprite(sprite(canvas));
            backend.endSprites();
        }
        // picture once; canvas in each run (it may have been redrawn), never twice in a run
        expect(gl.callsOf("texImage2D").map((args) => args[5])).toEqual([picture, canvas, canvas]);
        expect(gl.count("generateMipmap")).toBe(3);
        expect(gl.callsOf("texParameteri")).toContainEqual([
            GL.TEXTURE_2D,
            GL.TEXTURE_MIN_FILTER,
            GL.LINEAR_MIPMAP_LINEAR,
        ]);
    });

    it("drops a run that was never ended instead of compositing it", async () => {
        const backend = await createBackend();
        const img = loadedImage();
        backend.beginSprites(0, 0, 320, 240);
        backend.drawSprite(sprite(img));
        // An exception skipped endSprites(): the next run starts clean
        backend.beginSprites(0, 0, 320, 240);
        expect(gl.count("drawArraysInstanced")).toBe(0);
        expect(rec.count("drawImage")).toBe(0);
        backend.drawSprite(sprite(img, 30));
        backend.endSprites();
        backend.present();
        expect(gl.callsOf("drawArraysInstanced")).toEqual([[GL.TRIANGLE_STRIP, 0, 4, 1]]);
        expect(rec.count("drawImage")).toBe(1);
    });

    it("draws runs over what the frame holds and copies all of them in one drawImage", async () => {
        const backend = await createBackend();
        const img = loadedImage();
        for (const x of [10, 200]) {
            backend.beginSprites(x, 20, 100, 50);
            backend.drawSprite(sprite(img, x, 20));
            backend.endSprites();
        }
        // Only the first run clears: the second one would erase what is below it
        expect(gl.count("clear")).toBe(1);
        backend.present();
        backend.present();
        const composite = rec.calls.filter((c) => c.name === "drawImage");
        expect(composite).toHaveLength(1);
        expect(composite[0].args.slice(1, 5)).toEqual([10, 20, 206, 8]);
        // The next frame starts from a transparent canvas again
        backend.beginSprites(0, 0, 320, 240);
        expect(gl.count("clear")).toBe(2);
    });

    it("mixes images in one batch, and splits it on a full buffer and past the texture slots", async () => {
        const backend = await createBackend();
        const a = loadedImage();
        const b = loadedImage();
        backend.beginSprites(0, 0, 320, 240);
        for (const img of [a, b, b, a]) backend.drawSprite(sprite(img));
        backend.endSprites();
        expect(gl.callsOf("drawArraysInstanced").map((args) => args[3])).toEqual([4]);
        expect(gl.count("texImage2D")).toBe(2);
        // The slot of each sprite travels in its last float
        const [, data] = gl.callsOf("bufferData").at(-1) ?? [];
        const values = data as Float32Array;
        expect([11, 24, 37, 50].map((i) => values[i])).toEqual([0, 1, 1, 0]);

        gl.clear();
        backend.beginSprites(0, 0, 320, 240);
        for (let i = 0; i < SPRITE_BATCH_CAPACITY + 5; i++) backend.drawSprite(sprite(a));
        backend.endSprites();
        expect(gl.callsOf("drawArraysInstanced").map((args) => args[3])).toEqual([
            SPRITE_BATCH_CAPACITY,
            5,
        ]);
        expect(gl.count("texImage2D")).toBe(0);

        gl.clear();
        backend.beginSprites(0, 0, 320, 240);
        for (let i = 0; i < SPRITE_TEXTURE_SLOTS + 1; i++)
            backend.drawSprite(sprite(loadedImage()));
        backend.endSprites();
        expect(gl.callsOf("drawArraysInstanced").map((args) => args[3])).toEqual([
            SPRITE_TEXTURE_SLOTS,
            1,
        ]);
    });

    it("uploads a versioned canvas only when its version changes, after the sprites that need it", async () => {
        const backend = await createBackend();
        const canvas = image();
        const draw = (version: number): void => {
            backend.drawSprite({ ...sprite(canvas), version });
        };
        backend.beginSprites(0, 0, 320, 240);
        draw(1);
        draw(1);
        backend.endSprites();
        backend.beginSprites(0, 0, 320, 240);
        draw(1);
        expect(gl.count("texImage2D")).toBe(1);
        expect(gl.count("drawArraysInstanced")).toBe(1);
        draw(2);
        // The waiting sprite was drawn with the old pixels before the upload
        expect(gl.count("drawArraysInstanced")).toBe(2);
        backend.endSprites();
        expect(gl.count("texImage2D")).toBe(2);
        expect(gl.count("drawArraysInstanced")).toBe(3);
    });

    it("filters each sprite as it asks, splitting the batch when one image needs both", async () => {
        const backend = await createBackend();
        const img = loadedImage();
        backend.beginSprites(0, 0, 320, 240);
        backend.drawSprite({ ...sprite(img), smooth: false });
        // Pixelated sprites need no mipmaps
        backend.drawSprite({ ...sprite(img), smooth: true });
        expect(gl.count("drawArraysInstanced")).toBe(1);
        expect(gl.count("generateMipmap")).toBe(0);
        backend.endSprites();
        expect(gl.count("drawArraysInstanced")).toBe(2);
        expect(gl.count("generateMipmap")).toBe(1);
        expect(gl.count("texImage2D")).toBe(1);
    });

    it("gives each material and image with a canvas shader a batch, in order", async () => {
        const backend = await createBackend();
        const shader = new BrioShader("shd", {
            domain: "canvas",
            fragment: "uniform float uAmount; void fragment(inout vec4 color) {}",
        });
        const one = new BrioMaterial("one", { shader, parameters: { uAmount: 1 } });
        const two = new BrioMaterial("two", { shader, parameters: { uAmount: 2 } });
        const plain = new BrioMaterial("plain");
        const a = loadedImage();
        const b = loadedImage();
        const run = (): void => {
            backend.beginSprites(0, 0, 320, 240, true, 1.5);
            const queue: [HTMLImageElement, BrioMaterial | undefined][] = [
                [a, one],
                [a, one],
                [b, one],
                [b, two],
                [a, undefined],
                [b, plain],
            ];
            for (const [img, material] of queue) backend.drawSprite({ ...sprite(img), material });
            backend.endSprites();
        };
        run();
        expect(gl.callsOf("drawArraysInstanced").map((args) => args[3])).toEqual([2, 1, 1, 2]);
        const values = gl.callsOf("uniform1f").map((args) => args[1]);
        expect(values).toEqual([1.5, 1, 1.5, 1, 1.5, 2]);
        // One program for both materials, kept between runs and built again when the source changes
        const linked = gl.count("linkProgram");
        run();
        expect(gl.count("linkProgram")).toBe(linked);
        shader.fragment = "void fragment(inout vec4 color) { color.r = 0.0; }";
        run();
        expect(gl.count("linkProgram")).toBe(linked + 1);
        expect(gl.count("deleteProgram")).toBe(1);
    });

    it("copies the whole run when a shader can move the corners of a sprite", async () => {
        const backend = await createBackend();
        const shader = new BrioShader("shd", {
            domain: "canvas",
            vertex: "void vertex(inout vec2 position) { position += 2.0; }",
        });
        const material = new BrioMaterial("mat", { shader });
        backend.beginSprites(10, 20, 100, 50);
        backend.drawSprite({ ...sprite(loadedImage(), 30), material });
        backend.endSprites();
        backend.present();
        expect(
            rec.calls
                .filter((c) => c.name === "drawImage")
                .at(-1)
                ?.args.slice(1, 5),
        ).toEqual([10, 20, 100, 50]);
    });

    it("maps the source rectangle to texture coordinates and keeps opacity", async () => {
        const backend = await createBackend();
        backend.beginSprites(0, 0, 320, 240);
        backend.drawSprite({
            ...sprite(image(64, 32)),
            sx: 16,
            sy: 8,
            sw: 16,
            sh: 8,
            opacity: 0.5,
            smooth: false,
        });
        backend.endSprites();
        // A new store per batch (orphaning), sized to the sprites in it
        const [, data, usage, offset, length] = gl.callsOf("bufferData").at(-1) ?? [];
        expect(usage).toBe(GL.STREAM_DRAW);
        expect(offset).toBe(0);
        expect(length).toBe(13);
        const values = Array.from((data as Float32Array).subarray(0, 11));
        expect(values).toEqual([0, 0, 16, 0, 0, 8, 0.25, 0.25, 0.5, 0.5, 0.5]);
        // Untinted
        expect((data as Float32Array)[12]).toBe(0xffffff);
        // Nearest sampling for "pixelated" games
        expect(gl.callsOf("texParameteri")).toContainEqual([
            GL.TEXTURE_2D,
            GL.TEXTURE_MAG_FILTER,
            GL.NEAREST,
        ]);
    });

    it("draws nothing for an image still loading, and composites nothing for an empty run", async () => {
        const backend = await createBackend();
        const loading = new Image();
        backend.beginSprites(0, 0, 320, 240);
        backend.drawSprite(sprite(loading));
        backend.endSprites();
        expect(gl.count("texImage2D")).toBe(0);
        expect(gl.count("drawArraysInstanced")).toBe(0);
        expect(rec.count("drawImage")).toBe(0);
    });

    it("refuses runs with a presentation target or an empty rectangle", async () => {
        const backend = await createBackend();
        expect(backend.beginSprites(0, 0, 0, 10)).toBe(false);
        backend.setPresentationTarget({ framebuffer: null, width: 10, height: 10 });
        expect(backend.beginSprites(0, 0, 10, 10)).toBe(false);
    });

    it("hands the context back to the 3D passes with their program bound again", async () => {
        const backend = await createBackend();
        const passBackend: RenderBackend = backend;
        const img = image();
        const draw = (): void => {
            passBackend.beginPass({
                viewport: { x: 0, y: 0, width: 1, height: 1 },
                clearColor: undefined,
                viewProjection: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
                parameters: {
                    cameraX: 0,
                    cameraY: 0,
                    cameraZ: 0,
                    targetX: 0,
                    targetY: 0,
                    targetZ: -1,
                    time: 0,
                    toneMapping: "none",
                    exposure: 1,
                    fogMode: 0,
                    fogColor: "#000000",
                    fogNear: 1,
                    fogFar: 2,
                    fogDensity: 0,
                },
            });
            passBackend.endPass();
        };
        draw();
        backend.beginSprites(0, 0, 320, 240);
        backend.drawSprite(sprite(img));
        backend.endSprites();
        const programsBefore = gl.count("useProgram");
        gl.clear();
        // A 3D pass after the sprites must not trust the program, vertex array or texture it bound before
        const { BrioMesh } = await import("../../src/assets/BrioMesh");
        const { BrioMaterial } = await import("../../src/assets/BrioMaterial");
        const { RenderSubmission } = await import("../../src/rendering/gpu/RenderSubmission");
        const submission = new RenderSubmission();
        submission.add(
            BrioMesh.createBox("m"),
            new BrioMaterial("mat"),
            new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, -5, 1]),
            1,
            0,
            false,
        );
        passBackend.beginPass({
            viewport: { x: 0, y: 0, width: 1, height: 1 },
            clearColor: undefined,
            viewProjection: new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]),
            parameters: {
                cameraX: 0,
                cameraY: 0,
                cameraZ: 0,
                targetX: 0,
                targetY: 0,
                targetZ: -1,
                time: 0,
                toneMapping: "none",
                exposure: 1,
                fogMode: 0,
                fogColor: "#000000",
                fogNear: 1,
                fogFar: 2,
                fogDensity: 0,
            },
        });
        passBackend.submit(submission);
        passBackend.endPass();
        expect(programsBefore).toBeGreaterThan(0);
        expect(gl.count("useProgram")).toBeGreaterThan(0);
        expect(gl.count("bindVertexArray")).toBeGreaterThan(0);
        // The sprites left pixels on the WebGL2 canvas: the next pass clears the whole canvas first
        expect(gl.callsOf("scissor")[0]).toEqual([0, 0, 320, 240]);
    });
});

describe("compositor with the GPU 2D renderer", () => {
    let contexts: ReturnType<typeof createRecordingContext>[];
    let log: RecordedCall[];
    /** What the fake's `drawSprite()` does with a sprite (`false`: refused, drawn on the 2D canvas). */
    let accept: (draw: SpriteDraw) => boolean;

    const CAPABILITIES: RenderCapabilities = {
        gpu: true,
        textures: true,
        depthBuffer: true,
        shadows: false,
        shadowMapReuse: false,
        customShaders: false,
        gpuTimer: false,
        maxColorAttachments: 0,
        floatRenderTargets: false,
        sprites2D: true,
    };

    beforeEach(() => {
        contexts = [];
        log = [];
        accept = () => true;
        stubCanvasContext(() => {
            const rec = createRecordingContext();
            contexts.push(rec);
            return rec.ctx;
        });
        const backend = fake<RenderBackend>({
            backendType: "webgl2",
            capabilities: CAPABILITIES,
            init: async () => true,
            dispose: () => {},
            // v2 members, so the renderer does not wrap it as a first-contract backend
            beginPass: () => {
                log.push({ name: "beginPass", args: [], fillStyle: "", strokeStyle: "" });
            },
            submit: () => {},
            endPass: () => {},
            present: () => {
                log.push({ name: "present", args: [], fillStyle: "", strokeStyle: "" });
            },
            finish: () => {},
            setLights: () => {},
            stats: { drawCalls: 0, triangles: 0, programs: 0 },
            beginSprites: (...args: unknown[]) => {
                log.push({ name: "beginSprites", args, fillStyle: "", strokeStyle: "" });
                return true;
            },
            drawSprite: (draw: SpriteDraw) => {
                log.push({
                    name: "drawSprite",
                    args: [draw.image, draw.x, draw.y],
                    fillStyle: "",
                    strokeStyle: "",
                });
                return accept(draw);
            },
            endSprites: () => {
                log.push({ name: "endSprites", args: [], fillStyle: "", strokeStyle: "" });
            },
        });
        BrioRenderer.registerBackend("webgl2", () => backend);
        // jsdom has no WebGL2: report it, so the game asks the cascade for the fake
        const detected = PlatformAdapter.detectCapabilities();
        vi.spyOn(PlatformAdapter, "detectCapabilities").mockReturnValue({
            ...detected,
            supportsWebGL2: true,
        });
    });

    afterEach(() => {
        BrioRenderer.registerBackend("webgl2", () => new WebGL2Backend());
        vi.restoreAllMocks();
    });

    /** Backend calls and the game canvas's text and image draws, in the order they happened. */
    let order: RecordedCall[] = [];
    function timeline(): string[] {
        return order
            .filter((c) =>
                [
                    "fillText",
                    "drawImage",
                    "beginSprites",
                    "drawSprite",
                    "endSprites",
                    "beginPass",
                    "present",
                ].includes(c.name),
            )
            .map((c) => (c.name === "fillText" ? `text:${String(c.args[0])}` : c.name));
    }

    async function game2D(dimension: "2d" | "hybrid" = "2d"): Promise<BrioGame> {
        const game = new BrioGame({
            dimension,
            width: 200,
            height: 100,
            container: document.createElement("div"),
        });
        await game.ready();
        const sprite = new BrioSprite("spr", "./spr.png");
        sprite.size = { x: 8, y: 8 };
        game.loadedGameSprites.set("spr", sprite);
        // Both logs push into one ordered list
        order = [];
        const mainCalls = contexts[0].calls;
        const push = mainCalls.push.bind(mainCalls);
        mainCalls.push = (...items: RecordedCall[]) => {
            order.push(...items);
            return push(...items);
        };
        const logPush = log.push.bind(log);
        log.push = (...items: RecordedCall[]) => {
            order.push(...items);
            return logPush(...items);
        };
        return game;
    }

    it("draws sprites in one run per camera pass, and text in layer order between runs", async () => {
        const game = await game2D();
        expect(game.renderBackend?.backendType).toBe("webgl2");
        const a = new BrioObject2D("obj_a", "spr", 1);
        const text = new BrioText("txt_mid", "MID");
        text.transform.depth = 2;
        // A turned text draws on the 2D canvas
        text.transform.rotation = 0.1;
        const b = new BrioObject2D("obj_b", "spr", 3);
        const c = new BrioObject2D("obj_c", "spr", 4);
        game.addObject(a);
        game.addObject(text);
        game.addObject(b);
        game.addObject(c);
        game.renderFrame();
        expect(timeline()).toEqual([
            "beginSprites",
            "drawSprite",
            "endSprites",
            "present",
            "text:MID",
            "beginSprites",
            "drawSprite",
            "drawSprite",
            "endSprites",
            "present",
        ]);
        expect(game.renderStats.gpuSprites2D).toBe(3);
        expect(game.renderStats.objectsDrawn).toBe(4);
        // The run covers the camera viewport in canvas pixels
        const begin = log.find((c) => c.name === "beginSprites");
        expect(begin?.args.slice(0, 4)).toEqual([
            0,
            0,
            200 * game.pixelRatio,
            100 * game.pixelRatio,
        ]);
    });

    it("hands the material of each object to the backend, and warns once on the 2D canvas", async () => {
        const game = await game2D();
        const shader = new BrioShader("shd", { domain: "canvas", fragment: "" });
        const material = new BrioMaterial("mat_2d", { shader });
        game.preload(() => [material]);
        await game.ready();
        const seen: (string | undefined)[] = [];
        accept = (draw) => seen.push(draw.material?.name) > 0;
        const a = new BrioObject2D("obj_a", "spr", 1);
        a.material = "mat_2d";
        const b = new BrioObject2D("obj_b", "spr", 2);
        const c = new BrioObject2D("obj_c", "spr", 3);
        c.material = "mat_missing";
        for (const object of [a, b, c]) game.addObject(object);
        game.renderFrame();
        expect(seen).toEqual(["mat_2d", undefined, undefined]);

        const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
        accept = () => false;
        game.renderFrame();
        game.renderFrame();
        const lines = warn.mock.calls.map((args) => args.join(" "));
        expect(lines.filter((line) => line.includes("'mat_2d'"))).toHaveLength(1);
    });

    it("draws a static layer without its cache while one of its objects has a material", async () => {
        const game = await game2D();
        const shader = new BrioShader("shd", { domain: "canvas", fragment: "" });
        game.preload(() => [new BrioMaterial("mat_2d", { shader })]);
        await game.ready();
        game.addLayer(new BrioLayer({ name: "still", order: 1, policy: "static" }));
        const a = new BrioObject2D("obj_a", "spr", 1);
        const b = new BrioObject2D("obj_b", "spr", 2);
        game.addObject(a, "still");
        game.addObject(b, "still");
        const drawn = (): number => {
            log.length = 0;
            game.renderFrame();
            return log.filter((call) => call.name === "drawSprite").length;
        };
        expect(drawn()).toBe(1);
        a.material = "mat_2d";
        expect(drawn()).toBe(2);
        expect(game.renderStats.staticRedraws).toBe(0);
        a.material = "";
        expect(drawn()).toBe(1);
        expect(game.renderStats.staticRedraws).toBe(1);
    });

    it("draws upright text in the run, rasterized once while it does not change", async () => {
        const game = await game2D();
        const text = new BrioText("txt_mid", "MID");
        text.transform.depth = 2;
        game.addObject(new BrioObject2D("obj_a", "spr", 1));
        game.addObject(text);
        game.addObject(new BrioObject2D("obj_b", "spr", 3));
        const glyphDraws = (): number =>
            contexts.reduce((sum, rec) => sum + rec.count("fillText"), 0);
        game.renderFrame();
        game.renderFrame();
        const run = [
            "beginSprites",
            "drawSprite",
            "drawSprite",
            "drawSprite",
            "endSprites",
            "present",
        ];
        expect(timeline()).toEqual([...run, ...run]);
        expect(game.renderStats.gpuSprites2D).toBe(3);
        expect(glyphDraws()).toBe(1);
        text.transform.position = { x: 40, y: 12 };
        game.renderFrame();
        expect(glyphDraws()).toBe(1);
        text.text = "NEW";
        game.renderFrame();
        text.color = "#ff0000";
        game.renderFrame();
        expect(glyphDraws()).toBe(3);
    });

    it("draws a resting static layer's cache in the run, and its content while the camera moves", async () => {
        const game = await game2D();
        game.addLayer(new BrioLayer({ name: "bg", order: -1, policy: "dynamic" }));
        game.addLayer(new BrioLayer({ name: "props", order: 1, policy: "static" }));
        game.addLayer(new BrioLayer({ name: "hud", order: 10, policy: "ui" }));
        game.addObject(new BrioObject2D("obj_bg", "spr"), "bg");
        game.addObject(new BrioObject2D("obj_prop", "spr"), "props");
        game.addObject(new BrioObject2D("obj_hud", "spr"), "hud");
        game.renderFrame();
        // bg sprite, static cache and hud sprite share one run
        const run = [
            "beginSprites",
            "drawSprite",
            "drawSprite",
            "drawSprite",
            "endSprites",
            "present",
        ];
        expect(timeline()).toEqual(run);
        expect(game.renderStats.staticRedraws).toBe(1);

        const camera = new BrioCamera2D("cam");
        game.addCamera(camera);
        game.renderFrame();
        const redraws: number[] = [];
        for (let i = 0; i < 4; i++) {
            camera.position = { x: -i - 1, y: 0 };
            game.renderFrame();
            redraws.push(game.renderStats.staticRedraws);
        }
        game.renderFrame();
        redraws.push(game.renderStats.staticRedraws);
        game.renderFrame();
        redraws.push(game.renderStats.staticRedraws);
        // One redraw as it starts to move, none on the way, one when it rests
        expect(redraws).toEqual([1, 0, 0, 0, 1, 0]);
    });

    it("draws a sprite the backend refuses on the 2D canvas, between runs", async () => {
        const game = await game2D();
        const big = new BrioSprite("big", "./big.png");
        big.size = { x: 8, y: 8 };
        game.loadedGameSprites.set("big", big);
        game.addObject(new BrioObject2D("obj_a", "spr", 1));
        game.addObject(new BrioObject2D("obj_big", "big", 2));
        game.addObject(new BrioObject2D("obj_b", "spr", 3));
        accept = (draw) => draw.image !== big.element;
        game.renderFrame();
        expect(timeline()).toEqual([
            "beginSprites",
            "drawSprite",
            "drawSprite",
            "endSprites",
            "present",
            "drawImage",
            "beginSprites",
            "drawSprite",
            "endSprites",
            "present",
        ]);
        expect(game.renderStats.gpuSprites2D).toBe(2);
        expect(game.renderStats.spriteRuns2D).toBe(2);
    });

    it("draws the rest of the frame on the 2D canvas after MAX_COMPOSITES_PER_FRAME runs", async () => {
        const game = await game2D();
        const pairs = MAX_COMPOSITES_PER_FRAME + 4;
        for (let i = 0; i < pairs; i++) {
            game.addObject(new BrioObject2D(`obj_${i}`, "spr", i * 2));
            const text = new BrioText(`txt_${i}`, "T");
            text.transform.rotation = 0.1;
            text.transform.depth = i * 2 + 1;
            game.addObject(text);
        }
        game.renderFrame();
        expect(game.renderStats.spriteRuns2D).toBe(MAX_COMPOSITES_PER_FRAME);
        expect(game.renderStats.gpuSprites2D).toBe(MAX_COMPOSITES_PER_FRAME);
        expect(timeline().filter((name) => name === "drawImage")).toHaveLength(4);
        expect(timeline().filter((name) => name === "beginSprites")).toHaveLength(
            MAX_COMPOSITES_PER_FRAME,
        );
        // The cap is per frame
        order.length = 0;
        game.renderFrame();
        expect(game.renderStats.spriteRuns2D).toBe(MAX_COMPOSITES_PER_FRAME);
    });

    it("opens a new run in the frame after one that threw mid-run", async () => {
        const game = await game2D();
        game.addObject(new BrioObject2D("obj_a", "spr", 1));
        accept = () => {
            throw new Error("draw failed");
        };
        expect(() => game.renderFrame()).toThrow("draw failed");
        accept = () => true;
        order.length = 0;
        game.renderFrame();
        expect(timeline()).toEqual(["beginSprites", "drawSprite", "endSprites", "present"]);
    });

    it("composites once for a split screen, 3D passes and the ui layer", async () => {
        const game = await game2D("hybrid");
        game.addLayer(new BrioLayer({ name: "hud", order: 10, policy: "ui" }));
        game.addObject(new BrioObject2D("obj_a", "spr", 1));
        game.addObject(new BrioObject2D("obj_hud", "spr", 1), "hud");
        for (const x of [0, 0.5]) {
            const view = new BrioViewport(x, 0, 0.5, 1);
            game.addCamera(new BrioCamera2D(`cam_${x}`, undefined, undefined, view));
        }
        game.addCamera(new BrioCamera3D("cam_3d"));
        game.renderFrame();
        const run = ["beginSprites", "drawSprite", "endSprites"];
        expect(timeline()).toEqual([...run, ...run, "beginPass", ...run, "present"]);
        expect(game.renderStats.composites).toBe(1);
        // A viewport that draws nothing on the 2D canvas does not clip it either
        expect(contexts[0].count("clip")).toBe(0);
    });

    it("clips the 2D canvas to the viewport of a camera once something draws on it", async () => {
        const game = await game2D();
        const text = new BrioText("txt", "T");
        text.transform.rotation = 0.1;
        text.transform.depth = 2;
        game.addObject(new BrioObject2D("obj_a", "spr", 1));
        game.addObject(text);
        for (const x of [0, 0.5]) {
            const view = new BrioViewport(x, 0, 0.5, 1);
            game.addCamera(new BrioCamera2D(`cam_${x}`, undefined, undefined, view));
        }
        const before = contexts[0].calls.length;
        game.renderFrame();
        const names = contexts[0].calls.slice(before).map((c) => c.name);
        expect(names.filter((name) => name === "clip")).toHaveLength(2);
        expect(names.filter((name) => name === "save").length).toBe(
            names.filter((name) => name === "restore").length,
        );
        const pass = ["beginSprites", "drawSprite", "endSprites", "present", "text:T"];
        expect(timeline()).toEqual([...pass, ...pass]);
    });

    it("hands sprites back to the 2D canvas when the game ends", async () => {
        const game = await game2D();
        const configure = vi.spyOn(BrioCompositor.prototype, "configure2D");
        game.end();
        expect(configure).toHaveBeenCalledWith(undefined);
    });

    it("keeps sprites on the 2D canvas with renderer2D 'canvas2d'", async () => {
        const game = new BrioGame({
            width: 200,
            height: 100,
            container: document.createElement("div"),
            renderer2D: "canvas2d",
        });
        await game.ready();
        expect(game.renderBackend).toBeUndefined();
        const sprite = new BrioSprite("spr", "./spr.png");
        sprite.size = { x: 8, y: 8 };
        game.loadedGameSprites.set("spr", sprite);
        game.addObject(new BrioObject2D("obj", "spr"));
        game.renderFrame();
        expect(log).toEqual([]);
        expect(contexts[0].count("drawImage")).toBe(1);
    });
});
