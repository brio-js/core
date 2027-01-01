import { clamp } from "../math/BrioMath";
import { CSSColor } from "../tools/base_types";
import { BrioTexture } from "./BrioTexture";
import type { BrioShader } from "./BrioShader";

/**
 * Value of a custom shader parameter: a number (`float`), an array of 2 to 4 numbers (`vec2` to `vec4`), a CSS
 * color (linear `vec3`), or a `BrioTexture` for a texture that the hooks of a 3D surface declare.
 */
export type ShaderParameterValue = number | readonly number[] | CSSColor | BrioTexture;

/**
 * Shading model applied when rendering a `BrioMaterial`:
 * - `"unlit"`: Constant surface color without lighting calculation.
 * - `"flat"`: Lambertian diffuse shading with one normal per triangle (faceted look).
 * - `"lambert"`: Lambertian diffuse shading with interpolated vertex normals (smooth look).
 *
 * Every lit mode receives all the lights of the pass. `Canvas2DBackend` shades one color per triangle in every mode
 * and treats `"standard"`, `"toon"` and `"vertex"` like `"lambert"`.
 * - `"standard"`: Physically based metallic-roughness shading (GGX specular highlights, Fresnel and reflections of
 *   the hemisphere sky), configured by `roughness` and `metalness` like glTF materials.
 * - `"toon"`: Cartoon look, whose light falls in `toonSteps` plain steps instead of a gradient.
 * - `"vertex"`: Like `"lambert"`, with the lights computed at the vertices and blended over each triangle, as old
 *   consoles did: a small light shows the triangles of a coarse mesh. Shadows and ambient light stay per pixel. Both
 *   sides of a `doubleSided` material get the light of the front, and a `normalMap` does not change it.
 */
export type MaterialShadingMode = "unlit" | "flat" | "lambert" | "standard" | "toon" | "vertex";

/**
 * Configuration options for creating a `BrioMaterial`.
 */
export interface BrioMaterialOptions {
    /** Base surface color (defaults to `"#ffffff"`). */
    color?: CSSColor;
    /** Shading model (defaults to `"lambert"`). */
    shading?: MaterialShadingMode;
    /** Surface opacity in `[0, 1]` (defaults to `1`). */
    opacity?: number;
    /** Whether to render triangle edges as wireframe (defaults to `false`). */
    wireframe?: boolean;
    /** Optional diffuse `BrioTexture`, multiplied by `color` (sRGB-encoded, like glTF `baseColorTexture`). */
    texture?: BrioTexture;
    /** Renders both faces of every triangle instead of culling back faces (defaults to `false`). */
    doubleSided?: boolean;
    /**
     * Alpha-test threshold in `[0, 1]`: fragments whose alpha falls below it are discarded
     * (glTF `alphaMode: "MASK"`), and the shadow has the same holes. `0` disables the test (defaults to `0`).
     */
    alphaCutoff?: number;
    /** Microsurface roughness of `"standard"` shading in `[0, 1]`: `0` mirror-like, `1` matte (defaults to `0.5`). */
    roughness?: number;
    /** Metalness of `"standard"` shading in `[0, 1]`: `1` tints reflections with `color` (defaults to `0`). */
    metalness?: number;
    /** Steps of light of `"toon"` shading, from `2` to `16`, with the dark one (defaults to `3`). */
    toonSteps?: number;
    /**
     * How the alpha of the texture is used (defaults to `"mask"` with an `alphaCutoff`, `"opaque"` without). `"mask"`
     * without an `alphaCutoff` cuts at `0.5`.
     */
    alphaMode?: MaterialAlphaMode;
    /**
     * Texture with the relief of the surface: tangent-space normals, green up as in glTF and OpenGL. Read by every
     * `shading` that takes light. It needs UVs, and uses the tangents of the mesh when it has them.
     */
    normalMap?: BrioTexture;
    /** Strength of `normalMap` (defaults to `1`). */
    normalScale?: number;
    /** Texture that multiplies `roughness` (green) and `metalness` (blue) of `"standard"` shading, as in glTF. */
    metallicRoughnessMap?: BrioTexture;
    /** Texture whose red channel darkens the ambient light in the folds of the surface. */
    occlusionMap?: BrioTexture;
    /** Strength of `occlusionMap` in `[0, 1]` (defaults to `1`). */
    occlusionStrength?: number;
    /** Texture that multiplies `emissive`, which is white by default when this is set. */
    emissiveMap?: BrioTexture;
    /** Maps that read the second texture coordinates of the mesh, `mesh.uvs2` (defaults to none). */
    uvs2Maps?: readonly BrioMaterialMap[];
    /** Light emitted by the surface, added after lighting (defaults to `"#000000"`, none). */
    emissive?: CSSColor;
    /** Multiplier of `emissive` (defaults to `1`); values above `1` glow brighter with tone mapping. */
    emissiveIntensity?: number;
    /** Custom shader hooks (`BrioShader`, or the name of a preloaded one). Canvas2D ignores them. */
    shader?: BrioShader | string;
    /** Values of the custom shader's uniforms, by uniform name. */
    parameters?: Record<string, ShaderParameterValue>;
}

/** Properties of a `BrioMaterial` that hold an image placed by the texture coordinates of the mesh. */
export type BrioMaterialMap =
    | "texture"
    | "normalMap"
    | "metallicRoughnessMap"
    | "occlusionMap"
    | "emissiveMap";

/** Bit of each map in `uvs2Mask`, which the shaders test. */
const MAP_BITS: Readonly<Record<BrioMaterialMap, number>> = {
    texture: 1,
    normalMap: 2,
    metallicRoughnessMap: 4,
    occlusionMap: 8,
    emissiveMap: 16,
};

/**
 * How a material uses the alpha of its color and texture: `"opaque"` ignores it for what is behind, `"mask"` cuts the
 * pixels below `alphaCutoff`, and `"blend"` mixes each pixel with what is behind.
 */
export type MaterialAlphaMode = "opaque" | "mask" | "blend";

/**
 * Defines the surface appearance (`BrioMaterial`) of a 3D `BrioMesh`, specifying base `color`,
 * `shading` mode (`"unlit"`, `"flat"`, `"lambert"`, `"vertex"`, `"toon"`, `"standard"` with `roughness` and
 * `metalness`), `opacity`,
 * `wireframe`, optional `texture`, face culling (`doubleSided`), alpha testing (`alphaCutoff`), `emissive` light,
 * and optional custom shader hooks (`shader` and `parameters`). `normalMap`, `metallicRoughnessMap`, `occlusionMap` and
 * `emissiveMap` add detail on the GPU backends; `Canvas2DBackend` ignores every texture.
 *
 * @example
 * ```ts
 * const mat = new BrioMaterial("mat_gold", {
 *     color: "#ffcc00",
 *     shading: "lambert",
 *     opacity: 1,
 * });
 * ```
 */
export class BrioMaterial {
    readonly #name: string;
    /**
     * Base surface color, multiplied by `texture` when one is set.
     *
     * @default "#ffffff"
     */
    public color: CSSColor;
    /**
     * Shading model (see `MaterialShadingMode`).
     *
     * @default "lambert"
     */
    public shading: MaterialShadingMode;
    /**
     * Whether triangle edges are drawn as lines instead of filled triangles.
     *
     * @default false
     */
    public wireframe: boolean;
    /** Diffuse texture multiplied by `color` (sRGB-encoded), or `undefined` for none. */
    public texture?: BrioTexture;
    /**
     * Whether both faces of every triangle are drawn instead of culling back faces.
     *
     * @default false
     */
    public doubleSided: boolean;
    /** Relief of the surface (tangent-space normals, green up), or `undefined` for none. */
    public normalMap?: BrioTexture;
    /**
     * Strength of `normalMap`; a negative value turns the relief inside out.
     *
     * @default 1
     */
    public normalScale: number;
    /** Multiplies `roughness` (green) and `metalness` (blue) of `"standard"` shading, or `undefined` for none. */
    public metallicRoughnessMap?: BrioTexture;
    /** Darkens the ambient light with its red channel, or `undefined` for none. */
    public occlusionMap?: BrioTexture;
    /** Multiplies `emissive` (sRGB-encoded), or `undefined` for none. */
    public emissiveMap?: BrioTexture;
    #uvs2Maps: readonly BrioMaterialMap[] = [];
    #uvs2Mask: number = 0;
    #occlusionStrength: number = 0;
    #blends: boolean = false;
    #opacity: number = 0;
    #alphaCutoff: number = 0;
    #roughness: number = 0;
    #toonSteps: number = 3;
    #metalness: number = 0;
    /** Light emitted by the surface (`"#000000"` for none). */
    public emissive: CSSColor;
    /** Multiplier of `emissive`. */
    public emissiveIntensity: number;
    /**
     * Custom shader hooks of this material, or the name of a `BrioShader` that `preload()` resolves (see
     * `BrioShader`). `undefined` uses the built-in shader only.
     */
    public shader?: BrioShader | string;
    /** Values uploaded to the custom shader's uniforms every draw, by uniform name (see `set()`). */
    public readonly parameters: Record<string, ShaderParameterValue>;

    /**
     * Creates a new `BrioMaterial`.
     *
     * @param name Unique material identifier
     * @param options Optional appearance settings
     */
    constructor(name: string, options: BrioMaterialOptions = {}) {
        this.#name = name;
        this.color = options.color ?? "#ffffff";
        this.shading = options.shading ?? "lambert";
        this.wireframe = options.wireframe ?? false;
        this.texture = options.texture;
        this.doubleSided = options.doubleSided ?? false;
        this.#opacity = clamp(options.opacity ?? 1, 0, 1);
        this.#alphaCutoff = clamp(options.alphaCutoff ?? 0, 0, 1);
        this.#roughness = clamp(options.roughness ?? 0.5, 0, 1);
        this.#metalness = clamp(options.metalness ?? 0, 0, 1);
        this.toonSteps = options.toonSteps ?? 3;
        this.normalMap = options.normalMap;
        this.normalScale = options.normalScale ?? 1;
        this.metallicRoughnessMap = options.metallicRoughnessMap;
        this.occlusionMap = options.occlusionMap;
        this.#occlusionStrength = clamp(options.occlusionStrength ?? 1, 0, 1);
        this.emissiveMap = options.emissiveMap;
        if (options.uvs2Maps) this.uvs2Maps = options.uvs2Maps;
        if (options.alphaMode) this.alphaMode = options.alphaMode;
        this.emissive = options.emissive ?? (options.emissiveMap ? "#ffffff" : "#000000");
        this.emissiveIntensity = Math.max(0, options.emissiveIntensity ?? 1);
        this.shader = options.shader;
        this.parameters = { ...options.parameters };
    }

    /**
     * Maps that read the second texture coordinates of the mesh (`mesh.uvs2`), such as occlusion or light baked for one room
     * over walls whose texture repeats. On a mesh without them, every map reads the first ones. Assign a new array to change it.
     *
     * @default []
     */
    public get uvs2Maps(): readonly BrioMaterialMap[] {
        return this.#uvs2Maps;
    }

    public set uvs2Maps(maps: readonly BrioMaterialMap[]) {
        this.#uvs2Maps = maps.slice();
        this.#uvs2Mask = 0;
        for (const map of maps) this.#uvs2Mask |= MAP_BITS[map];
    }

    /**
     * `uvs2Maps` as bits: the color map, then the normal, surface, occlusion and emissive ones.
     *
     * @internal
     */
    public get uvs2Mask(): number {
        return this.#uvs2Mask;
    }

    /**
     * Sets a custom shader parameter (the uniform of the same name).
     *
     * @param name Uniform name
     * @param value Number, 2-4 component array, CSS color, or texture
     * @returns This material
     * @example
     * ```ts
     * mat.set("uDissolve", Math.min(1, timeSinceHit));
     * ```
     */
    public set(name: string, value: ShaderParameterValue): this {
        this.parameters[name] = value;
        return this;
    }

    /**
     * Microsurface roughness of `"standard"` shading, clamped to `[0, 1]` (`0` sharp reflections, `1` matte).
     *
     * @example
     * ```ts
     * const chrome = new BrioMaterial("mat_chrome", { shading: "standard", metalness: 1, roughness: 0.15 });
     * ```
     */
    public get roughness(): number {
        return this.#roughness;
    }
    public set roughness(value: number) {
        this.#roughness = clamp(value, 0, 1);
    }

    /** Metalness of `"standard"` shading, clamped to `[0, 1]` (`1` tints reflections with `color`). */
    public get metalness(): number {
        return this.#metalness;
    }
    public set metalness(value: number) {
        this.#metalness = clamp(value, 0, 1);
    }

    /**
     * Steps of light of `"toon"` shading, with the dark one: a whole number from `2` to `16`.
     *
     * @example
     * ```ts
     * const paint = new BrioMaterial("mat_paint", { color: "#e94f37", shading: "toon", toonSteps: 2 });
     * ```
     */
    public get toonSteps(): number {
        return this.#toonSteps;
    }
    public set toonSteps(value: number) {
        this.#toonSteps = clamp(Math.round(value), 2, 16);
    }

    /** Unique identifier of the material. */
    public get name(): string {
        return this.#name;
    }

    /** Surface opacity clamped to `[0, 1]`. */
    public get opacity(): number {
        return this.#opacity;
    }
    public set opacity(value: number) {
        this.#opacity = clamp(value, 0, 1);
    }

    /** Alpha-test threshold clamped to `[0, 1]` (`0` = disabled). */
    public get alphaCutoff(): number {
        return this.#alphaCutoff;
    }
    public set alphaCutoff(value: number) {
        this.#alphaCutoff = clamp(value, 0, 1);
    }

    /**
     * How the alpha of the color and the texture is used. `"mask"` is a material with an `alphaCutoff`, so setting it sets
     * `0.5` when there is none, and `"opaque"` clears it.
     */
    public get alphaMode(): MaterialAlphaMode {
        if (this.#blends) return "blend";
        return this.#alphaCutoff > 0 ? "mask" : "opaque";
    }
    public set alphaMode(mode: MaterialAlphaMode) {
        this.#blends = mode === "blend";
        if (mode === "opaque") this.#alphaCutoff = 0;
        else if (mode === "mask" && this.#alphaCutoff === 0) this.#alphaCutoff = 0.5;
    }

    /** Strength of `occlusionMap`, clamped to `[0, 1]`. */
    public get occlusionStrength(): number {
        return this.#occlusionStrength;
    }
    public set occlusionStrength(value: number) {
        this.#occlusionStrength = clamp(value, 0, 1);
    }

    /** Whether some map besides `texture` is set. @internal */
    public get hasDetailMaps(): boolean {
        return !!(
            this.normalMap ??
            this.metallicRoughnessMap ??
            this.occlusionMap ??
            this.emissiveMap
        );
    }

    /** The textures of the material. @internal */
    public get textures(): BrioTexture[] {
        const given = Object.values(this.parameters).filter(
            (value) => value instanceof BrioTexture,
        );
        return [
            this.texture,
            this.normalMap,
            this.metallicRoughnessMap,
            this.occlusionMap,
            this.emissiveMap,
            ...given,
        ].filter((texture) => texture !== undefined);
    }
}
