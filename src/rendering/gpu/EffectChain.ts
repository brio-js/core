import { renderTargetAttachment } from "../BrioRenderTarget";
import type { BrioBloom } from "../effects/BrioBloom";
import type { BrioScreenEffect } from "../effects/BrioScreenEffect";
import type { BrioEffect } from "../effects/index";

/** Most levels of the glow: the last one of a 4K picture is a few pixels wide. */
export const MAX_BLOOM_LEVELS = 8;
/** Frames after which an image that no chain asked for is freed: a resize or a disabled chain leaves some behind. */
export const IDLE_FRAMES = 60;

/**
 * Whether `effect` draws something.
 *
 * @internal
 */
export function isActiveEffect(effect: BrioEffect): boolean {
    if (!effect.enabled) return false;
    return effect.kind !== "bloom" || effect.intensity > 0;
}

/**
 * Whether `effects` holds one that draws something.
 *
 * @internal
 */
export function hasActiveEffects(
    effects: readonly BrioEffect[] | undefined,
): effects is readonly BrioEffect[] {
    if (!effects) return false;
    for (let i = 0; i < effects.length; i++) if (isActiveEffect(effects[i])) return true;
    return false;
}

/** Whether the GPU can draw a shader effect now: its shader is loaded, and its image too. */
function isReady(effect: BrioScreenEffect): boolean {
    const { shader, image } = effect;
    if (!shader.isLoaded) return false;
    if (!image || image.isDecoded || renderTargetAttachment(image)) return true;
    return image.element.complete && image.element.naturalWidth > 0;
}

/**
 * The effects of one pass by stage, shared by the GPU backends. A chain with an effect draws the scene into a float
 * image; `scene` effects change it, one pass applies the tone mapping and the sRGB encoding that the materials apply
 * otherwise, `picture` effects work on the result, it is enlarged if it was drawn smaller, and `display` effects finish it.
 *
 * @internal
 */
export class EffectChain {
    /** Effects before tone mapping; only the first `sceneCount` belong to this pass. */
    public readonly scene: BrioEffect[] = [];
    public sceneCount: number = 0;
    /** Effects between tone mapping and enlarging; only the first `pictureCount` belong to this pass. */
    public readonly picture: BrioScreenEffect[] = [];
    public pictureCount: number = 0;
    /** Effects after both; only the first `displayCount` belong to this pass. */
    public readonly display: BrioScreenEffect[] = [];
    public displayCount: number = 0;
    readonly #always: BrioScreenEffect | undefined;

    /** @param always `"picture"` effect of every pass on the canvas: the anti-aliasing of the game */
    public constructor(always?: BrioScreenEffect) {
        this.#always = always;
    }

    /** Whether the pass has effects. */
    public get active(): boolean {
        return this.sceneCount + this.pictureCount + this.displayCount > 0;
    }

    /**
     * Takes the effects that can be drawn now.
     *
     * @param effects Effects of the camera
     * @param onCanvas Whether the pass draws into the canvas; no other pass has effects
     */
    public collect(effects: readonly BrioEffect[] | undefined, onCanvas: boolean): void {
        // Counted, because an array emptied with `length = 0` allocates again when it is filled
        this.sceneCount = 0;
        this.pictureCount = 0;
        this.displayCount = 0;
        if (!onCanvas) return;
        if (this.#always) this.picture[this.pictureCount++] = this.#always;
        if (!effects) return;
        for (let i = 0; i < effects.length; i++) {
            const effect = effects[i];
            if (!isActiveEffect(effect)) continue;
            if (effect.kind === "bloom") this.scene[this.sceneCount++] = effect;
            else if (!isReady(effect)) continue;
            else if (effect.stage === "scene") this.scene[this.sceneCount++] = effect;
            else if (effect.stage === "picture") this.picture[this.pictureCount++] = effect;
            else this.display[this.displayCount++] = effect;
        }
    }
}

/**
 * How many halvings the glow of a picture takes: down to a few pixels, so it reaches as far in a large picture as in a
 * small one.
 *
 * @internal
 */
export function bloomLevels(width: number, height: number): number {
    const levels = Math.floor(Math.log2(Math.max(1, Math.min(width, height)))) - 2;
    return Math.max(1, Math.min(MAX_BLOOM_LEVELS, levels));
}

/** Floats of `packBloom()`. @internal */
export const BLOOM_FLOATS = 4;

/**
 * Writes the numbers of the glow into `out`: threshold, knee, weight of each level under the one above, and strength
 * of the sum.
 *
 * @internal
 */
export function packBloom(out: Float32Array, bloom: BrioBloom, levels: number): void {
    const spread = Math.max(0, Math.min(1, bloom.radius));
    // Every level adds its light to the one above: the sum is divided by it, so the radius does not change the strength
    let sum = 0;
    for (let i = 0, weight = 1; i < levels; i++, weight *= spread) sum += weight;
    out[0] = Math.max(0, bloom.threshold);
    out[1] = out[0] * Math.max(0, Math.min(1, bloom.softness));
    out[2] = spread;
    out[3] = Math.max(0, bloom.intensity) / sum;
}
