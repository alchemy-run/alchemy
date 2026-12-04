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

// The bank on the native engine in `crates/formal-effect`: it reads these files itself, and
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

const contexts = {
  CurrentActor: [
    { _tag: "Customer", customerId: "a" },
    { _tag: "Agent", agentId: "a" },
  ],
};

it.effect(
  "the bank keeps its rules through every order of four commands and what reacts to them",
  () =>
    Effect.gen(function* () {
      const report = yield* Native.check(Bank, {
        source: new URL("../src/Bank.model.ts", import.meta.url),
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        requestContexts: [CurrentActor],
        depth: 4,
        scope,
        contexts,
      });
      expect(report.complete).toBe(true);
      expect(report.states).toBeGreaterThan(10_000);
      expect(report.rules.map((rule) => [rule.name, rule.kind, rule.standing])).toEqual([
        ["TransfersLoseNoMoney", "invariant", "checked"],
        ["NoTransferLeftPending", "invariant", "checked"],
        ["LedgerIsGivenEveryDeposit", "invariant", "checked"],
        ["EveryTransferEnds", "eventually", "checked"],
        // What the bank says can happen does, and its relations hold of every pair of instances.
        ["AnAccountHoldsMoney", "sometimes", "reached"],
        ["AClaimedNameBelongsToItsCustomer", "relation", "checked"],
        ["ARegisteredCustomerHoldsTheirName", "relation", "checked"],
        // What each aggregate and decision declares of itself, wherever one records.
        ["UsernameClaim.AClaimedNameStaysWithItsHolder", "transition", "checked"],
        // Proved, of every state, every command and every caller: nothing but its own
        // command records on ContactDetails, and its handler is run on any of each.
        ["ContactDetails.AnAddressIsSealedForItsCustomer", "transition", "proved"],
        ["Account.NeverOverdrawn", "aggregate", "checked"],
        ["Account.WithinDailyLimit", "aggregate", "checked"],
        ["Account.AClosedAccountStaysClosed", "transition", "checked"],
        ["Account.MoneyLeavesOnlyByWithdrawalOrTransfer", "transition", "checked"],
        ["Account.OnlyAnAgentChangesTheOwner", "transition", "checked"],
        ["Registration.TheNameGoesToWhoRegistered", "transition", "checked"],
        ["Registration.OnlyAFreeNameIsClaimed", "transition", "checked"],
      ]);
      // Every view and projection is folded, routed ones and those that read a view too. What
      // it does not run it says: the saga that rewrites what the customer recorded.
      expect(report.unread).toEqual([
        "EraseCustomer is left out: yield* Domain.Vault, which the engine has no model for",
      ]);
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
