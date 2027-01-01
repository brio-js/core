import type { ShaderParameterValue } from "../assets/BrioMaterial";

/**
 * Shader parameters that every shader of a game shares, such as the strength of the wind: one value instead of one per
 * material. A shader declares them like its other parameters, and a material or an effect that sets one of the same name
 * keeps its own.
 *
 * Every game has one, as `game.shaderGlobals`.
 *
 * @example
 * ```ts
 * game.shaderGlobals.set("uWind", 12);
 * ```
 */
export class BrioShaderGlobals {
    readonly #values: Record<string, ShaderParameterValue> = {};

    /**
     * Sets a parameter of every shader that declares it.
     *
     * @param name Name of the uniform (GLSL) or of the field of `BrioParameters` (WGSL)
     * @param value Number, vector or CSS color
     */
    public set(name: string, value: ShaderParameterValue): this {
        this.#values[name] = value;
        return this;
    }

    /** The value of a parameter, or `undefined` without one. */
    public get(name: string): ShaderParameterValue | undefined {
        return this.#values[name];
    }

    /** The values by name, for the backends. @internal */
    public get values(): Readonly<Record<string, ShaderParameterValue>> {
        return this.#values;
    }
}
