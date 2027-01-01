// Scene document: a harbor written as JSON, edited while it runs.
// Shows: sceneFromDocument() with assets, prefabs, parts and lights from a file, code that finds an object by name and
// moves it, applySceneDocument() for each edit (the boat keeps rocking), the problems of a broken document, and
// sceneToDocument() to write what the game changed.
import { BrioGame } from "../../dist/index.js";
import {
    applySceneDocument,
    BrioSceneDocumentError,
    sceneFromDocument,
    sceneToDocument,
} from "../../dist/documents/index.js";

const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const source = /** @type {HTMLTextAreaElement} */ (byId("source"));

const params = new URLSearchParams(location.search);
const game = new BrioGame({
    width: 640,
    height: 480,
    container: byId("game"),
    dimension: "3d",
    renderBackend: /** @type {any} */ (params.get("backend")) ?? "auto",
});

const text = await (await fetch("./harbor.json")).text();
source.value = text;

/** Opens a scene made from a document. What the boat does is code: the document only says where it is. */
function open(/** @type {unknown} */ harbor) {
    const scene = sceneFromDocument(harbor);
    let time = 0;
    scene.onUpdate((_, delta) => {
        time += delta;
        const boat = scene.objects3D.get("boat");
        if (!boat) return;
        boat.transform.rotation.z = Math.sin(time * 1.3) * 0.08;
    });
    return scene;
}

let scene = open(JSON.parse(text));
game.addScene(scene);
// Starts the frames; what moves is in the scene
game.update(() => {});

/** @type {any} */ (window).brioGame = game; // For the browser console

/** Says what an edit did, or what is wrong with it. */
function show(/** @type {string} */ status, /** @type {readonly string[]} */ lines, bad = false) {
    byId("status").textContent = status;
    byId("status").classList.toggle("bad", bad);
    byId("lines").replaceChildren(
        ...lines.slice(0, 8).map((line) => {
            const item = document.createElement("li");
            item.textContent = line;
            return item;
        }),
    );
}

/** Applies what was typed. The scene stays as it was while the text is broken. */
function apply() {
    try {
        const { applied, needsNewScene } = applySceneDocument(scene, JSON.parse(source.value));
        if (needsNewScene.length > 0) show('Press "Start again" to see:', needsNewScene);
        else show(applied.length > 0 ? "Changed:" : "Nothing changed.", applied);
    } catch (error) {
        const problems = error instanceof BrioSceneDocumentError ? error.problems : [String(error)];
        show("Not applied:", problems, true);
    }
}

let waiting = 0;
source.addEventListener("input", () => {
    clearTimeout(waiting);
    waiting = setTimeout(apply, 250);
});

byId("restart").addEventListener("click", async () => {
    try {
        const next = open(JSON.parse(source.value));
        await game.scenes.unload(scene.name);
        scene = next;
        game.addScene(scene);
        await game.ready();
        show("Started again.", []);
    } catch (error) {
        const problems = error instanceof BrioSceneDocumentError ? error.problems : [String(error)];
        show("Not started:", problems, true);
    }
});

byId("write").addEventListener("click", () => {
    const written = sceneToDocument(scene);
    source.value = `${JSON.stringify(written.document, null, 4)}\n`;
    show("Written from the scene as it is now.", written.skipped);
});

show("Edit the document: the scene changes while it runs.", []);
