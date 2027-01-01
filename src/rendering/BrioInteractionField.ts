import type { BrioCamera2D } from "../cameras/BrioCamera2D";
import type { BrioCamera3D } from "../cameras/BrioCamera3D";
import { BrioVec2 } from "../math/index";
import { BrioObject2D } from "../objects/BrioObject2D";
import type { BrioObject3D } from "../objects/BrioObject3D";
import { sortInPlace } from "../tools/sort";
import {
    INFLUENCE_BLOCK_FLOATS,
    INFLUENCE_FLOATS,
    INFLUENCES_2D,
    INFLUENCES_3D,
    MAX_INFLUENCES,
} from "./gpu/Influences";

/** How an object pushes what is around it (`game.interaction.add()`). */
export interface BrioInfluenceOptions {
    /** How far it reaches from its middle, in world units. */
    readonly radius: number;
    /**
     * How much it pushes: with `1`, `<brio/sway>` moves things out to the radius; negative values pull.
     *
     * @default 1
     */
    readonly strength?: number;
}

/** An object of the field. */
interface Influence {
    readonly object: BrioObject2D | BrioObject3D;
    /** What a shader reads (`gpu/Influences.ts`), then the squared distance to the camera. Fields would be boxed. */
    readonly values: Float64Array;
    /** Whether the position is one of a frame, from which a velocity can be measured. */
    placed: boolean;
}

/** In `Influence.values`, like in the block. */
const RADIUS = 3;
const VELOCITY = 4;
const STRENGTH = 7;
const DISTANCE = INFLUENCE_FLOATS;

const AT_2D = new BrioVec2();

/** Returns a sign: a number with a fraction would be boxed. */
const nearestFirst = (a: Influence, b: Influence): number => {
    const left = a.values[DISTANCE];
    const right = b.values[DISTANCE];
    return left < right ? -1 : left > right ? 1 : 0;
};

/**
 * Objects that the shaders of a game react to: grass that bends away from a character, water that ripples around a boat.
 * Each one is a place with a radius, a strength and a velocity, which follows the object. Shaders read them as
 * `BRIO_INFLUENCES`, or through the include `<brio/sway>`.
 *
 * Every game has one, as `game.interaction`. Influences of `BrioObject2D`s reach shaders of the `"canvas"` domain, in world
 * pixels, and those of `BrioObject3D`s the `"surface"` domain, in world units. A frame takes the 16 of each kind that are
 * nearest to the camera.
 *
 * @example
 * ```ts
 * game.interaction.add(player, { radius: 48 });
 * game.interaction.add(magnet, { radius: 120, strength: -0.5 }); // pulls
 * game.interaction.remove(magnet);
 * ```
 */
export class BrioInteractionField {
    readonly #influences = new Map<BrioObject2D | BrioObject3D, Influence>();
    readonly #list2D: Influence[] = [];
    readonly #list3D: Influence[] = [];
    readonly #block = new Float32Array(INFLUENCE_BLOCK_FLOATS);
    readonly #scratch: (Influence | undefined)[] = [];
    #version: number = 0;
    #time: number = 0;

    /**
     * Makes `object` push what is around it, or changes how it does.
     *
     * @param object Object to follow. It counts while it is in the game, and `game.destroy()` removes it
     * @param options Reach and strength
     * @throws {RangeError} When the radius is not above zero
     */
    public add(object: BrioObject2D | BrioObject3D, options: BrioInfluenceOptions): this {
        const { radius, strength = 1 } = options;
        if (!(radius > 0)) {
            throw new RangeError(
                `The radius of the influence of '${object.name}' must be above 0, got ${radius}.`,
            );
        }
        let influence = this.#influences.get(object);
        if (!influence) {
            influence = { object, values: new Float64Array(INFLUENCE_FLOATS + 1), placed: false };
            this.#influences.set(object, influence);
            (object instanceof BrioObject2D ? this.#list2D : this.#list3D).push(influence);
        }
        influence.values[RADIUS] = radius;
        influence.values[STRENGTH] = strength;
        return this;
    }

    /**
     * Ends the influence of `object`.
     *
     * @returns Whether it had one
     */
    public remove(object: BrioObject2D | BrioObject3D): boolean {
        const influence = this.#influences.get(object);
        if (!influence) return false;
        this.#influences.delete(object);
        const list = object instanceof BrioObject2D ? this.#list2D : this.#list3D;
        list.splice(list.indexOf(influence), 1);
        return true;
    }

    /** Whether `object` has an influence. */
    public has(object: BrioObject2D | BrioObject3D): boolean {
        return this.#influences.has(object);
    }

    /** Ends every influence. */
    public clear(): void {
        this.#influences.clear();
        this.#list2D.length = 0;
        this.#list3D.length = 0;
    }

    /** Number of objects with an influence, also those that are far away. */
    public get size(): number {
        return this.#influences.size;
    }

    /** What the backends upload (see `gpu/Influences.ts`). @internal */
    public get block(): Float32Array {
        return this.#block;
    }

    /** Changes with `block`. @internal */
    public get version(): number {
        return this.#version;
    }

    /**
     * Reads the places of the objects for the frame.
     *
     * @internal Called by the compositor.
     * @param time Game time in seconds
     * @param camera2D Camera whose middle decides which 2D influences are left out when there are too many
     * @param camera3D The same for 3D ones
     */
    public update(
        time: number,
        camera2D: BrioCamera2D | undefined,
        camera3D: BrioCamera3D | undefined,
    ): void {
        const step = time - this.#time;
        this.#time = time;
        const block = this.#block;
        if (this.#influences.size === 0 && block[0] === 0 && block[1] === 0) return;
        let changed = false;
        let x = 0;
        let y = 0;
        if (camera2D) {
            x = camera2D.position.x + (camera2D.size.x / camera2D.zoom) * 0.5;
            y = camera2D.position.y + (camera2D.size.y / camera2D.zoom) * 0.5;
        }
        if (this.#place(this.#list2D, step, x, y, 0, INFLUENCES_2D, 0)) changed = true;
        const eye = camera3D?.position;
        if (
            this.#place(this.#list3D, step, eye?.x ?? 0, eye?.y ?? 0, eye?.z ?? 0, INFLUENCES_3D, 1)
        )
            changed = true;
        if (changed) this.#version++;
    }

    /** Writes the influences of `list` from float `first`, and their number to `counter`; `false` when nothing changed. */
    #place(
        list: Influence[],
        step: number,
        cameraX: number,
        cameraY: number,
        cameraZ: number,
        first: number,
        counter: number,
    ): boolean {
        for (let i = 0; i < list.length; i++) {
            const influence = list[i];
            const { object, values } = influence;
            // An object outside the game pushes nothing, and comes back without the speed of the jump
            if (object.entityId < 0) {
                influence.placed = false;
                values[DISTANCE] = Infinity;
                continue;
            }
            let x: number;
            let y: number;
            let z = 0;
            if (object instanceof BrioObject2D) {
                const { transform } = object;
                transform.getWorldPosition(AT_2D);
                x = AT_2D.x + transform.renderSize.x * 0.5;
                y = AT_2D.y + transform.renderSize.y * 0.5;
            } else {
                const world = object.transform.worldMatrix;
                x = world[12];
                y = world[13];
                z = world[14];
            }
            if (!influence.placed) {
                values.fill(0, VELOCITY, VELOCITY + 3);
            } else if (step > 0) {
                values[VELOCITY] = (x - values[0]) / step;
                values[VELOCITY + 1] = (y - values[1]) / step;
                values[VELOCITY + 2] = (z - values[2]) / step;
            }
            values[0] = x;
            values[1] = y;
            values[2] = z;
            influence.placed = true;
            const dx = x - cameraX;
            const dy = y - cameraY;
            const dz = z - cameraZ;
            values[DISTANCE] = dx * dx + dy * dy + dz * dz;
        }
        if (list.length > MAX_INFLUENCES)
            sortInPlace(list, list.length, nearestFirst, this.#scratch);
        const block = this.#block;
        let changed = false;
        let count = 0;
        for (let i = 0; i < list.length && count < MAX_INFLUENCES; i++) {
            const influence = list[i];
            if (!influence.placed) continue;
            const o = first + count * INFLUENCE_FLOATS;
            for (let c = 0; c < INFLUENCE_FLOATS; c++) {
                const value = Math.fround(influence.values[c]);
                if (block[o + c] === value) continue;
                block[o + c] = value;
                changed = true;
            }
            count++;
        }
        if (block[counter] !== count) {
            block[counter] = count;
            changed = true;
        }
        return changed;
    }
}
