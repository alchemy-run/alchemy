import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { dispatch } from "./scenario.ts";
import { failure, isList, outcome } from "./user-batch.ts";

/**
 * The device-credential bindings, `RevokeSession` and the Early Access
 * consent-signing-key bindings on one Action: `user-devices` calls each for
 * a user, device credential, session or key that doesn't exist (device
 * credentials and sessions belong to a real login), so nothing of the tenant
 * changes.
 */
export default class UserDevicesAction extends Auth0.Action<UserDevicesAction>()(
  "UserDevicesBatchAction",
  {
    main: import.meta.url,
    trigger: "credentials-exchange",
  },
  Effect.gen(function* () {
    const createDeviceCredential = yield* Auth0.CreateDeviceCredential();
    const listDeviceCredentials = yield* Auth0.ListDeviceCredentials();
    const deleteDeviceCredential = yield* Auth0.DeleteDeviceCredential();
    const getConsentSigningKey = yield* Auth0.GetUserConsentSigningKey();
    const listConsentSigningKeys = yield* Auth0.ListUserConsentSigningKeys();
    const deleteConsentSigningKey = yield* Auth0.DeleteUserConsentSigningKey();
    const revokeSession = yield* Auth0.RevokeSession();

    return {
      onExecuteCredentialsExchange: dispatch({
        "user-devices": (event) =>
          Effect.gen(function* () {
            const userId = `auth0|alchemy-missing-${event.client.client_id.toLowerCase()}`;
            const created = yield* Effect.result(
              createDeviceCredential({
                device_name: "Alchemy test device",
                type: "public_key",
                value: Redacted.make("YWxjaGVteS10ZXN0LXB1YmxpYy1rZXk="),
                // Auth0 takes only hex digits and dashes here.
                device_id: "a1c4e3a1-0000-4000-8000-000000000001",
                client_id: event.client.client_id,
              }),
            );
            const credentials = yield* Effect.result(
              listDeviceCredentials({ user_id: userId, per_page: 5 }),
            );
            // Delete what the create made, or probe a credential that doesn't exist.
            const createdId = Result.isSuccess(created) ? created.success.id : undefined;
            const deleted = yield* outcome(
              deleteDeviceCredential({ id: createdId ?? "dcr_0000000000000000" }),
            );
            const key = yield* outcome(
              getConsentSigningKey({ id: userId, kid: "alchemy-missing" }),
            );
            const keys = yield* outcome(listConsentSigningKeys({ id: userId }));
            const deletedKey = yield* outcome(
              deleteConsentSigningKey({ id: userId, kid: "alchemy-missing" }),
            );
            const revoked = yield* outcome(revokeSession({ id: "alchemy-missing-session" }));
            return {
              RevokeSession: revoked,
              CreateDeviceCredential: Result.isSuccess(created) ? "ok" : failure(created.failure),
              ListDeviceCredentials: Result.isSuccess(credentials)
                ? isList(credentials.success)
                  ? "ok"
                  : "not a list"
                : failure(credentials.failure),
              DeleteDeviceCredential: deleted,
              GetUserConsentSigningKey: key,
              ListUserConsentSigningKeys: keys,
              DeleteUserConsentSigningKey: deletedKey,
            };
          }),
      }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.CreateDeviceCredentialHttp,
        Auth0.ListDeviceCredentialsHttp,
        Auth0.DeleteDeviceCredentialHttp,
        Auth0.GetUserConsentSigningKeyHttp,
        Auth0.ListUserConsentSigningKeysHttp,
        Auth0.DeleteUserConsentSigningKeyHttp,
        Auth0.RevokeSessionHttp,
      ),
    ),
  ),
) {}
