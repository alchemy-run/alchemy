# Perspective: verification

Laws, contracts and invariants; proof styles; automation; kernels and trust; verdicts; checking speed and caching; agent proof workflows; testing as weaker verification. This compares the languages in [languages/](../languages/) from that one angle. **Nothing here is a decision.** Options are laid out, not chosen.

Coverage: all 42 language folders. The first thirteen were integrated when this page was written; **Batch A** (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt) added ten, with Rust's verifier ecosystem, the Move Prover, SPARK and ATS as primary sources. **Batch B** (Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell with Liquid Haskell, Racket with Rosette) added ten more and is the core of this page: provers with and without kernels, SMT verifiers with their measured instability, specification languages and model checkers, and a policy language built for decidable analysis. **Batch C** (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix) added the last nine. None of them has a user-level prover (UrFlow, an undocumented Ur/Web flag, is the one exception), so they appear mostly as table rows; their contribution is what a language checks *without* a prover. Batch A's common thread is in [§3.15](#315-aliasing-ownership-and-the-heap-model): ownership or value semantics lets a prover treat mutation as a pure function, so most verification conditions never mention a heap. Batch B's threads are where trust actually breaks ([§3.4](#34-kernels-and-trust)), what SMT automation costs once programs are large ([§3.18](#318-smt-proof-instability-measured-and-mitigated)), how a separate specification drifts from the code it describes ([§3.19](#319-specification-and-implementation-drift-and-what-bridged-it)), how far model checkers and several engines over one spec can be trusted ([§3.20](#320-model-checkers-and-several-engines-over-one-spec)), and verifiers obtained by running an interpreter on symbolic values ([§3.21](#321-solver-aided-interpreters-a-verifier-by-lifting-an-interpreter)). Batch C's threads are guarantees by construction and narrow checks reported as errors ([§3.17](#317-checked-claims-without-a-prover-built-in-properties-and-annotations)), effects as an enforced permission boundary and policies checked against code or against each other ([§3.14](#314-permissions-checked-statically-vs-enforced-at-run-time)), checkers that are allowed to be wrong in only one direction ([§3.22](#322-which-way-a-checker-may-be-wrong)), the gap between a proved calculus and its implementation ([§3.19](#319-specification-and-implementation-drift-and-what-bridged-it)), and the verification of build artefacts rather than programs ([§3.23](#323-verifying-artefacts-integrity-hermeticity-reproducibility)). §4 and §6 end with a summary of every tension and gap as it stands after all 42.

Requirements this page is read against ([design.md](../design.md)):

| Source | What our verifier already needs |
| --- | --- |
| [§1.5](../design.md#15-the-prover) | A standard library written for symbolic reasoning; general induction, with today's strategies (each/whole/across/tally/settled) as lemmas and tactics |
| [§3](../design.md#3-principles) | Four honest verdicts: `Proved`, `Checked` (exhaustive within bounds), `Sampled`, `Unknown` (with the reason) |
| [§9](../design.md#9-proofs-and-verdicts) | `law` declarations checked on every edit; kernel trust, SMT trust recorded, `extern` contracts assumed and property-tested; proofs cached by hash with signature-hash early cutoff |
| [§10](../design.md#10-verification-engines) | One semantics, four engines: interpreter/search, walk, prover (SMT), kernel |
| [OQ 4](../design.md#open-question-4-smt-trust) | Trust SMT (recorded), reconstruct into the kernel, or both per project? |

Code labels: **real** = quoted in the language page; **sketch** = written for comparison, not from a source; **ours** = provisional syntax from design.md.

---

## 1. Matrix

| Language | Spec form | Proof style | Automation | Kernel / TCB | What is trusted beyond kernel | Verdict / axiom reporting | Caching / incrementality | AI workflow support | Runtime vs static |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Lean 4](../languages/lean4/verification.md) | Types (`Prop`), theorems, subtypes, `@[spec]` Hoare triples | Terms + tactic scripts (`by`) | `simp`, `omega`, `decide`, `grind` (E-graph + theory solvers, emits terms), `vcgen`; external lean-smt / lean-auto | ~5,850-line kernel (20k with runtime); elaborator untrusted | `native_decide` (compiler), `bv_decide` (native LRAT checker), lean-auto (solver) — each a named axiom | `#print axioms` transitive set; one axiom per native computation; `sorryAx` | Per-module (Lake); theorems irreducible, statement-first | `lake comparator`: trusted statement file, untrusted proof file, replay in independent kernels | Static; `Decidable` gives evaluation-as-proof |
| [Rattle / AnTT](../languages/rattle/verification.md) | `requires`/`ensures`/`total`/`panics_only_if`/IO clauses, all sugar for one `spec` | Proof = record filling generated named goals; tactics are terms | Default tactic + rulesets; `grind`, `grind_qf`, `omega`, `cc`, reflective `ring`/`linarith`/`tauto`; no SMT, no induction in tactics | Main kernel 17k lines + 8k wire; proved kernel 16.6k (Lean statement trusted, proof unpublished) | Elaborator (meaning of text), cache, front end, contract reading, MIR semantics, std contracts, x86/Linux model (tested), `rattle` binary, native extensions | Verdict prints every axiom (~140 for `rattle` itself); `antt report` JSON with `trust` object; public soundness record (591 wrong yeses, 31 false statements) | AnTT groups cached by SHA-256 + Shake-style trace; "a goal lists what it uses"; definitions sealed by default | Skills with a fixed loop, human/agent/machine split, proofs as adversary, paste-back terms, 200-byte messages | Static; contracts never run |
| [Bend 2](../languages/bend2/verification.md) | `law` (a type) + same-named `def` (its proof); `exs` witnesses | Terms by rewriting (`%e : P`, `{==}`); recursion = induction | None: no tactics, no search, no SMT | `bend.ts` default checker (unproved) + BendTT kernel proved in Lean (~4k lines), rechecked with `--verdict` | Parser, TS→BendTT translation, compiler (99% AI-written), runtimes | `ALL PROOFS CHECK` / `SOME PROOFS FAIL`; gate names proofs that depend on `@unsafe` or foreign code | `tools/bend-cache`: per-def cache keyed by hashes of what each check read | LAWS.bend (human) / PROOF.bend (agent) split, one gate command | Static |
| [Ship](../languages/ship/type-system.md#ensure-invariants) | `ensure` on types (runtime), `ensures` postconditions (never shown proved), `Invariant.*` in `Std.Domain` | Compiler-internal Facts (`DeclProofs`); `Domain.Prove` (mechanism undocumented) | Facts pass (bounds, overflow); constant evaluation of `ensure` | Not documented | Not documented | `Domain.Prove`: `Proved`/`Checked`/`Sampled`/`Unknown` + invariant `lock_hash`; "never upgrades a bound check" | Hash ladder: `def_sig_hash` early cutoff, `check_key`, `closure_hash` reruns tests | Edit batches with `--why`; diff gates; verified squash merges | Mostly runtime; static only for constants and Facts |
| [Blood](../languages/blood/type-system.md#refinements-and-check-elision) | `where` refinements over unsigned integers (10 in std); `requires` and `ensures \|r\|` contracts (~200 `requires` and 8 `ensures` in std, 180 `requires` in apps) | No user-written proofs: facts come from the guards that dominate a check | What looks like a difference-constraint solver (`x - y <= c` closed by shortest paths) over integer facts (Inferred, medium); no SMT (Verified absence) | Unknown; the compiler is self-hosted and private; ownership is checked twice (front end, then a verifier over its IR) | The compiler; std's shipped proof and test results (`proofs/`, names only) | `blood profile --prove` reports what was proved; an unproved check stays a trap (`requires_violation`), a proved violation is a compile error; the site's "3 checks proved away · 0 runtime traps · 0 unsafe" is Claimed | Per-definition rechecks and test verdicts in the K2 store, explained by `--why-rechecked`; "32 ms" Unverified | Diagnostics state the rule then the fix, `--fix`, `--json`, grouped by root cause | Proved statically or trapped at run time; constants evaluated at build time |
| [Unison](../languages/unison/tooling.md#3-testing) | Tests (`test>`), `Equ`/`Refl` witness unused as proof | None | Property tests via abilities (`Each`, `Random`) | — | — | `Passed` / cached results | Pure tests cached by hash; survive renames; dependents rerun | MCP server runs transcripts | Runtime tests only |
| [Scala 3 (Iron)](../languages/scala3/metaprogramming.md#62-iron-refinement-types-from-inline) | `A :| C` refinement constraints | Given-search `Implication`s written by hand | `inline` evaluation of literals; no solver | Typer | — | Compile error with `DescribedAs` message | — | — | Literals static, else `refineEither` at run time |
| [Zig](../languages/zig/metaprogramming.md) | `comptime` asserts, `@compileError` "contracts" | None ("no type-level proofs") | Compile-time evaluation per call, fuel-bounded | — | — | Compile error | Calls memoized on argument values | — | Per-call evaluation only |
| [C# / F#](../languages/csharp/type-system.md) | None for refinements; `[NotNullIfNotNull]`-style annotations | None | — | CLR IL verifier (type safety only) | — | `CallerArgumentExpression` gives failing expression text | — | — | Runtime |
| [Python](../languages/python/type-system.md) | `TypeIs` predicates (unchecked bodies), pandera / jaxtyping runtime contracts | None | — | — | — | — | — | — | Runtime |
| [TS + effect](../languages/typescript-effect/effects.md#17-the-problems-in-code) | `invariants: {…}` closures, `Brand.make`, Schema filters (values, not types) | Today: `crates/symbolic` + z3 over an oxc-lowered IR | `prove.rs` (z3), explicit-state search, walks; ~20 hand summaries; strategies fixed by model shape | z3 + our Rust re-implementation of effect | ~700 hand ports, "effect behaves as our copy says" | Proved / Checked / Sampled / Unknown ("not followed") | — | — | Runtime predicates; prover re-derives types |
| [Wing](../languages/wing/phases.md#3-what-the-compiler-rejects) | None for values (`assert`, `fromJson` schema checks); phase on every function type; an inferred per-closure `_liftMap` (object × method) acts as the permission spec | None | Lift analysis after type checking (syntactic, no data flow); no solver | Type checker (`Phase::can_call_to`) | Hand-written operation → IAM tables per resource per cloud (`onLift`); `lift {…}` block bodies; `extern` signatures ("assumed") | Compile errors; on `sim`, a runtime permission error naming caller, operation and resource | — | — | Phases static; permissions enforced only at run time (simulator RPC server, cloud IAM) |

**Batch A: ownership and effects family.** Same columns. Four of these (the Rust ecosystem, SPARK, Move, ATS) verify user programs; the other six verify only through their type systems, or prove properties of their calculi on paper or in Rocq/Coq.

| Language | Spec form | Proof style | Automation | Kernel / TCB | What is trusted beyond kernel | Verdict / axiom reporting | Caching / incrementality | AI workflow support | Runtime vs static |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Rust ecosystem](../languages/rust/verification.md#5-one-function-six-verifiers) (Verus, Creusot, Prusti, Kani, Flux, Aeneas) | None stable (`core::contracts` is nightly and compiles to run-time checks); each tool has its own: Verus `requires`/`ensures` in `verus!`, Creusot Pearlite attributes, Prusti attributes, Kani attributes plus harnesses, Flux refinement types, Aeneas Lean theorems | Auto-active (Verus, Creusot, Prusti); bounded harnesses (Kani); liquid inference (Flux); translation to a pure Lean program, then Lean proofs (Aeneas) | Z3 (Verus; Prusti via Viper; Flux via liquid-fixpoint); Why3 portfolio (Creusot); CBMC/SAT (Kani); Lean tactics (Aeneas) | No kernel for the SMT tools; Lean kernel for Aeneas; Rocq for RustBelt/RefinedRust (a model of the type system, not rustc) | rustc, each tool's translation, per-tool std specs (vstd, creusot-std, `extern_spec`), proc macros, `assume`/`external_body`/`#[trusted]`; for safe Rust, every `unsafe` block it depends on | Solver verdict, no proof object (except Aeneas); Verus `--no-cheating` rejects assumptions outside transitively closed `#[verus::trusted]` code; Kani counterexample with concrete playback | Not stated on the page | Verus guide's LLM chapter and cheat checker; SymCrypt: 237 KLOC of agent-written Lean for 16.7 KLOC of Rust, kernel-checked | Safe-Rust guarantees static; bounds and overflow checked at run time; nightly contracts run-time; verifiers static |
| [SPARK](../languages/spark/verification.md) | Executable Ada aspects: `Pre`, `Post`, `Contract_Cases`, predicates, invariants, `Loop_Invariant`/`Loop_Variant`, ghost code, lemma procedures; data/flow contracts `Global`, `Depends` | Auto-active: assertions, ghost code and lemma calls until the solvers succeed; manual proof in Coq 8.11 (effectively abandoned) | Flow analysis (dependence graph, no values) + one Why3 VC per run-time check and per contract → cvc5, Z3, Alt-Ergo, COLIBRI | None: GNATprove, Why3 and the provers; "the first 'valid' wins" | A published, tagged "Complete List of Assumptions" (`[SPARK_EXTERNAL]`, `[SPARK_FLOATING_POINT]`, `[ADA_SUBPROGRAMS]`, …); every `Annotate`/`Assume` | Per-check summary table by category × technique (Flow / Interval / Provers / Justified / Unproved) with prover attribution; SARIF; why a prover stopped (SPARK 27) | Local or memcached proof cache with provenance (`--report=provers`); session files and proof manifests for `--replay`; `--steps` for reproducible runs | `AGENTS.md` and skills for developing GNATprove, not for users; located messages with "possible fix" lines, validated counterexamples and `--limit-subp` suit an agent loop ([tooling §8](../languages/spark/tooling.md#8-ai-and-agent-workflow)) | Both: the same contract proves or runs (`-gnata`); proved checks removed with `-gnatp`; `Static` assertion level never runs |
| [Move](../languages/move/verification.md) | MSL `spec` blocks: `requires`, `aborts_if` (an iff), `ensures`, `modifies`, struct / global / `update` invariants, schemas, ghost variables; behavioral predicates (`requires_of<f>`), lemmas (2.4) | Auto-active: SMT, plus Move 2.4 `proof` blocks (`assert`, `split`, `calc`, `apply lemma`) | Boogie → Z3 or cvc5 after ~16 bytecode processors (reference elimination, monomorphization, invariant injection); 40 s per condition; WP spec inference | None; experimental Lean backends (Aptos Verex, Sui Prover `--backend lean`) | Boogie, its prelude, solvers; `[abstract]`, `axiom`, `assume [trusted]`, `pragma verify = false`, `pragma intrinsic`. For safety: the bytecode verifier and VM (the source compiler is outside the TCB) | Error with counterexample mapped to Move source; `assume [trusted]` warned; `--check-inconsistency` for vacuous specs; no per-theorem aggregation | Sui Prover: distributed solving on AWS Lambda with Redis caching | MCP service and Claude plugin; agent + WP inference scored by withheld mutants; Sui `/sui-prover` plugin | Specs static only; aborts at run time; bytecode verifier at publish |
| [ATS](../languages/ats/verification.md) | Static indices in types (`int(n)`, `list(a, n)`); `dataprop`/`dataview` relations; proofs as erased values beside data (`(pf \| x)`); `praxi` axioms | Total proof functions (`prfun`), induction as recursion with a metric; no tactics | Built-in Fourier–Motzkin solver (linear int/bool/addr); optional Z3 through exported constraints | No separate kernel: the patsopt typechecker (180K+ lines of ATS1) | `praxi`, unimplemented `extern prfun`, `$solver_assert`, `$UNSAFE` casts, `castfn`, embedded C, the C compiler | Typecheck pass/fail; "no command that lists the axioms a theorem depends on" | — | — (third-party bats-lang: reject fixtures, proof mutation) | Static; proofs erased before C |
| [Koka](../languages/koka/verification.md) | Effect rows as specs (`total`, `div`, `exn`, `st<h>`); `fip`/`fbip`/`tail` claims; no contracts | None user-level; paper proofs of the calculi; Coq/Iris proofs that imperative BST algorithms equal Koka's functional ones | Syntactic termination checker; `CheckFBIP` | None: the compiler | Compiler, `kklib`, C compiler; `pretend-decreasing`, `unsafe-total` (used by the stdlib's own `hnd.kk`) | Type errors; `fip` violations are warnings | — | — | Static types; `assert` removed in optimized builds |
| [Effekt](../languages/effekt/verification.md) | Effect sets and capture sets (`at {}`); no contracts | None user-level; System C mechanized in Coq; paper proofs per compilation strategy | — | None: the type checker (tested); a Core type checker runs only under a debug flag | Externs and their declared captures; runtimes; open hole [#1176](https://github.com/effekt-lang/effekt/issues/1176) | Type errors | — | — | Static |
| [OxCaml](../languages/oxcaml/verification.md) | Modes, `[@zero_alloc]`; `law_?` declarations (Alpha, parse only); Gospel specs in comments (external) | None in the language; DRF calculus mechanized in Rocq/Iris; external CFML, Cameleer, Rocq extraction | Mode inference; external Why3 via Cameleer | — (Rocq for the papers) | The compiler; documented calculus-to-compiler gaps | `Error: Laws are not supported yet.`; `ocamllaws extract` | — | — | Static modes; Ortac runtime assertion checking (external) |
| [Hylo](../languages/hylo/verification.md) | Contracts in doc comments (`- Requires:`), some checked by `precondition`; laws in prose | None; Swiftlet soundness on paper | Borrow checker as an abstract interpreter over IR | None: the compiler | The compiler | Compile errors | — | — | Static safety; preconditions trap |
| [Swift](../languages/swift/verification.md) | `precondition`/`assert` only | None | Built-in SIL dataflow: definite init, exclusivity, move, lifetime, isolation | None: the compiler | `@unsafe` code, marked by `unsafe expr` under `-strict-memory-safety` | Compile errors; a grep-able list of `unsafe` sites | — | — | Runtime traps; `-Ounchecked` removes them |
| [Vale](../languages/vale/memory.md#14-proofs-and-erasure) | None (no `verification.md`) | None | — | — | — | — | — | — | Linear structs (Higher RAII) static; generational checks halt at run time |

**Batch B: provers, specification and language-oriented family.** Same columns. Five verify programs with proofs (Rocq, Agda, Idris 2 by hand; F* and Dafny mainly by SMT); three check models or specs rather than shipped code (TLA+/Quint, P, and Cedar's Lean model of its own Rust); Haskell and Racket verify through separate tools (Liquid Haskell, QuickCheck; Rosette, contracts).

| Language | Spec form | Proof style | Automation | Kernel / TCB | What is trusted beyond kernel | Verdict / axiom reporting | Caching / incrementality | AI workflow support | Runtime vs static |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Rocq](../languages/rocq/verification.md) | Types (`Prop`, `SProp`), theorems, `sig` subsets, `Program` obligations; program logics as libraries (Iris WP, VST, interaction trees) | Terms; Ltac, Ltac2, SSReflect, Equations; Iris proof mode | Reflective `ring`/`lia`/`nia`/`congruence`; external solvers behind verified certificate checkers (SMTCoq, Micromega); CoqHammer reconstructs ATP proofs with `sauto` | ~36,400-line OCaml kernel (about 11,000 of it the bytecode and native compilers) with the guard checker and modules inside; `rocqchk` re-checks `.vo` files but shares the kernel's code; MetaRocq verifies a separate checker for a model (PCUIC) | `vm_compute`/`native_compute` casts (C interpreter, `ocamlopt`, linker), primitive specs (one was wrong), OCaml runtime, unchecked `Extract Constant`/`Extract Inductive` | `Print Assumptions`: axioms plus disabled guard/positivity/universe checks, definitional UIP, `Skip Qed Typecheck`; **not** VM/native use; `rocqchk -axiom-free` (9.4); public `critical-bugs.md` (~110 entries since 8.0, 18 credited to AI systems) | `.vo` per file; `Qed` bodies opaque, checked asynchronously (`-vos`/`-vok`); no content addressing | Datasets and learned provers (Rango 32% on CoqStoq), MCP servers over Pétanque, "Rocq Skills"; AI reviewers found most 2026 kernel bugs | Static; programs run only after extraction or CertiRocq |
| [Agda](../languages/agda/verification.md) | Types; inductive families; `Dec` records carrying proofs | Terms built by case-splitting holes; equational-reasoning combinators; `rewrite` | Mimer proof search (1 s, small problems); reflective ring and monoid solvers in stdlib; Schmitty calls Z3/CVC4 (third party) | **No kernel**: the whole type checker (unifier, case trees, coverage, termination, positivity, modalities, cubical Kan operations); `--double-check` re-runs an internal checker; `agda-core` WIP | Every postulate; `primTrustMe`; `--rewriting`, sized types, `COMPILE` pragmas; Schmitty's `because` postulate | `--safe` per module (coinfective); **no per-theorem axiom list**; issue label `false`: 94 closed, 10 open | Interface files; parallel checking with `-j` (2.9) | Interaction protocol (`--interaction-json`) as a scriptable API | Static; compiled to Haskell or JS |
| [Idris 2](../languages/idris2/verification.md) | Types; `Subset` with an erased proof; `total` | Total programs; hole-driven editing (`:cs`, `:am`, `:ml`, `:ps`, `:gd`) | Proof search and definition synthesis by bounded brute force; no tactics, no SMT | **No kernel**: elaborator, unifier, coverage, totality, positivity and linearity checks all trusted; `Type : Type` | `believe_me`, `assert_total`, `assert_smaller`, `assert_linear`, `%transform`, `%builtin`, foreign types | `%unsafe` only changes highlighting; no axiom listing; 12 open "proof of false" issues | `.ttc` per module; one open issue on stale dependents | IDE protocol shared by REPL and editors; `failing` blocks | Static; `covering` by default, `total` on request |
| [F*](../languages/fstar/verification.md) | Refinement types, `requires`/`ensures` as types, `Lemma`; effect labels (`Tot`, `GTot`, `Div`, `Nd`, `ST`); Pulse separation logic | SMT first: assertions, lemma calls, `calc`; Meta-F* tactics for what SMT cannot do; induction by recursion | Z3 (5.3.0) with `SMTPat` triggers, fuel, rlimit; context pruning on by default; normalizer | **No kernel**: since Nov 2026 the Core checker (~59k lines) is the only VC generator, elaborator and tactics untrusted; no proof terms | SMT encoding (an SMT-LIB injection bug in 2026), Z3, normalizer's native steps, extraction (Custard), KaRaMeL (paper proof of a core only), PulseCore's `run` | `--report_assumes error` forbids `assume`/`admit`; no per-theorem list; 26 soundness bugs to 2025 (Everest) plus nine fixed in 2026, some found by Opus 5 | `.checked` per module; hints (recorded unsat cores) removed Aug 2026; one SMT query per goal | Agent guide, proof-copilot plugin, MCP server; agent-written GC (~80k lines of F*/Pulse) and TLS (~$3,000 of tokens) | Static; refinements erased, so unverified callers can break them |
| [Dafny](../languages/dafny/verification.md) | `requires`/`ensures`/`invariant`/`decreases`/`reads`/`modifies`; ghost code; `function … by method`; two-state lemmas | Auto-active: lemmas as ghost methods, `calc`, `assert … by`; automatic induction | Boogie → Z3 (default 4.16.0); source-level trigger selection with matching-loop warnings | **No kernel, no proof object**: front end, Boogie translation, 1,696-line prelude, Boogie, Z3 | `{:axiom}`, `assume`, body-less lemmas, `{:extern}` contracts, `{:verify false}`, `decreases *`; compilers and runtimes | `dafny audit` (warnings or report, `--compare-report` for CI); `.doo` records verified-with-options; label `logic`: 53 issues, 3 open | CLI re-verifies everything (empty cache); language server caches by content hash | Best agent results of any verifier (vericoding 82.2% vs Lean 26.8%; AxDafny 92.7% on DafnyBench); benchmark authors built their own auditors | Static; `expect` checks an assumption at run time |
| [Cedar](../languages/cedar/verification.md) | Lean theorems about an executable Lean model; analysis queries `implies?`, `equivalent?`, `alwaysAllows?`, `neverErrors?`, `disjoint?` | Lean proofs of the model; differential random testing (DRT) of the Rust implementation against the model | Symbolic compiler to SMT, proved sound and complete; cvc5 (finite sets); ground hierarchy constraints instead of quantifiers | Lean kernel for the model and the compiler's proofs | cvc5's `unsat` (no reconstruction), the SMT-LIB printer and `Op` mapping, the Rust parser (tested) | Counterexamples are concrete requests replayable through the authorizer; no "unknown" for validated policies | 185 s to check all proofs and compile the model (2024) | — | Policies are data; analysis static; authorization run time |
| [TLA+ / Quint](../languages/tla/verification.md) | Invariants, action properties, temporal properties with fairness, refinement as implication; Quint `observation`s | TLAPS hierarchical proofs; inductive invariants; Lean proofs through Veil (Quint v0.35.0) | TLC (explicit-state, 64-bit fingerprints); Apalache (SMT BMC, k steps); Quint simulator; TLAPS backends Z3/Zenon/Isabelle/LS4; Veil SMT + `#updr` invariant search | No single kernel for TLAPS; Lean kernel on the Veil route | Each TLAPS backend; TLC (4 verdict-changing defects found by FuzzTLA in 2026), Apalache (17, not all stated to be verdict bugs); on the Veil route, SMT answers only under `--trust-smt` | TLC reports a fingerprint-collision probability; Veil check accepts "Lean's standard axioms alone" unless `--trust-smt`; simulator prints a replay seed | — | TLA+-Bench, TLAPS-Bench (best agent 44.3%); Quint skills, Quint Connect | Specs never run in production; connected by MBT and trace validation |
| [P](../languages/p/verification.md) | `spec` monitors observing events (`assert`, `hot`/`cold`); built-in obligations (no unhandled event, no deadlock); `scenario` coverage monitors | Schedule exploration; PVerifier inductive invariants with named lemmas | PChecker (random, PCT, POS, delay-bounding, feedback-guided), PEx (exhaustive with state caching), PVerifier (UCLID5 + Z3) | None: "No mechanised semantics or trusted kernel" | C# compiler, each backend, UCLID5, Z3; PObserve's hand-written log parsers | PChecker "0 bugs" is `Sampled`; PEx "correct up to step N"; PVerifier names the failing invariant | PVerifier proof steps cached | PeasyAI MCP server | Models checked; PObserve runs monitors over production logs |
| [Haskell](../languages/haskell/verification.md) ([Liquid Haskell](../languages/haskell/liquid-haskell.md)) | Types as lightweight proofs (parametricity, GADTs, `runST`); laws in documentation; LH refinements in `{-@ @-}` comments, measures, abstract refinements | QuickCheck/Hedgehog properties; LH proofs as `()`-returning Haskell functions; translation to Rocq (hs-to-rocq) or from Agda (Agda2HS) | LH: Horn constraints solved by liquid-fixpoint over qualifiers, Z3/cvc5; PLE unfolds reflected functions | None: GHC (Core Lint is a self-check); LH relative to its own core calculus | `lazy`, `assume`, global `invariant` in LH; RULES and type-checker plugin evidence in GHC | LH `SAFE`/`UNSAFE` with the failing constraint; no axiom accounting | LH per module as a GHC plugin | — | Mostly tests at run time; LH static |
| [Racket](../languages/racket/verification.md) ([Rosette](../languages/racket/rosette.md)) | Contracts with blame (`->i` dependent contracts); Typed Racket types; Rosette `assert`/`assume` | Rosette queries (`verify`, `synthesize`, `solve`); Redex random testing of semantics; Turnstile+/Cur (research) | Rosette's symbolic virtual machine (type-driven state merging) to Z3, cvc5, Boolector, Bitwuzla and others | None | The SVM and solver; unlifted Racket code silently escapes symbolic evaluation | Rosette `(unsat)` is bounded by finitization; contract violations name whom to blame; Turnstile+ `print-assumptions` | — | — | Contracts at run time; Typed Racket at boundaries; Rosette static within bounds |

**Batch C: web, staging, infrastructure and data family.** Same columns. None of these has a user-level prover; Ur/Web's UrFlow (an undocumented `-iflow` flag) is the one static checker of user-written properties. What they check instead is narrow and built in: security properties by construction (Ur/Web), effect sets and dependency permissions (Flix), constraints on concrete values and subsumption between schemas (CUE), types relative to the VM's own checks (Elixir), build integrity (Nix). Links, Flix, Elixir, Julia and Terra prove properties of their calculi or of the language on paper (Ur/Web and one Flix paper in Coq/Rocq); none ties those proofs to the implementation.

| Language | Spec form | Proof style | Automation | Kernel / TCB | What is trusted beyond kernel | Verdict / axiom reporting | Caching / incrementality | AI workflow support | Runtime vs static |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| [Ur/Web](../languages/urweb/verification.md) | Types (abstract HTML, SQL, URL, CSS types; context and form-field rows); UrFlow policies written as SQL queries (`sendClient`, `mayInsert`, `known(e)`) | None in programs; disjointness proofs written `!` and found by the checker; Featherweight Ur given meaning by elaboration into Coq | Record laws as definitional equalities; UrFlow: symbolic execution over all paths plus an E-graph prover for equality, `known` and buildability | None: the 55,000-line SML compiler; Featherweight Ur (Coq 8.3, `Axiom ext_eq`) covers a core only | FFI (auditable in `.urp` files), `bless`, `noXsrfProtection`, `safeGet`; heuristic optimisations | Compile errors; UrFlow prints what the user learns and the path's hypotheses | — | — | Static by construction; some well-typed programs fail later in the optimiser ([§3.17](#317-checked-claims-without-a-prover-built-in-properties-and-annotations)) |
| [Links](../languages/links/verification.md) | Types: effect rows (`wild` = cannot become SQL), session types, linearity | None in programs; a paper calculus with proofs per feature (CoreLinks, T-LINQ, λρ_eff, FST, EGV, `F°eff`) | Query normalisation (a theorem: tame flat queries become one SQL query) | None: the OCaml implementation; `IrCheck` re-types the IR | `unsafe sig` (the prelude types recursive `map` as tame); control-flow linearity off by default; client JSON and OCaml `Marshal` decoded unchecked | Type errors | — | — | Static; locations are run-time hints |
| [PureScript](../languages/purescript/verification.md) | Types (parametricity, roles); `Partial` constraint for non-exhaustive matches; class laws in doc comments | None | None; `purescript-quickcheck-laws` samples class laws | None: the compiler | FFI (any polymorphic type, no check); divergence untracked; the optimising backend treats non-totality as undefined behaviour | Type errors | Per module by content hash, no early cutoff | — | Static types; laws sampled at run time |
| [Elixir](../languages/elixir/verification.md) | Inferred set-theoretic types (no user signatures yet); `@spec` for Dialyzer; TLA+ models beside OTP protocols | None; soundness theorems for the core calculus on paper (LMCS 2026, ~70 pages of appendices) | Type inference with strong arrows; Dialyzer success typings; Concuerror; StreamData/PropEr | None: the compiler; "proof assistants" were used to find bugs (1.21 changelog, no public development found) | The VM's run-time checks are part of the soundness statement ("fails on a dynamic check") | Warnings only for code that certainly fails on dynamic inputs; Dialyzer: no false positives | Dialyzer PLT, incremental since OTP 26 | — | Types erased, no inserted checks; the BEAM checks every BIF and match |
| [Julia](../languages/julia/verification.md) | None; `@assume_effects`, `@inbounds` as unchecked assertions | None; formal models of subtyping, world age and type stability by researchers | Type inference reused as a checker (`@inferred`, JET, `TrimVerifier`); detectors for ambiguities, unbound parameters, closure boxes | None | `@assume_effects` ("undefined behavior" if wrong), `@inbounds`, `@generated` purity, `unsafe_*` | JET: "`No errors detected` does not imply that your entire codebase is free of errors" | — | `AGENTS.md` for contributors only | Dynamic; inferred effects used by the optimiser, not exposed as guarantees |
| [Terra](../languages/terra/verification.md) | None | None; a big-step semantics of staging (Terra Core) and a termination theorem for exotype property lookup, on paper | Type and scope checking of each generated fragment when it is built | None: the compiler, written in Lua and C++ | Every Lua generator (never checked); LLVM; C semantics | Compile errors | — | — | Generated code checked eagerly; generators never |
| [Nix](../languages/nix/verification.md) | Module `assertions`; option types; `allowedReferences`, `disallowedRequisites` | None; operational semantics in the 2006 thesis, store resolution as inference rules in the 2026 manual | Hashing; sandbox; reference scanning; `--check` rebuilds; NixOS VM tests | None: the daemon (root, several 2026 privilege-escalation fixes) | Signing keys for input-addressed paths; the bootstrap seed | `--check` names the derivation that "may not be deterministic"; a failed assertion fails evaluation | Every test and check is a derivation cached by the hash of its inputs | Contributor AI policy only | Evaluation-time assertions; build integrity enforced by the OS; reproducibility measured ([§3.23](#323-verifying-artefacts-integrity-hermeticity-reproducibility)) |
| [CUE](../languages/cue/verification.md) | Constraints are values (`>=1024`, regex, `!` required fields), unified with data; policy files owned by other teams | Checking by evaluation on concrete values; subsumption (`Value.Subsume`) between schemas | Constraint simplification (`>=3 & <=10 & >=5` → `>=5 & <=10`); disjunctions as bounded search | None: one Go evaluator, no formal semantics beyond the spec and `impl.md` | Everything; subsumption "could be a false negative"; regexes compared textually | Bottom with every disagreeing position; spec examples checked by `go test ./doc/ref` | — | — | Checked only for values present; schemas never proved satisfiable for all inputs |
| [Flix](../languages/flix/verification.md) | Effect sets (`\ {}`, `ef - IO`); `@Terminates`, `@Tailrec`; security contexts; laws in documentation | None; calculi proved on paper, one (System F<:B) in Rocq | Boolean unification for effects; structural-recursion check; static stratification of Datalog | None: the compiler | `unsafe IO`, unchecked casts and Java interop (forbidden in `plain`/`paranoid` dependencies); unchecked lattice laws | Errors only ("No Warnings, Only Errors"); `eff-check` fails when a dependency's effect signature changes | `effects.lock` hashes each dependency function's type-and-effect signature | "For LLMs" syntax page; LLM contribution policy | Static; `Assert` is an effect whose handler is chosen per test |

---

## 2. The same property, side by side

Wing has no law, contract or check-elision form, so it has no entry in §2.1–2.3; it appears in §3.11, §3.12 and §3.14. The same holds in Batch A for Koka, Effekt, Swift and Vale, whose checked claims are types, effect rows and annotations ([§3.17](#317-checked-claims-without-a-prover-built-in-properties-and-annotations)); Hylo writes laws and contracts in doc comments (row in §2.1). §2.4, added with Batch A, compares one function across the Rust verifiers, Move and SPARK; Batch B extends it with F*/Pulse, Rocq/Iris, Dafny and Liquid Haskell. In Batch B, Cedar, TLA+/Quint and P state properties of policies and state machines rather than of functions, so they appear in §3.1, §3.14 and §3.19–3.20 instead. Batch C has no proofs to compare; PureScript's packaged law checks appear in §2.1, and the rest appear in §3 (Ur/Web, Flix and CUE in §3.14 and §3.17; Elixir, Julia and CUE in §3.22; Nix in §3.23).

### 2.1 A list law

The property: appending lists adds their lengths (or the nearest real law each language page quotes).

**Lean 4 (real, [concepts.md §8](../concepts.md#8-lawstheorems-vs-functions-vs-types))** — tactic proof, induction + `simp`:

```lean
theorem length_append (xs ys : List α) : (xs ++ ys).length = xs.length + ys.length := by
  induction xs with
  | nil => simp
  | cons x xs ih => simp [ih, Nat.add_assoc]
```

**Lean 4 (real, [verification](../languages/lean4/verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs))** — the same shape closed by `grind`:

```lean
theorem BinTree.mirror_count (t : BinTree α) : t.mirror.count = t.count := by
  induction t <;> grind [BinTree.mirror, BinTree.count]
```

**AnTT (real, [Rattle verification §4](../languages/rattle/verification.md#what-it-looks-like))** — induction is recursion, opacity explicit, tactics as terms:

```antt
mirror-mirror {ℓ} : {A : Type ℓ} (t : Tree A) → mirror (mirror t) ≡ t
unfolding mirror
mirror-mirror leaf = refl
mirror-mirror (node l x r) = rw (mirror-mirror l, mirror-mirror r) refl
```

```antt
-- real: the inductive lemma a ruleset needs, since tactics do no induction
below-append : (limit : ℕ) (xs ys : List ℕ) → below limit (xs ++ ys) ≡ below limit xs ++ below limit ys
below-append _ [] _ = refl
below-append limit (x ∷ xs) ys = grind (append_assoc, below-append limit xs ys)
```

**Bend 2 (real, [verification](../languages/bend2/verification.md#laws-and-proofs))** — `law` + same-named `def`, explicit rewrites, no search:

```python
law comm:
  for +a: Nat
  for +b: Nat
  {add(a, b) == add(b, a) : Nat}

def comm(a, b):
  match a:
    case 0n:
      zero(b)
    case 1n+p:
      %succ(b, p) : {1n+add(p, b) == _ : Nat}
      %comm(p, b) : {1n+add(p, b) == 1n+_ : Nat}
      {==}
```

**Unison (real, [tooling](../languages/unison/tooling.md#3-testing))** — the same kind of claim as a sampled property, not a proof:

```unison
test> square.tests.prop1 = verify do
  Each.repeat 100
  a = Random.natIn 0 100
  b = Random.natIn 0 100
  labeled "multiplicative" do
    ensure (square a * square b == square (a * b))
```

**ATS (real, [verification](../languages/ats/verification.md#programming-with-theorem-proving))** — the law is a proof value returned beside the data (left of `|`) and erased before compilation; the relation `MUL` replaces a function in the statement:

```ats
fun{a:t@ype} list_concat{m,n:nat}
  (xss: list(list(a, n), m)) : [p:nat] (MUL(m, n, p) | list(a, p)) =
  case+ xss of
  | list_nil () => (MULbas() | list_nil())
  | list_cons (xs, xss) => let
      val (pf | res) = list_concat (xss)
    in
      (MULind pf | list_append<a> (xs, res))
    end
```

**Move 2.4 (real, [verification](../languages/move/verification.md#proofs-and-lemmas-move-24))** — a `spec lemma` over a spec function, induction by applying the lemma to itself, then used with triggers in another function's proof:

```move
spec lemma monotonicity(x: num, y: num) {
    requires 0 <= x;
    requires x <= y;
    ensures sum(x) <= sum(y);
} proof {
    if (x < y) {
        assert sum(y - 1) <= sum(y);
        apply monotonicity(x, y - 1);
    }
}
```

**SPARK (real, [verification §8](../languages/spark/verification.md#8-lemmas))** — induction as a ghost loop whose invariant is the induction hypothesis; the body is erased from the binary:

```ada
procedure Prove_Sorted (A : Nat_Array) with Ghost is
begin
  for K in 0 .. A'Length loop
    pragma Loop_Invariant
      (for all I in A'Range => (for all J in A'Range =>
          (if I > J and then I - J <= K then A (I) > A (J))));
  end loop;
end Prove_Sorted;
```

**OxCaml (real, Alpha, [verification](../languages/oxcaml/verification.md#laws-in-oxcaml))** — laws parsed and serialized into compiled artefacts for an external consumer; the compiler does not check them yet:

```ocaml
law_? length_nonneg (xs : 'a list) : length xs >= 0
(* Error: Laws are not supported yet. *)
```

Batch B adds six more ways to state and close the same kind of law.

**Rocq (sketch, [verification](../languages/rocq/verification.md#ltac-scripts))** — the Ltac script the page calls "fragile under change because they depend on hypothesis names and goal order":

```coq
Lemma app_length : forall A (l1 l2 : list A), length (l1 ++ l2) = length l1 + length l2.
Proof.
  intros A l1 l2. induction l1 as [| x t IH]; simpl.
  - reflexivity.
  - rewrite IH. reflexivity.
Qed.
```

**Agda (real, PLFA, [verification §1](../languages/agda/verification.md#1-proofs-as-programs))** — the compact form of an equational proof; the long form writes every step as `≡⟨ … ⟩`:

```agda
+-assoc′ : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc′ zero    n p                          =  refl
+-assoc′ (suc m) n p  rewrite +-assoc′ m n p  =  refl
```

**Idris 2 (real, docs, [verification §1](../languages/idris2/verification.md#equality-by-recursion-and-rewrite))** — the proof is valid in all cases only because of `total`; the default `covering` would accept a non-terminating "proof":

```idris
total
plus_commutes_S : (k : Nat) -> (m : Nat) -> S (plus m k) = plus m (S k)
plus_commutes_S k Z = Refl
plus_commutes_S k (S j) = rewrite plus_commutes_S k j in Refl
```

**F* (real, book, [verification §1](../languages/fstar/verification.md#1-the-proof-workflow-smt-first))** — the recursive call is the induction hypothesis, one more lemma call is a hint, Z3 does the rest:

```fstar
let rec rev_involutive #a (l:list a)
  : Lemma (reverse (reverse l) == l)
  = match l with
    | [] -> ()
    | hd :: tl ->
      rev_involutive tl;
      snoc_cons (reverse tl) hd
```

**Dafny (real, [overview](../languages/dafny/assessment.md#one-representative-program), [verification §3](../languages/dafny/verification.md#3-lemmas-induction-and-calc))** — Dafny inserts the induction hypothesis itself, so the body can be empty:

```dafny
lemma FibProperty(n: nat)
  ensures Fib(n) % 2 == 0 <==> n % 3 == 0
{ }   // automatic induction + Z3 prove it
```

**Liquid Haskell (real, POPL 2018, [liquid-haskell §5](../languages/haskell/liquid-haskell.md#ple-proof-by-logical-evaluation))** — with proof by logical evaluation (PLE) the proof shrinks to its induction skeleton; the statement is the refinement type `AppendAssoc`:

```haskell
app_assoc :: AppendAssoc          -- xs ++ (ys ++ zs) == (xs ++ ys) ++ zs
app_assoc [] ys zs     = ()
app_assoc (x:xs) ys zs = app_assoc xs ys zs
```

**Haskell QuickCheck and Racket Redex (real, [Haskell §2](../languages/haskell/verification.md#quickcheck), [Racket §4](../languages/racket/verification.md#4-redex-executable-semantics))** — the same kinds of claim sampled; Redex's counterexample is a float the author did not have in mind:

```haskell
prop_reverse_bad xs = reverse xs == xs
-- *** Failed! Falsified (after 3 tests and 3 shrinks): [0,1]
```

```racket
redex-check: counterexample found after 11 attempts:
((+inf.0) (0))
```

**Ours (provisional, [concepts.md §8](../concepts.md#8-lawstheorems-vs-functions-vs-types))**:

```
law length_map<A, B>(f: A -> B, xs: List<A>): length(map(f, xs)) == length(xs)
// no proof written → SMT or a library tactic tries it → verdict Proved or Unknown
```

| | Lean | AnTT | Bend | Unison | ATS | Move 2.4 | SPARK | OxCaml (Alpha) | Ours (floated) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Statement form | `theorem name : P` | `name : P` | `law name: …` | `test>` term of `[Result]` | Return type of a function (`(MUL(m,n,p) \| …)`) or a `prfun` signature | `spec lemma` with `requires`/`ensures` | Ghost procedure with `Pre`/`Post`, or a `Loop_Invariant` | `law_? name (args) : P` | `law name(...): P` |
| Proof location | Inline (`:= by …`) | Inline, or a separate `proofs/` record | Separate `def` (can live in another module) | n/a | Inline, threaded through the program | `proof { … }` block beside the lemma | Ghost body | None (extracted by `ocamllaws`) | Optional |
| Induction | `induction` tactic | Recursion | Recursion | n/a | Recursion with a termination metric | Self-`apply` | Ghost loop | n/a | Open (general induction, [§1.5](../design.md#15-the-prover)) |
| Unfolding | Reducible by default | `unfolding f` required | No defs unfolded first in conversion | n/a | Relations, not functions, in statements | Spec functions visible to SMT | Expression functions' bodies are their postconditions | n/a | Open |
| Strength | Proof for all inputs | Proof for all inputs | Proof for all inputs | 100 samples | Proof for all inputs, modulo unchecked `praxi` | SMT proof | SMT proof | Unchecked | `Proved` / `Unknown` |

Rust's verifiers state the same kind of lemma as a `proof fn` with an `ensures` (Verus, [§6](../languages/rust/verification.md#proof-functions-are-lemmas-openclosed-controls-what-other-modules-see)) or as a Lean theorem about the translated program (Aeneas); Hylo states trait laws in doc comments that no tool reads ([contracts as documentation](../languages/hylo/verification.md#contracts-as-documentation)).

Batch B, same rows:

| | Rocq | Agda | Idris 2 | F* | Dafny | Liquid Haskell | QuickCheck / Redex |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Statement form | `Lemma name : P` | Type signature of a function | Type signature, marked `total` | `Lemma (ensures P)` | `lemma` with `ensures` | Refinement type of a `()`-returning function | A Boolean property |
| Proof location | Inline `Proof. … Qed.` | Inline, built by filling holes | Inline, built by filling holes | Inline | Inline (ghost) | Inline | n/a |
| Induction | `induction` tactic | Recursion | Recursion | Recursion, the call is the hypothesis | Inserted automatically | Recursion | n/a |
| Unfolding | `Qed` opaque, `Defined` transparent | Definitional; `abstract`/`opaque` | Partial functions never unfold in types | SMT fuel per recursive function | Fuel 2 in assertions; `opaque`/`reveal`/`hide` | `reflect` + PLE, no fuel | n/a |
| Strength | Kernel-checked | Checked by the whole type checker | Checked by the whole front end, only if `total` | SMT, trusted | SMT, trusted | SMT, trusted; sound only with termination checking | Samples |

Laws attached to classes are the odd case in this batch. Haskell states them only in documentation, Idris 2 removed its lawful `Control.Algebra` hierarchy in v0.8.0, and Liquid Haskell's `--typeclass` mode states them as refined methods ([liquid-haskell §6](../languages/haskell/liquid-haskell.md#6-type-classes)).

Batch C adds the commonest outcome when there is no prover. PureScript writes class laws in doc comments and packages them as reusable sampled checks, one module per class; Flix's traits "are supposed to have laws", but the 2026 lexer has no `law` keyword and the lattice laws its Datalog relies on are unchecked ([Flix laws](../languages/flix/verification.md#laws)). **(real, `purescript-quickcheck-laws` `Test/QuickCheck/Laws/Data/Semigroup.purs`)**

```purescript
checkSemigroupGen gen = do
  log "Checking 'Associativity' law for Semigroup"
  quickCheck' 1000 $ lift3 associativity gen gen gen
  where
  associativity ∷ s → s → s → Boolean
  associativity x y z = ((x <> y) <> z) == (x <> (y <> z))
```

The PureScript page's option: one law declaration feeding both a proof attempt and, until it is proved, a property test ([PureScript options](../languages/purescript/verification.md#options-this-suggests)). In this document's grades that is a law whose verdict starts at `Sampled` and can rise to `Proved` without being restated (analysis).

### 2.2 A function contract

**Rattle (real, [verification §1](../languages/rattle/verification.md#1-contracts))** — contract in the header, meaning in AnTT, proof elsewhere:

```rattle
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}
```

```antt
-- proofs/Lib.antt: one field per generated goal
pub max {𝓁} : needs.max-needs {𝓁}
max = record { returns = λ known. elim known.if-x-y.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
```

And the desugared form every clause reduces to:

```rattle
fn divide(x: u8, y: u8) -> u8
    spec {
        λ run. total (λ _ _ _. no_effects) (λ _ _ y. 0 < y) run (λ _ x y result. result ≡ x / y)
            × partial (λ _ _ _. any_effects) (λ _ _ _. ⊤) run (λ _ _ y _. 0 < y)
    }
```

**Blood (real, [type-system](../languages/blood/type-system.md#contracts-requires-and-ensures-real))** — a contract in the header, discharged at each call from the caller's guards or kept as a trap:

```blood
// Real: std/bytes_ops.blood:89
pub fn std.bytes.find(buf: [u8], from: u64, to: u64, needle: [u8]) -> u64
    requires from <= to && to <= buf.len ensures |r| r >= from && r <= to {
```

**Blood (real, [type-system](../languages/blood/type-system.md#refined-types-in-std-real))** — a refinement in a type: `T(x)` traps if the rule fails, the derived `T.check(x)` returns `Option<T>`:

```blood
// Real: std/time.blood
pub type std.time.Month = u8 where self >= 1 && self <= 12;
let month: std.time.Month = std.time.Month((r + 1).to_u8());
```

**Blood (claimed, sketch image, [type-system](../languages/blood/type-system.md#a-refinement-in-a-type-on-a-constant-claimed))** — the same rule on a constant; the shipped syntax matches, and a build-time error is Inferred (medium):

```blood
type Port = u16 where 1 <= self
const BROKEN: Port = 0
```

**Ship (real, [type-system](../languages/ship/type-system.md#ensure-invariants))** — `ensure` is a runtime check, discharged only for constants:

```ship
type PortRange #{
  ensure = fn(r: PortRange) {
    if r.low > r.high {
      error :inverted(r.low, r.high)
    }
  };
} = {
  low: Int #{ ensure = check_port; };
  high: Int #{ ensure = check_port; }
};

/// Constant construction is proven at compile time, so its error row is empty
fn standard_web_ports(): PortRange errors [] =
  PortRange { low = 80, high = 443 };
```

**Scala 3 + Iron (real, [metaprogramming](../languages/scala3/metaprogramming.md#62-iron-refinement-types-from-inline))** — literal checks, hand-written implications:

```scala
val y: Int :| Greater[5] = 3                       // -- Constraint Error -- Should be greater than 5
given [V1, V2](using V1 > V2 =:= true): (Greater[V1] ==> Greater[V2]) = Implication()
val z: Int :| Greater[0] = x                       // accepted: 5 > 0 proved by the typer
def parse(s: String): Either[String, String :| BucketName] = s.refineEither[BucketName]   // run time
```

**TS + effect (real, [effects](../languages/typescript-effect/effects.md))** — invariant as a closure the verifier must interpret:

```ts
invariants: {
  NeverOverdrawn: (a) => a._tag !== "Open" || a.balance >= 0,         // runtime predicate
},
```

**SPARK (real, [verification §4](../languages/spark/verification.md#4-functional-contracts))** — executable Ada expressions; `Contract_Cases` must be disjoint and complete, and GNATprove proves both:

```ada
procedure Add_To_Total (Incr : in Integer) with
  Contract_Cases => (Total + Incr < Threshold  => Total = Total'Old + Incr,
                     Total + Incr >= Threshold => Total = Threshold);
```

**Move (real, [verification](../languages/move/verification.md#global-invariants))** — `aborts_if` lists every abort exactly (an unlisted abort is a verification error), and a global invariant constrains all of storage:

```move
spec transfer {
  let from_addr = Signer::address_of(from);
  aborts_if from_addr == to;
  aborts_if bal(from_addr) < amount;
  aborts_if bal(to) + amount > Limits::max_u64();
  ensures bal(from_addr) == old(bal(from_addr)) - amount;
  ensures bal(to) == old(bal(to)) + amount;
}
invariant forall acc: address where exists<Account>(acc):
  bal(acc) >= AccountLimits::min_balance();
```

**Verus (real, [Rust verification §2](../languages/rust/verification.md#safe-vs-unsafe))** — a precondition replaces a run-time check: once callers are proved to meet `i < self.len()`, the body may index unchecked:

```rust
pub fn index(&self, i: usize) -> (r: &A)
    requires
        i < self.len(),
    ensures
        *r === self[i as int],
{
    unsafe { self.vec.get_unchecked(i) }
}
```

**ATS (real, [verification](../languages/ats/verification.md#specifications-for-programs-that-differ-from-their-specification))** — the postcondition is a proof in the return type; the loop invariant is a proof argument:

```ats
fun ifact2 {n:nat} .<>. (n: int (n)) :<> [r:int] (FACT(n, r) | int r) = let
  fun loop {i:nat|i <= n}{r:int} .<n-i>.
    (pf: FACT(i, r) | n: int n, i: int i, r: int r) :<> [r:int] (FACT(n, r) | int r) =
    if n - i > 0 then let
      val (pfmul | r1) = imul2 (i+1, r) in loop (FACTind(pf, pfmul) | n, i+1, r1)
    end else (pf | r)
in
  loop (FACTbas() | n, 0, 1)
end
```

**Dafny (real, manual §6.4.3, [verification §1](../languages/dafny/verification.md#1-contracts-in-one-example))** — the specification is a pure function and the compiled body is a loop proved equal to it; only the loop ships:

```dafny
function Fib(n: nat): nat {
  if n < 2 then n else Fib(n - 2) + Fib(n - 1)
} by method {
  var x, y := 0, 1;
  for i := 0 to n
    invariant x == Fib(i) && y == Fib(i + 1)
  {
    x, y := y, x + y;
  }
  return x;
}
```

**Liquid Haskell (real, LH blog, [liquid-haskell §1](../languages/haskell/liquid-haskell.md#a-real-error-message))** — the contract is a refinement type in a comment, so plain GHC still compiles the module; the error names the inferred type, the required type and the facts in scope (abridged); at a call site, a guard such as `n > 0` enters the context and discharges the precondition:

```haskell
{-@ type Pos = {v:Int | 0 < v} @-}
{-@ incr :: Pos -> Pos @-}
incr :: Int -> Int
incr x = x - 1
--   The inferred type  VV : {v : GHC.Types.Int | v == x - 1}
--   is not a subtype of the required type  VV : {VV : GHC.Types.Int | 0 < VV}
--   in the context  x : {v : GHC.Types.Int | 0 < v}
```

**F* (real, [overview](../languages/fstar/assessment.md#1-refinement-types-proved-by-smt-with-no-proof-terms))** — the postcondition is the result type; a failure is reported as Error 19:

```fstar
let incr5 (x:int) : y:int{y = x + 1} = x + 1
```

**Rocq (real, manual "Program Fixpoint", [verification](../languages/rocq/verification.md#term-proofs-and-program-obligations))** — the contract is a subset type; `Program` leaves the arithmetic for each branch as obligations to prove afterwards:

```coq
Program Fixpoint div2 (n : nat) : { x : nat | n = 2 * x \/ n = 2 * x + 1 } :=
  match n with
  | S (S p) => S (div2 p)
  | _ => O
  end.
```

| | Dafny | Liquid Haskell | F* | Rocq | Idris 2 / Agda |
| --- | --- | --- | --- | --- | --- |
| Where the spec lives | Header clauses; `function … by method` pairs | Refinement type in a `{-@ @-}` comment | Refinement type or `requires`/`ensures` as types | Subset type `{x \| P}` or a separate lemma | Indexed type, or `Subset` with an erased (quantity 0) proof |
| Language of the predicate | Dafny expressions, ghost-only constructs allowed | Quantifier-free logic: linear arithmetic, measures, uninterpreted functions | F* terms | Gallina `Prop` | The language itself |
| Non-constant inputs | Proof obligation; every partial operation (`/`, indexing) also gets a well-formedness check where it is used | Proof obligation; local refinements inferred from qualifiers | Proof obligation to Z3 | Obligation proved by tactics | Must be proved by hand |
| Caller sees | Contract only (methods); function bodies unless `opaque` | Exported signature; exported holes become `true` | The type; body hidden by interfaces or `opaque_to_smt` | The type; `Qed` bodies opaque | The type |
| At run time | Erased; `expect` checks a fact | Erased; proofs are never forced | Erased; unverified callers can violate it | Erased by extraction | Erased by quantity 0 |

Dafny's checks on partial operations are the nearest Batch B relative of §2.3's bounds-check elision: the obligation for `10 / a.Length` in an `ensures` is checked before the body is considered, and the 2,114 expected-output files in Dafny's test suite count 110 "possible division by zero" errors ([Dafny §1](../languages/dafny/verification.md#partial-functions-are-checked-at-every-use)). Liquid Haskell's 2014 case study found a real out-of-bounds write in `Data.Text`'s `mapAccumL` ([liquid-haskell §7](../languages/haskell/liquid-haskell.md#haskell-symposium-2014-real-world-properties)).

**Ours (provisional, [§6.1](../design.md#61-refinements-and-dependent-types), [§9.1](../design.md#91-laws))**:

```
type Balance = Int where self >= 0
fn withdraw(b: Balance, amt: Nat where amt <= b) -> Balance = b - amt   // obligation → SMT
law withdraw_keeps_balance(b: Balance, a: Nat where a <= b): withdraw(b, a) + a == b
```

| | Rattle | Blood | Ship | Iron | TS + effect | SPARK | Move | Verus | ATS | Ours (floated) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Where the spec lives | Function header + `specs/` | Type (`where`, unsigned integer bases only) or header (`requires`, `ensures \|r\|`) | Type attribute (`ensure`) | Type (`:|`) | Value (`invariants`, `Brand.make`) | Aspects on the declaration; predicates on types | `spec` block beside the code or in a separate spec module | Header inside `verus!` | Type indices and proof arguments/results | Type (`where`) + `law` |
| Language of the predicate | AnTT (math values: `u8` is `ℕ`) | Blood boolean expression over `self` or the parameters | Ship function raising errors | Phantom type + inline test | JS closure | Ada Boolean expressions (executable; overflow in a contract is itself a check) | MSL: Move subset with unbounded `num`, quantifiers, `old` | Rust syntax with `int`/`nat`, `spec fn` | Statics: a separate sort language (`int`, `bool`, `addr`, `prop`) | Same language |
| Non-constant inputs | Proof obligation | Proved from dominating guards, else a run-time trap; a proved violation is a compile error | Runtime check, typed error | Runtime `refineEither` | Runtime, throws | Proof obligation, or a run-time check under `-gnata` (same text) | Proof obligation; nothing at run time | Proof obligation | Constraint for the solver, or a hand proof | Obligation → SMT / proof |
| Caller sees | Contract only, never body | Refined type; contract in the signature | Error row | Refined type | `number` | Contract (`Refined_Post` hidden); local subprograms without contracts are inlined for proof | Spec; body too unless `pragma opaque` | Contract; `closed spec fn` bodies hidden | The type | Signature (incl. contract) |
| Multi-parameter relations | Yes (`requires`, `spec`) | Yes (`requires from <= to && to <= buf.len`); no quantified contracts | Via record `ensure` | No | Yes (closure) | Yes, quantified (`for all`) | Yes, quantified; global and `update` invariants over all storage | Yes, quantified | Yes, linear facts automatically; nonlinear by hand | Open: `where` on params vs `requires` ([Blood Q](../languages/blood/type-system.md#questions-for-us)) |
| Errors specified | — | Trap kind | Error row | — | — | `Exceptional_Cases` per exception | `aborts_if` is an iff; `aborts_if_is_partial` opts out | Panic-freedom proved | — | Error row ([§7](../design.md#7-effects-errors-handlers-layers)) |

### 2.3 Bounds-check elision

**Ship (real, [runtime](../languages/ship/runtime.md#facts-proofs-used-to-delete-checks))** — a Facts pass, invisible to the user:

```ship
fn sum_indexed(items: Std.Array(Int)): Int = {
  let mut total = 0;
  let mut i = 0;
  let len = Std.Array.len(items);
  while i < len {
    total := total + Std.Array.at(items, i);
    i := i + 1
  };
  total
};
// Facts prove 0 <= i < len and no overflow; native lowering drops both checks
```

**Blood (real code, claimed caption, [type-system](../languages/blood/type-system.md#refinements-and-check-elision))** — the loop guard is the "compiler fact":

```blood
while starts - at >= 32 {                      // the guard is the "fact"
    let mut pm: u64 = ((std.simd.u8x32.load(a, at) == vc1)
                     & (std.simd.u8x32.load(b, at) == vc2)).bitmask().to_u64()
    ...
    at = at + 32
}
// proved: "3 checks proved away · 0 runtime traps · 0 unsafe"
// rust:   "same machine code · 3 unsafe blocks"
```

**Rattle (real, [verification §2](../languages/rattle/verification.md#loop-invariants-go-in-proofsinvariantsantt))** — bounds goals are generated and named (`in_bounds-a`); the author supplies the loop invariant:

```rattle
#[total]
fn count_above(readings: &[u32], limit: u32) -> usize
    ensures { result ≡ specs.above limit readings.now }
{
    let mut count = 0;
    for &x in readings {
        if x > limit { count += 1; }
    }
    count
}
```

```antt
count_above = record {
  loop-x = λ now. (now.count + above now.limit now.x-iterator ≡ above now.limit now.readings.now)
                × (now.count + length now.x-iterator ≤ length now.readings.now);
}
```

**SPARK (real, [verification §3](../languages/spark/verification.md#3-absence-of-run-time-errors))** — every Ada run-time check is a VC even when suppressed; a binary search without loop invariants fails two, and the message names the invariant to add. Once all are proved, `-gnatp` removes the checks from the binary:

```text
 medium: array index check might fail
--> binary_search.adb:28:16
   28 |             if A (Med) < I then
      |                   ^~~
      + reason for check: value must be a valid index into the array
      + possible fix: loop at line 23 should mention Med in a loop invariant
```

**ATS (real, [verification](../languages/ats/verification.md#how-a-constraint-is-discharged))** — `arrayref(a, n)` reads are unchecked because the index type proves the bound; the linear solver stops at multiplication, so the programmer supplies the nonlinear facts:

```ats
implement{a} matrix_get{m,n}{i,j} (A, n, i, j) = let
  val (pf | _in_) = imul2 (i, n)
  prval ((*void*)) = mul_elim(pf)                 // i*n == _in_
  prval ((*void*)) = mul_nat_nat_nat(pf)          // _in_ >= 0
  prval ((*void*)) = mul_gte_gte_gte{m-1-i,n}()   // (m-1-i)*n >= 0
in
  A[_in_+j]                                       // A[i*n+j] alone "fails to typecheck!!!"
end
```

Verus's `Vec::index` (§2.2) is the same move in an SMT verifier: a proved `requires` licenses `get_unchecked`.

| | Ship Facts | Blood | Rattle | SPARK | ATS | Verus |
| --- | --- | --- | --- | --- | --- | --- |
| User writes | Nothing | A guard | Contract + loop invariant | Preconditions mirroring defensive checks, precise range types, loop invariants | Index types; hand proofs for nonlinear arithmetic | `requires`, loop invariants |
| Proof visible to user | No (`DeclProofs` internal) | Report only (`profile --prove`) | Yes: named goals, checked by AnTT | Per-check messages and the summary table's "Run-time Checks" row | Proof terms in the code | Solver verdict |
| Effect of failure | Check stays | Check stays as a trap; a proved violation is a compile error | Build fails with open goal | Message with severity and a "possible fix"; the check stays unless `-gnatp` | Typecheck fails | Verification fails |
| Purpose | Optimization | Safety without `unsafe` | Verification; elision follows | AoRTE ("silver"); elision follows | Safety and speed with no runtime | Verification; elision follows |

Swift keeps bounds and overflow traps unless the whole build uses `-Ounchecked` ([Swift verification §3](../languages/swift/verification.md#3-run-time-checks-as-evidence)): elision by switch, not by proof.

### 2.4 Mutation through a reference: one function, many verifiers

Added with Batch A. The property: incrementing through a mutable reference adds one. It is the smallest program that shows how a verifier models `&mut`, which is where ownership pays off ([§3.15](#315-aliasing-ownership-and-the-heap-model)). The Rust page compares six tools on it; four snippets are copied from each tool's docs and two (Prusti, Kani) are sketches in documented syntax ([Rust verification §5](../languages/rust/verification.md#5-one-function-six-verifiers)).

**Verus (real)** — `final(x)` is the prophesied value when the borrow ends:

```rust
fn add_1(x: &mut u8)
    requires *x < 255
    ensures *final(x) == *old(x) + 1
{
    *x += 1;
}
```

**Creusot (real)** — `^g` is the prophecy, `@` the mathematical view (unbounded `Int`), so the contract's `+ 1` cannot overflow:

```rust
#[check(ghost)]
#[requires(*g < i32::MAX)]
#[ensures((^g)@ == (*g)@ + 1)]
fn add_one(g: &mut i32) {
    *g += 1;
}
```

**Flux (real)** — the contract is a refinement type that changes the type of `*p` on exit:

```rust
#[flux_rs::spec(fn(p: &mut i32[@n]) ensures p:i32[n+1])]
fn incr(p: &mut i32) {
  *p += 1
}
```

**Prusti (sketch)** — `old(...)` in a postcondition:

```rust
#[requires(*x < u32::MAX)]
#[ensures(*x == old(*x) + 1)]
fn incr(x: &mut u32) { *x += 1; }
```

**Kani (sketch)** — the same contract, checked by a harness over a symbolic input:

```rust
#[kani::requires(*x < u32::MAX)]
#[kani::modifies(x)]
#[kani::ensures(|_| *x == old(*x) + 1)]
fn incr(x: &mut u32) { *x += 1; }

#[kani::proof_for_contract(incr)]
fn check_incr() { let mut x: u32 = kani::any(); incr(&mut x); }
```

**Aeneas (real)** — the `&mut u32` becomes an ordinary input and output; overflow surfaces as the `Result` failing:

```lean
def incr (x : Std.U32) : Result Std.U32 := do
  x + 1#u32
```

**Move (real, [verification](../languages/move/verification.md#reference-elimination))** — the prover deletes references before generating VCs (until 2026; prophecies are now the default encoding):

```move
fun increment(x: &mut u64) { *x = *x + 1 }
fun increment_field(s: &mut S) { increment(&mut s.f) }
// ⟹
fun increment(x: u64): u64 { x + 1 }
fun increment_field(s: S): S { s[f = increment(s.f)] }
```

**Move vs a heap language (sketch, from the [Move page](../languages/move/verification.md#why-ownership-makes-the-verification-conditions-simpler))** — the unique borrow implies the frame that a heap object must state:

```move
fun increment(c: &mut Counter) { c.value = c.value + 1 }
spec increment { ensures c.value == old(c.value) + 1; }
```

**SPARK (real, [verification §9](../languages/spark/verification.md#9-ownership-lets-the-prover-ignore-the-heap))** — pointers under ownership are modelled as "null or a value", so a swap of pointers is specified with a deep copy, not addresses:

```ada
procedure Swap (X, Y : in out Int_Acc) with
  Post => X.all = Deep_Copy (Y)'Old.all;
```

**Hylo (sketch, [verification](../languages/hylo/verification.md#what-mvs-gives-a-verifier))** — under mutable value semantics an `inout` parameter is read as a pure function returning the new value:

```text
fun offset_inout(target: inout Vector2, by delta: Vector2)
  ≡  offset : (Vector2, Vector2) → Vector2
```

| | Verus | Creusot | Prusti | Kani | Aeneas | Flux | Move Prover | SPARK | Hylo (no verifier) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Technique | SMT over VCs | Deductive (Why3/Coma) | Separation-logic VCs (Viper) | Bounded model checking (CBMC) | Translation to a pure program | Liquid types (Horn clauses) | SMT over Boogie | SMT over Why3 | — |
| `&mut` model | Prophecy `final(x)` | Prophecy `^x` | `old`, pledges | Concrete execution | Backward functions | Updatable reference types | Reference elimination; prophecy `$Mutation(v, f)` by default in 2026 | Pointer = null or value; `At_End_Borrow` prophecy for local borrows | `inout` = value in, value out |
| Spec lives in | `verus!`, Rust syntax | Attributes, Pearlite | Attributes | Attributes, harnesses | Lean theorems | Type signatures | `spec` blocks | Aspects | Doc comments |
| Proof object | None | Why3 session | None | None (counterexample) | Lean kernel term | None | None (Lean backends experimental) | None (session files for replay) | — |

The shared finding, stated by Verus, Creusot, the Move papers and SPARK's CAV 2020 paper alike: the ownership discipline lets the verifier treat `&T` as a value and `&mut T` as a value pair, so most VCs never mention a heap. Both prophecy implementations needed soundness work ([§3.15](#315-aliasing-ownership-and-the-heap-model)).

**Batch B: the same increment without a borrow checker.** None of these languages has Rust-style borrows, so each pays for the heap differently.

**F* / Pulse (real, [memory §7](../languages/fstar/memory.md#7-closures))** — ownership is a separation-logic resource in the contract: `pts_to x i` before, `pts_to x (i + 1)` after; the checker infers that nothing else the caller owns changed:

```pulse
fn next (i:erased int)
requires pts_to x i
returns j:int
ensures pts_to x (i + 1)
ensures pure (j == reveal i)
{
    let j = !x;
    x := j + 1;
    j
}
```

**Rocq / Iris (real, `tests/heap_lang.v`, [memory §14](../languages/rocq/memory.md#iris-separation-logic-as-a-library))** — the program is in a language defined inside Rocq (`heap_lang`), its specification is a weakest precondition, and the proof mode tactics step through allocation, load and store:

```coq
Definition heap_e : expr :=
  let: "x" := ref #1 in "x" <- !"x" + #1 ;; !"x".

Lemma heap_e_spec E : ⊢ WP heap_e @ E {{ v, ⌜v = #2⌝ }}.
Proof.
  iIntros "". rewrite /heap_e.
  wp_alloc l as "?". wp_pures. wp_bind (!_)%E. wp_load.
  wp_store. by wp_load.
Qed.
```

**Dafny (real fragments, manual §7.1.6 and §9.22–9.25, [memory §5](../languages/dafny/memory.md#frames-instead-of-ownership))** — no ownership: any number of references may alias, a method lists the locations it may write, and the verifier proves every other location unchanged:

```dafny
method M()
  modifies next   // may modify this.next.next and this.next.value, but NOT this.next
assert old(value) == 42;          // field value in the method's pre-state
ensures unchanged(`x0)            // field x0 of this has its old value
```

**Liquid Haskell (real, [liquid-haskell §1](../languages/haskell/liquid-haskell.md#a-refined-signature))** — no mutation at all: the increment is a pure function and the "after" value is the result:

```haskell
{-@ incr :: x:{v: Int | v > 0} -> {v: Int | v > x} @-}
incr   :: Int -> Int
incr x = x + 1
```

Idris 2 and Agda have the same pure model as Liquid Haskell; Idris 2 can additionally type a resource at quantity 1 so it is used exactly once, but its linearity is not a heap model for a prover ([Idris 2 verification §1](../languages/idris2/verification.md#proofs-cost-nothing-at-run-time-when-they-are-at-quantity-0)).

| | F* / Pulse | Rocq / Iris | Dafny | Liquid Haskell, Idris 2, Agda |
| --- | --- | --- | --- | --- |
| Technique | Separation logic checked by symbolic execution with many small SMT queries | Separation logic in a proof assistant, interactive proof mode | SMT over Boogie, dynamic frames | Refinement types / dependent types over pure values |
| Mutation model | `pts_to r #p v` with fractional permissions; aliases free, permissions not | Points-to `l ↦ v`, separating conjunction `∗`, invariants, ghost state | Heap as a map; `modifies`/`reads` sets, possibly computed from ghost state (`Repr`) | No mutation; value in, value out |
| Frame | Inferred by the checker | Framing rule, by the proof mode | Proved by the solver per call ("this is where the cost lives") | Not needed |
| Proof object | None (SMT) | Kernel term | None | None (LH); kernel-free checker (Idris 2, Agda) |
| Reported cost | Low*'s doubly linked list: "more than six months"; Pulse proves a prefix once and the suffix cannot break it | "Proofs are long and need experts" | IronFleet 3.6:1 proof-to-code at the implementation layer; VeriBetrKV "only slightly more stable" with linear types than with dynamic frames | — |

The batch adds the dynamic-frames end of the spectrum to §2.4's ownership end (analysis): Dafny keeps arbitrary aliasing and moves the cost into frame proofs, F*'s Low* did the same with `modifies` and region liveness before F* moved to Pulse's ownership resources, and Iris keeps ownership in the logic rather than the types.

---

## 3. Axes

### 3.1 Spec forms

| Form | Where seen | Example |
| --- | --- | --- |
| Proposition as type | Lean, AnTT, Bend | `theorem t : P`, `law comm: …` |
| Refinement on a type | Blood (`where`), Iron (`:|`), Lean subtype, ours | `type std.time.Month = u8 where self >= 1 && self <= 12` |
| Runtime invariant on a type | Ship `ensure`, effect `Brand.make` / Schema filters | `ensure = fn(r) { … error … }` |
| Header contract | Rattle, Blood (`requires`, `ensures \|r\|`), Ship `ensures` | `ensures { result ≡ … }` |
| Single run predicate | Rattle `spec { λ run. … }` | all clauses are sugar for it |
| Hoare triple over a monad | Lean `@[spec]` + `vcgen` | `⦃ P ⦄ prog ⦃ Q ⦄` |
| Effect/IO contract | Rattle `requires io`/`ensures io`/`limited_to` | log of syscalls |
| Witness law | Bend `exs` | returns `(head, proof)` |
| Domain invariant/transition | effect `invariants`/`transitions`, Ship `Invariant.*` | `AClosedAccountStaysClosed` |
| Derive-generated laws | Rattle derives (`Eq`, `Ord`, `Hash` laws; `Debug` exact bytes) | `#[derive(Debug)]` + `ensures { result ≡ [80, 111, …] }` |
| Executable contract (same text proves or runs) | SPARK; Rust nightly `core::contracts` (run-time only) | `Pre => Incr >= 0 and then …`, enabled at run time by `-gnata` |
| Exact error specification | Move `aborts_if` (iff, with codes); SPARK `Exceptional_Cases` | `aborts_if global<Counter>(a).value == 255;` |
| Data/flow contract | SPARK `Global`, `Depends` (generated when absent, checked when present) | `Global => (In_Out => Total), Depends => (Total =>+ Incr)` |
| Global / module invariant over storage | Move (`invariant`, `invariant update`, proved per module cluster) | `invariant forall acc: address where exists<Account>(acc): …` |
| Contract on a function parameter | Move 2.4 behavioral predicates; closures carry inline specs | `requires requires_of<f>(x)`, `ensures result == result_of<f>(y)` |
| Final value of a borrow | Creusot `^x`, Verus `final(x)`, Prusti `after_expiry`, SPARK `At_End_Borrow`, Move `$Mutation` | `ensures *final(x) == *old(x) + 1` |
| Indexed / liquid refinement type | Flux (`i32[n]`, `{v: 0 < v}`), ATS (`int(n)`, `list(a, n)`) | `fn(p: &mut i32[@n]) ensures p:i32[n+1]` |
| Proof as an erased value next to data | ATS (`(pf \| x)`, linear `view`s) | `[r:int] (FACT(n, r) \| int r)` |
| Effect type as specification | Koka (`total`, `div`), Effekt (capture set `at {}`), SPARK `Global => null` | `(int) -> total int` cannot loop, throw or touch state |
| Checked resource claim | Koka `fip`/`fbip`/`tail`, OxCaml `[@zero_alloc]`, Swift `@_noAllocation` (unofficial) | `fip fun rev-acc(…)` |
| Ghost / assertion levels | SPARK (`Runtime`, `Static`, user levels with dependencies); Verus `spec`/`proof`/`exec` modes | `pragma Assertion_Level (Gold, Depends => Silver);` |
| Law declared, checked elsewhere | OxCaml `law_?` (Alpha, extracted by `ocamllaws`); Gospel comments (external) | `law_? length_nonneg (xs : 'a list) : length xs >= 0` |
| Prose contract | Hylo doc comments (`- Requires:`, trait laws); Rust `// SAFETY:` and RFC 3458 unsafe fields; Haskell class laws in `base` documentation | `/// - Reflexivity: a == a is true.` (abridged) |
| Spec function plus proved implementation (added with Batch B) | Dafny `function … by method`; Cedar's Lean model against its Rust (by testing, not proof) | `function Fib(n: nat): nat { … } by method { … }` |
| Two-state predicate (old heap vs current heap) | Dafny `twostate lemma`, `old`, `fresh`, `unchanged` | `ensures old(SeqSum(s)) <= SeqSum(s)` |
| Measures and abstract refinements (a container carries a relation between its elements) | Liquid Haskell | `Map <{\root v -> v < root}, {\root v -> v > root}> k a` |
| Separation-logic triple over owned memory | Iris (`{{{ P }}} e {{{ RET v; Q }}}`), VST, F* Pulse (`requires pts_to r 'v`), CompCert's memory model | `{{{ is_lock γ lk R }}} acquire lk {{{ RET #(); locked γ ∗ R }}}` |
| Effectful program as an interaction tree, equivalence up to silent steps | Rocq ITrees (snippet below) | `Theorem echoed_id : forall n, echoed n ≈ Ret n.` |
| State machine: invariant, action property, temporal property with fairness | TLA+, PlusCal, Quint; P (`hot` states for liveness) | `invariant consistency = …`, `WF_hr(HCnxt)` |
| Refinement between specs as implication | TLA+ (`THEOREM Spec => V!Spec`); P `refines` tests (trace containment on visible events); IronFleet's hand-built embedding in Dafny | `V == INSTANCE Voting`, `THEOREM Spec => V!Spec` |
| Reachability witness (a vacuity guard) | Quint `observation`; P `scenario` monitors (`cold` = exercised) | `observation allCommitted = participants.forall(p => …)` |
| Monitor over an event stream | P `spec … observes …`; the same monitors run over production logs by PObserve | `spec ReqIdsAreMonotonicallyIncreasing observes eRequest { … }` |
| Relational query between two programs or policies | Cedar `implies?`, `equivalent?`, `disjoint?`; Zelkova "less-or-equally permissive"; LH relational signatures (experimental) | `implies? (ps₁ ps₂ : Policies) (εnv : SymEnv)` |
| Negative test: this must not check | Idris 2 `failing` blocks; LH `{-@ fail unsafe @-}`; Rattle "must not prove" variants | `failing` / `validRefl : 1 === 1` |
| Contract with blame at run time | Racket `->i` dependent contracts; Typed Racket boundaries | blame names the party that broke the promise |
| Claims about generated code | Haskell `inspection-testing` (`inspect $ 'lhs === 'rhs`, "this type does not appear") | a compile-time equality of two definitions after optimisation |
| Policy as a query over the program's own schema (added with Batch C) | Ur/Web UrFlow (`sendClient`, `mayInsert`, `mayUpdate`, `mayDelete`, `known(e)`) | `policy sendClient (SELECT * FROM user WHERE known(user.Pass))` |
| Constraints as values unified with data; policy as more constraints in another file | CUE | `height?: >10` in `policy.cue` beside `height?: int` in `schema.cue` |
| "At least as strict as" between two schemas or policies | CUE `Value.Subsume` | `newV.Subsume(oldV, cue.Schema())` |
| Effect set as a permission spec, recorded per dependency | Flix (`\ {}`, `ef - IO`, security contexts, `effects.lock`) | `"Clerk.work" = "sha256:527d…"` |
| Checked annotation on a definition without a proof | Flix `@Terminates`, `@Tailrec` | `@Terminates def size(t: MyTree[Int32]): Int32 = …` |
| Cross-option invariant over a merged configuration | Nix module `assertions` | `{ assertion = !config.services.rsyslogd.enable; message = "…"; }` |
| Typestate of a channel | Links session types (linear, row-polymorphic) | a channel's protocol, used exactly once |
| Unchecked user assertion the optimiser trusts | Julia `@assume_effects`, `@inbounds` | "Improper use of this macro causes undefined behavior" |

Rattle's "contracts that mislead" (real, [verification](../languages/rattle/verification.md#contracts-can-mislead)) is evidence about the spec *language* itself:

```rattle
// Looks like "result is Some(LIMIT)". Actually binds a fresh variable LIMIT: matches any Some.
ensures { elim result [ Some LIMIT ↦ ⊤ | None ↦ ⊥ ] }
// Correct:
ensures { result ≡ Some types.LIMIT }
```

Other listed traps: `-` on `ℕ` truncates, `n / 0 = 0`, an impossible `requires` proves anything.

Batch A adds evidence about spec languages from three sides. Move's `pragma aborts_if_is_partial` turns "aborts iff" into "if it aborts, this is why", and the book warns that new abort paths then "silently pass verification"; the Aptos framework's `coin.spec.move` uses it module-wide ([Move](../languages/move/verification.md#aborts_if-is-a-biconditional)). SPARK's guide warns about frame conditions: "it is very common to forget to write them" ([§5](../languages/spark/verification.md#5-loops)). Rust shows the cost of having no shared spec language: seven tools, seven syntaxes, std specs written once per tool and pinned to a toolchain ([Rust §12](../languages/rust/verification.md#12-contracts-in-the-language)). And Move's MSL cannot express a function returning `&mut T`, the one stated gap in its expressiveness.

Batch B adds the clearest evidence about specifications of effects. Rocq's interaction trees (ITrees) represent an effectful, possibly non-terminating program as a coinductive tree of operations; a handler interprets one effect signature into another, and programs are compared up to silent steps (`≈`). The Rocq page maps the pieces onto effect: a signature is a service tag's operations, a handler is a `Layer`, `interp` is `Effect.provide` ([Rocq effects §4](../languages/rocq/effects.md#effects-handlers-interpreters)). **(real, ITrees `examples/ReadmeExample.v`, lines joined)**

```coq
Definition echo : itree inputE nat := x <- trigger Input ;; Ret x.
Definition handler {E} (n : nat) : inputE ~> itree E :=
  fun _ e => match e with Input => Ret n end.
Definition echoed (n : nat) : itree void1 nat := interp (handler n) echo.

Theorem echoed_id : forall n, echoed n ≈ Ret n.
Proof.
  intros n. unfold echoed, echo.
  rewrite interp_bind. rewrite interp_trigger. cbn.
  rewrite bind_ret_l. rewrite interp_ret. reflexivity.
Qed.
```

The costs are on the same page: the library assumes classical axioms and UIP, every loop proof needs parameterized coinduction (paco), and running an extracted tree needs a hand-written OCaml driver that passes answers through `Obj.magic`, so "if it implements the event's meaning differently from the handler that was verified, the proof says nothing about the run" ([Rocq effects §5](../languages/rocq/effects.md#5-running-interaction-trees)). Two further findings about spec languages: TLA+-Bench found that only 41% of LLM-written specs that pass TLC "also have the same behaviors as their gold specification" ([TLA+ practice](../languages/tla/practice.md#llms-writing-specs)), and P's monitors "cannot read machine state", so PVerifier had to add direct state access for invariants ([P verification](../languages/p/verification.md#monitors-safety-and-liveness)).

Batch C adds two observations about spec languages without a prover. CUE's constraints *simplify* under `&` (`>=1 & <=1` becomes `1`), so two policies that cannot both hold become bottom before any data arrives; the Logic of CUE contrasts this with assertion languages (GCL, Jsonnet) that "do not (it would be quite complex), causing an ever-growing pile of assertions" ([CUE §1](../languages/cue/verification.md#constraints-simplify-so-contradictions-surface-early)). And UrFlow's policies are SQL queries over the application's own tables, so developers write "SQL, not logic", but the OSDI paper lists the matching trap: a forgotten `WHERE` in a *policy* silently authorises too much ([Ur/Web §4](../languages/urweb/verification.md#results-and-limits)), the policy-side twin of Rattle's misleading contracts.

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. Refinements only (`T where p`) | Iron | Can't relate several params or effects |
| B. Refinements + header `requires`/`ensures` | Blood (`where` for value sets, `requires` for relations), Rattle, SPARK (predicates + `Pre`/`Post`), Verus, Flux (both in the signature) | Two ways to say one thing |
| C. One `spec` predicate, clauses as sugar | Rattle | Spec language must reach runs and effects |
| D. Laws as separate declarations | Bend, Lean, Move `spec lemma`, OxCaml `law_?` (Alpha) | Laws only cover what someone writes (Taelin) |
| E. Hoare triples per handler | Lean `vcgen` | Needs a WP instance per handler; composition over Layers open |
| F. Executable contracts: one text, proved or run (added with SPARK) | SPARK; Rust nightly contracts (run only) | Specs must be computable; non-executable parts need a `Static`-like level; overflow inside contracts becomes a check |
| G. Exact error specs by default, partial as an opt-out (added with Move) | Move `aborts_if` | Verbose; production code flips the pragma widely |
| H. Data/flow contracts generated from bodies and checked when written (added with SPARK) | SPARK `Global`/`Depends` | Coarse for code outside the analysed subset; no values, so false alarms |
| I. Specs in the language's own type system only, no separate spec language (analysis) | Flux, ATS (indices); [Rust Q3](../languages/rust/verification.md#questions-raised); Liquid Haskell, F* (refinements as types) | Must be decidable (Flux, ATS, LH's quantifier-free logic) or the type checker becomes a prover (F*: "Type checking is undecidable") |
| J. Specs as observers of the effect stream, written in the program's own language (added with P) | P `spec` monitors, `hot`/`cold`; PObserve on logs | Observers see events only, so state must be announced; liveness is approximated on finite runs |
| K. Reachability witnesses beside invariants, as a vacuity guard (added with Quint, P) | Quint `observation`, P `scenario` | Someone must write the witnesses; a vacuous spec otherwise satisfies every invariant |
| L. A pure spec function and an efficient body proved equal (added with Dafny) | Dafny `function … by method` | Two definitions per function |
| M. Effects specified by interaction trees with handlers, equivalence up to silent steps (added with Rocq) | Rocq ITrees, Vellvm | Classical axioms and UIP in the library; coinduction for loops; the run-time driver is outside the proof |
| N. Policies written as queries in the language the data already lives in, checked against code with no program annotations (added with Ur/Web) | UrFlow | Only a SQL fragment (no outer joins, grouping, `EXCEPT`); a forgotten `WHERE` in a policy silently authorises too much |
| O. Specs as constraints that are ordinary values, combined by unification (added with CUE) | CUE | Checked only for the values present; no "for all inputs" except by subsumption |
| P. A partial order between specs (subsumption) as a first-class query (added with CUE) | CUE `Value.Subsume`; Cedar `implies?` is the decided version | Exact only for bounds, literals, structs, closedness; regexes and cross-field constraints are not compared |

### 3.2 Proof styles

| Style | Example | Seen in |
| --- | --- | --- |
| Term by pattern match (= induction) | `or_self` with `true => rfl` | Lean, AnTT, Bend |
| `calc` chains | `calc a < b := h1 _ ≤ c := h2` | Lean |
| Explicit rewrites, no search | `%comm(p, b) : {…}`, `{==}` | Bend |
| Tactic scripts over goal state | `by induction xs with …` | Lean |
| Tactics as terms (no goal state, no scripts) | `grind (lemmas)`, `rw (a, ← b) t` | AnTT |
| Record of generated goals | `max = record { returns = … }` | Rattle |
| Separation logic by hand, step through MIR | `reserving … storing … loading …` | Rattle `BY_HAND.md` |
| Evaluation as proof | `by decide`, `decide +kernel` | Lean |
| Reflection with a proved solver | `ring (reify atoms) tt` | AnTT, Lean (`ac_nat` sketch) |
| SMT, trust recorded | lean-auto, `native_decide` | Lean (opt-in), our `prove.rs` today |
| Auto-active: assertions, ghost code and lemma calls added until SMT succeeds (added with Batch A) | `Lemma_Div_Is_Monotonic (X1, X2, Y); pragma Assert (R1 <= R2);` | SPARK, Verus, Creusot, Prusti, Move 2.4 `proof` blocks |
| Proof terms as erased values threaded through the program, by hand | `(MULind pf \| list_append<a> (xs, res))` | ATS |
| Translate to a pure program, prove in a kernel | Aeneas `list_nth_mut1 l i ⦃ x back => … ⦄` | Aeneas → Lean (also Rocq, F*, HOL4) |
| Bounded model checking over a harness | `let x: u32 = kani::any(); incr(&mut x);` | Kani |
| Inferred invariants (liquid types) | Horn clauses solved by liquid-fixpoint | Flux |
| Linear ghost permissions | `p.write(Tracked(&mut points_to), 5)` | Verus `tracked`, Creusot `Perm`; ATS views (not ghost-moded, but erased) |
| Ghost automaton for a protocol | `Pre => Mailbox_Status = Full, Post => Mailbox_Status = Empty` | SPARK gold level |
| Hole-driven editing: case-split, add missing clauses, lift a hole to a lemma, search, synthesize a definition (added with Batch B) | `:cs`, `:am`, `:ml`, `:ps`, `:gd`; `C-c C-c`, `C-c C-a` | Idris 2, Agda |
| Equational reasoning as a library DSL | `begin … ≡⟨ cong suc (+-assoc m n p) ⟩ … ∎` | Agda (PLFA); LH `==.`/`***` combinators; Dafny `calc`; Lean `calc` |
| Small-scale reflection with terse bookkeeping | `move=> m n le_n_m. elim: n m le_n_m => …` | Rocq SSReflect (Mathematical Components, Odd Order) |
| Program with obligations left for later | `Program Fixpoint div2 … : { x : nat \| … }` | Rocq `Program`, Equations (`funelim`) |
| Separation-logic proof mode with named spatial hypotheses | `iIntros`, `wp_load`, `iLöb as "IH"` (Löb induction for loops) | Rocq Iris |
| Tactics that preprocess obligations for SMT | ``assert s by (mapply (`qr_s); …; smt())`` | F* Meta-F* (canonicalize AC terms, convert to bit vectors, frame separation logic) |
| Refinement reflection with proof by logical evaluation (PLE) | `app_assoc (x:xs) ys zs = app_assoc xs ys zs` | Liquid Haskell |
| Automatic induction hypothesis | empty lemma body `{ }` | Dafny |
| Hierarchical structured proofs, leaves sent to a backend portfolio | `<1>a. CASE x < y … BY <1>a, <2>1, GCDProperty3` | TLAPS |
| Inductive invariant checked by three bounded queries | base (`max-steps=0`), step (`init=ind_inv`, 1 step), implication | Quint/Apalache `--inductive-invariant`, Veil, P's PVerifier (lemmas `kondo`) |
| Symbolic evaluation of an ordinary interpreter, then a solver query | `(verify (check-mid bvmid l h))` | Rosette, Serval |
| Fixed laws applied by the checker as definitional equalities, justified once by elaboration into a proof assistant (added with Batch C) | `concat … : $(map f (r1 ++ r2)) = r1 ++ r2` needs no proof term | Ur (map fusion, map over `++`, AC of `++`; Featherweight Ur in Coq) |
| Symbolic execution of the whole program against policies, loop bodies traversed once, no annotations | UrFlow's "User learns: r.Secret.Data / Hypotheses: …" | Ur/Web `-iflow` |
| Proof by evaluation on concrete values (no symbolic reasoning) | `cue vet -c . alex.json bryn.json` | CUE |

Rattle's goal-record surface (real) — what a proof author fills in:

```antt
pub f {𝓁} : f-needs {𝓁}                       -- all of f's goals
pub f-GOAL {𝓁} : f-GOAL-goal {𝓁}              -- one goal
pub f-by_hand : goals.f                        -- the whole contract, by hand
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
```

| Rattle goal records: for | Against |
| --- | --- |
| "like filling in a struct"; ownership goals automatic | Names change with code shape ("`i < n` as `n > i` does rename `loop-i`") |
| `known.*` facts per program point | Code and invariants in different files |
| Callers see only contracts → modular | ~200 forms "no proof can be generated yet" |

**Options**

| Option | Seen in |
| --- | --- |
| A. Terms only, no search | Bend |
| B. Terms + tactics-as-terms, deterministic | AnTT |
| C. Tactic scripts | Lean |
| D. Generated goal records over compiled IR | Rattle |
| E. Omitted proofs, automation decides the verdict | Ours ([§9.1](../design.md#91-laws)) |
| F. Auto-active: the user never writes a proof term, only assertions, ghost code and lemma calls (added with Batch A) | SPARK ("Co-Developing Programs and Their Proof of Correctness", CACM 2024), Verus, Move 2.4 |
| G. Translate the program to a pure one, prove it in a kernel prover (added with Rust) | Aeneas (SymCrypt: about 14 lines of Lean per line of Rust, mostly agent-written) |
| H. Hand-written total proof functions with only a linear-arithmetic solver (added with ATS) | ATS; the library largely avoids proofs (casts behind abstract types, [ATS](../languages/ats/verification.md#what-gets-proved-in-practice)) |
| I. Proofs as programs built in an editor dialogue (holes, case-split, search), no tactic language (added with Batch B) | Idris 2, Agda; Rocq's agent interface Pétanque serves the same need for tactic proofs |
| J. User functions in the logic by reflection, unfolded by guarded evaluation (PLE) instead of quantified axioms (added with Liquid Haskell) | Liquid Haskell (POPL 2018: proof text 2–5× shorter, total time about the same) |
| K. SMT by default with tactics for the brittle steps (added with F*) | F* Meta-F* (a Poly1305 lemma: 0.5% of 200 seeds by SMT alone, 100% after a canonicalizing tactic) |
| L. A fixed set of laws built into definitional equality, proved once in a model, so generic code carries no proofs (added with Ur/Web) | Ur's record laws; the Ur/Web page asks which of them a dependent core's conversion would need ([Ur/Web Q1](../languages/urweb/assessment.md#questions-it-raises)) |

E and F are close: in both the author writes no proof term. They differ in what the user does when automation fails. Under E a verdict says `Unknown`; under F the user adds hints until the solver succeeds, which is the workflow SPARK, Verus and Move have run in industry (analysis). Batch B adds Dafny and F* to F's industrial column, and adds the price: once programs grow, the hints that matter most are the ones that *remove* facts from the solver's view ([§3.18](#318-smt-proof-instability-measured-and-mitigated)). Idris 2 and Agda sit at the other end: the user writes every step, and the editor writes much of the text.

### 3.3 Automation

| Engine | Language | Fragment | Output | Limits stated |
| --- | --- | --- | --- | --- |
| `simp` | Lean | Directed rewriting with `@[simp]` sets | Kernel term | Not confluent |
| `omega` | Lean, AnTT | Linear `Nat`/`Int` | Kernel term | AnTT: up to 64 atoms; prints counterexample atoms on failure |
| `grind` | Lean 4.22+ | E-graph, congruence closure, E-matching, case splits, `lia`, Gröbner, `linarith`, AC | Kernel term | Not for pigeonhole/SAT-shaped search; nonlinear opaque to `lia` |
| `grind` | AnTT | Congruence closure + `omega` + case splits (Nelson–Oppen) | Term | No induction; 10M steps per call |
| `bv_decide` | Lean | Bit-blast to CaDiCaL | LRAT checked natively | Axiom per call |
| `vcgen` | Lean | Monadic programs → VCs | VCs for `grind` | Experimental; `SymM` reported linear to n=1000 (preliminary) |
| lean-smt | Lean (community) | cvc5 | Replayed proof | Beta; may leave goals |
| lean-auto | Lean (community) | z3/cvc5/Zipperposition | No reconstruction (or Duper) | Trust in solver |
| Default tactic + rulesets | Rattle | Any goal not answered by hand | Term | "Tactics do no induction" |
| `ring`/`linarith`/`tauto`/`order` | AnTT | Reflective solvers | Proved test of `found` | Searches unproved |
| None | Bend | — | — | "we need a mathlib" |
| Difference constraints over dominating guards (Inferred, medium, from `blood.prove` symbol names) | Blood | `x - y <= c` facts closed by shortest paths (SPFA); overflow and unsigned-integer rules | Check removed, kept as a trap, or refuted as a compile error | Unsigned integer bases only; no quantified contracts; not SMT (no solver linked) |
| z3 (`prove.rs`) | Today's verifier | Model-declared strategies | Solver answer | Only shapes the model declares |
| GNATprove | SPARK | Flow analysis (no values) + one Why3 VC per run-time check and contract → cvc5, then Z3, Alt-Ergo, COLIBRI | Solver answer; counterexample confirmed by execution | Nonlinear integer arithmetic and floats; `--level` timeouts not reproducible, `--steps` are; manual proof via Coq 8.11 only |
| Move Prover | Move | Bytecode → Boogie → Z3/cvc5 after reference elimination, monomorphization and invariant injection | Solver answer; counterexample mapped to source | 40 s per condition; "a counterexample can also mean that the solver gave up"; non-linear needs 2.4 hints |
| WP spec inference | Move | Derives `aborts_if`, `ensures`, `modifies`, behavioral summaries from bytecode given loop invariants | `.exp.move` spec files, then verified from scratch | Loop invariants and permutation arguments stay manual |
| Verus | Rust | SMT over VCs from `verus!` code; Singular for nonlinear | Solver verdict | Prophecy encoding for `&mut` since 2026-05-03 |
| Creusot | Rust | MIR → Coma → Why3find with Z3, CVC5, Alt-Ergo | Why3 session | Proofs architecture-specific (`usize::MAX`, layout) |
| Prusti | Rust | Viper symbolic execution + Z3 | Verdict | `unsafe` support limited |
| Kani | Rust | CBMC bounded model checking (SAT) of harnesses | Counterexample, concrete playback | Unwinding bounds; autoharness lists its own soundness caveats; no concurrency |
| Flux | Rust | Liquid types: Horn clauses via liquid-fixpoint + Z3 | Type checks or not | Refinements limited to SMT-decidable logics; "a prototype" |
| Aeneas tactics | Rust → Lean | `grind`, `scalar_tac`, `step` over the translated program | Lean kernel term | Safe Rust subset; no `unsafe` or concurrency yet |
| Fourier–Motzkin | ATS | Linear constraints over int, bool, addr indices | Typecheck | "A[i*n+j] alone fails to typecheck"; nonlinear by hand or through exported Z3 constraints |
| Syntactic termination checker | Koka | Direct recursion on a constructor argument; productive corecursion | Drops `div` from the row | "quite limited and syntactically fragile"; mutual recursion always `div` |
| Micromega (`lia`, `nia`, `lra`, `psatz`) (added with Batch B) | Rocq | Linear and nonlinear arithmetic by an external oracle (simplex, Fourier–Motzkin, SOS) | A certificate checked by a reflective checker in Gallina | Oracle coverage |
| SMTCoq, Sniper | Rocq | veriT, CVC4/cvc5, ZChaff produce proof witnesses | Witness checked by "a certified checker" run by the kernel | One checker per certificate format |
| CoqHammer `hammer` | Rocq | ML premise selection; Vampire, E, Z3, CVC4 | Proof *reconstructed* by `sauto` from the premises the prover used; the ATP proof is not trusted | Reconstruction may fail where the ATP succeeded |
| Mimer | Agda | Constructors, projections, hints, structurally smaller calls | Term, re-checked | 1 s default; "small enough problems of almost any kind" |
| Schmitty (third party) | Agda | Typed SMT-LIB fragment (Core, Ints, Reals) to Z3/CVC4 at type-checking time | A postulate `because` named by the solver | Not `--safe`; nothing records which theorems rest on it |
| `:ps`, `:gd` | Idris 2 | Search over locals, recursive calls, constructors; synthesis by brute force with case splitting | Source text | Depth bounds, 1 s timeout |
| Z3 with triggers, fuel, rlimit, context pruning | F* | First-order encoding of F* terms; ~150,000 lines of SMT2 prelude | Solver verdict, no proof object | Lambdas and arrows have no congruence; nonlinear arithmetic "poorly automated"; instability ([§3.18](#318-smt-proof-instability-measured-and-mitigated)) |
| Meta-F* | F* | Tactics written in F* (LCF style) | Simplified goals sent back to SMT, or closed | "does not aim to reconstruct SMT proofs" |
| Boogie → Z3, source-level triggers | Dafny | Heap, frames, fuel, well-formedness, quantifiers with triggers chosen by Dafny | Solver verdict; counterexample "might not be a real counter-example" | Matching loops; Z3-specific queries (cvc5 "cannot even parse" them, Mariposa) |
| liquid-fixpoint + PLE | Liquid Haskell | Horn clauses with unknowns solved by predicate abstraction over qualifiers; quantifier-free linear arithmetic, equality, uninterpreted functions, sets | `SAFE`/`UNSAFE` with the failing constraint | Multiplication only by a constant; non-linear and bit-vector facts by lemma or `assume` |
| Symbolic compiler to cvc5 | Cedar | Bit vectors, finite sets, regular membership, uninterpreted functions with ground hierarchy facts | `none` or a concrete counterexample | Decidable for every validated policy, by language design |
| TLC | TLA+ | Explicit-state BFS over one finite instance | Counterexample trace or "No error has been found" with a fingerprint-collision estimate | State explosion; constants fixed per model |
| Apalache | TLA+, Quint | SMT (Z3; cvc5 experimental) over k steps or one inductive step | Counterexample or "verified up to k" | Bounded; `--max-steps` default 10 in Quint |
| TLAPS backends | TLA+ | SMT 5 s, Zenon 10 s, Isabelle 30 s, LS4 for propositional temporal logic | Accepted if some backend accepts | No recursive operators, reals, division or modulus reasoning |
| Veil (`#updr`, SMT, Lean) | Quint | Invariant search, SMT for inductiveness, Lean for the rest | Lean theorem; SMT trusted only with `--trust-smt` | Two weeks old at reading; translation fixes already listed |
| PChecker, PEx, PVerifier | P | Schedule sampling; exhaustive search with state caching to a step bound; UCLID5 + Z3 induction | Trace; "correct up to step N"; failing invariant named | PVerifier accepts a restricted P (no `new`, `receive`, `while`, `seq`) |
| Rosette's symbolic virtual machine | Racket | All-path evaluation with type-driven state merging; Z3, cvc5, Boolector, Bitwuzla, STP, Yices2 | `(unsat)` or a model; synthesized code | Bounded by finitization; unlifted code silently escapes |
| UrFlow's prover (added with Batch C) | Ur/Web | Symbolic execution; an E-graph over record fields and union tags with `known` marks; primary-key facts merge rows; at most one instantiation per policy | Accept, or what the user learns with the path's hypotheses | `SELECT`/`FROM`/`WHERE` with comma joins only; implicit flows through `WHERE` untracked; path explosion observed; 0.02–17.68 s on six apps of 84–412 lines |
| Subsumption | CUE | Bounds, literals, structs, optionality, closedness | `nil` or an error | Allowed false negatives; regexes compared textually; disjunctions arm by arm; no cross-field, comprehension or validator subsumption |
| Boolean unification; structural-recursion check; stratification analysis | Flix | Effect formulas; `@Terminates` functions; run-time-built Datalog values | Type or effect error | Termination conditional on closure arguments terminating; stratification over-approximates (may reject stratified programs) |
| Success typings (Dialyzer); gradual set-theoretic inference | Elixir | Contradictions only (Dialyzer); calls that fail for every materialization of `dynamic()` | Warnings | Dialyzer: many false negatives; inference "best-effort", with documented false positives |
| JET (abstract interpretation with Julia's own inference) | Julia | Possible `MethodError`s, undefined names, dynamic dispatch | Reports | "Neither sound nor complete"; blind through dynamic dispatch; results vary by Julia version |

Teaching automation, Lean (real) — triggers in the library, like SMT `:pattern`:

```lean
@[grind =] theorem gf (x : Nat) : g (f x) = x := by simp [f, g]   -- trigger on the LHS
@[grind →] axiom Rtrans {x y z : Int} : R x y → R y z → R x z      -- forward, from hypotheses
grind_pattern fMono => f x, f y where
  guard x ≤ y
  x =/= y
```

Teaching automation, Rattle (real) — a crate-level ruleset:

```antt
pub ruleset default_tactic = (auto, append-nil, append_assoc)
```

Teaching automation, Move 2.4 (real) and SPARK (real) — a lemma instantiated with triggers inside one proof, or turned into an axiom available wherever its function appears:

```move
spec sum_up_to { aborts_if sum(n) > MAX_U64; ensures result == sum(n); }
  proof { forall x: num, y: num {sum(x), sum(y)} apply monotonicity(x, y); }
```

```ada
Annotate => (GNATprove, Automatic_Instantiation)   -- on a lemma procedure
```

`grind?` prints the minimal `grind only [...]` call plus a replayable script keyed by stable term hashes; AnTT's unfolding help reruns a stuck refusal with longer `unfolding` lines (up to 16) and reports the one that worked — both turn automation output into text an author (or agent) can paste.

**Options**

| Option | Trust | Fit noted on source pages |
| --- | --- | --- |
| A. `grind`-style in-kernel automation | Kernel only | Lean page: "closest existing answer to SMT … without leaving the kernel" |
| B. External SMT, trust recorded | Solver | Matches today's `prove.rs` and §9.2 |
| C. External SMT + reconstruction | Kernel (after replay) | lean-smt (beta) |
| D. Reflective solvers, proved once | Kernel + one lemma | AnTT `ring`, Lean `ac_nat` |
| E. No automation | Kernel | Bend; 93 lines of laws/proofs for a 30-line guard (field report); ATS (linear arithmetic only), whose own library "deliberately eschews the need for proof construction" |
| F. A solver portfolio behind an intermediate verification language (Why3, Boogie, Viper), trusted without certificates (added with Batch A) | Every prover in the portfolio | SPARK (cvc5, Z3, Alt-Ergo, COLIBRI: "the first 'valid' wins"), Move (Z3 or cvc5), Creusot (Why3) |
| G. Bounded model checking as an engine of its own (added with Rust) | Model checker + bounds | Kani: "properties checked with a model checker are effectively proofs" up to the bound; maps onto `Checked` |
| H. Mechanical spec inference, agent completion, prover re-checks from scratch (added with Move) | Solver | Move WP inference; 11–21% cheaper than agent-only, but one cell accepted an incomplete quantified contract |
| I. SMT first, kernel-checked Lean behind it for hard obligations (added with Move, Rust) | Kernel for the Lean part | Aptos Verex and Sui Prover `--backend lean` (both experimental); Aeneas (Lean only); Quint's Veil backend (v0.35.0: SMT proves inductiveness, Lean proves the rest, SMT answers counted only under `--trust-smt`) |
| J. External solver plus a verified certificate checker run by the kernel (added with Rocq) | Kernel + one checker per certificate format | SMTCoq, Micromega; distinct from C, which replays a proof into kernel steps, and from A, which trusts the answer |
| K. Reconstruct from the premises a hammer used, with the system's own search (added with Rocq) | Kernel | CoqHammer: the external prover picks premises, `sauto` rebuilds the proof |
| L. Reflected definitions unfolded by guarded evaluation instead of quantified axioms with fuel (added with Liquid Haskell) | Solver | PLE: complete for equational proofs by unfolding; avoids matching loops |
| M. A language cut to a decidable fragment, with a theorem that every accepted input compiles to it (added with Cedar) | Solver + a Lean-proved encoding | Cedar: no "unknown" for validated policies; paid for in expressiveness ([§3.18](#318-smt-proof-instability-measured-and-mitigated)) |
| N. Tactics that canonicalize goals before SMT (added with F*) | Solver + tactic primitives (LCF) | Meta-F*: stability on nonlinear and AC goals |

Batch A's industrial evidence sits almost entirely in option F: SPARK, Move and Verus discharge production obligations with trusted SMT. What they add to OQ 4 is engineering against solver instability (monomorphization, seed racing, step limits) rather than certificates; the kernel route arrives only as Lean backends in 2026 (analysis).

**Changed with Batch B.** F* and Dafny are the largest trusted-SMT deployments in the research (Everest's ~1.3M lines of F*; AWS's authorization engine in Dafny), and both publish what it cost ([§3.18](#318-smt-proof-instability-measured-and-mitigated)). Rocq shows the opposite design at scale: every external solver goes through a certificate the kernel checks (J, K), which keeps the solver out of the trusted base but limits what can be proved to what each certificate format covers. The Rocq page frames the choice against Lean: "External solver plus verified certificate checker" (Rocq) lets solvers change freely; a "proof-producing solver" (Lean `grind`) avoids per-format checkers. Cedar adds a third answer, which no earlier input had: design the language so that its analysis is decidable, and prove that the SMT encoding is sound *and* complete (M).

**Changed with Batch C.** No Batch C language links an SMT solver for user properties. UrFlow is the one prover, and it is the smallest design in this table: a custom E-graph that decides only equality, `known`, and buildability from allowed values, which is enough for one property class because web code "requires no program annotations (beyond the policies themselves)". It sits beside Cedar as a second instance of option M's idea at smaller scale (analysis): cut the property class until a small decision procedure suffices, though UrFlow states no completeness theorem.

### 3.4 Kernels and trust

| | Lean | AnTT | Bend |
| --- | --- | --- | --- |
| Kernel size | 5,850 lines (20k with runtime) | 17,238 + 8,233 wire (main); 16,574 (proved) | BendTT in Lean, ~4,000 lines incl. proofs |
| Second checker | External kernels via `lake comparator` (con-leche, con-ron, nanoda, lean4lean) | Proved kernel via `antt-core --show NAME` | `bend.ts` everyday, BendTT via `--verdict` |
| Kernel proved? | No | Proved kernel: Lean theorem (unpublished), covers looser rules, axiom-free items only | Yes (in Lean), but `bend.ts` not |
| Logic | CIC, impredicative `Prop`, 3 standard axioms | Predicative Cartesian cubical; no `Prop`; `lem`/`ac` opt-in | `Type : Type`, consistent by affinity |
| Performance code in TCB | — | ~60 "devices"; `plain-way` build must give same verdicts | — |
| Known false proofs | `debug.skipKernelTC` + `addDecl` admits `False`; only external replay rejects | 31 false statements, 4 closed ⊥ in main kernel, 21 via cache | Several closed proofs of `Empty` after launch, fixed |

Lean's ladder for proofs you did not write (real config):

```json
{
  "challenge_module": "Challenge",
  "solution_module": "Solution",
  "theorem_names": ["add_assoc"],
  "permitted_axioms": ["propext", "Quot.sound", "Classical.choice"]
}
```

Bend's two-checker layering (real):

```bash
bend PROOF.bend --verdict        # bend2 checks; safe.ts translates to BendTT text; Lean kernel rechecks
bend PROOF.bend -o PROOF.bendtt  # write the translation so a human can read what a law states
```

Rattle's TCB is the widest because the claim is the widest (source → x86). Abbreviated from [verification §8](../languages/rattle/verification.md#8-the-trusted-computing-base):

| Part | Trusted? |
| --- | --- |
| AnTT kernel, elaborator, cache | Yes ("No person has read the kernel line by line") |
| Front end, contract reading, MIR semantics | Yes ("Prove a different program / statement") |
| `core`/`alloc`/`std` contracts | Yes |
| x86 + Linux model | Tested, not proved |
| Foreign functions' contracts | Axioms, printed in the verdict |
| Borrow checker, proof generator | **No** (checked) |

Batch A has no small kernel of its own. What it has instead is four other shapes of trust, compared below.

| | SPARK | Move | Rust ecosystem | ATS | Koka / Effekt / OxCaml / Hylo |
| --- | --- | --- | --- | --- | --- |
| What checks a proof | GNATprove + Why3 + any configured prover | Boogie + Z3/cvc5; experimental Lean backends | Z3/Why3/Viper/CBMC per tool; Lean kernel (Aeneas); Rocq (RustBelt, RefinedRust) | The patsopt typechecker and its solver | No user proofs; the calculi are proved |
| Second checker | None; several provers "do not cross-check one another" | For safety, the on-chain bytecode verifier re-checks what the compiler emits | Miri as an executable aliasing model (tests, not proofs) | None | Effekt: a Core type checker behind a debug flag |
| What the proof is about | Ada semantics as encoded by `gnat2why` | Bytecode (prover), typed AST (Verex) | MIR or THIR per tool; λRust (RustBelt), not rustc | The typechecked source; C is generated | Core calculi: System C (Coq), DRFCaml (Rocq/Iris), Koka calculi and Swiftlet (paper) |
| Known false yeses or holes | Infeasible contracts on unverified functions can inject false axioms ("function sandboxing" on by default) | Verex issue #20966 (a closure writing memory passed to a frame-less parameter); prophecy model "not systematically audited"; verifier CFG bug (2023) and VM type-cache confusion (2026), both in implementation code | Creusot's `&mut` model as a (current, prophecy) pair was unsound once borrows could be stored in ghost snapshots; fixed by adding a borrow id, the same choice Verus's reference makes | `real` sort proves facts about mathematical reals for code using `double` | Effekt #1176 (`Prompt not found`); OxCaml exceptions in first-class modules; Koka's runtime uses `pretend-decreasing` |

Move's bytecode verifier is a distinct idea from a proof kernel: it re-establishes type, resource and reference safety on the shipped artefact, so "the source compiler [is not] in the trusted computing base" for safety ([Move](../languages/move/verification.md#the-bytecode-verifier-as-a-second-line)). It is not formally verified, and its two serious bugs were "in implementation code around the type system, not in the type system". The pattern recurs in Batch A: OxCaml, Effekt and Koka prove their calculi and document where the compiler diverges; RustBelt proves a model of Rust's types, not rustc.

**Batch B: where trust actually breaks.** Batch B is the first batch with several mature provers, and each publishes a record of its failures. Read together with the Lean, AnTT and Bend columns above, they show where false yeses come from in practice.

| | Rocq | Agda | Idris 2 | F* | Dafny |
| --- | --- | --- | --- | --- | --- |
| What checks a proof | A kernel: ~36,400 lines of OCaml, about 11,000 of them the bytecode and native compilers; termination (guard condition), universes and modules are inside | The whole type checker; "case trees are part of the core language" | The whole front end; checks run as separate passes in one program | Core (~59k lines in its closure, Nov 2026) generates VCs; Z3 decides them | Boogie generates VCs from Dafny's translation; Z3 decides them |
| Proof object | Yes (terms in `.vo`) | Terms, but no separate checker | Terms, but no separate checker | None for SMT steps | None |
| Second checker | `rocqchk`: same kernel modules, no elaborator, no VM by default; MetaRocq: a separately written checker proved correct and complete for a model (PCUIC) | `--double-check` (an internal checker sharing the implementation's assumptions); `agda-core` WIP | None | None ("F★ lacks a kernel checker", Everest) | None |
| Logic | CIC with cumulative universes, impredicative `Prop`, `SProp`, primitives, optional rewrite rules | Chosen per module: K or `--without-K`, cubical, `Prop`, sized types, two-level | `Type : Type` | Extensional equality; undecidable checking | First-order encoding with a hand-written prelude |
| Performance code in the trusted base | `vm_compute` / `native_compute` casts trust a C interpreter, `ocamlopt`, the linker and `Dynlink`; **not** reported by `Print Assumptions` | — | Primitive arithmetic ("Floats are inconsistent", #601) | Normalizer's native primitive steps | — |
| Published record | `critical-bugs.md`: ~110 entries since 8.0, 64 fixed in 9.x (2025–2026), ~21 in the guard checker, 18 credited to AI systems, 5 unfixed | Label `false`: 94 closed, 10 open; 2.9.0 fixed "around 60" inconsistencies, internal errors and regressions | 12 open "safety: proof of false" issues | 26 soundness bugs to 2025, three open; nine more fixed in 2026, one batch found by Opus 5 | Label `logic`: 53 ever, 3 open; four "false was provable" fixes in the unreleased changelog alone |

The Rocq record is the most detailed evidence in this research about a *small-kernel* design under pressure. Its own reading ([Rocq verification](../languages/rocq/verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)):

- "The 'small' kernel is where most bugs are, and the parts that are not small typing rules are the worst": the guard checker, variance inference, module substitution, the evaluation engines.
- "Features added for expressiveness add bugs years later": guard extensions from 8.16 and 8.20 produced bugs found in 2025 and 2026.
- "The independent checker shares the kernel's bugs" (most entries say "impacted rocqchk versions: same"), and `rocqchk` had bugs of its own: "rocqchk accepts a forged alias between declared-only fields" proved `False` "with no axioms reported, on a crafted .vo".
- The kernel "guards against accidents well and against adversaries less well, which matters for agent-generated proofs"; most 9.2.1/9.3.1 fixes credit AI systems.

One entry, showing the format (real, `dev/doc/critical-bugs.md`):

```
#### incorrect reification in lazy machine of matches with universe polymorphism
- component: "lazy" reduction
- introduced: V8.17
- impacted released versions: V8.17 to V9.2.0
- impacted rocqchk versions: same
- fixed in: V9.2.1, V9.3
- found by: OpenAI
- issue: #22380
```

Against the document's earlier rows (analysis): Lean keeps termination out of the kernel (the elaborator compiles recursion to recursors), so the component that produced about 21 of Rocq's entries does not exist in Lean's kernel; Lean records native evaluation as a named axiom where Rocq records a cast that its axiom audit does not report; and Lean's second checkers are independent implementations where `rocqchk` is the same code. AnTT's record (591 wrong yeses, four ⊥ in the main kernel, 21 through the cache) and Rocq's are the two public logs in this research, and both were driven by AI red-teaming in 2026.

MetaRocq is the strongest answer any input gives to "who checks the kernel": a reduction machine, conversion checker and type checker for PCUIC, "shown equivalent to the one of Rocq", proved correct and complete. What it leaves assumed: strong normalization (unprovable inside the theory), that PCUIC matches the real kernel (the typing rules cover "all of Rocq except eta-expansion and template polymorphism"), and extraction of the checker. It "is not a drop-in for whole libraries" ([Rocq verification](../languages/rocq/verification.md#metarocq-a-verified-model-of-the-kernel)).

The three kernel-free designs fail differently. Agda and Idris 2 trust the whole checker, so every extension is in the trusted base; Agda answers with `--safe`, a coinfective per-module flag ("a safe module imports only safe modules"), Idris 2 with nothing beyond highlighting. F*'s 2026 move narrows trust to one checker module: "TcTerm runs once … It proves nothing: the guards it builds are discarded"; but the F* page states that Core "is not a Lean-style kernel": it is tens of thousands of lines, it still emits SMT goals rather than checking proof terms, and "a few `Env` callbacks used by shared modules dispatch to TcTerm at runtime". Dafny has no proof object at all: "'verified' means 'Z3 said `unsat` to the formula Dafny produced'", and "a Z3 bug or an inconsistent prelude axiom yields a false 'verified', and nothing downstream notices". Since Dafny 4.9 part of the prelude is generated from Dafny models whose lemmas Dafny proves.

The batch's model-checking and specification tools have their own trust shapes: TLAPS trusts each backend for the obligations it closes; TLC's "verified" carries a reported fingerprint-collision probability and TLC itself had four verdict-changing defects found by differential testing in 2026 ([§3.20](#320-model-checkers-and-several-engines-over-one-spec)); P states it has "No mechanised semantics or trusted kernel"; Cedar's proofs are kernel-checked, but its analysis trusts cvc5's `unsat` and the printer that maps Lean terms to SMT-LIB.

**Batch C: no checker beyond the compiler.** Every Batch C language trusts one implementation. Two give their theory a meaning another way. Ur gives Featherweight Ur an *elaborative* semantics: programs translate into Coq terms, so "there is no need to prove a separate type soundness theorem … we get type preservation by construction", while also inheriting properties such as strong normalisation "that do not hold of the full Ur language" ([Ur/Web §3](../languages/urweb/verification.md#3-featherweight-ur-in-coq)). Links shows the cost of the paper route at its largest: a dozen calculi with proofs, "pen-and-paper as far as the papers I read state", and a table of places where the implementation departs from them ([Links §3](../languages/links/verification.md#3-where-the-implementation-departs-from-the-theory)). Nix's trusted part is a root daemon, with several privilege-escalation fixes in 2026: "Unlike a proof kernel, there is no small checker that re-validates what the daemon does" ([Nix §5](../languages/nix/verification.md#5-trust-and-the-bootstrap)).

**Options**

| Option | Seen in |
| --- | --- |
| A. One small kernel, elaborator untrusted | Lean |
| B. Fast everyday checker + small proved kernel on demand | Bend, AnTT |
| C. External independent kernels replay an export format | Lean (`comparator`, NDJSON), AnTT (`export-format.md`: per-item SHA-256, no binder names) |
| D. Kernel proved in another prover | Bend (BendTT in Lean), AnTT (Charon/Aeneas → Lean) |
| E. Re-check the shipped artefact with a separate verifier, keeping the compiler out of the TCB (added with Move) | Move bytecode verifier; Swift's OSSA verifier is the in-compiler version (self-check, not user-facing) |
| F. Prove the type system or core calculus, not the compiler (added with Batch A) | OxCaml (Rocq/Iris), Effekt (Coq), RustBelt (Rocq), Koka and Hylo (paper); Batch C: Links (a calculus per feature, paper), Flix (paper, one in Rocq), Elixir (paper), Ur (Featherweight Ur in Coq), Terra (staging semantics, paper) |
| G. No proof checker; trust the tools and publish what they assume (added with SPARK) | SPARK's assumptions list; Dafny (`dafny audit`); F* ("our focus was more pragmatic and focused on automation at scale with transpilers & SMT solvers") |
| H. No kernel: the whole checker is trusted, with a coarse per-module safety flag (added with Batch B) | Agda (`--safe`), Idris 2 (none); both carry open proof-of-false issues |
| I. A small VC generator separated from an untrusted elaborator, unifier and tactics, still trusting the SMT encoding and solver (added with F*) | F* Core (Nov 2026) |
| J. A separately written checker proved correct against a formal model of the kernel's theory (added with Rocq) | MetaRocq (PCUIC); Lean's `lean4lean` is the analogue named on the Rocq page |
| K. A re-checker that reuses the kernel's code (catches elaborator and plugin bugs, not kernel bugs) (added with Rocq) | `rocqchk`; the Rocq page's option: "An independent checker should share no code with the kernel" |
| L. A minimal kernel for agent-produced proofs, with convenience features (guard extensions, VM casts, cumulativity) disabled or re-checked (added with Rocq) | Option stated on the Rocq page after the 2026 bug wave; no input implements it |
| M. Termination checking outside the kernel, or in a separately verified component (added with Rocq) | Lean (elaborator compiles recursion to recursors); Rocq's guard checker produced about 21 critical bugs |
| N. Give the core calculus its meaning by elaboration into an existing proof assistant, so type preservation holds by construction (added with Ur/Web) | Featherweight Ur → CIC in Coq; the elaborated model inherits properties (strong normalisation) the full language lacks, and covers the core only |

### 3.5 Recording trust: axioms, verdicts, soundness logs

**Lean (real)** — one named axiom per untrusted computation:

```lean
set_option trustEvalAsAxioms true in
theorem bigSum : (List.range 1_001).sum = 500_500 := by native_decide
#print axioms bigSum    -- [bigSum._native.native_decide.ax_1]

#print axioms nextOdd
-- 'nextOdd' depends on axioms: [propext, Classical.choice, Quot.sound]
```

**Rattle** — `bazel build` "prints only axioms if it passes"; proofs may not declare axioms or holes; `BUILD.bazel` axioms are human-owned; the `rattle` binary's own verdict lists ~140 contract axioms (AnTT called as foreign code). AnTT's native extensions make a run never "clean": "The kernel calls the Rust and takes its answer. It never compares that answer with the module's definition."

**Ship** — four grades from `Domain.Prove` (prose only; "How `Prove` reaches `Proved` … is not documented"), plus an invariant `lock_hash`, and "never upgrades a bound check".

**SPARK (real, abridged to the non-empty rows, [verification §13](../languages/spark/verification.md#13-the-proof-report-as-an-auditable-artifact))** — the proof report as an auditable artefact: one row per check category, one column per technique, prover attribution, justified checks counted separately:

```text
SPARK Analysis results        Total          Flow   Interval                         Provers   Justified   Unproved
Data Dependencies               281           281          .                               .           .          .
Initialization                  693           692          .                               .           1          .
Run-time Checks                 474             .          .      458 (CVC5 95%, Trivial 5%)          16          .
Assertions                       45             .          .      45 (CVC5 82%, Trivial 18%)           .          .
Functional Contracts            304             .          .     302 (CVC5 82%, Trivial 18%)           2          .
Total                          2025    1201 (59%)          .                       805 (40%)     19 (1%)          .
```

Around it: `max steps used for successful proof` (a machine-independent bound to replay with), `--output-header` (tool version, host, full command line), per-check prover and cache provenance (`--report=provers`), why a prover stopped (time, steps, memory, gave up), SARIF, and session files or proof manifests for `--replay`. Unproved checks that a human accepts carry a category and a reason that appear in the report; a justification that justifies nothing fails the run under `--warnings=error` (real, [§12](../languages/spark/verification.md#12-justifying-what-is-not-proved)):

```ada
pragma Annotate (GNATprove, False_Positive,
                 "divide by zero", "reviewed by John Smith");
```

What the proofs assume is a published list of tagged assumptions (`[SPARK_EXTERNAL]`, `[SPARK_STORAGE_ERROR]`, `[SPARK_FLOATING_POINT]`, `[SPARK_COMPILATION_SWITCHES]`, `[ADA_SUBPROGRAMS]`, …; [§14](../languages/spark/verification.md#14-the-trusted-base-and-the-assumptions-list)). The page calls it "the most complete published statement of a deductive verifier's trust base that this research found", and names its limit: it is prose, so "nothing ties a project's verdict to the subset of assumptions it actually relies on".

**Verus (real, [Rust verification §6](../languages/rust/verification.md#what-verus-trusts))** — `--no-cheating` rejects every `assume`, `admit`, `axiom`, `#[verifier::external_body]` and `assume_specification` outside `#[verus::trusted]` code; trusted code must be transitively closed within its crate, and `#[verus::trusted(spec)]` trusts only a signature and contract while the body stays checked.

**Move** — `assume [trusted] e;` emits a warning; `[abstract]` conditions are "the responsibility of the specifier and not verified"; `--check-inconsistency` injects an impossible assertion per target so a vacuous spec fails; and `coin.spec.move` traces nine numbered requirements, each marked "Formally Verified via …" or "Audited". Move "does not aggregate them into a per-theorem report like Lean's `#print axioms`" ([Move](../languages/move/verification.md#abstraction)).

**ATS** — the opposite end: `praxi` and unimplemented `extern prfun` are accepted silently, "there is no command that lists the axioms a theorem depends on", and the ATS2 `libats/` tree has about 153 `praxi` and 114 `castfn` ([ATS](../languages/ats/verification.md#the-trusted-base-and-its-holes)). Xi calls the posture "programmer-centric". Koka's escape hatches are similarly ordinary functions named `pretend-decreasing` and `unsafe-total`, used by its own handler runtime; Swift's `-strict-memory-safety` makes each unsafe use a grep-able `unsafe expr` without proving anything about it.

**Rocq (real, `test-suite/output/PrintAssumptions.out`)** — `Print Assumptions` lists axioms and also every disabled kernel check a theorem depends on (guard, positivity, universe checking, definitional UIP, `Skip Qed Typecheck`). It does not list `vm_compute`/`native_compute` casts, so its report is complete about logic and silent about evaluators, the reverse of Lean's ([Rocq verification](../languages/rocq/verification.md#flags-that-switch-checks-off)):

```
Axioms:
seq relies on definitional UIP.
```

Rocq 9.4 adds `rocqchk -axiom-free`, which "returns a nonzero exit code for axioms (including admitted proofs), disabled safety checks, definitional UIP, or enabled rewrite rules". Two `Print Assumptions` gaps with module functors are among the unfixed critical bugs.

**Agda, Idris 2, Haskell** — the opposite end. Agda has "no `#print axioms`"; the only guarantee is `--safe` per module, so a theorem proved through Schmitty rests on the postulate `because : (solver : String) (A : Set a) → A` and "nothing records which theorems rest on `because` except reading the code". Idris 2's `%unsafe` "only changes semantic highlighting". Liquid Haskell's `lazy` and `assume` are unchecked, and a `lazy` definition of type `{ false }` "effectively makes all checks in the rest of the module to pass".

**F* and Dafny** — project-wide switches and audits rather than per-theorem lists. F*'s `--report_assumes error` forbids `assume` and `admit`. `dafny audit` lists every `{:axiom}`, `assume`, body-less lemma, `{:extern}` contract, `{:verify false}` and `decreases *`, and `--compare-report` fails CI on a new one; but "a verification failure in one file (which is not on the command-line and thus not checked) may hide a verification failure in a file that is being checked", and `.doo` library files record that their contents were verified and with which options.

**Quint's Veil route (real, [TLA+ verification](../languages/tla/verification.md#quint-and-lean-proofs-through-veil))** — the check accepts a theorem "on Lean's standard axioms alone"; "With `--trust-smt`, it also counts a proof that rests on answers of the SMT solver that Lean's kernel didn't check"; "A `sorry` that is written in a file of the proof still doesn't count." This is OQ 4's option C (a per-project setting) as a command-line flag, implemented (analysis).

**Ours (adopted wording, [§3](../design.md#3-principles))**:

| Verdict | Meaning | Today's engine |
| --- | --- | --- |
| `Proved` | Kernel-checked, or SMT-discharged with the trust recorded | `prove.rs` |
| `Checked` | Exhaustive within stated bounds | `explicit` |
| `Sampled` | Tested on generated inputs | `walk` |
| `Unknown` | Not followed, with the reason | "not run" / "not followed" |

Applied from the TLA+ folder's correction ([TLA+ memory](../languages/tla/memory.md#corrections-applied-to-other-pages)): for an explicit-state engine that stores fingerprints, as TLC does, "exhaustiveness is probabilistic, and the bound should include the fingerprint-collision estimate". `Checked` as worded above does not say so; [§3.20](#320-model-checkers-and-several-engines-over-one-spec) lists what else a `Checked` verdict would need to name.

**AnTT soundness record** — every "wrong yes" found by AI red-teaming since Aug 31, 2026: 591 total, 31 false statements; four ⊥ in the main kernel (two from 32-bit counters wrapping); 21 through the cache. Fault-planting tools each carry a control that must "bite": `statement-faults`, `match-faults`, `match-laws`, `second-reading`, `limit-ladder` (exit 0 admitted, 1 refused, 3 limit).

| Reporting device | Source | What it lists |
| --- | --- | --- |
| `#print axioms` | Lean | Transitive axioms incl. per-call native axioms, `sorryAx` |
| `permitted_axioms` | Lean comparator | Allow-list a challenge accepts |
| Verdict axioms | Rattle | Foreign contracts, `BUILD.bazel` axioms, `lem`/`ac` |
| `trust` object in `antt report` | AnTT | Per run, JSON |
| Gate names unsafe deps | Bend | Proofs using `@unsafe` or foreign code fail |
| Four grades + `lock_hash` | Ship | Grade per invariant, invariant identity |
| `blood profile --prove` | Blood | What the compiler proved and what stays a trap (Real CLI); the site's caption "3 checks proved away · 0 runtime traps · 0 unsafe" is Claimed |
| Five grades | Blood `pkg/verify` | `Proved` / `Bounded` / `Sampled` / `Violated` / `Unknown` per model check |
| Soundness log | AnTT | Every wrong yes, classified |
| Per-check summary table (category × technique, prover %) | SPARK `gnatprove.out` | How every check was closed: flow, interval, which prover, justified, unproved |
| Tagged assumption list | SPARK UG "Managing Assumptions" | Environmental and boundary assumptions, in prose, project-wide |
| Justification with category and reason | SPARK `pragma Annotate` | One silenced check, its reviewer's reason; stale ones fail the run |
| `--no-cheating` + transitively closed `#[verus::trusted]` | Verus | Assumptions confined to auditable modules |
| `--check-inconsistency` | Move Prover | Vacuous specs |
| Requirement → enforcement trace (`Formally Verified via …` / `Audited`) | Move `coin.spec.move` | Which requirement is proved and which was reviewed |
| `unsafe expr` under `-strict-memory-safety` | Swift | Every unchecked site, grep-able |
| `___ghost_` symbol prefix | SPARK | `nm` shows whether any ghost code shipped |
| `Print Assumptions` (added with Batch B) | Rocq | Axioms, parameters, disabled kernel checks, definitional UIP, unchecked opaque proofs; not VM/native casts |
| `rocqchk -axiom-free` | Rocq 9.4 | Nonzero exit on any axiom, admitted proof, disabled check, UIP or rewrite rule |
| `critical-bugs.md` | Rocq | Every known path to `False` since 8.0: component, affected releases, checker impact, finder, exploit |
| `--safe` (coinfective) | Agda | That a module and its imports use no known-unsafe feature; nothing per theorem |
| Issue labels `false`, "safety: proof of false", `logic` | Agda, Idris 2, Dafny | Known holes, open and closed |
| `--report_assumes error` | F* | Fails on `assume`/`admit` |
| `dafny audit`, `--compare-report`, `.doo` | Dafny | Declared holes, new ones against a checked-in report, options a library was verified with |
| `--warn-contradictory-assumptions`, `--warn-redundant-assumptions` | Dafny | Proofs that succeeded only because assumptions contradict; assumptions no proof used (from unsat cores) |
| `--trust-smt` | Quint (Veil) | Whether SMT answers count toward a theorem |
| Fingerprint-collision estimate | TLC | Probability that a state was skipped |
| `print-assumptions`, `require/report` | Racket Turnstile+ (research) | Axioms a term uses; imports not written in the trusted core |
| Blame | Racket contracts | Which party broke a run-time promise |
| FFI declared only in `.urp` files (added with Batch C) | Ur/Web | "it is easy to check if that interface is being used, solely by inspecting .urp files": the whole by-construction warranty is void or intact per project |
| Security context per dependency | Flix (`paranoid`, `plain`, `unrestricted`) | Whether a dependency's effect types can be trusted at all (no Java interop, no unchecked casts) |
| `effects.lock` + `eff-check` | Flix | A SHA-256 per dependency function's type-and-effect signature; a widened one fails CI |
| `--check` | Nix | A derivation whose rebuild differs: "may not be deterministic" |

**Options (from [OQ 4](../design.md#open-question-4-smt-trust))**

| Option | Trusted | Source analogue |
| --- | --- | --- |
| A. SMT result trusted, one named axiom per call in the verdict | Solver | `native_decide`, lean-auto; Agda's Schmitty uses one shared postulate (`because`) that nothing tracks, which the Agda page calls "the simplest possible trusted-SMT design" and says "needs Lean-style axiom tracking to be auditable" |
| B. Reconstruct every SMT result | Kernel | lean-smt |
| C. Per-project setting | Either | Lean's `trustEvalAsAxioms` opt-in |
| D. In-kernel decision procedures only | Kernel | `grind`, AnTT |
| E. `Proved(smt)` as a sub-grade of `Proved` | Recorded | §9.1 sketch: "verdict Proved (smt)" |
| F. Each verdict lists the environmental assumption tags it depends on (floats, external code honours its contract, storage limits, compiler switches) (added with SPARK) | Recorded per verdict | SPARK's list is prose and project-wide; Lean's `#print axioms` is per theorem but covers only logical axioms. No studied language joins the two (analysis) |
| G. Prover attribution and cache provenance per check, with a step bound for replay (added with SPARK) | Recorded | SPARK `--report=provers`, `max steps used` |
| H. A mode that refuses every assumption outside a closed, named trusted set (added with Rust) | The trusted set | Verus `--no-cheating`; Rattle's "proofs may not declare axioms" is the same rule at the file level; F* `--report_assumes error`; Rocq `rocqchk -axiom-free` |
| I. A trust report that names evaluators and disabled checks as well as axioms (added with Rocq) | Recorded | Rocq lists disabled checks but not VM/native; Lean lists native evaluation but has no disabled-check flags. The Rocq page: "An option is a trust report that includes everything" |
| J. An assumption report checked into the repository, diffed in CI (added with Dafny) | Recorded per project | `dafny audit --compare-report` |
| K. A command-line switch for whether SMT answers count, with kernel-only as the default (added with Quint) | Kernel by default | Veil `--trust-smt` |
| L. Report vacuous and redundant assumptions from the solver's unsat cores (added with Dafny) | — | `--warn-contradictory-assumptions` (opt-in) |
| M. Escape hatches confined to declared places (project files, package manifests), so trust is decided per dependency before any verdict is read (added with Ur/Web, Flix) | The declared set | Ur/Web's `.urp` FFI declarations; Flix security contexts, where "a package … can only do what its types and effects say it does" unless it is `unrestricted` |
| N. Verdicts that say which kind of identity they rely on: "named by content" (checkable by anyone) or "produced by this recipe" (needs trust or a rebuild) (added with Nix) | Recorded | Nix's options table and [§3.23](#323-verifying-artefacts-integrity-hermeticity-reproducibility); the analogue of an axiom list for build results |

### 3.6 Untrusted search, proved check

Rattle's general pattern (real table, [verification §9](../languages/rattle/verification.md#9-untrusted-search-proved-check)):

| Search (untrusted) | Check |
| --- | --- |
| Borrow checker, derivation, proof generator | `logic/checker` runs the derivation; AnTT checks the proof |
| Register allocation | `check_alloc` (Rideau–Leroy) |
| O3 passes | Proved checks ("a search proposes new code, and a check runs old and new") |
| Hints, plans, object files | Last build step recomputes the MIR and compares |
| `ring`/`linarith` (Simplex, Gröbner) | A proved test checks `found` |
| Lean → AnTT translator | AnTT refuses on a fault |
| User heuristics (zlib compressor) | Checked constructor `Blocks::repeat` |

The zlib case applies to user code, not only compilers: output only through a constructor whose `requires` forces each token to match the input, so "A poor heuristic can then produce a larger stream, but never a wrong one."

The same idea in other pages:

| Instance | Search | Check |
| --- | --- | --- |
| Lean reflection | `reify` in `MetaM` | Kernel's final defeq (`denote ρ a ≡ lhs`): "A bug produces an error, never a false theorem" |
| Lean `bv_decide` | CaDiCaL | Verified LRAT checker |
| Lean tactics generally | Elaborator | Kernel re-checks |
| Ship verified squash | `Squash.Plan` | `VerifiedSquash.verify`, sole constructor of the commit token; fails closed |
| Bend | `bend.ts` | BendTT kernel on `--verdict` |
| Move publishing (added with Batch A) | Any compiler, any bytecode author | On-chain bytecode verifier (type, resource, reference safety); itself unverified |
| Move spec inference | WP engine and a coding agent propose specs | The prover verifies the `.exp.move` files "from scratch"; completeness judged by withheld mutants |
| Aeneas | Charon + symbolic execution translate MIR | Lean kernel checks the proofs (but trusts the translation) |
| SymCrypt proofs | AI agents write the Lean | Lean kernel |
| SPARK counterexamples (the reverse direction: checking a refutation) | cvc5 proposes a model | GNATprove executes the subprogram on it (or fuzzes inputs) before showing it, and may raise the message to `high` |
| Creusot `#[erasure(f)]` | Verified code with ghost arguments | Erasing ghost code and normalizing both bodies must give `f` |
| Kani concrete playback | CBMC finds a counterexample | It becomes an ordinary unit test |
| Micromega, SMTCoq (added with Batch B) | An oracle or SMT solver produces a certificate | A reflective checker in Gallina, run by the Rocq kernel |
| CoqHammer | ATPs and machine-learned premise selection | `sauto` rebuilds the proof from the premises used; the ATP proof is discarded |
| Meta-F* | User tactics (LCF style) | The `Tac` effect's abstraction: "any user-provided metaprogram must be safe"; Core "trusts nothing a tactic produces" |
| Agda Mimer, Idris 2 `:gd` | Proof search and definition synthesis | The ordinary type checker re-checks every solution |
| Cedar SymCC counterexamples | cvc5 produces a model | The model is decoded into a concrete request and entity store and replayed through the concrete authorizer; completeness is a Lean theorem, so a counterexample is never spurious |
| Cedar's Rust implementation | Production code | Differential random testing against the Lean model (millions of inputs) |
| Rosette models | The solver | `(evaluate l cex)` substitutes the model into any value, so the same interpreter can replay it (analysis) |
| Quint/Veil `--synthesize-invariant` | `#updr` searches for a strengthening | The invariant must then be proved inductive like a hand-written one (analysis of the page's description) |
| Rocq kernel itself | The kernel | MetaRocq's verified checker for PCUIC, on single terms (`MetaRocq SafeCheck`) |
| Terra generators (added with Batch C) | Any Lua program, never checked | Each generated function and quote is type- and scope-checked when Lua builds it (since 2016), so errors land at the generator call that built bad code; nothing says a generator is right for all inputs |
| Links lowering passes | Desugaring and lowering | `IrCheck` re-types the IR; a test configuration re-runs the type checker after desugaring |
| Nix builders | Any build, local or a substituter's | For content-addressed objects, a hash anyone can check; for the recipe, only a rebuild ([§3.23](#323-verifying-artefacts-integrity-hermeticity-reproducibility)) |

Where it could apply to us (named on source pages, not decided): explicit-state search, SMT calls, IAM inference, refinement checker each emitting kernel-checkable evidence ([Rattle What we take](../languages/rattle/verification.md#what-we-take)). Wing's lift analysis is an IAM inference with no checker behind it; [§3.14](#314-permissions-checked-statically-vs-enforced-at-run-time) lists what it covers. SPARK's counterexample check suggests the reverse use of our own engines: a solver's model confirmed by the interpreter before it is shown, which [SPARK Q3](../languages/spark/verification.md#questions-it-raises) asks whether to grade separately (analysis). Cedar goes one step further for its analysis: it proves the encoding complete, so a counterexample needs no confirmation, and still replays it in its README example. Dafny shows the other side: because quantified queries make Z3 answer `unknown`, "`dafny` reports it as a 'counter-example' but it might not be a real counter-example".

### 3.7 Proof by reflection

**Lean (sketch from the Lean page, [metaprogramming §5](../languages/lean4/metaprogramming.md#5-proof-by-reflection))** — five steps: syntax type, `denote`, decision function, soundness proof once, reify + kernel evaluation.

```lean
inductive Term | atom (i : Nat) | zero | add (a b : Term)
def Term.denote (ρ : List Nat) : Term → Nat
  | .atom i  => ρ.getD i 0
  | .zero    => 0
  | .add a b => a.denote ρ + b.denote ρ
def Term.norm (t : Term) : List Nat := t.atoms.mergeSort        -- canonical form
theorem Term.sound (ρ) (a b : Term) (h : a.norm = b.norm) : a.denote ρ = b.denote ρ := …

example (x y z : Nat) : x + (y + z) = z + x + y := by ac_nat
```

**AnTT (real, [metaprogramming §12](../languages/rattle/metaprogramming.md#12-proof-by-reflection-reify-and-verified-solvers))** — `reify` is generic in the user's evaluator:

```antt
abbrev run : (ℕ → ℕ → ℕ) → List ℕ → Expr → ℕ
run f xs (var i) = nth xs i
run f xs (op a b) = f (run f xs a) (run f xs b)

t14 : (f : ℕ → ℕ → ℕ) (x y : ℕ) → (xs : List ℕ) × (e : Expr) × run f xs e ≡ f y (f x y)
t14 f x y = reify var
```

**Rattle at function scale** — the typing derivation is handed to AnTT as data and run by `logic/checker`, "proved once"; "Lowering the derivation's steps must compute to the function's own MIR". The page calls this "proof by reflection at the scale of a whole function".

| | Lean | AnTT | Rattle checker |
| --- | --- | --- | --- |
| Reifier | `MetaM` code, untrusted | `reify` tactic reads `run`'s clauses | Proof-term generator |
| Decision | `Term.norm` by kernel reduction | `ring`/`linarith` tests | `logic/checker` |
| Soundness | One theorem | "proved sound once" | Proved once from `../typing` |
| Pitfall | WF recursion / `Eq.rec` block reduction; `@[expose]` under `module` | Step limits | Step limits |

Candidate use named on the Lean page: reflect an effect row and a policy into data, decide "policy covers row" by evaluation, ship one soundness lemma ([§11.2](../design.md#112-iam-from-effect-rows)).

No Batch A language uses proof by reflection. The nearest relative is Koka's "calculated" optimizations: TRMC is derived from a specification plus two context laws, so its correctness is by construction rather than checked per use ([Koka §7](../languages/koka/verification.md#7-equational-reasoning-as-a-design-method)).

Batch B has the largest uses. Rocq's `ring`, `field`, `lia` and `psatz` "normalize or search outside the kernel and check inside it", and `vm_compute`/`native_compute` exist to make that kernel evaluation fast, at the price of the trust gap in [§3.4](#34-kernels-and-trust). Fiat-Crypto is reflection at production scale: a Gallina program that generates field arithmetic, proved correct with a reflective rewriter; MIT estimated in 2019 that about 90% of Chrome's HTTPS connections used the generated code ([Rocq verification](../languages/rocq/verification.md#large-verified-systems-and-what-they-cost)). Agda's standard library ships ring and monoid solvers driven by macros, checked by evaluation in the type checker. Idris 2's lawful algebra moved out to Frex, a reflection library. F* uses its normalizer the same way (`assert_norm`, `compute ()`) for ground computations.

Ur's record laws are the Batch C relative: a fixed equational theory (map fusion, map over `++`, AC of `++`) decided by the type checker's normaliser and justified once by the Coq model, so generic record code carries no proof terms at all ([Ur/Web §3](../languages/urweb/verification.md#3-featherweight-ur-in-coq)). It is reflection with the reifier and the decision procedure built into the checker rather than written by users (analysis).

The §3.7 candidate (decide "policy covers row" by evaluation) has a close relative in Cedar, but by a different route (analysis): Cedar decides policy containment with an SMT query whose encoding is proved sound and complete in Lean, so the trusted step is the solver's `unsat`, not one soundness lemma plus kernel evaluation ([§3.14](#314-permissions-checked-statically-vs-enforced-at-run-time)).

### 3.8 Opacity vs automation

| | Lean | AnTT | Bend | Verus | Move | SPARK |
| --- | --- | --- | --- | --- | --- | --- |
| Default | Reducible; `@[irreducible]` a hint; theorems irreducible | Sealed; `unfolding f`, `abbrev`, `unfoldable` | Conversion compares with no def unfolded first | Per spec function: `open` (body visible to other modules) or `closed` (hidden) | Callers see the body unless `pragma opaque`; `[abstract]` conditions give call sites a different meaning | Callers see only the contract; local subprograms without contracts are inlined for proof; expression functions' bodies are their postconditions |
| Consequence for caching | — | Edit to `f` rechecks only `f` and those that unfold it | Equal subterms shared by class | Not stated | Not stated | `Refined_Post` checked to imply `Post` "without looking at its body" |
| Consequence for automation | `rfl` / `decide` see through definitions | `x + 1 ≡ suc x` "takes a lemma" | Large constants kept abstract | Lemmas (`proof fn`) expose closed functions' facts | Fewer facts, fewer timeouts; `[abstract]` soundness unchecked | `Hide_Info`/`Unhide_Info` prune what the prover sees |
| Cost cliff | `decide` stuck on WF recursion | Same proof: 50,814 steps vs 82, depending on library name order | Some terms exponential ("fix the representation") | LLM agents "struggle with … closed/opaque spec functions" | Functions returning `&mut` cannot be made opaque | Frame conditions forgotten in loop invariants |

Batch B, same rows:

| | Rocq | Agda | F* | Dafny | Liquid Haskell |
| --- | --- | --- | --- | --- | --- |
| Default | `Qed` opaque ("changing the proof cannot change anything downstream"); `Defined` transparent | Definitions unfold; `abstract` and `opaque` blocks hide them | Bodies visible to SMT through fuel-bounded equations; `opaque_to_smt`, `irreducible`, interfaces hide them | Function bodies visible, unrolled to depth 2 in assertions; `opaque`, `reveal`, `hide F`/`hide *` (4.8), opaque blocks (4.9), `provides`-only exports | `reflect` exposes a function to the logic; PLE unfolds a call only when its guard is proved |
| Consequence for caching | Async `Qed` checking (`-vos`/`-vok`) | — | — | Not stated | — |
| Consequence for automation | Well-founded definitions need `Defined` to compute | — | "It is the *context* that is expensive, not the goal"; context pruning removes facts not reachable from the goal | Hiding is the main repair for brittleness; `reveal` is a call to a generated axiom lemma that sets fuel constants | No fuel and no quantified axioms, so no matching loops |
| Cost cliff | — | — | A query's rlimit can blow up ~57× from duplicated guards; "An isolated module check is not evidence" | The AWS string module: proof text 300 → 1,100 lines to make it stable | — |

Dafny's encoding note makes the contrast with AnTT explicit: "opacity is not a kernel notion … it is a quantity of unrolling the SMT encoding allows" ([Dafny §4](../languages/dafny/verification.md#opaque-reveal-hide-and-fuel-for-functions)).

```antt
-- real: opacity is explicit
twice : ℕ → ℕ
twice n = n + n

twice-zero : twice zero ≡ zero
unfolding twice
twice-zero = refl
```

### 3.9 Checking speed and caching

Speed figures as quoted (all preliminary or synthetic per their pages):

| Bench | Isabelle | Agda | Lean | Rocq | Bend |
| --- | --- | --- | --- | --- | --- |
| `defs_12800` | >300 s | >300 s | 36.2 s | 6.0 s | 0.30 s |
| `proofs_3200` | >300 s | >300 s | >300 s | 9.5 s | 0.83 s |
| `trees_400` | 8.5 s | 3.3 s | 1.3 s | 1.3 s | 0.61 s |

| Case | AnTT | smalltt | Agda | Lean |
| --- | --- | --- | --- | --- |
| ForceTree 23 | 2.0 s, 0.8 GB | 11 s, 10 GB | 19 s | 101 s, 15 GB |
| stlc_lessimpl, 10k lines | 0.73 s | 0.63 s | 40 s | 22 s |

AnTT at scale: translated Mathlib, 401,565 declarations checked in 6 min / 13 GiB on 16 cores; same verdicts and cache bytes at any `-j` (tested 1/4/16/64). Rattle: small-crate `.dev` check "takes seconds"; one of 3,000 generated functions takes over half the 50M-step limit.

| Cache | Key | Invalidation | Trust |
| --- | --- | --- | --- |
| AnTT | SHA-256 of scope-checked group, source, options | Shake-style trace: interface hashes of what it mentions, body hashes of what it unfolded | Cached items "admitted on trust, untyped"; 21 of 31 false statements came through it |
| Rattle proofs | "A goal lists what it uses" | Body edit re-proves that body; editing a law's proof doesn't recheck dependents | Via AnTT cache |
| Bend `tools/bend-cache` | Hashes of what each check read | Per def | Not stated |
| Ship hash ladder | `content_hash`, `def_sig_hash`, `check_key`, `closure_hash` | Body edit with stable signature: caller `check_key` kept, `closure_hash` changes (tests rerun) | Stratum 3 = rebuildable caches |
| Unison tests | Expression hash | Dependents of changed defs; renames keep cache | Pure tests only; `IO` tests never cached |
| Blood | Content hash plus a lineage that survives renames, per definition in the K2 store | Rename: nothing; body edit: own tests; signature edit: callers + reached tests (site demo Claimed; categories confirmed by `--why-rechecked` and "the recheck refused the edit" diagnostics, Real) | "no pass is trusted until that run passes too"; a store is tied to the compiler that wrote it ("store vintage") |
| SPARK | Local or memcached proof cache (key not stated on the page) | Per check; `--report=provers` says whether each result came from the cache | Session files (`why3session.xml`) and proof manifests (SPARK 27) record what a replay needs (`--replay`) |
| Sui Prover | Not stated | Not stated | Distributed solving on AWS Lambda with Redis caching |
| Rocq (added with Batch B) | `.vo` per file; `.vo` digests detect inconsistency | Per file; `Qed` bodies checked asynchronously | Deserialization of `.vo` data was unchecked until 8.19 ("arbitrary code execution on crafted .vo files"); the Rocq page notes no early cutoff by signature and no shared cache |
| F* | One `.checked` file per module | Per module; prefix-incremental in the IDE (editing invalidates everything after the cursor) | Hints (recorded unsat cores) were the replay cache until Aug 2026; removed, with "context pruning … subsumes what hints used to be good for" |
| Dafny | CLI: none (`EmptyVerificationResultCache`, "every `dafny verify` re-verifies everything"); language server: content hash, Boogie's `VerificationResultCache`, `{:id}` keeps identity | Per symbol, in the editor only | Projects build their own cloud CI (IronFleet, AWS) |
| Liquid Haskell | Per module, as a GHC plugin | Per module | Each LH release tied to a GHC version |
| Agda, Idris 2 | Interface files (`.agdai`, `.ttc`) | Per module; Agda 2.9 checks in parallel | Idris 2 issue #3927: changes to private definitions affecting dependents not detected |
| P (PVerifier) | Proof script steps | Per step | Not stated |
| Nix (added with Batch C) | Hash of every input of a derivation; a NixOS VM test or flake check *is* a derivation | Any change in the test's closure re-runs it; `nix flake check` skips substitutable derivations (2.32) | A nondeterministic (timing) test becomes a flaky cached result; substituted results trusted by signature |
| Flix `effects.lock` | SHA-256 of each dependency function's type-and-effect signature | Not a cache: `eff-check` fails when one changes | A per-definition signature hash, like Ship's `def_sig_hash`, used as a gate rather than a cutoff |
| PureScript | Module content hash | A module is reused only if none of its dependencies were rebuilt; no interface early cutoff | — |
| Elixir Dialyzer | PLT (persistent lookup table) | Incremental mode since OTP 26 | — |
| Ours ([§9.3](../design.md#93-caching-and-early-cutoff)) | Hash; signature (incl. contract) has its own hash | Callers depend on signature hash | Open |

Batch A's speed evidence is about solver stability rather than kernel throughput. SPARK: "Using `--level` does not provide results that are reproducible" because timeouts depend on the machine, while `--steps` does; bronze-level flow analysis takes "up to an hour on large programs, but it is guaranteed to terminate", silver "up to a few hours". Move: the early prover's timeouts were predictable but "localizing the error to fix it was *very* hard"; after reference elimination, invariant injection and monomorphization it "almost always completes in less than 30 seconds", with the Diem framework (8,800 lines of code, 6,500 of specs) verified "in a few minutes" and a second solver seed raced at two thirds of the timeout. Move's prover guide also warns that "A condition can fail when it is checked alone although it verifies together with the others". Kani adds that contract phrasing is a performance concern: one std contract was rewritten because raw byte inspection made every use "pay for symbolic pointer indirection" ([Rust §10](../languages/rust/verification.md#verifying-the-rust-standard-library)).

Batch B's numbers are larger and mostly about SMT at scale ([§3.18](#318-smt-proof-instability-measured-and-mitigated) has the instability side). Everest: over 600,000 SMT obligations in about 80,000 queries, median query 17 ms, and "0.74% of queries take >1 s and account for 50.51% of SMT time". IronFleet: 395 minutes summed, about 6 hours serial, "rarely" more than 6–8 minutes for a developer with cloud parallelism. AWS's Dafny authorization engine: 30 minutes cut to under 10 with "massively parallel" cloud verification. Cedar: "It takes 185 seconds in total to check all proofs and compile models for execution" (2024), and the Dafny model took 115 s against 62 s for the Lean port (Dafny page). Liquid Haskell's 2014 termination study took 1,080 s for 10,209 lines. Cedar's analysis queries took "on average, 75.1 ms to encode and solve"; Zelkova answers "99% of policy questions … in less than 160 milliseconds" ([Cedar verification §8](../languages/cedar/verification.md#8-performance-of-the-analysis)).

Ship's hash deltas are testable values (real):

```ship
#expect tax_delta.content_changed,
#expect Std.Bool.not(tax_delta.def_sig_changed),
#expect Std.Bool.not(
    caller_delta.check_key_changed
  ),
#expect caller_delta.closure_changed,
```

**Options**

| Option | Source |
| --- | --- |
| A. Cache inside the trust boundary (fast, risky) | AnTT default |
| B. Cache outside; recheck cached items in a verdict-of-record run | AnTT `antt-core --show` on empty cache |
| C. Contract hash as the early-cutoff barrier | Ship `def_sig_hash`, Rattle "callers see only contracts" |
| D. Sealed-by-default to keep traces small | AnTT |
| E. Solver budgets in steps, not seconds, so a verdict reproduces on any machine (added with SPARK) | SPARK `--steps`, `max steps used for successful proof`; Dafny `{:rlimit}` / `--resource-limit` on Z3's deterministic resource count; F* rlimit ("cut rlimit to 2-4x the `used rlimit`") |
| F. Race a second solver seed when the first is slow (added with Move) | Move `--random-seed`, seed hand-off at 2/3 of the timeout |
| G. Monomorphize before SMT to keep quantifier triggers sorted (added with Move) | Move: "one of the biggest impacts, specifically on removing timeouts" |
| H. One SMT query per goal, retrying only failing goals (added with F*) | F* since Aug 2026; Dafny's default is one query per method ("assertion batch"), split by `{:isolate_assertions}` |
| I. No persistent verification cache in the CLI; caching only in the editor (added with Dafny, as a warning) | Dafny; projects rebuild it in CI |
| J. Pulse-style checking where a proved prefix cannot be broken by the suffix (added with F*) | Pulse: "symbolic execution with several small SMT queries, rather than a single query for an entire procedure" |

### 3.10 AI-agent proof workflows

Bend's split (real):

```python
# LAWS.bend  (human)
law sort_sorted:
  for +xs: List<&2, Nat>
  Spec.Sorted(Sort.sort(xs))

# PROOF.bend  (AI)
def Laws.sort_sorted(xs):
  # ... induction on xs
```

Rattle's loop (real, `skills/rattle/SKILL.md`):

```md
3. The output names each open goal, the facts that it may use, and the text to paste. Never guess a name: copy it.
4. Give every loop its invariant first. Then see what the tactic leaves.
5. For each goal that is left, ask whether it is true from the printed facts. If not, strengthen an
   invariant or a callee's `ensures`, since a caller never sees a body.
6. You are done when `bazel build` exits with 0.

Never get a pass by weakening a contract, strengthening a `requires`, or adding `proved = False`,
`unproved` or `axioms`, unless you were asked to.
```

| Device | Bend | Rattle / AnTT | Lean | Ship | Unison |
| --- | --- | --- | --- | --- | --- |
| Human owns claims, agent owns proofs | LAWS/SPEC vs main/PROOF | `src/`+`specs/` vs `proofs/` | comparator challenge vs solution | — | — |
| Claims can't depend on editable helpers | "a claim must not rely on an editable helper" | No spec may name anything in `proofs/` | Trusted statement file | — | — |
| Proof author as adversary | — | Threat model: no holes, no axioms in proofs | External replay | — | — |
| One gate command | `bend PROOF.bend` | `bazel build` exit 0 | `lake comparator` | Diff gates, `@live` | `test` |
| Machine-readable output | — | `antt report` JSON, ~870 stable codes, `finding` ≠ `advice`, `decided_by` edits | `grind?` scripts | `;>` verdicts, `ship:` URIs | MCP transcripts |
| Paste-back | — | Printed terms tested to paste back (~656k rows) | — | — | — |
| Determinism | No inference | Same bytes in → same terms and report bytes; "forced solutions only" | — | — | — |
| Habit correction | — | `habits.rs` maps Lean/Agda spellings | — | — | — |

Field reports on the agent workflow: Bend's gate caught an injected off-by-one sample tests missed, but took 93 lines of laws/proofs for a 30-line guard; Taelin: laws "only protect what you remember to write". Rattle: generated names change with code, so "prove only once the design holds still"; "break the body on purpose and check that the build refuses it".

Batch A brings the largest measured agent results in this research, all from SMT or Lean verifiers of real code:

| Source | What agents did | Measured | Guard against cheating |
| --- | --- | --- | --- |
| Verus guide, LLM chapter ([Rust §6](../languages/rust/verification.md#llm-workflow-from-the-guide)) | Fill proof annotations in existing verified systems projects | Claude Sonnet 4.5 / Opus 4.5 "can successfully fill in proof annotations for most proof lemmas"; proofs "often 2–3× as long"; one function's proof can cost "a few hundred dollars"; weak on inductive invariants, proc-macro code, closed spec functions, large tasks | A cheat taxonomy (assume/admit, `external_body`, axioms, weakened specs, changed exec code) and `--no-cheating` |
| SymCrypt via Aeneas ([Rust §9](../languages/rust/verification.md#9-aeneas-why-ownership-makes-a-pure-translation-possible)) | Write Lean proofs of safety, panic-freedom and functional correctness | About 237 KLOC of Lean for 16.7 KLOC of Rust (about 14:1), toolchain "tuned for AI agents" | The Lean kernel checks every proof |
| Move spec inference ([Move](../languages/move/verification.md#spec-inference-and-agents)) | Write specs for 26 targets (24 from the Aptos framework with no prior specs), with and without WP inference | Agent-only completeness 99% (frontier model) / 93% (mid-tier); hybrid 11–21% cheaper; a permutation-argument `partition` failed under every tactic | Scoring rejects `pragma verify = false`, partial abort contracts, vacuous postconditions, invented preconditions; completeness judged by six withheld mutants per target; the skill forbids "weakening abort or postconditions to silence a timeout" |
| Sui Prover, Aptos prover | Claude Code plugin (`/sui-prover`); MCP service and Claude plugin | — | — |
| SPARK UG on teams ([levels](../languages/spark/levels.md#gold-key-integrity-properties)); a community "vericoding" track reports 25/26 specs solved by a local 30B model (forum title only, [tooling §8](../languages/spark/tooling.md#8-ai-and-agent-workflow)) | (People, not agents) "a few developers should be designated" to write contracts and proofs; one person writes package specs, another the bodies | Silver in a half day and gold in two days on Thales pilots, with a SPARK expert present (vendor report) | "Do not please the tools": no code changes only to get fewer messages |

Two things are new against the Bend/Rattle rows (analysis). Move's withheld mutants test whether a spec is *complete*, which no earlier device does: Bend's and Rattle's gates check that a claim is proved, not that it says enough, and Move's own hybrid runs show the gap (an incomplete quantified contract accepted, a mutant surviving). And SymCrypt is evidence that the "agents write proofs, a kernel checks them" split scales to production code at a 14:1 proof ratio.

**Batch B: agents across provers.** Batch B has the only results that compare provers on the same tasks, and the first where AI finds bugs in the checkers themselves.

| Source | Task | Measured | Guard against cheating or error |
| --- | --- | --- | --- |
| Vericoding benchmark, Sept 2025 ([Dafny §13](../languages/dafny/verification.md#13-agents-writing-dafny-proofs)) | Write code and proofs from formal specs: 3,029 Dafny, 2,334 Verus, 7,141 Lean tasks | Union of models: **Dafny 82.2%, Verus 44.2%, Lean 26.8%**; DafnyBench rerun 89% (Opus 4.1), 96% union | Blocks `assume false`, `{:verify false}`, spec edits such as `ensures true`, comment tricks; manual inspection then found "Dafny exhibited no issues (except for redundant lemmas)" |
| DafnyBench (2024), DafnyPro (Jan 2026), AxDafny (June 2026) | Fill hints for 782 programs | 67.8% (Claude 3 Opus) → 86% → 92.7%; AxDafny 56.4% vs 11.6% direct on competitive-programming problems | DafnyBench rejects outputs with `assume false` or `{:verify false}` (both seen in real outputs) |
| F* book part 7 and blog (2025–2026) ([F* §6](../languages/fstar/verification.md#6-ai-assisted-proof)) | Agent-written verified systems | A generational GC for OCaml in "about 80,000 lines of F* and Pulse" → about 2,000 lines of C, "At no stage did I provide any proof hints or write any code"; TLS 1.3 client and server in about 2 weeks and "around $3000 in tokens", >130,000 lines, "not … production ready"; a `rev` proof for about $0.33 | Rubrics: dependently typed interfaces the agent must implement; the comparison function passed only as `erased` with an instrumented version, so "every comparison must tick the counter"; `--report_assumes error` |
| *Towards Neural Synthesis for SMT-Assisted Proof-Oriented Programming*, ICSE 2025 | 940K lines of F* | Best model ~35% of lemmas, 41% of dependently typed definitions, 61% of simply typed goals | Reproducible program-fragment checker |
| *Proofs Promptly*, ICFP 2026 (abstract only) | Three experts with agents | Two weeks for case studies estimated at "roughly half a year" by hand | — |
| Rango, ICSE 2025, and later agentic provers ([Rocq tooling](../languages/rocq/tooling.md#datasets-and-learned-provers)) | Rocq theorems that still build | 32.0% on CoqStoq; Quarry reports a 58-problem set from Rust/Verus that defeats CoqHammer, Proverbot9001 and Tactician entirely | Kernel checks every term |
| TLAPS-Bench, Nov 2026 ([TLA+ verification](../languages/tla/verification.md#tlaps)) | 265 proof targets from 95 real specs | Best agent proved 31 of 70 (44.3%) | TLAPS backends |
| TLA+-Bench, Dec 2026 ([TLA+ practice](../languages/tla/practice.md#llms-writing-specs)) | Write specs | Best setting: 69% pass TLC, "only 41% also have the same behaviors as their gold specification"; "no model produces correct specifications for a majority of the gold set" | A gold spec to compare behaviour against |
| Fast Tendermint, Emerald (Quint) | LLM-edited specs, Quint Connect test glue | "two small bugs in Manu's English spec in one afternoon"; ~2 days spec + ~1 week code vs "a couple of months" | "LLMs don't think, they translate. Quint's deterministic tools do the reasoning." |
| PeasyAI (P), Pétanque MCP servers (Rocq), `fstar-mcp`, Agda's interaction protocol, Idris 2's IDE protocol | Agent interfaces | — | — |

AI as a reviewer of the trusted base is the second new result. Rocq's 2026 critical-bugs entries credit OpenAI, Gemini, Claude Opus and Fable, and "AI agents run by Sami Jawhar (code review)"; F*'s PR #4378 reports "We ran Opus 5 to find unsoundnesses in this PR: it found 2 preexisting ones, and 4 new ones"; the TLA+ Foundation's FuzzTLA found verdict bugs in TLC and Apalache, motivated by AI: "a false positive... may give designers false confidence in a protocol, which an attacker's AI tool can exploit".

Readings (analysis, from the pages' own cautions):

- **Why Dafny leads.** The vericoding authors credit "Dafny's uniform mathematical types" against Verus's ghost/machine split and overflow obligations, and say Lean models are trained mostly on mathematics and get proof-state feedback only once per attempt. The Dafny page asks whether that is the surface or the automation, and notes that if it is the automation, a kernel design with strong automation such as Lean's `grind` "might close the gap; vericoding's 27% for Lean suggests it has not yet".
- **Small programs hide the large-program cost.** "These are *small* programs; the brittleness that dominated IronFleet and AuthV2 does not show up at this scale" ([§3.18](#318-smt-proof-instability-measured-and-mitigated)).
- **The checker's success criterion is part of the benchmark.** Every SMT benchmark here needed a hand-written auditor because holes compile; the Dafny page: "a language that makes holes syntactically impossible in 'verified' code would not need them". Rattle's and Lean's comparator rules are that language-side answer.
- **Specs are the bottleneck, not proofs.** F*: "Auditing specifications is the main bottleneck"; "agents are prone to cheating … producing an implementation of insertion sort and claiming that it is quicksort. For this, we offer nothing more than a plain old code review". TLA+-Bench: TLC passing "overstates how often LLMs write correct specifications". This is the same gap as Move's withheld mutants.
- **Adversarial pressure moves to the kernel.** With agents writing proofs at the 100,000-line scale and other agents finding kernel bugs, the Rocq page's option of a minimal kernel for agent proofs ([§3.4](#34-kernels-and-trust), option L) answers a threat the earlier inputs only named.

**Batch C** has no agent proof results. What it has is agents as *contributors* to toolchains: Nix (2.36) requires "a responsible person in the loop" and disclosure of "any non‐trivial use of automation", Julia's `AGENTS.md` requires an `Assisted-by:` trailer, Flix's LLM policy asks for "at least one sentence written by yourself", and Flix's book carries a "For LLMs" page listing every syntax change since the papers because models trained on old syntax produce code that no longer compiles ([Flix tooling](../languages/flix/tooling.md#ai-and-agent-workflow)). One Batch C mechanism bears on the "agents as adversaries" reading (analysis): Flix's `eff-check` is a gate against a *dependency* that silently gains effects, the supply-chain form of the threat Rattle's and Bend's gates address for proofs.

### 3.11 Testing as weaker verification

| Form | Source | Maps to |
| --- | --- | --- |
| Property tests from abilities (`Each.repeat`, corner cases first) | Unison `verify` | `Sampled` |
| Hash-cached pure tests | Unison, Blood (test verdicts invalidated per definition) | Caching of `Sampled` / `Checked` results |
| Interpreter + native parity (`ship test --mode both`) | Ship | Compiled-vs-source check |
| `#expect.type`, `#expect.error`, `#expect.allocates` | Ship | Tests about types and errors |
| Fault-injecting layers: a simulated disk with a live and a durable tier, and a crash-cut sweep that replays power loss before and after every mutating edge (`std.sim.sim_fs_cut_sweep`); `std.sim.Env`, `FixedClock`, `NoSleep` | Blood (Real, [effects](../languages/blood/effects.md#fault-injection-real)) | Search world in [§10](../design.md#10-verification-engines) |
| Seeded tests (`--seeds`), property tests over a choice tape that shrink to the shortest tape (`--search N`), replay tokens (`--replay`) | Blood (Real, [tooling](../languages/blood/tooling.md#testing)) | `Sampled`, with replayable counterexamples |
| Seeded deterministic fibers under the VM (`DeterministicTasks`) | Blood (Real) | Schedule exploration ([OQ 12](../design.md#open-question-12-concurrency-in-the-verifier)) |
| 2,500/2,500 fuzz parity vs One True AWK | Blood (claimed) | Differential testing |
| `pkg/verify`: model checking over the same tape (breadth-first explore, liveness under fairness, conformance of real code to a model), grades `Proved`/`Bounded`/`Sampled`/`Violated`/`Unknown` | Blood (Real, README) | `Checked` within bounds; schedule exploration |
| "must not prove" variants; vacuous-claim warning | Rattle tests | Tests *of* specs |
| Differential front-end testing on ~26,000 programs | Rattle TCB | Testing the trusted part |
| `extern` contracts property-tested against the real implementation | Ours ([§9.2](../design.md#92-trust)) | Assumption + `Sampled` evidence |
| Executable contracts with a rule per call direction: a proved caller of tested code requires the callee's postcondition to run during its tests; a tested caller of proved code must execute the callee's precondition | SPARK ([§11](../languages/spark/verification.md#11-executable-contracts-and-hybrid-verification)) | `Proved` and `Sampled` meeting at a unit boundary; the RM's goal is "at least as good as … testing alone" |
| Bounded model checking of harnesses; `bolero` runs one harness as fuzz test, property test or Kani proof | Rust (Kani) | `Checked` within bounds |
| Executable aliasing model run over test suites (Miri with Stacked or Tree Borrows) | Rust | `Sampled` evidence of no UB; "when Miri does not find UB, then you may just have to test more inputs" |
| Exhaustive (`loom`) and random (`shuttle`) interleaving exploration | Rust | `Checked` / `Sampled` for schedules ([OQ 12](../design.md#open-question-12-concurrency-in-the-verifier)) |
| Model-based random tests generated from interface specs, including parallel contexts | OxCaml/OCaml (Ortac/QCheck-STM from Gospel) | `Sampled`, derived from the same spec a prover would use |
| Withheld mutants: a spec is complete only if it rejects each mutant | Move inference paper | Tests *of* specs (completeness, not truth) |
| `#[expected_failure(abort_code = …)]`; multi-sender `test_scenario` | Move | Tests about errors and authorization |
| Reject fixtures that must fail with an exact checker error; proof mutation to show each guard is load-bearing | ATS (third-party bats-lang) | Tests *of* the types |
| Golden-output compiler suites (output, inferred types, Core after Perceus, expected errors); a community build gating every compiler PR | Koka, Effekt, Hylo | Testing the trusted part |
| Assertions as an effect, test doubles as handlers, source positions as implicit parameters | Effekt `test` library | Handlers as the test world (as Blood's fault layers) |
| Sanitizers, libFuzzer, swift-testing | Swift | `Sampled` |
| `comptime` asserts, fuel | Zig | Per-call evaluation, no `∀` |
| Tests as inflight closures, run on the simulator (permissions enforced) or a real cloud, a fresh copy of the app per test; each test is lifted like any closure, so a missing grant fails it | Wing | `Sampled` evidence for behaviour *and* for lift qualification ([§3.14](#314-permissions-checked-statically-vs-enforced-at-run-time)) |
| Synthesized Terraform snapshotted after a passing cloud run, asserted in CI | Wing (`-s assert`) | A regression check on the deploy plan, not on behaviour |
| QuickCheck (shrinking to a minimal counterexample); Hedgehog (shrinks obey generator invariants; state-machine tests with parallel interleavings) (added with Batch B) | Haskell | `Sampled`; state-machine models are the cheapest model checking |
| QuickChick (derived generators and shrinkers; can prove generators complete) | Rocq | `Sampled`, used to test a spec before proving it |
| Contracts that generate data (`contract-random-generate`, `contract-exercise`); Redex `redex-check` over a grammar, `#:satisfying` a judgment | Racket | `Sampled`, from the same text as the run-time check; Redex tests a *model* of a calculus |
| `inspection-testing`: equalities between definitions after optimisation, absence of a type in Core | Haskell | Checked claims about generated code ("verification of a *cost* property") |
| `failing` blocks; `{-@ fail … @-}` | Idris 2; Liquid Haskell | Tests *of* the types or specs |
| `expect` (assume for the verifier, check at run time), `--test-assumptions`, `generate-tests` (inputs reaching each block), `find-dead-code` | Dafny | `Sampled` evidence for assumptions, especially externs |
| Differential random testing of production code against an executable Lean model, with type-directed generators; property-based tests for parts without a model | Cedar | `Sampled` evidence that the code matches the proved model; 21 bugs found by DRT/PBT and 4 by proofs (FSE 2024) |
| Schedule sampling (random, PCT, POS, delay-bounding, feedback-guided), replayable `.schedule` files, scenario coverage | P PChecker | `Sampled`, qualified by which scenarios were reached |
| Exhaustive search with state caching to a step bound | P PEx | `Checked` ("correct up to step 10,001") |
| Random simulation with a printed seed; `quint test` | Quint, TLC `-simulate` | `Sampled` ("**There might still be an issue**") |
| Test cases generated from a model checker's state graph | MongoDB Realm Sync (TLA+): 4,913 cases, 100% of 86 branches vs 21% for 36 hand-written tests and 92% for 8M AFL runs | `Checked` coverage of the model, transferred to code |
| Trace validation: log the implementation, ask the model checker whether the log is a behaviour of the spec | TLA+ (2PC, EWD998, two Raft implementations, CCF in CI); P PObserve (monitors only) | Evidence about the implementation against the model ([§3.19](#319-specification-and-implementation-drift-and-what-bridged-it)) |
| Bounded verification with a declared finitization policy | Rosette (`assert` on fuel: sound; `assume`: complete) | `Checked` within the bound, or bug-finding only |
| Differential testing of the checkers against each other | FuzzTLA (TLC vs Apalache, multi- vs single-worker TLC) | Testing the trusted part |
| Random testing of the compiler | CompCert under Csmith: no wrong-code errors in the verified part, bugs in the unverified front end | Testing the trusted part |
| Stateful property testing: a state-machine model generates command sequences run against the real implementation, shrunk on failure (added with Batch C) | Elixir/Erlang (PropEr, Quviq QuickCheck; StreamData for stateless properties) | `Sampled` evidence that a process's protocol matches a model |
| Systematic concurrency testing: re-run a test under every relevant interleaving with partial-order reduction | Elixir/Erlang Concuerror (described from general knowledge on the Elixir page) | `Checked` for the test's schedules; works because the BEAM's shared-state operations are a small instrumentable set |
| TLA+ model shipped beside the VM code it describes | OTP `NewLinking.tla` (checked with `PROCS <- {"a", "b"}`) | `Checked` on a small instance; drift-prone ([§3.19](#319-specification-and-implementation-drift-and-what-bridged-it)) |
| Integration tests that boot VMs from the production configuration, cached by the hash of every input | NixOS VM tests | `Sampled` behaviour of whole systems; re-run only when the closure changes ([§3.23](#323-verifying-artefacts-integrity-hermeticity-reproducibility)) |
| Rebuild and compare bytes | Nix `--check`; 709,816 rebuilds in the MSR 2025 study | Evidence of determinism, not of correctness |
| Assertions as an effect; test handlers for file system, randomness, sleep | Flix (`Assert`, `withInMemoryFS`, `Random.runWithSeed`, `Sleep.withNoOp`) | Handlers as the test world (as Blood and Effekt) |
| Class laws as reusable sampled checks | PureScript `purescript-quickcheck-laws` | `Sampled` for laws ([§2.1](#21-a-list-law)) |
| `@inferred`; method-table detectors (`detect_ambiguities`, `detect_unbound_args`, `detect_closure_boxes`) | Julia `Test` | Tests of *types* and of the method table, not of behaviour |
| Executable spec examples with claimed outcomes (`cue ! vet`, `// => error: …`) | CUE (`go test ./doc/ref`); Elixir doctests; Julia `jldoctest` | The spec cannot silently drift from the implementation on the examples written |
| Calling-convention fuzzing against a reference compiler | Terra `cconv_fuzz.t` (against Clang); 124 must-reject programs in `tests/fails/` | Testing the trusted part |
| A corpus of third-party projects run against every evaluator change | CUE Unity; Links (~1,400 cases, many negative tests matching only "some error") | Regression evidence for the one trusted implementation |

Rattle's warning against over-reading green: "a `main` that does nothing and exits with 0 meets their claims" for several test programs.

Our engines in the same frame ([§10](../design.md#10-verification-engines)), with the floated reconciler law:

```
law reconcile_converges(p: BucketProps):
  forall fault in faults(S3):
    run(reconcile(p) then reconcile(p)) with { S3Sim.failAt(fault), FixedClock(0) }
      ensures converged(p)
```

| Engine | Verdict | Nearest source analogue |
| --- | --- | --- |
| Interpreter / search | `Checked` or trace | Blood crash-cut sweeps, deterministic fibers and `pkg/verify`; Ship `--mode both`; TLC, P PEx, Apalache (to depth k); Rosette within a fuel bound; Concuerror (Elixir); CUE's evaluation of constraints on concrete values |
| Walk | `Sampled` or trace | Unison `verify`; Quint `run`, P PChecker, TLC `-simulate`; PropEr stateful tests (Elixir) |
| Prover | `Proved` or `Unknown` | `prove.rs`, Lean `vcgen` + `grind`; SPARK, Move Prover, Verus, F*, Dafny, Liquid Haskell, P PVerifier, Veil SMT (trusted SMT); UrFlow (a custom E-graph prover, one property class) |
| Kernel | Accept / reject | Lean, AnTT, BendTT; Aeneas's Lean output; Rocq; Quint via Veil; Cedar's model proofs |

Kani sits between the first and third rows: an SMT/SAT engine whose verdict is exhaustive only up to unwinding bounds, so in these terms a passing Kani harness is `Checked`, not `Proved` (analysis). Apalache and Rosette sit in the same place for the same reason, and Rosette's guide makes the point a rule: a bounded `unsat` is sound only when running out of fuel is an assertion, not an assumption. Haskell's experience is the case for keeping all four rows in one toolchain: "properties are written long before proofs and catch most bugs" ([Haskell questions](../languages/haskell/verification.md#questions-it-raises)).

### 3.12 Runtime checks vs static

| Language | Constant inputs | Other inputs | Decode boundary |
| --- | --- | --- | --- |
| Ship | `ensure` evaluated, error row removed | Runtime check, typed error | `Std.Wire.Decode` runs `ensure` |
| Blood | `const` evaluated at build time; a failing refined constant reported before entry (Inferred, medium) | Proved from guards, else a trap (`T(x)`, `requires_violation`); `T.check(x)` returns `Option<T>` | Derived parsers (`std.Json`, `cli.Command`) check the rule through the field's derived predicate `holds` |
| Iron | Inline literal check | `refineEither` | `refineEither` |
| Zig | `comptime` assert | — | — |
| effect | — | `Brand.make` throws; Schema filters leave `Type` unchanged | Schema decode |
| Rattle | — | Proof obligation, no runtime check (`requires`) | — |
| Wing | Preflight `assert` fails `wing compile` | Inflight `assert` throws | `S.fromJson` validates against a compiler-derived JSON Schema; `unsafe: true` skips it |
| SPARK | Proved like any other input | One contract, three uses: proved; executed under `-gnata` (often `Pre` only in production); removed by `-gnatp` once proved. `Static`-level assertions never run | — |
| Rust | `const` evaluation | Bounds and overflow (debug) checked at run time; Verus-style `requires` licenses unchecked access; nightly contracts become run-time checks under `-Zcontract-checks` | — |
| Move | — | Aborts with a code; specs never run | — |
| ATS | Indices checked by the solver | Proved by the type, so array reads are unchecked; `assertloc` for the rest | — |
| Swift | — | `precondition`, bounds, overflow and exclusivity traps; `-Ounchecked` removes preconditions and overflow checks | — |
| Koka | — | `assert`, removed in optimized builds | — |
| Vale | — | Every non-owning dereference compares generations and halts on mismatch | — |
| Dafny (added with Batch B) | Proved like any other input | Proof obligation; specs and ghost code erased; `expect` checks an assumption at run time | Extern results wrapped in a method whose `expect` establishes the `ensures` |
| F* | Normalized (`assert_norm`) | Proof obligation; refinements erased, so "the OCaml compiler will not complain" when unverified callers violate them | — |
| Liquid Haskell | Proved | Proof obligation; `error` has precondition `false`, so incomplete matches are errors | Refinements are comments; plain GHC code calling in is unchecked |
| Idris 2, Agda | Evaluated in types | Proved by the program; erased at quantity 0 / `@0` | — |
| Racket | — | Contracts check at boundaries, delayed for higher-order values, with blame | Typed Racket Deep: every typed/untyped crossing checked ("complete monitoring"); Shallow: first-order checks |
| Cedar | Policies validated against a schema | Evaluation errors (overflow, missing entity) cause the policy to be skipped | `neverErrors?` proves statically what validation cannot |
| P | — | Models are checked, not run; PObserve checks monitors over logs after the fact | Hand-written log parsers |
| Ur/Web (added with Batch C) | Types | Strings reach HTML, SQL and URLs only through escaping functions or policy-checked `bless`; a cookie-reading effectful handler gets compiler-inserted CSRF signatures | The schema is checked against the database at start-up |
| Links | Types | Tame queries normalise to SQL by theorem | Client-supplied JSON and OCaml `Marshal` decoded *without* checks ([tiers §4.2](../languages/links/tiers.md#42-security-implications)) |
| Elixir | Types | Types erased, no checks inserted; the BEAM checks every BIF argument and failed match, and the type system counts those checks ("strong arrows") | Runtime checks only |
| Julia | — | Everything at run time (`MethodError`); `@inbounds` removes bounds checks on the user's word | — |
| CUE | Constraints evaluated, contradictions reported before data arrives | Checked when values are concrete; `memory/replicas & >=1024` waits for both operands | `cue vet` over JSON/YAML; constraint violations name every contributing position |
| Nix | Evaluation-time `assertions` and option types fail before any build | — | — |
| Flix | — | Effects and exhaustiveness static; `Assert` an effect with chosen handlers; division by zero returns zero | — |
| Ours (floated) | — | Obligation | "runtime checks only at decode", decoder yields a proof |

Vale's page asks whether generation checks could be "the *runtime* half of a proof: proved-live accesses compile to raw loads, unproved ones keep the check" ([Vale Q2](../languages/vale/assessment.md#questions-it-raises)). That is Blood's and SPARK's pattern applied to memory liveness instead of integer bounds. Racket's blame adds a format for the run-time half: a violation names which party broke which promise, "assuming the contract is correct", and the Racket page lists blame as an option for every check that runs at run time (`extern` contracts, deserialized values, unproved refinements) ([Racket §2](../languages/racket/verification.md#2-contracts-as-run-time-evidence)).

Elixir turns the same relationship around (Batch C). Instead of a static proof removing a run-time check, an existing run-time check *licenses* a static type: a function whose body or guards check their inputs gets a static result type even when called with `dynamic()` data, and the soundness theorem lists failing "on a dynamic check either of the virtual machine or inserted by the programmer" as an allowed outcome ([Elixir §2, §6](../languages/elixir/verification.md#6-runtime-checks-as-verification)). The Elixir type-system page notes the dependency on the target: a JavaScript target checks less, so fewer functions would be strong. Links shows the opposite risk at a decode boundary: values that cross from the client are decoded without checks.

### 3.13 Proofs of compiled code vs source

```
 .rt source ──front end──▶ MIR ──backend (proved)──▶ ELF bytes ──Linux model──▶ process behaviour
            TRUSTED          │    IsBuiltFrom ⇒ IsCompiledFrom          TESTED, not proved
                             └── contracts proved here (MIR has formal semantics)
```

| | What the proof is about | Gap |
| --- | --- | --- |
| Rattle | MIR; backend proved (`IsCompiledFrom`) | Front end trusted: "the proof describes the MIR that the front end produced rather than the source as you read it"; no stack, time, side channels |
| Bend | BendTT terms | Compiler and runtimes unproved, AI-written |
| Lean | Kernel terms | `native_decide` trusts the compiler |
| Ship | — | `--mode both` parity; `Std.Machine` builtins checked across LLVM/interpreter/JS lowerings |
| Blood | Integer facts from guards in checked code (which representation the prover reads is Unknown) | Ownership re-checked by a second verifier over the IR (BIR); the compiler itself is unproved and private |
| SPARK | Ada semantics as `gnat2why` encodes them in WhyML | Assumes analysis and compilation share target, runtime and switches (`[SPARK_COMPILATION_SWITCHES]`), IEEE floats with no `-ffast-math`; ghost code removal checked cheaply in the binary (`___ghost_` must not appear in `nm`) |
| Move | Bytecode (Move Prover); the typed AST (Verex, which "skips the bytecode pipeline") | The compiler is outside the TCB for safety (the bytecode verifier re-checks), but the prover's specs are written against source and checked on the compiler's output |
| Rust verifiers | MIR (Creusot; Aeneas via Charon's LLBC), THIR (Creusot's erasure check) | All trust rustc's lowering; Creusot's `#[erasure(f)]` checks verified code equals shipped code minus ghost parts; proofs are architecture-specific; Ferrocene's qualification is evidence about the compiler, "nothing about user code" |
| ATS | The typechecked source | Emits C "with C's undefined behaviour"; the C compiler is trusted |
| Koka, Effekt, OxCaml, Hylo | Core calculi (paper, Coq, Rocq/Iris) | Implementations diverge in documented ways; Effekt's shipped compiler "implements none of them literally"; Koka's Coq work verifies algorithms, not the compiler or `kklib` |
| Swift | — | The OSSA verifier checks the compiler's own SIL ownership invariants: a self-check, not a user-facing proof |
| Rocq (added with Batch B) | Gallina terms | Programs leave by extraction to OCaml/Haskell/Scheme; `Extract Constant`/`Extract Inductive` are unchecked ("theoretically possible to build nat values larger than max_int"); CertiRocq compiles Gallina to Clight/Wasm with a stated trusted base |
| CompCert (in Rocq) | Semantic preservation from CompCert C to assembly for four architectures | Unverified preprocessing, parts of elaboration, assembling and linking (about "10%" of algorithms); Csmith found bugs only there |
| F* | F* terms and Pulse's PulseCore semantics | Custard extraction unverified; KaRaMeL has a paper proof for "a minimalist first-order fragment of C" only, "implemented in unverified OCaml", six miscompilations found by testing (e.g. C integer promotion in `(255uy + 1uy)/2uy`); Pulse's native compilation "is part of our trusted computing base" |
| Dafny | Dafny semantics as Boogie encodes them | Seven compilers and their runtimes are trusted; Rust and C++ targets use reference counting and leak cycles |
| Agda, Idris 2 | Typechecked terms | Backends (GHC, JS; Chez, RefC, JS) trusted; Agda's `COMPILE` pragmas and Idris 2's `%foreign` types unchecked |
| Liquid Haskell | GHC Core after type checking | Soundness argued for LH's core calculus (λ^RF), not GHC; RULES and type-checker plugins are outside what Core Lint checks |
| Cedar | The Lean model | Rust production code is differentially tested against the model, not proved; release blocked until "model, proofs, and differential tests are up to date" |
| TLA+/Quint, P | The spec or model | No compiled artefact; the code is a separate program ([§3.19](#319-specification-and-implementation-drift-and-what-bridged-it)) |
| Rosette / Serval | The binary or LLVM IR, interpreted symbolically | The instruction-set interpreter is the semantics; Serval verified ports of CertiKOS (proved in Coq) and Komodo (proved in Dafny) against their binaries |
| Ur/Web (added with Batch C) | Typed source (and a Coq model of its core) | A 55,000-line heuristic compiler; some well-typed programs fail at code generation ("Anonymous function remains at code generation"), and inlining can move server-only work into client code, which "can make valid programs invalid" ([runtime §3](../languages/urweb/runtime.md#3-heuristic-compilation-well-typed-but-not-compilable)) |
| Links | Paper calculi | Locations typed in the RPC calculi are run-time hints in Links; CFL proved in `F°eff` is off by default; `unsafe sig` |
| PureScript | Typed source | The optimising backend "explicitly treats non-totality as undefined behaviour" |
| Flix | Typed source | Regions and `Read[r]`/`Write[r]` erased to `IO` and `Global` by the monomorphiser; regions exist only for type checking |
| Terra | Each generated fragment's types | Generators unchecked; C semantics and LLVM trusted |
| Today (TS) | Our Rust copy of effect | "Every proof assumed effect behaves as our copy says" ([§1.4](../design.md#14-crossing-between-real-code-and-the-engine)) |

Rattle's top-level claim for a verified compiler (real):

```rattle
pub fn compile(expr: Expr) -> Vec<u8>
    ensures { Prints result (twin.interpret expr) }
{
    link(&evaluate(expr))
}
```

CertiRocq states its end-to-end theorem in the same shape as CompCert's trace theorem: a compiled program "terminates with exit code 0 after printing exactly `print_value p v` … or runs out of memory", with `getchar`/`putchar` and the garbage collector specified as external calls ([Rocq effects §6](../languages/rocq/effects.md#compcert-effects-as-traces)). The F* team's own summary of the trade-off: "The academic community has also focused more on foundational results that minimize the trusted computing base, whereas our focus was more pragmatic and focused on automation at scale with transpilers & SMT solvers."

### 3.14 Permissions: checked statically vs enforced at run time

§3.6 lists IAM inference as a candidate for "untrusted search, proved check", and §3.7 floats deciding "policy covers row" by reflection. Wing is the one input that infers least-privilege policy from code, so it shows which parts of that job a compiler checked in practice and which it left to tests. Details: [Wing phases §3, §6, §8, §11.2](../languages/wing/phases.md#112-what-wing-checks-statically-that-alchemy-cannot), [effects §6](../languages/wing/effects.md#6-permissions-as-an-inferred-effect).

What the type checker rejects (real errors):

```wing
util.sleep(1s);                       // top level → Cannot call into inflight phase while preflight
inflight () => { new cloud.Bucket(); } // → Cannot create preflight class "Bucket" in inflight phase
inflight test() { this.r.myPreflight(); } // → Cannot call into preflight phase while inflight
let var xvar = ""; inflight () => { xvar = "hi"; } // → Variable cannot be reassigned from inflight
```

What the lift analysis produces, and what turns it into policy:

```js
// generated (real): the closure calls put on bucket, so that is all the host is granted
get _liftMap() { return ({ "handle": [ [bucket, ["put"]] ] }); }
```

```ts
// SDK (real, abridged): the operation → IAM table is hand-written per resource per cloud
if (ops.includes(cloud.QueueInflightMethods.PUSH)) {
  policies.push({ actions: ["sqs:SendMessage"], resources: [arn] });
}
```

| Property | How Wing establishes it | Strength |
| --- | --- | --- |
| No infrastructure created at runtime | Phase rule in the checker | Static, all programs |
| Deploy-only methods (`addObject`, `setConsumer`) not callable at runtime; runtime methods not callable at deploy time | Phase on every method type | Static |
| Captured state read-only at runtime | `MutArray` viewed as `Array`; reassignment rejected | Static, checker only (nothing frozen at run time) |
| An operation named in `lift {b: [op]}` exists | Checked against the object's inflight members | Static |
| The closure is granted exactly the operations it calls | Syntactic method names at call sites; receiver must be a syntactic preflight reference | Static but partial: a variable, parameter, collection or `if let` is a compile error (#7037, #5636) |
| Calls inside a `lift` block are covered by the listed operations | Not checked: "may result in errors at runtime" | Unchecked |
| Calls through an `inflight interface` | Nothing recorded; compiles, then fails with a permission error (#6673) | Unsound |
| Operation → IAM actions is right (e.g. `put` → `s3:PutObject*`) | Hand-written tables in `onLift`; "Nothing checks it against the SDK calls inside the client" | Trusted |
| Every captured value can cross | Known to the checker for literals and classes; others fail at synthesis | Partly static |
| A missing grant | The simulator's RPC server rejects the call: `Resource "…" does not have permission to perform operation "put" on resource "…"` | Enforcement on exercised paths only |

Mapped onto this document's grades, the phase rules are type-level facts; the `_liftMap` is the output of an untrusted search with no checker; the per-resource tables are unlisted assumptions (in §3.5 terms, axioms no verdict prints); and the simulator turns a missing grant into a failing test, which is `Sampled` evidence, not `Proved`. #6673 was found that way: the program compiled and `wing test` failed.

**Changed with Batch A.** Wing is still the only input that turns inferred operations into cloud IAM policy, but it is no longer the only one that infers a checked access list from code. SPARK generates `Global` from bodies and checks it when written, with modes that read like permissions and abstract state names that hide what a package touches ([SPARK effects](../languages/spark/effects.md#global-data-effects-as-a-checked-list)):

```ada
procedure Cash_Tickets (Tickets : Ticket_Array) with
  Global  => (Output => Account.State),     -- a named resource, write-only
  Depends => (Account.State => Tickets);    -- information flow: what the output depends on
```

A wrong declaration is reported at the call that breaks it ("`G3` is not an input in the Global contract …"), and refined contracts must agree with abstract ones: an abstract `Output` must have all its constituents written. Three more Batch A mechanisms bear on the same job:

| Mechanism | What it establishes statically | Gap for IAM |
| --- | --- | --- |
| SPARK `Global` (`Input`/`Output`/`In_Out`/`Proof_In`) + `Abstract_State` + `Depends` | Exactly which named state a subprogram reads and writes; information flow between inputs and outputs (a secret never reaches a log) | Per global variable, not per cloud resource or action; generated coarsely for code outside the subset (`__HEAP`) |
| Koka effect rows | "A function whose row lacks `net` cannot reach the network", proved for the core calculus ([Koka §3](../languages/koka/verification.md#3-effect-types-as-checked-specifications)) | Built-in labels are coarse; scoped/named effects show how to index a label by a resource instance |
| Effekt capture sets | The capabilities a boxed closure holds, computed with no annotation; `spawn` accepts only `at {io, async, global}` | `io` covers every system call; "Effekt shows the type machinery, not the policy derivation" ([Effekt effects §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)) |
| Move module authority + frame specs for function parameters | Only the declaring module can create, destroy or store its types; a closure passed where `reads_of<f> Config` is not declared is a compile error | Authorization still has to be stated: of the Sui losses Certora lists, "Move checks each argument's type, not how two arguments relate" ([Move incidents](../languages/move/verification.md#what-verification-did-and-did-not-catch)) |
| Verus `tracked` permissions | A linear ghost token that the borrow checker moves and consumes ([Rust Q2](../languages/rust/verification.md#questions-raised) asks whether an IAM grant is the same kind of token) | Ghost only: nothing reaches the deployed policy |

**Changed with Cedar.** Wing and Batch A supply the *inference* half of least privilege (which operations does this code perform?). Cedar supplies the *checking* half: a policy language whose analysis is decidable, with the encoding proved sound and complete, and an account of how AWS reasons about IAM itself. Details: [Cedar verification §6–9](../languages/cedar/verification.md#6-cedar-analysis-the-symbolic-compiler), [aws-iam](../languages/cedar/aws-iam.md), [policies-as-types](../languages/cedar/policies-as-types.md).

Cedar's authorization theorems are the properties a deploy tool needs from a policy set: forbid overrides permit, default deny, order and duplicate independence, and monotonicity (adding a `permit` never removes access, adding a `forbid` never adds it). (real, `Cedar/Thm/Authorization.lean`)

```lean
theorem default_deny (request : Request) (entities : Entities) (policies : Policies) :
  ¬ IsExplicitlyPermitted request entities policies →
  (isAuthorized request entities policies).decision = .deny

theorem unchanged_deny_when_add_forbid (request : Request) (entities: Entities) (policies: Policies) (policy₂: Policy) :
  policy₂.effect = .forbid →
  (isAuthorized request entities policies).decision = .deny →
  (isAuthorized request entities (policy₂ :: policies)).decision = .deny
```

Its analysis answers containment between policy sets, per (principal type, action, resource type) environment, with a concrete counterexample when the answer is no. (real, `Cedar/SymCC.lean`, abridged)

```lean
/-- Returns `none` iff the authorization decision of `ps₁` implies that of `ps₂` for
every well-formed input in `εnv`. … Otherwise returns an input `some env` that is allowed by `ps₁` but denied by `ps₂`. -/
def implies? (ps₁ ps₂ : Policies) (εnv : SymEnv) : SolverM (Option Env)
```

Decidability was bought by design ([Cedar §7](../languages/cedar/verification.md#7-what-the-language-gave-up-for-decidability)): no loops, recursion or user functions, so every expression has a finite "footprint" of entities and hierarchy axioms can be emitted as ground facts instead of quantifiers ("the quantifiers make the encoding undecidable, causing timeouts or unknown results"); 64-bit integers as bit vectors with overflow predicates; strings with `like` and `*` only (regular membership, no word equations); and RFC 21's set quantifiers were rejected because "even the revised version is not analyzable". `compile_well_typed` proves that every validated policy compiles, so the analysis never answers "unknown".

AWS IAM sits on the other side of that line ([aws-iam §4–7](../languages/cedar/aws-iam.md#4-zelkova-smt-reasoning-over-iam)):

| | What it establishes about IAM | Bound | Gap for a language |
| --- | --- | --- | --- |
| Zelkova (SMT over IAM JSON) | "Less-or-equally permissive" between two policies; "sound" per its paper | PSPACE-complete because of `*` and `?`; may answer "unknown" | Encodes the policy, not the code that needs it |
| Access Analyzer custom checks | `CheckNoNewAccess` (the new policy grants nothing the old did not), `CheckAccessNotGranted`, `CheckNoPublicAccess` | `PASS` is sound; `FAIL` means "might allow"; charged per check | A real "no widening" gate with AWS's own semantics |
| Access Analyzer policy generation | A template from 90 days of CloudTrail | Under-approximates: no data events, never `iam:PassRole`; "Do not use policy generation for auditing purposes" | Needs a deployed, over-permissioned workload first |
| Service Authorization Reference (JSON) | Operation → authorized actions (one SDK operation can need six), ARN formats, condition keys | "not supported for all services"; excludes Forward Access Session dependencies | The data a derived operation → action table would need (option D) |
| IAM Policy Autopilot (2025) | Static SDK-call analysis → actions with provenance; "about 60% fewer permissions than an expert developer-authored set" | Over-approximates actions; resources become `*`; FAS maps "compiled manually by experts" | The closest tool to Wing-style inference, without types |

The policies-as-types page states least privilege as two containments ([policies-as-types §5](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment)):

```
Need(P)  ⊆  Grant                         -- sufficiency: the program never gets AccessDenied
Grant    ⊆  ⌈Need(P)⌉_Expressible          -- least: no more than the smallest expressible cover
```

Its analysis: the upper bound is "easy by construction" if the policy is generated as the least expressible cover of a type-level request set and the generator is verified or its output checked by an SMT query; the lower bound is hard because types over-approximate what code does, because the operation → action table can omit actions with no type error, and because SCPs, resource policies and boundaries also decide. So the precise guarantee a language could state is "the derived policy is the least policy, in the target's pattern language, covering every request the types permit, assuming the operation → action table". Checking it maps onto Cedar's queries (sketch, from the page):

```
implies?(RowAsPolicy(handler), Generated(handler))      -- sufficiency: expect none
implies?(Generated(handler), Cover(RowAsPolicy(handler)))  -- leastness: expect none
implies?(Generated_v2(handler), Generated_v1(handler))  -- deploy gate: a counterexample is the new access
```

The page's table of approximations ([§8](../languages/cedar/policies-as-types.md#8-how-existing-systems-approximate-this)) finds that Wing, Alchemy bindings, Blood's package capabilities, Unison Cloud's deploy row, Autopilot and Access Analyzer each hold one or two of three properties (inferred, survives abstraction, resource-scoped) and none holds all three with a check (analysis on that page).

**Changed with Batch C.** Three languages add mechanisms Wing, Batch A and Cedar did not have: effect signatures *enforced* as a permission boundary per dependency (Flix), a policy checked *against code* rather than against another policy (Ur/Web), and policy containment as a partial order that may answer "no" wrongly but never "yes" wrongly (CUE).

*Flix: effects as an enforced permission boundary.* An effect type is only a permission if nothing can act outside it. Flix closes the escape hatches per dependency: each builds in a security context, and "a package that cannot reach Java, and cannot cast its way around the type system, can only do what its types and effects say it does" ([Flix effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)). **(real, book `trusting-dependencies.md`)**

| Security Context | Java Interop | Unchecked Casts | The `IO` Effect |
| --- | --- | --- | --- |
| `paranoid` | Forbidden | Forbidden | Forbidden |
| `plain` (default) | Forbidden | Forbidden | Allowed |
| `unrestricted` | Allowed | Allowed | Allowed |

On top of that, `eff-lock` hashes every public function's type-and-effect signature of every dependency, and `eff-check` fails the build when one changes. **(real, book `locking-effects.md`, abridged)**

```
            ~~ Signatures have changed! ~~
These declarations are not the ones that were locked. A dependency may now
be able to do things it could not do when you locked it.
  github:flix/museum-giftshop:
    Giftshop.buyGift
      def buyGift(): Unit \ IO
```

The Flix pages draw the IAM comparison themselves: "the effect set is the permission set, the security context decides whether the type can be trusted, and the lock file is a reviewed policy that a widened permission breaks"; and they name the gap: "What is missing for IAM is resource granularity: `FileRead` does not say which files", since the allow-list middleware that does (`withAllowList`, `withChroot`) is a run-time check outside the type. The file-system effects form a hierarchy (`FileSystem` → `FileRead`, `FileWrite`, `FileStat` → `FileTest`, …) whose leaves are "run into" parents by hand-written handlers, the same structure as `s3:GetObject` under `s3:*` with the mapping in code. The OOPSLA 2026 paper reportedly finds 48 of 51 corpus attacks preventable; the Flix page marks that number unverified. Effect locks are experimental.

*Ur/Web: the checked direction.* Wing and design.md §11.2 *infer* a policy from code. UrFlow does the inverse: the programmer writes policies as SQL queries over the application's tables, and a static checker proves every path of the program stays within them, "requiring no program annotations (beyond the policies themselves) and adding no run-time overhead" ([Ur/Web §4](../languages/urweb/verification.md#4-urflow-static-checking-of-sql-policies)). **(real, OSDI'10 §2)**

```ur
policy sendClient (SELECT *
                   FROM secret, user
                   WHERE secret.User = user.Id
                     AND known(user.Pass))
```

A leak is reported as what the user learns and the path's hypotheses (`User learns: r.Secret.Data … x1.User = 17`). The Ur/Web page's own verdict: "UrFlow is the closest prior work in this set to checking 'may this code touch this resource' statically against a declarative policy, with no program annotations"; its overview asks whether the checked direction complements inference as "a declared upper bound the inferred policy must stay inside" ([Ur/Web Q8](../languages/urweb/assessment.md#questions-it-raises)). Limits: a SQL fragment only, implicit flows through `WHERE` untracked, path explosion, and the checker is an undocumented flag that "lives on" as `src/iflow.sml` with no later publication.

*CUE: containment as an order that may say "no" wrongly.* CUE's subsumption answers "is A at least as strict as B?" for schemas and policies alike ([CUE §2](../languages/cue/verification.md#2-subsumption-is-it-at-least-as-strict)). Against Cedar's `implies?` it is the undecided version: Cedar cuts the language until containment is decidable and proves the encoding complete; CUE keeps regexes, cross-field constraints and validators and lets the check report false negatives (`inexact bool // If true, the result could be a false negative.`), so "policy containment over string patterns is mostly 'unknown'". The CUE page's reading of the code is that a "yes" must be correct, since `cue trim` deletes fields on its strength. Its question 1 is the IAM version: phrase least privilege as subsumption ("the inferred policy is an instance of the declared one") with resources and actions restricted to fragments where subsumption is decidable (literals, prefixes, finite unions), which is policies-as-types option N reached from the other side (analysis). The functions proposal adds a rule that matters for evolving resource APIs: "inputs may widen, outputs may narrow", two subsumption checks "in opposite directions".

Two more Batch C mechanisms belong here. Links' `wild` effect says code *cannot* run in the database, so a target (SQL) accepts only rows it can serve; its overview asks whether the same check works for Lambda, Workers and browsers, "and is it the same mechanism as IAM inference?" ([Links Q1](../languages/links/assessment.md#questions-it-raises)). Flix's first-class Datalog gives a typed, stratification-checked evaluator for IAM-shaped rules (`Allowed(p, a, res) :- Can(p, a, res), not Deny(p, a, res).`), but "the answer is computed, not proved", and string patterns such as `s3:Get*` are beyond it ([Flix datalog §12](../languages/flix/datalog.md#12-relevance-to-infrastructure-and-policy)).

**Options**

| Option | Seen in | Gap it leaves |
| --- | --- | --- |
| A. Infer operations from call-site syntax | Wing | Lost through any indirection; needs an escape hatch the checker does not follow |
| B. Declare operations by acquiring a capability | Alchemy today ([Wing phases §11.1](../languages/wing/phases.md#111-mechanism-by-mechanism)) | An unused capability is still granted; nothing checks the declared action list |
| C. Operations in types (effect rows), policy computed from the row | design.md §11.2; Wing page's suggested combination; Koka rows (labels), Effekt capture sets (instances), Flix effect sets (enforced per dependency, Batch C) | Row polymorphism; the operation → policy mapping still has to be trusted or derived |
| D. Derive the operation → policy table from SDK metadata instead of writing it | Wing overview question 2; IAM Policy Autopilot does it from the Service Authorization Reference (Cedar [aws-iam §6–7](../languages/cedar/aws-iam.md#6-the-service-authorization-reference-as-data)) | Needs metadata per operation; AWS's own data omits some services and Forward Access Sessions, so hand-filled entries need an "assumed" marker |
| E. Enforce the derived policy in a local emulator | Wing `sim` | Only exercised paths; emulator and cloud semantics can diverge |
| F. Check "policy covers row" by evaluation with one soundness lemma | §3.7 (Lean/AnTT reflection) | No input has built it for IAM (still true after all 42; Cedar decides containment for its own policies by SMT through a proved encoding, CUE by a best-effort subsumption, neither by kernel evaluation) |
| G. A generated-or-declared access list with modes and abstract resource names, checked against bodies, refined per module (added with SPARK) | SPARK `Global`, `Abstract_State`, `Refined_Global` | Variables, not cloud actions; the mapping to IAM actions is still needed (D) |
| H. Information-flow contracts beside access lists (added with SPARK) | SPARK `Depends` | Flow analysis has no values, so false alarms |
| I. Capabilities as linear ghost tokens consumed by the operations that need them (added with Rust) | Verus `tracked` `PointsTo`, Creusot `Perm`, ATS views | Turns a permission into a proof obligation; nothing yet connects such a token to a deployed policy |
| J. A ladder of IAM assurance (rows inferred and checked → accesses proved within declared ARNs → least privilege proved), on the SPARK pattern | [SPARK levels Q2](../languages/spark/levels.md#questions-it-raises) | A question, not an implemented design |
| K. Containment queries both ways (sufficiency and leastness) in a decidable fragment, with sound and complete encodings (added with Cedar) | Cedar SymCC `implies?`; [policies-as-types §6](../languages/cedar/policies-as-types.md#6-options-for-checking-containment) option C | Rows and refinements must stay inside prefix, equality, range and mask constraints; IAM's `?` and multiple `*` are outside |
| L. A "no widening" deploy gate against the previous deploy's policy (added with Cedar) | Access Analyzer `CheckNoNewAccess`; Cedar `implies?(new, old)` | Paid per check and a network call (AWS); `FAIL` may be spurious |
| M. Compile each closure's row to a policy *template* at compile time and link resource ARNs at deploy (added with Cedar) | Cedar templates (slot types validated before linking); [policies-as-types §3](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time) | Needs resource identity as a deploy-stage value or a phantom index |
| N. Emit only literal ARNs and single trailing `*` so the generator's own output stays in a decidable fragment (analysis on the policies-as-types page) | — | Fewer patterns than IAM allows |
| O. Model IAM evaluation itself in the prover (as Cedar models `isAuthorized`) (added with Cedar) | [aws-iam §11](../languages/cedar/aws-iam.md#11-options-this-suggests); AWS's "Modeling the AWS Authorization Engine" (FMCAD, abstract only) | Five policy kinds and principal-type special cases; the semantics is AWS's, not published formally |
| P. Judge every new language feature by three questions: can it be modelled in the prover, does the validator stay sound, does the SMT encoding stay decidable (added with Cedar) | Cedar's RFC practice | Users lose expressiveness (set quantifiers, string operations, time zones) |
| Q. Close the escape hatches per component, so its effect type *is* its permission set (added with Flix) | Flix security contexts (`paranoid`, `plain`, `unrestricted`) | Holds only for code that cannot reach the host; handlers doing I/O live in a separate `unrestricted` package |
| R. A committed lock of each component's effect signature, failing CI when it widens: the deploy-time IAM diff on the same pattern (added with Flix) | Flix `effects.lock` / `eff-check` (experimental); the Flix overview's question 1 | Effects are not resource-scoped (`FileRead`, not which file) |
| S. A hierarchy of operation effects with explicit handlers mapping leaves into parents (added with Flix) | Flix `FileSystem` → `FileRead`, `FileTest`, … | The mapping is hand-written; no subtyping between levels |
| T. Declared policies as an upper bound, with a static checker proving the code stays inside them (added with Ur/Web) | UrFlow (`-iflow`, undocumented) | A query fragment; no implicit flows; policy errors authorise too much silently |
| U. Containment as a best-effort order that may answer "no" wrongly, never "yes" wrongly (added with CUE) | CUE `Value.Subsume` | Users see "not compatible" for compatible changes; regex inclusion not computed |
| V. Opposite-direction compatibility for evolving operations: inputs may widen, outputs may narrow (added with CUE) | CUE functions proposal (experimental, "not yet a complete implementation") | Two checks; naming and position rules |
| W. Translatability to a target as an effect: a target accepts only code whose row it can serve (added with Links) | Links `wild` (SQL) | `wild` is coarse (all I/O and recursion) |

### 3.15 Aliasing, ownership and the heap model

Added with Batch A; no earlier input had a mechanism here, because Lean, AnTT, Bend and our verifier reason about immutable values. The batch's shared claim is that a discipline preventing aliased mutation lets a prover drop the heap. The Verus guide (real, [Rust §1](../languages/rust/verification.md#1-why-ownership-helps-a-prover)):

> "the remaining reasoning can ignore most memory and aliasing issues, and treat the Rust code as if it were code written in a purely functional language, which makes verification easier."

Move's prover paper says the same of its reference rules ("permit the *elimination of references* from a Move program, eliminating need to reason about aliasing"), and SPARK's pointer support uses ownership to "avoid modeling the heap completely". §2.4 shows the encodings side by side; this table says what each costs.

| Language / tool | Aliasing rule | How `&mut` (or a pointer) reaches the prover | What the prover no longer sees | What the rule forbids |
| --- | --- | --- | --- | --- |
| Rust (Verus, Creusot) | Shared xor mutable | (current, final) prophecy pair; borrow id added after a soundness bug | Heap, frame conditions for safe code | Cyclic and shared mutable data without `unsafe`, `Rc`/`RefCell` or indices |
| Rust (Aeneas) | Same | Forward function + backward function that rebuilds the owner | Everything: proofs are about pure Lean functions | `unsafe`, concurrency, nested-loop `return`, generic instantiation with `&mut` (today) |
| Rust (Prusti) | Same | `old(...)` and pledges (`after_expiry`) over Viper permissions | — | `unsafe` largely unsupported |
| Move | References never stored or returned from storage; values are trees; storage is a map `(address, type) → value` | References eliminated (read-update-write); since 2026 a `$Mutation(v, f)` prophecy by default | Heap and aliasing; memory is one SMT array per monomorphized type | Pointers, cycles, references inside data |
| SPARK | Rust-style move / borrow / observe for access types | Pointer = "null, or a value"; `At_End_Borrow` ghost function read as a prophecy | Addresses; equality on pointers rejected unless one side is `null` | Cycles, DAGs, conditional choice of what to borrow, traversals needing a stack (the SPARKlib pointer library is the explicit-memory escape) |
| Hylo | Mutable value semantics: no stored references, conventions `let`/`inout`/`sink`/`set` | `inout` = value in, value out; projections are lenses | Frame conditions ("nothing else can be affected") | Graphs except as indices or unsafe code; no verifier exists |
| ATS | Linear views (`T @ L`) threaded as proofs | Separation logic expressed as linear types, checked by the typechecker | — (the programmer manipulates the views) | Nothing, but every pointer function threads proofs; libraries fall back to casts |
| Koka | Purity; uniqueness observed at run time (Perceus) | No `&mut`: functional code, executed in place when unique (FBIP) | Mutation entirely | `ref` cycles leak; in-place claims (`fip`) conditional on uniqueness |
| Dafny (added with Batch B) | None: any number of references may alias | Heap as a map; `modifies`/`reads` frames, often computed from ghost `Repr` sets (dynamic frames) | Nothing: non-aliasing is proved (`this !in next.Repr`, `Repr !! other.Repr`) | Nothing; the cost is in proofs ("for every call, the solver must reason about which objects are in which sets") |
| F* Low* | None: pointers alias freely | `modifies s h1 h2`, `live`, `loc_disjoint` as SMT-patterned predicates over a region "hyper-stack" | Nothing | Nothing; "a doubly-linked-list library took one team member more than six months" |
| F* Pulse | Ownership as separation-logic resources: `pts_to r #p v` with fractional permissions | Symbolic execution with many small SMT queries; frames inferred | The rest of the heap, by framing | Nothing in the types ("Linearity lives in `slprop` resources, not in types"); a permission is a proof obligation |
| Rocq Iris, VST | Ownership in the logic: `l ↦ v`, `∗`, invariants, ghost state | Weakest preconditions in an embedded language (`heap_lang`, CompCert C) | The rest of the heap, by the frame rule | Nothing in the program language; proofs are long and need experts |
| Liquid Haskell, Idris 2, Agda | Purity (Idris 2 adds quantity-1 linearity, not used as a heap model) | No mutation in the logic | Mutation entirely | Mutation, except through monads or linear resources |

The batch also records the cost of getting the encoding wrong. Creusot's (current, prophecy) pair was unsound once borrows could be stored in ghost snapshots and needed a borrow id ([Rust §7](../languages/rust/verification.md#prophecies-and-why-they-need-ids)); Move's prophecy model "has not been systematically audited", and its Verex Lean backend has an open soundness issue around a closure that writes memory through a frame-less parameter. RustHornBelt proves the prophecy encoding sound for Rust's calculus, not for either tool's implementation.

Koka contributes the converse evidence: when the source language is pure, an imperative algorithm can be proved equal to the functional one once (in Coq/Iris over a C-like embedded language), and "this proof would not be possible without constructor contexts" ([Koka §5](../languages/koka/verification.md#5-mechanised-proofs-in-the-papers)). Hylo's papers state that every MVS update "is a functional update in disguise" ([Hylo](../languages/hylo/verification.md#what-mvs-gives-a-verifier)).

**Changed with Batch B.** Batch B supplies the alternatives Batch A's ownership languages avoided, with their measured costs. Dynamic frames (Dafny, F*'s Low*) keep arbitrary aliasing and pay in proof effort and solver load; Mariposa's VeriBetrKV comparison found the version with linear types faster but "only slightly more stable" than the one with dynamic frames (30% shorter verification time overall). Separation logic as a library (Iris, VST) is expressive enough to prove RustBelt and a concurrent spin lock, and sits beside the type system rather than in it. F* moved from Low*'s `modifies` proofs to Pulse's ownership resources, and the Everest retrospective adds in hindsight that "F★ should have retained support for affine types, allowing it to more easily verify Rust-style code today" ([F* type-system §12](../languages/fstar/type-system.md#12-unions-literals-linearity-what-f-does-not-have)). Pulse's checker also attacks instability structurally: "the proof of a prefix of a procedure body, once completed, cannot be affected by the suffix".

Batch C adds no heap model for a prover. Its relevant fact is about effects rather than proofs: Flix's regions type local mutation (`Read[r]`, `Write[r]`) so a function that sorts in place stays pure, the `runST` guarantee in the effect algebra, and the regions are erased before code generation ([Flix effects §9](../languages/flix/effects.md#9-regions-and-heap-effects)). Its purity reflection deliberately treats every effect as unreorderable because finer read/write effects need alias information to be reordered safely (ECOOP 2023 §3.6, as summarised on the Flix page).

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. Pure values only; in-place execution by uniqueness (FBIP) | Koka, Lean | No `&mut` to specify; in-place behaviour is a run-time or warning-level property |
| B. Unstorable references, values as trees; prover eliminates references | Move, Hylo (no prover) | No borrowed views inside data; parent pointers become ids |
| C. Borrows with a prophecy encoding (SMT keeps proofs next to code) | Verus, Creusot, SPARK `At_End_Borrow`, Move 2026 | Delicate soundness (two fixes); look-ahead values in specs |
| D. Translate borrows to pure functions with backward functions (one kernel) | Aeneas | Safe subset today; proofs in a separate prover |
| E. Separation logic as linear proof values the programmer threads | ATS, Verus `tracked`, Creusot `Perm` | Annotation burden; libraries avoid it with casts (ATS) |
| F. Arbitrary aliasing with dynamic frames proved by SMT (added with Batch B) | Dafny, F* Low* | Frame reasoning dominates proof effort and solver time; pointer-rich structures take months |
| G. Separation logic in the specification language with inferred frames, ownership not in the types (added with F*) | F* Pulse, Rocq Iris and VST (with an interactive proof mode instead of SMT) | Permissions are proof obligations rather than type errors; a second language (Pulse) or an embedded one (`heap_lang`) |

[Rust Q1](../languages/rust/verification.md#questions-raised) frames the choice between C and D: "The first keeps one kernel; the second keeps proofs next to code" (in the page's numbering, Aeneas first, prophecies second).

### 3.16 Assurance levels: breadth of properties vs strength of evidence

Added with SPARK. Every earlier verdict device in this document grades *how strongly* one property is established (`Proved` / `Checked` / `Sampled` / `Unknown`). SPARK grades *which properties* a unit has established, on a five-rung ladder where each rung includes the previous ones ([levels](../languages/spark/levels.md)):

```text
1. SPARK stone    - valid SPARK
2. SPARK bronze   - initialization and correct data flow
3. SPARK silver   - absence of run-time errors (AoRTE)
4. SPARK gold     - proof of key integrity properties
5. SPARK platinum - full functional proof of requirements
```

| Rung | Tool mode | User writes | Reported cost (vendor reports, small units, expert present) |
| --- | --- | --- | --- |
| Stone | `--mode=check_all` | `SPARK_Mode` markers; rewrites of pointer-heavy code | "large, but shallow, rewrites" |
| Bronze | `--mode=flow` | Optionally `Global`/`Depends`; justifications | Analysis "up to an hour on large programs" |
| Silver | `--mode=all` | Preconditions mirroring defensive checks, precise types, loop invariants | Half a day to one day on Thales pilots |
| Gold | `--mode=all` | Predicates, invariants, `Post`, ghost models | Two to four days on the same pilots |
| Platinum | `--mode=all` | Complete contracts, ghost models, lemmas | 6–14 lines of spec per executable line (student thesis); "not recommended during initial adoption" |

Silver and gold "use the same switches"; the difference is the objectives. The SPARK page maps the two axes onto each other and finds them orthogonal: bronze properties are always proved by flow analysis, silver and gold can be proved, executed under `-gnata` (`Sampled`), or left unproved or justified ([levels](../languages/spark/levels.md#relation-to-verdict-grades)). Assertion levels (SPARK 26) let each rung's ghost code be switched separately: `pragma Assertion_Level (Platinum, Depends => [Gold, Static]);`.

The ladder's stated weakness is that it is a convention: "the level is not declared in code; nothing stops a 'gold' unit from silently losing a contract". Two questions on the SPARK page bear directly on the reader's goals: should a module declare its level and fail the build on regression, and is there an IAM ladder (§3.14 option J)?

Batch B adds no named ladder, but three of its defaults are breadth choices (analysis). Idris 2 checks coverage by default and termination only on request, so a "proof" without `total` may be bogus; Liquid Haskell turns termination checking on by default because refinements are unsound without it under laziness; and P checks a fixed set of built-in properties for every test (no unhandled event, no deadlock, local assertions, monitors) before any user property. TLA+ practice supplies the observed ladder engineers actually climb: safety invariants on small fixed instances first, liveness rarely, proofs "rarely" ([TLA+ practice](../languages/tla/practice.md#what-engineers-specify)).

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. Strength grades per property only | Ship, Blood, ours ([§3](../design.md#3-principles)) | No statement of which property classes a module has covered |
| B. A named ladder of property classes, each with a tool mode and a report row | SPARK | The checker must be stratified (legality, flow, proof) and classify every check |
| C. B with the level declared per module and enforced in CI (analysis, from [SPARK levels](../languages/spark/levels.md#what-to-leave-options)) | No input | A second configuration axis |
| D. "No crash" as a named default target below functional correctness | SPARK silver (AoRTE); [SPARK Q1](../languages/spark/verification.md#questions-it-raises) proposes "every refinement obligation discharged and every function total" for a functional language | Requires precise types and loop invariants; nonlinear arithmetic and floats stay hard for SMT |

### 3.17 Checked claims without a prover: built-in properties and annotations

Added with Batch A. Six of the ten Batch A languages prove nothing about user programs beyond typing, yet each checks a property that a verdict could record. Swift's compiler is the clearest list ([Swift §1](../languages/swift/verification.md#1-what-the-compiler-proves)):

| Property | Language | How it is checked | Strength |
| --- | --- | --- | --- |
| No undefined behaviour in safe code | Rust | Borrow checker, given every `unsafe` block it depends on is sound | Static, conditional on unsafe code |
| Definite initialization, exclusivity, move and lifetime checks, data-race freedom | Swift | Dataflow over SIL; some exclusivity dynamically | Static, not extensible |
| Initialization and data flow | SPARK bronze | Flow analysis | Static |
| Termination without exceptions or state (`total`) | Koka | Effect inference + syntactic termination checker; proved for the calculus (MSFP 2014, Theorems 2–4) | Static; the runtime uses `pretend-decreasing` |
| Every operation handled; no capability used outside its scope ("never results in an undelimited label") | Effekt | Capture checking; System C progress and preservation in Coq | Static; open hole #1176 |
| No allocation, constant stack (`fip`), at most n allocations (`fip(n)`), only deallocation (`fbip`), tail-recursive modulo context (`tail`) | Koka | `CheckFBIP` during type checking | **Warnings**; conditional on unique arguments at run time |
| No heap allocation after optimization | OxCaml `[@zero_alloc]` | Compiler check | Optimization-dependent; indirect calls count as allocating |
| No allocation, no locks | Swift `@_noAllocation`, `@_noLocks` | SIL performance diagnostics | Underscored, unofficial |
| Stack values never outlive their region; data-race freedom | OxCaml modes | Mode inference; DRF calculus mechanized in Rocq/Iris | Static, with a documented hole |
| Local reasoning: a function affects exactly what its signature says | Hylo | Conventions + borrow checker as abstract interpreter | Static; Swiftlet proof covers a smaller calculus |
| Resource safety (no copy or discard without the ability), checked on bytecode | Move | Source compiler and on-chain bytecode verifier | Static, twice |
| Must-call destruction (linear structs) | Vale (Higher RAII), Move (no `drop`), Hylo (no `Deinitializable`) | Type checker | Static |
| Free theorems from polymorphism; references cannot escape `runST` (added with Batch B) | Haskell | Parametricity; rank-2 types | Static, weakened by ⊥ and `seq` |
| No fusion failure, no intermediate list survived | Haskell `inspection-testing` | Plugin over GHC Core | Compile error when the claim fails |
| Covering pattern matches; total functions (on request) | Idris 2 (`covering` default), Agda, Liquid Haskell (`error` has precondition `false`) | Coverage and termination checkers | Static; Idris 2's docs: "Do not rely on it for your proofs yet!" |
| Every message handled in every state; no deadlock | P built-in obligations | Checked per test case (PChecker, PEx); proved by PVerifier | Within the explored schedules, or for all configurations |
| No module uses a known-unsafe feature | Agda `--safe` | Flag checking, coinfective across imports | Static, per module |
| Typed code never sees an ill-typed value | Typed Racket (Deep: "complete monitoring") | Contracts at every typed/untyped boundary | Run-time checks; proved for the calculus (PLDI 2022) |
| Every validated policy evaluates without type errors | Cedar `validation_is_sound` | Lean proof about the model | Proved, with residual errors (overflow, missing entities) handled by `neverErrors?` |
| No SQL, HTML or JS injection; no dead intra-application links; forms match handlers; queries match the schema; GET handlers have no side effects; CSRF signatures on cookie-reading effectful handlers (added with Batch C) | Ur/Web | Abstract types for every emitted syntax; a reachability analysis (`Effectize`); compiler-inserted signatures | By construction unless the FFI (declared in `.urp`), `noXsrfProtection` or `safeGet` is used; HTML validity is coarse (`<ul><div/></ul>` passes) |
| A tame query of flat relation type becomes exactly one SQL query | Links | A normalisation theorem (Cheney, Lindley, Wadler 2013) | Static; `unsafe sig` can type a recursive function as tame |
| Effect safety (a forbidden effect never occurs); exhaustive matches; structural termination (`@Terminates`); self-calls in tail position (`@Tailrec`); no unused variables, shadowing or discarded pure results; every Datalog value stratified | Flix | Effect inference, a structural-recursion check, a whole-program stratification analysis | Errors, never warnings; termination conditional on closure arguments; stratification over-approximates |
| Non-exhaustive matches are visible in the type | PureScript `Partial` | Coverage checking | Static; divergence untracked |
| A function call that fails for every possible input is reported | Elixir | Gradual set-theoretic inference | Warnings, only when failure is certain |
| No scope extrusion in generated code | Terra | Scope check of each fragment when it is built | Static per generated fragment |
| A runtime closure contains only what the build references | Nix | Reference scanning; `allowedReferences = []` | Conservative; fails on hidden pointers |

[Koka Q1](../languages/koka/verification.md#11-questions-it-raises) asks whether a `fip` claim should be a first-class verdict ("proved, conditional on uniqueness at call sites") alongside functional laws. The table suggests a general version (analysis): a verdict report could list built-in properties (totality, allocation bounds, race freedom, resource safety) per definition with the same grades as laws, rather than leaving them as silent compiler facts or ignorable warnings.

**Changed with Batch C.** Batch C is mostly evidence for this section, from two directions. Ur/Web shows how far guarantees *by construction* reach with no proofs at all: whole vulnerability classes disappear because HTML, SQL, URLs and CSS are abstract types, and the whole warranty can be audited "solely by inspecting .urp files" for FFI use. Its manual states the limit: "Ur/Web doesn't guarantee 'any code that compiles is secure'", because authorization is not in the types ([Ur/Web §1](../languages/urweb/verification.md#1-what-the-types-guarantee-by-construction)). Flix shows the opposite discipline for narrow checks: under principle 13, "No Warnings, Only Errors", each check blocks the build, which answers Koka's question ("a guarantee that can be ignored") the other way. Its useless-expression check depends on the effect system ("it only knows an expression is useless because it knows it is pure"), and its termination check is conditional ("`@Terminates` guarantees that `map` terminates _assuming_ its function argument `f` also terminates") and unlocks nothing else ([Flix verification](../languages/flix/verification.md#termination-checking)). Its stratification check is a type-system-assisted whole-program analysis that rejects some programs that would be stratified at run time.

Ur/Web also adds the reverse failure: a **well-typed program that fails later in the optimiser**. Its no-GC server target eliminates closures and polymorphism after type checking, and "not all type-correct programs can be compiled successfully" ("Anonymous function remains at code generation"); the POPL'15 users ranked this second only to sidedness errors. The Ur/Web page asks whether "no closure survives to run time" could be a checked property in signatures instead ([Ur/Web Q5](../languages/urweb/assessment.md#questions-it-raises)). Julia's `TrimVerifier` is a milder version of the same idea: a check, required for `--trim`, that every reachable call resolves statically.

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. Effect rows as the always-on first verification layer | Koka, Effekt | Needs a termination checker; Koka's is weak, so `div` is common |
| B. Resource claims (`fip`, `zero_alloc`) as checked annotations | Koka, OxCaml, Swift | Warning vs error; conditional on run-time uniqueness or optimization |
| C. Built-in safety as fixed dataflow checks with a grep-able unsafe boundary | Swift (`unsafe expr`), Rust (`unsafe {}`) | Not extensible; nothing proves the unsafe code |
| D. Prove the calculus once, early, and keep a typed core checked after every pass | Effekt (System C in Coq; Core checker behind a debug flag) | The mechanized calculus drifts from the implementation |
| E. Cost properties of generated code as checked claims (added with Haskell) | `inspection-testing` | Claims are about one compiler's optimiser; they break when it changes |
| F. Security properties as type-level facts of the standard library: an abstract type for every syntax the program emits (added with Ur/Web) | Ur/Web | Every new target syntax needs a typed encoding; authorization stays outside |
| G. Every narrow check is an error, none a warning (added with Flix) | Flix principle 13 | Each check must be precise enough to block a build (stratification over-approximates and does reject) |
| H. Target restrictions (no surviving closure, no GC) as checked properties in signatures rather than late compiler failures (added with Ur/Web, as a question) | [Ur/Web Q5](../languages/urweb/assessment.md#questions-it-raises); Julia `TrimVerifier` checks reachability only | A mode or effect in signatures |

### 3.18 SMT proof instability, measured and mitigated

Added with Batch B. Batch A named the problem (SPARK's irreproducible timeouts, Move's seed racing); Batch B measures it. **Proof instability** (also *brittleness*) is a proof that stops verifying after a change that should not matter: renaming, reordering declarations, an unrelated edit, a new solver version, a different machine. Dafny's guide states the cause: Z3 searches "using both incomplete heuristics and a degree of randomness".

| Evidence | Finding | Source |
| --- | --- | --- |
| Mariposa (FMCAD 2023) | 17,043 queries from six projects, mutated by shuffling assertions, renaming symbols and reseeding. Under Z3 4.12.1: 2.6% unstable overall, up to 5.0% per project; a Dafny project 5.01% against F*'s DICE* 0.79% and vWasm 0.23%. "All of the Dafny-based projects in our study show more instability in newer Z3 versions"; 40% of regressions between Z3 4.8.5 and 4.8.8 came from one 8-line commit | [Dafny §9](../languages/dafny/verification.md#how-big-the-problem-is), [F* type-system §11](../languages/fstar/type-system.md#how-big-the-problem-is) |
| AWS authorization engine in Dafny (ICSE 2025) | "most code or environment changes broke at least one proof, causing delays in deployment by up to 14 days"; 41 brittle VCs at peak, 4 after refactoring | Dafny §9 |
| The same project's string module | 800 lines (300 proof) → 1,200 lines (1,100 proof), resource count down "by two orders of magnitude on the brittle parts" | Dafny §9 |
| Project Everest (F*) | "Between 2–5% of proofs can be unstable in the various projects"; 0.74% of queries take >1 s and account for 50.51% of SMT time; F* stayed on Z3 4.8.5 from 2019 because upgrades broke proofs; HACL* upgrade "took nearly a year" | F* type-system §11, [F* §5](../languages/fstar/verification.md#5-proof-engineering-and-maintenance-cost) |
| F* anecdotes | A proof with no margin "can be knocked over by a shifted fresh-name counter"; "An isolated module check is not evidence" (0.34 rlimit alone, timeout at 20 in a full build) | F* type-system §11 |
| Meta-F* (ESOP 2019) | A Poly1305 lemma: SMT alone 0.5% of 200 seeds at default rlimit, 24% at 100×; canonicalizing tactic then SMT 100% | [F* §4](../languages/fstar/verification.md#4-meta-f-tactics-when-smt-is-not-enough) |
| Shake (FMCAD 2024) | "irrelevant query context accounts for 78% of the instability" across projects | F* type-system §11 |
| IronFleet, Ironclad | Nonlinear arithmetic "slow and unstable; small code changes often caused unpredictable verification failures"; opacity and fuel were added to Dafny for this | Dafny §9 |
| Cedar | Moved its model from Dafny to Lean: meta-theory "proved less suitable for Dafny's automation", and "highly detailed proofs are better" for "robust performance and minimal maintenance" | [Cedar §1](../languages/cedar/verification.md#from-dafny-to-lean) |
| Liquid Haskell | "no published study of SMT-version brittleness was found"; per-GHC-upgrade breakage is quantified instead | [liquid-haskell §8](../languages/haskell/liquid-haskell.md#8-limits) |

Mitigations seen, grouped by what they do:

| Mitigation | Where | What it costs |
| --- | --- | --- |
| **Hide facts**: `opaque`/`reveal`/`hide *`, opaque blocks, `assert … by`, labelled preconditions, `provides`-only exports | Dafny | Proof text grows (the AWS module tripled); `reveal` lines everywhere |
| **Prune context automatically** (facts not syntactically reachable from the goal) | F* `--ext context_pruning`, on by default, "learnings from Verus" | "a proof that relied on ground terms appearing only in a sibling conjunct may need help" |
| **Smaller queries**: one per goal; Pulse's per-step queries where a proved prefix cannot be broken by the suffix | F* (Aug 2026), Pulse | More queries |
| **Turn theories off**: `--disable-nonlinear-arithmetic`, `smt.arith.nl=false`; build `*` facts from lemma ladders | Dafny `Std.Arithmetic`, F* Vale/Zeta | Hand-written arithmetic lemmas |
| **Control quantifier instantiation**: source-level trigger selection, matching-loop detection, warnings for no trigger | Dafny (Leino and Pit-Claudel, CAV 2016); F* `SMTPat`; Move monomorphization | Users must learn triggers when inference fails |
| **Measure variance and gate on it**: resource counts (deterministic), seed and name mutation, coefficient of variation kept "under 20%, perhaps even as low as 5%", batches that verified under some mutations but not others listed | Dafny `measure-complexity --mutations N`, `--max-resource-deviation`; the AWS team blocked merges on it; F* `--quake N/k` ("succeeded 4/5 times") | N× verification time in CI |
| **Small resource limits** ("Committing a proof with a large resource limit is usually a bad idea"; cut to "2-4x the `used rlimit`") | F*, Dafny `{:rlimit}` | Proofs need restating when they near the limit |
| **Replay recorded unsat cores (hints)**, then **remove them** | F* until Aug 2026 ("instrumental", but repository churn and cores that failed to replay); removal also dropped "a significant Z3 performance penalty" | HACL* still builds on a frozen F* with hints |
| **Move brittle steps to tactics** | F* Meta-F* (AC rewriting, bit-vector conversion, separation-logic framing) | Tactic code to maintain |
| **Unfold definitions by guarded evaluation, not quantified axioms** | Liquid Haskell PLE: "axioms render VC checking undecidable, and in practice automatic axiom instantiation can easily lead to infinite 'matching loops'" | Function bodies enter the logic only through `reflect` |
| **Stay in a decidable fragment and prove the encoding complete** | Cedar: no quantifiers, ground hierarchy facts, bit vectors, regular membership; "no 'unknown'" | The language loses features (set quantifiers, string length and concatenation) |
| **Move to a kernel prover for the parts that need detailed proofs** | Cedar (Dafny → Lean, 2023) | Proofs written by hand or by tactic |
| **Pin the solver** | F* (Z3 4.8.5 for years), Dafny's `-mimicVerificationOf:3.3` for old encodings | Lock-in to one solver's regressions; Mariposa: cvc5 "cannot even parse" Dafny's queries |

What this changes for OQ 4 (analysis). The earlier rows treated SMT trust as a soundness question (record the axiom, or reconstruct). Batch B shows a second cost that recording does not touch: a `Proved` verdict from a solver is a property of (formula, solver version, seed), so it can flip to `Unknown` under an edit that changed nothing the user meant. The Dafny page lists the options directly: "pin solver versions per project, gate on resource variance, or reconstruct proofs into a kernel so a solver upgrade cannot invalidate a proved law". Two inputs avoid the problem by construction rather than mitigation: Cedar by deciding a fragment where SMT is complete, and kernel provers whose `Proved` cannot change once checked (Rocq's `Qed`, Lean's terms).

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. Hiding as a language feature, with callers seeing only contracts by default | Dafny, F* interfaces, AnTT sealing ([§3.8](#38-opacity-vs-automation)) | `reveal` noise |
| B. Variance gates in CI on deterministic resource counts | Dafny `measure-complexity`; AWS | N× CI time |
| C. Small queries and automatic context pruning by default | F*, Pulse | Some proofs need restating |
| D. PLE-style unfolding instead of quantified axioms for user functions | Liquid Haskell | Only reflected functions are unfolded |
| E. A decidable fragment for whole classes of claims (permissions, bounds), with "unknown" impossible there | Cedar; Blood's difference constraints ([§3.3](#33-automation)) | Expressiveness |
| F. Reconstruct or kernel-check so a solver upgrade cannot invalidate a proved law | lean-smt, SMTCoq, Veil without `--trust-smt` | Reconstruction speed ("proof reconstruction was slow", Everest on Fine) and coverage |

### 3.19 Specification and implementation: drift and what bridged it

Added with Batch B. §3.13 asked whether a proof is about the compiled code or the source. Batch B raises an earlier gap: TLA+, P and Cedar's model are *separate programs* from the systems they describe, so a verified design says nothing about the code unless something connects them. AWS in 2014 (real, [TLA+ verification](../languages/tla/verification.md#connecting-a-spec-to-an-implementation)): "'How do we know that the executable code correctly implements the verified design?' The answer is that we don't."

Every source that measured drift found it ([TLA+ verification](../languages/tla/verification.md#how-often-they-drift)): trace validation in 2024 found mismatches "in all cases" tried; MongoDB abandoned conformance checking of its server; the October 2025 DynamoDB outage came from a system that "had diverged from the design in like little details in the implementation"; and a P user's 2PC model could not be given to PVerifier as written, so "the proved model and the checked model are different programs" ([P verification](../languages/p/verification.md#what-pverifier-accepts)).

| Bridge | Direction | Where | Reported outcome |
| --- | --- | --- | --- |
| Model-based trace checking | Code logs → does the model accept this behaviour? | MongoDB server (Raft), 2019–2020 | Abandoned after 10 weeks: "complexities with concurrency and locking, discrepancies between our models and implementation"; adding detail grew the model from 42,034 to 371,368 states and 2 s to 14 minutes |
| Model-based test generation | Model's state graph → test cases for the code | MongoDB Realm Sync OT | 4,913 C++ tests, 100% branch coverage; the spec found an infinite-recursion bug "faithfully … transcribed from C++ to TLA+" |
| Trace validation (non-empty intersection of spec and logged trace, not refinement) | Logs → TLC | 2PC, EWD998, two Raft implementations, Microsoft CCF (in CI), etcd raft | Discrepancies in every system; CCF: six "subtle bugs in the design and implementation" |
| MBT with a typed driver (Quint Connect) | Spec traces with recorded action and nondeterministic picks → a Rust driver that steps the code and maps its state back | Malachite, Emerald | "MBT had failure stories in the past … the models became so detailed that they were essentially duplicates of the implementation"; the claim now is that LLMs make the glue cheap |
| Monitors over production logs (PObserve) | Logs → the same `spec` monitors as model checking | AWS services | Checks specs only: "PObserve never checks that the implementation's behaviour matches the model's machines"; the parser that drops a line hides a violation |
| LLM-checked correspondence | Model and code → an LLM compares them | DynamoDB post-incident (Amazon Q) | Found "differences that were critical"; "it's not deterministic... this does not give us a lot of confidence" |
| Verification-guided development | An executable model in a prover; production code differentially tested against it; release gated on both | Cedar (Lean model, Rust production) | 21 bugs from DRT/PBT and 4 from proofs (2024); DRT missed a validator non-termination bug Lean's termination checker found, because triggering inputs are "extremely low" probability |
| Proof-carrying refinement plus deterministic simulation | A Veil model, Rust translated to Lean via Aeneas, a refinement proof in Lean, simulation runs checked against the model | One AWS lock library (Brooker, Nov 2026) | Model checked over 10,198,126 states; P does not appear in that pipeline |
| Generate the implementation | Model → code | P in 2013 (a Windows 8 USB driver), ModP's C runtime | No longer available in P |

Cedar's process is the closest to a working version of this for code that ships, and it is the bridge most relevant to infrastructure code (analysis). Its three parts, quoted from the FSE 2024 paper: "writing an executable model of the system and mechanically proving properties about the model; writing production code for the system and using differential random testing (DRT) to check that the production code matches the model; and using property-based testing (PBT) to check properties of unmodeled parts of the production code". The team rejected shipping Lean's generated C ("a bug in the Lean compiler could lead to security issues") and proving the Rust directly (Rust verifiers "cannot handle much of the standard library"). A release is blocked unless "its model, proofs, and differential tests are up to date". Generators are type-directed (schema, then a conforming entity store, then policies), about 80 targets run daily, and minimized corpora become integration tests ([Cedar §1, §5](../languages/cedar/verification.md#5-differential-random-testing-and-property-based-testing)).

What the evidence says for a language whose verified model *is* the running code (analysis; the TLA+ page draws the same conclusion): drift between model and code disappears by construction, and what remains is drift between the model's assumptions (atomicity, delivery, failure model, the platform's API semantics) and the real platform. Trace validation and PObserve-style monitoring are aimed at that residue. MongoDB's advice for it: "consider logging only those state variables the implementation can access at the moment it executes a state transition", and "Bugs in post-processing could mask implementation bugs". For Alchemy's reconcilers, the platform is a cloud API, so the same tools would check recorded cloud responses against a resource model's assumptions.

**Changed with Batch C.** Batch C shows the same drift one level down, between a *language's* proved calculus and its implementation. Links is the clearest case: every feature has a paper calculus, "I found no proof-assistant development tied to Links' implementation", and the page tabulates where they part. **(real, [Links §3](../languages/links/verification.md#3-where-the-implementation-departs-from-the-theory), abridged)**

| Theory | Implementation |
| --- | --- |
| The RPC calculi type locations | Links treats them as run-time hints |
| `F°eff` makes multi-shot handlers safe for linear values | Implemented, but behind `--track-control-flow-linearity`, off by default |
| Tame code terminates (queries inline everything) | `unsafe sig` lets a recursive function be typed tame; the prelude uses it for `map` and `concatMap` |
| Serialised values are values of their type | Decoded from client-supplied JSON and OCaml `Marshal` without checks |

The Links page's own option list names the missing piece: "Mechanise the core and test the implementation against it … the missing piece in Links' story", and records that the soundness fix shipped behind a flag is still off "two years later". Flix has the same shape at smaller scale ("Each calculus covers one feature. None covers the whole language"), Elixir's soundness proofs are on paper with mechanized work mentioned but not published, and Terra's staging semantics predates a 2016 change to when checking happens. OTP keeps a TLA+ model beside the link protocol it describes, checked on two processes; the header records each abstraction step, such as assuming the connection does not fail. CUE contributes a cheap bridge from the other side: the spec's examples carry claimed outcomes (`cue ! vet`, `// => error: …`) and are run by `go test ./doc/ref`, so "the spec cannot silently drift from the implementation", for the examples written ([CUE §4](../languages/cue/verification.md#4-tests)).

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. The model is the program (no second artefact) | design.md §1.4's goal; Dafny `function … by method` at function scale | The language's full semantics must be in the verifier |
| B. Executable model in the prover + differential testing of the native implementation + release gate | Cedar | Two implementations; generator engineering; tests, not proofs |
| C. Trace validation of deployed runtimes' logs against the model, in CI | TLA+ (CCF) | A log format with the same atomicity as the model's actions |
| D. Typed, derived event emission so monitors need no hand-written parsers | P's option table: "Needs typed, derived event emission, not hand-written log parsers" | Instrumentation in the runtime |
| E. Generate tests from the model's state graph | MongoDB MBTCG, Quint `--mbt` | Only as good as the model's coverage |
| F. Proof-carrying refinement between a model and translated code, plus simulation checked against the model | Brooker's lock library (Veil, Aeneas, Lean) | Several tools; expert effort |
| G. Executable examples in the language specification, each with its claimed outcome, run in CI (added with CUE) | CUE `doc/ref/spec.md` checked by `go test ./doc/ref` | Covers only the examples written |
| H. A table of known departures between the proved calculus and the implementation, kept with the proofs (added with Links) | Links verification page | A list, not a check; the fix behind a flag stayed off by default |

### 3.20 Model checkers and several engines over one spec

Added with Batch B. design.md §10 plans four engines over one semantics, and today's `crates/symbolic` already emits TLA+ for one of them. TLA+/Quint and P are the inputs that run one specification through several engines, and they report what each verdict means. (real, [TLA+ verification](../languages/tla/verification.md#what-each-verdict-means))

| Route | Covers | Guarantee | Typical cost |
| --- | --- | --- | --- |
| `quint run`, TLC `-simulate` | Random behaviors of one instance | Violation found = real (with trace). OK = no evidence | Seconds |
| Apalache BMC | All behaviors ≤ k steps, one instance (symbolic data within it) | Exhaustive to depth k | Minutes; grows with k and with expression complexity |
| TLC BFS | All reachable states of one finite instance | Exhaustive, modulo reported fingerprint-collision probability and checker bugs | Proportional to the state count; hours to days on large models |
| Inductive invariant (Apalache) | All reachable states of one instance, any depth | Proof for that instance (SMT trusted) | Human effort to find the invariant |
| Inductive invariant (Veil SMT) | Every value of the constants | Proof (SMT trusted unless reconstructed) | Same, plus SMT encoding limits |
| TLAPS | Every value of the constants | Proof (backends trusted) | Expert effort; hierarchical proofs are long |
| Quint + Lean (Veil) | Every value of the constants | Kernel-checked on standard axioms (optionally SMT trusted) | Expert or agent effort |

Mapped onto the four grades ([§3.5](#35-recording-trust-axioms-verdicts-soundness-logs)): simulation and PChecker are `Sampled`; TLC, Apalache and PEx are `Checked`; inductive proofs for one instance are `Checked` in coverage but `Proved` in method; Veil, TLAPS and PVerifier are `Proved`, with the trust of the engine that closed them. P's vocabulary is the same scale in other words: "0 bugs" after N schedules, "correct up to step 10,001", a named failing invariant; its removed PSym engine reported an estimated coverage ("target achieving coverage up to 11 nines").

**What a `Checked` verdict would need to name.** The TLA+ page draws two gaps in this document's grades: a `Checked` verdict should name its bound (instance constants, depth k, state constraints), and should say whether symmetry or fingerprinting could hide a counterexample. TLC prints the fingerprint risk on every successful run (real, `tlc2/output/MP.java`):

```
Model checking completed. No error has been found.
  Estimates of the probability that TLC did not check all reachable states
  because two distinct states had the same fingerprint:
  calculated (optimistic):  %1%
  based on the actual fingerprints:  %2%
```

Symmetry reduction can "miss violations of the stated liveness properties" (TLC's warning), `CONSTRAINT` leaves everything outside it unchecked, and P's liveness checks are heuristics on finite runs ("potential liveness bug" after a temperature threshold). Rosette adds a third kind of bound: fuel, where `assert` on running out makes `unsat` sound and `assume` makes it bug-finding only.

**Vacuity.** A spec whose actions are never enabled satisfies every invariant. Quint's `observation`s (a counterexample to `not(O)` is success), P's `scenario` monitors with per-scenario counts and partial progress ("best `X/Y` states"), and the Fast Tendermint team's deliberately over-faulty model ("disagreement should be *possible*. If it's not, we're making unrealistic assumptions") are three forms of the same check. P's docs: a model "may be incorrect and in the worst case drop all requests … Such a system trivially satisfies all safety specifications!"

**The checkers' own trust.** FuzzTLA (Konnov, December 2026) differential-tested TLC against Apalache and multi-worker against single-worker TLC, and reports 110 issues found August–December 2026, among them "4 defects causing incorrect verdicts" in TLC (one a race) and 17 in Apalache. TLAPS 1.4.5 "Fixes a soundness bug; users are told not to use v1.4.4". P has "No mechanised semantics or trusted kernel" and its PVerifier encoding treats `int` as unbounded while PChecker uses 64-bit `long`. A new wave of TLC-compatible checkers (warpspec on GPUs, everystate, several Rust checkers) appeared in 2026 with vendor-claimed speedups. For a design with four engines, differential testing of the engines against each other is a cost to plan for (the TLA+ page's own option).

**Quint as the closest precedent for design.md §10 (analysis).** One source is checked by simulation (`quint run`), symbolic BMC (Apalache), explicit-state search (TLC, since v0.31.0) and a small-kernel prover (Lean via Veil, since v0.35.0), and the Veil route records trust per external decision (`--trust-smt`). The TLA+ page calls it "the route closest to our design" and notes it is two weeks old, with translation fixes already queued. Quint deliberately omits refinement constructs, which TLA+ users get through `INSTANCE … WITH` and TLAPS. What it does not show is a single verdict object naming the engine, bound and trust; each engine reports separately.

**What engineers specify** ([TLA+ practice](../languages/tla/practice.md#what-engineers-specify)): replication, consensus, membership, consistency models, locks, merges and transaction commit; designs rather than code; safety invariants rather than liveness ("In the far majority of Quint usage, writing only invariants is enough"); small instances (2–3 processes, 1–3 values); specs of hundreds of lines; proofs rarely. Learning took "2 to 3 weeks". The practice page notes that these are the same kinds of properties `crates/symbolic` already checks for Domain models (aggregate invariants, transitions, `eventually` once nothing is scheduled, reachability with `sometimes`).

Batch C adds the BEAM's engines on running code rather than on a separate spec (both described from general knowledge on the Elixir page): Concuerror re-runs one test under every relevant interleaving, which is feasible because messages, ETS, registered names and process flags are "a small, instrumentable set", and PropEr's stateful tests generate command sequences from a state-machine model. The Elixir page lists their costs as options: Concuerror is "exponential; small tests only", stateful testing "probabilistic; needs a hand-written model" ([Elixir §3–4](../languages/elixir/verification.md#4-concuerror-systematic-concurrency-testing)). In this document's grades they are a `Checked` engine and a `Sampled` engine over the program itself, the same pair design.md §10 plans (analysis).

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. One spec, simulation → BMC → explicit-state → kernel proof, the verdict saying which engine closed it | Quint; P (PChecker, PEx, PVerifier) on a restricted subset | Every engine must accept the same fragment, or report which construct blocked which engine (PVerifier does not accept the checked 2PC model) |
| B. `Checked` verdicts that carry their bound: constants, depth, constraints, symmetry, fingerprint probability | TLC's report; TLA+ memory page's correction to design §3 | More to read |
| C. Reachability witnesses and scenario coverage reported beside `Checked` and `Sampled` | Quint `observation`, P `scenario` | Witnesses must be written |
| D. Inductive invariants as three bounded queries, with mechanical strengthening search | Quint/Apalache, Veil `#updr` | The strengthening is the hard part (nine helper invariants for 2PC) |
| E. Differential testing of the engines against each other | FuzzTLA | Engineering budget |
| F. Compositional checking: replace a component with an abstraction and check refinement separately | P (ModP: bugs found in 11–2,176 schedules that monolithic search did not find within 10⁶) | Abstractions are more code; a too-coarse abstraction gives false positives |

### 3.21 Solver-aided interpreters: a verifier by lifting an interpreter

Added with Racket. Rosette is the most mature system built the opposite way round from today's `crates/symbolic`. A language implementer writes an ordinary *interpreter* for a domain language in Rosette and gets a verifier, a synthesizer and an angelic executor for it, because Rosette's *symbolic virtual machine* (SVM) runs the interpreter on symbolic values: all paths at once, with program states merged at every join ([Rosette](../languages/racket/rosette.md)). Serval built verifiers for RISC-V, x86-32, LLVM and BPF this way, verified ports of CertiKOS and Komodo, and found 18 bugs in Keystone and Linux BPF JITs.

A symbolic query on ordinary code (real, abridged, Rosette Guide §2.3; `check-mid` asserts the midpoint lies between `lo` and `hi`):

```racket
(define (bvmid lo hi) (bvsdiv (bvadd lo hi) (int32 2)))
(define-symbolic l h int32?)
> (verify (check-mid bvmid l h))
(model
 [l (bv #x394f0402 32)]
 [h (bv #x529e7c00 32)])        ; the binary-search overflow
> (verify (check-mid bvmid-no-overflow l h))
(unsat)
```

The mechanism that keeps the solver's input small is **type-driven state merging**: two values of a solvable primitive type merge into one term (`(ite b 3 1)`), two lists of the same length merge element-wise into a concrete list, and anything else becomes a *symbolic union* of guarded values. When a union reaches a lifted operation, the SVM runs the operation concretely on each member, so library code such as list operations is "simply evaluated with the Racket interpreter, under the SVM's guidance", and "the solver receives encodings that are free of symbolic unions". (real, two Guide §7.1 examples, abridged)

```racket
> (define s (if b (vector 1) (vector 2 3)))
> s
(union [b #(1)] [(! b) #(2 3)])
> (for/all ([v (if b (list 1 2) (list 3))]) (map add1 v))
(union [b (2 3)] [(! b) (4)])
```

Two limits shape any adoption. **Loops are bounded**: "recursion terminates under symbolic evaluation only when the stopping condition is reached with concrete values", so recursion is given fuel, and the policy is the user's choice: `assert` on running out makes `(unsat)` sound for all inputs, `assume` makes a counterexample real within k steps but `(unsat)` says nothing about longer runs ([Rosette §5.2](../languages/racket/rosette.md#52-termination-and-finitization)). **The lifted core has an unchecked edge**: an unlifted Racket call such as `hash-ref` on a symbolic key "escapes back to the Racket interpreter" and silently returns a wrong answer (`0` instead of `(ite (= key 1) 2 0)`). Performance depends on representation: the guide's anti-patterns (algorithmic mismatch, irregular representation, missed concretization, mixed theories) and its profiler, SymPro, which found "8 previously undiagnosed performance issues" in 15 published tools; Serval needed domain-specific optimizations (`split-pc`, a block-structured memory model) without which its refinement proofs timed out after two hours.

| | `crates/symbolic` today (from its README) | Rosette |
| --- | --- | --- |
| Who writes the semantics | The verifier reimplements the user language (lowering TS + ~700 hand ports of effect) | The language's own interpreter *is* the semantics; the SVM lifts it |
| Library code | ~20 hand summaries; otherwise "not followed" | Any code in the lifted subset is followed; unlifted code is the (unsafe) escape |
| State merging | Engine-specific; explicit-state search does not merge | Type-driven merging with symbolic unions at every join |
| Unbounded loops | Search depth bounds | Fuel, sound or complete by choice |
| Interleavings | `explicit`, `walk`, `tla` engines | Not covered |
| Proofs of unbounded properties | z3 strategies declared by the model | None: no induction |

What it suggests for a verifier that interprets user models, as options (from [Rosette §8.3](../languages/racket/rosette.md#83-options-rosettes-design-suggests), and analysis where marked):

| Option | What it would mean | Cost |
| --- | --- | --- |
| A. The reference interpreter written so it can be lifted; the verifier is "the interpreter on symbolic inputs" | design.md §10's "no engine reimplements the language", met by construction | The interpreter must use only liftable constructs; tuning the verifier becomes tuning the interpreter |
| B. Symbolic values as ordinary run-time values with a few solvable base types (Bool, bit vectors, Int), everything else as guarded unions | Standard-library code (maps, lists, sets) runs concretely per union member instead of being hand-modelled, which is the cost design.md §1 lists | Union blow-up; needs canonical forms for maps and sets so equal values merge well |
| C. Type-driven merging tied to the language's ADTs (same constructor: field-wise; different: union) | Domain state, mostly ADTs, stays mostly concrete | Merging policy per type |
| D. A lifted core with a *checked* boundary: calls to unlifted code are a type or effect error in verified code | Replaces Rosette's silent escape | Designing the boundary (an `extern` effect, design.md open question 19) |
| E. Finitization policy declared and reported in the verdict (sound vs complete, the bound) | A bounded `unsat` is never shown as `Proved` | — |
| F. A symbolic profiler in the toolchain (terms created, union sizes, merge cases per function) | Users fix "code that explodes" | Tooling |
| G. Synthesis from the same engine (holes are symbolic constants) | Repair suggestions, policy synthesis | Solver time |
| H. Keep explicit-state search as a separate engine for concurrency and sagas (analysis on the Rosette page) | Rosette does not cover interleavings | Two engines to keep consistent ([§3.20](#320-model-checkers-and-several-engines-over-one-spec)) |

Rosette's trust is the solver plus the SVM, and it produces no proof objects; the Turnstile+ research systems built on Racket make the same trade with a Z3-checked axiom form (`define-axiom/z3`). A lifted interpreter therefore fits the `Checked` and `Proved (smt)` grades, not the kernel row of §3.11 (analysis).

Terra (Batch C) suggests the other way to make an interpreter-based verifier fast: *stage* it. "A staged interpreter is a translator" (Taha, quoted on the Terra page), so an interpreter over user models that returns code instead of results becomes a per-model compiled checker; Amin and Rompf's stage polymorphism lets one evaluator either interpret or generate ([Terra Q4](../languages/terra/assessment.md#questions-this-raises), [staging-compared §5](../languages/terra/staging-compared.md#5-options-for-a-three-stage-language)). Terra's own record is the warning: its generators are never checked, so a staged checker would need its generator verified or its output checked (analysis).

### 3.22 Which way a checker may be wrong

Added with Batch C. Every verdict device so far grades a *positive* result (`Proved`, `Checked`, `Sampled`). Batch C's checkers without provers are instead defined by which error they are allowed to make, and they choose differently. The vocabulary: a **false positive** is a reported error that is not one; a **false negative** is a real error, or a true "yes", that the checker misses.

| Checker | Allowed to be wrong by | Never wrong by | Source |
| --- | --- | --- | --- |
| Dialyzer (success typings) | Missing errors (many false negatives) | Reporting an error that is not one: "a discipline of no false positive" | [Elixir §1](../languages/elixir/verification.md#1-dialyzer-success-typings) |
| Elixir's gradual type system | Programs may "fail on a dynamic check either of the virtual machine or inserted by the programmer" | Producing a wrong-typed value silently (gradual soundness, on paper); warns on dynamic inputs only when every materialization fails | [Elixir §2](../languages/elixir/verification.md#2-the-type-system-as-a-verifier) |
| CUE `Subsume` | Saying "not compatible" for a compatible change (`inexact`: "could be a false negative") | Saying "compatible" wrongly (the page's reading of the code; `cue trim` relies on it) | [CUE §2](../languages/cue/verification.md#limits-of-the-implementation) |
| Flix stratification | Rejecting a program that would be stratified at run time | Accepting an unstratified one | [Flix datalog §7](../languages/flix/datalog.md#7-stratified-negation) |
| JET | Both | Neither: "a report of `No errors detected` does not imply that your entire codebase is free of errors" | [Julia §2](../languages/julia/verification.md#2-inference-as-a-checker) |
| Julia subtyping | — | Undecidable in general (PLDI 2024); a stratified fragment is decidable and covers all but 4 of ~2.28 million annotations in the General registry | [Julia §3](../languages/julia/verification.md#3-formal-models-of-the-language) |

The pairing that matters for the four verdict grades (analysis): a checker that never gives a false "yes" can feed `Proved` or `Checked` (Flix's stratification, CUE's subsumption), while a checker that never gives a false alarm can only *refute* (Dialyzer, Elixir's dynamic warnings), so its silence is at most `Unknown`. The Elixir overview records why the second kind won adoption on the BEAM: tools that "*never* produce false alarms (Dialyzer) won adoption early, and the new type system was designed to emit warnings only for code that will certainly fail when its inputs are dynamic". Julia's subtyping result is the reassuring case for an expressive type relation: the undecidable whole was rescued by a fragment that real code almost never leaves.

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. State for every checker which direction it may err in, and map it to a verdict: sound-for-yes checks may grant `Proved`/`Checked`, sound-for-no checks may only report failures | CUE (says so in code), Dialyzer (says so in its paper), JET (says neither) | A classification per checker |
| B. A "no false positives" mode for warnings on unannotated or dynamic code | Dialyzer; Elixir's gradual checker | Misses bugs; strictness is opt-in |
| C. Soundness relative to the runtime's own checks ("fails on a VM check" is an allowed outcome) | Elixir (strong arrows, safe erasure) | Weaker than "well-typed programs do not go wrong"; a JS target checks less |
| D. Fall back on an incomplete answer to SMT, or to a recorded assumption | [CUE Q3](../languages/cue/verification.md#questions-raised) | Either a solver in the loop or an assumption in the verdict |
| E. An undecidable relation with a decidable fragment that covers real annotations, measured on a corpus | Julia subtyping (PLDI 2024) | Programs outside the fragment loop or are rejected |

### 3.23 Verifying artefacts: integrity, hermeticity, reproducibility

Added with Nix. Every earlier section verifies programs. Nix verifies *build results*: not what a program does, but that its bytes are what their name says, that the build saw only declared inputs, and, as a measured property, that the same recipe gives the same bytes ([Nix verification](../languages/nix/verification.md), [store](../languages/nix/store.md)). This bears on the content-addressed codebase tooling the reader wants and on what a deploy verdict can claim.

| Property | Mechanism | Strength |
| --- | --- | --- |
| Bytes match the name (content-addressed objects, fixed outputs) | Hash on add and on substitution | Cryptographic |
| Bytes came from a trusted builder (input-addressed objects) | ed25519 signatures, `trusted-public-keys` | Trust in key holders |
| Build saw only declared inputs | Sandbox: only the input closure, no network, cleared environment | OS-enforced on Linux, weaker on macOS |
| Runtime closure complete | Reference scanning; `allowedReferences` | Conservative; fails on hidden pointers |
| Same derivation → same bytes | Not enforced; measured by rebuilding | Empirical: 69–93% bitwise across Nixpkgs history |

The distinction the Nix page draws is the one a verdict needs: content addressing proves that bytes match a name, not that a recipe produced them. The manual on build traces: "there is no way to audit a build trace entry except for by performing the build again from scratch. And even in that case, a different result doesn't mean the original entry was a 'lie', because the derivation being built may be non-deterministic … the decision of whether to trust a counterparty's build trace is a fundamentally subject policy choice." So "Nix builds are reproducible" is true of the store paths' *names* and "mostly, not always" of their *bytes* ([store §5](../languages/nix/store.md#reproducibility-evidence)). The check is a rebuild. **(real, Nix manual)**

```console
$ nix-build ./deterministic.nix --attr unstable --check
error: derivation '/nix/store/cgl13lbj1w368r5z8gywipl1ifli7dhk-unstable.drv' may
not be deterministic: output '/nix/store/krpqk0l9ib0ibi1d2w52z293zw455cap-unstable' differs
```

Tests ride on the same machinery: a NixOS VM test is a derivation that boots VMs from the production configuration, so "a passing test is cached by the hash of every input, and changing any package in a test's closure re-runs it"; the cost is that a timing-dependent test becomes a flaky *cached* result ([Nix §2](../languages/nix/verification.md#2-nixos-vm-tests)). Flix's `packages.lock` (digests of every file read) and `effects.lock` (digests of signatures) split the same way: the first "catches a version whose files are no longer the ones we downloaded", the second "a version that does more than the one we took on" ([Flix tooling](../languages/flix/tooling.md#effect-locks-experimental)).

Against this document's grades (analysis): a proof cached by hash ([§3.9](#39-checking-speed-and-caching)) is the same kind of claim as a substituted store path. Its key names what was checked; whether the cached verdict was produced honestly is a trust question (AnTT's cache admitted 21 false statements), answered by re-checking from scratch, as Nix answers it by rebuilding.

**Options**

| Option | Seen in | Cost |
| --- | --- | --- |
| A. Separate "named by content" (anyone can check) from "produced by this recipe" (needs trust or a rebuild), and say which one a verdict relies on | Nix (input vs content addressing, signatures) | Two kinds of identity |
| B. Reproducibility as a property checked by independent rebuild, with results recorded | Nix `--check`, the MSR 2025 study | Rebuild cost for checked paths |
| C. Integration tests as cached derivations over the production configuration | NixOS VM tests | Needs hermetic environments (VMs, emulators); flaky tests cache flakily |
| D. Specify the store and build semantics formally early | Nix's 2026 manual rules for resolution and input addressing, "20 years late" | Effort; pays off when second implementations appear (Lix, Snix) |
| E. Module invariants as laws checked by SMT instead of evaluation-time assertions | [Nix options](../languages/nix/verification.md#options-this-suggests) | Needs a typed configuration language |

---

## 4. Tensions

| Tension | One side | Other side | Evidence |
| --- | --- | --- | --- |
| SMT convenience vs trust | Refinement-heavy surface needs push-button discharge (§6.1) | Solver in the TCB; AnTT carries zlib and a ray tracer with tactics only | Lean `grind` sits between; lean-smt replay is beta; Blood discharges bounds and overflow with a decidable difference-constraint fragment and no SMT, at the cost of unsigned integer rules only. Changed with Batch A: SPARK (decades, avionics and rail), Move (production framework in CI) and Verus all trust SMT with no certificate; Move and Sui add Lean backends behind SMT in 2026, and Aeneas avoids SMT entirely at a 14:1 proof ratio. Changed with Batch B: F* (Everest, ~1.3M lines) and Dafny (AWS authorization) are the largest trusted-SMT deployments and publish their cost in instability ([§3.18](#318-smt-proof-instability-measured-and-mitigated)); Rocq takes the third road (external solvers behind kernel-checked certificates); Cedar avoids the trade for one domain by deciding a fragment with a complete encoding; Quint's Veil route makes the choice a flag (`--trust-smt`). Batch C links no SMT solver; UrFlow's small E-graph prover for one property class is a further data point for Cedar's road (cut the property class until a small procedure suffices) |
| Kernel speed vs kernel size | AnTT's ~60 performance devices, bytecode compiler | Lean's 5,850-line kernel | AnTT: 4 ⊥ in main kernel; `plain-way` build as a control. ATS is the far end: its only checker is a 180K-line typechecker. Changed with Rocq: about 11,000 of its ~36,400 kernel lines are the VM and native compilers, whose casts its axiom audit does not report, and "the parts that are not small typing rules are the worst" (guard checker ~21 critical bugs, evaluation engines, variance, modules) |
| Cache speed vs soundness | AnTT caches by default; Mathlib in 6 min | "the cache is its weakest part"; 21 of 31 false statements | No state rechecks every cached item |
| Opacity vs automation | Sealed defs give small traces, cheap rechecks | `x + 1 ≡ suc x` "takes a lemma"; 50,814 vs 82 steps by import order | Lean's reducible default is the reverse |
| Determinism vs inference | AnTT: forced solutions only, one run decides | TS-grade inference ([§6.3](../design.md#63-inference)) | Rattle Q: does our surface need AnTT's stability law? |
| Tactics in statements | Convenient | AnTT open class C116: `search i` admitted as `i` | Docs advise tactics out of statements |
| Generated goal names vs edit stability | Precise, pasteable | Rename on `i < n` → `n > i` | "prove only once the design holds still" |
| Proofs of compiled code vs source | Rattle proves MIR → x86 | Front end trusted with known bugs | Ship tests parity instead; Blood re-checks ownership on its IR and runs tests per engine (`--engine`); Move re-checks safety on the shipped bytecode, keeping the compiler out of the TCB for safety only; Creusot checks that verified code minus ghost code equals the shipped function. Batch B: CompCert proves preservation to assembly but Csmith found bugs in its unverified front end; Rocq extraction's `Extract Constant` is unchecked; F*'s KaRaMeL has a paper proof of a first-order core and six miscompilations found by tests. Changed with Batch C: Ur/Web adds the case where the compiler *rejects* well-typed programs late (closures left at code generation) and inlining can make "valid programs invalid"; PureScript's optimising backend treats non-totality as undefined behaviour |
| Laws cover what is written | Bend gate caught an off-by-one | "only protect what you remember to write"; 93 lines for 30 | Vacuous claims in Rattle tests. Changed with Move: every Sui loss Certora lists was a value-level or authorization property "in code without a spec"; Move's answer is completeness testing with withheld mutants; SPARK warns that frame conditions are "very common to forget". Batch B adds vacuity checks (Quint observations, P scenarios, Dafny `--warn-contradictory-assumptions`) and evidence that wrong specs dominate agent failures (TLA+-Bench: 69% pass TLC, 41% behave like the gold spec; F*: "Auditing specifications is the main bottleneck"). Batch C: PureScript and Flix keep class laws as documentation (PureScript samples them); UrFlow's policies have the same trap (a forgotten `WHERE` authorises too much) |
| Agent-authored proofs vs adversarial proofs | Agents need fast loops, rich hints | Proof author treated as adversary | Bend/Rattle ownership splits; Verus's cheat taxonomy and `--no-cheating`; Move's scoring rejects partial aborts and invented preconditions; SymCrypt's agents are checked by the Lean kernel. Batch B: every SMT benchmark (DafnyBench, vericoding) needed its own auditor; F*'s rubrics make the interface the agent must meet a dependent type; and AI systems found most of Rocq's 2026 kernel bugs, so the adversary now also probes the checker |
| Elaborator trust | Untrusted for typing | Trusted for "this text means this term" | AnTT's fault-planting tools; Rattle "contracts that mislead" |
| Effects in proofs | `vcgen` WP per monad | Composition over Layers unknown | Lean Q; Rattle `spec` over runs; Move 2.4 specifies effectful function parameters with behavioral predicates and per-parameter frames, but "we have no illusions about the scalability" of compliance-side verification; Koka and Effekt make the effect type itself the spec, proved only for the calculus. Changed with Rocq: interaction trees give handlers an equational theory with proofs (`interp`, `≈`) and the page maps them onto Layers, at the cost of classical axioms, coinduction for loops and an unverified run-time driver; F* cut its WP-indexed effects to plain labels in 2026, removing "~140 special cases" |
| Native extensions / fast arithmetic | Terms compute fast enough for step limits | "A wrong value proves ⊥; this was demonstrated" | AnTT run never "clean" with them |
| Honest grades vs a single green light | Four grades (Ship, ours); five in Blood's `pkg/verify` (`Bounded` and `Violated` added) | Gate output is pass/fail (Bend, Rattle) | Ship's grades are prose-only; Blood's are a library README. SPARK's report grades neither way: it counts every check by technique (flow, interval, prover, justified, unproved), and its levels grade breadth ([§3.16](#316-assurance-levels-breadth-of-properties-vs-strength-of-evidence)). Batch B: TLA+/Quint and P publish what each engine's verdict means (simulation, BMC to k, explicit-state with a fingerprint risk, proof), the nearest precedent for the four grades ([§3.20](#320-model-checkers-and-several-engines-over-one-spec)). Batch C: Flix reports only errors, never warnings; Dialyzer and CUE subsumption are each defined by the one direction they may be wrong in ([§3.22](#322-which-way-a-checker-may-be-wrong)) |
| Inferred permissions vs abstraction (added with Wing) | Zero annotations; an unused capability is never granted | Every abstraction step loses the inference: error, `lift` opt-out, or silent unsoundness | Wing #7037, #5636, #6673 ([§3.14](#314-permissions-checked-statically-vs-enforced-at-run-time)); Cedar's policies-as-types page: carrying operations in an effect row or capability type survives abstraction because "the type travels with the value" (analysis there). Changed with Flix: effect types do travel through abstraction and are enforced per dependency, but are not resource-scoped (`FileRead`, not which file) |
| Enforcement vs proof (added with Wing) | A local emulator that rejects ungranted calls catches wrong policies before deploy | Only paths a test exercises; the operation → IAM table itself is never checked | Wing `sim`; hand-written `onLift` tables. Changed with Cedar: AWS's own analyses check policies statically (Zelkova, Access Analyzer `CheckNoNewAccess`), but only the policy, never the code that needs it. Changed with Batch C: Flix enforces effect signatures at compile time per dependency (security contexts, `eff-check`), and UrFlow proves code stays within declared policies statically, both without a test run; neither emits cloud policy |
| A pure model for the prover vs expressive data (added with Batch A) | Ownership or value semantics let the prover drop the heap (Verus, Creusot, Move, SPARK, Aeneas) | No cycles or DAGs (SPARK), no stored references (Move, Hylo), graphs as indices; `unsafe`/casts where needed (Rust, ATS) | [§3.15](#315-aliasing-ownership-and-the-heap-model); the prophecy encodings needed soundness fixes |
| Executable specs vs expressive specs (added with SPARK) | One contract proves or runs; testing and proof meet at unit boundaries | Logical equality, unbounded quantifiers, file-system models cannot run | SPARK's `Static` assertion level; overflow inside contracts is itself a check |
| Exact error specs vs effort (added with Move) | `aborts_if` iff makes errors verified, not just declared | Tedious; production frameworks set `aborts_if_is_partial` module-wide, so new aborts pass silently | `coin.spec.move` |
| Verification outside the language vs one spec language (added with Rust) | Tools evolve independently (seven verifiers; a std-verification challenge with prizes) | Specs not portable; std specs written per tool and pinned to a toolchain; contracts unstable for years | [Rust trade-offs](../languages/rust/verification.md#trade-offs-observed) |
| Gradual adoption vs recorded trust (added with ATS) | "Programmer-centric": unproved `praxi` and casts let libraries ship | No account of what a theorem rests on; the library's own data structures are casts behind abstract types | ATS ~153 `praxi`, ~114 `castfn` in `libats/`; SPARK's ladder is the structured version of gradual adoption |
| Proving the calculus vs proving the compiler (added with Batch A) | Strong, early guarantees (System C in Coq, DRFCaml in Rocq/Iris, RustBelt) | The implementation drifts; holes appear in what the calculus omits | Effekt #1176; OxCaml's exceptions-in-first-class-modules hole; Koka's runtime `pretend-decreasing`. Batch C: Links lists its departures (locations as hints, CFL off by default, `unsafe sig`); Flix: "None covers the whole language" |
| Warnings vs guarantees (added with Koka) | Checked claims (`fip`, `tail`) that never block a build | "A guarantee that can be ignored" | Koka `fip` warnings; SPARK `--warnings=error` turns stale justifications into failures. Batch C splits: Flix makes every check an error ("No Warnings, Only Errors"); Elixir and Dialyzer emit warnings only when failure is certain |
| Reproducible verdicts vs solver time limits (added with SPARK, Move) | Wall-clock timeouts are simple | Verdicts change with the machine; a condition can fail alone yet pass with others | SPARK `--steps`; Move seeds and monomorphization. Changed with Batch B: deterministic resource counts fix the machine but not the solver or the names; Dafny gates on variance across mutated seeds and names, F* on `--quake` |
| Automation now vs stability later (added with Dafny, F*) | Small and medium proofs need no proof text; agents score highest on Dafny | Large projects pay in brittleness: deployment delays "up to 14 days", proof text tripled to stabilize one module, a year to upgrade HACL* | [§3.18](#318-smt-proof-instability-measured-and-mitigated); Cedar moved its proofs to Lean for "robust performance and minimal maintenance" |
| No kernel vs feature velocity (added with Agda, Idris 2) | Rich type-theoretic features reach users quickly, each a flag | Every feature is in the trusted base; Agda's 94 closed and 10 open `false` issues, Idris 2's 12 open | Agda's per-module `--safe`; the Agda page's question: "a small kernel plus external re-checking (Lean) is what makes proofs from untrusted agents checkable" |
| An independent checker vs shared code (added with Rocq) | Reusing the kernel's modules makes `rocqchk` cheap and faithful | It shares the kernel's bugs ("impacted rocqchk versions: same") and had bugs of its own | Lean's independent kernels; MetaRocq's verified checker of a model |
| Expressiveness vs decidable analysis (added with Cedar) | Users want set quantifiers, string operations, time zones | "the quantifiers make the encoding undecidable, causing timeouts or unknown results"; RFC 21 rejected | Cedar keeps "no unknown" for every validated policy; Zelkova keeps IAM's wildcards and answers "unknown". Batch C: CUE keeps regexes and validators and lets subsumption answer false negatives; Julia's undecidable subtyping is rescued by a decidable fragment covering all but 4 of ~2.28 million real annotations |
| A separate specification vs drift from code (added with TLA+, P) | Specs abstract the design; small instances check fast | Every study that measured it found drift; closer correspondence inflates state spaces (42,034 → 371,368 states) | [§3.19](#319-specification-and-implementation-drift-and-what-bridged-it); Cedar's DRT; trace validation in CCF's CI. Batch C shows the same drift between a language's paper calculi and its compiler (Links) |
| Bounded verdicts vs proofs (added with TLA+, P, Rosette) | Exhaustive checking of small instances finds most bugs cheaply | Coverage is bounded, probabilistic (fingerprints) or heuristic (liveness temperature) | [§3.20](#320-model-checkers-and-several-engines-over-one-spec); Rosette's sound vs complete fuel policies |
| A retrofitted verifier vs its host (added with Liquid Haskell) | Code still compiles without the verifier; existing libraries can be checked | The verifier chases every GHC release; laziness made refinements unsound until termination checking; type classes still partial | [liquid-haskell §4, §8](../languages/haskell/liquid-haskell.md#4-termination-totality-and-laziness) |
| Agent success on benchmarks vs at scale (added with Dafny, F*) | Dafny 82% on vericoding; F* agents write 80,000-line verified systems | "These are *small* programs; the brittleness that dominated IronFleet and AuthV2 does not show up at this scale"; spec fidelity still needs "plain old code review" | [§3.10](#310-ai-agent-proof-workflows) |
| Trusting the checker vs checking the checker (added with TLA+, Rocq) | Model checkers and kernels are the trusted part of every verdict | TLC had verdict-changing bugs; Rocq's kernel 18 AI-found entries; agents now search for them | FuzzTLA; Rocq's critical-bugs list; AnTT's soundness log |
| No false alarms vs no missed errors (added with Elixir, CUE) | Tools that never report a non-error win adoption (Dialyzer; Elixir's dynamic warnings) | A checker silent on real errors cannot grant `Proved`; CUE's subsumption makes the opposite choice and says "not compatible" for compatible changes | [§3.22](#322-which-way-a-checker-may-be-wrong); JET makes neither promise |
| Guarantees by construction vs properties the types cannot reach (added with Ur/Web) | No injection, dead links or form mismatches, with no proofs | "Ur/Web doesn't guarantee 'any code that compiles is secure'": authorization needed a separate checker (UrFlow), never finished | [§3.17](#317-checked-claims-without-a-prover-built-in-properties-and-annotations) |
| Well-typed vs compilable (added with Ur/Web) | A whole-program optimiser removes closures and the GC | Type-correct programs fail late with messages about compiler-generated code | Ur/Web manual's heuristic-compilation warning; Julia's `TrimVerifier` checks the analogous property for `--trim` |
| A soundness fix by default vs compatibility (added with Links) | Existing session-typed programs keep compiling | The default stays unsound: control-flow linearity, proved in POPL 2024, is off by default two years later | [Links §3](../languages/links/verification.md#3-where-the-implementation-departs-from-the-theory) |
| Checking generators vs checking what they generate (added with Terra) | A dynamic meta-language makes generators easy; each fragment is checked when built, errors located at the generator call | No guarantee that a generator yields well-typed code for all inputs | [Terra staging-compared §3](../languages/terra/staging-compared.md#what-guarantees-hold); MetaOCaml and Scala 3 check the generator instead |
| Named by content vs produced by this recipe (added with Nix) | Anyone can check bytes against a hash | Only a rebuild (or trust in a signer) shows a recipe produced them, and nondeterminism makes even a mismatch inconclusive | [§3.23](#323-verifying-artefacts-integrity-hermeticity-reproducibility); the same split applies to proofs cached by hash |
| Effect types as permissions vs resource granularity (added with Flix) | Effect sets survive abstraction and are enforced per dependency | `FileRead` does not say which file; narrowing by path is a run-time handler outside the type | [§3.14](#314-permissions-checked-statically-vs-enforced-at-run-time) |

**Where the tensions stand after all 42.** One line each; "narrowed" means some input shows a way to reduce the trade, not that it is resolved.

| Tension | State after all 42 | What narrowed it |
| --- | --- | --- |
| SMT convenience vs trust | Open | Rocq's certificates, Lean `grind`, Cedar's complete encoding, Quint's `--trust-smt` flag; Batch C adds nothing new beyond UrFlow's tiny prover |
| Kernel speed vs kernel size | Open | Rocq's evidence that evaluation engines and the guard checker hold the bugs |
| Cache speed vs soundness | Open | Nix's split of content identity from recipe trust gives the vocabulary (§3.23), not a fix |
| Opacity vs automation | Open | Dafny and F* hiding and context pruning |
| Determinism vs inference | Open | — |
| Tactics in statements | Open | — |
| Generated goal names vs edit stability | Open | — |
| Proofs of compiled code vs source | Open | Move's bytecode verifier, Creusot's erasure check, CompCert; Batch C adds only failure cases (Ur/Web, PureScript) |
| Laws cover what is written | Narrowed | Move's withheld mutants, Quint observations, P scenarios, Dafny vacuity warnings; packaged law tests (PureScript) |
| Agent-authored vs adversarial proofs | Narrowed | Verus `--no-cheating`, Lean comparator, Bend/Rattle splits; Flix's `eff-check` as the supply-chain analogue |
| Elaborator trust | Open | — |
| Effects in proofs | Narrowed | Rocq ITrees (an equational theory for handlers) |
| Native extensions / fast arithmetic | Open | — |
| Honest grades vs a single green light | Narrowed | SPARK's report, TLA+/P verdict vocabularies; §3.22 adds the direction of error as a second axis |
| Inferred permissions vs abstraction | Narrowed | Effect types carried with values (Flix, Koka, Effekt); still no resource scoping with a check |
| Enforcement vs proof (permissions) | Narrowed | Cedar and AWS analyses check policies; Flix enforces effect signatures statically; UrFlow proves code within policies |
| A pure model vs expressive data | Open | — (ownership and dynamic frames each pay a measured cost) |
| Executable vs expressive specs | Open | SPARK's `Static` level |
| Exact error specs vs effort | Open | — |
| Verification outside the language vs one spec language | Open | — |
| Gradual adoption vs recorded trust | Narrowed | SPARK's ladder; Ur/Web's and Flix's declared escape hatches |
| Proving the calculus vs proving the compiler | Open | Effekt's typed core (behind a flag); Links documents the gap but does not close it |
| Warnings vs guarantees | Narrowed | SPARK `--warnings=error`, Flix "Only Errors" |
| Reproducible verdicts vs time limits | Narrowed | Step and resource limits, variance gates |
| Automation now vs stability later | Open | Cedar moved to Lean; pruning and hiding mitigate |
| No kernel vs feature velocity | Open | Agda `--safe` |
| Independent checker vs shared code | Narrowed | Lean's independent kernels, MetaRocq |
| Expressiveness vs decidable analysis | Narrowed | Cedar's fragment; Julia's decidable fragment covering real code; CUE's false negatives as the other choice |
| Separate spec vs drift | Narrowed | Cedar DRT, trace validation, CUE's executable spec examples |
| Bounded verdicts vs proofs | Narrowed | Inductive invariants as bounded queries; verdicts that name their bound |
| Retrofitted verifier vs host | Open | — |
| Agent benchmarks vs scale | Open | — |
| Trusting vs checking the checker | Narrowed | FuzzTLA, critical-bugs logs |
| No false alarms vs no missed errors | New (Batch C) | — |
| By construction vs beyond the types | New (Batch C) | UrFlow, as a checker beside the types |
| Well-typed vs compilable | New (Batch C) | Ur/Web's question: put target restrictions in signatures |
| Soundness fix vs compatibility | New (Batch C) | — |
| Checking generators vs output | New (Batch C) | Typed quotes (MetaOCaml, Scala 3) |
| Content vs recipe | New (Batch C) | Signatures, rebuilds, RFC 62 realisations |
| Effects as permissions vs resource granularity | New (Batch C) | Wing's per-object lift map and Effekt's capability instances are resource-scoped but not enforced the same way |

---

## 5. Ideas available to us

Phrased as options; each with its source.

| # | Idea | Source |
| --- | --- | --- |
| 1 | One named axiom per external decision (SMT call, `extern` contract, native computation), listed transitively per verdict | [Lean verification](../languages/lean4/verification.md#axioms-are-tracked) |
| 2 | Opt-in flag before any external decision is accepted (`trustEvalAsAxioms`) | [Lean verification](../languages/lean4/verification.md#bv_decide-native_decide-and-recorded-trust) |
| 3 | A permitted-axioms allow-list per project or per challenge | [Lean comparator](../languages/lean4/verification.md#checking-proofs-you-did-not-write) |
| 4 | Kernel export format for independent re-checkers (NDJSON / per-item SHA-256) | [Lean](../languages/lean4/verification.md#checking-proofs-you-did-not-write), [AnTT wire/export](../languages/rattle/verification.md#wire-and-export-formats) |
| 5 | `grind`-style automation with library triggers, emitting kernel terms | [Lean grind](../languages/lean4/verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs) |
| 6 | Laws carry triggers by default | [Lean Questions](../languages/lean4/verification.md#questions-for-us) |
| 7 | WP semantics per handler; `@[spec]` triples; VCs to automation | [Lean vcgen](../languages/lean4/verification.md#vcgen-hoare-triples-over-any-monad) |
| 8 | `law` + same-named proof definition; proof may live in another module | [Bend](../languages/bend2/verification.md#laws-and-proofs) |
| 9 | LAWS/SPEC/PROOF ownership: gate rejects agent edits to laws or what their statements depend on | [Bend workflow](../languages/bend2/verification.md#the-lawsbend--proofbend-workflow) |
| 10 | Fast everyday checker + small proved kernel on demand (`--verdict`) | [Bend](../languages/bend2/verification.md#the---verdict-kernel) |
| 11 | Write the translation to the kernel's text so a human can read what a law states | [Bend `-o PROOF.bendtt`](../languages/bend2/verification.md#the---verdict-kernel) |
| 12 | Every contract clause as sugar for one `spec` predicate on a run | [Rattle](../languages/rattle/verification.md#every-clause-is-sugar-for-one-spec) |
| 13 | Callers see contracts, never bodies (modular proofs, early cutoff) | [Rattle](../languages/rattle/verification.md#every-clause-is-sugar-for-one-spec) |
| 14 | Compiler-generated named goals as a record, with `known.*` facts and a default tactic | [Rattle](../languages/rattle/verification.md#2-proofs-and-goal-records) |
| 15 | `prove!` hints: shared intermediate goals that are no part of any theorem | [Rattle](../languages/rattle/verification.md#a-default-tactic-answers-the-rest) |
| 16 | Untrusted search, proved check — for search engine, SMT, IAM inference, optimizer | [Rattle §9](../languages/rattle/verification.md#9-untrusted-search-proved-check) |
| 17 | Checked constructors keep heuristics out of proofs (zlib `Blocks::repeat`) | [Rattle tooling](../languages/rattle/tooling.md#demos-plain-then-fast-same-contract) |
| 18 | Plain version first, fast version second, same contract | [Rattle tooling](../languages/rattle/tooling.md#demos-plain-then-fast-same-contract) |
| 19 | Proof author as adversary: no holes or axioms in proofs; specs can't import proofs | [Rattle](../languages/rattle/verification.md#the-adversary) |
| 20 | A public soundness log of every wrong yes, with fault-planting tools that must bite | [AnTT](../languages/rattle/verification.md#6-an-unusually-honest-soundness-record) |
| 21 | Verdict of record = empty cache + proved-kernel recheck + printed elaborated statement | [AnTT](../languages/rattle/verification.md#6-an-unusually-honest-soundness-record) |
| 22 | Sealed-by-default definitions with explicit `unfolding` | [AnTT](../languages/rattle/verification.md#opacity-is-sealing) |
| 23 | Tactics as pure terms, checking-only, per-call step budgets | [AnTT](../languages/rattle/verification.md#tactics-are-terms) |
| 24 | Ban tactics that choose data from statements and types | [Rattle Questions](../languages/rattle/verification.md#questions-for-us) |
| 25 | Determinism as a tested contract (same report bytes at any `-j`) | [AnTT](../languages/rattle/verification.md#the-elaborator-seven-principles-for-predictable-automation) |
| 26 | Report as interface: stable codes, `finding` vs `advice`, `decided_by` edits, paste-back test | [AnTT](../languages/rattle/verification.md#the-elaborator-seven-principles-for-predictable-automation) |
| 27 | "Contracts that mislead" catalogue → patterns can't silently bind; arithmetic doesn't truncate | [Rattle](../languages/rattle/verification.md#contracts-can-mislead) |
| 28 | Reflective solvers proved once (`ring`, `linarith`); IAM "policy covers row" by evaluation | [AnTT](../languages/rattle/metaprogramming.md#12-proof-by-reflection-reify-and-verified-solvers), [Lean](../languages/lean4/metaprogramming.md#5-proof-by-reflection) |
| 29 | Derives that emit laws with the code (`Eq`, `Ord`, `Hash`, exact `Debug` bytes) | [Rattle metaprogramming](../languages/rattle/metaprogramming.md#3-built-in-derives-come-with-proofs) |
| 30 | Four grades; never upgrade a bound check; invariant `lock_hash` | [Ship domain](../languages/ship/domain.md) |
| 31 | Facts: proofs feeding check elision in codegen | [Ship runtime](../languages/ship/runtime.md#facts-proofs-used-to-delete-checks), [Blood](../languages/blood/type-system.md#refinements-and-check-elision) |
| 32 | Constant construction discharges invariants; error row disappears | [Ship](../languages/ship/type-system.md#ensure-invariants), [Blood](../languages/blood/type-system.md#a-refinement-in-a-type-on-a-constant-claimed) |
| 33 | Diagnostics name the obligation that was not proved and how to discharge it (the guard, mask or type that would prove it), applied by `--fix` | [Blood](../languages/blood/type-system.md#contracts-requires-and-ensures-real) |
| 34 | Report counts of checks proved away vs left (`profile --prove`) | [Blood](../languages/blood/type-system.md#refinements-and-check-elision) |
| 35 | Hash deltas as values, testable (`content_changed`, `def_sig_changed`, `closure_changed`) | [Ship tooling](../languages/ship/tooling.md#the-hash-ladder) |
| 36 | Fail-closed verified merges (sealed commit token) as the shape of a verified deploy | [Ship tooling](../languages/ship/tooling.md#verified-squash-merges) |
| 37 | Hermetic `ensures` (no effects provided or handled) | [Ship metaprogramming](../languages/ship/metaprogramming.md) |
| 38 | Hash-cached pure tests; `IO` tests never cached | [Unison](../languages/unison/tooling.md#3-testing) |
| 39 | Property tests from effects (`Each`, `Random`) with corner cases first | [Unison](../languages/unison/tooling.md#3-testing) |
| 40 | Interpreter/native parity runs (`--mode both`) | [Ship tooling](../languages/ship/tooling.md#testing) |
| 41 | `extern` as a service so the trust boundary shows in the effect row | [Blood effects](../languages/blood/effects.md#ffi-is-an-effect-extern-service-real) |
| 42 | Fault-injecting handlers as the reconciler test model, including crash-cut sweeps through a simulated disk | [Blood effects](../languages/blood/effects.md#fault-injection-real) |
| 43 | Constraint algebra as type algebra; subsumption by implication (SMT in place of hand-written givens) | [Iron](../languages/scala3/metaprogramming.md#62-iron-refinement-types-from-inline) |
| 44 | Failing expression's source attached to every failed obligation | [C# `CallerArgumentExpression`](../languages/csharp/metaprogramming.md) |
| 45 | User predicates (`TypeIs`) whose bodies must prove the claim | [Python](../languages/python/type-system.md) |
| 46 | Translator's accepted subset as a refinement type or as an `Unknown` verdict naming the node | [C# Questions](../languages/csharp/metaprogramming.md) |
| 47 | Phase in every function type, so creating infrastructure at runtime or calling a deploy-only method is a type error | [Wing phases §3](../languages/wing/phases.md#3-what-the-compiler-rejects) |
| 48 | Least-privilege policy inferred per closure from the operations it calls (transitively, via a per-class map) | [Wing phases §6.3–6.4](../languages/wing/phases.md#63-lift-qualification) |
| 49 | Operation → policy mapping owned by the resource (`onLift`), derived or checked rather than hand-written | [Wing phases §6.5](../languages/wing/phases.md#65-onlift-from-operations-to-iam-and-environment) |
| 50 | Local emulator that enforces the derived policy, so tests double as policy tests | [Wing phases §8](../languages/wing/phases.md#8-the-simulator), [§9](../languages/wing/phases.md#9-tests-are-inflight) |
| 51 | A scoped, named escape hatch (`lift {obj: [ops]} {…}`) whose operations are checked, listed in the verdict as an assumption about its body | [Wing phases §6.7](../languages/wing/phases.md#67-explicit-lift-blocks) |
| 52 | A decidable difference-constraint prover as the fast path for bounds and overflow, before SMT | [Blood type-system](../languages/blood/type-system.md#how-checks-are-discharged-inferred) |
| 53 | One rule per refined type, giving a trapping constructor `T(x)`, a derived `T.check(x)` returning an option, and a predicate derivers reuse in parsers | [Blood type-system](../languages/blood/type-system.md#refined-types-in-std-real) |
| 54 | Seeded, shrinking, replayable property tests, deterministic schedules and model checking over one choice tape | [Blood tooling](../languages/blood/tooling.md#testing) |
| 55 | Ownership or value semantics as the aliasing proof: `&T` is a value, `&mut T` a (current, final) pair, so VCs stay heap-free | [Rust §1](../languages/rust/verification.md#1-why-ownership-helps-a-prover), [Move](../languages/move/verification.md#why-ownership-makes-the-verification-conditions-simpler), [SPARK §9](../languages/spark/verification.md#9-ownership-lets-the-prover-ignore-the-heap) |
| 56 | Translate mutating code to pure functions with backward functions, and prove it in the same kernel as everything else | [Aeneas](../languages/rust/verification.md#9-aeneas-why-ownership-makes-a-pure-translation-possible) |
| 57 | Linear ghost permissions (`tracked PointsTo`) whose linearity the ordinary borrow checker enforces; a candidate shape for capabilities | [Verus](../languages/rust/verification.md#tracked-linear-ghost-state) |
| 58 | `spec` / `proof` / `exec` modes with call rules and erasure, as a model for stage separation | [Verus](../languages/rust/verification.md#three-function-modes) |
| 59 | Erasure check: the verified function minus ghost code equals the shipped one | [Creusot](../languages/rust/verification.md#the-erasure-check) |
| 60 | `--no-cheating`: refuse every assumption outside a transitively closed, named trusted set; trust a signature but keep its body checked | [Verus](../languages/rust/verification.md#what-verus-trusts) |
| 61 | An executable semantics (an interpreter that checks the language's rules) shipped before the optimizer, doubling as a test oracle for `unsafe`/FFI | [Miri, Tree Borrows, MiniRust](../languages/rust/verification.md#4-executable-aliasing-models-miri-stacked-borrows-tree-borrows) |
| 62 | Bounded model checking as an engine whose passing harness is `Checked`; counterexamples replayed as unit tests | [Kani](../languages/rust/verification.md#10-kani-bounded-model-checking-and-the-standard-library-effort) |
| 63 | Contract phrasing as a performance concern for checkers (rewrite specs for the solver) | [verify-rust-std](../languages/rust/verification.md#verifying-the-rust-standard-library) |
| 64 | Absence of run-time errors (AoRTE) as a named default target, with defensive checks turned into preconditions | [SPARK §3](../languages/spark/verification.md#3-absence-of-run-time-errors), [levels](../languages/spark/levels.md#silver-absence-of-run-time-errors) |
| 65 | Executable contracts with a per-boundary rule for mixing proof and tests | [SPARK §11](../languages/spark/verification.md#11-executable-contracts-and-hybrid-verification) |
| 66 | Assertion levels with dependencies for ghost code (`Gold` depends on `Silver`; `Static` never runs); a binary-level check that no ghost code shipped | [SPARK §7](../languages/spark/verification.md#7-ghost-code-and-assertion-levels) |
| 67 | A per-check proof report with technique and prover attribution, step bounds, cache provenance and "why the prover stopped"; SARIF output | [SPARK §13](../languages/spark/verification.md#13-the-proof-report-as-an-auditable-artifact) |
| 68 | A published, tagged assumption list, made data by having each verdict name the tags it relies on | [SPARK §14](../languages/spark/verification.md#14-the-trusted-base-and-the-assumptions-list) |
| 69 | Justifications with category, reason and reviewer, which fail the run once they justify nothing | [SPARK §12](../languages/spark/verification.md#12-justifying-what-is-not-proved) |
| 70 | Counterexamples confirmed by executing the code (or fuzzing) before they are shown | [SPARK §10](../languages/spark/verification.md#10-counterexamples) |
| 71 | Diagnostics that name the invariant or contract to add ("possible fix: loop at line 23 should mention Med in a loop invariant") | [SPARK §3](../languages/spark/verification.md#3-absence-of-run-time-errors) |
| 72 | A named assurance ladder (stone → platinum), declared per module and held in CI | [SPARK levels](../languages/spark/levels.md) |
| 73 | `Global`/`Depends` with abstract state as a generated, checked access list and information-flow contract; a shape for IAM rows | [SPARK effects](../languages/spark/effects.md#global-data-effects-as-a-checked-list) |
| 74 | Step-bounded solver runs for reproducible verdicts | [SPARK §1](../languages/spark/verification.md#1-pipeline) |
| 75 | Exact error specifications (`aborts_if` iff) with partial as an explicit opt-out | [Move](../languages/move/verification.md#aborts_if-is-a-biconditional) |
| 76 | Invariants per module cluster, so modules written later cannot break a proved invariant | [Move](../languages/move/verification.md#global-invariants) |
| 77 | Struct invariants that hold at pack/unpack, with "end of mutation" defined by the borrow rules | [Move](../languages/move/verification.md#struct-invariants-mutation-is-unpack-and-repack) |
| 78 | Behavioral predicates and per-parameter frames for higher-order, effectful code (`requires_of<f>`, `modifies_of<f>`) | [Move](../languages/move/verification.md#higher-order-specifications-move-24) |
| 79 | `--check-inconsistency`: inject an impossible assertion per target to expose vacuous specs | [Move](../languages/move/verification.md#timeouts-and-proof-engineering) |
| 80 | Mechanical spec inference plus an agent, judged by withheld mutants and a list of rejected cheats | [Move](../languages/move/verification.md#spec-inference-and-agents) |
| 81 | A verifier that re-checks the shipped artefact so the compiler leaves the TCB (for safety) | [Move](../languages/move/verification.md#the-bytecode-verifier-as-a-second-line) |
| 82 | Monomorphize before SMT; race solver seeds | [Move](../languages/move/verification.md#monomorphization) |
| 83 | Requirements traced to their enforcement in the spec file (`Formally Verified via …` vs `Audited`) | [Move](../languages/move/verification.md#what-is-specified-in-practice) |
| 84 | Proofs as erased values beside data, at zero run-time cost, for code whose algorithm differs from its spec | [ATS](../languages/ats/verification.md#programming-with-theorem-proving) |
| 85 | A pluggable external solver over exported constraints, behind a decidable built-in fragment | [ATS](../languages/ats/verification.md#external-solvers-z3) |
| 86 | Record every unproved axiom (`praxi`, casts) the way Lean records axioms; ATS shows what happens without it | [ATS](../languages/ats/verification.md#the-trusted-base-and-its-holes) |
| 87 | Effect rows as the always-on first verification layer (`total` = terminates, no exceptions, no state) | [Koka §2–3](../languages/koka/verification.md#2-totality-and-divergence-as-a-specification) |
| 88 | Resource claims (`fip`, `fbip`, `tail`, `zero_alloc`) as verdicts conditional on uniqueness, not warnings | [Koka §4](../languages/koka/verification.md#4-fip-and-fbip-checked-allocation-claims), [OxCaml](../languages/oxcaml/verification.md#proofs-about-ocaml-programs) |
| 89 | Correct-by-calculation optimizations derived from spec laws (TRMC, TRMReC) | [Koka §7](../languages/koka/verification.md#7-equational-reasoning-as-a-design-method) |
| 90 | Mechanize the core calculus early (System C in Coq); keep a typed core checked after each pass | [Effekt](../languages/effekt/verification.md#the-coq-mechanization) |
| 91 | Laws compiled into artefacts for an external tester or prover (`law_?` + `ocamllaws extract`) | [OxCaml](../languages/oxcaml/verification.md#laws-in-oxcaml) |
| 92 | Model-based random tests generated from interface specs (Ortac/QCheck-STM) | [OxCaml](../languages/oxcaml/verification.md#specifications-next-to-the-code-gospel) |
| 93 | Lamport-style safety definitions ("safe even when preconditions are violated") as the language's stated claims | [Hylo](../languages/hylo/verification.md#safety-vocabulary) |
| 94 | Borrow checking as an abstract interpreter whose rules read as operational semantics, with ghost instructions erased before codegen | [Hylo](../languages/hylo/verification.md#the-borrow-checker-as-abstract-interpretation) |
| 95 | `unsafe expr` as a grep-able audit surface for everything unchecked | [Swift §2](../languages/swift/verification.md#2-auditing-unsafety-strict-memory-safety) |
| 96 | A trust report that lists axioms, disabled kernel checks *and* evaluators used (Rocq misses the last, Lean has no disabled checks) | [Rocq flags](../languages/rocq/verification.md#flags-that-switch-checks-off), [Rocq options](../languages/rocq/verification.md#options-and-questions) |
| 97 | An `-axiom-free` checker mode that exits nonzero on any axiom, admitted proof, disabled check, UIP or rewrite rule | [Rocq `rocqchk`](../languages/rocq/verification.md#rocqchk) |
| 98 | A second checker that shares no code with the kernel; or a checker proved correct against a formal model of the theory (MetaRocq), knowing what it still assumes | [Rocq MetaRocq](../languages/rocq/verification.md#metarocq-a-verified-model-of-the-kernel) |
| 99 | A public critical-bugs list per entry: component, introduced, affected releases, checker impact, finder, exploit as a regression test | [Rocq critical bugs](../languages/rocq/verification.md#the-critical-bugs-list-as-evidence-about-the-tcb) |
| 100 | A minimal kernel for agent-produced proofs, with convenience features disabled or re-checked; termination checking outside the kernel | [Rocq options](../languages/rocq/verification.md#options-and-questions) |
| 101 | External solvers behind verified certificate checkers (SMTCoq, Micromega), and hammer reconstruction from the premises used (CoqHammer) | [Rocq hammers](../languages/rocq/verification.md#hammers-and-smt-with-checkable-certificates) |
| 102 | Interaction trees as the semantics of effects and handlers, with equivalence up to silent steps as the equational theory | [Rocq effects §4](../languages/rocq/effects.md#4-interaction-trees) |
| 103 | Separation logic as a library with an interactive proof mode (Iris), or as a checked specification language with inferred frames (Pulse) | [Rocq memory §14](../languages/rocq/memory.md#iris-separation-logic-as-a-library), [F* memory](../languages/fstar/memory.md#pulse-aliases-are-free-permissions-are-not) |
| 104 | Reverse-dependency CI with overlays as the stability contract for proof libraries | [Rocq tooling](../languages/rocq/tooling.md#ci-of-reverse-dependencies-as-a-stability-mechanism) |
| 105 | Holes as syntax with an editor and agent protocol: goal and context (with quantities), case-split, add-missing, make-lemma, search, generate-definition | [Idris 2 §3](../languages/idris2/verification.md#3-interactive-hole-driven-development), [Agda §2](../languages/agda/verification.md#2-holes-and-interactive-development) |
| 106 | Negative tests in source: blocks that must fail to check | [Idris 2 `failing`](../languages/idris2/verification.md#failing-blocks-as-negative-tests), [LH `fail`](../languages/haskell/liquid-haskell.md#aliases-holes-and-failing-specs) |
| 107 | A coinfective per-module safety flag as a coarse layer above per-theorem axiom lists | [Agda `--safe`](../languages/agda/verification.md#--safe-and-flag-infectivity) |
| 108 | Decisions that carry proofs (`Dec` with a computing Boolean part and a proof part) | [Agda §1](../languages/agda/verification.md#decisions-carry-proofs) |
| 109 | A small VC generator separated from an untrusted elaborator, unifier and tactics | [F* Core](../languages/fstar/verification.md#core-the-2026-move-to-a-smaller-checker) |
| 110 | A switch that forbids every `assume`/`admit` (`--report_assumes error`) | [F* §2](../languages/fstar/verification.md#2-the-trusted-computing-base) |
| 111 | Tactics that canonicalize goals before SMT (AC normal form, bit vectors, framing) | [F* §4](../languages/fstar/verification.md#4-meta-f-tactics-when-smt-is-not-enough) |
| 112 | Per-goal SMT queries, context pruning on by default, small rlimits, no recorded hints | [F* instability](../languages/fstar/type-system.md#what-changed-in-2026) |
| 113 | Rubrics: dependently typed interfaces an agent must implement; erased comparison functions with an instrumented copy, so complexity bounds are part of the type | [F* §6](../languages/fstar/verification.md#6-ai-assisted-proof) |
| 114 | `function … by method`: a pure spec and an efficient body proved equal, only the body compiled | [Dafny §1](../languages/dafny/verification.md#1-contracts-in-one-example) |
| 115 | Ghost inference with one erasure rule, giving specs infinite sets, unbounded quantifiers and coinduction for free | [Dafny §2](../languages/dafny/verification.md#2-ghost-code-and-erasure) |
| 116 | Source-level trigger selection with warnings for no trigger and likely matching loops | [Dafny §5](../languages/dafny/verification.md#5-quantifiers-and-triggers) |
| 117 | Resource counts, seed and name mutation, coefficient-of-variation gates in CI; list batches that verify under some mutations only | [Dafny §9](../languages/dafny/verification.md#what-dafny-offers) |
| 118 | Hiding as a language feature: `opaque`, `hide *`, `assert … by`, opaque blocks, `provides`-only exports | [Dafny §4](../languages/dafny/verification.md#4-controlling-what-the-solver-sees) |
| 119 | An audit report checked into the repository and diffed in CI; library artefacts that record the options they were verified with | [Dafny §11](../languages/dafny/verification.md#11-auditing-how-a-project-knows-what-is-proved) |
| 120 | Vacuity and redundancy warnings from unsat cores | [Dafny §10](../languages/dafny/verification.md#proof-dependencies-vacuity-and-redundancy) |
| 121 | `expect`: an assumption to the verifier, a run-time check in compiled code, for externs | [Dafny §10](../languages/dafny/verification.md#expect-assumptions-checked-at-run-time) |
| 122 | Generate solver prelude axioms from proved models instead of writing them | [Dafny §8](../languages/dafny/verification.md#8-the-pipeline-and-the-trusted-base) |
| 123 | Verification-guided development: an executable model in the prover, differential random testing of the native code against it, a release gate on both | [Cedar §1](../languages/cedar/verification.md#1-verification-guided-development) |
| 124 | Analyses shipped with sound *and* complete theorems, and a theorem that every accepted input is analysable (`compile_well_typed`), so "unknown" cannot occur | [Cedar §6](../languages/cedar/verification.md#soundness-and-completeness-theorems) |
| 125 | Ground constraints from a finite footprint instead of quantified axioms | [Cedar §6](../languages/cedar/verification.md#ground-hierarchy-constraints-instead-of-quantifiers) |
| 126 | Judge each language feature by prover model, validator soundness and SMT decidability before accepting it | [Cedar §7](../languages/cedar/verification.md#7-what-the-language-gave-up-for-decidability) |
| 127 | Least privilege as two containments, checked by `implies?` both ways, plus a "no new access" deploy gate | [Cedar policies-as-types §5–6](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment) |
| 128 | Compile each closure's row to a policy template; link resource ARNs at deploy | [Cedar policies-as-types §3](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time) |
| 129 | Generate typed SDK operations and their operation → action facts in one build step from the Service Authorization Reference, marking hand-filled entries as assumed | [Cedar policies-as-types §2.2](../languages/cedar/policies-as-types.md#22-where-the-action-sets-come-from) |
| 130 | Access Analyzer's `CheckNoNewAccess` as an external oracle for generated IAM | [Cedar aws-iam §5](../languages/cedar/aws-iam.md#custom-policy-checks) |
| 131 | Inductive invariants as three bounded queries, plus mechanical strengthening search | [TLA+ inductive invariants](../languages/tla/verification.md#inductive-invariants-unbounded-proofs-with-a-bounded-checker) |
| 132 | One spec through simulation, BMC, explicit-state search and a kernel proof, trust recorded per external decision (`--trust-smt`) | [TLA+ Veil](../languages/tla/verification.md#quint-and-lean-proofs-through-veil) |
| 133 | `Checked` verdicts that name their bound: constants, depth, constraints, symmetry, fingerprint-collision probability | [TLA+ verdicts](../languages/tla/verification.md#what-each-verdict-means) |
| 134 | Reachability observations and scenario coverage beside every invariant | [TLA+ observations](../languages/tla/verification.md#reachability-observations-and-witnesses), [P scenarios](../languages/p/verification.md#scenario-coverage-fest-master-only) |
| 135 | Differential testing of the verification engines against each other | [TLA+ verification](../languages/tla/verification.md#what-each-verdict-means) (FuzzTLA) |
| 136 | Trace validation of deployed runtimes' logs against the model, run in CI | [TLA+ trace validation](../languages/tla/verification.md#trace-validation) |
| 137 | Tests generated from the model checker's state graph | [TLA+ practice](../languages/tla/practice.md#mongodb-2020) |
| 138 | ITF-style canonical JSON traces recording each action and nondeterministic pick | [TLA+ model-based testing](../languages/tla/verification.md#model-based-testing) |
| 139 | Specs as observers over the effect stream, `hot`/`cold` liveness, the same observers run over production logs | [P monitors](../languages/p/verification.md#monitors-safety-and-liveness), [PObserve](../languages/p/verification.md#pobserve-the-same-monitors-on-production-logs) |
| 140 | A built-in "every message handled, no deadlock" obligation | [P built-ins](../languages/p/verification.md#built-in-properties) |
| 141 | Assume-guarantee checking with refinement tests between a component and its abstraction | [P compositional](../languages/p/verification.md#compositional-checking-abstractions-and-refinement) |
| 142 | Refinement reflection with proof by logical evaluation instead of fuel and quantified axioms | [LH §5](../languages/haskell/liquid-haskell.md#5-refinement-reflection-and-ple-haskell-as-a-theorem-prover) |
| 143 | Liquid inference from qualifiers for local binders, exported holes defaulting to `true`; qualifiers generated from effect rows for IAM facts (question on the page) | [LH §3](../languages/haskell/liquid-haskell.md#liquid-type-inference-what-is-inferred-vs-annotated), [LH questions](../languages/haskell/liquid-haskell.md#questions-it-raises) |
| 144 | Termination as the price of sound refinements wherever evaluation can be skipped (laziness, thunks, effects that may not run) | [LH §4](../languages/haskell/liquid-haskell.md#the-fix-stratification-by-termination) |
| 145 | Compile-time claims about generated code (equalities after optimisation, absence of a type) | [Haskell §6](../languages/haskell/verification.md#6-inspection-testing-checking-the-optimiser) |
| 146 | Property tests with integrated shrinking and state-machine models in the same toolchain as proofs; class laws declared so tests are generated | [Haskell §2–3](../languages/haskell/verification.md#2-property-based-testing) |
| 147 | Lift the reference interpreter so the verifier is the interpreter on symbolic inputs; type-driven merging with symbolic unions | [Rosette §3–4](../languages/racket/rosette.md#3-a-solver-aided-dsl-write-an-interpreter-get-a-verifier) |
| 148 | A declared finitization policy (sound with `assert`, complete with `assume`) reported with the verdict | [Rosette §5.2](../languages/racket/rosette.md#52-termination-and-finitization) |
| 149 | A symbolic profiler (terms, union sizes, merge cases per function) | [Rosette §6](../languages/racket/rosette.md#6-performance-pitfalls-and-the-symbolic-profiler) |
| 150 | Blame as the verdict format for run-time checks; contracts that double as generators for `Sampled` verdicts | [Racket §2](../languages/racket/verification.md#2-contracts-as-run-time-evidence) |
| 151 | Security properties by construction: an abstract type for every syntax the program emits (HTML, SQL, URLs, CSS), strings entering only through escaping or policy-checked functions | [Ur/Web §1](../languages/urweb/verification.md#1-what-the-types-guarantee-by-construction) |
| 152 | Policies as queries over the program's own schema, checked against every path by symbolic execution and a small prover, with no program annotations; usable as a declared upper bound for inferred IAM | [UrFlow](../languages/urweb/verification.md#4-urflow-static-checking-of-sql-policies) |
| 153 | Give the core calculus meaning by elaboration into a proof assistant, and build its laws into definitional equality so generic code carries no proofs | [Featherweight Ur](../languages/urweb/verification.md#3-featherweight-ur-in-coq) |
| 154 | Target restrictions ("no closure survives to run time") as checked properties in signatures, not late optimiser failures | [Ur/Web runtime §3](../languages/urweb/runtime.md#3-heuristic-compilation-well-typed-but-not-compilable) |
| 155 | A target-translation theorem ("normal forms are exactly one SQL query") with an effect (`wild`) marking code the target cannot run | [Links §1–2](../languages/links/verification.md#2-the-calculi-and-their-theorems) |
| 156 | A maintained table of where the implementation departs from its proved calculus; soundness fixes on by default | [Links §3](../languages/links/verification.md#3-where-the-implementation-departs-from-the-theory) |
| 157 | One law declaration that feeds a proof attempt and, until proved, a packaged property test | [PureScript](../languages/purescript/verification.md#options-this-suggests) |
| 158 | Partiality visible in types (`Partial`), extended to divergence | [PureScript §1.2](../languages/purescript/verification.md#12-coverage-and-partial) |
| 159 | Classify every checker by the error it may make (no false "yes" vs no false alarm) and map that to the verdict it may grant | [Elixir §1](../languages/elixir/verification.md#1-dialyzer-success-typings), [CUE §2](../languages/cue/verification.md#limits-of-the-implementation) |
| 160 | Soundness relative to the runtime's own checks, with existing checks licensing static types (strong arrows) | [Elixir §2, §6](../languages/elixir/verification.md#2-the-type-system-as-a-verifier) |
| 161 | Systematic interleaving exploration over a small instrumentable set of shared-state primitives | [Elixir §4](../languages/elixir/verification.md#4-concuerror-systematic-concurrency-testing) |
| 162 | Turn unchecked optimiser assertions (`@assume_effects`, `@inbounds`) into proof obligations; expose inferred effects as guarantees a caller can require | [Julia §4](../languages/julia/verification.md#4-unchecked-assertions), [Julia effects §5](../languages/julia/effects.md#5-the-compilers-effect-analysis) |
| 163 | An undecidable relation kept usable by a decidable fragment measured to cover real code | [Julia §3](../languages/julia/verification.md#3-formal-models-of-the-language) |
| 164 | Check each generated fragment when it is built, at the generator's call site; formalize the staging rules even where programs are unverified | [Terra §1–2](../languages/terra/verification.md#1-what-was-formalized) |
| 165 | Separate "named by content" from "produced by this recipe" in every verdict that rests on a cached or substituted artefact | [Nix §1](../languages/nix/verification.md#1-what-nix-verifies) |
| 166 | Reproducibility checked by independent rebuild; integration tests as derivations cached by the hash of their closure | [Nix §1–2](../languages/nix/verification.md#reproducibility-is-checked-by-rebuilding) |
| 167 | "At least as strict as" as a first-class relation: schema evolution and policy containment from one primitive | [CUE §2](../languages/cue/verification.md#2-subsumption-is-it-at-least-as-strict) |
| 168 | Opposite-direction compatibility for operations: inputs may widen, outputs may narrow; a gate for resource-API evolution | [CUE functions](../languages/cue/verification.md#function-signatures-need-both-directions) |
| 169 | Executable examples with claimed outcomes in the language specification | [CUE §4](../languages/cue/verification.md#4-tests) |
| 170 | Security contexts that close escape hatches per dependency, so effect types are trustworthy permissions | [Flix effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) |
| 171 | An effect lock: hashed type-and-effect signatures per dependency function, failing CI when one widens; the same shape as a deploy-time permission diff | [Flix tooling](../languages/flix/tooling.md#effect-locks-experimental) |
| 172 | Narrow checks (termination, tail position, redundancy, stratification) reported only as errors | [Flix verification](../languages/flix/verification.md#what-the-compiler-checks) |
| 173 | Static stratification of logic programs built at run time | [Flix datalog §7](../languages/flix/datalog.md#7-stratified-negation) |

---

## 6. Contradictions and gaps noticed in the inputs

| Where | What |
| --- | --- |
| [design §3](../design.md#3-principles) vs [Ship domain](../languages/ship/domain.md) | Four grades are "adopted from Ship's `Domain.Prove`", but Ship's page says the library is prose only and "How `Prove` reaches `Proved` … is not documented". |
| [Bend verification](../languages/bend2/verification.md#the---verdict-kernel) | Calls `bend2/bend.ts` "the kernel" (human-written) and also says the BendTT Lean file is "the kernel" while `bend.ts` "has no proof". Two things share the word. |
| [Rattle What we leave](../languages/rattle/verification.md#what-we-leave) | "No SMT" — yet AnTT's `grind` is congruence closure + `omega` (Nelson–Oppen), and Lean's page calls the same shape "SMT-style". The distinction is external solver vs in-kernel. |
| [design §10](../design.md#10-verification-engines) vs [Lean What we take](../languages/lean4/verification.md#what-we-take) | §10's prover emits SMT-LIB; the Lean page proposes `grind` as "the shape of our automation" with kernel terms out. |
| [TS runtime](../languages/typescript-effect/runtime.md) vs [README](../README.md) | TS page: `Wire.ts` and `crates/symbolic/ports/` not in the checkout; README places them on branch `symbolic-compat`. |
| [Ship type-system](../languages/ship/type-system.md#ensure-invariants) | `ensures` postconditions exist, but "the book never shows one being proved". |
| [Blood](../languages/blood/type-system.md#what-is-not-shown) | Whether `ensures` is proved at the definition or only assumed at call sites is unknown; std has only 8 `ensures`, apps none. The site's "3 checks proved away" caption is the only public count of elided checks. |
| [Wing phases §6.7](../languages/wing/phases.md#67-explicit-lift-blocks) | Issue #7199 says the documented `lift {…} {…}` syntax is deprecated; the compiler and tests at `bedcb17` accept exactly that syntax. |
| [Wing overview](../languages/wing/overview.md) vs [effects §6](../languages/wing/effects.md#6-permissions-as-an-inferred-effect) | "Least privilege from method names" holds on `tf-aws` and `sim`; on `tf-gcp`/`tf-azure` least privilege is tracked in open issues (#5598). |
| [SPARK §9](../languages/spark/verification.md#9-ownership-lets-the-prover-ignore-the-heap) vs [Rust §1, §8](../languages/rust/verification.md#8-prusti-viper-and-pledges) (added with Batch A) | One mechanism, two names. SPARK's UG calls `At_End_Borrow` a **prophecy variable** "without look-ahead"; the CAV 2020 paper that introduced it calls the same annotations **pledges**, after Prusti. The Rust page separates the two (Prusti's `after_expiry` pledge vs Creusot's `^x` prophecy) and calls a pledge "a prophecy written from the other end of time". §2.4 and §3.15 follow the Rust page's terms. |
| [Rust §3](../languages/rust/verification.md#3-rustbelt-a-semantic-model-of-the-type-system) vs [Move prophecies](../languages/move/verification.md#prophecies-default-model-in-2026) and [Creusot](../languages/rust/verification.md#prophecies-and-why-they-need-ids) | RustHornBelt "proved the prophecy encoding of `&mut` … sound", yet Creusot's implementation needed a borrow-id fix and Move's prophecy model "has not been systematically audited". The proof covers a calculus; it does not transfer to either tool's encoding. |
| [Move overview](../languages/move/overview.md) vs [Move trust table](../languages/move/verification.md#trust) | The overview says bytecode verification keeps "the source compiler [out of] the trusted computing base"; the verification page's table answers "No" for safety and "Yes" for proofs, because the prover checks the compiler's bytecode against source-level specs. Both are right; the claim needs its qualifier. |
| [Move overview](../languages/move/assessment.md#specifications-live-next-to-code) vs [Move timeouts](../languages/move/verification.md#timeouts-and-proof-engineering) | Specs are checked "with response times comparable to type checkers and linters" (2026 paper), while the default limit is 40 s per condition and the guide warns that a counterexample "can also mean that the solver gave up". |
| [Rust §2](../languages/rust/verification.md#safe-vs-unsafe) vs [Rust, What Verus trusts](../languages/rust/verification.md#what-verus-trusts) | Verus: "If the program verifies, then it is memory safe … there is no staggered notion of correctness"; the same guide's trust list includes proc macros ("Verus does not prevent such shenanigans"), `external_body`, and vstd's assumed std specs. |
| [Koka §2](../languages/koka/verification.md#2-totality-and-divergence-as-a-specification) | MSFP 2014's Theorem 4 says no `div` means termination; the stdlib's own handler runtime calls `pretend-decreasing` on every resumption, so the property holds for user code only if that runtime is right. |
| [Effekt trust](../languages/effekt/verification.md#trust-in-the-implementation) | A typed Core checker was introduced in v0.56.0 and moved behind a debug flag in v0.57.0, so the "typed Core checked after every pass" option the page proposes is not what ships. |
| [ATS overview](../languages/ats/overview.md) vs [ATS verification](../languages/ats/verification.md#the-trusted-base-and-its-holes) | The overview calls ATS the one shipping language with "machine-checked proofs about pointers" in a GC-free language; the verification page shows those proofs rest on unrecorded `praxi` and casts, and that library data structures (`dllist`) are implemented by casts behind an axiomatized interface. |
| [OxCaml laws](../languages/oxcaml/verification.md#laws-in-oxcaml) | `law_?` declarations are serialized into `.cmx`/`.cmo` for an extraction tool, but no documentation names the intended consumer (testing or proving); the page marks the reading of `?` as conjecture unverified. |
| [SPARK §15](../languages/spark/verification.md#15-comparison-with-other-contract-verifiers) | Its Dafny and Rust columns are "summaries from general knowledge, not re-read"; against the Rust page, the "Trust: Tools + solver" cell omits Aeneas, whose proofs end in the Lean kernel. Re-checked against the Dafny pages with Batch B: the Dafny column holds (Boogie → Z3, dynamic frames, tools + Z3, AWS authorization), except that "Run-time execution of specs: No" omits `expect` and the experimental `--test-assumptions`, which execute assumptions at run time. |
| [Dafny §9](../languages/dafny/verification.md#how-big-the-problem-is), [Dafny §12](../languages/dafny/verification.md#12-verification-time-at-scale) vs [Cedar §1](../languages/cedar/verification.md#from-dafny-to-lean) (added with Batch B) | Size of Cedar's Dafny model: the Dafny page gives "~3,200 lines" (2023); the Cedar page, quoting RFC 32, gives "~6,000 lines of modeling code" plus a "~2,000 LOC" validation soundness proof. The Dafny page's timing (115 s Dafny vs 62 s Lean, POPL'24 SRC abstract) and the Cedar page's "185 seconds" for all Lean proofs and models (2024 blog) measure different things and are not in conflict. |
| [Cedar §1](../languages/cedar/verification.md#from-dafny-to-lean) | Internal: the 2024 Lean blog and the FSE paper give different figures for the same period (5 vs 7 µs, or 6 vs 10 µs, per differential-testing input; 185 s vs "about 3 minutes"; different Rust LOC splits). The page records both. |
| [Cedar §6](../languages/cedar/verification.md#what-is-trusted) | The 2025 announcement says "The underlying SMT solver constructs a mathematical proof to verify this"; the code read has no reconstruction of cvc5 proofs into Lean, so cvc5's `unsat` is trusted. |
| [TLA+ practice](../languages/tla/practice.md#aws-20242025) vs [P PObserve](../languages/p/verification.md#pobserve-the-same-monitors-on-production-logs) | The TLA+ page calls PObserve "trace validation"; the P page says PObserve checks only that logs satisfy the `spec` monitors and "never checks that the implementation's behaviour matches the model's machines". TLA+ trace validation checks logs against the spec's next-state relation, so the two are different strengths; §3.19 follows the P page. The TLA+ page also marks its AWS 2024/2025 details "unverified" (from search excerpts). |
| [P PVerifier](../languages/p/verification.md#what-pverifier-accepts) vs [P trust](../languages/p/verification.md#trust) | Internal: the checked and proved models differ (PVerifier rejects `new`, `receive`, `while`, `seq`), and PVerifier treats `int` as unbounded while PChecker uses 64-bit `long`, so a property proved by one engine and checked by another is not about the same program. |
| [Rocq verification](../languages/rocq/verification.md#the-critical-bugs-list-as-evidence-about-the-tcb) | Internal arithmetic: "about 110" entries, "106 with a 'fixed in' field", and "Not fixed: 5". The counts are approximate on the page. |
| [F* §2](../languages/fstar/verification.md#core-the-2026-move-to-a-smaller-checker) vs the matrix's "Kernel / TCB" column | F*'s Core is called "a small, self-contained basis for a more trustworthy core" in its own docs, while the same page says it is "not a Lean-style kernel" (~59k lines, emits SMT goals, some callbacks still dispatch to the elaborator). This page follows the second reading. |
| [Rattle overview](../languages/rattle/assessment.md#beside-lean-4-bend-2-f-dafny) vs [Dafny memory corrections](../languages/dafny/memory.md#corrections-applied-to-other-pages) | Rattle's comparison calls Z3 Dafny's "default"; the Dafny memory page corrects it: Z3 is "the only supported solver in practice" (Mariposa found cvc5 could not parse Dafny's queries). §3.3 and §3.18 follow the correction. |
| [Agda verification](../languages/agda/verification.md#--double-check-and-agda-core) vs [Rocq verification](../languages/rocq/verification.md#metarocq-a-verified-model-of-the-kernel) | Not a contradiction but a scale difference worth keeping: both projects have a re-checker inside the implementation (`--double-check`, `rocqchk`) and a separate formal core in progress or done (`agda-core` WIP; MetaRocq done for a model), and neither re-checker is independent code. |
| [Elixir §2](../languages/elixir/verification.md#2-the-type-system-as-a-verifier) (added with Batch C) | The 1.21 changelog says "proof assistants have been used to uncover bugs in the compiler and the type system"; the page found no public mechanized proof, and the LMCS 2026 theorems are on paper. The matrix row follows the page: paper proofs, mechanization unverified. |
| [Flix effects §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) vs [Flix tooling](../languages/flix/tooling.md#security-contexts) | The book's security contexts are `paranoid`, `plain`, `unrestricted`; the OOPSLA 2026 paper, known only from a search summary, names tiers "secure, trusted, unsafe" and reports 48 of 51 attacks preventable. The paper was not read; §3.14 uses the book's names and marks the number unverified. |
| [Flix laws](../languages/flix/verification.md#laws) | Internal: the principles text lists `law` among Flix's three-letter keywords, the website says traits "must specify a collection of laws", and the 2026 lexer has no `law` keyword. Laws are documentation. |
| [CUE §2](../languages/cue/verification.md#limits-of-the-implementation) | Internal: `cue help trim` says "It is guaranteed that the resulting files give the same output as before the removal" and also "There is currently no verification step". The "never a false yes" reading in §3.22 is the CUE page's reading of the code, not a documented guarantee. |
| [Ur/Web §4](../languages/urweb/verification.md#results-and-limits) vs [Ur/Web overview status](../languages/urweb/assessment.md#current-status-2026-12-20) | The manual calls `-iflow` too experimental to document, and no publication extends UrFlow after 2010; Nectry's 2026 research page cites it for "Security policies are mathematically verified before deployment". Whether Nectry's product uses `iflow` or a successor is not public (unverified on the page). §3.14 treats UrFlow as a research prototype. |
| [Links §3](../languages/links/verification.md#3-where-the-implementation-departs-from-the-theory) vs [Links memory corrections](../languages/links/memory.md#corrections-applied-to-other-pages) | The flag's name differs between sources: `--track-control-flow-linearity` in `core/basicsettings.ml`, `--control-flow-linearity` in CHANGES.md 0.9.8. The Links memory page also corrects `memory-concepts.md` and `perspectives/memory.md`, which present the POPL 2024 fix as shipped; this document says "off by default" throughout. |
| [Terra overview](../languages/terra/assessment.md#5-checked-when-built-compiled-when-needed) vs the PLDI 2013/2014 papers | The papers describe lazy type checking at compilation; since 2016 each fragment is checked when built. §3.6 and §4 follow the current behaviour. |
| [Nix §5](../languages/nix/verification.md#5-trust-and-the-bootstrap) | Guix's full-source bootstrap claims for 1.5.0 come from secondary coverage and are not verified on the page; §3.23 does not rely on them. |
| Gap (analysis) | No studied language attaches to each verdict both its logical axioms (Lean's `#print axioms`) and the environmental assumptions it relies on (SPARK's tagged list). Still open after Batch B; Rocq's `Print Assumptions` widens the logical side to disabled kernel checks, but not to evaluators or environment. Still open after Batch C; Nix adds a third kind of assumption a verdict could name (which artefact identity it rests on, §3.23), and Flix's security contexts a fourth (whether a dependency's types can be trusted), but no language joins them per verdict. |
| Gap (analysis) | No studied language checks a spec's *completeness* as part of the build; Move's withheld mutants do it in an evaluation, and Rattle's "must not prove" variants and ATS's reject fixtures test specs or types by hand. Narrowed with Batch B, not closed: Quint observations and P scenario monitors check *vacuity* (something interesting is reachable) as part of a run, and Dafny reports contradictory assumptions from unsat cores (opt-in); none checks that a spec says enough. TLA+-Bench's gold-spec comparison is again an evaluation. Unchanged by Batch C: CUE's executable spec examples test the language specification, not user specs. |
| Gap (analysis) | No Batch A language connects a checked access list (SPARK `Global`, Koka rows, Effekt capture sets, Verus tracked tokens) to a deployed cloud policy; Wing remains the only input that emits IAM from code. Still true after Batch B. Cedar supplies the checking half (decidable containment with sound and complete encodings) and documents AWS's tools on both sides (Zelkova and Access Analyzer check policies; Policy Autopilot infers them from SDK calls), but no studied *language* derives a policy from types and checks it. Narrowed with Batch C, not closed: Flix enforces effect signatures as permissions per dependency and locks them (not resource-scoped, no cloud policy); UrFlow proves code stays within declared policies (the checked direction, not inference); CUE checks containment with false negatives. |
| Gap (analysis, added with Batch B) | No studied language runs one specification through several engines and reports a single verdict that names the engine, the bound and the trust. Quint comes closest (simulator, Apalache, TLC, Lean via Veil, `--trust-smt`), with each engine reporting separately. Unchanged by Batch C. |
| Gap (analysis, added with Batch B) | No studied SMT verifier makes stability part of the verdict: Dafny measures variance in a separate command and F* in `--quake`; a `Proved` result does not say how close to its resource limit or how sensitive to seeds it was. Unchanged by Batch C, which has no SMT verifier. |
| Gap (analysis, added with Batch C) | Among the languages whose calculi are proved (Links, Flix, Elixir, Koka, Effekt, OxCaml, Ur), none checks its shipped implementation against the proof. Effekt's typed Core checker is the nearest and sits behind a debug flag; Links keeps a list of departures; Ur's elaborative semantics covers a core only. |
| Gap (analysis, added with Batch C) | No studied checker reports, as part of its verdict, which direction it may be wrong in. CUE says so in a code comment (`inexact`), Dialyzer in its design, JET in its README ([§3.22](#322-which-way-a-checker-may-be-wrong)). |

**Gaps after all 42.** The list above, restated with what narrowed each.

| Gap | State | What narrowed it |
| --- | --- | --- |
| Logical axioms and environmental assumptions per verdict | Open | Lean (axioms), SPARK (environment, prose), Rocq (disabled checks); Nix and Flix add kinds of assumption, not a join |
| Spec completeness as part of the build | Narrowed | Vacuity checks (Quint, P, Dafny); mutants only in evaluations (Move) |
| A language that derives cloud policy from types and checks it | Narrowed | Wing (inference, unchecked), Cedar (decided containment), Flix (enforced effect permissions with a lock), UrFlow (code within policies), CUE (best-effort containment) |
| One spec, several engines, one verdict naming engine, bound and trust | Narrowed | Quint (engines report separately) |
| Stability as part of an SMT verdict | Open | Dafny and F* measure it separately |
| Implementation checked against its proved calculus | Open (new) | Effekt's typed core behind a flag |
| Direction of error in the verdict | Open (new) | Stated informally by CUE, Dialyzer, JET |

**Resolved since** (re-checked against the rewritten Blood pages on 2026-12-20; Batch C closed none of the earlier gaps):

- Blood's `requires`/`ensures` are no longer "reserved keywords with no public use, with sketches only": std has ~200 `requires` and 8 `ensures`, apps 180 `requires`, and §2.2 now quotes real contracts and refined types.
- Blood's solver, trap behaviour and test caching are no longer Unknown or Claimed only: a difference-constraint prover (Inferred, medium), traps for unproved checks, and per-definition test verdicts are now on the Blood pages (§1, §3.3, §3.9).

---

## 7. Sources

Planning inputs
- [README.md](../README.md), [concepts.md](../concepts.md), [design.md](../design.md) (§1, §3, §6.1, §9, §10, open questions 4, 12, 19)

Verification pages (read in full)
- [lean4/verification.md](../languages/lean4/verification.md)
- [rattle/verification.md](../languages/rattle/verification.md)
- [bend2/verification.md](../languages/bend2/verification.md)

Other pages used
- Lean: [type-system.md](../languages/lean4/type-system.md) (axioms), [metaprogramming.md §5](../languages/lean4/metaprogramming.md#5-proof-by-reflection)
- Rattle: [metaprogramming.md](../languages/rattle/metaprogramming.md) (§3 derives, §12 reflection), [tooling.md](../languages/rattle/tooling.md) (layout, early cutoff, AI loop, demos), [runtime.md](../languages/rattle/runtime.md) (backend proof, `IsCompiledFrom`)
- Bend: [overview.md](../languages/bend2/overview.md)
- Ship: [type-system.md](../languages/ship/type-system.md#ensure-invariants), [runtime.md](../languages/ship/runtime.md#facts-proofs-used-to-delete-checks), [domain.md](../languages/ship/domain.md), [tooling.md](../languages/ship/tooling.md), [overview.md](../languages/ship/overview.md), [metaprogramming.md](../languages/ship/metaprogramming.md)
- Blood (no `verification.md`; all seven pages read in full after the 2026-12-20 rewrite): [type-system.md](../languages/blood/type-system.md#refinements-and-check-elision), [tooling.md](../languages/blood/tooling.md#testing), [effects.md](../languages/blood/effects.md), [overview.md](../languages/blood/overview.md), [memory.md](../languages/blood/memory.md#14-proofs-and-erasure), [runtime.md](../languages/blood/runtime.md), [metaprogramming.md](../languages/blood/metaprogramming.md)
- Unison: [tooling.md §3](../languages/unison/tooling.md#3-testing), [type-system.md](../languages/unison/type-system.md)
- Scala 3: [metaprogramming.md §6.2](../languages/scala3/metaprogramming.md#62-iron-refinement-types-from-inline)
- Zig: [type-system.md](../languages/zig/type-system.md), [metaprogramming.md](../languages/zig/metaprogramming.md)
- C# / F#: [type-system.md](../languages/csharp/type-system.md), [metaprogramming.md](../languages/csharp/metaprogramming.md), [runtime.md](../languages/csharp/runtime.md)
- Python: [type-system.md](../languages/python/type-system.md), [metaprogramming.md](../languages/python/metaprogramming.md)
- TypeScript + effect: [effects.md §17](../languages/typescript-effect/effects.md#17-the-problems-in-code), [type-system.md](../languages/typescript-effect/type-system.md), [runtime.md](../languages/typescript-effect/runtime.md), [tooling.md](../languages/typescript-effect/tooling.md)
- Wing (no `verification.md`; all eight pages read in full): [phases.md](../languages/wing/phases.md) (§3 errors, §6 lifting, §8 simulator, §9 tests, §11 Alchemy comparison), [effects.md §6](../languages/wing/effects.md#6-permissions-as-an-inferred-effect), [type-system.md §12](../languages/wing/type-system.md#12-soundness-summary), [tooling.md §3](../languages/wing/tooling.md#3-the-test-runner), [overview.md](../languages/wing/overview.md), [runtime.md](../languages/wing/runtime.md), [metaprogramming.md](../languages/wing/metaprogramming.md), [memory.md](../languages/wing/memory.md)

Batch A (integrated 2026-12-20; each language's `overview.md` and `verification.md` read in full, plus the pages listed)
- Rust: [verification.md](../languages/rust/verification.md) (primary: Verus, Creusot, Prusti, Kani, Flux, Aeneas, RustBelt, Miri, the std-verification challenge), [overview.md](../languages/rust/overview.md); [memory-concepts.md §12.10](../memory-concepts.md#1210-formal-verification)
- SPARK: [verification.md](../languages/spark/verification.md) (primary), [levels.md](../languages/spark/levels.md) (read in full), [overview.md](../languages/spark/overview.md), [effects.md](../languages/spark/effects.md#global-data-effects-as-a-checked-list) (`Global`, abstract state, `Depends`)
- Move: [verification.md](../languages/move/verification.md) (primary: MSL, prover pipeline, prophecies, inference, bytecode verifier, incidents), [overview.md](../languages/move/overview.md)
- ATS: [verification.md](../languages/ats/verification.md) (primary), [overview.md](../languages/ats/overview.md)
- Koka: [verification.md](../languages/koka/verification.md), [overview.md](../languages/koka/overview.md)
- Effekt: [verification.md](../languages/effekt/verification.md), [overview.md](../languages/effekt/overview.md), [effects.md §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)
- OxCaml: [verification.md](../languages/oxcaml/verification.md), [overview.md](../languages/oxcaml/overview.md)
- Hylo: [verification.md](../languages/hylo/verification.md), [overview.md](../languages/hylo/overview.md)
- Swift: [verification.md](../languages/swift/verification.md), [overview.md](../languages/swift/overview.md)
- Vale (no `verification.md`): [overview.md](../languages/vale/overview.md), [successor.md](../languages/vale/successor.md), [memory.md §14](../languages/vale/memory.md#14-proofs-and-erasure)
- Each Batch A `memory.md` "Corrections to other pages" was checked; none is aimed at this document.

Batch B (integrated 2026-12-20; each language's `overview.md` and `verification.md` read in full, plus the pages listed)
- Rocq: [verification.md](../languages/rocq/verification.md) (primary: kernel, `rocqchk`, flags, critical-bugs list, VM/native, certificates, MetaRocq, verified systems), [overview.md](../languages/rocq/overview.md), [effects.md §4–6](../languages/rocq/effects.md#4-interaction-trees) (interaction trees, Iris WP), [memory.md §14](../languages/rocq/memory.md#14-proofs-and-erasure) (Iris), [tooling.md](../languages/rocq/tooling.md#proof-repair-and-ai) (AI)
- Agda: [verification.md](../languages/agda/verification.md), [overview.md](../languages/agda/overview.md)
- Idris 2: [verification.md](../languages/idris2/verification.md), [overview.md](../languages/idris2/overview.md)
- F*: [verification.md](../languages/fstar/verification.md) (primary), [overview.md](../languages/fstar/overview.md), [type-system.md §11, §13](../languages/fstar/type-system.md#11-proof-instability) (instability, soundness record), [memory.md](../languages/fstar/memory.md) (Low*, Pulse), [tooling.md §5](../languages/fstar/tooling.md#5-agents-as-users)
- Dafny: [verification.md](../languages/dafny/verification.md) (primary: brittleness, audit, agents), [overview.md](../languages/dafny/overview.md), [memory.md §5](../languages/dafny/memory.md#5-aliasing-sharing-and-mutation) (dynamic frames), [tooling.md §5, §7](../languages/dafny/tooling.md#5-verification-caching-and-ci)
- Cedar: [verification.md](../languages/cedar/verification.md) (primary), [aws-iam.md](../languages/cedar/aws-iam.md) and [policies-as-types.md](../languages/cedar/policies-as-types.md) (both read in full), [overview.md](../languages/cedar/overview.md)
- TLA+ / Quint: [verification.md](../languages/tla/verification.md) (primary), [practice.md](../languages/tla/practice.md) (read in full), [overview.md](../languages/tla/overview.md)
- P: [verification.md](../languages/p/verification.md) (primary), [overview.md](../languages/p/overview.md)
- Haskell: [verification.md](../languages/haskell/verification.md), [liquid-haskell.md](../languages/haskell/liquid-haskell.md) (read in full), [overview.md](../languages/haskell/overview.md)
- Racket: [verification.md](../languages/racket/verification.md), [rosette.md](../languages/racket/rosette.md) (read in full), [overview.md](../languages/racket/overview.md)
- Each Batch B `memory.md` "Corrections applied to other pages" was checked. One is aimed at this document's verdict grades: the TLA+ page's note that `Checked` must include the fingerprint-collision estimate for fingerprinting engines (applied in [§3.5](#35-recording-trust-axioms-verdicts-soundness-logs) and [§3.20](#320-model-checkers-and-several-engines-over-one-spec)). The Dafny correction about Z3 being the only supported solver is reflected in §3.3 and §6. The others are aimed at memory pages, `memory-concepts.md`, `concepts.md` or other perspectives.

Batch C (integrated 2026-12-20; each language's `overview.md` and `verification.md` read in full, plus the pages listed)
- Ur/Web: [verification.md](../languages/urweb/verification.md) (primary: guarantees by construction, Featherweight Ur, UrFlow, Sqlcache), [overview.md](../languages/urweb/overview.md), [typed-web.md §8–10](../languages/urweb/typed-web.md#9-csrf-and-injection-safety-by-construction) (CSRF, injection, tiering), [runtime.md §3](../languages/urweb/runtime.md#3-heuristic-compilation-well-typed-but-not-compilable) (well-typed but not compilable)
- Links: [verification.md](../languages/links/verification.md), [overview.md](../languages/links/overview.md), [tiers.md §4.2, §8](../languages/links/tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect) (unchecked decoding, `wild`)
- PureScript: [verification.md](../languages/purescript/verification.md), [overview.md](../languages/purescript/overview.md), [tooling.md](../languages/purescript/tooling.md) (no early cutoff)
- Elixir: [verification.md](../languages/elixir/verification.md), [overview.md](../languages/elixir/overview.md), [type-system.md §7](../languages/elixir/type-system.md#7-gradual-typing-dynamic-strong-arrows-safe-erasure) (strong arrows)
- Julia: [verification.md](../languages/julia/verification.md), [overview.md](../languages/julia/overview.md), [effects.md §5](../languages/julia/effects.md#5-the-compilers-effect-analysis) (inferred effects), [type-system.md](../languages/julia/type-system.md) (JET, undecidable subtyping)
- Terra: [verification.md](../languages/terra/verification.md), [overview.md](../languages/terra/overview.md), [staging-compared.md §3–5](../languages/terra/staging-compared.md#3-axis-by-axis)
- Nix: [verification.md](../languages/nix/verification.md) (primary), [overview.md](../languages/nix/overview.md), [store.md §5–8](../languages/nix/store.md#5-building-sandbox-scanning-determinism) (reproducibility, trust, daemon), [modules.md §5, §8](../languages/nix/modules.md#5-assertions-and-warnings) (assertions, Nickel)
- CUE: [verification.md](../languages/cue/verification.md) (primary: checking by evaluation, subsumption), [overview.md](../languages/cue/overview.md), [contrast.md](../languages/cue/contrast.md) (Dhall, Jsonnet, Pkl, KCL)
- Flix: [verification.md](../languages/flix/verification.md), [overview.md](../languages/flix/overview.md), [effects.md §8, §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) (middleware, effect hierarchy, security contexts), [tooling.md](../languages/flix/tooling.md#packages-security-contexts-and-effect-locks) (effect locks, AI), [datalog.md §7, §12](../languages/flix/datalog.md#12-relevance-to-infrastructure-and-policy) (stratification, IAM-shaped rules)
- Each Batch C `memory.md` "Corrections applied to other pages" was checked. None is aimed at this document. The Links correction (control-flow linearity ships but is off by default) is aimed at `memory-concepts.md` and `perspectives/memory.md`; this document already says "off by default" (§3.19, §4, §6).

Primary sources are listed on each language page's Sources section.
