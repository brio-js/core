/** Options of a `BrioBloom`. */
export interface BrioBloomOptions {
    /** Brightness where the glow starts (see `BrioBloom.threshold`). */
    threshold?: number;
    /** How gradually the glow starts (see `BrioBloom.softness`). */
    softness?: number;
    /** Strength of the glow (see `BrioBloom.intensity`). */
    intensity?: number;
    /** How far the glow reaches (see `BrioBloom.radius`). */
    radius?: number;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

/**
 * Light that spreads around the bright parts of the picture (`BrioBloom`), as in a camera: lamps, emissive surfaces
 * and strong highlights glow. An effect for `BrioCamera3D.effects`.
 *
 * It runs before tone mapping, on light values that are not cut at white, so a surface glows by how much brighter than
 * white it is: with the default `threshold`, one with `emissiveIntensity: 4` does and a white wall does not. Where the
 * device cannot draw into such an image (some old phones), the camera is drawn without it and the console says so once.
 *
 * @example
 * ```ts
 * camera.toneMapping = "aces";
 * camera.effects = [new BrioBloom({ intensity: 0.8 })];
 * const lamp = new BrioMaterial("mat_lamp", { emissive: "#ffb347", emissiveIntensity: 5 });
 * ```
 */
export class BrioBloom {
    /** Tells the effects of `BrioCamera3D.effects` apart. */
    public readonly kind = "bloom";
    /** Whether the effect is drawn. */
    public enabled: boolean;
    /**
     * Brightness where the glow starts, in linear light after the exposure of the camera: `1` is white.
     *
     * @default 1
     */
    public threshold: number;
    /**
     * How gradually the glow starts around `threshold`: from `0`, at once, to `1`.
     *
     * @default 0.5
     */
    public softness: number;
    /**
     * Strength of the glow; `0` draws none.
     *
     * @default 0.6
     */
    public intensity: number;
    /**
     * How far the glow reaches: from `0`, close to the bright parts, to `1`, over the picture.
     *
     * @default 0.7
     */
    public radius: number;

    /**
     * Creates a new `BrioBloom`.
     *
     * @param options Threshold, softness, intensity and radius
     */
    constructor(options: BrioBloomOptions = {}) {
        this.enabled = options.enabled ?? true;
        this.threshold = options.threshold ?? 1;
        this.softness = options.softness ?? 0.5;
        this.intensity = options.intensity ?? 0.6;
        this.radius = options.radius ?? 0.7;
    }
}
