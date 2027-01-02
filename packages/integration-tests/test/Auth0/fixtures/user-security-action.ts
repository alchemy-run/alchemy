import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { dispatch } from "./scenario.ts";
import { freshUser, outcome } from "./user-batch.ts";

/** The database connection the scenario creates its user in. */
export const SecurityConnection = Auth0.Connection(
  "UserSecurityConnection",
  Effect.gen(function* () {
    const app = yield* Auth0.Client("UserSecurityConnectionApp", { appType: "regular_web" });
    return { strategy: "auth0", enabledClients: [app.clientId] };
  }),
);

/**
 * The account-security bindings on one Action: `security` removes a user's
 * MFA provider, regenerates its recovery code, clears its risk assessors,
 * revokes its access and lists its connected accounts. The connection's
 * name reaches the handler as a secret.
 */
export default class UserSecurityAction extends Auth0.Action<UserSecurityAction>()(
  "UserSecurityBatchAction",
  Effect.gen(function* () {
    const connection = yield* SecurityConnection;
    return {
      main: import.meta.url,
      trigger: "credentials-exchange" as const,
      env: { CONNECTION_NAME: connection.name },
    };
  }),
  Effect.gen(function* () {
    const createUser = yield* Auth0.CreateUser(SecurityConnection);
    const deleteUser = yield* Auth0.DeleteUser();
    const deleteMultifactorProvider = yield* Auth0.DeleteUserMultifactorProvider();
    const regenerateRecoveryCode = yield* Auth0.RegenerateUserRecoveryCode();
    const clearRiskAssessors = yield* Auth0.ClearUserRiskAssessors();
    const revokeAccess = yield* Auth0.RevokeUserAccess();
    const listConnectedAccounts = yield* Auth0.ListUserConnectedAccounts();
    const users = { createUser, deleteUser };

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-security": (event) =>
          Effect.gen(function* () {
            const id = yield* freshUser(users, "security", event);
            const provider = yield* outcome(
              deleteMultifactorProvider({ id, provider: "google-authenticator" }),
            );
            const recovery = yield* outcome(regenerateRecoveryCode({ id }));
            const assessors = yield* outcome(
              clearRiskAssessors({
                id,
                connection: event.secrets["CONNECTION_NAME"] ?? "",
                assessors: ["new-device"],
              }),
            );
            const revoked = yield* outcome(revokeAccess({ id }));
            const connected = yield* outcome(listConnectedAccounts({ id }));
            yield* deleteUser({ id });
            return {
              DeleteUserMultifactorProvider: provider,
              RegenerateUserRecoveryCode: recovery,
              ClearUserRiskAssessors: assessors,
              RevokeUserAccess: revoked,
              ListUserConnectedAccounts: connected,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateUserHttp,
        Auth0.DeleteUserHttp,
        Auth0.DeleteUserMultifactorProviderHttp,
        Auth0.RegenerateUserRecoveryCodeHttp,
        Auth0.ClearUserRiskAssessorsHttp,
        Auth0.RevokeUserAccessHttp,
        Auth0.ListUserConnectedAccountsHttp,
      ),
    ),
  ),
) {}
