import { makeWriteQueueClient } from "alchemy/Workers/Workerd/Queues";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeQueueBinding } from "./QueueBinding.ts";
import { WriteQueue } from "./WriteQueue.ts";

/**
 * Implementation of the {@link WriteQueue} service that uses a native Worker
 * queue binding.
 */
export const WriteQueueBinding = Layer.effect(
  WriteQueue,
  Effect.suspend(() => makeQueueBinding({ makeClient: makeWriteQueueClient })),
);

export { makeWriteQueueClient } from "alchemy/Workers/Workerd/Queues";
