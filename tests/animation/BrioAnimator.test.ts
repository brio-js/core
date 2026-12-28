import { describe, expect, it, vi } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BONE_FLOATS, BrioPose, BrioSkeleton } from "../../src/animation/BrioSkeleton";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { must } from "../helpers/fake";

const h = Math.SQRT1_2;

function setup(): { root: BrioObject3D; animator: BrioAnimator; y: (bone?: number) => number } {
    const skeleton = BrioSkeleton.create("s", [
        { name: "hips" },
        { name: "spine", parent: "hips", position: [0, 1, 0] },
        { name: "leg", parent: "hips", position: [1, 0, 0] },
    ]);
    const root = new BrioObject3D("hero");
    const pose = new BrioPose(skeleton);
    const move = (name: string, to: number, loop = true): BrioAnimationClip =>
        new BrioAnimationClip(name, { loop })
            .translation("hips", [0, 1], [0, 0, 0, 0, to, 0])
            .translation("spine", [0, 1], [0, 1, 0, 0, 1 + to, 0]);
    const animator = new BrioAnimator(root, pose, [
        move("walk", 10),
        move("run", 20),
        move("jump", 4, false),
        new BrioAnimationClip("still").translation("hips", [0], [0, 6, 0]),
    ]);
    root.animator = animator;
    return { root, animator, y: (bone = 0) => pose.local[bone * BONE_FLOATS + 1] };
}

describe("BrioAnimator", () => {
    it("plays, loops and scales the speed of a clip", () => {
        const { animator, y } = setup();
        animator.play("walk");
        animator.update(0.25);
        expect(y()).toBeCloseTo(2.5);
        expect(animator.current()).toBe("walk");
        animator.update(1);
        expect(y()).toBeCloseTo(2.5);
        animator.speed = 2;
        animator.update(0.25);
        expect(y()).toBeCloseTo(7.5);
        animator.play("walk", { speed: -1, restart: true });
        animator.speed = 1;
        animator.update(0.1);
        expect(y()).toBeCloseTo(9);
    });

    it("names the clips it has when asked for another", () => {
        const { animator } = setup();
        expect(() => animator.play("fly")).toThrow(
            /no clip 'fly' \(it has: walk, run, jump, still/,
        );
        expect(() => animator.play("walk", { layer: "x" })).toThrow(/no layer 'x'/);
    });

    it("keeps playing when play() repeats the current clip, and restarts on request", () => {
        const { animator } = setup();
        animator.play("walk");
        animator.update(0.5);
        animator.play("walk");
        expect(animator.time()).toBeCloseTo(0.5);
        animator.play("walk", { restart: true });
        expect(animator.time()).toBe(0);
    });

    it("cross-fades between two clips, then drops the old one", () => {
        const { animator, y } = setup();
        animator.play("still");
        animator.update(0);
        expect(y()).toBeCloseTo(6);
        animator.crossFade("run", 1);
        animator.update(0.5);
        // Halfway: 6 * 0.5 + 10 * 0.5
        expect(y()).toBeCloseTo(8);
        animator.update(0.49);
        expect(y()).toBeCloseTo(6 * 0.01 + 19.8 * 0.99);
        animator.update(0.011);
        expect(must(animator.captureState().layers[0]).actions).toHaveLength(1);
    });

    it("ends a clip that does not loop on its last frame and reports it once", () => {
        const { animator, y } = setup();
        const finished = vi.fn();
        animator.onFinish(finished);
        animator.play("jump");
        animator.update(0.9);
        expect(finished).not.toHaveBeenCalled();
        animator.update(0.5);
        animator.update(0.5);
        expect(y()).toBeCloseTo(4);
        expect(finished.mock.calls).toEqual([["jump", "base"]]);
    });

    it("lets a finish listener start the next clip", () => {
        const { animator } = setup();
        animator.onFinish(() => animator.crossFade("walk", 0.2));
        animator.play("jump");
        animator.update(1.1);
        expect(animator.current()).toBe("walk");
    });

    it("fires each event once per crossing, also across the loop point", () => {
        const { animator } = setup();
        const steps: number[] = [];
        must(animator.getClip("walk")).addEvent(0, "step").addEvent(0.5, "step");
        const off = animator.onEvent("step", (event) => steps.push(event.time));
        animator.play("walk");
        for (let i = 0; i < 20; i++) animator.update(0.1);
        expect(steps).toEqual([0, 0.5, 0, 0.5]);
        off();
        animator.update(1);
        expect(steps).toHaveLength(4);
    });

    it("limits a masked layer to its bones", () => {
        const { animator, y } = setup();
        animator.addLayer("upper", { mask: animator.boneMask("spine") });
        animator.play("walk").play("still", { layer: "upper" });
        animator.addClip(new BrioAnimationClip("wave").translation("spine", [0], [0, 50, 0]));
        animator.play("wave", { layer: "upper" });
        animator.update(0.5);
        expect(y(0)).toBeCloseTo(5);
        expect(y(1)).toBeCloseTo(50);
        animator.setLayerWeight("upper", 0.5);
        animator.update(0);
        expect(y(1)).toBeCloseTo((50 + 6) / 2);
        animator.setLayerWeight("upper", 0);
        animator.update(0);
        expect(y(1)).toBeCloseTo(6);
    });

    it("selects a bone and everything under it, or only the bone", () => {
        const { animator } = setup();
        expect(Array.from(animator.boneMask("hips"))).toEqual([1, 1, 1]);
        expect(Array.from(animator.boneMask("hips", { recursive: false }))).toEqual([1, 0, 0]);
        expect(Array.from(animator.boneMask("spine"))).toEqual([0, 1, 0]);
        expect(() => animator.addLayer("x", { mask: new Float32Array(2) })).toThrow(RangeError);
        expect(() => animator.addLayer("base")).toThrow(/already has a layer/);
    });

    it("adds the difference from the first frame on an additive layer", () => {
        const { animator, y } = setup();
        animator.addClip(
            new BrioAnimationClip("breathe")
                .translation("hips", [0, 1], [0, 100, 0, 0, 103, 0])
                .rotation("hips", [0, 1], [0, 0, h, h, 0, 0, 1, 0]),
        );
        animator.addLayer("breath", { mode: "additive" });
        animator.play("still").play("breathe", { layer: "breath", loop: false });
        animator.update(1);
        expect(y()).toBeCloseTo(9);
        // From 90 to 180 degrees: only the 90 degrees of difference are added
        expect(animator.pose.local[5]).toBeCloseTo(h);
        expect(animator.pose.local[6]).toBeCloseTo(h);
    });

    it("runs postPose after the clips on every update", () => {
        const { animator, y } = setup();
        const off = animator.postPose((pose) => (pose.local[1] += 1));
        animator.play("still");
        animator.update(0.1);
        animator.update(0.1);
        expect(y()).toBeCloseTo(7);
        off();
        animator.update(0.1);
        expect(y()).toBeCloseTo(6);
    });

    it("makes an attached object follow its bone and releases it", () => {
        const { root, animator } = setup();
        const sword = new BrioObject3D("sword");
        const detach = animator.attach(sword, "spine");
        expect(sword.parent).toBe(root);
        expect(sword.transform.position.y).toBeCloseTo(1);
        animator.play("walk");
        animator.update(0.5);
        expect(sword.transform.position.y).toBeCloseTo(5 + 6);
        detach();
        expect(sword.parent).toBeUndefined();
        expect(() => animator.attach(sword, "tail")).toThrow(/no bone 'tail'/);
    });

    it("captures and restores what plays, with the pose", () => {
        const { root, animator, y } = setup();
        animator.play("walk");
        animator.update(0.3);
        const state = root.captureState();
        animator.play("run");
        animator.update(0.9);
        root.restoreState(state);
        expect(animator.current()).toBe("walk");
        expect(animator.time()).toBeCloseTo(0.3);
        expect(y()).toBeCloseTo(3);
        const copy: unknown = JSON.parse(JSON.stringify(state.animator));
        expect(copy).toEqual(state.animator);
    });

    it("gives each clone its own pose, clips and parts", () => {
        const { root, animator, y } = setup();
        const grip = new BrioObject3D("grip");
        animator.attach(grip, "spine");
        animator.play("walk");
        animator.update(0.2);
        const copy = BrioObject3D.clone(root, "hero-2");
        const twin = must(copy.animator);
        expect(twin.pose).not.toBe(animator.pose);
        expect(twin.current()).toBe("walk");
        expect(twin.time()).toBeCloseTo(0.2);
        copy.updateAnimators(0.3, "update");
        expect(must(copy.children[0]).transform.position.y).toBeCloseTo(5 + 6);
        expect(y()).toBeCloseTo(2);
    });

    it("skips posing an unseen character, keeping its clock and events", () => {
        const { animator, y } = setup();
        const event = vi.fn();
        must(animator.getClip("walk")).addEvent(0.45, "e");
        animator.onEvent("e", event);
        animator.updateOffscreen = false;
        animator.play("walk");
        animator.update(0.1);
        expect(y()).toBeCloseTo(1);
        animator.update(0.4);
        expect(y()).toBeCloseTo(1);
        expect(event).toHaveBeenCalledTimes(1);
        animator.pose.markSeen();
        animator.update(0.1);
        expect(y()).toBeCloseTo(6);
    });
});
