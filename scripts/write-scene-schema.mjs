// Writes the JSON Schema of scene documents next to the build, for editors and tools that do not run the engine.
// `npm run build` runs it after the compiler.
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const dist = resolve(process.cwd(), "dist");
const { sceneDocumentSchema } = await import(
    pathToFileURL(resolve(dist, "documents/schema.js")).href
);
mkdirSync(resolve(dist, "meta"), { recursive: true });
writeFileSync(resolve(dist, "meta/scene.schema.json"), `${JSON.stringify(sceneDocumentSchema)}\n`);
