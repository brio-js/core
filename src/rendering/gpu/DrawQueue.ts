import { BrioMaterial } from "../../assets/BrioMaterial";
import { BrioMesh } from "../../assets/BrioMesh";
import type { BrioShader } from "../../assets/BrioShader";
import type { BrioTexture } from "../../assets/BrioTexture";
import { definesFunction } from "../../assets/ShaderIncludes";
import type { Mat4 } from "../../math/index";
import { SHADOW_CAST, SHADOW_RECEIVE } from "../contracts/RenderBackend";
import { MAX_INSTANCES_PER_DRAW } from "./InstancePacking";
import {
    casterFeatures,
    FEATURE_LIT,
    FEATURE_PARTICLES,
    FEATURE_SKINNED,
    materialFeatures,
    meshFeatures,
} from "./MaterialFeatures";
import { packStateKey, RenderList, type RenderItem } from "./RenderList";
import type { RenderSubmission, SubmittedInstances, SubmittedSkin } from "./RenderSubmission";
import { SkinPalette } from "./SkinPalette";

/** One queued draw of a pass, sorted by the render list. @internal */
export interface DrawItem extends RenderItem {
    mesh: BrioMesh;
    material: BrioMaterial;
    world: Float32Array;
    /** `FEATURE_*` bits of the shader variant. */
    features: number;
    /** Object opacity (`transform.opacity`), multiplied with `material.opacity`. */
    opacity: number;
    /** Whether the item is drawn into the shadow map. */
    castsShadow: boolean;
    /** Whether the item only casts: the color passes skip it. */
    shadowOnly: boolean;
    /** Whether the item mixes with what is behind it, and not only covers it. */
    blended: boolean;
    /** Custom shader of the material, when the backend can use it. */
    shader: BrioShader | undefined;
    /** Instances of a `BrioInstancedMesh` draw (`SubmittedDraw.instances`); never merged with other items. */
    instances: SubmittedInstances | undefined;
    /** First joint matrix of the item in `DrawQueue.skins`, `-1` for a rigid one. */
    skinBase: number;
    /** Bounding sphere in the world, for the shadow maps; a negative radius when unknown. */
    readonly sphere: Float64Array;
    /** The bits of `world`, to compare it. */
    readonly worldBits: Int32Array;
    /** Joint matrices or instances of the item, as the number of their object and its version (`0` without any). */
    poseId: number;
    poseVersion: number;
    /** `casterFeatures()` of an item that casts, `0` for one whose mesh is its shape. */
    castFeatures: number;
    /** Custom shader that bends the item in the shadow maps; they are drawn again on each frame, for it may use the time. */
    castShader: BrioShader | undefined;
}

/** What a queue asks its backend while it reads a submission. @internal */
export interface DrawQueueSource {
    /** `FEATURE_MAP` bits of the material's texture, `0` while it cannot be sampled in the current pass. */
    mapFeatures(material: BrioMaterial): number;
    /** The custom shader of the material that this backend can run, if any. */
    shaderOf(material: BrioMaterial): BrioShader | undefined;
    /** The vertex hook of `shader`, one that `shaderOf()` gave, in the language of the backend. */
    vertexHook(shader: BrioShader): string | undefined;
    /** Called once when a pass has more joints than the device can hold: the skins that do not fit draw unbent. */
    onSkinsFull(joints: number): void;
}

/** What a pooled draw item holds before its first use: an empty mesh and a default material, never drawn. */
let unusedMesh: BrioMesh | undefined;
let unusedMaterial: BrioMaterial | undefined;

function createDrawItem(): DrawItem {
    unusedMesh ??= new BrioMesh(
        "mesh_unused",
        new Float32Array(0),
        new Float32Array(0),
        new Float32Array(0),
        new Uint16Array(0),
    );
    unusedMaterial ??= new BrioMaterial("mat_unused");
    const world = new Float32Array(16);
    return {
        stateKey: 0,
        meshKey: 0,
        lightsLow: -1,
        lightsHigh: 0,
        depth: 0,
        mesh: unusedMesh,
        material: unusedMaterial,
        world,
        features: 0,
        opacity: 1,
        castsShadow: false,
        shadowOnly: false,
        blended: false,
        shader: undefined,
        instances: undefined,
        skinBase: -1,
        sphere: new Float64Array(4),
        worldBits: new Int32Array(world.buffer),
        poseId: 0,
        poseVersion: 0,
        castFeatures: 0,
        castShader: undefined,
    };
}

/**
 * The draws of one pass, read from a `RenderSubmission` and ordered for the GPU: which shader variant each one needs,
 * its sort key and depth, and where the runs that merge into one instanced draw end. It holds no graphics API state,
 * so every GPU backend orders and merges the same way.
 *
 * @internal
 */
export class DrawQueue {
    /** Sorted draws of the pass. */
    public readonly list = new RenderList<DrawItem>(createDrawItem);
    /** Whether runs of items sharing mesh, material and program merge (`RenderBackend.autoInstancing`). */
    public autoInstancing: boolean = true;
    /** `FEATURE_*` bits of every surface of the pass that takes light. */
    public litFeatures: number = 0;
    /** Joint matrices of the skinned draws of the pass. */
    public readonly skins: SkinPalette;
    readonly #source: DrawQueueSource;
    readonly #materialIds = new WeakMap<BrioMaterial, number>();
    #nextMaterialId: number = 1;
    /** Mesh ids for the render list's mesh grouping (`RenderItem.meshKey`). */
    readonly #meshIds = new WeakMap<BrioMesh, number>();
    #nextMeshId: number = 1;
    /** Which shaders have a `vertex()` hook, read from their source once per version. */
    readonly #bending = new WeakMap<BrioShader, { version: number; bends: boolean }>();
    /** Numbers of the textures, for the shadows of cut-out surfaces. */
    readonly #textureIds = new WeakMap<BrioTexture, number>();
    #nextTextureId: number = 1;
    /** Numbers of the instance sets, for `DrawItem.poseId`. */
    readonly #setIds = new WeakMap<SubmittedInstances, number>();
    #nextSetId: number = 1;
    /** Whether the pass queued items with instance data (cleared from the pool after the pass). */
    #instanceItems: boolean = false;

    /** @param source The backend that draws the queue */
    public constructor(source: DrawQueueSource) {
        this.#source = source;
        this.skins = new SkinPalette((joints) => source.onSkinsFull(joints));
    }

    /**
     * Queues every draw of `submission`: color draws and, while a light casts shadows, the draws that only cast.
     *
     * @param submission Draws of the pass; read now, so it can be reset right after
     * @param viewProjection Array holding the view-projection of the pass, which gives the depths to sort by
     * @param at Offset of the matrix in that array
     * @param shadows `FEATURE_*` bits of the surfaces that receive shadows, `0` while no light casts any
     */
    public submit(
        submission: Readonly<RenderSubmission>,
        viewProjection: Float32Array,
        at: number,
        shadows: number,
    ): void {
        const draws = submission.draws;
        for (let i = 0; i < submission.count; i++) {
            const draw = draws[i];
            if (draw.shadowOnly) {
                if (shadows === 0) continue;
                this.addCaster(
                    draw.mesh,
                    draw.material,
                    draw.world,
                    draw.instances,
                    draw.skin,
                    draw.sphere,
                );
            } else {
                this.add(
                    draw.mesh,
                    draw.material,
                    draw.world,
                    draw.opacity,
                    draw.shadowFlags,
                    viewProjection,
                    at,
                    shadows,
                    draw.instances,
                    draw.skin,
                    draw.lightsLow,
                    draw.lightsHigh,
                    draw.sphere,
                );
            }
        }
    }

    /** Queues one color draw; its depth for sorting comes from the view-projection of the pass (see `submit()`). */
    public add(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        opacity: number,
        shadowFlags: number,
        viewProjection: Float32Array,
        at: number,
        shadows: number,
        instances?: SubmittedInstances,
        skin?: SubmittedSkin,
        lightsLow: number = -1,
        lightsHigh: number = 0,
        sphere?: Float64Array,
    ): void {
        if (mesh.indices.length === 0 || opacity <= 0) return;
        if (instances && instances.count === 0) return;

        const item = this.list.next();
        item.mesh = mesh;
        item.material = material;
        item.world.set(worldMatrix);
        item.features =
            materialFeatures(material, this.#source.mapFeatures(material)) |
            meshFeatures(mesh, material);
        item.skinBase = this.#skinBase(mesh, skin);
        if (item.skinBase >= 0) item.features |= FEATURE_SKINNED;
        // Without instancing the list keeps its former order (state, then front-to-back across meshes). A set of
        // instances (key 0) sorts ahead of the single items of its state, so it never splits their runs
        item.meshKey = this.autoInstancing && !instances ? this.meshId(mesh) : 0;
        const vp = viewProjection;
        item.depth =
            vp[at + 3] * worldMatrix[12] +
            vp[at + 7] * worldMatrix[13] +
            vp[at + 11] * worldMatrix[14] +
            vp[at + 15];
        // Surfaces that take no light merge whatever lights are around them
        const lit = (item.features & FEATURE_LIT) !== 0;
        if (lit) item.features |= this.litFeatures;
        item.lightsLow = lit ? lightsLow : -1;
        item.lightsHigh = lit ? lightsHigh : 0;
        item.opacity = opacity;
        item.castsShadow = (shadowFlags & SHADOW_CAST) !== 0;
        item.shadowOnly = false;
        item.blended = material.alphaMode === "blend" || material.opacity * opacity < 1;
        item.instances = instances;
        this.#describeCaster(item, sphere, skin);
        if (instances) {
            this.#instanceItems = true;
            if (instances.particles) item.features |= FEATURE_PARTICLES;
        }
        item.shader = this.#source.shaderOf(material);
        item.castFeatures = 0;
        item.castShader = undefined;
        if (shadows !== 0 && item.castsShadow) this.#shapeCaster(item, item.features, item.shader);
        if (
            shadows !== 0 &&
            (shadowFlags & SHADOW_RECEIVE) !== 0 &&
            (item.features & FEATURE_LIT) !== 0
        ) {
            item.features |= shadows;
        }
        // Grouped by program (features), then material: the order of the former two-field comparison
        item.stateKey = packStateKey(item.features, this.materialId(material));

        this.list.push(item, item.blended);
    }

    /** Queues one draw for the shadow map only (call it only while a light casts shadows). */
    public addCaster(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        instances?: SubmittedInstances,
        skin?: SubmittedSkin,
        sphere?: Float64Array,
    ): void {
        if (mesh.indices.length === 0 || material.wireframe) return;
        if (instances && instances.count === 0) return;
        const item = this.list.next();
        item.mesh = mesh;
        item.material = material;
        item.world.set(worldMatrix);
        item.features = 0;
        item.skinBase = this.#skinBase(mesh, skin);
        item.meshKey = this.autoInstancing && !instances ? this.meshId(mesh) : 0;
        item.lightsLow = -1;
        item.lightsHigh = 0;
        item.depth = 0;
        item.opacity = 1;
        item.castsShadow = true;
        item.shadowOnly = true;
        item.blended = false;
        item.shader = undefined;
        item.instances = instances;
        if (instances) this.#instanceItems = true;
        this.#describeCaster(item, sphere, skin);
        let features =
            materialFeatures(material, this.#source.mapFeatures(material)) |
            meshFeatures(mesh, material);
        if (item.skinBase >= 0) features |= FEATURE_SKINNED;
        this.#shapeCaster(item, features, this.#source.shaderOf(material));
        item.stateKey = 0;
        this.list.push(item, false);
    }

    /**
     * Index after the last opaque item that merges with the one at `start`: the list groups items by program, material,
     * then mesh, so a run of one mesh is consecutive. `start + 1` when nothing merges.
     */
    public opaqueRunEnd(start: number): number {
        const opaque = this.list.opaque;
        const item = opaque[start];
        let end = start + 1;
        if (!this.autoInstancing || item.instances || item.material.wireframe) return end;
        const limit = Math.min(this.list.opaqueCount, start + MAX_INSTANCES_PER_DRAW);
        while (end < limit) {
            const next = opaque[end];
            // The state key already implies program and material; the material and opacity are compared too, because
            // the first item's values are uploaded for the whole run
            if (
                next.shadowOnly ||
                next.instances ||
                next.stateKey !== item.stateKey ||
                next.mesh !== item.mesh ||
                next.material !== item.material ||
                next.opacity !== item.opacity ||
                next.lightsLow !== item.lightsLow ||
                next.lightsHigh !== item.lightsHigh ||
                next.shader !== item.shader
            ) {
                break;
            }
            end++;
        }
        return end;
    }

    /**
     * Index after the last of `count` shadow casters that merges with the one at `start`. Casters are grouped by mesh
     * within a material (the color order), and only the mesh and the culling matter to the map.
     */
    public casterRunEnd(casters: readonly DrawItem[], start: number, count: number): number {
        const item = casters[start];
        let end = start + 1;
        if (!this.autoInstancing || item.instances) return end;
        const limit = Math.min(count, start + MAX_INSTANCES_PER_DRAW);
        while (end < limit) {
            const next = casters[end];
            if (
                next.instances ||
                next.mesh !== item.mesh ||
                next.skinBase < 0 !== item.skinBase < 0 ||
                next.material.doubleSided !== item.material.doubleSided ||
                next.castFeatures !== item.castFeatures ||
                (item.castFeatures !== 0 && next.material !== item.material)
            ) {
                break;
            }
            end++;
        }
        return end;
    }

    /**
     * Empties the queue after a pass. Pooled items must not keep instance data alive (its GPU copy is freed when the
     * object is collected).
     */
    public reset(): void {
        const list = this.list;
        if (this.#instanceItems) {
            this.#instanceItems = false;
            for (let i = 0; i < list.opaqueCount; i++) list.opaque[i].instances = undefined;
            const transparent = list.transparent;
            for (let i = 0; i < list.transparentCount; i++) transparent[i].instances = undefined;
        }
        list.reset();
        this.skins.reset();
    }

    /** Place of `skin` in `skins`; `-1` without one, or for a mesh that does not name joints. */
    #skinBase(mesh: BrioMesh, skin: SubmittedSkin | undefined): number {
        return skin && mesh.joints && mesh.weights ? this.skins.assign(skin) : -1;
    }

    /** Chooses what draws `item`, a surface with the bits `features`, into the shadow maps. */
    #shapeCaster(item: DrawItem, features: number, shader: BrioShader | undefined): void {
        const bent = shader !== undefined && this.#bends(shader);
        item.castFeatures = casterFeatures(features, bent);
        item.castShader = bent ? shader : undefined;
    }

    /** Whether the hook of `shader` moves vertices before they are projected. */
    #bends(shader: BrioShader): boolean {
        let known = this.#bending.get(shader);
        if (known?.version !== shader.version) {
            const bends = definesFunction(this.#source.vertexHook(shader), "vertex");
            known = { version: shader.version, bends };
            this.#bending.set(shader, known);
        }
        return known.bends;
    }

    /** Writes what the shadow maps want to know about `item`, whose instances are set already. */
    #describeCaster(
        item: DrawItem,
        sphere: Float64Array | undefined,
        skin: SubmittedSkin | undefined,
    ): void {
        if (sphere) item.sphere.set(sphere);
        else item.sphere[3] = -1;
        const { instances } = item;
        item.poseId = 0;
        item.poseVersion = 0;
        if (instances) {
            let id = this.#setIds.get(instances);
            if (id === undefined) this.#setIds.set(instances, (id = this.#nextSetId++));
            item.poseId = id;
            item.poseVersion = instances.version;
        } else if (skin && item.skinBase >= 0) {
            item.poseId = skin.id;
            item.poseVersion = skin.version;
        }
    }

    /** Number of `mesh`, the same for as long as it lives. */
    public meshId(mesh: BrioMesh): number {
        let id = this.#meshIds.get(mesh);
        if (id === undefined) {
            id = this.#nextMeshId++;
            this.#meshIds.set(mesh, id);
        }
        return id;
    }

    /** Number of `texture`, the same for as long as it lives; `0` without one. */
    public textureId(texture: BrioTexture | undefined): number {
        if (!texture) return 0;
        let id = this.#textureIds.get(texture);
        if (id === undefined) {
            id = this.#nextTextureId++;
            this.#textureIds.set(texture, id);
        }
        return id;
    }

    /** Number of `material`, the same for as long as it lives. */
    public materialId(material: BrioMaterial): number {
        let id = this.#materialIds.get(material);
        if (id === undefined) {
            id = this.#nextMaterialId++;
            this.#materialIds.set(material, id);
        }
        return id;
    }
}
