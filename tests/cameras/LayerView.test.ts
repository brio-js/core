import { describe, expect, it } from "vitest";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioLayer, type BrioLayerOptions } from "../../src/core/BrioLayer";
import { BrioObject2D } from "../../src/objects/BrioObject2D";

const SPACE = { canvasWidth: 200, canvasHeight: 100 };

function layer(options: Partial<BrioLayerOptions>): BrioLayer {
    return new BrioLayer({ name: "layer", order: 0, ...options });
}

function camera(x: number, y: number, zoom = 1): BrioCamera2D {
    const cam = new BrioCamera2D("cam", { x, y }, { x: 200, y: 100 });
    cam.zoom = zoom;
    return cam;
}

describe("layer projection", () => {
    it("scales a layer around its origin, each axis on its own", () => {
        const cam = camera(30, 10);
        const plain = layer({});
        const scaled = layer({ scale: { x: 0.5, y: 0.25 }, scaleOrigin: { x: 0.5, y: 1 } });
        // The world point under the origin stays where it was
        const anchor = cam.screenToWorld({ x: 100, y: 100 }, { ...SPACE, layer: plain });
        expect(cam.worldToScreen(anchor, { ...SPACE, layer: scaled })).toEqual({ x: 100, y: 100 });
        const point = { x: anchor.x + 40, y: anchor.y - 40 };
        expect(cam.worldToScreen(point, { ...SPACE, layer: scaled })).toEqual({ x: 120, y: 90 });
    });

    it("converts back with screenToWorld for any mix of factors", () => {
        const cam = camera(37, -12, 1.7);
        cam.rotation = 0.4;
        const mixed = layer({
            scrollFactor: { x: 0.4, y: 0.7 },
            scale: { x: 0.6, y: 1.3 },
            scaleOrigin: { x: 0.2, y: 0.9 },
            zoomFactor: 0.35,
        });
        const space = { ...SPACE, layer: mixed, scale: 1.5 };
        const back = cam.screenToWorld(cam.worldToScreen({ x: 11, y: 23 }, space), space);
        expect(back.x).toBeCloseTo(11);
        expect(back.y).toBeCloseTo(23);
    });

    it("keeps a fixed backdrop still while the camera zooms around its center", () => {
        const sky = layer({ scrollFactor: { x: 0, y: 0 }, zoomFactor: 0 });
        const hills = layer({ scrollFactor: { x: 0.5, y: 0.5 }, zoomFactor: 0.5 });
        const center = { x: 400, y: 300 };
        const at = (zoom: number): BrioCamera2D =>
            camera(center.x - 100 / zoom, center.y - 50 / zoom, zoom);
        const star = { x: 20, y: 30 };
        expect(at(1).worldToScreen(star, { ...SPACE, layer: sky })).toEqual(star);
        const zoomed = at(3).worldToScreen(star, { ...SPACE, layer: sky });
        expect(zoomed.x).toBeCloseTo(20);
        expect(zoomed.y).toBeCloseTo(30);
        // What the half-following layer shows in the middle stays in the middle, twice as large at zoom 3
        const middle = at(1).screenToWorld({ x: 100, y: 50 }, { ...SPACE, layer: hills });
        const same = at(3).worldToScreen(middle, { ...SPACE, layer: hills });
        expect(same.x).toBeCloseTo(100);
        expect(same.y).toBeCloseTo(50);
        const beside = at(3).worldToScreen(
            { x: middle.x + 10, y: middle.y },
            { ...SPACE, layer: hills },
        );
        expect(beside.x).toBeCloseTo(120);
    });

    it("keeps the scroll factor conversion and culling of plain layers", () => {
        const cam = camera(100, 40, 2);
        const space = { ...SPACE, scrollFactor: { x: 0.5, y: 0.25 } };
        expect(cam.worldToScreen({ x: 60, y: 20 }, space)).toEqual({ x: 20, y: 20 });
        const object = new BrioObject2D("obj", "spr");
        object.transform.size = { x: 10, y: 10 };
        object.transform.position = { x: 45, y: 20 };
        expect(cam.isVisible(object, 1, { x: 0.5, y: 0.25 })).toBe(true);
        object.transform.position = { x: 30, y: 20 };
        expect(cam.isVisible(object, 1, { x: 0.5, y: 0.25 })).toBe(false);
    });

    it("marks the layer dirty when its projection or filter changes", () => {
        const still = layer({ policy: "static" });
        const changes: Array<() => void> = [
            () => (still.scale.x = 0.5),
            () => (still.scaleOrigin = { x: 0, y: 1 }),
            () => (still.zoomFactor = 0.5),
            () => (still.filter = "pixelated"),
        ];
        for (const change of changes) {
            still.clearDirty();
            expect(still.isDirty).toBe(false);
            change();
            expect(still.isDirty).toBe(true);
        }
    });
});
