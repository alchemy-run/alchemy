import type * as queues from "@distilled.cloud/cloudflare/queues";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type {
  QueueInfo,
  QueuesTokenOptions,
  ReadQueuesMetadataClient,
} from "./ReadQueuesMetadata.ts";

/**
 * The account-level queue operations `Queues Write` allows, with
 * {@link ReadQueuesMetadataClient}'s reads.
 */
export interface WriteQueuesClient extends ReadQueuesMetadataClient {
  /** Make a queue. A name already taken fails with `QueueAlreadyExists`. */
  createQueue(
    name: string,
  ): Effect.Effect<QueueInfo, queues.CreateQueueError | SecretError, RuntimeContext>;
  /**
   * Delete a queue and its messages. Cloudflare refuses while a Worker binds
   * it (`QueueInUseByWorkerBinding`). Deleting a missing queue succeeds.
   */
  deleteQueue(
    queueId: string,
  ): Effect.Effect<void, queues.DeleteQueueError | SecretError, RuntimeContext>;
}

/**
 * Make and delete the account's queues at runtime, for example one per
 * customer. Grants the `Queues Write` permission group on the account and
 * nothing more.
 *
 * Cloudflare scopes the group to the whole account (no grant reaches a queue
 * that doesn't exist yet), so the token can change any queue on it. To only
 * list queues, use `ReadQueuesMetadata`.
 *
 * ### Make a queue at runtime
 * **Example:** Create and delete a queue from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const queues = yield* Cloudflare.Queues.WriteQueues();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const queue = yield* queues.createQueue("tenant-acme");
 *       return HttpServerResponse.text(queue.id);
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Queues.WriteQueuesHttp));
 * ```
 *
 * ### Use a token made outside the stack
 * **Example:** Read the token from the Secrets Store
 * ```typescript
 * const token = Cloudflare.SecretsStore.Secret.lookup({ storeId, name: "QUEUES_TOKEN" });
 * const queues = yield* Cloudflare.Queues.WriteQueues({ token });
 * ```
 *
 * @binding
 * @product Queues
 * @category Storage & Databases
 */
export interface WriteQueues extends Binding.Service<
  WriteQueues,
  "Cloudflare.Queues.WriteQueues",
  (options?: QueuesTokenOptions) => Effect.Effect<WriteQueuesClient>
> {}

export const WriteQueues = Binding.Service<WriteQueues>("Cloudflare.Queues.WriteQueues");
