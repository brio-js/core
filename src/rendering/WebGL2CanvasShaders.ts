import type { BrioMaterial } from "../assets/BrioMaterial";
import type { BrioShader, BrioShaderHooks } from "../assets/BrioShader";
import { glslHook } from "../assets/ShaderIncludes";
import { BrioConsole } from "../debugging/BrioConsole";
import { CANVAS_INFLUENCES, INFLUENCE_BINDING_GL, INFLUENCE_BLOCK_GL } from "./gpu/Influences";
import { loadedShaderOf } from "./gpu/ShaderDomain";
import { glslErrors } from "./gpu/ShaderReport";
import { spriteLightsGlsl } from "./gpu/SpriteLights";
import type { ParameterLocations } from "./WebGL2ShaderParameters";

/** Built-ins of both hooks. The engine names start with `brio_`, which hooks may not use. */
const BUILT_INS = `uniform highp float brio_time;
uniform highp vec2 brio_invSize;
#define TIME brio_time
#define RESOLUTION (2.0 / brio_invSize)
#define CANVAS_SHADER`;

/** Places of the world and of the sprite, from `brio_base` and `brio_axes`: the box of the sprite in the world. */
const PLACES = `vec2 spriteToWorld(vec2 place) { return brio_base + brio_axes.xy * place.x + brio_axes.zw * place.y; }
vec2 worldToSprite(vec2 place) {
    float area = brio_axes.x * brio_axes.w - brio_axes.y * brio_axes.z;
    if (area == 0.0) return vec2(0.0);
    vec2 at = place - brio_base;
    return vec2(at.x * brio_axes.w - at.y * brio_axes.z, at.y * brio_axes.x - at.x * brio_axes.y) / area;
}`;

/**
 * GLSL of a sprite batch drawn with the hooks of a `BrioShader` whose domain is `"canvas"`. The instance attributes are
 * those of the plain sprite programs; a batch holds one image.
 *
 * @internal
 * @param hooks GLSL hooks
 */
export function buildCanvasShaderSources(hooks: BrioShaderHooks): {
    vertex: string;
    fragment: string;
} {
    return {
        vertex: `#version 300 es
layout(location = 0) in vec2 brio_origin;
layout(location = 1) in vec4 brio_edges;
layout(location = 2) in vec4 brio_uvRect;
layout(location = 3) in vec2 brio_look;
layout(location = 4) in float brio_grid;
// Canvas pixels to the world: the two axes, and the origin
uniform highp vec4 brio_viewAxes;
uniform highp vec2 brio_viewBase;
uniform highp vec2 brio_imageSize;
${BUILT_INS}
out highp vec2 brio_box;
flat out highp vec4 brio_rect;
flat out highp vec2 brio_size;
flat out highp float brio_opacity;
flat out highp vec2 brio_base;
flat out highp vec4 brio_axes;
${PLACES}
${glslHook(hooks.vertex, CANVAS_INFLUENCES)}
void main() {
    // A strip of rows of cells, which starts at vertex 1 (gridVertices())
    ivec2 cells = ivec2(int(brio_grid) % 256, int(brio_grid) / 256);
    int across = 2 * cells.x + 4;
    int k = clamp(gl_VertexID % across - 1, 0, across - 3);
    vec2 corner = vec2(float(k >> 1), float(gl_VertexID / across + (k & 1))) / vec2(cells);
    mat2 toWorld = mat2(brio_viewAxes.xy, brio_viewAxes.zw);
    brio_base = toWorld * brio_origin + brio_viewBase;
    brio_axes = vec4(toWorld * brio_edges.xy, toWorld * brio_edges.zw);
    brio_box = corner;
    brio_rect = brio_uvRect;
    brio_size = (brio_uvRect.zw - brio_uvRect.xy) * brio_imageSize;
    brio_opacity = brio_look.x;
${hooks.vertex ? "    vertex(corner);" : ""}
    vec2 p = brio_origin + brio_edges.xy * corner.x + brio_edges.zw * corner.y;
    gl_Position = vec4(p.x * brio_invSize.x - 1.0, 1.0 - p.y * brio_invSize.y, 0.0, 1.0);
}`,
        fragment: `#version 300 es
precision highp float;
uniform sampler2D brio_image;
${BUILT_INS}
in highp vec2 brio_box;
flat in highp vec4 brio_rect;
flat in highp vec2 brio_size;
flat in highp float brio_opacity;
flat in highp vec2 brio_base;
flat in highp vec4 brio_axes;
${PLACES}
${spriteLightsGlsl("brio_")}
out vec4 brio_color;
vec2 brio_dx;
vec2 brio_dy;
// Samples of a covered edge pixel can lie outside the box, where the image does not continue
#define UV clamp(brio_box, 0.0, 1.0)
#define SCREEN_UV vec2(gl_FragCoord.x * brio_invSize.x * 0.5, 1.0 - gl_FragCoord.y * brio_invSize.y * 0.5)
#define SPRITE_SIZE brio_size
vec4 sampleSprite(vec2 uv) {
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return vec4(0.0);
    // Like drawImage() with a source rectangle, filtering never reads texels outside it
    vec2 inner = min(0.5 / brio_size, 0.5);
    vec2 at = mix(brio_rect.xy, brio_rect.zw, clamp(uv, inner, 1.0 - inner));
    // The hook may sample in a branch: the derivatives were taken before it
    vec4 texel = textureGrad(brio_image, at, brio_dx, brio_dy);
    return texel.a > 0.0 ? vec4(texel.rgb / texel.a, texel.a) : vec4(0.0);
}
${glslHook(hooks.fragment, CANVAS_INFLUENCES)}
void main() {
    vec2 span = brio_rect.zw - brio_rect.xy;
    brio_dx = dFdx(brio_box) * span;
    brio_dy = dFdy(brio_box) * span;
    vec4 color = sampleSprite(UV);
${hooks.fragment ? "    fragment(color);" : ""}
    color = clamp(color, 0.0, 1.0);
    if (brio_lights[0].w >= 0.0) {
        vec2 at = vec2(gl_FragCoord.x, 2.0 / brio_invSize.y - gl_FragCoord.y);
        color.rgb = min(color.rgb * brio_lightAt(at, vec3(0.0)), 1.0);
    }
    brio_color = vec4(color.rgb * color.a, color.a) * brio_opacity;
}`,
    };
}

/** Points the block of influences of `program`, if it reads one, to the buffer of the backend. @internal */
export function bindInfluences(gl: WebGL2RenderingContext, program: WebGLProgram): void {
    const index = gl.getUniformBlockIndex(program, INFLUENCE_BLOCK_GL);
    // gl.INVALID_INDEX
    if (index !== 0xffffffff) gl.uniformBlockBinding(program, index, INFLUENCE_BINDING_GL);
}

/** A linked program of a canvas shader. @internal */
export interface CanvasProgram {
    readonly program: WebGLProgram;
    readonly time: WebGLUniformLocation | null;
    readonly invSize: WebGLUniformLocation | null;
    readonly imageSize: WebGLUniformLocation | null;
    readonly lights: WebGLUniformLocation | null;
    readonly viewAxes: WebGLUniformLocation | null;
    readonly viewBase: WebGLUniformLocation | null;
    readonly parameters: ParameterLocations;
}

/** What was built from one version of a shader; when it failed, `program` is that of the last good version, if any. */
interface BuiltShader {
    readonly version: number;
    readonly program: CanvasProgram | undefined;
}

/**
 * The programs of the `"canvas"` shaders of one WebGL2 context, linked on first use and again when a shader changes.
 *
 * @internal
 */
export class WebGL2CanvasShaders {
    readonly #built = new Map<number, BuiltShader>();

    /**
     * The program that draws the sprites of `material`.
     *
     * @returns `undefined` when they are drawn plain: no usable shader, or one that never compiled (reported once)
     */
    public programOf(
        gl: WebGL2RenderingContext,
        material: BrioMaterial,
    ): CanvasProgram | undefined {
        const shader = loadedShaderOf(material, "canvas");
        if (!shader || !(shader.fragment || shader.vertex)) return undefined;
        const built = this.#built.get(shader.id);
        if (built?.version === shader.version) return built.program;
        const linked = this.#link(gl, shader);
        if (linked && built?.program) gl.deleteProgram(built.program.program);
        const program = linked ?? built?.program;
        this.#built.set(shader.id, { version: shader.version, program });
        return program;
    }

    /** Forgets every program; deletes them unless the context was lost (`gl` is then `null`). */
    public clear(gl: WebGL2RenderingContext | null): void {
        if (gl) {
            for (const { program } of this.#built.values()) {
                if (program) gl.deleteProgram(program.program);
            }
        }
        this.#built.clear();
    }

    #link(gl: WebGL2RenderingContext, shader: BrioShader): CanvasProgram | undefined {
        const sources = buildCanvasShaderSources(shader);
        const vs = gl.createShader(gl.VERTEX_SHADER);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        const program = gl.createProgram();
        // Lost context: nothing to report, and the backend rebuilds everything when it is restored
        if (!vs || !fs) return undefined;
        gl.shaderSource(vs, sources.vertex);
        gl.compileShader(vs);
        gl.shaderSource(fs, sources.fragment);
        gl.compileShader(fs);
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        const linked: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
        if (linked !== true) {
            const vertexLog = gl.getShaderInfoLog(vs);
            const fragmentLog = gl.getShaderInfoLog(fs);
            const programLog = gl.getProgramInfoLog(program);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            gl.deleteProgram(program);
            if (!gl.isContextLost()) {
                BrioConsole.report(
                    "error",
                    `BrioJS WebGL2Backend: BrioShader '${shader.name}' failed to compile; its 2D objects keep the last source that compiled, or are drawn without it. In the driver message, line numbers of source 1 are lines of the hook.`,
                    [vertexLog, fragmentLog, programLog].filter(Boolean).join("\n"),
                );
                const errors = [
                    ...glslErrors(vertexLog, "vertex"),
                    ...glslErrors(fragmentLog, "fragment"),
                ];
                shader.reportCompile({
                    backend: "webgl2",
                    version: shader.version,
                    ok: false,
                    errors: errors.length > 0 ? errors : glslErrors(programLog),
                });
            }
            return undefined;
        }
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        shader.reportCompile({ backend: "webgl2", version: shader.version, ok: true, errors: [] });
        bindInfluences(gl, program);
        gl.useProgram(program);
        gl.uniform1i(gl.getUniformLocation(program, "brio_image"), 0);
        return {
            program,
            time: gl.getUniformLocation(program, "brio_time"),
            invSize: gl.getUniformLocation(program, "brio_invSize"),
            imageSize: gl.getUniformLocation(program, "brio_imageSize"),
            lights: gl.getUniformLocation(program, "brio_lights"),
            viewAxes: gl.getUniformLocation(program, "brio_viewAxes"),
            viewBase: gl.getUniformLocation(program, "brio_viewBase"),
            parameters: new Map(),
        };
    }
}
