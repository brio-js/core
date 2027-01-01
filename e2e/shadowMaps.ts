import type { Page } from "@playwright/test";

/** Draw calls of each frame of `countShadowDraws()`. */
export interface ShadowDraws {
    /** The second frame of a scene that does not change. */
    rest: number;
    /** An object moved. */
    moved: number;
    /** Nothing changed since. */
    after: number;
    /** The light moved. */
    light: number;
}

/**
 * Two objects: one is on a side of the lamp, the other under it. A frame draws both, and the maps that changed: the one of
 * the object that moved, or all of them for a lamp that did.
 */
export const SHADOW_DRAWS: ShadowDraws = { rest: 2, moved: 3, after: 2, light: 4 };

/** Draw calls of each frame of `countShapedDraws()`. */
export interface ShapedDraws {
    /** A cut-out object at rest. */
    cut: number;
    /** The same after its cutoff changed. */
    another: number;
    /** An object that a shader bends, although it stands still. */
    bent: number;
    /** The same under a light that updates on request. */
    kept: number;
    /** An object whose shader does not compile: it casts as its mesh is. */
    broken: number;
}

/** One object and one map: a frame has two draws when the map is drawn again. */
export const SHAPED_DRAWS: ShapedDraws = { cut: 1, another: 2, bent: 2, kept: 1, broken: 2 };

/** Counts the draws of casters whose shadow is not that of their mesh (R-07). */
export async function countShapedDraws(
    page: Page,
    backend: "webgl2" | "webgpu",
): Promise<ShapedDraws> {
    await page.goto("/e2e/pages/blank.html");
    return page.evaluate(async (backend) => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const game = new B.BrioGame({
            width: 160,
            height: 120,
            container: window.__must(document.getElementById("game"), "#game"),
            dimension: "3d",
            renderBackend: backend,
            pauseWhenHidden: false,
        });
        const shader = (name: string, line: string) =>
            new B.BrioShader(name, {
                glsl: { vertex: `void vertex(inout vec3 p, inout vec3 n) { ${line} }` },
                wgsl: {
                    vertex: `fn vertex(p: ptr<function, vec3f>, n: ptr<function, vec3f>) { ${line.replace("p.x", "(*p).x")} }`,
                },
            });
        const cut = new B.BrioMaterial("mat_cut", {
            texture: await B.BrioTexture.fromData(
                "dot",
                new Uint8Array([255, 255, 255, 255]),
                1,
                1,
            ),
            alphaCutoff: 0.5,
        });
        game.preload(() => [
            B.BrioMesh.createBox("box", 1, 1, 1),
            cut,
            new B.BrioMaterial("mat_bent", { shader: shader("bent", "p.x += 0.5;") }),
            new B.BrioMaterial("mat_broken", { shader: shader("broken", "p.x += nothing;") }),
        ]);
        const sun = new B.BrioLight("sun", "directional", { castShadow: true });
        const box = new B.BrioObject3D("box", "box", "mat_cut");
        game.load(() => [new B.BrioCamera3D("cam", { position: { x: 0, y: 3, z: 6 } }), sun, box]);
        await game.ready();
        const frame = (): number => {
            game.renderFrame();
            return game.renderStats.drawCalls3D;
        };
        frame();
        const counts = { cut: frame(), another: 0, bent: 0, kept: 0, broken: 0 };
        cut.alphaCutoff = 0.25;
        counts.another = frame();
        box.material = "mat_bent";
        frame();
        counts.bent = frame();
        sun.shadow = { autoUpdate: false };
        frame();
        counts.kept = frame();
        sun.shadow = { autoUpdate: true };
        box.material = "mat_broken";
        // WebGPU hears from its compiler after the draws; then the box is drawn and casts as it is
        for (let i = 0; i < 30; i++) {
            counts.broken = frame();
            await new Promise((resolve) => setTimeout(resolve, 10));
        }
        game.end();
        return counts;
    }, backend);
}

/** Counts the draws of a lamp with shadows over a few frames (R-07). */
export async function countShadowDraws(
    page: Page,
    backend: "webgl2" | "webgpu",
): Promise<ShadowDraws> {
    await page.goto("/e2e/pages/blank.html");
    return page.evaluate(async (backend) => {
        const B = (await import("/dist/index.js" as string)) as typeof import("../src/index");
        const game = new B.BrioGame({
            width: 160,
            height: 120,
            container: window.__must(document.getElementById("game"), "#game"),
            dimension: "3d",
            renderBackend: backend,
            pauseWhenHidden: false,
        });
        game.preload(() => [B.BrioMesh.createBox("box", 1, 1, 1)]);
        const left = new B.BrioObject3D("left", "box");
        left.transform.position = { x: -3, y: 2, z: 0 };
        const lamp = new B.BrioLight("lamp", "point", {
            position: { x: 0, y: 2, z: 0 },
            range: 9,
            castShadow: true,
        });
        game.load(() => [
            new B.BrioCamera3D("cam", { position: { x: 0, y: 7, z: 9 } }),
            lamp,
            left,
            new B.BrioObject3D("below", "box"),
        ]);
        await game.ready();
        const frame = (): number => {
            game.renderFrame();
            return game.renderStats.drawCalls3D;
        };
        frame();
        const rest = frame();
        left.transform.position.y = 2.2;
        const moved = frame();
        const after = frame();
        lamp.position.y = 2.5;
        return { rest, moved, after, light: frame() };
    }, backend);
}
