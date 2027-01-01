import type { ToneMappingMode } from "../../cameras/BrioCamera3D";

/** Codes of the tone mapping operators in `toneMap()` of the shaders. @internal */
export const TONE_MAPPING_CODES: Readonly<Record<ToneMappingMode, number>> = {
    none: 0,
    reinhard: 1,
    aces: 2,
    agx: 3,
    neutral: 4,
};

// The materials and the last pass of an effect chain apply the same operators, so a scene keeps its look when a
// camera gets effects. The WGSL functions are the twins of the GLSL ones.

/** GLSL `vec3 linearToSrgb(vec3)`. @internal */
export const SRGB_GLSL = `vec3 linearToSrgb(vec3 c) {
    return mix(pow(c, vec3(0.41666)) * 1.055 - vec3(0.055), c * 12.92, vec3(lessThanEqual(c, vec3(0.0031308))));
}`;

/** GLSL `vec3 toneMap(vec3 color, float mode)`. @internal */
export const TONE_MAP_GLSL = `vec3 toneMap(vec3 color, float mode) {
    if (mode < 0.5) return color;
    if (mode < 1.5) return color / (1.0 + color);
    if (mode < 2.5) {
        // ACES filmic fitted curve (Narkowicz)
        color *= 0.6;
        return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), 0.0, 1.0);
    }
    if (mode < 3.5) {
        // AgX base contrast approximation (sigmoid fit of the AgX transform)
        const mat3 agxIn = mat3(0.842479, 0.0423304, 0.0423738, 0.0784336, 0.878468, 0.0784336, 0.0792237, 0.0791661, 0.879142);
        const mat3 agxOut = mat3(1.19688, -0.0528969, -0.0529716, -0.0980209, 1.15190, -0.0980435, -0.0990297, -0.0989612, 1.15107);
        vec3 x = agxIn * max(color, vec3(1e-10));
        x = clamp((log2(x) + 12.47393) / 16.5, 0.0, 1.0);
        vec3 x2 = x * x;
        vec3 x4 = x2 * x2;
        x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
        return clamp(pow(max(agxOut * x, vec3(0.0)), vec3(2.2)), 0.0, 1.0);
    }
    // Khronos PBR Neutral
    const float startCompression = 0.8 - 0.04;
    const float desaturation = 0.15;
    float x = min(color.r, min(color.g, color.b));
    float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
    color -= offset;
    float peak = max(color.r, max(color.g, color.b));
    if (peak < startCompression) return color;
    float d = 1.0 - startCompression;
    float newPeak = 1.0 - d * d / (peak + d - startCompression);
    color *= newPeak / peak;
    float g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(color, vec3(newPeak), g);
}`;

/** WGSL `fn linearToSrgb(vec3f) -> vec3f`. @internal */
export const SRGB_WGSL = `fn linearToSrgb(c: vec3f) -> vec3f {
    return select(pow(c, vec3f(0.41666)) * 1.055 - vec3f(0.055), c * 12.92, c <= vec3f(0.0031308));
}`;

/** WGSL `fn toneMap(vec3f, f32) -> vec3f`. @internal */
export const TONE_MAP_WGSL = `fn toneMap(input: vec3f, mode: f32) -> vec3f {
    var color = input;
    if (mode < 0.5) { return color; }
    if (mode < 1.5) { return color / (1.0 + color); }
    if (mode < 2.5) {
        // ACES filmic fitted curve (Narkowicz)
        color *= 0.6;
        return clamp((color * (2.51 * color + 0.03)) / (color * (2.43 * color + 0.59) + 0.14), vec3f(0.0), vec3f(1.0));
    }
    if (mode < 3.5) {
        // AgX base contrast approximation (sigmoid fit of the AgX transform)
        const agxIn = mat3x3f(0.842479, 0.0423304, 0.0423738, 0.0784336, 0.878468, 0.0784336, 0.0792237, 0.0791661, 0.879142);
        const agxOut = mat3x3f(1.19688, -0.0528969, -0.0529716, -0.0980209, 1.15190, -0.0980435, -0.0990297, -0.0989612, 1.15107);
        var x = agxIn * max(color, vec3f(1e-10));
        x = clamp((log2(x) + 12.47393) / 16.5, vec3f(0.0), vec3f(1.0));
        let x2 = x * x;
        let x4 = x2 * x2;
        x = 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
        return clamp(pow(max(agxOut * x, vec3f(0.0)), vec3f(2.2)), vec3f(0.0), vec3f(1.0));
    }
    // Khronos PBR Neutral
    const startCompression = 0.8 - 0.04;
    const desaturation = 0.15;
    let x = min(color.r, min(color.g, color.b));
    let offset = select(0.04, x - 6.25 * x * x, x < 0.08);
    color -= offset;
    let peak = max(color.r, max(color.g, color.b));
    if (peak < startCompression) { return color; }
    let d = 1.0 - startCompression;
    let newPeak = 1.0 - d * d / (peak + d - startCompression);
    color *= newPeak / peak;
    let g = 1.0 - 1.0 / (desaturation * (peak - newPeak) + 1.0);
    return mix(color, vec3f(newPeak), g);
}`;
