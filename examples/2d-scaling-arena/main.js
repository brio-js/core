// Scaling Arena: a duel whose camera zooms with the distance between the fighters, as sprite-scaling arcade boards did.
// Shows: BrioLayer.zoomFactor (each layer follows the zoom by its own amount), scale and scaleOrigin (hit punch),
// filter ("pixelated" or "smooth" per layer), a perspective floor that matches the zoom, and a brazier that grows past
// the camera. Without input both fighters are played by the computer.
import {
    BrioGame,
    BrioCamera2D,
    BrioLayer,
    BrioText,
    BrioSprite,
    BrioObject2D,
    BrioRasterPlane,
} from "../../dist/index.js";
import {
    CELL_H,
    CELL_W,
    LOOKS,
    POSE_NAMES,
    paintBrazier,
    paintFighter,
    paintFloor,
    paintMountains,
    paintShadow,
    paintSky,
    paintSolid,
    paintSpark,
    paintTemple,
} from "./art.js";

const WIDTH = 480;
const HEIGHT = 270;
/** Eye level of the arena: every layer zooms around it. */
const EYE = HEIGHT / 2;
/** World Y of the line the fighters stand on, how far it is under the eye, and the width of the arena. */
const DROP = 82;
const GROUND = EYE + DROP;
/** World Y of the foot of the temple, where the floor ends. */
const BACK = 176;
const ARENA = 960;
const NEAR_ZOOM = 1.45;
const FAR_ZOOM = 0.62;
/** Largest distance between the fighters: both stay inside the widest view. */
const MAX_GAP = 640;
const BAR_COLORS = { frame: "#1d1226", ghost: "#fff1b8", ember: "#e8543f", tide: "#3f8fe0" };

const query = new URLSearchParams(location.search);
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    fixedTimestep: 1 / 60,
    seed: 9,
    renderBackend: query.get("backend") ?? "auto",
});
game.rendering.mode = "pixelated";
game.useFullScreen("fit");
game.useKeyboard();
game.input
    .bind("left", "a", "ArrowLeft")
    .bind("right", "d", "ArrowRight")
    .bind("jump", "w", "ArrowUp")
    .bind("block", "s", "ArrowDown")
    .bind("punch", "j")
    .bind("kick", "k")
    .bind("scaling", "z")
    .bind("filter", "f");

// -> ASSETS
game.preload(() => {
    const sprites = [
        new BrioSprite("spr_sky", paintSky().toDataURL()),
        new BrioSprite("spr_mountains", paintMountains().toDataURL()),
        new BrioSprite("spr_temple", paintTemple().toDataURL()),
        new BrioSprite("spr_brazier", paintBrazier().toDataURL()),
        new BrioSprite("spr_spark", paintSpark().toDataURL()),
        new BrioSprite("spr_shadow", paintShadow().toDataURL()),
    ];
    for (const [name, color] of Object.entries(BAR_COLORS)) {
        sprites.push(new BrioSprite(`spr_bar_${name}`, paintSolid(color).toDataURL()));
    }
    for (const [id, look] of Object.entries(LOOKS)) {
        const strip = paintFighter(look).toDataURL();
        POSE_NAMES.forEach((pose, i) => {
            const sprite = new BrioSprite(`spr_${id}_${pose}`, strip);
            sprite.sourceRect = { x: i * CELL_W, y: 0, width: CELL_W, height: CELL_H };
            sprites.push(sprite);
        });
    }
    return sprites;
});

// -> LAYERS: from the sky, which ignores the zoom, to the braziers, which exaggerate it
const layer = (name, order, depth) =>
    new BrioLayer({
        name,
        order,
        scrollFactor: { x: depth, y: depth === 1 ? 1 : 0 },
        zoomFactor: depth,
    });
const layers = {
    sky: layer("sky", 0, 0),
    mountains: layer("mountains", 1, 0.3),
    temple: layer("temple", 2, 0.75),
    floor: layer("floor", 3, 0),
    fighters: layer("fighters", 4, 1),
    front: layer("front", 5, 1.5),
};
const camera = new BrioCamera2D("cam_arena");
const floor = new BrioRasterPlane("floor", paintFloor(), { projection: "perspective", fov: 80 });
layers.floor.addPlane(floor);

// -> FIGHTERS
const MOVES = {
    punch: { frames: ["punch0", "punch1", "punch1", "punch2"], rate: 13, reach: 50, damage: 8 },
    kick: { frames: ["kick0", "kick1", "kick1", "kick2"], rate: 10, reach: 62, damage: 12 },
};
const makeFighter = (id, x, facing) => ({
    id,
    x,
    y: 0,
    vx: 0,
    vy: 0,
    facing,
    state: "idle",
    time: 0,
    landed: false,
    health: 100,
    ghost: 100,
    plan: { action: "idle", until: 0 },
});
const ember = makeFighter("ember", 300, 1);
const tide = makeFighter("tide", 660, -1);
const fighters = [ember, tide];
const match = { round: 1, pause: 0, message: "ROUND 1", messageTime: 1.4, driven: false };
const effect = { x: 0, y: 0, time: 1, punch: 0, freeze: 0 };
const settings = { scaling: true };

// -> SCENE
/** Puts the pivot of `object` at a point: positions are top-left corners. */
function stand(object, x, y) {
    const { size, pivot, position } = object.transform;
    position.x = x - size.x * pivot.x;
    position.y = y - size.y * pivot.y;
}

const parts = {};
const texts = {
    names: new BrioText("txt_names", "EMBER", { size: 12, color: "#ffe9c4", weight: "bold" }),
    rival: new BrioText("txt_rival", "TIDE", {
        size: 12,
        color: "#d9f3ff",
        weight: "bold",
        align: "right",
    }),
    message: new BrioText("txt_message", "", {
        size: 34,
        color: "#fff1b8",
        weight: "bold",
        align: "center",
        strokeColor: "#3a1230",
        strokeWidth: 8,
    }),
    info: new BrioText("txt_info", "", {
        size: 10,
        color: "#ffffff",
        strokeColor: "#1d1226",
        strokeWidth: 3,
    }),
};
game.load(() => {
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    const objects = [];
    const add = (
        target,
        name,
        sprite,
        x,
        y,
        width,
        height,
        pivot = { x: 0.5, y: 1 },
        depth = 1,
    ) => {
        const object = new BrioObject2D(name, sprite, depth);
        object.transform.size = { x: width, y: height };
        object.transform.pivot = pivot;
        stand(object, x, y);
        target.addObject(object);
        objects.push(object);
        return object;
    };
    const corner = { x: 0, y: 0 };
    add(layers.sky, "obj_sky", "spr_sky", 0, 0, WIDTH, HEIGHT, corner);
    // Layers that scroll slower are wider than the part of the arena they stand behind
    for (let i = -1; i < 2; i++) {
        const x = 240 + (ARENA / 2 - 240) * 0.3 + i * 960;
        add(layers.mountains, `obj_mountains_${i + 1}`, "spr_mountains", x, 182, 960, 170);
    }
    const middle = 240 + (ARENA / 2 - 240) * 0.75;
    for (let i = -1; i < 2; i++) {
        add(layers.temple, `obj_temple_${i + 1}`, "spr_temple", middle + i * 960, BACK, 960, 220);
    }
    for (const fighter of fighters) {
        const shadow = add(
            layers.fighters,
            `obj_shadow_${fighter.id}`,
            "spr_shadow",
            0,
            GROUND,
            80,
            14,
            {
                x: 0.5,
                y: 0.5,
            },
        );
        const body = add(
            layers.fighters,
            `obj_${fighter.id}`,
            `spr_${fighter.id}_idle0`,
            0,
            0,
            CELL_W,
            CELL_H,
            { x: 0.5, y: 0.963 },
            2,
        );
        parts[fighter.id] = { shadow, body };
    }
    parts.spark = add(
        layers.fighters,
        "obj_spark",
        "spr_spark",
        0,
        0,
        48,
        48,
        { x: 0.5, y: 0.5 },
        3,
    );
    for (let i = 0; i < 4; i++) {
        const x = 240 + (i * (ARENA / 3) - 240) * 1.5;
        add(layers.front, `obj_brazier_${i}`, "spr_brazier", x, 330, 64, 120);
    }

    // Health bars: a dark frame, a slow white bar and the health itself
    const bar = (id, x, right) => {
        const pivot = { x: right ? 1 : 0, y: 0 };
        const solid = (name, sprite, width, inset, depth) => {
            const at = x + (right ? -inset : inset);
            return add(
                ui,
                `obj_${name}`,
                sprite,
                at,
                24 + inset,
                width,
                12 - inset * 2,
                pivot,
                depth,
            );
        };
        solid(`frame_${id}`, "spr_bar_frame", 184, 0, 1);
        parts[id].ghost = solid(`ghost_${id}`, "spr_bar_ghost", 180, 2, 2);
        parts[id].bar = solid(`bar_${id}`, `spr_bar_${id}`, 180, 2, 3);
    };
    bar("ember", 14, false);
    bar("tide", WIDTH - 14, true);
    texts.names.transform.position = { x: 14, y: 7 };
    texts.rival.transform.position = { x: WIDTH - 14 - texts.rival.transform.size.x, y: 7 };
    texts.info.transform.position = { x: 14, y: 42 };
    for (const text of Object.values(texts)) ui.addObject(text);
    return [camera, ...Object.values(layers), ui, ...Object.values(texts), ...objects];
});

// -> RULES
function enter(fighter, state) {
    fighter.state = state;
    fighter.time = 0;
    fighter.landed = false;
}

function strike(fighter, rival) {
    const move = MOVES[fighter.state];
    const frame = Math.floor(fighter.time * move.rate);
    if (frame >= move.frames.length) return enter(fighter, rival.health === 0 ? "win" : "idle");
    if (frame !== 1 || fighter.landed) return undefined;
    const gap = (rival.x - fighter.x) * fighter.facing;
    if (gap < 0 || gap > move.reach || rival.y < -50 || rival.state === "down") return undefined;
    fighter.landed = true;
    const blocked = rival.state === "block";
    rival.health = Math.max(0, rival.health - (blocked ? 1 : move.damage));
    rival.vx = fighter.facing * (blocked ? 90 : 210);
    if (!blocked) enter(rival, rival.health === 0 ? "down" : "hit");
    Object.assign(effect, {
        x: rival.x - fighter.facing * 16,
        y: GROUND + rival.y - (fighter.state === "kick" ? 70 : 84),
        time: 0,
        punch: blocked ? 0.25 : 1,
        freeze: blocked ? 0.03 : 0.07,
    });
    // The winner finishes the blow first: `updateFighter()` makes it cheer
    if (rival.health === 0) {
        Object.assign(match, { pause: 3.2, message: "K.O.", messageTime: 2.2 });
    }
    return undefined;
}

/** Input of the player, or a plan the computer keeps for a moment. */
function decide(fighter, rival) {
    const input = game.input;
    if (fighter === ember && match.driven) {
        return {
            walk: input.axis("left", "right"),
            jump: input.isDown("jump"),
            block: input.isDown("block"),
            attack: input.isDown("punch") ? "punch" : input.isDown("kick") ? "kick" : undefined,
        };
    }
    const gap = Math.abs(rival.x - fighter.x);
    const plan = fighter.plan;
    if (game.time > plan.until) {
        const roll = game.random.float(0, 1);
        plan.action =
            gap > 60 ? (roll < 0.74 ? "advance" : roll < 0.86 ? "jump" : "retreat") : undefined;
        plan.action ??=
            roll < 0.34 ? "punch" : roll < 0.58 ? "kick" : roll < 0.76 ? "block" : "retreat";
        const spans = {
            advance: 0.5,
            jump: 0.15,
            retreat: 1.1,
            punch: 0.2,
            kick: 0.25,
            block: 0.5,
        };
        plan.until = game.time + spans[plan.action] * game.random.float(0.7, 1.3);
    }
    const toward = Math.sign(rival.x - fighter.x);
    const near = gap < 47;
    return {
        walk: plan.action === "advance" && !near ? toward : plan.action === "retreat" ? -toward : 0,
        jump: plan.action === "jump",
        block: plan.action === "block",
        attack: MOVES[plan.action] ? plan.action : undefined,
    };
}

function updateFighter(fighter, rival, dt) {
    fighter.time += dt;
    const air = fighter.y < 0;
    const free = ["idle", "walk", "block"].includes(fighter.state);
    if (match.pause === 0 && match.messageTime < 0.7 && free && !air) {
        fighter.facing = rival.x >= fighter.x ? 1 : -1;
        const want = decide(fighter, rival);
        if (want.attack) {
            // Every attack steps in a little
            enter(fighter, want.attack);
            fighter.vx = fighter.facing * 70;
        } else if (want.jump) {
            enter(fighter, "jump");
            fighter.vy = -430;
            fighter.vx = want.walk * 170 || fighter.facing * 150;
        } else if (want.block) fighter.state = "block";
        else if (want.walk !== 0) {
            if (fighter.state !== "walk") enter(fighter, "walk");
            fighter.vx = want.walk * (want.walk === fighter.facing ? 165 : 130);
        } else if (fighter.state !== "idle") enter(fighter, "idle");
    } else if (match.pause > 0 && (fighter.state === "walk" || fighter.state === "block")) {
        enter(fighter, "idle");
    }
    if (MOVES[fighter.state]) strike(fighter, rival);
    if (fighter.state === "hit" && fighter.time > 0.32) enter(fighter, "idle");

    fighter.vy += air || fighter.vy < 0 ? 1150 * dt : 0;
    fighter.y = Math.min(0, fighter.y + fighter.vy * dt);
    if (fighter.y === 0 && fighter.vy > 0) {
        fighter.vy = 0;
        if (fighter.state === "jump") enter(fighter, "idle");
    }
    if (fighter.state !== "jump" && fighter.state !== "walk") fighter.vx *= Math.pow(0.0015, dt);
    fighter.x = Math.min(ARENA - 40, Math.max(40, fighter.x + fighter.vx * dt));
    fighter.ghost += (fighter.health - fighter.ghost) * Math.min(1, dt * 2.5);
}

function nextRound() {
    match.round++;
    Object.assign(match, { message: `ROUND ${match.round}`, messageTime: 1.4 });
    fighters.forEach((fighter, i) => {
        Object.assign(fighter, { x: i === 0 ? 300 : 660, y: 0, vx: 0, vy: 0, health: 100 });
        fighter.facing = i === 0 ? 1 : -1;
        enter(fighter, "idle");
    });
    // The fighters jump back to their corners, so the view does too
    zoom = 0.87;
}

game.fixedUpdate((updater, dt) => {
    const input = game.input;
    if (["left", "right", "jump", "punch", "kick", "block"].some((a) => input.isDown(a))) {
        match.driven = true;
    }
    effect.time += dt;
    effect.punch = Math.max(0, effect.punch - dt * 5);
    match.messageTime = Math.max(0, match.messageTime - dt);
    if (match.pause > 0) {
        match.pause = Math.max(0, match.pause - dt);
        if (match.pause === 0) nextRound();
    }
    // Both fighters hold still for a moment when a hit lands
    if (effect.freeze > 0) {
        effect.freeze -= dt;
        return;
    }
    updateFighter(ember, tide, dt);
    updateFighter(tide, ember, dt);
    // Bodies push each other apart
    const gap = tide.x - ember.x;
    if (Math.abs(gap) < 44 && ember.y > -60 && tide.y > -60) {
        const push = ((44 - Math.abs(gap)) / 2) * (gap >= 0 ? 1 : -1);
        ember.x -= push;
        tide.x += push;
    }
    // Nobody walks out of the widest view
    if (Math.abs(gap) > MAX_GAP) {
        const pull = ((Math.abs(gap) - MAX_GAP) / 2) * Math.sign(gap);
        ember.x += pull;
        tide.x -= pull;
    }
});

// -> VIEW
let zoom = 1;

/** Zoom that keeps both fighters in view, and the camera centered between them. */
function frameFight(dt) {
    const span = Math.abs(ember.x - tide.x) + 190;
    // A jump needs room over the heads as well
    const head = 36 - Math.min(ember.y, tide.y);
    const goal = settings.scaling
        ? Math.max(FAR_ZOOM, Math.min(NEAR_ZOOM, WIDTH / span, (EYE - 26) / head))
        : FAR_ZOOM;
    // Quick enough to keep a jumping head in view, slow otherwise
    const air = ember.y < 0 || tide.y < 0;
    zoom += (goal - zoom) * (1 - Math.pow(air && goal < zoom ? 1e-7 : 0.02, dt));
    const half = WIDTH / 2 / zoom;
    // A hit shakes the view sideways: through the camera and the floor alike, so the feet hold on
    const jolt = Math.sin(game.time * 85) * effect.punch * 4;
    const middle = Math.min(ARENA - half, Math.max(half, (ember.x + tide.x) / 2)) + jolt;
    camera.zoom = zoom;
    camera.position = { x: middle - half, y: EYE - EYE / zoom };

    // The floor is seen from the same eye: it starts at the foot of the temple and carries the fighters
    const top = (EYE + (BACK - EYE) * (1 + (zoom - 1) * layers.temple.zoomFactor)) / HEIGHT;
    floor.rect = { x: 0, y: top, width: 1, height: 1 - top };
    floor.horizon = (0.5 - top) / (1 - top);
    floor.height = DROP;
    // At this distance one plane pixel is `zoom` screen pixels, so the floor scales with the fighters' feet
    const distance = WIDTH / 2 / Math.tan((floor.fov * Math.PI) / 360) / zoom;
    floor.position = { x: middle, y: distance };
}

function poseOf(fighter) {
    const step = (names, rate) => names[Math.floor(fighter.time * rate) % names.length];
    if (MOVES[fighter.state]) {
        const move = MOVES[fighter.state];
        return move.frames[Math.min(move.frames.length - 1, Math.floor(fighter.time * move.rate))];
    }
    if (fighter.state === "walk") return step(["walk0", "walk1", "walk2", "walk3"], 9);
    if (fighter.state === "win") return step(["win0", "win1"], 4);
    return fighter.state === "idle" ? step(["idle0", "idle1"], 3) : fighter.state;
}

game.update((updater, dt) => {
    const input = game.input;
    if (input.isPressed("scaling")) settings.scaling = !settings.scaling;
    if (input.isPressed("filter")) {
        const smooth = layers.fighters.filter !== "smooth";
        for (const item of Object.values(layers)) item.filter = smooth ? "smooth" : undefined;
    }
    frameFight(dt);
    // A hit swells the fighters for an instant, around the ground line
    const swell = 1 + effect.punch * 0.06;
    layers.fighters.scaleOrigin = { x: 0.5, y: 0.5 + (DROP * zoom) / HEIGHT };
    layers.fighters.scale = { x: swell, y: swell };

    for (const fighter of fighters) {
        const { body, shadow, bar, ghost } = parts[fighter.id];
        body.sprite = `spr_${fighter.id}_${poseOf(fighter)}`;
        body.transform.flip = { x: fighter.facing < 0, y: false };
        stand(body, fighter.x, GROUND + fighter.y);
        const lift = 1 + fighter.y / 260;
        shadow.transform.size = { x: 80 * lift, y: 14 * lift };
        stand(shadow, fighter.x, GROUND);
        const edge = fighter === ember ? 16 : WIDTH - 16;
        bar.transform.size = { x: Math.max(0.01, 1.8 * fighter.health), y: 8 };
        stand(bar, edge, 26);
        ghost.transform.size = { x: Math.max(0.01, 1.8 * fighter.ghost), y: 8 };
        stand(ghost, edge, 26);
    }
    const spark = parts.spark.transform;
    spark.visibility = effect.time < 0.14;
    spark.rotation = effect.x;
    const size = 34 + effect.time * 260;
    spark.size = { x: size, y: size };
    stand(parts.spark, effect.x, effect.y);

    texts.message.text = match.messageTime > 0 ? match.message : "";
    texts.message.transform.position = { x: (WIDTH - texts.message.transform.size.x) / 2, y: 46 };
    texts.info.text =
        `zoom ${zoom.toFixed(2)}${settings.scaling ? "" : " (scaling off)"}   ${layers.fighters.filter ?? "pixelated"}   ` +
        `${game.renderStats.gpuSprites2D} gpu sprites${match.driven ? "" : "   demo play"}`;
});

window.brioGame = game;
window.arena = { ember, tide, match, settings, zoom: () => zoom };
