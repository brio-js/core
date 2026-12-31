import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrioAudio } from "../../src/assets/BrioAudio";
import { BrioAudioMixer } from "../../src/audio/BrioAudioMixer";
import { BrioReverbZone, writeImpulse } from "../../src/audio/BrioReverbZone";
import { BrioCamera3D } from "../../src/cameras/BrioCamera3D";
import { BrioGame } from "../../src/game/BrioGame";
import { BrioRandom } from "../../src/math/BrioRandom";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioRenderer } from "../../src/rendering/BrioRenderer";
import { stubCanvasContext } from "../helpers/canvas";
import { fake, must } from "../helpers/fake";
import { FakeAudioContext } from "../helpers/fakeWebAudio";
import { createRecordingContext } from "../helpers/recordingContext";

// Reverb zones and occlusion (S-04)

const ctx = (): FakeAudioContext => fake<FakeAudioContext>(BrioAudioMixer.context);

async function loaded(name: string, volume = 1): Promise<BrioAudio> {
    const audio = new BrioAudio(name, `./${name}.wav`, { volume });
    await audio.load();
    return audio;
}

function newGame(): BrioGame {
    const container = document.createElement("div");
    return new BrioGame({ width: 100, height: 100, container, dimension: "hybrid" });
}

beforeEach(() => {
    BrioAudioMixer.reset();
    FakeAudioContext.instances = [];
    FakeAudioContext.legacy = false;
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("fetch", async () => new Response(new ArrayBuffer(100)));
    stubCanvasContext(() => createRecordingContext().ctx);
    vi.spyOn(BrioRenderer, "initBackend").mockResolvedValue(undefined);
});

afterEach(() => {
    BrioAudioMixer.reset();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

describe("BrioReverbZone", () => {
    it("weighs a point by how far outside of its shape it is", () => {
        const box = new BrioReverbZone({
            center: { x: 10, y: 0, z: 0 },
            size: { x: 4, y: 4, z: 4 },
            fade: 2,
        });
        expect([box.weightAt(10, 0, 0), box.weightAt(12, 2, 2)]).toEqual([1, 1]);
        expect([box.weightAt(13, 0, 0), box.weightAt(14, 0, 0)]).toEqual([0.5, 0]);
        const round = new BrioReverbZone({ center: { x: 0, y: 0 }, radius: 50 });
        expect(round.is3D).toBe(false);
        expect([round.weightAt(30, 40), round.weightAt(30, 41)]).toEqual([1, 0]);
        round.center.x = 100;
        expect(round.weightAt(100, 0)).toBe(1);
        expect(() => new BrioReverbZone({ center: { x: 0, y: 0 } })).toThrow(/size/);
    });

    it("makes an echo that dies out, faster in its high tones when damped", () => {
        const energy = (data: Float32Array, from: number, to: number): number =>
            data.slice(from, to).reduce((sum, v) => sum + v * v, 0);
        /** Share of the energy in the changes from one sample to the next: more with high tones. */
        const roughness = (data: Float32Array): number =>
            energy(
                data.map((v, i) => v - (data[i - 1] ?? 0)),
                500,
                2000,
            ) / energy(data, 500, 2000);
        const bare = new Float32Array(4000);
        const soft = new Float32Array(4000);
        writeImpulse(bare, 0, new BrioRandom(1));
        writeImpulse(soft, 1, new BrioRandom(1));
        expect(energy(bare, 3000, 4000)).toBeLessThan(energy(bare, 0, 1000) / 1000);
        expect(roughness(soft)).toBeLessThan(roughness(bare) / 2);
    });
});

describe("game.audio", () => {
    it("ramps what a sound sends to a zone as it enters and leaves", async () => {
        const game = newGame();
        const zone = game.audio.addReverbZone(
            new BrioReverbZone({
                center: { x: 0, y: 0, z: 0 },
                radius: 5,
                fade: 10,
                decay: 0.5,
                wet: 0.3,
            }),
        );
        const flat = new BrioReverbZone({ center: { x: 0, y: 0 }, radius: 100 });
        game.audio.addReverbZone(flat);
        const radio = new BrioObject3D("radio");
        radio.transform.position = { x: 20, y: 0, z: 0 };
        game.audio.playOn(radio, await loaded("song", 0.5), { loop: true });
        expect(ctx().convolvers).toHaveLength(0);

        radio.transform.position.x = 10;
        game.step(1 / 60);
        const convolver = must(ctx().convolvers[0]);
        expect(must(convolver.buffer).length).toBe(500);
        // Half way through the fade, by the volume of the audio
        const send = must(ctx().gains.find((gain) => gain.connections.includes(convolver)));
        expect(send.gain.events.at(-1)).toEqual(["ramp", 0.25, 0.1]);
        radio.transform.position.x = 0;
        game.step(1 / 60);
        expect(send.gain.value).toBe(0.5);
        const ramps = send.gain.events.length;
        game.step(1 / 60);
        expect(send.gain.events).toHaveLength(ramps);
        radio.transform.position.x = 30;
        game.step(1 / 60);
        expect(send.gain.value).toBe(0);
        // The 2D zone takes no 3D sound
        expect(ctx().convolvers).toHaveLength(1);

        expect(game.audio.removeReverbZone(zone)).toBe(true);
        expect(game.audio.removeReverbZone(zone)).toBe(false);
        expect([send.connections, convolver.connections]).toEqual([[], []]);
        expect(game.audio.reverbZones).toEqual([flat]);
        game.end();
        expect(game.audio.reverbZones).toEqual([]);
    });

    it("muffles a sound behind a wall, checked from time to time", async () => {
        const game = newGame();
        game.addCamera(
            new BrioCamera3D("ears", {
                position: { x: 0, y: 0, z: 0 },
                target: { x: 0, y: 0, z: -1 },
            }),
        );
        // The listener stands inside its own body, and the sound comes from inside of its object
        const player = new BrioObject3D("player");
        player.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
        const radio = new BrioObject3D("radio");
        radio.transform.position = { x: 0, y: 0, z: -10 };
        radio.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 1, y: 1, z: 1 });
        const wall = new BrioObject3D("wall");
        wall.transform.position = { x: 9, y: 0, z: -5 };
        wall.addCollider3D("box", "solid", { x: 0, y: 0, z: 0 }, { x: 4, y: 4, z: 0.5 });
        game.addObject(player);
        game.addObject(radio);
        game.addObject(wall);
        await game.ready();
        const song = await loaded("song");
        const plain = game.audio.playOn(radio, song, { loop: true });
        const sound = game.audio.playOn(radio, song, { loop: true, occlusion: true });
        const [filter] = ctx().filters;
        expect(ctx().filters).toHaveLength(1);
        expect([sound.isOccluded, filter.frequency.value]).toEqual([false, 20000]);

        wall.transform.position = { x: 0, y: 0, z: -5 };
        game.step(0.05);
        expect(sound.isOccluded).toBe(false);
        game.step(0.06);
        expect([sound.isOccluded, plain.isOccluded]).toEqual([true, false]);
        expect(filter.frequency.events.at(-1)).toEqual(["ramp", 600, 0.1]);

        game.audio.occlusion.groups = 0b10;
        game.step(0.1);
        expect([sound.isOccluded, filter.frequency.value]).toEqual([false, 20000]);
        sound.stop();
        expect(filter.connections).toEqual([]);
    });
});
