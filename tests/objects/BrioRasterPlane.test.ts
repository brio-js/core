import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioSpriteSheet } from "../../src/assets/BrioSpriteSheet";
import { BrioTileMap } from "../../src/assets/BrioTileMap";
import { BrioLayer } from "../../src/core/BrioLayer";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import {
    BrioRasterPlane,
    RASTER_LINE_FLOATS,
    type BrioRasterPlaneOptions,
} from "../../src/objects/BrioRasterPlane";
import { drawRasterPlane2D, rasterPlaneDrawOf } from "../../src/rendering/BrioRasterPlaneRenderer";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

function image(width = 64, height = 32): HTMLCanvasElement {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    return canvas;
}

function plane(options: BrioRasterPlaneOptions): BrioRasterPlane {
    const result = new BrioRasterPlane("plane", image(), options);
    result.layout(200, 100);
    return result;
}

/** Plane position shown at a pixel center, read from the line table. */
function shown(target: BrioRasterPlane, x: number, row: number, lines: number): [number, number] {
    const table = new Float32Array(lines * RASTER_LINE_FLOATS);
    target.buildTable(table, lines);
    const o = row * RASTER_LINE_FLOATS;
    return [table[o] + table[o + 2] * x, table[o + 1] + table[o + 3] * x];
}

describe("BrioRasterPlane", () => {
    it("shows the source unchanged by default, with its position at the center", () => {
        const flat = plane({ position: { x: 100, y: 50 } });
        expect(shown(flat, 30, 10, 100)).toEqual([30, 10.5]);
    });

    it.each<[string, BrioRasterPlaneOptions]>([
        ["affine", { scale: { x: 2, y: 0.5 }, origin: { x: 0.3, y: 0.8 } }],
        ["perspective", { projection: "perspective", height: 40, fov: 60, horizon: 0.2 }],
    ])("projects, unprojects and rasterizes the same mapping (%s)", (_, options) => {
        const target = plane({
            ...options,
            position: { x: 300, y: 200 },
            angle: 0.7,
            rect: { x: 0.1, y: 0.25, width: 0.8, height: 0.5 },
        });
        const at = { x: 0, y: 0 };
        // The center of row 30 of 50, 70 pixels into the rectangle
        const screen = { x: 200 * 0.1 + 70, y: 100 * 0.25 + 30.5 };
        expect(target.unproject(screen, at)).toBe(true);
        const [u, v] = shown(target, 70, 30, 50);
        expect(at.x).toBeCloseTo(u, 2);
        expect(at.y).toBeCloseTo(v, 2);
        const back = { x: 0, y: 0, scale: 0, distance: 0 };
        expect(target.project(at, back)).toBe(true);
        expect(back.x).toBeCloseTo(screen.x);
        expect(back.y).toBeCloseTo(screen.y);
    });

    it("looks along its angle: up at zero, clockwise from there", () => {
        const floor = plane({ projection: "perspective" });
        const at = { x: 0, y: 0, scale: 0, distance: 0 };
        expect(floor.project({ x: 0, y: -50 }, at)).toBe(true);
        expect(at.distance).toBeCloseTo(50);
        expect(at.x).toBeCloseTo(100);
        expect(floor.project({ x: 0, y: 50 }, at)).toBe(false);
        floor.angle = Math.PI / 2;
        expect(floor.project({ x: 50, y: 0 }, at)).toBe(true);
        floor.moveForward(10, 4);
        expect(floor.position.x).toBeCloseTo(10);
        expect(floor.position.y).toBeCloseTo(4);
    });

    it("hides lines above the horizon and fades the far ones to the fog", () => {
        const floor = plane({
            projection: "perspective",
            horizon: 0.5,
            fog: { color: "#fff", start: 100, end: 400 },
        });
        const table = new Float32Array(100 * RASTER_LINE_FLOATS);
        floor.buildTable(table, 100);
        const line = (i: number): { opacity: number; fog: number } => ({
            opacity: table[i * RASTER_LINE_FLOATS + 4],
            fog: table[i * RASTER_LINE_FLOATS + 5],
        });
        expect(line(49).opacity).toBe(0);
        expect(line(50)).toEqual({ opacity: 1, fog: 1 });
        const middle = line(90).fog;
        expect(middle).toBeGreaterThan(0);
        expect(middle).toBeLessThan(1);
        const out = { x: 0, y: 0 };
        expect(floor.unproject({ x: 100, y: 40 }, out)).toBe(false);
    });

    it("lets onLine change every line, on every frame", () => {
        const wave = plane({});
        let calls = 0;
        wave.onLine = (line, index) => {
            calls++;
            line.u += index;
            if (index === 3) line.opacity = 0.25;
        };
        const table = new Float32Array(10 * RASTER_LINE_FLOATS);
        wave.buildTable(table, 10);
        expect(calls).toBe(10);
        expect(table[4 * RASTER_LINE_FLOATS] - table[3 * RASTER_LINE_FLOATS]).toBe(1);
        expect(table[3 * RASTER_LINE_FLOATS + 4]).toBe(0.25);
        // The line is reset for the next one
        expect(table[4 * RASTER_LINE_FLOATS + 4]).toBe(1);
    });

    it("stands sprites on the plane, nearer ones larger and in front", () => {
        const floor = plane({ projection: "perspective", height: 50 });
        const near = new BrioObject2D("near", "spr");
        const far = new BrioObject2D("far", "spr");
        for (const object of [near, far]) object.transform.size = { x: 16, y: 32 };
        expect(floor.place(near, { x: 0, y: -100 })).toBe(true);
        expect(floor.place(far, { x: 0, y: -400 })).toBe(true);
        const ratio = near.transform.renderSize.x / far.transform.renderSize.x;
        expect(ratio).toBeCloseTo(4);
        expect(near.transform.depth).toBeGreaterThan(far.transform.depth);
        // The bottom center touches the projected point
        const at = { x: 0, y: 0, scale: 0, distance: 0 };
        floor.project({ x: 0, y: -100 }, at);
        const { position, renderSize } = near.transform;
        expect(position.x + renderSize.x / 2).toBeCloseTo(at.x, 4);
        expect(position.y + renderSize.y).toBeCloseTo(at.y, 4);
        expect(floor.place(near, { x: 0, y: 100 })).toBe(false);
        expect(near.transform.visibility).toBe(false);
        expect(floor.place(near, { x: 0, y: -100 }, 10)).toBe(true);
        expect(near.transform.visibility).toBe(true);
    });

    it("changes its version with every property, and dirties its layer", () => {
        const target = plane({});
        const layer = new BrioLayer({ name: "bg", order: 0, policy: "static" });
        layer.addPlane(target);
        layer.addPlane(target);
        expect(layer.planes).toEqual([target]);
        const changes: Array<() => void> = [
            () => (target.angle = 1),
            () => (target.position.x = 4),
            () => (target.scale = { x: 2, y: 2 }),
            () => (target.origin = { x: 0, y: 0 }),
            () => (target.projection = "perspective"),
            () => (target.height = 10),
            () => (target.fov = 50),
            () => (target.horizon = 0.1),
            () => (target.fog = { color: "red", start: 1, end: 2 }),
            () => (target.repeat = false),
            () => (target.filter = "pixelated"),
            () => (target.opacity = 0.5),
            () => (target.visible = false),
            () => (target.lines = 224),
            () => (target.rect = { x: 0, y: 0.5, width: 1, height: 0.5 }),
            () => (target.source = image()),
            () => target.markSourceDirty(),
        ];
        for (const change of changes) {
            layer.clearDirty();
            expect(layer.isDirty).toBe(false);
            change();
            expect(layer.isDirty).toBe(true);
        }
        expect(layer.removePlane(target)).toBe(true);
        expect(layer.removePlane(target)).toBe(false);
    });
});

describe("raster plane renderer", () => {
    let contexts: ReturnType<typeof createRecordingContext>[];

    beforeEach(() => {
        contexts = [];
        stubCanvasContext(() => {
            const rec = createRecordingContext();
            contexts.push(rec);
            return rec.ctx;
        });
    });
    afterEach(() => vi.restoreAllMocks());

    it("describes the rectangle in canvas pixels and rebuilds the table only when needed", () => {
        const target = new BrioRasterPlane("plane", image(), {
            rect: { x: 0, y: 0.5, width: 1, height: 0.5 },
        });
        const draw = must(rasterPlaneDrawOf(target, 10, 20, 400, 200, 2, true));
        expect([draw.x, draw.y, draw.width, draw.height]).toEqual([10, 120, 400, 100]);
        expect([draw.planeWidth, draw.planeHeight]).toEqual([64, 32]);
        expect(draw.lines).toBe(100);
        expect(draw.unitsPerPixel).toBe(0.5);
        const version = draw.tableVersion;
        rasterPlaneDrawOf(target, 10, 20, 400, 200, 2, true);
        expect(draw.tableVersion).toBe(version);
        target.angle = 0.1;
        rasterPlaneDrawOf(target, 10, 20, 400, 200, 2, true);
        expect(draw.tableVersion).toBe(version + 1);
        target.lines = 40;
        target.filter = "pixelated";
        rasterPlaneDrawOf(target, 10, 20, 400, 200, 2, true);
        expect(draw.lines).toBe(40);
        expect(draw.smooth).toBe(false);
        target.visible = false;
        expect(rasterPlaneDrawOf(target, 10, 20, 400, 200, 2, true)).toBeUndefined();
    });

    it("draws a tile map as one image, and only its changed chunks again", () => {
        const sheet = new BrioSpriteSheet("sheet", "./plane_tiles.png", 16, 16, 2, 1);
        Object.defineProperty(sheet.texture.element, "naturalWidth", { value: 32 });
        const tiles = new Uint32Array(40 * 20).fill(1);
        const map = new BrioTileMap("map", 16, 16, { columns: 40, rows: 20, tiles });
        const target = new BrioRasterPlane("plane", map);
        expect(rasterPlaneDrawOf(target, 0, 0, 200, 100, 1, true)).toBeUndefined();
        map.tileset = sheet;
        const draw = must(rasterPlaneDrawOf(target, 0, 0, 200, 100, 1, true));
        expect([draw.planeWidth, draw.planeHeight]).toEqual([640, 320]);
        expect(contexts[0].count("drawImage")).toBe(800);
        const version = draw.imageVersion;
        rasterPlaneDrawOf(target, 0, 0, 200, 100, 1, true);
        expect(draw.imageVersion).toBe(version);
        map.setTile(0, 0, 2);
        rasterPlaneDrawOf(target, 0, 0, 200, 100, 1, true);
        expect(draw.imageVersion).toBeGreaterThan(version);
        expect(contexts[0].count("drawImage")).toBe(800 + 256);
    });

    it("fills one pattern row per visible line on the 2D canvas, then the fog", () => {
        const target = new BrioRasterPlane("plane", image(), {
            projection: "perspective",
            horizon: 0.5,
            fog: { color: "#ffffff", start: 0, end: 1e9 },
        });
        const draw = must(rasterPlaneDrawOf(target, 0, 0, 200, 100, 1, true));
        const main = createRecordingContext();
        drawRasterPlane2D(main.ctx, target, draw);
        const surface = contexts.find((rec) => rec.count("fill") > 0);
        expect(surface?.count("fill")).toBe(50);
        expect(surface?.count("fillRect")).toBe(50);
        expect(main.calls.filter((c) => c.name === "drawImage")[0].args.slice(1)).toEqual([
            0, 0, 200, 100,
        ]);
    });
});
