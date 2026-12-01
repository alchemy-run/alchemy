import * as AI from "@alchemy.run/ai";
import * as Domain from "@alchemy.run/domain";
import * as Ontology from "@alchemy.run/ontology";
import { mention } from "@alchemy.run/ontology/Mention";
import { describe, expect, it } from "@alchemy.run/test";
import { RuntimeContext } from "alchemy/RuntimeContext";
import { LanguageModel } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { recording } from "../AI/fixtures/recording.ts";
import {
  Account,
  account,
  Balance,
  customer,
  Customer,
  CustomerId,
  HeldBy,
  Overdrawn,
  terms,
} from "./bank.ts";

/** Who a session acts for: a customer, or nobody in particular (support). */
class Caller extends Domain.RequestContext<Caller>()(
  "OntologyTest/Caller",
  Schema.NullOr(CustomerId),
) {}

/** A customer reads what they hold, and themselves; support reads anything. */
class Bank extends Ontology.Graph("Bank", {
  ...terms,
  readable: [
    Ontology.readable(
      Account,
      Effect.gen(function* () {
        const caller = yield* Caller;
        return caller === null ? Ontology.toClass(Account) : Ontology.value(HeldBy, caller);
      }),
    ),
    Ontology.readable(
      Customer,
      Effect.gen(function* () {
        const caller = yield* Caller;
        return caller === null ? Ontology.toClass(Customer) : Ontology.oneOf(caller);
      }),
    ),
  ],
}) {}

class Smart extends AI.Model<Smart>()("smart") {}

class Assistant extends (AI.Process<Assistant>()("Assistant", {
  description: "Help one customer with their accounts.",
})`
  Find the customer's overdrawn accounts with ${mention(Bank, Overdrawn, HeldBy)}.
`) {}

const sam = customer("sam");
const kim = customer("kim");

const run = <A, E, R>(effect: (harness: ReturnType<typeof recording>) => Effect.Effect<A, E, R>) =>
  Effect.suspend(() => {
    const harness = recording();
    return Effect.gen(function* () {
      const store = yield* Bank.Store;
      yield* store.assert(HeldBy, account("a-1"), sam);
      yield* store.assert(HeldBy, account("a-2"), sam);
      yield* store.assert(HeldBy, account("a-4"), kim);
      yield* store.assert(Balance, account("a-2"), -20);
      yield* store.assert(Balance, account("a-4"), -5);
      return yield* effect(harness);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          harness.layer,
          AI.DefaultModel(Smart),
          Ontology.MemoryStore(Bank),
          RuntimeContext.phantom,
        ).pipe(
          Layer.provideMerge(
            Smart.layer(Layer.succeed(LanguageModel.LanguageModel, undefined as never)),
          ),
        ),
      ),
    ) as Effect.Effect<A, E>;
  });

describe("Ontology: terms a process mentions", { tags: ["unit", "local"] }, () => {
  it.effect("gives a process each term's reads, and tells the model what the term means", () =>
    run((harness) =>
      Effect.gen(function* () {
        const assistant = yield* Assistant;
        yield* assistant.start("sam", { as: Caller.context(sam) });
        yield* assistant.get("sam").send("What is overdrawn?");
        const session = harness.sessions.get("Assistant/sam")!;
        expect(session.tools).toEqual([
          "Bank_Overdrawn_members",
          "Bank_Overdrawn_has",
          "Bank_HeldBy_values",
          "Bank_HeldBy_subjects",
        ]);
        expect(session.instructions).toBe(
          "Find the customer's overdrawn accounts with `Bank_Overdrawn_members`, `Bank_Overdrawn_has`, `Bank_HeldBy_values`, `Bank_HeldBy_subjects`.",
        );
      }),
    ),
  );

  it.effect("a tool reads as whoever the session was started as", () =>
    run((harness) =>
      Effect.gen(function* () {
        const assistant = yield* Assistant;
        yield* assistant.start("sam", { as: Caller.context(sam) });
        yield* assistant.start("support", { as: Caller.context(null) });

        const mine = yield* harness.call("Bank_Overdrawn_members", {}, "call-1", "Assistant/sam");
        expect(mine).toMatchObject({ isError: false, structured: { individuals: ["a-2"] } });

        const all = yield* harness.call(
          "Bank_Overdrawn_members",
          {},
          "call-2",
          "Assistant/support",
        );
        expect(all).toMatchObject({ isError: false, structured: { individuals: ["a-2", "a-4"] } });

        const held = yield* harness.call(
          "Bank_HeldBy_subjects",
          { value: "sam" },
          "call-3",
          "Assistant/sam",
        );
        expect(held).toMatchObject({ isError: false, structured: { subjects: ["a-1", "a-2"] } });
      }),
    ),
  );

  it.effect("what the session may not read comes back as the tool's failure", () =>
    run((harness) =>
      Effect.gen(function* () {
        const assistant = yield* Assistant;
        yield* assistant.start("sam", { as: Caller.context(sam) });
        const refused = yield* harness.call(
          "Bank_Overdrawn_has",
          { individual: "a-4" },
          "call-1",
          "Assistant/sam",
        );
        expect(refused).toMatchObject({
          isError: true,
          structured: { _tag: "NotReadable", kind: "Account" },
        });
      }),
    ),
  );
});
