import type * as cf from "@cloudflare/workers-types";
import * as Namespace from "alchemy/Namespace";
import type { HandlerRequirements, HandlerServices } from "alchemy/Runtime/HandlerRequirements";
import * as DurationUtil from "alchemy/Util/Duration";
import { listenQueue } from "alchemy/Workers/Workerd/EventSources";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { Worker } from "../Workers/Worker.ts";
import { Consumer } from "./Consumer.ts";
import type { Queue } from "./Queue.ts";

/**
 * Subscriber settings — the same shape Cloudflare's `Consumer`
 * accepts. `consumeQueueMessages(queue, props, handler)` passes these
 * through to the auto-created `Cloudflare.Queues.Consumer` so a single
 * call captures both runtime and deploy-time intent.
 */
export interface MessagesProps {
  /** Maximum messages per batch. */
  batchSize?: number;
  /** Maximum concurrent invocations. */
  maxConcurrency?: number;
  /** Maximum delivery attempts before dead-lettering. */
  maxRetries?: number;
  /**
   * Wait time before flushing a partial batch. Rounded up to whole
   * milliseconds when forwarded to Cloudflare.
   */
  maxWaitTime?: Duration.Input;
  /**
   * Backoff applied to a retry. Rounded up to whole seconds when
   * forwarded to Cloudflare.
   */
  retryDelay?: Duration.Input;
  /**
   * Queue that receives messages after `maxRetries` failed deliveries.
   * Pass the Queue resource, a `Queue.ref(...)` to one, or a queue name.
   *
   * Cloudflare does not drain or alert on a dead-letter queue. A message
   * left there expires after the queue's retention period, so call
   * `consumeQueueMessages` on the dead-letter queue as well to log,
   * persist, or alert on what arrives.
   */
  deadLetterQueue?: string | Queue;
}

/**
 * Convert a {@link MessagesProps} (with `Duration.Input` time fields)
 * into the numeric settings shape Cloudflare's `Consumer` API
 * expects. `maxWaitTime` is rounded up to whole milliseconds and
 * `retryDelay` to whole seconds.
 *
 * Exposed for testing and for callers that want to mirror the
 * conversion when wiring `Consumer` directly.
 */
export const toConsumerSettings = (props: MessagesProps) => ({
  batchSize: props.batchSize,
  maxConcurrency: props.maxConcurrency,
  maxRetries: props.maxRetries,
  maxWaitTimeMs: DurationUtil.toMillis(props.maxWaitTime),
  retryDelay: DurationUtil.toSeconds(props.retryDelay),
});

/**
 * A single queue message handed to the subscribe handler. Mirrors
 * Cloudflare's runtime `Message<Body>` shape so per-message
 * `ack()` / `retry()` semantics match the platform docs.
 */
export type Message<Body = unknown> = cf.Message<Body>;

/**
 * Subscribe to a Cloudflare Queue with an Effect stream handler.
 *
 * Mirrors `AWS.SQS.consumeQueueMessages(queue, handler)` on the
 * Cloudflare side. Wires both halves of the consumer in one call:
 *
 * - **Runtime**: registers a `queue` event listener on the Worker.
 *   Each batch is piped through `process` as a `Stream.Stream`.
 * - **Deploy-time**: yields a `Cloudflare.Queues.Consumer` resource
 *   so Cloudflare actually dispatches messages from `queue` to
 *   this Worker. No manual `Consumer` wiring needed in
 *   `alchemy.run.ts`.
 *
 * Acking semantics: if `process` succeeds, every message in the
 * batch is `ack()`ed; if it fails, every message is `retry()`ed
 * and Cloudflare applies `maxRetries` / `retryDelay` from the
 * settings before dead-lettering. Per-message control is still
 * available by calling `msg.ack()` / `msg.retry()` inside the
 * handler.
 *
 * ### Consuming a Queue
 * **Example:** Handle each batch as a Stream
 * ```typescript
 * yield* Cloudflare.Queues.consumeQueueMessages<MyEvent>(queueResource, (stream) =>
 *   Stream.runForEach(stream, (msg) => Effect.log(`event ${msg.body.id}`)),
 * );
 * ```
 *
 * **Example:** Use a service in the handler
 * ```typescript
 * // Type the messages on the handler, so the services it uses are inferred
 * // and leaving one out is a type error.
 * yield* Cloudflare.Queues.consumeQueueMessages(
 *   queueResource,
 *   (stream: Stream.Stream<Cloudflare.Queues.Message<MyEvent>>) =>
 *     Stream.runForEach(stream, (msg) => Orders.use((orders) => orders.record(msg.body))),
 * ).pipe(Effect.provide(OrdersLive));
 * ```
 *
 * ### Tuning Batching and Retries
 * **Example:** Batch size, wait time, and retry backoff
 * ```typescript
 * yield* Cloudflare.Queues.consumeQueueMessages<MyEvent>(
 *   queueResource,
 *   {
 *     batchSize: 25,
 *     maxRetries: 3,
 *     maxWaitTime: "5 seconds",
 *     retryDelay: Duration.seconds(30),
 *   },
 *   (stream) => Stream.runForEach(stream, (msg) => Effect.log(`event ${msg.body.id}`)),
 * );
 * ```
 *
 * ### Dead-Lettering Failed Messages
 * A message that fails `maxRetries` times moves to `deadLetterQueue`.
 * Cloudflare does not drain or alert on that queue, so consume it too.
 * Otherwise the message expires there unseen.
 *
 * **Example:** Dead-letter to a Queue resource and consume it
 * ```typescript
 * const deadLetters = yield* Cloudflare.Queues.Queue("DeadLetters");
 *
 * yield* Cloudflare.Queues.consumeQueueMessages<MyEvent>(
 *   queueResource,
 *   { maxRetries: 3, deadLetterQueue: deadLetters },
 *   (stream) => Stream.runForEach(stream, (msg) => Effect.log(`event ${msg.body.id}`)),
 * );
 *
 * yield* Cloudflare.Queues.consumeQueueMessages<MyEvent>(deadLetters, (stream) =>
 *   Stream.runForEach(stream, (msg) =>
 *     Effect.logError(`dead-lettered ${msg.body.id} after ${msg.attempts} attempts`),
 *   ),
 * );
 * ```
 *
 * **Example:** Dead-letter to a queue in another stack
 * ```typescript
 * // Deploy the "shared" stack first; its Worker consumes the dead-letter queue.
 * yield* Cloudflare.Queues.consumeQueueMessages<MyEvent>(
 *   queueResource,
 *   {
 *     maxRetries: 3,
 *     deadLetterQueue: yield* Cloudflare.Queues.Queue.ref("DeadLetters", {
 *       stack: "shared",
 *       stage: "production",
 *     }),
 *   },
 *   (stream) => Stream.runForEach(stream, (msg) => Effect.log(`event ${msg.body.id}`)),
 * );
 * ```
 *
 * **Example:** Dead-letter to a queue by name
 * ```typescript
 * // A queue Alchemy doesn't manage; something else must consume it.
 * yield* Cloudflare.Queues.consumeQueueMessages<MyEvent>(
 *   queueResource,
 *   { maxRetries: 3, deadLetterQueue: "orders-dead-letters" },
 *   (stream) => Stream.runForEach(stream, (msg) => Effect.log(`event ${msg.body.id}`)),
 * );
 * ```
 *
 * @binding
 * @product Queues
 * @category Storage & Databases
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

/**
 * Service tag for the Cloudflare Queue event source. Provided by
 * {@link EventSourceLive} on the Worker's runtime layer.
 */
export class EventSource extends Context.Service<EventSource, EventSourceService>()(
  "Cloudflare.Queues.EventSource",
) {}

/**
 * Runtime layer for {@link consumeQueueMessages}. Wires each
 * `consumeQueueMessages(queue, handler)` call in the Worker init phase to
 * a `queue` event listener on the runtime context, and (at deploy
 * time) yields the matching `Cloudflare.Queues.Consumer` resource so
 * Cloudflare dispatches messages from the queue to this Worker.
 *
 * Provide alongside other Cloudflare runtime layers (e.g.
 * `WriteQueueBinding`) on the Worker effect.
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
      // Deploy-time: yield the Consumer resource as a sibling of the
      // Worker so Cloudflare dispatches messages from the queue to it.
      // Skipped once running inside the deployed Worker (the global
      // guard), where the only work is registering the runtime handler
      // below. Namespaced under the host so the Consumer's logical
      // identity matches the previous Binding.Policy.
      if (!globalThis.__ALCHEMY_RUNTIME__) {
        yield* Namespace.push(
          host.LogicalId,
          // The engine creates / updates / destroys the Consumer
          // alongside the Worker's lifecycle; the consumer's
          // reconciler waits for the Worker upload to expose the
          // `queue` handler before completing (see PR #257 for the
          // 11001 retry).
          Consumer(`${queue.LogicalId}Consumer`, {
            queueId: queue.queueId,
            scriptName: host.workerName,
            settings: toConsumerSettings(props),
            deadLetterQueue:
              typeof props.deadLetterQueue === "string"
                ? props.deadLetterQueue
                : props.deadLetterQueue?.queueName,
          }),
        );
      }

      // A worker can consume multiple queues — each subscribe registers
      // its own listener and they all see every queue event, so the
      // queue-name match is what scopes the handler.
      yield* listenQueue<Body, Req | HandlerServices>(yield* queue.queueName, process);
    }) as EventSourceService;
  }),
);
