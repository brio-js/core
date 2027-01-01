// Benchmark scenes (package F-03 of docs/plans/GAME_LIFECYCLE_PLAN.md). Each scene builds a game with the public
// API only and returns a `tick()` that moves what the scene moves; the runner calls `tick()` and then
// `game.step(1 / 60)` for every measured frame. The scenes run in the browser against the built `dist/`.

/** Data URL of a solid square, so the scenes need no asset files. */
const square = (size, color) =>
    "data:image/svg+xml," +
    encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="${color}"/></svg>`,
    );

const WIDTH = 1280;
const HEIGHT = 720;

/** Creates a game in `#game` with a fixed size and pixel ratio, so results do not depend on the window. */
let renderBackend = "auto";

/** Backend of the games created from now on (`BrioGameConfig.renderBackend`). */
export function setBackend(backend) {
    renderBackend = backend;
}

function createGame(B, dimension, maxEntities, renderer2D = "auto") {
    return new B.BrioGame({
        width: WIDTH,
        height: HEIGHT,
        container: document.getElementById("game"),
        dimension,
        pixelRatio: 1,
        maxEntities,
        renderer2D,
        renderBackend,
        pauseWhenHidden: false,
        seed: 1,
    });
}

/**
 * `count` moving 8-pixel sprites on one dynamic 2D layer, drawn by the GPU 2D renderer (`"auto"`, T-01) or by the
 * 2D canvas (`"canvas2d"`), so the two paths can be compared on the same machine.
 */
function spriteScene(count, renderer2D) {
    return {
        description: `${count.toLocaleString("en-US")} moving sprites on one dynamic 2D layer (${
            renderer2D === "canvas2d" ? "2D canvas" : "GPU 2D renderer"
        })`,
        objects: count,
        async build(B) {
            const game = createGame(B, "2d", count + 16, renderer2D);
            game.preload(() => [new B.BrioSprite("spr_dot", square(8, "#f6c343"))]);
            const sprites = [];
            game.load(() => {
                const layer = new B.BrioLayer({ name: "objects", order: 1, policy: "dynamic" });
                const out = [layer];
                for (let i = 0; i < count; i++) {
                    const sprite = new B.BrioObject2D(`obj_${i}`, "spr_dot");
                    sprite.transform.position = { x: (i * 37) % WIDTH, y: (i * 53) % HEIGHT };
                    layer.addObject(sprite);
                    out.push(sprite);
                    sprites.push(sprite.transform.position);
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (let i = 0; i < sprites.length; i++) {
                        const p = sprites[i];
                        p.x = (p.x + 1) % WIDTH;
                    }
                },
            };
        },
    };
}

/** 10,000 spheres in one `BrioInstancedMesh` under a flying camera, with three levels of detail or without (R-09). */
function lodScene(levels) {
    return {
        description: `10,000 instanced spheres of 2,592 triangles, ${levels ? "3 levels of detail" : "no levels of detail"}`,
        objects: 10_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", 16);
            game.preload(() => [
                B.BrioMesh.createSphere("mesh_0", 0.4, 36),
                B.BrioMesh.createSphere("mesh_1", 0.4, 12),
                B.BrioMesh.createSphere("mesh_2", 0.4, 5),
                new B.BrioMaterial("mat", { color: "#c8b060" }),
            ]);
            const camera = new B.BrioCamera3D("cam", { aspect: WIDTH / HEIGHT, far: 400 });
            game.load(() => {
                const field = new B.BrioInstancedMesh("field", "mesh_0", "mat", count);
                const m = new Float32Array(16);
                m[0] = m[5] = m[10] = m[15] = 1;
                for (let i = 0; i < count; i++) {
                    m[12] = ((i % 100) - 50) * 1.5;
                    m[14] = (Math.floor(i / 100) - 50) * 1.5;
                    field.setMatrixAt(i, m);
                }
                if (levels) {
                    field.lod = new B.BrioLOD([
                        { mesh: "mesh_0", screenSize: 0.12 },
                        { mesh: "mesh_1", screenSize: 0.03 },
                        { mesh: "mesh_2", screenSize: 0 },
                    ]);
                }
                return [camera, field, new B.BrioLight("sun", "directional")];
            });
            await game.ready();
            let t = 0;
            return {
                game,
                tick() {
                    t += 0.01;
                    const x = Math.sin(t) * 40;
                    camera.position = { x, y: 5, z: 70 };
                    camera.target = { x, y: 0, z: 0 };
                },
            };
        },
    };
}

/**
 * Scenes by id. `pending` marks a scene whose engine feature does not exist yet; the runner records it as pending
 * with the package that will make it measurable, instead of measuring a stand-in.
 */
export const SCENES = {
    "sprites-10k": spriteScene(10_000, "auto"),
    "sprites-10k-canvas2d": spriteScene(10_000, "canvas2d"),
    "sprites-50k": spriteScene(50_000, "auto"),
    "sprites-50k-canvas2d": spriteScene(50_000, "canvas2d"),

    "meshes-4k-static": {
        description:
            "4,000 static lit cubes on a grid, one directional light, one perspective camera",
        objects: 4_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", count + 16);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.8, 0.8, 0.8),
                new B.BrioMaterial("mat_box", { color: "#8aa4c8" }),
            ]);
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                const side = Math.ceil(Math.sqrt(count));
                for (let i = 0; i < count; i++) {
                    const cube = new B.BrioObject3D(`obj_${i}`, "mesh_box", "mat_box");
                    cube.transform.position.x = (i % side) - side / 2;
                    cube.transform.position.z = Math.floor(i / side) - side / 2;
                    out.push(cube);
                }
                return out;
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "meshes-4k-instanced": {
        description:
            "The 4,000 cubes of meshes-4k-static as one BrioInstancedMesh (one entity, instances uploaded once)",
        objects: 4_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", 32);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.8, 0.8, 0.8),
                new B.BrioMaterial("mat_box", { color: "#8aa4c8" }),
            ]);
            game.load(() => {
                const grid = new B.BrioInstancedMesh("grid", "mesh_box", "mat_box", count);
                const side = Math.ceil(Math.sqrt(count));
                const m = new Float32Array(16);
                m[0] = m[5] = m[10] = m[15] = 1;
                for (let i = 0; i < count; i++) {
                    m[12] = (i % side) - side / 2;
                    m[14] = Math.floor(i / side) - side / 2;
                    grid.setMatrixAt(i, m);
                }
                return [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                    grid,
                ];
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "props-10k-static-batch": {
        description:
            "10,000 two-box trees (trunk and crown) as one BrioStaticBatch: 3 entities instead of 20,000",
        objects: 10_000,
        async build(B) {
            const count = this.objects;
            // Far below the 20,000 entities the trees would take as objects
            const game = createGame(B, "3d", 32);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_trunk", 0.15, 0.6, 0.15),
                B.BrioMesh.createBox("mesh_crown", 0.6, 0.5, 0.6),
                new B.BrioMaterial("mat_trunk", { color: "#7a5a3a" }),
                new B.BrioMaterial("mat_crown", { color: "#4f8a4a" }),
            ]);
            game.load(() => {
                const tree = new B.BrioObject3D("tree", "mesh_trunk", "mat_trunk");
                const crown = new B.BrioObject3D("tree/crown", "mesh_crown", "mat_crown");
                crown.transform.position = { x: 0, y: 0.55, z: 0 };
                tree.addChild(crown);
                const side = Math.ceil(Math.sqrt(count));
                const placements = [];
                for (let i = 0; i < count; i++) {
                    placements.push({
                        position: {
                            x: (i % side) * 0.9 - side * 0.45,
                            y: 0.3,
                            z: Math.floor(i / side) * 0.9 - side * 0.45,
                        },
                        rotation: { x: 0, y: (i * 0.7) % (Math.PI * 2), z: 0 },
                        scale: 0.8 + (i % 5) * 0.1,
                    });
                }
                return [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                    new B.BrioStaticBatch("forest", tree, placements),
                ];
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "meshes-2k-20": {
        description:
            "2,000 rotating objects sharing 20 meshes and 20 materials (the instancing case of R-08)",
        objects: 2_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", count + 16);
            const kinds = 20;
            game.preload(() => {
                const assets = [];
                for (let k = 0; k < kinds; k++) {
                    const mesh =
                        k % 4 === 0
                            ? B.BrioMesh.createBox(`mesh_${k}`, 0.6, 0.6, 0.6)
                            : k % 4 === 1
                              ? B.BrioMesh.createSphere(`mesh_${k}`, 0.4, 8 + k)
                              : k % 4 === 2
                                ? B.BrioMesh.createCylinder(`mesh_${k}`, 0.3, 0.3, 0.8, 8 + k)
                                : B.BrioMesh.createPlane(`mesh_${k}`, 0.8, 0.8);
                    assets.push(mesh);
                    const hue = Math.round((k / kinds) * 360);
                    assets.push(new B.BrioMaterial(`mat_${k}`, { color: `hsl(${hue}, 60%, 60%)` }));
                }
                return assets;
            });
            const moving = [];
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 30, z: 45 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 300,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                const side = Math.ceil(Math.sqrt(count));
                for (let i = 0; i < count; i++) {
                    const k = i % kinds;
                    const object = new B.BrioObject3D(`obj_${i}`, `mesh_${k}`, `mat_${k}`);
                    object.transform.position.x = (i % side) - side / 2;
                    object.transform.position.z = Math.floor(i / side) - side / 2;
                    out.push(object);
                    moving.push(object.transform.rotation);
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (let i = 0; i < moving.length; i++) moving[i].y += 0.01;
                },
            };
        },
    },

    "instances-10k-20": {
        description:
            "10,000 instances of 20 meshes as 20 BrioInstancedMesh, grid-culled under a panning camera (R-08 acceptance)",
        objects: 10_000,
        async build(B) {
            const count = this.objects;
            const kinds = 20;
            const game = createGame(B, "3d", 64);
            game.preload(() => {
                const assets = [];
                for (let k = 0; k < kinds; k++) {
                    const mesh =
                        k % 4 === 0
                            ? B.BrioMesh.createBox(`mesh_${k}`, 0.6, 0.6, 0.6)
                            : k % 4 === 1
                              ? B.BrioMesh.createSphere(`mesh_${k}`, 0.4, 8 + k)
                              : k % 4 === 2
                                ? B.BrioMesh.createCylinder(`mesh_${k}`, 0.3, 0.3, 0.8, 8 + k)
                                : B.BrioMesh.createBox(`mesh_${k}`, 0.3, 0.9, 0.3);
                    assets.push(mesh);
                    const hue = Math.round((k / kinds) * 360);
                    assets.push(new B.BrioMaterial(`mat_${k}`, { color: `hsl(${hue}, 60%, 60%)` }));
                }
                return assets;
            });
            let camera;
            game.load(() => {
                camera = new B.BrioCamera3D("cam", {
                    position: { x: 0, y: 24, z: 10 },
                    target: { x: 0, y: 0, z: 0 },
                    aspect: WIDTH / HEIGHT,
                    far: 400,
                });
                const out = [camera, new B.BrioLight("sun", "directional")];
                // The kinds interleave over one 100 x 100 field: every set spans all of it
                const sets = [];
                for (let k = 0; k < kinds; k++) {
                    const set = new B.BrioInstancedMesh(
                        `set_${k}`,
                        `mesh_${k}`,
                        `mat_${k}`,
                        count / kinds,
                    );
                    sets.push(set);
                    out.push(set);
                }
                const side = Math.ceil(Math.sqrt(count));
                const m = new Float32Array(16);
                m[0] = m[5] = m[10] = m[15] = 1;
                for (let i = 0; i < count; i++) {
                    m[12] = (i % side) * 1.2 - side * 0.6;
                    m[13] = 0.4;
                    m[14] = Math.floor(i / side) * 1.2 - side * 0.6;
                    sets[i % kinds].setMatrixAt(Math.floor(i / kinds), m);
                }
                return out;
            });
            await game.ready();
            let t = 0;
            return {
                game,
                tick() {
                    // A slow pan across the field: cells enter and leave the view
                    t += 1 / 60;
                    const x = Math.sin(t * 0.5) * 40;
                    camera.position.x = x;
                    camera.target = { x, y: 0, z: 0 };
                },
            };
        },
    },

    "hybrid-split4": {
        description:
            "2D and 3D split screen: 1,000 sprites in 2 quarter viewports, 200 cubes in the other 2, and a HUD over all (T-01)",
        objects: 1_240,
        async build(B) {
            const game = createGame(B, "hybrid", this.objects + 16);
            game.preload(() => [
                new B.BrioSprite("spr_dot", square(16, "#f6c343")),
                B.BrioMesh.createBox("mesh_box", 0.6, 0.6, 0.6),
                new B.BrioMaterial("mat_box", { color: "#7aa2c8" }),
            ]);
            const moving = [];
            game.load(() => {
                const world = new B.BrioLayer({ name: "world", order: 1, policy: "dynamic" });
                const hud = new B.BrioLayer({ name: "hud", order: 10, policy: "ui" });
                const out = [world, hud, new B.BrioLight("sun", "directional")];
                for (let c = 0; c < 2; c++) {
                    const top = new B.BrioViewport(c * 0.5, 0, 0.5, 0.5);
                    const bottom = new B.BrioViewport(c * 0.5, 0.5, 0.5, 0.5);
                    const size = { x: WIDTH / 2, y: HEIGHT / 2 };
                    out.push(new B.BrioCamera2D(`cam2d_${c}`, { x: c * 200, y: 0 }, size, top));
                    out.push(
                        new B.BrioCamera3D(`cam3d_${c}`, {
                            position: { x: c ? 14 : -14, y: 10, z: 14 },
                            target: { x: 0, y: 0, z: 0 },
                            viewport: bottom,
                            clearColor: "#101820",
                        }),
                    );
                }
                for (let i = 0; i < 1_000; i++) {
                    const sprite = new B.BrioObject2D(`spr_${i}`, "spr_dot");
                    sprite.transform.position = { x: (i * 37) % 840, y: (i * 53) % 360 };
                    world.addObject(sprite);
                    out.push(sprite);
                    moving.push(sprite.transform.position);
                }
                for (let i = 0; i < 40; i++) {
                    const icon = new B.BrioObject2D(`hud_${i}`, "spr_dot");
                    icon.transform.position = { x: 8 + i * 31, y: 8 + (i % 2) * (HEIGHT - 32) };
                    hud.addObject(icon);
                    out.push(icon);
                }
                for (let i = 0; i < 200; i++) {
                    const box = new B.BrioObject3D(`box_${i}`, "mesh_box", "mat_box");
                    box.transform.position.x = (i % 15) - 7;
                    box.transform.position.z = Math.floor(i / 15) - 7;
                    out.push(box);
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (const p of moving) p.x = (p.x + 1) % 840;
                },
            };
        },
    },

    "meshes-1k-split4": {
        description:
            "1,000 static lit cubes seen by 4 cameras in quarter viewports (one composite per frame instead of 4, R-01)",
        objects: 1_000,
        async build(B) {
            const count = this.objects;
            const game = createGame(B, "3d", count + 16);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.6, 0.6, 0.6),
                new B.BrioMaterial("mat_box", { color: "#7aa2c8" }),
            ]);
            game.load(() => {
                const out = [new B.BrioLight("sun", "directional")];
                const eyes = [
                    { x: 0, y: 30, z: 40 },
                    { x: 40, y: 30, z: 0 },
                    { x: 0, y: 30, z: -40 },
                    { x: -40, y: 30, z: 0 },
                ];
                for (let c = 0; c < 4; c++) {
                    out.push(
                        new B.BrioCamera3D(`cam_${c}`, {
                            position: eyes[c],
                            target: { x: 0, y: 0, z: 0 },
                            viewport: new B.BrioViewport(
                                (c % 2) * 0.5,
                                Math.floor(c / 2) * 0.5,
                                0.5,
                                0.5,
                            ),
                            far: 300,
                        }),
                    );
                }
                const side = Math.ceil(Math.sqrt(count));
                for (let i = 0; i < count; i++) {
                    const object = new B.BrioObject3D(`obj_${i}`, "mesh_box", "mat_box");
                    object.transform.position.x = (i % side) - side / 2;
                    object.transform.position.z = Math.floor(i / side) - side / 2;
                    out.push(object);
                }
                return out;
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "meshes-4k-hierarchy": {
        description:
            "4,000 lit cubes in 500 chains of 8 parts; each frame every root turns, so every world matrix changes (WP-08)",
        objects: 4_000,
        async build(B) {
            const count = this.objects;
            const depth = 8;
            const chains = count / depth;
            const game = createGame(B, "3d", count + 16);
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.5, 0.5, 0.5),
                new B.BrioMaterial("mat_box", { color: "#c8a48a" }),
            ]);
            const roots = [];
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 40, z: 60 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        far: 400,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                const side = Math.ceil(Math.sqrt(chains));
                for (let c = 0; c < chains; c++) {
                    const root = new B.BrioObject3D(`obj_${c}_0`, "mesh_box", "mat_box");
                    root.transform.position.x = ((c % side) - side / 2) * 3;
                    root.transform.position.z = (Math.floor(c / side) - side / 2) * 3;
                    out.push(root);
                    roots.push(root.transform.rotation);
                    let parent = root;
                    for (let d = 1; d < depth; d++) {
                        const part = new B.BrioObject3D(`obj_${c}_${d}`, "mesh_box", "mat_box");
                        part.transform.position.y = 0.6;
                        part.transform.rotation.z = 0.15;
                        parent.addChild(part);
                        out.push(part);
                        parent = part;
                    }
                }
                return out;
            });
            await game.ready();
            return {
                game,
                tick() {
                    for (let i = 0; i < roots.length; i++) roots[i].y += 0.01;
                },
            };
        },
    },

    "tilemap-text": {
        description:
            "two scrolling tile maps, 600 sprites over 3 sheets and 200 labels (batching across textures, T-01)",
        objects: 800,
        async build(B) {
            const game = createGame(B, "2d", 1024);
            const sheet = new B.BrioSpriteSheet("sheet_tiles", square(64, "#46603a"), 16, 16, 4, 4);
            const colors = ["#5b7f3a", "#8a6f42", "#4c6f8f"];
            game.preload(() => [
                sheet,
                ...colors.map((color, i) => new B.BrioSprite(`spr_${i}`, square(12, color))),
            ]);
            const movers = [];
            const camera = new B.BrioCamera2D("cam");
            game.load(() => {
                const out = [camera];
                for (let m = 0; m < 2; m++) {
                    const tiles = new Array(400 * 60)
                        .fill(0)
                        .map((_, i) => (i * (m + 7)) % (4 + m * 9));
                    const map = new B.BrioTileMap(`map_${m}`, 16, 16, {
                        columns: 400,
                        rows: 60,
                        tiles,
                    });
                    map.tileset = sheet;
                    const layer = new B.BrioLayer({
                        name: `ground_${m}`,
                        order: m,
                        policy: "dynamic",
                    });
                    layer.scrollFactor = { x: 0.5 + m * 0.5, y: 1 };
                    layer.addTileMap(map);
                    out.push(layer);
                }
                const layer = new B.BrioLayer({ name: "actors", order: 3, policy: "dynamic" });
                out.push(layer);
                for (let i = 0; i < 800; i++) {
                    // Sprites of three textures and labels interleave in draw order
                    const object =
                        i % 4 === 3
                            ? new B.BrioText(`label_${i}`, `HP ${i}`, { size: 12, color: "#fff" })
                            : new B.BrioObject2D(`obj_${i}`, `spr_${i % 3}`);
                    object.transform.position = { x: (i * 37) % 2400, y: (i * 53) % HEIGHT };
                    layer.addObject(object);
                    out.push(object);
                    movers.push(object.transform.position);
                }
                return out;
            });
            await game.ready();
            let t = 0;
            return {
                game,
                tick() {
                    t++;
                    camera.position = { x: (t * 2) % 1100, y: 0 };
                    for (let i = 0; i < movers.length; i++) movers[i].x = (movers[i].x + 1) % 2400;
                },
            };
        },
    },

    "lod-10k": lodScene(true),
    "lod-10k-off": lodScene(false),
    "skinned-16": {
        description:
            "16 skinned characters of 7,680 triangles with 60 bones, each playing its own clip",
        objects: 16,
        async build(B) {
            const count = this.objects;
            const BONES = 60;
            const SIDES = 32;
            const RINGS = 121;
            const game = createGame(B, "3d", 64);
            const skeleton = B.BrioSkeleton.create(
                "skl_worm",
                Array.from({ length: BONES }, (_, i) => ({
                    name: `b${i}`,
                    parent: i > 0 ? `b${i - 1}` : undefined,
                    position: [0, i > 0 ? 0.05 : 0, 0],
                })),
            );
            const skin = B.BrioSkin.fromRestPose("skin_worm", skeleton);
            const vertices = RINGS * SIDES;
            const positions = new Float32Array(vertices * 3);
            const normals = new Float32Array(vertices * 3);
            const joints = new Uint16Array(vertices * 4);
            const weights = new Float32Array(vertices * 4);
            const indices = [];
            for (let r = 0; r < RINGS; r++) {
                const at = (r / (RINGS - 1)) * (BONES - 1);
                const bone = Math.min(BONES - 2, Math.floor(at));
                for (let k = 0; k < SIDES; k++) {
                    const v = r * SIDES + k;
                    const angle = (k / SIDES) * Math.PI * 2;
                    positions.set([Math.cos(angle) * 0.3, at * 0.05, Math.sin(angle) * 0.3], v * 3);
                    normals.set([Math.cos(angle), 0, Math.sin(angle)], v * 3);
                    joints.set([bone, bone + 1, 0, 0], v * 4);
                    weights.set([1 - (at - bone), at - bone, 0, 0], v * 4);
                    if (r + 1 === RINGS) continue;
                    const next = r * SIDES + ((k + 1) % SIDES);
                    indices.push(v, v + SIDES, next, next, v + SIDES, next + SIDES);
                }
            }
            const uvs = new Float32Array(vertices * 2);
            const mesh = new B.BrioMesh(
                "mesh_worm",
                positions,
                normals,
                uvs,
                new Uint16Array(indices),
                joints,
                weights,
            );
            const clip = new B.BrioAnimationClip("sway");
            for (let i = 1; i < BONES; i++) {
                const keys = [-0.02, 0.02, -0.02].flatMap((a) => [0, 0, Math.sin(a), Math.cos(a)]);
                clip.rotation(`b${i}`, [0, 0.8, 1.6], keys);
            }
            game.preload(() => [mesh, new B.BrioMaterial("mat_worm", { color: "#d08a55" })]);
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 4, z: 12 },
                        target: { x: 0, y: 1.5, z: 0 },
                        aspect: WIDTH / HEIGHT,
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                for (let i = 0; i < count; i++) {
                    const pose = new B.BrioPose(skeleton);
                    const object = new B.BrioSkinnedMesh(
                        `worm_${i}`,
                        "mesh_worm",
                        "mat_worm",
                        pose,
                        skin,
                    );
                    object.transform.position = { x: (i % 8) * 1.4 - 4.9, y: 0, z: i < 8 ? 0 : -2 };
                    object.animator = new B.BrioAnimator(object, pose, [clip]);
                    object.animator.speed = 0.8 + i * 0.03;
                    object.animator.play("sway");
                    out.push(object);
                }
                return out;
            });
            await game.ready();
            return { game, tick() {} };
        },
    },

    "post-processed": {
        description:
            "400 lit cubes and 25 lamps through the effect chain (bloom, ACES tone mapping, color grading, vignette)",
        objects: 425,
        async build(B) {
            const game = createGame(B, "3d", this.objects + 16);
            // An identity lookup table, 16 colors per side
            const table = new ImageData(256, 16);
            for (let i = 0; i < 256 * 16; i++) {
                table.data.set([(i % 16) * 17, (i >> 8) * 17, ((i >> 4) % 16) * 17, 255], i * 4);
            }
            const image = new B.BrioTexture("table", await createImageBitmap(table));
            game.preload(() => [
                B.BrioMesh.createBox("mesh_box", 0.8, 0.8, 0.8),
                new B.BrioMaterial("mat_box", { color: "#8aa4c8" }),
                new B.BrioMaterial("mat_lamp", { emissive: "#ffb347", emissiveIntensity: 5 }),
            ]);
            game.load(() => {
                const out = [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 12, z: 18 },
                        target: { x: 0, y: 0, z: 0 },
                        aspect: WIDTH / HEIGHT,
                        toneMapping: "aces",
                        effects: [
                            new B.BrioBloom(),
                            new B.BrioColorGrading({ image }),
                            new B.BrioVignette(),
                        ],
                    }),
                    new B.BrioLight("sun", "directional"),
                ];
                for (let i = 0; i < this.objects; i++) {
                    const lamp = i >= 400;
                    const box = new B.BrioObject3D(
                        `box_${i}`,
                        "mesh_box",
                        lamp ? "mat_lamp" : "mat_box",
                    );
                    const [side, step] = lamp ? [5, 4] : [20, 1];
                    const at = (n) => (n - (side - 1) / 2) * step;
                    const n = lamp ? i - 400 : i;
                    box.transform.position = {
                        x: at(n % side),
                        y: lamp ? 1 : 0,
                        z: at(Math.floor(n / side)),
                    };
                    out.push(box);
                }
                return out;
            });
            await game.ready();
            return { game, tick() {} };
        },
    },
};
