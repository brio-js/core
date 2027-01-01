import { BrioAudio } from "../assets/BrioAudio";
import { BrioEnvironment } from "../assets/BrioEnvironment";
import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioMesh } from "../assets/BrioMesh";
import { BrioModel } from "../assets/BrioModel";
import { BrioSprite } from "../assets/BrioSprite";
import { BrioSpriteSheet } from "../assets/BrioSpriteSheet";
import { BrioTexture } from "../assets/BrioTexture";
import { BrioCamera2D } from "../cameras/BrioCamera2D";
import { BrioCamera3D } from "../cameras/BrioCamera3D";
import { BrioLayer } from "../core/BrioLayer";
import { BrioScene } from "../core/BrioScene";
import type { AssetLoaderParam, PreloadAsset } from "../game/BrioGame";
import { BrioLight } from "../objects/BrioLight";
import { BrioLight2D } from "../objects/BrioLight2D";
import { BrioObject2D } from "../objects/BrioObject2D";
import { BrioObject3D } from "../objects/BrioObject3D";
import { BrioText } from "../objects/BrioText";
import type { BrioDOMRootOptions } from "../ui/BrioDOMRoot";
import {
    BrioSceneDocumentError,
    checkSceneDocument,
    isPrefabInstance,
    resolveObjects,
} from "./check";
import {
    camera2DFields,
    camera3DFields,
    layerFields,
    light2DFields,
    lightFields,
    materialFields,
    object2DFields,
    object3DFields,
    textFields,
    type References,
} from "./fields";
import { Entry, equal, type Values } from "./Entry";
import type {
    BrioAssetDocument,
    BrioCamera2DDocument,
    BrioCamera3DDocument,
    BrioLayerDocument,
    BrioLightDocument,
    BrioMaterialDocument,
    BrioMeshDocument,
    BrioObject3DDocument,
    BrioObjectDocument,
    BrioSceneDocument,
    BrioSectorDocument,
} from "./types";

/** Options of `sceneFromDocument()`. */
export interface BrioSceneFromDocumentOptions {
    /** `game.ui`, to make the DOM roots that the document lists. Without it they are left for the game to make. */
    readonly ui?: {
        /** Makes a root. */
        mount(name: string, options: BrioDOMRootOptions): unknown;
    };
}

/** What `applySceneDocument()` did with a running scene. */
export interface BrioSceneChanges {
    /** What changed in place or was added or removed, such as `"objects.crate"`. */
    readonly applied: string[];
    /**
     * What only a new scene can show, such as `"assets.hero"`: make one with `sceneFromDocument()` and open it. Empty when
     * the running scene shows the whole document.
     */
    readonly needsNewScene: string[];
}

/** What `sceneToDocument()` found. */
export interface BrioSceneDescription {
    /** The scene as a document. */
    readonly document: BrioSceneDocument;
    /** What is in the scene and not in the document, since the format does not describe it, such as `"tileMap ground"`. */
    readonly skipped: string[];
}

/** One kind of 3D object in a document: the object, its parts and its lights. */
interface Tree {
    readonly entry: Entry<BrioObject3D>;
    readonly parts: Tree[];
    readonly lights: Entry<BrioLight>[];
}

/** What a scene made from a document remembers, to write it back and to compare it with a later version. */
class SceneRecord implements References {
    document: BrioSceneDocument;
    readonly scene: BrioScene;
    readonly materials = new Map<string, Entry<BrioMaterial>>();
    readonly environments = new Map<string, BrioEnvironment>();
    readonly layers = new Map<string, Entry<BrioLayer>>();
    readonly cameras = new Map<string, Entry<BrioCamera2D> | Entry<BrioCamera3D>>();
    readonly lights = new Map<string, Entry<BrioLight>>();
    readonly objects2D = new Map<string, Entry<BrioObject2D>>();
    readonly objects3D = new Map<string, Tree>();
    /** Access to the assets of the game, once the scene opened. */
    assets: AssetLoaderParam | undefined;

    constructor(document: BrioSceneDocument, scene: BrioScene) {
        this.document = document;
        this.scene = scene;
    }

    object2D(name: string): BrioObject2D | undefined {
        return this.scene.objects2D.get(name);
    }

    environment(name: string): BrioEnvironment | undefined {
        return this.environments.get(name);
    }

    // #region --> MAKING

    /** Makes the assets, when the scene is about to load them. */
    preload(): PreloadAsset[] {
        const textures = new Map<string, BrioTexture>();
        const texture = (url: string | undefined): BrioTexture | undefined => {
            if (url === undefined) return undefined;
            const shared = textures.get(url) ?? new BrioTexture(url);
            textures.set(url, shared);
            return shared;
        };
        return (this.document.assets ?? []).map((asset) => {
            if (asset.type === "material") return this.#material(asset, texture);
            const made = makeAsset(asset);
            if (made instanceof BrioEnvironment) this.environments.set(made.name, made);
            return made;
        });
    }

    #material(
        source: BrioMaterialDocument,
        texture: (url: string | undefined) => BrioTexture | undefined,
    ): BrioMaterial {
        const material = new BrioMaterial(source.name, {
            texture: texture(source.texture),
            normalMap: texture(source.normalMap),
            metallicRoughnessMap: texture(source.metallicRoughnessMap),
            occlusionMap: texture(source.occlusionMap),
            emissiveMap: texture(source.emissiveMap),
        });
        this.materials.set(source.name, new Entry(material, materialFields, source));
        return material;
    }

    /** Fills the scene, when its assets are ready. */
    load(assets: AssetLoaderParam, options: BrioSceneFromDocumentOptions): void {
        this.assets = assets;
        const { document, scene } = this;
        for (const layer of document.layers ?? []) this.addLayer(layer);
        this.defineSectors(document.sectors ?? {});
        for (const light of document.lights ?? []) this.addLight(light);
        const objects = resolveObjects(document);
        for (const object of objects) this.addObject(object);
        for (const object of objects) this.link(object);
        // Last, since a camera follows an object
        for (const camera of document.cameras ?? []) this.addCamera(camera);
        for (const { name, order } of document.ui ?? []) options.ui?.mount(name, { order, scene });
    }

    addLayer(source: BrioLayerDocument): void {
        const { name, order, policy } = source;
        let layer = name === "default" ? this.scene.layers.get(name) : undefined;
        if (!layer) {
            layer = new BrioLayer({ name, order, policy });
            this.scene.addLayer(layer);
        }
        this.layers.set(name, new Entry(layer, layerFields, source));
    }

    addLight(source: BrioLightDocument): void {
        const light = makeLight(source);
        this.scene.addLight(light.target);
        this.lights.set(source.name, light);
    }

    addCamera(source: BrioCamera2DDocument | BrioCamera3DDocument): void {
        if (source.type === "2d") {
            const camera = new BrioCamera2D(source.name);
            this.scene.addCamera2D(camera);
            this.cameras.set(source.name, new Entry(camera, camera2DFields(this), source));
        } else {
            const camera = new BrioCamera3D(source.name);
            this.scene.addCamera3D(camera);
            this.cameras.set(source.name, new Entry(camera, camera3DFields(this), source));
        }
    }

    addObject(source: BrioObjectDocument): void {
        if (source.type === "3d") {
            const tree = this.#tree(source);
            this.scene.addObject3D(tree.entry.target);
            settleTree(tree);
            this.objects3D.set(source.name, tree);
        } else {
            const entry = makeObject2D(source);
            this.scene.addObject2D(entry.target, source.layer);
            entry.settle();
            this.objects2D.set(source.name, entry);
        }
    }

    /** Puts a 2D object under its parent, which may come after it in the document. */
    link(source: BrioObjectDocument): void {
        if (source.type === "3d") return;
        const object = this.objects2D.get(source.name)?.target;
        if (!object) return;
        object.transform.parent =
            source.parent === undefined ? undefined : this.object2D(source.parent)?.transform;
    }

    #tree(source: BrioObject3DDocument): Tree {
        let object: BrioObject3D | undefined;
        if (source.model !== undefined) {
            const model = this.assets?.instantiateModel(source.model, source.name);
            // A model that is not there gives an object that everyone shares
            if (model?.name === source.name) object = model;
        }
        const target = object ?? new BrioObject3D(source.name);
        const entry = new Entry(target, object3DFields, source);
        const lights = (source.lights ?? []).map(makeLight);
        for (const light of lights) target.addLight(light.target);
        const parts = (source.children ?? []).map((child) => this.#tree(child));
        for (const part of parts) target.addChild(part.entry.target);
        return { entry, parts, lights };
    }

    defineSectors(sectors: Readonly<Record<string, BrioSectorDocument>>): void {
        for (const [name, sector] of Object.entries(sectors)) {
            this.scene.sectors.define(name, sector);
        }
    }

    // #endregion

    // #region --> CHANGING

    /** Changes the running scene from the document it was made from to `next`. */
    apply(next: BrioSceneDocument): BrioSceneChanges {
        const { scene, document: previous } = this;
        const applied: string[] = [];
        const needsNewScene: string[] = [];
        for (const key of ["name", "maxEntities", "ui"] as const) {
            if (!equal(previous[key], next[key])) needsNewScene.push(key);
        }
        this.#applyAssets(previous.assets ?? [], next.assets ?? [], applied, needsNewScene);

        const layers = pair(previous.layers, next.layers);
        for (const [name, [before, after]] of layers) {
            if (equal(before, after)) continue;
            if (!after) {
                needsNewScene.push(`layers.${name}`);
                continue;
            }
            if (!before) this.addLayer(after);
            else this.layers.get(name)?.update(after);
            applied.push(`layers.${name}`);
        }

        if (!equal(previous.sectors, next.sectors)) {
            for (const name of Object.keys(previous.sectors ?? {})) scene.sectors.remove(name);
            this.defineSectors(next.sectors ?? {});
            applied.push("sectors");
        }

        for (const [name, [before, after]] of pair(previous.lights, next.lights)) {
            if (equal(before, after)) continue;
            applied.push(`lights.${name}`);
            const light = this.lights.get(name);
            if (light && after && before?.type === after.type) {
                light.update(after);
                continue;
            }
            if (light) scene.removeLight(light.target);
            this.lights.delete(name);
            if (after) this.addLight(after);
        }

        this.#applyObjects(resolveObjects(previous), resolveObjects(next), applied);

        for (const [name, [before, after]] of pair(previous.cameras, next.cameras)) {
            // A camera holds on to what it follows, so one made again has to be followed again
            const camera = this.cameras.get(name);
            if (equal(before, after)) {
                if (after?.type === "2d" && after.follow) this.#follow(camera, after.follow.target);
                continue;
            }
            if (before && (!after || before.type !== after.type)) {
                needsNewScene.push(`cameras.${name}`);
                continue;
            }
            if (after && !before) this.addCamera(after);
            else if (after) camera?.update(after);
            applied.push(`cameras.${name}`);
        }
        this.document = next;
        return { applied, needsNewScene };
    }

    #follow(camera: Entry<BrioCamera2D> | Entry<BrioCamera3D> | undefined, target: string): void {
        const live = camera?.target;
        const object = this.object2D(target);
        if (!(live instanceof BrioCamera2D) || !live.target || live.target === object) return;
        if (live.target.name === target) live.follow(object, live.followLerp, live.deadzone);
    }

    #applyAssets(
        previous: readonly BrioAssetDocument[],
        next: readonly BrioAssetDocument[],
        applied: string[],
        needsNewScene: string[],
    ): void {
        const key = (asset: BrioAssetDocument): [string, BrioAssetDocument] => [
            `${asset.type} ${asset.name}`,
            asset,
        ];
        const before = new Map(previous.map(key));
        const after = new Map(next.map(key));
        for (const [id, asset] of after) {
            const old = before.get(id);
            before.delete(id);
            if (equal(old, asset)) continue;
            const material = asset.type === "material" && old && this.materials.get(asset.name);
            // The images of a material are loaded with the scene, and only a new one works out its `alphaMode`
            const given = !old || !("alphaMode" in old) || "alphaMode" in asset;
            if (material && material.update(asset) && given) applied.push(`assets.${asset.name}`);
            else needsNewScene.push(`assets.${asset.name}`);
        }
        for (const { name } of before.values()) needsNewScene.push(`assets.${name}`);
    }

    #applyObjects(
        previous: readonly BrioObjectDocument[],
        next: readonly BrioObjectDocument[],
        applied: string[],
    ): void {
        const remake = new Set<string>();
        const pairs = pair(previous, next);
        for (const [name, [before, after]] of pairs) {
            if (equal(before, after)) continue;
            const live = this.#live(name);
            // What the game took out of the scene, such as a coin that was picked up, stays out
            if (before && after && !live) continue;
            applied.push(`objects.${name}`);
            if (before && after && this.#update(name, before, after)) continue;
            if (live) this.scene.removeObject(live);
            this.objects2D.delete(name);
            this.objects3D.delete(name);
            if (!after) continue;
            this.addObject(after);
            remake.add(name);
        }
        for (const [name, [before, after]] of pairs) {
            if (!after || after.type === "3d" || !this.#live(name)) continue;
            const old = before && before.type !== "3d" ? before.parent : undefined;
            const moved = remake.has(name) || old !== after.parent;
            if (moved || (after.parent !== undefined && remake.has(after.parent))) this.link(after);
        }
    }

    /** The object that the document made, while it is in the scene. */
    #live(name: string): BrioObject2D | BrioObject3D | undefined {
        const flat = this.objects2D.get(name)?.target;
        if (flat) return this.scene.objects2D.get(name) === flat ? flat : undefined;
        const object = this.objects3D.get(name)?.entry.target;
        return object && this.scene.objects3D.get(name) === object ? object : undefined;
    }

    /** Changes an object in place. Returns whether it could. */
    #update(name: string, before: BrioObjectDocument, after: BrioObjectDocument): boolean {
        if (after.type === "3d") {
            const tree = this.objects3D.get(name);
            if (!tree || before.type !== "3d" || !sameShape(before, after)) return false;
            updateTree(tree, after);
            return true;
        }
        const entry = this.objects2D.get(name);
        if (!entry || before.type === "3d" || before.layer !== after.layer) return false;
        if (before.type === "light2d" && after.type === "light2d") {
            if (before.light?.type !== after.light?.type) return false;
        } else if (before.type !== after.type) return false;
        entry.update(after);
        return true;
    }

    // #endregion

    // #region --> WRITING

    describe(): BrioSceneDescription {
        const { scene, document } = this;
        const skipped: string[] = [];
        const result: BrioSceneDocument = { ...document };

        setList(
            result,
            "assets",
            (document.assets ?? []).map((asset) =>
                asset.type === "material"
                    ? { ...asset, ...this.materials.get(asset.name)?.write() }
                    : asset,
            ),
        );
        const layers = writeAll(document.layers, scene.layers, this.layers, (layer) => {
            const fresh = new BrioLayer({ name: layer.name, order: 0, policy: layer.policy });
            return new Entry(layer, layerFields, undefined, fresh);
        });
        // Every scene has the default layer
        const plain = (layer: Values) =>
            layer.name === "default" && !this.layers.has("default") && layer.order === 0;
        setList(
            result,
            "layers",
            layers.filter((layer) => !(plain(layer) && Object.keys(layer).length === 2)),
        );
        setList(
            result,
            "lights",
            writeAll(document.lights, scene.lights, this.lights, describeLight, lightType),
        );
        setList(result, "cameras", this.#describeCameras());
        setList(result, "objects", this.#describeObjects(skipped));
        this.#describeSectors(result);
        for (const name of scene.tileMaps.keys()) skipped.push(`tileMap ${name}`);
        for (const layer of scene.layers.values()) {
            layer.planes.forEach((_, i) => skipped.push(`plane ${i} of layer ${layer.name}`));
        }
        return { document: structuredClone(result), skipped };
    }

    #describeCameras(): Values[] {
        const { scene } = this;
        const live = new Map<string, BrioCamera2D | BrioCamera3D>([
            ...scene.cameras2D,
            ...scene.cameras3D,
        ]);
        return writeAll<BrioCamera2D | BrioCamera3D>(
            this.document.cameras,
            live,
            this.cameras,
            (camera) =>
                camera instanceof BrioCamera2D
                    ? new Entry(camera, camera2DFields(this), undefined, new BrioCamera2D(""))
                    : new Entry(camera, camera3DFields(this), undefined, new BrioCamera3D("")),
            (camera) => ({ type: camera instanceof BrioCamera2D ? "2d" : "3d" }),
        );
    }

    #describeObjects(skipped: string[]): Values[] {
        const { scene, document } = this;
        const names = new Map<unknown, string>();
        for (const object of scene.objects2D.values()) names.set(object.transform, object.name);
        const layerOf = new Map<BrioObject2D, string>();
        for (const layer of scene.layers.values()) {
            for (const object of layer.getSortedObjects()) layerOf.set(object, layer.name);
        }
        const describe = (object: BrioObject2D | BrioObject3D): Values | undefined => {
            if (object instanceof BrioObject3D) {
                const tree = this.objects3D.get(object.name);
                return describeTree(
                    object,
                    tree?.entry.target === object ? tree : undefined,
                    skipped,
                );
            }
            const known = this.objects2D.get(object.name);
            const entry = known?.target === object ? known : describe2D(object);
            if (!entry) {
                skipped.push(`object ${object.name}`);
                return undefined;
            }
            const values: Values = entry.write({ type: typeOf2D(object) });
            const parent = object.transform.parent && names.get(object.transform.parent);
            setOrDelete(values, "parent", parent);
            const layer = layerOf.get(object) ?? "default";
            if (values.layer !== undefined || layer !== "default") values.layer = layer;
            return values;
        };

        const written: Values[] = [];
        const seen = new Set<BrioObject2D | BrioObject3D>();
        const resolved = resolveObjects(document);
        (document.objects ?? []).forEach((source, i) => {
            const object = this.#live(source.name);
            if (!object) return;
            seen.add(object);
            const values = describe(object);
            if (!values) return;
            written.push(
                isPrefabInstance(source) ? asInstance(source, { ...resolved[i] }, values) : values,
            );
        });
        for (const object of [...scene.objects2D.values(), ...scene.objects3D.values()]) {
            if (seen.has(object)) continue;
            const values = describe(object);
            if (values) written.push(values);
        }
        return written;
    }

    #describeSectors(result: BrioSceneDocument): void {
        const { sectors } = this.scene;
        const source = this.document.sectors ?? {};
        const written: [string, BrioSectorDocument][] = [];
        const linked = new Set<string>();
        for (const name of sectors.names) {
            const live = sectors.describe(name);
            if (!live) continue;
            const before = Object.hasOwn(source, name) ? source[name] : undefined;
            const sees = (before?.sees ?? []).filter((other) => live.sees.includes(other));
            for (const other of live.sees) {
                // A link is written once, on the side that the document has it or on the first one
                const there = Object.hasOwn(source, other) ? source[other].sees : undefined;
                const done = linked.has(JSON.stringify([other, name])) || there?.includes(name);
                if (!sees.includes(other) && !done) sees.push(other);
            }
            for (const other of sees) linked.add(JSON.stringify([name, other]));
            const volume = before ? before.volume : live.volume.map((v) => ({ ...v }));
            written.push([
                name,
                {
                    ...(volume && (before || volume.length > 0) && { volume }),
                    ...((sees.length > 0 || before?.sees) && { sees }),
                },
            ]);
        }
        if (written.length > 0 || result.sectors) result.sectors = Object.fromEntries(written);
    }

    // #endregion
}

// #region --> PIECES

function makeAsset(asset: Exclude<BrioAssetDocument, BrioMaterialDocument>): PreloadAsset {
    if (asset.type === "mesh") return makeMesh(asset);
    const { name, url } = asset;
    if (asset.type === "sprite") return new BrioSprite(name, url, asset.sourceRect);
    if (asset.type === "audio") return new BrioAudio(name, url, asset);
    if (asset.type === "model") return new BrioModel(name, url, asset);
    if (asset.type === "environment") return new BrioEnvironment(name, url, asset);
    const { cellWidth, cellHeight, columns, rows } = asset;
    return new BrioSpriteSheet(name, url, cellWidth, cellHeight, columns, rows);
}

function makeMesh(mesh: BrioMeshDocument): BrioMesh {
    const { name } = mesh;
    switch (mesh.shape) {
        case "box":
            return BrioMesh.createBox(name, mesh.width, mesh.height, mesh.depth);
        case "plane":
            return BrioMesh.createPlane(
                name,
                mesh.width,
                mesh.depth,
                mesh.segmentsX,
                mesh.segmentsZ,
            );
        case "sphere":
            return BrioMesh.createSphere(name, mesh.radius, mesh.segments);
        case "cylinder":
            return BrioMesh.createCylinder(
                name,
                mesh.radiusTop,
                mesh.radiusBottom,
                mesh.height,
                mesh.radialSegments,
            );
        case "capsule":
            return BrioMesh.createCapsule(name, mesh.radius, mesh.height, mesh.radialSegments);
        case "torus":
            return BrioMesh.createTorus(name, mesh.radius, mesh.tube, mesh.radialSegments);
    }
}

function makeLight(source: BrioLightDocument): Entry<BrioLight> {
    return new Entry(new BrioLight(source.name, source.type), lightFields, source);
}

const lightType = (light: BrioLight): Values => ({ type: light.type });

function describeLight(light: BrioLight): Entry<BrioLight> {
    return new Entry(light, lightFields, undefined, new BrioLight("", light.type));
}

function makeObject2D(
    source: Exclude<BrioObjectDocument, BrioObject3DDocument>,
): Entry<BrioObject2D> {
    if (source.type === "text") return new Entry(new BrioText(source.name), textFields, source);
    if (source.type === "light2d") {
        const light = new BrioLight2D(source.name, { type: source.light?.type });
        return new Entry(light, light2DFields, source);
    }
    return new Entry(new BrioObject2D(source.name), object2DFields, source);
}

/** The entry of a 2D object that code added, or `undefined` for a kind that documents do not have. */
function describe2D(object: BrioObject2D): Entry<BrioObject2D> | undefined {
    if (object.constructor === BrioObject2D) {
        return new Entry(object, object2DFields, undefined, new BrioObject2D(""));
    }
    if (object instanceof BrioText && object.constructor === BrioText) {
        return new Entry(object, textFields, undefined, new BrioText(""));
    }
    if (object instanceof BrioLight2D && object.constructor === BrioLight2D) {
        return new Entry(object, light2DFields, undefined, new BrioLight2D(""));
    }
    return undefined;
}

function typeOf2D(object: BrioObject2D): string {
    if (object instanceof BrioText) return "text";
    return object instanceof BrioLight2D ? "light2d" : "2d";
}

/** Whether two versions of a 3D object have the same parts and lights, so that one can become the other. */
function sameShape(a: BrioObject3DDocument, b: BrioObject3DDocument): boolean {
    const { lights: lightsA = [], children: partsA = [] } = a;
    const { lights: lightsB = [], children: partsB = [] } = b;
    return (
        a.name === b.name &&
        a.model === b.model &&
        lightsA.length === lightsB.length &&
        partsA.length === partsB.length &&
        lightsA.every((l, i) => l.name === lightsB[i].name && l.type === lightsB[i].type) &&
        partsA.every((part, i) => sameShape(part, partsB[i]))
    );
}

/** Takes the values of an object and its parts as the scene holds them. */
function settleTree({ entry, parts }: Tree): void {
    entry.settle();
    parts.forEach(settleTree);
}

function updateTree(tree: Tree, next: BrioObject3DDocument): void {
    tree.entry.update(next);
    next.lights?.forEach((light, i) => tree.lights[i].update(light));
    next.children?.forEach((part, i) => updateTree(tree.parts[i], part));
}

/** Writes a 3D object with its parts. Without a `tree`, code made the object. */
function describeTree(
    object: BrioObject3D,
    tree: Tree | undefined,
    skipped: string[],
): Values | undefined {
    if (!tree && object.constructor !== BrioObject3D) {
        skipped.push(`object ${object.name}`);
        return undefined;
    }
    const entry = tree?.entry ?? new Entry(object, object3DFields, undefined, new BrioObject3D(""));
    const values: Values = entry.write({ type: "3d" });
    const isModel = values.model !== undefined;

    const lights: Values[] = [];
    for (const light of object.lights) {
        const known = tree?.lights.find(({ target }) => target === light);
        // The parts and lights that a model came with are in its file
        if (known || !isModel) {
            lights.push((known ?? describeLight(light)).write(lightType(light)));
        }
    }
    const children: Values[] = [];
    for (const part of object.children) {
        const known = tree?.parts.find((branch) => branch.entry.target === part);
        if (!known && isModel) continue;
        const written = describeTree(part, known, skipped);
        if (written) children.push(written);
    }
    setOrDelete(values, "lights", lights.length > 0 || values.lights ? lights : undefined);
    setOrDelete(values, "children", children.length > 0 || values.children ? children : undefined);
    return values;
}

/** Writes an object as a copy of its prefab: only what is not as in the document changes. */
function asInstance(source: Values, resolved: Values, live: Values): Values {
    const written = { ...source };
    for (const key of new Set([...Object.keys(resolved), ...Object.keys(live)])) {
        if (!equal(resolved[key], live[key])) written[key] = live[key] ?? null;
    }
    return written;
}

// #endregion

// #region --> LISTS

/** The entries of two versions of a list, side by side by name. */
function pair<T extends { readonly name: string }>(
    previous: readonly T[] = [],
    next: readonly T[] = [],
): Map<string, [T | undefined, T | undefined]> {
    const pairs = new Map<string, [T | undefined, T | undefined]>();
    for (const entry of previous) pairs.set(entry.name, [entry, undefined]);
    for (const entry of next) pairs.set(entry.name, [pairs.get(entry.name)?.[0], entry]);
    return pairs;
}

/** Writes what is in the scene: the entries of the document first, in their order, and then what code added. */
function writeAll<T extends { readonly name: string }>(
    sources: readonly { readonly name: string }[] = [],
    live: ReadonlyMap<string, T>,
    entries: ReadonlyMap<string, Entry<T>>,
    describe: (target: T) => Entry<T>,
    type?: (target: T) => Values,
): Values[] {
    const names = new Set(sources.map(({ name }) => name));
    for (const name of live.keys()) names.add(name);
    const written: Values[] = [];
    for (const name of names) {
        const target = live.get(name);
        if (!target) continue;
        const known = entries.get(name);
        const entry = known?.target === target ? known : describe(target);
        written.push(entry.write(type?.(target)));
    }
    return written;
}

function setOrDelete(values: Values, key: string, value: unknown): void {
    if (value === undefined) delete values[key];
    else values[key] = value;
}

/** Sets a list, unless it is empty and the document did not have it. */
function setList(
    document: BrioSceneDocument,
    key: "assets" | "layers" | "lights" | "cameras" | "objects",
    list: readonly object[],
): void {
    if (list.length > 0 || document[key]) Object.assign(document, { [key]: list });
}

// #endregion

const records = new WeakMap<BrioScene, SceneRecord>();

function accept(document: unknown): BrioSceneDocument {
    const problems = checkSceneDocument(document);
    if (problems.length > 0) throw new BrioSceneDocumentError(problems);
    // A copy, so that what the caller does with the value later changes nothing here
    return structuredClone(document as BrioSceneDocument);
}

/**
 * Makes a scene from a document: a value with the shape of `BrioSceneDocument`, such as the contents of a JSON file. The
 * document says what is in the scene, and code finds the objects by name to make them do something.
 *
 * The assets load when the scene opens, as with `scene.preload()`, and the objects exist from then on.
 *
 * @param document The document
 * @param options What makes the DOM roots
 * @returns A scene for `game.addScene()`
 * @throws {BrioSceneDocumentError} When the document is not valid; nothing was made then
 * @example
 * ```ts
 * import { sceneFromDocument } from "@brio-js/core/documents";
 *
 * const response = await fetch("./levels/harbor.json");
 * const harbor = sceneFromDocument(await response.json(), { ui: game.ui });
 * harbor.onUpdate((scene, dt) => {
 *     const boat = scene.objects2D.get("boat");
 *     if (boat) boat.transform.position.x += 20 * dt;
 * });
 * game.addScene(harbor);
 * game.update(() => {});
 * ```
 */
export function sceneFromDocument(
    document: unknown,
    options: BrioSceneFromDocumentOptions = {},
): BrioScene {
    const source = accept(document);
    const scene = new BrioScene(source.name, source.maxEntities);
    const record = new SceneRecord(source, scene);
    records.set(scene, record);
    scene.preload(() => record.preload());
    scene.load((assets) => {
        record.load(assets, options);
        return [];
    });
    return scene;
}

/**
 * Writes a scene as a document, as it is now. A scene that came from a document and did not change gives the same
 * document back, so a level in version control shows only what was edited.
 *
 * Any scene can be written. What code made is written with its values, except for the assets, which a scene does not know:
 * add them to `document.assets`, or load them in the game. `skipped` names what the format does not describe: tile maps,
 * particles, instanced and skinned meshes, and objects of classes of your own.
 *
 * @param scene The scene, made by `sceneFromDocument()` or by code
 * @returns The document, ready for `JSON.stringify()`, and what is not in it
 * @example
 * ```ts
 * const { document, skipped } = sceneToDocument(game.activeScene);
 * console.log(JSON.stringify(document, null, 2), skipped);
 * ```
 */
export function sceneToDocument(scene: BrioScene): BrioSceneDescription {
    const record =
        records.get(scene) ??
        new SceneRecord({ format: "brio-scene", version: 1, name: scene.name }, scene);
    const closed = records.has(scene) && !scene.isLoaded;
    if (closed) return { document: structuredClone(record.document), skipped: [] };
    return record.describe();
}

/**
 * Changes a scene made by `sceneFromDocument()` to a new version of its document while the game runs, for an editor or a
 * tool that reloads a file when it is saved. Only what is different between the two versions changes, so the player stays
 * where they are when a lamp moves. Objects that the game removed stay out.
 *
 * `scene.restart()` still goes back to the scene as it was first loaded.
 *
 * @param scene The scene
 * @param document The new version
 * @returns What changed, and what only a new scene can show
 * @throws {BrioSceneDocumentError} When the document is not valid; the scene did not change then
 * @throws {Error} When the scene was not made by `sceneFromDocument()`
 * @example
 * ```ts
 * const { needsNewScene } = applySceneDocument(harbor, await response.json());
 * if (needsNewScene.length > 0) location.reload();
 * ```
 */
export function applySceneDocument(scene: BrioScene, document: unknown): BrioSceneChanges {
    const record = records.get(scene);
    if (!record) {
        throw new Error(`applySceneDocument: "${scene.name}" was not made by sceneFromDocument().`);
    }
    const next = accept(document);
    if (scene.isLoaded) return record.apply(next);
    // The scene did not open yet, or was unloaded, and will load the new version; its name and size are already given
    const changed = (["name", "maxEntities"] as const).filter(
        (key) => record.document[key] !== next[key],
    );
    record.document = next;
    return { applied: [], needsNewScene: changed };
}
