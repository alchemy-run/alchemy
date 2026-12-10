import * as Binding from "alchemy/Binding";
import type { WriteQueueClient } from "alchemy/Workers/Workerd/Queues";
import * as Effect from "effect/Effect";
import type { BindingNameOptions } from "../Workers/WorkerBinding.ts";
import type { Queue } from "./Queue.ts";

/**
 * Binding service that turns a {@link Queue} resource into a typed
 * {@link WriteQueueClient} you can call from a Worker's runtime Effect.
 *
 * The Cloudflare Worker queue binding is producer-only — `send` for a
 * single message and `sendBatch` for many in one call. Messages can be
 * any JSON-serializable value.
 * ### Sending Messages
 * **Example:** Producer route
 * ```typescript
 * const queue = yield* Cloudflare.Queues.WriteQueue(Queue);
 *
 * return {
 *   fetch: Effect.gen(function* () {
 *     yield* queue.send({ text: "hi", sentAt: Date.now() });
 *     return HttpServerResponse.empty({ status: 202 });
 *   }),
 * };
 * ```
 *
 * **Example:** Sending a batch
 * ```typescript
 * yield* queue.sendBatch([
 *   { body: { event: "click", id: 1 } },
 *   { body: { event: "click", id: 2 } },
 *   { body: "raw text", contentType: "text" },
 * ]);
 * ```
 *
 * Provide {@link WriteQueueBinding} (native Worker binding) or
 * {@link WriteQueueHttp} (scoped HTTP token) in the worker's runtime
 * layer to resolve the underlying queue at request time.
 *
 * `WriteQueue` is a single identifier that is simultaneously the binding's
 * Context tag, its type, and the callable —
 * `yield* Cloudflare.Queues.WriteQueue(queue)`.
 *
 * ### Using an existing binding name
 * By default the native Worker implementation registers a producer binding
 * using the queue's logical id. Pass `{ binding: "EVENTS" }` to use an
 * already declared `env: { EVENTS: Queue }` without creating another
 * binding. HTTP/local implementations do not resolve Worker env bindings.
 *
 * **Example:** Send through a named producer binding
 * ```typescript
 * // The Worker props contain env: { EVENTS: MyQueue }.
 * const producer = yield* Cloudflare.Queues.WriteQueue(MyQueue, { binding: "EVENTS" });
 * yield* producer.send({ event: "signup" });
 * ```
 *
 * @binding
 * @product Queues
 * @category Storage & Databases
 */
export interface WriteQueue extends Binding.Service<
  WriteQueue,
  "Cloudflare.Queues.WriteQueue",
  (queue: Queue, options?: BindingNameOptions) => Effect.Effect<WriteQueueClient>
> {}

export const WriteQueue = Binding.Service<WriteQueue>("Cloudflare.Queues.WriteQueue");

export type { WriteQueueClient } from "alchemy/Workers/Workerd/Queues";
