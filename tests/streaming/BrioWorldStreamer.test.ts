import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { sceneFromDocument } from "../../src/documents/index";
import {
    BrioWorldStreamer,
    gridCells,
    type BrioStreamCell,
    type BrioWorldStreamerOptions,
} from "../../src/streaming/index";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

describe("BrioWorldStreamer (C-07)", () => {
    let game: BrioGame;
    let world: BrioScene;
    const player = new BrioObject3D("player");

    beforeEach(async () => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        stubCanvasContext(() => createRecordingContext().ctx);
        const container = document.createElement("div");
        game = new BrioGame({ width: 320, height: 240, container, dimension: "3d" });
        world = new BrioScene("world");
        player.transform.position = { x: 5, y: 0, z: 5 };
        game.addScene(world);
        await game.ready();
    });

    /** Four cells of 10 units in a row, each with a mesh of its own and `count` objects. */
    const row = (count: number = 2): BrioStreamCell[] =>
        gridCells({ columns: 4, rows: 1, cellSize: 10 }, ({ column }) => ({
            preload: () => [BrioMesh.createBox(`mesh_${column}`)],
            *build() {
                for (let i = 0; i < count; i++) {
                    yield new BrioObject3D(`box_${column}_${i}`, `mesh_${column}`);
                }
            },
        }));

    function start(options: BrioWorldStreamerOptions): BrioWorldStreamer {
        const streamer = new BrioWorldStreamer(game, { sources: [player], ...options });
        game.systems.add(streamer);
        return streamer;
    }

    /** One frame, and the loads and unloads that it asked for. */
    async function frame(): Promise<void> {
        game.step(1 / 60);
        await new Promise((resolve) => setTimeout(resolve, 0));
    }

    async function settle(streamer: BrioWorldStreamer): Promise<void> {
        for (let i = 0; i < 100; i++) {
            await frame();
            if (streamer.isSettled) return;
        }
        throw new Error("the streamer did not settle");
    }

    it("opens the cells near the source, the nearest first, and frees the far ones", async () => {
        const opened: string[] = [];
        const closed: string[] = [];
        const streamer = start({
            cells: row(),
            loadDistance: 8,
            onOpen: (scene) => opened.push(scene.name),
            onClose: (scene) => closed.push(scene.name),
        });
        expect(streamer.isSettled).toBe(false);
        await settle(streamer);
        expect(opened).toEqual(["cell_0_0", "cell_1_0"]);
        expect(game.scenes.isOpen("cell_1_0")).toBe(true);
        expect(must(game.scenes.get("cell_1_0")).objects3D.size).toBe(2);
        expect(game.loadedMeshes.has("mesh_1")).toBe(true);
        expect(game.activeScene).toBe(world);

        player.transform.position.x = 35;
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_2_0", "cell_3_0"]);
        expect(opened.slice(2)).toEqual(["cell_3_0", "cell_2_0"]);
        expect(closed.sort()).toEqual(["cell_0_0", "cell_1_0"]);
        expect([...game.loadedMeshes.keys()].sort()).toEqual(["mesh_2", "mesh_3"]);
        expect(must(game.scenes.get("cell_0_0")).objects3D.size).toBe(0);
    });

    it("keeps a cell in the band between both distances", async () => {
        const streamer = start({ cells: row(), loadDistance: 4, unloadDistance: 7 });
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0"]);
        player.transform.position.x = 7;
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0", "cell_1_0"]);
        player.transform.position.x = 4;
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0", "cell_1_0"]);
        player.transform.position.x = 2;
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0"]);
    });

    it("adds and removes only so many objects per frame, and shows a cell when it is complete", async () => {
        const streamer = start({ cells: row(10), loadDistance: 1, itemsPerFrame: 4 });
        const scene = (): BrioScene => must(game.scenes.get("cell_0_0"));
        await frame();
        const sizes: number[] = [];
        for (let i = 0; i < 20 && streamer.stateOf("cell_0_0") !== "open"; i++) {
            await frame();
            sizes.push(scene().objects3D.size);
            expect(scene().visible).toBe(streamer.stateOf("cell_0_0") === "open");
        }
        expect(sizes).toEqual([4, 8, 10]);
        expect(scene().isPaused).toBe(false);

        player.transform.position.x = 1000;
        await frame();
        expect(streamer.stateOf("cell_0_0")).toBe("closing");
        expect(scene().objects3D.size).toBe(6);
        expect(scene().visible).toBe(false);
        await settle(streamer);
        expect(streamer.stateOf("cell_0_0")).toBe("out");
    });

    it("loads by links, so a room behind a wall stays out", async () => {
        const at = (x: number): Pick<BrioStreamCell, "min" | "max"> => ({
            min: { x, z: 0 },
            max: { x: x + 10, z: 10 },
        });
        const streamer = start({
            cells: [
                { name: "hall", ...at(0), links: ["stairs"] },
                { name: "closet", ...at(10) },
                { name: "stairs", ...at(20), links: ["roof"] },
                { name: "roof", ...at(30) },
            ],
            linkDepth: 1,
        });
        await settle(streamer);
        expect(streamer.open).toEqual(["hall", "stairs"]);
        player.transform.position.x = 25;
        await settle(streamer);
        expect(streamer.open).toEqual(["hall", "stairs", "roof"]);
        player.transform.position.x = 35;
        await settle(streamer);
        // The hall is two links away, one more than it loads at
        expect(streamer.open).toEqual(["hall", "stairs", "roof"]);
        player.transform.position.x = 15;
        await settle(streamer);
        expect(streamer.open).toEqual(["closet"]);
    });

    it("streams a 2D world on its plane around several sources", async () => {
        const streamer = start({
            cells: gridCells(
                { columns: 3, rows: 2, cellSize: { width: 100, length: 50 }, plane: "xy" },
                ({ column, row: line, x, y }) => ({
                    name: `part_${column}_${line}`,
                    build: () => {
                        const rock = new BrioObject2D(`rock_${column}_${line}`);
                        rock.transform.position = { x, y };
                        return [rock];
                    },
                }),
            ),
            sources: [{ position: { x: 10, y: 10 } }, { position: { x: 290, y: 90 } }],
            loadDistance: 5,
        });
        await settle(streamer);
        expect(streamer.open).toEqual(["part_0_0", "part_2_1"]);
        const rock = must(must(game.scenes.get("part_2_1")).objects2D.get("rock_2_1"));
        expect(rock.transform.position).toMatchObject({ x: 200, y: 50 });
    });

    it("opens a scene that was made elsewhere, such as from a document", async () => {
        const scene = sceneFromDocument({
            format: "brio-scene",
            version: 1,
            name: "island",
            objects: [{ type: "3d", name: "palm" }],
        });
        const cell = { name: "island", min: { x: 0 }, max: { x: 10 }, scene };
        const streamer = start({ cells: [cell], loadDistance: 1 });
        await settle(streamer);
        expect(scene.objects3D.has("palm")).toBe(true);
        player.transform.position.x = 50;
        await settle(streamer);
        expect(scene.isLoaded).toBe(false);
        player.transform.position.x = 5;
        await settle(streamer);
        expect(scene.objects3D.has("palm")).toBe(true);
    });

    it("gives up a cell that is left while it loads, and tries a failed one again", async () => {
        const answers: ((response: Response) => void)[] = [];
        vi.stubGlobal("fetch", () => new Promise<Response>((resolve) => answers.push(resolve)));
        vi.spyOn(console, "error").mockImplementation(() => {});
        const preload = (): BrioModel[] => [new BrioModel("mod_far", "far.obj")];
        const streamer = start({
            cells: [{ name: "far", min: { x: 0 }, max: { x: 10 }, preload }],
            loadDistance: 1,
        });
        await frame();
        expect(streamer.stateOf("far")).toBe("loading");
        player.transform.position.x = 50;
        await frame();
        expect(streamer.stateOf("far")).toBe("out");
        must(answers.pop())(new Response(null, { status: 404 }));
        await frame();

        player.transform.position.x = 5;
        await vi.waitFor(async () => {
            await frame();
            expect(answers).toHaveLength(1);
        });
        must(answers.pop())(new Response(null, { status: 404 }));
        await vi.waitFor(async () => {
            await frame();
            expect(streamer.stateOf("far")).toBe("failed");
        });
        expect(streamer.isSettled).toBe(true);
        await frame();
        expect(answers).toHaveLength(0);
        player.transform.position.x = 50;
        await frame();
        player.transform.position.x = 5;
        await frame();
        expect(streamer.stateOf("far")).toBe("loading");
    });

    it("waits under a pause menu, and lets the world go with its scene", async () => {
        const streamer = start({ cells: row(10), loadDistance: 1, itemsPerFrame: 4 });
        await frame();
        await frame();
        expect(streamer.stateOf("cell_0_0")).toBe("building");
        const menu = new BrioScene("menu");
        game.addScene(menu);
        game.scenes.push("menu");
        for (let i = 0; i < 5; i++) await frame();
        expect(must(game.scenes.get("cell_0_0")).objects3D.size).toBe(4);
        game.scenes.pop();
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0"]);
        expect(must(game.scenes.get("cell_0_0")).isPaused).toBe(false);

        game.setScene("menu");
        await settle(streamer);
        expect(game.scenes.open.map((scene) => scene.name)).toEqual(["menu"]);
        expect(game.loadedMeshes.size).toBe(0);
        game.setScene("world");
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0"]);
    });

    it("restarts with the content of its cells, and follows a checkpoint back", async () => {
        const streamer = start({ cells: row(3), loadDistance: 1, itemsPerFrame: 2 });
        await settle(streamer);
        const cell = must(game.scenes.get("cell_0_0"));
        cell.removeObject(must(cell.objects3D.get("box_0_1")));
        game.createCheckpoint();
        cell.restart();
        expect(cell.objects3D.size).toBe(3);

        player.transform.position.x = 35;
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_3_0"]);
        player.transform.position.x = 5;
        game.restoreCheckpoint();
        await settle(streamer);
        expect(streamer.open).toEqual(["cell_0_0"]);
        expect([...cell.objects3D.keys()]).toEqual(["box_0_0", "box_0_2"]);
    });

    it("leaves a cell that is not complete out of a checkpoint", async () => {
        const streamer = start({ cells: row(9), loadDistance: 1, itemsPerFrame: 4 });
        await frame();
        await frame();
        game.createCheckpoint();
        await settle(streamer);
        game.restoreCheckpoint();
        expect(game.scenes.isOpen("cell_0_0")).toBe(false);
        await settle(streamer);
        expect(must(game.scenes.get("cell_0_0")).objects3D.size).toBe(9);
    });

    it("takes its scenes out of the game", async () => {
        const streamer = start({ cells: row(), loadDistance: 8 });
        await settle(streamer);
        streamer.dispose();
        game.systems.remove(streamer);
        expect([...game.scenes.keys()]).toEqual(["world"]);
        expect(game.loadedMeshes.size).toBe(0);
        await frame();
        expect(streamer.open).toEqual([]);
    });

    it("refuses cells and distances that make no sense", () => {
        const make = (options: Partial<BrioWorldStreamerOptions>) => () =>
            new BrioWorldStreamer(game, { cells: [], ...options });
        expect(make({})).toThrow(/loadDistance/);
        expect(make({ loadDistance: 5, unloadDistance: 4 })).toThrow(/unloadDistance/);
        expect(make({ loadDistance: 5, cells: [{ name: "a" }, { name: "a" }] })).toThrow(/"a"/);
        expect(make({ linkDepth: 1, cells: [{ name: "a", links: ["b"] }] })).toThrow(/"b"/);
        expect(() => gridCells({ columns: 0, rows: 1, cellSize: 1 }, () => ({}))).toThrow(/grid/);
    });
});
