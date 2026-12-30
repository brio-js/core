import type { BrioMaterial } from "../../assets/BrioMaterial";
import type { BrioShader, BrioShaderDomain } from "../../assets/BrioShader";
import { BrioConsole } from "../../debugging/BrioConsole";

/** Shaders already reported for being used in the wrong domain. */
const reported = new WeakSet<BrioShader>();

/**
 * The loaded custom shader of `material` when it was written for `domain`. A shader of the other domain has hooks this
 * draw cannot call: it is reported once, and the draw uses the built-in shader.
 *
 * @internal
 * @param material Material of the draw
 * @param domain What is being drawn
 */
export function loadedShaderOf(
    material: BrioMaterial,
    domain: BrioShaderDomain,
): BrioShader | undefined {
    const shader = material.shader;
    if (typeof shader !== "object" || !shader.isLoaded) return undefined;
    if (shader.domain === domain) return shader;
    if (!reported.has(shader)) {
        reported.add(shader);
        BrioConsole.report(
            "warn",
            `BrioShader '${shader.name}' (material '${material.name}') has the "${shader.domain}" domain, but it is used on a ${domain === "canvas" ? "2D object, which needs" : "3D object, which needs"} "${domain}"; the object is drawn without it.`,
        );
    }
    return undefined;
}
