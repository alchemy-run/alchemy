# P: runtime, compilation and targets

P is compiled by a C# compiler (ANTLR parser, type checker, an IR simplification pass), and the IR feeds four backends. **PChecker** emits C# that runs on a controlled, Coyote-derived runtime. **PEx** emits Java for an exhaustive, state-caching checker. **PObserve** emits Java monitors for log checking. **PVerifier** emits UCLID5 models for an SMT solver. Every backend is an *analysis* target. P's earlier executable targets (C for Windows kernel drivers in 2013, C on a distributed "container" runtime in ModP 2018) and its later symbolic (PSym) and state-diagram (Stately) backends have been removed. This page covers the pipeline, the targets old and new, how execution is controlled for checking, how values cross machine boundaries, and the performance evidence. Memory gets one short section; details are on [memory](memory.md).

Back to [overview](overview.md).

## Pipeline

```
.p files ──ANTLR (PParser.g4)──▶ parse tree ──TypeChecker──▶ AST (scopes, types, permissions,
   inferred `creates`) ──IRTransformer──▶ simplified IR (temporaries, explicit Clone/Move)
        ├─ PChecker   → C#  → .dll  → PChecker CheckerCore (controlled tasks, strategies)
        ├─ PEx        → Java → .jar (PEx runtime: stateful search, caching, threads)
        ├─ PObserve   → Java monitor classes + PEvents/PTypes for a hand-written log parser
        └─ PVerifier  → UCLID5 model → UCLID5 → Z3 (proof by induction)
```

**(sketch, from `Src/PCompiler/CompilerCore/{Compiler.cs, TypeChecker/*, Backend/*}`)**

The type checker collects all errors by default since 3.1.0. It has pass-level tolerance (`Analyzer.cs`, `TolerantStep`) so that one bad machine does not hide errors in its siblings (`ChangeList.md`, PRs #957 to #970). The IR transformer flattens nested expressions into temporaries and inserts an explicit `CloneExpr` wherever a value is copied, which is how value semantics is implemented ([memory](memory.md#3-who-frees-and-when)). The backends share expression and statement emitters (`IExpressionEmitter`, `IStatementEmitter`; PRs #950 to #956, May 2026).

The target is chosen per project or per command. **(real, `getstarted/usingP.md`, `advanced/pex.md`, `pobserve/logparser.md`)**

```shell
p compile                    # PChecker (C#), the default
p compile --mode pex         # PEx (Java)
p compile --mode pobserve    # PObserve (Java)
```

PVerifier is selected with `<Target>PVerifier</Target>` in the `.pproj`; `p compile` then also runs the proof (`using-pverifier.md`).

## Targets

| Target | Output | Purpose | Status 2026-12-20 |
| --- | --- | --- | --- |
| C (KMDF) | C tables + runtime library + interface code | Windows 8 USB hub driver, in production | Historical (PLDI 2013) |
| C (ModP runtime) | C + NodeManager/Container processes | Distributed services (2PC, Paxos, chain replication) | Historical (OOPSLA 2018); `-generate:C` still listed in the P 1.x docs |
| RVM | Monitor code | Runtime verification | P 1.x docs only |
| **PChecker** | C# `.dll` | Random, PCT, POS, DFS, feedback-guided schedule exploration | Current, default |
| **PEx** | Java `.jar` | Exhaustive, multi-threaded, stateful search | Current |
| **PObserve** | Java monitors | Checking production and test logs | Current |
| **PVerifier** | UCLID5 | Inductive proofs with SMT | Current since 3.0.0 (Aug 2025) |
| PSym | Java `.jar`, symbolically instrumented | Exhaustive symbolic exploration with BDDs | Removed in 3.0 ("Removed `Symbolic` and other engines around it") |
| Stately | State-diagram export | Visualisation | Removed May 2026 (PR #949) |

The docs still include PSym pages (with the old `pc -generate:PSym` command), which document a backend that no longer exists.

## From executable language to modelling language

In 2013, P was both. **(real, PLDI 2013 abstract)**

> P unifies modeling and programming into one activity for the programmer. Not only can a P program be compiled into executable code, but it can also be tested using model checking techniques. P allows the programmer to specify the environment, used to "close" the system during testing, as nondeterministic ghost machines. Ghost machines are erased during compilation to executable code; a type system ensures that the erasure is semantics preserving.

The C backend generated "a collection of indexed and statically-allocated data structures" (tables of transitions, deferred sets and actions per state) plus entry, exit and action bodies, run by a small runtime with three APIs: `SMCreateMachine`, `SMAddEvent` and `SMGetContext`. Kernel callbacks became events. ModP extended this to clusters. **(real, ModP §7)**

> the runtime executes the generated C representation of the ModP program and has the capability to (1) create, destroy, and execute distributed state machines, (2) efficiently communicate among state machines that can be distributed across physical nodes, (3) serialize data values before sends and deserialize them after receives.

The current backends generate no deployable code. P's own description is now "formally modeling and specifying complex distributed systems", and the bridge to the implementation is PObserve, which reads logs rather than generating code. No document read for this research explains the shift. A plausible reading, **unverified**: AWS services are written in Java, Rust and other languages with existing runtimes, so a model that coexists with the implementation was adopted more easily than one that replaces it. The cost is two artefacts that can drift.

## How execution is controlled for checking

The PChecker runtime runs each machine as a task, but only one runs at a time. A scheduling strategy decides which enabled machine continues at each **scheduling point**. **(real, `ControlledRuntime.cs`, call sites)**

```csharp
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Create);   // new
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Send);     // send
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Receive);  // dequeue / receive
Scheduler.ScheduleNextEnabledOperation(AsyncOperationType.Stop);     // halt
```

Interleaving only at these points is sound for safety because a machine's private steps commute with every other machine's (they touch only its own store). The 2013 paper calls this **atomicity reduction**: "It suffices to introduce context-switches after only these operations; since a private operation in a machine commutes with operations of other machines". This is the cheapest available answer to [open question 12](../../design.md#open-question-12-concurrency-in-the-verifier): with no shared memory, a handler can be treated as one atomic step.

Strategies in the current source (`SystematicTesting/Strategies/`): `random` (default), `pct` and `fairpct` (probabilistic concurrency testing with priority-change points), `pos`, `rl`, DFS for small spaces, `replay`, and since July 2026 feedback-guided variants (`--sch-feedback`, `--sch-feedbackpct`, `--sch-feedbackpos`). The default bound is "10,000 unfair and 100,000 fair steps" per schedule (`PCheckerOptions.cs`). Details are on [verification](verification.md#pchecker-sampling-schedules).

## Evaluation strategy

Strict and imperative. Handler bodies are statement sequences over a mutable store, function arguments and results are passed by value, and `while` and `foreach` loops are allowed. `foreach` iterates "over a clone of the collection" so the body may mutate it (`manual/statements.md`). Termination is not checked: a handler that loops forever without a scheduling point stalls a schedule until `max-steps`.

## FFI and interop

Foreign types and functions are C# classes in the `PImplementation` namespace (PChecker), or Java (PEx, PObserve). Global foreign functions go in a `partial` `GlobalFunctions` class; machine-local ones in the partial class generated for that machine. **(real, `Tutorial/PriorityQueue/PForeign/ClientFunctions.cs`)**

```csharp
/*
 * Local foreign functions declared in a machine must be implemented inside the Class corresponding to that P machine.
 * In this case the `AddIntToQueue` function is a local function of the `Client` machine.
 */
partial class Client
{
    public static tPriorityQueue AddIntToQueue(tPriorityQueue queue, IPValue elem, PInt priority)
    {
        queue.Add(new ElementWithPriority(elem, priority));
        return queue;
    }
}
```

The same foreign function needs one implementation per backend language. PObserve has the reverse interop: the compiler generates Java classes `PEvents` and `PTypes` that a hand-written parser constructs from log lines ([verification](verification.md#pobserve-the-same-monitors-on-production-logs)).

## Serialisation of values and closures

P has no first-class functions and no closures, so there is nothing of that kind to serialise. Values are plain data (primitives, tuples, collections, machine references with permissions, foreign objects) and are deep-copied on every send. ModP's runtime serialised payloads between containers and skipped serialisation within a container: "State machines within a container are executed concurrently using a thread pool and as an optimization interacts without serializing/deserializing the messages." PChecker's value classes are `[Serializable]` C# structs and classes, which nothing documented uses. Schedules, not values, are what P serialises: a `.schedule` file replays a run exactly, as long as all nondeterminism went through the checker.

Against [design.md §8.2](../../design.md#82-closure-serialization): P avoids the problem entirely, by having no closures and by keeping machine identity a runtime-assigned id with permissions.

## Memory

Value semantics via compiler-inserted deep clones; map keys and set elements frozen at insertion; machines live until `halt` and are then dropped from scheduling; queues are unbounded. PChecker and PEx run on the .NET and JVM garbage collectors. The 2013 C runtime used manual `new`/`delete` of machines. See [memory](memory.md).

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| A P-generated switch-and-LED driver processed 100 events/s with "an average processing time of 4ms", the same as a hand-written KMDF driver (P: ~150 lines + 1,720 lines of foreign C; KMDF: ~6,000 lines) | PLDI 2013 §4.1 | Authors' measurement, one small driver |
| New P-based USB hub driver: "average enumeration time for a USB device is 30% faster" than the old driver | PLDI 2013 §6 | Authors' report; the drivers differ in design, not only in language |
| ModP Multi-Paxos hash table: "between 72% (2FT, 64 clients) to 80% (1FT, 64 clients) of peak throughput" of the EPaxos Go baseline | ModP §8.3, Azure A3 VMs | Authors' benchmark; generated C on their runtime |
| PEx on ClientServer: "Explored 90,000 distinct states … Elapsed 28 seconds and used 6.4 GB", result "correct up to step 10,001" | `advanced/pex.md` expected output | Single doc example |
| PChecker: 100 schedules of `tcSingleClient` in 1.48 s | `getstarted/usingP.md` expected output | Single doc example |
| USB model checking: 1.2 to 5.9 million states per machine, 2.5 to 5.5 hours, 0.9 to 1.7 GB (Zing) | PLDI 2013 Fig. 8 | 2013 hardware and engine |
| Fest evaluation: on the tutorial models, "plain `--sch-random` is the most effective bug-finder"; feedback variants were slower ("safety 4–5× faster" for random) | PR #985 body, `eval/fest-scenario-coverage/` | Author-run, small models; the PR itself calls the results "directional" |

No numbers were found for PObserve throughput beyond the CLI example (10,000 events in about 0.003 min).

## Sources

- Compiler: `Src/PCompiler/CompilerCore/{Compiler.cs, Backend/TargetLanguage.cs, Backend/IRTransformer.cs, Backend/PVerifier/Uclid5CodeGenerator.cs}`, `PCommandLine/Options/PCheckerOptions.cs`, `ChangeList.md`; read 2026-12-20
- Checker runtime: `Src/PChecker/CheckerCore/{SystematicTesting/ControlledRuntime.cs, SystematicTesting/Strategies/*, Runtime/Values/*}`
- Docs: `getstarted/usingP.md`, `advanced/pex.md`, `advanced/psym/{whatisPSym,usingPSym}.md`, `advanced/pobserve/logparser.md`, `PVerifierLanguageExtensions/using-pverifier.md`, `manual/foreigntypesfunctions.md`, `manual/statements.md`, `old/getstarted/usingP.md` (for `-generate:[C,CSharp,RVM]`)
- GitHub PRs [#949](https://github.com/p-org/P/pull/949) (Stately), [#985](https://github.com/p-org/P/pull/985) (Fest)
- Desai et al., PLDI 2013, §4 (Execution), §5 (Systematic testing), §6 (Case study); Desai et al., OOPSLA 2018, §7 (Distributed runtime), §8.3 (Performance)
