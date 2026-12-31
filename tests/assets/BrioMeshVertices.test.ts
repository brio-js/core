import { describe, expect, it } from "vitest";
import { BrioMesh } from "../../src/assets/BrioMesh";
import { srgbToLinear } from "../../src/rendering/color";
import { invalid, must } from "../helpers/fake";

/** Whether every triangle faces the side its normals point to, and no triangle has the wrong vertices. */
function facesOutward(mesh: BrioMesh): boolean {
    const { positions: p, normals: n, indices } = mesh;
    for (let i = 0; i < indices.length; i += 3) {
        const [a, b, c] = [indices[i] * 3, indices[i + 1] * 3, indices[i + 2] * 3];
        const u = [0, 1, 2].map((k) => p[b + k] - p[a + k]);
        const v = [0, 1, 2].map((k) => p[c + k] - p[a + k]);
        const face = [
            u[1] * v[2] - u[2] * v[1],
            u[2] * v[0] - u[0] * v[2],
            u[0] * v[1] - u[1] * v[0],
        ];
        // The triangles at a pole have no area
        if (Math.hypot(...face) < 1e-7) continue;
        const side = [0, 1, 2].map((k) => n[a + k] + n[b + k] + n[c + k]);
        if (face[0] * side[0] + face[1] * side[1] + face[2] * side[2] <= 0) return false;
    }
    return true;
}

function unitNormals(mesh: BrioMesh): boolean {
    for (let i = 0; i < mesh.normals.length; i += 3) {
        const [x, y, z] = mesh.normals.subarray(i, i + 3);
        if (Math.abs(Math.hypot(x, y, z) - 1) > 1e-5) return false;
    }
    return true;
}

describe("BrioMesh.createCapsule()", () => {
    it("measures its height from end to end, like the capsule collider", () => {
        const mesh = BrioMesh.createCapsule("capsule", 0.4, 1.8);
        const { size, center } = mesh.computeBoundingBox();
        expect(size.y).toBeCloseTo(1.8);
        expect(size.x).toBeCloseTo(0.8);
        expect(size.z).toBeCloseTo(0.8);
        expect([center.x, center.y, center.z].every((v) => Math.abs(v) < 1e-6)).toBe(true);
        expect(facesOutward(mesh)).toBe(true);
        expect(unitNormals(mesh)).toBe(true);
    });

    it("becomes a sphere when the height is too short for the ends", () => {
        const { size } = BrioMesh.createCapsule("capsule", 0.5, 0.2).computeBoundingBox();
        expect(size.y).toBeCloseTo(1);
    });

    it("runs the texture from one pole to the other", () => {
        const { uvs } = BrioMesh.createCapsule("capsule", 0.5, 3, 8, 4);
        const v = Array.from({ length: uvs.length / 2 }, (_, i) => uvs[i * 2 + 1]);
        expect(v[0]).toBe(0);
        expect(must(v.at(-1))).toBeCloseTo(1);
        expect(v.every((value, i) => i === 0 || value >= v[i - 1])).toBe(true);
    });
});

describe("BrioMesh.createTorus()", () => {
    it("lies flat around the Y axis", () => {
        const mesh = BrioMesh.createTorus("ring", 2, 0.5, 32, 16);
        const { size } = mesh.computeBoundingBox();
        expect(size.x).toBeCloseTo(5);
        expect(size.z).toBeCloseTo(5);
        expect(size.y).toBeCloseTo(1);
        expect(facesOutward(mesh)).toBe(true);
        expect(unitNormals(mesh)).toBe(true);
    });

    it("uses wide indices for many vertices", () => {
        expect(BrioMesh.createTorus("ring", 1, 0.2, 300, 300).indices).toBeInstanceOf(Uint32Array);
    });
});

describe("BrioMesh.setColors()", () => {
    it("reads CSS colors as linear light", () => {
        const plane = BrioMesh.createPlane("plane", 1, 1, 1);
        plane.setColors(["#ff0000", "#fff", "rgb(128, 0, 0)", "rgba(0, 0, 255, 0.5)"]);
        const colors = must(plane.colors);
        expect([...colors.subarray(0, 8)]).toEqual([1, 0, 0, 1, 1, 1, 1, 1]);
        expect(colors[8]).toBeCloseTo(srgbToLinear(128 / 255));
        expect([...colors.subarray(12)]).toEqual([0, 0, 1, 0.5]);
    });

    it("keeps an array of linear values, and takes the colors away", () => {
        const plane = BrioMesh.createPlane("plane", 1, 1, 1);
        const values = new Float32Array(16).fill(1);
        expect(plane.setColors(values).colors).toBe(values);
        const layout = plane.layoutVersion;
        plane.setColors(new Float32Array(16));
        expect(plane.layoutVersion).toBe(layout);
        expect(plane.setColors(undefined).colors).toBeUndefined();
        expect(plane.layoutVersion).toBe(layout + 1);
    });

    it("refuses another number of colors, and what is not a color", () => {
        const plane = BrioMesh.createPlane("plane", 1, 1, 1);
        expect(() => plane.setColors(["#fff"])).toThrow(RangeError);
        expect(() => plane.setColors(new Float32Array(12))).toThrow(RangeError);
        const names = invalid<`#${string}`[]>(["red", "red", "red", "red"]);
        expect(() => plane.setColors(names)).toThrow(TypeError);
        expect(plane.colors).toBeUndefined();
    });
});

describe("BrioMesh.markAttributeDirty()", () => {
    const range = { start: 0, end: 0 };

    it("joins the ranges a copy has missed, by attribute", () => {
        const mesh = BrioMesh.createSphere("sphere", 1, 8);
        const seen = mesh.version;
        expect(mesh.changedSince("positions", seen, range)).toBe(false);
        mesh.markAttributeDirty("positions", 10, 5).markAttributeDirty("positions", 30, 2);
        expect(mesh.changedSince("positions", seen, range)).toBe(true);
        expect(range).toEqual({ start: 10, end: 32 });
        expect(mesh.changedSince("positions", seen + 1, range)).toBe(true);
        expect(range).toEqual({ start: 30, end: 32 });
        expect(mesh.changedSince("normals", seen, range)).toBe(false);
    });

    it("asks for everything from a copy that missed too many changes", () => {
        const mesh = BrioMesh.createSphere("sphere", 1, 8);
        const seen = mesh.version;
        for (let i = 0; i < 9; i++) mesh.markAttributeDirty("uvs", i, 1);
        expect(mesh.changedSince("uvs", seen, range)).toBe(true);
        expect(range).toEqual({ start: 0, end: mesh.vertexCount });
        expect(mesh.changedSince("uvs", seen + 1, range)).toBe(true);
        expect(range).toEqual({ start: 1, end: 9 });
    });

    it("stays inside the mesh, and ignores an empty range", () => {
        const mesh = BrioMesh.createPlane("plane", 1, 1, 1);
        mesh.markAttributeDirty("positions", 2, 100);
        expect(mesh.changedSince("positions", 0, range)).toBe(true);
        expect(range).toEqual({ start: 2, end: 4 });
        const { version } = mesh;
        mesh.markAttributeDirty("positions", 4).markAttributeDirty("positions", 0, 0);
        expect(mesh.version).toBe(version);
    });
});

describe("BrioMesh.computeNormals()", () => {
    it("follows the new positions", () => {
        const plane = BrioMesh.createPlane("plane", 2, 2, 1);
        // Raised at one side: 45 degrees
        for (let v = 0; v < 4; v++) plane.positions[v * 3 + 1] = plane.positions[v * 3];
        plane.computeNormals();
        for (let v = 0; v < 4; v++) {
            expect(plane.normals[v * 3]).toBeCloseTo(-Math.SQRT1_2);
            expect(plane.normals[v * 3 + 1]).toBeCloseTo(Math.SQRT1_2);
        }
    });

    it("gives back the normals of a box, whose corners are split", () => {
        const box = BrioMesh.createBox("box", 1, 2, 3);
        const before = box.normals.slice();
        box.computeNormals();
        box.normals.forEach((value, i) => expect(value).toBeCloseTo(before[i]));
    });
});
