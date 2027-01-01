import { MAX_RASTER_LINES, RASTER_LINE_FLOATS } from "../../objects/BrioRasterPlane";
import type { RasterPlaneDraw } from "../contracts/RenderBackend";
import { GpuArena } from "./GpuArena";
import { PREMULTIPLIED_BLEND } from "./WebGPUPipelines";
import type { WebGPUResources } from "./WebGPUResources";
import { PLANE_WGSL } from "./WebGPUShaders";

/** Floats per plane: rectangle (4), inverse size, units per pixel and lines (4), fog and opacity (4), repeat (4). */
const FLOATS_PER_PLANE = 16;
const TEXELS_PER_LINE = RASTER_LINE_FLOATS / 4;

/** Line table of one draw of a plane, and the bind group that reads it. */
interface PlaneTable {
    texture: GPUTexture;
    view: GPUTextureView;
    /** Lines the texture holds. */
    capacity: number;
    lines: number;
    version: number;
    group: GPUBindGroup | undefined;
    /** What `group` was made of. */
    groupImage: GPUTexture | undefined;
    groupSampler: GPUSampler | undefined;
}

/** GPU copy of one plane. */
interface PlaneCopy {
    image: GPUTexture | undefined;
    source: object | undefined;
    imageVersion: number;
    width: number;
    height: number;
    mipmaps: boolean;
    /**
     * One table per draw in a run: two cameras draw the same plane with different tables, and every upload happens
     * before the draws of the run.
     */
    readonly tables: PlaneTable[];
    run: number;
    used: number;
}

/**
 * Draws raster planes (`BrioRasterPlane`) for `WebGPUBackend`, the twin of `WebGL2PlaneRenderer`: one rectangle per
 * plane, whose fragment shader reads the line table from a float texture. `WebGPUSpriteBatcher` keeps their order among
 * the sprites.
 *
 * @internal
 */
export class WebGPUPlaneRenderer {
    readonly #device: GPUDevice;
    readonly #resources: WebGPUResources;
    readonly #planes: GpuArena;
    readonly #layout: GPUBindGroupLayout;
    readonly #pipeline: GPURenderPipeline;
    #copies = new WeakMap<object, PlaneCopy>();
    readonly #groups: (GPUBindGroup | undefined)[] = [];
    #count: number = 0;
    #run: number = 0;
    /** Textures replaced while draws of this run still read them. */
    readonly #retired: GPUTexture[] = [];

    /**
     * @param device Device that owns the pipeline and buffers
     * @param resources Texture uploads and samplers of the backend
     * @param canvasLayout Layout of the bind group with the canvas size (group 0)
     * @param lightsLayout Layout of the bind group with the 2D lights (group 2)
     * @param format Format of the canvas
     * @param samples Samples per pixel of the canvas
     */
    public constructor(
        device: GPUDevice,
        resources: WebGPUResources,
        canvasLayout: GPUBindGroupLayout,
        lightsLayout: GPUBindGroupLayout,
        format: GPUTextureFormat,
        samples: number,
    ) {
        this.#device = device;
        this.#resources = resources;
        this.#planes = new GpuArena(device, GPUBufferUsage.VERTEX, FLOATS_PER_PLANE * 4);
        const visibility = GPUShaderStage.FRAGMENT;
        this.#layout = device.createBindGroupLayout({
            entries: [
                { binding: 0, visibility, texture: {} },
                { binding: 1, visibility, sampler: {} },
                { binding: 2, visibility, texture: { sampleType: "unfilterable-float" } },
            ],
        });
        const module = device.createShaderModule({ code: PLANE_WGSL });
        this.#pipeline = device.createRenderPipeline({
            layout: device.createPipelineLayout({
                bindGroupLayouts: [canvasLayout, this.#layout, lightsLayout],
            }),
            vertex: {
                module,
                buffers: [
                    {
                        arrayStride: FLOATS_PER_PLANE * 4,
                        stepMode: "instance",
                        attributes: [
                            { shaderLocation: 0, offset: 0, format: "float32x4" },
                            { shaderLocation: 1, offset: 16, format: "float32x4" },
                            { shaderLocation: 2, offset: 32, format: "float32x4" },
                            { shaderLocation: 3, offset: 48, format: "float32" },
                        ],
                    },
                ],
            },
            fragment: { module, targets: [{ format, blend: PREMULTIPLIED_BLEND }] },
            primitive: { topology: "triangle-strip" },
            multisample: { count: samples },
        });
    }

    /** Starts a run, dropping what an unfinished one queued. */
    public begin(): void {
        this.discard();
        this.#run++;
    }

    /**
     * Queues one plane and uploads its image and table.
     *
     * @returns Index for `draw()`, or `-1` when the image is larger than the device allows
     */
    public add(plane: Readonly<RasterPlaneDraw>): number {
        const { image } = plane;
        const limit = this.#device.limits.maxTextureDimension2D;
        if (image.width > limit || image.height > limit) return -1;
        let copy = this.#copies.get(plane.key);
        if (!copy) {
            copy = {
                image: undefined,
                source: undefined,
                imageVersion: -1,
                width: 0,
                height: 0,
                mipmaps: false,
                tables: [],
                run: -1,
                used: 0,
            };
            this.#copies.set(plane.key, copy);
        }
        const again = copy.run === this.#run;
        if (!again) {
            copy.run = this.#run;
            copy.used = 0;
        }
        const texture = this.#imageOf(copy, plane, again);
        const lines = Math.min(MAX_RASTER_LINES, plane.lines);
        const table = this.#tableOf(copy, plane, lines);
        const at = this.#planes.allocate(FLOATS_PER_PLANE, FLOATS_PER_PLANE);
        const data = this.#planes.data;
        data[at] = plane.x;
        data[at + 1] = plane.y;
        data[at + 2] = plane.width;
        data[at + 3] = plane.height;
        data[at + 4] = 1 / plane.planeWidth;
        data[at + 5] = 1 / plane.planeHeight;
        data[at + 6] = plane.unitsPerPixel;
        data[at + 7] = lines;
        data[at + 8] = plane.fogR;
        data[at + 9] = plane.fogG;
        data[at + 10] = plane.fogB;
        data[at + 11] = plane.opacity;
        data[at + 12] = plane.repeat ? 1 : 0;
        // Floors are squeezed along one axis: without anisotropy, plain mipmaps blur them far too early
        const sampler = this.#resources.sampler(
            plane.smooth ? "linear" : "nearest",
            plane.repeat ? "repeat" : "clamp-to-edge",
            plane.smooth,
            plane.smooth,
        );
        if (table.groupImage !== texture || table.groupSampler !== sampler) table.group = undefined;
        table.group ??= this.#device.createBindGroup({
            layout: this.#layout,
            entries: [
                { binding: 0, resource: texture.createView() },
                { binding: 1, resource: sampler },
                { binding: 2, resource: table.view },
            ],
        });
        table.groupImage = texture;
        table.groupSampler = sampler;
        this.#groups[this.#count] = table.group;
        return this.#count++;
    }

    /** Copies the queued planes to the GPU, before the commands of the run are submitted. */
    public upload(): void {
        if (this.#count > 0) this.#planes.upload();
    }

    /** Encodes the draw of one queued plane; the canvas size is bound as group 0 and the lights as group 2. */
    public draw(pass: GPURenderPassEncoder, index: number): void {
        pass.setPipeline(this.#pipeline);
        pass.setVertexBuffer(0, this.#planes.buffer);
        pass.setBindGroup(1, this.#groups[index]);
        pass.draw(4, 1, 0, index);
    }

    /** Forgets the queued planes. */
    public discard(): void {
        for (let i = 0; i < this.#count; i++) this.#groups[i] = undefined;
        for (let i = 0; i < this.#retired.length; i++) this.#retired[i].destroy();
        this.#retired.length = 0;
        this.#count = 0;
        this.#planes.reset();
    }

    #imageOf(copy: PlaneCopy, plane: Readonly<RasterPlaneDraw>, inUse: boolean): GPUTexture {
        const { image, smooth } = plane;
        if (
            copy.image &&
            copy.source === image &&
            copy.imageVersion === plane.imageVersion &&
            (copy.mipmaps || !smooth)
        ) {
            return copy.image;
        }
        const { width, height } = image;
        const mipmaps = smooth || copy.mipmaps;
        const reuse =
            !inUse && copy.width === width && copy.height === height && copy.mipmaps === mipmaps;
        if (!reuse && copy.image) this.#retired.push(copy.image);
        copy.image = this.#resources.upload(
            image,
            width,
            height,
            "rgba8unorm",
            mipmaps,
            true,
            reuse ? copy.image : undefined,
        );
        copy.source = image;
        copy.imageVersion = plane.imageVersion;
        copy.width = width;
        copy.height = height;
        copy.mipmaps = mipmaps;
        return copy.image;
    }

    #tableOf(copy: PlaneCopy, plane: Readonly<RasterPlaneDraw>, lines: number): PlaneTable {
        for (let i = 0; i < copy.used; i++) {
            const table = copy.tables[i];
            if (table.version === plane.tableVersion && table.lines === lines) return table;
        }
        const index = copy.used++;
        let table = copy.tables.at(index);
        if (table && table.version === plane.tableVersion && table.lines === lines) return table;
        if (!table || table.capacity < lines) {
            const texture = this.#device.createTexture({
                size: [TEXELS_PER_LINE, lines],
                format: "rgba32float",
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            // Nothing queued reads a table that this run has not used yet
            table?.texture.destroy();
            table = {
                texture,
                view: texture.createView(),
                capacity: lines,
                lines,
                version: -1,
                group: undefined,
                groupImage: undefined,
                groupSampler: undefined,
            };
            copy.tables[index] = table;
        }
        this.#device.queue.writeTexture(
            { texture: table.texture },
            plane.table,
            { bytesPerRow: RASTER_LINE_FLOATS * 4 },
            [TEXELS_PER_LINE, lines],
        );
        table.version = plane.tableVersion;
        table.lines = lines;
        return table;
    }
}
