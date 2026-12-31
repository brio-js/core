/** How a spring moves. */
export interface BrioSpringOptions {
    /** Oscillations per second of the undamped spring: higher is stiffer and faster (defaults to `2`). */
    frequency?: number;
    /**
     * Damping ratio: `1` arrives as fast as possible without passing the target (default), less swings around it, more
     * creeps toward it, and `0` never stops.
     */
    damping?: number;
}

/**
 * Advances damped springs by the exact solution of their equation, so the result does not depend on how `step[0]` is
 * split and no step is too long. The step travels in an array because V8 boxes fractional arguments.
 *
 * @param values Current values, updated
 * @param velocities Velocity of each value, updated
 * @param targets Value each spring pulls to
 * @param step Seconds to advance, in slot 0
 * @param options Frequency and damping
 * @internal
 */
export function stepSprings(
    values: Float64Array,
    velocities: Float64Array,
    targets: Float64Array,
    step: ArrayLike<number>,
    options: Readonly<Required<BrioSpringOptions>>,
): void {
    const dt = step[0];
    const w = 2 * Math.PI * options.frequency;
    if (!(dt > 0) || !(w > 0)) return;
    const zeta = Math.max(0, options.damping);
    const decay = zeta * w;
    let c: number;
    // sin(rate * dt) / rate, or its limit and hyperbolic counterpart, with the decay already in it
    let s: number;
    if (Math.abs(zeta - 1) < 1e-6) {
        c = Math.exp(-decay * dt);
        s = c * dt;
    } else if (zeta < 1) {
        const rate = w * Math.sqrt(1 - zeta * zeta);
        const e = Math.exp(-decay * dt);
        c = e * Math.cos(rate * dt);
        s = (e * Math.sin(rate * dt)) / rate;
    } else {
        const rate = w * Math.sqrt(zeta * zeta - 1);
        const slow = Math.exp((rate - decay) * dt);
        const fast = Math.exp((-rate - decay) * dt);
        c = (slow + fast) / 2;
        s = (slow - fast) / (2 * rate);
    }
    for (let i = 0; i < values.length; i++) {
        const x = values[i] - targets[i];
        const v = velocities[i];
        values[i] = targets[i] + x * c + (v + decay * x) * s;
        velocities[i] = v * c - (decay * v + w * w * x) * s;
    }
}

function settings(options: BrioSpringOptions): Required<BrioSpringOptions> {
    return { frequency: options.frequency ?? 2, damping: options.damping ?? 1 };
}

/**
 * A number that follows a target like a mass on a damped spring: for recoil, a bouncing score, a camera that catches
 * up. The motion is exact for any time step, so it is the same at 30 and 144 frames per second.
 *
 * @example
 * ```ts
 * const squash = new BrioSpring({ frequency: 4, damping: 0.4 }).reset(1);
 * // On landing
 * squash.velocity = -6;
 * // Every frame
 * player.transform.scale = { x: 2 - squash.update(dt), y: squash.value };
 * ```
 */
export class BrioSpring {
    /** Frequency and damping; they may change at any time. */
    public readonly options: Required<BrioSpringOptions>;
    readonly #value = new Float64Array(1);
    readonly #velocity = new Float64Array(1);
    readonly #target = new Float64Array(1);
    readonly #step = new Float64Array(1);

    /**
     * Creates a spring at rest at `0`.
     *
     * @param options Frequency and damping
     */
    constructor(options: BrioSpringOptions = {}) {
        this.options = settings(options);
    }

    /** Current value. */
    public get value(): number {
        return this.#value[0];
    }
    public set value(value: number) {
        this.#value[0] = value;
    }

    /** Change of the value per second. Add to it to push the spring. */
    public get velocity(): number {
        return this.#velocity[0];
    }
    public set velocity(value: number) {
        this.#velocity[0] = value;
    }

    /** Value the spring pulls to. */
    public get target(): number {
        return this.#target[0];
    }
    public set target(value: number) {
        this.#target[0] = value;
    }

    /**
     * Puts the spring at rest at a value, which becomes its target.
     *
     * @param value Value and target
     * @returns This spring
     */
    public reset(value: number): this {
        this.#value[0] = this.#target[0] = value;
        this.#velocity[0] = 0;
        return this;
    }

    /**
     * Advances the spring.
     *
     * @param deltaTime Seconds to advance
     * @returns The new value
     */
    public update(deltaTime: number): number {
        this.#step[0] = deltaTime;
        stepSprings(this.#value, this.#velocity, this.#target, this.#step, this.options);
        return this.#value[0];
    }
}

/** Point of a `BrioSpring3`: its fields are views of the spring, so writing them moves it. */
class SpringPoint {
    readonly #data: Float64Array;
    constructor(data: Float64Array) {
        this.#data = data;
    }
    get x(): number {
        return this.#data[0];
    }
    set x(value: number) {
        this.#data[0] = value;
    }
    get y(): number {
        return this.#data[1];
    }
    set y(value: number) {
        this.#data[1] = value;
    }
    get z(): number {
        return this.#data[2];
    }
    set z(value: number) {
        this.#data[2] = value;
    }
}

/**
 * A point that follows a target like a mass on a damped spring (see `BrioSpring`). For 2D, leave `z` alone.
 *
 * @example
 * ```ts
 * const follow = new BrioSpring3({ frequency: 1.5 });
 * follow.setTarget(hero.transform.position).update(dt);
 * camera.target = follow.value;
 * ```
 */
export class BrioSpring3 {
    /** Frequency and damping; they may change at any time. */
    public readonly options: Required<BrioSpringOptions>;
    readonly #values = new Float64Array(3);
    readonly #velocities = new Float64Array(3);
    readonly #targets = new Float64Array(3);
    readonly #step = new Float64Array(1);
    /** Current point. */
    public readonly value: { x: number; y: number; z: number } = new SpringPoint(this.#values);
    /** Change of the point per second. Add to it to push the spring. */
    public readonly velocity: { x: number; y: number; z: number } = new SpringPoint(
        this.#velocities,
    );
    /** Point the spring pulls to. */
    public readonly target: { x: number; y: number; z: number } = new SpringPoint(this.#targets);

    /**
     * Creates a spring at rest at the origin.
     *
     * @param options Frequency and damping
     */
    constructor(options: BrioSpringOptions = {}) {
        this.options = settings(options);
    }

    /**
     * Sets the point the spring pulls to.
     *
     * @param point New target; a missing `z` counts as 0
     * @returns This spring
     */
    public setTarget(point: { readonly x: number; readonly y: number; readonly z?: number }): this {
        this.#targets[0] = point.x;
        this.#targets[1] = point.y;
        this.#targets[2] = point.z ?? 0;
        return this;
    }

    /**
     * Puts the spring at rest at a point, which becomes its target.
     *
     * @param point Point and target
     * @returns This spring
     */
    public reset(point: { readonly x: number; readonly y: number; readonly z?: number }): this {
        this.setTarget(point);
        this.#values.set(this.#targets);
        this.#velocities.fill(0);
        return this;
    }

    /**
     * Advances the spring.
     *
     * @param deltaTime Seconds to advance
     * @returns The new point (the same object every time)
     */
    public update(deltaTime: number): {
        readonly x: number;
        readonly y: number;
        readonly z: number;
    } {
        this.#step[0] = deltaTime;
        stepSprings(this.#values, this.#velocities, this.#targets, this.#step, this.options);
        return this.value;
    }
}
