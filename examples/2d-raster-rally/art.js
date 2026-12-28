// Pixel art of Raster Rally, painted on canvases at load time: the track, the skyline and the hovercraft.

/** Closed loop of the track in plane pixels; the cars that drive themselves follow it. */
export const ROUTE = smoothLoop(
    [
        [500, 860],
        [250, 850],
        [130, 700],
        [190, 520],
        [330, 440],
        [250, 300],
        [180, 180],
        [330, 90],
        [560, 130],
        [640, 280],
        [800, 220],
        [920, 340],
        [860, 500],
        [690, 560],
        [760, 700],
        [900, 760],
        [830, 890],
    ],
    12,
);
export const TRACK_SIZE = 1024;
const ROAD = 74;

/** Catmull-Rom spline through `points`, with `steps` samples per segment. */
function smoothLoop(points, steps) {
    const out = [];
    const n = points.length;
    for (let i = 0; i < n; i++) {
        const [p0, p1, p2, p3] = [-1, 0, 1, 2].map((k) => points[(i + k + n) % n]);
        for (let s = 0; s < steps; s++) {
            const t = s / steps;
            const at = (k) =>
                0.5 *
                (2 * p1[k] +
                    (p2[k] - p0[k]) * t +
                    (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t * t +
                    (3 * p1[k] - p0[k] - 3 * p2[k] + p3[k]) * t * t * t);
            out.push({ x: at(0), y: at(1) });
        }
    }
    return out;
}

export function canvas(width, height) {
    const element = document.createElement("canvas");
    element.width = width;
    element.height = height;
    return [element, element.getContext("2d")];
}

/** The whole circuit seen from above, 1024 x 1024 pixels, tileable at its edges. */
export function paintTrack(random) {
    const [element, ctx] = canvas(TRACK_SIZE, TRACK_SIZE);
    // Mown grass in a checkerboard, which makes speed and rotation easy to read
    for (let y = 0; y < 32; y++) {
        for (let x = 0; x < 32; x++) {
            ctx.fillStyle = (x + y) % 2 === 0 ? "#3f9b4f" : "#378a47";
            ctx.fillRect(x * 32, y * 32, 32, 32);
        }
    }
    for (let i = 0; i < 2600; i++) {
        ctx.fillStyle = i % 3 === 0 ? "#57b566" : "#2f783d";
        ctx.fillRect(random.float(0, 1020), random.float(0, 1020), 3, 2);
    }
    // A lake in the infield
    ctx.fillStyle = "#e8d9a0";
    ctx.beginPath();
    ctx.ellipse(500, 600, 122, 84, 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#3b8fd1";
    ctx.beginPath();
    ctx.ellipse(500, 600, 108, 70, 0.3, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#7cc4ee";
    for (let i = 0; i < 26; i++) {
        ctx.fillRect(430 + ((i * 53) % 140), 558 + ((i * 31) % 84), 14, 2);
    }

    const road = () => {
        ctx.beginPath();
        ROUTE.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
        ctx.closePath();
        ctx.stroke();
    };
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#c9b27c";
    ctx.lineWidth = ROAD + 26;
    road();
    // Kerbs: white, then red dashes over them
    ctx.strokeStyle = "#f4f4f0";
    ctx.lineWidth = ROAD + 10;
    road();
    ctx.strokeStyle = "#d8383f";
    ctx.setLineDash([14, 14]);
    road();
    ctx.setLineDash([]);
    ctx.strokeStyle = "#595d6b";
    ctx.lineWidth = ROAD;
    road();
    ctx.strokeStyle = "#646979";
    ctx.lineWidth = ROAD * 0.5;
    road();
    ctx.strokeStyle = "#f2d36b";
    ctx.lineWidth = 3;
    ctx.setLineDash([18, 18]);
    road();
    ctx.setLineDash([]);

    // Start line across the road, and boost arrows on two straights
    const mark = (index, paint) => {
        const p = ROUTE[index];
        const q = ROUTE[(index + 1) % ROUTE.length];
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.atan2(q.y - p.y, q.x - p.x));
        paint();
        ctx.restore();
    };
    mark(4, () => {
        for (let i = 0; i < 10; i++) {
            for (let j = 0; j < 3; j++) {
                ctx.fillStyle = (i + j) % 2 === 0 ? "#ffffff" : "#16181f";
                ctx.fillRect(j * 7, -ROAD / 2 + i * (ROAD / 10), 7, ROAD / 10);
            }
        }
    });
    for (const index of BOOSTS) {
        mark(index, () => {
            ctx.fillStyle = "#31e0c6";
            for (let k = 0; k < 3; k++) {
                ctx.beginPath();
                ctx.moveTo(k * 15, -18);
                ctx.lineTo(k * 15 + 14, 0);
                ctx.lineTo(k * 15, 18);
                ctx.lineTo(k * 15 + 6, 0);
                ctx.fill();
            }
        });
    }
    return element;
}

/** Route samples with boost arrows painted on them. */
export const BOOSTS = [34, 100, 150];

/** A 1024 px skyline that repeats sideways: gradient, sun, clouds and two ranges of hills. */
export function paintSkyline(random) {
    const [element, ctx] = canvas(1024, 128);
    const sky = ctx.createLinearGradient(0, 0, 0, 128);
    sky.addColorStop(0, "#2c5fb3");
    sky.addColorStop(0.6, "#7db9e8");
    sky.addColorStop(1, "#fbe3b9");
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, 1024, 128);
    ctx.fillStyle = "#fff4c8";
    ctx.beginPath();
    ctx.arc(700, 58, 15, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#ffffff";
    for (let i = 0; i < 16; i++) {
        const x = 30 + i * 62;
        const y = 16 + random.float(0, 40);
        const w = random.float(18, 40);
        ctx.fillRect(x, y, w, 4);
        ctx.fillRect(x + 6, y - 4, w * 0.55, 4);
        ctx.fillRect(x - 5, y + 4, w * 0.8, 3);
    }
    // Sums of whole periods, so the right edge meets the left one
    const range = (color, base, waves) => {
        ctx.fillStyle = color;
        for (let x = 0; x < 1024; x++) {
            const a = (x / 1024) * Math.PI * 2;
            let h = base;
            for (const [k, amplitude, phase] of waves) h += Math.sin(a * k + phase) * amplitude;
            ctx.fillRect(x, Math.round(128 - h), 1, 128);
        }
    };
    range("#6d8fb8", 34, [
        [5, 9, 0],
        [13, 5, 2],
        [31, 2, 1],
    ]);
    range("#4c7a78", 20, [
        [7, 6, 1],
        [19, 4, 0],
        [43, 1, 3],
    ]);
    return element;
}

/** Hull boxes of the hovercraft: center, half size, color. */
const HULL = [
    [0, 5, 0, 9, 3, 15, "body"],
    [0, 9, 3, 6, 2, 7, "body"],
    [0, 12, 0, 4, 2, 4, "#1d2433"],
    [0, 14, 7, 9, 1, 2, "trim"],
    [-10, 4, 7, 3, 3, 8, "trim"],
    [10, 4, 7, 3, 3, 8, "trim"],
    [-10, 4, 15.5, 2, 2, 0.6, "#ffb454"],
    [10, 4, 15.5, 2, 2, 0.6, "#ffb454"],
    [0, 4, -16, 5, 2, 2, "trim"],
];
export const CRAFT_VIEWS = 24;
export const CRAFT_CELL = 48;

/**
 * A strip of `CRAFT_VIEWS` views of the hovercraft, turned step by step; view 0 shows its back. Small boxes sorted by
 * depth, shaded per face.
 */
export function paintCraft(body, trim) {
    const [element, ctx] = canvas(CRAFT_CELL * CRAFT_VIEWS, CRAFT_CELL);
    const pitch = 0.42;
    const shade = (hex, k) => {
        const n = parseInt(hex.slice(1), 16);
        const c = [n >> 16, (n >> 8) & 255, n & 255].map((v) => Math.min(255, Math.round(v * k)));
        return `rgb(${c.join(",")})`;
    };
    for (let view = 0; view < CRAFT_VIEWS; view++) {
        const yaw = (view / CRAFT_VIEWS) * Math.PI * 2;
        const [sin, cos] = [Math.sin(yaw), Math.cos(yaw)];
        const faces = [];
        for (const [cx, cy, cz, hx, hy, hz, paint] of HULL) {
            const color = paint === "body" ? body : paint === "trim" ? trim : paint;
            for (const [axis, sign, light] of [
                [0, 1, 0.78],
                [0, -1, 0.78],
                [1, 1, 1.12],
                [2, 1, 0.9],
                [2, -1, 0.9],
            ]) {
                const h = [hx, hy, hz];
                const [a, b] = [(axis + 1) % 3, (axis + 2) % 3];
                const corners = [
                    [-1, -1],
                    [1, -1],
                    [1, 1],
                    [-1, 1],
                ].map(([s, t]) => {
                    const p = [cx, cy, cz];
                    p[axis] += sign * h[axis];
                    p[a] += s * h[a];
                    p[b] += t * h[b];
                    // Turn around Y, then look down by `pitch`
                    const x = p[0] * cos - p[2] * sin;
                    const z = p[0] * sin + p[2] * cos;
                    return [
                        x,
                        p[1] * Math.cos(pitch) - z * Math.sin(pitch),
                        z * Math.cos(pitch) + p[1] * Math.sin(pitch),
                    ];
                });
                const depth = corners.reduce((sum, c) => sum + c[2], 0);
                faces.push({ corners, depth, color: shade(color, light) });
            }
        }
        faces.sort((p, q) => p.depth - q.depth);
        for (const face of faces) {
            ctx.fillStyle = face.color;
            ctx.strokeStyle = face.color;
            ctx.beginPath();
            for (const [x, y] of face.corners) {
                ctx.lineTo(view * CRAFT_CELL + CRAFT_CELL / 2 + x, CRAFT_CELL - 16 - y);
            }
            ctx.closePath();
            ctx.fill();
        }
    }
    return element;
}

export function paintTree() {
    const [element, ctx] = canvas(48, 64);
    ctx.fillStyle = "#6b4a2f";
    ctx.fillRect(21, 46, 6, 18);
    for (const [color, inset] of [
        ["#1f5b39", 0],
        ["#2f7d4b", 4],
    ]) {
        ctx.fillStyle = color;
        for (let k = 0; k < 3; k++) {
            const y = 4 + k * 15;
            const half = 11 + k * 5 - inset;
            ctx.beginPath();
            ctx.moveTo(24 - inset / 2, y);
            ctx.lineTo(24 + half, y + 20);
            ctx.lineTo(24 - half - inset / 2, y + 20);
            ctx.fill();
        }
    }
    return element;
}

export function paintPylon() {
    const [element, ctx] = canvas(24, 64);
    for (let i = 0; i < 6; i++) {
        ctx.fillStyle = i % 2 === 0 ? "#e5484d" : "#f7f7f2";
        ctx.fillRect(8, 10 + i * 9, 8, 9);
    }
    ctx.fillStyle = "#ffd95e";
    ctx.beginPath();
    ctx.arc(12, 7, 6, 0, Math.PI * 2);
    ctx.fill();
    return element;
}

export function paintShadow() {
    const [element, ctx] = canvas(48, 16);
    ctx.fillStyle = "rgba(10, 14, 30, 0.45)";
    ctx.beginPath();
    ctx.ellipse(24, 8, 21, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    return element;
}

export function paintDot(color) {
    const [element, ctx] = canvas(9, 9);
    ctx.fillStyle = "#10131f";
    ctx.beginPath();
    ctx.arc(4.5, 4.5, 4.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(4.5, 4.5, 3, 0, Math.PI * 2);
    ctx.fill();
    return element;
}
