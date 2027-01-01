import type { SpriteSourceRect } from "../assets/BrioSprite";
import type { MaterialAlphaMode, MaterialShadingMode } from "../assets/BrioMaterial";
import type { ModelFormat } from "../assets/BrioModel";
import type { BrioFog, CameraProjection3D, ToneMappingMode } from "../cameras/BrioCamera3D";
import type { CameraBounds2D } from "../cameras/BrioCamera2D";
import type { LayerFilter, LayerPolicy } from "../core/BrioLayer";
import type { BrioSectorVolume } from "../core/BrioSectors";
import type { Vec2 } from "../math/vec2";
import type { Vec3 } from "../math/vec3";
import type { BrioLight2DBlend, BrioLight2DType } from "../objects/BrioLight2D";
import type { BrioLightType, BrioShadowOptions } from "../objects/BrioLight";
import type {
    BlendMode2D,
    BrioMeshSprite,
    CollisionColliderType,
    CollisionShapeType,
} from "../objects/BrioObject2D";
import type { TextAlign } from "../objects/BrioText";
import type { UpscaleFilter } from "../rendering/contracts/RenderBackend";

/** An asset of a scene document, loaded before the scene opens. Addresses are relative to the page, as in code. */
export type BrioAssetDocument =
    | { type: "sprite"; name: string; url: string; sourceRect?: SpriteSourceRect }
    | {
          type: "spriteSheet";
          name: string;
          url: string;
          cellWidth: number;
          cellHeight: number;
          columns?: number;
          rows?: number;
      }
    | {
          type: "audio";
          name: string;
          url: string;
          bus?: string;
          volume?: number;
          maxVoices?: number;
          priority?: number;
      }
    | {
          type: "model";
          name: string;
          url: string;
          format?: ModelFormat;
          bake?: boolean;
          shading?: MaterialShadingMode;
      }
    | { type: "environment"; name: string; url: string; rotation?: number; intensity?: number }
    | BrioMeshDocument
    | BrioMaterialDocument;

/** A shape made in code: the arguments of the `BrioMesh.create...()` of the same name. */
export type BrioMeshDocument = { type: "mesh"; name: string } & (
    | { shape: "box"; width?: number; height?: number; depth?: number }
    | { shape: "plane"; width?: number; depth?: number; segmentsX?: number; segmentsZ?: number }
    | { shape: "sphere"; radius?: number; segments?: number }
    | {
          shape: "cylinder";
          radiusTop?: number;
          radiusBottom?: number;
          height?: number;
          radialSegments?: number;
      }
    | { shape: "capsule"; radius?: number; height?: number; radialSegments?: number }
    | { shape: "torus"; radius?: number; tube?: number; radialSegments?: number }
);

/** Options of a `BrioMaterial`. The maps are addresses of images. */
export interface BrioMaterialDocument {
    type: "material";
    name: string;
    color?: string;
    shading?: MaterialShadingMode;
    opacity?: number;
    wireframe?: boolean;
    doubleSided?: boolean;
    alphaMode?: MaterialAlphaMode;
    alphaCutoff?: number;
    roughness?: number;
    metalness?: number;
    toonSteps?: number;
    normalScale?: number;
    occlusionStrength?: number;
    emissive?: string;
    emissiveIntensity?: number;
    texture?: string;
    normalMap?: string;
    metallicRoughnessMap?: string;
    occlusionMap?: string;
    emissiveMap?: string;
}

/** A `BrioLayer`. The layer `"default"` always exists; listing it changes its settings. */
export interface BrioLayerDocument {
    name: string;
    order: number;
    policy?: LayerPolicy;
    scrollFactor?: Vec2;
    scale?: Vec2;
    scaleOrigin?: Vec2;
    zoomFactor?: number;
    filter?: LayerFilter;
    visible?: boolean;
    ySort?: boolean;
    lightMask?: number;
}

/** Part of the canvas a camera draws to, from `0` to `1`. */
export interface BrioViewportDocument {
    x: number;
    y: number;
    width: number;
    height: number;
}

/** A `BrioCamera2D`. */
export interface BrioCamera2DDocument {
    type: "2d";
    name: string;
    position?: Vec2;
    size?: Vec2;
    zoom?: number;
    rotation?: number;
    pixelSnap?: boolean;
    viewport?: BrioViewportDocument;
    bounds?: CameraBounds2D;
    /** The 2D object it follows, as in `camera.follow()`. */
    follow?: { target: string; lerp?: number; deadzone?: Vec2 };
}

/** A `BrioCamera3D`. */
export interface BrioCamera3DDocument {
    type: "3d";
    name: string;
    projection?: CameraProjection3D;
    position?: Vec3;
    target?: Vec3;
    up?: Vec3;
    fov?: number;
    near?: number;
    far?: number;
    orthoSize?: number;
    viewport?: BrioViewportDocument;
    clearColor?: string;
    toneMapping?: ToneMappingMode;
    exposure?: number;
    fog?: BrioFog;
    /** Name of an environment in `assets` that lights the objects. */
    environment?: string;
    environmentIntensity?: number;
    /** Name of an environment in `assets` drawn behind everything. */
    sky?: string;
    cullingMask?: number;
    renderScale?: number;
    upscale?: UpscaleFilter;
    sector?: string;
}

/** A `BrioLight`, of the scene or of a 3D object. */
export interface BrioLightDocument {
    name: string;
    type: BrioLightType;
    color?: string;
    groundColor?: string;
    intensity?: number;
    direction?: Vec3;
    position?: Vec3;
    range?: number;
    decay?: number;
    angle?: number;
    penumbra?: number;
    castShadow?: boolean;
    shadow?: BrioShadowOptions;
    enabled?: boolean;
}

/** Settings of a `BrioRigidBody`. */
export interface BrioBodyDocument {
    mass?: number;
    gravity?: Vec3;
    friction?: number;
    restitution?: number;
    isStatic?: boolean;
}

/** What every 2D object of a document can have. */
export interface BrioObject2DFields {
    name: string;
    /** Layer that draws it (defaults to `"default"`). */
    layer?: string;
    /** Another 2D object of the scene that it moves with. */
    parent?: string;
    position?: Vec2;
    /** Angle in radians. */
    rotation?: number;
    scale?: Vec2;
    skew?: Vec2;
    pivot?: Vec2;
    opacity?: number;
    visible?: boolean;
    depth?: number;
    ySortOffset?: number;
    tag?: string;
    collision?: {
        shape: CollisionShapeType;
        colliderType: CollisionColliderType;
        pos: Vec2;
        size: Vec2;
        enabled?: boolean;
        groups?: number;
        oneWay?: boolean;
    };
    body?: BrioBodyDocument;
}

/** A `BrioObject2D`. */
export interface BrioObject2DDocument extends BrioObject2DFields {
    type: "2d";
    sprite?: string;
    size?: Vec2;
    flip?: { x: boolean; y: boolean };
    material?: string;
    tint?: string;
    blendMode?: BlendMode2D;
    meshSprite?: BrioMeshSprite;
}

/** A `BrioText`. */
export interface BrioTextDocument extends BrioObject2DFields {
    type: "text";
    text?: {
        /** What is written. */
        value?: string;
        size?: number;
        font?: string;
        weight?: "normal" | "bold" | number;
        style?: "normal" | "italic";
        align?: TextAlign;
        lineHeight?: number;
        maxWidth?: number;
        color?: string;
        strokeColor?: string;
        strokeWidth?: number;
    };
}

/** A `BrioLight2D`. */
export interface BrioLight2DDocument extends BrioObject2DFields {
    type: "light2d";
    light?: {
        /** A light keeps its type: another one makes a new object. */
        type?: BrioLight2DType;
        color?: string;
        energy?: number;
        range?: number;
        height?: number;
        layerMask?: number;
        blend?: BrioLight2DBlend;
    };
}

/** A `BrioObject3D` with its parts, or an instance of a model. */
export interface BrioObject3DDocument {
    type: "3d";
    name: string;
    /** Name of a model in `assets`, in place of `mesh` and `material`. */
    model?: string;
    mesh?: string;
    material?: string;
    position?: Vec3;
    /** Euler angles in radians, as in `transform.rotation`. */
    rotation?: Vec3;
    scale?: Vec3;
    opacity?: number;
    visible?: boolean;
    castShadow?: boolean;
    receiveShadow?: boolean;
    cullDistance?: number;
    renderLayers?: number;
    sector?: string;
    tag?: string;
    lod?: { mesh: string; material?: string; screenSize: number }[];
    collision?: {
        shape: "box" | "sphere" | "capsule";
        colliderType: CollisionColliderType;
        pos: Vec3;
        size: Vec3;
        enabled?: boolean;
        oriented?: boolean;
        groups?: number;
    };
    body?: BrioBodyDocument;
    lights?: BrioLightDocument[];
    /** Parts, placed from this object. */
    children?: BrioObject3DDocument[];
}

/** Any object written out in full. */
export type BrioObjectDocument =
    | BrioObject2DDocument
    | BrioTextDocument
    | BrioLight2DDocument
    | BrioObject3DDocument;

/** A kind of object that `objects` refer to with `prefab`. */
export type BrioPrefabDocument =
    | Omit<BrioObject2DDocument, "name">
    | Omit<BrioTextDocument, "name">
    | Omit<BrioLight2DDocument, "name">
    | Omit<BrioObject3DDocument, "name">;

/**
 * A copy of a prefab. What it lists replaces what the prefab has under the same name, whole; `null` removes it.
 */
export interface BrioPrefabInstanceDocument {
    prefab: string;
    name: string;
    [property: string]: unknown;
}

/** A sector of `scene.sectors`. */
export interface BrioSectorDocument {
    /** Boxes and spheres that the sector is made of. */
    volume?: BrioSectorVolume[];
    sees?: string[];
}

/**
 * A scene as plain JSON data: what is in it and where, not how it behaves. Code finds the objects by name and moves them.
 * `sceneFromDocument()` makes the scene, and `sceneDocumentSchema` is the JSON Schema of the format.
 *
 * Properties have the names and units that they have in code, and everything left out has the default of its class.
 */
export interface BrioSceneDocument {
    /** Address of the JSON Schema, for editors. */
    $schema?: string;
    format: "brio-scene";
    version: 1;
    /** Name of the scene, for `game.setScene()`. */
    name: string;
    /** Most objects and parts that the scene can hold at a time (defaults to `4096`). */
    maxEntities?: number;
    assets?: BrioAssetDocument[];
    layers?: BrioLayerDocument[];
    cameras?: (BrioCamera2DDocument | BrioCamera3DDocument)[];
    lights?: BrioLightDocument[];
    /** Prefabs by name. */
    prefabs?: Record<string, BrioPrefabDocument>;
    objects?: (BrioObjectDocument | BrioPrefabInstanceDocument)[];
    /** Sectors by name. */
    sectors?: Record<string, BrioSectorDocument>;
    /** Empty DOM roots that the scene owns, for the code of the interface to fill. */
    ui?: { name: string; order?: number }[];
}
