import { BrioVec3, Vec3, Vector3 } from "../math/index";
import type { BrioObject3D } from "./BrioObject3D";
import { CSSColor } from "../tools/base_types";

/**
 * Light source models supported by `BrioLight`.
 * - `"directional"`: parallel rays (sun) travelling along `direction`, with Lambert falloff;
 * - `"ambient"`: uniform light added to every surface;
 * - `"hemisphere"`: sky `color` from above blended into `groundColor` from below by the surface normal;
 * - `"point"`: a bulb at `position` lighting every direction, fading with distance (`decay`, `range`);
 * - `"spot"`: a cone of light from `position` along `direction`, `angle` wide, with a soft edge (`penumbra`).
 */
export type BrioLightType = "directional" | "ambient" | "hemisphere" | "point" | "spot";

/**
 * Shadow settings of a directional, point or spot `BrioLight` (`light.shadow`).
 *
 * The shadow of a directional light covers a square box `size * 2` wide around the target of the camera being rendered, so
 * it follows the player; a smaller box gives sharper shadows. With `cascades`, it covers what the camera sees up to
 * `range` instead, sharper near the camera, for open worlds.
 *
 * Point and spot lights cast shadows as far as their own `range`.
 */
export interface BrioShadowOptions {
    /** Directional light without cascades: half-width of the shadowed square in world units (defaults to `15`). */
    size?: number;
    /**
     * Directional light: depth of the shadow box along the light, centered on the camera target (defaults to `60`). Point
     * and spot lights without a `range`: how far their shadows reach.
     */
    distance?: number;
    /**
     * Width and height of a shadow map in texels: `2048` by default for a directional light (each cascade has one), `1024`
     * for a spot and `512` for each of the six maps of a point light. When more than one map is in use they share a
     * texture of 4096 texels: sizes are then powers of two, and the largest are halved until all of them fit.
     */
    resolution?: number;
    /** Depth offset against shadow acne, as a part of the depth of the shadow map (defaults to `0.0008`). */
    bias?: number;
    /**
     * Offset along the surface normal against acne on slopes, in world units (defaults to `0.04`, and `0.02` for
     * point and spot lights).
     */
    normalBias?: number;
    /** How dark shadows are, from `0` (no shadow) to `1` (full), defaults to `1`. */
    strength?: number;
    /**
     * Directional light: shadow maps laid one after the other away from the camera, from `1` (the default: one box around
     * the camera target) to `4`. Each one covers a longer stretch than the one before it.
     */
    cascades?: number;
    /** Directional light with cascades: distance from the camera where its shadows end (defaults to `80`). */
    range?: number;
    /**
     * Whether the shadow follows what moves (defaults to `true`). Maps in which nothing changed are not drawn again either
     * way, except those with an object that a `BrioShader` bends, which are drawn every frame; with `false`, a map that was
     * drawn stays as it is until `light.updateShadow()`.
     */
    autoUpdate?: boolean;
}

/**
 * Configuration options for creating a `BrioLight`.
 */
export interface BrioLightOptions {
    /** Light color (sky color for `"hemisphere"`), defaults to `"#ffffff"`. */
    color?: CSSColor;
    /** Ground color of a `"hemisphere"` light (defaults to `"#444444"`). */
    groundColor?: CSSColor;
    /** Linear intensity multiplier (defaults to `1`). */
    intensity?: number;
    /**
     * Direction the rays of a `"directional"` light travel, or where a `"spot"` points (defaults to down-forward
     * `{ x: -0.4, y: -0.8, z: -0.44 }`; straight down for spots).
     */
    direction?: Vec3;
    /** World position of a `"point"` or `"spot"` light (defaults to `{ x: 0, y: 3, z: 0 }`). */
    position?: Vec3;
    /**
     * Distance where a `"point"` or `"spot"` light fades out completely (defaults to `0`: no cutoff, the light only
     * decays). A range also keeps the light off the objects beyond it, which leaves room for others: an object is
     * lit by the 8 strongest point and spot lights that reach it.
     */
    range?: number;
    /** Exponent of the distance falloff `1 / distance^decay` (defaults to `2`, physically based). */
    decay?: number;
    /** Half-angle of a `"spot"` cone in radians (defaults to `Math.PI / 6`, clamped to `(0, PI / 2]`). */
    angle?: number;
    /** Soft edge of a `"spot"` cone, from `0` (hard) to `1` (fades from the center), defaults to `0.2`. */
    penumbra?: number;
    /**
     * Whether a `"directional"`, `"point"` or `"spot"` light casts shadows (defaults to `false`). A view has shadows from
     * one directional light and from point and spot lights, as long as they need no more than 16 maps together.
     */
    castShadow?: boolean;
    /** Shadow settings of a shadow-casting light. */
    shadow?: BrioShadowOptions;
    /** Whether the light contributes to the scene (defaults to `true`). */
    enabled?: boolean;
}

/** Settings of a `BrioLight` as plain data, captured by snapshots, checkpoints and saves. */
export type BrioLightState = Readonly<Required<BrioLightOptions>>;

/** Fills the defaults of `options` and clamps the values. */
function resolveShadowOptions(
    type: BrioLightType,
    options: BrioShadowOptions = {},
): Required<BrioShadowOptions> {
    const resolution = type === "point" ? 512 : type === "spot" ? 1024 : 2048;
    const normalBias = type === "point" || type === "spot" ? 0.02 : 0.04;
    return {
        size: Math.max(0.1, options.size ?? 15),
        distance: Math.max(0.1, options.distance ?? 60),
        resolution: Math.min(4096, Math.max(256, Math.round(options.resolution ?? resolution))),
        bias: Math.max(0, options.bias ?? 0.0008),
        normalBias: Math.max(0, options.normalBias ?? normalBias),
        strength: Math.min(1, Math.max(0, options.strength ?? 1)),
        cascades: Math.min(4, Math.max(1, Math.round(options.cascades ?? 1))),
        range: Math.max(1, options.range ?? 80),
        autoUpdate: options.autoUpdate ?? true,
    };
}

/** Position and direction of the light being placed, in the space of its object and in the world. */
const local = new Float32Array(6);
const next = new Float32Array(6);

/**
 * Light source (`BrioLight`) registered in a `BrioGame` or `BrioScene` (`game.addLight()`, `scene.addLight()`,
 * or returned from `load()`), consumed by every 3D pass of that content through `RenderBackend.setLights()`.
 * Content without lights is rendered with the default environment (`BrioLight.createDefaultRig()`).
 *
 * Colors are CSS (sRGB) and converted to linear light; lighting runs in linear space on GPU backends and is
 * approximated per triangle (luminance) by the Canvas2D software rasterizer.
 *
 * @example
 * ```ts
 * const sun = new BrioLight("light_sun", "directional", { direction: { x: -1, y: -2, z: -1 }, intensity: 1.2 });
 * const sky = new BrioLight("light_sky", "hemisphere", { color: "#bcd7ff", groundColor: "#3b3226", intensity: 0.6 });
 * game.addLight(sun).addLight(sky);
 *
 * // A lantern and a stage spot
 * // (up to 64 point and spot lights per view; each object takes the 8 strongest that reach it)
 * const lantern = new BrioLight("light_lantern", "point", { position: { x: 2, y: 1.5, z: 0 }, color: "#ffb35c", intensity: 6, range: 8 });
 * const stage = new BrioLight("light_stage", "spot", { position: { x: 0, y: 5, z: 0 }, angle: 0.4, penumbra: 0.3, intensity: 30 });
 * ```
 */
export class BrioLight {
    readonly #name: string;
    readonly #type: BrioLightType;
    readonly #direction: BrioVec3;
    readonly #position: BrioVec3;
    #range: number = 0;
    #decay: number = 0;
    #angle: number = 0;
    #penumbra: number = 0;
    #castShadow: boolean;
    #shadow: Required<BrioShadowOptions>;
    #shadowRequests: number = 0;
    #color: CSSColor;
    #groundColor: CSSColor;
    #intensity: number = 0;
    #enabled: boolean;
    #version: number = 0;
    #parent: BrioObject3D | undefined;
    /** World position and direction of a light that belongs to an object, from the last `syncWorld()`. */
    #world: Float32Array | undefined;

    /**
     * Creates a new `BrioLight`.
     *
     * @param name Unique light identifier
     * @param type Light model (`"directional"`, `"ambient"`, `"hemisphere"`, `"point"` or `"spot"`)
     * @param options Optional color, intensity, direction, position, falloff, cone, shadow and enabled state
     */
    constructor(name: string, type: BrioLightType, options: BrioLightOptions = {}) {
        this.#name = name;
        this.#type = type;
        this.#color = options.color ?? "#ffffff";
        this.#groundColor = options.groundColor ?? "#444444";
        this.#intensity = Math.max(0, options.intensity ?? 1);
        this.#enabled = options.enabled ?? true;
        const d =
            options.direction ??
            (type === "spot" ? { x: 0, y: -1, z: 0 } : { x: -0.4, y: -0.8, z: -0.44 });
        this.#direction = new BrioVec3(d.x, d.y, d.z, () => {
            this.#version++;
        });
        const p = options.position ?? { x: 0, y: 3, z: 0 };
        this.#position = new BrioVec3(p.x, p.y, p.z, () => {
            this.#version++;
        });
        this.#range = Math.max(0, options.range ?? 0);
        this.#decay = Math.max(0, options.decay ?? 2);
        this.#angle = Math.min(Math.max(options.angle ?? Math.PI / 6, 1e-3), Math.PI / 2);
        this.#penumbra = Math.min(Math.max(options.penumbra ?? 0.2, 0), 1);
        this.#castShadow = options.castShadow ?? false;
        this.#shadow = resolveShadowOptions(type, options.shadow);
    }

    /** Unique identifier of the light. */
    public get name(): string {
        return this.#name;
    }

    /** Light model. */
    public get type(): BrioLightType {
        return this.#type;
    }

    /** Light color (sky color for `"hemisphere"`). */
    public get color(): CSSColor {
        return this.#color;
    }
    public set color(value: CSSColor) {
        this.#color = value;
        this.#version++;
    }

    /** Ground color of a `"hemisphere"` light. */
    public get groundColor(): CSSColor {
        return this.#groundColor;
    }
    public set groundColor(value: CSSColor) {
        this.#groundColor = value;
        this.#version++;
    }

    /** Linear intensity multiplier (`>= 0`). */
    public get intensity(): number {
        return this.#intensity;
    }
    public set intensity(value: number) {
        this.#intensity = Math.max(0, Number.isFinite(value) ? value : 0);
        this.#version++;
    }

    /** Whether the light contributes to the scene. */
    public get enabled(): boolean {
        return this.#enabled;
    }
    public set enabled(value: boolean) {
        this.#enabled = value;
        this.#version++;
    }

    /**
     * Direction the rays of a `"directional"` light travel, or the axis a `"spot"` points along (need not be
     * normalized). It turns with the object the light belongs to, if any.
     */
    public get direction(): BrioVec3 {
        return this.#direction;
    }
    public set direction(value: Vec3) {
        this.#direction.set(value.x, value.y, value.z);
    }

    /**
     * Sets `direction` so the light points from `from` toward `to` (for `"directional"` and `"spot"` lights; the
     * light's `position` is not changed).
     *
     * @param from Light position
     * @param to Target point
     */
    public pointAt(from: Vec3, to: Vec3): void {
        this.#direction.set(to.x - from.x, to.y - from.y, to.z - from.z);
    }

    /**
     * Position of a `"point"` or `"spot"` light: in the world, or from the object it belongs to. Moving it
     * (`light.position.x += 1`) updates the lighting.
     *
     * @example
     * ```ts
     * lamp.position.y = 2 + Math.sin(time) * 0.2; // a flickering lantern
     * ```
     */
    public get position(): BrioVec3 {
        return this.#position;
    }
    public set position(value: Vec3) {
        this.#position.set(value.x, value.y, value.z);
    }

    /** Distance where a point or spot light fades out completely (`0`: no cutoff); negative values become `0`. */
    public get range(): number {
        return this.#range;
    }
    public set range(value: number) {
        this.#range = Math.max(0, value);
        this.#version++;
    }

    /** Exponent of the distance falloff (`2` is physically based); negative values become `0`. */
    public get decay(): number {
        return this.#decay;
    }
    public set decay(value: number) {
        this.#decay = Math.max(0, value);
        this.#version++;
    }

    /** Half-angle of a spot cone in radians, clamped to `[0.001, PI / 2]`. */
    public get angle(): number {
        return this.#angle;
    }
    public set angle(value: number) {
        this.#angle = Math.min(Math.max(value, 1e-3), Math.PI / 2);
        this.#version++;
    }

    /** Soft edge of a spot cone (`0` hard, `1` fades from the center), clamped to `[0, 1]`. */
    public get penumbra(): number {
        return this.#penumbra;
    }
    public set penumbra(value: number) {
        this.#penumbra = Math.min(Math.max(value, 0), 1);
        this.#version++;
    }

    /**
     * Whether this `"directional"`, `"point"` or `"spot"` light casts shadows (WebGPU and WebGL2; the Canvas2D fallback
     * has none). Of the directional lights of a pass only the first one casts them, and point and spot lights do so in
     * the order they were added, up to 16 shadow maps per view: a point light takes six. Objects opt out with
     * `castShadow` / `receiveShadow`. Materials with `shading: "vertex"` show the shadows of the directional light only.
     *
     * @example
     * ```ts
     * sun.castShadow = true;
     * sun.shadow = { size: 12, resolution: 2048 };
     *
     * const torch = new BrioLight("light_torch", "spot", { range: 15, castShadow: true });
     * ```
     */
    public get castShadow(): boolean {
        return this.#castShadow;
    }
    public set castShadow(value: boolean) {
        this.#castShadow = value;
        this.#version++;
    }

    /**
     * Shadow settings (all values resolved). Assign an object to change them: the values it sets are merged into
     * the current settings and clamped, the others are kept.
     */
    public get shadow(): Readonly<Required<BrioShadowOptions>> {
        return this.#shadow;
    }
    public set shadow(value: BrioShadowOptions) {
        this.#shadow = resolveShadowOptions(this.#type, { ...this.#shadow, ...value });
        this.#version++;
    }

    /**
     * Draws the shadow of this light again in the next frame. Only a light with `shadow.autoUpdate` set to `false` needs
     * it: the shadow of any other follows what changes.
     *
     * @returns This light
     * @example
     * ```ts
     * lamp.shadow = { autoUpdate: false };
     * door.transform.rotation.y = Math.PI / 2;
     * lamp.updateShadow();
     * ```
     */
    public updateShadow(): this {
        this.#shadowRequests++;
        this.#version++;
        return this;
    }

    /**
     * Calls of `updateShadow()` so far.
     *
     * @internal
     */
    public get shadowRequests(): number {
        return this.#shadowRequests;
    }

    /**
     * Change counter, bumped whenever a setting of the light changes (color, intensity, direction, position,
     * shadow, ...), component writes to `direction` and `position` included. The lighting environment compares it
     * to decide whether the light uniforms must be rebuilt.
     *
     * @example
     * ```ts
     * const before = sun.version;
     * sun.intensity = 2;
     * console.log(sun.version > before); // true
     * ```
     */
    public get version(): number {
        return this.#version;
    }

    /** Object the light belongs to (see `BrioObject3D.addLight()`), or `undefined` for a light placed in the world. */
    public get parent(): BrioObject3D | undefined {
        return this.#parent;
    }

    /**
     * Called by `BrioObject3D.addLight()` and `removeLight()`.
     *
     * @internal
     */
    public setParent(parent: BrioObject3D | undefined): void {
        this.#parent = parent;
        this.#world = parent && new Float32Array(6);
        this.#version++;
    }

    /**
     * Follows the object the light belongs to: bumps `version` when its place in the world has changed since the last
     * call. Does nothing for a light without one.
     *
     * @internal
     */
    public syncWorld(): void {
        const world = this.#world;
        if (!this.#parent || !world) return;
        const m = this.#parent.transform.frameWorldMatrix;
        this.#position.writeTo(local, 0);
        this.#direction.writeTo(local, 3);
        let changed = false;
        for (let axis = 0; axis < 3; axis++) {
            next[axis] =
                m[axis] * local[0] + m[4 + axis] * local[1] + m[8 + axis] * local[2] + m[12 + axis];
            next[3 + axis] = m[axis] * local[3] + m[4 + axis] * local[4] + m[8 + axis] * local[5];
        }
        for (let i = 0; i < 6; i++) {
            if (world[i] === next[i]) continue;
            world[i] = next[i];
            changed = true;
        }
        if (changed) this.#version++;
    }

    /**
     * Writes the position in the world into `out`, as of the last `syncWorld()`.
     *
     * @internal
     */
    public writeWorldPosition(out: Float32Array, offset: number): void {
        const world = this.#world;
        if (!world) return this.#position.writeTo(out, offset);
        for (let i = 0; i < 3; i++) out[offset + i] = world[i];
    }

    /**
     * Writes the direction in the world into `out` (not normalized), as of the last `syncWorld()`.
     *
     * @internal
     */
    public writeWorldDirection(out: Float32Array, offset: number): void {
        const world = this.#world;
        if (!world) return this.#direction.writeTo(out, offset);
        for (let i = 0; i < 3; i++) out[offset + i] = world[3 + i];
    }

    /**
     * Copies the light with all its settings. The copy belongs to no object.
     *
     * @param name Name of the copy
     * @returns The new light
     * @example
     * ```ts
     * const left = right.clone("light_left");
     * ```
     */
    public clone(name: string = this.#name): BrioLight {
        return new BrioLight(name, this.#type, this.captureState());
    }

    /**
     * Copies the settings of the light into plain data. The object it belongs to is not part of them.
     *
     * @returns State accepted by `restoreState()` and by the constructor
     */
    public captureState(): BrioLightState {
        const { x, y, z } = this.#direction;
        const at = this.#position;
        return {
            color: this.#color,
            groundColor: this.#groundColor,
            intensity: this.#intensity,
            direction: { x, y, z },
            position: { x: at.x, y: at.y, z: at.z },
            range: this.#range,
            decay: this.#decay,
            angle: this.#angle,
            penumbra: this.#penumbra,
            castShadow: this.#castShadow,
            shadow: { ...this.#shadow },
            enabled: this.#enabled,
        };
    }

    /**
     * Restores the settings captured by `captureState()`.
     *
     * @param state State of this light, or of another one of the same type
     * @example
     * ```ts
     * const day = sun.captureState();
     * sun.intensity = 0.1;
     * sun.restoreState(day);
     * ```
     */
    public restoreState(state: BrioLightState): void {
        this.color = state.color;
        this.groundColor = state.groundColor;
        this.intensity = state.intensity;
        this.direction = state.direction;
        this.position = state.position;
        this.range = state.range;
        this.decay = state.decay;
        this.angle = state.angle;
        this.penumbra = state.penumbra;
        this.castShadow = state.castShadow;
        this.shadow = state.shadow;
        this.enabled = state.enabled;
    }

    /**
     * Creates the rig used when content has no lights: a hemisphere ambient plus one warm sun, matching the
     * engine's historic constant lighting.
     *
     * @returns New hemisphere and directional lights
     */
    public static createDefaultRig(): BrioLight[] {
        return [
            new BrioLight("light_brio_default_sky", "hemisphere", {
                color: "#c5c8ce",
                groundColor: "#8b8986",
                intensity: 1,
            }),
            new BrioLight("light_brio_default_sun", "directional", {
                color: "#e5e3de",
                intensity: 1,
                direction: Vector3.create(-0.4, -0.8, -0.44),
            }),
        ];
    }
}
