import { NO_TINT } from "../rendering/tintedImages";
import { parseCanvasColor } from "../rendering/color";

/** One value, or the two ends of a range from which each particle takes its own. */
export type ParticleRange = number | readonly [min: number, max: number];

/** Particles born at once at a moment of the emitter's cycle. */
export interface ParticleBurst {
    /** Seconds after the start of the cycle. */
    readonly time: number;
    /** Number of particles. */
    readonly count: number;
}

/** Points of the tables that hold the values over life. @internal */
export const LIFE_STEPS = 64;

/** The two ends of `range`, or `fallback` twice. @internal */
export function ends(
    range: ParticleRange | undefined,
    fallback: number,
): [low: number, high: number] {
    if (range === undefined) return [fallback, fallback];
    return typeof range === "number" ? [range, range] : [range[0], range[1]];
}

/** Fills `out` with random numbers in `[0, 1)` and advances the generator (mulberry32). @internal */
export function roll(state: Uint32Array, out: Float64Array): void {
    for (let i = 0; i < out.length; i++) {
        state[0] += 0x6d2b79f5;
        let t = state[0] | 0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        out[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
}

/** A table with `stops`, evenly spaced and joined by straight lines; `1` everywhere without stops. @internal */
export function overLife(stops: readonly number[] | undefined): Float32Array {
    const table = new Float32Array(LIFE_STEPS + 1).fill(1);
    if (!stops || stops.length === 0) return table;
    for (let i = 0; i <= LIFE_STEPS; i++) {
        const at = (i / LIFE_STEPS) * (stops.length - 1);
        const low = Math.floor(at);
        const high = Math.min(stops.length - 1, low + 1);
        table[i] = stops[low] + (stops[high] - stops[low]) * (at - low);
    }
    return table;
}

/**
 * A table of `0xRRGGBB` with the colors of `stops`; white without stops.
 *
 * @internal
 * @param owner Name of the class for the error message
 * @param stops CSS colors
 * @throws {TypeError} When a color cannot be read without a canvas
 */
export function colorsOverLife(owner: string, stops: readonly string[] | undefined): Uint32Array {
    const table = new Uint32Array(LIFE_STEPS + 1).fill(NO_TINT);
    if (!stops || stops.length === 0) return table;
    const colors = stops.map((stop) => {
        const color = parseCanvasColor(stop);
        if (!color) {
            throw new TypeError(
                `${owner}: '${stop}' is not a color. Use "#rrggbb", "#rgb" or "rgb(r, g, b)".`,
            );
        }
        return color;
    });
    const channels = [0, 1, 2].map((c) => overLife(colors.map((color) => color[c])));
    for (let i = 0; i <= LIFE_STEPS; i++) {
        table[i] =
            Math.round(channels[0][i]) * 65536 +
            Math.round(channels[1][i]) * 256 +
            Math.round(channels[2][i]);
    }
    return table;
}
