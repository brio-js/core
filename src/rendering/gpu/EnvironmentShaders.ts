import {
    ENVIRONMENT_HEIGHT,
    ENVIRONMENT_TILES,
    ENVIRONMENT_WIDTH,
    REFLECTION_TILES,
} from "../../assets/environment/prefilter";
import { invert, type Mat4 } from "../../math/mat4";
import { SRGB_GLSL, SRGB_WGSL, TONE_MAP_GLSL, TONE_MAP_WGSL } from "./ToneMapping";

// How the materials read the light texture of `BrioEnvironment`, and how the sky is drawn. The WGSL functions are the twins
// of the GLSL ones.

/** A tile as `vec3`: first pixel inside its border, and size. */
const TILES = ENVIRONMENT_TILES.map(({ x, y, size }) => `${x}.0, ${y}.0, ${size}.0`);

/** GLSL `environmentDiffuse()` and `environmentReflection()`, over `uEnvironmentMap`. @internal */
export const ENVIRONMENT_GLSL = `uniform sampler2D uEnvironmentMap;
const vec3 ENVIRONMENT_TILES[${TILES.length}] = vec3[](${TILES.map((tile) => `vec3(${tile})`).join(", ")});
// Place of a direction in a tile: octahedral, the upper half in the middle and the lower one in the corners
vec2 environmentPlace(vec3 d) {
    vec2 p = d.xz / (abs(d.x) + abs(d.y) + abs(d.z));
    if (d.y < 0.0) p = (1.0 - abs(p.yx)) * vec2(p.x < 0.0 ? -1.0 : 1.0, p.y < 0.0 ? -1.0 : 1.0);
    return p * 0.5 + 0.5;
}
vec3 environmentTile(vec2 place, int tile) {
    vec3 t = ENVIRONMENT_TILES[tile];
    return textureLod(uEnvironmentMap, (t.xy + place * t.z) / vec2(${ENVIRONMENT_WIDTH}.0, ${ENVIRONMENT_HEIGHT}.0), 0.0).rgb;
}
vec3 environmentDiffuse(vec3 normal) {
    return environmentTile(environmentPlace(normal), ${REFLECTION_TILES}) * uEnvironment.x;
}
vec3 environmentReflection(vec3 direction, float roughness) {
    vec2 place = environmentPlace(direction);
    float level = sqrt(roughness) * ${REFLECTION_TILES - 1}.0;
    int first = int(min(level, ${REFLECTION_TILES - 2}.0));
    return mix(environmentTile(place, first), environmentTile(place, first + 1), level - float(first)) * uEnvironment.x;
}`;

/** WGSL twin of `ENVIRONMENT_GLSL`. @internal */
export const ENVIRONMENT_WGSL = `@group(0) @binding(5) var environmentMap: texture_2d<f32>;
@group(0) @binding(6) var environmentSampler: sampler;
var<private> ENVIRONMENT_TILES: array<vec3f, ${TILES.length}> = array<vec3f, ${TILES.length}>(${TILES.map((tile) => `vec3f(${tile})`).join(", ")});
// Place of a direction in a tile: octahedral, the upper half in the middle and the lower one in the corners
fn environmentPlace(d: vec3f) -> vec2f {
    var p = d.xz / (abs(d.x) + abs(d.y) + abs(d.z));
    if (d.y < 0.0) { p = (1.0 - abs(p.yx)) * vec2f(select(1.0, -1.0, p.x < 0.0), select(1.0, -1.0, p.y < 0.0)); }
    return p * 0.5 + 0.5;
}
fn environmentTile(place: vec2f, tile: i32) -> vec3f {
    let t = ENVIRONMENT_TILES[tile];
    return textureSampleLevel(environmentMap, environmentSampler, (t.xy + place * t.z) / vec2f(${ENVIRONMENT_WIDTH}.0, ${ENVIRONMENT_HEIGHT}.0), 0.0).rgb;
}
fn environmentDiffuse(normal: vec3f) -> vec3f {
    return environmentTile(environmentPlace(normal), ${REFLECTION_TILES}) * frame.environment.x;
}
fn environmentReflection(direction: vec3f, roughness: f32) -> vec3f {
    let place = environmentPlace(direction);
    let level = sqrt(roughness) * ${REFLECTION_TILES - 1}.0;
    let first = i32(min(level, ${REFLECTION_TILES - 2}.0));
    return mix(environmentTile(place, first), environmentTile(place, first + 1), level - f32(first)) * frame.environment.x;
}`;

/** Floats of the uniforms of the sky: directions at three corners of a triangle that covers the view. @internal */
export const SKY_FLOATS = 12;

/** Vertex shader of the sky: one triangle as far as the depth goes. @internal */
export const SKY_VERTEX_GLSL = `#version 300 es
precision highp float;
uniform vec4 uDirections[3];
out vec3 vDirection;
void main() {
    vDirection = uDirections[gl_VertexID].xyz;
    gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 1.0, 1.0);
}`;

/** Fragment shader of the sky: the panorama, through the exposure and tone mapping of the materials. @internal */
export const SKY_FRAGMENT_GLSL = `#version 300 es
precision highp float;
uniform sampler2D uSky;
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
    vec4 uEnvironment;
};
in vec3 vDirection;
out vec4 fragColor;
${SRGB_GLSL}
${TONE_MAP_GLSL}
void main() {
    vec3 d = normalize(vDirection);
    vec2 place = vec2(atan(d.x, -d.z) / 6.283185307179586 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / 3.141592653589793);
    // Without mip levels, since the place jumps from one side of the picture to the other behind the middle
    vec3 color = toneMap(textureLod(uSky, place, 0.0).rgb * uCameraPosition.w, uFogParams.w);
    fragColor = vec4(uTimeParams.y > 0.5 ? linearToSrgb(color) : color, 1.0);
}`;

/** WGSL twin of the sky shaders; `pass` declares the block of the pass. @internal */
export const skyWgsl = (pass: string): string => `${pass}
@group(1) @binding(0) var<uniform> directions: array<vec4f, 3>;
@group(1) @binding(1) var sky: texture_2d<f32>;
@group(1) @binding(2) var skySampler: sampler;
${SRGB_WGSL}
${TONE_MAP_WGSL}
struct V { @builtin(position) p: vec4f, @location(0) direction: vec3f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
    return V(vec4f(select(-1.0, 3.0, i == 1u), select(-1.0, 3.0, i == 2u), 1.0, 1.0), directions[i].xyz);
}
@fragment fn fs(in: V) -> @location(0) vec4f {
    let d = normalize(in.direction);
    let place = vec2f(atan2(d.x, -d.z) / 6.283185307179586 + 0.5, acos(clamp(d.y, -1.0, 1.0)) / 3.141592653589793);
    // Without mip levels, since the place jumps from one side of the picture to the other behind the middle
    let color = toneMap(textureSampleLevel(sky, skySampler, place, 0.0).rgb * frame.cameraPosition.w, frame.fogParams.w);
    return vec4f(select(color, linearToSrgb(color), frame.timeParams.y > 0.5), 1.0);
}`;

const matrix: Mat4 = new Float32Array(16);
const inverse: Mat4 = new Float32Array(16);

/**
 * Writes the directions that a camera sees at the corners `(-1, -1)`, `(3, -1)` and `(-1, 3)` of its clip space, which the
 * sky turns into pixels.
 *
 * @internal
 * @param out `SKY_FLOATS` floats
 * @param data Array with the view-projection of the pass, of either depth range
 * @param at Offset of the matrix in `data`
 */
export function packSkyDirections(out: Float32Array, data: Float32Array, at: number): void {
    for (let i = 0; i < 16; i++) matrix[i] = data[at + i];
    const m = invert(inverse, matrix);
    for (let i = 0; i < 3; i++) {
        const x = i === 1 ? 3 : -1;
        const y = i === 2 ? 3 : -1;
        // From a point in front of the camera to the farthest one on the same pixel, for both kinds of projection
        const w = 1 / (m[3] * x + m[7] * y + m[15]);
        const farW = 1 / (m[3] * x + m[7] * y + m[11] + m[15]);
        for (let c = 0; c < 3; c++) {
            const near = m[c] * x + m[4 + c] * y + m[12 + c];
            out[i * 4 + c] = (near + m[8 + c]) * farW - near * w;
        }
    }
}
