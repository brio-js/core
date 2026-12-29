import type { RasterPlaneDraw, SpriteDraw, SpriteImage } from "../contracts/RenderBackend";
import {
    FLOATS_PER_SPRITE,
    imageHeight,
    imageWidth,
    isDynamicImage,
    packSprite,
    SPRITE_BATCH_CAPACITY,
    SPRITE_TEXTURE_SLOTS,
} from "../gpu/SpritePacking";
import { GpuArena } from "./GpuArena";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";
import { WebGPUPlaneRenderer } from "./WebGPUPlaneRenderer";
import type { WebGPUResources } from "./WebGPUResources";
import { buildSpriteWgsl } from "./WebGPUShaders";

/** The pixels of an image on the GPU. A copy that queued sprites read is replaced, never written again. */
interface ImageCopy {
    readonly texture: GPUTexture;
    readonly view: GPUTextureView;
    readonly mipmaps: boolean;
    /** Bind groups of batches of this image alone: nearest, then smooth. */
    nearest: GPUBindGroup | undefined;
    smooth: GPUBindGroup | undefined;
}

/** GPU state of a sprite image. */
interface SpriteTexture {
    copy: ImageCopy;
    width: number;
    height: number;
    /** The image loaded another source since the upload. */
    stale: boolean;
    /** The pixels can change without a `load` event (a canvas): uploaded once per run, or when their version changes. */
    readonly dynamic: boolean;
    /** Run of the last upload. */
    run: number;
    /** `SpriteDraw.version` of the last upload. */
    version: number;
    /** Run that last queued a sprite of the image. */
    used: number;
    /** Batch that has the image in `nearestSlot` or `smoothSlot` (`-1` when it has not). */
    batch: number;
    nearestSlot: number;
    smoothSlot: number;
}

/** Consecutive sprites that share a draw call, or one raster plane. */
interface SpriteBatch {
    /** Images by slot, and whether each is filtered. */
    readonly copies: (ImageCopy | undefined)[];
    readonly smooth: boolean[];
    slots: number;
    first: number;
    count: number;
    /** Index of the raster plane drawn instead of sprites, or `-1`. */
    plane: number;
    /** Bind group of several images and the views it was made of: a steady frame makes the same batches again. */
    group: GPUBindGroup | undefined;
    readonly groupViews: (GPUTextureView | undefined)[];
    readonly groupSmooth: boolean[];
}

/** What `#textureOf()` found for an image. */
const NOT_READY = 0;
const TOO_LARGE = 1;

const STRIDE = FLOATS_PER_SPRITE * 4;

/**
 * Draws 2D sprites as instanced quads for `WebGPUBackend` (T-01), the twin of `WebGL2SpriteBatcher`: one instance per
 * sprite, one draw call per batch of up to `SPRITE_TEXTURE_SLOTS` images and `SPRITE_BATCH_CAPACITY` sprites. Images are
 * uploaded once (canvases once per run or per version), premultiplied, without sRGB decoding, so blending matches the 2D
 * canvas, with mipmaps when smooth sprites need them. Raster planes are drawn between the batches, in order.
 *
 * @internal
 */
export class WebGPUSpriteBatcher {
    readonly #device: GPUDevice;
    readonly #resources: WebGPUResources;
    readonly #sprites: GpuArena;
    readonly #canvasSize = new Float32Array(4);
    readonly #canvasBuffer: GPUBuffer;
    readonly #canvasGroup: GPUBindGroup;
    /** Pipelines for batches of one image and of several. */
    readonly #single: { layout: GPUBindGroupLayout; pipeline: GPURenderPipeline };
    readonly #multi: { layout: GPUBindGroupLayout; pipeline: GPURenderPipeline };
    readonly #planes: WebGPUPlaneRenderer;
    #textures = new WeakMap<SpriteImage, SpriteTexture>();
    readonly #batches: SpriteBatch[] = [];
    #batchCount: number = 0;
    /** Number of the last batch, never reused, so an image knows whether its slots belong to it. */
    #serial: number = 0;
    #count: number = 0;
    #current: SpriteTexture | undefined;
    #lastImage: SpriteImage | undefined;
    #run: number = 0;
    /** Textures replaced while sprites of this run still read them. */
    readonly #retired: GPUTexture[] = [];

    /**
     * @param device Device that owns the pipeline and buffers
     * @param resources Texture uploads and samplers of the backend
     * @param format Format of the canvas
     * @param samples Samples per pixel of the canvas
     */
    public constructor(
        device: GPUDevice,
        resources: WebGPUResources,
        format: GPUTextureFormat,
        samples: number,
    ) {
        this.#device = device;
        this.#resources = resources;
        this.#sprites = new GpuArena(device, GPUBufferUsage.VERTEX, FLOATS_PER_SPRITE * 256);
        const canvasLayout = device.createBindGroupLayout({
            entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX, buffer: {} }],
        });
        this.#canvasBuffer = device.createBuffer({
            size: this.#canvasSize.byteLength,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this.#canvasGroup = device.createBindGroup({
            layout: canvasLayout,
            entries: [{ binding: 0, resource: { buffer: this.#canvasBuffer } }],
        });
        const pipelineOf = (slots: number) => {
            const visibility = GPUShaderStage.FRAGMENT;
            const layout = device.createBindGroupLayout({
                entries: Array.from({ length: slots }, (_, i) => [
                    { binding: i * 2, visibility, texture: {} },
                    { binding: i * 2 + 1, visibility, sampler: {} },
                ]).flat(),
            });
            const module = device.createShaderModule({ code: buildSpriteWgsl(slots) });
            const pipeline = device.createRenderPipeline({
                layout: device.createPipelineLayout({ bindGroupLayouts: [canvasLayout, layout] }),
                vertex: {
                    module,
                    buffers: [
                        {
                            arrayStride: STRIDE,
                            stepMode: "instance",
                            attributes: [
                                { shaderLocation: 0, offset: 0, format: "float32x2" },
                                { shaderLocation: 1, offset: 8, format: "float32x4" },
                                { shaderLocation: 2, offset: 24, format: "float32x4" },
                                { shaderLocation: 3, offset: 40, format: "float32x2" },
                            ],
                        },
                    ],
                },
                fragment: { module, targets: [{ format, blend: PREMULTIPLIED_BLEND }] },
                primitive: { topology: "triangle-strip" },
                multisample: { count: samples },
            });
            return { layout, pipeline };
        };
        this.#single = pipelineOf(1);
        this.#multi = pipelineOf(SPRITE_TEXTURE_SLOTS);
        this.#planes = new WebGPUPlaneRenderer(device, resources, canvasLayout, format, samples);
    }

    /** Draw calls the current run needs. */
    public get drawCalls(): number {
        return this.#batchCount;
    }

    /** Starts a run, dropping what an unfinished one queued. */
    public begin(width: number, height: number): void {
        this.discard();
        this.#planes.begin();
        this.#run++;
        const size = this.#canvasSize;
        if (size[0] !== 2 / width || size[1] !== 2 / height) {
            size[0] = 2 / width;
            size[1] = 2 / height;
            this.#device.queue.writeBuffer(this.#canvasBuffer, 0, size);
        }
    }

    /**
     * Queues one sprite.
     *
     * @returns `false` when the image is larger than the device allows: the caller draws it on the 2D canvas. An image
     * still loading returns `true` and draws nothing, like `drawImage()`.
     */
    public add(sprite: Readonly<SpriteDraw>): boolean {
        const image = sprite.image;
        if (!image) return true;
        const smooth = sprite.smooth;
        let entry = this.#current;
        if (
            image !== this.#lastImage ||
            !entry ||
            entry.stale ||
            (smooth && !entry.copy.mipmaps) ||
            (entry.dynamic && entry.version !== sprite.version)
        ) {
            const found = this.#textureOf(image, sprite.version, smooth);
            if (found === NOT_READY) return true;
            if (found === TOO_LARGE) return false;
            entry = found;
            this.#current = entry;
            this.#lastImage = image;
        }
        let batch = this.#batchCount > 0 ? this.#batches[this.#batchCount - 1] : undefined;
        if (!batch || batch.plane >= 0 || batch.count === SPRITE_BATCH_CAPACITY) {
            batch = this.#nextBatch();
        }
        let slot = -1;
        if (entry.batch === this.#serial) slot = smooth ? entry.smoothSlot : entry.nearestSlot;
        if (slot < 0) {
            if (batch.slots === SPRITE_TEXTURE_SLOTS) batch = this.#nextBatch();
            if (entry.batch !== this.#serial) {
                entry.batch = this.#serial;
                entry.nearestSlot = -1;
                entry.smoothSlot = -1;
            }
            slot = batch.slots++;
            batch.copies[slot] = entry.copy;
            batch.smooth[slot] = smooth;
            if (smooth) entry.smoothSlot = slot;
            else entry.nearestSlot = slot;
        }
        entry.used = this.#run;
        const at = this.#sprites.allocate(FLOATS_PER_SPRITE, FLOATS_PER_SPRITE);
        packSprite(
            this.#sprites.data,
            at / FLOATS_PER_SPRITE,
            sprite,
            entry.width,
            entry.height,
            slot,
        );
        batch.count++;
        this.#count++;
        return true;
    }

    /**
     * Queues a raster plane after the sprites queued before it.
     *
     * @returns `false` when its image is larger than the device allows
     */
    public addPlane(plane: Readonly<RasterPlaneDraw>): boolean {
        const index = this.#planes.add(plane);
        if (index < 0) return false;
        this.#nextBatch().plane = index;
        return true;
    }

    /** Copies the queued sprites and planes to the GPU, before the commands of the run are submitted. */
    public upload(): void {
        this.#sprites.upload();
        this.#planes.upload();
    }

    /** Encodes the draws of the run. */
    public draw(pass: GPURenderPassEncoder): void {
        pass.setBindGroup(0, this.#canvasGroup);
        for (let i = 0; i < this.#batchCount; i++) {
            const batch = this.#batches[i];
            if (batch.plane >= 0) {
                this.#planes.draw(pass, batch.plane);
                continue;
            }
            const several = batch.slots > 1;
            pass.setPipeline(several ? this.#multi.pipeline : this.#single.pipeline);
            pass.setVertexBuffer(0, this.#sprites.buffer);
            pass.setBindGroup(1, several ? this.#groupOf(batch) : this.#singleGroupOf(batch));
            pass.draw(4, batch.count, 0, batch.first);
        }
    }

    /** Forgets the queued sprites and planes. */
    public discard(): void {
        for (let i = 0; i < this.#batchCount; i++) {
            const { copies, slots } = this.#batches[i];
            for (let slot = 0; slot < slots; slot++) copies[slot] = undefined;
        }
        for (let i = 0; i < this.#retired.length; i++) this.#retired[i].destroy();
        this.#retired.length = 0;
        this.#batchCount = 0;
        this.#serial++;
        this.#count = 0;
        this.#current = undefined;
        this.#lastImage = undefined;
        this.#sprites.reset();
        this.#planes.discard();
    }

    #nextBatch(): SpriteBatch {
        const batch = (this.#batches[this.#batchCount++] ??= {
            copies: new Array<ImageCopy | undefined>(SPRITE_TEXTURE_SLOTS).fill(undefined),
            smooth: new Array<boolean>(SPRITE_TEXTURE_SLOTS).fill(false),
            slots: 0,
            first: 0,
            count: 0,
            plane: -1,
            group: undefined,
            groupViews: new Array<GPUTextureView | undefined>(SPRITE_TEXTURE_SLOTS).fill(undefined),
            groupSmooth: new Array<boolean>(SPRITE_TEXTURE_SLOTS).fill(false),
        });
        this.#serial++;
        batch.slots = 0;
        batch.first = this.#count;
        batch.count = 0;
        batch.plane = -1;
        return batch;
    }

    #samplerOf(smooth: boolean): GPUSampler {
        return this.#resources.sampler(smooth ? "linear" : "nearest", "clamp-to-edge", smooth);
    }

    #singleGroupOf(batch: SpriteBatch): GPUBindGroup | undefined {
        const copy = batch.copies[0];
        if (!copy) return undefined;
        const smooth = batch.smooth[0];
        return (copy[smooth ? "smooth" : "nearest"] ??= this.#device.createBindGroup({
            layout: this.#single.layout,
            entries: [
                { binding: 0, resource: copy.view },
                { binding: 1, resource: this.#samplerOf(smooth) },
            ],
        }));
    }

    /** The bind group of a batch of several images; empty slots hold a white pixel, which no sprite reads. */
    #groupOf(batch: SpriteBatch): GPUBindGroup {
        const views = batch.groupViews;
        let same = batch.group !== undefined;
        for (let i = 0; i < SPRITE_TEXTURE_SLOTS; i++) {
            const used = i < batch.slots;
            const view = (used ? batch.copies[i]?.view : undefined) ?? this.#resources.white.view;
            const smooth = used && batch.smooth[i];
            if (views[i] === view && batch.groupSmooth[i] === smooth) continue;
            views[i] = view;
            batch.groupSmooth[i] = smooth;
            same = false;
        }
        if (!batch.group || !same) batch.group = this.#createGroup(batch);
        return batch.group;
    }

    #createGroup(batch: SpriteBatch): GPUBindGroup {
        return this.#device.createBindGroup({
            layout: this.#multi.layout,
            entries: batch.groupViews.flatMap((view, i) => [
                { binding: i * 2, resource: view ?? this.#resources.white.view },
                { binding: i * 2 + 1, resource: this.#samplerOf(batch.groupSmooth[i]) },
            ]),
        });
    }

    #textureOf(
        image: SpriteImage,
        version: number,
        smooth: boolean,
    ): SpriteTexture | typeof NOT_READY | typeof TOO_LARGE {
        const entry = this.#textures.get(image);
        if (
            entry &&
            !entry.stale &&
            (entry.copy.mipmaps || !smooth) &&
            (!entry.dynamic ||
                (version === entry.version && (version >= 0 || entry.run === this.#run)))
        ) {
            return entry;
        }
        return this.#uploadImage(image, entry, version, smooth);
    }

    /** Uploads the pixels of `image`. Apart from the lookup, whose every call would allocate the scope of the closure. */
    #uploadImage(
        image: SpriteImage,
        entry: SpriteTexture | undefined,
        version: number,
        smooth: boolean,
    ): SpriteTexture | typeof NOT_READY | typeof TOO_LARGE {
        const width = imageWidth(image);
        const height = imageHeight(image);
        // An image still loading (or broken) draws nothing, like drawImage()
        if (width === 0 || height === 0) return NOT_READY;
        const limit = this.#device.limits.maxTextureDimension2D;
        if (width > limit || height > limit) return TOO_LARGE;
        // Mipmaps are built only when smooth sprites need them, so pixel art and canvases redrawn often skip the cost
        const mipmaps = smooth || entry?.copy.mipmaps === true;
        // Uploads run before every draw of the run: sprites already queued keep the old pixels in the old texture
        const reuse =
            entry?.width === width &&
            entry.height === height &&
            entry.copy.mipmaps === mipmaps &&
            entry.used !== this.#run;
        const texture = this.#resources.upload(
            image,
            width,
            height,
            "rgba8unorm",
            mipmaps,
            true,
            reuse ? entry?.copy.texture : undefined,
        );
        const copy =
            entry && reuse
                ? entry.copy
                : {
                      texture,
                      view: texture.createView(),
                      mipmaps,
                      nearest: undefined,
                      smooth: undefined,
                  };
        if (entry) {
            if (!reuse) this.#retired.push(entry.copy.texture);
            entry.copy = copy;
            entry.width = width;
            entry.height = height;
            entry.stale = false;
            entry.run = this.#run;
            entry.version = version;
            entry.batch = -1;
            return entry;
        }
        const created: SpriteTexture = {
            copy,
            width,
            height,
            stale: false,
            dynamic: isDynamicImage(image),
            run: this.#run,
            version,
            used: -1,
            batch: -1,
            nearestSlot: -1,
            smoothSlot: -1,
        };
        this.#textures.set(image, created);
        // A new src decodes into the same element: upload it again then
        (image as HTMLImageElement).addEventListener?.("load", () => {
            created.stale = true;
        });
        return created;
    }
}
