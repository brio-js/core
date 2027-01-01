/**
 * Point lights one layer can take in one view. Their data fits the 224 uniform vectors every WebGL2 fragment shader has.
 *
 * @internal
 */
export const MAX_SPRITE_LIGHTS = 16;
/** Vectors before the lights: ambient color and number of lights. @internal */
export const SPRITE_LIGHT_HEADER = 1;
/**
 * Vectors per light: canvas position (2), height in canvas pixels and blend mode; the matrix from canvas pixels to
 * ranges of the light (4); color (3) and energy, which only `"mix"` reads, since the other modes multiply the color.
 *
 * @internal
 */
export const VECTORS_PER_SPRITE_LIGHT = 3;
/** Vectors of a whole block. @internal */
export const SPRITE_LIGHT_VECTORS =
    SPRITE_LIGHT_HEADER + MAX_SPRITE_LIGHTS * VECTORS_PER_SPRITE_LIGHT;
/** Floats of a whole block. @internal */
export const SPRITE_LIGHT_FLOATS = SPRITE_LIGHT_VECTORS * 4;

/** Header of the block of sprites that no light reaches: the shaders that read it leave the colors alone. @internal */
export const UNLIT_SPRITES = Float32Array.of(1, 1, 1, -1);

/** Floats that `block` uses: the header and its lights. @internal */
export function spriteLightFloats(block: Float32Array): number {
    return (SPRITE_LIGHT_HEADER + block[3] * VECTORS_PER_SPRITE_LIGHT) * 4;
}

/** Whether both blocks hold the same lights. @internal */
export function sameSpriteLights(a: Float32Array, b: Float32Array): boolean {
    const floats = spriteLightFloats(a);
    for (let i = 0; i < floats; i++) if (a[i] !== b[i]) return false;
    return true;
}

/**
 * GLSL of the lights of a sprite: the uniform `<prefix>lights` and the function `<prefix>lightAt()`, which returns what
 * the color at a place of the canvas is multiplied with. A `normal` of zero stands for an image without a normal map.
 *
 * @internal
 * @param prefix Start of the names, so hooks of the user cannot collide with them
 */
export function spriteLightsGlsl(prefix: string): string {
    return `uniform highp vec4 ${prefix}lights[${SPRITE_LIGHT_VECTORS}];
highp vec3 ${prefix}lightAt(highp vec2 at, highp vec3 normal) {
    highp vec3 light = ${prefix}lights[0].rgb;
    int count = int(${prefix}lights[0].w);
    bool mapped = normal != vec3(0.0);
    for (int i = 0; i < count; i++) {
        highp vec4 place = ${prefix}lights[${SPRITE_LIGHT_HEADER} + i * ${VECTORS_PER_SPRITE_LIGHT}];
        highp vec4 ranges = ${prefix}lights[${SPRITE_LIGHT_HEADER + 1} + i * ${VECTORS_PER_SPRITE_LIGHT}];
        highp vec4 color = ${prefix}lights[${SPRITE_LIGHT_HEADER + 2} + i * ${VECTORS_PER_SPRITE_LIGHT}];
        highp vec2 way = place.xy - at;
        highp vec2 away = vec2(dot(ranges.xy, way), dot(ranges.zw, way));
        highp float power = max(1.0 - dot(away, away), 0.0);
        power *= power;
        if (mapped) power *= max(dot(normal, normalize(vec3(way, place.z))), 0.0);
        if (place.w < 0.5) light += color.rgb * power;
        else if (place.w < 1.5) light -= color.rgb * power;
        else light = mix(light, color.rgb, min(power * color.w, 1.0));
    }
    return max(light, vec3(0.0));
}`;
}

/**
 * WGSL twin of `spriteLightsGlsl()`.
 *
 * @internal
 * @param prefix Start of the names
 * @param group Bind group of the lights
 */
export function spriteLightsWgsl(prefix: string, group: number): string {
    return `@group(${group}) @binding(0) var<uniform> ${prefix}lights: array<vec4f, ${SPRITE_LIGHT_VECTORS}>;
fn ${prefix}lightAt(at: vec2f, normal: vec3f) -> vec3f {
    var light = ${prefix}lights[0].rgb;
    let count = i32(${prefix}lights[0].w);
    let mapped = any(normal != vec3f(0.0));
    for (var i = 0; i < count; i++) {
        let place = ${prefix}lights[${SPRITE_LIGHT_HEADER} + i * ${VECTORS_PER_SPRITE_LIGHT}];
        let ranges = ${prefix}lights[${SPRITE_LIGHT_HEADER + 1} + i * ${VECTORS_PER_SPRITE_LIGHT}];
        let color = ${prefix}lights[${SPRITE_LIGHT_HEADER + 2} + i * ${VECTORS_PER_SPRITE_LIGHT}];
        let way = place.xy - at;
        let away = vec2f(dot(ranges.xy, way), dot(ranges.zw, way));
        var power = max(1.0 - dot(away, away), 0.0);
        power *= power;
        if (mapped) { power *= max(dot(normal, normalize(vec3f(way, place.z))), 0.0); }
        if (place.w < 0.5) { light += color.rgb * power; }
        else if (place.w < 1.5) { light -= color.rgb * power; }
        else { light = mix(light, color.rgb, min(power * color.w, 1.0)); }
    }
    return max(light, vec3f(0.0));
}`;
}
