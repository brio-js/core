import { BROWSER_FILES, type AssetFetch, type AssetFiles } from "./assetFetch";

/**
 * What a `BrioShader` changes:
 * - `"surface"`: the materials of 3D objects.
 * - `"canvas"`: the sprites and texts of 2D objects (`BrioObject2D.material`).
 * - `"screen"`: the finished picture of a 3D camera (`BrioScreenEffect`).
 */
export type BrioShaderDomain = "surface" | "canvas" | "screen";

/** One language variant of a `BrioShader`: its two hooks, inline or in a file. */
export interface BrioShaderVariant {
    /**
     * Fragment hook: `surface` runs per pixel after the base color and texture and before lighting; `fragment` of a
     * `"canvas"` shader runs per pixel after the image is read, and that of a `"screen"` shader per pixel of the picture.
     */
    fragment?: string;
    /**
     * Vertex hook (`vertex`): runs per vertex, in object space, before the world transform; in a `"canvas"` shader,
     * per corner of the sprite. `"screen"` shaders have none.
     */
    vertex?: string;
    /**
     * URL of a file with the hooks, loaded by `preload()`: the fragment hook, then optionally the vertex hook after a
     * line containing only `// @vertex`.
     */
    url?: string;
}

/**
 * Source options of a `BrioShader`: a GLSL variant, a WGSL variant or both. The options `fragment`, `vertex` and `url`
 * are the short form of `glsl`.
 */
export interface BrioShaderOptions {
    /**
     * What the shader changes: 3D materials (`"surface"`), 2D objects (`"canvas"`) or the picture of a camera
     * (`"screen"`). The hooks differ, see `BrioShader`.
     *
     * @default "surface"
     */
    domain?: BrioShaderDomain;
    /**
     * GLSL ES 3.00 code defining `void surface(inout BrioSurface s)`, plus any `uniform` it reads. Runs per pixel
     * after the base color and texture and before lighting.
     */
    fragment?: string;
    /**
     * GLSL ES 3.00 code defining `void vertex(inout vec3 position, inout vec3 normal)` in object space, plus any
     * `uniform` it reads. Runs per vertex before the world transform.
     */
    vertex?: string;
    /**
     * URL of a `.glsl` file loaded by `preload()`. The file holds the fragment hook; a vertex hook can follow a line
     * containing only `// @vertex`.
     */
    url?: string;
    /** The GLSL ES 3.00 variant, used by the WebGL2 backend (instead of `fragment`, `vertex` and `url`). */
    glsl?: BrioShaderVariant;
    /**
     * The WGSL variant, used by the WebGPU backend: `fn surface(s: ptr<function, BrioSurface>)` and
     * `fn vertex(position: ptr<function, vec3f>, normal: ptr<function, vec3f>)`. A hook that reads
     * `material.parameters` declares them as `struct BrioParameters { name: type, ... }` (`f32`, `vec2f`, `vec3f` or
     * `vec4f` fields) and reads `parameters.name`.
     */
    wgsl?: BrioShaderVariant;
    /** Source limit in characters, against oversized or hostile files (defaults to `65536`). */
    maxLength?: number;
}

/** The loaded hooks of one language variant of a `BrioShader`. */
export interface BrioShaderHooks {
    /** Fragment hook source (`surface`). */
    readonly fragment?: string | undefined;
    /** Vertex hook source (`vertex`). */
    readonly vertex?: string | undefined;
}

/** An error in a `BrioShader`, as the compiler of the GPU reported it. */
export interface BrioShaderError {
    /** Hook with the error; missing when it is not inside a hook. */
    readonly hook?: "fragment" | "vertex";
    /** Line of the hook, from 1; missing when it is not inside a hook. */
    readonly line?: number;
    /** What is wrong, in the words of the browser. */
    readonly message: string;
}

/** What a GPU backend found when it compiled a `BrioShader` (see `BrioShader.onCompile()`). */
export interface BrioShaderCompileResult {
    /** Backend that compiled it: `"webgl2"` reads the GLSL variant and `"webgpu"` the WGSL one. */
    readonly backend: "webgl2" | "webgpu";
    /** `shader.version` that was compiled. */
    readonly version: number;
    /** Whether it can be drawn. */
    readonly ok: boolean;
    /** Why not; empty when `ok`. */
    readonly errors: readonly BrioShaderError[];
}

/** Marker line separating the fragment hook from the vertex hook in a shader file. */
const VERTEX_MARKER = /^\s*\/\/\s*@vertex\s*$/m;
/** Prefix reserved for engine identifiers: user hooks may not declare names starting with it. */
const RESERVED_PREFIX = /\bbrio_\w*/;

let nextShaderId = 1;

/**
 * Custom shader code for a `BrioMaterial` (`BrioShader`): small hooks that change what the built-in pipeline computes,
 * while lighting, shadows, fog and tone mapping keep working. Use it for water, holograms, dissolves, wind and other
 * animated surfaces. Loaded like any asset (`preload()`), shared by name or by reference, and recompiled when its
 * source changes (`shader.fragment = ...`).
 *
 * The fragment hook edits a `BrioSurface`:
 *
 * ```glsl
 * struct BrioSurface {
 *     vec3 baseColor;      // linear color after `material.color` and `material.texture`
 *     float opacity;
 *     vec3 normal;         // world-space unit normal
 *     vec3 emissive;       // linear light added after lighting
 *     float roughness;     // "standard" shading
 *     float metalness;
 *     vec3 worldPosition;
 *     vec2 uv;
 * };
 * ```
 *
 * Built-ins available to both hooks: `TIME` (`game.time` in seconds) and `CAMERA_POSITION`. Every
 * `material.parameters` entry is uploaded to the uniform of the same name: numbers to `float`, `[x, y]` /
 * `[x, y, z]` / `[x, y, z, w]` arrays to vectors, and CSS color strings to linear `vec3`. Names starting with
 * `brio_` are reserved, and the GLSL program has uniforms of the engine (`uColor` and others) whose names give a
 * "redefinition" error. A shader that fails to compile is logged once, with the lines of the hook, and reported to
 * `onCompile()`; its materials keep the last source that compiled, or the built-in shader if there is none. The Canvas2D
 * fallback draws the plain material, and the shadow pass ignores the vertex hook.
 *
 * GLSL (WebGL2) and WGSL (WebGPU) are separate languages, kept as separate variants of one shader: the engine never
 * translates one into the other. Give both (`glsl` and `wgsl`) to run on either backend. Under `renderBackend: "auto"`,
 * a game with a GLSL-only shader runs on WebGL2, and the console names that shader; under an explicit `"webgpu"` its
 * materials use the built-in shader.
 *
 * A shader with `domain: "canvas"` draws 2D objects (`BrioObject2D.material`), with hooks of its own:
 *
 * - `void fragment(inout vec4 color)` edits the color of a pixel: sRGB values, not multiplied by alpha, read from the
 *   image of the sprite. The opacity of the object is applied afterwards.
 * - `void vertex(inout vec2 position)` moves the four corners of the sprite, in units of its box: `(0, 0)` is the
 *   top-left corner and `(1, 1)` the bottom-right one. Objects are still culled by the box they had before.
 *
 * Built-ins: `TIME`, `RESOLUTION` (canvas size in pixels) and, for the fragment hook, `UV` (position in the box),
 * `SCREEN_UV` (position in the canvas, from the top-left corner), `SPRITE_SIZE` (size of the drawn part of the image
 * in pixels) and `vec4 sampleSprite(vec2 uv)`, which reads the image at another position of the box (transparent
 * outside it). CSS colors in `material.parameters` arrive as sRGB values, like the image. Of the material, only
 * `shader` and `parameters` apply to 2D objects. Sprites drawn on the 2D canvas (`renderer2D: "canvas2d"`, or no GPU)
 * are drawn without the shader.
 *
 * A shader with `domain: "screen"` changes the picture of a 3D camera, as part of a `BrioScreenEffect`. Its one hook,
 * `void fragment(inout vec4 color)`, edits the color of a pixel, not multiplied by alpha: sRGB values in the `"display"`
 * stage, linear light that may exceed 1 in the `"scene"` stage. Built-ins: `TIME`, `RESOLUTION` (size of the picture in
 * pixels), `UV` (position in the picture, from the top-left corner), `vec4 sampleScreen(vec2 uv)`, which reads the
 * picture at another position, and `vec4 sampleImage(vec2 uv)` with `IMAGE_SIZE`, for the image of the effect (white
 * without one).
 *
 * @example
 * ```ts
 * const water = new BrioShader("shd_water", {
 *     vertex: `
 *         uniform float uWaveHeight;
 *         void vertex(inout vec3 position, inout vec3 normal) {
 *             position.y += sin(position.x * 2.0 + TIME * 1.5) * uWaveHeight;
 *         }`,
 *     fragment: `
 *         uniform vec3 uDeepColor;
 *         void surface(inout BrioSurface s) {
 *             float crest = 0.5 + 0.5 * sin(s.worldPosition.x * 2.0 + TIME * 1.5);
 *             s.baseColor = mix(uDeepColor, s.baseColor, crest);
 *             s.roughness = 0.1;
 *         }`,
 * });
 * game.preload(() => [
 *     water,
 *     new BrioMaterial("mat_water", {
 *         shading: "standard",
 *         color: "#5fb3d9",
 *         shader: "shd_water",
 *         parameters: { uWaveHeight: 0.15, uDeepColor: "#0b3c5d" },
 *     }),
 * ]);
 * ```
 * @example
 * ```ts
 * // One shader for both GPU backends
 * new BrioShader("shd_glow", {
 *     glsl: {
 *         fragment: `
 *             uniform vec3 uGlow;
 *             void surface(inout BrioSurface s) { s.emissive += uGlow * (0.5 + 0.5 * sin(TIME)); }`,
 *     },
 *     wgsl: {
 *         fragment: `
 *             struct BrioParameters { uGlow: vec3f };
 *             fn surface(s: ptr<function, BrioSurface>) {
 *                 (*s).emissive += parameters.uGlow * (0.5 + 0.5 * sin(TIME));
 *             }`,
 *     },
 * });
 * ```
 * @example
 * ```ts
 * // A sprite that flashes when hit
 * game.preload(() => [
 *     new BrioShader("shd_flash", {
 *         domain: "canvas",
 *         glsl: {
 *             fragment: `
 *                 uniform float uFlash;
 *                 void fragment(inout vec4 color) { color.rgb = mix(color.rgb, vec3(1.0), uFlash); }`,
 *         },
 *         wgsl: {
 *             fragment: `
 *                 struct BrioParameters { uFlash: f32 };
 *                 fn fragment(color: ptr<function, vec4f>) {
 *                     *color = vec4f(mix((*color).rgb, vec3f(1.0), parameters.uFlash), (*color).a);
 *                 }`,
 *         },
 *     }),
 *     new BrioMaterial("mat_hero", { shader: "shd_flash", parameters: { uFlash: 0 } }),
 * ]);
 * hero.material = "mat_hero";
 * ```
 */
export class BrioShader {
    readonly #name: string;
    readonly #domain: BrioShaderDomain;
    readonly #id: number = nextShaderId++;
    readonly #url?: string;
    readonly #wgslUrl?: string;
    readonly #maxLength: number = 0;
    #fragment?: string;
    #vertex?: string;
    #wgsl?: BrioShaderHooks;
    #version: number = 0;
    #loaded: boolean;
    readonly #compileListeners = new Set<(result: BrioShaderCompileResult) => void>();

    /**
     * Creates a new `BrioShader`.
     *
     * @param name Unique asset name (materials reference it through `shader`)
     * @param options Inline hooks or a `url`
     * @throws {Error} When an inline hook exceeds `maxLength` or uses a reserved `brio_` name
     */
    constructor(name: string, options: BrioShaderOptions = {}) {
        this.#name = name;
        this.#domain = options.domain ?? "surface";
        const glsl = options.glsl ?? options;
        this.#url = glsl.url;
        this.#wgslUrl = options.wgsl?.url;
        this.#maxLength = Math.max(1, options.maxLength ?? 65536);
        this.#fragment = this.#checked(glsl.fragment);
        this.#vertex = this.#checked(glsl.vertex);
        this.#wgsl = this.#checkedHooks(options.wgsl);
        this.#loaded = this.#url === undefined && this.#wgslUrl === undefined;
    }

    /** Unique asset name. */
    public get name(): string {
        return this.#name;
    }

    /** What the shader changes: 3D materials, 2D objects or the picture of a camera. */
    public get domain(): BrioShaderDomain {
        return this.#domain;
    }

    /** Process-unique numeric id (part of the program cache key). */
    public get id(): number {
        return this.#id;
    }

    /** Incremented on every source change; backends recompile when it differs from what they built. */
    public get version(): number {
        return this.#version;
    }

    /** Whether the source is available (inline, or `load()` finished). */
    public get isLoaded(): boolean {
        return this.#loaded;
    }

    /** URL of the `.glsl` file, if the GLSL variant is loaded from one. */
    public get url(): string | undefined {
        return this.#url;
    }

    /** URL of the `.wgsl` file, if the WGSL variant is loaded from one. */
    public get wgslUrl(): string | undefined {
        return this.#wgslUrl;
    }

    /** Whether the shader has a GLSL variant (WebGL2), loaded or still to be loaded from its file. */
    public get hasGlsl(): boolean {
        return Boolean(this.#fragment || this.#vertex || (this.#url && !this.#loaded));
    }

    /** Whether the shader has a WGSL variant (WebGPU), loaded or still to be loaded from its file. */
    public get hasWgsl(): boolean {
        return Boolean(
            this.#wgsl?.fragment || this.#wgsl?.vertex || (this.#wgslUrl && !this.#loaded),
        );
    }

    /**
     * GLSL fragment hook source (`surface()`); assigning it recompiles the shader on the next draw (hot reload).
     *
     * @throws {Error} When the source exceeds `maxLength` or uses a reserved `brio_` name
     */
    public get fragment(): string | undefined {
        return this.#fragment;
    }
    public set fragment(source: string | undefined) {
        this.#fragment = this.#checked(source);
        this.#version++;
    }

    /**
     * GLSL vertex hook source (`vertex()`); assigning it recompiles the shader on the next draw.
     *
     * @throws {Error} When the source exceeds `maxLength` or uses a reserved `brio_` name
     */
    public get vertex(): string | undefined {
        return this.#vertex;
    }
    public set vertex(source: string | undefined) {
        this.#vertex = this.#checked(source);
        this.#version++;
    }

    /**
     * Hooks of the WGSL variant; assigning them recompiles the shader on the next draw.
     *
     * @throws {Error} When a source exceeds `maxLength` or uses a reserved `brio_` name
     * @example
     * ```ts
     * shader.wgsl = { fragment: "fn surface(s: ptr<function, BrioSurface>) { (*s).roughness = 0.2; }" };
     * ```
     */
    public get wgsl(): BrioShaderHooks | undefined {
        return this.#wgsl;
    }
    public set wgsl(hooks: BrioShaderHooks | undefined) {
        this.#wgsl = this.#checkedHooks(hooks);
        this.#version++;
    }

    /**
     * Calls `listener` each time a GPU backend has compiled the shader or refused it: after the first draw that uses it and
     * after each change of its source. A shader is compiled once per kind of material that uses it (with a texture, with
     * bones, ...), so one version can be reported more than once.
     *
     * @param listener Receives the result, after the frame was drawn
     * @returns Function that removes the listener
     * @example
     * ```ts
     * shader.onCompile(({ ok, errors }) => {
     *     for (const { hook, line, message } of errors) console.log(`${hook}:${line} ${message}`);
     *     if (ok) console.log("The new source is on screen");
     * });
     * shader.fragment = editor.value;
     * ```
     */
    public onCompile(listener: (result: BrioShaderCompileResult) => void): () => void {
        this.#compileListeners.add(listener);
        return () => void this.#compileListeners.delete(listener);
    }

    /**
     * Tells the listeners of `onCompile()`, in a microtask: a listener may change the shader, and one that throws must not
     * stop the frame.
     *
     * @internal Called by the GPU backends.
     */
    public reportCompile(result: BrioShaderCompileResult): void {
        for (const listener of this.#compileListeners) queueMicrotask(() => listener(result));
    }

    /**
     * Fetches the files given as `url` (called by `preload()`); resolves at once for inline shaders.
     *
     * @param files How the files are read; `game.preload()` passes its own
     * @returns This shader
     * @throws {Error} When a file cannot be fetched or breaks the source rules
     */
    public async load(files: AssetFiles = BROWSER_FILES): Promise<this> {
        if (this.#loaded) return this;
        const [glsl, wgsl] = await Promise.all([
            this.#fetchHooks(this.#url, files.fetch),
            this.#fetchHooks(this.#wgslUrl, files.fetch),
        ]);
        if (glsl) {
            this.#fragment = glsl.fragment;
            this.#vertex = glsl.vertex;
        }
        if (wgsl) this.#wgsl = wgsl;
        this.#loaded = true;
        this.#version++;
        return this;
    }

    /** Fetches a shader file and splits its hooks; `undefined` without a URL. */
    async #fetchHooks(
        url: string | undefined,
        fetchFile: AssetFetch,
    ): Promise<BrioShaderHooks | undefined> {
        if (url === undefined) return undefined;
        const response = await fetchFile(url);
        if (!response.ok) {
            throw new Error(`Failed to load the shader '${this.#name}': HTTP ${response.status}.`);
        }
        const text = await response.text();
        const split = text.split(VERTEX_MARKER);
        return {
            fragment: this.#check(split[0]),
            vertex: split.length > 1 ? this.#check(split.slice(1).join("\n")) : undefined,
        };
    }

    #checkedHooks(hooks: BrioShaderHooks | undefined): BrioShaderHooks | undefined {
        if (!hooks) return undefined;
        return { fragment: this.#checked(hooks.fragment), vertex: this.#checked(hooks.vertex) };
    }

    #checked(source: string | undefined): string | undefined {
        return source !== undefined ? this.#check(source) : undefined;
    }

    #check(source: string): string {
        if (source.length > this.#maxLength) {
            throw new Error(
                `Shader '${this.#name}' is ${source.length} characters long (limit ${this.#maxLength}).`,
            );
        }
        const reserved = RESERVED_PREFIX.exec(source);
        if (reserved) {
            throw new Error(`Shader '${this.#name}' uses the reserved name '${reserved[0]}'.`);
        }
        return source;
    }
}
