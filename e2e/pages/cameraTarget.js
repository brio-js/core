// A camera that draws into an image, shown by a material on the canvas (P-05).
import * as B from "/dist/index.js";

/** Colors of the canvas at the four quarters of a screen that shows what the other camera sees. */
export async function measure(backend) {
    const container = document.createElement("div");
    document.body.append(container);
    const game = new B.BrioGame({
        width: 40,
        height: 40,
        container,
        dimension: "3d",
        renderBackend: backend,
        pixelRatio: 1,
        pauseWhenHidden: false,
    });
    const target = new B.BrioRenderTarget("rt", { width: 32, height: 32 });
    const at = (name, material, x, y, z) => {
        const object = new B.BrioObject3D(name, "mesh_box", material);
        object.transform.position = { x, y, z };
        return object;
    };
    game.preload(() => [
        B.BrioMesh.createBox("mesh_box", 1, 1, 1),
        B.BrioMesh.createBox("mesh_screen", 2, 2, 0.1),
        new B.BrioMaterial("mat_red", { shading: "unlit", color: "#ff0000" }),
        new B.BrioMaterial("mat_green", { shading: "unlit", color: "#00ff00" }),
        new B.BrioMaterial("mat_screen", { shading: "unlit", texture: target.texture() }),
    ]);
    game.load(() => [
        // First in the list: a camera with a target must not become the one of the canvas
        new B.BrioCamera3D("cam_map", {
            projection: "orthographic",
            orthoSize: 1,
            position: { x: 100, y: 0, z: 5 },
            target: { x: 100, y: 0, z: 0 },
            clearColor: "#0000ff",
            renderTarget: target,
        }),
        new B.BrioCamera3D("cam", {
            projection: "orthographic",
            orthoSize: 1,
            position: { x: 0, y: 0, z: 5 },
            target: { x: 0, y: 0, z: 0 },
            clearColor: "#ffffff",
        }),
        // The upper left of the image is red and the lower right green
        at("red", "mat_red", 99.5, 0.5, 0),
        at("green", "mat_green", 100.5, -0.5, 0),
        new B.BrioObject3D("screen", "mesh_screen", "mat_screen"),
    ]);
    await game.ready();
    const actual = game.renderBackend?.backendType;
    if (actual !== backend) throw new Error(`expected ${backend}, the game runs on ${actual}`);
    game.renderFrame();
    const ctx = game.canvas.getContext("2d");
    const color = (x, y) => [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)].join();
    const colors = [color(10, 10), color(30, 10), color(10, 30), color(30, 30)];
    game.end();
    container.remove();
    return colors;
}
