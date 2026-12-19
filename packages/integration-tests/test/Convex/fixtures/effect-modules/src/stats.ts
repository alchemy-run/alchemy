// One file with everything of a module of the default runtime, in a folder
// of the functions folder: `stats/channels`.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { ListMessages } from "./messages.ts";

export class CountMessages extends Convex.Query<CountMessages>()("stats/channels:count", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.Number,
}) {}

const StatsLive = Layer.succeed(
  CountMessages,
  // A query calls a query of the app, in its own transaction.
  Effect.fn(function* ({ channel }) {
    const messages = yield* Convex.run(ListMessages, { channel }).pipe(Effect.orDie);
    return messages.length;
  }),
);

export const countMessages = Convex.serve(CountMessages, { main: import.meta.url }, StatsLive);
