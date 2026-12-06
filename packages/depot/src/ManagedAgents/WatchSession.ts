import type * as Api from "@distilled.cloud/depot/agents";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as Stream from "effect/Stream";

export type WatchSessionRequest = Omit<Api.WatchSessionRequest, "sessionId">;

export interface WatchSession extends Binding.Service<
  WatchSession,
  "Depot.ManagedAgents.WatchSession",
  (
    sessionId: string,
  ) => Effect.Effect<
    (
      request: WatchSessionRequest,
    ) => Stream.Stream<Api.WatchSessionResponse, Api.WatchSessionError, RuntimeContext>
  >
> {}

/**
 * Follow a Depot Managed Agent session. Save the returned cursor to resume a
 * later subscription.
 * Provide `WatchSessionHttp` with credentials scoped to the target where Depot supports it.
 *
 * ### Calling Depot
 * **Example:** Follow a Depot Managed Agent session
 * ```typescript
 * const watch = yield* Depot.ManagedAgents.WatchSession(sessionId);
 * const first = yield* watch({ afterCursor }).pipe(Stream.runHead);
 * ```
 *
 * @binding
 * @product Managed Agents
 */
export const WatchSession = Binding.Service<WatchSession>("Depot.ManagedAgents.WatchSession");
