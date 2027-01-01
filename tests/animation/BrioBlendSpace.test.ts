import { describe, expect, it } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioAnimationStateMachine } from "../../src/animation/BrioAnimationStateMachine";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BrioPose, BrioSkeleton, type BrioBoneDefinition } from "../../src/animation/BrioSkeleton";
import { blendTriangles } from "../../src/animation/blendTriangles";
import { ComponentStorage } from "../../src/ecs/ComponentStorage";
import { Matrix4 } from "../../src/math/index";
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

describe("Blend spaces of two values", () => {
    /** Each clip holds the hips at its own place, so the pose tells the shares. */
    const still = (name: string, x: number, z: number, seconds = 1) =>
        new BrioAnimationClip(name).translation("hips", [0, seconds], [x, 1, z, x, 1, z]);
    const places: [string, number, number][] = [
        ["Idle", 0, 0],
        ["Forward", 0, 1],
        ["Back", 0, -1],
        ["Left", -1, 0],
        ["Right", 1, 0],
    ];
    const make = (points = places) => {
        const made = character();
        for (const [name, x, y] of points) made.animator.addClip(still(name, x, y));
        made.animator
            .addBlendSpace(
                "Strafe",
                points.map(([clip, x, y]) => ({ clip, at: [x, y] as const })),
            )
            .play("Strafe");
        return made;
    };

    it("mixes the clips around the value, and the nearest at the border for one outside", () => {
        const { animator, at } = make([...places.slice(1), places[0]]);
        for (const [x, y, px, py] of [
            [0, 0, 0, 0],
            [0.25, 0.5, 0.25, 0.5],
            [-0.3, -0.6, -0.3, -0.6],
            [-0.5, 0.5, -0.5, 0.5],
            [0, 3, 0, 1],
            [2, 2, 0.5, 0.5],
            [-4, 0.1, -1, 0],
        ]) {
            animator.setBlend("Strafe", x, y).update(0.1);
            expectClose(at(), [px, 1, py]);
        }
    });

    it("covers a grid and a circle without a gap or an overlap", () => {
        const grid = [-1, 0, 1].flatMap((x) =>
            [-1, 0, 1].map((y): [string, number, number] => [`g${x}${y}`, x, y]),
        );
        const circle = Array.from({ length: 8 }, (_, i): [string, number, number] => [
            `c${i}`,
            Math.cos((i * Math.PI) / 4),
            Math.sin((i * Math.PI) / 4),
        ]);
        for (const points of [grid, circle]) {
            const { animator, at } = make(points);
            // Places are the values themselves, so the mix is right everywhere when it gives the value back
            for (let x = -0.6; x <= 0.6; x += 0.15) {
                for (let y = -0.6; y <= 0.6; y += 0.15) {
                    animator.setBlend("Strafe", x, y).update(0.01);
                    expectClose(at(), [x, 1, y]);
                }
            }
            const count = points.length;
            const x = Float64Array.from(points, (p) => p[1]);
            const y = Float64Array.from(points, (p) => p[2]);
            // Eight triangles in the grid, and a polygon of n corners has n - 2
            expect(blendTriangles(x, y)).toHaveLength(3 * (count === 9 ? 8 : 6));
        }
    });

    it("keeps one rhythm, reports the heaviest clip, and comes back from a saved state", () => {
        const { root, animator } = make();
        animator.addClip(still("Fast", 1, 1, 0.5)).addClip(still("Slow", 3, 0, 2));
        animator.getClip("Slow")?.addEvent(1, "slow");
        animator.getClip("Fast")?.addEvent(0.25, "fast");
        const heard: string[] = [];
        for (const name of ["slow", "fast"]) animator.onEvent(name, () => heard.push(name));
        animator
            .addBlendSpace("Mix", [
                { clip: "Slow", at: [0, 0] },
                { clip: "Fast", at: [1, 0] },
                { clip: "Idle", at: [0, 1] },
            ])
            .setBlend("Mix", 0.2, 0.2)
            .play("Mix");
        // 0.6 of 2 s, 0.2 of 0.5 s and 0.2 of 1 s are 1.5 s, and the time counts in the longest clip
        animator.update(0.75 + 1e-6);
        expect(animator.time()).toBeCloseTo(1);
        expect(heard).toEqual(["slow"]);
        const state = animator.captureState();
        expect(state.blends?.Mix).toBe(0.2);
        expect(state.blendsY).toEqual({ Strafe: 0, Mix: 0.2 });
        const twin = animator.cloneFor(new BrioObject3D("twin"), () => undefined);
        animator.setBlend("Mix", 0.8, 0.1);
        expect(twin.captureState().blendsY).toEqual({ Strafe: 0, Mix: 0.2 });
        animator.restoreState(state);
        expect(animator.captureState()).toEqual(state);
        expect(root.animator).toBe(animator);
    });

    it("is driven by two parameters of a state machine", () => {
        const { animator, at } = make();
        const machine = new BrioAnimationStateMachine(
            {
                initial: "move",
                parameters: { side: 0, ahead: 0 },
                states: { move: { clip: "Strafe", blend: ["side", "ahead"] } },
                transitions: [],
            },
            animator,
        );
        machine.set("side", -0.5).set("ahead", 0.25).update(0.1);
        animator.update(0.1);
        expectClose(at(), [-0.5, 1, 0.25]);
    });

    it("explains places that cannot be joined", () => {
        const { animator } = make();
        const at =
            (...values: (number | [number, number])[]) =>
            () =>
                animator.addBlendSpace(
                    "Bad",
                    values.map((value) => ({ clip: "Idle", at: value })),
                );
        expect(at([0, 0], [1, 1], [2, 2])).toThrow(/every clip on one line/);
        expect(at([0, 0], [1, 1], [0, 0])).toThrow(/a value of its own/);
        expect(at([0, 0], [1, 1], 3)).toThrow(/at one value and clips at two/);
        expect(at([0, 0], [1, Number.NaN], [0, 1])).toThrow(/a value of its own/);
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

    describe("with turns", () => {
        /**
         * A walk along a quarter of a circle that leans and turns left by 90 degrees, as a program where z points up writes
         * it when `zUp` is set. It starts at `x` and `z`.
         */
        const curve = (name: string, zUp = false, startX = 0, startZ = 0) => {
            const times = Array.from({ length: 31 }, (_, i) => i / 30);
            return new BrioAnimationClip(name)
                .translation(
                    "hips",
                    times,
                    times.flatMap((t) => {
                        const x = startX + 2 - 2 * Math.cos((t * Math.PI) / 2);
                        const y = 1 + Math.sin(t * Math.PI) / 4;
                        const z = startZ + 2 * Math.sin((t * Math.PI) / 2);
                        return zUp ? [x, -z, y] : [x, y, z];
                    }),
                )
                .rotation(
                    "hips",
                    times,
                    times.flatMap((t) => {
                        const turn = (t * Math.PI) / 4;
                        // Turned about y after leaning about x
                        const lean = 0.2 * Math.sin(t * Math.PI);
                        const x = Math.cos(turn) * Math.sin(lean);
                        const y = Math.sin(turn) * Math.cos(lean);
                        const z = -Math.sin(turn) * Math.sin(lean);
                        const w = Math.cos(turn) * Math.cos(lean);
                        return zUp
                            ? [h * (x + w), h * (y - z), h * (z + y), h * (w - x)]
                            : [x, y, z, w];
                    }),
                );
        };
        const rest = ({ position: [x, , z] = [0, 0, 0] }: BrioBoneDefinition) => ({ x, z });
        /** The hips as the world sees them. */
        const seen = (root: BrioObject3D, pose: BrioPose): Float32Array => {
            pose.updateWorld();
            const last = (pose.skeleton.boneCount - 1) * 16;
            return Matrix4.multiply(
                Matrix4.create(),
                root.transform.worldMatrix,
                pose.world.slice(last, last + 16),
            );
        };

        it.each([
            ["hips of its own", [{ name: "hips", position: [0, 1, 0] }]],
            ["hips beside the center", [{ name: "hips", position: [0.3, 1, -0.2] }]],
            [
                "hips below an armature",
                [
                    { name: "armature", position: [0.5, 0, 0], rotation: [-h, 0, 0, h] },
                    { name: "hips", parent: "armature", position: [0, 0, 1] },
                ],
            ],
        ] as [string, BrioBoneDefinition[]][])(
            "leaves the body where the clip puts it, with %s",
            (_, bones) => {
                const plain = character(bones);
                const moved = character(bones);
                for (const { root, animator } of [plain, moved]) {
                    root.transform.position = { x: 3, y: 0, z: 1 };
                    root.transform.quaternion = { x: 0, y: h, z: 0, w: h };
                    // Only what moves after the first frame counts, so the clip starts from the rest pose
                    const { x, z } = bones.length > 1 ? { x: 0, z: 0 } : rest(bones[0]);
                    animator.addClip(curve("Curve", bones.length > 1, x, z));
                }
                moved.animator.setRootMotion({ bone: "hips", turn: true });
                for (const { animator } of [plain, moved]) animator.play("Curve", { loop: false });
                for (let i = 0; i < 24; i++) {
                    plain.animator.update(0.05);
                    moved.animator.update(0.05);
                    const expected = seen(plain.root, plain.pose);
                    const actual = seen(moved.root, moved.pose);
                    for (let k = 0; k < 16; k++) expect(actual[k]).toBeCloseTo(expected[k], 4);
                }
            },
        );

        it("goes on from where the last round ended, in small steps as in a large one", () => {
            const walk = (steps: number, speed = 1) => {
                const { root, animator } = character();
                animator.addClip(curve("Curve")).setRootMotion({ bone: "hips", turn: true });
                animator.play("Curve", { loop: true, speed });
                let turned = 0;
                for (let i = 0; i < steps; i++) {
                    animator.update(3.5 / steps);
                    turned += animator.rootTurn;
                }
                const { position, quaternion } = root.transform;
                return { x: position.x, z: position.z, w: Math.abs(quaternion.w), turned };
            };
            const small = walk(70);
            // Three and a half quarters of the circle around (2, 0)
            const angle = 3.5 * (Math.PI / 2);
            expect(small.turned).toBeCloseTo(angle, 4);
            expect(small.x).toBeCloseTo(2 - 2 * Math.cos(angle), 2);
            expect(small.z).toBeCloseTo(2 * Math.sin(angle), 2);
            const large = walk(1);
            for (const axis of ["x", "z", "w"] as const) {
                expect(large[axis]).toBeCloseTo(small[axis], 4);
            }
            const back = walk(70, -1);
            expect(back.turned).toBeCloseTo(-angle, 4);
            expect(walk(1, -1).x).toBeCloseTo(back.x, 4);
        });

        it("keeps the heading of the bone at rest and its lean, and reports the turn of a body", () => {
            const { root, pose, animator } = character();
            animator.addClip(curve("Curve"));
            animator.setRootMotion({ bone: "hips", turn: true, apply: false }).play("Curve");
            animator.update(0.5);
            expect(animator.rootTurn).toBeCloseTo(Math.PI / 4, 4);
            expect(root.transform.quaternion.w).toBe(1);
            expectClose(pose.local.subarray(3, 7), [Math.sin(0.2), 0, 0, Math.cos(0.2)]);
            animator.update(0);
            expect(animator.rootTurn).toBe(0);
            animator.setRootMotion(undefined).update(0);
            expect(pose.local[4]).toBeGreaterThan(0.3);
        });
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

    it("follows the size of the character on screen", () => {
        const { pose, animator } = character();
        animator.updateRates = [
            { below: 0.05, rate: 5 },
            { below: 0.25, rate: 10 },
        ];
        animator.play("Walk").update(0.01);
        let frame = 0;
        const posed = (...sizes: number[]) => {
            let count = 0;
            for (let i = 0; i < 100; i++) {
                frame++;
                // Two meshes of one character: the largest counts
                for (const size of sizes) pose.reportSize(Float64Array.of(size), frame);
                const before = pose.version;
                animator.update(0.02);
                if (pose.version !== before) count++;
            }
            return count;
        };
        expect(posed(0.01, 0.2)).toBe(20);
        expect(posed(0.2, 0.01)).toBe(20);
        expect(posed(0.02)).toBe(10);
        expect(posed(0.5, 0.1)).toBe(100);
        // Not drawn: the last size holds
        expect(posed()).toBe(100);
        animator.updateRate = 25;
        expect(posed(0.3)).toBe(50);
    });
});
