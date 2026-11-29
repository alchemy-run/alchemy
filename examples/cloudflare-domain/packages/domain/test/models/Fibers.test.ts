import * as Value from "@alchemy.run/domain/Prove/internal/Value";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { call, make, num, obj, outcome, ran, site } from "./harness.ts";

// Models of fibers, effects and transactional cells, given what a table
// cannot write: a curried call given nothing, and a value of the wrong kind.

const W = /is called in a way the prover has no model for/;
const run = (key: string, args: ReadonlyArray<Value.V>) =>
  outcome(Effect.flatMap(make(key, args), ran));
const native = (v: Value.V) => v as Value.V & { readonly _tag: "Native" };
const succeed = (n: number) => make("effect/Effect:succeed", [num(n)]);

it.effect("a curried call given nothing, or a value of the wrong kind, is reported", () =>
  Effect.gen(function* () {
    expect(yield* run("effect/Effect:transposeOption", [num(5)])).toMatch(W);
    expect(yield* run("effect/Scope:provide", [yield* succeed(1), num(5)])).toMatch(W);
    expect(yield* run("effect/TxPubSub:capacity", [num(5)])).toMatch(W);
    expect(yield* run("effect/TxPubSub:size", [num(5)])).toMatch(W);
    // `Effect.replicate(2)` given nothing is a call `dual` turns down.
    const replicate = native(yield* make("effect/Effect:replicate", [num(2)]));
    expect(yield* outcome(replicate.call([], site))).toMatch(W);
  }),
);

it.effect("a permit taken if there is one, given what is not an effect, is reported", () =>
  Effect.gen(function* () {
    const permits = yield* call("effect/PartitionedSemaphore:make", [obj({ permits: num(2) })]);
    const guarded = native(
      yield* make("effect/PartitionedSemaphore:withPermitsIfAvailable", [permits, num(1)]),
    );
    expect(yield* outcome(guarded.call([num(5)], site))).toMatch(W);
  }),
);
