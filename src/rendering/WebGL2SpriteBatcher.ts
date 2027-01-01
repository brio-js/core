import type { BrioMaterial } from "../assets/BrioMaterial";
import type { SpriteDraw, SpriteImage, SpriteView } from "./contracts/RenderBackend";
import {
    ADDITIVE_SLOT,
    FLOATS_PER_SPRITE,
    gridVertices,
    imageHeight,
    imageWidth,
    isDynamicImage,
    NORMAL_SLOT,
    packSprite,
    SPRITE_BATCH_CAPACITY,
    SPRITE_TEXTURE_SLOTS,
    spriteGrid,
} from "./gpu/SpritePacking";
import { IDENTITY_VIEW, inverseView, sameView, VIEW_FLOATS } from "./gpu/SpriteViews";
import { textureBytes, type GpuMemory } from "./gpu/GpuMemory";
import {
    sameSpriteLights,
    SPRITE_LIGHT_FLOATS,
    spriteLightFloats,
    spriteLightsGlsl,
    UNLIT_SPRITES,
} from "./gpu/SpriteLights";
import type { ShaderGlobalValues } from "./gpu/ShaderGlobalValues";
import { NO_TINT } from "./tintedImages";
import { WebGL2CanvasShaders, type CanvasProgram } from "./WebGL2CanvasShaders";
import { uploadShaderParameters } from "./WebGL2ShaderParameters";

const STRIDE = FLOATS_PER_SPRITE * 4;

/** Instanced quad: four corners from `gl_VertexID`, placed in canvas pixels, then mapped to clip space. */
const SPRITE_VERTEX_SHADER = `#version 300 es
layout(location = 0) in vec2 aOrigin;
layout(location = 1) in vec4 aEdges;
layout(location = 2) in vec4 aUv;
layout(location = 3) in vec2 aLook;
layout(location = 4) in float aTint;
uniform vec2 uInvSize;
uniform vec2 uHalfTexel[${SPRITE_TEXTURE_SLOTS}];
out highp vec2 vUv;
flat out highp vec4 vUvClamp;
flat out mediump vec4 vColor;
flat out int vSlot;
void main() {
    vec2 corner = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
    vec2 p = aOrigin + aEdges.xy * corner.x + aEdges.zw * corner.y;
    vUv = mix(aUv.xy, aUv.zw, corner);
    float cover = aLook.y < ${ADDITIVE_SLOT}.0 ? 1.0 : 0.0;
    vSlot = int(aLook.y) % ${ADDITIVE_SLOT};
    // Like drawImage() with a source rectangle, filtering never reads texels outside it
    vec2 halfTexel = uHalfTexel[vSlot];
    vUvClamp = vec4(aUv.xy + halfTexel, aUv.zw - halfTexel);
    // Premultiplied: without its alpha, a color is added to the picture and hides nothing
    vec3 tint = vec3(floor(aTint / 65536.0), floor(mod(aTint, 65536.0) / 256.0), mod(aTint, 256.0)) / 255.0;
    vColor = vec4(tint, cover) * aLook.x;
    gl_Position = vec4(p.x * uInvSize.x - 1.0, 1.0 - p.y * uInvSize.y, 0.0, 1.0);
}`;

/**
 * Premultiplied texel times tint and opacity, blended with `ONE, ONE_MINUS_SRC_ALPHA` like the 2D canvas. The batch of one
 * image, the most common, gets a program without the branches.
 */
function spriteFragmentShader(slots: number): string {
    const reads: string[] = [];
    for (let i = 0; i < slots; i++) {
        const read = `color = texture(uImages[${i}], uv);`;
        if (slots === 1) reads.push(`    ${read}`);
        else if (i === slots - 1) reads.push(`    else ${read}`);
        else reads.push(`    ${i > 0 ? "else " : ""}if (vSlot == ${i}) ${read}`);
    }
    return `#version 300 es
precision mediump float;
uniform sampler2D uImages[${slots}];
in highp vec2 vUv;
flat in highp vec4 vUvClamp;
flat in mediump vec4 vColor;
flat in int vSlot;
out vec4 fragColor;
void main() {
    highp vec2 uv = clamp(vUv, vUvClamp.xy, max(vUvClamp.xy, vUvClamp.zw));
    vec4 color;
${reads.join("\n")}
    fragColor = color * vColor;
}`;
}

/** The vertex shader of batches with lights: the plain one, with the place and the axes of the image for the normals. */
const LIT_VERTEX_SHADER = SPRITE_VERTEX_SHADER.replace(
    "flat out int vSlot;",
    `flat out int vSlot;
out highp vec2 vAt;
flat out highp vec4 vAxes;
flat out int vLook;`,
)
    .replace(
        `aLook.y < ${ADDITIVE_SLOT}.0 ? 1.0 : 0.0`,
        `(int(aLook.y) & ${ADDITIVE_SLOT}) == 0 ? 1.0 : 0.0`,
    )
    .replace(
        "    gl_Position",
        `    vAt = p;
    vAxes = vec4(normalize(aEdges.xy), normalize(aEdges.zw));
    vLook = int(aLook.y);
    gl_Position`,
    );

/** Lines that read the texture of the slot of the sprite from `images` into `into`. */
function readSlot(images: string, into: string): string {
    return Array.from({ length: SPRITE_TEXTURE_SLOTS }, (_, i) => {
        const test = i === SPRITE_TEXTURE_SLOTS - 1 ? "else" : `if (vSlot == ${i})`;
        const read = `${into} = texture(${images}[${i}], uv);`;
        return `    ${i > 0 && test !== "else" ? "else " : ""}${test} ${read}`;
    }).join("\n");
}

/** One program for every batch with lights: the shorter one of a single image would hardly be seen next to them. */
const LIT_FRAGMENT_SHADER = `#version 300 es
precision highp float;
uniform sampler2D uImages[${SPRITE_TEXTURE_SLOTS}];
uniform sampler2D uNormals[${SPRITE_TEXTURE_SLOTS}];
${spriteLightsGlsl("u_")}
in highp vec2 vUv;
flat in highp vec4 vUvClamp;
flat in mediump vec4 vColor;
flat in int vSlot;
in highp vec2 vAt;
flat in highp vec4 vAxes;
flat in int vLook;
out vec4 fragColor;
void main() {
    vec2 uv = clamp(vUv, vUvClamp.xy, max(vUvClamp.xy, vUvClamp.zw));
    vec4 color;
${readSlot("uImages", "color")}
    // An additive sprite is light itself
    if ((vLook & ${ADDITIVE_SLOT}) == 0) {
        vec3 normal = vec3(0.0);
        if ((vLook & ${NORMAL_SLOT}) != 0) {
            vec4 relief;
        ${readSlot("uNormals", "relief").replaceAll("\n", "\n        ")}
            vec3 n = relief.xyz * 2.0 - 1.0;
            // Green points up, and the axis of the image down
            normal = normalize(vec3(n.x * vAxes.xy - n.y * vAxes.zw, max(n.z, 0.01)));
        }
        color.rgb = min(color.rgb * u_lightAt(vAt, normal), color.a);
    }
    fragColor = color * vColor;
}`;

/** Shader sources of the sprite programs, for the offline GLSL check. */
export const SPRITE_SHADERS = [
    ...[1, SPRITE_TEXTURE_SLOTS].map((slots) => ({
        vertex: SPRITE_VERTEX_SHADER,
        fragment: spriteFragmentShader(slots),
    })),
    { vertex: LIT_VERTEX_SHADER, fragment: LIT_FRAGMENT_SHADER },
];

/** A linked sprite program and its uniforms. */
interface SpriteProgram {
    readonly program: WebGLProgram;
    readonly uInvSize: WebGLUniformLocation | null;
    readonly uHalfTexel: WebGLUniformLocation | null;
    readonly uLights: WebGLUniformLocation | null;
}

/** GPU copy of a sprite image. */
interface SpriteTexture {
    texture: WebGLTexture;
    width: number;
    height: number;
    /** Filter the sprites of the batch want (`true`: linear with mipmaps). */
    smooth: boolean;
    /** Filter the texture was last set to. */
    filtered: boolean | undefined;
    /** Whether the mipmaps match the pixels; built when a smooth sprite first needs them. */
    mipmaps: boolean;
    /** Set when an image loads again (new `src`): uploaded again before its next use. */
    stale: boolean;
    /** A canvas can be redrawn at any time: uploaded again once per run, or when its version changes. */
    dynamic: boolean;
    /** Run the texture was last uploaded in. */
    run: number;
    /** `SpriteDraw.version` of the last upload. */
    version: number;
    /** Slot of the texture in the batch being filled, `-1` outside it. */
    slot: number;
    /** Whether the batch being filled reads it as a normal map. */
    relief: boolean;
}

/** What `#textureOf()` found for an image. */
const NOT_READY = 0;
const TOO_LARGE = 1;

/**
 * Draws 2D sprites as instanced quads for `WebGL2Backend` (T-01): one instance per sprite in a pooled buffer, one
 * draw call per batch. A batch holds sprites of up to `SPRITE_TEXTURE_SLOTS` images and at most
 * `SPRITE_BATCH_CAPACITY` sprites. Images are uploaded once (canvases once per run or per version), premultiplied, as
 * 8-bit RGBA without sRGB decoding, so blending matches the 2D canvas, with mipmaps so sprites drawn smaller than their
 * image do not shimmer.
 *
 * Sprites with a `"canvas"` shader have batches of their own: one material and one image each.
 *
 * A texture lives as long as its image: it is deleted when the image is garbage-collected, or by `dispose()`.
 *
 * The caller (the backend) sets the framebuffer, viewport, scissor, blend and depth state, and forgets its cached
 * program, vertex array and texture bindings after a run: this class binds its own.
 *
 * @internal
 */
export class WebGL2SpriteBatcher {
    readonly #data = new Float32Array(SPRITE_BATCH_CAPACITY * FLOATS_PER_SPRITE);
    #count = 0;
    /** Programs for batches of one image and of several. */
    #single: SpriteProgram | null = null;
    #multi: SpriteProgram | null = null;
    /** Program for batches with lights, built with the first one. */
    #lit: SpriteProgram | null = null;
    #litFailed: boolean = false;
    /** Lights of the sprites being added, and whether there are any. */
    readonly #lights = new Float32Array(SPRITE_LIGHT_FLOATS);
    #hasLights: boolean = false;
    /** Bound where a batch with lights has no image: a unit may hold a texture its samplers cannot read. */
    #blank: WebGLTexture | null = null;
    /** Normal maps of the sprites in the buffer, by the slot of their image. */
    readonly #normals: (SpriteTexture | undefined)[] = new Array<SpriteTexture | undefined>(
        SPRITE_TEXTURE_SLOTS,
    ).fill(undefined);
    /** Normal map of the last sprite with one, and the image it came from. */
    #currentNormals: SpriteTexture | undefined;
    #lastNormals: SpriteImage | undefined;
    #failed = false;
    #vao: WebGLVertexArrayObject | null = null;
    #buffer: WebGLBuffer | null = null;
    #maxTextureSize = 4096;
    #textures = new WeakMap<SpriteImage, SpriteTexture>();
    #owned = new Set<WebGLTexture>();
    /** Context the textures belong to, for the finalizer. */
    #gl: WebGL2RenderingContext | null = null;
    /** Deletes the texture of an image that was garbage-collected. */
    readonly #finalizer =
        typeof FinalizationRegistry !== "undefined"
            ? new FinalizationRegistry<WebGLTexture>((texture) => {
                  if (!this.#owned.delete(texture)) return;
                  this.#memory.remove("textures", texture);
                  this.#gl?.deleteTexture(texture);
              })
            : undefined;
    /** Textures of the sprites in the buffer, by slot. */
    readonly #slots: (SpriteTexture | undefined)[] = new Array<SpriteTexture | undefined>(
        SPRITE_TEXTURE_SLOTS,
    ).fill(undefined);
    #slotCount = 0;
    /** Half a texel of each slot's image. */
    readonly #halfTexels = new Float32Array(SPRITE_TEXTURE_SLOTS * 2);
    /** Texture of the last sprite, and the image it came from. */
    #current: SpriteTexture | undefined;
    #lastImage: SpriteImage | undefined;
    #width = 1;
    #height = 1;
    #drawCalls = 0;
    #run = 0;
    #time: number = 0;
    readonly #shaders = new WebGL2CanvasShaders();
    /** Resolves the CSS colors of shader parameters. */
    readonly #colorOf: (color: string) => Float32Array;
    /** Material of the last sprite with one, and the program it draws with (`undefined`: plain). */
    #lastMaterial: BrioMaterial | undefined;
    #lastProgram: CanvasProgram | undefined;
    /** Material and program of the sprites in the buffer; `undefined` for plain ones. */
    #material: BrioMaterial | undefined;
    #program: CanvasProgram | undefined;
    /** Grid of the sprites in the buffer, when they have a program. */
    #grid: number = 0;
    /** Canvas pixels to the world, for the sprites being added. */
    readonly #view = inverseView(new Float32Array(VIEW_FLOATS), IDENTITY_VIEW);
    readonly #nextView = new Float32Array(VIEW_FLOATS);
    /** Parameters of shaders that their materials do not set. */
    readonly #globals: ShaderGlobalValues;

    /** Counts the textures for `RenderBackend.memory`. */
    readonly #memory: GpuMemory;

    /**
     * @param colorOf Resolves a CSS color to sRGB floats, for shader parameters
     * @param memory Counts the textures
     * @param globals Parameters of shaders that their materials do not set
     */
    public constructor(
        colorOf: (color: string) => Float32Array,
        memory: GpuMemory,
        globals: ShaderGlobalValues,
    ) {
        this.#colorOf = colorOf;
        this.#globals = globals;
        this.#memory = memory;
    }

    /** Draw calls issued since `begin()`. */
    public get drawCalls(): number {
        return this.#drawCalls;
    }

    /**
     * Prepares a run: compiles the programs on first use and keeps the canvas size.
     *
     * @param time Game time in seconds, for custom shaders
     * @returns `false` when the program cannot be built (the caller draws through the 2D canvas)
     */
    public begin(gl: WebGL2RenderingContext, width: number, height: number, time: number): boolean {
        if (!this.#multi && !this.#setup(gl)) return false;
        this.#width = Math.max(1, width);
        this.#height = Math.max(1, height);
        this.discard();
        this.#drawCalls = 0;
        this.#run++;
        this.#time = time;
        return true;
    }

    /**
     * Adds one sprite; draws the buffer first when it is full, its image slots are taken, the material changes, or the
     * image changes its pixels or its filter while sprites of it wait.
     *
     * @returns `false` when this image cannot be drawn on the GPU (larger than `MAX_TEXTURE_SIZE`): the caller
     * draws it on the 2D canvas. An image still loading returns `true` and draws nothing, like `drawImage()`.
     */
    public add(gl: WebGL2RenderingContext, sprite: Readonly<SpriteDraw>): boolean {
        const image = sprite.image;
        if (!image) return true;
        let entry = this.#current;
        if (
            image !== this.#lastImage ||
            !entry ||
            entry.stale ||
            (entry.dynamic && entry.version !== sprite.version)
        ) {
            const found = this.#textureOf(gl, image, sprite.version);
            if (found === NOT_READY) return true;
            if (found === TOO_LARGE) return false;
            entry = found;
            this.#current = entry;
            this.#lastImage = image;
        }
        const program = sprite.material ? this.#programOf(gl, sprite.material) : undefined;
        if (!program && sprite.needsShader === true) return false;
        // Two materials can share a program, and differ in their parameters
        const material = program ? sprite.material : undefined;
        const grid = program ? spriteGrid(sprite) : 0;
        if (material !== this.#material || grid !== this.#grid) {
            this.flush(gl);
            this.#material = material;
            this.#program = program;
            this.#grid = grid;
        }
        const relief =
            this.#hasLights && sprite.normals && !program
                ? this.#reliefOf(gl, sprite.normals)
                : undefined;
        if (this.#count === SPRITE_BATCH_CAPACITY) this.flush(gl);
        if (
            entry.slot >= 0 &&
            (entry.smooth !== sprite.smooth || this.#normals[entry.slot] !== relief)
        ) {
            this.flush(gl);
        }
        if (entry.slot < 0) {
            if (this.#slotCount === (program ? 1 : SPRITE_TEXTURE_SLOTS)) this.flush(gl);
            entry.slot = this.#slotCount;
            entry.smooth = sprite.smooth;
            this.#normals[this.#slotCount] = relief;
            if (relief) {
                relief.relief = true;
                relief.smooth = sprite.smooth;
            }
            this.#slots[this.#slotCount++] = entry;
        }

        packSprite(
            this.#data,
            this.#count,
            sprite,
            entry.width,
            entry.height,
            relief ? entry.slot + NORMAL_SLOT : entry.slot,
            program ? grid : (sprite.tint ?? NO_TINT),
        );
        this.#count++;
        return true;
    }

    /**
     * Sets the lights of the sprites added from now on.
     *
     * @param lights Block of `gpu/SpriteLights.ts`, copied, or `undefined` for none
     */
    public setLights(gl: WebGL2RenderingContext, lights: Float32Array | undefined): void {
        if (lights ? this.#hasLights && sameSpriteLights(lights, this.#lights) : !this.#hasLights)
            return;
        this.flush(gl);
        this.#hasLights = lights !== undefined;
        if (lights) this.#lights.set(lights);
    }

    /** Sets where the world is for the shaders of the sprites added from now on. */
    public setView(gl: WebGL2RenderingContext, view: Readonly<SpriteView>): void {
        const next = inverseView(this.#nextView, view);
        if (sameView(next, this.#view)) return;
        // Plain sprites do not read it, and keep their batch
        if (this.#program) this.flush(gl);
        this.#view.set(next);
    }

    /** Lights of the sprites being added, or `undefined`. */
    public get lights(): Float32Array | undefined {
        return this.#hasLights ? this.#lights : undefined;
    }

    /** The normal map `image`, or `undefined` while it cannot be read. */
    #reliefOf(gl: WebGL2RenderingContext, image: SpriteImage): SpriteTexture | undefined {
        const last = this.#currentNormals;
        if (image === this.#lastNormals && last && !last.stale && !last.dynamic) return last;
        const found = this.#textureOf(gl, image, -1);
        if (found === NOT_READY || found === TOO_LARGE) return undefined;
        this.#lastNormals = image;
        this.#currentNormals = found;
        return found;
    }

    /** The program of batches with lights; the one without them when it cannot be built. */
    #litProgram(gl: WebGL2RenderingContext): SpriteProgram | null {
        if (this.#lit || this.#litFailed) return this.#lit ?? this.#multi;
        this.#lit = this.#link(gl, SPRITE_TEXTURE_SLOTS, true);
        this.#litFailed = !this.#lit;
        this.#blank = gl.createTexture();
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, this.#blank);
        gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            1,
            1,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            new Uint8Array(4),
        );
        return this.#lit ?? this.#multi;
    }

    /** Binds the normal maps of the batch after its images, and gives every other unit a texture that can be read. */
    #bindRelief(gl: WebGL2RenderingContext, slots: number): void {
        for (let i = slots; i < SPRITE_TEXTURE_SLOTS; i++) {
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(gl.TEXTURE_2D, this.#blank);
        }
        for (let i = 0; i < SPRITE_TEXTURE_SLOTS; i++) {
            const relief = i < slots ? this.#normals[i] : undefined;
            gl.activeTexture(gl.TEXTURE0 + SPRITE_TEXTURE_SLOTS + i);
            gl.bindTexture(gl.TEXTURE_2D, relief?.texture ?? this.#blank);
            if (relief) this.#applyFilter(gl, relief);
        }
    }

    /** Draws the sprites in the buffer with one instanced call. */
    public flush(gl: WebGL2RenderingContext): void {
        const slots = this.#slotCount;
        if (this.#count === 0 || slots === 0) return;
        const lit = this.#hasLights && !this.#program;
        const plain = lit ? this.#litProgram(gl) : slots === 1 ? this.#single : this.#multi;
        const shaded = this.#program;
        if (!plain) return;
        // Other classes draw between batches (raster planes): nothing about the context is assumed
        gl.useProgram(shaded ? shaded.program : plain.program);
        gl.bindVertexArray(this.#vao);
        for (let i = 0; i < slots; i++) {
            const entry = this.#slots[i];
            if (!entry) continue;
            gl.activeTexture(gl.TEXTURE0 + i);
            gl.bindTexture(gl.TEXTURE_2D, entry.texture);
            this.#applyFilter(gl, entry);
            this.#halfTexels[i * 2] = 0.5 / entry.width;
            this.#halfTexels[i * 2 + 1] = 0.5 / entry.height;
            entry.slot = -1;
            this.#slots[i] = undefined;
        }
        if (lit) this.#bindRelief(gl, slots);
        this.#forgetRelief(slots);
        this.#slotCount = 0;
        if (shaded) this.#setShaderUniforms(gl, shaded);
        else {
            gl.uniform2f(plain.uInvSize, 2 / this.#width, 2 / this.#height);
            gl.uniform2fv(plain.uHalfTexel, this.#halfTexels);
            if (lit && plain.uLights) this.#setLightUniforms(gl, plain.uLights);
        }
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        // A new store sized to the batch: the driver never waits for the previous draw that read the old one
        gl.bufferData(
            gl.ARRAY_BUFFER,
            this.#data,
            gl.STREAM_DRAW,
            0,
            this.#count * FLOATS_PER_SPRITE,
        );
        if (shaded) {
            gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 1, gridVertices(this.#grid), this.#count);
        } else gl.drawArraysInstanced(gl.TRIANGLE_STRIP, 0, 4, this.#count);
        this.#drawCalls++;
        this.#count = 0;
    }

    #forgetRelief(slots: number): void {
        for (let i = 0; i < slots; i++) {
            const relief = this.#normals[i];
            if (relief) relief.relief = false;
            this.#normals[i] = undefined;
        }
    }

    #setLightUniforms(gl: WebGL2RenderingContext, location: WebGLUniformLocation | null): void {
        const lights = this.#lights;
        if (this.#hasLights) gl.uniform4fv(location, lights, 0, spriteLightFloats(lights));
        else gl.uniform4fv(location, UNLIT_SPRITES);
    }

    /** The program of `material`, looked up once per run of sprites that share it. */
    #programOf(gl: WebGL2RenderingContext, material: BrioMaterial): CanvasProgram | undefined {
        if (material === this.#lastMaterial) return this.#lastProgram;
        this.#lastMaterial = material;
        this.#lastProgram = this.#shaders.programOf(gl, material);
        return this.#lastProgram;
    }

    #setShaderUniforms(gl: WebGL2RenderingContext, shaded: CanvasProgram): void {
        gl.uniform1f(shaded.time, this.#time);
        gl.uniform2f(shaded.invSize, 2 / this.#width, 2 / this.#height);
        gl.uniform2f(shaded.imageSize, 0.5 / this.#halfTexels[0], 0.5 / this.#halfTexels[1]);
        this.#setLightUniforms(gl, shaded.lights);
        const view = this.#view;
        gl.uniform4f(shaded.viewAxes, view[0], view[1], view[2], view[3]);
        gl.uniform2f(shaded.viewBase, view[4], view[5]);
        if (!this.#material) return;
        uploadShaderParameters(
            gl,
            shaded.program,
            shaded.parameters,
            this.#material.parameters,
            this.#globals.values,
            this.#colorOf,
        );
    }

    /** Drops the sprites queued since the last flush (a run that was never ended). */
    public discard(): void {
        for (let i = 0; i < this.#slotCount; i++) {
            const entry = this.#slots[i];
            if (entry) entry.slot = -1;
            this.#slots[i] = undefined;
        }
        this.#forgetRelief(this.#slotCount);
        this.#slotCount = 0;
        this.#count = 0;
        this.#current = undefined;
        this.#lastImage = undefined;
        this.#currentNormals = undefined;
        this.#lastNormals = undefined;
        // Shaders can change between runs
        this.#lastMaterial = undefined;
        this.#lastProgram = undefined;
        this.#material = undefined;
        this.#program = undefined;
        this.#grid = 0;
    }

    /** Forgets every GPU object after a context loss (they died with the context). */
    public reset(): void {
        this.#single = null;
        this.#multi = null;
        this.#lit = null;
        this.#litFailed = false;
        this.#blank = null;
        this.#failed = false;
        this.#shaders.clear(null);
        this.#vao = null;
        this.#buffer = null;
        this.#textures = new WeakMap();
        this.#owned.clear();
        this.discard();
    }

    /** Deletes every GPU object this batcher created. */
    public dispose(gl: WebGL2RenderingContext | null): void {
        if (gl) {
            for (const texture of this.#owned) gl.deleteTexture(texture);
            if (this.#buffer) gl.deleteBuffer(this.#buffer);
            if (this.#vao) gl.deleteVertexArray(this.#vao);
            if (this.#single) gl.deleteProgram(this.#single.program);
            if (this.#multi) gl.deleteProgram(this.#multi.program);
            if (this.#lit) gl.deleteProgram(this.#lit.program);
            if (this.#blank) gl.deleteTexture(this.#blank);
            this.#shaders.clear(gl);
        }
        this.reset();
        this.#gl = null;
    }

    #textureOf(
        gl: WebGL2RenderingContext,
        image: SpriteImage,
        version: number,
    ): SpriteTexture | typeof NOT_READY | typeof TOO_LARGE {
        let entry = this.#textures.get(image);
        if (entry && !entry.stale) {
            if (!entry.dynamic) return entry;
            if (version === entry.version && (version >= 0 || entry.run === this.#run))
                return entry;
        }
        const width = imageWidth(image);
        const height = imageHeight(image);
        // An image still loading (or broken) draws nothing, like drawImage()
        if (width === 0 || height === 0) return NOT_READY;
        if (width > this.#maxTextureSize || height > this.#maxTextureSize) return TOO_LARGE;
        if (!entry) {
            const texture = gl.createTexture();
            this.#owned.add(texture);
            this.#finalizer?.register(image, texture);
            entry = {
                texture,
                width,
                height,
                smooth: true,
                filtered: undefined,
                mipmaps: false,
                stale: false,
                dynamic: isDynamicImage(image),
                run: this.#run,
                version,
                slot: -1,
                relief: false,
            };
            this.#textures.set(image, entry);
            const created = entry;
            // A new src decodes into the same element: upload it again then
            (image as HTMLImageElement).addEventListener?.("load", () => {
                created.stale = true;
            });
        }
        // Sprites waiting in the buffer still need the old pixels
        if (entry.slot >= 0 || entry.relief) this.flush(gl);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, entry.texture);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
        gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.BROWSER_DEFAULT_WEBGL);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, image);
        gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        entry.width = width;
        entry.height = height;
        entry.mipmaps = false;
        entry.stale = false;
        entry.run = this.#run;
        entry.version = version;
        this.#memory.set("textures", entry.texture, textureBytes(width, height, false));
        return entry;
    }

    /** Deletes the texture of `image`; it is uploaded again if drawn later. */
    public release(image: SpriteImage): void {
        const entry = this.#textures.get(image);
        if (!entry) return;
        this.#textures.delete(image);
        if (this.#lastImage === image) {
            this.#lastImage = undefined;
            this.#current = undefined;
        }
        if (this.#lastNormals === image) {
            this.#lastNormals = undefined;
            this.#currentNormals = undefined;
        }
        if (this.#owned.delete(entry.texture)) this.#gl?.deleteTexture(entry.texture);
        this.#memory.remove("textures", entry.texture);
    }

    /**
     * Filters of the bound texture: trilinear for smooth sprites (like a downscaling 2D canvas), nearest otherwise.
     * Mipmaps are built only when smooth sprites need them, so pixel art and canvases redrawn often skip the cost.
     */
    #applyFilter(gl: WebGL2RenderingContext, entry: SpriteTexture): void {
        const smooth = entry.smooth;
        if (smooth && !entry.mipmaps) {
            gl.generateMipmap(gl.TEXTURE_2D);
            entry.mipmaps = true;
            this.#memory.set(
                "textures",
                entry.texture,
                textureBytes(entry.width, entry.height, true),
            );
        }
        if (entry.filtered === smooth) return;
        entry.filtered = smooth;
        gl.texParameteri(
            gl.TEXTURE_2D,
            gl.TEXTURE_MIN_FILTER,
            smooth ? gl.LINEAR_MIPMAP_LINEAR : gl.NEAREST,
        );
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, smooth ? gl.LINEAR : gl.NEAREST);
    }

    #link(gl: WebGL2RenderingContext, slots: number, lit: boolean = false): SpriteProgram | null {
        const vs = gl.createShader(gl.VERTEX_SHADER);
        const fs = gl.createShader(gl.FRAGMENT_SHADER);
        const program = gl.createProgram();
        if (!vs || !fs || !program) return null;
        gl.shaderSource(vs, lit ? LIT_VERTEX_SHADER : SPRITE_VERTEX_SHADER);
        gl.compileShader(vs);
        gl.shaderSource(fs, lit ? LIT_FRAGMENT_SHADER : spriteFragmentShader(slots));
        gl.compileShader(fs);
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        const linked: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
        if (linked !== true) {
            gl.deleteProgram(program);
            return null;
        }
        gl.useProgram(program);
        const units = new Int32Array(slots);
        for (let i = 0; i < slots; i++) units[i] = i;
        gl.uniform1iv(gl.getUniformLocation(program, "uImages"), units);
        if (lit) {
            for (let i = 0; i < slots; i++) units[i] += slots;
            gl.uniform1iv(gl.getUniformLocation(program, "uNormals"), units);
        }
        return {
            program,
            uInvSize: gl.getUniformLocation(program, "uInvSize"),
            uHalfTexel: gl.getUniformLocation(program, "uHalfTexel"),
            uLights: lit ? gl.getUniformLocation(program, "u_lights") : null,
        };
    }

    #setup(gl: WebGL2RenderingContext): boolean {
        if (this.#failed) return false;
        this.#gl = gl;
        this.#single = this.#link(gl, 1);
        this.#multi = this.#link(gl, SPRITE_TEXTURE_SLOTS);
        if (!this.#single || !this.#multi) {
            this.#failed = true;
            return false;
        }
        const maxSize: unknown = gl.getParameter(gl.MAX_TEXTURE_SIZE);
        if (typeof maxSize === "number" && maxSize > 0) this.#maxTextureSize = maxSize;
        this.#vao = gl.createVertexArray();
        this.#buffer = gl.createBuffer();
        gl.bindVertexArray(this.#vao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.#buffer);
        const attribute = (location: number, size: number, offset: number): void => {
            gl.enableVertexAttribArray(location);
            gl.vertexAttribPointer(location, size, gl.FLOAT, false, STRIDE, offset);
            gl.vertexAttribDivisor(location, 1);
        };
        attribute(0, 2, 0);
        attribute(1, 4, 8);
        attribute(2, 4, 24);
        attribute(3, 2, 40);
        attribute(4, 1, 48);
        return true;
    }
}
