import { textureSampling } from "../../rendering/gpu/TextureSampling";
import type { BrioTexture, TextureWrap } from "../BrioTexture";

/** glTF `samplers[i]`: the numbers of WebGL for the filters and the wrap modes. */
export interface GLTFSampler {
    /** Sampling of an image drawn larger than it is: `9728` (nearest) or `9729` (linear). */
    magFilter?: number;
    /** Sampling of an image drawn smaller than it is: `9728`, `9729`, or `9984` to `9987` with mipmaps. */
    minFilter?: number;
    /** Wrapping along U: `10497` (repeat, the default), `33071` (clamp) or `33648` (mirror). */
    wrapS?: number;
    /** Wrapping along V. */
    wrapT?: number;
}

const WRAPS = new Map<number | undefined, TextureWrap>([
    [33071, "clamp"],
    [33648, "mirror"],
]);
const WRAP_NUMBERS: Readonly<Record<TextureWrap, number>> = {
    repeat: 10497,
    clamp: 33071,
    mirror: 33648,
};

/** Makes `texture` sample as `sampler` says; what it leaves out keeps the defaults of the engine. @internal */
export function applyGLTFSampler(texture: BrioTexture, sampler: GLTFSampler | undefined): void {
    if (!sampler) return;
    const { magFilter, minFilter, wrapS, wrapT } = sampler;
    const wrapU = WRAPS.get(wrapS) ?? "repeat";
    const wrapV = WRAPS.get(wrapT) ?? "repeat";
    texture.wrap = wrapU;
    if (wrapV !== wrapU) texture.wrapV = wrapV;
    if (magFilter === 9728) texture.magFilter = "nearest";
    if (minFilter === 9728 || minFilter === 9984 || minFilter === 9986) {
        texture.minFilter = "nearest";
        if (minFilter !== 9728) texture.mipmaps = true;
    } else if (minFilter === 9729) texture.mipmaps = false;
    // Both are nearest: what code reads as pixel art
    if (texture.magFilter && texture.minFilter) {
        texture.filter = "nearest";
        texture.magFilter = texture.minFilter = undefined;
    }
}

/** The glTF sampler of `texture`. @internal */
export function gltfSamplerOf(texture: BrioTexture): GLTFSampler {
    const { magLinear, minLinear, mipmaps, wrapU, wrapV } = textureSampling(texture);
    const levelled = minLinear ? 9987 : 9986;
    const single = minLinear ? 9729 : 9728;
    return {
        magFilter: magLinear ? 9729 : 9728,
        minFilter: mipmaps ? levelled : single,
        wrapS: WRAP_NUMBERS[wrapU],
        wrapT: WRAP_NUMBERS[wrapV],
    };
}
