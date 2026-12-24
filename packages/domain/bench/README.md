# How far the verifier gets

`Verify.replay`, the search written in TypeScript, answers with two different mechanisms. One is a proof. The other is a search, and it has a limit. This file says which is which, what each costs, and how to measure both.

```sh
pnpm bench            # every model, against bench/baseline.json
pnpm bench Bank Tills # some of them
pnpm bench --keep     # record the result as the new baseline
```

## A proof holds for every sequence

A rule that is **proved** holds whatever came before. The prover assumes the rule on any state the rules allow, reads one command on symbolic inputs, and asks the solver whether the rule can be false afterwards. It enumerates nothing, so it has no depth and takes about as long for the fourth command as for the first.

It proves:

- an aggregate's invariants and transitions;
- a decision's transitions, across the instances it reads;
- a relation between a few named instances;
- a model invariant that says one thing of each instance of one aggregate, from its id and state alone;
- a model invariant that counts or adds up over every instance and the events they recorded;
- a model invariant about a view's keys or a projection's rows, and one that finds an instance among all the others;
- a model invariant only a policy's reaction keeps, where the model has no saga;
- a rule about each instance of one aggregate that a saga or a policy keeps, and what holds of each in the end.

A model's invariants are proved together, each with the others, and each step has to keep them.

The last of these is a search, of one instance among any others: callers send to it alone, and every other instance its reactions reach is in any state its rules allow, anew at each command. A caller's commands land between its reactions, and between a saga's steps, as they can. It counts as a proof where it runs out of new states and nothing but the one's own reactions writes to it. It is given 1,000 sequences first, and the rest of its 5,000 only where it is running out: where at least a third of those left a model it had left before. On the bank it leaves mostly new ones and is given up there, after about a second: the bank's two rules about each transfer are checked by this prover, and proved by the native engine.

On the example bank 12 of 16 rules are proved.

## A search holds up to a number of commands

A rule that is **checked** was looked at on every sequence of up to `depth` commands callers can send, with the policies, sagas and schedules that react, and each fault: an event delivered twice, a reaction run behind the others, a saga step run twice. The inputs of each sequence are symbolic, so one sequence stands for every value they can take. The sequences themselves are counted out one by one.

This is bounded model checking. It finds the shortest sequence that breaks a rule, and it says nothing of sequences longer than it ran. It is used for what the prover does not yet prove: a rule that sums over instances, reads the events an instance recorded, or holds only once every reaction has run.

Each sequence is also run with a caller's command landing before anything has reacted to the one before it, once in a sequence. That is what a rule that holds only if nothing lands in between is broken by, and it is most of what a search costs on a model with sagas:

| Bank, every fault | Sequences | Time |
| --- | --- | --- |
| 1 command | 130 | 12s |
| 2 commands (the default) | 18,412 | 26s |

About a second of each is the search of one transfer among any accounts, which is given up at its first 1,000 sequences. Most of the rest is the faults: an event delivered twice runs each handler again, with every answer an external system can give the second time, and at one command that is seven of the twelve seconds for the same sequences. Before commands landed in between, two commands were 2,688 sequences and 2.5s, and four were 4.6 min in one process and 1 min 26 s in eight: `workers` runs the longest sequences in several, and `BENCH_WORKERS=8 pnpm bench` measures with them. Those have not been measured again.

`depth` is the length of a sequence, not the number of commands an aggregate has. A model of one aggregate with two or three commands searches ten deep in about a second.

## A search that runs out is a proof, of a bounded model

Two sequences that leave the same model are followed by the same things, so only the first is run further. A model with few states stops leaving new ones, and the search has then run the sequences of any length:

```text
Checked: in every sequence of any number of commands, on up to 2 of each aggregate, through SwitchesApi
```

What it kept holds for as many instances as the search made, which `instances` sets. A model that counts or adds never runs out: the bank's balances grow with every deposit.

## What is measured

For each of thirteen fixture models and the example bank:

| Column | What it says |
| --- | --- |
| proved | The rules proved, of all it has. |
| reach | The most commands every sequence was run for inside the time limit. A search that ran out reaches as far as is asked. |
| breaks | The rules a search broke. A fixture breaks some on purpose, so this must not change. |
| settled | The rules that hold of the sequences of any length: proved, or kept by a search that ran out. |
| time | The seconds each search worked, where both this run and the baseline made it. It is the processor's time, not the clock's: a machine busy with other work stretches the clock and hardly moves this. |

`BENCH_SECONDS` sets the limit of one search (60), and `BENCH_DEPTHS` the most commands (10). Each search runs in a process of its own. Counts are the same on any machine; times compare only on the machine that recorded the baseline. Two runs one after the other on a busy machine came within 3% of each other.

## How it scales

`node bench/scale.mts` writes a chain of N stores, each opened, filled and drawn from, with a policy that puts what one gives up into the next. Its rules are each store's own invariants, and three rules of the model per store: one of every instance, one that adds up what it was given, and one that joins it to the store before it by id. Each is proved from the start, with nothing cached. On an Apple M-series laptop:

| Stores | Commands | Rules | Proved | Verify | States searched |
| --- | --- | --- | --- | --- | --- |
| 1 | 3 | 4 | 4 | 0.0s | 8 |
| 8 | 24 | 39 | 32 | 1.2s | 169 |
| 16 | 48 | 79 | 64 | 3.4s | 593 |
| 24 | 72 | 119 | 96 | 7.2s | 1,273 |
| 32 | 96 | 159 | 128 | 13.2s | 2,209 |

Every rule not proved is broken, by a sequence the search finds: a caller can fill a store the chain feeds. The time is the proofs': a search alone of the 32 stores takes 0.2s.

It does not grow smoothly. The solver's time on one question varies with how the question falls: 3, 4, 5 and 6 stores take 0.9s, 10.2s, 3.0s and 0.9s.

A proof does not grow with the depth of the search, and the search does. Four stores:

| Search depth | Verify | States | Search alone |
| --- | --- | --- | --- |
| 1 | 10.0s | 9 | 0.0s |
| 4 | 10.0s | 1,843 | 0.0s |
| 6 | 10.3s | 69,843 | 0.3s |

And the example bank, 16 rules of which 15 are proved:

| Search depth | Verify | States |
| --- | --- | --- |
| 1 | 1.4s | 242 |
| 2 | 1.4s | 2,916 |
| 3 | 1.5s | 17,442 |
| 4 | 2.3s | 97,849 |

## Models nobody tuned it to

The fixtures above were each written beside the proof they exercise, so what they score says the prover has not gone backwards. It does not say what share of someone else's rules it proves. `pnpm bench:corpus` measures that on models written at random:

```sh
pnpm bench:corpus           # seeds 1 to 40, against bench/corpus/baseline.json
pnpm bench:corpus 1 200     # more of them
pnpm bench:corpus --keep    # record the result as the new baseline
```

`corpus/gen.ts` writes a model from a seed: stores that hold an amount, jobs that ask for some of it, and a policy or a saga that reacts, some of them careless on purpose. Its rules are of ten shapes, written about whatever the model has, and none is known to be true.

`corpus/judge.ts` finds out, twice over, with nothing of the prover in either:

- the model is run for real, in memory, on commands picked at random, and each rule is called as the JavaScript it is after every one;
- a search looks again at every rule that was proved, with delivery going wrong as it can.

A rule that was proved and that either breaks is a wrong proof, and the run fails. Coverage is the rules proved, of those neither a run nor a search broke.

| | |
| --- | --- |
| Rules proved, of the 344 that look true in 40 models | 271 (79%) |
| Wrong proofs | 0 |
| False rules a search of two commands does not reach | 12 |
| Time to verify a model | median 10.8s, longest 45.6s |

It began at 43%, and what it found is in `test/Sums.test.ts`.

### A command lands between a reaction's commands

A reaction runs some time after the event it reacts to, and the commands it sends land some time apart. A caller's command can land anywhere between. The judge's runs do that: the in-memory platform runs one queued item at a time, and makes each command a policy or a saga sends a turn of its own. The generator writes commands a caller can only send in that gap: cancelling a job, or hurrying one, while it is still asked.

That found 32 rules in 40 models that were proved and are false. Each was proved by taking a command and what reacts to it as one step. Now:

- a rule every command keeps by itself is proved first, and only such rules are assumed after;
- a rule that only adds things up is proved across a command and what reacts to it, with each instance the step meets again taken as changed where anything else could have changed it;
- any other rule is proved that way only where all but one of the step's commands land on an instance nothing else can change meanwhile;
- a search to a depth leaves what reacts to a command for after the caller's next one, once in a sequence;
- the search of one instance for a proof does so at every point, and stops a saga between its steps.

`test/Between.test.ts` has the runs and the rules.

It has no views, projections, decisions, schedules or external systems yet.

## Where it stands

| | |
| --- | --- |
| Rules proved, of the 31 a proof could be had of | 28 |
| Rules settled, of 42 | 28 |
| Rules a search broke, as written to | 8 |
| Rules true, and checked only to a depth | 3 |
| Rules that say something can happen, which a search answers by getting there | 3 |
| Reach | 127 of 140 |

The three are the bank's. Two say each transfer ends: the search of one transfer does not run out with commands landing between its saga's steps. The third says no transfer loses money, and a deeper search will not close it. It holds only once a saga has finished, so no single command keeps it: a debit takes money that the credit has yet to pay in. And it is a sum over every account, so one instance does not stand for all.

## Against the verifier on `main`

```sh
node --experimental-transform-types bench/versus.mts              # against origin/main
node --experimental-transform-types bench/versus.mts <commit> 1 8 # a commit, and some seeds
```

`bench/versus.mts` asks both verifiers the one line a test writes, `Verify.report(Model, { apis })`, of the same files: the 70 files of `test/fixtures`, and the 40 models `corpus/gen.ts` writes from a seed. The other commit's `packages/domain` is written out in a temporary directory, so nothing is checked out. Each file is verified in a process of its own with no answers kept, and what the other commit found is kept in `.cache/versus/` so it is measured once. `bench/versus.json` is the last run: `main` at `72024a20b3`, on an M-series laptop busy with other work.

| 40 generated models, 535 rules | `main` | here | here, `exact: true` |
| --- | --- | --- | --- |
| Proved | 0 | 180 | 311 |
| Broken, with the commands that break it | 139 | 218 | 190 |
| Checked | 396 | 137 | 34 |
| False by a real run, and not found | 52 | 3 | 3 |
| Time to verify a model, median | 26.0 s | 4.5 s | 1.2 s |
| Time to verify a model, longest | 49.0 s | 21.1 s | 20.1 s |

| 70 fixture files | `main` | here | here, `exact: true` |
| --- | --- | --- | --- |
| Proved | 36 | 96 | 157 |
| Broken | 70 | 132 | 117 |
| Checked | 153 | 198 | 152 |
| Files not verified in two minutes | 10 | 0 | 0 |
| Time to verify a file, median | 23.0 s | 0.6 s | 0.6 s |

The times are the clock's. The engine here searches on every core, so its processor time is higher: 36.7 s for a generated model at the median. The verifier on `main` runs on one.

`exact: true` takes whole numbers as exact, as `main` does. Without it a rule of a number a command can take past `Number.MAX_SAFE_INTEGER` is not proved: 28 of the generated rules it leaves are broken instead, by commands that overflow for real.

**Two rules `main` proves are false.** `Lever.NeverBelowNothing` is broken by `Trip` then `Pull`, and `Coffer.NeverOverdrawn` in the `Burgled` model by a rewrite that drops a deposit. The real code breaks both.

**What `main` settles and this does not**, with whole numbers taken as exact:

- Five fixture rules its search breaks are left checked here, with nothing said: `Patrons.WhoAskedIsForgotten`, `Foyer.NoPatronIsLeftQueued`, `Theatre.NoGuestIsLeftWaiting`, `Spout.CrateFilledNoMoreThanPurseDrawn` and `Tag.NeverLong`. Its search sends commands whose values stand for any value, and the one here sends values it picked.
- Four more are in code the engine does not run: a constant from another file, `Duration.millis`, `try`, and a command's id. Each is named under **It did not run** and fails the verification, where `main` reads the code and breaks the rule.
- `Spring.IsWound` is false of a spring nothing has wound. `main` breaks it there, and the engine holds a rule to an instance that has recorded.
- Six it proves are left checked: `Till.NeverNegative` twice, where a decision reads two instances of one aggregate; `Face.LabelIsShort`, a rule of how long a text is; and three of `Coffer` beside a rewrite, where `main` also proves the false one above.
- Two it breaks need an external system declared in another file, which this benchmark does not pass: `NativeCorpus.test.ts` passes it, and they are broken there.
- Five are a decision's rules, named after the decision here and after its command there.

## What keeps a merge honest

Running a sequence no further because an earlier one left the same model is only sound when "the same" holds everything a later command can read. `test/Merge.test.ts` searches fifteen models with merging on and off and requires the same findings, and has a model for each thing left out of the comparison until the code reads it:

| Left out until read | The model that reads it |
| --- | --- |
| The events an instance recorded | `Rope`: a rule reads them only after three pulls |
| How many events an instance holds | `Dial`: it sticks on its fourth turn |
| The time of a command | `Gate`: it fires only if armed early |

`merge: false` runs every sequence on.
