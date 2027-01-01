import { BrioConsole } from "../debugging/BrioConsole";
import { BrioLight } from "../objects/BrioLight";
import { parseCanvasColor, srgbToLinear } from "./color";

/** Maximum directional lights evaluated per pass (extra lights are ignored). */
export const MAX_DIRECTIONAL_LIGHTS = 4;

/**
 * Maximum point and spot lights of a pass; fixed so shaders never recompile. A scene may have more: each camera takes
 * the ones that reach its view.
 */
export const MAX_PUNCTUAL_LIGHTS = 64;

/** Maximum point and spot lights that light one draw: the strongest of the pass at its place. */
export const MAX_LIGHTS_PER_DRAW = 8;

/** Maximum shadow maps of a pass: one per cascade of the directional light and per spot light, six per point light. */
export const MAX_SHADOW_VIEWS = 16;
/** Maximum cascades of the directional light. */
export const MAX_SHADOW_CASCADES = 4;
/**
 * Numbers per light in `LightingEnvironment.punctualShadows`: its index, how far its shadows reach, resolution, bias,
 * normal bias, strength, whether it updates by itself, its update requests, and `1` for a spot.
 */
export const PUNCTUAL_SHADOW_FLOATS = 9;

/** `punctualColors[i * 4 + 3]` value of a point light. */
export const PUNCTUAL_POINT = 1;
/** `punctualColors[i * 4 + 3]` value of a spot light. */
export const PUNCTUAL_SPOT = 2;

/**
 * Lights of one pass reduced to the values shaders consume, in linear light. Built by `BrioCompositor`
 * from the `BrioLight` list of each source and handed to `RenderBackend.setLights()`.
 */
export interface LightingEnvironment {
    /** Sum of `"ambient"` lights, linear RGB. */
    readonly ambient: Float32Array;
    /** Sum of `"hemisphere"` sky colors, linear RGB. */
    readonly sky: Float32Array;
    /** Sum of `"hemisphere"` ground colors, linear RGB. */
    readonly ground: Float32Array;
    /** Number of active directional lights (`<= MAX_DIRECTIONAL_LIGHTS`). */
    directionalCount: number;
    /** Normalized directions **toward** each light (`xyz` per light). */
    readonly directions: Float32Array;
    /** Radiance of each directional light, linear RGB (`rgb` per light). */
    readonly colors: Float32Array;
    /** Number of active point and spot lights (`<= MAX_PUNCTUAL_LIGHTS`). */
    punctualCount: number;
    /** World position and range of each punctual light (`xyz`, range or `0` for no cutoff). */
    readonly punctualPositions: Float32Array;
    /** Intensity times linear color of each punctual light (`rgb`), and its kind (`PUNCTUAL_POINT` / `_SPOT`). */
    readonly punctualColors: Float32Array;
    /** Normalized spot direction (`xyz`, where the spot points) and cosine of the outer cone angle. */
    readonly punctualDirections: Float32Array;
    /**
     * Cosine of the inner cone angle (full intensity inside it), the distance decay exponent, and the number of the first
     * shadow map of the light, from `1` on (`0` without a shadow).
     */
    readonly punctualCones: Float32Array;
    /** Index (into the directional lights) of the light that casts shadows, or `-1`. */
    shadowLight: number;
    /**
     * Factor on the resolution of every shadow map, `0` for no shadows (`BrioQualitySettings`). Set before the lights are
     * read.
     */
    shadowScale: number;
    /** `shadowScale` that the lights were last read with. */
    builtShadowScale: number;
    /** Ray direction of the shadow-casting light (not normalized toward the light, unlike `directions`). */
    readonly shadowDirection: Float32Array;
    /**
     * Shadow settings of that light: size, distance, resolution, bias, normal bias, strength, cascades, range, whether it
     * updates by itself, and its update requests.
     */
    readonly shadowSettings: Float32Array;
    /** Number of point and spot lights that cast shadows. */
    punctualShadowCount: number;
    /** Those lights, `PUNCTUAL_SHADOW_FLOATS` numbers each. */
    readonly punctualShadows: Float32Array;
    /**
     * Changes whenever the values change (unique across environments), so backends can skip redundant uploads.
     * Replaces the string `key` of BrioJS 0.2, which allocated on every pass.
     */
    version: number;
    /** Lights the values were built from (so an unchanged list skips the rebuild). */
    readonly sources: BrioLight[];
    /** `BrioLight.version` of each entry of `sources` when the values were built. */
    readonly sourceVersions: number[];
}

/** Monotonic counter shared by every environment, so two environments never report the same version. */
let nextEnvironmentVersion = 1;

/**
 * Creates an empty (black) lighting environment.
 *
 * @returns A zeroed `LightingEnvironment`
 */
export function createLightingEnvironment(): LightingEnvironment {
    return {
        ambient: new Float32Array(3),
        sky: new Float32Array(3),
        ground: new Float32Array(3),
        directionalCount: 0,
        directions: new Float32Array(MAX_DIRECTIONAL_LIGHTS * 3),
        colors: new Float32Array(MAX_DIRECTIONAL_LIGHTS * 3),
        punctualCount: 0,
        punctualPositions: new Float32Array(MAX_PUNCTUAL_LIGHTS * 4),
        punctualColors: new Float32Array(MAX_PUNCTUAL_LIGHTS * 4),
        punctualDirections: new Float32Array(MAX_PUNCTUAL_LIGHTS * 4),
        punctualCones: new Float32Array(MAX_PUNCTUAL_LIGHTS * 4),
        shadowLight: -1,
        shadowScale: 1,
        builtShadowScale: 1,
        shadowDirection: new Float32Array(3),
        shadowSettings: new Float32Array(10),
        punctualShadowCount: 0,
        punctualShadows: new Float32Array(MAX_SHADOW_VIEWS * PUNCTUAL_SHADOW_FLOATS),
        version: 0,
        sources: [],
        sourceVersions: [],
    };
}

/** Direction being read: typed, because reading the accessors of a vector may allocate its numbers. */
const scratch = new Float32Array(3);

/** Length of `scratch`. Not `Math.hypot`, which allocates its arguments on every call. */
function scratchLength(): number {
    return Math.sqrt(scratch[0] * scratch[0] + scratch[1] * scratch[1] + scratch[2] * scratch[2]);
}

const colorCache = new Map<string, [number, number, number]>();

/** Linear RGB of a CSS hex / `rgb()` color (white when it cannot be parsed). */
function linearRgb(color: string): [number, number, number] {
    let cached = colorCache.get(color);
    if (!cached) {
        const rgba = parseCanvasColor(color.trim()) ?? [255, 255, 255, 1];
        cached = [
            srgbToLinear(rgba[0] / 255),
            srgbToLinear(rgba[1] / 255),
            srgbToLinear(rgba[2] / 255),
        ];
        if (colorCache.size > 256) colorCache.clear();
        colorCache.set(color, cached);
    }
    return cached;
}

function addScaled(
    out: Float32Array,
    offset: number,
    rgb: [number, number, number],
    k: number,
): void {
    out[offset] += rgb[0] * k;
    out[offset + 1] += rgb[1] * k;
    out[offset + 2] += rgb[2] * k;
}

/**
 * Reduces `lights` into `out`: enabled lights with a positive intensity only, at most `MAX_DIRECTIONAL_LIGHTS`
 * directional and `MAX_PUNCTUAL_LIGHTS` point and spot lights (extra lights are ignored, in list order). The first
 * directional light with `castShadow` becomes the shadow light, and point and spot lights get shadow maps in list order
 * while there are any left (`MAX_SHADOW_VIEWS`). When `lights` holds the same lights with the same
 * versions as the last build, `out` is returned untouched (same `version`).
 *
 * @param lights Lights of the pass
 * @param out Environment to overwrite
 * @returns `out`
 */
export function buildLightingEnvironment(
    lights: readonly BrioLight[],
    out: LightingEnvironment,
): LightingEnvironment {
    // Same lights with the same versions: nothing to rebuild (the common case, every frame) (D-04)
    const sources = out.sources;
    const versions = out.sourceVersions;
    // Lights that belong to objects follow them: their version changes when they have moved
    for (let i = 0; i < lights.length; i++) lights[i].syncWorld();
    if (
        out.version !== 0 &&
        sources.length === lights.length &&
        out.builtShadowScale === out.shadowScale
    ) {
        let same = true;
        for (let i = 0; i < lights.length; i++) {
            if (sources[i] !== lights[i] || versions[i] !== lights[i].version) {
                same = false;
                break;
            }
        }
        if (same) return out;
    }
    out.builtShadowScale = out.shadowScale;
    sources.length = lights.length;
    versions.length = lights.length;
    for (let i = 0; i < lights.length; i++) {
        sources[i] = lights[i];
        versions[i] = lights[i].version;
    }

    out.ambient.fill(0);
    out.sky.fill(0);
    out.ground.fill(0);
    out.directions.fill(0);
    out.colors.fill(0);
    out.directionalCount = 0;
    out.punctualPositions.fill(0);
    out.punctualColors.fill(0);
    out.punctualDirections.fill(0);
    out.punctualCones.fill(0);
    out.punctualCount = 0;
    out.shadowLight = -1;
    out.punctualShadowCount = 0;

    for (let i = 0; i < lights.length; i++) {
        const light = lights[i];
        if (!light.enabled || light.intensity <= 0) continue;
        switch (light.type) {
            case "ambient":
                addScaled(out.ambient, 0, linearRgb(light.color), light.intensity);
                break;
            case "hemisphere":
                addScaled(out.sky, 0, linearRgb(light.color), light.intensity);
                addScaled(out.ground, 0, linearRgb(light.groundColor), light.intensity);
                break;
            case "directional": {
                if (out.directionalCount >= MAX_DIRECTIONAL_LIGHTS) break;
                light.writeWorldDirection(scratch, 0);
                const len = scratchLength();
                if (len === 0) break;
                const o = out.directionalCount * 3;
                // Shaders use the direction toward the light (opposite to the rays)
                out.directions[o] = -scratch[0] / len;
                out.directions[o + 1] = -scratch[1] / len;
                out.directions[o + 2] = -scratch[2] / len;
                addScaled(out.colors, o, linearRgb(light.color), light.intensity);
                if (light.castShadow && out.shadowScale > 0 && out.shadowLight < 0) {
                    out.shadowLight = out.directionalCount;
                    out.shadowDirection[0] = scratch[0] / len;
                    out.shadowDirection[1] = scratch[1] / len;
                    out.shadowDirection[2] = scratch[2] / len;
                    const shadow = light.shadow;
                    const settings = out.shadowSettings;
                    settings[0] = shadow.size;
                    settings[1] = shadow.distance;
                    settings[2] = scaledResolution(shadow.resolution, out.shadowScale);
                    settings[3] = shadow.bias;
                    settings[4] = shadow.normalBias;
                    settings[5] = shadow.strength;
                    settings[6] = shadow.cascades;
                    settings[7] = shadow.range;
                    settings[8] = shadow.autoUpdate ? 1 : 0;
                    settings[9] = light.shadowRequests;
                }
                out.directionalCount++;
                break;
            }
            case "point":
            case "spot": {
                if (out.punctualCount >= MAX_PUNCTUAL_LIGHTS) break;
                const o = out.punctualCount * 4;
                light.writeWorldPosition(out.punctualPositions, o);
                out.punctualPositions[o + 3] = light.range;
                addScaled(out.punctualColors, o, linearRgb(light.color), light.intensity);
                out.punctualColors[o + 3] = light.type === "spot" ? PUNCTUAL_SPOT : PUNCTUAL_POINT;
                light.writeWorldDirection(scratch, 0);
                const len = scratchLength() || 1;
                out.punctualDirections[o] = scratch[0] / len;
                out.punctualDirections[o + 1] = scratch[1] / len;
                out.punctualDirections[o + 2] = scratch[2] / len;
                // Points use a cone that covers every direction
                const outer = light.type === "spot" ? light.angle : Math.PI;
                const inner = outer * (1 - light.penumbra);
                out.punctualDirections[o + 3] = Math.cos(outer);
                out.punctualCones[o] = Math.cos(inner);
                out.punctualCones[o + 1] = light.decay;
                out.punctualCount++;
                break;
            }
        }
    }
    assignPunctualShadows(lights, out);
    out.version = nextEnvironmentVersion++;
    return out;
}

/** A shadow map of `resolution` texels at a lower quality: never so small that its texels are as large as objects. */
function scaledResolution(resolution: number, scale: number): number {
    return scale === 1
        ? resolution
        : Math.min(resolution, Math.max(128, Math.round(resolution * scale)));
}

let warnedShadowViews = false;

/** Gives the point and spot lights of `out` that cast shadows their maps, after those of the directional light. */
function assignPunctualShadows(lights: readonly BrioLight[], out: LightingEnvironment): void {
    let views = out.shadowLight < 0 ? 0 : out.shadowSettings[6];
    let index = 0;
    for (let i = 0; i < lights.length && index < out.punctualCount; i++) {
        const light = lights[i];
        if (!light.enabled || light.intensity <= 0) continue;
        if (light.type !== "point" && light.type !== "spot") continue;
        const at = index++;
        if (!light.castShadow || out.shadowScale <= 0) continue;
        const spot = light.type === "spot";
        const needed = spot ? 1 : 6;
        if (views + needed > MAX_SHADOW_VIEWS) {
            if (!warnedShadowViews) {
                warnedShadowViews = true;
                BrioConsole.report(
                    "warn",
                    `BrioLight '${light.name}': a view has at most ${MAX_SHADOW_VIEWS} shadow maps (6 per point light, 1 per spot light and per cascade); the lights after them cast no shadow.`,
                );
            }
            continue;
        }
        const shadow = light.shadow;
        const o = out.punctualShadowCount++ * PUNCTUAL_SHADOW_FLOATS;
        const values = out.punctualShadows;
        values[o] = at;
        values[o + 1] = light.range > 0 ? light.range : shadow.distance;
        values[o + 2] = scaledResolution(shadow.resolution, out.shadowScale);
        values[o + 3] = shadow.bias;
        values[o + 4] = shadow.normalBias;
        values[o + 5] = shadow.strength;
        values[o + 6] = shadow.autoUpdate ? 1 : 0;
        values[o + 7] = light.shadowRequests;
        values[o + 8] = spot ? 1 : 0;
        out.punctualCones[at * 4 + 2] = views + 1;
        views += needed;
    }
}

/**
 * Distance and cone attenuation of punctual light `i` at a point `dist` away along the unit vector `(lx, ly, lz)`
 * from the surface toward the light: `1 / dist^decay`, smoothly windowed to zero at `range`
 * (`KHR_lights_punctual`), times the smooth spot cone factor.
 *
 * @param env Lighting environment
 * @param i Punctual light index
 * @param dist Distance from the surface to the light
 * @param lx Unit direction toward the light, X
 * @param ly Unit direction toward the light, Y
 * @param lz Unit direction toward the light, Z
 * @returns Attenuation factor
 */
export function punctualAttenuation(
    env: LightingEnvironment,
    i: number,
    dist: number,
    lx: number,
    ly: number,
    lz: number,
): number {
    const o = i * 4;
    const range = env.punctualPositions[o + 3];
    const decay = env.punctualCones[o + 1];
    let attenuation = 1 / Math.max(Math.pow(dist, decay), 1e-4);
    if (range > 0) {
        const ratio = dist / range;
        const window = Math.min(Math.max(1 - ratio * ratio * ratio * ratio, 0), 1);
        attenuation *= window * window;
    }
    if (env.punctualColors[o + 3] === PUNCTUAL_SPOT) {
        const cosOuter = env.punctualDirections[o + 3];
        const cosInner = env.punctualCones[o];
        // Angle between the spot axis and the ray from the light to the surface
        const cosAngle = -(
            lx * env.punctualDirections[o] +
            ly * env.punctualDirections[o + 1] +
            lz * env.punctualDirections[o + 2]
        );
        const t = Math.min(
            Math.max((cosAngle - cosOuter) / Math.max(cosInner - cosOuter, 1e-4), 0),
            1,
        );
        attenuation *= t * t;
    }
    return attenuation;
}

/**
 * Linear irradiance luminance reaching a surface with unit normal `(nx, ny, nz)` at world point `(px, py, pz)`.
 * Used by the Canvas2D rasterizer, which can only darken a base color by a scalar. Point and spot lights are only
 * evaluated when the position is given.
 *
 * @param env Lighting environment
 * @param nx Normal X
 * @param ny Normal Y
 * @param nz Normal Z
 * @param px World position X (optional)
 * @param py World position Y
 * @param pz World position Z
 * @returns Linear luminance (may exceed `1`)
 */
export function irradianceLuminance(
    env: LightingEnvironment,
    nx: number,
    ny: number,
    nz: number,
    px?: number,
    py: number = 0,
    pz: number = 0,
): number {
    const h = ny * 0.5 + 0.5;
    let r = env.ambient[0] + env.ground[0] + (env.sky[0] - env.ground[0]) * h;
    let g = env.ambient[1] + env.ground[1] + (env.sky[1] - env.ground[1]) * h;
    let b = env.ambient[2] + env.ground[2] + (env.sky[2] - env.ground[2]) * h;
    for (let i = 0; i < env.directionalCount; i++) {
        const o = i * 3;
        const lambert =
            nx * env.directions[o] + ny * env.directions[o + 1] + nz * env.directions[o + 2];
        if (lambert <= 0) continue;
        r += env.colors[o] * lambert;
        g += env.colors[o + 1] * lambert;
        b += env.colors[o + 2] * lambert;
    }
    if (px !== undefined) {
        for (let i = 0; i < env.punctualCount; i++) {
            const o = i * 4;
            let lx = env.punctualPositions[o] - px;
            let ly = env.punctualPositions[o + 1] - py;
            let lz = env.punctualPositions[o + 2] - pz;
            const dist = Math.hypot(lx, ly, lz) || 1e-4;
            lx /= dist;
            ly /= dist;
            lz /= dist;
            const lambert = nx * lx + ny * ly + nz * lz;
            if (lambert <= 0) continue;
            const k = lambert * punctualAttenuation(env, i, dist, lx, ly, lz);
            r += env.punctualColors[o] * k;
            g += env.punctualColors[o + 1] * k;
            b += env.punctualColors[o + 2] * k;
        }
    }
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
