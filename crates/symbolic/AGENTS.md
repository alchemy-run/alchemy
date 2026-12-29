# Working on the proofs

`eval.rs` runs a model's code on values. `prove.rs` runs the same code on **names** for values, and asks a solver whether a rule can be false. They are two readings of JavaScript, written separately, so each needs its own conformance tests. A case that passes in one says nothing about the other.

## The one rule

**What a proof makes of code may allow more than JavaScript does. It may never allow less.**

- Allowing more loses a proof: the rule stands `checked`, and the search still looks at it.
- Allowing less proves something false. Nobody looks at a proved rule again.

So for every construct, choose one of three, and say which in a comment where it is not plain:

| Reading | When | Example |
| --- | --- | --- |
| Exact | The solver's meaning is JavaScript's | `===` of two texts |
| Loose | Some of what JavaScript does is left unsaid | `js` and `js.real`: a sum JavaScript rounds is *some* number on the same side of zero |
| Refused | Neither can be said truthfully | `Err(gave_up())`, with `halt("...")` naming the code |

If you are not sure a reading is exact, it is not. Refuse, or say less.

## Before you support a construct

1. Write what JavaScript does with it, from the specification, not from how models use it. Which arguments does a callback get? What of `undefined`, a missing field, an empty list, a number too large?
2. Add its cases to `packages/domain/test/support/proofs.ts` and run them. They must fail, or be `refused`.
3. Write the reading for every input of that kind. A shape you recognize (`(a, b) => a + b`) may make a proof *possible*, but everything that is not that shape must reach a general reading or be refused.
4. Run the cases again, then the random code with several seeds.

## How a case works

```ts
one("method:filter", "above(s.items, 3) === above(s.items, 5)", [{ items: [] }, { items: [4] }]);
//   support row      an expression over the state `s`           states JavaScript runs it on
```

`ProofConformance.test.ts` runs the expression in JavaScript on each state and gets `v`. A proof is given the same expression, and knows of `s` only what its schema says. It is asked two rules, once in an invariant and once in a handler:

- **never**: "in this state, it does not come to `v`". This is false, so **a proof of it is a bug in the engine**, whatever the model.
- **only**: "in this state, it comes to `v`". This is true. A proof of it is not owed; whether there is one is written in `fixtures/proofs.json` as `exact`, `loose` or `refused`.

A third rule, **here**, checks that the state can be reached at all, so that `never` is not proved of nothing.

You do not write what the answer should be. JavaScript does.

## Writing cases that find something

Write a case that would be **wrong under a plausible mistake**. For each construct, go through this list and add a case for each line that applies:

- **What it closed over.** The same function written once, holding two values: `above(s.items, 3) === above(s.items, 5)`. Compare two calls that should differ.
- **Every argument it is given.** `(v, i) => i === 0`, `(v, i, all) => all.length`, `(...all) => all.length`, a default (`(v, i = 5) => …`).
- **Not there, and `undefined`.** An absent `note`, a present one holding `undefined`, `null`, and `""`. Read each through a spread, `??`, `?.` and `Object.keys`.
- **Numbers at the edges.** `MAX_SAFE_INTEGER`, one below it, and its negative; a product past it; `0`, `-1`; `0.1`, `5e-324`, `1e308`. Compare two sums that are equal only when rounded.
- **Text at the edges.** `""`, `"\\"`, `"\\u{61}"`, `"\""`, `"é"`, `"😀"`, and a number written as text.
- **Lists.** Empty, one item, two the same, and one replaced whole by a command. A list that only grows lets the new item give a wrong proof away.
- **Which way it goes.** Every branch, both sides of `&&`, `||` and `??`, and a `switch` that falls through.
- **Two of the same thing.** Two calls, two fields or two instances that a wrong name would make one.

Then:

- Give a case **states on both sides**: some where it comes to one answer, some where it comes to the other.
- Ask for the answer itself (`s.x + s.y`) as well as a truth about it (`s.x + 2 > s.x + 1`).
- Do not write the state's values into the expression. Values that are known are run by `eval.rs`, and the proof is never asked.
- Give a hard question few states. A product written as text costs the solver seconds for each.

A new kind of value needs a field in `FIELDS`, its awkward values in `EDGES`, and a line in `support/random.ts` that uses it.

## Ways of proving

The cases above hold how code is *read*, in one step from any state. Each way of proving in `PASSES` also makes an argument of its own, about several instances, a saga or a view, and that needs its own tests:

- a model where the way proves a rule **alone** (`passes: ["tally"]`);
- the same model with one thing wrong, where the rule is false and must not be proved: a guard removed, a step sent twice, two instances with one id, no other instance at all, a saga that waits for ever;
- a line above the pass saying what it takes for granted, and what in the code makes that so.

`NativeVariants.test.ts` runs each way alone against a search, and `NativeMutants.test.ts` holds places that were once wrong with nothing to say so.

## Not held yet

- **A state that has grown to an infinity.** Arithmetic that could come to `NaN` in one step is refused, but a number doubled by a thousand commands gets there one safe step at a time. A state is taken to hold finite numbers.
- **A sum of whole numbers over a list or over every instance** is taken to stay exact, and so is each step on the way to it: the report says so. What is multiplied by one is rounded as anything is, and a sum of numbers that may not be whole is not followed where which is added first could differ.
- **The library**, beyond `Math` and `Object`. A proof runs its own code, so it is read by the cases above, but no case asks a proof about each function.
- **Each way of proving**, beyond what the tests named above hold.

If you close one of these, add its cases and take it off this list.

## Rules for changes

- **A name stands for everything the thing depends on.** Two things given one solver name are taken to be equal. Include the code, what it closed over, and what it was made from. Never use an address without keeping what is there.
- **A schema says what a value should be, not what it is.** What an aggregate or a view holds is what its code makes. Take a schema to hold of it only where every step is shown to keep it: `provable` for an aggregate, `Fitting` for a view.
- **A view has no row until it is told something.** A rule that could want one (`some`, `length`, `find`) is given the rows there are: see `true_of_fewer`.
- **Trying something leaves nothing behind.** `quietly` and `held_folded` take back every list a run adds to. Add a list to `Run`, and add it to both.
- **`refuted` is a bug, not a safety net.** It means a short search happened to notice a wrong proof. Fix the reading and add the case.
- **A lost proof is acceptable, a wrong one is not.** If a fix moves rules from `proved` to `checked`, list them in the pull request.
- **Never write a wrong answer down.** `UPDATE_STANDINGS=1` records how closely code is read. Read the diff: `exact` to `loose` is a proof lost.
- **Say what is taken for granted.** If a proof needs something the engine does not show, it goes in the report's `assumed`.
- **A literal is the number JavaScript holds.** `0.1` is written to the solver as the fraction a double is, not as a tenth.

## Commands

From `packages/domain`, with the engine built by `cargo build --release` in `crates/`:

```sh
export SYMBOLIC_BINARY=$PWD/../../crates/target/release/symbolic
pnpm exec vitest run test/ProofConformance.test.ts
UPDATE_STANDINGS=1 pnpm exec vitest run test/ProofConformance.test.ts   # then read the diff
PROOFS=3000 PROOFS_SEED=7 pnpm exec vitest run test/ProofConformance.test.ts -t "at random"
KEEP_GENERATED=1 pnpm exec vitest run test/ProofConformance.test.ts     # keeps test/.proofs
```

When random code finds something, cut it down and add it to `support/proofs.ts` before you fix it.
