import type { ServerProps } from "../../ServerResource.ts";

const key = Symbol.for("@alchemy.run/convex/servers");
const shared: unknown = Reflect.get(globalThis, key);

/**
 * The props of each `Convex.Server` by id. They hold classes and Layers, so
 * they stay out of the resource's props, which go to the state. The deploy
 * reads them, and so does every function a generated module serves.
 *
 * One map for the process: a bundle that the deploy imports has its own copy
 * of this package, and must serve the stack's declarations, which the cron
 * jobs name.
 */
export const servers: Map<string, ServerProps> = shared instanceof Map ? shared : new Map();
Reflect.set(globalThis, key, servers);

/** The first registration wins: the stack's, before the deploy imports a bundle. */
export const register = (id: string, props: ServerProps) => {
  if (!servers.has(id)) servers.set(id, props);
};
