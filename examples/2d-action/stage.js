// The stage as data, and the code that builds it. Pixels, with y growing down.
import { BrioLight2D, BrioObject2D, BrioRepeatedSprite, BrioShape2D } from "../../dist/index.js";
import { TUFTS } from "./art.js";

export const STAGE = 3000;
export const GROUND = 440;
/** Lower end of the stones: below the picture, which shakes. */
export const DEPTH = 560;

/** Solid banks, from left to right. The bog lies between them. */
const BANKS = [
    [0, 900],
    [1010, 1890],
    [2040, 3000],
];
/** The step under the crystal. */
const STEP = [2760, 2860];
const STEP_HEIGHT = 48;
/** Logs that can be jumped onto from below: middle, and height of the top. */
const LOGS = [
    [430, 352],
    [620, 276],
    [1210, 352],
    [1400, 276],
    [1610, 346],
    [1965, 372],
    [2260, 348],
    [2450, 272],
];
/** Lamps to light: middle and foot. */
const LAMPS = [
    [300, GROUND],
    [640, 276],
    [1400, 276],
    [1760, GROUND],
    [2460, 272],
];
/** Where the wisps hover. */
const WISPS = [
    [640, 180],
    [1130, 330],
    [1410, 170],
    [1700, 300],
    [1965, 250],
    [2240, 250],
    [2470, 150],
];
export const START = { x: 90, y: GROUND };
export const ALTAR = { x: 2810, y: 300 };

/** Adds `object` with its middle at `x` and its lower edge at `y`. */
function stand(game, object, x, y, width, height, layer) {
    object.transform.size = { x: width, y: height };
    object.transform.position = { x: x - width / 2, y: y - height };
    game.addObject(object, layer);
    return object;
}

/** Builds the stage in `game`, whose layers exist, and returns what the rules need. */
export function createStage(game, random) {
    stand(game, new BrioObject2D("obj_far", "spr_far"), 640, GROUND + 20, 1440, 260, "far");
    // The nearer row moves more with the camera, so it has to be wider
    stand(game, new BrioObject2D("obj_near", "spr_near"), 870, GROUND + 30, 1800, 240, "near");
    const bog = BrioShape2D.rectangle("obj_bog", STAGE, DEPTH - GROUND - 26, { fill: "#16203c" });
    bog.transform.position = { x: 0, y: GROUND + 26 };
    game.addObject(bog, "back");

    const block = (name, [from, to], top, bottom) => {
        const [width, height] = [to - from, bottom - top];
        const stone = new BrioRepeatedSprite(name, "spr_stone", { width, height });
        stone.transform.position = { x: from, y: top };
        stone.addCollisionMask("rectangle", "solid", 0, 0, width, height);
        game.addObject(stone, "back");
    };
    BANKS.forEach((bank, i) => block(`obj_bank_${i}`, bank, GROUND, DEPTH));
    block("obj_step", STEP, GROUND - STEP_HEIGHT, GROUND);
    LOGS.forEach(([x, top], i) => {
        const log = new BrioObject2D(`obj_log_${i}`, "spr_log");
        stand(game, log, x, top + 20, 160, 22, "back");
        log.addCollisionMask("rectangle", "solid", 0, 2, 160, 18);
        // Jumped through from below, and stood on
        if (log.collision) log.collision.oneWay = true;
    });

    const lamps = LAMPS.map(([x, y], i) => {
        const post = new BrioObject2D(`obj_lamp_${i}`, "spr_post");
        post.tag = "lamp";
        stand(game, post, x, y + 2, 42, 96, "back");
        // Only the glass, which is what an ember has to reach
        post.addCollisionMask("rectangle", "trigger", 5, 3, 32, 38);
        const flame = stand(
            game,
            new BrioObject2D(`obj_flame_${i}`, "spr_flame"),
            x,
            y - 60,
            20,
            23,
            "back",
        );
        flame.blendMode = "additive";
        flame.transform.visibility = false;
        const light = new BrioLight2D(`lgt_lamp_${i}`, { color: "#ffb765", energy: 0, range: 280 });
        light.transform.position = { x, y: y - 72 };
        game.addObject(light);
        return { post, flame, light, lit: false };
    });

    /** A reed of eight rows of cells, which the shader bends. */
    const reed = (name, sprite, x, y, size, layer, material) => {
        const object = new BrioObject2D(name, sprite);
        stand(game, object, x, y, 48 * size, 96 * size, layer);
        object.material = material;
        object.meshSprite = { columns: 1, rows: 8 };
    };
    for (const [from, to] of BANKS) {
        for (let x = from + 16, i = 0; x < to - 16; x += random.float(16, 34), i++) {
            const size = random.float(0.5, 0.9);
            reed(
                `obj_back_${from}_${i}`,
                `spr_back${i % TUFTS}`,
                x,
                GROUND + 4,
                size,
                "back",
                "mat_back",
            );
        }
    }
    // In front of everything, over the lower edge of the picture
    for (let x = 0, i = 0; x < STAGE; x += random.float(26, 60), i++) {
        const size = random.float(0.9, 1.5);
        const y = DEPTH + random.float(-14, 10);
        reed(`obj_front_${i}`, `spr_front${i % TUFTS}`, x, y, size, "front", "mat_front");
    }

    return { lamps, wisps: WISPS };
}

/** Whether there is a bank under `x`, with some room to both sides. */
export function isOverBank(x) {
    return BANKS.some(([from, to]) => x > from + 20 && x < to - 20);
}
