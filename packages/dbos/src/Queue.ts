import type { DBOSClient, WorkflowQueue } from "@dbos-inc/dbos-sdk";
import { OwnedBySomeoneElse, Unowned } from "alchemy/AdoptPolicy";
import { deepEqual, isResolved } from "alchemy/Diff";
import * as Provider from "alchemy/Provider";
import { Resource } from "alchemy/Resource";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Application } from "./Application.ts";
import { makeClient } from "./Client.ts";
import {
  moved,
  observe,
  provision,
  resourceName,
  type ResourceProps,
} from "./internal/Provisioning.ts";
import type { Providers } from "./Providers.ts";

interface Limits {
  /** Maximum active workflows across the application. */
  globalConcurrency?: number;
  /** Maximum active workflows per executor. */
  workerConcurrency?: number;
  /** Maximum starts per period across the application. */
  rateLimit?: WorkflowQueue["rateLimit"];
  /** Maximum active workflows for each partition key. */
  partitionConcurrency?: number;
  /** Maximum active workflows per executor and partition key. */
  partitionWorkerConcurrency?: number;
  /** Maximum starts per period for each partition key. */
  partitionRateLimit?: WorkflowQueue["partitionRateLimit"];
  /** Minimum interval between polls, in milliseconds. Defaults to 1000. */
  minPollingIntervalMs?: number;
}

export interface QueueProps extends ResourceProps, Limits {}

export interface QueueAttributes extends Limits {
  /** Use this name when enqueueing workflows and configuring schedules. */
  queueName: string;
}

export interface Queue extends Resource<
  "DBOS.Queue",
  QueueProps,
  QueueAttributes,
  never,
  Providers
> {}

/**
 * A database-backed workflow queue. DBOS workers discover it automatically.
 * Stop producers and drain the queue before removing it from the stack.
 *
 * **Example:** Run at most three orders at once
 * ```typescript
 * const orders = yield* DBOS.Queue("Orders", { application, globalConcurrency: 3 });
 * ```
 *
 * @resource
 */
export const Queue = Resource<Queue>("DBOS.Queue");

/** Deleting a queue with unfinished work would orphan those workflows. */
export class QueueNotEmpty extends Data.TaggedError("DBOS.QueueNotEmpty")<{
  readonly message: string;
}> {}

const attributes = (queueName: string, limits: Limits): QueueAttributes => ({
  queueName,
  globalConcurrency: limits.globalConcurrency,
  workerConcurrency: limits.workerConcurrency,
  rateLimit: limits.rateLimit,
  partitionConcurrency: limits.partitionConcurrency,
  partitionWorkerConcurrency: limits.partitionWorkerConcurrency,
  partitionRateLimit: limits.partitionRateLimit,
  minPollingIntervalMs: limits.minPollingIntervalMs ?? 1000,
});

const snapshot = (queue: WorkflowQueue) =>
  attributes(queue.name, {
    globalConcurrency: queue.concurrency,
    workerConcurrency: queue.workerConcurrency,
    partitionConcurrency: queue.partitionConcurrency,
    partitionWorkerConcurrency: queue.partitionWorkerConcurrency,
    partitionRateLimit: queue.partitionRateLimit,
    rateLimit: queue.rateLimit,
    minPollingIntervalMs: queue.minPollingIntervalMs,
  });

const readQueue = (client: DBOSClient, application: Application, name: string) =>
  observe(application, name, () => client.retrieveQueue(name)).pipe(
    Effect.map((q) => (q ? snapshot(q) : undefined)),
  );

export const QueueProvider = () =>
  Provider.succeed(Queue, {
    stables: ["queueName"],
    read: Effect.fn(function* ({ id, olds, output }) {
      const name = output?.queueName ?? (yield* resourceName(id, olds.name));
      const client = yield* makeClient(olds.application);
      const queue = yield* readQueue(client, olds.application, name);
      return queue && !output ? Unowned(queue) : queue;
    }, Effect.scoped),
    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return;
      if (moved(olds, news)) return { action: "replace" } as const;
      if (!output) return;
      const client = yield* makeClient(news.application);
      const queue = yield* readQueue(client, news.application, output.queueName);
      if (!deepEqual(queue, attributes(output.queueName, news)))
        return { action: "update" } as const;
    }, Effect.scoped),
    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { application, name, ...limits } = news;
      const queueName = output?.queueName ?? (yield* resourceName(id, name));
      const client = yield* provision(application);
      const queue = yield* readQueue(client, application, queueName);
      const desired = attributes(queueName, limits);
      if (queue && deepEqual(queue, desired)) return queue;
      // DBOS defaults to overwriting on conflict. Never overwrite a queue
      // created by another actor between the ownership check and this insert.
      const saved = yield* Effect.tryPromise(() =>
        client.registerQueue(queueName, {
          ...limits,
          onConflict: queue && output ? "always_update" : "never_update",
        }),
      );
      const current = snapshot(saved);
      if (!deepEqual(current, desired))
        return yield* new OwnedBySomeoneElse({
          message: `Queue '${queueName}' was registered with different limits during deployment.`,
        });
      return current;
    }, Effect.scoped),
    delete: Effect.fn(function* ({ olds, output: { queueName } }) {
      const client = yield* makeClient(olds.application);
      if (!(yield* readQueue(client, olds.application, queueName))) return;
      const active = yield* Effect.tryPromise(() =>
        client.listWorkflows({
          queueName,
          status: ["ENQUEUED", "DELAYED", "PENDING", "SUSPENDED"],
          limit: 1,
          loadInput: false,
          loadOutput: false,
        }),
      );
      if (active.length > 0)
        return yield* new QueueNotEmpty({
          message: `Drain queue '${queueName}' before deleting it.`,
        });
      yield* Effect.tryPromise(() => client.deleteQueue(queueName));
    }, Effect.scoped),
  });
