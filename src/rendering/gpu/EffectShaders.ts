import type { BrioShaderHooks } from "../../assets/BrioShader";
import { glslHook } from "../../assets/ShaderIncludes";
import { insertHook } from "./WgslSource";
import { SRGB_GLSL, SRGB_WGSL, TONE_MAP_GLSL, TONE_MAP_WGSL } from "./ToneMapping";

// Shaders of the effect chain, in both languages. Each draws one triangle over a whole image or viewport. Engine names
// start with `brio_`, which the hooks of `"screen"` shaders may not use.

/** Brightest value the glow reads: one infinite pixel would spread over the picture. */
const BRIGHTEST = "60000.0";

/** GLSL vertex shader of every pass; `brio_at` runs from the lower left corner. @internal */
export const EFFECT_VERTEX_GLSL = `#version 300 es
out highp vec2 brio_at;
void main() {
    brio_at = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(brio_at * 2.0 - 1.0, 0.0, 1.0);
}`;

/**
 * Uniforms and helpers of every GLSL pass. `brio_frame` is the size of the source, the time, and a flag of the pass;
 * `brio_data` are its numbers.
 */
const COMMON_GLSL = `#version 300 es
precision highp float;
uniform highp sampler2D brio_source;
uniform highp vec4 brio_frame;
uniform highp vec4 brio_data;
in highp vec2 brio_at;
out vec4 brio_color;
// The color without its alpha. Light added over a clear background has none: it gets what it needs to be a color
vec4 brio_straight(vec4 c) {
    float alpha = max(c.a, min(max(c.r, max(c.g, c.b)), 1.0));
    return vec4(c.rgb / max(alpha, 1e-5), alpha);
}`;

const COMMON_WGSL = `struct brio_Frame { frame: vec4f, data: vec4f };
@group(0) @binding(0) var<uniform> brio_pass: brio_Frame;
@group(1) @binding(0) var brio_source: texture_2d<f32>;
@group(1) @binding(1) var brio_sampler: sampler;
struct brio_V { @builtin(position) p: vec4f, @location(0) at: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> brio_V {
    let at = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
    return brio_V(vec4f(at.x * 2.0 - 1.0, 1.0 - at.y * 2.0, 0.0, 1.0), at);
}
fn brio_read(at: vec2f) -> vec4f { return textureSampleLevel(brio_source, brio_sampler, at, 0.0); }
// The color without its alpha. Light added over a clear background has none: it gets what it needs to be a color
fn brio_straight(c: vec4f) -> vec4f {
    let alpha = max(c.a, min(max(c.r, max(c.g, c.b)), 1.0));
    return vec4f(c.rgb / max(alpha, 1e-5), alpha);
}`;

/** Applies the tone mapping `brio_data.x`, and encodes sRGB when `brio_data.y` is 1. @internal */
export const TONE_PASS_GLSL = `${COMMON_GLSL}
${SRGB_GLSL}
${TONE_MAP_GLSL}
void main() {
    vec4 color = brio_straight(textureLod(brio_source, brio_at, 0.0));
    vec3 mapped = toneMap(color.rgb, brio_data.x);
    if (brio_data.y > 0.5) mapped = linearToSrgb(clamp(mapped, 0.0, 1.0));
    brio_color = vec4(mapped * color.a, color.a);
}`;

/** {@inheritDoc TONE_PASS_GLSL} @internal */
export const TONE_PASS_WGSL = `${COMMON_WGSL}
${SRGB_WGSL}
${TONE_MAP_WGSL}
@fragment fn fs(v: brio_V) -> @location(0) vec4f {
    let color = brio_straight(brio_read(v.at));
    var mapped = toneMap(color.rgb, brio_pass.data.x);
    if (brio_pass.data.y > 0.5) { mapped = linearToSrgb(clamp(mapped, vec3f(0.0), vec3f(1.0))); }
    return vec4f(mapped * color.a, color.a);
}`;

/** Copies the picture, which the filter of the source enlarges. @internal */
export const COPY_PASS_GLSL = `${COMMON_GLSL}
void main() { brio_color = textureLod(brio_source, brio_at, 0.0); }`;

/** {@inheritDoc COPY_PASS_GLSL} @internal */
export const COPY_PASS_WGSL = `${COMMON_WGSL}
@fragment fn fs(v: brio_V) -> @location(0) vec4f { return brio_read(v.at); }`;

// The glow, after "Next Generation Post Processing in Call of Duty: Advanced Warfare" (Jimenez, SIGGRAPH 2014): every
// level halves the one before with overlapping boxes, which do not flicker when a bright point moves, and the way back
// adds each level to the larger one through a soft 3 x 3 filter.

/**
 * Halves the source. The first level (flag `brio_frame.w`) keeps what is brighter than the threshold `brio_data.x`, with a
 * gradual start of `brio_data.y`.
 *
 * @internal
 */
export const BLOOM_DOWN_GLSL = `${COMMON_GLSL}
vec3 tap(float x, float y) {
    return min(textureLod(brio_source, brio_at + vec2(x, y) / brio_frame.xy, 0.0).rgb, vec3(${BRIGHTEST}));
}
void main() {
    vec3 inner = tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    vec3 corners = tap(-2.0, -2.0) + tap(2.0, -2.0) + tap(-2.0, 2.0) + tap(2.0, 2.0);
    vec3 sides = tap(0.0, -2.0) + tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, 2.0);
    vec3 color = (inner + tap(0.0, 0.0)) * 0.125 + sides * 0.0625 + corners * 0.03125;
    if (brio_frame.w > 0.5) {
        float light = max(color.r, max(color.g, color.b));
        float soft = clamp(light - brio_data.x + brio_data.y, 0.0, 2.0 * brio_data.y);
        soft = soft * soft / (4.0 * brio_data.y + 1e-5);
        color *= max(soft, light - brio_data.x) / max(light, 1e-5);
    }
    brio_color = vec4(color, 0.0);
}`;

/** {@inheritDoc BLOOM_DOWN_GLSL} @internal */
export const BLOOM_DOWN_WGSL = `${COMMON_WGSL}
var<private> brio_center: vec2f;
fn tap(x: f32, y: f32) -> vec3f {
    return min(brio_read(brio_center + vec2f(x, y) / brio_pass.frame.xy).rgb, vec3f(${BRIGHTEST}));
}
@fragment fn fs(v: brio_V) -> @location(0) vec4f {
    brio_center = v.at;
    let inner = tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    let corners = tap(-2.0, -2.0) + tap(2.0, -2.0) + tap(-2.0, 2.0) + tap(2.0, 2.0);
    let sides = tap(0.0, -2.0) + tap(-2.0, 0.0) + tap(2.0, 0.0) + tap(0.0, 2.0);
    var color = (inner + tap(0.0, 0.0)) * 0.125 + sides * 0.0625 + corners * 0.03125;
    if (brio_pass.frame.w > 0.5) {
        let light = max(color.r, max(color.g, color.b));
        let start = clamp(light - brio_pass.data.x + brio_pass.data.y, 0.0, 2.0 * brio_pass.data.y);
        let soft = start * start / (4.0 * brio_pass.data.y + 1e-5);
        color *= max(soft, light - brio_pass.data.x) / max(light, 1e-5);
    }
    return vec4f(color, 0.0);
}`;

/** The source through a soft filter, times `brio_data.x`; drawn with additive blending. @internal */
export const BLOOM_UP_GLSL = `${COMMON_GLSL}
vec3 tap(float x, float y) {
    return textureLod(brio_source, brio_at + vec2(x, y) / brio_frame.xy, 0.0).rgb;
}
void main() {
    vec3 color = tap(0.0, 0.0) * 4.0;
    color += (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0;
    color += tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    brio_color = vec4(color * 0.0625 * brio_data.x, 0.0);
}`;

/** {@inheritDoc BLOOM_UP_GLSL} @internal */
export const BLOOM_UP_WGSL = `${COMMON_WGSL}
var<private> brio_center: vec2f;
fn tap(x: f32, y: f32) -> vec3f {
    return brio_read(brio_center + vec2f(x, y) / brio_pass.frame.xy).rgb;
}
@fragment fn fs(v: brio_V) -> @location(0) vec4f {
    brio_center = v.at;
    var color = tap(0.0, 0.0) * 4.0;
    color += (tap(-1.0, 0.0) + tap(1.0, 0.0) + tap(0.0, -1.0) + tap(0.0, 1.0)) * 2.0;
    color += tap(-1.0, -1.0) + tap(1.0, -1.0) + tap(-1.0, 1.0) + tap(1.0, 1.0);
    return vec4f(color * 0.0625 * brio_pass.data.x, 0.0);
}`;

/**
 * GLSL fragment shader of a `"screen"` shader. The hook is source 1, so the lines of an error are its own.
 *
 * @internal
 */
export function buildScreenGlsl(hooks: BrioShaderHooks): string {
    return `${COMMON_GLSL}
uniform sampler2D brio_image;
#define TIME brio_frame.z
#define RESOLUTION brio_frame.xy
#define UV vec2(brio_at.x, 1.0 - brio_at.y)
#define IMAGE_SIZE vec2(textureSize(brio_image, 0))
vec4 sampleScreen(vec2 uv) {
    return brio_straight(textureLod(brio_source, vec2(uv.x, 1.0 - uv.y), 0.0));
}
vec4 sampleImage(vec2 uv) { return textureLod(brio_image, uv, 0.0); }
${glslHook(hooks.fragment)}
void main() {
    vec4 color = sampleScreen(UV);
    fragment(color);
    color = vec4(max(color.rgb, 0.0), clamp(color.a, 0.0, 1.0));
    brio_color = vec4(color.rgb * color.a, color.a);
}`;
}

/** Line replaced by the hook. */
const HOOK_MARKER = "//<brio-screen-hook>";

/**
 * WGSL module of a `"screen"` shader, the twin of `buildScreenGlsl()`.
 *
 * @internal
 * @param hooks WGSL hooks
 * @param parameters Whether the hook declares `BrioParameters`
 * @returns The module, and the lines before the hook
 */
export function buildScreenWgsl(
    hooks: BrioShaderHooks,
    parameters: boolean,
): { code: string; hookOffset: number } {
    const code = `${COMMON_WGSL}
@group(2) @binding(0) var brio_image: texture_2d<f32>;
@group(2) @binding(1) var brio_imageSampler: sampler;
var<private> TIME: f32;
var<private> RESOLUTION: vec2f;
var<private> UV: vec2f;
var<private> IMAGE_SIZE: vec2f;
fn sampleScreen(uv: vec2f) -> vec4f { return brio_straight(brio_read(uv)); }
fn sampleImage(uv: vec2f) -> vec4f { return textureSampleLevel(brio_image, brio_imageSampler, uv, 0.0); }
${parameters ? "@group(0) @binding(1) var<uniform> parameters: BrioParameters;" : ""}
${HOOK_MARKER}
@fragment fn fs(v: brio_V) -> @location(0) vec4f {
    TIME = brio_pass.frame.z;
    RESOLUTION = brio_pass.frame.xy;
    UV = v.at;
    IMAGE_SIZE = vec2f(textureDimensions(brio_image));
    var color = sampleScreen(UV);
    fragment(&color);
    color = vec4f(max(color.rgb, vec3f(0.0)), clamp(color.a, 0.0, 1.0));
    return vec4f(color.rgb * color.a, color.a);
}`;
    return insertHook(code, HOOK_MARKER, hooks.fragment, new Set());
}
