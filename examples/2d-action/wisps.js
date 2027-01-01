// The wisps: they hover where they live, follow the keeper when it comes near, and fade after two embers.
import { BrioLight2D, BrioObject2D } from "../../dist/index.js";

const SIGHT = 300;
const SPEED = 118;
const EMBERS_TO_FADE = 2;

export class Wisp {
    /** Embers it still takes; `0` is gone. */
    strength = EMBERS_TO_FADE;
    #home;
    #vx = 0;
    #vy = 0;
    #time;

    constructor(game, name, [x, y], phase) {
        this.#home = { x, y };
        this.#time = phase;
        this.object = new BrioObject2D(name, "spr_wisp0");
        this.object.tag = "wisp";
        this.object.transform.size = { x: 48, y: 52 };
        this.object.addCollisionMask("rectangle", "trigger", 12, 12, 24, 30);
        game.addObject(this.object);
        this.light = new BrioLight2D(`lgt_${name}`, { color: "#7fb4ff", energy: 0.7, range: 110 });
        game.addObject(this.light);
        this.reset();
    }

    get isGone() {
        return this.strength <= 0;
    }

    /** Middle of the wisp. */
    get x() {
        return this.object.transform.position.x + 24;
    }

    get y() {
        return this.object.transform.position.y + 26;
    }

    /** Back to where it lives, as strong as before. */
    reset() {
        this.strength = EMBERS_TO_FADE;
        this.#vx = this.#vy = 0;
        this.#show(true);
        this.#place(this.#home.x, this.#home.y);
    }

    /** An ember that flies toward `direction` hits it. */
    hit(direction) {
        this.strength--;
        this.#vx = direction * 260;
        this.#vy = -60;
        if (this.isGone) this.#show(false);
    }

    /** Draws back after it touched the keeper. */
    recoil(fromX) {
        this.#vx = this.x < fromX ? -220 : 220;
        this.#vy = -140;
    }

    step(dt, keeper) {
        if (this.isGone) return;
        this.#time += dt;
        const toX = keeper.x - this.x;
        const toY = keeper.feet - 36 - this.y;
        const distance = Math.hypot(toX, toY);
        let [aimX, aimY] = [this.#home.x - this.x, this.#home.y - this.y];
        let speed = Math.min(60, Math.hypot(aimX, aimY));
        if (distance < SIGHT) {
            [aimX, aimY, speed] = [toX, toY, SPEED];
        }
        const size = Math.hypot(aimX, aimY) || 1;
        // The speed follows the aim slowly, so a wisp glides past a keeper that steps aside
        const follow = 1 - Math.exp(-2.6 * dt);
        this.#vx += ((aimX / size) * speed - this.#vx) * follow;
        this.#vy += ((aimY / size) * speed - this.#vy) * follow;
        const bob = Math.cos(this.#time * 3) * 22;
        this.#place(this.x + this.#vx * dt, this.y + (this.#vy + bob) * dt);
        this.object.sprite = `spr_wisp${Math.floor(this.#time * 6) % 2}`;
        this.object.transform.flip = { x: toX < 0, y: false };
    }

    #place(x, y) {
        this.object.transform.position = { x: x - 24, y: y - 26 };
        this.light.transform.position = { x, y };
    }

    #show(visible) {
        this.object.transform.visibility = visible;
        this.light.transform.visibility = visible;
        if (this.object.collision) this.object.collision.enabled = visible;
    }
}
