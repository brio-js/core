import { BrioShader } from "../../assets/BrioShader";
import type { BrioTexture } from "../../assets/BrioTexture";
import { BrioScreenEffect } from "./BrioScreenEffect";

/** Options of a `BrioColorGrading`. */
export interface BrioColorGradingOptions {
    /** Lookup table (see `BrioColorGrading`). */
    image: BrioTexture;
    /** How much of the graded color is used (see `BrioColorGrading.strength`). */
    strength?: number;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

let shader: BrioShader | undefined;

/** One shader for every color grading, made with the first one. */
function gradingShader(): BrioShader {
    return (shader ??= new BrioShader("shd_color_grading", {
        domain: "screen",
        glsl: {
            fragment: `uniform float uStrength;
void fragment(inout vec4 color) {
    // The image is a row of square tiles: red grows along a tile, green down it, and blue from tile to tile
    float size = IMAGE_SIZE.y;
    vec3 at = clamp(color.rgb, 0.0, 1.0) * (size - 1.0);
    float tile = min(floor(at.b), size - 2.0);
    vec2 inTile = at.rg + 0.5;
    vec3 low = sampleImage(vec2(inTile.x + tile * size, inTile.y) / IMAGE_SIZE).rgb;
    vec3 high = sampleImage(vec2(inTile.x + (tile + 1.0) * size, inTile.y) / IMAGE_SIZE).rgb;
    color.rgb = mix(color.rgb, mix(low, high, at.b - tile), uStrength);
}`,
        },
        wgsl: {
            fragment: `struct BrioParameters { uStrength: f32 };
fn fragment(color: ptr<function, vec4f>) {
    let size = IMAGE_SIZE.y;
    let at = clamp((*color).rgb, vec3f(0.0), vec3f(1.0)) * (size - 1.0);
    let tile = min(floor(at.b), size - 2.0);
    let inTile = at.rg + 0.5;
    let low = sampleImage(vec2f(inTile.x + tile * size, inTile.y) / IMAGE_SIZE).rgb;
    let high = sampleImage(vec2f(inTile.x + (tile + 1.0) * size, inTile.y) / IMAGE_SIZE).rgb;
    *color = vec4f(mix((*color).rgb, mix(low, high, at.b - tile), parameters.uStrength), (*color).a);
}`,
        },
    }));
}

/**
 * Recolors the picture with a lookup table (`BrioColorGrading`): a night blue, a faded film, a sick green. An effect for
 * `BrioCamera3D.effects`.
 *
 * The table is an image of `n * n` by `n` pixels, such as 256 x 16 or 1024 x 32: a row of `n` tiles where red grows to
 * the right of a tile, green grows down it, and blue grows from tile to tile. To make one, take the table that changes
 * nothing, put it beside a screenshot in an image editor, adjust both together, and save the table as a PNG (a JPEG
 * changes its colors).
 *
 * @example
 * ```ts
 * const night = new BrioTexture("./luts/night.png"); // 256 x 16
 * await night.decode();
 * camera.effects = [new BrioColorGrading({ image: night, strength: 0.8 })];
 * ```
 */
export class BrioColorGrading extends BrioScreenEffect {
    /**
     * Creates a new `BrioColorGrading`.
     *
     * @param options Lookup table and strength
     */
    constructor(options: BrioColorGradingOptions) {
        super({
            shader: gradingShader(),
            parameters: { uStrength: options.strength ?? 1 },
            image: options.image,
            enabled: options.enabled,
        });
    }

    /**
     * How much of the graded color is used: from `0`, none, to `1`, all.
     *
     * @default 1
     */
    public get strength(): number {
        return Number(this.parameters.uStrength);
    }
    public set strength(value: number) {
        this.parameters.uStrength = value;
    }
}
