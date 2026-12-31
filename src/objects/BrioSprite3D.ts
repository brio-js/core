import type { TextureFilter } from "../assets/BrioTexture";
import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";
import type { Vec2 } from "../math/vec2";
import { BrioObject3D, type BrioObject3DState } from "./BrioObject3D";

/**
 * How a `BrioSprite3D` turns toward the camera:
 * - `"spherical"`: always faces it, whatever its angle (glows, pickups, distant trees);
 * - `"cylindrical"`: turns around its own up axis only, so it keeps standing on the ground (characters, trees);
 * - `"none"`: keeps the rotation of the object (signs, decals on a wall).
 */
export type SpriteBillboard = "spherical" | "cylindrical" | "none";

/** Options of `BrioSprite3D`. */
export interface BrioSprite3DOptions {
    /** How the sprite turns toward the camera (defaults to `"spherical"`). */
    billboard?: SpriteBillboard;
    /** Sprite pixels in one world unit: a 200 pixel tall sprite is 2 units tall with `100` (the default). */
    pixelsPerUnit?: number;
    /**
     * Point of the image placed at the position of the object, from `{ x: 0, y: 0 }` (top left) to `{ x: 1, y: 1 }`
     * (bottom right). Defaults to the center; `{ x: 0.5, y: 1 }` puts the feet of a character there.
     */
    anchor?: Vec2;
    /** Whether the lights of the scene shade the sprite (defaults to `false`: the colors of the image). */
    lit?: boolean;
    /** Sampling of the image: `"linear"` (default) or `"nearest"` for pixel art. */
    filter?: TextureFilter;
}

/**
 * A sprite in the 3D world: an image, or a frame of a sprite sheet, on a flat quad that depth-tests against the 3D
 * objects and can turn toward the camera. It uses the sprites that 2D objects use, and `BrioSpriteAnimator` plays clips
 * on it.
 *
 * Pixels under half opacity are cut out and the others are opaque, so sprites need no sorting; `transform.opacity` fades
 * the whole sprite. The 2D canvas backend has no depth buffer: there, sprites are drawn over the 3D objects.
 *
 * @example
 * ```ts
 * const goblin = new BrioSprite3D("goblin", "spr_goblin", {
 *     billboard: "cylindrical",
 *     pixelsPerUnit: 32,
 *     anchor: { x: 0.5, y: 1 },
 *     filter: "nearest",
 * });
 * goblin.transform.position = { x: 2, y: 0, z: -4 };
 * game.addObject(goblin);
 * ```
 */
export class BrioSprite3D extends BrioObject3D {
    #sprite: string;
    #spriteId: number;
    #pixelsPerUnit: number = 100;
    /** How the sprite turns toward the camera. */
    public billboard: SpriteBillboard;
    /** Point of the image placed at the position of the object (see `BrioSprite3DOptions.anchor`). */
    public anchor: Vec2;
    /** Whether the lights of the scene shade the sprite. */
    public lit: boolean;
    /** Sampling of the image. */
    public filter: TextureFilter;
    /** Whether the image is mirrored horizontally. */
    public flipX: boolean = false;
    /**
     * Matrix of the quad for the pass being drawn. Backends hold it until the pass ends.
     *
     * @internal
     */
    public readonly quadMatrix: Float32Array = new Float32Array(16);

    /**
     * Creates a sprite in the 3D world.
     *
     * @param name Unique identifier of the object
     * @param sprite Name of the `BrioSprite` to show
     * @param options Billboard mode, size, anchor, lighting and sampling
     */
    constructor(name: string, sprite: string, options: BrioSprite3DOptions = {}) {
        super(name);
        this.#sprite = sprite;
        this.#spriteId = BrioAssetIdTable.shared.intern(sprite);
        this.pixelsPerUnit = options.pixelsPerUnit ?? 100;
        this.billboard = options.billboard ?? "spherical";
        this.anchor = { x: options.anchor?.x ?? 0.5, y: options.anchor?.y ?? 0.5 };
        this.lit = options.lit ?? false;
        this.filter = options.filter ?? "linear";
    }

    /** Name of the `BrioSprite` shown. */
    public get sprite(): string {
        return this.#sprite;
    }
    public set sprite(name: string) {
        if (name === this.#sprite) return;
        this.#sprite = name;
        this.#spriteId = BrioAssetIdTable.shared.intern(name);
    }

    /**
     * Numeric id of `sprite`.
     *
     * @internal
     */
    public get spriteId(): number {
        return this.#spriteId;
    }

    /** Sprite pixels in one world unit; a value that is not positive becomes `100`. */
    public get pixelsPerUnit(): number {
        return this.#pixelsPerUnit;
    }
    public set pixelsPerUnit(value: number) {
        this.#pixelsPerUnit = value > 0 && Number.isFinite(value) ? value : 100;
    }

    protected override createCopy(name: string): BrioObject3D {
        const copy = new BrioSprite3D(name, this.#sprite, {
            billboard: this.billboard,
            pixelsPerUnit: this.#pixelsPerUnit,
            anchor: this.anchor,
            lit: this.lit,
            filter: this.filter,
        });
        copy.flipX = this.flipX;
        copy.transform.depth = this.transform.depth;
        return copy;
    }

    /** Captures the state of the object, with the sprite it shows. */
    public override captureState(): BrioObject3DState {
        return { ...super.captureState(), sprite: this.#sprite, flipX: this.flipX };
    }

    /** Restores a state captured by `captureState()`. */
    public override restoreState(state: BrioObject3DState): void {
        super.restoreState(state);
        if (state.sprite !== undefined) this.sprite = state.sprite;
        this.flipX = state.flipX ?? this.flipX;
    }
}
