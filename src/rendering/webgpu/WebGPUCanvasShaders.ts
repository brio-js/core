import type { BrioShader, BrioShaderError } from "../../assets/BrioShader";
import { BrioConsole } from "../../debugging/BrioConsole";
import { FLOATS_PER_SPRITE } from "../gpu/SpritePacking";
import { type CompilerWatch, compilerErrors, createModule, describeErrors } from "./CompilerWatch";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";
import {
    buildCanvasWgsl,
    parameterLayout,
    type ParameterField,
    type WgslSources,
} from "./WebGPUShaders";

/** Instance buffer of the sprite pipelines (`packSprite()`). @internal */
export const SPRITE_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: FLOATS_PER_SPRITE * 4,
    stepMode: "instance",
    attributes: [
        { shaderLocation: 0, offset: 0, format: "float32x2" },
        { shaderLocation: 1, offset: 8, format: "float32x4" },
        { shaderLocation: 2, offset: 24, format: "float32x4" },
        { shaderLocation: 3, offset: 40, format: "float32x2" },
        { shaderLocation: 4, offset: 48, format: "float32" },
    ],
};

/** The pipeline of one version of a `"canvas"` shader. @internal */
export interface CanvasPipeline {
    readonly version: number;
    readonly pipeline: GPURenderPipeline | undefined;
    readonly fragmentParameters: readonly ParameterField[];
    readonly vertexParameters: readonly ParameterField[];
    /** Set when the compiler rejected it; its sprites are then drawn with `last`, or plain. */
    failed: boolean;
    /** Set when the compiler accepted it. */
    compiled: boolean;
    /** Pipeline of the last version that compiled, while this one is not known to be good. */
    last: CanvasPipeline | undefined;
}

/**
 * The pipelines of the `"canvas"` shaders of one device, created on first use and again when a shader changes. Like the
 * 3D variants, one is used before the compiler has answered: what was drawn with a rejected shader until then is lost.
 *
 * @internal
 */
export class WebGPUCanvasShaders {
    /** Parameters of the fragment hook and of the vertex hook, and the view, at dynamic offsets. */
    public readonly parametersLayout: GPUBindGroupLayout;
    readonly #device: GPUDevice;
    readonly #compiler: CompilerWatch;
    readonly #layout: GPUPipelineLayout;
    readonly #format: GPUTextureFormat;
    readonly #samples: number;
    readonly #built = new Map<number, CanvasPipeline>();

    /**
     * @param device Device that owns the pipelines
     * @param compiler Follows what the compiler says about the shaders
     * @param canvasLayout Layout of the canvas uniforms (group 0)
     * @param imageLayout Layout of one image and its sampler (group 1)
     * @param lightsLayout Layout of the 2D lights (group 3)
     * @param format Format of the canvas
     * @param samples Samples per pixel of the canvas
     */
    public constructor(
        device: GPUDevice,
        compiler: CompilerWatch,
        canvasLayout: GPUBindGroupLayout,
        imageLayout: GPUBindGroupLayout,
        lightsLayout: GPUBindGroupLayout,
        format: GPUTextureFormat,
        samples: number,
    ) {
        this.#device = device;
        this.#compiler = compiler;
        this.#format = format;
        this.#samples = samples;
        const buffer: GPUBufferBindingLayout = { type: "uniform", hasDynamicOffset: true };
        this.parametersLayout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer },
                { binding: 1, visibility: GPUShaderStage.VERTEX, buffer },
                { binding: 2, visibility: GPUShaderStage.VERTEX, buffer },
            ],
        });
        this.#layout = device.createPipelineLayout({
            bindGroupLayouts: [canvasLayout, imageLayout, this.parametersLayout, lightsLayout],
        });
    }

    /**
     * The pipeline of `shader`, which has a WGSL variant.
     *
     * @returns `undefined` when the compiler rejected it (reported once) and it never compiled: its sprites are drawn plain
     */
    public pipelineOf(shader: BrioShader): CanvasPipeline | undefined {
        let built = this.#built.get(shader.id);
        if (built?.version !== shader.version) {
            const last = built?.compiled && !built.failed ? built : built?.last;
            built = this.#create(shader);
            built.last = last;
            this.#built.set(shader.id, built);
        }
        return built.failed ? built.last : built;
    }

    #create(shader: BrioShader): CanvasPipeline {
        const hooks = shader.wgsl ?? {};
        const { version } = shader;
        let fragmentParameters: readonly ParameterField[];
        let vertexParameters: readonly ParameterField[];
        try {
            fragmentParameters = parameterLayout(hooks.fragment);
            vertexParameters = parameterLayout(hooks.vertex);
        } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            this.#report(shader, version, [{ message }]);
            return {
                version,
                pipeline: undefined,
                fragmentParameters: [],
                vertexParameters: [],
                failed: true,
                compiled: false,
                last: undefined,
            };
        }
        const device = this.#device;
        const sources = buildCanvasWgsl(hooks);
        const vertex = createModule(device, sources.vertex);
        const fragment = createModule(device, sources.fragment);
        device.pushErrorScope("validation");
        const pipeline = device.createRenderPipeline({
            layout: this.#layout,
            vertex: { module: vertex, buffers: [SPRITE_LAYOUT] },
            fragment: {
                module: fragment,
                targets: [{ format: this.#format, blend: PREMULTIPLIED_BLEND }],
            },
            primitive: { topology: "triangle-strip" },
            multisample: { count: this.#samples },
        });
        const built: CanvasPipeline = {
            version,
            pipeline,
            fragmentParameters,
            vertexParameters,
            failed: false,
            compiled: false,
            last: undefined,
        };
        this.#compiler.follow(
            device.popErrorScope(),
            async (error) => {
                built.failed = true;
                const errors = await explainModules(vertex, fragment, sources, error);
                this.#report(shader, version, errors);
            },
            () => {
                built.compiled = true;
                built.last = undefined;
                shader.reportCompile({ backend: "webgpu", version, ok: true, errors: [] });
            },
        );
        return built;
    }

    #report(shader: BrioShader, version: number, errors: readonly BrioShaderError[]): void {
        shader.reportCompile({ backend: "webgpu", version, ok: false, errors });
        BrioConsole.report(
            "error",
            `BrioJS WebGPUBackend: BrioShader '${shader.name}' failed to compile; its 2D objects keep the last source that compiled, or are drawn without it. "hook" line numbers are lines of the WGSL hook.`,
            describeErrors(errors),
        );
    }
}

async function explainModules(
    vertex: GPUShaderModule,
    fragment: GPUShaderModule,
    sources: WgslSources,
    error: GPUError,
): Promise<BrioShaderError[]> {
    const messages = [
        ...(await compilerErrors(vertex, "vertex", sources.vertexHookOffset)),
        ...(await compilerErrors(fragment, "fragment", sources.fragmentHookOffset)),
    ];
    return messages.length > 0 ? messages : [{ message: error.message }];
}
