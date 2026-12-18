import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeD1Auth, makeReadD1MetadataClient } from "./internal.ts";
import { ReadD1Metadata } from "./ReadD1Metadata.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `D1 Metadata Read`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.D1.ReadD1Metadata
 * @product D1
 * @category Storage
 */
export const ReadD1MetadataHttp = Layer.effect(
  ReadD1Metadata,
  Effect.gen(function* () {
    const auth = yield* makeD1Auth("D1 Metadata Read");
    return Effect.fn(function* (options) {
      return makeReadD1MetadataClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
