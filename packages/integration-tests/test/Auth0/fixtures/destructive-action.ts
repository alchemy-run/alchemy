import * as Auth0 from "@alchemy.run/auth0";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

/** The application `RotateClientSecret` is bound to. */
export const RotatedClient = Auth0.Client("DestructiveRotatedClient", {
  appType: "non_interactive",
  grantTypes: ["client_credentials"],
});

/**
 * An Action hosting the bindings no test calls, only plans: rotating or
 * revoking the tenant's signing keys and rekeying its encryption keys
 * change the whole tenant, and `RotateClientSecret` alone bundles past
 * Auth0's 100 KB Action code limit (its response is the whole client). The
 * plan shows each binding's scope on the host's Management API grant.
 */
export default class DestructiveAction extends Auth0.Action<DestructiveAction>()(
  "DestructiveBindingsAction",
  { main: import.meta.url, trigger: "credentials-exchange" },
  Effect.gen(function* () {
    const rotateSigningKey = yield* Auth0.RotateSigningKey();
    const revokeSigningKey = yield* Auth0.RevokeSigningKey();
    const rekeyEncryptionKeys = yield* Auth0.RekeyEncryptionKeys();
    const rotateClientSecret = yield* Auth0.RotateClientSecret(RotatedClient);
    const clients = [rotateSigningKey, revokeSigningKey, rekeyEncryptionKeys, rotateClientSecret];
    return {
      onExecuteCredentialsExchange: () =>
        Effect.sync(() => {
          void clients;
        }),
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Auth0.RotateSigningKeyHttp,
        Auth0.RevokeSigningKeyHttp,
        Auth0.RekeyEncryptionKeysHttp,
        Auth0.RotateClientSecretHttp,
      ),
    ),
  ),
) {}
