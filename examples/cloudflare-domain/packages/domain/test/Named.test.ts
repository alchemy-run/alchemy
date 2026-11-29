import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { Abacus } from "./fixtures/Abacus.aggregate.ts";
import { AbacusLoosened } from "./fixtures/AbacusLoosened.aggregate.ts";
import { AbacusSlipping } from "./fixtures/AbacusSlipping.aggregate.ts";

// A rule an aggregate lists by name (`{ ARule }`, `ARule: Rules.ARule`) is
// locked as the text of what the name is declared as. Locked as the name, a
// rule moved to a file of its own would read as changed, and a rule changed
// where it is declared would never be seen.

/** Under CI a lock is only read: a difference fails, nothing is written. */
const underCi = Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown({ CI: "true" })));

const fixture = (name: string, extension: string) =>
  new URL(`./fixtures/${name}.${extension}`, import.meta.url);

const refusal = (target: Parameters<typeof Verify.aggregate>[0], name: string) =>
  Verify.aggregate(target, {
    source: fixture(name, "aggregate.ts"),
    lock: fixture(name, "lock.json"),
  }).pipe(
    underCi,
    Effect.flip,
    Effect.map((error) => error.message),
    Effect.provide(NodeServices.layer),
  );

it.effect(
  "a rule listed by name is the rule that was locked, when its text where it is declared is the locked text",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.aggregate(Abacus, {
        source: fixture("Abacus", "aggregate.ts"),
        lock: fixture("Abacus", "lock.json"),
      }).pipe(underCi);
      expect(report.relocked).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);

it.effect(
  "a transition listed by name is refused when its text changed where it is declared",
  () =>
    Effect.gen(function* () {
      const said = yield* refusal(AbacusSlipping, "AbacusSlipping");
      expect(said).toContain("ACountNeverFalls changed from the rule locked");
    }),
  120_000,
);

it.effect(
  "an invariant read through a namespace is refused when it says less than the locked one",
  () =>
    Effect.gen(function* () {
      const said = yield* refusal(AbacusLoosened, "AbacusLoosened");
      expect(said).toContain("ACountIsNeverNegative says less than the rule locked");
    }),
  120_000,
);

it.effect(
  "a lock that holds a rule's name, not its text, does not stand for whatever the name now means",
  () =>
    Effect.gen(function* () {
      // What a lock written from the name would hold. The name still reads
      // `ACountNeverFalls` at the aggregate while the rule behind it says less.
      const said = yield* Verify.aggregate(AbacusSlipping, {
        source: fixture("AbacusSlipping", "aggregate.ts"),
        lock: fixture("AbacusSlipping.named", "lock.json"),
      }).pipe(
        underCi,
        Effect.flip,
        Effect.map((error) => error.message),
        Effect.provide(NodeServices.layer),
      );
      expect(said).toContain("ACountNeverFalls changed from the rule locked");
    }),
  120_000,
);
