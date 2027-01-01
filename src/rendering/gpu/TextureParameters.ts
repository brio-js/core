import type { ShaderParameterValue } from "../../assets/BrioMaterial";
import type { BrioShaderHooks } from "../../assets/BrioShader";
import { BrioTexture } from "../../assets/BrioTexture";
import type { ShaderLanguage } from "../../assets/ShaderIncludes";
import { renderTargetAttachment } from "../BrioRenderTarget";

/**
 * Textures that the hooks of one shader can declare: with those of the engine, they stay below the 16 that every device has.
 *
 * @internal
 */
export const MAX_TEXTURE_PARAMETERS = 4;

/** A texture that a hook declares, filled by the entry of `material.parameters` with its name. @internal */
export interface TextureParameter {
    readonly name: string;
    /** Whether the hook reads the numbers of the image, and not its colors as linear light (`// @linear`). */
    readonly linear: boolean;
}

/** A declaration in one line, with what comes before it and after it, outside a line comment. */
const DECLARATIONS: Readonly<Record<ShaderLanguage, RegExp>> = {
    glsl: /^((?:(?!\/\/).)*?)\buniform\s+(?:(?:low|medium|high)p\s+)?sampler2D\s+(\w+)\s*;(.*)$/gm,
    wgsl: /^((?:(?!\/\/).)*?)\bvar\s+(\w+)\s*:\s*texture_2d\s*<\s*f32\s*>\s*;(.*)$/gm,
};
const LINEAR = /\/\/.*@linear\b/;

/**
 * The textures that the hooks of a shader declare, each once: `uniform sampler2D name;` in GLSL and
 * `var name: texture_2d<f32>;` in WGSL.
 *
 * @internal
 * @throws {Error} When there are more than `MAX_TEXTURE_PARAMETERS`
 */
export function textureParameters(
    hooks: BrioShaderHooks | undefined,
    language: ShaderLanguage,
): readonly TextureParameter[] {
    const found: TextureParameter[] = [];
    for (const source of [hooks?.fragment, hooks?.vertex]) {
        if (!source) continue;
        for (const [, , name, rest] of source.matchAll(DECLARATIONS[language])) {
            if (found.some((texture) => texture.name === name)) continue;
            found.push({ name, linear: LINEAR.test(rest) });
        }
    }
    if (found.length > MAX_TEXTURE_PARAMETERS) {
        throw new Error(
            `The shader has ${found.length} textures, more than the limit of ${MAX_TEXTURE_PARAMETERS}.`,
        );
    }
    return found;
}

/**
 * Gives the textures of a WGSL hook their places, and each a sampler with its name and `Sampler`. Lines stay where they are.
 *
 * @internal
 * @param hook WGSL hook
 * @param textures Textures of both hooks of the shader
 * @param binding Binding of the first one in group 1; each takes two
 */
export function bindTextureParameters(
    hook: string | undefined,
    textures: readonly TextureParameter[],
    binding: number,
): string | undefined {
    return hook?.replace(DECLARATIONS.wgsl, (_line, before: string, name: string, rest: string) => {
        const at = binding + textures.findIndex((texture) => texture.name === name) * 2;
        return `${before}@group(1) @binding(${at}) var ${name}: texture_2d<f32>; @group(1) @binding(${at + 1}) var ${name}Sampler: sampler;${rest}`;
    });
}

/**
 * The texture that a material, or else the game, gives to the parameter `name`. The picture of a render target is none: the
 * backends store its rows in opposite orders, and only `material.texture` hides that.
 *
 * @internal
 */
export function textureValue(
    name: string,
    parameters: Readonly<Record<string, ShaderParameterValue>>,
    globals: Readonly<Record<string, ShaderParameterValue>>,
): BrioTexture | undefined {
    const value = parameters[name] ?? globals[name];
    return value instanceof BrioTexture && !renderTargetAttachment(value) ? value : undefined;
}
