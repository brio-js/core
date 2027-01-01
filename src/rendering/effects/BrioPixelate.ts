import { BrioShader } from "../../assets/BrioShader";
import { BrioScreenEffect } from "./BrioScreenEffect";

/** Options of a `BrioPixelate`. */
export interface BrioPixelateOptions {
    /** Side of a block in canvas pixels (see `BrioPixelate.size`). */
    size?: number;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

let shader: BrioShader | undefined;

/** One shader for every `BrioPixelate`, made with the first one. */
function pixelateShader(): BrioShader {
    return (shader ??= new BrioShader("shd_pixelate", {
        domain: "screen",
        glsl: {
            fragment: `uniform float uSize;
void fragment(inout vec4 color) {
    float size = max(uSize, 1.0);
    color = sampleScreen((floor(UV * RESOLUTION / size) + 0.5) * size / RESOLUTION);
}`,
        },
        wgsl: {
            fragment: `struct BrioParameters { uSize: f32 };
fn fragment(color: ptr<function, vec4f>) {
    let size = max(parameters.uSize, 1.0);
    *color = sampleScreen((floor(UV * RESOLUTION / size) + 0.5) * size / RESOLUTION);
}`,
        },
    }));
}

/**
 * Turns the picture into square blocks (`BrioPixelate`), for a transition or a hidden part of a replay. An effect for
 * `BrioCamera3D.effects`. The scene is still drawn at full resolution: for a low-resolution look that also costs less, use
 * `BrioCamera3D.renderScale` with `upscale: "nearest"`.
 *
 * @example
 * ```ts
 * const blocks = new BrioPixelate({ size: 1 });
 * camera.effects = [blocks];
 * game.tween(blocks, { size: 32 }, 0.5);
 * ```
 */
export class BrioPixelate extends BrioScreenEffect {
    /**
     * Creates a new `BrioPixelate`.
     *
     * @param options Size of the blocks
     */
    constructor(options: BrioPixelateOptions = {}) {
        super({
            shader: pixelateShader(),
            parameters: { uSize: options.size ?? 4 },
            enabled: options.enabled,
        });
    }

    /**
     * Side of a block in canvas pixels; `1` changes nothing.
     *
     * @default 4
     */
    public get size(): number {
        return Number(this.parameters.uSize);
    }
    public set size(value: number) {
        this.parameters.uSize = value;
    }
}
