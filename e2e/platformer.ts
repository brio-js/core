import type { BrioCharacterBody3D, BrioInputRecording, BrioObject3D } from "../src/index";

/** What `examples/3d-platformer` shows of itself in `window.isles`. */
export interface IslesProbe {
    state: { lamps: number; falls: number; time: number; finished: boolean };
    level: { ferries: { object: BrioObject3D }[]; lamps: BrioObject3D[] };
    hero(): BrioObject3D;
    mover(): { body: BrioCharacterBody3D; sliding: boolean };
    arm(): { forward: { x: number; z: number }; right: { x: number; z: number } };
}

/** The end of a run, as values that a replay must reach to the last bit. */
export interface IslesResult {
    lamps: number;
    falls: number;
    finished: boolean;
    time: number;
    place: number[];
    camera: number[];
}

export interface IslesRun {
    recording: BrioInputRecording;
    wallJumps: number;
    /** Frames worth a picture: on the ferry, between the walls, and in the dash over the last gap. */
    sights: { ferry: number; shaft: number; dash: number };
}

/** Step of every frame of the runs. */
export const STEP = 1 / 60;

/**
 * Page function: plays the level from the start to the gate with a gamepad, and records it. The pilot only uses what a player
 * has: it pushes the stick toward the next place, jumps when the floor ends and turns at walls.
 */
export function playIsles(step: number): IslesRun {
    const game = window.__game();
    const isles = window.__must(window.isles, "window.isles");
    const hero = isles.hero();
    const { body } = isles.mover();
    const { renderFrame } = game;
    game.renderFrame = () => {};

    let frames = 0;
    let wallJumps = 0;
    const sights = { ferry: 0, shaft: 0, dash: 0 };
    let jumpFrames = 0;
    let dash = false;
    const at = () => hero.transform.position;

    /** One frame with the stick toward `(x, z)` of the world. `release` lets go of the jump, so the next frame presses it. */
    const frame = (x: number, z: number, release = false) => {
        if (++frames > 6000) {
            const { x: px, y: py, z: pz } = at();
            throw new Error(
                `The pilot is lost at ${px.toFixed(1)}, ${py.toFixed(1)}, ${pz.toFixed(1)}`,
            );
        }
        const { forward, right } = isles.arm();
        game.input.inject({
            device: "gamepad",
            index: 0,
            connected: true,
            // South jumps and west dashes
            buttons: [jumpFrames > 0 && !release ? 1 : 0, 0, dash ? 1 : 0],
            axes: [x * right.x + z * right.z, -(x * forward.x + z * forward.z), 0, 0],
        });
        if (jumpFrames > 0) jumpFrames--;
        dash = false;
        game.step(step);
    };

    /** Runs to a place. With `leaps`, jumps where the floor ends, and with `dashes` dashes at the top of the jump. */
    const run = (x: number, z: number, { leaps = false, dashes = false } = {}) => {
        let leapt = false;
        for (;;) {
            const [dx, dz] = [x - at().x, z - at().z];
            const distance = Math.hypot(dx, dz);
            if (distance < 0.35 && body.isOnFloor) return;
            if (leaps && !leapt && !body.isOnFloor) {
                leapt = true;
                jumpFrames = 30;
            }
            if (dashes && leapt && jumpFrames === 0 && body.velocity.y < 1) {
                dashes = false;
                dash = true;
                sights.dash = frames + 6;
            }
            const push = distance > 0.5 ? 1 / distance : 1;
            frame(dx * push, dz * push);
        }
    };
    const wait = (until: () => boolean) => {
        while (!until()) frame(0, 0);
    };
    const ferry = isles.level.ferries[0].object.transform;

    game.input.record();
    run(2.9, -2);
    run(0, -4.6);
    run(0, -11);
    run(0, -16.8, { leaps: true });
    run(2.2, -20.2, { leaps: true });
    run(0, -23.9, { leaps: true });
    // The ferry comes, takes the robot across and is left on the other side
    wait(() => ferry.position.z < -28);
    wait(() => ferry.position.z > -27.1);
    run(0, -26.9, { leaps: true });
    wait(() => ferry.position.z < -29);
    sights.ferry = frames;
    wait(() => ferry.position.z < -32.7);
    run(0, -37, { leaps: true });
    run(-3, -38);
    run(3.6, -38.5);
    run(12, -38.5);
    run(14.5, -41.5);
    run(14.5, -45.5);
    // Up between the walls, from one to the other: the stick points at a wall until the robot touches it, and the jump off it
    // turns the robot to the other one
    let side = 1;
    while (!(body.isOnFloor && at().y > 10.9)) {
        if (body.isOnFloor && jumpFrames === 0) jumpFrames = 30;
        else if (body.isOnWall && Math.sign(body.wallNormal.x) === -side) {
            side = -side;
            if (++wallJumps === 2) sights.shaft = frames + 8;
            jumpFrames = 30;
            frame(0, 0, true);
        }
        frame(side, Math.max(-1, Math.min(1, -45.5 - at().z)));
    }
    run(9, -45.5);
    run(9, -57, { leaps: true, dashes: true });
    run(9, -59.5);
    wait(() => isles.state.finished);
    const recording = game.input.stopRecording();

    game.renderFrame = renderFrame;
    return { recording, wallJumps, sights };
}

/** Page function: feeds frames `from` to `to` of a recording, and draws only the last one. */
export function replayIsles([recording, from, to]: [BrioInputRecording, number, number]): void {
    const game = window.__game();
    if (from === 0) game.input.replay(recording);
    const { renderFrame } = game;
    game.renderFrame = () => {};
    for (let i = from; i < to; i++) {
        if (i === to - 1) game.renderFrame = renderFrame;
        game.step(recording.deltas[i]);
    }
}

/** Page function: where the game stands. */
export function islesResult(): IslesResult {
    const isles = window.__must(window.isles, "window.isles");
    const { lamps, falls, finished, time } = isles.state;
    const { x, y, z } = isles.hero().transform.position;
    const eye = [...window.__game().cameras3D.values()][0].position;
    return { lamps, falls, finished, time, place: [x, y, z], camera: [eye.x, eye.y, eye.z] };
}
