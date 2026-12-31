import { BROWSER_FILES, type AssetFiles } from "./assetFetch";
import {
    besideFile,
    kerningKey,
    parseBitmapFont,
    type BitmapFontData,
    type BitmapGlyph,
} from "./bitmapFontFile";
import { BrioSprite } from "./BrioSprite";
import type { BrioTexture } from "./BrioTexture";

/** A font whose characters are the cells of a grid (`BrioBitmapFont`). */
export interface BrioBitmapFontGrid {
    /** The characters in the image, from left to right and from top to bottom. A space leaves its cell out. */
    readonly characters: string;
    /** Width of a cell in pixels. */
    readonly cellWidth: number;
    /** Height of a cell in pixels. */
    readonly cellHeight: number;
    /** Cells in a row (as many as fit in the image when omitted). */
    readonly columns?: number;
    /** Pixels from one character to the next (`cellWidth` when omitted). */
    readonly advance?: number;
    /** Pixels from a character to the next, for those that are narrower or wider, such as `{ i: 3, " ": 4 }`. */
    readonly advances?: Readonly<Record<string, number>>;
    /** Pixels from one line to the next (`cellHeight` when omitted). */
    readonly lineHeight?: number;
}

const SPACE = 32;
/** Side of a character of a font that could not be loaded. */
const PLACEHOLDER_CELL = 8;

/**
 * A font drawn as an image, for pixel art: every character keeps its pixels, at any size (`BrioBitmapText`). It comes from a
 * grid of characters, or from a description in the BMFont format (`.fnt` as text or XML, or JSON) with one image, which the
 * usual tools write.
 *
 * @example
 * ```ts
 * const digits = new BrioBitmapFont("fnt_digits", "./digits.png", {
 *     characters: "0123456789:",
 *     cellWidth: 8,
 *     cellHeight: 8,
 * });
 * const dialogue = new BrioBitmapFont("fnt_dialogue", "./dialogue.fnt");
 * game.preload(() => [digits, dialogue]);
 * game.load(() => [new BrioBitmapText("txt_time", "12:30", digits, { scale: 2 })]);
 * ```
 */
export class BrioBitmapFont {
    readonly #name: string;
    readonly #src: string;
    readonly #grid: BrioBitmapFontGrid | undefined;
    #sprite: BrioSprite | undefined;
    #data: BitmapFontData | undefined = undefined;
    #isPlaceholder: boolean = false;
    #version: number = 0;

    /**
     * Creates a font.
     *
     * @param name Unique identifier of the asset
     * @param src URL of the image of a grid, or of the description
     * @param grid Where the characters are in the image; leave it out for a description
     */
    public constructor(name: string, src: string, grid?: BrioBitmapFontGrid) {
        this.#name = name;
        this.#src = src;
        this.#grid = grid;
        this.#sprite = grid && new BrioSprite(name, src);
    }

    /** Unique identifier of the asset. */
    public get name(): string {
        return this.#name;
    }

    /** URL of the image or of the description. */
    public get src(): string {
        return this.#src;
    }

    /** Whether texts can be drawn with the font. */
    public get isLoaded(): boolean {
        return this.#data !== undefined;
    }

    /** Pixels from one line to the next, `0` until the font has loaded. */
    public get lineHeight(): number {
        return this.#data?.lineHeight ?? 0;
    }

    /**
     * Whether the font has a character.
     *
     * @param character One character
     * @returns `false` too while the font has not loaded
     */
    public has(character: string): boolean {
        return this.#data?.glyphs.has(character.codePointAt(0) ?? -1) ?? false;
    }

    /** Counts the loads, so a text knows when to measure again. @internal */
    public get version(): number {
        return this.#version;
    }

    /** The image as a sprite, once it is known. @internal */
    public get sprite(): BrioSprite | undefined {
        return this.#sprite;
    }

    /** The image, once it is known. @internal */
    public get texture(): BrioTexture | undefined {
        return this.#sprite?.texture;
    }

    /** The character `code`, or `undefined` when the font lacks it. @internal */
    public glyph(code: number): BitmapGlyph | undefined {
        const glyphs = this.#data?.glyphs;
        return glyphs?.get(this.#isPlaceholder && code !== SPACE ? 0 : code);
    }

    /** Pixels added between two characters. @internal */
    public kerningOf(first: number, second: number): number {
        const kerning = this.#data?.kerning;
        return kerning && kerning.size > 0 ? (kerning.get(kerningKey(first, second)) ?? 0) : 0;
    }

    /**
     * Loads the font.
     *
     * @param files How the files are read (`game.preload()` passes its own)
     * @throws {Error} When a file cannot be loaded, or the description cannot be read
     */
    public async load(files: AssetFiles = BROWSER_FILES): Promise<void> {
        if (this.#data && !this.#isPlaceholder) return;
        const data = this.#grid ? undefined : await this.#readDescription(files);
        if (data) this.#sprite = new BrioSprite(this.#name, besideFile(this.#src, data.image));
        const sprite = this.#sprite;
        if (!sprite) return;
        try {
            await sprite.texture.loadImage(files);
        } catch (cause) {
            throw new Error(`Failed to load the image of the font '${this.#name}'.`, { cause });
        }
        sprite.measure();
        this.#data = data ?? this.#cut(sprite);
        this.#isPlaceholder = false;
        this.#version++;
    }

    /** Frees the image; `load()` brings it back. */
    public dispose(): void {
        this.#sprite?.texture.dispose();
        this.#data = undefined;
        this.#isPlaceholder = false;
        this.#version++;
    }

    /** Shows every character as a magenta square, for a font that could not be loaded. @internal */
    public async usePlaceholder(): Promise<void> {
        const side = PLACEHOLDER_CELL;
        const sprite = new BrioSprite(this.#name, "");
        await sprite.texture.usePlaceholder(side * 2, side * 2);
        this.#sprite = sprite;
        const box = { x: side, y: 0, width: side, height: side, offsetX: 0, offsetY: 0 };
        this.#data = {
            glyphs: new Map([
                [0, { ...box, advance: side + 1 }],
                [SPACE, { ...box, width: 0, advance: side + 1 }],
            ]),
            kerning: new Map(),
            lineHeight: side + 2,
            image: "",
        };
        this.#isPlaceholder = true;
        this.#version++;
    }

    async #readDescription(files: AssetFiles): Promise<BitmapFontData> {
        const response = await files.fetch(this.#src);
        if (!response.ok) {
            throw new Error(`Error loading the font '${this.#name}': HTTP ${response.status}`);
        }
        const text = await response.text();
        try {
            return parseBitmapFont(text);
        } catch (cause) {
            const reason = cause instanceof Error ? cause.message : String(cause);
            throw new Error(`The font '${this.#name}' cannot be read: ${reason}.`, { cause });
        }
    }

    #cut(sprite: BrioSprite): BitmapFontData {
        const grid = this.#grid ?? { characters: "", cellWidth: 1, cellHeight: 1 };
        const { cellWidth, cellHeight, advance = cellWidth, advances = {} } = grid;
        const fit = Math.floor(sprite.element.naturalWidth / cellWidth);
        const columns = Math.max(1, grid.columns ?? fit);
        const glyphs = new Map<number, BitmapGlyph>();
        let cell = 0;
        for (const character of grid.characters) {
            const code = character.codePointAt(0) ?? 0;
            const at = cell++;
            // The first of two cells with the same character stays
            if (glyphs.has(code)) continue;
            glyphs.set(code, {
                x: (at % columns) * cellWidth,
                y: Math.floor(at / columns) * cellHeight,
                width: code === SPACE ? 0 : cellWidth,
                height: cellHeight,
                offsetX: 0,
                offsetY: 0,
                advance: advances[character] ?? advance,
            });
        }
        if (!glyphs.has(SPACE)) {
            const space = { x: 0, y: 0, width: 0, height: 0, offsetX: 0, offsetY: 0 };
            glyphs.set(SPACE, { ...space, advance: advances[" "] ?? advance });
        }
        return {
            glyphs,
            kerning: new Map(),
            lineHeight: grid.lineHeight ?? cellHeight,
            image: this.#src,
        };
    }
}
