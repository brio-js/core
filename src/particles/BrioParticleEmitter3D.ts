import type { BrioSprite } from "../assets/BrioSprite";
import type { TextureFilter } from "../assets/BrioTexture";
import { BrioConsole } from "../debugging/BrioConsole";
import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";
import type { BrioRandom } from "../math/BrioRandom";
import type { Mat4, Vec3 } from "../math/index";
import { BrioObject3D } from "../objects/BrioObject3D";
import { selfDrawnObjects3D, type SelfDrawn3D } from "../objects/SelfDrawn3D";
import type { SpritesById } from "../objects/SelfDrawn2D";
import { srgbToLinear } from "../rendering/color";
import { INSTANCE_FLOATS, type SubmittedInstances } from "../rendering/gpu/RenderSubmission";
import { NO_TINT } from "../rendering/tintedImages";
import { CANVAS_LIMIT, canvasTint, drawCanvasParticle, warnCanvasLimit } from "./canvasParticles";
import { LATE, ParticleCycle, RATE } from "./ParticleCycle";
import {
    colorsOverLife,
    ends,
    LIFE_STEPS,
    overLife,
    roll,
    type ParticleBurst,
    type ParticleRange,
} from "./particleTables";

/** Where the particles of a 3D emitter are born, around its position and turned with it. */
export type ParticleShape3D =
    | { readonly type: "point" }
    /** Anywhere in a ball, or on its surface only. */
    | { readonly type: "sphere"; readonly radius: number; readonly edge?: boolean }
    /** Anywhere in a box centered on the emitter. */
    | {
          readonly type: "box";
          readonly width: number;
          readonly height: number;
          readonly depth: number;
      }
    /** Anywhere in a disc that faces `direction`, or on its rim only. */
    | { readonly type: "circle"; readonly radius: number; readonly edge?: boolean }
    /**
     * A disc that faces `direction` and widens: particles leave straight from its middle, and `angle / 2` radians
     * outward from its rim. Good for flames, fountains and exhausts.
     */
    | { readonly type: "cone"; readonly radius: number; readonly angle: number };

/** Options of `BrioParticleEmitter3D`. */
export interface BrioParticleEmitter3DOptions {
    /**
     * Name of the sprite each particle shows, or several that it goes through over its life. Several must be parts of
     * one image, like the cells of a `BrioSpriteSheet`.
     */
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
    /** Speed at birth in units per second (defaults to `0`). */
    speed?: ParticleRange;
    /** Direction of the speed, turned with the emitter (defaults to up, `{ x: 0, y: 1, z: 0 }`). */
    direction?: Vec3;
    /**
     * Angle in radians of the cone of directions around `direction` (defaults to `Math.PI * 2`, everywhere, and to `0`
     * for the shape `"cone"`, which has directions of its own).
     */
    spread?: number;
    /** Acceleration in units per second squared (none by default). */
    gravity?: Vec3;
    /** How fast particles lose their speed: at `1`, about 63% in one second (defaults to `0`). */
    drag?: number;
    /** Width of a particle in units; the height keeps the shape of the image (defaults to `0.25`). */
    size?: ParticleRange;
    /** Factors of the size over the life of a particle, evenly spaced from birth to death (defaults to `[1]`). */
    sizeOverLife?: readonly number[];
    /** Colors the image is multiplied with over the life (hex or `rgb()`; defaults to white). */
    colorOverLife?: readonly string[];
    /** Opacities over the life (defaults to `[1]`; `[1, 0]` fades out). */
    opacityOverLife?: readonly number[];
    /** Rotation at birth in radians, counterclockwise as the camera sees it (defaults to `0`). */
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
    shape?: ParticleShape3D;
    /** Sampling of the image: `"linear"` (default) or `"nearest"` for pixel art. */
    filter?: TextureFilter;
    /** Seed of the emitter's random numbers (taken from `game.random` by default). */
    seed?: number;
}

// Random properties of a particle, then the numbers that choose its direction and its place in the shape
const LIFE = 0;
const SPEED = 1;
const SIZE = 2;
const TURN = 3;
const SPIN = 4;
const TILT = 5;
const AROUND = 6;
const PLACE_A = 7;
const PLACE_B = 8;
const PLACE_C = 9;
/** Random numbers of the particle being born, in `[0, 1)`. */
const rolled = new Float64Array(10);

const IDENTITY: Mat4 = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);

/** Instances rewritten in place. */
type ParticleRecords = { -readonly [K in keyof SubmittedInstances]: SubmittedInstances[K] };

/** Two directions at right angles to `direction`, after it: nine numbers, all of length one. */
function basisAround(direction: Vec3): Float64Array {
    const length = Math.hypot(direction.x, direction.y, direction.z);
    const [x, y, z] =
        length > 0 ? [direction.x / length, direction.y / length, direction.z / length] : [0, 1, 0];
    // Any axis that is not the direction itself gives a side
    const [ax, az] = Math.abs(x) < 0.9 ? [1, 0] : [0, 1];
    const sx = -az * y;
    const sy = az * x - ax * z;
    const sz = ax * y;
    const size = Math.hypot(sx, sy, sz);
    const [tx, ty, tz] = [sx / size, sy / size, sz / size];
    return Float64Array.of(x, y, z, tx, ty, tz, y * tz - z * ty, z * tx - x * tz, x * ty - y * tx);
}

/**
 * Emits many small images in the 3D world: smoke, fire, sparks, dust, snow. Every particle faces the camera. The emitter
 * is a 3D object like any other: it has a parent, a scene and render layers, and `animator.attach(emitter, "Hand.R")`
 * puts it on a bone.
 *
 * The particles take no light. They are hidden behind solid objects and drawn after them; one emitter is sorted against
 * the other transparent objects as a whole, and inside it the newest particles are on top.
 *
 * The random numbers of an emitter are its own, seeded by `game.random`, so a replay draws the same particles. They are
 * not part of snapshots and saves. The 2D canvas backend draws the newest 1000 of each emitter over the 3D objects.
 *
 * @example
 * ```ts
 * const fire = new BrioParticleEmitter3D("fire", {
 *     sprite: "spr_flame",
 *     rate: 40,
 *     lifetime: [0.4, 0.9],
 *     speed: [1, 2],
 *     shape: { type: "cone", radius: 0.3, angle: 0.4 },
 *     sizeOverLife: [1, 0.2],
 *     colorOverLife: ["#ffd27a", "#ff5a1f", "#5a1010"],
 *     blend: "additive",
 * });
 * fire.transform.position = { x: 0, y: 0.5, z: -3 };
 * game.addObject(fire);
 * ```
 */
export class BrioParticleEmitter3D extends BrioObject3D implements SelfDrawn3D {
    /** Sampling of the image. */
    public readonly filter: TextureFilter;
    /** @internal */
    public readonly sphere: Float64Array = new Float64Array(4);
    /** @internal */
    public readonly center: Mat4 = new Float32Array(IDENTITY);
    readonly #options: BrioParticleEmitter3DOptions;
    readonly #capacity: number;
    readonly #spriteIds: readonly number[];
    /** State of the emitter's own random numbers. */
    readonly #random = new Uint32Array(1);
    #seeded: boolean = false;

    // One array per property (three numbers per particle for the first two); the particles alive are the first
    // `#count`, oldest first
    readonly #position: Float32Array;
    readonly #velocity: Float32Array;
    readonly #age: Float32Array;
    readonly #life: Float32Array;
    readonly #size: Float32Array;
    readonly #turn: Float32Array;
    readonly #spin: Float32Array;
    #count: number = 0;

    readonly #sizes: Float32Array;
    readonly #opacities: Float32Array;
    readonly #colors: Uint32Array;
    /** `#colors` as linear red, green and blue. */
    readonly #linear: Float32Array;
    readonly #tinted: boolean;

    readonly #cycle: ParticleCycle;
    /** Lowest value and length of the range of each random property, by `LIFE` to `SPIN`. */
    readonly #from: Float64Array;
    readonly #span: Float64Array;
    /** `direction` and two directions at right angles to it. */
    readonly #basis: Float64Array;
    /** `1 - cos` of half the spread. */
    readonly #tilt: number;

    #records: ParticleRecords | undefined;
    /** Whether the particles changed since `#records` was written. */
    #changed: boolean = true;
    /** World matrix that `#records` was written with (local space only). */
    readonly #written = new Float32Array(16);
    #warnedImages: boolean = false;

    /** Particles born per second. */
    public rate: number;

    /**
     * Creates an emitter.
     *
     * @param name Unique identifier of the object
     * @param options What the particles look like and how they move
     * @throws {TypeError} When a color of `colorOverLife` cannot be read
     */
    constructor(name: string, options: BrioParticleEmitter3DOptions) {
        super(name);
        selfDrawnObjects3D.any = true;
        this.#options = options;
        this.filter = options.filter ?? "linear";
        const sprites = typeof options.sprite === "string" ? [options.sprite] : options.sprite;
        this.#spriteIds = sprites.map((sprite) => BrioAssetIdTable.shared.intern(sprite));
        this.rate = options.rate ?? 0;
        this.#cycle = new ParticleCycle(options, () => this.#spawn());
        this.#random[0] = options.seed ?? 0;
        this.#seeded = options.seed !== undefined;
        const capacity = Math.max(1, Math.floor(options.capacity ?? 256));
        this.#capacity = capacity;
        this.#position = new Float32Array(capacity * 3);
        this.#velocity = new Float32Array(capacity * 3);
        this.#age = new Float32Array(capacity);
        this.#life = new Float32Array(capacity);
        this.#size = new Float32Array(capacity);
        this.#turn = new Float32Array(capacity);
        this.#spin = new Float32Array(capacity);
        const ranges: [low: number, high: number][] = [
            ends(options.lifetime, 1),
            ends(options.speed, 0),
            ends(options.size, 0.25),
            ends(options.rotation, 0),
            ends(options.spin, 0),
        ];
        this.#from = Float64Array.from(ranges, ([low]) => low);
        this.#span = Float64Array.from(ranges, ([low, high]) => high - low);
        this.#basis = basisAround(options.direction ?? { x: 0, y: 1, z: 0 });
        const spread = options.spread ?? (options.shape?.type === "cone" ? 0 : Math.PI * 2);
        this.#tilt = 1 - Math.cos(Math.min(Math.PI, Math.abs(spread) / 2));
        this.#sizes = overLife(options.sizeOverLife);
        this.#opacities = overLife(options.opacityOverLife);
        const colors = colorsOverLife("BrioParticleEmitter3D", options.colorOverLife);
        this.#colors = colors;
        this.#tinted = colors.some((color) => color !== NO_TINT);
        this.#linear = new Float32Array(colors.length * 3);
        for (let i = 0; i < this.#linear.length; i++) {
            const channel = (colors[Math.floor(i / 3)] >> (16 - (i % 3) * 8)) & 255;
            this.#linear[i] = srgbToLinear(channel / 255);
        }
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
        return this.#cycle.isPlaying;
    }

    /** Whether something can still be seen: the emitter runs, or particles are alive. */
    public get isAlive(): boolean {
        return this.#cycle.isActive || this.#count > 0;
    }

    /** Starts the cycle, from its beginning when it was stopped. */
    public play(): this {
        this.#cycle.play();
        return this;
    }

    /**
     * Stops the births. The particles alive finish their lives, unless `clear` is set.
     *
     * @param clear Whether to remove the particles alive too
     */
    public stop(clear: boolean = false): this {
        this.#cycle.stop();
        if (clear) {
            this.#count = 0;
            this.#changed = true;
        }
        return this;
    }

    /**
     * Gives birth to `count` particles in the next frame, whether the cycle runs or not.
     *
     * @param count Number of particles
     */
    public emit(count: number): this {
        this.#cycle.emit(count);
        return this;
    }

    /** @internal */
    public override get selfDrawn(): SelfDrawn3D {
        return this;
    }

    /** @internal */
    public get particles(): ParticleRecords {
        return (this.#records ??= {
            data: new Float32Array(this.#capacity * INSTANCE_FLOATS),
            count: 0,
            mirroredStart: 0,
            colors: undefined,
            particles: true,
            version: 0,
        });
    }

    /** @internal */
    public advance(step: ArrayLike<number>, random: BrioRandom): void {
        if (!this.#seeded) {
            this.#seeded = true;
            this.#random[0] = random.nextUint32();
        }
        if (this.#count > 0) this.#move(step);
        const cycle = this.#cycle;
        if (cycle.isDue(step)) {
            cycle.clock[RATE] = this.rate;
            cycle.run(step);
        }
        this.#changed = true;
    }

    /** Ages and moves the particles, and closes the gaps of those that died without changing the order. */
    #move(step: ArrayLike<number>): void {
        const dt = step[0];
        const { gravity, drag = 0 } = this.#options;
        const gx = (gravity?.x ?? 0) * dt;
        const gy = (gravity?.y ?? 0) * dt;
        const gz = (gravity?.z ?? 0) * dt;
        const kept = drag > 0 ? Math.exp(-drag * dt) : 1;
        const p = this.#position;
        const v = this.#velocity;
        const age = this.#age;
        const life = this.#life;
        const size = this.#size;
        const turn = this.#turn;
        const spin = this.#spin;
        let to = 0;
        for (let i = 0; i < this.#count; i++) {
            const now = age[i] + dt;
            if (now >= life[i]) continue;
            const a = i * 3;
            const b = to * 3;
            const vx = (v[a] + gx) * kept;
            const vy = (v[a + 1] + gy) * kept;
            const vz = (v[a + 2] + gz) * kept;
            v[b] = vx;
            v[b + 1] = vy;
            v[b + 2] = vz;
            p[b] = p[a] + vx * dt;
            p[b + 1] = p[a + 1] + vy * dt;
            p[b + 2] = p[a + 2] + vz * dt;
            age[to] = now;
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

    /** Adds one particle that was born `clock[LATE]` seconds ago. */
    #spawn(): void {
        const i = this.#count;
        if (i >= this.#capacity) return;
        // Every particle takes the same count of random numbers, so changing one option leaves the others alone
        roll(this.#random, rolled);
        const from = this.#from;
        const span = this.#span;
        const late = this.#cycle.clock[LATE];
        const life = from[LIFE] + span[LIFE] * rolled[LIFE];
        if (life <= late) return;
        const { shape, space } = this.#options;
        // Place and direction along the basis: out of the disc, then two axes in it
        let px = 0;
        let py = 0;
        let pz = 0;
        let out = 1 - this.#tilt * rolled[TILT];
        const flat = Math.sqrt(Math.max(0, 1 - out * out));
        const around = rolled[AROUND] * Math.PI * 2;
        let side = flat * Math.cos(around);
        let across = flat * Math.sin(around);
        const b = this.#basis;
        if (shape?.type === "box") {
            px = (rolled[PLACE_A] - 0.5) * shape.width;
            py = (rolled[PLACE_B] - 0.5) * shape.height;
            pz = (rolled[PLACE_C] - 0.5) * shape.depth;
        } else if (shape?.type === "sphere") {
            const reach = shape.radius * (shape.edge ? 1 : Math.cbrt(rolled[PLACE_C]));
            const y = rolled[PLACE_A] * 2 - 1;
            const ring = Math.sqrt(1 - y * y) * reach;
            const angle = rolled[PLACE_B] * Math.PI * 2;
            px = Math.cos(angle) * ring;
            py = y * reach;
            pz = Math.sin(angle) * ring;
        } else if (shape?.type === "circle" || shape?.type === "cone") {
            const angle = rolled[PLACE_A] * Math.PI * 2;
            const edge = shape.type === "circle" && shape.edge === true;
            const part = edge ? 1 : Math.sqrt(rolled[PLACE_B]);
            const cos = Math.cos(angle);
            const sin = Math.sin(angle);
            const s = cos * part * shape.radius;
            const t = sin * part * shape.radius;
            px = b[3] * s + b[6] * t;
            py = b[4] * s + b[7] * t;
            pz = b[5] * s + b[8] * t;
            if (shape.type === "cone") {
                // Turn the direction outward, by more the farther from the middle
                const lean = (shape.angle / 2) * part;
                const outward = side * cos + across * sin;
                const along = across * cos - side * sin;
                const turned = outward * Math.cos(lean) + out * Math.sin(lean);
                out = out * Math.cos(lean) - outward * Math.sin(lean);
                side = turned * cos - along * sin;
                across = turned * sin + along * cos;
            }
        }
        const speed = from[SPEED] + span[SPEED] * rolled[SPEED];
        const dx = (b[0] * out + b[3] * side + b[6] * across) * speed;
        const dy = (b[1] * out + b[4] * side + b[7] * across) * speed;
        const dz = (b[2] * out + b[5] * side + b[8] * across) * speed;
        const m = space === "local" ? IDENTITY : this.transform.worldMatrix;
        const vx = m[0] * dx + m[4] * dy + m[8] * dz;
        const vy = m[1] * dx + m[5] * dy + m[9] * dz;
        const vz = m[2] * dx + m[6] * dy + m[10] * dz;
        const at = i * 3;
        this.#velocity[at] = vx;
        this.#velocity[at + 1] = vy;
        this.#velocity[at + 2] = vz;
        this.#position[at] = m[0] * px + m[4] * py + m[8] * pz + m[12] + vx * late;
        this.#position[at + 1] = m[1] * px + m[5] * py + m[9] * pz + m[13] + vy * late;
        this.#position[at + 2] = m[2] * px + m[6] * py + m[10] * pz + m[14] + vz * late;
        const spin = from[SPIN] + span[SPIN] * rolled[SPIN];
        this.#age[i] = late;
        this.#life[i] = life;
        this.#size[i] =
            (from[SIZE] + span[SIZE] * rolled[SIZE]) *
            Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        this.#turn[i] = from[TURN] + span[TURN] * rolled[TURN] + spin * late;
        this.#spin[i] = spin;
        this.#count = i + 1;
    }

    /** @internal */
    public prepare(sprites: SpritesById): BrioSprite | undefined {
        if (this.#count === 0) return undefined;
        const first = sprites.byId(this.#spriteIds[0]);
        const image = first?.element;
        if (!first || !image || !image.complete || !(image.naturalWidth > 0)) return undefined;
        const local = this.#options.space === "local";
        const world = local ? this.transform.frameWorldMatrix : IDENTITY;
        const written = this.#written;
        if (local && !this.#changed) {
            for (let i = 0; i < 16; i++) if (written[i] !== world[i]) this.#changed = true;
        }
        if (this.#changed) {
            this.#changed = false;
            written.set(world);
            this.#write(sprites, first, world);
        }
        return first;
    }

    /**
     * Writes one record per particle, in the columns of the world matrix of an instance (the shaders' `USE_PARTICLES`):
     * position and width; turn, height for a width of one, opacity; region of the image; linear color, additive.
     */
    #write(sprites: SpritesById, first: BrioSprite, m: Mat4): void {
        const records = (this.#records ??= this.particles);
        const data = records.data;
        const additive = this.#options.blend === "additive" ? 1 : 0;
        const ids = this.#spriteIds;
        const p = this.#position;
        const imageWidth = first.element.naturalWidth;
        const imageHeight = first.element.naturalHeight;
        const scale = Math.sqrt(m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
        let shown = -1;
        let ratio = 1;
        let u0 = 0;
        let v0 = 0;
        let u1 = 1;
        let v1 = 1;
        let reach = 0;
        let left = Infinity;
        let bottom = Infinity;
        let back = Infinity;
        let right = -Infinity;
        let top = -Infinity;
        let front = -Infinity;
        for (let i = 0; i < this.#count; i++) {
            const life = this.#age[i] / this.#life[i];
            const index = Math.min(ids.length - 1, Math.floor(life * ids.length));
            if (index !== shown) {
                shown = index;
                const region = this.#frameOf(sprites, index, first).sourceRect;
                // Half a texel in from the borders of a cell, so smoothing does not mix in the next one
                const inset = region ? 0.5 : 0;
                const x = region?.x ?? 0;
                const y = region?.y ?? 0;
                const width = region?.width ?? imageWidth;
                const height = region?.height ?? imageHeight;
                u0 = (x + inset) / imageWidth;
                v0 = (y + inset) / imageHeight;
                u1 = (x + width - inset) / imageWidth;
                v1 = (y + height - inset) / imageHeight;
                ratio = height / width;
            }
            const step = Math.round(life * LIFE_STEPS);
            const width = this.#size[i] * this.#sizes[step] * scale;
            const at = i * 3;
            const x = m[0] * p[at] + m[4] * p[at + 1] + m[8] * p[at + 2] + m[12];
            const y = m[1] * p[at] + m[5] * p[at + 1] + m[9] * p[at + 2] + m[13];
            const z = m[2] * p[at] + m[6] * p[at + 1] + m[10] * p[at + 2] + m[14];
            const o = i * INSTANCE_FLOATS;
            data[o] = x;
            data[o + 1] = y;
            data[o + 2] = z;
            data[o + 3] = width;
            data[o + 4] = this.#turn[i];
            data[o + 5] = ratio;
            data[o + 6] = this.#opacities[step];
            data[o + 8] = u0;
            data[o + 9] = v0;
            data[o + 10] = u1;
            data[o + 11] = v1;
            data[o + 12] = this.#linear[step * 3];
            data[o + 13] = this.#linear[step * 3 + 1];
            data[o + 14] = this.#linear[step * 3 + 2];
            data[o + 15] = additive;
            const half = Math.abs(width) * Math.sqrt(1 + ratio * ratio) * 0.5;
            if (half > reach) reach = half;
            if (x < left) left = x;
            if (x > right) right = x;
            if (y < bottom) bottom = y;
            if (y > top) top = y;
            if (z < back) back = z;
            if (z > front) front = z;
        }
        records.count = this.#count;
        records.mirroredStart = this.#count;
        records.version++;
        const w = right - left;
        const h = top - bottom;
        const d = front - back;
        const sphere = this.sphere;
        sphere[0] = this.center[12] = left + w * 0.5;
        sphere[1] = this.center[13] = bottom + h * 0.5;
        sphere[2] = this.center[14] = back + d * 0.5;
        sphere[3] = Math.sqrt(w * w + h * h + d * d) * 0.5 + reach;
    }

    /** The sprite of frame `index`; the first one when it is missing or part of another image. */
    #frameOf(sprites: SpritesById, index: number, first: BrioSprite): BrioSprite {
        const sprite = sprites.byId(this.#spriteIds[index]);
        if (sprite && sprite.src === first.src) return sprite;
        if (sprite && !this.#warnedImages) {
            this.#warnedImages = true;
            BrioConsole.report(
                "warn",
                `BrioParticleEmitter3D: the sprites of '${this.name}' are parts of different images; only those of '${first.name}' are drawn. Put them in one sprite sheet.`,
            );
        }
        return first;
    }

    /** @internal */
    public drawOn(
        ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
        area: ArrayLike<number>,
        viewProjection: Mat4,
        opacity: number,
        sprites: SpritesById,
    ): void {
        const count = this.#count;
        const first = sprites.byId(this.#spriteIds[0]);
        if (!first) return;
        warnCanvasLimit("BrioParticleEmitter3D", this.name, count);
        const data = this.particles.data;
        const ids = this.#spriteIds;
        const m = viewProjection;
        // Pixels that one unit covers at a distance of one
        const unit = Math.hypot(m[1], m[5], m[9]) * area[3] * 0.5;
        ctx.save();
        if (this.#options.blend === "additive") ctx.globalCompositeOperation = "lighter";
        for (let i = Math.max(0, count - CANVAS_LIMIT); i < count; i++) {
            const o = i * INSTANCE_FLOATS;
            const x = data[o];
            const y = data[o + 1];
            const z = data[o + 2];
            const w = m[3] * x + m[7] * y + m[11] * z + m[15];
            const alpha = data[o + 6] * opacity;
            if (!(w > 1e-6) || alpha <= 0) continue;
            const life = this.#age[i] / this.#life[i];
            const index = Math.min(ids.length - 1, Math.floor(life * ids.length));
            const cx = (m[0] * x + m[4] * y + m[8] * z + m[12]) / w;
            const cy = (m[1] * x + m[5] * y + m[9] * z + m[13]) / w;
            drawCanvasParticle(
                ctx,
                this.#frameOf(sprites, index, first),
                this.#tinted ? canvasTint(this.#colors, life) : undefined,
                area[0] + (cx + 1) * 0.5 * area[2],
                area[1] + (1 - cy) * 0.5 * area[3],
                (data[o + 3] * unit) / w,
                -data[o + 4],
                alpha,
            );
        }
        ctx.restore();
    }

    protected override createCopy(name: string): BrioObject3D {
        const copy = new BrioParticleEmitter3D(name, this.#options);
        copy.rate = this.rate;
        copy.transform.depth = this.transform.depth;
        return copy;
    }
}
