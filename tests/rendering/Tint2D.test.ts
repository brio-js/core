import { afterEach, describe, expect, it, vi } from "vitest";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioLayer } from "../../src/core/BrioLayer";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { tintedImage } from "../../src/rendering/tintedImages";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

function loaded(name: string): BrioSprite {
    const sprite = new BrioSprite(name, `./${name}.png`);
    Object.defineProperties(sprite.element, {
        complete: { value: true },
        naturalWidth: { value: 20 },
        naturalHeight: { value: 10 },
    });
    sprite.size = { x: 20, y: 10 };
    return sprite;
}

describe("Tint and blend mode of a 2D object", () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it("reads hex and rgb() colors and rejects the rest", () => {
        const object = new BrioObject2D("o", "spr");
        expect([object.tint, object.tintValue]).toEqual(["", 0xffffff]);
        object.tint = "#f80";
        expect(object.tintValue).toBe(0xff8800);
        object.tint = "rgb(1, 2, 3)";
        expect(object.tintValue).toBe(0x010203);
        expect(() => (object.tint = "tomato")).toThrow(/'tomato' is not a color/);
        expect(object.tint).toBe("rgb(1, 2, 3)");
        object.tint = "";
        expect(object.tintValue).toBe(0xffffff);
    });

    it("goes into copies and checkpoints", () => {
        const object = new BrioObject2D("o", "spr");
        object.tint = "#123456";
        object.blendMode = "additive";
        object.ySortOffset = -4;
        const state = object.captureState();
        const copy = BrioObject2D.clone(object, "copy");
        for (const other of [copy, new BrioObject2D("p", "spr")]) {
            other.restoreState(state);
            expect([other.tintValue, other.blendMode, other.ySortOffset]).toEqual([
                0x123456,
                "additive",
                -4,
            ]);
        }
        expect(BrioObject2D.clone(object, "copy").tint).toBe("#123456");
        // A state from before these properties
        const { tint: _tint, blendMode: _mode, ySortOffset: _offset, ...old } = state;
        object.restoreState(old);
        expect([object.tint, object.blendMode, object.ySortOffset]).toEqual(["", "normal", 0]);
    });

    it("keeps the tinted copies of an image, up to a limit", () => {
        stubCanvasContext(() => createRecordingContext().ctx);
        const sprite = loaded("spr");
        const red = must(tintedImage(sprite, 0xff0000));
        expect(tintedImage(sprite, 0xff0000)).toBe(red);
        sprite.sourceRect = { x: 0, y: 0, width: 5, height: 5 };
        const cell = must(tintedImage(sprite, 0xff0000));
        expect(cell).not.toBe(red);
        expect([cell.width, cell.height]).toEqual([5, 5]);
        for (let i = 0; i < 16; i++) tintedImage(sprite, i);
        expect(tintedImage(sprite, 0xff0000)).not.toBe(cell);
        // Another picture in the same element
        const last = tintedImage(sprite, 3);
        sprite.element.dispatchEvent(new Event("load"));
        expect(tintedImage(sprite, 3)).not.toBe(last);
        expect(tintedImage(new BrioSprite("late", "./late.png"), 1)).toBeUndefined();
    });

    it("draws the copy and the blend mode on the 2D canvas, on a static layer in every frame", async () => {
        const recorder = createRecordingContext();
        stubCanvasContext((type) => (type === "2d" ? recorder.ctx : null));
        const game = new BrioGame({
            width: 100,
            height: 100,
            container: document.createElement("div"),
            dimension: "2d",
            renderBackend: "canvas2d",
            renderer2D: "canvas2d",
        });
        const sprite = loaded("spr");
        game.loadedGameSprites.set("spr", sprite);
        game.addLayer(new BrioLayer({ name: "fx", order: 1, policy: "static" }));
        const object = new BrioObject2D("o", "spr");
        object.tint = "#ff0000";
        object.blendMode = "additive";
        game.addObject(object, "fx");
        game.load(() => []);
        await game.ready();
        for (let i = 0; i < 2; i++) {
            recorder.calls.length = 0;
            game.step(1 / 60);
            const images = recorder.calls.filter((call) => call.name === "drawImage");
            expect(images.at(-1)?.args[0]).toBe(tintedImage(sprite, 0xff0000));
        }
    });
});

describe("Layers with ySort", () => {
    const at = (name: string, y: number, height = 10, depth = 1): BrioObject2D => {
        const object = new BrioObject2D(name, "", depth);
        object.transform.size = { x: 10, y: height };
        object.transform.position = { x: 0, y };
        return object;
    };
    const order = (layer: BrioLayer): string => {
        const names: string[] = [];
        for (const object of layer.getSortedObjects()) names.push(object.name);
        return names.join(" ");
    };

    it("draws by the bottom edge inside one depth", () => {
        const layer = new BrioLayer({ name: "world", order: 0, ySort: true });
        const tree = at("tree", 0, 50);
        const hero = at("hero", 30);
        const sky = at("sky", 500, 10, 0);
        for (const object of [tree, hero, sky]) layer.addObject(object);
        expect(order(layer)).toBe("sky hero tree");
        hero.transform.position.y = 45;
        expect(order(layer)).toBe("sky tree hero");
        tree.ySortOffset = 20;
        expect(order(layer)).toBe("sky hero tree");
        layer.ySort = false;
        hero.transform.depth = 5;
        expect(order(layer)).toBe("sky tree hero");
    });

    it("uses the place in the world of a child", () => {
        const layer = new BrioLayer({ name: "world", order: 0, ySort: true });
        const cart = at("cart", 100);
        const rider = at("rider", -5);
        rider.transform.parent = cart.transform;
        const post = at("post", 92);
        for (const object of [rider, post, cart]) layer.addObject(object);
        // The feet of the rider are at 105 and those of the post at 102
        expect(order(layer)).toBe("post rider cart");
        cart.transform.scale = { x: 1, y: 2 };
        expect(order(layer)).toBe("post rider cart");
    });

    it("keeps the order of insertion for equal feet, and redraws a static layer when the order changes", () => {
        const layer = new BrioLayer({ name: "world", order: 0, policy: "static", ySort: true });
        const objects = Array.from({ length: 40 }, (_, i) => at(`o${i}`, 10));
        for (const object of objects) layer.addObject(object);
        expect(order(layer)).toBe(objects.map((object) => object.name).join(" "));
        layer.clearDirty();
        order(layer);
        expect(layer.isDirty).toBe(false);
        objects[0].transform.position.y = 11;
        layer.clearDirty();
        expect(order(layer).endsWith("o39 o0")).toBe(true);
        expect(layer.isDirty).toBe(true);
    });
});
