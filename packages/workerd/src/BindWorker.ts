import { isDeclaration } from "alchemy/Declared";
import { isHostResource } from "alchemy/Resource";
import type { Rpc } from "alchemy/Rpc";
import { bindingName } from "alchemy/Util/BindingName";
import workerdModule from "alchemy/Workers/Workerd/Module";
import * as Effect from "effect/Effect";
import { makeRpcStub } from "./Rpc.ts";
import { Worker, WorkerEnvironment } from "./Worker.ts";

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
  if (yield* isHostResource(workerEff, self)) {
    // A Worker binding itself. Yielding its own class here would wait on
    // its own construction, and workerd's `ctx.exports.default` is already
    // a loopback to this Worker's default entrypoint.
    return makeRpcStub<Shape>(
      workerdModule.pipe(Effect.map(({ exports }) => (exports as Record<string, unknown>).default)),
    );
  }
  const worker = isDeclaration(workerEff)
    ? yield* workerEff as Effect.Effect<Worker & Rpc<Shape>, never, Req>
    : (workerEff as Worker & Rpc<Shape>);
  yield* self.bind`${worker}`({
    bindings: [{ type: "service", name: bindingName(worker), service: worker.workerName }],
  });

  // This runs at init, at plan and when an isolate starts. The binding is
  // only in `env` once an event runs, so the stub resolves it per call.
  const stub = WorkerEnvironment.pipe(
    Effect.map((env) => (env as Record<string, unknown>)[bindingName(worker)]),
  );
  return makeRpcStub<Shape>(stub);
});
