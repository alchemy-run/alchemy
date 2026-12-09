// One file with everything of a module of the default runtime, in a folder
// of the functions folder: `stats/channels`.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Messages } from "./messages.ts";

export class CountMessages extends Convex.Query<CountMessages>()("stats/channels:count", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.Number,
}) {}

const StatsLive = Layer.succeed(
  CountMessages,
  Effect.fn(function* ({ channel }) {
    const messages = yield* Messages.query((q) =>
      q.withIndex("by_channel", (r) => r.eq("channel", channel)),
    ).collect;
    return messages.length;
  }),
);

export class StatsModule extends Convex.Module<StatsModule>()(
  "stats/channels",
  { main: import.meta.url, functions: [CountMessages] },
  StatsLive,
) {}
