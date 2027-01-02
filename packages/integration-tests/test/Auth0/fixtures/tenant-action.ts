import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { eventUserId, outcome, scenarioEmail } from "./org-batch.ts";
import { dispatch } from "./scenario.ts";

/**
 * The database connection the scenario's user lives in. The test enables
 * its users setup application on it once deployed (`enableSetupOn`).
 */
export const TenantUsersConnection = Auth0.Connection("TenantUsersConnection", {
  strategy: "auth0",
});

/**
 * An AD/LDAP connection no connector serves, for `GetConnectionStatus`
 * (Auth0 reports status only for AD/LDAP connections).
 */
export const TenantDirectoryAgent = Auth0.Connection("TenantDirectoryAgent", {
  strategy: "ad",
});

/**
 * A Google Workspace connection with fake OAuth credentials (Auth0 checks
 * that `domain` is a Google Workspace domain, so it is `google.com`):
 * nobody can log in through it and its directory never synchronizes.
 */
export const TenantWorkspace = Auth0.Connection("TenantWorkspace", {
  strategy: "google-apps",
  options: {
    domain: "google.com",
    tenant_domain: "google.com",
    client_id: "alchemy-test-client.apps.googleusercontent.com",
    client_secret: "alchemy-test-not-a-secret",
    api_enable_users: true,
  },
});

/** Directory provisioning on the workspace connection, for `SyncDirectoryProvisioning`. */
export const TenantDirectory = Auth0.ConnectionDirectoryProvisioning(
  "TenantDirectory",
  Effect.gen(function* () {
    const connection = yield* TenantWorkspace;
    return { connection: connection.connectionId };
  }),
);

/**
 * An execution ID no execution has, in the format tenant logs show
 * (base64url of `e2`, 16 bytes, a `YYYYMMDD` date and 16 more bytes; Auth0
 * answers 400 "invalid execution ID" to anything else). Auth0 keeps
 * executions for 10 days and a credentials-exchange event carries none, so
 * the binding is probed.
 */
export const MISSING_EXECUTION_ID = "ZTIAAAAAAAAAAAAAAAAAAAAAMjAyNjAxMDEAAAAAAAAAAAAAAAAAAAAA";

/** A Guardian enrollment ID no enrollment has. */
export const MISSING_ENROLLMENT_ID = "dev_0000000000000000";

/**
 * The connection, Guardian, execution, signing key and stats bindings on
 * one Action. `tenant-ops` creates a Guardian enrollment ticket for the
 * user the test created (no mail), reads and deletes an enrollment that
 * does not exist, reads the status of an AD connection no connector
 * serves, asks for a key rotation the database strategy has no keys for
 * (Auth0 rotates keys only for Okta, OIDC and SAML connections, from a
 * daily quota), asks for a directory sync the
 * workspace's setup can't run, reads the signing keys and one by its
 * `kid`, an execution that does not exist and the tenant's stats, and
 * deletes the user by email.
 */
export default class TenantAction extends Auth0.Action<TenantAction>()(
  "TenantBatchAction",
  { main: import.meta.url, trigger: "credentials-exchange" },
  Effect.gen(function* () {
    const deleteUserByEmail = yield* Auth0.DeleteConnectionUserByEmail(TenantUsersConnection);
    const getConnectionStatus = yield* Auth0.GetConnectionStatus(TenantDirectoryAgent);
    const rotateConnectionKey = yield* Auth0.RotateConnectionKey(TenantUsersConnection);
    const syncDirectory = yield* Auth0.SyncDirectoryProvisioning(TenantDirectory);
    const createEnrollmentTicket = yield* Auth0.CreateGuardianEnrollmentTicket();
    const getEnrollment = yield* Auth0.GetGuardianEnrollment();
    const deleteEnrollment = yield* Auth0.DeleteGuardianEnrollment();
    const getActionExecution = yield* Auth0.GetActionExecution();
    const listSigningKeys = yield* Auth0.ListSigningKeys();
    const getSigningKey = yield* Auth0.GetSigningKey();
    const getActiveUserCount = yield* Auth0.GetActiveUserCount();
    const getDailyStats = yield* Auth0.GetDailyStats();

    return {
      onExecuteCredentialsExchange: dispatch({
        "tenant-ops": (event) =>
          Effect.gen(function* () {
            const userId = eventUserId("tenantops", event);
            const ticket = yield* createEnrollmentTicket({ user_id: userId, send_mail: false });
            const keys = yield* listSigningKeys();
            const kid = keys[0]?.kid ?? "";
            const key = yield* getSigningKey({ kid });
            return {
              ticket: typeof ticket.ticket_id === "string" && ticket.ticket_id.length > 0,
              getEnrollment: yield* outcome(getEnrollment({ id: MISSING_ENROLLMENT_ID })),
              deleteEnrollment: yield* outcome(deleteEnrollment({ id: MISSING_ENROLLMENT_ID })),
              status: yield* outcome(getConnectionStatus()),
              rotate: yield* outcome(rotateConnectionKey({})),
              sync: yield* outcome(syncDirectory()),
              keys: keys.length,
              keyRead: key.kid === kid,
              execution: yield* outcome(getActionExecution({ id: MISSING_EXECUTION_ID })),
              activeUsers: typeof (yield* getActiveUserCount()),
              daily: Array.isArray(yield* getDailyStats({})),
              deleteByEmail: yield* outcome(
                deleteUserByEmail({ email: scenarioEmail("tenantops", event.client.client_id) }),
              ),
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.DeleteConnectionUserByEmailHttp,
        Auth0.GetConnectionStatusHttp,
        Auth0.RotateConnectionKeyHttp,
        Auth0.SyncDirectoryProvisioningHttp,
        Auth0.CreateGuardianEnrollmentTicketHttp,
        Auth0.GetGuardianEnrollmentHttp,
        Auth0.DeleteGuardianEnrollmentHttp,
        Auth0.GetActionExecutionHttp,
        Auth0.ListSigningKeysHttp,
        Auth0.GetSigningKeyHttp,
        Auth0.GetActiveUserCountHttp,
        Auth0.GetDailyStatsHttp,
      ),
    ),
  ),
) {}
