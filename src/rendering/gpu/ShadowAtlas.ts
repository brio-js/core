import { Matrix4, type Mat4 } from "../../math/index";
import {
    MAX_SHADOW_VIEWS,
    PUNCTUAL_SHADOW_FLOATS,
    PUNCTUAL_SPOT,
    type LightingEnvironment,
} from "../lighting";
import type { DrawItem, DrawQueue } from "./DrawQueue";
import { FEATURE_PREMULTIPLIED_MAP } from "./MaterialFeatures";

/** Largest width and height of the shadow atlas in texels. */
export const MAX_SHADOW_ATLAS = 4096;
/** Smallest tile; the places of all tiles are multiples of it. */
const MIN_TILE = 64;
/** Texels around the picture of a point or spot light, which the filter of the pixels at its border reads. */
const TILE_MARGIN = 2;
/** How much the cascades follow the logarithmic split and not the uniform one (Zhang et al., parallel-split shadow maps). */
const SPLIT_WEIGHT = 0.5;

/** Floats of the `BrioShadows` uniform block: a header, then the matrices, rectangles and offsets of every view. */
export const SHADOW_BLOCK_FLOATS = 4 + MAX_SHADOW_VIEWS * (16 + 4 + 4);
const RECTS_AT = 4 + MAX_SHADOW_VIEWS * 16;
const OFFSETS_AT = RECTS_AT + MAX_SHADOW_VIEWS * 4;

/** Vertical part of a direction from which on Z is up in its view, and not Y. */
const STEEP = 0.99;

/** Numbers that say what a tile shows: two sums over its casters, and how many they are. */
const KEY_NUMBERS = 3;

/** Directions of the six views of a point light, in the order of the shaders: +X, -X, +Y, -Y, +Z, -Z. */
const FACES = [
    { x: 1, y: 0, z: 0 },
    { x: -1, y: 0, z: 0 },
    { x: 0, y: 1, z: 0 },
    { x: 0, y: -1, z: 0 },
    { x: 0, y: 0, z: 1 },
    { x: 0, y: 0, z: -1 },
] as const;

/**
 * The shadow maps of a pass, as tiles of one depth texture, without any graphics API: which lights have tiles and where,
 * the matrix of each tile, the casters inside it, and whether what it shows has changed since it was drawn. A tile whose
 * casters and light stay the same is kept, so a static scene draws no shadows after its first frame.
 *
 * A light that is alone, directional and without cascades has the whole texture, and its shaders read one matrix and a few
 * numbers (`packParameters()`). Every other case is `multiple`: the shaders read `block`.
 *
 * @internal
 */
export class ShadowAtlas {
    /** Index of the shadow-casting directional light, `-1` when none casts. */
    public light: number = -1;
    /** Tiles in use. */
    public viewCount: number = 0;
    /** Width and height of the texture in texels. */
    public size: number = 0;
    /** Whether the shaders need `block`. */
    public multiple: boolean = false;
    /** Point the box of a single directional light is centered on (the camera target). */
    public readonly center = { x: 0, y: 0, z: 0 };
    /** World to light clip space of each tile, written by `fit()`. */
    public readonly matrices: readonly Mat4[] = Array.from({ length: MAX_SHADOW_VIEWS }, () =>
        Matrix4.create(),
    );
    /** Left, top and width of each tile in texels. */
    public readonly tiles = new Int32Array(MAX_SHADOW_VIEWS * 3);
    /** Values of the `BrioShadows` uniform block. */
    public readonly block = new Float32Array(SHADOW_BLOCK_FLOATS);
    /** `1` for each tile that `plan()` found out of date. */
    public readonly stale = new Uint8Array(MAX_SHADOW_VIEWS);
    /** Casters of the tile given to `select()`. */
    public readonly selected: DrawItem[] = [];

    /** Size, distance, resolution, bias, normal bias, strength, cascades, range, automatic updates, requests. */
    readonly #settings = new Float32Array(10);
    readonly #direction = new Float32Array(3);
    /** Point and spot lights with tiles: what `PUNCTUAL_SHADOW_FLOATS` describes. */
    readonly #punctual = new Float32Array(MAX_SHADOW_VIEWS * PUNCTUAL_SHADOW_FLOATS);
    readonly #positions = new Float32Array(MAX_SHADOW_VIEWS * 3);
    readonly #directions = new Float32Array(MAX_SHADOW_VIEWS * 4);
    #punctualCount: number = 0;

    /** What each tile was drawn with: its key, its matrix and the request of its light. */
    readonly #keys = new Int32Array(MAX_SHADOW_VIEWS * KEY_NUMBERS);
    readonly #drawn = new Uint8Array(MAX_SHADOW_VIEWS);
    readonly #drawnMatrices = new Float32Array(MAX_SHADOW_VIEWS * 16);
    readonly #drawnRequests = new Float32Array(MAX_SHADOW_VIEWS);
    /** Whether a tile is kept as it is, because its light only updates on request. */
    readonly #frozen = new Uint8Array(MAX_SHADOW_VIEWS);

    readonly #planes = new Float64Array(MAX_SHADOW_VIEWS * 24);
    readonly #casters: DrawItem[] = [];
    #casterCount: number = 0;
    #hashes = new Int32Array(0);
    /** `1` for a caster whose shape may change without a sign: a shader bends it, or a picture drawn by the game cuts it. */
    #restless = new Uint8Array(0);
    readonly #key = new Int32Array(KEY_NUMBERS);

    readonly #sizes = new Int32Array(MAX_SHADOW_VIEWS);
    readonly #view = Matrix4.create();
    readonly #projection = Matrix4.create();
    readonly #inverse = Matrix4.create();
    readonly #eye = { x: 0, y: 0, z: 0 };
    readonly #at = { x: 0, y: 0, z: 0 };
    readonly #up = { x: 0, y: 1, z: 0 };
    /** The four edges of the view of the camera, from its near to its far plane. */
    readonly #edges = new Float64Array(24);
    /**
     * Box of one directional map: its center, half of its width and its depth. In an array, because numbers that are
     * passed as arguments are allocated.
     */
    readonly #box = new Float64Array(5);

    /** Reads the lights of `environment` that cast shadows and gives them tiles. */
    public configure(environment: LightingEnvironment): void {
        this.light = environment.shadowLight;
        this.#direction.set(environment.shadowDirection);
        this.#settings.set(environment.shadowSettings);
        const cascades = this.light < 0 ? 0 : this.#settings[6];
        const punctual = environment.punctualShadowCount;
        this.#punctualCount = punctual;
        this.#punctual.set(environment.punctualShadows);
        const sizes = this.#sizes;
        let count = 0;
        for (let i = 0; i < cascades; i++) sizes[count++] = this.#settings[2];
        for (let i = 0; i < punctual; i++) {
            const o = i * PUNCTUAL_SHADOW_FLOATS;
            const from = this.#punctual[o] * 4;
            for (let k = 0; k < 3; k++)
                this.#positions[i * 3 + k] = environment.punctualPositions[from + k];
            for (let k = 0; k < 4; k++)
                this.#directions[i * 4 + k] = environment.punctualDirections[from + k];
            const views = environment.punctualColors[from + 3] === PUNCTUAL_SPOT ? 1 : 6;
            for (let k = 0; k < views; k++) sizes[count++] = this.#punctual[o + 2];
        }
        this.viewCount = count;
        this.multiple = punctual > 0 || cascades > 1;
        this.#place();
    }

    /** Forgets what the texture holds: it was made again. */
    public invalidate(): void {
        this.#drawn.fill(0);
    }

    /** Texels of all tiles together. */
    #area(): number {
        let sum = 0;
        for (let v = 0; v < this.viewCount; v++) sum += this.#sizes[v] * this.#sizes[v];
        return sum;
    }

    /**
     * Gives each tile its place. Widths are powers of two and are placed from the largest to the smallest along a Z-order
     * curve, which leaves no gaps; the largest are halved until all of them fit.
     */
    #place(): void {
        const sizes = this.#sizes;
        const count = this.viewCount;
        let side = 0;
        if (count === 1 && !this.multiple) {
            side = Math.min(sizes[0], MAX_SHADOW_ATLAS);
            sizes[0] = side;
        } else if (count > 0) {
            let largest = 0;
            for (let v = 0; v < count; v++) {
                const exponent = Math.floor(Math.log2(Math.min(sizes[v], MAX_SHADOW_ATLAS)));
                sizes[v] = Math.max(MIN_TILE, 2 ** exponent);
                if (sizes[v] > largest) largest = sizes[v];
            }
            while (this.#area() > MAX_SHADOW_ATLAS * MAX_SHADOW_ATLAS) {
                for (let v = 0; v < count; v++) if (sizes[v] === largest) sizes[v] /= 2;
                largest /= 2;
            }
            side = largest;
            while (side * side < this.#area()) side *= 2;
        }
        const tiles = this.tiles;
        let moved = side !== this.size;
        let cursor = 0;
        for (let size = side; size >= Math.min(side, MIN_TILE) && size > 0; size = size >> 1) {
            for (let v = 0; v < count; v++) {
                if (sizes[v] !== size) continue;
                let x = 0;
                let y = 0;
                for (let bit = 0; bit < 7; bit++) {
                    x |= ((cursor >> (bit * 2)) & 1) << bit;
                    y |= ((cursor >> (bit * 2 + 1)) & 1) << bit;
                }
                cursor += Math.max(1, (size / MIN_TILE) ** 2);
                x *= MIN_TILE;
                y *= MIN_TILE;
                const o = v * 3;
                if (tiles[o] !== x || tiles[o + 1] !== y || tiles[o + 2] !== size) moved = true;
                tiles[o] = x;
                tiles[o + 1] = y;
                tiles[o + 2] = size;
            }
        }
        this.size = side;
        if (moved) this.#drawn.fill(0);
    }

    /**
     * Computes the matrix of every tile for a pass and writes `block`. Directional maps follow the camera and snap to whole
     * texels in light space, so shadow edges do not shimmer when it moves.
     *
     * @param viewProjection Array that holds the view-projection matrix of the pass
     * @param at Offset of the matrix in it
     * @param zeroToOne Whether clip depth runs from `0` to `1` and the first row of a texture is its top one (WebGPU), and
     *     not from `-1` and its bottom one (WebGL)
     */
    public fit(viewProjection: Float32Array, at: number, zeroToOne: boolean): void {
        const { block } = this;
        const settings = this.#settings;
        const box = this.#box;
        const cascades = this.light < 0 ? 0 : settings[6];
        block[0] = this.light;
        block[1] = cascades;
        block[2] = this.size > 0 ? 1 / this.size : 0;
        let v = 0;
        if (cascades === 1) {
            if (!this.#freeze(0, settings[8], settings[9])) {
                box[0] = this.center.x;
                box[1] = this.center.y;
                box[2] = this.center.z;
                box[3] = settings[0];
                box[4] = settings[1];
                this.#fitBox(0, zeroToOne);
            }
            v = 1;
        } else if (cascades > 1) {
            const near = this.#readEdges(viewProjection, at, zeroToOne);
            const first = Math.max(near, settings[7] * 0.005);
            let from = near;
            for (; v < cascades; v++) {
                const part = (v + 1) / cascades;
                const logarithmic = first * (settings[7] / first) ** part;
                const uniform = first + (settings[7] - first) * part;
                const to = uniform + (logarithmic - uniform) * SPLIT_WEIGHT;
                if (!this.#freeze(v, settings[8], settings[9])) {
                    this.#readSlice(near, from, to);
                    box[4] = settings[1] + box[3] * 2;
                    this.#fitBox(v, zeroToOne);
                }
                from = to;
            }
        }
        for (let i = 0; i < this.#punctualCount; i++) v = this.#fitPunctual(i, v, zeroToOne);
        for (let k = 0; k < v; k++) {
            this.#packView(k, zeroToOne);
            this.#readPlanes(k, zeroToOne);
        }
    }

    /**
     * Writes the numbers that the shaders of a single directional light read: bias, normal bias, size of a texel, index of
     * the light, strength.
     */
    public packParameters(out: Float32Array, at: number): void {
        const settings = this.#settings;
        out[at] = settings[3];
        out[at + 1] = settings[4];
        out[at + 2] = 1 / Math.max(1, this.size);
        out[at + 3] = this.light;
        out[at + 4] = settings[5];
    }

    /** Marks the tiles that no longer show the casters of `collect()` from where `fit()` placed them (`stale`). */
    public plan(): void {
        const { stale } = this;
        const key = this.#key;
        const keys = this.#keys;
        const drawnMatrices = this.#drawnMatrices;
        for (let v = 0; v < this.viewCount; v++) {
            stale[v] = 0;
            if (this.#frozen[v]) continue;
            key.fill(0);
            let same = this.#drawn[v] === 1;
            for (let i = 0; i < this.#casterCount; i++) {
                if (!this.#reaches(v, this.#casters[i].sphere)) continue;
                if (this.#restless[i] === 1) same = false;
                // Sums, so that the order of the draws, which follows the camera, does not matter
                key[0] += this.#hashes[i * 2];
                key[1] += this.#hashes[i * 2 + 1];
                key[2]++;
            }
            const matrix = this.matrices[v];
            for (let k = 0; same && k < KEY_NUMBERS; k++)
                same = keys[v * KEY_NUMBERS + k] === key[k];
            for (let k = 0; same && k < 16; k++) same = drawnMatrices[v * 16 + k] === matrix[k];
            if (same) continue;
            stale[v] = 1;
            keys.set(key, v * KEY_NUMBERS);
            drawnMatrices.set(matrix, v * 16);
            this.#drawn[v] = 1;
        }
    }

    /**
     * Puts the casters that reach tile `v` into `selected`, in the order of the queue, so that their runs still merge.
     *
     * @returns How many they are
     */
    public select(v: number): number {
        let count = 0;
        for (let i = 0; i < this.#casterCount; i++) {
            const item = this.#casters[i];
            if (this.#reaches(v, item.sphere)) this.selected[count++] = item;
        }
        return count;
    }

    /** Whether tile `v` keeps what it shows until its light asks for an update. */
    #freeze(v: number, automatic: number, request: number): boolean {
        if (this.#drawnRequests[v] !== request) this.#drawn[v] = 0;
        this.#drawnRequests[v] = request;
        const frozen = automatic === 0 && this.#drawn[v] === 1;
        this.#frozen[v] = frozen ? 1 : 0;
        return frozen;
    }

    /**
     * Orthographic view along the directional light of what is in `#box`. The product of its projection and view matrices,
     * written out: this runs for every cascade of every pass, and numbers passed to functions or kept in objects would be
     * allocated.
     */
    #fitBox(v: number, zeroToOne: boolean): void {
        const box = this.#box;
        const half = box[3];
        const depth = box[4];
        const d = this.#direction;
        const length = Math.sqrt(d[0] * d[0] + d[1] * d[1] + d[2] * d[2]) || 1;
        // Axes of the view: Z toward the light, X to the right and Y up
        const zx = -d[0] / length;
        const zy = -d[1] / length;
        const zz = -d[2] / length;
        const steep = Math.abs(zy) > STEEP;
        let xx = steep ? -zy : zz;
        let xy = steep ? zx : 0;
        let xz = steep ? 0 : -zx;
        const across = Math.sqrt(xx * xx + xy * xy + xz * xz) || 1;
        xx /= across;
        xy /= across;
        xz /= across;
        const yx = zy * xz - zz * xy;
        const yy = zz * xx - zx * xz;
        const yz = zx * xy - zy * xx;
        const texel = (half * 2) / this.tiles[v * 3 + 2];
        // The center, on whole texels
        const atX = Math.round((xx * box[0] + xy * box[1] + xz * box[2]) / texel) * texel;
        const atY = Math.round((yx * box[0] + yy * box[1] + yz * box[2]) / texel) * texel;
        const atZ = zx * box[0] + zy * box[1] + zz * box[2];
        const deep = zeroToOne ? -1 / depth : -2 / depth;
        const matrix = this.matrices[v];
        matrix[0] = xx / half;
        matrix[4] = xy / half;
        matrix[8] = xz / half;
        matrix[12] = -atX / half;
        matrix[1] = yx / half;
        matrix[5] = yy / half;
        matrix[9] = yz / half;
        matrix[13] = -atY / half;
        matrix[2] = zx * deep;
        matrix[6] = zy * deep;
        matrix[10] = zz * deep;
        // The center is in the middle of the depth
        matrix[14] = -atZ * deep + (zeroToOne ? 0.5 : 0);
        matrix[3] = matrix[7] = matrix[11] = 0;
        matrix[15] = 1;
        const settings = this.#settings;
        const o = OFFSETS_AT + v * 4;
        // The same distance in the world, whatever the depth of the box
        this.block[o] = (settings[3] * settings[1]) / depth;
        this.block[o + 1] = Math.max(settings[4], texel * 1.5);
        this.block[o + 2] = settings[5];
        this.block[o + 3] = 0;
    }

    /** Perspective views of point or spot light `i`, from tile `v` on; returns the tile after them. */
    #fitPunctual(i: number, v: number, zeroToOne: boolean): number {
        const punctual = this.#punctual;
        const o = i * PUNCTUAL_SHADOW_FLOATS;
        const spot = punctual[o + 8] === 1;
        const far = punctual[o + 1];
        const near = Math.max(0.05, far * 0.002);
        const views = spot ? 1 : 6;
        const eye = this.#eye;
        const at = this.#at;
        const directions = this.#directions;
        for (let k = 0; k < views; k++, v++) {
            if (this.#freeze(v, punctual[o + 6], punctual[o + 7])) continue;
            eye.x = this.#positions[i * 3];
            eye.y = this.#positions[i * 3 + 1];
            eye.z = this.#positions[i * 3 + 2];
            const size = this.tiles[v * 3 + 2];
            // Cones wider than this would spend their texels on the last degrees
            const angle = spot ? Math.min(Math.acos(directions[i * 4 + 3]), 1.35) : Math.PI / 4;
            const slope = Math.tan(angle) * (size / (size - TILE_MARGIN * 2));
            at.x = eye.x + (spot ? directions[i * 4] : FACES[k].x);
            at.y = eye.y + (spot ? directions[i * 4 + 1] : FACES[k].y);
            at.z = eye.z + (spot ? directions[i * 4 + 2] : FACES[k].z);
            const view = this.#lookAt(eye, at, at.y - eye.y);
            const projection = this.#projection;
            const fov = Math.atan(slope) * 2;
            if (zeroToOne) Matrix4.perspectiveZO(projection, fov, 1, near, far);
            else Matrix4.perspective(projection, fov, 1, near, far);
            Matrix4.multiply(this.matrices[v], projection, view);
            const out = OFFSETS_AT + v * 4;
            // Depth is not linear here: the surface moves toward the light instead
            this.block[out] = punctual[o + 3] * far;
            this.block[out + 1] = punctual[o + 4];
            this.block[out + 2] = punctual[o + 5];
            this.block[out + 3] = (slope * 2 * 1.5) / size;
        }
        return v;
    }

    /** View matrix from `eye` to `at`; `vertical` is the part of the direction along Y. */
    #lookAt(
        eye: { x: number; y: number; z: number },
        at: { x: number; y: number; z: number },
        vertical: number,
    ): Mat4 {
        const steep = Math.abs(vertical) > STEEP;
        this.#up.y = steep ? 0 : 1;
        this.#up.z = steep ? 1 : 0;
        return Matrix4.lookAt(this.#view, eye, at, this.#up);
    }

    /**
     * Writes the corners of the near and far planes of the camera into `#edges`, with `#at` as scratch.
     *
     * @returns Distance from the camera to its near plane (`0` for an orthographic one)
     */
    #readEdges(viewProjection: Float32Array, at: number, zeroToOne: boolean): number {
        const matrix = this.#projection;
        for (let i = 0; i < 16; i++) matrix[i] = viewProjection[at + i];
        const m = Matrix4.invert(this.#inverse, matrix);
        const edges = this.#edges;
        for (let corner = 0; corner < 8; corner++) {
            const x = corner & 1 ? 1 : -1;
            const y = corner & 2 ? 1 : -1;
            const z = corner & 4 ? 1 : zeroToOne ? 0 : -1;
            const w = m[3] * x + m[7] * y + m[11] * z + m[15];
            for (let axis = 0; axis < 3; axis++) {
                edges[corner * 3 + axis] =
                    (m[axis] * x + m[4 + axis] * y + m[8 + axis] * z + m[12 + axis]) / w;
            }
        }
        // Clip space `w` is the distance along the view for a perspective camera, and always 1 for an orthographic one
        const perspective = Math.abs(matrix[3]) + Math.abs(matrix[7]) + Math.abs(matrix[11]) > 1e-6;
        if (!perspective) return 0;
        return Math.max(
            0,
            matrix[3] * edges[0] + matrix[7] * edges[1] + matrix[11] * edges[2] + matrix[15],
        );
    }

    /**
     * Sphere around the part of the view from one distance to another, into `#box`; `near` is the one of the near
     * plane. A sphere, because its size does not change when the camera turns, and with it the size of a texel.
     */
    #readSlice(near: number, from: number, to: number): void {
        const edges = this.#edges;
        const slice = this.#box;
        // Distance between the planes: the middle of one to the middle of the other
        let length = 0;
        for (let axis = 0; axis < 3; axis++) {
            let difference = 0;
            for (let c = 0; c < 4; c++)
                difference += edges[(c + 4) * 3 + axis] - edges[c * 3 + axis];
            length += (difference / 4) ** 2;
        }
        length = Math.sqrt(length);
        const a = (from - near) / length;
        const b = Math.min(1, (to - near) / length);
        slice[0] = slice[1] = slice[2] = 0;
        for (let c = 0; c < 4; c++) {
            for (let axis = 0; axis < 3; axis++) {
                const start = edges[c * 3 + axis];
                const along = edges[(c + 4) * 3 + axis] - start;
                slice[axis] += (start * 2 + along * (a + b)) / 8;
            }
        }
        let radius = 0;
        for (let c = 0; c < 4; c++) {
            for (let end = 0; end < 2; end++) {
                let squared = 0;
                for (let axis = 0; axis < 3; axis++) {
                    const start = edges[c * 3 + axis];
                    const along = edges[(c + 4) * 3 + axis] - start;
                    squared += (start + along * (end ? b : a) - slice[axis]) ** 2;
                }
                radius = Math.max(radius, squared);
            }
        }
        // Rounded up, so that the rounding errors of a moving camera do not change it
        slice[3] = Math.max(0.5, Math.ceil(Math.sqrt(radius) * 16) / 16);
    }

    /** Writes the matrix from the world to the texture, and the part of the texture that tile `v` may read. */
    #packView(v: number, zeroToOne: boolean): void {
        const { block, tiles } = this;
        const clip = this.matrices[v];
        const side = Math.max(1, this.size);
        const size = tiles[v * 3 + 2];
        const scale = size / (side * 2);
        const left = tiles[v * 3] / side;
        const top = tiles[v * 3 + 1] / side;
        const o = 4 + v * 16;
        for (let c = 0; c < 16; c += 4) {
            const w = clip[c + 3];
            block[o + c] = clip[c] * scale + w * (left + scale);
            block[o + c + 1] = clip[c + 1] * (zeroToOne ? -scale : scale) + w * (top + scale);
            block[o + c + 2] = zeroToOne ? clip[c + 2] : clip[c + 2] * 0.5 + w * 0.5;
            block[o + c + 3] = w;
        }
        const r = RECTS_AT + v * 4;
        block[r] = left + 0.5 / side;
        block[r + 1] = top + 0.5 / side;
        block[r + 2] = left + (size - 0.5) / side;
        block[r + 3] = top + (size - 0.5) / side;
    }

    /** Planes around what tile `v` shows, for the casters. */
    #readPlanes(v: number, zeroToOne: boolean): void {
        const m = this.matrices[v];
        const planes = this.#planes;
        for (let p = 0; p < 6; p++) {
            const row = p >> 1;
            const sign = p & 1 ? -1 : 1;
            const o = v * 24 + p * 4;
            // With depth from 0, the near plane is the row of the depth alone
            const w = p === 4 && zeroToOne ? 0 : 1;
            let length = 0;
            for (let k = 0; k < 4; k++) {
                planes[o + k] = m[k * 4 + 3] * w + m[k * 4 + row] * sign;
                if (k < 3) length += planes[o + k] * planes[o + k];
            }
            length = Math.sqrt(length) || 1;
            for (let k = 0; k < 4; k++) planes[o + k] /= length;
        }
    }

    /** Whether the sphere (center, radius) reaches what tile `v` shows; a negative radius always does. */
    #reaches(v: number, sphere: Float64Array): boolean {
        const radius = sphere[3];
        if (radius < 0) return true;
        const planes = this.#planes;
        for (let o = v * 24; o < v * 24 + 24; o += 4) {
            const distance =
                planes[o] * sphere[0] +
                planes[o + 1] * sphere[1] +
                planes[o + 2] * sphere[2] +
                planes[o + 3];
            if (distance < -radius) return false;
        }
        return true;
    }

    /**
     * Lists the casters of the pass, with two numbers each that change when the caster does.
     *
     * @param queue Sorted draws of the pass
     * @returns Whether there are any: without them the tiles are left alone, and the pass draws no shadows
     */
    public collect(queue: DrawQueue): boolean {
        const { opaque, opaqueCount } = queue.list;
        const casters = this.#casters;
        let count = 0;
        if (this.#hashes.length < opaqueCount * 2) {
            this.#hashes = new Int32Array(Math.max(64, opaqueCount * 4));
            this.#restless = new Uint8Array(this.#hashes.length >> 1);
        }
        const hashes = this.#hashes;
        for (let i = 0; i < opaqueCount; i++) {
            const item = opaque[i];
            if (!item.castsShadow || item.material.wireframe) continue;
            casters[count] = item;
            let a = Math.imul(queue.meshId(item.mesh), 0x9e3779b1) ^ item.mesh.version;
            let b = item.material.doubleSided ? 7 : 13;
            const world = item.worldBits;
            for (let k = 0; k < 16; k++) {
                a = Math.imul(a ^ world[k], 0x01000193);
                b = Math.imul((b << 5) ^ (b >>> 27) ^ world[k], 0x5bd1e995);
            }
            a = Math.imul(a ^ item.poseId, 0x01000193) ^ item.poseVersion;
            b = Math.imul(b ^ item.poseVersion, 0x5bd1e995) ^ item.poseId;
            const { castFeatures, material } = item;
            if (castFeatures !== 0) {
                const look = ((material.alphaCutoff / material.opacity) * 0x3fffffff) | 0;
                a = Math.imul(a ^ queue.textureId(material.texture), 0x01000193) ^ castFeatures;
                b = Math.imul(b ^ look, 0x5bd1e995) ^ queue.materialId(material);
            }
            this.#restless[count] =
                item.castShader || (castFeatures & FEATURE_PREMULTIPLIED_MAP) !== 0 ? 1 : 0;
            hashes[count * 2] = a ^ (a >>> 15);
            hashes[count * 2 + 1] = b ^ (b >>> 13);
            count++;
        }
        this.#casterCount = count;
        return count > 0;
    }
}
