// Module classes that a deploy must refuse. Each names the fault it has.
import * as Convex from "@alchemy.run/convex/Server";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { MessagesLive } from "./messages.live.ts";
import { AddMessage, ListMessages, Messages } from "./messages.ts";

export class CountMessages extends Convex.Query<CountMessages>()("stats:count", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.Number,
}) {}

const CountLive = Layer.succeed(
  CountMessages,
  Effect.fn(function* ({ channel }) {
    const messages = yield* Messages.query((q) =>
      q.withIndex("by_channel", (r) => r.eq("channel", channel)),
    ).collect;
    return messages.length;
  }),
);

/**
 * Lists `stats:count` next to the functions of `messages`, so no name in
 * `modules` fits it. The types of `modules` refuse it under each name.
 */
export class ListsAnotherModule extends Convex.Module<ListsAnotherModule>()(
  { main: import.meta.url, functions: [AddMessage, ListMessages, CountMessages] },
  Layer.mergeAll(MessagesLive, CountLive),
) {}

/** Its Layer implements `stats:count`, which the module does not list. The types allow it. */
export class ImplementsAnotherModule extends Convex.Module<ImplementsAnotherModule>()(
  { main: import.meta.url, functions: [AddMessage, ListMessages] },
  Layer.mergeAll(MessagesLive, CountLive),
) {}

/** Lists `messages:list`, which its Layer does not implement. The types refuse it too. */
export class ListsMore extends Convex.Module<ListsMore>()(
  { main: import.meta.url, functions: [AddMessage, ListMessages] },
  // @ts-expect-error the Layer does not provide ListMessages
  Layer.succeed(
    AddMessage,
    Effect.fn(function* ({ channel, body }) {
      return yield* Messages.insert({ channel, body });
    }),
  ),
) {}

/** Its Layer also implements `messages:add`, which the module `messages` serves. */
export class ImplementsListedElsewhere extends Convex.Module<ImplementsListedElsewhere>()(
  { main: import.meta.url, functions: [CountMessages] },
  Layer.mergeAll(CountLive, MessagesLive),
) {}

export class Peek extends Convex.Query<Peek>()("peek:first", {
  args: Schema.Struct({ channel: Schema.String }),
  returns: Schema.Number,
}) {}

export class Touch extends Convex.Action<Touch>()("peek:touch", {
  args: Schema.Struct({}),
}) {}

const PeekLive = Layer.mergeAll(
  Layer.succeed(
    Peek,
    Effect.fn(function* () {
      return 0;
    }),
  ),
  Layer.succeed(
    Touch,
    Effect.fn(function* () {}),
  ),
);

/** A Node.js module with a query. */
export class NodeWithQuery extends Convex.Module<NodeWithQuery>()(
  { main: import.meta.url, functions: [Peek, Touch], runtime: "node" },
  PeekLive,
) {}
