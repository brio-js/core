import type { BrioPose, BrioSkin } from "../animation/BrioSkeleton";
import type { BrioMesh } from "../assets/BrioMesh";
import { SKIN_FLOATS, type SubmittedSkin } from "../rendering/gpu/RenderSubmission";
import { BrioObject3D } from "./BrioObject3D";

/** Joint-space sphere (center, radius) around the vertices each joint moves, per mesh and skin. */
const jointSpheres = new WeakMap<
    BrioMesh,
    { version: number; bySkin: WeakMap<BrioSkin, Float32Array> }
>();

/**
 * Bounds of a mesh relative to its object: a sphere (center and radius; `radius < 0` when it has no vertices, so it
 * is never culled) and a box.
 */
export interface MeshBounds {
    x: number;
    y: number;
    z: number;
    radius: number;
    minX: number;
    minY: number;
    minZ: number;
    maxX: number;
    maxY: number;
    maxZ: number;
}

/**
 * A mesh bent by a skeleton. Its vertices follow the bones of a `BrioPose` instead of the object alone, so one mesh
 * walks, breathes or waves. `BrioModel.instantiate()` creates these parts for the skinned meshes of a glTF model and
 * poses them with `object.animator`; build one by hand for a mesh generated in code.
 *
 * WebGL2 bends the vertices on the GPU (up to four joints each) and draws identical characters in one instanced
 * call; Canvas2D bends them on the CPU. The bounds used for culling follow the pose, so a character that leans far
 * out of its rest pose is never cut. A copy made by `BrioObject3D.clone()` shares the pose, unless it is part of a
 * character with an `animator`, which gives each copy its own.
 *
 * @example
 * ```ts
 * const pose = new BrioPose(skeleton);
 * const tail = new BrioSkinnedMesh("tail", "mesh_tail", "mat_fur", pose, skin);
 * pose.setRotation(1, 0, 0, Math.sin(0.2), Math.cos(0.2));
 * ```
 */
export class BrioSkinnedMesh extends BrioObject3D {
    #pose: BrioPose;
    readonly #skin: BrioSkin;
    readonly #bounds: MeshBounds = {
        x: 0.5,
        y: 0.5,
        z: 0.5,
        radius: -0.5,
        minX: 0.5,
        minY: 0.5,
        minZ: 0.5,
        maxX: 0.5,
        maxY: 0.5,
        maxZ: 0.5,
    };
    readonly #vertexScale = new Float64Array(1);
    #boundsVersion: number = -1;
    #boundsMesh: BrioMesh | undefined;
    #boundsMeshVersion: number = -1;

    /**
     * Creates a skinned mesh.
     *
     * @param name Unique identifier of the object
     * @param mesh Identifier of a `BrioMesh` with `joints` and `weights`
     * @param material Identifier of the `BrioMaterial`
     * @param pose Pose the vertices follow
     * @param skin Binding between the joints of the mesh and the bones of the pose
     * @param depth Non-negative drawing order (`transform.depth`, defaults to `1`)
     */
    constructor(
        name: string,
        mesh: string,
        material: string,
        pose: BrioPose,
        skin: BrioSkin,
        depth: number = 1,
    ) {
        super(name, mesh, material, depth);
        this.#pose = pose;
        this.#skin = skin;
    }

    /** Pose the vertices follow. */
    public get pose(): BrioPose {
        return this.#pose;
    }

    /** Binding between the joints of the mesh and the bones of the pose. */
    public get skin(): BrioSkin {
        return this.#skin;
    }

    /** @internal */
    public override rebindPose(from: BrioPose, to: BrioPose): void {
        if (this.#pose !== from) return;
        this.#pose = to;
        this.#boundsVersion = -1;
    }

    protected override createCopy(name: string): BrioObject3D {
        return new BrioSkinnedMesh(
            name,
            this.mesh,
            this.material,
            this.#pose,
            this.#skin,
            this.transform.depth,
        );
    }

    /**
     * Joint matrices of the current pose for the backends.
     *
     * @internal
     */
    public submittedSkin(): SubmittedSkin {
        this.#pose.markSeen();
        return this.#pose.skinMatrices(this.#skin);
    }

    /**
     * How much the joints enlarge the vertices, by the joint that does it most: files that model in centimeters bind with a
     * scale, and clips can scale bones. In an array, because a number would be boxed in every frame.
     *
     * @internal
     */
    public get vertexScale(): Float64Array {
        const m = this.#pose.skinMatrices(this.#skin).matrices;
        let most = 0;
        for (let o = 0; o < m.length; o += SKIN_FLOATS) {
            for (let c = o; c < o + 3; c++) {
                const squared = m[c] * m[c] + m[c + 4] * m[c + 4] + m[c + 8] * m[c + 8];
                if (squared > most) most = squared;
            }
        }
        this.#vertexScale[0] = Math.sqrt(most);
        return this.#vertexScale;
    }

    /**
     * Bounds of `mesh` in the current pose, relative to this object. Every vertex is a weighted average of
     * points inside the spheres of its joints, so the box around those spheres contains the whole mesh.
     *
     * @param mesh Mesh resolved from the object's mesh name
     * @internal
     */
    public posedBounds(mesh: BrioMesh): MeshBounds {
        const pose = this.#pose;
        const out = this.#bounds;
        if (
            this.#boundsVersion === pose.version &&
            this.#boundsMesh === mesh &&
            this.#boundsMeshVersion === mesh.version
        ) {
            return out;
        }
        pose.updateWorld();
        this.#boundsVersion = pose.version;
        this.#boundsMesh = mesh;
        this.#boundsMeshVersion = mesh.version;
        const spheres = jointSpheresOf(mesh, this.#skin);
        const joints = this.#skin.joints;
        const w = pose.world;
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let j = 0; j < joints.length; j++) {
            const s = j * 4;
            const radius = spheres[s + 3];
            if (radius < 0) continue;
            const p = joints[j] * 16;
            const cx = spheres[s];
            const cy = spheres[s + 1];
            const cz = spheres[s + 2];
            const x = w[p] * cx + w[p + 4] * cy + w[p + 8] * cz + w[p + 12];
            const y = w[p + 1] * cx + w[p + 5] * cy + w[p + 9] * cz + w[p + 13];
            const z = w[p + 2] * cx + w[p + 6] * cy + w[p + 10] * cz + w[p + 14];
            // Reach of the sphere along each axis: the length of the matrix row, exact for an ellipsoid
            const rx = radius * Math.sqrt(w[p] ** 2 + w[p + 4] ** 2 + w[p + 8] ** 2);
            const ry = radius * Math.sqrt(w[p + 1] ** 2 + w[p + 5] ** 2 + w[p + 9] ** 2);
            const rz = radius * Math.sqrt(w[p + 2] ** 2 + w[p + 6] ** 2 + w[p + 10] ** 2);
            if (x - rx < minX) minX = x - rx;
            if (y - ry < minY) minY = y - ry;
            if (z - rz < minZ) minZ = z - rz;
            if (x + rx > maxX) maxX = x + rx;
            if (y + ry > maxY) maxY = y + ry;
            if (z + rz > maxZ) maxZ = z + rz;
        }
        if (minX > maxX) {
            out.radius = -1;
            return out;
        }
        out.minX = minX;
        out.minY = minY;
        out.minZ = minZ;
        out.maxX = maxX;
        out.maxY = maxY;
        out.maxZ = maxZ;
        out.x = (minX + maxX) / 2;
        out.y = (minY + maxY) / 2;
        out.z = (minZ + maxZ) / 2;
        out.radius = Math.sqrt((maxX - minX) ** 2 + (maxY - minY) ** 2 + (maxZ - minZ) ** 2) / 2;
        return out;
    }
}

/** Spheres of a mesh and skin, measured again when the mesh changed: the box center of the vertices of each joint, in joint space. */
function jointSpheresOf(mesh: BrioMesh, skin: BrioSkin): Float32Array {
    let measured = jointSpheres.get(mesh);
    if (measured?.version !== mesh.version) {
        measured = { version: mesh.version, bySkin: new WeakMap() };
        jointSpheres.set(mesh, measured);
    }
    const { bySkin } = measured;
    let spheres = bySkin.get(skin);
    if (spheres) return spheres;
    const count = skin.jointCount;
    spheres = new Float32Array(count * 4);
    bySkin.set(skin, spheres);
    const boxes = new Float32Array(count * 6);
    for (let j = 0; j < count; j++) {
        boxes.fill(Infinity, j * 6, j * 6 + 3);
        boxes.fill(-Infinity, j * 6 + 3, j * 6 + 6);
        spheres[j * 4 + 3] = -1;
    }
    const { positions, joints, weights } = mesh;
    if (!joints || !weights) return spheres;
    const b = skin.inverseBind;
    const local = (v: number, j: number, axis: number): number => {
        const o = j * 16 + axis;
        return (
            b[o] * positions[v * 3] +
            b[o + 4] * positions[v * 3 + 1] +
            b[o + 8] * positions[v * 3 + 2] +
            b[o + 12]
        );
    };
    for (let i = 0; i < joints.length; i++) {
        const j = joints[i];
        if (weights[i] <= 0 || j >= count) continue;
        for (let axis = 0; axis < 3; axis++) {
            const at = local(i >> 2, j, axis);
            if (at < boxes[j * 6 + axis]) boxes[j * 6 + axis] = at;
            if (at > boxes[j * 6 + 3 + axis]) boxes[j * 6 + 3 + axis] = at;
        }
    }
    for (let i = 0; i < joints.length; i++) {
        const j = joints[i];
        if (weights[i] <= 0 || j >= count) continue;
        let squared = 0;
        for (let axis = 0; axis < 3; axis++) {
            const center = (boxes[j * 6 + axis] + boxes[j * 6 + 3 + axis]) / 2;
            spheres[j * 4 + axis] = center;
            squared += (local(i >> 2, j, axis) - center) ** 2;
        }
        const radius = Math.sqrt(squared);
        if (radius > spheres[j * 4 + 3]) spheres[j * 4 + 3] = radius;
    }
    return spheres;
}
