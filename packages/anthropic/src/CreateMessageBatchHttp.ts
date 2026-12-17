import * as messages from "@distilled.cloud/anthropic/messages";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { bindAnthropic } from "./AnthropicBindings.ts";
import {
  CreateMessageBatch,
  type MessageBatchesClient,
  type MessageBatchResult,
  type MessageBatchResultsMalformed,
} from "./CreateMessageBatch.ts";

/** One line of the results file as a result; the file is JSON Lines. */
const parseResult = (line: string) =>
  Effect.try({
    try: (): MessageBatchResult => JSON.parse(line),
    catch: (): MessageBatchResultsMalformed => ({
      _tag: "Anthropic.MessageBatchResultsMalformed",
      line,
    }),
  });

/**
 * HTTP implementation of {@link CreateMessageBatch}. Works on any host.
 *
 * ### Provide the layer
 * **Example:** On a Worker
 * ```typescript
 * Effect.gen(function* () {
 *   const batches = yield* Anthropic.CreateMessageBatch();
 *   // ...
 * }).pipe(Effect.provide(Anthropic.CreateMessageBatchHttp))
 * ```
 *
 * @layer
 * @product Messages
 * @provides Anthropic.CreateMessageBatch
 */
export const CreateMessageBatchHttp = Layer.succeed(
  CreateMessageBatch,
  Effect.fn("Anthropic.CreateMessageBatch")(function* () {
    const auth = yield* bindAnthropic;
    const client: MessageBatchesClient = {
      create: (requests) =>
        auth.authorize(messages.createMessageBatch({ requests: [...requests] })),
      get: (batchId) =>
        auth.authorize(messages.getMessageBatch({ message_batch_id: batchId })).pipe(
          Effect.map((batch): messages.MessageBatch | undefined => batch),
          Effect.catchTag("NotFound", () => Effect.undefined),
        ),
      list: () => auth.authorizeStream(messages.listMessageBatches.items({})),
      results: (batchId) =>
        Stream.unwrap(
          auth
            .authorize(messages.getMessageBatchResults({ message_batch_id: batchId }))
            .pipe(Effect.map((response) => response.body)),
        ).pipe(
          Stream.decodeText(),
          Stream.splitLines,
          Stream.filter((line) => line.trim() !== ""),
          Stream.mapEffect(parseResult),
        ),
      cancel: (batchId) =>
        auth.authorize(messages.cancelMessageBatch({ message_batch_id: batchId })),
      delete: (batchId) =>
        auth.authorize(messages.deleteMessageBatch({ message_batch_id: batchId })).pipe(
          Effect.asVoid,
          Effect.catchTag("NotFound", () => Effect.void),
        ),
    };
    return client;
  }),
);
