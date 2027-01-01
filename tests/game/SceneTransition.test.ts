import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioSceneLoad } from "../../src/game/BrioSceneLoad";
import {
    BrioSceneTransition,
    type BrioSceneTransitionOptions,
    type SceneCoverPainter,
    type SceneTransitionFrame,
} from "../../src/game/BrioSceneTransition";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

// Scene transitions (C-03): the canvas is covered, the scene changes behind it, and the canvas is uncovered

const TRIANGLE = "o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

/** Answers the requests when the test says so: with the triangle, or with "not found". */
let answer: ((found: boolean) => void) | undefined;

function plain(name: string): BrioScene {
    return new BrioScene(name).load(() => [new BrioObject2D(`obj_${name}`)]);
}

async function newGame(): Promise<BrioGame> {
    const container = document.createElement("div");
    const game = new BrioGame({ width: 100, height: 50, container });
    game.addScene(plain("menu"));
    game.addScene(plain("level"));
    game.addScene(plain("loading"));
    game.addScene(plain("far").preload(() => [new BrioModel("mod_far", "far.obj")]));
    game.setScene("menu");
    await game.ready();
    return game;
}

const open = (game: BrioGame): string[] => game.scenes.open.map((scene) => scene.name);

/** Runs frames of a tenth of a second, letting promises settle between them. */
async function frames(game: BrioGame, count: number): Promise<void> {
    for (let i = 0; i < count; i++) {
        game.step(0.1);
        await settle();
    }
}

beforeEach(() => {
    stubCanvasContext(() => createRecordingContext().ctx);
    vi.spyOn(BrioConsole.prototype, "out").mockImplementation(() => undefined);
    // Only `game.step()` runs frames: one of the browser in between would move a transition further
    vi.stubGlobal("requestAnimationFrame", () => 0);
    vi.stubGlobal(
        "fetch",
        () =>
            new Promise<Response>((resolve) => {
                answer = (found) =>
                    resolve(found ? new Response(TRIANGLE) : new Response(null, { status: 404 }));
            }),
    );
});

afterEach(() => {
    answer = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("game.scenes.transition", () => {
    it("changes the scene while the canvas is covered, by the time of the game", async () => {
        const game = await newGame();
        const change = game.scenes.transition("level", { duration: 0.2 });
        expect(game.scenes.currentTransition).toBe(change);
        await frames(game, 1);
        expect([change.phase, change.cover, open(game)]).toEqual(["covering", 0.5, ["menu"]]);
        await frames(game, 1);
        expect([change.cover, open(game)]).toEqual([1, ["level"]]);
        await frames(game, 1);
        expect(change.phase).toBe("revealing");
        await frames(game, 2);
        expect([change.phase, change.cover]).toEqual(["done", 0]);
        expect(game.scenes.currentTransition).toBeUndefined();
        await expect(change.done).resolves.toBe(true);
    });

    it("holds the actions of the player back until the scene shows, unless told not to", async () => {
        const game = await newGame();
        game.useKeyboard();
        game.input.bind("jump", "x");
        game.input.inject({ device: "keyboard", type: "down", key: "x" });
        const seen: boolean[] = [];
        let presses = 0;
        game.update(() => {
            seen.push(game.input.isDown("jump"));
            if (game.input.isPressed("jump")) presses++;
        });
        game.pause();
        game.scenes.transition("level", { duration: 0.1 });
        await frames(game, 5);
        // One step to cover, one to find the scene open, one to uncover
        expect(seen).toEqual([false, false, true, true, true]);
        // Held all along, so it is no new press
        expect(presses).toBe(0);

        seen.length = 0;
        game.scenes.transition("menu", { duration: 0.1, blockInput: false });
        await frames(game, 2);
        expect(new Set(seen)).toEqual(new Set([true]));
        game.input.blocked = true;
        await frames(game, 1);
        expect(seen.at(-1)).toBe(false);
    });

    it("shows the loading scene while the new one loads", async () => {
        const game = await newGame();
        const change = game.scenes.transition("far", { duration: 0.1, loading: "loading" });
        await frames(game, 3);
        expect([change.phase, change.cover]).toEqual(["loading", 0]);
        expect(open(game)).toEqual(["menu", "loading"]);
        expect(must(game.scenes.get("menu")).isPaused).toBe(true);
        await vi.waitFor(() => must(answer)(true));
        await change.load.ready;
        await frames(game, 2);
        expect([change.cover, open(game)]).toEqual([1, ["far"]]);
        await frames(game, 2);
        await expect(change.done).resolves.toBe(true);
        expect(open(game)).toEqual(["far"]);
    });

    it("skips the loading scene when nothing is left to load", async () => {
        const game = await newGame();
        const change = game.scenes.transition("level", { duration: 0.1, loading: "loading" });
        await frames(game, 1);
        await frames(game, 3);
        await expect(change.done).resolves.toBe(true);
        expect(open(game)).toEqual(["level"]);
    });

    it("shows the old scene again when the new one cannot be loaded", async () => {
        const game = await newGame();
        const change = game.scenes.transition("far", { duration: 0.1, loading: "loading" });
        const failure = expect(change.done).rejects.toThrow();
        await frames(game, 3);
        // A model without its file gets a placeholder, unless the scene asks to fail
        change.load.fail(new Error("no file"));
        await frames(game, 3);
        await failure;
        expect(open(game)).toEqual(["menu"]);
        expect(must(game.scenes.get("menu")).isPaused).toBe(false);
    });

    it("gives way to another change of scene, and goes on from what is covered", async () => {
        const game = await newGame();
        const first = game.scenes.transition("far", { duration: 0.2 });
        await frames(game, 1);
        expect(game.scenes.transition("far")).toBe(first);
        const second = game.scenes.transition("level", { duration: 0.2 });
        await expect(first.done).resolves.toBe(false);
        expect(second.cover).toBe(0.5);
        game.setScene("menu");
        await frames(game, 2);
        await expect(second.done).resolves.toBe(false);
        expect(open(game)).toEqual(["menu"]);
        expect(() => game.scenes.transition("level", { loading: "nowhere" })).toThrow("nowhere");
    });
});

describe("the cover", () => {
    /** What a transition draws at half of the cover, going in or away. */
    function drawn(
        options: BrioSceneTransitionOptions,
        revealing: boolean = false,
        drawCover: SceneCoverPainter["drawCover"] = () => false,
    ): string[] {
        const load = new BrioSceneLoad(fake<BrioScene>({}), "single", false, () => undefined);
        const host = { push: () => load, pop: () => undefined };
        const transition = new BrioSceneTransition(load, host, { duration: 1, ...options }, 0);
        if (revealing) {
            transition.advance(1);
            load.finish();
            transition.advance(0.01);
        }
        transition.advance(0.5);
        const calls: string[] = [];
        const say =
            (name: string) =>
            (...values: unknown[]): void => {
                calls.push(
                    `${name} ${values.map((v) => (typeof v === "number" ? Math.round(v) : v)).join(" ")}`,
                );
            };
        const ctx = fake<CanvasRenderingContext2D>({
            save: () => undefined,
            restore: () => undefined,
            beginPath: () => undefined,
            fillRect: say("fillRect"),
            rect: say("rect"),
            arc: say("arc"),
            fill: say("fill"),
        });
        transition.draw(ctx, 200, 100, { drawCover });
        return calls;
    }

    it("moves an edge that goes on in its direction", () => {
        expect(drawn({ type: "wipe" })).toEqual(["fillRect 0 0 100 100"]);
        expect(drawn({ type: "wipe" }, true)).toEqual(["fillRect 100 0 100 100"]);
        expect(drawn({ type: "wipe", direction: "left" })).toEqual(["fillRect 100 0 100 100"]);
        expect(drawn({ type: "wipe", direction: "up" }, true)).toEqual(["fillRect 0 0 200 50"]);
    });

    it("closes a circle around its center, wide enough for the corners", () => {
        expect(drawn({ type: "iris", center: { x: 0, y: 0 } })).toEqual([
            "rect 0 0 200 100",
            "arc 0 0 112 0 6",
            "fill evenodd",
        ]);
    });

    it("lets the game draw its own", () => {
        const frames: SceneTransitionFrame[] = [];
        drawn({ type: (_ctx, frame) => frames.push({ ...frame }) });
        expect(frames).toEqual([{ cover: 0.5, revealing: false, width: 200, height: 100 }]);
    });

    it("gives a shader the cover and the image, and fades when it cannot run", () => {
        const seen: unknown[] = [];
        const paint: SceneCoverPainter["drawCover"] = (width, height, { parameters }, image) => {
            seen.push({ width, height, image, ...parameters });
            return true;
        };
        const material = new BrioMaterial("mat_own", { parameters: { uOwn: 3 } });
        expect(drawn({ type: material, image: "spr_a" }, true, paint)).toEqual([]);
        expect(drawn({ type: "dissolve", color: "#123456", softness: 0 }, false, paint)).toEqual(
            [],
        );
        expect(seen).toEqual([
            { width: 200, height: 100, image: "spr_a", uOwn: 3, uCover: 0.5, uRevealing: 1 },
            {
                width: 200,
                height: 100,
                image: undefined,
                uCover: 0.5,
                uRevealing: 0,
                uColor: "#123456",
                uNoise: 1,
                uSoftness: 0.001,
            },
        ]);
        expect(drawn({ type: "dissolve" })).toEqual(["fillRect 0 0 200 100"]);
    });
});
