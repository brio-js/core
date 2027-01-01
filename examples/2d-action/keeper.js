// The rules of the keeper: run, jump, throw, and what happens when something cold touches the coat.
//
// The engine moves the body and reports floors and walls (`BrioCharacterBody2D`); the rest is the game. `3d-platformer` has
// more movement rules, with the reasons of each.
import { BrioCharacterBody2D } from "../../dist/index.js";

const RUN_SPEED = 235;
const ACCELERATION = 1900;
const GRAVITY = 1500;
const JUMP_SPEED = 570;
/** Letting go of the button while rising cuts the jump. */
const CUT_GRAVITY = 2.3;
const COYOTE_TIME = 0.1;
const JUMP_BUFFER = 0.12;
const THROW_PAUSE = 0.24;
/** After a hit nothing can hurt for a moment, or one touch would take every heart. */
const SAFE_TIME = 1.1;
/** While it is pushed back, the keeper does not answer. */
const STUN_TIME = 0.22;
export const HEARTS = 3;

export class Keeper {
    /** Called with `"jump"`, `"land"`, `"throw"` or `"hurt"`. */
    onAction = (_name) => {};
    hearts = HEARTS;
    /** `1` looks right, `-1` left. */
    facing = 1;
    /** Distance run since the last stop, for the steps of the picture. */
    stride = 0;
    safe = 0;
    #coyote = 0;
    #buffer = 0;
    #pause = 0;
    #stun = 0;

    /** Moves `object`, a picture of 56x64 whose body is narrower than its hat. */
    constructor(object, physics) {
        this.object = object;
        object.addCollisionMask("rectangle", "solid", 16, 8, 26, 56);
        this.body = new BrioCharacterBody2D(object, physics, { stepHeight: 6 });
    }

    /** Middle of the keeper. */
    get x() {
        return this.object.transform.position.x + 29;
    }

    /** Ground under the feet. */
    get feet() {
        return this.object.transform.position.y + 64;
    }

    placeAt(x, feet) {
        this.object.transform.position = { x: x - 29, y: feet - 64 };
        this.body.velocity.x = this.body.velocity.y = 0;
        this.#coyote = this.#buffer = this.#stun = 0;
    }

    pressJump() {
        this.#buffer = JUMP_BUFFER;
    }

    /** Whether an ember leaves the hand now. */
    throws() {
        if (this.#pause > 0 || this.#stun > 0) return false;
        this.#pause = THROW_PAUSE;
        this.onAction("throw");
        return true;
    }

    /** Takes a heart and pushes the keeper away from `fromX`. Returns whether it counted. */
    hurt(fromX) {
        if (this.safe > 0) return false;
        this.hearts--;
        this.safe = SAFE_TIME;
        this.#stun = STUN_TIME;
        this.body.velocity.x = this.x < fromX ? -260 : 260;
        this.body.velocity.y = -300;
        this.onAction("hurt");
        return true;
    }

    /** One fixed step, with the direction of the stick from -1 to 1. */
    step(dt, steer, holdsJump) {
        const { body } = this;
        const v = body.velocity;
        this.safe -= dt;
        this.#pause -= dt;
        this.#stun -= dt;
        if (this.#stun <= 0) {
            const most = ACCELERATION * dt;
            v.x += Math.max(-most, Math.min(most, steer * RUN_SPEED - v.x));
            if (steer !== 0) this.facing = Math.sign(steer);
        }
        v.y = Math.min(900, v.y + GRAVITY * (v.y < 0 && !holdsJump ? CUT_GRAVITY : 1) * dt);
        if (this.#buffer > 0 && this.#coyote > 0) {
            v.y = -JUMP_SPEED;
            this.#buffer = this.#coyote = 0;
            this.onAction("jump");
        }
        this.#buffer -= dt;
        this.#coyote -= dt;

        const wasOnFloor = body.isOnFloor;
        const fall = v.y;
        body.moveAndSlide(dt);
        if (body.isOnFloor) {
            this.#coyote = COYOTE_TIME;
            if (!wasOnFloor && fall > 200) this.onAction("land");
        }
        this.stride = body.isOnFloor && Math.abs(v.x) > 20 ? this.stride + Math.abs(v.x) * dt : 0;
    }

    /** Shows the state: which picture, which side, and a blink while nothing can hurt. */
    draw() {
        const { object, stride } = this;
        object.sprite =
            stride === 0 ? "spr_keeper0" : `spr_keeper${1 + (Math.floor(stride / 26) % 2)}`;
        object.transform.flip = { x: this.facing < 0, y: false };
        object.transform.opacity = this.safe > 0 && Math.floor(this.safe * 12) % 2 === 0 ? 0.45 : 1;
    }
}
