import type { BrioInputRecording, BrioObject2D } from "../src/index";

/** What `examples/2d-action` shows of itself in `window.marsh`. */
export interface MarshProbe {
    state: { lit: number; retries: number; awake: boolean; finished: boolean; time: number };
    wisps: { x: number; y: number; isGone: boolean }[];
    embers: { left: number }[];
    lamps(): { post: BrioObject2D; lit: boolean }[];
    keeper(): {
        x: number;
        feet: number;
        hearts: number;
        facing: number;
        body: { isOnFloor: boolean };
    };
}

/** The end of a run, as values that a replay must reach to the last bit. */
export interface MarshResult {
    lit: number;
    hearts: number;
    retries: number;
    finished: boolean;
    time: number;
    keeper: number[];
    wisps: number[];
    random: number;
}

export interface MarshRun {
    recording: BrioInputRecording;
    /** Frames worth a picture: the second lamp burning, a fight, and the crystal awake. */
    sights: { lamp: number; fight: number; crystal: number };
}

/**
 * Page function: plays the stage from the start to the crystal with the keyboard, and records it. The pilot runs to a place,
 * jumps when it is told to, and throws an ember at every wisp that stands in front of it.
 */
export function playMarsh(step: number): MarshRun {
    const game = window.__game();
    const marsh = window.__must(window.marsh, "window.marsh");
    const keeper = marsh.keeper();
    const { renderFrame } = game;
    game.renderFrame = () => {};
    const sights = { lamp: 0, fight: 0, crystal: 0 };
    const held = new Set<string>();
    let frames = 0;
    let jump = 0;
    let near = false;
    const BANKS = [
        [0, 900],
        [1010, 1890],
        [2040, 3000],
    ];

    const press = (key: string, down: boolean) => {
        if (held.has(key) === down) return;
        if (down) held.add(key);
        else held.delete(key);
        game.input.inject({ device: "keyboard", type: down ? "down" : "up", key });
    };
    const frame = (steer: number, throws = false) => {
        if (++frames > 9000) {
            throw new Error(`The pilot is lost at ${keeper.x.toFixed()}, ${keeper.feet.toFixed()}`);
        }
        press("a", steer < 0);
        press("d", steer > 0);
        press(" ", jump-- > 0);
        press("j", throws && !held.has("j"));
        game.step(step);
    };
    /** Answers a wisp that is near: an ember when it is in front of the hand, and a step back when it comes from above. */
    const fights = () => {
        const wisp = marsh.wisps.find(
            ({ x, y, isGone }) =>
                !isGone && Math.hypot(x - keeper.x, y - keeper.feet + 36) < (near ? 280 : 230),
        );
        near = wisp !== undefined;
        if (!wisp || !keeper.body.isOnFloor || jump > 0) return false;
        const side = Math.sign(wisp.x - keeper.x);
        const inFront = Math.abs(wisp.y - (keeper.feet - 50)) < 44;
        const back = keeper.x - side * 30;
        const isSafe = BANKS.some(([from, to]) => back > from + 30 && back < to - 30);
        if (!inFront && Math.abs(wisp.x - keeper.x) < 120 && isSafe) frame(-side);
        else {
            if (sights.fight === 0 && inFront && marsh.state.lit === 2) sights.fight = frames + 14;
            // A step toward it turns the keeper, and then the ember goes the right way
            frame(keeper.facing === side ? 0 : side, inFront && keeper.facing === side);
        }
        return true;
    };

    /** Runs to `x`. With `leaps`, the jump starts at once; without, a jump starts at the end of a bank. */
    const run = (x: number, { leaps = false } = {}) => {
        if (leaps) jump = 26;
        for (;;) {
            if (fights()) continue;
            const way = x - keeper.x;
            if (Math.abs(way) < 8 && keeper.body.isOnFloor) break;
            const edge = [890, 1880].some(
                (end) => keeper.x > end - 22 && keeper.x < end && way > 120,
            );
            if (edge && keeper.body.isOnFloor && keeper.feet > 430) jump = 26;
            frame(Math.abs(way) < 5 ? 0 : Math.sign(way));
        }
        frame(0);
    };
    type Step = [x: number, feet: number, leaps?: "leaps"];
    /** Goes along `steps`, and from the first again when a wisp pushed the keeper off on the way. */
    const go = (steps: Step[], lamp?: number) => {
        for (let i = 0; i < steps.length; i++) {
            const [x, feet, leaps] = steps[i];
            run(x, { leaps: leaps !== undefined });
            if (Math.abs(keeper.feet - feet) > 4) i = -1;
        }
        if (lamp === undefined) return;
        // From here the arc of an ember reaches the glass
        const { feet } = keeper;
        const { post } = marsh.lamps()[lamp];
        const side = Math.sign(post.transform.position.x - keeper.x);
        while (!marsh.lamps()[lamp].lit) {
            if (Math.abs(keeper.feet - feet) > 4 && keeper.body.isOnFloor) return go(steps, lamp);
            frame(keeper.facing === side ? 0 : side, keeper.facing === side);
        }
    };

    game.input.record();
    go([[190, 440]], 0);
    go(
        [
            [330, 440],
            [430, 352, "leaps"],
            [470, 352],
            [570, 276, "leaps"],
        ],
        1,
    );
    sights.lamp = frames + 20;
    for (let i = 0; i < 30; i++) frame(0);
    go([
        [860, 440],
        [1120, 440],
    ]);
    go(
        [
            [1120, 440],
            [1210, 352, "leaps"],
            [1260, 352],
            [1345, 276, "leaps"],
        ],
        2,
    );
    go([[1840, 440]], 3);
    go([
        [1840, 440],
        [2160, 440],
    ]);
    go(
        [
            [2160, 440],
            [2260, 348, "leaps"],
            [2310, 348],
            [2400, 272, "leaps"],
        ],
        4,
    );
    go([
        [2700, 440],
        [2810, 392, "leaps"],
    ]);
    while (!marsh.state.finished) frame(0);
    sights.crystal = frames + 30;
    for (let i = 0; i < 60; i++) frame(0);
    for (const key of [...held]) press(key, false);
    const recording = game.input.stopRecording();

    game.renderFrame = renderFrame;
    return { recording, sights };
}

/** Page function: where the game stands. */
export function marshResult(): MarshResult {
    const game = window.__game();
    const marsh = window.__must(window.marsh, "window.marsh");
    const { lit, retries, finished, time } = marsh.state;
    const keeper = marsh.keeper();
    return {
        lit,
        retries,
        finished,
        time,
        hearts: keeper.hearts,
        keeper: [keeper.x, keeper.feet],
        wisps: marsh.wisps.flatMap(({ x, y }) => [x, y]),
        random: game.random.float(0, 1),
    };
}
