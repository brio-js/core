import type { ShaderParameterValue } from "../assets/BrioMaterial";

/** Uniform locations of the parameters of a program, filled as they are first used (`null`: the program has none). */
export type ParameterLocations = Map<string, WebGLUniformLocation | null>;

/**
 * Uploads `material.parameters` to the uniforms of the same name of the program in use: numbers, vectors of 2 to 4
 * components and CSS colors.
 *
 * @internal
 * @param gl Context
 * @param program Program in use
 * @param locations Locations found so far
 * @param parameters Values by uniform name
 * @param colorOf Resolves a CSS color to at least three floats
 */
export function uploadShaderParameters(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    locations: ParameterLocations,
    parameters: Readonly<Record<string, ShaderParameterValue>>,
    colorOf: (color: string) => Float32Array,
): void {
    for (const name in parameters) {
        let location = locations.get(name);
        if (location === undefined) {
            location = gl.getUniformLocation(program, name);
            locations.set(name, location);
        }
        if (location === null) continue;
        const value = parameters[name];
        if (typeof value === "number") {
            gl.uniform1f(location, value);
        } else if (typeof value === "string") {
            const c = colorOf(value);
            gl.uniform3f(location, c[0], c[1], c[2]);
        } else if (value.length === 2) {
            gl.uniform2f(location, value[0], value[1]);
        } else if (value.length === 3) {
            gl.uniform3f(location, value[0], value[1], value[2]);
        } else if (value.length >= 4) {
            gl.uniform4f(location, value[0], value[1], value[2], value[3]);
        }
    }
}
