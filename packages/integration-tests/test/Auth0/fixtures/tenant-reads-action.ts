import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { eventUserId, listed, outcome } from "./org-batch.ts";
import { dispatch } from "./scenario.ts";

/** The self-service profile the SSO ticket bindings are bound to. */
export const TenantReadsProfile = Auth0.SelfServiceProfile("TenantReadsProfile", {
  description: "Alchemy SSO ticket bindings test",
});

/** The role the role user bindings are bound to. */
export const TenantReadsRole = Auth0.Role("TenantReadsRole", {
  description: "Alchemy role user bindings test",
});

/**
 * The SSO ticket, role user and log bindings on one Action.
 * `tenant-reads` creates a self-service SSO ticket (for a connection nobody
 * completes) and revokes it, assigns the role to the user the test created
 * and lists the role's users, and reads the latest log entry by its ID.
 */
export default class TenantReadsAction extends Auth0.Action<TenantReadsAction>()(
  "TenantReadsBatchAction",
  { main: import.meta.url, trigger: "credentials-exchange" },
  Effect.gen(function* () {
    const createSsoTicket = yield* Auth0.CreateSsoTicket(TenantReadsProfile);
    const revokeSsoTicket = yield* Auth0.RevokeSsoTicket(TenantReadsProfile);
    const assignRoleUsers = yield* Auth0.AssignRoleUsers(TenantReadsRole);
    const listRoleUsers = yield* Auth0.ListRoleUsers(TenantReadsRole);
    const listLogs = yield* Auth0.ListLogs();
    const getLog = yield* Auth0.GetLog();

    return {
      onExecuteCredentialsExchange: dispatch({
        "tenant-reads": (event) =>
          Effect.gen(function* () {
            const userId = eventUserId("rolereads", event);
            const created = yield* createSsoTicket({
              connection_config: { name: `sso-${event.client.client_id.toLowerCase()}` },
              ttl_sec: 300,
            });
            const ticketId = new URL(created.ticket ?? "https://invalid/").searchParams.get(
              "ticket",
            );
            const revoked = yield* outcome(revokeSsoTicket({ id: ticketId ?? "" }));
            yield* assignRoleUsers({ users: [userId] });
            const roleUsers = listed(yield* listRoleUsers({ per_page: 50 }), "user_id");
            const logs = listed(yield* listLogs({ per_page: 1, fields: "log_id" }), "log_id");
            const log = logs[0] === undefined ? undefined : yield* getLog({ id: logs[0] });
            return {
              ticket: ticketId !== null && ticketId.length > 0,
              revoked,
              roleUser: roleUsers.includes(userId),
              logs: logs.length,
              logRead: log !== undefined && log.log_id === logs[0],
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateSsoTicketHttp,
        Auth0.RevokeSsoTicketHttp,
        Auth0.AssignRoleUsersHttp,
        Auth0.ListRoleUsersHttp,
        Auth0.ListLogsHttp,
        Auth0.GetLogHttp,
      ),
    ),
  ),
) {}
