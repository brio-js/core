import type { BrioShader } from "../assets/BrioShader";
import type { BrioTexture } from "../assets/BrioTexture";
import { BrioConsole } from "../debugging/BrioConsole";
import type { UpscaleFilter } from "./contracts/RenderBackend";
import type { ShaderGlobalValues } from "./gpu/ShaderGlobalValues";
import type { BrioBloom } from "./effects/BrioBloom";
import type { BrioScreenEffect } from "./effects/BrioScreenEffect";
import {
    BLOOM_FLOATS,
    bloomLevels,
    EffectChain,
    IDLE_FRAMES,
    MAX_BLOOM_LEVELS,
    packBloom,
} from "./gpu/EffectChain";
import {
    BLOOM_DOWN_GLSL,
    BLOOM_UP_GLSL,
    buildScreenGlsl,
    COPY_PASS_GLSL,
    EFFECT_VERTEX_GLSL,
    TONE_PASS_GLSL,
} from "./gpu/EffectShaders";
import { type GpuMemory, textureBytes } from "./gpu/GpuMemory";
import { glslErrors } from "./gpu/ShaderReport";
import { uploadShaderParameters, type ParameterLocations } from "./WebGL2ShaderParameters";

/** Samples per pixel of an antialiased scene. */
const SAMPLES = 4;

/** An image of the chain. Pooled: it is kept for the next frame, and freed when none asks for it. */
interface PoolImage {
    readonly texture: WebGLTexture;
    readonly framebuffer: WebGLFramebuffer;
    readonly width: number;
    readonly height: number;
    readonly float: boolean;
    filter: UpscaleFilter;
    busy: boolean;
    /** Frames since it was last taken. */
    idle: number;
}

/** What the scene is drawn into, resolved into a `PoolImage`. */
interface SceneImage {
    readonly framebuffer: WebGLFramebuffer;
    readonly color: WebGLRenderbuffer;
    readonly depth: WebGLRenderbuffer;
    readonly width: number;
    readonly height: number;
    readonly float: boolean;
    idle: number;
}

/** A linked program of the chain. */
interface EffectProgram {
    readonly program: WebGLProgram;
    readonly frame: WebGLUniformLocation | null;
    readonly data: WebGLUniformLocation | null;
    readonly parameters: ParameterLocations;
}

/** What was built from one version of a shader; `program` is that of the last good version when this one failed. */
interface BuiltShader {
    readonly version: number;
    readonly program: EffectProgram | undefined;
}

/** Where the finished picture goes, in GL window coordinates. */
export interface EffectOutput {
    x: number;
    y: number;
    width: number;
    height: number;
    /** Whether it is drawn over the viewport instead of replacing it. */
    over: boolean;
    upscale: UpscaleFilter;
    /** Code of the tone mapping operator. */
    toneMapping: number;
    /** Game time in seconds. */
    time: number;
}

/** What the chain needs from its backend. */
export interface EffectOptions {
    /** GPU copy of an image read as plain numbers; `undefined` while it loads. */
    imageOf(this: void, image: BrioTexture): WebGLTexture | undefined;
    /** A white pixel, for the effects without an image. */
    white(this: void, gl: WebGL2RenderingContext): WebGLTexture;
    /** Resolves a CSS color to linear floats. */
    linear(this: void, color: string): Float32Array;
    /** Resolves a CSS color to sRGB floats. */
    srgb(this: void, color: string): Float32Array;
    /** Effect of every pass on the canvas. */
    readonly always: BrioScreenEffect | undefined;
    /** Parameters of shaders that their effects do not set. */
    readonly globals: ShaderGlobalValues;
    /** Counts the images. */
    readonly memory: GpuMemory;
}

/**
 * The effect chain of `WebGL2Backend` (R-06, see `EffectChain`): the image a pass with effects draws into, and the
 * passes that turn it into what the viewport shows. Images are as large as the pass, so their edges need no care, and
 * come from a pool.
 *
 * @internal
 */
export class WebGL2Effects {
    /** Effects of the current pass. */
    public readonly chain: EffectChain;
    readonly #options: EffectOptions;
    readonly #images: PoolImage[] = [];
    readonly #scenes: SceneImage[] = [];
    /** Image of the pass being drawn. */
    #scene: SceneImage | undefined;
    /** Whether the context draws into float images; unknown until the first chain. */
    #float: boolean | undefined;
    #failed: boolean = false;
    #warned: boolean = false;
    #vao: WebGLVertexArrayObject | undefined;
    #tone: EffectProgram | undefined;
    #copy: EffectProgram | undefined;
    #down: EffectProgram | undefined;
    #up: EffectProgram | undefined;
    readonly #shaders = new Map<number, BuiltShader>();
    readonly #levels: (PoolImage | undefined)[] = new Array<undefined>(MAX_BLOOM_LEVELS).fill(
        undefined,
    );
    readonly #bloom = new Float32Array(BLOOM_FLOATS);
    readonly #attachments: number[] = [];

    /** @param options Resources of the backend */
    public constructor(options: EffectOptions) {
        this.#options = options;
        this.chain = new EffectChain(options.always);
    }

    /** Forgets the GL objects without deleting them: their context was lost. */
    public forget(): void {
        this.#images.length = 0;
        this.#scenes.length = 0;
        this.#scene = undefined;
        this.#float = undefined;
        this.#failed = false;
        this.#vao = undefined;
        this.#tone = undefined;
        this.#copy = undefined;
        this.#down = undefined;
        this.#up = undefined;
        this.#shaders.clear();
    }

    /** Deletes the GL objects. */
    public release(gl: WebGL2RenderingContext): void {
        for (const image of this.#images) this.#freeImage(gl, image);
        for (const scene of this.#scenes) this.#freeScene(gl, scene);
        for (const built of [this.#tone, this.#copy, this.#down, this.#up]) {
            if (built) gl.deleteProgram(built.program);
        }
        for (const { program } of this.#shaders.values()) {
            if (program) gl.deleteProgram(program.program);
        }
        if (this.#vao) gl.deleteVertexArray(this.#vao);
        this.forget();
    }

    /** Frees the images that no chain used lately. Call once per frame. */
    public sweep(gl: WebGL2RenderingContext): void {
        const images = this.#images;
        for (let i = images.length - 1; i >= 0; i--) {
            if (++images[i].idle <= IDLE_FRAMES) continue;
            this.#freeImage(gl, images[i]);
            images[i] = images[images.length - 1];
            images.pop();
        }
        const scenes = this.#scenes;
        for (let i = scenes.length - 1; i >= 0; i--) {
            if (++scenes[i].idle <= IDLE_FRAMES) continue;
            this.#freeScene(gl, scenes[i]);
            scenes[i] = scenes[scenes.length - 1];
            scenes.pop();
        }
    }

    /**
     * Framebuffer for the scene of a pass with effects. Changes the framebuffer, renderbuffer and texture bindings when it
     * allocates.
     *
     * @returns `undefined` when the context cannot provide one; the pass is then drawn without effects
     */
    public begin(
        gl: WebGL2RenderingContext,
        width: number,
        height: number,
    ): WebGLFramebuffer | undefined {
        if (this.#failed) return undefined;
        // Either extension makes RGBA16F a color format; the second one is for older phones
        this.#float ??=
            gl.getExtension("EXT_color_buffer_float") !== null ||
            gl.getExtension("EXT_color_buffer_half_float") !== null;
        let scene = this.#sceneOf(gl, width, height, this.#float);
        if (!scene && this.#float) {
            this.#float = false;
            scene = this.#sceneOf(gl, width, height, false);
        }
        this.#tone ??= link(gl, TONE_PASS_GLSL);
        this.#copy ??= link(gl, COPY_PASS_GLSL);
        if (!this.#tone || !this.#copy) scene = undefined;
        this.#scene = scene;
        // A lost context refuses everything until it is restored
        if (!scene && !gl.isContextLost()) {
            this.#failed = true;
            BrioConsole.report(
                "warn",
                "BrioJS WebGL2Backend: the device refused the image that the effects of a camera need; cameras are drawn without effects.",
            );
        }
        return scene?.framebuffer;
    }

    /**
     * Whether the scene of the pass holds linear light, which the chain maps and encodes. Otherwise the materials do, and
     * the `"scene"` effects are left out.
     */
    public get linear(): boolean {
        return this.#float === true;
    }

    /**
     * Runs the chain on the scene just drawn and draws the picture into the viewport of the canvas. Leaves the canvas
     * framebuffer bound, the depth test off, and its own program, vertex array and textures bound.
     */
    public end(gl: WebGL2RenderingContext, out: Readonly<EffectOutput>): void {
        const scene = this.#scene;
        const tone = this.#tone;
        const copy = this.#copy;
        this.#scene = undefined;
        if (!scene || !tone || !copy) return;
        const { width, height } = scene;
        const { chain } = this;
        gl.disable(gl.SCISSOR_TEST);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        gl.disable(gl.BLEND);
        gl.bindVertexArray((this.#vao ??= gl.createVertexArray()));
        let image = this.#resolve(gl, scene);
        if (scene.float) {
            for (let i = 0; i < chain.sceneCount; i++) {
                const effect = chain.scene[i];
                if (effect.kind === "bloom") this.#drawBloom(gl, image, effect);
                else image = this.#drawEffect(gl, image, effect, out);
            }
        } else if (chain.sceneCount > 0) this.#warnScene();

        // The last step draws into the canvas
        const lastPicture = this.#lastOf(gl, chain.picture, chain.pictureCount);
        const last = this.#lastOf(gl, chain.display, chain.displayCount);
        const scaled = width !== out.width || height !== out.height;
        if (scene.float) {
            const more = scaled || lastPicture >= 0 || last >= 0;
            const target = more ? this.#take(gl, width, height, false) : undefined;
            this.#draw(gl, tone, image, target, out, out.toneMapping, 1);
            image.busy = false;
            if (!target) return;
            image = target;
        }
        for (let i = 0; i <= lastPicture; i++) {
            const final = i === lastPicture && !scaled && last < 0;
            image = this.#drawEffect(gl, image, chain.picture[i], out, final);
        }
        if (scaled || (lastPicture < 0 && last < 0)) {
            const target = last >= 0 ? this.#take(gl, out.width, out.height, false) : undefined;
            this.#filter(gl, image, out.upscale);
            this.#draw(gl, copy, image, target, out, 0, 0);
            image.busy = false;
            if (!target) return;
            image = target;
        }
        for (let i = 0; i <= last; i++) {
            image = this.#drawEffect(gl, image, chain.display[i], out, i === last);
        }
        image.busy = false;
    }

    /** Index of the last of the first `count` effects that can be drawn, or `-1`. */
    #lastOf(
        gl: WebGL2RenderingContext,
        effects: readonly BrioScreenEffect[],
        count: number,
    ): number {
        for (let i = count - 1; i >= 0; i--) {
            if (this.#programOf(gl, effects[i].shader) && this.#imageOf(gl, effects[i])) return i;
        }
        return -1;
    }

    /** Draws `effect`, and returns the image that holds the picture now. */
    #drawEffect(
        gl: WebGL2RenderingContext,
        source: PoolImage,
        effect: BrioScreenEffect,
        out: Readonly<EffectOutput>,
        last: boolean = false,
    ): PoolImage {
        const program = this.#programOf(gl, effect.shader);
        const extra = this.#imageOf(gl, effect);
        if (!program || !extra) return source;
        const target = last ? undefined : this.#take(gl, source.width, source.height, source.float);
        gl.useProgram(program.program);
        const { linear, srgb } = this.#options;
        uploadShaderParameters(
            gl,
            program.program,
            program.parameters,
            effect.parameters,
            this.#options.globals.values,
            effect.stage === "scene" ? linear : srgb,
        );
        gl.activeTexture(gl.TEXTURE1);
        gl.bindTexture(gl.TEXTURE_2D, extra);
        this.#draw(gl, program, source, target, out, 0, 0);
        if (!target) return source;
        source.busy = false;
        return target;
    }

    /** Adds the glow of `image` to it. */
    #drawBloom(gl: WebGL2RenderingContext, image: PoolImage, bloom: BrioBloom): void {
        const down = (this.#down ??= link(gl, BLOOM_DOWN_GLSL));
        const up = (this.#up ??= link(gl, BLOOM_UP_GLSL));
        if (!down || !up) return;
        const count = bloomLevels(image.width, image.height);
        const numbers = this.#bloom;
        packBloom(numbers, bloom, count);
        const levels = this.#levels;
        let source = image;
        for (let i = 0; i < count; i++) {
            const level = this.#take(
                gl,
                Math.max(1, source.width >> 1),
                Math.max(1, source.height >> 1),
                true,
            );
            levels[i] = level;
            this.#filterPass(gl, down, source, level, i === 0 ? 1 : 0, numbers[0], numbers[1]);
            source = level;
        }
        gl.enable(gl.BLEND);
        gl.blendFunc(gl.ONE, gl.ONE);
        for (let i = count - 1; i >= 0; i--) {
            const level = levels[i];
            if (!level) continue;
            const larger = i > 0 ? levels[i - 1] : image;
            if (larger)
                this.#filterPass(gl, up, level, larger, 0, i > 0 ? numbers[2] : numbers[3], 0);
            level.busy = false;
            levels[i] = undefined;
        }
        gl.disable(gl.BLEND);
    }

    #filterPass(
        gl: WebGL2RenderingContext,
        program: EffectProgram,
        source: PoolImage,
        target: PoolImage,
        flag: number,
        x: number,
        y: number,
    ): void {
        gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
        gl.viewport(0, 0, target.width, target.height);
        gl.useProgram(program.program);
        gl.uniform4f(program.frame, source.width, source.height, 0, flag);
        gl.uniform4f(program.data, x, y, 0, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source.texture);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /** Draws `source` through `program` into `target`, or into the viewport of the canvas without one. */
    #draw(
        gl: WebGL2RenderingContext,
        program: EffectProgram,
        source: PoolImage,
        target: PoolImage | undefined,
        out: Readonly<EffectOutput>,
        x: number,
        y: number,
    ): void {
        if (target) {
            gl.bindFramebuffer(gl.FRAMEBUFFER, target.framebuffer);
            gl.viewport(0, 0, target.width, target.height);
        } else {
            gl.bindFramebuffer(gl.FRAMEBUFFER, null);
            gl.viewport(out.x, out.y, out.width, out.height);
            gl.enable(gl.SCISSOR_TEST);
            gl.scissor(out.x, out.y, out.width, out.height);
            if (out.over) {
                gl.enable(gl.BLEND);
                gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
            }
        }
        gl.useProgram(program.program);
        gl.uniform4f(program.frame, source.width, source.height, out.time, 0);
        gl.uniform4f(program.data, x, y, 0, 0);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, source.texture);
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }

    /** Copies the samples of the scene into an image with one per pixel. */
    #resolve(gl: WebGL2RenderingContext, scene: SceneImage): PoolImage {
        const { width, height } = scene;
        const image = this.#take(gl, width, height, scene.float);
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, scene.framebuffer);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, image.framebuffer);
        gl.blitFramebuffer(
            0,
            0,
            width,
            height,
            0,
            0,
            width,
            height,
            gl.COLOR_BUFFER_BIT,
            gl.NEAREST,
        );
        // Saves tile-based GPUs from writing the multisampled image to memory
        this.#attachments[0] = gl.COLOR_ATTACHMENT0;
        this.#attachments[1] = gl.DEPTH_ATTACHMENT;
        gl.invalidateFramebuffer(gl.READ_FRAMEBUFFER, this.#attachments);
        return image;
    }

    #sceneOf(
        gl: WebGL2RenderingContext,
        width: number,
        height: number,
        float: boolean,
    ): SceneImage | undefined {
        for (let i = 0; i < this.#scenes.length; i++) {
            const scene = this.#scenes[i];
            if (scene.width !== width || scene.height !== height || scene.float !== float) continue;
            scene.idle = 0;
            return scene;
        }
        const scene: SceneImage = {
            framebuffer: gl.createFramebuffer(),
            color: gl.createRenderbuffer(),
            depth: gl.createRenderbuffer(),
            width,
            height,
            float,
            idle: 0,
        };
        const maximum: unknown = gl.getParameter(gl.MAX_SAMPLES);
        // As smooth as the canvas, which the game or the browser may not antialias
        const smooth = gl.getContextAttributes()?.antialias !== false;
        const samples = smooth && typeof maximum === "number" ? Math.min(SAMPLES, maximum) : 0;
        gl.bindFramebuffer(gl.FRAMEBUFFER, scene.framebuffer);
        const attach = (buffer: WebGLRenderbuffer, format: number, attachment: number): void => {
            gl.bindRenderbuffer(gl.RENDERBUFFER, buffer);
            gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, format, width, height);
            gl.framebufferRenderbuffer(gl.FRAMEBUFFER, attachment, gl.RENDERBUFFER, buffer);
        };
        attach(scene.color, float ? gl.RGBA16F : gl.RGBA8, gl.COLOR_ATTACHMENT0);
        attach(scene.depth, gl.DEPTH_COMPONENT24, gl.DEPTH_ATTACHMENT);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
            this.#freeScene(gl, scene);
            return undefined;
        }
        const pixelBytes = ((float ? 8 : 4) + 4) * Math.max(1, samples);
        this.#options.memory.set("textures", scene, textureBytes(width, height, false, pixelBytes));
        this.#scenes.push(scene);
        return scene;
    }

    /** An image of the pool that no step of the chain uses now. */
    #take(gl: WebGL2RenderingContext, width: number, height: number, float: boolean): PoolImage {
        for (let i = 0; i < this.#images.length; i++) {
            const image = this.#images[i];
            if (
                image.busy ||
                image.width !== width ||
                image.height !== height ||
                image.float !== float
            )
                continue;
            image.busy = true;
            image.idle = 0;
            this.#filter(gl, image, "linear");
            return image;
        }
        const image: PoolImage = {
            texture: gl.createTexture(),
            framebuffer: gl.createFramebuffer(),
            width,
            height,
            float,
            filter: "linear",
            busy: true,
            idle: 0,
        };
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, image.texture);
        gl.texStorage2D(gl.TEXTURE_2D, 1, float ? gl.RGBA16F : gl.RGBA8, width, height);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.bindFramebuffer(gl.FRAMEBUFFER, image.framebuffer);
        gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D,
            image.texture,
            0,
        );
        this.#options.memory.set(
            "textures",
            image,
            textureBytes(width, height, false, float ? 8 : 4),
        );
        this.#images.push(image);
        return image;
    }

    #filter(gl: WebGL2RenderingContext, image: PoolImage, filter: UpscaleFilter): void {
        if (image.filter === filter) return;
        image.filter = filter;
        const mode = filter === "nearest" ? gl.NEAREST : gl.LINEAR;
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, image.texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mode);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mode);
    }

    #freeImage(gl: WebGL2RenderingContext, image: PoolImage): void {
        this.#options.memory.remove("textures", image);
        gl.deleteFramebuffer(image.framebuffer);
        gl.deleteTexture(image.texture);
    }

    #freeScene(gl: WebGL2RenderingContext, scene: SceneImage): void {
        this.#options.memory.remove("textures", scene);
        gl.deleteFramebuffer(scene.framebuffer);
        gl.deleteRenderbuffer(scene.color);
        gl.deleteRenderbuffer(scene.depth);
    }

    /** What `sampleImage()` reads; `undefined` while the image of the effect loads. */
    #imageOf(gl: WebGL2RenderingContext, effect: BrioScreenEffect): WebGLTexture | undefined {
        const { imageOf, white } = this.#options;
        return effect.image ? imageOf(effect.image) : white(gl);
    }

    /** The program of `shader`, linked again when it changed; `undefined` when it never compiled (reported once). */
    #programOf(gl: WebGL2RenderingContext, shader: BrioShader): EffectProgram | undefined {
        const built = this.#shaders.get(shader.id);
        if (built?.version === shader.version) return built.program;
        const linked = shader.fragment ? this.#linkShader(gl, shader) : undefined;
        if (linked && built?.program) gl.deleteProgram(built.program.program);
        const program = linked ?? built?.program;
        this.#shaders.set(shader.id, { version: shader.version, program });
        return program;
    }

    #linkShader(gl: WebGL2RenderingContext, shader: BrioShader): EffectProgram | undefined {
        const { version } = shader;
        const logs: string[] = [];
        const linked = tryLink(gl, buildScreenGlsl(shader), logs);
        if (!linked) {
            // A lost context has nothing to report: everything is built again when it is restored
            if (gl.isContextLost()) return undefined;
            const log = logs.join("\n");
            BrioConsole.report(
                "error",
                `BrioJS WebGL2Backend: BrioShader '${shader.name}' failed to compile; its effects keep the last source that compiled, or are left out. In the driver message, line numbers of source 1 are lines of the hook.`,
                log,
            );
            const errors = glslErrors(log, "fragment");
            shader.reportCompile({ backend: "webgl2", version, ok: false, errors });
            return undefined;
        }
        shader.reportCompile({ backend: "webgl2", version, ok: true, errors: [] });
        gl.uniform1i(gl.getUniformLocation(linked.program, "brio_image"), 1);
        return linked;
    }

    #warnScene(): void {
        if (this.#warned) return;
        this.#warned = true;
        BrioConsole.report(
            "warn",
            'BrioJS WebGL2Backend: the device cannot draw into float images; bloom and the other effects of the "scene" stage are left out.',
        );
    }
}

/** Links a program of the engine, whose sources compile everywhere; `undefined` on a lost context. */
function link(gl: WebGL2RenderingContext, fragment: string): EffectProgram | undefined {
    const logs: string[] = [];
    const linked = tryLink(gl, fragment, logs);
    if (!linked && !gl.isContextLost()) {
        BrioConsole.report(
            "error",
            "BrioJS WebGL2Backend: a pass of the camera effects failed to compile.",
            logs.join("\n"),
        );
    }
    return linked;
}

/** Compiles and links one pass and makes it the current program; on failure, `logs` receives what the driver said. */
function tryLink(
    gl: WebGL2RenderingContext,
    source: string,
    logs: string[],
): EffectProgram | undefined {
    const program = gl.createProgram();
    for (const [type, code] of [
        [gl.VERTEX_SHADER, EFFECT_VERTEX_GLSL],
        [gl.FRAGMENT_SHADER, source],
    ] as const) {
        const shader = gl.createShader(type);
        if (!shader) return undefined;
        gl.shaderSource(shader, code);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        const log = gl.getShaderInfoLog(shader);
        if (log) logs.push(log);
        gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    const linked: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
    if (linked !== true) {
        const log = gl.getProgramInfoLog(program);
        if (log && logs.length === 0) logs.push(log);
        gl.deleteProgram(program);
        return undefined;
    }
    gl.useProgram(program);
    gl.uniform1i(gl.getUniformLocation(program, "brio_source"), 0);
    return {
        program,
        frame: gl.getUniformLocation(program, "brio_frame"),
        data: gl.getUniformLocation(program, "brio_data"),
        parameters: new Map(),
    };
}
