import * as Namespace from "alchemy/Namespace";
import type { HandlerRequirements, HandlerServices } from "alchemy/Runtime/HandlerRequirements";
import * as DurationUtil from "alchemy/Util/Duration";
import { listenQueue, type QueueMessage } from "alchemy/Workers/Workerd/EventSources";
import * as Context from "effect/Context";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Stream from "effect/Stream";
import { Worker } from "../Worker.ts";
import type { Queue } from "./Queue.ts";

/** How a queue's messages are delivered to the Worker that consumes it. */
export interface MessagesProps {
  /**
   * The most messages in one batch, from 1 to 100.
   * @default 10
   */
  batchSize?: number;
  /**
   * The most batches delivered at once, up to 1024.
   * @default no limit
   */
  maxConcurrency?: number;
  /**
   * How many times a message that failed is delivered again.
   * @default 3
   */
  maxRetries?: number;
  /**
   * How long a batch waits to fill before it is delivered, up to 60 seconds.
   * @default "5 seconds"
   */
  maxWaitTime?: Duration.Input;
  /**
   * How long a message that failed waits before it is delivered again.
   * @default no delay
   */
  retryDelay?: Duration.Input;
  /** The queue a message goes to once it is out of retries. */
  deadLetterQueue?: string | Queue;
}

export type Message<Body = unknown> = QueueMessage<Body>;

/**
 * Consume a {@link Queue} in the Worker being constructed: `process` gets
 * each batch as a Stream of its messages. A batch it succeeds on is
 * acknowledged; one it fails on is retried.
 *
 * A queue has one consumer, and it is a Worker of the pool the queue's
 * producers run on.
 *
 * ### Consuming a queue
 * **Example:** Handle each message
 * ```typescript
 * export default class Jobs extends Workerd.Worker<Jobs>()(
 *   "JobsWorker",
 *   { main: import.meta.url },
 *   Effect.gen(function* () {
 *     yield* Workerd.Queues.consumeQueueMessages<{ key: string }>(JobQueue, (messages) =>
 *       messages.pipe(Stream.runForEach((message) => Effect.log(message.body.key))),
 *     );
 *   }).pipe(Effect.provide(Workerd.Queues.EventSourceLive)),
 * ) {}
 * ```
 *
 * **Example:** Larger batches, and a dead letter queue
 * ```typescript
 * yield* Workerd.Queues.consumeQueueMessages(
 *   JobQueue,
 *   { batchSize: 50, maxWaitTime: "10 seconds", maxRetries: 5, deadLetterQueue: Failed },
 *   (messages) => messages.pipe(Stream.runForEach(handle)),
 * );
 * ```
 *
 * @binding
 * @product Queues
 * @category Messaging
 */
export function consumeQueueMessages<Body = unknown, Req = never>(
  queue: Queue,
  process: (
    stream: Stream.Stream<Message<Body>>,
  ) => Effect.Effect<void, unknown, Req | HandlerServices>,
): Effect.Effect<void, never, EventSource | HandlerRequirements<Req>>;
export function consumeQueueMessages<Body = unknown, Req = never>(
  queue: Queue,
  props: MessagesProps,
  process: (
    stream: Stream.Stream<Message<Body>>,
  ) => Effect.Effect<void, unknown, Req | HandlerServices>,
): Effect.Effect<void, never, EventSource | HandlerRequirements<Req>>;
export function consumeQueueMessages<Body = unknown, Req = never>(
  queue: Queue,
  propsOrProcess:
    | MessagesProps
    | ((
        stream: Stream.Stream<Message<Body>>,
      ) => Effect.Effect<void, unknown, Req | HandlerServices>),
  maybeProcess?: (
    stream: Stream.Stream<Message<Body>>,
  ) => Effect.Effect<void, unknown, Req | HandlerServices>,
): Effect.Effect<void, never, EventSource | HandlerRequirements<Req>> {
  const [props, process] =
    typeof propsOrProcess === "function"
      ? [{} as MessagesProps, propsOrProcess]
      : [propsOrProcess, maybeProcess!];
  return EventSource.use((source) => source<Body, Req>(queue, props, process));
}

export type EventSourceService = <Body = unknown, Req = never>(
  queue: Queue,
  props: MessagesProps,
  process: (
    stream: Stream.Stream<Message<Body>>,
  ) => Effect.Effect<void, unknown, Req | HandlerServices>,
) => Effect.Effect<void, never, HandlerRequirements<Req>>;

/** Service tag for the queue event source. Provided by {@link EventSourceLive}. */
export class EventSource extends Context.Service<EventSource, EventSourceService>()(
  "Workerd.Queues.EventSource",
) {}

/**
 * Runtime Layer for {@link consumeQueueMessages}. While deploying it makes
 * the Worker the queue's consumer in its pool's configuration; in the
 * running Worker it hands each batch to the handler.
 *
 * @layer
 * @provides Workerd.Queues.EventSource
 * @product Queues
 */
export const EventSourceLive = Layer.effect(
  EventSource,
  Effect.gen(function* () {
    const host = yield* Worker;
    return Effect.fn(function* <Body, Req>(
      queue: Queue,
      props: MessagesProps,
      process: (
        stream: Stream.Stream<Message<Body>>,
      ) => Effect.Effect<void, unknown, Req | HandlerServices>,
    ) {
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        const deadLetterQueue =
          typeof props.deadLetterQueue === "string"
            ? props.deadLetterQueue
            : props.deadLetterQueue?.queueName;
        yield* Namespace.push(
          host.LogicalId,
          host.bind(`Consumer(${queue.LogicalId})`, {
            queueConsumers: [
              {
                queue: queue.queueName,
                maxBatchSize: props.batchSize,
                maxBatchTimeout: DurationUtil.toSeconds(props.maxWaitTime),
                maxRetries: props.maxRetries,
                retryDelay: DurationUtil.toSeconds(props.retryDelay),
                maxConcurrency: props.maxConcurrency,
                deadLetterQueue,
              },
            ],
          } as never),
        );
      }
      // A queue's name is an Output while deploying; the Worker reads it
      // from its environment, where the binding put it.
      yield* listenQueue<Body, Req | HandlerServices>(yield* queue.queueName, process);
    }) as EventSourceService;
  }),
);
