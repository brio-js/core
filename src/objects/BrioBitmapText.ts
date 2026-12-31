import type { BrioBitmapFont } from "../assets/BrioBitmapFont";
import type { BitmapGlyph } from "../assets/bitmapFontFile";
import type { BrioSprite } from "../assets/BrioSprite";
import type { LayerView } from "../cameras/layerView";
import type { BrioObject2D } from "./BrioObject2D";
import type { TextAlign } from "./BrioText";
import { PatchedObject2D, type PatchList } from "./imagePatches";

/** Options of `BrioBitmapText`. */
export interface BrioBitmapTextOptions {
    /**
     * Size of each pixel of the font, in pixels. Whole numbers keep the characters sharp.
     *
     * @default 1
     */
    readonly scale?: number;
    /** Side that the lines are aligned to (`"left"` when omitted). */
    readonly align?: TextAlign;
    /** Pixels of the font added between characters (`0` when omitted). */
    readonly letterSpacing?: number;
    /** Pixels of the font added between lines (`0` when omitted). */
    readonly lineSpacing?: number;
    /** Width in pixels at which lines break, at spaces. `0`, the default, breaks them only at `"\n"`. */
    readonly maxWidth?: number;
    /** Render order in its layer (`1` when omitted). */
    readonly depth?: number;
}

const NEW_LINE = 10;
const SPACE = 32;

/**
 * Text drawn with a `BrioBitmapFont`, for the scores, menus and dialogues of pixel-art games. Its characters are sprites in
 * the batch of the layer, `tint` gives them a color, and `transform.size` is the size of the text. Characters that the font
 * lacks are left out.
 *
 * @example
 * ```ts
 * const score = new BrioBitmapText("txt_score", "0", fontDigits, { scale: 3, align: "right", maxWidth: 200 });
 * score.tint = "#ffd040";
 * game.update(() => {
 *     score.text = points;
 * });
 * ```
 */
export class BrioBitmapText extends PatchedObject2D {
    readonly #options: BrioBitmapTextOptions;
    #font: BrioBitmapFont;
    #text: string = "";
    #scale: number = 1;
    /** `font.version` of the last layout, `-1` to do it again. */
    #measured: number = -1;
    readonly #glyphs: BitmapGlyph[] = [];
    /** Left and top of each character, in pixels of the font. */
    #places = new Float64Array(32);
    #count: number = 0;

    /**
     * Creates a text.
     *
     * @param name Unique identifier of the object
     * @param text The text; numbers are converted with `String()`
     * @param font Its font, which `preload()` loads
     * @param options Size, alignment and line breaks
     */
    public constructor(
        name: string,
        text: string | number,
        font: BrioBitmapFont,
        options: BrioBitmapTextOptions = {},
    ) {
        super(name, "", options.depth ?? 1);
        this.#options = options;
        this.#font = font;
        this.#text = String(text);
        this.#scale = options.scale ?? 1;
        this.#measure();
    }

    /** The text. A number is converted with `String()`; the same value again costs nothing. */
    public get text(): string {
        return this.#text;
    }
    public set text(value: string | number) {
        const text = String(value);
        if (text === this.#text) return;
        this.#text = text;
        this.#changed();
    }

    /** Font of the text. */
    public get font(): BrioBitmapFont {
        return this.#font;
    }
    public set font(value: BrioBitmapFont) {
        if (value === this.#font) return;
        this.#font = value;
        this.#changed();
    }

    /** Size of each pixel of the font, in pixels. */
    public get scale(): number {
        return this.#scale;
    }
    public set scale(value: number) {
        if (value === this.#scale) return;
        this.#scale = value;
        this.#changed();
    }

    /** @internal */
    public override isVisibleIn(view: Readonly<LayerView>): boolean {
        // The font may have loaded after the text was made
        if (this.#measured !== this.#font.version) this.#measure();
        return super.isVisibleIn(view);
    }

    /** @internal */
    protected override pickSprite(): BrioSprite | undefined {
        return this.#font.isLoaded ? this.#font.sprite : undefined;
    }

    /** @internal */
    protected override arrange(list: PatchList): void {
        if (this.#measured !== this.#font.version) this.#measure();
        const s = this.#scale;
        const places = this.#places;
        for (let i = 0; i < this.#count; i++) {
            const { x, y, width, height } = this.#glyphs[i];
            list.add(
                places[i * 2] * s,
                places[i * 2 + 1] * s,
                width * s,
                height * s,
                x,
                y,
                width,
                height,
            );
        }
    }

    /** @internal */
    protected override createCopy(name: string): BrioObject2D {
        return new BrioBitmapText(name, this.#text, this.#font, {
            ...this.#options,
            scale: this.#scale,
            depth: this.transform.depth,
        });
    }

    /** @internal */
    protected override captureExtraState(): unknown {
        return this.#text;
    }

    /** @internal */
    protected override restoreExtraState(extra: unknown): void {
        if (typeof extra === "string") this.text = extra;
    }

    #changed(): void {
        this.#measure();
        this.transform.markDirty();
    }

    /** Finds the place of every character and the size of the text. */
    #measure(): void {
        const font = this.#font;
        this.#measured = font.version;
        this.#count = 0;
        const { letterSpacing = 0, lineSpacing = 0, align = "left", maxWidth = 0 } = this.#options;
        const scale = this.#scale > 0 ? this.#scale : 1;
        const limit = maxWidth > 0 ? maxWidth / scale : Infinity;
        const step = font.lineHeight + lineSpacing;
        const text = this.#text;
        /** End of each line in the list of characters, and its width. */
        const ends: number[] = [];
        const widths: number[] = [];
        let pen = 0;
        let previous = -1;
        let start = 0;
        // Where the line can break: the first character after the last space, and the pen on both sides of the space
        let after = -1;
        let before = 0;
        let resume = 0;
        for (let i = 0; i < text.length; i++) {
            const code = text.codePointAt(i) ?? 0;
            if (code > 0xffff) i++;
            if (code === NEW_LINE) {
                ends.push(this.#count);
                widths.push(pen > 0 ? pen - letterSpacing : 0);
                pen = 0;
                previous = after = -1;
                start = this.#count;
                continue;
            }
            const glyph = font.glyph(code);
            if (!glyph) continue;
            if (previous >= 0) pen += font.kerningOf(previous, code);
            previous = code;
            if (code === SPACE) before = pen;
            this.#place(glyph, pen + glyph.offsetX, ends.length * step + glyph.offsetY);
            pen += glyph.advance + letterSpacing;
            if (code === SPACE) {
                after = this.#count;
                resume = pen;
            } else if (pen - letterSpacing > limit && after > start) {
                ends.push(after);
                widths.push(before > 0 ? before - letterSpacing : 0);
                for (let n = after; n < this.#count; n++) {
                    this.#places[n * 2] -= resume;
                    this.#places[n * 2 + 1] += step;
                }
                pen -= resume;
                start = after;
                after = -1;
            }
        }
        ends.push(this.#count);
        widths.push(pen > 0 ? pen - letterSpacing : 0);
        let width = Number.isFinite(limit) ? limit : 0;
        if (width === 0) for (const line of widths) width = Math.max(width, line);
        if (align !== "left") this.#align(ends, widths, width, align === "right" ? 1 : 0.5);
        const lines = text === "" ? 0 : ends.length;
        const size = this.transform.size;
        const x = width * scale;
        const y = lines > 0 ? (lines * step - lineSpacing) * scale : 0;
        if (size.x !== x || size.y !== y) this.transform.size = { x, y };
    }

    #place(glyph: BitmapGlyph, x: number, y: number): void {
        const at = this.#count++;
        if (at * 2 + 2 > this.#places.length) {
            const grown = new Float64Array(this.#places.length * 2);
            grown.set(this.#places);
            this.#places = grown;
        }
        this.#glyphs[at] = glyph;
        this.#places[at * 2] = x;
        this.#places[at * 2 + 1] = y;
    }

    #align(ends: readonly number[], widths: readonly number[], width: number, share: number): void {
        let n = 0;
        for (let line = 0; line < ends.length; line++) {
            // On whole pixels of the font, so its pixels stay in one grid
            const shift = Math.floor((width - widths[line]) * share);
            for (; n < ends[line]; n++) this.#places[n * 2] += shift;
        }
    }
}
