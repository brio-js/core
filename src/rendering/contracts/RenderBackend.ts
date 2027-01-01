import type { BrioEnvironment } from "../../assets/BrioEnvironment";
import { BrioMaterial, type ShaderParameterValue } from "../../assets/BrioMaterial";
import { BrioMesh } from "../../assets/BrioMesh";
import type { BrioShader } from "../../assets/BrioShader";
import type { BrioTexture } from "../../assets/BrioTexture";
import type { ToneMappingMode } from "../../cameras/BrioCamera3D";
import { ViewportRect } from "../../core/BrioViewport";
import { Mat4 } from "../../math/mat4";
import { LightingEnvironment } from "../lighting";
import type { RenderSubmission, SubmittedInstances } from "../gpu/RenderSubmission";
import type { BrioRenderTarget } from "../BrioRenderTarget";
import type { BrioEffect } from "../effects/index";

/** `renderMesh3D` shadow flag: the mesh casts shadows. */
export const SHADOW_CAST = 1;
/** `renderMesh3D` shadow flag: the mesh receives shadows. */
export const SHADOW_RECEIVE = 2;

/**
 * Camera-dependent values of one 3D pass (`RenderBackend.setPassParameters()`).
 */
export interface RenderPassParameters {
    /** Camera world position, X (`BrioCamera3D.position`). */
    cameraX: number;
    /** Camera world position, Y. */
    cameraY: number;
    /** Camera world position, Z. */
    cameraZ: number;
    /** Point the camera looks at (`BrioCamera3D.target`), X: the center of the directional shadow box. */
    targetX: number;
    /** Point the camera looks at, Y. */
    targetY: number;
    /** Point the camera looks at, Z. */
    targetZ: number;
    /** Game time in seconds (`game.time`), exposed to custom shaders as `TIME`. */
    time: number;
    /** Tone mapping operator (`ToneMappingMode`). */
    toneMapping: ToneMappingMode;
    /** Exposure multiplier applied before tone mapping. */
    exposure: number;
    /** Fog mode: `0` none, `1` linear, `2` exponential, `3` exponential squared. */
    fogMode: number;
    /** Fog CSS color (`BrioFog.color`, else the camera `clearColor`, else `"#c8d2dc"`). */
    fogColor: string;
    /** Distance from the camera, in world units, where `"linear"` fog starts (`BrioFog.near`, defaults to `10`). */
    fogNear: number;
    /** Distance from the camera, in world units, where `"linear"` fog is full (`BrioFog.far`, defaults to `50`). */
    fogFar: number;
    /** Density of exponential fog, per world unit (`BrioFog.density`, defaults to `0.04`). */
    fogDensity: number;
    /** Light around the scene (`BrioCamera3D.environment`), when its picture is loaded. */
    environment?: BrioEnvironment | undefined;
    /** What that light is multiplied by (`BrioCamera3D.environmentIntensity`). */
    environmentIntensity?: number;
    /** Panorama drawn behind everything (`BrioCamera3D.sky`), when its picture is loaded. */
    sky?: BrioEnvironment | undefined;
    /**
     * Whether this pass may reuse the shadow map of the previous pass: set by the compositor for the second and
     * later views of one camera in a frame (the eyes of a headset), which share the light box and the casters.
     * A backend without a valid map from the previous pass renders one as usual.
     */
    reuseShadowMap?: boolean;
}

/**
 * What a backend implements (`RenderBackend.capabilities`), so callers can decide before relying on a feature
 * instead of discovering a silent fallback.
 */
export interface RenderCapabilities {
    /** Whether the backend draws on a GPU (`false` for the `Canvas2DBackend` software projector). */
    readonly gpu: boolean;
    /** Whether `material.texture` is sampled. */
    readonly textures: boolean;
    /** Whether the backend keeps a depth buffer (otherwise triangles are sorted back-to-front). */
    readonly depthBuffer: boolean;
    /** Whether a directional light with `castShadow` renders a shadow map. */
    readonly shadows: boolean;
    /**
     * Whether a pass with `RenderPassParameters.reuseShadowMap` keeps the shadow map of the previous pass. When it
     * does not, the compositor submits shadow-only casters in every pass.
     */
    readonly shadowMapReuse: boolean;
    /** Whether `BrioShader` hooks run. */
    readonly customShaders: boolean;
    /** Whether `beginGpuTimer()` / `gpuTime` can measure GPU time (may still be unavailable on a given device). */
    readonly gpuTimer: boolean;
    /**
     * Most color attachments a `BrioRenderTarget` may have; `0` when passes cannot draw into render targets (such a
     * pass draws nothing). The device value is known after `init()`; WebGL2 guarantees at least 4.
     */
    readonly maxColorAttachments: number;
    /** Whether `"rgba16f"` color attachments can be drawn into (`EXT_color_buffer_float` on WebGL2). */
    readonly floatRenderTargets: boolean;
    /**
     * Whether `beginSprites()`, `drawSprite()` and `endSprites()` draw 2D sprites in batches (the GPU 2D renderer,
     * T-01). When `false`, the compositor draws sprites through the 2D canvas.
     */
    readonly sprites2D: boolean;
    /** Whether passes with `RenderPassDescriptor.renderScale` below `1` draw fewer pixels (`false` when omitted). */
    readonly renderScale?: boolean;
    /** Whether passes draw `RenderPassDescriptor.effects` (`false` when omitted). */
    readonly effects?: boolean;
}

/** Smallest `RenderPassDescriptor.renderScale`. */
export const MIN_RENDER_SCALE = 0.25;

/** How jagged edges are smoothed (see `BrioGameConfig.antialias`). */
export type AntialiasMode = "none" | "msaa" | "fxaa";

/** Settings of the game that `BrioRenderer` passes to the factory of a backend. */
export interface RenderBackendOptions {
    /** How the edges of 3D objects are smoothed (defaults to `"msaa"`). */
    antialias?: AntialiasMode;
}

/**
 * How a 3D pass drawn at a lower resolution is enlarged to its viewport:
 * - `"linear"`: neighboring pixels are blended, which hides the lower resolution;
 * - `"nearest"`: every pixel becomes a block, for a low-resolution look.
 */
export type UpscaleFilter = "linear" | "nearest";

/** Image a sprite samples: a decoded image, a canvas or a bitmap. */
export type SpriteImage = HTMLImageElement | HTMLCanvasElement | OffscreenCanvas | ImageBitmap;

/**
 * One sprite for `RenderBackend.drawSprite()`: a part of an image mapped onto a parallelogram in canvas pixels
 * (origin top-left). The record is reused by the caller; the backend copies what it keeps.
 */
export interface SpriteDraw {
    /** Image to sample. An image that has not finished loading draws nothing, like `drawImage()`. */
    image: SpriteImage | undefined;
    /** Canvas position of the top-left corner of the source rectangle. */
    x: number;
    /** Canvas position of the top-left corner of the source rectangle. */
    y: number;
    /** Canvas vector along the source width (from the top-left to the top-right corner). */
    ux: number;
    /** Canvas vector along the source width. */
    uy: number;
    /** Canvas vector along the source height (from the top-left to the bottom-left corner). */
    vx: number;
    /** Canvas vector along the source height. */
    vy: number;
    /** Source rectangle in image pixels; a width or height of `0` means the whole image. */
    sx: number;
    /** Source rectangle in image pixels. */
    sy: number;
    /** Source rectangle width in image pixels (`0`: the whole image). */
    sw: number;
    /** Source rectangle height in image pixels (`0`: the whole image). */
    sh: number;
    /** Opacity in `[0, 1]`. */
    opacity: number;
    /**
     * Version of the pixels of a canvas image: the backend uploads the canvas again only when it changes. `-1` for a
     * canvas that can change at any time (uploaded once per run); ignored for images and bitmaps.
     */
    version: number;
    /** Whether the image is filtered when scaled; overrides the run for this sprite. */
    smooth: boolean;
    /**
     * Material whose custom shader (`BrioShader` with `domain: "canvas"`) draws the sprite; only its `shader` and
     * `parameters` apply. Plain sprite when omitted, or when the backend cannot use the shader.
     */
    material?: BrioMaterial | undefined;
    /** Whether `drawSprite()` refuses the sprite, instead of drawing it plain, when the shader of `material` cannot be used. */
    needsShader?: boolean;
    /** Columns of cells the sprite is drawn with, for a shader that bends it (`1` when omitted). Needs a `material`. */
    columns?: number;
    /** Rows of cells, like `columns`. */
    rows?: number;
    /** Color the image is multiplied with, as `0xRRGGBB` (white when omitted). Not applied with a `material`. */
    tint?: number;
    /** Whether the sprite adds its light to what is under it instead of covering it. Not applied with a `material`. */
    additive?: boolean;
    /**
     * Normal map of the image, with the same layout: red to the right, green up, blue to the viewer. Only read while
     * `setSpriteLights()` is on, and not with a `material`.
     */
    normals?: SpriteImage | undefined;
}

/** An affine matrix from the 2D world to the canvas (`RenderBackend.setSpriteView()`). */
export interface SpriteView {
    readonly a: number;
    readonly b: number;
    readonly c: number;
    readonly d: number;
    readonly e: number;
    readonly f: number;
}

/**
 * One raster plane for `RenderBackend.drawRasterPlane()`: a rectangle where every line has its own position and step
 * on the image. The record is reused by the caller; the backend copies what it keeps.
 */
export interface RasterPlaneDraw {
    /** Identity of the plane, for the resources the backend keeps for it. */
    key: object;
    /** Image to sample, fully loaded. */
    image: SpriteImage;
    /** Changes with the pixels of `image`. */
    imageVersion: number;
    /** Width of the image in plane pixels (the units of the table). */
    planeWidth: number;
    /** Height of the image in plane pixels. */
    planeHeight: number;
    /** Left edge in canvas pixels. */
    x: number;
    /** Top edge in canvas pixels. */
    y: number;
    /** Width in canvas pixels. */
    width: number;
    /** Height in canvas pixels. */
    height: number;
    /** Table steps (`du`, `dv`) per canvas pixel: game pixels per canvas pixel. */
    unitsPerPixel: number;
    /**
     * Eight floats per line: position on the plane at the left edge (2), step per game pixel to the right (2),
     * opacity, fog share, two unused.
     */
    table: Float32Array;
    /** Lines in `table`, at most 2048, spread evenly over `height`. */
    lines: number;
    /** Changes with the contents of `table`. */
    tableVersion: number;
    /** Whether the image repeats in every direction; otherwise nothing is drawn past its edges. */
    repeat: boolean;
    /** Whether the image is filtered when scaled. */
    smooth: boolean;
    /** Opacity of the whole plane in `[0, 1]`. */
    opacity: number;
    /** Fog color, sRGB channels in `[0, 1]`. */
    fogR: number;
    /** Fog color, green. */
    fogG: number;
    /** Fog color, blue. */
    fogB: number;
}

/** Counters of the last ended pass (`RenderBackend.stats`). */
export interface RenderBackendStats {
    /** Draw calls issued by the last `endPass()`. */
    readonly drawCalls: number;
    /** Triangles submitted by the last `endPass()`. */
    readonly triangles: number;
    /** Shader programs (or pipelines) currently linked, `0` for backends without programs. */
    readonly programs: number;
    /** Items the last `endPass()` drew through instanced draws (also in `drawCalls` as merged draws); optional. */
    readonly instances?: number;
    /** Instanced draw calls of the last `endPass()` (included in `drawCalls`); optional. */
    readonly instancedDraws?: number;
}

/** GPU copies a backend holds (`RenderBackend.memory`, `game.renderStats.memory`). */
export interface RenderMemory {
    /** Meshes with buffers on the GPU. */
    readonly geometries: number;
    /** Textures on the GPU: images of materials and sprites, and the attachments of render targets. */
    readonly textures: number;
    /** Estimated size of all of them, in bytes. */
    readonly bytes: number;
}

/**
 * One 3D pass: where it draws, how it clears, the camera matrix shared by every draw of the pass, and the camera
 * values of the pass (`RenderBackend.beginPass()`). The object is reused by the caller; copy what you keep.
 */
export interface RenderPassDescriptor {
    /**
     * Render target the pass draws into, or `undefined` for the canvas (or the presentation target). A pass into a
     * render target is not part of `present()`.
     */
    target?: BrioRenderTarget | undefined;
    /** Normalized `[0..1]` region of the canvas, presentation target or render target the pass draws into. */
    viewport: ViewportRect;
    /** CSS color the viewport is filled with first; without it (or with a translucent one) the 2D content under the viewport is erased. */
    clearColor: string | undefined;
    /**
     * Whether the pass draws over what is under the viewport instead of erasing it: only the depth is cleared, and
     * `clearColor` is not used. Ignored by passes into a render target, and by backends of the per-object API.
     */
    keepColor?: boolean;
    /**
     * Resolution of the pass relative to its viewport, `MIN_RENDER_SCALE` to `1` (the default). Below `1` the pass is
     * drawn into a smaller image and enlarged. Ignored by passes into a render target or a presentation target, whose
     * size is the caller's choice.
     */
    renderScale?: number;
    /** How a pass with a `renderScale` below `1` is enlarged (`"linear"` when omitted). */
    upscale?: UpscaleFilter;
    /**
     * Effects over the picture of the pass, in order (`BrioCamera3D.effects`). With one enabled, the pass is drawn into a
     * float image, and tone mapping becomes a step of its own. Ignored by passes into a render target or a presentation
     * target.
     */
    effects?: readonly BrioEffect[] | undefined;
    /** View-projection matrix of the pass camera, shared by every draw of the pass (uploaded once per pass). */
    viewProjection: Mat4;
    /** Camera position, fog, tone mapping, exposure and shadow reuse of the pass. */
    parameters: Readonly<RenderPassParameters>;
}

/**
 * Rendering backend identifiers. The automatic cascade is `webgpu -> webgl2 -> canvas2d` (ADR-0001).
 *
 * `"webgl1"` is deprecated and will be removed in 1.0: BrioJS has no WebGL1 backend and does not plan one (decision
 * DL-03). It is never chosen by `"auto"`; a backend registered for it with `BrioRenderer.registerBackend()` is used
 * only when asked for explicitly.
 */
export type RenderBackendType = "webgpu" | "webgl2" | "webgl1" | "canvas2d";

/**
 * Rendering contract (`RenderBackend`) implemented by every BrioJS graphics backend (ADR-0001), so the same
 * compositor calls drive each API. Backends render the 3D passes only (2D layers are drawn by the game canvas
 * context). Output is equivalent in geometry, camera and draw order, not pixel-identical: `Canvas2DBackend`, for
 * example, has no texture sampling and shades one color per triangle (see `capabilities`). `WebGPUBackend`,
 * `WebGL2Backend` and `Canvas2DBackend` are implemented; other types are plugged in with `BrioRenderer.registerBackend()`.
 *
 * A frame is a sequence of passes, `beginPass()`, `submit()`, `endPass()`, one per 3D camera view, followed by
 * `present()`, which brings everything drawn since the previous `present()` onto the visible canvas (render contract
 * v2, package R-01). Sprite runs and 3D passes share that picture in the order they were drawn, so a frame needs one
 * `present()`; the compositor calls it earlier only when something has to draw on the 2D canvas above them. The per-object `beginFrame()` / `renderMesh3D()` / `endFrame()` calls of
 * the first contract remain as deprecated, optional members; a backend that implements only those
 * (`LegacyRenderBackend`) keeps working: `BrioRenderer` and the compositor drive it through an internal adapter.
 */
export interface RenderBackend {
    /** Identifier of the active graphics API. */
    readonly backendType: RenderBackendType;

    /**
     * Initializes the backend on the provided `<canvas>` or `OffscreenCanvas`.
     *
     * @param surface Target rendering surface
     * @returns Promise resolving to `true` if initialization succeeded
     */
    init(surface: HTMLCanvasElement | OffscreenCanvas): Promise<boolean>;

    /** Features this backend implements. */
    readonly capabilities: RenderCapabilities;

    /**
     * Starts a 3D pass: sets the viewport, clears it, and records the camera matrix and values every draw of the
     * pass shares (uploaded once per pass).
     *
     * @param pass Viewport, clear color, view-projection and camera values (reused by the caller)
     */
    beginPass(pass: Readonly<RenderPassDescriptor>): void;

    /**
     * Adds the draws of `submission` to the current pass. May be called more than once per pass; the backend sorts
     * all of them at `endPass()`. The submission is reused by the caller after the call returns.
     *
     * @param submission Draws in submission order (mesh, material, world matrix, opacity, shadow flags)
     */
    submit(submission: Readonly<RenderSubmission>): void;

    /** Sorts and draws the submitted items of the pass. The result reaches the canvas at `present()`. */
    endPass(): void;

    /**
     * Brings every pass and sprite run ended since the previous `present()` onto the visible canvas, in one composite where the
     * backend draws off-screen. A no-op for backends that draw on the canvas directly.
     *
     * @param hidden Forgets the picture instead; only asked of backends with `compiled()`
     */
    present(hidden?: boolean): void;

    /** Counters of the last ended pass. */
    readonly stats: RenderBackendStats;

    /** Optional: what the backend holds on the GPU now. Canvases and buffers of its own are not counted. */
    readonly memory?: RenderMemory;

    /**
     * Optional: whether the backend merges consecutive opaque draws that share mesh, material and program into
     * instanced draws (R-08). It changes the number of draw calls, never the image. Set by `BrioGame` from
     * `game.rendering.autoInstancing` every frame.
     */
    autoInstancing?: boolean;

    /**
     * Blocks until the GPU has finished every command submitted so far. For tools that time frames without vsync
     * (benchmarks, profilers): it stalls the pipeline, so a game never calls it. A no-op for software backends.
     */
    finish(): void;

    /**
     * Optional: until `compiled()`, the backend only hands over to the compiler what its draws need, and may leave those
     * draws out. For `game.compileShaders()`, which draws a picture nobody sees between the two calls.
     */
    startCompiling?(): void;

    /**
     * Optional: ends `startCompiling()`.
     *
     * @param onProgress Receives how many programs are done, and how many there are
     * @returns Resolves when everything met since can be drawn without waiting, or was reported as failed
     */
    compiled?(onProgress?: (done: number, total: number) => void): Promise<void>;

    /**
     * Optional: frees the GPU copy of `resource` (called by `game.unloadAsset()`, and by `game.destroy()` for the
     * instances of a `BrioInstancedMesh`); a mesh, texture or set of instances is uploaded again and a render target
     * allocated again if used later.
     *
     * @param resource Mesh, texture, environment, render target or instance data whose GPU copy is released
     */
    release?(
        resource: BrioMesh | BrioTexture | BrioRenderTarget | SubmittedInstances | BrioEnvironment,
    ): void;

    /**
     * Optional (`capabilities.sprites2D`): frees the GPU copy of an image drawn by `drawSprite()`, uploaded
     * again if drawn later. Without it, the copy goes when the image is garbage-collected.
     *
     * @param image Image whose GPU copy is released
     */
    releaseImage?(image: SpriteImage): void;

    /**
     * Optional (`capabilities.sprites2D`): starts a run of 2D sprites inside a rectangle of the canvas, in canvas
     * pixels. Its sprites draw over the 3D passes and runs ended since the last `present()`, which brings all of them
     * onto the 2D canvas. What is drawn on the 2D canvas before that call ends up under them.
     *
     * @param x Left edge in canvas pixels
     * @param y Top edge in canvas pixels
     * @param width Width in canvas pixels
     * @param height Height in canvas pixels
     * @param smooth Whether images are filtered (`game.rendering.mode === "smooth"`) or sampled nearest
     * @param time Game time in seconds, which custom shaders read as `TIME` (`0` when omitted)
     * @returns `false` when the backend cannot draw sprites now (no context, presentation target); draw through the
     * 2D canvas instead. A run left open (the caller threw before `endSprites()`) is dropped, not drawn.
     */
    beginSprites?(
        x: number,
        y: number,
        width: number,
        height: number,
        smooth: boolean,
        time?: number,
    ): boolean;

    /**
     * Optional (`capabilities.sprites2D`): adds one sprite to the current run, in submission order. An image that has
     * not loaded draws nothing and still returns `true`, like `drawImage()`.
     *
     * @param sprite Image, corners and opacity (reused by the caller)
     * @returns `false` when the backend cannot draw this sprite (no open run, image larger than its texture limit):
     * end the run and draw it through the 2D canvas
     */
    drawSprite?(sprite: Readonly<SpriteDraw>): boolean;

    /**
     * Optional (`capabilities.sprites2D`): sets the lights of the sprites and raster planes drawn from now on, in every
     * run, until the next call. Additive sprites stay unlit. A backend without it draws 2D content with its full colors.
     *
     * @param lights Block described in `rendering/gpu/SpriteLights.ts` (reused by the caller), or `undefined` for none
     */
    setSpriteLights?(lights: Float32Array | undefined): void;

    /**
     * Optional (`capabilities.sprites2D`): sets where the world is on the canvas for the sprites drawn from now on, which
     * custom shaders read through `spriteToWorld()` and `worldToSprite()`.
     *
     * @param view World to canvas pixels, `x' = a * x + c * y + e` and `y' = b * x + d * y + f` (reused by the caller)
     */
    setSpriteView?(view: Readonly<SpriteView>): void;

    /**
     * Optional: sets the influences that custom shaders read as `BRIO_INFLUENCES`, for every draw from now on. Called at
     * most once per frame, when they changed.
     *
     * @param block Block described in `rendering/gpu/Influences.ts` (reused by the caller)
     */
    setInfluences?(block: Float32Array): void;

    /**
     * Optional: sets the parameters that custom shaders read when their material or effect has none of the same name.
     *
     * @param values Values by name, read at every draw
     */
    setShaderGlobals?(values: Readonly<Record<string, ShaderParameterValue>>): void;

    /**
     * Optional (`capabilities.sprites2D`): draws a raster plane in the current run, in submission order with its
     * sprites.
     *
     * @param plane Image, rectangle and line table (reused by the caller)
     * @returns `false` when it cannot be drawn on the GPU (no run, or an image larger than the context allows); the
     * caller then draws it on the 2D canvas
     */
    drawRasterPlane?(plane: Readonly<RasterPlaneDraw>): boolean;

    /** Optional (`capabilities.sprites2D`): draws the sprites of the run and blends them over the 2D canvas. */
    endSprites?(): void;

    /**
     * Begins a frame pass within the specified normalized `viewport`.
     *
     * @deprecated Since 0.3 (render contract v2): use `beginPass()`. Kept for backends and code written against the
     * first contract.
     * @param viewport Normalized `[0..1]` viewport region
     * @param clearColor Optional CSS color the viewport is filled with first (cleared to transparent when omitted)
     */
    beginFrame?(viewport: ViewportRect, clearColor?: string): void;

    /**
     * Sets the lights used by the following `renderMesh3D()` calls (called by the compositor before each 3D pass).
     * Backends without lighting support may omit it; until it is called, the default rig is used.
     *
     * @param environment Lights of the pass reduced to linear-light shader values
     */
    setLights?(environment: LightingEnvironment): void;

    /**
     * Sets the camera-dependent values of the following pass (camera position for specular highlights, fog, tone
     * mapping, exposure). Optional.
     *
     * @deprecated Since 0.3 (render contract v2): `beginPass()` carries these values.
     * @param parameters Values of the pass (the object is reused by the caller; copy what you keep)
     */
    setPassParameters?(parameters: Readonly<RenderPassParameters>): void;

    /**
     * Renders a 3D `BrioMesh` with `BrioMaterial` transformed by `worldMatrix` and `viewProjMatrix`.
     *
     * @deprecated Since 0.3 (render contract v2): use `submit()`. A backend that implements `submit()` uses the
     * view-projection of the first call in a pass for the whole pass.
     * @param mesh 3D geometry buffers
     * @param material 3D surface appearance
     * @param worldMatrix Object 4x4 local-to-world matrix
     * @param viewProjMatrix Camera 4x4 view-projection matrix
     * @param opacity Object opacity (`transform.opacity`, defaults to `1`), multiplied with `material.opacity`
     * @param shadowFlags `SHADOW_CAST | SHADOW_RECEIVE` bits of the object (defaults to both)
     */
    renderMesh3D?(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity?: number,
        shadowFlags?: number,
    ): void;

    /**
     * Optional: queues a mesh for the shadow map of the pass only. The mesh is not drawn, but it still casts into
     * the visible part of the scene. The compositor calls this for `castShadow` objects that frustum culling
     * dropped but that lie inside the shadow light's box, so a shadow does not vanish when its caster leaves the
     * view. Backends without shadows omit it.
     *
     * @deprecated Since 0.3 (render contract v2): submit the item with `shadowOnly` set.
     * @param mesh 3D geometry buffers
     * @param material Surface of the mesh (wireframe materials do not cast)
     * @param worldMatrix Object 4x4 local-to-world matrix
     */
    renderShadowCaster3D?(mesh: BrioMesh, material: BrioMaterial, worldMatrix: Mat4): void;

    /**
     * Finalizes the current frame pass and flushes pending draw calls.
     *
     * @deprecated Since 0.3 (render contract v2): use `endPass()` followed by `present()`.
     */
    endFrame?(): void;

    /**
     * Optional: draw calls issued by the last pass.
     *
     * @deprecated Since 0.3 (render contract v2): read `stats.drawCalls`.
     */
    readonly drawCalls?: number;

    /**
     * Optional: triangles submitted by the last pass.
     *
     * @deprecated Since 0.3 (render contract v2): read `stats.triangles`.
     */
    readonly trianglesRendered?: number;

    /**
     * Optional: starts measuring the GPU time of the following passes (called by `BrioGame` before a frame while
     * the profiler runs). Backends without a GPU timer omit it.
     */
    beginGpuTimer?(): void;

    /** Optional: ends the measure started by `beginGpuTimer()`. */
    endGpuTimer?(): void;

    /**
     * Optional: GPU milliseconds of the latest measured frame whose result has arrived (results arrive a few frames
     * late), or `undefined` when none has.
     */
    readonly gpuTime?: number;

    /**
     * Optional: frees the GPU copy of `mesh` (called when the mesh is unloaded with `game.unloadAsset()`).
     *
     * @deprecated Since 0.3 (render contract v2): use `release()`.
     */
    releaseMesh?(mesh: BrioMesh): void;

    /**
     * Optional: frees the GPU copy of `texture` (called when its last material is unloaded).
     *
     * @deprecated Since 0.3 (render contract v2): use `release()`.
     */
    releaseTexture?(texture: BrioTexture): void;

    /**
     * Optional: set by `BrioGame`; a backend calls it once when its GPU device is gone for good (lost, and not created
     * again), so the game moves on to the next backend of the cascade.
     */
    onDeviceLost?: () => void;

    /**
     * Optional: set by `BrioGame` when it may choose another backend (`renderBackend: "auto"`); a backend calls it when
     * a material needs a `BrioShader` that has no variant in its shading language. Without it, the backend draws that
     * material with the built-in shader and warns once.
     */
    onUnsupportedShader?: ((shader: BrioShader) => void) | undefined;

    /**
     * Releases all GPU/context resources associated with this backend.
     */
    dispose(): void;
}

/**
 * A backend written against the first render contract: per-object `renderMesh3D()` calls between `beginFrame()` and
 * `endFrame()`, which composites each pass. `BrioRenderer.registerBackend()` still accepts one and wraps it, so it
 * draws through the v2 calls of the compositor (each submitted draw becomes one `renderMesh3D()` call).
 *
 * @deprecated Since 0.3 (render contract v2): implement `RenderBackend` (`beginPass()`, `submit()`, `endPass()`,
 * `present()`).
 */
export interface LegacyRenderBackend
    extends Omit<
        RenderBackend,
        | "capabilities"
        | "beginPass"
        | "submit"
        | "endPass"
        | "present"
        | "stats"
        | "finish"
        | "release"
        | "beginFrame"
        | "renderMesh3D"
        | "endFrame"
    > {
    /** Begins a pass within the normalized `viewport`, cleared to `clearColor` (transparent when omitted). */
    beginFrame(viewport: ViewportRect, clearColor?: string): void;
    /** Draws (or queues) one mesh of the pass. */
    renderMesh3D(
        mesh: BrioMesh,
        material: BrioMaterial,
        worldMatrix: Mat4,
        viewProjMatrix: Mat4,
        opacity?: number,
        shadowFlags?: number,
    ): void;
    /** Ends the pass and brings it onto the canvas. */
    endFrame(): void;
    /** Optional: blocks until the GPU is done. */
    finish?(): void;
    /** Optional: frees the GPU copy of a mesh or texture. */
    release?(resource: BrioMesh | BrioTexture): void;
}
