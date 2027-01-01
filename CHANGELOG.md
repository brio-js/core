# Changelog

All notable changes to BrioJS are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).
While the major version is `0`, minor releases may include breaking changes.

## [Unreleased]

### Added

- **Scenes as JSON documents** (C-06), in a separate entry, `@brio-js/core/documents`. `sceneFromDocument()` makes a scene from a
  file with its assets, layers, cameras, lights, objects, prefabs and sectors, after checking all of it: a document with a
  mistake makes nothing and lists every problem with its path. `sceneToDocument()` writes a scene back, and one that did not
  change gives the same text. `applySceneDocument()` changes a running scene to a new version of its file and says what only a
  new scene can show. Code still decides what things do, and finds them by name. The JSON Schema for editors and tools is
  `@brio-js/core/scene.schema.json`.
- **Worlds larger than what is loaded** (C-07), in a separate entry, `@brio-js/core/streaming`. `BrioWorldStreamer` opens the
  cells of a world near the player and frees the far ones, by distance or by links such as the doors of a building. Each cell
  is a scene, or one made from a document; its objects are added a few per frame, and it is shown when it is complete.
  `gridCells()` cuts a world into equal cells, in 2D or 3D.
- `camera.bounds`, `camera.followLerp` and `camera.deadzone` of a `BrioCamera2D`, and `sectors.describe(name)`, give back what
  `setBounds()`, `follow()` and `define()` were given.
- Example `3d-scene-document`: a harbor written as JSON that changes while you edit it.
- **Second texture coordinates** (R-02): `mesh.setUVs2()` gives a mesh a second layout, and `material.uvs2Maps` names the maps
  that read it, such as occlusion or light baked for one room over walls whose texture repeats. glTF `TEXCOORD_1` and the
  `texCoord` of each texture are read and written.
- **Tangents** (R-02, R-03): `mesh.computeTangents()` or `mesh.setTangents()` make a `normalMap` use the frame it was baked in,
  which removes the facets on smooth, coarse meshes. glTF `TANGENT` is read and written. Meshes without tangents draw as before.
- **Shaders ready before they are seen** (R-04): `await game.compileShaders()` compiles what the open scenes need, or a loaded
  scene that waits (`{ scene: "level_2" }`), and sends its meshes and textures to the GPU, so nothing stops when it opens or
  when something new comes into view. Out of view and hidden objects count, `objects` adds prefabs, and `onProgress` feeds a
  loading bar. Where the browser compiles in the background, the page goes on meanwhile.
- **Your own shading** (R-04): a `"surface"` shader can define `light(BrioSurface, BrioLight)`, called for each light with its
  direction, color and shadow, in place of the built-in shading: ramps with colors of their own, hair, skin, cloth.
- **Textures of a shader** (R-04): the hooks of a `"surface"` shader can declare up to 4 textures, and `material.parameters` or
  `game.shaderGlobals` give them a `BrioTexture`. `// @linear` reads heights, masks and noise without color conversion.
- **Blend spaces of two values** (A-05): `animator.addBlendSpace()` takes clips at `[side, forward]`, and the three around the
  value of `setBlend(name, side, forward)` are mixed. A state of `BrioAnimationStateMachine` can name two parameters in `blend`.
- **Turning by root motion** (A-05): `animator.setRootMotion({ bone, turn: true })` turns the character with its clip, for
  turns on the spot and walks along a curve; `animator.rootTurn` gives the angle to games that turn a body themselves.
- **Update rate by size** (A-05): `animator.updateRates` poses characters that are small on screen less often.
- `world.query()` finds entities with a collider or a body (`ComponentMask.COLLIDER`, `ComponentMask.RIGIDBODY`), which objects
  set while they have a `collision` or a `body` (P-01).
- Built-ins of `"surface"` shaders: `UV2` in both hooks and `TANGENT` in the vertex hook.
- Example `2d-visual-novel` fits the screen of a phone and is read with taps, and a recording of its input has the clicks (X-04).
- Example `3d-dense-level` (X-04): a walk through a night market of three districts that load on the way, with thousands of
  instanced parts, a light and a sound for every stall, and only the rooms in sight drawn.
- Example `2d-action` (X-04): a side-scrolling action game by night, with lamps to light, reeds that bend, and a 3D crystal
  between the layers.
- Example `3d-platformer` (X-04): a whole 3D platform game with the movement rules in a file to copy: coyote time, jump buffer,
  jumps of different heights, wall slides, wall jumps and a dash.

### Fixed

- A replay (`game.input.replay()`) handles the requests that the game itself sends, in `update()`, a handler or a listener, once.
  They were recorded and also sent again, so a dialogue that advanced from a handler skipped lines. What focus navigation
  presses is also done once.
- The examples in the documentation of `BrioFirstPersonControls` and `game.physics.pick()` called `game.mouse.onClick()`, which
  does not exist.
- `game.renderFrame()` clears the canvas first when it is called on its own, for a paused game. Things that had moved were left
  behind where the picture is transparent.
- A `BrioCharacterBody3D` with a capsule that was put exactly on the floor, without the gap a move leaves, could not walk.
- The box collider that `model.instantiate()` makes covers the model. It was moved by half the size of the model, because its
  middle was passed where a collider takes its smallest corner. Code that corrected the place by hand has to drop that.
- A material that does not blend covers what is behind it whatever the alpha of its texture or of `surface()`, as `alphaMode:
  "opaque"` and `"mask"` say. Translucent pixels of the texture let the page, or the frame before, show through the canvas.

## [0.11.0] - 2027-01-01

Code written for 0.10 needs no change, unless a shader of its own uses one of the new built-in names for something else:
`spriteToWorld` and `worldToSprite` in the `"canvas"` domain, `WORLD_MATRIX` in the vertex hook of the `"surface"` domain, and
names that start with `BRIO_INFLUENCE`. `@brio-js/xr` needs 0.1.0-beta.8 or later with this version.

### Added

- **Light from the surroundings** (R-05): `camera.environment = new BrioEnvironment("env_harbor", "harbor.hdr")` lights the
  scene of a `BrioCamera3D` from all sides with a panorama, and shows it in shiny surfaces (`shading: "standard"`), sharp in
  a mirror and blurred in a rough metal. It reads Radiance files (`.hdr`), PNG, JPEG and WebP.
  `BrioEnvironment.studio()`, `.gradient()` and `.fromData()` need no file. `camera.environmentIntensity` dims it.
- **Sky** (R-05): `camera.sky` draws a `BrioEnvironment` behind the scene, in place of `clearColor`. WebGPU and WebGL2;
  `Canvas2DBackend` takes only the diffuse light, and says so once.
- **Sprites that bend** (T-05): `object.meshSprite = { columns: 1, rows: 8 }` draws a sprite as a grid, so that the
  `vertex()` hook of a `"canvas"` shader can bend it. Sprites without it cost what they did.
- **Things that react to the player** (T-05): `game.interaction.add(player, { radius: 48 })` tells the shaders where an object
  is, how far it reaches and how fast it moves. They read it as `BRIO_INFLUENCES`, in the `"canvas"` and `"surface"` domains,
  or through the new include `<brio/sway>`, which bends grass with the wind and away from those objects. The 16 nearest to
  the camera count, for 2D and for 3D, in one buffer write per frame.
- **Shader parameters of the whole game** (T-05): `game.shaderGlobals.set("uWind", 12)` reaches every shader that declares
  `uWind`. A material or an effect with a parameter of that name keeps its own.
- Built-ins of shaders: `spriteToWorld()` and `worldToSprite()` in both hooks of the `"canvas"` domain, and `WORLD_MATRIX` in
  the vertex hook of the `"surface"` domain.
- **Shadows of bent and cut-out surfaces** (R-07): an object that the `vertex()` hook of a `BrioShader` bends casts the shadow
  of its bent shape, and a material with `alphaCutoff` casts the holes of its texture. Shadow maps with a bent object are drawn
  every frame; `shadow: { autoUpdate: false }` holds them. WebGPU and WebGL2.
- **Quality settings** (X-03): `game.rendering.quality = "low" | "medium" | "high"`, or `BrioQualitySettings` of your own, for an
  options menu. It lowers the resolution, the shadow maps, the level of detail and the effects on top of what the game asks for,
  and changes only the picture. `BRIO_QUALITY` holds the settings behind the names.
- Guide [From an empty folder to an installable game](./docs/guides/SHIP_A_GAME.md) (X-03): a build that installs from the browser
  and runs without a network, a desktop program with Electron and a mobile project with Capacitor.
- **Touch controls drawn in the game** (U-06): `BrioUIVirtualStick` and `BrioUIVirtualButton`, widgets of a `BrioUICanvas` that drive
  the same `{ device: "virtual", control }` bindings as the HTML ones. `floating: true` brings the stick under the finger. Their
  looks are `virtualStick` and `virtualButton` of the theme.
- **Scene transitions drawn by a shader** (C-03): `type: "dissolve"` covers the canvas in patches, or in the order of the gray levels of a
  sprite (`image`), with a soft edge (`softness`). `type` also takes a `BrioMaterial` with a `"canvas"` shader, which reads `uCover` and
  `uRevealing`. Without the GPU 2D renderer they fade.
- Example `2d-meadow`: a walk through grass and flowers that bend, with flowers that swing on after a touch.

### Fixed

- Objects of one material could be drawn together although only some of them receive shadows (`receiveShadow`), and then all
  looked like the first. The order of the draws left out the features added in 0.8 to 0.10.
- With two fingers on one slider of a canvas interface, only the first moves it.
- A `BrioShader` that fails to compile is reported once per version, and not once for each kind of mesh that uses it.

## [0.10.0] - 2027-01-01

Code written for 0.9 needs no change, unless a surface shader of its own uses one of the new built-in names for something
else: `RESOLUTION`, `UV` in the vertex hook, or `COLOR`, `MAP_SIZE`, `sampleMap` and `sampleMapLevel` in the fragment hook.
`@brio-js/xr` needs 0.1.0-beta.7 or later with this version.

### Added

- **Shadows of lamps** (R-07): `castShadow: true` on a `"point"` or `"spot"` light. A view has up to 16 shadow maps, tiles of
  one texture: a spot takes one and a point light six. The lights that do not fit, in the order of the scene, light without a
  shadow, and the console says so once. WebGPU and WebGL2.
- **Cascades** (R-07): `shadow: { cascades: 3, range: 80 }` on a directional light lays up to four shadow maps one after the
  other away from the camera, so that shadows are sharp nearby and still there far away. `1`, the default, keeps the box
  around the camera target.
- **Shadows that stand still** (R-07): `shadow: { autoUpdate: false }` keeps the shadow of a light as it was drawn until
  `light.updateShadow()`, which draws it again.
- **Texture options** (R-02): `wrapU` and `wrapV` wrap an image in its own way along each axis, and `"mirror"` is a third
  wrap mode; `minFilter` and `magFilter` separate how an image looks from afar and up close, and `mipmaps` turns its smaller
  copies on or off. `filter` and `wrap` still set everything at once.
- **Textures from pixels** (R-02): `BrioTexture.fromData(label, data, width, height)` for lookup tables, noise and anything
  else a game computes.
- **Camera effects** (R-06): `camera.effects = [new BrioBloom(), new BrioVignette()]` on a `BrioCamera3D`. Ready-made ones
  are `BrioBloom` (light spreads around lamps and highlights), `BrioVignette`, `BrioColorGrading` (a lookup table image) and
  `BrioPixelate`. A camera with effects draws into an image that keeps light brighter than white, so what glows is what
  shines. WebGPU and WebGL2; `Canvas2DBackend` draws without them and says so once. A camera without enabled effects draws
  as before and allocates nothing.
- **Your own effects** (R-06): `new BrioScreenEffect({ shader })` with a `BrioShader` of `domain: "screen"`, which reads
  the picture with `sampleScreen()` and an image with `sampleImage()`. `stage: "scene"` runs it on the light of the scene,
  before tone mapping; `"picture"` after it, at the resolution of the 3D pass; `"display"`, the default, on the finished
  picture.
- **Anti-aliasing modes** (Q-03): `antialias` in the game configuration. `"msaa"`, the default, is what games had;
  `"fxaa"` smooths the picture of every 3D camera in one pass; `"none"` draws hard edges. `BrioFXAA` is the same pass as an
  effect of one camera.
- **Look of old consoles** (R-13): `shading: "vertex"` computes the lights at the vertices, `BrioDither` draws the picture
  with few colors mixed by a pattern of dots, and the shader include `<brio/retro>` has vertex snapping, texture
  coordinates without perspective and three-point texture filtering. Each is used on its own; the example `3d-retro-room`
  has a switch for each one.
- **More for surface shaders** (R-04): a hook `void clip(inout vec4 position)` after the projection, values that go from the
  vertex hook to the fragment hook (`varying` in GLSL, `struct BrioVaryings` in WGSL), and the built-ins `RESOLUTION`, `UV`
  (vertex hook), `COLOR`, `MAP_SIZE`, `sampleMap()` and `sampleMapLevel()`, which read the texture of the material.
- **Shader includes** (R-04): a line `#include <name>` in a hook of any domain brings code that shaders share, registered
  with `BrioShader.registerInclude()`. Errors keep the lines of the hook.
- The factory of `BrioRenderer.registerBackend()` receives the options of the game (`RenderBackendOptions`), and
  `RenderCapabilities.effects` and `RenderPassDescriptor.effects` are part of the render contract.

### Changed

- glTF models keep the samplers of their textures (R-02): an image that the file clamps, mirrors or draws without smoothing
  looks like that in the game too. Until now every one of them was tiled and smoothed. `toGLB()` writes them back.
- A shadow map is drawn again only when something in it or its light changed: a scene at rest draws no shadows after its
  first frame, and an object that moves redraws only the maps it is in.
  The map of a directional light follows the camera, so a camera that moves draws it.

## [0.9.0] - 2026-12-31

Code written for 0.8 needs no change. `@brio-js/xr` needs 0.1.0-beta.6 or later with this version.

### Added

- **2D lights** (T-04): `BrioLight2D` is an object that lights the sprites, texts, shapes, particles, tile maps and raster
  planes of a layer. `"point"` lights shine around their place, up to 16 per layer and view, and `"global"` ones set the
  color of the whole layer, as for night. They add, subtract or mix (`blend`). `layerMask` and `layer.lightMask` choose
  which layers a light reaches; `"ui"` layers take none by default. WebGPU and WebGL2; `Canvas2DBackend` draws global lights
  only. Without lights nothing changes.
- **Normal maps of sprites** (T-04): `sprite.normalMap`, `sheet.normalMap` and `atlas.normalMap` give an image a relief that
  point lights show, also when the sprite is turned or mirrored.
- **Canvas widgets** (U-02): `BrioUICanvas` draws menus and HUDs in the game itself, with `BrioUIPanel`, `BrioUILabel`,
  `BrioUIImage`, `BrioUIButton`, `BrioUIProgressBar`, `BrioUISlider` and `BrioUIGroup`, which lays out columns, rows, grids
  and anchored widgets. A theme sets fonts, colors and nine-slice images. They answer to the mouse, several fingers, and
  the actions of `game.ui.focusNavigation` for the keyboard and gamepads, and are part of captured frames on every backend.
  A press on one does not reach `game.mouse`, `game.touch` or the actions of the game.
- `store.bind(key, map?)` (U-02): the value of a state store as an option of a widget, which follows it.

### Changed

- The example `2d-star-catcher` has a pause button and a pause menu made of canvas widgets.

### Fixed

- A `BrioShape2D` that changes its size in every frame, such as a health bar, no longer reads its colors again each time,
  which made about 1 KB of garbage per shape and frame.

## [0.8.0] - 2026-12-31

Most code written for 0.7 needs no change; read "Changed" if a game loads glTF models with vertex colors or morph targets, or
moves lights and then restores a checkpoint. `@brio-js/xr` needs 0.1.0-beta.5 or later with this version.

### Added

- **3D particles** (T-03): `BrioParticleEmitter3D` emits images that face every camera, with the settings of the 2D
  emitter, a direction in space, and the shapes `"sphere"`, `"box"`, `"circle"` and `"cone"`. It hangs from any object or
  bone, and draws in one call on WebGPU and WebGL2. `Canvas2DBackend` draws the newest 1000 of each over the 3D objects.
- **Lights in checkpoints and saves** (R-12): `BrioLight.captureState()` / `restoreState()`, used by checkpoints, saves,
  `useSnapshot()` and `restart()`. A loaded save matches lights by name and makes the missing ones. Saves made before
  this version still load, and leave the lights alone.
- `shader.onCompile(listener)` (R-04): tells whether a `BrioShader` compiled, with the hook and the line of each error, on
  WebGL2 and WebGPU.
- Example `3d-shader-lab`: a shader editor for GLSL and WGSL.
- **Vertex colors** (R-03): `mesh.setColors()` gives each vertex a color that multiplies the material, and glTF models bring
  theirs (`COLOR_0`), which `model.toGLB()` writes too. WebGPU and WebGL2; `Canvas2DBackend` ignores them.
- **Toon shading** (R-03): `shading: "toon"` lights a material in plain steps, `toonSteps` of them, for a cartoon look. The
  borders are smooth, and shadows, maps and custom shaders work as with the other modes. WebGPU and WebGL2;
  `Canvas2DBackend` and `model.toGLB()` treat it as `"lambert"`.
- **Meshes that change** (R-02): after writing into `positions`, `normals`, `uvs` or `colors`, call
  `mesh.markAttributeDirty(attribute, start, count)`, and the next draw shows it. `mesh.computeNormals()` makes the normals
  again. For water, cloth and deformed ground.
- **Morph targets** (A-06): smiles, blinks and mouth shapes. glTF models bring their targets, names, default weights and
  animations; `object.setMorph("smile", 0.8)` sets a weight by hand, `getMorph()` reads it, and `morphNames` lists them. Clips
  that move weights fade, mix and layer like any other, `clip.morph()` writes one in code, and `model.toGLB()` saves them.
  `mesh.setMorphTargets()` and `mesh.morphTargetTo()` make targets without a file. Checkpoints and saves keep the weights.
  They work on every renderer, `Canvas2DBackend` included, with shadows and skinning.
- The loader limit `maxMorphTargets`.
- `BrioMesh.createCapsule()` and `BrioMesh.createTorus()` (R-02).

### Changed

- glTF models with vertex colors now show them. A model that was made for an engine that ignores them can look darker: call
  `mesh.setColors(undefined)` on its meshes.
- A `BrioShader` whose new source does not compile keeps drawing with the last one that did, instead of the built-in shader.
- glTF animations that move morph targets now play. They were left out with a warning in `model.warnings`.
- WebGL2 and WebGPU free the buffers of a mesh that no code holds any more.
- Restoring a checkpoint and `restart()` undo changes to lights, and remove the lights added since, as they do with
  objects. Lights kept their current state before. Return the lights of a level from `load()` to keep them on restart.

## [0.7.0] - 2026-12-31

Most code written for 0.6 needs no change; read "Changed" if a game uses glTF models, changes `game.scenes` directly, or
preloads assets twice under one name. `@brio-js/xr` needs 0.1.0-beta.4 or later with this version.

### Added

- **Procedural animation** (A-09), in a separate entry, `@brio-js/core/procedural`, whose solvers edit the pose after the
  clips from `animator.postPose()`:
  - `BrioTwoBoneIK` bends a limb so its end reaches a world point, with a `pole` for the knee or elbow, a `weight`, and a
    `normal` that tilts a foot to the ground.
  - `BrioLookAt` turns a bone to a world point within `maxYaw` and `maxPitch`, with a soft start and stop.
  - `BrioSpringBones` swings a chain of bones behind the movement of the character, for hair, tails and antennas.
- **Level meshes as colliders** (P-04): `object.addMeshCollider(BrioCollisionMesh.fromModel(model))` makes rays, casts,
  overlaps, `BrioCharacterBody3D` and bodies meet the triangles of a level, with its position, rotation and scale. The
  triangles are sorted into a bounding volume hierarchy, so a query tests the few near it.
- **Capsules and turned boxes** (P-04): the collider shape `"capsule"`, `collision.oriented` for boxes, spheres and capsules
  that turn with their object, and `game.physics.capsuleCast3D()`. `BrioCharacterBody3D` takes a capsule.
- **Render scale** (Q-01): `game.rendering.renderScale` and `camera.renderScale` draw the 3D passes with fewer pixels, down to
  a quarter per side, and enlarge them (`upscale`: `"linear"` or `"nearest"`). 2D layers, texts and the UI stay sharp.
  `game.rendering.dynamicResolution` lowers the scale while frames take too long. WebGPU and WebGL2; `Canvas2DBackend`
  draws at full resolution and says so once.
- **Pixel art on any screen** (Q-01): `game.useFullScreen("integer")` gives every logical pixel a whole number of screen
  pixels, and `camera2D.pixelSnap` draws the view and its objects at whole canvas pixels.
- `game.useFullScreen(mode, element)` follows the size of an element instead of the window.
- `renderStats.renderScale3D`.
- **Several scenes at once** (C-02): `game.scenes` is a `BrioSceneManager`. `load(name, { mode: "additive", activate })` loads
  a scene while the others run and returns a `BrioSceneLoad` with `onProgress()`, `ready`, `allowActivation()`, `done` and
  `cancel()`; `unload(name)` frees a scene and its assets; `setActive(name)` picks the scene whose cameras, sounds and
  requests come first; `push(name)` opens a pause menu over the scenes, which stop, and `pop()` closes it. `scene.order`,
  `scene.visible` and `scene.view` say how the open scenes are drawn: with `view = "active"`, a scene is drawn through the
  cameras of the active one, in the same 3D passes and with the lights of both.
- **Scene transitions** (C-03): `game.scenes.transition(name, { type, duration, color })` covers the canvas with a `"fade"`, a
  `"wipe"`, an `"iris"` or a function of yours, changes the scene behind it and uncovers it. `loading` names a scene to show
  while the new one loads, and the actions of `game.input` report nothing meanwhile unless `blockInput` is `false`. When the
  new scene cannot be loaded, the old one shows again and `done` rejects.
- `game.input.blocked` makes every action report nothing, for cutscenes.
- **Cameras that draw into an image** (P-05): `camera3D.renderTarget` for minimaps, mirrors and screens; a material shows the
  image of the same frame with `target.texture()`. WebGPU and WebGL2; `Canvas2DBackend` leaves these cameras out and says so
  once.
- **Reverb zones** (S-04): positional sounds inside a `BrioReverbZone` (`game.audio.addReverbZone()`) echo, with `decay`,
  `damping`, `wet` and a `fade` around the zone. The echo is made in code, so it needs no file.
- **Sounds behind walls** (S-04): sounds played with `occlusion: true` are muffled while a solid collider stands between them
  and the listener. `game.audio.occlusion` has the collision `groups`, the `cutoff` and the `interval` between checks.
- **Material maps** (R-03): `normalMap` with `normalScale`, `metallicRoughnessMap`, `occlusionMap` with
  `occlusionStrength`, and `emissiveMap`, on WebGL2 and WebGPU. Normal maps need no tangents. `Canvas2DBackend` ignores
  them, as it ignores `texture`.
- **Blended textures** (R-03): `material.alphaMode` is `"opaque"`, `"mask"` or `"blend"`. A blended material mixes each pixel
  by its alpha and is drawn after the opaque ones, from back to front.
- glTF materials (R-03): the loader reads every core texture, `KHR_materials_unlit` and `KHR_texture_transform`, and
  `model.toGLB()` writes the new maps. The option `shading` of `BrioModel` chooses the shading of the materials.
- **2D visuals** (T-02):
  - `BrioNineSlice` gives a panel or a button any size with borders that do not stretch (`insets`, `fill: "repeat"`,
    `center`, `borderScale`).
  - `BrioRepeatedSprite` fills an area with copies of a sprite and scrolls them (`scroll()`, `offset`, `tileScale`). Only the
    copies on screen are drawn.
  - `BrioShape2D` draws rectangles, with round corners too, circles, ellipses, lines and polygons with `fill` and `stroke`.
  - `BrioBitmapFont` and `BrioBitmapText` draw text with the characters of an image, from a grid or a BMFont description
    (text, XML or JSON) with one image, with kerning, alignment, line breaks and a whole `scale`.
  - `BrioPalette` shows colors of an image as others: `object.palette` swaps them, and `cycle()` moves them for water, lava
    and lights.
  - `BrioFont` loads a font file in `preload()`, so texts are measured and drawn with it from the first frame.
- **Tile maps** (T-02): turned tiles (`setTile(col, row, id, { x, y, diagonal })`, `getTileFlip()`), several sheets
  (`addTileset(sheet, firstId)`) and animated tiles (`animateTile(id, frames)`). `BrioTileMap.fromTiled()` reads all three;
  `tilesets` gives it the sheets in the order of the file.
- Checkpoints, saves and `game.restart()` cover every open scene, and leave out those opened with `push()`.
- **Loading that can be followed and survives errors** (C-01): `game.loading` lists what is loading with its bytes, tries and
  errors, `ratio` and `on("start" | "progress" | "end" | "error")`. `retries` and `retryDelay` try again after a network
  failure, `onError = "placeholder"` goes on with a magenta image or box, or with silence, and `urlModifier` changes the
  URL of every file. `game.preload()` and `scene.preload()` take `cache`, `onError` and `retries` for one load.
- `game.loadAssets(assets, { owner })` loads assets while the game runs, and `game.releaseAssets(owner)` frees those that
  nobody else asked for.
- `renderStats.memory`: geometries, textures and estimated bytes on the GPU. Backends report it in `memory` and free the
  images of 2D sprites with `releaseImage()`.
- **Models written as glTF** (A-10): `await model.toGLB()` gives the bytes of a `.glb` file with the nodes, meshes, materials
  and textures, skins, clips, lights and levels of detail of a model. Loading it gives the same data, with the events,
  `loop` and `duration` of clips too.
- **Rigs made in code** (A-08): `BrioModel.fromData()` takes `{ skeleton, skin, clips }`, so its instances have an animator,
  and `BrioSkinBinder` (`@brio-js/core/rigging`) computes which bones move each vertex of a mesh, smoothly or rigidly.
  `normalize()`, `mirror()` and `weightMesh()` edit and show the weights.
- `BrioModel.skins`.
- `BrioSpring` and `BrioSpring3`: a number or a point that follows a target like a mass on a damped spring. The motion is
  exact for any time step.
- `animator.postPose()` functions also receive the seconds since their last call.
- Example `3d-uneven-steps`: a robot whose feet land on blocks of different heights and slopes.

### Changed

- glTF models look closer to their files (R-03): a material with a metallic-roughness texture is `"standard"` instead of
  `"lambert"`, `alphaMode: "BLEND"` blends the texture instead of cutting it at half alpha, `KHR_materials_unlit` takes no
  light, and emissive textures glow. `new BrioModel(name, url, { shading: "lambert" })` keeps the earlier shading.
- `BrioModel.registerExtension()` refuses `KHR_materials_unlit`, `KHR_materials_emissive_strength` and
  `KHR_texture_transform`, which the loader now reads itself.
- `BrioTileMap.fromTiled()` draws flipped and rotated tiles as the map says, and plays its animated tiles; the flags were
  dropped before. `captureTiles()` returns twice as many numbers for a map with turned tiles.
- `game.scenes` reads like the `Map` it was (`get`, `has`, `size`, `keys`, `values`, `entries`, `forEach`, iteration), but has
  no `set`, `delete` or `clear`: use `game.addScene()` and `game.removeScene()`.
- `game.setScene()` called during a frame, for a scene that is already loaded, takes effect when the frame ends.
- A scene stopped with `scene.pause()` also stops its physics, animators and particles, and reports no contacts.
- An asset preloaded again under the same name from the same file is not loaded again: the loaded one is used (`cache:
  "reuse"`). Pass `cache: "ignore"` for the behavior of 0.6.
- `BrioSprite`s of one `src` share their image, with sprite sheets and atlases too, so the GPU keeps one copy. Setting
  `sprite.src` now gives the sprite another `element` instead of changing the shared one.

### Fixed

- Unloading a sprite, sheet or atlas left the GPU copy that 2D sprites draw with until the browser collected the image.
- Removing a scene left on the GPU an asset hidden by another one of the same name, and removing the scene of the visible one
  took the name from the scene that still used it.
- A preload with two broken assets reported an unhandled rejection for the second one.
- A character body with a sphere or circle collider climbs ledges within `stepHeight`. Its round foot met the edge at a slant
  and took it for a wall.
- Sorting 3D objects by depth made garbage for every comparison.
- `pose.updateWorld()` inside `animator.postPose()` gave the matrices of the previous frame.

## [0.6.0] - 2026-12-31

Code written for 0.5 needs no change, unless it registers its own decoder for `KHR_lights_punctual`, which is now built
in. `@brio-js/xr` needs 0.1.0-beta.3 or later with this version.

### Added

- **Lights that follow objects** (part of R-12): `object.addLight(light)`, `removeLight()` and `object.lights`. The light
  moves and turns with the object, goes when the object is hidden or leaves the scene, and is copied with it.
  `light.parent` names the object, and `BrioLight.clone()` copies a light.
- glTF lights (`KHR_lights_punctual`, part of R-12): `model.instantiate(name, { lights: true, lightScale })` creates them
  on the objects of their nodes. The extension is built in, so `BrioModel.registerExtension()` refuses that name.
- **Sprites in the 3D world** (T-07): `BrioSprite3D` shows a `BrioSprite`, or a frame of a sprite sheet, on a quad that
  depth-tests against the 3D objects. `billboard` is `"spherical"` (default), `"cylindrical"` or `"none"`; with
  `pixelsPerUnit`, `anchor`, `lit`, `filter` and `flipX`. `BrioSpriteAnimator` takes any object with a `name` and a
  `sprite`. Pixels under half opacity are cut out, and these sprites cast no shadow. The 2D canvas backend draws them
  over the 3D objects, without depth, and warns once.
- **3D cameras between 2D layers** (T-07): `BrioCamera3D.layerOrder` places what the camera draws above the layers of that
  order and under the higher ones. Without it a 3D camera draws after every layer, as before.
- **3D props in 2D games** (T-07): `BrioCamera3D.pixelCamera` makes an orthographic camera in the pixels of a 2D camera;
  the 2D point `(x, y)` is `(x, -y, z)` in 3D.
- **Tint and additive blending of 2D objects** (part of T-02): `BrioObject2D.tint` multiplies the sprite with a color, and
  `blendMode = "additive"` adds it to what is under it. On WebGPU and WebGL2 they do not break batches.
- **Layers sorted by feet** (part of T-02): with `BrioLayer.ySort`, objects of one depth are drawn by their bottom edge, so
  characters walk behind and in front of things in games seen from above. `ySortOffset` moves the line of an object.
- **Animation state machine** (part of A-05): `BrioAnimationStateMachine` chooses the clip of a character from parameters
  (`set`, `trigger`), with states and transitions written as plain data: conditions, exit time, cross-fade, offset,
  priority and transitions from any state. It drives a `BrioAnimator`, or sprite clips with `forSprites()`.
- **Blend spaces, root motion and update rate** (part of A-05): `BrioAnimator.addBlendSpace()` and `setBlend()` mix clips along
  a value such as the speed, with their steps kept together, and the option `blend` of a state drives them from a
  parameter. `setRootMotion()` lets the clips move the character, or a body through `rootDelta`. `updateRate` poses far
  characters less often. The Skeleton Parade example jumps with Space, and a state machine chooses its clips.
- **Clip tools** (A-07): `BrioAnimationClip.subclip()`, `reverse()`, `retarget()`, `additiveFrom()`, `fromPoses()`, `toJSON()`
  and `fromJSON()`; `BrioAnimator.capturePose()`, `BrioPose.clone()` and `BrioSkeleton.toBones()`. The option `skeleton` of a
  clip rejects unknown bones while the clip is written.
- **2D particles** (part of T-03): `BrioParticleEmitter2D` emits smoke, sparks or rain by rate, by `bursts` or with
  `emit(count)`. Options for lifetime, speed, direction and spread, gravity, drag, size, color, opacity and sprite over
  the life, rotation, shape (point, circle, box), `space` and additive `blend`. It is a 2D object, so it goes on layers
  and follows a parent. `game.random` seeds it, so replays draw the same particles; they are not in snapshots. On the
  2D canvas an emitter draws at most 1000 particles.
- `SpriteDraw.tint` and `SpriteDraw.additive` (optional), for custom backends.
- `RenderPassDescriptor.keepColor` (optional), for custom backends: the pass draws over the picture and clears only the
  depth.

## [0.5.0] - 2026-12-31

### Added

- WebGPU backend (G-01 to G-04): the first tier of the cascade `WebGPU -> WebGL2 -> Canvas2D` (ADR 0001). It draws
  everything WebGL2 draws (materials, lights, shadows, fog, tone mapping, instancing, render targets, 2D sprites) with
  shaders written by hand in WGSL, and it loads on demand in its own chunk. `init()` draws and reads back one pixel, so
  a browser that has WebGPU but cannot show its frames continues with WebGL2. Devices of the compatibility level are
  used too. A lost device is replaced; when there is no new one, the game continues on WebGL2.
- `BrioShader` variants (part of R-04): `glsl` and `wgsl` options (`BrioShaderVariant`, inline or in a file), `wgsl`,
  `wgslUrl`, `hasGlsl` and `hasWgsl`. The options `fragment`, `vertex` and `url` keep meaning GLSL. A WGSL hook
  declares the parameters it reads in `struct BrioParameters { ... }`.
- `RenderBackend.onDeviceLost` and `RenderBackend.onUnsupportedShader` (optional): how a backend asks the game to move
  to the next one.
- **Skeletal animation** (A-03, A-04). glTF skins, joints and animation clips load with the model, and
  `model.instantiate()` returns a root with an `animator` (`BrioAnimator`): `play`, `crossFade`, `stop`, override and
  additive layers with bone masks, clip events, `onFinish`, a `postPose` hook, and objects attached to bones.
  `BrioSkeleton`, `BrioSkin`, `BrioPose`, `BrioAnimationClip` and `BrioSkinnedMesh` can also be built from code. WebGPU
  and WebGL2 bend vertices on the GPU, in the shadow pass too, and draw characters that share a mesh and a material in
  one instanced call, each with its own pose; Canvas2D bends them on the CPU. New loader limits: `maxAnimationChannels`
  and `maxKeyframes`.
- **Raster planes** (`BrioRasterPlane`, part of T-02): a sprite, tile map or canvas drawn as a rotating and zooming
  plane or as a floor in perspective, with a table of parameters per screen line that `onLine` can change, distance fog,
  and `project` / `unproject` / `place` to put sprites on the floor. Added to a layer with `layer.addPlane()`. Runs on
  WebGPU, WebGL2 and the 2D canvas. `renderStats.rasterPlanes` counts them.
- **Layer scaling** (part of T-02): `layer.scale` with `scaleOrigin`, `layer.zoomFactor` (how much the layer follows the
  camera zoom) and `layer.filter` (`"smooth"` or `"pixelated"`). `CameraScreenSpace2D.layer` converts coordinates of a
  scaled layer.
- **Custom shaders on 2D objects** (T-01, third slice). `BrioShader` takes `domain: "canvas"`, with hooks for sprites:
  `fragment(inout vec4 color)` and `vertex(inout vec2 position)`, and the built-ins `TIME`, `RESOLUTION`, `UV`,
  `SCREEN_UV`, `SPRITE_SIZE` and `sampleSprite()`. `BrioObject2D.material` names the material, for sprites and texts, and
  is part of copies, checkpoints and saves. Runs on WebGPU and WebGL2 (one GLSL and one WGSL variant); the 2D canvas
  draws the plain sprite and warns once. For custom backends, `SpriteDraw.material` and the `time` argument of
  `beginSprites()` are optional.
- **Level of detail** (R-09): `BrioLOD` picks simpler meshes by size on screen, with hysteresis, for each object, for
  each group of instances of a `BrioInstancedMesh`, and for each camera. glTF nodes named `<name>_LOD0`, `<name>_LOD1`,
  ... load as one object with levels. `game.rendering.lod` has `enabled`, `bias` and `maxLevel`.
- **Visibility** (part of R-10): `object.cullDistance`, `object.renderLayers` and `camera.cullingMask`, and
  `game.rendering.layerCullDistances`, a default cull distance per render layer. `renderStats` gains `objects3DTooFar`,
  `objects3DMasked` and `lodLevels`.
- glTF files with `MSFT_lod` on their nodes (R-09): the levels become a `BrioLOD`, with `MSFT_screencoverage` as the
  sizes they switch at. The extension is built in, so `BrioModel.registerExtension()` refuses that name.
- **Sectors** (part of R-10): `game.sectors` and `scene.sectors` (`BrioSectors`) say which rooms can be seen from which;
  a camera skips the objects of the others (`object.sector`). The camera's sector comes from box and sphere volumes or
  from `camera.sector`, and `connect` / `disconnect` follow doors. `renderStats.objects3DHiddenBySector` counts what was
  skipped.
- glTF materials load their `emissiveFactor` and `KHR_materials_emissive_strength` (part of R-03). A material with an
  emissive texture stays dark, as textures of that kind are not read yet. Canvas2D does not draw emissive light.
- **Lights at scale** (part of R-12): up to 64 point and spot lights per view, up from 8. Each object is lit by the 8
  strongest that reach it, and a scene with more than 64 gives each camera those that reach its view, with one warning
  when it has to leave some out. For custom backends: `LightingEnvironment` holds up to 64 punctual lights, and
  `SubmittedDraw` has the lights of the draw in `lightsLow` and `lightsHigh`.
- Examples: `2d-raster-rally`, `2d-scaling-arena`, `3d-skeleton-parade`, `3d-lod-forest` and `3d-sector-museum`, and a
  page that lists every example.
- `?backend=` in the Lantern Courtyard example, whose water shader now has both variants.

### Changed

- **`renderBackend: "auto"` (the default) picks WebGPU where the browser and the device support it**, for 2D and 3D
  games. A game with a custom shader that only has GLSL runs on WebGL2, and the console names the shader; give it a
  `wgsl` variant to run on WebGPU. Code that needs a WebGL2 context (`WebGL2Backend.context`, `@brio-js/xr`) must ask
  for `renderBackend: "webgl2"`.
- 2D games follow the same cascade and `renderBackend`: before, they always asked for WebGL2, so
  `renderBackend: "canvas2d"` had no effect on their sprites. Now it draws them on the 2D canvas.
- **2D on the GPU** (T-01, second slice): one batch mixes up to 8 textures; tile map chunks, upright text and
  `"static"` layers join it, so a frame of 2D usually needs a single composite. A static layer is drawn directly while
  its camera moves instead of being cached again each frame.
- **One GPU frame for 2D and 3D** (T-01, fourth slice): sprite runs, 3D passes and the `"ui"` layers of a frame share
  one picture, which reaches the 2D canvas in a single copy. Before, each viewport and each scene had its own. Another
  copy is needed only when something draws on the 2D canvas above them, such as a turned text or a debug outline.
  `renderStats.composites` counts the copies. For custom backends: `endSprites()` no longer has to blend the run,
  `present()` brings it to the canvas with the passes, in the order they were drawn.
- Objects outside the view are culled on layers with a `scrollFactor` too.
- `BrioInstancedMesh` keeps packed instances per camera. Two cameras over one set (a minimap, a split screen) used to
  pack and upload it again on every frame, even at rest. It costs one more copy of the instance data per camera.
- Shadows thin out near the edge of the shadow box instead of ending at a hard line.
- `SpriteDraw` (for custom backends) has two new required fields, `version` and `smooth`.

### Fixed

- The WebGPU sprite renderer allocated an object per sprite and frame.
- Scaled tile maps were smoothed in `"pixelated"` mode when every sprite was drawn on the GPU.
- `renderStats.triangles3D` on WebGL2 counts the triangles of every object drawn into the shadow map. Objects drawn
  one by one were missing, while instanced ones were counted.

## [0.4.1] - 2026-12-28

No change in the engine: the code is that of 0.4.0.

### Changed

- New README, with a cover, a gallery of the demo games and the BrioJS family of repositories, and a shorter package
  description.
- The repository is now [`brio-js/core`](https://github.com/brio-js/core). The package metadata and the links point to it,
  and the old addresses redirect. The WebXR package, the MCP server, the playground, the website and the benchmark site
  have their own repositories in the [`brio-js`](https://github.com/brio-js) organization (ADR 0009).
- Releases are published through npm trusted publishing, without a stored token.

## [0.4.0] - 2026-12-21

### Added

- `@brio-js/core/meshopt` (R-11, second slice): `registerMeshoptDecoder()` lets `BrioModel` read glTF files
  compressed with meshoptimizer (`EXT_meshopt_compression` and `KHR_meshopt_compression`, as written by
  `gltfpack -c` or `gltf-transform meshopt`): vertex codec versions 0 and 1, triangle and index-sequence codecs, and
  the `OCTAHEDRAL`, `QUATERNION`, `EXPONENTIAL` and `COLOR` filters. The decoder is plain TypeScript (no WebAssembly,
  no worker, about 3.6 KB gzipped) in its own entry point, so games that do not import it do not download it. It
  checks the extension data from the file, decodes within `maxDecodedBytes`, and rejects malformed or truncated data
  with an error instead of reading out of bounds.
- `game.frameDriver` (`BrioFrameDriver`): replaces `requestAnimationFrame` as the scheduler of the game loop, with a
  clean handover (the pending frame is cancelled with the scheduler that issued it).
- `BrioCamera3D.views` (`BrioCameraView`) and `eyePosition`: a 3D camera with views renders one pass per view, with
  that view's matrices, viewport and frustum culling.
- `WebGL2Backend.setPresentationTarget()` (`WebGL2PresentationTarget`) and `WebGL2Backend.context`: draw straight into
  an external framebuffer instead of compositing onto the 2D canvas.
- `@brio-js/xr` (a separate package with its own versions and
  [changelog](https://github.com/brio-js/xr/blob/main/CHANGELOG.md); first release planned as `0.1.0-beta.0` on the `next` dist-tag, after this
  core version): `BrioXR` enters an `immersive-vr` WebXR session, renders a `BrioCamera3D` in stereo through the three
  hooks above, and exposes the player `origin`, `worldScale`, the `head` pose and session events. Tested with a fake
  session and an emulated WebXR runtime in Playwright, and run on a Meta Quest 3S.
- Render contract v2 (R-01, second slice): `RenderBackend.beginPass(pass)` (`RenderPassDescriptor`: viewport, clear
  color, view-projection, pass parameters), `submit(submission)`, `endPass()`, `present()`, `capabilities`
  (`RenderCapabilities`, including `shadowMapReuse`), `stats` (`RenderBackendStats`) and `release(resource)`. `RenderSubmission` holds the draws
  of a pass (`SubmittedDraw`) in a pool, so a steady scene allocates nothing per frame. `WebGL2Backend` and
  `Canvas2DBackend` implement it.
- Benchmark scene `meshes-1k-split4`: 1,000 cubes seen by four quarter-screen cameras.
- Render targets (R-01, third slice): `BrioRenderTarget` is an offscreen surface with one or more color attachments
  (`"srgba8"`, `"rgba8"` or `"rgba16f"`) and an optional depth attachment. Set `RenderPassDescriptor.target` to draw a
  pass into it, then sample `target.texture(i)` like any texture. `WebGL2Backend` allocates the framebuffer on first
  use, reallocates it after `resize()`, never samples a target in the pass that draws into it, and frees it in
  `release(target)`. Attachments hold premultiplied color, which built-in materials account for when they sample one.
  Extra color attachments are cleared to zero each pass; built-in programs write only the first. `Canvas2DBackend` and
  legacy backends skip passes into a target (`Canvas2DBackend` warns once).
- `RenderBackend.finish()`: blocks until the GPU has finished the submitted work, for tools that time frames without
  vsync. `RenderCapabilities` gains `maxColorAttachments` and `floatRenderTargets`.

- GPU 2D renderer, first slice (T-01): `BrioGameConfig.renderer2D` (`"auto"` by default, `"gpu"`, `"canvas2d"`).
  With WebGL2, the sprites of `"dynamic"` and `"ui"` layers draw as instanced quads, one draw call per run of sprites
  that share an image (up to 16,384 per call), and each camera viewport is blended over the 2D canvas once. Text, tile
  maps, `"static"` layer caches and debug overlays still draw on the 2D canvas, in layer order. A `"2d"` game starts
  a WebGL2 backend for this (`game.renderBackend`); `"3d"` and `"hybrid"` games share the backend of their 3D passes.
  The image matches the 2D canvas within filtering differences (0.5% of the painted pixels in the browser test).
- `RenderBackend.beginSprites()`, `drawSprite()` (`SpriteDraw`; returns `false` for a sprite the backend cannot draw,
  which then draws on the 2D canvas) and `endSprites()`, optional members behind the new
  `RenderCapabilities.sprites2D`. `CompositorStats.gpuSprites2D` counts the sprites the GPU path drew and
  `spriteRuns2D` the runs; a frame opens at most `MAX_SPRITE_RUNS_PER_FRAME` (16) runs, so a layer that alternates
  sprites and text does not pay one composite per sprite. Sprite textures have mipmaps (trilinear in `"smooth"` mode),
  canvases used as sprite images upload once per run, an image larger than `MAX_TEXTURE_SIZE` draws on the 2D canvas,
  and a run composites only the bounding box of its sprites.
- Benchmark scenes `sprites-10k-canvas2d`, `sprites-50k` and `sprites-50k-canvas2d`, so the two 2D paths are compared
  on the same machine.
- Automatic instancing (R-08, first slice): `game.rendering.autoInstancing` (on unless `false`). `WebGL2Backend` draws
  a run of three or more consecutive opaque objects that share mesh, material and program with one
  `drawElementsInstanced` call (up to 2,048 per call), color passes and shadow map alike; mirrored transforms get a
  second call with the other winding. A `BrioShader` vertex hook that reads `uWorld` keeps working; objects whose
  fragment hook reads `uWorld` or `uNormalMatrix` are not instanced. New counters:
  `renderStats.instances3D` and `instancedDraws3D` (from the optional `RenderBackendStats.instances` and
  `instancedDraws`), shown by the stats overlay, and the optional `RenderBackend.autoInstancing`.
- `BrioInstancedMesh` (R-08, second slice): one object that draws its mesh and material once per instance, each
  instance with its own transform relative to the object (`setMatrixAt()`, `getMatrixAt()`) and an optional color
  tint (`setColorAt()` with a color string or three sRGB channels, `clearColors()`), `count` instances out of a fixed `capacity`, all in one ECS entity. On
  WebGL2 the instances live in their own GPU buffer, uploaded again only when an instance or the object moves, and
  draw with one instanced call (two when some transforms mirror) in color passes and the shadow map; frustum culling
  works on grid cells of instances (fourth slice, below). Canvas2D and first-contract backends draw the instances one by one, without
  tints. `BrioObject3D.clone()` keeps the class of each part (protected `createCopy()`), so a cloned instanced mesh
  keeps its instances. For backends: `SubmittedDraw.instances` (`SubmittedInstances`: world matrices and normal
  matrices, mirrored instances last, tints, a version), the optional last argument of `RenderSubmission.add()`, and
  `RenderBackend.release()` also accepts instance data (`game.destroy()` frees the GPU copy of a set at once).
- Benchmark scene `meshes-4k-instanced`: the cubes of `meshes-4k-static` as one `BrioInstancedMesh`.
- `BrioStaticBatch` (R-08, third slice, decision DL-09): many copies of a template that never move on their own
  (trees, rocks, fences), built from a `BrioObject3D` tree (such as `BrioModel.instantiate()` returns) or a mesh and
  material, and a list of placements (`StaticPlacement`: a matrix, or position, Euler rotation or quaternion and
  scale). The template's drawn nodes are grouped by mesh, material, shadow flags, opacity and depth into one
  `BrioInstancedMesh` child each (`parts`), so the batch takes one ECS entity per group instead of one per node and
  copy: 10,000 trees of a trunk and a crown take 3 entities, not 20,000. Copies cannot move one by one, be found by
  name, carry bodies or colliders, or report collisions. The cost per entity of the default 4,096 is now documented
  on `maxEntities`.
- Benchmark scene `props-10k-static-batch`: 10,000 two-box trees as one `BrioStaticBatch`.
- Grid culling of `BrioInstancedMesh` (R-08, fourth slice): the instances are grouped by position into cells of
  about 16 (at most 256 cells), and each frame only the instances of the cells in view are packed, uploaded and
  drawn, still in one instanced call per winding. Cells out of view that reach the shadow light's box are cast into
  the shadow map only, so shadows of off-screen instances stay. Nothing is packed or uploaded again while the camera
  and the instances stay still. In the new benchmark scene `instances-10k-20` (10,000 instances of 20 meshes, 20 draw
  calls) a frame draws about 2,300 instances and takes 42 ms instead of 119 ms on SwiftShader at 64x64 (107 ms
  instead of 200 ms at 1280x720). `BrioStaticBatch` parts are culled the same way. For backends, the instance data of
  a set now holds the chosen cells only, grouped by cell (front-facing instances first, mirrored ones last, as
  before), and a set with shadow-only cells submits a second instance data, also released by `game.destroy()`.
- Benchmark results report `instances` and `instancedDraws` (`renderStats.instances3D` and `instancedDraws3D` of
  the last frame).

### Changed

- 3D passes go through render contract v2. `WebGL2Backend` copies all the passes of a source onto the 2D canvas in one
  `drawImage()` at `present()` instead of one copy per pass, and reads the camera matrix from the `BrioPass` uniform
  block, uploaded once per pass (and skipped when unchanged), instead of a `uViewProj` uniform per program. Four
  split-screen cameras over 1,000 cubes went from about 72 ms to about 42 ms per frame under SwiftShader, with an
  identical image; single-camera scenes are unchanged. **Breaking for code that implements `RenderBackend`**: the v2
  members are required by the type. A backend written against the first contract still runs: type it as
  `LegacyRenderBackend` (accepted by `BrioRenderer.registerBackend()`), and the engine drives it through an internal
  adapter. `BrioRenderer.createBackend()`, `initBackend()` and so `game.renderBackend` then return that adapter
  instead of the registered object; it forwards the first-contract members. **Breaking for callers too**: `beginFrame`,
  `renderMesh3D` and `endFrame` are now optional on `RenderBackend`, so code that calls them on a `RenderBackend`
  value must handle `undefined` under `strictNullChecks` (or move to the v2 calls).

- A camera with `views` (the eyes of a headset) renders the directional shadow map once per frame instead of once
  per view: later views reuse the first view's map through the new optional `RenderPassParameters.reuseShadowMap`.
  The image is unchanged and a stereo frame does half the shadow work.
- The benchmark site waits for the GPU through `game.renderBackend.finish()` instead of reading the backend's WebGL
  context, and releases that context explicitly after each run. **Breaking for code that implements
  `RenderBackend`**: `finish()` is required by the type (a `LegacyRenderBackend` may omit it).

- **Default change**: 2D sprites draw on the GPU when WebGL2 is available (`renderer2D: "auto"`). Set
  `renderer2D: "canvas2d"` to keep the previous path. Under SwiftShader, which rasterizes on the CPU, a frame of
  10,000 sprites costs about the same on both paths and 50,000 sprites about 23% less on the GPU path; the main-thread
  work outside rasterization went from about 31 ms to about 5 ms at 10,000 sprites, which is the part a hardware GPU
  removes. **Breaking for code that implements `RenderBackend`**: `capabilities.sprites2D` is required by the type.

- **Default change**: 3D objects that share mesh and material draw instanced (`game.rendering.autoInstancing`), and
  the opaque draw order groups items of one material by mesh before depth (with `autoInstancing = false` the former
  order returns). The image is unchanged (identical pixels
  in the browser test, golden frames unchanged). `meshes-4k-static` went from 4,000 draw calls to 2 and about 16%
  faster under SwiftShader; `meshes-2k-20` from 2,000 draw calls to 20 with the same frame time there, since
  SwiftShader rasterizes on the CPU and the draw-call cost a hardware GPU saves does not show.

### Deprecated

- First render contract members, kept as optional members of `RenderBackend` and on the built-in backends:
  `beginFrame()`, `setPassParameters()`, `renderMesh3D()`, `renderShadowCaster3D()`, `endFrame()`, `drawCalls`,
  `trianglesRendered`, `releaseMesh()` and `releaseTexture()`. Use `beginPass()`, `submit()`, `endPass()`,
  `present()`, `stats` and `release()`. On `WebGL2Backend`, the first `renderMesh3D()` of a pass now sets the
  view-projection of the whole pass.

### Fixed

- 3D frustum culling and the shadow caster test no longer cut objects under shear. The bounding sphere of a mesh grew
  by the longest column of its world matrix, which bounds the stretch only when the columns are orthogonal. A child
  rotated 45 degrees under a parent scaled `(2, 1, 1)`, common in glTF models, reaches 2 along x while each column
  is about 1.58 long, so an object whose only visible part was that edge disappeared. The compositor now uses the
  Frobenius norm of the matrix, always an upper bound, when its columns are not orthogonal, and keeps the tight
  bound for rotation and scale.
- `BrioInputMap.isPressed()` no longer drops a second press that lands before the next frame. When an action was
  still held as one frame closed, and its key was then released and pressed again before the next frame, the map
  ignored the new press, although `game.keyboard.isPressed()` reported it. The miss showed up at low frame rates and
  with scripted input, and made `e2e/visual-novel.spec.ts` fail about one run in four. Such a frame now reports
  `isPressed()` and `isUp()` together, like a tap shorter than one frame. Pressing a second binding while the action
  is held, or rolling from one binding to another, is still a single press.
- Directional shadows no longer vanish when their caster leaves the view. Frustum culling dropped a mesh before the
  shadow pass, so the shadow of an object just past the edge of the screen disappeared from the visible floor, and in
  VR it flickered at the edges of each eye (seen on a Meta Quest 3S). The compositor now queues culled `castShadow`
  meshes that lie inside the shadow light's box for the shadow map only, through the new optional
  `RenderBackend.renderShadowCaster3D()` (implemented by `WebGL2Backend`). `renderStats.objects3DShadowOnly` counts
  them.
- Moving a 3D camera no longer allocates. The frustum planes, rebuilt on every frame the camera moves, measured their
  length with `Math.hypot`, whose arguments V8 boxes: 18 small allocations per frame. `e2e/heap.spec.ts` now covers
  moving instanced meshes under a moving camera (`instances3d`).
- The shadow pass no longer allocates per caster. `WebGL2Backend` looked up each mesh's GPU buffers through a method
  that also held the upload closure, so V8 created a context on every call, about 10 bytes per caster per frame.
  `e2e/heap.spec.ts` now covers a shadowed scene (`shadows3d`).

## [0.3.0] - 2026-12-16

### Added

- `BrioConsole.report(level, message, detail?)` and `BrioConsole.diagnostics`: engine diagnostics that show even with
  a game's console disabled (a frame or listener that threw, a failed shader, an unknown bus, a request without a
  handler) now go through one place and can be silenced. No engine file calls `console` directly any more.
- `BrioModelLimitError`, the prefixed name of the model limit error, and the `BrioVirtualControl` type, the common
  base of `BrioVirtualStick` and `BrioVirtualButton`.
- `game.createCheckpoint()` and `game.restoreCheckpoint()`, spelled like `BrioScene` and the glossary.
- `typedoc.json`: `npm run doc` hides `@internal` members and builds without warnings.
- Physics in the ECS (P-01, first slice): `object.body = new BrioRigidBody(...)` on a `BrioObject2D` or
  `BrioObject3D` makes the game simulate it in the fixed phase, after `fixedUpdate()`: it integrates gravity, forces
  and friction, pushes the body out of solid colliders with its `restitution`, and shares the push and an impulse
  between two moving bodies by mass. Triggers still only raise collision events, and objects without a body are not
  moved. The body is a view of the object's ECS `rigidBody` slot, so checkpoints, `game.step` replays and saves
  restore its velocity and settings. A body alone also turns on the default `1/60` fixed step. The step works on
  the ECS slots and does not allocate per object or per contact (a `physics` scenario of the heap test checks it).
  `BrioCollision.computeMTV3D()` and `resolveCollision3D()` separate 3D boxes and spheres, `BrioRigidBody.clone()`
  copies a body, and clones made by `BrioObject2D.clone` / `BrioObject3D.clone` and `game.instantiate()` copy it.
- `SpatialHash3D`, the new name of the uniform 3D broad-phase grid.
- Physics queries (P-02) through `game.physics`: `raycast2D` / `raycast3D` and their `raycastAll*` forms,
  `overlapRect2D`, `overlapCircle2D`, `overlapBox3D`, `overlapSphere3D`, `overlapCapsule3D`, and the shape casts
  `circleCast2D`, `rectCast2D`, `sphereCast3D`, `boxCast3D`. Options filter by collision groups (new optional
  `collision.groups` bit flags, `1` by default), skip triggers or exclude an object. `game.pick(x, y)` returns the 3D
  object under a canvas point, by mesh bounds or, with `{ triangles: true }`, by triangle. Results are written into
  reused or caller-provided records, so queries do not allocate after warm-up. `BrioCamera3D.ndcToRay` and
  `screenToRay` accept an optional `out` ray.
- Character bodies (P-03): `new BrioCharacterBody2D(object, game.physics, options)` and `BrioCharacterBody3D` move an
  object by its `velocity` with `moveAndSlide(dt)`, sliding along solid colliders through shape casts (no tunneling at
  any speed) and reporting `isOnFloor`, `isOnWall`, `isOnCeiling`, their normals, the floor object and the contacts of
  the move. Options set the steepest floor (`maxSlope`), the ledge height climbed while walking (`stepHeight`), the
  snap down steps and slopes (`floorSnap`), the gap kept from surfaces (`margin`), the collision groups and the up
  direction. A floor that moves carries the character. `collision.oneWay` makes a 2D solid collider a one-way
  platform, and query options take a `filter` function. The tile platformer example moves its hero with a
  character body.
- Camera controls (P-05): `BrioOrbitControls` (drag to turn, right-drag to pan, wheel to zoom, optional inertia),
  `BrioFirstPersonControls` (mouse-look with pointer lock, riding an object at eye height, `forward` / `right` for
  movement) and `BrioThirdPersonControls` (an arm behind a target that a sphere cast through `game.physics` keeps in
  front of walls). Call `controls.update(dt)` once per frame. `BrioCamera3D.follow(target, options)` and
  `shake(intensity, duration)` work like their 2D counterparts; the game updates 3D cameras each frame and gives
  them `game.random`. The orbit gallery example uses `BrioOrbitControls`.

- Save slots (C-05): `game.saves.save(slot, { label, data })` writes the game world, the active scene, positional
  sounds, the random state, every state store and every participant added with `game.saves.register()` to a
  `.briosave` file, and `game.saves.load(slot)` restores it, also after a page reload: objects are matched by name
  in the rebuilt game, and objects that no longer exist are recreated and listed in the result's `warnings`.
  `configure({ version, migrate, storage })` versions saves and migrates older ones in order; saves from a newer
  version are refused. `list()`, `has()`, `delete()`, `export()` and `import()` manage slots and files. A corrupt or
  foreign file, or a world that does not fit the game, is rejected with `BrioSaveFileError` or an `Error` before
  anything changes. `BrioSerializer.validateSnapshot()` runs the restore checks without restoring.
- glTF scene tree (A-02): `ParsedModelData.nodes` lists a model's nodes (parent, translation, rotation, scale, meshes,
  skin, joint) and `BrioModel.nodes` exposes them. Meshes are shared by every node that draws them, and joints become
  objects only when they lead to a mesh or a non-joint node. `bake: true` (`GLTFLoadOptions`, accepted by
  `GLBLoader`, `GLTFLoader` and `BrioModelOptions`) bakes one copy per node instead. New loader limits `maxNodes`,
  `maxSkins` and `maxJoints`.
- `SpatialHash2D.getPotentialPairs`, `SpatialHash2D.queryNear` and `SpatialOctree3D.getPotentialPairs` accept an
  optional `out` list filled in place, and `BrioCollision.computeMTV` and `resolveCollision` an optional `out`
  vector.
- `detach()` on `BrioKeyboard`, `BrioMouse` and `BrioTouch`, the counterpart of `attach()` and `isAttached`.
- `BrioCamera2D.position` and `renderPosition`, named like every other position in the API.
- The `BrioDialogueListener<K>` type, the listener of `dialogue.on()`, is exported.
- glTF extensions (R-11, first slice): `KHR_mesh_quantization` models load (integer and normalized attributes,
  dequantized by their node transforms). `BrioModel.registerExtension(name, handler)` lets a decoder rewrite a
  document that uses an extension into core glTF before it is read; its output is checked like any file, and the new
  `maxDecodedBytes` loader limit caps what it may add. A model whose `extensionsRequired` names an unknown extension
  now fails with an error naming it, instead of failing later with an unrelated error or loading broken geometry.
- Debug views, profiler and frame capture (X-01): `game.debugging.stats.enabled = true` times every frame and draws
  an overlay with the time of each part of the step (fixed, update, collisions, render), the GPU time where
  `EXT_disjoint_timer_query_webgl2` is available, draw counts and the slowest systems; the values are in
  `game.debugging.profile`. While off, it costs one check per frame and phase. `game.debugging.render.wireframe3D`
  draws every 3D mesh as edges and `showBounds3D` outlines their bounding boxes. `game.renderStats` gains
  `drawCalls3D` and `triangles3D`. `game.captureFrame({ type, quality })` returns the canvas as an image with every
  backend; DOM roots are not included.
- Dialogue and text reveal (U-05): `BrioDialogue` runs a dialogue script given as plain data (nodes with lines,
  choices, conditions and flag effects over a state store), reports `line`, `choices`, `node` and `end` events, and
  saves and loads its position. With `publish: { game }` it keeps a state store of the current line and options and
  takes `"dialogue.advance"` and `"dialogue.choose"` requests, so the interface does not hold the runner.
  `BrioTextReveal` shows a line over game time (characters per second, pauses after punctuation, `skip()`,
  `seek()`, `isFinished`) into a `BrioText` or a DOM element, and `parseTextMarkup()` reads `[color]`, `[b]`, `[i]` and `[pause]`.
  New example `examples/2d-visual-novel`.
- Voice budget and custom buses (S-02): at most `BrioAudioMixer.voiceBudget` (32 by default) sounds play through
  source nodes at once. Over it, the sounds of lowest `priority` (`BrioAudio` option and property, or the emitter
  option), then the quietest (volume, bus volumes and distance), become virtual: they keep their place in time and play
  again from there when they rank within the budget, and virtual one-shots end when their sound would have. Music
  ranks above effects. `BrioAudioMixer.addBus("ambience", { parent: "sfx" })` adds a bus with volume, mute and ducking
  like the default ones; `BrioAudioMixer.voiceStats` counts real and virtual voices per bus, and `audio.realVoices`
  counts an audio's. Positional sounds are part of checkpoints, snapshots and `restart()`: they play again from the
  time they had reached.
- Music (S-03): `game.music.play(audio, { fade, loopStart, loopEnd, volume })` crossfades from the current track,
  plays an intro once and then loops the region between `loopStart` and `loopEnd`, and `game.music.stop(fade)` fades
  out. `BrioAudioMixer.duck("bgm", { by: "sfx", amount, attack, release })` lowers one bus while another plays.
- Interface contract (U-01, ADR 0008): `game.state.define(name, { defaults, tier, version, migrate })` creates a
  state store whose immutable snapshot keeps its identity until a value changes and whose listeners run at most once
  per frame, after `update()` (`subscribe`, `subscribe(key)`, and `subscribeFrame(key)` with the value for per-frame
  style writes). Stores can persist in `session`, `local`, `db` or `opfs`, with versioned migrations, writing
  `saveDelay` seconds after a change. `game.ui.send()`
  queues a request that the game's `onRequest()` handler runs at the start of the next frame (a scene can own a
  handler); `game.ui.notify()` sends a notice to `onNotice()` listeners after the frame. While the game is paused,
  messages are handled at once, so pause menus work. Requests are part of input recordings and replays.
- `BrioScene.onDestroy(callback)`: runs when the scene is destroyed.
- Touch controls (U-06): `BrioVirtualStick` and `BrioVirtualButton` put an analog stick (`deadzone`, optional
  dynamic origin in a zone) and buttons in a DOM root, multi-touch through pointer capture, shown on touch devices
  by default. They report to `game.input.virtual`, read by `{ device: "virtual", control }` bindings (with `axis` and
  `direction` for stick directions), so they drive the same actions as keys and gamepads and are recorded and
  replayed. `game.touch.isPressed`, `isReleased` and `endFrame()`.
- DOM roots (U-03): `game.ui.mount(name, { order, scene })` creates an element over the canvas, and
  `game.ui.mount(element)` adopts one, for plain markup or a framework. One CSS pixel in a root is one logical game
  pixel at every device pixel ratio and in `useFullScreen("fit")`. Roots let pointer events through except on their
  controls, follow their scene's visibility, get `data-brio-paused` while the game is paused and are removed by
  `game.end()`. `game.ui.focusNavigation` moves DOM focus with input-map actions, for gamepads.
- Storage v2 (C-04): `BrioStorage.namespace(name)` gives a game its own `session`, `local`, `db` and `opfs`,
  isolated from other games of the origin (D-16), with `db.migrateFrom(BrioStorage.db)` to move existing data.
  `keys()` on every tier, `db.getMany()` and `db.setMany()` (one transaction). `BrioStorage.opfs` stores binary files
  in the origin private file system (atomic replace, falling back to IndexedDB). `BrioStorage.file.exportFile()`
  (save dialog or download) and `importFile()` (file picker), with native dialogs through
  `PlatformAdapter.fileHooks`. `BrioStorage.requestPersistence()` and `BrioStorage.estimate()`.
- Positional audio (S-01): `game.audio.playAt(audio, position, options)` and `game.audio.playOn(object, audio,
  options)` return a `BrioAudioEmitter`. 3D sounds use a Web Audio `PannerNode` (distance model, `refDistance`,
  `maxDistance`, `rolloffFactor`, `"HRTF"` panning) whose cones follow the object's forward axis; 2D sounds pan by the
  horizontal offset to the camera and fade with distance. `game.audio.listener` takes a camera or a pose and defaults
  to the first camera of the active scene, then of the game. Without Web Audio, sounds fade by volume only.
- Input injection and replay (X-05): `game.input.inject(event)` applies keyboard, mouse, touch and gamepad events
  without DOM events (also `inject()` on each controller); `game.input.record()` captures the time of each frame and
  every input event, and `replay(recording)` feeds them back, so a recorded run with the same seed reaches the same
  snapshot. `replay()` takes `unknown` and checks the recording's shape, so a recording parsed from storage needs no
  cast. `gamepad.inject(state)` replaces a browser pad slot until `gamepad.clearInjected()`.
- `BrioSpriteAnimator` (T-06, D-13): plays a sprite clip on one object with its own frame, speed and pause, so
  objects sharing a `BrioAnimation` animate independently; register it with `game.systems.add(animator)`.
- `BrioTween` and `game.tween(target, props, duration, ease)`: property animation on `game.timer` (stops while the
  game is paused), with parallel (`and`) and chained (`to`, `wait`, `call`) steps, pause, resume and cancel.
  `BrioEasing` has `linear` plus the in, out, in-out and out-in forms of ten curves from Robert Penner's equations.
- `showcase/`: the project website, rebuilt for the TCC presentation (English and Portuguese). A landing page with a
  live WebGL2 scene, four demo games that use only the WebGL2 backend (Lumen Vigil, a pixel-art survivor drawn as lit
  GPU quads; Araucária Run, a low-poly glTF runner; Prism Stack, a neon stacker; Comet Garden, a risograph-style
  gravity puzzle), a player page, asset credits, and a
  playground IDE (Monaco with the engine's type definitions, projects and assets stored in IndexedDB, a service worker
  sandbox, console with source links, zip export and import). Not part of the npm package.
- `BrioTexture.filter` (`"linear"` or `"nearest"`) and `BrioTexture.wrap` (`"repeat"` or `"clamp"`): a `"nearest"`
  texture uploads to WebGL2 with one level and no mipmaps, so pixel art stays crisp on 3D quads; `"clamp"` keeps
  sprite-sheet frames from bleeding at the borders. Both are read once at upload.
- `BrioShader`: custom GLSL hooks for materials (`material.shader`, by reference or by preloaded name). The fragment
  hook `surface(inout BrioSurface s)` edits base color, opacity, normal, emissive, roughness and metalness before
  lighting; the vertex hook `vertex(inout vec3 position, inout vec3 normal)` moves vertices. Built-ins `TIME` and
  `CAMERA_POSITION`; `material.parameters` / `material.set()` feed the hooks' uniforms (numbers, 2-4 vectors, CSS
  colors). Loaded by `preload()` from inline code or a `.glsl` file (`// @vertex` splits the hooks), recompiled when
  its source changes, and replaced by the built-in shader when it fails to compile (logged once).
- `game.time`: game time in seconds, paused with the game.
- `BrioVec3.copyTo(out)`, `BrioQuat.copyTo(out)` and `Quaternion.fromEulerVec3(out, euler)`: copy and convert without
  passing loose numbers through calls, for hot paths (numeric arguments of calls the JIT does not inline are boxed).
- `examples/3d-lantern-courtyard`: a night scene showing the 3D features.

- Directional shadows on WebGL2: `castShadow` and `shadow` (`size`, `distance`, `resolution`, `bias`, `normalBias`,
  `strength`) on `BrioLight`, `castShadow` / `receiveShadow` on `BrioObject3D`. One shadow map per pass, centered on
  the camera target, snapped to texels and filtered with hardware PCF plus a 3x3 kernel;
  `RenderBackend.renderMesh3D()` takes optional shadow flags (`SHADOW_CAST`, `SHADOW_RECEIVE`).

- `"point"` and `"spot"` `BrioLight`s with `position`, `range`, `decay`, `angle` and `penumbra` (up to 8 per pass,
  `KHR_lights_punctual` attenuation), on WebGL2 and on the Canvas2D fallback.
- `shading: "standard"` on `BrioMaterial`: metallic-roughness shading with GGX highlights, Fresnel and reflections
  of the hemisphere sky (`roughness`, `metalness`); `emissive` and `emissiveIntensity` on every material.
- `BrioCamera3D` `toneMapping` (`"none"`, `"reinhard"`, `"aces"`, `"agx"`, `"neutral"`), `exposure` and distance `fog`
  (`"linear"`, `"exponential"`, `"exponential2"`), applied per camera pass; `RenderBackend.setPassParameters?()`.
- A shader program that fails to compile or link is logged once instead of throwing inside the frame (D-07), and its
  meshes are drawn with a solid magenta error material, so the broken variant is visible (a failed `BrioShader` keeps
  falling back to the built-in shader). The draws are skipped only if the error material fails too.
- `benchmarks/`: scripted scenes (10,000 sprites, 4,000 static meshes, 2,000 objects over 20 meshes) driven by
  `game.step(1 / 60)` in Chromium, with frame time, draw calls, heap growth and bundle size per preset written as
  JSON with the machine, browser and commit (`npm run bench`). CI keeps the results as an artifact. Not part of the
  npm package.
- `tests/rendering/ShaderSources.test.ts` compiles every WebGL2 program variant offline with `glslangValidator`
  when it is installed.

- `scene.onFixedUpdate()`: scene simulation at the game's fixed rate (`1 / 60` when the game has no
  `fixedUpdate()`), smoothed by `interpolate` like game objects.
- `game.onError()` and an error boundary in the frame loop: an exception in `update()`, `fixedUpdate()`, a scene
  or a collision listener stops the game with a message on the canvas and in the console, instead of freezing it
  silently.
- `pauseWhenHidden` option and `game.pauseWhenHidden` (default `true`): the game pauses, audio included, while its
  page is hidden and resumes when it is visible.
- `transform.getWorldPosition(out)` on `BrioTransform2D`, allocation-free.
- `e2e/heap.spec.ts`: an allocation budget for the game loop, and `e2e/tools/profile-allocations.mjs` to find
  allocation sites.
- Asset ids in the ECS `visual` buffer (WP-07): `BrioAssetIdTable` interns sprite, mesh and material names
  (`BrioAssetIdTable.shared`, id `0` for none); `BrioObject2D.spriteId`, `BrioObject3D.meshId` and `materialId`
  expose them, and `VisualFlag` names the flag bits (flip X and Y, cast and receive shadow).
- Systems (WP-09): `game.systems.add({ phase, order, update })` runs per-frame logic at a fixed point of every frame
  (`"preFixed"`, `"fixed"`, `"update"`, `"postUpdate"`, `"preRender"`). `ecsWorld.commands` queues create, destroy
  and component changes and the game plays them back after each system phase, so a system can destroy entities
  while it iterates a query. `world.query()` reads a dense index per mask, updated on structural changes only, and
  `world.count(mask)` returns the number of matches.
- A type gate: `npm run typecheck` also checks `tests/`, `e2e/` and the root configs (`tsconfig.tests.json`) and
  runs `scripts/check-type-escapes.mjs`, which fails on `any` (written or inferred), non-null assertions, double
  assertions, the `Function` and `Object` types and `@ts-` comments; the showcase build runs it on its own project.
  The engine, the tests, the end-to-end specs and the showcase have none. The glTF schema objects that model
  extension handlers see (`BrioModelDocument.json`) type their `extensions` and `extras` as `unknown`.

### Changed

- Camera culling, the collision event sweep, sprite drawing and `BrioCollision` read the position of a registered
  2D object from its ECS slot, and their per-frame scratch vectors keep unboxed number fields. With fractional
  positions (any moving body) these paths allocated about 60 bytes per object per frame in Chromium; they now
  allocate nothing per object.

- glTF models keep their scene tree (A-02): `BrioModel.instantiate` recreates the node hierarchy, one
  `"<name>/<node>"` object per node with its local transform, instead of baking each mesh's first node into the
  vertices and returning flat `"<name>_part_<i>"` children. Mesh vertices therefore stay in local space. Load with
  `new BrioModel(name, url, { bake: true })` for the previous flat, baked layout.
- Less work per frame in rendering: `WebGL2Backend` skips uniform uploads and texture binds whose values did not
  change (a run of one material under one camera now uploads only the object matrices) and caches resolved clear
  colors; `Canvas2DBackend` sorts a pass in place without allocating; the sprite renderer reads each transform
  value once per sprite. About 4 ms less per frame on `meshes-4k-static` under software rendering.
- Less work per frame outside rendering: the spatial grids reuse their cells between rebuilds (packed integer keys
  instead of strings), so a per-frame broad phase no longer allocates; `computeMTV` resolves each world position once
  instead of twice; collision events, the `game.ui` frame hooks, the updater getters and `input.virtual.endFrame()`
  allocate less. The type check also enables `noImplicitOverride`, `noImplicitReturns`, `noFallthroughCasesInSwitch`,
  `noUnusedLocals` and `noUnusedParameters`.
- 3D transform hierarchy over arrays (WP-08, completes F-04): world matrices of the 3D objects bound to a game or
  scene live in `storage.worldMatrix3D`, parent links in `storage.parent3D`, and one pass per drawn frame computes
  them parents first instead of each object walking up its ancestors. On a benchmark of 4,000 cubes in chains of 8
  whose roots turn every frame, computing the world matrices costs about 0.45 ms instead of 0.65 ms; flat scenes
  cost about the same (0.2 ms). `transform.worldMatrix` stays exact between frames, and while bound it returns a
  view of the storage row, so keep reading it from the transform rather than caching an array across a bind.
  New benchmark scene `meshes-4k-hierarchy`.
- Deprecated, kept until 1.0: `removeListener()` on the keyboard, mouse and touch controllers (use `detach()`),
  `BrioCamera2D.pos` and `renderPos` (use `position` and `renderPosition`), and the duplicate `BrioMath.BrioMath`
  and `BrioMath.default` paths (call the `BrioMath` functions directly).
- `game.keyboard` and the input map ignore key presses into text fields (`<input>`, `<textarea>`, `<select>` and
  editable elements), and do not call `preventDefault()` on them, so typing in a menu does not move the player. Key
  releases still apply.

- `BrioTimer`: a task scheduled from inside a timer callback starts with the next `update` instead of also
  receiving the current frame's time.
- 2D hierarchy is rendered (D-01): a child is drawn inside its ancestors' frames (position, rotation and skew around
  the pivot, scale). `worldPosition` follows the same math, so it now rotates around the parent's pivot; camera
  follow, culling, collision tests and collision events use world positions.
- `transform.opacity` of a `BrioObject3D` takes effect and multiplies down the hierarchy (D-06);
  `RenderBackend.renderMesh3D()` takes an optional `opacity`.
- `LightingEnvironment.key` (a string built every pass) is replaced by a numeric `version`, and the environment is
  only rebuilt when a light changes (D-04).
- Render interpolation covers rotation and scale (2D angle, 3D quaternion along the shortest arc), not only
  position (D-19).
- The canvas claims touch gestures (`touch-action: none`), so dragging on a game no longer scrolls or zooms the page.
- The Canvas2D fallback lights triangles with world-space normals (rotated objects used to keep their lighting).
- The render path resolves sprites, meshes and materials by asset id instead of a `Map` lookup by name per object:
  `game.assets.sprites`, `meshes` and `materials` are `BrioAssetMap`s, still plain `Map`s by name.
- A bound object keeps `flip`, `castShadow`, `receiveShadow` and its asset ids in its ECS slot; a direct write
  such as `transform.flip.x = true` now also redraws a cached `"static"` layer.

### Deprecated

- `game.createCheckPoint()` / `restoreCheckPoint()`: use `createCheckpoint()` / `restoreCheckpoint()`.
- `ModelLimitError`: use `BrioModelLimitError`, the same class, so `instanceof` checks keep working.
- The default export (`import Brio from "@brio-js/core"`): use named imports, which tree-shake. The default object now
  reaches every value export, keyed by its name without the `Brio` prefix (`Brio.CharacterBody2D`, `Brio.Profiler`
  and the other members it lacked are added), and its prefixed keys `BrioAssetIdTable`, `BrioVec2`, `BrioVec3` and
  `BrioQuat` are deprecated in favor of `AssetIdTable`, `Vec2`, `Vec3` and `Quat`.
- `BrioUtils.timedAnimation()` and `BrioUtils.wait()`: they run on `requestAnimationFrame` and `setTimeout`, so
  they ignore `game.pause()`, `game.step()` and replays, and take milliseconds. Use `game.timer.after()`,
  `game.timer.every()` and `game.timer.tween()`, in seconds of game time.
- These deprecated names are removed in 1.0.
- The `"webgl1"` backend type: BrioJS has no WebGL1 backend and does not plan one (ADR 0001, decision DL-03). The
  automatic cascade is now `webgpu -> webgl2 -> canvas2d`; a backend registered for `"webgl1"` is used only when
  asked for explicitly. The type member is removed in 1.0.
- `SpatialOctree3D`: use `SpatialHash3D`. The grid is uniform, not an octree; the old name is an alias of the same
  class and will be removed in a later minor version.

### Fixed

- Turning on the debugging grid or axis rulers in a WebGL2 game threw on every frame, because the sprite renderer
  drew them on a 2D context the game does not have. They are now skipped there.
- `BrioMath.smoothstep(value, edge, edge)` with equal edges returned `0` for every value; it is now a step, `0` below
  the edge and `1` at or above it.
- `set(key, undefined)` on the `local` and `session` tiers stored the text `"undefined"`, read back as that string.
  Storing `undefined` now deletes the key on every tier (`state`, `session`, `local`, `db`).
- An `.mtl` value that is not a number (`Kd x 0 0`, `d half`) gave colors like `#NaN00ff` and a `NaN` opacity. It
  now takes its default (`1` for a color channel and `d`, `0` for `Tr`) and is reported in the `warnings` of
  `OBJLoader.parse` (or once through `BrioConsole.report()` when `parseMTL` is called alone); opacity is clamped to
  `[0, 1]`.
- `BrioSerializer.restoreSnapshot()` and `fromJSON()` accepted an `activeCount` that did not match the alive flags,
  leaving the world with a wrong entity count; they now reject it without changing the world.
- `BrioAudio.play()` after `dispose()` still played through a new element clone, and in `HTMLAudioElement` fallback
  mode the clones of `play()` kept playing after `stop()` and `dispose()`. A disposed audio now ignores every play
  method until `load()` runs again (warning once), and `stop()` stops the clones.
- A glTF mesh drawn by several nodes renders at every node, not only at the first (D-03), and glTF meshes that share
  a name no longer replace each other in the mesh registry (the later ones get a `_<n>` suffix).
- The Canvas2D backend culls the front faces of mirrored objects (negative scale) no longer: like WebGL2, it flips
  its winding test when the world matrix mirrors. Baking a mirroring glTF node also reverses the triangle winding.
- OBJ files with relative (negative) face indices no longer reuse earlier vertices for later faces, and
  `maxAccessorComponents` also caps the triangle indices of each OBJ group.
- glTF triangle strips and fans load as triangle lists in the specification's vertex order; point and line
  primitives, and primitives whose `POSITION` is not a `VEC3`, are skipped with a warning instead of drawing
  scrambled triangles or throwing.
- `BrioSerializer.toJSON` and `fromJSON` reject corrupt entity counts and fields with an error naming the field
  before allocating, instead of trying to allocate gigabytes.
- `BrioInputMap.replay()` rejects malformed recorded events up front instead of throwing on every frame.
- Without Web Audio, pausing the game pauses the `HTMLAudioElement` fallback too, and resuming restarts only the
  sounds that were playing.
- A touch shorter than one frame reaches `BrioInputMap` touch bindings: the touch controller latches the start of a
  touch until the end of the frame.
- `BrioStorage.db` writes resolve once the transaction has committed, not when the request succeeds, and a
  connection closes on `versionchange` so other tabs can upgrade (D-15). A full store no longer throws into game
  code: writes return `{ ok: false, reason: "quota" }`, or throw `BrioStorageQuotaError` with
  `BrioStorage.quotaPolicy = "throw"`. `set` on every tier now returns that result instead of `undefined`.
- glTF accessors decode correctly (D-02): signed bytes and shorts keep their sign, `normalized` components use the
  glTF formulas, `sparse` accessors are applied, byte and short matrices honor column padding, and quantized
  positions, normals and texture coordinates (`KHR_mesh_quantization`) load as floats instead of being dropped.
- 2D culling stays on with a rotated camera, any `game.scale` and parallax layers (D-12).
- Assigning the current sprite again no longer redraws `"static"` layers (D-14).
- A `BrioCamera3D` without objects clears its viewport to its clear color.
- `BrioCamera3D.viewProjectionMatrix` is cached; `BrioTransform3D` rotation sync, the WebGL2 draw sort and the
  collision event sweep no longer allocate per frame.
- The 3D path no longer allocates per object per frame (about 52 bytes per rotating cube before; P-1 of
  `docs/plans/PERFORMANCE_FOLLOWUPS.md`): numeric private fields have initializers, so V8 keeps them in a
  floating-point representation instead of boxing every write; `BrioVec2`/`BrioVec3`/`BrioQuat` call a listener
  declared without parameters with no arguments; the Euler and quaternion sync passes objects; the WebGL2 backend's
  draw lists keep their storage between frames. `e2e/heap.spec.ts` now checks the 3D scenario too.

## [0.2.0] - 2026-11-04

Preview release for simple 2D and 3D games: engine-drawn text, collision events, tile maps, action-based input,
high-DPI rendering, complete checkpoints, and 3D backends and model loaders loaded on demand.

### Breaking changes

- `transform.depth` replaces `transform.layer` (drawing order inside a `BrioLayer`) on `BrioTransform2D` /
  `BrioTransform3D`, and the third constructor argument of `BrioObject2D` / fourth of `BrioObject3D` is named
  `depth`. Rename `.transform.layer` to `.transform.depth`.
- `KeyboardKey` and `CSSColor` are strict unions: arbitrary strings no longer type-check. `KeyboardKey` covers the UI
  Events named keys (including `" "` and `F1`-`F24`), ASCII letters, digits and symbols (cast layout-specific keys
  such as `"ç"` with `as KeyboardKey`); `CSSColor` covers hex, color functions, the 148 named colors, `transparent`
  and `currentcolor`. Gradients moved to `CSSGradient`, accepted by `game.background.color`.
- `BrioRenderer.createBackend()` returns a `Promise<RenderBackend>`, and backend factories passed to
  `registerBackend()` may be asynchronous (`RenderBackendFactory`).
- `Canvas2DBackend` lives in `rendering/Canvas2DBackend` (still exported from the package root).
- `game.ready()` rejects with the `Error` of the lifecycle stage that failed (it used to resolve); the error is also
  available as `game.lifecycleError`. Asset load failures reject with `Error` objects instead of strings.
- `game.instantiate()` is generic: it accepts `BrioObject3D` prefabs and returns the prefab's concrete type.
- The `"ui"` layers of every composition source are drawn after all world passes, so a game-level HUD stays above the
  active scene (before, scene content covered it).
- New canvases render at `devicePixelRatio` (capped at 2) by default; pass `pixelRatio: 1` for the 0.1 behavior.
  `game.width` / `game.height`, cameras and input keep using logical pixels.
- Snapshots are written in format version 3 (see "Added"); versions 1 and 2 are still read.

### Added

- **Text**: `BrioText` (a `BrioObject2D`) draws text with font, size, weight, style, color, alignment, line height,
  wrapping (`maxWidth`), outline and drop shadow; its `transform.size` is measured from the text, so culling,
  pivots and colliders follow it. Works in world space and on `"ui"` layers, and is covered by checkpoints.
- **Collision events**: `onCollisionEnter` / `onCollisionStay` / `onCollisionExit` on `BrioObject2D` and
  `BrioObject3D`, dispatched once per frame after `update()` with a sort-and-sweep broad phase; listeners receive
  `(other, self)`, may destroy objects, and are inherited by clones made with `game.instantiate()`. New `tag`
  property on 2D and 3D objects to group them.
- **Tile maps**: `BrioTileMap` renders through a `BrioSpriteSheet` `tileset` in cached 16x16-tile chunks (only
  visible chunks are drawn, an edited tile re-rasterizes only its chunk), with `position`, `visible`, `opacity`,
  `fill()`, `worldToTile()` / `getTileAtWorld()`, `BrioTileMap.fromTiled()` (Tiled JSON, orthogonal, CSV data,
  `TILE_MAP_LIMITS`) and `fromCSV()`. `BrioLayer.addTileMap()`, `game.addTileMap()` and `scene.addTileMap()`; maps
  returned by `load()` join the `"default"` layer. `BrioSpriteSheet` is a `PreloadAsset` and
  `assets.getSpriteSheet()` / `game.loadedSpriteSheets` expose it.
- **Input map**: `game.input` (`BrioInputMap`) binds actions to keys, mouse buttons, gamepad buttons and axes, and
  touch, with `isDown` / `isPressed` / `isUp` / `value` / `axis`, runtime `rebind()`, `toJSON()` / `load()` for
  saved settings and `captureNext()` for rebinding screens.
- **Mouse**: Pointer Lock (`requestPointerLock()`, `exitPointerLock()`, `isPointerLocked`, raw movement deltas);
  mouse and touch positions are mapped to logical game pixels (`logicalSize`), whatever the canvas CSS size.
- **Gamepad**: edges latch across several `poll()` calls per frame; `endFrame()`, `isConnected()`, `getAxis()`,
  `getButtonValue()`, `GAMEPAD_BUTTON_NAMES` (and `MOUSE_BUTTON_NAMES`).
- **Screen**: `pixelRatio` / `maxPixelRatio` options and `game.pixelRatio`; `game.resize(width, height)`;
  `game.useFullScreen("resize" | "fit")` (`"fit"` keeps the logical size and scales the canvas to the window,
  letterboxed, rendering at the displayed resolution); `game.canvas`.
- **Assets**: `game.onLoadProgress()` reports every finished asset of a game or scene `preload()`;
  `game.unloadAsset()` frees images, audio buffers and GPU copies (`RenderBackend.releaseMesh` /
  `releaseTexture`, implemented by WebGL2); `game.removeScene()` destroys an inactive scene and unloads the assets
  only it requested (reference counting by owner).
- **3D**: per-object frustum culling with mesh bounding spheres; `renderStats.objects3DDrawn`,
  `objects3DCulled` and `tileChunksDrawn`.
- **Checkpoints**: `createCheckPoint()` / `restoreCheckPoint()` / `restart()` (game and scenes) now also restore
  sprite, flip, hierarchy, tag and collider of 2D objects, `BrioText` content, mesh, material, collider and child parts
  of 3D objects, and tile map tiles (`captureState()` / `restoreState()` on objects, `captureTiles()` /
  `restoreTiles()` on maps).
- **Snapshot format v3**: the header records the stride of every component section, so snapshots stay readable
  when a later version appends fields (missing fields read as `0`). `BrioSerializer.FORMAT_VERSION` and
  `BrioSerializer.inspect()` report the version, layout, counts and strides of a snapshot without restoring it.
- `BrioSprite.sourceRect`; `BrioSpriteSheet.createSprite(name, cellIndex)` and `createCellSprites()`; named regions
  on `BrioAtlas` (`defineRegion`, `getRegion`, `hasRegion`, `regionNames`, `createSprite(region)`).

- `BrioSprite.sourceRect`; `BrioSpriteSheet.createSprite(name, cellIndex)` and `createCellSprites()`; named regions
  on `BrioAtlas` (`defineRegion`, `getRegion`, `hasRegion`, `regionNames`, `createSprite(region)`).
- `Matrix4.perspectiveZO` / `orthographicZO` (`[0, 1]` depth for WebGPU-style backends).
- `BrioRigidBody.applyCollisionResponse(separation)`, which applies `restitution`.
- Optional `RandomSource` argument on `BrioMath.randomRange` / `randomInt` (accepts `game.random`).
- Input controllers: `endFrame()`, `releaseAll()`, `attach()`, `isAttached`; `CameraScreenSpace2D` for
  `BrioCamera2D.worldToScreen` / `screenToWorld`.
- `BrioAudioMixer.resume()` and `isSuspended`; `AsyncDatabaseStorage.isPersistent()` and `persistent`.
- `BrioScene` `layout` constructor argument and `useLayout()`; `game.addScene()` narrows scenes to the game preset.
- `THIRD_PARTY_NOTICES.md` in the npm package, with the three.js and Godot notices; ADR 0007 records the policy for
  adapting third-party code.

### Fixed

- glTF/GLB: each `bufferView` reads the buffer it names (multiple and `data:` buffers); a missing buffer throws
  `ModelLimitError` instead of reading buffer 0.
- OBJ: `usemtl` binds materials to meshes; `BrioMesh.fromOBJ` shares the `OBJLoader` parser and its limits, computes
  flat normals without `vn` and uses 32-bit indices for large meshes.
- `BrioSpriteSheet.createSprite()` draws one cell instead of the whole sheet.
- `BrioCamera2D.worldToScreen` / `screenToWorld` and `BrioMouse.getWorldPosition` account for rotation, zoom, shake,
  `game.scale` and viewport offset; `BrioCamera3D.isSphereInFrustum` tests all six planes.
- Keyboard and mouse taps shorter than one frame report `isPressed` / `isUp`; `BrioKeyboard.globalIsUp()` works;
  calling `useKeyboard()` / `useMouse()` / `useTouch()` twice no longer stacks listeners; window blur releases input.
- `game.pause()` suspends Web Audio and `resume()` resumes it; `game.end()` stops audio, disposes the 3D backend and
  clears meshes, materials and models.
- The game loop no longer allocates per frame for interpolation or keyboard state.
- Circle-rectangle `computeMTV` is exact; spatial grids no longer drop pairs of objects that share a name.
- Snapshots are fully validated before the world is cleared; `toJSON` reports the input version.
- Bound 3D `opacity` / `layer` read the ECS buffer and 3D matrices refresh after direct buffer writes; visibility is
  stored in the ECS and restored by checkpoints.
- Scenes rebind 3D parts on restore, unbind them on destroy, and release the previous object when a name is reused.
- Documentation (ADRs 0001-0005, rendering study, glossary, JSDoc) now matches the implementation.
- `game.useFullScreen()` no longer stacks window listeners when called again, and `game.end()` removes them.
- `BrioCollision.isColliding` no longer allocates for rectangle pairs.
- `BrioCamera2D`s registered in a `BrioScene` use `game.random` for shakes (they used `Math.random()`), so a fixed
  `seed` reproduces them.
- Releasing a letter key also releases its other case (pressing `w`, then Shift, then releasing no longer leaves
  `w` held).

### Changed

- The WebGL2 and Canvas2D backends and the GLB / glTF / OBJ loaders are loaded on demand with `import()`, so bundlers
  split them out: a 2D game no longer bundles them (`BrioGame` still references the 3D object classes; see
  `docs/ROADMAP.md`).
- `game.preload()` accepts an empty asset list.
- `BrioObject3D.clone(source, name?)` deep-clones child parts and renames them after the new name.
- `BrioStorage.local` / `session` store keys as `"brio:<key>"` and `clear()` removes only those keys; old unprefixed
  keys are still read and migrated on write.
- `Vector2.clamp` / `Vector3.clamp` throw when `min > max`.
- `OBJLoader.parse` returns `meshMaterials` and `warnings`; meshes split by `usemtl` are named `"<group>_<material>"`
  and duplicate names get a `_<n>` suffix.
- `GLTFLoader.parse(text, binBuffers)` maps `binBuffers[i]` to `json.buffers[i]`.
- Malformed snapshots throw `Error` before any change instead of `RangeError` after clearing the world.
- `TODO.md` and the architecture documents are in English; added `CONTRIBUTING.md`, issue and pull request templates,
  a release workflow (npm provenance) and a Playwright end-to-end suite in CI.

## [0.1.0] - 2026-10-27

First public release.

### Added

- **Engine core**: `BrioGame` lifecycle (`preload` -> `load` -> `update`), `"2d"`, `"3d"`, and `"hybrid"` presets, a
  Structure-of-Arrays ECS with generational handles and O(1) pooling, and binary snapshots for checkpoints and
  restarts.
- **Scenes**: `BrioScene` with its own `preload()` / `load()` / `restart()`, run on first activation and covered by
  `game.createCheckPoint()`, `restoreCheckPoint()`, and `restart()`.
- **Fixed timestep**: `game.fixedUpdate()` with `fixedTimestep`, `maxFixedSteps`, optional render interpolation
  (`interpolate`, `interpolationAlpha`), and `game.step(dt)` for manual stepping.
- **Determinism**: `BrioRandom` (xoshiro128\*\*) exposed as `game.random`, seeded with the `seed` option and saved in
  checkpoints.
- **2D rendering**: `BrioLayer` compositor (`static` cache, `parallax`, `dynamic` with culling, `ui`), multiple
  `BrioCamera2D` viewports (split-screen, picture-in-picture), sprites, atlases, sprite sheets, and animations.
- **3D rendering**: `WebGL2Backend` (GPU-resident meshes, sRGB textures with mipmaps, per-material programs,
  transparency sorting) with a Canvas2D software rasterizer as fallback; the backend cascade tries the next backend
  when one fails to initialize, and `BrioRenderer.registerBackend()` accepts custom backends.
- **Lights**: `BrioLight` (`directional`, `ambient`, `hemisphere`) per game or scene, uploaded through a uniform
  buffer on WebGL2 and approximated by luminance on Canvas2D.
- **Meshes and models**: procedural `createBox`, `createPlane` (subdividable), `createSphere`, `createCylinder`
  (cones and frustums); GLB, glTF, and OBJ/MTL loaders with textures, alpha modes, node transforms, model-namespaced
  names, and resource limits against hostile files (`configureModelLoaderLimits()`).
- **Cameras**: `BrioCamera3D` (perspective/orthographic) with `screenToRay()` / `ndcToRay()` for picking;
  `BrioCamera2D` with framerate-independent follow, deadzone, bounds, zoom, and shake.
- **Audio**: `BrioAudio` over the Web Audio API with `BrioAudioMixer` buses (master, bgm, sfx), automatic unlock on
  the first user gesture, voice limits, and an `HTMLAudioElement` fallback.
- **Input**: keyboard, mouse (screen and world position, buttons, wheel), touch (multi-touch), and gamepad (deadzone, vibration) controllers.
- **Physics**: 2D collision with minimum translation vector resolution, `BrioRigidBody`, `SpatialHash2D`, and
  `SpatialOctree3D` broad phases.
- **Storage**: `BrioStorage` (memory, session, local, IndexedDB) and `BrioSerializer` binary snapshots.
- **Examples**: a complete 2D game and a 3D scene in `examples/`, with procedural assets only.

### Known issues

See [`docs/ROADMAP.md`](./docs/ROADMAP.md#known-issues).

[Unreleased]: https://github.com/brio-js/core/compare/v0.11.0...HEAD
[0.11.0]: https://github.com/brio-js/core/compare/v0.10.0...v0.11.0
[0.10.0]: https://github.com/brio-js/core/compare/v0.9.0...v0.10.0
[0.9.0]: https://github.com/brio-js/core/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/brio-js/core/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/brio-js/core/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/brio-js/core/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/brio-js/core/compare/v0.4.1...v0.5.0
[0.4.1]: https://github.com/brio-js/core/compare/v0.4.0...v0.4.1
[0.4.0]: https://github.com/brio-js/core/releases/tag/v0.4.0
[0.3.0]: https://github.com/brio-js/core/releases/tag/v0.3.0
[0.2.0]: https://github.com/brio-js/core/releases/tag/v0.2.0
[0.1.0]: https://github.com/brio-js/core/releases/tag/v0.1.0
