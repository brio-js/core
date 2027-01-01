import { BrioShader } from "../../assets/BrioShader";
import { BrioScreenEffect } from "./BrioScreenEffect";

/** Options of a `BrioDither`. */
export interface BrioDitherOptions {
    /** Levels of each color channel (see `BrioDither.levels`). */
    levels?: number;
    /** Strength of the pattern (see `BrioDither.strength`). */
    strength?: number;
    /** Side of a dot of the pattern in canvas pixels (see `BrioDither.size`). */
    size?: number;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

let shader: BrioShader | undefined;

/** One shader for every `BrioDither`, made with the first one. */
function ditherShader(): BrioShader {
    // The threshold is the ordered pattern of Bayer (1973) on 4x4 pixels: the bits of the position, interleaved
    return (shader ??= new BrioShader("shd_dither", {
        domain: "screen",
        glsl: {
            fragment: `uniform float uLevels;
uniform float uStrength;
uniform float uSize;
void fragment(inout vec4 color) {
    ivec2 at = ivec2(floor(UV * RESOLUTION / max(uSize, 1.0))) & 3;
    int odd = at.x ^ at.y;
    int order = ((odd & 1) << 3) | ((at.y & 1) << 2) | (odd & 2) | ((at.y & 2) >> 1);
    float threshold = 0.5 + ((float(order) + 0.5) / 16.0 - 0.5) * uStrength;
    float top = clamp(floor(uLevels), 2.0, 256.0) - 1.0;
    color.rgb = clamp(floor(color.rgb * top + threshold) / top, 0.0, 1.0);
}`,
        },
        wgsl: {
            fragment: `struct BrioParameters { uLevels: f32, uStrength: f32, uSize: f32 };
fn fragment(color: ptr<function, vec4f>) {
    let at = vec2i(floor(UV * RESOLUTION / max(parameters.uSize, 1.0))) & vec2i(3);
    let odd = at.x ^ at.y;
    let order = ((odd & 1) << 3u) | ((at.y & 1) << 2u) | (odd & 2) | ((at.y & 2) >> 1u);
    let threshold = 0.5 + ((f32(order) + 0.5) / 16.0 - 0.5) * parameters.uStrength;
    let top = clamp(floor(parameters.uLevels), 2.0, 256.0) - 1.0;
    let reduced = floor((*color).rgb * top + threshold) / top;
    *color = vec4f(clamp(reduced, vec3f(0.0), vec3f(1.0)), (*color).a);
}`,
        },
    }));
}

/**
 * Draws the picture with few colors and mixes them with a pattern of dots (`BrioDither`), as displays with little color
 * memory did. An effect for `BrioCamera3D.effects`. Put it last: what follows it makes new colors. It fits
 * `BrioCamera3D.renderScale` with `upscale: "nearest"`, which makes the dots as large as the pixels of the scene when
 * `size` is one over the scale.
 *
 * @example
 * ```ts
 * camera.renderScale = 0.25;
 * camera.upscale = "nearest";
 * camera.effects = [new BrioDither({ levels: 32, size: 4 })]; // 15-bit color
 * ```
 */
export class BrioDither extends BrioScreenEffect {
    /**
     * Creates a new `BrioDither`.
     *
     * @param options Levels of color, and strength and size of the pattern
     */
    constructor(options: BrioDitherOptions = {}) {
        super({
            shader: ditherShader(),
            parameters: {
                uLevels: options.levels ?? 32,
                uStrength: options.strength ?? 1,
                uSize: options.size ?? 1,
            },
            enabled: options.enabled,
        });
    }

    /**
     * Levels of each of the three color channels, from `2` (8 colors in all) to `256` (no change); `32` is 15-bit color.
     *
     * @default 32
     */
    public get levels(): number {
        return Number(this.parameters.uLevels);
    }
    public set levels(value: number) {
        this.parameters.uLevels = value;
    }

    /**
     * Strength of the pattern: `0` leaves plain bands of color, and `1` hides the bands best.
     *
     * @default 1
     */
    public get strength(): number {
        return Number(this.parameters.uStrength);
    }
    public set strength(value: number) {
        this.parameters.uStrength = value;
    }

    /**
     * Side of a dot of the pattern in canvas pixels.
     *
     * @default 1
     */
    public get size(): number {
        return Number(this.parameters.uSize);
    }
    public set size(value: number) {
        this.parameters.uSize = value;
    }
}
