import { BrioLOD, MAX_LOD_LEVELS } from "./BrioLOD";
import { BrioMesh } from "./BrioMesh";
import { BrioMaterial, type MaterialShadingMode } from "./BrioMaterial";
import { Vec3 } from "../math/vec3";
import { Matrix4, type Mat4 } from "../math/index";
import type { BrioAnimationClip } from "../animation/BrioAnimationClip";
import { BrioAnimator } from "../animation/BrioAnimator";
import { BONE_FLOATS, BrioPose, BrioSkin, type BrioSkeleton } from "../animation/BrioSkeleton";
import { bendVertices } from "../animation/skinning";
import { BrioLight } from "../objects/BrioLight";
import { BrioObject3D } from "../objects/BrioObject3D";
import { BrioSkinnedMesh } from "../objects/BrioSkinnedMesh";
import { BROWSER_FILES, type AssetFiles } from "./assetFetch";
import type { ParsedModelData, ParsedModelNode } from "./loaders/OBJLoader";
import {
    registerModelExtension,
    supportedModelExtensions,
    type BrioModelExtensionHandler,
} from "./loaders/extensions";

/**
 * Supported 3D model container and geometry formats.
 */
export type ModelFormat = "glb" | "gltf" | "obj" | "auto";

/**
 * Configuration options for creating and loading a `BrioModel`.
 */
export interface BrioModelOptions {
    /** Explicit file format override (`"glb"`, `"gltf"`, `"obj"`, or `"auto"`). */
    format?: ModelFormat;
    /** Optional companion Wavefront `.mtl` material file path or raw text (for `.obj` models). */
    mtlSource?: string;
    /**
     * glTF only: bakes the node transforms into the mesh vertices and drops the scene tree, so `instantiate`
     * builds one flat object (defaults to `false`). See `GLTFLoadOptions.bake`.
     */
    bake?: boolean;
    /** glTF only: shading of the materials, in place of the one that the file suggests. See `GLTFLoadOptions.shading`. */
    shading?: MaterialShadingMode;
}

/**
 * What `BrioModel.instantiate()` creates besides the meshes.
 */
export interface BrioInstantiateOptions {
    /** Whether to create the lights of the file (glTF `KHR_lights_punctual`); `false` by default. */
    lights?: boolean;
    /** Multiplies the intensity of those lights (`1` by default). */
    lightScale?: number;
}

/** Skeleton of a model made in code, for `BrioModel.fromData()`. */
export interface BrioModelRig {
    /** Bones, whose rest pose the meshes were modeled in. */
    skeleton: BrioSkeleton;
    /**
     * Skin of the meshes with `joints` (defaults to `BrioSkin.fromRestPose()`, whose joints are the bones in order).
     * Meshes without joints do not move with the bones.
     */
    skin?: BrioSkin;
    /** Animations of the skeleton. */
    clips?: Iterable<BrioAnimationClip>;
}

/**
 * Axis-aligned bounding box (AABB) enclosing all vertices in a 3D model.
 */
export interface ModelBoundingBox {
    /** Minimum spatial coordinates `(minX, minY, minZ)`. */
    min: Vec3;
    /** Maximum spatial coordinates `(maxX, maxY, maxZ)`. */
    max: Vec3;
    /** Spatial extents `(width, height, depth)`. */
    size: Vec3;
    /** Center spatial coordinate `((min + max) / 2)`. */
    center: Vec3;
}

/**
 * 3D model asset (`BrioModel`) representing decoded geometry (`BrioMesh`), materials (`BrioMaterial`),
 * and bounding dimensions. Follows the unified BrioJS asset lifecycle (`preload()` -> `load()` -> `update()`).
 *
 * @example
 * ```ts
 * game.preload(() => [
 *     new BrioModel("mod_ship", "./assets/models/ship.glb"),
 * ]);
 *
 * game.load((assets) => {
 *     const shipModel = assets.getModel("mod_ship");
 *     const ship = new BrioObject3D("obj_ship", shipModel.primaryMesh?.name);
 *     return [ship];
 * });
 * ```
 */
export class BrioModel {
    readonly #name: string;
    readonly #url: string;
    readonly #options: BrioModelOptions;
    #format: ModelFormat;
    #meshes = new Map<string, BrioMesh>();
    #materials = new Map<string, BrioMaterial>();
    /** Material name bound to each mesh by the source format (glTF `primitive.material`). */
    #meshMaterials = new Map<string, string>();
    #nodes: ParsedModelNode[] = [];
    #warnings: string[] = [];
    #skeleton: BrioSkeleton | undefined;
    #skins: readonly (BrioSkin | undefined)[] = [];
    #clips = new Map<string, BrioAnimationClip>();
    #boundingBox: ModelBoundingBox = {
        min: { x: 0, y: 0, z: 0 },
        max: { x: 0, y: 0, z: 0 },
        size: { x: 0, y: 0, z: 0 },
        center: { x: 0, y: 0, z: 0 },
    };
    #isLoaded: boolean = false;

    static #emptyInstance?: BrioModel;

    /**
     * Creates a new `BrioModel` asset handle.
     *
     * @param name Unique model identifier
     * @param url URL path to the 3D file (`.glb`, `.gltf`, or `.obj`)
     * @param options Optional loading options
     */
    constructor(name: string, url: string, options: BrioModelOptions = {}) {
        this.#name = name;
        this.#url = url;
        this.#options = options;
        this.#format = options.format ?? "auto";
    }

    /** Unique identifier of the model asset. */
    public get name(): string {
        return this.#name;
    }

    /** Source URL path of the 3D model file. */
    public get url(): string {
        return this.#url;
    }

    /**
     * Configured file format. `"auto"` is replaced by the format detected from the URL extension when `load()` runs
     * (`.glb`, `.gltf` or `.obj`; any other extension is loaded as `"glb"`).
     */
    public get format(): ModelFormat {
        return this.#format;
    }

    /** Map of all decoded `BrioMesh` geometries keyed by mesh name. */
    public get meshes(): Map<string, BrioMesh> {
        return this.#meshes;
    }

    /** Map of all decoded `BrioMaterial` surfaces keyed by material name. */
    public get materials(): Map<string, BrioMaterial> {
        return this.#materials;
    }

    /** First or primary `BrioMesh` in this model, or `undefined` if none. */
    public get primaryMesh(): BrioMesh | undefined {
        for (const mesh of this.#meshes.values()) {
            return mesh;
        }
        return undefined;
    }

    /** First or primary `BrioMaterial` in this model, or `undefined` if none. */
    public get primaryMaterial(): BrioMaterial | undefined {
        for (const mat of this.#materials.values()) {
            return mat;
        }
        return undefined;
    }

    /** Combined axis-aligned bounding box enclosing all meshes in this model. */
    public get boundingBox(): ModelBoundingBox {
        return this.#boundingBox;
    }

    /**
     * Scene tree of a glTF model, parents before children (empty for OBJ models, models built with `fromData`, and
     * glTF models loaded with `bake: true`). Each node's `meshes` indexes the meshes in load order, which is the
     * iteration order of `meshes`.
     */
    public get nodes(): readonly ParsedModelNode[] {
        return this.#nodes;
    }

    /**
     * Bones of a glTF model: the joints of its skins and the nodes its animations move, with their ancestors.
     * `undefined` for a model without skins or animations (and with `bake: true`).
     */
    public get skeleton(): BrioSkeleton | undefined {
        return this.#skeleton;
    }

    /**
     * Animations of a glTF model by name. Every instance gets them in its `animator`; add clips here before
     * instantiating to share them, for example from a model that holds only animations for the same bones.
     *
     * @example
     * ```ts
     * console.log([...heroModel.clips.keys()]); // ["Idle", "Walk", "Run"]
     * ```
     */
    public get clips(): Map<string, BrioAnimationClip> {
        return this.#clips;
    }

    /** Skins of the model; `node.skin` is an index into them. `undefined` for one of the file that cannot be used. */
    public get skins(): readonly (BrioSkin | undefined)[] {
        return this.#skins;
    }

    /**
     * Equal for two models that load the same content.
     *
     * @internal Used by `game.preload()`.
     */
    public get sourceKey(): string {
        const { bake, mtlSource, format, shading } = this.#options;
        return `${this.#url}|${format ?? "auto"}|${bake ?? false}|${shading ?? ""}|${mtlSource ?? ""}`;
    }

    /** Non-fatal problems reported by the last `load()` (e.g. textures that failed to decode). */
    public get warnings(): readonly string[] {
        return this.#warnings;
    }

    /** Indicates whether this model's geometry and materials have finished loading. */
    public get isLoaded(): boolean {
        return this.#isLoaded;
    }

    /**
     * Asynchronously loads and decodes the 3D model asset.
     * Called automatically during `game.preload()`.
     *
     * @param files How the files are read; `game.preload()` passes its own
     * @returns This `BrioModel` instance once loading finishes
     */
    public async load(files: AssetFiles = BROWSER_FILES): Promise<this> {
        let detectedFormat = this.#format;
        if (detectedFormat === "auto") {
            const cleanUrl = this.#url.split("?")[0].toLowerCase();
            if (cleanUrl.endsWith(".glb")) {
                detectedFormat = "glb";
            } else if (cleanUrl.endsWith(".gltf")) {
                detectedFormat = "gltf";
            } else if (cleanUrl.endsWith(".obj")) {
                detectedFormat = "obj";
            } else {
                detectedFormat = "glb";
            }
            this.#format = detectedFormat;
        }

        let parsedData: ParsedModelData;

        // Loaders are imported on demand, so games that never load a model do not bundle them eagerly
        if (detectedFormat === "glb") {
            const { GLBLoader } = await import("./loaders/GLBLoader");
            parsedData = await GLBLoader.load(this.#url, this.#name, {
                bake: this.#options.bake,
                shading: this.#options.shading,
                fetch: files.fetch,
            });
        } else if (detectedFormat === "gltf") {
            const { GLTFLoader } = await import("./loaders/GLTFLoader");
            parsedData = await GLTFLoader.load(this.#url, this.#name, {
                bake: this.#options.bake,
                shading: this.#options.shading,
                fetch: files.fetch,
            });
        } else if (detectedFormat === "obj") {
            const { OBJLoader } = await import("./loaders/OBJLoader");
            parsedData = await OBJLoader.load(this.#url, {
                mtlSource: this.#options.mtlSource,
                modelName: this.#name,
                fetch: files.fetch,
            });
        } else {
            throw new Error(
                `Unsupported 3D model format '${detectedFormat}' for asset '${this.#name}'.`,
            );
        }

        return this.#take(parsedData);
    }

    /**
     * Takes the content of `other`, already loaded from the same file, instead of loading it again: both share meshes,
     * materials and clips.
     *
     * @internal Used by `game.preload()`.
     */
    public shareFrom(other: BrioModel): this {
        return this.#take({
            meshes: [...other.#meshes.values()],
            materials: [...other.#materials.values()],
            meshMaterials: [...other.#meshes.keys()].map(
                (name) => other.#meshMaterials.get(name) ?? "",
            ),
            nodes: [...other.#nodes],
            warnings: [...other.#warnings],
            skeleton: other.#skeleton,
            skins: [...other.#skins],
            clips: [...other.#clips.values()],
        });
    }

    /**
     * Shows a magenta box, for a file that failed to load.
     *
     * @internal Used by `game.preload()`.
     */
    public usePlaceholder(): this {
        const material = new BrioMaterial(`${this.#name}_placeholder`, {
            color: "#ff00ff",
            shading: "unlit",
        });
        return this.#take({
            meshes: [BrioMesh.createBox(`${this.#name}_placeholder`)],
            materials: [material],
            meshMaterials: [material.name],
        });
    }

    #take(parsedData: ParsedModelData): this {
        this.#meshes.clear();
        for (const mesh of parsedData.meshes) {
            this.#meshes.set(mesh.name, mesh);
        }

        this.#materials.clear();
        for (const mat of parsedData.materials) {
            this.#materials.set(mat.name, mat);
        }

        this.#meshMaterials.clear();
        parsedData.meshMaterials?.forEach((matName, i) => {
            const mesh = parsedData.meshes[i];
            if (mesh && matName) this.#meshMaterials.set(mesh.name, matName);
        });
        this.#nodes = parsedData.nodes ?? [];
        this.#warnings = parsedData.warnings ?? [];
        this.#skeleton = parsedData.skeleton;
        this.#skins = parsedData.skins ?? [];
        this.#clips.clear();
        for (const clip of parsedData.clips ?? []) this.#clips.set(clip.name, clip);

        this.#recomputeBoundingBox();
        this.#isLoaded = true;
        return this;
    }

    #recomputeBoundingBox(): void {
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        let hasVertices = false;

        const pose = this.#skeleton && new BrioPose(this.#skeleton);
        const include = (mesh: BrioMesh, world?: Mat4, skin?: BrioSkin): void => {
            if (mesh.positions.length === 0) return;
            hasVertices = true;
            if (pose && skin && mesh.joints) {
                // The rest pose may place the vertices far from where the file stores them
                const bent = new Float32Array(mesh.positions.length);
                bendVertices(mesh, pose.skinMatrices(skin), bent);
                for (let i = 0; i < bent.length; i += 3) {
                    minX = Math.min(minX, bent[i]);
                    minY = Math.min(minY, bent[i + 1]);
                    minZ = Math.min(minZ, bent[i + 2]);
                    maxX = Math.max(maxX, bent[i]);
                    maxY = Math.max(maxY, bent[i + 1]);
                    maxZ = Math.max(maxZ, bent[i + 2]);
                }
                return;
            }
            const bbox = mesh.computeBoundingBox();
            // A node's box is the model-space box of its mesh box's 8 transformed corners
            for (let c = 0; c < (world ? 8 : 2); c++) {
                const lx = c & 1 ? bbox.max.x : bbox.min.x;
                const ly = (world ? c & 2 : c & 1) ? bbox.max.y : bbox.min.y;
                const lz = (world ? c & 4 : c & 1) ? bbox.max.z : bbox.min.z;
                const m = world;
                const x = m ? m[0] * lx + m[4] * ly + m[8] * lz + m[12] : lx;
                const y = m ? m[1] * lx + m[5] * ly + m[9] * lz + m[13] : ly;
                const z = m ? m[2] * lx + m[6] * ly + m[10] * lz + m[14] : lz;
                if (x < minX) minX = x;
                if (y < minY) minY = y;
                if (z < minZ) minZ = z;
                if (x > maxX) maxX = x;
                if (y > maxY) maxY = y;
                if (z > maxZ) maxZ = z;
            }
        };

        // With a scene tree, the box covers every mesh where its nodes place it; otherwise the raw meshes
        const meshList = Array.from(this.#meshes.values());
        const worlds = this.#nodeWorldMatrices();
        let placed = false;
        for (let i = 0; i < this.#nodes.length; i++) {
            for (const index of this.#nodes[i].meshes) {
                const mesh = meshList[index];
                if (!mesh) continue;
                include(mesh, worlds[i], this.#skins[this.#nodes[i].skin ?? -1]);
                placed = true;
            }
        }
        if (!placed) for (const mesh of meshList) include(mesh);

        if (!hasVertices) {
            this.#boundingBox = {
                min: { x: 0, y: 0, z: 0 },
                max: { x: 0, y: 0, z: 0 },
                size: { x: 0, y: 0, z: 0 },
                center: { x: 0, y: 0, z: 0 },
            };
            return;
        }

        this.#boundingBox = {
            min: { x: minX, y: minY, z: minZ },
            max: { x: maxX, y: maxY, z: maxZ },
            size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
            center: {
                x: (minX + maxX) * 0.5,
                y: (minY + maxY) * 0.5,
                z: (minZ + maxZ) * 0.5,
            },
        };
    }

    /** Model-space matrix of every node (`parent world * T * R * S`), indexed like `nodes`. */
    #nodeWorldMatrices(): Mat4[] {
        const worlds: Mat4[] = [];
        for (const node of this.#nodes) {
            const local = Matrix4.fromRotationTranslationScale(
                Matrix4.create(),
                node.rotation,
                node.translation,
                node.scale,
            );
            const parent = worlds[node.parent];
            worlds.push(parent ? Matrix4.multiply(local, parent, local) : local);
        }
        return worlds;
    }

    /**
     * Instantiates this model as a scene graph `BrioObject3D` entity, with a `"solid"` box collider matching the
     * model bounding box on the root. A model without meshes yields an empty object without collider.
     *
     * A glTF model recreates its scene tree under the root: one object per node, named `<objectName>/<node name>`
     * (a repeated name gets a `_<n>` suffix) with the node's local transform. A node drawing one mesh holds it;
     * a node drawing several primitives gets one child per primitive (`<node object>_part_<index>`). Meshes drawn
     * by several nodes are shared, not copied. Joint nodes become objects only when they hold a mesh or have a
     * child that does or that is not a joint. A tree reduced to one root node with an identity transform is
     * flattened into the root.
     *
     * A model with a `skeleton` also gets an `animator` on the root, holding the model's `clips`: meshes bound to a
     * skin become `BrioSkinnedMesh` parts sharing its pose, and animated nodes move with it. Nothing plays until
     * `animator.play()`.
     *
     * Sibling nodes named `<name>_LOD0`, `<name>_LOD1` and so on, each with one mesh, become one object with a
     * `BrioLOD`, and so does a glTF node with the `MSFT_lod` extension, whose `MSFT_screencoverage` values become the
     * `screenSize` of the levels. Assign another to `object.lod` to change the sizes the levels switch at.
     *
     * The lights of a glTF file (`KHR_lights_punctual`) are left out unless `options.lights` asks for them: once a
     * scene has lights of its own, the default ones are gone. They belong to the object of their node.
     *
     * Models without a tree (OBJ, `fromData`, glTF with `bake: true`) give the root the mesh when there is one, or
     * one child per mesh (named `<objectName>_part_<index>`).
     *
     * @param objectName Unique entity name
     * @param options What to bring along with the meshes
     * @returns Instantiated `BrioObject3D` root entity
     * @example
     * ```ts
     * const ship = shipModel.instantiate("obj_ship");
     * // Lights exported in physical units are often too strong for a scene without exposure control
     * const street = streetModel.instantiate("obj_street", { lights: true, lightScale: 0.01 });
     * ```
     */
    public instantiate(objectName: string, options: BrioInstantiateOptions = {}): BrioObject3D {
        const meshesArr = Array.from(this.#meshes.values());
        if (meshesArr.length === 0) {
            return new BrioObject3D(objectName);
        }

        const nodes = this.#nodes;
        // Children follow their parents, so a reverse sweep marks the ancestors of every kept node
        const keep = new Array<boolean>(nodes.length).fill(false);
        let kept = 0;
        for (let i = nodes.length - 1; i >= 0; i--) {
            const node = nodes[i];
            if (!node.joint || node.meshes.length > 0) keep[i] = true;
            if (keep[i]) {
                kept++;
                if (node.parent >= 0) keep[node.parent] = true;
            }
        }
        const drawn = nodes.some((node, i) => keep[i] && node.meshes.length > 0);

        if (!drawn) return this.#instantiateFlat(objectName, meshesArr, meshesArr);
        if (kept === 1) {
            const only = nodes[keep.indexOf(true)];
            const rigid =
                only.bone === undefined &&
                only.morphWeights === undefined &&
                !this.#skins[only.skin ?? -1] &&
                !only.lod;
            if (
                only.parent < 0 &&
                rigid &&
                isIdentityTransform(only) &&
                !(options.lights && only.light)
            ) {
                const parts = only.meshes.map((i) => meshesArr[i]).filter((m) => m !== undefined);
                return this.#instantiateFlat(objectName, parts, meshesArr);
            }
        }

        const root = new BrioObject3D(objectName);
        const pose = this.#skeleton && new BrioPose(this.#skeleton);
        const animator = pose && new BrioAnimator(root, pose, this.#clips.values());
        root.animator = animator;
        const objects: BrioObject3D[] = [];
        const used = new Set<string>([objectName]);
        const unique = (base: string): string => {
            let name = base;
            for (let k = 1; used.has(name); k++) name = `${base}_${k}`;
            used.add(name);
            return name;
        };
        const levels = findLevels(nodes, keep);
        for (let i = 0; i < nodes.length; i++) {
            if (!keep[i] || levels.coarser.has(i)) continue;
            const node = nodes[i];
            const name = unique(`${objectName}/${node.name}`);
            const parts = node.meshes.filter((index) => meshesArr[index] !== undefined);
            const skin = this.#skins[node.skin ?? -1];
            const part = (partName: string, index: number): BrioObject3D => {
                const mesh = meshesArr[index];
                const material = this.#materialFor(mesh, index);
                const drawn =
                    pose && skin && mesh.joints
                        ? new BrioSkinnedMesh(partName, mesh.name, material, pose, skin)
                        : new BrioObject3D(partName, mesh.name, material);
                const { morphTargets } = mesh;
                if (morphTargets.length === 0) return drawn;
                const weights = drawn.useMorphs(morphTargets);
                morphTargets.forEach((target, t) => {
                    const weight = node.morphWeights?.[t];
                    if (weight !== undefined) weights.set(target.name, weight);
                    const bone = node.morphBones?.[t];
                    if (bone !== undefined) animator?.bindMorph(drawn, bone, target.name);
                });
                return drawn;
            };
            let object: BrioObject3D;
            if (parts.length === 1) {
                object = part(name, parts[0]);
            } else {
                object = new BrioObject3D(name);
                for (let k = 0; k < parts.length; k++) {
                    object.addChild(part(unique(`${name}_part_${k}`), parts[k]));
                }
            }
            object.transform.position = node.translation;
            object.transform.quaternion = node.rotation;
            object.transform.scale = node.scale;
            (objects[node.parent] ?? root).addChild(object);
            if (options.lights && node.light) {
                const { type, intensity, ...settings } = node.light;
                object.addLight(
                    new BrioLight(`${name}_light`, type, {
                        ...settings,
                        intensity: intensity * (options.lightScale ?? 1),
                        position: { x: 0, y: 0, z: 0 },
                        direction: { x: 0, y: 0, z: -1 },
                    }),
                );
            }
            objects[i] = object;
            const coarser = node.lod?.meshes ?? levels.of.get(i)?.map((n) => nodes[n].meshes[0]);
            if (coarser) {
                const sizes = node.lod?.screenSizes;
                object.lod = new BrioLOD(
                    [node.meshes[0], ...coarser].map((mesh, level, all) => {
                        return {
                            mesh: meshesArr[mesh].name,
                            material: this.#materialFor(meshesArr[mesh], mesh),
                            // Without sizes in the file: a quarter of the view, then a third of it each time, and
                            // the last level never goes away
                            screenSize:
                                sizes?.[level] ??
                                (level === all.length - 1 ? 0 : 0.25 / 3 ** level),
                        };
                    }),
                );
            }
            if (animator && node.bone !== undefined) animator.bindNode(object, node.bone);
        }

        root.addCollider3D("box", "solid", this.#boundingBox.center, this.#boundingBox.size);
        return root;
    }

    /** Material of `mesh`: the one its format bound (glTF), otherwise the material at `index` (or the first). */
    #materialFor(mesh: BrioMesh, index: number): string {
        const materials = Array.from(this.#materials.values());
        return this.#meshMaterials.get(mesh.name) ?? (materials[index] ?? materials[0])?.name ?? "";
    }

    /** `instantiate` without a scene tree: the root holds the only mesh, or one child per mesh. */
    #instantiateFlat(objectName: string, parts: BrioMesh[], all: BrioMesh[]): BrioObject3D {
        const indexOf = (mesh: BrioMesh): number => all.indexOf(mesh);
        let root: BrioObject3D;
        if (parts.length === 1) {
            root = new BrioObject3D(
                objectName,
                parts[0].name,
                this.#materialFor(parts[0], indexOf(parts[0])),
            );
        } else {
            root = new BrioObject3D(objectName);
            for (let i = 0; i < parts.length; i++) {
                root.addChild(
                    new BrioObject3D(
                        `${objectName}_part_${i}`,
                        parts[i].name,
                        this.#materialFor(parts[i], indexOf(parts[i])),
                    ),
                );
            }
        }
        for (const part of root.children.length > 0 ? root.children : [root]) {
            const targets = this.#meshes.get(part.mesh)?.morphTargets ?? [];
            if (targets.length > 0) part.useMorphs(targets);
        }
        root.addCollider3D("box", "solid", this.#boundingBox.center, this.#boundingBox.size);
        return root;
    }

    /**
     * Creates a `BrioModel` directly from pre-existing `BrioMesh` and `BrioMaterial` instances.
     *
     * @param name Unique model identifier
     * @param meshes Array of geometric meshes
     * @param materials Optional array of surface materials
     * @param rig Skeleton, skin and clips of an animated model; meshes with `joints` are then bent by its bones
     * @returns Instantiated and pre-populated `BrioModel`
     * @example
     * ```ts
     * const boxMesh = BrioMesh.createBox("mesh_box", 2, 2, 2);
     * const model = BrioModel.fromData("mod_box", [boxMesh]);
     *
     * // A creature made in code, whose instances have an animator (`BrioSkinBinder` is in "@brio-js/core/rigging")
     * const { mesh, skin } = BrioSkinBinder.bind(wormMesh, worm);
     * const animated = BrioModel.fromData("mod_worm", [mesh], [], { skeleton: worm, skin, clips: [crawl] });
     * ```
     */
    public static fromData(
        name: string,
        meshes: BrioMesh[],
        materials: BrioMaterial[] = [],
        rig?: BrioModelRig,
    ): BrioModel {
        const model = new BrioModel(name, "");
        for (const mesh of meshes) {
            model.#meshes.set(mesh.name, mesh);
        }
        for (const mat of materials) {
            model.#materials.set(mat.name, mat);
        }
        if (rig) model.#setRig(rig, meshes);
        model.#recomputeBoundingBox();
        model.#isLoaded = true;
        return model;
    }

    /** Adopts the rig of a model made in code: a node per bone, as in a file, and one per mesh. */
    #setRig({ skeleton, skin, clips }: BrioModelRig, meshes: readonly BrioMesh[]): void {
        this.#skeleton = skeleton;
        this.#skins = [skin ?? BrioSkin.fromRestPose(`${this.#name}_skin`, skeleton)];
        for (const clip of clips ?? []) this.#clips.set(clip.name, clip);
        this.#nodes = skeleton.boneNames.map((name, bone) => {
            const [x, y, z, qx, qy, qz, qw, sx, sy, sz] = skeleton.rest.subarray(
                bone * BONE_FLOATS,
                (bone + 1) * BONE_FLOATS,
            );
            return {
                name,
                parent: skeleton.parents[bone],
                translation: { x, y, z },
                rotation: { x: qx, y: qy, z: qz, w: qw },
                scale: { x: sx, y: sy, z: sz },
                meshes: [],
                joint: true,
                bone,
            };
        });
        meshes.forEach((mesh, i) => {
            this.#nodes.push({
                name: mesh.name,
                parent: -1,
                translation: { x: 0, y: 0, z: 0 },
                rotation: { x: 0, y: 0, z: 0, w: 1 },
                scale: { x: 1, y: 1, z: 1 },
                meshes: [i],
                joint: false,
                skin: mesh.joints ? 0 : undefined,
            });
        });
    }

    /**
     * Writes the model as a binary glTF file (`.glb`), which this engine and other programs can open: its nodes, meshes,
     * materials with their textures, skins, clips, lights and levels of detail. Loading the file gives the same data.
     *
     * Some things have no place in the format. Custom shaders and wireframes are left out, and so is the reference of
     * an additive clip (`additiveFrom()`). The events, `loop` and `duration` of clips are written where only this engine
     * reads them. The loader reads every material as `"lambert"`, although `"standard"` and `"unlit"` are written.
     * Images are copied from their files when those can be read, or stored as PNG. Without a canvas (Node.js) a texture
     * that cannot be read is left out, with a warning.
     *
     * @returns The bytes of the file
     * @example
     * ```ts
     * const bytes = await model.toGLB();
     * link.href = URL.createObjectURL(new Blob([bytes], { type: "model/gltf-binary" }));
     * ```
     */
    public async toGLB(): Promise<Uint8Array<ArrayBuffer>> {
        // On demand, like the loaders: most games never write a model
        const { writeGLB } = await import("./loaders/GLBWriter");
        const meshes = Array.from(this.#meshes.values());
        return writeGLB({
            name: this.#name,
            meshes,
            materials: Array.from(this.#materials.values()),
            meshMaterials: meshes.map((mesh, i) => this.#materialFor(mesh, i)),
            nodes: this.#nodes,
            skeleton: this.#skeleton,
            skins: this.#skins,
            clips: Array.from(this.#clips.values()),
        });
    }

    /**
     * Registers the handler of a glTF extension, or removes it with `undefined`. The handler rewrites a document
     * that uses the extension into core glTF before the loader reads it (for example by decoding compressed buffer
     * views into new buffers with `document.addBuffer()`); what it produces is then checked against
     * `ModelLoaderLimits` like any file, and `maxDecodedBytes` caps the bytes it may add. A model whose
     * `extensionsRequired` names an extension that is neither built in nor registered fails with an error naming it.
     * `KHR_mesh_quantization` is built in.
     *
     * @param name Extension name, as in `extensionsUsed`
     * @param handler Rewrites the document (may be asynchronous), or `undefined` to remove it
     * @throws {Error} When `name` is built in
     * @example
     * ```ts
     * // Extension data comes from the file as `unknown`: the handler checks it before use.
     * const isPacked = (value: unknown): value is { buffer: number } =>
     *     typeof value === "object" && value !== null && "buffer" in value && Number.isInteger(value.buffer);
     *
     * BrioModel.registerExtension("EXT_example_packed", (document) => {
     *     for (const view of document.json.bufferViews ?? []) {
     *         const packed = view.extensions?.EXT_example_packed;
     *         if (!isPacked(packed)) continue;
     *         const bytes = unpack(document.buffers[packed.buffer], packed);
     *         Object.assign(view, { buffer: document.addBuffer(bytes), byteOffset: 0, byteLength: bytes.byteLength });
     *     }
     * });
     * ```
     */
    public static registerExtension(
        name: string,
        handler: BrioModelExtensionHandler | undefined,
    ): void {
        registerModelExtension(name, handler);
    }

    /** glTF extensions models may use: the built-in ones, then the registered ones. */
    public static get extensions(): string[] {
        return supportedModelExtensions();
    }

    /**
     * Returns a cached empty fallback `BrioModel` instance.
     *
     * @returns The shared `"empty_model"` instance, marked as loaded and holding no meshes
     */
    public static getEmptyInstance(): BrioModel {
        if (!BrioModel.#emptyInstance) {
            BrioModel.#emptyInstance = new BrioModel("empty_model", "");
            BrioModel.#emptyInstance.#isLoaded = true;
        }
        return BrioModel.#emptyInstance;
    }
}

/** Levels of detail found among the nodes of a model. */
interface NodeLevels {
    /** Coarser nodes of each most detailed node, in order. */
    readonly of: ReadonlyMap<number, readonly number[]>;
    /** Every coarser node: drawn through the object of the most detailed one. */
    readonly coarser: ReadonlySet<number>;
}

/**
 * Groups sibling nodes named `<name>_LOD0`, `<name>_LOD1`, ... that each draw one mesh and have no children to keep. A
 * group without a level 0, or with a gap, stays as separate objects.
 */
function findLevels(nodes: readonly ParsedModelNode[], keep: readonly boolean[]): NodeLevels {
    const of = new Map<number, readonly number[]>();
    const coarser = new Set<number>();
    const groups = new Map<string, number[]>();
    const parents = new Set<number>();
    for (let i = 0; i < nodes.length; i++) {
        if (keep[i] && nodes[i].parent >= 0) parents.add(nodes[i].parent);
    }
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const match = /^(.*?)[_-]?LOD(\d)$/i.exec(node.name);
        if (!match || node.lod || !keep[i] || node.meshes.length !== 1 || parents.has(i)) continue;
        const level = Number(match[2]);
        if (level >= MAX_LOD_LEVELS) continue;
        const key = `${node.parent}/${match[1]}`;
        const group = groups.get(key) ?? [];
        group[level] ??= i;
        groups.set(key, group);
    }
    for (const group of groups.values()) {
        const complete = Array.from(group).every((index) => index !== undefined);
        if (group.length < 2 || !complete) continue;
        of.set(group[0], group.slice(1));
        for (const index of group.slice(1)) coarser.add(index);
    }
    return { of, coarser };
}

/** Whether a node's local transform is the identity (within float tolerance). */
function isIdentityTransform(node: ParsedModelNode): boolean {
    const near = (a: number, b: number): boolean => Math.abs(a - b) <= 1e-6;
    const { translation: t, rotation: r, scale: s } = node;
    return (
        near(t.x, 0) &&
        near(t.y, 0) &&
        near(t.z, 0) &&
        near(Math.abs(r.w), 1) &&
        near(s.x, 1) &&
        near(s.y, 1) &&
        near(s.z, 1)
    );
}
