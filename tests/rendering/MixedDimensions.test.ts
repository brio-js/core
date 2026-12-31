import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioAnimation } from "../../src/assets/BrioAnimation";
import { BrioSpriteAnimator } from "../../src/animation/BrioSpriteAnimator";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { LayerView, resolveLayerView } from "../../src/cameras/layerView";
import { BrioLayer } from "../../src/core/BrioLayer";
import { BrioGame } from "../../src/game/BrioGame";
import { Matrix4 } from "../../src/math/index";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioSprite3D } from "../../src/objects/BrioSprite3D";
import { placeSprite, SpriteQuads } from "../../src/rendering/spriteQuads";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

/** A sprite whose image has loaded. */
function loaded(name: string, width = 200, height = 100, src = `./${name}.png`): BrioSprite {
    const sprite = new BrioSprite(name, src);
    Object.defineProperties(sprite.element, {
        complete: { value: true },
        naturalWidth: { value: width },
        naturalHeight: { value: height },
    });
    sprite.size = { x: width, y: height };
    return sprite;
}

const rounded = (values: ArrayLike<number>): number[] =>
    Array.from(values, (value) => Math.round(value * 1e4) / 1e4 + 0);

describe("BrioSprite3D", () => {
    it("shares the quad of a frame and the texture of an image", () => {
        const quads = new SpriteQuads();
        const sheet = loaded("sheet");
        const cell = loaded("cell", 200, 100, "./sheet.png");
        cell.sourceRect = { x: 100, y: 0, width: 50, height: 100 };
        const quad = must(quads.quadOf(cell));
        expect(quads.quadOf(cell)).toBe(quad);
        expect([quad.width, quad.height]).toEqual([50, 100]);
        // Half a texel in from the borders of the cell
        expect(rounded(quad.mesh.uvs.subarray(0, 2))).toEqual([0.5025, 0.005]);
        cell.sourceRect = { x: 0, y: 0, width: 50, height: 50 };
        expect(quads.quadOf(cell)).not.toBe(quad);

        const a = new BrioSprite3D("a", "sheet");
        const lit = new BrioSprite3D("b", "sheet", { lit: true });
        const pixel = new BrioSprite3D("c", "sheet", { filter: "nearest" });
        const material = quads.materialOf(sheet, a);
        expect(quads.materialOf(cell, a)).toBe(material);
        expect(quads.materialOf(sheet, lit).texture).toBe(material.texture);
        expect(quads.materialOf(sheet, pixel).texture).not.toBe(material.texture);

        const freed: unknown[] = [];
        quads.release(cell, true, (resource) => freed.push(resource));
        expect(freed).toHaveLength(1);
        quads.release(sheet, false, (resource) => freed.push(resource));
        expect(freed).toHaveLength(3);
        expect(freed).toContain(material.texture);
        expect(quads.materialOf(sheet, a)).not.toBe(material);
    });

    it("waits for the image", () => {
        expect(new SpriteQuads().quadOf(new BrioSprite("late", "./late.png"))).toBeUndefined();
    });

    it("turns to the camera as its billboard mode says", () => {
        const quad = must(new SpriteQuads().quadOf(loaded("spr")));
        // From the +x side and above, looking at the origin
        const view = Matrix4.lookAt(
            new Float32Array(16),
            { x: 10, y: 10, z: 0 },
            { x: 0, y: 0, z: 0 },
            { x: 0, y: 1, z: 0 },
        );
        const world = Matrix4.identity(new Float32Array(16));
        world[12] = 5;
        const place = (options: ConstructorParameters<typeof BrioSprite3D>[2], flip = false) => {
            const sprite = new BrioSprite3D("s", "spr", options);
            sprite.flipX = flip;
            placeSprite(sprite, quad, world, view);
            return rounded(sprite.quadMatrix);
        };
        // 200 x 100 pixels are 2 x 1 units
        const half = 0.7071;
        const facing = place({});
        expect(facing.slice(0, 3)).toEqual([0, 0, -2]);
        expect(facing.slice(4, 7)).toEqual([-half, half, 0]);
        expect(facing.slice(8, 11)).toEqual([half, half, 0]);
        expect(facing.slice(12)).toEqual([5, 0, 0, 1]);

        const standing = place({ billboard: "cylindrical", anchor: { x: 0.5, y: 1 } });
        expect(standing.slice(0, 3)).toEqual([0, 0, -2]);
        expect(standing.slice(4, 7)).toEqual([0, 1, 0]);
        // Its feet are at the position
        expect(standing.slice(12)).toEqual([5, 0.5, 0, 1]);

        expect(place({ billboard: "none" }).slice(0, 7)).toEqual([2, 0, 0, 0, 0, 1, 0]);
        // Mirrored by a half turn, so the determinant stays positive
        const mirrored = place({ billboard: "none", pixelsPerUnit: 50 }, true);
        expect(mirrored.slice(0, 11)).toEqual([-4, 0, 0, 0, 0, 2, 0, 0, 0, 0, -1]);
    });

    it("plays clips, clones and restores its state", () => {
        const sprite = new BrioSprite3D("hero", "walk_0", {
            billboard: "cylindrical",
            pixelsPerUnit: 32,
            anchor: { x: 0.5, y: 1 },
            lit: true,
            filter: "nearest",
        });
        const animator = new BrioSpriteAnimator(sprite);
        animator.play(new BrioAnimation({ name: "walk", frames: ["walk_0", "walk_1"], fps: 10 }));
        const before = sprite.captureState();
        animator.update(0.15);
        expect(sprite.sprite).toBe("walk_1");
        sprite.flipX = true;

        const copy = BrioObject3D.clone(sprite, "copy");
        expect(copy).toBeInstanceOf(BrioSprite3D);
        expect(copy).toMatchObject({
            sprite: "walk_1",
            billboard: "cylindrical",
            pixelsPerUnit: 32,
            anchor: { x: 0.5, y: 1 },
            lit: true,
            filter: "nearest",
            flipX: true,
        });
        sprite.restoreState(before);
        expect([sprite.sprite, sprite.flipX]).toEqual(["walk_0", false]);
        sprite.pixelsPerUnit = Number.NaN;
        expect(sprite.pixelsPerUnit).toBe(100);
    });
});

describe("BrioCamera3D.pixelCamera", () => {
    it("projects (x, -y) where the 2D camera draws (x, y)", () => {
        const flat = new BrioCamera2D("flat");
        flat.position = { x: 120, y: -40 };
        flat.size = { x: 400, y: 300 };
        flat.zoom = 1.5;
        flat.rotation = 0.3;
        const camera = new BrioCamera3D("props", { pixelCamera: flat });
        const view = resolveLayerView(new LayerView(), flat, undefined, 400, 300, 2);
        camera.matchPixels(view, 400, 300);
        camera.aspect = 400 / 300;
        // The matrix written there is the one its vectors give
        const { position, target, up } = camera;
        const looked = Matrix4.lookAt(new Float32Array(16), position, target, up);
        expect(rounded(camera.viewMatrix)).toEqual(rounded(looked));
        for (const [x, y] of [
            [150, 20],
            [260, -30],
            [120, -40],
        ]) {
            const screen = flat.worldToScreen({ x, y }, { scale: 2 });
            const ndc = camera.projectToNDC({ x, y: -y, z: 0 });
            expect((ndc.x + 1) * 200).toBeCloseTo(screen.x, 2);
            expect((1 - ndc.y) * 150).toBeCloseTo(screen.y, 2);
        }
    });
});

describe("the order of 2D layers and 3D cameras", () => {
    afterEach(async () => {
        await vi.dynamicImportSettled();
        vi.restoreAllMocks();
    });

    async function start(cameras: BrioCamera3D[], more: () => BrioObject3D[] = () => []) {
        // One context for every canvas: the backend draws on the canvas of the game
        const recorder = createRecordingContext();
        Object.assign(recorder.ctx, { canvas: { width: 200, height: 200 } });
        stubCanvasContext(() => recorder.ctx);
        const game = new BrioGame({
            width: 200,
            height: 200,
            container: document.createElement("div"),
            dimension: "hybrid",
            renderBackend: "canvas2d",
            renderer2D: "canvas2d",
        });
        for (const name of ["back", "front", "tree"]) {
            game.loadedGameSprites.set(name, loaded(name, 16, 16));
        }
        game.preload(() => [BrioMesh.createBox("mesh_box", 1, 1, 1)]);
        game.addLayer(new BrioLayer({ name: "back", order: 0 }));
        game.addLayer(new BrioLayer({ name: "front", order: 10 }));
        game.addObject(new BrioObject2D("back", "back"), "back");
        game.addObject(new BrioObject2D("front", "front"), "front");
        game.load(() => [...cameras, new BrioObject3D("box", "mesh_box"), ...more()]);
        await game.ready();
        const main = recorder.calls;
        const images = new Map(
            [...game.loadedGameSprites].map(([name, sprite]) => [sprite.element, name] as const),
        );
        return () => {
            main.length = 0;
            game.renderFrame();
            const order: string[] = [];
            for (const call of main) {
                const image = call.name === "drawImage" ? call.args[0] : undefined;
                const what =
                    call.name === "fill"
                        ? "3d"
                        : image instanceof HTMLImageElement
                          ? images.get(image)
                          : undefined;
                if (what && order[order.length - 1] !== what) order.push(what);
            }
            return { order, stats: game.renderStats };
        };
    }

    it("draws a camera without an order after every layer", async () => {
        const frame = await start([new BrioCamera3D("cam")]);
        expect(frame().order).toEqual(["back", "front", "3d"]);
    });

    it("draws each camera above the layers of its order", async () => {
        const camera = new BrioCamera3D("cam", { layerOrder: 5 });
        const last = new BrioCamera3D("last");
        const frame = await start([last, camera]);
        const { order, stats } = frame();
        expect(order).toEqual(["back", "3d", "front", "3d"]);
        expect([stats.passes2D, stats.passes3D]).toEqual([1, 2]);
        last.layerOrder = 0;
        expect(frame().order).toEqual(["back", "3d", "front"]);
        last.layerOrder = -1;
        camera.layerOrder = 10;
        expect(frame().order).toEqual(["3d", "back", "front", "3d"]);
    });

    it("draws 3D sprites on the 2D canvas over the objects, and says so once", async () => {
        const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
        const frame = await start([new BrioCamera3D("cam", { layerOrder: 5 })], () => [
            new BrioSprite3D("tree", "tree"),
        ]);
        expect(frame().order).toEqual(["back", "3d", "tree", "front"]);
        frame();
        const said = warn.mock.calls.filter((call: readonly unknown[]) =>
            String(call[0]).includes("BrioSprite3D"),
        );
        expect(said).toHaveLength(1);
    });
});
