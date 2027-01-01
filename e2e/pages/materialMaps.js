// The maps of a material (R-03), each against a material without maps that must look the same.
import * as B from "/dist/index.js";

const HALF = Math.SQRT1_2 * 127.5 + 127.5;
/** Colors of a normal map that lean 45 degrees to the right of the image, and up. */
const NORMAL_RIGHT = `rgb(${HALF}, 128, ${HALF})`;
const NORMAL_UP = `rgb(128, ${HALF}, ${HALF})`;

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

/** An image whose left half is `left` and whose right half is `right`, without a blend between them. */
async function halves(left, right) {
    const canvas = new OffscreenCanvas(8, 8);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = left;
    ctx.fillRect(0, 0, 4, 8);
    ctx.fillStyle = right;
    ctx.fillRect(4, 0, 4, 8);
    const texture = new B.BrioTexture(
        left + right,
        await createImageBitmap(canvas, { premultiplyAlpha: "none" }),
    );
    return Object.assign(texture, { filter: "nearest" });
}

/**
 * Draws the square with `material` on `backend` and returns the color of its center, with its alpha. `shape` changes the mesh and the object
 * before.
 */
async function colorOf(backend, material, light, more, shape) {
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
    const mesh = square();
    shape?.(mesh, square1);
    game.preload(() => [
        mesh,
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
    const color = [...game.canvas.getContext("2d").getImageData(16, 16, 1, 1).data];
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
    const draw = (material, light, more, shape) => colorOf(backend, material, light, more, shape);
    const leaning = { ...gray, normalMap: await solid(NORMAL_RIGHT) };
    const rising = { ...gray, normalMap: await solid(NORMAL_UP) };
    const tangents = (change) => (mesh, object) => {
        mesh.computeTangents();
        change?.(mesh, object);
    };
    /** With the tangents of the mesh, a relief takes the light that it takes with the frame of the pixels. */
    const sameRelief = async (change) => {
        const pairs = [];
        for (const [material, light] of [
            [leaning, fromRight],
            [rising, fromAbove],
        ]) {
            const look = { ...material, doubleSided: true };
            pairs.push([
                await draw(look, light, undefined, tangents(change)),
                await draw(look, light, undefined, change),
            ]);
        }
        return [pairs.flatMap(([mine]) => mine), pairs.flatMap(([, pixels]) => pixels)];
    };
    /** A map whose left half, which the first texture coordinates show, would look different. */
    const second = async (map, left, right, rest, light = ahead) => [
        await draw(
            { ...rest, [map]: await halves(left, right), uvs2Maps: [map] },
            light,
            undefined,
            (mesh) => {
                // Inside each half, and not one point of it: the frame of a relief comes from how they change
                mesh.setUVs2(mesh.uvs.map((value) => 0.6 + value * 0.3));
                mesh.uvs.set(mesh.uvs.map((value) => 0.1 + value * 0.3));
            },
        ),
        await draw({ ...rest, [map]: await halves(right, right) }, light),
    ];
    const right = await solid(NORMAL_RIGHT);
    const up = await solid(NORMAL_UP);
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
            [0x80, 0x40, 0x20, 255],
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
        opaque: [await draw({ shading: "unlit", texture: red }, ahead), [255, 0, 0, 255]],
        tangents: await sameRelief(),
        tangentsMirrored: await sameRelief((_, object) => {
            object.transform.scale = { x: -1, y: 1, z: 1 };
        }),
        tangentsLarge: await sameRelief((_, object) => {
            object.transform.scale = { x: 3, y: 3, z: 2 };
        }),
        tangentsBehind: await sameRelief((_, object) => {
            object.transform.rotation = { x: 0, y: Math.PI, z: 0 };
        }),
        tangentsMirroredImage: await sameRelief((mesh) => {
            for (let i = 0; i < 8; i += 2) mesh.uvs[i] = 1 - mesh.uvs[i];
            mesh.markAttributeDirty("uvs");
            if (mesh.tangents) mesh.computeTangents();
        }),
        // The tangents say that the image runs upward, whatever its coordinates do
        tangentsTurned: [
            await draw(leaning, fromAbove, undefined, (mesh) =>
                mesh.setTangents(
                    new Float32Array(16).map((_, i) => (i % 4 === 1 || i % 4 === 3 ? 1 : 0)),
                ),
            ),
            await draw(gray, ahead),
        ],
        uvs2Texture: await second("texture", "#00ff00", "#ff8040", { shading: "unlit" }),
        uvs2Normal: await second("normalMap", "#8080ff", NORMAL_RIGHT, gray, fromRight),
        uvs2Surface: await second("metallicRoughnessMap", "#ff00ff", "#ff8000", {
            ...shiny,
            roughness: 1,
            metalness: 1,
        }),
        uvs2Occlusion: await second("occlusionMap", "#ffffff", "#400000", gray, {
            type: "ambient",
        }),
        uvs2Emissive: await second("emissiveMap", "#00ff00", "#804020", { color: "#000000" }),
    };
}
