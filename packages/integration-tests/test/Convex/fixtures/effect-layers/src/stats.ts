// A second module, in a folder, so the push has two modules that share code.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { Messages } from "../../effect/src/messages.ts";

export class CountMessages extends Convex.Query<CountMessages>()("stats/channels:count", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.Number,
}) {}

export const StatsLive = Layer.succeed(
  CountMessages,
  Effect.fn(function* ({ channel }) {
    const messages = yield* Messages.query((q) =>
      q.withIndex("by_channel", (r) => r.eq("channel", channel)),
    ).collect;
    return messages.length;
  }),
);
