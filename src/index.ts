import { BrioGame as Game, GameState, DEFAULT_LAYER_NAME } from "./game/BrioGame";
import { BrioScene as Scene } from "./core/BrioScene";
import { BrioLayer as Layer } from "./core/BrioLayer";
import { BrioViewport as Viewport } from "./core/BrioViewport";
import { BrioTimer as Timer } from "./core/BrioTimer";
import { BrioTileMap as TileMap, TILE_MAP_LIMITS } from "./assets/BrioTileMap";
import { BrioSprite as Sprite } from "./assets/BrioSprite";
import { BrioAtlas as Atlas } from "./assets/BrioAtlas";
import { BrioTexture as Texture, TextureRegistry } from "./assets/BrioTexture";
import { BrioSpriteSheet as SpriteSheet } from "./assets/BrioSpriteSheet";
import { BrioAnimation as Animation } from "./assets/BrioAnimation";
import { BrioAnimationStateMachine as AnimationStateMachine } from "./animation/BrioAnimationStateMachine";
import { BrioSpriteAnimator as SpriteAnimator } from "./animation/BrioSpriteAnimator";
import { BrioTween as Tween } from "./animation/BrioTween";
import { BrioAnimationClip as AnimationClip } from "./animation/BrioAnimationClip";
import { BrioAnimator as Animator } from "./animation/BrioAnimator";
import {
    BrioPose as Pose,
    BrioSkeleton as Skeleton,
    BrioSkin as Skin,
} from "./animation/BrioSkeleton";
import { BrioEasing as Easing } from "./animation/BrioEasing";
import { BrioMesh as Mesh } from "./assets/BrioMesh";
import { BrioMaterial as Material } from "./assets/BrioMaterial";
import { BrioBitmapFont as BitmapFont } from "./assets/BrioBitmapFont";
import { BrioPalette as Palette } from "./assets/BrioPalette";
import { BrioBitmapText as BitmapText } from "./objects/BrioBitmapText";
import { BrioEnvironment as Environment } from "./assets/BrioEnvironment";
import { BrioFont as Font } from "./assets/BrioFont";
import { BrioShader as Shader } from "./assets/BrioShader";
import { BrioModel as Model } from "./assets/BrioModel";
import { OBJLoader } from "./assets/loaders/OBJLoader";
import { GLBLoader } from "./assets/loaders/GLBLoader";
import { GLTFLoader } from "./assets/loaders/GLTFLoader";
import { BrioObject2D as Object2D } from "./objects/BrioObject2D";
import { BrioObject3D as Object3D } from "./objects/BrioObject3D";
import { BrioInstancedMesh as InstancedMesh } from "./objects/BrioInstancedMesh";
import { BrioLOD as LOD } from "./assets/BrioLOD";
import { BrioRasterPlane as RasterPlane } from "./objects/BrioRasterPlane";
import { BrioSkinnedMesh as SkinnedMesh } from "./objects/BrioSkinnedMesh";
import { BrioParticleEmitter2D as ParticleEmitter2D } from "./particles/BrioParticleEmitter2D";
import { BrioParticleEmitter3D as ParticleEmitter3D } from "./particles/BrioParticleEmitter3D";
import { BrioSprite3D as Sprite3D } from "./objects/BrioSprite3D";
import { BrioStaticBatch as StaticBatch } from "./objects/BrioStaticBatch";
import { BrioNineSlice as NineSlice } from "./objects/BrioNineSlice";
import { BrioRepeatedSprite as RepeatedSprite } from "./objects/BrioRepeatedSprite";
import { BrioLight2D as Light2D } from "./objects/BrioLight2D";
import { BrioShape2D as Shape2D } from "./objects/BrioShape2D";
import { BrioText as Text } from "./objects/BrioText";
import { BrioTransform2D as Transform2D } from "./objects/BrioTransform2D";
import { BrioTransform3D as Transform3D } from "./objects/BrioTransform3D";
import { BrioKeyboard as Keyboard } from "./input/BrioKeyboard";
import { BrioMouse as Mouse, MOUSE_BUTTON_NAMES } from "./input/BrioMouse";
import { BrioTouch as Touch } from "./input/BrioTouch";
import { BrioGamepad as Gamepad, GAMEPAD_BUTTON_NAMES } from "./input/BrioGamepad";
import { BrioInputMap as InputMap } from "./input/BrioInputMap";
import { BrioUtils as Utils } from "./tools/BrioUtils";
import { PlatformAdapter } from "./tools/PlatformAdapter";
import { BrioCamera2D as Camera2D } from "./cameras/BrioCamera2D";
import { BrioCamera3D as Camera3D } from "./cameras/BrioCamera3D";
import {
    BrioOrbitControls,
    BrioFirstPersonControls,
    BrioThirdPersonControls,
} from "./cameras/BrioCameraControls";
import { BrioAudio as Audio } from "./assets/BrioAudio";
import { BrioAudioMixer as AudioMixer } from "./audio/BrioAudioMixer";
import { BrioReverbZone as ReverbZone } from "./audio/BrioReverbZone";
import {
    BrioSpatialAudio as SpatialAudio,
    BrioAudioEmitter as AudioEmitter,
} from "./audio/BrioSpatialAudio";
import { BrioMusicPlayer as MusicPlayer } from "./audio/BrioMusicPlayer";
import { BrioLight as Light } from "./objects/BrioLight";
import { BrioUI as UI } from "./ui/BrioUI";
import { BrioStateStore as StateStore } from "./ui/BrioStateStore";
import { BrioStateRegistry as StateRegistry } from "./ui/BrioStateRegistry";
import { BrioDOMRoot as DOMRoot } from "./ui/BrioDOMRoot";
import {
    BrioVirtualStick as VirtualStick,
    BrioVirtualButton as VirtualButton,
} from "./ui/BrioVirtualControls";
import { BrioVirtualInput as VirtualInput } from "./input/BrioVirtualInput";
import { BrioDialogue as Dialogue } from "./ui/BrioDialogue";
import { BrioUICanvas as UICanvas } from "./ui/widgets/BrioUICanvas";
import { BrioUIGroup as UIGroup } from "./ui/widgets/BrioUIGroup";
import { BrioUIPanel as UIPanel } from "./ui/widgets/BrioUIPanel";
import { BrioUILabel as UILabel } from "./ui/widgets/BrioUILabel";
import { BrioUIImage as UIImage } from "./ui/widgets/BrioUIImage";
import { BrioUIButton as UIButton } from "./ui/widgets/BrioUIButton";
import { BrioUIProgressBar as UIProgressBar } from "./ui/widgets/BrioUIProgressBar";
import { BrioUISlider as UISlider } from "./ui/widgets/BrioUISlider";
import {
    BrioUIVirtualButton as UIVirtualButton,
    BrioUIVirtualStick as UIVirtualStick,
} from "./ui/widgets/BrioUIVirtualControls";
import { BrioUIWidget as UIWidget } from "./ui/widgets/BrioUIWidget";
import { BrioLoadingTracker as LoadingTracker } from "./game/BrioLoadingTracker";
import { BrioSceneLoad as SceneLoad } from "./game/BrioSceneLoad";
import { BrioSceneTransition as SceneTransition } from "./game/BrioSceneTransition";
import { BrioSceneManager as SceneManager } from "./game/BrioSceneManager";
import { BrioTextReveal as TextReveal } from "./ui/BrioTextReveal";
import { parseTextMarkup } from "./ui/BrioTextMarkup";
import { BrioRandom as Random } from "./math/BrioRandom";
import { BrioSpring as Spring, BrioSpring3 as Spring3 } from "./math/BrioSpring";
import {
    configureModelLoaderLimits,
    getModelLoaderLimits,
    BrioModelLimitError,
    ModelLimitError,
} from "./assets/loaders/limits";
import { BrioCollision as Collision } from "./math/BrioCollision";
import { BrioCollisionMesh as CollisionMesh } from "./math/BrioCollisionMesh";
import { BrioSaveFileError } from "./storage/BrioSaveFile";
import { BrioProfiler } from "./debugging/BrioProfiler";
import { BrioRigidBody as RigidBody } from "./physics/BrioRigidBody";
import { BrioCharacterBody2D, BrioCharacterBody3D } from "./physics/BrioCharacterBody";
import { SpatialHash2D } from "./physics/SpatialHash2D";
import { SpatialHash3D, SpatialOctree3D } from "./physics/SpatialHash3D";
import { ECSWorld } from "./ecs/ECSWorld";
import {
    ComponentStorage,
    ComponentMask,
    DirtyFlag,
    StorageLayoutFlag,
    VisualFlag,
} from "./ecs/ComponentStorage";
import { BrioAssetIdTable } from "./ecs/BrioAssetIdTable";
import { BrioSerializer as Serializer } from "./storage/BrioSerializer";
import { BrioStorage as Storage } from "./storage/BrioStorage";
import { BrioStorageQuotaError as StorageQuotaError } from "./storage/BrioStorageErrors";
import { BrioRenderer as Renderer } from "./rendering/BrioRenderer";
import { Canvas2DBackend } from "./rendering/Canvas2DBackend";
import { WebGL2Backend } from "./rendering/WebGL2Backend";
import { BRIO_QUALITY } from "./rendering/quality";
import { RenderSubmission } from "./rendering/gpu/RenderSubmission";
import { BrioRenderTarget } from "./rendering/BrioRenderTarget";
import {
    BrioBloom,
    BrioColorGrading,
    BrioFXAA,
    BrioDither,
    BrioPixelate,
    BrioScreenEffect,
    BrioVignette,
} from "./rendering/effects/index";
export type { WebGL2PresentationTarget } from "./rendering/WebGL2Backend";
import { BrioConsole as Console } from "./debugging/BrioConsole";
import { BrioDebugger as Debugger } from "./debugging/BrioDebugger";
import { Vector2, BrioVec2, Vector3, BrioVec3, Quaternion, BrioQuat, Matrix4 } from "./math/index";
import * as Math from "./math/BrioMath";

export type {
    AssetLoaderParam,
    LoaderCallbackFunction,
    CanvasRendering,
    BrioGameConfig,
    BrioGameDimension,
    PreloadAsset,
    FullScreenMode,
    LoadProgress,
    BrioCaptureOptions,
    BrioCompileOptions,
    BrioCompileProgress,
    BrioFrameDriver,
} from "./game/BrioGame";
export type { ComponentStorageLayout } from "./ecs/ComponentStorage";
export type { ViewportPreset } from "./core/BrioViewport";
export type { CompositorStats } from "./rendering/BrioCompositor";
export type { BrioInfluenceOptions, BrioInteractionField } from "./rendering/BrioInteractionField";
export type { BrioShaderGlobals } from "./rendering/BrioShaderGlobals";
export type { RenderBackendFactory } from "./rendering/BrioRenderer";
export type { CanvasBackground } from "./game/BrioCanvasBackground";
export type { CanvasFPSPosition } from "./game/BrioSpriteRenderer";
export type { UpdaterObjectParam } from "./game/BrioUpdater";
export type { BrioAssets } from "./game/BrioAssetManager";
export type { BrioAssetMap } from "./game/BrioAssetMap";
export type { BrioSystem, BrioSystemPhase, BrioSystemScheduler } from "./game/BrioSystems";
export type { ECSCommandBuffer } from "./ecs/ECSCommandBuffer";
export type { SpriteType, SpriteProperties, SpriteSourceRect } from "./assets/BrioSprite";
export type { Atlas as AtlasData } from "./assets/BrioAtlas";
export type {
    MergedTileCollider,
    TileAnimationFrame,
    TileCoord,
    TileFlip,
    TileMapTileset,
    FlatTileGrid,
    TiledImportOptions,
} from "./assets/BrioTileMap";
export type {
    BrioMaterialMap,
    BrioMaterialOptions,
    ShaderParameterValue,
} from "./assets/BrioMaterial";
export type { TextureFilter, TextureWrap } from "./assets/BrioTexture";
export type {
    BrioShaderDomain,
    BrioShaderHooks,
    BrioShaderInclude,
    BrioShaderOptions,
    BrioShaderVariant,
    BrioShaderCompileResult,
    BrioShaderError,
} from "./assets/BrioShader";
export type { BrioShadowOptions } from "./objects/BrioLight";
export type {
    BrioInstantiateOptions,
    BrioModelRig,
    BrioModelOptions,
    ModelFormat,
    ModelBoundingBox,
} from "./assets/BrioModel";
export type {
    ParsedModelData,
    ParsedModelNode,
    ParsedModelLevels,
    OBJLoaderOptions,
} from "./assets/loaders/OBJLoader";
export type { ParsedModelLight } from "./assets/loaders/gltfLights";
export type {
    StartingTime,
    IterationTypes,
    PlayTogetherConfig,
    BrioAudioOptions,
} from "./assets/BrioAudio";
export type {
    AudioBusName,
    BrioBusOptions,
    BrioDuckOptions,
    BrioVoiceCounts,
    BrioVoiceStats,
} from "./audio/BrioAudioMixer";
export type { BrioMusicOptions } from "./audio/BrioMusicPlayer";
export type { BrioReverbZoneOptions } from "./audio/BrioReverbZone";
export type {
    BrioOcclusionSettings,
    BrioSpatialSoundOptions,
    BrioAudioListenerPose,
    BrioAudioListenerSource,
    BrioSpatialTarget,
} from "./audio/BrioSpatialAudio";
export type { BrioLightType, BrioLightOptions, BrioLightState } from "./objects/BrioLight";
export type {
    BrioRequestHandler,
    BrioNoticeListener,
    BrioRequestOptions,
    BrioUIOwner,
    BrioFocusNavigation,
} from "./ui/BrioUI";
export type { BrioDOMRootOptions } from "./ui/BrioDOMRoot";
export type {
    BrioVirtualControl,
    BrioVirtualControlOptions,
    BrioVirtualControlVisibility,
    BrioVirtualStickOptions,
    BrioVirtualButtonOptions,
} from "./ui/BrioVirtualControls";
export type {
    BrioDialogueCondition,
    BrioDialogueEffects,
    BrioDialogueLine,
    BrioDialogueChoice,
    BrioDialogueNode,
    BrioDialogueScript,
    BrioDialogueFlags,
    BrioDialogueLineEvent,
    BrioDialogueOption,
    BrioDialogueEndEvent,
    BrioDialogueEvents,
    BrioDialogueListener,
    BrioDialogueStatus,
    BrioDialogueSave,
    BrioDialogueStateValues,
    BrioDialogueOptions,
} from "./ui/BrioDialogue";
export type {
    BrioTextTarget,
    BrioTextRevealTarget,
    BrioTextRevealOptions,
} from "./ui/BrioTextReveal";
export type {
    BrioTextStyle,
    BrioTextSpan,
    BrioTextPause,
    BrioParsedText,
} from "./ui/BrioTextMarkup";
export type {
    BrioStateTier,
    BrioStateValues,
    BrioStateMigrations,
    BrioStateStoreOptions,
    BrioStateListener,
    BrioStateFrameListener,
    BrioStateBinding,
} from "./ui/BrioStateStore";
export type { BrioUICanvasOptions } from "./ui/widgets/BrioUICanvas";
export type { BrioUIGroupOptions, BrioUILayout } from "./ui/widgets/BrioUIGroup";
export type { BrioUIPanelOptions } from "./ui/widgets/BrioUIPanel";
export type { BrioUILabelOptions } from "./ui/widgets/BrioUILabel";
export type { BrioUIImageOptions } from "./ui/widgets/BrioUIImage";
export type { BrioUIButtonOptions } from "./ui/widgets/BrioUIButton";
export type { BrioUIProgressBarOptions } from "./ui/widgets/BrioUIProgressBar";
export type { BrioUISliderOptions } from "./ui/widgets/BrioUISlider";
export type {
    BrioUIVirtualButtonOptions,
    BrioUIVirtualControlOptions,
    BrioUIVirtualStickOptions,
} from "./ui/widgets/BrioUIVirtualControls";
export type { BrioUIAnchor, BrioUISize, BrioUIWidgetOptions } from "./ui/widgets/BrioUIWidget";
export type {
    BrioUIBoxStyle,
    BrioUIButtonStyle,
    BrioUIProgressBarStyle,
    BrioUISides,
    BrioUISliderStyle,
    BrioUITextStyle,
    BrioUITheme,
    BrioUIThemeOptions,
    BrioUIVirtualButtonStyle,
    BrioUIVirtualStickStyle,
} from "./ui/widgets/BrioUITheme";
export type { LightingEnvironment } from "./rendering/lighting";
export type { BrioRandomSeed } from "./math/BrioRandom";
export type { BrioSpringOptions } from "./math/BrioSpring";
export type { RandomSource } from "./math/BrioMath";
export type { ModelLoaderLimits } from "./assets/loaders/limits";
export type { BrioModelDocument, BrioModelExtensionHandler } from "./assets/loaders/extensions";
export type { SceneContent, BrioSceneState } from "./core/BrioScene";
export type {
    KeyActions,
    CollisionType,
    CollisionColliderType,
    CollisionShapeType,
} from "./objects/BrioObject2D";
export type { CollisionShape3DType, Collision3DType } from "./objects/BrioObject3D";
export type { BlendMode2D, BrioMeshSprite, BrioObject2DState } from "./objects/BrioObject2D";
export type { BrioObject3DState } from "./objects/BrioObject3D";
export type { BrioNineSliceOptions, NineSliceInsets } from "./objects/BrioNineSlice";
export type { BrioRepeatedSpriteOptions } from "./objects/BrioRepeatedSprite";
export type { BrioLight2DBlend, BrioLight2DOptions, BrioLight2DType } from "./objects/BrioLight2D";
export type { BrioShapeGeometry, BrioShapeStyle } from "./objects/BrioShape2D";
export type { BrioEnvironmentGradient, BrioEnvironmentOptions } from "./assets/BrioEnvironment";
export type { BrioFontOptions } from "./assets/BrioFont";
export type { BrioBitmapFontGrid } from "./assets/BrioBitmapFont";
export type { BrioBitmapTextOptions } from "./objects/BrioBitmapText";
export type { BrioTextOptions, TextAlign, TextDrawContext } from "./objects/BrioText";
export type {
    BrioRasterPlaneOptions,
    RasterPlaneFog,
    RasterPlaneLine,
    RasterPlanePoint,
    RasterPlaneProjection,
    RasterPlaneSource,
} from "./objects/BrioRasterPlane";
export type { CollisionListener, CollisionPhase } from "./physics/BrioCollisionEvents";
export type {
    InputBinding,
    InputBindingLike,
    KeyboardBinding,
    MouseBinding,
    GamepadButtonBinding,
    GamepadAxisBinding,
    TouchBinding,
    VirtualBinding,
    InputDevice,
    InputMapControllers,
    InputMapJSON,
    InputMapLoadOptions,
    InputMapLoadReport,
    InputCaptureOptions,
} from "./input/BrioInputMap";
export type { InputLogicalSize } from "./input/InputSpace";
export type {
    BrioInputEvent,
    BrioKeyboardInputEvent,
    BrioMouseInputEvent,
    BrioTouchInputEvent,
    BrioGamepadInputEvent,
    BrioRequestInputEvent,
    BrioVirtualInputEvent,
    BrioInputListener,
    BrioInputRecording,
} from "./input/BrioInputEvents";
export type { SnapshotInfo } from "./storage/BrioSerializer";
export type {
    BrioSaves,
    BrioSaveParticipant,
    BrioSaveData,
    BrioSaveMigrator,
    BrioSavesOptions,
    BrioSaveOptions,
    BrioSaveInfo,
    BrioSaveLoadResult,
} from "./game/BrioSaves";
// Types referenced by the public API (so the generated reference can link them); they are covered by the
// public surface review planned before 1.0 (docs/ROADMAP.md)
export type {
    AsyncDatabaseStorage,
    SyncStorageAdapter,
    BrioStorageNamespace,
} from "./storage/BrioStorage";
export type {
    BrioStorageWriteResult,
    BrioStorageFailureReason,
    BrioStorageQuotaPolicy,
} from "./storage/BrioStorageErrors";
export type { BrioOPFSStorage, BrioOPFSBackend, BrioFileData } from "./storage/BrioOPFSStorage";
export type {
    BrioFileStorage,
    BrioFileExportMethod,
    BrioFileExportOptions,
    BrioFileImportOptions,
    BrioFileHooks,
} from "./storage/BrioFileStorage";
export type { BrioAnimationOptions } from "./assets/BrioAnimation";
export type {
    BrioParticleEmitter2DOptions,
    ParticleShape2D,
} from "./particles/BrioParticleEmitter2D";
export type {
    BrioParticleEmitter3DOptions,
    ParticleShape3D,
} from "./particles/BrioParticleEmitter3D";
export type { ParticleBurst, ParticleRange } from "./particles/particleTables";
export type {
    AnimationCondition,
    AnimationParameter,
    AnimationState,
    AnimationStateMachineDefinition,
    AnimationStateMachineState,
    AnimationStatePlayer,
    AnimationTransition,
} from "./animation/BrioAnimationStateMachine";
export type { BrioSprite3DOptions, SpriteBillboard } from "./objects/BrioSprite3D";
export type {
    BrioSpriteAnimatorPlayOptions,
    SpriteAnimatorTarget,
} from "./animation/BrioSpriteAnimator";
export type {
    BrioAnimationClipData,
    BrioAnimationClipOptions,
    BrioAnimationTrack,
    BrioClipEvent,
    BrioKeyValues,
    BrioTrackInterpolation,
    BrioTrackPath,
} from "./animation/BrioAnimationClip";
export type {
    BrioAnimatorEventListener,
    BrioAnimatorLayerOptions,
    BrioBlendSpacePoint,
    BrioRootMotionOptions,
    BrioAnimatorPlayOptions,
    BrioAnimatorRate,
    BrioAnimatorState,
    BrioAnimatorUpdateMode,
} from "./animation/BrioAnimator";
export type { BrioBoneDefinition } from "./animation/BrioSkeleton";
export type { BrioTweenEase } from "./animation/BrioTween";
export type { BrioEasingFunction, BrioEasingName } from "./animation/BrioEasing";
export type { BrioRegistry } from "./core/BrioRegistry";
export type {
    BrioSectorDescription,
    BrioSectorOptions,
    BrioSectors,
    BrioSectorVolume,
} from "./core/BrioSectors";
export type { BrioTimerHandle } from "./core/BrioTimer";
export type { BrioUpdater } from "./game/BrioUpdater";
export type { CollisionListeners } from "./physics/BrioCollisionEvents";
export type { CompositorSource } from "./rendering/BrioCompositor";
export type { GLTFBinaryBuffers, GLTFLoadOptions } from "./assets/loaders/GLBLoader";
export type { MaterialAlphaMode, MaterialShadingMode } from "./assets/BrioMaterial";
export type { PendingTexture } from "./assets/loaders/OBJLoader";
export type { SpriteSheetCellRect } from "./assets/BrioSpriteSheet";
export type { Transform2D as Transform2DProps } from "./objects/BrioTransform2D";
export type { Transform3D as Transform3DProps } from "./objects/BrioTransform3D";
export type {
    RectangleCollisionType,
    SquareCollisionType,
    CircleCollisionType,
} from "./math/BrioCollision";
export type { BrioCollisionMeshModelOptions } from "./math/BrioCollisionMesh";
export type { BrioRigidBodyOptions, BrioRigidBodyState } from "./physics/BrioRigidBody";
export type {
    BrioPhysics,
    BrioQueryOptions,
    BrioRaycastHit2D,
    BrioRaycastHit3D,
    BrioPickOptions,
    BrioPickHit,
} from "./physics/BrioPhysics";
export type {
    BrioCharacterBodyOptions,
    BrioCharacterBody2DOptions,
    BrioCharacterBody3DOptions,
    BrioCharacterContactKind,
    BrioCharacterContact2D,
    BrioCharacterContact3D,
} from "./physics/BrioCharacterBody";
export type { CameraBounds2D, CameraScreenSpace2D } from "./cameras/BrioCamera2D";
export type { LayerProjection2D } from "./cameras/layerView";
export type { BrioMeshAttribute, BrioMorphTarget } from "./assets/BrioMesh";
export type { BrioLODLevel, BrioLODOptions } from "./assets/BrioLOD";
export type {
    CameraProjection3D,
    BrioCamera3DOptions,
    BrioCameraFollow3DOptions,
    BrioCameraView,
    BrioRay3D,
    ToneMappingMode,
    BrioFog,
} from "./cameras/BrioCamera3D";
export type {
    BrioOrbitControlsOptions,
    BrioFirstPersonControlsOptions,
    BrioThirdPersonControlsOptions,
} from "./cameras/BrioCameraControls";
export type { LayerPolicy, LayerFilter, BrioLayerOptions } from "./core/BrioLayer";
export type { ViewportRect } from "./core/BrioViewport";
export type { MouseButton } from "./input/BrioMouse";
export type { TouchPoint } from "./input/BrioTouch";
export type { GamepadButtonName } from "./input/BrioGamepad";
export type { HostPlatformType, PlatformCapabilities } from "./tools/PlatformAdapter";
export type {
    RenderBackendType,
    RenderBackend,
    RenderBackendStats,
    RenderCapabilities,
    RenderPassDescriptor,
    RenderPassParameters,
    LegacyRenderBackend,
    RasterPlaneDraw,
    SpriteDraw,
    SpriteView,
    SpriteImage,
    UpscaleFilter,
    AntialiasMode,
    RenderBackendOptions,
    RenderMemory,
} from "./rendering/contracts/RenderBackend";
export type { BrioDynamicResolutionSettings } from "./game/DynamicResolution";
export type { BrioQualityLevel, BrioQualitySettings } from "./rendering/quality";
export type {
    BrioAssetCacheMode,
    BrioAssetErrorPolicy,
    BrioAssetKind,
    BrioLoadingEvent,
    BrioLoadingItem,
    BrioLoadingListener,
    BrioLoadingStatus,
    BrioLoadOptions,
} from "./game/BrioLoadingTracker";
export type {
    BrioSceneLoadMode,
    BrioSceneLoadStatus,
    BrioSceneProgressListener,
} from "./game/BrioSceneLoad";
export type { BrioSceneLoadOptions, BrioScenePushOptions } from "./game/BrioSceneManager";
export type {
    BrioSceneTransitionOptions,
    SceneTransitionDirection,
    SceneTransitionDraw,
    SceneTransitionFrame,
    SceneTransitionPhase,
} from "./game/BrioSceneTransition";
export type { AssetFetch, AssetFiles } from "./assets/assetFetch";
export type { SubmittedDraw, SubmittedInstances } from "./rendering/gpu/RenderSubmission";
export type { StaticBatchSource, StaticPlacement } from "./objects/BrioStaticBatch";
export type {
    BrioBloomOptions,
    BrioColorGradingOptions,
    BrioFXAAOptions,
    BrioEffect,
    BrioEffectStage,
    BrioDitherOptions,
    BrioPixelateOptions,
    BrioScreenEffectOptions,
    BrioVignetteOptions,
} from "./rendering/effects/index";
export type {
    BrioRenderTargetOptions,
    RenderTargetColorFormat,
} from "./rendering/BrioRenderTarget";
export type { Vec2, Vec2Bool, Vec3, Vec3Bool, Quat, Mat4 } from "./math/index";
export type {
    DebugConsoleProperties,
    DebugGridProperties,
    DebugFPSOverlayProperties,
    DebugRenderProperties,
    DebugStatsProperties,
} from "./debugging/BrioDebugger";
export type { BrioProfileSection, BrioSystemTiming } from "./debugging/BrioProfiler";
export type {
    AnyCSSString,
    CSSPosition,
    CSSLength,
    CSSVec2Length,
    CSSBackgroundPosition,
    CSSBackgroundSize,
    CSSBackgroundBlendMode,
    CSSBackgroundRepeat,
    CSSBackgroundRendering,
    CSSColor,
    CSSColorFunction,
    CSSNamedColor,
    CSSGradient,
    KeyboardKey,
    KeyboardNamedKey,
    KeyboardLetterKey,
    KeyboardSymbolKey,
} from "./tools/base_types";

export {
    Game as BrioGame,
    GameState,
    DEFAULT_LAYER_NAME,
    BRIO_QUALITY,
    Scene as BrioScene,
    Layer as BrioLayer,
    Viewport as BrioViewport,
    Timer as BrioTimer,
    TileMap as BrioTileMap,
    TILE_MAP_LIMITS,
    Sprite as BrioSprite,
    Atlas as BrioAtlas,
    Texture as BrioTexture,
    TextureRegistry,
    SpriteSheet as BrioSpriteSheet,
    Animation as BrioAnimation,
    SpriteAnimator as BrioSpriteAnimator,
    Tween as BrioTween,
    AnimationClip as BrioAnimationClip,
    Animator as BrioAnimator,
    Pose as BrioPose,
    Skeleton as BrioSkeleton,
    Skin as BrioSkin,
    Easing as BrioEasing,
    Mesh as BrioMesh,
    Material as BrioMaterial,
    Shader as BrioShader,
    Environment as BrioEnvironment,
    Font as BrioFont,
    BitmapFont as BrioBitmapFont,
    BitmapText as BrioBitmapText,
    Palette as BrioPalette,
    Model as BrioModel,
    OBJLoader,
    GLBLoader,
    GLTFLoader,
    Object2D as BrioObject2D,
    Object3D as BrioObject3D,
    InstancedMesh as BrioInstancedMesh,
    LOD as BrioLOD,
    RasterPlane as BrioRasterPlane,
    SkinnedMesh as BrioSkinnedMesh,
    Sprite3D as BrioSprite3D,
    AnimationStateMachine as BrioAnimationStateMachine,
    ParticleEmitter2D as BrioParticleEmitter2D,
    ParticleEmitter3D as BrioParticleEmitter3D,
    StaticBatch as BrioStaticBatch,
    Text as BrioText,
    NineSlice as BrioNineSlice,
    RepeatedSprite as BrioRepeatedSprite,
    Light2D as BrioLight2D,
    Shape2D as BrioShape2D,
    Transform2D as BrioTransform2D,
    Transform3D as BrioTransform3D,
    Utils as BrioUtils,
    PlatformAdapter,
    Keyboard as BrioKeyboard,
    Mouse as BrioMouse,
    Touch as BrioTouch,
    Gamepad as BrioGamepad,
    GAMEPAD_BUTTON_NAMES,
    MOUSE_BUTTON_NAMES,
    InputMap as BrioInputMap,
    Camera2D as BrioCamera2D,
    Camera3D as BrioCamera3D,
    BrioOrbitControls,
    BrioFirstPersonControls,
    BrioThirdPersonControls,
    Audio as BrioAudio,
    AudioMixer as BrioAudioMixer,
    ReverbZone as BrioReverbZone,
    SpatialAudio as BrioSpatialAudio,
    AudioEmitter as BrioAudioEmitter,
    MusicPlayer as BrioMusicPlayer,
    UI as BrioUI,
    StateStore as BrioStateStore,
    StateRegistry as BrioStateRegistry,
    DOMRoot as BrioDOMRoot,
    VirtualStick as BrioVirtualStick,
    VirtualButton as BrioVirtualButton,
    VirtualInput as BrioVirtualInput,
    LoadingTracker as BrioLoadingTracker,
    SceneLoad as BrioSceneLoad,
    SceneTransition as BrioSceneTransition,
    SceneManager as BrioSceneManager,
    Dialogue as BrioDialogue,
    UICanvas as BrioUICanvas,
    UIGroup as BrioUIGroup,
    UIPanel as BrioUIPanel,
    UILabel as BrioUILabel,
    UIImage as BrioUIImage,
    UIButton as BrioUIButton,
    UIProgressBar as BrioUIProgressBar,
    UISlider as BrioUISlider,
    UIVirtualButton as BrioUIVirtualButton,
    UIVirtualStick as BrioUIVirtualStick,
    UIWidget as BrioUIWidget,
    TextReveal as BrioTextReveal,
    parseTextMarkup,
    Light as BrioLight,
    Random as BrioRandom,
    Spring as BrioSpring,
    Spring3 as BrioSpring3,
    configureModelLoaderLimits,
    getModelLoaderLimits,
    BrioModelLimitError,
    ModelLimitError,
    Collision as BrioCollision,
    CollisionMesh as BrioCollisionMesh,
    RigidBody as BrioRigidBody,
    BrioCharacterBody2D,
    BrioCharacterBody3D,
    SpatialHash2D,
    SpatialHash3D,
    SpatialOctree3D,
    ECSWorld,
    ComponentStorage,
    ComponentMask,
    DirtyFlag,
    StorageLayoutFlag,
    VisualFlag,
    BrioAssetIdTable,
    Serializer as BrioSerializer,
    BrioSaveFileError,
    Storage as BrioStorage,
    StorageQuotaError as BrioStorageQuotaError,
    Renderer as BrioRenderer,
    Canvas2DBackend,
    WebGL2Backend,
    RenderSubmission,
    BrioRenderTarget,
    BrioBloom,
    BrioColorGrading,
    BrioFXAA,
    BrioDither,
    BrioPixelate,
    BrioScreenEffect,
    BrioVignette,
    Console as BrioConsole,
    Debugger as BrioDebugger,
    BrioProfiler,
    BrioVec2,
    Vector2,
    BrioVec3,
    Vector3,
    BrioQuat,
    Quaternion,
    Matrix4,
    Math as BrioMath,
};

/**
 * Default namespace object bundling every value export of BrioJS, keyed by its name without the `Brio` prefix
 * (`Brio.Game` is `BrioGame`). `tests/base/DefaultExport.test.ts` keeps it in step with the named exports.
 *
 * @deprecated Use named imports (`import { BrioGame, BrioObject2D } from "@brio-js/core"`), which tree-shake. The
 * default object keeps every export in the bundle and is removed in 1.0. The prefixed keys `BrioAssetIdTable`,
 * `BrioVec2`, `BrioVec3` and `BrioQuat` are deprecated as well: use `AssetIdTable`, `Vec2`, `Vec3` and `Quat`.
 */
const Brio = {
    Game,
    GameState,
    Scene,
    Layer,
    Viewport,
    Timer,
    TileMap,
    Sprite,
    Atlas,
    Texture,
    TextureRegistry,
    SpriteSheet,
    Animation,
    SpriteAnimator,
    Tween,
    AnimationClip,
    Animator,
    Pose,
    Skeleton,
    Skin,
    Easing,
    Mesh,
    Material,
    Shader,
    Model,
    OBJLoader,
    GLBLoader,
    GLTFLoader,
    Object2D,
    Object3D,
    InstancedMesh,
    LOD,
    RasterPlane,
    SkinnedMesh,
    Sprite3D,
    AnimationStateMachine,
    ParticleEmitter2D,
    ParticleEmitter3D,
    StaticBatch,
    Text,
    Environment,
    Font,
    BitmapFont,
    BitmapText,
    Palette,
    NineSlice,
    RepeatedSprite,
    Light2D,
    Shape2D,
    Transform2D,
    Transform3D,
    Utils,
    PlatformAdapter,
    Keyboard,
    Mouse,
    Touch,
    Gamepad,
    InputMap,
    Camera2D,
    Camera3D,
    Audio,
    AudioMixer,
    ReverbZone,
    SpatialAudio,
    AudioEmitter,
    MusicPlayer,
    UI,
    StateStore,
    StateRegistry,
    DOMRoot,
    VirtualStick,
    VirtualButton,
    VirtualInput,
    LoadingTracker,
    SceneLoad,
    SceneTransition,
    SceneManager,
    Dialogue,
    UICanvas,
    UIGroup,
    UIPanel,
    UILabel,
    UIImage,
    UIButton,
    UIProgressBar,
    UISlider,
    UIVirtualButton,
    UIVirtualStick,
    UIWidget,
    TextReveal,
    parseTextMarkup,
    Light,
    Random,
    Spring,
    Spring3,
    Collision,
    CollisionMesh,
    RigidBody,
    SpatialHash2D,
    SpatialHash3D,
    SpatialOctree3D,
    ECSWorld,
    ComponentStorage,
    ComponentMask,
    DirtyFlag,
    StorageLayoutFlag,
    VisualFlag,
    AssetIdTable: BrioAssetIdTable,
    BrioAssetIdTable,
    Serializer,
    Storage,
    StorageQuotaError,
    Renderer,
    Canvas2DBackend,
    WebGL2Backend,
    RenderSubmission,
    RenderTarget: BrioRenderTarget,
    Bloom: BrioBloom,
    ColorGrading: BrioColorGrading,
    FXAA: BrioFXAA,
    Dither: BrioDither,
    Pixelate: BrioPixelate,
    ScreenEffect: BrioScreenEffect,
    Vignette: BrioVignette,
    Console,
    Debugger,
    Profiler: BrioProfiler,
    Vec2: BrioVec2,
    BrioVec2,
    Vector2,
    Vec3: BrioVec3,
    BrioVec3,
    Vector3,
    Quat: BrioQuat,
    BrioQuat,
    Quaternion,
    Matrix4,
    Math,
    DEFAULT_LAYER_NAME,
    BRIO_QUALITY,
    TILE_MAP_LIMITS,
    GAMEPAD_BUTTON_NAMES,
    MOUSE_BUTTON_NAMES,
    OrbitControls: BrioOrbitControls,
    FirstPersonControls: BrioFirstPersonControls,
    ThirdPersonControls: BrioThirdPersonControls,
    configureModelLoaderLimits,
    getModelLoaderLimits,
    ModelLimitError: BrioModelLimitError,
    CharacterBody2D: BrioCharacterBody2D,
    CharacterBody3D: BrioCharacterBody3D,
    SaveFileError: BrioSaveFileError,
};

export default Brio;
