// A module of the app whose functions call the component that the app
// defines. A call names the declaration of the component's function.
import * as Convex from "@alchemy.run/convex/Server";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { Audit } from "./audit/component.ts";
import { Append, Caller, EmptyAction, Entries, Latest, Variable } from "./audit/log.ts";

const Entry = Schema.Struct({
  action: Schema.String,
  detail: Schema.String,
  at: Schema.DateFromMillis,
});

export class Record extends Convex.Mutation<Record>()("audited:record", {
  args: Schema.Struct({ action: Schema.String, detail: Schema.String }),
  error: EmptyAction,
}) {}

export class Recent extends Convex.Query<Recent>()("audited:recent", {
  args: Schema.Struct({ limit: Schema.Number }),
  returns: Schema.Array(Entry),
}) {}

/** The rows that the app reads from a table with the name of the component's table. */
export class Direct extends Convex.Query<Direct>()("audited:direct", {
  args: Schema.Struct({}),
  returns: Schema.Number,
}) {}

/** A variable of the deployment, as the app reads it and as the component reads it. */
export class Variables extends Convex.Query<Variables>()("audited:variables", {
  args: Schema.Struct({ name: Schema.String }),
  returns: Schema.Struct({
    app: Schema.NullOr(Schema.String),
    component: Schema.NullOr(Schema.String),
  }),
}) {}

/** The caller, as the component knows it. */
export class CallerInComponent extends Convex.Query<CallerInComponent>()("audited:caller", {
  args: Schema.Struct({}),
  returns: Schema.NullOr(Schema.String),
}) {}

export class RecordFromAction extends Convex.Action<RecordFromAction>()("audited:fromAction", {
  args: Schema.Struct({ detail: Schema.String }),
  returns: Schema.Number,
}) {}

const AuditedLive = Layer.mergeAll(
  Layer.succeed(
    Record,
    Effect.fn(function* ({ action, detail }) {
      // The component's mutation runs in the transaction of this mutation.
      yield* Audit.run(Append, { action, detail });
    }),
  ),
  Layer.succeed(
    Recent,
    Effect.fn(function* ({ limit }) {
      const entries = yield* Audit.run(Latest, { limit });
      return entries.map(({ action, detail, at }) => ({ action, detail, at }));
    }),
  ),
  Layer.succeed(
    Direct,
    Effect.fn(function* () {
      // The database of the app, not the one of the component.
      return (yield* Entries.query().collect).length;
    }),
  ),
  Layer.succeed(
    Variables,
    Effect.fn(function* ({ name }) {
      return {
        app: Option.getOrNull(yield* Config.option(Config.String(name)).pipe(Effect.orDie)),
        component: yield* Audit.run(Variable, { name }),
      };
    }),
  ),
  Layer.succeed(
    CallerInComponent,
    Effect.fn(function* () {
      return yield* Audit.run(Caller, {});
    }),
  ),
  Layer.succeed(
    RecordFromAction,
    Effect.fn(function* ({ detail }) {
      const ctx = yield* Convex.ActionCtx;
      const { type } = yield* Effect.promise(() => ctx.meta.getFunctionMetadata());
      yield* Audit.run(Append, { action: type, detail }).pipe(
        Effect.catchTag("EmptyAction", () => Effect.die("unreachable")),
      );
      return (yield* Audit.run(Latest, { limit: 100 })).length;
    }),
  ),
);

const here = { main: import.meta.url };
export const record = Convex.serve(Record, here, AuditedLive);
export const recent = Convex.serve(Recent, here, AuditedLive);
export const direct = Convex.serve(Direct, here, AuditedLive);
export const variables = Convex.serve(Variables, here, AuditedLive);
export const caller = Convex.serve(CallerInComponent, here, AuditedLive);
export const fromAction = Convex.serve(RecordFromAction, here, AuditedLive);

export const auditFunctions = [record, recent, direct, variables, caller, fromAction] as const;
