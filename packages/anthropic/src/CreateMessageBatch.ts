import type * as messages from "@distilled.cloud/anthropic/messages";
import * as Binding from "alchemy/Binding";
import type { RuntimeContext } from "alchemy/RuntimeContext";
import type * as Effect from "effect/Effect";
import type * as HttpClientError from "effect/http/HttpClientError";
import type * as Stream from "effect/Stream";

/** A batch of messages as the API reports it: its status and request counts. */
export type MessageBatch = messages.MessageBatch;

/** One request of a batch: a Messages API request under an id of your own. */
export type MessageBatchRequest = messages.MessageBatchIndividualRequestParams;

/** How one request of a batch ended. */
export type MessageBatchResult =
  | { custom_id: string; result: { type: "succeeded"; message: messages.Message } }
  | {
      custom_id: string;
      result: {
        type: "errored";
        error: { type: string; error: { type: string; message: string } };
      };
    }
  | { custom_id: string; result: { type: "canceled" | "expired" } };

/** A line of a batch's results file was not a JSON object. */
export interface MessageBatchResultsMalformed {
  readonly _tag: "Anthropic.MessageBatchResultsMalformed";
  /** The line as the API sent it. */
  readonly line: string;
}

/** Send batches of messages, and read how they ended. */
export interface MessageBatchesClient {
  /**
   * Starts a batch of up to 100,000 requests. Each is processed on its own,
   * at half the price of a direct call; most batches end within an hour.
   */
  create(
    requests: ReadonlyArray<MessageBatchRequest>,
  ): Effect.Effect<MessageBatch, messages.CreateMessageBatchError, RuntimeContext>;
  /** The batch with this id (`msgbatch_…`), or `undefined`. */
  get(
    batchId: string,
  ): Effect.Effect<MessageBatch | undefined, messages.GetMessageBatchError, RuntimeContext>;
  /** The workspace's batches, newest first, read page by page as the stream is pulled. */
  list(): Stream.Stream<MessageBatch, messages.ListMessageBatchesError, RuntimeContext>;
  /**
   * One result per request, in no particular order: match them to your
   * requests by `custom_id`. Fails with `NotFound` until the batch's
   * `processing_status` is `ended`.
   */
  results(
    batchId: string,
  ): Stream.Stream<
    MessageBatchResult,
    | messages.GetMessageBatchResultsError
    | HttpClientError.HttpClientError
    | MessageBatchResultsMalformed,
    RuntimeContext
  >;
  /** Cancels a batch that is still processing. Requests already finished keep their results. */
  cancel(
    batchId: string,
  ): Effect.Effect<MessageBatch, messages.CancelMessageBatchError, RuntimeContext>;
  /** Deletes a batch that has ended. Deleting one that is gone succeeds. */
  delete(batchId: string): Effect.Effect<void, messages.DeleteMessageBatchError, RuntimeContext>;
}

/**
 * Send messages in batches from your own code: work that can wait an hour
 * for its answers, at half the price of a direct call.
 *
 * A batch is processed in the background. Start it, keep its id, and read
 * the results once its `processing_status` is `ended`.
 *
 * Batches belong to the workspace of the API key and are not deleted when
 * the stack is destroyed. Their results stay readable for 29 days.
 *
 * The host calls the API with the deploying stack's API key, bound into it
 * as a secret: Claude API keys have no scopes and cannot be created through
 * the API, so there is no narrower credential to give it.
 *
 * ### Starting a batch
 * **Example:** Classify tickets overnight
 * ```typescript
 * export default class Api extends Cloudflare.Worker<Api>()(
 *   "Api",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     const batches = yield* Anthropic.CreateMessageBatch();
 *     return {
 *       fetch: Effect.gen(function* () {
 *         const request = yield* HttpServerRequest;
 *         const tickets = (yield* request.json) as Array<{ id: string; text: string }>;
 *         const batch = yield* batches.create(
 *           tickets.map((ticket) => ({
 *             custom_id: ticket.id,
 *             params: {
 *               model: "claude-haiku-4-5",
 *               max_tokens: 16,
 *               system: "Answer with one word: bug, feature or question.",
 *               messages: [{ role: "user", content: ticket.text }],
 *             },
 *           })),
 *         );
 *         return yield* HttpServerResponse.json({ batchId: batch.id });
 *       }).pipe(Effect.orDie),
 *     };
 *   }).pipe(Effect.provide(Anthropic.CreateMessageBatchHttp)),
 * ) {}
 * ```
 *
 * ### Reading the results
 * **Example:** Collect the answers of a batch that has ended
 * ```typescript
 * const batch = yield* batches.get(batchId);
 * if (batch?.processing_status === "ended") {
 *   const results = yield* batches.results(batchId).pipe(Stream.runCollect);
 * }
 * ```
 *
 * @binding
 * @product Messages
 */
export interface CreateMessageBatch extends Binding.Service<
  CreateMessageBatch,
  "Anthropic.CreateMessageBatch",
  () => Effect.Effect<MessageBatchesClient>
> {}

export const CreateMessageBatch = Binding.Service<CreateMessageBatch>(
  "Anthropic.CreateMessageBatch",
);
