import type { BrioEnvironment } from "../../assets/BrioEnvironment";
import type { BrioMesh, BrioMeshAttribute } from "../../assets/BrioMesh";
import type { BrioTexture, TextureWrap } from "../../assets/BrioTexture";
import { ENVIRONMENT_HEIGHT, ENVIRONMENT_WIDTH } from "../../assets/environment/prefilter";
import { BrioConsole } from "../../debugging/BrioConsole";
import {
    isRenderTarget,
    renderTargetAttachment,
    type BrioRenderTarget,
    type RenderTargetColorFormat,
} from "../BrioRenderTarget";
import { geometryBytes, GpuMemory, textureBytes } from "../gpu/GpuMemory";
import { wireframeIndices } from "../gpu/InstancePacking";
import { INSTANCE_FLOATS, type SubmittedInstances } from "../gpu/RenderSubmission";
import { textureSampling, type TextureSampling } from "../gpu/TextureSampling";
import { packUVs, UVUpdates } from "../gpu/VertexUVs";
import { MIPMAP_WGSL } from "./WebGPUShaders";

/** Depth format of the canvas and of render targets. @internal */
export const DEPTH_FORMAT: GPUTextureFormat = "depth24plus";
/** Texture format of each render target color format. @internal */
export const COLOR_FORMATS: Readonly<Record<RenderTargetColorFormat, GPUTextureFormat>> = {
    srgba8: "rgba8unorm-srgb",
    rgba8: "rgba8unorm",
    rgba16f: "rgba16float",
};
/** Wrap modes, whose places are part of the key of a sampler. */
const WRAPS: readonly TextureWrap[] = ["repeat", "mirror", "clamp"];
const ADDRESS_MODES: Readonly<Record<TextureWrap, GPUAddressMode>> = {
    repeat: "repeat",
    mirror: "mirror-repeat",
    clamp: "clamp-to-edge",
};
/** Anisotropy of filtered textures: the same limit as WebGL2. */
const MAX_ANISOTROPY = 8;

/** Bytes of the joint numbers and weights of a vertex. @internal */
export const SKIN_STRIDE = 24;

/** Joint numbers and weights side by side, `undefined` for a rigid mesh. */
function packSkin({ joints, weights, vertexCount }: BrioMesh): Uint32Array | undefined {
    if (!joints || !weights) return undefined;
    const out = new Uint32Array((vertexCount * SKIN_STRIDE) / 4);
    const numbers = new Uint16Array(out.buffer);
    const shares = new Float32Array(out.buffer);
    for (let v = 0; v < vertexCount; v++) {
        for (let k = 0; k < 4; k++) {
            numbers[v * 12 + k] = joints[v * 4 + k];
            shares[v * 6 + 2 + k] = weights[v * 4 + k];
        }
    }
    return out;
}

/** GPU buffers of a mesh. @internal */
export interface GpuGeometry {
    readonly position: GPUBuffer;
    readonly normal: GPUBuffer;
    /** Texture coordinates, with the second ones beside them if the mesh has them. */
    readonly uv: GPUBuffer;
    /** Joint numbers and weights of a mesh that names joints, `SKIN_STRIDE` bytes per vertex. */
    readonly skin: GPUBuffer | undefined;
    readonly tangents: GPUBuffer | undefined;
    readonly colors: GPUBuffer | undefined;
    readonly index: GPUBuffer;
    /** `mesh.version` and `mesh.layoutVersion` the buffers hold. */
    version: number;
    readonly layoutVersion: number;
    readonly indexFormat: GPUIndexFormat;
    readonly indexCount: number;
    /** Edge list of wireframe materials, built on first use. */
    wire: GPUBuffer | undefined;
    wireCount: number;
}

/** A texture as the shaders sample it. @internal */
export interface GpuImage {
    readonly texture: GPUTexture;
    readonly view: GPUTextureView;
    readonly sampler: GPUSampler;
    /** Bind group of the draws that use the image, valid while the uniform buffer is `groupBuffer`. */
    group: GPUBindGroup | undefined;
    groupBuffer: GPUBuffer | undefined;
}

/** The images of a material with detail maps, in the order of their bindings, and their bind group. @internal */
export interface GpuDetailImages {
    readonly images: GpuImage[];
    group: GPUBindGroup | undefined;
    groupBuffer: GPUBuffer | undefined;
}

/** GPU copy of the instances of a `BrioInstancedMesh`. @internal */
export interface GpuInstances {
    data: GPUBuffer;
    colors: GPUBuffer | undefined;
    version: number;
}

/** GPU copies of a `BrioEnvironment`: its light texture and, when the device can hold it, its panorama. @internal */
export interface GpuEnvironment {
    readonly light: GpuImage;
    readonly sky: GpuImage | undefined;
}

/** GPU copy of a `BrioRenderTarget`. @internal */
export interface GpuTarget {
    readonly version: number;
    /** One per color attachment, ready to be sampled. */
    readonly colors: readonly GpuImage[];
    readonly depth: GPUTexture | undefined;
    readonly depthView: GPUTextureView | undefined;
}

/**
 * The GPU copies `WebGPUBackend` makes of meshes, textures, instances and render targets: created on first use, keyed
 * by the engine object, so they go away with it. One instance belongs to one device; a lost device drops it whole.
 *
 * @internal
 */
export class WebGPUResources {
    /** A 1x1 white image, for materials without a texture. */
    public readonly white: GpuImage;
    readonly #device: GPUDevice;
    /** What is on the GPU, for `RenderBackend.memory`. */
    public readonly memory = new GpuMemory();
    readonly #geometries = new WeakMap<BrioMesh, GpuGeometry>();
    /** Frees the GPU copy of a garbage-collected mesh, such as the shape of a destroyed object with morph targets. */
    readonly #geometryFinalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<GpuGeometry>((geometry) => this.#freeGeometry(geometry))
            : undefined;
    readonly #changedRange = { start: 0, end: 0 };
    readonly #uvUpdates = new UVUpdates();
    readonly #textures = new WeakMap<BrioTexture, GpuImage>();
    /** Copies of the textures that hold numbers and not colors (normals, roughness, occlusion). */
    readonly #linearTextures = new WeakMap<BrioTexture, GpuImage>();
    readonly #instances = new WeakMap<SubmittedInstances, GpuInstances>();
    readonly #targets = new WeakMap<BrioRenderTarget, GpuTarget>();
    readonly #environments = new WeakMap<BrioEnvironment, GpuEnvironment>();
    /** Textures and render target versions that the device cannot hold, reported once. */
    readonly #failedTextures = new WeakSet<BrioTexture>();
    readonly #failedTargets = new WeakMap<BrioRenderTarget, number>();
    readonly #samplers = new Map<number, GPUSampler>();
    readonly #mipmapPipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
    #mipmapModule: GPUShaderModule | undefined;

    /** @param device Device that owns the copies */
    public constructor(device: GPUDevice) {
        this.#device = device;
        const texture = device.createTexture({
            size: [1, 1],
            format: "rgba8unorm",
            usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
        });
        device.queue.writeTexture({ texture }, new Uint8Array([255, 255, 255, 255]), {}, [1, 1]);
        this.white = this.#imageOf(texture, this.sampler("nearest", "clamp-to-edge", false));
    }

    /**
     * A sampler, created once per setting.
     *
     * @param filter Filter of magnification, minification and mip levels
     * @param wrap Address mode of both axes
     * @param mipmaps Whether levels below the first one are used
     * @param anisotropic Whether minification is anisotropic
     */
    public sampler(
        filter: GPUFilterMode,
        wrap: GPUAddressMode,
        mipmaps: boolean,
        anisotropic: boolean = false,
    ): GPUSampler {
        // A number: a string key would be built again for every plane of every frame
        const key =
            (filter === "linear" ? 1 : 0) |
            (wrap === "repeat" ? 2 : wrap === "mirror-repeat" ? 4 : 0) |
            (mipmaps ? 8 : 0) |
            (anisotropic ? 16 : 0);
        let sampler = this.#samplers.get(key);
        if (!sampler) {
            sampler = this.#device.createSampler({
                addressModeU: wrap,
                addressModeV: wrap,
                magFilter: filter,
                minFilter: filter,
                mipmapFilter: filter,
                lodMaxClamp: mipmaps ? 32 : 0,
                maxAnisotropy: anisotropic ? MAX_ANISOTROPY : 1,
            });
            this.#samplers.set(key, sampler);
        }
        return sampler;
    }

    /** The sampler that `texture` asks for, created once per setting. */
    #samplerOf(sampling: TextureSampling): GPUSampler {
        const { magLinear, minLinear, mipmaps, anisotropic, wrapU, wrapV } = sampling;
        // Apart from the keys of `sampler()`, which are below 32
        const key =
            32 |
            (magLinear ? 1 : 0) |
            (minLinear ? 2 : 0) |
            (mipmaps ? 4 : 0) |
            (WRAPS.indexOf(wrapU) << 6) |
            (WRAPS.indexOf(wrapV) << 8);
        let sampler = this.#samplers.get(key);
        if (!sampler) {
            sampler = this.#device.createSampler({
                addressModeU: ADDRESS_MODES[wrapU],
                addressModeV: ADDRESS_MODES[wrapV],
                magFilter: magLinear ? "linear" : "nearest",
                minFilter: minLinear ? "linear" : "nearest",
                mipmapFilter: mipmaps ? "linear" : "nearest",
                lodMaxClamp: mipmaps ? 32 : 0,
                maxAnisotropy: anisotropic ? MAX_ANISOTROPY : 1,
            });
            this.#samplers.set(key, sampler);
        }
        return sampler;
    }

    /** The buffers of `mesh`, uploaded on first use. */
    public geometry(mesh: BrioMesh): GpuGeometry {
        const geometry = this.#geometries.get(mesh);
        if (!geometry) return this.#uploadGeometry(mesh);
        if (geometry.version === mesh.version) return geometry;
        if (geometry.layoutVersion !== mesh.layoutVersion) {
            this.release(mesh);
            return this.#uploadGeometry(mesh);
        }
        this.#refresh(mesh, geometry, "positions", geometry.position, 3);
        this.#refresh(mesh, geometry, "normals", geometry.normal, 3);
        if (mesh.uvs2) this.#refreshUVs(mesh, geometry);
        else this.#refresh(mesh, geometry, "uvs", geometry.uv, 2);
        if (geometry.tangents) this.#refresh(mesh, geometry, "tangents", geometry.tangents, 4);
        if (geometry.colors) this.#refresh(mesh, geometry, "colors", geometry.colors, 4);
        geometry.version = mesh.version;
        return geometry;
    }

    /** Writes the vertices of one attribute that changed since the buffers were filled. */
    #refresh(
        mesh: BrioMesh,
        geometry: GpuGeometry,
        attribute: BrioMeshAttribute,
        buffer: GPUBuffer,
        size: number,
    ): void {
        const data = mesh[attribute];
        const range = this.#changedRange;
        if (!data || data.length < mesh.vertexCount * size) return;
        if (!mesh.changedSince(attribute, geometry.version, range)) return;
        const { start, end } = range;
        const { buffer: source, byteOffset } = data;
        const at = start * size * 4;
        const bytes = (end - start) * size * 4;
        this.#device.queue.writeBuffer(buffer, at, source, byteOffset + at, bytes);
    }

    /** Writes the vertices of which a texture coordinate changed, for a mesh that has two. */
    #refreshUVs(mesh: BrioMesh, geometry: GpuGeometry): void {
        const range = this.#changedRange;
        const updates = this.#uvUpdates;
        if (!updates.read(mesh, geometry.version, range)) return;
        const values = (range.end - range.start) * 4;
        const { data } = updates;
        this.#device.queue.writeBuffer(geometry.uv, range.start * 16, data, 0, values);
    }

    #uploadGeometry(mesh: BrioMesh): GpuGeometry {
        const count = mesh.vertexCount;
        // Every attribute of the shader needs a buffer: missing normals are (0, 1, 0) and missing UVs (0, 0), the
        // constant attribute values of WebGL2Backend
        let normals = mesh.normals;
        if (normals.length < count * 3) {
            normals = new Float32Array(count * 3);
            for (let i = 1; i < normals.length; i += 3) normals[i] = 1;
        }
        let { uvs } = mesh;
        if (mesh.uvs2) packUVs(mesh, 0, count, (uvs = new Float32Array(count * 4)));
        else if (uvs.length < count * 2) uvs = new Float32Array(count * 2);
        const skin = packSkin(mesh);
        const mutable = GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST;
        const geometry: GpuGeometry = {
            position: this.#buffer(mesh.positions, mutable),
            normal: this.#buffer(normals, mutable),
            uv: this.#buffer(uvs, mutable),
            skin: skin && this.#buffer(skin, GPUBufferUsage.VERTEX),
            tangents: mesh.tangents && this.#buffer(mesh.tangents, mutable),
            colors: mesh.colors && this.#buffer(mesh.colors, mutable),
            version: mesh.version,
            layoutVersion: mesh.layoutVersion,
            index: this.#buffer(mesh.indices, GPUBufferUsage.INDEX),
            indexFormat: mesh.indices instanceof Uint32Array ? "uint32" : "uint16",
            indexCount: mesh.indices.length,
            wire: undefined,
            wireCount: 0,
        };
        this.#geometries.set(mesh, geometry);
        this.#geometryFinalizer?.register(mesh, geometry, geometry);
        this.memory.set("geometries", geometry, geometryBytes(mesh));
        return geometry;
    }

    /** Builds the edge list of `geometry` on first use. */
    public ensureWireframe(geometry: GpuGeometry, mesh: BrioMesh): void {
        if (geometry.wire) return;
        const lines = wireframeIndices(mesh.indices);
        geometry.wire = this.#buffer(lines, GPUBufferUsage.INDEX);
        geometry.wireCount = lines.length;
        this.memory.set("geometries", geometry, geometryBytes(mesh) + lines.byteLength);
    }

    #buffer(data: Float32Array | Uint16Array | Uint32Array, usage: GPUBufferUsageFlags): GPUBuffer {
        // Sizes are multiples of 4 bytes: an odd number of 16-bit indices is padded
        const buffer = this.#device.createBuffer({
            size: Math.max(4, Math.ceil(data.byteLength / 4) * 4),
            usage,
            mappedAtCreation: true,
        });
        new Uint8Array(buffer.getMappedRange()).set(
            new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
        );
        buffer.unmap();
        return buffer;
    }

    /** The GPU copy of `instances`, uploaded again when its version changed. */
    public instances(instances: SubmittedInstances): GpuInstances {
        let copy = this.#instances.get(instances);
        const floats = instances.count * INSTANCE_FLOATS;
        if (!copy) {
            copy = { data: this.#vertexBuffer(floats), colors: undefined, version: -1 };
            this.#instances.set(instances, copy);
        }
        if (copy.version === instances.version) return copy;
        copy.version = instances.version;
        const queue = this.#device.queue;
        if (copy.data.size < floats * 4) {
            copy.data.destroy();
            copy.data = this.#vertexBuffer(floats);
        }
        queue.writeBuffer(copy.data, 0, instances.data, 0, floats);
        const colors = instances.colors;
        if (colors) {
            const colorFloats = instances.count * 3;
            if (!copy.colors || copy.colors.size < colorFloats * 4) {
                copy.colors?.destroy();
                copy.colors = this.#vertexBuffer(colorFloats);
            }
            queue.writeBuffer(copy.colors, 0, colors, 0, colorFloats);
        }
        return copy;
    }

    #vertexBuffer(floats: number): GPUBuffer {
        return this.#device.createBuffer({
            size: Math.max(4, floats * 4),
            usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
        });
    }

    /**
     * The image of `texture`, uploaded once with mipmaps, as sRGB or, when `linear`, as plain numbers; `undefined` while it
     * cannot be sampled.
     */
    public image(texture: BrioTexture, linear: boolean = false): GpuImage | undefined {
        const copies = linear ? this.#linearTextures : this.#textures;
        const cached = copies.get(texture);
        if (cached) return cached;
        const attachment = renderTargetAttachment(texture);
        if (attachment) return this.target(attachment.target)?.colors[attachment.index];
        const source =
            texture.bitmap ??
            (texture.isDecoded || (texture.element.complete && texture.element.naturalWidth > 0)
                ? texture.element
                : undefined);
        const { width, height } = texture;
        if (!source || width === 0 || height === 0 || this.#failedTextures.has(texture))
            return undefined;
        const limit = this.#device.limits.maxTextureDimension2D;
        if (width > limit || height > limit) {
            // Using it would invalidate every command of the frame, not only the draws of this material
            this.#failedTextures.add(texture);
            BrioConsole.report(
                "error",
                `BrioJS WebGPUBackend: texture '${texture.src}' is ${width}x${height}, the device allows ${limit}; it is not drawn.`,
            );
            return undefined;
        }
        const sampling = textureSampling(texture);
        const format = linear ? "rgba8unorm" : "rgba8unorm-srgb";
        const copy = this.upload(source, width, height, format, sampling.mipmaps, false);
        const image = this.#imageOf(copy, this.#samplerOf(sampling));
        copies.set(texture, image);
        this.memory.set("textures", copy, textureBytes(width, height, sampling.mipmaps));
        return image;
    }

    #imageOf(texture: GPUTexture, sampler: GPUSampler): GpuImage {
        return {
            texture,
            view: texture.createView(),
            sampler,
            group: undefined,
            groupBuffer: undefined,
        };
    }

    /**
     * Copies `source` into a texture, with its mip levels when asked.
     *
     * @param existing Texture of an earlier upload with the same size and levels, to write into instead of a new one
     */
    public upload(
        source: GPUCopyExternalImageSource,
        width: number,
        height: number,
        format: GPUTextureFormat,
        mipmaps: boolean,
        premultipliedAlpha: boolean,
        existing?: GPUTexture,
    ): GPUTexture {
        const levels = mipmaps ? Math.floor(Math.log2(Math.max(width, height))) + 1 : 1;
        const texture =
            existing ??
            this.#device.createTexture({
                size: [width, height],
                format,
                mipLevelCount: levels,
                usage:
                    GPUTextureUsage.TEXTURE_BINDING |
                    GPUTextureUsage.COPY_DST |
                    GPUTextureUsage.RENDER_ATTACHMENT,
            });
        this.#device.queue.copyExternalImageToTexture({ source }, { texture, premultipliedAlpha }, [
            width,
            height,
        ]);
        if (levels > 1) this.#generateMipmaps(texture, format, levels);
        return texture;
    }

    /** Draws each mip level from the one above it (WebGPU has no `generateMipmap()`). */
    #generateMipmaps(texture: GPUTexture, format: GPUTextureFormat, levels: number): void {
        const device = this.#device;
        let pipeline = this.#mipmapPipelines.get(format);
        if (!pipeline) {
            const module = (this.#mipmapModule ??= device.createShaderModule({
                code: MIPMAP_WGSL,
            }));
            pipeline = device.createRenderPipeline({
                layout: "auto",
                vertex: { module },
                fragment: { module, targets: [{ format }] },
            });
            this.#mipmapPipelines.set(format, pipeline);
        }
        const layout = pipeline.getBindGroupLayout(0);
        const sampler = this.sampler("linear", "clamp-to-edge", false);
        const encoder = device.createCommandEncoder();
        for (let level = 1; level < levels; level++) {
            const source = texture.createView({ baseMipLevel: level - 1, mipLevelCount: 1 });
            const pass = encoder.beginRenderPass({
                colorAttachments: [
                    {
                        view: texture.createView({ baseMipLevel: level, mipLevelCount: 1 }),
                        loadOp: "clear",
                        storeOp: "store",
                    },
                ],
            });
            pass.setPipeline(pipeline);
            pass.setBindGroup(
                0,
                device.createBindGroup({
                    layout,
                    entries: [
                        { binding: 0, resource: source },
                        { binding: 1, resource: sampler },
                    ],
                }),
            );
            pass.draw(3);
            pass.end();
        }
        device.queue.submit([encoder.finish()]);
    }

    /**
     * The attachments of `target`, allocated on first use and again after `resize()`; `undefined` when the device
     * cannot hold it, reported once.
     */
    public target(target: BrioRenderTarget): GpuTarget | undefined {
        const cached = this.#targets.get(target);
        if (cached && cached.version === target.version) return cached;
        if (this.#failedTargets.get(target) === target.version) return undefined;
        if (cached) this.release(target);
        const limits = this.#device.limits;
        const { width, height, version } = target;
        let problem: string | undefined;
        if (target.colors.length > limits.maxColorAttachments) {
            problem = `${target.colors.length} color attachments, the device allows ${limits.maxColorAttachments}`;
        } else if (Math.max(width, height) > limits.maxTextureDimension2D) {
            problem = `${width}x${height} pixels, the device allows ${limits.maxTextureDimension2D}`;
        }
        if (problem) {
            this.#failedTargets.set(target, version);
            BrioConsole.report(
                "error",
                `BrioJS WebGPUBackend: render target '${target.name}' cannot be used (${problem}); passes into it draw nothing.`,
            );
            return undefined;
        }
        const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
        const sampler = this.sampler(target.filter, "clamp-to-edge", false);
        const colors = target.colors.map((color) =>
            this.#imageOf(
                this.#device.createTexture({
                    size: [width, height],
                    format: COLOR_FORMATS[color],
                    usage,
                }),
                sampler,
            ),
        );
        const depth = target.depth
            ? this.#device.createTexture({ size: [width, height], format: DEPTH_FORMAT, usage })
            : undefined;
        const copy = { version, colors, depth, depthView: depth?.createView() };
        colors.forEach((image, i) => {
            const pixelBytes = target.colors[i] === "rgba16f" ? 8 : 4;
            this.memory.set(
                "textures",
                image.texture,
                textureBytes(width, height, false, pixelBytes),
            );
        });
        if (depth) this.memory.set("textures", depth, textureBytes(width, height, false));
        this.#targets.set(target, copy);
        return copy;
    }

    /** The textures of `environment`, uploaded on first use; `undefined` while its picture is not loaded. */
    public environment(environment: BrioEnvironment): GpuEnvironment | undefined {
        const cached = this.#environments.get(environment);
        const { data } = environment;
        if (cached || !data) return cached;
        const device = this.#device;
        const sampler = this.#samplerOf({
            magLinear: true,
            minLinear: true,
            mipmaps: false,
            anisotropic: false,
            wrapU: "repeat",
            wrapV: "clamp",
        });
        const upload = (pixels: Uint16Array, width: number, height: number): GpuImage => {
            const size = [width, height];
            const texture = device.createTexture({
                size,
                format: "rgba16float",
                usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
            });
            device.queue.writeTexture({ texture }, pixels, { bytesPerRow: width * 8 }, size);
            this.memory.set("textures", texture, textureBytes(width, height, false, 8));
            return this.#imageOf(texture, sampler);
        };
        const limit = device.limits.maxTextureDimension2D;
        const fits = data.skyWidth <= limit;
        if (!fits) {
            BrioConsole.report(
                "warn",
                `BrioJS WebGPUBackend: environment '${environment.name}' is ${data.skyWidth} pixels wide, and the device allows ${limit}: its sky is not drawn.`,
            );
        }
        const copy: GpuEnvironment = {
            light: upload(data.light, ENVIRONMENT_WIDTH, ENVIRONMENT_HEIGHT),
            sky: fits ? upload(data.sky, data.skyWidth, data.skyHeight) : undefined,
        };
        this.#environments.set(environment, copy);
        return copy;
    }

    /** Frees the GPU copy of `resource`. */
    public release(
        resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances | BrioEnvironment,
    ): void {
        // Duck-typed, so resources from another copy of the module are still recognized: only meshes have indices
        if ("intensity" in resource) {
            const copy = this.#environments.get(resource);
            if (copy) this.#destroy(copy.light.texture);
            if (copy?.sky) this.#destroy(copy.sky.texture);
            this.#environments.delete(resource);
        } else if (isRenderTarget(resource)) {
            const target = this.#targets.get(resource);
            for (const image of target?.colors ?? []) this.#destroy(image.texture);
            if (target?.depth) this.#destroy(target.depth);
            this.#targets.delete(resource);
        } else if ("mirroredStart" in resource) {
            const copy = this.#instances.get(resource);
            copy?.data.destroy();
            copy?.colors?.destroy();
            this.#instances.delete(resource);
        } else if ("indices" in resource) {
            const geometry = this.#geometries.get(resource);
            if (!geometry) return;
            this.#geometries.delete(resource);
            this.#geometryFinalizer?.unregister(geometry);
            this.#freeGeometry(geometry);
        } else {
            for (const copies of [this.#textures, this.#linearTextures]) {
                const image = copies.get(resource);
                if (image) this.#destroy(image.texture);
                copies.delete(resource);
            }
        }
    }

    #freeGeometry(geometry: GpuGeometry): void {
        geometry.position.destroy();
        geometry.normal.destroy();
        geometry.uv.destroy();
        geometry.skin?.destroy();
        geometry.tangents?.destroy();
        geometry.colors?.destroy();
        geometry.index.destroy();
        geometry.wire?.destroy();
        this.memory.remove("geometries", geometry);
    }

    #destroy(texture: GPUTexture): void {
        texture.destroy();
        this.memory.remove("textures", texture);
    }
}
