import { includedCode, withoutIncludes } from "../../assets/ShaderIncludes";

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
 * @returns The module, and the lines before the hook
 */
export function insertHook(
    code: string,
    marker: string,
    hook: string | undefined,
    defines: ReadonlySet<string>,
): { code: string; hookOffset: number } {
    const source = hook ?? "";
    const library = preprocessWgsl(includedCode(source, "wgsl"), defines);
    const inserted = (library ? `${library}\n` : "") + withoutIncludes(source);
    const line = code.split("\n").indexOf(marker);
    return {
        code: code.replace(marker, () => inserted),
        hookOffset: line < 0 ? line : line + (library ? library.split("\n").length : 0),
    };
}
