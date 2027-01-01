import type { BrioEnvironment } from "../assets/BrioEnvironment";
import type { BrioMaterial, ShaderParameterValue } from "../assets/BrioMaterial";
import type { BrioMesh } from "../assets/BrioMesh";
import type { BrioShader, BrioShaderDomain } from "../assets/BrioShader";
import type { BrioTexture } from "../assets/BrioTexture";
import { BrioConsole } from "../debugging/BrioConsole";
import { BrioLight } from "../objects/BrioLight";
import {
    renderTargetAttachment,
    type BrioRenderTarget,
    type RenderTargetColorFormat,
} from "./BrioRenderTarget";
import type {
    RenderBackend,
    RenderBackendStats,
    RenderBackendType,
    RenderCapabilities,
    RenderPassDescriptor,
    RasterPlaneDraw,
    SpriteDraw,
    UpscaleFilter,
    RenderMemory,
    SpriteImage,
    SpriteView,
} from "./contracts/RenderBackend";
import { INFLUENCE_BLOCK_FLOATS } from "./gpu/Influences";
import type { ShaderGlobalValues } from "./gpu/ShaderGlobalValues";
import { writeLightSet } from "./lightSelection";
import { CanvasComposite } from "./gpu/CanvasComposite";
import { ColorCache } from "./gpu/ColorCache";
import { DrawQueue, type DrawItem } from "./gpu/DrawQueue";
import {
    LIGHTS_FLOATS,
    packBaseColor,
    packEmissive,
    packLights,
    packPassParameters,
    PASS_ENCODE,
    PASS_RESOLUTION,
    PASS_FLOATS,
    PASS_TONE_MAPPING,
    PASS_VIEW_PROJ,
} from "./gpu/FrameBlocks";
import { MIN_AUTO_INSTANCES, packInstances, SKINNED_INSTANCE_FLOATS } from "./gpu/InstancePacking";
import {
    FEATURE_DETAIL_MAPS,
    FEATURE_MAP,
    FEATURE_PREMULTIPLIED_MAP,
    FEATURE_CAST,
    FEATURE_SHADOW,
    FEATURE_ENVIRONMENT,
    FEATURE_SHADOW_ATLAS,
    FEATURE_SKINNED,
    secondSurfaceParameter,
    surfaceFlags,
} from "./gpu/MaterialFeatures";
import {
    INSTANCE_FLOATS,
    type RenderSubmission,
    type SubmittedInstances,
} from "./gpu/RenderSubmission";
import { loadedShaderOf } from "./gpu/ShaderDomain";
import { EffectChain } from "./gpu/EffectChain";
import { packSkyDirections, SKY_FLOATS } from "./gpu/EnvironmentShaders";
import { isReduced, scaledSize } from "./gpu/SceneSize";
import { SHADOW_BLOCK_FLOATS, ShadowAtlas } from "./gpu/ShadowAtlas";
import { BONE_ROW_FLOATS, BONE_TEXELS, BONES_PER_ROW } from "./gpu/SkinPalette";
import { SpriteRunRect } from "./gpu/SpritePacking";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    MAX_LIGHTS_PER_DRAW,
    MAX_SHADOW_VIEWS,
    type LightingEnvironment,
} from "./lighting";
import { CompilerWatch } from "./webgpu/CompilerWatch";
import { BrioFXAA } from "./effects/BrioFXAA";
import { SCENE_FORMAT, WebGPUEffects } from "./webgpu/WebGPUEffects";
import { WebGPUScaledTarget } from "./webgpu/WebGPUScaledTarget";
import { GpuArena } from "./webgpu/GpuArena";
import { MAX_TEXTURE_PARAMETERS, textureValue } from "./gpu/TextureParameters";
import { pushShaderParameters } from "./webgpu/ShaderParameters";
import {
    SHADOW_FORMAT,
    STATE_CULL,
    STATE_MIRRORED,
    STATE_TRANSPARENT,
    STATE_WIREFRAME,
    DETAIL_BINDING,
    DETAIL_MAPS,
    WebGPUPipelines,
    type PassTarget,
    type ShaderVariant,
    COLOR_SLOT,
    SKIN_SLOT,
    TANGENT_SLOT,
} from "./webgpu/WebGPUPipelines";
import {
    COLOR_FORMATS,
    DEPTH_FORMAT,
    WebGPUResources,
    type GpuDetailImages,
    type GpuGeometry,
    type GpuImage,
    type GpuTarget,
} from "./webgpu/WebGPUResources";
import { FEATURE_TINT, MAX_PARAMETER_FLOATS } from "./webgpu/WebGPUShaders";
import { WebGPUSpriteBatcher } from "./webgpu/WebGPUSpriteBatcher";
import { WebGPUTimer } from "./webgpu/WebGPUTimer";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Offset of the shadow matrix in the pass block (after the floats shared with WebGL2). */
const PASS_SHADOW_MATRIX = PASS_FLOATS;
/** Offset of the shadow parameters: bias, normal bias, texel, light index, strength. */
const PASS_SHADOW_PARAMETERS = PASS_SHADOW_MATRIX + 16;
/** Floats of the whole pass block. */
const PASS_BLOCK_FLOATS = PASS_SHADOW_PARAMETERS + 8;
/** Floats of the material block: color, emissive + alpha cutoff, roughness, metalness. */
const MATERIAL_FLOATS = 16 + MAX_LIGHTS_PER_DRAW;
/** Bytes of a view-projection matrix. */
const MATRIX_BYTES = 64;
/** Bytes of the color of the fill pipeline. */
const COLOR_BYTES = 16;

/** Capabilities before `init()`; the device then sets the attachment limit and the GPU timer. */
const WEBGPU_CAPABILITIES: RenderCapabilities = Object.freeze({
    gpu: true,
    textures: true,
    depthBuffer: true,
    shadows: true,
    shadowMapReuse: true,
    customShaders: true,
    gpuTimer: false,
    maxColorAttachments: 4,
    renderScale: true,
    effects: true,
    floatRenderTargets: true,
    sprites2D: true,
});

/** Uncaptured GPU errors reported per device: an error that repeats every frame must not flood the console. */
const MAX_REPORTED_ERRORS = 8;
/** `memory` before the device exists and after it is gone. */
const NO_MEMORY: RenderMemory = Object.freeze({ geometries: 0, textures: 0, bytes: 0 });
/** Presented frames after which a device counts as healthy again. */
const HEALTHY_FRAMES = 120;
/** Losses in a row, without `HEALTHY_FRAMES` between them, after which the backend gives up. */
const MAX_LOSSES = 3;
/**
 * Wait after a failed self-test, in milliseconds. The failure can take the browser's GPU process down with it, and a
 * WebGL2 context asked for before that process is back is refused, which would end the cascade in Canvas2D.
 */
const SETTLE_MS = 100;

/** Settings of a `WebGPUBackend` made by a test or a tool. @internal */
export interface WebGPUBackendOptions {
    /** Samples per pixel of the canvas: `4` (the default) or `1`, without antialiasing. */
    sampleCount?: 1 | 4;
    /** Whether every 3D pass on the canvas goes through `BrioFXAA`. */
    fxaa?: boolean;
    /** Feature level of the first adapter request (defaults to `"core"`). */
    featureLevel?: "core" | "compatibility";
}

/** One recorded draw. Pooled: a steady scene allocates none. */
interface DrawCommand {
    pipeline: GPURenderPipeline | undefined;
    geometry: GpuGeometry | undefined;
    wireframe: boolean;
    image: GpuImage | undefined;
    /** Images of a material with detail maps, used instead of `image`. */
    details: GpuDetailImages | undefined;
    /** Byte offsets of the material block and of the hook parameters, fragment then vertex. */
    readonly offsets: Uint32Array;
    /** Instance data, or `undefined` for the instances recorded by the pass. */
    instances: GPUBuffer | undefined;
    colors: GPUBuffer | undefined;
    first: number;
    count: number;
    /** Whether the vertices follow the joint matrices of the bone texture. */
    skinned: boolean;
}

/** The draws of one render pass, in order. */
class CommandList {
    readonly commands: DrawCommand[] = [];
    count: number = 0;

    next(): DrawCommand {
        return (this.commands[this.count++] ??= {
            pipeline: undefined,
            geometry: undefined,
            wireframe: false,
            image: undefined,
            details: undefined,
            offsets: new Uint32Array(3),
            instances: undefined,
            colors: undefined,
            first: 0,
            count: 0,
            skinned: false,
        });
    }

    /** Empties the list, without keeping the GPU objects of its draws alive. */
    reset(): void {
        for (let i = 0; i < this.count; i++) {
            const command = this.commands[i];
            command.pipeline = undefined;
            command.geometry = undefined;
            command.image = undefined;
            command.details = undefined;
            command.instances = undefined;
            command.colors = undefined;
        }
        this.count = 0;
    }
}

/** Changes one image of `details`, whose bind group is then made again. */
function setImage(details: GpuDetailImages, index: number, image: GpuImage): void {
    if (details.images[index] === image) return;
    details.images[index] = image;
    details.group = undefined;
}

/** Everything that belongs to one device and is made again after it is lost. */
interface DeviceState {
    readonly device: GPUDevice;
    /** Reports a GPU error, once per message and a few per device. */
    readonly report: (error: GPUError) => void;
    readonly resources: WebGPUResources;
    readonly pipelines: WebGPUPipelines;
    readonly details: WeakMap<BrioMaterial, GpuDetailImages>;
    readonly sprites: WebGPUSpriteBatcher;
    readonly compiler: CompilerWatch;
    readonly timer: WebGPUTimer | undefined;
    readonly uniforms: GpuArena;
    readonly instances: GpuArena;
    readonly compareSampler: GPUSampler;
    /** Influences of `game.interaction`. */
    readonly influences: GPUBuffer;
    /** Texture bound while no light casts shadows. */
    readonly noShadow: GPUTextureView;
    shadow: GPUTexture | undefined;
    shadowView: GPUTextureView | undefined;
    /** Whether `shadow` holds the maps of the current lights and casters. */
    shadowValid: boolean;
    /** Joint matrices of the skinned draws of the pass (`DrawQueue.skins`). */
    bones: GPUTexture | undefined;
    bonesGroup: GPUBindGroup | undefined;
    /** Multisampled color and depth of the canvas. */
    color: GPUTexture | undefined;
    colorView: GPUTextureView | undefined;
    depth: GPUTexture | undefined;
    depthView: GPUTextureView | undefined;
    width: number;
    height: number;
    /** Bind groups over the uniform buffer, valid while it is `groupBuffer`. */
    groupBuffer: GPUBuffer | undefined;
    frameGroup: GPUBindGroup | undefined;
    frameShadow: GPUTextureView | undefined;
    /** The frame group of casters with a shape of their own. */
    castGroup: GPUBindGroup | undefined;
    frameLight: GpuImage | undefined;
    matrixGroup: GPUBindGroup | undefined;
    colorGroup: GPUBindGroup | undefined;
    /** Smaller image of the passes with a `renderScale` below 1. */
    scaled: WebGPUScaledTarget | undefined;
    /** Effects of the 3D passes (`RenderPassDescriptor.effects`). */
    readonly effects: WebGPUEffects;
    /** Samples per pixel of the scene that the effects start from. */
    readonly sceneSamples: number;
}

/**
 * WebGPU 3D rendering backend (`WebGPUBackend`), the first of the cascade (ADR 0001): `BrioGame` uses it wherever the
 * browser supports WebGPU and the device really starts, and moves on to `WebGL2Backend` elsewhere. It draws the same
 * scenes with the same formulas as `WebGL2Backend` (lighting, shadows, fog, tone mapping, instancing, render targets,
 * 2D sprites), and shares its draw order and packing (`src/rendering/gpu/`).
 *
 * Passes are recorded first: the matrices and uniforms of every draw go into two buffers that are uploaded once per
 * pass, and the draws carry offsets into them. Like `WebGL2Backend`, it renders into an internal canvas that
 * `present()` copies onto the 2D canvas of the game.
 *
 * Custom shaders need a WGSL variant (`BrioShaderOptions.wgsl`). A lost device is requested again and its resources
 * uploaded again from the engine objects; when that is not possible, `onDeviceLost` lets the game move on.
 */
export class WebGPUBackend implements RenderBackend {
    /** Always `"webgpu"`. */
    public readonly backendType: RenderBackendType = "webgpu";
    /** Called when the device was lost and no other one could be created (`RenderBackend.onDeviceLost`). */
    public onDeviceLost?: () => void;
    /** Called for a GLSL-only custom shader (`RenderBackend.onUnsupportedShader`). */
    public onUnsupportedShader?: ((shader: BrioShader) => void) | undefined;

    readonly #sampleCount: number;
    readonly #featureLevel: "core" | "compatibility";
    /** Feature level of the last adapter that was asked for. */
    #adapterLevel: string = "core";
    #capabilities: RenderCapabilities = WEBGPU_CAPABILITIES;
    #surface: HTMLCanvasElement | OffscreenCanvas | undefined;
    #ctx2d: Context2D | null = null;
    #canvas: HTMLCanvasElement | OffscreenCanvas | undefined;
    #context: GPUCanvasContext | undefined;
    #format: GPUTextureFormat = "rgba8unorm";
    /** `undefined` before `init()`, while a lost device is replaced, and after `dispose()`. */
    #state: DeviceState | undefined;
    #disposed: boolean = false;
    #losses: number = 0;
    #healthyFrames: number = 0;
    readonly #targets = new Map<string, PassTarget>();

    /** Influences of `game.interaction`, for the buffer of the device. */
    readonly #influences = new Float32Array(INFLUENCE_BLOCK_FLOATS);
    /** Parameters of custom shaders that their materials do not set. */
    readonly #globals: ShaderGlobalValues = { values: {} };
    readonly #colors = new ColorCache();
    readonly #linearColor = (color: string): Float32Array => this.#colors.linear(color);
    readonly #lightData = new Float32Array(LIGHTS_FLOATS);
    #lightsVersion: number = -1;
    readonly #passData = new Float32Array(PASS_BLOCK_FLOATS);
    readonly #shadow = new ShadowAtlas();
    readonly #queue = new DrawQueue({
        mapFeatures: (material) => this.#mapFeatures(material),
        shaderOf: (material) => this.#shaderOf(material, "surface"),
        vertexHook: (shader) => shader.wgsl?.vertex,
        onSkinsFull: (joints) =>
            BrioConsole.report(
                "warn",
                `BrioJS WebGPUBackend: more than ${joints} joints in one pass; the remaining characters are drawn in their modeled pose.`,
            ),
    });
    /** GLSL-only shaders already reported. */
    readonly #reportedShaders = new WeakSet<BrioShader>();

    // Current pass
    #open: boolean = false;
    #target: BrioRenderTarget | undefined;
    /** Whether the pass draws into the smaller image of `renderScale`, of `#reducedWidth x #reducedHeight` pixels. */
    #reduced: boolean = false;
    #reducedWidth: number = 0;
    #reducedHeight: number = 0;
    #upscale: UpscaleFilter = "linear";
    readonly #chain: EffectChain;
    /** Whether the pass draws into the image that its effects start from, `#reducedWidth x #reducedHeight` as well. */
    #effected: boolean = false;
    /** Where the effects draw, rewritten by every pass that has some. */
    readonly #effectOutput = {
        width: 0,
        height: 0,
        over: false,
        upscale: "linear" as UpscaleFilter,
        toneMapping: 0,
        time: 0,
    };
    #targetWidth: number = 0;
    #targetHeight: number = 0;
    /** Pixel rectangle of the pass, clipped to its target. */
    #x: number = 0;
    #y: number = 0;
    #width: number = 0;
    #height: number = 0;
    readonly #clearValue = new Float32Array(4);
    #opaqueClear: boolean = false;
    /** Whether the current pass draws over the picture (`RenderPassDescriptor.keepColor`). */
    #keepColor = false;
    #reuseShadowMap: boolean = false;
    /** Environment that lights the pass, and the one drawn behind it. */
    #environment: BrioEnvironment | undefined;
    #skyOfPass: BrioEnvironment | undefined;
    readonly #skyDirections = new Float32Array(SKY_FLOATS);
    readonly #skyOffsets = new Uint32Array(3);
    /** First command after the opaque draws, where the sky goes. */
    #skyPlace: number = 0;

    readonly #draws = new CommandList();
    readonly #shadowDraws = new CommandList();
    /** First command of each shadow map in `#shadowDraws`, and the offset of its matrix in the uniform arena. */
    readonly #shadowStarts = new Int32Array(MAX_SHADOW_VIEWS + 1);
    readonly #shadowMatrices = new Uint32Array(MAX_SHADOW_VIEWS);
    /** The same for casters with shaders of their own: offsets of the frame group, of which they use the first. */
    readonly #castOffsets = new Uint32Array(MAX_SHADOW_VIEWS * 3);
    readonly #castBlock = new Float32Array(PASS_BLOCK_FLOATS);
    /** Material block, parameters and variant of the previous draw, which the next one reuses when it matches. */
    #lastMaterial: BrioMaterial | undefined;
    #lastFeatures: number = -1;
    #lastOpacity: number = 0;
    #lastLightsLow: number = -1;
    #lastLightsHigh: number = 0;
    #lastVariant: ShaderVariant | undefined;
    #lastImage: GpuImage | undefined;
    #lastDetails: GpuDetailImages | undefined;
    readonly #lastOffsets = new Uint32Array(3);
    readonly #materialData = new Float32Array(MATERIAL_FLOATS);
    readonly #passOffsets = new Uint32Array(3);

    /** Passes ended since the last `present()`. */
    readonly #passes = new CanvasComposite();
    /** Whether the canvas holds pixels of an earlier frame or sprite run, which the next pass clears whole. */
    #canvasStale: boolean = true;
    readonly #spriteRect = new SpriteRunRect();
    #spriteRunOpen: boolean = false;
    #finishContext: OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null = null;
    readonly #stats = { drawCalls: 0, triangles: 0, programs: 0, instances: 0, instancedDraws: 0 };

    /**
     * Creates the backend; `init()` acquires the device.
     *
     * @param options Settings for tests and tools
     */
    constructor(options: WebGPUBackendOptions = {}) {
        this.#sampleCount = options.sampleCount ?? 4;
        this.#chain = new EffectChain(options.fxaa ? new BrioFXAA() : undefined);
        this.#featureLevel = options.featureLevel ?? "core";
        this.#passData[3] = 1;
        this.#passData[PASS_ENCODE] = 1;
        this.setLights(
            buildLightingEnvironment(BrioLight.createDefaultRig(), createLightingEnvironment()),
        );
    }

    /** Features of the backend; the attachment limit and the GPU timer come from the device, after `init()`. */
    public get capabilities(): RenderCapabilities {
        return this.#capabilities;
    }

    /** Counters of the last ended pass. */
    public get stats(): Readonly<RenderBackendStats> {
        return this.#stats;
    }

    /** Whether runs of draws sharing mesh, material and program merge into instanced draws (same image either way). */
    public get autoInstancing(): boolean {
        return this.#queue.autoInstancing;
    }
    public set autoInstancing(enabled: boolean) {
        this.#queue.autoInstancing = enabled;
    }

    /** GPU milliseconds of the latest measured frame, `undefined` without the `"timestamp-query"` feature. */
    public get gpuTime(): number | undefined {
        return this.#state?.timer?.time;
    }

    /**
     * Acquires a WebGPU device and checks that what it draws reaches a 2D canvas.
     *
     * @param surface Target canvas (its 2D context receives the rendered viewports)
     * @returns `false` when WebGPU is missing, no adapter or device is available, or the check fails: the cascade
     * then tries the next backend
     */
    public async init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        this.#surface = surface;
        this.#ctx2d = surface.getContext("2d") as Context2D | null;
        if (!this.#ctx2d || typeof navigator === "undefined" || !("gpu" in navigator)) return false;
        this.#colors.context = this.#ctx2d;
        const adapter =
            (await this.#requestAdapter(this.#featureLevel)) ??
            // Devices of the OpenGL ES 3.1 class only offer the compatibility level; the shaders stay inside it
            (await this.#requestAdapter("compatibility"));
        if (!adapter || this.#disposed) return false;

        const canvas = createCanvas(surface.width, surface.height);
        const context = canvas?.getContext("webgpu") as GPUCanvasContext | null | undefined;
        if (!canvas || !context) return false;
        this.#canvas = canvas;
        this.#context = context;
        this.#format = navigator.gpu.getPreferredCanvasFormat();
        if (!(await this.#start(adapter)) || this.#disposed) return false;
        if (this.#reachesCanvas()) return true;
        await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
        return false;
    }

    async #requestAdapter(featureLevel: string): Promise<GPUAdapter | null> {
        this.#adapterLevel = featureLevel;
        return navigator.gpu.requestAdapter({ powerPreference: "high-performance", featureLevel });
    }

    /** Creates a device of `adapter` and everything that lives on it. */
    async #start(adapter: GPUAdapter): Promise<boolean> {
        const context = this.#context;
        if (!context) return false;
        const { maxTextureDimension2D, maxBufferSize, maxColorAttachments } = adapter.limits;
        const timer = adapter.features.has("timestamp-query");
        const device = await adapter.requestDevice({
            requiredFeatures: timer ? ["timestamp-query"] : [],
            // The default limits are below what WebGL2 offers on the same device
            requiredLimits: { maxTextureDimension2D, maxBufferSize, maxColorAttachments },
        });
        if (this.#disposed) {
            device.destroy();
            return false;
        }
        const reported = new Set<string>();
        const report = (error: GPUError): void => {
            if (this.#state !== state || reported.size >= MAX_REPORTED_ERRORS) return;
            if (reported.has(error.message)) return;
            reported.add(error.message);
            BrioConsole.report("error", "BrioJS WebGPUBackend: GPU error.", error.message);
        };
        device.addEventListener("uncapturederror", (event) => report(event.error));
        const format = this.#format;
        context.configure({ device, format, alphaMode: "premultiplied" });
        const resources = new WebGPUResources(device);
        const noShadow = device.createTexture({
            size: [1, 1],
            format: SHADOW_FORMAT,
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        const influences = device.createBuffer({
            size: this.#influences.byteLength,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
        device.queue.writeBuffer(influences, 0, this.#influences);
        const compiler = new CompilerWatch();
        // A compatibility device has no multisampled float images
        const compatible = this.#adapterLevel === "compatibility" && !isCoreDevice(device);
        const sceneSamples = compatible ? 1 : this.#sampleCount;
        const state: DeviceState = {
            device,
            report,
            resources,
            compiler,
            pipelines: new WebGPUPipelines(device, compiler),
            details: new WeakMap(),
            sprites: new WebGPUSpriteBatcher(device, resources, {
                format,
                samples: this.#sampleCount,
                compiler,
                shaderOf: (material) => this.#shaderOf(material, "canvas"),
                colorOf: (color) => this.#colors.srgb(color),
                globals: this.#globals,
                influences,
            }),
            sceneSamples,
            effects: new WebGPUEffects(device, resources, {
                format,
                depthFormat: DEPTH_FORMAT,
                samples: this.#sampleCount,
                sceneSamples,
                compiler,
                usable: (shader) => this.#hasWgsl(shader),
                globals: this.#globals,
                linear: this.#linearColor,
                srgb: (color) => this.#colors.srgb(color),
            }),
            timer: timer ? new WebGPUTimer(device) : undefined,
            uniforms: new GpuArena(device, GPUBufferUsage.UNIFORM, 1 << 14),
            instances: new GpuArena(device, GPUBufferUsage.VERTEX, 1 << 12),
            compareSampler: device.createSampler({
                compare: "less-equal",
                magFilter: "linear",
                minFilter: "linear",
            }),
            influences,
            noShadow: noShadow.createView(),
            shadow: undefined,
            shadowView: undefined,
            shadowValid: false,
            bones: undefined,
            bonesGroup: undefined,
            color: undefined,
            colorView: undefined,
            depth: undefined,
            scaled: undefined,
            depthView: undefined,
            width: 0,
            height: 0,
            groupBuffer: undefined,
            frameGroup: undefined,
            frameShadow: undefined,
            castGroup: undefined,
            frameLight: undefined,
            matrixGroup: undefined,
            colorGroup: undefined,
        };
        this.#capabilities = Object.freeze({
            ...WEBGPU_CAPABILITIES,
            gpuTimer: timer,
            maxColorAttachments,
        });
        void device.lost.then((info) => this.#onLost(state, info));
        this.#canvasStale = true;
        this.#state = state;
        return true;
    }

    /**
     * Draws one frame and reads a pixel of it back through a 2D canvas. An adapter alone does not prove that this
     * works: some systems create a device but cannot copy a WebGPU canvas onto a 2D one.
     */
    #reachesCanvas(): boolean {
        const device = this.#state?.device;
        const context = this.#context;
        if (!device || !context) return false;
        const encoder = device.createCommandEncoder();
        encoder
            .beginRenderPass({
                colorAttachments: [
                    {
                        view: context.getCurrentTexture().createView(),
                        clearValue: [1, 0, 0, 1],
                        loadOp: "clear",
                        storeOp: "store",
                    },
                ],
            })
            .end();
        device.queue.submit([encoder.finish()]);
        return this.#readPixel() === 255;
    }

    /** Red channel of the top-left pixel of the canvas. The readback waits for the GPU. */
    #readPixel(): number {
        const canvas = this.#canvas;
        const context = (this.#finishContext ??=
            (createCanvas(1, 1)?.getContext("2d", {
                willReadFrequently: true,
            }) as Context2D | null) ?? null);
        if (!canvas || !context) return 0;
        context.drawImage(canvas, 0, 0, 1, 1, 0, 0, 1, 1);
        return context.getImageData(0, 0, 1, 1).data[0];
    }

    /** Replaces a lost device; gives up after `MAX_LOSSES` in a row or without a new one. */
    async #onLost(state: DeviceState, info: GPUDeviceLostInfo): Promise<void> {
        if (this.#state !== state || this.#disposed) return;
        this.#state = undefined;
        this.#open = false;
        this.#spriteRunOpen = false;
        this.#losses++;
        if (this.#losses <= MAX_LOSSES) {
            try {
                // An adapter gives one device only: a new device needs a new adapter
                const adapter =
                    (await this.#requestAdapter(this.#featureLevel)) ??
                    (await this.#requestAdapter("compatibility"));
                if (adapter && !this.#disposed && (await this.#start(adapter))) return;
            } catch {
                // The device was refused: reported below
            }
        }
        if (this.#disposed) return;
        BrioConsole.report(
            "error",
            "BrioJS WebGPUBackend: the GPU device was lost and could not be created again.",
            info.message,
        );
        this.onDeviceLost?.();
    }

    /**
     * Sets the lights of the following passes.
     *
     * @param environment Lights reduced to linear-light shader values
     */
    public setLights(environment: LightingEnvironment): void {
        if (environment.version === this.#lightsVersion) return;
        this.#lightsVersion = environment.version;
        packLights(this.#lightData, environment);
        this.#shadow.configure(environment);
        if (this.#state) this.#state.shadowValid = false;
    }

    /**
     * Begins a pass: draws of `submit()` are recorded and drawn by `endPass()`, inside its viewport.
     *
     * @param pass Viewport, clear color, camera matrix and parameters of the pass
     */
    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        this.#queue.reset();
        this.#open = false;
        const surface = this.#surface;
        const state = this.#state;
        if (!state || !surface) return;
        const target = pass.target;
        if (target && !state.resources.target(target)) return;
        this.#target = target;
        const width = target ? target.width : Math.max(1, surface.width);
        const height = target ? target.height : Math.max(1, surface.height);
        this.#targetWidth = width;
        this.#targetHeight = height;
        const { viewport, parameters } = pass;
        const x = Math.round(viewport.x * width);
        const y = Math.round(viewport.y * height);
        const w = Math.round(viewport.width * width);
        const h = Math.round(viewport.height * height);
        this.#x = Math.max(0, x);
        this.#y = Math.max(0, y);
        this.#width = Math.min(width, x + w) - this.#x;
        this.#height = Math.min(height, y + h) - this.#y;
        if (this.#width <= 0 || this.#height <= 0) return;
        this.#open = true;
        this.#chain.collect(pass.effects, !target);
        const effected = this.#chain.active;
        this.#effected = effected;
        // Render targets and effects take linear light; the canvas takes sRGB values
        const linear = target !== undefined || effected;
        this.#opaqueClear = this.#colors.clearValue(this.#clearValue, pass.clearColor, linear);
        this.#keepColor = pass.keepColor === true && !target;
        const scale = pass.renderScale;
        this.#reduced = !target && isReduced(scale);
        this.#upscale = pass.upscale ?? "linear";
        if (effected || isReduced(scale)) {
            this.#reducedWidth = scaledSize(this.#width, scale ?? 1, width);
            this.#reducedHeight = scaledSize(this.#height, scale ?? 1, height);
        }

        const data = this.#passData;
        packPassParameters(data, parameters, this.#colors);
        data[PASS_ENCODE] = linear ? 0 : 1;
        const scaled = effected || isReduced(scale);
        data[PASS_RESOLUTION] = scaled ? this.#reducedWidth : w;
        data[PASS_RESOLUTION + 1] = scaled ? this.#reducedHeight : h;
        if (effected) {
            const out = this.#effectOutput;
            out.width = this.#width;
            out.height = this.#height;
            out.over = this.#keepColor;
            out.upscale = this.#upscale;
            out.toneMapping = data[PASS_TONE_MAPPING];
            out.time = parameters.time;
            // The materials write the light as it is, and the chain maps it
            data[PASS_TONE_MAPPING] = 0;
        }
        data.set(pass.viewProjection, PASS_VIEW_PROJ);
        this.#toClipSpace(data, x, y, w, h);
        const center = this.#shadow.center;
        center.x = parameters.targetX;
        center.y = parameters.targetY;
        center.z = parameters.targetZ;
        this.#reuseShadowMap = parameters.reuseShadowMap === true;
        this.#environment = parameters.environment?.data && parameters.environment;
        this.#skyOfPass = parameters.sky?.data && parameters.sky;
        this.#queue.litFeatures = this.#environment ? FEATURE_ENVIRONMENT : 0;
    }

    /**
     * Turns the OpenGL-style view-projection in the pass block into WebGPU's: depth `[-1, 1]` becomes `[0, 1]`, so
     * cameras and culling keep one convention. A viewport that ends outside its target (rounded split screens) is
     * clipped here too, because WebGPU rejects one: the clip space is scaled so the picture stays where it was.
     */
    #toClipSpace(data: Float32Array, x: number, y: number, w: number, h: number): void {
        const clipped = this.#width !== w || this.#height !== h;
        const scaleX = w / this.#width;
        const offsetX = (2 * (x - this.#x) + w) / this.#width - 1;
        const scaleY = h / this.#height;
        const offsetY = 1 - (2 * (y - this.#y) + h) / this.#height;
        for (let i = PASS_VIEW_PROJ; i < PASS_VIEW_PROJ + 16; i += 4) {
            const row = data[i + 3];
            data[i + 2] = 0.5 * (data[i + 2] + row);
            if (clipped) {
                data[i] = data[i] * scaleX + row * offsetX;
                data[i + 1] = data[i + 1] * scaleY + row * offsetY;
            }
        }
    }

    /**
     * Queues the draws of `submission` for the current pass.
     *
     * @param submission Draws recorded for this pass; read now, so it can be reset right after
     */
    public submit(submission: Readonly<RenderSubmission>): void {
        if (!this.#open) return;
        const { viewCount, multiple } = this.#shadow;
        const shadows =
            viewCount === 0 ? 0 : FEATURE_SHADOW | (multiple ? FEATURE_SHADOW_ATLAS : 0);
        this.#queue.submit(submission, this.#passData, PASS_VIEW_PROJ, shadows);
    }

    /**
     * Draws the queued items (shadow map, opaque, then transparent) and updates `stats`. The next `present()` copies
     * the viewport onto the 2D canvas.
     */
    public endPass(): void {
        const stats = this.#stats;
        stats.drawCalls = 0;
        stats.triangles = 0;
        stats.instances = 0;
        stats.instancedDraws = 0;
        const state = this.#state;
        if (!this.#open || !state) {
            this.#queue.reset();
            return;
        }
        this.#open = false;
        const target = this.#target ? state.resources.target(this.#target) : undefined;
        const passTarget = this.#passTarget(state);
        const { uniforms, instances, device } = state;
        uniforms.reset();
        instances.reset();
        this.#lastMaterial = undefined;

        // 1. Record: matrices and uniforms go to the arenas, draws become commands with offsets
        this.#queue.list.sort();
        const shadowPass = this.#recordShadowPass(state);
        this.#recordItems(state, passTarget);
        const data = this.#passData;
        data.set(this.#shadow.matrices[0], PASS_SHADOW_MATRIX);
        this.#shadow.packParameters(data, PASS_SHADOW_PARAMETERS);
        this.#passOffsets[0] = uniforms.push(data);
        this.#passOffsets[1] = uniforms.push(this.#lightData);
        this.#passOffsets[2] = this.#shadow.multiple ? uniforms.push(this.#shadow.block) : 0;
        const clearOffset = uniforms.push(this.#clearValue);
        if (this.#skyOfPass) {
            packSkyDirections(this.#skyDirections, data, PASS_VIEW_PROJ);
            this.#skyOffsets[0] = uniforms.push(this.#skyDirections);
        }

        // 2. Upload once, 3. encode and submit
        uniforms.upload();
        instances.upload();
        if (this.#queue.skins.used) this.#uploadBones(state);
        this.#refreshGroups(state);
        if (this.#effected) {
            state.effects.plan(
                this.#chain,
                this.#reducedWidth,
                this.#reducedHeight,
                this.#effectOutput,
            );
        }
        // Commands that use a shader the compiler has not accepted yet may turn out invalid
        const unsure = state.compiler.compiling;
        if (unsure) device.pushErrorScope("validation");
        const encoder = device.createCommandEncoder();
        if (shadowPass) this.#encodeShadowPass(state, encoder);
        if (this.#effected) this.#encodeEffects(state, encoder);
        else if (this.#reduced) this.#encodeReduced(state, encoder);
        else this.#encodePass(state, encoder, passTarget, target, clearOffset);
        device.queue.submit([encoder.finish()]);
        if (unsure) state.compiler.explain(device.popErrorScope(), state.report);

        this.#draws.reset();
        this.#shadowDraws.reset();
        this.#queue.reset();
        this.#lastVariant = undefined;
        this.#lastImage = undefined;
        this.#lastDetails = undefined;
        stats.programs = state.pipelines.count;
        if (!this.#target) {
            this.#canvasStale = false;
            this.#passes.add(
                this.#x,
                this.#y,
                this.#width,
                this.#height,
                !this.#opaqueClear && !this.#keepColor,
            );
        }
        this.#target = undefined;
    }

    /** Copies the joint matrices written for this pass into the bone texture. */
    #uploadBones(state: DeviceState): void {
        const { device, pipelines } = state;
        const skins = this.#queue.skins;
        const width = BONES_PER_ROW * BONE_TEXELS;
        if (state.bones?.height !== skins.rows) {
            state.bones?.destroy();
            state.bones = device.createTexture({
                size: [width, skins.rows],
                format: "rgba32float",
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            state.bonesGroup = device.createBindGroup({
                layout: pipelines.bonesLayout,
                entries: [{ binding: 0, resource: state.bones.createView() }],
            });
            skins.invalidate();
        }
        const from = skins.dirtyFrom;
        const to = skins.dirtyTo;
        if (to <= from) return;
        const rowBytes = BONE_ROW_FLOATS * 4;
        device.queue.writeTexture(
            { texture: state.bones, origin: [0, from] },
            skins.data,
            { offset: from * rowBytes, bytesPerRow: rowBytes },
            [width, to - from],
        );
        skins.uploaded();
    }

    /** What the pipelines of the current pass draw into. */
    #passTarget(state: DeviceState): PassTarget {
        const target = this.#target;
        if (this.#effected) {
            const samples = state.sceneSamples;
            const key = samples > 1 ? "effects" : "effects/aliased";
            let entry = this.#targets.get(key);
            if (!entry) {
                const { size } = this.#targets;
                entry = { id: size, format: SCENE_FORMAT, depth: DEPTH_FORMAT, samples };
                this.#targets.set(key, entry);
            }
            return entry;
        }
        const color: RenderTargetColorFormat | "canvas" = target ? target.colors[0] : "canvas";
        const depth = !target || target.depth;
        const key = depth ? color : `${color}/no-depth`;
        let entry = this.#targets.get(key);
        if (!entry) {
            entry = {
                id: this.#targets.size,
                format: color === "canvas" ? this.#format : COLOR_FORMATS[color],
                depth: depth ? DEPTH_FORMAT : undefined,
                samples: target ? 1 : this.#sampleCount,
            };
            this.#targets.set(key, entry);
        }
        return entry;
    }

    /**
     * Records the draws of the shadow maps that are out of date, with where each one starts in `#shadowStarts` and its
     * matrix; `false` when there is nothing to draw.
     */
    #recordShadowPass(state: DeviceState): boolean {
        if (this.#shadow.viewCount === 0) return false;
        // Another view of the same camera this frame: same lights, same casters, same maps
        if (this.#reuseShadowMap && state.shadowValid) return false;
        state.shadowValid = false;
        const queue = this.#queue;
        const shadow = this.#shadow;
        if (!shadow.collect(queue)) return false;
        if (!state.shadow || state.shadow.width !== shadow.size) {
            state.shadow?.destroy();
            state.shadow = state.device.createTexture({
                size: [shadow.size, shadow.size],
                format: SHADOW_FORMAT,
                usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
            });
            state.shadowView = state.shadow.createView();
            shadow.invalidate();
        }
        shadow.fit(this.#passData, PASS_VIEW_PROJ, true);
        shadow.plan();
        state.shadowValid = true;
        const casters = shadow.selected;
        let drawing = false;
        for (let v = 0; v < shadow.viewCount; v++) {
            this.#shadowStarts[v] = this.#shadowDraws.count;
            if (!shadow.stale[v]) continue;
            drawing = true;
            this.#shadowMatrices[v] = state.uniforms.push(shadow.matrices[v]);
            const count = shadow.select(v);
            let shaped = false;
            for (let i = 0; i < count; ) {
                const item = casters[i];
                const end = queue.casterRunEnd(casters, i, count);
                const variant =
                    item.castFeatures === 0
                        ? undefined
                        : this.#prepareMaterial(state, item, item.castFeatures, item.castShader);
                if (variant) shaped = true;
                this.#recordRun(state, this.#shadowDraws, casters, i, end, variant, undefined);
                i = end;
            }
            if (!shaped) continue;
            // Their shaders read the whole block of the pass, with the matrix of the light in place of the camera's
            const block = this.#castBlock;
            block.set(this.#passData);
            block.set(shadow.matrices[v], PASS_VIEW_PROJ);
            this.#castOffsets[v * 3] = state.uniforms.push(block);
        }
        this.#shadowStarts[shadow.viewCount] = this.#shadowDraws.count;
        return drawing;
    }

    /** Records the opaque, then the transparent draws of the pass. */
    #recordItems(state: DeviceState, target: PassTarget): void {
        const { opaque, opaqueCount, transparent, transparentCount } = this.#queue.list;
        for (let i = 0; i < opaqueCount; ) {
            if (opaque[i].shadowOnly) {
                i++;
                continue;
            }
            const end = this.#queue.opaqueRunEnd(i);
            const item = opaque[i];
            const variant = this.#prepareMaterial(state, item, item.features, item.shader);
            if (variant) this.#recordRun(state, this.#draws, opaque, i, end, variant, target);
            i = end;
        }
        this.#skyPlace = this.#draws.count;
        for (let i = 0; i < transparentCount; i++) {
            const item = transparent[i];
            const variant = this.#prepareMaterial(state, item, item.features, item.shader);
            if (variant)
                this.#recordRun(
                    state,
                    this.#draws,
                    transparent,
                    i,
                    i + 1,
                    variant,
                    target,
                    STATE_TRANSPARENT,
                );
        }
    }

    /**
     * Records the draws of `items[start..end)`, which share mesh and material: one, or two when some transforms
     * mirror. Runs shorter than `MIN_AUTO_INSTANCES` keep one draw per item, like `WebGL2Backend`.
     *
     * @param variant Shader variant; `undefined` for a caster that is drawn as its mesh is
     * @param target What the pass draws into, `undefined` for a shadow map
     */
    #recordRun(
        state: DeviceState,
        list: CommandList,
        items: readonly DrawItem[],
        start: number,
        end: number,
        variant: ShaderVariant | undefined,
        target: PassTarget | undefined,
        flags: number = 0,
    ): void {
        const item = items[start];
        const { mesh, material } = item;
        const geometry = state.resources.geometry(mesh);
        const wireframe = variant !== undefined && material.wireframe;
        if (wireframe) {
            state.resources.ensureWireframe(geometry, mesh);
            flags |= STATE_WIREFRAME;
        } else if (!material.doubleSided) flags |= STATE_CULL;

        const instances = item.instances;
        if (instances) {
            const copy = state.resources.instances(instances);
            const split = instances.mirroredStart;
            const rest = instances.count - split;
            const colors = variant && variant.features & FEATURE_TINT ? copy.colors : undefined;
            for (let mirrored = 0; mirrored < 2; mirrored++) {
                const count = mirrored ? rest : split;
                if (count === 0) continue;
                const command = this.#record(
                    state,
                    list,
                    geometry,
                    variant,
                    target,
                    flags | mirrored,
                );
                command.instances = copy.data;
                command.colors = colors;
                command.first = mirrored ? split : 0;
                command.count = count;
                this.#countDraw(mesh, count, true);
            }
            return;
        }
        if (end - start < MIN_AUTO_INSTANCES) {
            for (let i = start; i < end; i++)
                this.#recordSpan(state, list, geometry, items, i, i + 1, variant, target, flags);
        } else this.#recordSpan(state, list, geometry, items, start, end, variant, target, flags);
    }

    /** Packs `items[start..end)` into the instance arena and records their draws. */
    #recordSpan(
        state: DeviceState,
        list: CommandList,
        geometry: GpuGeometry,
        items: readonly DrawItem[],
        start: number,
        end: number,
        variant: ShaderVariant | undefined,
        target: PassTarget | undefined,
        flags: number,
    ): void {
        const count = end - start;
        const arena = state.instances;
        // What replaces a failed shader may not bend the mesh, and then reads plain instances
        const skinned =
            items[start].skinBase >= 0 && (!variant || (variant.features & FEATURE_SKINNED) !== 0);
        const stride = skinned ? SKINNED_INSTANCE_FLOATS : INSTANCE_FLOATS;
        const first = arena.allocate(count * stride, stride) / stride;
        const front = packInstances(arena.data, first, count, items, start, end, stride);
        const merged = count > 1;
        if (front > 0) {
            const command = this.#record(state, list, geometry, variant, target, flags, skinned);
            command.first = first;
            command.count = front;
            this.#countDraw(items[start].mesh, front, merged);
        }
        if (front < count) {
            const command = this.#record(
                state,
                list,
                geometry,
                variant,
                target,
                flags | STATE_MIRRORED,
                skinned,
            );
            command.first = first + front;
            command.count = count - front;
            this.#countDraw(items[start].mesh, count - front, merged);
        }
    }

    #record(
        state: DeviceState,
        list: CommandList,
        geometry: GpuGeometry,
        variant: ShaderVariant | undefined,
        target: PassTarget | undefined,
        flags: number,
        skinned: boolean = false,
    ): DrawCommand {
        const command = list.next();
        command.geometry = geometry;
        command.instances = undefined;
        command.colors = undefined;
        command.skinned = skinned;
        if (variant) {
            command.pipeline = target
                ? state.pipelines.pipeline(variant, flags, target)
                : state.pipelines.castPipeline(variant, flags);
            command.wireframe = (flags & STATE_WIREFRAME) !== 0;
            command.image = this.#lastImage;
            command.details = this.#lastDetails;
            command.offsets.set(this.#lastOffsets);
        } else {
            command.pipeline = state.pipelines.shadowPipeline(flags, skinned);
            command.wireframe = false;
            command.image = undefined;
        }
        return command;
    }

    #countDraw(mesh: BrioMesh, count: number, instanced: boolean): void {
        const stats = this.#stats;
        stats.drawCalls++;
        stats.triangles += mesh.triangleCount * count;
        if (instanced) {
            stats.instances += count;
            stats.instancedDraws++;
        }
    }

    /**
     * Chooses the shader variant of `item` and writes its material block and hook parameters, unless the previous
     * draw already did (`#lastOffsets`, `#lastImage`).
     *
     * @param features Bits of the surface or of the caster
     * @param shader Its custom shader
     * @returns `undefined` when the item cannot be drawn
     */
    #prepareMaterial(
        state: DeviceState,
        item: DrawItem,
        features: number,
        shader: BrioShader | undefined,
    ): ShaderVariant | undefined {
        const { material } = item;
        if (!state.shadowValid) features &= ~(FEATURE_SHADOW | FEATURE_SHADOW_ATLAS);
        if (item.instances?.colors && !material.wireframe && (features & FEATURE_CAST) === 0)
            features |= FEATURE_TINT;
        if (
            this.#lastMaterial === material &&
            this.#lastFeatures === features &&
            this.#lastOpacity === item.opacity &&
            this.#lastLightsLow === item.lightsLow &&
            this.#lastLightsHigh === item.lightsHigh
        ) {
            return this.#lastVariant;
        }
        this.#lastMaterial = material;
        this.#lastFeatures = features;
        this.#lastOpacity = item.opacity;
        this.#lastLightsLow = item.lightsLow;
        this.#lastLightsHigh = item.lightsHigh;
        const variant = state.pipelines.variant(features, shader);
        this.#lastVariant = variant;
        if (!variant) return undefined;

        const block = this.#materialData;
        packBaseColor(block, 0, material, item.opacity, this.#colors);
        packEmissive(block, 4, material, this.#colors);
        block[7] = material.alphaCutoff;
        block[8] = material.roughness;
        block[9] = secondSurfaceParameter(material);
        // White as a normal leans to one side: without its map the relief is flat
        block[10] = this.#detailImage(state, material.normalMap, true) ? material.normalScale : 0;
        block[11] = material.occlusionStrength;
        writeLightSet(block, 12, item.lightsLow, item.lightsHigh);
        block[12 + MAX_LIGHTS_PER_DRAW] = surfaceFlags(material, item.blended);
        const offsets = this.#lastOffsets;
        offsets[0] = state.uniforms.push(block);
        offsets[1] = pushShaderParameters(
            state.uniforms,
            variant.fragmentParameters,
            material.parameters,
            this.#globals.values,
            this.#linearColor,
        );
        offsets[2] = pushShaderParameters(
            state.uniforms,
            variant.vertexParameters,
            material.parameters,
            this.#globals.values,
            this.#linearColor,
        );
        const { resources } = state;
        this.#lastImage =
            (features & FEATURE_MAP) !== 0 && material.texture
                ? (resources.image(material.texture) ?? resources.white)
                : resources.white;
        this.#lastDetails =
            (variant.features & FEATURE_DETAIL_MAPS) !== 0 || variant.textures.length > 0
                ? this.#detailsOf(state, material, this.#lastImage, variant)
                : undefined;
        return variant;
    }

    /**
     * The images of a material with detail maps, or with a shader that has textures, white for a missing one. Kept, with
     * its bind group, per material.
     */
    #detailsOf(
        state: DeviceState,
        material: BrioMaterial,
        map: GpuImage,
        { textures }: ShaderVariant,
    ): GpuDetailImages {
        const { white } = state.resources;
        let details = state.details.get(material);
        if (!details) {
            details = {
                images: new Array<GpuImage>(1 + DETAIL_MAPS + MAX_TEXTURE_PARAMETERS).fill(white),
                group: undefined,
                groupBuffer: undefined,
            };
            state.details.set(material, details);
        }
        setImage(details, 0, map);
        setImage(details, 1, this.#detailImage(state, material.normalMap, true) ?? white);
        setImage(
            details,
            2,
            this.#detailImage(state, material.metallicRoughnessMap, true) ?? white,
        );
        setImage(details, 3, this.#detailImage(state, material.occlusionMap, true) ?? white);
        setImage(details, 4, this.#detailImage(state, material.emissiveMap, false) ?? white);
        for (let i = 0; i < textures.length; i++) {
            const { name, linear } = textures[i];
            const texture = textureValue(name, material.parameters, this.#globals.values);
            const image = texture && state.resources.image(texture, linear);
            setImage(details, 1 + DETAIL_MAPS + i, image ?? white);
        }
        return details;
    }

    /** GPU copy of a detail map; `undefined` without one, while it loads, or when the pass draws into it. */
    #detailImage(
        state: DeviceState,
        texture: BrioTexture | undefined,
        linear: boolean,
    ): GpuImage | undefined {
        if (!texture) return undefined;
        const attachment = renderTargetAttachment(texture);
        if (attachment && attachment.target === this.#target) return undefined;
        return state.resources.image(texture, linear);
    }

    /** Map bits of the material: `0` without a texture, or while it cannot be sampled. */
    #mapFeatures(material: BrioMaterial): number {
        const state = this.#state;
        if (material.wireframe || !state) return 0;
        const detail = material.hasDetailMaps ? FEATURE_DETAIL_MAPS : 0;
        return detail | this.#colorMapFeatures(state, material.texture);
    }

    #colorMapFeatures(state: DeviceState, texture: BrioTexture | undefined): number {
        if (!texture) return 0;
        // A pass never samples the render target it draws into (a feedback loop): the texture is left out
        const attachment = renderTargetAttachment(texture);
        if (attachment && attachment.target === this.#target) return 0;
        if (!state.resources.image(texture)) return 0;
        return attachment ? FEATURE_MAP | FEATURE_PREMULTIPLIED_MAP : FEATURE_MAP;
    }

    /** The custom shader of the material when it is for this kind of draw and has a loaded WGSL variant. */
    #shaderOf(material: BrioMaterial, domain: BrioShaderDomain): BrioShader | undefined {
        const shader = loadedShaderOf(material, domain);
        if (!shader) return undefined;
        return this.#hasWgsl(shader) ? shader : undefined;
    }

    /** Whether the loaded `shader` can run here; one with GLSL only is reported, or ends the use of this backend. */
    #hasWgsl(shader: BrioShader): boolean {
        if (shader.wgsl?.fragment || shader.wgsl?.vertex) return true;
        if (!shader.hasGlsl || this.#reportedShaders.has(shader)) return false;
        if (this.onUnsupportedShader) {
            this.onUnsupportedShader(shader);
            return false;
        }
        this.#reportedShaders.add(shader);
        BrioConsole.report(
            "warn",
            `BrioJS WebGPUBackend: BrioShader '${shader.name}' has no WGSL variant; ${shader.domain === "screen" ? "its effects are left out" : "its materials use the built-in shader"}.`,
        );
        return false;
    }

    /** Makes the bind groups over the uniform buffer again after it grew or the shadow map changed. */
    #refreshGroups(state: DeviceState): void {
        const { device, pipelines } = state;
        const buffer = state.uniforms.buffer;
        if (state.groupBuffer !== buffer) {
            state.groupBuffer = buffer;
            state.frameGroup = undefined;
            state.castGroup = undefined;
            const uniformGroup = (size: number): GPUBindGroup =>
                device.createBindGroup({
                    layout: pipelines.uniformLayout,
                    entries: [{ binding: 0, resource: { buffer, size } }],
                });
            state.matrixGroup = uniformGroup(MATRIX_BYTES);
            state.colorGroup = uniformGroup(COLOR_BYTES);
        }
        const shadow = state.shadowValid && state.shadowView ? state.shadowView : state.noShadow;
        const light =
            (this.#environment && state.resources.environment(this.#environment)?.light) ??
            state.resources.white;
        const group = (maps: GPUTextureView, image: GpuImage): GPUBindGroup =>
            device.createBindGroup({
                layout: pipelines.frameLayout,
                entries: [
                    { binding: 0, resource: { buffer, size: PASS_BLOCK_FLOATS * 4 } },
                    { binding: 1, resource: { buffer, size: LIGHTS_FLOATS * 4 } },
                    { binding: 2, resource: maps },
                    { binding: 3, resource: state.compareSampler },
                    { binding: 4, resource: { buffer, size: SHADOW_BLOCK_FLOATS * 4 } },
                    { binding: 5, resource: image.view },
                    { binding: 6, resource: image.sampler },
                    { binding: 7, resource: { buffer: state.influences } },
                ],
            });
        // The shadow pass cannot hold the maps that it draws into
        state.castGroup ??= group(state.noShadow, state.resources.white);
        if (state.frameGroup && state.frameShadow === shadow && state.frameLight === light) return;
        state.frameShadow = shadow;
        state.frameLight = light;
        state.frameGroup = group(shadow, light);
    }

    #encodeShadowPass(state: DeviceState, encoder: GPUCommandEncoder): void {
        const { shadowView, matrixGroup } = state;
        if (!shadowView || !matrixGroup) return;
        const { viewCount, stale, tiles } = this.#shadow;
        let all = true;
        for (let v = 0; v < viewCount; v++) if (!stale[v]) all = false;
        const pass = encoder.beginRenderPass({
            colorAttachments: [],
            depthStencilAttachment: {
                view: shadowView,
                depthClearValue: 1,
                depthLoadOp: all ? "clear" : "load",
                depthStoreOp: "store",
            },
            timestampWrites: state.timer?.next(),
        });
        const starts = this.#shadowStarts;
        for (let v = 0; v < viewCount; v++) {
            if (!stale[v]) continue;
            const size = tiles[v * 3 + 2];
            pass.setViewport(tiles[v * 3], tiles[v * 3 + 1], size, size, 0, 1);
            pass.setScissorRect(tiles[v * 3], tiles[v * 3 + 1], size, size);
            pass.setBindGroup(0, matrixGroup, this.#shadowMatrices, v, 1);
            if (!all) {
                pass.setPipeline(state.pipelines.clearDepthPipeline());
                pass.draw(3);
            }
            this.#encodeDraws(state, pass, this.#shadowDraws, v, starts[v], starts[v + 1]);
        }
        pass.end();
    }

    /** Encodes the color pass: clears the viewport, then draws the recorded items inside it. */
    #encodePass(
        state: DeviceState,
        encoder: GPUCommandEncoder,
        passTarget: PassTarget,
        target: GpuTarget | undefined,
        clearOffset: number,
    ): void {
        const full = this.#width === this.#targetWidth && this.#height === this.#targetHeight;
        const keep = this.#keepColor;
        const color: GPURenderPassColorAttachment = {
            view: target ? target.colors[0].view : this.#canvasView(state),
            // A clear covers the whole attachment, so a partial viewport is filled by a draw instead
            clearValue: full && !keep ? this.#clearValue : [0, 0, 0, 0],
            loadOp: (full && !keep) || (!target && this.#canvasStale) ? "clear" : "load",
            storeOp: "store",
        };
        if (!target && this.#sampleCount > 1 && state.colorView) {
            color.resolveTarget = color.view;
            color.view = state.colorView;
        }
        // Built-in shaders write the first attachment; the others are cleared, each on its own so that the limit of
        // bytes per sample does not apply
        for (let i = 1; target && i < target.colors.length; i++) {
            encoder
                .beginRenderPass({
                    colorAttachments: [
                        { view: target.colors[i].view, loadOp: "clear", storeOp: "store" },
                    ],
                })
                .end();
        }
        const depthView = target ? target.depthView : state.depthView;
        const pass = encoder.beginRenderPass({
            colorAttachments: [color],
            depthStencilAttachment: depthView && {
                view: depthView,
                depthClearValue: 1,
                depthLoadOp: "clear",
                depthStoreOp: target ? "store" : "discard",
            },
            timestampWrites: state.timer?.next(),
        });
        pass.setViewport(this.#x, this.#y, this.#width, this.#height, 0, 1);
        pass.setScissorRect(this.#x, this.#y, this.#width, this.#height);
        if (!full && !keep && state.colorGroup) {
            pass.setPipeline(state.pipelines.fillPipeline(passTarget));
            pass.setBindGroup(0, state.colorGroup, [clearOffset]);
            pass.draw(3);
        }
        this.#encodeColors(state, pass, passTarget);
        pass.end();
    }

    /** Encodes the color pass into the smaller image, and the pass that enlarges it into the viewport. */
    #encodeReduced(state: DeviceState, encoder: GPUCommandEncoder): void {
        const width = this.#reducedWidth;
        const height = this.#reducedHeight;
        const scaled = (state.scaled ??= new WebGPUScaledTarget(
            state.device,
            this.#format,
            DEPTH_FORMAT,
            this.#sampleCount,
        ));
        scaled.reserve(width, height);
        const { colorView, depthView, resolveView } = scaled;
        if (!colorView || !depthView) return;
        this.#encodeScene(state, encoder, colorView, resolveView, depthView);
        const descriptor = this.#canvasPass(state);
        descriptor.timestampWrites = state.timer?.next();
        const canvas = encoder.beginRenderPass(descriptor);
        canvas.setViewport(this.#x, this.#y, this.#width, this.#height, 0, 1);
        canvas.setScissorRect(this.#x, this.#y, this.#width, this.#height);
        scaled.draw(canvas, width, height, this.#upscale, this.#keepColor);
        canvas.end();
    }

    /** Encodes the color pass into the image of the effects, and their passes, the last one into the viewport. */
    #encodeEffects(state: DeviceState, encoder: GPUCommandEncoder): void {
        const { effects } = state;
        const { colorView, resolveView, depthView } = effects;
        if (!colorView || !depthView) return;
        this.#encodeScene(state, encoder, colorView, resolveView, depthView);
        effects.encode(
            encoder,
            this.#canvasPass(state),
            this.#x,
            this.#y,
            this.#width,
            this.#height,
            state.timer,
        );
    }

    /** Encodes the color pass over the whole of a smaller image or of the image of the effects. */
    #encodeScene(
        state: DeviceState,
        encoder: GPUCommandEncoder,
        view: GPUTextureView,
        resolveTarget: GPUTextureView | undefined,
        depthView: GPUTextureView,
    ): void {
        const width = this.#reducedWidth;
        const height = this.#reducedHeight;
        const scene = encoder.beginRenderPass({
            colorAttachments: [
                {
                    view,
                    resolveTarget,
                    clearValue: this.#keepColor ? [0, 0, 0, 0] : this.#clearValue,
                    loadOp: "clear",
                    storeOp: resolveTarget ? "discard" : "store",
                },
            ],
            depthStencilAttachment: {
                view: depthView,
                depthClearValue: 1,
                depthLoadOp: "clear",
                depthStoreOp: "discard",
            },
            timestampWrites: state.timer?.next(),
        });
        scene.setViewport(0, 0, width, height, 0, 1);
        scene.setScissorRect(0, 0, width, height);
        this.#encodeColors(state, scene, this.#passTarget(state));
        scene.end();
    }

    /** Encodes the draws of the pass, with the sky behind the opaque surfaces and under the translucent ones. */
    #encodeColors(state: DeviceState, pass: GPURenderPassEncoder, target: PassTarget): void {
        const sky = this.#skyOfPass && state.resources.environment(this.#skyOfPass)?.sky;
        const { count } = this.#draws;
        if ((count === 0 && !sky) || !state.frameGroup) return;
        pass.setBindGroup(0, state.frameGroup, this.#passOffsets, 0, 3);
        if (!sky) {
            this.#encodeDraws(state, pass, this.#draws, -1);
            return;
        }
        this.#encodeDraws(state, pass, this.#draws, -1, 0, this.#skyPlace);
        pass.setPipeline(state.pipelines.skyPipeline(target));
        pass.setBindGroup(1, this.#materialGroup(state, sky), this.#skyOffsets, 0, 3);
        pass.draw(3);
        this.#stats.drawCalls++;
        this.#stats.triangles++;
        this.#encodeDraws(state, pass, this.#draws, -1, this.#skyPlace, count);
    }

    /** A pass that draws a picture into the canvas, over what the frame has drawn so far. */
    #canvasPass(state: DeviceState): GPURenderPassDescriptor {
        const view = this.#canvasView(state);
        const multisampled = this.#sampleCount > 1 ? state.colorView : undefined;
        return {
            colorAttachments: [
                {
                    view: multisampled ?? view,
                    resolveTarget: multisampled ? view : undefined,
                    clearValue: [0, 0, 0, 0],
                    loadOp: this.#canvasStale ? "clear" : "load",
                    storeOp: "store",
                },
            ],
        };
    }

    /**
     * Encodes recorded draws, setting only what changed since the previous one.
     *
     * @param view Shadow map that the draws go into, whose matrix is bound; `-1` in the color pass
     */
    #encodeDraws(
        state: DeviceState,
        pass: GPURenderPassEncoder,
        list: CommandList,
        view: number,
        from: number = 0,
        to: number = list.count,
    ): void {
        const recorded = state.instances.buffer;
        let pipeline: GPURenderPipeline | undefined;
        let geometry: GpuGeometry | undefined;
        let wireframe = false;
        let instances: GPUBuffer | undefined;
        let image: GpuImage | undefined;
        let details: GpuDetailImages | undefined;
        let material = -1;
        let bones = false;
        let shaded = view < 0;
        for (let i = from; i < to; i++) {
            const command = list.commands[i];
            const mesh = command.geometry;
            if (!command.pipeline || !mesh) continue;
            // In a shadow map, only casters with a shape of their own have a material: they have the groups of the color pass
            if (view >= 0 && (command.image !== undefined) !== shaded) {
                shaded = !shaded;
                if (shaded) pass.setBindGroup(0, state.castGroup, this.#castOffsets, view * 3, 3);
                else pass.setBindGroup(0, state.matrixGroup, this.#shadowMatrices, view, 1);
                geometry = undefined;
                image = undefined;
                bones = false;
            }
            if (command.pipeline !== pipeline) {
                pipeline = command.pipeline;
                pass.setPipeline(pipeline);
            }
            const indices = command.wireframe && mesh.wire ? mesh.wire : mesh.index;
            if (mesh !== geometry || command.wireframe !== wireframe) {
                geometry = mesh;
                wireframe = command.wireframe;
                pass.setVertexBuffer(0, mesh.position);
                if (shaded) {
                    pass.setVertexBuffer(1, mesh.normal);
                    pass.setVertexBuffer(2, mesh.uv);
                }
                if (mesh.skin) pass.setVertexBuffer(SKIN_SLOT, mesh.skin);
                if (shaded && mesh.tangents) pass.setVertexBuffer(TANGENT_SLOT, mesh.tangents);
                if (shaded && mesh.colors) pass.setVertexBuffer(COLOR_SLOT, mesh.colors);
                pass.setIndexBuffer(indices, mesh.indexFormat);
            }
            if (command.skinned && !bones) {
                bones = true;
                pass.setBindGroup(shaded ? 2 : 1, state.bonesGroup);
            }
            const buffer = command.instances ?? recorded;
            if (buffer !== instances) {
                instances = buffer;
                pass.setVertexBuffer(3, buffer);
            }
            if (command.colors) pass.setVertexBuffer(4, command.colors);
            if (
                command.image &&
                (command.image !== image ||
                    command.details !== details ||
                    command.offsets[0] !== material)
            ) {
                image = command.image;
                details = command.details;
                material = command.offsets[0];
                const group = details
                    ? this.#detailGroup(state, details)
                    : this.#materialGroup(state, image);
                pass.setBindGroup(1, group, command.offsets, 0, 3);
            }
            pass.drawIndexed(
                wireframe ? mesh.wireCount : mesh.indexCount,
                command.count,
                0,
                0,
                command.first,
            );
        }
    }

    /** Bind group of the material uniforms with `image` as the map. */
    #materialGroup(state: DeviceState, image: GpuImage): GPUBindGroup {
        const buffer = state.uniforms.buffer;
        if (image.group && image.groupBuffer === buffer) return image.group;
        const parameters = { buffer, size: MAX_PARAMETER_FLOATS * 4 };
        image.groupBuffer = buffer;
        image.group = state.device.createBindGroup({
            layout: state.pipelines.materialLayout,
            entries: [
                { binding: 0, resource: { buffer, size: MATERIAL_FLOATS * 4 } },
                { binding: 1, resource: image.view },
                { binding: 2, resource: image.sampler },
                { binding: 3, resource: parameters },
                { binding: 4, resource: parameters },
            ],
        });
        return image.group;
    }

    /** Bind group of the material uniforms with the images of a material with detail maps. */
    #detailGroup(state: DeviceState, details: GpuDetailImages): GPUBindGroup {
        const buffer = state.uniforms.buffer;
        if (details.group && details.groupBuffer === buffer) return details.group;
        const parameters = { buffer, size: MAX_PARAMETER_FLOATS * 4 };
        const [map, ...maps] = details.images;
        details.groupBuffer = buffer;
        details.group = state.device.createBindGroup({
            layout: state.pipelines.detailLayout,
            entries: [
                { binding: 0, resource: { buffer, size: MATERIAL_FLOATS * 4 } },
                { binding: 1, resource: map.view },
                { binding: 2, resource: map.sampler },
                { binding: 3, resource: parameters },
                { binding: 4, resource: parameters },
                ...maps.flatMap((image, i) => [
                    { binding: DETAIL_BINDING + i * 2, resource: image.view },
                    { binding: DETAIL_BINDING + i * 2 + 1, resource: image.sampler },
                ]),
            ],
        });
        return details.group;
    }

    /** The canvas image of this frame, with the canvas and its multisampled buffers at the size of the surface. */
    #canvasView(state: DeviceState): GPUTextureView {
        const { device } = state;
        const canvas = this.#canvas;
        const context = this.#context;
        const surface = this.#surface;
        if (!canvas || !context || !surface) throw new Error("WebGPUBackend: not initialized.");
        const width = Math.max(1, surface.width);
        const height = Math.max(1, surface.height);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        if (state.width !== width || state.height !== height) {
            state.width = width;
            state.height = height;
            state.color?.destroy();
            state.depth?.destroy();
            const sampleCount = this.#sampleCount;
            const attachment = (format: GPUTextureFormat): GPUTexture =>
                device.createTexture({
                    size: [width, height],
                    sampleCount,
                    format,
                    usage: GPUTextureUsage.RENDER_ATTACHMENT,
                });
            state.color = sampleCount > 1 ? attachment(this.#format) : undefined;
            state.colorView = state.color?.createView();
            state.depth = attachment(DEPTH_FORMAT);
            state.depthView = state.depth.createView();
            this.#canvasStale = true;
        }
        return context.getCurrentTexture().createView();
    }

    /**
     * Copies the passes drawn since the last `present()` onto the 2D canvas, in one draw.
     *
     * @param hidden Forgets the picture instead
     */
    public present(hidden: boolean = false): void {
        this.#state?.effects.sweep();
        if (!this.#passes.present(hidden ? null : this.#ctx2d, this.#canvas)) return;
        this.#canvasStale = true;
        if (++this.#healthyFrames >= HEALTHY_FRAMES) {
            this.#healthyFrames = 0;
            this.#losses = 0;
        }
    }

    /**
     * Blocks until the GPU has finished the submitted commands; for benchmarks and tools only. WebGPU has no blocking
     * wait, so one pixel of the canvas is read back through a 2D canvas.
     */
    public finish(): void {
        if (this.#state) this.#readPixel();
    }

    /**
     * Frees the GPU copy of `resource` (it is uploaded again if drawn later).
     *
     * @param resource Mesh, texture, render target or instance data
     */
    public release(
        resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances | BrioEnvironment,
    ): void {
        this.#state?.resources.release(resource);
    }

    /**
     * Frees the GPU copy of the image of a 2D sprite (it is uploaded again if drawn later).
     *
     * @param image Image whose texture is released
     */
    public releaseImage(image: SpriteImage): void {
        this.#state?.sprites.release(image);
    }

    /** What the backend holds on the GPU now. */
    public get memory(): RenderMemory {
        return this.#state?.resources.memory ?? NO_MEMORY;
    }

    /** Starts measuring the GPU time of the following passes. */
    public beginGpuTimer(): void {
        this.#state?.timer?.begin();
    }

    /** Ends the measure started by `beginGpuTimer()`; `gpuTime` has the result a few frames later. */
    public endGpuTimer(): void {
        this.#state?.timer?.end();
    }

    /**
     * Starts a run of 2D sprites in a rectangle of the canvas (canvas pixels), over what the frame has drawn so far.
     *
     * @param x Left edge
     * @param y Top edge
     * @param width Width
     * @param height Height
     * @param _smooth Unused: every sprite carries its filter
     * @param time Game time in seconds, for custom shaders
     * @returns `false` without a device or outside the canvas (sprites then draw through the 2D canvas)
     */
    public beginSprites(
        x: number,
        y: number,
        width: number,
        height: number,
        _smooth?: boolean,
        time: number = 0,
    ): boolean {
        const state = this.#state;
        const surface = this.#surface;
        // A run never ended (an exception mid-frame): its sprites are dropped, not blended over newer 2D draws
        this.#spriteRunOpen = false;
        if (!state || !surface) return false;
        const w = Math.max(1, surface.width);
        const h = Math.max(1, surface.height);
        if (!this.#spriteRect.open(x, y, width, height, w, h)) return false;
        state.sprites.begin(w, h, time);
        this.#spriteRunOpen = true;
        return true;
    }

    /**
     * Adds one sprite to the open run.
     *
     * @returns `false` when no run is open or the image is larger than the device allows: the caller draws the sprite
     * through the 2D canvas
     */
    public drawSprite(sprite: Readonly<SpriteDraw>): boolean {
        if (!this.#spriteRunOpen || !this.#state?.sprites.add(sprite)) return false;
        this.#spriteRect.include(sprite);
        return true;
    }

    /**
     * Sets the lights of the sprites and raster planes drawn from now on.
     *
     * @param lights Block described in `gpu/SpriteLights.ts`, copied, or `undefined` for none
     */
    public setSpriteLights(lights: Float32Array | undefined): void {
        this.#state?.sprites.setLights(lights);
    }

    /** Sets where the 2D world is on the canvas, for the shaders of the sprites drawn from now on. */
    public setSpriteView(view: Readonly<SpriteView>): void {
        this.#state?.sprites.setView(view);
    }

    /**
     * Sets the influences that custom shaders read.
     *
     * @param block Block described in `gpu/Influences.ts`, copied
     */
    public setInfluences(block: Float32Array): void {
        this.#influences.set(block);
        // A new device gets them with its buffer
        const state = this.#state;
        if (state) state.device.queue.writeBuffer(state.influences, 0, this.#influences);
    }

    /** Sets the parameters of custom shaders that their materials and effects do not set. */
    public setShaderGlobals(values: Readonly<Record<string, ShaderParameterValue>>): void {
        this.#globals.values = values;
    }

    /**
     * Draws a raster plane in the open run, after the sprites queued before it.
     *
     * @returns `false` when no run is open or its image is larger than the device allows
     */
    public drawRasterPlane(plane: Readonly<RasterPlaneDraw>): boolean {
        if (!this.#spriteRunOpen || !this.#state?.sprites.addPlane(plane)) return false;
        this.#spriteRect.includeRect(plane.x, plane.y, plane.width, plane.height);
        return true;
    }

    /** Draws the sprites of the run over the frame so far; the next `present()` copies what they cover. */
    public endSprites(): void {
        if (!this.#spriteRunOpen) return;
        this.#spriteRunOpen = false;
        const state = this.#state;
        if (!state) return;
        const { sprites, device } = state;
        const drawCalls = sprites.drawCalls;
        this.#stats.drawCalls = drawCalls;
        this.#stats.triangles = 0;
        if (drawCalls === 0) return;
        sprites.upload();
        const rect = this.#spriteRect;
        const view = this.#canvasView(state);
        // First of the frame: later passes and runs draw over it, and present() copies the union of all of them
        const first = this.#canvasStale;
        this.#canvasStale = false;
        const multisampled = this.#sampleCount > 1 ? state.colorView : undefined;
        const unsure = state.compiler.compiling;
        if (unsure) device.pushErrorScope("validation");
        const encoder = device.createCommandEncoder();
        const pass = encoder.beginRenderPass({
            colorAttachments: [
                {
                    view: multisampled ?? view,
                    resolveTarget: multisampled ? view : undefined,
                    clearValue: [0, 0, 0, 0],
                    loadOp: first ? "clear" : "load",
                    storeOp: "store",
                },
            ],
            timestampWrites: state.timer?.next(),
        });
        pass.setScissorRect(rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top);
        sprites.draw(pass);
        pass.end();
        device.queue.submit([encoder.finish()]);
        if (unsure) state.compiler.explain(device.popErrorScope(), state.report);
        sprites.discard();
        if (rect.close()) this.#passes.add(rect.x, rect.y, rect.width, rect.height, false);
    }

    /**
     * Resolves when the compiler has answered for every shader used so far, for tests: a rejected shader is replaced
     * only from then on.
     *
     * @internal
     */
    public async shadersSettled(): Promise<void> {
        await this.#state?.compiler.settled();
    }

    /** Nothing to prepare: the compiler works beside the page, and answers later than the draws. */
    public startCompiling(): void {}

    /**
     * Resolves when the compiler has answered for every shader used so far.
     *
     * @param onProgress Receives how many answers came, and how many there will be
     */
    public async compiled(onProgress?: (done: number, total: number) => void): Promise<void> {
        await this.#state?.compiler.settled(onProgress);
    }

    /** Frees the device with every resource on it, and the internal canvas. */
    public dispose(): void {
        this.#disposed = true;
        const state = this.#state;
        this.#state = undefined;
        this.#open = false;
        this.#spriteRunOpen = false;
        this.#context?.unconfigure();
        state?.device.destroy();
        this.#context = undefined;
        this.#canvas = undefined;
        this.#ctx2d = null;
        this.#surface = undefined;
        this.#finishContext = null;
    }
}

/** Whether `device` has everything of WebGPU, and not only the compatibility level. */
function isCoreDevice(device: GPUDevice): boolean {
    const features: ReadonlySet<string> = device.features;
    return features.has("core-features-and-limits");
}

function createCanvas(
    width: number,
    height: number,
): HTMLCanvasElement | OffscreenCanvas | undefined {
    if (typeof document !== "undefined") {
        const canvas = document.createElement("canvas");
        canvas.width = Math.max(1, width);
        canvas.height = Math.max(1, height);
        return canvas;
    }
    if (typeof OffscreenCanvas === "undefined") return undefined;
    return new OffscreenCanvas(Math.max(1, width), Math.max(1, height));
}
