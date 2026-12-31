import { describe, expect, it } from "vitest";
import { BrioPose, BrioSkeleton } from "../../src/animation/BrioSkeleton";
import { BrioSkinBinder } from "../../src/animation/BrioSkinBinder";
import { bendVertices } from "../../src/animation/skinning";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { must } from "../helpers/fake";

const CHAIN = BrioSkeleton.create("chain", [
    { name: "a" },
    { name: "b", parent: "a", position: [0, 1, 0] },
    { name: "c", parent: "b", position: [0, 1, 0] },
]);

/** A tube around +Y from 0 to 3, with a ring of vertices every 0.125. */
function tube(radius = 0.25): BrioMesh {
    const positions: number[] = [];
    const indices: number[] = [];
    for (let r = 0; r < 25; r++) {
        for (let s = 0; s < 12; s++) {
            const angle = (s / 12) * Math.PI * 2;
            positions.push(Math.cos(angle) * radius, r / 8, Math.sin(angle) * radius);
            if (r === 24) continue;
            const [a, b] = [r * 12 + s, r * 12 + ((s + 1) % 12)];
            indices.push(a, a + 12, b, b, a + 12, b + 12);
        }
    }
    return new BrioMesh(
        "tube",
        new Float32Array(positions),
        new Float32Array(positions.length),
        new Float32Array((positions.length / 3) * 2),
        new Uint16Array(indices),
    );
}

function weightOf(mesh: BrioMesh, vertex: number, joint: number): number {
    const joints = must(mesh.joints, "joints");
    const weights = must(mesh.weights, "weights");
    let sum = 0;
    for (let k = vertex * 4; k < vertex * 4 + 4; k++) if (joints[k] === joint) sum += weights[k];
    return sum;
}

function expectUnitSums(mesh: BrioMesh): void {
    const weights = must(mesh.weights, "weights");
    for (let i = 0; i < weights.length; i += 4) {
        expect(weights[i] + weights[i + 1] + weights[i + 2] + weights[i + 3]).toBeCloseTo(1, 6);
    }
}

describe("BrioSkinBinder", () => {
    it("bends a tube without collapsing it, with weights that add up to 1", () => {
        const source = tube();
        const { mesh, skin, milliseconds } = BrioSkinBinder.bind(source, CHAIN);
        expect(milliseconds).toBeGreaterThanOrEqual(0);
        expect([mesh.name, mesh.positions, skin.jointCount]).toEqual([
            "tube_skinned",
            source.positions,
            3,
        ]);
        expectUnitSums(mesh);
        const pose = new BrioPose(CHAIN);
        const bent = new Float32Array(mesh.positions.length);
        // In the rest pose nothing moves
        bendVertices(mesh, pose.skinMatrices(skin), bent);
        bent.forEach((v, i) => expect(v).toBeCloseTo(mesh.positions[i], 5));
        for (const bone of [1, 2]) pose.setRotation(bone, 0, 0, Math.sin(0.5), Math.cos(0.5));
        bendVertices(mesh, pose.skinMatrices(skin), bent);
        for (let ring = 0; ring < 25; ring++) {
            const center = [0, 1, 2].map((c) => {
                let sum = 0;
                for (let s = 0; s < 12; s++) sum += bent[(ring * 12 + s) * 3 + c];
                return sum / 12;
            });
            // Across the bend and along it: z never changes, the other side gets thinner at the joints
            for (const s of [0, 3, 6, 9]) {
                const o = (ring * 12 + s) * 3;
                const radius = Math.hypot(...center.map((v, c) => bent[o + c] - v));
                expect(radius, `ring ${ring}`).toBeGreaterThan(0.25 * 0.75);
                expect(radius, `ring ${ring}`).toBeLessThan(0.25 * 1.3);
            }
        }
        // The far end follows the last bone, which has no child to say where it ends
        expect(weightOf(mesh, 24 * 12, 2)).toBeGreaterThan(0.95);
        expect(weightOf(mesh, 0, 0)).toBeGreaterThan(0.95);
        expect(weightOf(mesh, 8 * 12, 0)).toBeCloseTo(weightOf(mesh, 8 * 12, 1));
    });

    it("gives each vertex to one bone in rigid mode, and limits bones and influences", () => {
        const { mesh } = BrioSkinBinder.bind(tube(), CHAIN, { mode: "rigid", name: "stiff" });
        expect(mesh.name).toBe("stiff");
        for (let v = 0; v < mesh.vertexCount; v++) {
            expect(must(mesh.weights).slice(v * 4, v * 4 + 4)).toEqual(
                new Float32Array([1, 0, 0, 0]),
            );
        }
        expect(weightOf(mesh, 4 * 12, 0)).toBe(1);
        expect(weightOf(mesh, 12 * 12, 1)).toBe(1);
        expect(weightOf(mesh, 20 * 12, 2)).toBe(1);
        const two = BrioSkinBinder.bind(tube(), CHAIN, { maxInfluences: 2, falloff: 1 }).mesh;
        expectUnitSums(two);
        expect(must(two.weights).every((w, i) => i % 4 < 2 || w === 0)).toBe(true);
        const some = BrioSkinBinder.bind(tube(), CHAIN, { bones: ["a", "c"] }).mesh;
        expect(must(some.joints)).not.toContain(1);
    });

    it("refuses options that make no sense", () => {
        expect(() => BrioSkinBinder.bind(tube(), CHAIN, { maxInfluences: 5 })).toThrow(RangeError);
        expect(() => BrioSkinBinder.bind(tube(), CHAIN, { falloff: 0 })).toThrow(/falloff/);
        expect(() => BrioSkinBinder.bind(tube(), CHAIN, { bones: ["d"] })).toThrow(/no bone 'd'/);
        expect(() => BrioSkinBinder.bind(tube(), CHAIN, { bones: [] })).toThrow(/no bones/);
        expect(() => BrioSkinBinder.normalize(tube())).toThrow(/'tube' has no joints and weights/);
    });

    it("binds a vertex on a bone and a bone without length", () => {
        const single = BrioSkeleton.create("one", [{ name: "only" }]);
        const { mesh } = BrioSkinBinder.bind(tube(0), CHAIN);
        expectUnitSums(mesh);
        expectUnitSums(BrioSkinBinder.bind(tube(), single).mesh);
    });

    it("normalizes edited weights in a copy", () => {
        const { mesh } = BrioSkinBinder.bind(tube(), CHAIN);
        const weights = must(mesh.weights);
        weights[0] = 3;
        weights[1] = 1;
        const fixed = BrioSkinBinder.normalize(mesh);
        expectUnitSums(fixed);
        expect(must(fixed.weights)[0]).toBeGreaterThan(0.7);
        expect(weights[0]).toBe(3);
    });

    it("mirrors weights to the other side, with the bones of that side", () => {
        const body = BrioSkeleton.create("body", [
            { name: "spine" },
            { name: "Arm.L", parent: "spine", position: [1, 0, 0] },
            { name: "Arm.R", parent: "spine", position: [-1, 0, 0] },
            { name: "LeftEar", parent: "spine", position: [0.5, 2, 0] },
            { name: "RightEar", parent: "spine", position: [-0.5, 2, 0] },
        ]);
        const { mesh } = BrioSkinBinder.bind(BrioMesh.createBox("box", 2, 4, 1), body);
        const weights = must(mesh.weights);
        const joints = must(mesh.joints);
        for (let v = 0; v < mesh.vertexCount; v++) {
            // The right side forgets its weights
            if (mesh.positions[v * 3] < 0) {
                joints.fill(0, v * 4, v * 4 + 4);
                weights.set([1, 0, 0, 0], v * 4);
            }
        }
        const both = BrioSkinBinder.mirror(mesh, body);
        for (let v = 0; v < mesh.vertexCount; v++) {
            const side = mesh.positions[v * 3] < 0;
            const [x, y] = [mesh.positions[v * 3], mesh.positions[v * 3 + 1]];
            for (const [left, right] of [
                [1, 2],
                [3, 4],
            ]) {
                let twin = -1;
                for (let u = 0; u < mesh.vertexCount; u++) {
                    if (mesh.positions[u * 3] === -x && mesh.positions[u * 3 + 1] === y) twin = u;
                }
                expect(weightOf(both, v, side ? right : left)).toBeCloseTo(
                    weightOf(both, twin, side ? left : right),
                );
            }
        }
        expect(must(both.joints)).toContain(2);
        // The other way around, the empty side wins
        const empty = BrioSkinBinder.mirror(mesh, body, "x", -1);
        expect(must(empty.joints).every((joint) => joint === 0)).toBe(true);
    });

    it("shows the weights of a joint as texture coordinates", () => {
        const { mesh } = BrioSkinBinder.bind(tube(), CHAIN);
        const shown = BrioSkinBinder.weightMesh(mesh, 1);
        expect([shown.name, shown.joints]).toEqual(["tube_skinned_weights", undefined]);
        for (let v = 0; v < mesh.vertexCount; v++) {
            expect(shown.uvs[v * 2]).toBeCloseTo(weightOf(mesh, v, 1));
        }
    });
});
