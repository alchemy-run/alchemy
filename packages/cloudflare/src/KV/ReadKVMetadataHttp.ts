import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeKVAuth, makeReadKVMetadataClient } from "./internal.ts";
import { ReadKVMetadata } from "./ReadKVMetadata.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers KV Storage Metadata Read`,
 * unless the binding passes `token`, a Secrets Store secret holding one; then
 * it reads that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.KV.ReadKVMetadata
 * @product KV
 * @category Storage
 */
export const ReadKVMetadataHttp = Layer.effect(
  ReadKVMetadata,
  Effect.gen(function* () {
    const auth = yield* makeKVAuth("Workers KV Storage Metadata Read");
    return Effect.fn(function* (options) {
      return makeReadKVMetadataClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
