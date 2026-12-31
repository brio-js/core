import type { UpscaleFilter } from "./contracts/RenderBackend";

const VERTEX = `#version 300 es
out highp vec2 brio_at;
void main() {
    brio_at = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
    gl_Position = vec4(brio_at * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
uniform highp sampler2D brio_scene;
uniform highp vec4 brio_size;
in highp vec2 brio_at;
out vec4 brio_color;
void main() {
    // brio_size: pixels drawn, then pixels of the texture. The rest of the texture holds older frames
    highp vec2 at = brio_at * brio_size.xy;
    brio_color = texture(brio_scene, clamp(at, vec2(0.5), brio_size.xy - 0.5) / brio_size.zw);
}`;

/** Samples per pixel, the usual number of an antialiased canvas. */
const SAMPLES = 4;

/** What a scaled target lives on; made again after a context loss. */
interface Resources {
    /** Multisampled image the pass draws into. */
    readonly draw: WebGLFramebuffer;
    readonly color: WebGLRenderbuffer;
    readonly depth: WebGLRenderbuffer;
    /** The same image with one sample per pixel, to enlarge from. */
    readonly resolved: WebGLFramebuffer;
    readonly texture: WebGLTexture;
    readonly program: WebGLProgram;
    readonly size: WebGLUniformLocation | null;
    readonly vao: WebGLVertexArrayObject;
}

/**
 * Smaller image a 3D pass draws into (`RenderPassDescriptor.renderScale`), and the draw that enlarges it into the
 * viewport. It holds the colors the canvas would, so a pass looks the same at any scale. The image grows to the
 * largest pass and stays, because a scale that follows the frame time changes often.
 *
 * @internal
 */
export class WebGL2ScaledTarget {
    #resources: Resources | undefined;
    /** Whether the context refused the image; passes then draw at full resolution. */
    #failed: boolean = false;
    #width: number = 0;
    #height: number = 0;
    #filter: UpscaleFilter | undefined;
    readonly #attachments: number[] = [];

    /** Forgets the GL objects without deleting them: their context was lost. */
    public forget(): void {
        this.#resources = undefined;
        this.#failed = false;
        this.#width = 0;
        this.#height = 0;
        this.#filter = undefined;
    }

    /** Deletes the GL objects. */
    public release(gl: WebGL2RenderingContext): void {
        const resources = this.#resources;
        this.forget();
        if (!resources) return;
        gl.deleteFramebuffer(resources.draw);
        gl.deleteFramebuffer(resources.resolved);
        gl.deleteRenderbuffer(resources.color);
        gl.deleteRenderbuffer(resources.depth);
        gl.deleteTexture(resources.texture);
        gl.deleteProgram(resources.program);
        gl.deleteVertexArray(resources.vao);
    }

    /**
     * Framebuffer for a pass of `width x height` pixels, drawn from its lower left corner. Changes the framebuffer,
     * renderbuffer and texture bindings when it allocates.
     *
     * @returns `undefined` when the context cannot provide one
     */
    public framebuffer(
        gl: WebGL2RenderingContext,
        width: number,
        height: number,
    ): WebGLFramebuffer | undefined {
        if (this.#failed) return undefined;
        const resources = (this.#resources ??= createResources(gl));
        if (resources && width <= this.#width && height <= this.#height) return resources.draw;
        if (resources && this.#allocate(gl, resources, width, height)) return resources.draw;
        this.release(gl);
        this.#failed = true;
        return undefined;
    }

    #allocate(
        gl: WebGL2RenderingContext,
        resources: Resources,
        width: number,
        height: number,
    ): boolean {
        const w = Math.max(width, this.#width);
        const h = Math.max(height, this.#height);
        this.#width = w;
        this.#height = h;
        const maximum: unknown = gl.getParameter(gl.MAX_SAMPLES);
        // As smooth as the canvas, which a browser may refuse to antialias
        const smooth = gl.getContextAttributes()?.antialias !== false;
        const samples = smooth && typeof maximum === "number" ? Math.min(SAMPLES, maximum) : 0;
        gl.bindRenderbuffer(gl.RENDERBUFFER, resources.color);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.RGBA8, w, h);
        gl.bindRenderbuffer(gl.RENDERBUFFER, resources.depth);
        gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h);
        gl.bindRenderbuffer(gl.RENDERBUFFER, null);
        gl.bindTexture(gl.TEXTURE_2D, resources.texture);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        this.#filter = undefined;

        gl.bindFramebuffer(gl.FRAMEBUFFER, resources.draw);
        gl.framebufferRenderbuffer(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.RENDERBUFFER,
            resources.color,
        );
        gl.framebufferRenderbuffer(
            gl.FRAMEBUFFER,
            gl.DEPTH_ATTACHMENT,
            gl.RENDERBUFFER,
            resources.depth,
        );
        const drawable = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
        gl.bindFramebuffer(gl.FRAMEBUFFER, resources.resolved);
        gl.framebufferTexture2D(
            gl.FRAMEBUFFER,
            gl.COLOR_ATTACHMENT0,
            gl.TEXTURE_2D,
            resources.texture,
            0,
        );
        return drawable && gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    }

    /**
     * Enlarges the lower left `width x height` pixels into the rectangle of the canvas (GL window coordinates). Leaves
     * the canvas framebuffer bound and the depth test off, blending as `over` asks, and its own program, vertex array
     * and texture unit 0 bound.
     *
     * @param over Whether the image is drawn over the rectangle instead of replacing it
     */
    public present(
        gl: WebGL2RenderingContext,
        width: number,
        height: number,
        filter: UpscaleFilter,
        over: boolean,
        x: number,
        y: number,
        w: number,
        h: number,
    ): void {
        const resources = this.#resources;
        if (!resources) return;
        // The scissor of the pass covers the same pixels, and cuts what a blit writes
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, resources.draw);
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, resources.resolved);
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

        gl.bindFramebuffer(gl.FRAMEBUFFER, null);
        gl.viewport(x, y, w, h);
        gl.scissor(x, y, w, h);
        gl.disable(gl.DEPTH_TEST);
        gl.disable(gl.CULL_FACE);
        if (over) {
            gl.enable(gl.BLEND);
            gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
        } else gl.disable(gl.BLEND);
        gl.useProgram(resources.program);
        gl.uniform4f(resources.size, width, height, this.#width, this.#height);
        gl.bindVertexArray(resources.vao);
        gl.activeTexture(gl.TEXTURE0);
        gl.bindTexture(gl.TEXTURE_2D, resources.texture);
        if (this.#filter !== filter) {
            this.#filter = filter;
            const mode = filter === "nearest" ? gl.NEAREST : gl.LINEAR;
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, mode);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, mode);
        }
        gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
}

function createResources(gl: WebGL2RenderingContext): Resources | undefined {
    const program = createProgram(gl);
    if (!program) return undefined;
    return {
        draw: gl.createFramebuffer(),
        color: gl.createRenderbuffer(),
        depth: gl.createRenderbuffer(),
        resolved: gl.createFramebuffer(),
        texture: gl.createTexture(),
        program,
        size: gl.getUniformLocation(program, "brio_size"),
        vao: gl.createVertexArray(),
    };
}

function createProgram(gl: WebGL2RenderingContext): WebGLProgram | undefined {
    const program = gl.createProgram();
    for (const [type, source] of [
        [gl.VERTEX_SHADER, VERTEX],
        [gl.FRAGMENT_SHADER, FRAGMENT],
    ] as const) {
        const shader = gl.createShader(type);
        if (!shader) return undefined;
        gl.shaderSource(shader, source);
        gl.compileShader(shader);
        gl.attachShader(program, shader);
        gl.deleteShader(shader);
    }
    gl.linkProgram(program);
    const linked: unknown = gl.getProgramParameter(program, gl.LINK_STATUS);
    if (linked) return program;
    gl.deleteProgram(program);
    return undefined;
}
