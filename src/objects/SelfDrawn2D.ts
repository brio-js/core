import type { BrioSprite } from "../assets/BrioSprite";
import type { LayerView } from "../cameras/layerView";
import type { BrioRandom } from "../math/BrioRandom";
import type { SpriteDraw } from "../rendering/contracts/RenderBackend";
import type { Affine2D } from "../rendering/gpu/Affine2D";

/** Finds a sprite by the id of its name in `BrioAssetIdTable.shared`. @internal */
export interface SpritesById {
    byId(id: number): BrioSprite | undefined;
}

/** What `BrioObject2D.selfDrawn` returns for an object that draws many images instead of its sprite. @internal */
export interface SelfDrawn2D {
    /** Whether it changes on its own in every frame, so no picture of its layer can be kept. */
    readonly isLive: boolean;
    /**
     * Advances the simulation by `step[0]` seconds. `random` seeds it on its first run.
     *
     * The time comes in an array because V8 allocates a heap number for a double passed to a call it does not inline:
     * one per object and frame.
     */
    advance(step: ArrayLike<number>, random: BrioRandom): void;
    /** Whether something of it can show in `view`. */
    isVisibleIn(view: Readonly<LayerView>): boolean;
    /**
     * Queues its images on the GPU.
     *
     * @param queue Takes one image; `false` when the GPU cannot draw it
     * @param matrix Maps world pixels (without `game.scale`) to canvas pixels; may be changed
     * @param draw Record to fill
     * @returns Number of images, or `-1` when the 2D canvas has to draw the object
     */
    queue(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        matrix: Affine2D,
        draw: SpriteDraw,
        sprites: SpritesById,
    ): number;
    /** Draws its images on a 2D context that maps world pixels (without `game.scale`). */
    drawOn(
        ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
        sprites: SpritesById,
    ): void;
}

/** Whether an object that draws itself was ever created: games without one skip their per-frame loop. @internal */
export const selfDrawnObjects = { any: false };
