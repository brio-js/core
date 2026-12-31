import type { BrioLight, BrioLightState } from "../objects/BrioLight";
import type { BrioObject3D } from "../objects/BrioObject3D";
import type { BrioRegistry } from "./BrioRegistry";

/** A light of a captured world, with its settings and the object it belonged to. */
export interface CapturedLight {
    /** The captured light. */
    light: BrioLight;
    /** Object it belonged to; `undefined` for a light of the game or of the scene. */
    object?: BrioObject3D;
    /** Its settings. */
    state: BrioLightState;
}

/** Captures the lights of `registry` and those that belong to `roots` or their parts. @internal */
export function captureLights(
    registry: BrioRegistry<BrioLight>,
    roots: readonly BrioObject3D[],
): CapturedLight[] {
    const out: CapturedLight[] = registry.list.map((light) => ({
        light,
        state: light.captureState(),
    }));
    const visit = (object: BrioObject3D): void => {
        for (const light of object.lights) out.push({ light, object, state: light.captureState() });
    };
    for (const root of roots) {
        if (!root.hasLights) continue;
        visit(root);
        root.forEachDescendant(visit);
    }
    return out;
}

/**
 * Gives the captured lights back to `registry` and to their objects, with the settings they had. Lights added since are
 * removed.
 *
 * @internal
 * @param lights What `captureLights()` returned; nothing happens without it (a save of an older version)
 * @param registry Lights of the game or of the scene
 * @param roots Restored 3D objects
 */
export function restoreLights(
    lights: readonly CapturedLight[] | undefined,
    registry: BrioRegistry<BrioLight>,
    roots: readonly BrioObject3D[],
): void {
    if (!lights) return;
    const kept = new Set(lights.map(({ light }) => light));
    const clean = (object: BrioObject3D): void => {
        for (const light of [...object.lights]) if (!kept.has(light)) object.removeLight(light);
    };
    for (const root of roots) {
        if (!root.hasLights) continue;
        clean(root);
        root.forEachDescendant(clean);
    }
    registry.clear();
    for (const { light, object, state } of lights) {
        if (object) object.addLight(light);
        else {
            light.parent?.removeLight(light);
            registry.add(light);
        }
        light.restoreState(state);
    }
}
