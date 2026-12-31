import { BrioConsole } from "../debugging/BrioConsole";
import { BROWSER_FILES, type AssetFiles } from "./assetFetch";

/** Options of `BrioFont`. */
export interface BrioFontOptions {
    /** Family name that texts use in `font` (the name of the asset when omitted). */
    readonly family?: string;
    /**
     * Weight of this file: `"normal"`, `"bold"`, a number, or a range such as `"100 900"` for a variable font.
     *
     * @default "normal"
     */
    readonly weight?: string | number;
    /**
     * Style of this file.
     *
     * @default "normal"
     */
    readonly style?: "normal" | "italic" | "oblique";
}

/**
 * A font file (`.woff2`, `.woff`, `.ttf` or `.otf`) loaded with the other assets, so a `BrioText` made in `load()`
 * measures and draws with it from the first frame. DOM elements of the page can use the family too.
 *
 * Give each weight and style its own asset with the same `family`. A runtime without the `FontFace` interface keeps the
 * fallback font of each text.
 *
 * @example
 * ```ts
 * game.preload(() => [
 *     new BrioFont("Pixel", "./assets/pixel.woff2"),
 *     new BrioFont("fnt_pixel_bold", "./assets/pixel-bold.woff2", { family: "Pixel", weight: "bold" }),
 * ]);
 * game.load(() => [new BrioText("txt_title", "Ready?", { font: "Pixel, monospace", size: 32 })]);
 * ```
 */
export class BrioFont {
    readonly #name: string;
    readonly #src: string;
    readonly #options: BrioFontOptions;
    #face: FontFace | undefined;

    /**
     * Creates a font asset.
     *
     * @param name Unique identifier of the asset, and the family name unless `options.family` gives one
     * @param src URL of the font file
     * @param options Family, weight and style of the file
     */
    constructor(name: string, src: string, options: BrioFontOptions = {}) {
        this.#name = name;
        this.#src = src;
        this.#options = options;
    }

    /** Unique identifier of the asset. */
    public get name(): string {
        return this.#name;
    }

    /** URL of the font file. */
    public get src(): string {
        return this.#src;
    }

    /** Family name that texts use in `font`. */
    public get family(): string {
        return this.#options.family ?? this.#name;
    }

    /** Weight of this file, as CSS writes it. */
    public get weight(): string {
        return String(this.#options.weight ?? "normal");
    }

    /** Style of this file. */
    public get style(): "normal" | "italic" | "oblique" {
        return this.#options.style ?? "normal";
    }

    /** Whether texts can use the font. */
    public get isLoaded(): boolean {
        return this.#face !== undefined;
    }

    /**
     * Loads the file and adds the font to the page.
     *
     * @param files How the file is read (`game.preload()` passes its own)
     * @throws {Error} When the file cannot be read or is not a font
     */
    public async load(files: AssetFiles = BROWSER_FILES): Promise<void> {
        if (this.#face) return;
        if (typeof FontFace === "undefined" || typeof document === "undefined") {
            BrioConsole.report(
                "warn",
                `BrioFont '${this.#name}': this runtime cannot load fonts; texts use their fallback font.`,
            );
            return;
        }
        const response = await files.fetch(this.#src);
        if (!response.ok) {
            throw new Error(`Error loading the font '${this.#name}': HTTP ${response.status}`);
        }
        const face = new FontFace(this.family, await response.arrayBuffer(), {
            weight: this.weight,
            style: this.style,
        });
        try {
            await face.load();
        } catch (cause) {
            throw new Error(`The font '${this.#name}' from '${this.#src}' cannot be read.`, {
                cause,
            });
        }
        document.fonts.add(face);
        this.#face = face;
    }

    /** Takes the font out of the page: texts go back to their fallback font when they are drawn again. */
    public dispose(): void {
        if (this.#face) document.fonts.delete(this.#face);
        this.#face = undefined;
    }
}
