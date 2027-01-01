import type { LightImage } from "./radianceFile";

/**
 * A square of the light texture of an environment. It shows every direction (octahedral projection, looking down on the
 * upper half, whose corners hold the lower half) and has a border of one pixel, so that filtering never leaves it.
 *
 * @internal
 */
export interface EnvironmentTile {
    /** First pixel inside the border. */
    readonly x: number;
    readonly y: number;
    readonly size: number;
}

/**
 * Tiles of the light texture: what a surface reflects at roughness `(i / 5)^2`, from a mirror to fully rough, then the
 * light that arrives from the whole half above a surface.
 *
 * @internal
 */
export const ENVIRONMENT_TILES: readonly EnvironmentTile[] = [
    { x: 1, y: 1, size: 256 },
    { x: 259, y: 1, size: 256 },
    { x: 517, y: 1, size: 128 },
    { x: 517, y: 131, size: 64 },
    { x: 583, y: 131, size: 32 },
    { x: 583, y: 165, size: 32 },
    { x: 583, y: 199, size: 32 },
];
/** Tiles of reflections, before the one of diffuse light. @internal */
export const REFLECTION_TILES = 6;
/** Size of the light texture. @internal */
export const ENVIRONMENT_WIDTH = 646;
/** @internal */
export const ENVIRONMENT_HEIGHT = 258;

/** Directions that are averaged for each pixel of a reflection tile; the mirror takes the light as it is. */
const SAMPLES = [1, 16, 32, 64, 128, 128];
/** Largest number that the textures hold. */
const MAX_LIGHT = 65504;
/** Image with about the detail of the largest tile. */
const TILE_SOURCE_WIDTH = 1024;
/** Image that the diffuse light is added up from. */
const DIFFUSE_SOURCE_WIDTH = 32;

const floatBits = new Float32Array(1);
const intBits = new Uint32Array(floatBits.buffer);

/**
 * Bits of a half float, for light: numbers below zero and not-a-number become zero, and large ones the largest.
 *
 * @internal
 */
export function halfFloat(value: number): number {
    if (!(value > 0)) return 0;
    if (value >= MAX_LIGHT) return 0x7bff;
    // Below the smallest normal number the steps have one size
    if (value < 2 ** -14) return Math.round(value * 2 ** 24);
    floatBits[0] = value;
    // Rounding may carry into the exponent, which is the next number
    return (intBits[0] - 0x38000000 + 0x1000) >>> 13;
}

/** Red, green, blue and an alpha of one, as half floats. @internal */
export function halfFloatPixels(image: LightImage): Uint16Array {
    const { data, width, height } = image;
    const out = new Uint16Array(width * height * 4);
    for (let i = 0, o = 0; o < out.length; i += 3, o += 4) {
        out[o] = halfFloat(data[i]);
        out[o + 1] = halfFloat(data[i + 1]);
        out[o + 2] = halfFloat(data[i + 2]);
        out[o + 3] = 0x3c00;
    }
    return out;
}

/** `image` at half its size, each pixel the average of four. @internal */
export function halveImage(image: LightImage): LightImage {
    const width = Math.max(1, image.width >> 1);
    const height = Math.max(1, image.height >> 1);
    const data = new Float32Array(width * height * 3);
    const source = image.data;
    for (let y = 0, o = 0; y < height; y++) {
        const top = Math.min(y * 2, image.height - 1) * image.width;
        const bottom = Math.min(y * 2 + 1, image.height - 1) * image.width;
        for (let x = 0; x < width; x++) {
            const left = Math.min(x * 2, image.width - 1);
            const right = Math.min(x * 2 + 1, image.width - 1);
            const a = (top + left) * 3;
            const b = (top + right) * 3;
            const c = (bottom + left) * 3;
            const d = (bottom + right) * 3;
            for (let k = 0; k < 3; k++) {
                data[o++] = (source[a + k] + source[b + k] + source[c + k] + source[d + k]) / 4;
            }
        }
    }
    return { data, width, height };
}

/** Adds the light of `image` from a direction to `out`, times `weight`, smoothed between pixels. */
function addLight(
    image: LightImage,
    x: number,
    y: number,
    z: number,
    weight: number,
    out: Float64Array,
): void {
    const { data, width, height } = image;
    // The middle of the image is -Z, where a new camera looks, and +X is to the right of it
    const u = (Math.atan2(x, -z) / (2 * Math.PI) + 0.5) * width - 0.5;
    const v = (Math.acos(y > 1 ? 1 : y < -1 ? -1 : y) / Math.PI) * height - 0.5;
    const column = Math.floor(u);
    const line = Math.floor(v);
    const fx = u - column;
    const fy = v - line;
    const left = column < 0 ? column + width : column;
    const right = left + 1 >= width ? 0 : left + 1;
    const top = (line < 0 ? 0 : line) * width;
    const bottom = (line + 1 >= height ? height - 1 : line + 1) * width;
    const a = (top + left) * 3;
    const b = (top + right) * 3;
    const c = (bottom + left) * 3;
    const d = (bottom + right) * 3;
    const wa = (1 - fx) * (1 - fy) * weight;
    const wb = fx * (1 - fy) * weight;
    const wc = (1 - fx) * fy * weight;
    const wd = fx * fy * weight;
    for (let k = 0; k < 3; k++) {
        out[k] += data[a + k] * wa + data[b + k] * wb + data[c + k] * wc + data[d + k] * wd;
    }
}

/** Direction at the place `u, v` (each from `0` to `1`) of a tile. */
function tileDirection(u: number, v: number, out: Float64Array): void {
    let x = u * 2 - 1;
    let z = v * 2 - 1;
    const y = 1 - Math.abs(x) - Math.abs(z);
    if (y < 0) {
        const folded = (1 - Math.abs(z)) * (x < 0 ? -1 : 1);
        z = (1 - Math.abs(x)) * (z < 0 ? -1 : 1);
        x = folded;
    }
    const length = Math.sqrt(x * x + y * y + z * z);
    out[0] = x / length;
    out[1] = y / length;
    out[2] = z / length;
}

/**
 * Directions around `+Z` that a surface of `roughness` mirrors, seen from straight above (GGX): x, y, z, share of the
 * light and the level of the image with pixels of about the size of the part each one stands for.
 */
function reflectedDirections(roughness: number, count: number, pixels: number): Float64Array {
    const out = new Float64Array(count * 5);
    if (roughness === 0) {
        out[2] = 1;
        out[3] = 1;
        return out;
    }
    const a2 = roughness ** 4;
    let total = 0;
    for (let i = 0; i < count; i++) {
        // Hammersley points: even in one number, and the other one is the first with its bits reversed
        let bits = i;
        let radical = 0;
        for (let step = 0.5; bits > 0; bits >>= 1, step /= 2) if (bits & 1) radical += step;
        const turn = ((i + 0.5) / count) * 2 * Math.PI;
        const cos = Math.sqrt((1 - radical) / (1 + (a2 - 1) * radical));
        const sin = Math.sqrt(1 - cos * cos);
        const z = 2 * cos * cos - 1;
        if (z <= 0) continue;
        const d = cos * cos * (a2 - 1) + 1;
        const density = a2 / (Math.PI * d * d) / 4;
        const o = i * 5;
        out[o] = 2 * cos * sin * Math.cos(turn);
        out[o + 1] = 2 * cos * sin * Math.sin(turn);
        out[o + 2] = z;
        out[o + 3] = z;
        // Without this a small bright lamp falls between the samples and leaves dots
        const covered = 1 / (count * density);
        out[o + 4] = Math.max(0, 0.5 * Math.log2((covered * pixels) / (4 * Math.PI)) + 1);
        total += z;
    }
    for (let i = 0; i < count; i++) out[i * 5 + 3] /= total;
    return out;
}

/** The light that arrives from the half around `+Z` of `image`, by the cosine: every pixel, with its size in the sky. */
function addDiffuseLight(image: LightImage, normal: Float64Array, out: Float64Array): void {
    const { data, width, height } = image;
    for (let y = 0, o = 0; y < height; y++) {
        const polar = ((y + 0.5) / height) * Math.PI;
        const up = Math.cos(polar);
        const around = Math.sin(polar);
        const size = (around * 2 * Math.PI) / width / height;
        for (let x = 0; x < width; x++, o += 3) {
            const turn = ((x + 0.5) / width - 0.5) * 2 * Math.PI;
            const facing =
                normal[0] * around * Math.sin(turn) +
                normal[1] * up -
                normal[2] * around * Math.cos(turn);
            if (facing <= 0) continue;
            // Divided by pi, as the colors of the other lights are
            const weight = facing * size;
            out[0] += data[o] * weight;
            out[1] += data[o + 1] * weight;
            out[2] += data[o + 2] * weight;
        }
    }
}

/**
 * Makes the light texture of an environment: for each kind of tile, what a surface facing a direction sends back. It is
 * computed here, and not on the GPU, so that every backend draws the same and nothing of it falls into a frame.
 *
 * A generator: each `yield` is a place where a loading screen may draw.
 *
 * @internal
 * @param source Light around the place, as a full panorama
 * @returns Half floats of `ENVIRONMENT_WIDTH` x `ENVIRONMENT_HEIGHT` pixels, and the numbers of the last tile
 */
export function* prefilterEnvironment(
    source: LightImage,
): Generator<void, { light: Uint16Array; diffuse: Float32Array }> {
    const levels = [source];
    while (levels[levels.length - 1].width > 4) {
        levels.push(halveImage(levels[levels.length - 1]));
        yield;
    }
    const last = levels.length - 1;
    const levelOf = (width: number): number =>
        Math.min(last, Math.max(0, Math.round(Math.log2(source.width / width))));
    const atlas = new Float32Array(ENVIRONMENT_WIDTH * ENVIRONMENT_HEIGHT * 3);
    const normal = new Float64Array(3);
    const sum = new Float64Array(3);
    const mirror = levelOf(TILE_SOURCE_WIDTH);
    const diffuseSource = levels[levelOf(DIFFUSE_SOURCE_WIDTH)];
    const largest = ENVIRONMENT_TILES[REFLECTION_TILES];
    const diffuse = new Float32Array(largest.size * largest.size * 3);
    for (let t = 0; t < ENVIRONMENT_TILES.length; t++) {
        const { x: left, y: top, size } = ENVIRONMENT_TILES[t];
        const reflects = t < REFLECTION_TILES;
        const count = reflects ? SAMPLES[t] : 0;
        const pixels = source.width * source.height;
        const directions = reflectedDirections((t / 5) ** 2, count, pixels);
        for (let j = 0; j < size; j++) {
            for (let i = 0; i < size; i++) {
                tileDirection((i + 0.5) / size, (j + 0.5) / size, normal);
                sum.fill(0);
                if (!reflects) addDiffuseLight(diffuseSource, normal, sum);
                const [nx, ny, nz] = normal;
                // Two directions at right angles to the normal
                const flat = Math.abs(nz) < 0.9;
                const scale = 1 / Math.sqrt(flat ? nx * nx + ny * ny : ny * ny + nz * nz);
                const tx = flat ? -ny * scale : 0;
                const ty = flat ? nx * scale : -nz * scale;
                const tz = flat ? 0 : ny * scale;
                const bx = ny * tz - nz * ty;
                const by = nz * tx - nx * tz;
                const bz = nx * ty - ny * tx;
                for (let s = 0; s < count; s++) {
                    const o = s * 5;
                    const weight = directions[o + 3];
                    if (weight === 0) continue;
                    const a = directions[o];
                    const b = directions[o + 1];
                    const c = directions[o + 2];
                    const level = count === 1 ? mirror : Math.round(directions[o + 4]);
                    addLight(
                        levels[level < last ? level : last],
                        tx * a + bx * b + nx * c,
                        ty * a + by * b + ny * c,
                        tz * a + bz * b + nz * c,
                        weight,
                        sum,
                    );
                }
                const o = ((top + j) * ENVIRONMENT_WIDTH + left + i) * 3;
                atlas.set(sum, o);
                if (!reflects) diffuse.set(sum, (j * size + i) * 3);
            }
            if ((j & 7) === 7) yield;
        }
        addBorder(atlas, left, top, size);
    }
    const image = { data: atlas, width: ENVIRONMENT_WIDTH, height: ENVIRONMENT_HEIGHT };
    return { light: halfFloatPixels(image), diffuse };
}

/** Fills the border of a tile: past an edge, the directions go on at the same edge, mirrored at its middle. */
function addBorder(atlas: Float32Array, left: number, top: number, size: number): void {
    const copy = (toX: number, toY: number, fromX: number, fromY: number): void => {
        const from = ((top + fromY) * ENVIRONMENT_WIDTH + left + fromX) * 3;
        atlas.copyWithin(((top + toY) * ENVIRONMENT_WIDTH + left + toX) * 3, from, from + 3);
    };
    const end = size - 1;
    for (let i = 0; i < size; i++) {
        copy(i, -1, end - i, 0);
        copy(i, size, end - i, end);
        copy(-1, i, 0, end - i);
        copy(size, i, end, end - i);
    }
    copy(-1, -1, end, end);
    copy(size, size, 0, 0);
    copy(size, -1, 0, end);
    copy(-1, size, end, 0);
}

/**
 * Diffuse light of a prefiltered environment for a surface that faces a direction, as a luminance, for the software
 * renderer.
 *
 * @internal
 */
export function diffuseLuminance(diffuse: Float32Array, x: number, y: number, z: number): number {
    const { size } = ENVIRONMENT_TILES[REFLECTION_TILES];
    const sum = Math.abs(x) + Math.abs(y) + Math.abs(z) || 1;
    let u = x / sum;
    let v = z / sum;
    if (y < 0) {
        const folded = (1 - Math.abs(v)) * (u < 0 ? -1 : 1);
        v = (1 - Math.abs(u)) * (v < 0 ? -1 : 1);
        u = folded;
    }
    const i = Math.min(size - 1, Math.max(0, Math.floor((u * 0.5 + 0.5) * size)));
    const j = Math.min(size - 1, Math.max(0, Math.floor((v * 0.5 + 0.5) * size)));
    const o = (j * size + i) * 3;
    return diffuse[o] * 0.2126 + diffuse[o + 1] * 0.7152 + diffuse[o + 2] * 0.0722;
}
