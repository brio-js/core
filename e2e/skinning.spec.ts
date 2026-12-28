import { expect, test } from "./fixtures";

// Skinned meshes in a real WebGL2 context: characters bent by the vertex shader must draw the same image, shadows
// included, as rigid meshes whose vertices were bent on the CPU. Covers single draws, the instanced crowd path, a
// mirrored character and the Canvas2D fallback.

for (const backend of ["webgl2", "canvas2d"] as const) {
    test(`skinned characters match vertices bent on the CPU (${backend})`, async ({ page }) => {
        await page.goto("/e2e/pages/blank.html");
        const result = await page.evaluate(async (renderBackend) => {
            const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
            const container = window.__must(document.getElementById("game"), "#game");
            const game = new B.BrioGame({
                width: 320,
                height: 200,
                container,
                dimension: "3d",
                renderBackend,
                pixelRatio: 1,
                pauseWhenHidden: false,
            });
            const COUNT = 6;
            const skeleton = B.BrioSkeleton.create("s", [
                { name: "a" },
                { name: "b", parent: "a", position: [0, 1, 0] },
                { name: "c", parent: "b", position: [0, 1, 0] },
            ]);
            const skin = B.BrioSkin.fromRestPose("skin", skeleton);
            // A tube along +Y whose rings blend between the two nearest bones
            const tube = B.BrioMesh.createCylinder("tube_source", 0.28, 3, 10);
            const rings = 13;
            const sides = 10;
            const positions: number[] = [];
            const normals: number[] = [];
            const joints: number[] = [];
            const weights: number[] = [];
            const indices: number[] = [];
            for (let r = 0; r < rings; r++) {
                const y = (r / (rings - 1)) * 3;
                const bone = Math.min(2, Math.floor(y));
                const next = Math.min(2, bone + 1);
                for (let s = 0; s < sides; s++) {
                    const angle = (s / sides) * Math.PI * 2;
                    positions.push(Math.cos(angle) * 0.28, y, Math.sin(angle) * 0.28);
                    normals.push(Math.cos(angle), 0, Math.sin(angle));
                    joints.push(bone, next, 0, 0);
                    const f = Math.min(1, y - bone);
                    weights.push(1 - f, f, 0, 0);
                    if (r + 1 < rings) {
                        const a = r * sides + s;
                        const b = r * sides + ((s + 1) % sides);
                        indices.push(a, a + sides, b, b, a + sides, b + sides);
                    }
                }
            }
            const mesh = new B.BrioMesh(
                "mesh_tube",
                new Float32Array(positions),
                new Float32Array(normals),
                new Float32Array(rings * sides * 2),
                new Uint16Array(indices),
                new Uint16Array(joints),
                new Float32Array(weights),
            );
            const poses = Array.from({ length: COUNT }, (_, i) => {
                const pose = new B.BrioPose(skeleton);
                const turn = (bone: number, angle: number) =>
                    pose.setRotation(bone, 0, 0, Math.sin(angle / 2), Math.cos(angle / 2));
                turn(1, (i - 2.5) * 0.3);
                turn(2, (i - 2.5) * 0.35);
                return pose;
            });
            const baked = poses.map((pose, i) => {
                const m = pose.skinMatrices(skin).matrices;
                const p = new Float32Array(positions.length);
                const n = new Float32Array(positions.length);
                for (let v = 0; v < positions.length / 3; v++) {
                    for (let k = 0; k < 4; k++) {
                        const w = weights[v * 4 + k];
                        const o = joints[v * 4 + k] * 12;
                        for (let r = 0; r < 3; r++) {
                            const q = o + r * 4;
                            const [x, y, z] = positions.slice(v * 3, v * 3 + 3);
                            const [nx, ny, nz] = normals.slice(v * 3, v * 3 + 3);
                            p[v * 3 + r] += w * (m[q] * x + m[q + 1] * y + m[q + 2] * z + m[q + 3]);
                            n[v * 3 + r] += w * (m[q] * nx + m[q + 1] * ny + m[q + 2] * nz);
                        }
                    }
                }
                return new B.BrioMesh(`mesh_baked_${i}`, p, n, mesh.uvs, mesh.indices);
            });
            game.preload(() => [
                B.BrioMesh.createPlane("mesh_floor", 30, 30, 2),
                tube,
                mesh,
                ...baked,
                new B.BrioMaterial("mat_floor", { color: "#b8b8b8" }),
                new B.BrioMaterial("mat_skin", { color: "#e07a3f" }),
            ]);
            const skinned = new B.BrioObject3D("skinned");
            const rigid = new B.BrioObject3D("rigid");
            game.load(() => {
                for (let i = 0; i < COUNT; i++) {
                    const a = new B.BrioSkinnedMesh(
                        `skinned_${i}`,
                        "mesh_tube",
                        "mat_skin",
                        poses[i],
                        skin,
                    );
                    const b = new B.BrioObject3D(`rigid_${i}`, `mesh_baked_${i}`, "mat_skin");
                    for (const object of [a, b]) {
                        object.transform.position = { x: (i - 2.5) * 1.7, y: 0, z: 0 };
                        object.transform.rotation = { x: 0, y: i * 0.4, z: 0 };
                        if (i === 2) object.transform.scale = { x: -1, y: 1, z: 1 };
                    }
                    skinned.addChild(a);
                    rigid.addChild(b);
                }
                return [
                    new B.BrioCamera3D("cam", {
                        position: { x: 0, y: 5, z: 9 },
                        target: { x: 0, y: 1, z: 0 },
                        clearColor: "#101418",
                    }),
                    new B.BrioLight("sun", "directional", {
                        intensity: 1.6,
                        direction: { x: 0.6, y: -1, z: -0.4 },
                        castShadow: true,
                        shadow: { size: 12, resolution: 1024 },
                    }),
                    new B.BrioLight("fill", "ambient", { intensity: 0.25 }),
                    new B.BrioObject3D("floor", "mesh_floor", "mat_floor"),
                    skinned,
                    rigid,
                ];
            });
            await game.ready();
            const canvas = window.__must(container.querySelector("canvas"), "game canvas");
            const frame = (useSkin: boolean, count = COUNT) => {
                skinned.transform.visibility = useSkin;
                rigid.transform.visibility = !useSkin;
                for (const group of [skinned, rigid]) {
                    group.children.forEach((c, i) => (c.transform.visibility = i < count));
                }
                game.renderFrame();
                const ctx = window.__must(canvas.getContext("2d"), "2d context");
                const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
                return { pixels: Array.from(pixels), stats: { ...game.renderStats } };
            };
            const compare = (a: number[], b: number[]) => {
                let differing = 0;
                for (let i = 0; i < a.length; i += 4) {
                    let diff = 0;
                    for (let c = 0; c < 3; c++)
                        diff = Math.max(diff, Math.abs(a[i + c] - b[i + c]));
                    if (diff > 6) differing++;
                }
                return differing;
            };
            const crowd = frame(true);
            const crowdRigid = frame(false);
            const pair = frame(true, 2);
            const pairRigid = frame(false, 2);
            return {
                url: canvas.toDataURL(),
                crowd: compare(crowd.pixels, crowdRigid.pixels),
                pair: compare(pair.pixels, pairRigid.pixels),
                moved: compare(crowd.pixels, pair.pixels),
                stats: crowd.stats,
                rigidStats: crowdRigid.stats,
            };
        }, backend);

        expect(result.moved).toBeGreaterThan(1500);
        expect(result.crowd).toBeLessThanOrEqual(4);
        expect(result.pair).toBeLessThanOrEqual(4);
        if (backend === "webgl2") {
            // Shadow map and color pass: the crowd is one instanced call each, two with the mirrored character
            expect(result.stats.drawCalls3D).toBeLessThan(result.rigidStats.drawCalls3D);
            expect(result.stats.instances3D).toBe(12);
        }
    });
}
