// The Layer and the module class of the component's file of functions.
import * as Convex from "@alchemy.run/convex/Server";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { Append, Caller, EmptyAction, Entries, Latest, Mark, Variable } from "./log.ts";

const LogLive = Layer.mergeAll(
  Layer.succeed(
    Append,
    Effect.fn(function* ({ action, detail }) {
      if (action === "") return yield* new EmptyAction({ detail });
      return yield* Entries.insert({
        action,
        detail,
        at: new Date(yield* Clock.currentTimeMillis),
      });
    }),
  ),
  Layer.succeed(
    Latest,
    Effect.fn(function* ({ limit }) {
      return yield* Entries.query((q) => q.order("desc")).take(limit);
    }),
  ),
  Layer.succeed(
    Mark,
    Effect.fn(function* ({ detail }) {
      yield* Entries.insert({
        action: "mark",
        detail,
        at: new Date(yield* Clock.currentTimeMillis),
      });
    }),
  ),
  Layer.succeed(
    Variable,
    Effect.fn(function* ({ name }) {
      // oxlint-disable-next-line effecttsgo/process-env-in-effect -- the test asks what the runtime of a component gives
      return yield* Effect.sync(() => process.env[name] ?? null);
    }),
  ),
  Layer.succeed(
    Caller,
    Effect.fn(function* () {
      return Option.getOrNull(Option.map(yield* Convex.identity, (user) => user.subject));
    }),
  ),
);

export class LogModule extends Convex.Module<LogModule>()(
  { main: import.meta.url, functions: [Append, Latest, Mark, Variable, Caller] },
  LogLive,
) {}
