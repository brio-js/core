import type { BrioMaterial } from "../../assets/BrioMaterial";
import type { BrioMesh } from "../../assets/BrioMesh";

/** The material samples a texture. */
export const FEATURE_MAP = 1;
/** The material is lit. */
export const FEATURE_LIT = 2;
/** Flat shading: one normal per triangle, from screen-space derivatives. */
export const FEATURE_FLAT = 4;
/** Pixels under `alphaCutoff` are discarded. */
export const FEATURE_ALPHA_TEST = 8;
/** Metallic-roughness shading instead of Lambert. */
export const FEATURE_STANDARD = 16;
/** The surface reads the shadow map. */
export const FEATURE_SHADOW = 32;
/** The map is a render target attachment, which holds premultiplied color. */
export const FEATURE_PREMULTIPLIED_MAP = 64;
/** Vertices follow the joint matrices of a `SkinPalette` (vertex stage only). Bit 128 is free for a backend's own use. */
export const FEATURE_SKINNED = 256;
/**
 * The material has a normal, metallic-roughness, occlusion or emissive map. One bit for the four, so a material adds one
 * program and not one of fifteen: a missing map reads a white pixel.
 */
export const FEATURE_DETAIL_MAPS = 512;
/** Instances are particles that face the camera (`SubmittedInstances.particles`). Only on unlit programs. */
export const FEATURE_PARTICLES = 1024;
/** The mesh has a color per vertex, which multiplies the color of the material. */
export const FEATURE_VERTEX_COLORS = 2048;
/** Light falls in steps of brightness instead of a gradient (`"toon"`). */
export const FEATURE_TOON = 4096;
/** Point, spot and directional light is computed per vertex (`"vertex"`). */
export const FEATURE_VERTEX_LIGHT = 8192;
/** The shadow maps of the pass are tiles of an atlas (`ShadowAtlas.multiple`). Always with `FEATURE_SHADOW`. */
export const FEATURE_SHADOW_ATLAS = 16384;
/** The pass has an environment, whose light the surface takes. */
export const FEATURE_ENVIRONMENT = 32768;
/**
 * The draw writes the depth of a caster into a shadow map: no color, no light. Only for casters whose shape is not that
 * of their mesh (`casterFeatures()`); the others have depth programs of their own.
 */
export const FEATURE_CAST = 65536;
/** The mesh has second texture coordinates, which share a vertex buffer with the first (`packUVs()`). */
export const FEATURE_UVS2 = 131072;
/** The draw reads the tangents of the mesh: for a normal map, or for a custom shader. */
export const FEATURE_TANGENTS = 262144;
/** Program cache key span per custom shader. */
export const FEATURE_KEY_SPAN = 524288;

/**
 * Feature bits of `material` (one shader variant per combination in use), without `FEATURE_SHADOW`, which depends on
 * the pass and the object. Wireframes are always plain unlit lines.
 *
 * @internal
 * @param material Material to draw
 * @param mapFeatures `0` without a usable texture, else `FEATURE_MAP`, plus `FEATURE_PREMULTIPLIED_MAP` for the
 * texture of a render target
 * @returns `FEATURE_*` bits
 */
export function materialFeatures(material: BrioMaterial, mapFeatures: number): number {
    if (material.wireframe) return 0;
    let features = mapFeatures;
    if (material.shading !== "unlit") features |= FEATURE_LIT;
    if (material.shading === "flat") features |= FEATURE_FLAT;
    if (material.shading === "standard") features |= FEATURE_STANDARD;
    if (material.shading === "toon") features |= FEATURE_TOON;
    if (material.shading === "vertex") features |= FEATURE_VERTEX_LIGHT;
    if (material.alphaCutoff > 0) features |= FEATURE_ALPHA_TEST;
    return features;
}

/**
 * Feature bits that the vertices of `mesh` add to those of its material.
 *
 * @internal
 * @param mesh Mesh to draw
 * @param material Material it is drawn with
 */
export function meshFeatures(mesh: BrioMesh, material: BrioMaterial): number {
    let features = 0;
    // Also for wireframes: the buffer of the texture coordinates has another layout
    if (mesh.uvs2) features |= FEATURE_UVS2;
    if (material.wireframe) return features;
    if (mesh.colors) features |= FEATURE_VERTEX_COLORS;
    if (mesh.tangents && (material.normalMap || material.shader)) features |= FEATURE_TANGENTS;
    return features;
}

/** What a caster program may have beside `FEATURE_CAST`. */
const CAST_FEATURES =
    FEATURE_MAP |
    FEATURE_PREMULTIPLIED_MAP |
    FEATURE_ALPHA_TEST |
    FEATURE_VERTEX_COLORS |
    FEATURE_UVS2 |
    FEATURE_SKINNED;
/** What the vertex hook of a custom shader can read, also in a shadow map. */
const BENT_FEATURES = FEATURE_SKINNED | FEATURE_UVS2 | FEATURE_TANGENTS;

/**
 * Feature bits of the program that draws a surface into a shadow map, `0` when the shape of its mesh is enough.
 *
 * @internal
 * @param features Bits of the surface, as `materialFeatures()` gives them with those of its mesh
 * @param bent Whether a custom shader moves its vertices
 */
export function casterFeatures(features: number, bent: boolean): number {
    // Without an image or colors of its vertices, a surface is cut out everywhere or nowhere
    const cut =
        (features & FEATURE_ALPHA_TEST) !== 0 &&
        (features & (FEATURE_MAP | FEATURE_VERTEX_COLORS)) !== 0;
    if (!cut && !bent) return 0;
    const kept = (cut ? CAST_FEATURES : 0) | (bent ? BENT_FEATURES : 0);
    return FEATURE_CAST | (features & kept);
}

/**
 * Second number of the surface parameters of a material: the metalness, or the steps of `"toon"` shading, which has none.
 *
 * @internal
 */
export function secondSurfaceParameter(material: BrioMaterial): number {
    return material.shading === "toon" ? material.toonSteps : material.metalness;
}

/** Bit of `surfaceFlags()`: the surface covers what is behind it, and its alpha says nothing more. */
export const FLAG_SOLID = 32;

/**
 * Number that tells the fragment shader what depends on the draw and needs no program of its own: the maps that read the
 * second texture coordinates, as the bits of `material.uvs2Mask`, and `FLAG_SOLID`.
 *
 * @internal
 * @param material Material of the draw
 * @param blended Whether the draw mixes with what is behind it
 */
export function surfaceFlags(material: BrioMaterial, blended: boolean): number {
    return blended ? material.uvs2Mask : material.uvs2Mask | FLAG_SOLID;
}

/** Shadings that exclude each other and every other one. */
const ONE_SHADING = FEATURE_TOON | FEATURE_VERTEX_LIGHT;

/** Bits that only a cut-out caster has. */
const CUT_OUT = CAST_FEATURES & ~(FEATURE_SKINNED | FEATURE_UVS2);

/** Left out of the combinations with second texture coordinates or tangents, whose code does not meet theirs. */
const APART_FROM_LAYOUT =
    FEATURE_SHADOW | FEATURE_SHADOW_ATLAS | FEATURE_ENVIRONMENT | FEATURE_TOON | FEATURE_PARTICLES;

/**
 * Every feature combination a GPU backend can request, below `FEATURE_KEY_SPAN` (for validation tests). Those with second
 * texture coordinates or tangents, two bits that would make four times as many, are listed without `APART_FROM_LAYOUT`.
 *
 * @internal
 */
export const SHADER_FEATURE_COMBINATIONS: readonly number[] = (() => {
    const out: number[] = [0];
    for (let f = 1; f < FEATURE_UVS2; f++) {
        // A caster has the bits that `casterFeatures()` leaves
        if (
            (f & FEATURE_CAST) !== 0 &&
            casterFeatures(f & ~FEATURE_CAST, (f & CUT_OUT) === 0) !== f
        )
            continue;
        // These shadings, shadows and the environment only exist on lit programs
        if (
            (f &
                (ONE_SHADING |
                    FEATURE_FLAT |
                    FEATURE_STANDARD |
                    FEATURE_SHADOW |
                    FEATURE_ENVIRONMENT)) !==
                0 &&
            (f & FEATURE_LIT) === 0
        )
            continue;
        // An atlas is a kind of shadow map
        if ((f & FEATURE_SHADOW_ATLAS) !== 0 && (f & FEATURE_SHADOW) === 0) continue;
        // A material has one shading
        if ((f & ONE_SHADING) === ONE_SHADING) continue;
        if ((f & ONE_SHADING) !== 0 && (f & (FEATURE_FLAT | FEATURE_STANDARD)) !== 0) continue;
        // Particles are unlit images
        if ((f & FEATURE_PARTICLES) !== 0 && (f & ~FEATURE_MAP) !== FEATURE_PARTICLES) continue;
        // A premultiplied map is a kind of map
        if ((f & FEATURE_PREMULTIPLIED_MAP) !== 0 && (f & FEATURE_MAP) === 0) continue;
        out.push(f);
    }
    for (const f of out.slice()) {
        if ((f & APART_FROM_LAYOUT) !== 0) continue;
        out.push(f | FEATURE_UVS2);
        // In a shadow map, only a vertex hook reads them
        if ((f & (FEATURE_DETAIL_MAPS | FEATURE_CAST)) === 0) continue;
        if ((f & FEATURE_DETAIL_MAPS) !== 0 && (f & FEATURE_LIT) === 0) continue;
        out.push(f | FEATURE_TANGENTS, f | FEATURE_TANGENTS | FEATURE_UVS2);
    }
    return out;
})();
