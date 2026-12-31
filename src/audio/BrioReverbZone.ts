import { BrioRandom } from "../math/BrioRandom";
import type { Vec2 } from "../math/vec2";
import type { Vec3 } from "../math/vec3";
import { BrioAudioMixer, type AudioBusName } from "./BrioAudioMixer";

/** Options of a `BrioReverbZone`. */
export interface BrioReverbZoneOptions {
    /** Center of the zone in the world. With a `z`, or a `size` with one, the zone is 3D. */
    readonly center: Vec2 | Vec3;
    /** Width, height and, in 3D, depth of a box. Without it the zone is a circle or a sphere of `radius`. */
    readonly size?: Vec2 | Vec3;
    /** Radius of a round zone, in world units. */
    readonly radius?: number;
    /**
     * Distance outside the zone over which its echo fades out (defaults to `0`, a hard edge).
     */
    readonly fade?: number;
    /** Seconds until the echo dies out: about `0.4` for a room, `1.5` for a hall and `4` for a cave (defaults to `1.5`). */
    readonly decay?: number;
    /** How fast high tones die out, from `0`, bare stone, to `1`, curtains and carpets (defaults to `0.5`). */
    readonly damping?: number;
    /** Volume of the echo beside the sound itself, in `[0, 1]` (defaults to `0.5`). */
    readonly wet?: number;
    /** Bus that the echo plays on (defaults to `"sfx"`). */
    readonly bus?: AudioBusName;
}

/** Longest echo: its impulse response takes memory and time in proportion. */
const MAX_DECAY = 10;

function unit(value: number): number {
    return value > 0 ? Math.min(1, value) : 0;
}

/**
 * Writes the impulse response of a room into `channel`: noise that falls by 60 dB in the length of the channel and loses
 * its high tones on the way.
 *
 * @internal
 */
export function writeImpulse(channel: Float32Array, damping: number, random: BrioRandom): void {
    const fall = (-3 * Math.LN10) / channel.length;
    let smooth = 0;
    for (let i = 0; i < channel.length; i++) {
        // A low-pass filter that closes as the echo ages
        const open = 1 - damping * Math.min(0.95, 0.4 + i / channel.length);
        smooth += (random.next() * 2 - 1 - smooth) * open;
        channel[i] = smooth * Math.exp(fall * i);
    }
}

/**
 * A part of the world where sounds echo (`game.audio.addReverbZone()`): a room, a hall, a cave. Positional sounds inside it
 * are heard with its echo, more or less by how deep they are in its `fade`. The echo is made in code, so it needs no
 * file.
 *
 * It needs the Web Audio API; without it, sounds play without an echo.
 *
 * @example
 * ```ts
 * const cave = new BrioReverbZone({
 *     center: { x: 0, y: 4, z: -30 },
 *     size: { x: 20, y: 10, z: 24 },
 *     fade: 3,
 *     decay: 3.5,
 *     damping: 0.2,
 * });
 * game.audio.addReverbZone(cave);
 * ```
 */
export class BrioReverbZone {
    /** Center of the zone; move it to move the zone. `z` is not used by a 2D zone. */
    public readonly center: { x: number; y: number; z: number };
    /** Whether the zone holds 3D sounds, or 2D ones. */
    public readonly is3D: boolean;
    /** Distance outside the zone over which its echo fades out. */
    public fade: number;
    readonly #half: Readonly<{ x: number; y: number; z: number }> | undefined;
    readonly #radius: number;
    readonly #decay: number;
    readonly #damping: number;
    readonly #bus: AudioBusName;
    #wet: number;
    #context: AudioContext | undefined = undefined;
    #convolver: ConvolverNode | undefined = undefined;
    #output: GainNode | undefined = undefined;

    /**
     * Creates a zone; `game.audio.addReverbZone()` puts it in the world.
     *
     * @param options Place, size and echo
     * @throws {Error} When it has neither a `size` nor a `radius` above 0
     */
    public constructor(options: BrioReverbZoneOptions) {
        const { center, size } = options;
        this.#radius = options.radius ?? 0;
        if (!size && !(this.#radius > 0)) {
            throw new Error("BrioReverbZone: give the zone a 'size', or a 'radius' above 0.");
        }
        this.is3D = "z" in center || (size !== undefined && "z" in size);
        this.center = { x: center.x, y: center.y, z: "z" in center ? center.z : 0 };
        this.#half = size && {
            x: Math.abs(size.x) / 2,
            y: Math.abs(size.y) / 2,
            z: "z" in size ? Math.abs(size.z) / 2 : 0,
        };
        this.fade = Math.max(0, options.fade ?? 0);
        const decay = options.decay ?? 1.5;
        this.#decay = decay > 0 ? Math.min(MAX_DECAY, decay) : 0.01;
        this.#damping = unit(options.damping ?? 0.5);
        this.#wet = unit(options.wet ?? 0.5);
        this.#bus = options.bus ?? "sfx";
    }

    /** Volume of the echo beside the sound itself, in `[0, 1]`. */
    public get wet(): number {
        return this.#wet;
    }
    public set wet(value: number) {
        this.#wet = unit(value);
        if (this.#output) this.#output.gain.value = this.#wet;
    }

    /**
     * How much of the echo a sound at a point has: `1` inside the zone, less in its fade, `0` outside.
     *
     * @param x World X
     * @param y World Y
     * @param z World Z, for a 3D zone
     * @returns Share of the echo, in `[0, 1]`
     */
    public weightAt(x: number, y: number, z: number = 0): number {
        const half = this.#half;
        const dx = Math.abs(x - this.center.x);
        const dy = Math.abs(y - this.center.y);
        const dz = this.is3D ? Math.abs(z - this.center.z) : 0;
        let outside: number;
        if (half) {
            const ox = Math.max(0, dx - half.x);
            const oy = Math.max(0, dy - half.y);
            const oz = this.is3D ? Math.max(0, dz - half.z) : 0;
            outside = Math.sqrt(ox * ox + oy * oy + oz * oz);
        } else outside = Math.sqrt(dx * dx + dy * dy + dz * dz) - this.#radius;
        if (outside <= 0) return 1;
        return outside < this.fade ? 1 - outside / this.fade : 0;
    }

    /**
     * Where sounds send what echoes, made on the first use, or `undefined` without Web Audio.
     *
     * @internal
     */
    public get input(): AudioNode | undefined {
        const context = BrioAudioMixer.context;
        const bus = BrioAudioMixer.busInput(this.#bus);
        if (!context || !bus) return undefined;
        if (this.#context === context) return this.#convolver;
        const length = Math.max(1, Math.round(context.sampleRate * this.#decay));
        const impulse = context.createBuffer(2, length, context.sampleRate);
        // The same echo every time; each ear has its own noise, which makes it wide
        const random = new BrioRandom("BrioReverbZone");
        writeImpulse(impulse.getChannelData(0), this.#damping, random);
        writeImpulse(impulse.getChannelData(1), this.#damping, random);
        const convolver = context.createConvolver();
        convolver.buffer = impulse;
        const output = context.createGain();
        output.gain.value = this.#wet;
        convolver.connect(output);
        output.connect(bus);
        this.#context = context;
        this.#convolver = convolver;
        this.#output = output;
        return convolver;
    }

    /** Silences the echo and frees its nodes. @internal */
    public release(): void {
        this.#convolver?.disconnect();
        this.#output?.disconnect();
        this.#convolver = undefined;
        this.#output = undefined;
        this.#context = undefined;
    }
}
