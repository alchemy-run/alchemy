import * as audit from "@distilled.cloud/daytona/v2/audit";
import * as organizations from "@distilled.cloud/daytona/v2/organizations";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Bind, withCredentials } from "./DaytonaBindings.ts";
import { pick, scopeModule, type OrganizationFixed, type ScopedModule } from "./internal/Scoped.ts";

const AUDIT_LOG_OPS = ["listAuditLogs"] as const;

type AuditLogOps = Pick<typeof organizations, (typeof AUDIT_LOG_OPS)[number]>;

export interface ReadAuditLogsClient
  extends ScopedModule<AuditLogOps, OrganizationFixed>, ScopedModule<typeof audit, never> {
  /** The organization ID whose audit log this client reads. */
  readonly orgId: Effect.Effect<string, never, RuntimeContext>;
}

/**
 * Read the organization's audit log from any runtime host: who created,
 * started, deleted or changed what, and with which key, plus the vocabulary
 * of actions it records.
 *
 * Mints an {@link OrgApiKey} for the host with `read:audit` only, bound into
 * the host's env as `Redacted`. Daytona signs no workload identity a host
 * could federate with, so a key is the only way in. Querying the log needs
 * the organization's `audit_log_query` entitlement; without it the call
 * fails with `Forbidden`.
 *
 * Minting the organization key needs a signed-in Daytona session at deploy.
 *
 * ### Reading the Audit Log
 * **Example:** A Worker that returns the latest audit events
 * ```typescript
 * export default class Audit extends Cloudflare.Worker<Audit>()(
 *   "Audit",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     // init: mints the host's organization API key at deploy
 *     const audit = yield* Daytona.ReadAuditLogs();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         // runtime
 *         const logs = yield* audit.listAuditLogs({ limit: 20 });
 *         return yield* HttpServerResponse.json(logs);
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Daytona.ReadAuditLogsHttp)),
 * ) {}
 * ```
 *
 * ### Listing the Recorded Actions
 * **Example:** The actions an audit log entry can carry
 * ```typescript
 * // init
 * const audit = yield* Daytona.ReadAuditLogs();
 * // runtime
 * const actions = yield* audit.listAuditActions({});
 * ```
 *
 * @binding
 * @product Organization
 */
export interface ReadAuditLogs extends Binding.Service<
  ReadAuditLogs,
  "Daytona.ReadAuditLogs",
  () => Effect.Effect<ReadAuditLogsClient>
> {}

export const ReadAuditLogs = Binding.Service<ReadAuditLogs>("Daytona.ReadAuditLogs");

/** {@link ReadAuditLogs} over Daytona's HTTP API; works on any host. */
export const ReadAuditLogsHttp = Layer.effect(
  ReadAuditLogs,
  Effect.gen(function* () {
    const bind = yield* Bind;
    return Effect.fn(function* () {
      const key = yield* bind`ReadAuditLogs`({ orgPermissions: ["read:audit"] });
      const authorize = withCredentials(key);
      const fixed = Effect.map(key.orgId, (org_id) => ({ org_id }));
      return {
        ...scopeModule<AuditLogOps, OrganizationFixed>(
          pick(organizations, AUDIT_LOG_OPS),
          fixed,
          authorize,
        ),
        ...scopeModule<typeof audit, never>(audit, {}, authorize),
        orgId: key.orgId,
      } satisfies ReadAuditLogsClient;
    });
  }),
);
