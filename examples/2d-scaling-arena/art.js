// Pixel art of Scaling Arena, painted on canvases at load time: two fighters built from posed limbs, and the arena.

export const CELL_W = 160;
export const CELL_H = 160;
const FLOOR = 154;

function canvas(width, height) {
    const element = document.createElement("canvas");
    element.width = width;
    element.height = height;
    return [element, element.getContext("2d")];
}

/**
 * Poses facing right. Angles are in degrees from straight down, positive forward:
 * hip height, lean, head tilt, then [upper, lower] of the back arm, front arm, back leg and front leg.
 */
const POSES = {
    idle0: [50, 8, 0, [35, 105], [50, 110], [-22, -8], [24, 0]],
    idle1: [48, 9, 0, [32, 108], [46, 116], [-25, -10], [28, 0]],
    walk0: [50, 10, 0, [20, 95], [60, 110], [-34, -30], [32, 14]],
    walk1: [52, 9, 0, [35, 105], [50, 110], [-8, -34], [12, 2]],
    walk2: [50, 10, 0, [50, 112], [36, 100], [26, 8], [-26, -34]],
    walk3: [52, 9, 0, [42, 108], [44, 105], [10, 0], [-4, -30]],
    punch0: [48, 2, 0, [60, 125], [-30, 70], [-28, -12], [26, 0]],
    punch1: [47, 18, 4, [40, 125], [88, 90], [-36, -18], [36, 4]],
    punch2: [48, 12, 2, [44, 118], [70, 104], [-30, -12], [28, 0]],
    kick0: [52, -6, 0, [30, 95], [40, 100], [-10, -4], [78, 10]],
    kick1: [54, -22, -4, [10, 60], [30, 80], [-12, -4], [98, 94]],
    kick2: [52, -6, 0, [30, 95], [40, 100], [-12, -4], [66, 20]],
    block: [44, -4, 10, [70, 150], [80, 158], [-34, -12], [30, 0]],
    jump: [56, 10, 0, [70, 120], [80, 130], [30, -50], [60, -20]],
    hit: [47, -24, -18, [-10, 40], [10, 60], [-30, -16], [14, 0]],
    win0: [54, 0, -6, [30, 90], [122, 166], [-10, -4], [12, 2]],
    win1: [55, 0, -10, [30, 92], [128, 174], [-10, -4], [12, 2]],
    down: [16, -84, 0, [70, 84], [82, 92], [80, 86], [92, 76]],
};
export const POSE_NAMES = Object.keys(POSES);

const RAD = Math.PI / 180;

/** A strip with one cell per pose. */
export function paintFighter(look) {
    const [element, ctx] = canvas(CELL_W * POSE_NAMES.length, CELL_H);
    POSE_NAMES.forEach((name, i) => {
        const [cell, cctx] = canvas(CELL_W, CELL_H);
        pose(cctx, POSES[name], look);
        pixelate(cctx, look.outline);
        ctx.drawImage(cell, i * CELL_W, 0);
    });
    return element;
}

function pose(ctx, [hip, lean, tilt, backArm, frontArm, backLeg, frontLeg], look) {
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const hx = CELL_W / 2 - 6;
    const hy = FLOOR - hip;
    const from = (x, y, degrees, length) => [
        x + Math.sin(degrees * RAD) * length,
        y + Math.cos(degrees * RAD) * length,
    ];
    const line = (points, width, color) => {
        ctx.strokeStyle = color;
        ctx.lineWidth = width;
        ctx.beginPath();
        points.forEach(([x, y], i) => (i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y)));
        ctx.stroke();
    };
    const [cx, cy] = from(hx, hy, 180 - lean, 34);
    const leg = ([upper, lower], x, cloth, boot) => {
        const knee = from(x, hy + 2, upper, 25);
        const foot = from(...knee, lower, 25);
        line([[x, hy + 2], knee], 14, cloth);
        line([knee, foot], 11, cloth);
        line([knee, foot], 4, look.trim);
        const toe = from(...foot, lower + 80, 9);
        line([foot, toe], 9, boot);
    };
    const arm = ([upper, lower], skin, glove, sleeve) => {
        const elbow = from(cx, cy + 4, upper, 18);
        const hand = from(...elbow, lower, 18);
        line([[cx, cy + 4], elbow], 10, sleeve);
        line([elbow, hand], 8, skin);
        line([hand, from(...hand, lower, 3)], 11, glove);
    };
    arm(backArm, look.skinShade, look.gloveShade, look.clothShade);
    leg(backLeg, hx - 4, look.clothShade, look.bootShade);
    // Scarf behind the body
    line(
        [
            [cx - 2, cy - 4],
            from(cx, cy, -52 - lean * 0.5, 15),
            from(cx, cy, -40 - lean * 0.5, 29),
        ].map(([x, y]) => [x, Math.min(y, FLOOR - 3)]),
        5,
        look.scarf,
    );
    // Torso, belt and head
    line(
        [
            [hx, hy],
            [cx, cy + 4],
        ],
        25,
        look.cloth,
    );
    line(
        [
            [hx + 5, hy - 4],
            [cx + 7, cy + 6],
        ],
        5,
        look.trim,
    );
    line(
        [
            [hx - 9, hy],
            [hx + 10, hy],
        ],
        6,
        look.belt,
    );
    const [nx, ny] = from(cx, cy, 180 - lean - tilt, 17);
    line(
        [
            [cx, cy],
            [nx, ny],
        ],
        8,
        look.skinShade,
    );
    // The head stays upright unless the whole body lies down
    ctx.save();
    ctx.translate(nx, ny - 2);
    ctx.rotate((Math.abs(lean) > 45 ? lean : 0) * RAD);
    ctx.fillStyle = look.skin;
    ctx.beginPath();
    ctx.ellipse(0, 0, 11, 12, 0, 0, Math.PI * 2);
    ctx.fill();
    look.head(ctx, 0, 0);
    ctx.restore();
    leg(frontLeg, hx + 4, look.cloth, look.boot);
    arm(frontArm, look.skin, look.glove, look.cloth);
}

/** Hard edges and a dark outline, so the art stays pixel art when the layer scales it. */
function pixelate(ctx, outline) {
    const image = ctx.getImageData(0, 0, CELL_W, CELL_H);
    const data = image.data;
    const solid = new Uint8Array(CELL_W * CELL_H);
    for (let i = 0; i < solid.length; i++) {
        solid[i] = data[i * 4 + 3] > 127 ? 1 : 0;
        for (let k = 0; k < 3; k++) data[i * 4 + k] = Math.round(data[i * 4 + k] / 12) * 12;
        data[i * 4 + 3] = solid[i] * 255;
    }
    for (let y = 1; y < CELL_H - 1; y++) {
        for (let x = 1; x < CELL_W - 1; x++) {
            const i = y * CELL_W + x;
            const near = solid[i - 1] | solid[i + 1] | solid[i - CELL_W] | solid[i + CELL_W];
            if (solid[i] || !near) continue;
            data.set([...outline, 255], i * 4);
        }
    }
    ctx.putImageData(image, 0, 0);
}

export const LOOKS = {
    ember: {
        skin: "#d79a6b",
        skinShade: "#a96d47",
        cloth: "#c8402f",
        clothShade: "#8a2a24",
        trim: "#f3b04c",
        belt: "#2a2230",
        glove: "#f3e3c0",
        gloveShade: "#b9a98a",
        boot: "#3b2b33",
        bootShade: "#271c24",
        scarf: "#ffce5a",
        outline: [36, 16, 24],
        head(ctx, x, y) {
            ctx.fillStyle = "#3a1d1b";
            ctx.beginPath();
            ctx.moveTo(x - 13, y + 2);
            ctx.lineTo(x - 17, y - 10);
            ctx.lineTo(x - 7, y - 11);
            ctx.lineTo(x - 6, y - 20);
            ctx.lineTo(x + 3, y - 12);
            ctx.lineTo(x + 11, y - 16);
            ctx.lineTo(x + 11, y - 3);
            ctx.lineTo(x - 4, y - 4);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = "#f3b04c";
            ctx.fillRect(x - 11, y - 5, 22, 4);
            ctx.fillStyle = "#1c1018";
            ctx.fillRect(x + 4, y, 4, 3);
        },
    },
    tide: {
        skin: "#8fb7ad",
        skinShade: "#5f8a86",
        cloth: "#2d5fae",
        clothShade: "#1f3f78",
        trim: "#8fe3e8",
        belt: "#e8edf5",
        glove: "#1c2a48",
        gloveShade: "#121c33",
        boot: "#dfe7f2",
        bootShade: "#9caabf",
        scarf: "#e8edf5",
        outline: [12, 20, 40],
        head(ctx, x, y) {
            ctx.fillStyle = "#e8edf5";
            ctx.beginPath();
            ctx.arc(x, y - 2, 12, Math.PI, 0);
            ctx.lineTo(x + 12, y + 1);
            ctx.lineTo(x - 13, y + 5);
            ctx.closePath();
            ctx.fill();
            ctx.fillStyle = "#2d5fae";
            ctx.beginPath();
            ctx.moveTo(x - 6, y - 12);
            ctx.lineTo(x - 18, y - 21);
            ctx.lineTo(x + 5, y - 14);
            ctx.fill();
            ctx.fillStyle = "#ffe36e";
            ctx.fillRect(x + 3, y + 1, 7, 3);
        },
    },
};

/** Dusk sky with a low sun. */
export function paintSky() {
    const [element, ctx] = canvas(480, 270);
    const colors = ["#2b1b4d", "#4a2560", "#7a3069", "#b2476a", "#e0705f", "#f5a45d", "#fbd07e"];
    colors.forEach((color, i) => {
        ctx.fillStyle = color;
        ctx.fillRect(0, i * 32, 480, 270);
        // Dithered edge between bands
        for (let x = 0; x < 480 && i > 0; x += 4) ctx.fillRect(x, i * 32 - 2, 2, 2);
    });
    ctx.fillStyle = "#fff1b8";
    ctx.beginPath();
    ctx.arc(330, 168, 26, 0, Math.PI * 2);
    ctx.fill();
    return element;
}

export function paintMountains() {
    const [element, ctx] = canvas(960, 170);
    const ridge = (color, base, step, height, seed) => {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(0, 170);
        for (let i = 0; i * step <= 960 + step; i++) {
            const k = Math.abs(Math.sin(i * 12.9898 + seed) * 43758.5453) % 1;
            ctx.lineTo(
                i * step,
                base - (i % 2 === 0 ? height * (0.5 + k * 0.5) : height * k * 0.3),
            );
        }
        ctx.lineTo(960, 170);
        ctx.fill();
    };
    ridge("#6a3a73", 120, 62, 110, 1);
    ridge("#4a2a5e", 150, 44, 84, 4);
    return element;
}

/** Temple with columns, banners and a watching crowd, at the back of the arena. */
export function paintTemple() {
    const [element, ctx] = canvas(960, 220);
    ctx.fillStyle = "#3b2440";
    // Open between the columns: the sunset shows through
    ctx.fillRect(40, 150, 880, 70);
    ctx.fillStyle = "#573456";
    ctx.fillRect(20, 18, 920, 16);
    ctx.fillRect(60, 6, 840, 14);
    for (let i = 0; i < 12; i++) {
        const x = 52 + i * 78;
        ctx.fillStyle = "#7d4d62";
        ctx.fillRect(x, 34, 22, 142);
        ctx.fillStyle = "#a3697a";
        ctx.fillRect(x + 3, 34, 5, 142);
        ctx.fillStyle = "#573456";
        ctx.fillRect(x - 4, 34, 30, 7);
        ctx.fillRect(x - 4, 170, 30, 8);
        if (i % 3 === 1 && i < 11) {
            ctx.fillStyle = i % 2 === 0 ? "#c8402f" : "#2d5fae";
            ctx.fillRect(x + 34, 40, 34, 66);
            ctx.beginPath();
            ctx.moveTo(x + 34, 106);
            ctx.lineTo(x + 51, 120);
            ctx.lineTo(x + 68, 106);
            ctx.fill();
            ctx.fillStyle = "#f3b04c";
            ctx.beginPath();
            ctx.arc(x + 51, 72, 10, 0, Math.PI * 2);
            ctx.fill();
        }
    }
    const shirts = ["#8d5b4c", "#4f6d7a", "#93804f", "#6f4d78", "#56774f"];
    for (let row = 0; row < 2; row++) {
        for (let i = 0; i < 58; i++) {
            const x = 44 + i * 15.2 + row * 7;
            const y = 162 + row * 17 + ((i * 7) % 5);
            ctx.fillStyle = shirts[(i * 3 + row) % shirts.length];
            ctx.fillRect(x, y + 9, 12, 30);
            ctx.fillStyle = i % 4 === 0 ? "#8a5a44" : "#c08a68";
            ctx.fillRect(x + 2, y, 8, 9);
            ctx.fillStyle = "#2a1a2c";
            ctx.fillRect(x + 2, y, 8, 3);
        }
    }
    ctx.fillStyle = "#2c1b33";
    ctx.fillRect(0, 206, 960, 14);
    ctx.fillStyle = "#573456";
    ctx.fillRect(0, 203, 960, 4);
    return element;
}

/** One paving tile of the arena floor. */
export function paintFloor() {
    const [element, ctx] = canvas(128, 128);
    for (let y = 0; y < 2; y++) {
        for (let x = 0; x < 2; x++) {
            ctx.fillStyle = (x + y) % 2 === 0 ? "#b9775a" : "#a5664f";
            ctx.fillRect(x * 64, y * 64, 64, 64);
            ctx.fillStyle = "#7e4a42";
            ctx.fillRect(x * 64, y * 64, 64, 3);
            ctx.fillRect(x * 64, y * 64, 3, 64);
            ctx.fillStyle = "#cd8c69";
            ctx.fillRect(x * 64 + 3, y * 64 + 3, 61, 2);
            ctx.fillStyle = "#93594a";
            ctx.fillRect(x * 64 + 18, y * 64 + 26, 12, 3);
            ctx.fillRect(x * 64 + 40, y * 64 + 44, 9, 3);
        }
    }
    return element;
}

/** Brazier in front of the fight, close to the camera. */
export function paintBrazier() {
    const [element, ctx] = canvas(64, 120);
    ctx.fillStyle = "#1d1226";
    ctx.fillRect(26, 50, 12, 70);
    ctx.fillRect(12, 108, 40, 12);
    ctx.beginPath();
    ctx.moveTo(4, 34);
    ctx.lineTo(60, 34);
    ctx.lineTo(46, 58);
    ctx.lineTo(18, 58);
    ctx.fill();
    ctx.fillStyle = "#3a2546";
    ctx.fillRect(4, 32, 56, 5);
    for (const [color, w, h] of [
        ["#e8543f", 20, 30],
        ["#ffa63d", 13, 21],
        ["#fff1b8", 6, 11],
    ]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.moveTo(32 - w, 33);
        ctx.quadraticCurveTo(32 - w, 33 - h * 0.6, 32, 33 - h);
        ctx.quadraticCurveTo(32 + w, 33 - h * 0.6, 32 + w, 33);
        ctx.fill();
    }
    return element;
}

export function paintSpark() {
    const [element, ctx] = canvas(48, 48);
    ctx.translate(24, 24);
    for (const [color, r] of [
        ["#ff8c42", 23],
        ["#fff3c4", 14],
    ]) {
        ctx.fillStyle = color;
        ctx.beginPath();
        for (let i = 0; i < 16; i++) {
            const a = (i / 16) * Math.PI * 2;
            const k = i % 2 === 0 ? r : r * 0.35;
            ctx.lineTo(Math.cos(a) * k, Math.sin(a) * k);
        }
        ctx.fill();
    }
    return element;
}

export function paintShadow() {
    const [element, ctx] = canvas(80, 16);
    ctx.fillStyle = "rgba(30, 10, 30, 0.45)";
    ctx.beginPath();
    ctx.ellipse(40, 8, 38, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    return element;
}

export function paintSolid(color) {
    const [element, ctx] = canvas(4, 4);
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 4, 4);
    return element;
}
