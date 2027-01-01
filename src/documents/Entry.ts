import { isRecord } from "./jsonSchema";
import { entriesOf, type Fields } from "./fields";

/** Properties of an entry of a document, by name. */
export type Values = Record<string, unknown>;

/** Whether two values of a document are the same. */
export function equal(a: unknown, b: unknown): boolean {
    if (a === b) return true;
    if (Array.isArray(a) && Array.isArray(b)) {
        return a.length === b.length && a.every((item, i) => equal(item, b[i]));
    }
    if (!isRecord(a) || !isRecord(b)) return false;
    const keys = Object.keys(a).filter((key) => a[key] !== undefined);
    return (
        keys.length === Object.keys(b).filter((key) => b[key] !== undefined).length &&
        keys.every((key) => equal(a[key], b[key]))
    );
}

/**
 * Numbers as a person would write them. The engine holds transforms in single precision, where `0.1` reads back as
 * `0.10000000149011612`: the shortest number that gives the same one is written.
 */
function tidy(value: unknown): unknown {
    if (typeof value === "number") {
        if (Math.fround(value) !== value) return value;
        for (let digits = 6; digits < 9; digits++) {
            const short = Number(value.toPrecision(digits));
            if (Math.fround(short) === value) return short;
        }
        return value;
    }
    if (Array.isArray(value)) return value.map(tidy);
    if (!isRecord(value)) return value;
    return Object.fromEntries(
        Object.entries(value)
            .filter(([, inner]) => inner !== undefined)
            .map(([key, inner]) => [key, tidy(inner)]),
    );
}

/** A property of one live object. */
interface Property {
    readonly key: string;
    readonly rest: object | "object" | undefined;
    readonly required: boolean;
    get(): unknown;
    set(value: unknown): void;
}

/** A live object and the entry of the document it came from. */
export class Entry<out T extends { readonly name: string }> {
    public readonly target: T;
    readonly #properties = new Map<string, Property>();
    /** What the object has without a document. */
    readonly #base: Values = {};
    /** What the object had when the document was last applied to it: what differs from it now was changed since. */
    readonly #applied: Values = {};
    #source: Values = {};

    /**
     * Applies an entry of a document to a new object.
     *
     * @param target The object
     * @param fields Properties of its kind
     * @param source The entry, or `undefined` for an object that code made
     * @param fresh For an object that code made, a new one of its kind: what both have alike is not written
     */
    constructor(target: T, fields: Fields<T, object>, source?: object, fresh: T = target) {
        this.target = target;
        for (const [key, field] of entriesOf(fields)) {
            if (field.structural) continue;
            this.#properties.set(key, {
                key,
                rest: field.rest,
                required: field.required ?? false,
                get: () => field.get(target),
                set: (value) => field.set(target, value),
            });
            this.#base[key] = this.#applied[key] = field.get(fresh);
        }
        if (source) this.update(source);
        if (source) this.settle();
    }

    /**
     * Changes the object from its entry to a new version of it. What is the same in both is left as the game has it.
     *
     * @param next New version of the entry
     * @returns Whether every difference is in properties that can change
     */
    public update(next: object): boolean {
        const values: Values = { ...next };
        const previous = this.#source;
        this.#source = values;
        let complete = true;
        for (const key of new Set([...Object.keys(previous), ...Object.keys(values)])) {
            if (equal(previous[key], values[key])) continue;
            if (!this.#properties.has(key)) complete = false;
        }
        // In the order of the table, since some properties change others
        for (const property of this.#properties.values()) {
            const { key, rest } = property;
            if (equal(previous[key], values[key])) continue;
            const value = values[key] ?? this.#base[key];
            property.set(
                rest === "object" ? { ...record(this.#base[key]), ...record(value) } : value,
            );
            this.#applied[key] = property.get();
        }
        return complete;
    }

    /** Takes the values that the object has now as those of the document, once the scene holds the object. */
    public settle(): void {
        for (const { key, get } of this.#properties.values()) this.#applied[key] = get();
    }

    /**
     * The entry with what changed since the document was applied, in the order it had.
     *
     * @param type Start of an entry for an object that code made
     */
    public write(type: Values = {}): Values {
        const known = "name" in this.#source;
        const written: Values = known ? { ...this.#source } : { ...type, name: this.target.name };
        for (const { key, rest, required, get } of this.#properties.values()) {
            const live = get();
            const source = this.#source[key];
            if (equal(live, this.#applied[key])) {
                if (required && source === undefined) written[key] = tidy(live);
            } else if (live === undefined) delete written[key];
            else if (rest) {
                const given = record(source);
                const defaults = record(rest === "object" ? this.#base[key] : rest);
                const changed = Object.entries(record(live)).filter(
                    ([inner, value]) => inner in given || !equal(value, defaults[inner]),
                );
                written[key] = tidy(Object.fromEntries(changed));
            } else written[key] = tidy(live);
        }
        return written;
    }
}

const record = (value: unknown): Values => (isRecord(value) ? value : {});
