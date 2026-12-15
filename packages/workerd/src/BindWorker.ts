import type { Rpc } from "alchemy/Rpc";
import { isYieldableEffectLike } from "alchemy/Util/effect";
import workerdModule from "alchemy/Workers/Workerd/Module";
import * as Effect from "effect/Effect";
import { makeRpcStub } from "./Rpc.ts";
import { Worker, WorkerEnvironment } from "./Worker.ts";

const isHostWorker = (target: unknown, host: Worker): boolean => {
  if (typeof target !== "function" && (typeof target !== "object" || target === null)) {
    return false;
  }
  if ("FQN" in target) return target.FQN === host.FQN;
  return "LogicalId" in target && target.LogicalId === host.LogicalId;
};

/**
 * Bind another Worker of the pool and obtain a typed client of its RPC
 * methods. A call goes from isolate to isolate inside the node, so it
 * needs no address or credential, and carries Effect failures and Streams
 * as the methods return them.
 *
 * The Worker being called must be on the same pool: workerd binds services
 * by name within one configuration.
 *
 * ### Calling another Worker's methods
 * **Example:** A Worker that exposes a method, and one that calls it
 * ```typescript
 * export class Backend extends Workerd.Worker<Backend>()(
 *   "Backend",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     return { greet: (name: string) => Effect.succeed(`hello ${name}`) };
 *   }),
 * ) {}
 *
 * export default class Front extends Workerd.Worker<Front>()(
 *   "Front",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const backend = yield* Workerd.bindWorker(Backend);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         return HttpServerResponse.text(yield* backend.greet("sam"));
 *       }),
 *     };
 *   }),
 * ) {}
 * ```
 *
 * @binding
 * @product Workers
 * @category Workers & Compute
 */
export const bindWorker = Effect.fn(function* <Shape, Req = never>(
  workerEff: (Worker & Rpc<Shape>) | Effect.Effect<Worker & Rpc<Shape>, never, Req>,
) {
  const self = yield* Worker;
  if (isHostWorker(workerEff, self)) {
    // A Worker binding itself. Yielding its own class here would wait on
    // its own construction, and workerd's `ctx.exports.default` is already
    // a loopback to this Worker's default entrypoint.
    return makeRpcStub<Shape>(
      workerdModule.pipe(Effect.map(({ exports }) => (exports as Record<string, unknown>).default)),
      { service: self.LogicalId },
    );
  }
  // Worker classes and regular Effects are both yieldable here.
  const worker = isYieldableEffectLike(workerEff)
    ? yield* workerEff as Effect.Effect<Worker & Rpc<Shape>, never, Req>
    : workerEff;
  yield* self.bind`${worker}`({
    bindings: [{ type: "service", name: worker.LogicalId, service: worker.workerName }],
  });

  // This runs at init, at plan and when an isolate starts. The binding is
  // only in `env` once an event runs, so the stub resolves it per call.
  const stub = WorkerEnvironment.pipe(
    Effect.map((env) => (env as Record<string, unknown>)[worker.LogicalId]),
  );
  return makeRpcStub<Shape>(stub, { service: worker.LogicalId });
});
