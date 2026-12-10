import * as kv from "@distilled.cloud/cloudflare/kv";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  makeKVStorageAuth,
  makeReadStorageMetadataClient,
  toKVNamespaceInfo,
} from "./internal/Storage.ts";
import { WriteStorage } from "./WriteStorage.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers KV Storage Write`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.KV.WriteStorage
 * @product KV
 * @category Storage
 */
export const WriteStorageHttp = Layer.effect(
  WriteStorage,
  Effect.gen(function* () {
    const makeAuth = yield* makeKVStorageAuth("Workers KV Storage Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadStorageMetadataClient(auth),
        createNamespace: (title, createOptions) =>
          authorize(
            Effect.gen(function* () {
              return toKVNamespaceInfo(
                yield* kv.createNamespace({
                  accountId: yield* accountId,
                  title,
                  jurisdiction: createOptions?.jurisdiction,
                }),
              );
            }),
          ),
        deleteNamespace: (namespaceId) =>
          authorize(
            Effect.gen(function* () {
              yield* kv.deleteNamespace({ accountId: yield* accountId, namespaceId });
            }).pipe(Effect.catchTag("NamespaceNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
