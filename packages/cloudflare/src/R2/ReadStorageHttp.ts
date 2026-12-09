import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeR2StorageAuth, makeReadStorageClient } from "./internal/Storage.ts";
import { ReadStorage } from "./ReadStorage.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Workers R2 Storage Read`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.R2.ReadStorage
 * @product R2
 * @category Storage
 */
export const ReadStorageHttp = Layer.effect(
  ReadStorage,
  Effect.gen(function* () {
    const auth = yield* makeR2StorageAuth("Workers R2 Storage Read");
    return Effect.fn(function* (options) {
      return makeReadStorageClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
