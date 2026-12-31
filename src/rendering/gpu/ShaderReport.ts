import type { BrioShaderError } from "../../assets/BrioShader";

/** The driver refused a GLSL shader or program. @internal */
export class GlslCompileError extends Error {
    /** What the driver found, with lines of the hook where they are in it. */
    public readonly errors: readonly BrioShaderError[];

    /**
     * @param message What failed, with the log
     * @param log Log of the driver
     * @param hook Hook the shader contains, if any
     */
    constructor(message: string, log: string | null, hook?: "fragment" | "vertex") {
        super(message);
        this.name = "GlslCompileError";
        this.errors = glslErrors(log, hook);
    }
}

/** A line of a driver log: the number of the source, the line in it, and what is wrong. */
const LOG_LINE = /^ERROR:\s*(\d+):(\d+):\s*(.+)$/;

/**
 * Reads the log of a GLSL compiler. Hooks are source 1 (`#line 1 1`), so a line there is a line of the hook. Lines that do
 * not follow the format of ANGLE, which compiles WebGL shaders in every major browser, are kept as messages.
 *
 * @internal
 * @param log Log of the driver
 * @param hook Hook the shader contains, if any
 */
export function glslErrors(log: string | null, hook?: "fragment" | "vertex"): BrioShaderError[] {
    const errors: BrioShaderError[] = [];
    // Some drivers end the log with a NUL character
    for (const raw of (log ?? "").replaceAll("\0", "").split("\n")) {
        const line = raw.trim();
        if (!line || line.startsWith("WARNING:")) continue;
        const match = LOG_LINE.exec(line);
        if (match && match[1] === "1" && hook) {
            errors.push({ hook, line: Number(match[2]), message: match[3] });
        } else errors.push({ message: match ? match[3] : line });
    }
    return errors;
}
