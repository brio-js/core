# From an empty folder to an installable game

This guide makes a small 2D game, builds it, and turns the build into something that people can install: an app of the browser
that also works without a network, a desktop program, and a mobile app. All of them use the same build.

You need [Node.js](https://nodejs.org) 20.19 or later. The code uses [Vite](https://vite.dev), but any bundler works.

## 1. The project

```bash
mkdir star-field && cd star-field
```

Create `package.json`:

```json
{
    "name": "star-field",
    "private": true,
    "type": "module",
    "scripts": {
        "dev": "vite",
        "build": "vite build && node scripts/offline.mjs",
        "preview": "vite preview"
    }
}
```

```bash
npm install @brio-js/core
```

```bash
npm install --save-dev vite
```

`vite.config.js`:

```js
import { defineConfig } from "vite";

// Relative paths, so that the same build runs in a folder of a site and inside a desktop or mobile shell
export default defineConfig({ base: "./", build: { target: "es2022" } });
```

`index.html`:

```html
<!doctype html>
<html lang="en">
    <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
        <meta name="theme-color" content="#101828" />
        <title>Star Field</title>
        <link rel="manifest" href="./manifest.webmanifest" />
        <link rel="icon" href="./icon.svg" />
        <style>
            html,
            body {
                margin: 0;
                height: 100%;
                background: #101828;
                overflow: hidden;
            }
            #game {
                width: 100%;
                height: 100%;
            }
        </style>
    </head>
    <body>
        <div id="game"></div>
        <script type="module" src="./src/main.js"></script>
    </body>
</html>
```

`public/icon.svg`, which is also the player of this game:

```svg
<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
    <rect width="512" height="512" fill="#101828" />
    <path d="M256 84l50 112 122 13-91 82 26 120-107-61-107 61 26-120-91-82 122-13z" fill="#ffd166" />
</svg>
```

## 2. The game

`src/main.js`:

```js
import { BrioGame, BrioObject2D, BrioSprite, BrioText, PlatformAdapter } from "@brio-js/core";

const game = new BrioGame({
    width: 640,
    height: 360,
    container: document.getElementById("game"),
});
game.useKeyboard();
game.useFullScreen("fit");
game.input.bind("left", "ArrowLeft", "a").bind("right", "ArrowRight", "d");

game.preload(() => [new BrioSprite("spr_star", "./icon.svg")])
    .load(() => {
        const star = new BrioObject2D("star", "spr_star");
        star.transform.scale = { x: 0.125, y: 0.125 };
        star.transform.position = { x: 288, y: 148 };
        return [star, new BrioText("hint", "Move with the arrow keys", { size: 18 })];
    })
    .update((updater, dt) => {
        const star = updater.getObject("star");
        star.transform.position.x += game.input.axis("left", "right") * 240 * dt;
    });

// A desktop or mobile shell has the files already
const inBrowser = PlatformAdapter.detectPlatform() === "browser";
if (import.meta.env.PROD && inBrowser && "serviceWorker" in navigator) {
    navigator.serviceWorker.register("./sw.js");
}
```

```bash
npm run dev
```

Vite prints an address. Open it, and move the star with the arrow keys.

## 3. An app that works without a network

A browser offers to install a page that has a manifest. `public/manifest.webmanifest`:

```json
{
    "name": "Star Field",
    "short_name": "Star Field",
    "start_url": "./",
    "scope": "./",
    "display": "fullscreen",
    "orientation": "landscape",
    "background_color": "#101828",
    "theme_color": "#101828",
    "icons": [
        { "src": "./icon.svg", "sizes": "any", "type": "image/svg+xml", "purpose": "any" },
        { "src": "./icon-192.png", "sizes": "192x192", "type": "image/png" },
        { "src": "./icon-512.png", "sizes": "512x512", "type": "image/png" }
    ]
}
```

Save the icon as PNG files of 192 and 512 pixels too (`public/icon-192.png` and `public/icon-512.png`): some systems do not
read SVG icons.

A service worker answers the requests of the page from a copy on the device. This script writes one after each build, with the
list of all files. That list matters: the engine loads its renderers and model loaders only when a game needs them, so a worker
that stores what it has seen could miss one. `scripts/offline.mjs`:

```js
// Writes dist/sw.js, a service worker that stores every file of the build. Its name changes with the content, so a new
// build replaces the files of the old one.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";

const files = readdirSync("dist", { recursive: true, withFileTypes: true })
    .filter((file) => file.isFile() && file.name !== "sw.js")
    .map((file) => `${file.parentPath}/${file.name}`.replaceAll("\\", "/").slice("dist/".length))
    .sort();
const hash = createHash("sha256");
for (const file of files) hash.update(file).update(readFileSync(`dist/${file}`));
const cacheName = `star-field-${hash.digest("hex").slice(0, 12)}`;

writeFileSync(
    "dist/sw.js",
    `const CACHE = ${JSON.stringify(cacheName)};
const FILES = ${JSON.stringify(["./", ...files])};

self.addEventListener("install", (event) => {
    event.waitUntil(caches.open(CACHE).then((cache) => cache.addAll(FILES)));
});

self.addEventListener("activate", (event) => {
    const old = (name) => name.startsWith("star-field-") && name !== CACHE;
    event.waitUntil(
        caches.keys().then((names) => Promise.all(names.filter(old).map((name) => caches.delete(name)))),
    );
});

self.addEventListener("fetch", (event) => {
    if (event.request.method !== "GET") return;
    // ignoreVary: servers mark files with "Vary: Origin", and a stored copy would then not count for a module script
    const options = { ignoreSearch: event.request.mode === "navigate", ignoreVary: true };
    event.respondWith(
        caches
            .open(CACHE)
            .then((cache) => cache.match(event.request, options))
            .then((stored) => stored ?? fetch(event.request)),
    );
});
`,
);
console.log(`dist/sw.js: ${files.length} files, ${cacheName}`);
```

```bash
npm run build
```

```bash
npm run preview
```

Open the address, then stop the preview server and reload: the game still runs. The address bar of Chrome and Edge now has a
button to install it; in Safari it is "Add to Home Screen" or "Add to Dock".

Good to know:

- Service workers need HTTPS, except on `localhost`. To publish, copy `dist/` to any static host.
- A new build is downloaded in the background while the old one runs, and is used once all its tabs were closed.
- This worker stores everything. For a large game, leave the levels out of `FILES` and store each one when it is played.
- Progress that `game.saves` and `game.state` keep belongs to the address of the page. Call `navigator.storage.persist()` after
  the first save, so that a full disk does not remove it.

## 4. A desktop program

[Electron](https://www.electronjs.org) opens the build in a window of its own.

```bash
npm install --save-dev electron
```

`desktop/main.cjs`:

```js
const { app, BrowserWindow, net, protocol } = require("electron");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

// The build is served under app://game/, because pages opened from file:// cannot fetch() their models and levels
protocol.registerSchemesAsPrivileged([
    { scheme: "app", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

app.whenReady().then(() => {
    const root = path.join(__dirname, "../dist");
    protocol.handle("app", (request) => {
        const name = decodeURIComponent(new URL(request.url).pathname);
        const file = path.join(root, name === "/" ? "index.html" : name);
        // Nothing outside the build
        if (!file.startsWith(root + path.sep)) return new Response(null, { status: 404 });
        return net.fetch(pathToFileURL(file).toString());
    });
    const window = new BrowserWindow({ width: 1280, height: 720, autoHideMenuBar: true });
    window.loadURL("app://game/");
});
app.on("window-all-closed", () => app.quit());
```

Add this line to the scripts of `package.json`:

```json
"desktop": "npm run build && electron desktop/main.cjs"
```

```bash
npm run desktop
```

`PlatformAdapter.detectPlatform()` now gives `"electron"`, and the game does not register the service worker. The saves are in the
user folder of the program. To make installers, use a packager such as [Electron Forge](https://www.electronforge.io). For native
dialogs to import and export saves, set `PlatformAdapter.fileHooks`.

## 5. A mobile app

[Capacitor](https://capacitorjs.com) puts the build into an Android or iOS project. That project is then built with Android Studio
or Xcode.

```bash
npm install @capacitor/core @capacitor/android
```

```bash
npm install --save-dev @capacitor/cli
```

```bash
npx cap init "Star Field" com.example.starfield --web-dir dist
```

```bash
npx cap add android
```

After each build, copy it into the app and open the project:

```bash
npm run build && npx cap sync && npx cap open android
```

A phone has no keyboard. In `src/main.js`, import `BrioUICanvas` and `BrioUIVirtualStick` too, and add a stick for the thumb, which
shows itself on touch screens only:

```js
const controls = new BrioUICanvas(game, { name: "controls", padding: 24 });
controls.add(new BrioUIVirtualStick({ control: "move", anchor: "bottom-left" }));
game.input.bind("left", "ArrowLeft", "a", { device: "virtual", control: "move", axis: 0, direction: -1 });
game.input.bind("right", "ArrowRight", "d", { device: "virtual", control: "move", axis: 0, direction: 1 });
```

## 6. Before you publish

- **Size.** A game starts with about 160 kB of engine after gzip, plus 45 kB for the renderer of its device. Model loaders
  follow when a model is loaded. `vite build` prints the size of each file.
- **Slow devices.** `game.rendering.quality = "low"` draws fewer pixels, smaller shadows and no glow. Offer it in a menu, and keep
  the choice:

  ```js
  const options = game.state.define("options", { defaults: { quality: "high" }, tier: "local" });
  game.rendering.quality = options.get("quality");
  options.subscribe(() => (game.rendering.quality = options.get("quality")));
  ```

  `game.rendering.dynamicResolution` lowers the resolution by itself while frames take too long.
- **Meshes.** `@brio-js/core/meshopt` reads models that were compressed with `gltfpack`.
- **Renderers.** Open the game with `renderBackend: "webgl2"` and `"canvas2d"` once: not every player has WebGPU.
