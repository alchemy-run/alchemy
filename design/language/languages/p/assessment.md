# P: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

P is a language for writing a distributed system's *design* as communicating state machines, then checking that design: by exploring schedules (PChecker, PEx), by proof (PVerifier), and against production logs (PObserve). It began at Microsoft in 2013 as a language that was compiled into a shipped Windows USB driver. Today it is maintained at AWS and used there as a modelling language. Its current backends produce checkers, proofs and log monitors; none produces a production binary. This page covers what P is, its status, one representative program, its core ideas, what a new language could take from it or leave, and the questions it raises. For a new language whose verifier is an explicit-state engine over user models ([design.md §1](../../design.md#1-requirements), [§10](../../design.md#10-verification-engines)), P is the case where specifications are written as programs rather than as logic.

This page is the research assessment; the code-first tour is [overview](overview.md). Other pages: [type-system](type-system.md), [metaprogramming](metaprogramming.md), [effects](effects.md), [runtime](runtime.md), [verification](verification.md), [tooling](tooling.md), [memory](memory.md).

| | |
| --- | --- |
| What | An imperative, actor-style state-machine language whose programs are checked rather than deployed: models, `spec` monitors, test drivers, and (since 3.0) invariants and proofs |
| Version read | P **3.1.0** (NuGet, published 2026-06-03, the latest release); `master` at commit `05038c8` (2026-11-26), cloned and read 2026-12-20 |
| Who makes it | Ankush Desai (now AWS) is the constant author, from the PLDI 2013 paper (Microsoft: Desai, Gupta, Jackson, Qadeer, Rajamani; IST Austria: Zufferey) through ModP (UC Berkeley/MSR, 2018) and the AWS CACM article (Brooker and Desai, 2025). The CACM article as quoted on P's own case-studies page: "P has been developed at AWS since 2019 and is maintained as a strategic open source project" |
| License, repo | MIT, [github.com/p-org/P](https://github.com/p-org/P), about 3,800 stars |
| Implementation | Compiler and default checker in C# (.NET 8). The checker runtime is derived from Microsoft's Coyote/P# (the files still carry Microsoft copyright headers). PEx and PObserve are Java; PVerifier emits UCLID5 and needs Z3 |
| Used at | "storage (Amazon S3, EBS), to databases (Amazon DynamoDB, MemoryDB, Aurora), to compute (EC2, IoT)" (P home page); historically the Windows 8 USB 3.0 hub driver |

## Status as of 2026-12-20

The release history comes from NuGet's registration API, which publishes the `P` dotnet tool. The repository has no GitHub releases for P itself; the only tagged GitHub releases are PeasyAI's.

| Date | Event | Source |
| --- | --- | --- |
| 2025-08-07 | P 2.4.0, the last 2.x release | NuGet |
| 2025-08-13 | **P 3.0.0**: new PVerifier backend (proofs by induction via UCLID5/SMT). `ChangeList.md`: "Removed `Symbolic` and other engines around it" (PSym) | NuGet, `ChangeList.md`, [announcement](https://p-org.github.io/P/advanced/PVerifierLanguageExtensions/announcement/) |
| 2026-03-05 | PeasyAI v1.0.0, an MCP server that generates and fixes P models with an LLM | GitHub release |
| 2026-05-24 | "Retire the Stately backend" (state-diagram export), PR #949 | git log |
| 2026-06-03 | **P 3.1.0**: multi-error type checking on by default (`--strict-errors` restores abort-on-first) | NuGet, PR #970, #973 |
| 2026-07-21 | "Fest" (NSDI'26) merged on `master`: `scenario` coverage monitors and feedback-guided schedule search. **Unreleased** (after 3.1.0) | PR #985 |
| 2026-08-03 | Official Docker image `ghcr.io/p-org/p` | PR #983 |
| 2026-11-27 | Last commit read (a comment fix) | git log |

The project is active. Since 3.0, its supported targets are PChecker, PEx, PObserve and PVerifier (`Src/PCompiler/CompilerCore/Backend/TargetLanguage.cs`). Several 2026 pull requests carry "Generated with Claude Code" footers.

## One representative program

The ClientServer tutorial is P's "hello world": a bank server, a database machine, a client, a safety spec, a liveness spec and test cases. Below, abridged. **(real, `Tutorial/1_ClientServer`)**

```p
type tWithDrawReq = (source: Client, accountId: int, amount: int, rId:int);
type tWithDrawResp = (status: tWithDrawRespStatus, accountId: int, balance: int, rId: int);
enum tWithDrawRespStatus { WITHDRAW_SUCCESS, WITHDRAW_ERROR }

event eWithDrawReq : tWithDrawReq;
event eWithDrawResp: tWithDrawResp;

machine BankServer
{
  var database: Database;

  start state Init {
    entry (initialBalance: map[int, int]){
      database = new Database((server = this, initialBalance = initialBalance));
      goto WaitForWithdrawRequests;
    }
  }

  state WaitForWithdrawRequests {
    on eWithDrawReq do (wReq: tWithDrawReq) {
      var currentBalance: int;
      var response: tWithDrawResp;
      currentBalance = ReadBankBalance(database, wReq.accountId);   // send + blocking receive
      if(currentBalance - wReq.amount >= 10) {
        UpdateBankBalance(database, wReq.accountId, currentBalance - wReq.amount);
        response = (status = WITHDRAW_SUCCESS, accountId = wReq.accountId, balance = currentBalance - wReq.amount, rId = wReq.rId);
      } else {
        response = (status = WITHDRAW_ERROR, accountId = wReq.accountId, balance = currentBalance, rId = wReq.rId);
      }
      send wReq.source, eWithDrawResp, response;
    }
  }
}
```

A liveness specification is a monitor whose `hot` states must eventually be left. **(real, `PSpec/BankBalanceCorrect.p`)**

```p
spec GuaranteedWithDrawProgress observes eWithDrawReq, eWithDrawResp {
  var pendingWDReqs: set[int];

  start state NopendingRequests {
    on eWithDrawReq goto PendingReqs with (req: tWithDrawReq) {
      pendingWDReqs += (req.rId);
    }
  }

  hot state PendingReqs {
    on eWithDrawResp do (resp: tWithDrawResp) {
      assert resp.rId in pendingWDReqs,
        format ("unexpected rId: {0} received, expected one of {1}", resp.rId, pendingWDReqs);
      pendingWDReqs -= (resp.rId);
      if(sizeof(pendingWDReqs) == 0)
        goto NopendingRequests;
    }
    on eWithDrawReq goto PendingReqs with (req: tWithDrawReq){
      pendingWDReqs += (req.rId);
    }
  }
}
```

A test case closes the system with a driver machine and attaches the monitors. The `AbstractBank` module swaps the server for an abstraction (and that abstraction contains a planted bug). **(real, `PTst/Testscript.p`, `PSrc/ClientServerModules.p`)**

```p
module Client = { Client };
module Bank = { BankServer, Database };
module AbstractBank = { AbstractBankServer -> BankServer };

test tcSingleClient [main=TestWithSingleClient]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, Bank, { TestWithSingleClient });

test tcAbstractServer [main=TestWithSingleClient]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, AbstractBank, { TestWithSingleClient });
```

```shell
p compile
p check -tc tcAbstractServer -s 100
```

The checker finds the planted bug on the first schedule and writes a replayable `.schedule` file. **(real, `Docs/docs/advanced/debuggingerror.md`)**

```
<ErrorLog> Assertion Failed: PSpec/BankBalanceCorrect.p:76:9 Bank must accept
the withdraw request for 1, bank balance is 11!
```

## Core ideas

### 1. A design is a program of communicating state machines

Each machine has local variables, states with `entry`/`exit` code, and per-state event handlers. Each machine also has an **unbounded FIFO buffer**, a queue with no size limit. Sends are "reliable, buffered, non-blocking, and directed" (`advanced/psemantics.md`). → [effects](effects.md)

```p
state WaitForPrepareResponses {
  defer eWriteTransReq;                        // keep it queued until a state that handles it
  on ePrepareResp do (resp : tPrepareResp) { /* ... */ }
  on eTimeOut goto WaitForTransactions with { DoGlobalAbort(TIMEOUT); }
}
```

**(real, `Tutorial/2_TwoPhaseCommit/PSrc/Coordinator.p`)**

### 2. Every event must be handled, deferred or ignored

An event that arrives in a state with no handler is an error the checker reports. The 2013 paper calls this **responsiveness**: the machine must react to whatever arrives. → [verification](verification.md)

### 3. Nondeterminism is a language construct

`$` (a nondeterministic boolean), `choose(n)` and `choose(collection)` mark the choices the checker must explore. Failures, timeouts and lossy networks are ordinary machines built from them. → [effects](effects.md#nondeterminism-is-explicit)

```p
fun UnReliableSend(target: machine, message: event, payload: any) {
  if($) send target, message, payload;
}
```

**(real, `Tutorial/Common/FailureInjector/PSrc/NetworkFunctions.p`)**

### 4. Specifications are observer machines

A `spec` observes events synchronously and cannot affect the system. Safety properties are `assert`s inside it; liveness properties are `hot` states it must eventually leave. → [verification](verification.md#monitors-safety-and-liveness)

### 5. Many engines, one model

The same model can be explored randomly (PChecker), exhaustively with state caching (PEx), or proved with invariants (PVerifier); PObserve runs its monitors against production logs. → [verification](verification.md)

### 6. Models are checked, not shipped

In 2013, P generated C that ran in the Windows kernel, and ghost machines were erased during compilation. ModP (2018) generated C for a distributed runtime. Today no backend generates production code: the implementation is written separately, and PObserve is the bridge between the two. → [runtime](runtime.md#from-executable-language-to-modelling-language)

## What to take, as options

| Option | Gain | Cost | Where it would bear on the design |
| --- | --- | --- | --- |
| Specifications as observer programs (`spec … observes`) with `hot`/`cold` states for liveness | Engineers write specs in the language they already use; liveness without temporal logic | Liveness is checked by bounded heuristics ([verification](verification.md#liveness-in-practice-hot-states-and-temperature)); monitors see only events, not machine state | Laws over Domain models, [§10](../../design.md#10-verification-engines) |
| Nondeterminism (`$`, `choose`) as a typed effect the checker owns | Environment models are ordinary code; every choice is replayable | Choices must be bounded (`choose` ≤ 10,000) and the code must be deterministic everywhere else | Search engines over handlers |
| "Unhandled event" as a default property | Catches the most common class of bug the USB team found ("A majority of the bugs were due to unhandled events") | Forces `ignore`/`defer` boilerplate | Exhaustiveness checks over commands and events |
| Replacing a component by its abstraction via module binding (`{ Abstract -> Real }`) plus refinement tests | Compositional checking; ModP found five bugs in 91 to 2,176 schedules that monolithic testing did not find in 10⁶ | Abstractions must themselves be checked (`refines`) | Layers as swappable handlers ([§7.3](../../design.md#73-layers)) |
| One model, several engines with distinct guarantees | A user goes from sampling to exhaustive to proof without rewriting | In practice the PVerifier model is a *different* program (no `choose`, `while`, `new`, `receive`, `seq`) | The four verdicts of [§3](../../design.md#3-principles) |
| Checking production logs against the same monitors (PObserve) | Monitors keep paying off after the design phase | A hand-written log parser is a trusted, untyped bridge | Deploy-time and runtime checks of Alchemy resources |
| Schedule files and seeds as first-class artefacts | Every bug replays | Only while all nondeterminism goes through the checker | Test tooling |

## What to leave, as options

| P choice | Why a new language might not copy it |
| --- | --- |
| Imperative, mutable machine state with value-copy semantics | The target language is pure; P's semantics is a sequence of statements over a store ([memory](memory.md)) |
| No generics, no sum types, no recursive types, `any` with runtime casts | Every structure beyond tuples and collections becomes a foreign type the checker cannot see ([type-system](type-system.md)) |
| Model and implementation as separate artefacts | P itself moved away from compiling its models; drift is handled after the fact by log monitors |
| Transparent type aliases (`type tLockId = int`) | A real spec in P's own repository indexes a `map[tLockId, …]` by a request id, and nothing catches it ([type-system](type-system.md#aliases-are-transparent-and-that-hid-a-bug)) |
| Bounded checks presented as "correct up to step N" | Fine as a `Checked` verdict; dangerous if read as `Proved` |

## Questions it raises

1. **Programs or logic for specs?** P's bet is that engineers write state machines more readily than TLA+. Could the new language's laws be written both ways: as observer handlers over the effect stream, or as predicates over state? ([§10](../../design.md#10-verification-engines))
2. **Can one source serve both checking and execution?** P gave this up. Its 2013 design kept one source through ghost machines and an erasure check, and the new language's goal of "no copies" ([§1.4](../../design.md#14-crossing-between-real-code-and-the-engine)) requires it. What did P lose by giving it up, and why ([runtime](runtime.md#from-executable-language-to-modelling-language))?
3. **Is "every message handled or deferred" an effect-row property?** A handler that cannot receive event `e` in state `s` resembles a missing case in a row-polymorphic match.
4. **Bounded verdicts:** PChecker reports bugs or nothing; PEx says "correct up to step 10,001"; PSym reported "partially safe". Does that map onto `Checked` with explicit bounds?
5. **Message chains:** PVerifier tracks, per message, the chain of messages that caused it, which shortened proofs ([verification](verification.md#message-chains)). Is causal history something an effect runtime could record for free?
6. **Concurrency in the verifier** ([open question 12](../../design.md#open-question-12-concurrency-in-the-verifier)): P's answer is "interleave at sends, creates and receives only", which is sound because a machine's private steps commute with everyone else's. Is the same reduction available for fibers that share nothing?

## Pages

- [type-system.md](type-system.md): primitives, tuples and named tuples, collections, `any`/`data`, machine references and interfaces as permissions, enums, foreign types, what is missing (sum types, generics, recursion, dependent types), soundness holes
- [metaprogramming.md](metaprogramming.md): almost none; module expressions, parameterised tests, code generation per backend, PeasyAI as an outside generator; scorecard
- [effects.md](effects.md): machines, queues, `send`/`raise`/`goto`/`defer`/`ignore`/`receive`/`new`/`halt`/`announce`, nondeterminism, foreign functions, determinism rules, failure modelling
- [runtime.md](runtime.md): compiler pipeline and IR, the four current backends, the C past, scheduling points, serialisation, performance evidence
- [verification.md](verification.md): monitors, test drivers, PChecker strategies, PEx, PSym (removed), PVerifier and message chains, PObserve, Fest scenario coverage, evidence of bugs found, limits
- [tooling.md](tooling.md): `p` CLI, `.pproj`, Peasy (VS Code), no LSP, PeasyAI over MCP, Docker, artefacts, stability
- [memory.md](memory.md): value semantics implemented by deep clone on every assignment and send, frozen map keys, unbounded queues, machines halted not freed, and the 2013 `delete`

Related: [Blood](../blood/overview.md) (`pkg/verify`: model checking as a library), [Wing](../wing/phases.md) (infrastructure and runtime as phases), [TypeScript + effect](../typescript-effect/overview.md), [Lean 4](../lean4/overview.md), [perspectives/verification](../../perspectives/verification.md).

## Sources

All fetched or read 2026-12-20.

**P repository** ([github.com/p-org/P](https://github.com/p-org/P), shallow clone of `master` at `05038c8`), read in full:

- Documentation (`Docs/docs/`, published at [p-org.github.io/P](https://p-org.github.io/P/)): `index`, `whatisP`, `getstarted/{install,usingP,peasyai,PeasyIDE,build}`, `tutsoutline`, `tutorial/{clientserver,twophasecommit,espressomachine,failuredetector,paxos,common}`, `advanced/{psemantics,importanceliveness,structureOfPProgram,PProject,debuggingerror,pex}`, `advanced/psym/{whatisPSym,usingPSym}` (`install` skimmed), `advanced/pobserve/*` (`setuppobservecli` skimmed), `advanced/PVerifierLanguageExtensions/*`, `manualoutline`, `manual/*` (all 10), `casestudies`, `publications`, `videos`. `old/` (P 1.x) consulted only for the `-generate:[C,CSharp,RVM]` flag.
- Tutorial sources: `1_ClientServer`, `2_TwoPhaseCommit`, `3_EspressoMachine` (`PTst`), `4_FailureDetector/PSpec`, `Common/{Timer,FailureInjector}`, `PriorityQueue` (P and C#), `Advanced/2_TwoPhaseCommitVerification/Single`.
- Source: `ChangeList.md`, `README.md`, `Src/PCompiler/CompilerCore/Parser/{PParser,PLexer}.g4`, `DefaultTranslationErrorHandler.cs`, `Backend/{TargetLanguage,IRTransformer}.cs`, `Backend/PVerifier/Uclid5CodeGenerator.cs` (type mapping and supported forms), `PCommandLine/Options/PCheckerOptions.cs`, `Src/PChecker/CheckerCore/{CheckerConfiguration.cs, SystematicTesting/{ControlledRuntime,TestingEngine}.cs, SystematicTesting/Strategies/*, Runtime/Specifications/Monitor.cs, Runtime/Values/*}`, `Src/PObserve/Examples/LockServerPObserve`, `eval/fest-scenario-coverage/{README.md,scenarios/*}`, `Tst/RegressionTests/Feature2Stmts/StaticError/*`, `Tst/RegressionTests/Feature5ModuleSystem/Correct/InterfaceTest`.

**Release and project metadata**: NuGet registration for package `P` (`api.nuget.org/v3/registration5-semver1/p/index.json`), GitHub API (releases, commits, PRs #949, #970, #973, #983, #985, issues #664, #782, #942, #971).

**Papers** (full text read unless noted): Desai et al., [P: Safe Asynchronous Event-Driven Programming](https://ankushdesai.github.io/assets/papers/p.pdf) (PLDI 2013); Desai, Phanishayee, Qadeer, Seshia, [Compositional Programming and Testing of Dynamic Distributed Systems](https://ankushdesai.github.io/assets/papers/modp.pdf) (OOPSLA 2018), sections 1 to 2, 3.2, 7 to 8; Desai, Qadeer, Seshia, [Systematic Testing of Asynchronous Reactive Systems](https://ankushdesai.github.io/assets/papers/fse-desai.pdf) (FSE 2015), abstract and introduction only; Mora, Desai, Polgreen, Seshia, [Message Chains for Distributed System Verification](https://doi.org/10.1145/3622876) (OOPSLA 2023), introduction, sections 6.1 and 6.4, related work.

**AWS context**: Brooker and Desai, [Systems Correctness Practices at Amazon Web Services](https://cacm.acm.org/practice/systems-correctness-practices-at-amazon-web-services/) (CACM 68(6), 2025; Queue Feb 2025). **Not readable**: acm.org returned a Cloudflare block, so this article is cited only through P's own quotations and search-result summaries. Marc Brooker, [Building Correct Systems Software](https://brooker.co.za/blog/2026/11/30/correctness.html) (blog, 2026-11-30), read in full. Werner Vogels, [Diving Deep on S3 Consistency](https://www.allthingsdistributed.com/2021/04/s3-strong-consistency.html), cited via P's case-studies page.

**Lineage**: Deligiannis et al., [Uncovering Bugs in Distributed Storage Systems during Testing (not in Production!)](https://files.usenix.org/s3fs-public/cdn/fast16-papers-deligiannis.pdf) (FAST 2016, P#), and the [Coyote publications page](https://microsoft.github.io/coyote/overview/publications/), from search summaries only.

**Not read**: the ISoLA 2018 robotics paper, the DRONA, PSec, OTA and S3 Pi-Week talks, the re:Invent 2023 video, the podcast, Desai's PhD thesis, the Fest NSDI'26 paper itself (only the merged PR and `eval/` README), Bornholt et al. "Using Lightweight Formal Methods to Validate a Key-Value Storage Node in Amazon S3" (SOSP 2021; it describes ShardStore's Rust reference models, not P, which is why it was skipped). No peer-reviewed paper on generating P with LLMs was found; PeasyAI is documented only on the P site.
