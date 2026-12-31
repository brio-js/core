import { describe, expect, it } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BrioPose, BrioSkeleton, type BrioBoneDefinition } from "../../src/animation/BrioSkeleton";
import {
    BrioLookAt,
    BrioSpringBones,
    BrioTwoBoneIK,
    type ProceduralPoint,
} from "../../src/animation/procedural";
import { BrioRandom } from "../../src/math/BrioRandom";
import { BrioObject3D } from "../../src/objects/BrioObject3D";

const LEG: BrioBoneDefinition[] = [
    { name: "hips", position: [0, 1, 0] },
    { name: "thigh", parent: "hips", position: [0.1, 0, 0] },
    { name: "shin", parent: "thigh", position: [0, -0.5, 0.05] },
    { name: "foot", parent: "shin", position: [0, -0.45, -0.05] },
];

function character(bones: BrioBoneDefinition[]) {
    const root = new BrioObject3D("hero");
    const pose = new BrioPose(BrioSkeleton.create("s", bones));
    root.animator = new BrioAnimator(root, pose);
    /** World position of a point of a bone. */
    const at = (name: string, local: [number, number, number] = [0, 0, 0]): number[] => {
        pose.updateWorld();
        const o = pose.skeleton.boneIndex(name) * 16;
        const apply = (m: ArrayLike<number>, k: number, [x, y, z]: number[]): number[] =>
            [0, 1, 2].map(
                (r) => m[k + r] * x + m[k + 4 + r] * y + m[k + 8 + r] * z + m[k + 12 + r],
            );
        return apply(root.transform.worldMatrix, 0, apply(pose.world, o, local));
    };
    return { root, pose, at, animator: root.animator };
}

const list = ({ x, y, z }: ProceduralPoint): number[] => [x, y, z];

function expectClose(actual: number[], expected: number[], digits = 4): void {
    expect(actual).toHaveLength(expected.length);
    expected.forEach((value, i) => expect(actual[i]).toBeCloseTo(value, digits));
}

const minus = (a: number[], b: number[]): number[] => a.map((v, i) => v - b[i]);
const size = (a: number[]): number => Math.hypot(...a);
const along = (a: number[], b: number[]): number =>
    a.reduce((sum, v, i) => sum + v * b[i], 0) / (size(a) * size(b));

describe("BrioTwoBoneIK", () => {
    it("brings the end to world points, for any pose, place, turn, size and mirror", () => {
        const random = new BrioRandom(5);
        const some = (scale: number): number => (random.next() * 2 - 1) * scale;
        for (let i = 0; i < 200; i++) {
            const { root, pose, at } = character([
                {
                    name: "armature",
                    rotation: [-Math.SQRT1_2, 0, 0, Math.SQRT1_2],
                    scale: [2, 2, 2],
                },
                { ...LEG[0], parent: "armature" },
                ...LEG.slice(1),
            ]);
            root.transform.position = { x: some(5), y: some(5), z: some(5) };
            root.transform.rotation = { x: some(3), y: some(3), z: some(3) };
            const s = 0.5 + random.next();
            root.transform.scale = { x: i % 3 === 0 ? -s : s, y: s, z: s };
            for (const bone of [1, 2, 3, 4]) {
                const q = [some(1), some(1), some(1), 1.2];
                const l = size(q);
                pose.setRotation(bone, q[0] / l, q[1] / l, q[2] / l, q[3] / l);
            }
            const start = at("thigh");
            const lengths = [size(minus(at("shin"), start)), size(minus(at("foot"), at("shin")))];
            const axes = [at("foot", [1, 0, 0]), at("foot", [0, 0, 1])].map((p) =>
                minus(p, at("foot")),
            );
            const [x, y, z] = [some(1), some(1), some(1)];
            const reach = (lengths[0] + lengths[1]) * (0.15 + 0.8 * random.next());
            const k = reach / Math.hypot(x, y, z);
            const ik = new BrioTwoBoneIK(root, { end: "foot" });
            ik.target = { x: start[0] + x * k, y: start[1] + y * k, z: start[2] + z * k };
            if (i % 2) ik.pole = { x: some(20), y: some(20), z: some(20) };
            ik.solve(pose);
            expectClose(at("foot"), list(ik.target), 3);
            expect(size(minus(at("shin"), at("thigh")))).toBeCloseTo(lengths[0], 4);
            // The foot keeps its direction
            expectClose(minus(at("foot", [1, 0, 0]), at("foot")), axes[0], 3);
            expectClose(minus(at("foot", [0, 0, 1]), at("foot")), axes[1], 3);
            if (!ik.pole) continue;
            // The knee is on the side of the pole, seen along the limb
            const line = minus(at("foot"), start);
            const flat = (p: number[]): number[] => {
                const v = minus(p, start);
                const d = v.reduce((sum, c, n) => sum + c * line[n], 0) / size(line) ** 2;
                return v.map((c, n) => c - line[n] * d);
            };
            expect(along(flat(at("shin")), flat(list(ik.pole)))).toBeGreaterThan(0.999);
        }
    });

    it("points a straight limb at what is out of reach, and bends a straight one forward", () => {
        const { root, pose, at } = character([
            { name: "hips", position: [0, 1, 0] },
            { name: "thigh", parent: "hips", position: [0, 0, 0] },
            { name: "shin", parent: "thigh", position: [0, -0.5, 0] },
            { name: "foot", parent: "shin", position: [0, -0.5, 0] },
        ]);
        const ik = new BrioTwoBoneIK(root, { end: "foot" });
        ik.solve(pose);
        expectClose(at("foot"), [0, 0, 0]);
        ik.target = { x: 0, y: 0.4, z: 0 };
        ik.solve(pose);
        expectClose(at("foot"), [0, 0.4, 0]);
        expect(at("shin")[2]).toBeGreaterThan(0.3);
        ik.pole = { x: -5, y: 0.7, z: 0 };
        pose.reset();
        ik.solve(pose);
        expect(at("shin")[0]).toBeLessThan(-0.3);
        ik.target = { x: 9, y: 1, z: 0 };
        ik.solve(pose);
        expectClose(at("foot"), [1, 1, 0], 2);
        // On the joint itself: folded, and finite
        ik.target = { x: 0, y: 1, z: 0 };
        ik.solve(pose);
        expect(size(minus(at("foot"), [0, 1, 0]))).toBeLessThan(0.01);
    });

    it("goes part of the way by its weight and tilts the end to the ground", () => {
        const { root, pose, at } = character(LEG);
        const from = at("foot");
        const ik = new BrioTwoBoneIK(root, { end: "foot", weight: 0.5 });
        ik.target = { x: from[0], y: from[1] + 0.4, z: from[2] };
        ik.solve(pose);
        expectClose(at("foot"), [from[0], from[1] + 0.2, from[2]]);
        pose.reset();
        root.transform.rotation = { x: 0, y: 1, z: 0 };
        ik.weight = 1;
        ik.target = { x: 0, y: 0.3, z: 0 };
        ik.normal = { x: 0.6, y: 0.8, z: 0 };
        ik.solve(pose);
        expectClose(minus(at("foot", [0, 1, 0]), at("foot")), [0.6, 0.8, 0]);
        ik.weight = 0;
        const version = pose.version;
        ik.solve(pose);
        expect(pose.version).toBe(version);
    });

    it("names what is wrong", () => {
        const { root } = character(LEG);
        expect(() => new BrioTwoBoneIK(root, { end: "toe" })).toThrow(/'s' has no bone 'toe'/);
        expect(() => new BrioTwoBoneIK(root, { end: "thigh" })).toThrow(/two bones above it/);
        expect(() => new BrioTwoBoneIK(root, { end: "foot", start: "shin" })).toThrow(/above it/);
        expect(() => new BrioTwoBoneIK(new BrioObject3D("box"), { end: "a" })).toThrow(
            /'box' has no animator/,
        );
    });
});

describe("BrioLookAt", () => {
    const HEAD: BrioBoneDefinition[] = [
        { name: "neck", position: [0, 1, 0], rotation: [0, 0, Math.SQRT1_2, Math.SQRT1_2] },
        { name: "head", parent: "neck", position: [0.2, 0, 0] },
    ];

    it("turns the bone to the target within its limits, without rolling", () => {
        const { root, pose, at } = character(HEAD);
        root.transform.rotation = { x: 0, y: 0.4, z: 0 };
        root.transform.position = { x: 3, y: 0, z: 0 };
        // The neck lies on its side: the up of the head is the -x of its bone
        const look = new BrioLookAt(root, { bone: "head", up: "x", frequency: 0, maxPitch: 1 });
        const facing = (): number[] => minus(at("head", [0, 0, 1]), at("head"));
        const straight = facing();
        const eye = at("head");
        look.target = { x: eye[0] + 1, y: eye[1] + 0.5, z: eye[2] + 1 };
        look.solve(pose, 0);
        expect(along(facing(), [1, 0.5, 1])).toBeCloseTo(1, 6);
        // The side of the head stays level
        expect(minus(at("head", [0, 1, 0]), at("head"))[1]).toBeCloseTo(0);
        pose.reset();
        look.maxYaw = 0.3;
        look.target = { x: eye[0] - 5, y: eye[1], z: eye[2] };
        look.solve(pose, 0);
        expect(along(facing(), straight)).toBeCloseTo(Math.cos(0.3), 5);
        pose.reset();
        look.weight = 0.5;
        look.solve(pose, 0);
        expect(along(facing(), straight)).toBeCloseTo(Math.cos(0.15), 5);
    });

    it("starts and stops softly, and returns to the clip without a target", () => {
        const { root, pose, animator } = character([{ name: "head" }]);
        const look = new BrioLookAt(root, { bone: "head" });
        animator.postPose((edited, dt) => {
            edited.reset();
            look.solve(edited, dt);
        });
        look.target = { x: 1, y: 0, z: 1 };
        const yaw = (): number => 2 * Math.atan2(pose.local[4], pose.local[6]);
        animator.update(1 / 60);
        expect(yaw()).toBeGreaterThan(0);
        expect(yaw()).toBeLessThan(0.05);
        for (let i = 0; i < 120; i++) animator.update(1 / 60);
        expect(yaw()).toBeCloseTo(Math.PI / 4, 3);
        look.target = undefined;
        for (let i = 0; i < 120; i++) animator.update(1 / 60);
        expect(yaw()).toBeCloseTo(0, 3);
        expect(() => new BrioLookAt(root, { bone: "head", up: "-z" })).toThrow(/lie on one line/);
    });
});

describe("BrioSpringBones", () => {
    const TAIL: BrioBoneDefinition[] = [
        { name: "hips", position: [0, 1, 0] },
        { name: "tail.1", parent: "hips", position: [0, 0, -0.2] },
        { name: "tail.2", parent: "tail.1", position: [0, 0, -0.3] },
        { name: "tail.3", parent: "tail.2", position: [0, 0, -0.3] },
    ];

    it("lags behind a movement, keeps the lengths and settles where the clip is", () => {
        const { root, pose, at } = character(TAIL);
        const tail = new BrioSpringBones(root, { from: "tail.1", frequency: 2, damping: 0.4 });
        const run = (frames: number): void => {
            for (let i = 0; i < frames; i++) {
                pose.reset();
                tail.solve(pose, 1 / 60);
            }
        };
        run(5);
        expectClose(at("tail.3"), [0, 1, -0.8]);
        root.transform.position = { x: 0.5, y: 0, z: 0 };
        run(3);
        expect(at("tail.3")[0]).toBeLessThan(0.4);
        expect(at("tail.1")[0]).toBeCloseTo(0.5);
        expect(size(minus(at("tail.3"), at("tail.2")))).toBeCloseTo(0.3, 5);
        run(400);
        expectClose(at("tail.3"), [0.5, 1, -0.8], 3);
        // Moved far away at once
        root.transform.position = { x: 50, y: 0, z: 0 };
        tail.reset();
        run(1);
        expectClose(at("tail.3"), [50, 1, -0.8]);
        tail.gravity = { x: 0, y: -30, z: 0 };
        run(300);
        expect(at("tail.3")[1]).toBeLessThan(0.95);
        expect(at("tail.3")[1]).toBeGreaterThan(0.3);
    });

    it("gives the same motion for the same steps, and survives long ones", () => {
        const swing = (steps: number[]): number[] => {
            const { root, pose, animator } = character(TAIL);
            const sway = new BrioAnimationClip("sway").rotation(
                "hips",
                [0, 0.5, 1],
                [0, 0, 0, 1, 0, 0.6, 0, 0.8, 0, 0, 0, 1],
            );
            const mover = new BrioAnimator(root, pose, [sway]);
            const tail = new BrioSpringBones(root, { from: "tail.1", frequency: 9, damping: 0 });
            mover.postPose((edited, dt) => tail.solve(edited, dt));
            mover.play("sway");
            for (const dt of steps) mover.update(dt);
            expect(animator).toBeDefined();
            return Array.from(pose.local);
        };
        const steps = Array.from({ length: 90 }, (_, i) => (i % 7 === 0 ? 0.05 : 1 / 60));
        expect(swing(steps)).toEqual(swing(steps));
        for (const value of swing([3, 0, 10, 0.2, 0.2])) expect(Math.abs(value)).toBeLessThan(2);
    });

    it("measures last bones by an option and refuses bones without length", () => {
        const { root } = character([{ name: "a" }, { name: "b", parent: "a" }]);
        expect(() => new BrioSpringBones(root, { from: "a" })).toThrow(/bone 'a' has no length/);
        const { root: other, pose, at } = character(TAIL);
        const tail = new BrioSpringBones(other, { from: "tail.3", tipLength: 1 });
        tail.gravity = { x: 1000, y: 0, z: 0 };
        for (let i = 0; i < 300; i++) {
            pose.reset();
            tail.solve(pose, 1 / 60);
        }
        expect(minus(at("tail.3", [0, 0, -1]), at("tail.3"))[0]).toBeGreaterThan(0.9);
    });
});

describe("Post-pose edits", () => {
    it("read the matrices of the pose of this update", () => {
        const { root, pose } = character([{ name: "a" }]);
        const rise = new BrioAnimationClip("rise").translation("a", [0, 1], [0, 0, 0, 0, 1, 0]);
        const animator = new BrioAnimator(root, pose, [rise]);
        const heights: number[] = [];
        animator.postPose((edited) => {
            edited.updateWorld();
            heights.push(edited.world[13]);
        });
        animator.play("rise").update(0.25);
        animator.update(0.5);
        expect(heights).toEqual([0.25, 0.75]);
    });

    it("gives the seconds since the last edit, also with an update rate", () => {
        const { animator } = character([{ name: "a" }]);
        const seen: number[] = [];
        animator.postPose((_, dt) => seen.push(dt));
        animator.speed = 0.5;
        animator.update(0.2);
        expect(seen).toEqual([0.1]);
        animator.speed = 1;
        animator.updateRate = 10;
        for (let i = 0; i < 40; i++) animator.update(0.025);
        expect(seen).toHaveLength(11);
        for (const dt of seen.slice(2)) expect(dt).toBeCloseTo(0.1);
    });
});
