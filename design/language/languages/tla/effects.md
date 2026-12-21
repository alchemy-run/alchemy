# TLA+, PlusCal and Quint: effects, nondeterminism and concurrency

There is no effect system in the programming-language sense, because nothing runs. What these languages have instead is the most precise vocabulary we have seen for what effects *mean*: an action is a relation between the current state and the next one; nondeterminism is existential choice; concurrency is the interleaving of actions; a step that changes nothing (stuttering) is always allowed; and progress is a separate assumption called fairness. Quint adds a checked mode for nondeterminism and `run` scenarios that sequence actions, and Choreo models protocol effects as data returned from pure functions and interpreted by a framework. This page shows each construct and maps it to effect handlers, Layers and our verifier. Back to [overview](overview.md).

Terms used on this page:

- **Action**: a formula over unprimed variables (this state) and primed variables (next state). A step `s → t` is an `A` step when `A` is true with `s` for unprimed and `t` for primed variables.
- **Enabled**: an action is enabled in a state when some next state satisfies it.
- **Interleaving**: concurrent processes are modelled by allowing one process's action per step, in any order.
- **Stuttering step**: a step that leaves the specified variables unchanged.
- **Fairness**: an assumption that an action which stays (or keeps becoming) enabled eventually happens.
- **Deadlock** (TLC): a reachable state with no enabled `Next` step.

---

## Actions are relations between two states

An action is a Boolean formula; the next state is whatever makes it true. Guards and updates are the same thing: a conjunct over unprimed variables is a guard.

```tla
\* (real, Specifying Systems' HourClock)
HCnxt  ==  hr' = IF hr # 12 THEN hr + 1 ELSE 1
```

```tla
\* (sketch) a guarded action; `UNCHANGED` is needed because every variable must be determined
Withdraw(a, n) == /\ balance[a] >= n                                  \* guard
                  /\ balance' = [balance EXCEPT ![a] = @ - n]        \* update
                  /\ UNCHANGED <<log>>
```

Because primed variables are just variables in a formula, TLA+ allows things a programming language does not: `x' \in {1, 2}` (nondeterministic assignment), `x' > x` (a constraint, not an assignment) or an `x'` that appears on both sides of a disjunction. TLC treats `x' = e` and `x' \in S` "as if they were assigning" dynamically during search; Apalache finds them statically and fails when it cannot ("Assignment error: No assignments found for: a", real, Apalache docs). Quint removes the ambiguity with an explicit assignment, delayed by one step:

```quint
// (real, lang.md) x + 1 may be evaluated against the *old* x
all {
  x' = 4,
  x + 1 > 0
}
```

The manual: "The notation `x' = e` is meant to warn the user that the value `e` is 'sent' to `x`, and it will only arrive at `x` in a next state." The rule "Every state variable `x` must be assigned via `x' = e` at most once in every step" is checked by the effect system ([type-system](type-system.md#the-effect-system-behind-the-modes)).

This is the same shape as a Domain aggregate's `evolve(state, event) => state'` and as `crates/symbolic`'s `prove.rs`, which "runs each handler once on a state that stands for any, and each way through becomes one action whose guard is what that way was taken on" (README of `crates/symbolic`). The handler-to-action translation is already implemented in our repo.

## Combining actions: `all`, `any`, `then`

Quint makes TLA+'s `/\` and `\/` over actions explicit, with defined evaluation:

| Quint | TLA+ | Semantics (lang.md) |
| --- | --- | --- |
| `all { a1, ..., an }` | `a1 /\ ... /\ an` | "evaluates the actions one-by-one lazily. As soon as one of the actions `a_i` evaluates to `false`, it returns `false`... all side effects ... are erased" |
| `any { a1, ..., an }` | `a1 \/ ... \/ an` | "evaluates the actions ... in isolation ... and then non-deterministically executes one of the enabled actions" |
| `A.then(B)` | `A \cdot B` | Sequential composition of two steps; a runtime error if `A` is disabled |
| `n.reps(i => A(i))` | (none) | Repeat |
| `A.expect(P)` | (none) | Run `A`, assert `P`, undo |
| `A.fail()` | (none) | True iff `A` is disabled |

`then`, `reps`, `expect` and `fail` exist only in Run mode, which is a scenario language: "We have found that TLA+ lacks a programmatic way of describing examples of system executions... counterexamples produced by TLC and Apalache are not first-class TLA+ citizens." TLC did not implement `\cdot` until trace validation needed it ([verification](verification.md#trace-validation)).

```quint
// (real, two_phase_commit.qnt) a run is a test
run successTest = init
  .then(preparation("p1"))
  .then(preparation("p2"))
  .then(preparation("p3"))
  .then(commitment)
```

## Nondeterminism

TLA+ writes nondeterministic choice as an existential quantifier in an action:

```tla
\* (real, dekker.tla translation) choose any other thread
P3(self) == /\ pc[self] = "P3"
            /\ \E t \in Threads \ {self}:
                 next_thread' = t
            /\ pc' = [pc EXCEPT ![self] = "P4"]
            /\ flag' = flag
```

Quint gives it a binder and a mode:

```quint
// (real, lang.md)
action next = {
  nondet i = oneOf(0.to(10))
  all {
    i > n,
    n' = i,
  }
}
```

The manual separates meaning from implementation: "a random simulator may implement the operator `oneOf(S)` as a random choice of an element from the set `S`. Further, an interactive simulator may ask the user to choose an element of `S`. Non-determinism is only important to us when reasoning exhaustively about all executions." That sentence is a handler semantics in all but name:

| Engine | How `oneOf(S)` is handled |
| --- | --- |
| `quint run` (Rust evaluator) | Seeded random pick; recorded in `mbt::nondetPicks` |
| `quint verify` (Apalache) | A fresh SMT variable constrained to `S` |
| `--backend tlc` | Enumeration of every element |
| `--backend veil` | Enumeration (model checking) or a universally quantified variable (proof) |
| REPL | The user's or the seed's pick |

The guard of `oneOf` matters: `oneOf` on an empty set disables the action, which is how a `nondet` over a filtered set expresses a precondition. In TLC, choosing from `Int` is impossible ("it is not possible to pick a number from the set of all integers", Quint docs); Apalache supports `\E x \in Int` only "if the expression is not located under `\A` and `~`".

PlusCal has the same two forms as statements:

```tla
\* (real, DieHard.tla in tlaplus test-model, PlusCal c-syntax)
either { action := FILL_BIG; bigBucket := 5; }
    or { action := EMPTY_BIG; bigBucket := 0; }
    or { action := FILL_SMALL; smallBucket := 3; }
\* and `with (t \in S) { ... }` for a value
```

## Interleaving concurrency and atomicity

Processes do not run in parallel in the logic: `Next` is a disjunction over processes, so each step is one process's action. Atomicity is chosen by the spec author, which is the central modelling decision. In PlusCal the label is the unit of atomicity: everything between two labels is one action.

```tla
\* (real, dekker.tla) PlusCal source...
P2_1_1: flag[self] := FALSE;
P2_1_2: await next_thread = self;

\* ...and its translation: one action per label, with an explicit program counter
P2_1_1(self) == /\ pc[self] = "P2_1_1"
                /\ flag' = [flag EXCEPT ![self] = FALSE]
                /\ pc' = [pc EXCEPT ![self] = "P2_1_2"]
                /\ UNCHANGED next_thread

P2_1_2(self) == /\ pc[self] = "P2_1_2"
                /\ next_thread = self                       \* await = a guard
                /\ pc' = [pc EXCEPT ![self] = "P2_1_3"]
                /\ UNCHANGED << flag, next_thread >>

Next == (\E self \in Threads: thread(self)) \/ Terminating
```

`await` is just a guard: the process is blocked because its action is disabled. There is no scheduler, no fiber, no continuation; the program counter `pc` is the continuation, reified as a state variable. Quint has no PlusCal-style processes; its FAQ says it "keeps the declarative aspect" and that PlusCal's expressiveness constraints "were a problem for some of our systems".

The choice of grain is where specs and implementations disagree. The trace-validation paper found "a grain-of-atomicity mismatch" in two Raft implementations (nodes update their term on receiving AppendEntries, two actions in the spec) and in EWD998 ("Token passing is atomic in the spec, but send and receive were logged as two transitions") ([verification](verification.md#trace-validation)).

### Message passing as a set ("message soup")

Distributed specs usually model the network as a set of all messages ever sent; receiving is a guard over that set. Messages are never removed, so loss, duplication and reordering come for free.

```quint
// (real, two_phase_commit.qnt) receiving = reading the soup
action receivesVote(p: str): bool = all {
  coordinatorStage == Working,
  messages.contains(ParticipantPrepared(p)),
  votes' = votes.union(Set(p))
}
```

Quint's "Message Soup" post measured the alternative (explicit per-message bookkeeping) on MonadBFT: a reproposal scenario "takes on average **37 steps with the message soup**" but "needed 500+ steps in the original bookkeeping version", and the soup version "finds witnesses **at least 3x faster**". Byzantine behaviour is modelled by pre-populating the soup "with all messages that byzantine nodes could ever send".

## Stuttering

`[Next]_vars` means `Next \/ UNCHANGED vars`. Every TLA+ spec allows steps that change nothing, so a spec never forbids "nothing happened yet". This is what makes refinement work: a low-level spec with internal variables implements a high-level spec, because the low-level steps that do not touch the high-level variables are stuttering steps of the high-level spec.

```tla
\* (real, HourClock) the clock may stutter forever unless fairness is added
HC  ==  HCini /\ [][HCnxt]_hr
```

PlusCal's translation adds an explicit `Terminating` disjunct so a finished algorithm is not reported as deadlocked: "Allow infinite stuttering to prevent deadlock on termination" (real, translator output). Quint's Veil backend states the same rule: "a behavior may stutter at any step, so a property that needs progress fails without fairness, with a lasso that ends in the state it stutters in" (`lean/README.md`).

## Fairness and liveness

Without fairness, "eventually" properties fail on the behavior that stutters forever. Weak fairness `WF_v(A)`: if `A` stays enabled forever it eventually happens. Strong fairness `SF_v(A)`: if `A` is enabled infinitely often it eventually happens.

```tla
\* (real, Specifying Systems' LiveHourClock)
LSpec == HC /\ WF_hr(HCnxt)
AllTimes == \A n \in 1..12 : []<>(hr = n)
THEOREM  LSpec => AlwaysTick /\ AllTimes /\ TypeInvariance
```

```tla
\* (real, dekker.tla) PlusCal `fair process` becomes WF per process
Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Threads : WF_vars(thread(self))
```

```quint
// (real, lang.md) Quint's spelling
weakFair(A, e)
strongFair(A, e)
temporal noMoreMessages = eventually(always(Nodes.forall(i => not(SendMsg(i))).orKeep(vars)))
```

Tool support is uneven:

| Tool | Liveness |
| --- | --- |
| TLC | Full (tableau, checked on the state graph); `-lncheck final` defers it; warns that symmetry "might cause TLC to miss violations of the stated liveness properties" |
| Apalache | Liveness-to-safety transformation over bounded lassos; `WF`/`SF` and `ENABLED` "Has to be specified manually" (features page) |
| Quint simulator | None: "Temporal properties are not supported in the simulator" |
| Quint + TLC / Veil | Via `--temporal`; Veil's `#temporal_check` |
| TLAPS | Propositional temporal logic through LS4 (`BY PTL`); the docs say `ENABLED` and "many temporal operators are unsupported" |

Practitioners rarely use it. Quint's guidance: "It is much easier to write and check safety properties... Liveness properties require temporal formulas, which often rely on assumptions about fairness to be useful, and that may require some hours of study time". Quint offers `observation` (some reachable state satisfies `P`) as "a practical alternative that is enough in many scenarios", while saying plainly "It is not the same as a liveness property".

## Errors and failure

There are no exceptions or error values in the logic. A failure is either a disabled action (the step cannot happen) or a property violation (a counterexample). Tool-level runtime errors exist: `assert(cond)` in Quint "should" produce "a message about a runtime error"; `head([])` is "up to the interpreter/analyzer to define"; TLC stops on an unbounded `CHOOSE` with no witness. Specs model the system's errors as data: the traces of Quint's bank example carry an `error` field (deserialized in Rust as `Option<String>`), and MBT compares it with the implementation's error ([verification](verification.md#model-based-testing)).

Deadlock is TLC's built-in check (a state with no successor; message "Deadlock reached."), disabled with `-deadlock`. Apalache's deadlock detection "may report false negatives" in old versions (known issues).

## Async, cancellation, resources, handlers

None as constructs. Time is either abstracted away (actions can happen at any time) or modelled as an integer clock variable; Apalache's README advertises "integer clocks" as a strength of symbolic checking. Timeouts are "simply internal events that can be consumed at any point in the future" (Choreo docs). Crashes are actions that reset local state. Cancellation is an action that disables others. Resources are state.

## Effects as data: Choreo

Choreo (Informal Systems; release date not verified, its examples include 2025 protocols such as Alpenglow) is a Quint library that turns protocol logic into pure functions returning a post-state and a set of effects, which the framework interprets. It is the closest thing in this ecosystem to an effect-handler design.

```quint
// (real, Choreo docs) a transition is data
{
  post_state: { ...s, stage: PreVoteStage },
  effects: Set(choreo::Broadcast(PreVote(message)))
}
```

```quint
// (real, choreo/custom-effects-extensions.mdx) user-defined effects and their interpreter
type CustomEffects = CollectEvidence(Message)

def apply_custom_effect(env: GlobalContext, effect: CustomEffects): GlobalContext = {
  match effect {
    | CollectEvidence(msg) => {
      pure val updated_bookkeeping = match msg {
        | Propose(p) => { ...env.extensions, evidence_propose: env.extensions.evidence_propose.setAdd(p) }
        | PreVote(p) => { ...env.extensions, evidence_prevote: env.extensions.evidence_prevote.setAdd(p) }
        | PreCommit(p) => { ...env.extensions, evidence_precommit: env.extensions.evidence_precommit.setAdd(p) }
      }
      { ...env, extensions: updated_bookkeeping }
    }
  }
}

action step = choreo::step(
  main_listener,
  apply_custom_effect  // Pass the custom effect processor
)
```

Listeners are pure functions from a local context to a set of possible transitions; nondeterminism is "which element of the set", resolved by the framework:

```quint
// (real, Choreo tutorial)
pure def main_listener(ctx: LocalContext): Set[Transition] = {
  Set(
    spontaneously_prepares(ctx),
    spontaneously_aborts(ctx),
    // ...
  ).flatten()
}
```

The design point is the Choreo docs' claim that "Functions with proper interface help isolate local state manipulation and effects on the global environment without mixing them up and accidentally reading from global state". In effect-ts terms: listeners are `pure`, effects are a closed ADT, `apply_custom_effect` is a handler, and `choreo::step` is the runtime that also owns the network.

## Mapping to effects, handlers and Layers

| TLA+/Quint concept | effect-ts / Alchemy today | A possible reading in a new language |
| --- | --- | --- |
| Action (guard + `x' = e`) | Domain `decide` + `evolve`; reconcile step | A total function `State -> Option<State>` or an effectful handler with a `Fail` for "disabled" |
| `nondet x = oneOf(S)` | Schema-generated values in `crates/symbolic`'s `scope.rs` | A `Choose` effect, handled by sampling, enumeration or a symbolic variable |
| `any { ... }` | Which command or reaction runs next | A `Choose` over alternatives |
| Interleaving of processes | Policies "stopped before each command" in `crates/symbolic`'s `explicit` engine | A scheduler handler that picks the next fiber |
| Stuttering | Nothing happens between commands | Allowed by default in a refinement check |
| Fairness | `eventually` "once nothing is scheduled" | An assumption attached to a handler (fair scheduler) |
| Message soup | Event log | A monotone set; an append-only log is a soup with order |
| Choreo `Transition { post_state, effects }` | Effect values interpreted by runtime/Layers | Effects as data plus handlers |
| `run` scenarios | Tests | Scenarios that the verifier also accepts as witnesses |

The lesson that transfers most directly is the split in Quint's mode lattice: reading state, choosing nondeterministically, updating state and temporal reasoning are four different capabilities, and the tools exploit knowing which code has which ([type-system](type-system.md#what-a-mode-system-buys-a-verifier)).

## Sources

- Quint `lang.md` (sections on modes, `all`/`any`, nondeterminism, delayed assignment, runs, temporal operators, fairness), `what-does-quint-do.mdx`, `checking-properties.mdx`, `faq.mdx`, `lean/README.md` (stuttering and fairness in the Veil backend)
- Quint posts: `soup.mdx` ("Message Soup: the Secret Sauce for Consensus Specifications", numbers quoted), `llm_era.mdx`
- Choreo docs in the Quint repo: `choreo/index.mdx`, `tutorial.mdx`, `custom-effects-extensions.mdx`
- tlaplus `test-model/dekker.tla` and `DieHard.tla` (PlusCal and translation), `general/docs/current-tools.md`, `tlc2/output/MP.java` (messages)
- tlaplus/Examples `SpecifyingSystems/HourClock`, `SpecifyingSystems/Liveness/LiveHourClock.tla`
- Apalache docs: `principles/assignments.md`, `features.md`, `known-issues.md`, `adr/017pdr-temporal.md`, `tutorials/temporal-properties.md`
- tlapm `doc/web/content/Documentation/Unsupported_features.html`
- Cirstea, Kuppe, Loillier, Merz, "Validating Traces of Distributed Programs Against TLA+ Specifications", arXiv 2404.16075v2, https://arxiv.org/abs/2404.16075
- `crates/symbolic/README.md` in this repo
