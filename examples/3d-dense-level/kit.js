// The kit of parts: a few small meshes in three levels of detail, and white materials that each copy colors with its own
// tint. Everything in the market is one of these, moved, stretched and colored, so a room of a thousand things takes as
// many draw calls as it has kinds of things.
import { BrioLOD, BrioMaterial, BrioMesh } from "../../dist/index.js";

/**
 * Turns a profile around the vertical axis.
 *
 * @param {string} name
 * @param {number[][]} profile Points `[radius, height]` from the bottom to the top
 * @param {number} sides
 */
function lathe(name, profile, sides) {
    const positions = [];
    const normals = [];
    const uvs = [];
    const indices = [];
    for (let i = 0; i < profile.length; i++) {
        const [before, after] = [profile[Math.max(0, i - 1)], profile[i + 1] ?? profile[i]];
        const [rise, run] = [after[1] - before[1], after[0] - before[0]];
        const length = Math.hypot(rise, run) || 1;
        for (let s = 0; s <= sides; s++) {
            const turn = (s / sides) * Math.PI * 2;
            const [sin, cos] = [Math.sin(turn), Math.cos(turn)];
            const [radius, height] = profile[i];
            positions.push(cos * radius, height, sin * radius);
            normals.push((cos * rise) / length, -run / length, (sin * rise) / length);
            uvs.push(s / sides, i / (profile.length - 1));
            if (i === 0 || s === sides) continue;
            const at = i * (sides + 1) + s;
            const below = at - sides - 1;
            indices.push(below, at, below + 1, below + 1, at, at + 1);
        }
    }
    return new BrioMesh(
        name,
        new Float32Array(positions),
        new Float32Array(normals),
        new Float32Array(uvs),
        new Uint16Array(indices),
    );
}

/** Profiles of the turned parts, one unit high and standing on the ground. */
const PROFILES = {
    barrel: [
        [0, 0],
        [0.3, 0],
        [0.37, 0.2],
        [0.39, 0.21],
        [0.39, 0.26],
        [0.38, 0.27],
        [0.4, 0.5],
        [0.38, 0.73],
        [0.39, 0.74],
        [0.39, 0.79],
        [0.37, 0.8],
        [0.3, 1],
        [0.26, 1],
        [0.26, 0.95],
        [0, 0.95],
    ],
    pot: [
        [0, 0],
        [0.2, 0],
        [0.24, 0.06],
        [0.42, 0.35],
        [0.44, 0.5],
        [0.36, 0.7],
        [0.18, 0.84],
        [0.17, 0.9],
        [0.25, 1],
        [0.2, 0.99],
        [0, 0.9],
    ],
    lantern: [
        [0, 0],
        [0.2, 0],
        [0.2, 0.06],
        [0.36, 0.22],
        [0.42, 0.5],
        [0.36, 0.78],
        [0.2, 0.94],
        [0.2, 1],
        [0, 1],
    ],
    fruit: [
        [0, 0],
        [0.28, 0.08],
        [0.46, 0.3],
        [0.5, 0.52],
        [0.42, 0.78],
        [0.2, 0.95],
        [0, 0.9],
    ],
    post: [
        [0, 0],
        [0.5, 0],
        [0.5, 1],
        [0, 1],
    ],
};

/** For each turned part: the sides of each level, and the size on screen it is used down to. */
const LEVELS = {
    barrel: [
        [22, 0.2],
        [10, 0.07],
        [6, 0],
    ],
    pot: [
        [20, 0.1],
        [9, 0.03],
        [5, 0.008],
    ],
    lantern: [
        [16, 0.12],
        [8, 0.04],
        [5, 0],
    ],
    fruit: [
        [14, 0.05],
        [7, 0.02],
        [4, 0.006],
    ],
    post: [
        [10, 0.1],
        [5, 0],
    ],
};

/** Keeps the silhouette of a profile with fewer points. */
function simplify(profile, level) {
    if (level === 0 || profile.length <= 5) return profile;
    const step = level * 2;
    return profile.filter((_, i) => i % step === 0 || i === profile.length - 1);
}

/** The detail of each turned part, by name. Boxes have a single level. */
export const DETAIL = Object.fromEntries(
    Object.entries(LEVELS).map(([part, levels]) => [
        part,
        new BrioLOD(
            levels.map(([, screenSize], level) => ({ mesh: `mesh_${part}_${level}`, screenSize })),
        ),
    ]),
);

/** Name of the most detailed mesh of a part. */
export const meshOf = (part) => (part === "box" ? "mesh_box" : `mesh_${part}_0`);

/** The assets every district shares. They belong to the street, so no district takes them with it when it leaves. */
export function kit() {
    const look = (name, more) =>
        new BrioMaterial(`mat_${name}`, { shading: "standard", color: "#ffffff", ...more });
    return [
        BrioMesh.createBox("mesh_box"),
        ...Object.entries(LEVELS).flatMap(([part, levels]) =>
            levels.map(([sides], level) =>
                lathe(`mesh_${part}_${level}`, simplify(PROFILES[part], level), sides),
            ),
        ),
        look("stone", { roughness: 0.85 }),
        look("wood", { roughness: 0.75 }),
        look("cloth", { roughness: 1 }),
        look("glaze", { roughness: 0.22 }),
        look("metal", { roughness: 0.38, metalness: 0.75 }),
        // Brighter than white, so the lanterns glow (`BrioBloom`) in the color of their tint
        look("glow", { shading: "unlit", emissive: "#ffffff", emissiveIntensity: 0.25 }),
    ];
}
