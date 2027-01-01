import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioUIButton } from "../../src/ui/widgets/BrioUIButton";
import { BrioUICanvas } from "../../src/ui/widgets/BrioUICanvas";
import {
    BrioUIVirtualButton,
    BrioUIVirtualStick,
} from "../../src/ui/widgets/BrioUIVirtualControls";
import { stubCanvasContext } from "../helpers/canvas";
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
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

/** A game of 400 by 300 with a stick at the left, a button at the right, and actions that read them. */
async function makeGame() {
    const game = new BrioGame({ width: 400, height: 300, container });
    await game.ready();
    const canvas = new BrioUICanvas(game);
    const stick = new BrioUIVirtualStick({
        control: "move",
        radius: 50,
        deadzone: 0.2,
        show: "always",
        anchor: "bottom-left",
    });
    const button = new BrioUIVirtualButton({
        control: "jump",
        label: "A",
        show: "always",
        anchor: "bottom-right",
    });
    canvas.add(stick, button);
    game.input.bind("left", { device: "virtual", control: "move", axis: 0, direction: -1 });
    game.input.bind("right", { device: "virtual", control: "move", axis: 0, direction: 1 });
    game.input.bind("jump", { device: "virtual", control: "jump" });
    game.renderFrame();
    return { game, canvas, stick, button };
}

type Touch = "start" | "move" | "end";
function touch(game: BrioGame, type: Touch, id: number, x: number, y: number): void {
    game.input.inject({ device: "touch", type, id, x, y });
}

/** What the game's code reads in the next frame. */
function frame(game: BrioGame) {
    let seen = { axis: 0, down: false, pressed: false, released: false, touches: 0 };
    game.update(() => {
        seen = {
            axis: game.input.axis("left", "right"),
            down: game.input.isDown("jump"),
            pressed: game.input.isPressed("jump"),
            released: game.input.isUp("jump"),
            touches: game.touch.touchCount,
        };
    });
    game.step(DT);
    return seen;
}

describe("virtual controls of a canvas interface", () => {
    it("drive an axis and an action with two fingers, which the game does not see", async () => {
        const { game, stick, button } = await makeGame();
        expect(stick.rect).toEqual({ x: 0, y: 200, width: 100, height: 100 });
        expect(button.rect).toEqual({ x: 328, y: 228, width: 72, height: 72 });
        touch(game, "start", 1, 50, 250);
        expect(frame(game)).toMatchObject({ axis: 0, down: false, touches: 0 });
        // 30 of 50 pixels, of which the first 10 do not count
        touch(game, "move", 1, 80, 250);
        touch(game, "start", 2, 364, 264);
        const both = frame(game);
        expect(both).toMatchObject({ down: true, pressed: true, touches: 0 });
        expect(both.axis).toBeCloseTo(0.5);
        expect(stick.value).toEqual({ x: both.axis, y: 0 });
        // Off the button, and far past the rim of the stick
        touch(game, "move", 2, 200, 20);
        touch(game, "move", 1, 390, 250);
        expect(frame(game)).toMatchObject({ axis: 1, down: true, pressed: false });
        touch(game, "end", 1, 390, 250);
        touch(game, "end", 2, 200, 20);
        expect(frame(game)).toMatchObject({ axis: 0, down: false, released: true });
        expect([stick.isDown, button.isDown]).toEqual([false, false]);
    });

    it("sees a tap that is shorter than a frame", async () => {
        const { game } = await makeGame();
        touch(game, "start", 1, 364, 264);
        touch(game, "end", 1, 364, 264);
        expect(frame(game)).toMatchObject({ down: false, pressed: true, released: true });
        expect(frame(game)).toMatchObject({ pressed: false, released: false });
    });

    it("lets only the first finger steer, and stays held until the last one leaves", async () => {
        const { game, stick, button } = await makeGame();
        touch(game, "start", 1, 75, 250);
        touch(game, "start", 2, 10, 250);
        touch(game, "start", 3, 350, 260);
        touch(game, "start", 4, 370, 260);
        const { axis } = frame(game);
        expect(axis).toBeCloseTo(0.375);
        touch(game, "move", 2, 0, 250);
        touch(game, "end", 3, 350, 260);
        expect(frame(game)).toMatchObject({ axis, down: true });
        touch(game, "end", 4, 370, 260);
        touch(game, "end", 1, 75, 250);
        touch(game, "end", 2, 0, 250);
        frame(game);
        expect([stick.isDown, button.isDown]).toEqual([false, false]);
    });

    it("comes to the finger when it floats, and goes home after", async () => {
        const { game, canvas, stick } = await makeGame();
        canvas.remove(stick);
        const floating = new BrioUIVirtualStick({
            control: "move",
            radius: 40,
            deadzone: 0,
            floating: true,
            show: "always",
            width: 200,
            height: "fill",
            home: { x: 60, y: 240 },
        });
        canvas.add(floating);
        const [base, knob] = [0, 1].map(
            (i) => () => canvas.layer.getSortedObjects().slice(-2)[i].transform,
        );
        game.renderFrame();
        expect([base().position.x, base().position.y]).toEqual([21, 201]);
        touch(game, "start", 1, 150, 100);
        expect(frame(game).axis).toBe(0);
        expect([base().position.x, base().position.y]).toEqual([111, 61]);
        touch(game, "move", 1, 170, 100);
        expect(frame(game).axis).toBe(0.5);
        expect(knob().position.x).toBe(152);
        touch(game, "end", 1, 170, 100);
        frame(game);
        expect([base().position.x, base().position.y]).toEqual([21, 201]);
    });

    it("lets go of a control that is hidden, disabled or removed under the finger", async () => {
        const { game, canvas, button } = await makeGame();
        const hold = (): void => {
            touch(game, "start", 1, 364, 264);
            expect(frame(game).down).toBe(true);
        };
        const lift = (): void => {
            touch(game, "end", 1, 364, 264);
            frame(game);
        };
        hold();
        button.enabled = false;
        expect(frame(game).down).toBe(false);
        lift();
        button.enabled = true;
        frame(game);
        hold();
        button.visible = false;
        expect(frame(game).down).toBe(false);
        lift();
        button.visible = true;
        frame(game);
        hold();
        const before = canvas.layer.objectCount;
        canvas.remove(button);
        expect(frame(game).down).toBe(false);
        // Its box for each look, and its text
        expect(canvas.layer.objectCount).toBe(before - 3);
    });

    it("keeps the focus of menus on what the keyboard can use", async () => {
        const { game, canvas, button } = await makeGame();
        const play = new BrioUIButton("Play");
        canvas.add(play);
        canvas.focus(play);
        canvas.focus(button);
        expect(canvas.focused).toBe(play);
        touch(game, "start", 1, 364, 264);
        frame(game);
        canvas.navigate(1, 0);
        expect(canvas.focused).toBe(play);
    });

    it("replays from the recorded touches alone", async () => {
        const first = await makeGame();
        first.game.input.record();
        touch(first.game, "start", 1, 80, 250);
        touch(first.game, "start", 2, 364, 264);
        const seen = [frame(first.game), frame(first.game)];
        touch(first.game, "end", 2, 364, 264);
        seen.push(frame(first.game));
        const recording = first.game.input.stopRecording();
        expect(recording.events.map(({ event }) => event.device)).toEqual([
            "touch",
            "touch",
            "touch",
        ]);
        const second = await makeGame();
        second.game.input.replay(recording);
        expect(seen.map(() => frame(second.game))).toEqual(seen);
    });

    it("is shown on touch screens only, unless told otherwise", () => {
        vi.stubGlobal("navigator", { ...navigator, maxTouchPoints: 0 });
        expect(new BrioUIVirtualButton({ control: "a" }).visible).toBe(false);
        expect(new BrioUIVirtualButton({ control: "a", visible: true }).visible).toBe(true);
        vi.stubGlobal("navigator", { ...navigator, maxTouchPoints: 5 });
        expect(new BrioUIVirtualStick({ control: "a" }).visible).toBe(true);
        expect(new BrioUIVirtualStick({ control: "a", visible: false }).visible).toBe(false);
    });
});
