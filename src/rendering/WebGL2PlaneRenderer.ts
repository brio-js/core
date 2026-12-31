import { MAX_RASTER_LINES, RASTER_LINE_FLOATS } from "../objects/BrioRasterPlane";
import type { RasterPlaneDraw } from "./contracts/RenderBackend";
import { spriteLightFloats, spriteLightsGlsl, UNLIT_SPRITES } from "./gpu/SpriteLights";

const PLANE_VERTEX_SHADER = `#version 300 es
uniform vec4 uRect;
uniform vec2 uInvSize;
out highp vec2 vPos;
void main() {
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vPos = corner * uRect.zw;
    vec2 p = uRect.xy + vPos;
    gl_Position = vec4(p.x * uInvSize.x - 1.0, 1.0 - p.y * uInvSize.y, 0.0, 1.0);
}`;

/**
 * Every pixel reads the record of its line and walks along it. The gradients come from the table (the step along the
 * line, and the distance to the next line), so filtering is right even where lines jump.
 */
const PLANE_FRAGMENT_SHADER = `#version 300 es
precision highp float;
precision highp int;
uniform sampler2D uImage;
uniform highp sampler2D uTable;
uniform vec4 uRect;
uniform vec2 uInvPlane;
uniform vec4 uFog;
uniform float uUnits;
uniform int uLines;
uniform bool uRepeat;
${spriteLightsGlsl("u_")}
in highp vec2 vPos;
out vec4 fragColor;
void main() {
    float perPixel = float(uLines) / uRect.w;
    int line = clamp(int(vPos.y * perPixel), 0, uLines - 1);
    vec4 place = texelFetch(uTable, ivec2(0, line), 0);
    vec4 look = texelFetch(uTable, ivec2(1, line), 0);
    if (look.x <= 0.0) {
        fragColor = vec4(0.0);
        return;
    }
    float x = vPos.x * uUnits;
    int other = line + 1 < uLines ? line + 1 : max(line - 1, 0);
    vec4 next = texelFetch(uTable, ivec2(0, other), 0);
    vec2 uv = (place.xy + place.zw * x) * uInvPlane;
    vec2 dx = place.zw * uUnits * uInvPlane;
    vec2 dy = ((next.xy + next.zw * x) * uInvPlane - uv) * perPixel;
    vec4 color = textureGrad(uImage, uv, dx, dy);
    if (!uRepeat && (any(lessThan(uv, vec2(0.0))) || any(greaterThanEqual(uv, vec2(1.0))))) {
        color = vec4(0.0);
    }
    color.rgb = mix(color.rgb, uFog.rgb * color.a, clamp(look.y, 0.0, 1.0));
    if (u_lights[0].w >= 0.0) color.rgb = min(color.rgb * u_lightAt(uRect.xy + vPos, vec3(0.0)), color.a);
    fragColor = color * min(look.x, 1.0) * uFog.a;
}`;

/** Enum of `EXT_texture_filter_anisotropic`. */
const TEXTURE_MAX_ANISOTROPY_EXT = 0x84fe;
/** Samples along the squeezed axis of a floor. */
const MAX_ANISOTROPY = 8;

/** GPU objects of one plane. */
interface PlaneTextures {
    readonly image: WebGLTexture;
    readonly table: WebGLTexture;
    source: object | undefined;
    imageVersion: number;
    tableVersion: number;
    tableLines: number;
    smooth: boolean | undefined;
    repeat: boolean | undefined;
}

/**
 * Draws raster planes (`BrioRasterPlane`) for `WebGL2Backend`: one rectangle per plane, whose fragment shader reads
 * the line table from a float texture. The backend sets the framebuffer, blending and scissor, and forgets its
 * cached bindings afterwards, as for `WebGL2SpriteBatcher`.
 *
 * @internal
 */
export class WebGL2PlaneRenderer {
    #program: WebGLProgram | null = null;
    #failed = false;
    #vao: WebGLVertexArrayObject | null = null;
    #uRect: WebGLUniformLocation | null = null;
    #uInvSize: WebGLUniformLocation | null = null;
    #uInvPlane: WebGLUniformLocation | null = null;
    #uFog: WebGLUniformLocation | null = null;
    #uUnits: WebGLUniformLocation | null = null;
    #uLines: WebGLUniformLocation | null = null;
    #uRepeat: WebGLUniformLocation | null = null;
    #uLights: WebGLUniformLocation | null = null;
    #maxTextureSize = 4096;
    /** `TEXTURE_MAX_ANISOTROPY_EXT` and the level used, `0` without the extension. */
    #anisotropy = 0;
    #textures = new WeakMap<object, PlaneTextures>();
    #owned = new Set<PlaneTextures>();
    #gl: WebGL2RenderingContext | null = null;
    readonly #finalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<PlaneTextures>((entry) => {
                  if (this.#owned.delete(entry) && this.#gl) this.#delete(this.#gl, entry);
              })
            : undefined;

    /**
     * Draws one plane into the bound framebuffer.
     *
     * @param gl Context
     * @param plane Plane to draw
     * @param canvasWidth Framebuffer width in pixels
     * @param canvasHeight Framebuffer height in pixels
     * @param lights Block of `gpu/SpriteLights.ts`, or `undefined` for the full colors
     * @returns `false` when the program cannot be built or the image is larger than the context allows
     */
    public draw(
        gl: WebGL2RenderingContext,
        plane: Readonly<RasterPlaneDraw>,
        canvasWidth: number,
        canvasHeight: number,
        lights: Float32Array | undefined,
    ): boolean {
        if (!this.#program && !this.#setup(gl)) return false;
        const image = plane.image;
        if (image.width > this.#maxTextureSize || image.height > this.#maxTextureSize) return false;
        const entry = this.#texturesOf(gl, plane);
        gl.useProgram(this.#program);
        gl.bindVertexArray(this.#vao);
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, entry.table);
        this.#uploadTable(gl, entry, plane);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, entry.image);
        this.#uploadImage(gl, entry, plane);
        gl.uniform4f(this.#uRect, plane.x, plane.y, plane.width, plane.height);
        gl.uniform2f(this.#uInvSize, 2 / Math.max(1, canvasWidth), 2 / Math.max(1, canvasHeight));
        gl.uniform2f(this.#uInvPlane, 1 / plane.planeWidth, 1 / plane.planeHeight);
        gl.uniform4f(this.#uFog, plane.fogR, plane.fogG, plane.fogB, plane.opacity);
        gl.uniform1f(this.#uUnits, plane.unitsPerPixel);
        gl.uniform1i(this.#uLines, plane.lines);
        gl.uniform1i(this.#uRepeat, plane.repeat ? 1 : 0);
        if (lights) gl.uniform4fv(this.#uLights, lights, 0, spriteLightFloats(lights));
        else gl.uniform4fv(this.#uLights, UNLIT_SPRITES);
        gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
        return true;
    }

    /** Forgets every GPU object after a context loss (they died with the context). */
    public reset(): void {
        this.#program = null;
        this.#failed = false;
        this.#vao = null;
        this.#textures = new WeakMap();
        this.#owned.clear();
    }

    /** Deletes every GPU object this renderer created. */
    public dispose(gl: WebGL2RenderingContext | null): void {
        if (gl) {
            for (const entry of this.#owned) this.#delete(gl, entry);
            if (this.#vao) gl.deleteVertexArray(this.#vao);
            if (this.#program) gl.deleteProgram(this.#program);
        }
        this.reset();
        this.#gl = null;
    }

    #delete(gl: WebGL2RenderingContext, entry: PlaneTextures): void {
        gl.deleteTexture(entry.image);
        gl.deleteTexture(entry.table);
    }

    #texturesOf(gl: WebGL2RenderingContext, plane: Readonly<RasterPlaneDraw>): PlaneTextures {
        let entry = this.#textures.get(plane.key);
        if (!entry) {
            entry = {
                image: gl.createTexture(),
                table: gl.createTexture(),
                source: undefined,
                imageVersion: -1,
                tableVersion: -1,
                tableLines: 0,
                smooth: undefined,
                repeat: undefined,
            };
            this.#textures.set(plane.key, entry);
            this.#owned.add(entry);
            this.#finalizer?.register(plane.key, entry);
        }
        return entry;
    }

    #uploadTable(
        gl: WebGL2RenderingContext,
        entry: PlaneTextures,
        plane: Readonly<RasterPlaneDraw>,
    ): void {
        const lines = Math.min(MAX_RASTER_LINES, plane.lines);
        if (entry.tableVersion === plane.tableVersion && entry.tableLines >= lines) return;
        const texels = RASTER_LINE_FLOATS / 4;
        if (entry.tableLines < lines) {
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA32F,
                texels,
                lines,
                0,
                gl.RGBA,
                gl.FLOAT,
                plane.table,
            );
            entry.tableLines = lines;
        } else {
            gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, texels, lines, gl.RGBA, gl.FLOAT, plane.table);
        }
        entry.tableVersion = plane.tableVersion;
    }

    #uploadImage(
        gl: WebGL2RenderingContext,
        entry: PlaneTextures,
        plane: Readonly<RasterPlaneDraw>,
    ): void {
        if (entry.source !== plane.image || entry.imageVersion !== plane.imageVersion) {
            gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
            gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, plane.image);
            gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
            entry.source = plane.image;
            entry.imageVersion = plane.imageVersion;
            // The mipmaps belong to the old pixels
            entry.smooth = undefined;
        }
        if (entry.smooth !== plane.smooth) {
            entry.smooth = plane.smooth;
            if (plane.smooth) gl.generateMipmap(gl.TEXTURE_2D);
            gl.texParameteri(
                gl.TEXTURE_2D,
                gl.TEXTURE_MIN_FILTER,
                plane.smooth ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST,
            );
            gl.texParameteri(
                gl.TEXTURE_2D,
                gl.TEXTURE_MAG_FILTER,
                plane.smooth ? gl.LINEAR : gl.NEAREST,
            );
            if (this.#anisotropy > 0) {
                // Floors are squeezed along one axis: without it, plain mipmaps blur them far too early
                gl.texParameterf(
                    gl.TEXTURE_2D,
                    TEXTURE_MAX_ANISOTROPY_EXT,
                    plane.smooth ? this.#anisotropy : 1,
                );
            }
        }
        if (entry.repeat !== plane.repeat) {
            entry.repeat = plane.repeat;
            const wrap = plane.repeat ? gl.REPEAT : gl.CLAMP_TO_EDGE;
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
        }
    }

    #setup(gl: WebGL2RenderingContext): boolean {
        if (this.#failed) return false;
        this.#gl = gl;
        const vs = gl.createShader(gl.VERTEX_SHADER);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        const program = gl.createProgram();
        if (!vs || !fs || !program) {
            this.#failed = true;
            return false;
        }
        gl.shaderSource(vs, PLANE_VERTEX_SHADER);
        gl.compileShader(vs);
        gl.shaderSource(fs, PLANE_FRAGMENT_SHADER);
        gl.compileShader(fs);
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        const linked: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
        if (linked !== true) {
            gl.deleteProgram(program);
            this.#failed = true;
            return false;
        }
        const maxSize: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        if (typeof maxSize === "number" && maxSize > 0) this.#maxTextureSize = maxSize;
        const extension = gl.getExtension("EXT_texture_filter_anisotropic");
        if (extension) {
            const max: unknown = gl.getParameter(extension.MAX_TEXTURE_MAX_ANISOTROPY_EXT);
            this.#anisotropy = typeof max === "number" ? Math.min(MAX_ANISOTROPY, max) : 0;
        }
        this.#program = program;
        this.#uRect = gl.getUniformLocation(program, "uRect");
        this.#uInvSize = gl.getUniformLocation(program, "uInvSize");
        this.#uInvPlane = gl.getUniformLocation(program, "uInvPlane");
        this.#uFog = gl.getUniformLocation(program, "uFog");
        this.#uUnits = gl.getUniformLocation(program, "uUnits");
        this.#uLines = gl.getUniformLocation(program, "uLines");
        this.#uRepeat = gl.getUniformLocation(program, "uRepeat");
        this.#uLights = gl.getUniformLocation(program, "u_lights");
        gl.useProgram(program);
        gl.uniform1i(gl.getUniformLocation(program, "uImage"), 0);
        gl.uniform1i(gl.getUniformLocation(program, "uTable"), 1);
        this.#vao = gl.createVertexArray();
        return true;
    }
}

/** Shader sources of the raster planes, for the offline GLSL check. */
export const PLANE_SHADERS = { vertex: PLANE_VERTEX_SHADER, fragment: PLANE_FRAGMENT_SHADER };
