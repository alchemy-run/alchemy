import type { DBOSClient, WorkflowSchedule } from "@dbos-inc/dbos-sdk";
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

export interface ScheduleProps extends ResourceProps {
  /** Registered workflow that receives the scheduled Date and context. Changing it replaces the schedule. */
  workflowName: string;
  /** DBOS cron expression. */
  schedule: string;
  /** JSON data passed as the second argument to the workflow. */
  context?: unknown;
  /** Replay missed ticks after downtime. Defaults to false. */
  automaticBackfill?: boolean;
  /** IANA time zone, for example America/Sao_Paulo. */
  cronTimezone?: string;
  /** The queue to run on. Pass Queue.queueName to order creation and removal. */
  queueName?: string;
  /** Required on partitioned queues. Changing it replaces the schedule. */
  queuePartitionKey?: string;
}

export interface ScheduleAttributes {
  scheduleName: string;
  scheduleId: string;
  workflowName: string;
  schedule: string;
}

export interface Schedule extends Resource<
  "DBOS.Schedule",
  ScheduleProps,
  ScheduleAttributes,
  never,
  Providers
> {}

/**
 * Schedule a DBOS workflow. Editing a cron expression preserves the last tick
 * and any pause made by an operator. A replacement starts with a fresh cursor.
 *
 * **Example:** Reconcile orders every day at 6 AM in São Paulo
 * ```typescript
 * yield* DBOS.Schedule("Daily", {
 *   application,
 *   workflowName: "Reconcile",
 *   schedule: "0 6 * * *",
 *   cronTimezone: "America/Sao_Paulo",
 * });
 * ```
 *
 * @resource
 */
export const Schedule = Resource<Schedule>("DBOS.Schedule");

export class ScheduleConflict extends Data.TaggedError("DBOS.ScheduleConflict")<{
  readonly message: string;
}> {}

const attributes = ({
  scheduleName,
  scheduleId,
  workflowName,
  schedule,
}: WorkflowSchedule): ScheduleAttributes => ({ scheduleName, scheduleId, workflowName, schedule });

const readSchedule = (
  client: DBOSClient,
  application: Application,
  name: string,
  expected?: string,
) =>
  observe(application, name, () => client.getSchedule(name)).pipe(
    Effect.flatMap((row) =>
      row && expected !== undefined && expected !== row.scheduleId
        ? Effect.fail(
            new OwnedBySomeoneElse({
              message: `Schedule '${name}' has been replaced outside this stack.`,
            }),
          )
        : Effect.succeed(row),
    ),
  );

const sameTarget = (props: ScheduleProps, row: WorkflowSchedule) =>
  row.workflowName === props.workflowName &&
  !row.workflowClassName &&
  row.objectName === undefined &&
  row.queuePartitionKey === props.queuePartitionKey;

const settings = (props: ScheduleProps | WorkflowSchedule) => ({
  schedule: props.schedule,
  context: props.context,
  automaticBackfill: props.automaticBackfill ?? false,
  cronTimezone: props.cronTimezone ?? null,
  queueName: props.queueName ?? null,
});

export const ScheduleProvider = () =>
  Provider.succeed(Schedule, {
    stables: ["scheduleName"],
    read: Effect.fn(function* ({ id, olds, output, previous }) {
      const name = output?.scheduleName ?? (yield* resourceName(id, olds.name));
      const client = yield* makeClient(olds.application);
      const schedule = yield* readSchedule(client, olds.application, name, output?.scheduleId);
      if (!schedule) return;
      const attrs = attributes(schedule);
      return !output && previous?.scheduleId !== schedule.scheduleId ? Unowned(attrs) : attrs;
    }, Effect.scoped),
    diff: Effect.fn(function* ({ news, olds, output }) {
      if (!isResolved(news)) return;
      if (moved(olds, news)) return { action: "replace" } as const;
      if (
        news.workflowName !== olds.workflowName ||
        news.queuePartitionKey !== olds.queuePartitionKey
      )
        return { action: "replace", deleteFirst: news.name !== undefined } as const;
      if (!output) return;
      const client = yield* makeClient(news.application);
      const row = yield* readSchedule(
        client,
        news.application,
        output.scheduleName,
        output.scheduleId,
      );
      if (!row || !deepEqual(settings(row), settings(news))) return { action: "update" } as const;
    }, Effect.scoped),
    reconcile: Effect.fn(function* ({ id, news, output }) {
      const { application, name, workflowName, schedule, context, ...options } = news;
      const scheduleName = output?.scheduleName ?? (yield* resourceName(id, name));
      const client = yield* provision(application);
      const read = () => readSchedule(client, application, scheduleName, output?.scheduleId);
      let row = yield* read();
      if (!row) {
        // The SDK reports a concurrent create as an untyped error. Trust a
        // second observation only if the owner and immutable target match.
        const created = yield* Effect.result(
          Effect.tryPromise(() =>
            client.createSchedule({ scheduleName, workflowName, schedule, context, options }),
          ),
        );
        row = yield* read();
        if (!row) {
          if (created._tag === "Failure") return yield* created.failure;
          return yield* new ScheduleConflict({
            message: `Schedule '${scheduleName}' disappeared after creation.`,
          });
        }
      }
      if (!sameTarget(news, row))
        return yield* new ScheduleConflict({
          message: `Schedule '${scheduleName}' targets a different workflow or partition.`,
        });
      const desired = settings(news);
      if (!deepEqual(settings(row), desired)) {
        if (!output)
          return yield* new ScheduleConflict({
            message: `Schedule '${scheduleName}' was created with different settings during deployment.`,
          });
        // updateSchedule preserves the operator's pause and last-fired cursor.
        yield* Effect.tryPromise(() => client.updateSchedule(scheduleName, desired));
      }
      return { ...attributes(row), schedule };
    }, Effect.scoped),
    delete: Effect.fn(function* ({ olds, output: { scheduleName, scheduleId } }) {
      const client = yield* makeClient(olds.application);
      const row = yield* readSchedule(client, olds.application, scheduleName, scheduleId);
      if (row) yield* Effect.tryPromise(() => client.deleteSchedule(scheduleName));
    }, Effect.scoped),
  });
