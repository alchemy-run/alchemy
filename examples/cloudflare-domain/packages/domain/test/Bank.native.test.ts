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
        // A row for each deposit, whatever else lands: proved of every command, decision and rewrite.
        ["LedgerIsGivenEveryDeposit", "invariant", "proved"],
        ["EveryTransferEnds", "eventually", "checked"],
        ["AnAccountHoldsMoney", "sometimes", "reached"],
        // Everything an aggregate, a decision or a relation of the bank declares is proved,
        // of every state, every command and every caller: its commands, its decision and
        // its rewrites are each run as a writer.
        ["AClaimedNameBelongsToItsCustomer", "relation", "proved"],
        // Proved of every command and decision, and broken by a rewrite run by itself: see below.
        ["ARegisteredCustomerHoldsTheirName", "relation", "broken"],
        ["UsernameClaim.AClaimedNameStaysWithItsHolder", "transition", "proved"],
        ["ContactDetails.AnAddressIsSealedForItsCustomer", "transition", "proved"],
        ["Account.NeverOverdrawn", "aggregate", "proved"],
        ["Account.WithinDailyLimit", "aggregate", "proved"],
        ["Account.AClosedAccountStaysClosed", "transition", "proved"],
        ["Account.MoneyLeavesOnlyByWithdrawalOrTransfer", "transition", "proved"],
        ["Account.OnlyAnAgentChangesTheOwner", "transition", "proved"],
        ["Registration.TheNameGoesToWhoRegistered", "transition", "proved"],
        ["Registration.OnlyAFreeNameIsClaimed", "transition", "proved"],
      ]);
      // A name released while its customer is still registered goes to whoever asks next: the
      // first customer is registered under a name that is now someone else's. The bank only
      // releases a name from the saga that also deletes the customer, and a search runs each
      // rewrite as an operator could, by itself.
      const held = report.rules.find((rule) => rule.name === "ARegisteredCustomerHoldsTheirName")!;
      expect((held.trace ?? []).map((step) => step.trim().split(" ")[0])).toEqual([
        "RegisterCustomer",
        "⟲",
        "RegisterCustomer",
      ]);
      expect(held.trace?.[1]).toContain("ReleaseUsername");
      // With its rewrites left to the saga that runs them together, the relation stands proved.
      const together = yield* Native.check(Bank, {
        source: new URL("../src/Bank.model.ts", import.meta.url),
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        requestContexts: [CurrentActor],
        depth: 3,
        scope,
        contexts,
        rewrites: false,
      });
      expect(
        together.rules.find((rule) => rule.name === "ARegisteredCustomerHoldsTheirName")?.standing,
      ).toBe("proved");
      // Every view and projection is folded, routed ones and those that read a view too. What
      // it does not run it says: the saga that rewrites what the customer recorded.
      expect(report.unread).toEqual([
        "EraseCustomer is left out: yield* Domain.Vault, which the engine has no model for",
        "what rewrites and compacts Customer is not run in a search: a view or a projection is built from its events",
        "what rewrites and compacts Account is not run in a search: a view or a projection is built from its events",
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
