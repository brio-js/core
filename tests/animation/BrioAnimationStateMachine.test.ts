import { describe, expect, it, vi } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import {
    BrioAnimationStateMachine,
    type AnimationStateMachineDefinition,
    type AnimationStatePlayer,
} from "../../src/animation/BrioAnimationStateMachine";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BrioPose, BrioSkeleton } from "../../src/animation/BrioSkeleton";
import { BrioSpriteAnimator } from "../../src/animation/BrioSpriteAnimator";
import { BrioAnimation } from "../../src/assets/BrioAnimation";
import { BrioSystemScheduler } from "../../src/game/BrioSystems";
import { BrioObject2D } from "../../src/objects/BrioObject2D";
import { BrioObject3D } from "../../src/objects/BrioObject3D";

const hero: AnimationStateMachineDefinition = {
    initial: "idle",
    parameters: { speed: 0, grounded: true, hit: "trigger" },
    states: {
        idle: { clip: "Idle" },
        run: { clip: "Run", speed: 2 },
        jump: { clip: "Jump", loop: false },
        hurt: { clip: "Hurt", loop: false },
    },
    transitions: [
        { from: "idle", to: "run", when: { speed: { above: 1 } }, duration: 0.2, offset: 0.5 },
        { from: "run", to: "idle", when: { speed: { below: 1 } } },
        { from: ["idle", "run"], to: "jump", when: { grounded: false } },
        { from: "jump", to: "idle", when: { grounded: true }, exitTime: 0.5 },
        { from: "*", to: "hurt", when: { hit: true }, priority: 1 },
        { from: "hurt", to: "idle", exitTime: 1 },
    ],
};

/** A player whose clips are all two seconds long. */
function recorder(): AnimationStatePlayer & { played: string[] } {
    const played: string[] = [];
    return {
        played,
        lengthOf: () => 2,
        play: (state, fade, time) => played.push(`${state.clip} ${fade} ${time}`),
    };
}

describe("BrioAnimationStateMachine", () => {
    it("goes between states by its parameters", () => {
        const player = recorder();
        const machine = new BrioAnimationStateMachine(hero, player);
        const changes: string[] = [];
        machine.onChange = (state, previous) => changes.push(`${previous}>${state}`);
        machine.update(0.1);
        expect(machine.state).toBe("idle");
        machine.set("speed", 1).update(0.1);
        expect(machine.state).toBe("idle");
        machine.set("speed", 3).update(0.1);
        expect(machine.state).toBe("run");
        // Half of a clip of 2 s, which this state plays in 1 s
        expect(machine.progress).toBe(0.5);
        machine.update(0.25);
        expect(machine.progress).toBe(0.75);
        machine.set("speed", 0).set("grounded", false).update(0.1);
        // Equal priorities keep the order of the list, and one update takes one transition
        expect(machine.state).toBe("idle");
        machine.update(0.1);
        expect(machine.state).toBe("jump");
        expect(changes).toEqual(["idle>run", "run>idle", "idle>jump"]);
        expect(player.played).toEqual(["Idle 0 0", "Run 0.2 1", "Idle 0 0", "Jump 0 0"]);
    });

    it("waits for the exit time before it looks at the conditions", () => {
        const machine = new BrioAnimationStateMachine(hero, recorder());
        machine.set("grounded", false).update(0);
        machine.set("grounded", true);
        for (let i = 0; i < 9; i++) machine.update(0.1);
        expect(machine.state).toBe("jump");
        // Ten times 0.1 is a little less than 1
        machine.update(0.1);
        expect(machine.state).toBe("idle");
    });

    it("keeps a trigger until a transition uses it", () => {
        const machine = new BrioAnimationStateMachine(hero, recorder());
        machine.trigger("hit");
        expect(machine.get("hit")).toBe(true);
        machine.resetTrigger("hit").update(0.1);
        expect(machine.state).toBe("idle");
        // The most important transition wins
        machine.set("speed", 5).trigger("hit").update(0.1);
        expect([machine.state, machine.get("hit"), machine.get("speed")]).toEqual([
            "hurt",
            false,
            5,
        ]);
        // "*" does not lead from a state to itself: the trigger waits
        machine.trigger("hit").update(0.5);
        expect([machine.state, machine.progress, machine.get("hit")]).toEqual(["hurt", 0.25, true]);
        machine.update(1.5);
        expect(machine.state).toBe("idle");
        machine.update(0.1);
        expect(machine.state).toBe("hurt");
        expect(machine.go("run", 0.3).state).toBe("run");
    });

    it("names what is wrong with a definition or a call", () => {
        const make = (change: Partial<AnimationStateMachineDefinition>) => () =>
            new BrioAnimationStateMachine({ ...hero, ...change }, recorder());
        const way = (transition: object) =>
            make({ transitions: [{ from: "idle", to: "run", ...transition }] });
        expect(make({ initial: "sit" })).toThrow(/initial names the state 'sit'.*idle, run, jump/);
        expect(way({ to: "fly", exitTime: 1 })).toThrow(/transition 0 names the state 'fly'/);
        expect(way({ when: { mood: 1 } })).toThrow(/no parameter 'mood' \(it has: speed, grounded/);
        expect(way({ when: { speed: true } })).toThrow(
            /compares the number 'speed' with a boolean/,
        );
        expect(way({ when: { grounded: { above: 0 } } })).toThrow(
            /the boolean 'grounded' with a number/,
        );
        expect(way({})).toThrow(/no condition and no exitTime/);
        expect(make({ states: { ...hero.states, run: { clip: "Run", speed: 0 } } })).toThrow(
            /'run' needs a speed above 0/,
        );
        const silent = { lengthOf: () => undefined, play: () => {} };
        expect(() => new BrioAnimationStateMachine(hero, silent)).toThrow(
            /'idle': there is no clip/,
        );

        const machine = new BrioAnimationStateMachine(hero, recorder());
        expect(() => machine.set("speed", true)).toThrow(/'speed' is a number, not a boolean/);
        expect(() => machine.set("hit", true)).toThrow(/'hit' is a trigger/);
        expect(() => machine.trigger("speed")).toThrow(/'speed' is a number, not a trigger/);
        expect(() => machine.go("sit")).toThrow(/names the state 'sit'/);
    });

    it("comes back from plain data", () => {
        const machine = new BrioAnimationStateMachine(hero, recorder());
        machine.set("speed", 4).update(0.1);
        machine.trigger("hit").update(0);
        machine.trigger("hit").go("run").update(2.25);
        machine.go("run").update(0);
        const player = recorder();
        const other = new BrioAnimationStateMachine(hero, player);
        other.onChange = vi.fn();
        const saved = JSON.parse(
            JSON.stringify({ ...machine.captureState(), state: "run", elapsed: 2.25 }),
        ) as ReturnType<typeof machine.captureState>;
        other.restoreState(saved);
        expect(other.captureState()).toEqual(saved);
        // 2.25 s at twice the speed are 4.5 s of a clip of 2 s that repeats
        expect(player.played.at(-1)).toBe("Run 0 0.5");
        other.restoreState({ ...saved, state: "jump", elapsed: 9 });
        expect(player.played.at(-1)).toBe("Jump 0 2");
        expect(other.onChange).not.toHaveBeenCalled();
    });

    it("drives a skeletal animator with cross-fades", () => {
        const pose = new BrioPose(BrioSkeleton.create("s", [{ name: "hips" }]));
        const at = (name: string, y: number): BrioAnimationClip =>
            new BrioAnimationClip(name, { duration: 1 }).translation("hips", [0], [0, y, 0]);
        const animator = new BrioAnimator(new BrioObject3D("hero"), pose, [
            at("Idle", 0),
            at("Run", 10),
            at("Jump", 20),
            at("Hurt", 30),
        ]);
        const machine = new BrioAnimationStateMachine(hero, animator);
        expect(animator.current()).toBe("Idle");
        machine.set("speed", 2);
        const step = (): void => {
            machine.update(0.1);
            animator.update(0.1);
        };
        step();
        expect(animator.current()).toBe("Run");
        expect(pose.local[1]).toBeCloseTo(5);
        step();
        expect(pose.local[1]).toBeCloseTo(10);
        // Started in the middle, 0.2 s at twice the speed
        expect(animator.time()).toBeCloseTo(0.9);
    });

    it("drives a sprite animator, which shows the new clip in the same frame", () => {
        const object = new BrioObject2D("hero", "");
        const clip = (name: string, count: number): BrioAnimation =>
            new BrioAnimation({
                name,
                frames: Array.from({ length: count }, (_, i) => `${name}_${i}`),
                fps: 10,
                loop: name === "Idle",
            });
        const animator = new BrioSpriteAnimator(object);
        const clips = {
            Idle: clip("Idle", 2),
            Run: clip("Run", 4),
            Jump: clip("Jump", 4),
            Hurt: clip("Hurt", 1),
        };
        const machine = BrioAnimationStateMachine.forSprites(hero, animator, clips);
        const systems = new BrioSystemScheduler();
        systems.add(animator);
        systems.add(machine);
        expect(object.sprite).toBe("Idle_0");
        machine.set("speed", 2);
        systems.run("update", 0.05);
        // Twice the speed: one frame of the new clip has passed
        expect(object.sprite).toBe("Run_1");
        machine.set("grounded", false).set("speed", 5);
        systems.run("update", 0.05);
        expect([object.sprite, animator.speed]).toEqual(["Jump_0", 1]);
    });
});
