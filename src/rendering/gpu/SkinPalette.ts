import { SKIN_FLOATS, type SubmittedSkin } from "./RenderSubmission";

/** Joints per row of the bone texture. @internal */
export const BONES_PER_ROW = 64;
/** Texels per joint: the three rows of an affine matrix. @internal */
export const BONE_TEXELS = SKIN_FLOATS / 4;
/** Floats per row of the bone texture. @internal */
export const BONE_ROW_FLOATS = BONES_PER_ROW * SKIN_FLOATS;

/** Most rows of the bone texture: the smallest texture size limit a WebGL2 or WebGPU device may have. */
const MAX_ROWS = 2048;

/** Place of one skin in the palette during a pass. */
interface SkinSlot {
    /** Pass the slot was assigned in. */
    pass: number;
    /** First joint matrix. */
    base: number;
}

/**
 * The joint matrices of every skin drawn in a pass, laid out as the rows of an RGBA32F texture (`BONES_PER_ROW` joints
 * per row) in the order the skins were first queued. It holds no graphics API state: a GPU backend copies the rows
 * from `dirtyFrom` to `dirtyTo`, which leaves out what the texture already holds from the previous pass.
 *
 * @internal
 */
export class SkinPalette {
    /** Joint matrices, `rows` whole rows. Read it again after `assign()`: growing replaces the array. */
    public data: Float32Array = new Float32Array(0);
    readonly #onFull: (joints: number) => void;
    #reportedFull: boolean = false;
    readonly #slots = new WeakMap<SubmittedSkin, SkinSlot>();
    #pass: number = 1;
    /** Joints and skins placed in this pass. */
    #joints: number = 0;
    #skins: number = 0;
    /** The skins last written into `data`, in order; the first `#known` entries still describe it. */
    readonly #owners: { id: number; version: number; base: number; count: number }[] = [];
    #known: number = 0;
    /** Joints written since the last upload. */
    #dirtyFrom: number = Infinity;
    #dirtyTo: number = 0;

    /** @param onFull Called once, with the most joints that fit, when a pass needs more */
    public constructor(onFull: (joints: number) => void) {
        this.#onFull = onFull;
    }

    /** Rows of the texture that holds `data`. */
    public get rows(): number {
        return this.data.length / BONE_ROW_FLOATS;
    }

    /** Whether the current pass draws a skin. */
    public get used(): boolean {
        return this.#joints > 0;
    }

    /** First row to copy into the texture. */
    public get dirtyFrom(): number {
        return Math.floor(this.#dirtyFrom / BONES_PER_ROW);
    }

    /** Row after the last one to copy; not above `dirtyFrom` when the texture is up to date. */
    public get dirtyTo(): number {
        return this.#dirtyTo > this.#dirtyFrom ? Math.ceil(this.#dirtyTo / BONES_PER_ROW) : 0;
    }

    /**
     * Gives `skin` its place in the pass (once, however many meshes share it) and copies its matrices when that place
     * holds something else.
     *
     * @param skin Joint matrices of a draw
     * @returns Its first joint matrix, `-1` when the texture is full
     */
    public assign(skin: SubmittedSkin): number {
        let slot = this.#slots.get(skin);
        if (!slot) this.#slots.set(skin, (slot = { pass: 0, base: 0 }));
        if (slot.pass === this.#pass) return slot.base;
        const base = this.#joints;
        const end = base + skin.count;
        if (end * SKIN_FLOATS > this.data.length && !this.#grow(end)) return -1;
        slot.pass = this.#pass;
        slot.base = base;
        this.#joints = end;
        const index = this.#skins++;
        let owner = this.#owners[index];
        if (owner === undefined) {
            owner = { id: 0, version: 0, base: 0, count: 0 };
            this.#owners.push(owner);
        }
        const samePlace = index < this.#known && owner.base === base && owner.count === skin.count;
        if (!samePlace || owner.id !== skin.id || owner.version !== skin.version) {
            // Skins after one that moved or changed length are written again
            if (!samePlace) this.#known = index + 1;
            owner.id = skin.id;
            owner.version = skin.version;
            owner.base = base;
            owner.count = skin.count;
            this.data.set(skin.matrices, base * SKIN_FLOATS);
            if (base < this.#dirtyFrom) this.#dirtyFrom = base;
            if (end > this.#dirtyTo) this.#dirtyTo = end;
        }
        return base;
    }

    /** Makes room for `joints` joint matrices; `false` when no device could hold them. */
    #grow(joints: number): boolean {
        const needed = Math.ceil(joints / BONES_PER_ROW);
        if (needed > MAX_ROWS) {
            if (!this.#reportedFull) {
                this.#reportedFull = true;
                this.#onFull(MAX_ROWS * BONES_PER_ROW);
            }
            return false;
        }
        const rows = Math.min(MAX_ROWS, Math.max(4, needed, this.rows * 2));
        const data = new Float32Array(rows * BONE_ROW_FLOATS);
        data.set(this.data);
        this.data = data;
        return true;
    }

    /** Marks every row in use for copying: the texture is a new one and holds nothing yet. */
    public invalidate(): void {
        this.#dirtyFrom = 0;
        this.#dirtyTo = Math.max(this.#joints, this.#dirtyTo);
    }

    /** Records that the dirty rows were copied. */
    public uploaded(): void {
        this.#dirtyFrom = Infinity;
        this.#dirtyTo = 0;
    }

    /** Frees the places of the pass. The matrices stay, so a skin that did not move is not copied again. */
    public reset(): void {
        if (this.#skins === 0) return;
        this.#joints = 0;
        this.#skins = 0;
        this.#pass++;
    }
}
