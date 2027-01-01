import type { BrioTexture, TextureWrap } from "../../assets/BrioTexture";

/** How a GPU backend samples an image, with the shorthands of `BrioTexture` resolved. @internal */
export interface TextureSampling {
    /** Whether magnified texels are interpolated. */
    magLinear: boolean;
    /** Whether minified texels are interpolated. */
    minLinear: boolean;
    /** Whether the image has smaller copies for minification. */
    mipmaps: boolean;
    /** Whether slanted surfaces may take more samples: only where everything is interpolated. */
    anisotropic: boolean;
    wrapU: TextureWrap;
    wrapV: TextureWrap;
}

/**
 * The sampling of `texture`: `minFilter`, `magFilter`, `wrapU` and `wrapV` where set, and otherwise `filter` and `wrap`.
 * Mipmaps are on for smooth minification unless the texture says so: they blur pixel art.
 *
 * @internal
 */
export function textureSampling(texture: BrioTexture): TextureSampling {
    const minLinear = (texture.minFilter ?? texture.filter) !== "nearest";
    const magLinear = (texture.magFilter ?? texture.filter) !== "nearest";
    const mipmaps = texture.mipmaps ?? minLinear;
    return {
        magLinear,
        minLinear,
        mipmaps,
        anisotropic: mipmaps && minLinear && magLinear,
        wrapU: texture.wrapU ?? texture.wrap,
        wrapV: texture.wrapV ?? texture.wrap,
    };
}
