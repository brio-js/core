import { checkSchema, isRecord } from "./jsonSchema";
import { meshMeasures, sceneDocumentSchema } from "./schema";
import type {
    BrioObject3DDocument,
    BrioObjectDocument,
    BrioPrefabInstanceDocument,
    BrioSceneDocument,
} from "./types";

/** Objects that a scene holds when neither the document nor `BrioScene` says otherwise. */
const DEFAULT_ENTITIES = 4096;

/** A document that is not valid, with every problem found. */
export class BrioSceneDocumentError extends Error {
    /** One sentence per problem, which starts with the path to the value, such as `objects[3].position.x`. */
    public readonly problems: readonly string[];

    /**
     * Creates the error.
     *
     * @param problems What is wrong with the document
     */
    constructor(problems: readonly string[]) {
        super(`The scene document is not valid:\n${problems.join("\n")}`);
        this.name = "BrioSceneDocumentError";
        this.problems = problems;
    }
}

/** Whether an object of a document is a copy of a prefab. */
export function isPrefabInstance(
    entry: BrioObjectDocument | BrioPrefabInstanceDocument,
): entry is BrioPrefabInstanceDocument {
    return "prefab" in entry;
}

/** The properties of a copy of a prefab, before they are checked. `undefined` when there is no such prefab. */
function mergePrefab(
    document: BrioSceneDocument,
    entry: BrioPrefabInstanceDocument,
): Record<string, unknown> | undefined {
    const prefabs = document.prefabs ?? {};
    if (!Object.hasOwn(prefabs, entry.prefab)) return undefined;
    const { prefab, ...own } = entry;
    const merged: [string, unknown][] = Object.entries({ ...prefabs[prefab], ...own });
    return Object.fromEntries(merged.filter(([, value]) => value !== null));
}

/**
 * The objects of a valid document with their prefabs filled in, in order.
 *
 * @param document A document without problems
 */
export function resolveObjects(document: BrioSceneDocument): BrioObjectDocument[] {
    const objects: BrioObjectDocument[] = [];
    for (const entry of document.objects ?? []) {
        const object = isPrefabInstance(entry) ? mergePrefab(document, entry) : entry;
        if (isObjectDocument(object)) objects.push(object);
    }
    return objects;
}

/** Names the type of what a prefab gave: `checkSceneDocument()` checked it against the schema of an object. */
function isObjectDocument(
    object: BrioObjectDocument | Record<string, unknown> | undefined,
): object is BrioObjectDocument {
    return object !== undefined;
}

/** Reports the names that a list has twice. */
function checkNames(
    path: string,
    entries: readonly { name: string; type?: string }[] = [],
    problems: string[],
    byType: boolean = false,
): Set<string> {
    const seen = new Set<string>();
    entries.forEach((entry, i) => {
        const key = byType ? `${entry.type} ${entry.name}` : entry.name;
        if (seen.has(key)) problems.push(`${path}[${i}].name: "${entry.name}" is already taken.`);
        seen.add(key);
    });
    return seen;
}

function countParts(object: BrioObject3DDocument): number {
    let count = 1;
    for (const child of object.children ?? []) count += countParts(child);
    return count;
}

function checkLOD(object: BrioObject3DDocument, path: string, problems: string[]): void {
    object.lod?.forEach((level, i, levels) => {
        if (i > 0 && level.screenSize >= levels[i - 1].screenSize) {
            problems.push(`${path}.lod[${i}].screenSize: must be less than the one before.`);
        }
    });
    object.children?.forEach((child, i) => checkLOD(child, `${path}.children[${i}]`, problems));
}

/** What the schema cannot say: names that are taken, that lead nowhere, or in a circle. */
function checkReferences(document: BrioSceneDocument, problems: string[]): void {
    const { assets = [], cameras = [], sectors = {} } = document;
    checkNames("assets", assets, problems, true);
    assets.forEach((asset, i) => {
        if (asset.type !== "mesh") return;
        const known = meshMeasures.get(asset.shape) ?? [];
        for (const key of Object.keys(asset)) {
            if (key !== "type" && key !== "name" && key !== "shape" && !known.includes(key)) {
                problems.push(`assets[${i}]: a ${asset.shape} has no "${key}".`);
            }
        }
    });
    const layers = checkNames("layers", document.layers, problems).add("default");
    checkNames("cameras", cameras, problems);
    checkNames("lights", document.lights, problems);
    checkNames("ui", document.ui, problems);
    checkNames("objects", document.objects, problems);

    const objects = resolveObjects(document);
    const parents = new Map<string, string | undefined>();
    let entities = 0;
    for (const object of objects) {
        if (object.type !== "3d") parents.set(object.name, object.parent);
        entities += object.type === "3d" ? countParts(object) : 1;
    }
    const room = document.maxEntities ?? DEFAULT_ENTITIES;
    if (entities > room) {
        problems.push(`objects: ${entities} objects and parts, but maxEntities is ${room}.`);
    }
    const settled = new Set<string>();
    objects.forEach((object, i) => {
        const path = `objects[${i}]`;
        if (object.type === "3d") {
            checkLOD(object, path, problems);
            return;
        }
        if (object.layer !== undefined && !layers.has(object.layer)) {
            problems.push(`${path}.layer: there is no layer "${object.layer}".`);
        }
        if (object.parent === undefined) return;
        if (!parents.has(object.parent)) {
            problems.push(`${path}.parent: there is no 2D object "${object.parent}".`);
            return;
        }
        // Walks up to the top, or to an object whose way up is known
        const way = new Set<string>();
        let at: string | undefined = object.name;
        while (at !== undefined && !settled.has(at) && !way.has(at)) {
            way.add(at);
            at = parents.get(at);
        }
        if (at !== undefined && way.has(at)) {
            problems.push(`${path}.parent: "${object.name}" ends up as its own parent.`);
        }
        for (const name of way) settled.add(name);
    });

    const environments = new Set(
        assets.filter(({ type }) => type === "environment").map((asset) => asset.name),
    );
    cameras.forEach((camera, i) => {
        if (camera.type === "2d") {
            const target = camera.follow?.target;
            if (target !== undefined && !parents.has(target)) {
                problems.push(`cameras[${i}].follow.target: there is no 2D object "${target}".`);
            }
            return;
        }
        for (const key of ["environment", "sky"] as const) {
            const environment = camera[key];
            if (environment !== undefined && !environments.has(environment)) {
                problems.push(`cameras[${i}].${key}: no environment "${environment}" in assets.`);
            }
        }
    });

    for (const [name, sector] of Object.entries(sectors)) {
        if (name === "") problems.push("sectors: a sector needs a name.");
        for (const other of sector.sees ?? []) {
            if (!Object.hasOwn(sectors, other)) {
                problems.push(`sectors.${name}.sees: there is no sector "${other}".`);
            }
        }
        sector.volume?.forEach((volume, i) => {
            if ("radius" in volume) return;
            const { min, max } = volume;
            if (min.x > max.x || min.y > max.y || min.z > max.z) {
                problems.push(`sectors.${name}.volume[${i}]: min is past max.`);
            }
        });
    }
}

/**
 * Looks for what is wrong with a scene document, without making anything.
 *
 * @param document The value read from a JSON file
 * @returns One sentence per problem, which starts with the path to the value; empty for a valid document
 * @example
 * ```ts
 * const problems = checkSceneDocument(JSON.parse(text));
 * // ['objects[2].position.x: expected a number, got "12".']
 * ```
 */
export function checkSceneDocument(document: unknown): string[] {
    const problems: string[] = [];
    checkSchema(sceneDocumentSchema, document, problems);
    if (problems.length > 0 || !isSceneDocument(document)) return problems;
    // What a prefab and the changes of its copy give together has to be an object too
    document.objects?.forEach((entry, i) => {
        if (!isPrefabInstance(entry)) return;
        const merged = mergePrefab(document, entry);
        const path = `objects[${i}]`;
        if (!merged) problems.push(`${path}.prefab: there is no prefab "${entry.prefab}".`);
        else checkSchema(sceneDocumentSchema, merged, problems, objectSchema, path);
    });
    if (problems.length === 0) checkReferences(document, problems);
    return problems;
}

const objectSchema = sceneDocumentSchema.properties?.objects.items ?? {};

/** Names the type of a value that passed the schema. */
function isSceneDocument(document: unknown): document is BrioSceneDocument {
    return isRecord(document);
}
