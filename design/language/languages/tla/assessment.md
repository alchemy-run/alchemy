# TLA+, PlusCal and Quint: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

TLA+ is Leslie Lamport's specification language. A spec describes a system as an initial-state predicate plus a next-state relation, written in untyped set theory and the Temporal Logic of Actions (TLA). PlusCal is an algorithm language that translates to TLA+. Quint is a typed language with a programming-style syntax over the same logic, made at Informal Systems and now branded separately as Quint. None of the three is a programming language: specs are checked by model checkers (TLC, Apalache, and a growing set of new ones) or proved with TLAPS or, since November 2026, with Lean through Quint's Veil backend. They are in our set because `crates/symbolic` does the same job as these model checkers, already emits TLA+ for one of its engines, and because a decade of industrial use (AWS, Microsoft, MongoDB, Informal Systems) is the best evidence we have of what engineers will actually specify. This page gives the status, one representative spec in all three surfaces, the core ideas, and what a new language could take or leave. Back to the [language index](../../README.md).

| | |
| --- | --- |
| What | Specification languages for state machines: TLA+ (untyped set theory + TLA), PlusCal (imperative surface, translated to TLA+), Quint (typed surface, translated to TLA+ or to Lean) |
| Who | TLA+ and PlusCal: Leslie Lamport; tools now governed by the TLA+ Foundation (Linux Foundation). TLC: Yuan Yu, later Markus Kuppe and others. Apalache: Igor Konnov, Jure Kukovec, Thanh-Hai Tran (TU Wien, Informal Systems), moved to the TLA+ Foundation. TLAPS: Microsoft Research–Inria. Quint: Informal Systems (Gabriela Moreira, Igor Konnov and others), now under the `quint-co` GitHub organization and the quint.sh site |
| History | TLA logic 1994; TLA+ and *Specifying Systems* 2002; TLC 1999–; PlusCal 2009; TLAPS 2008–; Apalache 2018–; Quint 2022– |
| Licence | TLA+ tools MIT; TLAPS BSD-2; Apalache Apache-2.0; Quint Apache-2.0 |
| Read for this page | Quint repo at `6cd3bec` (2026-12-19) incl. all docs, ADRs, RFCs, posts, CHANGELOG, `lean/` and `evaluator/` READMEs; Apalache repo at `3fd4af6` (2026-12-14) docs; tlaplus repo at `7c00e6c` (2026-12-15) docs and source; tlapm repo docs and examples; tlaplus/Examples; papers listed in [Sources](#sources) |

## Status as of 2026-12-20

| Tool | Current release (verified) | Notes |
| --- | --- | --- |
| TLC + SANY + PlusCal translator (`tla2tools.jar`) | v1.8.0 "Clarke", marked Latest on GitHub, tag on commit `7c00e6c` of 2026-12-15 | The README says every master commit is built and uploaded to the 1.8.0 release, so "1.8.0" is effectively a rolling channel; the Eclipse Toolbox is "no longer actively maintained" and users are pointed at the VS Code extension |
| Apalache | 0.63.0 (2026-11-09) | Java 21+ since 0.62.0; Z3 default, cvc5 experimental; README: "has moved to TLA+ Foundation" (Informal Systems funding listed for 2020–2024) |
| TLAPS (`tlapm`) | Last versioned release 1.4.5 (2020); development builds published as a "1.6.0 rolling pre-release" (2026-12-18) | Backends: Z3/cvc5 (SMT), Zenon, Isabelle/TLA+, LS4 for propositional temporal logic |
| Quint | v0.35.0 (2026-11-27); unreleased changes on `main` | Rust evaluator default for `run`/`test` since v0.31.0 (2026-02); TLC backend since v0.31.0; Veil (Lean 4) backend since v0.35.0 |
| New TLC-compatible checkers | warpspec 0.5.0 (beta, Rust, CPU/GPU), everystate 0.4.12 (Rust/Wasm), plus tlx, tla-rs, IronTLA, Manyan, ttla | Listed in the TLA+ Foundation's FuzzTLA findings table of 2026-12-19; see [runtime](runtime.md#the-2026-wave-of-new-checkers) |

The ecosystem is more active in late 2026 than at any time before: a differential-testing project funded by the TLA+ Foundation reports 110 issues found in TLC, Apalache, SANY and Manyan between August and December 2026 (Konnov, arXiv 2612.06013), several independent Rust checkers appeared, and Quint added a proof path through Lean. Most of this activity is explained in its own sources by AI: LLMs now write and check specs, so checker bugs and checker speed matter more ([practice](practice.md#llms-writing-specs)).

## One spec, three surfaces

Two-phase commit is the standard example. The TLA+ original is in tlaplus/Examples (`transaction_commit/TwoPhase.tla`); Quint's port follows it.

**TLA+ (sketch, abridged from the structure of `TwoPhase.tla`; not copied).** State is a few variables, `Init` constrains them, `Next` is a disjunction of actions, and `Spec` is the temporal formula that ties them together.

```tla
---- MODULE TwoPhaseSketch ----
CONSTANT RM                      \* the resource managers (any set)
VARIABLES rmState, tmState, tmPrepared, msgs

Init == /\ rmState = [r \in RM |-> "working"]
        /\ tmState = "init"
        /\ tmPrepared = {}
        /\ msgs = {}

RMPrepare(r) == /\ rmState[r] = "working"
                /\ rmState' = [rmState EXCEPT ![r] = "prepared"]
                /\ msgs' = msgs \cup {[type |-> "Prepared", rm |-> r]}
                /\ UNCHANGED <<tmState, tmPrepared>>

TMCommit == /\ tmState = "init"
            /\ tmPrepared = RM
            /\ tmState' = "committed"
            /\ msgs' = msgs \cup {[type |-> "Commit"]}
            /\ UNCHANGED <<rmState, tmPrepared>>
\* ... TMRcvPrepared, TMAbort, RMChooseToAbort, RMRcvCommitMsg, RMRcvAbortMsg

Next == TMCommit \/ \E r \in RM : RMPrepare(r) \/ ...
Spec == Init /\ [][Next]_<<rmState, tmState, tmPrepared, msgs>>

Consistent == \A r1, r2 \in RM : ~(rmState[r1] = "aborted" /\ rmState[r2] = "committed")
====
```

**Quint (real, abridged from `examples/classic/distributed/TwoPhaseCommit/two_phase_commit.qnt`).** Types are declared, an assignment is written `x' = e`, actions are combined with `all`/`any`, and nondeterminism is `nondet p = S.oneOf()`.

```quint
module two_phase_commit {
  const participants: Set[str]

  type Stage = Working | Prepared | Committed | Aborted
  type Message =
    | CoordinatorAbort
    | CoordinatorCommit
    | ParticipantPrepared(str)

  var stages: str -> Stage
  var coordinatorStage: Stage
  var votes: Set[str]
  var messages: Set[Message]

  action prepares(p: str): bool = all {
    stages.get(p) == Working,
    stages' = stages.put(p, Prepared),
    messages' = messages.union(Set(ParticipantPrepared(p)))
  }

  action decidesOnCommit = all {
    coordinatorStage == Working,
    votes == participants,
    coordinatorStage' = Committed,
    messages' = messages.union(Set(CoordinatorCommit))
  }
  // ... receivesVote, decidesOnAbort, aborts, commits, step

  /// No participant commits while another aborts
  invariant consistency = tuples(participants, participants).forall(((p1, p2)) =>
    not(stages.get(p1) == Committed and stages.get(p2) == Aborted)
  )

  /// Every participant has committed
  observation allCommitted = participants.forall(p => stages.get(p) == Committed)
}

module two_phase_commit_3 {
  import two_phase_commit(participants = Set("p1", "p2", "p3")).*
}
```

**PlusCal (real, from `test-model/dekker.tla` in the tlaplus repo; a different algorithm, because PlusCal is about processes and labels).** Labels mark the atomic steps; the translator generates one TLA+ action per label and a `pc` variable.

```tla
(*--algorithm dekker
variables flag = [t \in Threads |-> FALSE], next_thread \in Threads;
fair process thread \in Threads
begin
  P1: flag[self] := TRUE;
  P2:
    while \E t \in Threads \ {self}: flag[t] do
      P2_1:
        if next_thread /= self then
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

The same Quint spec is checked four ways, by command (sketch: flags as documented in the CLI manual and `two_phase_commit_proofs.lean`; not run):

```sh
quint run two_phase_commit.qnt --main two_phase_commit_3            # random simulation (Rust evaluator)
quint verify two_phase_commit.qnt --main two_phase_commit_3         # Apalache: bounded, SMT, default 10 steps
quint verify --backend tlc two_phase_commit.qnt --main two_phase_commit_3   # TLC: exhaustive, explicit-state
quint verify two_phase_commit.qnt --backend veil --main two_phase_commit \
  --proofs two_phase_commit_proofs.lean --invariants consistency    # Lean proof for every set of participants
```

The last line is the newest: the repo ships `two_phase_commit_proofs.lean`, a 48-line Lean proof that `consistency` holds in every reachable state for every value of `participants`, checked "on Lean's standard axioms alone" ([verification](verification.md#quint-and-lean-proofs-through-veil)).

## Core ideas

### A system is one formula

In TLA+, a specification is a single temporal formula `Init /\ [][Next]_vars /\ Fairness`. Correctness is implication: `Spec => Property`, and "implementation refines specification" is also implication, `Impl => Abstract!Spec` ([verification](verification.md#refinement-is-implication)). There is no separate language for programs, properties and refinements.

### State machines, not programs

Every spec is a state machine: variables, an initial predicate, and a next-state relation built from actions. Concurrency is interleaving of actions; nondeterminism is existential quantification (`\E x \in S`) or Quint's `nondet`. This is the same shape as a Domain aggregate (`decide` + `evolve`) or an Alchemy reconcile loop ([effects](effects.md#actions-are-relations-between-two-states)).

### Stuttering makes refinement compositional

`[Next]_vars` allows steps that change nothing. Because every spec admits stuttering, a low-level spec with more steps can implement a high-level one without the high-level spec knowing how many internal steps there are ([effects](effects.md#stuttering)).

### Safety first, liveness rarely

Industry users write invariants. Quint's docs: "In the far majority of Quint usage, writing only invariants is enough. Temporal properties are only needed for specific scenarios, so definitely don't start with those." AWS's 2014 report lists one case where a liveness bug was missed "as we did not check liveness" ([practice](practice.md#aws-20142015)).

### Types bolted on, then designed in

TLA+ is untyped; type errors are caught as invariant violations (`TypeOK`). Apalache added type annotations in comments (`\* @type: Int -> Set(Int);`). Quint makes types mandatory for variables and constants and adds a separate *mode* system (`pure def`, `def`, `action`, `temporal`) that is an effect system in all but name ([type-system](type-system.md#quint-modes-are-an-effect-system)).

### Exhaustive within bounds; proofs are separate

Model checkers verify a fixed finite instance (TLC) or all executions up to k steps (Apalache). Proofs for all instances need TLAPS (hand-written hierarchical proofs) or Quint's Lean path. "Checked for N=3, proved for all N" is the normal two-tier workflow ([verification](verification.md#what-each-verdict-means)).

### The spec is not connected to the code

AWS, 2014: "How do we know that the executable code correctly implements the verified design? The answer is that we don't." Most of the last decade's work (model-based testing, trace validation, Quint Connect) is about narrowing that gap ([verification](verification.md#connecting-a-spec-to-an-implementation)).

## What to take (options)

| Idea | Where it would fit | Cost or caveat |
| --- | --- | --- |
| A mode/effect lattice that separates pure, state-reading, nondeterministic, state-updating and temporal code (Quint) | Effect rows ([design §7](../../design.md#7-effects-errors-handlers-layers)); a verified fragment as a "mode" | Quint keeps effects out of types to stay simple; a dependent language would put them in types |
| `nondet x = oneOf(S)` as a first-class effect that the simulator samples, the model checker enumerates and the SMT encoder makes symbolic | One handler signature, three engines (interpreter/search, walk, prover) as in [design §10](../../design.md#10-verification-engines) | The same program must avoid constructs only one engine supports (Quint's `allLists`, `Seq(S)`) |
| `invariant` / `observation` / `run` declarations, collected by name | Laws, reachability witnesses, scenario tests | `observation` is not liveness, and Quint says so |
| Inductive-invariant checking as three bounded queries (init, step, implication) | `Proved` verdicts without induction tactics | User must write the strengthened invariant; [Quint's Veil backend](verification.md#quint-and-lean-proofs-through-veil) can synthesize some with UPDR |
| ITF traces (JSON) with `mbt::actionTaken` and `mbt::nondetPicks` | Counterexamples as replayable, typed data ([§1.4](../../design.md#14-crossing-between-real-code-and-the-engine)) | Requires a canonical encoding of every type |
| Trace validation: implementation logs replayed as a constrained model check | Checking deployed Alchemy runtimes against Domain models | Logs need careful atomicity; partial logs blow up BFS ([verification](verification.md#trace-validation)) |
| Spec-to-Lean translation keeping one source for simulation, model checking and proof | The same program feeding `Checked` and `Proved` | Lean proofs over translated code are still hand-written by experts or agents |
| Symmetry reduction declared by the user | Large-state search over interchangeable ids | Unsound for liveness in TLC (TLC warns) |
| "Exhaustively testable pseudo-code" as the pitch | Docs and onboarding | Marketing, but AWS found it decisive |

## What to leave (options)

| Choice | Why it is a poor fit |
| --- | --- |
| Untyped set theory (TLA+) | Type errors found only by `TypeOK` violations; Apalache had to retrofit types; Quint's docs call the earlier no-types choice "a bad idea" |
| Specs as a separate artifact from the code | Every case study names drift; Alchemy's requirement is "the code the prover reasons about is the code that runs" ([§1.4](../../design.md#14-crossing-between-real-code-and-the-engine)) |
| No recursion (Quint, Apalache) | Simplifies encoding; a dependent language needs structural recursion for proofs |
| Fixed small constants for checking (N=3) | Gives `Checked` only for that instance |
| TLAPS's backend trust model (Zenon/Isabelle/SMT obligations, no single small kernel) | Our [§9.2](../../design.md#92-trust) wants named trust per external decision |
| Strings as uninterpreted constants (Apalache) | Our requirement for `Text` is faithful semantics |
| `CHOOSE` (deterministic but unspecified choice) | Quint removed `CASE` because overlapping arms resolve through `CHOOSE`; a canonical-form language has no use for it |

## Questions it raises

1. **One program, three engines.** Quint runs the same spec in a random simulator, an SMT bounded checker, an explicit-state checker and Lean. Is our language's interpreter/search/prover split ([design §10](../../design.md#10-verification-engines)) the same idea, and which constructs do we refuse so that all engines agree?
2. **Should `nondet` be an effect?** In Quint it is a mode (`Non-determinism`) between `State` and `Action`. In our language it could be a handler: the simulator handles it with a seeded random choice, the explicit search with enumeration, the prover with a fresh symbolic variable.
3. **Where does the model end and the code begin?** TLA+ users write a model separate from the code and then fight drift. Alchemy's Domain models are the code. Does that remove the need for trace validation, or does the deployed runtime (queues, retries, the cloud) still need a model-vs-log check?
4. **Liveness.** Almost no industrial user checks liveness; `crates/symbolic` checks `eventually` "once nothing is scheduled". Is fairness worth putting in the core, or does a reachability `observation` plus bounded `eventually` suffice ([open question 12](../../design.md#open-question-12-concurrency-in-the-verifier))?
5. **What does `Checked` mean with fingerprints?** TLC stores 64-bit fingerprints and reports a probability that it missed states. Our `Checked` verdict ([design §3](../../design.md#3-principles)) says "exhaustive within stated bounds": should it carry that probability?
6. **Trust in model checkers.** FuzzTLA found incorrect verdicts in TLC and Apalache in 2026. Should a `Checked` verdict from an external checker (warpspec, everystate, as `crates/symbolic`'s `tla` engine uses) be cross-checked by a second engine?

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md) is the code-first tour and [syntax.md](syntax.md) the syntax reference
- [type-system.md](type-system.md): TLA+'s untyped set theory, levels, Apalache's Snowcat types, Quint's types (records with rows, sum types, maps, no recursion) and modes as an effect system
- [metaprogramming.md](metaprogramming.md): operators as macros, `INSTANCE` with substitution, PlusCal as a translated surface, Quint flattening, `TLCGet`/Java overrides, scorecard
- [effects.md](effects.md): actions, nondeterminism, interleaving, stuttering, fairness; Choreo's effects as data
- [runtime.md](runtime.md): TLC (BFS, fingerprints, disk queues, simulation, liveness), Apalache (assignments, symbolic transitions, SMT encoding), the Quint simulators, the 2026 checkers, performance evidence
- [verification.md](verification.md): properties, refinement, TLC/Apalache/TLAPS/Quint+Lean, inductive invariants, connecting specs to code, what each verdict means
- [tooling.md](tooling.md): CLIs, VS Code, Toolbox, Quint REPL/LSP, ITF, CI use, community specs, agent skills
- [memory.md](memory.md): the memory story of a model checker (state explosion, fingerprints, symmetry, disk-backed queues) under the fixed outline
- [practice.md](practice.md) (extra page): what engineers actually specified at AWS, MongoDB, Microsoft (Cosmos DB, CCF), Informal Systems, and the 2025–2026 evidence on LLMs writing specs

Related: [typescript-effect overview](../typescript-effect/overview.md) (what Alchemy is today), [Wing phases](../wing/phases.md), [Lean 4 verification](../lean4/verification.md), [perspectives/verification.md](../../perspectives/verification.md), [design.md](../../design.md).

## Sources

All fetched or cloned 2026-12-20 unless stated.

- Quint repository, shallow clone at `6cd3bec` (2026-12-19), https://github.com/informalsystems/quint (now `quint-co/quint`): README, CHANGELOG (v0.14–v0.35 and unreleased), `docs/content/docs/*` (language manual `lang.md`, CLI manual `quint.md`, FAQ, design principles, model checkers, simulator, checking properties, model-based testing), ADR001–ADR008, RFC001, RFC007, `docs/content/choreo/*`, `docs/content/posts/*` (llm_era, quint_connect, inductive_invariants, soup and others), `lean/README.md`, `evaluator/README.md`, `skills/*/SKILL.md`, `examples/` — status, syntax, all Quint snippets
- Quint site https://quint.sh/ — organization, Quint Studio
- Apalache repository at `3fd4af6` (2026-12-14), https://github.com/apalache-mc/apalache: README, CHANGES.md, `docs/src` (theory, principles, assignments, invariants, features, known issues, Snowcat tutorial, variants, ADR-014, PDR-017 temporal)
- tlaplus repository at `7c00e6c` (2026-12-15), https://github.com/tlaplus/tlaplus: README, `general/docs/current-tools.md`, `changelogs/ch1_8_0.md`, TLC source (`tlc2/output/MP.java`, `tlc2/util/FP64.java`), `test-model/dekker.tla`, `DieHard.tla`; release list https://github.com/tlaplus/tlaplus/releases
- tlapm repository (shallow clone 2026-12-20), https://github.com/tlaplus/tlapm: README, `examples/Euclid.tla`, `doc/web` (Unsupported features, Tactics, What's new); release list https://github.com/tlaplus/tlapm/releases
- tlaplus/Examples (shallow clone), https://github.com/tlaplus/Examples: `SpecifyingSystems/*` (HourClock, LiveHourClock, CachingMemory), `Paxos/`, `KeyValueStore/`, `TLC/TLCMC.tla`
- Newcombe et al., "Use of Formal Methods at Amazon Web Services" (2014 tech report; CACM 2015 as "How Amazon Web Services Uses Formal Methods"), https://lamport.azurewebsites.net/tla/formal-methods-amazon.pdf — table of systems, quotes
- Davis, Hirschhorn, Schvimer, "eXtreme Modelling in Practice", PVLDB 13(9), 2020, https://arxiv.org/abs/2006.00915 — MongoDB numbers
- Brooker, Desai, "Systems Correctness Practices at Amazon Web Services", ACM Queue 22(6) 2024 / CACM 68(6) 2025, https://dl.acm.org/doi/10.1145/3729175 — only search snippets were readable (403 on full text)
- Remaining sources are listed on [practice](practice.md#sources), [verification](verification.md#sources) and [runtime](runtime.md#sources).
- In this repo: `crates/symbolic/README.md` (the `tla` engine), [design.md](../../design.md), [README.md](../../README.md)
