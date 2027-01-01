import { beforeEach, describe, expect, it, vi } from "vitest";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioTileMap } from "../../src/assets/BrioTileMap";
import { BrioCamera2D } from "../../src/cameras/BrioCamera2D";
import { BrioLight } from "../../src/objects/BrioLight";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioText } from "../../src/objects/BrioText";
import { BrioRigidBody } from "../../src/physics/BrioRigidBody";
import {
    applySceneDocument,
    BrioSceneDocumentError,
    checkSceneDocument,
    sceneDocumentSchema,
    sceneFromDocument,
    sceneToDocument,
    type BrioSceneDocument,
} from "../../src/documents/index";
import { createRecordingContext } from "../helpers/recordingContext";
import { stubCanvasContext } from "../helpers/canvas";
import { must } from "../helpers/fake";

/** A scene with something of every kind, and values that single precision cannot hold. */
function harbor(): BrioSceneDocument {
    return {
        $schema: "./scene.schema.json",
        format: "brio-scene",
        version: 1,
        name: "harbor",
        maxEntities: 64,
        assets: [
            { type: "mesh", name: "mesh_crate", shape: "box", width: 0.8, height: 0.8, depth: 0.8 },
            { type: "mesh", name: "mesh_ball", shape: "sphere", radius: 0.3, segments: 8 },
            {
                type: "material",
                name: "mat_wood",
                color: "#8b5a2b",
                roughness: 0.9,
                alphaCutoff: 0.3,
                alphaMode: "mask",
            },
        ],
        layers: [
            { name: "sky", order: -10, policy: "parallax", scrollFactor: { x: 0.2, y: 0.1 } },
            { name: "hud", order: 10, policy: "ui" },
        ],
        cameras: [
            {
                type: "2d",
                name: "cam_2d",
                size: { x: 320, y: 240 },
                zoom: 1.1,
                bounds: { minX: 50, minY: 0, maxX: 900, maxY: 400 },
                follow: { target: "boat", lerp: 0.1 },
            },
            {
                type: "3d",
                name: "cam_3d",
                position: { x: 3.3, y: 2.2, z: 9.1 },
                target: { x: 0, y: 0.5, z: 0 },
                fov: 0.9,
                fog: { mode: "linear", color: "#aabbcc", near: 5, far: 40 },
                cullingMask: 3,
                sector: "quay",
            },
        ],
        lights: [
            {
                name: "sun",
                type: "directional",
                intensity: 1.3,
                direction: { x: -0.3, y: -1, z: -0.1 },
                castShadow: true,
                shadow: { resolution: 1024 },
            },
        ],
        prefabs: {
            crate: {
                type: "3d",
                mesh: "mesh_crate",
                material: "mat_wood",
                scale: { x: 1.1, y: 1.1, z: 1.1 },
                collision: {
                    shape: "box",
                    colliderType: "solid",
                    pos: { x: -0.4, y: -0.4, z: -0.4 },
                    size: { x: 0.8, y: 0.8, z: 0.8 },
                },
                body: { mass: 2.5 },
            },
        },
        objects: [
            {
                type: "2d",
                name: "boat",
                position: { x: 100.1, y: 80.7 },
                size: { x: 32, y: 16 },
                rotation: 0.1,
                opacity: 0.7,
                depth: 3,
                tag: "ship",
                tint: "#ffcc00",
                collision: {
                    shape: "rectangle",
                    colliderType: "trigger",
                    pos: { x: 0, y: 0 },
                    size: { x: 32, y: 16 },
                    groups: 2,
                },
            },
            { type: "2d", name: "flag", parent: "boat", position: { x: 4, y: -9.3 }, layer: "sky" },
            {
                type: "text",
                name: "title",
                layer: "hud",
                position: { x: 8, y: 8 },
                text: { value: "Harbor", size: 12, color: "#ffffff" },
            },
            { type: "light2d", name: "lamp", light: { type: "point", range: 90.5, energy: 0.6 } },
            { prefab: "crate", name: "crate_1", position: { x: 0.1, y: 0.4, z: -0.3 } },
            { prefab: "crate", name: "crate_2", sector: "shed", body: null },
            {
                type: "3d",
                name: "post",
                mesh: "mesh_crate",
                rotation: { x: 0.1, y: 0.7, z: 0 },
                lights: [{ name: "post_light", type: "point", range: 6.6 }],
                lod: [
                    { mesh: "mesh_crate", screenSize: 0.1 },
                    { mesh: "mesh_ball", screenSize: 0 },
                ],
                children: [
                    {
                        type: "3d",
                        name: "knob",
                        mesh: "mesh_ball",
                        position: { x: 0, y: 0.6, z: 0 },
                    },
                ],
            },
        ],
        sectors: {
            quay: { volume: [{ center: { x: 0, y: 0, z: 0 }, radius: 7.7 }], sees: ["shed"] },
            shed: { volume: [{ min: { x: 9, y: 0, z: 0 }, max: { x: 12, y: 3, z: 4 } }] },
        },
        ui: [{ name: "menu", order: 2 }],
    };
}

describe("scene documents (C-06)", () => {
    let game: BrioGame;

    beforeEach(() => {
        vi.restoreAllMocks();
        stubCanvasContext(() => createRecordingContext().ctx);
        const container = document.createElement("div");
        game = new BrioGame({ width: 320, height: 240, container, dimension: "hybrid" });
    });

    async function open(source: unknown): Promise<BrioScene> {
        const scene = sceneFromDocument(source, { ui: game.ui });
        game.addScene(scene);
        await game.ready();
        expect(scene.isLoaded).toBe(true);
        return scene;
    }

    describe("making a scene", () => {
        it("makes what the document lists, with its values", async () => {
            const scene = await open(harbor());
            const boat = must(scene.objects2D.get("boat"));
            expect(boat.transform.position.x).toBeCloseTo(100.1, 4);
            expect(boat.collision).toMatchObject({ enabled: true, groups: 2 });
            expect(must(scene.objects2D.get("flag")).transform.parent).toBe(boat.transform);
            expect(must(scene.layers.get("sky")).objectCount).toBe(1);
            expect(must(scene.objects2D.get("title"))).toBeInstanceOf(BrioText);
            const crate = must(scene.objects3D.get("crate_1"));
            expect(crate.mesh).toBe("mesh_crate");
            expect(crate.body?.mass).toBe(2.5);
            expect(must(scene.objects3D.get("crate_2")).body).toBeUndefined();
            const post = must(scene.objects3D.get("post"));
            expect(post.children[0].name).toBe("knob");
            expect(post.lights[0].range).toBe(6.6);
            expect(must(scene.cameras2D.get("cam_2d")).target).toBe(boat);
            expect(must(scene.lights.get("sun")).shadow.resolution).toBe(1024);
            expect(scene.sectors.canSee("shed", "quay")).toBe(true);
            expect(game.loadedMeshes.has("mesh_ball")).toBe(true);
            expect(game.ui.roots.map((root) => root.name)).toEqual(["menu"]);
        });

        it("does not look at the value again after it was given", async () => {
            const source = harbor();
            const scene = sceneFromDocument(source);
            must(source.objects).length = 0;
            game.addScene(scene);
            await game.ready();
            expect(scene.objects2D.size).toBe(4);
        });
    });

    describe("checking", () => {
        const problemsOf = (change: Partial<Record<keyof BrioSceneDocument, unknown>>): string[] =>
            checkSceneDocument({ ...harbor(), ...change });

        it("finds nothing wrong in a good document", () => {
            expect(checkSceneDocument(harbor())).toEqual([]);
            expect(checkSceneDocument({ format: "brio-scene", version: 1, name: "a" })).toEqual([]);
        });

        it.each<[string, Partial<Record<keyof BrioSceneDocument, unknown>>, string]>([
            ["another format", { format: "gltf" }, 'format: expected "brio-scene", got "gltf".'],
            ["a later version", { version: 2 }, "version: expected 1, got 2."],
            [
                "a wrong type",
                { objects: [{ type: "2d", name: "a", position: { x: "1", y: 0 } }] },
                'objects[0].position.x: expected a number, got "1".',
            ],
            [
                "a misspelled property",
                { ui: [{ name: "a", oder: 1 }] },
                'ui[0]: "oder" is not known here (known: name, order).',
            ],
            [
                "an unknown kind",
                { objects: [{ type: "4d", name: "a" }] },
                'objects[0].type: expected one of "2d", "text", "light2d", "3d", got "4d".',
            ],
            [
                "no kind",
                { objects: [{ name: "a" }] },
                'objects[0]: "type" is missing (one of "2d", "text", "light2d", "3d").',
            ],
            [
                "a value out of range",
                { objects: [{ type: "2d", name: "a", opacity: 2 }] },
                "objects[0].opacity: must be 1 or less, got 2.",
            ],
            [
                "a name used twice",
                {
                    cameras: [],
                    objects: [
                        { type: "2d", name: "a" },
                        { type: "3d", name: "a" },
                    ],
                },
                'objects[1].name: "a" is already taken.',
            ],
            [
                "an unknown prefab",
                { cameras: [], objects: [{ prefab: "toString", name: "a" }] },
                'objects[0].prefab: there is no prefab "toString".',
            ],
            [
                "a wrong change to a prefab",
                { cameras: [], objects: [{ prefab: "crate", name: "a", mesh: 3 }] },
                "objects[0].mesh: expected a text, got 3.",
            ],
            [
                "an unknown layer",
                { cameras: [], objects: [{ type: "2d", name: "a", layer: "x" }] },
                'objects[0].layer: there is no layer "x".',
            ],
            [
                "parents in a circle",
                {
                    cameras: [],
                    objects: [
                        { type: "2d", name: "a", parent: "b" },
                        { type: "2d", name: "b", parent: "a" },
                    ],
                },
                'objects[0].parent: "a" ends up as its own parent.',
            ],
            [
                "a camera that follows nothing",
                { objects: [] },
                'cameras[0].follow.target: there is no 2D object "boat".',
            ],
            [
                "an unknown environment",
                { cameras: [{ type: "3d", name: "c", sky: "dusk" }] },
                'cameras[0].sky: no environment "dusk" in assets.',
            ],
            [
                "an unknown sector",
                { sectors: { a: { sees: ["b"] } } },
                'sectors.a.sees: there is no sector "b".',
            ],
            [
                "a volume that is neither box nor sphere",
                { sectors: { a: { volume: [{ radius: 3 }] } } },
                'sectors.a.volume[0]: needs "min" or "center".',
            ],
            [
                "a measure of another shape",
                { assets: [{ type: "mesh", name: "m", shape: "box", radius: 2 }] },
                'assets[0]: a box has no "radius".',
            ],
            [
                "too many objects",
                { maxEntities: 3 },
                "objects: 8 objects and parts, but maxEntities is 3.",
            ],
            [
                "a mesh of gigabytes",
                { assets: [{ type: "mesh", name: "m", shape: "sphere", segments: 9000 }] },
                "assets[0].segments: must be 512 or less, got 9000.",
            ],
        ])("finds %s", (_, change, problem) => {
            expect(problemsOf(change)).toContain(problem);
        });

        it("survives a document that is not one, or that is nested without end", () => {
            expect(checkSceneDocument(null)).toEqual([
                "the document: expected an object, got null.",
            ]);
            expect(checkSceneDocument([])).toHaveLength(1);
            let part: object = { type: "3d", name: "p" };
            for (let i = 0; i < 5000; i++) part = { type: "3d", name: "p", children: [part] };
            expect(problemsOf({ objects: [part] }).join()).toContain("levels deep");
            const many = Array.from({ length: 1000 }, () => ({}));
            expect(problemsOf({ objects: many }).length).toBeLessThanOrEqual(51);
        });

        it("makes nothing of a document that is not valid", () => {
            const source = { ...harbor(), objects: [{ type: "2d", name: "" }] };
            expect(() => sceneFromDocument(source)).toThrow(BrioSceneDocumentError);
            try {
                sceneFromDocument(source);
            } catch (error) {
                expect(error).toMatchObject({ problems: ["objects[0].name: must not be empty."] });
            }
        });

        it("publishes a schema whose references all lead somewhere", () => {
            const text = JSON.stringify(sceneDocumentSchema);
            const used = new Set(Array.from(text.matchAll(/"#\/\$defs\/(\w+)"/g), (m) => m[1]));
            expect(Object.keys(sceneDocumentSchema.$defs ?? {}).sort()).toEqual([...used].sort());
        });
    });

    describe("writing", () => {
        it("gives the same document back", async () => {
            const scene = await open(harbor());
            expect(sceneToDocument(scene)).toEqual({ document: harbor(), skipped: [] });
            game.step(0);
            // As text too, so that a file in version control keeps the order of its lines
            const { document: written } = sceneToDocument(scene);
            expect(JSON.stringify(written.objects)).toBe(JSON.stringify(harbor().objects));
        });

        it("gives the document back before the scene opens", () => {
            expect(sceneToDocument(sceneFromDocument(harbor())).document).toEqual(harbor());
        });

        it("writes only what the game changed", async () => {
            const scene = await open(harbor());
            must(scene.objects2D.get("boat")).transform.position.x = 7.3;
            must(scene.objects3D.get("crate_1")).tag = "loot";
            must(must(scene.objects3D.get("crate_2")).collision).colliderType = "trigger";
            must(scene.objects3D.get("post")).lights[0].intensity = 4;
            scene.removeObject(must(scene.objects2D.get("lamp")));
            const expected = harbor();
            const objects = must(expected.objects);
            Object.assign(objects[0], { position: { x: 7.3, y: 80.7 } });
            Object.assign(objects[4], { tag: "loot" });
            Object.assign(objects[5], {
                collision: {
                    shape: "box",
                    colliderType: "trigger",
                    pos: { x: -0.4, y: -0.4, z: -0.4 },
                    size: { x: 0.8, y: 0.8, z: 0.8 },
                },
            });
            Object.assign(objects[6], {
                lights: [{ name: "post_light", type: "point", range: 6.6, intensity: 4 }],
            });
            objects.splice(3, 1);
            expect(sceneToDocument(scene).document).toEqual(expected);
        });

        it("writes null for what an object lost from its prefab", async () => {
            const scene = await open(harbor());
            must(scene.objects3D.get("crate_1")).body = undefined;
            expect(must(sceneToDocument(scene).document.objects)[4]).toEqual({
                prefab: "crate",
                name: "crate_1",
                position: { x: 0.1, y: 0.4, z: -0.3 },
                body: null,
            });
        });

        it("writes a scene made by code, which makes the same scene again", async () => {
            class Enemy extends BrioObject2D {}
            const scene = new BrioScene("coded");
            const hero = new BrioObject2D("hero", "spr_hero", 2);
            hero.transform.position = { x: 10.1, y: 20 };
            hero.body = new BrioRigidBody({ mass: 3 });
            const hat = new BrioObject2D("hat");
            hat.transform.parent = hero.transform;
            const tower = new BrioObject3D("tower", "mesh_tower");
            tower.addChild(new BrioObject3D("roof", "mesh_roof"));
            tower.addLight(new BrioLight("beacon", "spot", { range: 30 }));
            scene.addObject2D(hero);
            scene.addObject2D(hat);
            scene.addObject2D(new BrioText("score", "0", { size: 20 }));
            scene.addObject2D(new Enemy("enemy"));
            scene.addObject3D(tower);
            scene.addLight(new BrioLight("sun", "directional", { intensity: 2 }));
            scene.addCamera2D(new BrioCamera2D("cam", { x: 5, y: 0 }, { x: 320, y: 240 }));
            scene.addTileMap(new BrioTileMap("ground", 8, 8, [[1]]));
            scene.sectors.define("hall", { sees: ["yard"] });

            const { document: written, skipped } = sceneToDocument(scene);
            expect(skipped).toEqual(["object enemy", "tileMap ground"]);
            expect(written).toEqual({
                format: "brio-scene",
                version: 1,
                name: "coded",
                cameras: [
                    { type: "2d", name: "cam", position: { x: 5, y: 0 }, size: { x: 320, y: 240 } },
                ],
                lights: [{ name: "sun", type: "directional", intensity: 2 }],
                objects: [
                    {
                        type: "2d",
                        name: "hero",
                        sprite: "spr_hero",
                        position: { x: 10.1, y: 20 },
                        depth: 2,
                        body: { mass: 3 },
                    },
                    { type: "2d", name: "hat", parent: "hero" },
                    { type: "text", name: "score", text: { value: "0", size: 20 } },
                    {
                        type: "3d",
                        name: "tower",
                        mesh: "mesh_tower",
                        lights: [{ name: "beacon", type: "spot", range: 30 }],
                        children: [{ type: "3d", name: "roof", mesh: "mesh_roof" }],
                    },
                ],
                sectors: { hall: { sees: ["yard"] }, yard: {} },
            });
            expect(sceneToDocument(await open(written)).document).toEqual(written);
        });
    });

    describe("changing a running scene", () => {
        it("changes what differs and leaves the rest as the game has it", async () => {
            const scene = await open(harbor());
            const boat = must(scene.objects2D.get("boat"));
            const crate = must(scene.objects3D.get("crate_1"));
            boat.transform.position.x = 300;
            must(crate.body).velocity.x = 4;

            const next = harbor();
            Object.assign(must(next.objects)[0], { opacity: 0.5, tag: undefined });
            Object.assign(must(next.prefabs).crate, { body: { mass: 9 } });
            Object.assign(must(next.lights)[0], { intensity: 2 });
            Object.assign(must(next.layers)[0], { visible: false });
            Object.assign(must(next.assets)[2], { color: "#ff0000" });
            must(next.objects).push({ type: "2d", name: "gull", parent: "boat" });
            delete must(next.sectors).shed.volume;
            const changes = applySceneDocument(scene, JSON.parse(JSON.stringify(next)));

            expect(changes.needsNewScene).toEqual([]);
            expect(changes.applied.sort()).toEqual([
                "assets.mat_wood",
                "layers.sky",
                "lights.sun",
                "objects.boat",
                "objects.crate_1",
                "objects.gull",
                "sectors",
            ]);
            expect(scene.objects2D.get("boat")).toBe(boat);
            expect(boat.transform.opacity).toBeCloseTo(0.5);
            expect(boat.tag).toBe("");
            expect(boat.transform.position.x).toBe(300);
            expect(scene.objects3D.get("crate_1")).toBe(crate);
            expect(crate.body?.mass).toBe(9);
            expect(crate.body?.velocity.x).toBe(4);
            expect(game.loadedMaterials.get("mat_wood")?.color).toBe("#ff0000");
            expect(must(scene.objects2D.get("gull")).transform.parent).toBe(boat.transform);
            expect(scene.sectors.sectorAt({ x: 10, y: 1, z: 1 })).toBeUndefined();
        });

        it("makes an object again when its kind changed, and what follows it goes along", async () => {
            const scene = await open(harbor());
            const before = must(scene.objects2D.get("boat"));
            const next = harbor();
            must(next.objects)[0] = { type: "text", name: "boat", text: { value: "~" } };
            expect(applySceneDocument(scene, next).applied).toEqual(["objects.boat"]);
            const after = must(scene.objects2D.get("boat"));
            expect(after).not.toBe(before);
            expect(must(scene.cameras2D.get("cam_2d")).target).toBe(after);
            expect(must(scene.objects2D.get("flag")).transform.parent).toBe(after.transform);
        });

        it("says what only a new scene can show", async () => {
            const scene = await open(harbor());
            const next = harbor();
            next.maxEntities = 128;
            next.cameras = [must(next.cameras)[0]];
            next.layers = [must(next.layers)[0], { name: "hud", order: 10, policy: "ui" }];
            must(next.assets)[1] = { type: "mesh", name: "mesh_ball", shape: "sphere", radius: 1 };
            must(next.assets).push({ type: "sprite", name: "spr_new", url: "./new.png" });
            expect(applySceneDocument(scene, next).needsNewScene).toEqual([
                "maxEntities",
                "assets.mesh_ball",
                "assets.spr_new",
                "cameras.cam_3d",
            ]);
        });

        it("leaves out what the game removed, and removes what the document no longer has", async () => {
            const scene = await open(harbor());
            scene.removeObject(must(scene.objects3D.get("crate_1")));
            const next = harbor();
            Object.assign(must(next.objects)[4], { tag: "x" });
            must(next.objects).splice(6, 1);
            expect(applySceneDocument(scene, next).applied).toEqual(["objects.post"]);
            expect([...scene.objects3D.keys()]).toEqual(["crate_2"]);
        });

        it("changes nothing when the new version is not valid", async () => {
            const scene = await open(harbor());
            const next = { ...harbor(), lights: [], cameras: [{ type: "2d", name: 3 }] };
            expect(() => applySceneDocument(scene, next)).toThrow(BrioSceneDocumentError);
            expect(scene.lights.size).toBe(1);
            expect(sceneToDocument(scene).document).toEqual(harbor());
            expect(() => applySceneDocument(new BrioScene("coded"), harbor())).toThrow(/"coded"/);
        });

        it("loads the new version when the scene did not open yet", async () => {
            const scene = sceneFromDocument(harbor());
            const next = harbor();
            next.objects = must(next.objects).slice(0, 2);
            expect(applySceneDocument(scene, next)).toEqual({ applied: [], needsNewScene: [] });
            game.addScene(scene);
            await game.ready();
            expect([...scene.objects2D.keys()]).toEqual(["boat", "flag"]);
        });
    });
});
