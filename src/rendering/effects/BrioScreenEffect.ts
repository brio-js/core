import type { ShaderParameterValue } from "../../assets/BrioMaterial";
import type { BrioShader } from "../../assets/BrioShader";
import type { BrioTexture } from "../../assets/BrioTexture";

/**
 * When a `BrioScreenEffect` runs:
 * - `"scene"`: on the light of the scene, before tone mapping and at the resolution of the 3D pass (`renderScale`).
 *   Colors are linear and may exceed 1.
 * - `"picture"`: after tone mapping and before enlarging, at the resolution of the 3D pass, for effects that look at
 *   neighboring pixels, such as `BrioFXAA`. Colors are sRGB values from 0 to 1.
 * - `"display"`: on the picture as it is shown, after tone mapping and enlarging, at the resolution of the canvas.
 *   Colors are sRGB values from 0 to 1.
 */
export type BrioEffectStage = "scene" | "picture" | "display";

/** Options of a `BrioScreenEffect`. */
export interface BrioScreenEffectOptions {
    /** Shader with `domain: "screen"`. */
    shader: BrioShader;
    /** Values of its parameters (see `BrioScreenEffect.parameters`). */
    parameters?: Record<string, ShaderParameterValue>;
    /** Image the hook reads with `sampleImage()`. */
    image?: BrioTexture;
    /** When the effect runs (defaults to `"display"`). */
    stage?: BrioEffectStage;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

/**
 * An effect over the picture of a 3D camera, written as a shader (`BrioScreenEffect`), for `BrioCamera3D.effects`.
 * `BrioVignette`, `BrioColorGrading`, `BrioPixelate` and `BrioDither` are ready-made ones.
 *
 * The shader is a `BrioShader` with `domain: "screen"`, whose docs list what the hook can read. Like any shader it needs a
 * GLSL variant for WebGL2 and a WGSL variant for WebGPU. An effect whose shader or image is still loading, or whose
 * shader does not compile, is left out of the picture.
 *
 * @example
 * ```ts
 * const scanlines = new BrioScreenEffect({
 *     shader: new BrioShader("shd_scanlines", {
 *         domain: "screen",
 *         glsl: {
 *             fragment: `
 *                 uniform float uDepth;
 *                 void fragment(inout vec4 color) {
 *                     color.rgb *= 1.0 - uDepth * step(0.5, fract(UV.y * RESOLUTION.y * 0.25));
 *                 }`,
 *         },
 *         wgsl: {
 *             fragment: `
 *                 struct BrioParameters { uDepth: f32 };
 *                 fn fragment(color: ptr<function, vec4f>) {
 *                     let line = step(0.5, fract(UV.y * RESOLUTION.y * 0.25));
 *                     *color = vec4f((*color).rgb * (1.0 - parameters.uDepth * line), (*color).a);
 *                 }`,
 *         },
 *     }),
 *     parameters: { uDepth: 0.3 },
 * });
 * camera.effects = [scanlines];
 * scanlines.parameters.uDepth = 0.5;
 * ```
 */
export class BrioScreenEffect {
    /** Tells the effects of `BrioCamera3D.effects` apart. */
    public readonly kind = "screen";
    /** Whether the effect is drawn. */
    public enabled: boolean;
    /** Shader of the effect. */
    public readonly shader: BrioShader;
    /** When the effect runs. */
    public readonly stage: BrioEffectStage;
    /**
     * Values of the parameters of the shader by name, like `BrioMaterial.parameters`: numbers, vectors and CSS colors. A
     * color arrives as the stage reads colors: linear in `"scene"`, sRGB in the others.
     */
    public readonly parameters: Record<string, ShaderParameterValue>;
    /**
     * Image the hook reads with `sampleImage()`, as the plain numbers of the file. Its `filter` and `wrap` apply, and are
     * read when it is first drawn.
     */
    public image: BrioTexture | undefined;

    /**
     * Creates a new `BrioScreenEffect`.
     *
     * @param options Shader, its parameters and image, and when it runs
     * @throws {Error} When the shader does not have the `"screen"` domain
     */
    constructor(options: BrioScreenEffectOptions) {
        const { shader } = options;
        if (shader.domain !== "screen") {
            throw new Error(
                `BrioScreenEffect: shader '${shader.name}' has the "${shader.domain}" domain; an effect needs domain: "screen".`,
            );
        }
        this.shader = shader;
        this.stage = options.stage ?? "display";
        this.parameters = { ...options.parameters };
        this.image = options.image;
        this.enabled = options.enabled ?? true;
    }
}
