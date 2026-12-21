# Agda: verification

In Agda a proof is a program you write by hand, usually by case-splitting holes in the editor, in the style of *Programming Language Foundations in Agda* (PLFA): structural recursion is induction, equational-reasoning combinators make the steps readable, and the type checker confirms each step by evaluation. Automation is thin (a proof-search command, reflective solvers in the standard library, SMT through a third-party library that trusts the solver). Trust is a whole-checker affair: there is no small kernel and no per-theorem axiom list; `--safe` rules out the known-dangerous features per module, and the issue tracker keeps a running list of proofs of `⊥`. Back to [overview](overview.md). Proof by reflection mechanics are on [metaprogramming](metaprogramming.md#proof-by-reflection).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Proofs as programs

A theorem is a function whose type is a proposition; induction is recursion, checked by the termination checker; case analysis is pattern matching, checked by coverage. **(real, PLFA "Induction")**

```agda
+-assoc : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc zero n p =
  begin
    (zero + n) + p
  ≡⟨⟩
    n + p
  ≡⟨⟩
    zero + (n + p)
  ∎
+-assoc (suc m) n p =
  begin
    (suc m + n) + p
  ≡⟨⟩
    suc (m + n) + p
  ≡⟨⟩
    suc ((m + n) + p)
  ≡⟨ cong suc (+-assoc m n p) ⟩
    suc (m + (n + p))
  ≡⟨⟩
    suc m + (n + p)
  ∎
```

`≡⟨⟩` steps are checked by evaluation (definitional equality), `≡⟨ e ⟩` steps by a proof `e`. The same proof in the compact style uses `rewrite`: **(real, PLFA)**

```agda
+-assoc′ : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc′ zero    n p                          =  refl
+-assoc′ (suc m) n p  rewrite +-assoc′ m n p  =  refl
```

PLFA's whole style (relations as inductive families, intrinsically typed terms, progress and preservation as functions) is pinned to Agda 2.7.0 and agda-stdlib 2.1 in its README. Its intrinsically typed λ-calculus shows the "types are the specification" end of the spectrum: ill-typed terms cannot be written. **(real, PLFA "DeBruijn")**

```agda
data _⊢_ : Context → Type → Set where
  `_ : ∀ {Γ A}
    → Γ ∋ A
      -----
    → Γ ⊢ A
  ƛ_  : ∀ {Γ A B}
    → Γ , A ⊢ B
      ---------
    → Γ ⊢ A ⇒ B
  _·_ : ∀ {Γ A B}
    → Γ ⊢ A ⇒ B
    → Γ ⊢ A
      ---------
    → Γ ⊢ B
```

### Decisions carry proofs

The standard library's `Dec P` is a record of a Boolean (`does`) and a `Reflects P does` proof; the design note shows how to write deciders so the Boolean part computes without matching on the proof. **(real, `agda-stdlib` `doc/README/Design/Decidability.agda`)**

```agda
_≡?₁_ : (m n : ℕ) → Dec (m ≡ n)
zero  ≡?₁ zero  = yes refl
zero  ≡?₁ suc n = no λ()
suc m ≡?₁ zero  = no λ()
does  (suc m ≡?₁ suc n) = does (m ≡?₁ n)
proof (suc m ≡?₁ suc n) with m ≡?₁ n
... | yes p = of (cong suc p)
... | no ¬p = of (¬p ∘ suc-injective)
```

This is Lean's `Decidable` with a stricter discipline about which part reduces.

---

## 2. Holes and interactive development

The workflow is a dialogue with the checker. `?` becomes a numbered **hole**; the editor shows its goal and context; `C-c C-c` splits on a variable, `C-c C-r` refines, `C-c C-a` runs proof search, `C-c C-l` reloads. PLFA walks through it: **(real, PLFA "Induction", abridged)**

```text
+-assoc′ : ∀ (m n p : ℕ) → (m + n) + p ≡ m + (n + p)
+-assoc′ m n p = { }0                     -- after C-c C-l

?0 : ((m + n) + p) ≡ (m + (n + p))

-- C-c C-c, "m":
+-assoc′ zero n p = { }0
+-assoc′ (suc m) n p = { }1

-- C-c C-, in hole 1:
Goal: suc ((m + n) + p) ≡ suc (m + (n + p))
————————————————————————————————————————————————————————————
p : ℕ
n : ℕ
m : ℕ
```

Holes are part of the language (`{! !}`), not a tactic state: a file with holes type-checks with unsolved metavariables (and cannot be `--safe`). The command set is a protocol (`agda --interaction`, `--interaction-json`) that Emacs, VS Code and the language server drive ([tooling](tooling.md#1-the-interaction-protocol-and-editors)); 2.9 made Mimer use same-mutual-block functions and made the JSON responses carry boundary information.

| | Lean 4 | Agda |
| --- | --- | --- |
| Proof representation | tactic script elaborated to a term | the term itself, built by editor commands |
| Partial proof | `sorry` (axiom, tracked) | hole `?` (unsolved meta; file is incomplete) |
| Case analysis | `cases`, `induction` tactics | `C-c C-c` rewrites the source clauses |
| Readability | scripts can be opaque | proofs read as programs; long proofs are long |

---

## 3. Automation

### Mimer (`auto`)

Proof search was rewritten for 2.7 ("Mimer … replaces Agsy"). It searches for a term of the hole's type using constructors, projections, hints and structurally smaller recursive calls, with a 1-second default timeout; every solution is re-checked. The manual is modest: "One should not expect it to handle large problems of any particular kind, but small enough problems of almost any kind." The rewrite dropped case-splitting, disproving and refining modes.

### Reflective solvers

The standard library ships a ring solver and a monoid solver driven by macros ([metaprogramming](metaprogramming.md#proof-by-reflection)): `solve-∀` for closed goals, `solve (x ∷ y ∷ [])` inside reasoning chains. Their proofs are checked by evaluation in the type checker, so nothing is trusted beyond Agda itself. The library README uses the Nat solver to discharge index equations in a size-indexed skew heap: **(real, `doc/README/Tactic/RingSolver.agda`)**

```agda
node {a} {b} x xl xr ∪ node {c} {d} y yl yr =
    if x ≤ y
      then node x (node y yl yr ∪ xr) xl ⇒ begin
        1 + (1 + c + d + b) + a ≡⟨ solve (a ∷ b ∷ c ∷ d ∷ []) ⟩
        1 + a + b + (1 + c + d) ∎
      else …
```

There is nothing comparable to Lean's `simp`, `omega`, `grind` or `decide +kernel` in core or the standard library (no linear-arithmetic decision procedure was found in either).

### SMT via Schmitty

Schmitty (Wen Kokke, third party) embeds a typed fragment of SMT-LIB, prints it, and calls Z3 or CVC4 with `execTC` at type-checking time. **(real, `wenkokke/schmitty` README)**

```agda
{-# OPTIONS --allow-exec #-}
open import SMT.Theories.Ints as Ints
open import SMT.Backend.Z3 Ints.theory

verycool : ∀ (x y : ℤ) → x ≤ y → y ≤ x → x ≡ y
verycool = solveZ3

woops : ∀ (x y : ℤ) → x - y ≤ x + y → x ≡ y
woops = solveZ3
-- > Found counter-example:
--     x = + 1
--     y = + 0
```

The proof term is an axiom named by the solver: **(real, `src/SMT/Backend/Base.agda`)**

```agda
postulate
  because : ∀ {a} (solver : String) (A : Set a) → A
```

So an SMT-proved theorem is not `--safe`, and nothing records which theorems rest on `because` except reading the code. Proof reconstruction for Z3 is listed on the roadmap as "hard". Theories supported: Core, Ints, Reals.

---

## 4. Equality and extensionality in proofs

Under plain Agda, function extensionality is not provable (a postulate, or `--erased-funext` since 2.9 as an erased postulate); under `--cubical` it is a one-line definition and univalence and quotients are available ([type-system](type-system.md#8-cubical-agda)). `--rewriting` lets proved equations become definitional, which shortens proofs but leaves `--safe`.

---

## 5. Floats, strings and other primitives in proofs

Primitive types are postulates with primitive operations: `primFloatPlus` has no Agda definition, so proofs about floats are limited to what the primitives' injectivity lemmas offer (`primFloatToWord64Injective`). Equality of strings comes back as `Bool`; turning it into a proof needs `primTrustMe` (unsafe) or the injective conversion to `List Char`.

---

## 6. What is trusted

### No small kernel

Agda's trusted base is the type checker: parser and scope checker aside, it includes the unifier, case-tree construction and coverage, termination and positivity analysis, the sort system, every enabled modality, built-in bindings and, under `--cubical`, the Kan operations. The pattern-matching paper says "case trees are part of the core language", and its reimplementation "uncovers and fixes multiple issues in the old implementation". Lean's design is the contrast: elaborator untrusted, kernel re-checks ([Lean verification](../lean4/verification.md)).

### `--safe` and flag infectivity

`--safe` disables postulates, termination/positivity/universe escapes, sized types, rewriting, `--allow-exec`, `COMPILE` pragmas and more ([type-system](type-system.md#12-soundness---safe-infective-flags-and-known-holes)); it is coinfective, so a safe module imports only safe modules. The standard library and the cubical library both build under `--safe` (`cubical.agda-lib` flags: `--safe --cubical --no-import-sorts … --guardedness`).

### No axiom tracking

There is no `#print axioms`: the interaction protocol has no command that lists the postulates a definition depends on (checked against `Agda.Interaction.Base`'s command list). The only per-project guarantee is `--safe`; a non-safe file is trusted as a whole.

### `--double-check` and Agda Core

`--double-check` re-checks terms "using the internal typechecker", a second, simpler checker inside Agda (since 2.10-dev it also checks cubical boundaries). It is off by default and shares the implementation's assumptions. `agda-core` (Jesper Cockx, work in progress) is a core language for Agda implemented in Agda, with "a derivation-producing type checker", planned to link "to the main Agda system as a backend, so you can double-check its results". Nothing comparable to Lean's export format and independent kernels exists today.

### The record of inconsistencies

The issue label `false` ("Proof of the empty type which checks without known-unsafe flags") had 94 closed and 10 open issues on 2026-12-20. The 2.9.0 notes count "around 60 fixes of inconsistencies, internal errors, and regressions". Recent examples:

| Issue | Title | Status |
| --- | --- | --- |
| #8698 | Inconsistency with named `where` modules under `with` (regression in 2.5.2) | fixed 2.9.0 |
| #8557 | Proof of global choice and of false | fixed 2.9.0 |
| #8453 | False because the `SIGMA` builtin accepts types that are not Σ-types | fixed 2.9.0 |
| #8686 | False via projection-like due to non-injective type of principal argument | fixed 2.9.0 (PR #8690) |
| #7668 | Inductive identity allowed in negative position, inconsistent in Cubical Agda | fixed 2.8.0 |
| #7346 | Proof of ⊥ using HIT-indexed type | fixed 2.7.0 |
| #8572 | Inconsistency with univalence because of termination checker | open (2026-05) |
| #6002, #3026, #1201 … | Sized types | open; sized types are not `--safe` |

The process is open and fast; the volume reflects a large trusted base and many interacting extensions.

---

## 7. Agda as the language of formalised metatheory

Agda is the host language for formalisations that matter to a language designer: the graded modal type theory with erasure of Abel, Danielsson and Eriksson ("The theory is fully formalized in Agda", with subject reduction, consistency, normalisation and decidability of conversion, and a proof that erasure-based extraction preserves the values of natural-number programs); PLFA's progress and preservation; the cubical library's synthetic homotopy theory, including a machine-checked π₄(S³) ≅ ℤ/2ℤ whose final step is evaluation in Cubical Agda. These are proofs *about* languages, written by hand.

---

## Comparison

| | Lean 4 | Agda | Idris 2 |
| --- | --- | --- | --- |
| Proof style | tactics (`simp`, `grind`, `omega`) | terms + holes + equational reasoning | terms + holes; small tactic support via elaborator reflection |
| Built-in decision procedures | many (arith, SAT with LRAT, congruence closure) | none in core; reflective ring/monoid solvers in stdlib | few |
| SMT | lean-smt (reconstructing), lean-auto | Schmitty (trusted postulate) | none found |
| Kernel | small, re-checkable externally | none; `--double-check`; agda-core WIP | none |
| Trust record | `#print axioms` per theorem | `--safe` per module | `%default total` per module |
| Extensionality | funext, propext, `Quot` | postulates or Cubical | postulates |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Holes as first-class syntax driven by an editor protocol | A workflow that agents and editors can script (goal, context, split, refine) | Proofs are long; little automation |
| Equational reasoning as a library DSL | Readable, checked calculational proofs | Every step written out without `simp`-like rewriting |
| Proof-carrying decisions (`Dec` with `does`/`proof`) | Booleans that compute plus proofs | Discipline to keep `does` reducing |
| Trust by module flag (`--safe`) | Simple, coarse guarantee | No per-theorem axiom accounting; SMT results become anonymous postulates |
| A trusted checker without a kernel | Rich features reach users quickly | ~100 historical `false` issues; independent re-checking not available |

## Questions for us

- **Kernel or not?** Agda's history is the counter-argument to "the elaborator can be the kernel": a small kernel plus external re-checking (Lean) is what makes proofs from untrusted agents checkable ([design.md open question 19](../../design.md#open-question-19-trust-boundary)).
- **SMT trust:** Schmitty's `because : (solver : String) → A` is the simplest possible trusted-SMT design; it needs Lean-style axiom tracking to be auditable ([design.md open question 4](../../design.md#open-question-4-smt-trust)).
- **Is the hole-driven protocol the agent interface?** `Cmd_goal_type_context`, `Cmd_make_case`, `Cmd_refine`, `Cmd_autoOne` already form a small API an agent could drive.

## Sources

- PLFA (Wadler, Kokke, Siek), `src/plfa/part1/Induction.lagda.md`, `Equality.lagda.md`, `part2/DeBruijn.lagda.md`, README badges (Agda 2.7.0, stdlib 2.1): https://github.com/plfa/plfa.github.io
- agda-stdlib `doc/README/Design/Decidability.agda`, `doc/README/Tactic/RingSolver.agda`, `doc/README/Design/Hierarchies.agda` (first part): https://github.com/agda/agda-stdlib
- Agda user manual: `tools/auto.rst` (Mimer), `language/safe-agda`, `tools/command-line-options.rst` (`--double-check`), `language/rewriting`: https://agda.readthedocs.io/en/latest/
- Agda source `src/full/Agda/Interaction/Base.hs` (interaction commands; no axiom listing).
- Release notes 2.7.0, 2.8.0, 2.9.0 (Mimer, issue lists): `doc/release-notes/`
- GitHub label `false` on agda/agda (counts, open issues, 2026-12-20): https://github.com/agda/agda/labels/false
- Schmitty README and `src/SMT/Backend/Base.agda`: https://github.com/wenkokke/schmitty
- agda-core README: https://github.com/jespercockx/agda-core
- Cockx & Abel, *Elaborating dependent (co)pattern matching*, JFP 2020 (introduction, footnote on case trees in the core).
- Abel, Danielsson, Eriksson, *A graded modal dependent type theory with erasure, formalized*, arXiv:2603.29716 (abstract).
- Ljungström & Mörtberg, LICS 2023, arXiv:2302.00151 (abstract only).
