import { isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import { resolveName } from "../internal/Named.ts";
import type { Providers } from "../Providers.ts";

export interface QueueProps {
  /**
   * The queue's name. Workers that bind the same name send to the same
   * queue, and a queue given another name starts empty.
   * @default a name from the stack, stage and logical id
   */
  name?: string;
}

export interface Queue extends Resource<
  "Workerd.Queues.Queue",
  QueueProps,
  {
    /** The queue's name, as its producers and its consumer name it. */
    queueName: string;
  },
  never,
  Providers
> {}

/**
 * A queue on a workerd pool: Workers send messages to it, and one Worker
 * consumes them in batches. workerd keeps a queue's messages in Durable
 * Objects of its own for up to four days, and delivers each at least once.
 *
 * A queue is a name: it exists once a Worker that sends to it or consumes
 * it is deployed. Its consumer must be a Worker of the same pool.
 *
 * ### Creating a queue
 * **Example:** A queue of jobs
 * ```typescript
 * export const Jobs = Workerd.Queues.Queue("Jobs");
 * ```
 *
 * ### Sending messages
 * **Example:** From a Worker
 * ```typescript
 * const jobs = yield* Workerd.Queues.WriteQueue(Jobs);
 * yield* jobs.send({ kind: "resize", key: "photo.png" });
 * ```
 *
 * ### Consuming messages
 * **Example:** In the Worker that handles them
 * ```typescript
 * yield* Workerd.Queues.consumeQueueMessages<Job>(Jobs, { batchSize: 10 }, (messages) =>
 *   messages.pipe(Stream.runForEach((message) => handle(message.body))),
 * );
 * ```
 *
 * @resource
 * @product Queues
 * @category Messaging
 */
export const Queue = Resource<Queue>("Workerd.Queues.Queue");

export const QueueProvider = () =>
  Provider.succeed(Queue, {
    stables: ["queueName"],
    // A name is the resource's identity: given another, it is another one.
    diff: ({ news, output }) =>
      Effect.sync(() =>
        output !== undefined &&
        isResolved(news) &&
        news.name !== undefined &&
        news.name !== output.queueName
          ? ({ action: "replace" } as const)
          : undefined,
      ),
    reconcile: ({ id, news, output }) =>
      resolveName({ id, given: news.name, current: output?.queueName }).pipe(
        Effect.map((queueName) => ({ queueName })),
      ),
    delete: () => Effect.void,
  });
