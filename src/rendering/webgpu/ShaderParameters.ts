import type { ShaderParameterValue } from "../../assets/BrioMaterial";
import { BrioTexture } from "../../assets/BrioTexture";
import { UNIFORM_ALIGNMENT, type GpuArena } from "./GpuArena";
import { MAX_PARAMETER_FLOATS, type ParameterField } from "./WebGPUShaders";

/**
 * Writes `material.parameters` as a hook declares them. What the material does not set has the value of the game, or zero
 * without one, like in GLSL.
 *
 * @internal
 * @param uniforms Arena that receives the range
 * @param fields Fields of the hook's `BrioParameters`
 * @param parameters Values by field name
 * @param globals Values of the game (`game.shaderGlobals`) for the names that `parameters` does not have
 * @param colorOf Resolves a CSS color to floats
 * @returns Offset of the range in bytes (`0` when the hook has no parameters)
 */
export function pushShaderParameters(
    uniforms: GpuArena,
    fields: readonly ParameterField[],
    parameters: Readonly<Record<string, ShaderParameterValue>>,
    globals: Readonly<Record<string, ShaderParameterValue>>,
    colorOf: (color: string) => Float32Array,
): number {
    if (fields.length === 0) return 0;
    const at = uniforms.allocate(MAX_PARAMETER_FLOATS, UNIFORM_ALIGNMENT / 4);
    const data = uniforms.data;
    data.fill(0, at, at + MAX_PARAMETER_FLOATS);
    for (let i = 0; i < fields.length; i++) {
        const { name, size, offset } = fields[i];
        const value = parameters[name] ?? globals[name];
        if (value === undefined || value instanceof BrioTexture) continue;
        if (typeof value === "number") {
            data[at + offset] = value;
            continue;
        }
        const values = typeof value === "string" ? colorOf(value) : value;
        for (let k = 0; k < size && k < values.length; k++) data[at + offset + k] = values[k];
    }
    return at * 4;
}
