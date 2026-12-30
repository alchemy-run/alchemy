# Verifying a model: the refinement loop

A model is finished when every rule the business cares about is **proved**, or you have decided, knowingly, that one stays checked. Get there by a loop: verify, read what each rule says, change the model, verify again. Each report tells you the next change.

More: [Verifying a model](https://alchemy.run/domain/verifying-models).

## What you are verifying

A domain model is aggregates that decide commands and record events, with policies and sagas that react. Its **rules** are plain functions that must always return `true`:

- An aggregate's `invariants` (of one state) and `transitions` (of one step: `{ before, after, command, events }`).
- A model's `invariants` (whenever nothing is left to react), `eventually` (once nothing is scheduled either), `relations` (between two instances) and `sometimes` (what some sequence must reach).

Write a rule for each thing the business says can never happen, before you trust the handlers.

More: [Verifying a model: Say what a state must never be](https://alchemy.run/domain/verifying-models#say-what-a-state-must-never-be).

## How the verifier works

`Verify.model` does two things, in this order.

1. **It proves.** For each rule it takes *any* state the proved rules allow and *any* input the schemas allow, runs `decide` and `evolve` on them symbolically, and asks a solver (z3) whether the rule can be false afterwards. A rule no step can break is `proved`: true for every state, every input, any number of commands.
2. **It searches.** For what no proof settled, it sends real sequences of commands, with values it makes from the schemas and the handlers, and what reacts to them in every order. A sequence that breaks a rule makes it `broken`. A rule it could not break is `checked`.

The gap between the two is the whole loop. A proof starts from *any state the rules allow*, and most such states are never reached. So a true rule can fail its proof from a state that never happens. The fix is almost always **one more invariant** that rules that state out. You are teaching the verifier what the model already guarantees.

More: [Verifying a model: What a proof covers](https://alchemy.run/domain/verifying-models#what-a-proof-covers).

## Run it and read it as data

Use `Verify.report` while you iterate, and `Verify.model` in the committed test. `Verify.report` never fails on a rule: it returns the report.

```ts
import * as Verify from "@alchemy.run/domain/Verify";

const report = yield* Verify.report(Bank, {
  apis: [CustomerApi, SupportApi],
  externals: [FraudCheck, Payments],
  contexts: [CurrentActor],
});
console.log(Verify.render(report)); // the text
for (const rule of report.rules) {
  // rule.standing: "proved" | "checked" | "broken" | "reached" | "unreached" | "skipped"
  // rule.inferred: rules nobody declared that the proof needs, as source
  // rule.why:      { reason, by, way, state, input, reached, seen, tried, at, fixes }
  // rule.trace:    the commands that break or reach it
}
```

Read `rule.why.reason` and `rule.why.fixes`, not the prose. Run under Node (vitest), with `Effect.provide(NodeServices.layer)`.

More: [Verifying a model: Read the report as data](https://alchemy.run/domain/verifying-models#read-the-report-as-data).

## The loop

Repeat until nothing below applies. Change one thing, then verify again: one fix often settles several rules.

1. **`broken`**: a real bug or a wrong rule. Fix it first; nothing else matters while a rule breaks.
2. **`report.unread` / `report.notRun` is not empty**: code the engine did not run. The report says nothing about that code, so fix this before trusting anything.
3. **`proved` with `inferred`**: pin the proof by declaring the rule.
4. **`checked` with `why`**: act on `why.reason`.
5. **`unreached`**: a `sometimes` rule nothing reaches.
6. **Everything `proved`, nothing inferred**: lock it in with `require: { proved: "all" }`.

Do not stop at "the test passes". A model whose rules are all `checked` passes, and has proved nothing.

More: [Verifying a model: Refine the model from its report](https://alchemy.run/domain/verifying-models#refine-the-model-from-its-report).

## `broken`: fix the model, or the rule

```text
  ✗ Tickets.OneTicketPerSeat: broken by
      BookSeat {"_tag":"BookSeat","id":"seat-1"}
        ↳ Issue
        ↳ Issue, handling its event again
      ▸ which leaves
          Seat seat-1: {"booked":true}
          Ticket ticket-1: {"seat":"seat-1"}
          Ticket ticket-2: {"seat":"seat-1"}
        Tickets.OneTicketPerSeat is false of that (Tickets.model.ts:77)
        to fix it: Issue can be given one event twice: have what it sends the second time be refused, or come to the same
        or: if the business allows this, Tickets.OneTicketPerSeat says too much: change it (Tickets.model.ts:77)
```

`rule.trace` is the shortest sequence that breaks it, with what reacted (`↳`). `rule.why` says the rest: `after` is what was left, `state` what the last command found, `by` which command it was, `rule` where the rule is written, and `fixes` where to change it. Start at `why.fixes[0]`: `refuse` names the `decide` to change, `react` the reaction, and `settle` says a step is missing. `relax` is the other choice, and only the business can make it.

Decide which is wrong. If the sequence is something the business forbids, fix `decide` (refuse it) or the policy (make it idempotent). If the business allows it, the rule said too much: fix the rule, and tell the user you changed what the model promises. Never weaken a rule just to get a pass.

A line names what a reaction did: `↳ Admission reads Room` is a read, and anything can land before its next `↳ Admission`. When two of one policy's reactions interleave, give the policy a `key`: it handles one key's events one at a time. A key does not order two policies, or two sagas, so a rule that must hold whoever sends the command belongs in the aggregate. `⇄ Sign hears of Closed before Raised` is a view given two instances' events in the other order: fold each source into its own field.

More: [Verifying a model: Two things happen at once](https://alchemy.run/domain/verifying-models#two-things-happen-at-once).

More: [Verifying a model: Fix what breaks](https://alchemy.run/domain/verifying-models#fix-what-breaks).

## `proved` with `inferred`: declare it

```text
  ✓ Wallet.NeverOverdrawn: proved, assuming 1 inferred rule
      ▸ inferred  HeldIsNotAboveBalance: (wallet) => wallet.held <= wallet.balance
        without it, Spend, where it records Spent, breaks the rule from balance = 0, held = 1, by id = "", amount = 1
        declare it under Wallet's invariants to pin the proof
```

The proof leaned on a rule nobody wrote. `rule.inferred[]` gives `{ aggregate, name, rule, from, without }`.

- `from: "guess"` or `"kind"`: paste `rule` under `aggregate`'s `invariants` as written. Rename the key to what it means in the domain (`HoldsAreCovered`); `without` shows the state it exists to exclude, which tells you the name.
- `from: "solver"`: the text is the solver's own wording, such as `at !== 5 && at !== 3 && at !== 1`, and changes between solver versions. Do not paste it. Work out the rule it is a clumsy form of (`at % 2 === 0`) and declare that. If `▸ solver found` is still there on the next run, your rule was true but too weak: strengthen it.
- No `rule` text: the rule could not be written out. Use `without.state` as the state to exclude, as for `not-inductive` below.

After declaring, the next report shows the rule `proved, of every state and every input`, and your new rule proved beside it. If your new rule shows up `broken`, it was wrong: read its trace.

More: [Verifying a model: Pin a proof that rests on an inferred rule](https://alchemy.run/domain/verifying-models#pin-a-proof-that-rests-on-an-inferred-rule), [Refine a rule the solver found](https://alchemy.run/domain/verifying-models#refine-a-rule-the-solver-found).

## `checked`, `not-inductive`: is the state reached?

```text
  ✓ Clock.NeverSeven: checked, not proved: one step does not keep it
      ▸ fails from  count = 5, by Tick with id = "", where it records Ticked
        that state is not reached: the search reached every model its values make (128), and it is none of them
        in the search, count was 0, 2, 4, 6, 8, 10, 12, 14, 16, 18, 20
        no inferred rule rules it out: these hold, and allow it: (clock) => clock.count >= 0
        to prove it: declare a rule of Clock that rules that state out
```

One step (`why.by`, taking the branch in `why.way`) breaks the rule starting from `why.state` with `why.input`. What you do turns on `why.reached`:

- **`reached: false`**: the search reached every model its values make, and this state is not among them. The rule holds; a second invariant is missing. Compare `why.state` (`count = 5`) with `why.seen` (`0, 2, 4, …`): what is true of every value seen and false of the failing state is the rule to declare (`count % 2 === 0`). `why.tried` lists what already holds and does not exclude it, so do not declare those.
- **`reached` absent** (the search stopped at `depth` or `limit`): unknown. Do not invent an invariant yet. If `why.seen` gives an obvious reason the state is impossible, declare it. Otherwise search further (leave `depth` out, raise `limit`): the rule may simply be false further out, and the search will then report it `broken`.
- **`reached: true`**: the state happens (`why.reachedBy` gets there), and the rule survived only because the search did not send the input that breaks it. Treat it as a likely bug: do the `try` fix, and send `why.input` from that state in a story. No true rule excludes a state that is reached, so do not declare one.

For a rule of the model (`kind` `invariant`, `eventually`, `relation`), the state is one instance among many and `reached` is not given. Declare what carries it on the aggregates it reads, or widen the search with `values`.

More: [Verifying a model: Rule out a state that is never reached](https://alchemy.run/domain/verifying-models#rule-out-a-state-that-is-never-reached), [Find out whether a state is reached](https://alchemy.run/domain/verifying-models#find-out-whether-a-state-is-reached).

## `checked`, the other reasons

- **`unbounded-whole-number`** (only with `strict: true`): a command takes a whole number with no most, so sums can pass `Number.MAX_SAFE_INTEGER`, where `n + 1 === n`. Apply the `bound` fix: add `check` to `field` of `command` (`Schema.Int.check(Schema.isLessThanOrEqualTo(4294967296))`), or refuse in `decide` what would pass a limit. Without `strict`, such a rule is `proved` with `given: "exact-numbers"`: it holds while whole numbers stay below 2^53, and the same bound drops the condition.
- **`order-matters`**: what a view holds goes by which of two instances' events it is given first, and a platform says nothing of that order. Fold each instance into a field or a key of its own.
- **`not-run`** (the rule stands `skipped`): the engine could not run the rule itself. Rewrite the line at `why.at`.
- **`not-followed`**: the proof does not follow the code at `why.at` (`file`, `line`, `code`). The `rewrite` fix says what to write. Common ones: `/` (multiply the other side), a loop over a list from the state whose turns read what earlier turns did (one that adds up, sets a flag, pushes or returns is followed). If the rule needs that code, accept `checked` and say so.
- **`starts-false`**: the rule is false of `initial`. Fix `initial`, or guard the rule by kind (`state._tag !== "Open" || …`).
- **`schema-not-kept`**: a command can leave a state its schema refuses. Refuse that input in `decide`, or bound the command's field.
- **`solver-gave-up`**: no answer in time. Split the rule, remove multiplication of two unknowns, or accept `checked`.

More: [Verifying a model: Give a whole number a most](https://alchemy.run/domain/verifying-models#give-a-whole-number-a-most), [Write code a proof follows](https://alchemy.run/domain/verifying-models#write-code-a-proof-follows).

## `unreached`: a `sometimes` rule nothing makes true

```text
  – Bells.ABellIsRungFiveHundredTimes: not reached
      the search reached every model its values make (9), and none makes it
      tried Ring with id = "bell-1" | "bell-2", times = 1 | 1000
```

`why.sent` is every command sent with the values tried. If the value the rule needs is missing, name it: `values: { times: [500] }`, or `examples` on the schema. If `why.searched.complete` is false, search further. If no value could make it, you have found a command the model always refuses: that is a bug in `decide`, or the rule is wrong.

More: [Verifying a model: Reach what the model says can happen](https://alchemy.run/domain/verifying-models#reach-what-the-model-says-can-happen).

## Code that did not run

```text
It did not run
  - Letter.aggregate.ts:12: the operator **
      instead: multiply it out, a * a
```

`report.notRun[]` is `{ file, line, code, kind, instead }`. `kind` says whose fault it is. `throws`: the real code throws there too, so fix the model. `unsupported`: the code may be right, and `instead` is how to write it so the engine runs it. `left-out`: pass `Verify` what `instead` names. This fails `Verify.model`, because nothing is known about code that was not run. Never route around it by deleting the rule that reaches it.

More: [Verifying a model: Write handlers the prover can read](https://alchemy.run/domain/verifying-models#write-handlers-the-prover-can-read).

## When you are done

Lock the result in, so a later change that loses a proof fails the test:

```ts
Verify.model(Bank, {
  apis: [CustomerApi, SupportApi],
  require: { proved: "all" },
  lock: "./Bank.lock.json",
});
```

Then read `Assumed` at the bottom of the report once, and tell the user anything there they might not expect. Report honestly: which rules are proved, which you left checked and why, and every invariant you added that the user did not ask for.

Rules for the loop:

- Add an invariant only when it is true of the business, not merely convenient for the proof. An invariant is a promise the model now makes.
- Never delete or weaken a rule, set `UPDATE_VERIFY_LOCK=1`, or pass `proofs: false` to get a pass.
- Prefer the smallest change: one invariant, one bound, one rewritten line. Then verify again.
- If two rounds on the same rule change nothing, stop and show the user the `why` for it.

More: [Verifying a model: Keep a rule proved](https://alchemy.run/domain/verifying-models#keep-a-rule-proved).
