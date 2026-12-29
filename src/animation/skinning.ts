import type { BrioMesh } from "../assets/BrioMesh";
import { SKIN_FLOATS, type SubmittedSkin } from "../rendering/gpu/RenderSubmission";

/**
 * Bends the vertices of `mesh` with the joint matrices of `skin`, on the CPU: what the vertex shader of the WebGL2
 * backend computes, for the backends and measurements that need the vertices themselves. Normals are not normalized.
 *
 * @param mesh Mesh with `joints` and `weights`; without them, its vertices are copied
 * @param skin Joint matrices
 * @param positions Receives the bent positions, as long as `mesh.positions`
 * @param normals Receives the bent normals, as long as `mesh.normals`
 * @internal
 */
export function bendVertices(
    mesh: BrioMesh,
    skin: SubmittedSkin,
    positions: Float32Array,
    normals?: Float32Array,
): void {
    const p = mesh.positions;
    const n = mesh.normals;
    const { joints, weights } = mesh;
    if (!joints || !weights) {
        positions.set(p);
        normals?.set(n);
        return;
    }
    const m = skin.matrices;
    const count = p.length / 3;
    for (let v = 0; v < count; v++) {
        const i = v * 3;
        const x = p[i];
        const y = p[i + 1];
        const z = p[i + 2];
        const nx = normals ? n[i] : 0;
        const ny = normals ? n[i + 1] : 0;
        const nz = normals ? n[i + 2] : 0;
        for (let r = 0; r < 3; r++) {
            let position = 0;
            let normal = 0;
            for (let k = v * 4; k < v * 4 + 4; k++) {
                const weight = weights[k];
                if (weight <= 0) continue;
                const o = joints[k] * SKIN_FLOATS + r * 4;
                position += weight * (m[o] * x + m[o + 1] * y + m[o + 2] * z + m[o + 3]);
                normal += weight * (m[o] * nx + m[o + 1] * ny + m[o + 2] * nz);
            }
            positions[i + r] = position;
            if (normals) normals[i + r] = normal;
        }
    }
}
