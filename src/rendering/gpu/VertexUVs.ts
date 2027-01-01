import type { BrioMesh } from "../../assets/BrioMesh";

/** Vertices from `start` up to `end`, without it. @internal */
export interface VertexRange {
    start: number;
    end: number;
}

/**
 * Writes both texture coordinates of some vertices of `mesh` side by side, four values per vertex. They share one vertex
 * attribute, because the other attributes of the shaders take the remaining ones that a device must have.
 *
 * @internal
 * @param mesh Mesh with `uvs2`
 * @param start First vertex
 * @param end Vertex after the last
 * @param out Receives the values from its start on
 */
export function packUVs(mesh: BrioMesh, start: number, end: number, out: Float32Array): void {
    const { uvs, uvs2 } = mesh;
    const first = uvs.length >= mesh.vertexCount * 2;
    for (let v = start, o = 0; v < end; v++, o += 4) {
        out[o] = first ? uvs[v * 2] : 0;
        out[o + 1] = first ? uvs[v * 2 + 1] : 0;
        out[o + 2] = uvs2 ? uvs2[v * 2] : 0;
        out[o + 3] = uvs2 ? uvs2[v * 2 + 1] : 0;
    }
}

/** Changed texture coordinates of meshes that have two, packed for the GPU. @internal */
export class UVUpdates {
    /** Values of the vertices of the last `read()`, four per vertex. */
    public data = new Float32Array(0);
    readonly #second: VertexRange = { start: 0, end: 0 };

    /**
     * Packs the vertices of which one of the two changed after `version`.
     *
     * @param mesh Mesh with `uvs2`
     * @param version `mesh.version` of the copy to bring up to date
     * @param out Receives the vertices
     * @returns Whether there are any
     */
    public read(mesh: BrioMesh, version: number, out: VertexRange): boolean {
        const second = this.#second;
        const first = mesh.changedSince("uvs", version, out);
        if (mesh.changedSince("uvs2", version, second)) {
            if (!first || second.start < out.start) out.start = second.start;
            if (!first || second.end > out.end) out.end = second.end;
        } else if (!first) return false;
        const size = (out.end - out.start) * 4;
        if (this.data.length < size) this.data = new Float32Array(size);
        packUVs(mesh, out.start, out.end, this.data);
        return true;
    }
}
