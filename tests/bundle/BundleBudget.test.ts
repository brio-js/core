// @vitest-environment node
import { resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { build, type Rollup } from "vite";
import { describe, expect, it } from "vitest";

// What a player downloads before a game starts, in kB after gzip (X-03). A change that goes over a budget either gets
// smaller, moves behind an `import()`, or raises the number here, where a review sees it.
const START_BUDGETS = {
    "a 2D game": {
        code: 'import { BrioGame, BrioObject2D, BrioSprite, BrioText } from "@root";\nconsole.log(BrioGame, BrioObject2D, BrioSprite, BrioText);',
        budget: 166,
    },
    "a 3D game": {
        code: 'import { BrioCamera3D, BrioGame, BrioLight, BrioMaterial, BrioMesh, BrioModel, BrioObject3D } from "@root";\nconsole.log(BrioCamera3D, BrioGame, BrioLight, BrioMaterial, BrioMesh, BrioModel, BrioObject3D);',
        budget: 166,
    },
    "@brio-js/core/procedural": {
        code: 'import * as all from "@src/animation/procedural";\nconsole.log(all);',
        budget: 4,
    },
    "@brio-js/core/rigging": {
        code: 'import * as all from "@src/animation/BrioSkinBinder";\nconsole.log(all);',
        budget: 7.9,
    },
    // What it adds to a game comes on top of the classes that it makes, which a game has already
    "@brio-js/core/documents and a 3D game": {
        code: 'import { BrioGame } from "@root";\nimport * as all from "@src/documents/index";\nconsole.log(BrioGame, all);',
        budget: 180,
    },
    "@brio-js/core/streaming and a 3D game": {
        code: 'import { BrioGame } from "@root";\nimport * as all from "@src/streaming/index";\nconsole.log(BrioGame, all);',
        budget: 169,
    },
    "@brio-js/core/meshopt": {
        code: 'import * as all from "@src/assets/plugins/meshopt";\nconsole.log(all);',
        budget: 4.3,
    },
};

/** What the engine loads only when a game needs it, with what it brings along. */
const LAZY_BUDGETS = {
    WebGPUBackend: 49,
    WebGL2Backend: 49,
    Canvas2DBackend: 3.4,
    GLBLoader: 11.6,
    OBJLoader: 1.5,
    GLBWriter: 5.3,
};

const ENTRY = "virtual:entry";

/** The chunks of a production build of `code`, by file name. */
async function bundle(code: string): Promise<Map<string, Rollup.OutputChunk>> {
    const result = await build({
        root: resolve(__dirname, "../.."),
        configFile: false,
        logLevel: "error",
        resolve: {
            alias: [
                { find: "@root", replacement: resolve(__dirname, "../../src/index.ts") },
                { find: "@src", replacement: resolve(__dirname, "../../src") },
            ],
        },
        plugins: [
            {
                name: "entry",
                resolveId: (id) => (id === ENTRY ? `\0${ENTRY}` : undefined),
                load: (id) => (id === `\0${ENTRY}` ? code : undefined),
            },
        ],
        build: {
            write: false,
            target: "es2022",
            modulePreload: false,
            rollupOptions: { input: ENTRY },
        },
    });
    const chunks = new Map<string, Rollup.OutputChunk>();
    for (const { output } of [result].flat() as Rollup.RollupOutput[]) {
        for (const file of output) if (file.type === "chunk") chunks.set(file.fileName, file);
    }
    return chunks;
}

/** Adds `name` and what it imports to `into`. */
function collect(
    chunks: Map<string, Rollup.OutputChunk>,
    name: string,
    into: Set<string>,
): Set<string> {
    const chunk = chunks.get(name);
    if (!chunk || into.has(name)) return into;
    into.add(name);
    for (const next of chunk.imports) collect(chunks, next, into);
    return into;
}

function kilobytes(chunks: Map<string, Rollup.OutputChunk>, names: Iterable<string>): number {
    let bytes = 0;
    for (const name of names) bytes += gzipSync(chunks.get(name)?.code ?? "").length;
    return bytes / 1000;
}

describe("bundle budgets", () => {
    for (const [name, { code, budget }] of Object.entries(START_BUDGETS)) {
        it(`${name} starts with less than ${budget} kB`, async () => {
            const chunks = await bundle(code);
            const start = new Set<string>();
            for (const chunk of chunks.values()) {
                if (chunk.isEntry) collect(chunks, chunk.fileName, start);
            }
            const size = kilobytes(chunks, start);
            // A budget far above the size lets a mistake through: lower it with the code
            expect(size).toBeGreaterThan(budget * 0.8);
            expect(size).toBeLessThan(budget);
        }, 60_000);
    }

    it("loads backends, model loaders and the exporter only when a game needs them", async () => {
        const chunks = await bundle(START_BUDGETS["a 3D game"].code);
        const start = new Set<string>();
        for (const chunk of chunks.values()) {
            if (chunk.isEntry) collect(chunks, chunk.fileName, start);
        }
        for (const [name, budget] of Object.entries(LAZY_BUDGETS)) {
            const chunk = [...chunks.values()].find((c) => c.name === name);
            expect(chunk, name).toBeDefined();
            if (!chunk) continue;
            expect(start.has(chunk.fileName), `${name} at the start`).toBe(false);
            const own = collect(chunks, chunk.fileName, new Set());
            const size = kilobytes(
                chunks,
                [...own].filter((file) => !start.has(file)),
            );
            expect(size, name).toBeGreaterThan(budget * 0.8);
            expect(size, name).toBeLessThan(budget);
        }
    }, 60_000);
});
