import * as queues from "@distilled.cloud/cloudflare/queues";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { makeAccountAuth, type AccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import {
  ReadQueuesMetadata,
  type QueueInfo,
  type ReadQueuesMetadataClient,
} from "./ReadQueuesMetadata.ts";

/** @internal */
export const toQueueInfo = (queue: {
  queueId?: string | null;
  queueName?: string | null;
  createdOn?: string | null;
}): QueueInfo => ({
  id: queue.queueId ?? "",
  name: queue.queueName ?? "",
  createdOn: queue.createdOn ?? "",
});

/** @internal */
export const makeReadQueuesMetadataClient = ({
  authorize,
  accountId,
}: AccountAuth): ReadQueuesMetadataClient => ({
  getQueue: (queueId) =>
    authorize(
      Effect.gen(function* () {
        return toQueueInfo(yield* queues.getQueue({ accountId: yield* accountId, queueId }));
      }).pipe(Effect.catchTag("QueueNotFound", () => Effect.succeed(undefined))),
    ),
  listQueues: () =>
    authorize(
      Effect.gen(function* () {
        const all = yield* Stream.runCollect(
          queues.listQueues.items({ accountId: yield* accountId }),
        );
        return Array.from(all, toQueueInfo);
      }),
    ),
});

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Queues Metadata Read`, unless the
 * binding passes `token`, a Secrets Store secret holding one; then it reads
 * that secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Queues.ReadQueuesMetadata
 * @product Queues
 * @category Storage & Databases
 */
export const ReadQueuesMetadataHttp = Layer.effect(
  ReadQueuesMetadata,
  Effect.gen(function* () {
    const auth = yield* makeAccountAuth("Queues", "Queues Metadata Read");
    return Effect.fn(function* (options) {
      return makeReadQueuesMetadataClient(yield* auth(options));
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
