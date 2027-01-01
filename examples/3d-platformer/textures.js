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

/** Short grass with a few lighter blades. */
const grass = (x, y) =>
    shade([118, 172, 92], 0.78 + 0.16 * grain(x >> 1, y >> 2) + (grain(x, y, 4) > 0.94 ? 0.2 : 0));

/** Square stones of 16 texels, each a little different. */
const stone = (x, y) => {
    const seam = x % 16 === 0 || y % 16 === 0;
    const lit = x % 16 === 1 || y % 16 === 1;
    const tone = 0.8 + 0.12 * grain(x >> 4, y >> 4, 3) + 0.08 * grain(x, y);
    return shade([176, 162, 150], seam ? 0.55 : lit ? tone + 0.1 : tone);
};

/** Bands of earth with pebbles. */
const earth = (x, y) => {
    const band = (y + Math.round(2 * Math.sin((x / SIZE) * Math.PI * 2))) >> 3;
    const pebble = grain(x >> 1, y >> 1, 8) > 0.93 ? 0.25 : 0;
    return shade([146, 104, 84], 0.72 + 0.1 * (band % 3) + 0.1 * grain(x, y) + pebble);
};

const planks = (x, y) =>
    shade(
        [196, 142, 88],
        y % 8 === 0 ? 0.5 : 0.78 + 0.1 * ((y >> 3) % 2) + 0.14 * grain(x >> 3, y),
    );

/** Smooth blocks with a groove every 8 texels, for the walls that can be jumped off. */
const grooves = (x, y) => shade([112, 128, 168], y % 8 < 2 ? 0.62 : 0.86 + 0.14 * grain(x, y, 2));

const plain = (x, y) => shade([240, 240, 240], 0.9 + 0.1 * grain(x, y, 9));

/** The textures of the level by name. */
export const textures = {
    grass: await paint(grass),
    stone: await paint(stone),
    earth: await paint(earth),
    planks: await paint(planks),
    grooves: await paint(grooves),
    plain: await paint(plain),
};
