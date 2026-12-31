import { describe, expect, it } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { LayerView } from "../../src/cameras/layerView";
import { BrioNineSlice } from "../../src/objects/BrioNineSlice";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioRepeatedSprite } from "../../src/objects/BrioRepeatedSprite";
import { BrioShape2D } from "../../src/objects/BrioShape2D";
import type { SelfDrawn2D } from "../../src/objects/SelfDrawn2D";
import type { SpriteDraw } from "../../src/rendering/contracts/RenderBackend";
import { Affine2D } from "../../src/rendering/gpu/Affine2D";
import { stubCanvasContext } from "../helpers/canvas";
import { fake } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

function loaded(name: string, width: number, height: number): BrioSprite {
    const sprite = new BrioSprite(name, `./${name}.png`);
    Object.defineProperties(sprite.element, {
        complete: { value: true },
        naturalWidth: { value: width },
        naturalHeight: { value: height },
    });
    return sprite;
}

const sprite = loaded("spr", 30, 30);
const id = new BrioObject2D("o", "spr").spriteId;
const sprites = { byId: (wanted: number) => (wanted === id ? sprite : undefined) };

function drawn(target: SelfDrawn2D, matrix = new Affine2D()): SpriteDraw[] {
    const out: SpriteDraw[] = [];
    const record = fake<SpriteDraw>({
        image: undefined,
        opacity: 1,
        tint: 0xffffff,
        additive: false,
        smooth: true,
    });
    const count = target.queue(
        (draw) => {
            out.push({ ...draw });
            return true;
        },
        matrix,
        record,
        sprites,
    );
    expect(count).toBe(out.length);
    // The record goes back to the sprites as it was
    expect([record.tint, record.additive, record.smooth]).toEqual([0xffffff, false, true]);
    return out;
}

const boxOf = (d: SpriteDraw): number[] => [d.x, d.y, d.ux, d.vy];
const sourceOf = (d: SpriteDraw): number[] => [d.sx, d.sy, d.sw, d.sh];

/** Area covered by the pieces; equal to the area of the object when they neither overlap nor leave a gap. */
function area(draws: readonly SpriteDraw[]): number {
    return draws.reduce((sum, d) => sum + Math.abs(d.ux * d.vy), 0);
}

describe("BrioNineSlice", () => {
    it("keeps the corners at their size and stretches the rest", () => {
        const panel = new BrioNineSlice("p", "spr", { width: 100, height: 60, insets: 10 });
        const draws = drawn(panel);
        expect(draws).toHaveLength(9);
        expect(area(draws)).toBeCloseTo(6000);
        const corner = draws.find((d) => d.sx === 20 && d.sy === 20);
        expect(corner && boxOf(corner)).toEqual([90, 50, 10, 10]);
        const center = draws[0];
        expect(boxOf(center)).toEqual([10, 10, 80, 40]);
        expect(sourceOf(center)).toEqual([10, 10, 10, 10]);
    });

    it("leaves the center out when asked", () => {
        const frame = new BrioNineSlice("p", "spr", {
            width: 100,
            height: 60,
            insets: { left: 5, top: 10, right: 5, bottom: 10 },
            center: false,
        });
        expect(area(drawn(frame))).toBeCloseTo(6000 - 90 * 40);
    });

    it("repeats the edges and cuts the last copy", () => {
        const panel = new BrioNineSlice("p", "spr", {
            width: 45,
            height: 30,
            insets: 10,
            fill: "repeat",
        });
        const top = drawn(panel).filter((d) => d.sy === 0 && d.sx === 10);
        expect(top.map((d) => [d.x, d.ux, d.sw])).toEqual([
            [10, 10, 10],
            [20, 10, 10],
            [30, 5, 5],
        ]);
    });

    it("shrinks borders that do not fit instead of crossing them", () => {
        const panel = new BrioNineSlice("p", "spr", { width: 10, height: 40, insets: 10 });
        const draws = drawn(panel);
        expect(area(draws)).toBeCloseTo(400);
        for (const d of draws) expect(d.x + d.ux).toBeLessThanOrEqual(10 + 1e-9);
    });

    it("draws bigger borders with borderScale", () => {
        const panel = new BrioNineSlice("p", "spr", {
            width: 100,
            height: 100,
            insets: 10,
            borderScale: 2,
        });
        expect(boxOf(drawn(panel)[0])).toEqual([20, 20, 60, 60]);
    });

    it("mirrors inside its own box", () => {
        const panel = new BrioNineSlice("p", "spr", { width: 100, height: 60, insets: 10 });
        panel.transform.flip = { x: true, y: false };
        const left = drawn(panel).find((d) => d.sx === 0 && d.sy === 0);
        expect(left && boxOf(left)).toEqual([100, 0, -10, 10]);
    });

    it("copies its options", () => {
        const panel = new BrioNineSlice("p", "spr", { width: 100, height: 60, insets: 7 });
        const copy = BrioObject2D.clone(panel, "q");
        expect(copy).toBeInstanceOf(BrioNineSlice);
        expect((copy as BrioNineSlice).insets.left).toBe(7);
        expect(copy.transform.size.x).toBe(100);
    });

    it("draws nothing before its image loads", () => {
        const panel = new BrioNineSlice("p", "missing", { width: 10, height: 10, insets: 1 });
        expect(drawn(panel)).toHaveLength(0);
    });
});

describe("BrioRepeatedSprite", () => {
    it("fills its area with copies and cuts those at the edges", () => {
        const wall = new BrioRepeatedSprite("w", "spr", { width: 70, height: 45 });
        const draws = drawn(wall);
        expect(draws).toHaveLength(6);
        expect(area(draws)).toBeCloseTo(70 * 45);
        expect(sourceOf(draws[2])).toEqual([0, 0, 10, 30]);
    });

    it("scrolls without end", () => {
        const wall = new BrioRepeatedSprite("w", "spr", { width: 60, height: 30 });
        wall.scroll(-3000010, 0);
        const draws = drawn(wall);
        expect(draws.map((d) => [d.x, d.ux, d.sx])).toEqual([
            [0, 20, 10],
            [20, 30, 0],
            [50, 10, 0],
        ]);
        expect(Math.abs(wall.offset.x)).toBeLessThan(30);
    });

    it("draws only the copies the camera sees, turned or not", () => {
        const wall = new BrioRepeatedSprite("w", "spr", { width: 30000, height: 30000 });
        const view = new LayerView();
        Object.assign(view, { left: 3000, top: 3000, right: 3059, bottom: 3029 });
        expect(wall.isVisibleIn(view)).toBe(true);
        expect(drawn(wall)).toHaveLength(2);
        // The view was for that draw only
        wall.transform.size = { x: 60, y: 30 };
        expect(drawn(wall)).toHaveLength(2);
    });

    it("keeps its offset in a saved state", () => {
        const wall = new BrioRepeatedSprite("w", "spr", { width: 60, height: 30 });
        wall.scroll(5, 6);
        const state = wall.captureState();
        wall.offset = { x: 0, y: 0 };
        wall.restoreState(state);
        expect(wall.offset).toEqual({ x: 5, y: 6 });
    });

    it("draws nothing at a scale of zero", () => {
        const wall = new BrioRepeatedSprite("w", "spr", { width: 60, height: 30, tileScale: 0 });
        expect(drawn(wall)).toHaveLength(0);
    });
});

describe("BrioShape2D", () => {
    it("queues a rectangle as its fill and four sides that do not overlap", () => {
        const context = stubCanvasContext(() => createRecordingContext().ctx);
        const box = BrioShape2D.rectangle("b", 20, 10, {
            fill: "rgba(255, 0, 0, 0.5)",
            stroke: "#00ff00",
            strokeWidth: 2,
        });
        box.tint = "#808080";
        const draws = drawn(box);
        expect(draws.map(boxOf)).toEqual([
            [0, 0, 20, 10],
            [-1, -1, 22, 2],
            [-1, 9, 22, 2],
            [-1, 1, 2, 8],
            [19, 1, 2, 8],
        ]);
        expect([draws[0].tint, draws[0].opacity]).toEqual([0x800000, 0.5]);
        expect(draws[1].tint).toBe(0x008000);
        context.mockRestore();
    });

    it("measures itself with its outline for the camera", () => {
        const line = BrioShape2D.line(
            "l",
            { x: 0, y: 0 },
            { x: -50, y: 0 },
            { stroke: "#ffffff", strokeWidth: 4 },
        );
        const view = new LayerView();
        Object.assign(view, { left: -60, top: 1, right: -40, bottom: 10 });
        expect(line.isVisibleIn(view)).toBe(true);
        Object.assign(view, { top: 3 });
        expect(line.isVisibleIn(view)).toBe(false);
    });

    it("refuses a color it cannot read, and keeps the old one", () => {
        const box = BrioShape2D.rectangle("b", 10, 10, { fill: "#ff0000" });
        expect(() => (box.fill = "tomato")).toThrow(TypeError);
        expect(box.fill).toBe("#ff0000");
    });

    it("follows its geometry", () => {
        const bar = BrioShape2D.rectangle("b", 100, 8, { fill: "#ff0000" });
        bar.geometry = { type: "rectangle", width: 40, height: 8 };
        expect(bar.transform.size.x).toBe(40);
        expect(bar.transform.renderSize.x).toBe(40);
    });

    it("restores what it looked like", () => {
        const zone = BrioShape2D.circle("z", 5, { fill: "#ff0000" });
        const state = zone.captureState();
        zone.fill = "#00ff00";
        zone.geometry = { type: "ellipse", width: 2, height: 2 };
        zone.restoreState(state);
        expect([zone.fill, zone.transform.size.x]).toEqual(["#ff0000", 10]);
    });

    it("copies itself", () => {
        const copy = BrioObject2D.clone(BrioShape2D.circle("z", 5, { stroke: "#123456" }), "y");
        expect((copy as BrioShape2D).stroke).toBe("#123456");
        expect((copy as BrioShape2D).geometry.type).toBe("ellipse");
    });
});
