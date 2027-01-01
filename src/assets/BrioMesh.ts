import { parseOBJGeometry } from "./loaders/objGeometry";
import { Vec3 } from "../math/vec3";
import { parseCanvasColor, srgbToLinear } from "../rendering/color";
import type { CSSColor } from "../tools/base_types";

/**
 * Another shape of a mesh, such as a smile or a closed eye: how far each vertex moves from where the mesh has it. An
 * object mixes the shapes of its mesh with `object.setMorph(name, weight)`.
 */
export interface BrioMorphTarget {
    /** Name used by `object.setMorph()`. */
    readonly name: string;
    /** Movement of each vertex at weight `1`: x, y and z. */
    readonly positions: Float32Array;
    /** Change of the normal of each vertex at weight `1`; without it the normals stay. */
    readonly normals?: Float32Array;
    /** Weight an instance of a model starts with (defaults to `0`). */
    readonly weight?: number;
}

/** Data of a `BrioMesh` that can change after it was drawn (see `markAttributeDirty()`). */
export type BrioMeshAttribute = "positions" | "normals" | "uvs" | "uvs2" | "tangents" | "colors";

/** Changes a mesh remembers: a GPU copy that missed more of them is written again in full. */
const REMEMBERED_CHANGES = 8;

/**
 * 3D geometric surface (`BrioMesh`) composed of contiguous `positions` (`Float32Array`),
 * `normals` (`Float32Array`), `uvs` (`Float32Array`), and triangle `indices` (`Uint16Array | Uint32Array`).
 * Includes built-in procedural generators (`createBox`, `createPlane`, `createSphere`, `createCylinder`, `createCapsule`,
 * `createTorus`) and a
 * zero-dependency Wavefront `.obj` parser (`fromOBJ`).
 *
 * @example
 * ```ts
 * const boxMesh = BrioMesh.createBox("mesh_crate", 2, 2, 2);
 * const customMesh = BrioMesh.fromOBJ("mesh_ship", objText);
 * ```
 */
export class BrioMesh {
    readonly #name: string;
    /** Interleaved or flat 3D vertex positions (`x, y, z` per vertex). */
    public readonly positions: Float32Array;
    /** 3D vertex normals (`nx, ny, nz` per vertex). */
    public readonly normals: Float32Array;
    /** 2D texture coordinates (`u, v` per vertex). */
    public readonly uvs: Float32Array;
    /** Triangle vertex indices (`3` indices per triangle). */
    public readonly indices: Uint16Array | Uint32Array;
    /**
     * Skinned meshes only: the four joints moving each vertex, as joint numbers of the `BrioSkin` it is drawn with
     * (`undefined` for a rigid mesh).
     */
    public readonly joints: Uint16Array | undefined;
    /** Skinned meshes only: the weight of each of the four joints; the weights of a vertex add up to `1`. */
    public readonly weights: Float32Array | undefined;
    #colors: Float32Array | undefined;
    #uvs2: Float32Array | undefined;
    #tangents: Float32Array | undefined;
    #version: number = 0;
    #layoutVersion: number = 0;
    /** The last calls of `markAttributeDirty()`: what changed in each, and its version, first vertex and end. */
    readonly #changed: (BrioMeshAttribute | undefined)[] = new Array<undefined>(REMEMBERED_CHANGES);
    /** Three integers per change. Fields of an object would be boxed in every call. */
    readonly #changes = new Int32Array(REMEMBERED_CHANGES * 3);
    #morphTargets: readonly BrioMorphTarget[] = [];

    /**
     * Creates a new `BrioMesh` instance from typed geometry buffers.
     *
     * @param name Unique mesh identifier
     * @param positions Flat `[x, y, z, ...]` vertex buffer
     * @param normals Flat `[nx, ny, nz, ...]` normal buffer
     * @param uvs Flat `[u, v, ...]` UV buffer
     * @param indices Triangle index buffer (`Uint16Array` or `Uint32Array`)
     * @param joints Four joint numbers per vertex, for a skinned mesh (needs `weights`)
     * @param weights Four weights per vertex, for a skinned mesh (needs `joints`)
     * @throws {RangeError} When `joints` and `weights` do not both hold four values per vertex
     */
    constructor(
        name: string,
        positions: Float32Array,
        normals: Float32Array,
        uvs: Float32Array,
        indices: Uint16Array | Uint32Array,
        joints?: Uint16Array,
        weights?: Float32Array,
    ) {
        if (joints || weights) {
            const expected = (positions.length / 3) * 4;
            if (joints?.length !== expected || weights?.length !== expected) {
                throw new RangeError(
                    `BrioMesh '${name}': skinning needs ${expected} joints and weights, got ${joints?.length ?? 0} and ${weights?.length ?? 0}.`,
                );
            }
        }
        this.joints = joints;
        this.weights = weights;
        this.#name = name;
        this.positions = positions;
        this.normals = normals;
        this.uvs = uvs;
        this.indices = indices;
    }

    /** Unique identifier of the mesh. */
    public get name(): string {
        return this.#name;
    }

    /** Number of vertices in the mesh (`positions.length / 3`). */
    public get vertexCount(): number {
        return Math.floor(this.positions.length / 3);
    }

    /** Number of triangles in the mesh (`indices.length / 3`). */
    public get triangleCount(): number {
        return Math.floor(this.indices.length / 3);
    }

    /**
     * Color of each vertex as linear red, green, blue and alpha from `0` to `1`, or `undefined`. It multiplies the color of
     * the material and is blended across each triangle. Set it with `setColors()`; after changing values in place, call
     * `markAttributeDirty("colors")`.
     */
    public get colors(): Float32Array | undefined {
        return this.#colors;
    }

    /**
     * Gives each vertex a color, which multiplies the color of the material: painted terrain, baked light, or a gradient
     * without a texture. `Canvas2DBackend` ignores them.
     *
     * @param colors A CSS color per vertex (`"#rrggbb"`, `"#rgb"` or `"rgb()"` / `"rgba()"`), or four linear values per
     * vertex in an array that the mesh keeps; `undefined` removes the colors
     * @returns This mesh
     * @throws {RangeError} When there is not one color per vertex
     * @throws {TypeError} When a CSS color cannot be read
     * @example
     * ```ts
     * const sky = BrioMesh.createPlane("mesh_sky", 40, 20);
     * sky.setColors(["#f6b73c", "#f6b73c", "#1b2a4a", "#1b2a4a"]); // near side, far side
     * ```
     */
    public setColors(colors: Float32Array | readonly CSSColor[] | undefined): this {
        const given = colors instanceof Float32Array ? colors.length / 4 : colors?.length;
        if (given !== undefined && given !== this.vertexCount) {
            throw new RangeError(
                `BrioMesh '${this.#name}': ${this.vertexCount} vertices need as many colors, got ${given}.`,
            );
        }
        const had = this.#colors !== undefined;
        this.#colors =
            colors === undefined || colors instanceof Float32Array ? colors : linearColors(colors);
        // Buffers are made for the attributes a mesh has
        if (had !== (this.#colors !== undefined)) this.#layoutVersion++;
        this.markAttributeDirty("colors");
        return this;
    }

    /**
     * Second texture coordinates (`u, v` per vertex), or `undefined`: a layout without overlaps for baked light or occlusion,
     * beside `uvs`, which may repeat. The maps in `material.uvs2Maps` read them, and a `BrioShader` as `UV2`. Set them with
     * `setUVs2()`; after changing values in place, call `markAttributeDirty("uvs2")`.
     */
    public get uvs2(): Float32Array | undefined {
        return this.#uvs2;
    }

    /**
     * Gives the mesh its second texture coordinates.
     *
     * @param uvs2 Two values per vertex in an array that the mesh keeps; `undefined` removes them
     * @returns This mesh
     * @throws {RangeError} When there are not two values per vertex
     * @example
     * ```ts
     * room.setUVs2(unwrapped);
     * walls.occlusionMap = bakedOcclusion;
     * walls.uvs2Maps = ["occlusionMap"];
     * ```
     */
    public setUVs2(uvs2: Float32Array | undefined): this {
        this.#checkSize("texture coordinates", uvs2, 2);
        const had = this.#uvs2 !== undefined;
        this.#uvs2 = uvs2;
        if (had !== (uvs2 !== undefined)) this.#layoutVersion++;
        return this.markAttributeDirty("uvs2");
    }

    /**
     * Direction in which `u` grows on the surface at each vertex, or `undefined`: x, y, z, and `1` or `-1` for the side of the
     * third axis, as in glTF. With them a `normalMap` uses the frame it was baked in; without them the frame comes from the
     * pixels, which shows the triangles of smooth, coarse meshes. Set them with `setTangents()` or `computeTangents()`; after
     * changing values in place, call `markAttributeDirty("tangents")`.
     */
    public get tangents(): Float32Array | undefined {
        return this.#tangents;
    }

    /**
     * Gives the mesh its tangents, such as those of the program that baked its normal map.
     *
     * @param tangents Four values per vertex in an array that the mesh keeps; `undefined` removes them
     * @returns This mesh
     * @throws {RangeError} When there are not four values per vertex
     */
    public setTangents(tangents: Float32Array | undefined): this {
        this.#checkSize("tangents", tangents, 4);
        const had = this.#tangents !== undefined;
        this.#tangents = tangents;
        if (had !== (tangents !== undefined)) this.#layoutVersion++;
        return this.markAttributeDirty("tangents");
    }

    #checkSize(what: string, data: Float32Array | undefined, size: number): void {
        if (!data || data.length === this.vertexCount * size) return;
        throw new RangeError(
            `BrioMesh '${this.#name}': ${this.vertexCount} vertices need ${this.vertexCount * size} values of ${what}, got ${data.length}.`,
        );
    }

    /** Other shapes of this mesh that its objects can mix (`object.setMorph()`), empty for most meshes. */
    public get morphTargets(): readonly BrioMorphTarget[] {
        return this.#morphTargets;
    }

    /**
     * Gives the mesh its morph targets; glTF models bring theirs. The arrays are kept, not copied, and must not change
     * afterwards.
     *
     * @param targets Targets with a movement for every vertex, whose names differ
     * @returns This mesh
     * @throws {RangeError} When a target does not have three values per vertex, or a name repeats
     * @example
     * ```ts
     * const puffed = BrioMesh.createSphere("shape_puffed", 1.4);
     * const ball = BrioMesh.createSphere("mesh_ball", 1);
     * ball.setMorphTargets([ball.morphTargetTo("puff", puffed)]);
     * fish.setMorph("puff", 0.5); // half way, on the object that draws "mesh_ball"
     * ```
     */
    public setMorphTargets(targets: readonly BrioMorphTarget[]): this {
        const size = this.positions.length;
        const names = new Set<string>();
        for (const { name, positions, normals } of targets) {
            if (positions.length !== size || (normals && normals.length !== size)) {
                throw new RangeError(
                    `BrioMesh '${this.#name}': the morph target '${name}' needs ${size} values, got ${positions.length}${normals ? ` and ${normals.length}` : ""}.`,
                );
            }
            if (names.has(name)) {
                throw new RangeError(
                    `BrioMesh '${this.#name}': two morph targets are called '${name}'.`,
                );
            }
            names.add(name);
        }
        this.#morphTargets = targets.slice();
        return this;
    }

    /**
     * Makes the morph target that turns this mesh into another one with the same vertices, such as a copy whose
     * `positions` were changed.
     *
     * @param name Name of the target
     * @param shape Mesh with the shape at weight `1`
     * @throws {RangeError} When the meshes have different numbers of vertices
     */
    public morphTargetTo(name: string, shape: BrioMesh): BrioMorphTarget {
        if (shape.vertexCount !== this.vertexCount) {
            throw new RangeError(
                `BrioMesh '${this.#name}': the shape '${shape.name}' has ${shape.vertexCount} vertices, not ${this.vertexCount}.`,
            );
        }
        const from = (to: Float32Array, base: Float32Array): Float32Array =>
            to.map((value, i) => value - base[i]);
        return {
            name,
            positions: from(shape.positions, this.positions),
            normals: from(shape.normals, this.normals),
        };
    }

    /**
     * Counts the changes of the vertices: `markAttributeDirty()`, `setColors()`, `setUVs2()` and `setTangents()` add one.
     * Whoever holds a copy of the mesh compares it.
     */
    public get version(): number {
        return this.#version;
    }

    /**
     * Counts the changes of the set of attributes (such as colors added or removed), after which buffers are made again.
     *
     * @internal
     */
    public get layoutVersion(): number {
        return this.#layoutVersion;
    }

    /**
     * Tells the renderer that values of `positions`, `normals`, or another array of vertices were changed in place, so the next
     * draw shows them: water, cloth, deformed ground. Only the marked vertices are sent to the GPU. The number of vertices and the
     * triangles cannot change. Colliders made from the mesh keep the shape they had.
     *
     * @param attribute Array that changed
     * @param start First changed vertex (defaults to `0`)
     * @param count Changed vertices (defaults to all from `start` on)
     * @returns This mesh
     * @example
     * ```ts
     * for (let v = 0; v < water.vertexCount; v++) {
     *     water.positions[v * 3 + 1] = Math.sin(time + water.positions[v * 3]) * 0.2;
     * }
     * water.markAttributeDirty("positions").computeNormals();
     * ```
     */
    public markAttributeDirty(
        attribute: BrioMeshAttribute,
        start: number = 0,
        count: number = Infinity,
    ): this {
        const from = Math.max(0, Math.floor(start));
        const to = Math.min(this.vertexCount, Math.ceil(from + count));
        if (!(to > from)) return this;
        const version = ++this.#version;
        const slot = version % REMEMBERED_CHANGES;
        this.#changed[slot] = attribute;
        this.#changes[slot * 3] = version;
        this.#changes[slot * 3 + 1] = from;
        this.#changes[slot * 3 + 2] = to;
        return this;
    }

    /**
     * Vertices of `attribute` that changed after `version`.
     *
     * @internal
     * @param attribute Array to look at
     * @param version `version` of the mesh when the copy was made
     * @param out Receives the first changed vertex and the one after the last
     * @returns Whether there are any
     */
    public changedSince(
        attribute: BrioMeshAttribute,
        version: number,
        out: { start: number; end: number },
    ): boolean {
        if (this.#version === version) return false;
        out.start = 0;
        out.end = this.vertexCount;
        if (this.#version - version > REMEMBERED_CHANGES) return true;
        const changes = this.#changes;
        let start = out.end;
        let end = 0;
        for (let i = 0; i < REMEMBERED_CHANGES; i++) {
            if (this.#changed[i] !== attribute || changes[i * 3] <= version) continue;
            if (changes[i * 3 + 1] < start) start = changes[i * 3 + 1];
            if (changes[i * 3 + 2] > end) end = changes[i * 3 + 2];
        }
        out.start = start;
        out.end = end;
        return end > start;
    }

    /**
     * Makes the normals again from the triangles, after the positions changed. Vertices shared by triangles become smooth;
     * split vertices, like the corners of `createBox()`, keep hard edges. Marks the normals as changed.
     *
     * @returns This mesh
     */
    public computeNormals(): this {
        const { positions: p, normals: n, indices } = this;
        if (n.length < p.length) return this;
        n.fill(0);
        for (let i = 0; i + 2 < indices.length; i += 3) {
            const a = indices[i] * 3;
            const b = indices[i + 1] * 3;
            const c = indices[i + 2] * 3;
            const abx = p[b] - p[a];
            const aby = p[b + 1] - p[a + 1];
            const abz = p[b + 2] - p[a + 2];
            const acx = p[c] - p[a];
            const acy = p[c + 1] - p[a + 1];
            const acz = p[c + 2] - p[a + 2];
            // Not normalized: its length is twice the area, so large triangles count more
            const x = aby * acz - abz * acy;
            const y = abz * acx - abx * acz;
            const z = abx * acy - aby * acx;
            for (let corner = 0; corner < 3; corner++) {
                const at = corner === 0 ? a : corner === 1 ? b : c;
                n[at] += x;
                n[at + 1] += y;
                n[at + 2] += z;
            }
        }
        for (let i = 0; i < p.length; i += 3) {
            const length = Math.hypot(n[i], n[i + 1], n[i + 2]);
            if (length > 0) {
                n[i] /= length;
                n[i + 1] /= length;
                n[i + 2] /= length;
            } else n[i + 1] = 1;
        }
        return this.markAttributeDirty("normals");
    }

    /**
     * Makes the tangents from the positions, the normals and `uvs`, for a mesh with a `normalMap` that brings none. Vertices
     * where the texture is mirrored must be split, as modeling programs do: one that both sides share gets the average.
     *
     * @returns This mesh
     * @example
     * ```ts
     * const ball = BrioMesh.createSphere("mesh_ball", 1, 16).computeTangents();
     * ```
     */
    public computeTangents(): this {
        const { positions: p, normals: n, uvs, indices, vertexCount } = this;
        const out = this.#tangents ?? new Float32Array(vertexCount * 4);
        out.fill(0);
        if (uvs.length < vertexCount * 2 || n.length < p.length) return this.setTangents(out);
        // Where v falls, which is up in the image
        const up = new Float32Array(vertexCount * 3);
        for (let i = 0; i + 2 < indices.length; i += 3) {
            const a = indices[i];
            const b = indices[i + 1];
            const c = indices[i + 2];
            const u1 = uvs[b * 2] - uvs[a * 2];
            const v1 = uvs[b * 2 + 1] - uvs[a * 2 + 1];
            const u2 = uvs[c * 2] - uvs[a * 2];
            const v2 = uvs[c * 2 + 1] - uvs[a * 2 + 1];
            // Only its sign: divided by the area in the texture, a small patch of it would outweigh its neighbors
            const side = Math.sign(u1 * v2 - u2 * v1);
            if (side === 0) continue;
            for (let axis = 0; axis < 3; axis++) {
                const e1 = (p[b * 3 + axis] - p[a * 3 + axis]) * side;
                const e2 = (p[c * 3 + axis] - p[a * 3 + axis]) * side;
                const along = e1 * v2 - e2 * v1;
                const rise = e1 * u2 - e2 * u1;
                out[a * 4 + axis] += along;
                out[b * 4 + axis] += along;
                out[c * 4 + axis] += along;
                up[a * 3 + axis] += rise;
                up[b * 3 + axis] += rise;
                up[c * 3 + axis] += rise;
            }
        }
        for (let v = 0; v < vertexCount; v++) {
            const t = v * 4;
            const nx = n[v * 3];
            const ny = n[v * 3 + 1];
            const nz = n[v * 3 + 2];
            const lean = nx * out[t] + ny * out[t + 1] + nz * out[t + 2];
            let x = out[t] - nx * lean;
            let y = out[t + 1] - ny * lean;
            let z = out[t + 2] - nz * lean;
            let length = Math.hypot(x, y, z);
            if (length < 1e-12) {
                // No texture here, or it has one point: any direction along the surface
                const flat = Math.abs(nx) > 0.9;
                x = (flat ? 0 : 1) - nx * (flat ? ny : nx);
                y = (flat ? 1 : 0) - ny * (flat ? ny : nx);
                z = -nz * (flat ? ny : nx);
                length = Math.hypot(x, y, z) || 1;
            }
            x /= length;
            y /= length;
            z /= length;
            out[t] = x;
            out[t + 1] = y;
            out[t + 2] = z;
            const rise =
                (ny * z - nz * y) * up[v * 3] +
                (nz * x - nx * z) * up[v * 3 + 1] +
                (nx * y - ny * x) * up[v * 3 + 2];
            out[t + 3] = rise < 0 ? -1 : 1;
        }
        return this.setTangents(out);
    }

    /**
     * Gives this mesh the optional attributes of another one with the same vertices: `colors`, `uvs2` and `tangents`.
     *
     * @internal
     */
    public shareAttributes(source: BrioMesh): this {
        if (this.#colors !== source.colors) this.setColors(source.colors);
        if (this.#uvs2 !== source.uvs2) this.setUVs2(source.uvs2);
        if (this.#tangents !== source.tangents) this.setTangents(source.tangents);
        return this;
    }

    /**
     * Generates a 3D box (cuboid) mesh centered at the origin `(0, 0, 0)` with dimensions `width x height x depth`.
     *
     * @param name Unique mesh identifier
     * @param width Box width along X (defaults to `1`)
     * @param height Box height along Y (defaults to `1`)
     * @param depth Box depth along Z (defaults to `1`)
     * @returns Generated `BrioMesh` with 24 vertices and 12 triangles (36 indices)
     * @example
     * ```ts
     * const cube = BrioMesh.createBox("mesh_cube", 2, 2, 2);
     * ```
     */
    public static createBox(
        name: string,
        width: number = 1,
        height: number = 1,
        depth: number = 1,
    ): BrioMesh {
        const hx = width * 0.5;
        const hy = height * 0.5;
        const hz = depth * 0.5;

        // 6 faces * 4 vertices = 24 vertices
        const positions = new Float32Array([
            // Front (+Z)
            -hx,
            -hy,
            hz,
            hx,
            -hy,
            hz,
            hx,
            hy,
            hz,
            -hx,
            hy,
            hz,
            // Back (-Z)
            hx,
            -hy,
            -hz,
            -hx,
            -hy,
            -hz,
            -hx,
            hy,
            -hz,
            hx,
            hy,
            -hz,
            // Top (+Y)
            -hx,
            hy,
            hz,
            hx,
            hy,
            hz,
            hx,
            hy,
            -hz,
            -hx,
            hy,
            -hz,
            // Bottom (-Y)
            -hx,
            -hy,
            -hz,
            hx,
            -hy,
            -hz,
            hx,
            -hy,
            hz,
            -hx,
            -hy,
            hz,
            // Right (+X)
            hx,
            -hy,
            hz,
            hx,
            -hy,
            -hz,
            hx,
            hy,
            -hz,
            hx,
            hy,
            hz,
            // Left (-X)
            -hx,
            -hy,
            -hz,
            -hx,
            -hy,
            hz,
            -hx,
            hy,
            hz,
            -hx,
            hy,
            -hz,
        ]);

        const normals = new Float32Array([
            // Front
            0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1,
            // Back
            0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1,
            // Top
            0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0,
            // Bottom
            0, -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0,
            // Right
            1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0,
            // Left
            -1, 0, 0, -1, 0, 0, -1, 0, 0, -1, 0, 0,
        ]);

        const uvs = new Float32Array([
            0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1,
            1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1,
        ]);

        const indices = new Uint16Array(36);
        for (let face = 0; face < 6; face++) {
            const vOffset = face * 4;
            const iOffset = face * 6;
            indices[iOffset] = vOffset;
            indices[iOffset + 1] = vOffset + 1;
            indices[iOffset + 2] = vOffset + 2;
            indices[iOffset + 3] = vOffset;
            indices[iOffset + 4] = vOffset + 2;
            indices[iOffset + 5] = vOffset + 3;
        }

        return new BrioMesh(name, positions, normals, uvs, indices);
    }

    /**
     * Generates a horizontal XZ plane mesh centered at the origin `(0, 0, 0)`, facing +Y.
     * Subdividing large planes (`segmentsX` / `segmentsZ`) keeps the Canvas2D fallback's depth sort (Painter's
     * Algorithm) correct for objects standing on them.
     *
     * @param name Unique mesh identifier
     * @param width Plane width along X (defaults to `10`)
     * @param depth Plane depth along Z (defaults to `10`)
     * @param segmentsX Subdivisions along X (defaults to `1`)
     * @param segmentsZ Subdivisions along Z (defaults to `segmentsX`)
     * @returns Generated `BrioMesh` with `(segmentsX + 1) * (segmentsZ + 1)` vertices
     * @example
     * ```ts
     * const ground = BrioMesh.createPlane("mesh_ground", 50, 50, 10);
     * ```
     */
    public static createPlane(
        name: string,
        width: number = 10,
        depth: number = 10,
        segmentsX: number = 1,
        segmentsZ: number = segmentsX,
    ): BrioMesh {
        const sx = Math.max(1, Math.floor(segmentsX));
        const sz = Math.max(1, Math.floor(segmentsZ));
        const vertexCount = (sx + 1) * (sz + 1);
        const positions = new Float32Array(vertexCount * 3);
        const normals = new Float32Array(vertexCount * 3);
        const uvs = new Float32Array(vertexCount * 2);
        const indices =
            vertexCount > 65535 ? new Uint32Array(sx * sz * 6) : new Uint16Array(sx * sz * 6);

        // Rows run from +Z (near, v = 0) to -Z (far, v = 1), columns from -X to +X
        for (let iz = 0, v = 0; iz <= sz; iz++) {
            for (let ix = 0; ix <= sx; ix++, v++) {
                const u = ix / sx;
                const t = iz / sz;
                positions[v * 3] = (u - 0.5) * width;
                positions[v * 3 + 2] = (0.5 - t) * depth;
                normals[v * 3 + 1] = 1;
                uvs[v * 2] = u;
                uvs[v * 2 + 1] = t;
            }
        }
        for (let iz = 0, o = 0; iz < sz; iz++) {
            for (let ix = 0; ix < sx; ix++) {
                const a = iz * (sx + 1) + ix;
                const b = a + 1;
                const c = a + sx + 2;
                const d = a + sx + 1;
                // Counter-clockwise seen from +Y
                indices[o++] = a;
                indices[o++] = b;
                indices[o++] = c;
                indices[o++] = a;
                indices[o++] = c;
                indices[o++] = d;
            }
        }
        return new BrioMesh(name, positions, normals, uvs, indices);
    }

    /**
     * Generates a UV sphere mesh centered at the origin `(0, 0, 0)`.
     *
     * @param name Unique mesh identifier
     * @param radius Sphere radius (defaults to `1`)
     * @param segments Number of latitude/longitude subdivisions (defaults to `12`)
     * @returns Generated `BrioMesh`
     * @example
     * ```ts
     * const ball = BrioMesh.createSphere("mesh_ball", 1.5, 16);
     * ```
     */
    public static createSphere(name: string, radius: number = 1, segments: number = 12): BrioMesh {
        const rings = Math.max(3, Math.floor(segments));
        const sectors = Math.max(3, Math.floor(segments));

        const posList: number[] = [];
        const normList: number[] = [];
        const uvList: number[] = [];
        const idxList: number[] = [];

        for (let r = 0; r <= rings; r++) {
            const v = r / rings;
            const phi = v * Math.PI;
            const sinPhi = Math.sin(phi);
            const cosPhi = Math.cos(phi);

            for (let s = 0; s <= sectors; s++) {
                const u = s / sectors;
                const theta = u * Math.PI * 2;
                const nx = Math.cos(theta) * sinPhi;
                const ny = cosPhi;
                const nz = Math.sin(theta) * sinPhi;

                posList.push(nx * radius, ny * radius, nz * radius);
                normList.push(nx, ny, nz);
                uvList.push(u, v);
            }
        }

        for (let r = 0; r < rings; r++) {
            for (let s = 0; s < sectors; s++) {
                const first = r * (sectors + 1) + s;
                const second = first + sectors + 1;
                // Counter-clockwise seen from outside (front faces under backface culling)
                idxList.push(first, first + 1, second);
                idxList.push(second, first + 1, second + 1);
            }
        }

        return new BrioMesh(
            name,
            new Float32Array(posList),
            new Float32Array(normList),
            new Float32Array(uvList),
            new Uint16Array(idxList),
        );
    }

    /**
     * Generates a cylinder (or truncated cone / cone) mesh centered at the origin `(0, 0, 0)` along the Y axis.
     * The side has smooth normals (tilted for cones) and a UV seam; each cap is a separate flat-shaded fan.
     *
     * @param name Unique mesh identifier
     * @param radiusTop Radius at `y = height / 2` (defaults to `0.5`; `0` makes a cone)
     * @param radiusBottom Radius at `y = -height / 2` (defaults to `0.5`)
     * @param height Height along Y (defaults to `1`)
     * @param radialSegments Subdivisions around the axis (defaults to `16`, minimum `3`)
     * @param capped Whether to close the top and bottom with caps (defaults to `true`)
     * @returns Generated `BrioMesh`
     * @example
     * ```ts
     * const pillar = BrioMesh.createCylinder("mesh_pillar", 0.4, 0.4, 3, 24);
     * const cone = BrioMesh.createCylinder("mesh_cone", 0, 0.5, 1);
     * ```
     */
    public static createCylinder(
        name: string,
        radiusTop: number = 0.5,
        radiusBottom: number = 0.5,
        height: number = 1,
        radialSegments: number = 16,
        capped: boolean = true,
    ): BrioMesh {
        const segments = Math.max(3, Math.floor(radialSegments));
        const rt = Math.max(0, radiusTop);
        const rb = Math.max(0, radiusBottom);
        const halfH = height * 0.5;
        const posList: number[] = [];
        const normList: number[] = [];
        const uvList: number[] = [];
        const idxList: number[] = [];

        // Side normal: perpendicular to the slanted edge, so cones shade correctly
        const slope = height !== 0 ? (rb - rt) / height : 0;
        const normalScale = 1 / Math.hypot(1, slope);

        for (let s = 0; s <= segments; s++) {
            const u = s / segments;
            const theta = u * Math.PI * 2;
            const sin = Math.sin(theta);
            const cos = Math.cos(theta);
            // Top vertex, then bottom vertex of this column
            posList.push(rt * sin, halfH, rt * cos, rb * sin, -halfH, rb * cos);
            const nx = sin * normalScale;
            const ny = slope * normalScale;
            const nz = cos * normalScale;
            normList.push(nx, ny, nz, nx, ny, nz);
            uvList.push(u, 0, u, 1);
        }
        for (let s = 0; s < segments; s++) {
            const top = s * 2;
            const bottom = top + 1;
            const nextTop = top + 2;
            const nextBottom = top + 3;
            // Counter-clockwise seen from outside
            idxList.push(top, bottom, nextTop);
            idxList.push(nextTop, bottom, nextBottom);
        }

        if (capped) {
            const addCap = (top: boolean): void => {
                const radius = top ? rt : rb;
                if (radius <= 0) return;
                const y = top ? halfH : -halfH;
                const ny = top ? 1 : -1;
                const center = posList.length / 3;
                posList.push(0, y, 0);
                normList.push(0, ny, 0);
                uvList.push(0.5, 0.5);
                for (let s = 0; s <= segments; s++) {
                    const theta = (s / segments) * Math.PI * 2;
                    const sin = Math.sin(theta);
                    const cos = Math.cos(theta);
                    posList.push(radius * sin, y, radius * cos);
                    normList.push(0, ny, 0);
                    uvList.push(0.5 + sin * 0.5, 0.5 - cos * 0.5 * ny);
                }
                for (let s = 0; s < segments; s++) {
                    const a = center + 1 + s;
                    const b = a + 1;
                    // Increasing theta turns counter-clockwise seen from +Y: keep that order on top, reverse below
                    if (top) idxList.push(center, a, b);
                    else idxList.push(center, b, a);
                }
            };
            addCap(true);
            addCap(false);
        }

        const vertexCount = posList.length / 3;
        return new BrioMesh(
            name,
            new Float32Array(posList),
            new Float32Array(normList),
            new Float32Array(uvList),
            vertexCount > 65535 ? new Uint32Array(idxList) : new Uint16Array(idxList),
        );
    }

    /**
     * Generates a capsule centered at the origin `(0, 0, 0)` along the Y axis: a cylinder closed by two half spheres. Its
     * measures are those of the `"capsule"` collider, whose height goes from end to end.
     *
     * @param name Unique mesh identifier
     * @param radius Radius of the cylinder and of both ends (defaults to `0.5`)
     * @param height Height from end to end (defaults to `2`, at least `2 * radius`)
     * @param radialSegments Subdivisions around the axis (defaults to `16`, minimum `3`)
     * @param capSegments Subdivisions of each end from the pole to the cylinder (defaults to `6`, minimum `1`)
     * @returns Generated `BrioMesh`
     * @example
     * ```ts
     * const body = BrioMesh.createCapsule("mesh_body", 0.4, 1.8);
     * ```
     */
    public static createCapsule(
        name: string,
        radius: number = 0.5,
        height: number = 2,
        radialSegments: number = 16,
        capSegments: number = 6,
    ): BrioMesh {
        const r = Math.max(0, radius);
        const half = Math.max(0, height * 0.5 - r);
        const caps = Math.max(1, Math.floor(capSegments));
        const arc = (Math.PI / 2) * r;
        const length = arc * 2 + half * 2 || 1;
        // Rows from the top pole to the bottom one; the row of the equator is there twice, at both ends of the cylinder
        return latticeMesh(name, caps * 2 + 1, Math.max(3, Math.floor(radialSegments)), (v, u) => {
            const bottom = v > caps;
            const angle = ((bottom ? v - 1 : v) / caps) * (Math.PI / 2);
            const theta = u * Math.PI * 2;
            const ring = Math.sin(angle);
            const ny = Math.cos(angle);
            const nx = ring * Math.sin(theta);
            const nz = ring * Math.cos(theta);
            const y = ny * r + (bottom ? -half : half);
            return [nx * r, y, nz * r, nx, ny, nz, (angle * r + (bottom ? half * 2 : 0)) / length];
        });
    }

    /**
     * Generates a ring (torus) centered at the origin `(0, 0, 0)`, lying flat around the Y axis.
     *
     * @param name Unique mesh identifier
     * @param radius Distance from the center to the middle of the tube (defaults to `1`)
     * @param tube Radius of the tube (defaults to `0.4`)
     * @param radialSegments Subdivisions around the ring (defaults to `32`, minimum `3`)
     * @param tubeSegments Subdivisions around the tube (defaults to `16`, minimum `3`)
     * @returns Generated `BrioMesh`
     * @example
     * ```ts
     * const ring = BrioMesh.createTorus("mesh_ring", 0.5, 0.08);
     * ```
     */
    public static createTorus(
        name: string,
        radius: number = 1,
        tube: number = 0.4,
        radialSegments: number = 32,
        tubeSegments: number = 16,
    ): BrioMesh {
        const around = Math.max(3, Math.floor(tubeSegments));
        return latticeMesh(name, around, Math.max(3, Math.floor(radialSegments)), (v, u) => {
            // From the top of the tube outward, down and back
            const angle = (v / around) * Math.PI * 2;
            const theta = u * Math.PI * 2;
            const out = Math.sin(angle);
            const ny = Math.cos(angle);
            const nx = out * Math.sin(theta);
            const nz = out * Math.cos(theta);
            const ring = radius + out * tube;
            const x = Math.sin(theta) * ring;
            return [x, ny * tube, Math.cos(theta) * ring, nx, ny, nz, v / around];
        });
    }

    /**
     * Parses a Wavefront `.obj` ASCII string into a single `BrioMesh` (supports `v`, `vt`, `vn`, and polygon
     * `f` faces; `o`/`g`/`usemtl` are ignored, so every face lands in one mesh). It shares its parser with
     * `OBJLoader`, so `ModelLoaderLimits` apply, files without `vn` get flat normals, and meshes above 65535
     * vertices use `Uint32Array` indices. Use `OBJLoader` or `BrioModel` for multi-mesh files with materials.
     *
     * @param name Unique mesh identifier
     * @param objSource Raw `.obj` file text content
     * @returns Parsed `BrioMesh`
     * @throws {BrioModelLimitError} When the text or the decoded geometry exceeds `ModelLoaderLimits`
     * @example
     * ```ts
     * const mesh = BrioMesh.fromOBJ("mesh_pyramid", objFileContent);
     * ```
     */
    public static fromOBJ(name: string, objSource: string): BrioMesh {
        const [geometry] = parseOBJGeometry(objSource, { split: false });
        return new BrioMesh(
            name,
            geometry.positions,
            geometry.normals,
            geometry.uvs,
            geometry.indices,
        );
    }

    /**
     * Computes the axis-aligned bounding box (AABB) enclosing all vertex positions in this mesh, in the mesh's own
     * (local) coordinates. Every call scans the positions and allocates a new result.
     *
     * @returns New object with the `min` and `max` corners, the `size` (`max - min`) and the `center`; all zero for
     * a mesh without positions
     * @example
     * ```ts
     * const bbox = mesh.computeBoundingBox();
     * console.log(bbox.size.x, bbox.size.y, bbox.size.z);
     * ```
     */
    public computeBoundingBox(): { min: Vec3; max: Vec3; size: Vec3; center: Vec3 } {
        const positions = this.positions;
        if (positions.length === 0) {
            return {
                min: { x: 0, y: 0, z: 0 },
                max: { x: 0, y: 0, z: 0 },
                size: { x: 0, y: 0, z: 0 },
                center: { x: 0, y: 0, z: 0 },
            };
        }

        let minX = positions[0];
        let minY = positions[1];
        let minZ = positions[2];
        let maxX = minX;
        let maxY = minY;
        let maxZ = minZ;

        for (let i = 3; i < positions.length; i += 3) {
            const x = positions[i];
            const y = positions[i + 1];
            const z = positions[i + 2];

            if (x < minX) minX = x;
            if (y < minY) minY = y;
            if (z < minZ) minZ = z;

            if (x > maxX) maxX = x;
            if (y > maxY) maxY = y;
            if (z > maxZ) maxZ = z;
        }

        return {
            min: { x: minX, y: minY, z: minZ },
            max: { x: maxX, y: maxY, z: maxZ },
            size: { x: maxX - minX, y: maxY - minY, z: maxZ - minZ },
            center: {
                x: (minX + maxX) * 0.5,
                y: (minY + maxY) * 0.5,
                z: (minZ + maxZ) * 0.5,
            },
        };
    }

    static #emptyInstance?: BrioMesh;

    /**
     * Returns a cached empty fallback `BrioMesh` instance.
     *
     * @returns The shared `"empty_mesh"` instance, without vertices or indices
     */
    public static getEmptyInstance(): BrioMesh {
        if (!BrioMesh.#emptyInstance) {
            BrioMesh.#emptyInstance = new BrioMesh(
                "empty_mesh",
                new Float32Array(0),
                new Float32Array(0),
                new Float32Array(0),
                new Uint16Array(0),
            );
        }
        return BrioMesh.#emptyInstance;
    }
}

/** CSS colors as linear RGBA values. */
function linearColors(colors: readonly CSSColor[]): Float32Array {
    const out = new Float32Array(colors.length * 4);
    colors.forEach((color, i) => {
        const channels = parseCanvasColor(color);
        if (!channels) {
            throw new TypeError(
                `'${color}' is not a vertex color. Use "#rrggbb", "#rgb", "rgb()" or "rgba()".`,
            );
        }
        for (let c = 0; c < 3; c++) out[i * 4 + c] = srgbToLinear(channels[c] / 255);
        out[i * 4 + 3] = channels[3];
    });
    return out;
}

/**
 * A closed surface of `rows` by `columns` cells around the Y axis, whose seam has its own vertices.
 *
 * @param vertexAt Position, normal and V coordinate of the vertex of row `v` at `u`, from `0` to `1` around the axis
 */
function latticeMesh(
    name: string,
    rows: number,
    columns: number,
    vertexAt: (v: number, u: number) => readonly number[],
): BrioMesh {
    const count = (rows + 1) * (columns + 1);
    const positions = new Float32Array(count * 3);
    const normals = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    const cells = rows * columns * 6;
    const indices = count > 65535 ? new Uint32Array(cells) : new Uint16Array(cells);
    let vertex = 0;
    let index = 0;
    for (let v = 0; v <= rows; v++) {
        for (let c = 0; c <= columns; c++, vertex++) {
            const [x, y, z, nx, ny, nz, down] = vertexAt(v, c / columns);
            positions.set([x, y, z], vertex * 3);
            normals.set([nx, ny, nz], vertex * 3);
            uvs.set([c / columns, down], vertex * 2);
            if (v === rows || c === columns) continue;
            const below = vertex + columns + 1;
            // Counter-clockwise seen from outside
            indices.set([vertex, below, vertex + 1, vertex + 1, below, below + 1], index);
            index += 6;
        }
    }
    return new BrioMesh(name, positions, normals, uvs, indices);
}
