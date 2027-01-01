import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioUIButton } from "../../src/ui/widgets/BrioUIButton";
import { BrioUICanvas } from "../../src/ui/widgets/BrioUICanvas";
import { BrioUIGroup } from "../../src/ui/widgets/BrioUIGroup";
import { BrioUIImage } from "../../src/ui/widgets/BrioUIImage";
import { BrioUILabel } from "../../src/ui/widgets/BrioUILabel";
import { BrioUIPanel } from "../../src/ui/widgets/BrioUIPanel";
import { BrioUIProgressBar } from "../../src/ui/widgets/BrioUIProgressBar";
import { BrioUISlider } from "../../src/ui/widgets/BrioUISlider";
import type { BrioUIWidget } from "../../src/ui/widgets/BrioUIWidget";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

const DT = 1 / 60;
let container: HTMLDivElement;

beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    stubCanvasContext(() => createRecordingContext().ctx);
});

afterEach(() => {
    container.remove();
    vi.restoreAllMocks();
});

async function makeGame(): Promise<BrioGame> {
    const game = new BrioGame({ width: 320, height: 180, container });
    await game.ready();
    return game;
}

const box = (width: number, height: number, options = {}): BrioUIPanel =>
    new BrioUIPanel({ width, height, ...options });
const rects = (widgets: readonly BrioUIWidget[]): number[][] =>
    widgets.map(({ rect }) => [rect.x, rect.y, rect.width, rect.height]);

function moveTo(game: BrioGame, x: number, y: number): void {
    game.input.inject({ device: "mouse", type: "move", x, y });
}
function mouse(game: BrioGame, type: "down" | "up", button = 0): void {
    game.input.inject({ device: "mouse", type, button });
}
function touch(game: BrioGame, type: "start" | "move" | "end", x: number, y: number, id = 1): void {
    game.input.inject({ device: "touch", type, id, x, y });
}
function press(game: BrioGame, key: string): void {
    game.input.inject({ device: "keyboard", type: "down", key });
    game.step(DT);
    game.input.inject({ device: "keyboard", type: "up", key });
    game.step(DT);
}
function useKeys(game: BrioGame): void {
    game.useKeyboard();
    game.input.bind("up", "ArrowUp").bind("down", "ArrowDown");
    game.input.bind("left", "ArrowLeft").bind("right", "ArrowRight").bind("ok", "Enter");
    game.ui.focusNavigation = {
        up: "up",
        down: "down",
        left: "left",
        right: "right",
        accept: "ok",
    };
}

describe("layout of canvas widgets", () => {
    it("places widgets by their anchors, margins and the padding of the canvas", async () => {
        const game = await makeGame();
        const canvas = new BrioUICanvas(game, { padding: 10 });
        canvas.add(
            box(20, 10),
            box(20, 10, { anchor: "bottom-right", margin: { right: 5 } }),
            box(20, 10, { anchor: "center" }),
            box(20, 10, { width: "fill", anchor: "bottom", margin: 2 }),
        );
        game.renderFrame();
        expect(rects(canvas.children)).toEqual([
            [10, 10, 20, 10],
            [285, 160, 20, 10],
            [150, 85, 20, 10],
            [12, 158, 296, 10],
        ]);
        game.resize(400, 200);
        game.renderFrame();
        expect(rects(canvas.children)[1]).toEqual([365, 180, 20, 10]);
    });

    it("puts columns and rows one after the other, and shares what is left", async () => {
        const game = await makeGame();
        const canvas = new BrioUICanvas(game);
        const column = new BrioUIPanel({ width: 100, height: 100, padding: 10, gap: 5 }, [
            box(30, 10),
            new BrioUIGroup({ height: "fill" }),
            new BrioUIProgressBar({ height: 20 }),
        ]);
        const row = new BrioUIGroup(
            { layout: "row", width: 100, height: 40, gap: 0, justify: "end", align: "center" },
            [box(10, 10), box(10, 20), box(10, 30, { visible: false })],
        );
        canvas.add(column, row);
        game.renderFrame();
        expect(rects(column.children)).toEqual([
            [10, 10, 30, 10],
            [10, 25, 80, 40],
            [10, 70, 80, 20],
        ]);
        expect(rects(row.children).slice(0, 2)).toEqual([
            [80, 15, 10, 10],
            [90, 10, 10, 20],
        ]);
    });

    it("makes grid columns as wide as their widest widget, without the hidden ones", async () => {
        const game = await makeGame();
        const grid = new BrioUIGroup({ layout: "grid", columns: 2, gap: 4 }, [
            box(10, 10),
            box(20, 10),
            box(99, 99, { visible: false }),
            box(30, 8),
            box(5, 6),
        ]);
        new BrioUICanvas(game).add(grid);
        game.renderFrame();
        expect(grid.rect).toEqual({ x: 0, y: 0, width: 54, height: 22 });
        const [a, b, , c, d] = rects(grid.children);
        expect([a, b, c, d]).toEqual([
            [0, 0, 10, 10],
            [34, 0, 20, 10],
            [0, 14, 30, 8],
            [34, 14, 5, 6],
        ]);
    });

    it("follows changes, and leaves the objects of the game alone", async () => {
        const game = await makeGame();
        const canvas = new BrioUICanvas(game, { name: "hud" });
        const panel = box(20, 10);
        canvas.add(panel, new BrioUIImage("spr_none", { width: 8, height: 8 }));
        game.renderFrame();
        expect(canvas.layer.objectCount).toBe(2);
        expect(game.gameObjects.size).toBe(0);
        panel.width = 50;
        panel.anchor = "right";
        game.renderFrame();
        expect(panel.rect).toEqual({ x: 270, y: 85, width: 50, height: 10 });
        expect(canvas.remove(panel)).toBe(true);
        expect(canvas.layer.objectCount).toBe(1);
        expect(canvas.remove(panel)).toBe(false);
        canvas.add(panel);
        game.renderFrame();
        expect(canvas.layer.objectCount).toBe(2);
        canvas.dispose();
        canvas.dispose();
        expect(canvas.layer.objectCount).toBe(0);
    });

    it("draws later widgets over earlier ones, and children over their container", async () => {
        const game = await makeGame();
        const canvas = new BrioUICanvas(game);
        const first = new BrioUIPanel({}, [new BrioUILabel("a")]);
        canvas.add(first, box(10, 10));
        game.renderFrame();
        first.add(box(5, 5));
        game.renderFrame();
        const depths = canvas.layer.getSortedObjects().map(({ transform }) => transform.depth);
        expect(depths).toEqual([0, 1, 2, 3]);
        const order = [...first.parts, ...must(first.children[0]).parts].map((part) => part.depth);
        expect(order).toEqual([0, 1]);
    });

    it("rejects a widget that is already somewhere, or that would hold itself", () => {
        const inner = new BrioUIGroup();
        const outer = new BrioUIGroup({}, [inner]);
        expect(() => new BrioUIGroup().add(inner)).toThrow(/already in a container/);
        expect(() => inner.add(outer)).toThrow(/inside itself/);
        outer.clear();
        expect(outer.children).toHaveLength(0);
        expect(() => new BrioUIGroup().add(inner)).not.toThrow();
    });

    it("finds widgets by name", async () => {
        const canvas = new BrioUICanvas(await makeGame());
        const label = new BrioUILabel("x", { name: "score" });
        canvas.add(new BrioUIPanel({}, [label]));
        expect(canvas.find("score")).toBe(label);
        expect(canvas.find("nothing")).toBeUndefined();
    });
});

describe("pointers on canvas widgets", () => {
    it("clicks a button at the start of the frame, and keeps the press from the game", async () => {
        const game = await makeGame();
        const canvas = new BrioUICanvas(game);
        const onClick = vi.fn();
        const button = new BrioUIButton("Go", { width: 60, height: 20, onClick });
        canvas.add(button);
        game.input.bind("shoot", { device: "mouse", button: "left" });
        game.step(DT);
        moveTo(game, 10, 10);
        mouse(game, "down");
        const seen: boolean[] = [];
        game.update(() => {
            seen.push(game.mouse.isPressed(), game.input.isDown("shoot"));
        });
        game.step(DT);
        expect(button.isPressed).toBe(true);
        expect(canvas.hasPointer).toBe(true);
        mouse(game, "up");
        game.step(DT);
        expect(onClick).toHaveBeenCalledTimes(1);
        expect(game.input.isUp("shoot")).toBe(false);
        expect(seen.some(Boolean)).toBe(false);
        // Outside of it the game has the mouse
        moveTo(game, 200, 100);
        mouse(game, "down");
        expect(game.mouse.isPressed()).toBe(true);
        game.step(DT);
        expect(seen.some(Boolean)).toBe(true);
        expect(canvas.hasPointer).toBe(false);
        expect(onClick).toHaveBeenCalledTimes(1);
        game.pause();
    });

    it("sees a click shorter than a frame, and none that ends elsewhere", async () => {
        const game = await makeGame();
        const onClick = vi.fn();
        new BrioUICanvas(game).add(new BrioUIButton("", { width: 60, height: 20, onClick }));
        moveTo(game, 10, 10);
        mouse(game, "down");
        mouse(game, "up");
        game.step(DT);
        expect(onClick).toHaveBeenCalledTimes(1);
        mouse(game, "down");
        game.step(DT);
        moveTo(game, 200, 100);
        mouse(game, "up");
        game.step(DT);
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("leaves disabled buttons dead, but in the way", async () => {
        const game = await makeGame();
        const onClick = vi.fn();
        const panel = new BrioUIPanel({ enabled: false }, [
            new BrioUIButton("", { width: 60, height: 20, onClick }),
        ]);
        new BrioUICanvas(game).add(panel);
        moveTo(game, 20, 20);
        mouse(game, "down");
        mouse(game, "up");
        game.step(DT);
        expect(onClick).not.toHaveBeenCalled();
        panel.enabled = true;
        game.step(DT);
        mouse(game, "down");
        mouse(game, "up");
        game.step(DT);
        expect(onClick).toHaveBeenCalledTimes(1);
    });

    it("takes a tap once, although the browser tells it again as a mouse press", async () => {
        const game = await makeGame();
        const canvas = new BrioUICanvas(game);
        const onClick = vi.fn(() => (canvas.visible = false));
        canvas.add(new BrioUIButton("", { width: 60, height: 20, onClick }));
        game.step(DT);
        touch(game, "start", 10, 10);
        game.step(DT);
        expect(game.touch.isTouching).toBe(false);
        touch(game, "end", 10, 10);
        game.step(DT);
        expect(onClick).toHaveBeenCalledTimes(1);
        // The menu closed: the echo must not become a shot in the game under it
        moveTo(game, 11, 10);
        mouse(game, "down");
        const pressed: boolean[] = [];
        game.systems.add({
            name: "watch",
            phase: "update",
            update: () => void pressed.push(game.mouse.isPressed()),
        });
        game.step(DT);
        expect(pressed).toEqual([false]);
        mouse(game, "up");
        for (let i = 0; i < 60; i++) game.step(DT);
        pressed.length = 0;
        mouse(game, "down");
        game.step(DT);
        expect(pressed).toEqual([true]);
    });

    it("follows several fingers, each on its own widget", async () => {
        const game = await makeGame();
        const a = new BrioUISlider({ width: 110 });
        const b = new BrioUISlider({ width: 110, anchor: "bottom-left" });
        new BrioUICanvas(game).add(a, b);
        game.step(DT);
        touch(game, "start", 5, 10, 1);
        touch(game, "start", 105, 170, 2);
        touch(game, "start", 200, 100, 3);
        game.step(DT);
        expect([a.value, b.value]).toEqual([0, 1]);
        expect(game.touch.touches.map(({ id }) => id)).toEqual([3]);
        touch(game, "move", 55, 90, 1);
        game.step(DT);
        expect(a.value).toBe(0.5);
        expect(b.value).toBe(1);
    });

    it("gives the pointer to the canvas on top, and to none under a modal one", async () => {
        const game = await makeGame();
        const under = vi.fn();
        const over = vi.fn();
        const options = { width: 60, height: 20 };
        const dialog = new BrioUICanvas(game, { name: "dialog", order: 200, modal: true });
        dialog.add(new BrioUIButton("", { ...options, onClick: over }));
        const hud = new BrioUICanvas(game, { name: "hud" });
        const far = new BrioUIButton("", { ...options, anchor: "bottom", onClick: under });
        hud.add(new BrioUIButton("", { ...options, onClick: under }), far);
        const click = (x: number, y: number) => {
            moveTo(game, x, y);
            mouse(game, "down");
            mouse(game, "up");
            game.step(DT);
        };
        click(10, 10);
        click(160, 170);
        expect([over.mock.calls.length, under.mock.calls.length]).toEqual([1, 0]);
        expect(far.isHovered).toBe(false);
        dialog.visible = false;
        click(160, 170);
        expect(under).toHaveBeenCalledTimes(1);
        expect(far.isHovered).toBe(true);
    });

    it("drops a press that the browser never ended", async () => {
        const game = await makeGame();
        const button = new BrioUIButton("", { width: 60, height: 20 });
        new BrioUICanvas(game).add(button);
        moveTo(game, 10, 10);
        mouse(game, "down");
        game.step(DT);
        expect(button.isPressed).toBe(true);
        window.dispatchEvent(new Event("blur"));
        game.step(DT);
        expect(button.isPressed).toBe(false);
    });
});

describe("focus of canvas widgets", () => {
    it("moves with the actions, skips what cannot be used, and accepts", async () => {
        const game = await makeGame();
        useKeys(game);
        const clicked: string[] = [];
        const entry = (name: string, options = {}) =>
            new BrioUIButton(name, { name, onClick: () => clicked.push(name), ...options });
        const canvas = new BrioUICanvas(game);
        canvas.add(new BrioUIPanel({}, [entry("a"), entry("b", { enabled: false }), entry("c")]));
        game.step(DT);
        press(game, "ArrowDown");
        expect(canvas.focused?.name).toBe("a");
        press(game, "ArrowDown");
        expect(canvas.focused?.name).toBe("c");
        press(game, "Enter");
        press(game, "ArrowDown");
        expect(canvas.focused?.name).toBe("c");
        press(game, "ArrowUp");
        press(game, "Enter");
        expect(clicked).toEqual(["c", "a"]);
        must(canvas.find("a")).visible = false;
        press(game, "Enter");
        expect(clicked).toEqual(["c", "a"]);
    });

    it("goes to what is next in line, although its center is to a side", async () => {
        const game = await makeGame();
        useKeys(game);
        const top = new BrioUIButton("", { width: 200, height: 20 });
        const slider = new BrioUISlider({ width: 60, margin: { left: 140 } });
        const bottom = new BrioUIButton("", { width: 200, height: 20 });
        const canvas = new BrioUICanvas(game).add(new BrioUIPanel({}, [top, slider, bottom]));
        canvas.focus(top);
        press(game, "ArrowDown");
        expect(canvas.focused).toBe(slider);
        press(game, "ArrowDown");
        expect(canvas.focused).toBe(bottom);
    });

    it("changes a slider with left and right", async () => {
        const game = await makeGame();
        useKeys(game);
        const changes: number[] = [];
        const onChange = (value: number) => changes.push(value);
        const slider = new BrioUISlider({ min: 0, max: 1, step: 0.1, value: 0.2, onChange });
        const canvas = new BrioUICanvas(game).add(slider);
        canvas.focus(slider);
        press(game, "ArrowRight");
        press(game, "ArrowRight");
        expect(slider.value).toBe(0.4);
        for (let i = 0; i < 6; i++) press(game, "ArrowLeft");
        expect(slider.value).toBe(0);
        expect(changes).toEqual([0.3, 0.4, 0.3, 0.2, 0.1, 0]);
    });

    it("leaves the keys to a DOM root that shows a control", async () => {
        const game = await makeGame();
        useKeys(game);
        const onClick = vi.fn();
        const button = new BrioUIButton("a", { onClick });
        new BrioUICanvas(game).add(button).focus(button);
        const root = game.ui.mount("menu");
        root.element.innerHTML = "<button>DOM</button>";
        press(game, "Enter");
        expect(onClick).not.toHaveBeenCalled();
        root.remove();
        press(game, "Enter");
        expect(onClick).toHaveBeenCalledTimes(1);
    });
});

describe("canvas widgets and the rest of the game", () => {
    it("follow a state store", async () => {
        const game = await makeGame();
        const hud = game.state.define("hud", { defaults: { hp: 50, score: 3 } });
        const bar = new BrioUIProgressBar({ value: hud.bind("hp"), max: 100 });
        const label = new BrioUILabel(hud.bind("score", (score) => `Score ${score}`));
        const canvas = new BrioUICanvas(game).add(bar, label);
        expect([bar.ratio, label.text]).toEqual([0.5, "Score 3"]);
        hud.set("hp", 200);
        hud.set("score", 4);
        game.step(DT);
        expect([bar.ratio, label.text]).toEqual([1, "Score 4"]);
        canvas.clear();
        hud.set("score", 5);
        game.step(DT);
        expect(label.text).toBe("Score 4");
        canvas.add(label);
        expect(label.text).toBe("Score 5");
        expect(() => hud.bind("nothing" as "hp")).toThrow(/unknown key/);
    });

    it("belong to a scene: they react while it is open and end with it", async () => {
        const game = await makeGame();
        const menu = new BrioScene("menu");
        const level = new BrioScene("level");
        game.addScene(menu);
        game.addScene(level);
        game.setScene("menu");
        const onClick = vi.fn();
        const canvas = new BrioUICanvas(game, { scene: menu });
        canvas.add(new BrioUIButton("", { width: 60, height: 20, onClick }));
        const click = () => {
            moveTo(game, 10, 10);
            mouse(game, "down");
            mouse(game, "up");
            game.step(DT);
        };
        click();
        expect(onClick).toHaveBeenCalledTimes(1);
        game.setScene("level");
        click();
        expect(onClick).toHaveBeenCalledTimes(1);
        game.removeScene("menu");
        expect(canvas.layer.objectCount).toBe(0);
    });

    it("send their requests once in a replay", async () => {
        const play = async (drive: (game: BrioGame) => void): Promise<number> => {
            const game = await makeGame();
            let count = 0;
            game.ui.onRequest("buy", () => count++);
            new BrioUICanvas(game).add(
                new BrioUIButton("", { width: 60, height: 20, onClick: () => game.ui.send("buy") }),
            );
            drive(game);
            return count;
        };
        let saved = "";
        const first = await play((game) => {
            game.input.record();
            moveTo(game, 10, 10);
            mouse(game, "down");
            game.step(DT);
            mouse(game, "up");
            game.step(DT);
            game.step(DT);
            saved = JSON.stringify(game.input.stopRecording());
        });
        const again = await play((game) => {
            game.input.replay(JSON.parse(saved) as unknown);
            for (let i = 0; i < 4; i++) game.step(DT);
        });
        expect([first, again]).toEqual([1, 1]);
        expect(saved).not.toContain("request");
    });

    it("stay out of saves", async () => {
        const game = await makeGame();
        const label = new BrioUILabel("before");
        new BrioUICanvas(game).add(label);
        game.createCheckpoint();
        label.text = "after";
        game.restoreCheckpoint();
        expect(label.text).toBe("after");
    });

    it("ignore what was pressed while the game was paused", async () => {
        const game = await makeGame();
        const onClick = vi.fn();
        new BrioUICanvas(game).add(new BrioUIButton("", { width: 60, height: 20, onClick }));
        game.update(() => {});
        game.pause();
        moveTo(game, 10, 10);
        mouse(game, "down");
        mouse(game, "up");
        game.resume();
        game.step(DT);
        expect(onClick).not.toHaveBeenCalled();
        game.pause();
    });

    it("rejects a slider without a range", () => {
        expect(() => new BrioUISlider({ min: 1, max: 1 })).toThrow(RangeError);
    });
});
