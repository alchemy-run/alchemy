import type { ServerProps } from "../../ServerResource.ts";

/**
 * The props of each `Convex.Server` by id. They hold classes and Layers, so
 * they stay out of the resource's props, which go to the state. The deploy
 * reads them, and so does every function a generated module serves.
 */
export const servers = new Map<string, ServerProps>();
