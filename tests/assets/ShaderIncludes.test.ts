import { describe, expect, it } from "vitest";
import { BrioShader } from "../../src/assets/BrioShader";
import {
    definesFunction,
    glslHook,
    includedCode,
    withoutIncludes,
} from "../../src/assets/ShaderIncludes";

const HOOK = "void surface(inout BrioSurface s) {}";

describe("shader includes", () => {
    it("brings each include once, after the ones it includes itself", () => {
        BrioShader.registerInclude("test/base", { glsl: "float base() { return 1.0; }" });
        BrioShader.registerInclude("test/left", {
            glsl: "#include <test/base>\nfloat left() { return base(); }",
        });
        BrioShader.registerInclude("test/right", {
            glsl: "  #include <test/base>\nfloat right() { return base(); }",
        });
        const code = includedCode(`#include <test/left>\n#include < test/right >\n${HOOK}`, "glsl");
        expect(code.match(/float \w+/g)).toEqual(["float base", "float left", "float right"]);
        expect(code).not.toContain("#include");
    });

    it("keeps the line numbers of the hook and marks the included code as another source", () => {
        BrioShader.registerInclude("test/lines", { glsl: "float two() { return 2.0; }" });
        const source = `uniform float uA;\n#include <test/lines>\n${HOOK}`;
        expect(withoutIncludes(source)).toBe(`uniform float uA;\n\n${HOOK}`);
        expect(glslHook(source)).toBe(
            `#line 1 2\nfloat two() { return 2.0; }\n#line 1 1\nuniform float uA;\n\n${HOOK}\n#line 0 0`,
        );
        expect(glslHook(HOOK)).toBe(`#line 1 1\n${HOOK}\n#line 0 0`);
        expect(glslHook(undefined)).toBe("");
    });

    it("refuses unknown, circular and untranslated includes when the shader is made", () => {
        const make = (name: string, language: "glsl" | "wgsl" = "glsl") =>
            new BrioShader("shd", { [language]: { fragment: `#include <${name}>\n${HOOK}` } });
        expect(() => make("test/missing")).toThrow("Shader 'shd': Shader include 'test/missing'");
        BrioShader.registerInclude("test/a", { glsl: "#include <test/b>" });
        BrioShader.registerInclude("test/b", { glsl: "#include <test/a>" });
        expect(() => make("test/a")).toThrow(/test\/a' > 'test\/b' > 'test\/a' is circular/);
        expect(() => make("test/a", "wgsl")).toThrow(/no WGSL code/);
    });

    it("protects the names of the engine", () => {
        expect(() => BrioShader.registerInclude("brio/mine", { glsl: "" })).toThrow(/reserved/);
        expect(() => BrioShader.registerInclude("a>b", { glsl: "" })).toThrow(/not a name/);
        expect(() => BrioShader.registerInclude(" a", { glsl: "" })).toThrow(/not a name/);
        const snap = "void clip(inout vec4 p) { p = brio_snap(p, vec2(64.0)); }";
        // A name of the engine is usable only through the include that brings it
        expect(() => new BrioShader("shd", { vertex: snap })).toThrow(/reserved name 'brio_snap'/);
        const source = `#include <brio/retro>\n${snap}`;
        expect(new BrioShader("shd", { vertex: source }).vertex).toBe(source);
        expect(() => new BrioShader("shd", { vertex: `${source}\nfloat brio_mine;` })).toThrow(
            /reserved name 'brio_mine'/,
        );
    });

    it("finds the functions that a hook defines, and not the ones in comments", () => {
        expect(definesFunction("void clip (inout vec4 p) {}", "clip")).toBe(true);
        expect(definesFunction("fn clip(p: ptr<function, vec4f>) {}", "clip")).toBe(true);
        expect(definesFunction("// void clip(inout vec4 p) {}", "clip")).toBe(false);
        expect(definesFunction("/* void\nclip() */ void vertex() {}", "clip")).toBe(false);
        expect(definesFunction("void clipped(inout vec4 p) {}", "clip")).toBe(false);
        expect(definesFunction(undefined, "clip")).toBe(false);
    });
});
