import * as Domain from "@alchemy.run/domain";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { Activity } from "effect/workflow";
import { Coffer, Withdraw } from "./Coffer.aggregate.ts";
import { DoubleDeposits } from "./Coffer.history.ts";

/** What a coffer holds, as its owner reads it. */
export class Kept extends Domain.View("Kept", {
  from: [Coffer],
  key: Coffer,
  state: Schema.Struct({ balance: Schema.Int }),
  initial: { balance: 0 },
  evolve: {
    Deposited: (kept, e) => ({ balance: kept.balance + e.amount }),
    Withdrawn: (kept, e) => ({ balance: kept.balance - e.amount }),
  },
}) {}

/**
 * Takes out what a coffer holds, then doubles what was paid into it. No command starts it:
 * an operator does, under the coffer's id.
 */
export class Empty extends Domain.Saga("Empty", { key: Schema.String, input: {} }) {}

export const EmptyLive = Empty.toLayer(
  Effect.gen(function* () {
    const coffers = yield* Coffer;
    return Effect.fn(function* ({ key }) {
      // Read once: the steps after this one go by what it found.
      const found = yield* Activity.make({
        name: "find",
        success: Schema.Array(Schema.Struct({ id: Schema.String, held: Schema.Int })),
        execute: Effect.gen(function* () {
          const coffer = yield* coffers.get(key);
          return coffer.balance > 0 ? [{ id: key, held: coffer.balance }] : [];
        }),
      });
      for (const { id, held } of found) {
        yield* Activity.make({
          name: `withdraw:${id}`,
          execute: coffers.send(new Withdraw({ id, amount: held })).pipe(
            Effect.asVoid,
            Effect.catchTag("TooLittle", () => Effect.void),
          ),
        });
        yield* Activity.make({
          name: `double:${id}`,
          execute: coffers
            .rewrite(id, new DoubleDeposits())
            .pipe(Effect.flatMap(coffers.rewritten), Effect.orDie),
        });
      }
    });
  }),
);

/** Coffers an operator can empty: callers only open them and pay in. */
export class Emptied extends Domain.Model("Emptied", {
  aggregates: [Coffer],
  views: [Kept],
  rewrites: [DoubleDeposits],
  sagas: [Empty],
  invariants: {
    WhatIsKeptIsTheBalance: (safe) =>
      safe.Kept.every((kept) =>
        safe.Coffer.every(
          (coffer) => coffer.id !== kept.id || coffer.state.balance === kept.state.balance,
        ),
      ),
  },
  sometimes: {
    /** Only the saga withdraws: no caller can. */
    SomethingWasWithdrawn: (safe) =>
      safe.Coffer.some((coffer) => coffer.events.some((event) => event._tag === "Withdrawn")),
  },
}) {}

export class EmptiedApi extends Domain.Api("EmptiedApi", {
  model: Emptied,
  commands: ["Open", "Deposit"],
}) {}
