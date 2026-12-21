# TLA+, PlusCal and Quint: verification

This is the core page. A TLA+ or Quint spec is a state machine plus properties: invariants (safety, checked state by state), action properties (checked step by step), temporal properties (liveness, needing fairness) and refinement (one spec implements another). Four routes check them, each giving a different guarantee: TLC enumerates every reachable state of a fixed finite instance; Apalache encodes all executions up to k steps (or one inductive step) into SMT; Quint's simulator samples random executions; and proofs for every instance go through TLAPS (hierarchical proofs discharged by Z3, Zenon, Isabelle, LS4) or, since Quint v0.35.0 (2026-11-27), through Lean 4 and the Veil framework. Connecting a spec to running code is a separate problem with its own tools: model-based testing, trace validation, and manual review. Published experience says the connection is where most effort and most failures are. Back to [overview](overview.md). Industrial case studies are on [practice](practice.md); how the checkers work inside is on [runtime](runtime.md).

Terms used on this page:

- **Invariant**: a state predicate that must hold in every reachable state.
- **Inductive invariant**: an invariant `I` such that `Init => I` and `I /\ Next => I'`; it can be checked by looking at one step from an arbitrary `I`-state instead of exploring reachable states.
- **Safety property**: "nothing bad happens"; a violation has a finite counterexample.
- **Liveness property**: "something good eventually happens"; a violation is an infinite behavior, shown as a lasso (a prefix plus a loop).
- **Refinement**: `Impl => Abstract`, usually via a refinement mapping that expresses the abstract variables as functions of the concrete ones.
- **Bounded model checking (BMC)**: checking all executions up to a fixed length k.
- **Counterexample**: a trace (sequence of states) that violates the property.

---

## Properties

### Invariants (safety)

Most real specs check only invariants. A type invariant comes first; then the property that matters.

```quint
// (real, two_phase_commit.qnt)
/// No participant commits while another aborts
invariant consistency = tuples(participants, participants).forall(((p1, p2)) =>
  not(stages.get(p1) == Committed and stages.get(p2) == Aborted)
)
```

```tla
\* (real, MCKVsnap.cfg in tlaplus/Examples) TLC reads properties from a config file
INVARIANTS
    TypeOK
    SnapshotIsolation
```

### Action properties and trace invariants

A property of every step: `[][P]_v` in TLA+, `always(P.orKeep(v))` in Quint (since v0.33.0 `orKeep` accepts `next`). Apalache checks "action invariants" and "trace invariants", the latter taking the whole history as a sequence; its docs recommend "using trace invariants for testing, as they are too powerful. For verification, you should use temporal properties."

```quint
// (real, lang.md) if the owner of a credit changes, the new owner accepted an offer
temporal ValidChange(c) = {
  val co = owner.get(c)
  temporal nextCo = next(owner).get(c)
  co != nextCo implies Accept(co, nextCo, c)
}
temporal validChange = always(Credits.forall(c => ValidChange(c)).orKeep(owner))
```

### Liveness

Needs fairness ([effects](effects.md#fairness-and-liveness)). Counterexamples are lassos; ITF encodes them with a `loop` index.

```tla
\* (real, LiveHourClock.tla)
LSpec == HC /\ WF_hr(HCnxt)
AllTimes == \A n \in 1..12 : []<>(hr = n)
```

### Reachability: observations and witnesses

The mirror image of an invariant: "some reachable state satisfies P". Quint added the `observation` keyword in v0.34.0 (2026-11-22); a model checker searches for one by checking `not(O)` as an invariant and treating a counterexample as success. It is the main sanity check against vacuous specs (a spec whose actions are never enabled satisfies every invariant).

```quint
// (real, two_phase_commit.qnt)
observation allCommitted = participants.forall(p => stages.get(p) == Committed)
```

The Fast Tendermint case study used the same idea at scale: "We specified a version with **too many Byzantine nodes**. In this model, disagreement should be *possible*. If it's not, we're making unrealistic assumptions in our model" (Quint blog, "Reliable Software in the LLM Era").

## Refinement is implication

TLA+'s central idea: a lower-level spec implements a higher-level one when its formula implies the higher one under a substitution of variables. `INSTANCE ... WITH` performs the substitution.

```tla
\* (real, tlaplus/Examples Paxos/Paxos.tla) Paxos implements the Voting spec
V == INSTANCE Voting
THEOREM Spec => V!Spec
```

```tla
\* (real, SpecifyingSystems/CachingMemory/WriteThroughCache.tla)
LM == INSTANCE Memory
THEOREM Spec => LM!Spec
```

TLC checks a refinement by treating `V!Spec` as a temporal property of the concrete spec (`PROPERTY VotingSpecBar` in `MCPaxos.cfg`). Stuttering makes this compose: concrete steps that do not change the abstract variables are abstract stuttering steps. Hidden (internal) variables use temporal existential quantification `\EE`, which no model checker supports:

```tla
\* (real, SpecifyingSystems/CachingMemory/Memory.tla)
Inner(mem, ctl, buf) == INSTANCE InternalMemory
Spec == \EE mem, ctl, buf : Inner(mem, ctl, buf)!ISpec
```

Quint deliberately omits refinement constructs: "We do not allow for parameterized instances. They are only needed for reasoning about variable hiding and refinement proofs. In this case, you would be better off with TLA+ and TLAPS" (lang.md). The Cosmos DB work used refinement to show that older Cosmos DB specs "yield only a subset of the new spec's behaviours" and that strong consistency refines a linearizability spec ([practice](practice.md#microsoft-azure-cosmos-db-and-ccf)).

## TLC: explicit-state checking

TLC computes the reachable states of one finite instance by breadth-first search (default), stores a 64-bit fingerprint of each state, and checks invariants on each new state and temporal properties on the state graph. Constants are fixed in a `.cfg` file; infinite sets must be replaced.

```tla
\* (real, MCWriteThroughCache.cfg, Specifying Systems examples) a "model" is constants + properties
CONSTANTS
  Proc = {p1, p2}
  Adr = {a1}
  Val = {v1, v2}
  QLen = 1
\* "You should try enlarging the model gradually to see how quickly the set of states 'explodes'."
```

What a successful run says (real message template, `tlc2/output/MP.java`):

```
Model checking completed. No error has been found.
  Estimates of the probability that TLC did not check all reachable states
  because two distinct states had the same fingerprint:
  calculated (optimistic):  %1%
  based on the actual fingerprints:  %2%
```

TLC's "verified" is therefore probabilistic in a precise, reported way: two distinct states with the same 64-bit fingerprint make TLC skip one ([memory](memory.md#3-who-frees-and-when)). Other modes:

| Mode | Flag | Guarantee |
| --- | --- | --- |
| BFS model checking | default | All reachable states of the instance (modulo fingerprint collisions); shortest counterexample |
| Depth-first, iterative deepening | `-dfid n` | All states to depth n |
| Simulation | `-simulate num=N`, `-depth d` | Random behaviors; "action coverage" graphs (`stats=full`) |
| Liveness | `-lncheck default/final` | Checked on the state graph |
| Symmetry | `SYMMETRY Perms` in `.cfg` | Fewer states; TLC warns it "might cause TLC to miss violations of the stated liveness properties" |
| Constraints | `CONSTRAINT`, `ACTION_CONSTRAINT` | Bounds the search (e.g. `Len(log) <= 3`); outside the constraint nothing is checked |
| Trace dumps | `-dumpTrace json file` | Counterexample as JSON (and `tla`, `dot`, `cbor`...) |

TLC accepts a *view* (`VIEW`) that abstracts each state before fingerprinting, and `POSTCONDITION` to check something after the search, which trace validation uses ([below](#trace-validation)).

## Apalache: symbolic bounded checking

Apalache translates `Init` and each symbolic transition to SMT (Z3 by default, cvc5 experimental) and asks for an execution of length ≤ k that violates the invariant (real, "Five minutes of theory"):

```tla
[[Init(s_0)]] /\ [[A_1(s_0, s_1)]] /\ ... /\ [[A_1(s_(k-1), s_k)]]
\* plus the negated invariant:
[[~Inv(s_0)]] \/ ... \/ [[~Inv(s_k)]]
```

"Importantly, the values for the states `s_0`, ..., `s_k` are not enumerated as in TLC, but have to be found by the SMT solver." Consequences: large integer domains are fine (Apalache supports `\E x \in Int` where it is not "under `\A` and `~`", per its features page), but every result holds only up to `--max-steps` (Quint default 10): "If someone checked the above model with `--max-steps=1`, no violation would be found. When something is verified using Apalache, it is always verified for a certain bound" (Quint docs). Apalache also offers *symbolic simulation* (`--random-transitions`), which picks a random sequence of transitions and lets SMT choose the values.

### Inductive invariants: unbounded proofs with a bounded checker

An inductive invariant turns BMC into a proof for the fixed instance. Quint's `--inductive-invariant` runs Apalache two or three times (real, CLI manual):

```sh
# 1. base case:   init=init,          invariant=ind_inv, max-steps=0
# 2. induction:   init=ind_inv,       invariant=ind_inv, step=step, max-steps=1
# 3. implication: init=ind_inv,       invariant=inv,     max-steps=0
quint verify file.qnt --inductive-invariant ind_inv --invariant inv
```

The catch is writing `ind_inv`. The 2PC example needs nine helper invariants (`stageDomain`, `votesSubset`, `votesSent`, `sentNotWorking`, `commitMsg`, `abortMsg`, `commitHasAllVotes`, `committedNeedsMsg`, `abortedPrepared`) to make `consistency` inductive. Quint's docs: "Finding the right inductive invariant requires expertise and creative insight... you must construct the strengthened invariant yourself, typically through an iterative process of trial and refinement." Each state variable must first be constrained to a domain ("`TypeOK`") or Apalache reports that a variable "is used before it is assigned".

Apalache's own claim (OOPSLA 2019, abstract): it was "the first symbolic model checker for TLA+", running "under the same assumptions as TLC" (fixed parameters, finite structures); its advantage over TLC was reported on examples with large state spaces, and TLC was faster on small ones (paper body, via search snippets; table not re-read).

## Quint's simulator

`quint run` executes the spec with random choices, checks invariants in every state, and reports a trace on violation. It is "not a verification tool, but it **can** find violations - sometimes faster than the model checker". Output "OK" means "**There might still be an issue**". Since v0.31.0 the default backend is a Rust evaluator that compiles expressions "into Rust closures", multi-threaded since v0.29.0. Output (real, `checking-properties.mdx`, colour codes removed):

```sh
$ quint run bank.qnt --invariants no_negatives accounts_match total_positive
...
[violation] Found an issue (34ms at 588 traces/second).
  ❌ total_positive
Use --seed=0x2165520c39f5b7d8 --backend=rust to reproduce.
error: Invariant violated
```

Every run prints a seed; `quint test` runs `run` definitions as unit tests. The documented workflow is simulator first, model checker later: "you get to the point where the simulator runs for a few hours and can't find any bug. Then it is the time to run a model checker".

## Proofs

### TLAPS

TLAPS checks hierarchical, structured proofs written in TLA+. Each leaf step is an obligation sent to backends in order (SMT with a 5 s timeout, then Zenon 10 s, then Isabelle `auto` 30 s, per the Tactics page); temporal steps use `PTL` (LS4). A real complete example from the tlapm repo:

```tla
\* (real, tlapm/examples/Euclid.tla, abridged)
InductiveInvariant ==
  /\ x \in Number
  /\ y \in Number
  /\ GCD(x, y) = GCD(M, N)

THEOREM InitProperty == Init => InductiveInvariant
  BY NumberAssumption DEF Init, InductiveInvariant

AXIOM GCDProperty3 == \A p, q \in Number : (p < q) => GCD(p, q) = GCD(p, q-p)

THEOREM NextProperty == InductiveInvariant /\ Next => InductiveInvariant'
<1> SUFFICES ASSUME InductiveInvariant, Next
             PROVE  InductiveInvariant'
  OBVIOUS
<1> USE DEF InductiveInvariant, Next
<1>1. (x < y) \/ (y < x)
  OBVIOUS
<1>a. CASE x < y
  <2>1. (y - x \in Number) /\ ~(y < x)
    BY <1>a DEF Number
  <2>2. QED
    BY <1>a, <2>1, GCDProperty3
<1>b. CASE y < x
  \* ... symmetric
<1> QED
  BY <1>1, <1>a, <1>b

THEOREM Correctness == Spec => []ResultCorrect
<1>1 InductiveInvariant /\ UNCHANGED <<x,y>> => InductiveInvariant'
  BY DEF InductiveInvariant
<1>2 Spec => []InductiveInvariant
  BY PTL, InitProperty, NextProperty, <1>1 DEF Spec
<1>3 InductiveInvariant => ResultCorrect
  BY GCDProperty1 DEF InductiveInvariant, ResultCorrect
<1> QED
  BY PTL, <1>2, <1>3
```

Three things stand out. The proof is the inductive-invariant method spelled out: init, step, implication, then `PTL` lifts it to `[]`. Facts about `GCD` are *axioms* in this example, so the theorem rests on them. And proof steps are checkable "if there is some backend verifier that accepts it"; the docs advise against "tailoring your proof to particular backends because your proofs will then become unmaintainable as TLAPS evolves".

Limits (real, "Unsupported features"): recursive operators are not supported; no reals; "`ENABLED`, `\cdot` (action composition), and many temporal operators are unsupported"; "When doing arithmetic, the back-end provers cannot do any reasoning that involves the division, modulus, or exponentiation operators." The site's home page says "The current release of TLAPS does not perform temporal reasoning" beyond what is needed for safety, while the repo README lists LS4 for propositional temporal logic and the 1.6.0 development line adds `ENABLED` handling (per its "What's new in version TBD" note; not tested here).

Trust: there is no single kernel. Each backend is trusted for the obligations it closes; SMT answers are trusted. (TLAPS papers describe Zenon emitting Isabelle-checkable proofs; not re-verified for this page.) Soundness bugs have occurred ("1.4.5: Fixes a soundness bug; users are told not to use v1.4.4").

The 2026 TLAPS-Bench (arXiv 2611.02849; Kuppe, Merz, Konnov, Newcombe among the authors) frames proofs as an AI task: 265 proof targets from 95 real-world specs; the best agent "proved 31 of 70 targets (44.3%)", newly proving properties of "cache coherence, Byzantine consensus, and write-ahead logs".

### Quint and Lean proofs through Veil

Quint v0.35.0 added `--backend veil`. `quint_module "spec.qnt"` elaborates a Quint spec into a Lean 4 Veil module: "its types become Lean types, its pure definitions Lean definitions, its state variables and actions a Veil module. From there, Veil's explicit-state model checker runs the spec, its SMT backend proves invariants inductive for every instance, and Lean proves whatever is left by hand" (`lean/README.md`). The 2PC example's proof is 48 lines:

```lean
-- (real, examples/classic/distributed/TwoPhaseCommit/two_phase_commit_proofs.lean, abridged)
quint_module "two_phase_commit.qnt" (main := two_phase_commit) (invariants := [consistency])

#gen_steps

theorem inv_init {ps} {th : Theory ps} {s} (h : Initial th s) : Inv ps s := by
  cases h
  constructor <;> grind

theorem inv_step {ps} {th : Theory ps} {s s'} (h : Inv ps s) (hs : Step th s s') : Inv ps s' := by
  rcases h with ⟨h0, h1, h2, h3, h4, h5, h6, h7⟩
  cases hs <;> constructor <;> grind

/-- `consistency` holds in every reachable state, for any number of participants. -/
theorem consistency_holds : holds% consistency := by
  intro ps th st hr
  exact (reachable_induction (P := fun _ s => Inv ps s) (fun _ _ _ hi => inv_init hi)
    (fun _ _ _ _ hP hst => inv_step hP hst) th st hr).consistency

end two_phase_commit
```

The command that checks it (real, from the proof file's header comment):

```sh
quint verify two_phase_commit.qnt --backend veil --main two_phase_commit \
  --proofs two_phase_commit_proofs.lean --invariants consistency
```

The trust rule is explicit: the check accepts the theorem "on Lean's standard axioms alone"; "With `--trust-smt`, it also counts a proof that rests on answers of the SMT solver that Lean's kernel didn't check"; "A `sorry` that is written in a file of the proof still doesn't count." Other Veil modes: `--inductive-invariant` "proved by Veil's SMT backend for every value of the constants"; `--synthesize-invariant <name>` "searches with Veil's `#updr` for invariants that make `<name>` inductive"; `--symbolic` for BMC; `#gen_steps` exposes the transition relation as plain Lean (`Step th s s'` "has one constructor for each action"). `quint_library` declares a module's state-free definitions once, so "A theorem about `clamp.read` therefore applies to every spec that reuses the declaration."

This is the route closest to our design: one source, checked by simulation, explicit-state search and SMT, and provable in a small-kernel prover with trust recorded per external decision ([Lean 4 verification](../lean4/verification.md), [design §9.2](../../design.md#92-trust)). It is two weeks old; the CHANGELOG's unreleased section already lists translation fixes (identifiers `st`, `th`, `x_conc` colliding with generated Lean names).

## What each verdict means

| Route | Covers | Guarantee | Typical cost |
| --- | --- | --- | --- |
| `quint run`, TLC `-simulate` | Random behaviors of one instance | Violation found = real (with trace). OK = no evidence | Seconds |
| Apalache BMC | All behaviors ≤ k steps, one instance (symbolic data within it) | Exhaustive to depth k | Minutes; grows with k and with expression complexity |
| TLC BFS | All reachable states of one finite instance | Exhaustive, modulo reported fingerprint-collision probability and checker bugs | Proportional to the state count; hours to days on large models |
| Inductive invariant (Apalache) | All reachable states of one instance, any depth | Proof for that instance (SMT trusted) | Human effort to find the invariant |
| Inductive invariant (Veil SMT) | Every value of the constants | Proof (SMT trusted unless reconstructed) | Same, plus SMT encoding limits |
| TLAPS | Every value of the constants | Proof (backends trusted) | Expert effort; hierarchical proofs are long |
| Quint + Lean (Veil) | Every value of the constants | Kernel-checked on standard axioms (optionally SMT trusted) | Expert or agent effort |

This is close to our four verdicts ([design §3](../../design.md#3-principles)): simulation is `Sampled`, BMC and TLC are `Checked` (with the caveat that TLC's exhaustiveness is probabilistic and the instance is fixed), proofs are `Proved`. Two gaps in our table that these tools expose: a `Checked` verdict should name its bound (instance constants, depth k, state constraints), and should say whether symmetry or fingerprinting could hide a counterexample.

Checkers themselves have bugs. FuzzTLA (Konnov, arXiv 2612.06013, December 2026) differential-tested TLC against Apalache and multi-worker TLC against single-worker TLC and reports, among 110 issues found August–December 2026, "4 defects causing incorrect verdicts" in TLC (one a race condition) and 17 in Apalache (the abstract's wording leaves open whether all 17 are verdict bugs). Its motivation is AI: "a false positive... may give designers false confidence in a protocol, which an attacker's AI tool can exploit."

## Connecting a spec to an implementation

AWS, 2014 (real): "On learning about TLA+, engineers usually ask, 'How do we know that the executable code correctly implements the verified design?' The answer is that we don't." Four approaches have been tried since.

### Model-based testing

Generate traces from the spec, replay them against the code, compare states and outcomes. Quint's `--mbt` adds two fields to every state of an ITF trace: `mbt::actionTaken` and `mbt::nondetPicks` ("A record with all `nondet` values that were picked since the last `any` was called"). Quint Connect (Rust, December 2025) turns the replay into a typed driver:

```rust
// (real, Quint Connect blog post) one arm per spec action
impl Driver for TwoPhaseCommitDriver {
    type State = SpecState;
    fn step(&mut self, step: &Step) -> Result {
        switch!(step {
            Init => self.init(),
            SpontaneouslyPrepares(node) => self.spontaneously_prepares(node),
            SpontaneouslyAborts(node) => self.spontaneously_aborts(node),
            AbortsAsInstructed(node) => self.aborts_as_instructed(node),
            CommitsAsInstructed(node) => self.commits_as_instructed(node),
            DecidesOnCommit(node) => self.decides_on_commit(node),
            DecidesOnAbort(node) => self.decides_on_abort(node)
        })
    }
}

#[quint_run(
    spec = "examples/two_phase_commit/spec/two_phase_commit.qnt",
    max_samples = 1000
)]
fn test_simulation() -> impl Driver {
    TwoPhaseCommitDriver::default()
}
```

The driver also maps implementation state into spec state (`impl State<TwoPhaseCommitDriver> for SpecState { fn from_driver(...) }`) so every step is compared. The post is candid about history: "MBT had failure stories in the past... the models became so detailed that they were essentially duplicates of the implementation that had to be manually kept in sync... Even inside Informal Systems we struggled with MBT. We knew it was important but we couldn't justify the cost." Its claim is that LLMs make the glue code cheap, and that the library's narrow interface keeps the LLM from going wrong: "When LLMs were struggling... we would tighten the interfaces of the library".

MongoDB's Realm Sync is the best measured MBT success ([practice](practice.md#mongodb-2020)): TLC's state graph of an operational-transformation spec generated 4,913 C++ test cases that "covered all 86 branches (100%)", against 21% for 36 handwritten tests and 92% for 8 million AFL fuzz executions; writing the TLA+ found an infinite-recursion bug that "had faithfully been transcribed from C++ to TLA+".

### Trace validation

The other direction: log the implementation, ask the model checker whether the log is a behavior of the spec. Cirstea, Kuppe, Loillier and Merz (arXiv 2404.16075) define it as non-empty intersection, not refinement, because unlogged variables are filled in nondeterministically: "A trace is compatible with the spec if 𝒮 ∩ 𝒯 ≠ ∅". The trace spec wraps each spec action:

```tla
\* (real, arXiv 2404.16075v2, CC BY 4.0)
VARIABLE l
Trace == ndJsonDeserialize(IOEnv.TRACE_PATH)
IsEvent(e) ==
  /\ l \in 1 .. Len(Trace) /\ l' = l + 1
  /\ "event" \in DOMAIN Trace[l] => Trace[l].event = e
  /\ UpdateVariables(Trace[l])

IsTMCommit == IsEvent("TMCommit") /\ TMCommit

IsTMRcvPrepared ==
  /\ IsEvent("TMRcvPrepared")
  /\ IF "event_args" \in DOMAIN Trace[l] /\ Len(Trace[l].event_args) >= 1
     THEN TMRcvPrepared(Trace[l].event_args[1])
     ELSE \E r \in RM : TMRcvPrepared(r)

TraceAccepted == TLCGet("stats").diameter - 1 = Len(Trace)
```

Results: discrepancies "in all cases": a 2PC implementation that counted "Prepared" messages instead of tracking identities (a resent message is counted twice, "causing a premature commit"); EWD998 (≈500 lines) where nodes "kept passing the token after all but the initiator had terminated, a real implementation bug"; atomicity mismatches in two Raft implementations; and Microsoft CCF, where model checking the trace-validated spec "revealed 'serious violations of key safety properties'". CCF reports six "subtle bugs in the design and implementation" and runs trace validation in CI (Howard et al., NSDI 2025); etcd raft also adopted it. Partial logging is allowed but costs search: with 16 resource managers and variables-only logs, BFS timed out in an hour while DFS needed 270 states.

| Instance | Logged | BFS distinct states | DFS |
| --- | --- | --- | --- |
| 2PC, 16 RMs | variables only | timeout (1 h) | 270 |
| 2PC, 12 RMs | event names only | 2.5M | 27k |
| KV store, 12 agents, 10 keys, 20 values | variables only | timeout | 423 |

(real, Figure 5 of the paper as summarized from the HTML version.) The authors contributed action composition (`\cdot`), DFS improvements and debugger support to TLC for this work.

MongoDB tried the same thing in 2019 on its server's Raft and gave up ([practice](practice.md#mongodb-2020)): "The effort to implement MBTC proved so costly, we abandoned the project after 10 weeks of engineering effort", citing intra-process concurrency, "discrepancies between our models and implementation", and the fact that making the spec closer to the code grew it "from 42,034 states to 371,368, and model-checking time from 2 seconds to 14 minutes".

### Code generation and correspondence by construction

Rare. The FAQ for Quint: "code for distributed systems definitions might not be so applicable to real world usage". The 2025 TLA+ Foundation GenAI challenge had a TLA+-to-Rust entry among its winners (third place, per search results). AWS in 2014: "we are not aware of any such tools that can handle distributed systems as large and complex as those we are building."

### LLM-checked correspondence

The October 2025 DynamoDB outage is the recent public example: after the incident AWS engineers used Amazon Q to build a TLA+ model from design documents, found "the original design was actually correct", and then asked the model to compare against production code, which "did show us differences that were critical and that led to this latent race condition" (talk transcript as quoted in Quint's Connect post). Quint's assessment: useful "first pass", but "it's not deterministic... this does not give us a lot of confidence".

### How often they drift

Every source that measured it reports drift. AWS 2014: no connection. MongoDB 2020: MBTC impractical on the server, MBTCG successful where "the specification and implementation" were written to correspond. Trace validation 2024: mismatches in every system tried. DynamoDB 2025: "Over time, the system had diverged from the design in like little details in the implementation." Lorin Hochstein's summary, quoted by Quint: "if they had formally modeled the system, they wouldn't have caught it then either, because it wasn't there at design time."

For a language where the verified model is the running code ([design §1.4](../../design.md#14-crossing-between-real-code-and-the-engine)), drift between model and code disappears by construction; what remains is drift between the model's assumptions (atomicity, delivery, fault model) and the platform. Trace validation is the tool aimed at exactly that residue.

## State-space limits, with published numbers

| Source | Model | Size and time |
| --- | --- | --- |
| AWS 2014 | DynamoDB replication | "distributed version of the TLC model checker, running on a cluster of ten cc1.4xlarge EC2 instances, each with 8 cores plus hyperthreads, and 23 GB of RAM"; bug trace of 35 steps |
| MongoDB 2020 | RaftMongo.tla, 3 nodes, ≤3 terms, oplogs ≤3 entries | 371,368 distinct states; 14 minutes after adding detail (2 s / 42,034 states before) |
| MongoDB 2020 | array OT, 3 elements, 3 clients, 1 op each | 4,913 generated test cases |
| warpspec README (vendor claim) | PaxosCommit | "~1.36 billion distinct states, search drops from 4 h 40 min in TLC to 74.9 s on a 24-core CPU and 3.65 s on an RTX 5090" |
| everystate README (vendor claim) | PaxosCommit | 1,321,761 distinct states: 16.31 s vs TLC 153.9 s, 1 worker |
| Quint soup post | MonadBFT witness | Bookkeeping spec 500+ steps vs 37; "at least 3x faster" with message soup |

The general rule in every doc: start with tiny constants (2–3 processes, 1–3 values) and grow until the run time hurts. Symmetry, views and state constraints are the reduction tools; abstraction (message soup) is usually the bigger win ([memory](memory.md#13-what-can-still-go-wrong)).

## Bugs found in practice

| Where | What |
| --- | --- |
| AWS (2014) | S3: 2 bugs + bugs in proposed optimizations; S3 redistribution: 1 bug + 1 in the first fix; DynamoDB: 3 bugs, "some requiring traces of 35 steps"; EBS: 3 bugs; lock manager: confidence, missed a liveness bug "as we did not check liveness"; replication/reconfiguration: 1 bug |
| MongoDB (2020) | Realm Sync OT: non-terminating merge of `ArraySwap`/`ArrayMove`, also present in C++; led to deprecating `ArraySwap` |
| Cosmos DB (2023) | Two documentation errors; explained root cause of a 28-day outage (abstract) |
| CCF (2025) | Six subtle design and implementation bugs |
| Informal Systems | Fast Tendermint: "two small bugs in Manu's English spec in one afternoon"; Emerald: one known issue found with "less than 1 person/week"; Alpenglow: agreement violation reproduced under too many Byzantine nodes (expected) |
| Trace validation (2024) | Real bug in EWD998 implementation; counting bug in 2PC; CCF safety violations |

## What a new language could take (options)

| Idea | Trade-off |
| --- | --- |
| Inductive-invariant checking as three bounded queries, and an UPDR/`#updr`-style search that proposes the strengthening | Cheap `Proved` for one instance; the strengthening is the hard part and Veil shows it can be partly automated |
| One spec, simulation → BMC → explicit → kernel proof, with the verdict saying which | Every engine must support the same fragment, or the tool must say which construct blocked which engine |
| Observations as first-class (vacuity guard) | Cheap; catches the "nothing is enabled" spec |
| ITF-style canonical JSON for traces, with action and nondet picks recorded | Requires canonical encodings for every type, which our design already wants |
| Trace validation of deployed runtimes against the model | Needs a log format with the same atomicity as the model's actions |
| Report the bound with every `Checked` verdict (constants, k, constraint, symmetry, fingerprint probability) | More honest output; more to read |
| Differential testing of the engines against each other (FuzzTLA) | A cost we should plan for if we have several engines |

## Sources

- Quint docs (all read in full): `what-does-quint-do.mdx`, `model-checkers.mdx`, `simulator.mdx`, `checking-properties.mdx`, `model-based-testing.mdx`, `quint.md` (CLI), `lang.md`, `faq.mdx`; `lean/README.md`; CHANGELOG; `examples/classic/distributed/TwoPhaseCommit/*`
- Quint posts: "Reliable Software in the LLM Era" (2025-11-17), "A new LLM-friendly library for Model-Based Testing" (2025-12-23), "Message Soup", "How to write Inductive Invariants" (skimmed)
- Apalache docs: `apalache/theory.md`, `principles/invariants.md`, `features.md`, `adr/015adr-trace.md` (ITF), `adr/017pdr-temporal.md`
- tlaplus: `general/docs/current-tools.md`, `tlc2/output/MP.java`; tlaplus/Examples `Paxos/Paxos.tla`, `Paxos/MCPaxos.cfg`, `SpecifyingSystems/CachingMemory/*`, `KeyValueStore/MCKVsnap.*`
- tlapm: `examples/Euclid.tla`, `doc/web/content/Documentation/Unsupported_features.html`, `Tutorial/Tactics.html`, `Home.html`, `Download/What_s_new.html`; releases page
- Newcombe et al., "Use of Formal Methods at Amazon Web Services" (2014), https://lamport.azurewebsites.net/tla/formal-methods-amazon.pdf (read via text extraction)
- Davis, Hirschhorn, Schvimer, "eXtreme Modelling in Practice", PVLDB 2020, https://arxiv.org/abs/2006.00915 (read via text extraction)
- Cirstea, Kuppe, Loillier, Merz, "Validating Traces of Distributed Programs Against TLA+ Specifications", https://arxiv.org/abs/2404.16075 and HTML v2
- Howard, Kuppe, Ashton, Chamayou, Crooks, "Smart Casual Verification of the Confidential Consortium Framework", NSDI 2025, https://arxiv.org/abs/2406.17455 (abstract)
- Hackett, Rowe, Kuppe, "Understanding Inconsistency in Azure Cosmos DB with TLA+", ICSE-SEIP 2023, https://arxiv.org/abs/2210.13661 (abstract via search)
- Konnov, Kukovec, Tran, "TLA+ Model Checking Made Symbolic", OOPSLA 2019, https://dl.acm.org/doi/10.1145/3360549 (abstract fragments via search)
- Konnov, "Who Checks the Model Checkers: Hardened Testing of TLA+ Tools", https://arxiv.org/abs/2612.06013 (abstract); FuzzTLA repo https://github.com/tlaplus/model-checker-hardening
- "TLAPS-Bench", https://arxiv.org/abs/2611.02849 (abstract)
- warpspec README https://github.com/praveenperera/warpspec; everystate README https://github.com/mattzcarey/everystate
