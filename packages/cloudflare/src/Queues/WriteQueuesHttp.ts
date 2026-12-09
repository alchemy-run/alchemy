import * as queues from "@distilled.cloud/cloudflare/queues";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeAccountAuth } from "../internal/AccountAuth.ts";
import { ReadSecretBinding } from "../SecretsStore/ReadSecretBinding.ts";
import { makeReadQueuesMetadataClient, toQueueInfo } from "./ReadQueuesMetadataHttp.ts";
import { WriteQueues } from "./WriteQueues.ts";

/**
 * Implementation over the Cloudflare API, usable from any Worker. The host
 * gets one account API token granted `Queues Write`, unless the binding
 * passes `token`, a Secrets Store secret holding one; then it reads that
 * secret and the deploy creates no token.
 *
 * @layer
 * @provides Cloudflare.Queues.WriteQueues
 * @product Queues
 * @category Storage & Databases
 */
export const WriteQueuesHttp = Layer.effect(
  WriteQueues,
  Effect.gen(function* () {
    const makeAuth = yield* makeAccountAuth("Queues", "Queues Write");
    return Effect.fn(function* (options) {
      const auth = yield* makeAuth(options);
      const { authorize, accountId } = auth;
      return {
        ...makeReadQueuesMetadataClient(auth),
        createQueue: (name) =>
          authorize(
            Effect.gen(function* () {
              return toQueueInfo(
                yield* queues.createQueue({ accountId: yield* accountId, queueName: name }),
              );
            }),
          ),
        deleteQueue: (queueId) =>
          authorize(
            Effect.gen(function* () {
              yield* queues.deleteQueue({ accountId: yield* accountId, queueId });
            }).pipe(Effect.catchTag("QueueNotFound", () => Effect.void)),
          ),
      };
    });
  }),
).pipe(Layer.provide(ReadSecretBinding));
