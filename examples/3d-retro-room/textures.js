// Pictures of 32x32 texels, painted in code.
import { BrioTexture } from "../../dist/index.js";

const SIZE = 32;

/** A number from 0 to 1 that depends only on the texel, so the pictures are the same on every visit. */
function grain(x, y, seed = 0) {
    const n = Math.sin(x * 12.9898 + y * 78.233 + seed * 37.719) * 43758.5453;
    return n - Math.floor(n);
}

/** Paints a texture with `colorOf(x, y)`, which returns `[red, green, blue]` from 0 to 255. */
async function paint(colorOf) {
    const image = new ImageData(SIZE, SIZE);
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            image.data.set([...colorOf(x, y), 255], (y * SIZE + x) * 4);
        }
    }
    const texture = new BrioTexture("", await createImageBitmap(image));
    texture.filter = "nearest";
    return texture;
}

const shade = (color, amount) => color.map((channel) => channel * amount);

/** Planks that run down the picture, 8 texels wide. */
const planks = (x, y) => {
    const plank = x >> 3;
    const seam = x % 8 === 0 || (y + plank * 13) % 32 === 0;
    return shade([156, 104, 62], seam ? 0.45 : 0.75 + 0.15 * (plank % 2) + 0.2 * grain(x, y >> 2));
};

/** Bricks of 16x8 texels, every second row moved by half a brick. */
const bricks = (x, y) => {
    const row = y >> 3;
    const along = (x + (row % 2) * 8) % SIZE;
    const mortar = y % 8 === 0 || along % 16 === 0;
    if (mortar) return shade([150, 140, 128], 0.7 + 0.2 * grain(x, y));
    return shade([146, 78, 62], 0.7 + 0.25 * grain(along >> 4, row, 3) + 0.15 * grain(x, y));
};

const plaster = (x, y) => shade([196, 184, 160], 0.82 + 0.18 * grain(x, y, 5));
const wood = (x, y) => shade([120, 76, 46], 0.75 + 0.3 * grain(x >> 3, y, 7));

/** Rings of color around the middle. */
const rug = (x, y) => {
    const ring = Math.max(Math.abs(x - 15.5), Math.abs(y - 15.5)) >> 2;
    return shade(
        [
            [178, 58, 52],
            [226, 178, 92],
            [52, 86, 110],
        ][ring % 3],
        0.8 + 0.2 * grain(x, y),
    );
};

/** Squares of cloth. */
const quilt = (x, y) => {
    const colors = [
        [74, 110, 140],
        [214, 196, 160],
        [160, 74, 70],
    ];
    const stitch = x % 8 === 0 || y % 8 === 0;
    return shade(colors[((x >> 3) + (y >> 3) * 2) % 3], stitch ? 0.65 : 0.9 + 0.1 * grain(x, y));
};

/** Land on a sea. */
const globe = (x, y) => {
    const land = Math.sin(x * 0.42) * Math.cos(y * 0.5) + 0.6 * Math.sin(x * 0.2 + y * 0.31) > 0.25;
    return shade(land ? [126, 158, 82] : [58, 110, 160], 0.85 + 0.15 * grain(x, y));
};

const plain = (x, y) => shade([235, 235, 235], 0.88 + 0.12 * grain(x, y, 9));

/** The textures of the room by name. */
export const textures = {
    planks: await paint(planks),
    bricks: await paint(bricks),
    plaster: await paint(plaster),
    wood: await paint(wood),
    rug: await paint(rug),
    quilt: await paint(quilt),
    globe: await paint(globe),
    plain: await paint(plain),
};
