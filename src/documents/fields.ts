import { BrioEnvironment } from "../assets/BrioEnvironment";
import { BrioLOD } from "../assets/BrioLOD";
import type { BrioMaterial } from "../assets/BrioMaterial";
import type { BrioCamera2D } from "../cameras/BrioCamera2D";
import type { BrioCamera3D } from "../cameras/BrioCamera3D";
import type { BrioLayer } from "../core/BrioLayer";
import { BrioViewport } from "../core/BrioViewport";
import type { Vec2 } from "../math/vec2";
import type { Vec3 } from "../math/vec3";
import type { BrioLight } from "../objects/BrioLight";
import type { BrioLight2D } from "../objects/BrioLight2D";
import type { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioObject3D } from "../objects/BrioObject3D";
import type { BrioText } from "../objects/BrioText";
import { BrioRigidBody } from "../physics/BrioRigidBody";
import type { CSSColor } from "../tools/base_types";
import type { JsonSchema } from "./jsonSchema";
import type {
    BrioBodyDocument,
    BrioCamera2DDocument,
    BrioCamera3DDocument,
    BrioLayerDocument,
    BrioLight2DDocument,
    BrioLightDocument,
    BrioMaterialDocument,
    BrioObject2DDocument,
    BrioObject2DFields,
    BrioObject3DDocument,
    BrioTextDocument,
    BrioViewportDocument,
} from "./types";

/** One property of an entry of a document: what it can hold, and how it is read from and written to the live object. */
export interface Field<T, V> {
    readonly schema: JsonSchema;
    /**
     * For a group of settings that can be given in part: what the ones left out are, or `"object"` for what the object
     * has when it is made.
     */
    readonly rest?: Readonly<Partial<V>> | "object";
    /** Whether an entry cannot be without it. */
    readonly required?: boolean;
    /** Whether the code that makes the object takes care of it, such as its name. */
    readonly structural?: boolean;
    get(target: T): V | undefined;
    /** `undefined` takes the value away, for the properties that can be without one. */
    set(target: T, value: V | undefined): void;
}

/** The properties of one kind of entry, in the order they are written. */
export type Fields<T, D> = {
    readonly [K in keyof D]-?: Field<T, NonNullable<D[K]>>;
};

// #region --> SCHEMAS

export const text: JsonSchema = { type: "string", maxLength: 65536 };
export const name: JsonSchema = { type: "string", minLength: 1, maxLength: 256 };
/** A name that may be empty, for none. */
const reference: JsonSchema = { type: "string", maxLength: 256 };
export const url: JsonSchema = { type: "string", minLength: 1, maxLength: 4096 };
export const color: JsonSchema = {
    type: "string",
    minLength: 1,
    maxLength: 128,
    description: "CSS color",
};
export const number: JsonSchema = { type: "number" };
export const positive: JsonSchema = { type: "number", exclusiveMinimum: 0 };
export const atLeastZero: JsonSchema = { type: "number", minimum: 0 };
export const unit: JsonSchema = { type: "number", minimum: 0, maximum: 1 };
export const count: JsonSchema = { type: "integer", minimum: 1, maximum: 4096 };
/** Bit flags, written as a signed or an unsigned number. */
const bits: JsonSchema = { type: "integer", minimum: -2147483648, maximum: 4294967295 };
export const flag: JsonSchema = { type: "boolean" };
export const vec2: JsonSchema = { $ref: "#/$defs/vec2" };
export const vec3: JsonSchema = { $ref: "#/$defs/vec3" };
export const choice = (...values: string[]): JsonSchema => ({ enum: values });
/** An object that knows only these properties. */
export const record = (
    properties: Record<string, JsonSchema>,
    required: readonly string[] = [],
): JsonSchema => ({ type: "object", properties, required, additionalProperties: false });
export const shading = choice("unlit", "flat", "lambert", "standard", "toon", "vertex");

// #endregion

const plain2 = ({ x, y }: Vec2): Vec2 => ({ x, y });
const plain3 = ({ x, y, z }: Vec3): Vec3 => ({ x, y, z });

/** A property that the live object has under the same name, and that always has a value. */
function same<T, K extends keyof T>(key: K, schema: JsonSchema): Field<T, T[K] & {}> {
    return {
        schema,
        get: (target) => target[key] ?? undefined,
        set(target, value) {
            if (value !== undefined) target[key] = value;
        },
    };
}

/** Like `same()`, for a property that can be `undefined`. */
function optional<T, K extends keyof T>(key: K, schema: JsonSchema): Field<T, T[K] & {}> {
    return {
        schema,
        get: (target) => target[key] ?? undefined,
        set(target, value) {
            target[key] = value as T[K];
        },
    };
}

/** Like `same()`, for an object whose type is not known where the field is made. */
function own<K extends string, V>(key: K, schema: JsonSchema): Field<Record<K, V>, V> {
    return same<Record<K, V>, K>(key, schema) as Field<Record<K, V>, V>;
}

/** A color, which the live object holds as a CSS color type. */
function colored<K extends string>(key: K): Field<Record<K, CSSColor>, string> {
    return {
        schema: color,
        get: (target) => target[key],
        set(target, value) {
            if (value !== undefined) target[key] = value as CSSColor;
        },
    };
}

/** A vector, copied on the way in and out. */
function vector2<K extends string>(key: K): Field<Record<K, Vec2>, Vec2> {
    return {
        schema: vec2,
        get: (target) => plain2(target[key]),
        set(target, value) {
            if (value) target[key] = plain2(value);
        },
    };
}

/** A vector, copied on the way in and out. */
function vector3<K extends string>(key: K): Field<Record<K, Vec3>, Vec3> {
    return {
        schema: vec3,
        get: (target) => plain3(target[key]),
        set(target, value) {
            if (value) target[key] = plain3(value);
        },
    };
}

/** A property of `object.transform`. */
function placed<T extends { transform: X }, X, V>(field: Field<X, V>): Field<T, V> {
    return {
        schema: field.schema,
        get: (target) => field.get(target.transform),
        set: (target, value) => field.set(target.transform, value),
    };
}

/** A property that other code handles: the name, and what makes another object. */
const handled = <V>(schema: JsonSchema): Field<unknown, V> => ({
    schema,
    structural: true,
    get: () => undefined,
    set() {},
});

const viewport: Field<{ viewport: BrioViewport }, BrioViewportDocument> = {
    schema: record({ x: number, y: number, width: number, height: number }, [
        "x",
        "y",
        "width",
        "height",
    ]),
    get({ viewport: { x, y, width, height } }) {
        return { x, y, width, height };
    },
    set(target, value) {
        if (value) {
            target.viewport = new BrioViewport(value.x, value.y, value.width, value.height);
        }
    },
};

/** What the entries of a document can refer to. */
export interface References {
    object2D(name: string): BrioObject2D | undefined;
    environment(name: string): BrioEnvironment | undefined;
}

export const layerFields: Fields<BrioLayer, BrioLayerDocument> = {
    name: handled(name),
    order: { ...same<BrioLayer, "order">("order", number), required: true },
    policy: same("policy", choice("static", "parallax", "dynamic", "ui")),
    scrollFactor: vector2("scrollFactor"),
    scale: vector2("scale"),
    scaleOrigin: vector2("scaleOrigin"),
    zoomFactor: same("zoomFactor", number),
    filter: optional("filter", choice("smooth", "pixelated")),
    visible: same("visible", flag),
    ySort: same("ySort", flag),
    lightMask: same("lightMask", bits),
};

export const camera2DFields = (
    refs: References,
): Fields<BrioCamera2D, Omit<BrioCamera2DDocument, "type">> => ({
    name: handled(name),
    position: vector2("position"),
    size: vector2("size"),
    zoom: same("zoom", positive),
    rotation: same("rotation", number),
    pixelSnap: same("pixelSnap", flag),
    viewport,
    bounds: {
        schema: record({ minX: number, minY: number, maxX: number, maxY: number }, [
            "minX",
            "minY",
            "maxX",
            "maxY",
        ]),
        get: (camera) => camera.bounds && { ...camera.bounds },
        set(camera, value) {
            if (value) camera.setBounds(value.minX, value.minY, value.maxX, value.maxY);
            else camera.clearBounds();
        },
    },
    follow: {
        schema: record(
            { target: name, lerp: { type: "number", minimum: 0.001, maximum: 1 }, deadzone: vec2 },
            ["target"],
        ),
        rest: { lerp: 1, deadzone: { x: 0, y: 0 } },
        get: ({ target, followLerp, deadzone }) =>
            target && { target: target.name, lerp: followLerp, deadzone: plain2(deadzone) },
        set(camera, value) {
            camera.follow(value && refs.object2D(value.target), value?.lerp, value?.deadzone);
        },
    },
});

const environment = (
    key: "environment" | "sky",
    refs: References,
): Field<BrioCamera3D, string> => ({
    schema: name,
    get: (camera) => camera[key]?.name,
    set(camera, value) {
        camera[key] = value === undefined ? undefined : refs.environment(value);
    },
});

export const camera3DFields = (
    refs: References,
): Fields<BrioCamera3D, Omit<BrioCamera3DDocument, "type">> => ({
    name: handled(name),
    projection: same("projection", choice("perspective", "orthographic")),
    position: vector3("position"),
    target: vector3("target"),
    up: vector3("up"),
    fov: same("fov", positive),
    near: same("near", number),
    far: same("far", positive),
    orthoSize: same("orthoSize", positive),
    viewport,
    clearColor: optional("clearColor", color),
    toneMapping: same("toneMapping", choice("none", "reinhard", "aces", "agx", "neutral")),
    exposure: same("exposure", atLeastZero),
    fog: {
        schema: record(
            {
                mode: choice("linear", "exponential", "exponential2"),
                color,
                near: number,
                far: number,
                density: atLeastZero,
            },
            ["mode"],
        ),
        get: (camera) => camera.fog && { ...camera.fog },
        set(camera, value) {
            camera.fog = value && { ...value };
        },
    },
    environment: environment("environment", refs),
    environmentIntensity: same("environmentIntensity", atLeastZero),
    sky: environment("sky", refs),
    cullingMask: same("cullingMask", bits),
    renderScale: same("renderScale", positive),
    upscale: optional("upscale", choice("linear", "nearest")),
    sector: same("sector", reference),
});

export const lightFields: Fields<BrioLight, Omit<BrioLightDocument, "type">> = {
    name: handled(name),
    color: colored("color"),
    groundColor: colored("groundColor"),
    intensity: same("intensity", atLeastZero),
    direction: vector3("direction"),
    position: vector3("position"),
    range: same("range", atLeastZero),
    decay: same("decay", atLeastZero),
    angle: same("angle", positive),
    penumbra: same("penumbra", unit),
    castShadow: same("castShadow", flag),
    shadow: {
        schema: record({
            size: positive,
            distance: positive,
            resolution: count,
            bias: number,
            normalBias: number,
            strength: unit,
            cascades: { type: "integer", minimum: 1, maximum: 4 },
            range: atLeastZero,
            autoUpdate: flag,
        }),
        rest: "object",
        get: (light) => ({ ...light.shadow }),
        set(light, value) {
            if (value) light.shadow = value;
        },
    },
    enabled: same("enabled", flag),
};

/** Settings of a body that a document leaves out. */
const BODY_DEFAULTS: Required<BrioBodyDocument> = {
    mass: 1,
    gravity: { x: 0, y: 0, z: 0 },
    friction: 0,
    restitution: 0,
    isStatic: false,
};

const body: Field<BrioObject2D | BrioObject3D, BrioBodyDocument> = {
    schema: record({
        mass: positive,
        gravity: vec3,
        friction: unit,
        restitution: unit,
        isStatic: flag,
    }),
    rest: BODY_DEFAULTS,
    get({ body: live }) {
        if (!live) return undefined;
        const { mass, gravity, friction, restitution, isStatic } = live;
        return { mass, gravity: plain3(gravity), friction, restitution, isStatic };
    },
    set(target, value) {
        // The settings of a body that moves change in place, so that it keeps its velocity
        if (!value) target.body = undefined;
        else if (!target.body) target.body = new BrioRigidBody(value);
        else {
            const { gravity, ...settings } = { ...BODY_DEFAULTS, ...value };
            Object.assign(target.body, settings);
            Object.assign(target.body.gravity, gravity);
        }
    },
};

const shared2D: Fields<BrioObject2D, BrioObject2DFields> = {
    name: handled(name),
    layer: handled(name),
    parent: handled(name),
    position: placed(vector2("position")),
    rotation: placed(own("rotation", number)),
    scale: placed(vector2("scale")),
    skew: placed(vector2("skew")),
    pivot: placed(vector2("pivot")),
    opacity: placed(own("opacity", unit)),
    visible: placed(own("visibility", flag)),
    depth: placed(own("depth", number)),
    ySortOffset: same("ySortOffset", number),
    tag: same("tag", reference),
    collision: {
        schema: record(
            {
                shape: choice("square", "circle", "rectangle"),
                colliderType: choice("solid", "trigger"),
                pos: vec2,
                size: vec2,
                enabled: flag,
                groups: bits,
                oneWay: flag,
            },
            ["shape", "colliderType", "pos", "size"],
        ),
        rest: { enabled: true },
        get({ collision }) {
            if (!collision) return undefined;
            const { shape, colliderType, pos, size, enabled, groups, oneWay } = collision;
            return {
                shape,
                colliderType,
                pos: plain2(pos),
                size: plain2(size),
                enabled,
                ...(groups !== undefined && { groups }),
                ...(oneWay !== undefined && { oneWay }),
            };
        },
        set(target, value) {
            target.collision = value && {
                ...value,
                pos: plain2(value.pos),
                size: plain2(value.size),
                enabled: value.enabled ?? true,
            };
        },
    },
    body,
};

export const object2DFields: Fields<BrioObject2D, Omit<BrioObject2DDocument, "type">> = {
    ...shared2D,
    sprite: same("sprite", reference),
    size: placed(vector2("size")),
    flip: {
        schema: record({ x: flag, y: flag }, ["x", "y"]),
        get: ({ transform: { flip } }) => ({ x: flip.x, y: flip.y }),
        set(target, value) {
            if (value) target.transform.flip = { ...value };
        },
    },
    material: same("material", reference),
    tint: same("tint", color),
    blendMode: same("blendMode", choice("normal", "additive")),
    meshSprite: optional(
        "meshSprite",
        record({ columns: count, rows: count }, ["columns", "rows"]),
    ),
};

export const textFields: Fields<BrioText, Omit<BrioTextDocument, "type">> = {
    ...shared2D,
    text: {
        schema: record({
            value: text,
            size: positive,
            font: name,
            weight: {
                enum: ["normal", "bold", 100, 200, 300, 400, 500, 600, 700, 800, 900],
            },
            style: choice("normal", "italic"),
            align: choice("left", "center", "right"),
            lineHeight: positive,
            maxWidth: atLeastZero,
            color,
            strokeColor: color,
            strokeWidth: atLeastZero,
        }),
        rest: "object",
        get: (target) => ({
            value: target.text,
            size: target.size,
            font: target.font,
            weight: target.weight,
            style: target.style,
            align: target.align,
            lineHeight: target.lineHeight,
            maxWidth: target.maxWidth,
            color: target.color,
            strokeColor: target.strokeColor,
            strokeWidth: target.strokeWidth,
        }),
        set(target, value) {
            if (!value) return;
            const { value: shown, color: fill, strokeColor, ...rest } = value;
            Object.assign(target, rest);
            if (fill !== undefined) target.color = fill as CSSColor;
            if (strokeColor !== undefined) target.strokeColor = strokeColor as CSSColor;
            if (shown !== undefined) target.text = shown;
        },
    },
};

export const light2DFields: Fields<BrioLight2D, Omit<BrioLight2DDocument, "type">> = {
    ...shared2D,
    light: {
        schema: record({
            type: choice("point", "global"),
            color,
            energy: atLeastZero,
            range: atLeastZero,
            height: number,
            layerMask: bits,
            blend: choice("add", "sub", "mix"),
        }),
        rest: "object",
        get: ({ type, color: tint, energy, range, height, layerMask, blend }) => ({
            type,
            color: tint,
            energy,
            range,
            height,
            layerMask,
            blend,
        }),
        set(target, value) {
            if (!value) return;
            const { type: _, ...rest } = value;
            Object.assign(target, rest);
        },
    },
};

export const object3DFields: Fields<
    BrioObject3D,
    Omit<BrioObject3DDocument, "type" | "lights" | "children">
> = {
    name: handled(name),
    model: handled(name),
    mesh: same("mesh", reference),
    material: same("material", reference),
    position: placed(vector3("position")),
    rotation: placed(vector3("rotation")),
    scale: placed(vector3("scale")),
    opacity: placed(own("opacity", unit)),
    visible: placed(own("visibility", flag)),
    castShadow: same("castShadow", flag),
    receiveShadow: same("receiveShadow", flag),
    cullDistance: same("cullDistance", atLeastZero),
    renderLayers: same("renderLayers", bits),
    sector: same("sector", reference),
    tag: same("tag", reference),
    lod: {
        schema: {
            type: "array",
            minItems: 1,
            maxItems: 8,
            items: record({ mesh: name, material: name, screenSize: atLeastZero }, [
                "mesh",
                "screenSize",
            ]),
        },
        get: ({ lod }) => lod?.levels.map((level) => ({ ...level })),
        set(target, value) {
            target.lod = value && new BrioLOD(value);
        },
    },
    collision: {
        schema: record(
            {
                shape: choice("box", "sphere", "capsule"),
                colliderType: choice("solid", "trigger"),
                pos: vec3,
                size: vec3,
                enabled: flag,
                oriented: flag,
                groups: bits,
            },
            ["shape", "colliderType", "pos", "size"],
        ),
        rest: { enabled: true },
        get({ collision }) {
            if (!collision || collision.shape === "mesh") return undefined;
            const { shape, colliderType, pos, size, enabled, oriented, groups } = collision;
            return {
                shape,
                colliderType,
                pos: plain3(pos),
                size: plain3(size),
                enabled,
                ...(oriented !== undefined && { oriented }),
                ...(groups !== undefined && { groups }),
            };
        },
        set(target, value) {
            target.collision = value && {
                ...value,
                pos: plain3(value.pos),
                size: plain3(value.size),
                enabled: value.enabled ?? true,
            };
        },
    },
    body,
};

/** The settings of a material that change without loading anything. The maps are only in the schema. */
export const materialFields: Fields<
    BrioMaterial,
    Omit<
        BrioMaterialDocument,
        | "type"
        | "name"
        | "texture"
        | "normalMap"
        | "metallicRoughnessMap"
        | "occlusionMap"
        | "emissiveMap"
    >
> = {
    color: colored("color"),
    shading: same("shading", shading),
    opacity: same("opacity", unit),
    wireframe: same("wireframe", flag),
    doubleSided: same("doubleSided", flag),
    alphaCutoff: same("alphaCutoff", unit),
    alphaMode: same("alphaMode", choice("opaque", "mask", "blend")),
    roughness: same("roughness", unit),
    metalness: same("metalness", unit),
    toonSteps: same("toonSteps", count),
    normalScale: same("normalScale", number),
    occlusionStrength: same("occlusionStrength", unit),
    emissive: colored("emissive"),
    emissiveIntensity: same("emissiveIntensity", atLeastZero),
};

/** Entries of a field table, for code that treats every kind alike. */
export function entriesOf<T, D>(fields: Fields<T, D>): [string, Field<T, unknown>][] {
    return Object.entries<Field<T, unknown>>(fields);
}

/** The JSON Schema of the properties in a field table. */
export function schemasOf<T, D>(fields: Fields<T, D>): Record<string, JsonSchema> {
    return Object.fromEntries(entriesOf(fields).map(([key, { schema }]) => [key, schema]));
}
