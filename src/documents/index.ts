/**
 * Scenes as JSON documents (`@brio-js/core/documents`): made with `sceneFromDocument()`, written with
 * `sceneToDocument()` and changed while the game runs with `applySceneDocument()`.
 */
export { checkSceneDocument, BrioSceneDocumentError } from "./check";
export { sceneDocumentSchema } from "./schema";
export type { JsonSchema } from "./jsonSchema";
export {
    applySceneDocument,
    sceneFromDocument,
    sceneToDocument,
    type BrioSceneChanges,
    type BrioSceneDescription,
    type BrioSceneFromDocumentOptions,
} from "./scene";
export type * from "./types";
