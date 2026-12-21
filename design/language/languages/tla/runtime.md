# TLA+, PlusCal and Quint: the checkers ("runtime")

A spec never runs in production; its "runtime" is the set of tools that evaluate it. TLC is a Java interpreter that enumerates states breadth-first, fingerprints them, and spills queues and fingerprint sets to disk. Apalache is a Scala pipeline of passes that finds assignments statically, splits `Next` into symbolic transitions, and rewrites them into SMT constraints over "arenas" of symbolic cells. Quint is a TypeScript compiler front end (parser, name resolver, type and effect checker, flattener) with two evaluators (TypeScript and, by default since February 2026, Rust closures) and three external back ends (Apalache over RPC, TLC via a TLA+ printout, Lean/Veil via elaboration). In 2026 a wave of independent TLC-compatible checkers written in Rust appeared, one of which runs on GPUs. This page covers each pipeline, the trace format that crosses between them, and the performance evidence. Memory gets one short section; the full treatment is [memory](memory.md). Back to [overview](overview.md).

Terms used on this page:

- **Fingerprint**: a 64-bit hash of a state, stored instead of the state to decide "seen before?".
- **SANY**: the TLA+ syntactic and semantic analyzer (parser), shared by TLC and the PlusCal translator, and used by Apalache.
- **Symbolic transition**: one disjunct of `Next` in which every variable has exactly one assignment, found by Apalache's `TransitionFinderPass`.
- **Arena** (Apalache): the graph of symbolic cells (SMT constants) and their membership edges that represents sets, functions and records in the SMT encoding.
- **ITF**: the Informal Trace Format, a JSON encoding of traces shared by Apalache, Quint and their libraries.

---

## Pipelines

### TLC

Pipeline diagram (sketch, drawn from `current-tools.md` and the source tree):

```
.tla  --SANY-->  semantic tree  --TLC (Java interpreter)-->  BFS over states
.cfg (constants, INIT/NEXT or SPECIFICATION, INVARIANTS, PROPERTIES, SYMMETRY, VIEW, CONSTRAINT)
                                    |-- state queue (memory, spills to disk; -gzip)
                                    |-- fingerprint set (memory or off-heap/disk; -fpmem, -fpbits)
                                    |-- checkpoints (-checkpoint minutes, -recover)
                                    `-- liveness: tableau over the state graph (-lncheck)
```

TLC evaluates TLA+ directly; it does not compile. It decides which `x' = e` and `x' \in S` act as assignments while it evaluates, left to right. Modules can be overridden by Java: "TLC permits definitions from a module *M* to be overridden by Java code in a file *M*.class. This is used primarily for implementing standard modules" (`current-tools.md`). That is how `Sequences`, `FiniteSets`, `TLC!Permutations` and the CommunityModules' JSON and IO operators run fast.

Command-line essentials (real, `current-tools.md`):

```sh
java -jar tla2tools.jar -workers auto -fpmem .5 -deadlock -dumpTrace json cex.json Spec.tla
java -jar tla2tools.jar -simulate num=100,stats=full -depth 100 Spec.tla
java -cp tla2tools.jar tlc2.REPL          # interactive TLA+ REPL (prototype since 1.8.0 notes)
java -cp tla2tools.jar pcal.trans Spec    # PlusCal → TLA+ (in-file, between BEGIN/END TRANSLATION)
```

Many-core throughput depends on Java system properties: `-Dtlc2.tool.fp.FPSet.impl=tlc2.tool.fp.OffHeapDiskFPSet` and an experimental `ByteArrayQueue` "that increases many-core throughput by reducing the critical section of the queue of unseen states". A distributed TLC exists (`tlc2/tool/distributed`, including an RMI fingerprint server); AWS's 2014 report used "the distributed version of the TLC model checker" on ten EC2 machines.

Known engine limits (real, `current-tools.md`): no `\cdot` (now added for trace validation, per Cirstea et al.), no parameterized `INSTANCE` definitions, "TLC cannot handle natural numbers greater than 2^31 - 1", and with multiple workers "the reported diameter might differ across runs".

TLC's search is itself specified in TLA+: tlaplus/Examples contains `TLC/TLCMC.tla`, a specification of state-graph search over "A (state) graph G" (how much of TLC's multi-worker implementation it was used to check is not stated in the file).

### Apalache

Pipeline diagram (sketch, drawn from the docs and the pass classes):

```
.tla/.qnt-JSON  --SANY or Quint IR-->  Snowcat type check  -->  inline  -->  desugar
   --> TransitionFinder (assignments, symbolic transitions)  -->  optimization
   --> SymbStateRewriter (TLA+ → SMT via arenas)  -->  Z3 / cvc5  -->  ITF counterexample
```

The passes are visible as classes in `passes/src/main/scala` (`SanyParserPassImpl`, `EtcTypeCheckerPassImpl`, `InlinePassImpl`, `DesugarerPassImpl`, `TransitionPassImpl`, `PrimingPassImpl`, `TemporalPassImpl`, `OptPassImpl`, ...). `--write-intermediate=true` dumps each pass's output as TLA+ (real, Apalache docs, path abridged):

```console
$ apalache-mc check --write-intermediate=true y2k_override.tla
# ... _apalache-out/y2k_override.tla/<timestamp>/intermediate/<pass>_OutTransitionFinderPass.tla
```

Static assignment finding is a restriction TLC does not have. The contract (real, Apalache docs): "For every variable `x` declared with `VARIABLE`, there is exactly one assignment of the form `x' := e` in every symbolic transition `A_n`. If Apalache cannot find expressions with the above properties, it fails." Quint's effect system enforces the same contract statically before Apalache ever sees the spec ([type-system](type-system.md#the-effect-system-behind-the-modes)).

Everything is inlined: "Every application of `F` is replaced with its body" (features page). Recursive operators were dropped after 0.23.1. `Cardinality(S)` "produces `O(n^2)` constraints in SMT for cardinality `n`". Apalache runs as a server (Shai, gRPC and since 0.62.1 JSON-RPC) that Quint launches on demand; ADR008 notes "a freshly launched `apalache-mc server` takes ~125MB of memory".

### Quint

Pipeline diagram (sketch, drawn from the CLI manual, ADRs and READMEs):

```
.qnt --ANTLR parser--> IR (JSON) --name resolution--> --types + effects + modes-->
     --flatten (imports, instances)-->
        |-- quint run/test/repl:  Rust evaluator (default)  or  TypeScript evaluator
        |-- quint verify:         Apalache (RPC)  |  TLC (via Apalache's TLA+ printer)  |  Veil (Lean 4)
        `-- quint compile:        --target json | tlaplus
```

The front end is TypeScript (npm `@informalsystems/quint`); its grammar is small ("its ANTLR4 grammar is 225 SLOC", design principles). The IR is JSON and every stage can write it (`quint typecheck --out` includes `"types"` and `"effects"` maps keyed by source IDs). Flattening replaces imports and instances with copies of definitions because "both the compiler and apalache cannot handle imports, instances and exports" (ADR007); getting it right took "three weeks working on a proof of concept".

The Rust evaluator (`evaluator/`) is the default for `run`, `test` and `repl` since v0.31.0: "Evaluation is done by compiling Quint expressions and definitions into Rust closures, which can be evaluated to yield the expression's result." Its 2026 changelog shows the costs of a second evaluator: i64-only integers from v0.31.0 until big integers returned in v0.34.0; a fix where "equal values" were "different" because "sets with different representations" hashed differently (`Set(1.to(3), Set(1, 2, 3)).size()` returned 2); MiMalloc as the allocator; lazy intervals and powersets so that `1.to(30).powerset().exists(...)` "no longer runs out of memory".

The TLC backend goes Quint → Apalache's pretty printer → TLA+ → TLC, with Quint post-processing "the TLA+ produced by Apalache to fix issues in its pretty printer" (v0.33.0). The Veil backend elaborates the spec into a Lean module, then compiles a model checker per spec: "into a binary of about 100 MB under `.lake/quint_checkers`... A later check of the same spec runs that binary again without loading the spec in Lean" (`lean/README.md`). It "checks invariants on every core, as TLC does" (CHANGELOG v0.35.0).

### PlusCal

A source-to-source translator in `tla2tools.jar` (`pcal.trans`). The algorithm lives in a comment in the `.tla` file and the translation is written between `\* BEGIN TRANSLATION` and `\* END TRANSLATION` in the same file ([metaprogramming](metaprogramming.md#pluscal-a-translated-surface-language)). Tools run on the translation, never on PlusCal.

## Evaluation strategy

TLA+ is a logic; evaluation order is a tool decision. TLC is lazy where it can be ("it may not enumerate the elements of a set of the form `{x \in T : P(x)}` unless it has to") and provides `TLCEval(x)` to force full evaluation because lazy evaluation "can result in the expression ultimately being evaluated multiple times instead of just once". Apalache is not an evaluator; it rewrites to constraints. Quint's evaluators are strict except for sets built by `to`, `powerset`, `tuples` and `setOfMaps`, which the Rust evaluator keeps lazy since v0.34.0.

The semantic gap between evaluators is real. TLC: `RandomElement(S) = RandomElement(S)` can be FALSE ("contrary to what the definition says"). Quint: "The order of `fold` over sets remains unspecified" (CHANGELOG v0.34.0), and `getOnlyElement` on a non-singleton set "can take any value in Apalache" but is "a `CHOOSE` with no element that satisfies it" in TLC (unreleased changelog).

## Targets

None in the usual sense. The "targets" are other checkers' inputs:

| From | To | Mechanism |
| --- | --- | --- |
| PlusCal | TLA+ | `pcal.trans`, in-file |
| Quint | JSON IR, TLA+ | `quint compile --target json/tlaplus` |
| Quint | Lean 4 (Veil) | `quint_module "spec.qnt"` elaborator |
| TLA+ | SMT-LIB (Z3, cvc5) | Apalache |
| TLA+ | Rust / PTX | warpspec ("compiled from spec to Rust and PTX") |
| TLA+ | Wasm | everystate runs "in the browser through WebAssembly" |
| Model | Tests (C++, Go, Rust) | MBT generators, Quint Connect |

Code generation from specs to production code is essentially absent ([verification](verification.md#code-generation-and-correspondence-by-construction)).

## FFI and interop

TLC: Java module overrides; CommunityModules add `IOExec`, JSON read/write (`ndJsonDeserialize` is how trace validation loads logs). Quint: no FFI; RFC007 (2023) surveyed "foreign calls" for strings, hashing and interactive testing and did not add them to the language. `crates/symbolic` interoperates by writing a TLA+ module and configuration and running an external checker (`warpspec`, or `everystate` "with TLC's options"; README in this repo).

## Serialization: traces, not closures

Nothing serializes closures. What crosses tool boundaries is traces, in ITF (Apalache ADR-015, rev. 2025-11-11). Integers are always strings to dodge JSON's number limits; sets, tuples and maps are tagged; variants are `{ tag, value }`; lassos carry a `loop` index.

```js
// (real, ADR-015) the trace object and the expression forms
{
  "#meta": <optional object>,
  "params": <optional array of strings>,
  "vars":  <array of strings>,
  "states": <array of states>,
  "loop": <optional int>
}
// { "#bigint": "[-][0-9]+" }   { "#tup": [...] }   { "#set": [...] }
// { "#map": [[k, v], ...] }    { "tag": "<tag>", "value": <expr> }   { "#unserializable": "..." }
```

Quint adds `mbt::actionTaken` and `mbt::nondetPicks` to each state for testing. Readers exist for Rust (`itf-rs`), Python (`itf-py`) and TypeScript (ITF Trace Viewer). TLC writes its own JSON with `-dumpTrace json`. The ITF design choice worth noting: a set is "only a syntax form"; nothing in the format makes an encoding canonical (sorted, deduplicated), which the Rust evaluator's set-equality bug above shows matters.

## The 2026 wave of new checkers

The FuzzTLA findings table (2026-12-19) lists ten tools under differential test: TLC, SANY, Apalache, everystate, IronTLA, Manyan, tla-rs, tlx, ttla and WarpSpec. Two published READMEs were read for this page:

| Checker | Approach (its README) | Claim |
| --- | --- | --- |
| warpspec 0.5.0 (beta, Apache-2.0, Rust) | Interpreter for small specs; Cranelift JIT; GPU (Apple silicon, NVIDIA) "when the model fits"; "Every variable needs a finite type"; "Unsupported constructs stop with an error instead of returning a wrong result" | PaxosCommit "~1.36 billion distinct states, search drops from 4 h 40 min in TLC to 74.9 s on a 24-core CPU and 3.65 s on an RTX 5090" |
| everystate 0.4.12 (MIT, Rust + Wasm) | Explicit-state interpreter ("needs no compiler and runs in the browser"); all states in memory, "25 to 45 bytes per distinct state"; no disk spill | Single worker, e.g. PaxosCommit 1,321,761 states in 16.31 s vs TLC 153.9 s; conformance "122 of 122" tlaplus/Examples models, "392 of 414" TLC test models; says "The compiling checkers (tlx, warpspec) are faster on most models" |

Both are what `crates/symbolic`'s `tla` engine runs today. These numbers are vendor claims, not reproduced; the TLC column of everystate's table comes "from an earlier run".

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| TLC on ten 8-core EC2 machines verified DynamoDB replication for "a sufficiently large instance" | AWS 2014 report | First-hand, no numbers given |
| RaftMongo 3 nodes: 42,034 states in 2 s; with more detail 371,368 states in 14 min | MongoDB, PVLDB 2020 | First-hand, measured |
| Apalache vs TLC: TwoPhase-7 1 min vs 3 h; LCR-5 1 min vs 2 h; TLC faster on small spaces | Konnov's talk slides for Apalache 0.5.0 (via search) | Old (2019), authors' benchmarks |
| Quint simulator "588 traces/second" and "454545 traces/second" on toy specs | Quint docs output | Illustrative only |
| Message soup: "at least 3x faster" witness finding | Quint blog | Authors' own measurement |
| warpspec, everystate tables above | READMEs | Vendor claims, recent |
| Trace validation: full logs explore about trace length + 2 states; partial logs time out under BFS | Cirstea et al. 2024 | Peer-reviewed preprint |

The pattern: an explicit-state checker's cost is the number of distinct states times the cost of evaluating `Next`; the 2026 checkers attack the second factor (compilation, GPU), abstraction attacks the first.

## Memory

A model checker's memory is the set of visited states and the frontier. TLC keeps 64-bit fingerprints (not states) in a set that can live off-heap or on disk, and a disk-backed queue of unexplored states; symmetry and views shrink both; Apalache's memory is the SMT solver's. See [memory](memory.md).

## Sources

- tlaplus repo: `README.md`, `general/docs/current-tools.md` (options, limits, Java overrides, system properties), `changelogs/ch1_8_0.md`, `tlatools/.../tlc2/tool/fp/*` and `tlc2/tool/queue/*` (file lists), `tlc2/util/FP64.java`
- tlaplus/Examples `specifications/TLC/TLCMC.tla`
- Apalache repo: README, CHANGES.md, `docs/src/apalache/theory.md`, `principles/assignments.md`, `features.md`, `adr/015adr-trace.md`, `passes/src/main/scala` (pass classes), `AI_POLICY.md`, `prompts/type-annotation-assistant.md`
- Quint repo: `docs/content/docs/design-principles.md`, `quint.md`, ADR001, ADR007, ADR008, RFC007, `evaluator/README.md`, `lean/README.md`, CHANGELOG (v0.29–v0.35, unreleased)
- warpspec README, https://github.com/praveenperera/warpspec (fetched 2026-12-20)
- everystate README, https://github.com/mattzcarey/everystate (fetched 2026-12-20)
- FuzzTLA README, https://github.com/tlaplus/model-checker-hardening (findings table dated 2026-12-19)
- Newcombe et al. 2014 (AWS); Davis et al. 2020 (MongoDB); Cirstea et al. 2024 (trace validation); Konnov et al. 2019 talk slides via search, https://lara.epfl.ch/w/_media/fv19/igor-talk.pdf
- `crates/symbolic/README.md` in this repo
