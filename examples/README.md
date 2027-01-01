# BrioJS examples

Runnable examples that use only the public API of the built package (`dist/`). They ship no binary files:
sprites are inline SVG and sounds are synthesized in code (`shared/procedural-assets.js`), so everything here is
original work under the repository's MIT license.

| Example                                           | What it shows                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| [`2d-star-catcher`](./2d-star-catcher/)           | Complete 2D game: title and play scenes (`preload` / `load` / `restart`), static, dynamic and `ui` layers, `BrioText` HUD, collision events, an input map (keyboard + gamepad), camera shake, `fixedUpdate` with interpolation, seeded `game.random` (`?seed=`), Web Audio buses, best score saved with `BrioStorage.local`                                                                                                              |
| [`3d-orbit-gallery`](./3d-orbit-gallery/)         | Simple 3D scene: procedural meshes (box, sphere, cylinder, cone, plane), directional and hemisphere `BrioLight`s, orbit camera, mouse picking with `BrioCamera3D.screenToRay`, any backend with `?backend=webgpu`, `webgl2` or `canvas2d`                                                                                                                                                                                                |
| [`2d-tile-platformer`](./2d-tile-platformer/)     | Small platformer: a `BrioTileMap` imported from Tiled JSON and drawn in chunks from a `BrioSpriteSheet`, merged tile colliders, tile queries (spikes), camera follow with world bounds, coin prefabs spawned with `game.instantiate()`, collision events, checkpoints that bring back collected coins, `useFullScreen("fit")` with pixel-art rendering                                                                                   |
| [`2d-visual-novel`](./2d-visual-novel/)           | Short visual novel: a `BrioDialogue` script with a choice, a condition and flags in a state store, published to the interface as a store and requests; `BrioTextReveal` with inline markup on game time; the interface in a DOM root (`game.ui.mount`) with focus navigation; backgrounds and portraits as layers; a backlog, auto-advance, and save and load in the middle of a line                                                    |
| [`2d-meadow`](./2d-meadow/)                       | A walk through grass and flowers that bend with the wind and away from the walker: `meshSprite`, `game.interaction`, `game.shaderGlobals` and the `<brio/sway>` include in a `"canvas"` shader, and a `BrioSpring` per flower, for plants that swing on after a touch                                                                                                                                                                    |
| [`3d-lantern-courtyard`](./3d-lantern-courtyard/) | Night scene for the 3D look: `"standard"` metallic-roughness materials, point lanterns and a sweeping spot light, a moon with shadows, a water pool driven by a custom `BrioShader` loaded from `water.glsl`, fog and tone mapping (T cycles operators), an orbit camera, 3D prefabs dropped with `game.instantiate()`, a `BrioText` HUD over the 3D view (`"hybrid"`)                                                                   |
| [`2d-raster-rally`](./2d-raster-rally/)           | Race on one flat picture (`BrioRasterPlane`): the track as a floor in perspective with fog, the same picture as a turning minimap and as a view from above, a skyline that scrolls with the heading, sprites that stand on the plane with `place()`, a heat haze with `onLine`, and thick lines (`lines`)                                                                                                                                |
| [`2d-scaling-arena`](./2d-scaling-arena/)         | Duel whose camera zooms with the distance between the fighters: `zoomFactor` per layer, `scale` with `scaleOrigin` on a hit, `filter` (`"pixelated"` / `"smooth"`), and a perspective floor that follows the zoom; the computer plays until a key is pressed                                                                                                                                                                             |
| [`3d-skeleton-parade`](./3d-skeleton-parade/)     | Skeletal animation: a GLB with 17 bones and 6 clips, built in code and read by the normal loader, a `BrioAnimationStateMachine` for idle, walk, run and a jump written in code, `BrioAnimator` cross-fades, masked arm layers, clip events for footsteps, `postPose`, a banner attached to a hand, and a dancing crowd (`?dancers=`)                                                                                                     |
| [`3d-lod-forest`](./3d-lod-forest/)               | 4,000 trees (`?trees=`) with three levels of detail (`BrioLOD` on `BrioInstancedMesh`), grass with a `cullDistance`, colors that show the levels, and a map camera with its own markers (`renderLayers`, `cullingMask`)                                                                                                                                                                                                                  |
| [`3d-sector-museum`](./3d-sector-museum/)         | Nine rooms with sliding doors, of which only the ones in sight are drawn: `BrioSectors` with volumes, `connect` / `disconnect` as doors move, a map that follows the visitor's sector (`camera.sector`), `layerCullDistances` for small plates, and lamps moved to the rooms in sight                                                                                                                                                    |
| [`3d-uneven-steps`](./3d-uneven-steps/)           | A robot walks over blocks of different heights and slopes: `BrioTwoBoneIK` puts its feet on them, `BrioLookAt` turns its head to a light, `BrioSpringBones` swings its antenna and a `BrioSpring` moves its body with the ground; each can be turned off                                                                                                                                                                                 |
| [`3d-shader-lab`](./3d-shader-lab/)               | Shader editor: the hooks of a `BrioShader` in GLSL and WGSL, compiled while you type, errors with the line of the hook (`shader.onCompile()`), the last good source kept on screen, and controls for the parameters made from comments (`@range`, `@color`); `?backend=` changes the language in use                                                                                                                                     |
| [`3d-retro-room`](./3d-retro-room/)               | The look of old consoles, with a switch for each technique: a surface shader with a `clip()` hook, a varying and the `<brio/retro>` include (vertex snapping, textures without perspective, three-point filtering), `shading: "vertex"`, `renderScale` with `upscale: "nearest"`, and `BrioDither`                                                                                                                                       |
| [`3d-platformer`](./3d-platformer/)               | A whole 3D platform game in the look of old consoles: a skinned robot led by a `BrioAnimationStateMachine`, `BrioCharacterBody3D` with the movement rules to copy (`mover.js`: coyote time, jump buffer, jump height, wall slide and wall jump, dash), a moving floor, a slope with a mesh collider, `BrioThirdPersonControls` that stay out of walls, particles and sounds. Its test plays it to the end and replays the recorded input |
| [`2d-action`](./2d-action/)                       | A side-scrolling action game by night: a `BrioCharacterBody2D` with one-way logs, lamps, embers and wisps that are `BrioLight2D` lights over stones with a normal map, reeds that bend for the keeper (`meshSprite`, `game.interaction`), `BrioParticleEmitter2D`, hit stop and camera shake, parallax layers and a 3D crystal between them (`pixelCamera`, `layerOrder`). Its test plays it to the end and replays the recorded input   |

The WebXR example is in [`brio-js/xr`](https://github.com/brio-js/xr/tree/main/examples/3d-vr-gallery).

## Running

```bash
npm install
npm run build
node e2e/serve.mjs 8080   # zero-dependency static server for the repository root; any static server works
```

Then open:

- http://localhost:8080/examples/ (list of every example)
- http://localhost:8080/examples/2d-star-catcher/
- http://localhost:8080/examples/3d-orbit-gallery/
- http://localhost:8080/examples/2d-tile-platformer/
- http://localhost:8080/examples/3d-lantern-courtyard/
- http://localhost:8080/examples/2d-visual-novel/
- http://localhost:8080/examples/2d-raster-rally/
- http://localhost:8080/examples/2d-scaling-arena/
- http://localhost:8080/examples/3d-skeleton-parade/
- http://localhost:8080/examples/3d-lod-forest/
- http://localhost:8080/examples/3d-sector-museum/
- http://localhost:8080/examples/3d-uneven-steps/
- http://localhost:8080/examples/3d-shader-lab/
- http://localhost:8080/examples/3d-retro-room/
- http://localhost:8080/examples/3d-platformer/
- http://localhost:8080/examples/2d-action/

Browsers keep audio muted until the first click or key press (autoplay policy); `BrioAudioMixer` resumes it
automatically on that first interaction.
