// What stays open all the time: the street scene with the gates, and the rules of which districts are loaded.
import { BrioObject3D } from "../../dist/index.js";
import { createDistrict, EAST, showThroughGate, WEST } from "./district.js";
import { ARCH, archZ, DISTRICT, GATE, PITCH, ROOMS } from "./layout.js";
import { STYLES } from "./styles.js";

/** How close the visitor must be for a gate to open, and how fast it moves. */
const GATE_REACH = 5.5;
const GATE_SPEED = 2.4;
/** The next district loads in the second half of this one, and the last one goes in the first half of the next. In the
 * band between both, nothing changes: a visitor who stands there does not make districts come and go. */
const LOAD_PAST = 0.5 * DISTRICT + 2;
const DROP_PAST = 0.5 * DISTRICT - 2;

const box = (name, material, at, size, isSolid = true) => {
    const object = new BrioObject3D(name, "mesh_box", material);
    object.transform.position = { x: at[0], y: at[1], z: at[2] };
    object.transform.scale = { x: size[0], y: size[1], z: size[2] };
    // A collider has the scale of its object
    if (isSolid)
        object.addCollider3D("box", "solid", { x: -0.5, y: -0.5, z: -0.5 }, { x: 1, y: 1, z: 1 });
    return object;
};

export class Street {
    /** Names of the letterboxes that have their letter. */
    delivered = new Set();
    /** Scenes of the districts, from west to east. */
    districts = STYLES.map((style, index) => createDistrict(index, style, this.delivered));
    /** District the visitor is in. */
    current = 0;
    gates = [];
    #game;
    #wanted = new Set();
    #leaving = new Set();

    constructor(game) {
        this.#game = game;
        for (const scene of this.districts) game.addScene(scene);
    }

    /** The gatehouses between the districts. */
    build() {
        const objects = [];
        for (let i = 0; i < this.districts.length - 1; i++) {
            const x = i * PITCH + DISTRICT + GATE / 2;
            const z = archZ(ROOMS);
            const side = ARCH.width / 2 + 0.15;
            const door = box(
                `gate_${i}`,
                "mat_gate",
                [x, ARCH.height / 2, z],
                [0.16, ARCH.height, ARCH.width],
            );
            this.gates.push({ x, door, open: 0, linked: false });
            objects.push(
                door,
                box(
                    `gate_${i}_floor`,
                    "mat_gatehouse",
                    [x, -0.25, z],
                    [GATE + 0.02, 0.5, ARCH.width + 0.6],
                ),
                box(
                    `gate_${i}_roof`,
                    "mat_gatehouse",
                    [x, ARCH.height + 0.15, z],
                    [GATE, 0.3, ARCH.width + 0.6],
                ),
                box(
                    `gate_${i}_north`,
                    "mat_gatehouse",
                    [x, ARCH.height / 2, z - side],
                    [GATE, ARCH.height, 0.3],
                ),
                box(
                    `gate_${i}_south`,
                    "mat_gatehouse",
                    [x, ARCH.height / 2, z + side],
                    [GATE, ARCH.height, 0.3],
                ),
            );
        }
        return objects;
    }

    /** Whether a district is there, and not on its way out. */
    isOpen(index) {
        const scene = this.districts[index];
        return this.#game.scenes.isOpen(scene.name) && !this.#leaving.has(scene);
    }

    /** One fixed step, with the visitor at `x`. */
    step(dt, x) {
        const { districts, gates } = this;
        this.current = Math.max(0, Math.min(districts.length - 1, Math.floor(x / PITCH)));
        const along = x - this.current * PITCH;
        for (let i = 0; i < districts.length; i++) {
            const away = i - this.current;
            if (away === 0) this.#want(i, true);
            else if (Math.abs(away) > 1) this.#want(i, false);
            else {
                // How far the visitor is toward that end of the district
                const toward = away > 0 ? along : DISTRICT - along;
                if (toward > LOAD_PAST) this.#want(i, true);
                else if (toward < DROP_PAST) this.#want(i, false);
            }
        }

        for (let i = 0; i < gates.length; i++) {
            const gate = gates[i];
            const ready = this.isOpen(i) && this.isOpen(i + 1);
            const opens = ready && Math.abs(x - gate.x) < GATE_REACH;
            gate.open = Math.max(0, Math.min(1, gate.open + (opens ? dt : -dt) * GATE_SPEED));
            gate.door.transform.position.y = ARCH.height * (0.5 + gate.open);
            // Through a closed gate there is nothing to see, so nothing behind it is drawn
            const linked = ready && gate.open > 0;
            if (linked === gate.linked) continue;
            gate.linked = linked;
            showThroughGate(districts[i], EAST, linked);
            showThroughGate(districts[i + 1], WEST, linked);
        }
    }

    /** Asks for a district, or lets it go. */
    #want(index, wanted) {
        const scene = this.districts[index];
        if (this.#wanted.has(scene) === wanted) return;
        const { scenes } = this.#game;
        if (wanted) {
            this.#wanted.add(scene);
            scenes.load(scene.name, { mode: "additive" });
        } else {
            this.#wanted.delete(scene);
            this.#leaving.add(scene);
            scenes.unload(scene.name).finally(() => this.#leaving.delete(scene));
        }
    }
}
