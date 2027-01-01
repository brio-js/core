// Every picture of the marsh, drawn in code: characters and plants as SVG, the stone from a field of heights that gives both
// its colors and the relief for the lights, and the crystal as a mesh.
import { BrioMesh, BrioSprite, BrioSpriteSheet, BrioTexture } from "../../dist/index.js";
import { svgSprite } from "../shared/procedural-assets.js";

export const TUFTS = 4;
const TUFT_WIDTH = 48;
const TUFT_HEIGHT = 96;

/** A number from 0 to 1 that depends only on the place, so the pictures are the same on every visit. */
function grain(x, y, seed = 0) {
    const n = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43758.5453;
    return n - Math.floor(n);
}

/** Reeds side by side in one picture, some with a seed head. */
function reeds([dark, light, head]) {
    let body = "";
    for (let tuft = 0; tuft < TUFTS; tuft++) {
        for (let i = 0; i < 5; i++) {
            const x = tuft * TUFT_WIDTH + 10 + i * 7;
            const top = 8 + 46 * grain(tuft, i);
            const lean = -6 + 12 * grain(tuft, i, 2);
            const middle = (TUFT_HEIGHT + top) / 2;
            body +=
                `<path d="M${x - 2} ${TUFT_HEIGHT} Q${x - 1} ${middle} ${x + lean} ${top} ` +
                `Q${x + 2} ${middle} ${x + 2} ${TUFT_HEIGHT} Z" fill="${i % 2 ? dark : light}"/>`;
            if (i % 3 === 1) {
                body += `<rect x="${x + lean - 2.5}" y="${top - 6}" width="5" height="17" rx="2.5" fill="${head}"/>`;
            }
        }
    }
    return svgSprite(TUFT_WIDTH * TUFTS, TUFT_HEIGHT, body);
}

/** The keeper of the lamps: a coat, a wide hat and a bag of embers. `leg` swings the feet. */
const keeper = (leg) =>
    `<path d="M${20 - leg} 62 h8 v-12 h-8 Z M${30 + leg} 62 h8 v-12 h-8 Z" fill="#2c2433"/>` +
    '<path d="M16 54 Q14 30 24 24 L36 24 Q46 32 43 54 Z" fill="#7a4650"/>' +
    '<path d="M29 24 L31 54 L43 54 Q46 32 36 24 Z" fill="#94545a"/>' +
    '<circle cx="31" cy="19" r="8" fill="#e9c6a4"/><circle cx="35" cy="18" r="1.6" fill="#2c2433"/>' +
    '<path d="M12 15 Q30 7 50 14 L41 12 Q38 1 29 2 Q21 3 20 12 Z" fill="#3d3550"/>' +
    '<circle cx="18" cy="44" r="5.5" fill="#c98b4b"/><circle cx="18" cy="44" r="2.6" fill="#ffd27a"/>';

/** A cold spirit, which wants the lights out. */
const wisp = (wing) =>
    `<path d="M24 26 Q4 ${10 + wing} 3 ${24 + wing} Q10 34 24 30 Z M24 26 Q44 ${10 + wing} 45 ${24 + wing} Q38 34 24 30 Z" fill="#8fb7e6" opacity="0.75"/>` +
    '<ellipse cx="24" cy="28" rx="9" ry="12" fill="#dcecff"/><ellipse cx="20.5" cy="25" rx="2" ry="3" fill="#24304d"/>' +
    '<ellipse cx="27.5" cy="25" rx="2" ry="3" fill="#24304d"/><path d="M20 39 Q24 50 28 39 Z" fill="#b6d2f5"/>';

const POST =
    '<path d="M21 120 L23 44 H29 L31 120 Z" fill="#4a4556"/><path d="M12 42 H40 L36 48 H16 Z" fill="#5d576c"/>' +
    '<path d="M15 14 H37 L34 42 H18 Z" fill="#8d9ab5" opacity="0.55"/><path d="M12 15 L26 3 L40 15 Z" fill="#5d576c"/>';
const FLAME =
    '<path d="M12 2 Q20 11 17 19 Q15 25 12 25 Q8 25 6.500 19 Q4 11 12 2 Z" fill="#ffb13d"/>' +
    '<path d="M12 11 Q16 16 14 21 Q12 24 10 21 Q8 16 12 11 Z" fill="#fff1b5"/>';
const LOG =
    '<rect x="1" y="2" width="158" height="18" rx="9" fill="#6d5546"/><rect x="1" y="2" width="158" height="7" rx="3.5" fill="#8a6d57"/>' +
    '<path d="M24 13 H60 M78 15 H120 M130 12 H146" stroke="#523f35" stroke-width="2"/>';

/** A row of round trees or hills, as wide as the view and a half. */
function row(color, height, waves, seed) {
    let line = `M0 ${height}`;
    for (let x = 0; x <= 1440; x += 16) {
        const bump = Math.abs(Math.sin(x / waves)) * 0.34 + 0.16 * Math.sin(x / (waves * 2.7));
        line += ` L${x} ${(height * (0.62 - bump - 0.05 * grain(x, seed))).toFixed(1)}`;
    }
    return svgSprite(1440, height, `<path d="${line} L1440 ${height} Z" fill="${color}"/>`);
}

/** Height of the stone wall at a texel: blocks of 32x16 with round edges and a rough face. */
function stoneHeight(x, y) {
    const line = Math.floor(y / 16);
    const u = (((x + (line % 2) * 16) % 32) + 32) % 32;
    const v = ((y % 16) + 16) % 16;
    const edge = Math.min(u, 31 - u, v, 15 - v);
    return Math.min(edge, 3) + 0.5 * grain((x + 64) % 64 >> 1, (y + 64) % 64 >> 1, 5);
}

/** Two pictures of 64x64 from the same heights: colors, and directions of the surface. */
function stone() {
    const pictures = ["color", "normal"].map(() => {
        const canvas = document.createElement("canvas");
        canvas.width = canvas.height = 64;
        return canvas;
    });
    const [color, normal] = pictures.map(() => new ImageData(64, 64));
    for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
            const at = (y * 64 + x) * 4;
            const height = stoneHeight(x, y);
            const tone = (height < 1 ? 0.55 : 0.85) + 0.15 * grain(x >> 4, y >> 4, 7);
            color.data.set([126 * tone, 128 * tone, 148 * tone, 255], at);
            // The slope to the right and up is where the surface looks away from
            const dx = (stoneHeight(x - 1, y) - stoneHeight(x + 1, y)) * 0.45;
            const dy = (stoneHeight(x, y + 1) - stoneHeight(x, y - 1)) * 0.45;
            const size = Math.hypot(dx, dy, 1);
            const byte = (n) => Math.round((n / size) * 127.5 + 127.5);
            normal.data.set([byte(dx), byte(dy), byte(1), 255], at);
        }
    }
    [color, normal].forEach((image, i) => pictures[i].getContext("2d").putImageData(image, 0, 0));
    return pictures.map((canvas) => canvas.toDataURL());
}

/** Every sprite of the game. */
export function createSprites() {
    const cells = Array.from({ length: TUFTS }, (_, i) => i);
    const sheet = (name, colors) => {
        const reed = new BrioSpriteSheet(
            `sht_${name}`,
            reeds(colors),
            TUFT_WIDTH,
            TUFT_HEIGHT,
            TUFTS,
        );
        return cells.map((i) => reed.createSprite(`spr_${name}${i}`, i));
    };
    const [stoneColor, stoneNormal] = stone();
    const wall = new BrioSprite("spr_stone", stoneColor);
    wall.normalMap = new BrioTexture(stoneNormal);
    return [
        ...sheet("back", ["#5f7a63", "#70906f", "#8a6a4d"]),
        ...sheet("front", ["#2f4a46", "#3b5d52", "#5d4636"]),
        wall,
        new BrioSprite("spr_keeper0", svgSprite(56, 64, keeper(0))),
        new BrioSprite("spr_keeper1", svgSprite(56, 64, keeper(5))),
        new BrioSprite("spr_keeper2", svgSprite(56, 64, keeper(-5))),
        new BrioSprite("spr_wisp0", svgSprite(48, 52, wisp(0))),
        new BrioSprite("spr_wisp1", svgSprite(48, 52, wisp(14))),
        new BrioSprite("spr_post", svgSprite(52, 120, POST)),
        new BrioSprite("spr_flame", svgSprite(24, 27, FLAME)),
        new BrioSprite("spr_log", svgSprite(160, 22, LOG)),
        new BrioSprite("spr_far", row("#3c4a72", 260, 150, 1)),
        new BrioSprite("spr_near", row("#2a3553", 240, 62, 2)),
        new BrioSprite(
            "spr_glow",
            svgSprite(
                32,
                32,
                '<defs><radialGradient id="g"><stop offset="0" stop-color="#fff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></radialGradient></defs><circle cx="16" cy="16" r="16" fill="url(#g)"/>',
            ),
        ),
        new BrioSprite(
            "spr_heart",
            svgSprite(
                24,
                22,
                '<path d="M12 21 L2.500 11 Q-1 5 4 2 Q9 0 12 5 Q15 0 20 2 Q25 5 21.500 11 Z" fill="#ff7a6b"/>',
            ),
        ),
    ];
}

/** A long crystal with six sides, 2 high and 1 wide. Every face has its own corners, so its edges are sharp. */
export function createCrystal(name) {
    const positions = [];
    const normals = [];
    const corner = (i) => {
        const a = (i / 6) * Math.PI * 2;
        return [Math.cos(a) * 0.5, 0.2, Math.sin(a) * 0.5];
    };
    const face = (a, b, c) => {
        const [u, v] = [b, c].map((p) => p.map((value, axis) => value - a[axis]));
        const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
        const size = Math.hypot(...n);
        for (const p of [a, b, c]) {
            positions.push(...p);
            normals.push(...n.map((value) => value / size));
        }
    };
    for (let i = 0; i < 6; i++) {
        face([0, 1, 0], corner(i + 1), corner(i));
        face([0, -1, 0], corner(i), corner(i + 1));
    }
    const count = positions.length / 3;
    return new BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array(count * 2),
        new Uint16Array(count).map((_, i) => i),
    );
}
