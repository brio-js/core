// Builds a small animated character as a real GLB file in memory: smooth limbs with blended weights, 17 bones and six
// clips. The example then loads it through the same path as a file exported from a modelling program.

/** Name, parent, position relative to the parent (character about 1.8 units tall, facing +Z). */
const BONES = [
    ["Hips", null, [0, 0.95, 0]],
    ["Spine", "Hips", [0, 0.16, 0]],
    ["Chest", "Spine", [0, 0.2, 0]],
    ["Head", "Chest", [0, 0.24, 0]],
    ["UpperArm.L", "Chest", [0.25, 0.12, 0]],
    ["LowerArm.L", "UpperArm.L", [0, -0.28, 0]],
    ["Hand.L", "LowerArm.L", [0, -0.26, 0]],
    ["UpperArm.R", "Chest", [-0.25, 0.12, 0]],
    ["LowerArm.R", "UpperArm.R", [0, -0.28, 0]],
    ["Hand.R", "LowerArm.R", [0, -0.26, 0]],
    ["Thigh.L", "Hips", [0.11, -0.05, 0]],
    ["Shin.L", "Thigh.L", [0, -0.42, 0]],
    ["Foot.L", "Shin.L", [0, -0.4, 0]],
    ["Thigh.R", "Hips", [-0.11, -0.05, 0]],
    ["Shin.R", "Thigh.R", [0, -0.42, 0]],
    ["Foot.R", "Shin.R", [0, -0.4, 0]],
    ["Antenna", "Head", [0, 0.26, 0]],
];
const INDEX = new Map(BONES.map(([name], i) => [name, i]));
/** Rest position of every bone in the model. */
const WORLD = [];
for (const [, parent, p] of BONES) {
    const base = parent === null ? [0, 0, 0] : WORLD[INDEX.get(parent)];
    WORLD.push(p.map((v, k) => v + base[k]));
}
const at = (name) => WORLD[INDEX.get(name)];

const MATERIALS = [
    { name: "Shell", color: [0.8, 0.19, 0.04], metallic: 0.1, roughness: 0.45 },
    { name: "Joint", color: [0.12, 0.14, 0.19], metallic: 0.3, roughness: 0.6 },
    { name: "Plate", color: [0.86, 0.89, 0.92], metallic: 0.15, roughness: 0.4 },
    {
        name: "Glow",
        color: [0.25, 0.95, 0.9],
        metallic: 0,
        roughness: 0.4,
        emissive: [0.2, 0.9, 0.85],
    },
];
const SIDES = 14;
/** The shoe, relative to its bone (which is 0.08 above the floor). */
const FOOT = { center: [0, -0.02, 0.05], radii: [0.075, 0.06, 0.14] };

/** Vertices of one material. */
class Part {
    positions = [];
    normals = [];
    joints = [];
    weights = [];
    indices = [];

    /**
     * A tube along Y. Rings are `{ y, rx, rz, z?, bones }` from bottom to top, in model space; `bones` lists
     * `[name, weight]` pairs, so rings around a joint bend smoothly between two bones.
     */
    tube(x, rings, z = 0, sides = SIDES) {
        const first = this.positions.length / 3;
        rings.forEach((ring, r) => {
            const before = rings[Math.max(0, r - 1)];
            const after = rings[Math.min(rings.length - 1, r + 1)];
            const rise = after.y - before.y || 1e-6;
            const slope = (before.rx - after.rx) / rise;
            for (let s = 0; s < sides; s++) {
                const a = (s / sides) * Math.PI * 2;
                this.vertex(
                    [x + Math.cos(a) * ring.rx, ring.y, z + (ring.z ?? 0) + Math.sin(a) * ring.rz],
                    [
                        Math.cos(a) / ring.rx,
                        slope / Math.max(ring.rx, ring.rz),
                        Math.sin(a) / ring.rz,
                    ],
                    ring.bones,
                );
            }
        });
        for (let r = 0; r + 1 < rings.length; r++) {
            for (let s = 0; s < sides; s++) {
                const a = first + r * sides + s;
                const b = first + r * sides + ((s + 1) % sides);
                this.indices.push(a, a + sides, b, b, a + sides, b + sides);
            }
        }
        for (const [r, sign] of [
            [0, -1],
            [rings.length - 1, 1],
        ]) {
            const ring = rings[r];
            const center = this.positions.length / 3;
            this.vertex([x, ring.y, z + (ring.z ?? 0)], [0, sign, 0], ring.bones);
            const rim = this.positions.length / 3;
            for (let s = 0; s < sides; s++) {
                const a = (s / sides) * Math.PI * 2;
                this.vertex(
                    [x + Math.cos(a) * ring.rx, ring.y, z + (ring.z ?? 0) + Math.sin(a) * ring.rz],
                    [0, sign, 0],
                    ring.bones,
                );
            }
            for (let s = 0; s < sides; s++) {
                const next = rim + ((s + 1) % sides);
                if (sign > 0) this.indices.push(center, next, rim + s);
                else this.indices.push(center, rim + s, next);
            }
        }
    }

    /** An ellipsoid held by one bone; `detail` 2 doubles its rings and sides. */
    ball(center, [rx, ry, rz], bone, detail = 1) {
        const rings = [];
        for (let i = 0; i <= 8 * detail; i++) {
            const a = -Math.PI / 2 + (i / (8 * detail)) * Math.PI;
            const r = Math.max(0.02, Math.cos(a));
            rings.push({
                y: center[1] + Math.sin(a) * ry,
                rx: rx * r,
                rz: rz * r,
                bones: [[bone, 1]],
            });
        }
        this.tube(center[0], rings, center[2], SIDES * detail);
    }

    vertex(position, normal, bones) {
        const length = Math.hypot(...normal) || 1;
        this.positions.push(...position);
        this.normals.push(...normal.map((v) => v / length));
        for (let k = 0; k < 4; k++) {
            this.joints.push(k < bones.length ? INDEX.get(bones[k][0]) : 0);
            this.weights.push(k < bones.length ? bones[k][1] : 0);
        }
    }
}

/** Rings of a limb that bends at `joint`: `[y, radius]` pairs, with the weights blended around the joint. */
function limb(points, upper, lower, joint, soft = 0.09) {
    const y0 = at(joint)[1];
    return points.map(([y, r, flat = 1]) => {
        const k = Math.min(1, Math.max(0, 0.5 + (y - y0) / (2 * soft)));
        const bones = [];
        if (k > 0) bones.push([upper, k]);
        if (k < 1) bones.push([lower, 1 - k]);
        return { y, rx: r, rz: r * flat, bones };
    });
}

function buildParts() {
    const [shell, joint, plate, glow] = MATERIALS.map(() => new Part());
    // Torso: hips, a dark flexible waist and the chest
    shell.tube(0, [
        { y: 0.82, rx: 0.13, rz: 0.1, bones: [["Hips", 1]] },
        { y: 0.88, rx: 0.17, rz: 0.13, bones: [["Hips", 1]] },
        { y: 0.99, rx: 0.17, rz: 0.13, bones: [["Hips", 1]] },
        { y: 1.03, rx: 0.13, rz: 0.1, bones: [["Hips", 1]] },
    ]);
    joint.tube(
        0,
        [0.98, 1.02, 1.06, 1.1, 1.14, 1.18, 1.22].map((y, i) => ({
            y,
            rx: i % 2 === 0 ? 0.125 : 0.112,
            rz: i % 2 === 0 ? 0.1 : 0.09,
            bones: [
                ["Hips", 1 - i / 6],
                ["Spine", i / 6],
            ],
        })),
    );
    shell.tube(0, [
        {
            y: 1.17,
            rx: 0.14,
            rz: 0.11,
            bones: [
                ["Spine", 0.6],
                ["Chest", 0.4],
            ],
        },
        {
            y: 1.23,
            rx: 0.19,
            rz: 0.15,
            bones: [
                ["Spine", 0.3],
                ["Chest", 0.7],
            ],
        },
        { y: 1.34, rx: 0.22, rz: 0.17, bones: [["Chest", 1]] },
        { y: 1.44, rx: 0.21, rz: 0.15, bones: [["Chest", 1]] },
        { y: 1.5, rx: 0.12, rz: 0.1, bones: [["Chest", 1]] },
    ]);
    glow.ball([0, 1.35, 0.15], [0.06, 0.06, 0.035], "Chest");
    joint.tube(0, [
        { y: 1.48, rx: 0.06, rz: 0.06, bones: [["Chest", 1]] },
        {
            y: 1.53,
            rx: 0.055,
            rz: 0.055,
            bones: [
                ["Chest", 0.5],
                ["Head", 0.5],
            ],
        },
        { y: 1.58, rx: 0.06, rz: 0.06, bones: [["Head", 1]] },
    ]);
    // Head: a wide shell with a dark visor and two bright eyes
    plate.ball([0, 1.69, 0], [0.19, 0.15, 0.16], "Head", 2);
    joint.ball([0, 1.69, 0.06], [0.155, 0.09, 0.12], "Head", 2);
    glow.ball([0.06, 1.7, 0.165], [0.026, 0.034, 0.02], "Head");
    glow.ball([-0.06, 1.7, 0.165], [0.026, 0.034, 0.02], "Head");
    plate.ball([0.19, 1.69, 0], [0.03, 0.06, 0.06], "Head");
    plate.ball([-0.19, 1.69, 0], [0.03, 0.06, 0.06], "Head");
    joint.tube(0, [
        { y: 1.82, rx: 0.014, rz: 0.014, bones: [["Head", 1]] },
        { y: 1.88, rx: 0.012, rz: 0.012, bones: [["Antenna", 1]] },
        { y: 1.96, rx: 0.01, rz: 0.01, bones: [["Antenna", 1]] },
    ]);
    glow.ball([0, 1.98, 0], [0.03, 0.03, 0.03], "Antenna");

    for (const side of ["L", "R"]) {
        const [ux, uy] = at(`UpperArm.${side}`);
        plate.ball([ux, uy + 0.01, 0], [0.085, 0.085, 0.085], `UpperArm.${side}`);
        const arm = [`UpperArm.${side}`, `LowerArm.${side}`, `LowerArm.${side}`];
        const ey = at(arm[1])[1];
        joint.tube(
            ux,
            limb(
                [-0.12, -0.08, -0.04, 0, 0.04, 0.08, 0.2].map((d) => [ey + d, 0.042]),
                ...arm,
            ),
        );
        shell.tube(
            ux,
            limb(
                [
                    [ey + 0.06, 0.05],
                    [ey + 0.12, 0.058],
                    [uy - 0.04, 0.05],
                ],
                ...arm,
                0.02,
            ),
        );
        shell.tube(
            ux,
            limb(
                [
                    [ey - 0.24, 0.045],
                    [ey - 0.16, 0.062],
                    [ey - 0.06, 0.05],
                ],
                ...arm,
                0.02,
            ),
        );
        const [hx, hy] = at(`Hand.${side}`);
        joint.ball([hx, hy - 0.03, 0.01], [0.05, 0.065, 0.045], `Hand.${side}`);

        const [tx, ty] = at(`Thigh.${side}`);
        const leg = [`Thigh.${side}`, `Shin.${side}`, `Shin.${side}`];
        const ky = at(leg[1])[1];
        joint.tube(
            tx,
            limb(
                [-0.12, -0.08, -0.04, 0, 0.04, 0.08, 0.3, 0.42].map((d) => [ky + d, 0.055]),
                ...leg,
            ),
        );
        shell.tube(
            tx,
            limb(
                [
                    [ky + 0.08, 0.065],
                    [ky + 0.2, 0.082],
                    [ty - 0.06, 0.07],
                ],
                ...leg,
                0.02,
            ),
        );
        shell.tube(
            tx,
            limb(
                [
                    [ky - 0.35, 0.06],
                    [ky - 0.2, 0.082],
                    [ky - 0.07, 0.062],
                ],
                ...leg,
                0.02,
            ),
        );
        plate.ball([tx, ky, 0.05], [0.05, 0.055, 0.035], leg[1]);
        const ankle = at(`Foot.${side}`);
        plate.ball(
            ankle.map((v, k) => v + FOOT.center[k]),
            FOOT.radii,
            `Foot.${side}`,
        );
    }
    return [shell, joint, plate, glow];
}

/** Unit quaternion of turns around X, then Y, then Z, in degrees. */
function euler([x, y, z]) {
    const [a, b, c] = [x, y, z].map((v) => (v * Math.PI) / 360);
    const [sx, cx, sy, cy, sz, cz] = [a, b, c].flatMap((v) => [Math.sin(v), Math.cos(v)]);
    return [
        sx * cy * cz - cx * sy * sz,
        cx * sy * cz + sx * cy * sz,
        cx * cy * sz - sx * sy * cz,
        cx * cy * cz + sx * sy * sz,
    ];
}

/**
 * Clips as `bone: t => [degrees x, y, z]` over one cycle, plus `hips`: how far they move sideways, how high the lowest
 * foot is off the floor (0 stands on it) and how far they move forward.
 */
const wave = (t, phase = 0) => Math.sin((t + phase) * Math.PI * 2);
const mirror = (make) => ({ ...make("L", 0, 1), ...make("R", 0.5, -1) });
const CLIPS = {
    Idle: {
        duration: 2.4,
        hips: () => [0, 0, 0],
        bones: {
            Spine: (t) => [2 + wave(t) * 1.5, 0, 0],
            Chest: (t) => [1 + wave(t, 0.1) * 2, 0, 0],
            Head: (t) => [-3 - wave(t, 0.15) * 2, wave(t) * 6, 0],
            Antenna: (t) => [wave(t, 0.3) * 8, 0, 0],
            ...mirror((s, phase, side) => ({
                [`UpperArm.${s}`]: (t) => [4 + wave(t, 0.2) * 3, 0, side * 10],
                [`LowerArm.${s}`]: () => [-16, 0, 0],
                [`Thigh.${s}`]: (t) => [-4 - wave(t) * 1.5, 0, side * 3],
                [`Shin.${s}`]: (t) => [8 + wave(t) * 3, 0, 0],
                [`Foot.${s}`]: (t) => [-4 - wave(t) * 1.5, 0, side * -3],
            })),
        },
    },
    Walk: {
        duration: 1,
        hips: () => [0, 0, 0],
        bones: {
            Hips: (t) => [3, wave(t) * 7, wave(t, 0.25) * 2],
            Spine: (t) => [2, wave(t) * -8, 0],
            Chest: (t) => [1, wave(t) * -8, 0],
            Head: (t) => [-4, wave(t) * 9, 0],
            Antenna: (t) => [wave(t * 2, 0.2) * 9, 0, 0],
            ...mirror((s, phase, side) => ({
                [`UpperArm.${s}`]: (t) => [wave(t, phase) * 28 + 4, 0, side * 7],
                [`LowerArm.${s}`]: (t) => [-26 + wave(t, phase) * 14, 0, 0],
                [`Thigh.${s}`]: (t) => [-wave(t, phase) * 27 - 6, 0, 0],
                [`Shin.${s}`]: (t) => [10 + Math.max(0, wave(t, phase + 0.75 + 0.5)) * 50, 0, 0],
                [`Foot.${s}`]: (t) => [wave(t, phase + 0.1) * 14 - 2, 0, 0],
            })),
        },
    },
    Run: {
        duration: 0.62,
        // Both feet leave the floor between strides
        hips: (t) => [0, Math.max(0, -wave(t * 2, 0.4)) * 0.07, 0],
        bones: {
            Hips: (t) => [10, wave(t) * 10, 0],
            Spine: (t) => [8, wave(t) * -12, 0],
            Chest: (t) => [5, wave(t) * -12, 0],
            Head: (t) => [-18, wave(t) * 12, 0],
            Antenna: (t) => [-22 + wave(t * 2) * 12, 0, 0],
            ...mirror((s, phase, side) => ({
                [`UpperArm.${s}`]: (t) => [wave(t, phase) * 52 + 10, 0, side * 10],
                [`LowerArm.${s}`]: (t) => [-82 + wave(t, phase) * 16, 0, 0],
                [`Thigh.${s}`]: (t) => [-wave(t, phase) * 48 - 20, 0, 0],
                [`Shin.${s}`]: (t) => [28 + Math.max(0, wave(t, phase + 0.25)) * 88, 0, 0],
                [`Foot.${s}`]: (t) => [wave(t, phase + 0.15) * 22, 0, 0],
            })),
        },
    },
    Carry: {
        duration: 1,
        hips: () => [0, 0, 0],
        bones: {
            "UpperArm.R": () => [-18, 0, -14],
            "LowerArm.R": () => [-72, 0, 0],
            "Hand.R": () => [0, 0, 0],
        },
    },
    Wave: {
        duration: 0.9,
        hips: () => [0, 0, 0],
        bones: {
            Head: () => [-4, 0, -8],
            "UpperArm.L": () => [0, 0, 142],
            "LowerArm.L": (t) => [0, 0, 24 + wave(t) * 32],
            "Hand.L": (t) => [0, 0, wave(t, 0.85) * 22],
        },
    },
    Dance: {
        duration: 1.6,
        hips: (t) => [wave(t) * 0.07, 0, 0],
        bones: {
            Hips: (t) => [0, wave(t) * 16, wave(t) * 7],
            Spine: (t) => [4, wave(t) * -10, wave(t) * -9],
            Chest: (t) => [wave(t * 2) * 6, 0, wave(t) * -8],
            Head: (t) => [wave(t * 2, 0.1) * 9, 0, wave(t) * 10],
            Antenna: (t) => [wave(t * 2, 0.3) * 22, 0, wave(t, 0.2) * 14],
            ...mirror((s, phase, side) => ({
                [`UpperArm.${s}`]: (t) => [
                    -40 + wave(t * 2, phase) * 14,
                    0,
                    side * (62 + wave(t, phase) * 46),
                ],
                [`LowerArm.${s}`]: (t) => [-70 + wave(t, phase + 0.2) * 36, 0, 0],
                [`Thigh.${s}`]: (t) => [-22 - wave(t * 2) * 7, 0, side * 9 - wave(t) * 8],
                [`Shin.${s}`]: (t) => [40 + wave(t * 2) * 14, 0, 0],
                [`Foot.${s}`]: (t) => [-18 - wave(t * 2) * 7, 0, 0],
            })),
        },
    },
};
export const CLIP_NAMES = Object.keys(CLIPS);
const KEYS = 17;

const rotate = ([x, y, z, w], [a, b, c]) => {
    const [tx, ty, tz] = [2 * (y * c - z * b), 2 * (z * a - x * c), 2 * (x * b - y * a)];
    return [
        a + w * tx + y * tz - z * ty,
        b + w * ty + z * tx - x * tz,
        c + w * tz + x * ty - y * tx,
    ];
};
const multiply = ([ax, ay, az, aw], [bx, by, bz, bw]) => [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
];

/** Height of the lowest point of both feet with the hips at rest: what the hips give back so a foot stands. */
function lowestFoot(clip, t) {
    let lowest = Infinity;
    for (const side of ["L", "R"]) {
        let position = at("Hips");
        let turn = euler(clip.bones.Hips?.(t) ?? [0, 0, 0]);
        for (const name of ["Thigh", "Shin", "Foot"]) {
            const bone = `${name}.${side}`;
            const offset = rotate(turn, BONES[INDEX.get(bone)][2]);
            position = position.map((v, k) => v + offset[k]);
            turn = multiply(turn, euler(clip.bones[bone]?.(t) ?? [0, 0, 0]));
        }
        // The shoe: an ellipsoid around a point in front of the ankle
        const center = rotate(turn, FOOT.center);
        const reach = Math.hypot(
            ...FOOT.radii.map(
                (r, k) =>
                    rotate(
                        turn,
                        [0, 1, 2].map((i) => (i === k ? r : 0)),
                    )[1],
            ),
        );
        lowest = Math.min(lowest, position[1] + center[1] - reach);
    }
    return lowest;
}

/**
 * The character as GLB bytes.
 *
 * @returns {ArrayBuffer} glTF 2.0 binary with one skinned mesh of four materials, a skeleton and six clips
 */
export function buildRobotGLB() {
    const chunks = [];
    const bufferViews = [];
    const accessors = [];
    let length = 0;
    const add = (array, type, componentType, width, bounds) => {
        bufferViews.push({ buffer: 0, byteOffset: length, byteLength: array.byteLength });
        const accessor = {
            bufferView: bufferViews.length - 1,
            componentType,
            count: array.length / width,
            type,
        };
        if (bounds) {
            const axis = (k, pick) => {
                let best = array[k];
                for (let i = k; i < array.length; i += width) best = pick(best, array[i]);
                return best;
            };
            accessor.min = Array.from({ length: width }, (_, k) => axis(k, Math.min));
            accessor.max = Array.from({ length: width }, (_, k) => axis(k, Math.max));
        }
        accessors.push(accessor);
        const bytes = new Uint8Array(Math.ceil(array.byteLength / 4) * 4);
        bytes.set(new Uint8Array(array.buffer));
        chunks.push(bytes);
        length += bytes.byteLength;
        return accessors.length - 1;
    };
    const FLOAT = 5126;

    const primitives = buildParts().map((part, material) => ({
        attributes: {
            POSITION: add(new Float32Array(part.positions), "VEC3", FLOAT, 3, true),
            NORMAL: add(new Float32Array(part.normals), "VEC3", FLOAT, 3),
            JOINTS_0: add(new Uint8Array(part.joints), "VEC4", 5121, 4),
            WEIGHTS_0: add(new Float32Array(part.weights), "VEC4", FLOAT, 4),
        },
        indices: add(new Uint16Array(part.indices), "SCALAR", 5123, 1),
        material,
    }));
    const inverse = new Float32Array(BONES.length * 16);
    WORLD.forEach((p, i) => {
        inverse.set([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, -p[0], -p[1], -p[2], 1], i * 16);
    });
    const inverseBindMatrices = add(inverse, "MAT4", FLOAT, 16);

    // Node 0 is the mesh, the bones follow
    const node = (name) => INDEX.get(name) + 1;
    const animations = Object.entries(CLIPS).map(([name, clip]) => {
        const times = Float32Array.from(
            { length: KEYS },
            (_, k) => (k / (KEYS - 1)) * clip.duration,
        );
        const input = add(times, "SCALAR", FLOAT, 1, true);
        const samplers = [];
        const channels = [];
        const track = (bone, path, values, type, width) => {
            samplers.push({ input, output: add(new Float32Array(values), type, FLOAT, width) });
            channels.push({ sampler: samplers.length - 1, target: { node: node(bone), path } });
        };
        const phases = Array.from({ length: KEYS }, (_, k) => k / (KEYS - 1));
        const rest = at("Hips");
        track(
            "Hips",
            "translation",
            phases.flatMap((t) => {
                const [x, lift, z] = clip.hips(t);
                return [rest[0] + x, rest[1] + lift - lowestFoot(clip, t), rest[2] + z];
            }),
            "VEC3",
            3,
        );
        for (const [bone, pose] of Object.entries(clip.bones)) {
            track(
                bone,
                "rotation",
                phases.flatMap((t) => euler(pose(t))),
                "VEC4",
                4,
            );
        }
        return { name, samplers, channels };
    });

    const json = {
        asset: { version: "2.0", generator: "BrioJS skeleton parade example" },
        scene: 0,
        scenes: [{ nodes: [0, node("Hips")] }],
        nodes: [
            { name: "Robot", mesh: 0, skin: 0 },
            ...BONES.map(([name, , translation]) => {
                const children = BONES.filter(([, parent]) => parent === name).map(([n]) =>
                    node(n),
                );
                return children.length > 0
                    ? { name, translation, children }
                    : { name, translation };
            }),
        ],
        skins: [
            {
                name: "RobotSkin",
                joints: BONES.map(([name]) => node(name)),
                skeleton: node("Hips"),
                inverseBindMatrices,
            },
        ],
        meshes: [{ name: "Robot", primitives }],
        materials: MATERIALS.map(({ name, color, metallic, roughness, emissive }) => ({
            name,
            pbrMetallicRoughness: {
                baseColorFactor: [...color, 1],
                metallicFactor: metallic,
                roughnessFactor: roughness,
            },
            ...(emissive ? { emissiveFactor: emissive } : {}),
        })),
        animations,
        accessors,
        bufferViews,
        buffers: [{ byteLength: length }],
    };

    const text = new TextEncoder().encode(JSON.stringify(json));
    const jsonLength = Math.ceil(text.byteLength / 4) * 4;
    const file = new ArrayBuffer(12 + 8 + jsonLength + 8 + length);
    const view = new DataView(file);
    const bytes = new Uint8Array(file);
    view.setUint32(0, 0x46546c67, true);
    view.setUint32(4, 2, true);
    view.setUint32(8, file.byteLength, true);
    view.setUint32(12, jsonLength, true);
    view.setUint32(16, 0x4e4f534a, true);
    bytes.fill(0x20, 20, 20 + jsonLength);
    bytes.set(text, 20);
    view.setUint32(20 + jsonLength, length, true);
    view.setUint32(24 + jsonLength, 0x004e4942, true);
    let offset = 28 + jsonLength;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return file;
}
