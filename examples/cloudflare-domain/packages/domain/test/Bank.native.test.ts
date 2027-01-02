import * as Native from "@alchemy.run/domain/Native";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { Bank } from "../src/Bank.model.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { CustomerApi } from "../src/CustomerApi.api.ts";
import { FraudCheck } from "../src/Fraud/FraudCheck.external.ts";
import { Payments } from "../src/Settlement/Payments.external.ts";
import { SupportApi } from "../src/SupportApi.api.ts";
import { Careless } from "./fixtures/Careless.model.ts";

// The bank on the native engine in `crates/symbolic`: it reads these files itself, and
// reaches every model a few commands leave, with a caller's command landing anywhere among
// the commands a policy or the transfer saga sends.

/** One transfer between the main accounts the bank opens for two customers. */
const scope = {
  ids: ["a", "b"],
  numbers: [1, 2000],
  fields: {
    transferId: ["t"],
    accountId: ["a-main", "b-main"],
    from: ["a-main", "b-main"],
    to: ["a-main", "b-main"],
    customerId: ["a", "b"],
    username: ["u"],
    name: ["n"],
    owner: ["n"],
    reason: ["r"],
    settlementId: ["s"],
  },
};

const contexts = [
  [CurrentActor, { _tag: "Customer", customerId: "a" }, { _tag: "Agent", agentId: "a" }],
] as const;

it.effect(
  "the bank keeps its rules through every order of four commands and what reacts to them",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Bank, {
        source: new URL("../src/Bank.model.ts", import.meta.url),
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        depth: 4,
        scope,
        contexts,
        // Rewrites are searched below, a command shorter: each can be run on every instance
        // at every point, and every view is built again after it.
        rewrites: false,
      });
      expect(report.complete).toBe(true);
      expect(report.states).toBeGreaterThan(10_000);
      expect(report.rules.map((rule) => [rule.name, rule.kind, rule.standing])).toEqual([
        // What the accounts were debited is what they were credited, refunded or left
        // stranded: proved of everything one transfer's saga sends, wherever each command
        // lands, through what undoes its debit and what it records at its end.
        ["TransfersLoseNoMoney", "invariant", "proved"],
        // The saga waits while a transfer awaits approval, goes on when it is approved, and
        // completes it or fails it: proved of every kind of state a transfer can be in.
        ["NoTransferLeftPending", "invariant", "proved"],
        // A row for each deposit, whatever else lands: proved of every command, decision and rewrite.
        ["LedgerIsGivenEveryDeposit", "invariant", "proved"],
        // And one nobody approves is expired by the command its deadline schedules.
        ["EveryTransferEnds", "eventually", "proved"],
        ["AnAccountHoldsMoney", "sometimes", "reached"],
        // Everything an aggregate, a decision or a relation of the bank declares is proved,
        // of every state, every command and every caller: its commands, its decision and
        // its rewrites are each run as a writer.
        ["AClaimedNameBelongsToItsCustomer", "relation", "proved"],
        // Proved of every command and decision, and broken by a rewrite run by itself: see below.
        ["ARegisteredCustomerHoldsTheirName", "relation", "proved"],
        ["UsernameClaim.AClaimedNameStaysWithItsHolder", "transition", "proved"],
        ["ContactDetails.AnAddressIsSealedForItsCustomer", "transition", "proved"],
        ["Account.NeverOverdrawn", "aggregate", "proved"],
        ["Account.WithinDailyLimit", "aggregate", "proved"],
        ["Account.AClosedAccountStaysClosed", "transition", "proved"],
        ["Account.NoMoneyLeavesAFrozenAccount", "transition", "proved"],
        ["Account.MoneyLeavesOnlyByWithdrawalOrTransfer", "transition", "proved"],
        ["Account.OnlyAnAgentChangesTheOwner", "transition", "proved"],
        ["Registration.TheNameGoesToWhoRegistered", "transition", "proved"],
        ["Registration.OnlyAFreeNameIsClaimed", "transition", "proved"],
      ]);
      // Nothing was left unrun: what an operator runs was left out on purpose.
      expect(report.unread ?? []).toEqual([]);
      expect(report.left).toEqual([
        "EraseCustomer is not started: nothing in the model starts it, and what an operator runs is left out",
      ]);
      // What an operator runs, a command shorter. Each rewrite by itself, on every customer,
      // account and claim, with every view and projection built again from what was left;
      // and the saga that erases a customer, started for each, with callers' commands
      // landing between its steps.
      const rewritten = yield* Native.check(Bank, {
        source: new URL("../src/Bank.model.ts", import.meta.url),
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        depth: 3,
        // A little over a million models, where the most a search reaches by itself is one.
        limit: 2_000_000,
        scope,
        contexts,
      });
      expect(rewritten.complete).toBe(true);
      // Nothing is left out: the saga reads the customer and the accounts they opened, shreds their
      // key, and runs its three rewrites.
      expect(rewritten.unread ?? []).toEqual([]);
      expect(
        rewritten.rules.filter((rule) => rule.standing === "broken").map((rule) => rule.name),
      ).toEqual(["ARegisteredCustomerHoldsTheirName"]);
      // A name released while its customer is still registered goes to whoever asks next: the
      // first customer is registered under a name that is now someone else's. The bank only
      // releases a name from the saga that erases the customer, which deletes the customer
      // first: run on its own steps, the saga breaks nothing.
      // A relation is proved of what an operator runs too, where a search runs it: neither
      // of the bank's is kept by its rewrites, and the other is not found broken this far.
      expect(
        rewritten.rules
          .filter((rule) => rule.kind === "relation")
          .map((rule) => [rule.name, rule.standing]),
      ).toEqual([
        ["AClaimedNameBelongsToItsCustomer", "checked"],
        ["ARegisteredCustomerHoldsTheirName", "broken"],
      ]);
      const held = rewritten.rules.find(
        (rule) => rule.name === "ARegisteredCustomerHoldsTheirName",
      )!;
      expect((held.trace ?? []).map((step) => step.trim().split(" ")[0])).toEqual([
        "RegisterCustomer",
        "⟲",
        "RegisterCustomer",
      ]);
      expect(held.trace?.[1]).toContain("ReleaseUsername");
    }),
  120_000,
);

it.effect(
  "a bank that forgets what its saga does is broken, by the sequences the saga takes",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Careless, {
        source: new URL("./fixtures/Careless.model.ts", import.meta.url),
        apis: [CustomerApi],
        depth: 3,
        scope,
        contexts,
      });
      const rules = Object.fromEntries(report.rules.map((rule) => [rule.name, rule]));
      const commands = (name: string) =>
        (rules[name]!.trace ?? []).map((step) => step.trim().split(" {")[0]);
      // One command: a transfer from an account nobody opened fails. The saga's debit is
      // refused, and what it registered to run at its end records the failure.
      expect(rules.NoTransferFails).toMatchObject({ standing: "broken" });
      expect(commands("NoTransferFails")[0]).toBe("RequestTransfer");
      expect(commands("NoTransferFails")).toContain("↳ ExecuteTransfer");
      // A customer registers, a policy opens their main account, and they deposit too much.
      expect(rules.HoldsAtMostTenDollars).toMatchObject({ standing: "broken" });
      expect(commands("HoldsAtMostTenDollars")).toEqual([
        "RegisterCustomer",
        "↳ MainAccountProvisioning",
        "DepositMoney",
      ]);
      // A debit whose credit is refused is given back: debited, and never credited.
      expect(rules.EveryDebitIsCredited).toMatchObject({ standing: "broken" });
    }),
  120_000,
);

it.effect(
  "the bank is checked with no scope: the engine makes the values, and searches for what no proof settles",
  () =>
    Effect.gen(function* () {
      const options = {
        source: new URL("../src/Bank.model.ts", import.meta.url),
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        contexts: [CurrentActor],
      };
      const standing = (report: Native.Report) =>
        Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      // What an operator runs left out, everything is proved but what the model says can
      // happen, and that is reached: an account is one the bank opens, under an id made of
      // the customer's, which the engine finds by running the policy.
      const kept = yield* Native.check(Bank, { ...options, rewrites: false });
      expect(kept.complete).toBe(true);
      expect(Object.entries(standing(kept)).filter(([, at]) => at !== "proved")).toEqual([
        ["AnAccountHoldsMoney", "reached"],
      ]);
      expect(
        (kept.rules.find((rule) => rule.name === "AnAccountHoldsMoney")?.trace ?? []).map(
          (step) => step.trim().split(" ")[0],
        ),
      ).toEqual(["RegisterCustomer", "↳", "DepositMoney"]);
      // With what an operator runs, neither relation is proved, and the search for each
      // sends only what writes the customers and the claims: three steps break each.
      const run = yield* Native.check(Bank, options);
      expect(Object.entries(standing(run)).filter(([, at]) => at !== "proved")).toEqual([
        ["AnAccountHoldsMoney", "reached"],
        ["AClaimedNameBelongsToItsCustomer", "broken"],
        ["ARegisteredCustomerHoldsTheirName", "broken"],
      ]);
      const steps = (name: string) =>
        (run.rules.find((rule) => rule.name === name)?.trace ?? []).map((step) =>
          step.trim().split(" ").slice(0, 2).join(" "),
        );
      expect(steps("ARegisteredCustomerHoldsTheirName")).toEqual([
        'RegisterCustomer {"_tag":"RegisterCustomer","customerId":"customer-1","name":"name-1","username":"usernameclaim-1"}',
        "⟲ ReleaseUsername",
        'RegisterCustomer {"_tag":"RegisterCustomer","customerId":"customer-2","name":"name-1","username":"usernameclaim-1"}',
      ]);
      expect(steps("AClaimedNameBelongsToItsCustomer").map((step) => step.split(" ")[0])).toEqual([
        "RegisterCustomer",
        "⟲",
        "RegisterCustomer",
      ]);
    }),
  120_000,
);
