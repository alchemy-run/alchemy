import type { GetApplicationOverviewError, Overview } from "@distilled.cloud/bunny/containers";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { Application } from "./Application.ts";

/**
 * Binding that lets runtime code read the live overview of one bunny.net
 * Magic Containers application: its status, the regions it runs in, and per
 * region each pod with its containers, their state, restarts, CPU and RAM.
 *
 * The host's scoped API key gets `MagicContainers.Read` on the bound
 * application and nothing else. That permission also reads the
 * application's settings, environment variables included. Works on any
 * host. Provide {@link GetOverviewHttp} on the host.
 *
 * ### Reading an application's status
 * **Example:** A health page for another application, from an Edge Script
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
 * export default class Status extends Bunny.Scripting.EdgeScript<Status>()(
 *   "Status",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const api = yield* Api;
 *     const getOverview = yield* Bunny.Containers.GetOverview(api);
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const overview = yield* getOverview();
 *         return yield* HttpServerResponse.json({
 *           status: overview.status,
 *           instances: overview.activeInstances?.indicator,
 *           pods: (overview.regions ?? []).flatMap((region) =>
 *             (region.pods ?? []).map((pod) => ({
 *               region: region.region,
 *               name: pod.name,
 *               status: pod.status,
 *             })),
 *           ),
 *         });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Containers.GetOverviewHttp)),
 * ) {}
 * ```
 *
 * @binding
 * @product Magic Containers
 */
export interface GetOverview extends Binding.Service<
  GetOverview,
  "Bunny.Containers.GetOverview",
  (
    application: Application,
  ) => Effect.Effect<() => Effect.Effect<Overview, GetApplicationOverviewError, RuntimeContext>>
> {}

export const GetOverview = Binding.Service<GetOverview>("Bunny.Containers.GetOverview");
