// Raster Rally: a race on one flat picture seen in perspective, the way 16-bit consoles drew racing tracks.
// Shows: BrioRasterPlane in perspective (track) and affine (skyline, turning minimap), sprites standing on the plane
// with place(), per-line effects with onLine (heat haze), fog, and a camera that lifts into the air.
import {
    BrioGame,
    BrioLayer,
    BrioText,
    BrioSprite,
    BrioObject2D,
    BrioRasterPlane,
} from "../../dist/index.js";
import {
    BOOSTS,
    CRAFT_CELL,
    CRAFT_VIEWS,
    ROUTE,
    TRACK_SIZE,
    paintCraft,
    paintDot,
    paintPylon,
    paintShadow,
    paintSkyline,
    paintTrack,
    paintTree,
} from "./art.js";

const WIDTH = 480;
const HEIGHT = 270;
const HORIZON = 0.36;
/** Sample of the route where the start line is painted. */
const START_LINE = 4;

const query = new URLSearchParams(location.search);
const game = new BrioGame({
    width: WIDTH,
    height: HEIGHT,
    container: document.getElementById("game"),
    fixedTimestep: 1 / 60,
    seed: 5,
    renderBackend: query.get("backend") ?? "auto",
});
game.background.color = "#7db9e8";
game.rendering.mode = "pixelated";
game.useFullScreen("fit");
game.useKeyboard();
game.input
    .bind("left", "ArrowLeft", "a")
    .bind("right", "ArrowRight", "d")
    .bind("gas", "ArrowUp", "w")
    .bind("brake", "ArrowDown", "s")
    .bind("boost", " ")
    .bind("down", "q")
    .bind("up", "e")
    .bind("view", "v")
    .bind("lines", "l")
    .bind("filter", "f");

const RACERS = [
    { id: "you", body: "#e8543f", trim: "#f5d76b" },
    { id: "teal", body: "#2bb6a8", trim: "#f2f4f8" },
    { id: "plum", body: "#8b5fd0", trim: "#f2a65a" },
    { id: "gold", body: "#e0a92e", trim: "#3a4a7a" },
    { id: "mint", body: "#8ed081", trim: "#c0394b" },
    { id: "snow", body: "#dfe6f0", trim: "#3f74d1" },
];

/** Size of a marker of the minimap. */
const DOT = 7;

// -> ASSETS
game.preload(() => {
    const sprites = [
        new BrioSprite("spr_tree", paintTree().toDataURL()),
        new BrioSprite("spr_pylon", paintPylon().toDataURL()),
        new BrioSprite("spr_shadow", paintShadow().toDataURL()),
    ];
    for (const racer of RACERS) {
        const strip = paintCraft(racer.body, racer.trim).toDataURL();
        for (let view = 0; view < CRAFT_VIEWS; view++) {
            const sprite = new BrioSprite(`spr_${racer.id}_${view}`, strip);
            sprite.sourceRect = {
                x: view * CRAFT_CELL,
                y: 0,
                width: CRAFT_CELL,
                height: CRAFT_CELL,
            };
            sprites.push(sprite);
        }
        sprites.push(new BrioSprite(`spr_dot_${racer.id}`, paintDot(racer.body).toDataURL()));
    }
    return sprites;
});

// -> PLANES
const trackArt = paintTrack(game.random);
const skyline = new BrioRasterPlane("skyline", paintSkyline(game.random), {
    rect: { x: 0, y: 0, width: 1, height: HORIZON },
    origin: { x: 0.5, y: 1 },
    position: { x: 0, y: 128 },
});
const track = new BrioRasterPlane("track", trackArt, {
    projection: "perspective",
    rect: { x: 0, y: HORIZON, width: 1, height: 1 - HORIZON },
    height: 30,
    fov: 72,
    fog: { color: "#f4dfb8", start: 260, end: 900 },
});
const minimap = new BrioRasterPlane("minimap", trackArt, {
    rect: { x: 0.8, y: 0.05, width: 0.18, height: 0.18 * (WIDTH / HEIGHT) },
    scale: { x: 0.11, y: 0.11 },
    filter: "smooth",
});

// -> RACERS: a position on the plane, a heading and a speed
const racers = RACERS.map((look, i) => {
    const index = (ROUTE.length - i * 2) % ROUTE.length;
    const at = ROUTE[index];
    const next = ROUTE[(index + 1) % ROUTE.length];
    return {
        ...look,
        x: at.x + (i % 2 === 0 ? -14 : 14),
        y: at.y,
        heading: Math.atan2(next.x - at.x, at.y - next.y),
        speed: 0,
        boost: 0,
        target: 2,
        lap: 0,
        pace: 128 + i * 5,
        lane: ((i * 37) % 44) - 22,
    };
});
const player = racers[0];
const view = { mode: "race", height: 30, haze: 0, steer: 0, driven: false };
const camera = { x: player.x, y: player.y, angle: player.heading };

// -> SCENE
const scenery = [];
const crafts = [];
const dots = [];
const hud = new BrioText("txt_hud", "", {
    size: 11,
    color: "#ffffff",
    strokeColor: "#1a2036",
    strokeWidth: 3,
});
game.load(() => {
    const back = new BrioLayer({ name: "back", order: 0 });
    back.addPlane(skyline);
    back.addPlane(track);
    // Sprites placed on a plane are in screen coordinates
    const stand = new BrioLayer({ name: "stand", order: 10, scrollFactor: { x: 0, y: 0 } });
    // Shadows lie on the ground, under everything that stands on it
    const ground = new BrioLayer({ name: "ground", order: 5, scrollFactor: { x: 0, y: 0 } });
    const map = new BrioLayer({ name: "map", order: 20, scrollFactor: { x: 0, y: 0 } });
    map.addPlane(minimap);
    const ui = new BrioLayer({ name: "ui", order: 100, policy: "ui" });
    hud.transform.position = { x: 8, y: 7 };
    ui.addObject(hud);

    const add = (layer, name, sprite, width, height, pivotY = 1) => {
        const object = new BrioObject2D(name, sprite);
        object.transform.size = { x: width, y: height };
        object.transform.pivot = { x: 0.5, y: pivotY };
        layer.addObject(object);
        return object;
    };
    // Trees keep off the road; pylons stand on its outer edge
    for (let i = 0; scenery.length < 90 && i < 900; i++) {
        const point = { x: game.random.float(0, TRACK_SIZE), y: game.random.float(0, TRACK_SIZE) };
        const clear = ROUTE.every((p) => Math.hypot(p.x - point.x, p.y - point.y) > 72);
        const dry = Math.hypot(point.x - 500, point.y - 600) > 140;
        if (!clear || !dry) continue;
        const name = `obj_tree_${scenery.length}`;
        scenery.push({ point, object: add(stand, name, "spr_tree", 36, 48) });
    }
    for (let i = 0; i < ROUTE.length; i += 12) {
        const p = ROUTE[i];
        const q = ROUTE[(i + 1) % ROUTE.length];
        const length = Math.hypot(q.x - p.x, q.y - p.y);
        const point = {
            x: p.x + ((q.y - p.y) / length) * 56,
            y: p.y - ((q.x - p.x) / length) * 56,
        };
        scenery.push({ point, object: add(stand, `obj_pylon_${i}`, "spr_pylon", 9, 24) });
    }
    for (const racer of racers) {
        crafts.push({
            racer,
            shadow: add(ground, `obj_shadow_${racer.id}`, "spr_shadow", 20, 6, 0.5),
            body: add(stand, `obj_${racer.id}`, `spr_${racer.id}_0`, 28, 28, 0.72),
        });
        dots.push(add(map, `obj_dot_${racer.id}`, `spr_dot_${racer.id}`, DOT, DOT, 0.5));
    }
    const objects = [...scenery.map((s) => s.object), ...dots];
    for (const craft of crafts) objects.push(craft.shadow, craft.body);
    return [back, ground, stand, map, ui, hud, ...objects];
});

// -> LINE EFFECTS: they run for every screen line of the track
track.onLine = (line) => {
    if (view.haze > 0) {
        // Boosting bends the far lines, as hot air would
        const far = 1 - line.y / (HEIGHT * (1 - HORIZON));
        const shift = Math.sin(line.y * 0.45 + game.time * 20) * view.haze * far * 7;
        line.u += line.du * shift;
        line.v += line.dv * shift;
    }
};

// -> SIMULATION
const wrap = (angle) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** Distance from the middle of the road. */
function offRoad(x, y) {
    let best = Infinity;
    for (const p of ROUTE) best = Math.min(best, (p.x - x) ** 2 + (p.y - y) ** 2);
    return Math.sqrt(best);
}

function follow(racer, dt) {
    const goal = ROUTE[racer.target];
    const next = ROUTE[(racer.target + 1) % ROUTE.length];
    const length = Math.hypot(next.x - goal.x, next.y - goal.y);
    const x = goal.x - ((next.y - goal.y) / length) * racer.lane;
    const y = goal.y + ((next.x - goal.x) / length) * racer.lane;
    // Heading 0 looks up the picture and grows clockwise, like the plane's angle
    const turn = wrap(Math.atan2(x - racer.x, racer.y - y) - racer.heading);
    racer.heading += Math.max(-2.6 * dt, Math.min(2.6 * dt, turn));
    racer.speed += (racer.pace * (1 - Math.min(0.45, Math.abs(turn))) - racer.speed) * dt * 1.6;
    return turn;
}

function advance(racer) {
    // A wide turn may miss a point of the route: any of the next ones counts too
    for (let ahead = 0; ahead < 24; ahead++) {
        const goal = ROUTE[(racer.target + ahead) % ROUTE.length];
        if (Math.hypot(goal.x - racer.x, goal.y - racer.y) > 46) continue;
        for (let i = 0; i <= ahead; i++) {
            racer.target = (racer.target + 1) % ROUTE.length;
            if (racer.target === START_LINE + 1) racer.lap++;
        }
        return;
    }
}

const inside = (v) => ((v % TRACK_SIZE) + TRACK_SIZE) % TRACK_SIZE;
const near = { x: 0, y: 0 };

/** The copy of a point closest to `center`: the picture repeats, and what stands on it repeats with it. */
function closest(point, center = camera) {
    near.x = point.x + Math.round((center.x - point.x) / TRACK_SIZE) * TRACK_SIZE;
    near.y = point.y + Math.round((center.y - point.y) / TRACK_SIZE) * TRACK_SIZE;
    return near;
}

game.fixedUpdate((updater, dt) => {
    const input = game.input;
    const steer = input.axis("left", "right");
    const gas = input.isDown("gas");
    if (steer !== 0 || gas || input.isDown("brake")) view.driven = true;

    for (const racer of racers) {
        if (racer === player && view.driven) {
            racer.heading += steer * 2.1 * dt * Math.min(1, racer.speed / 60);
            const grip = offRoad(racer.x, racer.y) > 44 ? 0.45 : 1;
            const goal = gas ? 165 * grip : input.isDown("brake") ? -30 : 0;
            racer.speed += (goal - racer.speed) * dt * (gas ? 1.1 : 1.6);
            view.steer += (steer - view.steer) * Math.min(1, dt * 9);
        } else {
            const turn = follow(racer, dt);
            if (racer === player) {
                view.steer += (Math.max(-1, Math.min(1, turn * 3)) - view.steer) * dt * 6;
            }
        }
        for (const index of BOOSTS) {
            const pad = ROUTE[index];
            if (Math.hypot(pad.x - racer.x, pad.y - racer.y) < 26) racer.boost = 1.1;
        }
        if (racer === player && input.isDown("boost")) racer.boost = Math.max(racer.boost, 0.25);
        racer.boost = Math.max(0, racer.boost - dt);
        const speed = racer.speed * (racer.boost > 0 ? 1.55 : 1);
        racer.x = inside(racer.x + Math.sin(racer.heading) * speed * dt);
        racer.y = inside(racer.y - Math.cos(racer.heading) * speed * dt);
        advance(racer);
    }
});

// -> VIEW
const spot = { x: 0, y: 0, scale: 1, distance: 0 };

function drawCamera(dt) {
    const input = game.input;
    if (input.isPressed("view")) view.mode = view.mode === "race" ? "map" : "race";
    if (input.isPressed("lines")) track.lines = track.lines === 0 ? 56 : 0;
    if (input.isPressed("filter")) {
        track.filter = track.filter === "smooth" ? "pixelated" : "smooth";
    }
    view.height = Math.min(150, Math.max(14, view.height + input.axis("down", "up") * 120 * dt));
    view.haze += ((player.boost > 0 ? 1 : 0) - view.haze) * Math.min(1, dt * 6);

    const ease = 1 - Math.pow(0.001, dt);
    camera.angle += wrap(player.heading - camera.angle) * ease;
    camera.x = player.x;
    camera.y = player.y;

    if (view.mode === "race") {
        track.projection = "perspective";
        track.rect = { x: 0, y: HORIZON, width: 1, height: 1 - HORIZON };
        track.height = view.height;
        track.fov = 72 + view.haze * 14;
        track.angle = camera.angle;
        // The camera hangs behind the craft, farther back when higher, so the craft keeps its place on the screen
        const back = view.height * 2.07;
        const clear = Math.max(1, view.height / 30);
        track.fog = {
            color: "#f4dfb8",
            // No farther than the copies of the trees reach, so high views have no bare ground
            start: Math.min(420, 260 * clear),
            end: Math.min(1250, 900 * Math.sqrt(clear) + 260 * clear - 260),
        };
        track.position = {
            x: camera.x - Math.sin(camera.angle) * back,
            y: camera.y + Math.cos(camera.angle) * back,
        };
        skyline.visible = true;
        // One turn of the camera scrolls the whole picture
        skyline.position = { x: (camera.angle / (Math.PI * 2)) * 1024, y: 128 };
    } else {
        // The same picture from above, turning and zooming with the speed
        track.projection = "affine";
        track.rect = { x: 0, y: 0, width: 1, height: 1 };
        track.origin = { x: 0.5, y: 0.68 };
        const zoom = 1.5 - player.speed / 260;
        track.scale = { x: zoom, y: zoom };
        track.angle = camera.angle;
        track.position = { x: camera.x, y: camera.y };
        skyline.visible = false;
    }
    minimap.angle = camera.angle;
    minimap.position = { x: camera.x, y: camera.y };
}

game.update((updater, dt) => {
    drawCamera(dt);
    track.layout(WIDTH, HEIGHT);
    minimap.layout(WIDTH, HEIGHT);

    const { start, end } = track.fog;
    // One copy of each tree is drawn, so the copies are chosen around a point ahead of the camera
    const ahead = view.mode === "race" ? 330 : 0;
    const center = {
        x: camera.x + Math.sin(camera.angle) * ahead,
        y: camera.y - Math.cos(camera.angle) * ahead,
    };
    for (const item of scenery) {
        const point = closest(item.point, center);
        if (!track.place(item.object, point) || view.mode !== "race") {
            item.object.transform.opacity = 1;
            continue;
        }
        // Sprites fade out where the fog hides the ground they stand on, and before they change to another copy
        track.project(point, spot);
        const fog = (spot.distance - start) / (end - start);
        const away = Math.max(Math.abs(point.x - center.x), Math.abs(point.y - center.y));
        const edge = (TRACK_SIZE / 2 - away) / 110;
        item.object.transform.opacity = Math.min(1, Math.max(0, Math.min(1.6 - fog * 1.6, edge)));
    }
    for (let i = 0; i < crafts.length; i++) {
        const { racer, body, shadow } = crafts[i];
        const hover = 3 + Math.sin(game.time * 7 + i) * 0.8;
        track.place(shadow, closest(racer));
        track.place(body, closest(racer), view.mode === "race" ? hover : 0);
        const relative = racer.heading - camera.angle + (racer === player ? view.steer * 0.35 : 0);
        const turns = Math.round((relative / (Math.PI * 2)) * CRAFT_VIEWS);
        body.sprite = `spr_${racer.id}_${((turns % CRAFT_VIEWS) + CRAFT_VIEWS) % CRAFT_VIEWS}`;
        body.transform.rotation = racer === player ? view.steer * 0.08 : 0;

        // Dots stay inside the minimap
        minimap.project(closest(racer), spot);
        const dot = dots[i];
        dot.transform.position = { x: spot.x - DOT / 2, y: spot.y - DOT / 2 };
        dot.transform.visibility =
            spot.x > WIDTH * 0.8 && spot.x < WIDTH * 0.98 && spot.y > 14 && spot.y < 100;
    }

    const stats = game.renderStats;
    hud.text =
        `RASTER RALLY  lap ${player.lap}  ${Math.round(player.speed * (player.boost > 0 ? 1.55 : 1) * 1.6)} km/h` +
        `${view.driven ? "" : "  autopilot"}\n` +
        `${view.mode === "race" ? "perspective" : "affine"} plane  height ${Math.round(view.height)}  ` +
        `${stats.rasterPlanes} planes  ${stats.gpuSprites2D} gpu sprites`;
});

window.brioGame = game;
window.rally = { view, player, track };
