import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeKVStorageAuth, makeReadStorageMetadataClient } from "./internal/Storage.ts";
import { ReadStorageMetadata } from "./ReadStorageMetadata.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers KV Storage Metadata Read`,
 * unless the binding passes `token`, a Secrets Store secret holding one; then
 * it reads that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.KV.ReadStorageMetadata
 * @product KV
 * @category Storage
 */
export const ReadStorageMetadataHttp = Layer.effect(
  ReadStorageMetadata,
  Effect.gen(function* () {
    const auth = yield* makeKVStorageAuth("Workers KV Storage Metadata Read");
    return Effect.fn(function* (options) {
      return makeReadStorageMetadataClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
