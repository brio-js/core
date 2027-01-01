import type { BrioFirstPersonControls, BrioInputRecording, BrioObject3D } from "../src/index";

/** What `examples/3d-dense-level` shows of itself in `window.market`. */
export interface MarketProbe {
    state: { time: number; finished: boolean };
    street: { delivered: Set<string> };
    letters: { name: string; at: { x: number; z: number } }[];
    visitor: BrioObject3D;
    eyes(): BrioFirstPersonControls;
}

/** The end of a walk, as values that a replay must reach to the last bit. */
export interface MarketResult {
    finished: boolean;
    time: number;
    letters: number;
    place: number[];
    yaw: number;
    open: string[];
}

export interface MarketRun {
    recording: BrioInputRecording;
    /** Names of the open scenes, each time they changed. */
    open: string[];
    /** Most stalls that had a sound at once, and how many have one at the end. */
    sounds: { most: number; end: number };
    /** Frames worth a picture: at an open gate, by a letterbox, and among the copper. */
    sights: { gate: number; letterbox: number; copper: number };
}

/** Page function: walks the street from one end to the other with a gamepad, and records it. */
export async function walkMarket(step: number): Promise<MarketRun> {
    const game = window.__game();
    const market = window.__must(window.market, "window.market");
    const { renderFrame } = game;
    game.renderFrame = () => {};
    const open: string[] = [];
    const sounds = { most: 0, end: 0 };
    const sights = { gate: 0, letterbox: 0, copper: 0 };
    let frames = 0;
    const at = () => market.visitor.transform.position;

    const frame = async (x: number, z: number) => {
        if (++frames > 6000) {
            throw new Error(`The pilot is lost at ${at().x.toFixed(1)}, ${at().z.toFixed(1)}`);
        }
        const { forward, right } = market.eyes();
        const [side, ahead] = [x * right.x + z * right.z, x * forward.x + z * forward.z];
        game.input.inject({
            device: "gamepad",
            index: 0,
            connected: true,
            buttons: [],
            // The head turns to where the feet go
            axes: [side, -ahead, Math.max(-1, Math.min(1, Math.atan2(side, ahead) * 2)), 0],
        });
        game.step(step);
        await window.__loads();
        const names = game.scenes.open.map((scene) => scene.name).join(" ");
        if (names !== open.at(-1)) open.push(names);
        // The bell of a letterbox is at a place, and the sounds of the stalls are on objects
        sounds.end = game.audio.emitters.filter((emitter) => emitter.target).length;
        sounds.most = Math.max(sounds.most, sounds.end);
    };
    const walk = async (x: number, z: number) => {
        for (;;) {
            const [dx, dz] = [x - at().x, z - at().z];
            const distance = Math.hypot(dx, dz);
            if (distance < 0.3) return;
            await frame(dx / distance, dz / distance);
        }
    };

    game.input.record();
    // Twelve rooms of ten units, with the opening of each at the other side than the one before, and a gatehouse after four
    for (let room = 0; room < 12; room++) {
        const from = room * 10 + Math.floor(room / 4) * 1.2;
        const side = room % 2 ? -2.8 : 2.8;
        if (room === 4) sights.gate = frames + 14;
        if (room === 8) sights.copper = frames + 90;
        if (room > 0) await walk(from, side);
        if (room % 2) {
            await walk(from + 7.6, side);
            if (room === 5) sights.letterbox = frames - 24;
        } else await walk(from + 5, side);
        if (room < 11) await walk(from + 9.8, -side);
    }
    const recording = game.input.stopRecording();
    game.renderFrame = renderFrame;
    return { recording, open, sounds, sights };
}

/** Page function: where the walk stands. */
export function marketResult(): MarketResult {
    const { state, street, visitor, eyes } = window.__must(window.market, "window.market");
    const { x, y, z } = visitor.transform.position;
    return {
        finished: state.finished,
        time: state.time,
        letters: street.delivered.size,
        place: [x, y, z],
        yaw: eyes().yaw,
        open: window.__game().scenes.open.map((scene) => scene.name),
    };
}
