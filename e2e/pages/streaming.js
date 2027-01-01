// A camera over a world of 16 cells in a row, each with a mesh and a picture of its own (C-07).
import {
    BrioCamera3D,
    BrioGame,
    BrioLight,
    BrioMaterial,
    BrioMesh,
    BrioObject3D,
    BrioScene,
    BrioTexture,
} from "/dist/index.js";
import { BrioWorldStreamer, gridCells } from "/dist/streaming/index.js";

const CELL = 10;
const CELLS = 16;

/** Address of a picture that no other cell has, so its memory has to be freed with the cell. */
function picture(column) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 64;
    const context = canvas.getContext("2d");
    context.fillStyle = `hsl(${column * 22} 70% 55%)`;
    context.fillRect(0, 0, 64, 64);
    return canvas.toDataURL();
}

/**
 * Crosses the world and back.
 *
 * @returns The memory and the open cells whenever the camera stands in the middle of a cell
 */
export async function crossWorld() {
    const game = new BrioGame({
        width: 160,
        height: 120,
        container: document.getElementById("game"),
        dimension: "3d",
        renderBackend: "webgl2",
    });
    const camera = new BrioCamera3D("cam", { position: { x: 5, y: 12, z: 16 } });
    game.addScene(new BrioScene("sky").load(() => [camera, new BrioLight("sun", "directional")]));
    await game.ready();
    const world = new BrioWorldStreamer(game, {
        cells: gridCells({ columns: CELLS, rows: 1, cellSize: CELL }, ({ column, x }) => ({
            preload: () => [
                BrioMesh.createSphere(`mesh_${column}`, 0.8, 12),
                new BrioMaterial(`mat_${column}`, { texture: new BrioTexture(picture(column)) }),
            ],
            *build() {
                for (let i = 0; i < 40; i++) {
                    const ball = new BrioObject3D(
                        `ball_${column}_${i}`,
                        `mesh_${column}`,
                        `mat_${column}`,
                    );
                    ball.transform.position = { x: x + 1 + (i % 5) * 2, y: 0, z: 1 + (i >> 3) * 2 };
                    yield ball;
                }
            },
        })),
        sources: [camera],
        loadDistance: 8,
        unloadDistance: 12,
        itemsPerFrame: 16,
    });
    game.systems.add(world);

    const stops = [];
    const columns = Array.from({ length: CELLS }, (_, i) => i);
    for (const column of [...columns, ...columns.reverse()]) {
        const x = (column + 0.5) * CELL;
        camera.position.x = x;
        camera.target = { x, y: 0, z: 5 };
        for (let i = 0; i < 300; i++) {
            game.step(1 / 60);
            await new Promise((resolve) => setTimeout(resolve, 0));
            if (world.isSettled) break;
        }
        // The frame that draws the last cell that opened
        game.step(1 / 60);
        const { memory, objects3DDrawn } = game.renderStats;
        stops.push({ column, open: world.open, memory: { ...memory }, drawn: objects3DDrawn });
    }
    game.end();
    return stops;
}
