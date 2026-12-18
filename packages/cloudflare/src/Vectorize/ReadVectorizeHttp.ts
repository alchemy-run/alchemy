import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadVectorizeClient, makeVectorizeAuth } from "./internal.ts";
import { ReadVectorize } from "./ReadVectorize.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Vectorize Read`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Vectorize.ReadVectorize
 * @product Vectorize
 * @category AI
 */
export const ReadVectorizeHttp = Layer.effect(
  ReadVectorize,
  Effect.gen(function* () {
    const auth = yield* makeVectorizeAuth("Vectorize Read");
    return Effect.fn(function* (options) {
      return makeReadVectorizeClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
