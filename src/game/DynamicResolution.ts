import { MIN_RENDER_SCALE } from "../rendering/contracts/RenderBackend";

/** Settings of `game.rendering.dynamicResolution`. */
export interface BrioDynamicResolutionSettings {
    /** Longest frame time the game should have, in milliseconds (defaults to `16.7`, 60 frames per second). */
    targetFrameTime?: number;
    /** Smallest render scale (defaults to `0.5`; at least `0.25`). */
    minScale?: number;
    /** Largest render scale (defaults to `1`). */
    maxScale?: number;
}

/** Share of the target a frame may take longer before the scale goes down: refresh intervals are never exact. */
const TOLERANCE = 1.15;
/** Seconds of slow frames before the scale goes down. */
const SLOW_SECONDS = 0.25;
/** Seconds of frames on time before the scale goes up, the first time. */
const CALM_SECONDS = 2;
/** The wait before going up doubles each time the scale had to come back down, until this. */
const MAX_CALM_SECONDS = 32;
/** Seconds after going up in which slow frames count as caused by it. */
const TRIAL_SECONDS = 2;
/** A frame longer than this many seconds is a hidden page or a load, not a slow scene. */
const LONGEST_FRAME = 0.25;
const STEP = 0.1;

/**
 * Chooses a render scale from the time between frames. Down in steps as soon as frames are late, up again after a
 * calm period. The browser shows frames at a fixed rate, so a game that is on time never says how much time is left:
 * the only way to know whether a larger scale fits is to try it, and the period before the next try grows with every
 * failed one.
 *
 * @internal
 */
export class DynamicResolution {
    #scale: number = 1;
    #slow: number = 0;
    #calm: number = 0;
    #wait: number = CALM_SECONDS;
    #sinceRaise: number = Infinity;

    /** Scale to render with. */
    public get scale(): number {
        return this.#scale;
    }

    /** Goes back to the largest scale, for a new scene or a change of the settings. */
    public reset(): void {
        this.#scale = 1;
        this.#slow = 0;
        this.#calm = 0;
        this.#wait = CALM_SECONDS;
        this.#sinceRaise = Infinity;
    }

    /**
     * Counts one frame.
     *
     * @param seconds Time since the previous frame
     * @param settings Settings of the game
     */
    public update(seconds: number, settings: Readonly<BrioDynamicResolutionSettings>): void {
        const min = Math.max(MIN_RENDER_SCALE, Math.min(1, settings.minScale ?? 0.5));
        const max = Math.max(min, Math.min(1, settings.maxScale ?? 1));
        this.#scale = Math.max(min, Math.min(max, this.#scale));
        if (!(seconds > 0) || seconds > LONGEST_FRAME) return;
        this.#sinceRaise += seconds;
        const target = Math.max(1, settings.targetFrameTime ?? 1000 / 60) / 1000;
        if (seconds > target * TOLERANCE) {
            this.#slow += seconds;
            this.#calm = 0;
            if (this.#slow < SLOW_SECONDS || this.#scale <= min) return;
            if (this.#sinceRaise < TRIAL_SECONDS) {
                this.#wait = Math.min(MAX_CALM_SECONDS, this.#wait * 2);
            }
            this.#change(-STEP, min, max);
            this.#sinceRaise = Infinity;
            return;
        }
        // One late frame among many on time is not a slow scene
        this.#slow = Math.max(0, this.#slow - seconds);
        this.#calm += seconds;
        if (this.#calm < this.#wait || this.#scale >= max) return;
        this.#change(STEP, min, max);
        this.#sinceRaise = 0;
    }

    #change(step: number, min: number, max: number): void {
        this.#slow = 0;
        this.#calm = 0;
        this.#scale = Math.max(min, Math.min(max, Math.round((this.#scale + step) * 100) / 100));
    }
}
