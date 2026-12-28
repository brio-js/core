import { expect, test } from "./fixtures";

// Raster planes, layer scaling and the tile maps, static layers and texts of the GPU 2D renderer: each scene drawn by
// WebGL2 and by the 2D canvas must match within filtering differences.

const SCENES = ["affine", "perspective", "scaled layers"] as const;

for (const scene of SCENES) {
    test(`the GPU draws the same ${scene} as the 2D canvas`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(async (scene) => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
            // Two 16 px tiles: a plain one with a border and one with a diagonal
            const art = document.createElement("canvas");
            art.width = 32;
            art.height = 16;
            const actx = window.__must(art.getContext("2d"), "2d context");
            actx.fillStyle = "#2a9d8f";
            actx.fillRect(0, 0, 16, 16);
            actx.fillStyle = "#e9c46a";
            actx.fillRect(16, 0, 16, 16);
            actx.fillStyle = "#264653";
            actx.fillRect(0, 0, 16, 3);
            for (let i = 0; i < 16; i++) actx.fillRect(16 + i, i, 3, 3);
            const url = art.toDataURL("image/png");

            const render = async (renderer2D: "gpu" | "canvas2d") => {
                const container = document.createElement("div");
                document.body.append(container);
                const game = new B.BrioGame({
                    width: 240,
                    height: 160,
                    container,
                    pixelRatio: 1,
                    renderer2D,
                    pauseWhenHidden: false,
                });
                game.rendering.mode = "pixelated";
                const sheet = new B.BrioSpriteSheet("tiles", url, 16, 16, 2, 1);
                const hero = new B.BrioSprite("hero", url);
                hero.sourceRect = { x: 16, y: 0, width: 16, height: 16 };
                game.preload(() => [sheet, hero]);
                const map = new B.BrioTileMap("map", 16, 16, {
                    columns: 40,
                    rows: 24,
                    tiles: Array.from({ length: 960 }, (_, i) =>
                        i % 7 === 0 ? 2 : i % 5 === 0 && scene === "scaled layers" ? 0 : 1,
                    ),
                });
                map.tileset = sheet;
                await game.ready();
                await sheet.texture.decode();
                const sprite = (name: string, x: number, y: number, layer: string) => {
                    const object = new B.BrioObject2D(name, "hero", 1);
                    object.transform.position = { x, y };
                    object.transform.size = { x: 16, y: 16 };
                    game.addObject(object, layer);
                    return object;
                };
                if (scene === "scaled layers") {
                    const ground = new B.BrioLayer({
                        name: "ground",
                        order: 0,
                        policy: "static",
                        scale: { x: 0.6, y: 0.6 },
                        scaleOrigin: { x: 0.5, y: 1 },
                    });
                    ground.addTileMap(map);
                    game.addLayer(ground);
                    game.addLayer(
                        new B.BrioLayer({
                            name: "actors",
                            order: 1,
                            scale: { x: 1.5, y: 0.75 },
                            zoomFactor: 0.5,
                        }),
                    );
                    game.addLayer(new B.BrioLayer({ name: "hud", order: 2, policy: "ui" }));
                    sprite("a", 60, 60, "actors");
                    sprite("b", 120, 90, "actors");
                    const label = new B.BrioText("label", "SCORE 1200", { size: 14 });
                    label.transform.position = { x: 8.25, y: 6 };
                    game.addObject(label, "hud");
                    sprite("icon", 90, 6, "hud");
                    const camera = new B.BrioCamera2D("cam", { x: 40, y: 30 }, { x: 240, y: 160 });
                    camera.zoom = 2;
                    game.addCamera(camera);
                } else {
                    const layer = new B.BrioLayer({
                        name: "plane",
                        order: 0,
                        scrollFactor: { x: 0, y: 0 },
                    });
                    const plane = new B.BrioRasterPlane("plane", map, {
                        position: { x: 200, y: 180 },
                        angle: 0.5,
                        scale: { x: 1.5, y: 2 },
                    });
                    if (scene === "perspective") {
                        plane.projection = "perspective";
                        plane.rect = { x: 0, y: 0.25, width: 1, height: 0.75 };
                        plane.height = 40;
                        plane.fog = { color: "#88aadd", start: 100, end: 500 };
                    } else {
                        plane.repeat = false;
                        plane.onLine = (line) => {
                            line.u += Math.sin(line.y * 0.1) * 6;
                        };
                    }
                    layer.addPlane(plane);
                    game.addLayer(layer);
                    const actor = sprite("actor", 0, 0, "plane");
                    plane.layout(240, 160);
                    // The first tile of a row of diagonals, ahead of the camera
                    plane.place(actor, { x: 240, y: 120 });
                }
                game.renderFrame();
                const ctx = window.__must(game.canvas.getContext("2d"), "2d context");
                const pixels = Array.from(ctx.getImageData(0, 0, 240, 160).data);
                const stats = { ...game.renderStats };
                game.end();
                container.remove();
                return { pixels, stats };
            };
            const gpu = await render("gpu");
            const canvas = await render("canvas2d");
            let differing = 0;
            let painted = 0;
            const colors = new Set<number>();
            for (let i = 0; i < gpu.pixels.length; i += 4) {
                let diff = 0;
                for (let c = 0; c < 4; c++)
                    diff = Math.max(diff, Math.abs(gpu.pixels[i + c] - canvas.pixels[i + c]));
                if (diff > 48) differing++;
                if (gpu.pixels[i + 3] > 0) painted++;
                colors.add((gpu.pixels[i] << 16) | (gpu.pixels[i + 1] << 8) | gpu.pixels[i + 2]);
            }
            return {
                differing: differing / (240 * 160),
                painted: painted / (240 * 160),
                colors: colors.size,
                gpu: gpu.stats,
                canvas: canvas.stats,
            };
        }, scene);

        expect(result.painted).toBeGreaterThan(0.5);
        expect(result.colors).toBeGreaterThanOrEqual(3);
        // One run holds planes, tile maps, the static cache, sprites and texts
        expect(result.gpu.spriteRuns2D).toBe(1);
        expect(result.canvas.spriteRuns2D).toBe(0);
        expect(result.gpu.rasterPlanes).toBe(scene === "scaled layers" ? 0 : 1);
        expect(result.gpu.tileChunksDrawn).toBe(result.canvas.tileChunksDrawn);
        // Nearest sampling rounds differently on tile edges, and far lines alias
        expect(result.differing).toBeLessThan(0.05);
    });
}
