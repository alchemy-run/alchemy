// The counter package supplies both its Convex configuration and its API type.
import * as Convex from "@alchemy.run/convex/Server";
import type { ComponentApi } from "@convex-dev/sharded-counter/_generated/component.js";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export const Counter = Convex.Component<ComponentApi>("shardedCounter", {
  main: import.meta.url,
  from: "@convex-dev/sharded-counter/convex.config",
});

/** A second mount can be installed without granting typed access to its functions. */
export const SecondCounter = Convex.Component("secondCounter", {
  main: import.meta.url,
  from: "@convex-dev/sharded-counter/convex.config",
});

export class Hit extends Convex.Mutation<Hit>()("hits:hit", {
  args: Schema.Struct({ name: Schema.String }),
  returns: Schema.Number,
}) {}

export const hit = Convex.serve(
  Hit,
  { main: import.meta.url },
  Layer.succeed(
    Hit,
    Effect.fn(function* ({ name }) {
      // The component's mutation runs in the transaction of this mutation.
      yield* Convex.callMutation(Counter.api.public.add, { name, count: 1 });
      return yield* Convex.callQuery(Counter.api.public.count, { name });
    }),
  ),
);

export const hitFunctions = [hit] as const;
