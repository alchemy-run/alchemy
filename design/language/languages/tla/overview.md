# TLA+, PlusCal and Quint

> TLA+ is a language for describing a system as a state machine (an initial condition plus a next-state relation) in set theory and temporal logic, so that a model checker can explore every reachable state of a small instance and print the shortest trace that breaks a property. PlusCal is a pseudo-code surface that translates into TLA+; Quint is a typed, programming-style surface over the same logic.

TLA+ and PlusCal: Leslie Lamport, tools governed by the TLA+ Foundation · TLA logic 1994, TLA+ 2002, PlusCal 2009 / TLC `tla2tools.jar` 1.8.0 (a rolling release, latest build 2026-12-15), Apalache 0.63.0 (2026-11-09), TLAPS 1.6.0 rolling pre-release · Quint: Informal Systems (now `quint-co`), 2022 / v0.35.0 (2026-11-27) · runs on the JVM (TLC, Apalache), Node.js and Rust (Quint), Lean 4 (Quint's Veil backend) · TLA+ stable and in industrial use for two decades; Quint 0.x with breaking changes. None of the three is a programming language: nothing they describe is ever executed in production.

## The pitch in one program

The "program" is a specification, a property, and a checker run. This is Lamport's Die Hard puzzle: with a 3-gallon and a 5-gallon jug, measure exactly 4 gallons. The spec states the property "the big jug never holds 4" and asks the model checker to refute it.

```tla
\* (real, tlaplus/Examples specifications/DieHard/DieHard.tla; comments abridged, some actions joined onto one line)
------------------------------ MODULE DieHard -------------------------------
EXTENDS Naturals
VARIABLES big,   \* gallons in the 5 gallon jug
          small  \* gallons in the 3 gallon jug

TypeOK == /\ small \in 0..3          \* the "type" is just another invariant
          /\ big   \in 0..5

Init == /\ big = 0                    \* initial-state predicate
        /\ small = 0

FillSmallJug  == /\ small' = 3        \* an action: x is now, x' is next
                 /\ big' = big
FillBigJug    == /\ big' = 5 /\ small' = small
EmptySmallJug == /\ small' = 0 /\ big' = big
EmptyBigJug   == /\ big' = 0 /\ small' = small

Min(m,n) == IF m < n THEN m ELSE n
SmallToBig == /\ big'   = Min(big + small, 5)
              /\ small' = small - (big' - big)
BigToSmall == /\ small' = Min(big + small, 3)
              /\ big'   = big - (small' - small)

Next ==  \/ FillSmallJug \/ FillBigJug  \/ EmptySmallJug   \* any one action per step
         \/ EmptyBigJug  \/ SmallToBig  \/ BigToSmall

Spec == Init /\ [][Next]_<<big, small>>   \* the whole system as one temporal formula

NotSolved == big # 4                      \* claim: we never get 4 gallons
=============================================================================
```

```tla
\* (real, DieHard.cfg) which formula is the system, which predicates must always hold
SPECIFICATION Spec
INVARIANTS TypeOK NotSolved
```

```
$ java -jar tla2tools.jar DieHard.tla        # (sketch of output; message texts are TLC's, from MP.java)
Error: Invariant NotSolved is violated.
Error: The behavior up to this point is:
State 1: <Initial predicate>   /\ big = 0 /\ small = 0
State 2: <FillBigJug ...>      /\ big = 5 /\ small = 0
State 3: <BigToSmall ...>      /\ big = 2 /\ small = 3
State 4: <EmptySmallJug ...>   /\ big = 2 /\ small = 0
State 5: <BigToSmall ...>      /\ big = 0 /\ small = 2
State 6: <FillBigJug ...>      /\ big = 5 /\ small = 2
State 7: <BigToSmall ...>      /\ big = 4 /\ small = 3
```

Nothing here is a program: there is no loop, no order of actions, no search code. The spec only says which steps are *allowed*; TLC explores the reachable states breadth-first, checks both invariants in each, and stops at the first violation, so the trace it prints is the shortest one that breaks `NotSolved`, which is the puzzle's solution. Remove `NotSolved` from the `.cfg` and the same run checks every reachable state and reports that `TypeOK` holds. On a replication protocol the same move finds a 35-step interleaving that review and testing missed, which is what AWS reported for DynamoDB in 2014 ([practice](practice.md#aws-20142015)).

## What makes it different

### A system is one formula, and a step is a relation between two states

An action is a Boolean formula over unprimed variables (this state) and primed variables (next state). A guard and an update are the same kind of thing: conjuncts.

```tla
\* (real, Specifying Systems' HourClock)
HCini  ==  hr \in (1 .. 12)
HCnxt  ==  hr' = IF hr # 12 THEN hr + 1 ELSE 1
HC     ==  HCini /\ [][HCnxt]_hr          \* [A]_v means A \/ UNCHANGED v
THEOREM  HC => []HCini                      \* correctness is implication
```

The parser (SANY) checks *levels*: constant, state (unprimed), action (primed) and temporal (`[]`, `<>`) expressions, and rejects, for example, `[]` inside an action ([type-system](type-system.md#levels)).

### The checker explores every interleaving of a small instance

Concurrency is modelled as interleaving: one process takes one atomic step at a time, in any order. The author chooses how big a step is. This lost-update bug needs two specific interleavings, and TLC finds it immediately.

```tla
\* (sketch) PlusCal inside a module that EXTENDS Naturals, FiniteSets and declares CONSTANT Procs;
\* each label is one atomic step
(*--algorithm counter
variables count = 0;
process worker \in Procs
variables tmp = 0;
begin
  Read:  tmp := count;
  Write: count := tmp + 1;
end process;
end algorithm; *)   \* pcal.trans writes the TLA+ translation below
Correct == (\A p \in Procs : pc[p] = "Done") => count = Cardinality(Procs)
```

With `CONSTANT Procs = {p1, p2}` in the `.cfg`, TLC reports `Invariant Correct is violated.` with the trace Read(p1), Read(p2), Write(p1), Write(p2), ending at `count = 1`. Merge the two labels into one and the invariant holds: atomicity is a modelling decision ([effects](effects.md#interleaving-concurrency-and-atomicity)).

### Everything is a set, and types are invariants

TLA+ is untyped ZF set theory. Records, tuples, sequences and functions are all functions; a heterogeneous set is fine. A type error is found by search, as a violated `TypeOK`, not at parse time.

```tla
\* (sketch) all values of one universe
f == [n \in 1..3 |-> n * n]                 \* a function
r == [name |-> "p1", stage |-> "working"]   \* a record = function on strings
q == <<1, 2, 3>>                            \* a tuple = sequence = function on 1..3
s == {1, "a", <<1, 2>>, r}                  \* fine
Msgs == [type : {"Prepared"}, rm : RM] \cup [type : {"Commit", "Abort"}]  \* a set of records
```

What surprises newcomers is the flip side: `x' \in {1, 2}` is a legal nondeterministic "assignment", `x' > x` is a legal constraint, every variable not mentioned must be stated `UNCHANGED`, and `CHOOSE x \in S : P` is deterministic but unspecified ([type-system](type-system.md#values-in-tla-everything-is-a-set)).

### Safety by default, liveness by stating fairness

`[][Next]_v` allows *stuttering* (steps that change nothing), so "eventually" fails until the spec assumes fairness: weak fairness `WF_v(A)` says an action that stays enabled eventually happens.

```tla
\* (real, Specifying Systems' LiveHourClock)
LSpec    == HC /\ WF_hr(HCnxt)
AllTimes == \A n \in 1..12 : []<>(hr = n)    \* always eventually: infinitely often
THEOREM  LSpec => AllTimes
```

TLC checks liveness on the state graph and prints a lasso (a prefix plus a loop) when it fails. Industrial users mostly check only invariants; AWS missed a liveness bug "as we did not check liveness" ([effects](effects.md#fairness-and-liveness)).

### Refinement is implication

Because every spec admits stuttering, a detailed spec can implement an abstract one even though it takes more steps. `INSTANCE` substitutes the abstract spec's variables with expressions over the concrete ones, and the claim is an ordinary theorem.

```tla
\* (real, tlaplus/Examples Paxos/Paxos.tla) Paxos implements the Voting algorithm
V == INSTANCE Voting
THEOREM Spec => V!Spec

\* (real, transaction_commit/TwoPhase.tla) two-phase commit implements transaction commit
TC == INSTANCE TCommit
THEOREM TPSpec => TC!TCSpec
```

TLC checks such a theorem on a finite instance by treating `V!Spec` as a property; Quint deliberately leaves refinement out and points to TLA+ ([verification](verification.md#refinement-is-implication)).

### PlusCal: pseudo-code that becomes TLA+

PlusCal lives in a comment of the `.tla` file; the translator writes the TLA+ below it. Labels are atomic steps, `self` is the process id, `await` is a guard, and the program counter `pc` becomes a variable that properties can mention.

```tla
\* (real, tlaplus test-model/dekker.tla, abridged)
(*--algorithm dekker
variables flag = [t \in Threads |-> FALSE], next_thread \in Threads;
fair process thread \in Threads
begin
  P1: flag[self] := TRUE;
  P2: while \E t \in Threads \ {self}: flag[t] do
        P2_1: if next_thread /= self then
                P2_1_1: flag[self] := FALSE;
                P2_1_2: await next_thread = self;
                P2_1_3: flag[self] := TRUE;
              end if;
      end while;
  CS: skip;
  P3: with t \in Threads \ {self} do next_thread := t; end with;
  P4: goto P1;
end process;
end algorithm;*)
```

The translator generates one action per label (`P2_1_2(self) == /\ pc[self] = "P2_1_2" /\ next_thread = self /\ ...`) and turns `fair process` into `WF_vars(thread(self))`. AWS: "engineers often find it easier to begin with PlusCal" ([metaprogramming](metaprogramming.md#pluscal-a-translated-surface-language)).

### Quint: the same logic with types, modes and a programmer's syntax

Quint declares types, writes assignment as `x' = e`, combines actions with `all { }` and `any { }`, and makes nondeterminism a binder, `nondet p = S.oneOf()`. Each definition has a *mode* (`pure def`, `def`, `action`, `temporal`, `run`) checked by an inferred effect system.

```quint
// (real, quint examples/classic/distributed/TwoPhaseCommit/two_phase_commit.qnt, abridged)
type Stage = Working | Prepared | Committed | Aborted
var stages: str -> Stage
var messages: Set[Message]

action prepares(p: str): bool = all {
  stages.get(p) == Working,                                // guard
  stages' = stages.put(p, Prepared),                       // assignment to the next state
  messages' = messages.union(Set(ParticipantPrepared(p)))
}

invariant consistency = tuples(participants, participants).forall(((p1, p2)) =>
  not(stages.get(p1) == Committed and stages.get(p2) == Aborted))
observation allCommitted = participants.forall(p => stages.get(p) == Committed)  // must be reachable
run successTest = init.then(preparation("p1")).then(preparation("p2"))
  .then(preparation("p3")).then(commitment)               // a scenario, run as a test
```

The mode checker rejects state updates outside an action (real, Quint ADR004; more on [type-system](type-system.md#quint-modes-are-an-effect-system)):

```
test.qnt:4:3 - error: [QNT200] def operators may only read state variables, but operator `bar` updates variables 'x'. Use action instead.
4:   def bar(y) = x' = y
```

### One spec, several engines, and proofs when the instance is not enough

The same Quint file runs in a random simulator, a bounded SMT checker, TLC, and Lean (sketch: flags from Quint's CLI manual and the proof file's header; not run):

```sh
quint run    two_phase_commit.qnt --main two_phase_commit_3            # random traces, seed printed
quint verify two_phase_commit.qnt --main two_phase_commit_3            # Apalache, all runs <= 10 steps
quint verify --backend tlc two_phase_commit.qnt --main two_phase_commit_3   # every reachable state
quint verify two_phase_commit.qnt --backend veil --main two_phase_commit \
  --proofs two_phase_commit_proofs.lean --invariants consistency      # Lean proof, any number of participants
```

TLA+'s own proof system, TLAPS, checks hierarchical proofs whose leaves go to SMT, Zenon, Isabelle or a temporal-logic prover:

```tla
\* (real, tlaplus/Examples DieHard/DieHard_proof.tla, abridged)
THEOREM TypeCorrect == Spec => []TypeOK
<1>1. Init => TypeOK
  BY DEF Init, TypeOK
<1>2. TypeOK /\ [Next]_<<big, small>> => TypeOK'
  <2>. SUFFICES ASSUME TypeOK, [Next]_<<big, small>>  PROVE TypeOK'
    OBVIOUS
  <2>. USE DEF TypeOK
  <2>1. CASE FillSmallJug
    BY <2>1 DEF FillSmallJug
  \* ... one CASE per action, plus CASE UNCHANGED <<big, small>>
<1>. QED  BY <1>1, <1>2, PTL DEF Spec
```

Each route means something different: a simulator "OK" is no evidence, TLC is exhaustive for one instance, Apalache for k steps, and only TLAPS or Lean cover every instance ([verification](verification.md#what-each-verdict-means)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| The shortest trace to a design bug, including 35-step interleavings | Exhaustive breadth-first search of every reachable state | Only for a small fixed instance (2–3 processes, 1–3 values); state explosion past that |
| One notation for system, property and refinement | A spec is a temporal formula; correctness and refinement are implication | Untyped set theory; type errors surface as invariant violations |
| Design-level confidence before code exists | Atomicity, failures and message loss are modelled explicitly | The spec is a separate artifact; nothing checks the code against it |
| A typed, familiar surface (Quint) with tests, REPL and LSP | Types, modes and `run` scenarios over the same logic | 0.x churn; no refinement, no recursion, weak strings |
| Proofs for every instance when needed | TLAPS and Quint's Lean backend | Expert effort; induction invariants are written by hand |
| Learnable in weeks | Small core (sets, functions, actions); "exhaustively testable pseudo-code" | Liveness and fairness take real study; few users check them |

## Where it falls short

- The spec is not the code; every published case study reports drift between them ([verification](verification.md#connecting-a-spec-to-an-implementation)).
- Verdicts are bounded: TLC covers one finite instance, Apalache k steps, and TLC's "no error" carries a fingerprint-collision probability ([verification](verification.md#what-each-verdict-means)).
- State explosion ends projects; MongoDB abandoned trace checking after detail grew a model from 42,034 to 371,368 states ([practice](practice.md#mongodb-2020)).
- TLA+ has no types; Apalache retrofitted them in comments and calls its record typing unsound ([type-system](type-system.md#apalaches-snowcat-types-in-comments)).
- Strings are near-useless in every tool, and Quint has no recursion ([type-system](type-system.md#numbers-and-text)).
- The `.cfg` file can substitute definitions, so the checked model can silently differ from the spec ([metaprogramming](metaprogramming.md#the-configuration-file-as-a-second-substitution-layer)).
- Checkers have bugs: FuzzTLA found incorrect verdicts in TLC and Apalache in 2026 ([verification](verification.md#what-each-verdict-means)).
- LLMs write specs that pass TLC but behave differently from the intended design more often than not ([practice](practice.md#llms-writing-specs)).

## Try reading this

Lamport's two-phase commit, the standard teaching example: a constant set of resource managers, a transaction manager, a message set that only grows ("message soup"), one action per protocol step, a type invariant, and a refinement claim against the abstract `TCommit` spec.

```tla
\* (real, tlaplus/Examples specifications/transaction_commit/TwoPhase.tla; comments removed, two actions elided)
------------------------------- MODULE TwoPhase -----------------------------
CONSTANT RM
VARIABLES rmState, tmState, tmPrepared, msgs

Message == [type : {"Prepared"}, rm : RM]  \cup  [type : {"Commit", "Abort"}]

TPTypeOK ==
  /\ rmState \in [RM -> {"working", "prepared", "committed", "aborted"}]
  /\ tmState \in {"init", "committed", "aborted"}
  /\ tmPrepared \subseteq RM
  /\ msgs \subseteq Message

TPInit ==
  /\ rmState = [rm \in RM |-> "working"]
  /\ tmState = "init"
  /\ tmPrepared   = {}
  /\ msgs = {}
-----------------------------------------------------------------------------
TMRcvPrepared(rm) ==
  /\ tmState = "init"
  /\ [type |-> "Prepared", rm |-> rm] \in msgs
  /\ tmPrepared' = tmPrepared \cup {rm}
  /\ UNCHANGED <<rmState, tmState, msgs>>

TMCommit ==
  /\ tmState = "init"
  /\ tmPrepared = RM
  /\ tmState' = "committed"
  /\ msgs' = msgs \cup {[type |-> "Commit"]}
  /\ UNCHANGED <<rmState, tmPrepared>>

TMAbort ==
  /\ tmState = "init"
  /\ tmState' = "aborted"
  /\ msgs' = msgs \cup {[type |-> "Abort"]}
  /\ UNCHANGED <<rmState, tmPrepared>>

RMPrepare(rm) ==
  /\ rmState[rm] = "working"
  /\ rmState' = [rmState EXCEPT ![rm] = "prepared"]
  /\ msgs' = msgs \cup {[type |-> "Prepared", rm |-> rm]}
  /\ UNCHANGED <<tmState, tmPrepared>>

RMRcvCommitMsg(rm) ==
  /\ [type |-> "Commit"] \in msgs
  /\ rmState' = [rmState EXCEPT ![rm] = "committed"]
  /\ UNCHANGED <<tmState, tmPrepared, msgs>>

\* RMChooseToAbort(rm) and RMRcvAbortMsg(rm) have the same shape, setting "aborted"

TPNext ==
  \/ TMCommit \/ TMAbort
  \/ \E rm \in RM :
       TMRcvPrepared(rm) \/ RMPrepare(rm) \/ RMChooseToAbort(rm)
         \/ RMRcvCommitMsg(rm) \/ RMRcvAbortMsg(rm)
-----------------------------------------------------------------------------
TPSpec == TPInit /\ [][TPNext]_<<rmState, tmState, tmPrepared, msgs>>
THEOREM TPSpec => []TPTypeOK
-----------------------------------------------------------------------------
TC == INSTANCE TCommit
THEOREM TPSpec => TC!TCSpec
=============================================================================
```

```tla
\* (real, TwoPhase.cfg) r1, r2, r3 are model values: distinct uninterpreted constants
CONSTANT RM = {r1, r2, r3}
INVARIANT TPTypeOK
SPECIFICATION TPSpec
```

Things to notice: `[RM -> S]` is the set of all functions from `RM` to `S`; `[f EXCEPT ![k] = v]` is functional update; `\E rm \in RM : ...` inside `Next` is nondeterministic choice of which manager acts; every action lists what it leaves `UNCHANGED`; the `THEOREM`s are claims TLC can check on this instance and TLAPS can prove for all (`TwoPhase_proof.tla` in the same directory).

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of TLA+ (ASCII and Unicode), the TLC `.cfg` file, PlusCal and Quint, with code |
| [assessment](assessment.md) | Status, what a new language could take or leave, open questions, sources |
| [type-system](type-system.md) | Untyped set theory and levels, Apalache's Snowcat types, Quint's types, rows, sums and modes |
| [metaprogramming](metaprogramming.md) | Operators as macros, `INSTANCE` substitution, `.cfg` overrides, Java overrides, PlusCal translation, Quint's Lean elaborator |
| [effects](effects.md) | Actions, nondeterminism, interleaving, stuttering, fairness, message soup, Choreo's effects as data |
| [runtime](runtime.md) | How TLC, Apalache, the Quint evaluators and the 2026 Rust/GPU checkers work, ITF traces, performance |
| [memory](memory.md) | No memory model in specs; the checkers' memory: fingerprints, disk queues, symmetry, state explosion |
| [verification](verification.md) | Invariants, liveness, refinement, TLC vs Apalache vs TLAPS vs Lean, inductive invariants, connecting specs to code |
| [tooling](tooling.md) | CLIs, VS Code, REPLs, tests, community specs, CI, agent skills, stability policies |
| [practice](practice.md) | What engineers at AWS, MongoDB, Microsoft and Informal Systems actually specified, and LLMs writing specs |
