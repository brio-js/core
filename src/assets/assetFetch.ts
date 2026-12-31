/** Fetches a file of an asset. */
export type AssetFetch = (url: string) => Promise<Response>;

/** Plain `fetch()`, for assets loaded without a game. */
export const browserFetch: AssetFetch = (url) => fetch(url);

/**
 * How the files of an asset are read. The ones of a game (`game.loading`) rewrite URLs, count bytes and share a file
 * requested twice at the same time.
 */
export interface AssetFiles {
    /** Fetches a file, by the URL the asset was given. */
    readonly fetch: AssetFetch;
    /** URL to load for `url`, for elements that load by themselves (images, `<audio>`). */
    resolve(url: string): string;
}

/** Reads files as they are, for assets loaded without a game. */
export const BROWSER_FILES: AssetFiles = { fetch: browserFetch, resolve: (url) => url };

/** Side of the placeholder squares, in pixels. */
const CHECK = 16;

/**
 * Data URL of the image drawn in place of one that failed to load: magenta and black squares, easy to find in a game.
 *
 * @internal
 * @param width Width in pixels
 * @param height Height in pixels
 */
export function placeholderImage(width: number, height: number): string {
    const w = Math.max(1, Math.round(width));
    const h = Math.max(1, Math.round(height));
    const svg =
        `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">` +
        `<defs><pattern id="p" width="${CHECK}" height="${CHECK}" patternUnits="userSpaceOnUse">` +
        `<rect width="${CHECK}" height="${CHECK}" fill="#000"/>` +
        `<path d="M0 0h${CHECK / 2}v${CHECK}h${CHECK / 2}v-${CHECK / 2}H0z" fill="#f0f"/>` +
        `</pattern></defs><rect width="100%" height="100%" fill="url(#p)"/></svg>`;
    return `data:image/svg+xml,${encodeURIComponent(svg)}`;
}

/** One silent sample, played in place of a sound that failed to load. */
export const SILENT_WAV =
    "data:audio/wav;base64,UklGRiYAAABXQVZFZm10IBAAAAABAAEAQB8AAIA+AAACABAAZGF0YQIAAAAAAA==";
