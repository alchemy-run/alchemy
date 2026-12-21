# Rocq (formerly Coq): assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A proof assistant whose core language, Gallina, is a dependently typed, pure and total functional language (the Calculus of Inductive Constructions, CIC). Programs are run by extracting them to OCaml, Haskell or Scheme, or by verified compilation (CertiRocq) to C and Wasm |
| Version read | Rocq 9.3.1 (released 2026-12-15) and the `master` branch of `rocq-prover/rocq` at commit `c522905` (2026-12-19, 9.4 in development; a `V9.4+alpha` tag exists). Reference manual sources (`doc/sphinx`), release notes 8.19 → 9.3, `dev/doc/critical-bugs.md` |
| Who | The Rocq Team (developers at Inria and elsewhere). Governance document v1.0 (15 June 2026): a co-opted Core Team, a Project Leader elected yearly (currently Matthieu Sozeau), a Consortium that funds engineering. Release manager of 9.3: Enrico Tassi |
| History | 1984: Coquand and Huet implement the Calculus of Constructions at INRIA Rocquencourt. 1991: Paulin-Mohring adds inductive types (CIC). Named "Coq" until **Rocq 9.0 (March 2025)**, the first release under the new name, which "honors Inria Rocquencourt" and was chosen "by the Core team after a poll of the users" |
| License | LGPL 2.1; implemented in OCaml |
| Related | [design](../../design.md), [concepts](../../concepts.md), [memory-concepts](../../memory-concepts.md), [Lean 4](../lean4/overview.md), [Agda](../agda/overview.md), [Idris 2](../idris2/overview.md) |

Rocq is the oldest of the dependently typed provers in our set and the one with the largest body of verified *software*: the CompCert C compiler, the Iris separation logic and RustBelt, VST, Fiat-Crypto's field arithmetic in BoringSSL, CertiKOS. Its design is the textbook instance of the **de Bruijn criterion**: everything the user writes is elaborated into proof terms that a separate, small kernel re-checks, and a second standalone checker (`rocqchk`) can re-check compiled libraries again. Unlike Lean 4, Rocq is not itself a programming language with a compiler and runtime: Gallina has no IO and no executable output, and running a Rocq program means *extracting* it to another language. Its main contribution to this research is therefore less "a language to copy" than "the language in which other languages' semantics, memory models and compilers are proved".

Snippets are marked **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for these pages and not compiled.

---

## Current status (2026-12-20)

| Release | Date | Highlights |
| --- | --- | --- |
| 8.19 | Jan 2024 | Sort polymorphism (quantify over `Prop`/`SProp`/`Type`), `term%_scope`, new Ltac2 APIs |
| 8.20 | Sep 2024 | User rewrite rules (experimental), primitive strings, smaller `.vo` bytecode |
| **9.0** | 2025-03-12 | Renamed to **The Rocq Prover**; single `rocq` binary (`rocq compile`, `rocq repl`, `rocqchk`…); standard library split into `Corelib` (in the prover) and `Stdlib` (separate repository); `coq-*` shims keep old builds working |
| 9.1 | 2025-09-15 | "fixed incorrect guard checking leading to inconsistencies (multiple PRs)"; extraction of sort-polymorphic definitions |
| 9.2 | 2026-03-27 | `native_compute` re-enabled under OCaml 5 (some x86 setups only); elimination constraints; nested induction hypotheses |
| 9.3 | 2026-09-19 | `rocq.theory` dune stanza, Rocq packages (`-package DEP`), `if g is c then t else e`, `AllocLimit`, Alectryon Markdown backend |
| 9.2.1 / 9.3.1 | 2026-12-11 / 12-15 | A batch of kernel soundness fixes, many found in 2026 by AI-assisted bug hunting ([verification](verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)) |

The user-facing distribution lags: the Rocq Platform 2026.07.0 (July 2026) ships Rocq 9.1.0, and the Platform page still advertised `coq.8.20.1` when read ([tooling](tooling.md#opam-the-rocq-platform-and-packages)).

## One representative program

A specification, a program that meets it by construction, a proof, an audit of trust, and extraction. **(sketch)**

```coq
From Corelib Require Extraction.
From Stdlib Require Import PeanoNat.

(* A specification as a type: the result carries a proof (in Prop, so it is erased) *)
Definition spec (n : nat) := { m : nat | m = n + n }.

Fixpoint double (n : nat) : nat :=
  match n with
  | O => O
  | S p => S (S (double p))
  end.

Lemma double_ok : forall n, double n = n + n.
Proof.
  induction n as [|p IH]; simpl; [reflexivity|].
  rewrite IH, Nat.add_succ_r. reflexivity.
Qed.

Definition double_spec (n : nat) : spec n := exist _ (double n) (double_ok n).

Print Assumptions double_spec.        (* "Closed under the global context": no axioms *)
Extraction double_spec.               (* let double_spec n = double n  — the proof is gone *)
```

The manual's own end-to-end example extracts Euclidean division from a constructive proof and runs it in OCaml. **(real, manual "Program extraction")**

```ocaml
# #use "euclid.ml";;
type nat = O | S of nat
type sumbool = Left | Right
val sub : nat -> nat -> nat = <fun>
val le_lt_dec : nat -> nat -> sumbool = <fun>
type diveucl = Divex of nat * nat
val eucl_dev : nat -> nat -> diveucl = <fun>
# eucl_dev (S (S O)) (S (S (S (S (S O)))));;
- : diveucl = Divex (S (S O), S O)
```

## Core ideas

### 1. Small kernel, independent re-checker

The kernel (`kernel/`, about 36,000 lines of OCaml including the bytecode and native compilers) type-checks every definition; `rocqchk` re-checks `.vo` files without the elaborator, tactics or plugins. → [verification](verification.md#the-de-bruijn-criterion-and-rocqs-architecture)

```
.v ─parse, notations→ ─elaborate (unification, type classes, tactics)→ proof term ─kernel→ .vo ─rocqchk→ ✔
                         untrusted: Ltac, Ltac2, SSReflect, Elpi, OCaml plugins     trusted
```

### 2. `Prop` versus `Set`/`Type` is the erasure mechanism

A proof in `Prop` cannot decide data, so extraction can delete it. → [type-system](type-system.md#7-sorts-prop-sprop-set-type)

```coq
Fail Definition choice (A B: Prop) (x:or A B) :=
  match x with or_introl _ _ a => true | or_intror _ _ b => false end.   (* (real, manual CIC chapter) *)
```

### 3. Programs leave by extraction

Gallina is not compiled. Extraction erases types and proofs and prints ML; the user may map Rocq types onto native ones, unchecked. → [runtime](runtime.md#2-extraction-what-is-erased-and-what-is-trusted)

```coq
Extract Inductive nat => int [ "0" "succ" ]
   "(fun fO fS n -> if n=0 then fO () else fS (n-1))".    (* (real, manual) "theoretically possible to build nat values larger than max_int" *)
```

### 4. Four tactic languages and three metaprogramming systems

Ltac (untyped, organic), Ltac2 (a typed ML with first-class backtracking), SSReflect (a terse proof language for small-scale reflection), plus Rocq-Elpi (λProlog), MetaRocq (quote terms into Gallina data) and OCaml plugins. → [metaprogramming](metaprogramming.md)

### 5. Program logics are libraries

Iris (concurrent separation logic), VST (C), CompCert's memory model, interaction trees: Rocq is the meta-language in which another language's semantics and logic are defined and proved sound. → [memory](memory.md#14-proofs-and-erasure), [effects](effects.md#6-program-logics-for-effectful-languages-embedded-in-rocq)

```coq
{{{ is_lock γ lk R }}} acquire lk {{{ RET #(); locked γ ∗ R }}}.   (* (real, Iris spin_lock.v) *)
```

### 6. Computation inside the kernel

`vm_compute` (a bytecode VM in C) and `native_compute` (compile to OCaml, then to machine code) make proof by reflection fast, and are trusted by the kernel without being listed as axioms. → [verification](verification.md#vm_compute-and-native_compute-in-the-tcb)

### 7. Stability through reverse-dependency CI

Every change to the prover is tested against about 80 external developments (MathComp, Iris, Fiat-Crypto, Equations, the Odd Order proof, HoTT…); breaking changes ship with patches ("overlays") to those projects. → [tooling](tooling.md#ci-of-reverse-dependencies-as-a-stability-mechanism)

## Rocq versus Lean 4 at a glance

| | Rocq | [Lean 4](../lean4/overview.md) |
| --- | --- | --- |
| Kernel theory | CIC with cumulative universes, impredicative `Prop`, `SProp`, sort polymorphism, primitive ints/floats/arrays/strings, optional rewrite rules | CIC with non-cumulative universes, impredicative definitionally proof-irrelevant `Prop`, quotients |
| `Prop` proof irrelevance | Not definitional (only `SProp` is); `proof_irrelevance` is an optional axiom | Definitional |
| Quotients | None in the kernel; setoids and `Proper` instances instead | `Quot` primitive plus one axiom |
| Termination | Syntactic guard condition in the kernel; well-founded recursion via `Program`/`Equations`/`Function` | Elaborator compiles structural/well-founded recursion to recursors; kernel has no guard checker |
| Executable code | Extraction to OCaml/Haskell/Scheme; CertiRocq to C/Wasm | Native compiler to C/LLVM with RC and reuse |
| Effects | None in Gallina; modelled (monads, interaction trees) | `IO` and monads executable |
| Independent checking | `rocqchk` (in-tree, OCaml); MetaRocq's verified checker (a model, ~300k lines) | External kernels via export format (`lean4lean`, nanoda, Rust kernels) |
| Native computation in proofs | `vm_compute`/`native_compute`: in the TCB, **not** reported by `Print Assumptions` | `native_decide`: one named axiom per call |
| Metaprogramming | Ltac, Ltac2, Elpi, MetaRocq, OCaml plugins | One extensible elaborator in Lean itself |
| Signature result | Verified software (CompCert, Iris, Fiat-Crypto, CertiKOS) | Verified mathematics at scale (Mathlib) plus a fast runtime |

## What a new language could take (options)

| Option | What it gives | Cost |
| --- | --- | --- |
| A kernel plus an independent re-checker that ships with the system (`rocqchk`) | Protection against bugs in elaboration, plugins and the VM, at the price of re-checking time | A second checker is still in OCaml, still had bugs ([verification](verification.md#rocqchk)) |
| `Prop`/`Type` split with elimination restrictions as the erasure rule | Proofs vanish at run time by a typing rule, not an analysis | Users must learn which sort a definition lives in; `sig`/`ex` duplication |
| Explicit, per-flag trust reporting (`Print Assumptions` lists axioms, disabled guard/positivity/universe checks, definitional UIP, impredicative `Set`) | One command answers "what does this theorem rest on?" | Native computation is not in the list; several reporting bugs ([verification](verification.md#flags-that-switch-checks-off)) |
| Interaction trees as the semantics of effectful code | A coinductive, executable, equationally reasoned model of effects with handlers ([effects](effects.md#4-interaction-trees)) | Needs classical axioms and UIP in the library; erased via `Obj.magic` drivers |
| Separation logic as a library over the core (Iris) | Ownership, invariants and ghost state for any embedded language, with a proof mode | Proofs are long and need experts; the logic sits beside, not inside, the type system |
| Reverse-dependency CI with overlays | Proof libraries survive prover changes | Large CI budget; social contract with 7-day turnaround |
| Verified extraction (MetaRocq → Malfunction, CertiRocq → Clight/Wasm) | The compiled program is the one proved | Still assumes a GC/runtime spec; immature ecosystem |

## What to leave (options considered and their problems)

| Rocq choice | Problem for a language that must also be a practical programming language |
| --- | --- |
| No executable semantics for effects | Every IO program is an OCaml driver plus `Obj.magic` ([effects](effects.md#5-running-interaction-trees)) |
| Unchecked `Extract Constant` / `Extract Inductive` | Mapping `nat` to `int` silently changes semantics (overflow) ([runtime](runtime.md#2-extraction-what-is-erased-and-what-is-trusted)) |
| Syntactic guard condition in the kernel | The largest single source of soundness bugs (about 21 entries in the critical-bugs list) |
| Four tactic languages and three metaprogramming systems | Fragmented knowledge; each has its own failure modes |
| Dependent pattern matching through `match … as … in … return` | Hard to write; Equations exists to hide it ([type-system](type-system.md#5-dependent-pattern-matching)) |
| Universe inconsistency errors from global monomorphic universes | Errors far from their cause ([type-system](type-system.md#8-universes)) |

## Questions it raises

- **Is the trusted base a kernel, or a kernel plus a checker plus a verified model?** Rocq has all three, and the 2026 bug wave shows each can be wrong in different places ([verification](verification.md)).
- **Should native evaluation be an axiom (Lean) or part of the kernel (Rocq)?** Rocq's `rocqchk` avoids the VM by default; Lean makes each use visible.
- **Is a separation logic library enough for ownership, or must ownership be in the types?** Iris shows the library route is expressive enough for RustBelt ([memory](memory.md)).
- **Are interaction trees a good semantic target for algebraic effects and Layers?** ([effects](effects.md#options-and-questions-it-raises))
- **What would a verified compiler for a new dependently typed core look like, given CertiRocq's structure (λbox → λANF → Clight/Wasm)?** ([runtime](runtime.md#4-certirocq-verified-compilation-to-c-and-wasm))

## Pages

- [assessment.md](assessment.md): this page (the code-first tour is [overview.md](overview.md))
- [type-system.md](type-system.md): Gallina, inductive and coinductive types, numbers and primitive types, dependent pattern matching and Equations, guard condition, sorts (`Prop`/`SProp`/`Set`/`Type`), universes, records, type classes vs canonical structures, modules, setoids instead of quotients, axioms
- [metaprogramming.md](metaprogramming.md): reduction, notations and custom entries, Ltac, Ltac2, SSReflect, type classes as logic programming, MetaRocq, Rocq-Elpi, Hierarchy Builder, OCaml plugins, proof by reflection, scorecard
- [effects.md](effects.md): purity and totality, monads, free monads and positivity, interaction trees, running them, FreeSpec, Iris weakest preconditions, VST, concurrency
- [runtime.md](runtime.md): pipeline, kernel reduction engines, extraction, verified extraction, CertiRocq, JS/Wasm/native, FFI, serialization, performance
- [verification.md](verification.md): de Bruijn criterion, kernel, `rocqchk`, flags, axioms, the critical-bugs list, VM/native in the TCB, proof styles, hammers and certificates, MetaRocq, large verified systems and their cost, maintenance
- [tooling.md](tooling.md): opam and the Platform, dune, editors and LSP, documentation, CI of reverse dependencies, proof repair, AI and datasets, governance
- [memory.md](memory.md): extracted code on OCaml's GC, CertiRocq's GC, and how Rocq reasons about memory in other languages (Iris, RustBelt, VST, CompCert's memory model)

## Sources

- Rocq source, `https://github.com/rocq-prover/rocq` (shallow clone, `master` at `c522905`, 2026-12-19): `doc/sphinx/**` (the reference manual sources, read for the language chapters), `doc/sphinx/changes.rst` (release notes 8.10 → 9.3; summaries of 8.19, 8.20, 9.0, 9.1, 9.2, 9.3 read in full), `doc/changelog/*` (unreleased 9.4 entries), `dev/doc/critical-bugs.md` (read in full), `kernel/`, `checker/`, `vernac/himsg.ml`, `test-suite/output/*`
- GitHub releases of `rocq-prover/rocq` (dates of 8.20.0 → 9.3.1), `rocq-prover/platform`, `rocq-prover/vsrocq`: version and date facts
- https://rocq-prover.org/about (name change, history), https://rocq-prover.org/policies/governance (governance v1.0), https://rocq-prover.org/platform (Platform contents)
- Reference manual chapter "Program extraction" (`addendum/extraction.rst`): Euclid example, `Extract Inductive` caveats
- Iris `iris_heap_lang/lib/spin_lock.v` (https://gitlab.mpi-sws.org/iris/iris): spin lock spec
- Detailed source lists on each page
