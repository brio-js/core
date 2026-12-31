import type { UpscaleFilter } from "../contracts/RenderBackend";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";

const WGSL = `
struct Size { drawn: vec2f, texture: vec2f }
@group(0) @binding(0) var scene: texture_2d<f32>;
@group(0) @binding(1) var sceneSampler: sampler;
@group(0) @binding(2) var<uniform> size: Size;
struct Corner { @builtin(position) position: vec4f, @location(0) at: vec2f }
@vertex fn vertexMain(@builtin(vertex_index) index: u32) -> Corner {
    let at = vec2f(f32((index << 1u) & 2u), f32(index & 2u));
    return Corner(vec4f(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0), at);
}
@fragment fn fragmentMain(corner: Corner) -> @location(0) vec4f {
    // The rest of the texture holds older frames
    let at = clamp(corner.at * size.drawn, vec2f(0.5), size.drawn - 0.5) / size.texture;
    return textureSampleLevel(scene, sceneSampler, at, 0.0);
}`;

/**
 * Smaller image a 3D pass draws into (`RenderPassDescriptor.renderScale`), and the draw that enlarges it into the
 * viewport: the twin of `WebGL2ScaledTarget`. It has the format and the samples of the canvas, so the same pipelines
 * draw into both, and it grows to the largest pass.
 *
 * @internal
 */
export class WebGPUScaledTarget {
    readonly #device: GPUDevice;
    readonly #format: GPUTextureFormat;
    readonly #depthFormat: GPUTextureFormat;
    readonly #samples: number;
    readonly #layout: GPUBindGroupLayout;
    readonly #module: GPUShaderModule;
    readonly #pipelineLayout: GPUPipelineLayout;
    /** Pipelines that replace the viewport and that draw over it. */
    readonly #pipelines: (GPURenderPipeline | undefined)[] = [];
    readonly #groups: (GPUBindGroup | undefined)[] = [];
    readonly #size: GPUBuffer;
    readonly #sizeData = new Float32Array(4);
    #color: GPUTexture | undefined;
    #depth: GPUTexture | undefined;
    #resolved: GPUTexture | undefined;
    #width: number = 0;
    #height: number = 0;
    /** What the pass draws into. */
    public colorView: GPUTextureView | undefined;
    /** Where the samples of `colorView` are resolved, `undefined` for one sample per pixel. */
    public resolveView: GPUTextureView | undefined;
    /** Depth of the pass. */
    public depthView: GPUTextureView | undefined;

    /**
     * @param device Device that owns the textures
     * @param format Format of the canvas
     * @param depthFormat Depth format of the canvas pass
     * @param samples Samples per pixel of the canvas
     */
    public constructor(
        device: GPUDevice,
        format: GPUTextureFormat,
        depthFormat: GPUTextureFormat,
        samples: number,
    ) {
        this.#device = device;
        this.#format = format;
        this.#depthFormat = depthFormat;
        this.#samples = samples;
        this.#layout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility: GPUShaderStage.FRAGMENT, texture: {} },
                { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: {} },
                { binding: 2, visibility: GPUShaderStage.FRAGMENT, buffer: {} },
            ],
        });
        this.#pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [this.#layout] });
        this.#module = device.createShaderModule({ code: WGSL });
        this.#size = device.createBuffer({
            size: 16,
            usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
        });
    }

    /** Makes the image hold at least `width x height` pixels. */
    public reserve(width: number, height: number): void {
        if (width <= this.#width && height <= this.#height) return;
        this.#width = Math.max(width, this.#width);
        this.#height = Math.max(height, this.#height);
        this.#color?.destroy();
        this.#depth?.destroy();
        this.#resolved?.destroy();
        this.#groups.length = 0;
        const attachment = GPUTextureUsage.RENDER_ATTACHMENT;
        const create = (format: GPUTextureFormat, sampleCount: number, usage: number): GPUTexture =>
            this.#device.createTexture({
                size: [this.#width, this.#height],
                format,
                sampleCount,
                usage,
            });
        const resolved = create(this.#format, 1, attachment | GPUTextureUsage.TEXTURE_BINDING);
        this.#resolved = resolved;
        this.#depth = create(this.#depthFormat, this.#samples, attachment);
        this.depthView = this.#depth.createView();
        this.#color =
            this.#samples > 1 ? create(this.#format, this.#samples, attachment) : undefined;
        this.colorView = (this.#color ?? resolved).createView();
        this.resolveView = this.#color ? resolved.createView() : undefined;
    }

    /**
     * Encodes the draw that enlarges the upper left `width x height` pixels into the viewport of `pass`.
     *
     * @param over Whether the image is drawn over the viewport instead of replacing it
     */
    public draw(
        pass: GPURenderPassEncoder,
        width: number,
        height: number,
        filter: UpscaleFilter,
        over: boolean,
    ): void {
        const data = this.#sizeData;
        if (
            data[0] !== width ||
            data[1] !== height ||
            data[2] !== this.#width ||
            data[3] !== this.#height
        ) {
            data[0] = width;
            data[1] = height;
            data[2] = this.#width;
            data[3] = this.#height;
            // Every pass is submitted on its own, so this write does not reach the draws of an earlier one
            this.#device.queue.writeBuffer(this.#size, 0, data);
        }
        pass.setPipeline(this.#pipeline(over));
        pass.setBindGroup(0, this.#group(filter));
        pass.draw(3);
    }

    #pipeline(over: boolean): GPURenderPipeline {
        return (this.#pipelines[over ? 1 : 0] ??= this.#device.createRenderPipeline({
            layout: this.#pipelineLayout,
            vertex: { module: this.#module },
            fragment: {
                module: this.#module,
                targets: [{ format: this.#format, blend: over ? PREMULTIPLIED_BLEND : undefined }],
            },
            multisample: { count: this.#samples },
        }));
    }

    #group(filter: UpscaleFilter): GPUBindGroup {
        const index = filter === "nearest" ? 1 : 0;
        const known = this.#groups[index];
        if (known) return known;
        if (!this.#resolved) throw new Error("WebGPUScaledTarget: reserve() comes first.");
        const mode = filter === "nearest" ? "nearest" : "linear";
        const group = this.#device.createBindGroup({
            layout: this.#layout,
            entries: [
                { binding: 0, resource: this.#resolved.createView() },
                {
                    binding: 1,
                    resource: this.#device.createSampler({ minFilter: mode, magFilter: mode }),
                },
                { binding: 2, resource: { buffer: this.#size } },
            ],
        });
        this.#groups[index] = group;
        return group;
    }
}
