import { BrioMaterial } from "../../assets/BrioMaterial";
import { BrioMesh } from "../../assets/BrioMesh";
import type { Mat4 } from "../../math/mat4";

/**
 * Floats per instance in `SubmittedInstances.data`: the world matrix (16, column-major), then the normal matrix (9,
 * the inverse-transpose of its upper 3x3, column-major).
 */
export const INSTANCE_FLOATS = 25;

/**
 * The instances of one draw (a `BrioInstancedMesh`, package R-08): one world-space transform per instance, computed
 * once on the CPU when the instances or the object move, so every backend reads the same data. Instances whose
 * transform mirrors (negative determinant, so their faces wind clockwise) come last, from `mirroredStart`.
 *
 * A producer keeps one object per set of instances for its whole life and rewrites it in place (bumping `version`):
 * backends key their GPU copy by its identity, freed by `RenderBackend.release()` or when the object is collected.
 */
export interface SubmittedInstances {
    /** `INSTANCE_FLOATS` floats per instance (world matrix, then normal matrix), in world space; read `count`. */
    readonly data: Float32Array;
    /** Number of instances. */
    readonly count: number;
    /** Index of the first mirrored instance (`count` when none mirrors). */
    readonly mirroredStart: number;
    /**
     * Linear RGB tint per instance (3 floats, in the order of `data`), multiplied with the material color;
     * `undefined` when no instance has a color.
     */
    readonly colors: Float32Array | undefined;
    /**
     * Whether `data` holds particles: images that face the camera, described in the 16 floats of the world matrix. Position
     * and width; turn in radians, height for a width of one, opacity, unused; region of the image (left, top, right,
     * bottom, from 0 to 1); linear color, and `1` for additive blending. The mesh is a quad one unit wide around the
     * origin, and the material is unlit with a texture.
     */
    readonly particles?: boolean;
    /** Changes whenever `data`, `count` or `colors` change: a backend that keeps a GPU copy uploads it again. */
    readonly version: number;
}

/** Floats per joint in `SubmittedSkin.matrices`: the three rows of an affine matrix. */
export const SKIN_FLOATS = 12;

/**
 * Joint matrices bending the vertices of one draw (a `BrioSkinnedMesh`): a vertex moves by the average of the
 * matrices of its joints (`BrioMesh.joints`), weighted by `BrioMesh.weights`, before the world matrix of the draw.
 * The producer keeps one object per pose and skin and rewrites it in place, bumping `version`; meshes sharing both
 * submit the same object.
 */
export interface SubmittedSkin {
    /** `SKIN_FLOATS` floats per joint: the affine matrix as three rows of `(x, y, z, translation)`. */
    readonly matrices: Float32Array;
    /** Number of joints. */
    readonly count: number;
    /** Changes whenever `matrices` do. */
    readonly version: number;
    /** Identifies the object without keeping it alive. */
    readonly id: number;
}

/**
 * One draw handed to `RenderBackend.submit()`: what to draw and where, without any backend state. The backend derives
 * its program, sort key and depth from these fields.
 */
export interface SubmittedDraw {
    /** Geometry of the draw. */
    mesh: BrioMesh;
    /** Surface of the draw. */
    material: BrioMaterial;
    /**
     * Local-to-world matrix. Held by reference: it must not change until the pass ends (the compositor passes each
     * object's frame matrix, which only changes between frames).
     */
    world: Mat4;
    /** Object opacity (`transform.opacity` down the hierarchy), multiplied with `material.opacity`. */
    opacity: number;
    /** `SHADOW_CAST | SHADOW_RECEIVE` bits of the object. */
    shadowFlags: number;
    /**
     * Whether the draw only casts into the shadow map: frustum culling dropped the object, but its shadow can fall
     * into the view. Backends without shadows skip it.
     */
    shadowOnly: boolean;
    /**
     * Bounding sphere in the world (center, radius), so that shadow maps leave out casters that do not reach them; a
     * negative radius when unknown. Written by `RenderSubmission.bound()`.
     */
    readonly sphere: Float64Array;
    /**
     * Instances of the draw (`BrioInstancedMesh`): the mesh is drawn once per instance, at `world` of each instance
     * (`world` above then only places the draw for sorting). `undefined` for a single draw.
     */
    instances?: SubmittedInstances;
    /** Joint matrices of a skinned draw (`BrioSkinnedMesh`); `undefined` for a rigid one. */
    skin?: SubmittedSkin;
    /**
     * Point and spot lights of the draw, packed in two integers with 7 bits per light: its index in the
     * `LightingEnvironment` plus one, `0` after the last one. `-1` in the first one, or neither, stands for the first
     * lights of the pass.
     */
    lightsLow?: number;
    /** Lights five to eight of the draw (see `lightsLow`). */
    lightsHigh?: number;
}

/** Placeholder written into pooled draws until a pass fills them. */
const EMPTY_WORLD: Mat4 = new Float32Array(16);
let emptyMesh: BrioMesh | undefined;
let emptyMaterial: BrioMaterial | undefined;

/**
 * The draws of one 3D pass in submission order, built by the compositor and read by `RenderBackend.submit()` (render
 * contract v2, package R-01). Draws come from a pool that only grows when a pass submits more than any earlier one, so
 * a steady scene allocates nothing per frame. It makes no graphics API call, so every backend reads the same
 * submission.
 *
 * @example
 * ```ts
 * const submission = new RenderSubmission();
 * submission.reset();
 * submission.add(mesh, material, object.transform.frameWorldMatrix, 1, SHADOW_CAST | SHADOW_RECEIVE, false);
 * backend.beginPass(pass);
 * backend.submit(submission);
 * backend.endPass();
 * backend.present();
 * ```
 */
export class RenderSubmission {
    readonly #draws: SubmittedDraw[] = [];
    #count: number = 0;
    /** Pooled draws written since the last `releaseReferences()`. */
    #used: number = 0;

    /**
     * Pooled draws; read the first `count`. Entries past `count` may hold values (and references) of an earlier pass
     * until `releaseReferences()`.
     */
    public get draws(): readonly SubmittedDraw[] {
        return this.#draws;
    }

    /** Number of draws submitted in this pass. */
    public get count(): number {
        return this.#count;
    }

    /** Empties the submission for a new pass (pooled draws are kept for reuse). */
    public reset(): void {
        this.#count = 0;
    }

    /**
     * Empties the submission and replaces the mesh, material and matrix references of the pooled draws with
     * placeholders, so objects removed from the scene are not kept alive by the pool. The compositor calls it after
     * the last pass of each source; it touches only the draws written since the previous call.
     */
    public releaseReferences(): void {
        const mesh = (emptyMesh ??= new BrioMesh(
            "mesh_brio_submission_empty",
            new Float32Array(0),
            new Float32Array(0),
            new Float32Array(0),
            new Uint16Array(0),
        ));
        const material = (emptyMaterial ??= new BrioMaterial("mat_brio_submission_empty"));
        const draws = this.#draws;
        for (let i = 0; i < this.#used; i++) {
            const draw = draws[i];
            draw.mesh = mesh;
            draw.material = material;
            draw.world = EMPTY_WORLD;
            draw.instances = undefined;
            draw.skin = undefined;
        }
        this.#used = 0;
        this.#count = 0;
    }

    /**
     * Appends a draw.
     *
     * @param mesh Geometry
     * @param material Surface
     * @param world Local-to-world matrix, held by reference until the pass ends
     * @param opacity Object opacity, multiplied with `material.opacity`
     * @param shadowFlags `SHADOW_CAST | SHADOW_RECEIVE` bits
     * @param shadowOnly Whether the draw only casts into the shadow map
     * @param instances Instances of the draw (`BrioInstancedMesh`), held by reference until the pass ends
     * @param skin Joint matrices of a skinned draw (`BrioSkinnedMesh`), held by reference until the pass ends
     * @param lightsLow Point and spot lights of the draw (`SubmittedDraw.lightsLow`)
     * @param lightsHigh Lights five to eight of the draw
     */
    public add(
        mesh: BrioMesh,
        material: BrioMaterial,
        world: Mat4,
        opacity: number,
        shadowFlags: number,
        shadowOnly: boolean,
        instances?: SubmittedInstances,
        skin?: SubmittedSkin,
        lightsLow: number = -1,
        lightsHigh: number = 0,
    ): void {
        let draw = this.#draws[this.#count];
        if (draw === undefined) {
            draw = {
                mesh,
                material,
                world: EMPTY_WORLD,
                opacity: 1,
                shadowFlags: 0,
                shadowOnly: false,
                instances: undefined,
                skin: undefined,
                lightsLow: -1,
                lightsHigh: 0,
                sphere: new Float64Array(4),
            };
            this.#draws.push(draw);
        }
        draw.mesh = mesh;
        draw.material = material;
        draw.world = world;
        draw.opacity = opacity;
        draw.shadowFlags = shadowFlags;
        draw.shadowOnly = shadowOnly;
        draw.instances = instances;
        draw.skin = skin;
        draw.lightsLow = lightsLow;
        draw.lightsHigh = lightsHigh;
        draw.sphere[3] = -1;
        this.#count++;
        if (this.#count > this.#used) this.#used = this.#count;
    }

    /**
     * Gives the last draw its bounding sphere. It travels in an array, because fractional numbers passed to a call are
     * boxed, one allocation each per draw and frame.
     *
     * @param sphere Center and radius in the world, copied
     */
    public bound(sphere: Float64Array): void {
        if (this.#count > 0) this.#draws[this.#count - 1].sphere.set(sphere);
    }
}
