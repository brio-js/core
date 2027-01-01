import { BrioConsole } from "../debugging/BrioConsole";
import type { BrioEnvironment } from "../assets/BrioEnvironment";
import { BrioMaterial, type ShaderParameterValue } from "../assets/BrioMaterial";
import { BrioMesh, type BrioMeshAttribute } from "../assets/BrioMesh";
import { BrioTexture } from "../assets/BrioTexture";
import type { BrioShader } from "../assets/BrioShader";
import { definesFunction, definesLight, glslHook } from "../assets/ShaderIncludes";
import { ENVIRONMENT_HEIGHT, ENVIRONMENT_WIDTH } from "../assets/environment/prefilter";
import { ViewportRect } from "../core/BrioViewport";
import type { Mat4 } from "../math/index";
import { BrioLight } from "../objects/BrioLight";
import {
    RenderBackend,
    RenderBackendStats,
    RenderBackendType,
    RenderCapabilities,
    RenderPassDescriptor,
    RenderPassParameters,
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type RasterPlaneDraw,
    type SpriteDraw,
    type UpscaleFilter,
    type RenderMemory,
    type SpriteImage,
    type RenderBackendOptions,
    type SpriteView,
} from "./contracts/RenderBackend";
import { INFLUENCE_BLOCK_FLOATS, INFLUENCE_BINDING_GL, SURFACE_INFLUENCES } from "./gpu/Influences";
import type { ShaderGlobalValues } from "./gpu/ShaderGlobalValues";
import { bindInfluences } from "./WebGL2CanvasShaders";
import { writeLightSet } from "./lightSelection";
import { CanvasComposite } from "./gpu/CanvasComposite";
import { ColorCache } from "./gpu/ColorCache";
import { DrawQueue, type DrawItem } from "./gpu/DrawQueue";
import {
    ENVIRONMENT_GLSL,
    packSkyDirections,
    SKY_FLOATS,
    SKY_FRAGMENT_GLSL,
    SKY_VERTEX_GLSL,
} from "./gpu/EnvironmentShaders";
import {
    LIGHTS_FLOATS,
    packBaseColor,
    packEmissive,
    packLights,
    packPassParameters,
    PASS_ENCODE,
    PASS_RESOLUTION,
    PASS_FLOATS,
    PASS_TONE_MAPPING,
    PASS_VIEW_PROJ,
} from "./gpu/FrameBlocks";
import {
    computeNormalMatrix,
    MAX_INSTANCES_PER_DRAW,
    MIN_AUTO_INSTANCES,
    packInstances,
    SKINNED_INSTANCE_FLOATS,
    wireframeIndices,
} from "./gpu/InstancePacking";
import {
    FEATURE_ALPHA_TEST,
    FEATURE_CAST,
    FEATURE_DETAIL_MAPS,
    FEATURE_FLAT,
    FEATURE_KEY_SPAN,
    FEATURE_LIT,
    FEATURE_MAP,
    FEATURE_PARTICLES,
    FEATURE_PREMULTIPLIED_MAP,
    FEATURE_SHADOW,
    FEATURE_ENVIRONMENT,
    FEATURE_SHADOW_ATLAS,
    FEATURE_SKINNED,
    FEATURE_TANGENTS,
    FEATURE_UVS2,
    FEATURE_VERTEX_COLORS,
    FEATURE_STANDARD,
    FEATURE_TOON,
    FEATURE_VERTEX_LIGHT,
    FLAG_SOLID,
    secondSurfaceParameter,
    surfaceFlags,
} from "./gpu/MaterialFeatures";
import {
    INSTANCE_FLOATS,
    type RenderSubmission,
    type SubmittedInstances,
} from "./gpu/RenderSubmission";
import { geometryBytes, GpuMemory, textureBytes } from "./gpu/GpuMemory";
import { packUVs, UVUpdates } from "./gpu/VertexUVs";
import { textureSampling } from "./gpu/TextureSampling";
import { SHADOW_BLOCK_FLOATS, ShadowAtlas } from "./gpu/ShadowAtlas";
import { BONE_ROW_FLOATS, BONE_TEXELS, BONES_PER_ROW, type SkinPalette } from "./gpu/SkinPalette";
import { loadedShaderOf } from "./gpu/ShaderDomain";
import { GlslCompileError } from "./gpu/ShaderReport";
import { SpriteRunRect } from "./gpu/SpritePacking";
import { isReduced, scaledSize } from "./gpu/SceneSize";
import { SRGB_GLSL, TONE_MAP_GLSL } from "./gpu/ToneMapping";
import { BrioFXAA } from "./effects/BrioFXAA";
import { WebGL2Effects } from "./WebGL2Effects";
import { WebGL2ScaledTarget } from "./WebGL2ScaledTarget";
import { isRenderTarget, renderTargetAttachment, type BrioRenderTarget } from "./BrioRenderTarget";
import { WebGL2PlaneRenderer } from "./WebGL2PlaneRenderer";
import {
    MAX_TEXTURE_PARAMETERS,
    textureParameters,
    textureValue,
    type TextureParameter,
} from "./gpu/TextureParameters";
import { uploadShaderParameters } from "./WebGL2ShaderParameters";
import { WebGL2SpriteBatcher } from "./WebGL2SpriteBatcher";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    LightingEnvironment,
    MAX_DIRECTIONAL_LIGHTS,
    MAX_LIGHTS_PER_DRAW,
    MAX_PUNCTUAL_LIGHTS,
    MAX_SHADOW_CASCADES,
    MAX_SHADOW_VIEWS,
} from "./lighting";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Uniform buffer binding point of the `BrioLights` block. */
const LIGHTS_BINDING = 0;
/** Uniform buffer binding point of the `BrioPass` block (camera position, fog, tone mapping, exposure). */
const PASS_BINDING = 1;
/** WebGL names of the wrap modes. */
const GL_WRAPS = { repeat: "REPEAT", mirror: "MIRRORED_REPEAT", clamp: "CLAMP_TO_EDGE" } as const;

/** Uniform buffer binding point of the `BrioShadows` block. */
const SHADOWS_BINDING = 2;
/** Capabilities before `init()` reads the device limits (WebGL2 guarantees 4 color attachments). */
const WEBGL2_CAPABILITIES: RenderCapabilities = Object.freeze({
    gpu: true,
    textures: true,
    depthBuffer: true,
    shadows: true,
    shadowMapReuse: true,
    customShaders: true,
    gpuTimer: true,
    maxColorAttachments: 4,
    floatRenderTargets: false,
    sprites2D: true,
    renderScale: true,
    effects: true,
});

/** Clear value of the extra color attachments of a render target. */
/** First texture unit of the detail maps, after the color map, the shadow map and the bones. */
const DETAIL_UNIT = 3;
/** Uniforms of the detail maps, by unit. */
const DETAIL_SAMPLERS = ["uNormalMap", "uSurfaceMap", "uOcclusionMap", "uEmissiveMap"] as const;
/** Unit of the light of the environment, and number of units that the backend uses. */
const ENVIRONMENT_UNIT = DETAIL_UNIT + DETAIL_SAMPLERS.length;
/** First unit of the textures that the hooks of a shader declare. */
const PARAMETER_UNIT = ENVIRONMENT_UNIT + 1;
const TEXTURE_UNITS = PARAMETER_UNIT + MAX_TEXTURE_PARAMETERS;
const ZERO_COLOR = new Float32Array(4);

/** Internal formats of `RenderTargetColorFormat`. */
const COLOR_FORMATS = {
    srgba8: 0x8c43, // SRGB8_ALPHA8
    rgba8: 0x8058, // RGBA8
    rgba16f: 0x881a, // RGBA16F
} as const;

/** GPU copy of one `BrioRenderTarget`. */
interface GpuRenderTarget {
    framebuffer: WebGLFramebuffer;
    colors: WebGLTexture[];
    depth: WebGLTexture | null;
    /** `BrioRenderTarget.version` the copy was allocated for. */
    version: number;
    /** Every color attachment, enabled while a pass clears them (multiple attachments only). */
    drawAll: number[] | undefined;
    /** Only the first attachment, enabled while built-in programs draw (they write one output). */
    drawFirst: number[] | undefined;
}
/** `gl.INVALID_INDEX`: returned by `getUniformBlockIndex` when a program does not use the block. */
const INVALID_INDEX = 0xffffffff;
/** Upper bound of anisotropic filtering samples requested for textures. */
const MAX_ANISOTROPY = 8;

/** Fixed attribute locations, so one VAO per mesh works with every program variant. */
const ATTR_POSITION = 0;
const ATTR_NORMAL = 1;
const ATTR_UV = 2;
/**
 * Per-instance world matrix of instanced draws: a `mat4` attribute takes locations 3 to 6 (with the normal matrix,
 * 3 to 9 are reserved for instancing, 10 for the instance tint; new mesh attributes go from 11).
 */
const ATTR_INSTANCE_WORLD = 3;
/** Per-instance normal matrix of instanced draws: a `mat3` attribute takes locations 7 to 9. */
const ATTR_INSTANCE_NORMAL = 7;
/**
 * Per-instance color tint of `BrioInstancedMesh` draws (linear RGB). Disabled in the other vertex arrays, so it reads
 * the constant white set in `#setupContext()`.
 */
const ATTR_INSTANCE_COLOR = 10;
/** Joint numbers and weights of a skinned mesh. */
const ATTR_JOINTS = 11;
const ATTR_WEIGHTS = 12;
/**
 * First joint matrix of the draw in the bone texture: a constant attribute for a single draw, one value per instance
 * for an instanced one.
 */
const ATTR_SKIN_BASE = 13;
/** Vertex attribute location of the color of a vertex. */
const ATTR_COLOR = 14;
/** Vertex attribute location of the tangent of a vertex, the last of the 16 that every device has. */
const ATTR_TANGENT = 15;
/** Instance buffer layout (`INSTANCE_FLOATS` per instance): world matrix (16), then normal matrix (9). */
const INSTANCE_STRIDE = INSTANCE_FLOATS * 4;

/** Instanced draw: the world and normal matrices come from per-instance attributes (vertex shader only). */
const FEATURE_INSTANCED = 128;

/**
 * GLSL sources of the program variant with feature bits `features` (`FEATURE_*`), shared by the program cache and
 * the offline shader validation test.
 *
 * @internal
 */
export function buildShaderSources(
    features: number,
    hooks?: { readonly fragment?: string; readonly vertex?: string },
): { vertex: string; fragment: string } {
    const defines: string[] = [];
    textureParameters(hooks, "glsl"); // throws when there are too many
    const lights = definesLight(hooks?.fragment);
    // light() shades each pixel
    if (lights) features &= ~FEATURE_VERTEX_LIGHT;
    if (features & FEATURE_MAP) defines.push("#define USE_MAP");
    if (features & FEATURE_LIT) defines.push("#define USE_LIGHTING");
    if (features & FEATURE_FLAT) defines.push("#define FLAT_SHADED");
    if (features & FEATURE_ALPHA_TEST) defines.push("#define USE_ALPHA_TEST");
    if (features & FEATURE_STANDARD) defines.push("#define STANDARD_SHADING");
    if (features & FEATURE_TOON) defines.push("#define TOON_SHADING");
    if (features & FEATURE_VERTEX_LIGHT) defines.push("#define VERTEX_LIGHT");
    if (features & FEATURE_SHADOW) defines.push("#define USE_SHADOW");
    if (features & FEATURE_SHADOW_ATLAS) defines.push("#define SHADOW_ATLAS");
    if (features & FEATURE_ENVIRONMENT) defines.push("#define USE_ENVIRONMENT");
    if (features & FEATURE_PREMULTIPLIED_MAP) defines.push("#define PREMULTIPLIED_MAP");
    if (features & FEATURE_DETAIL_MAPS) defines.push("#define USE_DETAIL_MAPS");
    let vertex = VERTEX_SHADER;
    let fragment = features & FEATURE_CAST ? CAST_FRAGMENT_SHADER : FRAGMENT_SHADER;
    const vertexDefines: string[] = [];
    if (features & FEATURE_CAST) vertexDefines.push("#define SHADOW_PASS");
    if (features & FEATURE_SKINNED) vertexDefines.push("#define USE_SKINNING");
    if (features & FEATURE_VERTEX_LIGHT) {
        vertexDefines.push("#define VERTEX_LIGHT");
        if (features & FEATURE_SHADOW) vertexDefines.push("#define USE_SHADOW");
        if (features & FEATURE_SHADOW_ATLAS) vertexDefines.push("#define SHADOW_ATLAS");
    }
    if (features & FEATURE_PARTICLES) {
        vertexDefines.push("#define USE_PARTICLES");
        defines.push("#define USE_PARTICLES");
    }
    if (features & (FEATURE_INSTANCED | FEATURE_PARTICLES)) {
        vertexDefines.push("#define USE_INSTANCING");
        // The fragment stage multiplies the per-instance color
        defines.push("#define USE_INSTANCING");
    }
    if (features & FEATURE_VERTEX_COLORS) {
        vertexDefines.push("#define USE_VERTEX_COLORS");
        defines.push("#define USE_VERTEX_COLORS");
    }
    if (features & FEATURE_UVS2) {
        vertexDefines.push("#define USE_UVS2");
        defines.push("#define USE_UVS2");
    }
    if (features & FEATURE_TANGENTS) {
        vertexDefines.push("#define USE_TANGENTS");
        defines.push("#define USE_TANGENTS");
    }
    if (hooks?.vertex) {
        vertexDefines.push("#define USE_VERTEX_HOOK");
        const clips = definesFunction(hooks.vertex, "clip");
        if (clips) vertexDefines.push("#define CALL_CLIP");
        // With neither of them, the compiler says what is missing
        if (!clips || definesFunction(hooks.vertex, "vertex")) {
            vertexDefines.push("#define CALL_VERTEX");
        }
        vertex = vertex.replace(VERTEX_HOOK_MARKER, () =>
            glslHook(hooks.vertex, SURFACE_INFLUENCES),
        );
    }
    if (hooks?.fragment && !(features & FEATURE_CAST)) {
        defines.push("#define USE_SURFACE_HOOK");
        if (lights) defines.push("#define CALL_LIGHT");
        // With neither of them, the compiler says what is missing
        if (!lights || definesFunction(hooks.fragment, "surface")) {
            defines.push("#define CALL_SURFACE");
        }
        // Source string 1 holds the hook, so driver errors report lines of the user's code
        fragment = fragment.replace(SURFACE_HOOK_MARKER, () =>
            glslHook(hooks.fragment, SURFACE_INFLUENCES),
        );
    }
    return {
        vertex: `#version 300 es\n${vertexDefines.join("\n")}\n${vertex}`,
        fragment: `#version 300 es\n${defines.join("\n")}\n${fragment}`,
    };
}

/**
 * Vertex-stage skinning, shared by the color and depth programs: averages the matrices of the four joints of the
 * vertex. The matrix also turns the normal, exact while bones are not stretched more along one axis than another.
 */
const SKINNING_GLSL = `
layout(location = ${ATTR_JOINTS}) in vec4 aJoints;
layout(location = ${ATTR_WEIGHTS}) in vec4 aWeights;
layout(location = ${ATTR_SKIN_BASE}) in float aSkinBase;
uniform highp sampler2D uBones;
void skinVertex(inout vec3 position, inout vec3 normal) {
    vec4 row0 = vec4(0.0);
    vec4 row1 = vec4(0.0);
    vec4 row2 = vec4(0.0);
    for (int i = 0; i < 4; i++) {
        float weight = aWeights[i];
        if (weight <= 0.0) continue;
        int joint = int(aSkinBase + aJoints[i] + 0.5);
        ivec2 at = ivec2((joint % ${BONES_PER_ROW}) * ${BONE_TEXELS}, joint / ${BONES_PER_ROW});
        row0 += weight * texelFetch(uBones, at, 0);
        row1 += weight * texelFetch(uBones, at + ivec2(1, 0), 0);
        row2 += weight * texelFetch(uBones, at + ivec2(2, 0), 0);
    }
    vec4 p = vec4(position, 1.0);
    position = vec3(dot(row0, p), dot(row1, p), dot(row2, p));
    normal = vec3(dot(row0.xyz, normal), dot(row1.xyz, normal), dot(row2.xyz, normal));
#ifdef USE_TANGENTS
    vec3 tangent = brio_tangent.xyz;
    brio_tangent.xyz = vec3(dot(row0.xyz, tangent), dot(row1.xyz, tangent), dot(row2.xyz, tangent));
#endif
}`;

/** Depth-only program of the shadow pass (positions transformed into the light's clip space). @internal */
export const SHADOW_DEPTH_SHADERS = {
    vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
uniform mat4 uLightViewProj;
uniform mat4 uWorld;
void main() {
    gl_Position = uLightViewProj * (uWorld * vec4(aPosition, 1.0));
}`,
    fragment: `#version 300 es
precision mediump float;
void main() {}`,
};

/**
 * Depth-only program of the shadow pass for instanced draws (R-08): the world matrix is an instance attribute.
 *
 * @internal
 */
export const SHADOW_DEPTH_INSTANCED_SHADERS = {
    vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(location = ${ATTR_INSTANCE_WORLD}) in mat4 aWorld;
uniform mat4 uLightViewProj;
void main() {
    gl_Position = uLightViewProj * (aWorld * vec4(aPosition, 1.0));
}`,
    fragment: SHADOW_DEPTH_SHADERS.fragment,
};

/**
 * Depth-only program of the shadow pass for skinned casters, one draw per caster or instanced.
 *
 * @param instanced Whether the world matrix is an instance attribute
 * @returns GLSL sources
 * @internal
 */
export function buildSkinnedDepthShaders(instanced: boolean): { vertex: string; fragment: string } {
    const world = instanced
        ? `layout(location = ${ATTR_INSTANCE_WORLD}) in mat4 aWorld;\n#define uWorld aWorld`
        : "uniform mat4 uWorld;";
    return {
        vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
${world}
uniform mat4 uLightViewProj;
${SKINNING_GLSL}
void main() {
    vec3 position = aPosition;
    vec3 normal = vec3(0.0);
    skinVertex(position, normal);
    gl_Position = uLightViewProj * (uWorld * vec4(position, 1.0));
}`,
        fragment: SHADOW_DEPTH_SHADERS.fragment,
    };
}

/**
 * Program of the error material: a solid, unlit magenta drawn instead of a built-in program that failed to compile
 * or link, so a broken variant is visible on screen instead of silently missing (D-07). @internal
 */
export const ERROR_MATERIAL_SHADERS = {
    vertex: `#version 300 es
layout(location = 0) in vec3 aPosition;
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
    vec4 uEnvironment;
};
uniform mat4 uWorld;
void main() {
    gl_Position = uViewProj * (uWorld * vec4(aPosition, 1.0));
}`,
    fragment: `#version 300 es
precision mediump float;
out vec4 fragColor;
void main() {
    fragColor = vec4(1.0, 0.0, 1.0, 1.0);
}`,
};

/** The lights of the pass, and which of them reach the draw. Read by the stage that computes the light. */
const LIGHTS_GLSL = `layout(std140) uniform BrioLights {
    vec4 uAmbient;
    vec4 uSkyColor;
    vec4 uGroundColor;
    vec4 uLightCount;
    vec4 uDirLightDirection[${MAX_DIRECTIONAL_LIGHTS}];
    vec4 uDirLightColor[${MAX_DIRECTIONAL_LIGHTS}];
    vec4 uPunctualPosition[${MAX_PUNCTUAL_LIGHTS}];
    vec4 uPunctualColor[${MAX_PUNCTUAL_LIGHTS}];
    vec4 uPunctualDirection[${MAX_PUNCTUAL_LIGHTS}];
    vec4 uPunctualCone[${MAX_PUNCTUAL_LIGHTS}];
};
// Indices of the point and spot lights of this draw, -1 after the last one
uniform vec4 uLightSet[${MAX_LIGHTS_PER_DRAW / 4}];`;

/** The shadow maps of a pass that has more than one (`ShadowAtlas.block`). */
const SHADOWS_GLSL = `layout(std140) uniform BrioShadows {
    // Index of the directional light that casts shadows, its cascades, size of a texel
    vec4 uShadowInfo;
    // From the world to the texture
    mat4 uShadowViews[${MAX_SHADOW_VIEWS}];
    // First and last place that a view may read
    vec4 uShadowRects[${MAX_SHADOW_VIEWS}];
    // Bias, normal bias, strength, and what the normal bias grows by with the distance to the light
    vec4 uShadowOffsets[${MAX_SHADOW_VIEWS}];
};`;

/** Light that arrives from a point or spot light. */
const ATTENUATION_GLSL = `// Distance falloff 1 / d^decay, windowed to zero at the range (KHR_lights_punctual), times the spot cone
float punctualAttenuation(int i, float dist, vec3 toLight) {
    float range = uPunctualPosition[i].w;
    float attenuation = 1.0 / max(pow(dist, uPunctualCone[i].y), 1e-4);
    if (range > 0.0) {
        float ratio = dist / range;
        float window = clamp(1.0 - ratio * ratio * ratio * ratio, 0.0, 1.0);
        attenuation *= window * window;
    }
    if (uPunctualColor[i].w > 1.5) {
        float cosAngle = dot(-toLight, uPunctualDirection[i].xyz);
        float cosOuter = uPunctualDirection[i].w;
        float t = clamp((cosAngle - cosOuter) / max(uPunctualCone[i].x - cosOuter, 1e-4), 0.0, 1.0);
        attenuation *= t * t;
    }
    return attenuation;
}`;

/** Line replaced by the `BrioShader` vertex hook. */
const VERTEX_HOOK_MARKER = "// <brio-vertex-hook>";
/** Line replaced by the `BrioShader` fragment (surface) hook. */
const SURFACE_HOOK_MARKER = "// <brio-surface-hook>";

const VERTEX_SHADER = `
layout(location = 0) in vec3 aPosition;
layout(location = 1) in vec3 aNormal;
#ifdef USE_UVS2
layout(location = 2) in vec4 aUvs;
#define aUv aUvs.xy
#define aUv2 aUvs.zw
out vec2 vUv2;
#else
layout(location = 2) in vec2 aUv;
#define aUv2 aUv
#endif
#ifdef USE_TANGENTS
layout(location = ${ATTR_TANGENT}) in vec4 aTangent;
out vec4 vTangent;
#endif
#ifdef USE_INSTANCING
// Instanced draw (R-08): one world and normal matrix per instance. Hooks that read uWorld keep working
layout(location = ${ATTR_INSTANCE_WORLD}) in mat4 aWorld;
layout(location = ${ATTR_INSTANCE_NORMAL}) in mat3 aNormalMatrix;
layout(location = ${ATTR_INSTANCE_COLOR}) in vec3 aInstanceColor;
out vec3 vInstanceColor;
#ifdef USE_PARTICLES
out vec4 vParticle;
out float vAdditive;
#endif
#define uWorld aWorld
#define uNormalMatrix aNormalMatrix
#else
uniform mat4 uWorld;
uniform mat3 uNormalMatrix;
#endif
#ifdef USE_VERTEX_COLORS
layout(location = ${ATTR_COLOR}) in vec4 aColor;
out vec4 vColor;
#endif
#ifdef SHADOW_PASS
uniform mat4 uLightViewProj;
#endif
out vec3 vNormal;
out vec3 vWorldPosition;
out vec2 vUv;
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
    vec4 uEnvironment;
};
#if defined(USE_TANGENTS) || defined(USE_VERTEX_HOOK)
vec4 brio_tangent;
#endif
#ifdef USE_SKINNING
${SKINNING_GLSL}
#endif
#ifdef USE_VERTEX_HOOK
#define TANGENT brio_tangent
#define UV2 aUv2
#define TIME uTimeParams.x
#define CAMERA_POSITION uCameraPosition.xyz
#define RESOLUTION uTimeParams.zw
#define WORLD_MATRIX uWorld
#define UV aUv
#define varying out
${VERTEX_HOOK_MARKER}
#endif
#ifdef VERTEX_LIGHT
// The light of the vertex, and apart from it that of the light with a shadow, which each pixel may cut off
out vec3 vLight;
out vec3 vShadowedLight;
#ifdef SHADOW_ATLAS
${SHADOWS_GLSL}
#elif defined(USE_SHADOW)
uniform vec4 uShadowParams;
#endif
${LIGHTS_GLSL}
${ATTENUATION_GLSL}
void lightVertex(vec3 normal) {
#ifdef SHADOW_ATLAS
    int shadowLight = int(uShadowInfo.x);
#elif defined(USE_SHADOW)
    int shadowLight = int(uShadowParams.w);
#else
    int shadowLight = -1;
#endif
    int directionalCount = int(uLightCount.x);
    int punctualCount = int(uLightCount.y);
    vLight = vec3(0.0);
    vShadowedLight = vec3(0.0);
    for (int i = 0; i < ${MAX_DIRECTIONAL_LIGHTS}; i++) {
        if (i >= directionalCount) break;
        vec3 light = uDirLightColor[i].rgb * max(dot(normal, uDirLightDirection[i].xyz), 0.0);
        if (i == shadowLight) vShadowedLight = light;
        else vLight += light;
    }
    for (int k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        int i = int(uLightSet[k >> 2][k & 3]);
        if (i < 0 || i >= punctualCount) break;
        vec3 toLight = uPunctualPosition[i].xyz - vWorldPosition;
        float dist = max(length(toLight), 1e-4);
        toLight /= dist;
        vLight += uPunctualColor[i].rgb * (max(dot(normal, toLight), 0.0) * punctualAttenuation(i, dist, toLight));
    }
}
#endif
#ifdef USE_PARTICLES
// The columns of aWorld hold a particle and not a matrix (SubmittedInstances.particles)
void main() {
    float turnCos = cos(aWorld[1].x);
    float turnSin = sin(aWorld[1].x);
    vec2 corner = aPosition.xy * vec2(1.0, aWorld[1].y) * aWorld[0].w;
    corner = vec2(turnCos * corner.x - turnSin * corner.y, turnSin * corner.x + turnCos * corner.y);
    // Axes of the camera from the matrix of the pass, so one set of particles serves every camera and eye. The last row
    // points forward under perspective and is zero without it; the first may lean toward it in an off-center frustum
    vec3 across = vec3(uViewProj[0].x, uViewProj[1].x, uViewProj[2].x);
    vec3 forward = vec3(uViewProj[0].w, uViewProj[1].w, uViewProj[2].w);
    vec3 up;
    float size = dot(forward, forward);
    if (size > 1e-12) {
        forward *= inversesqrt(size);
        across = normalize(across - forward * dot(across, forward));
        up = cross(across, forward);
    } else {
        across = normalize(across);
        up = normalize(vec3(uViewProj[0].y, uViewProj[1].y, uViewProj[2].y));
    }
    vWorldPosition = aWorld[0].xyz + across * corner.x + up * corner.y;
    vNormal = cross(across, up);
    vUv = mix(aWorld[2].xy, aWorld[2].zw, vec2(aPosition.x + 0.5, 0.5 - aPosition.y));
    vInstanceColor = aInstanceColor;
    vParticle = vec4(aWorld[3].rgb, aWorld[1].z);
    vAdditive = aWorld[3].w;
    gl_Position = uViewProj * vec4(vWorldPosition, 1.0);
}
#else
void main() {
    vec3 position = aPosition;
    vec3 normal = aNormal;
#ifdef USE_TANGENTS
    brio_tangent = aTangent;
#elif defined(USE_VERTEX_HOOK)
    brio_tangent = vec4(0.0);
#endif
#ifdef USE_SKINNING
    skinVertex(position, normal);
#endif
#ifdef CALL_VERTEX
    vertex(position, normal);
#endif
    vec4 worldPosition = uWorld * vec4(position, 1.0);
    vWorldPosition = worldPosition.xyz;
    vNormal = uNormalMatrix * normal;
    vUv = aUv;
#ifdef USE_UVS2
    vUv2 = aUv2;
#endif
#ifdef USE_TANGENTS
    // A matrix that mirrors turns the third axis of the frame around
    mat3 turn = mat3(uWorld);
    vTangent = vec4(turn * brio_tangent.xyz, determinant(turn) < 0.0 ? -brio_tangent.w : brio_tangent.w);
#endif
#ifdef USE_VERTEX_COLORS
    vColor = aColor;
#endif
#ifdef USE_INSTANCING
    vInstanceColor = aInstanceColor;
#endif
#ifdef VERTEX_LIGHT
    lightVertex(normalize(vNormal));
#endif
#ifdef SHADOW_PASS
    // clip() works in the space of the camera
    gl_Position = uLightViewProj * worldPosition;
#else
    vec4 clipPosition = uViewProj * worldPosition;
#ifdef CALL_CLIP
    clip(clipPosition);
#endif
    gl_Position = clipPosition;
#endif
}
#endif`;

/** Where a map is read, by its bit in `surfaceFlags()`. */
const MAP_UV_GLSL = `in vec2 vUv;
uniform int uFlags;
#ifdef USE_UVS2
in vec2 vUv2;
#define MAP_UV(map) ((uFlags & map) != 0 ? vUv2 : vUv)
#else
#define vUv2 vUv
#define MAP_UV(map) vUv
#endif`;

/** Fragment stage of a caster with a shape of its own (`FEATURE_CAST`): only what is cut out of it matters. */
const CAST_FRAGMENT_SHADER = `
precision mediump float;
#ifdef USE_ALPHA_TEST
${MAP_UV_GLSL}
uniform vec4 uColor;
uniform float uAlphaCutoff;
#ifdef USE_MAP
uniform sampler2D uMap;
#endif
#ifdef USE_VERTEX_COLORS
in vec4 vColor;
#endif
#endif
void main() {
#ifdef USE_ALPHA_TEST
    float alpha = uColor.a;
#ifdef USE_MAP
    alpha *= texture(uMap, MAP_UV(1)).a;
#endif
#ifdef USE_VERTEX_COLORS
    alpha *= vColor.a;
#endif
    if (alpha < uAlphaCutoff) discard;
#endif
}`;

const FRAGMENT_SHADER = `
precision highp float;
in vec3 vNormal;
in vec3 vWorldPosition;
${MAP_UV_GLSL}
#ifdef USE_TANGENTS
in vec4 vTangent;
#endif
#ifdef USE_INSTANCING
in vec3 vInstanceColor;
#ifdef USE_PARTICLES
in vec4 vParticle;
in float vAdditive;
#endif
#endif
#ifdef USE_VERTEX_COLORS
in vec4 vColor;
#endif
#ifdef VERTEX_LIGHT
in vec3 vLight;
in vec3 vShadowedLight;
#endif
uniform vec4 uColor;
uniform sampler2D uMap;
uniform float uAlphaCutoff;
uniform vec3 uEmissive;
uniform vec2 uRoughnessMetalness;
#ifdef USE_DETAIL_MAPS
uniform sampler2D uNormalMap;
uniform sampler2D uSurfaceMap;
uniform sampler2D uOcclusionMap;
uniform sampler2D uEmissiveMap;
// x: normal scale, y: occlusion strength
uniform vec2 uDetail;
#endif
#ifdef USE_SHADOW
uniform highp sampler2DShadow uShadowMap;
#ifdef SHADOW_ATLAS
${SHADOWS_GLSL}
#else
uniform mat4 uShadowMatrix;
// x: depth bias, y: normal bias (world units), z: texel size, w: index of the shadow-casting directional light
uniform vec4 uShadowParams;
uniform float uShadowStrength;
#endif
#endif
layout(std140) uniform BrioPass {
    vec4 uCameraPosition;
    vec4 uFogColor;
    vec4 uFogParams;
    vec4 uTimeParams;
    mat4 uViewProj;
    vec4 uEnvironment;
};
#ifdef USE_LIGHTING
${LIGHTS_GLSL}
#endif
#ifdef USE_ENVIRONMENT
${ENVIRONMENT_GLSL}
#endif
out vec4 fragColor;

const float PI = 3.141592653589793;

#ifdef USE_MAP
// The color map, in linear light and not multiplied by alpha
vec4 straightMap(vec4 texel) {
#ifdef PREMULTIPLIED_MAP
    // Render targets hold premultiplied color; the output below multiplies by alpha, so go back to straight alpha
    texel.rgb /= max(texel.a, 1e-4);
#endif
    // SRGB8_ALPHA8 storage: the sampler already returns linear values
    return texel;
}
#endif

#ifdef USE_SURFACE_HOOK
#define TIME uTimeParams.x
#define CAMERA_POSITION uCameraPosition.xyz
#define RESOLUTION uTimeParams.zw
#define COLOR brio_color
#define UV2 vUv2
#define varying in
vec4 brio_color;
#ifdef USE_MAP
#define MAP_SIZE vec2(textureSize(uMap, 0))
vec4 sampleMap(vec2 uv) { return straightMap(texture(uMap, uv)); }
vec4 sampleMapLevel(vec2 uv, float level) { return straightMap(textureLod(uMap, uv, level)); }
#else
#define MAP_SIZE vec2(1.0)
vec4 sampleMap(vec2 uv) { return vec4(1.0); }
vec4 sampleMapLevel(vec2 uv, float level) { return vec4(1.0); }
#endif
struct BrioSurface {
    vec3 baseColor;
    float opacity;
    vec3 normal;
    vec3 emissive;
    float roughness;
    float metalness;
    vec3 worldPosition;
    vec2 uv;
};
struct BrioLight {
    vec3 direction;
    vec3 color;
    float shadow;
};
${SURFACE_HOOK_MARKER}
#endif

${SRGB_GLSL}

#ifdef USE_LIGHTING
${ATTENUATION_GLSL}
#ifdef STANDARD_SHADING
float distributionGGX(float NoH, float alpha) {
    float a2 = alpha * alpha;
    float d = NoH * NoH * (a2 - 1.0) + 1.0;
    return a2 / (PI * d * d);
}

float visibilitySmithGGXCorrelated(float NoV, float NoL, float alpha) {
    float a2 = alpha * alpha;
    float gv = NoL * sqrt(NoV * NoV * (1.0 - a2) + a2);
    float gl = NoV * sqrt(NoL * NoL * (1.0 - a2) + a2);
    return 0.5 / max(gv + gl, 1e-5);
}

vec3 fresnelSchlick(vec3 f0, float VoH) {
    return f0 + (1.0 - f0) * pow(1.0 - VoH, 5.0);
}

// Light of one source with radiance \`radiance\` from direction \`L\`: Lambert diffuse plus GGX specular. Light
// intensities keep the Lambert convention of the other shading models (intensity 1 lights a white surface fully),
// so both terms are scaled by PI.
vec3 shadeStandard(vec3 N, vec3 V, vec3 L, vec3 radiance, vec3 diffuseColor, vec3 f0, float alpha) {
    float NoL = max(dot(N, L), 0.0);
    if (NoL <= 0.0) return vec3(0.0);
    vec3 H = normalize(L + V);
    float NoV = max(dot(N, V), 1e-4);
    float NoH = max(dot(N, H), 0.0);
    float VoH = max(dot(V, H), 0.0);
    vec3 F = fresnelSchlick(f0, VoH);
    vec3 specular = F * (distributionGGX(NoH, alpha) * visibilitySmithGGXCorrelated(NoV, NoL, alpha) * PI);
    return radiance * NoL * ((1.0 - F) * diffuseColor + specular);
}

// Split-sum environment BRDF approximation (Karis, "Physically Based Shading on Mobile")
vec3 environmentBRDF(vec3 f0, float roughness, float NoV) {
    const vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
    const vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
    vec4 r = roughness * c0 + c1;
    float a004 = min(r.x * r.x, exp2(-9.28 * NoV)) * r.x + r.y;
    vec2 ab = vec2(-1.04, 1.04) * a004 + r.zw;
    return f0 * ab.x + ab.y;
}
#endif
#endif

#ifdef TOON_SHADING
// Light in plain steps from 0 to 1. edge is the change of light from pixel to pixel, which smooths the border
float toonLight(float light, float steps, float edge) {
    float level = light * steps;
    float border = clamp(edge * steps, 1e-4, 1.0);
    return min((floor(level) + smoothstep(1.0 - border, 1.0, fract(level))) / (steps - 1.0), 1.0);
}
#endif

#ifdef SHADOW_ATLAS
// 3x3 percentage-closer filtering of view v around p, a place in the texture. Samples stay inside the view
float viewShadow(int v, vec3 p, float bias) {
    vec4 rect = uShadowRects[v];
    float sum = 0.0;
    for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
            vec2 at = clamp(p.xy + vec2(float(x), float(y)) * uShadowInfo.z, rect.xy, rect.zw);
            sum += texture(uShadowMap, vec3(at, p.z - bias));
        }
    }
    return sum / 9.0;
}
// Fraction of the directional light that arrives: the first cascade that holds the place, mixed with the next one near
// its border. The last one fades out
float shadowFactor(vec3 normal) {
    int cascades = int(uShadowInfo.y);
    float light = 0.0;
    float left = 1.0;
    for (int v = 0; v < ${MAX_SHADOW_CASCADES}; v++) {
        if (v >= cascades || left <= 0.0) break;
        vec4 offsets = uShadowOffsets[v];
        vec3 p = (uShadowViews[v] * vec4(vWorldPosition + normal * offsets.y, 1.0)).xyz;
        vec4 rect = uShadowRects[v];
        vec2 inside = min(p.xy - rect.xy, rect.zw - p.xy) / (rect.z - rect.x);
        float share = left * clamp(min(inside.x, inside.y) * 12.0, 0.0, 1.0);
        if (share <= 0.0 || p.z >= 1.0) continue;
        light += share * mix(1.0, viewShadow(v, p, offsets.x), offsets.z);
        left -= share;
    }
    return light + left;
}
// Fraction of point or spot light i that arrives. A point light has six views, one per side of a cube around it
float punctualShadow(int i, float dist, vec3 toLight, vec3 normal) {
    int v = int(uPunctualCone[i].z) - 1;
    if (v < 0) return 1.0;
    // The same for the six views
    vec4 offsets = uShadowOffsets[v];
    vec3 position = vWorldPosition + normal * (offsets.y + offsets.w * dist) + toLight * offsets.x;
    if (uPunctualColor[i].w < 1.5) {
        // The side of the moved position: the surface itself may be on the side next to it
        vec3 ray = position - uPunctualPosition[i].xyz;
        vec3 side = abs(ray);
        if (side.x >= side.y && side.x >= side.z) v += ray.x > 0.0 ? 0 : 1;
        else if (side.y >= side.z) v += ray.y > 0.0 ? 2 : 3;
        else v += ray.z > 0.0 ? 4 : 5;
    }
    vec4 p = uShadowViews[v] * vec4(position, 1.0);
    vec4 rect = uShadowRects[v];
    if (p.w <= 0.0) return 1.0;
    p.xyz /= p.w;
    vec2 margin = vec2(uShadowInfo.z * 2.0);
    if (any(lessThan(p.xy, rect.xy - margin)) || any(greaterThan(p.xy, rect.zw + margin))) return 1.0;
    return mix(1.0, viewShadow(v, p.xyz, 0.0), offsets.z);
}
#elif defined(USE_SHADOW)
// Fraction of light reaching this fragment from the shadow-casting light: 3x3 percentage-closer filtering on top of
// the hardware 2x2 comparison (LINEAR + COMPARE_REF_TO_TEXTURE), so edges stay soft
float shadowFactor(vec3 normal) {
    vec4 coord = uShadowMatrix * vec4(vWorldPosition + normal * uShadowParams.y, 1.0);
    vec3 p = coord.xyz / coord.w * 0.5 + 0.5;
    if (p.x <= 0.0 || p.x >= 1.0 || p.y <= 0.0 || p.y >= 1.0 || p.z >= 1.0) return 1.0;
    float depth = p.z - uShadowParams.x;
    float texel = uShadowParams.z;
    float sum = 0.0;
    for (int x = -1; x <= 1; x++) {
        for (int y = -1; y <= 1; y++) {
            sum += texture(uShadowMap, vec3(p.xy + vec2(float(x), float(y)) * texel, depth));
        }
    }
    // Shadows thin out over the last part of the box, instead of being cut along its sides
    vec2 inside = min(p.xy, 1.0 - p.xy);
    float fade = clamp(min(inside.x, inside.y) * 12.0, 0.0, 1.0);
    return mix(1.0, sum / 9.0, uShadowStrength * fade);
}
#endif

${TONE_MAP_GLSL}

#ifdef USE_DETAIL_MAPS
// Adapted from three.js src/renderers/shaders/ShaderChunk/normalmap_pars_fragment.glsl.js @ r170 (MIT), after
// http://www.thetenthplanet.de/archives/1180. See THIRD_PARTY_NOTICES.md.
// Normal of the relief, in the frame that the texture coordinates draw on the surface. Green points up, against V
vec3 reliefNormal(vec3 normal) {
    vec2 uv = MAP_UV(2);
    vec3 relief = texture(uNormalMap, uv).xyz * 2.0 - 1.0;
    relief.xy *= uDetail.x;
#ifdef USE_TANGENTS
    // The frame of the mesh, whose third axis is already the way green points
    float side = gl_FrontFacing ? 1.0 : -1.0;
    vec3 tangent = vTangent.xyz - normal * dot(normal, vTangent.xyz);
    tangent *= inversesqrt(max(dot(tangent, tangent), 1e-12));
    vec3 bitangent = cross(normal, tangent) * vTangent.w;
    return normalize(tangent * (relief.x * side) + bitangent * relief.y + normal * relief.z);
#else
    vec3 dx = dFdx(vWorldPosition);
    vec3 dy = dFdy(vWorldPosition);
    vec2 uvX = dFdx(uv);
    vec2 uvY = dFdy(uv);
    vec3 across = cross(dy, normal);
    vec3 along = cross(normal, dx);
    vec3 tangent = across * uvX.x + along * uvY.x;
    vec3 bitangent = across * uvX.y + along * uvY.y;
    float size = max(dot(tangent, tangent), dot(bitangent, bitangent));
    float side = (gl_FrontFacing ? 1.0 : -1.0) * (size == 0.0 ? 0.0 : inversesqrt(size));
    return normalize((tangent * relief.x - bitangent * relief.y) * side + normal * relief.z);
#endif
}
#endif

void main() {
    vec4 base = uColor;
#ifdef USE_INSTANCING
    // White (the constant attribute) unless a BrioInstancedMesh gives its instances colors
    base.rgb *= vInstanceColor;
#endif
#ifdef USE_VERTEX_COLORS
    base *= vColor;
#endif
#ifdef USE_PARTICLES
    base *= vParticle;
#endif
#ifdef USE_SURFACE_HOOK
    brio_color = base;
#endif
#ifdef USE_MAP
    base *= straightMap(texture(uMap, MAP_UV(1)));
#endif
#ifdef FLAT_SHADED
    vec3 normal = normalize(cross(dFdx(vWorldPosition), dFdy(vWorldPosition)));
#else
    vec3 normal = normalize(vNormal);
    normal = gl_FrontFacing ? normal : -normal;
#endif
    vec3 emissive = uEmissive;
    float surfaceRoughness = uRoughnessMetalness.x;
    float surfaceMetalness = uRoughnessMetalness.y;
#ifdef TOON_SHADING
    float toonSteps = surfaceMetalness;
    surfaceMetalness = 0.0;
#endif
    float occlusion = 1.0;
#ifdef USE_DETAIL_MAPS
    // The shadow map is read along the normal of the mesh: relief has no place in it
    vec3 meshNormal = normal;
    normal = reliefNormal(normal);
    vec4 surfaceTexel = texture(uSurfaceMap, MAP_UV(4));
    surfaceRoughness *= surfaceTexel.g;
    surfaceMetalness *= surfaceTexel.b;
    occlusion = 1.0 + uDetail.y * (texture(uOcclusionMap, MAP_UV(8)).r - 1.0);
    emissive *= texture(uEmissiveMap, MAP_UV(16)).rgb;
#endif
#ifdef USE_SURFACE_HOOK
    BrioSurface hookSurface = BrioSurface(base.rgb, base.a, normal, emissive, surfaceRoughness, surfaceMetalness, vWorldPosition, vUv);
#ifdef CALL_SURFACE
    surface(hookSurface);
#endif
    base = vec4(hookSurface.baseColor, hookSurface.opacity);
    normal = normalize(hookSurface.normal);
    hookSurface.normal = normal;
    emissive = hookSurface.emissive;
    surfaceRoughness = hookSurface.roughness;
    surfaceMetalness = hookSurface.metalness;
#endif
#ifdef USE_ALPHA_TEST
    if (base.a < uAlphaCutoff) discard;
#endif
    vec3 color = base.rgb;
#ifdef USE_LIGHTING
    float hemisphere = normal.y * 0.5 + 0.5;
    vec3 ambient = uAmbient.rgb + mix(uGroundColor.rgb, uSkyColor.rgb, hemisphere);
#ifdef USE_ENVIRONMENT
    ambient += environmentDiffuse(normal);
#endif
    ambient *= occlusion;
    int directionalCount = int(uLightCount.x);
    int punctualCount = int(uLightCount.y);
#ifdef USE_SHADOW
#ifdef USE_DETAIL_MAPS
#define SHADOW_NORMAL meshNormal
#else
#define SHADOW_NORMAL normal
#endif
    float shadow = shadowFactor(SHADOW_NORMAL);
#ifdef SHADOW_ATLAS
    int shadowLight = int(uShadowInfo.x);
#else
    int shadowLight = int(uShadowParams.w);
#endif
#else
    float shadow = 1.0;
    int shadowLight = -1;
#endif
#ifdef STANDARD_SHADING
    vec3 V = normalize(uCameraPosition.xyz - vWorldPosition);
    float roughness = clamp(surfaceRoughness, 0.03, 1.0);
    float metalness = clamp(surfaceMetalness, 0.0, 1.0);
    float alpha = roughness * roughness;
    vec3 diffuseColor = base.rgb * (1.0 - metalness);
    vec3 f0 = mix(vec3(0.04), base.rgb, metalness);
    float NoV = max(dot(normal, V), 1e-4);
    vec3 reflected = reflect(-V, normal);
    vec3 skyReflection = mix(uGroundColor.rgb, uSkyColor.rgb, reflected.y * 0.5 + 0.5) + uAmbient.rgb;
#ifdef USE_ENVIRONMENT
    skyReflection += environmentReflection(reflected, roughness);
#endif
    vec3 lit = ambient * diffuseColor + skyReflection * occlusion * environmentBRDF(f0, roughness, NoV);
    for (int i = 0; i < ${MAX_DIRECTIONAL_LIGHTS}; i++) {
        if (i >= directionalCount) break;
        float visibility = i == shadowLight ? shadow : 1.0;
#ifdef CALL_LIGHT
        lit += light(hookSurface, BrioLight(uDirLightDirection[i].xyz, uDirLightColor[i].rgb, visibility));
#else
        lit += shadeStandard(normal, V, uDirLightDirection[i].xyz, uDirLightColor[i].rgb * visibility, diffuseColor, f0, alpha);
#endif
    }
    for (int k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        int i = int(uLightSet[k >> 2][k & 3]);
        if (i < 0 || i >= punctualCount) break;
        vec3 toLight = uPunctualPosition[i].xyz - vWorldPosition;
        float dist = max(length(toLight), 1e-4);
        toLight /= dist;
        vec3 radiance = uPunctualColor[i].rgb * punctualAttenuation(i, dist, toLight);
        float visibility = 1.0;
#ifdef SHADOW_ATLAS
        visibility = punctualShadow(i, dist, toLight, SHADOW_NORMAL);
#endif
#ifdef CALL_LIGHT
        lit += light(hookSurface, BrioLight(toLight, radiance, visibility));
#else
        lit += shadeStandard(normal, V, toLight, radiance * visibility, diffuseColor, f0, alpha);
#endif
    }
    color = lit;
#else
    vec3 irradiance = ambient;
#ifdef CALL_LIGHT
    // What light() gives has the color of the surface already
    vec3 lit = vec3(0.0);
    for (int i = 0; i < ${MAX_DIRECTIONAL_LIGHTS}; i++) {
        if (i >= directionalCount) break;
        float visibility = i == shadowLight ? shadow : 1.0;
        lit += light(hookSurface, BrioLight(uDirLightDirection[i].xyz, uDirLightColor[i].rgb, visibility));
    }
    for (int k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        int i = int(uLightSet[k >> 2][k & 3]);
        if (i < 0 || i >= punctualCount) break;
        vec3 toLight = uPunctualPosition[i].xyz - vWorldPosition;
        float dist = max(length(toLight), 1e-4);
        toLight /= dist;
        float visibility = 1.0;
#ifdef SHADOW_ATLAS
        visibility = punctualShadow(i, dist, toLight, SHADOW_NORMAL);
#endif
        lit += light(hookSurface, BrioLight(toLight, uPunctualColor[i].rgb * punctualAttenuation(i, dist, toLight), visibility));
    }
#elif defined(VERTEX_LIGHT)
    irradiance += vLight + vShadowedLight * shadow;
#else
#ifdef TOON_SHADING
    float toonEdge = length(fwidth(normal));
#define DIFFUSE(light) toonLight(light, toonSteps, toonEdge)
#else
#define DIFFUSE(light) (light)
#endif
    for (int i = 0; i < ${MAX_DIRECTIONAL_LIGHTS}; i++) {
        if (i >= directionalCount) break;
        float visibility = i == shadowLight ? shadow : 1.0;
        irradiance += uDirLightColor[i].rgb * (DIFFUSE(max(dot(normal, uDirLightDirection[i].xyz), 0.0)) * visibility);
    }
    for (int k = 0; k < ${MAX_LIGHTS_PER_DRAW}; k++) {
        int i = int(uLightSet[k >> 2][k & 3]);
        if (i < 0 || i >= punctualCount) break;
        vec3 toLight = uPunctualPosition[i].xyz - vWorldPosition;
        float dist = max(length(toLight), 1e-4);
        toLight /= dist;
        float lambert = DIFFUSE(max(dot(normal, toLight), 0.0));
#ifdef SHADOW_ATLAS
        lambert *= punctualShadow(i, dist, toLight, SHADOW_NORMAL);
#endif
        irradiance += uPunctualColor[i].rgb * (lambert * punctualAttenuation(i, dist, toLight));
    }
#endif
    color *= irradiance;
#ifdef CALL_LIGHT
    color += lit;
#endif
#endif
#endif
    color += emissive;
    // Fog blends toward its color with the distance to the camera (mode in uFogColor.w)
    float fogMode = uFogColor.w;
    if (fogMode > 0.5) {
        float dist = length(uCameraPosition.xyz - vWorldPosition);
        float fog;
        if (fogMode < 1.5) fog = clamp((dist - uFogParams.x) / max(uFogParams.y - uFogParams.x, 1e-4), 0.0, 1.0);
        else if (fogMode < 2.5) fog = 1.0 - exp(-uFogParams.z * dist);
        else fog = 1.0 - exp(-(uFogParams.z * dist) * (uFogParams.z * dist));
#ifdef USE_PARTICLES
        // Added light fades out in fog; the color of the fog is behind it already
        color = mix(color, uFogColor.rgb * (1.0 - vAdditive), fog);
#else
        color = mix(color, uFogColor.rgb, fog);
#endif
    }
    color = toneMap(color * uCameraPosition.w, uFogParams.w);
    // Premultiplied output, matching the canvas compositor and the ONE / ONE_MINUS_SRC_ALPHA blend. The canvas gets
    // sRGB-encoded values; a render target gets linear ones (its "srgba8" storage encodes them on write)
    vec3 outColor = uTimeParams.y > 0.5 ? linearToSrgb(color) : color;
#ifdef USE_PARTICLES
    // Without alpha, the blend adds the color to what is there
    fragColor = vec4(outColor * base.a, base.a * (1.0 - vAdditive));
#else
    // What does not blend covers the pixel, whatever its alpha: else the page, or the last frame, would show through
    float cover = (uFlags & ${FLAG_SOLID}) != 0 ? 1.0 : base.a;
    fragColor = vec4(outColor * cover, cover);
#endif
}`;

/** Removes `item` from `list` (swap with the last element; order is irrelevant for owned-resource lists). */
function removeItem<T>(list: T[], item: T): void {
    const index = list.indexOf(item);
    if (index < 0) return;
    list[index] = list[list.length - 1];
    list.pop();
}

/** Arrays of a mesh that can change after the upload, by attribute location. */
const MUTABLE_ATTRIBUTES: Readonly<Record<number, BrioMeshAttribute | undefined>> = {
    [ATTR_POSITION]: "positions",
    [ATTR_NORMAL]: "normals",
    [ATTR_UV]: "uvs",
    [ATTR_COLOR]: "colors",
    [ATTR_TANGENT]: "tangents",
};

/** GPU copies of a `BrioEnvironment`: its light texture and its panorama. */
interface GpuEnvironment {
    light: WebGLTexture | undefined;
    sky: WebGLTexture | undefined;
}

/** The program that draws the sky, and its vertex array, which has no attributes. */
interface SkyProgram {
    readonly program: WebGLProgram;
    readonly directions: WebGLUniformLocation | null;
    readonly vao: WebGLVertexArrayObject;
}

/** GPU-resident buffers of one `BrioMesh`, uploaded once and reused every frame. */
interface GpuGeometry {
    /** `mesh.version` and `mesh.layoutVersion` the buffers hold. */
    version: number;
    layoutVersion: number;
    vao: WebGLVertexArrayObject;
    buffers: WebGLBuffer[];
    /** Vertex attributes the mesh supplies (location, components, buffer), replayed by the instanced vertex array. */
    layout: { location: number; size: number; type: number; buffer: WebGLBuffer }[];
    /** Whether the mesh names joints: its instances then carry the first joint matrix of their skin. */
    skinned: boolean;
    indexBuffer: WebGLBuffer;
    indexType: number;
    indexCount: number;
    /** Vertex array with the shared instance buffer as matrix attributes, built on the first instanced draw. */
    instanceVao?: WebGLVertexArrayObject;
    /** Line-list edge buffer, built on the first wireframe draw. */
    wireVao?: WebGLVertexArrayObject;
    wireBuffer?: WebGLBuffer;
    wireCount: number;
}

/** A program the driver is working on. */
interface PendingProgram {
    readonly features: number;
    readonly shader: BrioShader | undefined;
    readonly program: WebGLProgram;
    readonly vertex: WebGLShader;
    readonly fragment: WebGLShader;
}

interface ProgramInfo {
    program: WebGLProgram;
    uWorld: WebGLUniformLocation | null;
    uNormalMatrix: WebGLUniformLocation | null;
    uColor: WebGLUniformLocation | null;
    uMap: WebGLUniformLocation | null;
    uAlphaCutoff: WebGLUniformLocation | null;
    uEmissive: WebGLUniformLocation | null;
    uRoughnessMetalness: WebGLUniformLocation | null;
    uDetail: WebGLUniformLocation | null;
    uFlags: WebGLUniformLocation | null;
    /** Last `uFlags`. */
    flags: number;
    uLightSet: WebGLUniformLocation | null;
    uShadowMap: WebGLUniformLocation | null;
    /** Matrix of the shadow map, of the programs with `FEATURE_CAST`. */
    uLightViewProj: WebGLUniformLocation | null;
    uShadowMatrix: WebGLUniformLocation | null;
    uShadowParams: WebGLUniformLocation | null;
    uShadowStrength: WebGLUniformLocation | null;
    /** Whether the program includes `BrioShader` hooks (its parameters are uploaded per draw). */
    custom: boolean;
    /** Textures that the hooks declare, from unit `PARAMETER_UNIT`. */
    readonly textures: readonly TextureParameter[];
    /** Locations of custom parameters, looked up on first use. */
    parameters: Map<string, WebGLUniformLocation | null>;
    // Values last uploaded to this program (uniforms are program state that persists across draws and frames):
    // a draw that would upload the same value skips the call. NaN and -1 mean "never uploaded".
    /** Last `uColor` (linear RGB, alpha times opacity). */
    color: Float32Array;
    /** Color and opacities `color` was packed from: while they stay the same, no float is read or compared. */
    colorSource: string;
    materialOpacity: number;
    drawOpacity: number;
    /** Last `uEmissive`. */
    emissive: Float32Array;
    /** Emissive color and intensity `emissive` was packed from. */
    emissiveSource: string;
    emissiveIntensity: number;
    /** Last `uAlphaCutoff`. */
    alphaCutoff: number;
    /** Last `uRoughnessMetalness`. */
    roughness: number;
    /** Last `secondSurfaceParameter()`. */
    metalness: number;
    /** Last `uDetail`. */
    normalScale: number;
    occlusionStrength: number;
    /** Last `uLightSet`, packed (`-2`: never uploaded). */
    lightsLow: number;
    lightsHigh: number;
    /** Shadow map version (`#shadowVersion`) whose matrix and parameters were last uploaded. */
    shadowVersion: number;
}

/**
 * GPU copy of the instances of one `BrioInstancedMesh` (`SubmittedInstances`), uploaded again only when their
 * version changes.
 */
interface GpuInstanceSet {
    /** Per-instance matrices (`INSTANCE_FLOATS` floats each). */
    buffer: WebGLBuffer;
    /** Per-instance colors (3 floats each), created with the first colors. */
    colorBuffer: WebGLBuffer | null;
    /** Mesh buffers plus the instance attributes from instance 0, and from the first mirrored instance. */
    vao: WebGLVertexArrayObject;
    mirroredVao: WebGLVertexArrayObject;
    /** What the vertex arrays were set up for: geometry, colors and first mirrored instance (`-1`: not set up). */
    geometry: GpuGeometry | undefined;
    hasColors: boolean;
    mirroredStart: number;
    /** `SubmittedInstances.version` last uploaded (`-1` before the first upload). */
    version: number;
}

/** Depth-only program of the shadow pass. */
interface DepthProgramInfo {
    program: WebGLProgram;
    uLightViewProj: WebGLUniformLocation | null;
    uWorld: WebGLUniformLocation | null;
    /** Value of `#shadowVersion` when the program got its light matrix. */
    version: number;
}

/** Depth program variants beside the plain one, linked on first use (indices of `#depthVariants`). */
const DEPTH_INSTANCED = 1;
const DEPTH_SKINNED = 2;
const DEPTH_VARIANT_NAMES = ["", "instanced", "skinned", "skinned instanced"];

/** The constants of `EXT_disjoint_timer_query_webgl2` the GPU timer reads (the DOM types do not declare it). */
interface TimerQueryExtension {
    readonly TIME_ELAPSED_EXT: number;
    readonly GPU_DISJOINT_EXT: number;
}

/** Whether `value` is an object holding the numeric constants `keys`. */
function hasNumbers(value: unknown, keys: readonly string[]): value is Record<string, number> {
    if (typeof value !== "object" || value === null) return false;
    for (const key of keys) {
        if (typeof Reflect.get(value, key) !== "number") return false;
    }
    return true;
}

function isTimerQueryExtension(value: unknown): value is TimerQueryExtension {
    return hasNumbers(value, ["TIME_ELAPSED_EXT", "GPU_DISJOINT_EXT"]);
}

function isAnisotropyExtension(value: unknown): value is EXT_texture_filter_anisotropic {
    return hasNumbers(value, ["TEXTURE_MAX_ANISOTROPY_EXT", "MAX_TEXTURE_MAX_ANISOTROPY_EXT"]);
}

/** Lets the page work for a moment. */
function pause(): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, 4));
}

/** Whether a program linked (`getProgramParameter` is typed `any`; the status is a boolean). */
function linked(gl: WebGL2RenderingContext, program: WebGLProgram): boolean {
    const status: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
    return status === true;
}

/** Whether a shader compiled (`getShaderParameter` is typed `any`; the status is a boolean). */
function compiled(gl: WebGL2RenderingContext, shader: WebGLShader): boolean {
    const status: unknown = gl.getShaderParameter(shader, gl.COMPILE_STATUS);
    return status === true;
}

/**
 * A framebuffer `WebGL2Backend` draws its passes into instead of its own canvas (`setPresentationTarget()`): the
 * framebuffer of an XR layer, for example.
 */
export interface WebGL2PresentationTarget {
    /** Framebuffer to draw into, created on `WebGL2Backend.context`; `null` is the default framebuffer of its canvas. */
    readonly framebuffer: WebGLFramebuffer | null;
    /** Width of the framebuffer in pixels: the normalized viewports of the passes are taken against it. */
    readonly width: number;
    /** Height of the framebuffer in pixels. */
    readonly height: number;
}

/**
 * Hardware-accelerated `WebGL2` implementation of `RenderBackend`.
 *
 * Mesh buffers are uploaded to the GPU once (cached per `BrioMesh`, one VAO each) and every frame only
 * issues one draw call per mesh, so per-frame cost no longer grows with triangle count on the CPU. Inside a
 * pass, `submit()` only queues draw items; `endPass()` sorts opaque items by program, material, and depth
 * (front-to-back) and transparent items back-to-front and draws them with redundant GL state changes skipped. The
 * camera matrix of the pass lives in the `BrioPass` uniform block, uploaded once per pass. `present()` copies every
 * pass of the frame onto the 2D canvas in one `drawImage()`, so 2D layers and UI keep compositing on top. While a
 * presentation target is set (`setPresentationTarget()`), passes draw into that framebuffer and nothing is copied.
 *
 * Shading: ambient, hemisphere, up to `MAX_DIRECTIONAL_LIGHTS` directional lights and up to
 * `MAX_PUNCTUAL_LIGHTS` point and spot lights from `setLights()`, uploaded once per change into the `BrioLights`
 * uniform buffer. Materials use Lambert diffuse with interpolated vertex normals (`"lambert"`) or derivative
 * normals (`"flat"`), metallic-roughness GGX (`"standard"`), or no lighting (`"unlit"`); the first
 * shadow-casting directional light renders a shadow map in each pass. `BrioMaterial.texture` is sampled as sRGB
 * data with mipmaps and anisotropic filtering, lighting runs in linear space, fog, exposure and tone mapping
 * come from `setPassParameters()`, and output is sRGB-encoded. Mesh geometry is treated as immutable after the
 * first draw.
 *
 * @example
 * ```ts
 * const backend = new WebGL2Backend();
 * if (await backend.init(canvas)) {
 *     const submission = new RenderSubmission();
 *     backend.beginPass({
 *         viewport: { x: 0, y: 0, width: 1, height: 1 },
 *         clearColor: "#0b1220",
 *         viewProjection: cam.viewProjectionMatrix,
 *         parameters: passParameters, // RenderPassParameters: fog, tone mapping, camera position
 *     });
 *     submission.add(mesh, material, obj.transform.worldMatrix, 1, SHADOW_CAST | SHADOW_RECEIVE, false);
 *     backend.submit(submission);
 *     backend.endPass();
 *     backend.present();
 * }
 * ```
 */
export class WebGL2Backend implements RenderBackend {
    public readonly backendType: RenderBackendType = "webgl2";
    #surface?: HTMLCanvasElement | OffscreenCanvas;
    readonly #antialias: boolean;
    #ctx2d: Context2D | null = null;
    #glCanvas?: HTMLCanvasElement | OffscreenCanvas;
    #gl: WebGL2RenderingContext | null = null;
    #contextLost = false;
    /** Framebuffer the passes draw into instead of the internal canvas (`setPresentationTarget()`). */
    #target: WebGL2PresentationTarget | undefined;
    #anisotropy: { ext: EXT_texture_filter_anisotropic; max: number } | null = null;
    /** `EXT_disjoint_timer_query_webgl2`, looked up on first use (`null` when unavailable). */
    #timerExt: TimerQueryExtension | null | undefined;
    /** Queries in flight, oldest first, and the one being recorded. */
    readonly #pendingQueries: WebGLQuery[] = [];
    #activeQuery: WebGLQuery | null = null;
    #gpuTime: number | undefined;

    #geometries = new WeakMap<BrioMesh, GpuGeometry>();
    /** Frees the GPU copy of a garbage-collected mesh, such as the shape of a destroyed object with morph targets. */
    readonly #geometryFinalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<GpuGeometry>((geometry) => this.#freeGeometry(geometry))
            : undefined;
    #textures = new WeakMap<BrioTexture, WebGLTexture>();
    /** Copies of the textures that hold numbers and not colors (normals, roughness, occlusion). */
    #linearTextures = new WeakMap<BrioTexture, WebGLTexture>();
    /** A white pixel, for the detail maps that a material does not have. */
    #white: WebGLTexture | undefined;
    /** Every GL resource created, so `dispose()` can free them (WeakMaps are not iterable). */
    #ownedBuffers: WebGLBuffer[] = [];
    #ownedVaos: WebGLVertexArrayObject[] = [];
    #ownedTextures: WebGLTexture[] = [];
    #ownedFramebuffers: WebGLFramebuffer[] = [];
    /** GPU copies of the render targets drawn into or sampled so far. */
    #renderTargets = new WeakMap<BrioRenderTarget, GpuRenderTarget>();
    /** Targets whose framebuffer could not be completed (reported once each). */
    /** `BrioRenderTarget.version` that failed to allocate, so a resize tries again. */
    #failedTargets = new WeakMap<BrioRenderTarget, number>();
    /** Capabilities, completed with the device limits by `init()`. */
    #capabilities: RenderCapabilities = WEBGL2_CAPABILITIES;
    /** Render target of the current pass, `undefined` for the canvas or the presentation target. */
    #passTarget: BrioRenderTarget | undefined;
    /** Framebuffer of the current pass (`null` for the internal canvas). */
    #passFramebuffer: WebGLFramebuffer | null = null;
    /** Whether the current pass draws nothing (its render target could not be allocated). */
    #skipPass = false;
    /** Smaller image of the passes with a `renderScale` below 1. */
    readonly #scaled = new WebGL2ScaledTarget();
    /** Whether the current pass draws into `#scaled`; its rectangle on the canvas is `#viewX` to `#viewH`. */
    #reduced: boolean = false;
    /** Whether that smaller image (or one of the same size) belongs to `#effects`, which draws it into the canvas. */
    #effected: boolean = false;
    /** Where `#effects` draws, rewritten by every pass that has some. */
    readonly #effectOutput = {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        over: false,
        upscale: "linear" as UpscaleFilter,
        toneMapping: 0,
        time: 0,
    };
    #upscale: UpscaleFilter = "linear";
    /** Whether the current pass draws over what is under its viewport. */
    #keep: boolean = false;
    #viewX: number = 0;
    #viewY: number = 0;
    #viewW: number = 0;
    #viewH: number = 0;
    /** Destination of the readback in `finish()`. */
    readonly #finishPixel = new Uint8Array(4);
    #programs = new Map<number, ProgramInfo>();
    /** Resolved CSS colors, parsed once each through the 2D context. */
    readonly #colors = new ColorCache();
    readonly #linearColor = (color: string): Float32Array => this.#colors.linear(color);
    /**
     * Whether consecutive opaque items sharing mesh, material and program are drawn with one instanced call (R-08).
     * The image is the same either way; turn it off to compare.
     */
    public get autoInstancing(): boolean {
        return this.#queue.autoInstancing;
    }
    public set autoInstancing(enabled: boolean) {
        this.#queue.autoInstancing = enabled;
    }
    /** Whether a shader's fragment hook reads the object matrices, by shader source version (`#instanceable()`). */
    #hookReadsMatrices = new WeakMap<BrioShader, { version: number; reads: boolean }>();
    /** Shared per-instance attribute buffer, re-specified for every instanced draw (orphaning). */
    #instanceBuffer: WebGLBuffer | null = null;
    /** CPU copy of one instanced draw, allocated on the first one. */
    #instanceData: Float32Array | undefined;
    /** Instances drawn by instanced calls in the last pass, and those calls. */
    #instances = 0;
    #instancedDraws = 0;
    /** GPU copies of `BrioInstancedMesh` instances, by their submitted data. */
    #instanceSets = new WeakMap<SubmittedInstances, GpuInstanceSet>();
    /** Frees the GPU copy of instances whose object was garbage-collected. */
    readonly #instanceFinalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<GpuInstanceSet>((set) => this.#freeInstanceSet(set))
            : undefined;
    /**
     * Joint matrices of the skins drawn in the pass (`DrawQueue.skins`); only the rows that differ from what the
     * texture already holds are uploaded.
     */
    #boneTexture: WebGLTexture | null = null;
    /** Environment that lights the pass, and the one drawn behind it. */
    #environment: BrioEnvironment | undefined;
    #skyOfPass: BrioEnvironment | undefined;
    #environments = new WeakMap<BrioEnvironment, GpuEnvironment>();
    #skyProgram: SkyProgram | undefined;
    readonly #skyDirections = new Float32Array(SKY_FLOATS);
    #boneRows = 0;

    /** Draws queued in the current pass, with the order and merging shared by the GPU backends. */
    readonly #queue = new DrawQueue({
        mapFeatures: (material) => this.#mapFeatures(material),
        shaderOf: (material) => {
            const shader = loadedShaderOf(material, "surface");
            return shader && (shader.fragment || shader.vertex) ? shader : undefined;
        },
        vertexHook: (shader) => shader.vertex,
        onSkinsFull: (joints) =>
            BrioConsole.report(
                "warn",
                `BrioJS WebGL2Backend: more than ${joints} joints in one pass; the remaining characters are drawn in their modeled pose.`,
            ),
    });

    // Pixel rect of the current pass (top-left origin, as on the 2D canvas)
    #px = 0;
    #py = 0;
    #pw = 0;
    #ph = 0;
    #clearOn2D = false;
    /** Passes ended since the last `present()`, copied onto the 2D canvas in one draw. */
    readonly #passes = new CanvasComposite();
    readonly #clearValue = new Float32Array(4);
    /**
     * Whether the internal canvas must be cleared whole before the next pass: after a composite it may still hold
     * the earlier image, and the union composite copies the space between viewports too.
     */
    #canvasStale = true;
    /** Set by the deprecated `beginFrame()`: the first `renderMesh3D()` of the pass supplies its view-projection. */
    #viewProjPending = false;

    // Cached GL state (mirrors three.js WebGLState: skip calls that would not change anything)
    #currentProgram: WebGLProgram | null = null;
    #currentVao: WebGLVertexArrayObject | null = null;
    #cullEnabled: boolean | null = null;
    #blendEnabled: boolean | null = null;
    #depthMask: boolean | null = null;
    #frontFaceCW: boolean | null = null;
    /** Texture unit selected by `activeTexture`, and the 2D texture bound to units 0 (map), 1 (shadow map) and 2 (bones). */
    #activeUnit = -1;
    readonly #boundTextures: (WebGLTexture | null | undefined)[] = new Array<undefined>(
        TEXTURE_UNITS,
    ).fill(undefined);
    /** Bumped each time a shadow map is rendered or the lights change, see `ProgramInfo.shadowVersion`. */
    #shadowVersion = 0;

    /** `BrioLights` uniform buffer and its CPU copy (std140). */
    #lightsUbo: WebGLBuffer | null = null;
    /** Influences of `game.interaction`, and the buffer that holds them. */
    readonly #influences = new Float32Array(INFLUENCE_BLOCK_FLOATS);
    #influencesUbo: WebGLBuffer | null = null;
    /** Parameters of custom shaders that their materials do not set. */
    readonly #globals: ShaderGlobalValues = { values: {} };
    readonly #lightData = new Float32Array(LIGHTS_FLOATS);
    readonly #lightSet = new Float32Array(MAX_LIGHTS_PER_DRAW);
    /** `BrioPass` uniform buffer and its CPU copy (std140), rewritten by `setPassParameters()`. */
    #passUbo: WebGLBuffer | null = null;
    readonly #passData = new Float32Array(PASS_FLOATS);
    #passDirty = true;
    /** Contents of the `BrioPass` buffer on the GPU: a pass with the same camera and values skips the upload. */
    readonly #passUploaded = new Float32Array(PASS_FLOATS);
    /** `BrioShader.version` each custom shader's cached programs were built from. */
    readonly #changedRange = { start: 0, end: 0 };
    readonly #uvUpdates = new UVUpdates();
    readonly #shaderVersions = new Map<number, number>();
    /** Programs that failed to compile or link: logged once, then their draws are skipped (D-07). */
    readonly #failedPrograms = new Set<number>();
    /** Version of each custom shader, by its id, whose failure was reported. */
    readonly #reportedFailures = new Map<number, number>();
    /**
     * Programs of the last source of each custom shader that compiled, by program key, while a newer source is not known to
     * be good.
     */
    readonly #lastPrograms = new Map<number, ProgramInfo>();
    /** Programs handed to the driver ahead of the draws that need them, by program key. */
    readonly #pendingPrograms = new Map<number, PendingProgram>();
    /** Whether draws only hand over the programs they need (`startCompiling()`). */
    #collecting: boolean = false;
    readonly #emissiveScratch = new Float32Array(3);

    /** Shadow maps of the pass, as tiles of one depth texture. */
    readonly #shadow = new ShadowAtlas();
    /** `BrioShadows` uniform buffer, made on first need, and what it holds. */
    #shadowUbo: WebGLBuffer | null = null;
    readonly #shadowUploaded = new Float32Array(SHADOW_BLOCK_FLOATS);
    /** Tile being drawn. */
    #shadowView = 0;
    readonly #shadowParameters = new Float32Array(5);
    #shadowTexture: WebGLTexture | null = null;
    #shadowFramebuffer: WebGLFramebuffer | null = null;
    #shadowResolution = 0;
    #depthProgram: DepthProgramInfo | null = null;
    /** Other depth programs by `DEPTH_*` bits; `null` until first needed, `false` when one failed. */
    readonly #depthVariants: (DepthProgramInfo | null | false)[] = [null, null, null, null];
    /** The error material's program, linked on first need; `false` once it failed (then the draws are skipped). */
    #errorProgram: ProgramInfo | null | false = null;
    /** Set once the depth program or framebuffer failed: shadows stay off instead of failing every frame. */
    #shadowsUnsupported = false;
    /** Whether the shadow map of the current pass was rendered (shadow variants sample it). */
    #shadowReady = false;
    /** Whether the shadow map holds a complete render from an earlier pass (`reuseShadowMap` may keep it). */
    #shadowMapValid = false;
    /** `reuseShadowMap` of the current pass. */
    #reuseShadowMap = false;
    /** GL (bottom-left) Y of the current pass viewport. */
    #glY = 0;
    #lightsVersion = -1;
    #lightsDirty = true;

    readonly #normalMatrix = new Float32Array(9);
    /** `uColor` of the draw being prepared. */
    readonly #colorScratch = new Float32Array(4);
    #drawCalls = 0;
    /** GPU 2D renderer (T-01): instanced sprites, drawn between `beginSprites()` and `endSprites()`. */
    readonly #memory = new GpuMemory();
    readonly #sprites = new WebGL2SpriteBatcher(
        (color) => this.#colors.srgb(color),
        this.#memory,
        this.#globals,
    );
    readonly #planes = new WebGL2PlaneRenderer();
    /** Effects of the 3D passes (`RenderPassDescriptor.effects`). */
    readonly #effects: WebGL2Effects;
    /** Raster planes drawn in the open run. */
    #planeDraws = 0;
    /** Canvas rectangle of the open sprite run and what was drawn in it. */
    readonly #spriteRect = new SpriteRunRect();
    #spriteRunOpen = false;
    #trianglesRendered = 0;
    /** Counters of the last ended pass, returned by `stats` (one object, updated in place). */
    readonly #stats = {
        drawCalls: 0,
        triangles: 0,
        programs: 0,
        instances: 0,
        instancedDraws: 0,
    };

    /** @param options How edges are smoothed (`antialias`, `"msaa"` by default) */
    constructor(options: RenderBackendOptions = {}) {
        const { antialias = "msaa" } = options;
        this.#antialias = antialias === "msaa";
        this.#effects = new WebGL2Effects({
            imageOf: (image) => this.#textureFor(image, true),
            white: (gl) => this.#whiteTexture(gl),
            linear: this.#linearColor,
            srgb: (color) => this.#colors.srgb(color),
            always: antialias === "fxaa" ? new BrioFXAA() : undefined,
            memory: this.#memory,
            globals: this.#globals,
        });
        // Exposure 1 until a pass sets its parameters
        this.#passData[3] = 1;
        // Output encoding flag (uTimeParams.y): the canvas takes sRGB-encoded values
        this.#passData[PASS_ENCODE] = 1;
        this.setLights(
            buildLightingEnvironment(BrioLight.createDefaultRig(), createLightingEnvironment()),
        );
    }

    /**
     * Sets the lights of the following draws; the uniform buffer is only re-uploaded when they changed.
     *
     * @param environment Lights reduced by `buildLightingEnvironment()`
     */
    public setLights(environment: LightingEnvironment): void {
        if (environment.version === this.#lightsVersion) return;
        this.#lightsVersion = environment.version;
        // A changed light may move the shadow box: the next pass renders its own map
        this.#shadowMapValid = false;
        packLights(this.#lightData, environment);
        this.#shadow.configure(environment);
        this.#shadowVersion++;
        this.#lightsDirty = true;
    }

    /**
     * Sets the camera position, fog, tone mapping and exposure of the current pass (`BrioPass` block).
     *
     * @param parameters Values of the pass
     */
    public setPassParameters(parameters: Readonly<RenderPassParameters>): void {
        packPassParameters(this.#passData, parameters, this.#colors);
        this.#passDirty = true;
        const center = this.#shadow.center;
        center.x = parameters.targetX;
        center.y = parameters.targetY;
        center.z = parameters.targetZ;
        this.#reuseShadowMap = parameters.reuseShadowMap === true;
        this.#environment = parameters.environment?.data && parameters.environment;
        this.#skyOfPass = parameters.sky?.data && parameters.sky;
        this.#queue.litFeatures = this.#environment ? FEATURE_ENVIRONMENT : 0;
    }

    /** Values currently uploaded (or pending upload) to the `BrioPass` block (std140 layout). */
    public get passData(): Readonly<Float32Array> {
        return this.#passData;
    }

    /** Light values currently uploaded (or pending upload) to the `BrioLights` block (std140 layout). */
    public get lightData(): Readonly<Float32Array> {
        return this.#lightData;
    }

    /**
     * Creates an internal WebGL2 canvas matching `surface`; each pass is composited onto `surface`'s 2D context.
     *
     * @param surface Target canvas (its 2D context receives the rendered viewports)
     * @returns `true` if a WebGL2 context and a 2D target context were acquired
     */
    public async init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean> {
        this.#surface = surface;
        this.#ctx2d = surface.getContext("2d") as Context2D | null;
        if (!this.#ctx2d) return false;
        this.#colors.context = this.#ctx2d;

        let glCanvas: HTMLCanvasElement | OffscreenCanvas;
        if (typeof document !== "undefined") {
            glCanvas = document.createElement("canvas");
        } else if (typeof OffscreenCanvas !== "undefined") {
            glCanvas = new OffscreenCanvas(1, 1);
        } else {
            return false;
        }
        glCanvas.width = Math.max(1, surface.width);
        glCanvas.height = Math.max(1, surface.height);

        const gl = glCanvas.getContext("webgl2", {
            alpha: true,
            antialias: this.#antialias,
            depth: true,
            premultipliedAlpha: true,
            preserveDrawingBuffer: false,
            powerPreference: "high-performance",
        }) as WebGL2RenderingContext | null;
        // Duck-typed check: test doubles and non-WebGL2 contexts lack VAO support
        if (
            !gl ||
            typeof (gl as Partial<WebGL2RenderingContext>).createVertexArray !== "function"
        ) {
            return false;
        }

        this.#glCanvas = glCanvas;
        this.#gl = gl;
        (glCanvas as HTMLCanvasElement).addEventListener?.("webglcontextlost", (event: Event) => {
            event.preventDefault();
            this.#contextLost = true;
        });
        (glCanvas as HTMLCanvasElement).addEventListener?.("webglcontextrestored", () => {
            this.#resetResources();
            this.#setupContext();
            this.#contextLost = false;
        });

        this.#setupContext();
        return true;
    }

    /**
     * The WebGL2 context the backend draws with (`null` before `init()` or after `dispose()`). Integrations that
     * share it, such as an XR layer (`XRWebGLLayer`), create their resources on it; they must leave its state as they
     * found it between passes.
     */
    public get context(): WebGL2RenderingContext | null {
        return this.#gl;
    }

    /**
     * Makes the following passes draw into `target` (a framebuffer created on `context`, such as the framebuffer of
     * an XR layer), with their normalized viewports taken against its size, instead of drawing into the internal
     * canvas and copying it onto the 2D canvas. `undefined` returns to the internal canvas.
     *
     * @param target Framebuffer and its size, or `undefined`
     * @example
     * ```ts
     * backend.setPresentationTarget({
     *     framebuffer: layer.framebuffer,
     *     width: layer.framebufferWidth,
     *     height: layer.framebufferHeight,
     * });
     * ```
     */
    public setPresentationTarget(target: WebGL2PresentationTarget | undefined): void {
        this.#target = target;
    }

    /** The presentation target set with `setPresentationTarget()`, if any. */
    public get presentationTarget(): WebGL2PresentationTarget | undefined {
        return this.#target;
    }

    /** What this backend supports: everything, including the GPU timer when the extension exists. */
    public get capabilities(): RenderCapabilities {
        return this.#capabilities;
    }

    /**
     * Counters of the last ended pass: draw calls, triangles submitted (back faces are culled later on the GPU) and
     * programs compiled so far. The same object is returned each time and updated in place.
     */
    public get stats(): Readonly<RenderBackendStats> {
        this.#stats.programs = this.#programs.size;
        return this.#stats;
    }

    /**
     * Number of draw calls issued by the last ended pass.
     *
     * @deprecated Since 0.3: read `stats.drawCalls`.
     */
    public get drawCalls(): number {
        return this.#drawCalls;
    }

    /**
     * Number of triangles submitted by the last ended pass (back faces are culled later on the GPU).
     *
     * @deprecated Since 0.3: read `stats.triangles`.
     */
    public get trianglesRendered(): number {
        return this.#trianglesRendered;
    }

    /**
     * GPU milliseconds of the latest frame measured between `beginGpuTimer()` and `endGpuTimer()` whose result has
     * arrived; `undefined` without `EXT_disjoint_timer_query_webgl2` or before the first result.
     */
    public get gpuTime(): number | undefined {
        return this.#gpuTime;
    }

    /**
     * Starts a GPU time query around the following passes. Results are read without stalling, a few frames later;
     * at most four queries are in flight, so frames past that are not measured.
     */
    public beginGpuTimer(): void {
        const gl = this.#gl;
        if (!gl || this.#contextLost || this.#activeQuery) return;
        if (this.#timerExt === undefined) {
            const timer: unknown = gl.getExtension("EXT_disjoint_timer_query_webgl2");
            this.#timerExt = isTimerQueryExtension(timer) ? timer : null;
        }
        const ext = this.#timerExt;
        if (!ext) return;
        this.#collectGpuQueries(gl, ext);
        if (this.#pendingQueries.length >= 4) return;
        const query = gl.createQuery();
        if (!query) return;
        gl.beginQuery(ext.TIME_ELAPSED_EXT, query);
        this.#activeQuery = query;
    }

    /** Ends the query started by `beginGpuTimer()`. */
    public endGpuTimer(): void {
        const gl = this.#gl;
        const query = this.#activeQuery;
        if (!gl || !query || !this.#timerExt) return;
        this.#activeQuery = null;
        if (this.#contextLost) return;
        gl.endQuery(this.#timerExt.TIME_ELAPSED_EXT);
        this.#pendingQueries.push(query);
    }

    /** Reads the queries whose results arrived, oldest first; a disjoint event (GPU reset, throttling) drops them all. */
    #collectGpuQueries(gl: WebGL2RenderingContext, ext: TimerQueryExtension): void {
        const pending = this.#pendingQueries;
        if (pending.length === 0) return;
        const disjoint = gl.getParameter(ext.GPU_DISJOINT_EXT) === true;
        let read = 0;
        while (read < pending.length) {
            const query = pending[read];
            const available: unknown = gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE);
            if (!disjoint && available !== true) break;
            if (!disjoint) {
                const nanoseconds: unknown = gl.getQueryParameter(query, gl.QUERY_RESULT);
                if (typeof nanoseconds === "number") this.#gpuTime = nanoseconds / 1e6;
            }
            gl.deleteQuery(query);
            read++;
        }
        if (read > 0) pending.splice(0, read);
    }

    /**
     * Begins a pass: restricts drawing to its viewport, clears its color (or transparency) and depth, and writes its
     * view-projection and parameters into the `BrioPass` block. Draws queued by `submit()` are drawn by `endPass()`.
     *
     * @param pass Viewport, clear color, camera matrix and parameters of the pass
     */
    public beginPass(pass: Readonly<RenderPassDescriptor>): void {
        this.#upscale = pass.upscale ?? "linear";
        this.#effects.chain.collect(pass.effects, !pass.target && !this.presentationTarget);
        this.#beginPassCore(
            pass.viewport,
            pass.clearColor,
            pass.target,
            pass.keepColor,
            pass.renderScale,
        );
        this.setPassParameters(pass.parameters);
        if (this.#effected) {
            this.#effectOutput.toneMapping = this.#passData[PASS_TONE_MAPPING];
            this.#effectOutput.time = pass.parameters.time;
            // The materials write the light as it is, and the chain maps it
            if (this.#effects.linear) this.#passData[PASS_TONE_MAPPING] = 0;
        }
        this.#passData.set(pass.viewProjection, PASS_VIEW_PROJ);
        this.#viewProjPending = false;
        this.#passDirty = true;
    }

    /**
     * Queues the draws of `submission` for the current pass: color draws (with their shadow casting) and, while a
     * directional light casts shadows, the draws that only cast. The view-projection of the pass orders them.
     *
     * @param submission Draws recorded for this pass; read now, so it can be reset right after
     */
    public submit(submission: RenderSubmission): void {
        if (!this.#gl || this.#contextLost || this.#skipPass) return;
        this.#queue.submit(submission, this.#passData, PASS_VIEW_PROJ, this.#shadowFeatures());
    }

    /**
     * Draws the queued items (shadow map, opaque, then transparent) and updates `stats`. Without a presentation
     * target, the viewport is copied onto the 2D canvas by the next `present()`.
     */
    public endPass(): void {
        const gl = this.#gl;
        if (!gl || this.#contextLost) return;
        if (this.#skipPass) {
            this.#skipPass = false;
            this.#queue.reset();
            this.#drawCalls = 0;
            this.#trianglesRendered = 0;
            this.#stats.drawCalls = 0;
            this.#stats.triangles = 0;
            this.#stats.instances = 0;
            this.#stats.instancedDraws = 0;
            return;
        }
        this.#drawPass(gl);
        if (this.#effected) this.#presentEffects(gl);
        else if (this.#reduced) this.#presentReduced(gl);
        if (!this.#target && !this.#passTarget)
            this.#passes.add(this.#px, this.#py, this.#pw, this.#ph, this.#clearOn2D);
    }

    /** Until `compiled()`, draws hand the programs they need to the driver, and are left out. */
    public startCompiling(): void {
        if (this.#gl && !this.#contextLost) this.#collecting = true;
    }

    /**
     * Ends `startCompiling()`, and resolves when every program it met can be drawn with or is reported as failed. Where the
     * driver compiles in threads of its own (`KHR_parallel_shader_compile`), the page goes on meanwhile; elsewhere each
     * program blocks it on its own, with room for a frame in between.
     *
     * @param onProgress Receives how many programs are done, and how many there are
     */
    public async compiled(onProgress?: (done: number, total: number) => void): Promise<void> {
        this.#collecting = false;
        const pending = this.#pendingPrograms;
        const total = pending.size;
        if (total === 0) return;
        const extension: unknown = this.#gl?.getExtension("KHR_parallel_shader_compile");
        const status = hasNumbers(extension, ["COMPLETION_STATUS_KHR"])
            ? extension.COMPLETION_STATUS_KHR
            : undefined;
        for (;;) {
            const gl = this.#gl;
            if (!gl || this.#contextLost) return;
            const before = pending.size;
            for (const { program, features, shader } of pending.values()) {
                if (status !== undefined) {
                    const done: unknown = gl.getProgramParameter(program, status);
                    if (done !== true) continue;
                }
                this.#programFor(gl, features, shader);
                if (status === undefined) break;
            }
            if (pending.size < before) onProgress?.(total - pending.size, total);
            if (pending.size === 0) break;
            await pause();
        }
        // Casters whose program was missing threw the shadow of their plain mesh
        this.#shadow.invalidate();
    }

    /**
     * Blocks until the GPU has finished the submitted commands; for benchmarks and tools only. A one-pixel readback
     * of the canvas framebuffer waits in every browser, where `gl.finish()` may return before the GPU is done.
     */
    public finish(): void {
        const gl = this.#gl;
        if (!gl || this.#contextLost) return;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, this.#finishPixel);
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
    }

    /**
     * Starts a run of 2D sprites in a rectangle of the canvas (canvas pixels), over what the frame has drawn so far on
     * the WebGL2 canvas, and sets the 2D state (no depth test, premultiplied blending).
     *
     * @param x Left edge
     * @param y Top edge
     * @param width Width
     * @param height Height
     * @param _smooth Unused: every sprite carries its filter
     * @param time Game time in seconds, for custom shaders
     * @returns `false` without a usable context or with a presentation target (sprites then draw through the 2D
     * canvas)
     */
    public beginSprites(
        x: number,
        y: number,
        width: number,
        height: number,
        _smooth?: boolean,
        time: number = 0,
    ): boolean {
        const gl = this.#gl;
        const surface = this.#surface;
        const glCanvas = this.#glCanvas;
        if (!gl || !surface || !glCanvas || this.#contextLost || this.#target) return false;
        // A run never ended (an exception mid-frame): its sprites are dropped, not blended over newer 2D draws
        if (this.#spriteRunOpen) this.#abandonSprites();
        const w = Math.max(1, surface.width);
        const h = Math.max(1, surface.height);
        if (glCanvas.width !== w || glCanvas.height !== h) {
            glCanvas.width = w;
            glCanvas.height = h;
        }
        const rect = this.#spriteRect;
        if (!rect.open(x, y, width, height, w, h)) return false;
        if (!this.#sprites.begin(gl, w, h, time)) {
            this.#forgetBindings();
            return false;
        }
        this.#passFramebuffer = null;
        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(0, 0, w, h);
        if (this.#canvasStale) {
            // First of the frame: later passes and runs draw over it, and present() copies the union of all of them
            this.#canvasStale = false;
            gl.scissor(0, 0, w, h);
            gl.clearColor(0, 0, 0, 0);
            gl.clear(gl.COLOR_BUFFER_BIT);
        }
        gl.scissor(rect.left, h - rect.bottom, rect.right - rect.left, rect.bottom - rect.top);
        gl.disable(gl.DEPTH_TEST);
        this.#setBlend(true);
        this.#setCull(false);
        this.#planeDraws = 0;
        this.#spriteRunOpen = true;
        return true;
    }

    /**
     * Adds one sprite to the open run.
     *
     * @returns `false` when no run is open or the image cannot be drawn on the GPU (larger than the context's
     * `MAX_TEXTURE_SIZE`): the caller draws the sprite through the 2D canvas
     */
    public drawSprite(sprite: Readonly<SpriteDraw>): boolean {
        const gl = this.#gl;
        if (!this.#spriteRunOpen || !gl) return false;
        if (!this.#sprites.add(gl, sprite)) return false;
        this.#spriteRect.include(sprite);
        return true;
    }

    /**
     * Sets the lights of the sprites and raster planes drawn from now on.
     *
     * @param lights Block described in `gpu/SpriteLights.ts`, copied, or `undefined` for none
     */
    public setSpriteLights(lights: Float32Array | undefined): void {
        if (this.#gl && !this.#contextLost) this.#sprites.setLights(this.#gl, lights);
    }

    /** Sets where the 2D world is on the canvas, for the shaders of the sprites drawn from now on. */
    public setSpriteView(view: Readonly<SpriteView>): void {
        if (this.#gl && !this.#contextLost) this.#sprites.setView(this.#gl, view);
    }

    /**
     * Sets the influences that custom shaders read.
     *
     * @param block Block described in `gpu/Influences.ts`, copied
     */
    public setInfluences(block: Float32Array): void {
        this.#influences.set(block);
        const gl = this.#gl;
        // A new context gets them with its buffer
        if (!gl || this.#contextLost || !this.#influencesUbo) return;
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#influencesUbo);
        gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.#influences);
    }

    /** Sets the parameters of custom shaders that their materials and effects do not set. */
    public setShaderGlobals(values: Readonly<Record<string, ShaderParameterValue>>): void {
        this.#globals.values = values;
    }

    /**
     * Draws a raster plane in the open run, after the sprites queued before it.
     *
     * @returns `false` when no run is open or the plane cannot be drawn on the GPU
     */
    public drawRasterPlane(plane: Readonly<RasterPlaneDraw>): boolean {
        const gl = this.#gl;
        const canvas = this.#glCanvas;
        if (!this.#spriteRunOpen || !gl || !canvas) return false;
        this.#sprites.flush(gl);
        const lights = this.#sprites.lights;
        if (!this.#planes.draw(gl, plane, canvas.width, canvas.height, lights)) return false;
        this.#planeDraws++;
        this.#spriteRect.includeRect(plane.x, plane.y, plane.width, plane.height);
        return true;
    }

    /** Closes the open run without compositing it. Batches it drew are in the frame, so the frame is dropped too. */
    #abandonSprites(): void {
        this.#spriteRunOpen = false;
        this.#sprites.discard();
        this.#passes.discard();
        this.#canvasStale = true;
        const gl = this.#gl;
        if (gl && !this.#contextLost) gl.enable(gl.DEPTH_TEST);
        this.#forgetBindings();
    }

    /**
     * Draws the sprites of the run. The next `present()` copies what they cover (their bounding box, clipped to the
     * run's rectangle) onto the 2D canvas.
     */
    public endSprites(): void {
        if (!this.#spriteRunOpen) return;
        this.#spriteRunOpen = false;
        const gl = this.#gl;
        if (!gl || this.#contextLost) return;
        this.#sprites.flush(gl);
        gl.enable(gl.DEPTH_TEST);
        this.#forgetBindings();
        const drawCalls = this.#sprites.drawCalls + this.#planeDraws;
        this.#drawCalls = drawCalls;
        this.#trianglesRendered = 0;
        this.#stats.drawCalls = drawCalls;
        this.#stats.triangles = 0;
        const rect = this.#spriteRect;
        if (drawCalls === 0 || !rect.close()) return;
        this.#passes.add(rect.x, rect.y, rect.width, rect.height, false);
    }

    /** Drops the cached program, vertex array and texture bindings after another class bound its own. */
    #forgetBindings(): void {
        this.#currentProgram = null;
        this.#currentVao = null;
        this.#activeUnit = -1;
        this.#boundTextures.fill(undefined);
    }

    /**
     * Copies every pass and sprite run ended since the last call onto the 2D canvas in one `drawImage()`, after erasing the 2D
     * content under the passes that have no opaque clear color. Does nothing with a presentation target.
     *
     * @param hidden Forgets the picture instead
     */
    public present(hidden: boolean = false): void {
        if (this.#passes.present(hidden ? null : this.#ctx2d, this.#glCanvas))
            this.#canvasStale = true;
        if (this.#gl && !this.#contextLost) this.#effects.sweep(this.#gl);
    }

    /**
     * Frees the GPU copy of `resource` (it is uploaded again if drawn later).
     *
     * @param resource Mesh, texture, environment, render target or instance data whose GPU copy is released
     */
    public release(
        resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances | BrioEnvironment,
    ): void {
        // Duck-typed, so resources from another copy of the module are still recognized: only meshes have indices
        if (isRenderTarget(resource)) this.#releaseRenderTarget(resource);
        else if ("intensity" in resource) this.#releaseEnvironment(resource);
        else if ("mirroredStart" in resource) this.#releaseInstanceSet(resource);
        else if ("indices" in resource) this.releaseMesh(resource);
        else this.releaseTexture(resource);
    }

    /**
     * Frees the GPU copy of the image of a 2D sprite (it is uploaded again if drawn later).
     *
     * @param image Image whose texture is released
     */
    public releaseImage(image: SpriteImage): void {
        this.#sprites.release(image);
    }

    /** What the backend holds on the GPU now. */
    public get memory(): RenderMemory {
        return this.#memory;
    }

    /** Frees the framebuffer and attachments allocated for `target`. */
    #releaseRenderTarget(target: BrioRenderTarget): void {
        const gpu = this.#renderTargets.get(target);
        if (!gpu) return;
        this.#renderTargets.delete(target);
        this.#deleteRenderTarget(gpu);
    }

    #deleteRenderTarget(gpu: GpuRenderTarget): void {
        const gl = this.#gl;
        const live = gl !== null && !this.#contextLost;
        removeItem(this.#ownedFramebuffers, gpu.framebuffer);
        if (live) gl.deleteFramebuffer(gpu.framebuffer);
        // Never bind a deleted framebuffer again (finish(), the next allocation)
        if (this.#passFramebuffer === gpu.framebuffer) {
            this.#passFramebuffer = this.#target ? this.#target.framebuffer : null;
        }
        const textures = gpu.depth ? [...gpu.colors, gpu.depth] : gpu.colors;
        for (const texture of textures) {
            removeItem(this.#ownedTextures, texture);
            this.#memory.remove("textures", texture);
            if (live) gl.deleteTexture(texture);
            this.#forgetBinding(texture);
        }
    }

    /**
     * The GPU copy of `target`, allocated (or reallocated after `resize()`) on first use; `undefined` when its
     * framebuffer cannot be completed (unsupported format, too many attachments), reported once per target.
     */
    #renderTargetFor(
        gl: WebGL2RenderingContext,
        target: BrioRenderTarget,
    ): GpuRenderTarget | undefined {
        const cached = this.#renderTargets.get(target);
        if (cached && cached.version === target.version) return cached;
        if (this.#failedTargets.get(target) === target.version) return undefined;
        if (cached) {
            this.#renderTargets.delete(target);
            this.#deleteRenderTarget(cached);
        }
        const capabilities = this.#capabilities;
        let problem: string | undefined;
        if (target.colors.length > capabilities.maxColorAttachments) {
            problem = `${target.colors.length} color attachments, the device allows ${capabilities.maxColorAttachments}`;
        } else if (!capabilities.floatRenderTargets && target.colors.includes("rgba16f")) {
            problem = `"rgba16f" needs EXT_color_buffer_float, which this device lacks`;
        }
        if (problem) {
            this.#failedTargets.set(target, target.version);
            BrioConsole.report(
                "error",
                `BrioJS WebGL2Backend: render target '${target.name}' cannot be used (${problem}); passes into it draw nothing.`,
            );
            return undefined;
        }

        const width = target.width;
        const height = target.height;
        const framebuffer = gl.createFramebuffer();
        this.#ownedFramebuffers.push(framebuffer);
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        const filter = target.filter === "nearest" ? gl.NEAREST : gl.LINEAR;
        const colors: WebGLTexture[] = [];
        const drawBuffers: number[] = [];
        for (let i = 0; i < target.colors.length; i++) {
            const texture = gl.createTexture();
            this.#ownedTextures.push(texture);
            this.#bindTexture(gl, 0, texture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, COLOR_FORMATS[target.colors[i]], width, height);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.framebufferTexture2D(
                gl.FRAMEBUFFER,
                gl.COLOR_ATTACHMENT0 + i,
                gl.TEXTURE_2D,
                texture,
                0,
            );
            this.#memory.set(
                "textures",
                texture,
                textureBytes(width, height, false, target.colors[i] === "rgba16f" ? 8 : 4),
            );
            colors.push(texture);
            drawBuffers.push(gl.COLOR_ATTACHMENT0 + i);
        }
        let depth: WebGLTexture | null = null;
        if (target.depth) {
            depth = gl.createTexture();
            this.#ownedTextures.push(depth);
            this.#bindTexture(gl, 0, depth);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, width, height);
            this.#memory.set("textures", depth, textureBytes(width, height, false));
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, depth, 0);
        }
        gl.drawBuffers(drawBuffers);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
        const gpu: GpuRenderTarget = {
            framebuffer,
            colors,
            depth,
            version: target.version,
            drawAll: drawBuffers.length > 1 ? drawBuffers : undefined,
            drawFirst: drawBuffers.length > 1 ? [gl.COLOR_ATTACHMENT0] : undefined,
        };
        if (!complete) {
            this.#deleteRenderTarget(gpu);
            this.#failedTargets.set(target, target.version);
            BrioConsole.report(
                "error",
                `BrioJS WebGL2Backend: the framebuffer of render target '${target.name}' is incomplete; passes into it draw nothing.`,
            );
            return undefined;
        }
        this.#renderTargets.set(target, gpu);
        return gpu;
    }

    /**
     * Begins a pass whose view-projection comes from its first `renderMesh3D()` call.
     *
     * @param viewport Normalized viewport `[0..1]`
     * @param clearColor Optional CSS clear color; without it the viewport stays transparent
     * @deprecated Since 0.3: use `beginPass()`.
     */
    public beginFrame(viewport: ViewportRect, clearColor?: string): void {
        this.#beginPassCore(viewport, clearColor);
        this.#viewProjPending = true;
    }

    /**
     * Queues `mesh` for this pass. The first call after `beginFrame()` sets the view-projection of the pass; later
     * calls in the same pass use it whatever `viewProjMatrix` they pass.
     *
     * @param mesh 3D `BrioMesh` geometry
     * @param material `BrioMaterial` appearance
     * @param worldMatrix Object 4x4 world matrix
     * @param viewProjMatrix Camera 4x4 view-projection matrix
     * @param opacity Object opacity (`transform.opacity`), multiplied with `material.opacity`
     * @param shadowFlags `SHADOW_CAST` and `SHADOW_RECEIVE` bits
     * @deprecated Since 0.3: record the draw in a `RenderSubmission` and call `submit()`.
     */
    public renderMesh3D(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity: number = 1,
        shadowFlags: number = SHADOW_CAST | SHADOW_RECEIVE,
    ): void {
        if (this.#viewProjPending) {
            this.#passData.set(viewProjMatrix, PASS_VIEW_PROJ);
            this.#passDirty = true;
            this.#viewProjPending = false;
        }
        if (!this.#gl || this.#contextLost || this.#skipPass) return;
        this.#queue.add(
            mesh,
            material,
            worldMatrix,
            opacity,
            shadowFlags,
            this.#passData,
            PASS_VIEW_PROJ,
            this.#shadowFeatures(),
        );
    }

    /** `FEATURE_*` bits of surfaces that receive shadows with the lights of the pass, `0` when none casts any. */
    #shadowFeatures(): number {
        if (this.#shadow.viewCount === 0 || this.#shadowsUnsupported) return 0;
        return this.#shadow.multiple ? FEATURE_SHADOW | FEATURE_SHADOW_ATLAS : FEATURE_SHADOW;
    }

    /**
     * Queues `mesh` for the shadow map of the pass only. Ignored while no light casts shadows.
     *
     * @param mesh Geometry drawn into the shadow map
     * @param material Surface of the mesh (wireframe materials do not cast)
     * @param worldMatrix Object 4x4 world matrix
     * @deprecated Since 0.3: record the draw with `shadowOnly` in a `RenderSubmission` and call `submit()`.
     */
    public renderShadowCaster3D(mesh: BrioMesh, material: BrioMaterial, worldMatrix: Mat4): void {
        if (!this.#gl || this.#contextLost || this.#skipPass) return;
        if (this.#shadowFeatures() === 0) return;
        this.#queue.addCaster(mesh, material, worldMatrix);
    }

    /**
     * Ends the pass and composites it onto the 2D canvas at once.
     *
     * @deprecated Since 0.3: use `endPass()`, then `present()` once after the last pass.
     */
    public endFrame(): void {
        this.endPass();
        this.present();
    }

    /** Body of `beginPass()` and `beginFrame()`: framebuffer, viewport, scissor and clears. */
    #beginPassCore(
        viewport: ViewportRect,
        clearColor: string | undefined,
        renderTarget?: BrioRenderTarget,
        keepColor?: boolean,
        renderScale?: number,
    ): void {
        // A run never ended (an exception mid-frame) left the 2D state behind
        if (this.#spriteRunOpen) this.#abandonSprites();
        this.#queue.reset();
        this.#skipPass = false;
        this.#reduced = false;
        this.#effected = false;
        this.#passTarget = renderTarget;
        const gl = this.#gl;
        if (!gl || !this.#surface || !this.#glCanvas || this.#contextLost) return;

        const offscreen = renderTarget ? this.#renderTargetFor(gl, renderTarget) : undefined;
        if (renderTarget && !offscreen) {
            this.#skipPass = true;
            return;
        }
        const target = this.#target;
        let w: number;
        let h: number;
        if (renderTarget && offscreen) {
            w = renderTarget.width;
            h = renderTarget.height;
            this.#passFramebuffer = offscreen.framebuffer;
        } else {
            w = target ? target.width : this.#surface.width;
            h = target ? target.height : this.#surface.height;
            if (!target && (this.#glCanvas.width !== w || this.#glCanvas.height !== h)) {
                this.#glCanvas.width = Math.max(1, w);
                this.#glCanvas.height = Math.max(1, h);
                this.#canvasStale = true;
            }
            this.#passFramebuffer = target ? target.framebuffer : null;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);

        this.#px = Math.round(viewport.x * w);
        this.#py = Math.round(viewport.y * h);
        this.#pw = Math.round(viewport.width * w);
        this.#ph = Math.round(viewport.height * h);
        // GL window coordinates start at the bottom-left corner
        const glY = h - this.#py - this.#ph;
        this.#glY = glY;
        this.#shadowReady = false;

        const keep = keepColor === true && !renderTarget;
        this.#keep = keep;
        if (!target && !renderTarget && this.#canvasStale) {
            // The union composite of present() also copies the space between viewports: keep it transparent
            this.#canvasStale = false;
            if (keep || this.#px > 0 || this.#py > 0 || this.#pw < w || this.#ph < h) {
                gl.scissor(0, 0, w, h);
                gl.clearColor(0, 0, 0, 0);
                gl.clear(gl.COLOR_BUFFER_BIT);
            }
        }
        if (!target && !renderTarget && this.#effects.chain.active) {
            this.#beginEffects(gl, renderScale ?? 1, w, h);
        }
        if (!target && !renderTarget && !this.#effected && isReduced(renderScale)) {
            this.#beginReduced(gl, renderScale, w, h);
        }
        // Shaders encode sRGB for the canvas, and write linear values into render targets and for the effects
        const linear = renderTarget !== undefined || (this.#effected && this.#effects.linear);
        const encode = linear ? 0 : 1;
        if (this.#passData[PASS_ENCODE] !== encode) {
            this.#passData[PASS_ENCODE] = encode;
            this.#passDirty = true;
        }
        if (
            this.#passData[PASS_RESOLUTION] !== this.#pw ||
            this.#passData[PASS_RESOLUTION + 1] !== this.#ph
        ) {
            this.#passData[PASS_RESOLUTION] = this.#pw;
            this.#passData[PASS_RESOLUTION + 1] = this.#ph;
            this.#passDirty = true;
        }
        gl.viewport(this.#px, this.#glY, this.#pw, this.#ph);
        gl.scissor(this.#px, this.#glY, this.#pw, this.#ph);

        // Without an opaque clear color the 2D content under the viewport is erased, like Canvas2DBackend
        if (keep) {
            this.#clearOn2D = false;
            if (this.#reduced) gl.clearColor(0, 0, 0, 0);
        } else if (clearColor) {
            const clear = this.#clearValue;
            this.#clearOn2D = !this.#colors.clearValue(clear, clearColor, linear);
            gl.clearColor(clear[0], clear[1], clear[2], clear[3]);
        } else {
            // Literals: floats read from the array are boxed until V8 optimizes this method
            this.#clearOn2D = true;
            gl.clearColor(0, 0, 0, 0);
        }
        this.#setDepthMask(true);
        if (offscreen?.drawAll) gl.drawBuffers(offscreen.drawAll);
        gl.clear(
            keep && !this.#reduced
                ? gl.DEPTH_BUFFER_BIT
                : gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT,
        );
        if (offscreen?.drawAll && offscreen.drawFirst) {
            // Extra attachments hold data, not color: they start each pass at zero. Built-in programs write one
            // output, and attachments a program does not write are undefined, so only the first stays enabled
            for (let i = 1; i < offscreen.drawAll.length; i++) {
                gl.clearBufferfv(gl.COLOR, i, ZERO_COLOR);
            }
            gl.drawBuffers(offscreen.drawFirst);
        }
    }

    /** Moves the pass into the smaller image, unless the context cannot provide one. */
    #beginReduced(
        gl: WebGL2RenderingContext,
        scale: number,
        canvasWidth: number,
        canvasHeight: number,
    ): void {
        const width = scaledSize(this.#pw, scale, canvasWidth);
        const height = scaledSize(this.#ph, scale, canvasHeight);
        const framebuffer = this.#scaled.framebuffer(gl, width, height);
        this.#enterImage(gl, framebuffer, width, height);
    }

    /** Moves the pass into the image that its effects start from, unless the context cannot provide one. */
    #beginEffects(
        gl: WebGL2RenderingContext,
        scale: number,
        canvasWidth: number,
        canvasHeight: number,
    ): void {
        if (this.#pw <= 0 || this.#ph <= 0) return;
        const width = scaledSize(this.#pw, scale, canvasWidth);
        const height = scaledSize(this.#ph, scale, canvasHeight);
        const framebuffer = this.#effects.begin(gl, width, height);
        this.#effected = framebuffer !== undefined;
        this.#enterImage(gl, framebuffer, width, height);
    }

    /** Makes `framebuffer` the target of the pass, which covers it, or stays on the canvas without one. */
    #enterImage(
        gl: WebGL2RenderingContext,
        framebuffer: WebGLFramebuffer | undefined,
        width: number,
        height: number,
    ): void {
        this.#forgetBindings();
        this.#reduced = framebuffer !== undefined;
        if (framebuffer) {
            this.#viewX = this.#px;
            this.#viewY = this.#py;
            this.#viewW = this.#pw;
            this.#viewH = this.#ph;
            this.#px = 0;
            this.#py = 0;
            this.#pw = width;
            this.#ph = height;
            this.#glY = 0;
            this.#passFramebuffer = framebuffer;
        }
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
    }

    /** Enlarges the smaller image of the pass that ended into its viewport on the canvas. */
    #presentReduced(gl: WebGL2RenderingContext): void {
        const canvas = this.#glCanvas;
        if (!canvas) return;
        const y = canvas.height - this.#viewY - this.#viewH;
        this.#scaled.present(
            gl,
            this.#pw,
            this.#ph,
            this.#upscale,
            this.#keep,
            this.#viewX,
            y,
            this.#viewW,
            this.#viewH,
        );
        this.#leaveImage(gl, y);
    }

    /** Runs the effects of the pass that ended, the last of them into its viewport on the canvas. */
    #presentEffects(gl: WebGL2RenderingContext): void {
        const canvas = this.#glCanvas;
        if (!canvas) return;
        const out = this.#effectOutput;
        out.x = this.#viewX;
        out.y = canvas.height - this.#viewY - this.#viewH;
        out.width = this.#viewW;
        out.height = this.#viewH;
        out.over = this.#keep;
        out.upscale = this.#upscale;
        // The chain binds its textures itself, and asks for images that may be uploaded now
        this.#forgetBindings();
        this.#effects.end(gl, out);
        this.#effected = false;
        gl.enable(gl.SCISSOR_TEST);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        this.#leaveImage(gl, out.y);
    }

    /** Goes back to the canvas after a pass into an image; `y` is the lower edge of its viewport. */
    #leaveImage(gl: WebGL2RenderingContext, y: number): void {
        gl.enable(gl.DEPTH_TEST);
        this.#forgetBindings();
        this.#cullEnabled = null;
        this.#blendEnabled = null;
        this.#reduced = false;
        this.#passFramebuffer = null;
        this.#px = this.#viewX;
        this.#py = this.#viewY;
        this.#pw = this.#viewW;
        this.#ph = this.#viewH;
        this.#glY = y;
    }

    /** Uploads the joint matrices written for this pass and binds the bone texture. */
    #uploadBones(gl: WebGL2RenderingContext, skins: SkinPalette): void {
        const rows = skins.rows;
        if (this.#boneRows !== rows || !this.#boneTexture) {
            if (this.#boneTexture) {
                removeItem(this.#ownedTextures, this.#boneTexture);
                gl.deleteTexture(this.#boneTexture);
            }
            this.#boneTexture = gl.createTexture();
            this.#ownedTextures.push(this.#boneTexture);
            this.#bindTexture(gl, 2, this.#boneTexture);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA32F, BONES_PER_ROW * BONE_TEXELS, rows);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            this.#boneRows = rows;
            skins.invalidate();
        }
        this.#bindTexture(gl, 2, this.#boneTexture);
        const from = skins.dirtyFrom;
        const to = skins.dirtyTo;
        if (to <= from) return;
        if (this.#activeUnit !== 2) {
            gl.activeTexture(gl.TEXTURE2);
            this.#activeUnit = 2;
        }
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texSubImage2D(
            gl.TEXTURE_2D,
            0,
            0,
            from,
            BONES_PER_ROW * BONE_TEXELS,
            to - from,
            gl.RGBA,
            gl.FLOAT,
            skins.data,
            from * BONE_ROW_FLOATS,
        );
        skins.uploaded();
    }

    /** Uploads the dirty blocks, then draws the shadow map, the opaque items and the transparent items. */
    #drawPass(gl: WebGL2RenderingContext): void {
        this.#drawCalls = 0;
        this.#trianglesRendered = 0;
        this.#instances = 0;
        this.#instancedDraws = 0;
        if (this.#lightsDirty && this.#lightsUbo) {
            gl.bindBuffer(gl.UNIFORM_BUFFER, this.#lightsUbo);
            gl.bufferSubData(gl.UNIFORM_BUFFER, 0, this.#lightData);
            this.#lightsDirty = false;
        }
        if (this.#passDirty && this.#passUbo) {
            this.#passDirty = false;
            const data = this.#passData;
            const uploaded = this.#passUploaded;
            let i = 0;
            while (i < PASS_FLOATS && data[i] === uploaded[i]) i++;
            if (i < PASS_FLOATS) {
                gl.bindBuffer(gl.UNIFORM_BUFFER, this.#passUbo);
                gl.bufferSubData(gl.UNIFORM_BUFFER, 0, data);
                uploaded.set(data);
            }
        }
        const queue = this.#queue;
        if (queue.skins.used) this.#uploadBones(gl, queue.skins);
        // Unlike Array.prototype.sort, allocates no work buffer per frame
        const list = queue.list;
        list.sort();

        if (this.#shadowFeatures() !== 0) {
            // Another view of the same camera this frame: same lights, same casters, same maps
            if (this.#reuseShadowMap && this.#shadowMapValid) this.#shadowReady = true;
            else this.#renderShadowMaps(gl);
        }
        this.#reuseShadowMap = false;

        this.#setBlend(false);
        this.#setDepthMask(true);
        const opaque = list.opaque;
        const opaqueCount = list.opaqueCount;
        for (let i = 0; i < opaqueCount; ) {
            const item = opaque[i];
            if (item.shadowOnly) {
                i++;
                continue;
            }
            if (item.instances) {
                this.#drawInstanceSet(gl, item);
                i++;
                continue;
            }
            const end = this.#instanceable(item.shader) ? queue.opaqueRunEnd(i) : i + 1;
            if (end - i >= MIN_AUTO_INSTANCES) {
                this.#drawInstanced(gl, opaque, i, end);
                // Seen from elsewhere, one of them may be alone
                if (this.#collecting) this.#programFor(gl, item.features, item.shader);
            } else for (let k = i; k < end; k++) this.#draw(gl, opaque[k]);
            i = end;
        }

        // Behind the opaque surfaces, which hide most of it, and under the translucent ones
        if (this.#skyOfPass) this.#drawSky(gl, this.#skyOfPass);

        if (list.transparentCount > 0) {
            this.#setBlend(true);
            this.#setDepthMask(false);
            const transparent = list.transparent;
            for (let i = 0; i < list.transparentCount; i++) {
                const item = transparent[i];
                if (item.instances) this.#drawInstanceSet(gl, item);
                else this.#draw(gl, item);
            }
            this.#setDepthMask(true);
        }

        queue.reset();
        this.#stats.drawCalls = this.#drawCalls;
        this.#stats.triangles = this.#trianglesRendered;
        this.#stats.instances = this.#instances;
        this.#stats.instancedDraws = this.#instancedDraws;
    }

    /**
     * Frees the GPU buffers uploaded for `mesh` (they are uploaded again if the mesh is drawn later).
     *
     * @param mesh Mesh whose geometry is released
     */
    public releaseMesh(mesh: BrioMesh): void {
        const geometry = this.#geometries.get(mesh);
        if (!geometry) return;
        this.#geometries.delete(mesh);
        this.#geometryFinalizer?.unregister(geometry);
        this.#freeGeometry(geometry);
    }

    /** Deletes the buffers and vertex arrays of a mesh, unless the context was replaced since. */
    #freeGeometry(geometry: GpuGeometry): void {
        this.#memory.remove("geometries", geometry);
        const gl = this.#gl;
        const buffers = geometry.wireBuffer
            ? [...geometry.buffers, geometry.wireBuffer]
            : geometry.buffers;
        const vaos = [geometry.vao];
        if (geometry.wireVao) vaos.push(geometry.wireVao);
        if (geometry.instanceVao) vaos.push(geometry.instanceVao);
        for (const buffer of buffers) {
            if (!this.#ownedBuffers.includes(buffer)) continue;
            removeItem(this.#ownedBuffers, buffer);
            if (gl && !this.#contextLost) gl.deleteBuffer(buffer);
        }
        for (const vao of vaos) {
            if (!this.#ownedVaos.includes(vao)) continue;
            removeItem(this.#ownedVaos, vao);
            if (gl && !this.#contextLost) gl.deleteVertexArray(vao);
            if (this.#currentVao === vao) this.#currentVao = null;
        }
    }

    /**
     * Frees the GPU texture uploaded for `texture`.
     *
     * @param texture Texture whose GPU copy is released
     */
    public releaseTexture(texture: BrioTexture): void {
        this.#releaseCopy(this.#textures, texture);
        this.#releaseCopy(this.#linearTextures, texture);
    }

    #releaseCopy(copies: WeakMap<BrioTexture, WebGLTexture>, texture: BrioTexture): void {
        const handle = copies.get(texture);
        if (!handle) return;
        copies.delete(texture);
        removeItem(this.#ownedTextures, handle);
        this.#memory.remove("textures", handle);
        if (this.#gl && !this.#contextLost) this.#gl.deleteTexture(handle);
        this.#forgetBinding(handle);
    }

    /**
     * Frees every GPU resource, the program cache, and the internal WebGL2 canvas.
     */
    public dispose(): void {
        const gl = this.#gl;
        if (gl && !this.#contextLost) {
            for (const buffer of this.#ownedBuffers) gl.deleteBuffer(buffer);
            for (const vao of this.#ownedVaos) gl.deleteVertexArray(vao);
            for (const texture of this.#ownedTextures) gl.deleteTexture(texture);
            for (const framebuffer of this.#ownedFramebuffers) gl.deleteFramebuffer(framebuffer);
            for (const info of this.#programs.values()) gl.deleteProgram(info.program);
            for (const info of this.#lastPrograms.values()) gl.deleteProgram(info.program);
            if (this.#lightsUbo) gl.deleteBuffer(this.#lightsUbo);
            if (this.#influencesUbo) gl.deleteBuffer(this.#influencesUbo);
            if (this.#passUbo) gl.deleteBuffer(this.#passUbo);
            if (this.#shadowUbo) gl.deleteBuffer(this.#shadowUbo);
            if (this.#shadowTexture) gl.deleteTexture(this.#shadowTexture);
            if (this.#shadowFramebuffer) gl.deleteFramebuffer(this.#shadowFramebuffer);
            if (this.#depthProgram) gl.deleteProgram(this.#depthProgram.program);
            if (this.#skyProgram) gl.deleteProgram(this.#skyProgram.program);
            for (const variant of this.#depthVariants) {
                if (variant) gl.deleteProgram(variant.program);
            }
            if (this.#errorProgram) gl.deleteProgram(this.#errorProgram.program);
            for (const query of this.#pendingQueries) gl.deleteQuery(query);
            if (this.#activeQuery) gl.deleteQuery(this.#activeQuery);
            this.#sprites.dispose(gl);
            this.#scaled.release(gl);
            this.#effects.release(gl);
            this.#planes.dispose(gl);
        }
        this.#resetResources();
        this.#gl = null;
        this.#glCanvas = undefined;
        this.#ctx2d = null;
        this.#surface = undefined;
    }

    #setupContext(): void {
        const gl = this.#gl;
        if (!gl) return;
        const attachments: unknown = gl.getParameter(gl.MAX_COLOR_ATTACHMENTS);
        const drawBuffers: unknown = gl.getParameter(gl.MAX_DRAW_BUFFERS);
        this.#capabilities = Object.freeze({
            ...WEBGL2_CAPABILITIES,
            maxColorAttachments: Math.max(
                4,
                Math.min(
                    typeof attachments === "number" ? attachments : 4,
                    typeof drawBuffers === "number" ? drawBuffers : 4,
                ),
            ),
            floatRenderTargets: gl.getExtension("EXT_color_buffer_float") !== null,
        });
        gl.enable(gl.DEPTH_TEST);
        gl.depthFunc(gl.LEQUAL);
        gl.enable(gl.SCISSOR_TEST);
        gl.cullFace(gl.BACK);
        gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        // Constant values used when a mesh has no normals / UVs (that attribute array stays disabled)
        gl.vertexAttrib3f(ATTR_NORMAL, 0, 1, 0);
        gl.vertexAttrib2f(ATTR_UV, 0, 0);
        // White tint for instanced draws without per-instance colors
        gl.vertexAttrib3f(ATTR_INSTANCE_COLOR, 1, 1, 1);
        this.#lightsUbo = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#lightsUbo);
        gl.bufferData(gl.UNIFORM_BUFFER, this.#lightData, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, LIGHTS_BINDING, this.#lightsUbo);
        this.#lightsDirty = false;
        this.#influencesUbo = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#influencesUbo);
        gl.bufferData(gl.UNIFORM_BUFFER, this.#influences, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, INFLUENCE_BINDING_GL, this.#influencesUbo);
        this.#passUbo = gl.createBuffer();
        gl.bindBuffer(gl.UNIFORM_BUFFER, this.#passUbo);
        gl.bufferData(gl.UNIFORM_BUFFER, this.#passData, gl.DYNAMIC_DRAW);
        gl.bindBufferBase(gl.UNIFORM_BUFFER, PASS_BINDING, this.#passUbo);
        this.#passUploaded.set(this.#passData);
        this.#passDirty = false;
        // The prefixed name has no typed overload; it exposes the same constants as the standard one
        const prefixed: unknown = gl.getExtension("WEBKIT_EXT_texture_filter_anisotropic");
        const ext: EXT_texture_filter_anisotropic | null =
            gl.getExtension("EXT_texture_filter_anisotropic") ??
            (isAnisotropyExtension(prefixed) ? prefixed : null);
        this.#anisotropy = ext
            ? {
                  ext,
                  max: Math.min(
                      MAX_ANISOTROPY,
                      gl.getParameter(ext.MAX_TEXTURE_MAX_ANISOTROPY_EXT) as number,
                  ),
              }
            : null;
    }

    #resetResources(): void {
        // Queries of a lost context are gone; the extension is looked up again on the new one
        this.#pendingQueries.length = 0;
        this.#activeQuery = null;
        this.#timerExt = undefined;
        this.#gpuTime = undefined;
        this.#geometries = new WeakMap();
        this.#textures = new WeakMap();
        this.#linearTextures = new WeakMap();
        this.#white = undefined;
        this.#memory.clear();
        this.#ownedBuffers = [];
        this.#ownedVaos = [];
        this.#ownedTextures = [];
        this.#ownedFramebuffers = [];
        this.#renderTargets = new WeakMap();
        this.#failedTargets = new WeakMap();
        this.#passFramebuffer = null;
        this.#scaled.forget();
        this.#effects.forget();
        this.#reduced = false;
        this.#effected = false;
        this.#sprites.reset();
        this.#planes.reset();
        this.#spriteRunOpen = false;
        this.#programs.clear();
        this.#lastPrograms.clear();
        this.#pendingPrograms.clear();
        this.#collecting = false;
        this.#lightsUbo = null;
        this.#influencesUbo = null;
        this.#lightsDirty = true;
        this.#passUbo = null;
        this.#passDirty = true;
        this.#failedPrograms.clear();
        this.#reportedFailures.clear();
        this.#shaderVersions.clear();
        this.#shadowUbo = null;
        this.#shadowTexture = null;
        this.#shadowFramebuffer = null;
        this.#shadowResolution = 0;
        this.#depthProgram = null;
        this.#skyProgram = undefined;
        this.#environments = new WeakMap();
        this.#depthVariants.fill(null);
        this.#instanceBuffer = null;
        this.#instanceSets = new WeakMap();
        this.#boneTexture = null;
        this.#boneRows = 0;
        this.#errorProgram = null;
        this.#shadowReady = false;
        this.#shadowMapValid = false;
        this.#shadowsUnsupported = false;
        this.#currentProgram = null;
        this.#currentVao = null;
        this.#cullEnabled = null;
        this.#blendEnabled = null;
        this.#depthMask = null;
        this.#frontFaceCW = null;
        this.#activeUnit = -1;
        this.#boundTextures.fill(undefined);
    }

    /** Map bits of the material: `0` without a texture, or while it cannot be sampled. */
    #mapFeatures(material: BrioMaterial): number {
        if (material.wireframe) return 0;
        const color = this.#colorMapFeatures(material.texture);
        if (!material.hasDetailMaps) return color;
        // Uploaded while the pass is queued, like the color map: a draw then only binds
        this.#detailTexture(material.normalMap, true);
        this.#detailTexture(material.metallicRoughnessMap, true);
        this.#detailTexture(material.occlusionMap, true);
        this.#detailTexture(material.emissiveMap, false);
        return color | FEATURE_DETAIL_MAPS;
    }

    #colorMapFeatures(texture: BrioTexture | undefined): number {
        if (!texture) return 0;
        // A pass never samples the render target it draws into (a feedback loop): the texture is left out
        const attachment = renderTargetAttachment(texture);
        if (attachment && attachment.target === this.#passTarget) return 0;
        if (!this.#textureFor(texture)) return 0;
        return attachment ? FEATURE_MAP | FEATURE_PREMULTIPLIED_MAP : FEATURE_MAP;
    }

    /**
     * Whether items drawn with `shader` can be instanced: not when its fragment hook reads `uWorld` or
     * `uNormalMatrix`, which the instanced variant only provides to the vertex stage (checked once per source).
     */
    #instanceable(shader: BrioShader | undefined): boolean {
        if (!shader?.fragment) return true;
        const cached = this.#hookReadsMatrices.get(shader);
        if (cached && cached.version === shader.version) return !cached.reads;
        const reads = /\bu(World|NormalMatrix)\b/.test(shader.fragment);
        this.#hookReadsMatrices.set(shader, { version: shader.version, reads });
        return !reads;
    }

    #draw(gl: WebGL2RenderingContext, item: DrawItem): void {
        const material = item.material;
        const geometry = this.#geometryFor(gl, item.mesh);
        const info = this.#prepareDraw(gl, item, 0);
        if (!info) return;

        // Per-draw uniforms; the material's were skipped by #prepareDraw() when this program already holds them
        gl.uniformMatrix4fv(info.uWorld, false, item.world);
        const mirrored = computeNormalMatrix(this.#normalMatrix, item.world);
        gl.uniformMatrix3fv(info.uNormalMatrix, false, this.#normalMatrix);
        // A mirroring transform flips the winding, so front faces become clockwise (as in three.js)
        this.#setFrontFaceCW(mirrored);
        if (item.skinBase >= 0) this.#setSkinBase(gl, item.skinBase);

        if (material.wireframe) {
            const vao = this.#wireVaoFor(gl, item.mesh, geometry);
            this.#bindVao(gl, vao);
            gl.drawElements(gl.LINES, geometry.wireCount, geometry.indexType, 0);
        } else {
            this.#bindVao(gl, geometry.vao);
            gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
        }
        this.#drawCalls++;
        this.#trianglesRendered += item.mesh.triangleCount;
    }

    /** Sets the constant `aSkinBase` read by single skinned draws, whose vertex arrays leave it disabled. */
    #setSkinBase(gl: WebGL2RenderingContext, base: number): void {
        gl.vertexAttrib1f(ATTR_SKIN_BASE, base);
    }

    /**
     * Draws `items[start..end)` (at most `MAX_INSTANCES_PER_DRAW`), which share mesh, material and program, with
     * instanced calls (R-08): one, or two when some transforms mirror. Falls back to one draw per item when the
     * instanced program is unavailable.
     */
    #drawInstanced(
        gl: WebGL2RenderingContext,
        items: readonly DrawItem[],
        start: number,
        end: number,
    ): void {
        const first = items[start];
        const info = this.#prepareDraw(gl, first, FEATURE_INSTANCED);
        if (!info) return;
        if (info === this.#errorProgram) {
            // The error material has no instanced variant: it would draw every instance at one place
            for (let i = start; i < end; i++) this.#draw(gl, items[i]);
            return;
        }
        const geometry = this.#geometryFor(gl, first.mesh);
        this.#bindVao(gl, this.#instanceVaoFor(gl, geometry));
        this.#drawInstances(gl, items, start, end, geometry);
    }

    /**
     * Fills the instance buffer with the matrices of `items[start..end)` (at most `MAX_INSTANCES_PER_DRAW`) and draws
     * them with the bound program and the mesh's instanced vertex array (bound by the caller). Instances whose
     * transform mirrors wind the other way: they fill the buffer from its end and get a second draw, so a run costs
     * at most two calls whatever the order of its mirrored items.
     */
    #drawInstances(
        gl: WebGL2RenderingContext,
        items: readonly DrawItem[],
        start: number,
        end: number,
        geometry: GpuGeometry,
    ): void {
        const stride = geometry.skinned ? SKINNED_INSTANCE_FLOATS : INSTANCE_FLOATS;
        let data = this.#instanceData;
        if (!data || data.length < MAX_INSTANCES_PER_DRAW * stride) {
            this.#instanceData = data = new Float32Array(MAX_INSTANCES_PER_DRAW * stride);
        }
        const triangles = items[start].mesh.triangleCount;
        const front = packInstances(data, 0, MAX_INSTANCES_PER_DRAW, items, start, end, stride);
        const back = end - start - front;
        if (front > 0) this.#flushInstances(gl, geometry, data, stride, 0, front, false, triangles);
        if (back > 0) {
            this.#flushInstances(
                gl,
                geometry,
                data,
                stride,
                MAX_INSTANCES_PER_DRAW - back,
                back,
                true,
                triangles,
            );
        }
    }

    /** Uploads `count` instances of `data` from instance `first` and draws them. */
    #flushInstances(
        gl: WebGL2RenderingContext,
        geometry: GpuGeometry,
        data: Float32Array,
        stride: number,
        first: number,
        count: number,
        mirrored: boolean,
        triangles: number,
    ): void {
        this.#setFrontFaceCW(mirrored);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#instanceBuffer);
        // A new store per draw: the driver never waits for an earlier draw still reading the previous one
        gl.bufferData(gl.ARRAY_BUFFER, data, gl.STREAM_DRAW, first * stride, count * stride);
        gl.drawElementsInstanced(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0, count);
        this.#drawCalls++;
        this.#trianglesRendered += triangles * count;
        this.#instances += count;
        this.#instancedDraws++;
    }

    /**
     * Draws the instances of a `BrioInstancedMesh` item from their GPU copy: one instanced call, two when some
     * transforms mirror. Falls back to one draw per instance (without color tints) when the instanced variant cannot
     * draw it: wireframe, a fragment hook that reads the object matrices, or the error material.
     */
    #drawInstanceSet(gl: WebGL2RenderingContext, item: DrawItem): void {
        const instances = item.instances;
        if (!instances) return;
        if (item.material.wireframe || !this.#instanceable(item.shader)) {
            this.#drawEachInstance(gl, item, instances);
            return;
        }
        const info = this.#prepareDraw(gl, item, FEATURE_INSTANCED);
        if (!info) return;
        if (info === this.#errorProgram) {
            // The records of particles are no matrices
            if (!instances.particles) this.#drawEachInstance(gl, item, instances);
            return;
        }
        this.#drawSetRanges(gl, item, instances);
    }

    /** Draws the front-facing, then the mirrored instances of `instances` with the bound program. */
    #drawSetRanges(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        instances: SubmittedInstances,
    ): void {
        const geometry = this.#geometryFor(gl, item.mesh);
        const set = this.#instanceSetFor(gl, instances, geometry);
        const triangles = item.mesh.triangleCount;
        const split = instances.mirroredStart;
        if (split > 0) {
            this.#bindVao(gl, set.vao);
            this.#drawInstanceRange(gl, geometry, split, false, triangles);
        }
        if (instances.count > split) {
            this.#bindVao(gl, set.mirroredVao);
            this.#drawInstanceRange(gl, geometry, instances.count - split, true, triangles);
        }
    }

    /** One instanced call for `count` instances of the bound vertex array. */
    #drawInstanceRange(
        gl: WebGL2RenderingContext,
        geometry: GpuGeometry,
        count: number,
        mirrored: boolean,
        triangles: number,
    ): void {
        this.#setFrontFaceCW(mirrored);
        gl.drawElementsInstanced(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0, count);
        this.#drawCalls++;
        this.#trianglesRendered += triangles * count;
        this.#instances += count;
        this.#instancedDraws++;
    }

    /** Draws each instance of `instances` with the per-object program, its matrices read from the instance data. */
    #drawEachInstance(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        instances: SubmittedInstances,
    ): void {
        const info = this.#prepareDraw(gl, item, 0);
        if (!info) return;
        const geometry = this.#geometryFor(gl, item.mesh);
        const wireframe = item.material.wireframe;
        this.#bindVao(gl, wireframe ? this.#wireVaoFor(gl, item.mesh, geometry) : geometry.vao);
        const data = instances.data;
        for (let k = 0; k < instances.count; k++) {
            const o = k * INSTANCE_FLOATS;
            gl.uniformMatrix4fv(info.uWorld, false, data, o, 16);
            gl.uniformMatrix3fv(info.uNormalMatrix, false, data, o + 16, 9);
            this.#setFrontFaceCW(k >= instances.mirroredStart);
            if (wireframe) gl.drawElements(gl.LINES, geometry.wireCount, geometry.indexType, 0);
            else gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
            this.#drawCalls++;
            this.#trianglesRendered += item.mesh.triangleCount;
        }
    }

    /**
     * The GPU copy of `instances` drawn with `geometry`: buffers created on first use, data uploaded again when its
     * version changed, vertex arrays set up again when the geometry, the colors or the mirrored split changed.
     */
    #instanceSetFor(
        gl: WebGL2RenderingContext,
        instances: SubmittedInstances,
        geometry: GpuGeometry,
    ): GpuInstanceSet {
        let set = this.#instanceSets.get(instances);
        if (!set) {
            set = {
                buffer: gl.createBuffer(),
                colorBuffer: null,
                vao: gl.createVertexArray(),
                mirroredVao: gl.createVertexArray(),
                geometry: undefined,
                hasColors: false,
                mirroredStart: -1,
                version: -1,
            };
            this.#ownedBuffers.push(set.buffer);
            this.#ownedVaos.push(set.vao, set.mirroredVao);
            this.#instanceSets.set(instances, set);
            this.#instanceFinalizer?.register(instances, set, set);
        }
        if (set.version !== instances.version) {
            set.version = instances.version;
            gl.bindBuffer(gl.ARRAY_BUFFER, set.buffer);
            gl.bufferData(
                gl.ARRAY_BUFFER,
                instances.data,
                gl.DYNAMIC_DRAW,
                0,
                instances.count * INSTANCE_FLOATS,
            );
            const colors = instances.colors;
            if (colors) {
                if (!set.colorBuffer) {
                    set.colorBuffer = gl.createBuffer();
                    this.#ownedBuffers.push(set.colorBuffer);
                }
                gl.bindBuffer(gl.ARRAY_BUFFER, set.colorBuffer);
                gl.bufferData(gl.ARRAY_BUFFER, colors, gl.DYNAMIC_DRAW, 0, instances.count * 3);
            }
        }
        const hasColors = instances.colors !== undefined;
        if (set.geometry !== geometry || set.hasColors !== hasColors) {
            set.geometry = geometry;
            set.hasColors = hasColors;
            set.mirroredStart = -1;
            this.#setUpInstanceVao(gl, set.vao, geometry, set, 0);
        }
        // The mirrored range starts where the front-facing one ends, which moves whenever grid culling packs other
        // cells: point its vertex array there only when it is drawn (some instance is mirrored)
        const split = instances.mirroredStart;
        if (instances.count > split && set.mirroredStart !== split) {
            set.mirroredStart = split;
            this.#setUpInstanceVao(gl, set.mirroredVao, geometry, set, split);
        }
        return set;
    }

    /** Points `vao` at the mesh buffers and at the instances of `set` from instance `first`. */
    #setUpInstanceVao(
        gl: WebGL2RenderingContext,
        vao: WebGLVertexArrayObject,
        geometry: GpuGeometry,
        set: GpuInstanceSet,
        first: number,
    ): void {
        this.#bindVao(gl, vao);
        const layout = geometry.layout;
        for (let i = 0; i < layout.length; i++) {
            const attribute = layout[i];
            gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
            gl.enableVertexAttribArray(attribute.location);
            gl.vertexAttribPointer(attribute.location, attribute.size, attribute.type, false, 0, 0);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometry.indexBuffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, set.buffer);
        const base = first * INSTANCE_STRIDE;
        for (let column = 0; column < 4; column++) {
            const location = ATTR_INSTANCE_WORLD + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(
                location,
                4,
                gl.FLOAT,
                false,
                INSTANCE_STRIDE,
                base + column * 16,
            );
            gl.vertexAttribDivisor(location, 1);
        }
        for (let column = 0; column < 3; column++) {
            const location = ATTR_INSTANCE_NORMAL + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(
                location,
                3,
                gl.FLOAT,
                false,
                INSTANCE_STRIDE,
                base + 64 + column * 12,
            );
            gl.vertexAttribDivisor(location, 1);
        }
        if (set.hasColors && set.colorBuffer) {
            gl.bindBuffer(gl.ARRAY_BUFFER, set.colorBuffer);
            gl.enableVertexAttribArray(ATTR_INSTANCE_COLOR);
            gl.vertexAttribPointer(ATTR_INSTANCE_COLOR, 3, gl.FLOAT, false, 12, first * 12);
            gl.vertexAttribDivisor(ATTR_INSTANCE_COLOR, 1);
        } else {
            gl.disableVertexAttribArray(ATTR_INSTANCE_COLOR);
        }
    }

    /** Frees the GPU copy of `instances` now, instead of when the object is collected. */
    #releaseInstanceSet(instances: SubmittedInstances): void {
        const set = this.#instanceSets.get(instances);
        if (!set) return;
        this.#instanceSets.delete(instances);
        this.#instanceFinalizer?.unregister(set);
        this.#freeInstanceSet(set);
    }

    /** Deletes the buffers and vertex arrays of an instance set, unless the context was replaced since. */
    #freeInstanceSet(set: GpuInstanceSet): void {
        const gl = this.#gl;
        const buffers = set.colorBuffer ? [set.buffer, set.colorBuffer] : [set.buffer];
        for (const buffer of buffers) {
            // Not owned: a buffer of a context replaced since, already gone
            if (!this.#ownedBuffers.includes(buffer)) continue;
            removeItem(this.#ownedBuffers, buffer);
            if (gl && !this.#contextLost) gl.deleteBuffer(buffer);
        }
        for (const vao of [set.vao, set.mirroredVao]) {
            if (!this.#ownedVaos.includes(vao)) continue;
            removeItem(this.#ownedVaos, vao);
            if (gl && !this.#contextLost) gl.deleteVertexArray(vao);
            if (this.#currentVao === vao) this.#currentVao = null;
        }
    }

    /**
     * Binds the program of `item` (with `extraFeatures`, such as `FEATURE_INSTANCED`) and uploads its material
     * state: color, textures, alpha cutoff, emissive, roughness and metalness, shadow map, custom parameters and
     * culling. Values the program already holds are skipped (items are grouped by program, then material, so a run
     * of one material uploads them once).
     *
     * @returns The bound program, `undefined` when nothing can draw the item
     */
    #prepareDraw(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        extraFeatures: number,
    ): ProgramInfo | undefined {
        const material = item.material;
        // Without a shadow map this pass (no depth texture support, nothing cast), draw the unshadowed variant
        const features =
            (item.features & FEATURE_SHADOW) !== 0 && !this.#shadowReady
                ? item.features & ~(FEATURE_SHADOW | FEATURE_SHADOW_ATLAS)
                : item.features;
        const info = this.#programFor(gl, features | extraFeatures, item.shader);
        if (!info) return undefined;

        if (this.#currentProgram !== info.program) {
            gl.useProgram(info.program);
            this.#currentProgram = info.program;
        }

        if (
            info.colorSource !== material.color ||
            info.materialOpacity !== material.opacity ||
            info.drawOpacity !== item.opacity
        ) {
            this.#uploadColor(gl, info, material, item.opacity);
        }

        // Before the color map: a texture uploaded here goes through its unit
        if ((features & FEATURE_DETAIL_MAPS) !== 0) this.#useDetailMaps(gl, info, material);
        this.#useTextureParameters(gl, info, material);
        const flags = surfaceFlags(material, item.blended);
        if (info.flags !== flags) {
            info.flags = flags;
            gl.uniform1i(info.uFlags, flags);
        }
        const map = (item.features & FEATURE_MAP) !== 0 && material.texture;
        const handle = map ? this.#textureFor(map) : undefined;
        if (handle) this.#bindTexture(gl, 0, handle);
        if (
            (item.features & FEATURE_ALPHA_TEST) !== 0 &&
            info.alphaCutoff !== material.alphaCutoff
        ) {
            gl.uniform1f(info.uAlphaCutoff, material.alphaCutoff);
            info.alphaCutoff = material.alphaCutoff;
        }
        if (
            info.emissiveSource !== material.emissive ||
            info.emissiveIntensity !== material.emissiveIntensity
        ) {
            this.#uploadEmissive(gl, info, material);
        }
        if (
            (features & (FEATURE_STANDARD | FEATURE_TOON)) !== 0 &&
            (info.roughness !== material.roughness ||
                info.metalness !== secondSurfaceParameter(material))
        ) {
            info.roughness = material.roughness;
            info.metalness = secondSurfaceParameter(material);
            gl.uniform2f(info.uRoughnessMetalness, info.roughness, info.metalness);
        }
        if (
            (features & FEATURE_LIT) !== 0 &&
            (info.lightsLow !== item.lightsLow || info.lightsHigh !== item.lightsHigh)
        ) {
            writeLightSet(this.#lightSet, 0, item.lightsLow, item.lightsHigh);
            gl.uniform4fv(info.uLightSet, this.#lightSet);
            info.lightsLow = item.lightsLow;
            info.lightsHigh = item.lightsHigh;
        }
        if ((features & FEATURE_SHADOW) !== 0) {
            this.#bindTexture(gl, 1, this.#shadowTexture);
            if (
                (features & FEATURE_SHADOW_ATLAS) === 0 &&
                info.shadowVersion !== this.#shadowVersion
            ) {
                const shadow = this.#shadowParameters;
                this.#shadow.packParameters(shadow, 0);
                gl.uniformMatrix4fv(info.uShadowMatrix, false, this.#shadow.matrices[0]);
                gl.uniform4f(info.uShadowParams, shadow[0], shadow[1], shadow[2], shadow[3]);
                gl.uniform1f(info.uShadowStrength, shadow[4]);
                info.shadowVersion = this.#shadowVersion;
            }
        }
        if ((features & FEATURE_ENVIRONMENT) !== 0) {
            const light = this.#environment && this.#environmentFor(gl, this.#environment)?.light;
            this.#bindTexture(gl, ENVIRONMENT_UNIT, light ?? this.#whiteTexture(gl));
        }
        if (info.custom) {
            uploadShaderParameters(
                gl,
                info.program,
                info.parameters,
                material.parameters,
                this.#globals.values,
                this.#linearColor,
            );
        }

        this.#setCull(!material.doubleSided && !material.wireframe);
        return info;
    }

    /** Binds the detail maps of `material`, white for a missing one, and uploads their strengths. */
    #useDetailMaps(gl: WebGL2RenderingContext, info: ProgramInfo, material: BrioMaterial): void {
        const white = this.#whiteTexture(gl);
        const normal = this.#detailTexture(material.normalMap, true);
        const surface = this.#detailTexture(material.metallicRoughnessMap, true);
        const occlusion = this.#detailTexture(material.occlusionMap, true);
        const emissive = this.#detailTexture(material.emissiveMap, false);
        this.#bindTexture(gl, DETAIL_UNIT, normal ?? white);
        this.#bindTexture(gl, DETAIL_UNIT + 1, surface ?? white);
        this.#bindTexture(gl, DETAIL_UNIT + 2, occlusion ?? white);
        this.#bindTexture(gl, DETAIL_UNIT + 3, emissive ?? white);
        // White as a normal leans to one side: without its map the relief is flat
        const scale = normal ? material.normalScale : 0;
        const strength = material.occlusionStrength;
        if (info.normalScale === scale && info.occlusionStrength === strength) return;
        gl.uniform2f(info.uDetail, scale, strength);
        info.normalScale = scale;
        info.occlusionStrength = strength;
    }

    /** GPU copy of a detail map; `undefined` without one, while it loads, or when the pass draws into it. */
    #detailTexture(texture: BrioTexture | undefined, linear: boolean): WebGLTexture | undefined {
        if (!texture) return undefined;
        const attachment = renderTargetAttachment(texture);
        if (attachment && attachment.target === this.#passTarget) return undefined;
        return this.#textureFor(texture, linear);
    }

    /** Binds the textures that the hooks of the program declare, white for a missing one. */
    #useTextureParameters(
        gl: WebGL2RenderingContext,
        info: ProgramInfo,
        material: BrioMaterial,
    ): void {
        const { textures } = info;
        for (let i = 0; i < textures.length; i++) {
            const { name, linear } = textures[i];
            const texture = textureValue(name, material.parameters, this.#globals.values);
            const handle = texture && this.#textureFor(texture, linear);
            this.#bindTexture(gl, PARAMETER_UNIT + i, handle ?? this.#whiteTexture(gl));
        }
    }

    /** GPU copies of `environment`, uploaded on first use. */
    #environmentFor(gl: WebGL2RenderingContext, environment: BrioEnvironment): GpuEnvironment {
        const cached = this.#environments.get(environment);
        if (cached) return cached;
        const copy: GpuEnvironment = { light: undefined, sky: undefined };
        this.#environments.set(environment, copy);
        const { data } = environment;
        if (!data) return copy;
        const limit: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        const upload = (pixels: Uint16Array, width: number, height: number): WebGLTexture => {
            const handle = gl.createTexture();
            this.#ownedTextures.push(handle);
            this.#bindTexture(gl, ENVIRONMENT_UNIT, handle);
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA16F, width, height);
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, width, height, gl.RGBA, gl.HALF_FLOAT, pixels);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            this.#memory.set("textures", handle, textureBytes(width, height, false, 8));
            return handle;
        };
        copy.light = upload(data.light, ENVIRONMENT_WIDTH, ENVIRONMENT_HEIGHT);
        if (typeof limit === "number" && data.skyWidth > limit) {
            BrioConsole.report(
                "warn",
                `BrioJS WebGL2Backend: environment '${environment.name}' is ${data.skyWidth} pixels wide, and the device allows ${limit}: its sky is not drawn.`,
            );
        } else copy.sky = upload(data.sky, data.skyWidth, data.skyHeight);
        return copy;
    }

    #releaseEnvironment(environment: BrioEnvironment): void {
        const copy = this.#environments.get(environment);
        if (!copy) return;
        this.#environments.delete(environment);
        for (const handle of [copy.light, copy.sky]) {
            if (!handle) continue;
            removeItem(this.#ownedTextures, handle);
            this.#memory.remove("textures", handle);
            if (this.#gl && !this.#contextLost) this.#gl.deleteTexture(handle);
            this.#forgetBinding(handle);
        }
    }

    /** Draws `environment` where the pass has drawn nothing. */
    #drawSky(gl: WebGL2RenderingContext, environment: BrioEnvironment): void {
        const texture = this.#environmentFor(gl, environment).sky;
        if (!texture) return;
        this.#skyProgram ??= this.#createSkyProgram(gl);
        const { program, directions, vao } = this.#skyProgram;
        if (this.#currentProgram !== program) {
            gl.useProgram(program);
            this.#currentProgram = program;
        }
        packSkyDirections(this.#skyDirections, this.#passData, PASS_VIEW_PROJ);
        gl.uniform4fv(directions, this.#skyDirections);
        this.#bindTexture(gl, 0, texture);
        this.#bindVao(gl, vao);
        this.#setCull(false);
        this.#setDepthMask(false);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
        this.#setDepthMask(true);
        this.#drawCalls++;
        this.#trianglesRendered++;
    }

    #createSkyProgram(gl: WebGL2RenderingContext): SkyProgram {
        const vertex = this.#compile(gl, gl.VERTEX_SHADER, SKY_VERTEX_GLSL);
        const fragment = this.#compile(gl, gl.FRAGMENT_SHADER, SKY_FRAGMENT_GLSL);
        const program = gl.createProgram();
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.linkProgram(program);
        gl.deleteShader(vertex);
        gl.deleteShader(fragment);
        gl.uniformBlockBinding(program, gl.getUniformBlockIndex(program, "BrioPass"), PASS_BINDING);
        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        return { program, directions: gl.getUniformLocation(program, "uDirections"), vao };
    }

    #whiteTexture(gl: WebGL2RenderingContext): WebGLTexture {
        if (this.#white) return this.#white;
        const white = gl.createTexture();
        this.#ownedTextures.push(white);
        this.#bindTexture(gl, 0, white);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.RGBA8, 1, 1);
        const pixel = new Uint8Array([255, 255, 255, 255]);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        this.#white = white;
        return white;
    }

    /** Uploads the base color of `material` when it differs from the one the program holds. */
    #uploadColor(
        gl: WebGL2RenderingContext,
        info: ProgramInfo,
        material: BrioMaterial,
        opacity: number,
    ): void {
        info.colorSource = material.color;
        info.materialOpacity = material.opacity;
        info.drawOpacity = opacity;
        const rgba = this.#colorScratch;
        packBaseColor(rgba, 0, material, opacity, this.#colors);
        const last = info.color;
        if (
            last[0] !== rgba[0] ||
            last[1] !== rgba[1] ||
            last[2] !== rgba[2] ||
            last[3] !== rgba[3]
        ) {
            last.set(rgba);
            gl.uniform4fv(info.uColor, rgba);
        }
    }

    /** Uploads the emitted light of `material` when it differs from the one the program holds. */
    #uploadEmissive(gl: WebGL2RenderingContext, info: ProgramInfo, material: BrioMaterial): void {
        info.emissiveSource = material.emissive;
        info.emissiveIntensity = material.emissiveIntensity;
        const emissive = this.#emissiveScratch;
        packEmissive(emissive, 0, material, this.#colors);
        const last = info.emissive;
        if (last[0] !== emissive[0] || last[1] !== emissive[1] || last[2] !== emissive[2]) {
            last.set(emissive);
            gl.uniform3fv(info.uEmissive, emissive);
        }
    }

    #geometryFor(gl: WebGL2RenderingContext, mesh: BrioMesh): GpuGeometry {
        // The upload lives in its own method: its closure captures `gl`, which makes V8 allocate a context on every
        // call of the function that holds it, cache hits included
        const geometry = this.#geometries.get(mesh);
        if (!geometry) return this.#uploadGeometry(gl, mesh);
        if (geometry.version !== mesh.version) return this.#refreshGeometry(gl, mesh, geometry);
        return geometry;
    }

    /** Writes the vertices of `mesh` that changed since the buffers were filled (`mesh.markAttributeDirty()`). */
    #refreshGeometry(
        gl: WebGL2RenderingContext,
        mesh: BrioMesh,
        geometry: GpuGeometry,
    ): GpuGeometry {
        if (geometry.layoutVersion !== mesh.layoutVersion) {
            this.releaseMesh(mesh);
            return this.#uploadGeometry(gl, mesh);
        }
        const range = this.#changedRange;
        for (const { location, size, buffer } of geometry.layout) {
            if (location === ATTR_UV && mesh.uvs2) {
                const updates = this.#uvUpdates;
                if (!updates.read(mesh, geometry.version, range)) continue;
                const { start, end } = range;
                gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
                gl.bufferSubData(gl.ARRAY_BUFFER, start * 16, updates.data, 0, (end - start) * 4);
                continue;
            }
            const attribute = MUTABLE_ATTRIBUTES[location];
            if (!attribute || !mesh.changedSince(attribute, geometry.version, range)) continue;
            const data = mesh[attribute];
            if (!data) continue;
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            const { start, end } = range;
            const length = (end - start) * size;
            gl.bufferSubData(gl.ARRAY_BUFFER, start * size * 4, data, start * size, length);
        }
        geometry.version = mesh.version;
        return geometry;
    }

    /** Uploads the buffers and VAO of `mesh` and caches them (first draw of the mesh). */
    #uploadGeometry(gl: WebGL2RenderingContext, mesh: BrioMesh): GpuGeometry {
        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        this.#bindVao(gl, vao);
        const buffers: WebGLBuffer[] = [];
        const layout: GpuGeometry["layout"] = [];
        const vertexCount = mesh.vertexCount;
        const upload = (
            location: number,
            data: Float32Array | Uint16Array,
            size: number,
            type: number = gl.FLOAT,
        ): void => {
            if (data.length < vertexCount * size) return;
            const buffer = gl.createBuffer();
            gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
            gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, type, false, 0, 0);
            buffers.push(buffer);
            layout.push({ location, size, type, buffer });
        };
        upload(ATTR_POSITION, mesh.positions, 3);
        upload(ATTR_NORMAL, mesh.normals, 3);
        if (mesh.uvs2) {
            const pairs = new Float32Array(vertexCount * 4);
            packUVs(mesh, 0, vertexCount, pairs);
            upload(ATTR_UV, pairs, 4);
        } else upload(ATTR_UV, mesh.uvs, 2);
        if (mesh.tangents) upload(ATTR_TANGENT, mesh.tangents, 4);
        if (mesh.colors) upload(ATTR_COLOR, mesh.colors, 4);
        if (mesh.joints && mesh.weights) {
            upload(ATTR_JOINTS, mesh.joints, 4, gl.UNSIGNED_SHORT);
            upload(ATTR_WEIGHTS, mesh.weights, 4);
        }

        const indexBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, indexBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, mesh.indices, gl.STATIC_DRAW);
        buffers.push(indexBuffer);
        this.#ownedBuffers.push(...buffers);

        const geometry: GpuGeometry = {
            version: mesh.version,
            layoutVersion: mesh.layoutVersion,
            vao,
            buffers,
            layout,
            skinned: mesh.joints !== undefined && mesh.weights !== undefined,
            indexBuffer,
            indexType: mesh.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT,
            indexCount: mesh.indices.length,
            wireCount: 0,
        };
        this.#geometries.set(mesh, geometry);
        this.#geometryFinalizer?.register(mesh, geometry, geometry);
        this.#memory.set("geometries", geometry, geometryBytes(mesh));
        return geometry;
    }

    /**
     * Builds (once) the instanced VAO of a mesh: its vertex buffers and index buffer, plus the shared instance buffer
     * as a per-instance world matrix (locations 3 to 6) and normal matrix (7 to 9).
     */
    #instanceVaoFor(gl: WebGL2RenderingContext, geometry: GpuGeometry): WebGLVertexArrayObject {
        if (geometry.instanceVao) return geometry.instanceVao;
        if (!this.#instanceBuffer) {
            this.#instanceBuffer = gl.createBuffer();
            this.#ownedBuffers.push(this.#instanceBuffer);
        }
        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        this.#bindVao(gl, vao);
        for (const attribute of geometry.layout) {
            gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
            gl.enableVertexAttribArray(attribute.location);
            gl.vertexAttribPointer(attribute.location, attribute.size, attribute.type, false, 0, 0);
        }
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, geometry.indexBuffer);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#instanceBuffer);
        const stride = (geometry.skinned ? SKINNED_INSTANCE_FLOATS : INSTANCE_FLOATS) * 4;
        for (let column = 0; column < 4; column++) {
            const location = ATTR_INSTANCE_WORLD + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, 4, gl.FLOAT, false, stride, column * 16);
            gl.vertexAttribDivisor(location, 1);
        }
        for (let column = 0; column < 3; column++) {
            const location = ATTR_INSTANCE_NORMAL + column;
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, 3, gl.FLOAT, false, stride, 64 + column * 12);
            gl.vertexAttribDivisor(location, 1);
        }
        if (geometry.skinned) {
            gl.enableVertexAttribArray(ATTR_SKIN_BASE);
            gl.vertexAttribPointer(ATTR_SKIN_BASE, 1, gl.FLOAT, false, stride, INSTANCE_STRIDE);
            gl.vertexAttribDivisor(ATTR_SKIN_BASE, 1);
        }
        geometry.instanceVao = vao;
        return vao;
    }

    /** Builds (once) a VAO sharing the mesh vertex buffers with a line-list index buffer of triangle edges. */
    #wireVaoFor(
        gl: WebGL2RenderingContext,
        mesh: BrioMesh,
        geometry: GpuGeometry,
    ): WebGLVertexArrayObject {
        if (geometry.wireVao) return geometry.wireVao;
        const lines = wireframeIndices(mesh.indices);
        const vao = gl.createVertexArray();
        this.#ownedVaos.push(vao);
        this.#bindVao(gl, vao);
        for (const attribute of geometry.layout) {
            // Lines need the position and, for a skinned mesh, what bends it
            const { location } = attribute;
            if (location === ATTR_NORMAL || location === ATTR_UV || location === ATTR_COLOR)
                continue;
            gl.bindBuffer(gl.ARRAY_BUFFER, attribute.buffer);
            gl.enableVertexAttribArray(attribute.location);
            gl.vertexAttribPointer(attribute.location, attribute.size, attribute.type, false, 0, 0);
        }
        const lineBuffer = gl.createBuffer();
        gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, lineBuffer);
        gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, lines, gl.STATIC_DRAW);
        this.#ownedBuffers.push(lineBuffer);

        geometry.wireVao = vao;
        geometry.wireBuffer = lineBuffer;
        geometry.wireCount = lines.length;
        this.#memory.set("geometries", geometry, geometryBytes(mesh) + lines.byteLength);
        return vao;
    }

    /**
     * Uploads (once) a decoded `BrioTexture` with mipmaps, as sRGB or, when `linear`, as plain numbers; `undefined` while
     * it is still decoding.
     */
    #textureFor(texture: BrioTexture, linear: boolean = false): WebGLTexture | undefined {
        const copies = linear ? this.#linearTextures : this.#textures;
        const cached = copies.get(texture);
        if (cached) return cached;
        const gl = this.#gl;
        if (!gl) return undefined;
        const attachment = renderTargetAttachment(texture);
        if (attachment)
            return this.#renderTargetFor(gl, attachment.target)?.colors[attachment.index];
        const source: TexImageSource | undefined =
            texture.bitmap ??
            (texture.isDecoded || (texture.element.complete && texture.element.naturalWidth > 0)
                ? texture.element
                : undefined);
        if (!source || texture.width === 0 || texture.height === 0) return undefined;

        const handle = gl.createTexture();
        this.#ownedTextures.push(handle);
        this.#bindTexture(gl, 0, handle);
        // glTF UVs put the image origin at the top-left, which is how WebGL reads unflipped rows
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
        const { magLinear, minLinear, mipmaps, anisotropic, wrapU, wrapV } =
            textureSampling(texture);
        const levels = mipmaps
            ? Math.floor(Math.log2(Math.max(texture.width, texture.height))) + 1
            : 1;
        const format = linear ? gl.RGBA8 : gl.SRGB8_ALPHA8;
        gl.texStorage2D(gl.TEXTURE_2D, levels, format, texture.width, texture.height);
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, gl.RGBA, gl.UNSIGNED_BYTE, source);
        if (mipmaps) gl.generateMipmap(gl.TEXTURE_2D);
        const smaller = minLinear ? gl.LINEAR : gl.NEAREST;
        const levelled = minLinear ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST_MIPMAP_LINEAR;
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mipmaps ? levelled : smaller);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, magLinear ? gl.LINEAR : gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl[GL_WRAPS[wrapU]]);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl[GL_WRAPS[wrapV]]);
        if (this.#anisotropy && anisotropic) {
            gl.texParameterf(
                gl.TEXTURE_2D,
                this.#anisotropy.ext.TEXTURE_MAX_ANISOTROPY_EXT,
                this.#anisotropy.max,
            );
        }
        copies.set(texture, handle);
        this.#memory.set("textures", handle, textureBytes(texture.width, texture.height, mipmaps));
        return handle;
    }

    #programFor(
        gl: WebGL2RenderingContext,
        features: number,
        shader?: BrioShader,
    ): ProgramInfo | undefined {
        if (shader) {
            // A new source (hot reload) drops the programs built from the previous one
            if (this.#shaderVersions.get(shader.id) !== shader.version) {
                this.#retireShaderPrograms(gl, shader);
                this.#shaderVersions.set(shader.id, shader.version);
            }
        }
        const key = shader ? features + FEATURE_KEY_SPAN * shader.id : features;
        const cached = this.#programs.get(key);
        if (cached) return cached;
        if (this.#failedPrograms.has(key)) {
            return this.#collecting ? undefined : this.#substituteFor(gl, key, features, shader);
        }

        // A shader error must never throw from a draw (D-07): log it once with the driver's message and draw that
        // variant with what replaces it, so the rest of the frame renders
        let program: WebGLProgram | undefined;
        try {
            let pending = this.#pendingPrograms.get(key);
            if (this.#collecting) {
                if (!pending) {
                    pending = this.#startProgram(gl, features, shader);
                    this.#pendingPrograms.set(key, pending);
                }
                return undefined;
            }
            if (pending) this.#pendingPrograms.delete(key);
            program = this.#finishProgram(gl, pending ?? this.#startProgram(gl, features, shader));
        } catch (err) {
            this.#failedPrograms.add(key);
            // The program of its shadow fails with that of its surface: one report is enough
            if (shader && this.#reportedFailures.get(shader.id) === shader.version)
                return this.#substituteFor(gl, key, features, shader);
            if (shader) this.#reportedFailures.set(shader.id, shader.version);
            BrioConsole.report(
                "error",
                shader
                    ? `BrioJS WebGL2Backend: BrioShader '${shader.name}' failed to compile; its materials keep the last source that compiled, or the built-in shader. In the driver message, line numbers of source 1 are lines of the hook.`
                    : `BrioJS WebGL2Backend: shader program (features ${features}) failed; its meshes are drawn with the magenta error material.`,
                err,
            );
            shader?.reportCompile({
                backend: "webgl2",
                version: shader.version,
                ok: false,
                errors: err instanceof GlslCompileError ? err.errors : [{ message: String(err) }],
            });
            return this.#substituteFor(gl, key, features, shader);
        }
        // A shadow alone does not say that the surface compiles
        if (shader && (features & FEATURE_CAST) === 0) {
            this.#dropLastPrograms(gl, shader);
            shader.reportCompile({
                backend: "webgl2",
                version: shader.version,
                ok: true,
                errors: [],
            });
        }

        const info = this.#programInfo(gl, program, shader);
        this.#programs.set(key, info);
        return info;
    }

    /** The error material's program, linked once; `undefined` when even it fails (logged once). */
    #errorProgramFor(gl: WebGL2RenderingContext): ProgramInfo | undefined {
        if (this.#errorProgram === false) return undefined;
        if (this.#errorProgram) return this.#errorProgram;
        let vs: WebGLShader | undefined;
        let fs: WebGLShader | undefined;
        try {
            vs = this.#compile(gl, gl.VERTEX_SHADER, ERROR_MATERIAL_SHADERS.vertex);
            fs = this.#compile(gl, gl.FRAGMENT_SHADER, ERROR_MATERIAL_SHADERS.fragment);
            const program = gl.createProgram();
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            if (!linked(gl, program)) {
                const log = gl.getProgramInfoLog(program);
                gl.deleteProgram(program);
                throw new Error(log ?? "link failed");
            }
            this.#errorProgram = this.#programInfo(gl, program, undefined);
            return this.#errorProgram;
        } catch (err) {
            this.#errorProgram = false;
            BrioConsole.report(
                "error",
                "BrioJS WebGL2Backend: the error material failed too; meshes of failed programs are not drawn.",
                err,
            );
            return undefined;
        } finally {
            if (vs) gl.deleteShader(vs);
            if (fs) gl.deleteShader(fs);
        }
    }

    /** Uniform locations and uniform block bindings of a linked program. */
    #programInfo(
        gl: WebGL2RenderingContext,
        program: WebGLProgram,
        shader: BrioShader | undefined,
    ): ProgramInfo {
        const info: ProgramInfo = {
            program,
            uWorld: gl.getUniformLocation(program, "uWorld"),
            uNormalMatrix: gl.getUniformLocation(program, "uNormalMatrix"),
            uColor: gl.getUniformLocation(program, "uColor"),
            uMap: gl.getUniformLocation(program, "uMap"),
            uAlphaCutoff: gl.getUniformLocation(program, "uAlphaCutoff"),
            uEmissive: gl.getUniformLocation(program, "uEmissive"),
            uRoughnessMetalness: gl.getUniformLocation(program, "uRoughnessMetalness"),
            uDetail: gl.getUniformLocation(program, "uDetail"),
            uFlags: gl.getUniformLocation(program, "uFlags"),
            uLightSet: gl.getUniformLocation(program, "uLightSet"),
            uShadowMap: gl.getUniformLocation(program, "uShadowMap"),
            uLightViewProj: gl.getUniformLocation(program, "uLightViewProj"),
            uShadowMatrix: gl.getUniformLocation(program, "uShadowMatrix"),
            uShadowParams: gl.getUniformLocation(program, "uShadowParams"),
            uShadowStrength: gl.getUniformLocation(program, "uShadowStrength"),
            custom: shader !== undefined,
            parameters: new Map(),
            textures: textureParameters(shader, "glsl"),
            color: new Float32Array(4).fill(Number.NaN),
            colorSource: "",
            materialOpacity: Number.NaN,
            drawOpacity: Number.NaN,
            emissive: new Float32Array(3).fill(Number.NaN),
            emissiveSource: "",
            emissiveIntensity: Number.NaN,
            alphaCutoff: Number.NaN,
            lightsLow: -2,
            lightsHigh: 0,
            roughness: Number.NaN,
            metalness: Number.NaN,
            flags: 0,
            normalScale: Number.NaN,
            occlusionStrength: Number.NaN,
            shadowVersion: -1,
        };
        // Programs read the shared BrioLights (lit variants) and BrioPass uniform buffers
        const lightsIndex = gl.getUniformBlockIndex(program, "BrioLights");
        if (typeof lightsIndex === "number" && lightsIndex !== INVALID_INDEX) {
            gl.uniformBlockBinding(program, lightsIndex, LIGHTS_BINDING);
        }
        bindInfluences(gl, program);
        const passIndex = gl.getUniformBlockIndex(program, "BrioPass");
        if (typeof passIndex === "number" && passIndex !== INVALID_INDEX) {
            gl.uniformBlockBinding(program, passIndex, PASS_BINDING);
        }
        if (info.uShadowMap && !info.uShadowMatrix) {
            const shadowsIndex = gl.getUniformBlockIndex(program, "BrioShadows");
            if (typeof shadowsIndex === "number" && shadowsIndex !== INVALID_INDEX) {
                gl.uniformBlockBinding(program, shadowsIndex, SHADOWS_BINDING);
            }
        }
        // Sampler units never change, so they are set once per program instead of once per draw
        gl.useProgram(program);
        this.#currentProgram = program;
        gl.uniform1i(info.uMap, 0);
        gl.uniform1i(info.uShadowMap, 1);
        gl.uniform1i(gl.getUniformLocation(program, "uEnvironmentMap"), ENVIRONMENT_UNIT);
        for (let i = 0; i < info.textures.length; i++) {
            const location = gl.getUniformLocation(program, info.textures[i].name);
            gl.uniform1i(location, PARAMETER_UNIT + i);
        }
        const bones = gl.getUniformLocation(program, "uBones");
        if (bones) gl.uniform1i(bones, 2);
        if (info.uDetail) {
            for (let i = 0; i < DETAIL_SAMPLERS.length; i++) {
                gl.uniform1i(gl.getUniformLocation(program, DETAIL_SAMPLERS[i]), DETAIL_UNIT + i);
            }
        }
        return info;
    }

    /**
     * What draws in place of a failed program: the last good source of a custom shader or else the built-in program of the
     * same features, and the error material for a built-in program.
     */
    #substituteFor(
        gl: WebGL2RenderingContext,
        key: number,
        features: number,
        shader: BrioShader | undefined,
    ): ProgramInfo | undefined {
        // In a shadow map the error material would only hide light: the mesh casts as it is
        if (!shader && (features & FEATURE_CAST) !== 0) return undefined;
        if (!shader) return this.#errorProgramFor(gl);
        return this.#lastPrograms.get(key) ?? this.#programFor(gl, features);
    }

    #deleteProgram(gl: WebGL2RenderingContext, info: ProgramInfo): void {
        if (!this.#contextLost) gl.deleteProgram(info.program);
        if (this.#currentProgram === info.program) this.#currentProgram = null;
    }

    /** Deletes the programs kept from an earlier source of `shader`. */
    #dropLastPrograms(gl: WebGL2RenderingContext, shader: BrioShader): void {
        for (const [key, info] of this.#lastPrograms) {
            if (Math.floor(key / FEATURE_KEY_SPAN) !== shader.id) continue;
            this.#deleteProgram(gl, info);
            this.#lastPrograms.delete(key);
        }
    }

    /**
     * Sets the programs of `shader` (every feature combination) aside, for the case that its new source fails, and forgets
     * its failures.
     */
    #retireShaderPrograms(gl: WebGL2RenderingContext, shader: BrioShader): void {
        for (const [key, info] of this.#programs) {
            if (Math.floor(key / FEATURE_KEY_SPAN) !== shader.id) continue;
            const older = this.#lastPrograms.get(key);
            if (older) this.#deleteProgram(gl, older);
            this.#lastPrograms.set(key, info);
            this.#programs.delete(key);
        }
        for (const key of this.#failedPrograms) {
            if (Math.floor(key / FEATURE_KEY_SPAN) === shader.id) this.#failedPrograms.delete(key);
        }
        for (const [key, { program, vertex, fragment }] of this.#pendingPrograms) {
            if (Math.floor(key / FEATURE_KEY_SPAN) !== shader.id) continue;
            gl.deleteProgram(program);
            gl.deleteShader(vertex);
            gl.deleteShader(fragment);
            this.#pendingPrograms.delete(key);
        }
    }

    /**
     * Brings the shadow maps of the pass up to date: each tile of the atlas whose casters or light changed since it was
     * drawn gets the depth of the casters that reach it, seen from its light.
     */
    #renderShadowMaps(gl: WebGL2RenderingContext): void {
        this.#shadowMapValid = false;
        const shadow = this.#shadow;
        if (!shadow.collect(this.#queue) || !this.#ensureShadowResources(gl)) return;
        shadow.fit(this.#passData, PASS_VIEW_PROJ, false);
        shadow.plan();
        if (shadow.multiple) this.#uploadShadowBlock(gl);
        let drawing = false;
        for (let v = 0; v < shadow.viewCount; v++) {
            if (!shadow.stale[v]) continue;
            if (!drawing) {
                drawing = true;
                gl.bindFramebuffer(gl.FRAMEBUFFER, this.#shadowFramebuffer);
                this.#setDepthMask(true);
                this.#setBlend(false);
                // Slope-scaled depth offset against shadow acne
                gl.enable(gl.POLYGON_OFFSET_FILL);
                gl.polygonOffset(1.5, 2);
            }
            this.#renderShadowView(gl, v);
        }
        if (drawing) {
            gl.disable(gl.POLYGON_OFFSET_FILL);
            gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
            gl.viewport(this.#px, this.#glY, this.#pw, this.#ph);
            gl.scissor(this.#px, this.#glY, this.#pw, this.#ph);
        }
        this.#shadowReady = true;
        this.#shadowMapValid = true;
    }

    /** Uploads the `BrioShadows` block when its values changed. */
    #uploadShadowBlock(gl: WebGL2RenderingContext): void {
        const { block } = this.#shadow;
        const uploaded = this.#shadowUploaded;
        let i = 0;
        if (!this.#shadowUbo) {
            this.#shadowUbo = gl.createBuffer();
            gl.bindBuffer(gl.UNIFORM_BUFFER, this.#shadowUbo);
            gl.bufferData(gl.UNIFORM_BUFFER, block, gl.DYNAMIC_DRAW);
            gl.bindBufferBase(gl.UNIFORM_BUFFER, SHADOWS_BINDING, this.#shadowUbo);
        } else {
            while (i < SHADOW_BLOCK_FLOATS && block[i] === uploaded[i]) i++;
            if (i === SHADOW_BLOCK_FLOATS) return;
            gl.bindBuffer(gl.UNIFORM_BUFFER, this.#shadowUbo);
            gl.bufferSubData(gl.UNIFORM_BUFFER, 0, block);
        }
        uploaded.set(block);
    }

    /** Draws the casters of tile `v` into the bound shadow framebuffer. */
    #renderShadowView(gl: WebGL2RenderingContext, v: number): void {
        const depth = this.#depthProgram;
        if (!depth) return;
        const shadow = this.#shadow;
        const { tiles } = shadow;
        const size = tiles[v * 3 + 2];
        gl.viewport(tiles[v * 3], tiles[v * 3 + 1], size, size);
        gl.scissor(tiles[v * 3], tiles[v * 3 + 1], size, size);
        gl.clear(gl.DEPTH_BUFFER_BIT);
        gl.useProgram(depth.program);
        this.#currentProgram = depth.program;
        gl.uniformMatrix4fv(depth.uLightViewProj, false, shadow.matrices[v]);
        this.#shadowVersion++;
        this.#shadowView = v;
        const casters = shadow.selected;
        const count = shadow.select(v);
        for (let i = 0; i < count; ) {
            const item = casters[i];
            const doubleSided = item.material.doubleSided;
            const end = this.#queue.casterRunEnd(casters, i, count);
            if (item.castFeatures !== 0 && this.#castShape(gl, casters, i, end)) {
                i = end;
                continue;
            }
            if (item.instances) {
                this.#setCull(!doubleSided);
                this.#castInstanceSet(gl, item, item.instances, depth);
                i = end;
                continue;
            }
            const geometry = this.#geometryFor(gl, item.mesh);
            this.#setCull(!doubleSided);
            const skinned = item.skinBase >= 0 ? DEPTH_SKINNED : 0;
            if (
                end - i >= MIN_AUTO_INSTANCES &&
                this.#bindDepthVariant(gl, DEPTH_INSTANCED | skinned)
            ) {
                this.#bindVao(gl, this.#instanceVaoFor(gl, geometry));
                this.#drawInstances(gl, casters, i, end, geometry);
            } else {
                // A skinned caster without its program throws the shadow of its modeled pose
                const single = (skinned && this.#bindDepthVariant(gl, DEPTH_SKINNED)) || depth;
                if (this.#currentProgram !== single.program) {
                    gl.useProgram(single.program);
                    this.#currentProgram = single.program;
                }
                this.#bindVao(gl, geometry.vao);
                for (let k = i; k < end; k++) {
                    const world = casters[k].world;
                    this.#setFrontFaceCW(computeNormalMatrix(this.#normalMatrix, world));
                    gl.uniformMatrix4fv(single.uWorld, false, world);
                    if (skinned) this.#setSkinBase(gl, casters[k].skinBase);
                    gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
                    this.#drawCalls++;
                    this.#trianglesRendered += item.mesh.triangleCount;
                }
            }
            i = end;
        }
    }

    /**
     * Casts `casters[start..end)`, which share mesh and material, with the program of their shape: bent by a custom shader,
     * cut out by their texture, or both.
     *
     * @returns Whether there is such a program; without it they cast as their mesh is
     */
    #castShape(
        gl: WebGL2RenderingContext,
        casters: readonly DrawItem[],
        start: number,
        end: number,
    ): boolean {
        const item = casters[start];
        const geometry = this.#geometryFor(gl, item.mesh);
        const { instances } = item;
        if (instances) {
            if (!this.#prepareCast(gl, item, FEATURE_INSTANCED)) return false;
            this.#drawSetRanges(gl, item, instances);
            return true;
        }
        if (end - start >= MIN_AUTO_INSTANCES && this.#prepareCast(gl, item, FEATURE_INSTANCED)) {
            this.#bindVao(gl, this.#instanceVaoFor(gl, geometry));
            this.#drawInstances(gl, casters, start, end, geometry);
            return true;
        }
        const info = this.#prepareCast(gl, item, 0);
        if (!info) return false;
        this.#bindVao(gl, geometry.vao);
        for (let i = start; i < end; i++) {
            const { world, skinBase } = casters[i];
            this.#setFrontFaceCW(computeNormalMatrix(this.#normalMatrix, world));
            gl.uniformMatrix4fv(info.uWorld, false, world);
            if (info.uNormalMatrix)
                gl.uniformMatrix3fv(info.uNormalMatrix, false, this.#normalMatrix);
            if (skinBase >= 0) this.#setSkinBase(gl, skinBase);
            gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
            this.#drawCalls++;
            this.#trianglesRendered += item.mesh.triangleCount;
        }
        return true;
    }

    /**
     * Binds the program of a caster with a shape of its own, with the matrix of the shadow map and what bends and cuts it.
     *
     * @returns The bound program, `undefined` when it failed
     */
    #prepareCast(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        extraFeatures: number,
    ): ProgramInfo | undefined {
        const { material, castFeatures } = item;
        const info = this.#programFor(gl, castFeatures | extraFeatures, item.castShader);
        if (!info) return undefined;
        if (this.#currentProgram !== info.program) {
            gl.useProgram(info.program);
            this.#currentProgram = info.program;
        }
        if (info.shadowVersion !== this.#shadowVersion) {
            const matrix = this.#shadow.matrices[this.#shadowView];
            gl.uniformMatrix4fv(info.uLightViewProj, false, matrix);
            info.shadowVersion = this.#shadowVersion;
        }
        // Before the color map, like in the color pass
        this.#useTextureParameters(gl, info, material);
        if ((castFeatures & FEATURE_ALPHA_TEST) !== 0) {
            if (info.colorSource !== material.color || info.materialOpacity !== material.opacity)
                this.#uploadColor(gl, info, material, 1);
            if (info.alphaCutoff !== material.alphaCutoff) {
                gl.uniform1f(info.uAlphaCutoff, material.alphaCutoff);
                info.alphaCutoff = material.alphaCutoff;
            }
            const flags = surfaceFlags(material, false);
            if (info.flags !== flags) {
                info.flags = flags;
                gl.uniform1i(info.uFlags, flags);
            }
            const map = (castFeatures & FEATURE_MAP) !== 0 && material.texture;
            const handle = map ? this.#textureFor(map) : undefined;
            if (handle) this.#bindTexture(gl, 0, handle);
        }
        if (info.custom) {
            uploadShaderParameters(
                gl,
                info.program,
                info.parameters,
                material.parameters,
                this.#globals.values,
                this.#linearColor,
            );
        }
        this.#setCull(!material.doubleSided);
        return info;
    }

    /**
     * Casts the instances of a `BrioInstancedMesh` item into the shadow map: instanced from their GPU copy, or one
     * by one with the depth program when the instanced one failed to link.
     */
    #castInstanceSet(
        gl: WebGL2RenderingContext,
        item: DrawItem,
        instances: SubmittedInstances,
        depth: DepthProgramInfo,
    ): void {
        const geometry = this.#geometryFor(gl, item.mesh);
        if (this.#bindDepthVariant(gl, DEPTH_INSTANCED)) {
            this.#drawSetRanges(gl, item, instances);
            return;
        }
        if (this.#currentProgram !== depth.program) {
            gl.useProgram(depth.program);
            this.#currentProgram = depth.program;
        }
        this.#bindVao(gl, geometry.vao);
        const data = instances.data;
        for (let k = 0; k < instances.count; k++) {
            this.#setFrontFaceCW(k >= instances.mirroredStart);
            gl.uniformMatrix4fv(depth.uWorld, false, data, k * INSTANCE_FLOATS, 16);
            gl.drawElements(gl.TRIANGLES, geometry.indexCount, geometry.indexType, 0);
            this.#drawCalls++;
            this.#trianglesRendered += item.mesh.triangleCount;
        }
    }

    /**
     * Binds the depth program `variant` (`DEPTH_*` bits), linking it on first use and giving it the light matrix of
     * this shadow map once; `undefined` when it failed to link.
     */
    #bindDepthVariant(gl: WebGL2RenderingContext, variant: number): DepthProgramInfo | undefined {
        const info = this.#depthVariantFor(gl, variant);
        if (!info) return undefined;
        if (this.#currentProgram !== info.program) {
            gl.useProgram(info.program);
            this.#currentProgram = info.program;
        }
        if (info.version !== this.#shadowVersion) {
            gl.uniformMatrix4fv(
                info.uLightViewProj,
                false,
                this.#shadow.matrices[this.#shadowView],
            );
            info.version = this.#shadowVersion;
        }
        return info;
    }

    /** A depth program variant, linked on first use; `undefined` when it failed (casters then use a simpler one). */
    #depthVariantFor(gl: WebGL2RenderingContext, variant: number): DepthProgramInfo | undefined {
        const cached = this.#depthVariants[variant];
        if (cached === false) return undefined;
        if (cached) return cached;
        const sources =
            variant === DEPTH_INSTANCED
                ? SHADOW_DEPTH_INSTANCED_SHADERS
                : buildSkinnedDepthShaders((variant & DEPTH_INSTANCED) !== 0);
        let vs: WebGLShader | undefined;
        let fs: WebGLShader | undefined;
        try {
            vs = this.#compile(gl, gl.VERTEX_SHADER, sources.vertex);
            fs = this.#compile(gl, gl.FRAGMENT_SHADER, sources.fragment);
            const program = gl.createProgram();
            gl.attachShader(program, vs);
            gl.attachShader(program, fs);
            gl.linkProgram(program);
            if (!linked(gl, program)) {
                const log = gl.getProgramInfoLog(program);
                gl.deleteProgram(program);
                throw new Error(log ?? "link failed");
            }
            const info: DepthProgramInfo = {
                program,
                uLightViewProj: gl.getUniformLocation(program, "uLightViewProj"),
                uWorld: gl.getUniformLocation(program, "uWorld"),
                version: -1,
            };
            if ((variant & DEPTH_SKINNED) !== 0) {
                gl.useProgram(program);
                this.#currentProgram = program;
                gl.uniform1i(gl.getUniformLocation(program, "uBones"), 2);
            }
            this.#depthVariants[variant] = info;
            return info;
        } catch (err) {
            this.#depthVariants[variant] = false;
            BrioConsole.report(
                "error",
                `BrioJS WebGL2Backend: ${DEPTH_VARIANT_NAMES[variant]} shadow depth program failed; casters use a simpler one.`,
                err,
            );
            return undefined;
        } finally {
            if (vs) gl.deleteShader(vs);
            if (fs) gl.deleteShader(fs);
        }
    }

    /** Creates (or resizes) the depth texture, framebuffer and depth program; `false` when unsupported. */
    #ensureShadowResources(gl: WebGL2RenderingContext): boolean {
        const resolution = this.#shadow.size;
        if (!this.#depthProgram) {
            try {
                const vs = this.#compile(gl, gl.VERTEX_SHADER, SHADOW_DEPTH_SHADERS.vertex);
                const fs = this.#compile(gl, gl.FRAGMENT_SHADER, SHADOW_DEPTH_SHADERS.fragment);
                const program = gl.createProgram();
                gl.attachShader(program, vs);
                gl.attachShader(program, fs);
                gl.linkProgram(program);
                gl.deleteShader(vs);
                gl.deleteShader(fs);
                if (!linked(gl, program)) {
                    throw new Error(gl.getProgramInfoLog(program) ?? "link failed");
                }
                this.#depthProgram = {
                    program,
                    uLightViewProj: gl.getUniformLocation(program, "uLightViewProj"),
                    uWorld: gl.getUniformLocation(program, "uWorld"),
                    version: -1,
                };
            } catch (err) {
                BrioConsole.report(
                    "error",
                    "BrioJS WebGL2Backend: shadow depth program failed; shadows are off.",
                    err,
                );
                this.#shadowsUnsupported = true;
                return false;
            }
        }
        if (this.#shadowTexture && this.#shadowResolution === resolution) return true;

        this.#shadow.invalidate();
        if (this.#shadowTexture) gl.deleteTexture(this.#shadowTexture);
        if (this.#shadowFramebuffer) gl.deleteFramebuffer(this.#shadowFramebuffer);
        const texture = gl.createTexture();
        this.#bindTexture(gl, 1, texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.DEPTH_COMPONENT24, resolution, resolution);
        // LINEAR + comparison mode: the hardware returns a 2x2 filtered visibility (percentage-closer filtering)
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL);
        const framebuffer = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, framebuffer);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, texture, 0);
        gl.drawBuffers([gl.NONE]);
        gl.readBuffer(gl.NONE);
        const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, this.#passFramebuffer);
        this.#shadowTexture = texture;
        this.#shadowFramebuffer = framebuffer;
        this.#shadowResolution = resolution;
        if (!complete) {
            BrioConsole.report(
                "error",
                "BrioJS WebGL2Backend: the shadow framebuffer is incomplete; shadows are off.",
            );
            this.#shadowsUnsupported = true;
            return false;
        }
        return true;
    }

    /**
     * Hands a program to the driver, without asking how it went: the answer would wait for the compiler, which may work
     * on other programs meanwhile.
     */
    #startProgram(
        gl: WebGL2RenderingContext,
        features: number,
        shader: BrioShader | undefined,
    ): PendingProgram {
        const sources = buildShaderSources(features, shader);
        const vertex = this.#startShader(gl, gl.VERTEX_SHADER, sources.vertex);
        const fragment = this.#startShader(gl, gl.FRAGMENT_SHADER, sources.fragment);
        const program = gl.createProgram();
        gl.attachShader(program, vertex);
        gl.attachShader(program, fragment);
        gl.linkProgram(program);
        return { features, shader, program, vertex, fragment };
    }

    #startShader(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
        const shader = gl.createShader(type);
        if (!shader)
            throw new Error("WebGL2Backend: the context could not create a shader (was it lost?).");
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        return shader;
    }

    /** The program of `#startProgram()`, once the driver is done with it. Throws when it was refused. */
    #finishProgram(gl: WebGL2RenderingContext, pending: PendingProgram): WebGLProgram {
        const { program, vertex, fragment } = pending;
        try {
            if (linked(gl, program)) return program;
            // A program does not link with a shader that did not compile, and only the shader says why
            for (const shader of [vertex, fragment]) {
                if (compiled(gl, shader)) continue;
                const log = gl.getShaderInfoLog(shader);
                throw new GlslCompileError(
                    `WebGL2Backend: shader compilation failed: ${log}`,
                    log,
                    shader === vertex ? "vertex" : "fragment",
                );
            }
            const log = gl.getProgramInfoLog(program);
            throw new GlslCompileError(
                `WebGL2Backend: program link failed (features ${pending.features}): ${log}`,
                log,
            );
        } catch (err) {
            gl.deleteProgram(program);
            throw err;
        } finally {
            gl.deleteShader(vertex);
            gl.deleteShader(fragment);
        }
    }

    #compile(gl: WebGL2RenderingContext, type: number, source: string): WebGLShader {
        const shader = this.#startShader(gl, type, source);
        if (!compiled(gl, shader)) {
            const log = gl.getShaderInfoLog(shader);
            gl.deleteShader(shader);
            throw new Error(`WebGL2Backend: shader compilation failed: ${log}`);
        }
        return shader;
    }

    /** Binds `texture` to texture unit `unit`, skipping the unit switch and the bind when already set. */
    #bindTexture(gl: WebGL2RenderingContext, unit: number, texture: WebGLTexture | null): void {
        if (this.#boundTextures[unit] === texture) return;
        if (this.#activeUnit !== unit) {
            gl.activeTexture(gl.TEXTURE0 + unit);
            this.#activeUnit = unit;
        }
        gl.bindTexture(gl.TEXTURE_2D, texture);
        this.#boundTextures[unit] = texture;
    }

    /** A deleted texture no longer counts as bound: the next draw binds again. */
    #forgetBinding(texture: WebGLTexture): void {
        const bound = this.#boundTextures;
        for (let i = 0; i < bound.length; i++) if (bound[i] === texture) bound[i] = undefined;
    }

    #bindVao(gl: WebGL2RenderingContext, vao: WebGLVertexArrayObject): void {
        if (this.#currentVao !== vao) {
            gl.bindVertexArray(vao);
            this.#currentVao = vao;
        }
    }

    #setCull(enabled: boolean): void {
        if (this.#cullEnabled === enabled) return;
        const gl = this.#gl;
        if (!gl) return;
        if (enabled) gl.enable(gl.CULL_FACE);
        else gl.disable(gl.CULL_FACE);
        this.#cullEnabled = enabled;
    }

    #setBlend(enabled: boolean): void {
        if (this.#blendEnabled === enabled) return;
        const gl = this.#gl;
        if (!gl) return;
        if (enabled) gl.enable(gl.BLEND);
        else gl.disable(gl.BLEND);
        this.#blendEnabled = enabled;
    }

    #setDepthMask(enabled: boolean): void {
        if (this.#depthMask === enabled) return;
        this.#gl?.depthMask(enabled);
        this.#depthMask = enabled;
    }

    #setFrontFaceCW(cw: boolean): void {
        if (this.#frontFaceCW === cw) return;
        const gl = this.#gl;
        if (!gl) return;
        gl.frontFace(cw ? gl.CW : gl.CCW);
        this.#frontFaceCW = cw;
    }
}
