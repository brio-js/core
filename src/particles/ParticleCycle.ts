import type { ParticleBurst } from "./particleTables";

// Slots of the clock
/** Seconds since the start of the cycle. */
const NOW = 0;
/** Particles due and not born yet (a fraction). */
const DUE = 1;
/** Seconds ago that the particle being born was due. @internal */
export const LATE = 2;
/** Particles born per second. @internal */
export const RATE = 3;

/** When particles are born. @internal */
export interface ParticleCycleOptions {
    readonly bursts?: readonly ParticleBurst[];
    readonly duration?: number;
    readonly loop?: boolean;
    readonly autoPlay?: boolean;
}

/**
 * Decides when the particles of an emitter are born: its rate, its bursts, and what `emit()` asked for. A particle due
 * in the middle of a frame is told how long ago that was, so a stream does not depend on the frame rate.
 *
 * @internal
 */
export class ParticleCycle {
    /** Numbers in an array, because a double that crosses a call would be an allocation. See `LATE` and `RATE`. */
    public readonly clock: Float64Array = new Float64Array(4);
    readonly #options: ParticleCycleOptions;
    readonly #spawn: () => void;
    #playing: boolean;
    /** Asked for by `emit()` since the last frame. */
    #asked: number = 0;

    /**
     * @param options Bursts, duration, loop and first state
     * @param spawn Adds one particle that was born `clock[LATE]` seconds ago
     */
    public constructor(options: ParticleCycleOptions, spawn: () => void) {
        this.#options = options;
        this.#spawn = spawn;
        this.#playing = options.autoPlay ?? true;
    }

    /** Whether the cycle runs. */
    public get isPlaying(): boolean {
        return this.#playing;
    }

    /** Whether more particles are due: the cycle runs, or `emit()` waits for the next frame. */
    public get isActive(): boolean {
        return this.#playing || this.#asked > 0;
    }

    /** Starts the cycle, from its beginning when it was stopped. */
    public play(): void {
        if (this.#playing) return;
        this.#playing = true;
        this.clock.fill(0);
    }

    /** Stops the births, with those asked for. */
    public stop(): void {
        this.#playing = false;
        this.#asked = 0;
    }

    /** Asks for `count` particles in the next frame. */
    public emit(count: number): void {
        this.#asked += Math.max(0, Math.floor(count));
    }

    /** Whether `run()` can give birth in a frame of `elapsed[0]` seconds. */
    public isDue(elapsed: ArrayLike<number>): boolean {
        return this.#asked > 0 || (this.#playing && elapsed[0] > 0);
    }

    /** Gives birth to the particles of the next `elapsed[0]` seconds, at `clock[RATE]` per second. */
    public run(elapsed: ArrayLike<number>): void {
        const clock = this.clock;
        clock[LATE] = 0;
        for (let i = 0; i < this.#asked; i++) this.#spawn();
        this.#asked = 0;
        const { duration = Infinity, loop = true, bursts } = this.#options;
        const rate = clock[RATE];
        let left = elapsed[0];
        // A cycle can end, and start again, inside a frame
        while (left > 0 && this.#playing) {
            const from = clock[NOW];
            const step = Math.min(left, duration - from);
            const to = from + step;
            left -= step;
            if (bursts) {
                for (let b = 0; b < bursts.length; b++) {
                    const { time, count } = bursts[b];
                    if (time < from || time >= to) continue;
                    clock[LATE] = to - time + left;
                    for (let i = 0; i < count; i++) this.#spawn();
                }
            }
            if (rate > 0) {
                clock[DUE] += rate * step;
                // Each is as old as the time since it was due, so a fast stream has no gaps between frames
                while (clock[DUE] >= 1) {
                    clock[DUE] -= 1;
                    clock[LATE] = clock[DUE] / rate + left;
                    this.#spawn();
                }
            }
            clock[NOW] = to;
            if (to < duration) continue;
            clock[NOW] = 0;
            if (!loop || !(duration > 0)) this.#playing = false;
        }
    }
}
