import * as Workerd from "@alchemy.run/workerd";
import * as Effect from "effect/Effect";

export default class Counter extends Workerd.DurableObject<Counter>()(
  "Counter",
  Effect.gen(function* () {
    const state = yield* Workerd.DurableObjectState;

    return Effect.gen(function* () {
      // Read on every activation: an instance that moved to another node,
      // or was evicted from memory, starts from what it stored.
      let count = (yield* state.storage.get<number>("count")) ?? 0;

      return {
        increment: () =>
          Effect.gen(function* () {
            count += 1;
            yield* state.storage.put("count", count);
            return count;
          }),
        get: () => Effect.succeed(count),
      };
    });
  }),
) {}
