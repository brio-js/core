// The maps of a material (R-03), each against a material without maps that must look the same.
import * as B from "/dist/index.js";

/** A 4x4 image of one color. */
async function solid(color) {
    const canvas = new OffscreenCanvas(4, 4);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 4, 4);
    return new B.BrioTexture(color, await createImageBitmap(canvas, { premultiplyAlpha: "none" }));
}

/** A square that faces +Z, with V down like the images of glTF. */
function square() {
    return new B.BrioMesh(
        "mesh_square",
        new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]),
        new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
        new Float32Array([0, 1, 1, 1, 1, 0, 0, 0]),
        new Uint16Array([0, 1, 2, 0, 2, 3]),
    );
}

/** Draws the square with `material` on `backend` and returns the color of its center. */
async function colorOf(backend, material, light, more) {
    const container = document.createElement("div");
    document.body.append(container);
    const game = new B.BrioGame({
        width: 32,
        height: 32,
        container,
        dimension: "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
    });
    const square1 = new B.BrioObject3D("square", "mesh_square", "mat");
    game.preload(() => [
        square(),
        new B.BrioMaterial("mat", material),
        new B.BrioMaterial("mat_back", { shading: "unlit", color: "#0000ff" }),
    ]);
    game.load(() => [
        new B.BrioCamera3D("cam", {
            position: { x: 0, y: 0, z: 3 },
            target: { x: 0, y: 0, z: 0 },
            clearColor: "#0000ff",
        }),
        new B.BrioLight("light", light.type ?? "directional", { intensity: 1, ...light }),
        square1,
        ...(more?.() ?? []),
    ]);
    await game.ready();
    const actual = game.renderBackend?.backendType;
    if (actual !== backend) throw new Error(`expected ${backend}, the game runs on ${actual}`);
    game.renderFrame();
    const color = [...game.canvas.getContext("2d").getImageData(16, 16, 1, 1).data.slice(0, 3)];
    game.end?.();
    container.remove();
    return color;
}

/** Pairs of colors by name: with the map, and what it must look like. */
export async function measure(backend) {
    const ahead = { direction: { x: 0, y: 0, z: -1 } };
    const fromRight = { direction: { x: -1, y: 0, z: -1 } };
    const fromAbove = { direction: { x: 0, y: -1, z: -1 } };
    const gray = { color: "#808080", shading: "lambert" };
    const draw = (material, light, more) => colorOf(backend, material, light, more);
    const half = Math.SQRT1_2 * 127.5 + 127.5;
    const right = await solid(`rgb(${half}, 128, ${half})`);
    const up = await solid(`rgb(128, ${half}, ${half})`);
    const black = await solid("#000000");
    const red = await solid("rgba(255, 0, 0, 0.5)");
    const shiny = { color: "#c0a060", shading: "standard" };
    return {
        // A relief that leans 45 degrees to a light at 45 degrees takes it like a surface that faces the light
        right: [await draw({ ...gray, normalMap: right }, fromRight), await draw(gray, ahead)],
        up: [await draw({ ...gray, normalMap: up }, fromAbove), await draw(gray, ahead)],
        flat: [
            await draw({ ...gray, normalMap: right, normalScale: 0 }, fromRight),
            await draw(gray, fromRight),
        ],
        occlusion: [
            await draw(
                { ...gray, occlusionMap: black, occlusionStrength: 0.5 },
                { type: "ambient" },
            ),
            await draw(gray, { type: "ambient", intensity: 0.5 }),
        ],
        // Occlusion holds back the ambient light only
        direct: [await draw({ ...gray, occlusionMap: black }, ahead), await draw(gray, ahead)],
        surface: [
            await draw(
                {
                    ...shiny,
                    roughness: 1,
                    metalness: 1,
                    metallicRoughnessMap: await solid("rgb(255, 128, 51)"),
                },
                ahead,
            ),
            await draw({ ...shiny, roughness: 128 / 255, metalness: 0.2 }, ahead),
        ],
        emissive: [
            await draw({ color: "#000000", emissiveMap: await solid("#804020") }, ahead),
            [0x80, 0x40, 0x20],
        ],
        blend: [
            await draw({ shading: "unlit", texture: red, alphaMode: "blend" }, ahead),
            await draw({ shading: "unlit", color: "#ff0000", opacity: 128 / 255 }, ahead),
        ],
        // Drawn after what is behind it, although it was added first
        order: [
            await draw({ shading: "unlit", texture: red, alphaMode: "blend" }, ahead, () => {
                const back = new B.BrioObject3D("back", "mesh_square", "mat_back");
                back.transform.position = { x: 0, y: 0, z: -1 };
                return [back];
            }),
            await draw({ shading: "unlit", color: "#ff0000", opacity: 128 / 255 }, ahead),
        ],
        opaque: [await draw({ shading: "unlit", texture: red }, ahead), [255, 0, 0]],
    };
}
