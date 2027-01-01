# BrioJS Roadmap and Known Issues

This page tracks what is known to be broken or limited in the current release and what is planned next. The
current plan is [`docs/plans/GAME_LIFECYCLE_PLAN.md`](./plans/GAME_LIFECYCLE_PLAN.md) (adopted 2026-11-16): the work
needed for complete 2D and 3D games (render core, skeletal animation and rigging, level of detail, WebGPU, upscaling,
particles, interface in two tiers with a React package, positional audio, physics). Its evidence is in
[`GAME_LIFECYCLE_STUDY.md`](./architecture/GAME_LIFECYCLE_STUDY.md) and
[`RENDER_QUALITY_AND_WEBGPU_STUDY.md`](./architecture/RENDER_QUALITY_AND_WEBGPU_STUDY.md), and
[the plan in `brio-js/mcp`](https://github.com/brio-js/mcp/blob/main/docs/PLAN.md) covers the `@brio-js/mcp` package, and
[`XR_STUDY_PLAN.md`](./plans/XR_STUDY_PLAN.md) plans the study of WebXR as a separate `@brio-js/xr` package. The design of the earlier work
packages it cites is in [`docs/plans/ENGINE_COMPLETION_PLAN.md`](./plans/ENGINE_COMPLETION_PLAN.md), with its evidence in
[`ENGINE_COMPLETION_STUDY.md`](./architecture/ENGINE_COMPLETION_STUDY.md). The older
engineering checklist lives in [`TODO.md`](../TODO.md); architecture decisions are in
[`docs/adr/`](./adr/).

The "Planned next" and "Later" lists below predate the current plan; the plan's order of work replaces them until
the maintainers choose the scope of the next version. Items merged into `develop` after a release are listed under
"Done on `develop`".

Last updated: 2027-01-01 (v0.11.0).

## Known issues

| Area                 | Issue                                                                                                                                                                                                                                | Workaround                                                                                                                                  |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Input                | Gamepad buttons pressed and released between two polls are missed (the Gamepad API has no button events); polls latch edges until the end of the frame.                                                                              | Use `isDown()` for gamepad actions that must not be missed.                                                                                 |
| Physics              | Rigid bodies (`object.body`) are separated by one pass per fixed step, not an iterative solver: stacks of bodies jitter and fast bodies can pass through thin colliders. Objects without a body are not separated.                   | Use a smaller `game.fixedTimestep` for fast bodies; for objects without a body, call `BrioCollision.resolveCollision()` in `fixedUpdate()`. |
| Save states          | `game.saves` restores a save after a reload by matching objects by name; objects created only at run time come back as plain `BrioObject2D` / `BrioObject3D`.                                                                        | Register such objects from `load()`, or recreate them from the `warnings` of `load()`.                                                      |
| Canvas2D 3D fallback | Triangles are depth-sorted by centroid (Painter's Algorithm, no z-buffer), so large triangles such as a 2-triangle ground plane can cover objects standing on them.                                                                  | Subdivide large surfaces: `BrioMesh.createPlane(name, w, d, segments)`. GPU backends are not affected.                                      |
| Canvas2D 3D fallback | No texture sampling: textured materials render with their base color.                                                                                                                                                                | Use the WebGL2 backend (the default where available).                                                                                       |
| Tile maps            | Isometric/hexagonal maps, infinite maps, compressed Tiled data and `.tmx` files are not supported.                                              | Export orthogonal maps as JSON with CSV layers.                                                                        |
| Text                 | A web font that comes from the page and not from a `BrioFont` is measured with the fallback font until it loads.                                                                                                                  | Await `document.fonts.load()` before `game.load()`.                                                                                         |
| Scenes               | `game.setScene()` for a scene with `preload()` / `load()` completes asynchronously.                                                                                                                                                  | `await game.ready()` before touching the scene content.                                                                                     |
| Packaging            | ESM only: `require("@brio-js/core")` from CommonJS fails.                                                                                                                                                                            | Use `import` (or `await import("@brio-js/core")` from CommonJS).                                                                            |
| Bundle size          | The 3D backends and model loaders are split out, but `BrioGame` still references the 3D objects, physics, animation and spatial audio, so a 2D-only game starts with about 161 kB gzip, as much as a 3D one; the backend adds 45 kB. `tests/bundle/` keeps these numbers from growing unseen. Bundlers that split code by file reachability (esbuild) also put `WebGL2Backend` and the model loaders into the start, because the package root exports them. | None yet; see "Before 1.0". |

## Before 1.0

- **Public API surface review (open).** Everything exported from `src/index.ts` becomes a SemVer contract at 1.0.
  Today the package root also exports engine internals that games rarely need: `ECSWorld`, `ComponentStorage`,
  `ComponentMask`, `DirtyFlag`, `StorageLayoutFlag`, `Canvas2DBackend`, `WebGL2Backend`, the model loaders
  (`GLBLoader`, `GLTFLoader`, `OBJLoader`), `TextureRegistry`, `BrioUtils`, `PlatformAdapter`, the CSS helper types
  and the debug overlay types (`CanvasFPSPosition`). Before 1.0 each one is either kept as public API, marked
  `@experimental`, or moved to a subpath export (for example `@brio-js/core/internals`). The same review decides
  whether `BrioGame` gets typed asset and object names (generics) and whether 2D games can drop the remaining 3D
  classes from their bundle (a `@brio-js/core/3d` subpath or an injected 3D module).
- **Visual regression for every example in Firefox and WebKit in CI** (they run opt-in today).

## Planned next

- **WebGPU on real devices**: the backend is implemented and first in the cascade; measure it on hardware GPUs and run
  the visual tests in Firefox and Safari, which have only run on a software GPU in Chromium. Steps:
  [WebGPU study, section 10.2](architecture/WEBGPU_BACKEND_STUDY.md).
- **UI widgets** on the `"ui"` layer (buttons, panels, bars) with keyboard/gamepad focus, built on `BrioText`.
- **Unified render stats** across backends (programs and GPU memory; 3D draw calls and triangles are in
  `game.renderStats` since v0.5).

## Later

- Joints between bodies.
- The MCP server for agentic game authoring (the scene documents that it needs are done)
  ([ADR-0006](./adr/0006-mcp-agentic-game-authoring.md)).
- Networking and PWA packaging.
- WebXR (virtual and mixed reality): under study, see [`XR_STUDY_PLAN.md`](./plans/XR_STUDY_PLAN.md).

## Done on `develop`

- Second texture coordinates and tangents of meshes, from glTF or from code (R-02, R-03).
- Shaders compiled before a scene is seen, with progress; shaders that shade each light in their own way, and that read
  textures of their own (most of R-04).
- Four reference examples, each played by a test from start to end and replayed: a 3D platform game, a dense 3D level, a 2D
  action game and a visual novel (X-04).
- Blend spaces of two values, characters turned by their clips, and poses computed less often for small characters (A-05).
- Scenes as JSON documents, with a JSON Schema, written back and edited while the game runs (C-06).
- Worlds that load around the player, cell by cell, with a budget per frame (C-07).

## Done in v0.11.0

The details are under `[0.11.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- Light from the surroundings and a sky, from a panorama or from code (R-05).
- Sprites that bend, shaders that react to objects, and shader parameters of the whole game (T-05).
- Shadows that follow the shape a shader gives an object, and the holes of cut-out materials (R-07).
- Scene transitions drawn by a shader, with a ready-made dissolve that can follow an image (C-03).
- Touch sticks and buttons drawn in the game, next to the HTML ones (U-06).
- One quality setting for the whole game, budgets for the size of the bundle, and a guide to an installable game (X-03).

## Done in v0.10.0

The details are under `[0.10.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- Camera effects (R-06): bloom, vignette, color grading, pixelation and custom screen shaders over a float image with
  tone mapping in one pass.
- Anti-aliasing modes (Q-03): `antialias: "msaa" | "fxaa" | "none"`.
- Low-fidelity rendering kit (R-13): `shading: "vertex"`, `BrioDither`, the include `<brio/retro>` and an example, on top
  of a `clip()` hook, varyings, texture access and includes for surface shaders (part of R-04).
- Shadows of point and spot lights, cascades for directional lights, and shadow maps that are drawn only when something in
  them changes (R-07, without the `vertex()` hooks in the shadow pass and without PCSS).
- Texture options per axis and per filter, textures from pixels, and the samplers of glTF models (R-02).

## Done in v0.9.0

The details are under `[0.9.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- 2D lights and normal maps on sprites.
- Canvas widgets: menus and HUDs drawn in the game, for the mouse, touch, the keyboard and gamepads.

## Done in v0.8.0

The details are under `[0.8.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- 3D particles that face every camera (`BrioParticleEmitter3D`).
- Morph targets, set by hand or animated, from glTF files or made in code.
- Vertex colors, meshes whose vertices change, capsules and toruses.
- Toon shading.
- Lights in checkpoints and saves.
- `shader.onCompile()` and the shader lab example.

## Done in v0.7.0

The details are under `[0.7.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- Several scenes at once (`game.scenes`): additive loads, unloads, pause menus over a level.
- Scene transitions with a fade, a wipe, an iris or a drawing of the game, and loading scenes.
- 3D cameras that draw into an image, for minimaps, mirrors and screens.
- Reverb zones, and sounds muffled behind walls.
- Normal, metallic-roughness, occlusion and emissive maps, blended textures, and the glTF materials that use them.
- Nine-slices, repeated sprites, 2D shapes, bitmap fonts, color palettes and fonts loaded with the assets.
- Turned and animated tiles, and tile maps with several sheets.
- Asset loading with progress by bytes, retries, placeholders and reference counts (`game.loading`, `game.loadAssets()`).
- Render scale and dynamic resolution for 3D passes, integer scaling and pixel snapping for pixel art.
- Level meshes, capsules and turned boxes as 3D colliders (`object.addMeshCollider()`, `collision.oriented`).
- Models saved as glTF (`model.toGLB()`), and rigs made in code (`BrioSkinBinder`).
- Procedural animation: two-bone inverse kinematics, look-at, spring bones and `BrioSpring`.

## Done in v0.6.0

The details are under `[0.6.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- Lights attached to objects and glTF lights.
- 3D sprites, 3D cameras between 2D layers and 3D props in 2D games.
- 2D particles, tint, additive blending and layers sorted by feet.
- Animation state machine, blend spaces, root motion, update rate and tools for clips.

## Done in v0.5.0

The details are under `[0.5.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- WebGPU backend, first in the cascade of `renderBackend: "auto"`.
- Skeletal animation: skins, clips and `BrioAnimator`, from glTF files or from code.
- Level of detail, cull distances, render layers and sectors, and up to 64 point and spot lights per view.
- 2D and 3D of a frame drawn into one GPU picture, custom shaders on 2D objects, raster planes and layer scaling.

## Done in v0.4.0

The details are under `[0.4.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- Render core: render contract v2 (`beginPass`, `submit`, `endPass`, `present`, `capabilities`, `stats`,
  `release`, `finish`), with one composite per source instead of one per pass, and render targets
  (`BrioRenderTarget`). Backends written against the first contract keep running as `LegacyRenderBackend`.
- 2D on the GPU: sprites of `"dynamic"` and `"ui"` layers draw as instanced quads on WebGL2 (`renderer2D`, `"auto"`
  by default).
- Scale: automatic instancing (`game.rendering.autoInstancing`, on by default), `BrioInstancedMesh` with per-instance
  tints and grid culling, and `BrioStaticBatch` for props placed once.
- Assets: glTF files compressed with meshoptimizer through the `@brio-js/core/meshopt` entry point.
- Hooks for immersive rendering: `game.frameDriver`, camera `views` with one shadow map per frame for all views, and
  `WebGL2Backend.setPresentationTarget()`, used by the `@brio-js/xr` package (not published yet).
- Fixes: culling of sheared objects, shadows of casters out of view, a second press before the next frame in
  `BrioInputMap`, and allocations of a moving camera and of the shadow pass.

## Done in v0.3.0

The details are under `[0.3.0]` in [`CHANGELOG.md`](../CHANGELOG.md).

- 3D look: point and spot lights, metallic-roughness (`"standard"`) shading with emissive materials, directional
  shadow maps, tone mapping, exposure and fog per camera, custom GLSL hooks (`BrioShader`), texture filter and wrap
  modes, and a visible error material for shaders that fail to compile.
- Animation and logic: `BrioTween` with `BrioEasing`, per-object sprite clips (`BrioSpriteAnimator`), systems with
  frame phases (`game.systems`), a command buffer for structural ECS changes, and an error boundary in the frame loop.
- Audio: positional 2D and 3D sound (`game.audio.playAt()` / `playOn()`), music with crossfades and loop regions
  (`game.music`), ducking, custom buses and a voice budget with virtual voices.
- Interface: state stores, requests and notices (`game.state`, `game.ui`), DOM roots over the canvas, touch controls
  (`BrioVirtualStick`, `BrioVirtualButton`), and a dialogue runner with text reveal (`BrioDialogue`,
  `BrioTextReveal`), shown by the new `2d-visual-novel` example.
- Storage v2: per-game namespaces, OPFS files, file export and import, batched IndexedDB access and quota handling.
- Tools: input injection, recording and replay, a profiler with a stats overlay, 3D wireframe and bounds views, frame
  capture on every backend, and scripted benchmarks (`npm run bench`).
- glTF: correct accessor decoding (signed, normalized, sparse), `KHR_mesh_quantization`, extension decoders
  through `BrioModel.registerExtension()`, and the scene tree (nodes and hierarchy) with load limits.
- Physics: rigid bodies simulated in the ECS fixed phase (`object.body`), queries (`game.physics` raycasts, overlaps
  and shape casts, `game.pick`) and character bodies (`BrioCharacterBody2D` / `BrioCharacterBody3D`).
- Cameras: orbit, first-person and third-person controllers, 3D follow and shake.
- Saves: `game.saves` with slots, migrators, `.briosave` files and restore after a reload.
- Rendering core: a shared render list with packed sort keys.
- Quality: `BrioConsole` diagnostics, prefixed public names with deprecated aliases, and a type gate that rejects
  `any` and checker bypasses in the engine, tests, end-to-end specs and showcase (now `brio-js/playground` and `brio-js/website`).

## Done in v0.2.0

- Engine-drawn text (`BrioText`), collision events, tile map rendering with Tiled import, `BrioInputMap`, Pointer
  Lock, high-DPI rendering, `resize()` and `useFullScreen("fit")`, load progress, asset unloading and scene removal
  with reference counting, per-object 3D frustum culling, generic `instantiate()`, complete checkpoints, snapshot
  format v3, on-demand 3D backends and model loaders, and a Playwright end-to-end suite (Chromium in CI, Firefox and
  WebKit opt-in) that also covers WebGL context loss.

## Recently fixed (v0.1.0)

- The renderer cascade now tries the next backend when one fails to initialize, instead of jumping to Canvas2D.
- `BrioMesh.createSphere` produced clockwise triangles, so spheres rendered inside-out under backface culling.
- The Canvas2D rasterizer now clips triangles against the near plane (vertices behind the camera no longer project
  mirrored across the screen).
- `BrioCamera2D.follow` smoothing no longer depends on the frame rate.
- Meshes and materials of different models no longer collide in the shared registries (names are namespaced as
  `"<model>/<name>"`).
- Child parts created by `BrioModel.instantiate` are registered in the ECS and covered by checkpoints.
- Model loaders reject hostile files (oversized buffers or images, out-of-bounds accessors, cyclic node graphs).
