import { BROWSER_FILES, placeholderImage, type AssetFiles } from "./assetFetch";

/** Texel sampling of a `BrioTexture` on GPU backends: smooth (`"linear"`, mipmapped) or blocky (`"nearest"`). */
export type TextureFilter = "linear" | "nearest";

/**
 * Behavior of UVs outside `[0, 1]` on GPU backends: tile the image (`"repeat"`), tile it with every other copy mirrored
 * (`"mirror"`) or stretch its edge (`"clamp"`).
 */
export type TextureWrap = "repeat" | "mirror" | "clamp";

/** Whether `image` is an `<img>` element (`false` where the DOM is missing, as in a worker). */
function isImageElement(image: ImageBitmap | HTMLImageElement): image is HTMLImageElement {
    return typeof HTMLImageElement !== "undefined" && image instanceof HTMLImageElement;
}

/**
 * Represents a decoded visual image resource (`BrioTexture`) loaded from a single source URI
 * and shared across any number of 2D sprites, atlases, or 3D materials without memory duplication.
 *
 * @example
 * ```ts
 * const tex = TextureRegistry.acquire("./assets/sprites/tileset.png");
 * await tex.decode();
 * ```
 */
export class BrioTexture {
    /**
     * Texel sampling used when a GPU backend uploads this texture: `"linear"` (default, trilinear with mipmaps) or
     * `"nearest"` (no mipmaps, crisp pixel art). Read once at upload, so set it before the first draw.
     */
    public filter: TextureFilter = "linear";
    /**
     * UV wrapping used when a GPU backend uploads this texture: `"repeat"` (default) or `"clamp"` (sprite sheets and
     * atlases, so neighbor frames do not bleed at the borders). Read once at upload, so set it before the first draw.
     */
    public wrap: TextureWrap = "repeat";
    /** Wrapping along U, when it is not the one of `wrap`. Read once at upload. */
    public wrapU?: TextureWrap | undefined;
    /** Wrapping along V, when it is not the one of `wrap`. Read once at upload. */
    public wrapV?: TextureWrap | undefined;
    /**
     * Sampling of a texture drawn smaller than it is, when it is not the one of `filter`. Read once at upload.
     *
     * @example
     * ```ts
     * // Blocky up close, without flicker far away
     * bricks.filter = "nearest";
     * bricks.minFilter = "linear";
     * ```
     */
    public minFilter?: TextureFilter | undefined;
    /** Sampling of a texture drawn larger than it is, when it is not the one of `filter`. Read once at upload. */
    public magFilter?: TextureFilter | undefined;
    /**
     * Whether GPU backends make smaller copies of the image for distant surfaces. By default only when it is smooth when
     * drawn smaller (`minFilter`, or `filter`). Read once at upload.
     */
    public mipmaps?: boolean | undefined;
    readonly #src: string;
    readonly #element: HTMLImageElement;
    #bitmap?: ImageBitmap;
    #decoded: boolean = false;
    /** Whether the last load failed. */
    #failed: boolean = false;
    #imageLoad?: Promise<void>;
    /** Size of the placeholder shown, `0` for none. */
    #placeholderWidth: number = 0;
    #placeholderHeight: number = 0;
    /** URL the element loads. */
    #requested: string;

    /**
     * Creates a new `BrioTexture` for `src`.
     * Prefer `TextureRegistry.acquire(src)` to share instances by URI automatically.
     *
     * @param src Image source URI, or a descriptive label when `bitmap` is given
     * @param bitmap Already decoded image (e.g. an embedded glTF image), or an image element that is loading or
     *     loaded; `src` is then not fetched
     */
    constructor(src: string, bitmap?: ImageBitmap | HTMLImageElement) {
        this.#src = src;
        this.#requested = src;
        if (bitmap && isImageElement(bitmap)) {
            this.#element = bitmap;
            return;
        }
        this.#element = new Image();
        if (bitmap) {
            this.#bitmap = bitmap;
            this.#decoded = true;
        } else if (src) {
            this.#element.src = src;
        }
    }

    /**
     * Decodes encoded image bytes (PNG, JPEG, WebP) off the main thread into a ready `BrioTexture`.
     * Pixels are kept unpremultiplied and without color-space conversion, so GPU backends can sample
     * them as sRGB data.
     *
     * @param label Descriptive identifier stored as `src` (not fetched)
     * @param blob Encoded image data
     * @returns Promise resolving to a decoded `BrioTexture`
     * @example
     * ```ts
     * const tex = await BrioTexture.fromBlob("mod_ship#image0", new Blob([bytes], { type: "image/png" }));
     * ```
     */
    public static async fromBlob(label: string, blob: Blob): Promise<BrioTexture> {
        const bitmap = await createImageBitmap(blob, {
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
        });
        return new BrioTexture(label, bitmap);
    }

    /**
     * Makes a texture from pixels: a lookup table, noise, a height map or anything else a game computes.
     *
     * @param label Descriptive identifier stored as `src` (not fetched)
     * @param data Red, green, blue and alpha of each pixel, from `0` to `255`, in rows from the top; read once
     * @param width Width in pixels
     * @param height Height in pixels
     * @returns Promise resolving to a decoded `BrioTexture`
     * @throws When `data` does not have `width * height * 4` values
     * @example
     * ```ts
     * const checks = new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255, 255]);
     * const floor = await BrioTexture.fromData("floor", checks, 2, 2);
     * floor.filter = "nearest";
     * ```
     */
    public static async fromData(
        label: string,
        data: Uint8ClampedArray | Uint8Array,
        width: number,
        height: number,
    ): Promise<BrioTexture> {
        if (!(width > 0 && height > 0) || data.length !== width * height * 4) {
            throw new Error(
                `BrioTexture.fromData('${label}'): ${width}x${height} pixels need ${width * height * 4} values, got ${data.length}.`,
            );
        }
        const image = new ImageData(new Uint8ClampedArray(data), width, height);
        const bitmap = await createImageBitmap(image, {
            premultiplyAlpha: "none",
            colorSpaceConversion: "none",
        });
        return new BrioTexture(label, bitmap);
    }

    /** Source URI of the texture. */
    public get src(): string {
        return this.#src;
    }

    /** Underlying `HTMLImageElement`. */
    public get element(): HTMLImageElement {
        return this.#element;
    }

    /** Decoded `ImageBitmap` if available in the current environment. */
    public get bitmap(): ImageBitmap | undefined {
        return this.#bitmap;
    }

    /** Indicates whether the texture has finished decoding. */
    public get isDecoded(): boolean {
        return this.#decoded;
    }

    /** Natural pixel width of the texture (`0` before decoding). */
    public get width(): number {
        return this.#bitmap?.width ?? this.#element.naturalWidth ?? this.#element.width ?? 0;
    }

    /** Natural pixel height of the texture (`0` before decoding). */
    public get height(): number {
        return this.#bitmap?.height ?? this.#element.naturalHeight ?? this.#element.height ?? 0;
    }

    /**
     * Asynchronously decodes the image and creates an `ImageBitmap` when supported by the runtime.
     *
     * @param files How the image is read; `game.preload()` passes its own
     * @returns Promise resolving to this `BrioTexture`
     * @example
     * ```ts
     * await texture.decode();
     * ```
     */
    public async decode(files: AssetFiles = BROWSER_FILES): Promise<this> {
        if (this.#decoded) return this;
        this.#point(files);
        if (typeof this.#element.decode === "function") {
            try {
                await this.#element.decode();
            } catch (error) {
                this.#failed = true;
                throw error;
            }
        }
        if (typeof createImageBitmap === "function") {
            this.#bitmap = await createImageBitmap(this.#element);
        }
        this.#decoded = true;
        return this;
    }

    /**
     * Loads the image and waits for it, without making an `ImageBitmap` (the 2D canvas draws the element).
     *
     * @internal Used by `game.preload()`.
     * @param files How the image is read
     * @throws {Error} When the image cannot be loaded
     */
    public loadImage(files: AssetFiles = BROWSER_FILES): Promise<void> {
        // Sprites of one image load together: one request, and one failure for all of them
        this.#imageLoad ??= this.#loadImage(files).finally(() => {
            this.#imageLoad = undefined;
        });
        return this.#imageLoad;
    }

    async #loadImage(files: AssetFiles): Promise<void> {
        this.#point(files);
        try {
            await imageLoaded(this.#element);
        } catch (error) {
            this.#failed = true;
            throw error;
        }
    }

    /** Makes the element load what `files` says, and load again after a failure. */
    #point(files: AssetFiles): void {
        const url = files.resolve(this.#src);
        // The constructor started loading the plain URL. An element that failed stays so until its src is set again
        if (url !== this.#requested || this.#failed) this.#element.src = url;
        this.#requested = url;
        this.#failed = false;
        this.#placeholderWidth = 0;
        this.#placeholderHeight = 0;
    }

    /**
     * Shows a pattern of magenta squares, for an image that failed to load.
     *
     * @internal Used by `game.preload()`.
     * @param width Width in pixels
     * @param height Height in pixels
     * @param decode Whether to make an `ImageBitmap` of it, as `decode()` does
     */
    public async usePlaceholder(
        width: number,
        height: number,
        decode: boolean = false,
    ): Promise<void> {
        // `#failed` stays, so a later load tries the real image again
        if (width > this.#placeholderWidth || height > this.#placeholderHeight) {
            this.#placeholderWidth = Math.max(width, this.#placeholderWidth);
            this.#placeholderHeight = Math.max(height, this.#placeholderHeight);
            this.dispose();
            this.#element.src = placeholderImage(this.#placeholderWidth, this.#placeholderHeight);
        }
        await imageLoaded(this.#element);
        if (!decode) return;
        if (typeof createImageBitmap === "function") {
            this.#bitmap = await createImageBitmap(this.#element);
        }
        this.#decoded = true;
    }

    /**
     * Closes the decoded `ImageBitmap` and marks the texture as not decoded (`decode()` can run again). A GPU copy
     * uploaded by a backend is freed separately, by `RenderBackend.releaseTexture()`.
     */
    public dispose(): void {
        if (this.#bitmap && typeof this.#bitmap.close === "function") {
            this.#bitmap.close();
        }
        this.#bitmap = undefined;
        this.#decoded = false;
    }
}

/** Stands for `WeakRef` where it does not exist. */
interface StrongRef {
    deref(): BrioTexture | undefined;
}

/** Waits until `element` has its pixels. */
function imageLoaded(element: HTMLImageElement): Promise<void> {
    // Data URLs and cached images may already be decoded
    if (element.complete && element.naturalWidth > 0) return Promise.resolve();
    return new Promise((resolve, reject) => {
        const settle = (loaded: boolean): void => {
            element.removeEventListener("load", onLoad);
            element.removeEventListener("error", onError);
            if (loaded) resolve();
            else reject(new Error(`Failed to load the image '${element.src}'.`));
        };
        const onLoad = (): void => settle(true);
        const onError = (): void => settle(false);
        element.addEventListener("load", onLoad);
        element.addEventListener("error", onError);
        // An image that failed before this call fires no event again; decode() tells
        element.decode?.().catch(() => {
            if (element.complete && element.naturalWidth === 0) settle(false);
        });
    });
}

/**
 * Flyweight registry (`TextureRegistry`) ensuring each unique image URI is loaded and decoded at most once in memory.
 *
 * @example
 * ```ts
 * const texA = TextureRegistry.acquire("./hero.png");
 * const texB = TextureRegistry.acquire("./hero.png");
 * console.log(texA === texB); // true
 * ```
 */
export class TextureRegistry {
    /** Weak where the runtime allows it: an image nobody holds any more is not kept for its URL. */
    static readonly #cache = new Map<string, WeakRef<BrioTexture> | StrongRef>();
    static readonly #finalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<string>((src) => {
                  if (!TextureRegistry.#cache.get(src)?.deref()) TextureRegistry.#cache.delete(src);
              })
            : undefined;

    /**
     * Returns the shared `BrioTexture` instance for `src`, creating and caching it if not yet registered.
     *
     * @param src Image source URI
     * @returns Shared `BrioTexture` instance
     */
    public static acquire(src: string): BrioTexture {
        let tex = this.#cache.get(src)?.deref();
        if (!tex) {
            tex = new BrioTexture(src);
            if (typeof WeakRef === "undefined") {
                const kept = tex;
                this.#cache.set(src, { deref: () => kept });
            } else {
                this.#cache.set(src, new WeakRef(tex));
                this.#finalizer?.register(tex, src);
            }
        }
        return tex;
    }

    /**
     * Checks whether a texture with `src` is already cached in the registry.
     *
     * @param src Image source URI
     * @returns `true` if cached
     */
    public static has(src: string): boolean {
        return this.#cache.get(src)?.deref() !== undefined;
    }

    /**
     * Forgets the texture of `src`, so the next `acquire()` loads the image again. Holders of the old one keep it.
     *
     * @param texture Texture to forget
     */
    public static release(texture: BrioTexture): void {
        if (this.#cache.get(texture.src)?.deref() === texture) this.#cache.delete(texture.src);
    }

    /**
     * Disposes and removes all cached textures from the registry.
     */
    public static clear(): void {
        for (const ref of this.#cache.values()) ref.deref()?.dispose();
        this.#cache.clear();
    }
}
