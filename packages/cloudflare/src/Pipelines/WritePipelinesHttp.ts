import * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadPipelinesClient, toPipelinesStreamInfo } from "./ReadPipelinesHttp.ts";
import { WritePipelines } from "./WritePipelines.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Pipelines Write` and `Workers R2 Storage Write`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Pipelines.WritePipelines
 * @product Pipelines
 * @category Storage & Databases
 */
export const WritePipelinesHttp = Layer.effect(
  WritePipelines,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("Pipelines", [
      "Pipelines Write",
      "Workers R2 Storage Write",
    ]);
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadPipelinesClient(auth),
        createStream: (name, createOptions) =>
          authorize(
            Effect.gen(function* () {
              return toPipelinesStreamInfo(
                yield* pipelines.createStream({
                  accountId: yield* accountId,
                  name,
                  http: { enabled: createOptions?.http ?? false, authentication: false },
                }),
              );
            }),
          ),
        deleteStream: (streamId) =>
          authorize(
            Effect.gen(function* () {
              yield* pipelines.deleteStream({ accountId: yield* accountId, streamId });
            }).pipe(Effect.catchTag("StreamNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
