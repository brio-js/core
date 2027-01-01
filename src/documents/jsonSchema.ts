/** The part of JSON Schema 2020-12 that scene documents use, which `checkSchema()` understands. */
export interface JsonSchema {
    readonly $schema?: string;
    readonly $id?: string;
    readonly $ref?: string;
    readonly $defs?: Readonly<Record<string, JsonSchema>>;
    readonly title?: string;
    readonly description?: string;
    readonly type?: "object" | "array" | "string" | "number" | "integer" | "boolean";
    readonly const?: string | number;
    readonly enum?: readonly (string | number)[];
    readonly properties?: Readonly<Record<string, JsonSchema>>;
    readonly required?: readonly string[];
    readonly additionalProperties?: boolean | JsonSchema;
    readonly items?: JsonSchema;
    readonly minItems?: number;
    readonly maxItems?: number;
    readonly maxProperties?: number;
    readonly minLength?: number;
    readonly maxLength?: number;
    readonly minimum?: number;
    readonly exclusiveMinimum?: number;
    readonly maximum?: number;
    /** Alternatives told apart by the `const` of their property `type`, or by having a required property. */
    readonly oneOf?: readonly JsonSchema[];
}

/** Most problems that are listed: one wrong tool can make the same mistake in every object. */
const MAX_PROBLEMS = 50;
/** Deepest nesting of a document, which keeps a hostile file from exhausting the stack. */
const MAX_DEPTH = 64;

/** Whether `value` is an object of a JSON file: not `null` and not a list. */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nameOf(value: unknown): string {
    if (value === null) return "null";
    if (Array.isArray(value)) return "a list";
    if (typeof value === "string") return JSON.stringify(value.slice(0, 40));
    return typeof value === "object" ? "an object" : String(value);
}

const KINDS: Readonly<Record<string, string>> = {
    object: "an object",
    array: "a list",
    string: "a text",
    number: "a number",
    integer: "a whole number",
    boolean: "true or false",
};

function hasType(value: unknown, type: string): boolean {
    if (type === "object") return isRecord(value);
    if (type === "array") return Array.isArray(value);
    if (type === "integer") return Number.isSafeInteger(value);
    if (type === "number") return Number.isFinite(value);
    return typeof value === type;
}

/**
 * Checks a value of a JSON file against a schema.
 *
 * @param root Schema of the whole document, which holds the definitions
 * @param value Value to check
 * @param problems Receives one sentence per problem, which starts with the path to the value
 * @param schema Schema of the value (defaults to the root)
 * @param path Path to the value
 */
export function checkSchema(
    root: JsonSchema,
    value: unknown,
    problems: string[],
    schema: JsonSchema = root,
    path: string = "",
    depth: number = 0,
): void {
    if (problems.length >= MAX_PROBLEMS) return;
    const at = path || "the document";
    if (depth > MAX_DEPTH) {
        problems.push(`${at}: nested more than ${MAX_DEPTH} levels deep.`);
        return;
    }
    if (schema.$ref !== undefined) {
        const target = root.$defs?.[schema.$ref.replace("#/$defs/", "")];
        if (target) checkSchema(root, value, problems, target, path, depth);
        return;
    }
    if (schema.oneOf) {
        const match = alternativeOf(root, schema.oneOf, value, problems, at);
        if (match) checkSchema(root, value, problems, match, path, depth);
        return;
    }
    if (schema.type !== undefined && !hasType(value, schema.type)) {
        problems.push(`${at}: expected ${KINDS[schema.type]}, got ${nameOf(value)}.`);
        return;
    }
    if (schema.const !== undefined && value !== schema.const) {
        problems.push(`${at}: expected ${nameOf(schema.const)}, got ${nameOf(value)}.`);
    }
    if (schema.enum && !schema.enum.some((choice) => choice === value)) {
        problems.push(
            `${at}: expected one of ${schema.enum.map(nameOf).join(", ")}, got ${nameOf(value)}.`,
        );
    }
    if (typeof value === "number") checkNumber(schema, value, problems, at);
    else if (typeof value === "string") {
        const { minLength = 0, maxLength = Infinity } = schema;
        if (value.length < minLength) problems.push(`${at}: must not be empty.`);
        if (value.length > maxLength) problems.push(`${at}: longer than ${maxLength} characters.`);
    } else if (Array.isArray(value)) {
        const { items, minItems = 0, maxItems = Infinity } = schema;
        if (value.length < minItems) problems.push(`${at}: needs ${minItems} or more entries.`);
        if (value.length > maxItems) {
            problems.push(`${at}: more than ${maxItems} entries.`);
            return;
        }
        if (!items) return;
        value.forEach((item: unknown, i) =>
            checkSchema(root, item, problems, items, `${path}[${i}]`, depth + 1),
        );
    } else if (isRecord(value)) checkRecord(root, schema, value, problems, path, depth);
}

function checkNumber(schema: JsonSchema, value: number, problems: string[], at: string): void {
    const { minimum = -Infinity, maximum = Infinity, exclusiveMinimum = -Infinity } = schema;
    if (value < minimum) problems.push(`${at}: must be ${minimum} or more, got ${value}.`);
    if (value <= exclusiveMinimum && exclusiveMinimum !== -Infinity) {
        problems.push(`${at}: must be more than ${exclusiveMinimum}, got ${value}.`);
    }
    if (value > maximum) problems.push(`${at}: must be ${maximum} or less, got ${value}.`);
}

function checkRecord(
    root: JsonSchema,
    schema: JsonSchema,
    value: Record<string, unknown>,
    problems: string[],
    path: string,
    depth: number,
): void {
    const at = path || "the document";
    const { properties = {}, required = [], additionalProperties = true } = schema;
    for (const key of required) {
        if (!Object.hasOwn(value, key)) problems.push(`${at}: "${key}" is missing.`);
    }
    const keys = Object.keys(value);
    if (keys.length > (schema.maxProperties ?? Infinity)) {
        problems.push(`${at}: more than ${schema.maxProperties} entries.`);
        return;
    }
    for (const key of keys) {
        const inner = path ? `${path}.${key}` : key;
        if (Object.hasOwn(properties, key)) {
            checkSchema(root, value[key], problems, properties[key], inner, depth + 1);
        } else if (typeof additionalProperties === "object") {
            checkSchema(root, value[key], problems, additionalProperties, inner, depth + 1);
        } else if (!additionalProperties && problems.length < MAX_PROBLEMS) {
            const known = Object.keys(properties).join(", ");
            problems.push(`${at}: "${key}" is not known here (known: ${known}).`);
        }
    }
}

/** The alternative that a value names with its `type`, or whose first required property it has. */
function alternativeOf(
    root: JsonSchema,
    choices: readonly JsonSchema[],
    value: unknown,
    problems: string[],
    at: string,
): JsonSchema | undefined {
    if (!isRecord(value)) {
        problems.push(`${at}: expected an object, got ${nameOf(value)}.`);
        return undefined;
    }
    const types: (string | number)[] = [];
    const keys: string[] = [];
    for (const choice of choices) {
        const target = choice.$ref ? root.$defs?.[choice.$ref.replace("#/$defs/", "")] : choice;
        const type = target?.properties?.type?.const;
        if (type === undefined) {
            const key = target?.required?.[0];
            if (key === undefined) continue;
            if (Object.hasOwn(value, key)) return target;
            keys.push(key);
        } else if (value.type === type) return target;
        else types.push(type);
    }
    if (types.length === 0) {
        problems.push(`${at}: needs ${keys.map(nameOf).join(" or ")}.`);
        return undefined;
    }
    const expected = types.map(nameOf).join(", ");
    problems.push(
        "type" in value
            ? `${at}.type: expected one of ${expected}, got ${nameOf(value.type)}.`
            : `${at}: "type" is missing (one of ${expected}).`,
    );
    return undefined;
}
