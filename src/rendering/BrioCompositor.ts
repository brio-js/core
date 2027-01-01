import { lights2D } from "../objects/BrioLight2D";
import { MAX_SPRITE_LIGHTS, SPRITE_LIGHT_FLOATS } from "./gpu/SpriteLights";
import { MAX_LOD_LEVELS, type BrioLOD } from "../assets/BrioLOD";
import { BrioMaterial } from "../assets/BrioMaterial";
import { BrioMesh } from "../assets/BrioMesh";
import type { BrioSprite } from "../assets/BrioSprite";
import { BrioCamera2D } from "../cameras/BrioCamera2D";
import { BrioCamera3D } from "../cameras/BrioCamera3D";
import { BrioLayer } from "../core/BrioLayer";
import type { BrioSectors } from "../core/BrioSectors";
import { BrioRegistry } from "../core/BrioRegistry";
import { BrioViewport, type ViewportRect } from "../core/BrioViewport";
import { BrioAssetIdTable } from "../ecs/BrioAssetIdTable";
import { BrioConsole } from "../debugging/BrioConsole";
import { DirtyFlag } from "../ecs/ComponentStorage";
import { ECSWorld } from "../ecs/ECSWorld";
import { BrioSpriteRenderer, SpriteDrawResult } from "../game/BrioSpriteRenderer";
import { BrioObject2D } from "../objects/BrioObject2D";
import { NO_TINT } from "./tintedImages";
import type { SelfDrawn2D } from "../objects/SelfDrawn2D";
import type { SelfDrawn3D } from "../objects/SelfDrawn3D";
import { BrioInstancedMesh, CELL_IN_VIEW, CELL_SHADOW } from "../objects/BrioInstancedMesh";
import { BrioSkinnedMesh, type MeshBounds } from "../objects/BrioSkinnedMesh";
import { BrioObject3D } from "../objects/BrioObject3D";
import { Mat4 } from "../math/index";
import { BrioLight } from "../objects/BrioLight";
import { BrioSprite3D } from "../objects/BrioSprite3D";
import {
    LegacyRenderBackend,
    RenderBackend,
    RenderPassDescriptor,
    RenderPassParameters,
    SHADOW_CAST,
    SHADOW_RECEIVE,
    type SpriteDraw,
    type SpriteImage,
    type UpscaleFilter,
} from "./contracts/RenderBackend";
import { Affine2D, type Transform2DSink } from "./gpu/Affine2D";
import type { BrioEffect } from "./effects/index";
import { hasActiveEffects } from "./gpu/EffectChain";
import { RenderSubmission, type SubmittedSkin } from "./gpu/RenderSubmission";
import { clampRenderScale } from "./gpu/SceneSize";
import { adaptRenderBackend } from "./LegacyBackendAdapter";
import {
    buildLightingEnvironment,
    createLightingEnvironment,
    MAX_PUNCTUAL_LIGHTS,
    PUNCTUAL_SHADOW_FLOATS,
} from "./lighting";
import { LightPicker, ViewLights } from "./lightSelection";
import { placeSprite, SpriteQuads } from "./spriteQuads";
import { sortInPlace } from "../tools/sort";
import { BrioInteractionField } from "./BrioInteractionField";
import { BrioShaderGlobals } from "./BrioShaderGlobals";
import { drawRasterPlane2D, rasterPlaneDrawOf } from "./BrioRasterPlaneRenderer";
import { drawTileMaps, type TileChunkSink } from "./BrioTileMapRenderer";
import { LayerView, resolveLayerView } from "../cameras/layerView";

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** Asset registry the render path reads by asset id (`BrioAssetMap` implements it). */
export interface AssetsById<T> {
    /** Asset registered under the name that `id` stands for in `BrioAssetIdTable.shared`. */
    byId(id: number): T | undefined;
}

let white: HTMLCanvasElement | undefined;

/** One white pixel, for shaders that are drawn without an image. */
function whitePixel(): HTMLCanvasElement {
    if (white) return white;
    white = document.createElement("canvas");
    white.width = white.height = 1;
    const ctx = white.getContext("2d");
    if (ctx) {
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, 1, 1);
    }
    return white;
}

const NO_ASSETS: AssetsById<never> = { byId: () => undefined };

/** View-projection held by the reused pass descriptor between frames, so it keeps no camera alive. */
const NO_VIEW_PROJECTION: Mat4 = new Float32Array(16);

/**
 * Renderable content consumed by `BrioCompositor` each frame: the layers, cameras, and 3D objects of
 * a `BrioGame` or of its active `BrioScene`, plus the `ECSWorld` whose dirty flags drive `"static"` layer caching.
 */
export interface CompositorSource {
    /**
     * Source this one is drawn as a part of: its layers go through that one's 2D cameras, and its 3D objects into that
     * one's passes, with the lights of both. That source is drawn too.
     */
    readonly host?: CompositorSource;
    /** `ECSWorld` the source objects are bound to. */
    readonly world: ECSWorld;
    /** Layers of the source (sorted by `order` by the compositor). */
    readonly layers: BrioRegistry<BrioLayer>;
    /** 2D cameras; when empty, a full-screen camera at the world origin is used. */
    readonly cameras2D: readonly BrioCamera2D[];
    /** 3D cameras; each one renders `objects3D` into its viewport. */
    readonly cameras3D: readonly BrioCamera3D[];
    /** Root 3D objects (children are rendered through `BrioObject3D.children`). */
    readonly objects3D: readonly BrioObject3D[];
    /** Lights of the 3D passes; when empty or omitted, the default rig (`BrioLight.createDefaultRig()`) is used. */
    readonly lights?: readonly BrioLight[];
    /** Sectors of `objects3D`; objects in those a camera does not see are skipped. */
    readonly sectors?: BrioSectors;
}

/** Bounds of a mesh without vertices, which is never culled. */
const NO_BOUNDS: Readonly<MeshBounds> = {
    x: 0,
    y: 0,
    z: 0,
    radius: -1,
    minX: 0,
    minY: 0,
    minZ: 0,
    maxX: 0,
    maxY: 0,
    maxZ: 0,
};
const NO_CAMERAS: readonly BrioCamera3D[] = [];
const NO_OBJECTS: readonly BrioObject3D[] = [];
const NO_DEBUG: CompositorDebugOptions = {
    showRenderBounds: false,
    showCollisionBounds: false,
};

/** A sprite of a 3D pass that is drawn on the 2D canvas: its image, matrix, opacity and distance along the view. */
interface FlatSprite {
    sprite: BrioSprite | undefined;
    matrix: Float32Array;
    opacity: number;
    depth: number;
}

/** Farthest first. Returns whole numbers, which are not allocated. */
function compareFlatDepth(a: FlatSprite, b: FlatSprite): number {
    if (a.depth === b.depth) return 0;
    return a.depth > b.depth ? -1 : 1;
}

/** Whether `camera` draws in the passes of `order` on the canvas or, with `targets`, in those of the render targets. */
function isDrawn(camera: BrioCamera3D, order: number | undefined, targets: boolean): boolean {
    return camera.renderTarget ? targets : !targets && camera.layerOrder === order;
}

/** Lowest `layerOrder` of the cameras above `previous`, or `undefined` when only cameras without one are left. */
function nextLayerOrder(
    cameras: readonly BrioCamera3D[],
    previous: number | undefined,
): number | undefined {
    let next: number | undefined;
    for (let i = 0; i < cameras.length; i++) {
        const order = cameras[i].layerOrder;
        if (
            cameras[i].renderTarget ||
            order === undefined ||
            (previous !== undefined && order <= previous)
        )
            continue;
        if (next === undefined || order < next) next = order;
    }
    return next;
}

/**
 * Debug overlays drawn inside each 2D camera pass.
 */
export interface CompositorDebugOptions {
    /** Draws render bounds of world-space objects. */
    showRenderBounds: boolean;
    /** Draws collider outlines of world-space objects. */
    showCollisionBounds: boolean;
    /** Draws every 3D mesh as edges in one flat color, whatever its material (defaults to `false`). */
    wireframe3D?: boolean;
    /** Outlines the local bounding box of every drawn 3D mesh (defaults to `false`). */
    showBounds3D?: boolean;
}

/**
 * Per-frame rendering counters exposed through `game.renderStats` (reset at the start of every frame,
 * except `staticRedrawsTotal`, which accumulates).
 */
export interface CompositorStats {
    /** 2D camera passes rendered in the last frame. */
    passes2D: number;
    /** 3D camera passes rendered in the last frame. */
    passes3D: number;
    /** `BrioObject2D` draw calls issued in the last frame (including static cache rasterization). */
    objectsDrawn: number;
    /** `BrioObject2D` skipped by 2D frustum culling in the last frame. */
    objectsCulled: number;
    /** `"static"` layer caches re-rasterized in the last frame. */
    staticRedraws: number;
    /** `"static"` layer caches re-rasterized since the compositor was created. */
    staticRedrawsTotal: number;
    /** Tile map chunk images drawn in the last frame (`BrioTileMap` on a layer). */
    tileChunksDrawn: number;
    /** `BrioObject3D` meshes submitted to the 3D backend in the last frame. */
    objects3DDrawn: number;
    /** `BrioObject3D` meshes skipped by per-object frustum culling in the last frame. */
    objects3DCulled: number;
    /**
     * Culled meshes queued only for the shadow map in the last frame: outside the view but inside the shadow light's
     * box, so they still cast into the visible part of the scene (also counted in `objects3DCulled`).
     */
    objects3DShadowOnly: number;
    /**
     * Objects (groups of instances for a `BrioInstancedMesh`) not drawn in the last frame because they were past
     * their `cullDistance` or smaller than the last level of their `BrioLOD`; not in `objects3DCulled`.
     */
    objects3DTooFar: number;
    /** Objects skipped in the last frame because the camera's `cullingMask` leaves their `renderLayers` out. */
    objects3DMasked: number;
    /** Objects skipped in the last frame because the camera does not see their sector (`BrioSectors`). */
    objects3DHiddenBySector: number;
    /** Objects (groups of instances for a `BrioInstancedMesh`) drawn at each level of detail in the last frame. */
    readonly lodLevels: number[];
    /** Draw calls the 3D backend issued in the last frame (`0` when the backend does not report them). */
    drawCalls3D: number;
    /** Triangles the 3D backend submitted in the last frame (`0` when the backend does not report them). */
    triangles3D: number;
    /**
     * 3D items drawn through instanced draws in the last frame, color and shadow passes (`autoInstancing`, R-08;
     * `0` when the backend does not report them).
     */
    instances3D: number;
    /** Instanced draw calls of the last frame (included in `drawCalls3D`). */
    instancedDraws3D: number;
    /** `BrioObject2D` sprites drawn by the GPU 2D renderer in the last frame (also counted in `objectsDrawn`). */
    gpuSprites2D: number;
    /**
     * Sprite runs of the GPU 2D renderer in the last frame: one per viewport, plus one each time something drawn on
     * the 2D canvas (a turned text) or a 3D pass comes between sprites.
     */
    spriteRuns2D: number;
    /**
     * Copies of the GPU frame (sprites and 3D passes) onto the 2D canvas in the last frame: one, plus one each time
     * something drawn on the 2D canvas goes above what the GPU drew. After `MAX_COMPOSITES_PER_FRAME` the sprites of
     * the frame draw on the 2D canvas.
     */
    composites: number;
    /** Raster planes (`BrioRasterPlane`) drawn in the last frame, on the GPU or the 2D canvas. */
    rasterPlanes: number;
    /** Lowest render scale of the 3D passes of the last frame (`1` for full resolution). */
    renderScale3D: number;
    /** What the renderers held on the GPU at the end of the last frame (zeros on the 2D canvas). */
    readonly memory: { geometries: number; textures: number; bytes: number };
}

/**
 * Copies of the GPU frame onto the 2D canvas per frame. Every object that needs the 2D canvas above sprites costs one:
 * a layer that alternates sprites and turned texts draws through the 2D canvas past this cap.
 */
export const MAX_COMPOSITES_PER_FRAME = 16;

/** Joint matrices `obj` draws `mesh` with, `undefined` when either is rigid. */
function skinOf(obj: BrioObject3D, mesh: BrioMesh): SubmittedSkin | undefined {
    return obj instanceof BrioSkinnedMesh && mesh.joints ? obj.submittedSkin() : undefined;
}

/** Corner indices (bit 0: x, bit 1: y, bit 2: z) joined by the 12 edges of a box. */
const BOX_EDGES = [0, 1, 2, 3, 4, 5, 6, 7, 0, 2, 1, 3, 4, 6, 5, 7, 0, 4, 1, 5, 2, 6, 3, 7];

/** Cached raster of a `"static"` layer for one camera, valid while the camera state below is unchanged. */
interface StaticLayerCache {
    surface: HTMLCanvasElement | OffscreenCanvas;
    ctx: Context2D | null;
    valid: boolean;
    x: number;
    y: number;
    scaleX: number;
    scaleY: number;
    rotation: number;
    /** Frames in a row the view changed. */
    moves: number;
    /** Changes with the pixels of `surface`. */
    version: number;
    width: number;
    height: number;
    scale: number;
    pixelRatio: number;
}

/** Frames in a row a camera moves before the GPU renderer draws a static layer without its cache. */
const STATIC_CACHE_MOVES = 2;

/**
 * Cameras with levels of detail and packed instances of their own. Later ones share them, which draws the same image
 * but weakens the hysteresis and packs instances again on every frame.
 */
const SEPARATE_VIEWS = 8;

/** Draws tile map chunks as sprites of the open run. */
class ChunkSink implements TileChunkSink {
    public surface: HTMLCanvasElement | OffscreenCanvas | undefined;
    public version: number = 0;
    public x: number = 0;
    public y: number = 0;
    public opacity: number = 1;
    public refused: number = 0;
    /** `game.scale`. */
    public scale: number = 1;
    /** Backend with the open run, set by the compositor. */
    public backend: RenderBackend | undefined;
    readonly #sprites: BrioSpriteRenderer;
    readonly #matrix: Readonly<Affine2D>;
    readonly #draw: SpriteDraw;

    constructor(sprites: BrioSpriteRenderer, matrix: Readonly<Affine2D>, draw: SpriteDraw) {
        this.#sprites = sprites;
        this.#matrix = matrix;
        this.#draw = draw;
    }

    public draw(): boolean {
        const surface = this.surface;
        if (!surface) return false;
        const m = this.#matrix;
        const x = this.x * this.scale;
        const y = this.y * this.scale;
        const width = surface.width * this.scale;
        const height = surface.height * this.scale;
        const draw = this.#draw;
        draw.image = surface;
        draw.version = this.version;
        draw.smooth = this.#sprites.smooth;
        draw.x = m.a * x + m.c * y + m.e;
        draw.y = m.b * x + m.d * y + m.f;
        draw.ux = m.a * width;
        draw.uy = m.b * width;
        draw.vx = m.c * height;
        draw.vy = m.d * height;
        draw.sw = 0;
        draw.sh = 0;
        draw.opacity = this.opacity;
        draw.material = undefined;
        draw.tint = NO_TINT;
        draw.additive = false;
        return this.backend?.drawSprite?.(draw) ?? false;
    }
}

/** Canvas where the 2D canvas renderer multiplies a layer with a global light. */
interface ShadeSurface {
    readonly surface: HTMLCanvasElement | OffscreenCanvas;
    readonly ctx: Context2D | null;
}

/** Whether any of `objects` is drawn with a material. */
function hasMaterial(objects: readonly BrioObject2D[]): boolean {
    for (let i = 0; i < objects.length; i++) if (objects[i].materialId !== 0) return true;
    return false;
}

/**
 * Whether any of `objects` cannot be kept in a picture of the layer: it changes on its own in every frame (particles),
 * it adds its light to the layers below, which the picture does not have, or its palette may change at any time.
 */
function hasLive(objects: readonly BrioObject2D[]): boolean {
    for (let i = 0; i < objects.length; i++) {
        const object = objects[i];
        if (object.blendMode === "additive" || object.palette || object.selfDrawn?.isLive) {
            return true;
        }
    }
    return false;
}

function compareLayerOrder(a: BrioLayer, b: BrioLayer): number {
    return a.order - b.order;
}

/**
 * Frame compositor for `BrioGame` (ADR-0003). For every `CompositorSource` it renders, in order:
 * 1. one **2D world pass per `BrioCamera2D`**, clipped to the camera `BrioViewport` (split-screen / picture-in-picture),
 *    drawing every non-`"ui"` `BrioLayer` by ascending `order`:
 *    - `"dynamic"`: redrawn every frame with frustum culling;
 *    - `"parallax"`: redrawn every frame with the camera offset multiplied by `scrollFactor`;
 *    - `"static"`: rasterized into an offscreen cache per camera and only re-rasterized when the layer, one of its objects,
 *      the camera, or `game.scale` changes;
 * 2. one **3D pass per `BrioCamera3D`** through the active `RenderBackend`;
 *
 * and then, once every source's world content is drawn, every **`"ui"` layer** of every source in canvas (screen)
 * space, on top of all viewports (so a game-level HUD stays above the active scene).
 *
 * @example
 * ```ts
 * const compositor = new BrioCompositor(spriteRenderer);
 * compositor.renderFrame(ctx, 1280, 720, game.scale, [gameSource], debugOptions);
 * ```
 */
export class BrioCompositor {
    readonly #sprites: BrioSpriteRenderer;
    #backend3D?: RenderBackend;
    #meshes: AssetsById<BrioMesh> = NO_ASSETS;
    #materials: AssetsById<BrioMaterial> = NO_ASSETS;
    #spriteAssets: AssetsById<BrioSprite> = NO_ASSETS;
    readonly #spriteQuads = new SpriteQuads();
    /** Sprites of the pass that a backend without textures leaves to the 2D canvas; the first `#flatCount` are set. */
    readonly #flatSprites: FlatSprite[] = [];
    readonly #flatScratch: (FlatSprite | undefined)[] = [];
    #flatCount: number = 0;
    /** Emitters of the pass left to the 2D canvas for the same reason; the first `#flatEmitterCount` are set. */
    readonly #flatEmitters: { emitter: SelfDrawn3D | undefined; opacity: number }[] = [];
    #flatEmitterCount: number = 0;
    /** Canvas positions of three corners of the sprite being drawn there. */
    readonly #flatCorners = new Float64Array(6);
    /** Whether `#drawFlatSprites()` has reported. */
    #warnedFlat: boolean = false;
    /** `game.scale` of the frame being drawn. */
    #gameScale: number = 1;
    readonly #defaultMaterial = new BrioMaterial("mat_brio_default", { color: "#9ca3af" });
    readonly #defaultCamera = new BrioCamera2D("cam_brio_default");
    /** Camera of the `ui` layers: always at the origin, so only their own scale moves them. */
    readonly #screenCamera = new BrioCamera2D("cam_brio_screen");
    readonly #defaultCameraList: BrioCamera2D[] = [this.#defaultCamera];
    readonly #defaultLights: readonly BrioLight[] = BrioLight.createDefaultRig();
    readonly #lightEnvironment = createLightingEnvironment();
    /** Chooses the point and spot lights of each draw when a pass has more of them than a draw takes. */
    readonly #lightPicker = new LightPicker();
    readonly #viewLights = new ViewLights();
    /** Lights of the source being drawn, when some belong to objects. */
    readonly #sceneLights: BrioLight[] = [];
    /** Whether a source that `#collectLights()` read had any light, hidden ones too. */
    #litSource: boolean = false;
    /** Sources drawn as parts of the current one. */
    readonly #guests: CompositorSource[] = [];
    /** Whether `#setViewLights()` has reported lights left out. */
    #warnedLights: boolean = false;
    readonly #staticCaches = new WeakMap<BrioLayer, Map<BrioCamera2D, StaticLayerCache>>();
    readonly #stats: CompositorStats = {
        passes2D: 0,
        passes3D: 0,
        objectsDrawn: 0,
        objectsCulled: 0,
        staticRedraws: 0,
        staticRedrawsTotal: 0,
        tileChunksDrawn: 0,
        objects3DDrawn: 0,
        objects3DCulled: 0,
        objects3DShadowOnly: 0,
        objects3DTooFar: 0,
        objects3DMasked: 0,
        objects3DHiddenBySector: 0,
        lodLevels: new Array<number>(MAX_LOD_LEVELS).fill(0),
        drawCalls3D: 0,
        triangles3D: 0,
        instances3D: 0,
        instancedDraws3D: 0,
        gpuSprites2D: 0,
        spriteRuns2D: 0,
        rasterPlanes: 0,
        renderScale3D: 1,
        composites: 0,
        memory: { geometries: 0, textures: 0, bytes: 0 },
    };
    /** Material drawn in place of every 3D material by the `wireframe3D` debug view. */
    #wireframeMaterial: BrioMaterial | undefined;
    /** Objects drawn in the current 3D pass, kept for the `showBounds3D` debug view. */
    readonly #boundsQueue: (BrioObject3D | undefined)[] = [];
    #boundsCount = 0;
    /** Clip-space corners of the box being outlined (x, y, w per corner). */
    readonly #boxCorners = new Float64Array(24);
    /** Whether the frame is one of `prepareFrame()`, which draws what cannot be seen too. */
    #preparing: boolean = false;
    /** Objects of `prepareFrame()` that are in no source. */
    #prepared: readonly BrioObject3D[] = NO_OBJECTS;
    /** Debug options of the frame being rendered. */
    #debug: CompositorDebugOptions | undefined;
    /** Bounding spheres of meshes, computed once per mesh (positions are treated as immutable). */
    readonly #meshBounds = new WeakMap<BrioMesh, MeshBounds & { version: number }>();
    readonly #changedRange = { start: 0, end: 0 };
    /** Bounds of an object whose morph targets move its vertices. */
    readonly #morphedBounds: MeshBounds = { ...NO_BOUNDS };
    /**
     * World-space sphere `(x, y, z, radius)` of the culling, shadow box and cell tests. A typed array: the numbers of
     * an object or of a return value may be boxed, once per object and frame.
     */
    readonly #sphere = new Float64Array(4);
    /** Whether culled casters of the current pass are tested against what the shadow maps cover. */
    #shadowCulling = false;
    /** Center of the shadow light's box in the current pass (the camera target, as the backend places it). */
    readonly #shadowCenter = { x: 0, y: 0, z: 0 };
    /** Half the depth of the shadow light's box along its direction. */
    #shadowHalfDepth = 0;
    /** Distance from the light axis through the box center that bounds the box (half-diagonal plus margin). */
    #shadowReach = 0;
    /** Whether levels of detail are selected, set by `BrioGame` from `game.rendering.lod`. */
    public lodEnabled: boolean = true;
    /** Factor on the size of objects in level selection. */
    public lodBias: number = 1;
    /** Resolution of every 3D pass, multiplied by `BrioCamera3D.renderScale`; set by `BrioGame`. */
    public renderScale: number = 1;
    /** Factor on the resolution of every shadow map, `0` for no shadows; set by `BrioGame`. */
    public shadowScale: number = 1;
    /** Effects of the cameras that are drawn (`BrioQualitySettings.effects`); set by `BrioGame`. */
    public drawnEffects: "all" | "light" | "none" = "all";
    /** The effects of a camera without those that `drawnEffects` leaves out, rewritten for each pass. */
    readonly #keptEffects: BrioEffect[] = [];
    /** How passes at a lower resolution are enlarged, unless the camera says otherwise. */
    public upscale: UpscaleFilter = "linear";
    /** Whether `#renderScaleOf()` has reported a backend without render scale. */
    #warnedScale: boolean = false;
    /** Whether `#effectsOf()` has reported a backend without effects. */
    #warnedEffects = false;
    /** Whether `#passParameters()` has reported a backend without skies. */
    #warnedSky = false;
    #warnedTarget: boolean = false;
    /** Whether `drawCover()` has reported a shader that it could not use. */
    #warnedCover: boolean = false;
    /** Default `cullDistance` by render layer (`0`: none), from `game.rendering.layerCullDistances`. */
    readonly #layerLimits = new Float64Array(32);
    #hasLayerLimits: boolean = false;
    /** Sectors of the pass being drawn, or `undefined` when its camera sees all of them. */
    #sectors: BrioSectors | undefined;
    /** Cull distance of the object being drawn (`0`: none). An array, since a number field would allocate. */
    readonly #cullLimit = new Float64Array(1);
    /** Most detailed level used. */
    public lodMaxLevel: number = 0;
    /** Size on screen of the object or cell being tested, in an array so it is never boxed. */
    readonly #screenSize = new Float64Array(1);
    /** Counts the frames, so that a pose knows which sizes were measured in the same one. */
    #frame: number = 0;
    /** Eye of the pass, and what turns radius (over distance, unless orthographic) into size on screen. */
    readonly #eye = new Float64Array(5);
    /** Index of the camera being drawn, which picks its levels of detail and packed instances. */
    #viewIndex: number = 0;
    /** Game time in seconds, set by `BrioGame` every frame step (custom shaders read it as `TIME`). */
    public time: number = 0;
    /** What the shaders of the game react to (`game.interaction`). */
    public readonly interaction = new BrioInteractionField();
    /** Parameters that the shaders of the game share (`game.shaderGlobals`). */
    public readonly shaderGlobals = new BrioShaderGlobals();
    /** Pass parameters handed to the 3D backend, reused for every camera. */
    readonly #passParams: RenderPassParameters = {
        cameraX: 0,
        cameraY: 0,
        cameraZ: 0,
        targetX: 0,
        targetY: 0,
        targetZ: 0,
        time: 0,
        toneMapping: "none",
        exposure: 1,
        fogMode: 0,
        fogColor: "#c8d2dc",
        fogNear: 10,
        fogFar: 50,
        fogDensity: 0.04,
        environment: undefined,
        environmentIntensity: 1,
        sky: undefined,
        reuseShadowMap: false,
    };
    /** Draws of the current 3D pass, reused by every pass. */
    readonly #submission = new RenderSubmission();
    /** Descriptor handed to `beginPass()`, reused by every pass. */
    readonly #pass: RenderPassDescriptor = {
        viewport: { x: 0, y: 0, width: 1, height: 1 },
        clearColor: undefined,
        keepColor: false,
        viewProjection: NO_VIEW_PROJECTION,
        parameters: this.#passParams,
    };
    /** Canvas pixels per logical pixel of the frame being rendered. */
    #pixelRatio: number = 1;
    /** Backend of the GPU 2D renderer (`capabilities.sprites2D`), or `undefined` to draw sprites on the 2D canvas. */
    #backend2D: RenderBackend | undefined;
    /** Whether a sprite run is open on `#backend2D` (nothing may draw on the 2D canvas until it ends). */
    #spriteRun = false;
    /** Set when `beginSprites()` refused in this frame: the rest of the frame draws on the 2D canvas. */
    #spritesRefused = false;
    /** Backend that holds passes or sprite runs of this frame which the 2D canvas does not show yet. */
    #gpuFrame: RenderBackend | undefined;
    /** Viewport of the camera pass, in logical pixels: `wanted` until `#useCanvas()` clips to it, then `active`. */
    readonly #clip = { x: 0, y: 0, width: 0, height: 0, wanted: false, active: false };
    /** Lights of the layers with `#lightMask` in the view being drawn, and whether there are any. */
    readonly #lights = new Float32Array(SPRITE_LIGHT_FLOATS);
    #hasLights: boolean = false;
    /** `BrioLayer.lightMask` that `#lights` was made for; `0` when the view changed. */
    #lightMask: number = 0;
    /** Sources of the frame being rendered. */
    #sources: readonly CompositorSource[] = [];
    /** View and canvas matrix of a layer with lights, and the edges of the viewport in canvas pixels. */
    readonly #lightView = new LayerView();
    readonly #lightMatrix = new Affine2D();
    readonly #lightArea = new Float64Array(4);
    /** Picture of a layer, and the one that darkens it, where the 2D canvas draws global lights. */
    #shadeLayer: ShadeSurface | undefined;
    #shadeColor: ShadeSurface | undefined;
    /** Whether `#warnLights()` and `#warnFull()` have reported. */
    #warnedLights2D: boolean = false;
    #warnedFull: boolean = false;
    /** Whether `#warnPlain()` has reported. */
    #warnedPlain: boolean = false;
    /** Canvas-pixel rectangle of the sprite run to open (the camera viewport, or the whole canvas for `ui`). */
    #runX = 0;
    #runY = 0;
    #runW = 0;
    #runH = 0;
    /** Canvas-pixel matrix of the layer being drawn (pixel ratio, viewport, camera). */
    readonly #layerMatrix = new Affine2D();
    /** The same without `game.scale`, for the object that draws itself. */
    readonly #effectMatrix = new Affine2D();
    readonly #queueSprite = (draw: Readonly<SpriteDraw>): boolean =>
        this.#backend2D?.drawSprite?.(draw) ?? false;
    /** Sprite record of `drawCover()`. */
    readonly #coverDraw: SpriteDraw = {
        image: undefined,
        x: 0,
        y: 0,
        ux: 0,
        uy: 0,
        vx: 0,
        vy: 0,
        sx: 0,
        sy: 0,
        sw: 0,
        sh: 0,
        opacity: 1,
        version: 0,
        smooth: true,
        needsShader: true,
    };
    /** Sprite record handed to `drawSprite()`, reused for every sprite. */
    readonly #spriteDraw: SpriteDraw = {
        image: undefined,
        x: 0,
        y: 0,
        ux: 0,
        uy: 0,
        vx: 0,
        vy: 0,
        sx: 0,
        sy: 0,
        sw: 0,
        sh: 0,
        opacity: 1,
        version: -1,
        smooth: true,
        columns: 1,
        rows: 1,
        material: undefined,
        tint: NO_TINT,
        additive: false,
        normals: undefined,
    };
    /** View of the layer being drawn. */
    readonly #view = new LayerView();
    readonly #chunkSink: ChunkSink;
    /** Number of static cache redraws, the version of their pixels. */
    #cacheVersion = 0;

    /**
     * Creates a new `BrioCompositor`.
     *
     * @param sprites 2D sprite renderer used to draw `BrioObject2D` entities
     */
    constructor(sprites: BrioSpriteRenderer) {
        this.#sprites = sprites;
        this.#chunkSink = new ChunkSink(sprites, this.#layerMatrix, this.#spriteDraw);
    }

    /** Counters of the most recently rendered frame. */
    public get stats(): Readonly<CompositorStats> {
        return this.#stats;
    }

    /**
     * Sets the backend and asset registries used by the 3D passes.
     *
     * @param backend Initialized `RenderBackend` (3D passes are skipped while `undefined`); a `LegacyRenderBackend`
     * is driven through an adapter
     * @param meshes Mesh registry indexed by asset id (`BrioAssetMap.byId`)
     * @param materials Material registry indexed by asset id
     * @param sprites Sprite registry indexed by asset id, for `BrioSprite3D`
     */
    public configure3D(
        backend: RenderBackend | LegacyRenderBackend | undefined,
        meshes: AssetsById<BrioMesh>,
        materials: AssetsById<BrioMaterial>,
        sprites: AssetsById<BrioSprite> = NO_ASSETS,
    ): void {
        this.#spriteAssets = sprites;
        this.#spriteQuads.clear();
        this.#backend3D = backend ? adaptRenderBackend(backend) : undefined;
        this.#meshes = meshes;
        this.#materials = materials;
        this.#shareShaderInputs(this.#backend3D);
    }

    /** Hands `backend`, which is new, what its custom shaders read from the game. */
    #shareShaderInputs(backend: RenderBackend | undefined): void {
        backend?.setShaderGlobals?.(this.shaderGlobals.values);
        backend?.setInfluences?.(this.interaction.block);
    }

    /** Reads the influences where the objects are in this frame, and uploads them when they changed. */
    #updateInfluences(sources: readonly CompositorSource[]): void {
        const field = this.interaction;
        const before = field.version;
        let camera2D: BrioCamera2D | undefined;
        let camera3D: BrioCamera3D | undefined;
        // The scene on top is the one that is played
        for (let s = sources.length - 1; s >= 0; s--) {
            const { cameras2D, cameras3D } = sources[s];
            if (!camera2D && cameras2D.length > 0) camera2D = cameras2D[0];
            if (!camera3D && cameras3D.length > 0) camera3D = cameras3D[0];
        }
        field.update(this.time, camera2D, camera3D);
        if (field.version === before) return;
        this.#backend3D?.setInfluences?.(field.block);
        if (this.#backend2D !== this.#backend3D) this.#backend2D?.setInfluences?.(field.block);
    }

    /**
     * Sets the backend of the GPU 2D renderer (T-01). Sprites of `"dynamic"` and `"ui"` layers then draw in batches
     * on it; text, tile maps, `"static"` layer caches and debug overlays stay on the 2D canvas, in the same order.
     *
     * @param backend Initialized backend; ignored (sprites stay on the 2D canvas) unless `capabilities.sprites2D`
     * @param materials Materials of the 2D objects, by asset id (the ones set before when omitted)
     */
    public configure2D(
        backend: RenderBackend | undefined,
        materials: AssetsById<BrioMaterial> = this.#materials,
    ): void {
        this.#materials = materials;
        this.#backend2D =
            backend?.capabilities?.sprites2D && backend.beginSprites && backend.drawSprite
                ? backend
                : undefined;
        this.#chunkSink.backend = this.#backend2D;
        if (this.#backend2D !== this.#backend3D) this.#shareShaderInputs(this.#backend2D);
    }

    /**
     * Frees what `BrioSprite3D` objects drew an unloaded sprite with.
     *
     * @internal
     * @param sprite Unloaded sprite
     * @param imageInUse Whether another registered sprite has the same `src`
     */
    public releaseSprite(sprite: BrioSprite, imageInUse: boolean): void {
        this.#spriteQuads.release(sprite, imageInUse, (resource) =>
            this.#backend3D?.release?.(resource),
        );
    }

    /**
     * Frees the GPU copy of the image of 2D sprites.
     *
     * @internal
     * @param image Image nothing loaded shows any more
     */
    public releaseImage(image: SpriteImage): void {
        this.#backend2D?.releaseImage?.(image);
    }

    /** Whether sprites draw through the GPU 2D renderer (`configure2D()` got a backend with `sprites2D`). */
    public get gpuSprites(): boolean {
        return this.#backend2D !== undefined;
    }

    /**
     * Renders one frame of every source onto `ctx`, then clears layer and ECS dirty state.
     *
     * @param ctx Game canvas 2D context
     * @param width Canvas width in pixels
     * @param height Canvas height in pixels
     * @param gameScale Global `game.scale` multiplier
     * @param sources Sources rendered back-to-front (e.g. the game, then its active scene)
     * @param debug Debug overlays drawn inside 2D camera passes
     * @param pixelRatio Canvas pixels per logical pixel (`ctx` already maps logical pixels; `"static"` layer caches
     * are rasterized at this resolution)
     */
    public renderFrame(
        ctx: Context2D,
        width: number,
        height: number,
        gameScale: number,
        sources: readonly CompositorSource[],
        debug: CompositorDebugOptions,
        pixelRatio: number = 1,
    ): void {
        const stats = this.#stats;
        stats.passes2D = 0;
        stats.passes3D = 0;
        stats.objectsDrawn = 0;
        stats.objectsCulled = 0;
        stats.staticRedraws = 0;
        stats.tileChunksDrawn = 0;
        stats.objects3DDrawn = 0;
        stats.objects3DCulled = 0;
        stats.objects3DShadowOnly = 0;
        stats.objects3DTooFar = 0;
        stats.objects3DMasked = 0;
        stats.objects3DHiddenBySector = 0;
        stats.lodLevels.fill(0);
        this.#frame++;
        stats.drawCalls3D = 0;
        stats.triangles3D = 0;
        stats.instances3D = 0;
        stats.instancedDraws3D = 0;
        stats.gpuSprites2D = 0;
        stats.spriteRuns2D = 0;
        stats.rasterPlanes = 0;
        stats.renderScale3D = 1;
        stats.composites = 0;
        this.#spritesRefused = false;
        this.#debug = debug;
        this.#sources = sources;
        this.#gameScale = gameScale;
        // Before any save(): a layer filter changes it inside one, and restore() brings it back
        this.#sprites.syncSmoothingState();
        this.#pixelRatio = pixelRatio > 0 ? pixelRatio : 1;

        this.#updateInfluences(sources);

        let done = false;
        try {
            this.#renderSources(ctx, width, height, gameScale, sources, debug);
            this.#endSpriteRun();
            done = true;
        } finally {
            if (!done) this.#abandonFrame(ctx);
            this.#present();
        }
        this.#readMemory();

        for (let s = 0; s < sources.length; s++) {
            const layers = sources[s].layers.list;
            for (let l = 0; l < layers.length; l++) {
                layers[l].clearDirty();
            }
            sources[s].world.clearAllDirty();
        }
    }

    /**
     * Draws a frame that is not shown, with the objects out of view and the hidden ones too, so that the backend meets every
     * shader, mesh and texture of `sources`.
     *
     * @internal
     * @param ctx Canvas of the size of the real one, which takes the picture
     * @param extra Objects that are in no source, such as prefabs
     */
    public prepareFrame(
        ctx: Context2D,
        width: number,
        height: number,
        gameScale: number,
        sources: readonly CompositorSource[],
        extra: readonly BrioObject3D[],
        pixelRatio: number,
    ): void {
        this.#preparing = true;
        this.#prepared = extra;
        try {
            this.renderFrame(ctx, width, height, gameScale, sources, NO_DEBUG, pixelRatio);
        } finally {
            this.#preparing = false;
            this.#prepared = NO_OBJECTS;
        }
    }

    /**
     * Covers the finished frame with an image drawn by the shader of `material`, for scene transitions.
     *
     * @internal
     * @param image Name of a sprite, or `undefined` for a white image
     * @returns `false` when there is no GPU 2D renderer, or the shader or the image is not ready; nothing is then drawn
     */
    public drawCover(
        width: number,
        height: number,
        material: BrioMaterial,
        image: string | undefined,
    ): boolean {
        const backend = this.#backend2D;
        if (!backend?.drawSprite || !backend.beginSprites) return this.#refuseCover(material);
        const draw = this.#coverDraw;
        const ratio = this.#pixelRatio;
        draw.ux = width * ratio;
        draw.vy = height * ratio;
        draw.material = material;
        draw.sx = draw.sy = draw.sw = draw.sh = 0;
        if (image === undefined) draw.image = whitePixel();
        else {
            const id = BrioAssetIdTable.shared.intern(image);
            const sprite = this.#sprites.spriteAssets.byId(id);
            const element = sprite?.element;
            if (!sprite || !element?.complete || element.naturalWidth === 0) return false;
            draw.image = element;
            const part = sprite.sourceRect;
            if (part) {
                draw.sx = part.x;
                draw.sy = part.y;
                draw.sw = part.width;
                draw.sh = part.height;
            }
        }
        if (!backend.beginSprites(0, 0, draw.ux, draw.vy, true, this.time)) return false;
        backend.setSpriteLights?.(undefined);
        backend.setSpriteView?.(this.#lightMatrix.set(ratio, 0, 0, ratio, 0, 0));
        const drawn = backend.drawSprite(draw);
        backend.endSprites?.();
        if (!drawn) return this.#refuseCover(material);
        this.#gpuFrame = backend;
        this.#present();
        return true;
    }

    /** Reports, once, a cover that fades because its shader cannot run. */
    #refuseCover(material: BrioMaterial): false {
        if (!this.#warnedCover) {
            this.#warnedCover = true;
            BrioConsole.report(
                "warn",
                `BrioCompositor: a scene transition fades, because the shader of material '${material.name}' cannot be drawn: it needs the GPU 2D renderer and a loaded "canvas" shader that compiles.`,
            );
        }
        return false;
    }

    #readMemory(): void {
        const total = this.#stats.memory;
        const in3D = this.#backend3D?.memory;
        // One backend usually draws both
        const in2D = this.#backend2D === this.#backend3D ? undefined : this.#backend2D?.memory;
        total.geometries = (in3D?.geometries ?? 0) + (in2D?.geometries ?? 0);
        total.textures = (in3D?.textures ?? 0) + (in2D?.textures ?? 0);
        total.bytes = (in3D?.bytes ?? 0) + (in2D?.bytes ?? 0);
    }

    /** Draws every source back to front, then the `ui` layers of all of them. */
    #renderSources(
        ctx: Context2D,
        width: number,
        height: number,
        gameScale: number,
        sources: readonly CompositorSource[],
        debug: CompositorDebugOptions,
    ): void {
        // First of all, so every pass on the canvas finds the images of this frame
        for (let s = 0; s < sources.length; s++) this.#renderTargets(ctx, sources[s], sources);

        for (let s = 0; s < sources.length; s++) {
            const source = sources[s];
            const layers = source.layers.sortIfNeeded(compareLayerOrder);
            const cameras2D = (source.host ?? source).cameras2D;
            const cameras = cameras2D.length > 0 ? cameras2D : this.#defaultCameraList;
            // Drawn in the passes of its host
            const cameras3D = source.host ? NO_CAMERAS : source.cameras3D;
            this.#findGuests(source, sources);

            // 3D cameras with a `layerOrder` split the layers into groups; usually there is one group
            let from = 0;
            let order: number | undefined;
            do {
                order = nextLayerOrder(cameras3D, order);
                let to = from;
                while (to < layers.length && (order === undefined || layers[to].order <= order)) {
                    to++;
                }
                // The last group also counts the pass and draws the debug outlines, so it is never skipped
                for (let c = 0; c < cameras.length && (to > from || order === undefined); c++) {
                    this.#renderCameraPass(
                        ctx,
                        width,
                        height,
                        gameScale,
                        source,
                        layers,
                        from,
                        to,
                        cameras[c],
                        order === undefined ? debug : undefined,
                    );
                }
                if (cameras3D.length > 0) {
                    this.#endSpriteRun();
                    this.#render3DPasses(ctx, source, width, height, order);
                }
                from = to;
            } while (order !== undefined);
        }

        // Screen-space "ui" layers of every source go on top of all world content (a game-level HUD stays
        // visible over the active scene)
        for (let s = 0; s < sources.length; s++) {
            const layers = sources[s].layers.sortIfNeeded(compareLayerOrder);
            this.#lightMask = 0;
            for (let l = 0; l < layers.length; l++) {
                const layer = layers[l];
                if (!layer.visible || layer.policy !== "ui") continue;
                this.#drawLitLayer(
                    ctx,
                    sources[s],
                    layer,
                    this.#screenCamera,
                    0,
                    0,
                    width,
                    height,
                    gameScale,
                    false,
                );
            }
        }
    }

    /** Draws the cameras of `source` that have a render target. */
    #renderTargets(
        ctx: Context2D,
        source: CompositorSource,
        sources: readonly CompositorSource[],
    ): void {
        const cameras = source.host ? NO_CAMERAS : source.cameras3D;
        let any = false;
        for (let c = 0; c < cameras.length; c++) if (cameras[c].renderTarget) any = true;
        const backend = this.#backend3D;
        if (!any || !backend) return;
        if (!backend.capabilities.textures) {
            if (this.#warnedTarget) return;
            this.#warnedTarget = true;
            BrioConsole.report(
                "warn",
                `BrioCompositor: the '${backend.backendType}' backend draws no cameras with a renderTarget; they need WebGPU or WebGL2.`,
            );
            return;
        }
        this.#findGuests(source, sources);
        this.#render3DPasses(ctx, source, 0, 0, undefined, true);
    }

    /** Collects into `#guests` the sources drawn as parts of `source`. */
    #findGuests(source: CompositorSource, sources: readonly CompositorSource[]): void {
        const guests = this.#guests;
        guests.length = 0;
        for (let s = 0; s < sources.length; s++) {
            if (sources[s].host === source) guests.push(sources[s]);
        }
    }

    /** After an exception: the open run is left to the backend, which drops it, and the canvas gets its clip back. */
    #abandonFrame(ctx: Context2D): void {
        this.#spriteRun = false;
        const clip = this.#clip;
        clip.wanted = false;
        if (!clip.active) return;
        clip.active = false;
        ctx.restore();
    }

    /**
     * Draws the layers `from` to `to` (excluded) for one 2D camera. `debug` comes with the last group of layers of the
     * camera only.
     */
    #renderCameraPass(
        ctx: Context2D,
        width: number,
        height: number,
        gameScale: number,
        source: CompositorSource,
        layers: readonly BrioLayer[],
        from: number,
        to: number,
        camera: BrioCamera2D,
        debug: CompositorDebugOptions | undefined,
    ): void {
        const viewport = camera.viewport;
        const vx = Math.round(viewport.x * width);
        const vy = Math.round(viewport.y * height);
        const vw = Math.round(viewport.width * width);
        const vh = Math.round(viewport.height * height);
        if (vw <= 0 || vh <= 0) return;
        if (debug) this.#stats.passes2D++;

        // Keeps follow/deadzone/culling math in sync with the real viewport size (split-screen)
        if (camera.size.x !== vw || camera.size.y !== vh) {
            camera.size.x = vw;
            camera.size.y = vh;
        }

        const ratio = this.#pixelRatio;
        this.#setRunRect(vx * ratio, vy * ratio, vw * ratio, vh * ratio);
        const clip = this.#clip;
        clip.x = vx;
        clip.y = vy;
        clip.width = vw;
        clip.height = vh;
        clip.wanted = true;
        this.#lightMask = 0;

        for (let l = from; l < to; l++) {
            const layer = layers[l];
            if (!layer.visible || layer.policy === "ui") continue;

            this.#drawLitLayer(ctx, source, layer, camera, vx, vy, vw, vh, gameScale, true);
        }

        if (debug && (debug.showRenderBounds || debug.showCollisionBounds)) {
            this.#useCanvas(ctx);
            ctx.save();
            ctx.translate(vx, vy);
            for (let l = 0; l < layers.length; l++) {
                const layer = layers[l];
                if (!layer.visible || layer.policy === "ui") continue;
                ctx.save();
                this.#applyLayerView(
                    ctx,
                    camera,
                    this.#resolveView(camera, layer, vx, vy, vw, vh, gameScale),
                    vw,
                    vh,
                    gameScale,
                );
                const objects = layer.getSortedObjects();
                if (debug.showRenderBounds) this.#sprites.renderBounds(objects);
                if (debug.showCollisionBounds) this.#sprites.renderCollisions(objects);
                ctx.restore();
            }
            ctx.restore();
        }

        clip.wanted = false;
        if (clip.active) {
            clip.active = false;
            ctx.restore();
        }
    }

    /** Draws one layer under the 2D lights that reach it. */
    #drawLitLayer(
        ctx: Context2D,
        source: CompositorSource,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
        cull: boolean,
    ): void {
        const lit = this.#findLights(source, layer, camera, vx, vy, vw, vh, gameScale);
        const lights = this.#lights;
        const backend = this.#backend2D;
        if (backend?.setSpriteView) {
            const ratio = this.#pixelRatio;
            const matrix = this.#lightMatrix.set(ratio, 0, 0, ratio, 0, 0);
            matrix.translate(vx, vy);
            const view = resolveLayerView(this.#lightView, camera, layer, vw, vh, gameScale);
            this.#applyLayerView(matrix, camera, view, vw, vh, gameScale);
            if (gameScale !== 1) matrix.scale(gameScale, gameScale);
            backend.setSpriteView(matrix);
        }
        if (backend?.setSpriteLights) {
            backend.setSpriteLights(lit ? lights : undefined);
        } else if (lit) {
            if (backend || lights[3] > 0) this.#warnLights();
            if (!backend && (lights[0] < 1 || lights[1] < 1 || lights[2] < 1)) {
                this.#drawShadedLayer(ctx, source, layer, camera, vx, vy, vw, vh, gameScale, cull);
                return;
            }
        }
        this.#drawAnyLayer(ctx, source, layer, camera, vx, vy, vw, vh, gameScale, cull);
    }

    /** Draws one layer, through its cache when it is static. */
    #drawAnyLayer(
        ctx: Context2D,
        source: CompositorSource,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
        cull: boolean,
    ): void {
        if (layer.policy === "static") {
            this.#renderStaticLayer(ctx, source, layer, camera, vx, vy, vw, vh, gameScale);
        } else {
            this.#drawLayer(ctx, layer, camera, vx, vy, vw, vh, gameScale, cull);
        }
    }

    /**
     * Fills `#lights` with what reaches `layer` in the current view. Layers with the same mask share the block, so the
     * sprites of them all share their draw calls.
     *
     * @returns `false` when the layer keeps its full colors
     */
    #findLights(
        source: CompositorSource,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
    ): boolean {
        const mask = layer.lightMask;
        if (!lights2D.any || mask === 0) return false;
        if (this.#lightMask === mask) return this.#hasLights;
        this.#lightMask = mask;
        const ratio = this.#pixelRatio;
        const block = this.#lights;
        const area = this.#lightArea;
        area[0] = vx * ratio;
        area[1] = vy * ratio;
        area[2] = (vx + vw) * ratio;
        area[3] = (vy + vh) * ratio;
        // Global lights that add are the light of the layer, in place of the full one
        block.fill(this.#hasBaseLight(source, layer, mask) ? 0 : 1, 0, 3);
        block[3] = 0;
        const host = source.host ?? source;
        const isUi = layer.policy === "ui";
        for (let s = 0; s < this.#sources.length; s++) {
            const other = this.#sources[s];
            if ((other.host ?? other) !== host) continue;
            const layers = other.layers.list;
            for (let l = 0; l < layers.length; l++) {
                const owner = layers[l];
                const lights = owner.lights;
                // The two kinds of layers have different views
                if (lights.length === 0 || !owner.visible || (owner.policy === "ui") !== isUi)
                    continue;
                const matrix = this.#lightMatrix.set(ratio, 0, 0, ratio, 0, 0);
                matrix.translate(vx, vy);
                const view = resolveLayerView(this.#lightView, camera, owner, vw, vh, gameScale);
                this.#applyLayerView(matrix, camera, view, vw, vh, gameScale);
                if (gameScale !== 1) matrix.scale(gameScale, gameScale);
                for (let i = 0; i < lights.length; i++) {
                    const light = lights[i];
                    if (!light.reaches(mask)) continue;
                    if (light.type === "global") light.addAmbient(block);
                    else if (!light.addPoint(block, matrix, area)) this.#warnFull(layer);
                }
            }
        }
        this.#hasLights = block[3] > 0 || block[0] !== 1 || block[1] !== 1 || block[2] !== 1;
        return this.#hasLights;
    }

    /** Whether a global light that adds reaches the layers of `source` with `mask`. */
    #hasBaseLight(source: CompositorSource, layer: BrioLayer, mask: number): boolean {
        const host = source.host ?? source;
        const isUi = layer.policy === "ui";
        for (let s = 0; s < this.#sources.length; s++) {
            const other = this.#sources[s];
            if ((other.host ?? other) !== host) continue;
            const layers = other.layers.list;
            for (let l = 0; l < layers.length; l++) {
                const owner = layers[l];
                if (!owner.visible || (owner.policy === "ui") !== isUi) continue;
                for (let i = 0; i < owner.lights.length; i++) {
                    const light = owner.lights[i];
                    if (light.type === "global" && light.blend === "add" && light.reaches(mask))
                        return true;
                }
            }
        }
        return false;
    }

    #warnFull(layer: BrioLayer): void {
        if (this.#warnedFull) return;
        this.#warnedFull = true;
        BrioConsole.report(
            "warn",
            `BrioCompositor: more than ${MAX_SPRITE_LIGHTS} point lights reach the view of layer '${layer.name}'; the last ones are left out.`,
        );
    }

    #warnLights(): void {
        if (this.#warnedLights2D) return;
        this.#warnedLights2D = true;
        BrioConsole.report(
            "warn",
            "BrioCompositor: the point lights of BrioLight2D need the GPU 2D renderer (WebGPU or WebGL2); on the 2D canvas only global lights are drawn.",
        );
    }

    /**
     * Draws a layer on the 2D canvas under the ambient color of `#lights`: on a picture of its own, whose colors are then
     * multiplied without touching what lies under the layer.
     */
    #drawShadedLayer(
        ctx: Context2D,
        source: CompositorSource,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
        cull: boolean,
    ): void {
        const ratio = this.#pixelRatio;
        const width = Math.max(1, Math.ceil(vw * ratio));
        const height = Math.max(1, Math.ceil(vh * ratio));
        const picture = (this.#shadeLayer = BrioCompositor.#shadeOf(
            this.#shadeLayer,
            width,
            height,
        ));
        const shaded = (this.#shadeColor = BrioCompositor.#shadeOf(
            this.#shadeColor,
            width,
            height,
        ));
        const pctx = picture.ctx;
        const sctx = shaded.ctx;
        if (!pctx || !sctx) {
            this.#drawAnyLayer(ctx, source, layer, camera, vx, vy, vw, vh, gameScale, cull);
            return;
        }
        this.#useCanvas(ctx);
        pctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        this.#sprites.applySmoothingTo(pctx);
        this.#drawAnyLayer(pctx, source, layer, camera, 0, 0, vw, vh, gameScale, cull);

        const image = picture.surface as CanvasImageSource;
        const channel = (value: number): number => Math.round(Math.min(1, value) * 255);
        const [r, g, b] = this.#lights;
        sctx.setTransform(1, 0, 0, 1, 0, 0);
        sctx.drawImage(image, 0, 0);
        sctx.globalCompositeOperation = "multiply";
        sctx.fillStyle = `rgb(${channel(r)}, ${channel(g)}, ${channel(b)})`;
        sctx.fillRect(0, 0, width, height);
        // The fill also covered the empty pixels: the picture says how much of each one there is
        sctx.globalCompositeOperation = "destination-in";
        sctx.drawImage(image, 0, 0);
        sctx.globalCompositeOperation = "source-over";
        ctx.drawImage(
            shaded.surface as CanvasImageSource,
            0,
            0,
            width,
            height,
            vx,
            vy,
            width / ratio,
            height / ratio,
        );
    }

    /** `shade` or a new one, empty and at least as large as asked: cameras of several sizes share it. */
    static #shadeOf(shade: ShadeSurface | undefined, width: number, height: number): ShadeSurface {
        if (!shade || shade.surface.width < width || shade.surface.height < height) {
            const surface = BrioCompositor.#createSurface(
                Math.max(width, shade?.surface.width ?? 0),
                Math.max(height, shade?.surface.height ?? 0),
            );
            return { surface, ctx: surface.getContext("2d") as Context2D | null };
        }
        shade.ctx?.setTransform(1, 0, 0, 1, 0, 0);
        shade.ctx?.clearRect(0, 0, shade.surface.width, shade.surface.height);
        return shade;
    }

    /**
     * Draws the planes, tile maps and objects of a layer, in that order, for one viewport: through the GPU 2D
     * renderer when there is one, or on `ctx`.
     *
     * @param cull Whether objects outside the view are skipped (`ui` layers draw all of theirs)
     */
    #drawLayer(
        ctx: Context2D,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
        cull: boolean,
    ): void {
        const view = this.#resolveView(camera, layer, vx, vy, vw, vh, gameScale);
        const ratio = this.#pixelRatio;
        const sprites = this.#sprites;
        sprites.layerFilter = layer.filter;
        const planes = layer.planes;
        const maps = layer.tileMaps;
        const objects = layer.getSortedObjects();
        const backend = this.#backend2D;
        if (backend) {
            this.#setRunRect(vx * ratio, vy * ratio, vw * ratio, vh * ratio);
            const matrix = this.#layerMatrix.set(ratio, 0, 0, ratio, 0, 0);
            matrix.translate(vx, vy);
            this.#applyLayerView(matrix, camera, view, vw, vh, gameScale);
        }
        if (planes.length > 0) {
            this.#drawPlanes(ctx, layer, vx * ratio, vy * ratio, vw * ratio, vh * ratio, gameScale);
        }
        if (maps.length > 0 && !(backend && this.#queueTileMaps(ctx, layer, gameScale))) {
            this.#useCanvas(ctx);
            ctx.save();
            ctx.translate(vx, vy);
            this.#applyLayerView(ctx, camera, view, vw, vh, gameScale);
            this.#drawLayerTileMaps(ctx, layer, gameScale);
            ctx.restore();
        }
        if (backend) {
            this.#queueObjects(ctx, objects, cull, gameScale, camera, vx, vy, vw, vh);
        } else if (objects.length > 0) {
            this.#useCanvas(ctx);
            ctx.save();
            ctx.translate(vx, vy);
            this.#applyLayerView(ctx, camera, view, vw, vh, gameScale);
            // Culling stays on for rotated cameras and any game.scale (D-12)
            this.#drawObjects(ctx, layer, objects, cull);
            ctx.restore();
        }
        sprites.layerFilter = undefined;
    }

    /**
     * `resolveLayerView()` for a pass, moved by less than a canvas pixel when the camera snaps to them. Also tells the
     * sprite renderer how fine the grid is that objects snap to.
     */
    #resolveView(
        camera: BrioCamera2D,
        layer: BrioLayer | undefined,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
    ): LayerView {
        const view = resolveLayerView(this.#view, camera, layer, vw, vh, gameScale);
        const sprites = this.#sprites;
        const snap = camera.pixelSnap && camera.rotation === 0;
        const ratio = this.#pixelRatio;
        sprites.snapX = snap ? (view.scaleX / gameScale) * ratio : 0;
        sprites.snapY = snap ? (view.scaleY / gameScale) * ratio : 0;
        if (!snap) return view;
        const stepX = 1 / (view.scaleX * ratio);
        const stepY = 1 / (view.scaleY * ratio);
        const x = (vx * ratio - Math.round(vx * ratio - view.x / stepX)) * stepX;
        const y = (vy * ratio - Math.round(vy * ratio - view.y / stepY)) * stepY;
        view.left += x - view.x;
        view.right += x - view.x;
        view.top += y - view.y;
        view.bottom += y - view.y;
        view.x = x;
        view.y = y;
        return view;
    }

    /** Resolution of the passes of `camera`; `1` where the backend cannot draw fewer pixels. */
    #renderScaleOf(backend: RenderBackend, camera: BrioCamera3D): number {
        const scale = clampRenderScale(this.renderScale * camera.renderScale);
        if (scale === 1 || backend.capabilities.renderScale) return scale;
        if (!this.#warnedScale) {
            this.#warnedScale = true;
            BrioConsole.report(
                "warn",
                `BrioCompositor: the '${backend.backendType}' backend draws 3D at full resolution; renderScale needs WebGPU or WebGL2.`,
            );
        }
        return 1;
    }

    /** Effects of the passes of `camera`; `undefined` without an enabled one, or where the backend draws none. */
    #effectsOf(backend: RenderBackend, camera: BrioCamera3D): readonly BrioEffect[] | undefined {
        if (camera.renderTarget || this.drawnEffects === "none") return undefined;
        let { effects } = camera;
        if (this.drawnEffects === "light") {
            const kept = this.#keptEffects;
            let count = 0;
            for (let i = 0; i < effects.length; i++) {
                if (effects[i].kind !== "bloom") kept[count++] = effects[i];
            }
            if (kept.length > count) kept.length = count;
            effects = kept;
        }
        if (!hasActiveEffects(effects)) return undefined;
        if (backend.capabilities.effects) return effects;
        if (!this.#warnedEffects) {
            this.#warnedEffects = true;
            BrioConsole.report(
                "warn",
                `BrioCompositor: the '${backend.backendType}' backend draws no camera effects; they need WebGPU or WebGL2.`,
            );
        }
        return undefined;
    }

    /** Maps the world pixels of a layer (times `gameScale`, which objects apply themselves) to viewport pixels. */
    #applyLayerView(
        sink: Transform2DSink,
        camera: BrioCamera2D,
        view: Readonly<LayerView>,
        vw: number,
        vh: number,
        gameScale: number,
    ): void {
        if (camera.rotation !== 0) {
            sink.translate(vw * 0.5, vh * 0.5);
            sink.rotate(-camera.rotation);
            sink.translate(-vw * 0.5, -vh * 0.5);
        }
        const scaleX = view.scaleX / gameScale;
        const scaleY = view.scaleY / gameScale;
        if (scaleX !== 1 || scaleY !== 1) sink.scale(scaleX, scaleY);
        sink.translate(-view.x * gameScale, -view.y * gameScale);
    }

    /**
     * Draws the raster planes of a layer into a viewport given in canvas pixels. Planes have a camera of their own, so
     * the layer view does not apply.
     */
    #drawPlanes(
        ctx: Context2D,
        layer: BrioLayer,
        x: number,
        y: number,
        width: number,
        height: number,
        gameScale: number,
        gpu: boolean = true,
    ): void {
        const planes = layer.planes;
        const backend = gpu ? this.#backend2D : undefined;
        const smooth = this.#sprites.smooth;
        const pixelsPerUnit = gameScale * this.#pixelRatio;
        for (let i = 0; i < planes.length; i++) {
            const plane = planes[i];
            const draw = rasterPlaneDrawOf(plane, x, y, width, height, pixelsPerUnit, smooth);
            if (!draw) continue;
            this.#stats.rasterPlanes++;
            if (
                backend?.drawRasterPlane &&
                this.#openSpriteRun(backend) &&
                backend.drawRasterPlane(draw)
            ) {
                continue;
            }
            if (gpu) this.#useCanvas(ctx);
            ctx.save();
            ctx.setTransform(1, 0, 0, 1, 0, 0);
            drawRasterPlane2D(ctx, plane, draw);
            ctx.restore();
        }
    }

    /**
     * Draws the visible chunks of the layer's tile maps through the GPU 2D renderer with `#layerMatrix`, one sprite
     * per chunk.
     *
     * @returns `false` when they must draw on the 2D canvas
     */
    #queueTileMaps(ctx: Context2D, layer: BrioLayer, gameScale: number): boolean {
        const backend = this.#backend2D;
        if (!backend || !this.#openSpriteRun(backend)) return false;
        const view = this.#view;
        const sink = this.#chunkSink;
        this.#spriteDraw.normals = undefined;
        sink.scale = gameScale;
        sink.refused = 0;
        const smoothing = ctx.imageSmoothingEnabled;
        // Chunks are rasterized with the smoothing of the context
        ctx.imageSmoothingEnabled = this.#sprites.smooth;
        const drawn = drawTileMaps(
            ctx,
            layer.tileMaps,
            view.left,
            view.top,
            view.right,
            view.bottom,
            gameScale,
            sink,
        );
        ctx.imageSmoothingEnabled = smoothing;
        sink.surface = undefined;
        this.#spriteDraw.image = undefined;
        this.#stats.tileChunksDrawn += drawn;
        return drawn > 0 || sink.refused === 0;
    }

    /** Queues an object that draws itself on the GPU; `false` when the 2D canvas has to draw it. */
    #queueEffect(effect: SelfDrawn2D, gameScale: number): boolean {
        const backend = this.#backend2D;
        if (!backend || !this.#openSpriteRun(backend)) return false;
        const matrix = this.#effectMatrix.copy(this.#layerMatrix);
        if (gameScale !== 1) matrix.scale(gameScale, gameScale);
        const draw = this.#spriteDraw;
        draw.normals = undefined;
        draw.smooth = this.#sprites.smooth;
        const count = effect.queue(this.#queueSprite, matrix, draw, this.#sprites.spriteAssets);
        if (count > 0) this.#stats.gpuSprites2D += count;
        return count >= 0;
    }

    /** Draws the visible chunks of the layer's tile maps on `ctx`, which holds the layer view. */
    #drawLayerTileMaps(ctx: Context2D, layer: BrioLayer, gameScale: number): void {
        if (layer.tileMaps.length === 0) return;
        const view = this.#view;
        if (layer.filter !== undefined) this.#sprites.applySmoothingTo(ctx);
        this.#stats.tileChunksDrawn += drawTileMaps(
            ctx,
            layer.tileMaps,
            view.left,
            view.top,
            view.right,
            view.bottom,
            gameScale,
        );
    }

    /** Draws `objects` on `ctx`, which holds the layer view. */
    #drawObjects(
        ctx: Context2D,
        layer: BrioLayer,
        objects: readonly BrioObject2D[],
        cull: boolean,
    ): void {
        const view = this.#view;
        if (layer.filter !== undefined) this.#sprites.applySmoothingTo(ctx);
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i];
            const effect = obj.selfDrawn;
            if (
                cull &&
                !(effect ? effect.isVisibleIn(view) : BrioCamera2D.isVisibleIn(obj, view))
            ) {
                this.#stats.objectsCulled++;
                continue;
            }
            this.#stats.objectsDrawn++;
            if (effect) {
                const gameScale = this.#gameScale;
                ctx.save();
                if (gameScale !== 1) ctx.scale(gameScale, gameScale);
                effect.drawOn(ctx, this.#sprites.spriteAssets);
                ctx.restore();
                continue;
            }
            if (obj.materialId !== 0) this.#warnPlain(this.#materials.byId(obj.materialId));
            this.#sprites.renderObject(obj, ctx);
        }
    }

    /** Reports, once, that a 2D object was drawn on the 2D canvas without the shader of its material. */
    #warnPlain(material: BrioMaterial | undefined): void {
        if (this.#warnedPlain || !material?.shader) return;
        this.#warnedPlain = true;
        BrioConsole.report(
            "warn",
            `BrioCompositor: the shader of material '${material.name}' needs the GPU 2D renderer; 2D objects drawn on the 2D canvas are drawn without their shaders.`,
        );
    }

    /** Sets the canvas rectangle of the next sprite run; ends the open run if it covers another rectangle. */
    #setRunRect(x: number, y: number, w: number, h: number): void {
        if (
            this.#spriteRun &&
            (x !== this.#runX || y !== this.#runY || w !== this.#runW || h !== this.#runH)
        ) {
            this.#endSpriteRun();
        }
        this.#runX = x;
        this.#runY = y;
        this.#runW = w;
        this.#runH = h;
    }

    /** Ends the open sprite run, which adds it to the GPU frame. */
    #endSpriteRun(): void {
        const backend = this.#backend2D;
        if (!this.#spriteRun || !backend) return;
        this.#spriteRun = false;
        backend.endSprites?.();
        this.#gpuFrame = backend;
    }

    /** Copies the GPU frame, if there is one, onto the 2D canvas. */
    #present(): void {
        const backend = this.#gpuFrame;
        if (!backend) return;
        this.#gpuFrame = undefined;
        if (this.#preparing) backend.present(true);
        else backend.present();
        if (backend.capabilities.gpu) this.#stats.composites++;
    }

    /**
     * Prepares `ctx` for something that draws on it: the GPU frame goes under it, and the camera pass clips to its
     * viewport. The clip waits for this moment, or it would cut what the frame holds of other viewports.
     */
    #useCanvas(ctx: Context2D): void {
        this.#endSpriteRun();
        this.#present();
        const clip = this.#clip;
        if (!clip.wanted) return;
        clip.wanted = false;
        clip.active = true;
        ctx.save();
        ctx.beginPath();
        ctx.rect(clip.x, clip.y, clip.width, clip.height);
        ctx.clip();
    }

    /**
     * Draws `objects` through the GPU 2D renderer with `#layerMatrix` (set by the caller), opening a run on the first
     * sprite. Objects that need the 2D canvas (text) end the run and draw there with the same camera transform, so
     * the order of the layer is kept.
     *
     * @param cull Whether objects outside `#view` are skipped
     */
    #queueObjects(
        ctx: Context2D,
        objects: readonly BrioObject2D[],
        cull: boolean,
        gameScale: number,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
    ): void {
        const backend = this.#backend2D;
        const sprites = this.#sprites;
        const draw = this.#spriteDraw;
        const matrix = this.#layerMatrix;
        const view = this.#view;
        const stats = this.#stats;
        for (let i = 0; i < objects.length; i++) {
            const obj = objects[i];
            const effect = obj.selfDrawn;
            if (
                cull &&
                !(effect ? effect.isVisibleIn(view) : BrioCamera2D.isVisibleIn(obj, view))
            ) {
                stats.objectsCulled++;
                continue;
            }
            stats.objectsDrawn++;
            if (effect) {
                if (this.#queueEffect(effect, gameScale)) continue;
                this.#useCanvas(ctx);
                ctx.save();
                if (sprites.layerFilter !== undefined) sprites.applySmoothingTo(ctx);
                ctx.translate(vx, vy);
                this.#applyLayerView(ctx, camera, view, vw, vh, gameScale);
                if (gameScale !== 1) ctx.scale(gameScale, gameScale);
                effect.drawOn(ctx, sprites.spriteAssets);
                ctx.restore();
                continue;
            }
            const result = sprites.spriteDrawOf(obj, matrix, draw);
            if (result === SpriteDrawResult.Nothing) continue;
            draw.material = obj.materialId === 0 ? undefined : this.#materials.byId(obj.materialId);
            const cells = obj.meshSprite;
            draw.columns = cells ? cells.columns : 1;
            draw.rows = cells ? cells.rows : 1;
            if (
                result === SpriteDrawResult.Sprite &&
                backend &&
                this.#openSpriteRun(backend) &&
                backend.drawSprite?.(draw)
            ) {
                stats.gpuSprites2D++;
                continue;
            }
            this.#useCanvas(ctx);
            if (draw.material) this.#warnPlain(draw.material);
            ctx.save();
            if (sprites.layerFilter !== undefined) sprites.applySmoothingTo(ctx);
            ctx.translate(vx, vy);
            this.#applyLayerView(ctx, camera, view, vw, vh, gameScale);
            sprites.renderObject(obj, ctx);
            ctx.restore();
        }
    }

    /**
     * Opens a sprite run over `#runX..#runH` unless one is open; `false` when the backend refuses or the frame has
     * reached `MAX_COMPOSITES_PER_FRAME`.
     */
    #openSpriteRun(backend: RenderBackend): boolean {
        if (this.#spriteRun) return true;
        if (this.#spritesRefused) return false;
        if (this.#stats.composites >= MAX_COMPOSITES_PER_FRAME) {
            this.#spritesRefused = true;
            return false;
        }
        const opened =
            backend.beginSprites?.(
                this.#runX,
                this.#runY,
                this.#runW,
                this.#runH,
                this.#sprites.smooth,
                this.time,
            ) ?? false;
        if (opened) this.#stats.spriteRuns2D++;
        else this.#spritesRefused = true;
        this.#spriteRun = opened;
        return opened;
    }

    #renderStaticLayer(
        ctx: Context2D,
        source: CompositorSource,
        layer: BrioLayer,
        camera: BrioCamera2D,
        vx: number,
        vy: number,
        vw: number,
        vh: number,
        gameScale: number,
    ): void {
        const cache = this.#getStaticCache(layer, camera, vw, vh);
        if (!cache.ctx) {
            // No offscreen support: degrade to a per-frame redraw
            this.#drawLayer(ctx, layer, camera, vx, vy, vw, vh, gameScale, true);
            return;
        }

        // The picture starts at the corner of the viewport
        const view = this.#resolveView(camera, layer, 0, 0, vw, vh, gameScale);
        const objects = layer.getSortedObjects();
        // The cache is a 2D canvas, which runs no shader, and shaders are often animated
        const live =
            (this.#backend2D &&
                !this.#spritesRefused &&
                (hasMaterial(objects) || (this.#isLit(layer) && this.#hasRelief(objects)))) ||
            hasLive(objects);
        if (live) {
            cache.valid = false;
            this.#drawLayer(ctx, layer, camera, vx, vy, vw, vh, gameScale, true);
            return;
        }
        const ratio = this.#pixelRatio;
        const moved =
            cache.x !== view.x ||
            cache.y !== view.y ||
            cache.scaleX !== view.scaleX ||
            cache.scaleY !== view.scaleY ||
            cache.rotation !== camera.rotation;
        cache.moves = moved ? cache.moves + 1 : 0;
        const stale =
            !cache.valid ||
            moved ||
            layer.isDirty ||
            cache.width !== vw ||
            cache.height !== vh ||
            cache.scale !== gameScale ||
            cache.pixelRatio !== ratio ||
            this.#hasDirtyObject(source.world, objects);

        if (stale) {
            cache.x = view.x;
            cache.y = view.y;
            cache.scaleX = view.scaleX;
            cache.scaleY = view.scaleY;
            cache.rotation = camera.rotation;
            cache.width = vw;
            cache.height = vh;
            cache.scale = gameScale;
            cache.pixelRatio = ratio;
            // Under a moving camera the cache would be drawn and uploaded whole on every frame, for one use: the GPU
            // renderer draws the visible content instead, until the camera rests
            if (this.#backend2D && cache.moves >= STATIC_CACHE_MOVES && !this.#spritesRefused) {
                cache.valid = false;
                this.#drawLayer(ctx, layer, camera, vx, vy, vw, vh, gameScale, true);
                return;
            }
            const cctx = cache.ctx;
            const sprites = this.#sprites;
            sprites.layerFilter = layer.filter;
            cctx.setTransform(1, 0, 0, 1, 0, 0);
            cctx.clearRect(0, 0, cache.surface.width, cache.surface.height);
            this.#drawPlanes(cctx, layer, 0, 0, vw * ratio, vh * ratio, gameScale, false);
            // The cache is rasterized at the canvas resolution, in logical pixels like the main context
            cctx.setTransform(ratio, 0, 0, ratio, 0, 0);
            sprites.applySmoothingTo(cctx);
            cctx.save();
            this.#applyLayerView(cctx, camera, view, vw, vh, gameScale);
            this.#drawLayerTileMaps(cctx, layer, gameScale);
            this.#drawObjects(cctx, layer, objects, true);
            cctx.restore();
            sprites.layerFilter = undefined;

            this.#stats.staticRedraws++;
            this.#stats.staticRedrawsTotal++;
            cache.valid = true;
            cache.version = ++this.#cacheVersion;
        }

        const backend = this.#backend2D;
        if (backend) {
            this.#setRunRect(vx * ratio, vy * ratio, vw * ratio, vh * ratio);
            const draw = this.#spriteDraw;
            draw.image = cache.surface;
            draw.version = cache.version;
            draw.smooth = false;
            draw.x = vx * ratio;
            draw.y = vy * ratio;
            draw.ux = cache.surface.width;
            draw.uy = 0;
            draw.vx = 0;
            draw.vy = cache.surface.height;
            draw.sw = 0;
            draw.sh = 0;
            draw.opacity = 1;
            draw.material = undefined;
            draw.tint = NO_TINT;
            draw.additive = false;
            draw.normals = undefined;
            const queued = this.#openSpriteRun(backend) && backend.drawSprite?.(draw);
            draw.image = undefined;
            if (queued) return;
        }
        this.#useCanvas(ctx);
        ctx.drawImage(cache.surface as CanvasImageSource, vx, vy, vw, vh);
    }

    /** Whether `#lights` has lights for `layer`. */
    #isLit(layer: BrioLayer): boolean {
        return this.#hasLights && this.#lightMask === layer.lightMask;
    }

    /** Whether any of `objects` shows a sprite with a normal map, which the picture of the layer does not have. */
    #hasRelief(objects: readonly BrioObject2D[]): boolean {
        const sprites = this.#sprites.spriteAssets;
        for (let i = 0; i < objects.length; i++) {
            if (sprites.byId(objects[i].spriteId)?.normalMap) return true;
        }
        return false;
    }

    #hasDirtyObject(world: ECSWorld, objects: readonly BrioObject2D[]): boolean {
        const flags = world.storage.dirtyFlags;
        for (let i = 0; i < objects.length; i++) {
            const id = objects[i].entityId;
            if (id < 0 || (flags[id] & DirtyFlag.RENDER) !== 0) return true;
        }
        return false;
    }

    #getStaticCache(
        layer: BrioLayer,
        camera: BrioCamera2D,
        vw: number,
        vh: number,
    ): StaticLayerCache {
        let perCamera = this.#staticCaches.get(layer);
        if (!perCamera) {
            perCamera = new Map();
            this.#staticCaches.set(layer, perCamera);
        }
        let cache = perCamera.get(camera);
        if (!cache) {
            const surface = BrioCompositor.#createSurface(vw, vh);
            cache = {
                surface,
                ctx: surface.getContext("2d") as Context2D | null,
                valid: false,
                x: 0,
                y: 0,
                scaleX: 1,
                scaleY: 1,
                rotation: 0,
                moves: 0,
                version: 0,
                width: 0,
                height: 0,
                scale: 1,
                pixelRatio: 1,
            };
            perCamera.set(camera, cache);
        }
        const pw = Math.max(1, Math.round(vw * this.#pixelRatio));
        const ph = Math.max(1, Math.round(vh * this.#pixelRatio));
        if (cache.surface.width !== pw || cache.surface.height !== ph) {
            cache.surface.width = pw;
            cache.surface.height = ph;
            cache.valid = false;
        }
        return cache;
    }

    static #createSurface(width: number, height: number): HTMLCanvasElement | OffscreenCanvas {
        if (typeof OffscreenCanvas !== "undefined") {
            return new OffscreenCanvas(width, height);
        }
        const canvas = document.createElement("canvas");
        canvas.width = width;
        canvas.height = height;
        return canvas;
    }

    #render3DPasses(
        ctx: Context2D,
        source: CompositorSource,
        width: number,
        height: number,
        order: number | undefined,
        targets: boolean = false,
    ): void {
        const backend = this.#backend3D;
        // A camera without objects still clears its viewport to its clear color
        if (!backend) return;
        let any = false;
        for (let c = 0; c < source.cameras3D.length; c++) {
            if (isDrawn(source.cameras3D[c], order, targets)) any = true;
        }
        if (!any) return;
        // World matrices of the source's bound 3D objects, parents first, read below without further checks (WP-08)
        const hierarchy = source.world.storage.hierarchy3D;
        const guests = this.#guests;
        hierarchy?.update();
        for (let g = 0; g < guests.length; g++) guests[g].world.storage.hierarchy3D?.update();
        try {
            this.#draw3DPasses(ctx, source, width, height, backend, order, targets);
        } finally {
            hierarchy?.close();
            for (let g = 0; g < guests.length; g++) guests[g].world.storage.hierarchy3D?.close();
        }
    }

    #draw3DPasses(
        ctx: Context2D,
        source: CompositorSource,
        width: number,
        height: number,
        backend: RenderBackend,
        order: number | undefined,
        targets: boolean,
    ): void {
        // A backend that draws on the 2D canvas itself comes after what another one has drawn
        if (this.#gpuFrame !== backend) this.#present();
        this.#gpuFrame = backend;
        const lights = this.#lightsOf(source);
        const crowded = ViewLights.isCrowded(lights);
        if (!crowded) this.#setLights(backend, lights);

        for (let c = 0; c < source.cameras3D.length; c++) {
            const camera = source.cameras3D[c];
            if (!isDrawn(camera, order, targets)) continue;
            this.#viewIndex = c % SEPARATE_VIEWS;
            const target = camera.renderTarget;
            if (target) {
                width = target.width;
                height = target.height;
            }
            const pixels = target ? undefined : camera.pixelCamera;
            if (pixels) {
                const vx = pixels.viewport.x * width;
                const vy = pixels.viewport.y * height;
                const vw = pixels.viewport.width * width;
                const vh = pixels.viewport.height * height;
                camera.matchPixels(
                    this.#resolveView(pixels, undefined, vx, vy, vw, vh, this.#gameScale),
                    vw,
                    vh,
                );
            }
            const views = camera.views;
            if (target || views.length === 0) {
                // Keeps the projection undistorted for any viewport shape (split-screen, minimaps)
                const viewport: BrioViewport = camera.viewport;
                const pixelH = viewport.height * height;
                if (pixelH > 0) {
                    const aspect = (viewport.width * width) / pixelH;
                    if (Math.abs(camera.aspect - aspect) > 1e-6) camera.aspect = aspect;
                }
                if (crowded) this.#setViewLights(backend, lights, camera, camera.frustumPlanes);
                this.#render3DPass(ctx, source, backend, camera, viewport, false);
                continue;
            }
            if (crowded) this.#setViewLights(backend, lights, camera, undefined);
            // One pass per external view (the eyes of a headset), each with its own matrices and viewport
            try {
                for (let v = 0; v < views.length; v++) {
                    const view = views[v];
                    camera.useView(view);
                    // The eyes share the camera target, so the light box, its casters and the shadow map are the
                    // same for every view: only the first renders the map
                    this.#render3DPass(ctx, source, backend, camera, view.viewport, v > 0);
                }
            } finally {
                camera.useView(undefined);
            }
        }
        // Drops the references so removed objects are not kept alive
        this.#submission.releaseReferences();
        this.#pass.viewProjection = NO_VIEW_PROJECTION;
        this.#pass.target = undefined;
        this.#boundsQueue.fill(undefined, 0, this.#boundsCount);
        this.#boundsCount = 0;
    }

    /**
     * Lights of a source: its own and those of its visible objects, or the default rig when it has none at all. A source
     * whose only lights belong to hidden objects is dark.
     */
    #lightsOf(source: CompositorSource): readonly BrioLight[] {
        const guests = this.#guests;
        const own = source.lights;
        const count = own ? own.length : 0;
        let attached = guests.length > 0;
        for (let i = 0; own && i < count && !attached; i++) attached = own[i].parent !== undefined;
        for (let i = 0; i < source.objects3D.length && !attached; i++) {
            attached = source.objects3D[i].hasLights;
        }
        if (!attached) return own && count > 0 ? own : this.#defaultLights;
        const lights = this.#sceneLights;
        this.#litSource = false;
        let size = this.#collectLights(source, 0);
        for (let g = 0; g < guests.length; g++) size = this.#collectLights(guests[g], size);
        if (!this.#litSource) return this.#defaultLights;
        if (lights.length > size) lights.length = size;
        return lights;
    }

    /** Writes the lights of `source` into `#sceneLights` from `size` on, and returns the new size. */
    #collectLights(source: CompositorSource, size: number): number {
        const lights = this.#sceneLights;
        const own = source.lights;
        const count = own ? own.length : 0;
        if (count > 0) this.#litSource = true;
        // A light of an object counts through its object only
        for (let i = 0; own && i < count; i++) if (!own[i].parent) lights[size++] = own[i];
        for (let i = 0; i < source.objects3D.length; i++) {
            const object = source.objects3D[i];
            if (object.hasLights) this.#litSource = true;
            if (!object.parent) size = object.collectLights(lights, size);
        }
        return size;
    }

    #setLights(backend: RenderBackend, lights: readonly BrioLight[]): void {
        this.#lightEnvironment.shadowScale = this.shadowScale;
        const environment = buildLightingEnvironment(lights, this.#lightEnvironment);
        backend.setLights?.(environment);
        this.#lightPicker.begin(environment);
    }

    /** Lights of one camera, for a source with more point and spot lights than a pass holds. */
    #setViewLights(
        backend: RenderBackend,
        lights: readonly BrioLight[],
        camera: BrioCamera3D,
        planes: Float64Array | undefined,
    ): void {
        const view = this.#viewLights;
        this.#setLights(backend, view.choose(lights, planes, camera.eyePosition));
        if (view.dropped === 0 || this.#warnedLights) return;
        this.#warnedLights = true;
        BrioConsole.report(
            "warn",
            `BrioCompositor: ${view.dropped + MAX_PUNCTUAL_LIGHTS} point and spot lights reach the view of camera '${camera.name}', and a pass takes ${MAX_PUNCTUAL_LIGHTS}: the weakest at the camera are left out. Give lights a range so they stop reaching distant views.`,
        );
    }

    /** Renders the objects of `source` seen by `camera` (its current matrices) into `viewport`. */
    #render3DPass(
        ctx: Context2D,
        source: CompositorSource,
        backend: RenderBackend,
        camera: BrioCamera3D,
        viewport: ViewportRect,
        reuseShadowMap: boolean,
    ): void {
        this.#stats.passes3D++;
        const viewProj = camera.viewProjectionMatrix;
        const pass = this.#pass;
        pass.target = camera.renderTarget;
        pass.viewport = viewport;
        pass.clearColor = camera.clearColor;
        pass.keepColor =
            !camera.clearColor &&
            !camera.sky?.isLoaded &&
            (camera.layerOrder !== undefined || camera.pixelCamera !== undefined);
        pass.viewProjection = viewProj;
        const scale = camera.renderTarget ? 1 : this.#renderScaleOf(backend, camera);
        pass.renderScale = scale;
        pass.upscale = camera.upscale ?? this.upscale;
        pass.effects = this.#effectsOf(backend, camera);
        if (scale < this.#stats.renderScale3D) this.#stats.renderScale3D = scale;
        // Reuse only where the backend keeps the map: otherwise this view needs its own shadow-only casters
        const reuse = reuseShadowMap && backend.capabilities.shadowMapReuse;
        this.#passParameters(camera, backend.capabilities.gpu).reuseShadowMap = reuse;
        backend.beginPass(pass);

        const submission = this.#submission;
        submission.reset();
        this.#boundsCount = 0;
        this.#flatCount = 0;
        this.#flatEmitterCount = 0;
        this.#prepareShadowCulling(backend, camera, reuse);
        const eye = this.#eye;
        const position = camera.eyePosition;
        const projection = camera.projectionMatrix;
        eye[0] = position.x;
        eye[1] = position.y;
        eye[2] = position.z;
        eye[3] = projection[5];
        eye[4] = projection[15];
        this.#renderObjects3D(source, camera);
        for (let g = 0; g < this.#guests.length; g++)
            this.#renderObjects3D(this.#guests[g], camera);
        for (let i = 0; i < this.#prepared.length; i++)
            this.#renderObject3D(this.#prepared[i], camera);
        backend.submit(submission);
        backend.endPass();
        const stats = backend.stats;
        this.#stats.drawCalls3D += stats.drawCalls;
        this.#stats.triangles3D += stats.triangles;
        this.#stats.instances3D += stats.instances ?? 0;
        this.#stats.instancedDraws3D += stats.instancedDraws ?? 0;
        if (this.#flatCount > 0) this.#drawFlatSprites(ctx, viewport, viewProj);
        if (this.#flatEmitterCount > 0) this.#drawFlatEmitters(ctx, viewport, viewProj);
        if (this.#boundsCount > 0 && !camera.renderTarget) {
            // The outlines go above this pass, so it reaches the canvas first
            this.#present();
            this.#gpuFrame = backend;
            this.#drawBounds3D(ctx, viewport, viewProj);
        }
    }

    #renderObjects3D(source: CompositorSource, camera: BrioCamera3D): void {
        this.#sectors =
            !this.#preparing && source.sectors?.beginPass(camera) ? source.sectors : undefined;
        for (let i = 0; i < source.objects3D.length; i++) {
            const obj = source.objects3D[i];
            if (!obj.parent) this.#renderObject3D(obj, camera);
        }
        this.#sectors = undefined;
    }

    /**
     * Outlines the local box of every object queued in the pass (`showBounds3D`) on top of the composited 3D image.
     * Edges with an end behind the camera are skipped rather than clipped.
     */
    #drawBounds3D(ctx: Context2D, viewport: ViewportRect, viewProj: Mat4): void {
        const canvasWidth = ctx.canvas.width;
        const canvasHeight = ctx.canvas.height;
        const px = Math.round(viewport.x * canvasWidth);
        const py = Math.round(viewport.y * canvasHeight);
        const pw = Math.round(viewport.width * canvasWidth);
        const ph = Math.round(viewport.height * canvasHeight);
        if (pw <= 0 || ph <= 0) return;
        const corners = this.#boxCorners;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(px, py, pw, ph);
        ctx.clip();
        ctx.globalAlpha = 1;
        ctx.strokeStyle = "#fbbf24";
        ctx.lineWidth = Math.max(1, this.#pixelRatio);
        ctx.beginPath();
        for (let q = 0; q < this.#boundsCount; q++) {
            const obj = this.#boundsQueue[q];
            if (!obj) continue;
            const mesh = this.#meshes.byId(obj.meshId);
            const bounds = mesh ? this.#boundsOf(obj, mesh) : undefined;
            if (!bounds || bounds.radius < 0) continue;
            const w = obj.transform.frameWorldMatrix;
            for (let c = 0; c < 8; c++) {
                const lx = c & 1 ? bounds.maxX : bounds.minX;
                const ly = c & 2 ? bounds.maxY : bounds.minY;
                const lz = c & 4 ? bounds.maxZ : bounds.minZ;
                const wx = w[0] * lx + w[4] * ly + w[8] * lz + w[12];
                const wy = w[1] * lx + w[5] * ly + w[9] * lz + w[13];
                const wz = w[2] * lx + w[6] * ly + w[10] * lz + w[14];
                const cx = viewProj[0] * wx + viewProj[4] * wy + viewProj[8] * wz + viewProj[12];
                const cy = viewProj[1] * wx + viewProj[5] * wy + viewProj[9] * wz + viewProj[13];
                const cw = viewProj[3] * wx + viewProj[7] * wy + viewProj[11] * wz + viewProj[15];
                corners[c * 3] = px + (cx / cw + 1) * 0.5 * pw;
                corners[c * 3 + 1] = py + (1 - cy / cw) * 0.5 * ph;
                corners[c * 3 + 2] = cw;
            }
            for (let e = 0; e < BOX_EDGES.length; e += 2) {
                const a = BOX_EDGES[e] * 3;
                const b = BOX_EDGES[e + 1] * 3;
                if (corners[a + 2] <= 1e-6 || corners[b + 2] <= 1e-6) continue;
                ctx.moveTo(corners[a], corners[a + 1]);
                ctx.lineTo(corners[b], corners[b + 1]);
            }
        }
        ctx.stroke();
        ctx.restore();
    }

    #renderObject3D(
        obj: BrioObject3D,
        camera: BrioCamera3D,
        parentOpacity: number = 1,
        parentLayers: number = 1,
        parentHidden: boolean = false,
    ): void {
        if (!obj.transform.visibility && !this.#preparing) return;
        // Opacity multiplies down the hierarchy, so fading a model fades its parts (D-06)
        let opacity = parentOpacity * obj.transform.opacity;
        if (opacity <= 0) {
            if (!this.#preparing) return;
            opacity = 1;
        }
        const instanced = obj instanceof BrioInstancedMesh;
        // Parts may be on layers and in sectors of their own, so an object left out does not take them with it
        const layers = obj.renderLayers === 0 ? parentLayers : obj.renderLayers;
        const sectors = this.#sectors;
        const hidden =
            sectors !== undefined && obj.sector !== ""
                ? sectors.isHidden(obj.sector)
                : parentHidden;
        this.#cullLimit[0] = 0;
        const limited = (obj.cullDistance > 0 || this.#hasLayerLimits) && !this.#preparing;
        if (limited && !hidden && this.#isTooFar(obj, layers, instanced)) {
            this.#stats.objects3DTooFar++;
            return;
        }
        if (hidden) {
            if (obj.mesh) this.#stats.objects3DHiddenBySector++;
        } else if ((layers & camera.cullingMask) === 0) {
            if (obj.mesh) this.#stats.objects3DMasked++;
        } else if (obj instanceof BrioSprite3D) {
            this.#renderSprite3D(obj, opacity, camera);
        } else if (obj.mesh) {
            const full = this.#meshes.byId(obj.meshId);
            const world = obj.transform.frameWorldMatrix;
            const mesh =
                full && obj.lod && !instanced ? this.#levelMesh(obj, obj.lod, full, world) : full;
            if (mesh) {
                const drawn = instanced ? mesh : (obj.morphState?.apply(mesh) ?? mesh);
                if (instanced) {
                    this.#renderInstanced(obj, mesh, world, opacity, camera);
                } else if (this.#isMeshVisible(obj, full ?? mesh, world, camera)) {
                    if (obj.lod) this.#stats.lodLevels[obj.lodLevel]++;
                    // The debug box outlines the mesh at the object
                    if (this.#debug?.showBounds3D) this.#boundsQueue[this.#boundsCount++] = obj;
                    const picker = this.#lightPicker;
                    // The visibility test left the bounding sphere there
                    if (picker.active) picker.pick(this.#sphere);
                    if (obj instanceof BrioSkinnedMesh) {
                        this.#measure();
                        obj.pose.reportSize(this.#screenSize, this.#frame);
                    }
                    this.#submission.add(
                        drawn,
                        this.#drawMaterial(obj),
                        world,
                        opacity,
                        (obj.castShadow ? SHADOW_CAST : 0) |
                            (obj.receiveShadow ? SHADOW_RECEIVE : 0),
                        false,
                        undefined,
                        skinOf(obj, mesh),
                        picker.low,
                        picker.high,
                    );
                    if (obj.castShadow && this.#shadowCulling) this.#submission.bound(this.#sphere);
                    this.#stats.objects3DDrawn++;
                } else {
                    this.#stats.objects3DCulled++;
                    // A caster outside the view can still throw its shadow into it
                    if (obj.castShadow && this.#shadowCulling) {
                        this.#queueShadowCaster(obj, mesh, drawn, world, opacity);
                    }
                }
            }
        } else {
            const drawn = obj.selfDrawn;
            if (drawn) this.#renderParticles(drawn, opacity, camera);
        }
        const children = obj.children;
        for (let i = 0; i < children.length; i++) {
            this.#renderObject3D(children[i], camera, opacity, layers, hidden);
        }
    }

    /** Submits the particles of an emitter: one instanced draw, which the shader turns toward the camera. */
    #renderParticles(emitter: SelfDrawn3D, opacity: number, camera: BrioCamera3D): void {
        const sprite = emitter.prepare(this.#spriteAssets);
        if (!sprite) return;
        if (!this.#inView(camera.frustumPlanes, emitter.sphere, 0)) {
            this.#stats.objects3DCulled++;
            return;
        }
        this.#stats.objects3DDrawn++;
        if (this.#backend3D?.capabilities.textures === false) {
            const flat = (this.#flatEmitters[this.#flatEmitterCount++] ??= {
                emitter,
                opacity,
            });
            flat.emitter = emitter;
            flat.opacity = opacity;
            return;
        }
        this.#submission.add(
            this.#spriteQuads.unitQuad,
            this.#spriteQuads.particleMaterialOf(sprite, emitter.filter),
            emitter.center,
            opacity,
            0,
            false,
            emitter.particles,
        );
    }

    /** Draws the emitters of a pass on the 2D canvas, over its objects and sprites. */
    #drawFlatEmitters(ctx: Context2D, viewport: ViewportRect, viewProj: Mat4): void {
        const count = this.#flatEmitterCount;
        this.#flatEmitterCount = 0;
        const gpuFrame = this.#gpuFrame;
        this.#present();
        this.#gpuFrame = gpuFrame;
        const area = this.#flatCorners;
        area[0] = viewport.x * ctx.canvas.width;
        area[1] = viewport.y * ctx.canvas.height;
        area[2] = viewport.width * ctx.canvas.width;
        area[3] = viewport.height * ctx.canvas.height;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(area[0], area[1], area[2], area[3]);
        ctx.clip();
        for (let i = 0; i < count; i++) {
            const flat = this.#flatEmitters[i];
            flat.emitter?.drawOn(ctx, area, viewProj, flat.opacity, this.#spriteAssets);
            flat.emitter = undefined;
        }
        ctx.restore();
    }

    /**
     * Submits a sprite of the 3D world as a quad placed for this camera. Its image may still be loading: then it is
     * left out. Shadow maps ignore transparency, so a sprite casts none.
     */
    #renderSprite3D(obj: BrioSprite3D, opacity: number, camera: BrioCamera3D): void {
        const sprite = this.#spriteAssets.byId(obj.spriteId);
        const quad = sprite && this.#spriteQuads.quadOf(sprite);
        if (!sprite || !quad) return;
        placeSprite(obj, quad, obj.transform.frameWorldMatrix, camera.viewMatrix);
        const world = obj.quadMatrix;
        if (!this.#isMeshVisible(obj, quad.mesh, world, camera)) {
            this.#stats.objects3DCulled++;
            return;
        }
        this.#stats.objects3DDrawn++;
        if (this.#backend3D?.capabilities.textures === false) {
            const flat = (this.#flatSprites[this.#flatCount++] ??= {
                sprite,
                matrix: world,
                opacity,
                depth: 0.5,
            });
            const v = camera.viewMatrix;
            flat.sprite = sprite;
            flat.matrix = world;
            flat.opacity = opacity;
            flat.depth = -(v[2] * world[12] + v[6] * world[13] + v[10] * world[14] + v[14]);
            return;
        }
        const picker = this.#lightPicker;
        if (picker.active && obj.lit) picker.pick(this.#sphere);
        this.#submission.add(
            quad.mesh,
            this.#debug?.wireframe3D
                ? this.#drawMaterial(obj)
                : this.#spriteQuads.materialOf(sprite, obj),
            world,
            opacity,
            obj.receiveShadow ? SHADOW_RECEIVE : 0,
            false,
            undefined,
            undefined,
            picker.low,
            picker.high,
        );
    }

    /**
     * Draws the sprites of a pass on the 2D canvas, farthest first, for a backend that cannot draw images (Canvas2D).
     * They go over the 3D objects of the pass, because it has no depth buffer. A quad seen at an angle is drawn as a
     * parallelogram, without perspective.
     */
    #drawFlatSprites(ctx: Context2D, viewport: ViewportRect, viewProj: Mat4): void {
        const count = this.#flatCount;
        this.#flatCount = 0;
        if (!this.#warnedFlat) {
            this.#warnedFlat = true;
            BrioConsole.report(
                "warn",
                "BrioCompositor: the 2D canvas backend draws every BrioSprite3D over the 3D objects, without depth or lighting.",
            );
        }
        const gpuFrame = this.#gpuFrame;
        this.#present();
        this.#gpuFrame = gpuFrame;
        sortInPlace(this.#flatSprites, count, compareFlatDepth, this.#flatScratch);
        const width = ctx.canvas.width;
        const height = ctx.canvas.height;
        const px = viewport.x * width;
        const py = viewport.y * height;
        const pw = viewport.width * width;
        const ph = viewport.height * height;
        const m = this.#flatCorners;
        ctx.save();
        ctx.setTransform(1, 0, 0, 1, 0, 0);
        ctx.beginPath();
        ctx.rect(px, py, pw, ph);
        ctx.clip();
        for (let i = 0; i < count; i++) {
            const flat = this.#flatSprites[i];
            const sprite = flat.sprite;
            flat.sprite = undefined;
            if (!sprite) continue;
            const w = flat.matrix;
            // Top left, top right and bottom left corners in canvas pixels
            let visible = true;
            for (let c = 0; c < 3; c++) {
                const lx = c === 1 ? 0.5 : -0.5;
                const ly = c === 2 ? -0.5 : 0.5;
                const x = w[0] * lx + w[4] * ly + w[12];
                const y = w[1] * lx + w[5] * ly + w[13];
                const z = w[2] * lx + w[6] * ly + w[14];
                const cw = viewProj[3] * x + viewProj[7] * y + viewProj[11] * z + viewProj[15];
                if (!(cw > 1e-6)) visible = false;
                const cx = viewProj[0] * x + viewProj[4] * y + viewProj[8] * z + viewProj[12];
                const cy = viewProj[1] * x + viewProj[5] * y + viewProj[9] * z + viewProj[13];
                m[c * 2] = px + (cx / cw + 1) * 0.5 * pw;
                m[c * 2 + 1] = py + (1 - cy / cw) * 0.5 * ph;
            }
            if (!visible) continue;
            const image = sprite.element;
            const region = sprite.sourceRect;
            ctx.globalAlpha = Math.min(1, flat.opacity);
            ctx.setTransform(m[2] - m[0], m[3] - m[1], m[4] - m[0], m[5] - m[1], m[0], m[1]);
            ctx.drawImage(
                image,
                region?.x ?? 0,
                region?.y ?? 0,
                region?.width ?? image.naturalWidth,
                region?.height ?? image.naturalHeight,
                0,
                0,
                1,
                1,
            );
        }
        ctx.restore();
    }

    /**
     * Sets the default `cullDistance` of each render layer.
     *
     * @param distances Distances by layer number; a missing entry, or one that is not positive, sets no limit
     */
    public setLayerCullDistances(distances: readonly number[] | undefined): void {
        this.#hasLayerLimits = distances !== undefined && distances.length > 0;
        if (!distances) return;
        for (let i = 0; i < 32; i++) {
            const distance = i < distances.length ? distances[i] : 0;
            this.#layerLimits[i] = distance > 0 ? distance : 0;
        }
    }

    /**
     * Writes into `#cullLimit` the distance past which `obj` is not drawn: its own `cullDistance`, or the default of
     * its highest layer. Parts that take the layers of their parent stay with it instead of vanishing one by one.
     * One read and no loop: with more code here, V8 allocates a number for each object (checked by the `levels3d`
     * scenario of `e2e/heap.spec.ts`).
     */
    #findCullLimit(obj: BrioObject3D, layers: number): void {
        if (obj.cullDistance > 0) this.#cullLimit[0] = obj.cullDistance;
        else if (obj.renderLayers !== 0 || !obj.parent) {
            this.#cullLimit[0] = this.#layerLimits[31 - Math.clz32(layers)];
        }
    }

    /** Finds the `#cullLimit` of `obj`, and whether its position is past it; instanced meshes test their cells. */
    #isTooFar(obj: BrioObject3D, layers: number, instanced: boolean): boolean {
        this.#findCullLimit(obj, layers);
        const limit = this.#cullLimit[0];
        if (instanced || !(limit > 0)) return false;
        const world = obj.transform.frameWorldMatrix;
        const eye = this.#eye;
        const dx = world[12] - eye[0];
        const dy = world[13] - eye[1];
        const dz = world[14] - eye[2];
        return dx * dx + dy * dy + dz * dz > limit * limit;
    }

    /**
     * Writes into `#screenSize` how much of the viewport height the sphere in `#sphere` covers.
     */
    #measure(): void {
        const eye = this.#eye;
        const c = this.#sphere;
        let size = c[3] * Math.abs(eye[3]) * this.lodBias;
        // The last element of an orthographic projection is 1: size does not depend on distance
        if (eye[4] === 0) {
            const dx = c[0] - eye[0];
            const dy = c[1] - eye[1];
            const dz = c[2] - eye[2];
            // From inside the sphere the object fills the view
            size /= Math.max(1e-6, Math.sqrt(dx * dx + dy * dy + dz * dz));
        }
        this.#screenSize[0] = size;
    }

    /** Level for the size in `#screenSize`, within the settings; `lod.levels.length` when too small to draw. */
    #levelOf(lod: BrioLOD, current: number): number {
        const count = lod.levels.length;
        const finest = Math.min(count - 1, Math.max(0, this.lodMaxLevel));
        if (!this.lodEnabled) return finest;
        return Math.max(finest, lod.select(this.#screenSize, 0, current));
    }

    /**
     * Mesh of `obj` at its size on screen (`full` for a level whose mesh is not registered), or `undefined` when it is
     * too small to draw.
     */
    #levelMesh(obj: BrioObject3D, lod: BrioLOD, full: BrioMesh, world: Mat4): BrioMesh | undefined {
        if (!this.#worldSphere(this.#boundsOf(obj, full), world)) return full;
        this.#measure();
        const shift = this.#viewIndex * 4;
        const level = this.#levelOf(lod, ((obj.lodMemory >>> shift) & 15) - 1);
        obj.lodMemory = (obj.lodMemory & ~(15 << shift)) | ((level + 1) << shift);
        obj.lodLevel = level;
        if (level >= lod.levels.length) {
            this.#stats.objects3DTooFar++;
            return undefined;
        }
        return this.#meshOf(lod, level) ?? full;
    }

    #meshOf(lod: BrioLOD, level: number): BrioMesh | undefined {
        return this.#meshes.byId(BrioAssetIdTable.shared.idOf(lod.levels[level].mesh));
    }

    /** Material an object is drawn with: of its level of detail, its own, or the debug wireframe material. */
    #drawMaterial(obj: BrioObject3D, level: number = obj.lodLevel): BrioMaterial {
        if (this.#debug?.wireframe3D) {
            return (this.#wireframeMaterial ??= new BrioMaterial("mat_brio_debug_wireframe", {
                color: "#7dd3fc",
                shading: "unlit",
                wireframe: true,
                doubleSided: true,
            }));
        }
        const own = obj.lod?.levels[level]?.material;
        const id = own === undefined ? obj.materialId : BrioAssetIdTable.shared.idOf(own);
        return this.#materials.byId(id) ?? this.#defaultMaterial;
    }

    /**
     * Culls an instanced mesh cell by cell (R-08 slice 4). Cells in view are packed into its instance data and drawn
     * (and cast); cells out of view whose sphere reaches the shadow light's box are packed into its second instance
     * data and only cast. A set with no cell in view casts its shadow cells from the first one. Packing happens only
     * when the choice of cells changes, so a still camera uploads nothing.
     */
    #renderInstanced(
        obj: BrioInstancedMesh,
        mesh: BrioMesh,
        world: Mat4,
        opacity: number,
        camera: BrioCamera3D,
    ): void {
        obj.useView(this.#viewIndex);
        obj.updateInstances(world, this.#localBounds(mesh));
        const cells = obj.cellCount;
        // Nothing to draw or cast
        if (cells === 0) return;
        const lod = obj.lod;
        const material = this.#drawMaterial(obj, 0);
        // Transparent and wireframe items never cast, as in the backends
        const casts =
            obj.castShadow &&
            this.#shadowCulling &&
            !material.wireframe &&
            material.opacity * opacity >= 1;
        const flags = obj.cellFlags;
        const cellSpheres = obj.cellBounds;
        const planes = camera.frustumPlanes;
        const choose = lod !== undefined || this.#cullLimit[0] > 0;
        let inView = 0;
        let shadowOnly = 0;
        // The sphere around the whole set first: a set entirely out of view and out of the shadow box skips its cells
        const whole = this.#sphere;
        whole[0] = obj.boundsX;
        whole[1] = obj.boundsY;
        whole[2] = obj.boundsZ;
        whole[3] = obj.boundsRadius;
        if (!this.#inView(planes, whole, 0) && !(casts && this.#reachesShadows(whole, 0))) {
            flags.fill(0, 0, cells);
        } else {
            for (let k = 0; k < cells; k++) {
                if (choose && !this.#chooseCell(obj, lod, k)) {
                    flags[k] = 0;
                    this.#stats.objects3DTooFar++;
                } else if (this.#inView(planes, cellSpheres, k * 4)) {
                    flags[k] = CELL_IN_VIEW;
                    inView++;
                } else if (casts && this.#reachesShadows(cellSpheres, k * 4)) {
                    flags[k] = CELL_SHADOW;
                    shadowOnly++;
                } else {
                    flags[k] = 0;
                }
            }
        }
        const picker = this.#lightPicker;
        // One choice for the whole set: its instances are drawn together
        if (picker.active && inView > 0) picker.pick(whole);
        if (lod) {
            this.#drawInstancedLevels(obj, lod, mesh, world, opacity, inView, shadowOnly);
        } else if (inView > 0) {
            this.#submission.add(
                mesh,
                material,
                world,
                opacity,
                (obj.castShadow ? SHADOW_CAST : 0) | (obj.receiveShadow ? SHADOW_RECEIVE : 0),
                false,
                obj.selectInstances(CELL_IN_VIEW),
                undefined,
                picker.low,
                picker.high,
            );
            if (casts) this.#submission.bound(whole);
            this.#stats.objects3DDrawn++;
            if (shadowOnly > 0) {
                this.#submission.add(
                    mesh,
                    material,
                    world,
                    1,
                    SHADOW_CAST,
                    true,
                    obj.selectShadowInstances(CELL_SHADOW),
                );
                if (casts) this.#submission.bound(whole);
                this.#stats.objects3DShadowOnly++;
            }
        } else {
            this.#stats.objects3DCulled++;
            if (shadowOnly > 0) {
                this.#submission.add(
                    mesh,
                    material,
                    world,
                    1,
                    SHADOW_CAST,
                    true,
                    obj.selectInstances(CELL_SHADOW),
                );
                if (casts) this.#submission.bound(whole);
                this.#stats.objects3DShadowOnly++;
            }
        }
    }

    /**
     * Whether cell `k` is within `#cullLimit` and large enough to draw; writes its level of detail,
     * chosen from its largest instance at the distance of the nearest one.
     */
    #chooseCell(obj: BrioInstancedMesh, lod: BrioLOD | undefined, k: number): boolean {
        const spheres = obj.cellBounds;
        const reach = spheres[k * 4 + 3];
        if (reach < 0) return true;
        const eye = this.#eye;
        const dx = spheres[k * 4] - eye[0];
        const dy = spheres[k * 4 + 1] - eye[1];
        const dz = spheres[k * 4 + 2] - eye[2];
        const distance = Math.sqrt(dx * dx + dy * dy + dz * dz);
        const limit = this.#cullLimit[0];
        if (limit > 0 && distance - reach > limit) return false;
        if (!lod) return true;
        const radius = obj.cellRadius[k];
        let size = radius * Math.abs(eye[3]) * this.lodBias;
        if (eye[4] === 0) size /= Math.max(1e-6, radius, distance - reach + radius);
        this.#screenSize[0] = size;
        const levels = obj.cellLevels;
        const level = this.#levelOf(lod, levels[k]);
        levels[k] = level;
        return level < lod.levels.length;
    }

    /**
     * Submits the cells of an instanced mesh by level of detail, one draw per level in use. Cells that only cast use
     * the most detailed level among them, in one draw.
     */
    #drawInstancedLevels(
        obj: BrioInstancedMesh,
        lod: BrioLOD,
        full: BrioMesh,
        world: Mat4,
        opacity: number,
        inView: number,
        shadowOnly: number,
    ): void {
        const flags = obj.cellFlags;
        const levels = obj.cellLevels;
        const stats = this.#stats;
        let used = 0;
        let finest = lod.levels.length - 1;
        for (let k = 0; k < obj.cellCount; k++) {
            const level = Math.max(0, levels[k]);
            if (flags[k] === CELL_IN_VIEW) {
                used |= 1 << level;
                stats.lodLevels[level]++;
            } else if (flags[k] === CELL_SHADOW && level < finest) {
                finest = level;
            }
        }
        if (inView > 0) stats.objects3DDrawn++;
        else stats.objects3DCulled++;
        const receive = obj.receiveShadow ? SHADOW_RECEIVE : 0;
        for (let level = 0; level < lod.levels.length; level++) {
            if ((used & (1 << level)) === 0) continue;
            this.#submission.add(
                this.#meshOf(lod, level) ?? full,
                this.#drawMaterial(obj, level),
                world,
                opacity,
                (obj.castShadow ? SHADOW_CAST : 0) | receive,
                false,
                obj.selectLevel(level),
                undefined,
                this.#lightPicker.low,
                this.#lightPicker.high,
            );
        }
        if (shadowOnly === 0) return;
        this.#submission.add(
            this.#meshOf(lod, finest) ?? full,
            this.#drawMaterial(obj, finest),
            world,
            1,
            SHADOW_CAST,
            true,
            obj.selectShadowInstances(CELL_SHADOW),
        );
        stats.objects3DShadowOnly++;
    }

    /** Fills the reused pass parameters from `camera` (position, tone mapping, exposure, fog). */
    #passParameters(camera: BrioCamera3D, gpu: boolean): RenderPassParameters {
        const p = this.#passParams;
        const position = camera.eyePosition;
        p.cameraX = position.x;
        p.cameraY = position.y;
        p.cameraZ = position.z;
        const target = camera.target;
        p.targetX = target.x;
        p.targetY = target.y;
        p.targetZ = target.z;
        p.time = this.time;
        p.toneMapping = camera.toneMapping;
        p.exposure = camera.exposure;
        const fog = camera.fog;
        if (fog) {
            p.fogMode = fog.mode === "linear" ? 1 : fog.mode === "exponential" ? 2 : 3;
            p.fogColor = fog.color ?? camera.clearColor ?? "#c8d2dc";
            p.fogNear = fog.near ?? 10;
            p.fogFar = fog.far ?? 50;
            p.fogDensity = fog.density ?? 0.04;
        } else {
            p.fogMode = 0;
        }
        p.environment = camera.environment;
        p.environmentIntensity = camera.environmentIntensity;
        p.sky = camera.sky;
        if (camera.sky && !gpu && !this.#warnedSky) {
            this.#warnedSky = true;
            BrioConsole.report(
                "warn",
                "BrioCompositor: this backend draws no sky and no reflections of an environment; they need WebGPU or WebGL2.",
            );
        }
        return p;
    }

    /**
     * Sets up the shadow caster test of the pass: on when the backend renders shadows and a light casts them. The box of a
     * directional light mirrors the one of `ShadowAtlas`: `size` half-width around the camera target, `distance` deep along
     * the light. Its center snaps to whole texels in light space, and receivers sample a 3x3 kernel, so the reach gets a
     * margin of two texels. With cascades it holds what the camera sees up to their range.
     */
    #prepareShadowCulling(backend: RenderBackend, camera: BrioCamera3D, reuse: boolean): void {
        const environment = this.#lightEnvironment;
        // A pass that reuses the previous view's shadow map needs no shadow-only casters
        this.#shadowCulling =
            !reuse &&
            backend.capabilities.shadows &&
            (environment.shadowLight >= 0 || environment.punctualShadowCount > 0) &&
            this.#debug?.wireframe3D !== true;
        if (!this.#shadowCulling || environment.shadowLight < 0) return;
        const settings = environment.shadowSettings;
        if (settings[6] > 1) {
            // The corners of the view are farther than its middle
            const projection = camera.projectionMatrix;
            const wide = 1 / projection[0];
            const high = 1 / projection[5];
            const corner =
                projection[15] === 0
                    ? settings[7] * Math.sqrt(1 + wide * wide + high * high)
                    : Math.sqrt(settings[7] * settings[7] + wide * wide + high * high);
            this.#shadowHalfDepth = settings[1] * 0.5 + corner;
            this.#shadowReach = corner;
            const eye = camera.eyePosition;
            this.#shadowCenter.x = eye.x;
            this.#shadowCenter.y = eye.y;
            this.#shadowCenter.z = eye.z;
            return;
        }
        const size = settings[0];
        const texel = (size * 2) / Math.max(1, settings[2]);
        this.#shadowHalfDepth = settings[1] * 0.5;
        this.#shadowReach = size * Math.SQRT2 + texel * 2;
        const target = camera.target;
        this.#shadowCenter.x = target.x;
        this.#shadowCenter.y = target.y;
        this.#shadowCenter.z = target.z;
    }

    /**
     * Whether the sphere `(x, y, z, radius)` at `spheres[o]` is in front of all six frustum `planes` (a negative
     * radius is never culled). Spheres travel in arrays: fractional numbers passed as arguments to a call that is not
     * inlined are boxed, one allocation each per cell and frame.
     */
    static #sphereInView(planes: Float64Array, spheres: Float64Array, o: number): boolean {
        const r = spheres[o + 3];
        if (r < 0) return true;
        const x = spheres[o];
        const y = spheres[o + 1];
        const z = spheres[o + 2];
        for (let i = 0; i < 24; i += 4) {
            if (planes[i] * x + planes[i + 1] * y + planes[i + 2] * z + planes[i + 3] < -r) {
                return false;
            }
        }
        return true;
    }

    /** Queues a culled caster for the shadow map when its bounding sphere reaches the shadow light's box. */
    #queueShadowCaster(
        obj: BrioObject3D,
        mesh: BrioMesh,
        drawn: BrioMesh,
        world: Mat4,
        opacity: number,
    ): void {
        const material = this.#materials.byId(obj.materialId) ?? this.#defaultMaterial;
        // Transparent and wireframe items never cast, as in the visible path
        if (material.wireframe || material.opacity * opacity < 1) return;
        if (!this.#worldSphere(this.#boundsOf(obj, mesh), world)) return;
        if (!this.#reachesShadows(this.#sphere, 0)) return;
        const skin = skinOf(obj, mesh);
        this.#submission.add(drawn, material, world, 1, SHADOW_CAST, true, undefined, skin);
        this.#submission.bound(this.#sphere);
        this.#stats.objects3DShadowOnly++;
    }

    /** Whether the sphere `(x, y, z, radius)` at `spheres[o]` may cast a shadow that a map of the pass holds. */
    #reachesShadows(spheres: Float64Array, o: number): boolean {
        const environment = this.#lightEnvironment;
        if (environment.shadowLight >= 0 && this.#reachesShadowBox(spheres, o)) return true;
        const casting = environment.punctualShadows;
        const positions = environment.punctualPositions;
        for (let i = 0; i < environment.punctualShadowCount; i++) {
            const at = casting[i * PUNCTUAL_SHADOW_FLOATS] * 4;
            const x = spheres[o] - positions[at];
            const y = spheres[o + 1] - positions[at + 1];
            const z = spheres[o + 2] - positions[at + 2];
            const reach = casting[i * PUNCTUAL_SHADOW_FLOATS + 1] + spheres[o + 3];
            if (x * x + y * y + z * z <= reach * reach) return true;
        }
        return false;
    }

    /**
     * Whether the sphere `(x, y, z, radius)` at `spheres[o]` reaches the shadow light's box. The test bounds the box
     * by a cylinder around the light axis (exact along the light, slightly generous across it).
     */
    #reachesShadowBox(spheres: Float64Array, o: number): boolean {
        const radius = spheres[o + 3];
        const center = this.#shadowCenter;
        const d = this.#lightEnvironment.shadowDirection;
        const vx = spheres[o] - center.x;
        const vy = spheres[o + 1] - center.y;
        const vz = spheres[o + 2] - center.z;
        const along = vx * d[0] + vy * d[1] + vz * d[2];
        if (Math.abs(along) > this.#shadowHalfDepth + radius) return false;
        const across = this.#shadowReach + radius;
        return vx * vx + vy * vy + vz * vz - along * along <= across * across;
    }

    /** Tests the world-space bounding sphere of `mesh` (placed by `world`) against the camera frustum. */
    #isMeshVisible(obj: BrioObject3D, mesh: BrioMesh, world: Mat4, camera: BrioCamera3D): boolean {
        if (!this.#worldSphere(this.#boundsOf(obj, mesh), world)) {
            this.#sphere[3] = -1;
            return true;
        }
        return this.#inView(camera.frustumPlanes, this.#sphere, 0);
    }

    /** Whether the sphere at `at` counts as seen: inside the frustum, or in a frame of `prepareFrame()`. */
    #inView(planes: Float64Array, spheres: Float64Array, at: number): boolean {
        return this.#preparing || BrioCompositor.#sphereInView(planes, spheres, at);
    }

    /**
     * Writes the world-space bounding sphere `bounds` (placed by `world`) into `#sphere`.
     * Returns `false` for meshes without vertices, which are never culled.
     */
    #worldSphere(bounds: Readonly<MeshBounds>, world: Mat4): boolean {
        if (bounds.radius < 0) return false;
        const c = this.#sphere;
        c[0] = world[0] * bounds.x + world[4] * bounds.y + world[8] * bounds.z + world[12];
        c[1] = world[1] * bounds.x + world[5] * bounds.y + world[9] * bounds.z + world[13];
        c[2] = world[2] * bounds.x + world[6] * bounds.y + world[10] * bounds.z + world[14];
        // Stretch of the sphere: the largest column length when the columns are orthogonal (rotation and scale),
        // else the Frobenius norm, an upper bound under shear (a non-uniformly scaled parent over a rotated child)
        const sx = world[0] * world[0] + world[1] * world[1] + world[2] * world[2];
        const sy = world[4] * world[4] + world[5] * world[5] + world[6] * world[6];
        const sz = world[8] * world[8] + world[9] * world[9] + world[10] * world[10];
        const dxy = world[0] * world[4] + world[1] * world[5] + world[2] * world[6];
        const dxz = world[0] * world[8] + world[1] * world[9] + world[2] * world[10];
        const dyz = world[4] * world[8] + world[5] * world[9] + world[6] * world[10];
        const sum = sx + sy + sz;
        const tolerance = 1e-6 * sum * sum;
        const orthogonal =
            dxy * dxy <= tolerance && dxz * dxz <= tolerance && dyz * dyz <= tolerance;
        c[3] = bounds.radius * Math.sqrt(orthogonal ? Math.max(sx, sy, sz) : sum);
        return true;
    }

    /** Local bounding sphere of `mesh`, measured on its first use and when its vertices changed. */
    #localBounds(mesh: BrioMesh): MeshBounds {
        let bounds = this.#meshBounds.get(mesh);
        if (!bounds) {
            bounds = { ...NO_BOUNDS, version: mesh.version };
            this.#meshBounds.set(mesh, bounds);
            BrioCompositor.#measureMesh(mesh, bounds);
        } else if (bounds.version !== mesh.version) {
            const moved = mesh.changedSince("positions", bounds.version, this.#changedRange);
            bounds.version = mesh.version;
            if (moved) BrioCompositor.#measureMesh(mesh, bounds);
        }
        return bounds;
    }

    /** Bounding sphere of what `obj` draws, relative to it: of the current pose for a skinned mesh. */
    #boundsOf(obj: BrioObject3D, mesh: BrioMesh): Readonly<MeshBounds> {
        const posed = obj instanceof BrioSkinnedMesh && mesh.joints !== undefined;
        const bounds = posed ? obj.posedBounds(mesh) : this.#localBounds(mesh);
        // Not `morphState?.reach ?? 0`, whose number would be boxed for every object
        const morph = obj.morphState;
        if (!morph || morph.reach === 0 || bounds.radius < 0) return bounds;
        // Measuring the mixed vertices would cost as much as mixing them: grow by the longest way they can go
        const by = posed ? morph.reach * obj.vertexScale[0] : morph.reach;
        const out = this.#morphedBounds;
        out.x = bounds.x;
        out.y = bounds.y;
        out.z = bounds.z;
        out.radius = bounds.radius + by;
        out.minX = bounds.minX - by;
        out.minY = bounds.minY - by;
        out.minZ = bounds.minZ - by;
        out.maxX = bounds.maxX + by;
        out.maxY = bounds.maxY + by;
        out.maxZ = bounds.maxZ + by;
        return out;
    }

    /** Measures the box of `mesh` and the sphere around its center into `out`. */
    static #measureMesh(mesh: BrioMesh, out: MeshBounds): void {
        const p = mesh.positions;
        if (p.length < 3) return;
        let minX = Infinity;
        let minY = Infinity;
        let minZ = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        let maxZ = -Infinity;
        for (let i = 0; i + 2 < p.length; i += 3) {
            if (p[i] < minX) minX = p[i];
            if (p[i] > maxX) maxX = p[i];
            if (p[i + 1] < minY) minY = p[i + 1];
            if (p[i + 1] > maxY) maxY = p[i + 1];
            if (p[i + 2] < minZ) minZ = p[i + 2];
            if (p[i + 2] > maxZ) maxZ = p[i + 2];
        }
        const x = (minX + maxX) * 0.5;
        const y = (minY + maxY) * 0.5;
        const z = (minZ + maxZ) * 0.5;
        let r2 = 0;
        for (let i = 0; i + 2 < p.length; i += 3) {
            const dx = p[i] - x;
            const dy = p[i + 1] - y;
            const dz = p[i + 2] - z;
            const d2 = dx * dx + dy * dy + dz * dz;
            if (d2 > r2) r2 = d2;
        }
        out.x = x;
        out.y = y;
        out.z = z;
        out.radius = Math.sqrt(r2);
        out.minX = minX;
        out.minY = minY;
        out.minZ = minZ;
        out.maxX = maxX;
        out.maxY = maxY;
        out.maxZ = maxZ;
    }
}
