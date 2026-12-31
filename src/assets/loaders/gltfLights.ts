import { linearToSrgb } from "../../rendering/color";
import type { CSSColor } from "../../tools/base_types";
import type { GLTFDocument } from "./GLBLoader";

/** A light of a glTF file (`KHR_lights_punctual`), with the units of the engine. */
export interface ParsedModelLight {
    /** Kind of light. It shines along the negative z axis of its node. */
    type: "directional" | "point" | "spot";
    /** Color as `rgb()`. */
    color: CSSColor;
    /**
     * Intensity of a `BrioLight`: the candela (or lux) of the file over PI, because the engine does not divide the light
     * a surface reflects by PI.
     */
    intensity: number;
    /** Distance where the light ends, `0` for no end. */
    range: number;
    /** Half-angle of a spot cone, in radians. */
    angle: number;
    /** Soft edge of a spot cone, from `0` to `1`. */
    penumbra: number;
}

/** Property `key` of an untrusted value, or `undefined`. */
export function property(value: unknown, key: string): unknown {
    return typeof value === "object" && value !== null
        ? (value as Record<string, unknown>)[key]
        : undefined;
}

/** A finite number that is not negative, or `fallback`. */
function positive(value: unknown, fallback: number): number {
    return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

/** CSS color of a linear RGB triple (white when it is missing or malformed). */
function readColor(value: unknown): CSSColor {
    const channel = (i: number): number => {
        const linear = Array.isArray(value) ? positive((value as unknown[])[i], 1) : 1;
        return Math.round(linearToSrgb(Math.min(1, linear)) * 255);
    };
    return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

function readLight(value: unknown): ParsedModelLight | undefined {
    const type = property(value, "type");
    if (type !== "directional" && type !== "point" && type !== "spot") return undefined;
    const spot = property(value, "spot");
    const angle = Math.min(positive(property(spot, "outerConeAngle"), Math.PI / 4), Math.PI / 2);
    const inner = Math.min(positive(property(spot, "innerConeAngle"), 0), angle);
    return {
        type,
        color: readColor(property(value, "color")),
        intensity: positive(property(value, "intensity"), 1) / Math.PI,
        range: positive(property(value, "range"), 0),
        angle,
        penumbra: angle > 0 ? 1 - inner / angle : 0,
    };
}

/**
 * Reads the lights that the nodes of a document hold (`KHR_lights_punctual`, untrusted input).
 *
 * @param doc glTF document
 * @param warnings Receives what could not be used
 * @returns The light of each node that has one, by node index
 */
export function readGLTFLights(
    doc: GLTFDocument,
    warnings: string[],
): ReadonlyMap<number, ParsedModelLight> {
    const of = new Map<number, ParsedModelLight>();
    const nodes = Array.isArray(doc.nodes) ? doc.nodes : [];
    const declared = property(doc.extensions?.KHR_lights_punctual, "lights");
    const lights = Array.isArray(declared) ? (declared as unknown[]) : [];
    for (let i = 0; i < nodes.length; i++) {
        const index = property(nodes[i]?.extensions?.KHR_lights_punctual, "light");
        if (index === undefined) continue;
        const light = typeof index === "number" ? readLight(lights[index]) : undefined;
        if (light) of.set(i, light);
        else {
            warnings.push(
                `glTF node ${i}: its light (KHR_lights_punctual) is ignored, because it does not name a valid light.`,
            );
        }
    }
    return of;
}
