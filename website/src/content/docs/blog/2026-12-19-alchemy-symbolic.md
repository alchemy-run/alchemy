---
title: Alchemy Symbolic
date: 2026-12-19T16:00:00Z
draft: true
excerpt: Alchemy Symbolic is a verifier for Domain models, written in Rust. It reads the TypeScript you already wrote, proves each rule of every state and every input, and searches for a counterexample to the rest. On 535 rules of generated models it proves 180 where the old verifier proved none, and verifies a model in 4.5 seconds where the old one took 26.
---

An [Alchemy Domain](/domain) model says what its business must never
do: an account is never overdrawn, a transfer loses no money, a
username belongs to one customer. Until now we checked those rules by
running every sequence of a few commands and looking. That finds bugs.
It does not say a rule holds.

**Alchemy Symbolic** does. It is a verifier written in Rust, in a new
package, `@alchemy.run/symbolic`, that `@alchemy.run/domain` installs
for you. It proves a rule of every state and every input, and where it
can't, it says why.

```ts
yield* Verify.model(Bank, {
  apis: [CustomerApi, SupportApi],
  externals: [FraudCheck, Payments],
  contexts: [CurrentActor],
});
```

```text
Bank: 16 rules

  ✓ Bank.TransfersLoseNoMoney: proved, of every state and every input
  ✓ Account.NeverOverdrawn: proved, of every state and every input
  ✗ Bank.ARegisteredCustomerHoldsTheirName: broken by
      RegisterCustomer {"customerId":"customer-1","name":"name-1","username":"usernameclaim-1"}
        ⟲ ReleaseUsername {} on usernameclaim-1
      RegisterCustomer {"customerId":"customer-2","name":"name-1","username":"usernameclaim-1"}
  … thirteen more, each proved or reached

Searched for the rest: every order of any number of commands and what reacts to them, 366,319 models, in 2.0s
```

There is no spec to write beside the code, no proof to write, and no
scope to pick. The rules are functions on your model, and the report
is about the handlers that run in production.

## Symbolic evaluation

A test runs a function on one input. Symbolic evaluation runs it on
all of them at once, by putting a symbol where the input goes.

```ts
const fee = (input: { amount: number }) =>
  input.amount > 100 ? 5 : 0;
```

Call it with `α`, a symbol that stands for every whole number. Nothing
says which way `α > 100` goes, so the evaluator goes both ways and
remembers what each way requires:

```text
path 1   α > 100    gives 5
path 2   α <= 100   gives 0
```

Each path is a formula. A solver, [Z3](https://github.com/Z3Prover/z3),
answers questions about formulas without trying values. Is the fee
always less than the amount?

```text
path 1   can 5 >= α while α > 100 ?    no: proved
path 2   can 0 >= α while α <= 100 ?   yes: α = 0
```

The second answer is a counterexample, and it is one the solver
found, not one a test happened to pick.

## Proving a rule of a model

An aggregate's state changes in one way: a command is decided into
events, and each event is folded into the state.

```ts
invariants: {
  NeverOverdrawn: (account) => account.balance >= 0,
},
```

To prove that rule, the engine takes a state that is a symbol, and
assumes only that the rules hold of it. It evaluates `decide` on that
state and a command that is a symbol, evaluates `evolve` on each event
that comes out, and asks the solver whether the rule can be false of
the result.

```text
any state the rules allow
  + any command, from any caller
  → decide → events → evolve
  → can NeverOverdrawn be false now?     unsat: proved
```

If no command can break it from a state where it holds, and it holds
of a new instance, it holds forever. That is a proof by induction, and
the solver does every step. It covers any number of instances and any
number of commands, which no search does.

The same step is taken for everything that writes: a decision that
records on several instances, a policy and the saga it starts, a
rewrite, a compaction.

## Proved, broken, checked

Every rule in a report stands one of three ways.

- **Proved.** It holds of every state and every input.
- **Broken.** The report gives the commands that break it, in order,
  with what reacted between them.
- **Checked.** A search found nothing, and no proof was had. The
  report names the command that is not shown to keep the rule, and a
  state and input the solver gave.

What is proved today:

- An aggregate's `invariants` and `transitions`, and a decision's.
- A relation between instances, through rewrites and compactions.
- A rule of the model that says one thing of every instance.
- A sum or a count over every instance and what each recorded, such as
  "the money in every account adds up to what was deposited".
- A rule that is false until a policy or a saga has reacted, proved
  across the command and everything it sets off, wherever other
  commands land in between.
- A rule read through a view or a projection.
- An `eventually` rule that a scheduled command settles.

What is only checked:

- **A rule that is true but not inductive.** The proof starts from any
  state the rules allow, including ones no sequence reaches. Where a
  missing rule would close the gap, the report suggests it.
- **A `sometimes` rule.** It says something can happen, so it is
  reached by a search, not proved.
- **A whole number with no most.** Past `Number.MAX_SAFE_INTEGER`,
  `n + 1 === n`. A rule about a number a command can take that far is
  checked until the amount's schema is given a most.
- **Arithmetic on numbers that may not be whole.** A solver counts
  exactly and JavaScript rounds. Keep money in whole cents.

A model with code the engine does not run fails verification. It
names the code, and says nothing of it.

## How it compares to what came before

We ran the old verifier on `main` and the new one on the same files,
each in a process of its own with nothing cached.

| 40 generated models, 535 rules | Before | Alchemy Symbolic |
| --- | --- | --- |
| Proved | 0 | 180 |
| Broken, with the commands that break it | 139 | 218 |
| Checked | 396 | 137 |
| False by a real run, and not found | 52 | 3 |
| Time to verify a model, median | 26.0 s | 4.5 s |

The models are written from a seed, with rules nobody knows to be
true. Each rule is judged by running the real model at random and
calling the rule as the JavaScript it is.

| 70 fixture files | Before | Alchemy Symbolic |
| --- | --- | --- |
| Proved | 36 | 96 |
| Time to verify a file, median | 23.0 s | 0.6 s |
| Files not verified in two minutes | 10 | 0 |

On the example bank, every order of four commands, with delivery
faults, rewrites and a day passing, takes 1.0 second. The search
written in TypeScript took 4.6 minutes for less.

Two rules the old verifier reported proved are false, and the real
code breaks both. The new engine breaks them.

## Why not TLA+

We looked at the tools that exist before writing one. Each does part
of this well, and none fits a Domain model whole. We read their docs
and source. We ran everystate against models we wrote out, and did not run
warpspec, Spock, Bend or tla-ts.

**TLA+ and TLC.** TLA+ is a language for writing a specification of a
system, and TLC checks it by visiting every state the spec can reach.
It has found real bugs in real systems. But the spec is a second
description of your system, written by hand in another language, and
nothing ties it to the code. TLC checks a fixed, finite setup: three
accounts, amounts from zero to two. A proof of every case is written
by hand, in TLAPS.

**[warpspec](https://github.com/praveenperera/warpspec) and
[everystate](https://github.com/mattzcarey/everystate).** Both check
TLA+ specs much faster than TLC: warpspec compiles a spec to a
bit-packed state machine and searches it on a GPU or every core, and
everystate is a checker in Rust that also builds for WebAssembly, so
it needs no Java. They are checkers. Neither proves anything, and both
still need a spec.

**[tla-ts](https://github.com/aidenybai/tla-ts).** It compiles
TypeScript to TLA+ and checks it, so there is no spec to write. That
is the right instinct. As its README describes it, every type is
bounded to a small range, a `number` from -3 to 3, and every exported
function is called with every combination. A bug outside the range is
not found, nothing is proved, and it reads plain functions: it knows
nothing of events, policies, sagas or delivery.

**[Spock](https://spock.leostera.dev/).** The closest in shape. One
binary checks a model, proves inductive invariants with an SMT solver,
checks recorded traces against the model, and drives tests of the real
code from it. Its model is written in its own typed spec language.
`trace` and `test` exist to tie that model back to an implementation.

**[Bend 2](https://github.com/bendlang/bend).** Its laws do the job our
rules do: a file of things the program must never break, which gates
every change. A law is proved by a proof someone writes, usually an
agent, checked by a small dependent type checker. That kernel is far
less to trust than a solver and an encoding. But the code has to be
written in Bend, a proof has to be written and kept, and a false law
gives no counterexample.

**Lean.** A proof assistant. A person or an agent writes the proof and
Lean checks it. Nobody should have to do that to ship a feature. We
use it once, on ourselves, below.

**Z3, and Spacer.** Z3 is a solver. It answers a formula, and it
knows nothing of your model: the work is turning code into the right
formulas. Spacer, in Z3, finds the missing invariant when a rule is
true but not inductive. We do not use it yet. The report suggests
simple helper rules instead.

## What a Domain model needs

Four things, together, that none of them gives.

**The model is the implementation.** The `decide` and `evolve` the
engine proves are the functions that run on Cloudflare, on AWS and in
memory. There is no spec, so there is no gap between a spec and the
code. The engine reads the TypeScript itself, with
[oxc](https://oxc.rs), and evaluates it with JavaScript's meanings:
`NaN < 0` is false, `-0 === 0`, and a number rounds past 2<sup>53</sup>.

**Proof first, with nothing to write.** No proof script, no bounds, no
values. A search runs only for the rules no proof settled, and makes
its values from your schemas and from what your handlers compare them
against.

**Event sourcing is built in.** A checker of plain functions, or of a
spec you wrote, sees none of what goes wrong in a system like this.
The engine runs it all:

- a command landing between a policy's commands;
- an event delivered twice, and a saga's step run again;
- a saga's compensations, finalizers and waits;
- a view that is behind when a policy reads it;
- an external system answering anything its schema allows;
- time moving on, and scheduled commands;
- a rewrite or a compaction run by an operator, alone.

That last one found a bug in our own example. The saga that erases a
customer released their username before deleting them, and a second
customer could register under the name in between.

**A report that says what it did not do.** A rule is proved, broken or
checked, and a checked rule says which command the proof stopped at.
Code the engine has no model for fails the run. A pass that hides what
it skipped is worth less than a failure.

## What you are trusting

A proof is only as good as what checks it. A proof assistant such as
Lean rests on a kernel of a few thousand lines. This rests on more,
and it is worth saying exactly what.

```text
your TypeScript ──▶ the engine's reading of it ──▶ formulas ──▶ Z3 ──▶ "proved"
                    trusted                        trusted      trusted
```

- **The method is proved.** That the solver's answers add up to a
  claim about every state a model reaches is proved in Lean 4: rules
  kept together hold everywhere, and a proof from more states than are
  reached is never wrong. If every formula is right, the conclusion is.
- **The reading is tested, not proved.** The engine has its own model
  of JavaScript and of Effect. Nothing proves that model right. It is
  held to the real runtime instead: 2,400 programs written at random
  are run by JavaScript first and the engine second, and every
  sequence the engine reports is sent to the real model in memory. A
  rule a real run breaks that the engine called proved fails the
  build. Each fixture is also rewritten a little wrong, many times
  over, and no proof may stand that a search breaks.
- **Z3 is trusted as it is.**

So a wrong proof is possible where the engine misreads JavaScript in a
way no test has met. That is the same position a compiler is in, and
weaker than a proof assistant's.

The way to close it is known. The engine would give, with each proof,
a certificate a small checker can check on its own, and the reading of
JavaScript would be proved against a written semantics of the subset
it runs. Neither is built. Until one is, a proved rule means: proved,
by a method that is itself proved, on a reading of your code that
thousands of real runs have not contradicted.

## Install nothing

```sh
npm install @alchemy.run/domain
```

The engine is built for macOS and Linux on x64 and arm64, and for
Windows on x64, with the solver in it. Each is a package of its own, and npm, pnpm and
bun install the one that fits the machine. Where none fits, a smaller
engine asks a `z3` on the path, or the WebAssembly one.

`@alchemy.run/symbolic` also works on its own, on plain functions and
Effect code with no Domain model:

```ts
const [report] = yield* Prove.check({
  source: new URL("../src/Fee.ts", import.meta.url),
  functions: { fee: Amount },
});
```

## Where to go next

- [Verifying a model](/domain/verifying-models): every rule you can
  write, and how to read a report.
- [Testing a model](/domain/testing-models): stories, for what happens
  in one case.
- [The pull request](https://github.com/alchemy-run/alchemy/pull/4015)
  has the benchmarks and what changed.
