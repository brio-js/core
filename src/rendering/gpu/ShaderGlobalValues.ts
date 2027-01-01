import type { ShaderParameterValue } from "../../assets/BrioMaterial";

/**
 * Holds the parameters that the shaders of a backend share (`RenderBackend.setShaderGlobals()`), for the classes that
 * upload parameters.
 *
 * @internal
 */
export interface ShaderGlobalValues {
    values: Readonly<Record<string, ShaderParameterValue>>;
}
