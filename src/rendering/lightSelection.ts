import type { BrioLight } from "../objects/BrioLight";
import { sortInPlace } from "../tools/sort";
import {
    MAX_LIGHTS_PER_DRAW,
    MAX_PUNCTUAL_LIGHTS,
    PUNCTUAL_SPOT,
    type LightingEnvironment,
} from "./lighting";

/** Bits that hold one light of a set: its index plus one, `0` for an empty place. */
const LIGHT_BITS = 7;
const LIGHT_MASK = (1 << LIGHT_BITS) - 1;
/** Lights in each of the two numbers of a set, so that both stay small integers. */
const LIGHTS_PER_WORD = 4;

/** Value of the first number of a set for "the first lights of the pass": what every draw gets when all of them fit. */
export const ALL_LIGHTS = -1;

/**
 * Strength of a light at `distance`, for ranking: its falloff without the window at the range.
 *
 * @param power Luminance times intensity
 */
function strengthAt(power: number, distance: number, decay: number): number {
    const d = Math.max(distance, 0.05);
    return power / (decay === 2 ? d * d : Math.pow(d, decay));
}

/**
 * Chooses the point and spot lights of each draw: the `MAX_LIGHTS_PER_DRAW` strongest among those that reach its
 * bounding sphere. A set is two small integers (`low`, `high`), so it can be stored, compared and sorted without
 * allocating. While a pass has no more lights than a draw takes, nothing is chosen and every draw gets `ALL_LIGHTS`, so
 * draws merge as they would without lights.
 *
 * @internal
 */
export class LightPicker {
    #environment: LightingEnvironment | undefined;
    #version: number = -1;
    #active: boolean = false;
    /** Luminance times intensity of each light, and the sine of the outer angle of each spot. */
    readonly #power = new Float64Array(MAX_PUNCTUAL_LIGHTS);
    readonly #sine = new Float64Array(MAX_PUNCTUAL_LIGHTS);
    readonly #strengths = new Float64Array(MAX_LIGHTS_PER_DRAW);
    readonly #picked = new Int32Array(MAX_LIGHTS_PER_DRAW);
    #low: number = ALL_LIGHTS;
    #high: number = 0;

    /** Whether draws have to choose: call `pick()` for each of them. */
    public get active(): boolean {
        return this.#active;
    }

    /** First number of the set of the last `pick()`. */
    public get low(): number {
        return this.#low;
    }

    /** Second number of the set of the last `pick()`. */
    public get high(): number {
        return this.#high;
    }

    /** Takes the lights of the next draws. */
    public begin(environment: LightingEnvironment): void {
        this.#low = ALL_LIGHTS;
        this.#high = 0;
        if (this.#environment === environment && this.#version === environment.version) return;
        this.#environment = environment;
        this.#version = environment.version;
        const count = environment.punctualCount;
        this.#active = count > MAX_LIGHTS_PER_DRAW;
        if (!this.#active) return;
        const { punctualColors: color, punctualDirections: direction } = environment;
        for (let i = 0; i < count; i++) {
            const o = i * 4;
            this.#power[i] = 0.2126 * color[o] + 0.7152 * color[o + 1] + 0.0722 * color[o + 2];
            const cosine = direction[o + 3];
            this.#sine[i] = Math.sqrt(Math.max(0, 1 - cosine * cosine));
        }
    }

    /**
     * Chooses the lights of a draw and leaves the set in `low` and `high`.
     *
     * @param spheres Bounding sphere of the draw in world space (`x, y, z, radius`); without one, every light counts
     */
    public pick(spheres: Float64Array): void {
        const environment = this.#environment;
        if (!this.#active || !environment) return;
        const { punctualPositions: position, punctualCones: cone } = environment;
        const strengths = this.#strengths;
        const picked = this.#picked;
        const radius = Math.max(0, spheres[3]);
        const endless = spheres[3] < 0;
        let count = 0;
        for (let i = 0; i < environment.punctualCount; i++) {
            const o = i * 4;
            const x = spheres[0] - position[o];
            const y = spheres[1] - position[o + 1];
            const z = spheres[2] - position[o + 2];
            const distance = endless ? 0 : Math.sqrt(x * x + y * y + z * z);
            const nearest = distance - radius;
            const range = position[o + 3];
            if (range > 0 && nearest >= range) continue;
            if (!endless && this.#misses(environment, i, x, y, z, radius)) continue;
            // Several lights over a large object are all at distance zero from it: the ones near its center go first
            let strength = strengthAt(
                this.#power[i],
                Math.max(nearest, distance * 0.1),
                cone[o + 1],
            );
            if (range > 0 && nearest > 0) {
                const ratio = nearest / range;
                const window = 1 - ratio * ratio * ratio * ratio;
                strength *= window * window;
            }
            let at = count;
            if (count === MAX_LIGHTS_PER_DRAW) {
                if (strength <= strengths[count - 1]) continue;
                at--;
            } else count++;
            for (; at > 0 && strengths[at - 1] < strength; at--) {
                strengths[at] = strengths[at - 1];
                picked[at] = picked[at - 1];
            }
            strengths[at] = strength;
            picked[at] = i;
        }
        this.#pack(count);
    }

    /** Whether the cone of spot `i` leaves out the sphere at `(x, y, z)` from the light. */
    #misses(
        environment: LightingEnvironment,
        i: number,
        x: number,
        y: number,
        z: number,
        radius: number,
    ): boolean {
        const o = i * 4;
        if (environment.punctualColors[o + 3] !== PUNCTUAL_SPOT) return false;
        const direction = environment.punctualDirections;
        const along = x * direction[o] + y * direction[o + 1] + z * direction[o + 2];
        if (along < -radius) return true;
        const across = Math.sqrt(Math.max(0, x * x + y * y + z * z - along * along));
        return direction[o + 3] * across - this.#sine[i] * along > radius;
    }

    /** Packs the chosen lights in ascending order, so the same lights give the same set whatever their strengths. */
    #pack(count: number): void {
        const picked = this.#picked;
        for (let i = 1; i < count; i++) {
            const light = picked[i];
            let j = i - 1;
            for (; j >= 0 && picked[j] > light; j--) picked[j + 1] = picked[j];
            picked[j + 1] = light;
        }
        let low = 0;
        let high = 0;
        for (let i = 0; i < count; i++) {
            if (i < LIGHTS_PER_WORD) low |= (picked[i] + 1) << (i * LIGHT_BITS);
            else high |= (picked[i] + 1) << ((i - LIGHTS_PER_WORD) * LIGHT_BITS);
        }
        this.#low = low;
        this.#high = high;
    }
}

/**
 * Writes the lights of a set as shaders read them: `MAX_LIGHTS_PER_DRAW` indices, `-1` after the last one.
 *
 * @internal
 * @param out Array to write into
 * @param at First index in `out`
 * @param low First number of the set (`ALL_LIGHTS` for the first lights of the pass)
 * @param high Second number of the set
 */
export function writeLightSet(out: Float32Array, at: number, low: number, high: number): void {
    for (let i = 0; i < MAX_LIGHTS_PER_DRAW; i++) {
        if (low === ALL_LIGHTS) out[at + i] = i;
        else {
            const word = i < LIGHTS_PER_WORD ? low : high;
            out[at + i] = ((word >>> ((i % LIGHTS_PER_WORD) * LIGHT_BITS)) & LIGHT_MASK) - 1;
        }
    }
}

/** A light that reaches a view: its place in the list and its strength at the camera. */
interface RankedLight {
    index: number;
    strength: number;
}

/** Strongest first. Returns whole numbers: a fractional difference would be allocated on every comparison. */
function byStrength(a: RankedLight, b: RankedLight): number {
    if (a.strength === b.strength) return 0;
    return a.strength > b.strength ? -1 : 1;
}

function byIndex(a: RankedLight, b: RankedLight): number {
    return a.index - b.index;
}

/** Whether a light is an enabled point or spot light. */
function isPunctual(light: BrioLight): boolean {
    return (
        (light.type === "point" || light.type === "spot") && light.enabled && light.intensity > 0
    );
}

/**
 * Lights of one camera when a scene has more point and spot lights than a pass holds: the ones whose range reaches the
 * view, and among them the strongest at the camera. Lights of the other types always stay.
 *
 * @internal
 */
export class ViewLights {
    readonly #lights: BrioLight[] = [];
    /** Entries reused between calls. */
    readonly #ranked: RankedLight[] = [];
    readonly #scratch: (RankedLight | undefined)[] = [];
    /** Position of the light being tested: typed, because reading its accessors may allocate its numbers. */
    readonly #position = new Float32Array(3);
    #dropped: number = 0;

    /** Whether `lights` holds more point and spot lights than a pass. */
    public static isCrowded(lights: readonly BrioLight[]): boolean {
        if (lights.length <= MAX_PUNCTUAL_LIGHTS) return false;
        let count = 0;
        for (let i = 0; i < lights.length; i++) if (isPunctual(lights[i])) count++;
        return count > MAX_PUNCTUAL_LIGHTS;
    }

    /** Lights the last `choose()` left out although they reach the view. */
    public get dropped(): number {
        return this.#dropped;
    }

    /**
     * Chooses the lights of a view, in the order of `lights`. The returned list is reused by the next call.
     *
     * @param lights Lights of the scene
     * @param planes Frustum planes of the camera (`a, b, c, d` each), `undefined` to keep lights out of the view too
     * @param eye Position of the camera
     */
    public choose(
        lights: readonly BrioLight[],
        planes: Float64Array | undefined,
        eye: { readonly x: number; readonly y: number; readonly z: number },
    ): readonly BrioLight[] {
        const ranked = this.#ranked;
        const position = this.#position;
        const { x: eyeX, y: eyeY, z: eyeZ } = eye;
        let count = 0;
        for (let i = 0; i < lights.length; i++) {
            const light = lights[i];
            if (!isPunctual(light)) continue;
            light.syncWorld();
            light.writeWorldPosition(position, 0);
            const x = position[0];
            const y = position[1];
            const z = position[2];
            const range = light.range;
            let reaches = true;
            for (let p = 0; planes && range > 0 && reaches && p < 24; p += 4) {
                reaches =
                    planes[p] * x + planes[p + 1] * y + planes[p + 2] * z + planes[p + 3] >= -range;
            }
            if (!reaches) continue;
            const dx = x - eyeX;
            const dy = y - eyeY;
            const dz = z - eyeZ;
            const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
            // Starts fractional, so that later values are written in place instead of allocated
            if (count === ranked.length) ranked.push({ index: 0, strength: 0.5 });
            const entry = ranked[count++];
            entry.index = i;
            entry.strength = strengthAt(light.intensity, distance, light.decay);
        }
        const kept = Math.min(count, MAX_PUNCTUAL_LIGHTS);
        this.#dropped = count - kept;
        if (count > kept) {
            sortInPlace(ranked, count, byStrength, this.#scratch);
            sortInPlace(ranked, kept, byIndex, this.#scratch);
        }
        const chosen = this.#lights;
        let size = 0;
        let next = 0;
        for (let i = 0; i < lights.length; i++) {
            const light = lights[i];
            if (isPunctual(light)) {
                if (next === kept || ranked[next].index !== i) continue;
                next++;
            }
            chosen[size++] = light;
        }
        // Shortened only when needed: lights that left are not kept alive, and a steady view does not grow it again
        if (chosen.length > size) chosen.length = size;
        return chosen;
    }
}
