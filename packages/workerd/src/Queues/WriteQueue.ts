import * as Binding from "alchemy/Binding";
import type { WriteQueueClient } from "alchemy/Workers/Workerd/Queues";
import type * as Effect from "effect/Effect";
import type { Queue } from "./Queue.ts";

export type { WriteQueueClient } from "alchemy/Workers/Workerd/Queues";

/**
 * Bind a {@link Queue} to a Worker as a producer and obtain its Effect
 * client: `send` and `sendBatch`.
 *
 * `WriteQueue` is at once the binding's Context tag, its type, and the
 * callable: `yield* Workerd.Queues.WriteQueue(Jobs)`.
 *
 * @binding
 * @product Queues
 * @category Messaging
 */
export interface WriteQueue extends Binding.Service<
  WriteQueue,
  "Workerd.Queues.WriteQueue",
  (queue: Queue) => Effect.Effect<WriteQueueClient>
> {}

export const WriteQueue = Binding.Service<WriteQueue>("Workerd.Queues.WriteQueue");
