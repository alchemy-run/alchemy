import { bindingName } from "alchemy/Util/BindingName";
import { makeQueueHelpers, makeWriteQueueClient } from "alchemy/Workers/Workerd/Queues";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { makeNativeBinding } from "../internal/NativeBinding.ts";
import type { Queue } from "./Queue.ts";
import { WriteQueue } from "./WriteQueue.ts";

/** Implementation of the {@link WriteQueue} binding over the Worker's native queue binding. */
export const WriteQueueBinding = Layer.effect(
  WriteQueue,
  Effect.suspend(() =>
    makeNativeBinding({
      binding: (queue: Queue) => ({
        type: "queue",
        name: bindingName(queue),
        queue: queue.queueName,
      }),
      makeClient: (env, name) => makeWriteQueueClient(makeQueueHelpers(env, name)),
    }),
  ),
);
