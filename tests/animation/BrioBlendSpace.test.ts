import { describe, expect, it } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioAnimationStateMachine } from "../../src/animation/BrioAnimationStateMachine";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BrioPose, BrioSkeleton, type BrioBoneDefinition } from "../../src/animation/BrioSkeleton";
import { ComponentStorage } from "../../src/ecs/ComponentStorage";
import { BrioObject3D } from "../../src/objects/BrioObject3D";

const h = Math.SQRT1_2;

/** A clip that moves the hips along z by `length` in `duration` seconds, and up to `y` in the first half. */
function stride(name: string, duration: number, length: number, y: number): BrioAnimationClip {
    return new BrioAnimationClip(name).translation(
        "hips",
        [0, duration / 2, duration],
        [0, 1, 0, 0, 1 + y, length / 2, 0, 1, length],
    );
}

function character(bones: BrioBoneDefinition[] = [{ name: "hips", position: [0, 1, 0] }]) {
    const root = new BrioObject3D("hero");
    const pose = new BrioPose(BrioSkeleton.create("s", bones));
    const animator = new BrioAnimator(root, pose, [
        new BrioAnimationClip("Idle").translation("hips", [0], [0, 1, 0]),
        stride("Walk", 2, 2, 1),
        stride("Run", 1, 4, 3),
        stride("Lunge", 1, 3, 0),
    ]);
    root.animator = animator;
    const hips = (pose.skeleton.boneCount - 1) * 10;
    return { root, pose, animator, at: () => Array.from(pose.local.subarray(hips, hips + 3)) };
}

const MOVE = [
    { clip: "Run", at: 5 },
    { clip: "Idle", at: 0 },
    { clip: "Walk", at: 1 },
];

function expectClose(actual: ArrayLike<number>, expected: number[]): void {
    expect(actual).toHaveLength(expected.length);
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, 5));
}

describe("Blend spaces", () => {
    it("mixes the two clips around the value at the same part of their length", () => {
        const { animator, at } = character();
        animator.addBlendSpace("Move", MOVE).play("Move");
        expect([animator.current(), animator.duration("Move")]).toEqual(["Move", 2]);
        animator.setBlend("Move", 1).update(0.5);
        // A quarter of the walk
        expectClose(at(), [0, 1.5, 0.5]);
        // Halfway to the run: the mix lasts 1.5 s, so 0.375 s are another quarter
        animator.setBlend("Move", 3).update(0.375);
        expectClose(at(), [0, 3, 1.5]);
        // Beyond the last clip only the run plays
        animator.setBlend("Move", 9).update(0.25);
        expectClose(at(), [0, 2.5, 3]);
        // A still clip follows the rhythm of the other: 0.5 s are a quarter of the walk
        animator.setBlend("Move", 0.5).update(0.5);
        expectClose(at(), [0, 1, 0]);
        animator.update(0.5);
        expectClose(at(), [0, 1.25, 0.25]);
    });

    it("fades with clips and reports the events of the clip that weighs more", () => {
        const { animator, at } = character();
        animator.getClip("Walk")?.addEvent(1, "walk").addEvent(2, "walk end");
        animator.getClip("Run")?.addEvent(0.5, "run");
        const heard: string[] = [];
        for (const name of ["walk", "walk end", "run"]) {
            animator.onEvent(name, (event, clip) => heard.push(`${event.name} ${clip}`));
        }
        animator.addBlendSpace("Move", MOVE).setBlend("Move", 1).play("Idle").update(0);
        animator.crossFade("Move", 1).update(0.5);
        expectClose(at(), [0, 1.25, 0.25]);
        animator.update(0.75);
        expect(heard).toEqual(["walk Walk"]);
        animator.update(0.75);
        expect(heard).toEqual(["walk Walk", "walk end Walk"]);
        animator.setBlend("Move", 4).update(0.7);
        expect(heard).toEqual(["walk Walk", "walk end Walk", "run Run"]);
    });

    it("is captured, restored and cloned", () => {
        const { root, animator, at } = character();
        animator.addBlendSpace("Move", MOVE).setBlend("Move", 3).play("Move").update(0.3);
        const state = animator.captureState();
        expect(state.blends).toEqual({ Move: 3 });
        const pose = at();
        const copy = BrioObject3D.clone(root, "copy").animator;
        animator.setBlend("Move", 0).update(0.4);
        animator.restoreState(state);
        expectClose(at(), pose);
        expect(copy?.captureState()).toEqual(state);
        copy?.setBlend("Move", 5);
        expect(animator.captureState().blends).toEqual({ Move: 3 });
    });

    it("names what is wrong", () => {
        const { animator } = character();
        expect(() => animator.addBlendSpace("Walk", MOVE)).toThrow(
            /'Walk': the name is already used/,
        );
        expect(() => animator.addBlendSpace("Move", [MOVE[0]])).toThrow(/two or more clips/);
        expect(() => animator.addBlendSpace("Move", [MOVE[0], MOVE[0]])).toThrow(
            /a value of its own/,
        );
        expect(() => animator.addBlendSpace("Move", [{ clip: "Fly", at: 0 }, MOVE[0]])).toThrow(
            /no clip 'Fly'/,
        );
        expect(() => animator.setBlend("Move", 1)).toThrow(/no blend space 'Move'/);
    });

    it("is driven by a parameter of a state machine", () => {
        const { animator, at } = character();
        animator.addBlendSpace("Move", MOVE);
        const definition = {
            initial: "move",
            parameters: { speed: 0, jump: false },
            states: { move: { clip: "Move", blend: "speed" }, jump: { clip: "Lunge" } },
            transitions: [{ from: "move", to: "jump", when: { jump: true } }],
        };
        const machine = new BrioAnimationStateMachine(definition, animator);
        machine.set("speed", 1).update(0.5);
        animator.update(0.5);
        expectClose(at(), [0, 1.5, 0.5]);
        machine.set("jump", true).update(0.1);
        expect(animator.current()).toBe("Lunge");
        const states = { move: { clip: "Move", blend: "jump" }, jump: { clip: "Lunge" } };
        expect(() => new BrioAnimationStateMachine({ ...definition, states }, animator)).toThrow(
            /'move' needs a number to blend by/,
        );
    });
});

describe("Root motion", () => {
    it("moves the character instead of the bone, over the end of a loop", () => {
        const { root, animator, at } = character();
        root.transform.position = { x: 10, y: 0, z: 0 };
        // A quarter turn: forward is +x
        root.transform.quaternion = { x: 0, y: h, z: 0, w: h };
        root.transform.scale = { x: 2, y: 2, z: 2 };
        animator.setRootMotion({ bone: "hips" }).play("Walk").update(0.5);
        expectClose(animator.rootDelta, [0, 0, 0.5]);
        expect(root.transform.position.x).toBeCloseTo(11);
        expect(root.transform.position.z).toBeCloseTo(0);
        // The height stays in the pose
        expectClose(at(), [0, 1.5, 0]);
        for (let i = 0; i < 10; i++) animator.update(0.37);
        // One unit per second in the clip, twice the size
        expect(root.transform.position.x).toBeCloseTo(10 + 2 * 4.2);
        animator.update(5);
        expectClose(animator.rootDelta, [0, 0, 5]);
        animator.play("Walk", { speed: -1, restart: true, time: 0.5 }).update(1);
        expectClose(animator.rootDelta, [0, 0, -1]);
        animator.stop().update(1);
        expectClose(animator.rootDelta, [0, 0, 0]);
    });

    it("moves an object of a scene in its ECS slot", () => {
        const { root, animator } = character();
        const storage = new ComponentStorage(4);
        root.transform.position = { x: 1, y: 2, z: 3 };
        root.transform.quaternion = { x: 0, y: 1, z: 0, w: 0 };
        root.transform.bindECS(storage, 2);
        animator.setRootMotion({ bone: "hips" }).play("Walk").update(0.5);
        // Half a turn: forward is -z
        const { x, y, z } = root.transform.position;
        expectClose([x, y, z], [1, 2, 2.5]);
        expect(root.transform.worldMatrix[14]).toBeCloseTo(2.5);
    });

    it("weighs fading clips and blend spaces, and can leave the object alone", () => {
        const { root, animator } = character();
        animator.setRootMotion({ bone: "hips", apply: false }).play("Walk").update(0.5);
        expect(root.transform.position.z).toBe(0);
        // Half of the fade: 0.5 of the walk (1 unit per second) and 0.5 of the lunge (3 units per second)
        animator.crossFade("Lunge", 0.2).update(0.1);
        expectClose(animator.rootDelta, [0, 0, 0.2]);
        animator.addBlendSpace("Move", MOVE).setBlend("Move", 3).play("Move").update(1.5);
        // One round of the mix: half of 2 units and half of 4
        expectClose(animator.rootDelta, [0, 0, 3]);
    });

    it("works below a turned armature, on the axes it is given", () => {
        // As exported by a program where z points up: the armature turns the bones by -90 degrees around x
        const { root, animator, at } = character([
            { name: "armature", rotation: [-h, 0, 0, h], scale: [2, 2, 2] },
            { name: "hips", parent: "armature" },
        ]);
        // The z of the clip is the height of the character here, and its y goes back (-z)
        animator.setRootMotion({ bone: "hips", axes: "y" }).play("Lunge").update(0.5);
        expectClose(animator.rootDelta, [0, 3, 0]);
        expect(root.transform.position.y).toBeCloseTo(3);
        expectClose(at(), [0, 1, 0]);
        animator.setRootMotion(undefined).update(0.25);
        expectClose(at(), [0, 1, 2.25]);
        expect(() => animator.setRootMotion({ bone: "tail" })).toThrow(/no bone 'tail'/);
    });
});

describe("Update rate", () => {
    it("poses less often while clocks, events and root motion keep going", () => {
        const { root, pose, animator } = character();
        animator.getClip("Walk")?.addEvent(0.25, "step");
        let steps = 0;
        animator.onEvent("step", () => steps++);
        animator.updateRate = 10;
        animator.setRootMotion({ bone: "hips" }).play("Walk").update(0.01);
        let posed = 0;
        for (let i = 0; i < 100; i++) {
            const before = pose.version;
            animator.update(0.02);
            if (pose.version !== before) posed++;
        }
        expect(posed).toBe(20);
        expect(steps).toBe(1);
        expect(animator.time()).toBeCloseTo(0.01);
        expect(root.transform.position.z).toBeCloseTo(2.01);
        // A clip that starts at once shows at once
        const before = pose.version;
        animator.play("Run").update(0.001);
        expect(pose.version).not.toBe(before);
    });
});
