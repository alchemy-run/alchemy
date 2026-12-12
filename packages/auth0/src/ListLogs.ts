import type * as auth0 from "@distilled.cloud/auth0";
import * as Binding from "alchemy/Binding";
import type * as Effect from "effect/Effect";
import type { OperationClient } from "./internal/OperationClient.ts";

/** The runtime client of {@link ListLogs}. */
export type ListLogsClient = OperationClient<typeof auth0.getLogs, never>;

/**
 * Search log events. Retrieve log entries that match the specified search
 * criteria (or all log entries if no criteria specified).
 *
 * It is tenant-level: bind it with no resource and pass the whole request.
 * The client also has `.pages` and `.items`, which stream every page of the
 * result as it is read.
 *
 * The host gets its own Machine to Machine application with the `read:logs`
 * scope on the Management API (see `Auth0Bindings`). Auth0 scopes are
 * tenant-wide per object type: the token is not limited to one object.
 *
 * Calls `GET /logs`. The request and response are the Management API's, as
 * `@distilled.cloud/auth0` types them (`GetLogsRequest`).
 *
 * ### List logs
 * **Example:** From a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const listLogs = yield* Auth0.ListLogs();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const result = yield* listLogs();
 *       return yield* HttpServerResponse.json(result ?? {});
 *     }).pipe(Effect.orDie),
 *   };
 * }).pipe(Effect.provide(Auth0.ListLogsHttp));
 * ```
 *
 * @binding
 * @product Monitoring
 */
export interface ListLogs extends Binding.Service<
  ListLogs,
  "Auth0.ListLogs",
  () => Effect.Effect<ListLogsClient>
> {}

export const ListLogs = Binding.Service<ListLogs>("Auth0.ListLogs");
