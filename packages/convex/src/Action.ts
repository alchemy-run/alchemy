import { declare } from "./internal/declare.ts";

/**
 * Declare a Convex action. An action may call the outside world, and calls
 * queries and mutations with {@link run}. It is not a transaction: each
 * `run` commits on its own.
 *
 * ### Declaring a Function
 * **Example:** An internal action a mutation schedules
 * ```typescript
 * export class Notify extends Convex.Action<Notify>()("messages:notify", {
 *   args: Schema.Struct({ id: Convex.Id("messages") }),
 *   internal: true,
 * }) {}
 * ```
 *
 * ### Running in Node.js
 * An action runs in Convex's default runtime unless its Layer says otherwise.
 * Give the Node.js handler a file of its own, because the bundle for the
 * default runtime leaves that file out.
 *
 * **Example:** `src/print.live.ts`
 * ```typescript
 * import { createHash } from "node:crypto";
 * import { Print } from "./print.ts";
 *
 * export const PrintLive = Layer.succeed(Print, {
 *   main: import.meta.url,
 *   runtime: "node",
 *   handler: ({ text }) => Effect.sync(() => createHash("sha256").update(text).digest("hex")),
 * });
 * ```
 *
 * @primitive
 * @product Functions
 */
export const Action = declare("action");
