# SPARK (and Ada): assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

SPARK is a subset of Ada plus a set of contract aspects, checked by one tool, GNATprove, that runs flow analysis (who reads and writes what, and is everything initialised) and deductive proof (every run-time check and every contract, sent through Why3 to SMT solvers). It is the oldest contract-based verifier for imperative code still in heavy industrial use, and the one with the most explicit adoption ladder: stone → bronze → silver → gold → platinum. It has no dependent types, no effect handlers, no closures and no garbage collector; what it has is ranges and predicates on types, contracts that are both executable and provable, data-flow contracts that work like checked effect declarations, and, since 2020, Rust-style ownership for pointers that lets the prover treat a pointer as a plain value instead of reasoning about a heap. This page is the entry point; it links to [type-system](type-system.md), [metaprogramming](metaprogramming.md), [effects](effects.md), [runtime](runtime.md), [verification](verification.md), [levels](levels.md), [tooling](tooling.md) and [memory](memory.md).

Back to the [language index](../../README.md).

| | |
| --- | --- |
| What | A subset of Ada 2022 with extra aspects (`Global`, `Depends`, `Contract_Cases`, `Ghost`, ...), plus GNATprove (flow analysis + proof via Why3 and the provers cvc5, Z3, Alt-Ergo, COLIBRI) |
| Version read | SPARK User's Guide and SPARK Reference Manual from the `AdaCore/spark2014` repository at commit `a9c89d7` (2026-12-18, development line "SPARK Pro 27"); release notes for SPARK 26 and 27; Alire crate `gnatprove` 16.2.0 |
| Who makes it | AdaCore; the repository says "co-developed by AdaCore, Capgemini and Inria" (Capgemini Engineering is the former Altran/Praxis; Inria's Toccata team maintains Why3) |
| License | GNATprove: GPL-3.0-or-later. GNAT FSF compiler: GPL with runtime exception. SPARK Pro: commercial subscription with support and qualification material |
| History | SPARK from 1987 (University of Southampton, then Program Validation Ltd, Praxis); SPARK 83/95/2005 used annotations in comments and the Examiner/Simplifier tools; SPARK 2014 (released 2014) moved contracts into Ada 2012 aspects and the tool onto GNAT + Why3; pointers with ownership shipped in SPARK Pro 20.1 (2020) |
| Status 2026-12-20 | Actively developed. SPARK Pro 26 is the current commercial release; SPARK 27 release notes are published on AdaCore's "wavefront" docs and the master branch is 27-line. Community builds: `gnatprove` 16.2.0 on Alire (from "an intermediate commit of SPARK Pro"), GNAT FSF 16.1 |

## What it is in one program

A contract-heavy procedure: a range type, a precondition, a postcondition with `'Old`, a data dependency (`Global`) and an information-flow dependency (`Depends`). **(real, SPARK User's Guide, "Subprogram Contracts", lightly combined from four snippets on the same procedure)**

```ada
Total : Integer range 0 .. Integer'Last;   --  a range: a refinement on the type

procedure Add_To_Total (Incr : in Integer) with
  Pre     => Incr >= 0 and then Total in 0 .. Integer'Last - Incr,
  Post    => Total = Total'Old + Incr,
  Global  => (In_Out => Total),              --  may read and write Total, nothing else
  Depends => (Total =>+ Incr);               --  new Total depends on old Total and Incr
```

GNATprove proves that every caller establishes `Pre`, that the body cannot overflow, that it establishes `Post`, and that it touches only `Total` and only in the declared direction. Compiled with `-gnata`, the same `Pre` and `Post` are checked at run time instead. A failed proof looks like this **(real, UG `ug__counterex/test.out`)**:

```text
 high: assertion might fail
--> counterex.adb:11:25
   11 |             pragma Assert (R < 42);
      |                            ^~~~~~
      + e.g. when R = 42
```

## Core ideas

### 1. A subset, not a new language

Every SPARK program is an Ada program with the same run-time semantics; SPARK only removes features (side effects in functions, aliasing, unrestricted pointers, controlled types, backward `goto`) and adds aspects that an Ada compiler ignores or executes. `SPARK_Mode` marks which code is in the subset, so a codebase can be partly SPARK, partly Ada, partly C. → [type-system](type-system.md#what-spark-removes-from-ada)

```ada
package Resource_Manager with SPARK_Mode => On is   --  spec analysed
   type My_Resource is limited private;
private
   pragma SPARK_Mode (Off);                          --  implementation hidden from proof
   type My_Resource is new Ada.Finalization.Limited_Controlled with record ...
```

**(real, abridged, `share/spark/explain_codes/E0021.md`)**

### 2. Contracts are executable and provable

`Pre`, `Post`, predicates, invariants and ghost code have Ada run-time semantics. The same contract can be tested in one unit and proved in its neighbour, and the unit boundary is where evidence from testing and evidence from proof meet. → [verification](verification.md#11-executable-contracts-and-hybrid-verification)

### 3. Flow contracts are checked effect declarations

`Global => (Input => X, In_Out => Y)` lists exactly which state a subprogram reads and writes; `Depends` says which inputs each output depends on. GNATprove generates them from bodies when absent and checks them when present. → [effects](effects.md#global-data-effects-as-a-checked-list)

### 4. An assurance ladder

Five named targets, each a strict superset of the previous: stone (valid SPARK), bronze (initialisation and data flow), silver (absence of run-time errors, "AoRTE"), gold (key integrity properties), platinum (full functional correctness). AdaCore recommends silver as the default for critical code. → [levels](levels.md)

### 5. Ownership instead of a heap model

Access values (pointers) follow a single-writer/multiple-reader ownership policy with move, borrow and observe, taken from Rust. Because of it, GNATprove models a pointer as "null or a value" and never models addresses or a heap. → [memory](memory.md), [verification](verification.md#9-ownership-lets-the-prover-ignore-the-heap)

```ada
Y := X;                     --  ownership of X is transferred to Y
pragma Assert (X.all = 11); --  error: dereference from "X" is not readable
```

**(real, UG `ug__access1`)**

### 6. Every unproved thing is named

Unproved checks are listed with severity, justified checks carry a reviewer-supplied reason, and the User's Guide publishes a numbered list of the assumptions the proof rests on (`[SPARK_EXTERNAL]`, `[ADA_SUBPROGRAMS]`, `[SPARK_FLOATING_POINT]`, ...). → [verification](verification.md#14-the-trusted-base-and-the-assumptions-list)

## What to take (options)

| Option | Where it is described | Trade-off |
| --- | --- | --- |
| An assurance ladder with named levels, each with a tool mode and a cost profile | [levels](levels.md) | Gives teams a path from "it compiles" to "it is proved"; the ladder must be designed into the checker (separate passes, separate reports) |
| Data/flow contracts (`Global`, `Depends`) as a checked, generated effect description, with modes `Input`/`Output`/`In_Out`/`Proof_In` | [effects](effects.md) | A ready-made shape for "which resources does this code touch, and how" (an IAM-like read/write list). Coarse when generated from code outside the subset |
| Ownership as a proof device: forbid aliasing of mutable data so the prover can treat pointers as values | [memory](memory.md), [verification](verification.md) | No separation logic, first-order VCs; but no cycles, no DAGs, no doubly-linked lists without library escape hatches |
| Contracts that run and also prove, with a hybrid boundary at unit level | [verification](verification.md#11-executable-contracts-and-hybrid-verification) | Matches a `Proved`/`Checked`/`Sampled` verdict ladder; executable specs must avoid non-computable notions (handled by non-executable ghost levels) |
| A per-check report with prover attribution, step counts for replay, justifications with reasons, and a written list of assumptions | [verification](verification.md#13-the-proof-report-as-an-auditable-artifact) | Auditable; the assumption list is prose, not machine-checked |
| Ghost code with assertion levels (`Static`, `Runtime`, user levels with dependencies) and a link-time check that ignored ghost code is absent from the binary | [verification](verification.md#7-ghost-code-and-assertion-levels) | Clean separation of proof-only code from shipped code |
| Range/modular/fixed/decimal numeric types with no implicit conversion | [type-system](type-system.md#2-numbers) | Exact arithmetic modelled faithfully by SMT; verbose conversions |

## What to leave (options)

| SPARK choice | Why it may not fit the language described in [design.md](../../design.md) |
| --- | --- |
| Imperative, statement-oriented core with mutable variables | The target language leans purely functional ([open question 22](../../design.md#open-question-22-purely-functional)) |
| No dependent types; refinements only as predicates checked by proof or at run time | Dependent types are a goal ([§6.1](../../design.md#61-refinements-and-dependent-types)) |
| SMT trusted without proof reconstruction; no small kernel | The target wants a small kernel with recorded SMT trust ([§9.2](../../design.md#92-trust)) |
| Generics checked only per instance | Polymorphic laws must be proved once |
| No closures, no higher-order functions with captured state (except under a special annotation) | Closures must be serialisable values ([§8.2](../../design.md#82-closure-serialization)) |
| Concurrency only under Ravenscar/Jorvik (static task sets, no dynamic tasks) | Effects/fibers/Layers are dynamic |
| Exceptions as the error mechanism (now partly provable) | Errors are typed effects |
| Very little metaprogramming | Reflection and derivation are goals ([metaprogramming](metaprogramming.md#scorecard)) |

## Questions it raises

1. **A ladder for our verdicts?** SPARK's levels are about *which property* is proved (flow, no crashes, key properties, full spec); the target's verdicts (`Proved`/`Checked`/`Sampled`/`Unknown`, [§3](../../design.md#3-principles)) are about *how strongly* one property is established. Are both axes wanted, and should a project declare a target level per module as SPARK teams do?
2. **Are `Global`/`Depends` the IAM policy?** A `Global => (Input => Bucket_State)` list with abstract state names is structurally what [§11.2](../../design.md#112-iam-from-effect-rows) wants from effect rows: an inferred, checked, per-resource read/write set. Does an effect row need SPARK's `Depends` (information flow) too, for example to prove that a secret never flows to a log?
3. **Ownership as a proof simplifier in a functional language.** SPARK uses ownership to make imperative pointer code look functional to the prover. A pure language gets that for free; does it still want ownership (or uniqueness) for in-place update and resources ([open question 21](../../design.md#open-question-21-linearity))?
4. **Hybrid verification at unit boundaries.** SPARK lets a proved unit call a tested unit and requires the tested unit's postcondition to be executed during tests. Is that the model for `extern` contracts, which [§9](../../design.md#9-proofs-and-verdicts) says are "assumed and property-tested"?
5. **A written assumption list.** SPARK enumerates what its proofs assume (compiler switches, IEEE floats, no strict-aliasing surprises, external code honouring contracts). Should the target's verdicts carry a machine-readable version of the same list?

## Pages

- [overview.md](overview.md): the code-first tour
- [assessment.md](assessment.md): this page
- [syntax.md](syntax.md): the syntax reference
- [type-system.md](type-system.md): Ada's types (ranges, modular, fixed and decimal, enumerations, derived types, subtypes and predicates, discriminated and variant records, arrays with index types, tagged types), generics, what SPARK removes, soundness holes
- [metaprogramming.md](metaprogramming.md): generics as the only abstraction mechanism, aspects and attributes, compile-time evaluation, the near-absence of reflection, scorecard
- [effects.md](effects.md): `Global`/`Depends`, functions with side effects, exceptions and `Exceptional_Cases`, termination contracts, volatile and external state, tasks, protected objects and Ravenscar
- [runtime.md](runtime.md): GNAT (GCC) and GNAT-LLVM, run-time profiles down to "light", the secondary stack, C interop, `-gnatp` after proof, certification
- [verification.md](verification.md): flow analysis, AoRTE, functional contracts, loop invariants, ghost code and lemmas, pledges, counterexamples, justification and the proof report, the trusted base and the assumptions list, comparison with Dafny/Rust verifiers
- [levels.md](levels.md): the stone → platinum ladder, tool modes, published costs (extra page: this ladder is unique to SPARK)
- [tooling.md](tooling.md): Alire, GNAT Studio and VS Code, gnatprove modes, caching, manifests and replay, explain codes, CI, agent skills in the repository
- [memory.md](memory.md): stack-first allocation, the secondary stack, accessibility levels, ownership (move/borrow/observe), leak proofs, formal containers, the SPARK pointer library, Rosetta tasks

Related: [concepts.md](../../concepts.md), [memory-concepts.md](../../memory-concepts.md), [perspectives/verification.md](../../perspectives/verification.md), [dafny](../dafny/overview.md), [rust](../rust/overview.md).

## Sources

All read 2026-12-20.

- SPARK source repository, shallow clone of `https://github.com/AdaCore/spark2014` (commit `a9c89d7`, 2026-12-18): `README.md` (governance, community install), `AGENTS.md`, `docs/ug/` (User's Guide, all chapters listed on the other pages), `docs/lrm/` (SPARK Reference Manual), `docs/guidance/main.rst` ("Implementation Guidance for the Adoption of SPARK"), `share/spark/explain_codes/`, `testsuite/gnatprove/tests/ug__*` (the examples and the exact `test.out` outputs the User's Guide includes). Used for every **(real)** snippet and message on these pages.
- SPARK 26 release notes: https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/release_notes_26.html (ghost assertion levels, `Exit_Cases`, `Program_Exit`, `Potentially_Invalid`, `finally`, SARIF).
- SPARK 27 release notes: https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/release_notes_27.html (`Modifies`, `'At`, `'Loop_Index`, proof manifests, cache reporting, staggered provers, tree containers).
- Release-notes index: https://docs.adacore.com/live/wave/spark2014-release-notes/html/spark2014_release_note/index.html (versions 17 to 27).
- Alire crate page: https://alire.ada.dev/crates/gnatprove (version 16.2.0, "intermediate commit" caveat, GPL-3.0-or-later).
- Woodcock, Larsen, Bicarregui, Fitzgerald, "Formal Methods: Practice and Experience", ACM Computing Surveys 2009 (draft PDF at homepage.cs.uiowa.edu), §4.7 Tokeneer: size, effort and defect figures used on [levels](levels.md).
- Dross & Kanig, "Recursive Data Structures in SPARK", CAV 2020: https://pmc.ncbi.nlm.nih.gov/articles/PMC7363197/ (ownership, borrows, pledges, limitations).
- Further sources are listed on each page.
