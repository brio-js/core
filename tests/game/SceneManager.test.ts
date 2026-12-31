import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioCollision } from "../../src/math/BrioCollision";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioRigidBody } from "../../src/physics/BrioRigidBody";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type { RenderBackend } from "../../src/rendering/contracts/RenderBackend";
import type { RenderSubmission } from "../../src/rendering/gpu/RenderSubmission";
import { BrioStorage } from "../../src/storage/BrioStorage";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

// Scene manager (C-02): additive loads, activation, unload, overlays and the frame boundary

const TRIANGLE = "o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

let lights: unknown[] = [];
let passes: number[] = [];

function newGame(dimension: "2d" | "3d" | "hybrid" = "2d"): BrioGame {
    const container = document.createElement("div");
    return new BrioGame({ width: 100, height: 100, container, dimension });
}

/** Answers each URL when the test says so. */
function serveOnDemand(): { send(url: string, body?: string): Promise<void>; urls: string[] } {
    const waiting = new Map<string, (response: Response) => void>();
    const urls: string[] = [];
    vi.stubGlobal("fetch", (url: string) => {
        urls.push(url);
        return new Promise<Response>((resolve) => waiting.set(url, resolve));
    });
    return {
        urls,
        send: async (url, body) => {
            await vi.waitFor(() => expect(waiting.has(url)).toBe(true));
            const answer = must(waiting.get(url));
            waiting.delete(url);
            answer(body === undefined ? new Response(null, { status: 404 }) : new Response(body));
            await new Promise((resolve) => setTimeout(resolve, 0));
        },
    };
}

/** A scene whose content needs `<name>.obj`. */
function streamed(name: string, loads: string[] = []): BrioScene {
    return new BrioScene(name)
        .preload(() => [new BrioModel(`mod_${name}`, `${name}.obj`)])
        .load(() => {
            loads.push(name);
            return [new BrioObject2D(`obj_${name}`)];
        });
}

function addTrigger(object: BrioObject2D): void {
    BrioCollision.addRectangle({
        object,
        colliderType: "trigger",
        pos: { x: 0, y: 0 },
        size: { x: 10, y: 10 },
    });
}

const names = (game: BrioGame): string[] => game.scenes.open.map((scene) => scene.name);

beforeEach(() => {
    lights = [];
    passes = [];
    stubCanvasContext(() => createRecordingContext().ctx);
    vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(
        fake<RenderBackend>({
            backendType: "canvas2d",
            capabilities: fake({ textures: true }),
            stats: fake({ drawCalls: 0, triangles: 0 }),
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            beginPass: vi.fn(),
            endPass: vi.fn(),
            submit: (submission: Readonly<RenderSubmission>) => passes.push(submission.count),
            setLights: (environment: unknown) => lights.push(environment),
            present: vi.fn(),
            endFrame: vi.fn(),
            dispose: vi.fn(),
            release: vi.fn(),
        }),
    );
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("game.scenes", () => {
    it("reads like the Map it was", () => {
        const game = newGame();
        const a = new BrioScene("a");
        const b = new BrioScene("b");
        game.addScene(a).addScene(b);
        expect(game.scenes.size).toBe(2);
        expect(game.scenes.get("a")).toBe(a);
        expect(game.scenes.has("c")).toBe(false);
        expect([...game.scenes]).toEqual([
            ["a", a],
            ["b", b],
        ]);
        expect([...game.scenes.keys()]).toEqual(["a", "b"]);
        expect([...game.scenes.values()]).toEqual([a, b]);
        const seen: string[] = [];
        game.scenes.forEach((scene, name) => seen.push(`${name}:${scene.name}`));
        expect(seen).toEqual(["a:a", "b:b"]);
        expect(() => game.scenes.load("c")).toThrow(/not registered/);
        expect(() => game.scenes.setActive("b")).toThrow(/not open/);
    });

    it("streams a scene in while the first one runs, with a progress that never goes back", async () => {
        const server = serveOnDemand();
        const game = newGame();
        let updates = 0;
        const first = new BrioScene("first").onUpdate(() => updates++);
        const cave = new BrioScene("cave")
            .preload(() => [new BrioModel("mod_a", "a.obj"), new BrioModel("mod_b", "b.obj")])
            .load(() => [new BrioObject2D("obj_bat")]);
        game.addScene(first).addScene(cave);

        const progress: number[] = [];
        const load = game.scenes
            .load("cave", { mode: "additive", activate: false })
            .onProgress((value) => progress.push(value));
        await server.send("a.obj", TRIANGLE);
        game.step(1 / 60);
        expect(updates).toBe(1);
        expect(load.status).toBe("loading");
        expect(load.progress).toBe(0.5);
        await server.send("b.obj", TRIANGLE);

        expect(await load.ready).toBe(true);
        expect(load.status).toBe("ready");
        expect(cave.isLoaded).toBe(true);
        expect(names(game)).toEqual(["first"]);
        expect(progress.at(-1)).toBe(1);
        expect(progress).toEqual([...progress].sort((a, b) => a - b));

        load.allowActivation();
        expect(await load.done).toBe(true);
        expect(load.status).toBe("open");
        expect(names(game)).toEqual(["first", "cave"]);
        expect(game.activeScene).toBe(first);
        expect(first.isPaused).toBe(false);
        game.step(1 / 60);
        expect(updates).toBe(2);
        expect(game.scenes.loading).toEqual([]);
    });

    it("gives one load for a scene asked for twice, and loads its content once", async () => {
        const server = serveOnDemand();
        const game = newGame();
        const loads: string[] = [];
        game.addScene(new BrioScene("first")).addScene(streamed("cave", loads));
        const one = game.scenes.load("cave", { mode: "additive", activate: false });
        const two = game.scenes.load("cave", { mode: "additive" });
        expect(two).toBe(one);
        expect(one.isActivationAllowed).toBe(true);
        // A switch to the same scene takes its place and shares the download
        game.setScene("cave");
        await server.send("cave.obj", TRIANGLE);
        await game.ready();
        expect(await one.done).toBe(false);
        expect(loads).toEqual(["cave"]);
        expect(server.urls).toEqual(["cave.obj"]);
        expect(names(game)).toEqual(["cave"]);
    });

    it("cancels a load and frees what arrived for it", async () => {
        const server = serveOnDemand();
        const game = newGame();
        const loads: string[] = [];
        const cave = streamed("cave", loads);
        game.addScene(new BrioScene("first")).addScene(cave);
        const load = game.scenes.load("cave", { mode: "additive" });
        await vi.waitFor(() => expect(server.urls).toEqual(["cave.obj"]));
        expect(load.cancel()).toBe(true);
        expect(load.cancel()).toBe(false);
        expect(await load.ready).toBe(false);
        expect(await load.done).toBe(false);
        await server.send("cave.obj", TRIANGLE);
        expect(loads).toEqual([]);
        expect(cave.isLoaded).toBe(false);
        expect(game.loadedModels.size).toBe(0);
        expect(names(game)).toEqual(["first"]);

        // Cancelled while it was held: the content is destroyed again
        const held = game.scenes.load("cave", { mode: "additive", activate: false });
        await server.send("cave.obj", TRIANGLE);
        await held.ready;
        expect(game.loadedModels.size).toBe(1);
        held.cancel();
        await vi.waitFor(() => expect(game.loadedModels.size).toBe(0));
        expect(cave.isLoaded).toBe(false);
    });

    it("unloads during a load, and loads again afterwards", async () => {
        const server = serveOnDemand();
        const game = newGame();
        const cave = streamed("cave");
        game.addScene(new BrioScene("first")).addScene(cave);
        const load = game.scenes.load("cave", { mode: "additive" });
        await vi.waitFor(() => expect(server.urls).toHaveLength(1));
        const unloaded = game.scenes.unload("cave");
        const again = game.scenes.load("cave", { mode: "additive" });
        expect(again).not.toBe(load);
        await server.send("cave.obj", TRIANGLE);
        await unloaded;
        expect(await load.done).toBe(false);
        await server.send("cave.obj", TRIANGLE);
        expect(await again.done).toBe(true);
        expect(server.urls).toHaveLength(2);
        expect(game.loadedModels.size).toBe(1);

        await game.scenes.unload("cave");
        expect(game.loadedModels.size).toBe(0);
        expect(names(game)).toEqual(["first"]);
        expect(game.scenes.has("cave")).toBe(true);
    });

    it("makes later loads wait for a held one, except menus, and lets setScene() take their place", async () => {
        const server = serveOnDemand();
        const game = newGame();
        game.addScene(new BrioScene("first"))
            .addScene(streamed("a"))
            .addScene(streamed("b"))
            .addScene(new BrioScene("menu"));
        const a = game.scenes.load("a", { mode: "additive", activate: false });
        const b = game.scenes.load("b", { mode: "additive" });
        await server.send("a.obj", TRIANGLE);
        await a.ready;
        expect(b.status).toBe("queued");
        expect(server.urls).toEqual(["a.obj"]);
        expect(game.scenes.push("menu").status).toBe("open");
        game.scenes.pop();

        game.setScene("first");
        expect([a.status, b.status]).toEqual(["cancelled", "cancelled"]);
        await server.send("b.obj", TRIANGLE);
        expect(names(game)).toEqual(["first"]);
    });

    it("reports a scene that cannot load without stopping the game", async () => {
        const server = serveOnDemand();
        const report = vi.spyOn(BrioConsole.prototype, "out").mockImplementation(() => {});
        const game = newGame();
        game.addScene(new BrioScene("first")).addScene(streamed("cave"));
        const load = game.scenes.load("cave", { mode: "additive" });
        await server.send("cave.obj");
        await expect(load.done).rejects.toThrow(/cave.obj/);
        await expect(load.ready).rejects.toThrow(/cave.obj/);
        expect(load.status).toBe("failed");
        expect(must(load.error).message).toMatch(/cave.obj/);
        expect(report.mock.calls.some(([, text]) => /could not be loaded/.test(text))).toBe(true);
        await game.ready();
        const again = game.scenes.load("cave", { mode: "additive" });
        await server.send("cave.obj", TRIANGLE);
        expect(await again.done).toBe(true);
    });

    it("applies the changes of a frame when it ends", () => {
        const game = newGame();
        const a = new BrioScene("a");
        const b = new BrioScene("b");
        const seen: string[] = [];
        a.onUpdate(() => {
            game.setScene("b");
            seen.push(`a sees ${game.activeScene?.name}`);
        });
        b.onUpdate(() => seen.push("b"));
        game.addScene(a).addScene(b);
        game.step(1 / 60);
        expect(seen).toEqual(["a sees a"]);
        expect(game.activeScene).toBe(b);
        expect(a.isPaused).toBe(true);
        game.step(1 / 60);
        expect(seen).toEqual(["a sees a", "b"]);
    });

    it("runs and draws the open scenes by order, and closes the active one into the last", async () => {
        const game = newGame();
        const seen: string[] = [];
        for (const name of ["a", "b", "c"]) {
            game.addScene(new BrioScene(name).onUpdate(() => seen.push(name)));
        }
        await game.scenes.load("b", { mode: "additive" }).done;
        await game.scenes.load("c", { mode: "additive" }).done;
        must(game.scenes.get("c")).order = -1;
        game.step(1 / 60);
        expect(seen).toEqual(["c", "a", "b"]);
        game.scenes.setActive("c");
        expect(game.activeScene?.name).toBe("c");
        expect(() => game.removeScene("c")).toThrow(/active/);
        await game.scenes.unload("c");
        expect(game.activeScene?.name).toBe("b");
        expect(game.removeScene("a")).toBe(true);
        expect(names(game)).toEqual(["b"]);
        await game.scenes.unload("b");
        expect(game.activeScene).toBeUndefined();
        game.step(1 / 60);
    });
});

describe("game.scenes.push()", () => {
    it("stops the scenes below until pop(), with their physics and contacts", async () => {
        const game = newGame();
        const level = new BrioScene("level");
        const ball = level.addObject2D(new BrioObject2D("obj_ball"));
        ball.body = new BrioRigidBody({ mass: 1 });
        ball.transform.size = { x: 10, y: 10 };
        const coin = level.addObject2D(new BrioObject2D("obj_coin"));
        coin.transform.size = { x: 10, y: 10 };
        // Registered on the game, which never stops
        const hero = new BrioObject2D("obj_hero");
        hero.transform.size = { x: 10, y: 10 };
        game.addObject(hero);
        for (const object of [ball, coin, hero]) addTrigger(object);
        const events: string[] = [];
        coin.onCollisionEnter((other) => events.push(`coin enter ${other.name}`));
        hero.onCollisionEnter((other) => events.push(`hero enter ${other.name}`));
        hero.onCollisionExit((other) => events.push(`hero exit ${other.name}`));
        game.addScene(level).addScene(new BrioScene("menu"));
        ball.transform.position = { x: 60, y: 0 };
        must(ball.body).velocity.x = 30;

        game.step(1 / 60);
        const before = events.slice();
        expect(before).toContain("coin enter obj_hero");
        expect(before).toContain("hero enter obj_coin");
        const x = ball.transform.position.x;
        expect(x).toBeGreaterThan(60);

        game.scenes.push("menu");
        expect(names(game)).toEqual(["level", "menu"]);
        expect(game.activeScene?.name).toBe("menu");
        expect(level.isPaused).toBe(true);
        for (let i = 0; i < 5; i++) game.step(1 / 60);
        expect(ball.transform.position.x).toBe(x);
        expect(events).toEqual(before);

        game.scenes.pop();
        expect(game.activeScene).toBe(level);
        expect(level.isPaused).toBe(false);
        game.step(1 / 60);
        expect(ball.transform.position.x).toBeGreaterThan(x);
        expect(events).toEqual(before);
    });

    it("stacks, keeps scenes the game paused itself, and pauses what arrives below", async () => {
        const game = newGame();
        for (const name of ["level", "frozen", "menu", "options", "late", "toast"]) {
            game.addScene(new BrioScene(name));
        }
        const paused = (name: string): boolean => must(game.scenes.get(name)).isPaused;
        await game.scenes.load("frozen", { mode: "additive" }).done;
        must(game.scenes.get("frozen")).pause();
        game.scenes.push("menu");
        game.scenes.push("options");
        await game.scenes.load("late", { mode: "additive" }).done;
        expect(names(game)).toEqual(["level", "frozen", "late", "menu", "options"]);
        expect([paused("menu"), paused("late")]).toEqual([true, true]);

        // The menu below goes away: what it stopped waits for the one above
        await game.scenes.unload("menu");
        expect([paused("level"), paused("late")]).toEqual([true, true]);
        game.scenes.pop();
        expect([paused("level"), paused("late"), paused("frozen")]).toEqual([false, false, true]);
        expect(game.activeScene?.name).toBe("level");
        game.scenes.pop();
        expect(names(game)).toEqual(["level", "frozen", "late"]);

        game.scenes.push("toast", { pause: false });
        expect(paused("level")).toBe(false);
        // A switch closes them all
        game.setScene("options");
        expect(names(game)).toEqual(["options"]);
        expect(paused("level")).toBe(true);
    });

    it("opens a menu that has to load, unless pop() comes first", async () => {
        const server = serveOnDemand();
        const game = newGame();
        game.addScene(new BrioScene("level")).addScene(streamed("menu"));
        const load = game.scenes.push("menu");
        expect(names(game)).toEqual(["level"]);
        game.scenes.pop();
        expect(await load.done).toBe(false);
        await server.send("menu.obj", TRIANGLE);
        expect(names(game)).toEqual(["level"]);
        expect(await game.scenes.push("menu").done).toBe(true);
        expect(names(game)).toEqual(["level", "menu"]);
    });
});

describe("open scenes elsewhere", () => {
    it("checkpoints cover every open scene and leave the menu out", async () => {
        const game = newGame();
        const make = (name: string): BrioScene =>
            new BrioScene(name).load(() => [new BrioObject2D(`obj_${name}`)]);
        for (const name of ["a", "b", "c", "menu"]) game.addScene(make(name));
        await game.ready();
        await game.scenes.load("b", { mode: "additive" }).done;
        const xOf = (name: string): { x: number; y: number } =>
            must(must(game.scenes.get(name)).objects2D.get(`obj_${name}`)).transform.position;
        xOf("a").x = 1;
        xOf("b").x = 2;
        await game.scenes.push("menu").done;
        game.createCheckpoint();
        xOf("a").x = 10;
        xOf("b").x = 20;
        game.setScene("c");
        await game.ready();
        game.restoreCheckpoint();
        expect(names(game)).toEqual(["a", "b"]);
        expect(game.activeScene?.name).toBe("a");
        expect([xOf("a").x, xOf("b").x]).toEqual([1, 2]);
        expect(must(game.scenes.get("a")).isPaused).toBe(false);

        await game.scenes.push("menu").done;
        game.restart();
        expect(names(game)).toEqual(["a", "b"]);
        expect([xOf("a").x, xOf("b").x]).toEqual([0, 0]);
    });

    it("saves bring back every open scene after a reload", async () => {
        const storage = BrioStorage.namespace("scene_manager_test");
        const build = async (): Promise<BrioGame> => {
            const game = newGame();
            game.saves.configure({ storage });
            for (const name of ["title", "a", "b", "menu"]) {
                game.addScene(new BrioScene(name).load(() => [new BrioObject2D(`obj_${name}`)]));
            }
            await game.ready();
            return game;
        };
        const first = await build();
        first.setScene("a");
        await first.ready();
        await first.scenes.load("b", { mode: "additive" }).done;
        const objectOf = (game: BrioGame, name: string): BrioObject2D =>
            must(must(game.scenes.get(name)).objects2D.get(`obj_${name}`));
        objectOf(first, "a").transform.position.x = 11;
        objectOf(first, "b").transform.position.x = 22;
        must(first.scenes.get("b")).pause();
        await first.scenes.push("menu").done;
        await first.saves.save("slot1");
        first.end();

        const second = await build();
        await second.saves.load("slot1");
        expect(names(second)).toEqual(["a", "b"]);
        expect(second.activeScene?.name).toBe("a");
        expect(objectOf(second, "a").transform.position.x).toBe(11);
        expect(objectOf(second, "b").transform.position.x).toBe(22);
        expect(must(second.scenes.get("a")).isPaused).toBe(false);
        expect(must(second.scenes.get("b")).isPaused).toBe(true);
    });

    it("queries and requests reach every open scene, the active one first", async () => {
        const game = newGame();
        const a = new BrioScene("a");
        const b = new BrioScene("b");
        const wall = b.addObject2D(new BrioObject2D("obj_wall"));
        wall.transform.position = { x: 50, y: 0 };
        wall.transform.size = { x: 10, y: 10 };
        addTrigger(wall);
        game.addScene(a).addScene(b);
        const handled: string[] = [];
        game.ui.onRequest("go", () => handled.push("a"), { scene: a });
        game.ui.onRequest("go", () => handled.push("b"), { scene: b });
        game.ui.onRequest("only", () => handled.push("only b"), { scene: b });
        const cast = (): string | undefined =>
            game.physics.raycast2D({ x: 5, y: 5 }, { x: 1, y: 0 }, 200)?.object.name;
        expect(cast()).toBeUndefined();
        await game.scenes.load("b", { mode: "additive" }).done;
        expect(cast()).toBe("obj_wall");
        game.ui.send("go");
        game.ui.send("only");
        game.step(1 / 60);
        expect(handled).toEqual(["a", "only b"]);
        game.scenes.setActive("b");
        game.ui.send("go");
        game.step(1 / 60);
        expect(handled.at(-1)).toBe("b");
    });

    it("draws a scene through the active one's cameras and lights when it asks for it", async () => {
        const game = newGame("3d");
        await game.ready();
        await game.loadAssets([BrioMesh.createBox("mesh_box")]);
        const place = (scene: BrioScene): BrioScene => {
            const box = scene.addObject3D(new BrioObject3D(`obj_${scene.name}`, "mesh_box"));
            box.transform.position = { x: 0, y: 0, z: -5 };
            return scene.addLight(new BrioLight(`lgt_${scene.name}`, "directional"));
        };
        const a = place(new BrioScene("a")).addCamera3D(new BrioCamera3D("cam_a"));
        const b = place(new BrioScene("b"));
        game.addScene(a).addScene(b);
        await game.scenes.load("b", { mode: "additive" }).done;
        game.renderFrame();
        expect(passes).toEqual([1]);

        passes.length = 0;
        b.view = "active";
        game.renderFrame();
        // One pass, so the objects of the two scenes hide each other
        expect(passes).toEqual([2]);
        expect(lights).toHaveLength(2);

        passes.length = 0;
        b.visible = false;
        game.renderFrame();
        expect(passes).toEqual([1]);
    });
});
