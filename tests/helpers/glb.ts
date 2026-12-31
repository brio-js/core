import type { GLTFDocument } from "../../src/assets/loaders/GLBLoader";

/** An entry of one of the arrays of a glTF document (`GLTFItem<"accessors">` is an accessor). */
export type GLTFItem<K extends GLTFArrayKey> = NonNullable<GLTFDocument[K]>[number];

/** A glTF document with meshes and no nodes: the loader reads its meshes directly. */
export type GLTFMeshFixture = GLTFDocument &
    Pick<GLTFFixture, "asset" | "buffers" | "bufferViews" | "accessors" | "meshes">;

/** The members of a glTF document that are arrays of objects. */
type GLTFArrayKey =
    | "buffers"
    | "bufferViews"
    | "accessors"
    | "nodes"
    | "scenes"
    | "skins"
    | "animations"
    | "materials"
    | "meshes"
    | "textures"
    | "images";

/**
 * A glTF document built by a test: the core arrays are present, so a test can rewrite `json.accessors[0]` without
 * checking for them first. It is still a `GLTFDocument`, so the loaders read it as they read a file.
 */
export interface GLTFFixture extends GLTFDocument {
    asset: { version: string };
    buffers: GLTFItem<"buffers">[];
    bufferViews: GLTFItem<"bufferViews">[];
    accessors: GLTFItem<"accessors">[];
    meshes: GLTFItem<"meshes">[];
    nodes: GLTFItem<"nodes">[];
    scenes: GLTFItem<"scenes">[];
}

/**
 * Packs a glTF JSON document and its binary buffer into a GLB 2.0 container (header + JSON chunk + BIN chunk).
 *
 * @param json glTF JSON root (its `buffers[0].byteLength` should match `bin`)
 * @param bin Binary chunk payload
 * @returns GLB `ArrayBuffer`
 */
export function buildGLB(json: object, bin: Uint8Array): ArrayBuffer {
    const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const jsonLength = Math.ceil(jsonBytes.byteLength / 4) * 4;
    const binLength = Math.ceil(bin.byteLength / 4) * 4;
    const total = 12 + 8 + jsonLength + 8 + binLength;

    const buffer = new ArrayBuffer(total);
    const view = new DataView(buffer);
    const bytes = new Uint8Array(buffer);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, total, true);

    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true);
    bytes.fill(0x20, 20, 20 + jsonLength);
    bytes.set(jsonBytes, 20);

    const binHeader = 20 + jsonLength;
    view.setUint32(binHeader, binLength, true);
    view.setUint32(binHeader + 4, 0x004e4942, true);
    bytes.set(bin, binHeader + 8);
    return buffer;
}

/**
 * Concatenates typed arrays into one 4-byte aligned binary buffer and returns the `bufferViews` describing them.
 *
 * @param parts Typed arrays (or raw bytes) in order
 * @returns The packed bytes and one `{ byteOffset, byteLength }` view per part
 */
export function packBuffers(parts: ArrayBufferView[]): {
    bin: Uint8Array;
    views: { buffer: number; byteOffset: number; byteLength: number }[];
} {
    const views: { buffer: number; byteOffset: number; byteLength: number }[] = [];
    let offset = 0;
    for (const part of parts) {
        views.push({ buffer: 0, byteOffset: offset, byteLength: part.byteLength });
        offset += Math.ceil(part.byteLength / 4) * 4;
    }
    const bin = new Uint8Array(offset);
    parts.forEach((part, i) => {
        bin.set(new Uint8Array(part.buffer, part.byteOffset, part.byteLength), views[i].byteOffset);
    });
    return { bin, views };
}

/**
 * A two-bone strip along +Y: bone `Root` at the origin and `Tip` one unit up, a quad strip of 6 vertices (rows at
 * y = 0, 1, 2) whose lower rows follow `Root` and the upper one `Tip`, and a one-second clip `Bend` that turns `Tip` by
 * 90 degrees around Z (with a `Root` lift of 2 at the end).
 */
export function buildSkinnedGLB(): ArrayBuffer {
    const positions = new Float32Array([
        -0.25, 0, 0, 0.25, 0, 0, -0.25, 1, 0, 0.25, 1, 0, -0.25, 2, 0, 0.25, 2, 0,
    ]);
    const joints = new Uint8Array(24);
    const weights = new Float32Array(24);
    for (let v = 0; v < 6; v++) {
        // The second influence is empty and names a joint that does not exist
        joints[v * 4] = v >= 4 ? 1 : 0;
        joints[v * 4 + 1] = 9;
        weights[v * 4] = 1;
    }
    const indices = new Uint16Array([0, 1, 2, 2, 1, 3, 2, 3, 4, 4, 3, 5]);
    const inverse = new Float32Array([
        1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, -1,
        0, 1,
    ]);
    const times = new Float32Array([0, 1]);
    const turn = new Float32Array([0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2]);
    const lift = new Float32Array([0, 0, 0, 0, 2, 0]);
    const { bin, views } = packBuffers([
        positions,
        joints,
        weights,
        indices,
        inverse,
        times,
        turn,
        lift,
    ]);
    const json: GLTFFixture = {
        asset: { version: "2.0" },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            { bufferView: 0, componentType: 5126, count: 6, type: "VEC3" },
            { bufferView: 1, componentType: 5121, count: 6, type: "VEC4" },
            { bufferView: 2, componentType: 5126, count: 6, type: "VEC4" },
            { bufferView: 3, componentType: 5123, count: 12, type: "SCALAR" },
            { bufferView: 4, componentType: 5126, count: 2, type: "MAT4" },
            { bufferView: 5, componentType: 5126, count: 2, type: "SCALAR" },
            { bufferView: 6, componentType: 5126, count: 2, type: "VEC4" },
            { bufferView: 7, componentType: 5126, count: 2, type: "VEC3" },
        ],
        meshes: [
            {
                name: "Strip",
                primitives: [
                    { attributes: { POSITION: 0, JOINTS_0: 1, WEIGHTS_0: 2 }, indices: 3 },
                ],
            },
        ],
        skins: [{ name: "StripSkin", joints: [2, 3], inverseBindMatrices: 4 }],
        nodes: [
            { name: "Armature", children: [1, 2] },
            { name: "Strip", mesh: 0, skin: 0, translation: [50, 0, 0] },
            { name: "Root", children: [3] },
            { name: "Tip", translation: [0, 1, 0] },
        ],
        scenes: [{ nodes: [0] }],
        animations: [
            {
                name: "Bend",
                channels: [
                    { sampler: 0, target: { node: 3, path: "rotation" } },
                    { sampler: 1, target: { node: 2, path: "translation" } },
                    { sampler: 1, target: { node: 1, path: "weights" } },
                ],
                samplers: [
                    { input: 5, output: 6 },
                    { input: 5, output: 7, interpolation: "LINEAR" },
                ],
            },
        ],
    };
    return buildGLB(json, bin);
}

/**
 * A file with what `buildSkinnedGLB()` lacks: a tree with every transform, a mesh of two primitives, a mesh two nodes
 * share, materials of every kind, the three lights, levels of detail (`MSFT_lod`), and cubic and stepped tracks.
 */
export function buildFeatureGLB(): ArrayBuffer {
    const triangle = (size: number): Float32Array =>
        new Float32Array([0, 0, 0, size, 0, 0, 0, size, 0]);
    const parts = [
        triangle(1),
        triangle(2),
        triangle(3),
        new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
        new Float32Array([0, 0, 1, 0, 0, 1]),
        new Uint16Array([0, 1, 2]),
        new Float32Array([0, 0.5]),
        // Each key: in-tangent, value, out-tangent
        new Float32Array([0, 0, 0, 1, 2, 3, 0, 1, 0, 0, 1, 0, 2, 3, 4, 0, 0, 0]),
        new Float32Array([1, 1, 1, 2, 2, 2]),
    ];
    const { bin, views } = packBuffers(parts);
    const positions = [0, 1, 2].map((bufferView) => ({
        bufferView,
        componentType: 5126,
        count: 3,
        type: "VEC3",
        min: [0, 0, 0],
        max: [bufferView + 1, bufferView + 1, 0],
    }));
    const primitive = (POSITION: number, material?: number) => ({
        attributes: { POSITION, NORMAL: 3, TEXCOORD_0: 4 },
        indices: 5,
        ...(material === undefined ? {} : { material }),
    });
    const half = Math.SQRT1_2;
    const json: GLTFFixture = {
        asset: { version: "2.0" },
        extensionsUsed: ["KHR_lights_punctual", "MSFT_lod", "KHR_materials_emissive_strength"],
        extensions: {
            KHR_lights_punctual: {
                lights: [
                    { type: "directional", color: [1, 0.5, 0.25], intensity: 3 },
                    { type: "point", intensity: 20, range: 7 },
                    { type: "spot", spot: { innerConeAngle: 0.2, outerConeAngle: 0.5 } },
                ],
            },
        },
        buffers: [{ byteLength: bin.byteLength }],
        bufferViews: views,
        accessors: [
            ...positions,
            { bufferView: 3, componentType: 5126, count: 3, type: "VEC3" },
            { bufferView: 4, componentType: 5126, count: 3, type: "VEC2" },
            { bufferView: 5, componentType: 5123, count: 3, type: "SCALAR" },
            {
                ...{ min: [0], max: [0.5] },
                bufferView: 6,
                componentType: 5126,
                count: 2,
                type: "SCALAR",
            },
            { bufferView: 7, componentType: 5126, count: 6, type: "VEC3" },
            { bufferView: 8, componentType: 5126, count: 2, type: "VEC3" },
        ],
        materials: [
            {
                name: "Glow",
                pbrMetallicRoughness: { baseColorFactor: [0.2, 0.4, 0.6, 1] },
                emissiveFactor: [1, 0.5, 0],
                extensions: { KHR_materials_emissive_strength: { emissiveStrength: 4 } },
                doubleSided: true,
            },
            { pbrMetallicRoughness: { baseColorFactor: [1, 0, 0, 0.5] }, alphaMode: "BLEND" },
            { name: "Leaf", alphaMode: "MASK", alphaCutoff: 0.3 },
        ],
        meshes: [
            { name: "Pair", primitives: [primitive(0, 0), primitive(1, 1)] },
            { name: "Shared", primitives: [primitive(0, 2)] },
            { name: "Middle", primitives: [primitive(1, 2)] },
            { name: "Far", primitives: [primitive(2, 2)] },
        ],
        nodes: [
            { name: "Root", translation: [1, 2, 3], children: [1, 2, 3, 4] },
            { name: "Turned", rotation: [0, half, 0, half], scale: [2, 2, -2], mesh: 0 },
            { name: "Copy", mesh: 1, extensions: { KHR_lights_punctual: { light: 1 } } },
            { name: "Lamp", extensions: { KHR_lights_punctual: { light: 2 } } },
            { name: "Tree", mesh: 1, extensions: { MSFT_lod: { ids: [5, 6] } } },
            { name: "Tree_1", mesh: 2 },
            { name: "Tree_2", mesh: 3 },
            { name: "Sun", extensions: { KHR_lights_punctual: { light: 0 } } },
        ],
        scenes: [{ nodes: [0, 7] }],
        animations: [
            {
                name: "Sway",
                channels: [
                    { sampler: 0, target: { node: 1, path: "translation" } },
                    { sampler: 1, target: { node: 4, path: "scale" } },
                ],
                samplers: [
                    { input: 6, output: 7, interpolation: "CUBICSPLINE" },
                    { input: 6, output: 8, interpolation: "STEP" },
                ],
            },
        ],
    };
    json.nodes[4].extras = { MSFT_screencoverage: [0.5, 0.2, 0.01] };
    return buildGLB(json, bin);
}
