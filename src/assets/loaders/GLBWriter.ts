import {
    sampleTrack,
    type BrioAnimationClip,
    type BrioAnimationTrack,
    type BrioTrackInterpolation,
} from "../../animation/BrioAnimationClip";
import type { BrioSkeleton, BrioSkin } from "../../animation/BrioSkeleton";
import { BrioConsole } from "../../debugging/BrioConsole";
import { parseCanvasColor, srgbToLinear } from "../../rendering/color";
import type { CSSColor } from "../../tools/base_types";
import type { BrioMaterial, BrioMaterialMap } from "../BrioMaterial";
import type { BrioMesh, BrioMorphTarget } from "../BrioMesh";
import type { BrioTexture } from "../BrioTexture";
import { gltfSamplerOf } from "./gltfSampler";
import type { ParsedModelNode } from "./OBJLoader";

/** What `writeGLB()` writes: the content of a `BrioModel`. */
export interface GLBSource {
    readonly name: string;
    readonly meshes: readonly BrioMesh[];
    readonly materials: readonly BrioMaterial[];
    /** Name of the material of each mesh, `""` for none. */
    readonly meshMaterials: readonly string[];
    readonly nodes: readonly ParsedModelNode[];
    readonly skeleton: BrioSkeleton | undefined;
    readonly skins: readonly (BrioSkin | undefined)[];
    readonly clips: readonly BrioAnimationClip[];
}

/** An object of the JSON chunk. Only this file writes it, so its members need no type. */
type Item = Record<string, unknown>;

const BYTE_TYPES = { FLOAT: 5126, UNSIGNED_SHORT: 5123, UNSIGNED_INT: 5125 } as const;
/** `bufferView.target` of vertex attributes and of indices. */
const ARRAY_BUFFER = 34962;
const ELEMENT_ARRAY_BUFFER = 34963;
const TYPE_SIZES = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 } as const;
const INTERPOLATIONS: Readonly<Record<BrioTrackInterpolation, string>> = {
    linear: "LINEAR",
    step: "STEP",
    cubic: "CUBICSPLINE",
};

/** Collects the binary chunk, and the views and accessors that describe it. */
class BinaryChunk {
    readonly views: Item[] = [];
    readonly accessors: Item[] = [];
    readonly #parts: Uint8Array[] = [];
    /** Accessor of each array written, so meshes that share one store it once. */
    readonly #known = new Map<ArrayBufferView, number>();
    byteLength: number = 0;

    addView(data: ArrayBufferView, target?: number): number {
        this.#parts.push(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
        this.views.push({
            buffer: 0,
            byteOffset: this.byteLength,
            byteLength: data.byteLength,
            ...(target === undefined ? {} : { target }),
        });
        this.byteLength += Math.ceil(data.byteLength / 4) * 4;
        return this.views.length - 1;
    }

    addAccessor(
        data: Float32Array | Uint16Array | Uint32Array,
        type: keyof typeof TYPE_SIZES,
        target?: number,
        bounds: boolean = false,
    ): number {
        const known = this.#known.get(data);
        if (known !== undefined) return known;
        const size = TYPE_SIZES[type];
        const componentType =
            data instanceof Float32Array
                ? BYTE_TYPES.FLOAT
                : data instanceof Uint16Array
                  ? BYTE_TYPES.UNSIGNED_SHORT
                  : BYTE_TYPES.UNSIGNED_INT;
        const accessor: Item = {
            bufferView: this.addView(data, target),
            componentType,
            count: data.length / size,
            type,
        };
        if (bounds) {
            const min = new Array<number>(size).fill(Infinity);
            const max = new Array<number>(size).fill(-Infinity);
            for (let i = 0; i < data.length; i++) {
                min[i % size] = Math.min(min[i % size], data[i]);
                max[i % size] = Math.max(max[i % size], data[i]);
            }
            Object.assign(accessor, { min, max });
        }
        this.accessors.push(accessor);
        this.#known.set(data, this.accessors.length - 1);
        return this.accessors.length - 1;
    }

    write(out: Uint8Array): void {
        let offset = 0;
        for (const part of this.#parts) {
            out.set(part, offset);
            offset += Math.ceil(part.byteLength / 4) * 4;
        }
    }
}

/** `normals` with every one of length 1, as the format asks: the same array when nothing changes. */
function unitNormals(normals: Float32Array): Float32Array {
    let out = normals;
    for (let i = 0; i < normals.length; i += 3) {
        const length = Math.hypot(normals[i], normals[i + 1], normals[i + 2]);
        if (Math.abs(length - 1) < 1e-4) continue;
        if (out === normals) out = normals.slice();
        for (let c = 0; c < 3; c++)
            out[i + c] = length > 0 ? normals[i + c] / length : c === 1 ? 1 : 0;
    }
    return out;
}

/** `tangents` with directions of length 1 and a side of 1 or -1, as the format asks. */
function unitTangents(tangents: Float32Array): Float32Array {
    const out = tangents.slice();
    for (let i = 0; i < out.length; i += 4) {
        const length = Math.hypot(out[i], out[i + 1], out[i + 2]);
        for (let c = 0; c < 3; c++) out[i + c] = length > 0 ? out[i + c] / length : c === 0 ? 1 : 0;
        out[i + 3] = out[i + 3] < 0 ? -1 : 1;
    }
    return out;
}

/** Linear color factors of a CSS color. */
function linearColor(color: CSSColor, where: string): number[] {
    const channels = parseCanvasColor(color);
    if (!channels) {
        BrioConsole.report("warn", `BrioModel.toGLB: ${where} '${color}' was written as white.`);
        return [1, 1, 1];
    }
    return channels.slice(0, 3).map((v) => srgbToLinear(v / 255));
}

/** Bytes of the image of a texture: those of its file when they can be read again, or else a new PNG. */
async function encodeTexture(texture: BrioTexture): Promise<Blob | undefined> {
    const url = texture.element.src;
    if (url && typeof fetch === "function") {
        try {
            const response = await fetch(url);
            const blob = await response.blob();
            if (response.ok && /^image\/(png|jpeg)$/.test(blob.type)) return blob;
        } catch {
            // The pixels may still be readable
        }
    }
    try {
        const { width, height } = texture;
        const image = texture.bitmap ?? texture.element;
        if (typeof OffscreenCanvas !== "function" || !(width > 0) || !(height > 0))
            return undefined;
        const canvas = new OffscreenCanvas(width, height);
        canvas.getContext("2d")?.drawImage(image, 0, 0);
        return await canvas.convertToBlob({ type: "image/png" });
    } catch {
        return undefined;
    }
}

/** glTF `materials`, with the images they use. */
async function writeMaterials(
    source: GLBSource,
    bin: BinaryChunk,
    short: (name: string) => string,
    extensions: Set<string>,
): Promise<{ materials: Item[]; textures: Item[]; samplers: Item[]; images: Item[] }> {
    const textures: Item[] = [];
    const samplers: Item[] = [];
    const images: Item[] = [];
    const written = new Map<BrioTexture, number | undefined>();
    const textureOf = async (texture: BrioTexture): Promise<number | undefined> => {
        if (written.has(texture)) return written.get(texture);
        const blob = await encodeTexture(texture);
        let index: number | undefined;
        if (blob) {
            const bytes = new Uint8Array(await blob.arrayBuffer());
            images.push({ bufferView: bin.addView(bytes), mimeType: blob.type });
            samplers.push({ ...gltfSamplerOf(texture) });
            index = textures.push({ source: images.length - 1, sampler: samplers.length - 1 }) - 1;
        } else {
            BrioConsole.report(
                "warn",
                `BrioModel.toGLB: the texture '${texture.src}' of model '${source.name}' was left out: its pixels cannot be read here.`,
            );
        }
        written.set(texture, index);
        return index;
    };
    const materials: Item[] = [];
    for (const material of source.materials) {
        const where = `the color of material '${material.name}'`;
        const { opacity, alphaCutoff, shading } = material;
        const texture = material.texture && (await textureOf(material.texture));
        const normalMap = material.normalMap && (await textureOf(material.normalMap));
        const surfaceMap =
            material.metallicRoughnessMap && (await textureOf(material.metallicRoughnessMap));
        const occlusionMap = material.occlusionMap && (await textureOf(material.occlusionMap));
        const emissiveMap = material.emissiveMap && (await textureOf(material.emissiveMap));
        const isStandard = shading === "standard";
        const setOf = (map: BrioMaterialMap): Item =>
            material.uvs2Maps.includes(map) ? { texCoord: 1 } : {};
        const item: Item = {
            name: short(material.name),
            pbrMetallicRoughness: {
                baseColorFactor: [...linearColor(material.color, where), opacity],
                metallicFactor: isStandard ? material.metalness : 0,
                roughnessFactor: isStandard ? material.roughness : 1,
                ...(texture === undefined
                    ? {}
                    : { baseColorTexture: { index: texture, ...setOf("texture") } }),
                ...(surfaceMap === undefined
                    ? {}
                    : {
                          metallicRoughnessTexture: {
                              index: surfaceMap,
                              ...setOf("metallicRoughnessMap"),
                          },
                      }),
            },
        };
        if (normalMap !== undefined) {
            item.normalTexture = {
                index: normalMap,
                scale: material.normalScale,
                ...setOf("normalMap"),
            };
        }
        if (occlusionMap !== undefined) {
            item.occlusionTexture = {
                index: occlusionMap,
                strength: material.occlusionStrength,
                ...setOf("occlusionMap"),
            };
        }
        if (emissiveMap !== undefined) {
            item.emissiveTexture = { index: emissiveMap, ...setOf("emissiveMap") };
        }
        const emissive = linearColor(material.emissive, `the light of material '${material.name}'`);
        if (emissive.some((v) => v > 0)) item.emissiveFactor = emissive;
        if (material.alphaMode === "mask") Object.assign(item, { alphaMode: "MASK", alphaCutoff });
        else if (material.alphaMode === "blend" || opacity < 1) item.alphaMode = "BLEND";
        if (material.doubleSided) item.doubleSided = true;
        const extras: Item = {};
        if (material.emissiveIntensity !== 1) {
            extras.KHR_materials_emissive_strength = {
                emissiveStrength: Math.max(0, material.emissiveIntensity),
            };
        }
        if (shading === "unlit") extras.KHR_materials_unlit = {};
        for (const name of Object.keys(extras)) extensions.add(name);
        if (Object.keys(extras).length > 0) item.extensions = extras;
        materials.push(item);
    }
    return { materials, textures, samplers, images };
}

/** The morph targets of a node, by the bones that carry their weights. */
interface MorphedNode {
    readonly node: number;
    readonly bones: readonly number[];
    /** Weight of each target while no track moves it. */
    readonly rest: readonly number[];
}

/**
 * The tracks of the morph targets of one node as one glTF channel, which has a weight for every target in each key. Tracks
 * with other keys are read at the moments of all of them.
 */
function writeWeights(
    morphed: MorphedNode,
    tracks: ReadonlyMap<number, BrioAnimationTrack>,
    bin: BinaryChunk,
): Item {
    const { bones, rest } = morphed;
    const own = bones.map((bone) => tracks.get(bone));
    const [first] = own.filter((track) => track !== undefined);
    const count = bones.length;
    const same = own.every(
        (track) =>
            track?.interpolation === first.interpolation &&
            track.times.length === first.times.length &&
            track.times.every((time, k) => time === first.times[k]),
    );
    if (same) {
        const keys = first.values.length / 3;
        const values = new Float32Array(keys * count);
        own.forEach((track, t) => {
            if (!track) return;
            for (let k = 0; k < keys; k++) values[k * count + t] = track.values[k * 3];
        });
        return {
            input: bin.addAccessor(first.times, "SCALAR", undefined, true),
            output: bin.addAccessor(values, "SCALAR"),
            interpolation: INTERPOLATIONS[first.interpolation],
        };
    }
    const moments = new Set(own.flatMap((track) => (track ? Array.from(track.times) : [])));
    const times = Float32Array.from([...moments].sort((a, b) => a - b));
    const values = new Float32Array(times.length * count);
    const value = new Float32Array(4);
    const cursors = new Uint32Array(1);
    own.forEach((track, t) => {
        times.forEach((time, k) => {
            if (track) sampleTrack(track, Float64Array.of(time, 0), cursors, 0, value, 0);
            values[k * count + t] = track ? value[0] : rest[t];
        });
    });
    return {
        input: bin.addAccessor(times, "SCALAR", undefined, true),
        output: bin.addAccessor(values, "SCALAR"),
        interpolation: "LINEAR",
    };
}

/** glTF `skins` and `animations`; `nodeOfBone` gives the node written for each bone. */
function writeRig(
    source: GLBSource,
    bin: BinaryChunk,
    nodeOfBone: ReadonlyMap<number, number>,
    morphed: readonly MorphedNode[],
): { skins: Item[]; skinAt: Map<number, number>; animations: Item[] } {
    const skins: Item[] = [];
    const skinAt = new Map<number, number>();
    source.skins.forEach((skin, i) => {
        const joints = skin && Array.from(skin.joints, (bone) => nodeOfBone.get(bone));
        if (!skin || !joints?.length || joints.includes(undefined)) return;
        const inverse = skin.inverseBind.slice();
        // Inverting leaves tiny errors in the last row, which the format wants exact
        for (let k = 0; k < inverse.length; k += 16) {
            inverse[k + 3] = inverse[k + 7] = inverse[k + 11] = 0;
            inverse[k + 15] = 1;
        }
        skinAt.set(i, skins.length);
        skins.push({
            name: skin.name,
            joints,
            inverseBindMatrices: bin.addAccessor(inverse, "MAT4"),
        });
    });

    const animations: Item[] = [];
    for (const clip of source.clips) {
        // The format allows one channel per property: the last track wins, as when the clip plays
        const channels = new Map<string, Item>();
        const samplers: Item[] = [];
        const weights = new Map<number, BrioAnimationTrack>();
        let lastKey = 0;
        for (const track of clip.tracks) {
            lastKey = Math.max(lastKey, track.times[track.times.length - 1]);
            const bone = track.boneIndex ?? source.skeleton?.boneIndex(track.bone) ?? -1;
            if (morphed.some(({ bones }) => bones.includes(bone))) {
                weights.set(bone, track);
                continue;
            }
            const node = nodeOfBone.get(bone);
            if (node === undefined) {
                BrioConsole.report(
                    "warn",
                    `BrioModel.toGLB: clip '${clip.name}' moves '${track.bone}', which model '${source.name}' does not have; the track was left out.`,
                );
                continue;
            }
            samplers.push({
                input: bin.addAccessor(track.times, "SCALAR", undefined, true),
                output: bin.addAccessor(track.values, track.path === "rotation" ? "VEC4" : "VEC3"),
                interpolation: INTERPOLATIONS[track.interpolation],
            });
            channels.set(`${node}/${track.path}`, {
                sampler: samplers.length - 1,
                target: { node, path: track.path },
            });
        }
        for (const target of morphed) {
            if (!target.bones.some((bone) => weights.has(bone))) continue;
            samplers.push(writeWeights(target, weights, bin));
            channels.set(`${target.node}/weights`, {
                sampler: samplers.length - 1,
                target: { node: target.node, path: "weights" },
            });
        }
        if (channels.size === 0) continue;
        // What the format has no place for, read back by the loader of the engine
        const brio: Item = {};
        if (!clip.loop) brio.loop = false;
        if (clip.duration !== lastKey) brio.duration = clip.duration;
        if (clip.events.length > 0) {
            brio.events = clip.events.map(({ time, name }) => ({ time, name }));
        }
        animations.push({
            name: clip.name,
            channels: [...channels.values()],
            samplers,
            ...(Object.keys(brio).length > 0 ? { extras: { brio } } : {}),
        });
    }
    return { skins, skinAt, animations };
}

/**
 * Writes the content of a model as a binary glTF 2.0 file.
 *
 * @param source Content of the model
 * @returns The bytes of the `.glb` file
 * @internal
 */
export async function writeGLB(source: GLBSource): Promise<Uint8Array<ArrayBuffer>> {
    const prefix = `${source.name}/`;
    // The loader puts the name of the model before those of meshes and materials
    const short = (name: string): string =>
        name.startsWith(prefix) && name.length > prefix.length ? name.slice(prefix.length) : name;
    const bin = new BinaryChunk();
    const extensions = new Set<string>();
    const look = await writeMaterials(source, bin, short, extensions);
    const materialAt = new Map(source.materials.map((material, i) => [material.name, i]));

    const sourceNodes: readonly ParsedModelNode[] =
        source.nodes.length > 0
            ? source.nodes
            : source.meshes.map((mesh, i) => ({
                  name: short(mesh.name),
                  parent: -1,
                  translation: { x: 0, y: 0, z: 0 },
                  rotation: { x: 0, y: 0, z: 0, w: 1 },
                  scale: { x: 1, y: 1, z: 1 },
                  meshes: [i],
                  joint: false,
              }));
    const nodeOfBone = new Map<number, number>();
    sourceNodes.forEach((node, i) => {
        if (node.bone !== undefined) nodeOfBone.set(node.bone, i);
    });
    const targetsOf = (node: ParsedModelNode): readonly BrioMorphTarget[] =>
        source.meshes[node.meshes[0]]?.morphTargets ?? [];
    const morphed = sourceNodes.flatMap((node, i): MorphedNode[] => {
        const { morphBones: bones, morphWeights } = node;
        if (!bones) return [];
        const rest = targetsOf(node).map(({ weight }, t) => morphWeights?.[t] ?? weight ?? 0);
        return [{ node: i, bones, rest }];
    });
    const { skins, skinAt, animations } = writeRig(source, bin, nodeOfBone, morphed);

    const isSkinned = new Set<number>();
    for (const node of sourceNodes) {
        if (node.skin === undefined || !skinAt.has(node.skin)) continue;
        for (const index of [...node.meshes, ...(node.lod?.meshes ?? [])]) isSkinned.add(index);
    }
    const readsSecondUVs = new Set(
        source.materials.filter((m) => m.uvs2Maps.length > 0).map((m) => m.name),
    );
    const primitiveOf = (index: number): Item | undefined => {
        const mesh = source.meshes[index];
        if (!mesh || mesh.vertexCount === 0 || mesh.triangleCount === 0) return undefined;
        const attributes: Item = {
            POSITION: bin.addAccessor(mesh.positions, "VEC3", ARRAY_BUFFER, true),
        };
        if (mesh.normals.length === mesh.positions.length) {
            const normals = unitNormals(mesh.normals);
            attributes.NORMAL = bin.addAccessor(normals, "VEC3", ARRAY_BUFFER);
        }
        if (mesh.uvs.length === mesh.vertexCount * 2 && mesh.uvs.some((v) => v !== 0)) {
            attributes.TEXCOORD_0 = bin.addAccessor(mesh.uvs, "VEC2", ARRAY_BUFFER);
        }
        const secondUVs = readsSecondUVs.has(source.meshMaterials[index] ?? "");
        if (mesh.uvs2 || secondUVs) {
            // A map that reads coordinates the mesh does not have makes an invalid file: it gets a copy of the first ones,
            // which is what the engine reads then
            const uvs2 = mesh.uvs2 ?? mesh.uvs;
            if (uvs2.length === mesh.vertexCount * 2) {
                attributes.TEXCOORD_0 ??= bin.addAccessor(mesh.uvs, "VEC2", ARRAY_BUFFER);
                attributes.TEXCOORD_1 = bin.addAccessor(uvs2, "VEC2", ARRAY_BUFFER);
            }
        }
        if (mesh.tangents && attributes.NORMAL !== undefined) {
            const tangents = unitTangents(mesh.tangents);
            attributes.TANGENT = bin.addAccessor(tangents, "VEC4", ARRAY_BUFFER);
        }
        if (mesh.colors) {
            attributes.COLOR_0 = bin.addAccessor(mesh.colors, "VEC4", ARRAY_BUFFER);
        }
        if (mesh.joints && mesh.weights && isSkinned.has(index)) {
            attributes.JOINTS_0 = bin.addAccessor(mesh.joints, "VEC4", ARRAY_BUFFER);
            attributes.WEIGHTS_0 = bin.addAccessor(mesh.weights, "VEC4", ARRAY_BUFFER);
        }
        // The highest 16-bit index means "start again" to a GPU
        const wide = mesh.indices instanceof Uint16Array && mesh.vertexCount > 0xffff;
        const indices = wide ? Uint32Array.from(mesh.indices) : mesh.indices;
        const material = materialAt.get(source.meshMaterials[index] ?? "");
        return {
            attributes,
            indices: bin.addAccessor(indices, "SCALAR", ELEMENT_ARRAY_BUFFER),
            ...(material === undefined ? {} : { material }),
            ...(mesh.morphTargets.length === 0
                ? {}
                : {
                      targets: mesh.morphTargets.map(({ positions, normals }) => ({
                          POSITION: bin.addAccessor(positions, "VEC3", ARRAY_BUFFER, true),
                          ...(normals && {
                              NORMAL: bin.addAccessor(normals, "VEC3", ARRAY_BUFFER),
                          }),
                      })),
                  }),
        };
    };

    // A node that draws several meshes needs one glTF mesh with a primitive for each
    const meshes: Item[] = [];
    const meshAt = new Map<string, number | undefined>();
    const addMesh = (list: readonly number[]): number | undefined => {
        const key = list.join();
        if (meshAt.has(key)) return meshAt.get(key);
        const primitives = list.map(primitiveOf).filter((p) => p !== undefined);
        const name = list.length === 1 ? short(source.meshes[list[0]]?.name ?? "") : undefined;
        // The format has one list of weights for all the primitives of a mesh
        const targets = source.meshes[list[0]]?.morphTargets ?? [];
        const morphs = targets.length > 0 && {
            weights: targets.map(({ weight }) => weight ?? 0),
            extras: { targetNames: targets.map((target) => target.name) },
        };
        const index =
            primitives.length > 0
                ? meshes.push({ ...(name && { name }), primitives, ...morphs }) - 1
                : undefined;
        meshAt.set(key, index);
        return index;
    };
    // In the order of the model, so that reading the file gives the same order
    const groups = new Map<number, readonly number[]>();
    for (const node of sourceNodes)
        if (node.meshes.length > 1) groups.set(node.meshes[0], node.meshes);
    const grouped = new Set([...groups.values()].flat());
    source.meshes.forEach((_, i) => {
        const group = groups.get(i);
        if (group) addMesh(group);
        else if (!grouped.has(i)) addMesh([i]);
    });

    const lights: Item[] = [];
    const nodes: Item[] = sourceNodes.map((node) => {
        const { translation: t, rotation: r, scale: s } = node;
        const item: Item = { name: node.name };
        if (t.x !== 0 || t.y !== 0 || t.z !== 0) item.translation = [t.x, t.y, t.z];
        if (r.x !== 0 || r.y !== 0 || r.z !== 0 || r.w !== 1) item.rotation = [r.x, r.y, r.z, r.w];
        if (s.x !== 1 || s.y !== 1 || s.z !== 1) item.scale = [s.x, s.y, s.z];
        const mesh = node.meshes.length > 0 ? addMesh(node.meshes) : undefined;
        if (mesh !== undefined) {
            item.mesh = mesh;
            const skin = node.skin === undefined ? undefined : skinAt.get(node.skin);
            if (skin !== undefined) item.skin = skin;
            const { morphWeights } = node;
            if (morphWeights && targetsOf(node).length > 0) item.weights = [...morphWeights];
        }
        if (node.light) {
            const { type, color, intensity, range, angle, penumbra } = node.light;
            const light: Item = {
                type,
                color: linearColor(color, `the color of the light of node '${node.name}'`),
                intensity: intensity * Math.PI,
            };
            if (range > 0 && type !== "directional") light.range = range;
            if (type === "spot") {
                // The inner cone has to be smaller than the outer one
                const innerConeAngle = angle * Math.min(1 - penumbra, 1 - 1e-6);
                light.spot = { innerConeAngle, outerConeAngle: angle };
            }
            item.extensions = { KHR_lights_punctual: { light: lights.push(light) - 1 } };
            extensions.add("KHR_lights_punctual");
        }
        return item;
    });
    const roots: number[] = [];
    sourceNodes.forEach((node, i) => {
        if (node.parent < 0) roots.push(i);
        else {
            const parent = nodes[node.parent];
            parent.children = [...((parent.children as number[] | undefined) ?? []), i];
        }
        const levels = node.lod?.meshes.map((mesh) => addMesh([mesh]));
        if (!node.lod || !levels || levels.includes(undefined)) return;
        const { name, mesh: _, extensions: own, children: __, ...placement } = nodes[i];
        const ids = levels.map(
            (mesh, k) =>
                nodes.push({ name: `${String(name)}_LOD${k + 1}`, ...placement, mesh }) - 1,
        );
        nodes[i].extensions = { ...(own as Item | undefined), MSFT_lod: { ids } };
        if (node.lod.screenSizes) nodes[i].extras = { MSFT_screencoverage: node.lod.screenSizes };
        extensions.add("MSFT_lod");
    });

    const document: Item = {
        asset: { version: "2.0", generator: "BrioJS" },
        scene: 0,
        // An empty list is not valid glTF
        scenes: [{ name: source.name, ...(roots.length > 0 ? { nodes: roots } : {}) }],
    };
    const lists = {
        extensionsUsed: [...extensions],
        nodes,
        meshes,
        ...look,
        skins,
        animations,
        accessors: bin.accessors,
        bufferViews: bin.views,
        buffers: bin.byteLength > 0 ? [{ byteLength: bin.byteLength }] : [],
    };
    for (const [key, list] of Object.entries(lists)) if (list.length > 0) document[key] = list;
    if (lights.length > 0) document.extensions = { KHR_lights_punctual: { lights } };

    const json = new TextEncoder().encode(JSON.stringify(document));
    const jsonLength = Math.ceil(json.byteLength / 4) * 4;
    const binLength = bin.byteLength > 0 ? 8 + bin.byteLength : 0;
    const out = new Uint8Array(20 + jsonLength + binLength);
    const header = new DataView(out.buffer);
    // "glTF", version 2, then each chunk with its length and its name ("JSON", "BIN")
    [0x46546c67, 2, out.byteLength, jsonLength, 0x4e4f534a].forEach((value, i) => {
        header.setUint32(i * 4, value, true);
    });
    out.fill(0x20, 20, 20 + jsonLength);
    out.set(json, 20);
    if (binLength > 0) {
        header.setUint32(20 + jsonLength, bin.byteLength, true);
        header.setUint32(24 + jsonLength, 0x004e4942, true);
        bin.write(out.subarray(28 + jsonLength));
    }
    return out;
}
