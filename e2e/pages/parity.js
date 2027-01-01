// Scenes drawn through the public API by two backends in the same page, and the comparison of the two images. Served to
// the tests of `e2e/webgpu/`, which import it inside the page.
import * as B from "/dist/index.js";
import { BrioSkinBinder } from "/dist/animation/BrioSkinBinder.js";
import { WebGPUBackend } from "/dist/rendering/WebGPUBackend.js";

export { B, WebGPUBackend };

/**
 * Draws without antialiasing on both backends from now on. The two APIs place their samples in the same spots but the
 * drivers resolve edges differently, so only aliased images can be compared pixel by pixel.
 */
export function disableAntialiasing() {
    setAntialias("none");
}

/** Sets the `antialias` option of the games started from now on. */
export function setAntialias(mode) {
    antialias = mode;
}
let antialias = "msaa";

/** Creates the WebGPU device at the compatibility feature level (OpenGL ES 3.1 class devices). */
export function useCompatibilityDevice() {
    B.BrioRenderer.registerBackend(
        "webgpu",
        () => new WebGPUBackend({ featureLevel: "compatibility" }),
    );
}

/** An image with 8x4 cells of 8 pixels: opaque colors, one transparent and one half-transparent area. */
async function createArt() {
    const canvas = new OffscreenCanvas(64, 32);
    const ctx = canvas.getContext("2d");
    const colors = [
        "#e63946",
        "#2a9d8f",
        "#e9c46a",
        "#264653",
        "#8338ec",
        "#ffffff",
        "#000000",
        "#3a86ff",
    ];
    for (let i = 0; i < 32; i++) {
        ctx.fillStyle = colors[(i * 5 + (i >> 3)) % 8];
        ctx.fillRect((i % 8) * 8, (i >> 3) * 8, 8, 8);
    }
    ctx.clearRect(16, 8, 16, 8);
    ctx.fillStyle = "rgba(255,120,0,0.5)";
    ctx.fillRect(40, 16, 16, 8);
    return createImageBitmap(canvas, {
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
    });
}

const art = await createArt();

/** Four pixels, one of them half transparent. */
const checks = await B.BrioTexture.fromData(
    "checks",
    new Uint8Array([230, 60, 70, 255, 40, 160, 140, 255, 250, 240, 90, 128, 30, 40, 80, 255]),
    2,
    2,
);

function texture(options, image = art) {
    return Object.assign(new B.BrioTexture("art", image), options);
}

function camera(options = {}) {
    return new B.BrioCamera3D(options.name ?? "cam", {
        position: { x: 3, y: 4, z: 7 },
        target: { x: 0, y: 0.4, z: 0 },
        clearColor: "#203040",
        ...options,
    });
}

function sunAndFill(castShadow, size = 8) {
    return [
        new B.BrioLight("sun", "directional", {
            intensity: 1.8,
            direction: { x: 0.6, y: -1, z: -0.4 },
            castShadow: castShadow !== false,
            shadow: { size, resolution: 1024, ...castShadow },
        }),
        new B.BrioLight("fill", "ambient", { intensity: 0.25 }),
    ];
}

function place(object, x, y, z, turn = 0, scale = undefined) {
    object.transform.position = { x, y, z };
    object.transform.rotation = { x: 0.2 * turn, y: turn, z: 0 };
    if (scale) object.transform.scale = scale;
    return object;
}

/** A sphere, a box, a mirrored box (negative scale) and a floor, with one material on the three objects. */
function still({
    material = {},
    map,
    floorMap = map,
    image = undefined,
    shadow = false,
    shadowSize,
    view = {},
    more = () => [],
}) {
    return {
        preload: () => [
            B.BrioMesh.createSphere("mesh_sphere", 0.9, 24, 16),
            B.BrioMesh.createBox("mesh_box", 1, 1, 1),
            B.BrioMesh.createPlane("mesh_plane", 9, 9, 2),
            new B.BrioMaterial("mat", {
                color: map ? "#ffffff" : "#d08040",
                ...(map ? { texture: texture(map, image?.bitmap) } : {}),
                ...material,
            }),
            new B.BrioMaterial("mat_floor", {
                color: "#a8b8a8",
                ...(floorMap ? { texture: texture(floorMap, image?.bitmap) } : {}),
            }),
        ],
        load: () => [
            camera(view),
            ...sunAndFill(shadow, shadowSize),
            place(new B.BrioObject3D("sphere", "mesh_sphere", "mat"), -1.2, 0.9, 0, 0.4),
            place(new B.BrioObject3D("box", "mesh_box", "mat"), 1.2, 0.5, 0.6, 0.7),
            place(new B.BrioObject3D("mirrored", "mesh_box", "mat"), 0.4, 0.4, 2, 0.3, {
                x: -0.6,
                y: 0.8,
                z: 0.6,
            }),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            ...more(),
        ],
    };
}

/** Bumps, and a surface that goes from rough to shiny metal, with dark folds and glowing cells. */
const reliefArt = await (async () => {
    const image = new ImageData(64, 64);
    const surface = new ImageData(64, 64);
    for (let i = 0; i < 64 * 64; i++) {
        const u = ((i % 64) / 64) * Math.PI * 8;
        const v = (Math.floor(i / 64) / 64) * Math.PI * 8;
        const [x, y] = [Math.cos(u) * 0.5, Math.cos(v) * 0.5];
        const z = Math.sqrt(1 - x * x - y * y);
        const normal = [x, y, z].map((value) => Math.round(value * 127.5 + 127.5));
        image.data.set([...normal, 255], i * 4);
        const fold = Math.round((Math.sin(u) * Math.sin(v) * 0.5 + 0.5) * 255);
        surface.data.set([fold, 255 - fold, (i % 64) * 4, 255], i * 4);
    }
    return Promise.all([image, surface].map((data) => createImageBitmap(data)));
})();

function maps() {
    const surface = new B.BrioTexture("surface", reliefArt[1]);
    return {
        shading: "standard",
        roughness: 0.9,
        metalness: 0.8,
        normalMap: new B.BrioTexture("relief", reliefArt[0]),
        metallicRoughnessMap: surface,
        occlusionMap: surface,
        emissiveMap: texture({}),
        emissive: "#404040",
    };
}

/** Two cameras side by side; an odd width makes one viewport end a pixel past the canvas. */
function split(width) {
    const shadows = still({ material: { shading: "standard", roughness: 0.6 }, shadow: true });
    return {
        size: [width, 180],
        preload: shadows.preload,
        load: () => [
            camera({
                name: "cam_left",
                viewport: B.BrioViewport.fromPreset("split-vertical-left"),
            }),
            camera({
                name: "cam_right",
                viewport: B.BrioViewport.fromPreset("split-vertical-right"),
                position: { x: -4, y: 3, z: 5 },
                clearColor: "#402020",
            }),
            ...shadows.load().slice(1),
        ],
    };
}

/** Forty objects that auto-instancing merges and a `BrioInstancedMesh` with colors, some of each mirrored. */
const instances = {
    preload: () => [
        B.BrioMesh.createBox("mesh_box", 0.7, 0.7, 0.7),
        B.BrioMesh.createPlane("mesh_plane", 14, 14, 2),
        new B.BrioMaterial("mat", { color: "#ffffff", shading: "standard", roughness: 0.6 }),
        new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
    ],
    load: () => {
        const set = new B.BrioInstancedMesh("set", "mesh_box", "mat", 40);
        const objects = [];
        for (let i = 0; i < 40; i++) {
            const object = place(
                new B.BrioObject3D(`box${i}`, "mesh_box", "mat"),
                (i % 8) - 3.5,
                0.35,
                Math.floor(i / 8) - 5,
                i * 0.3,
                i % 5 ? undefined : { x: -1, y: 1.4, z: 1 },
            );
            objects.push(object);
            set.setMatrixAt(i, new Float32Array(object.transform.localMatrix));
            set.setColorAt(i, ["#ffffff", "#5b8bd8", "#e07a3f", "#40c070"][i % 4]);
        }
        place(set, 0, 0, 5);
        return [
            camera({ position: { x: 0, y: 8, z: 11 }, target: { x: 0, y: 0, z: 0 } }),
            ...sunAndFill(true),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            set,
            ...objects,
        ];
    },
};

/**
 * A near camera and a far one beside each other over objects and an instanced mesh with three levels of detail, each
 * level in its own color. The far camera does not draw the render layer of the row in front.
 */
const levels = {
    size: [320, 180],
    preload: () => [
        B.BrioMesh.createSphere("mesh_fine", 0.6, 24, 16),
        B.BrioMesh.createSphere("mesh_middle", 0.6, 8, 6),
        B.BrioMesh.createBox("mesh_coarse", 1, 1, 1),
        B.BrioMesh.createPlane("mesh_plane", 40, 40, 2),
        new B.BrioMaterial("mat", { color: "#e07a3f", shading: "standard", roughness: 0.6 }),
        new B.BrioMaterial("mat_middle", { color: "#40c070", shading: "standard", roughness: 0.6 }),
        new B.BrioMaterial("mat_coarse", { color: "#5b8bd8", shading: "standard", roughness: 0.6 }),
        new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
    ],
    load: () => {
        const lod = new B.BrioLOD([
            { mesh: "mesh_fine", screenSize: 0.12 },
            { mesh: "mesh_middle", material: "mat_middle", screenSize: 0.06 },
            { mesh: "mesh_coarse", material: "mat_coarse", screenSize: 0 },
        ]);
        const set = new B.BrioInstancedMesh("set", "mesh_fine", "mat", 60);
        const m = new Float32Array(16);
        m[0] = m[5] = m[10] = m[15] = 1;
        for (let i = 0; i < 60; i++) {
            m[12] = (i % 6) * 1.6 + 1;
            m[13] = 0.6;
            m[14] = 4 - Math.floor(i / 6) * 2;
            set.setMatrixAt(i, m);
        }
        set.lod = lod;
        set.castShadow = true;
        const objects = Array.from({ length: 20 }, (_, i) => {
            const object = new B.BrioObject3D(`o${i}`, "mesh_fine", "mat");
            object.lod = lod;
            if (i < 4) object.renderLayers = 2;
            return place(object, (i % 4) * -1.6 - 1, 0.6, 4 - Math.floor(i / 4) * 4);
        });
        return [
            camera({
                name: "cam_near",
                // Off round numbers: an edge through the middle of a row of pixels rounds either way
                position: { x: 0.13, y: 4.17, z: 9 },
                target: { x: 0, y: 0, z: 0 },
                viewport: B.BrioViewport.fromPreset("split-vertical-left"),
            }),
            camera({
                name: "cam_far",
                position: { x: 0, y: 12, z: 24 },
                target: { x: 0, y: 0, z: -4 },
                viewport: B.BrioViewport.fromPreset("split-vertical-right"),
                cullingMask: 1,
            }),
            ...sunAndFill(true, 16),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            set,
            ...objects,
        ];
    },
};

/** Eight characters of three bones, one mirrored, one translucent and one in wireframe, with their shadows. */
const skinning = {
    preload: () => {
        const rings = 13;
        const sides = 10;
        const positions = [];
        const normals = [];
        const joints = [];
        const weights = [];
        const indices = [];
        for (let r = 0; r < rings; r++) {
            const y = (r / (rings - 1)) * 3;
            const bone = Math.min(2, Math.floor(y));
            for (let s = 0; s < sides; s++) {
                const angle = (s / sides) * Math.PI * 2;
                positions.push(Math.cos(angle) * 0.28, y, Math.sin(angle) * 0.28);
                normals.push(Math.cos(angle), 0, Math.sin(angle));
                const next = Math.min(1, y - bone);
                joints.push(bone, Math.min(2, bone + 1), 0, 0);
                weights.push(1 - next, next, 0, 0);
                if (r + 1 === rings) continue;
                const a = r * sides + s;
                const b = r * sides + ((s + 1) % sides);
                indices.push(a, a + sides, b, b, a + sides, b + sides);
            }
        }
        return [
            new B.BrioMesh(
                "mesh_tube",
                new Float32Array(positions),
                new Float32Array(normals),
                new Float32Array(rings * sides * 2),
                new Uint16Array(indices),
                new Uint16Array(joints),
                new Float32Array(weights),
            ),
            B.BrioMesh.createPlane("mesh_plane", 14, 14, 2),
            new B.BrioMaterial("mat", { color: "#e07a3f", shading: "standard", roughness: 0.6 }),
            new B.BrioMaterial("mat_glass", { color: "#5b8bd8", opacity: 0.5 }),
            new B.BrioMaterial("mat_wire", { color: "#40c070", wireframe: true }),
            new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
        ];
    },
    load: () => {
        const skeleton = B.BrioSkeleton.create("s", [
            { name: "a" },
            { name: "b", parent: "a", position: [0, 1, 0] },
            { name: "c", parent: "b", position: [0, 1, 0] },
        ]);
        const skin = B.BrioSkin.fromRestPose("skin", skeleton);
        const characters = Array.from({ length: 8 }, (_, i) => {
            const pose = new B.BrioPose(skeleton);
            for (const [bone, turn] of [
                [1, (i - 3.5) * 0.25],
                [2, (i - 3.5) * 0.3],
            ]) {
                pose.setRotation(bone, 0, 0, Math.sin(turn / 2), Math.cos(turn / 2));
            }
            const material = i === 6 ? "mat_glass" : i === 7 ? "mat_wire" : "mat";
            return place(
                new B.BrioSkinnedMesh(`c${i}`, "mesh_tube", material, pose, skin),
                (i % 4) * 1.7 - 2.5,
                0,
                i < 4 ? -1 : 1.5,
                0,
                i === 2 ? { x: -1, y: 1, z: 1 } : undefined,
            );
        });
        return [
            camera({ position: { x: 0, y: 5, z: 8 }, target: { x: 0, y: 1, z: 0 } }),
            ...sunAndFill(true),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            ...characters,
        ];
    },
};

/** An open tube along +Y, 3 high, whose texture coordinates go around it. */
function tubeMesh(name) {
    const [rings, sides] = [31, 20];
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    for (let r = 0; r < rings; r++) {
        for (let s = 0; s <= sides; s++) {
            const angle = (s / sides) * Math.PI * 2;
            positions.push(Math.cos(angle) * 0.3, r / 10, Math.sin(angle) * 0.3);
            normals.push(Math.cos(angle), 0, Math.sin(angle));
            uvs.push(s / sides, r / (rings - 1));
            if (r + 1 === rings || s === sides) continue;
            const a = r * (sides + 1) + s;
            indices.push(a, a + sides + 1, a + 1, a + 1, a + sides + 1, a + sides + 2);
        }
    }
    return new B.BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array(uvs),
        new Uint16Array(indices),
    );
}

/** Three bones along +Y, one above the other. */
export const chain = B.BrioSkeleton.create("chain", [
    { name: "a" },
    { name: "b", parent: "a", position: [0, 1, 0] },
    { name: "c", parent: "b", position: [0, 1, 0] },
]);

/** A tube bound to `chain` with a texture and a clip that bends it, as a model made in code. */
export function boundTube(name, options, look = {}) {
    const { mesh, skin } = BrioSkinBinder.bind(tubeMesh(`mesh_${name}`), chain, options);
    const turn = [Math.sin(0.4), Math.cos(0.4)];
    const bend = new B.BrioAnimationClip("bend")
        .rotation("b", [0, 1], [0, 0, 0, 1, 0, 0, ...turn])
        .rotation("c", [0, 1], [0, 0, 0, 1, 0, 0, ...turn]);
    const material = new B.BrioMaterial(`mat_${name}`, {
        shading: "lambert",
        texture: new B.BrioTexture("art", art),
        ...look,
    });
    return B.BrioModel.fromData(name, [mesh], [material], { skeleton: chain, skin, clips: [bend] });
}

/** Instances of models with a tube, in a row, at the end of their clip. */
export function bentRow(models) {
    return {
        preload: () => [
            ...models.flatMap((m) => [...m.meshes.values(), ...m.materials.values()]),
            B.BrioMesh.createPlane("mesh_plane", 9, 9, 2),
            new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
        ],
        load: () => [
            camera({ position: { x: 0, y: 3, z: 8 }, target: { x: -0.4, y: 1.3, z: 0 } }),
            ...sunAndFill(true),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            ...models.map((model, i) => {
                const object = place(
                    model.instantiate(`tube_${i}`),
                    (i - (models.length - 1) / 2) * 2 + 0.6,
                    0,
                    0,
                );
                object.animator.play("bend", { loop: false }).update(1);
                return object;
            }),
        ],
    };
}

/** Tubes bound by distance: smooth, rigid and in one piece with the weights of its middle bone as colors. */
function binding() {
    const smooth = boundTube("smooth");
    const rigid = boundTube("rigid", { mode: "rigid" });
    const row = bentRow([smooth, rigid]);
    return {
        preload: () => {
            const canvas = new OffscreenCanvas(64, 1);
            const ctx = canvas.getContext("2d");
            for (let i = 0; i < 64; i++) {
                ctx.fillStyle = `rgb(${i * 4}, 60, ${255 - i * 4})`;
                ctx.fillRect(i, 0, 1, 1);
            }
            const ramp = new B.BrioTexture("ramp", canvas.transferToImageBitmap());
            ramp.wrap = "clamp";
            return [
                ...row.preload(),
                BrioSkinBinder.weightMesh(smooth.primaryMesh, 1, "mesh_weights"),
                new B.BrioMaterial("mat_weights", { shading: "unlit", texture: ramp }),
            ];
        },
        load: () => [
            ...row.load(),
            place(new B.BrioObject3D("weights", "mesh_weights", "mat_weights"), 2.4, 0, 0),
        ],
    };
}

/** A tile with no normals, no UVs and an odd number of 16-bit indices, beside a complete mesh. */
const bareMesh = {
    preload: () => [
        new B.BrioMesh(
            "mesh_bare",
            new Float32Array([-1.5, 0, 0, 1.5, 0, 0, 0, 2.5, 0]),
            new Float32Array(0),
            new Float32Array(0),
            new Uint16Array([0, 1, 2]),
        ),
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        new B.BrioMaterial("mat", { color: "#d08040", texture: texture({}), doubleSided: true }),
    ],
    load: () => [
        camera(),
        ...sunAndFill(false),
        new B.BrioObject3D("bare", "mesh_bare", "mat"),
        place(new B.BrioObject3D("box", "mesh_box", "mat"), 2, 0.5, 0, 0.7),
    ],
};

const lamps = () => [
    new B.BrioLight("point", "point", {
        color: "#ff8040",
        intensity: 6,
        position: { x: 1, y: 2, z: 2 },
        range: 8,
    }),
    new B.BrioLight("spot", "spot", {
        color: "#40a0ff",
        intensity: 12,
        position: { x: -2, y: 4, z: 1 },
        direction: { x: 0.3, y: -1, z: 0 },
        range: 12,
    }),
];

/** Forty small colored lamps in a grid over the floor: more than a draw takes, so each object chooses its own. */
const manyLamps = () =>
    Array.from({ length: 40 }, (_, i) => {
        const options = {
            color: ["#ff4030", "#30ff60", "#4060ff", "#ffe040"][i % 4],
            intensity: 2 + (i % 3),
            position: { x: (i % 8) - 3.5, y: 0.6 + (i % 5) * 0.4, z: Math.floor(i / 8) - 2 },
            range: 2.5,
        };
        return i % 6 === 5
            ? new B.BrioLight(`lamp${i}`, "spot", {
                  ...options,
                  direction: { x: 0.2, y: -1, z: 0.1 },
              })
            : new B.BrioLight(`lamp${i}`, "point", options);
    });

/** `light()` with the formula of `"lambert"`, in both languages. */
const ownLambert = () =>
    new B.BrioShader("shd_lambert", {
        glsl: {
            fragment: `
vec3 light(BrioSurface s, BrioLight l) {
    return s.baseColor * l.color * (max(dot(s.normal, l.direction), 0.0) * l.shadow);
}`,
        },
        wgsl: {
            fragment: `
fn light(s: BrioSurface, l: BrioLight) -> vec3f {
    return s.baseColor * l.color * (max(dot(s.normal, l.direction), 0.0) * l.shadow);
}`,
        },
    });

/** Light with colors of its own where it fades, and a rim against the camera, next to a `surface()`. */
const ramp = () =>
    new B.BrioShader("shd_ramp", {
        glsl: {
            fragment: `
uniform vec3 uDusk;
void surface(inout BrioSurface s) { s.baseColor = mix(s.baseColor, vec3(1.0), 0.3); }
vec3 light(BrioSurface s, BrioLight l) {
    float lit = dot(s.normal, l.direction) * 0.5 + 0.5;
    float rim = pow(1.0 - max(dot(s.normal, normalize(CAMERA_POSITION - s.worldPosition)), 0.0), 3.0);
    vec3 tone = mix(uDusk, vec3(1.0), smoothstep(0.3, 0.7, lit * (0.5 + 0.5 * l.shadow)));
    return (s.baseColor * tone + rim * 0.1) * l.color * 0.4;
}`,
        },
        wgsl: {
            fragment: `
struct BrioParameters { uDusk: vec3f };
fn surface(s: ptr<function, BrioSurface>) { (*s).baseColor = mix((*s).baseColor, vec3f(1.0), 0.3); }
fn light(s: BrioSurface, l: BrioLight) -> vec3f {
    let lit = dot(s.normal, l.direction) * 0.5 + 0.5;
    let rim = pow(1.0 - max(dot(s.normal, normalize(CAMERA_POSITION - s.worldPosition)), 0.0), 3.0);
    let tone = mix(parameters.uDusk, vec3f(1.0), smoothstep(0.3, 0.7, lit * (0.5 + 0.5 * l.shadow)));
    return (s.baseColor * tone + rim * 0.1) * l.color * 0.4;
}`,
        },
    });

/** A texture that the shader declares, in the place of `material.texture`. */
const ownTexture = () =>
    new B.BrioShader("shd_texture", {
        glsl: {
            fragment: `
uniform sampler2D uImage;
void surface(inout BrioSurface s) {
    vec4 texel = texture(uImage, s.uv);
    s.baseColor *= texel.rgb;
    s.opacity *= texel.a;
}`,
        },
        wgsl: {
            fragment: `
var uImage: texture_2d<f32>;
fn surface(s: ptr<function, BrioSurface>) {
    let texel = textureSample(uImage, uImageSampler, (*s).uv);
    (*s).baseColor *= texel.rgb;
    (*s).opacity *= texel.a;
}`,
        },
    });

/** Three textures: numbers that raise the surface and choose between two images, one of them left out (white). */
const layered = () =>
    new B.BrioShader("shd_layers", {
        glsl: {
            vertex: `
uniform sampler2D uHeight; // @linear
void vertex(inout vec3 position, inout vec3 normal) {
    position += normal * textureLod(uHeight, UV, 0.0).g * 0.2;
}`,
            fragment: `
uniform sampler2D uImage;
uniform sampler2D uHeight; // @linear
uniform sampler2D uMissing;
void surface(inout BrioSurface s) {
    vec3 other = texture(uMissing, s.uv).rgb * vec3(0.1, 0.3, 0.6);
    s.baseColor = mix(other, texture(uImage, s.uv * 2.0).rgb, texture(uHeight, s.uv).g);
}`,
        },
        wgsl: {
            vertex: `
var uHeight: texture_2d<f32>; // @linear
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    *position += *normal * textureSampleLevel(uHeight, uHeightSampler, UV, 0.0).g * 0.2;
}`,
            fragment: `
var uImage: texture_2d<f32>;
var uHeight: texture_2d<f32>; // @linear
var uMissing: texture_2d<f32>;
fn surface(s: ptr<function, BrioSurface>) {
    let uv = (*s).uv;
    let other = textureSample(uMissing, uMissingSampler, uv).rgb * vec3f(0.1, 0.3, 0.6);
    let image = textureSample(uImage, uImageSampler, uv * 2.0).rgb;
    (*s).baseColor = mix(other, image, textureSample(uHeight, uHeightSampler, uv).g);
}`,
        },
    });

/** One custom shader in both languages: every parameter type, both hooks, `TIME` and `CAMERA_POSITION`. */
const stripes = () =>
    new B.BrioShader("shd_stripes", {
        glsl: {
            fragment: `
uniform float uAmount; uniform vec2 uScale; uniform vec3 uTint; uniform vec4 uBand;
void surface(inout BrioSurface s) {
    float band = step(0.5, fract(dot(s.uv, uScale) + TIME));
    s.baseColor = mix(s.baseColor, uTint, band * uAmount) * uBand.rgb;
    s.emissive += vec3(0.02) * length(CAMERA_POSITION - s.worldPosition) * uBand.a;
    s.roughness = 0.3;
}`,
            vertex: `
uniform float uSwell;
void vertex(inout vec3 position, inout vec3 normal) { position += normal * uSwell; }`,
        },
        wgsl: {
            fragment: `
struct BrioParameters { uAmount: f32, uScale: vec2f, uTint: vec3f, uBand: vec4f };
fn surface(s: ptr<function, BrioSurface>) {
    let band = step(0.5, fract(dot((*s).uv, parameters.uScale) + TIME));
    (*s).baseColor = mix((*s).baseColor, parameters.uTint, band * parameters.uAmount) * parameters.uBand.rgb;
    (*s).emissive += vec3f(0.02) * length(CAMERA_POSITION - (*s).worldPosition) * parameters.uBand.a;
    (*s).roughness = 0.3;
}`,
            vertex: `
struct BrioParameters { uSwell: f32 };
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    *position += *normal * parameters.uSwell;
}`,
        },
    });

const artCanvas = new OffscreenCanvas(art.width, art.height);
artCanvas.getContext("2d").drawImage(art, 0, 0);
/** The image of `art` as a file, for sprites. */
const artUrl = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    void artCanvas.convertToBlob().then((blob) => reader.readAsDataURL(blob));
});

const sprite = (name, sourceRect) => new B.BrioSprite(name, artUrl, sourceRect);

/** `BrioSprite3D` in every billboard mode, in front of and behind a box, seen from above. */
const sprites = {
    preload: () => [
        B.BrioMesh.createPlane("mesh_floor", 8, 8),
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        new B.BrioMaterial("mat", { color: "#808890", shading: "standard" }),
        sprite("spr_art"),
        sprite("spr_cell", { x: 0, y: 0, width: 32, height: 16 }),
    ],
    load: () => {
        const add = (name, x, y, z, options, image = "spr_art") =>
            place(new B.BrioSprite3D(name, image, options), x, y, z);
        const small = { pixelsPerUnit: 32 };
        const wall = add("wall", 0.6, 0.6, 0.55, {
            billboard: "none",
            pixelsPerUnit: 64,
            filter: "nearest",
        });
        const mirrored = add("mirrored", -2.4, 1.6, -1, { ...small, filter: "nearest" });
        mirrored.flipX = true;
        const faded = add("faded", 1.6, 1.4, 1.6, small, "spr_cell");
        faded.transform.opacity = 0.5;
        const standing = { ...small, billboard: "cylindrical", anchor: { x: 0.5, y: 1 } };
        return [
            camera(),
            ...sunAndFill(true),
            new B.BrioObject3D("floor", "mesh_floor", "mat"),
            place(new B.BrioObject3D("box", "mesh_box", "mat"), 0.6, 0.5, 0),
            add("behind", 0, 0, -1.4, standing),
            add("lit", -1.6, 0, 1.4, { ...standing, lit: true }, "spr_cell"),
            wall,
            mirrored,
            faded,
        ];
    },
};

/** A 3D prop between two 2D layers, in the pixels of a 2D camera that is moved, zoomed and turned. */
const layers = {
    dimension: "hybrid",
    preload: () => [
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        new B.BrioMaterial("mat", { color: "#d08040", shading: "unlit" }),
        sprite("spr_art"),
    ],
    load: (game) => {
        const camera2D = new B.BrioCamera2D("cam_2d");
        camera2D.position = { x: 20, y: 10 };
        camera2D.zoom = 1.25;
        camera2D.rotation = 0.2;
        game.addLayer(new B.BrioLayer({ name: "back", order: 0 }));
        game.addLayer(new B.BrioLayer({ name: "front", order: 10 }));
        const image = (name, x, y, width, height) => {
            const object = new B.BrioObject2D(name, "spr_art");
            object.transform.position = { x, y };
            object.transform.size = { x: width, y: height };
            return object;
        };
        game.addObject(image("backdrop", 40, 30, 128, 64), "back");
        game.addObject(image("cover", 100, 80, 32, 64), "front");
        const prop = new B.BrioObject3D("prop", "mesh_box", "mat");
        prop.transform.position = { x: 100, y: -80, z: 0 };
        prop.transform.scale = { x: 40, y: 40, z: 40 };
        return [
            camera2D,
            new B.BrioCamera3D("cam_props", { pixelCamera: camera2D, layerOrder: 5 }),
            prop,
        ];
    },
};

/** Tinted and additive sprites over a dark picture, on a layer sorted by the feet of its objects. */
const tints = {
    dimension: "hybrid",
    preload: () => [sprite("spr_art"), sprite("spr_cell", { x: 0, y: 0, width: 32, height: 16 })],
    load: (game) => {
        game.addLayer(new B.BrioLayer({ name: "world", order: 1, ySort: true }));
        const add = (name, x, y, width, height, options = {}, image = "spr_art") => {
            const object = new B.BrioObject2D(name, image, options.depth ?? 1);
            object.transform.position = { x, y };
            object.transform.size = { x: width, y: height };
            object.tint = options.tint ?? "";
            object.blendMode = options.blendMode ?? "normal";
            object.transform.rotation = options.rotation ?? 0;
            game.addObject(object, "world");
        };
        add("wall", 0, 0, 240, 180, { depth: 0, tint: "#203040" });
        // The first one is lower, so it covers the second
        add("near", 40, 50, 64, 64, { tint: "#ff8040" });
        add("far", 72, 20, 64, 64, { tint: "#40ff80" });
        add("glow", 110, 70, 64, 64, { blendMode: "additive", tint: "#8080ff" });
        add("cell", 150, 30, 64, 32, { tint: "#ffff00", rotation: 0.3 }, "spr_cell");
        return [new B.BrioCamera2D("cam_2d")];
    },
};

/** Bumps of 32 pixels as directions of the surface, for the sprites of the lights. */
function bumps() {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext("2d");
    const image = ctx.createImageData(64, 64);
    for (let i = 0; i < 64 * 64; i++) {
        const x = (((i % 64) % 32) - 15.5) / 16;
        const y = ((Math.floor(i / 64) % 32) - 15.5) / 16;
        const z = Math.sqrt(Math.max(0, 1 - x * x - y * y));
        const flat = z === 0;
        image.data[i * 4] = Math.round((flat ? 0.5 : x * 0.5 + 0.5) * 255);
        // Green points up
        image.data[i * 4 + 1] = Math.round((flat ? 0.5 : 0.5 - y * 0.5) * 255);
        image.data[i * 4 + 2] = Math.round((flat ? 1 : z * 0.5 + 0.5) * 255);
        image.data[i * 4 + 3] = 255;
    }
    ctx.putImageData(image, 0, 0);
    return canvas.toDataURL();
}

/**
 * Lamps of the three blends over walls with a relief (straight, turned and mirrored), a static layer, a layer that scrolls
 * slower, a raster plane, a shape, a sprite with a shader and an additive one, under a camera that is zoomed and turned.
 */
let floorSprite;
const lights2d = {
    dimension: "hybrid",
    preload: () => {
        const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#b0a090"/></svg>`;
        const url = `data:image/svg+xml,${encodeURIComponent(svg)}`;
        const wall = new B.BrioSprite("spr_wall", url);
        wall.normalMap = new B.BrioTexture(bumps());
        floorSprite = new B.BrioSprite("spr_plain", url);
        return [
            wall,
            floorSprite,
            new B.BrioShader("shd_stripes", {
                domain: "canvas",
                fragment:
                    "void fragment(inout vec4 color) { if (UV.x > 0.5) color.rgb = vec3(0.2, 0.6, 0.9); }",
                wgsl: {
                    fragment:
                        "fn fragment(color: ptr<function, vec4f>) { if (UV.x > 0.5) { *color = vec4f(0.2, 0.6, 0.9, (*color).a); } }",
                },
            }),
            new B.BrioMaterial("mat_stripes", { shader: "shd_stripes" }),
        ];
    },
    load: (game) => {
        const camera = new B.BrioCamera2D("cam_2d");
        camera.position = { x: 10, y: 6 };
        camera.zoom = 1.1;
        camera.rotation = 0.15;
        const back = new B.BrioLayer({ name: "back", order: -2, policy: "static" });
        const far = new B.BrioLayer({
            name: "far",
            order: -1,
            policy: "parallax",
            scrollFactor: { x: 0.5, y: 0.5 },
        });
        const plain = new B.BrioLayer({ name: "plain", order: 3, lightMask: 2 });
        for (const layer of [back, far, plain]) game.addLayer(layer);
        back.addPlane(
            new B.BrioRasterPlane("floor", floorSprite, {
                rect: { x: 0, y: 0.75, width: 1, height: 0.25 },
            }),
        );
        const add = (name, sprite, x, y, size, layer, change) => {
            const object = new B.BrioObject2D(name, sprite);
            object.transform.position = { x, y };
            object.transform.size = { x: size, y: size };
            change?.(object);
            game.addObject(object, layer);
        };
        add("backdrop", "spr_plain", -20, -20, 180, "back");
        add("hill", "spr_plain", 150, 10, 70, "far", (o) => (o.tint = "#90a0ff"));
        const world = B.DEFAULT_LAYER_NAME;
        add("wall", "spr_wall", 20, 20, 64, world);
        add("turned", "spr_wall", 100, 30, 64, world, (o) => (o.transform.rotation = 0.8));
        add("mirrored", "spr_wall", 30, 95, 64, world, (o) => {
            o.transform.flip = { x: true, y: false };
        });
        add("stripes", "spr_plain", 170, 90, 40, world, (o) => (o.material = "mat_stripes"));
        add("glow", "spr_plain", 130, 110, 30, world, (o) => {
            o.blendMode = "additive";
            o.tint = "#402000";
        });
        add("sign", "spr_plain", 200, 140, 20, "plain");
        const light = (name, x, y, options) => {
            const lamp = new B.BrioLight2D(name, options);
            lamp.transform.position = { x, y };
            game.addObject(lamp);
        };
        light("night", 0, 0, { type: "global", color: "#405078", layerMask: 1 });
        light("torch", 90, 70, { color: "#ffb060", energy: 1.3, range: 90, height: 20 });
        light("hole", 190, 40, { color: "#ffffff", energy: 0.4, range: 50, blend: "sub" });
        light("fog", 50, 140, { color: "#60ff80", energy: 0.7, range: 50, blend: "mix" });
        return [camera];
    },
};

/** A sway in both languages: `<brio/sway>` with the wind of the game, and a color by the distance to the influences. */
function grassShader(domain) {
    const flat = domain === "canvas";
    const at = flat ? "vec3(spriteToWorld(UV), 0.0)" : "s.worldPosition";
    const glow = `BRIO_INFLUENCES[i].radius - distance(${at}, BRIO_INFLUENCES[i].position)`;
    return new B.BrioShader(`shd_grass_${domain}`, {
        domain,
        vertex: `#include <brio/sway>
uniform float uWind;
${
    flat
        ? "void vertex(inout vec2 corner) { corner = brio_sway(corner, uWind); }"
        : "void vertex(inout vec3 position, inout vec3 normal) { position = brio_sway(position, 1.0, uWind); }"
}`,
        fragment: `void ${flat ? "fragment(inout vec4 color)" : "surface(inout BrioSurface s)"} {
    for (int i = 0; i < BRIO_INFLUENCE_COUNT; i++) {
        if (${glow} > 0.0) ${flat ? "color.rgb" : "s.baseColor"} = vec3(0.9, 0.8, 0.2);
    }
}`,
        wgsl: {
            vertex: `#include <brio/sway>
struct BrioParameters { uWind: f32 };
${
    flat
        ? "fn vertex(corner: ptr<function, vec2f>) { *corner = brio_sway(*corner, parameters.uWind); }"
        : "fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) { *position = brio_sway(*position, 1.0, parameters.uWind); }"
}`,
            fragment: `fn ${flat ? "fragment(color: ptr<function, vec4f>)" : "surface(s: ptr<function, BrioSurface>)"} {
    for (var i = 0; i < BRIO_INFLUENCE_COUNT; i++) {
        if (${glow.replaceAll("vec3(", "vec3f(")} > 0.0) { ${flat ? "*color = vec4f(0.9, 0.8, 0.2, (*color).a)" : "(*s).baseColor = vec3f(0.9, 0.8, 0.2)"}; }
    }
}`,
        },
    });
}

/**
 * Blades that bend away from two balls and with the wind, drawn with a grid, under a camera that is zoomed and turned. One
 * is turned, one leans from its parent, and one has no grid.
 */
const sway = {
    dimension: "hybrid",
    preload: () => {
        const svg = (body, height) =>
            `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="32" height="${height}">${body}</svg>`)}`;
        const bands = [0, 32, 64, 96]
            .map(
                (y, i) =>
                    `<rect y="${y}" width="32" height="32" fill="${i % 2 ? "#2f7d32" : "#7cc15a"}"/>`,
            )
            .join("");
        return [
            new B.BrioSprite("spr_blade", svg(bands, 128)),
            new B.BrioSprite("spr_ball", svg('<rect width="32" height="32" fill="#c04040"/>', 32)),
            grassShader("canvas"),
            new B.BrioMaterial("mat_grass", { shader: "shd_grass_canvas" }),
        ];
    },
    load: (game) => {
        const camera = new B.BrioCamera2D("cam_2d");
        camera.position = { x: 12, y: 8 };
        camera.zoom = 1.1;
        camera.rotation = 0.1;
        game.shaderGlobals.set("uWind", 14);
        const add = (name, sprite, x, y, w, h) => {
            const object = new B.BrioObject2D(name, sprite);
            object.transform.position = { x, y };
            object.transform.size = { x: w, y: h };
            game.addObject(object);
            return object;
        };
        const balls = [
            add("ball0", "spr_ball", 60, 95, 12, 12),
            add("ball1", "spr_ball", 165, 60, 12, 12),
        ];
        for (const ball of balls) game.interaction.add(ball, { radius: 45 });
        for (let i = 0; i < 8; i++) {
            const blade = add(`blade${i}`, "spr_blade", 24 + i * 26, 60 + (i % 2) * 20, 16, 80);
            blade.material = "mat_grass";
            if (i !== 2) blade.meshSprite = { columns: 1 + (i % 3), rows: 12 };
            if (i === 5) blade.transform.rotation = 0.5;
        }
        const child = add("child", "spr_blade", 2, -40, 12, 40);
        child.material = "mat_grass";
        child.meshSprite = { columns: 1, rows: 8 };
        child.transform.parent = balls[1].transform;
        return [camera];
    },
};

/** Blades of a mesh that bend like those of `sway`, on a floor: some turned and scaled, drawn as instances. */
const sway3d = {
    preload: () => [
        bladeMesh("mesh_blade", 8),
        B.BrioMesh.createPlane("mesh_plane", 9, 9, 2),
        B.BrioMesh.createSphere("mesh_sphere", 0.25, 16, 12),
        grassShader("surface"),
        new B.BrioMaterial("mat_grass", {
            color: "#4a9a40",
            shading: "unlit",
            doubleSided: true,
            shader: "shd_grass_surface",
        }),
        new B.BrioMaterial("mat_floor", { color: "#a8b8a8" }),
    ],
    load: (game) => {
        game.shaderGlobals.set("uWind", 0.25);
        const ball = place(
            new B.BrioObject3D("ball", "mesh_sphere", "mat_floor"),
            0.3,
            0.25,
            0.4,
            0,
        );
        game.interaction.add(ball, { radius: 1.1, strength: 0.9 });
        const blades = [];
        for (let i = 0; i < 48; i++) {
            const x = (i % 8) * 0.5 - 1.75;
            const z = Math.floor(i / 8) * 0.5 - 1;
            const size = 0.8 + (i % 3) * 0.2;
            const blade = new B.BrioObject3D(`blade${i}`, "mesh_blade", "mat_grass");
            blade.transform.position = { x, y: 0, z };
            blade.transform.rotation = { x: 0, y: i, z: 0 };
            blade.transform.scale = { x: size, y: size, z: size };
            blades.push(blade);
        }
        return [
            camera({}),
            ...sunAndFill(false),
            ball,
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            ...blades,
        ];
    },
};

/** A strip of `rows` cells from the ground to a height of 1. */
function bladeMesh(name, rows) {
    const positions = [];
    const indices = [];
    for (let row = 0; row <= rows; row++) {
        const half = 0.08 * (1 - (row / rows) * 0.7);
        positions.push(-half, row / rows, 0, half, row / rows, 0);
        if (row === rows) break;
        const at = row * 2;
        indices.push(at, at + 1, at + 2, at + 1, at + 3, at + 2);
    }
    return new B.BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(positions.length).map((_, i) => (i % 3 === 2 ? 1 : 0)),
        new Float32Array((positions.length / 3) * 2),
        new Uint16Array(indices),
    );
}

/** A net of bars, with nothing between them. */
const net = await (async () => {
    const image = new ImageData(32, 32);
    for (let i = 0; i < 32 * 32; i++) {
        const solid = i % 8 < 3 || (i >> 5) % 8 < 3;
        image.data.set([255, 210, 120, solid ? 255 : 0], i * 4);
    }
    return createImageBitmap(image);
})();

/** Leans what stands on the ground, more at the top, and twists it a little. */
const leaning = () =>
    new B.BrioShader("shd_leaning", {
        glsl: {
            vertex: `
                uniform float uLean;
                void vertex(inout vec3 position, inout vec3 normal) {
                    float bend = position.y * position.y * uLean;
                    position.x += bend * cos(TIME);
                    position.z += bend * 0.4;
                }
            `,
        },
        wgsl: {
            vertex: `
                struct BrioParameters { uLean: f32 };
                fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
                    let bend = (*position).y * (*position).y * parameters.uLean;
                    (*position).x += bend * cos(TIME);
                    (*position).z += bend * 0.4;
                }
            `,
        },
    });

/**
 * Casters whose shadow is not that of their mesh (R-07): tubes that a shader leans, alone, in a row, as instances, mirrored
 * and with bones, and a net with holes.
 */
function shadowShapes(lights = () => []) {
    return {
        preload: () => {
            const shader = leaning();
            const look = { shader, parameters: { uLean: 0.12 } };
            return [
                tubeMesh("mesh_tube"),
                B.BrioMesh.createPlane("mesh_plane", 10, 10, 2),
                B.BrioMesh.createPlane("mesh_net", 2, 2, 1),
                shader,
                new B.BrioMaterial("mat_lean", { color: "#d08040", ...look }),
                new B.BrioMaterial("mat_set", { color: "#50a0d0", ...look }),
                new B.BrioMaterial("mat_net", {
                    texture: Object.assign(new B.BrioTexture("net", net), {
                        filter: "nearest",
                        wrap: "clamp",
                    }),
                    alphaCutoff: 0.5,
                    doubleSided: true,
                }),
                new B.BrioMaterial("mat_floor", { color: "#a8b8a8" }),
            ];
        },
        load: () => {
            const tube = (name, x, z, scale = { x: 0.4, y: 0.6, z: 0.4 }) =>
                place(new B.BrioObject3D(name, "mesh_tube", "mat_lean"), x, 0, z, 0, scale);
            const set = new B.BrioInstancedMesh("set", "mesh_tube", "mat_set", 3);
            for (let i = 0; i < 3; i++) {
                const matrix = new Float32Array(16);
                matrix.set([0.3, 0, 0, 0, 0, 0.45, 0, 0, 0, 0, 0.3, 0, 2 + i * 0.5, 0, 1.2, 1]);
                set.setMatrixAt(i, matrix);
            }
            set.castShadow = true;
            const net = new B.BrioObject3D("net", "mesh_net", "mat_net");
            net.transform.position = { x: -1.2, y: 1.05, z: 1.4 };
            net.transform.rotation = { x: Math.PI / 2, y: 0, z: 0.3 };
            return [
                camera({ position: { x: 2, y: 3.6, z: 5.4 } }),
                ...sunAndFill(true),
                ...lights(),
                new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
                ...Array.from({ length: 5 }, (_, i) => tube(`t${i}`, i * 0.8 - 2.4, -1.4)),
                tube("mirrored", 0.9, 0.3, { x: -0.5, y: 0.5, z: 0.5 }),
                set,
                net,
            ];
        },
    };
}

/** Light over smoke over a dark picture, both stopped at one moment of the lives of their particles. */
const particles = {
    dimension: "hybrid",
    preload: () => [
        sprite("spr_art"),
        // One color each, so only the edges of the particles are antialiased
        ...["#fff", "#223040"].map((color, i) => {
            const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="${color}"/></svg>`;
            return new B.BrioSprite(
                i ? "spr_dark" : "spr_white",
                `data:image/svg+xml,${encodeURIComponent(svg)}`,
            );
        }),
    ],
    load: (game) => {
        const wall = new B.BrioObject2D("wall", "spr_dark", 0);
        wall.transform.size = { x: 200, y: 180 };
        game.addObject(wall);
        const smoke = new B.BrioParticleEmitter2D("smoke", {
            sprite: ["spr_white", "spr_art"],
            seed: 7,
            lifetime: [1, 2],
            speed: [30, 90],
            size: [16, 40],
            sizeOverLife: [0.5, 2],
            colorOverLife: ["#ffffff", "#4060ff"],
            opacityOverLife: [1, 0.2],
            rotation: [0, 3],
        });
        smoke.transform.position = { x: 90, y: 80 };
        const sparks = new B.BrioParticleEmitter2D("sparks", {
            sprite: "spr_white",
            seed: 9,
            speed: [20, 60],
            size: 24,
            colorOverLife: ["#ff8020"],
            opacityOverLife: [0.7],
            blend: "additive",
            space: "local",
            shape: { type: "box", width: 80, height: 40 },
            depth: 2,
        });
        sparks.transform.position = { x: 110, y: 90 };
        sparks.transform.rotation = 0.4;
        smoke.emit(16);
        sparks.emit(12);
        const random = new B.BrioRandom(1);
        for (const emitter of [smoke, sparks]) {
            emitter.advance([0], random);
            emitter.advance([0.6], random);
            game.addObject(emitter);
        }
        return [new B.BrioCamera2D("cam_2d")];
    },
};

/** 3D at half resolution, beside the same view at full resolution, under a sign and a text of the interface. */
function scaled(upscale) {
    const shadows = still({ material: { shading: "standard", roughness: 0.6 }, shadow: true });
    return {
        dimension: "hybrid",
        // Every pixel of the smaller image covers two
        reach: 2,
        preload: () => [...shadows.preload(), sprite("spr_art")],
        load: (game) => {
            game.addLayer(new B.BrioLayer({ name: "hud", order: 0, policy: "ui" }));
            const sign = new B.BrioObject2D("sign", "spr_art", 0);
            sign.transform.position = { x: 8, y: 8 };
            sign.transform.size = { x: 64, y: 32 };
            game.addObject(sign, "hud");
            const text = new B.BrioText("txt", "Score 120", { size: 16 });
            text.transform.position = { x: 84, y: 14 };
            game.addObject(text, "hud");
            const view = (name, x, options) =>
                camera({ name, viewport: new B.BrioViewport(x, 0, 0.5, 1), ...options });
            const objects = shadows.load().filter((o) => !(o instanceof B.BrioCamera3D));
            return [
                view("cam_scaled", 0, { renderScale: 0.5, upscale }),
                view("cam_full", 0.5, {}),
                ...objects,
            ];
        },
    };
}

/** The scene `layers`, whose 3D pass keeps the picture under it, with that pass at half resolution. */
const scaledLayers = {
    ...layers,
    load: (game) => {
        game.rendering.renderScale = 0.5;
        return layers.load(game);
    },
};

/** A 256 x 16 lookup table that turns light warm and shadows blue. */
const warmTable = await (() => {
    const size = 16;
    const image = new ImageData(size * size, size);
    for (let i = 0; i < size * size * size; i++) {
        const [blue, red, green] = [(i >> 4) % size, i % size, i >> 8].map((v) => v / (size - 1));
        const light = (red + green + blue) / 3;
        const color = [red * 0.6 + light * 0.5, green * 0.8 + light * 0.1, blue * 0.5 + 0.25];
        image.data.set([...color.map((value) => Math.round(value * 255)), 255], i * 4);
    }
    return createImageBitmap(image);
})();

/** A `"screen"` shader with every built-in: it shifts the red of a picture, and draws a grid and an image over it. */
function shift() {
    return new B.BrioShader("shd_shift", {
        domain: "screen",
        glsl: {
            fragment: `
                uniform vec2 uShift;
                uniform vec3 uGrid;
                void fragment(inout vec4 color) {
                    color.r = sampleScreen(UV + uShift * cos(TIME)).r;
                    vec2 cell = floor(UV * RESOLUTION / 20.0);
                    if (mod(cell.x + cell.y, 2.0) > 0.5) color.rgb += uGrid;
                    vec2 pixel = UV * RESOLUTION / IMAGE_SIZE;
                    if (pixel.x < 1.0 && pixel.y < 1.0) color.rgb = sampleImage(pixel).rgb;
                }`,
        },
        wgsl: {
            fragment: `
                struct BrioParameters { uShift: vec2f, uGrid: vec3f };
                fn fragment(color: ptr<function, vec4f>) {
                    (*color).r = sampleScreen(UV + parameters.uShift * cos(TIME)).r;
                    let cell = floor(UV * RESOLUTION / 20.0);
                    if ((cell.x + cell.y) % 2.0 > 0.5) { *color = vec4f((*color).rgb + parameters.uGrid, (*color).a); }
                    let pixel = UV * RESOLUTION / IMAGE_SIZE;
                    if (pixel.x < 1.0 && pixel.y < 1.0) { *color = vec4f(sampleImage(pixel).rgb, (*color).a); }
                }`,
        },
    });
}

/** The still scene with two lamps brighter than white and a translucent wall, seen through the effects of `create()`. */
function effects(create, view = {}) {
    const lamps = { warm: "#ffb347", cool: "#47a3ff" };
    const small = { x: 0.25, y: 0.25, z: 0.25 };
    const base = still({
        material: { shading: "standard", roughness: 0.5 },
        more: () => [
            place(new B.BrioObject3D("warm", "mesh_sphere", "mat_warm"), -0.4, 0.3, 2.2, 0, small),
            place(new B.BrioObject3D("cool", "mesh_sphere", "mat_cool"), 2.4, 0.3, 2, 0, small),
            place(new B.BrioObject3D("wall", "mesh_box", "mat_wall"), -2, 0.6, 2, 0.2),
        ],
    });
    return {
        ...base,
        preload: () => [
            ...base.preload(),
            ...Object.entries(lamps).map(
                ([name, emissive]) =>
                    new B.BrioMaterial(`mat_${name}`, {
                        color: "#000000",
                        emissive,
                        emissiveIntensity: 6,
                    }),
            ),
            new B.BrioMaterial("mat_wall", { color: "#60d0a0", opacity: 0.5 }),
        ],
        load: () => [
            camera({ effects: create(), ...view }),
            ...base.load().filter((object) => !(object instanceof B.BrioCamera3D)),
        ],
    };
}

/** Two cameras of different sizes, one of them with effects and at half resolution. */
function splitEffects() {
    const base = effects(() => []);
    return {
        ...base,
        size: [241, 180],
        reach: 2,
        load: () => [
            camera({
                name: "cam_left",
                viewport: new B.BrioViewport(0, 0, 0.6, 1),
                renderScale: 0.5,
                toneMapping: "aces",
                effects: [new B.BrioBloom(), new B.BrioVignette({ color: "#200040" })],
            }),
            camera({ name: "cam_right", viewport: new B.BrioViewport(0.6, 0, 0.4, 0.5) }),
            camera({
                name: "cam_low",
                viewport: new B.BrioViewport(0.6, 0.5, 0.4, 0.5),
                effects: [new B.BrioBloom({ radius: 1, intensity: 1.5 })],
            }),
            ...base.load().filter((object) => !(object instanceof B.BrioCamera3D)),
        ],
    };
}

/**
 * The scene `layers`, whose 3D pass keeps the picture under it, with effects on that pass. Without `BrioPixelate`: the
 * canvas is transparent around the picture, and reading back a block of almost transparent pixels turns one level of
 * rounding into a large difference of color.
 */
const layersEffects = {
    ...layers,
    load: (game) => {
        const objects = layers.load(game);
        const props = objects.find((object) => object instanceof B.BrioCamera3D);
        props.effects = [new B.BrioBloom({ threshold: 0.2 }), new B.BrioVignette()];
        return objects;
    },
};

/** The color of a rainbow at `turn`, as linear RGBA. */
function rainbow(turn, alpha = 1) {
    return [0, 1, 2].map((c) => 0.5 + 0.5 * Math.cos((turn + c / 3) * Math.PI * 2)).concat(alpha);
}

/** `mesh` with a color per vertex: `colorOf(x, y, z)` as linear RGBA. */
function painted(mesh, colorOf) {
    const p = mesh.positions;
    const colors = [];
    for (let i = 0; i < p.length; i += 3) colors.push(...colorOf(p[i], p[i + 1], p[i + 2]));
    return mesh.setColors(new Float32Array(colors));
}

/**
 * `scene` with tangents and second texture coordinates on its meshes, and `look` on its materials: half of its maps are read
 * through the second ones, which show a part of the image.
 */
function laidOut(scene, look = () => ({})) {
    return {
        ...scene,
        preload: () =>
            scene.preload().map((item) => {
                if (item instanceof B.BrioMesh) {
                    return item
                        .computeTangents()
                        .setUVs2(item.uvs.map((value) => value * 0.5 + 0.25));
                }
                if (!(item instanceof B.BrioMaterial)) return item;
                const second = { uvs2Maps: ["texture", "occlusionMap", "emissiveMap"] };
                return Object.assign(item, item.wireframe ? second : { ...look(), ...second });
            }),
    };
}

/** `laidOut()`, with the values of the meshes written after the first frame: the first half of the vertices, then the others. */
function laidOutLate(scene, look) {
    const ready = new Map();
    return {
        ...laidOut(scene, look),
        preload: () =>
            laidOut(scene, look)
                .preload()
                .map((item) => {
                    if (!(item instanceof B.BrioMesh)) return item;
                    const { uvs, uvs2, tangents } = item;
                    ready.set(
                        item,
                        [uvs, uvs2, tangents].map((values) => values.slice()),
                    );
                    for (const values of [uvs, uvs2, tangents]) values.fill(0);
                    return item;
                }),
        then: () => {
            for (const [mesh, [uvs, uvs2, tangents]] of ready) {
                mesh.uvs.set(uvs);
                mesh.uvs2.set(uvs2);
                mesh.tangents.set(tangents);
                const half = Math.floor(mesh.vertexCount / 2);
                mesh.markAttributeDirty("uvs", 0, half).markAttributeDirty("uvs2", half);
                mesh.markAttributeDirty("tangents");
            }
        },
    };
}

/** Shows the tangents and the second texture coordinates, which both hooks can read. */
function laid() {
    return new B.BrioShader("shd_laid", {
        vertex: `varying vec3 vAlong;
void vertex(inout vec3 position, inout vec3 normal) {
    vAlong = TANGENT.xyz * 0.5 + 0.5;
    position += TANGENT.xyz * 0.15 * sin(UV2.y * 12.0);
}`,
        fragment: `varying vec3 vAlong;
void surface(inout BrioSurface s) { s.baseColor = vAlong * (0.5 + 0.5 * step(0.5, fract(UV2.x * 8.0))); }`,
        wgsl: {
            vertex: `struct BrioVaryings { along: vec3f };
fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>) {
    varyings.along = TANGENT.xyz * 0.5 + 0.5;
    *position += TANGENT.xyz * 0.15 * sin(UV2.y * 12.0);
}`,
            fragment: `struct BrioVaryings { along: vec3f };
fn surface(s: ptr<function, BrioSurface>) {
    (*s).baseColor = varyings.along * (0.5 + 0.5 * step(0.5, fract(UV2.x * 8.0)));
}`,
        },
    });
}

/** Meshes with a color per vertex: opaque, translucent, merged into one draw, tinted by instance and as wireframe. */
const vertexColors = {
    preload: () => [
        painted(B.BrioMesh.createTorus("mesh_ring", 0.8, 0.3), (x, _, z) =>
            rainbow(Math.atan2(z, x) / (Math.PI * 2)),
        ),
        painted(B.BrioMesh.createCapsule("mesh_capsule", 0.4, 1.6), (_x, y) =>
            rainbow(y * 0.4, 0.15 + 0.5 * (y + 0.8)),
        ),
        painted(B.BrioMesh.createPlane("mesh_plane", 9, 9, 12), (x, _, z) => {
            const shade = 0.35 + 0.3 * Math.sin(x) * Math.cos(z);
            return [shade, shade * 1.2, shade, 1];
        }),
        // Few lines: the two APIs draw them through other pixels
        painted(B.BrioMesh.createBox("mesh_box", 1, 1, 1), (x) => rainbow(x)),
        new B.BrioMaterial("mat", { color: "#ffffff", shading: "standard", roughness: 0.5 }),
        new B.BrioMaterial("mat_clear", {
            color: "#ffffff",
            alphaMode: "blend",
            opacity: 0.9,
        }),
        new B.BrioMaterial("mat_wire", { color: "#203040", wireframe: true }),
        new B.BrioMaterial("mat_floor", { color: "#ffffff" }),
    ],
    load: () => {
        const set = new B.BrioInstancedMesh("set", "mesh_ring", "mat", 4);
        for (let i = 0; i < 4; i++) {
            const ring = place(new B.BrioObject3D("ring", "mesh_ring", "mat"), i - 1.5, 1.8, -2, i);
            set.setMatrixAt(i, new Float32Array(ring.transform.localMatrix));
            set.setColorAt(i, ["#ffffff", "#ff8080", "#80ff80", "#8080ff"][i]);
        }
        return [
            camera(),
            ...sunAndFill(true),
            new B.BrioObject3D("floor", "mesh_plane", "mat_floor"),
            place(new B.BrioObject3D("ring", "mesh_ring", "mat"), -1.4, 0.5, 0, 1),
            place(new B.BrioObject3D("ring2", "mesh_ring", "mat"), 1.6, 0.6, -0.6, 2),
            place(new B.BrioObject3D("clear", "mesh_capsule", "mat_clear"), 0.3, 0.9, 1.2, 0.3),
            place(new B.BrioObject3D("wire", "mesh_box", "mat_wire"), 1.8, 0.4, 2.2, 0.5),
            set,
        ];
    },
};

/** Waves on a painted plane. `late`: made after the plane was drawn flat, instead of before. */
function waves(late) {
    const water = () => painted(B.BrioMesh.createPlane("mesh_water", 8, 8, 24), () => [1, 1, 1, 1]);
    const raise = (mesh) => {
        for (let v = 0; v < mesh.vertexCount; v++) {
            const [x, , z] = mesh.positions.subarray(v * 3, v * 3 + 3);
            const height = Math.sin(x * 1.5) * Math.cos(z) * 0.5;
            mesh.positions[v * 3 + 1] = height;
            mesh.colors.set([0.1, 0.4 + height * 0.5, 0.9, 1], v * 4);
        }
        mesh.markAttributeDirty("positions").markAttributeDirty("colors").computeNormals();
        return mesh;
    };
    return {
        preload: () => [
            late ? water() : raise(water()),
            new B.BrioMaterial("mat", { color: "#ffffff", shading: "standard", roughness: 0.3 }),
        ],
        load: () => [
            camera(),
            ...sunAndFill(true),
            new B.BrioObject3D("water", "mesh_water", "mat"),
        ],
        then: (game) => {
            if (late) raise(game.loadedMeshes.get("mesh_water"));
        },
    };
}

/** Mesh of `mesh` with every vertex moved by `move(x, y, z)`, for `morphTargetTo()`. */
function reshaped(mesh, move) {
    const shape = new B.BrioMesh(
        "shape",
        mesh.positions.slice(),
        mesh.normals.slice(),
        mesh.uvs,
        mesh.indices,
    );
    for (let i = 0; i < shape.positions.length; i += 3) {
        shape.positions.set(move(...shape.positions.subarray(i, i + 3)), i);
    }
    return shape.computeNormals();
}

/** Balls with morph targets, mixed and changed after the first frame, and a skinned tube that swells while it bends. */
function morphs() {
    const tube = boundTube("swollen");
    tube.primaryMesh.setMorphTargets([
        tube.primaryMesh.morphTargetTo(
            "swell",
            reshaped(tube.primaryMesh, (x, y, z) => {
                const by = 1 + Math.sin(y * 1.5) ** 2;
                return [x * by, y, z * by];
            }),
        ),
    ]);
    const row = bentRow([tube]);
    return {
        preload: () => {
            const ball = B.BrioMesh.createSphere("mesh_ball", 0.8, 24);
            ball.setMorphTargets([
                ball.morphTargetTo(
                    "wavy",
                    reshaped(ball, (x, y, z) => [x * (1 + 0.4 * Math.sin(y * 9)), y, z]),
                ),
                ball.morphTargetTo(
                    "tall",
                    reshaped(ball, (x, y, z) => [x, y > 0 ? y * 2 : y, z]),
                ),
            ]);
            return [
                ...row.preload(),
                ball,
                new B.BrioMaterial("mat", { color: "#d06030", shading: "standard" }),
            ];
        },
        load: () => {
            const objects = row.load();
            objects.at(-1).setMorph("swell", 0.7);
            return [
                ...objects,
                place(new B.BrioObject3D("still", "mesh_ball", "mat"), -2.6, 0.9, 0),
                place(new B.BrioObject3D("wavy", "mesh_ball", "mat"), -0.8, 0.9, 1),
                place(new B.BrioObject3D("both", "mesh_ball", "mat"), 2.2, 0.9, 0),
            ];
        },
        then: (game) => {
            game.gameObjects3D.get("wavy").setMorph("wavy", 0.7);
            game.gameObjects3D.get("both").setMorph("wavy", 0.7).setMorph("tall", 0.7);
        },
    };
}

/** The techniques of `<brio/retro>`, each switched by a parameter. */
const retroShader = () =>
    new B.BrioShader("shd_retro", {
        glsl: {
            vertex: `#include <brio/retro>
                uniform vec2 uGrid;
                varying vec3 vAffine;
                varying float vRise;
                void clip(inout vec4 position) {
                    if (uGrid.x > 0.0) position = brio_snap(position, uGrid);
                    vAffine = brio_affine(UV, position.w);
                    vRise = position.y / RESOLUTION.y;
                }`,
            fragment: `#include <brio/retro>
                uniform float uAffine;
                uniform float uFilter;
                varying vec3 vAffine;
                varying float vRise;
                void surface(inout BrioSurface s) {
                    vec2 uv = uAffine > 0.5 ? brio_affineUv(vAffine) : s.uv;
                    vec4 texel = sampleMap(uv);
                    if (uFilter > 0.5) texel = brio_threePoint(uv);
                    s.baseColor = COLOR.rgb * texel.rgb + vec3(0.0, 0.0, max(vRise * 20.0, 0.0));
                }`,
        },
        wgsl: {
            vertex: `#include <brio/retro>
                struct BrioParameters { uGrid: vec2f };
                struct BrioVaryings { affine: vec3f, rise: f32 };
                fn clip(position: ptr<function, vec4f>) {
                    if (parameters.uGrid.x > 0.0) { *position = brio_snap(*position, parameters.uGrid); }
                    varyings.affine = brio_affine(UV, (*position).w);
                    varyings.rise = (*position).y / RESOLUTION.y;
                }`,
            fragment: `#include <brio/retro>
                struct BrioParameters { uAffine: f32, uFilter: f32 };
                struct BrioVaryings { affine: vec3f, rise: f32 };
                fn surface(s: ptr<function, BrioSurface>) {
                    let uv = select((*s).uv, brio_affineUv(varyings.affine), parameters.uAffine > 0.5);
                    var texel = sampleMap(uv);
                    if (parameters.uFilter > 0.5) { texel = brio_threePoint(uv); }
                    (*s).baseColor = COLOR.rgb * texel.rgb + vec3f(0.0, 0.0, max(varyings.rise * 20.0, 0.0));
                }`,
        },
    });

/** The still scene with one shader on every object. `textured: false`: the hook reads a texture that is not there. */
function retro(parameters, { textured = true, ...options } = {}) {
    const base = still({ ...(textured ? { map: { filter: "nearest" } } : {}), ...options });
    return {
        ...base,
        preload: () => {
            const assets = base.preload();
            const shader = retroShader();
            for (const asset of assets) {
                if (!(asset instanceof B.BrioMaterial)) continue;
                asset.shader = shader;
                Object.assign(asset.parameters, {
                    uGrid: [0, 0],
                    uAffine: 0,
                    uFilter: 0,
                    ...parameters,
                });
            }
            return [...assets, shader];
        },
    };
}

/**
 * A panorama that looks different on every side: red ahead (-Z), green to the right (+X), blue behind and yellow to the
 * left, lighter above and dark below, with a small lamp far brighter than white up on the right.
 */
function panorama() {
    const width = 512;
    const height = 256;
    const sides = [
        [0.1, 0.15, 0.9],
        [0.9, 0.7, 0.1],
        [0.9, 0.12, 0.1],
        [0.1, 0.7, 0.2],
    ];
    const data = new Float32Array(width * height * 3);
    for (let y = 0; y < height; y++) {
        const up = Math.cos(((y + 0.5) / height) * Math.PI);
        for (let x = 0; x < width; x++) {
            const turn = (x + 0.5) / width;
            const side = sides[Math.round(turn * 4) % 4];
            const lamp = Math.hypot((turn - 0.68) * 2, (y + 0.5) / height - 0.25) < 0.03;
            for (let c = 0; c < 3; c++) {
                const color = up > 0 ? side[c] + (1 - side[c]) * up : side[c] * (1 + up);
                data[(y * width + x) * 3 + c] = lamp ? 60 : color;
            }
        }
    }
    return B.BrioEnvironment.fromData("env_sides", data, width, height);
}

/**
 * Balls from mirror to rough, of metal and of plastic, with no light but the one of an environment. `surroundings` makes it
 * and the sky, when the scene starts: each takes a while, and every test imports this page.
 */
function balls(surroundings, view = {}, { lit = false, effects = [] } = {}) {
    const materials = [0, 0.2, 0.45, 0.7, 1].flatMap((roughness) =>
        [1, 0].map(
            (metalness) =>
                new B.BrioMaterial(`mat_${roughness}_${metalness}`, {
                    color: metalness ? "#e8d8b0" : "#c04848",
                    shading: "standard",
                    roughness,
                    metalness,
                }),
        ),
    );
    return {
        preload: () => [
            B.BrioMesh.createSphere("mesh_ball", 0.5, 32),
            B.BrioMesh.createBox("mesh_box", 0.7),
            ...materials,
            new B.BrioMaterial("mat_plain", { color: "#ffffff" }),
            new B.BrioMaterial("mat_glass", { color: "#80c0ff", opacity: 0.4, shading: "unlit" }),
        ],
        load: () => [
            camera({
                position: { x: 0, y: 0.6, z: 5 },
                target: { x: 0, y: 0, z: 0 },
                ...surroundings(),
                ...view,
            }),
            ...(lit ? sunAndFill(false) : [new B.BrioLight("none", "ambient", { intensity: 0 })]),
            ...materials.map((material, i) =>
                place(
                    new B.BrioObject3D(`ball_${i}`, "mesh_ball", material.name),
                    (i >> 1) * 1.1 - 2.2,
                    i % 2 ? -0.6 : 0.6,
                    0,
                ),
            ),
            place(new B.BrioObject3D("plain", "mesh_box", "mat_plain"), 0, 1.75, 0, 0.6),
            place(new B.BrioObject3D("glass", "mesh_box", "mat_glass"), 1.6, 1.75, 0, 0.3),
        ],
        then: (game) => {
            game.cameras3D.get("cam").effects.push(...effects);
        },
    };
}

/** Every scene by name: `preload` and `load` callbacks of a `"3d"` game, and the canvas `size`. */
export const scenes = {
    unlit: still({ material: { shading: "unlit" } }),
    smooth: still({ material: { shading: "smooth" } }),
    flat: still({ material: { shading: "flat" } }),
    standard: still({ material: { shading: "standard", roughness: 0.35, metalness: 0.4 } }),
    environment: balls(() => ({ environment: panorama(), sky: panorama() })),
    "environment-studio": balls(() => ({ environment: B.BrioEnvironment.studio("env_studio") }), {
        clearColor: "#30343c",
        toneMapping: "aces",
    }),
    "environment-effects": balls(
        () => ({
            environment: B.BrioEnvironment.gradient("env_dusk", {
                top: "#20304f",
                horizon: "#f0a070",
                bottom: "#2a2420",
            }),
            sky: panorama(),
        }),
        { environmentIntensity: 2, toneMapping: "neutral", exposure: 1.2 },
        { lit: true, effects: [new B.BrioBloom()] },
    ),
    "environment-ortho": balls(
        () => ({
            environment: panorama(),
            // Not the picture that the balls mirror, which would hide their outline
            sky: B.BrioEnvironment.gradient("env_deep", {
                top: "#102040",
                horizon: "#3060a0",
                bottom: "#081018",
            }),
        }),
        { projection: "orthographic", orthoSize: 2.4 },
    ),
    toon: still({ material: { shading: "toon" }, shadow: true, more: lamps }),
    "vertex-light": still({ material: { shading: "vertex" }, shadow: true, more: lamps }),
    "vertex-light-texture": still({
        map: {},
        material: { ...maps(), shading: "vertex", doubleSided: true },
        more: manyLamps,
    }),
    "retro-snap": retro({ uGrid: [40, 30] }, { textured: false }),
    "retro-affine": retro({ uAffine: 1 }),
    "retro-filter": retro({ uFilter: 1 }),
    "toon-maps": still({ map: {}, material: { ...maps(), shading: "toon", toonSteps: 5 } }),
    emissive: still({
        material: { shading: "standard", emissive: "#3060ff", emissiveIntensity: 0.6 },
    }),
    wireframe: still({ material: { wireframe: true } }),
    texture: still({ map: {}, material: { shading: "smooth" } }),
    "texture-nearest": still({ map: { filter: "nearest" } }),
    "texture-clamp": still({ map: { wrap: "clamp" } }),
    // Each axis wraps in its own way, and blocks up close do not flicker on the far part of the floor
    "texture-options": still({
        map: { wrapU: "mirror", wrapV: "clamp", magFilter: "nearest" },
        floorMap: { wrapU: "clamp", wrapV: "mirror", filter: "nearest", minFilter: "linear" },
    }),
    "texture-data": still({
        map: { filter: "nearest", mipmaps: true },
        floorMap: { mipmaps: false },
        image: checks,
    }),
    "alpha-test": still({
        map: { filter: "nearest" },
        material: { alphaCutoff: 0.6, doubleSided: true },
    }),
    transparent: still({ material: { opacity: 0.45, shading: "standard" } }),
    "material-maps": still({ map: {}, material: maps() }),
    "material-maps-shadow": still({
        material: { ...maps(), doubleSided: true, normalScale: 0.6 },
        shadow: true,
    }),
    "material-maps-skinned": bentRow([boundTube("relief", {}, maps())]),
    "mesh-layout": laidOut(still({ map: {}, material: maps(), shadow: true })),
    "mesh-layout-late": laidOutLate(still({ map: {}, material: maps(), shadow: true })),
    "mesh-layout-colors": laidOut(vertexColors, maps),
    "mesh-layout-skinned": laidOut(bentRow([boundTube("relief", {}, maps())])),
    "mesh-layout-hooks": laidOut(still({ map: {}, shadow: true }), () => ({ shader: laid() })),
    blend: still({ map: {}, material: { shading: "standard", alphaMode: "blend" } }),
    "double-sided": still({ material: { doubleSided: true, shading: "flat" } }),
    shadow: still({ material: { shading: "standard", roughness: 0.6 }, shadow: true }),
    "shadow-spot": still({
        material: { shading: "standard", roughness: 0.6 },
        more: () => [
            new B.BrioLight("spot", "spot", {
                position: { x: -3, y: 4, z: 3 },
                direction: { x: 0.65, y: -0.8, z: -0.55 },
                angle: 0.5,
                intensity: 45,
                range: 14,
                castShadow: true,
            }),
        ],
    }),
    "shadow-point": still({
        more: () => [
            new B.BrioLight("lamp", "point", {
                position: { x: 0.1, y: 1.6, z: 0.5 },
                intensity: 5,
                range: 9,
                castShadow: true,
            }),
        ],
    }),
    // A sun with cascades, a spot and a lamp share the texture
    "shadow-mixed": still({
        material: { shading: "toon" },
        shadow: { cascades: 3, range: 20, resolution: 512 },
        more: () => [
            new B.BrioLight("spot", "spot", {
                position: { x: -3, y: 4, z: 3 },
                direction: { x: 0.65, y: -0.8, z: -0.55 },
                angle: 0.5,
                color: "#ff8060",
                intensity: 30,
                range: 14,
                castShadow: true,
                shadow: { strength: 0.7 },
            }),
            new B.BrioLight("lamp", "point", {
                position: { x: 0.1, y: 1.6, z: 0.5 },
                color: "#80b0ff",
                intensity: 4,
                castShadow: true,
                shadow: { distance: 12, resolution: 256 },
            }),
        ],
    }),
    "shadow-vertex": still({
        material: { shading: "vertex" },
        shadow: { cascades: 2, range: 20 },
    }),
    "shadow-edge": still({
        material: { shading: "standard", roughness: 0.6 },
        shadow: true,
        shadowSize: 1.5,
    }),
    lamps: still({ material: { shading: "standard", roughness: 0.4 }, more: lamps }),
    "many-lamps": still({ material: { shading: "standard", roughness: 0.4 }, more: manyLamps }),
    "translucent-clear": still({ view: { clearColor: "rgba(200, 40, 40, 0.4)" } }),
    "no-clear": still({ view: { clearColor: undefined } }),
    "custom-shader": still({
        material: {
            shading: "standard",
            shader: stripes(),
            parameters: {
                uAmount: 0.8,
                uScale: [6, 3],
                uTint: "#40c0ff",
                uBand: [1, 0.9, 0.8, 0.5],
                uSwell: 0.08,
            },
        },
    }),
    "light-plain": still({ shadow: true, more: lamps }),
    "light-hook": still({ material: { shader: ownLambert() }, shadow: true, more: lamps }),
    "light-hook-vertex": still({
        material: { shading: "vertex", shader: ownLambert() },
        shadow: true,
        more: lamps,
    }),
    "light-ramp": still({
        material: {
            shading: "standard",
            roughness: 0.4,
            shader: ramp(),
            parameters: { uDusk: "#7050c0" },
        },
        shadow: { cascades: 2, range: 20 },
        more: lamps,
    }),
    "texture-hook": still({
        material: { color: "#ffffff", shader: ownTexture(), parameters: { uImage: texture({}) } },
        floorMap: {},
    }),
    "texture-hook-layers": still({
        material: {
            shader: layered(),
            parameters: {
                uImage: texture({}),
                uHeight: new B.BrioTexture("height", reliefArt[1]),
            },
        },
        shadow: true,
    }),
    "texture-hook-maps": still({
        map: {},
        material: {
            ...maps(),
            shader: ownTexture(),
            parameters: { uImage: texture({ filter: "nearest" }) },
        },
    }),
    "bare-mesh": bareMesh,
    "vertex-colors": vertexColors,
    waves: waves(false),
    "waves-late": waves(true),
    morphs: morphs(),
    instances,
    skinning,
    binding: binding(),
    levels,
    sprites,
    layers,
    particles,
    tints,
    lights2d,
    sway,
    "sway-3d": sway3d,
    "shadow-shapes": shadowShapes(),
    "shadow-shapes-spot": shadowShapes(() => [
        new B.BrioLight("spot", "spot", {
            position: { x: -2, y: 4, z: 4 },
            direction: { x: 0.45, y: -0.8, z: -0.75 },
            angle: 0.6,
            intensity: 40,
            range: 14,
            castShadow: true,
        }),
    ]),
    "shadow-shapes-skinned": bentRow([
        boundTube("leaning", {}, { shader: leaning(), parameters: { uLean: 0.1 } }),
    ]),
    split: split(240),
    "split-odd": split(241),
    scaled: scaled("linear"),
    "scaled-nearest": scaled("nearest"),
    "scaled-layers": scaledLayers,
    // Fewer pixels, smaller shadow maps and no glow, but the vignette stays (X-03)
    "quality-low": (() => {
        const scene = still({
            shadow: true,
            view: { effects: [new B.BrioBloom({ threshold: 0.2 }), new B.BrioVignette()] },
            more: lamps,
        });
        return {
            ...scene,
            load: (game) => {
                game.rendering.quality = "low";
                return scene.load(game);
            },
        };
    })(),
    "effect-bloom": effects(() => [new B.BrioBloom()]),
    "effect-vignette": effects(() => [new B.BrioVignette({ strength: 0.9, color: "#300010" })]),
    "effect-grading": effects(() => [
        new B.BrioColorGrading({ image: new B.BrioTexture("table", warmTable), strength: 0.9 }),
    ]),
    "effect-pixelate": effects(() => [new B.BrioPixelate({ size: 7 })]),
    "effect-dither": effects(() => [new B.BrioDither({ levels: 4, size: 2 })]),
    "effect-custom": effects(() => [
        new B.BrioScreenEffect({
            shader: shift(),
            parameters: { uShift: [0.03, 0.02], uGrid: "#202020" },
            image: texture({ filter: "nearest", wrap: "clamp" }),
        }),
    ]),
    "effect-scene-stage": {
        ...effects(
            () => [
                new B.BrioBloom({ radius: 0.3 }),
                new B.BrioScreenEffect({
                    shader: shift(),
                    parameters: { uShift: [0.02, 0], uGrid: "#404040" },
                    stage: "scene",
                }),
                new B.BrioVignette(),
                new B.BrioPixelate({ size: 3 }),
            ],
            { toneMapping: "neutral" },
        ),
        reach: 3,
    },
    "effect-fxaa": effects(() => [new B.BrioFXAA()]),
    "effect-fxaa-scaled": {
        ...effects(() => [new B.BrioFXAA({ softness: 1 }), new B.BrioVignette()], {
            renderScale: 0.5,
        }),
        reach: 2,
    },
    "effect-none": effects(() => [new B.BrioVignette({ strength: 0 })]),
    "effect-clear": effects(() => [new B.BrioBloom()], { clearColor: undefined }),
    "effect-split": splitEffects(),
    "effect-layers": layersEffects,
};
for (const mode of ["linear", "exponential", "exponential2"]) {
    scenes[`fog-${mode}`] = still({
        view: { fog: { mode, color: "#c8d2dc", near: 3, far: 14, density: 0.12 } },
    });
}
for (const toneMapping of ["reinhard", "aces", "agx", "neutral"]) {
    scenes[`tone-${toneMapping}`] = still({
        material: { shading: "standard", emissive: "#ffffff", emissiveIntensity: 0.4 },
        view: { toneMapping, exposure: 1.4 },
    });
    scenes[`effect-${toneMapping}`] = effects(() => [new B.BrioBloom({ intensity: 0.3 })], {
        toneMapping,
        exposure: 1.4,
    });
}

/** Resolves when the shaders of a WebGPU backend have been accepted or replaced. */
export async function settle(backend) {
    if (backend instanceof WebGPUBackend) await backend.shadersSettled();
}

/** The standard scene with a `BrioShader` of `options` on its box (none without them), after its shaders settled. */
export async function startShader(options, backend) {
    const container = document.createElement("div");
    const game = new B.BrioGame({
        width: 240,
        height: 180,
        container,
        dimension: "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
        antialias,
    });
    game.preload(() => [
        ...scenes.standard.preload().filter((asset) => asset.name !== "mat"),
        new B.BrioMaterial("mat", {
            color: "#d08040",
            ...(options ? { shader: new B.BrioShader("shd_test", options) } : {}),
        }),
    ]);
    game.load(scenes.standard.load);
    await game.ready();
    game.renderFrame();
    await settle(game.renderBackend);
    game.renderFrame();
    return game;
}

/** Starts `scene` on `backend` and draws one frame (and another after `scene.then`); throws when the cascade ended on another backend. */
export async function start(scene, backend) {
    const container = document.createElement("div");
    document.body.append(container);
    const [width, height] = scene.size ?? [240, 180];
    const game = new B.BrioGame({
        width,
        height,
        container,
        dimension: scene.dimension ?? "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
        antialias,
    });
    game.preload(scene.preload);
    game.load(() => scene.load(game));
    await game.ready();
    const actual = game.renderBackend?.backendType;
    if (actual !== backend) throw new Error(`expected ${backend}, the game runs on ${actual}`);
    game.renderFrame();
    if (scene.then) {
        scene.then(game);
        game.renderFrame();
    }
    return game;
}

/** Pixels of the canvas of `game`. */
export function pixels(game) {
    const { canvas } = game;
    return canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height);
}

/**
 * Compares two images of one size.
 *
 * @returns `off2` and `off8`: pixels with a channel that differs by more than 2 and 8 levels; `max`: the largest
 * difference; `flatMax`: the largest one away from edges (where the 3x3 neighborhood of both images varies by at most
 * 16 levels), so antialiasing differences do not hide a wrong shade; `colors`: distinct colors of `a`
 *
 * @param reach Pixels to each side in that neighborhood: more for images enlarged in blocks
 */
export function compare(a, b, reach = 1) {
    if (a.width !== b.width || a.height !== b.height) throw new Error("the image sizes differ");
    const { width, height } = a;
    const result = { pixels: width * height, off2: 0, off8: 0, max: 0, flatMax: 0, colors: 0 };
    for (let i = 0; i < a.data.length; i += 4) {
        let difference = 0;
        for (let c = 0; c < 4; c++) {
            difference = Math.max(difference, Math.abs(a.data[i + c] - b.data[i + c]));
        }
        if (difference === 0) continue;
        if (difference > 2) result.off2++;
        if (difference > 8) result.off8++;
        result.max = Math.max(result.max, difference);
        if (difference > result.flatMax && neighborhoodRange(a, b, i / 4, reach) <= 16) {
            result.flatMax = difference;
        }
    }
    result.colors = new Set(new Uint32Array(a.data.buffer)).size;
    return result;
}

/** Largest range of one channel over the pixels up to `reach` away from pixel `index` in both images. */
function neighborhoodRange(a, b, index, reach) {
    const x = index % a.width;
    const y = Math.floor(index / a.width);
    let range = 0;
    for (let c = 0; c < 4; c++) {
        let low = 255;
        let high = 0;
        for (let v = Math.max(0, y - reach); v <= Math.min(a.height - 1, y + reach); v++) {
            for (let u = Math.max(0, x - reach); u <= Math.min(a.width - 1, x + reach); u++) {
                const at = (v * a.width + u) * 4 + c;
                low = Math.min(low, a.data[at], b.data[at]);
                high = Math.max(high, a.data[at], b.data[at]);
            }
        }
        range = Math.max(range, high - low);
    }
    return range;
}

/** Draws the scene `name` with WebGL2 and with WebGPU and compares the images. */
export async function compareScene(name) {
    const webgl2 = await start(scenes[name], "webgl2");
    const webgpu = await start(scenes[name], "webgpu");
    await settle(webgpu.renderBackend);
    const result = {
        ...compare(pixels(webgl2), pixels(webgpu), scenes[name].reach),
        drawCalls: [webgl2.renderStats.drawCalls3D, webgpu.renderStats.drawCalls3D],
        triangles: [webgl2.renderStats.triangles3D, webgpu.renderStats.triangles3D],
        images: [webgl2.canvas.toDataURL(), webgpu.canvas.toDataURL()],
    };
    webgl2.end();
    webgpu.end();
    return result;
}

/** Decodes an image file into pixels. */
export async function decode(url) {
    const image = new Image();
    image.src = url;
    await image.decode();
    const canvas = new OffscreenCanvas(image.naturalWidth, image.naturalHeight);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(image, 0, 0);
    return ctx.getImageData(0, 0, canvas.width, canvas.height);
}
