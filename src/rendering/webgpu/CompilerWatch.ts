import type { BrioShaderError } from "../../assets/BrioShader";

/** A lost device rejects its pending scopes; the loss itself is handled by the backend. @internal */
export function ignore(): void {}

/**
 * The answers the WebGPU compiler still owes: it validates a pipeline after the draws that already use it, so whoever
 * creates one follows the answer here, and the errors that are only a consequence of a rejected shader are told apart
 * from the others.
 *
 * @internal
 */
export class CompilerWatch {
    readonly #pending = new Set<Promise<void>>();
    /** Shaders rejected so far. */
    #failures: number = 0;

    /** Whether the compiler still owes an answer. */
    public get compiling(): boolean {
        return this.#pending.size > 0;
    }

    /**
     * Follows one answer.
     *
     * @param answer Error scope of what was created
     * @param onError Called when the compiler rejected it
     * @param onAccepted Called when it did not
     */
    public follow(
        answer: Promise<GPUError | null>,
        onError: (error: GPUError) => Promise<void>,
        onAccepted?: () => void,
    ): void {
        const pending = answer
            .then((error) => {
                if (!error) return onAccepted?.();
                this.#failures++;
                return onError(error);
            })
            .catch(ignore)
            .finally(() => this.#pending.delete(pending));
        this.#pending.add(pending);
    }

    /**
     * Follows the validation of commands encoded while `compiling`: an error that comes with a rejected shader is only
     * its consequence, and the shader is reported on its own; any other error goes to `report`.
     *
     * @param errors Error scope of the commands
     * @param report Receives an error no shader explains
     */
    public explain(errors: Promise<GPUError | null>, report: (error: GPUError) => void): void {
        const failures = this.#failures;
        const compilers = [...this.#pending];
        Promise.all([errors, ...compilers])
            .then(([error]) => {
                if (error && this.#failures === failures) report(error);
            })
            .catch(ignore);
    }

    /**
     * Resolves when the compiler has answered for everything created so far.
     *
     * @param onProgress Receives how many answers came, and how many there will be
     */
    public async settled(onProgress?: (done: number, total: number) => void): Promise<void> {
        const pending = this.#pending;
        if (onProgress) {
            const total = pending.size;
            let done = 0;
            for (const answer of pending) void answer.then(() => onProgress(++done, total));
        }
        while (pending.size > 0) await Promise.all(pending);
    }
}

/**
 * Creates a shader module; its errors surface again in every pipeline that uses it, so they are dropped here.
 *
 * @internal
 */
export function createModule(device: GPUDevice, code: string): GPUShaderModule {
    device.pushErrorScope("validation");
    const module = device.createShaderModule({ code });
    device.popErrorScope().catch(ignore);
    return module;
}

/**
 * Errors of a module, with lines of the hook where they are in it.
 *
 * @internal
 * @param module Rejected module
 * @param stage Stage of the module
 * @param hookOffset Lines before the hook, `-1` or `undefined` without one
 */
export async function compilerErrors(
    module: GPUShaderModule,
    stage: "fragment" | "vertex",
    hookOffset: number | undefined,
): Promise<BrioShaderError[]> {
    const { messages } = await module.getCompilationInfo();
    return messages
        .filter((message) => message.type === "error")
        .map((message) => {
            const line = message.lineNum - (hookOffset ?? 0);
            return hookOffset !== undefined && hookOffset >= 0 && line > 0
                ? { hook: stage, line, message: message.message }
                : { message: `${stage} shader, line ${message.lineNum}: ${message.message}` };
        });
}

/** The errors as text for the console, one per line. @internal */
export function describeErrors(errors: readonly BrioShaderError[]): string {
    return errors
        .map(({ hook, line, message }) =>
            hook ? `${hook} hook, line ${line}: ${message}` : message,
        )
        .join("\n");
}
