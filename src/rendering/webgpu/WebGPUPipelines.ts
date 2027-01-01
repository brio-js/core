import {
    MAX_TEXTURE_PARAMETERS,
    textureParameters,
    type TextureParameter,
} from "../gpu/TextureParameters";
import type { BrioShader, BrioShaderError } from "../../assets/BrioShader";
import { BrioConsole } from "../../debugging/BrioConsole";
import { type CompilerWatch, compilerErrors, createModule, describeErrors } from "./CompilerWatch";
import { SKINNED_INSTANCE_FLOATS } from "../gpu/InstancePacking";
import {
    FEATURE_ALPHA_TEST,
    FEATURE_CAST,
    FEATURE_DETAIL_MAPS,
    FEATURE_KEY_SPAN,
    FEATURE_SKINNED,
    FEATURE_TANGENTS,
    FEATURE_UVS2,
    FEATURE_VERTEX_COLORS,
} from "../gpu/MaterialFeatures";
import { INSTANCE_FLOATS } from "../gpu/RenderSubmission";
import {
    buildWgslSources,
    DEPTH_WGSL,
    ERROR_MATERIAL_WGSL,
    FEATURE_TINT,
    CLEAR_DEPTH_WGSL,
    FILL_WGSL,
    SKY_WGSL,
    parameterLayout,
    SKINNED_DEPTH_WGSL,
    type ParameterField,
    type WgslSources,
} from "./WebGPUShaders";
import { SKIN_STRIDE } from "./WebGPUResources";

/** The transform of the draw mirrors: its front faces wind clockwise. @internal */
export const STATE_MIRRORED = 1;
/** Back faces are culled. @internal */
export const STATE_CULL = 2;
/** Blended over the pass, without writing depth. @internal */
export const STATE_TRANSPARENT = 4;
/** Lines instead of triangles. @internal */
export const STATE_WIREFRAME = 8;
/** Number of combinations of the `STATE_*` bits. */
const STATE_SPAN = 16;

/** Slope-scaled depth offset of the shadow pass against acne: `gl.polygonOffset(1.5, 2)`. */
const SHADOW_BIAS = 2;
const SHADOW_SLOPE_BIAS = 1.5;

/** Depth format of the shadow map. @internal */
export const SHADOW_FORMAT: GPUTextureFormat = "depth32float";

/** What a pass draws into, as far as a pipeline has to know. @internal */
export interface PassTarget {
    /** Distinguishes the targets of one pipeline cache. */
    readonly id: number;
    readonly format: GPUTextureFormat;
    readonly depth: GPUTextureFormat | undefined;
    readonly samples: number;
}

/**
 * One shader variant: a feature combination of the built-in shader, or of one `BrioShader`, with its pipelines.
 *
 * @internal
 */
export interface ShaderVariant {
    readonly features: number;
    readonly shader: BrioShader | undefined;
    /** `shader.version` it was built from. */
    readonly version: number;
    /** Set when the compiler rejected it; draws then use what replaces it. */
    failed: boolean;
    /** Set when the compiler accepted it. */
    compiled: boolean;
    readonly vertex: GPUShaderModule;
    readonly fragment: GPUShaderModule;
    readonly vertexParameters: readonly ParameterField[];
    readonly fragmentParameters: readonly ParameterField[];
    /** Textures that the hooks declare; with them, or detail maps, the draws use `detailLayout`. */
    readonly textures: readonly TextureParameter[];
    /** Pipelines by target id and `STATE_*` bits, created on first use. */
    readonly pipelines: (GPURenderPipeline | undefined)[];
    /** Hook positions, to translate the lines of compiler messages. */
    readonly sources: WgslSources | undefined;
}

const VERTEX_LAYOUT: readonly GPUVertexBufferLayout[] = [
    { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: "float32x3" }] },
    { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: "float32x3" }] },
    { arrayStride: 8, attributes: [{ shaderLocation: 2, offset: 0, format: "float32x2" }] },
];
/** Both texture coordinates of a mesh that has two (`packUVs()`). */
const UVS2_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: 16,
    attributes: [{ shaderLocation: 2, offset: 0, format: "float32x4" }],
};
/** Vertex buffer slot of the joints and weights of a mesh. @internal */
export const SKIN_SLOT = 5;
/** Vertex buffer slot of the tangents of a mesh. @internal */
export const TANGENT_SLOT = 6;
const TANGENT_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: 16,
    attributes: [{ shaderLocation: 15, offset: 0, format: "float32x4" }],
};
/** Vertex buffer slot of the colors of a mesh, the last of the 8 that every device has. @internal */
export const COLOR_SLOT = 7;
const COLOR_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: 16,
    attributes: [{ shaderLocation: 14, offset: 0, format: "float32x4" }],
};
const WORLD_ATTRIBUTES: readonly GPUVertexAttribute[] = [
    { shaderLocation: 3, offset: 0, format: "float32x4" },
    { shaderLocation: 4, offset: 16, format: "float32x4" },
    { shaderLocation: 5, offset: 32, format: "float32x4" },
    { shaderLocation: 6, offset: 48, format: "float32x4" },
];
const INSTANCE_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: INSTANCE_FLOATS * 4,
    stepMode: "instance",
    attributes: [
        ...WORLD_ATTRIBUTES,
        { shaderLocation: 7, offset: 64, format: "float32x3" },
        { shaderLocation: 8, offset: 76, format: "float32x3" },
        { shaderLocation: 9, offset: 88, format: "float32x3" },
    ],
};
const TINT_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: 12,
    stepMode: "instance",
    attributes: [{ shaderLocation: 10, offset: 0, format: "float32x3" }],
};
/** Joint numbers, then weights, of each vertex: one buffer, because there are more attributes than buffers. */
const SKIN_LAYOUT: GPUVertexBufferLayout = {
    arrayStride: SKIN_STRIDE,
    attributes: [
        { shaderLocation: 11, offset: 0, format: "uint16x4" },
        { shaderLocation: 12, offset: 8, format: "float32x4" },
    ],
};

/** `layout` with the first joint matrix of the skin after the matrices, for skinned draws. */
function skinnedInstances(layout: GPUVertexBufferLayout): GPUVertexBufferLayout {
    return {
        ...layout,
        arrayStride: SKINNED_INSTANCE_FLOATS * 4,
        attributes: [
            ...layout.attributes,
            { shaderLocation: 13, offset: INSTANCE_FLOATS * 4, format: "float32" },
        ],
    };
}

/** Vertex buffers of the variant with feature bits `features`. */
function buffersOf(features: number): (GPUVertexBufferLayout | null)[] {
    const skinned = (features & FEATURE_SKINNED) !== 0;
    const buffers: (GPUVertexBufferLayout | null)[] = [
        ...VERTEX_LAYOUT,
        skinned ? skinnedInstances(INSTANCE_LAYOUT) : INSTANCE_LAYOUT,
    ];
    if (features & FEATURE_UVS2) buffers[2] = UVS2_LAYOUT;
    const add = (feature: number, slot: number, layout: GPUVertexBufferLayout): void => {
        if ((features & feature) === 0) return;
        while (buffers.length < slot) buffers.push(null);
        buffers.push(layout);
    };
    add(FEATURE_TINT, 4, TINT_LAYOUT);
    add(FEATURE_SKINNED, SKIN_SLOT, SKIN_LAYOUT);
    add(FEATURE_TANGENTS, TANGENT_SLOT, TANGENT_LAYOUT);
    add(FEATURE_VERTEX_COLORS, COLOR_SLOT, COLOR_LAYOUT);
    return buffers;
}

/** Premultiplied "over" blending. @internal */
export const PREMULTIPLIED_BLEND: GPUBlendState = {
    color: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
    alpha: { srcFactor: "one", dstFactor: "one-minus-src-alpha" },
};

/** Depth of the shadow pass. */
const SHADOW_DEPTH: GPUDepthStencilState = {
    format: SHADOW_FORMAT,
    depthCompare: "less-equal",
    depthWriteEnabled: true,
    depthBias: SHADOW_BIAS,
    depthBiasSlopeScale: SHADOW_SLOPE_BIAS,
};

/** Detail maps of a material. @internal */
export const DETAIL_MAPS = 4;
/** Binding of the first detail map in the material group; its sampler comes next, then the other maps. @internal */
export const DETAIL_BINDING = 5;

/** Dynamic uniform range of a bind group layout. */
function uniform(binding: number, visibility: GPUShaderStageFlags): GPUBindGroupLayoutEntry {
    return { binding, visibility, buffer: { type: "uniform", hasDynamicOffset: true } };
}

/**
 * Shader variants and pipelines of `WebGPUBackend`, created on first use and cached per device.
 *
 * The compiler answers later than the draw that needs a variant. A variant is therefore used at once, and the frames
 * drawn before the answer are lost if it is an error (an invalid pipeline invalidates the commands of its whole
 * pass). From then on the variant is replaced: a custom shader by the built-in one, a built-in one by the magenta
 * error material (D-07), and the console has the compiler messages, with the lines of the hook.
 *
 * @internal
 */
export class WebGPUPipelines {
    /** Pass uniforms, lights, shadow maps, their sampler and their uniforms, and the light of the environment. */
    public readonly frameLayout: GPUBindGroupLayout;
    /** Material uniforms, map and its sampler, parameters of the fragment and vertex hooks. */
    public readonly materialLayout: GPUBindGroupLayout;
    /** `materialLayout` with the normal, metallic-roughness, occlusion and emissive maps and their samplers. */
    public readonly detailLayout: GPUBindGroupLayout;
    /** One uniform range. */
    public readonly uniformLayout: GPUBindGroupLayout;
    /** Joint matrices of skinned draws. */
    public readonly bonesLayout: GPUBindGroupLayout;
    readonly #device: GPUDevice;
    readonly #drawLayout: GPUPipelineLayout;
    readonly #skinnedDrawLayout: GPUPipelineLayout;
    readonly #detailDrawLayout: GPUPipelineLayout;
    readonly #skinnedDetailDrawLayout: GPUPipelineLayout;
    readonly #uniformPipelineLayout: GPUPipelineLayout;
    readonly #skinnedDepthLayout: GPUPipelineLayout;
    /** Variants by feature bits plus `FEATURE_KEY_SPAN` times the shader id. */
    readonly #variants = new Map<number, ShaderVariant>();
    /** Variants of the last source of each shader that compiled, by key, while a newer one is not known to be good. */
    readonly #lastVariants = new Map<number, ShaderVariant>();
    readonly #shaderVersions = new Map<number, number>();
    /** Version of each custom shader, by its id, whose failure was reported. */
    readonly #reportedFailures = new Map<number, number>();
    readonly #shadowPipelines: (GPURenderPipeline | undefined)[] = [];
    #clearDepth: GPURenderPipeline | undefined;
    readonly #fillPipelines: (GPURenderPipeline | undefined)[] = [];
    readonly #skyPipelines: (GPURenderPipeline | undefined)[] = [];
    #errorVariant: ShaderVariant | undefined;
    #count: number = 0;
    readonly #compiler: CompilerWatch;

    /**
     * @param device Device that owns the pipelines
     * @param compiler Follows what the compiler says about the shaders of the device
     */
    public constructor(device: GPUDevice, compiler: CompilerWatch) {
        this.#device = device;
        this.#compiler = compiler;
        const { VERTEX, FRAGMENT } = GPUShaderStage;
        this.frameLayout = device.createBindGroupLayout({
            entries: [
                uniform(0, VERTEX | FRAGMENT),
                uniform(1, VERTEX | FRAGMENT),
                { binding: 2, visibility: FRAGMENT, texture: { sampleType: "depth" } },
                { binding: 3, visibility: FRAGMENT, sampler: { type: "comparison" } },
                uniform(4, VERTEX | FRAGMENT),
                { binding: 5, visibility: FRAGMENT, texture: {} },
                { binding: 6, visibility: FRAGMENT, sampler: {} },
                { binding: 7, visibility: VERTEX | FRAGMENT, buffer: {} },
            ],
        });
        const materialEntries: GPUBindGroupLayoutEntry[] = [
            uniform(0, VERTEX | FRAGMENT),
            { binding: 1, visibility: FRAGMENT, texture: {} },
            { binding: 2, visibility: FRAGMENT, sampler: {} },
            uniform(3, FRAGMENT),
            uniform(4, VERTEX),
        ];
        this.materialLayout = device.createBindGroupLayout({ entries: materialEntries });
        const detailEntries = Array.from(
            { length: DETAIL_MAPS + MAX_TEXTURE_PARAMETERS },
            (_, i): GPUBindGroupLayoutEntry[] => {
                const visibility = i < DETAIL_MAPS ? FRAGMENT : VERTEX | FRAGMENT;
                return [
                    { binding: DETAIL_BINDING + i * 2, visibility, texture: {} },
                    { binding: DETAIL_BINDING + i * 2 + 1, visibility, sampler: {} },
                ];
            },
        );
        this.detailLayout = device.createBindGroupLayout({
            entries: [...materialEntries, ...detailEntries.flat()],
        });
        this.uniformLayout = device.createBindGroupLayout({
            entries: [uniform(0, VERTEX | FRAGMENT)],
        });
        this.bonesLayout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: VERTEX, texture: { sampleType: "unfilterable-float" } },
            ],
        });
        const layout = (...bindGroupLayouts: GPUBindGroupLayout[]): GPUPipelineLayout =>
            device.createPipelineLayout({ bindGroupLayouts });
        this.#drawLayout = layout(this.frameLayout, this.materialLayout);
        this.#skinnedDrawLayout = layout(this.frameLayout, this.materialLayout, this.bonesLayout);
        this.#detailDrawLayout = layout(this.frameLayout, this.detailLayout);
        this.#skinnedDetailDrawLayout = layout(
            this.frameLayout,
            this.detailLayout,
            this.bonesLayout,
        );
        this.#uniformPipelineLayout = layout(this.uniformLayout);
        this.#skinnedDepthLayout = layout(this.uniformLayout, this.bonesLayout);
    }

    /** Pipelines created so far. */
    public get count(): number {
        return this.#count;
    }

    /**
     * The variant to draw with: the one asked for, or what replaces it when it failed.
     *
     * @param features `FEATURE_*` bits
     * @param shader Custom shader with a WGSL variant
     * @returns `undefined` when even the error material failed: the draw is skipped. In a shadow map, where that material
     *     would only hide light, `undefined` when the built-in shader failed: the mesh casts as it is
     */
    public variant(features: number, shader: BrioShader | undefined): ShaderVariant | undefined {
        if (shader && this.#shaderVersions.get(shader.id) !== shader.version) {
            // A new source (hot reload) sets the good variants of the previous one aside, and forgets its failures
            for (const [key, variant] of this.#variants) {
                if (Math.floor(key / FEATURE_KEY_SPAN) !== shader.id) continue;
                if (variant.compiled && !variant.failed) this.#lastVariants.set(key, variant);
                this.#variants.delete(key);
            }
            this.#shaderVersions.set(shader.id, shader.version);
        }
        const key = shader ? features + FEATURE_KEY_SPAN * shader.id : features;
        let variant = this.#variants.get(key);
        if (!variant) {
            variant = this.#createVariant(features, shader);
            this.#variants.set(key, variant);
        }
        if (!variant.failed) return variant;
        if (shader) return this.#lastVariants.get(key) ?? this.variant(features, undefined);
        if ((features & FEATURE_CAST) !== 0) return undefined;
        const error = (this.#errorVariant ??= this.#createErrorVariant());
        return error.failed ? undefined : error;
    }

    #createVariant(features: number, shader: BrioShader | undefined): ShaderVariant {
        const hooks = shader?.wgsl;
        let sources: WgslSources | undefined;
        let vertexParameters: readonly ParameterField[] = [];
        let fragmentParameters: readonly ParameterField[] = [];
        let textures: readonly TextureParameter[] = [];
        let failed = false;
        try {
            textures = textureParameters(hooks, "wgsl");
            sources = buildWgslSources(features, hooks);
            vertexParameters = parameterLayout(hooks?.vertex);
            if ((features & FEATURE_CAST) === 0)
                fragmentParameters = parameterLayout(hooks?.fragment);
        } catch (err) {
            failed = true;
            textures = [];
            sources = undefined;
            const message = err instanceof Error ? err.message : String(err);
            this.#report(features, shader, shader?.version ?? 0, [{ message }]);
        }
        // The modules of a failed variant are never drawn with, but must exist
        sources ??= buildWgslSources(features);
        const device = this.#device;
        const variant: ShaderVariant = {
            features,
            shader,
            version: shader?.version ?? 0,
            failed,
            compiled: false,
            vertex: createModule(device, sources.vertex),
            fragment: createModule(device, sources.fragment),
            vertexParameters,
            fragmentParameters,
            textures,
            pipelines: [],
            sources: hooks ? sources : undefined,
        };
        return variant;
    }

    #createErrorVariant(): ShaderVariant {
        const module = createModule(this.#device, ERROR_MATERIAL_WGSL);
        return {
            features: 0,
            shader: undefined,
            version: 0,
            failed: false,
            compiled: false,
            vertex: module,
            fragment: module,
            vertexParameters: [],
            fragmentParameters: [],
            textures: [],
            pipelines: [],
            sources: undefined,
        };
    }

    /**
     * The pipeline of `variant` for one kind of draw.
     *
     * @param variant Shader variant
     * @param state `STATE_*` bits
     * @param target What the pass draws into
     */
    public pipeline(variant: ShaderVariant, state: number, target: PassTarget): GPURenderPipeline {
        return (
            variant.pipelines[target.id * STATE_SPAN + state] ??
            this.#createPipeline(variant, state, target)
        );
    }

    #createPipeline(variant: ShaderVariant, state: number, target: PassTarget): GPURenderPipeline {
        const transparent = (state & STATE_TRANSPARENT) !== 0;
        const pipeline = this.#follow(variant, {
            layout: this.#layoutOf(variant),
            vertex: { module: variant.vertex, buffers: buffersOf(variant.features) },
            fragment: {
                module: variant.fragment,
                targets: [
                    {
                        format: target.format,
                        blend: transparent ? PREMULTIPLIED_BLEND : undefined,
                    },
                ],
            },
            primitive: primitiveOf(state),
            depthStencil: target.depth
                ? {
                      format: target.depth,
                      depthCompare: "less-equal",
                      depthWriteEnabled: !transparent,
                  }
                : undefined,
            multisample: { count: target.samples },
        });
        variant.pipelines[target.id * STATE_SPAN + state] = pipeline;
        return pipeline;
    }

    /**
     * The pipeline of `variant`, which has `FEATURE_CAST`, for the shadow pass.
     *
     * @param state `STATE_MIRRORED` and `STATE_CULL` bits
     */
    public castPipeline(variant: ShaderVariant, state: number): GPURenderPipeline {
        const made = variant.pipelines[state];
        if (made) return made;
        const { features } = variant;
        const pipeline = this.#follow(variant, {
            layout: this.#layoutOf(variant),
            vertex: { module: variant.vertex, buffers: buffersOf(features) },
            fragment:
                features & FEATURE_ALPHA_TEST
                    ? { module: variant.fragment, targets: [] }
                    : undefined,
            primitive: primitiveOf(state),
            depthStencil: SHADOW_DEPTH,
        });
        variant.pipelines[state] = pipeline;
        return pipeline;
    }

    /** Creates a pipeline of `variant`, and hears from the compiler about it. */
    #follow(variant: ShaderVariant, descriptor: GPURenderPipelineDescriptor): GPURenderPipeline {
        const device = this.#device;
        device.pushErrorScope("validation");
        const pipeline = device.createRenderPipeline(descriptor);
        this.#compiler.follow(
            device.popErrorScope(),
            (error) => this.#fail(variant, error),
            () => this.#accept(variant),
        );
        this.#count++;
        return pipeline;
    }

    #layoutOf({ features, textures }: ShaderVariant): GPUPipelineLayout {
        const skinned = (features & FEATURE_SKINNED) !== 0;
        if (features & FEATURE_DETAIL_MAPS || textures.length > 0) {
            return skinned ? this.#skinnedDetailDrawLayout : this.#detailDrawLayout;
        }
        return skinned ? this.#skinnedDrawLayout : this.#drawLayout;
    }

    /** Marks `variant` as good, and reports it once if it has a custom shader. */
    #accept(variant: ShaderVariant): void {
        if (variant.compiled || variant.failed) return;
        variant.compiled = true;
        const { shader, version } = variant;
        // A shadow alone does not say that the surface compiles
        if (!shader || (variant.features & FEATURE_CAST) !== 0) return;
        if (shader.version === version) {
            for (const key of this.#lastVariants.keys()) {
                if (Math.floor(key / FEATURE_KEY_SPAN) === shader.id)
                    this.#lastVariants.delete(key);
            }
        }
        shader.reportCompile({ backend: "webgpu", version, ok: true, errors: [] });
    }

    /** Marks `variant` as failed and reports the compiler messages, once per variant. */
    async #fail(variant: ShaderVariant, error: GPUError): Promise<void> {
        if (variant.failed) return;
        variant.failed = true;
        const { sources } = variant;
        const messages = [
            ...(await compilerErrors(variant.vertex, "vertex", sources?.vertexHookOffset)),
            ...(variant.fragment === variant.vertex
                ? []
                : await compilerErrors(variant.fragment, "fragment", sources?.fragmentHookOffset)),
        ];
        const errors = messages.length > 0 ? messages : [{ message: error.message }];
        if (variant === this.#errorVariant) {
            BrioConsole.report(
                "error",
                "BrioJS WebGPUBackend: the error material failed too; meshes of failed shaders are not drawn.",
                describeErrors(errors),
            );
        } else this.#report(variant.features, variant.shader, variant.version, errors);
    }

    #report(
        features: number,
        shader: BrioShader | undefined,
        version: number,
        errors: readonly BrioShaderError[],
    ): void {
        if (shader) {
            // The module of its shadow fails with that of its surface: one report is enough
            if (this.#reportedFailures.get(shader.id) === version) return;
            this.#reportedFailures.set(shader.id, version);
            shader.reportCompile({ backend: "webgpu", version, ok: false, errors });
        }
        BrioConsole.report(
            "error",
            shader
                ? `BrioJS WebGPUBackend: BrioShader '${shader.name}' failed to compile; its materials keep the last source that compiled, or the built-in shader. "hook" line numbers are lines of the WGSL hook.`
                : `BrioJS WebGPUBackend: shader variant (features ${features}) failed; its meshes are drawn with the magenta error material.`,
            describeErrors(errors),
        );
    }

    /** Clears the depth of one tile of the shadow maps, while the others stay. */
    public clearDepthPipeline(): GPURenderPipeline {
        return (this.#clearDepth ??= this.#device.createRenderPipeline({
            layout: this.#uniformPipelineLayout,
            vertex: { module: this.#device.createShaderModule({ code: CLEAR_DEPTH_WGSL }) },
            depthStencil: {
                format: SHADOW_FORMAT,
                depthCompare: "always",
                depthWriteEnabled: true,
            },
        }));
    }

    /**
     * The depth-only pipeline of the shadow pass.
     *
     * @param state `STATE_MIRRORED` and `STATE_CULL` bits
     * @param skinned Whether the casters follow joint matrices
     */
    public shadowPipeline(state: number, skinned: boolean): GPURenderPipeline {
        const key = skinned ? state + STATE_SPAN : state;
        let pipeline = this.#shadowPipelines[key];
        if (!pipeline) {
            const instances = { ...INSTANCE_LAYOUT, attributes: WORLD_ATTRIBUTES };
            pipeline = this.#device.createRenderPipeline({
                layout: skinned ? this.#skinnedDepthLayout : this.#uniformPipelineLayout,
                vertex: {
                    module: this.#device.createShaderModule({
                        code: skinned ? SKINNED_DEPTH_WGSL : DEPTH_WGSL,
                    }),
                    buffers: skinned
                        ? [
                              VERTEX_LAYOUT[0],
                              null,
                              null,
                              skinnedInstances(instances),
                              null,
                              SKIN_LAYOUT,
                          ]
                        : [VERTEX_LAYOUT[0], null, null, instances],
                },
                primitive: primitiveOf(state),
                depthStencil: SHADOW_DEPTH,
            });
            this.#shadowPipelines[key] = pipeline;
            this.#count++;
        }
        return pipeline;
    }

    /** The pipeline that draws the sky where the depth is still clear, with the bind groups of a plain material. */
    public skyPipeline(target: PassTarget): GPURenderPipeline {
        let pipeline = this.#skyPipelines[target.id];
        if (!pipeline) {
            const module = this.#device.createShaderModule({ code: SKY_WGSL });
            pipeline = this.#device.createRenderPipeline({
                layout: this.#drawLayout,
                vertex: { module },
                fragment: { module, targets: [{ format: target.format }] },
                depthStencil: target.depth
                    ? { format: target.depth, depthCompare: "less-equal", depthWriteEnabled: false }
                    : undefined,
                multisample: { count: target.samples },
            });
            this.#skyPipelines[target.id] = pipeline;
            this.#count++;
        }
        return pipeline;
    }

    /** The pipeline that fills the scissor rectangle with a color. */
    public fillPipeline(target: PassTarget): GPURenderPipeline {
        let pipeline = this.#fillPipelines[target.id];
        if (!pipeline) {
            const module = this.#device.createShaderModule({ code: FILL_WGSL });
            pipeline = this.#device.createRenderPipeline({
                layout: this.#uniformPipelineLayout,
                vertex: { module },
                fragment: { module, targets: [{ format: target.format }] },
                depthStencil: target.depth
                    ? { format: target.depth, depthCompare: "always", depthWriteEnabled: false }
                    : undefined,
                multisample: { count: target.samples },
            });
            this.#fillPipelines[target.id] = pipeline;
            this.#count++;
        }
        return pipeline;
    }
}

function primitiveOf(state: number): GPUPrimitiveState {
    return {
        topology: state & STATE_WIREFRAME ? "line-list" : "triangle-list",
        frontFace: state & STATE_MIRRORED ? "cw" : "ccw",
        cullMode: state & STATE_CULL ? "back" : "none",
    };
}
