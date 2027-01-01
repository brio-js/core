import type { AssetFiles } from "../assets/assetFetch";
import { BrioAtlas } from "../assets/BrioAtlas";
import { BrioAudio } from "../assets/BrioAudio";
import { BrioBitmapFont } from "../assets/BrioBitmapFont";
import { BrioEnvironment } from "../assets/BrioEnvironment";
import { BrioFont } from "../assets/BrioFont";
import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioMesh } from "../assets/BrioMesh";
import { BrioModel } from "../assets/BrioModel";
import { BrioShader } from "../assets/BrioShader";
import { BrioSprite } from "../assets/BrioSprite";
import { BrioSpriteSheet } from "../assets/BrioSpriteSheet";
import { TextureRegistry, type BrioTexture } from "../assets/BrioTexture";
import type { BrioAssetManager } from "./BrioAssetManager";
import type { PreloadAsset } from "./BrioGame";
import type {
    BrioAssetKind,
    BrioLoadingItem,
    BrioLoadingTracker,
    BrioLoadOptions,
    LoadingTask,
} from "./BrioLoadingTracker";

/** Side of the placeholder of a sprite whose size is not known. */
const PLACEHOLDER_SIZE = 32;

/** What `AssetLibrary` needs from the game. */
export interface AssetLibraryHost {
    /** Frees the GPU copy of a mesh. */
    releaseMesh(mesh: BrioMesh): void;
    /** Frees the GPU copies of an image: as a texture and as the image of 2D sprites. */
    releaseTexture(texture: BrioTexture): void;
    /** Frees the GPU copies of an environment. */
    releaseEnvironment(environment: BrioEnvironment): void;
    /** Forgets what the 3D renderer keeps for a sprite. */
    releaseSprite(sprite: BrioSprite, imageInUse: boolean): void;
    /** Writes to the game console. */
    log(level: "log" | "warn" | "error", message: string): void;
}

/** One `load()`. */
export interface AssetLoadRequest extends BrioLoadOptions {
    /** Who asks: its `release()` frees what nobody else asked for. */
    readonly owner: object;
    /** Name of the scene that asks, if one does. */
    readonly scene?: string;
    /** Called with the items of the assets before any of them loads. */
    readonly onStart?: (items: readonly BrioLoadingItem[]) => void;
    /** Called after every asset. */
    readonly onAsset?: (item: BrioLoadingItem) => void;
}

/** Kind of `asset`. */
function kindOf(asset: PreloadAsset): BrioAssetKind {
    if (asset instanceof BrioSprite) return "sprite";
    if (asset instanceof BrioSpriteSheet) return "spriteSheet";
    if (asset instanceof BrioAtlas) return "atlas";
    if (asset instanceof BrioAudio) return "audio";
    if (asset instanceof BrioFont || asset instanceof BrioBitmapFont) return "font";
    if (asset instanceof BrioEnvironment) return "environment";
    if (asset instanceof BrioModel) return "model";
    if (asset instanceof BrioMesh) return "mesh";
    if (asset instanceof BrioMaterial) return "material";
    return "shader";
}

/**
 * What `asset` is loaded from, equal for two assets that load the same thing; `undefined` for what is made in code or
 * cannot stand in for another (a material points at its own shader).
 */
function sourceOf(asset: PreloadAsset): string | undefined {
    if (asset instanceof BrioSprite) {
        const rect = asset.sourceRect;
        const image = asset.normalMap ? `${asset.src}|${asset.normalMap.src}` : asset.src;
        return rect ? `${image}|${rect.x},${rect.y},${rect.width},${rect.height}` : image;
    }
    if (asset instanceof BrioSpriteSheet) {
        const { cellWidth, cellHeight, columns, rows } = asset;
        return `${asset.texture.src}|${cellWidth},${cellHeight},${columns},${rows}`;
    }
    if (asset instanceof BrioAudio) return asset.src;
    if (asset instanceof BrioFont) {
        return `${asset.src}|${asset.family}|${asset.weight}|${asset.style}`;
    }
    if (asset instanceof BrioModel) return asset.sourceKey;
    // The regions of an atlas are read from its own instance
    return undefined;
}

/** The image of a 2D asset. */
function imageOf(asset: PreloadAsset): BrioTexture | undefined {
    return asset instanceof BrioSprite ||
        asset instanceof BrioSpriteSheet ||
        asset instanceof BrioBitmapFont ||
        asset instanceof BrioAtlas
        ? asset.texture
        : undefined;
}

const wait = (milliseconds: number): Promise<void> =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));

/**
 * Loads the assets of a game into its registries, remembers who asked for each one and frees those nobody needs.
 *
 * @internal
 */
export class AssetLibrary {
    readonly #assets: BrioAssetManager;
    readonly #loading: BrioLoadingTracker;
    readonly #host: AssetLibraryHost;
    /** Who asked for each asset. */
    readonly #owners = new Map<PreloadAsset, Set<object>>();
    /** Loads on their way by kind, name and source, which a second request of the same asset waits for. */
    readonly #pending = new Map<string, { asset: PreloadAsset; done: Promise<void> }>();
    /** The loaded asset that stands for one given later with the same source. */
    readonly #standIns = new WeakMap<PreloadAsset, PreloadAsset>();

    /**
     * @param assets Registries to fill
     * @param loading Follows the loads and holds their defaults
     * @param host What it needs from the game
     */
    public constructor(
        assets: BrioAssetManager,
        loading: BrioLoadingTracker,
        host: AssetLibraryHost,
    ) {
        this.#assets = assets;
        this.#loading = loading;
        this.#host = host;
    }

    /**
     * Loads `assets` and registers each one when it is ready.
     *
     * @throws {Error} When one cannot be loaded and the policy is `"fail"`
     */
    public async load(assets: readonly PreloadAsset[], request: AssetLoadRequest): Promise<void> {
        // All of them first: a total that grows while assets finish would move a loading bar back
        const tasks = assets.map((asset) =>
            this.#loading.begin(asset.name, kindOf(asset), request.scene),
        );
        request.onStart?.(tasks.map((task) => task.item));
        await Promise.all(assets.map((asset, i) => this.#load(asset, tasks[i], request)));

        // Materials may name their shader: resolve the names against every shader loaded so far
        for (const asset of assets) {
            if (!(asset instanceof BrioMaterial) || typeof asset.shader !== "string") continue;
            const shader = this.#assets.shaders.get(asset.shader);
            if (shader) asset.shader = shader;
            else {
                this.#host.log(
                    "warn",
                    `Material '${asset.name}' names the shader '${asset.shader}', which was not preloaded.`,
                );
            }
        }
    }

    /** Frees every asset that only `owner` asked for. Returns how many were freed. */
    public release(owner: object): number {
        const freed: PreloadAsset[] = [];
        this.#owners.forEach((owners, asset) => {
            if (owners.delete(owner) && owners.size === 0) freed.push(asset);
        });
        // Forgotten first, so an image two of them share is not kept for the other
        for (const asset of freed) this.#owners.delete(asset);
        for (const asset of freed) this.#free(asset);
        return freed.length;
    }

    /** Frees `target` whoever asked for it. Returns `false` when it is not registered. */
    public unload(target: PreloadAsset | string): boolean {
        let asset = typeof target === "string" ? this.#find(target) : target;
        if (!asset) return false;
        if (!this.#isRegistered(asset)) asset = this.#standIns.get(asset);
        if (!asset || !this.#isRegistered(asset)) return false;
        this.#owners.delete(asset);
        this.#free(asset);
        return true;
    }

    /** Forgets who asked for what (`game.end()` empties the registries itself). */
    public clear(): void {
        this.#owners.clear();
        this.#pending.clear();
    }

    async #load(asset: PreloadAsset, task: LoadingTask, request: AssetLoadRequest): Promise<void> {
        const mode = request.cache ?? this.#loading.cache;
        const previous = this.#registered(asset);
        const source = sourceOf(asset);
        const key = `${kindOf(asset)}|${asset.name}|${source}`;
        const pending = this.#pending.get(key);
        try {
            if (mode === "reuse" && source !== undefined) {
                const loaded =
                    pending?.asset ??
                    (previous && sourceOf(previous) === source ? previous : undefined);
                if (loaded) {
                    this.#own(loaded, request.owner);
                    await pending?.done;
                    if (loaded !== asset) await this.#standIn(asset, loaded, task.files);
                    this.#finish(task, request, "loaded");
                    return;
                }
            }
            this.#own(asset, request.owner);
            const work = this.#read(asset, task, request);
            // Made in code: nothing to wait for, so the asset is registered before preload() goes on
            if (work) {
                const entry = { asset, done: work };
                if (source !== undefined && !pending) this.#pending.set(key, entry);
                try {
                    await work;
                } finally {
                    if (this.#pending.get(key) === entry) this.#pending.delete(key);
                }
            } else this.#register(asset);
        } catch (error) {
            if (task.item.status === "loading") task.settle("failed", error);
            throw error;
        }
        if (mode === "replace" && previous && previous !== asset) {
            for (const owner of this.#owners.get(previous) ?? []) this.#own(asset, owner);
            this.#owners.delete(previous);
            this.#free(previous);
        }
        if (task.item.status === "loading") this.#finish(task, request, "loaded");
        else request.onAsset?.(task.item);
    }

    #finish(task: LoadingTask, request: AssetLoadRequest, status: "loaded"): void {
        task.settle(status);
        const kind = task.item.kind;
        if (kind !== "mesh" && kind !== "material") {
            this.#host.log("log", `Asset '${task.item.name}' (${kind}) loaded.`);
        }
        request.onAsset?.(task.item);
    }

    /** Loads the files of `asset`, trying again as asked, and registers it; `undefined` when it has none. */
    #read(
        asset: PreloadAsset,
        task: LoadingTask,
        request: AssetLoadRequest,
    ): Promise<void> | undefined {
        if (asset instanceof BrioMesh || asset instanceof BrioMaterial) return undefined;
        return this.#readFiles(asset, task, request);
    }

    async #readFiles(
        asset: Exclude<PreloadAsset, BrioMesh | BrioMaterial>,
        task: LoadingTask,
        request: AssetLoadRequest,
    ): Promise<void> {
        const retries = Math.max(0, request.retries ?? this.#loading.retries);
        let delay = this.#loading.retryDelay;
        for (;;) {
            try {
                await loadFiles(asset, task.files);
                this.#register(asset);
                return;
            } catch (error) {
                if (task.item.attempts <= retries && !task.hopeless) {
                    task.retry();
                    await wait(delay);
                    delay *= 2;
                    continue;
                }
                if ((request.onError ?? this.#loading.onError) === "fail") throw error;
                this.#host.log(
                    "error",
                    `Asset '${asset.name}' (${task.item.kind}) could not be loaded; a placeholder is used. ${String(error)}`,
                );
                await showPlaceholder(asset);
                // Without its files a shader has nothing to register: its materials use the built-in one
                if (!(asset instanceof BrioShader)) this.#register(asset);
                task.settle("placeholder", error);
                return;
            }
        }
    }

    /** Makes `asset` usable with what `loaded` already holds. */
    async #standIn(asset: PreloadAsset, loaded: PreloadAsset, files: AssetFiles): Promise<void> {
        this.#standIns.set(asset, loaded);
        if (asset instanceof BrioModel && loaded instanceof BrioModel) asset.shareFrom(loaded);
        else if (asset instanceof BrioAudio && loaded instanceof BrioAudio) {
            if (!asset.shareFrom(loaded)) await asset.load(files);
        } else if (asset instanceof BrioSprite && loaded instanceof BrioSprite) {
            asset.shareFrom(loaded);
        }
    }

    #own(asset: PreloadAsset, owner: object): void {
        let owners = this.#owners.get(asset);
        if (!owners) {
            owners = new Set();
            this.#owners.set(asset, owners);
        }
        owners.add(owner);
    }

    #register(asset: PreloadAsset): void {
        const assets = this.#assets;
        if (asset instanceof BrioSprite) assets.sprites.set(asset.name, asset);
        else if (asset instanceof BrioSpriteSheet) assets.spriteSheets.set(asset.name, asset);
        else if (asset instanceof BrioAtlas) assets.atlases.set(asset.name, asset);
        else if (asset instanceof BrioAudio) assets.audios.set(asset.name, asset);
        else if (asset instanceof BrioFont || asset instanceof BrioBitmapFont) {
            assets.fonts.set(asset.name, asset);
        } else if (asset instanceof BrioMesh) assets.meshes.set(asset.name, asset);
        else if (asset instanceof BrioMaterial) assets.materials.set(asset.name, asset);
        else if (asset instanceof BrioShader) assets.shaders.set(asset.name, asset);
        else if (asset instanceof BrioEnvironment) assets.environments.set(asset.name, asset);
        else {
            assets.models.set(asset.name, asset);
            asset.meshes.forEach((mesh) => assets.meshes.set(mesh.name, mesh));
            asset.materials.forEach((material) => assets.materials.set(material.name, material));
            for (const warning of asset.warnings) {
                this.#host.log("warn", `Model '${asset.name}': ${warning}`);
            }
        }
    }

    /** The registered asset of the same kind and name as `asset`. */
    #registered(asset: PreloadAsset): PreloadAsset | undefined {
        return this.#registryOf(asset).get(asset.name);
    }

    #isRegistered(asset: PreloadAsset): boolean {
        return this.#registered(asset) === asset;
    }

    #registryOf(asset: PreloadAsset): Map<string, PreloadAsset> {
        const assets = this.#assets;
        const registries: Record<BrioAssetKind, Map<string, unknown>> = {
            sprite: assets.sprites,
            spriteSheet: assets.spriteSheets,
            atlas: assets.atlases,
            audio: assets.audios,
            font: assets.fonts,
            environment: assets.environments,
            model: assets.models,
            mesh: assets.meshes,
            material: assets.materials,
            shader: assets.shaders,
        };
        return registries[kindOf(asset)] as Map<string, PreloadAsset>;
    }

    #find(name: string): PreloadAsset | undefined {
        const a = this.#assets;
        return (
            a.sprites.get(name) ??
            a.shaders.get(name) ??
            a.spriteSheets.get(name) ??
            a.atlases.get(name) ??
            a.audios.get(name) ??
            a.models.get(name) ??
            a.meshes.get(name) ??
            a.materials.get(name) ??
            a.fonts.get(name) ??
            a.environments.get(name)
        );
    }

    /** Takes `asset` out of the registries and frees what it holds, unless something loaded shares it. */
    #free(asset: PreloadAsset): void {
        const registry = this.#registryOf(asset);
        const wasRegistered = registry.get(asset.name) === asset;
        if (wasRegistered) registry.delete(asset.name);

        if (asset instanceof BrioSprite) {
            this.#host.releaseSprite(asset, this.#showsImage(asset.src));
            this.#freeImage(asset.texture);
            if (asset.normalMap) this.#freeImage(asset.normalMap);
        } else if (asset instanceof BrioSpriteSheet || asset instanceof BrioAtlas) {
            this.#freeImage(asset.texture);
        } else if (asset instanceof BrioAudio) {
            asset.stop();
            asset.dispose();
        } else if (asset instanceof BrioFont) {
            asset.dispose();
        } else if (asset instanceof BrioEnvironment) {
            this.#host.releaseEnvironment(asset);
            asset.dispose();
        } else if (asset instanceof BrioBitmapFont) {
            if (asset.texture) this.#freeImage(asset.texture);
        } else if (asset instanceof BrioModel) {
            asset.meshes.forEach((mesh) => this.#free(mesh));
            asset.materials.forEach((material) => this.#free(material));
        } else if (asset instanceof BrioMesh) {
            this.#host.releaseMesh(asset);
        } else if (asset instanceof BrioMaterial) {
            for (const texture of asset.textures) this.#freeImage(texture);
        }

        // Another owner may have loaded a different asset under the name, hidden until now
        if (!wasRegistered) return;
        const kind = kindOf(asset);
        for (const other of this.#owners.keys()) {
            if (other !== asset && other.name === asset.name && kindOf(other) === kind) {
                this.#register(other);
                return;
            }
        }
    }

    /** Whether a registered sprite shows the image at `src`. */
    #showsImage(src: string): boolean {
        for (const sprite of this.#assets.sprites.values()) if (sprite.src === src) return true;
        return false;
    }

    /** Frees `texture` (GPU copies and decoded bitmap) unless a loaded asset still shows it. */
    #freeImage(texture: BrioTexture): void {
        const a = this.#assets;
        for (const sprite of a.sprites.values()) {
            if (sprite.texture === texture || sprite.normalMap === texture) return;
        }
        for (const sheet of a.spriteSheets.values()) if (sheet.texture === texture) return;
        for (const atlas of a.atlases.values()) if (atlas.texture === texture) return;
        for (const material of a.materials.values()) {
            if (material.textures.includes(texture)) return;
        }
        for (const asset of this.#owners.keys()) {
            if (imageOf(asset) === texture) return;
            if (asset instanceof BrioSprite && asset.normalMap === texture) return;
        }
        this.#host.releaseTexture(texture);
        texture.dispose();
        TextureRegistry.release(texture);
    }
}

/** Loads the image of `texture`, which is `what` for the message of a failure. */
async function loadImage(texture: BrioTexture, what: string, files: AssetFiles): Promise<void> {
    try {
        await texture.loadImage(files);
    } catch (cause) {
        throw new Error(`Failed to load ${what} from '${texture.src}'.`, { cause });
    }
}

/** Loads what `asset` points at. */
async function loadFiles(
    asset: Exclude<PreloadAsset, BrioMesh | BrioMaterial>,
    files: AssetFiles,
): Promise<void> {
    if (asset instanceof BrioSprite) {
        const { normalMap } = asset;
        await Promise.all([
            loadImage(asset.texture, `the sprite '${asset.name}'`, files),
            normalMap &&
                loadImage(normalMap, `the normal map of the sprite '${asset.name}'`, files),
        ]);
        asset.measure();
    } else if (asset instanceof BrioSpriteSheet) {
        try {
            await asset.texture.decode(files);
        } catch (cause) {
            throw new Error(
                `Failed to load the sprite sheet '${asset.name}' from '${asset.texture.src}'.`,
                { cause },
            );
        }
    } else if (asset instanceof BrioAtlas) {
        await asset.mount(files);
    } else {
        await asset.load(files);
    }
}

/** Gives `asset` something to show or play in place of its files. */
async function showPlaceholder(
    asset: Exclude<PreloadAsset, BrioMesh | BrioMaterial>,
): Promise<void> {
    if (asset instanceof BrioSprite) {
        const relief = asset.normalMap;
        asset.normalMap = undefined;
        // Only the normal map is missing: the sprite is drawn without its relief
        if (relief && asset.element.naturalWidth > 0) {
            asset.measure();
            return;
        }
        // Regions of the image keep their place, so the sprite covers the whole of it
        const rect = asset.sourceRect;
        await asset.texture.usePlaceholder(
            rect ? rect.x + rect.width : PLACEHOLDER_SIZE,
            rect ? rect.y + rect.height : PLACEHOLDER_SIZE,
        );
        asset.measure();
    } else if (asset instanceof BrioSpriteSheet) {
        await asset.texture.usePlaceholder(
            asset.columns * asset.cellWidth,
            asset.rows * asset.cellHeight,
            true,
        );
    } else if (asset instanceof BrioAtlas) {
        await asset.texture.usePlaceholder(asset.width, asset.height, true);
    } else if (
        asset instanceof BrioAudio ||
        asset instanceof BrioModel ||
        asset instanceof BrioEnvironment
    ) {
        asset.usePlaceholder();
    } else if (asset instanceof BrioBitmapFont) {
        await asset.usePlaceholder();
    }
}
