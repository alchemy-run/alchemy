import type * as cf from "@cloudflare/workers-types";
import { ALCHEMY_PHASE } from "alchemy/Phase";
import {
  makeWorkerLoaderClient,
  type WorkerLoaderClient,
} from "alchemy/Workers/Workerd/WorkerLoader";
import * as Effect from "effect/Effect";
import { makeRpcStub } from "./Rpc.ts";
import { Worker, WorkerEnvironment } from "./Worker.ts";

export type {
  DynamicWorkerEntrypoint,
  WorkerLoaderClient,
  WorkerLoaderWorkerCode,
  WorkerStub,
} from "alchemy/Workers/Workerd/WorkerLoader";

/**
 * Load and run Workers at runtime, from code the Worker holds as strings:
 * code a customer uploads, or a model writes. workerd compiles the code
 * into an isolate of its own in the same process, and the loaded Worker is
 * called over `fetch` or RPC like any other.
 *
 * A loaded Worker stays on the node that loaded it. workerd is not a
 * hardened sandbox: run a pool that loads code you don't trust on machines
 * that hold nothing else.
 *
 * ### Loading a Worker
 * **Example:** Run a module held as a string
 * ```typescript
 * export default class Runner extends Workerd.Worker<Runner>()(
 *   "Runner",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const loader = yield* Workerd.WorkerLoader("LOADER");
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const worker = yield* loader.load({
 *           compatibilityDate: "2026-01-01",
 *           mainModule: "main.js",
 *           modules: {
 *             "main.js": `export default { fetch: () => new Response("hello from loaded code") }`,
 *           },
 *           // No network for the loaded code.
 *           globalOutbound: null,
 *         });
 *         const response = yield* worker.fetch(HttpClientRequest.get("http://loaded/"));
 *         return HttpServerResponse.text(yield* response.text);
 *       }).pipe(Effect.orDie),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * **Example:** Cache a loaded Worker by name
 * ```typescript
 * const worker = yield* loader.get("plugin-v1", () => ({
 *   compatibilityDate: "2026-01-01",
 *   mainModule: "main.js",
 *   modules: { "main.js": source },
 * }));
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export const WorkerLoader = Effect.fn("Workerd.WorkerLoader")(function* (name = "LOADER") {
  if (!globalThis.__ALCHEMY_RUNTIME__) {
    yield* (yield* Worker).bind`${name}`({ bindings: [{ type: "worker_loader", name }] });
  }
  const loader: cf.WorkerLoader = yield* Effect.all([
    Effect.serviceOption(WorkerEnvironment),
    ALCHEMY_PHASE,
  ]).pipe(
    Effect.flatMap(([env, phase]) => {
      // Nothing to load into while planning: every method runs in a Worker.
      if (env._tag === "None" || phase === "plan") return Effect.succeed(undefined as never);
      const native = env.value[name];
      return native
        ? Effect.succeed(native as cf.WorkerLoader)
        : Effect.die(new Error(`WorkerLoader '${name}' not found in env`));
    }),
  );
  return { name, ...makeWorkerLoaderClient(loader, makeRpcStub) } satisfies WorkerLoaderClient & {
    name: string;
  };
});
