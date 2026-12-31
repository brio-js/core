// A game that loads and unloads a level again and again (C-01), and what stays in memory. Imported inside the page by
// `e2e/assets.spec.ts` and `e2e/webgpu/assets.spec.ts`.
import * as B from "/dist/index.js";

const MODELS = "/tests/fixtures/kaykit-forest";

/** A PNG of 64x64 pixels, different for each `hue`. */
function image(hue) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    context.fillStyle = `hsl(${hue} 80% 50%)`;
    context.fillRect(0, 0, 64, 64);
    return canvas.toDataURL();
}

const HERO = image(20);
const TILES = image(140);
const WOOD = image(260);

/** The level, made anew each time, as games do. */
function level() {
    return new B.BrioScene("level", 256)
        .preload(() => [
            new B.BrioModel("mod_tree", `${MODELS}/Tree_1_B_Color1.gltf`),
            new B.BrioModel("mod_bush", `${MODELS}/Bush_1_D_Color1.gltf`),
            new B.BrioSprite("spr_hero", HERO),
            new B.BrioSpriteSheet("sht_tiles", TILES, 16, 16, 4, 4),
            new B.BrioSprite("spr_tile", TILES, { x: 16, y: 16, width: 16, height: 16 }),
            B.BrioMesh.createBox("mesh_crate", 1, 1, 1),
            new B.BrioMaterial("mat_crate", { texture: new B.BrioTexture(WOOD) }),
        ])
        .load((assets) => {
            const crate = new B.BrioObject3D("crate", "mesh_crate", "mat_crate");
            crate.transform.position.x = -2;
            const badge = new B.BrioSprite3D("badge", "spr_hero", { pixelsPerUnit: 32 });
            badge.transform.position.x = 2;
            const sun = new B.BrioLight("sun", "directional", { intensity: 2 });
            return [
                new B.BrioCamera3D("cam", { position: { x: 0, y: 2, z: 9 } }),
                sun,
                assets.instantiateModel("mod_tree", "tree"),
                assets.instantiateModel("mod_bush", "bush"),
                crate,
                badge,
                new B.BrioObject2D("hero", "spr_hero", 1),
                new B.BrioObject2D("tile", "spr_tile", 1),
            ];
        });
}

/** Starts the game in an empty menu. */
export async function start(backend) {
    const container = document.createElement("div");
    document.body.append(container);
    const game = new B.BrioGame({
        width: 160,
        height: 120,
        container,
        dimension: "3d",
        renderBackend: backend,
        renderer2D: "gpu",
        pixelRatio: 1,
        pauseWhenHidden: false,
    });
    game.addScene(new B.BrioScene("menu", 16));
    await game.ready();
    game.renderFrame();
    return game;
}

const memory = (game) => ({ ...game.renderStats.memory });

/** Visits the level `times` times. Returns what the GPU held inside it and after leaving it, for each visit. */
export async function visit(game, times) {
    const inside = [];
    const after = [];
    for (let i = 0; i < times; i++) {
        game.addScene(level());
        game.setScene("level");
        await game.ready();
        // Images of materials may still decode in the first frame
        for (let frame = 0; frame < 3; frame++) {
            game.renderFrame();
            await new Promise((resolve) => setTimeout(resolve));
        }
        inside.push(memory(game));
        game.setScene("menu");
        game.removeScene("level");
        game.renderFrame();
        after.push(memory(game));
    }
    return { inside, after, assets: game.loadedModels.size + game.loadedMeshes.size };
}
