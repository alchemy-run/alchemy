import type { RecreatePodError, RestartApplicationError } from "@distilled.cloud/bunny/containers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Application } from "./Application.ts";

/** What {@link Restart} gives for the bound application. */
export interface RestartClient {
  /** Restart every pod of the application, as a rolling update. */
  restart(): Effect.Effect<void, RestartApplicationError, RuntimeContext>;
  /**
   * Delete one pod and start a new one in its place. `podId` is a pod's
   * `name` from {@link GetOverview}.
   */
  recreatePod(podId: string): Effect.Effect<void, RecreatePodError, RuntimeContext>;
}

/**
 * Binding that lets runtime code restart one bunny.net Magic Containers
 * application, or replace one of its pods.
 *
 * The host's scoped API key gets `MagicContainers.Update` on the bound
 * application. bunny.net has no narrower permission: the same key can change
 * the application's settings. Works on any host. Provide {@link RestartHttp}
 * on the host.
 *
 * ### Restarting an application
 * **Example:** Restart another application from an Edge Script
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export const Api = Bunny.Containers.Application("Api", {
 *   image: "ghcr.io/acme/api:1.4.0",
 *   endpoints: { web: { port: 8080 } },
 * });
 *
 * export default class Ops extends Bunny.Scripting.EdgeScript<Ops>()(
 *   "Ops",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const pods = yield* Bunny.Containers.Restart(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         yield* pods.restart();
 *         return yield* HttpServerResponse.json({ restarted: true });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Containers.RestartHttp)),
 * ) {}
 * ```
 *
 * **Example:** Replace one pod
 * ```typescript
 * yield* pods.recreatePod("K6qnWEBo33yiM0").pipe(
 *   Effect.catchTag("PodNotFound", () => Effect.void),
 * );
 * ```
 *
 * @binding
 * @product Magic Containers
 */
export interface Restart extends Binding.Service<
  Restart,
  "Bunny.Containers.Restart",
  (application: Application) => Effect.Effect<RestartClient>
> {}

export const Restart = Binding.Service<Restart>("Bunny.Containers.Restart");
