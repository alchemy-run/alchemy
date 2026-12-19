import type {
  GetUserAuditLogError,
  GetUserAuditLogRequest,
  GetUserAuditLogResponse,
} from "@distilled.cloud/bunny/core";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";

/**
 * Binding that lets runtime code read the bunny.net account's audit log:
 * who created, changed or deleted which resource, and when. Use it for a
 * compliance export or an alert on changes made outside a deploy.
 *
 * The audit log belongs to the account, not to a resource, so the binding
 * takes none and its grant is account-wide: the host's scoped API key gets
 * `AuditLog.Read`, which bunny.net only issues for every resource (`*`).
 * The permission is read-only and covers the audit log alone, but an entry
 * names resources and actors across the whole account and carries the diff
 * of each change: bind it only on a host you would let read all of that.
 * Works on any host. Provide {@link ReadAuditLogHttp} on the host.
 *
 * ### Reading the audit log
 * **Example:** Export a day's changes from a Cloudflare Worker
 * ```typescript
 * import * as Bunny from "@alchemy.run/bunny";
 * import * as Cloudflare from "@alchemy.run/cloudflare";
 * import * as Effect from "effect/Effect";
 * import * as HttpServerResponse from "effect/http/HttpServerResponse";
 *
 * export default class Audit extends Cloudflare.Worker<Audit>()(
 *   "Audit",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const readAuditLog = yield* Bunny.Account.ReadAuditLog();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // `date` is a day in UTC, written `yyyy-MM-dd`.
 *         const day = yield* readAuditLog({ date: "2026-12-19", Limit: 100 });
 *         return yield* HttpServerResponse.json(
 *           (day.Logs ?? []).map((entry) => ({
 *             at: entry.Timestamp,
 *             action: entry.Action,
 *             resource: `${entry.ResourceType} ${entry.ResourceId}`,
 *             actor: entry.ActorId,
 *           })),
 *         );
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Bunny.Account.ReadAuditLogHttp)),
 * ) {}
 * ```
 *
 * **Example:** Page through the changes to one product
 * ```typescript
 * const first = yield* readAuditLog({ date: "2026-12-19", Product: ["BunnyShield"], Limit: 50 });
 * const next = first.HasMoreData
 *   ? yield* readAuditLog({
 *       date: "2026-12-19",
 *       Product: ["BunnyShield"],
 *       Limit: 50,
 *       ContinuationToken: first.ContinuationToken ?? undefined,
 *     })
 *   : undefined;
 * ```
 *
 * @binding
 * @product Account
 */
export interface ReadAuditLog extends Binding.Service<
  ReadAuditLog,
  "Bunny.Account.ReadAuditLog",
  () => Effect.Effect<
    (
      request: GetUserAuditLogRequest,
    ) => Effect.Effect<GetUserAuditLogResponse, GetUserAuditLogError, RuntimeContext>
  >
> {}

export const ReadAuditLog = Binding.Service<ReadAuditLog>("Bunny.Account.ReadAuditLog");
