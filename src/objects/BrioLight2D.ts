import { parseTint } from "../rendering/color";
import { Affine2D } from "../rendering/gpu/Affine2D";
import {
    MAX_SPRITE_LIGHTS,
    SPRITE_LIGHT_HEADER,
    VECTORS_PER_SPRITE_LIGHT,
} from "../rendering/gpu/SpriteLights";
import { BrioObject2D } from "./BrioObject2D";
import { applyParentFrame } from "./objectFrame";
import type { SelfDrawn2D } from "./SelfDrawn2D";

/**
 * Kinds of `BrioLight2D`:
 * - `"point"`: a lamp at the position of the object that fades out at `range`;
 * - `"global"`: the light of the whole layer. Without one, a layer has its full colors and lamps only make them brighter.
 */
export type BrioLight2DType = "point" | "global";

/**
 * How a `BrioLight2D` joins the light that is already there: `"add"` makes the place brighter, `"sub"` darker, and
 * `"mix"` replaces the light by its own color, the more the higher its energy.
 */
export type BrioLight2DBlend = "add" | "sub" | "mix";

/** Options of `BrioLight2D`. */
export interface BrioLight2DOptions {
    /** `"point"` (default) or `"global"`. */
    type?: BrioLight2DType;
    /** Color of the light: `"#rrggbb"`, `"#rgb"` or `"rgb(r, g, b)"` (defaults to white). */
    color?: string;
    /** Strength of the light (defaults to `1`). */
    energy?: number;
    /** Distance in pixels where a `"point"` light ends (defaults to `128`). */
    range?: number;
    /**
     * Height in pixels of a `"point"` light over the picture (defaults to `32`). It only changes sprites with a
     * `normalMap`: a low light shows the relief, a high one flattens it.
     */
    height?: number;
    /** Layers the light reaches: those with a bit in common in `BrioLayer.lightMask` (defaults to all of them). */
    layerMask?: number;
    /** How it joins the other lights (defaults to `"add"`). */
    blend?: BrioLight2DBlend;
}

/** What `captureExtraState()` keeps, plain data for saves. */
type LightState = Readonly<Required<Omit<BrioLight2DOptions, "type">>>;

/** Whether a 2D light was ever created: games without one do not look for them. @internal */
export const lights2D = { any: false };

const BLENDS: readonly BrioLight2DBlend[] = ["add", "sub", "mix"];
/** Lowest height of a light in canvas pixels: at zero, the pixel under it would have no direction to look at. */
const LOWEST = 0.001;
const place = new Affine2D();

/** `value` when it is a number from zero up, or else zero. */
function positive(value: number): number {
    return value > 0 ? value : 0;
}

/**
 * Light of 2D layers. It is an object like any other: add it to a layer, move it, give it a `transform.parent`, tween
 * its `energy`, clone and destroy it. `transform.opacity` multiplies the energy and `transform.visibility` turns it off.
 *
 * Lights multiply the colors of the sprites, texts, shapes, tile maps, particles and raster planes of the layers that
 * share a bit between `layerMask` and `BrioLayer.lightMask` (all but the `"ui"` ones by default). The lamp shines where
 * it is seen, so it also lights parallax layers at the right place. Additive sprites are light themselves and keep their
 * colors. A layer takes the first 16 point lights that reach the view of the camera.
 *
 * A sprite with a `normalMap` shows the relief of its surface. `scale` does not change `range` and `height`.
 *
 * Point lights need the GPU 2D renderer (WebGPU or WebGL2). On the 2D canvas, global lights work and the others are
 * ignored, with a warning.
 *
 * @example
 * ```ts
 * // A dark cave with a warm torch that follows the hero
 * const night = new BrioLight2D("lgt_night", { type: "global", color: "#27304d" });
 * const torch = new BrioLight2D("lgt_torch", { color: "#ffb066", energy: 1.4, range: 180, height: 40 });
 * torch.transform.parent = hero.transform;
 * game.addObject(night);
 * game.addObject(torch);
 * ```
 */
export class BrioLight2D extends BrioObject2D implements SelfDrawn2D {
    /** @internal */
    public readonly isLive: boolean = false;
    readonly #type: BrioLight2DType;
    #color: string = "#ffffff";
    #rgb: number = 0xffffff;
    #blend: BrioLight2DBlend;
    #layerMask: number = 0;
    /** Energy, range and height: in an array, so that writing one in every frame allocates no number. */
    readonly #amounts = new Float64Array(3);

    /**
     * Creates a light.
     *
     * @param name Unique identifier of the object
     * @param options Kind, color and reach of the light
     * @throws {TypeError} When the color cannot be read
     */
    constructor(name: string, options: BrioLight2DOptions = {}) {
        super(name, "");
        lights2D.any = true;
        // The light is at the position of the object, which has no size to turn around
        this.transform.pivot = { x: 0, y: 0 };
        this.#type = options.type ?? "point";
        this.color = options.color ?? "#ffffff";
        this.energy = options.energy ?? 1;
        this.range = options.range ?? 128;
        this.height = options.height ?? 32;
        this.layerMask = options.layerMask ?? 0xffffffff;
        this.#blend = options.blend ?? "add";
    }

    /** Kind of light. */
    public get type(): BrioLight2DType {
        return this.#type;
    }

    /**
     * Color of the light.
     *
     * @throws {TypeError} When set to something that is not `"#rrggbb"`, `"#rgb"` or `"rgb(r, g, b)"`
     */
    public get color(): string {
        return this.#color;
    }
    public set color(value: string) {
        if (value === this.#color) return;
        this.#rgb = parseTint(value);
        this.#color = value;
    }

    /** Strength of the light; negative values count as `0`. */
    public get energy(): number {
        return this.#amounts[0];
    }
    public set energy(value: number) {
        this.#amounts[0] = positive(value);
    }

    /** Distance in pixels where a `"point"` light ends. */
    public get range(): number {
        return this.#amounts[1];
    }
    public set range(value: number) {
        this.#amounts[1] = positive(value);
    }

    /** Height in pixels of a `"point"` light over the picture, for sprites with a `normalMap`. */
    public get height(): number {
        return this.#amounts[2];
    }
    public set height(value: number) {
        this.#amounts[2] = positive(value);
    }

    /** Layers the light reaches: those with a bit in common in `BrioLayer.lightMask`. */
    public get layerMask(): number {
        return this.#layerMask >>> 0;
    }
    public set layerMask(value: number) {
        this.#layerMask = value | 0;
    }

    /** How the light joins the others. */
    public get blend(): BrioLight2DBlend {
        return this.#blend;
    }
    public set blend(value: BrioLight2DBlend) {
        this.#blend = value;
    }

    /** @internal */
    public override get light2D(): BrioLight2D {
        return this;
    }

    /** @internal */
    public override get selfDrawn(): SelfDrawn2D {
        return this;
    }

    /** Whether the light changes the layers with `mask`. @internal */
    public reaches(mask: number): boolean {
        const transform = this.transform;
        return (
            (this.#layerMask & mask) !== 0 &&
            this.#amounts[0] > 0 &&
            transform.visibility &&
            transform.opacity > 0
        );
    }

    /**
     * Joins a `"global"` light to the ambient color of `block`.
     *
     * @internal
     * @param block Block of `gpu/SpriteLights.ts`
     */
    public addAmbient(block: Float32Array): void {
        const energy = this.#amounts[0] * this.transform.opacity;
        const rgb = this.#rgb;
        for (let i = 0; i < 3; i++) {
            const channel = ((rgb >> (16 - i * 8)) & 255) / 255;
            if (this.#blend === "add") block[i] += channel * energy;
            else if (this.#blend === "sub") block[i] = Math.max(0, block[i] - channel * energy);
            else block[i] += (channel - block[i]) * Math.min(1, energy);
        }
    }

    /**
     * Adds a `"point"` light to `block`.
     *
     * @internal
     * @param block Block of `gpu/SpriteLights.ts`
     * @param view Maps world pixels to canvas pixels, for the layer of the light
     * @param area Left, top, right and bottom of the view in canvas pixels
     * @returns `false` when the light reaches the view and the block is full
     */
    public addPoint(
        block: Float32Array,
        view: Readonly<Affine2D>,
        area: ArrayLike<number>,
    ): boolean {
        const range = this.#amounts[1];
        const { a, b, c, d } = view;
        const determinant = a * d - b * c;
        if (!(range > 0) || Math.abs(determinant) < 1e-9) return true;
        applyParentFrame(place.copy(view), this.transform);
        const x = place.e;
        const y = place.f;
        const reachX = Math.sqrt(a * a + c * c) * range;
        const reachY = Math.sqrt(b * b + d * d) * range;
        if (x + reachX <= area[0] || x - reachX >= area[2]) return true;
        if (y + reachY <= area[1] || y - reachY >= area[3]) return true;
        const count = block[3];
        if (count >= MAX_SPRITE_LIGHTS) return false;
        const at = (SPRITE_LIGHT_HEADER + count * VECTORS_PER_SPRITE_LIGHT) * 4;
        const mode = BLENDS.indexOf(this.#blend);
        const energy = this.#amounts[0] * this.transform.opacity;
        const power = (mode === 2 ? 1 : energy) / 255;
        const rgb = this.#rgb;
        const inverse = 1 / (determinant * range);
        block[at] = x;
        block[at + 1] = y;
        block[at + 2] = Math.max(LOWEST, this.#amounts[2] * Math.sqrt(Math.abs(determinant)));
        block[at + 3] = mode;
        block[at + 4] = d * inverse;
        block[at + 5] = -c * inverse;
        block[at + 6] = -b * inverse;
        block[at + 7] = a * inverse;
        block[at + 8] = (rgb >> 16) * power;
        block[at + 9] = ((rgb >> 8) & 255) * power;
        block[at + 10] = (rgb & 255) * power;
        block[at + 11] = energy;
        block[3] = count + 1;
        return true;
    }

    /** @internal */
    public advance(): void {}

    /** A light is seen on the others only. @internal */
    public isVisibleIn(): boolean {
        return false;
    }

    /** @internal */
    public queue(): number {
        return 0;
    }

    /** @internal */
    public drawOn(): void {}

    /** @internal */
    protected override createCopy(name: string): BrioObject2D {
        return new BrioLight2D(name, { type: this.#type, ...this.#state() });
    }

    /** @internal */
    protected override captureExtraState(): unknown {
        return this.#state();
    }

    /** @internal */
    protected override restoreExtraState(extra: unknown): void {
        const state = extra as LightState | undefined;
        if (!state) return;
        this.color = state.color;
        this.energy = state.energy;
        this.range = state.range;
        this.height = state.height;
        this.layerMask = state.layerMask;
        this.#blend = state.blend;
    }

    #state(): LightState {
        return {
            color: this.#color,
            energy: this.energy,
            range: this.range,
            height: this.height,
            layerMask: this.layerMask,
            blend: this.#blend,
        };
    }
}
