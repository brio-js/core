import { describe, expect, it } from "vitest";
import {
    BrioAnimationClip,
    sampleTrack,
    type BrioAnimationClipData,
} from "../../src/animation/BrioAnimationClip";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BrioPose, BrioSkeleton } from "../../src/animation/BrioSkeleton";
import { BrioObject3D } from "../../src/objects/BrioObject3D";

const S = Math.SQRT1_2;
const arm = BrioSkeleton.create("skl_arm", [
    { name: "root" },
    { name: "upper", parent: "root", position: [0, 1, 0] },
    {
        name: "lower",
        parent: "upper",
        position: [0, 2, 0],
        rotation: [0, 0, S, S],
        scale: [2, 1, 1],
    },
]);

/** Every track of `clip` at `time`, one after the other. */
function sampled(clip: BrioAnimationClip, time: number): number[] {
    return clip.tracks.flatMap((track) => {
        const out = new Float32Array(4);
        sampleTrack(track, new Float64Array([time, 0]), new Uint32Array(1), 0, out, 0);
        return Array.from(out).slice(0, track.path === "rotation" ? 4 : 3);
    });
}

function expectClose(actual: number[], expected: number[], digits = 4): void {
    expect(actual).toHaveLength(expected.length);
    actual.forEach((value, i) => expect(value).toBeCloseTo(expected[i], digits));
}

/** One clip with every interpolation, keys inside its length and one event on each side of the middle. */
const combo = new BrioAnimationClip("combo", { duration: 2 })
    .rotation(
        "upper",
        [0, 0.8, 2],
        [
            [0, 0, 0, 1],
            [0, 0, S, S],
            [S, 0, 0, S],
        ],
    )
    .translation("root", [0.25, 1, 1.5], [0, 0, 0, 1, 2, 3, 4, 0, 4], "step")
    .translation(
        "lower",
        [0.25, 1, 1.75],
        [
            // The unused first and last tangents hold values a wrong cut would show
            [9, 9, 9, 0, 0, 0, 1, 2, 0],
            [0, 3, 1, 1, 1, 1, 2, 0, -1],
            [1, 0, 0, 3, 0, 2, 9, 9, 9],
        ],
        "cubic",
    )
    .scale("upper", [0.5], [2, 2, 2])
    .addEvent(0.5, "early")
    .addEvent(1.5, "late");

describe("Authoring clips", () => {
    it("rejects a bone that the skeleton does not have", () => {
        const clip = new BrioAnimationClip("wave", { skeleton: arm });
        clip.rotation("upper", [0], [0, 0, 0, 1]);
        expect(() => clip.rotation("wrist", [0], [0, 0, 0, 1])).toThrow(
            "BrioAnimationClip 'wave': rotation of bone 'wrist': the skeleton 'skl_arm' has no such bone.",
        );
    });

    it("cuts a part with the same motion", () => {
        for (const [start, end] of [
            [0.1, 0.2],
            [0.1, 1.2],
            [0.25, 1],
            [0.9, 2],
            [1, 1.75],
            [0, 2],
        ]) {
            const part = combo.subclip("part", start, end);
            expect(part.duration).toBeCloseTo(end - start);
            expect(part.tracks[0].times[0]).toBe(0);
            // The last moment belongs to the next key of a "step" track
            for (let i = 0; i < 40; i++) {
                const t = ((i + 0.5) / 40) * (end - start);
                expectClose(sampled(part, t), sampled(combo, start + t));
            }
        }
        expect(combo.subclip("part", 0.5, 1).events).toEqual([{ time: 0, name: "early" }]);
        expect(() => combo.subclip("part", 1, 3)).toThrow(/no part from 1 to 3 s in 2 s/);
        expect(() => combo.subclip("part", 1, 1)).toThrow(RangeError);
    });

    it("takes the length of a clip as its end, whatever the precision of the last key", () => {
        const clip = new BrioAnimationClip("a").scale("root", [0, 0.9], [1, 1, 1, 2, 2, 2]);
        expect(clip.duration).toBeLessThan(0.9);
        expect(clip.subclip("b", 0.1, 0.9).duration).toBeCloseTo(0.8);
    });

    it("plays backwards", () => {
        const back = combo.reverse("back");
        expect(back.duration).toBe(2);
        for (let i = 0; i < 80; i++) {
            const t = ((i + 0.5) / 80) * 2;
            expectClose(sampled(back, t), sampled(combo, 2 - t));
        }
        expect(back.events).toEqual([
            { time: 0.5, name: "late" },
            { time: 1.5, name: "early" },
        ]);
    });

    it("moves to another skeleton by bone name", () => {
        const tall = BrioSkeleton.create("skl_tall", [
            { name: "hips" },
            { name: "root", parent: "hips" },
            { name: "thigh", parent: "root", position: [0, 0, 4] },
        ]);
        const clip = combo.retarget(tall, { names: { lower: "thigh" } });
        expect(clip.tracks.map(({ bone, path, boneIndex }) => [bone, path, boneIndex])).toEqual([
            ["root", "translation", 1],
            ["thigh", "translation", 2],
        ]);
        expect([clip.duration, clip.events.length]).toEqual([2, 2]);
        expect(clip.tracks[1].values).toEqual(combo.tracks[2].values);

        // Twice the length: the offsets from the rest pose double, and so do the tangents
        const fitted = combo.retarget(tall, { names: { lower: "thigh" }, from: arm });
        for (const t of [0.25, 0.7, 1, 1.3, 1.75]) {
            const [x, y, z] = sampled(combo, t).slice(7, 10);
            expectClose(sampled(fitted, t).slice(3, 6), [x * 2, (y - 2) * 2, 4 + z * 2]);
        }
        expect(() => combo.retarget(BrioSkeleton.create("skl_box", [{ name: "lid" }]))).toThrow(
            /no bone of the skeleton 'skl_box'/,
        );
    });

    it("is written and read as JSON", () => {
        const measured = combo.additiveFrom(combo, 1);
        for (const clip of [combo, measured, new BrioAnimationClip("empty")]) {
            const text = JSON.stringify(clip);
            const back = BrioAnimationClip.fromJSON(JSON.parse(text) as BrioAnimationClipData);
            expect(JSON.stringify(back)).toBe(text);
            expect(back.tracks).toEqual(clip.tracks);
        }
        const data = combo.toJSON();
        const broken = { ...data, tracks: [{ ...data.tracks[0], times: [0, 0.8, 0.5] }] };
        expect(() => BrioAnimationClip.fromJSON(broken)).toThrow(/bone 'upper': key 2/);
        const names = BrioSkeleton.create("skl_box", [{ name: "lid" }]);
        expect(() => BrioAnimationClip.fromJSON(data, { skeleton: names })).toThrow(/no such bone/);
    });

    it("writes a skeleton as the list create() takes", () => {
        const bones = arm.toBones();
        expect(bones[0]).toEqual({ name: "root" });
        expect(bones[1]).toEqual({ name: "upper", parent: "root", position: [0, 1, 0] });
        const parsed = JSON.parse(JSON.stringify(bones)) as typeof bones;
        const copy = BrioSkeleton.create("skl_arm", parsed);
        expect([copy.boneNames, copy.parents, copy.rest]).toEqual([
            arm.boneNames,
            arm.parents,
            arm.rest,
        ]);
        const twins = new BrioSkeleton(
            "twins",
            ["a", "a"],
            Int32Array.of(-1, 0),
            new Float32Array(20),
        );
        expect(() => twins.toBones()).toThrow(/two bones are called 'a'/);
    });
});

describe("Poses and clips", () => {
    const animated = (): BrioAnimator =>
        new BrioAnimator(new BrioObject3D("hero"), new BrioPose(arm), [combo]);

    it("makes a clip from captured poses, with tracks for what differs from the rest pose only", () => {
        const animator = animated();
        const standing = new BrioPose(arm);
        animator.play("combo").update(0.4);
        const middle = animator.capturePose();
        animator.update(0.4);
        const late = animator.capturePose();
        expect(late.local).not.toEqual(middle.local);

        const clip = BrioAnimationClip.fromPoses("bend", [standing, middle, late], [0, 1, 2]);
        // The root is still in its rest pose at both moments
        expect(clip.tracks.map(({ bone, path }) => `${bone} ${path}`)).toEqual([
            "upper rotation",
            "upper scale",
            "lower translation",
        ]);
        const player = new BrioAnimator(new BrioObject3D("other"), new BrioPose(arm), [clip]);
        player.play("bend").update(1);
        expectClose(Array.from(player.pose.local), Array.from(middle.local));

        const box = new BrioPose(BrioSkeleton.create("skl_box", [{ name: "lid" }]));
        expect(() => BrioAnimationClip.fromPoses("bad", [standing, box], [0, 1])).toThrow(
            /pose 1 belongs to the skeleton 'skl_box'/,
        );
        expect(() => BrioAnimationClip.fromPoses("bad", [standing], [0, 1])).toThrow(/2 times/);
    });

    it("measures an additive layer from the reference clip", () => {
        const idle = new BrioAnimationClip("idle").translation("root", [0], [0, 1, 0]);
        const aim = new BrioAnimationClip("aim").translation("root", [0], [0, 1, 5]);
        const lean = (clip: BrioAnimationClip): number[] => {
            const animator = new BrioAnimator(new BrioObject3D("hero"), new BrioPose(arm), [
                idle,
                clip,
            ]);
            animator.addLayer("top", { mode: "additive" });
            animator.play("idle").play("aim", { layer: "top" }).update(0.1);
            return Array.from(animator.pose.local.subarray(0, 3));
        };
        // Its own first frame is the whole motion of a clip of one key
        expect(lean(aim)).toEqual([0, 1, 0]);
        expect(lean(aim.additiveFrom(idle))).toEqual([0, 1, 5]);
    });
});
