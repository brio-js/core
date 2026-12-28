import { describe, expect, it } from "vitest";
import { BrioAnimationClip, sampleTrack } from "../../src/animation/BrioAnimationClip";

function sample(clip: BrioAnimationClip, time: number, cursors = new Uint32Array(1)): number[] {
    const out = new Float32Array(4);
    sampleTrack(clip.tracks[0], new Float64Array([time, 0]), cursors, 0, out, 0);
    return Array.from(out).slice(0, clip.tracks[0].path === "rotation" ? 4 : 3);
}

describe("BrioAnimationClip", () => {
    it("takes its duration from the last key, or from the option", () => {
        const clip = new BrioAnimationClip("a").translation(
            "b",
            [0, 2],
            [
                [0, 0, 0],
                [1, 0, 0],
            ],
        );
        expect(clip.duration).toBe(2);
        expect(clip.loop).toBe(true);
        expect(new BrioAnimationClip("c", { duration: 3, loop: false }).duration).toBe(3);
    });

    it("interpolates linearly and clamps outside the keys", () => {
        const clip = new BrioAnimationClip("a").translation(
            "b",
            [1, 2, 4],
            [0, 0, 0, 10, 0, 0, 10, 20, 0],
        );
        expect(sample(clip, 0)).toEqual([0, 0, 0]);
        expect(sample(clip, 1.5)).toEqual([5, 0, 0]);
        expect(sample(clip, 3)).toEqual([10, 10, 0]);
        expect(sample(clip, 9)).toEqual([10, 20, 0]);
    });

    it("gives the same value whatever order the times are sampled in", () => {
        const times = Array.from({ length: 50 }, (_, i) => i * 0.1);
        const clip = new BrioAnimationClip("a").translation(
            "b",
            times,
            times.flatMap((_, i) => [i, 0, 0]),
        );
        const cursors = new Uint32Array(1);
        for (const t of [0.05, 0.15, 0.31, 2.25, 4.85, 0.35, 3.05, 0.01, 4.89]) {
            expect(sample(clip, t, cursors)[0]).toBeCloseTo(t * 10, 3);
        }
    });

    it("holds each key with step interpolation", () => {
        const clip = new BrioAnimationClip("a").scale("b", [0, 1], [1, 1, 1, 3, 3, 3], "step");
        expect(sample(clip, 0.99)).toEqual([1, 1, 1]);
        expect(sample(clip, 1)).toEqual([3, 3, 3]);
    });

    it("follows the glTF cubic spline formula", () => {
        // Two keys, zero tangents: smoothstep between the values
        const clip = new BrioAnimationClip("a").translation(
            "b",
            [0, 2],
            [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 8, 0, 0, 0, 0, 0],
            "cubic",
        );
        expect(sample(clip, 0.5)[0]).toBeCloseTo(8 * (3 * 0.0625 - 2 * 0.015625), 5);
        expect(sample(clip, 1)[0]).toBeCloseTo(4, 5);
    });

    it("turns rotations along the shortest arc", () => {
        const h = Math.SQRT1_2;
        const clip = new BrioAnimationClip("a").rotation("b", [0, 1], [0, 0, 0, 1, 0, 0, -h, -h]);
        const [x, y, z, w] = sample(clip, 0.5);
        expect([x, y]).toEqual([0, 0]);
        expect(Math.abs(z)).toBeCloseTo(Math.sin(Math.PI / 8), 5);
        expect(Math.abs(w)).toBeCloseTo(Math.cos(Math.PI / 8), 5);
        expect(z * w).toBeGreaterThan(0);
    });

    it("names the bone and the key of a bad track", () => {
        const clip = new BrioAnimationClip("a");
        expect(() => clip.translation("arm", [0, 0], [0, 0, 0, 0, 0, 0])).toThrow(/arm.*key 1/);
        expect(() => clip.translation("arm", [0], [0, 0])).toThrow(/arm.*3 values, got 2/);
        expect(() => clip.rotation("arm", [0], [0, 0, 0, Number.NaN])).toThrow(/arm.*finite/);
        expect(() => clip.translation("arm", [], [])).toThrow(/no keys/);
        expect(() => clip.addEvent(-1, "x")).toThrow(RangeError);
    });

    it("keeps events sorted by time", () => {
        const clip = new BrioAnimationClip("a").addEvent(0.7, "right").addEvent(0.2, "left");
        expect(clip.events.map((event) => event.name)).toEqual(["left", "right"]);
    });
});
