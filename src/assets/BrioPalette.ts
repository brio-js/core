import { BrioConsole } from "../debugging/BrioConsole";
import type { BrioSystem } from "../game/BrioSystems";
import { parseTint } from "../rendering/color";

type Surface = HTMLCanvasElement | OffscreenCanvas;

/** Most colors of a palette. */
const MAX_COLORS = 256;

/** A copy of an image with the colors of a palette. */
interface Picture {
    readonly surface: Surface;
    readonly context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
    readonly image: ImageData;
    /** Pixels of the image that have a color of the palette, and which one. */
    readonly positions: Uint32Array;
    readonly indexes: Uint8Array;
    /** Version of the palette that it was drawn with. */
    version: number;
}

/** A run of colors that move round. */
interface Cycle {
    readonly first: number;
    readonly length: number;
    readonly rate: number;
}

let versions = 0;

/**
 * The colors of a pixel-art image, to be swapped without another file: a second player in other clothes, a hit flash, day
 * and night, or water and lava whose colors move (`cycle()`). A 2D object takes it in `palette`; many objects can share one.
 *
 * Only pixels of exactly the colors listed change, so save the image without compression losses and without smoothing.
 * Each image and palette pair is drawn once more on a canvas when a color changes, which suits small sheets: a palette that
 * cycles on a very large image costs time in every step.
 *
 * @example
 * ```ts
 * const blueTeam = new BrioPalette(["#d03030", "#801818"]); // the colors in the image
 * blueTeam.setColors(["#3050d0", "#182880"]);
 * rival.palette = blueTeam;
 *
 * const water = new BrioPalette(["#1040a0", "#1850b0", "#2060c0", "#2870d0"]).cycle(0, 3, 6);
 * game.systems.add(water); // moves its colors
 * river.palette = water;
 * ```
 */
export class BrioPalette implements BrioSystem {
    /** Label of the palette among the systems of a game. */
    public readonly name: string = "BrioPalette";
    /** Phase in which a game moves the colors. */
    public readonly phase = "update";
    /** Whether the colors of `cycle()` move. */
    public enabled: boolean = true;
    /** Colors in the images, as `0xRRGGBB`. */
    readonly #source: Uint32Array;
    readonly #colors: Uint32Array;
    readonly #cycles: Cycle[] = [];
    /** Seconds that the colors have moved for, in an array because a fraction in a field is allocated at each write. */
    readonly #time = new Float64Array(1);
    /** Steps that each cycle has taken. */
    readonly #steps: number[] = [];
    #version: number = ++versions;
    #changed: boolean = false;
    #pictures = new WeakMap<HTMLImageElement, Picture | null>();

    /**
     * Creates a palette that leaves the images as they are until a color is changed.
     *
     * @param colors Colors of the image, `"#rrggbb"`, `"#rgb"` or `"rgb(r, g, b)"`, at most 256
     * @throws {TypeError} When a color cannot be read
     * @throws {RangeError} When there are too many
     */
    public constructor(colors: readonly string[]) {
        if (colors.length > MAX_COLORS) {
            throw new RangeError(
                `BrioPalette: ${colors.length} colors; the most is ${MAX_COLORS}.`,
            );
        }
        this.#source = Uint32Array.from(colors, parseTint);
        this.#colors = this.#source.slice();
    }

    /** Number of colors. */
    public get size(): number {
        return this.#source.length;
    }

    /**
     * Reads the color that stands for one of the image, before `cycle()` moves it.
     *
     * @param index Place in the list given to the constructor
     * @returns The color as `"#rrggbb"`
     * @throws {RangeError} When there is no such color
     */
    public getColor(index: number): string {
        this.#check(index);
        return `#${this.#colors[index].toString(16).padStart(6, "0")}`;
    }

    /**
     * Shows one color of the image as another.
     *
     * @param index Place in the list given to the constructor
     * @param color New color, `"#rrggbb"`, `"#rgb"` or `"rgb(r, g, b)"`
     * @returns This palette
     * @throws {RangeError} When there is no such color
     * @throws {TypeError} When the color cannot be read
     */
    public setColor(index: number, color: string): this {
        this.#check(index);
        const value = parseTint(color);
        if (this.#colors[index] === value) return this;
        this.#colors[index] = value;
        this.#touch();
        return this;
    }

    /**
     * Shows the first colors of the image as others.
     *
     * @param colors New colors, in the order given to the constructor
     * @returns This palette
     */
    public setColors(colors: readonly string[]): this {
        for (let i = 0; i < colors.length; i++) this.setColor(i, colors[i]);
        return this;
    }

    /**
     * Gives the images their own colors again and stops every cycle.
     *
     * @returns This palette
     */
    public reset(): this {
        this.#colors.set(this.#source);
        this.#cycles.length = 0;
        this.#steps.length = 0;
        this.#time[0] = 0;
        this.#touch();
        return this;
    }

    /**
     * Moves a run of colors round, each to the place of the next one, for water, lava and lights. The colors move while the
     * palette is a system of the game (`game.systems.add(palette)`), or in calls of `update()`.
     *
     * @param first Index of the first color of the run
     * @param last Index of the last one
     * @param rate Steps per second; negative to move the other way
     * @returns This palette
     * @throws {RangeError} When there are no such colors
     */
    public cycle(first: number, last: number, rate: number): this {
        this.#check(first);
        this.#check(last);
        if (last <= first) throw new RangeError("BrioPalette.cycle: 'last' comes after 'first'.");
        this.#cycles.push({ first, length: last - first + 1, rate });
        this.#steps.push(0);
        return this;
    }

    /**
     * Moves the colors of `cycle()`.
     *
     * @param deltaTime Seconds since the last call
     */
    public update(deltaTime: number): void {
        const cycles = this.#cycles;
        if (cycles.length === 0) return;
        this.#time[0] += deltaTime;
        let moved = false;
        for (let i = 0; i < cycles.length; i++) {
            // A tenth and a tenth are a little less than two tenths
            const steps = Math.floor(this.#time[0] * cycles[i].rate + 1e-6);
            if (steps === this.#steps[i]) continue;
            this.#steps[i] = steps;
            moved = true;
        }
        if (moved) this.#touch();
    }

    /**
     * Changes with the colors shown; `-1` while they are those of the images.
     *
     * @internal
     */
    public get version(): number {
        return this.#changed ? this.#version : -1;
    }

    /**
     * `element` with the colors of the palette, or itself when it has none of them or cannot be read.
     *
     * @internal
     */
    public pictureOf(element: HTMLImageElement): HTMLImageElement | Surface {
        if (!this.#changed || !element.complete || !(element.naturalWidth > 0)) return element;
        let picture = this.#pictures.get(element);
        if (picture === undefined) {
            picture = this.#read(element);
            this.#pictures.set(element, picture);
            // The element shows another picture from now on
            element.addEventListener("load", () => this.#pictures.delete(element), { once: true });
        }
        if (picture === null) return element;
        if (picture.version !== this.#version) this.#paint(picture);
        return picture.surface;
    }

    #check(index: number): void {
        if (!Number.isInteger(index) || index < 0 || index >= this.#source.length) {
            throw new RangeError(
                `BrioPalette: there is no color ${index} among ${this.#source.length}.`,
            );
        }
    }

    #touch(): void {
        this.#version = ++versions;
        this.#changed = true;
    }

    #read(element: HTMLImageElement): Picture | null {
        const width = element.naturalWidth;
        const height = element.naturalHeight;
        const surface =
            typeof OffscreenCanvas !== "undefined"
                ? new OffscreenCanvas(width, height)
                : document.createElement("canvas");
        surface.width = width;
        surface.height = height;
        const context = surface.getContext("2d") as
            | CanvasRenderingContext2D
            | OffscreenCanvasRenderingContext2D
            | null;
        if (!context) return null;
        let image: ImageData;
        try {
            context.drawImage(element, 0, 0);
            image = context.getImageData(0, 0, width, height);
        } catch (error) {
            BrioConsole.report(
                "warn",
                `BrioPalette: the pixels of '${element.src}' cannot be read, so it keeps its colors. An image of another site needs CORS headers. ${String(error)}`,
            );
            return null;
        }
        const places = new Map<number, number>();
        for (let i = this.#source.length - 1; i >= 0; i--) places.set(this.#source[i], i);
        const data = image.data;
        const positions: number[] = [];
        const indexes: number[] = [];
        for (let at = 0; at < data.length; at += 4) {
            if (data[at + 3] === 0) continue;
            const index = places.get((data[at] << 16) | (data[at + 1] << 8) | data[at + 2]);
            if (index === undefined) continue;
            positions.push(at);
            indexes.push(index);
        }
        if (positions.length === 0) return null;
        return {
            surface,
            context,
            image,
            positions: Uint32Array.from(positions),
            indexes: Uint8Array.from(indexes),
            version: -1,
        };
    }

    #paint(picture: Picture): void {
        const shown = this.#colors.slice();
        for (let c = 0; c < this.#cycles.length; c++) {
            const { first, length } = this.#cycles[c];
            const steps = this.#steps[c];
            for (let i = 0; i < length; i++) {
                const from = (((i - steps) % length) + length) % length;
                shown[first + i] = this.#colors[first + from];
            }
        }
        const { image, positions, indexes } = picture;
        const data = image.data;
        for (let i = 0; i < positions.length; i++) {
            const color = shown[indexes[i]];
            const at = positions[i];
            data[at] = color >> 16;
            data[at + 1] = (color >> 8) & 255;
            data[at + 2] = color & 255;
        }
        picture.context.putImageData(image, 0, 0);
        picture.version = this.#version;
    }
}
