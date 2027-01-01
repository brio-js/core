import type { BrioBloom } from "./BrioBloom";
import type { BrioScreenEffect } from "./BrioScreenEffect";

export { BrioBloom, type BrioBloomOptions } from "./BrioBloom";
export { BrioColorGrading, type BrioColorGradingOptions } from "./BrioColorGrading";
export { BrioDither, type BrioDitherOptions } from "./BrioDither";
export { BrioFXAA, type BrioFXAAOptions } from "./BrioFXAA";
export { BrioPixelate, type BrioPixelateOptions } from "./BrioPixelate";
export {
    BrioScreenEffect,
    type BrioEffectStage,
    type BrioScreenEffectOptions,
} from "./BrioScreenEffect";
export { BrioVignette, type BrioVignetteOptions } from "./BrioVignette";

/** What `BrioCamera3D.effects` holds. */
export type BrioEffect = BrioBloom | BrioScreenEffect;
