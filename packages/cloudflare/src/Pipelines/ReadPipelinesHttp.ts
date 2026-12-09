import * as pipelines from "@distilled.cloud/cloudflare/pipelines";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  ReadPipelines,
  type PipelinesStreamInfo,
  type ReadPipelinesClient,
} from "./ReadPipelines.ts";

/** @internal */
export const toPipelinesStreamInfo = (stream: {
  id: string;
  name: string;
  endpoint?: string | null;
  createdAt: string;
}): PipelinesStreamInfo => ({
  id: stream.id,
  name: stream.name,
  endpoint: stream.endpoint ?? undefined,
  createdAt: stream.createdAt,
});

/** @internal */
export const makeReadPipelinesClient = ({
  authorize,
  accountId,
}: AccountAuth): ReadPipelinesClient => ({
  getStream: (streamId) =>
    authorize(
      Effect.gen(function* () {
        return toPipelinesStreamInfo(
          yield* pipelines.getStream({ accountId: yield* accountId, streamId }),
        );
      }).pipe(Effect.catchTag("StreamNotFound", () => Effect.succeed(undefined))),
    ),
  listStreams: (options) =>
    authorize(
      Effect.gen(function* () {
        const all = yield* Stream.runCollect(
          pipelines.listStreams.items({ accountId: yield* accountId, name: options?.name }),
        );
        return Array.from(all, toPipelinesStreamInfo);
      }),
    ),
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Pipelines Read` and `Workers R2 Storage Read`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Pipelines.ReadPipelines
 * @product Pipelines
 * @category Storage & Databases
 */
export const ReadPipelinesHttp = Layer.effect(
  ReadPipelines,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("Pipelines", ["Pipelines Read", "Workers R2 Storage Read"]);
    return Effect.fn(function* (options) {
      return makeReadPipelinesClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
