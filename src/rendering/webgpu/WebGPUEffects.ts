import type { BrioShader, BrioShaderError } from "../../assets/BrioShader";
import { BrioConsole } from "../../debugging/BrioConsole";
import type { UpscaleFilter } from "../contracts/RenderBackend";
import type { ShaderGlobalValues } from "../gpu/ShaderGlobalValues";
import type { BrioBloom } from "../effects/BrioBloom";
import type { BrioScreenEffect } from "../effects/BrioScreenEffect";
import {
    BLOOM_FLOATS,
    bloomLevels,
    EffectChain,
    IDLE_FRAMES,
    MAX_BLOOM_LEVELS,
    packBloom,
} from "../gpu/EffectChain";
import {
    BLOOM_DOWN_WGSL,
    BLOOM_UP_WGSL,
    buildScreenWgsl,
    COPY_PASS_WGSL,
    TONE_PASS_WGSL,
} from "../gpu/EffectShaders";
import { textureBytes } from "../gpu/GpuMemory";
import { type CompilerWatch, compilerErrors, createModule, describeErrors } from "./CompilerWatch";
import { GpuArena } from "./GpuArena";
import { pushShaderParameters } from "./ShaderParameters";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";
import type { GpuImage, WebGPUResources } from "./WebGPUResources";
import type { WebGPUTimer } from "./WebGPUTimer";
import { MAX_PARAMETER_FLOATS, parameterLayout, type ParameterField } from "./WebGPUShaders";

/** Format of the scene and of everything before tone mapping. @internal */
export const SCENE_FORMAT: GPUTextureFormat = "rgba16float";
/** Format of the picture after it. */
const DISPLAY_FORMAT: GPUTextureFormat = "rgba8unorm";
/** Floats of the uniforms of one step: `brio_Frame`. */
const FRAME_FLOATS = 8;

// What a step draws into; a program has one pipeline for each that it is used with
const INTO_SCENE = 0;
const INTO_SCENE_ADDED = 1;
const INTO_DISPLAY = 2;
const INTO_CANVAS = 3;
const OVER_CANVAS = 4;

const ADDED_BLEND: GPUBlendState = {
    color: { srcFactor: "one", dstFactor: "one" },
    alpha: { srcFactor: "one", dstFactor: "one" },
};

/** An image of the chain. Pooled: it is kept for the next frame, and freed when none asks for it. */
interface PoolImage {
    readonly texture: GPUTexture;
    readonly view: GPUTextureView;
    readonly width: number;
    readonly height: number;
    readonly float: boolean;
    /** Passes that replace the image and that draw over it, described once. */
    readonly replace: GPURenderPassDescriptor;
    readonly add: GPURenderPassDescriptor;
    /** Bind groups that read it, by filter. */
    linear: GPUBindGroup | undefined;
    nearest: GPUBindGroup | undefined;
    busy: boolean;
    /** Frames since it was last taken. */
    idle: number;
}

/** What the scene is drawn into, resolved into a `PoolImage`. */
interface SceneImage {
    /** `undefined` for one sample per pixel: the scene is then drawn into the image itself. */
    readonly color: GPUTexture | undefined;
    readonly colorView: GPUTextureView | undefined;
    readonly depth: GPUTexture;
    readonly depthView: GPUTextureView;
    readonly width: number;
    readonly height: number;
    idle: number;
}

/** A pass of the chain and its pipelines, by what it draws into. */
interface EffectProgram {
    /** `undefined` for the passes of the engine. */
    readonly shader: BrioShader | undefined;
    readonly version: number;
    readonly module: GPUShaderModule | undefined;
    readonly hookOffset: number;
    readonly parameters: readonly ParameterField[];
    readonly pipelines: (GPURenderPipeline | undefined)[];
    /** Set when the compiler rejected it; its effects then use `last`, or are left out. */
    failed: boolean;
    compiled: boolean;
    /** The last version that compiled, while this one is not known to be good. */
    last: EffectProgram | undefined;
}

/** One draw of the chain. Pooled. */
interface Step {
    pipeline: GPURenderPipeline | undefined;
    source: GPUBindGroup | undefined;
    image: GPUBindGroup | undefined;
    /** `undefined` for the canvas. */
    pass: GPURenderPassDescriptor | undefined;
    /** Byte offsets of the uniforms of the step and of the parameters of its hook. */
    readonly offsets: Uint32Array;
}

/** Where the finished picture goes, and how. */
export interface EffectOutput {
    /** Size of the viewport. */
    width: number;
    height: number;
    /** Whether it is drawn over the viewport instead of replacing it. */
    over: boolean;
    upscale: UpscaleFilter;
    /** Code of the tone mapping operator. */
    toneMapping: number;
    /** Game time in seconds. */
    time: number;
}

/** What the chain needs from its backend. */
export interface EffectOptions {
    /** Format of the canvas. */
    readonly format: GPUTextureFormat;
    readonly depthFormat: GPUTextureFormat;
    /** Samples per pixel of the canvas. */
    readonly samples: number;
    /** Samples per pixel of the scene. */
    readonly sceneSamples: number;
    /** Parameters of shaders that their effects do not set. */
    readonly globals: ShaderGlobalValues;
    readonly compiler: CompilerWatch;
    /** Whether the shader has a WGSL variant; otherwise the backend reports it. */
    usable(this: void, shader: BrioShader): boolean;
    /** Resolves a CSS color to linear floats. */
    linear(this: void, color: string): Float32Array;
    /** Resolves a CSS color to sRGB floats. */
    srgb(this: void, color: string): Float32Array;
}

/**
 * The effect chain of `WebGPUBackend` (R-06, see `EffectChain`), the twin of `WebGL2Effects`. The steps of a pass are
 * planned first, because their uniforms are uploaded before anything is encoded.
 *
 * @internal
 */
export class WebGPUEffects {
    readonly #device: GPUDevice;
    readonly #resources: WebGPUResources;
    readonly #options: EffectOptions;
    readonly #images: PoolImage[] = [];
    readonly #scenes: SceneImage[] = [];
    readonly #uniforms: GpuArena;
    readonly #uniformLayout: GPUBindGroupLayout;
    readonly #imageLayout: GPUBindGroupLayout;
    readonly #layout: GPUPipelineLayout;
    readonly #linear: GPUSampler;
    readonly #nearest: GPUSampler;
    #uniformGroup: GPUBindGroup | undefined;
    #uniformBuffer: GPUBuffer | undefined;
    readonly #groups = new WeakMap<GpuImage, GPUBindGroup>();
    #tone: EffectProgram | undefined;
    #copy: EffectProgram | undefined;
    #down: EffectProgram | undefined;
    #up: EffectProgram | undefined;
    readonly #shaders = new Map<number, EffectProgram>();
    readonly #steps: Step[] = [];
    #stepCount: number = 0;
    readonly #frame = new Float32Array(FRAME_FLOATS);
    readonly #bloom = new Float32Array(BLOOM_FLOATS);
    readonly #levels: (PoolImage | undefined)[] = new Array<undefined>(MAX_BLOOM_LEVELS).fill(
        undefined,
    );
    /** What the scene of the planned pass is drawn into. */
    public colorView: GPUTextureView | undefined;
    /** Where the samples of `colorView` are resolved, `undefined` for one sample per pixel. */
    public resolveView: GPUTextureView | undefined;
    /** Depth of the scene. */
    public depthView: GPUTextureView | undefined;

    /**
     * @param device Device that owns the images
     * @param resources Images of the effects, and the count of the memory
     * @param options Formats and what the backend knows
     */
    public constructor(device: GPUDevice, resources: WebGPUResources, options: EffectOptions) {
        this.#device = device;
        this.#resources = resources;
        this.#options = options;
        this.#uniforms = new GpuArena(device, GPUBufferUsage.UNIFORM, 1 << 11);
        const visibility = GPUShaderStage.FRAGMENT;
        const buffer: GPUBufferBindingLayout = { type: "uniform", hasDynamicOffset: true };
        this.#uniformLayout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility, buffer },
                { binding: 1, visibility, buffer },
            ],
        });
        this.#imageLayout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility, texture: {} },
                { binding: 1, visibility, sampler: {} },
            ],
        });
        this.#layout = device.createPipelineLayout({
            bindGroupLayouts: [this.#uniformLayout, this.#imageLayout, this.#imageLayout],
        });
        this.#linear = device.createSampler({ minFilter: "linear", magFilter: "linear" });
        this.#nearest = device.createSampler();
    }

    /** Frees the images that no chain used lately. Call once per frame. */
    public sweep(): void {
        const images = this.#images;
        for (let i = images.length - 1; i >= 0; i--) {
            if (++images[i].idle <= IDLE_FRAMES) continue;
            this.#freeImage(images[i]);
            images[i] = images[images.length - 1];
            images.pop();
        }
        const scenes = this.#scenes;
        for (let i = scenes.length - 1; i >= 0; i--) {
            if (++scenes[i].idle <= IDLE_FRAMES) continue;
            this.#freeScene(scenes[i]);
            scenes[i] = scenes[scenes.length - 1];
            scenes.pop();
        }
    }

    /**
     * Plans the steps of `chain` for a scene of `width x height` pixels, uploads their uniforms, and sets the views that the
     * scene is drawn into.
     */
    public plan(
        chain: EffectChain,
        width: number,
        height: number,
        out: Readonly<EffectOutput>,
    ): void {
        this.#stepCount = 0;
        this.#uniforms.reset();
        const scene = this.#sceneOf(width, height);
        let image = this.#take(width, height, true);
        this.colorView = scene.colorView ?? image.view;
        this.resolveView = scene.colorView ? image.view : undefined;
        this.depthView = scene.depthView;
        for (let i = 0; i < chain.sceneCount; i++) {
            const effect = chain.scene[i];
            if (effect.kind === "bloom") this.#planBloom(image, effect);
            else image = this.#planEffect(image, effect, out);
        }

        // The last step draws into the canvas
        const lastPicture = this.#lastOf(chain.picture, chain.pictureCount);
        const last = this.#lastOf(chain.display, chain.displayCount);
        const scaled = width !== out.width || height !== out.height;
        const tone = (this.#tone ??= this.#builtIn(TONE_PASS_WGSL));
        const more = scaled || lastPicture >= 0 || last >= 0;
        const mapped = more ? this.#take(width, height, false) : undefined;
        this.#step(tone, image, mapped, out, out.toneMapping, 1);
        image.busy = false;
        if (!mapped) return this.#upload();
        image = mapped;
        for (let i = 0; i <= lastPicture; i++) {
            const final = i === lastPicture && !scaled && last < 0;
            image = this.#planEffect(image, chain.picture[i], out, final);
        }
        if (scaled) {
            const copy = (this.#copy ??= this.#builtIn(COPY_PASS_WGSL));
            const target = last >= 0 ? this.#take(out.width, out.height, false) : undefined;
            this.#step(copy, image, target, out, 0, 0, out.upscale);
            image.busy = false;
            if (!target) return this.#upload();
            image = target;
        }
        for (let i = 0; i <= last; i++) {
            image = this.#planEffect(image, chain.display[i], out, i === last);
        }
        image.busy = false;
        this.#upload();
    }

    /**
     * Encodes the planned steps.
     *
     * @param canvas Pass that draws into the canvas, used by the last step
     * @param viewport Left, top, width and height of the viewport
     * @param timer Measures each step
     */
    public encode(
        encoder: GPUCommandEncoder,
        canvas: GPURenderPassDescriptor,
        x: number,
        y: number,
        width: number,
        height: number,
        timer: WebGPUTimer | undefined,
    ): void {
        for (let i = 0; i < this.#stepCount; i++) {
            const step = this.#steps[i];
            if (!step.pipeline) continue;
            const descriptor = step.pass ?? canvas;
            if (timer) descriptor.timestampWrites = timer.next();
            const pass = encoder.beginRenderPass(descriptor);
            if (!step.pass) {
                pass.setViewport(x, y, width, height, 0, 1);
                pass.setScissorRect(x, y, width, height);
            }
            pass.setPipeline(step.pipeline);
            pass.setBindGroup(0, this.#uniformGroup, step.offsets, 0, 2);
            pass.setBindGroup(1, step.source);
            pass.setBindGroup(2, step.image);
            pass.draw(3);
            pass.end();
        }
    }

    #upload(): void {
        const arena = this.#uniforms;
        arena.upload();
        const { buffer } = arena;
        if (this.#uniformBuffer === buffer) return;
        this.#uniformBuffer = buffer;
        this.#uniformGroup = this.#device.createBindGroup({
            layout: this.#uniformLayout,
            entries: [
                { binding: 0, resource: { buffer, size: FRAME_FLOATS * 4 } },
                { binding: 1, resource: { buffer, size: MAX_PARAMETER_FLOATS * 4 } },
            ],
        });
    }

    /** Index of the last of the first `count` effects that can be drawn, or `-1`. */
    #lastOf(effects: readonly BrioScreenEffect[], count: number): number {
        for (let i = count - 1; i >= 0; i--) {
            if (this.#programOf(effects[i].shader) && this.#imageOf(effects[i])) return i;
        }
        return -1;
    }

    /** Plans `effect`, and returns the image that holds the picture after it. */
    #planEffect(
        source: PoolImage,
        effect: BrioScreenEffect,
        out: Readonly<EffectOutput>,
        last: boolean = false,
    ): PoolImage {
        const program = this.#programOf(effect.shader);
        const extra = this.#imageOf(effect);
        if (!program || !extra) return source;
        const target = last ? undefined : this.#take(source.width, source.height, source.float);
        const step = this.#step(program, source, target, out, 0, 0);
        step.image = this.#groupOf(extra);
        step.offsets[1] = pushShaderParameters(
            this.#uniforms,
            program.parameters,
            effect.parameters,
            this.#options.globals.values,
            effect.stage === "scene" ? this.#options.linear : this.#options.srgb,
        );
        if (!target) return source;
        source.busy = false;
        return target;
    }

    /** Plans the glow of `image`, added to it. */
    #planBloom(image: PoolImage, bloom: BrioBloom): void {
        const down = (this.#down ??= this.#builtIn(BLOOM_DOWN_WGSL));
        const up = (this.#up ??= this.#builtIn(BLOOM_UP_WGSL));
        const count = bloomLevels(image.width, image.height);
        const numbers = this.#bloom;
        packBloom(numbers, bloom, count);
        const levels = this.#levels;
        let source = image;
        for (let i = 0; i < count; i++) {
            const level = this.#take(
                Math.max(1, source.width >> 1),
                Math.max(1, source.height >> 1),
                true,
            );
            levels[i] = level;
            const step = this.#next(down, INTO_SCENE, source.width, source.height, 0);
            step.source = this.#sourceOf(source, "linear");
            step.pass = level.replace;
            this.#numbers(step, i === 0 ? 1 : 0, numbers[0], numbers[1]);
            source = level;
        }
        for (let i = count - 1; i >= 0; i--) {
            const level = levels[i];
            if (!level) continue;
            const larger = i > 0 ? levels[i - 1] : image;
            if (larger) {
                const step = this.#next(up, INTO_SCENE_ADDED, level.width, level.height, 0);
                step.source = this.#sourceOf(level, "linear");
                step.pass = larger.add;
                this.#numbers(step, 0, i > 0 ? numbers[2] : numbers[3], 0);
            }
            level.busy = false;
            levels[i] = undefined;
        }
    }

    /** Plans a draw of `source` through `program` into `target`, or into the canvas without one. */
    #step(
        program: EffectProgram,
        source: PoolImage,
        target: PoolImage | undefined,
        out: Readonly<EffectOutput>,
        x: number,
        y: number,
        filter: UpscaleFilter = "linear",
    ): Step {
        const canvas = out.over ? OVER_CANVAS : INTO_CANVAS;
        const into = target ? (target.float ? INTO_SCENE : INTO_DISPLAY) : canvas;
        const step = this.#next(program, into, source.width, source.height, out.time);
        step.source = this.#sourceOf(source, filter);
        step.pass = target?.replace;
        this.#numbers(step, 0, x, y);
        return step;
    }

    /** The next step, with the size of its source and the time in `#frame`. */
    #next(program: EffectProgram, into: number, width: number, height: number, time: number): Step {
        let step = this.#steps[this.#stepCount];
        if (!step) {
            step = {
                pipeline: undefined,
                source: undefined,
                image: undefined,
                pass: undefined,
                offsets: new Uint32Array(2),
            };
            this.#steps.push(step);
        }
        this.#stepCount++;
        step.pipeline = program.pipelines[into] ?? this.#createPipeline(program, into);
        step.image = this.#groupOf(this.#resources.white);
        step.offsets[1] = 0;
        this.#frame[0] = width;
        this.#frame[1] = height;
        this.#frame[2] = time;
        return step;
    }

    /** Writes the uniforms of `step`. */
    #numbers(step: Step, flag: number, x: number, y: number): void {
        const frame = this.#frame;
        frame[3] = flag;
        frame[4] = x;
        frame[5] = y;
        step.offsets[0] = this.#uniforms.push(frame);
    }

    #builtIn(code: string): EffectProgram {
        return {
            shader: undefined,
            version: 0,
            module: createModule(this.#device, code),
            hookOffset: -1,
            parameters: [],
            pipelines: [],
            failed: false,
            compiled: false,
            last: undefined,
        };
    }

    #createPipeline(program: EffectProgram, into: number): GPURenderPipeline | undefined {
        const { module, shader } = program;
        if (!module) return undefined;
        const device = this.#device;
        const { format, samples } = this.#options;
        const canvas = into === INTO_CANVAS || into === OVER_CANVAS;
        const target: GPUColorTargetState = {
            format: canvas ? format : into === INTO_DISPLAY ? DISPLAY_FORMAT : SCENE_FORMAT,
            blend:
                into === OVER_CANVAS
                    ? PREMULTIPLIED_BLEND
                    : into === INTO_SCENE_ADDED
                      ? ADDED_BLEND
                      : undefined,
        };
        device.pushErrorScope("validation");
        const pipeline = device.createRenderPipeline({
            layout: this.#layout,
            vertex: { module },
            fragment: { module, targets: [target] },
            multisample: { count: canvas ? samples : 1 },
        });
        program.pipelines[into] = pipeline;
        this.#options.compiler.follow(
            device.popErrorScope(),
            async (error) => {
                if (program.failed) return;
                program.failed = true;
                const found = await compilerErrors(module, "fragment", program.hookOffset);
                this.#report(shader, program.version, found, error.message);
            },
            () => {
                if (program.compiled || program.failed) return;
                program.compiled = true;
                program.last = undefined;
                const { version } = program;
                shader?.reportCompile({ backend: "webgpu", version, ok: true, errors: [] });
            },
        );
        return pipeline;
    }

    #report(
        shader: BrioShader | undefined,
        version: number,
        found: readonly BrioShaderError[],
        message: string,
    ): void {
        const errors = found.length > 0 ? found : [{ message }];
        shader?.reportCompile({ backend: "webgpu", version, ok: false, errors });
        BrioConsole.report(
            "error",
            shader
                ? `BrioJS WebGPUBackend: BrioShader '${shader.name}' failed to compile; its effects keep the last source that compiled, or are left out. "hook" line numbers are lines of the WGSL hook.`
                : "BrioJS WebGPUBackend: a pass of the camera effects failed to compile.",
            describeErrors(errors),
        );
    }

    /** The program of `shader`, built again when it changed; `undefined` when it cannot be drawn. */
    #programOf(shader: BrioShader): EffectProgram | undefined {
        let program = this.#shaders.get(shader.id);
        if (program?.version !== shader.version) {
            if (!this.#options.usable(shader)) return undefined;
            const last = program?.compiled && !program.failed ? program : program?.last;
            program = this.#createProgram(shader);
            program.last = last;
            this.#shaders.set(shader.id, program);
        }
        return program.failed ? program.last : program;
    }

    #createProgram(shader: BrioShader): EffectProgram {
        const hooks = shader.wgsl ?? {};
        const { version } = shader;
        let parameters: readonly ParameterField[] = [];
        let module: GPUShaderModule | undefined;
        let hookOffset = -1;
        try {
            parameters = parameterLayout(hooks.fragment);
            const built = buildScreenWgsl(hooks, parameters.length > 0);
            module = createModule(this.#device, built.code);
            hookOffset = built.hookOffset;
        } catch (err) {
            this.#report(shader, version, [], err instanceof Error ? err.message : String(err));
        }
        return {
            shader,
            version,
            module,
            hookOffset,
            parameters,
            pipelines: [],
            failed: module === undefined,
            compiled: false,
            last: undefined,
        };
    }

    /** What `sampleImage()` reads; `undefined` while the image of the effect loads. */
    #imageOf(effect: BrioScreenEffect): GpuImage | undefined {
        const resources = this.#resources;
        return effect.image ? resources.image(effect.image, true) : resources.white;
    }

    #groupOf(image: GpuImage): GPUBindGroup {
        let group = this.#groups.get(image);
        if (!group) {
            group = this.#bind(image.view, image.sampler);
            this.#groups.set(image, group);
        }
        return group;
    }

    #sourceOf(image: PoolImage, filter: UpscaleFilter): GPUBindGroup {
        if (filter === "nearest") {
            return (image.nearest ??= this.#bind(image.view, this.#nearest));
        }
        return (image.linear ??= this.#bind(image.view, this.#linear));
    }

    #bind(view: GPUTextureView, sampler: GPUSampler): GPUBindGroup {
        return this.#device.createBindGroup({
            layout: this.#imageLayout,
            entries: [
                { binding: 0, resource: view },
                { binding: 1, resource: sampler },
            ],
        });
    }

    #sceneOf(width: number, height: number): SceneImage {
        for (let i = 0; i < this.#scenes.length; i++) {
            const scene = this.#scenes[i];
            if (scene.width !== width || scene.height !== height) continue;
            scene.idle = 0;
            return scene;
        }
        const { sceneSamples, depthFormat } = this.#options;
        const create = (format: GPUTextureFormat): GPUTexture =>
            this.#device.createTexture({
                size: [width, height],
                format,
                sampleCount: sceneSamples,
                usage: GPUTextureUsage.RENDER_ATTACHMENT,
            });
        const color = sceneSamples > 1 ? create(SCENE_FORMAT) : undefined;
        const depth = create(depthFormat);
        const scene: SceneImage = {
            color,
            colorView: color?.createView(),
            depth,
            depthView: depth.createView(),
            width,
            height,
            idle: 0,
        };
        const pixelBytes = (color ? 12 : 4) * sceneSamples;
        this.#resources.memory.set(
            "textures",
            scene,
            textureBytes(width, height, false, pixelBytes),
        );
        this.#scenes.push(scene);
        return scene;
    }

    /** An image of the pool that no step of the plan uses now. */
    #take(width: number, height: number, float: boolean): PoolImage {
        for (let i = 0; i < this.#images.length; i++) {
            const image = this.#images[i];
            if (
                image.busy ||
                image.width !== width ||
                image.height !== height ||
                image.float !== float
            )
                continue;
            image.busy = true;
            image.idle = 0;
            return image;
        }
        const texture = this.#device.createTexture({
            size: [width, height],
            format: float ? SCENE_FORMAT : DISPLAY_FORMAT,
            usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
        });
        const view = texture.createView();
        const image: PoolImage = {
            texture,
            view,
            width,
            height,
            float,
            replace: { colorAttachments: [{ view, loadOp: "clear", storeOp: "store" }] },
            add: { colorAttachments: [{ view, loadOp: "load", storeOp: "store" }] },
            linear: undefined,
            nearest: undefined,
            busy: true,
            idle: 0,
        };
        this.#resources.memory.set(
            "textures",
            image,
            textureBytes(width, height, false, float ? 8 : 4),
        );
        this.#images.push(image);
        return image;
    }

    #freeImage(image: PoolImage): void {
        this.#resources.memory.remove("textures", image);
        image.texture.destroy();
    }

    #freeScene(scene: SceneImage): void {
        this.#resources.memory.remove("textures", scene);
        scene.color?.destroy();
        scene.depth.destroy();
    }
}
