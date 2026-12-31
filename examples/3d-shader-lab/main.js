// Shader Lab: edit the hooks of a BrioShader and see the result while you type.
// Shows: both languages of a shader (GLSL runs on WebGL2, WGSL on WebGPU: change with ?backend=), shader.onCompile() with the
// lines of the errors, sources replaced while the game runs (a broken one keeps the last good one on screen), and
// material parameters bound to controls.
import {
    BrioCamera3D,
    BrioGame,
    BrioLight,
    BrioMaterial,
    BrioMesh,
    BrioObject3D,
    BrioShader,
} from "../../dist/index.js";
import { PRESETS } from "./shaders.js";

/** @typedef {"glsl" | "wgsl"} Language */
/** @typedef {"fragment" | "vertex"} Hook */

const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const source = /** @type {HTMLTextAreaElement} */ (byId("source"));
const presets = /** @type {HTMLSelectElement} */ (byId("preset"));

// -> GAME: a ball and a floor, and one material whose shader the page edits
const params = new URLSearchParams(location.search);
const game = new BrioGame({
    width: 640,
    height: 480,
    container: byId("game"),
    dimension: "3d",
    renderBackend: /** @type {any} */ (params.get("backend")) ?? "auto",
});

const shader = new BrioShader("shd_lab", { glsl: PRESETS[0].glsl, wgsl: PRESETS[0].wgsl });
const material = new BrioMaterial("mat_lab", {
    shading: "standard",
    color: "#ffffff",
    shader,
    parameters: { ...PRESETS[0].parameters },
});

game.preload(() => [
    BrioMesh.createSphere("mesh_ball", 1, 64),
    BrioMesh.createPlane("mesh_floor", 12, 12, 1),
    new BrioMaterial("mat_floor", { shading: "standard", color: "#39424f", roughness: 0.8 }),
    shader,
    material,
]);

const ball = new BrioObject3D("obj_ball", "mesh_ball", "mat_lab");
game.load(() => {
    ball.transform.position = { x: 0, y: 1.25, z: 0 };
    const floor = new BrioObject3D("obj_floor", "mesh_floor", "mat_floor");
    const camera = new BrioCamera3D("cam_main", {
        position: { x: 0, y: 2.2, z: 4.2 },
        target: { x: 0, y: 1.1, z: 0 },
        clearColor: "#0d1320",
    });
    return [
        ball,
        floor,
        camera,
        new BrioLight("light_sky", "hemisphere", { intensity: 0.5 }),
        new BrioLight("light_sun", "directional", {
            direction: { x: -1, y: -2, z: -1.4 },
            intensity: 1.4,
            castShadow: true,
        }),
    ];
});

game.update((_, delta) => {
    ball.transform.rotation.y += delta * 0.4;
});

/** @type {any} */ (window).brioGame = game; // For the browser console

// -> EDITOR
/** Sources as typed, which may be broken. */
const drafts = structuredClone(PRESETS);
let preset = 0;
/** @type {Language} */
let language = "glsl";
/** @type {Hook} */
let hook = "fragment";
/** Language the running backend reads; undefined on the 2D canvas, which draws without custom shaders. @type {Language | undefined} */
let running;
/** @type {readonly import("../../dist/index.js").BrioShaderError[]} */
let errors = [];

/** Shows the numbers of the lines, those with an error marked. */
function drawLines() {
    const bad = new Set(errors.filter((error) => error.hook === hook).map((error) => error.line));
    const shown = language === running;
    byId("lines").replaceChildren(
        ...source.value.split("\n").map((_, i) => {
            const line = document.createElement("div");
            line.textContent = String(i + 1);
            line.classList.toggle("bad", shown && bad.has(i + 1));
            return line;
        }),
    );
    byId("lines").scrollTop = source.scrollTop;
}

/** Puts the cursor on a line of a hook. */
function goTo(/** @type {Hook} */ target, /** @type {number} */ line) {
    if (!running) return;
    language = running;
    hook = target;
    showSource();
    const start =
        source.value
            .split("\n")
            .slice(0, line - 1)
            .join("\n").length + (line > 1 ? 1 : 0);
    source.focus();
    source.setSelectionRange(start, start);
}

function showResult(/** @type {string} */ status) {
    const box = byId("status");
    box.textContent = status;
    box.classList.toggle("bad", errors.length > 0);
    byId("errors").replaceChildren(
        ...errors.map((error) => {
            const item = document.createElement("li");
            const button = document.createElement("button");
            const { hook: where, line } = error;
            button.textContent = where ? `${where}, line ${line}: ${error.message}` : error.message;
            if (where && line) button.onclick = () => goTo(where, line);
            item.append(button);
            return item;
        }),
    );
    drawLines();
}

function showSource() {
    source.value = drafts[preset][language][hook];
    for (const button of document.querySelectorAll("button[data-language]")) {
        const { dataset } = /** @type {HTMLElement} */ (button);
        button.setAttribute("aria-pressed", String(dataset.language === language));
    }
    for (const button of document.querySelectorAll("button[data-hook]")) {
        const { dataset } = /** @type {HTMLElement} */ (button);
        button.setAttribute("aria-pressed", String(dataset.hook === hook));
    }
    drawLines();
}

/** Gives the typed sources to the shader. The next frame compiles them, and onCompile() says how it went. */
function apply() {
    const { glsl, wgsl } = drafts[preset];
    try {
        shader.fragment = glsl.fragment;
        shader.vertex = glsl.vertex;
        shader.wgsl = wgsl;
    } catch (error) {
        // Names that start with "brio_" are refused before the compiler sees them
        errors = [{ message: error instanceof Error ? error.message : String(error) }];
        showResult("Not applied.");
    }
}

let compiled = false;
shader.onCompile((result) => {
    compiled ||= result.ok;
    // An answer about a source that was replaced meanwhile
    if (result.version !== shader.version) return;
    errors = result.errors;
    const name = result.backend === "webgpu" ? "WebGPU" : "WebGL2";
    showResult(
        result.ok
            ? `Compiled for ${name}.`
            : `${name} refused this source. ${compiled ? "The last one that compiled" : "The plain material"} is still on screen.`,
    );
});

// -> CONTROLS, from the comments after the parameters of either language
const PARAMETER =
    /(?:uniform\s+\w+\s+(\w+)\s*;|(\w+)\s*:\s*\w+\s*,)\s*\/\/\s*@(?:(color)|range\(\s*([-\d.]+)\s*,\s*([-\d.]+)\s*\))/g;

function drawParameters() {
    const box = byId("parameters");
    box.replaceChildren();
    const code = drafts[preset][running ?? "glsl"];
    for (const [, uniform, field, color, min, max] of (code.fragment + code.vertex).matchAll(
        PARAMETER,
    )) {
        const name = uniform ?? field;
        const label = document.createElement("label");
        const input = document.createElement("input");
        const shown = document.createElement("output");
        input.id = `parameter_${name}`;
        label.htmlFor = input.id;
        label.textContent = name;
        input.type = color ? "color" : "range";
        if (!color) {
            input.min = min;
            input.max = max;
            input.step = "any";
        }
        input.value = String(material.parameters[name] ?? (color ? "#ffffff" : min));
        const update = () => {
            material.set(name, color ? input.value : input.valueAsNumber);
            shown.value = color ? "" : String(Math.round(input.valueAsNumber * 100) / 100);
        };
        input.oninput = update;
        update();
        box.append(label, input, shown);
    }
}

let waiting = 0;
source.addEventListener("input", () => {
    drafts[preset][language][hook] = source.value;
    drawLines();
    clearTimeout(waiting);
    waiting = setTimeout(() => {
        apply();
        drawParameters();
        if (language !== running) {
            showResult(`This page draws with the ${running?.toUpperCase() ?? "2D canvas"} source.`);
        }
    }, 250);
});
source.addEventListener("scroll", () => (byId("lines").scrollTop = source.scrollTop));

byId("languages").addEventListener("click", ({ target }) => {
    const chosen = /** @type {HTMLElement} */ (target).dataset.language;
    if (chosen) language = /** @type {Language} */ (chosen);
    showSource();
});
byId("hooks").addEventListener("click", ({ target }) => {
    const chosen = /** @type {HTMLElement} */ (target).dataset.hook;
    if (chosen) hook = /** @type {Hook} */ (chosen);
    showSource();
});

presets.append(...PRESETS.map(({ name }, i) => new Option(name, String(i))));
presets.addEventListener("change", () => {
    preset = Number(presets.value);
    for (const [name, value] of Object.entries(PRESETS[preset].parameters))
        material.set(name, value);
    showSource();
    apply();
    drawParameters();
});

await game.ready();
const backend = game.renderBackend?.backendType;
if (backend === "webgpu" || backend === "webgl2") {
    running = backend === "webgpu" ? "wgsl" : "glsl";
    language = running;
} else showResult("No GPU backend: the 2D canvas draws the ball without its shader.");
const other = running === "wgsl" ? "webgl2" : "webgpu";
const link = /** @type {HTMLAnchorElement} */ (byId("switch"));
link.href = `?backend=${other}`;
link.textContent = `Draw with ${other === "webgpu" ? "WebGPU" : "WebGL2"}`;
showSource();
drawParameters();
