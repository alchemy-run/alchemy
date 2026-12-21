# P: verification

Verification is the reason P exists. A P project has three kinds of artefact. A **model** is the machines (how the system works). A **specification** is the `spec` monitors (what must hold). A **scenario** is a test driver plus a module expression: a finite, nondeterministic closed world. Engines check the model against the specification within the scenario, with different guarantees: **PChecker** samples schedules with search heuristics, **PEx** explores exhaustively with state caching up to bounds, **PVerifier** (since 3.0) proves inductive invariants for *all* configurations via UCLID5 and Z3, and **PObserve** replays the same monitors over production and test logs. This page covers each engine, what it guarantees, the evidence that it finds bugs, how P models are connected to implementations, and where the approach runs out. It is the page most relevant to `crates/symbolic`, the explicit-state and SMT engine behind the new language's requirements ([design.md §10](../../design.md#10-verification-engines)).

Back to [overview](overview.md).

Snippets are **(real)** when copied from the cited source and **(sketch)** when written for this page.

## The pieces of a check

| Piece | P construct | Role |
| --- | --- | --- |
| Model | `machine` | The protocol, as close to the implementation as the author wants |
| Environment | Driver machines, `choose`, `$`, failure injector, timer | Closes the system; every source of uncertainty is explicit |
| Specification | `spec … observes …` with `assert`, `hot`/`cold` | Global safety and liveness over observed events |
| Built-in properties | none written | No unhandled events, no deadlock, local `assert`s hold |
| Scenario | `test name [main=Driver]: assert Specs in (union Modules…);` | One finite check |
| Abstraction | `{ Abstract -> Real }` binding; `test … refines …` | Compositional (assume-guarantee) checking |
| Proof (PVerifier) | `pure`, `init-condition`, `invariant`, `Lemma`, `Proof` | All configurations, by induction |

The manual's primer. **(real, `manualoutline.md`)**

> - **Specification** — says _what_ the system should do (correctness properties)
> - **Model** — captures the details of _how_ the system does it
> - **Model checking scenario** — provides the finite non-deterministic test-harness under which the model checker verifies that the model satisfies its specifications

## Monitors: safety and liveness

A `spec` is a state machine that observes events synchronously and asserts. A safety property is an `assert`. **(real, `manual/monitors.md`)**

```p
spec ReqIdsAreMonotonicallyIncreasing observes eRequest {
    // keep track of the Id in the previous request
    var previousId : int;
    start state Init {
        on eRequest do (req: tRequest) {
            assert req.rId > previousId,
            format ("Request Ids not monotonically increasing, got {0},
            previously seen Id was {1}", req.rId, previousId);
            previousId = req.rId;
        }
    }
}
```

A liveness property marks the states the system must not stay in as `hot`. **(real, `manual/monitors.md`)**

> the system satisfies a liveness specification if at the end of the execution the monitor is not in a **hot** state … properties like `eventually something holds` or `every event X is eventually followed by Y` or `eventually the system enters a convergence state`, all such properties can be specified by marking the intermediate state as `hot` states.

A monitor whose states are named phases is a sequence specification: the espresso machine's `EspressoMachineModesOfOperation` accepts only `WarmUp -> Ready -> GrindBeans -> MakeCoffee -> Ready`, and any other order is an unhandled event in the monitor. The docs insist on both kinds of property. **(real, `advanced/importanceliveness.md`)**

> Only specifying safety properties is not enough — a system model may be incorrect and in the worst case drop all requests without performing any operation. Such a system trivially satisfies all safety specifications!

Monitors observe events only: they cannot read machine state. State that a property needs must be sent or announced (`announce eSpec_BankBalanceIsAlwaysCorrect_Init, initAccBalance;`). PVerifier lifts this restriction for invariants: `forall (c: Coordinator) :: c.yesVotes …` reads machine fields directly.

### Liveness in practice: hot states and temperature

Liveness over infinite executions cannot be checked by finite runs, so PChecker uses two finite approximations. Both are visible in the runtime. **(real, `ControlledRuntime.cs`, `Runtime/Specifications/Monitor.cs`)**

```csharp
// at the end of a terminated schedule
"{0} detected liveness bug in hot state '{1}' at the end of program execution."

// during a fair schedule, after too many steps in a hot state
if (ActiveState.IsHot &&
    Runtime.CheckerConfiguration.LivenessTemperatureThreshold > 0)
{
    LivenessTemperature++;
    if (LivenessTemperature > Runtime.CheckerConfiguration.LivenessTemperatureThreshold)
    {
        Runtime.Assert(false,
            "{0} detected potential liveness bug in hot state '{1}'.",
            GetType().FullName, CurrentStateName);
```

The threshold defaults to half the fair-step bound (`PCheckerOptions.cs`: `MaxFairSchedulingSteps / 2`, so 50,000 with the default 100,000). It applies only under fair strategies. A "potential liveness bug" is therefore a heuristic: a long enough fair run that stays hot. FMCAD 2017 ("Lasso detection using Partial State Caching") is the published work on detecting real cycles; whether today's runtime uses it is **unverified**.

## Built-in properties

For every test case the checker asserts the following. **(real, `manual/testcases.md`)**

> 1. No `unhandled event` exceptions
> 2. All local assertions hold
> 3. No deadlocks
> 4. All specification monitors properties hold

Unhandled events were the dominant bug class in the original deployment. **(real, PLDI 2013 §6)**

> Overall, state exploration tools helped us identify and fix over 300 bugs … A majority of the bugs were due to unhandled events that we did not anticipate arriving.

## Test drivers and scenarios

A driver machine builds the world, with nondeterministic sizes and values. Parameterised tests expand into a set of concrete test cases, optionally filtered by `assume` and reduced by n-wise combinatorial selection. **(real, `Tutorial/1_ClientServer/PTst/Testscript.p`)**

```p
test param (nClients in [2, 3, 4]) tcParameterizedMultipleClients [main=TestWithConfig]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, Bank, { TestWithConfig });
```

This expands into `tcParameterizedMultipleClients___nClients_2`, `___nClients_3` and `___nClients_4`, each checked separately. P's checking story is therefore "small scope": bugs show up in small configurations, so small configurations are explored hard. PVerifier exists for the claim "for every configuration".

## PChecker: sampling schedules

The default engine runs many schedules, each a complete execution in which the strategy picks the next machine at each scheduling point and a value at each `choose`. **(real, `getstarted/usingP.md`)**

> For complex systems, running for 100,000 schedules typically finds most of the easy to find bugs before running the checker on a distributed cluster to explore billions of schedules and rule out deep bugs in the system.

| Strategy | Idea | Source |
| --- | --- | --- |
| `random` (default) | Uniform choice at each point | `--sch-random` |
| PCT / fair PCT | Random priorities with *d* priority-change points; finds bugs of depth *d* with a provable probability | `--sch-pct N`, `--sch-fairpct N` |
| POS | Partial-order sampling | `--sch-pos` |
| Delay-bounding | Follow the causal order and spend at most *d* "delays"; bugs found within delay bound 2 in the 2013 benchmarks | PLDI 2013 §5, FSE 2015 |
| Feedback-guided (Fest, NSDI'26) | Mutate schedule generators toward new "timelines" (abstract event orderings) and scenario coverage | `--sch-feedback*`, `--timeline-repr`; on `master`, unreleased |
| Replay | Re-run a `.schedule` file | `--replay` |

A found bug produces a readable trace, a JSON trace, a DGML graph and a `.schedule` file. **(real, `advanced/debuggingerror.md`)**

```shell
p check --replay PCheckerOutput/BugFinding/ClientServer_0_0.schedule \
  -tc tcAbstractServer \
  -v
```

The 2PC tutorial shows the bug types a run reports. **(real, `tutorial/twophasecommit.md`)**

```
<ErrorLog> Assertion Failed: PTst/Client.p:42:13 Record read is not same as what was written by the client:: read - X, written - Y
<ErrorLog> Deadlock detected. Client(7) is waiting to receive an event, but no other controlled tasks are enabled.
```

PChecker gives no coverage guarantee. "Found 0 bugs" after *N* schedules is, in the four-verdict vocabulary of [design.md §3](../../design.md#3-principles), `Sampled`.

### Scenario coverage (Fest, `master` only)

A `scenario` is a monitor whose `cold` state means "this behaviour was exercised". It is attached to every test case automatically and is exempt from the liveness check. It answers the question PChecker could not: did the run ever reach the interesting case? **(real, `eval/fest-scenario-coverage/scenarios/TwoPhaseCommit/Scenarios.p`)**

```p
// DEEP / RARE: a transaction aborts, then a later transaction commits (recovery).
// Needs a failure followed by a successful commit in the same schedule.
scenario AbortThenCommit observes eAbortTrans, eWriteTransResp {
  start hot state Init {
    on eAbortTrans goto SawAbort;
    on eWriteTransResp do { }
  }
  hot state SawAbort {
    on eWriteTransResp do (r: tWriteTransResp) { if (r.status == SUCCESS) { goto Done; } }
    on eAbortTrans do { }
  }
  // cold state Done { ... }
```

The checker reports how many schedules satisfied each scenario, unique satisfying timelines, and partial progress ("best `X/Y` states") for scenarios never satisfied (PR #985). For the new language, a coverage report like this is a way to qualify a `Checked` or `Sampled` verdict with what was actually reached.

## PEx: exhaustive search with state caching

PEx compiles the model to Java and searches "to verify correctness properties for small (finite) instances of the system". It tracks unexplored transitions, caches visited states, prioritises, and runs on many threads (`--checker-args :--nproc:32`). **(real, `advanced/pex.md`, expected output)**

```
... Search statistics:
..... Explored 90,000 distinct states over 1 timelines
..... Explored 10 distinct schedules
..... Number of steps explored: 0 (min), 9,000 (avg), 10,001 (max).
... Elapsed 28 seconds and used 6.4 GB
..  Result: correct up to step 10,001
```

"Correct up to step 10,001" is a bounded verdict, the analogue of `Checked` within stated bounds. The doc does not say whether 90,000 states over 10 schedules is the whole reachable space for `tcSingleClient`; the run hit the step limit, so it is not.

### PSym (removed in 3.0)

PSym merged executions symbolically (BDDs) so that it never repeated an execution, and it reported an estimated coverage. Its docs were candid about that number. **(real, `advanced/psym/usingPSym.md`)**

> PSym's coverage metric is **not** a perfect state-space coverage metric. This metric gives more weightage to shorter schedules … Our recommendation is to target achieving coverage up to 11 nines, i.e., 99.999999999 % to be sufficiently confident of the absence of bug.

Its result vocabulary was "safe / buggy / partially-safe". ModP reported that the symbolic engine explored all executions of four decomposed 2PC tests in 1.3 hours, where the monolithic test had not finished after 10 hours.

## Compositional checking: abstractions and refinement

Replace a component with a smaller machine that has the same interface, check the rest against it, and separately check that the real component refines the abstraction. **(real, ModP §2.3)**

> The declaration test tname: P refines Q introduces a test obligation that module P refines module Q. The notion of refinement in ModP is trace-containment based only on externally visible actions, i.e., P refines Q, if every trace of P projected onto the visible actions of Q is also a trace of Q.

The grammar still has `RefinementTestDecl` (`test T [main=M]: modExpr refines modExpr;`) and the `compose`, `hidee`, `hidei` and `rename` module operators, which the manual describes as "mostly used for more advanced compositional reasoning" and leaves undocumented. ModP's evidence. **(real, ModP Fig. 14, schedules explored before the bug was found; NF = not found within 10⁶)**

| Bug | Monolithic | Compositional |
| --- | --- | --- |
| MPaxos (bug1) | 13 | 11 |
| 2PC (bug2) | 1944 | 19 |
| ChainR (bug3) | 2018 | 13 |
| MPaxos (bug4) | NF | 91 |
| T2PC (bug5) | NF | 112 |
| ChainR (bug6) | NF | 187 |
| ChainR (bug7) | NF | 782 |
| MPaxos (bug8) | NF | 2176 |

The refinement tests also caught an unsound abstraction: the linearizability abstraction promised one response per request, but chain replication could respond twice after a tail failure. False positives from abstractions that are too coarse were "low (4) compared to the real bugs" (ModP §8.2).

## PVerifier: proofs by induction

Since 3.0, P can prove that an **inductive invariant** (a property that holds initially and is preserved by every step of every machine) implies the specification, for all system sizes. P's built-in obligations (every event handled) are proved too. **(real, PVerifier announcement)**

> Instead of using explicit-state model checking, the new backend supports proofs by induction. Users still provide a formal model and specification. But, instead of giving a test driver, users must provide assumptions about what is possible in the system and an inductive invariant that implies that the given model satisfies the given specification under the given assumptions.

The 2PC proof in full: the configuration is abstracted by `pure` functions, constrained by `init-condition`s, and proved by named lemmas in a proof script whose steps are cached. **(real, `Tutorial/Advanced/2_TwoPhaseCommitVerification/Single/PSrc/System.p`, abridged)**

```p
pure participants(): set[machine];
pure coordinator(): machine;
pure preference(m: machine) : bool;

init-condition forall (m: machine) :: m == coordinator() == m is Coordinator;
init-condition forall (m: machine) :: m in participants() == m is Participant;
init-condition forall (c: Coordinator) :: c.yesVotes == default(set[machine]);

invariant safety: forall (p1: Participant) :: p1 is Accepted ==> (forall (p2: Participant) :: preference(p2));

Lemma kondo {
    invariant a1a: forall (e: eYes) :: inflight e ==> e.source in participants();
    invariant a2a: forall (e: eYes) :: inflight e ==> preference(e.source);
    invariant a3a: forall (e: eCommit) :: inflight e ==> coordinator() is Committed;
    invariant  a4: forall (p: Participant) :: p is Accepted ==> coordinator() is Committed;
    invariant  a5: forall (p: Participant, c: Coordinator) :: p in c.yesVotes ==> preference(p);
    invariant  a6: coordinator() is Committed ==> (forall (p: Participant) :: p in participants() ==> preference(p));
    // a1b, a2b, a3b elided
}

Proof kondo_proof {
    prove kondo using system_config;
    prove safety using kondo, system_config_participant_set;
}
```

Loops need loop invariants; `forall new (e: event)` ranges over the events sent by the loop. **(real, same file)**

```p
foreach (p in participants())
    invariant forall new (e: event) :: forall (m: machine) :: e targets m ==> m in participants();
    invariant forall new (e: event) :: e is eVoteReq;
{
    send p, eVoteReq;
}
```

A missing invariant is reported by name. **(real, `twophasecommitverification.md`)**

```
❌ Failed to verify 1 properties!
❓ Failed to verify invariant kondo: a6 at PSrc/System.p:27:12
```

A first attempt without invariants fails on the built-in obligations, for example `❌  Failed to verify that Coordinator never receives eVoteReq in Init`. The tutorial explains why: the failure is "not because the system is incorrect, but rather because it needs help from the user".

### What PVerifier accepts

PVerifier verifies a *restricted* P. The UCLID5 generator maps only `bool`, `int` (as unbounded `integer`), `string`, machine references, events, enums, named tuples, `set` and `map`. It has no case for `seq`, positional tuples or `float`, and it throws `NotSupportedException` for other forms. Of the loops, only `foreach` is supported; `choose` only as `x = choose(...)`; and there are no cases for `new`, `receive`, `raise` or `while` (`Uclid5CodeGenerator.cs`). So the checked 2PC tutorial model cannot be verified as written. A user reported exactly that. **(real, issue [#971](https://github.com/p-org/P/issues/971), open)**

```
Error: [Internal Error]:
 Not supported expr (Plang.Compiler.TypeChecker.AST.Expressions.ChooseExpr) at PTst/Client.p:59:31
```

The verification tutorial models 2PC again, "following the modeling decisions made by Zhang et al.": no driver, `pure` functions instead of `new`, no timer. **In practice, the proved model and the checked model are different programs.**

### Message chains

PVerifier comes from Mora, Desai, Polgreen and Seshia (OOPSLA 2023). The paper's idea: the verifier records, for every message, the **chain** of logically related messages that led to it, so invariants can talk about causal history without ghost variables. A single chain invariant captures "the coordinator never commits if anyone voted no". **(real, §6.4.2)**

> `c.head is commit ==> c.tail.head is vote("yes")`. This works because the verification engine is free to pick any of the votes as the prefix that is extended, therefore the verification only succeeds if all of the possible prefixes satisfy the invariant.

The paper's results: 16 benchmarks from mypyvy were re-verified, each in under 0.6 s (Table 1, mostly faster than mypyvy); two AWS case studies, a ClockBound-like clock protocol ("150 lines of code and takes less than two seconds to verify") and 2PC with MVCC ("250 lines of code and takes approximately 12 minutes"); and specification mining from fuzzed executions. The paper is explicit about the asymmetry: "while a successful proof by induction implies there are no bugs, a failed proof by induction does not imply there are bugs. This makes our tool unsuitable for bug finding". The shipped PVerifier documents `inflight` and `sent` predicates, but message-chain syntax (`message_chain`, `e.history`) does not appear in the 3.x manual or grammar. That the shipped backend implements chains is **unverified**.

The announcement mentions an industrial proof: multi-round, sharded 2PC over a key-value store with Snapshot Isolation, "We hope to release the internal details … at a later date."

## PObserve: the same monitors on production logs

AWS teams' question, as the PObserve page puts it: "But it's the implementation that gets shipped (and not design), how do we connect our design-level specifications to implementation?" PObserve's answer is runtime monitoring over logs, with "no additional instrumentation". The pipeline: parse log lines into P events, sequence them by timestamp into a global order, partition by key, and feed each spec monitor. **(real, `pobserve/logparser.md`, abridged from the full example parser)**

```java
public class LockServerParser implements Parser<PEvent<?>> {
    private PEvents.eLockReq onLockReq(long clientID, long lockID, long rId) {
        return new PEvents.eLockReq(new PTypes.PTuple_clnt_lock_rId(clientID, lockID, rId));
    }
    @Override
    public Stream<PObserveEvent<PEvent<?>>> apply(Object obj) {
        // split "2023-12-01 16:10:34.000921 [main] INFO StructuredLogger - : MessageType=REQUEST, ClientID=0, ..."
        // ... build a PEvent, key it by lock id, attach the timestamp
    }
}
```

A violation names the spec line, as in model checking. **(real, `pobserve/example/lockserverwithpobservecli.md`)**

```
PObserve Spec Violation::
Assertion failure: PSpec/LockServerCorrect.p:44:9 Lock 0 is already acquired, expects lock error but received lock success.
```

Modes: a JUnit integration (a log4j appender feeds PObserve during unit tests) and a CLI for "a few GBs" of logs. The CACM article describes PObserve validating structured service logs "post hoc" (as summarised on P's case-studies page).

What PObserve trusts:

| Trusted piece | Risk |
| --- | --- |
| The hand-written Java parser | Untyped string splitting; a parser that drops a line hides a violation (the parser returns `Stream.empty()` on any unrecognised line) |
| Log timestamps | The sequencer assumes a meaningful global order across machines; out-of-order events are counted ("Total Out of Order Errors"), and the replay window defaults to 100 |
| What the service logs | Only logged events are checked; the monitor sees what the implementer chose to emit |
| Partition key | A property across keys needs a key that groups all relevant events |

The spec is shared between design and production. The model is not: PObserve never checks that the implementation's *behaviour* matches the model's machines, only that its logs satisfy the monitors.

## How the model connects to the implementation

| Bridge | P mechanism | Drift handled? |
| --- | --- | --- |
| Generate the implementation | 2013 C/KMDF, 2018 ModP C runtime | Yes, by construction; no longer available |
| Monitor the implementation | PObserve, JUnit and CLI | Specs only; model drift is unchecked |
| Prove the design | PVerifier | On a separate, restricted model |
| Code review and "thinking tool" | — | Manual; the docs claim "A large fraction of bugs can be eliminated in the process of writing specifications itself!" |

An AWS engineer's late-2026 post shows where practice is heading, at least for one team. Marc Brooker (co-author of the CACM article) describes a lock library built with an agent: Veil models are model-checked ("explores 10,198,126 unique states"), Rust is translated to Lean via Aeneas, a refinement proof in Lean links the two, turmoil simulation tests check that "each simulation run only follows transitions formally allowed by our model", and a Lean state checker runs during simulation, "Conceptually similar to PObserve, but at test time." P does not appear in that pipeline. This is evidence that the gap P leaves (model and code are separate) is being closed elsewhere by **proof-carrying refinement plus deterministic simulation**, the shape [design.md](../../design.md#10-verification-engines) also sketches.

## Bug-finding evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Over 300 bugs in the Windows 8 USB hub driver, mostly unhandled events | PLDI 2013 §6 | Authors' report |
| 20 critical bugs in ModP's 2PC, chain replication and Multi-Paxos stack | ModP §8.2 | Authors' report |
| FreeRTOS OTA protocol: P found "3 bugs in the model that pointed to potential issues in the actual implementation" | `casestudies.md` (FreeRTOS blog) | Vendor blog |
| S3 strong consistency: P models of "all the core distributed protocols"; the CACM article (via search summary) says model checking caught several design-level bugs and let risky optimisations ship | `casestudies.md`, CACM 2025 | Vendor; article not read directly |
| Delay bound ≤ 2 sufficed for the 2013 benchmark bugs | PLDI 2013 §5 | Small benchmarks |
| Random beats feedback-guided search on tutorial models | Fest PR #985 | Author-run, "directional" |

No public, independent measurement of P's bug-finding rate exists that this research found.

## Limits

| Limit | Consequence |
| --- | --- |
| State explosion | Small scopes, abstractions, hand-tuned drivers (the ClientServer tutorial ships "Hint" comments to shrink `choose` ranges) |
| `choose` ≤ 10,000 values | Large data domains must be abstracted |
| Bounded steps (10,000 unfair, 100,000 fair) | Long protocols are cut off; "correct up to step N" |
| Liveness by end-of-run and temperature | False positives and negatives depend on thresholds |
| Foreign code is a black box | Its bugs, nondeterminism and non-termination are invisible |
| Only events are observable to specs | Extra `announce`s pollute models |
| PVerifier subset | A second model for proof |
| No mechanised semantics or trusted kernel | Trust is in the C# compiler, each backend, UCLID5 and Z3; nothing is re-checked independently |

## Trust

No P result produces a checkable certificate. A PChecker or PEx run produces a trace, which is checkable for bugs and nothing for absence. A PVerifier run produces a UCLID5 verdict, which trusts UCLID5, Z3 and the code generator's encoding of P semantics; the encoding treats `int` as unbounded while PChecker uses 64-bit `long` ([type-system](type-system.md#soundness-and-known-holes)). P has no equivalent of Lean's `#print axioms` or the "trust recorded" verdict of [design.md §9.2](../../design.md#92-trust).

## Options for a new language

| Option | Gain | Cost |
| --- | --- | --- |
| Observer handlers over the effect stream as the spec form (P `spec`) | Specs in the same language and style as code | Need state access too (PVerifier had to add it) |
| `hot`/`cold` annotations for liveness | Liveness without LTL syntax | Finite approximations must be reported honestly |
| Built-in "every message handled" obligation | Cheap, high-yield | Requires a notion of per-state handler sets; maps to exhaustiveness over effect operations |
| `scenario` coverage monitors | Turns a vacuous "no bugs" into "reached these cases" | Users must write scenarios |
| Assume-guarantee with refinement tests | Scales checking | Abstractions are more code |
| Bounded checking and inductive proof on the *same* source | No second model | Requires the language's full semantics in the prover; P shows the cost of not having it |
| Runtime monitoring of deployed code with the same specs | Specs keep paying off | Needs typed, derived event emission, not hand-written log parsers |

## Sources

- P docs: `manualoutline.md`, `manual/{monitors,testcases,modulesystem}.md`, `advanced/{importanceliveness,debuggingerror,pex}.md`, `advanced/psym/usingPSym.md`, `advanced/pobserve/*` (all), `advanced/PVerifierLanguageExtensions/*` (all), `tutorial/{clientserver,twophasecommit,espressomachine}.md`, `getstarted/usingP.md`, `casestudies.md`; read in full 2026-12-20
- Source: `Tutorial/Advanced/2_TwoPhaseCommitVerification/Single/PSrc/System.p`, `Tutorial/1_ClientServer/*`, `eval/fest-scenario-coverage/*`, `Src/PObserve/Examples/LockServerPObserve/*`, `Src/PChecker/CheckerCore/{SystematicTesting/ControlledRuntime.cs,Runtime/Specifications/Monitor.cs,SystematicTesting/Strategies/*}`, `Src/PCompiler/PCommandLine/Options/PCheckerOptions.cs`, `Src/PCompiler/CompilerCore/Backend/PVerifier/Uclid5CodeGenerator.cs`, `Src/PCompiler/CompilerCore/Parser/PParser.g4`
- GitHub: PR [#985](https://github.com/p-org/P/pull/985) (Fest), issue [#971](https://github.com/p-org/P/issues/971)
- Papers: Desai et al. PLDI 2013 (§3.2, §5, §6); Desai et al. OOPSLA 2018 (§2.3, §8.2); Desai, Qadeer, Seshia FSE 2015 (abstract, §1); Mora, Desai, Polgreen, Seshia OOPSLA 2023 (§1, §6, Table 1, §6.4)
- Brooker and Desai, CACM 2025, via P's `casestudies.md` and search-result summaries only (acm.org blocked the fetch)
- Marc Brooker, [Building Correct Systems Software](https://brooker.co.za/blog/2026/11/30/correctness.html), 2026-11-30, read in full
- FreeRTOS, [Using Formal Methods to validate OTA Protocol](https://freertos.org/2020/12/using-formal-methods-to-validate-ota-protocol.html), via `casestudies.md` only
