import type { CSSColor } from "../../tools/base_types";
import { BrioShader } from "../../assets/BrioShader";
import { BrioScreenEffect } from "./BrioScreenEffect";

/** Options of a `BrioVignette`. */
export interface BrioVignetteOptions {
    /** How much of `color` the corners get (see `BrioVignette.strength`). */
    strength?: number;
    /** Distance from the center where it starts (see `BrioVignette.start`). */
    start?: number;
    /** CSS color of the corners (defaults to black). */
    color?: CSSColor;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

let shader: BrioShader | undefined;

/** One shader for every vignette, made with the first one. */
function vignetteShader(): BrioShader {
    return (shader ??= new BrioShader("shd_vignette", {
        domain: "screen",
        glsl: {
            fragment: `uniform float uStrength;
uniform float uStart;
uniform vec3 uColor;
void fragment(inout vec4 color) {
    // 0 at the center of the picture and 1 at its corners
    float edge = length(UV * 2.0 - 1.0) * 0.70710678;
    color.rgb = mix(color.rgb, uColor, smoothstep(min(uStart, 0.999), 1.0, edge) * uStrength);
}`,
        },
        wgsl: {
            fragment: `struct BrioParameters { uStrength: f32, uStart: f32, uColor: vec3f };
fn fragment(color: ptr<function, vec4f>) {
    let edge = length(UV * 2.0 - 1.0) * 0.70710678;
    let amount = smoothstep(min(parameters.uStart, 0.999), 1.0, edge) * parameters.uStrength;
    *color = vec4f(mix((*color).rgb, parameters.uColor, amount), (*color).a);
}`,
        },
    }));
}

/**
 * Darkens the picture toward its corners (`BrioVignette`), or tints them with another color: red when the player is hurt,
 * for example. An effect for `BrioCamera3D.effects`.
 *
 * @example
 * ```ts
 * const hurt = new BrioVignette({ color: "#b00020", strength: 0 });
 * camera.effects = [hurt];
 * hurt.strength = 0.8; // on a hit
 * game.tween(hurt, { strength: 0 }, 0.4);
 * ```
 */
export class BrioVignette extends BrioScreenEffect {
    #color: CSSColor;

    /**
     * Creates a new `BrioVignette`.
     *
     * @param options Strength, start and color
     */
    constructor(options: BrioVignetteOptions = {}) {
        super({
            shader: vignetteShader(),
            parameters: {
                uStrength: options.strength ?? 0.5,
                uStart: options.start ?? 0.4,
                uColor: options.color ?? "#000000",
            },
            enabled: options.enabled,
        });
        this.#color = options.color ?? "#000000";
    }

    /**
     * How much of `color` the corners get, from `0` to `1`.
     *
     * @default 0.5
     */
    public get strength(): number {
        return Number(this.parameters.uStrength);
    }
    public set strength(value: number) {
        this.parameters.uStrength = value;
    }

    /**
     * Distance from the center where the vignette starts: `0` is the center and `1` the corners.
     *
     * @default 0.4
     */
    public get start(): number {
        return Number(this.parameters.uStart);
    }
    public set start(value: number) {
        this.parameters.uStart = value;
    }

    /**
     * CSS color of the corners.
     *
     * @default "#000000"
     */
    public get color(): CSSColor {
        return this.#color;
    }
    public set color(value: CSSColor) {
        this.#color = value;
        this.parameters.uColor = value;
    }
}
