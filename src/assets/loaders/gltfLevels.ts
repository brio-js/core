import { MAX_LOD_LEVELS } from "../BrioLOD";
import type { Mat4 } from "../../math/index";
import type { GLTFDocument } from "./GLBLoader";

/** Levels of detail that `MSFT_lod` gives a node. */
export interface GLTFNodeLevels {
    /** glTF meshes of the coarser levels, in order; the node itself draws the most detailed one. */
    readonly meshes: readonly number[];
    /** `MSFT_screencoverage`: smallest size on screen of each level, the node's own first; none without valid values. */
    readonly coverage: readonly number[] | undefined;
}

/** What `readGLTFLevels()` finds in a document. */
export interface GLTFLevels {
    /** Levels of each node that has usable ones, by node index. */
    readonly of: ReadonlyMap<number, GLTFNodeLevels>;
    /** Nodes that only stand for a coarser level of another one: never drawn on their own, even if a scene lists them. */
    readonly coarser: ReadonlySet<number>;
}

/** Property `key` of an untrusted value, or `undefined`. */
function property(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

/** The coverage values when there is one per level, decreasing and not negative. */
function readCoverage(value: unknown, levels: number): number[] | undefined {
    if (!Array.isArray(value) || value.length !== levels) return undefined;
    const sizes: number[] = [];
    for (const size of value as unknown[]) {
        if (typeof size !== "number" || !(size >= 0) || !(size < (sizes.at(-1) ?? Infinity))) {
            return undefined;
        }
        sizes.push(size);
    }
    return sizes;
}

/**
 * Reads the `MSFT_lod` extension of the nodes of a document (untrusted input). A `BrioLOD` swaps the mesh of one
 * object, so every level must be a node with a mesh, no children, and the transform and skin of the most detailed one;
 * otherwise the node keeps its own mesh at every size, with a warning. Levels of materials are not read.
 *
 * @param doc glTF document
 * @param matrixOf Local matrix of a node
 * @param warnings Receives what could not be used
 * @returns The levels, and the nodes they replace
 */
export function readGLTFLevels(
    doc: GLTFDocument,
    matrixOf: (node: NonNullable<GLTFDocument["nodes"]>[number]) => Mat4,
    warnings: string[],
): GLTFLevels {
    const of = new Map<number, GLTFNodeLevels>();
    const coarser = new Set<number>();
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i];
        const declared = property(node?.extensions?.MSFT_lod, "ids");
        if (!Array.isArray(declared) || declared.length === 0) continue;
        const ids = declared as unknown[];
        const meshes: number[] = [];
        let problem = node.children?.length ? "it has children" : "";
        if (typeof node.mesh !== "number") problem = "it has no mesh";
        const matrix = matrixOf(node);
        // More levels than a BrioLOD holds: the finest ones stay
        for (let k = 0; k < ids.length; k++) {
            const id = ids[k];
            const level = typeof id === "number" && id !== i ? nodes[id] : undefined;
            if (typeof id !== "number" || !level) {
                problem ||= `level ${k + 1} does not name another node`;
                continue;
            }
            coarser.add(id);
            if (typeof level.mesh !== "number") problem ||= `level ${k + 1} has no mesh`;
            else if (level.children?.length) problem ||= `level ${k + 1} has children`;
            else if (level.skin !== node.skin) problem ||= `level ${k + 1} has another skin`;
            else if (matrixOf(level).some((v, at) => Math.abs(v - matrix[at]) > 1e-5)) {
                problem ||= `level ${k + 1} has another transform`;
            } else if (meshes.length < MAX_LOD_LEVELS - 1) meshes.push(level.mesh);
        }
        if (problem) {
            warnings.push(
                `glTF node ${i}: its levels of detail (MSFT_lod) are ignored, because ${problem}.`,
            );
            continue;
        }
        const coverage = property(node.extras, "MSFT_screencoverage");
        of.set(i, {
            meshes,
            coverage: readCoverage(coverage, ids.length + 1)?.slice(0, meshes.length + 1),
        });
    }
    // A level that has levels of its own is only a level
    for (const index of coarser) of.delete(index);
    return { of, coarser };
}
