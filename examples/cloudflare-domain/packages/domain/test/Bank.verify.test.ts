import { Story } from "@alchemy.run/domain/Story";
import * as Verify from "@alchemy.run/domain/Verify";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { Account } from "../src/Account/Account.aggregate.ts";
import { Bank, BankHandlers } from "../src/Bank.model.ts";
import { CurrentActor } from "../src/CurrentActor.context.ts";
import { CustomerApi } from "../src/CustomerApi.api.ts";
import { FraudCheck } from "../src/Fraud/FraudCheck.external.ts";
import { MemoryLedgerStore } from "../src/Ledger/LedgerStore.ts";
import { Payments } from "../src/Settlement/Payments.external.ts";
import { SupportApi } from "../src/SupportApi.api.ts";

// The same runner the bank's stories use: each sequence the explorer finds is run with it.
const story = Story.make(Bank, {
  layer: BankHandlers.pipe(Layer.provide(MemoryLedgerStore)),
  stub: [FraudCheck, Payments],
});

it.effect(
  "the bank keeps its promises",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.model(Bank, {
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        contexts: [CurrentActor],
        // The bank's rewrites are steps of the saga that erases a customer: no operator runs
        // one by itself. Run alone, releasing a name breaks what the customers and the
        // usernames say of each other, which `Bank.native.test.ts` shows.
        rewrites: false,
        // Each rule as it is written is kept in this file: one taken out, or made to say less, fails.
        lock: "./Bank.lock.json",
        // These have to stay proved: one that slips to checked fails this.
        require: {
          proved: [
            "Account.NeverOverdrawn",
            "Account.WithinDailyLimit",
            "Account.AClosedAccountStaysClosed",
            "Account.NoMoneyLeavesAFrozenAccount",
            "Account.MoneyLeavesOnlyByWithdrawalOrTransfer",
            "Account.OnlyAnAgentChangesTheOwner",
            "UsernameClaim.AClaimedNameStaysWithItsHolder",
            "Bank.AClaimedNameBelongsToItsCustomer",
            "Bank.ARegisteredCustomerHoldsTheirName",
            "Bank.TransfersLoseNoMoney",
            "Bank.NoTransferLeftPending",
            "Bank.EveryTransferEnds",
          ],
        },
      });
      const standing = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      expect(standing).toEqual({
        // No state and no input break these: a solver decides each, with no values named.
        "Bank.TransfersLoseNoMoney": "proved",
        "Bank.NoTransferLeftPending": "proved",
        "Bank.LedgerIsGivenEveryDeposit": "proved",
        "Bank.EveryTransferEnds": "proved",
        "Bank.AClaimedNameBelongsToItsCustomer": "proved",
        "Bank.ARegisteredCustomerHoldsTheirName": "proved",
        "UsernameClaim.AClaimedNameStaysWithItsHolder": "proved",
        "ContactDetails.AnAddressIsSealedForItsCustomer": "proved",
        "Account.NeverOverdrawn": "proved",
        "Account.WithinDailyLimit": "proved",
        "Account.AClosedAccountStaysClosed": "proved",
        "Account.NoMoneyLeavesAFrozenAccount": "proved",
        "Account.MoneyLeavesOnlyByWithdrawalOrTransfer": "proved",
        "Account.OnlyAnAgentChangesTheOwner": "proved",
        "Registration.TheNameGoesToWhoRegistered": "proved",
        "Registration.OnlyAFreeNameIsClaimed": "proved",
        // What the bank must be able to do: the one thing searched for, with values the
        // engine made. A customer registers, the bank opens their account, and they pay in.
        "Bank.AnAccountHoldsMoney": "reached",
      });
      expect(report.undone).toEqual([]);
      expect(Verify.render(report)).toContain("Searched for the rest: every order of any number");
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

it.effect(
  "what a search finds of the bank runs on the real bank",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.replay(Bank, {
        apis: [CustomerApi, SupportApi],
        story,
      });
      const standing = Object.fromEntries(report.rules.map((rule) => [rule.name, rule.standing]));
      expect(standing).toEqual({
        // No state and no input break these: a solver decides each.
        "Account.NeverOverdrawn": "proved",
        "Account.WithinDailyLimit": "proved",
        "Account.AClosedAccountStaysClosed": "proved",
        "Account.NoMoneyLeavesAFrozenAccount": "proved",
        "Account.MoneyLeavesOnlyByWithdrawalOrTransfer": "proved",
        "Account.OnlyAnAgentChangesTheOwner": "proved",
        // Registering is a decision across a customer and a username: its rules are proved too.
        "UsernameClaim.AClaimedNameStaysWithItsHolder": "proved",
        "ContactDetails.AnAddressIsSealedForItsCustomer": "proved",
        "RegisterCustomer.TheNameGoesToWhoRegistered": "proved",
        "RegisterCustomer.OnlyAFreeNameIsClaimed": "proved",
        // This is about several instances: no sequence of two commands breaks it.
        "Bank.TransfersLoseNoMoney": "checked",
        // No command keeps this by itself: a transfer is requested, and the saga ends it. One
        // transfer among accounts in any state their rules allow is searched for it, with a
        // caller's commands landing between the saga's steps as they can. That search does
        // not run out of new states inside its budget, so the rule is checked and not proved.
        "Bank.NoTransferLeftPending": "checked",
        // What the Ledger projection is given, against what the accounts recorded: every
        // command keeps the two counts level, and the rewrite leaves a deposit a deposit.
        "Bank.LedgerIsGivenEveryDeposit": "proved",
        "Bank.AClaimedNameBelongsToItsCustomer": "proved",
        "Bank.ARegisteredCustomerHoldsTheirName": "proved",
        "Bank.EveryTransferEnds": "checked",
        // What the bank must be able to do: a sequence of commands gets there.
        "Bank.AnAccountHoldsMoney": "reached",
      });
      // The proofs are of what the prover read: the real code did the same on every path compared.
      expect(report.explored.agreement.compared).toBeGreaterThan(50);
      expect(report.explored.disagreements).toEqual([]);
      // Every sequence found ran on the real bank, with its policies, saga, views and
      // projections, and so did the walks of commands picked at random.
      // Its rewrites are part of what it promises: each is proved to break no rule of its aggregate.
      expect(
        Object.fromEntries(report.changes.map((change) => [change.name, change.standing])),
      ).toEqual({ ForgetOwner: "proved", ReleaseUsername: "proved", DeleteCustomer: "proved" });
      expect(report.runs.length - report.walked).toBeGreaterThan(20);
      expect(report.walked).toBeGreaterThan(50);
      expect(report.explored.projections).toEqual(["Ledger"]);
      expect(report.explored.decisions).toEqual(["RegisterCustomer"]);
      expect(report.undone).toEqual([]);
      // Everything the sequences were run without is named, with why.
      const aside = report.explored.aside.map((left) => `${left.kind} ${left.name}`);
      expect(aside).toContain("stream AccountCard");
      expect(aside).toContain("query AccountLedger");
      expect(aside).toContain("view AccountSummary");
      expect(aside).toContain("projection AccountCards");
      expect(Verify.render(report)).toContain("stream AccountCard: what a stream gives");
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

it.effect(
  "what the engine says of the bank is what the real bank does",
  () =>
    Effect.gen(function* () {
      // The same verification, held against the bank as it runs: what the engine reaches
      // is sent to the real bank, and the real bank is run at random with what it sent.
      const report = yield* Verify.report(Bank, {
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        contexts: [CurrentActor],
        rewrites: false,
        real: { layer: BankHandlers.pipe(Layer.provide(MemoryLedgerStore)) },
      });
      // A customer ends up with money in an account, in the real bank too.
      expect(report.rules.find((rule) => rule.name === "Bank.AnAccountHoldsMoney")?.real).toEqual({
        outcome: "confirmed",
      });
      // Forty runs at random, with the fraud check and the payments answering what the
      // engine tried of them: no run breaks a rule, and none ends badly.
      expect(report.walked).toMatchObject({ runs: 40, broke: [], failures: [] });
      expect(report.walked!.sent).toBeGreaterThan(100);
      expect(report.undone).toEqual([]);
    }).pipe(Effect.provide(NodeServices.layer)),
  300_000,
);

it.effect(
  "an account keeps its rules",
  () =>
    Verify.aggregate(Account, { lock: "./Bank.lock.json" }).pipe(
      Effect.provide(NodeServices.layer),
    ),
  120_000,
);

it.effect(
  "what two commands come to at the bank",
  () =>
    Effect.gen(function* () {
      const report = yield* Verify.report(Bank, {
        apis: [CustomerApi, SupportApi],
        externals: [FraudCheck, Payments],
        contexts: [CurrentActor],
        rewrites: false,
        reach: true,
      });
      const reached = report.reached!;
      expect(reached.complete).toBe(true);
      const steps = (command: string, tag: string) =>
        reached.outcomes.find((one) => one.command === command && one.tag === tag)?.steps;
      // Registering opens the main account, and a second command pays into it.
      expect(steps("DepositMoney", "MoneyDeposited")).toHaveLength(3);
      // Money has to be paid in before any is taken out: that is three commands.
      expect(steps("WithdrawMoney", "MoneyWithdrawn")).toBeUndefined();
      expect(reached.dead).toContain("WithdrawMoney");
    }).pipe(Effect.provide(NodeServices.layer)),
  120_000,
);
