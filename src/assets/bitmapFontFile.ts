/** One character of a bitmap font: where it is in the image and how it moves the next one. */
export interface BitmapGlyph {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
    /** Pixels from the pen to the left of the picture. */
    readonly offsetX: number;
    /** Pixels from the top of the line to the top of the picture. */
    readonly offsetY: number;
    /** Pixels from this character to the next. */
    readonly advance: number;
}

/** What a font file says. @internal */
export interface BitmapFontData {
    readonly glyphs: Map<number, BitmapGlyph>;
    /** Pixels added between two characters, by `kerningKey()`. */
    readonly kerning: Map<number, number>;
    readonly lineHeight: number;
    /** Name of the image, relative to the file. */
    readonly image: string;
}

/** Key of a pair of characters. @internal */
export function kerningKey(first: number, second: number): number {
    return first * 0x110000 + second;
}

type Fields = Readonly<Record<string, unknown>>;

/** One tag or line, and its `name=value` pairs, in the text and the XML forms of the format. */
const TAG = /^[ \t]*<?(\w+)((?:[ \t]+\w+[ \t]*=[ \t]*(?:"[^"]*"|[^\s"/>]+))+)/gm;
const PAIR = /(\w+)[ \t]*=[ \t]*(?:"([^"]*)"|([^\s"/>]+))/g;

function fieldsOf(value: unknown): Fields {
    return typeof value === "object" && value !== null ? (value as Fields) : {};
}

function listOf(value: unknown): readonly unknown[] {
    return Array.isArray(value) ? value : [];
}

/**
 * Reads a font description in the BMFont format, as text, XML or JSON.
 *
 * @throws {Error} When it is none of them, or its characters are in several images
 * @internal
 */
export function parseBitmapFont(text: string): BitmapFontData {
    let common: Fields = {};
    const pages: string[] = [];
    const chars: Fields[] = [];
    const kernings: Fields[] = [];
    if (/^\s*\{/.test(text)) {
        const root = fieldsOf(JSON.parse(text));
        common = fieldsOf(root.common);
        for (const page of listOf(root.pages)) pages.push(String(page));
        for (const char of listOf(root.chars)) chars.push(fieldsOf(char));
        for (const pair of listOf(root.kernings)) kernings.push(fieldsOf(pair));
    } else {
        // Two tags of an XML file may share a line
        for (const [, tag, pairs] of text.replace(/></g, ">\n<").matchAll(TAG)) {
            const fields: Record<string, string> = {};
            for (const [, name, quoted, plain] of pairs.matchAll(PAIR)) {
                fields[name] = quoted ?? plain;
            }
            if (tag === "common") common = fields;
            else if (tag === "page") pages.push(fields.file);
            else if (tag === "char") chars.push(fields);
            else if (tag === "kerning") kernings.push(fields);
        }
    }
    if (chars.length === 0 || pages.length === 0) {
        throw new Error("it is not a BMFont description (text, XML or JSON) with characters");
    }
    if (pages.length > 1) {
        throw new Error(`its characters are in ${pages.length} images; export it with one`);
    }
    const number = (fields: Fields, name: string): number => {
        const value = Number(fields[name] ?? 0);
        return Number.isFinite(value) ? value : 0;
    };
    const glyphs = new Map<number, BitmapGlyph>();
    let tallest = 0;
    for (const char of chars) {
        const glyph = {
            x: number(char, "x"),
            y: number(char, "y"),
            width: number(char, "width"),
            height: number(char, "height"),
            offsetX: number(char, "xoffset"),
            offsetY: number(char, "yoffset"),
            advance: number(char, "xadvance"),
        };
        glyphs.set(number(char, "id"), glyph);
        tallest = Math.max(tallest, glyph.offsetY + glyph.height);
    }
    const kerning = new Map<number, number>();
    for (const pair of kernings) {
        const key = kerningKey(number(pair, "first"), number(pair, "second"));
        kerning.set(key, number(pair, "amount"));
    }
    return {
        glyphs,
        kerning,
        lineHeight: number(common, "lineHeight") || tallest,
        image: pages[0],
    };
}

/** URL of `file`, named by the description at `source`. @internal */
export function besideFile(source: string, file: string): string {
    if (/^(?:[a-z][a-z\d+.-]*:|\/)/i.test(file)) return file;
    const path = source.split(/[?#]/, 1)[0];
    return path.slice(0, path.lastIndexOf("/") + 1) + file;
}
