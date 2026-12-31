import type { BrioSprite } from "../assets/BrioSprite";
import type { TextureFilter } from "../assets/BrioTexture";
import type { Mat4 } from "../math/index";
import type { BrioRandom } from "../math/BrioRandom";
import type { SubmittedInstances } from "../rendering/gpu/RenderSubmission";
import type { SpritesById } from "./SelfDrawn2D";

/** What `BrioObject3D.selfDrawn` returns for an object that draws many images instead of a mesh. @internal */
export interface SelfDrawn3D {
    /** Sampling of the image. */
    readonly filter: TextureFilter;
    /** Sphere around everything it draws, in the world: center and radius. Written by `prepare()`. */
    readonly sphere: Float64Array;
    /** Matrix at the center of `sphere`, which gives the depth to sort by. Written by `prepare()`. */
    readonly center: Mat4;
    /** Particle records for the GPU (`SubmittedInstances.particles`). Written by `prepare()`. */
    readonly particles: SubmittedInstances;
    /**
     * Advances the simulation by `step[0]` seconds. `random` seeds it on its first run. The time comes in an array for
     * the reason given in `SelfDrawn2D.advance()`.
     */
    advance(step: ArrayLike<number>, random: BrioRandom): void;
    /**
     * Brings `particles`, `sphere` and `center` up to date.
     *
     * @returns The sprite whose image the particles show, or `undefined` when there is nothing to draw
     */
    prepare(sprites: SpritesById): BrioSprite | undefined;
    /**
     * Draws the particles over the picture, for a backend without textures.
     *
     * @param ctx 2D context in canvas pixels
     * @param area Left, top, width and height of the viewport in canvas pixels
     * @param viewProjection Matrix of the camera
     * @param opacity Opacity of the object
     */
    drawOn(
        ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
        area: ArrayLike<number>,
        viewProjection: Mat4,
        opacity: number,
        sprites: SpritesById,
    ): void;
}

/** Whether an object that draws itself in 3D was ever created: other games skip the loop. @internal */
export const selfDrawnObjects3D = { any: false };
