import { afterEach, describe, expect, it } from "vitest";
import { BrioAnimationClip } from "../../src/animation/BrioAnimationClip";
import { BrioAnimator } from "../../src/animation/BrioAnimator";
import { BrioPose } from "../../src/animation/BrioSkeleton";
import { bendVertices } from "../../src/animation/skinning";
import { BrioModel } from "../../src/assets/BrioModel";
import { GLBLoader } from "../../src/assets/loaders/GLBLoader";
import { configureModelLoaderLimits } from "../../src/assets/loaders/limits";
import { BrioObject3D } from "../../src/objects/BrioObject3D";
import { BrioSkinnedMesh } from "../../src/objects/BrioSkinnedMesh";
import { must } from "../helpers/fake";
import { buildSkinnedGLB } from "../helpers/glb";

const realFetch = globalThis.fetch;
afterEach(() => {
    globalThis.fetch = realFetch;
    configureModelLoaderLimits();
});

async function loadModel(): Promise<BrioModel> {
    globalThis.fetch = () => Promise.resolve(new Response(buildSkinnedGLB()));
    return new BrioModel("mod", "strip.glb").load();
}

function skinnedPart(root: BrioObject3D): BrioSkinnedMesh {
    let found: BrioSkinnedMesh | undefined;
    root.forEachDescendant((part) => {
        if (part instanceof BrioSkinnedMesh) found = part;
    });
    return must(found);
}

describe("glTF skins and animations", () => {
    it("reads the skeleton, the skin and the clip", () => {
        const data = GLBLoader.parse(buildSkinnedGLB(), "mod");
        const skeleton = must(data.skeleton);
        expect(skeleton.boneNames).toEqual(["Armature", "Root", "Tip"]);
        expect(Array.from(skeleton.parents)).toEqual([-1, 0, 1]);
        const skin = must(must(data.skins)[0]);
        expect(Array.from(skin.joints)).toEqual([1, 2]);
        expect(skin.inverseBind[16 + 13]).toBe(-1);
        const clip = must(must(data.clips)[0]);
        expect([clip.name, clip.duration, clip.tracks.length]).toEqual(["Bend", 1, 2]);
        expect(data.warnings).toHaveLength(1);
        expect(must(data.warnings)[0]).toMatch(/'Bend': 1 morph target/);
        const mesh = must(data.meshes[0]);
        // The joint of an empty weight is cleared, so it never reads past the skin
        expect(Array.from(must(mesh.joints)).every((joint) => joint < 2)).toBe(true);
        expect(must(mesh.weights)[0]).toBe(1);
    });

    it("keeps a baked model rigid", () => {
        const data = GLBLoader.parse(buildSkinnedGLB(), "mod", [], { bake: true });
        expect(data.skeleton).toBeUndefined();
        expect(must(data.meshes[0]).joints).toBeUndefined();
    });

    it("plays a clip written in code like the same clip of a file", async () => {
        const model = await loadModel();
        const skeleton = must(model.skeleton);
        const written = new BrioAnimationClip("written", { skeleton })
            .rotation("Tip", [0, 1], [0, 0, 0, 1, 0, 0, Math.SQRT1_2, Math.SQRT1_2])
            .translation("Root", [0, 1], [0, 0, 0, 0, 2, 0]);
        const poses = [must(model.clips.get("Bend")), written].map((clip) => {
            const root = new BrioObject3D(clip.name);
            const animator = new BrioAnimator(root, new BrioPose(skeleton), [clip]);
            return animator.play(clip.name);
        });
        for (let i = 0; i < 20; i++) {
            for (const animator of poses) animator.update(0.13);
            expect(poses[1].pose.local).toEqual(poses[0].pose.local);
        }
    });

    it("limits the channels and keyframes a file may declare", () => {
        configureModelLoaderLimits({ maxAnimationChannels: 2 });
        expect(() => GLBLoader.parse(buildSkinnedGLB())).toThrow(/3 animation channels/);
        configureModelLoaderLimits({ maxAnimationChannels: 10, maxKeyframes: 1 });
        expect(() => GLBLoader.parse(buildSkinnedGLB())).toThrow(/'Bend'.*2 keyframes/);
    });

    it("instantiates a character that bends when its clip plays", async () => {
        const model = await loadModel();
        expect([...model.clips.keys()]).toEqual(["Bend"]);
        // The node transform of a skinned mesh is ignored: the box is where the bones place it
        expect(model.boundingBox.max).toEqual({ x: 0.25, y: 2, z: 0 });
        const hero = model.instantiate("hero");
        const part = skinnedPart(hero);
        const mesh = must(model.primaryMesh);
        const out = new Float32Array(mesh.positions.length);
        must(hero.animator).play("Bend", { loop: false });
        hero.updateAnimators(1, "update");
        bendVertices(mesh, part.submittedSkin(), out);
        // Lower rows rise by the root lift; the upper one turns 90 degrees around the tip bone at y = 3
        expect(out[1]).toBeCloseTo(2);
        expect(out[12]).toBeCloseTo(-1);
        expect(out[13]).toBeCloseTo(3 - 0.25);
    });

    it("poses the copies made by clone() apart", async () => {
        const model = await loadModel();
        const a = model.instantiate("a");
        const b = BrioObject3D.clone(a, "b");
        const partA = skinnedPart(a);
        const partB = skinnedPart(b);
        expect(partB.pose).toBe(must(b.animator).pose);
        expect(partB.pose).not.toBe(partA.pose);
        must(b.animator).play("Bend", { loop: false });
        b.updateAnimators(1, "update");
        expect(partB.submittedSkin().matrices[7]).toBeCloseTo(2);
        expect(partA.submittedSkin().matrices[7]).toBeCloseTo(0);
    });
});
