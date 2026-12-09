import type * as queues from "@distilled.cloud/cloudflare/queues";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type { SecretError } from "../SecretsStore/ReadSecret.ts";
import type { Secret } from "../SecretsStore/Secret.ts";

/** A queue on the account, as the Queues API lists it. */
export interface QueueInfo {
  /** The queue's id. */
  id: string;
  /** The queue's name. A script binds it by this. */
  name: string;
  /** When the queue was made, as an ISO 8601 timestamp. */
  createdOn: string;
}

/** Options shared by the account-level Queues bindings. */
export interface QueuesTokenOptions {
  /**
   * A Secrets Store secret holding an API token with the binding's
   * permission group on the account. Bind one made outside the stack with
   * `Cloudflare.SecretsStore.Secret.lookup`: its value never leaves
   * Cloudflare, and the deploy creates no token.
   *
   * Without it, the deploy creates an account API token for the Worker,
   * which needs a deploy credential that can create API tokens, and keeps
   * the token's value in the stack's state.
   */
  token?: Secret;
}

/** The account-level queue reads `Queues Metadata Read` allows. */
export interface ReadQueuesMetadataClient {
  /** Read a queue by id; `undefined` when the account has none with that id. */
  getQueue(
    queueId: string,
  ): Effect.Effect<QueueInfo | undefined, queues.GetQueueError | SecretError, RuntimeContext>;
  /** List the account's queues, every page. */
  listQueues(): Effect.Effect<QueueInfo[], queues.ListQueuesError | SecretError, RuntimeContext>;
}

/**
 * Read the account's queues (ids, names, creation times) at runtime, never
 * their messages. Grants the `Queues Metadata Read` permission group on the
 * account and nothing more.
 *
 * ### Find a queue by name
 * **Example:** List the account's queues from a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const queues = yield* Cloudflare.Queues.ReadQueuesMetadata();
 *   return {
 *     fetch: Effect.gen(function* () {
 *       const all = yield* queues.listQueues();
 *       return yield* HttpServerResponse.json(all.filter((q) => q.name.startsWith("tenant-")));
 *     }),
 *   };
 * }).pipe(Effect.provide(Cloudflare.Queues.ReadQueuesMetadataHttp));
 * ```
 *
 * @binding
 * @product Queues
 * @category Storage & Databases
 */
export interface ReadQueuesMetadata extends Binding.Service<
  ReadQueuesMetadata,
  "Cloudflare.Queues.ReadQueuesMetadata",
  (options?: QueuesTokenOptions) => Effect.Effect<ReadQueuesMetadataClient>
> {}

export const ReadQueuesMetadata = Binding.Service<ReadQueuesMetadata>(
  "Cloudflare.Queues.ReadQueuesMetadata",
);
