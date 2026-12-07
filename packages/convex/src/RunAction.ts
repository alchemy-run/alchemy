import * as functions from "@distilled.cloud/convex/functions";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { type ConvexFunctionError, onHost, unwrap } from "./BindingHttp.ts";
import type { Deployment } from "./Deployment.ts";
import { createOnce } from "./internal/retry.ts";

export type RunActionError = ConvexFunctionError | functions.ActionError;

/**
 * Run a public action by path, such as `messages:list`, with Convex JSON
 * values. A Confect app calls its functions through `Convex.ConfectClient`.
 */
export interface RunActionClient {
  <A = unknown>(
    path: string,
    args?: Record<string, unknown>,
  ): Effect.Effect<A, RunActionError, RuntimeContext>;
}

/**
 * Run a public Convex action from a Worker, Lambda or other host.
 *
 * It needs no credentials and grants nothing: the host gets the deployment's
 * URL. A function that throws fails with `ConvexFunctionError`. Values use
 * Convex's JSON format, so `Int64` and `Bytes` arrive as tagged objects.
 *
 * ### Calling a Function
 * **Example:** Run an action in a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const run = yield* Convex.RunAction(Backend);
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* run("messages:ping", { n: 41 });
 *       return yield* HttpServerResponse.json(result);
 *     }),
 *   };
 * }).pipe(Effect.provide(Convex.RunActionHttp));
 * ```
 *
 * @binding
 * @product Functions
 */
export interface RunAction extends Binding.Service<
  RunAction,
  "Convex.RunAction",
  (deployment: Deployment) => Effect.Effect<RunActionClient>
> {}

export const RunAction = Binding.Service<RunAction>("Convex.RunAction");

/** Implementation over Convex's public HTTP API, usable from any host. */
export const RunActionHttp = Layer.effect(
  RunAction,
  Effect.succeed(
    Effect.fn(function* (deployment: Deployment) {
      const on = onHost(yield* deployment.url);
      const send = (path: string, args: Record<string, unknown>) =>
        // Not idempotent: a retry after a lost response would run it twice.
        createOnce(functions.action({ path, args, format: "json" }));
      return ((path: string, args: Record<string, unknown> = {}) =>
        send(path, args).pipe(
          Effect.flatMap((response) => unwrap(path, response)),
          on,
        )) as RunActionClient;
    }),
  ),
);
