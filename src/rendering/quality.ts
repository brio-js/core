import { BrioConsole } from "../debugging/BrioConsole";

/** Names of the ready-made quality settings (see `BRIO_QUALITY`). */
export type BrioQualityLevel = "low" | "medium" | "high";

/**
 * What a game draws with less detail on a slow machine (`game.rendering.quality`). Each field works on top of what the
 * game, its cameras and its lights ask for, and a field left out changes nothing.
 */
export interface BrioQualitySettings {
    /** Multiplies `game.rendering.renderScale`, the resolution of the 3D passes (defaults to `1`). */
    renderScale?: number;
    /**
     * Most canvas pixels per logical pixel, on top of `BrioGameConfig.maxPixelRatio`. It limits the 2D layers and texts too.
     * Without effect on a game that sets a `pixelRatio` of its own, such as pixel art. No limit if left out.
     */
    maxPixelRatio?: number;
    /** Whether lights cast shadows (defaults to `true`). */
    shadows?: boolean;
    /** Multiplies the resolution of every shadow map, from `0.125` to `1` (the default). */
    shadowResolution?: number;
    /** Multiplies `game.rendering.lod.bias`: below `1`, objects with a `BrioLOD` change to simpler meshes sooner. */
    lodBias?: number;
    /**
     * Effects of the cameras that are drawn: `"all"` (the default), `"light"` for all but `BrioBloom`, which takes many passes
     * and not one, or `"none"`. The tone mapping of the game does not depend on it.
     */
    effects?: "all" | "light" | "none";
}

/**
 * The settings behind `"low"`, `"medium"` and `"high"`, to start from.
 *
 * @example
 * ```ts
 * game.rendering.quality = { ...BRIO_QUALITY.low, shadows: false };
 * ```
 */
export const BRIO_QUALITY: Readonly<Record<BrioQualityLevel, Readonly<BrioQualitySettings>>> =
    /* @__PURE__ */ Object.freeze({
        low: /* @__PURE__ */ Object.freeze({
            renderScale: 0.6,
            maxPixelRatio: 1,
            shadowResolution: 0.5,
            lodBias: 0.5,
            effects: "light",
        } as const),
        medium: /* @__PURE__ */ Object.freeze({
            renderScale: 0.8,
            maxPixelRatio: 1.5,
            shadowResolution: 0.5,
            lodBias: 0.75,
            effects: "all",
        } as const),
        high: /* @__PURE__ */ Object.freeze({} as const),
    });

let warned = false;

/**
 * The settings that `quality` stands for. An unknown value, such as one that an older version of a game stored, counts as
 * `"high"`.
 *
 * @internal
 */
export function qualitySettings(
    quality: BrioQualityLevel | BrioQualitySettings | undefined,
): Readonly<BrioQualitySettings> {
    if (quality === undefined) return BRIO_QUALITY.high;
    if (typeof quality === "object" && quality !== null) return quality;
    if (quality === "low" || quality === "medium" || quality === "high")
        return BRIO_QUALITY[quality];
    if (!warned) {
        warned = true;
        BrioConsole.report(
            "warn",
            `game.rendering.quality: '${String(quality)}' is not "low", "medium" or "high"; the game is drawn with "high".`,
        );
    }
    return BRIO_QUALITY.high;
}
