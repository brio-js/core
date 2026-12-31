import { BrioConsole } from "../debugging/BrioConsole";
import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";
import type { LayerView } from "../cameras/layerView";
import type { BrioRandom } from "../math/BrioRandom";
import type { Vec2 } from "../math/vec2";
import { BrioObject2D } from "../objects/BrioObject2D";
import { applyParentFrame } from "../objects/objectFrame";
import { selfDrawnObjects, type SelfDrawn2D, type SpritesById } from "../objects/SelfDrawn2D";
import { parseCanvasColor } from "../rendering/color";
import type { SpriteDraw } from "../rendering/contracts/RenderBackend";
import { Affine2D } from "../rendering/gpu/Affine2D";
import { NO_TINT, tintedImage } from "../rendering/tintedImages";

/** One value, or the two ends of a range from which each particle takes its own. */
export type ParticleRange = number | readonly [min: number, max: number];

/** Where particles are born, around the position of the emitter. */
export type ParticleShape2D =
    | { readonly type: "point" }
    /** Anywhere in a circle, or on its edge only. */
    | { readonly type: "circle"; readonly radius: number; readonly edge?: boolean }
    /** Anywhere in a rectangle centered on the emitter. */
    | { readonly type: "box"; readonly width: number; readonly height: number };

/** Particles born at once at a moment of the emitter's cycle. */
export interface ParticleBurst {
    /** Seconds after the start of the cycle. */
    readonly time: number;
    /** Number of particles. */
    readonly count: number;
}

/** Options of `BrioParticleEmitter2D`. */
export interface BrioParticleEmitter2DOptions {
    /** Name of the sprite each particle shows, or several that it goes through over its life. */
    sprite: string | readonly string[];
    /** Most particles alive at once (defaults to `256`). While it is full, no particle is born. */
    capacity?: number;
    /** Particles born per second (defaults to `0`: only bursts). */
    rate?: number;
    /** Bursts of each cycle. */
    bursts?: readonly ParticleBurst[];
    /** Seconds of a cycle; the emitter then starts again (`loop`) or stops (defaults to `Infinity`). */
    duration?: number;
    /** Whether the cycle repeats (defaults to `true`). */
    loop?: boolean;
    /** Whether the emitter starts on its own (defaults to `true`); otherwise call `play()` or `emit()`. */
    autoPlay?: boolean;
    /** Seconds a particle lives (defaults to `1`). */
    lifetime?: ParticleRange;
    /** Speed at birth in pixels per second (defaults to `0`). */
    speed?: ParticleRange;
    /** Direction of the speed in radians: `0` is right and `Math.PI / 2` is down (defaults to `-Math.PI / 2`, up). */
    direction?: number;
    /** Angle in radians the directions spread over, around `direction` (defaults to `Math.PI * 2`, everywhere). */
    spread?: number;
    /** Acceleration in pixels per second squared (none by default). */
    gravity?: Vec2;
    /** How fast particles lose their speed: at `1`, about 63% in one second (defaults to `0`). */
    drag?: number;
    /** Width of a particle in pixels; the height keeps the shape of the image (defaults to `16`). */
    size?: ParticleRange;
    /** Factors of the size over the life of a particle, evenly spaced from birth to death (defaults to `[1]`). */
    sizeOverLife?: readonly number[];
    /** Colors the image is multiplied with over the life (hex or `rgb()`; defaults to white). */
    colorOverLife?: readonly string[];
    /** Opacities over the life (defaults to `[1]`; `[1, 0]` fades out). */
    opacityOverLife?: readonly number[];
    /** Rotation at birth in radians (defaults to `0`). */
    rotation?: ParticleRange;
    /** Turning speed in radians per second (defaults to `0`). */
    spin?: ParticleRange;
    /**
     * `"world"` (default): particles stay where they were born when the emitter moves, like smoke. `"local"`: they move,
     * turn and scale with it.
     */
    space?: "world" | "local";
    /** `"normal"` (default), or `"additive"` for fire, sparks and light. */
    blend?: "normal" | "additive";
    /** Where particles are born (defaults to the position of the emitter). */
    shape?: ParticleShape2D;
    /** Seed of the emitter's random numbers (taken from `game.random` by default). */
    seed?: number;
    /** Drawing order inside the layer (`transform.depth`, defaults to `1`). */
    depth?: number;
}

/** Points of the tables that hold the values over life. */
const LIFE_STEPS = 64;
/** Steps the colors over life are rounded to on the 2D canvas. */
const CANVAS_TINTS = 8;
/** Most particles of one emitter drawn on the 2D canvas. */
const CANVAS_LIMIT = 1000;

// Random properties of a particle, and the two numbers that choose its place in the shape
const LIFE = 0;
const SPEED = 1;
const SIZE = 2;
const TURN = 3;
const SPIN = 4;
const ANGLE = 5;
const PLACE_A = 6;
const PLACE_B = 7;
/** Random numbers of the particle being born, in `[0, 1)`. */
const rolled = new Float64Array(8);

// Slots of the clock of an emitter
/** Seconds since the start of the cycle. */
const NOW = 0;
/** Particles due and not born yet (a fraction). */
const DUE = 1;
/** Seconds ago that the particle being born was due. */
const LATE = 2;

/** Fills `rolled` and advances the generator (mulberry32). */
function roll(state: Uint32Array): void {
    for (let i = 0; i < rolled.length; i++) {
        state[0] += 0x6d2b79f5;
        let t = state[0] | 0;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        rolled[i] = ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    }
}

function ends(range: ParticleRange | undefined, fallback: number): [low: number, high: number] {
    if (range === undefined) return [fallback, fallback];
    return typeof range === "number" ? [range, range] : [range[0], range[1]];
}

const frame = new Affine2D();
const imageFrame = new Affine2D();
let warnedLimit = false;

/** Fills a table with `stops`, evenly spaced and joined by straight lines. */
function overLife(stops: readonly number[] | undefined): Float32Array {
    const table = new Float32Array(LIFE_STEPS + 1).fill(1);
    if (!stops || stops.length === 0) return table;
    for (let i = 0; i <= LIFE_STEPS; i++) {
        const at = (i / LIFE_STEPS) * (stops.length - 1);
        const low = Math.floor(at);
        const high = Math.min(stops.length - 1, low + 1);
        table[i] = stops[low] + (stops[high] - stops[low]) * (at - low);
    }
    return table;
}

/** Fills a table of `0xRRGGBB` with the colors of `stops`. */
function colorsOverLife(stops: readonly string[] | undefined): Uint32Array {
    const table = new Uint32Array(LIFE_STEPS + 1).fill(NO_TINT);
    if (!stops || stops.length === 0) return table;
    const colors = stops.map((stop) => {
        const color = parseCanvasColor(stop);
        if (!color) {
            throw new TypeError(
                `BrioParticleEmitter2D: '${stop}' is not a color. Use "#rrggbb", "#rgb" or "rgb(r, g, b)".`,
            );
        }
        return color;
    });
    const channels = [0, 1, 2].map((c) => overLife(colors.map((color) => color[c])));
    for (let i = 0; i <= LIFE_STEPS; i++) {
        table[i] =
            Math.round(channels[0][i]) * 65536 +
            Math.round(channels[1][i]) * 256 +
            Math.round(channels[2][i]);
    }
    return table;
}

/**
 * Emits many small images: smoke, sparks, rain, leaves. It is an object like any other, so it goes on a layer, follows a
 * `transform.parent`, and is destroyed and copied the same way; its particles are plain numbers in arrays of a fixed
 * size, so they allocate nothing.
 *
 * The random numbers of an emitter are its own, seeded by `game.random`, so a replay draws the same particles. They are
 * not part of snapshots and saves.
 *
 * On WebGPU and WebGL2 the particles share the draw calls of the sprites. The 2D canvas draws up to 1000 of each
 * emitter, with colors rounded to 8 steps.
 *
 * @example
 * ```ts
 * const smoke = new BrioParticleEmitter2D("smoke", {
 *     sprite: "spr_puff",
 *     rate: 20,
 *     lifetime: [1, 2],
 *     speed: [20, 40],
 *     spread: 0.6,
 *     sizeOverLife: [0.5, 2],
 *     opacityOverLife: [0.8, 0],
 * });
 * smoke.transform.position = { x: 200, y: 300 };
 * game.addObject(smoke);
 *
 * // An explosion: nothing until emit()
 * const sparks = new BrioParticleEmitter2D("sparks", { sprite: "spr_spark", speed: [80, 200], blend: "additive" });
 * sparks.emit(40);
 * ```
 */
export class BrioParticleEmitter2D extends BrioObject2D implements SelfDrawn2D {
    /** @internal */
    public readonly isLive: boolean = true;
    readonly #options: BrioParticleEmitter2DOptions;
    readonly #capacity: number;
    readonly #spriteIds: readonly number[];
    /** State of the emitter's own random numbers. */
    readonly #random = new Uint32Array(1);
    #seeded: boolean = false;

    // One array per property; the particles alive are the first `#count`, oldest first
    readonly #x: Float32Array;
    readonly #y: Float32Array;
    readonly #vx: Float32Array;
    readonly #vy: Float32Array;
    readonly #age: Float32Array;
    readonly #life: Float32Array;
    readonly #size: Float32Array;
    readonly #turn: Float32Array;
    readonly #spin: Float32Array;
    #count: number = 0;

    readonly #sizes: Float32Array;
    readonly #opacities: Float32Array;
    readonly #colors: Uint32Array;
    readonly #largest: number;
    readonly #tinted: boolean;

    #playing: boolean;
    /** `NOW`, `DUE` and `LATE`. */
    readonly #clock = new Float64Array(3);
    /** Lowest value and length of the range of each random property, by `LIFE` to `ANGLE`. */
    readonly #from: Float64Array;
    readonly #span: Float64Array;
    /** Asked for by `emit()` since the last frame. */
    #asked: number = 0;
    /** Half the diagonal of the image drawn, in widths; a generous guess until the first draw knows the image. */
    #reach: number = 4;
    /** World rectangle around the particles: left, top, right, bottom. */
    readonly #bounds = new Float64Array(4);

    /** Particles born per second. */
    public rate: number;

    /**
     * Creates an emitter.
     *
     * @param name Unique identifier of the object
     * @param options What the particles look like and how they move
     * @throws {TypeError} When a color of `colorOverLife` cannot be read
     */
    constructor(name: string, options: BrioParticleEmitter2DOptions) {
        const sprites = typeof options.sprite === "string" ? [options.sprite] : options.sprite;
        super(name, sprites[0] ?? "", options.depth ?? 1);
        selfDrawnObjects.any = true;
        // The game gives an object the size of its sprite: the emitter still turns around its own position
        this.transform.pivot = { x: 0, y: 0 };
        this.#options = options;
        this.#spriteIds = sprites.map((sprite) => BrioAssetIdTable.shared.intern(sprite));
        this.rate = options.rate ?? 0;
        this.#playing = options.autoPlay ?? true;
        this.#random[0] = options.seed ?? 0;
        this.#seeded = options.seed !== undefined;
        const capacity = Math.max(1, Math.floor(options.capacity ?? 256));
        this.#capacity = capacity;
        this.#x = new Float32Array(capacity);
        this.#y = new Float32Array(capacity);
        this.#vx = new Float32Array(capacity);
        this.#vy = new Float32Array(capacity);
        this.#age = new Float32Array(capacity);
        this.#life = new Float32Array(capacity);
        this.#size = new Float32Array(capacity);
        this.#turn = new Float32Array(capacity);
        this.#spin = new Float32Array(capacity);
        const { direction = -Math.PI / 2, spread = Math.PI * 2 } = options;
        const ranges: [low: number, high: number][] = [
            ends(options.lifetime, 1),
            ends(options.speed, 0),
            ends(options.size, 16),
            ends(options.rotation, 0),
            ends(options.spin, 0),
            [direction - spread / 2, direction + spread / 2],
        ];
        this.#from = Float64Array.from(ranges, ([low]) => low);
        this.#span = Float64Array.from(ranges, ([low, high]) => high - low);
        this.#sizes = overLife(options.sizeOverLife);
        this.#opacities = overLife(options.opacityOverLife);
        this.#colors = colorsOverLife(options.colorOverLife);
        this.#tinted = this.#colors.some((color) => color !== NO_TINT);
        this.#largest = Math.max(...this.#sizes);
    }

    /** Most particles alive at once. */
    public get capacity(): number {
        return this.#capacity;
    }

    /** Particles alive. */
    public get count(): number {
        return this.#count;
    }

    /** Whether the emitter is running its cycle. */
    public get isPlaying(): boolean {
        return this.#playing;
    }

    /** Whether something can still be seen: the emitter runs, or particles are alive. */
    public get isAlive(): boolean {
        return this.#playing || this.#count > 0 || this.#asked > 0;
    }

    /** Starts the cycle, from its beginning when it was stopped. */
    public play(): this {
        if (!this.#playing) {
            this.#playing = true;
            this.#clock.fill(0);
        }
        return this;
    }

    /**
     * Stops the births. The particles alive finish their lives, unless `clear` is set.
     *
     * @param clear Whether to remove the particles alive too
     */
    public stop(clear: boolean = false): this {
        this.#playing = false;
        this.#asked = 0;
        if (clear) this.#count = 0;
        return this;
    }

    /**
     * Gives birth to `count` particles in the next frame, whether the cycle runs or not.
     *
     * @param count Number of particles
     */
    public emit(count: number): this {
        this.#asked += Math.max(0, Math.floor(count));
        return this;
    }

    /** @internal */
    public override get selfDrawn(): SelfDrawn2D {
        return this;
    }

    /** @internal */
    public advance(step: ArrayLike<number>, random: BrioRandom): void {
        const deltaTime = step[0];
        if (!this.#seeded) {
            this.#seeded = true;
            this.#random[0] = random.nextUint32();
        }
        if (this.#count > 0) this.#move(step);
        const asked = this.#asked;
        if (asked > 0 || (this.#playing && deltaTime > 0)) {
            frame.set(1, 0, 0, 1, 0, 0);
            if (this.#options.space !== "local") applyParentFrame(frame, this.transform);
            this.#clock[LATE] = 0;
            for (let i = 0; i < asked; i++) this.#spawn();
            this.#asked = 0;
            if (this.#playing) this.#runCycle(step);
        }
        this.#measure();
    }

    /** Ages and moves the particles, and closes the gaps of those that died without changing the order. */
    #move(step: ArrayLike<number>): void {
        const dt = step[0];
        const { gravity, drag = 0 } = this.#options;
        const gx = (gravity?.x ?? 0) * dt;
        const gy = (gravity?.y ?? 0) * dt;
        const kept = drag > 0 ? Math.exp(-drag * dt) : 1;
        const x = this.#x;
        const y = this.#y;
        const vx = this.#vx;
        const vy = this.#vy;
        const age = this.#age;
        const life = this.#life;
        const size = this.#size;
        const turn = this.#turn;
        const spin = this.#spin;
        let to = 0;
        for (let i = 0; i < this.#count; i++) {
            const now = age[i] + dt;
            if (now >= life[i]) continue;
            const nvx = (vx[i] + gx) * kept;
            const nvy = (vy[i] + gy) * kept;
            age[to] = now;
            vx[to] = nvx;
            vy[to] = nvy;
            x[to] = x[i] + nvx * dt;
            y[to] = y[i] + nvy * dt;
            turn[to] = turn[i] + spin[i] * dt;
            if (to !== i) {
                life[to] = life[i];
                size[to] = size[i];
                spin[to] = spin[i];
            }
            to++;
        }
        this.#count = to;
    }

    /** Gives birth to the particles of the next `elapsed[0]` seconds of the cycle. */
    #runCycle(elapsed: ArrayLike<number>): void {
        const { duration = Infinity, loop = true, bursts } = this.#options;
        const clock = this.#clock;
        const rate = this.rate;
        let left = elapsed[0];
        // A cycle can end, and start again, inside a frame
        while (left > 0 && this.#playing) {
            const from = clock[NOW];
            const step = Math.min(left, duration - from);
            const to = from + step;
            left -= step;
            if (bursts) {
                for (let b = 0; b < bursts.length; b++) {
                    const { time, count } = bursts[b];
                    if (time < from || time >= to) continue;
                    clock[LATE] = to - time + left;
                    for (let i = 0; i < count; i++) this.#spawn();
                }
            }
            if (rate > 0) {
                clock[DUE] += rate * step;
                // Each is as old as the time since it was due, so a fast stream has no gaps between frames
                while (clock[DUE] >= 1) {
                    clock[DUE] -= 1;
                    clock[LATE] = clock[DUE] / rate + left;
                    this.#spawn();
                }
            }
            clock[NOW] = to;
            if (to < duration) continue;
            clock[NOW] = 0;
            if (!loop || !(duration > 0)) this.#playing = false;
        }
    }

    /**
     * Adds one particle that was born `#clock[LATE]` seconds ago; `frame` holds the emitter's place for `"world"`
     * space. The numbers go through arrays: a double that crosses a call would be an allocation.
     */
    #spawn(): void {
        const i = this.#count;
        if (i >= this.#capacity) return;
        // Every particle takes the same count of random numbers, so changing one option leaves the others alone
        roll(this.#random);
        const from = this.#from;
        const span = this.#span;
        const late = this.#clock[LATE];
        const life = from[LIFE] + span[LIFE] * rolled[LIFE];
        if (life <= late) return;
        const angle = from[ANGLE] + span[ANGLE] * rolled[ANGLE];
        const speed = from[SPEED] + span[SPEED] * rolled[SPEED];
        const spin = from[SPIN] + span[SPIN] * rolled[SPIN];
        let x = 0;
        let y = 0;
        const shape = this.#options.shape;
        if (shape?.type === "box") {
            x = (rolled[PLACE_A] - 0.5) * shape.width;
            y = (rolled[PLACE_B] - 0.5) * shape.height;
        } else if (shape?.type === "circle") {
            const around = rolled[PLACE_A] * Math.PI * 2;
            const reach = shape.radius * (shape.edge ? 1 : Math.sqrt(rolled[PLACE_B]));
            x = Math.cos(around) * reach;
            y = Math.sin(around) * reach;
        }
        const m = frame;
        const dx = Math.cos(angle) * speed;
        const dy = Math.sin(angle) * speed;
        const vx = m.a * dx + m.c * dy;
        const vy = m.b * dx + m.d * dy;
        this.#x[i] = m.a * x + m.c * y + m.e + vx * late;
        this.#y[i] = m.b * x + m.d * y + m.f + vy * late;
        this.#vx[i] = vx;
        this.#vy[i] = vy;
        this.#age[i] = late;
        this.#life[i] = life;
        this.#size[i] = (from[SIZE] + span[SIZE] * rolled[SIZE]) * Math.sqrt(m.a * m.a + m.b * m.b);
        this.#turn[i] = from[TURN] + span[TURN] * rolled[TURN] + Math.atan2(m.b, m.a) + spin * late;
        this.#spin[i] = spin;
        this.#count = i + 1;
    }

    /** Computes the world rectangle around the particles, for culling. */
    #measure(): void {
        const bounds = this.#bounds;
        let left = Infinity;
        let top = Infinity;
        let right = -Infinity;
        let bottom = -Infinity;
        const largest = this.#largest * this.#reach;
        for (let i = 0; i < this.#count; i++) {
            const x = this.#x[i];
            const y = this.#y[i];
            const reach = this.#size[i] * largest;
            if (x - reach < left) left = x - reach;
            if (x + reach > right) right = x + reach;
            if (y - reach < top) top = y - reach;
            if (y + reach > bottom) bottom = y + reach;
        }
        if (this.#count > 0 && this.#options.space === "local") {
            const m = frame.set(1, 0, 0, 1, 0, 0);
            applyParentFrame(m, this.transform);
            const x = (left + right) * 0.5;
            const y = (top + bottom) * 0.5;
            const w = (right - left) * 0.5;
            const h = (bottom - top) * 0.5;
            const cx = m.a * x + m.c * y + m.e;
            const cy = m.b * x + m.d * y + m.f;
            const rx = Math.abs(m.a) * w + Math.abs(m.c) * h;
            const ry = Math.abs(m.b) * w + Math.abs(m.d) * h;
            left = cx - rx;
            right = cx + rx;
            top = cy - ry;
            bottom = cy + ry;
        }
        bounds[0] = left;
        bounds[1] = top;
        bounds[2] = right;
        bounds[3] = bottom;
    }

    /** @internal */
    public isVisibleIn(view: Readonly<LayerView>): boolean {
        const transform = this.transform;
        if (this.#count === 0 || !transform.visibility || transform.opacity <= 0) return false;
        const b = this.#bounds;
        return b[0] <= view.right && b[2] >= view.left && b[1] <= view.bottom && b[3] >= view.top;
    }

    /** @internal */
    public queue(
        queue: (draw: Readonly<SpriteDraw>) => boolean,
        matrix: Affine2D,
        draw: SpriteDraw,
        sprites: SpritesById,
    ): number {
        if (this.#options.space === "local") applyParentFrame(matrix, this.transform);
        const m = matrix;
        const opacity = this.transform.opacity;
        const ids = this.#spriteIds;
        draw.material = undefined;
        draw.additive = this.#options.blend === "additive";
        draw.version = -1;
        let shown = -1;
        let ratio = 1;
        let reach = 0;
        let queued = 0;
        let accepted = true;
        for (let i = 0; i < this.#count; i++) {
            const life = this.#age[i] / this.#life[i];
            const index = Math.min(ids.length - 1, Math.floor(life * ids.length));
            if (index !== shown) {
                shown = index;
                const sprite = sprites.byId(ids[index]);
                const source = sprite?.sourceRect;
                const image = sprite?.element;
                draw.image = image;
                draw.sx = source?.x ?? 0;
                draw.sy = source?.y ?? 0;
                draw.sw = source?.width ?? 0;
                draw.sh = source?.height ?? 0;
                ratio = source
                    ? source.height / source.width
                    : image && image.naturalWidth > 0
                      ? image.naturalHeight / image.naturalWidth
                      : 1;
                reach = Math.max(reach, Math.sqrt(1 + ratio * ratio) * 0.5);
            }
            const step = Math.round(life * LIFE_STEPS);
            const alpha = this.#opacities[step] * opacity;
            if (alpha <= 0) continue;
            const width = this.#size[i] * this.#sizes[step];
            const height = width * ratio;
            const turn = this.#turn[i];
            const cos = turn === 0 ? 1 : Math.cos(turn);
            const sin = turn === 0 ? 0 : Math.sin(turn);
            // Edges of the image in canvas pixels
            const ux = (m.a * cos + m.c * sin) * width;
            const uy = (m.b * cos + m.d * sin) * width;
            const vx = (m.c * cos - m.a * sin) * height;
            const vy = (m.d * cos - m.b * sin) * height;
            const x = this.#x[i];
            const y = this.#y[i];
            draw.x = m.a * x + m.c * y + m.e - (ux + vx) * 0.5;
            draw.y = m.b * x + m.d * y + m.f - (uy + vy) * 0.5;
            draw.ux = ux;
            draw.uy = uy;
            draw.vx = vx;
            draw.vy = vy;
            draw.opacity = alpha;
            draw.tint = this.#colors[step];
            if (!queue(draw)) {
                accepted = false;
                break;
            }
            queued++;
        }
        if (reach > 0) this.#reach = reach;
        // The record is shared with the sprites
        draw.additive = false;
        draw.tint = NO_TINT;
        // Only the first image can be refused (too large for the GPU) without a part of the particles queued already
        return accepted || queued > 0 ? queued : -1;
    }

    /** @internal */
    public drawOn(
        ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
        sprites: SpritesById,
    ): void {
        const count = this.#count;
        if (count > CANVAS_LIMIT && !warnedLimit) {
            warnedLimit = true;
            BrioConsole.report(
                "warn",
                `BrioParticleEmitter2D: the 2D canvas draws ${CANVAS_LIMIT} particles of an emitter at most; '${this.name}' has ${count}.`,
            );
        }
        ctx.save();
        if (this.#options.space === "local") applyParentFrame(ctx, this.transform);
        if (this.#options.blend === "additive") ctx.globalCompositeOperation = "lighter";
        const opacity = this.transform.opacity;
        const ids = this.#spriteIds;
        // The newest ones, when there are too many
        for (let i = Math.max(0, count - CANVAS_LIMIT); i < count; i++) {
            const life = this.#age[i] / this.#life[i];
            const id = ids[Math.min(ids.length - 1, Math.floor(life * ids.length))];
            const sprite = sprites.byId(id);
            const element = sprite?.element;
            if (!sprite || !element || !element.complete || !(element.naturalWidth > 0)) continue;
            const step = Math.round(life * LIFE_STEPS);
            const alpha = this.#opacities[step] * opacity;
            if (alpha <= 0) continue;
            const source = sprite.sourceRect;
            const sw = source?.width ?? element.naturalWidth;
            const sh = source?.height ?? element.naturalHeight;
            const width = this.#size[i] * this.#sizes[step];
            const height = (width * sh) / sw;
            const tint = this.#tinted ? tintedImage(sprite, this.#canvasTint(life)) : undefined;
            const turn = this.#turn[i];
            const cos = Math.cos(turn);
            const sin = Math.sin(turn);
            const m = imageFrame.set(cos, sin, -sin, cos, this.#x[i], this.#y[i]);
            ctx.save();
            ctx.transform(m.a, m.b, m.c, m.d, m.e, m.f);
            ctx.globalAlpha = Math.min(1, alpha);
            if (tint) ctx.drawImage(tint, -width / 2, -height / 2, width, height);
            else {
                ctx.drawImage(
                    element,
                    source?.x ?? 0,
                    source?.y ?? 0,
                    sw,
                    sh,
                    -width / 2,
                    -height / 2,
                    width,
                    height,
                );
            }
            ctx.restore();
        }
        ctx.restore();
    }

    /** Color of `life` rounded to `CANVAS_TINTS` steps, so few copies of the image are made. */
    #canvasTint(life: number): number {
        const step = Math.min(CANVAS_TINTS - 1, Math.floor(life * CANVAS_TINTS));
        return this.#colors[Math.round(((step + 0.5) / CANVAS_TINTS) * LIFE_STEPS)];
    }

    protected override createCopy(name: string): BrioObject2D {
        const copy = new BrioParticleEmitter2D(name, {
            ...this.#options,
            depth: this.transform.depth,
        });
        copy.rate = this.rate;
        return copy;
    }
}
