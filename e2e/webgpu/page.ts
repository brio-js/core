import type {
    AntialiasMode,
    BrioGame,
    BrioModel,
    BrioShaderOptions,
    RenderBackend,
} from "../../src/index";
import type { BrioSkinBindOptions } from "../../src/animation/BrioSkinBinder";
import type { WebGPUBackend } from "../../src/rendering/WebGPUBackend";

/** Result of `compare()` in `e2e/pages/parity.js`. */
export interface Comparison {
    /** Number of pixels of the image. */
    pixels: number;
    /** Pixels with a channel that differs by more than 2 levels. */
    off2: number;
    /** Pixels with a channel that differs by more than 8 levels. */
    off8: number;
    /** Largest difference of a channel. */
    max: number;
    /** Largest difference away from edges. */
    flatMax: number;
    /** Distinct colors of the first image. */
    colors: number;
}

/** A scene of `e2e/pages/parity.js`. */
export interface ParityScene {
    size?: [number, number];
    /** `"3d"` by default. */
    dimension?: "3d" | "hybrid";
    /** Pixels each pixel of the smaller image covers, for scenes with a render scale. */
    reach?: number;
    preload: Parameters<BrioGame["preload"]>[0];
    load: (game: BrioGame) => ReturnType<Parameters<BrioGame["load"]>[0]>;
}

/** Module `e2e/pages/parity.js`, imported inside the page. */
export interface ParityPage {
    B: typeof import("../../src/index");
    WebGPUBackend: typeof WebGPUBackend;
    scenes: Record<string, ParityScene>;
    /** A tube bound to three bones, with a texture and the clip `bend`, as a model. */
    boundTube(name: string, options?: BrioSkinBindOptions): BrioModel;
    /** The scene of models with a tube at the end of their clip `bend`. */
    bentRow(models: readonly BrioModel[]): ParityScene;
    disableAntialiasing(): void;
    setAntialias(mode: AntialiasMode): void;
    useCompatibilityDevice(): void;
    settle(backend: RenderBackend | undefined): Promise<void>;
    start(scene: ParityScene, backend: string): Promise<BrioGame>;
    startShader(options: BrioShaderOptions | undefined, backend: string): Promise<BrioGame>;
    pixels(game: BrioGame): ImageData;
    compare(a: ImageData, b: ImageData): Comparison;
    compareScene(name: string): Promise<
        Comparison & {
            drawCalls: [number, number];
            triangles: [number, number];
            images: [string, string];
        }
    >;
    decode(url: string): Promise<ImageData>;
}
