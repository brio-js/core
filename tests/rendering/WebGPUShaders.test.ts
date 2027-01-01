import { describe, expect, it } from "vitest";
import { preprocessWgsl } from "../../src/rendering/gpu/WgslSource";
import {
    FEATURE_LIT,
    FEATURE_VERTEX_LIGHT,
    SHADER_FEATURE_COMBINATIONS,
} from "../../src/rendering/gpu/MaterialFeatures";
import {
    buildCanvasWgsl,
    buildWgslSources,
    FEATURE_TINT,
    MAX_PARAMETER_FLOATS,
    parameterLayout,
} from "../../src/rendering/webgpu/WebGPUShaders";

describe("preprocessWgsl()", () => {
    it("keeps the lines of the defined names, nested ones included", () => {
        const source =
            "a\n#ifdef X\nb\n#ifdef Y\nc\n#else\nd\n#endif\n#endif\n#ifndef X\ne\n#endif\nf";
        expect(preprocessWgsl(source, new Set())).toBe("a\ne\nf");
        expect(preprocessWgsl(source, new Set(["X"]))).toBe("a\nb\nd\nf");
        expect(preprocessWgsl(source, new Set(["X", "Y"]))).toBe("a\nb\nc\nf");
        expect(preprocessWgsl(source, new Set(["Y"]))).toBe("a\ne\nf");
    });
});

describe("buildWgslSources()", () => {
    it("leaves no directive and no hook marker in any variant", () => {
        for (const combination of SHADER_FEATURE_COMBINATIONS) {
            for (const features of [combination, combination | FEATURE_TINT]) {
                const { vertex, fragment } = buildWgslSources(features);
                expect(vertex + fragment).not.toMatch(/^\s*#/m);
                expect(vertex).toContain("@vertex");
                expect(fragment).toContain("@fragment");
            }
        }
    });

    it("inserts the hooks after the reported number of lines", () => {
        const sources = buildWgslSources(0, { vertex: "// VERTEX", fragment: "// $& SURFACE" });
        expect(sources.vertex.split("\n")[sources.vertexHookOffset]).toBe("// VERTEX");
        expect(sources.fragment.split("\n")[sources.fragmentHookOffset]).toBe("// $& SURFACE");
    });

    it("counts the code that a hook includes as lines before it", () => {
        const hook = "#include <brio/retro>\nfn surface(s: ptr<function, BrioSurface>) {}";
        const { fragment, fragmentHookOffset } = buildWgslSources(0, { fragment: hook });
        const lines = fragment.split("\n");
        // The include line stays, empty, so the function is on line 2 of the hook
        expect(lines.slice(fragmentHookOffset, fragmentHookOffset + 2)).toEqual([
            "",
            hook.split("\n")[1],
        ]);
        expect(fragment).toContain("fn brio_threePoint");
        // The vertex stage has no texture to read
        const vertex = "#include <brio/retro>\nfn clip(p: ptr<function, vec4f>) {}";
        expect(buildWgslSources(0, { vertex, fragment: hook }).vertex).not.toContain(
            "fn brio_threePoint",
        );
    });

    it("calls the vertex hooks that are defined", () => {
        const clip = "fn clip(p: ptr<function, vec4f>) {}";
        const move = "fn vertex(p: ptr<function, vec3f>, n: ptr<function, vec3f>) {}";
        const calls = (vertex: string): boolean[] => {
            const source = buildWgslSources(0, { vertex }).vertex;
            return ["vertex(&position", "clip(&clipPosition"].map((call) => source.includes(call));
        };
        expect(calls(move)).toEqual([true, false]);
        expect(calls(clip)).toEqual([false, true]);
        expect(calls(`${move}\n${clip}`)).toEqual([true, true]);
    });

    it("calls light() in place of the built-in shading, and surface() only if it is there", () => {
        const light = "fn light(s: BrioSurface, l: BrioLight) -> vec3f { return l.color; }";
        const surface = "fn surface(s: ptr<function, BrioSurface>) {}";
        const calls = (features: number, fragment: string): boolean[] => {
            const sources = buildWgslSources(features, { fragment });
            const names = ["surface(&hook)", "light(hook, ", "* shadow;", "toonLight("];
            return names.map((call) => sources.fragment.includes(call));
        };
        expect(calls(FEATURE_LIT, surface)).toEqual([true, false, false, false]);
        expect(calls(FEATURE_LIT, light)).toEqual([false, true, false, false]);
        expect(calls(FEATURE_LIT, `${surface}\n${light}`)).toEqual([true, true, false, false]);
        // Lit at the vertices, the light would reach the pixel already added up
        const perVertex = FEATURE_LIT | FEATURE_VERTEX_LIGHT;
        expect(calls(perVertex, surface)[2]).toBe(true);
        expect(calls(perVertex, light)[2]).toBe(false);
        expect(buildWgslSources(perVertex, { fragment: light }).vertex).not.toContain(
            "lightVertex",
        );
        // A function of the author with the same name is not the hook
        const own = `${surface}\nfn light(x: f32) -> f32 { return x; } // BrioLight`;
        expect(calls(FEATURE_LIT, own)).toEqual([true, false, false, false]);
    });

    it("carries the fields of BrioVaryings between the stages", () => {
        const struct = "struct BrioVaryings { affine: vec3f, heat: f32 };";
        const sources = buildWgslSources(0, {
            vertex: `${struct}\nfn clip(p: ptr<function, vec4f>) { varyings.heat = 1.0; }`,
            fragment: `${struct}\nfn surface(s: ptr<function, BrioSurface>) {}`,
        });
        expect(sources.vertex).toContain("@location(9) brio_0: vec3f,");
        expect(sources.vertex).toContain("out.brio_1 = varyings.heat;");
        expect(sources.fragment).toContain("@location(10) brio_1: f32,");
        expect(sources.fragment).toContain("varyings.affine = in.brio_0;");
        const many = Array.from({ length: 7 }, (_, i) => `v${i}: f32`).join(", ");
        expect(() => buildWgslSources(0, { vertex: `struct BrioVaryings { ${many} };` })).toThrow(
            /limit of 6/,
        );
        expect(() =>
            buildWgslSources(0, { fragment: "struct BrioVaryings { m: mat4x4f };" }),
        ).toThrow(/BrioVaryings field/);
    });
});

describe("buildCanvasWgsl()", () => {
    it("declares parameters only in the stage whose hook has them", () => {
        const fragment =
            "struct BrioParameters { a: f32 };\nfn fragment(c: ptr<function, vec4f>) {}";
        const vertex = "fn vertex(p: ptr<function, vec2f>) {}";
        const sources = buildCanvasWgsl({ fragment, vertex });
        expect(sources.vertex + sources.fragment).not.toMatch(/^\s*#/m);
        expect(sources.fragment).toContain("@group(2) @binding(0)");
        expect(sources.vertex).not.toContain("@group(2) @binding(1)");
        expect(sources.vertex.split("\n")[sources.vertexHookOffset]).toBe(vertex);
        expect(sources.fragment.split("\n")[sources.fragmentHookOffset]).toBe(
            fragment.split("\n")[0],
        );
        expect(buildCanvasWgsl({}).fragment).not.toContain("fragment(&color)");
    });
});

describe("parameterLayout()", () => {
    it("places fields by the WGSL uniform rules", () => {
        const source = `
            // struct BrioParameters { commented: f32 }
            struct BrioParameters {
                a: f32, // one
                b: vec3f,
                c: f32, /* fills
                the fourth component */
                d: vec2<f32>,
                e: vec4f,
            };`;
        expect(parameterLayout(source)).toEqual([
            { name: "a", size: 1, offset: 0 },
            { name: "b", size: 3, offset: 4 },
            { name: "c", size: 1, offset: 7 },
            { name: "d", size: 2, offset: 8 },
            { name: "e", size: 4, offset: 12 },
        ]);
    });

    it("is empty without a struct", () => {
        expect(parameterLayout(undefined)).toEqual([]);
        expect(parameterLayout("fn surface(s: ptr<function, BrioSurface>) {}")).toEqual([]);
    });

    it("rejects other types and structs that are too large", () => {
        expect(() => parameterLayout("struct BrioParameters { m: mat4x4f }")).toThrow("mat4x4f");
        const fields = Array.from(
            { length: MAX_PARAMETER_FLOATS / 4 + 1 },
            (_, i) => `f${i}: vec4f`,
        );
        expect(() => parameterLayout(`struct BrioParameters { ${fields.join()} }`)).toThrow(
            "limit",
        );
    });
});
