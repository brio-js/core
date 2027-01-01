import type { Page } from "@playwright/test";

/** Frames measured per scenario. */
const FRAMES = 1000;
/** Engine bytes per frame tolerated whatever the scene (number boxing at API boundaries). */
export const FIXED_BUDGET = 512;
/**
 * Extra engine bytes per frame tolerated per added object. Below the 16 bytes of the smallest heap object, so any
 * object, array or closure created per object fails; boxed coordinates of one `drawImage` per tile map chunk
 * (about 1 byte per map per frame) pass.
 */
export const PER_OBJECT_BUDGET = 4;

export type Scenario =
    | "sprites2d"
    | "mixed2d"
    | "shaded2d"
    | "lights2d"
    | "collisions"
    | "text"
    | "widgets"
    | "tilemap"
    | "boxes3d"
    | "scaled3d"
    | "effects3d"
    | "shadows3d"
    | "lampshadows3d"
    | "instances3d"
    | "skinned3d"
    | "morphs3d"
    | "levels3d"
    | "props3d"
    | "physics"
    | "ground3d"
    | "particles"
    | "particles3d";

/**
 * Bytes per frame that engine code allocates in `scenario` with `count` objects.
 *
 * @param page Playwright page
 * @param scenario What the game does
 * @param count Number of objects
 * @param backend Backend the 3D scenarios and `mixed2d` must run on
 */
export async function engineBytesPerFrame(
    page: Page,
    scenario: Scenario,
    count: number,
    backend: "webgl2" | "webgpu" = "webgl2",
): Promise<number> {
    await page.goto("/e2e/pages/blank.html");
    await page.evaluate(
        async ({ scenario, count, backend }) => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
            // Boxes with a shadow-casting sun, half of them outside the view: they still reach the shadow map
            const shadows = scenario === "shadows3d" || scenario === "lampshadows3d";
            // The same with cascades, a lamp and a spot with shadows among the boxes, of which some are bent by a shader and
            // others cut out by a texture (R-07)
            const shadowMaps = scenario === "lampshadows3d";
            // One instanced mesh (34 instances, 2 grid cells) per object, all under a parent that moves every frame,
            // seen by a panning camera: every set is rebuilt, culled cell by cell and packed again (R-08 slice 4)
            const instanced = scenario === "instances3d";
            // Skinned characters with their own pose, animated by a clip and seen by a shadow-casting sun
            // Characters whose clip moves a morph target too (A-06)
            const morphing = scenario === "morphs3d";
            const skinned = scenario === "skinned3d" || morphing;
            // Objects that change their level of detail, pass their cull distance and leave the sectors in sight while the
            // camera moves (R-09, R-10)
            const levels = scenario === "levels3d";
            // Sprites of three images and labels in turn, over a turning raster plane: batches of many textures (T-01);
            // "shaded2d" gives them custom shaders, a grid and an influence
            const shaded = scenario === "shaded2d";
            // "lights2d" puts moving lamps between them, and a normal map on one of the images (T-04)
            const lamps = scenario === "lights2d";
            const mixed = scenario === "mixed2d" || shaded || lamps;
            // Turning billboards between two 2D layers, in the pixels of a moving 2D camera (T-07)
            const props = scenario === "props3d";
            // Balls and turned capsules that roll in a valley of triangles, a capsule character and queries (P-04)
            const ground = scenario === "ground3d";
            // Emitters on moving objects, seen by a panning camera (T-03)
            const sparks = scenario === "particles3d";
            // Every effect on the camera, at half resolution (R-06)
            const glow = scenario === "effects3d";
            const is3D =
                props ||
                sparks ||
                scenario === "boxes3d" ||
                scenario === "scaled3d" ||
                glow ||
                shadows ||
                instanced ||
                skinned ||
                levels ||
                ground;
            const svg = (w: number, h: number) =>
                "data:image/svg+xml," +
                encodeURIComponent(
                    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="red"/></svg>`,
                );
            // The software GPU of CI fills pixels slowly, and only the garbage of the engine is measured: 3D scenes, which
            // show the same on a smaller canvas, and the 2D ones with the most fragments use one. The camera of "props3d"
            // works in pixels, so it keeps its size
            const tiny = (is3D && !props) || mixed || scenario === "particles";
            const game = new B.BrioGame({
                width: tiny ? 160 : 640,
                height: tiny ? 90 : 360,
                container: window.__must(
                    document.getElementById("game"),
                    'document.getElementById("game")',
                ),
                dimension: props ? "hybrid" : is3D ? "3d" : "2d",
                pixelRatio: 1,
                pauseWhenHidden: false,
            });
            // Passes drawn into a smaller image and enlarged (Q-01), lit by an environment that is also the sky (R-05)
            if (scenario === "scaled3d" || glow) game.rendering.renderScale = 0.5;
            const box = B.BrioMesh.createBox("box");
            const bent = new B.BrioMesh(
                "box",
                box.positions,
                box.normals,
                box.uvs,
                box.indices,
                Uint16Array.from({ length: box.vertexCount * 4 }, (_, i) => (i % 4 === 1 ? 1 : 0)),
                Float32Array.from({ length: box.vertexCount * 4 }, (_, i) => (i % 4 < 2 ? 0.5 : 0)),
            );
            const skeleton = B.BrioSkeleton.create("s", [
                { name: "root" },
                { name: "tip", parent: "root", position: [0, 0.5, 0] },
                { name: "box:grow", parent: "root" },
            ]);
            const skin = B.BrioSkin.fromRestPose("skin", skeleton);
            if (morphing) {
                const large = B.BrioMesh.createBox("large", 2, 2, 2);
                bent.setMorphTargets([bent.morphTargetTo("grow", large)]);
            }
            const sway = new B.BrioAnimationClip("sway").rotation(
                "tip",
                [0, 1, 2],
                [0, 0, 0, 1, 0, 0, 0.38268, 0.92388, 0, 0, 0, 1],
            );
            if (morphing) sway.morph("box:grow", [0, 1, 2], [0, 1, 0]);
            // Root motion there and back, mixed with the sway in a blend space (A-05). Posed in every frame: with an
            // `updateRate` the JIT sees half the calls and would need a longer warm-up
            const step = new B.BrioAnimationClip("step")
                .translation("root", [0, 0.5, 1], [0, 0, 0, 0, 0, 0.1, 0, 0, 0])
                .rotation("root", [0, 0.5, 1], [0, 0, 0, 1, 0, 0.1, 0, 0.995, 0, 0, 0, 1]);
            const character = (name: string) => {
                const object = new B.BrioSkinnedMesh(
                    name,
                    "box",
                    "mat",
                    new B.BrioPose(skeleton),
                    skin,
                );
                const animator = new B.BrioAnimator(object, object.pose, [sway, step]);
                object.animator = animator;
                if (morphing) animator.bindMorph(object, 2, "grow");
                animator.addBlendSpace("mix", [
                    { clip: "sway", at: [0, 0] },
                    { clip: "step", at: [1, 0] },
                    { clip: "step", at: [0, 1] },
                ]);
                animator.setRootMotion({ bone: "root", turn: true }).play("mix");
                animator.setBlend("mix", 0.3, 0.3);
                // High enough to pose every frame
                animator.updateRates = [{ below: 2, rate: 1000 }];
                return object;
            };
            const sheet = new B.BrioSpriteSheet("sht", svg(64, 16), 16, 16, 4, 1);
            game.preload(() =>
                is3D
                    ? [
                          skinned ? bent : B.BrioMesh.createBox("box"),
                          B.BrioMesh.createBox("far"),
                          new B.BrioMaterial("mat", { color: "#f80" }),
                          ...(shadowMaps
                              ? [
                                    new B.BrioShader("shd", {
                                        glsl: {
                                            vertex: "uniform float uLean; void vertex(inout vec3 p, inout vec3 n) { p.x += p.y * uLean * sin(TIME); }",
                                        },
                                        wgsl: {
                                            vertex: "struct BrioParameters { uLean: f32 }; fn vertex(p: ptr<function, vec3f>, n: ptr<function, vec3f>) { (*p).x += (*p).y * parameters.uLean * sin(TIME); }",
                                        },
                                    }),
                                    new B.BrioMaterial("mat_bent", {
                                        shader: "shd",
                                        parameters: { uLean: 0.3 },
                                    }),
                                    new B.BrioMaterial("mat_cut", {
                                        texture: new B.BrioTexture(svg(16, 16)),
                                        alphaCutoff: 0.5,
                                    }),
                                ]
                              : []),
                          ...(props || sparks ? [new B.BrioSprite("spr", svg(16, 16))] : []),
                      ]
                    : [
                          new B.BrioSprite("spr", svg(16, 16)),
                          Object.assign(new B.BrioSprite("spr1", svg(16, 12)), {
                              normalMap: lamps ? new B.BrioTexture(svg(16, 12)) : undefined,
                          }),
                          new B.BrioSprite("spr2", svg(12, 16)),
                          sheet,
                          new B.BrioShader("shd2d", {
                              domain: "canvas",
                              glsl: {
                                  vertex: "#include <brio/sway>\nuniform float uWind; void vertex(inout vec2 c) { c = brio_sway(c, uWind); }",
                                  fragment:
                                      "uniform vec3 uTint; uniform float uMix; void fragment(inout vec4 c) { c.rgb = mix(c.rgb, uTint, uMix * abs(sin(TIME))); }",
                              },
                              wgsl: {
                                  vertex: "#include <brio/sway>\nstruct BrioParameters { uWind: f32 }; fn vertex(c: ptr<function, vec2f>) { *c = brio_sway(*c, parameters.uWind); }",
                                  fragment:
                                      "struct BrioParameters { uTint: vec3f, uMix: f32 }; fn fragment(c: ptr<function, vec4f>) { *c = vec4f(mix((*c).rgb, parameters.uTint, parameters.uMix * abs(sin(TIME))), (*c).a); }",
                              },
                          }),
                          new B.BrioMaterial("mat1", {
                              shader: "shd2d",
                              parameters: { uTint: "#0af", uMix: 0.5 },
                          }),
                          new B.BrioMaterial("mat2", {
                              shader: "shd2d",
                              parameters: { uTint: [1, 0, 1], uMix: 0.25 },
                          }),
                      ],
            );
            const lod = new B.BrioLOD([
                { mesh: "box", screenSize: 0.06 },
                { mesh: "far", screenSize: 0 },
            ]);
            const moving: (
                | InstanceType<typeof B.BrioObject2D>
                | InstanceType<typeof B.BrioObject3D>
            )[] = [];
            // A character that walks back and forth over the floor and a one-way ledge (P-03)
            const hero = new B.BrioObject2D("hero");
            const climber = new B.BrioObject3D("climber");
            const valley = (): InstanceType<typeof B.BrioObject3D> => {
                const cells = 40;
                const at = (i: number) => (i - cells / 2) * 1.5;
                const height = (x: number, z: number) =>
                    (x * x + z * z) / 90 + 0.3 * Math.sin(x) * Math.cos(z);
                const positions: number[] = [];
                const indices: number[] = [];
                for (let i = 0; i <= cells; i++) {
                    for (let j = 0; j <= cells; j++) {
                        positions.push(at(j), height(at(j), at(i)), at(i));
                        if (i === cells || j === cells) continue;
                        const a = i * (cells + 1) + j;
                        indices.push(a, a + cells + 1, a + 1, a + 1, a + cells + 1, a + cells + 2);
                    }
                }
                const object = new B.BrioObject3D("valley");
                object.addMeshCollider(new B.BrioCollisionMesh("valley", positions, indices));
                object.transform.position = { x: 0, y: -2, z: 0 };
                return object;
            };
            let floor: InstanceType<typeof B.BrioRasterPlane> | undefined;
            let pan: InstanceType<typeof B.BrioCamera3D> | undefined;
            let view2D: InstanceType<typeof B.BrioCamera2D> | undefined;
            let field: InstanceType<typeof B.BrioObject3D> | undefined;
            game.load(() => {
                const out: unknown[] = [];
                if (instanced) {
                    pan = new B.BrioCamera3D("cam", { position: { x: 0, y: 12, z: 10 } });
                    field = new B.BrioObject3D("field");
                    const m = new Float32Array(16);
                    m[0] = m[5] = m[10] = m[15] = 1;
                    for (let k = 0; k < count; k++) {
                        const set = new B.BrioInstancedMesh(`set${k}`, "box", "mat", 34);
                        set.castShadow = true;
                        for (let i = 0; i < set.capacity; i++) {
                            m[12] = i * 1.5 - 25;
                            m[14] = -k * 2;
                            set.setMatrixAt(i, m);
                        }
                        field.addChild(set);
                    }
                    const sun = new B.BrioLight("sun", "directional", {
                        direction: { x: 0.3, y: -0.6, z: -1 },
                        castShadow: true,
                        shadow: { size: 8, distance: 30, resolution: 256 },
                    });
                    return [pan, sun, field] as never[];
                }
                const ui = new B.BrioLayer({
                    name: "objects",
                    order: 1,
                    policy: "dynamic",
                    // Moving objects change their order all the time (T-02)
                    ySort: mixed,
                });
                out.push(ui);
                if (mixed) {
                    floor = new B.BrioRasterPlane("floor", new B.BrioSprite("spr3", svg(64, 64)), {
                        projection: "perspective",
                    });
                    floor.rect = { x: 0, y: 0.5, width: 1, height: 0.5 };
                    ui.addPlane(floor);
                }
                for (let i = 0; i < count; i++) {
                    if (is3D) {
                        if (i === 0) {
                            const cam = new B.BrioCamera3D("cam", {
                                position: { x: 0, y: 5, z: 30 },
                            });
                            if (scenario === "scaled3d") {
                                cam.environment = cam.sky = B.BrioEnvironment.studio("env");
                            }
                            if (glow) {
                                const table = new B.BrioTexture(svg(256, 16));
                                cam.toneMapping = "aces";
                                cam.effects = [
                                    new B.BrioBloom({ threshold: 0.5 }),
                                    new B.BrioColorGrading({ image: table, strength: 0.3 }),
                                    new B.BrioVignette({ color: "#102030" }),
                                    new B.BrioPixelate(),
                                ];
                            }
                            if (props) {
                                view2D = new B.BrioCamera2D("cam2d");
                                cam.pixelCamera = view2D;
                                cam.layerOrder = 2;
                                const front = new B.BrioLayer({ name: "front", order: 3 });
                                ui.addObject(new B.BrioObject2D("below", "spr"));
                                front.addObject(new B.BrioObject2D("above", "spr"));
                                out.push(view2D, front);
                            }
                            if (levels) {
                                pan = cam;
                                // The camera passes in and out of the only volume
                                game.sectors
                                    .define("near", {
                                        volume: { center: { x: 0, y: 5, z: 30 }, radius: 9 },
                                    })
                                    .define("far");
                                game.rendering.layerCullDistances = [90.5, 40.5, 35.5];
                                // More lights than a pass holds: each view and each object chooses its own (R-12)
                                for (let l = 0; l < 80; l++) {
                                    out.push(
                                        new B.BrioLight(`lamp${l}`, l % 4 ? "point" : "spot", {
                                            position: { x: (l % 10) * 4.5 - 20, y: 6, z: l - 40 },
                                            range: l % 3 ? 14.5 : 0,
                                        }),
                                    );
                                }
                            }
                            out.push(cam);
                            out.push(
                                new B.BrioLight("sun", "directional", {
                                    castShadow: shadows || skinned,
                                    shadow: {
                                        size: 100,
                                        distance: 200,
                                        ...(shadowMaps ? { cascades: 3, resolution: 512 } : {}),
                                    },
                                }),
                            );
                            if (shadowMaps) {
                                const shadow = { resolution: 256, distance: 40 };
                                out.push(
                                    new B.BrioLight("lamp", "point", { castShadow: true, shadow }),
                                    new B.BrioLight("spot", "spot", {
                                        position: { x: 0, y: 9, z: 0 },
                                        castShadow: true,
                                        shadow,
                                    }),
                                );
                            }
                        }
                        const cube = skinned
                            ? character(`b${i}`)
                            : props
                              ? new B.BrioSprite3D(`b${i}`, "spr", {
                                    billboard: (["none", "spherical", "cylindrical"] as const)[
                                        i % 3
                                    ],
                                    pixelsPerUnit: 1,
                                    lit: i % 2 === 0,
                                })
                              : new B.BrioObject3D(
                                    `b${i}`,
                                    "box",
                                    shadowMaps ? ["mat", "mat_bent", "mat_cut"][i % 3] : "mat",
                                );
                        if (levels) {
                            cube.lod = lod;
                            if (i % 3 === 0) cube.cullDistance = 40;
                            cube.sector = i % 2 === 0 ? "near" : "far";
                            // One layer, or one of two combinations in turn
                            cube.renderLayers = i % 4 === 0 ? 1 : i % 8 === 2 ? 3 : 5;
                            // Lights that turn with their object
                            if (i % 10 === 0) {
                                cube.addLight(
                                    new B.BrioLight(`own${i}`, "spot", {
                                        position: { x: 0.5, y: 0.5, z: 0 },
                                        range: 5.5,
                                    }),
                                );
                            }
                        }
                        cube.transform.position.x =
                            (i % 20) - 10 + (shadows && i % 2 === 0 ? 60 : 0);
                        cube.transform.position.z = -Math.floor(i / 20) * 2;
                        if (ground) {
                            const round = i % 2 === 0;
                            cube.addCollider3D(
                                round ? "sphere" : "capsule",
                                "solid",
                                { x: -0.3, y: round ? -0.3 : -0.5, z: -0.3 },
                                { x: 0.6, y: 1, z: 0.6 },
                            );
                            if (!round) window.__must(cube.collision, "collision").oriented = true;
                            cube.transform.position.y = 4.5;
                            cube.body = new B.BrioRigidBody({
                                gravity: { x: 0, y: -9.5, z: 0 },
                                restitution: 0.3,
                                friction: 0.2,
                            });
                        }
                        out.push(cube);
                        moving.push(cube);
                    } else if (scenario === "particles") {
                        // Emitters that move, each with a steady stream of births and deaths (T-03)
                        const emitter = new B.BrioParticleEmitter2D(`e${i}`, {
                            sprite: "spr",
                            capacity: 64,
                            rate: 30,
                            lifetime: [0.5, 1.5],
                            speed: [10, 60],
                            size: 4,
                            gravity: { x: 0, y: 80 },
                            drag: 0.5,
                            sizeOverLife: [1, 0.2],
                            colorOverLife: ["#fff", "#f40"],
                            opacityOverLife: [1, 0],
                            spin: [-2, 2],
                            blend: i % 2 ? "additive" : "normal",
                            space: i % 3 ? "world" : "local",
                        });
                        emitter.transform.position = { x: (i * 37) % 150, y: (i * 53) % 80 };
                        ui.addObject(emitter);
                        out.push(emitter);
                        moving.push(emitter);
                    } else if (sparks) {
                        const emitter = new B.BrioParticleEmitter3D(`e${i}`, {
                            sprite: "spr",
                            capacity: 64,
                            rate: 30,
                            lifetime: [0.5, 1.5],
                            speed: [0.2, 1],
                            size: 0.05,
                            gravity: { x: 0, y: -1, z: 0 },
                            drag: 0.5,
                            shape: { type: "cone", radius: 0.1, angle: 1 },
                            sizeOverLife: [1, 0.2],
                            colorOverLife: ["#fff", "#f40"],
                            opacityOverLife: [1, 0],
                            spin: [-2, 2],
                            blend: i % 2 ? "additive" : "normal",
                            space: i % 3 ? "world" : "local",
                        });
                        const cart = new B.BrioObject3D(`o${i}`, "");
                        cart.addChild(emitter);
                        cart.transform.position = { x: (i % 10) - 5, y: 0, z: -(i % 7) };
                        out.push(cart);
                        moving.push(cart);
                    } else if (scenario === "tilemap") {
                        const map = new B.BrioTileMap(
                            `map${i}`,
                            16,
                            16,
                            Array.from({ length: 4 }, (_, r) =>
                                Array.from({ length: 4 }, (_, c) => ((r + c) % 4) + 1),
                            ),
                        );
                        map.tileset = sheet;
                        map.position = { x: (i * 70) % 600, y: Math.floor(i / 9) * 70 };
                        ui.addTileMap(map);
                        out.push(map);
                    } else if (scenario !== "widgets") {
                        const object =
                            scenario === "text" || (mixed && i % 4 === 3)
                                ? new B.BrioText(`t${i}`, `Label ${i}`, { strokeWidth: 2 })
                                : lamps && i % 8 === 4
                                  ? new B.BrioLight2D(`l${i}`, { color: "#ffb060", range: 40 })
                                  : new B.BrioObject2D(
                                        `o${i}`,
                                        mixed && i % 4 > 0 ? `spr${i % 4}` : "spr",
                                    );
                        object.transform.position = { x: (i * 37) % 600, y: (i * 53) % 340 };
                        // Two materials between plain sprites and texts: every sprite is a batch
                        if (mixed && i % 3 === 0) object.tint = "#ff8040";
                        if (mixed && i % 5 === 0) object.blendMode = "additive";
                        if (shaded && i % 4 > 0) {
                            object.material = `mat${1 + (i % 2)}`;
                            object.meshSprite = { columns: 1, rows: 1 + (i % 4) };
                            // More than a frame can take: they are sorted by distance (T-05)
                            game.interaction.add(object, { radius: 30 });
                        }
                        if (scenario === "collisions") {
                            B.BrioCollision.addRectangle({
                                object,
                                colliderType: "trigger",
                                pos: { x: 0, y: 0 },
                                size: { x: 16, y: 16 },
                            });
                            object.onCollisionStay(() => {});
                        } else if (scenario === "physics") {
                            // Bodies that fall, land on each other and on the floor: every frame integrates and
                            // separates solid pairs (P-01)
                            B.BrioCollision.addRectangle({
                                object,
                                colliderType: "solid",
                                pos: { x: 0, y: 0 },
                                size: { x: 16, y: 16 },
                            });
                            object.body = new B.BrioRigidBody({
                                gravity: { x: 0, y: 600, z: 0 },
                                restitution: 0.2,
                            });
                        }
                        ui.addObject(object);
                        out.push(object);
                        moving.push(object);
                    }
                }
                if (ground) {
                    climber.addCollider3D(
                        "capsule",
                        "solid",
                        { x: -0.3, y: 0, z: -0.3 },
                        { x: 0.6, y: 1.7, z: 0.6 },
                    );
                    climber.transform.position = { x: 0.5, y: 2.5, z: 12.5 };
                    out.push(valley(), climber);
                }
                if (scenario === "physics") {
                    const floor = new B.BrioObject2D("floor");
                    B.BrioCollision.addRectangle({
                        object: floor,
                        colliderType: "solid",
                        pos: { x: 0, y: 0 },
                        size: { x: 640, y: 20 },
                    });
                    floor.transform.position = { x: 0, y: 340 };
                    ui.addObject(floor);
                    out.push(floor);
                    const ledge = new B.BrioObject2D("ledge");
                    B.BrioCollision.addRectangle({
                        object: ledge,
                        colliderType: "solid",
                        pos: { x: 0, y: 0 },
                        size: { x: 40, y: 6 },
                    });
                    window.__must(ledge.collision, "ledge.collision").oneWay = true;
                    ledge.transform.position = { x: 300, y: 320 };
                    B.BrioCollision.addRectangle({
                        object: hero,
                        colliderType: "solid",
                        pos: { x: 0, y: 0 },
                        size: { x: 10, y: 18 },
                    });
                    hero.transform.position = { x: 250.5, y: 300.25 };
                    ui.addObject(ledge);
                    ui.addObject(hero);
                    out.push(ledge, hero);
                }
                return out as never[];
            });
            await game.ready();
            // A HUD of bars that all change in every frame, in nested containers: each frame places them again (U-02)
            const bars: InstanceType<typeof B.BrioUIProgressBar>[] = [];
            if (scenario === "widgets") {
                for (let i = 0; i < count; i++)
                    bars.push(new B.BrioUIProgressBar({ width: 40, height: 6, max: 100 }));
                new B.BrioUICanvas(game, { padding: 4 }).add(
                    new B.BrioUIPanel({}, [
                        new B.BrioUIGroup({ layout: "grid", columns: 10, gap: 2 }, bars),
                    ]),
                );
            }
            const actual = game.renderBackend?.backendType;
            if ((is3D || mixed) && actual !== backend)
                throw new Error(`runs on ${actual}, not ${backend}`);
            const body = new B.BrioCharacterBody2D(hero, game.physics, { stepHeight: 4 });
            let frame = 0;
            const walk = () => {
                body.velocity.x = frame++ % 240 < 120 ? 90 : -90;
                body.velocity.y += 600 / 60;
                if (body.isOnFloor && frame % 90 === 0) body.velocity.y = -200;
                body.moveAndSlide(1 / 60);
            };
            // Queries every frame (P-02): their records and lists are reused after the first frames
            const origin = { x: 0, y: 170 };
            const right = { x: 1, y: 0 };
            const down = { x: 0, y: 1 };
            const query = () => {
                const physics = game.physics;
                physics.raycast2D(origin, right);
                physics.raycastAll2D(origin, right, 640);
                physics.overlapCircle2D(origin, 120);
                physics.circleCast2D(origin, 8, down, 300);
                physics.rectCast2D(origin, { x: 16, y: 16 }, right, 640);
            };
            const legs = new B.BrioCharacterBody3D(climber, game.physics, { stepHeight: 0.3 });
            const above = { x: 0.5, y: 9.5, z: 12.5 };
            const under = { x: 0.1, y: -1, z: 0.1 };
            const head = { x: 0.5, y: 8.5, z: 12.5 };
            const climb = () => {
                legs.velocity.x = frame++ % 240 < 120 ? 3.5 : -3.5;
                legs.velocity.y = (legs.isOnFloor ? 0 : legs.velocity.y) - 9.5 / 60;
                legs.moveAndSlide(1 / 60);
                const physics = game.physics;
                physics.raycast3D(above, under);
                physics.sphereCast3D(above, 0.5, under, 50);
                physics.capsuleCast3D(above, head, 0.5, under, 50);
                physics.overlapSphere3D(above, 9);
            };
            const move = () => {
                if (ground) climb();
                if (pan) {
                    const x = Math.sin(frame++ * 0.02) * 30;
                    if (levels) pan.position.z = 30 + x * 0.5;
                    else {
                        pan.position.x = x;
                        pan.target.x = x;
                    }
                }
                if (floor) floor.angle += 0.01;
                if (view2D) {
                    view2D.position.x = Math.sin(frame++ * 0.02) * 30;
                    view2D.rotation = Math.sin(frame * 0.01) * 0.2;
                }
                if (field) field.transform.position.y = Math.sin(frame * 0.05) * 0.1;
                for (let i = 0; i < moving.length; i++) {
                    const t = moving[i].transform;
                    // Keep one loop over both kinds: with a loop per kind, V8 stopped inlining the 3D rotation getter
                    // into this test code and its boxed return values counted as engine garbage (about 400 B per frame)
                    if (is3D) {
                        if (typeof t.rotation !== "number") t.rotation.y += 0.01;
                    } else if (scenario !== "physics") t.position.x = (t.position.x + 1) % 600;
                }
                if (scenario === "physics") {
                    query();
                    walk();
                }
            };
            // Not in move(): with more code there, V8 stops inlining the rotation getter of the 3D scenarios
            const fillBars = () => {
                frame++;
                for (let i = 0; i < bars.length; i++) {
                    bars[i].value = (frame + i) % 100;
                    bars[i].height = 6 + (frame % 3);
                }
            };
            const change = scenario === "widgets" ? fillBars : move;
            window.__run = (n) => {
                for (let i = 0; i < n; i++) {
                    change();
                    game.step(1 / 60);
                }
            };
            // The character body and the shadow map setup (light matrices) run once per frame, not once per object,
            // so the JIT reaches its optimizing tier (where their fractional numbers stop being boxed) later than the
            // per-object paths: warm them up longer. The instanced scene rebuilds every set each frame, so its frames
            // are costly: a shorter warm-up keeps it inside the test timeout on CI runners
            // With 300 frames the getters of 100 boxes were still boxing when the measurement began (500 B per frame,
            // against 105 B once compiled)
            window.__must(
                window.__run,
                "window.__run",
            )(
                scenario === "physics" ||
                    ground ||
                    shadows ||
                    skinned ||
                    levels ||
                    props ||
                    mixed ||
                    glow
                    ? 2400
                    : 1200,
            );
        },
        { scenario, count, backend },
    );

    const cdp = await page.context().newCDPSession(page);
    await cdp.send("HeapProfiler.enable");
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.startSampling", {
        samplingInterval: 64,
        includeObjectsCollectedByMajorGC: true,
        includeObjectsCollectedByMinorGC: true,
    });
    await page.evaluate((frames) => window.__must(window.__run, "window.__run")(frames), FRAMES);
    const { profile } = await cdp.send("HeapProfiler.stopSampling");

    interface Node {
        callFrame: { url: string };
        selfSize: number;
        children: Node[];
    }
    let bytes = 0;
    const visit = (node: Node): void => {
        if (node.callFrame.url.includes("/dist/")) bytes += node.selfSize;
        for (const child of node.children) visit(child);
    };
    visit(profile.head);
    return bytes / FRAMES;
}
