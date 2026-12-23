// The component exports each function and a list for the parent app.
import * as Convex from "@alchemy.run/convex/Server";
import * as Clock from "effect/Clock";
import * as Config from "effect/Config";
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
      return Option.getOrNull(yield* Config.option(Config.String(name)).pipe(Effect.orDie));
    }),
  ),
  Layer.succeed(
    Caller,
    Effect.fn(function* () {
      return Option.getOrNull(Option.map(yield* Convex.identity, (user) => user.subject));
    }),
  ),
);

const here = { main: import.meta.url };
export const append = Convex.serve(Append, here, LogLive);
export const latest = Convex.serve(Latest, here, LogLive);
export const mark = Convex.serve(Mark, here, LogLive);
export const variable = Convex.serve(Variable, here, LogLive);
export const caller = Convex.serve(Caller, here, LogLive);

export const logFunctions = [append, latest, mark, variable, caller] as const;
