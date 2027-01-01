import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioAudio } from "../../src/assets/BrioAudio";
import { BrioFont } from "../../src/assets/BrioFont";
import { BrioMaterial } from "../../src/assets/BrioMaterial";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioModel } from "../../src/assets/BrioModel";
import { BrioShader } from "../../src/assets/BrioShader";
import { BrioSprite } from "../../src/assets/BrioSprite";
import { BrioSpriteSheet } from "../../src/assets/BrioSpriteSheet";
import { BrioTexture, TextureRegistry } from "../../src/assets/BrioTexture";
import { BrioScene } from "../../src/core/BrioScene";
import { BrioConsole } from "../../src/debugging/BrioConsole";
import { BrioGame } from "../../src/game/BrioGame";
import type { BrioLoadingItem } from "../../src/game/BrioLoadingTracker";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import type { RenderBackend } from "../../src/rendering/contracts/RenderBackend";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { createRecordingContext } from "../helpers/recordingContext";

// Asset manager v2 (C-01): progress, retries, placeholders, URLs, sharing and reference counts

const TRIANGLE = "o tri\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n";

let released: unknown[] = [];

function newGame(): BrioGame {
    const container = document.createElement("div");
    return new BrioGame({ width: 10, height: 10, container, dimension: "3d" });
}

/** Answers `fetch()` from `files`; a number is a status, an array one answer per request. */
function serve(files: Record<string, string | number | (string | number)[]>) {
    const answer = vi.fn((url: string) => {
        const file = files[url];
        const next = Array.isArray(file) ? file.shift() : file;
        if (next === undefined) return Promise.reject(new TypeError(`no such host: ${url}`));
        return Promise.resolve(
            typeof next === "number"
                ? new Response(null, { status: next })
                : new Response(next, { headers: { "content-length": String(next.length) } }),
        );
    });
    vi.stubGlobal("fetch", answer);
    return answer;
}

/** Makes images load (or fail, when `fails` says so) as soon as they get a URL. */
function stubImages(fails: (src: string) => boolean = () => false): string[] {
    const requested: string[] = [];
    class FakeImage extends EventTarget {
        public complete = false;
        public naturalWidth = 0;
        public width = 0;
        public height = 0;
        #src = "";
        public get src(): string {
            return this.#src;
        }
        public set src(value: string) {
            this.#src = value;
            this.complete = false;
            this.naturalWidth = 0;
            requested.push(value);
            queueMicrotask(() => {
                if (this.#src !== value) return;
                this.complete = true;
                if (!fails(value)) {
                    this.naturalWidth =
                        this.width =
                        this.height =
                            value.startsWith("data:") ? 32 : 8;
                }
                this.dispatchEvent(new Event(fails(value) ? "error" : "load"));
            });
        }
    }
    vi.stubGlobal("Image", FakeImage);
    return requested;
}

beforeEach(() => {
    released = [];
    stubCanvasContext(() => createRecordingContext().ctx);
    vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(
        fake<RenderBackend>({
            backendType: "canvas2d",
            init: vi.fn(async () => true),
            beginFrame: vi.fn(),
            renderMesh3D: vi.fn(),
            endFrame: vi.fn(),
            dispose: vi.fn(),
            release: (resource: unknown) => released.push(resource),
        }),
    );
});

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    TextureRegistry.clear();
});

describe("game.loading", () => {
    it("follows every asset with its bytes and the total ratio", async () => {
        serve({ "a.obj": TRIANGLE, "b.obj": TRIANGLE });
        const game = newGame();
        const events: string[] = [];
        const ratios: number[] = [];
        game.loading.on("start", (item) => events.push(`start ${item.name}`));
        game.loading.on("progress", (item, loading) => {
            expect(item.bytesLoaded).toBe(TRIANGLE.length);
            ratios.push(loading.ratio);
        });
        game.loading.on("end", (item) => events.push(`end ${item.name} ${item.status}`));
        game.preload(() => [
            BrioMesh.createBox("mesh_box"),
            new BrioModel("mod_a", "a.obj"),
            new BrioModel("mod_b", "b.obj"),
        ]);
        await game.ready();
        expect(events.slice(0, 4)).toEqual([
            "start mesh_box",
            "start mod_a",
            "start mod_b",
            "end mesh_box loaded",
        ]);
        expect(events).toHaveLength(6);
        expect(ratios.length).toBeGreaterThanOrEqual(2);
        for (const ratio of ratios) expect(ratio).toBeLessThanOrEqual(1);
        expect(game.loading.isLoading).toBe(false);
        expect(game.loading.ratio).toBe(1);
        expect(game.loading.finished).toBe(3);
        expect(game.loading.bytesLoaded).toBe(TRIANGLE.length * 2);
        expect(game.loading.bytesTotal).toBe(TRIANGLE.length * 2);
        expect(game.loading.items.map((item) => [item.kind, item.attempts])).toEqual([
            ["mesh", 1],
            ["model", 1],
            ["model", 1],
        ]);
    });

    it("tries again what a server may still answer, and not what it refuses", async () => {
        const fetched = serve({ "a.obj": [503, TRIANGLE], "gone.obj": 404 });
        const game = newGame();
        game.loading.retries = 3;
        game.loading.retryDelay = 0;
        await game.loadAssets([new BrioModel("mod_a", "a.obj")]);
        expect(must(game.loading.items[0]).attempts).toBe(2);
        expect(game.loadedModels.has("mod_a")).toBe(true);

        const failed: BrioLoadingItem[] = [];
        game.loading.on("error", (item) => failed.push(item));
        await expect(game.loadAssets([new BrioModel("mod_gone", "gone.obj")])).rejects.toThrow(
            "404",
        );
        expect(failed.map((item) => [item.name, item.status, item.attempts])).toEqual([
            ["mod_gone", "failed", 1],
        ]);
        expect(fetched.mock.calls.map(([url]) => url)).toEqual(["a.obj", "a.obj", "gone.obj"]);
    });

    it("rewrites URLs, but not the ones that are the content", async () => {
        const images = stubImages();
        const fetched = serve({ "cdn/a.obj": TRIANGLE, "cdn/hook.glsl": "void fragment() {}" });
        const game = newGame();
        game.loading.urlModifier = (url) => `cdn/${url}`;
        const sprite = new BrioSprite("spr", "hero.png");
        await game.loadAssets([
            new BrioModel("mod_a", "a.obj"),
            new BrioShader("shd", { url: "hook.glsl" }),
            sprite,
            new BrioSprite("spr_data", "data:image/png;base64,AAAA"),
        ]);
        expect(fetched.mock.calls.map(([url]) => url).sort()).toEqual([
            "cdn/a.obj",
            "cdn/hook.glsl",
        ]);
        expect(images).toContain("cdn/hero.png");
        expect(images).not.toContain("cdn/data:image/png;base64,AAAA");
        expect(sprite.src).toBe("hero.png");
    });

    it("downloads a file once for two assets that ask at the same time", async () => {
        const fetched = serve({ "a.obj": TRIANGLE });
        const game = newGame();
        await game.loadAssets([new BrioModel("mod_1", "a.obj"), new BrioModel("mod_2", "a.obj")]);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(must(game.loadedModels.get("mod_1")).meshes.size).toBe(1);
        expect(must(game.loadedModels.get("mod_2")).meshes.size).toBe(1);
    });

    it("keeps loading when a listener throws", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => {});
        const game = newGame();
        game.loading.on("start", () => {
            throw new Error("bug in the loading screen");
        });
        await game.loadAssets([BrioMesh.createBox("mesh_box")]);
        expect(game.loadedMeshes.has("mesh_box")).toBe(true);
        const [level, , cause] = must(report.mock.calls[0]);
        expect(level).toBe("error");
        expect(cause).toBeInstanceOf(Error);
    });
});

describe("placeholders", () => {
    it("stand for images, models and sounds that cannot be loaded", async () => {
        stubImages((src) => src === "gone.png");
        serve({ "gone.obj": 404 });
        const game = newGame();
        game.loading.onError = "placeholder";
        const sheet = new BrioSpriteSheet("sht", "gone.png", 16, 16, 4, 2);
        const sprite = new BrioSprite("spr", "gone.png");
        const cell = new BrioSprite("spr_cell", "gone.png", { x: 16, y: 0, width: 16, height: 16 });
        await game.loadAssets([sprite, cell, new BrioModel("mod", "gone.obj")]);
        expect(game.loading.items.map((item) => item.status)).toEqual([
            "placeholder",
            "placeholder",
            "placeholder",
        ]);
        expect(must(game.loading.items[0]).error).toBeInstanceOf(Error);
        expect(sprite.element.src).toMatch(/^data:image\/svg/);
        expect(sprite.src).toBe("gone.png");
        // Sprites of the image show the pattern too, over the region they cut
        expect(cell.size).toMatchObject({ x: 16, y: 16 });
        expect(sheet.texture.element).toBe(sprite.element);
        const model = must(game.loadedModels.get("mod"));
        expect([...model.meshes.keys()]).toEqual(["mod_placeholder"]);
        expect(game.loadedMaterials.has("mod_placeholder")).toBe(true);
        const object = model.instantiate("obj");
        expect(object).toBeDefined();
    });

    it("are left for the real image by the next load", async () => {
        let online = false;
        stubImages((src) => src === "late.png" && !online);
        const game = newGame();
        const sprite = new BrioSprite("spr", "late.png");
        await game.loadAssets([sprite], { onError: "placeholder" });
        expect(sprite.element.src).toMatch(/^data:/);
        game.unloadAsset(sprite);
        online = true;
        await game.loadAssets([sprite]);
        expect(sprite.element.src).toBe("late.png");
        expect(must(game.loading.items[0]).status).toBe("loaded");
    });

    it("are chosen per load, and a load fails by default", async () => {
        stubImages(() => true);
        const game = newGame();
        await expect(game.loadAssets([new BrioSprite("spr", "gone.png")])).rejects.toThrow(
            "Failed to load the sprite 'spr' from 'gone.png'",
        );
        const scene = new BrioScene("level").preload(
            () => [new BrioShader("shd", { url: "gone.glsl" })],
            { onError: "placeholder" },
        );
        serve({ "gone.glsl": 404 });
        game.addScene(scene);
        await game.ready();
        expect(game.activeScene).toBe(scene);
        expect(game.loadedShaders.has("shd")).toBe(false);
    });
});

describe("cache modes", () => {
    it("reuses a loaded asset, and the new instance works too", async () => {
        const fetched = serve({ "a.obj": TRIANGLE });
        const game = newGame();
        const first = new BrioModel("mod", "a.obj");
        const second = new BrioModel("mod", "a.obj");
        await game.loadAssets([first]);
        await game.loadAssets([second]);
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(game.loadedModels.get("mod")).toBe(first);
        expect([...second.meshes.values()]).toEqual([...first.meshes.values()]);
        expect(second.isLoaded).toBe(true);
        // Unloading either one unloads what they share
        expect(game.unloadAsset(second)).toBe(true);
        expect(game.loadedModels.size).toBe(0);
        expect(released).toEqual([...first.meshes.values()]);
    });

    it("waits for the same asset already on its way", async () => {
        const fetched = serve({ "a.obj": TRIANGLE });
        const game = newGame();
        const models = [new BrioModel("mod", "a.obj"), new BrioModel("mod", "a.obj")];
        await Promise.all(models.map((model) => game.loadAssets([model])));
        expect(fetched).toHaveBeenCalledTimes(1);
        expect(models.every((model) => model.isLoaded)).toBe(true);
    });

    it("loads again what comes from another file or with other options", async () => {
        const fetched = serve({ "a.obj": TRIANGLE, "b.obj": TRIANGLE });
        const game = newGame();
        await game.loadAssets([new BrioModel("mod", "a.obj")]);
        const other = new BrioModel("mod", "b.obj");
        await game.loadAssets([other]);
        expect(fetched).toHaveBeenCalledTimes(2);
        expect(game.loadedModels.get("mod")).toBe(other);
    });

    it("replaces an asset for everyone who asked for it", async () => {
        serve({ "a.obj": TRIANGLE, "b.obj": TRIANGLE });
        const game = newGame();
        const level = {};
        const first = new BrioModel("mod", "a.obj");
        const second = new BrioModel("mod", "b.obj");
        await game.loadAssets([first], { owner: level });
        await game.loadAssets([second], { cache: "replace" });
        expect(released).toEqual([...first.meshes.values()]);
        expect(game.loadedModels.get("mod")).toBe(second);
        expect(game.loadedMeshes.get("mod_tri") ?? must([...second.meshes.values()][0])).toBe(
            [...second.meshes.values()][0],
        );
        game.releaseAssets(game);
        expect(game.loadedModels.get("mod")).toBe(second);
        game.releaseAssets(level);
        expect(game.loadedModels.size).toBe(0);
    });
});

describe("releaseAssets()", () => {
    it("frees what only that owner asked for", async () => {
        const game = newGame();
        const room = {};
        const shared = BrioMesh.createBox("mesh_shared");
        const own = BrioMesh.createBox("mesh_own");
        await game.loadAssets([shared]);
        await game.loadAssets([shared, own], { owner: room });
        expect(game.releaseAssets(room)).toBe(1);
        expect(released).toEqual([own]);
        expect([...game.loadedMeshes.keys()]).toEqual(["mesh_shared"]);
        expect(game.releaseAssets(room)).toBe(0);
    });

    it("frees the textures that a material gives to its shader", async () => {
        const game = newGame();
        const texture = new BrioTexture("noise.png", { width: 4, height: 4 } as ImageBitmap);
        const material = new BrioMaterial("mat", { parameters: { uNoise: texture, uAmount: 1 } });
        expect(material.textures).toEqual([texture]);
        const twin = new BrioMaterial("mat_twin", { parameters: { uNoise: texture } });
        const [room, hall] = [{}, {}];
        await game.loadAssets([material], { owner: room });
        await game.loadAssets([twin], { owner: hall });
        game.releaseAssets(room);
        expect(released).toEqual([]);
        game.releaseAssets(hall);
        expect(released).toEqual([texture]);
    });

    it("shows again the asset of another owner that had the same name", async () => {
        const game = newGame();
        const [rock, crate] = [BrioMesh.createBox("mesh"), BrioMesh.createBox("mesh")];
        const [cave, port] = [{}, {}];
        await game.loadAssets([rock], { owner: cave });
        await game.loadAssets([crate], { owner: port });
        expect(game.loadedMeshes.get("mesh")).toBe(crate);
        game.releaseAssets(port);
        expect(game.loadedMeshes.get("mesh")).toBe(rock);
        expect(released).toEqual([crate]);
        game.releaseAssets(cave);
        expect(released).toEqual([crate, rock]);
        expect(game.loadedMeshes.size).toBe(0);
    });

    it("frees an image when the last asset that shows it goes", async () => {
        stubImages();
        const game = newGame();
        const [one, two] = [{}, {}];
        const sprite = new BrioSprite("spr", "tiles.png");
        const sheet = new BrioSpriteSheet("sht", "tiles.png", 4, 4, 2, 2);
        expect(sprite.element).toBe(sheet.texture.element);
        await game.loadAssets([sprite], { owner: one });
        await game.loadAssets([sheet], { owner: two });
        game.releaseAssets(two);
        expect(released).toEqual([]);
        game.releaseAssets(one);
        expect(released).toEqual([sheet.texture]);
        expect(TextureRegistry.has("tiles.png")).toBe(false);
    });

    it("keeps the texture two materials of one owner share until both go", async () => {
        const game = newGame();
        const texture = TextureRegistry.acquire("wood.png");
        const room = {};
        await game.loadAssets(
            [new BrioMaterial("mat_a", { texture }), new BrioMaterial("mat_b", { texture })],
            { owner: room },
        );
        game.releaseAssets(room);
        expect(released).toEqual([texture]);
    });
});

describe("shared images and sounds", () => {
    it("gives every sprite of a file the same image, and another one to a new src", () => {
        const a = new BrioSprite("a", "tiles.png");
        const b = new BrioSprite("b", "tiles.png", { x: 0, y: 0, width: 4, height: 4 });
        expect(a.element).toBe(b.element);
        b.src = "other.png";
        expect(a.element.src).toContain("tiles.png");
        expect(b.element.src).toContain("other.png");
        expect(new BrioSprite("", "").element).not.toBe(new BrioSprite("", "").element);
    });

    it("shares a decoded sound, and plays silence for a missing one", () => {
        const first = new BrioAudio("aud", "a.wav");
        // Without Web Audio there is no decoded sound to share
        expect(new BrioAudio("aud", "a.wav").shareFrom(first)).toBe(false);
        first.usePlaceholder();
        expect(first.element.src).toMatch(/^data:audio\/wav/);
    });
});

describe("BrioFont", () => {
    /** Fonts of the page, and a `FontFace` that refuses the content `"broken"`. */
    function stubFonts(): Set<unknown> {
        const fonts = new Set<unknown>();
        class FakeFontFace {
            public constructor(
                public readonly family: string,
                public readonly data: ArrayBuffer,
                public readonly descriptors: FontFaceDescriptors,
            ) {}
            public load(): Promise<this> {
                return new TextDecoder().decode(this.data) === "broken"
                    ? Promise.reject(new Error("OTS parsing error"))
                    : Promise.resolve(this);
            }
        }
        vi.stubGlobal("FontFace", FakeFontFace);
        Object.defineProperty(document, "fonts", { value: fonts, configurable: true });
        return fonts;
    }
    afterEach(() => Reflect.deleteProperty(document, "fonts"));

    it("is in the page while an owner needs it", async () => {
        const fonts = stubFonts();
        const answer = serve({ "a.woff2": "font" });
        const game = newGame();
        const owner = {};
        const other = {};
        const make = (): BrioFont =>
            new BrioFont("fnt", "a.woff2", { family: "Pixel", weight: 700 });
        await game.loadAssets([make()], { owner });
        await game.loadAssets([make()], { owner: other });
        expect(answer).toHaveBeenCalledTimes(1);
        expect([...fonts]).toMatchObject([
            { family: "Pixel", descriptors: { weight: "700", style: "normal" } },
        ]);
        expect(game.loading.items.map((item) => item.kind)).toContain("font");
        game.releaseAssets(owner);
        expect(fonts.size).toBe(1);
        game.releaseAssets(other);
        expect(fonts.size).toBe(0);
    });

    it("says which file is not a font", async () => {
        stubFonts();
        serve({ "a.woff2": "broken" });
        await expect(new BrioFont("fnt", "a.woff2").load()).rejects.toThrow(/'fnt' from 'a.woff2'/);
    });

    it("warns where fonts cannot be loaded", async () => {
        const report = vi.spyOn(BrioConsole, "report").mockImplementation(() => {});
        const font = new BrioFont("fnt", "a.woff2");
        await font.load();
        expect(font.isLoaded).toBe(false);
        expect(report.mock.calls.map(String)[0]).toMatch(/^warn,.*fallback font/);
    });
});

describe("normal maps of sprites", () => {
    const relief = (name: string, src: string, normals: string): BrioSprite => {
        const sprite = new BrioSprite(name, src);
        sprite.normalMap = new BrioTexture(normals);
        return sprite;
    };

    it("load with the sprite and are freed with the last one that uses them", async () => {
        const requested = stubImages();
        const game = newGame();
        const sprite = relief("spr_wall", "wall.png", "wall_n.png");
        const twin = relief("spr_twin", "wall.png", "other_n.png");
        game.preload(() => [sprite, twin]);
        await game.ready();
        expect(requested).toContain("wall_n.png");
        expect(must(sprite.normalMap).element.complete).toBe(true);
        expect(must(twin.normalMap).src).toBe("other_n.png");
        const { normalMap } = sprite;
        game.unloadAsset(sprite);
        expect(released).toContain(normalMap);
        expect(released).not.toContain(twin.normalMap);
    });

    it("fail the load by default, and leave the sprite flat under placeholders", async () => {
        stubImages((src) => src === "broken.png");
        const game = newGame();
        const sprite = relief("spr_wall", "wall.png", "broken.png");
        await expect(game.loadAssets([sprite])).rejects.toThrow(
            "Failed to load the normal map of the sprite 'spr_wall' from 'broken.png'",
        );
        await game.loadAssets([sprite], { onError: "placeholder" });
        expect(sprite.normalMap).toBeUndefined();
        expect(sprite.element.src).toBe("wall.png");
        expect(sprite.size).toEqual({ x: 8, y: 8 });
    });
});
