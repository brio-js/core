// The movement recipes: how a character of a platform game answers to the player.
//
// The engine moves a shape and reports what it touched (`BrioCharacterBody3D`). Everything that makes a jump feel good is
// a rule of the game over those reports, and every game tunes it differently, so it lives here. Copy this file and change
// it. Each rule forgives a small error of the player or gives back some control, and says which.
import { BrioCharacterBody3D } from "../../dist/index.js";

export const RUN_SPEED = 5.5;
/** Gaining and losing speed on the ground is almost immediate; in the air it takes longer, so a jump has weight. */
const GROUND_ACCELERATION = 45;
const AIR_ACCELERATION = 20;

const GRAVITY = 24;
const JUMP_SPEED = 9;
/** Falling faster than rising makes a jump feel firm and easy to place. */
const FALL_GRAVITY = 1.25;
/** Letting go of the button while rising cuts the jump: a short press is a low jump, a long one a high jump. */
const CUT_GRAVITY = 2.4;
const MAX_FALL = 18;

/** Coyote time: a jump still counts this long after walking off an edge, because players press a little late. */
const COYOTE_TIME = 0.1;
/** Jump buffer: a press this long before landing still counts, because players also press a little early. */
const JUMP_BUFFER = 0.12;

/** Pressing toward a wall while falling slides down it slowly, which gives time to aim the next jump. */
const SLIDE_SPEED = 2.4;
/** A wall can still be jumped off this long after leaving it: turning away from it comes before the press. */
const WALL_MEMORY = 0.14;
const WALL_PUSH = 5.6;
const WALL_JUMP_SPEED = 8.6;
/** After a wall jump the stick does nothing for a moment. Without it, holding toward the wall would cancel the push. */
const WALL_LOCK = 0.16;

/** A dash is a short straight flight without gravity. The floor or a wall gives it back. */
const DASH_SPEED = 14;
const DASH_TIME = 0.18;

/** Speeds left after one step of a change of at most `most`. */
function approach(value, target, most) {
    return value < target ? Math.min(target, value + most) : Math.max(target, value - most);
}

export class PlatformMover {
    /** Called with `"jump"`, `"walljump"`, `"dash"` or `"land"`, for sounds and effects. */
    onAction = (_name) => {};
    /** Where the character looks, in radians around the vertical axis. */
    heading = Math.PI;
    /** Whether the character slides down a wall. */
    sliding = false;

    #coyote = 0;
    #buffer = 0;
    #wall = 0;
    #wallX = 0;
    #wallZ = 0;
    #lock = 0;
    #dash = 0;
    #dashReady = true;
    #fallSpeed = 0;

    /** Moves `object`, which needs a solid capsule, through the colliders of `physics`. */
    constructor(object, physics) {
        this.body = new BrioCharacterBody3D(object, physics, {
            maxSlope: 42,
            stepHeight: 0.35,
            floorSnap: 0.25,
        });
    }

    get isDashing() {
        return this.#dash > 0;
    }

    /** Speed along the ground. */
    get speed() {
        return Math.hypot(this.body.velocity.x, this.body.velocity.z);
    }

    /** Call it in the frame of the press: presses are read once per frame, and the next fixed step spends them. */
    pressJump() {
        this.#buffer = JUMP_BUFFER;
    }

    pressDash() {
        if (!this.#dashReady || this.#dash > 0) return;
        this.#dashReady = false;
        this.#dash = DASH_TIME;
        this.#lock = 0;
        this.onAction("dash");
    }

    /** Forgets every motion, for a character put somewhere else. */
    stop() {
        this.body.velocity.x = this.body.velocity.y = this.body.velocity.z = 0;
        this.#coyote = this.#buffer = this.#wall = this.#lock = this.#dash = 0;
        this.#dashReady = true;
        this.sliding = false;
    }

    /**
     * One fixed step.
     *
     * @param {number} dt Step in seconds
     * @param {number} x Wanted direction in the world, `x` and `z` with a length of at most 1
     * @param {number} z
     * @param {boolean} holdsJump Whether the jump button is down
     */
    step(dt, x, z, holdsJump) {
        const { body } = this;
        const v = body.velocity;
        if (this.#dash > 0) {
            v.x = Math.sin(this.heading) * DASH_SPEED;
            v.y = 0;
            v.z = Math.cos(this.heading) * DASH_SPEED;
            this.#dash -= dt;
            // The dash ends at running speed, so it cannot be used to fly further than it looks
            if (this.#dash <= 0) {
                v.x *= RUN_SPEED / DASH_SPEED;
                v.z *= RUN_SPEED / DASH_SPEED;
            }
        } else {
            if (this.#lock <= 0) this.#steer(dt, x, z);
            this.#fall(dt, x, z, holdsJump);
            if (this.#buffer > 0) this.#jump();
        }
        this.#coyote -= dt;
        this.#buffer -= dt;
        this.#wall -= dt;
        this.#lock -= dt;

        const wasOnFloor = body.isOnFloor;
        this.#fallSpeed = -v.y;
        body.moveAndSlide(dt);

        if (body.isOnFloor) {
            this.#coyote = COYOTE_TIME;
            this.#wall = 0;
            if (this.#dash <= 0) this.#dashReady = true;
            if (!wasOnFloor && this.#fallSpeed > 3) this.onAction("land");
        } else if (body.isOnWall && Math.abs(body.wallNormal.y) < 0.2) {
            // A wall that is nearly upright can be slid down and jumped off; a steep slope cannot
            this.#wall = WALL_MEMORY;
            this.#wallX = body.wallNormal.x;
            this.#wallZ = body.wallNormal.z;
        }
    }

    #steer(dt, x, z) {
        const v = this.body.velocity;
        const most = (this.body.isOnFloor ? GROUND_ACCELERATION : AIR_ACCELERATION) * dt;
        v.x = approach(v.x, x * RUN_SPEED, most);
        v.z = approach(v.z, z * RUN_SPEED, most);
        if (x !== 0 || z !== 0) {
            const turn = Math.atan2(x, z) - this.heading;
            this.heading += Math.atan2(Math.sin(turn), Math.cos(turn)) * Math.min(1, dt * 14);
        }
    }

    #fall(dt, x, z, holdsJump) {
        const v = this.body.velocity;
        const rising = v.y > 0;
        const factor = rising ? (holdsJump ? 1 : CUT_GRAVITY) : FALL_GRAVITY;
        v.y = Math.max(-MAX_FALL, v.y - GRAVITY * factor * dt);
        // Toward the wall, that is against its normal
        const pushes = x * this.#wallX + z * this.#wallZ < -0.3;
        this.sliding = !this.body.isOnFloor && !rising && this.#wall > 0 && pushes;
        if (!this.sliding) return;
        v.y = Math.max(-SLIDE_SPEED, v.y);
        this.#dashReady = true;
        this.heading = Math.atan2(this.#wallX, this.#wallZ);
    }

    #jump() {
        const { body } = this;
        const v = body.velocity;
        if (this.#coyote > 0) {
            // A moving floor gives its speed to the jump, so jumping on it lands on it
            v.x += body.platformVelocity.x;
            v.z += body.platformVelocity.z;
            v.y = JUMP_SPEED + Math.max(0, body.platformVelocity.y);
            this.onAction("jump");
        } else if (this.#wall > 0) {
            v.x = this.#wallX * WALL_PUSH;
            v.z = this.#wallZ * WALL_PUSH;
            v.y = WALL_JUMP_SPEED;
            this.heading = Math.atan2(this.#wallX, this.#wallZ);
            this.#lock = WALL_LOCK;
            this.onAction("walljump");
        } else return; // The press stays in the buffer until it runs out
        this.#buffer = 0;
        this.#coyote = 0;
        this.#wall = 0;
        this.sliding = false;
    }
}
