import type { BrioMesh } from "../../assets/BrioMesh";
import type { RenderMemory } from "../contracts/RenderBackend";

/** Kinds of GPU copies `GpuMemory` counts. */
type MemoryKind = "geometries" | "textures";

/**
 * Counts the GPU copies a backend holds, with an estimate of their size. An entry is known by the object that stands
 * for its GPU copy, held weakly, so counting keeps nothing alive.
 *
 * @internal
 */
export class GpuMemory implements RenderMemory {
    /** {@inheritDoc RenderMemory.geometries} */
    public geometries: number = 0;
    /** {@inheritDoc RenderMemory.textures} */
    public textures: number = 0;
    /** {@inheritDoc RenderMemory.bytes} */
    public bytes: number = 0;
    #sizes = new WeakMap<object, number>();

    /**
     * Counts a new GPU copy, or changes the size of one already counted.
     *
     * @param kind What it is
     * @param key Object that stands for the copy
     * @param bytes Its size
     */
    public set(kind: MemoryKind, key: object, bytes: number): void {
        const previous = this.#sizes.get(key);
        if (previous === undefined) this[kind]++;
        this.bytes += bytes - (previous ?? 0);
        this.#sizes.set(key, bytes);
    }

    /**
     * Stops counting a freed copy.
     *
     * @param kind What it was
     * @param key Object that stood for the copy
     */
    public remove(kind: MemoryKind, key: object): void {
        const bytes = this.#sizes.get(key);
        if (bytes === undefined) return;
        this.#sizes.delete(key);
        this[kind]--;
        this.bytes -= bytes;
    }

    /** Starts from zero (the device is gone, with everything on it). */
    public clear(): void {
        this.#sizes = new WeakMap();
        this.geometries = 0;
        this.textures = 0;
        this.bytes = 0;
    }
}

/**
 * Size of a texture on the GPU.
 *
 * @internal
 * @param width Width in pixels
 * @param height Height in pixels
 * @param mipmaps Whether it has every mip level, which adds a third
 * @param pixelBytes Bytes of one pixel
 */
export function textureBytes(
    width: number,
    height: number,
    mipmaps: boolean,
    pixelBytes: number = 4,
): number {
    const base = width * height * pixelBytes;
    return mipmaps ? Math.round((base * 4) / 3) : base;
}

/**
 * Size of the vertex and index data of `mesh`.
 *
 * @internal
 * @param mesh Mesh to measure
 */
export function geometryBytes(mesh: BrioMesh): number {
    return (
        mesh.positions.byteLength +
        mesh.normals.byteLength +
        mesh.uvs.byteLength +
        (mesh.joints?.byteLength ?? 0) +
        (mesh.weights?.byteLength ?? 0) +
        (mesh.colors?.byteLength ?? 0) +
        (mesh.uvs2?.byteLength ?? 0) +
        (mesh.tangents?.byteLength ?? 0) +
        mesh.indices.byteLength
    );
}
