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

const includes = new Map<string, BrioShaderInclude>([["brio/retro", RETRO]]);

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
 */
export function glslHook(source: string | undefined): string {
    if (!source) return "";
    const library = includedCode(source, "glsl");
    const before = library ? `#line 1 2\n${library}\n` : "";
    return `${before}#line 1 1\n${withoutIncludes(source)}\n#line 0 0`;
}

/** The function `name` is defined in `source`, a hook in either language. @internal */
export function definesFunction(source: string | undefined, name: string): boolean {
    if (!source) return false;
    const code = source.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "");
    return new RegExp(`\\b(?:void|fn)\\s+${name}\\s*\\(`).test(code);
}
