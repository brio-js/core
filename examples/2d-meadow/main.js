// Meadow: a walk through grass that bends with the wind and makes way for the walker.
// Shows: `meshSprite` (sprites with a grid that a shader can bend), `game.interaction` (what shaders react to),
// `game.shaderGlobals` (one wind for every shader), the include <brio/sway>, and flowers that remember being touched,
// with a `BrioSpring` each: a shader has no memory, so what swings after a touch is a few lines of the game.
import {
    BrioCamera2D,
    BrioGame,
    BrioLayer,
    BrioMaterial,
    BrioObject2D,
    BrioRandom,
    BrioSprite,
    BrioSpriteSheet,
    BrioSpring,
} from "../../dist/index.js";
import { svgSprite } from "../shared/procedural-assets.js";
import { growing } from "./shader.js";

const WIDTH = 960;
const HEIGHT = 540;
/** Width of the meadow, and the line its walker stands on. */
const MEADOW = 2400;
const GROUND = 430;
const SPEED = 190;

const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    dimension: "2d",
    renderBackend:
        /** @type {any} */ (new URLSearchParams(location.search).get("backend")) ?? "auto",
});
game.background.color = "linear-gradient(#f6c98f, #fbe9c0)";
game.useKeyboard();
const random = new BrioRandom(11);

// -> ART
const TUFTS = 4;
const TUFT_WIDTH = 56;
const TUFT_HEIGHT = 84;

/** One picture with tufts of blades side by side, in the two greens of `colors`. */
function tufts(colors) {
    let body = "";
    for (let tuft = 0; tuft < TUFTS; tuft++) {
        for (let i = 0; i < 7; i++) {
            const x = tuft * TUFT_WIDTH + 12 + i * 5.3;
            const top = TUFT_HEIGHT * random.float(0.05, 0.5);
            const lean = random.float(-7, 7);
            const middle = (TUFT_HEIGHT + top) / 2;
            body += `<path d="M${x - 2.6} ${TUFT_HEIGHT} Q${x - 2} ${middle} ${x + lean} ${top} Q${x + 2.4} ${middle} ${x + 2.6} ${TUFT_HEIGHT} Z" fill="${colors[i % 2]}"/>`;
        }
    }
    return svgSprite(TUFT_WIDTH * TUFTS, TUFT_HEIGHT, body);
}

const petals = Array.from(
    { length: 9 },
    (_, i) =>
        `<ellipse cx="24" cy="9" rx="5" ry="9" fill="#d8572a" transform="rotate(${i * 40} 24 22)"/>`,
).join("");
const FLOWER = `<path d="M24 24 Q21 80 24 130" stroke="#4b7a35" stroke-width="4" fill="none"/>
<path d="M23 92 Q8 84 5 68 Q22 70 24 92 Z" fill="#5d9142"/>${petals}<circle cx="24" cy="22" r="8" fill="#5a2d1a"/>`;

const WALKER = `<path d="M14 24 L10 3 L26 15 Z M42 15 L57 3 L54 24 Z" fill="#8c4a2f"/>
<ellipse cx="33" cy="34" rx="25" ry="22" fill="#b4613c"/><ellipse cx="38" cy="42" rx="14" ry="11" fill="#f3dcc0"/>
<circle cx="35" cy="31" r="3" fill="#2a1a14"/><circle cx="50" cy="31" r="3" fill="#2a1a14"/>
<path d="M40 37 h6 l-3 4 Z" fill="#2a1a14"/><path d="M19 54 v8 h8 v-8 M40 54 v8 h8 v-8" fill="#8c4a2f"/>`;

/** A row of hills, as wide as the view and a half. */
function hills(color, height, waves) {
    let line = `M0 ${height}`;
    for (let x = 0; x <= 1440; x += 20) {
        const y =
            height * (0.45 + 0.22 * Math.sin(x / waves) + 0.14 * Math.sin(x / (waves * 0.43)));
        line += ` L${x} ${y.toFixed(1)}`;
    }
    return svgSprite(1440, height, `<path d="${line} L1440 ${height} Z" fill="${color}"/>`);
}

const back = new BrioSpriteSheet("sht_back", tufts(["#7fa255", "#8fb062"]), TUFT_WIDTH, 84, TUFTS);
const front = new BrioSpriteSheet(
    "sht_front",
    tufts(["#4d7d38", "#5f9244"]),
    TUFT_WIDTH,
    84,
    TUFTS,
);
const cells = Array.from({ length: TUFTS }, (_, i) => i);

game.preload(() => [
    growing,
    new BrioMaterial("mat_grass", { shader: growing, parameters: { uShade: 0.55 } }),
    new BrioMaterial("mat_flower", { shader: growing, parameters: { uShade: 0.8 } }),
    ...cells.map((i) => back.createSprite(`spr_back${i}`, i)),
    ...cells.map((i) => front.createSprite(`spr_front${i}`, i)),
    new BrioSprite("spr_flower", svgSprite(48, 130, FLOWER)),
    new BrioSprite("spr_walker", svgSprite(64, 62, WALKER)),
    new BrioSprite("spr_far", hills("#e3b27c", 200, 210)),
    new BrioSprite("spr_near", hills("#b9b071", 170, 130)),
    new BrioSprite("spr_soil", svgSprite(8, 8, `<rect width="8" height="8" fill="#2c4820"/>`)),
]);

// -> MEADOW
for (const [name, order, factor] of /** @type {const} */ ([
    ["far", -4, 0.1],
    ["near", -3, 0.25],
])) {
    game.addLayer(
        new BrioLayer({ name, order, policy: "parallax", scrollFactor: { x: factor, y: 1 } }),
    );
}
game.addLayer(new BrioLayer({ name: "back", order: -1 }));
game.addLayer(new BrioLayer({ name: "front", order: 1 }));

/** Adds a sprite that stands at (`x`, `y`), its middle and its lower edge. */
function stand(name, sprite, x, y, width, height, layer) {
    const object = new BrioObject2D(name, sprite);
    object.transform.size = { x: width, y: height };
    object.transform.position = { x: x - width / 2, y: y - height };
    game.addObject(object, layer);
    return object;
}

/** The same for a plant: eight rows of cells bend smoothly, one could only lean. */
function plant(name, sprite, x, y, width, height, layer, material) {
    const object = stand(name, sprite, x, y, width, height, layer);
    object.material = material;
    object.meshSprite = { columns: 1, rows: 8 };
    return object;
}

const walker = new BrioObject2D("obj_walker", "spr_walker");
const walk = { x: 380, height: 0, rise: 0, facing: 1, driven: false, stride: 0 };
const camera = new BrioCamera2D("cam");
camera.setBounds(0, 0, MEADOW, HEIGHT);

/** Flowers with the spring that turns them. */
const flowers = [];

game.load(() => {
    stand("obj_far", "spr_far", 620, GROUND - 20, 1440, 200, "far");
    stand("obj_near", "spr_near", 660, GROUND, 1440, 170, "near");
    stand("obj_soil", "spr_soil", MEADOW / 2, HEIGHT, MEADOW, HEIGHT - GROUND + 12, "back");

    for (let x = 0, i = 0; x < MEADOW; x += random.float(7, 12), i++) {
        const size = random.float(0.8, 1.3);
        const sprite = `spr_back${i % TUFTS}`;
        const y = GROUND + random.float(0, 8);
        plant(`obj_back${i}`, sprite, x, y, 56 * size, 84 * size, "back", "mat_grass");
    }
    for (let i = 0; i < 16; i++) {
        const x = 160 + i * 140 + random.float(-40, 40);
        const size = random.float(0.8, 1.15);
        const flower = plant(
            `obj_flower${i}`,
            "spr_flower",
            x,
            GROUND + 14,
            48 * size,
            130 * size,
            undefined,
            "mat_flower",
        );
        flower.transform.pivot = { x: 0.5, y: 1 };
        flowers.push({
            flower,
            x,
            touched: false,
            swing: new BrioSpring({ frequency: 1.3, damping: 0.12 }),
        });
    }
    for (let row = 0; row < 4; row++) {
        for (let x = 0, i = 0; x < MEADOW; x += random.float(14, 24), i++) {
            const size = random.float(0.55, 0.9);
            const y = GROUND + 34 + row * 30 + random.float(0, 14);
            plant(
                `obj_front${row}_${i}`,
                `spr_front${i % TUFTS}`,
                x,
                y,
                56 * size,
                84 * size,
                "front",
                "mat_grass",
            );
        }
    }

    walker.transform.size = { x: 64, y: 62 };
    game.addObject(walker);
    // Everything that grows makes way for the walker
    game.interaction.add(walker, { radius: 92, strength: 0.9 });
    return [camera];
});

// -> WIND
const WINDS = [
    ["Calm", 3],
    ["Breeze", 12],
    ["Gale", 30],
];
const wind = new BrioSpring({ frequency: 0.5 }).reset(WINDS[1][1]);
const buttons = WINDS.map(([label, strength], i) => {
    const button = document.createElement("button");
    button.textContent = `${i + 1} ${label}`;
    button.setAttribute("aria-pressed", String(i === 1));
    button.addEventListener("click", () => {
        wind.target = Number(strength);
        buttons.forEach((other) => other.setAttribute("aria-pressed", String(other === button)));
    });
    document.getElementById("winds")?.append(button);
    return button;
});

// -> LOOP
game.update((_, dt) => {
    const keys = game.keyboard;
    for (let i = 0; i < buttons.length; i++) {
        if (keys.isPressed(/** @type {any} */ (String(i + 1)))) buttons[i].click();
    }
    // One value for every shader with a `uWind`
    game.shaderGlobals.set("uWind", wind.update(dt));

    let steer = Number(keys.isDown("ArrowRight")) - Number(keys.isDown("ArrowLeft"));
    if (steer !== 0 || keys.isDown(" ")) walk.driven = true;
    // Until somebody plays, the walker goes from one end to the other
    if (!walk.driven) {
        if (walk.x > MEADOW - 200) walk.facing = -1;
        if (walk.x < 200) walk.facing = 1;
        steer = walk.facing;
    }
    if (steer !== 0) walk.facing = steer;
    walk.x = Math.max(40, Math.min(MEADOW - 40, walk.x + steer * SPEED * dt));
    if (walk.height === 0 && keys.isDown(" ")) walk.rise = 430;
    walk.rise -= 1100 * dt;
    walk.height = Math.max(0, walk.height + walk.rise * dt);
    if (walk.height === 0) walk.rise = 0;
    walk.stride = steer === 0 || walk.height > 0 ? 0 : walk.stride + dt * 11;
    const bob = Math.abs(Math.sin(walk.stride)) * 7;
    walker.transform.position = { x: walk.x - 32, y: GROUND + 16 - 62 - walk.height - bob };
    walker.transform.flip = { x: walk.facing < 0, y: false };
    camera.position = { x: walk.x - WIDTH / 2, y: 0 };

    for (const plant of flowers) {
        const touched = Math.abs(walk.x - plant.x) < 26 && walk.height < 90;
        if (touched && !plant.touched) plant.swing.velocity += walk.facing * 2.6;
        plant.touched = touched;
        plant.flower.transform.rotation = plant.swing.update(dt);
    }
});

Object.assign(window, { brioGame: game, meadow: { walk, flowers, wind } });
