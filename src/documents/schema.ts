import {
    atLeastZero,
    camera2DFields,
    camera3DFields,
    choice,
    color,
    count,
    entriesOf,
    flag,
    layerFields,
    light2DFields,
    lightFields,
    materialFields,
    name,
    number,
    object2DFields,
    object3DFields,
    positive,
    record,
    schemasOf,
    shading,
    textFields,
    url,
    vec3,
    type Fields,
    type References,
} from "./fields";
import type { JsonSchema } from "./jsonSchema";

/** Most entries of each list of a document. */
const MAX_LIST = 65536;
/** Most objects that a scene of a document can hold. */
const MAX_ENTITIES = 1048576;

/** Divisions of a shape: enough for a smooth one, and few enough that a file cannot ask for gigabytes. */
const segments: JsonSchema = { type: "integer", minimum: 1, maximum: 512 };
const list = (items: JsonSchema, maxItems: number = MAX_LIST): JsonSchema => ({
    type: "array",
    maxItems,
    items,
});
const map = (values: JsonSchema): JsonSchema => ({
    type: "object",
    maxProperties: MAX_LIST,
    additionalProperties: values,
});
const ref = (definition: string): JsonSchema => ({ $ref: `#/$defs/${definition}` });

/** An entry whose `type` is `type`. */
function kind(
    type: string,
    properties: Record<string, JsonSchema>,
    required: readonly string[] = ["name"],
): JsonSchema {
    return record({ type: { const: type }, ...properties }, ["type", ...required]);
}

const file = (type: string, properties: Record<string, JsonSchema>, required: string[] = []) =>
    kind(type, { name, url, ...properties }, ["name", "url", ...required]);

/** A mesh made in code. Each shape has measures of its own. */
const shapes: Record<string, Record<string, JsonSchema>> = {
    box: { width: positive, height: positive, depth: positive },
    plane: { width: positive, depth: positive, segmentsX: segments, segmentsZ: segments },
    sphere: { radius: positive, segments },
    cylinder: {
        radiusTop: atLeastZero,
        radiusBottom: atLeastZero,
        height: positive,
        radialSegments: segments,
    },
    capsule: { radius: positive, height: positive, radialSegments: segments },
    torus: { radius: positive, tube: positive, radialSegments: segments },
};

// The fields only give their schemas here, which do not look anything up
const NOTHING: References = { object2D: () => undefined, environment: () => undefined };

/** Properties of an object; a prefab has no name. */
function objectKinds(named: boolean): JsonSchema {
    const of = <T, D>(type: string, fields: Fields<T, D>, more?: Record<string, JsonSchema>) => {
        const properties = { ...schemasOf(fields), ...more };
        if (!named) delete properties.name;
        return kind(type, properties, named ? ["name"] : []);
    };
    return {
        oneOf: [
            of("2d", object2DFields),
            of("text", textFields),
            of("light2d", light2DFields),
            of("3d", object3DFields, {
                lights: list(ref("light"), 64),
                children: list(ref("object3D")),
            }),
        ],
    };
}

const requiredOf = <T, D>(fields: Fields<T, D>): string[] => [
    "name",
    ...entriesOf(fields)
        .filter(([, field]) => field.required)
        .map(([key]) => key),
];

/**
 * JSON Schema (2020-12) of a `BrioSceneDocument`, for editors and for tools that write documents. The package has it as
 * a file too: `@brio-js/core/scene.schema.json`.
 */
export const sceneDocumentSchema: JsonSchema = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    title: "BrioJS scene document",
    description:
        "A scene of a BrioJS game as data: its assets, layers, cameras, lights and objects. Angles are in radians.",
    ...record(
        {
            $schema: { type: "string" },
            format: { const: "brio-scene" },
            version: { const: 1 },
            name,
            maxEntities: { type: "integer", minimum: 1, maximum: MAX_ENTITIES },
            assets: list(ref("asset")),
            layers: list(record(schemasOf(layerFields), requiredOf(layerFields)), 1024),
            cameras: list(
                {
                    oneOf: [
                        kind("2d", schemasOf(camera2DFields(NOTHING))),
                        kind("3d", schemasOf(camera3DFields(NOTHING))),
                    ],
                },
                64,
            ),
            lights: list(ref("light"), 1024),
            prefabs: map(objectKinds(false)),
            objects: list({ oneOf: [ref("prefabInstance"), ...(objectKinds(true).oneOf ?? [])] }),
            sectors: map(
                record({
                    volume: list(
                        {
                            oneOf: [
                                record({ min: vec3, max: vec3 }, ["min", "max"]),
                                record({ center: vec3, radius: atLeastZero }, ["center", "radius"]),
                            ],
                        },
                        256,
                    ),
                    sees: list(name, 1024),
                }),
            ),
            ui: list(record({ name, order: number }, ["name"]), 64),
        },
        ["format", "version", "name"],
    ),
    $defs: {
        vec2: record({ x: number, y: number }, ["x", "y"]),
        vec3: record({ x: number, y: number, z: number }, ["x", "y", "z"]),
        asset: {
            oneOf: [
                file("sprite", {
                    sourceRect: record(
                        { x: atLeastZero, y: atLeastZero, width: positive, height: positive },
                        ["x", "y", "width", "height"],
                    ),
                }),
                file(
                    "spriteSheet",
                    { cellWidth: positive, cellHeight: positive, columns: count, rows: count },
                    ["cellWidth", "cellHeight"],
                ),
                file("audio", {
                    bus: name,
                    volume: atLeastZero,
                    maxVoices: count,
                    priority: number,
                }),
                file("model", {
                    format: choice("glb", "gltf", "obj", "auto"),
                    bake: flag,
                    shading,
                }),
                file("environment", { rotation: number, intensity: atLeastZero }),
                ref("mesh"),
                kind("material", {
                    name,
                    ...schemasOf(materialFields),
                    color,
                    texture: url,
                    normalMap: url,
                    metallicRoughnessMap: url,
                    occlusionMap: url,
                    emissiveMap: url,
                }),
            ],
        },
        mesh: {
            type: "object",
            properties: {
                type: { const: "mesh" },
                name,
                shape: { enum: Object.keys(shapes) },
                ...Object.fromEntries(Object.values(shapes).flatMap((s) => Object.entries(s))),
            },
            required: ["type", "name", "shape"],
            additionalProperties: false,
        },
        light: record(
            {
                type: choice("directional", "point", "spot", "hemisphere", "ambient"),
                ...schemasOf(lightFields),
            },
            ["name", "type"],
        ),
        object3D: {
            oneOf: [
                kind("3d", {
                    ...schemasOf(object3DFields),
                    lights: list(ref("light"), 64),
                    children: list(ref("object3D")),
                }),
            ],
        },
        prefabInstance: {
            type: "object",
            description:
                "A copy of a prefab. Each property replaces the one of the prefab, whole; null removes it.",
            properties: { prefab: name, name },
            required: ["prefab", "name"],
        },
    },
};

/** Measures that each shape of a mesh has. */
export const meshMeasures: ReadonlyMap<string, readonly string[]> = new Map(
    Object.entries(shapes).map(([shape, measures]) => [shape, Object.keys(measures)]),
);
