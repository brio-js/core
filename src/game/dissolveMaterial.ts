import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioShader } from "../assets/BrioShader";
import type { CSSColor } from "../tools/base_types";

let shader: BrioShader | undefined;

/**
 * One shader for every `"dissolve"` transition, made with the first one. The gray of the image, or of a noise without one,
 * is the moment when a pixel is covered.
 */
function dissolveShader(): BrioShader {
    return (shader ??= new BrioShader("shd_dissolve", {
        domain: "canvas",
        glsl: {
            fragment: `uniform float uCover;
uniform float uRevealing;
uniform float uSoftness;
uniform float uNoise;
uniform vec3 uColor;
float grain(vec2 cell) {
    highp uint h = uint(int(cell.x)) * 1597334677u ^ uint(int(cell.y)) * 3812015801u;
    h = (h ^ (h >> 16u)) * 2146121005u;
    h ^= h >> 15u;
    return float(h & 65535u) / 65535.0;
}
float cloud(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = p - cell;
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(grain(cell), grain(cell + vec2(1.0, 0.0)), f.x),
        mix(grain(cell + vec2(0.0, 1.0)), grain(cell + vec2(1.0, 1.0)), f.x),
        f.y
    );
}
void fragment(inout vec4 color) {
    float order = dot(color.rgb, vec3(0.299, 0.587, 0.114)) * color.a;
    if (uNoise > 0.5) {
        vec2 p = UV * RESOLUTION / min(RESOLUTION.x, RESOLUTION.y) * 8.0;
        float sum = cloud(p) * 4.0 + cloud(p * 2.0 + 17.0) * 2.0 + cloud(p * 4.0 + 43.0);
        order = clamp((sum / 7.0 - 0.2) / 0.6, 0.0, 1.0);
    }
    // What was covered first is uncovered first
    if (uRevealing > 0.5) order = 1.0 - order;
    color = vec4(uColor, clamp((uCover * (1.0 + uSoftness) - order) / uSoftness, 0.0, 1.0));
}`,
        },
        wgsl: {
            fragment: `struct BrioParameters {
    uCover: f32,
    uRevealing: f32,
    uSoftness: f32,
    uNoise: f32,
    uColor: vec3f,
};
fn grain(cell: vec2f) -> f32 {
    var h = (bitcast<u32>(i32(cell.x)) * 1597334677u) ^ (bitcast<u32>(i32(cell.y)) * 3812015801u);
    h = (h ^ (h >> 16u)) * 2146121005u;
    h ^= h >> 15u;
    return f32(h & 65535u) / 65535.0;
}
fn cloud(p: vec2f) -> f32 {
    let cell = floor(p);
    var f = p - cell;
    f = f * f * (3.0 - 2.0 * f);
    return mix(
        mix(grain(cell), grain(cell + vec2f(1.0, 0.0)), f.x),
        mix(grain(cell + vec2f(0.0, 1.0)), grain(cell + vec2f(1.0, 1.0)), f.x),
        f.y
    );
}
fn fragment(color: ptr<function, vec4f>) {
    var order = dot((*color).rgb, vec3f(0.299, 0.587, 0.114)) * (*color).a;
    if (parameters.uNoise > 0.5) {
        let p = UV * RESOLUTION / min(RESOLUTION.x, RESOLUTION.y) * 8.0;
        let sum = cloud(p) * 4.0 + cloud(p * 2.0 + 17.0) * 2.0 + cloud(p * 4.0 + 43.0);
        order = clamp((sum / 7.0 - 0.2) / 0.6, 0.0, 1.0);
    }
    if (parameters.uRevealing > 0.5) { order = 1.0 - order; }
    let soft = parameters.uSoftness;
    *color = vec4f(
        parameters.uColor,
        clamp((parameters.uCover * (1.0 + soft) - order) / soft, 0.0, 1.0)
    );
}`,
        },
    }));
}

/**
 * The material of a `"dissolve"` transition.
 *
 * @internal
 * @param color Color of the cover
 * @param softness Width of the edge, as a part of the whole change
 * @param hasImage Whether an image gives the order
 */
export function createDissolveMaterial(
    color: CSSColor,
    softness: number,
    hasImage: boolean,
): BrioMaterial {
    return new BrioMaterial("mat_dissolve", {
        shader: dissolveShader(),
        parameters: {
            uColor: color,
            uSoftness: Math.min(1, Math.max(0.001, softness)),
            uNoise: hasImage ? 0 : 1,
        },
    });
}
