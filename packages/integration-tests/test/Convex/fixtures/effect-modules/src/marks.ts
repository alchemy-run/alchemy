// A module of the app that reads what the job of a component wrote. The
// component is the audit log under its second name.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { AuditWithJob } from "./audit/component.ts";
import { Latest } from "./audit/log.ts";

export class CountMarks extends Convex.Query<CountMarks>()("marks:count", {
  args: Schema.Struct({}),
  returns: Schema.Number,
}) {}

export class MarksModule extends Convex.Module<MarksModule>()(
  { main: import.meta.url, functions: [CountMarks] },
  Layer.succeed(
    CountMarks,
    Effect.fn(function* () {
      const entries = yield* AuditWithJob.run(Latest, { limit: 100 });
      return entries.filter((entry) => entry.action === "mark").length;
    }),
  ),
) {}
