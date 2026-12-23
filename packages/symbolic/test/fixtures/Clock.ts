import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

export const Input = Schema.Struct({
  since: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 1000 })),
});

/** How long ago `since` was, by the clock. */
export const elapsed = Effect.fn(function* (input: typeof Input.Type) {
  return (yield* Clock.currentTimeMillis) - input.since;
});
