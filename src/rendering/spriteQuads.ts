import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioMesh } from "../assets/BrioMesh";
import type { BrioSprite } from "../assets/BrioSprite";
import { BrioTexture, type TextureFilter } from "../assets/BrioTexture";
import type { Mat4 } from "../math/index";
import type { BrioSprite3D } from "../objects/BrioSprite3D";

/** What a `BrioSprite` is drawn with in 3D: a unit quad over its region of the image, and its size in pixels. */
export interface SpriteQuad {
    readonly mesh: BrioMesh;
    readonly width: number;
    readonly height: number;
    /** Image and region the quad was made for, to notice a new `src` or `sourceRect`. */
    readonly src: string;
    readonly region: BrioSprite["sourceRect"];
}

/** How a material draws the image of a sprite. */
const KINDS = ["plain", "lit", "particles"] as const;

/** Textures of an image (linear, nearest) and its materials: the same two for each of `KINDS`. */
interface SpriteImage {
    readonly textures: (BrioTexture | undefined)[];
    readonly materials: (BrioMaterial | undefined)[];
}

const NORMALS = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1);
const CORNERS = Float32Array.of(-0.5, 0.5, 0, 0.5, 0.5, 0, -0.5, -0.5, 0, 0.5, -0.5, 0);
const INDICES = Uint16Array.of(0, 2, 1, 1, 2, 3);

/**
 * Quads and materials of the sprites drawn in 3D, made on first use. Sprites that show the same frame share the mesh,
 * and those of one image share the material, so a crowd of them is drawn in few instanced calls.
 *
 * @internal
 */
export class SpriteQuads {
    readonly #quads = new WeakMap<BrioSprite, SpriteQuad>();
    /** By `src`: the cells of a sprite sheet are sprites of their own, each with its image element. */
    readonly #images = new Map<string, SpriteImage>();
    #created: number = 0;
    #unitQuad: BrioMesh | undefined;

    /** The quad of `sprite`, or `undefined` while its image has not loaded. */
    public quadOf(sprite: BrioSprite): SpriteQuad | undefined {
        const image = sprite.element;
        const region = sprite.sourceRect;
        const known = this.#quads.get(sprite);
        if (known && known.region === region && known.src === sprite.src) return known;
        const imageWidth = image.naturalWidth;
        const imageHeight = image.naturalHeight;
        if (!image.complete || !(imageWidth > 0) || !(imageHeight > 0)) return undefined;
        const x = region?.x ?? 0;
        const y = region?.y ?? 0;
        const width = region?.width ?? imageWidth;
        const height = region?.height ?? imageHeight;
        // Half a texel in from the cell borders, so that smoothing does not mix in the next cell of a sheet
        const inset = region ? 0.5 : 0;
        const u0 = (x + inset) / imageWidth;
        const u1 = (x + width - inset) / imageWidth;
        const v0 = (y + inset) / imageHeight;
        const v1 = (y + height - inset) / imageHeight;
        const quad = {
            mesh: new BrioMesh(
                `mesh_brio_sprite_${this.#created++}`,
                CORNERS,
                NORMALS,
                Float32Array.of(u0, v0, u1, v0, u0, v1, u1, v1),
                INDICES,
            ),
            width,
            height,
            src: sprite.src,
            region,
        };
        this.#quads.set(sprite, quad);
        return quad;
    }

    /** The material that draws the image of `sprite` for `object`. */
    public materialOf(sprite: BrioSprite, object: BrioSprite3D): BrioMaterial {
        return this.#material(sprite, object.filter, object.lit ? "lit" : "plain");
    }

    /** The material that blends the image of `sprite`, for particles. */
    public particleMaterialOf(sprite: BrioSprite, filter: TextureFilter): BrioMaterial {
        return this.#material(sprite, filter, "particles");
    }

    /** A quad one unit wide around the origin, with the whole image on it. */
    public get unitQuad(): BrioMesh {
        return (this.#unitQuad ??= new BrioMesh(
            "mesh_brio_particle",
            CORNERS,
            NORMALS,
            Float32Array.of(0, 0, 1, 0, 0, 1, 1, 1),
            INDICES,
        ));
    }

    #material(
        sprite: BrioSprite,
        filter: TextureFilter,
        kind: (typeof KINDS)[number],
    ): BrioMaterial {
        const src = sprite.src;
        let image = this.#images.get(src);
        if (!image) {
            image = { textures: [], materials: [] };
            this.#images.set(src, image);
        }
        const nearest = filter === "nearest" ? 1 : 0;
        const slot = nearest + KINDS.indexOf(kind) * 2;
        let material = image.materials[slot];
        if (!material) {
            let texture = image.textures[nearest];
            if (!texture) {
                texture = new BrioTexture(src, sprite.element);
                texture.filter = filter;
                texture.wrap = "clamp";
                image.textures[nearest] = texture;
            }
            material = new BrioMaterial(`mat_brio_sprite_${this.#created++}`, {
                shading: kind === "lit" ? "lambert" : "unlit",
                texture,
                alphaCutoff: kind === "particles" ? 0 : 0.5,
                alphaMode: kind === "particles" ? "blend" : "mask",
                doubleSided: true,
            });
            image.materials[slot] = material;
        }
        return material;
    }

    /**
     * Forgets the quad of an unloaded sprite, and the textures of its image when no other sprite shows it.
     *
     * @param sprite Unloaded sprite
     * @param imageInUse Whether another registered sprite has the same `src`
     * @param release Frees the GPU copy of a mesh or texture
     */
    public release(
        sprite: BrioSprite,
        imageInUse: boolean,
        release: (resource: BrioMesh | BrioTexture) => void,
    ): void {
        const quad = this.#quads.get(sprite);
        if (quad) {
            this.#quads.delete(sprite);
            release(quad.mesh);
        }
        const image = imageInUse ? undefined : this.#images.get(sprite.src);
        if (!image) return;
        this.#images.delete(sprite.src);
        for (const texture of image.textures) if (texture) release(texture);
    }

    /** Forgets every image (the backend that held their textures is gone). */
    public clear(): void {
        this.#images.clear();
    }
}

/**
 * Writes the matrix that puts the unit quad of a sprite in the world into `object.quadMatrix`.
 *
 * @internal
 * @param object Sprite to place
 * @param quad Quad of its current frame
 * @param world World matrix of the object
 * @param view View matrix of the camera
 */
export function placeSprite(object: BrioSprite3D, quad: SpriteQuad, world: Mat4, view: Mat4): void {
    const out = object.quadMatrix;
    const unit = 1 / object.pixelsPerUnit;
    // A mirrored sprite is seen from behind: a negative determinant would keep it out of the batch of the others
    const side = object.flipX ? -1 : 1;
    const width = quad.width * unit * side;
    const height = quad.height * unit;
    if (object.billboard === "none") {
        for (let i = 0; i < 3; i++) {
            out[i] = world[i] * width;
            out[4 + i] = world[4 + i] * height;
            out[8 + i] = world[8 + i] * side;
        }
    } else {
        const sx = Math.sqrt(world[0] * world[0] + world[1] * world[1] + world[2] * world[2]);
        const sy = Math.sqrt(world[4] * world[4] + world[5] * world[5] + world[6] * world[6]);
        // Axes of the camera in the world: the rows of the view matrix
        let rx = view[0];
        let ry = view[4];
        let rz = view[8];
        let ux = view[1];
        let uy = view[5];
        let uz = view[9];
        let bx = view[2];
        let by = view[6];
        let bz = view[10];
        if (object.billboard === "cylindrical" && sy > 0) {
            ux = world[4] / sy;
            uy = world[5] / sy;
            uz = world[6] / sy;
            const x = uy * bz - uz * by;
            const y = uz * bx - ux * bz;
            const z = ux * by - uy * bx;
            const length = Math.sqrt(x * x + y * y + z * z);
            // Seen straight from above, any side would do: the right of the camera stays
            if (length > 1e-6) {
                rx = x / length;
                ry = y / length;
                rz = z / length;
            }
            bx = ry * uz - rz * uy;
            by = rz * ux - rx * uz;
            bz = rx * uy - ry * ux;
        }
        out[0] = rx * sx * width;
        out[1] = ry * sx * width;
        out[2] = rz * sx * width;
        out[4] = ux * sy * height;
        out[5] = uy * sy * height;
        out[6] = uz * sy * height;
        out[8] = bx * side;
        out[9] = by * side;
        out[10] = bz * side;
    }
    out[3] = 0;
    out[7] = 0;
    out[11] = 0;
    out[15] = 1;
    // The quad is centered: move the anchor to the position of the object
    const ax = 0.5 - object.anchor.x;
    const ay = object.anchor.y - 0.5;
    for (let i = 0; i < 3; i++) out[12 + i] = world[12 + i] + out[i] * ax + out[4 + i] * ay;
}
