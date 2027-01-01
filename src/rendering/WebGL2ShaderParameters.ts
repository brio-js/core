import type { ShaderParameterValue } from "../assets/BrioMaterial";
import { BrioTexture } from "../assets/BrioTexture";

/** Uniform locations of the parameters of a program, filled as they are first used (`null`: the program has none). */
export type ParameterLocations = Map<string, WebGLUniformLocation | null>;

/**
 * Uploads `material.parameters`, and the parameters that it leaves to the game, to the uniforms of the same name of the
 * program in use: numbers, vectors of 2 to 4 components and CSS colors.
 *
 * @internal
 * @param gl Context
 * @param program Program in use
 * @param locations Locations found so far
 * @param parameters Values by uniform name
 * @param globals Values of the game (`game.shaderGlobals`) for the names that `parameters` does not have
 * @param colorOf Resolves a CSS color to at least three floats
 */
export function uploadShaderParameters(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    locations: ParameterLocations,
    parameters: Readonly<Record<string, ShaderParameterValue>>,
    globals: Readonly<Record<string, ShaderParameterValue>>,
    colorOf: (color: string) => Float32Array,
): void {
    for (const name in globals) {
        if (parameters[name] !== undefined) continue;
        upload(gl, program, locations, name, globals[name], colorOf);
    }
    for (const name in parameters) {
        upload(gl, program, locations, name, parameters[name], colorOf);
    }
}

function upload(
    gl: WebGL2RenderingContext,
    program: WebGLProgram,
    locations: ParameterLocations,
    name: string,
    value: ShaderParameterValue,
    colorOf: (color: string) => Float32Array,
): void {
    let location = locations.get(name);
    if (location === undefined) {
        location = gl.getUniformLocation(program, name);
        locations.set(name, location);
    }
    // Textures have units of their own (`TextureParameter`)
    if (location === null || value instanceof BrioTexture) return;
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
