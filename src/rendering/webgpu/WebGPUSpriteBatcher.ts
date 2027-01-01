import type { BrioMaterial } from "../../assets/BrioMaterial";
import type { BrioShader } from "../../assets/BrioShader";
import type {
    RasterPlaneDraw,
    SpriteDraw,
    SpriteImage,
    SpriteView,
} from "../contracts/RenderBackend";
import {
    FLOATS_PER_SPRITE,
    gridVertices,
    imageHeight,
    imageWidth,
    isDynamicImage,
    NORMAL_SLOT,
    packSprite,
    SPRITE_BATCH_CAPACITY,
    SPRITE_TEXTURE_SLOTS,
    spriteGrid,
} from "../gpu/SpritePacking";
import { textureBytes } from "../gpu/GpuMemory";
import type { ShaderGlobalValues } from "../gpu/ShaderGlobalValues";
import {
    sameSpriteLights,
    SPRITE_LIGHT_FLOATS,
    spriteLightFloats,
    UNLIT_SPRITES,
} from "../gpu/SpriteLights";
import { IDENTITY_VIEW, inverseView, sameView, VIEW_FLOATS } from "../gpu/SpriteViews";
import { NO_TINT } from "../tintedImages";
import type { CompilerWatch } from "./CompilerWatch";
import { GpuArena, UNIFORM_ALIGNMENT } from "./GpuArena";
import { pushShaderParameters } from "./ShaderParameters";
import { SPRITE_LAYOUT, WebGPUCanvasShaders, type CanvasPipeline } from "./WebGPUCanvasShaders";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";
import { WebGPUPlaneRenderer } from "./WebGPUPlaneRenderer";
import type { WebGPUResources } from "./WebGPUResources";
import { buildLitSpriteWgsl, buildSpriteWgsl, MAX_PARAMETER_FLOATS } from "./WebGPUShaders";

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
    /** Material and pipeline of a batch drawn with a custom shader, and the offsets of its parameters. */
    material: BrioMaterial | undefined;
    shaded: CanvasPipeline | undefined;
    readonly offsets: Uint32Array;
    /** Grid of its sprites (`spriteGrid()`), `0` for plain ones. */
    grid: number;
    /** Bind group of several images and the views it was made of: a steady frame makes the same batches again. */
    group: GPUBindGroup | undefined;
    readonly groupViews: (GPUTextureView | undefined)[];
    readonly groupSmooth: boolean[];
    /** Whether the batch has lights, and the offset of their block (that of the full colors without them). */
    lit: boolean;
    readonly lights: Uint32Array;
    /** Normal maps by slot. */
    readonly normals: (ImageCopy | undefined)[];
    /** Bind group of a batch with lights, and the views it was made of: the images, then their normal maps. */
    litGroup: GPUBindGroup | undefined;
    readonly litViews: (GPUTextureView | undefined)[];
    readonly litSmooth: boolean[];
}

/** What `#textureOf()` found for an image. */
const NOT_READY = 0;
const TOO_LARGE = 1;

/** What the batcher needs from the backend. @internal */
export interface SpriteBatcherOptions {
    /** Format of the canvas. */
    readonly format: GPUTextureFormat;
    /** Samples per pixel of the canvas. */
    readonly samples: number;
    /** Follows what the compiler says about custom shaders. */
    readonly compiler: CompilerWatch;
    /** The `"canvas"` shader of a material when the backend can use it. */
    shaderOf(this: void, material: BrioMaterial): BrioShader | undefined;
    /** Resolves a CSS color to sRGB floats, for shader parameters. */
    colorOf(this: void, color: string): Float32Array;
    /** Parameters of shaders that their materials do not set. */
    readonly globals: ShaderGlobalValues;
    /** Influences of `game.interaction` (`gpu/Influences.ts`). */
    readonly influences: GPUBuffer;
}

/**
 * Draws 2D sprites as instanced quads for `WebGPUBackend` (T-01), the twin of `WebGL2SpriteBatcher`: one instance per
 * sprite, one draw call per batch of up to `SPRITE_TEXTURE_SLOTS` images and `SPRITE_BATCH_CAPACITY` sprites. Images are
 * uploaded once (canvases once per run or per version), premultiplied, without sRGB decoding, so blending matches the 2D
 * canvas, with mipmaps when smooth sprites need them. Raster planes are drawn between the batches, in order. Sprites
 * with a `"canvas"` shader have batches of their own: one material and one image each.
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
    /** Pipeline for batches with lights, built with the first one. */
    #litPipeline: { layout: GPUBindGroupLayout; pipeline: GPURenderPipeline } | undefined;
    readonly #canvasLayout: GPUBindGroupLayout;
    readonly #lightsLayout: GPUBindGroupLayout;
    /** Blocks of lights of the run, and the bind group over their buffer. */
    readonly #lightBlocks: GpuArena;
    #lightsBuffer: GPUBuffer | undefined;
    #lightsGroup: GPUBindGroup | undefined;
    /** Lights of the sprites being added, and whether there are any. */
    readonly #lights = new Float32Array(SPRITE_LIGHT_FLOATS);
    #hasLights: boolean = false;
    /** Offset of that block in the run, or `-1` until a batch needs it; the same for the block without lights. */
    #lightsOffset: number = -1;
    #unlitOffset: number = -1;
    /** Normal map of the last sprite with one, and the image it came from. */
    #currentNormals: SpriteTexture | undefined;
    #lastNormals: SpriteImage | undefined;
    readonly #planes: WebGPUPlaneRenderer;
    readonly #options: SpriteBatcherOptions;
    readonly #shaders: WebGPUCanvasShaders;
    /** Parameters of the shaded batches, and the bind group over their buffer. */
    readonly #parameters: GpuArena;
    #parametersBuffer: GPUBuffer | undefined;
    #parametersGroup: GPUBindGroup | undefined;
    #time: number = 0;
    /** Canvas pixels to the world, for the sprites being added, and its offset in the run (`-1` until one needs it). */
    readonly #view = inverseView(new Float32Array(VIEW_FLOATS), IDENTITY_VIEW);
    readonly #nextView = new Float32Array(VIEW_FLOATS);
    #viewOffset: number = -1;
    /** Whether a batch of the run has a custom shader. */
    #shaded: boolean = false;
    /** Material of the last sprite with one, and the pipeline it draws with (`undefined`: plain). */
    #lastMaterial: BrioMaterial | undefined;
    #lastPipeline: CanvasPipeline | undefined;
    #textures = new WeakMap<SpriteImage, SpriteTexture>();
    /** Destroys the texture of an image that was garbage-collected. */
    readonly #finalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<SpriteTexture>((entry) => this.#destroy(entry))
            : undefined;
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
     * @param options What it needs from the backend
     */
    public constructor(
        device: GPUDevice,
        resources: WebGPUResources,
        options: SpriteBatcherOptions,
    ) {
        const { format, samples } = options;
        this.#options = options;
        this.#parameters = new GpuArena(device, GPUBufferUsage.UNIFORM, MAX_PARAMETER_FLOATS * 4);
        this.#device = device;
        this.#resources = resources;
        this.#sprites = new GpuArena(device, GPUBufferUsage.VERTEX, FLOATS_PER_SPRITE * 256);
        const canvasLayout = device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                    buffer: {},
                },
                {
                    binding: 1,
                    visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
                    buffer: {},
                },
            ],
        });
        this.#canvasLayout = canvasLayout;
        this.#lightBlocks = new GpuArena(device, GPUBufferUsage.UNIFORM, UNIFORM_ALIGNMENT);
        this.#lightsLayout = device.createBindGroupLayout({
            entries: [
                {
                    binding: 0,
                    visibility: GPUShaderStage.FRAGMENT,
                    buffer: { type: "uniform", hasDynamicOffset: true },
                },
            ],
        });
        this.#canvasBuffer = device.createBuffer({
            size: this.#canvasSize.byteLength,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        this.#canvasGroup = device.createBindGroup({
            layout: canvasLayout,
            entries: [
                { binding: 0, resource: { buffer: this.#canvasBuffer } },
                { binding: 1, resource: { buffer: options.influences } },
            ],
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
                    buffers: [SPRITE_LAYOUT],
                },
                fragment: { module, targets: [{ format, blend: PREMULTIPLIED_BLEND }] },
                primitive: { topology: "triangle-strip" },
                multisample: { count: samples },
            });
            return { layout, pipeline };
        };
        this.#single = pipelineOf(1);
        this.#multi = pipelineOf(SPRITE_TEXTURE_SLOTS);
        this.#shaders = new WebGPUCanvasShaders(
            device,
            options.compiler,
            canvasLayout,
            this.#single.layout,
            this.#lightsLayout,
            format,
            samples,
        );
        this.#planes = new WebGPUPlaneRenderer(
            device,
            resources,
            canvasLayout,
            this.#lightsLayout,
            format,
            samples,
        );
    }

    /** Draw calls the current run needs. */
    public get drawCalls(): number {
        return this.#batchCount;
    }

    /**
     * Starts a run, dropping what an unfinished one queued.
     *
     * @param width Width of the canvas
     * @param height Height of the canvas
     * @param time Game time in seconds, for custom shaders
     */
    public begin(width: number, height: number, time: number): void {
        this.discard();
        this.#planes.begin();
        this.#run++;
        this.#time = time;
        const size = this.#canvasSize;
        if (size[0] !== 2 / width || size[1] !== 2 / height) {
            size[0] = 2 / width;
            size[1] = 2 / height;
            this.#device.queue.writeBuffer(this.#canvasBuffer, 0, size);
        }
    }

    /**
     * Sets the lights of the sprites and planes added from now on, in this run and the next ones.
     *
     * @param lights Block of `gpu/SpriteLights.ts`, copied, or `undefined` for none
     */
    public setLights(lights: Float32Array | undefined): void {
        if (lights ? this.#hasLights && sameSpriteLights(lights, this.#lights) : !this.#hasLights)
            return;
        this.#hasLights = lights !== undefined;
        this.#lightsOffset = -1;
        if (lights) this.#lights.set(lights);
    }

    /** Sets where the world is for the shaders of the sprites added from now on. */
    public setView(view: Readonly<SpriteView>): void {
        const next = inverseView(this.#nextView, view);
        if (sameView(next, this.#view)) return;
        this.#view.set(next);
        this.#viewOffset = -1;
    }

    /** Offset of the view that a new batch reads, copied to the run when it is the first one to need it. */
    #offsetOfView(): number {
        if (this.#viewOffset < 0) this.#viewOffset = this.#parameters.push(this.#view);
        return this.#viewOffset;
    }

    /** Offset of the block that a new batch reads, copied to the run when it is the first one to need it. */
    #blockOffset(): number {
        const known = this.#hasLights ? this.#lightsOffset : this.#unlitOffset;
        if (known >= 0) return known;
        const block = this.#hasLights ? this.#lights : UNLIT_SPRITES;
        const at = this.#lightBlocks.allocate(SPRITE_LIGHT_FLOATS, UNIFORM_ALIGNMENT / 4);
        const floats = this.#hasLights ? spriteLightFloats(block) : block.length;
        const data = this.#lightBlocks.data;
        for (let i = 0; i < floats; i++) data[at + i] = block[i];
        if (this.#hasLights) this.#lightsOffset = at * 4;
        else this.#unlitOffset = at * 4;
        return at * 4;
    }

    /** The normal map `image`, or `undefined` while it cannot be read. */
    #reliefOf(image: SpriteImage, smooth: boolean): ImageCopy | undefined {
        let entry = this.#currentNormals;
        if (
            image !== this.#lastNormals ||
            !entry ||
            entry.stale ||
            entry.dynamic ||
            (smooth && !entry.copy.mipmaps)
        ) {
            const found = this.#textureOf(image, -1, smooth);
            if (found === NOT_READY || found === TOO_LARGE) return undefined;
            entry = found;
            this.#lastNormals = image;
            this.#currentNormals = found;
        }
        entry.used = this.#run;
        return entry.copy;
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
        const shaded = sprite.material ? this.#pipelineOf(sprite.material) : undefined;
        if (!shaded && sprite.needsShader === true) return false;
        // Two materials can share a shader, and differ in their parameters
        const material = shaded ? sprite.material : undefined;
        const grid = shaded ? spriteGrid(sprite) : 0;
        const lit = this.#hasLights;
        const relief =
            lit && sprite.normals && !shaded ? this.#reliefOf(sprite.normals, smooth) : undefined;
        let batch = this.#batchCount > 0 ? this.#batches[this.#batchCount - 1] : undefined;
        if (
            !batch ||
            batch.plane >= 0 ||
            batch.count === SPRITE_BATCH_CAPACITY ||
            batch.material !== material ||
            batch.grid !== grid ||
            (shaded && batch.offsets[2] !== this.#viewOffset) ||
            batch.lit !== lit ||
            (lit && batch.lights[0] !== this.#lightsOffset)
        ) {
            batch = this.#nextBatch(material, shaded, grid);
        }
        let slot = -1;
        if (entry.batch === this.#serial) slot = smooth ? entry.smoothSlot : entry.nearestSlot;
        if (slot >= 0 && batch.normals[slot] !== relief) {
            batch = this.#nextBatch(material, shaded, grid);
            slot = -1;
        }
        if (slot < 0) {
            if (batch.slots === (shaded ? 1 : SPRITE_TEXTURE_SLOTS)) {
                batch = this.#nextBatch(material, shaded, grid);
            }
            if (entry.batch !== this.#serial) {
                entry.batch = this.#serial;
                entry.nearestSlot = -1;
                entry.smoothSlot = -1;
            }
            slot = batch.slots++;
            batch.copies[slot] = entry.copy;
            batch.normals[slot] = relief;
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
            relief ? slot + NORMAL_SLOT : slot,
            shaded ? grid : (sprite.tint ?? NO_TINT),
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
        const batch = this.#nextBatch();
        batch.plane = index;
        batch.lights[0] = this.#blockOffset();
        return true;
    }

    /** Copies the queued sprites and planes to the GPU, before the commands of the run are submitted. */
    public upload(): void {
        this.#sprites.upload();
        this.#planes.upload();
        this.#lightBlocks.upload();
        if (!this.#shaded) return;
        this.#parameters.upload();
        const size = this.#canvasSize;
        const time = Math.fround(this.#time);
        if (size[2] === time) return;
        size[2] = time;
        this.#device.queue.writeBuffer(this.#canvasBuffer, 0, size);
    }

    /** Encodes the draws of the run. */
    public draw(pass: GPURenderPassEncoder): void {
        pass.setBindGroup(0, this.#canvasGroup);
        for (let i = 0; i < this.#batchCount; i++) {
            const batch = this.#batches[i];
            if (batch.plane >= 0) {
                pass.setBindGroup(2, this.#groupOfLights(), batch.lights, 0, 1);
                this.#planes.draw(pass, batch.plane);
                continue;
            }
            const shaded = batch.shaded?.pipeline;
            if (shaded) {
                pass.setPipeline(shaded);
                pass.setVertexBuffer(0, this.#sprites.buffer);
                pass.setBindGroup(1, this.#singleGroupOf(batch));
                pass.setBindGroup(2, this.#groupOfParameters(), batch.offsets, 0, 3);
                pass.setBindGroup(3, this.#groupOfLights(), batch.lights, 0, 1);
                pass.draw(gridVertices(batch.grid), batch.count, 1, batch.first);
                continue;
            }
            if (batch.lit) {
                pass.setPipeline(this.#lit().pipeline);
                pass.setVertexBuffer(0, this.#sprites.buffer);
                pass.setBindGroup(1, this.#litGroupOf(batch));
                pass.setBindGroup(2, this.#groupOfLights(), batch.lights, 0, 1);
                pass.draw(4, batch.count, 0, batch.first);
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
            const batch = this.#batches[i];
            for (let slot = 0; slot < batch.slots; slot++) {
                batch.copies[slot] = undefined;
                batch.normals[slot] = undefined;
            }
            batch.material = undefined;
            batch.shaded = undefined;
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
        this.#parameters.reset();
        this.#lightBlocks.reset();
        this.#lightsOffset = -1;
        this.#unlitOffset = -1;
        this.#currentNormals = undefined;
        this.#lastNormals = undefined;
        this.#viewOffset = -1;
        this.#shaded = false;
        // Shaders can change between runs
        this.#lastMaterial = undefined;
        this.#lastPipeline = undefined;
    }

    /** The pipeline of `material`, looked up once per run of sprites that share it. */
    #pipelineOf(material: BrioMaterial): CanvasPipeline | undefined {
        if (material === this.#lastMaterial) return this.#lastPipeline;
        const shader = this.#options.shaderOf(material);
        this.#lastMaterial = material;
        this.#lastPipeline = shader && this.#shaders.pipelineOf(shader);
        return this.#lastPipeline;
    }

    /** The bind group over the parameters, made again after their buffer grew. */
    #groupOfParameters(): GPUBindGroup {
        const { buffer } = this.#parameters;
        if (this.#parametersGroup && this.#parametersBuffer === buffer)
            return this.#parametersGroup;
        const resource = { buffer, size: MAX_PARAMETER_FLOATS * 4 };
        this.#parametersBuffer = buffer;
        this.#parametersGroup = this.#device.createBindGroup({
            layout: this.#shaders.parametersLayout,
            entries: [
                { binding: 0, resource },
                { binding: 1, resource },
                { binding: 2, resource: { buffer, size: VIEW_FLOATS * 4 } },
            ],
        });
        return this.#parametersGroup;
    }

    /** Starts a batch: plain, or of the sprites of `material`. */
    #nextBatch(material?: BrioMaterial, shaded?: CanvasPipeline, grid: number = 0): SpriteBatch {
        const batch = (this.#batches[this.#batchCount++] ??= {
            copies: new Array<ImageCopy | undefined>(SPRITE_TEXTURE_SLOTS).fill(undefined),
            smooth: new Array<boolean>(SPRITE_TEXTURE_SLOTS).fill(false),
            slots: 0,
            first: 0,
            count: 0,
            plane: -1,
            material: undefined,
            shaded: undefined,
            offsets: new Uint32Array(3),
            grid: 0,
            group: undefined,
            groupViews: new Array<GPUTextureView | undefined>(SPRITE_TEXTURE_SLOTS).fill(undefined),
            groupSmooth: new Array<boolean>(SPRITE_TEXTURE_SLOTS).fill(false),
            lit: false,
            lights: new Uint32Array(1),
            normals: new Array<ImageCopy | undefined>(SPRITE_TEXTURE_SLOTS).fill(undefined),
            litGroup: undefined,
            litViews: new Array<GPUTextureView | undefined>(SPRITE_TEXTURE_SLOTS * 2).fill(
                undefined,
            ),
            litSmooth: new Array<boolean>(SPRITE_TEXTURE_SLOTS).fill(false),
        });
        this.#serial++;
        batch.slots = 0;
        batch.first = this.#count;
        batch.count = 0;
        batch.plane = -1;
        batch.material = material;
        batch.shaded = shaded;
        batch.grid = grid;
        batch.lit = this.#hasLights;
        // Plain sprites without lights read no block
        if (batch.lit || shaded) batch.lights[0] = this.#blockOffset();
        if (material && shaded) {
            this.#shaded = true;
            const { parameters } = material;
            const { colorOf, globals } = this.#options;
            batch.offsets[0] = pushShaderParameters(
                this.#parameters,
                shaded.fragmentParameters,
                parameters,
                globals.values,
                colorOf,
            );
            batch.offsets[1] = pushShaderParameters(
                this.#parameters,
                shaded.vertexParameters,
                parameters,
                globals.values,
                colorOf,
            );
            batch.offsets[2] = this.#offsetOfView();
        }
        return batch;
    }

    #lit(): { layout: GPUBindGroupLayout; pipeline: GPURenderPipeline } {
        if (this.#litPipeline) return this.#litPipeline;
        const device = this.#device;
        const visibility = GPUShaderStage.FRAGMENT;
        const layout = device.createBindGroupLayout({
            entries: Array.from({ length: SPRITE_TEXTURE_SLOTS }, (_, i) => [
                { binding: i * 2, visibility, texture: {} },
                { binding: i * 2 + 1, visibility, sampler: {} },
                { binding: SPRITE_TEXTURE_SLOTS * 2 + i, visibility, texture: {} },
            ]).flat(),
        });
        const module = device.createShaderModule({ code: buildLitSpriteWgsl() });
        const { format, samples } = this.#options;
        const pipeline = device.createRenderPipeline({
            layout: device.createPipelineLayout({
                bindGroupLayouts: [this.#canvasLayout, layout, this.#lightsLayout],
            }),
            vertex: { module, buffers: [SPRITE_LAYOUT] },
            fragment: { module, targets: [{ format, blend: PREMULTIPLIED_BLEND }] },
            primitive: { topology: "triangle-strip" },
            multisample: { count: samples },
        });
        this.#litPipeline = { layout, pipeline };
        return this.#litPipeline;
    }

    /** The bind group over the lights, made again after their buffer grew. */
    #groupOfLights(): GPUBindGroup {
        const { buffer } = this.#lightBlocks;
        if (this.#lightsGroup && this.#lightsBuffer === buffer) return this.#lightsGroup;
        this.#lightsBuffer = buffer;
        this.#lightsGroup = this.#device.createBindGroup({
            layout: this.#lightsLayout,
            entries: [{ binding: 0, resource: { buffer, size: SPRITE_LIGHT_FLOATS * 4 } }],
        });
        return this.#lightsGroup;
    }

    /** The bind group of a batch with lights; empty slots hold a white pixel, which no sprite reads. */
    #litGroupOf(batch: SpriteBatch): GPUBindGroup {
        const views = batch.litViews;
        const white = this.#resources.white.view;
        let same = batch.litGroup !== undefined;
        for (let i = 0; i < SPRITE_TEXTURE_SLOTS; i++) {
            const used = i < batch.slots;
            const view = (used ? batch.copies[i]?.view : undefined) ?? white;
            const relief = (used ? batch.normals[i]?.view : undefined) ?? white;
            const smooth = used && batch.smooth[i];
            if (
                views[i] === view &&
                views[SPRITE_TEXTURE_SLOTS + i] === relief &&
                batch.litSmooth[i] === smooth
            ) {
                continue;
            }
            views[i] = view;
            views[SPRITE_TEXTURE_SLOTS + i] = relief;
            batch.litSmooth[i] = smooth;
            same = false;
        }
        if (!batch.litGroup || !same) batch.litGroup = this.#createLitGroup(batch);
        return batch.litGroup;
    }

    #createLitGroup(batch: SpriteBatch): GPUBindGroup {
        const white = this.#resources.white.view;
        return this.#device.createBindGroup({
            layout: this.#lit().layout,
            entries: batch.litSmooth.flatMap((smooth, i) => [
                { binding: i * 2, resource: batch.litViews[i] ?? white },
                { binding: i * 2 + 1, resource: this.#samplerOf(smooth) },
                {
                    binding: SPRITE_TEXTURE_SLOTS * 2 + i,
                    resource: batch.litViews[SPRITE_TEXTURE_SLOTS + i] ?? white,
                },
            ]),
        });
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
        this.#resources.memory.set("textures", texture, textureBytes(width, height, mipmaps));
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
            if (!reuse) {
                this.#retired.push(entry.copy.texture);
                this.#resources.memory.remove("textures", entry.copy.texture);
            }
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
        this.#finalizer?.register(image, created, created);
        // A new src decodes into the same element: upload it again then
        (image as HTMLImageElement).addEventListener?.("load", () => {
            created.stale = true;
        });
        return created;
    }

    /** Destroys the texture of `image`; it is uploaded again if drawn later. */
    public release(image: SpriteImage): void {
        const entry = this.#textures.get(image);
        if (!entry) return;
        this.#textures.delete(image);
        this.#finalizer?.unregister(entry);
        if (this.#lastImage === image) {
            this.#lastImage = undefined;
            this.#current = undefined;
        }
        if (this.#lastNormals === image) {
            this.#lastNormals = undefined;
            this.#currentNormals = undefined;
        }
        this.#destroy(entry);
    }

    #destroy(entry: SpriteTexture): void {
        entry.copy.texture.destroy();
        this.#resources.memory.remove("textures", entry.copy.texture);
    }
}
