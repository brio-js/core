import { BrioShader } from "../../assets/BrioShader";
import { BrioScreenEffect } from "./BrioScreenEffect";

/** Options of a `BrioFXAA`. */
export interface BrioFXAAOptions {
    /** How much detail of one pixel is softened (see `BrioFXAA.softness`). */
    softness?: number;
    /** Whether the effect is drawn (defaults to `true`). */
    enabled?: boolean;
}

/** Pixels per step of the walk along an edge: short ones where most edges end, then longer ones, 28 pixels in all. */
const STEPS = [1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4];
/** Least contrast of an edge, as a part of the brightest pixel around and as a level, which spares dark noise. */
const CONTRAST = "0.125";
const DARKEST = "0.04";

/**
 * The pass in GLSL. Original code after the description in "FXAA" (Timothy Lottes, NVIDIA white paper, 2009): find a
 * pixel on an edge by its contrast, walk along the edge to both ends, and read the picture shifted toward the other side
 * by how close the nearer end is.
 */
const GLSL = `uniform float uSoftness;
float luma(vec2 at) {
    vec4 color = sampleScreen(at);
    return dot(color.rgb, vec3(0.299, 0.587, 0.114)) * color.a;
}
void fragment(inout vec4 color) {
    vec2 pixel = 1.0 / RESOLUTION;
    float middle = luma(UV);
    float up = luma(UV - vec2(0.0, pixel.y));
    float down = luma(UV + vec2(0.0, pixel.y));
    float left = luma(UV - vec2(pixel.x, 0.0));
    float right = luma(UV + vec2(pixel.x, 0.0));
    float brightest = max(middle, max(max(up, down), max(left, right)));
    float contrast = brightest - min(middle, min(min(up, down), min(left, right)));
    if (contrast < max(${DARKEST}, brightest * ${CONTRAST})) return;
    float upLeft = luma(UV - pixel);
    float downRight = luma(UV + pixel);
    float upRight = luma(UV + vec2(pixel.x, -pixel.y));
    float downLeft = luma(UV + vec2(-pixel.x, pixel.y));
    // How much the pixel differs from the ones around it: a dot or a thin line has no edge to walk along
    float around = ((up + down + left + right) * 2.0 + upLeft + upRight + downLeft + downRight) / 12.0;
    float detail = smoothstep(0.0, 1.0, clamp(abs(around - middle) / contrast, 0.0, 1.0));
    float shift = detail * detail * uSoftness;
    // The edge is horizontal when the picture changes more from row to row than from column to column
    float rows = abs(upLeft + downLeft - 2.0 * left) + 2.0 * abs(up + down - 2.0 * middle)
        + abs(upRight + downRight - 2.0 * right);
    float columns = abs(upLeft + upRight - 2.0 * up) + 2.0 * abs(left + right - 2.0 * middle)
        + abs(downLeft + downRight - 2.0 * down);
    bool horizontal = rows >= columns;
    float before = horizontal ? up : left;
    float after = horizontal ? down : right;
    bool backwards = abs(before - middle) >= abs(after - middle);
    vec2 across = horizontal ? vec2(0.0, pixel.y) : vec2(pixel.x, 0.0);
    if (backwards) across = -across;
    vec2 along = horizontal ? vec2(pixel.x, 0.0) : vec2(0.0, pixel.y);
    float other = backwards ? before : after;
    // Read between the two sides, the edge keeps their mean until it ends
    float mean = 0.5 * (middle + other);
    float limit = 0.25 * abs(middle - other);
    vec2 start = UV + across * 0.5;
    float steps[${STEPS.length}] = float[${STEPS.length}](${STEPS.map((step) => step.toFixed(1)).join(", ")});
    float ends[2] = float[2](0.0, 0.0);
    float changes[2] = float[2](0.0, 0.0);
    for (int side = 0; side < 2; side++) {
        vec2 direction = side == 0 ? -along : along;
        for (int i = 0; i < ${STEPS.length}; i++) {
            ends[side] += steps[i];
            changes[side] = luma(start + direction * ends[side]) - mean;
            if (abs(changes[side]) >= limit) break;
        }
    }
    int nearer = ends[0] < ends[1] ? 0 : 1;
    // Only the pixels on the inner side of the step that ends the edge move
    if ((changes[nearer] < 0.0) != (middle < mean)) {
        shift = max(shift, 0.5 - ends[nearer] / (ends[0] + ends[1]));
    }
    color = sampleScreen(UV + across * shift);
}`;

/** The same pass in WGSL. */
const WGSL = `struct BrioParameters { uSoftness: f32 };
fn luma(at: vec2f) -> f32 {
    let color = sampleScreen(at);
    return dot(color.rgb, vec3f(0.299, 0.587, 0.114)) * color.a;
}
fn fragment(color: ptr<function, vec4f>) {
    let pixel = 1.0 / RESOLUTION;
    let middle = luma(UV);
    let up = luma(UV - vec2f(0.0, pixel.y));
    let down = luma(UV + vec2f(0.0, pixel.y));
    let left = luma(UV - vec2f(pixel.x, 0.0));
    let right = luma(UV + vec2f(pixel.x, 0.0));
    let brightest = max(middle, max(max(up, down), max(left, right)));
    let contrast = brightest - min(middle, min(min(up, down), min(left, right)));
    if (contrast < max(${DARKEST}, brightest * ${CONTRAST})) { return; }
    let upLeft = luma(UV - pixel);
    let downRight = luma(UV + pixel);
    let upRight = luma(UV + vec2f(pixel.x, -pixel.y));
    let downLeft = luma(UV + vec2f(-pixel.x, pixel.y));
    let around = ((up + down + left + right) * 2.0 + upLeft + upRight + downLeft + downRight) / 12.0;
    let detail = smoothstep(0.0, 1.0, clamp(abs(around - middle) / contrast, 0.0, 1.0));
    var shift = detail * detail * parameters.uSoftness;
    let rows = abs(upLeft + downLeft - 2.0 * left) + 2.0 * abs(up + down - 2.0 * middle)
        + abs(upRight + downRight - 2.0 * right);
    let columns = abs(upLeft + upRight - 2.0 * up) + 2.0 * abs(left + right - 2.0 * middle)
        + abs(downLeft + downRight - 2.0 * down);
    let horizontal = rows >= columns;
    let before = select(left, up, horizontal);
    let after = select(right, down, horizontal);
    let backwards = abs(before - middle) >= abs(after - middle);
    let across = select(vec2f(pixel.x, 0.0), vec2f(0.0, pixel.y), horizontal) * select(1.0, -1.0, backwards);
    let along = select(vec2f(0.0, pixel.y), vec2f(pixel.x, 0.0), horizontal);
    let other = select(after, before, backwards);
    let mean = 0.5 * (middle + other);
    let limit = 0.25 * abs(middle - other);
    let start = UV + across * 0.5;
    var steps = array<f32, ${STEPS.length}>(${STEPS.map((step) => step.toFixed(1)).join(", ")});
    var ends = vec2f(0.0);
    var changes = vec2f(0.0);
    for (var side = 0; side < 2; side++) {
        let direction = along * select(1.0, -1.0, side == 0);
        for (var i = 0; i < ${STEPS.length}; i++) {
            ends[side] += steps[i];
            changes[side] = luma(start + direction * ends[side]) - mean;
            if (abs(changes[side]) >= limit) { break; }
        }
    }
    let nearer = select(1, 0, ends.x < ends.y);
    if ((changes[nearer] < 0.0) != (middle < mean)) {
        shift = max(shift, 0.5 - ends[nearer] / (ends.x + ends.y));
    }
    *color = sampleScreen(UV + across * shift);
}`;

let shader: BrioShader | undefined;

/** One shader for every `BrioFXAA`, made with the first one. */
function fxaaShader(): BrioShader {
    return (shader ??= new BrioShader("shd_fxaa", {
        domain: "screen",
        glsl: { fragment: GLSL },
        wgsl: { fragment: WGSL },
    }));
}

/**
 * Smooths jagged edges in the finished picture (`BrioFXAA`, fast approximate anti-aliasing): one pass whose cost does not
 * depend on the scene. `antialias: "fxaa"` in the game configuration puts it on every 3D camera; as an effect for
 * `BrioCamera3D.effects`, it smooths one.
 *
 * Unlike the default `"msaa"`, it also smooths edges inside textures and highlights, needs less memory, and softens fine
 * detail a little.
 *
 * @example
 * ```ts
 * const game = new BrioGame({ width: 1280, height: 720, antialias: "none" });
 * camera.effects = [new BrioFXAA({ softness: 0.5 })];
 * ```
 */
export class BrioFXAA extends BrioScreenEffect {
    /**
     * Creates a new `BrioFXAA`.
     *
     * @param options Softness
     */
    constructor(options: BrioFXAAOptions = {}) {
        super({
            shader: fxaaShader(),
            parameters: { uSoftness: options.softness ?? 0.75 },
            stage: "picture",
            enabled: options.enabled,
        });
    }

    /**
     * How much dots and lines of one pixel are softened: from `0`, which smooths long edges only, to `1`.
     *
     * @default 0.75
     */
    public get softness(): number {
        return Number(this.parameters.uSoftness);
    }
    public set softness(value: number) {
        this.parameters.uSoftness = value;
    }
}
