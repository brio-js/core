import { describe, expect, it } from "vitest";
import { BrioPose, BrioSkeleton, BrioSkin } from "../../src/animation/BrioSkeleton";
import { bendVertices } from "../../src/animation/skinning";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { BrioSkinnedMesh } from "../../src/objects/BrioSkinnedMesh";

const h = Math.SQRT1_2;

function arm(): BrioSkeleton {
    return BrioSkeleton.create("skl_arm", [
        { name: "root" },
        { name: "upper", parent: "root", position: [0, 1, 0] },
        { name: "lower", parent: "upper", position: [0, 1, 0] },
    ]);
}

describe("BrioSkeleton", () => {
    it("finds bones by name and rejects a parent that comes later", () => {
        expect(arm().boneIndex("lower")).toBe(2);
        expect(arm().boneIndex("nope")).toBe(-1);
        expect(() => BrioSkeleton.create("s", [{ name: "a", parent: "b" }, { name: "b" }])).toThrow(
            /'b', which is not defined before it/,
        );
        expect(() => BrioSkeleton.create("s", [{ name: "a" }, { name: "a" }])).toThrow(/twice/);
        expect(
            () => new BrioSkeleton("s", ["a", "b"], Int32Array.of(1, -1), new Float32Array(20)),
        ).toThrow(RangeError);
    });

    it("composes the world matrices down the chain", () => {
        const pose = new BrioPose(arm());
        pose.setRotation(1, 0, 0, h, h);
        pose.updateWorld();
        // The lower bone is one unit along the turned upper bone: from (0, 1) toward -x
        expect(pose.world[2 * 16 + 12]).toBeCloseTo(-1);
        expect(pose.world[2 * 16 + 13]).toBeCloseTo(1);
    });

    it("leaves the vertices in place in the rest pose, and bends them in another", () => {
        const skeleton = arm();
        const skin = BrioSkin.fromRestPose("skin", skeleton);
        const pose = new BrioPose(skeleton);
        const mesh = new BrioMesh(
            "m",
            new Float32Array([0, 3, 0, 0, 0.5, 0, 0, 2, 0]),
            new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0]),
            new Float32Array(6),
            new Uint16Array([0, 1, 2]),
            new Uint16Array([2, 0, 0, 0, 0, 0, 0, 0, 1, 2, 0, 0]),
            new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 0.5, 0.5, 0, 0]),
        );
        const out = new Float32Array(9);
        const normals = new Float32Array(9);
        bendVertices(mesh, pose.skinMatrices(skin), out);
        expect(Array.from(out)).toEqual([0, 3, 0, 0, 0.5, 0, 0, 2, 0]);
        pose.setRotation(2, 0, 0, h, h);
        bendVertices(mesh, pose.skinMatrices(skin), out, normals);
        expect(out[0]).toBeCloseTo(-1);
        expect(out[1]).toBeCloseTo(2);
        expect(out[4]).toBeCloseTo(0.5);
        expect(normals[0]).toBeCloseTo(-1);
        expect(normals[4]).toBeCloseTo(1);
    });

    it("rejects influences that do not cover every vertex", () => {
        expect(
            () =>
                new BrioMesh(
                    "m",
                    new Float32Array(9),
                    new Float32Array(9),
                    new Float32Array(6),
                    new Uint16Array(3),
                    new Uint16Array(4),
                ),
        ).toThrow(/12 joints and weights, got 4 and 0/);
    });

    it("bounds every bent vertex, whatever the pose", () => {
        const skeleton = arm();
        const skin = BrioSkin.fromRestPose("skin", skeleton);
        const pose = new BrioPose(skeleton);
        const count = 200;
        const positions = new Float32Array(count * 3);
        const joints = new Uint16Array(count * 4);
        const weights = new Float32Array(count * 4);
        for (let v = 0; v < count; v++) {
            const y = (v / count) * 3;
            positions.set([Math.sin(v) * 0.3, y, Math.cos(v) * 0.3], v * 3);
            const bone = Math.min(2, Math.floor(y));
            const next = Math.min(2, bone + 1);
            joints.set([bone, next, 0, 0], v * 4);
            weights.set([1 - (y - bone), y - bone, 0, 0], v * 4);
        }
        const mesh = new BrioMesh(
            "m",
            positions,
            new Float32Array(count * 3),
            new Float32Array(count * 2),
            new Uint16Array(3),
            joints,
            weights,
        );
        const object = new BrioSkinnedMesh("o", "m", "", pose, skin);
        const out = new Float32Array(count * 3);
        for (let k = 0; k < 12; k++) {
            pose.setRotation(1, 0, 0, Math.sin(k), Math.cos(k));
            pose.setRotation(2, Math.sin(k * 2), 0, 0, Math.cos(k * 2));
            bendVertices(mesh, pose.skinMatrices(skin), out);
            const b = object.posedBounds(mesh);
            for (let v = 0; v < count * 3; v += 3) {
                const d = Math.hypot(out[v] - b.x, out[v + 1] - b.y, out[v + 2] - b.z);
                expect(d).toBeLessThanOrEqual(b.radius + 1e-4);
                expect(out[v]).toBeGreaterThanOrEqual(b.minX - 1e-4);
                expect(out[v + 1]).toBeLessThanOrEqual(b.maxY + 1e-4);
            }
            expect(b.radius).toBeLessThan(5);
        }
        // The same pose, with vertices that moved
        const { radius } = object.posedBounds(mesh);
        for (let i = 0; i < positions.length; i++) positions[i] *= 3;
        mesh.markAttributeDirty("positions");
        expect(object.posedBounds(mesh).radius).toBeGreaterThan(radius * 2);
    });
});
