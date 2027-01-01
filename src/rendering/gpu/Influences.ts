/**
 * Influences that the shaders of one frame can read, for each of the two worlds.
 *
 * @internal
 */
export const MAX_INFLUENCES = 16;
/** Floats per influence: position (3) and radius, velocity (3) and strength. @internal */
export const INFLUENCE_FLOATS = 8;
/** First float of the influences of 2D objects, after their two counts. @internal */
export const INFLUENCES_2D = 4;
/** First float of the influences of 3D objects. @internal */
export const INFLUENCES_3D = INFLUENCES_2D + MAX_INFLUENCES * INFLUENCE_FLOATS;
/** Floats of the whole block. @internal */
export const INFLUENCE_BLOCK_FLOATS = INFLUENCES_3D + MAX_INFLUENCES * INFLUENCE_FLOATS;

/** Which influences a shader reads, and where its module finds them. @internal */
export interface InfluenceSource {
    readonly world: "2D" | "3D";
    /** Binding of the block in group 0 (WGSL). */
    readonly binding: number;
}

/** For hooks of the `"canvas"` domain. @internal */
export const CANVAS_INFLUENCES: InfluenceSource = { world: "2D", binding: 1 };
/** For hooks of the `"surface"` domain. @internal */
export const SURFACE_INFLUENCES: InfluenceSource = { world: "3D", binding: 7 };

/** Uniform buffer binding of the block in WebGL2. @internal */
export const INFLUENCE_BINDING_GL = 3;
/** Name of the block in GLSL. @internal */
export const INFLUENCE_BLOCK_GL = "BrioField";

const NAMES = /\bBRIO_INFLUENCE(?:S|_COUNT)\b/;

/**
 * What a GLSL hook needs before it to read `BRIO_INFLUENCES` and `BRIO_INFLUENCE_COUNT`; empty when it does not.
 *
 * @internal
 * @param code The hook and the code it includes
 */
export function influencesGlsl(code: string, { world }: InfluenceSource): string {
    if (!NAMES.test(code)) return "";
    return `struct BrioInfluence { vec3 position; float radius; vec3 velocity; float strength; };
layout(std140) uniform ${INFLUENCE_BLOCK_GL} {
    vec4 brio_counts;
    BrioInfluence brio_influences2D[${MAX_INFLUENCES}];
    BrioInfluence brio_influences3D[${MAX_INFLUENCES}];
};
#define BRIO_INFLUENCES brio_influences${world}
#define BRIO_INFLUENCE_COUNT int(brio_counts.${world === "2D" ? "x" : "y"})
`;
}

/**
 * The same for WGSL, which has no macros: the names in `code` are replaced, and the declaration is for the lines before it.
 *
 * @internal
 */
export function influencesWgsl(
    code: string,
    { world, binding }: InfluenceSource,
): { declaration: string; code: string } {
    if (!NAMES.test(code)) return { declaration: "", code };
    return {
        declaration: `struct BrioInfluence { position: vec3f, radius: f32, velocity: vec3f, strength: f32 };
struct brio_Field { counts: vec4f, influences2D: array<BrioInfluence, ${MAX_INFLUENCES}>, influences3D: array<BrioInfluence, ${MAX_INFLUENCES}> };
@group(0) @binding(${binding}) var<uniform> brio_field: brio_Field;
`,
        code: code
            .replace(/\bBRIO_INFLUENCES\b/g, `brio_field.influences${world}`)
            .replace(
                /\bBRIO_INFLUENCE_COUNT\b/g,
                `i32(brio_field.counts.${world === "2D" ? "x" : "y"})`,
            ),
    };
}
