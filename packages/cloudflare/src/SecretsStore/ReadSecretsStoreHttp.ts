import * as secretsStore from "@distilled.cloud/cloudflare/secrets-store";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "./ReadSecretBinding.ts";
import {
  ReadSecretsStore,
  type ReadSecretsStoreClient,
  type StoreSecretInfo,
} from "./ReadSecretsStore.ts";

/** @internal */
export const toStoreSecretInfo = (secret: {
  id: string;
  name: string;
  storeId: string;
  status: string;
  comment?: string | null;
  modified: string;
}): StoreSecretInfo => ({
  id: secret.id,
  name: secret.name,
  storeId: secret.storeId,
  status: secret.status as StoreSecretInfo["status"],
  comment: secret.comment ?? undefined,
  modified: secret.modified,
});

/** @internal */
export const makeReadSecretsStoreClient = ({
  authorize,
  accountId,
}: AccountAuth): ReadSecretsStoreClient => ({
  listStores: () =>
    authorize(
      Effect.gen(function* () {
        const stores = yield* Stream.runCollect(
          secretsStore.listStores.items({ accountId: yield* accountId }),
        );
        return Array.from(stores, (store) => ({ id: store.id, name: store.name }));
      }),
    ),
  listSecrets: (storeId, options) =>
    authorize(
      Effect.gen(function* () {
        const secrets = yield* Stream.runCollect(
          secretsStore.listStoreSecrets.items({
            accountId: yield* accountId,
            storeId,
            search: options?.search,
          }),
        );
        return Array.from(secrets, toStoreSecretInfo);
      }),
    ),
  getSecret: (storeId, secretId) =>
    authorize(
      Effect.gen(function* () {
        return toStoreSecretInfo(
          yield* secretsStore.getStoreSecret({ accountId: yield* accountId, storeId, secretId }),
        );
      }).pipe(Effect.catchTag(["SecretNotFound", "NotFound"], () => Effect.succeed(undefined))),
    ),
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Secrets Store Read`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.SecretsStore.ReadSecretsStore
 * @product Secrets Store
 * @category Storage & Databases
 */
export const ReadSecretsStoreHttp = Layer.effect(
  ReadSecretsStore,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("SecretsStore", "Secrets Store Read");
    return Effect.fn(function* (options) {
      return makeReadSecretsStoreClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
