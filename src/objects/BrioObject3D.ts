import type { BrioAnimator, BrioAnimatorState } from "../animation/BrioAnimator";
import type { BrioPose } from "../animation/BrioSkeleton";
import type { BrioLOD } from "../assets/BrioLOD";
import type { BrioMorphTarget } from "../assets/BrioMesh";
import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";
import {
    ComponentMask,
    type ComponentStorage,
    PHYSICS_COMPONENTS,
    VISUAL_ASSET_OFFSET,
    VISUAL_FLAGS_OFFSET,
    VISUAL_MATERIAL_OFFSET,
    VisualFlag,
    type VisualSlotOwner,
} from "../ecs/ComponentStorage";
import { CollisionListener, CollisionListeners } from "../physics/BrioCollisionEvents";
import { Vec3 } from "../math/vec3";
import type { BrioCollisionMesh } from "../math/BrioCollisionMesh";
import { captureBody, CollisionColliderType } from "./BrioObject2D";
import { BrioRigidBody, type BrioRigidBodyState } from "../physics/BrioRigidBody";
import type { BrioLight } from "./BrioLight";
import { MorphState } from "./MorphState";
import type { SelfDrawn3D } from "./SelfDrawn3D";
import { BrioTransform3D } from "./BrioTransform3D";

/**
 * Shapes supported by 3D collision detection: three simple volumes, and the triangles of a `BrioCollisionMesh`.
 */
export type CollisionShape3DType = "box" | "sphere" | "capsule" | "mesh";

/**
 * Represents a 3D collision shape attached to a `BrioObject3D`.
 */
export interface Collision3DType {
    /** Controls whether 3D collision detection is active for this collider. */
    enabled: boolean;
    /** Physical interaction behavior (`"solid"` blocks movement, `"trigger"` detects overlap without physical blocking). */
    colliderType: CollisionColliderType;
    /** Shape of the collider. */
    shape: CollisionShape3DType;
    /**
     * Smallest corner of the shape's box, `{ x, y, z }`, relative to `transform.position` (not used by `"mesh"`).
     */
    pos: Vec3;
    /**
     * Dimensions `{ x, y, z }` of the collider, not used by `"mesh"`. For `"sphere"`, `x` is the diameter; for `"capsule"`,
     * `x` is the diameter and `y` the whole height, round ends included.
     */
    size: Vec3;
    /**
     * Whether a box, sphere or capsule turns with the object, around `transform.position` (defaults to `false`: it stays
     * upright). Neither takes the object's scale. A `"mesh"` always follows rotation and scale.
     */
    oriented?: boolean;
    /** Triangles of a `"mesh"` collider, shared and not copied. */
    mesh?: BrioCollisionMesh;
    /**
     * Collision groups this collider belongs to, as bit flags (defaults to `1` when omitted). Queries such as
     * `game.physics.raycast3D` only report colliders that share a bit with their `groups` option.
     */
    groups?: number;
}

/**
 * Properties of a `BrioObject3D` that live outside the ECS buffers (mesh, material, tag, collider and the list of
 * child parts). Captured by checkpoints next to the ECS bytes.
 */
export interface BrioObject3DState {
    /** Mesh name. */
    readonly mesh: string;
    /** Material name. */
    readonly material: string;
    /** Free-form `tag`. */
    readonly tag: string;
    /** A copy of the collider, or `undefined` without one. */
    readonly collision: Collision3DType | undefined;
    /** The rigid body and its gravity, or `undefined` without one (its other values live in the ECS slot). */
    readonly body?: BrioRigidBodyState;
    /** What the animator plays, or `undefined` without one. */
    readonly animator?: BrioAnimatorState;
    /** Weights of the morph targets by name, when some were set. */
    readonly morphs?: Readonly<Record<string, number>>;
    /** Sprite and mirroring of a `BrioSprite3D`. */
    readonly sprite?: string;
    readonly flipX?: boolean;
    /** Child parts at capture time. */
    readonly children: readonly BrioObject3D[];
}

/** Deep copy of a 3D collider (or `undefined`). */
function copyCollision3D(collision: Collision3DType | undefined): Collision3DType | undefined {
    if (!collision) return undefined;
    return {
        enabled: collision.enabled,
        shape: collision.shape,
        colliderType: collision.colliderType,
        pos: { x: collision.pos.x, y: collision.pos.y, z: collision.pos.z },
        size: { x: collision.size.x, y: collision.size.y, z: collision.size.z },
        ...(collision.oriented !== undefined ? { oriented: collision.oriented } : {}),
        ...(collision.mesh !== undefined ? { mesh: collision.mesh } : {}),
        ...(collision.groups !== undefined ? { groups: collision.groups } : {}),
    };
}

/** Maps every part under `source` to the part at the same place under `copy`. */
function pairParts(
    source: BrioObject3D,
    copy: BrioObject3D,
    out: Map<BrioObject3D, BrioObject3D>,
): void {
    out.set(source, copy);
    for (let i = 0; i < source.children.length; i++) {
        pairParts(source.children[i], copy.children[i], out);
    }
}

/**
 * Concrete 3D interactive entity within a scene (`BrioObject3D`).
 * Possesses a 3D spatial transform (`BrioTransform3D`), optional mesh and material identifiers,
 * an optional 3D collider (`Collision3DType`), an ECS entity handle (`entityId` + `entityGeneration`),
 * and child `BrioObject3D` parts (`children`) rendered with the parent world matrix (e.g. multi-mesh models).
 *
 * @example
 * ```ts
 * const crate = new BrioObject3D("obj_crate", "mesh_box", "mat_wood");
 * crate.transform.position = { x: 0, y: 1, z: -5 };
 * crate.addCollider3D("box", "solid", { x: -1, y: -1, z: -1 }, { x: 2, y: 2, z: 2 });
 * ```
 */
export class BrioObject3D implements VisualSlotOwner {
    #name: string;
    #mesh: string;
    #material: string;
    #meshId: number = 0;
    #materialId: number = 0;
    #castShadow: boolean = true;
    #receiveShadow: boolean = true;
    #transform: BrioTransform3D = new BrioTransform3D();
    #entityId: number = -1;
    #parent?: BrioObject3D;
    readonly #children: BrioObject3D[] = [];
    readonly #lights: BrioLight[] = [];
    /** Lights of this object and of all its parts, so that a search for lights skips the branches without any. */
    #lightCount: number = 0;
    /** Sequential 1-based instance ID when spawned via `game.instantiate()`, or `0` for a manually created object. */
    public instanceId: number = 0;
    /**
     * Free-form group label (e.g. `"enemy"`, `"pickup"`), copied to clones by `game.instantiate()`; handy to tell
     * objects apart in collision callbacks without parsing names.
     */
    public tag: string = "";
    /**
     * Levels of detail of this object: the mesh drawn follows its size on screen (see `BrioLOD`). `mesh` still names
     * the full mesh, which gives the bounds used for culling. `undefined` always draws `mesh`.
     */
    public lod: BrioLOD | undefined = undefined;
    /**
     * Distance from the camera, in world units, past which this object and its parts are not drawn and cast no
     * shadow. It is measured from the object's position (from each group of instances for a `BrioInstancedMesh`).
     * `0` (default) takes the default of its render layers (`game.rendering.layerCullDistances`), or draws it at any
     * distance; `Infinity` always draws it.
     */
    public cullDistance: number = 0;
    /**
     * Render layers of this object, as bit flags. A camera draws the object when its `cullingMask` shares a bit with
     * them: for example, markers only a minimap camera shows. `0` (default) takes the layers of the parent, or `1`
     * without one.
     *
     * @example
     * ```ts
     * marker.renderLayers = 2;
     * minimap.cullingMask = 1 | 2;
     * mainCamera.cullingMask = 1;
     * ```
     */
    public renderLayers: number = 0;
    /**
     * Name of the sector this object is in (`game.sectors` or `scene.sectors`): cameras that do not see the sector
     * skip the object. `""` (default) takes the sector of the parent, or none without one: always considered.
     */
    public sector: string = "";
    /**
     * Level of detail drawn last, `-1` before the first frame.
     *
     * @internal Written by the compositor.
     */
    public lodLevel: number = -1;
    /**
     * Level of detail each camera drew last, plus one, in four bits per camera (`0`: none yet). The cameras see
     * different sizes, so each needs a hysteresis of its own.
     *
     * @internal Written by the compositor.
     */
    public lodMemory: number = 0;

    /** Whether this object casts shadows from a shadow-casting directional light (defaults to `true`). */
    public get castShadow(): boolean {
        return this.#castShadow;
    }
    public set castShadow(value: boolean) {
        this.#castShadow = value;
        this.#writeFlags();
    }

    /** Whether shadows are drawn on this object (defaults to `true`). */
    public get receiveShadow(): boolean {
        return this.#receiveShadow;
    }
    public set receiveShadow(value: boolean) {
        this.#receiveShadow = value;
        this.#writeFlags();
    }

    /** Collision listeners of this object (`undefined` until one is registered). */
    #collisionListeners?: CollisionListeners<BrioObject3D>;

    /**
     * Collision listeners registered through `onCollisionEnter` / `onCollisionStay` / `onCollisionExit`
     * (`undefined` when none was registered). Read by the engine's collision event pass.
     */
    public get collisionListeners(): CollisionListeners<BrioObject3D> | undefined {
        return this.#collisionListeners;
    }

    #listeners(): CollisionListeners<BrioObject3D> {
        return (this.#collisionListeners ??= new CollisionListeners<BrioObject3D>());
    }

    /**
     * Registers `listener` for the first frame this object's collider overlaps another enabled collider
     * (`"solid"` or `"trigger"`). Both objects must be registered in the game or in the active scene. Events fire
     * once per frame, after the `update()` callback; they only report contacts (there is no 3D contact solver yet), tested
     * with `BrioCollision.isColliding3D` on the colliders added by `addCollider3D()`. Clones made by `game.instantiate()` inherit the
     * prefab's listeners, so use the `self` argument instead of the prefab variable inside a shared listener.
     *
     * @param listener Callback receiving the other object and this object
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * ship.onCollisionEnter((other) => {
     *     if (other.tag === "asteroid") game.destroy(other);
     * });
     * ```
     */
    public onCollisionEnter(listener: CollisionListener<BrioObject3D>): () => void {
        return this.#listeners().add("enter", listener);
    }

    /**
     * Registers `listener` for every frame after the first one in which this object keeps overlapping another
     * collider (see `onCollisionEnter` for the rules).
     *
     * @param listener Callback receiving the other object and this object
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * ship.onCollisionStay((other) => {
     *     if (other.tag === "lava") health -= 10 * dt;
     * });
     * ```
     */
    public onCollisionStay(listener: CollisionListener<BrioObject3D>): () => void {
        return this.#listeners().add("stay", listener);
    }

    /**
     * Registers `listener` for the first frame this object stops overlapping another collider, including when the
     * other object is destroyed or its collider disabled (see `onCollisionEnter` for the rules).
     *
     * @param listener Callback receiving the other object and this object
     * @returns Function that unregisters the listener
     * @example
     * ```ts
     * zone.onCollisionExit((other) => {
     *     if (other === ship) hint.transform.visibility = false;
     * });
     * ```
     */
    public onCollisionExit(listener: CollisionListener<BrioObject3D>): () => void {
        return this.#listeners().add("exit", listener);
    }

    /**
     * Copies every collision listener of `source` onto this object (`game.instantiate()` does it for clones).
     *
     * @param source Object whose listeners are copied
     */
    public copyCollisionListenersFrom(source: BrioObject3D): void {
        const listeners = source.collisionListeners;
        if (listeners && !listeners.isEmpty) this.#listeners().copyFrom(listeners);
    }
    /** Generation of the `ECSWorld` slot captured when `entityId` was assigned. */
    public entityGeneration: number = 0;
    /** Optional 3D collider configuration. */
    public get collision(): Collision3DType | undefined {
        return this.#collision;
    }
    public set collision(collision: Collision3DType | undefined) {
        this.#collision = collision;
        this.#markComponents();
    }
    #collision: Collision3DType | undefined;
    /**
     * Plays the skeletal clips of a character whose root is this object. `BrioModel.instantiate()` sets it for models
     * with a skeleton; the game advances it while the object is registered with the game or the active scene.
     */
    public get animator(): BrioAnimator | undefined {
        return this.#animator;
    }
    public set animator(animator: BrioAnimator | undefined) {
        this.#animator = animator;
        if (animator) BrioObject3D.#anyAnimator = true;
    }

    #animator: BrioAnimator | undefined;
    /** Whether any object ever had an animator: games without characters skip `updateAnimators()`. */
    static #anyAnimator = false;

    /**
     * Advances the animators of `mode` on this object and its parts, however deep (a rider attached to a horse).
     * `"all"` stands for both modes, for a game that runs no fixed steps.
     *
     * @internal
     */
    public updateAnimators(deltaTime: number, mode: "update" | "fixed" | "all"): void {
        if (!BrioObject3D.#anyAnimator) return;
        const animator = this.#animator;
        if (animator && animator.updateMode !== "manual") {
            if (mode === "all" || animator.updateMode === mode) animator.update(deltaTime);
        }
        for (let i = 0; i < this.#children.length; i++) {
            this.#children[i].updateAnimators(deltaTime, mode);
        }
    }

    #morph: MorphState | undefined;

    /**
     * Sets the weight of a morph target (a smile, a closed eye, an open mouth) of the mesh of this object, or of its
     * parts: the parts of a model that have a target with this name take it together. A weight holds until it is set
     * again or an animation moves the same target.
     *
     * @param name Name of the target (`mesh.morphTargets`)
     * @param weight `0` for the shape of the mesh, `1` for that of the target; values outside go further
     * @returns This object
     * @throws {RangeError} When `weight` is not a finite number
     * @throws {Error} When no part of a model has a target with this name
     * @example
     * ```ts
     * const hero = heroModel.instantiate("hero");
     * hero.setMorph("smile", 0.8);
     * game.tween({ from: 0, to: 1, duration: 0.1, onUpdate: (w) => hero.setMorph("blink", w) });
     * ```
     */
    public setMorph(name: string, weight: number): this {
        if (!Number.isFinite(weight)) {
            throw new RangeError(
                `BrioObject3D '${this.#name}': the weight of '${name}' must be a finite number, got ${weight}.`,
            );
        }
        if (!this.#setMorphHere(name, weight)) {
            throw new Error(
                `BrioObject3D '${this.#name}' has no morph target '${name}' (it has: ${this.morphNames.join(", ") || "none"}).`,
            );
        }
        return this;
    }

    /** Sets the weight on this object and its parts; returns whether some took it. */
    #setMorphHere(name: string, weight: number): boolean {
        let found = false;
        // Without the names of a model, only the mesh can tell, and an object knows no more than its name
        if (this.#mesh !== "" && !this.#morph?.declared) {
            this.useMorphs().set(name, weight);
            found = true;
        } else if (this.#morph?.has(name)) {
            this.#morph.set(name, weight);
            found = true;
        }
        for (const child of this.#children) {
            if (child.#hasMorph(name) && child.#setMorphHere(name, weight)) found = true;
        }
        return found;
    }

    /**
     * Weight of a morph target: that of this object, or of the first part that has one.
     *
     * @param name Name of the target
     * @returns The weight, `0` when nothing set it
     */
    public getMorph(name: string): number {
        if (this.#morph?.has(name)) return this.#morph.get(name);
        for (const child of this.#children) {
            if (child.#hasMorph(name)) return child.getMorph(name);
        }
        return 0;
    }

    #hasMorph(name: string): boolean {
        return (
            this.#morph?.has(name) === true || this.#children.some((child) => child.#hasMorph(name))
        );
    }

    /** Names of the morph targets that this object and its parts have a weight for. */
    public get morphNames(): string[] {
        const names = new Set(this.#morph?.names);
        for (const child of this.#children) for (const name of child.morphNames) names.add(name);
        return [...names];
    }

    /**
     * Weights of the morph targets of this object alone, `undefined` when none was ever set.
     *
     * @internal
     */
    public get morphState(): MorphState | undefined {
        return this.#morph;
    }

    /**
     * The weights of this object, made when it has none.
     *
     * @internal
     * @param targets Targets of the mesh of a model, whose names are then the only ones
     */
    public useMorphs(targets?: readonly BrioMorphTarget[]): MorphState {
        return (this.#morph ??= new MorphState(targets));
    }

    #body: BrioRigidBody | undefined;
    /** Storage and slot the transform is bound to, so a body attached later binds to the same slot. */
    #slotStorage: ComponentStorage | undefined;
    #slotEntity: number = -1;

    static #emptyInstance?: BrioObject3D;

    /**
     * Creates a new `BrioObject3D` instance.
     *
     * @param name Unique identifier for the 3D object
     * @param mesh Identifier of the `BrioMesh` geometry asset (defaults to `""`)
     * @param material Identifier of the `BrioMaterial` asset (defaults to `""`)
     * @param depth Non-negative drawing order (`transform.depth`, defaults to `1`)
     * @example
     * ```ts
     * const ship = new BrioObject3D("obj_ship", "mesh_fighter", "mat_hull");
     * ```
     */
    constructor(name: string, mesh: string = "", material: string = "", depth: number = 1) {
        this.#name = name;
        this.#mesh = mesh;
        this.#material = material;
        this.#meshId = BrioAssetIdTable.shared.intern(mesh);
        this.#materialId = BrioAssetIdTable.shared.intern(material);
        this.#transform.depth = Math.round(Math.abs(depth));
        this.#transform.attachVisualOwner(this);
    }

    /** Unique identifier of this `BrioObject3D`. */
    public get name(): string {
        return this.#name;
    }

    /** Spatial 3D transformation component (`BrioTransform3D`). */
    public get transform(): BrioTransform3D {
        return this.#transform;
    }

    /**
     * What draws this object when it is not a mesh (particles), or `undefined`.
     *
     * @internal
     */
    public get selfDrawn(): SelfDrawn3D | undefined {
        return undefined;
    }

    /** Name of the 3D `BrioMesh` asset attached to this entity. */
    public get mesh(): string {
        return this.#mesh;
    }
    public set mesh(value: string) {
        this.#mesh = value;
        this.#meshId = BrioAssetIdTable.shared.intern(value);
        const visual = this.#transform.visualBuffer;
        if (visual) visual[this.#transform.visualOffset + VISUAL_ASSET_OFFSET] = this.#meshId;
    }

    /**
     * Id of `mesh` in `BrioAssetIdTable.shared` (`0` for no mesh). The render path resolves the mesh through it, and
     * a bound object keeps it in its ECS `visual` slot.
     */
    public get meshId(): number {
        return this.#meshId;
    }

    /** Name of the 3D `BrioMaterial` asset attached to this entity. */
    public get material(): string {
        return this.#material;
    }
    public set material(value: string) {
        this.#material = value;
        this.#materialId = BrioAssetIdTable.shared.intern(value);
        const visual = this.#transform.visualBuffer;
        if (visual)
            visual[this.#transform.visualOffset + VISUAL_MATERIAL_OFFSET] = this.#materialId;
    }

    /** Id of `material` in `BrioAssetIdTable.shared` (`0` for no material), kept like `meshId`. */
    public get materialId(): number {
        return this.#materialId;
    }

    /**
     * Writes the mesh and material ids and the shadow flags into the ECS `visual` slot this object's transform was
     * bound to.
     *
     * @internal
     */
    public writeVisualSlot(visual: Uint32Array, offset: number): void {
        visual[offset + VISUAL_ASSET_OFFSET] = this.#meshId;
        visual[offset + VISUAL_MATERIAL_OFFSET] = this.#materialId;
        visual[offset + VISUAL_FLAGS_OFFSET] = this.#flagBits(visual[offset + VISUAL_FLAGS_OFFSET]);
    }

    /**
     * Binds the rigid body to the slot the transform was just bound to.
     *
     * @internal
     */
    public bindSlot(storage: ComponentStorage, entityId: number, adopt: boolean): void {
        this.#slotStorage = storage;
        this.#slotEntity = entityId;
        this.#body?.bindECS(storage, entityId, adopt);
        this.#markComponents();
    }

    /** Sets in the mask of the entity whether it has a collider and a body, so that systems can query them. */
    #markComponents(): void {
        const has =
            (this.#collision ? ComponentMask.COLLIDER : 0) |
            (this.#body ? ComponentMask.RIGIDBODY : 0);
        this.#slotStorage?.changeComponents(this.#slotEntity, has, PHYSICS_COMPONENTS & ~has);
    }

    /**
     * Detaches the rigid body from the slot the transform is leaving.
     *
     * @internal
     */
    public unbindSlot(): void {
        this.#body?.unbindECS();
        this.#slotStorage?.changeComponents(this.#slotEntity, 0, PHYSICS_COMPONENTS);
        this.#slotStorage = undefined;
        this.#slotEntity = -1;
    }

    /**
     * Rigid body simulated by the game in the fixed phase, or `undefined` (the default). The game integrates the
     * body and pushes it out of solid `"box"` and `"sphere"` colliders, with `restitution` deciding the bounce.
     * Only objects registered with the game or a scene are simulated, not child parts. While the object is
     * registered, the body is a view of its ECS slot, so checkpoints and saves carry it. One body belongs to one
     * object.
     *
     * @example
     * ```ts
     * crate.body = new BrioRigidBody({ gravity: { x: 0, y: -9.8, z: 0 }, restitution: 0.2 });
     * crate.addCollider3D("box", "solid", { x: -0.5, y: -0.5, z: -0.5 }, { x: 1, y: 1, z: 1 });
     * ```
     */
    public get body(): BrioRigidBody | undefined {
        return this.#body;
    }
    public set body(body: BrioRigidBody | undefined) {
        this.#setBody(body, false);
    }

    /** Attaches `body` (binding it to the current slot; `adopt` reads the slot into it) and releases the old one. */
    #setBody(body: BrioRigidBody | undefined, adopt: boolean): void {
        if (body === this.#body) return;
        body?.attachTo(this);
        const previous = this.#body;
        if (previous) {
            previous.unbindECS();
            previous.attachTo(undefined);
        }
        this.#body = body;
        if (body && this.#slotStorage) body.bindECS(this.#slotStorage, this.#slotEntity, adopt);
        this.#markComponents();
    }

    #flagBits(current: number): number {
        const shadowBits = VisualFlag.CAST_SHADOW | VisualFlag.RECEIVE_SHADOW;
        return (
            (current & ~shadowBits) |
            (this.#castShadow ? VisualFlag.CAST_SHADOW : 0) |
            (this.#receiveShadow ? VisualFlag.RECEIVE_SHADOW : 0)
        );
    }

    #writeFlags(): void {
        const visual = this.#transform.visualBuffer;
        if (!visual) return;
        const at = this.#transform.visualOffset + VISUAL_FLAGS_OFFSET;
        visual[at] = this.#flagBits(visual[at]);
    }

    /** Numeric entity ID allocated in `ECSWorld` (`-1` if unbound). */
    public get entityId(): number {
        return this.#entityId;
    }
    public set entityId(id: number) {
        this.#entityId = id;
    }

    /**
     * Attaches a simple 3D collider to this `BrioObject3D`. Set `collision.oriented` afterwards for one that turns with
     * the object, and use `addMeshCollider` for level geometry.
     *
     * @param shape 3D collider shape (`"box"`, `"sphere"` or `"capsule"`)
     * @param colliderType Interaction mode (`"solid"` or `"trigger"`)
     * @param pos Smallest corner of the shape's box, relative to `transform.position`: minus half of `size` puts the
     * collider around the middle of a mesh that is centered on its origin, like the ones of `BrioMesh.createBox()`
     * @param size Extents `{ x, y, z }` (diameter on `x` for `"sphere"`; diameter on `x` and height on `y` for
     * `"capsule"`)
     * @example
     * ```ts
     * // A sphere with a diameter of 4 around the position of the object
     * sphereObj.addCollider3D("sphere", "trigger", { x: -2, y: -2, z: -2 }, { x: 4, y: 4, z: 4 });
     * ```
     */
    public addCollider3D(
        shape: Exclude<CollisionShape3DType, "mesh"> = "box",
        colliderType: CollisionColliderType = "solid",
        pos: Vec3 = { x: 0, y: 0, z: 0 },
        size: Vec3 = { x: 1, y: 1, z: 1 },
    ): void {
        this.collision = {
            enabled: true,
            shape,
            colliderType,
            pos: { x: pos.x, y: pos.y, z: pos.z },
            size: { x: size.x, y: size.y, z: size.z },
        };
    }

    /**
     * Attaches the triangles of a piece of level geometry as this object's collider. They follow the object's position,
     * rotation and scale.
     *
     * @param mesh Triangles to collide with
     * @param colliderType Interaction mode (`"solid"` or `"trigger"`)
     * @example
     * ```ts
     * ground.addMeshCollider(BrioCollisionMesh.fromModel(levelModel));
     * ```
     */
    public addMeshCollider(
        mesh: BrioCollisionMesh,
        colliderType: CollisionColliderType = "solid",
    ): void {
        const { min, max } = mesh;
        this.collision = {
            enabled: true,
            shape: "mesh",
            colliderType,
            pos: min,
            size: { x: max.x - min.x, y: max.y - min.y, z: max.z - min.z },
            mesh,
        };
    }

    /**
     * Creates a deep copy of a `BrioObject3D`, preserving its 3D transform, mesh, material, `tag`, 3D collider and
     * (recursively) its child parts. Child names that start with the source name are renamed to start with `name`
     * (`"ship/hull"` becomes `"ship-2/hull"`), so parts of different copies stay distinguishable.
     *
     * @param source Source `BrioObject3D` to clone
     * @param name Name of the copy (defaults to the source name)
     * @returns Cloned `BrioObject3D`
     * @example
     * ```ts
     * const clonedCrate = BrioObject3D.clone(cratePrefab, "obj_crate_2");
     * ```
     */
    public static clone(source: BrioObject3D, name: string = source.#name): BrioObject3D {
        const copy = source.createCopy(name);
        copy.tag = source.tag;
        copy.body = source.#body?.clone();
        copy.castShadow = source.castShadow;
        copy.receiveShadow = source.receiveShadow;
        copy.lod = source.lod;
        copy.#morph = source.#morph?.clone();
        copy.cullDistance = source.cullDistance;
        copy.renderLayers = source.renderLayers;
        copy.sector = source.sector;
        copy.transform.position = {
            x: source.transform.position.x,
            y: source.transform.position.y,
            z: source.transform.position.z,
        };
        copy.transform.scale = {
            x: source.transform.scale.x,
            y: source.transform.scale.y,
            z: source.transform.scale.z,
        };
        copy.transform.quaternion = {
            x: source.transform.quaternion.x,
            y: source.transform.quaternion.y,
            z: source.transform.quaternion.z,
            w: source.transform.quaternion.w,
        };
        copy.transform.visibility = source.transform.visibility;
        copy.transform.opacity = source.transform.opacity;

        copy.collision = copyCollision3D(source.collision);
        for (const child of source.#children) {
            const childName = child.#name.startsWith(source.#name)
                ? name + child.#name.slice(source.#name.length)
                : child.#name;
            copy.addChild(BrioObject3D.clone(child, childName));
        }
        for (const light of source.#lights) {
            const own = light.name.startsWith(source.#name);
            copy.addLight(
                light.clone(own ? name + light.name.slice(source.#name.length) : light.name),
            );
        }
        const animator = source.animator;
        if (animator) {
            const twins = new Map<BrioObject3D, BrioObject3D>();
            pairParts(source, copy, twins);
            const own = animator.cloneFor(copy, (object) => twins.get(object));
            for (const twin of twins.values()) twin.rebindPose(animator.pose, own.pose);
            copy.animator = own;
        }
        return copy;
    }

    /**
     * Makes a part that draws the pose `from` draw `to` instead; `clone()` calls it so every copy of a character
     * moves on its own. Only `BrioSkinnedMesh` holds a pose.
     *
     * @internal
     */
    public rebindPose(_from: BrioPose, _to: BrioPose): void {}

    /**
     * Creates the bare copy that `clone()` fills: an object of the same class with the same mesh, material and
     * depth. Subclasses that hold more data (such as `BrioInstancedMesh`) override it to copy that data too.
     *
     * @param name Name of the copy
     * @returns The new object
     */
    protected createCopy(name: string): BrioObject3D {
        return new BrioObject3D(name, this.#mesh, this.#material, this.#transform.depth);
    }

    /**
     * Captures the properties of this object that are not stored in the ECS (see `BrioObject3DState`).
     *
     * @returns Plain state accepted by `restoreState()`
     * @example
     * ```ts
     * const saved = ship.captureState();
     * ship.material = "mat_damaged";
     * ship.restoreState(saved);
     * ```
     */
    public captureState(): BrioObject3DState {
        return {
            mesh: this.#mesh,
            material: this.#material,
            tag: this.tag,
            collision: copyCollision3D(this.collision),
            body: captureBody(this.#body),
            animator: this.animator?.captureState(),
            ...(this.#morph ? { morphs: this.#morph.capture() } : {}),
            children: this.#children.slice(),
        };
    }

    /**
     * Restores the properties captured by `captureState()`, re-attaching captured child parts that were removed
     * and detaching parts added afterwards.
     *
     * @param state State captured from this object
     */
    public restoreState(state: BrioObject3DState): void {
        this.mesh = state.mesh;
        this.material = state.material;
        this.tag = state.tag;
        if (state.morphs) this.useMorphs();
        this.#morph?.restore(state.morphs);
        this.collision = copyCollision3D(state.collision);
        this.#setBody(state.body?.body, true);
        if (state.body) {
            const g = state.body.gravity;
            state.body.body.gravity.set(g.x, g.y, g.z);
        }
        for (let i = this.#children.length - 1; i >= 0; i--) {
            const child = this.#children[i];
            if (!state.children.includes(child)) this.removeChild(child);
        }
        for (const child of state.children) {
            if (child.#parent !== this) this.addChild(child);
        }
        if (state.animator) this.animator?.restoreState(state.animator);
    }

    /** Parent `BrioObject3D`, if this object is a child part. */
    public get parent(): BrioObject3D | undefined {
        return this.#parent;
    }

    /** Read-only list of child `BrioObject3D` parts attached via `addChild()`. */
    public get children(): readonly BrioObject3D[] {
        return this.#children;
    }

    /**
     * Attaches `child` as a part of this object, linking both the object tree and the `BrioTransform3D` hierarchy.
     * Children are rendered by `BrioGame` together with their root; they do not need to be returned from `load()`.
     *
     * @param child Child `BrioObject3D` part
     * @returns This `BrioObject3D` instance
     * @example
     * ```ts
     * ship.addChild(new BrioObject3D("obj_ship_wing", "mesh_wing", "mat_hull"));
     * ```
     */
    public addChild(child: BrioObject3D): this {
        if (child === this) {
            throw new Error("BrioObject3D cannot be a child of itself.");
        }
        if (child.#parent === this) return this;
        child.#parent?.removeChild(child);
        child.#parent = this;
        this.#children.push(child);
        this.#transform.addChild(child.transform);
        this.#countLights(child.#lightCount);
        return this;
    }

    /**
     * Detaches `child` from this object's parts.
     *
     * @param child Child `BrioObject3D` to remove
     * @returns This `BrioObject3D` instance
     */
    public removeChild(child: BrioObject3D): this {
        const idx = this.#children.indexOf(child);
        if (idx !== -1) {
            this.#children.splice(idx, 1);
            child.#parent = undefined;
            this.#transform.removeChild(child.transform);
            this.#countLights(-child.#lightCount);
        }
        return this;
    }

    #countLights(change: number): void {
        if (change === 0) return;
        for (let at: BrioObject3D | undefined = this; at; at = at.#parent) at.#lightCount += change;
    }

    /** Lights that belong to this object (not to its parts), attached with `addLight()`. */
    public get lights(): readonly BrioLight[] {
        return this.#lights;
    }

    /**
     * Makes a light belong to this object: its `position` and `direction` are then relative to the object, and it moves
     * and turns with it. It lights the scene while the object is in it and visible, so do not add it to the game or the
     * scene too. A light belongs to one object: it leaves the one it had.
     *
     * @param light Light to attach
     * @returns This `BrioObject3D` instance
     * @example
     * ```ts
     * car.addLight(
     *     new BrioLight("light_headlight", "spot", {
     *         position: { x: 0, y: 0.5, z: -2 },
     *         direction: { x: 0, y: -0.1, z: -1 },
     *         intensity: 20,
     *         range: 25,
     *     }),
     * );
     * ```
     */
    public addLight(light: BrioLight): this {
        if (light.parent === this) return this;
        light.parent?.removeLight(light);
        light.setParent(this);
        this.#lights.push(light);
        this.#countLights(1);
        return this;
    }

    /**
     * Detaches a light from this object. It no longer lights the scene, unless it is added to the game.
     *
     * @param light Light to detach
     * @returns Whether the light belonged to this object
     */
    public removeLight(light: BrioLight): boolean {
        const index = this.#lights.indexOf(light);
        if (index < 0) return false;
        this.#lights.splice(index, 1);
        light.setParent(undefined);
        this.#countLights(-1);
        return true;
    }

    /**
     * Whether this object or any of its parts has lights.
     *
     * @internal
     */
    public get hasLights(): boolean {
        return this.#lightCount > 0;
    }

    /**
     * Writes the lights of this object and of its parts into `out`, leaving out those of hidden objects.
     *
     * @internal
     * @param out List to fill
     * @param count Entries of `out` in use
     * @returns Entries in use after the call
     */
    public collectLights(out: BrioLight[], count: number): number {
        if (this.#lightCount === 0 || !this.#transform.visibility) return count;
        for (let i = 0; i < this.#lights.length; i++) out[count++] = this.#lights[i];
        for (let i = 0; i < this.#children.length; i++) {
            count = this.#children[i].collectLights(out, count);
        }
        return count;
    }

    /**
     * Calls `visit` for every descendant part (children, grandchildren, ...), depth-first, excluding this object.
     *
     * @param visit Callback receiving each descendant
     * @example
     * ```ts
     * ship.forEachDescendant((part) => (part.transform.visibility = false));
     * ```
     */
    public forEachDescendant(visit: (part: BrioObject3D) => void): void {
        for (let i = 0; i < this.#children.length; i++) {
            const child = this.#children[i];
            visit(child);
            child.forEachDescendant(visit);
        }
    }

    /**
     * Returns a shared singleton fallback `BrioObject3D` instance.
     */
    public static getEmptyInstance(): BrioObject3D {
        if (!this.#emptyInstance) {
            this.#emptyInstance = new BrioObject3D("", "", "", 1);
        }
        return this.#emptyInstance;
    }
}
