import { influencesGlsl, type InfluenceSource } from "../rendering/gpu/Influences";

/** Code that shaders share, in both languages (see `BrioShader.registerInclude()`). */
export interface BrioShaderInclude {
    /** GLSL, for the WebGL2 backend. */
    readonly glsl?: string;
    /** WGSL, for the WebGPU backend. */
    readonly wgsl?: string;
}

/** A shading language with its own variant of each shader. @internal */
export type ShaderLanguage = "glsl" | "wgsl";

/** A line `#include <name>`. */
const INCLUDE = /^[ \t]*#include[ \t]*<([^<>\n]*)>[ \t]*$/gm;
/** An include made by the engine, and a name that belongs to it. */
const ENGINE_PREFIX = "brio/";
const ENGINE_NAME = /\bbrio_\w*/g;

const RETRO: Required<BrioShaderInclude> = {
    glsl: `// Moves a vertex to the nearest line of a grid of gridSize cells over the picture. For clip()
vec4 brio_snap(vec4 position, vec2 gridSize) {
    // At the camera and behind it there is no place on the screen to round
    if (position.w <= 0.0) return position;
    vec2 cells = gridSize * 0.5;
    vec2 at = floor(position.xy / position.w * cells + 0.5) / cells;
    return vec4(at * position.w, position.zw);
}
// Texture coordinates without perspective: a varying takes brio_affine() in clip(), and brio_affineUv() reads it
vec3 brio_affine(vec2 uv, float w) { return vec3(uv * w, w); }
vec2 brio_affineUv(vec3 affine) { return affine.xy / affine.z; }
#ifdef USE_SURFACE_HOOK
// The texture of the material blended from the three nearest texels, and not from four. For surface()
vec4 brio_threePoint(vec2 uv) {
    vec2 at = uv * MAP_SIZE - 0.5;
    vec2 part = fract(at);
    vec2 texel = 1.0 / MAP_SIZE;
    vec2 near = (floor(at) + 0.5) * texel;
    vec4 right = sampleMapLevel(near + vec2(texel.x, 0.0), 0.0);
    vec4 up = sampleMapLevel(near + vec2(0.0, texel.y), 0.0);
    if (part.x + part.y < 1.0) {
        vec4 corner = sampleMapLevel(near, 0.0);
        return corner + (right - corner) * part.x + (up - corner) * part.y;
    }
    vec4 corner = sampleMapLevel(near + texel, 0.0);
    return corner + (up - corner) * (1.0 - part.x) + (right - corner) * (1.0 - part.y);
}
#endif`,
    wgsl: `// Moves a vertex to the nearest line of a grid of gridSize cells over the picture. For clip()
fn brio_snap(position: vec4f, gridSize: vec2f) -> vec4f {
    // At the camera and behind it there is no place on the screen to round
    if (position.w <= 0.0) { return position; }
    let cells = gridSize * 0.5;
    let at = floor(position.xy / position.w * cells + 0.5) / cells;
    return vec4f(at * position.w, position.zw);
}
// Texture coordinates without perspective: a varying takes brio_affine() in clip(), and brio_affineUv() reads it
fn brio_affine(uv: vec2f, w: f32) -> vec3f { return vec3f(uv * w, w); }
fn brio_affineUv(affine: vec3f) -> vec2f { return affine.xy / affine.z; }
#ifdef USE_SURFACE_HOOK
// The texture of the material blended from the three nearest texels, and not from four. For surface()
fn brio_threePoint(uv: vec2f) -> vec4f {
    let at = uv * MAP_SIZE - 0.5;
    let part = fract(at);
    let texel = 1.0 / MAP_SIZE;
    let near = (floor(at) + 0.5) * texel;
    let right = sampleMapLevel(near + vec2f(texel.x, 0.0), 0.0);
    let up = sampleMapLevel(near + vec2f(0.0, texel.y), 0.0);
    if (part.x + part.y < 1.0) {
        let corner = sampleMapLevel(near, 0.0);
        return corner + (right - corner) * part.x + (up - corner) * part.y;
    }
    let corner = sampleMapLevel(near + texel, 0.0);
    return corner + (up - corner) * (1.0 - part.x) + (right - corner) * (1.0 - part.y);
}
#endif`,
};

const SWAY: Required<BrioShaderInclude> = {
    glsl: `// How far the influences of game.interaction push what is at a place in the world: with a strength of 1, to their rim
vec3 brio_push(vec3 place) {
    vec3 offset = vec3(0.0);
    for (int i = 0; i < BRIO_INFLUENCE_COUNT; i++) {
        vec3 away = place - BRIO_INFLUENCES[i].position;
        float radius = BRIO_INFLUENCES[i].radius;
        float distance = length(away);
        if (distance >= radius) continue;
        // Next to the middle there is no direction to push to: the push fades in, and does not jump to the other side
        float push = (radius - distance) * smoothstep(0.0, radius * 0.25, distance);
        offset += away / max(distance, 1e-4) * (push * BRIO_INFLUENCES[i].strength);
    }
    return offset;
}
// Gusts between -0.4 and 1: the wind leans things to one side. Places with other phases do not move together
float brio_wind(float phase) {
    return 0.3 + 0.5 * sin(TIME * 1.6 - phase) + 0.2 * sin(TIME * 3.7 - phase * 2.3);
}
#ifdef CANVAS_SHADER
// The corner of a sprite that grows from the ground, moved by the influences and by a wind of some pixels. For vertex()
vec2 brio_sway(vec2 corner, float wind) {
    vec2 middle = spriteToWorld(vec2(0.5));
    float bend = clamp(1.0 - corner.y, 0.0, 1.0);
    vec2 offset = brio_push(vec3(middle, 0.0)).xy + vec2(brio_wind(middle.x * 0.02) * wind, 0.0);
    return worldToSprite(spriteToWorld(corner) + offset * (bend * bend));
}
#elif defined(USE_VERTEX_HOOK)
// A point of a mesh that grows from its origin to a height, moved by the influences and by a wind. For vertex()
vec3 brio_sway(vec3 position, float height, float wind) {
    vec3 root = WORLD_MATRIX[3].xyz;
    float bend = clamp(position.y / height, 0.0, 1.0);
    vec2 push = brio_push(root).xz;
    vec3 offset = vec3(push.x + brio_wind(root.x + root.z * 0.6) * wind, 0.0, push.y);
    return position + inverse(mat3(WORLD_MATRIX)) * (offset * (bend * bend));
}
#endif`,
    wgsl: `// How far the influences of game.interaction push what is at a place in the world: with a strength of 1, to their rim
fn brio_push(place: vec3f) -> vec3f {
    var offset = vec3f(0.0);
    for (var i = 0; i < BRIO_INFLUENCE_COUNT; i++) {
        let away = place - BRIO_INFLUENCES[i].position;
        let radius = BRIO_INFLUENCES[i].radius;
        let far = length(away);
        if (far >= radius) { continue; }
        // Next to the middle there is no direction to push to: the push fades in, and does not jump to the other side
        let push = (radius - far) * smoothstep(0.0, radius * 0.25, far);
        offset += away / max(far, 1e-4) * (push * BRIO_INFLUENCES[i].strength);
    }
    return offset;
}
// Gusts between -0.4 and 1: the wind leans things to one side. Places with other phases do not move together
fn brio_wind(phase: f32) -> f32 {
    return 0.3 + 0.5 * sin(TIME * 1.6 - phase) + 0.2 * sin(TIME * 3.7 - phase * 2.3);
}
#ifdef CANVAS_SHADER
// The corner of a sprite that grows from the ground, moved by the influences and by a wind of some pixels. For vertex()
fn brio_sway(corner: vec2f, wind: f32) -> vec2f {
    let middle = spriteToWorld(vec2f(0.5));
    let bend = clamp(1.0 - corner.y, 0.0, 1.0);
    let offset = brio_push(vec3f(middle, 0.0)).xy + vec2f(brio_wind(middle.x * 0.02) * wind, 0.0);
    return worldToSprite(spriteToWorld(corner) + offset * (bend * bend));
}
#else
#ifdef USE_VERTEX_HOOK
// A point of a mesh that grows from its origin to a height, moved by the influences and by a wind. For vertex()
fn brio_sway(position: vec3f, height: f32, wind: f32) -> vec3f {
    let root = WORLD_MATRIX[3].xyz;
    let bend = clamp(position.y / height, 0.0, 1.0);
    let push = brio_push(root).xz;
    let offset = vec3f(push.x + brio_wind(root.x + root.z * 0.6) * wind, 0.0, push.y) * (bend * bend);
    // The offset in the axes of the mesh: the inverse of its matrix from cross products
    let x = WORLD_MATRIX[0].xyz;
    let y = WORLD_MATRIX[1].xyz;
    let z = WORLD_MATRIX[2].xyz;
    let volume = dot(x, cross(y, z));
    if (volume == 0.0) { return position; }
    return position + vec3f(dot(cross(y, z), offset), dot(cross(z, x), offset), dot(cross(x, y), offset)) / volume;
}
#endif
#endif`,
};

const includes = new Map<string, BrioShaderInclude>([
    ["brio/retro", RETRO],
    ["brio/sway", SWAY],
]);

/**
 * Makes code available to every shader as `#include <name>`.
 *
 * @internal Public as `BrioShader.registerInclude()`.
 * @throws {Error} When the name is empty, has a character that ends it, or belongs to the engine
 */
export function registerShaderInclude(name: string, include: BrioShaderInclude): void {
    if (!/^[^<>\n]+$/.test(name) || name !== name.trim()) {
        throw new Error(`'${name}' is not a name for a shader include.`);
    }
    if (name.startsWith(ENGINE_PREFIX)) {
        throw new Error(`Shader include '${name}' uses the reserved prefix '${ENGINE_PREFIX}'.`);
    }
    includes.set(name, { glsl: include.glsl, wgsl: include.wgsl });
}

/**
 * The code that `source` includes, directly or through other includes: each once, after what it includes itself.
 *
 * @internal
 * @returns Empty without includes
 * @throws {Error} When an include is unknown, has no code in the language, or includes itself
 */
export function includedCode(source: string, language: ShaderLanguage): string {
    const done = new Set<string>();
    const open: string[] = [];
    const parts: string[] = [];
    const visit = (code: string): void => {
        for (const match of code.matchAll(INCLUDE)) {
            const name = match[1].trim();
            if (done.has(name)) continue;
            if (open.includes(name)) {
                throw new Error(`Shader include '${[...open, name].join("' > '")}' is circular.`);
            }
            const include = includes.get(name);
            if (!include) throw new Error(`Shader include '${name}' is not registered.`);
            const text = include[language];
            if (text === undefined) {
                throw new Error(`Shader include '${name}' has no ${language.toUpperCase()} code.`);
            }
            open.push(name);
            visit(text);
            open.pop();
            done.add(name);
            parts.push(withoutIncludes(text));
        }
    };
    visit(source);
    return parts.join("\n");
}

/** `source` with its include lines left empty, so that the other lines keep their numbers. @internal */
export function withoutIncludes(source: string): string {
    return source.replace(INCLUDE, "");
}

/**
 * The first name in `source` that starts with `brio_` and that none of its includes brings.
 *
 * @internal
 */
export function reservedName(source: string, language: ShaderLanguage): string | undefined {
    const names = source.match(ENGINE_NAME);
    if (!names) return undefined;
    const known = new Set(includedCode(source, language).match(ENGINE_NAME));
    return names.find((name) => !known.has(name));
}

/**
 * A hook as it goes into a GLSL shader: the code it includes as source 2, and the hook as source 1, so that the lines in
 * the errors of a driver are its own.
 *
 * @internal
 * @param influences The influences of `game.interaction` that it can read, none when omitted
 */
export function glslHook(source: string | undefined, influences?: InfluenceSource): string {
    if (!source) return "";
    const library = includedCode(source, "glsl");
    const field = influences ? influencesGlsl(library + source, influences) : "";
    const before = field + (library ? `#line 1 2\n${library}\n` : "");
    return `${before}#line 1 1\n${withoutIncludes(source)}\n#line 0 0`;
}

/** The function `name` is defined in `source`, a hook in either language. @internal */
export function definesFunction(source: string | undefined, name: string): boolean {
    if (!source) return false;
    return new RegExp(`\\b(?:void|fn)\\s+${name}\\s*\\(`).test(withoutComments(source));
}

/**
 * `source`, a fragment hook in either language, lights the surface itself: it has a `light()` that takes a `BrioLight`, and
 * not a function of its own with that name.
 *
 * @internal
 */
export function definesLight(source: string | undefined): boolean {
    if (!source) return false;
    return /\b(?:vec3|fn)\s+light\s*\([^)]*\bBrioLight\b/.test(withoutComments(source));
}

/** `source` without its comments. @internal */
export function withoutComments(source: string): string {
    return source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
}
