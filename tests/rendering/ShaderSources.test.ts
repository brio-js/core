import { describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
    buildShaderSources,
    buildSkinnedDepthShaders,
    ERROR_MATERIAL_SHADERS,
    SHADOW_DEPTH_SHADERS,
} from "../../src/rendering/WebGL2Backend";
import { SHADER_FEATURE_COMBINATIONS } from "../../src/rendering/gpu/MaterialFeatures";
import { buildCanvasShaderSources } from "../../src/rendering/WebGL2CanvasShaders";
import { PLANE_SHADERS } from "../../src/rendering/WebGL2PlaneRenderer";
import { SPRITE_SHADERS } from "../../src/rendering/WebGL2SpriteBatcher";

// The fake WebGL2 context used by the other tests cannot compile GLSL. When the Khronos reference compiler is
// installed (`glslangValidator`, package `glslang`), every program variant is compiled offline as GLSL ES 3.00,
// so shader errors show up without a browser. CI images without it skip this suite.
const validator = spawnSync("glslangValidator", ["--version"], { encoding: "utf8" });
const available = validator.status === 0;

describe.skipIf(!available)("WebGL2 shader sources (glslangValidator)", () => {
    it("compiles every vertex and fragment variant", () => {
        const dir = mkdtempSync(join(tmpdir(), "brio-shaders-"));
        try {
            const failures: string[] = [];
            const variants = SHADER_FEATURE_COMBINATIONS.map((features) => ({
                name: `features ${features}`,
                sources: buildShaderSources(features),
            }));
            variants.push({ name: "shadow depth", sources: SHADOW_DEPTH_SHADERS });
            variants.push({ name: "skinned depth", sources: buildSkinnedDepthShaders(false) });
            variants.push({ name: "skinned crowd depth", sources: buildSkinnedDepthShaders(true) });
            variants.push({ name: "raster plane", sources: PLANE_SHADERS });
            SPRITE_SHADERS.forEach((sources, i) =>
                variants.push({ name: `sprites ${i}`, sources }),
            );
            variants.push({ name: "error material", sources: ERROR_MATERIAL_SHADERS });
            // A custom BrioShader using both hooks, every built-in, a uniform of each kind and the BrioSurface fields
            const hooks = {
                vertex: `uniform float uWaveHeight;
void vertex(inout vec3 position, inout vec3 normal) {
    position.y += sin(position.x * 2.0 + TIME) * uWaveHeight;
    normal = normalize(normal + vec3(0.0, 0.1, 0.0) * distance(CAMERA_POSITION, position));
}`,
                fragment: `uniform vec3 uDeepColor;
uniform vec4 uParams;
void surface(inout BrioSurface s) {
    s.baseColor = mix(uDeepColor, s.baseColor, 0.5 + 0.5 * sin(s.worldPosition.x + TIME));
    s.emissive += vec3(uParams.x) * s.uv.x;
    s.roughness = 0.1;
    s.metalness = uParams.y;
    s.opacity *= 0.9;
    s.normal = normalize(s.normal + vec3(0.0, uParams.z, 0.0));
}`,
            };
            for (const features of SHADER_FEATURE_COMBINATIONS) {
                variants.push({
                    name: `hooks ${features}`,
                    sources: buildShaderSources(features, hooks),
                });
            }
            // Every built-in and include of the surface domain
            const retro = {
                vertex: `#include <brio/retro>
varying vec3 vAffine;
varying float vHeat;
void vertex(inout vec3 position, inout vec3 normal) { vHeat = position.y + UV.x + UV2.y + TANGENT.w; }
void clip(inout vec4 position) {
    position = brio_snap(position, RESOLUTION * 0.5);
    vAffine = brio_affine(UV, position.w);
}`,
                fragment: `#include <brio/retro>
varying vec3 vAffine;
varying float vHeat;
void surface(inout BrioSurface s) {
    vec2 uv = brio_affineUv(vAffine) + UV2;
    s.baseColor = COLOR.rgb * (brio_threePoint(uv) + sampleMap(uv / MAP_SIZE)).rgb * vHeat;
    s.opacity = sampleMapLevel(gl_FragCoord.xy / RESOLUTION, 1.0).a;
}`,
            };
            for (const features of SHADER_FEATURE_COMBINATIONS) {
                variants.push({
                    name: `retro ${features}`,
                    sources: buildShaderSources(features, retro),
                });
            }
            const reads =
                "for (int i = 0; i < BRIO_INFLUENCE_COUNT; i++) color += BRIO_INFLUENCES[i].velocity;";
            variants.push({
                name: "sway",
                sources: buildShaderSources(0, {
                    vertex: `#include <brio/sway>
void vertex(inout vec3 position, inout vec3 normal) { position = brio_sway(position, 1.0, 0.5); }`,
                    fragment: `#include <brio/sway>
void surface(inout BrioSurface s) { vec3 color = brio_push(s.worldPosition); ${reads} s.emissive = color; }`,
                }),
            });
            const canvasVertex = `uniform vec2 uMove;
void vertex(inout vec2 position) { position += uMove * sin(TIME) / RESOLUTION; }`;
            const canvasFragment = `uniform vec3 uTint;
void fragment(inout vec4 color) {
    if (UV.x > 0.5) color = sampleSprite(UV + 1.0 / SPRITE_SIZE);
    color.rgb = mix(color.rgb, uTint, SCREEN_UV.y * sin(TIME) / RESOLUTION.x);
}`;
            for (const [name, canvasHooks] of Object.entries({
                "canvas fragment": { fragment: canvasFragment },
                "canvas vertex": { vertex: canvasVertex },
                "canvas both": { fragment: canvasFragment, vertex: canvasVertex },
                "canvas sway": {
                    vertex: `#include <brio/sway>
void vertex(inout vec2 corner) { corner = brio_sway(corner, 8.0); }`,
                    fragment: `#include <brio/sway>
void fragment(inout vec4 c) { vec3 color = brio_push(vec3(spriteToWorld(UV), 0.0)); ${reads} c.rgb = color; }`,
                },
            })) {
                variants.push({ name, sources: buildCanvasShaderSources(canvasHooks) });
            }
            for (const { name, sources } of variants) {
                for (const [stage, source] of [
                    ["vert", sources.vertex],
                    ["frag", sources.fragment],
                ] as const) {
                    const file = join(dir, `${name.replace(/\W+/g, "_")}.${stage}`);
                    writeFileSync(file, source);
                    const result = spawnSync("glslangValidator", ["-S", stage, file], {
                        encoding: "utf8",
                    });
                    if (result.status !== 0) {
                        failures.push(`${name} (${stage}):\n${result.stdout}`);
                    }
                }
            }
            expect(failures).toEqual([]);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
    });
});
