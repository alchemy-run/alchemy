import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeWorkersR2StorageAuth, makeReadWorkersR2StorageClient } from "./internal.ts";
import { ReadWorkersR2Storage } from "./ReadWorkersR2Storage.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers R2 Storage Read`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.R2.ReadWorkersR2Storage
 * @product R2
 * @category Storage
 */
export const ReadWorkersR2StorageHttp = Layer.effect(
  ReadWorkersR2Storage,
  Effect.gen(function* () {
    const auth = yield* makeWorkersR2StorageAuth("Workers R2 Storage Read");
    return Effect.fn(function* (options) {
      return makeReadWorkersR2StorageClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
