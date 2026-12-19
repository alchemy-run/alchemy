import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export class Begun extends Domain.Event("Begun", {}) {}
export class Notified extends Domain.Event("Notified", {}) {}

export class Begin extends Domain.Command("Begin", {
  input: { id: Schema.String },
  events: [Begun],
}) {}
export class Notify extends Domain.Command("Notify", {
  input: { id: Schema.String },
  events: [Notified],
}) {}

export class Task extends Domain.Aggregate("Task", {
  id: Schema.String,
  state: Schema.Struct({ begun: Schema.Boolean, notified: Schema.Boolean }),
  initial: { begun: false, notified: false },
  commands: [Begin, Notify],
  keyOf: (cmd) => cmd.id,
  decide: {
    Begin: (task) => (task.begun ? [] : [new Begun({})]),
    Notify: (task) => (task.notified ? [] : [new Notified({})]),
  },
  evolve: {
    Begun: (task) => ({ ...task, begun: true }),
    Notified: (task) => ({ ...task, notified: true }),
  },
}) {}

export class Broken extends Domain.Rejection("Broken", {}) {}

/** Meant to notify a task once it begins: it dies on every event instead. */
export class Notifier extends Domain.Policy("Notifier", { from: Task, on: [Begun] }) {}
export const NotifierLive = Notifier.toLayer(
  Effect.succeed(
    Effect.fn(function* () {
      return yield* Effect.die(new Broken({}));
    }),
  ),
);

/**
 * A policy that dies: Explore (#2825) reports it with its derived `DEFECT` and
 * `DEAD-LETTER` rules, with no rule written. Here the rule is what the policy was for.
 */
export class Tasks extends Domain.Model("Tasks", {
  aggregates: [Task],
  policies: [Notifier],
  eventually: {
    EveryBegunTaskIsNotified: (tasks) =>
      tasks.Task.every((task) => !task.state.begun || task.state.notified),
  },
}) {}

export class TasksApi extends Domain.Api("TasksApi", {
  model: Tasks,
  commands: ["Begin"],
  views: [],
  streams: [],
  queries: [],
}) {}
