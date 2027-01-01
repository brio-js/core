import type { AssetFiles } from "../assets/assetFetch";
import { BrioConsole } from "../debugging/BrioConsole";

/**
 * What to do with an asset already loaded from the same source under the same name:
 *
 * - `"reuse"`: take the loaded one.
 * - `"replace"`: load the new one, then free every use of the old one; also when their sources differ.
 * - `"ignore"`: load the new one and keep the old one until its owner is released.
 */
export type BrioAssetCacheMode = "reuse" | "replace" | "ignore";

/**
 * What to do when an asset cannot be loaded: `"fail"` stops the load with an error; `"placeholder"` reports it and goes
 * on with a magenta image or box, or with silence.
 */
export type BrioAssetErrorPolicy = "fail" | "placeholder";

/** Options of one load, over the defaults of `game.loading`. */
export interface BrioLoadOptions {
    /** See `BrioLoadingTracker.cache`. */
    readonly cache?: BrioAssetCacheMode;
    /** See `BrioLoadingTracker.onError`. */
    readonly onError?: BrioAssetErrorPolicy;
    /** See `BrioLoadingTracker.retries`. */
    readonly retries?: number;
}

/** Kind of an asset. */
export type BrioAssetKind =
    | "sprite"
    | "spriteSheet"
    | "atlas"
    | "audio"
    | "font"
    | "model"
    | "mesh"
    | "material"
    | "shader"
    | "environment";

/** Where the load of an asset stands. */
export type BrioLoadingStatus = "loading" | "loaded" | "failed" | "placeholder";

/** One asset of the current load. */
export interface BrioLoadingItem {
    /** Name of the asset. */
    readonly name: string;
    /** Kind of the asset. */
    readonly kind: BrioAssetKind;
    /** Scene that asked for it, or `undefined` for the game. */
    readonly scene: string | undefined;
    /** Where it stands. */
    readonly status: BrioLoadingStatus;
    /** Bytes received of its files. Images and `<audio>` elements load by themselves and report none. */
    readonly bytesLoaded: number;
    /** Bytes of the files asked for so far, `0` while the server did not say. */
    readonly bytesTotal: number;
    /** Times it was tried, from `1`. */
    readonly attempts: number;
    /** Why it failed. */
    readonly error: unknown;
}

/** Events of `BrioLoadingTracker`. */
export type BrioLoadingEvent = "start" | "progress" | "end" | "error";

/** Listener of `BrioLoadingTracker.on()`. */
export type BrioLoadingListener = (item: BrioLoadingItem, loading: BrioLoadingTracker) => void;

/** Item being loaded, as `AssetLibrary` drives it. */
export interface LoadingTask {
    /** What listeners see. */
    readonly item: BrioLoadingItem;
    /** Reads the files of the asset, counting them. */
    readonly files: AssetFiles;
    /** Whether the last failure is one that trying again cannot fix (the server refused the file). */
    readonly hopeless: boolean;
    /** Counts one more try. */
    retry(): void;
    /** Ends the item. */
    settle(status: Exclude<BrioLoadingStatus, "loading">, error?: unknown): void;
}

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** Answers worth another try: timeouts, too many requests and failures of the server. */
function worthRetrying(status: number): boolean {
    return status === 408 || status === 429 || status >= 500;
}

/**
 * Follows what a game loads (`game.loading`): each asset with its progress and errors, and the defaults of every load.
 *
 * The totals cover the current load. They start over when something loads after everything had finished.
 *
 * @example
 * ```ts
 * game.loading.retries = 2;
 * game.loading.onError = "placeholder";
 * game.loading.urlModifier = (url) => `https://cdn.example.com/v3/${url}`;
 * game.loading.on("progress", () => bar.setValue(game.loading.ratio));
 * game.loading.on("error", (item) => console.warn(item.name, item.error));
 * ```
 */
export class BrioLoadingTracker {
    /**
     * What to do with an asset already loaded.
     *
     * @default "reuse"
     */
    public cache: BrioAssetCacheMode = "reuse";
    /**
     * What to do when an asset cannot be loaded.
     *
     * @default "fail"
     */
    public onError: BrioAssetErrorPolicy = "fail";
    /**
     * Times a failed asset is tried again. A file the server refuses (404, 403) is not.
     *
     * @default 0
     */
    public retries: number = 0;
    /**
     * Milliseconds before the first new try; each one after waits twice as long.
     *
     * @default 250
     */
    public retryDelay: number = 250;
    /** Changes the URL of every file before it loads (another host, a version in the query). Names keep the old one. */
    public urlModifier: ((url: string) => string) | undefined;

    readonly #items: Mutable<BrioLoadingItem>[] = [];
    readonly #listeners: Record<BrioLoadingEvent, Set<BrioLoadingListener>> = {
        start: new Set(),
        progress: new Set(),
        end: new Set(),
        error: new Set(),
    };
    /** Requests waiting for an answer, by URL, with how many want it. */
    readonly #requests = new Map<string, { answer: Promise<Response>; users: number }>();
    #active: number = 0;

    /** Assets of the current load, in the order they were asked for. */
    public get items(): readonly BrioLoadingItem[] {
        return this.#items;
    }

    /** Whether something is loading. */
    public get isLoading(): boolean {
        return this.#active > 0;
    }

    /** Assets of the current load. */
    public get total(): number {
        return this.#items.length;
    }

    /** Assets that finished, the ones that failed included. */
    public get finished(): number {
        return this.#items.length - this.#active;
    }

    /** Bytes received. */
    public get bytesLoaded(): number {
        return this.#items.reduce((sum, item) => sum + item.bytesLoaded, 0);
    }

    /** Bytes of the files asked for so far. */
    public get bytesTotal(): number {
        return this.#items.reduce((sum, item) => sum + item.bytesTotal, 0);
    }

    /** How much is done, from `0` to `1`: every asset weighs the same, and one that downloads counts in part. */
    public get ratio(): number {
        const total = this.#items.length;
        if (total === 0) return 1;
        let done = 0;
        for (const item of this.#items) {
            if (item.status !== "loading") done++;
            else if (item.bytesTotal > 0) {
                done += Math.min(1, item.bytesLoaded / item.bytesTotal);
            }
        }
        return done / total;
    }

    /**
     * Calls `listener` when an asset starts loading, receives data, finishes (`"end"`, also with a placeholder) or
     * cannot be loaded.
     *
     * @param event What to listen to
     * @param listener Called with the asset and this tracker
     * @returns Function that removes the listener
     * @example
     * ```ts
     * const off = game.loading.on("end", (item) => console.log(`${item.name}: ${item.status}`));
     * ```
     */
    public on(event: BrioLoadingEvent, listener: BrioLoadingListener): () => void {
        this.#listeners[event].add(listener);
        return () => {
            this.#listeners[event].delete(listener);
        };
    }

    /**
     * URL that is loaded for `url`.
     *
     * @param url URL given to an asset
     */
    public resolve(url: string): string {
        // The content of a data or blob URL is the URL itself
        if (!this.urlModifier || url.startsWith("data:") || url.startsWith("blob:")) return url;
        return this.urlModifier(url);
    }

    /**
     * Starts following an asset.
     *
     * @internal
     */
    public begin(name: string, kind: BrioAssetKind, scene: string | undefined): LoadingTask {
        if (this.#active === 0) this.#items.length = 0;
        const item: Mutable<BrioLoadingItem> = {
            name,
            kind,
            scene,
            status: "loading",
            bytesLoaded: 0,
            bytesTotal: 0,
            attempts: 1,
            error: undefined,
        };
        this.#items.push(item);
        this.#active++;
        this.#emit("start", item);
        let hopeless = false;
        const files: AssetFiles = {
            resolve: (url) => this.resolve(url),
            fetch: async (url) => {
                const response = await this.#request(this.resolve(url));
                if (!response.ok) hopeless = !worthRetrying(response.status);
                return this.#counted(response, item);
            },
        };
        return {
            item,
            files,
            get hopeless() {
                return hopeless;
            },
            retry: () => {
                item.attempts++;
                item.bytesLoaded = 0;
                item.bytesTotal = 0;
            },
            settle: (status, error) => {
                item.status = status;
                item.error = error;
                this.#active--;
                if (error !== undefined) this.#emit("error", item);
                if (status !== "failed") this.#emit("end", item);
            },
        };
    }

    #emit(event: BrioLoadingEvent, item: BrioLoadingItem): void {
        for (const listener of [...this.#listeners[event]]) {
            try {
                listener(item, this);
            } catch (error) {
                // A loading screen with a bug must not stop the load
                BrioConsole.report("error", `game.loading: a "${event}" listener failed.`, error);
            }
        }
    }

    /** Fetches `url`, or joins the request already on its way. */
    async #request(url: string): Promise<Response> {
        let request = this.#requests.get(url);
        if (!request) {
            request = { answer: fetch(url), users: 0 };
            this.#requests.set(url, request);
        }
        request.users++;
        let response: Response;
        try {
            response = await request.answer;
        } finally {
            if (this.#requests.get(url) === request) this.#requests.delete(url);
        }
        // Every joined request runs up to here before the first body is read, so the last one may keep the original
        return --request.users > 0 ? response.clone() : response;
    }

    /** `response` with a body that adds what it reads to `item`. */
    #counted(response: Response, item: Mutable<BrioLoadingItem>): Response {
        if (!response.ok || !response.body || typeof TransformStream === "undefined")
            return response;
        const declared = Number(response.headers.get("content-length") ?? 0);
        let expected = declared;
        let received = 0;
        item.bytesTotal += declared;
        const body = response.body.pipeThrough(
            new TransformStream<Uint8Array, Uint8Array>({
                transform: (chunk, controller) => {
                    received += chunk.byteLength;
                    item.bytesLoaded += chunk.byteLength;
                    // The declared size is the compressed one when the server compresses
                    if (declared > 0 && received > expected) {
                        item.bytesTotal += received - expected;
                        expected = received;
                    }
                    controller.enqueue(chunk);
                    this.#emit("progress", item);
                },
            }),
        );
        return new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
        });
    }
}
