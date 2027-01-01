import { includedCode, withoutIncludes } from "../../assets/ShaderIncludes";
import { influencesWgsl, type InfluenceSource } from "./Influences";

/**
 * Selects the lines of `source` for a set of names: `#ifdef X`, `#ifndef X`, `#else` and `#endif`, each on its own line
 * (GLSL variants use the driver's preprocessor, and WGSL has none).
 *
 * @internal
 * @param source WGSL with directives
 * @param defines Names that are defined
 * @returns The WGSL that is left
 */
export function preprocessWgsl(source: string, defines: ReadonlySet<string>): string {
    const out: string[] = [];
    const stack: boolean[] = [];
    for (const line of source.split("\n")) {
        const directive = /^\s*#(ifdef|ifndef|else|endif)\b\s*(\w*)/.exec(line);
        if (!directive) {
            if (!stack.includes(false)) out.push(line);
        } else if (directive[1] === "else") stack.push(!stack.pop());
        else if (directive[1] === "endif") stack.pop();
        else stack.push(defines.has(directive[2]) === (directive[1] === "ifdef"));
    }
    return out.join("\n");
}

/**
 * Puts a hook, after the code it includes, in the place of the line `marker`.
 *
 * @internal
 * @param code WGSL with the line
 * @param marker The line
 * @param hook WGSL hook
 * @param defines Names that the includes can test with `#ifdef`
 * @param influences The influences of `game.interaction` that the hook can read, none when omitted
 * @returns The module, and the lines before the hook
 */
export function insertHook(
    code: string,
    marker: string,
    hook: string | undefined,
    defines: ReadonlySet<string>,
    influences?: InfluenceSource,
): { code: string; hookOffset: number } {
    const source = hook ?? "";
    const library = preprocessWgsl(includedCode(source, "wgsl"), defines);
    let before = library ? `${library}\n` : "";
    let body = withoutIncludes(source);
    if (influences) {
        const field = influencesWgsl(before + body, influences);
        if (field.declaration !== "") {
            before = field.declaration + influencesWgsl(before, influences).code;
            body = influencesWgsl(body, influences).code;
        }
    }
    const line = code.split("\n").indexOf(marker);
    return {
        code: code.replace(marker, () => before + body),
        hookOffset: line < 0 ? line : line + before.split("\n").length - 1,
    };
}
