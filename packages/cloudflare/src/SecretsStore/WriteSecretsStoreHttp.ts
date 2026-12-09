import * as secretsStore from "@distilled.cloud/cloudflare/secrets-store";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "./ReadSecretBinding.ts";
import { makeReadSecretsStoreClient, toStoreSecretInfo } from "./ReadSecretsStoreHttp.ts";
import { WriteSecretsStore } from "./WriteSecretsStore.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Secrets Store Write`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.SecretsStore.WriteSecretsStore
 * @product Secrets Store
 * @category Storage & Databases
 */
export const WriteSecretsStoreHttp = Layer.effect(
  WriteSecretsStore,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("SecretsStore", "Secrets Store Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadSecretsStoreClient(auth),
        createSecret: (storeId, name, value, createOptions) =>
          authorize(
            Effect.gen(function* () {
              const created = yield* secretsStore.createStoreSecret({
                accountId: yield* accountId,
                storeId,
                body: [
                  {
                    name,
                    value: Redacted.value(value),
                    comment: createOptions?.comment,
                    scopes: createOptions?.scopes,
                  },
                ],
              });
              return toStoreSecretInfo(created.result[0]!);
            }),
          ),
        updateSecret: (storeId, secretId, changes) =>
          authorize(
            Effect.gen(function* () {
              return toStoreSecretInfo(
                yield* secretsStore.patchStoreSecret({
                  accountId: yield* accountId,
                  storeId,
                  secretId,
                  comment: changes.comment,
                  scopes: changes.scopes,
                  value: changes.value === undefined ? undefined : Redacted.value(changes.value),
                }),
              );
            }),
          ),
        deleteSecret: (storeId, secretId) =>
          authorize(
            Effect.gen(function* () {
              yield* secretsStore.deleteStoreSecret({
                accountId: yield* accountId,
                storeId,
                secretId,
              });
            }).pipe(Effect.catchTag(["SecretNotFound", "NotFound"], () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
