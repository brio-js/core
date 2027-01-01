import type { BrioDialogue, BrioObject3D, BrioStorage, BrioTextReveal } from "../src/index";
import type { MarshProbe } from "./action";
import type { MarketProbe } from "./market";
import type { IslesProbe } from "./platformer";

/**
 * Values the e2e pages and page scripts put on `window`, so the specs read them with their types. Each page sets only
 * its own, so they are optional: read them through `window.__must()`.
 */
declare global {
    interface Window {
        /** The text reveal of the visual novel example. */
        brioReveal?: BrioTextReveal;
        /** Its dialogue, and the lines read so far. */
        brioDialogue?: BrioDialogue;
        brioBacklog?: { speaker: string; text: string }[];
        /** State of the meadow example. */
        meadow?: {
            walk: { x: number };
            wind: { value: number };
            flowers: { x: number; swing: { value: number } }[];
        };
        /** The storage class, exposed by the file storage spec. */
        BrioStorage?: typeof BrioStorage;
        /** Reports what a page observed (clicks, input states), for the DOM root and touch specs. */
        probe?: () => Record<string, unknown>;
        /** Interface messages a page logged. */
        uiLog?: string[];
        /** The WebGL2 context of the backend, captured by the orbit gallery spec. */
        __brioBackendGL?: WebGL2RenderingContext;
        /** The context-loss extension of that context. */
        __brioLoseContext?: WEBGL_lose_context;
        /** The ground and the robot of the uneven steps example. */
        steps?: {
            groundAt(x: number, z: number): { height: number };
            hero(): BrioObject3D;
        };
        /** The platform game example. */
        isles?: IslesProbe;
        /** The 2D action example. */
        marsh?: MarshProbe;
        /** The dense level example. */
        market?: MarketProbe;
        /** Runs `n` frames of the heap scenario. */
        __run?: (n: number) => void;
    }
}

export {};
