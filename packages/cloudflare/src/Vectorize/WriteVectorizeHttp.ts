import * as vectorize from "@distilled.cloud/cloudflare/vectorize";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadVectorizeClient, makeVectorizeAuth, toVectorizeIndexInfo } from "./internal.ts";
import { WriteVectorize } from "./WriteVectorize.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Vectorize Write`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Vectorize.WriteVectorize
 * @product Vectorize
 * @category AI
 */
export const WriteVectorizeHttp = Layer.effect(
  WriteVectorize,
  Effect.gen(function* () {
    const makeAuth = yield* makeVectorizeAuth("Vectorize Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadVectorizeClient(auth),
        createIndex: (name, createOptions) =>
          authorize(
            Effect.gen(function* () {
              const created = yield* vectorize.createVectorize({
                accountId: yield* accountId,
                name,
                // `!== undefined`, not truthiness, narrows the union: a preset can be "".
                config:
                  createOptions.preset !== undefined
                    ? { preset: createOptions.preset }
                    : { dimensions: createOptions.dimensions, metric: createOptions.metric },
                description: createOptions.description,
              });
              return toVectorizeIndexInfo(created);
            }),
          ),
        deleteIndex: (name) =>
          authorize(
            Effect.gen(function* () {
              yield* vectorize.deleteVectorize({ accountId: yield* accountId, indexName: name });
            }).pipe(Effect.catchTag(["NotFound", "Gone"], () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
