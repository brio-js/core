// The motions of the robot: a state machine over its clips, and two clips written in code.
import { BrioAnimationClip } from "../../dist/index.js";

/** The game sets the parameters and never starts a clip itself. */
export const HERO_STATES = {
    initial: "idle",
    parameters: { speed: 0, grounded: true, sliding: false },
    states: {
        idle: { clip: "Idle" },
        walk: { clip: "Walk" },
        run: { clip: "Run" },
        jump: { clip: "Jump", loop: false },
        slide: { clip: "Slide" },
    },
    transitions: [
        { from: "*", to: "slide", when: { sliding: true }, duration: 0.08, priority: 2 },
        {
            from: ["idle", "walk", "run", "slide"],
            to: "jump",
            when: { grounded: false, sliding: false },
            duration: 0.08,
            priority: 1,
        },
        { from: ["walk", "run"], to: "idle", when: { speed: { below: 0.4 } }, duration: 0.18 },
        {
            from: ["idle", "run"],
            to: "walk",
            when: { speed: { above: 0.4, below: 2.6 } },
            duration: 0.18,
        },
        { from: ["idle", "walk"], to: "run", when: { speed: { above: 2.6 } }, duration: 0.18 },
        {
            from: ["jump", "slide"],
            to: "run",
            when: { grounded: true, speed: { above: 2.6 } },
            duration: 0.1,
        },
        { from: ["jump", "slide"], to: "idle", when: { grounded: true }, duration: 0.15 },
    ],
};

/** Turn around the left-right axis, and around the front-back axis, as quaternions. */
const bend = (angle) => [Math.sin(angle / 2), 0, 0, Math.cos(angle / 2)];
const swing = (angle) => [0, 0, Math.sin(angle / 2), Math.cos(angle / 2)];

/** The knees come up and the arms go out, then everything stretches for the landing. */
export function jumpClip(skeleton) {
    const times = [0, 0.18, 0.6];
    return new BrioAnimationClip("Jump", { skeleton, loop: false })
        .rotation("Spine", times, [0.2, 0.25, 0.1].map(bend))
        .rotation("Thigh.L", times, [-0.3, -1.2, -0.4].map(bend))
        .rotation("Shin.L", times, [0.5, 1.5, 0.4].map(bend))
        .rotation("Thigh.R", times, [0.3, -0.5, 0.1].map(bend))
        .rotation("Shin.R", times, [0.4, 1.2, 0.3].map(bend))
        .rotation("UpperArm.L", times, [0.3, 1.2, 0.7].map(swing))
        .rotation("UpperArm.R", times, [-0.3, -1.2, -0.7].map(swing));
}

/** The back against the wall, one foot on it and both arms spread. */
export function slideClip(skeleton) {
    const times = [0, 0.4, 0.8];
    return new BrioAnimationClip("Slide", { skeleton })
        .rotation("Spine", times, [-0.12, -0.06, -0.12].map(bend))
        .rotation("Thigh.L", times, [-1.1, -1, -1.1].map(bend))
        .rotation("Shin.L", times, [1.7, 1.6, 1.7].map(bend))
        .rotation("Thigh.R", times, [-0.2, -0.25, -0.2].map(bend))
        .rotation("Shin.R", times, [0.5, 0.6, 0.5].map(bend))
        .rotation("UpperArm.L", times, [0.9, 1, 0.9].map(swing))
        .rotation("UpperArm.R", times, [-0.9, -1, -0.9].map(swing));
}
