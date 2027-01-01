import { parseCanvasColor, srgbToLinear } from "../rendering/color";
import { BROWSER_FILES, type AssetFiles } from "./assetFetch";
import { halfFloatPixels, halveImage, prefilterEnvironment } from "./environment/prefilter";
import { isRadianceFile, readRadianceFile, type LightImage } from "./environment/radianceFile";

/** Options of `BrioEnvironment`. */
export interface BrioEnvironmentOptions {
    /**
     * Turns the picture around the vertical axis, in radians: the middle of an image is at `-Z`, where a new camera looks.
     *
     * @default 0
     */
    readonly rotation?: number;
    /**
     * Multiplies the light of the picture, and its brightness as a sky.
     *
     * @default 1
     */
    readonly intensity?: number;
}

/** Colors of `BrioEnvironment.gradient()`, as `"#rrggbb"`, `"#rgb"` or `"rgb(r, g, b)"`. */
export interface BrioEnvironmentGradient {
    /** Color straight above. */
    readonly top: string;
    /** Color at the height of the eyes. */
    readonly horizon: string;
    /** Color straight below. */
    readonly bottom: string;
}

/** What the backends take from an environment. @internal */
export interface EnvironmentData {
    /** The picture as half floats, four numbers per pixel. */
    readonly sky: Uint16Array;
    readonly skyWidth: number;
    readonly skyHeight: number;
    /** The light texture (see `ENVIRONMENT_TILES`). */
    readonly light: Uint16Array;
    /** Its last tile, for the software renderer. */
    readonly diffuse: Float32Array;
}

/** Widest picture that is kept; WebGL2 devices take at least this much in practice. */
const MAX_SKY_WIDTH = 4096;
/** How long the preparation runs before the page may draw, in milliseconds. */
const SLICE = 8;

/** A lamp of the studio: middle, half width and height as seen from the middle of the room, and brightness. */
interface StudioLamp {
    readonly turn: number;
    readonly up: number;
    readonly width: number;
    readonly height: number;
    readonly light: readonly [number, number, number];
}

const STUDIO_LAMPS: readonly StudioLamp[] = [
    { turn: -0.9, up: 0.75, width: 0.45, height: 0.3, light: [9, 8.6, 8] },
    { turn: 1.1, up: 0.5, width: 0.16, height: 0.55, light: [5, 5.6, 6.4] },
    { turn: 2.7, up: 0.35, width: 0.6, height: 0.16, light: [4, 4, 4.2] },
];

/** Linear red, green and blue of a color. */
function linearColor(color: string): [number, number, number] {
    const channels = parseCanvasColor(color);
    if (!channels) {
        throw new TypeError(`'${color}' is not a color. Use "#rrggbb", "#rgb" or "rgb(r, g, b)".`);
    }
    return [
        srgbToLinear(channels[0] / 255),
        srgbToLinear(channels[1] / 255),
        srgbToLinear(channels[2] / 255),
    ];
}

/** Fills a panorama: `light` writes the color for a turn from `-Z` to the right and a height angle. */
function paint(light: (turn: number, up: number, out: number[]) => void): LightImage {
    const width = 256;
    const height = 128;
    const data = new Float32Array(width * height * 3);
    const color = [0, 0, 0];
    for (let y = 0, o = 0; y < height; y++) {
        const up = (0.5 - (y + 0.5) / height) * Math.PI;
        for (let x = 0; x < width; x++, o += 3) {
            light(((x + 0.5) / width - 0.5) * 2 * Math.PI, up, color);
            data.set(color, o);
        }
    }
    return { data, width, height };
}

/** Light of a smooth sky. */
function gradientImage(colors: BrioEnvironmentGradient): LightImage {
    const top = linearColor(colors.top);
    const horizon = linearColor(colors.horizon);
    const bottom = linearColor(colors.bottom);
    return paint((_, up, out) => {
        const far = up > 0 ? top : bottom;
        // The color of the horizon is a band, as the thicker air there makes it
        const share = Math.sqrt(Math.abs(Math.sin(up)));
        for (let c = 0; c < 3; c++) out[c] = horizon[c] + (far[c] - horizon[c]) * share;
    });
}

/** Light of a grey room with three lamps. */
function studioImage(): LightImage {
    return paint((turn, up, out) => {
        const wall = 0.22 + 0.28 * Math.max(0, Math.sin(up)) - 0.12 * Math.max(0, -Math.sin(up));
        out.fill(wall);
        for (const lamp of STUDIO_LAMPS) {
            let across = Math.abs(turn - lamp.turn);
            if (across > Math.PI) across = 2 * Math.PI - across;
            // Soft edges, which also keep the lamps the same at every resolution
            const edge = Math.max(across / lamp.width, Math.abs(up - lamp.up) / lamp.height);
            const inside = Math.min(1, Math.max(0, (1.1 - edge) / 0.2));
            for (let c = 0; c < 3; c++) out[c] += lamp.light[c] * inside;
        }
    });
}

/** Turns `image` and multiplies its light. */
function adjust(image: LightImage, { rotation = 0, intensity = 1 }: BrioEnvironmentOptions): void {
    const { data, width } = image;
    const turned = Math.round((rotation / (2 * Math.PI)) * width) % width;
    const shift = (turned < 0 ? turned + width : turned) * 3;
    const row = width * 3;
    if (shift > 0) {
        const start = new Float32Array(shift);
        for (let o = 0; o < data.length; o += row) {
            start.set(data.subarray(o, o + shift));
            data.copyWithin(o, o + shift, o + row);
            data.set(start, o + row - shift);
        }
    }
    const scale = Math.max(0, intensity);
    if (scale !== 1) for (let i = 0; i < data.length; i++) data[i] *= scale;
}

/** Light of a picture of plain colors (PNG, JPEG, WebP). */
async function readPicture(bytes: Uint8Array<ArrayBuffer>): Promise<LightImage> {
    const bitmap = await createImageBitmap(new Blob([bytes]), { colorSpaceConversion: "none" });
    const { width, height } = bitmap;
    const canvas =
        typeof OffscreenCanvas !== "undefined"
            ? new OffscreenCanvas(width, height)
            : Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true }) as
        | CanvasRenderingContext2D
        | OffscreenCanvasRenderingContext2D
        | null;
    if (!context) throw new Error("its pixels cannot be read here");
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const pixels = context.getImageData(0, 0, width, height).data;
    const linear = Float32Array.from({ length: 256 }, (_, i) => srgbToLinear(i / 255));
    const data = new Float32Array(width * height * 3);
    for (let i = 0, o = 0; i < pixels.length; i += 4) {
        data[o++] = linear[pixels[i]];
        data[o++] = linear[pixels[i + 1]];
        data[o++] = linear[pixels[i + 2]];
    }
    return { data, width, height };
}

/**
 * The light that comes from everywhere around a place: a panorama that lights the objects of a `BrioCamera3D`
 * (`camera.environment`), shows in their shiny surfaces, and can be drawn behind them (`camera.sky`).
 *
 * It comes from an equirectangular picture, twice as wide as high: a Radiance file (`.hdr`), whose light can be brighter than
 * white, or a PNG, JPEG or WebP. `BrioEnvironment.studio()` and `BrioEnvironment.gradient()` need no file. The light is
 * prepared while the asset loads, so the frames of the game only read two textures.
 *
 * @example
 * ```ts
 * const harbor = new BrioEnvironment("env_harbor", "./assets/harbor.hdr");
 * game.preload(() => [harbor]).load(() => {
 *     const camera = new BrioCamera3D("cam_main", { toneMapping: "aces" });
 *     camera.environment = harbor;
 *     camera.sky = harbor;
 *     return [camera];
 * });
 * ```
 */
export class BrioEnvironment {
    readonly #name: string;
    readonly #src: string;
    readonly #options: BrioEnvironmentOptions;
    #data: EnvironmentData | undefined;
    #loading: Promise<void> | undefined;

    /**
     * Creates an environment from a picture, for `game.preload()`.
     *
     * @param name Unique identifier of the asset
     * @param src URL of the picture
     * @param options Turn and brightness
     */
    constructor(name: string, src: string, options: BrioEnvironmentOptions = {}) {
        this.#name = name;
        this.#src = src;
        this.#options = options;
    }

    /**
     * A bright room with three lamps, which suits anything that is shown on its own. It is ready at once.
     *
     * @param name Unique identifier of the asset
     * @param options Turn and brightness
     * @example
     * ```ts
     * camera.environment = BrioEnvironment.studio("env_studio");
     * ```
     */
    public static studio(name: string, options: BrioEnvironmentOptions = {}): BrioEnvironment {
        return BrioEnvironment.#made(name, studioImage(), options);
    }

    /**
     * A smooth sky of three colors. It is ready at once.
     *
     * @param name Unique identifier of the asset
     * @param colors Colors above, at the horizon and below
     * @param options Turn and brightness
     * @throws {TypeError} When a color cannot be read
     * @example
     * ```ts
     * camera.sky = BrioEnvironment.gradient("env_dusk", { top: "#20304f", horizon: "#f0a070", bottom: "#2a2420" });
     * camera.environment = camera.sky;
     * ```
     */
    public static gradient(
        name: string,
        colors: BrioEnvironmentGradient,
        options: BrioEnvironmentOptions = {},
    ): BrioEnvironment {
        return BrioEnvironment.#made(name, gradientImage(colors), options);
    }

    /**
     * An environment from light that a game computes. It is ready at once.
     *
     * @param name Unique identifier of the asset
     * @param data Linear red, green and blue of each pixel of a panorama, in rows from the top; `1` is white, and more is
     *     brighter. Read once
     * @param width Width in pixels
     * @param height Height in pixels
     * @param options Turn and brightness
     * @throws {Error} When `data` does not have `width * height * 3` numbers
     */
    public static fromData(
        name: string,
        data: Float32Array,
        width: number,
        height: number,
        options: BrioEnvironmentOptions = {},
    ): BrioEnvironment {
        if (!(width > 0 && height > 0) || data.length !== width * height * 3) {
            throw new Error(
                `BrioEnvironment.fromData('${name}'): ${width}x${height} pixels need ${width * height * 3} numbers, got ${data.length}.`,
            );
        }
        return BrioEnvironment.#made(name, { data: data.slice(), width, height }, options);
    }

    static #made(
        name: string,
        image: LightImage,
        options: BrioEnvironmentOptions,
    ): BrioEnvironment {
        const environment = new BrioEnvironment(name, "", options);
        environment.#prepareNow(image);
        return environment;
    }

    /** Unique identifier of the asset. */
    public get name(): string {
        return this.#name;
    }

    /** URL of the picture; empty for an environment made in code. */
    public get src(): string {
        return this.#src;
    }

    /** Turn around the vertical axis, in radians. */
    public get rotation(): number {
        return this.#options.rotation ?? 0;
    }

    /** What the light of the picture is multiplied by. */
    public get intensity(): number {
        return this.#options.intensity ?? 1;
    }

    /** Whether cameras can use it. One that is not loaded lights nothing. */
    public get isLoaded(): boolean {
        return this.#data !== undefined;
    }

    /** What the backends upload. @internal */
    public get data(): EnvironmentData | undefined {
        return this.#data;
    }

    /**
     * Reads the picture and prepares its light, in short steps that leave the page free to draw.
     *
     * @param files How the file is read (`game.preload()` passes its own)
     * @throws {Error} When the picture cannot be read
     */
    public load(files: AssetFiles = BROWSER_FILES): Promise<void> {
        if (this.#data) return Promise.resolve();
        this.#loading ??= this.#load(files).finally(() => {
            this.#loading = undefined;
        });
        return this.#loading;
    }

    async #load(files: AssetFiles): Promise<void> {
        const response = await files.fetch(this.#src);
        if (!response.ok) {
            throw new Error(
                `Error loading the environment '${this.#name}': HTTP ${response.status}`,
            );
        }
        const bytes = new Uint8Array(await response.arrayBuffer());
        let image: LightImage;
        try {
            image = isRadianceFile(bytes) ? readRadianceFile(bytes) : await readPicture(bytes);
        } catch (cause) {
            throw new Error(
                `The environment '${this.#name}' from '${this.#src}' cannot be read: ${String(cause)}`,
                { cause },
            );
        }
        const steps = this.#prepare(image);
        let start = performance.now();
        for (let step = steps.next(); ; step = steps.next()) {
            if (step.done) {
                this.#data = step.value;
                return;
            }
            if (performance.now() - start < SLICE) continue;
            await new Promise((resolve) => setTimeout(resolve, 0));
            start = performance.now();
        }
    }

    #prepareNow(image: LightImage): void {
        const steps = this.#prepare(image);
        let step = steps.next();
        while (!step.done) step = steps.next();
        this.#data = step.value;
    }

    *#prepare(source: LightImage): Generator<void, EnvironmentData> {
        adjust(source, this.#options);
        let image = source;
        while (image.width > MAX_SKY_WIDTH) {
            image = halveImage(image);
            yield;
        }
        const { light, diffuse } = yield* prefilterEnvironment(image);
        return {
            sky: halfFloatPixels(image),
            skyWidth: image.width,
            skyHeight: image.height,
            light,
            diffuse,
        };
    }

    /** Takes a plain magenta place, for a picture that failed to load. @internal Used by `game.preload()`. */
    public usePlaceholder(): void {
        this.#prepareNow(gradientImage({ top: "#ff00ff", horizon: "#ff00ff", bottom: "#200020" }));
    }

    /**
     * Frees the picture and its light, which `load()` reads again. An environment made in code keeps them. The GPU copies go
     * with `game.unloadAsset()`.
     */
    public dispose(): void {
        if (this.#src) this.#data = undefined;
    }
}
