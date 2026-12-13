// A component from npm, and a module whose functions call it. The type of
// the component's functions comes from its own package.
import * as Convex from "@alchemy.run/convex/Server";
import type { ComponentApi } from "@convex-dev/sharded-counter/_generated/component.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const Counter = Convex.Component<ComponentApi>("shardedCounter", {
  from: "@convex-dev/sharded-counter/convex.config",
});

/** The same package without its type: every path is a reference, and nothing is checked. */
export const UntypedCounter = Convex.Component("untypedCounter", {
  from: "@convex-dev/sharded-counter/convex.config",
});

export class Hit extends Convex.Mutation<Hit>()("hits:hit", {
  args: Schema.Struct({ name: Schema.String }),
  returns: Schema.Number,
}) {}

export class CountHits extends Convex.Query<CountHits>()("hits:count", {
  args: Schema.Struct({ name: Schema.String }),
  returns: Schema.Number,
}) {}

const HitsLive = Layer.mergeAll(
  Layer.succeed(
    Hit,
    Effect.fn(function* ({ name }) {
      // The component's mutation runs in the transaction of this mutation.
      yield* Convex.callMutation(Counter.api.public.add, { name, count: 1 });
      return yield* Convex.callQuery(Counter.api.public.count, { name });
    }),
  ),
  Layer.succeed(
    CountHits,
    Effect.fn(function* ({ name }) {
      return yield* Convex.callQuery(Counter.api.public.count, { name });
    }),
  ),
);

const here = { main: import.meta.url };
export const hit = Convex.serve(Hit, HitsLive, here);
export const count = Convex.serve(CountHits, HitsLive, here);

export const hitFunctions = [hit, count] as const;
