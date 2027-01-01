import type { BrioAnimation } from "../assets/BrioAnimation";
import type { BrioSystem } from "../game/BrioSystems";
import type { BrioAnimator } from "./BrioAnimator";
import type { BrioSpriteAnimator, SpriteAnimatorTarget } from "./BrioSpriteAnimator";

/** First value of a parameter; `"trigger"` declares one that is set by `trigger()` and used up by a transition. */
export type AnimationParameter = number | boolean | "trigger";

/** What a parameter must be for a transition: a value (`true` for a trigger), or a range for numbers. */
export type AnimationCondition =
    | number
    | boolean
    | {
          /** The parameter is greater than this. */
          readonly above?: number;
          /** The parameter is less than this. */
          readonly below?: number;
      };

/** One state of a `BrioAnimationStateMachine`: a clip and how it plays. */
export interface AnimationState {
    /** Name of the clip, or of a blend space of the animator. */
    readonly clip: string;
    /** Number parameter that drives the blend space called `clip`, or two for a space whose clips are placed by two values. */
    readonly blend?: string | readonly [string, string];
    /** Whether the clip repeats (defaults to the clip's own `loop`). A sprite clip always follows its own. */
    readonly loop?: boolean;
    /** Playback rate, above 0 (defaults to `1`). */
    readonly speed?: number;
}

/** A way from one state to another. */
export interface AnimationTransition {
    /** State it leaves, several of them, or `"*"` for any state but `to`. */
    readonly from: string | readonly string[];
    /** State it enters. */
    readonly to: string;
    /** Conditions by parameter name; all of them must hold. Without any, `exitTime` decides alone. */
    readonly when?: Readonly<Record<string, AnimationCondition>>;
    /**
     * Part of the clip that must have played first: `1` is its end, `0.5` its middle. The conditions are looked at from
     * then on. A transition without it can happen at any time.
     */
    readonly exitTime?: number;
    /** Seconds of the cross-fade (defaults to `0`). Sprite clips switch at once. */
    readonly duration?: number;
    /** Part of the new clip to start at, from 0 to 1 (defaults to `0`). Sprite clips start at their first frame. */
    readonly offset?: number;
    /** When several transitions are possible, the highest wins; equal ones keep their order (defaults to `0`). */
    readonly priority?: number;
}

/** States, parameters and transitions as plain data, so a file or a tool can hold them. */
export interface AnimationStateMachineDefinition {
    /** State the machine starts in. */
    readonly initial: string;
    /** Parameters and their first values. */
    readonly parameters?: Readonly<Record<string, AnimationParameter>>;
    /** States by name. */
    readonly states: Readonly<Record<string, AnimationState>>;
    /** Ways between the states. */
    readonly transitions: readonly AnimationTransition[];
}

/** Position of a machine, kept in saves and restored with `restoreState()`. */
export interface AnimationStateMachineState {
    readonly state: string;
    /** Seconds since the state was entered. */
    readonly elapsed: number;
    readonly parameters: Readonly<Record<string, number | boolean>>;
}

/** What shows the states of a machine. `BrioAnimator` and `BrioSpriteAnimator` are wrapped for you. */
export interface AnimationStatePlayer {
    /** Length in seconds of the clip called `clip`, or `undefined` when there is none. */
    lengthOf(clip: string): number | undefined;
    /**
     * Shows a state.
     *
     * @param state State to show
     * @param fade Seconds of the cross-fade
     * @param time Position in the clip to start from, in seconds
     */
    play(state: AnimationState, fade: number, time: number): void;
    /**
     * Moves the value of the blend space called `clip`, for states with `blend`.
     *
     * @param clip Name of the blend space
     * @param value New value
     * @param second New second value, for states that blend by two
     */
    setBlend?(clip: string, value: number, second: number): void;
}

/** A condition with its parameter resolved: the value lies in `[low, high]`, or strictly inside when `open`. */
interface Check {
    readonly parameter: number;
    readonly low: number;
    readonly high: number;
    readonly open: boolean;
}

interface Way {
    readonly to: number;
    readonly checks: readonly Check[];
    /** Triggers the transition uses up. */
    readonly triggers: readonly number[];
    readonly exitTime: number;
    readonly duration: number;
    readonly offset: number;
}

/** Slot of `#clock`: seconds since the state was entered. */
const ELAPSED = 0;

/**
 * Chooses the animation of a character from parameters the game sets, such as its speed and whether it stands on the
 * floor, so game code never starts clips or fades by itself. The states and transitions are plain data.
 *
 * It drives a `BrioAnimator` (skeletal clips) or, with `forSprites()`, a `BrioSpriteAnimator`. The machine is a
 * `BrioSystem` in the `"update"` phase that runs before the sprite animators: register it with `game.systems.add()`, or
 * call `update(dt)`. At most one transition happens per update.
 *
 * @example
 * ```ts
 * const machine = new BrioAnimationStateMachine(
 *     {
 *         initial: "idle",
 *         parameters: { speed: 0, grounded: true, hit: "trigger" },
 *         states: {
 *             idle: { clip: "Idle" },
 *             run: { clip: "Run" },
 *             jump: { clip: "Jump", loop: false },
 *             hurt: { clip: "Hurt", loop: false },
 *         },
 *         transitions: [
 *             { from: "idle", to: "run", when: { speed: { above: 0.1 } }, duration: 0.2 },
 *             { from: "run", to: "idle", when: { speed: { below: 0.1 } }, duration: 0.2 },
 *             { from: ["idle", "run"], to: "jump", when: { grounded: false }, duration: 0.1 },
 *             { from: "jump", to: "idle", when: { grounded: true }, duration: 0.1 },
 *             { from: "*", to: "hurt", when: { hit: true }, priority: 1 },
 *             { from: "hurt", to: "idle", exitTime: 1, duration: 0.2 },
 *         ],
 *     },
 *     hero.animator,
 * );
 * game.systems.add(machine);
 * // Every frame
 * machine.set("speed", Math.abs(body.velocity.x)).set("grounded", body.isOnFloor);
 * ```
 */
export class BrioAnimationStateMachine implements BrioSystem {
    /** Runs in the `"update"` phase. */
    public readonly phase = "update" as const;
    /** Before the sprite animators (`-100`), so a new clip shows in the frame it was chosen. */
    public readonly order: number = -110;
    /** When `false`, `game.systems` skips this machine. */
    public enabled: boolean = true;
    /** Label used by `game.systems`. */
    public readonly name: string = "animation-state-machine";
    /** Called after the machine has entered a state. */
    public onChange?: (state: string, previous: string) => void;

    readonly #player: AnimationStatePlayer;
    readonly #names: readonly string[];
    readonly #states: readonly AnimationState[];
    /** Length of each state in seconds at its own speed. */
    readonly #lengths: Float64Array;
    /** The two parameters that drive the blend space of each state, `-1` for none. */
    readonly #blends: Int32Array;
    readonly #parameters = new Map<string, number>();
    readonly #kinds: readonly ("number" | "boolean" | "trigger")[];
    readonly #values: Float64Array;
    /** Transitions out of each state, the most important first. */
    readonly #ways: readonly (readonly Way[])[];
    readonly #clock = new Float64Array(1);
    #current: number;
    /** Whether a parameter changed since the blend space got its value: handing a number over allocates one. */
    #changed: boolean = true;

    /**
     * Creates a machine and shows its first state.
     *
     * @param definition States, parameters and transitions
     * @param player Animator to drive, or something of your own that shows states
     * @throws {Error} When a transition, condition or state names something that does not exist
     */
    constructor(
        definition: AnimationStateMachineDefinition,
        player: BrioAnimator | AnimationStatePlayer,
    ) {
        this.#player = "crossFade" in player ? skeletalPlayer(player) : player;
        this.#names = Object.keys(definition.states);
        this.#states = Object.values(definition.states);
        this.#lengths = Float64Array.from(this.#states, ({ clip, speed = 1 }, i) => {
            const where = `BrioAnimationStateMachine: state '${this.#names[i]}'`;
            if (!(speed > 0)) throw new RangeError(`${where} needs a speed above 0, got ${speed}.`);
            const length = this.#player.lengthOf(clip);
            if (length === undefined) throw new Error(`${where}: there is no clip '${clip}'.`);
            return length / speed;
        });
        const parameters = Object.entries(definition.parameters ?? {});
        parameters.forEach(([name], i) => this.#parameters.set(name, i));
        this.#kinds = parameters.map(([, value]) =>
            value === "trigger" ? "trigger" : typeof value === "number" ? "number" : "boolean",
        );
        this.#values = Float64Array.from(parameters, ([, value]) =>
            value === "trigger" ? 0 : Number(value),
        );
        this.#blends = new Int32Array(this.#states.length * 2).fill(-1);
        this.#states.forEach(({ blend = [] }, i) => {
            const names = typeof blend === "string" ? [blend] : blend;
            names.forEach((name, k) => {
                const index = this.#parameterIndex(name);
                if (this.#kinds[index] !== "number" || !this.#player.setBlend) {
                    throw new Error(
                        `BrioAnimationStateMachine: state '${this.#names[i]}' needs a number to blend by and an animator with blend spaces.`,
                    );
                }
                this.#blends[i * 2 + k] = index;
            });
        });
        this.#ways = this.#compile(definition.transitions);
        this.#current = this.#stateIndex(definition.initial, "initial");
        this.#blend();
        this.#player.play(this.#states[this.#current], 0, 0);
    }

    /**
     * Creates a machine for sprite clips.
     *
     * @param definition States, parameters and transitions
     * @param animator Animator to drive, which needs to be in `game.systems` too
     * @param clips Clips by the name the states use
     * @example
     * ```ts
     * const machine = BrioAnimationStateMachine.forSprites(heroStates, animator, { idle, run, jump });
     * game.systems.add(animator).add(machine);
     * ```
     */
    public static forSprites<T extends SpriteAnimatorTarget>(
        definition: AnimationStateMachineDefinition,
        animator: BrioSpriteAnimator<T>,
        clips: Readonly<Record<string, BrioAnimation>>,
    ): BrioAnimationStateMachine {
        return new BrioAnimationStateMachine(definition, {
            lengthOf(clip: string): number | undefined {
                const found = clips[clip] as BrioAnimation | undefined;
                if (!found) return undefined;
                const { frames, fps, pingPong } = found;
                // There and back, without showing the two ends twice
                return (
                    (pingPong && frames.length > 1 ? frames.length * 2 - 2 : frames.length) / fps
                );
            },
            play({ clip, speed = 1 }: AnimationState): void {
                animator.speed = speed;
                animator.play(clips[clip], { restart: true });
            },
        });
    }

    /** Name of the state the machine is in. */
    public get state(): string {
        return this.#names[this.#current];
    }

    /** How much of the clip has played since the state was entered: `1` after one length, `2` after two. */
    public get progress(): number {
        const length = this.#lengths[this.#current];
        return length > 0 ? this.#clock[ELAPSED] / length : Infinity;
    }

    /**
     * Sets a parameter.
     *
     * @param parameter Name of a number or a boolean
     * @param value New value
     * @returns This machine
     * @throws {Error} When the machine has no such parameter, or `value` is of the other type
     */
    public set(parameter: string, value: number | boolean): this {
        const index = this.#parameterIndex(parameter);
        if (this.#kinds[index] !== typeof value) {
            throw new TypeError(
                `BrioAnimationStateMachine: parameter '${parameter}' is a ${this.#kinds[index]}, not a ${typeof value}.`,
            );
        }
        const next = Number(value);
        if (this.#values[index] !== next) {
            this.#values[index] = next;
            this.#changed = true;
        }
        return this;
    }

    /**
     * Value of a parameter; for a trigger, whether it waits for a transition.
     *
     * @param parameter Name of the parameter
     */
    public get(parameter: string): number | boolean {
        const index = this.#parameterIndex(parameter);
        const value = this.#values[index];
        return this.#kinds[index] === "number" ? value : value !== 0;
    }

    /**
     * Fires a trigger. It waits until a transition uses it, so call `resetTrigger()` when it is no longer wanted.
     *
     * @param parameter Name of the trigger
     * @returns This machine
     */
    public trigger(parameter: string): this {
        this.#values[this.#triggerIndex(parameter)] = 1;
        return this;
    }

    /**
     * Takes back a trigger that no transition has used.
     *
     * @param parameter Name of the trigger
     * @returns This machine
     */
    public resetTrigger(parameter: string): this {
        this.#values[this.#triggerIndex(parameter)] = 0;
        return this;
    }

    /**
     * Enters a state at once, whatever the transitions say, for cutscenes or a respawn.
     *
     * @param state Name of the state
     * @param fade Seconds of the cross-fade
     * @returns This machine
     */
    public go(state: string, fade: number = 0): this {
        this.#enter(this.#stateIndex(state, "go()"), fade, 0);
        return this;
    }

    /**
     * Advances the clock of the state and takes a transition when one is possible.
     *
     * @param deltaTime Elapsed time in seconds
     */
    public update(deltaTime: number): void {
        this.#clock[ELAPSED] += deltaTime;
        const ways = this.#ways[this.#current];
        const played = this.#clock[ELAPSED];
        const length = this.#lengths[this.#current];
        for (let i = 0; i < ways.length; i++) {
            const way = ways[i];
            // A little early rather than a frame late when the sum of the frames falls just short
            if (way.exitTime > 0 && played < way.exitTime * length - 1e-6) continue;
            if (!this.#allows(way.checks)) continue;
            for (let t = 0; t < way.triggers.length; t++) this.#values[way.triggers[t]] = 0;
            this.#enter(way.to, way.duration, way.offset);
            return;
        }
        if (this.#changed) this.#blend();
    }

    /** The state, its clock and the parameters, as plain data. The pose itself is in the animator. */
    public captureState(): AnimationStateMachineState {
        const parameters: Record<string, number | boolean> = {};
        for (const name of this.#parameters.keys()) parameters[name] = this.get(name);
        return { state: this.state, elapsed: this.#clock[ELAPSED], parameters };
    }

    /**
     * Returns to a state from `captureState()`, without a fade and without `onChange`. Parameters the saved state does not
     * have keep their value.
     *
     * @param saved State to return to
     */
    public restoreState(saved: AnimationStateMachineState): void {
        const next = this.#stateIndex(saved.state, "the saved state");
        for (const [name, index] of this.#parameters) {
            if (name in saved.parameters) this.#values[index] = Number(saved.parameters[name]);
        }
        this.#current = next;
        this.#blend();
        this.#clock[ELAPSED] = saved.elapsed;
        const state = this.#states[next];
        const length = this.#lengths[next];
        const played = saved.elapsed * (state.speed ?? 1);
        const cycle = length * (state.speed ?? 1);
        this.#player.play(
            state,
            0,
            state.loop === false ? Math.min(played, cycle) : cycle > 0 ? played % cycle : 0,
        );
    }

    #enter(next: number, fade: number, offset: number): void {
        const previous = this.state;
        const state = this.#states[next];
        this.#current = next;
        this.#clock[ELAPSED] = offset * this.#lengths[next];
        this.#blend();
        this.#player.play(state, fade, this.#clock[ELAPSED] * (state.speed ?? 1));
        this.onChange?.(this.state, previous);
    }

    /** Hands the parameter of the current state to its blend space. */
    #blend(): void {
        this.#changed = false;
        const parameter = this.#blends[this.#current * 2];
        if (parameter < 0) return;
        const second = this.#blends[this.#current * 2 + 1];
        this.#player.setBlend?.(
            this.#states[this.#current].clip,
            this.#values[parameter],
            second < 0 ? 0 : this.#values[second],
        );
    }

    #allows(checks: readonly Check[]): boolean {
        for (let i = 0; i < checks.length; i++) {
            const { parameter, low, high, open } = checks[i];
            const value = this.#values[parameter];
            if (open ? !(value > low && value < high) : value !== low) return false;
        }
        return true;
    }

    /** Resolves every name once, so an update compares numbers and allocates nothing. */
    #compile(transitions: readonly AnimationTransition[]): Way[][] {
        const ways = this.#names.map((): { way: Way; priority: number }[] => []);
        transitions.forEach((transition, i) => {
            const where = `transition ${i}`;
            const { from, when = {}, exitTime = 0, priority = 0 } = transition;
            const to = this.#stateIndex(transition.to, where);
            const names = Object.keys(when);
            if (names.length === 0 && !(exitTime > 0)) {
                throw new Error(
                    `BrioAnimationStateMachine: ${where} to '${transition.to}' has no condition and no exitTime, so its state would never be seen.`,
                );
            }
            const checks = names.map((name) => this.#check(name, when[name], where));
            const way: Way = {
                to,
                checks,
                triggers: checks
                    .map(({ parameter }) => parameter)
                    .filter((parameter) => this.#kinds[parameter] === "trigger"),
                exitTime,
                duration: transition.duration ?? 0,
                offset: transition.offset ?? 0,
            };
            const sources =
                from === "*"
                    ? this.#names.map((_, index) => index).filter((index) => index !== to)
                    : (typeof from === "string" ? [from] : from).map((name) =>
                          this.#stateIndex(name, where),
                      );
            for (const source of sources) ways[source].push({ way, priority });
        });
        // The sort is stable: equal priorities keep the order of the definition
        return ways.map((list) =>
            list.sort((a, b) => b.priority - a.priority).map((entry) => entry.way),
        );
    }

    #check(name: string, condition: AnimationCondition, where: string): Check {
        const parameter = this.#parameterIndex(name);
        const kind = this.#kinds[parameter];
        const given = typeof condition === "object" ? "number" : typeof condition;
        if (given !== (kind === "trigger" ? "boolean" : kind)) {
            throw new TypeError(
                `BrioAnimationStateMachine: ${where} compares the ${kind} '${name}' with a ${given}.`,
            );
        }
        if (typeof condition === "object") {
            const { above = -Infinity, below = Infinity } = condition;
            return { parameter, low: above, high: below, open: true };
        }
        return { parameter, low: Number(condition), high: Number(condition), open: false };
    }

    #stateIndex(name: string, where: string): number {
        const index = this.#names.indexOf(name);
        if (index < 0) {
            throw new Error(
                `BrioAnimationStateMachine: ${where} names the state '${name}', which does not exist (it has: ${this.#names.join(", ")}).`,
            );
        }
        return index;
    }

    #parameterIndex(name: string): number {
        const index = this.#parameters.get(name);
        if (index === undefined) {
            throw new Error(
                `BrioAnimationStateMachine: there is no parameter '${name}' (it has: ${[...this.#parameters.keys()].join(", ") || "none"}).`,
            );
        }
        return index;
    }

    #triggerIndex(name: string): number {
        const index = this.#parameterIndex(name);
        if (this.#kinds[index] !== "trigger") {
            throw new TypeError(
                `BrioAnimationStateMachine: parameter '${name}' is a ${this.#kinds[index]}, not a trigger.`,
            );
        }
        return index;
    }
}

function skeletalPlayer(animator: BrioAnimator): AnimationStatePlayer {
    return {
        lengthOf: (clip) => animator.duration(clip),
        setBlend: (clip, value, second) => void animator.setBlend(clip, value, second),
        play({ clip, loop, speed }, fade, time) {
            animator.crossFade(clip, fade, { loop, speed, time, restart: true });
        },
    };
}
