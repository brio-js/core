import { spriteLightsWgsl } from "../gpu/SpriteLights";
import { ADDITIVE_SLOT, NORMAL_SLOT, SPRITE_TEXTURE_SLOTS } from "../gpu/SpritePacking";
import type { BrioShaderHooks } from "../../assets/BrioShader";
import { definesFunction, definesLight } from "../../assets/ShaderIncludes";
import { CANVAS_INFLUENCES, SURFACE_INFLUENCES } from "../gpu/Influences";
import { bindTextureParameters, textureParameters } from "../gpu/TextureParameters";
import { insertHook, preprocessWgsl } from "../gpu/WgslSource";
import {
    FEATURE_ALPHA_TEST,
    FEATURE_CAST,
    FEATURE_DETAIL_MAPS,
    FEATURE_FLAT,
    FEATURE_LIT,
    FEATURE_MAP,
    FEATURE_PARTICLES,
    FEATURE_PREMULTIPLIED_MAP,
    FEATURE_SHADOW,
    FEATURE_SHADOW_ATLAS,
    FEATURE_SKINNED,
    FEATURE_TANGENTS,
    FEATURE_UVS2,
    FEATURE_VERTEX_COLORS,
    FLAG_SOLID,
    FEATURE_VERTEX_LIGHT,
    FEATURE_STANDARD,
    FEATURE_ENVIRONMENT,
    FEATURE_TOON,
} from "../gpu/MaterialFeatures";
import { ENVIRONMENT_WGSL, skyWgsl } from "../gpu/EnvironmentShaders";
import { BONE_TEXELS, BONES_PER_ROW } from "../gpu/SkinPalette";
import { SRGB_WGSL, TONE_MAP_WGSL } from "../gpu/ToneMapping";
import {
    MAX_DIRECTIONAL_LIGHTS,
    MAX_LIGHTS_PER_DRAW,
    MAX_PUNCTUAL_LIGHTS,
    MAX_SHADOW_VIEWS,
} from "../lighting";

// The WGSL twins of the GLSL sources in `WebGL2Backend.ts`. Names, order and formulas follow the GLSL, and both read
// the same uniform layouts (`gpu/FrameBlocks.ts`): a change to one shading formula goes into both files, and the
// browser parity tests (`e2e/webgpu/`) compare the two images.

/** Instances carry a color tint. WebGPU draws are always instanced, so only the tint needs a variant. @internal */
export const FEATURE_TINT = 128;

/** First binding of the textures that the hooks of a shader declare, in the group of the material. @internal */
export const TEXTURE_PARAMETER_BINDING = 13;

/** Line replaced by the `BrioShader` vertex hook. */
const VERTEX_HOOK_MARKER = "//<brio-vertex-hook>";
/** Line replaced by the `BrioShader` fragment (surface) hook. */
const SURFACE_HOOK_MARKER = "//<brio-surface-hook>";

const PASS = `
struct BrioPass {
    cameraPosition: vec4f, // w: exposure
    fogColor: vec4f,       // w: mode
    fogParams: vec4f,      // near, far, density, tone mapping
    timeParams: vec4f,     // time, encode sRGB, size of the picture in pixels
    viewProj: mat4x4f,
    environment: vec4f,    // x: intensity
    shadowMatrix: mat4x4f,
    shadowParams: vec4f,   // depth bias, normal bias, texel, light index
    shadowStrength: vec4f,
};
@group(0) @binding(0) var<uniform> frame: BrioPass;
var<private> TIME: f32;
var<private> CAMERA_POSITION: vec3f;
var<private> RESOLUTION: vec2f;
`;

/**
 * Vertex-stage skinning, shared by the color and depth shaders: averages the matrices of the four joints of the vertex
 * (the twin of `SKINNING_GLSL`). A texture, not a storage buffer: compatibility devices may have none in this stage.
 *
 * @param group Bind group of the matrices
 * @param more Code that turns something else with the rows of the matrix
 */
function skinning(group: number, more: string = ""): string {
    return `
@group(${group}) @binding(0) var bones: texture_2d<f32>;
fn skinVertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>, joints: vec4u, weights: vec4f, base: f32) {
    var row0 = vec4f(0.0);
    var row1 = vec4f(0.0);
    var row2 = vec4f(0.0);
    for (var i = 0; i < 4; i++) {
        let weight = weights[i];
        if (weight <= 0.0) { continue; }
        let joint = u32(base + 0.5) + joints[i];
        let at = vec2u((joint % ${BONES_PER_ROW}u) * ${BONE_TEXELS}u, joint / ${BONES_PER_ROW}u);
        row0 += weight * textureLoad(bones, at, 0);
        row1 += weight * textureLoad(bones, at + vec2u(1, 0), 0);
        row2 += weight * textureLoad(bones, at + vec2u(2, 0), 0);
    }
    let p = vec4f(*position, 1.0);
    let n = *normal;
    *position = vec3f(dot(row0, p), dot(row1, p), dot(row2, p));
    *normal = vec3f(dot(row0.xyz, n), dot(row1.xyz, n), dot(row2.xyz, n));${more}
}`;
}

/** Uniforms of the material. */
const MATERIAL = `struct Material {
    color: vec4f,
    emissive: vec4f,  // w: alpha cutoff
    surface: vec4f,   // roughness, metalness, normal scale, occlusion strength
    // Indices of the point and spot lights of this draw, -1 after the last one
    lightSet: array<vec4f, ${MAX_LIGHTS_PER_DRAW / 4}>,
    more: vec4f,      // x: surfaceFlags()
};
@group(1) @binding(0) var<uniform> material: Material;`;

/** Where a map is read, by its bit in `surfaceFlags()`. */
const MAP_UV = `var<private> UV2: vec2f;
fn mapUv(uv: vec2f, map: u32) -> vec2f {
#ifdef USE_UVS2
    return select(uv, UV2, (u32(material.more.x) & map) != 0u);
#else
    return uv;
#endif
}`;

/** The lights of the pass. */
const LIGHTS = `struct BrioLights {
    ambient: vec4f, sky: vec4f, ground: vec4f, count: vec4f,
    dirDirection: array<vec4f, ${MAX_DIRECTIONAL_LIGHTS}>, dirColor: array<vec4f, ${MAX_DIRECTIONAL_LIGHTS}>,
    punctualPosition: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>, punctualColor: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>,
    punctualDirection: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>, punctualCone: array<vec4f, ${MAX_PUNCTUAL_LIGHTS}>,
};
@group(0) @binding(1) var<uniform> lights: BrioLights;`;

/** The shadow maps of a pass that has more than one (`ShadowAtlas.block`). */
const SHADOWS = `struct BrioShadows {
    // Index of the directional light that casts shadows, its cascades, size of a texel
    info: vec4f,
    // From the world to the texture
    views: array<mat4x4f, ${MAX_SHADOW_VIEWS}>,
    // First and last place that a view may read
    rects: array<vec4f, ${MAX_SHADOW_VIEWS}>,
    // Bias, normal bias, strength, and what the normal bias grows by with the distance to the light
    offsets: array<vec4f, ${MAX_SHADOW_VIEWS}>,
};
@group(0) @binding(4) var<uniform> shadows: BrioShadows;`;

/** Light that arrives from a point or spot light. */
const ATTENUATION = `// Distance falloff 1 / d^decay, windowed to zero at the range (KHR_lights_punctual), times the spot cone
fn punctualAttenuation(i: i32, dist: f32, toLight: vec3f) -> f32 {
    let range = lights.punctualPosition[i].w;
    var attenuation = 1.0 / max(pow(dist, lights.punctualCone[i].y), 1e-4);
    if (range > 0.0) {
        let ratio = dist / range;
        let window = clamp(1.0 - ratio * ratio * ratio * ratio, 0.0, 1.0);
        attenuation *= window * window;
    }
    if (lights.punctualColor[i].w > 1.5) {
        let cosAngle = dot(-toLight, lights.punctualDirection[i].xyz);
        let cosOuter = lights.punctualDirection[i].w;
        let t = clamp((cosAngle - cosOuter) / max(lights.punctualCone[i].x - cosOuter, 1e-4), 0.0, 1.0);
        attenuation *= t * t;
    }
    return attenuation;
}`;

/** Lines replaced by the fields of the `BrioVaryings` of a hook. */
const VARYINGS_MARKER = "//<brio-varyings>";
const VARYINGS_OUT_MARKER = "//<brio-varyings-out>";
const VARYINGS_IN_MARKER = "//<brio-varyings-in>";
/** First location of the varyings of hooks, and how many there can be (a compatibility device has 15 locations). */
const VARYINGS_LOCATION = 9;
const MAX_VARYINGS = 6;

/** Varyings for what some meshes have, at the locations of the particles, which are never lit nor have these. */
const LAYOUT_VARYINGS = `#ifdef USE_TANGENTS
    @location(4) tangent: vec4f,
#endif
#ifdef USE_UVS2
    @location(5) uv2: vec2f,
#endif`;

const VERTEX = `${PASS}
var<private> TANGENT: vec4f;
#ifdef USE_SKINNING
${skinning(
    2,
    `
#ifdef USE_TANGENTS
    let t = TANGENT.xyz;
    TANGENT = vec4f(dot(row0.xyz, t), dot(row1.xyz, t), dot(row2.xyz, t), TANGENT.w);
#endif`,
)}
#endif
#ifdef USE_VERTEX_HOOK
var<private> UV: vec2f;
var<private> UV2: vec2f;
var<private> WORLD_MATRIX: mat4x4f;
${VERTEX_HOOK_MARKER}
#ifdef VERTEX_PARAMETERS
@group(1) @binding(4) var<uniform> parameters: BrioParameters;
#endif
#ifdef USE_VARYINGS
var<private> varyings: BrioVaryings;
#endif
#endif
#ifdef VERTEX_LIGHT
${MATERIAL}
${LIGHTS}
${ATTENUATION}
#ifdef SHADOW_ATLAS
${SHADOWS}
#endif
// Light of a vertex, and apart from it that of the light with a shadow (see the GLSL twin)
struct VertexLight { light: vec3f, shadowed: vec3f };
fn lightVertex(normal: vec3f, worldPosition: vec3f) -> VertexLight {
#ifdef SHADOW_ATLAS
    let shadowLight = i32(shadows.info.x);
#else
#ifdef USE_SHADOW
    let shadowLight = i32(frame.shadowParams.w);
#else
    let shadowLight = -1;
#endif
#endif
    let directionalCount = i32(lights.count.x);
    let punctualCount = i32(lights.count.y);
    var out: VertexLight;
    for (var i = 0; i < directionalCount; i++) {
        let light = lights.dirColor[i].rgb * max(dot(normal, lights.dirDirection[i].xyz), 0.0);
        if (i == shadowLight) { out.shadowed = light; } else { out.light += light; }
    }
    for (var k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        let i = i32(material.lightSet[k >> 2u][k & 3]);
        if (i < 0 || i >= punctualCount) { break; }
        var toLight = lights.punctualPosition[i].xyz - worldPosition;
        let dist = max(length(toLight), 1e-4);
        toLight /= dist;
        out.light += lights.punctualColor[i].rgb * (max(dot(normal, toLight), 0.0) * punctualAttenuation(i, dist, toLight));
    }
    return out;
}
#endif
struct VertexIn {
    @location(0) position: vec3f,
    @location(1) normal: vec3f,
#ifdef USE_UVS2
    @location(2) uvs: vec4f,
#else
    @location(2) uv: vec2f,
#endif
#ifdef USE_TANGENTS
    @location(15) tangent: vec4f,
#endif
    @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f,
    @location(7) n0: vec3f, @location(8) n1: vec3f, @location(9) n2: vec3f,
#ifdef USE_TINT
    @location(10) tint: vec3f,
#endif
#ifdef USE_SKINNING
    @location(11) joints: vec4u, @location(12) weights: vec4f, @location(13) skinBase: f32,
#endif
#ifdef USE_VERTEX_COLORS
    @location(14) color: vec4f,
#endif
};
struct Varyings {
    @builtin(position) clip: vec4f,
    @location(0) normal: vec3f,
    @location(1) worldPosition: vec3f,
    @location(2) uv: vec2f,
${LAYOUT_VARYINGS}
#ifdef USE_TINT
    @location(3) tint: vec3f,
#endif
#ifdef USE_PARTICLES
    @location(4) particle: vec4f, @location(5) additive: f32,
#endif
#ifdef USE_VERTEX_COLORS
    @location(6) color: vec4f,
#endif
#ifdef VERTEX_LIGHT
    @location(7) light: vec3f, @location(8) shadowedLight: vec3f,
#endif
${VARYINGS_MARKER}
};
#ifdef USE_PARTICLES
// The columns of the instance hold a particle and not a matrix (SubmittedInstances.particles, see the GLSL twin)
@vertex fn vs(in: VertexIn) -> Varyings {
    let turnCos = cos(in.w1.x);
    let turnSin = sin(in.w1.x);
    let still = in.position.xy * vec2f(1.0, in.w1.y) * in.w0.w;
    let corner = vec2f(turnCos * still.x - turnSin * still.y, turnSin * still.x + turnCos * still.y);
    let m = frame.viewProj;
    var across = vec3f(m[0].x, m[1].x, m[2].x);
    var forward = vec3f(m[0].w, m[1].w, m[2].w);
    var up: vec3f;
    let size = dot(forward, forward);
    if (size > 1e-12) {
        forward *= inverseSqrt(size);
        across = normalize(across - forward * dot(across, forward));
        up = cross(across, forward);
    } else {
        across = normalize(across);
        up = normalize(vec3f(m[0].y, m[1].y, m[2].y));
    }
    var out: Varyings;
    out.worldPosition = in.w0.xyz + across * corner.x + up * corner.y;
    out.normal = cross(across, up);
    out.uv = mix(in.w2.xy, in.w2.zw, vec2f(in.position.x + 0.5, 0.5 - in.position.y));
    out.particle = vec4f(in.w3.rgb, in.w1.z);
    out.additive = in.w3.w;
    out.clip = m * vec4f(out.worldPosition, 1.0);
    return out;
}
#else
@vertex fn vs(in: VertexIn) -> Varyings {
    TIME = frame.timeParams.x;
    CAMERA_POSITION = frame.cameraPosition.xyz;
    RESOLUTION = frame.timeParams.zw;
    var position = in.position;
    var normal = in.normal;
#ifdef USE_UVS2
    let uv = in.uvs.xy;
    let uv2 = in.uvs.zw;
#else
    let uv = in.uv;
    let uv2 = in.uv;
#endif
#ifdef USE_TANGENTS
    TANGENT = in.tangent;
#endif
#ifdef USE_SKINNING
    skinVertex(&position, &normal, in.joints, in.weights, in.skinBase);
#endif
#ifdef USE_VERTEX_HOOK
    UV = uv;
    UV2 = uv2;
    WORLD_MATRIX = mat4x4f(in.w0, in.w1, in.w2, in.w3);
#endif
#ifdef CALL_VERTEX
    vertex(&position, &normal);
#endif
    let world = mat4x4f(in.w0, in.w1, in.w2, in.w3) * vec4f(position, 1.0);
    var out: Varyings;
    out.worldPosition = world.xyz;
    out.normal = mat3x3f(in.n0, in.n1, in.n2) * normal;
    out.uv = uv;
#ifdef USE_UVS2
    out.uv2 = uv2;
#endif
#ifdef USE_TANGENTS
    // A matrix that mirrors turns the third axis of the frame around
    let turn = mat3x3f(in.w0.xyz, in.w1.xyz, in.w2.xyz);
    out.tangent = vec4f(turn * TANGENT.xyz, select(TANGENT.w, -TANGENT.w, determinant(turn) < 0.0));
#endif
#ifdef USE_TINT
    out.tint = in.tint;
#endif
#ifdef USE_VERTEX_COLORS
    out.color = in.color;
#endif
#ifdef VERTEX_LIGHT
    let light = lightVertex(normalize(out.normal), world.xyz);
    out.light = light.light;
    out.shadowedLight = light.shadowed;
#endif
    // In the shadow pass this is the matrix of the light, and clip() works in the space of the camera
    var clipPosition = frame.viewProj * world;
#ifdef CALL_CLIP
#ifndef SHADOW_PASS
    clip(&clipPosition);
#endif
#endif
${VARYINGS_OUT_MARKER}
    out.clip = clipPosition;
    return out;
}
#endif`;

/** Fragment stage of a caster with a shape of its own (`FEATURE_CAST`): only what is cut out of it matters. */
const CAST_FRAGMENT = `${MATERIAL}
#ifdef USE_MAP
@group(1) @binding(1) var map: texture_2d<f32>;
@group(1) @binding(2) var mapSampler: sampler;
#endif
${MAP_UV}
struct CastVaryings {
    @location(2) uv: vec2f,
#ifdef USE_UVS2
    @location(5) uv2: vec2f,
#endif
#ifdef USE_VERTEX_COLORS
    @location(6) color: vec4f,
#endif
};
@fragment fn fs(in: CastVaryings) {
    var alpha = material.color.a;
#ifdef USE_MAP
#ifdef USE_UVS2
    UV2 = in.uv2;
#endif
    let uv = mapUv(in.uv, 1u);
#ifdef PREMULTIPLIED_MAP
    alpha *= textureSample(map, mapSampler, vec2f(uv.x, 1.0 - uv.y)).a;
#else
    alpha *= textureSample(map, mapSampler, uv).a;
#endif
#endif
#ifdef USE_VERTEX_COLORS
    alpha *= in.color.a;
#endif
    if (alpha < material.emissive.w) { discard; }
}`;

const FRAGMENT = `${PASS}
${MATERIAL}
#ifdef USE_MAP
@group(1) @binding(1) var map: texture_2d<f32>;
@group(1) @binding(2) var mapSampler: sampler;
#endif
#ifdef USE_DETAIL_MAPS
@group(1) @binding(5) var normalMap: texture_2d<f32>;
@group(1) @binding(6) var normalSampler: sampler;
@group(1) @binding(7) var surfaceMap: texture_2d<f32>;
@group(1) @binding(8) var surfaceSampler: sampler;
@group(1) @binding(9) var occlusionMap: texture_2d<f32>;
@group(1) @binding(10) var occlusionSampler: sampler;
@group(1) @binding(11) var emissiveMap: texture_2d<f32>;
@group(1) @binding(12) var emissiveSampler: sampler;
#endif
#ifdef USE_LIGHTING
${LIGHTS}
#endif
#ifdef USE_ENVIRONMENT
${ENVIRONMENT_WGSL}
#endif
#ifdef USE_SHADOW
@group(0) @binding(2) var shadowMap: texture_depth_2d;
@group(0) @binding(3) var shadowSampler: sampler_comparison;
#ifdef SHADOW_ATLAS
${SHADOWS}
#endif
#endif
const PI = 3.141592653589793;
${MAP_UV}
struct BrioSurface {
    baseColor: vec3f, opacity: f32, normal: vec3f, emissive: vec3f,
    roughness: f32, metalness: f32, worldPosition: vec3f, uv: vec2f,
};
struct BrioLight { direction: vec3f, color: vec3f, shadow: f32 };
#ifdef USE_MAP
// Row 0 of a render target is its top here and its bottom in WebGL: flip V, so both show the same picture
fn mapAt(uv: vec2f) -> vec2f {
#ifdef PREMULTIPLIED_MAP
    return vec2f(uv.x, 1.0 - uv.y);
#else
    return uv;
#endif
}
// The color map, in linear light and not multiplied by alpha
fn straightMap(texel: vec4f) -> vec4f {
#ifdef PREMULTIPLIED_MAP
    // Render targets hold premultiplied color; the output below multiplies by alpha, so go back to straight alpha
    return vec4f(texel.rgb / max(texel.a, 1e-4), texel.a);
#else
    return texel;
#endif
}
#endif
#ifdef USE_SURFACE_HOOK
var<private> COLOR: vec4f;
var<private> MAP_SIZE: vec2f = vec2f(1.0);
#ifdef USE_MAP
fn sampleMap(uv: vec2f) -> vec4f { return straightMap(textureSample(map, mapSampler, mapAt(uv))); }
fn sampleMapLevel(uv: vec2f, level: f32) -> vec4f {
    return straightMap(textureSampleLevel(map, mapSampler, mapAt(uv), level));
}
#else
fn sampleMap(uv: vec2f) -> vec4f { return vec4f(1.0); }
fn sampleMapLevel(uv: vec2f, level: f32) -> vec4f { return vec4f(1.0); }
#endif
${SURFACE_HOOK_MARKER}
#ifdef FRAGMENT_PARAMETERS
@group(1) @binding(3) var<uniform> parameters: BrioParameters;
#endif
#ifdef USE_VARYINGS
var<private> varyings: BrioVaryings;
#endif
#endif
${SRGB_WGSL}
#ifdef USE_LIGHTING
${ATTENUATION}
#ifdef STANDARD_SHADING
fn distributionGGX(NoH: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let d = NoH * NoH * (a2 - 1.0) + 1.0;
    return a2 / (PI * d * d);
}
fn visibilitySmithGGXCorrelated(NoV: f32, NoL: f32, alpha: f32) -> f32 {
    let a2 = alpha * alpha;
    let gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
    let gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}
// Lambert diffuse plus GGX specular of one source, both scaled by PI (see the GLSL twin)
fn shadeStandard(N: vec3f, V: vec3f, L: vec3f, radiance: vec3f, diffuseColor: vec3f, f0: vec3f, alpha: f32) -> vec3f {
    let NoL = max(dot(N, L), 0.0);
    if (NoL <= 0.0) { return vec3f(0.0); }
    let H = normalize(L + V);
    let NoV = max(dot(N, V), 1e-4);
    let NoH = max(dot(N, H), 0.0);
    let VoH = max(dot(V, H), 0.0);
    let F = f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0);
    let specular = F * (distributionGGX(NoH, alpha) * visibilitySmithGGXCorrelated(NoV, NoL, alpha) * PI);
    return radiance * NoL * ((1.0 - F) * diffuseColor + specular);
}
// Split-sum environment BRDF approximation (Karis, "Physically Based Shading on Mobile")
fn environmentBRDF(f0: vec3f, roughness: f32, NoV: f32) -> vec3f {
    let r = roughness * vec4f(-1.0, -0.0275, -0.572, 0.022) + vec4f(1.0, 0.0425, 1.04, -0.04);
    let a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
    let ab = vec2f(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
}
#endif
#endif
#ifdef TOON_SHADING
// Light in plain steps from 0 to 1 (see the GLSL twin)
fn toonLight(light: f32, steps: f32, edge: f32) -> f32 {
    let level = light * steps;
    let border = clamp(edge * steps, 1e-4, 1.0);
    return min((floor(level) + smoothstep(1.0 - border, 1.0, fract(level))) / (steps - 1.0), 1.0);
}
#endif
#ifdef SHADOW_ATLAS
// Percentage-closer filtering of view v around p, a place in the texture (see the GLSL twin)
fn viewShadow(v: i32, p: vec3f, bias: f32) -> f32 {
    let rect = shadows.rects[v];
    var sum = 0.0;
    for (var x = -1; x <= 1; x++) {
        for (var y = -1; y <= 1; y++) {
            let at = clamp(p.xy + vec2f(f32(x), f32(y)) * shadows.info.z, rect.xy, rect.zw);
            sum += textureSampleCompareLevel(shadowMap, shadowSampler, at, p.z - bias);
        }
    }
    return sum / 9.0;
}
// Fraction of the directional light that arrives: the first cascade that holds the place, mixed with the next one near
// its border. The last one fades out
fn shadowFactor(normal: vec3f, worldPosition: vec3f) -> f32 {
    let cascades = i32(shadows.info.y);
    var light = 0.0;
    var left = 1.0;
    for (var v = 0; v < cascades; v++) {
        if (left <= 0.0) { break; }
        let offsets = shadows.offsets[v];
        let p = (shadows.views[v] * vec4f(worldPosition + normal * offsets.y, 1.0)).xyz;
        let rect = shadows.rects[v];
        let inside = min(p.xy - rect.xy, rect.zw - p.xy) / (rect.z - rect.x);
        let share = left * saturate(min(inside.x, inside.y) * 12.0);
        if (share <= 0.0 || p.z >= 1.0) { continue; }
        light += share * mix(1.0, viewShadow(v, p, offsets.x), offsets.z);
        left -= share;
    }
    return light + left;
}
// Fraction of point or spot light i that arrives. A point light has six views, one per side of a cube around it
fn punctualShadow(i: i32, dist: f32, toLight: vec3f, normal: vec3f, worldPosition: vec3f) -> f32 {
    var v = i32(lights.punctualCone[i].z) - 1;
    if (v < 0) { return 1.0; }
    // The same for the six views
    let offsets = shadows.offsets[v];
    let position = worldPosition + normal * (offsets.y + offsets.w * dist) + toLight * offsets.x;
    if (lights.punctualColor[i].w < 1.5) {
        // The side of the moved position: the surface itself may be on the side next to it
        let ray = position - lights.punctualPosition[i].xyz;
        let side = abs(ray);
        if (side.x >= side.y && side.x >= side.z) { v += select(1, 0, ray.x > 0.0); }
        else if (side.y >= side.z) { v += select(3, 2, ray.y > 0.0); }
        else { v += select(5, 4, ray.z > 0.0); }
    }
    let clip = shadows.views[v] * vec4f(position, 1.0);
    let rect = shadows.rects[v];
    if (clip.w <= 0.0) { return 1.0; }
    let p = clip.xyz / clip.w;
    let margin = shadows.info.z * 2.0;
    if (any(p.xy < rect.xy - margin) || any(p.xy > rect.zw + margin)) { return 1.0; }
    return mix(1.0, viewShadow(v, p, 0.0), offsets.z);
}
#else
#ifdef USE_SHADOW
// 3x3 percentage-closer filtering on top of the hardware 2x2 comparison, so edges stay soft
fn shadowFactor(normal: vec3f, worldPosition: vec3f) -> f32 {
    let coord = frame.shadowMatrix * vec4f(worldPosition + normal * frame.shadowParams.y, 1.0);
    let ndc = coord.xyz / coord.w;
    // Texture rows run top-down and clip depth is already 0..1
    let p = vec3f(ndc.x * 0.5 + 0.5, 0.5 - ndc.y * 0.5, ndc.z);
    if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) { return 1.0; }
    let depth = p.z - frame.shadowParams.x;
    var sum = 0.0;
    for (var x = -1; x <= 1; x++) {
        for (var y = -1; y <= 1; y++) {
            // Level variant: the early return above makes the control flow non-uniform
            sum += textureSampleCompareLevel(shadowMap, shadowSampler, p.xy + vec2f(f32(x), f32(y)) * frame.shadowParams.z, depth);
        }
    }
    // Shadows thin out over the last part of the box, instead of being cut along its sides
    let inside = min(p.xy, 1.0 - p.xy);
    let fade = saturate(min(inside.x, inside.y) * 12.0);
    return mix(1.0, sum / 9.0, frame.shadowStrength.x * fade);
}
#endif
#endif
${TONE_MAP_WGSL}
struct FragmentIn {
    @builtin(front_facing) frontFacing: bool,
    @location(0) normal: vec3f,
    @location(1) worldPosition: vec3f,
    @location(2) uv: vec2f,
${LAYOUT_VARYINGS}
#ifdef USE_TINT
    @location(3) tint: vec3f,
#endif
#ifdef USE_PARTICLES
    @location(4) particle: vec4f, @location(5) additive: f32,
#endif
#ifdef USE_VERTEX_COLORS
    @location(6) color: vec4f,
#endif
#ifdef VERTEX_LIGHT
    @location(7) light: vec3f, @location(8) shadowedLight: vec3f,
#endif
${VARYINGS_MARKER}
};
#ifdef USE_DETAIL_MAPS
// Normal of the relief (see the GLSL twin). Framebuffer Y runs down, so dpdy has the opposite sign of GLSL's dFdy
fn reliefNormal(in: FragmentIn, normal: vec3f) -> vec3f {
    let uv = mapUv(in.uv, 2u);
    var relief = textureSample(normalMap, normalSampler, uv).xyz * 2.0 - 1.0;
    relief = vec3f(relief.xy * material.surface.z, relief.z);
#ifdef USE_TANGENTS
    let side = select(-1.0, 1.0, in.frontFacing);
    var tangent = in.tangent.xyz - normal * dot(normal, in.tangent.xyz);
    tangent *= inverseSqrt(max(dot(tangent, tangent), 1e-12));
    let bitangent = cross(normal, tangent) * in.tangent.w;
    return normalize(tangent * (relief.x * side) + bitangent * relief.y + normal * relief.z);
#else
    let dx = dpdx(in.worldPosition);
    let dy = -dpdy(in.worldPosition);
    let uvX = dpdx(uv);
    let uvY = -dpdy(uv);
    let across = cross(dy, normal);
    let along = cross(normal, dx);
    let tangent = across * uvX.x + along * uvY.x;
    let bitangent = across * uvX.y + along * uvY.y;
    let size = max(dot(tangent, tangent), dot(bitangent, bitangent));
    var side = select(-1.0, 1.0, in.frontFacing);
    if (size == 0.0) { side = 0.0; } else { side *= inverseSqrt(size); }
    return normalize((tangent * relief.x - bitangent * relief.y) * side + normal * relief.z);
#endif
}
#endif
@fragment fn fs(in: FragmentIn) -> @location(0) vec4f {
    TIME = frame.timeParams.x;
    CAMERA_POSITION = frame.cameraPosition.xyz;
    RESOLUTION = frame.timeParams.zw;
#ifdef USE_UVS2
    UV2 = in.uv2;
#else
    UV2 = in.uv;
#endif
    var base = material.color;
#ifdef USE_TINT
    base = vec4f(base.rgb * in.tint, base.a);
#endif
#ifdef USE_VERTEX_COLORS
    base *= in.color;
#endif
#ifdef USE_PARTICLES
    base *= in.particle;
#endif
#ifdef USE_SURFACE_HOOK
    COLOR = base;
${VARYINGS_IN_MARKER}
#endif
#ifdef USE_MAP
#ifdef USE_SURFACE_HOOK
    MAP_SIZE = vec2f(textureDimensions(map));
#endif
    base *= straightMap(textureSample(map, mapSampler, mapAt(mapUv(in.uv, 1u))));
#endif
#ifdef FLAT_SHADED
    // Framebuffer Y runs down, so dpdy has the opposite sign of GLSL's dFdy: the operands swap
    var normal = normalize(cross(dpdy(in.worldPosition), dpdx(in.worldPosition)));
#else
    var normal = normalize(in.normal);
    normal = select(-normal, normal, in.frontFacing);
#endif
    var emissive = material.emissive.rgb;
    var surfaceRoughness = material.surface.x;
    var surfaceMetalness = material.surface.y;
#ifdef TOON_SHADING
    let toonSteps = surfaceMetalness;
    surfaceMetalness = 0.0;
#endif
    var occlusion = 1.0;
#ifdef USE_DETAIL_MAPS
    // The shadow map is read along the normal of the mesh: relief has no place in it
    let meshNormal = normal;
    normal = reliefNormal(in, normal);
    let surfaceTexel = textureSample(surfaceMap, surfaceSampler, mapUv(in.uv, 4u));
    surfaceRoughness *= surfaceTexel.g;
    surfaceMetalness *= surfaceTexel.b;
    occlusion = 1.0 + material.surface.w * (textureSample(occlusionMap, occlusionSampler, mapUv(in.uv, 8u)).r - 1.0);
    emissive *= textureSample(emissiveMap, emissiveSampler, mapUv(in.uv, 16u)).rgb;
#endif
#ifdef USE_SURFACE_HOOK
    var hook = BrioSurface(base.rgb, base.a, normal, emissive, surfaceRoughness, surfaceMetalness, in.worldPosition, in.uv);
#ifdef CALL_SURFACE
    surface(&hook);
#endif
    base = vec4f(hook.baseColor, hook.opacity);
    normal = normalize(hook.normal);
    hook.normal = normal;
    emissive = hook.emissive;
    surfaceRoughness = hook.roughness;
    surfaceMetalness = hook.metalness;
#endif
#ifdef USE_ALPHA_TEST
    if (base.a < material.emissive.w) { discard; }
#endif
    var color = base.rgb;
#ifdef USE_LIGHTING
    let hemisphere = normal.y * 0.5 + 0.5;
    var ambient = lights.ambient.rgb + mix(lights.ground.rgb, lights.sky.rgb, hemisphere);
#ifdef USE_ENVIRONMENT
    ambient += environmentDiffuse(normal);
#endif
    ambient *= occlusion;
    let directionalCount = i32(lights.count.x);
    let punctualCount = i32(lights.count.y);
#ifdef USE_SHADOW
#ifdef USE_DETAIL_MAPS
    let shadowNormal = meshNormal;
#else
    let shadowNormal = normal;
#endif
    let shadow = shadowFactor(shadowNormal, in.worldPosition);
#ifdef SHADOW_ATLAS
    let shadowLight = i32(shadows.info.x);
#else
    let shadowLight = i32(frame.shadowParams.w);
#endif
#else
    let shadow = 1.0;
    let shadowLight = -1;
#endif
#ifdef STANDARD_SHADING
    let V = normalize(frame.cameraPosition.xyz - in.worldPosition);
    let roughness = clamp(surfaceRoughness, 0.03, 1.0);
    let metalness = clamp(surfaceMetalness, 0.0, 1.0);
    let alpha = roughness * roughness;
    let diffuseColor = base.rgb * (1.0 - metalness);
    let f0 = mix(vec3f(0.04), base.rgb, metalness);
    let NoV = max(dot(normal, V), 1e-4);
    let reflected = reflect(-V, normal);
    var skyReflection = mix(lights.ground.rgb, lights.sky.rgb, reflected.y * 0.5 + 0.5) + lights.ambient.rgb;
#ifdef USE_ENVIRONMENT
    skyReflection += environmentReflection(reflected, roughness);
#endif
    var lit = ambient * diffuseColor + skyReflection * occlusion * environmentBRDF(f0, roughness, NoV);
    for (var i = 0; i < directionalCount; i++) {
        let visibility = select(1.0, shadow, i == shadowLight);
#ifdef CALL_LIGHT
        lit += light(hook, BrioLight(lights.dirDirection[i].xyz, lights.dirColor[i].rgb, visibility));
#else
        lit += shadeStandard(normal, V, lights.dirDirection[i].xyz, lights.dirColor[i].rgb * visibility, diffuseColor, f0, alpha);
#endif
    }
    for (var k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        let i = i32(material.lightSet[k >> 2u][k & 3]);
        if (i < 0 || i >= punctualCount) { break; }
        var toLight = lights.punctualPosition[i].xyz - in.worldPosition;
        let dist = max(length(toLight), 1e-4);
        toLight /= dist;
        let radiance = lights.punctualColor[i].rgb * punctualAttenuation(i, dist, toLight);
        var visibility = 1.0;
#ifdef SHADOW_ATLAS
        visibility = punctualShadow(i, dist, toLight, shadowNormal, in.worldPosition);
#endif
#ifdef CALL_LIGHT
        lit += light(hook, BrioLight(toLight, radiance, visibility));
#else
        lit += shadeStandard(normal, V, toLight, radiance * visibility, diffuseColor, f0, alpha);
#endif
    }
    color = lit;
#else
    var irradiance = ambient;
#ifdef CALL_LIGHT
    // What light() gives has the color of the surface already
    var lit = vec3f(0.0);
    for (var i = 0; i < directionalCount; i++) {
        let visibility = select(1.0, shadow, i == shadowLight);
        lit += light(hook, BrioLight(lights.dirDirection[i].xyz, lights.dirColor[i].rgb, visibility));
    }
    for (var k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        let i = i32(material.lightSet[k >> 2u][k & 3]);
        if (i < 0 || i >= punctualCount) { break; }
        var toLight = lights.punctualPosition[i].xyz - in.worldPosition;
        let dist = max(length(toLight), 1e-4);
        toLight /= dist;
        var visibility = 1.0;
#ifdef SHADOW_ATLAS
        visibility = punctualShadow(i, dist, toLight, shadowNormal, in.worldPosition);
#endif
        lit += light(hook, BrioLight(toLight, lights.punctualColor[i].rgb * punctualAttenuation(i, dist, toLight), visibility));
    }
#else
#ifdef VERTEX_LIGHT
    irradiance += in.light + in.shadowedLight * shadow;
#else
#ifdef TOON_SHADING
    let toonEdge = length(fwidth(normal));
#endif
    for (var i = 0; i < directionalCount; i++) {
        let visibility = select(1.0, shadow, i == shadowLight);
        var lambert = max(dot(normal, lights.dirDirection[i].xyz), 0.0);
#ifdef TOON_SHADING
        lambert = toonLight(lambert, toonSteps, toonEdge);
#endif
        irradiance += lights.dirColor[i].rgb * (lambert * visibility);
    }
    for (var k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        let i = i32(material.lightSet[k >> 2u][k & 3]);
        if (i < 0 || i >= punctualCount) { break; }
        var toLight = lights.punctualPosition[i].xyz - in.worldPosition;
        let dist = max(length(toLight), 1e-4);
        toLight /= dist;
        var lambert = max(dot(normal, toLight), 0.0);
#ifdef TOON_SHADING
        lambert = toonLight(lambert, toonSteps, toonEdge);
#endif
#ifdef SHADOW_ATLAS
        lambert *= punctualShadow(i, dist, toLight, shadowNormal, in.worldPosition);
#endif
        irradiance += lights.punctualColor[i].rgb * (lambert * punctualAttenuation(i, dist, toLight));
    }
#endif
#endif
    color *= irradiance;
#ifdef CALL_LIGHT
    color += lit;
#endif
#endif
#endif
    color += emissive;
    let fogMode = frame.fogColor.w;
    if (fogMode > 0.5) {
        let dist = length(frame.cameraPosition.xyz - in.worldPosition);
        var fog: f32;
        if (fogMode < 1.5) { fog = clamp((dist - frame.fogParams.x) / max(frame.fogParams.y - frame.fogParams.x, 1e-4), 0.0, 1.0); }
        else if (fogMode < 2.5) { fog = 1.0 - exp(-frame.fogParams.z * dist); }
        else { fog = 1.0 - exp(-(frame.fogParams.z * dist) * (frame.fogParams.z * dist)); }
#ifdef USE_PARTICLES
        color = mix(color, frame.fogColor.rgb * (1.0 - in.additive), fog);
#else
        color = mix(color, frame.fogColor.rgb, fog);
#endif
    }
    color = toneMap(color * frame.cameraPosition.w, frame.fogParams.w);
    // Premultiplied output: sRGB-encoded for the canvas, linear for a render target (its storage encodes)
    let outColor = select(color, linearToSrgb(color), frame.timeParams.y > 0.5);
#ifdef USE_PARTICLES
    return vec4f(outColor * base.a, base.a * (1.0 - in.additive));
#else
    // What does not blend covers the pixel, whatever its alpha: else the page, or the last frame, would show through
    let cover = select(base.a, 1.0, (u32(material.more.x) & ${FLAG_SOLID}u) != 0u);
    return vec4f(outColor * cover, cover);
#endif
}`;

/** Depth-only vertex shader of the shadow pass. @internal */
export const DEPTH_WGSL = `
@group(0) @binding(0) var<uniform> lightViewProj: mat4x4f;
@vertex fn vs(@location(0) position: vec3f, @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f) -> @builtin(position) vec4f {
    return lightViewProj * (mat4x4f(w0, w1, w2, w3) * vec4f(position, 1.0));
}`;

/** `DEPTH_WGSL` for skinned casters. @internal */
export const SKINNED_DEPTH_WGSL = `
@group(0) @binding(0) var<uniform> lightViewProj: mat4x4f;
${skinning(1)}
struct SkinnedVertex {
    @location(0) position: vec3f,
    @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f,
    @location(11) joints: vec4u, @location(12) weights: vec4f, @location(13) skinBase: f32,
};
@vertex fn vs(in: SkinnedVertex) -> @builtin(position) vec4f {
    var position = in.position;
    var normal = vec3f(0.0);
    skinVertex(&position, &normal, in.joints, in.weights, in.skinBase);
    return lightViewProj * (mat4x4f(in.w0, in.w1, in.w2, in.w3) * vec4f(position, 1.0));
}`;

/**
 * The error material: a solid, unlit magenta drawn instead of a built-in variant that failed, so a broken variant is
 * visible on screen instead of silently missing (D-07).
 *
 * @internal
 */
export const ERROR_MATERIAL_WGSL = `${PASS}
@vertex fn vs(@location(0) position: vec3f, @location(3) w0: vec4f, @location(4) w1: vec4f, @location(5) w2: vec4f, @location(6) w3: vec4f) -> @builtin(position) vec4f {
    return frame.viewProj * (mat4x4f(w0, w1, w2, w3) * vec4f(position, 1.0));
}
@fragment fn fs() -> @location(0) vec4f { return vec4f(1.0, 0.0, 1.0, 1.0); }`;

/** Draws the panorama of `BrioCamera3D.sky`. @internal */
export const SKY_WGSL = skyWgsl(PASS);

/** Fills the scissor rectangle with a color (WebGPU has no region-limited clear). @internal */
export const FILL_WGSL = `
@group(0) @binding(0) var<uniform> color: vec4f;
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 0.0, 1.0);
}
@fragment fn fs() -> @location(0) vec4f { return color; }`;

/** Clears the depth of the viewport, for a pass that keeps the rest of its texture. @internal */
export const CLEAR_DEPTH_WGSL = `
@vertex fn vs(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
    return vec4f(f32(i & 1u) * 4.0 - 1.0, f32(i >> 1u) * 4.0 - 1.0, 1.0, 1.0);
}`;

/** Draws one mip level from the level above it. @internal */
export const MIPMAP_WGSL = `
@group(0) @binding(0) var source: texture_2d<f32>;
@group(0) @binding(1) var linearSampler: sampler;
struct V { @builtin(position) p: vec4f, @location(0) uv: vec2f };
@vertex fn vs(@builtin(vertex_index) i: u32) -> V {
    let uv = vec2f(f32(i & 1u) * 2.0, f32(i >> 1u) * 2.0);
    return V(vec4f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0, 0.0, 1.0), uv);
}
@fragment fn fs(v: V) -> @location(0) vec4f { return textureSample(source, linearSampler, v.uv); }`;

/**
 * WGSL of the sprite batches of `slots` images. One image, the most common batch, is read without branches; with more,
 * the slot differs between pixels of one draw, so the derivatives are taken before the branch. No helper function takes
 * a texture and a sampler: a compatibility device allows 16 pairs, and it counts every pair such a function could get.
 *
 * @internal
 * @param slots Images (and samplers) bound to the batch
 */
export function buildSpriteWgsl(slots: number): string {
    const indices = Array.from({ length: slots }, (_, i) => i);
    const bindings = indices.map(
        (i) => `@group(1) @binding(${i * 2}) var image${i}: texture_2d<f32>;
@group(1) @binding(${i * 2 + 1}) var sampler${i}: sampler;`,
    );
    const cases = indices.map((i) => {
        const uv = `inside(v, vec2f(textureDimensions(image${i})))`;
        const read = `return textureSampleGrad(image${i}, sampler${i}, ${uv}, dx, dy) * v.color;`;
        return `        ${i === slots - 1 ? "default" : `case ${i}u`}: { ${read} }`;
    });
    const body =
        slots === 1
            ? "    return textureSample(image0, sampler0, inside(v, vec2f(textureDimensions(image0)))) * v.color;"
            : `    let dx = dpdx(v.uv);
    let dy = dpdy(v.uv);
    switch v.slot {
${cases.join("\n")}
    }`;
    return `
struct Run { invSize: vec4f };
@group(0) @binding(0) var<uniform> run: Run;
${bindings.join("\n")}
struct V {
    @builtin(position) p: vec4f, @location(0) uv: vec2f,
    @location(1) @interpolate(flat, either) uvRect: vec4f, @location(2) @interpolate(flat, either) color: vec4f,
    @location(3) @interpolate(flat, either) slot: u32,
};
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) origin: vec2f, @location(1) edges: vec4f, @location(2) uvRect: vec4f, @location(3) look: vec2f, @location(4) packed: f32) -> V {
    let corner = vec2f(f32(i & 1u), f32(i >> 1u));
    let p = origin + edges.xy * corner.x + edges.zw * corner.y;
    let rgb = u32(packed);
    let tint = vec3f(vec3u(rgb >> 16u, (rgb >> 8u) & 255u, rgb & 255u)) / 255.0;
    let slot = u32(look.y);
    // Premultiplied: without its alpha, a color is added to the picture and hides nothing
    let color = vec4f(tint, select(1.0, 0.0, slot >= ${ADDITIVE_SLOT}u)) * look.x;
    return V(vec4f(p.x * run.invSize.x - 1.0, 1.0 - p.y * run.invSize.y, 0.0, 1.0), mix(uvRect.xy, uvRect.zw, corner),
        uvRect, color, slot % ${ADDITIVE_SLOT}u);
}
// Like drawImage() with a source rectangle, filtering never reads texels outside it
fn inside(v: V, size: vec2f) -> vec2f {
    let low = v.uvRect.xy + 0.5 / size;
    return clamp(v.uv, low, max(low, v.uvRect.zw - 0.5 / size));
}
@fragment fn fs(v: V) -> @location(0) vec4f {
${body}
}`;
}

/**
 * WGSL of the sprites of a batch with lights: the images in slots like `buildSpriteWgsl()`, their normal maps after them,
 * and the lights in a bind group of their own.
 *
 * @internal
 */
export function buildLitSpriteWgsl(): string {
    const slots = Array.from({ length: SPRITE_TEXTURE_SLOTS }, (_, i) => i);
    const read = (images: string): string =>
        slots
            .map((i) => {
                const label = i === SPRITE_TEXTURE_SLOTS - 1 ? "default" : `case ${i}u`;
                const uv = `inside(v, vec2f(textureDimensions(image${i})))`;
                return `        ${label}: { return textureSampleGrad(${images}${i}, sampler${i}, ${uv}, dx, dy); }`;
            })
            .join("\n");
    return `
struct Run { invSize: vec4f };
@group(0) @binding(0) var<uniform> run: Run;
${slots
    .map(
        (i) => `@group(1) @binding(${i * 2}) var image${i}: texture_2d<f32>;
@group(1) @binding(${i * 2 + 1}) var sampler${i}: sampler;
@group(1) @binding(${SPRITE_TEXTURE_SLOTS * 2 + i}) var normals${i}: texture_2d<f32>;`,
    )
    .join("\n")}
${spriteLightsWgsl("u_", 2)}
struct V {
    @builtin(position) p: vec4f, @location(0) uv: vec2f,
    @location(1) @interpolate(flat, either) uvRect: vec4f, @location(2) @interpolate(flat, either) color: vec4f,
    @location(3) @interpolate(flat, either) look: u32, @location(4) at: vec2f,
    @location(5) @interpolate(flat, either) axes: vec4f,
};
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) origin: vec2f, @location(1) edges: vec4f, @location(2) uvRect: vec4f, @location(3) look: vec2f, @location(4) packed: f32) -> V {
    let corner = vec2f(f32(i & 1u), f32(i >> 1u));
    let p = origin + edges.xy * corner.x + edges.zw * corner.y;
    let rgb = u32(packed);
    let tint = vec3f(vec3u(rgb >> 16u, (rgb >> 8u) & 255u, rgb & 255u)) / 255.0;
    let flags = u32(look.y);
    // Premultiplied: without its alpha, a color is added to the picture and hides nothing
    let color = vec4f(tint, select(1.0, 0.0, (flags & ${ADDITIVE_SLOT}u) != 0u)) * look.x;
    return V(vec4f(p.x * run.invSize.x - 1.0, 1.0 - p.y * run.invSize.y, 0.0, 1.0), mix(uvRect.xy, uvRect.zw, corner),
        uvRect, color, flags, p, vec4f(normalize(edges.xy), normalize(edges.zw)));
}
// Like drawImage() with a source rectangle, filtering never reads texels outside it
fn inside(v: V, size: vec2f) -> vec2f {
    let low = v.uvRect.xy + 0.5 / size;
    return clamp(v.uv, low, max(low, v.uvRect.zw - 0.5 / size));
}
fn colorOf(v: V, dx: vec2f, dy: vec2f) -> vec4f {
    switch v.look % ${ADDITIVE_SLOT}u {
${read("image")}
    }
}
fn reliefOf(v: V, dx: vec2f, dy: vec2f) -> vec4f {
    switch v.look % ${ADDITIVE_SLOT}u {
${read("normals")}
    }
}
@fragment fn fs(v: V) -> @location(0) vec4f {
    let dx = dpdx(v.uv);
    let dy = dpdy(v.uv);
    var color = colorOf(v, dx, dy);
    // An additive sprite is light itself
    if ((v.look & ${ADDITIVE_SLOT}u) == 0u) {
        var normal = vec3f(0.0);
        if ((v.look & ${NORMAL_SLOT}u) != 0u) {
            let n = reliefOf(v, dx, dy).xyz * 2.0 - 1.0;
            // Green points up, and the axis of the image down
            normal = normalize(vec3f(n.x * v.axes.xy - n.y * v.axes.zw, max(n.z, 0.01)));
        }
        color = vec4f(min(color.rgb * u_lightAt(v.at, normal), vec3f(color.a)), color.a);
    }
    return color * v.color;
}`;
}

/** Bindings and built-ins of both canvas hooks; engine names start with `brio_`, which hooks may not use. */
const CANVAS_COMMON = `struct brio_Run { invSize: vec4f };
@group(0) @binding(0) var<uniform> brio_run: brio_Run;
var<private> TIME: f32;
var<private> RESOLUTION: vec2f;
// The box of the sprite in the world: its corner and its edges
var<private> brio_base: vec2f;
var<private> brio_axes: vec4f;
fn spriteToWorld(place: vec2f) -> vec2f { return brio_base + brio_axes.xy * place.x + brio_axes.zw * place.y; }
fn worldToSprite(place: vec2f) -> vec2f {
    let area = brio_axes.x * brio_axes.w - brio_axes.y * brio_axes.z;
    if (area == 0.0) { return vec2f(0.0); }
    let at = place - brio_base;
    return vec2f(at.x * brio_axes.w - at.y * brio_axes.z, at.y * brio_axes.x - at.x * brio_axes.y) / area;
}
struct brio_V {
    @builtin(position) p: vec4f, @location(0) box: vec2f,
    @location(1) @interpolate(flat, either) rect: vec4f, @location(2) @interpolate(flat, either) opacity: f32,
    @location(3) @interpolate(flat, either) base: vec2f, @location(4) @interpolate(flat, either) axes: vec4f,
};`;

const CANVAS_VERTEX = `${CANVAS_COMMON}
// Canvas pixels to the world: the two axes, and the origin
struct brio_View { axes: vec4f, base: vec4f };
@group(2) @binding(2) var<uniform> brio_view: brio_View;
#ifdef HOOK_PARAMETERS
@group(2) @binding(1) var<uniform> parameters: BrioParameters;
#endif
${VERTEX_HOOK_MARKER}
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) origin: vec2f, @location(1) edges: vec4f, @location(2) uvRect: vec4f, @location(3) look: vec2f, @location(4) grid: f32) -> brio_V {
    TIME = brio_run.invSize.z;
    RESOLUTION = 2.0 / brio_run.invSize.xy;
    // A strip of rows of cells, which starts at vertex 1 (gridVertices())
    let cells = vec2i(i32(grid) % 256, i32(grid) / 256);
    let across = 2 * cells.x + 4;
    let k = clamp(i32(i) % across - 1, 0, across - 3);
    let box = vec2f(f32(k >> 1u), f32(i32(i) / across + (k & 1))) / vec2f(cells);
    let toWorld = mat2x2f(brio_view.axes.xy, brio_view.axes.zw);
    brio_base = toWorld * origin + brio_view.base.xy;
    brio_axes = vec4f(toWorld * edges.xy, toWorld * edges.zw);
    var corner = box;
#ifdef USE_HOOK
    vertex(&corner);
#endif
    let p = origin + edges.xy * corner.x + edges.zw * corner.y;
    return brio_V(vec4f(p.x * brio_run.invSize.x - 1.0, 1.0 - p.y * brio_run.invSize.y, 0.0, 1.0), box, uvRect, look.x, brio_base, brio_axes);
}`;

const CANVAS_FRAGMENT = `${CANVAS_COMMON}
${spriteLightsWgsl("brio_", 3)}
@group(1) @binding(0) var brio_image: texture_2d<f32>;
@group(1) @binding(1) var brio_sampler: sampler;
var<private> UV: vec2f;
var<private> SCREEN_UV: vec2f;
var<private> SPRITE_SIZE: vec2f;
var<private> brio_rect: vec4f;
var<private> brio_dx: vec2f;
var<private> brio_dy: vec2f;
fn sampleSprite(uv: vec2f) -> vec4f {
    if (any(uv < vec2f(0.0)) || any(uv > vec2f(1.0))) { return vec4f(0.0); }
    // Like drawImage() with a source rectangle, filtering never reads texels outside it
    let inner = min(0.5 / SPRITE_SIZE, vec2f(0.5));
    let at = mix(brio_rect.xy, brio_rect.zw, clamp(uv, inner, 1.0 - inner));
    // The hook may sample in a branch: the derivatives were taken before it
    let texel = textureSampleGrad(brio_image, brio_sampler, at, brio_dx, brio_dy);
    if (texel.a <= 0.0) { return vec4f(0.0); }
    return vec4f(texel.rgb / texel.a, texel.a);
}
#ifdef HOOK_PARAMETERS
@group(2) @binding(0) var<uniform> parameters: BrioParameters;
#endif
${SURFACE_HOOK_MARKER}
@fragment fn fs(v: brio_V) -> @location(0) vec4f {
    let span = v.rect.zw - v.rect.xy;
    brio_dx = dpdx(v.box) * span;
    brio_dy = dpdy(v.box) * span;
    brio_rect = v.rect;
    brio_base = v.base;
    brio_axes = v.axes;
    TIME = brio_run.invSize.z;
    RESOLUTION = 2.0 / brio_run.invSize.xy;
    // Samples of a covered edge pixel can lie outside the box, where the image does not continue
    UV = clamp(v.box, vec2f(0.0), vec2f(1.0));
    SCREEN_UV = v.p.xy * brio_run.invSize.xy * 0.5;
    SPRITE_SIZE = span * vec2f(textureDimensions(brio_image));
    var color = sampleSprite(UV);
#ifdef USE_HOOK
    fragment(&color);
#endif
    color = clamp(color, vec4f(0.0), vec4f(1.0));
    if (brio_lights[0].w >= 0.0) {
        color = vec4f(min(color.rgb * brio_lightAt(v.p.xy, vec3f(0.0)), vec3f(1.0)), color.a);
    }
    return vec4f(color.rgb * color.a, color.a) * v.opacity;
}`;

/**
 * WGSL of a sprite batch drawn with the hooks of a `BrioShader` whose domain is `"canvas"`, the twin of
 * `buildCanvasShaderSources()`. Two modules, since both hooks may declare a `BrioParameters`.
 *
 * @internal
 * @param hooks WGSL hooks
 */
export function buildCanvasWgsl(hooks: BrioShaderHooks): WgslSources {
    const build = (
        source: string,
        marker: string,
        hook: string | undefined,
    ): { code: string; hookOffset: number } => {
        const defines = new Set(["CANVAS_SHADER"]);
        if (hook) defines.add("USE_HOOK");
        if (hook && PARAMETERS_STRUCT.test(hook)) defines.add("HOOK_PARAMETERS");
        return insertHook(
            preprocessWgsl(source, defines),
            marker,
            hook,
            defines,
            CANVAS_INFLUENCES,
        );
    };
    const vertex = build(CANVAS_VERTEX, VERTEX_HOOK_MARKER, hooks.vertex);
    const fragment = build(CANVAS_FRAGMENT, SURFACE_HOOK_MARKER, hooks.fragment);
    return {
        vertex: vertex.code,
        fragment: fragment.code,
        vertexHookOffset: vertex.hookOffset,
        fragmentHookOffset: fragment.hookOffset,
    };
}

/**
 * WGSL of the raster planes, the twin of the shaders of `WebGL2PlaneRenderer`: every pixel reads the record of its
 * line and walks along it, with the gradients of the table, so filtering is right even where lines jump.
 *
 * @internal
 */
export const PLANE_WGSL = `
${spriteLightsWgsl("u_", 2)}
struct Run { invSize: vec4f };
@group(0) @binding(0) var<uniform> run: Run;
@group(1) @binding(0) var image: texture_2d<f32>;
@group(1) @binding(1) var imageSampler: sampler;
@group(1) @binding(2) var table: texture_2d<f32>;
struct V {
    @builtin(position) p: vec4f, @location(0) pos: vec2f,
    @location(1) @interpolate(flat, either) height: f32,
    // One over the plane size (2), table units per pixel, lines
    @location(2) @interpolate(flat, either) plane: vec4f,
    @location(3) @interpolate(flat, either) fog: vec4f,
    @location(4) @interpolate(flat, either) repeats: f32, @location(5) at: vec2f,
};
@vertex fn vs(@builtin(vertex_index) i: u32, @location(0) rect: vec4f, @location(1) plane: vec4f, @location(2) fog: vec4f, @location(3) repeats: f32) -> V {
    let pos = vec2f(f32(i & 1u), f32(i >> 1u)) * rect.zw;
    let p = rect.xy + pos;
    return V(vec4f(p.x * run.invSize.x - 1.0, 1.0 - p.y * run.invSize.y, 0.0, 1.0), pos, rect.w, plane, fog, repeats, p);
}
@fragment fn fs(v: V) -> @location(0) vec4f {
    let lines = i32(v.plane.w);
    let perPixel = v.plane.w / v.height;
    let line = clamp(i32(v.pos.y * perPixel), 0, lines - 1);
    let place = textureLoad(table, vec2i(0, line), 0);
    let look = textureLoad(table, vec2i(1, line), 0);
    if (look.x <= 0.0) { return vec4f(0.0); }
    let x = v.pos.x * v.plane.z;
    let other = select(max(line - 1, 0), line + 1, line + 1 < lines);
    let next = textureLoad(table, vec2i(0, other), 0);
    let uv = (place.xy + place.zw * x) * v.plane.xy;
    let dx = place.zw * v.plane.z * v.plane.xy;
    let dy = ((next.xy + next.zw * x) * v.plane.xy - uv) * perPixel;
    var color = textureSampleGrad(image, imageSampler, uv, dx, dy);
    if (v.repeats < 0.5 && (any(uv < vec2f(0.0)) || any(uv >= vec2f(1.0)))) { color = vec4f(0.0); }
    var faded = mix(color.rgb, v.fog.rgb * color.a, clamp(look.y, 0.0, 1.0));
    if (u_lights[0].w >= 0.0) { faded = min(faded * u_lightAt(v.at, vec3f(0.0)), vec3f(color.a)); }
    return vec4f(faded, color.a) * min(look.x, 1.0) * v.fog.a;
}`;

/** WGSL modules of one shader variant, and where the user's hooks start in them. @internal */
export interface WgslSources {
    vertex: string;
    fragment: string;
    /** Lines before the hook in the vertex module (compiler messages minus this are lines of the hook). */
    vertexHookOffset: number;
    /** Lines before the hook in the fragment module. */
    fragmentHookOffset: number;
}

/**
 * WGSL sources of the variant with feature bits `features` (`FEATURE_*`), shared by the pipeline cache and the browser
 * test that compiles every variant.
 *
 * @internal
 * @param features `FEATURE_*` bits, with `FEATURE_TINT`
 * @param hooks WGSL hooks of a `BrioShader`
 */
export function buildWgslSources(features: number, hooks?: BrioShaderHooks): WgslSources {
    const defines = new Set<string>();
    if (features & FEATURE_MAP) defines.add("USE_MAP");
    if (features & FEATURE_LIT) defines.add("USE_LIGHTING");
    if (features & FEATURE_FLAT) defines.add("FLAT_SHADED");
    if (features & FEATURE_ALPHA_TEST) defines.add("USE_ALPHA_TEST");
    if (features & FEATURE_STANDARD) defines.add("STANDARD_SHADING");
    if (features & FEATURE_TOON) defines.add("TOON_SHADING");
    const cast = (features & FEATURE_CAST) !== 0;
    const surface = cast ? undefined : hooks?.fragment;
    const lights = definesLight(surface);
    // light() shades each pixel
    if (features & FEATURE_VERTEX_LIGHT && !lights) defines.add("VERTEX_LIGHT");
    if (features & FEATURE_SHADOW) defines.add("USE_SHADOW");
    if (features & FEATURE_SHADOW_ATLAS) defines.add("SHADOW_ATLAS");
    if (features & FEATURE_ENVIRONMENT) defines.add("USE_ENVIRONMENT");
    if (features & FEATURE_PREMULTIPLIED_MAP) defines.add("PREMULTIPLIED_MAP");
    if (features & FEATURE_DETAIL_MAPS) defines.add("USE_DETAIL_MAPS");
    if (features & FEATURE_TINT) defines.add("USE_TINT");
    if (features & FEATURE_VERTEX_COLORS) defines.add("USE_VERTEX_COLORS");
    if (features & FEATURE_UVS2) defines.add("USE_UVS2");
    if (features & FEATURE_TANGENTS) defines.add("USE_TANGENTS");
    if (features & FEATURE_SKINNED) defines.add("USE_SKINNING");
    if (features & FEATURE_PARTICLES) defines.add("USE_PARTICLES");
    if (hooks?.vertex) {
        defines.add("USE_VERTEX_HOOK");
        const clips = definesFunction(hooks.vertex, "clip");
        if (clips) defines.add("CALL_CLIP");
        // With neither of them, the compiler says what is missing
        if (!clips || definesFunction(hooks.vertex, "vertex")) defines.add("CALL_VERTEX");
    }
    if (cast) defines.add("SHADOW_PASS");
    if (surface) {
        defines.add("USE_SURFACE_HOOK");
        if (lights) defines.add("CALL_LIGHT");
        // With neither of them, the compiler says what is missing
        if (!lights || definesFunction(surface, "surface")) defines.add("CALL_SURFACE");
    }
    const textures = textureParameters(hooks, "wgsl");
    const bound = (hook: string | undefined): string | undefined =>
        bindTextureParameters(hook, textures, TEXTURE_PARAMETER_BINDING);
    const vertex = stage(VERTEX, VERTEX_HOOK_MARKER, bound(hooks?.vertex), "VERTEX", defines);
    const fragment = stage(
        cast ? CAST_FRAGMENT : FRAGMENT,
        SURFACE_HOOK_MARKER,
        bound(surface),
        "FRAGMENT",
        defines,
    );
    return {
        vertex: vertex.code,
        fragment: fragment.code,
        vertexHookOffset: vertex.hookOffset,
        fragmentHookOffset: fragment.hookOffset,
    };
}

/** One stage of a surface shader, with its hook and the varyings that the hook declares. */
function stage(
    source: string,
    marker: string,
    hook: string | undefined,
    name: "VERTEX" | "FRAGMENT",
    shared: ReadonlySet<string>,
): { code: string; hookOffset: number } {
    const defines = new Set(shared);
    // An include tests these names for what only one of the stages can read, as the GLSL stages do
    defines.delete(name === "VERTEX" ? "USE_SURFACE_HOOK" : "USE_VERTEX_HOOK");
    if (hook && PARAMETERS_STRUCT.test(hook)) defines.add(`${name}_PARAMETERS`);
    const varyings = varyingFields(hook);
    if (varyings.length > 0) defines.add("USE_VARYINGS");
    const fields = varyings.map(
        ({ type }, i) => `    @location(${VARYINGS_LOCATION + i}) brio_${i}: ${type},`,
    );
    const writes = varyings.map(({ name: field }, i) => `    out.brio_${i} = varyings.${field};`);
    const reads = varyings.map(({ name: field }, i) => `    varyings.${field} = in.brio_${i};`);
    const code = preprocessWgsl(source, defines);
    const built = insertHook(code, marker, hook, defines, SURFACE_INFLUENCES);
    built.code = built.code
        .replace(VARYINGS_MARKER, () => fields.join("\n"))
        .replace(VARYINGS_OUT_MARKER, () => writes.join("\n"))
        .replace(VARYINGS_IN_MARKER, () => reads.join("\n"));
    return built;
}

const VARYINGS_STRUCT = /\bstruct\s+BrioVaryings\s*\{([^}]*)\}/;
const PARAMETERS_STRUCT = /\bstruct\s+BrioParameters\s*\{([^}]*)\}/;

/** Name, type and floats of each field of a struct that a WGSL hook declares for the engine to fill or to carry. */
function structFields(
    source: string | undefined,
    pattern: RegExp,
    struct: string,
): { name: string; type: string; size: number }[] {
    const fields: { name: string; type: string; size: number }[] = [];
    const code = (source ?? "").replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    const body = pattern.exec(code)?.[1];
    if (body === undefined) return fields;
    for (const field of body.split(",")) {
        const text = field.trim();
        if (text === "") continue;
        const match = /^(\w+)\s*:\s*(?:(f32)|vec([234])(?:f|\s*<\s*f32\s*>))$/.exec(text);
        if (!match) {
            throw new Error(
                `${struct} field '${text}' is not supported: use f32, vec2f, vec3f or vec4f.`,
            );
        }
        const size = match[2] ? 1 : Number(match[3]);
        fields.push({ name: match[1], type: size === 1 ? "f32" : `vec${size}f`, size });
    }
    return fields;
}

/** Fields of the `struct BrioVaryings { ... }` of a hook: what goes from the vertex hook to the fragment hook. */
function varyingFields(source: string | undefined): { name: string; type: string }[] {
    const fields = structFields(source, VARYINGS_STRUCT, "BrioVaryings");
    if (fields.length > MAX_VARYINGS) {
        throw new Error(
            `BrioVaryings has ${fields.length} fields, more than the limit of ${MAX_VARYINGS}.`,
        );
    }
    return fields;
}

/** One field of a hook's `BrioParameters` struct. @internal */
export interface ParameterField {
    /** Name of the field, and of the `material.parameters` entry written into it. */
    readonly name: string;
    /** Floats it holds (1 to 4). */
    readonly size: number;
    /** Offset in floats, by the WGSL uniform layout rules. */
    readonly offset: number;
}

/** Floats of the uniform range that holds the custom parameters of one hook. @internal */
export const MAX_PARAMETER_FLOATS = 64;

/**
 * Fields of the `struct BrioParameters { ... }` that a WGSL hook declares, laid out as the WGSL compiler does.
 *
 * @internal
 * @param source WGSL hook
 * @returns The fields, empty when the hook declares no parameters
 * @throws {Error} When a field has a type that `material.parameters` cannot fill, or the struct is too large
 */
export function parameterLayout(source: string | undefined): readonly ParameterField[] {
    const fields: ParameterField[] = [];
    let offset = 0;
    for (const { name, size } of structFields(source, PARAMETERS_STRUCT, "BrioParameters")) {
        // A vec3f aligns like a vec4f, and the next f32 may use its fourth component
        const align = size === 3 ? 4 : size;
        offset = Math.ceil(offset / align) * align;
        fields.push({ name, size, offset });
        offset += size;
    }
    if (offset > MAX_PARAMETER_FLOATS) {
        throw new Error(
            `BrioParameters holds ${offset} floats, more than the limit of ${MAX_PARAMETER_FLOATS}.`,
        );
    }
    return fields;
}
