# Lean 4: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A dependently typed functional language and proof assistant, implemented in itself |
| Version read | Lean reference manual for Lean 4.38.0-rc2 (`doc/reference/latest`), read 2026-12-20 |
| Who | de Moura and Ullrich (authors of the Lean 4 system paper); community library Mathlib, community packages lean-smt, lean-auto, ProofWidgets |
| Related | [design](../../design.md), [concepts](../../concepts.md) |

Everything the user writes is elaborated into a small kernel calculus (CIC with universes, inductive types, quotients and an impredicative, proof-irrelevant `Prop`); the compiler erases types and proofs and emits C (or LLVM bitcode) with reference counting and in-place reuse. It is the most mature system that is both a prover and a fast programming language.

Snippets across these pages are copied from the sources unless marked **(sketch)**. Snippets below are short excerpts; the full examples live on the linked pages.

## Core ideas

### 1. Small kernel, untrusted everything else

Parser, macros, elaborator, tactics and deriving handlers can be wrong without making Lean unsound; the kernel re-checks every declaration. → [verification](verification.md#kernel-trust), [metaprogramming](metaprogramming.md#7-limits-soundness-and-cost)

```
text ─parse→ Syntax ─macros (loop)→ Syntax ─elab→ Expr ─kernel→ ✔ ─compile→ IR → C
```

### 2. Proof-irrelevant `Prop` makes refinements free

Subtypes are a value plus an erased proof, represented exactly like the value. → [type-system](type-system.md#subtypes-are-refinement-types)

```lean
def nine : { n : Nat // n % 3 = 0 } := ⟨9, by rfl⟩
```

### 3. A termination ladder, not a yes/no

Structural, well-founded, `partial_fixpoint` (partial correctness), `partial` (opaque), `unsafe`/`implemented_by`. → [type-system](type-system.md#3-termination)

```lean
  | x+1, y+1 => do ack x (← ack (x+1) y)
partial_fixpoint
```

### 4. SMT-style automation that emits kernel proofs; outside trust is a named axiom

`grind` closes goals with ordinary proof terms; `native_decide`/`bv_decide` add one axiom per call, visible to `#print axioms`. → [verification](verification.md)

```lean
example (a b c : Nat) (h₁ : a = b) (h₂ : b = c) : a = c := by grind
```

### 5. Syntax is user-extensible, hygienically

`notation` → `macro` → `syntax` + `macro_rules` → `elab`, linked by syntax kinds; Lean's own `do`, tactics, `html%` and `json%` are built this way. → [metaprogramming](metaprogramming.md#3-macros-elaborators-syntax-and-the-meta-phase)

```lean
macro "const" e:term : term => `(fun x => $e)   -- the macro's x never captures the user's
```

### 6. A `meta` phase with separate dependency tracking

Compile-time code is marked `meta`; `meta import` rebuilds on compiled-code changes, plain imports only on signature changes. → [metaprogramming](metaprogramming.md#the-meta-phase)

### 7. Functional but in-place

Exact reference counts let unshared values be mutated and dead cells reused; each built-in type has a logical model and a separate runtime representation. → [runtime](runtime.md)

```
-- IR: isShared x_1 → reuse the cons cell … otherwise → ctor_1[List.cons] x_6 x_7
```

### 8. Effects are monads, `do` is the surface

Transformer stacks, `IO` opaque to the logic, `vcgen` for Hoare-style reasoning over monadic code. → [effects](effects.md)

## What we take

Detailed items on each page; headlines:

- Small kernel, untrusted elaborator; trust as one named axiom per external decision; `grind` as the shape of our automation; `vcgen` Hoare triples over handlers; external kernel replay → [verification](verification.md#what-we-take)
- The termination ladder including `partial_fixpoint`; subtypes as erased refinements and `Decidable` as the bridge → [type-system](type-system.md#what-we-take)
- Logical + runtime model with proved replacements; FBIP reference counting → [runtime](runtime.md#what-we-take)
- One extensible syntax pipeline; hygiene; `MacroM` vs elaborators; untrusted derivation; proof by reflection; the `meta` phase; one HTML grammar; delaborators → [metaprogramming](metaprogramming.md#what-we-take)
- Pluggable `pure`/`bind` in `do` → [effects](effects.md#what-we-take)

## What we leave

- **Proof-assistant UX as the default.** Unchanged.
- Type classes as the answer to everything; `Prop`/universes exposed to users; auto-bound implicits → [type-system](type-system.md#what-we-leave)
- Invisible uniqueness; total-by-convention arithmetic; C-only FFI, no JS target → [runtime](runtime.md#what-we-leave)
- Mapped types via codes; transparency knobs; classes as compute engine; `Name`-only runtime types; unchecked compile-time IO; advisory syntax typing; global syntax categories → [metaprogramming](metaprogramming.md#what-we-leave)
- Monad transformers as the effect system → [effects](effects.md#what-we-leave)

## Questions for us

- **Is Lean our kernel, our proof export target, or neither?** The external-kernel ecosystem (export format, Rust and Lean kernels) makes "export to Lean for independent checking" cheap to add later.
- Quotients vs canonical representatives; `partial`/`Div`/`partial_fixpoint`; a linear-arithmetic normalizer in conversion → [type-system](type-system.md#questions-for-us)
- `grind` triggers on `law`s; WP-per-handler for Layers; floats in verified code → [verification](verification.md#questions-for-us)
- `reify (reflect t) = t`; kernel evaluation speed for IAM; do macros see types; one grammar mechanism or built-ins; closures carrying their `Expr` → [metaprogramming](metaprogramming.md#questions-for-us)

## Pages

- [assessment.md](assessment.md) — this page
- [type-system.md](type-system.md) — inductive types, structures, indexed families, subtypes, `Prop`/universes, proof irrelevance, definitional equality, quotients, axioms, termination, type classes, coercions, `Decidable`
- [metaprogramming.md](metaprogramming.md) — type-level computation, universe pattern, mapped/literal types, transparency, deriving, macros/elaborators/syntax, `Syntax`/`Expr`, hygiene, the `meta` phase, extensible `do`, runtime reflection, proof by reflection, DSLs (`html%`, `jsx%`, `json%`, IMP), limits, scorecard
- [verification.md](verification.md) — term proofs, tactics, `decide`/`native_decide`, `grind`, `bv_decide`, `vcgen`, lean-smt/lean-auto, axiom tracking, `lake comparator` and external kernels
- [runtime.md](runtime.md) — compiler pipeline, IR, reference counting and reuse, arrays and maps, borrowing and FFI, logical vs runtime models
- [effects.md](effects.md) — `do`, desugaring, monad transformers, `IO`/`EIO`/`BaseIO`/`ST`, exceptions, tasks and `Async`
- [tooling.md](tooling.md) — Lake, editor, Mathlib and build performance
- [memory.md](memory.md) — memory model: object layout, compiler-inserted reference counting and reuse, uniqueness and `markLinear`, closures, cycles, concurrency, FFI ownership, performance evidence

## Sources

Official documentation, read in full (2026-12-20) for the language pages: every page listed below was downloaded and read to the end; no page was inaccessible. Release-note pages (`doc/reference/latest/releases/*`) were excluded from the crawl except v4.22.0, fetched separately. The metaprogramming research separately records a partial read of a few pages (`Custom-Operators` skimmed, `Extending--do--Notation` first ~70%, `Implementing-Linters` first section, `ToExpr.lean` first 80 lines, ProofWidgets `Elab.lean` first 140 of 161 lines).

**Lean reference manual** — https://lean-lang.org/doc/reference/latest/ (188 pages)
- (index), `Introduction/`, `Elaboration-and-Compilation/`, `Interacting-with-Lean/`, `Attributes/`, `Axioms/`, `External-Kernels/`, `ValidatingProofs/`, `platforms/`, `the-index/`, `Source-Files-and-Modules/`, `Namespaces-and-Sections/`
- `The-Type-System/`: `Functions`, `Propositions`, `Universes`, `Inductive-Types`, `Quotients`
- `Definitions/`: `Definitions`, `Example-Declarations`, `Headers-and-Signatures`, `Modifiers`, `Recursive-Definitions`, `Theorems`
- `Terms/`: `Conditionals`, `Function-Application`, `Function-Types`, `Functions`, `Holes`, `Identifiers`, `Numeric-Literals`, `Pattern-Matching`, `Proofs`, `Quotation-and-Antiquotation`, `Structures-and-Constructors`, `Type-Ascription`, `do--Notation`
- `Type-Classes/`: `Basic-Classes`, `Class-Declarations`, `Deriving-Instances`, `Instance-Declarations`, `Instance-Synthesis`
- `Coercions/`: `Coercing-Between-Types`, `Coercing-to-Function-Types`, `Coercing-to-Sorts`, `Coercion-Insertion`, `Implementation-Details`
- `Functors___-Monads-and--do--Notation/`: `API-Reference`, `Laws`, `Lifting-Monads`, `Syntax`, `Varieties-of-Monads`
- `IO/`: `Async`, `Console-Output`, `Control-Structures`, `Environment-Variables`, `Files___-File-Handles___-and-Streams`, `Logical-Model`, `Mutable-References`, `Processes`, `Random-Numbers`, `System-and-Platform-Information`, `Tasks-and-Threads`, `Timing`
- `Iterators/`: `Consuming-Iterators`, `Iterator-Combinators`, `Iterator-Definitions`, `Reasoning-About-Iterators`, `Run-Time-Considerations`
- `Basic-Propositions/`: `Logical-Connectives`, `Propositional-Equality`, `Quantifiers`, `Truth`
- `Basic-Types/`: `Arrays`, `Bitvectors`, `Booleans`, `Byte-Arrays`, `Characters`, `Finite-Natural-Numbers`, `Fixed-Precision-Integers`, `Floating-Point-Numbers`, `Integers`, `Lazy-Computations`, `Linked-Lists`, `Maps-and-Sets`, `Natural-Numbers`, `Optional-Values`, `Ranges`, `Strings`, `Subtypes`, `Sum-Types`, `The-Empty-Type`, `The-Unit-Type`, `Tuples`
- `Tactic-Proofs/`: `Custom-Tactics`, `Naming-Bound-Variables`, `Options`, `Reading-Proof-States`, `Running-Tactics`, `Tactic-Reference`, `Targeted-Rewriting-with--conv`, `The-Tactic-Language`
- `The-Simplifier/`: `Configuring-Simplification`, `Invoking-the-Simplifier`, `Rewrite-Rules`, `Simp-Normal-Forms`, `Simp-sets`, `Simplification-vs-Rewriting`, `Terminal-vs-Non-Terminal-Positions`
- `The--grind--tactic/`: `Algebraic-Solver-_LPAR_Commutative-Rings___-Fields_RPAR_`, `Annotating-Libraries-for--grind`, `Associativity-and-Commutativity`, `Bigger-Examples`, `Case-Analysis`, `Congruence-Closure`, `Constraint-Propagation`, `E___matching`, `Error-Messages`, `Homomorphism-Annotations`, `Interactive-Mode`, `Linear-Arithmetic-Solver`, `Linear-Integer-Arithmetic`, `Local-Definitions`, `Minimizing--grind--calls`, `Reducibility`
- `The--mvcgen--tactic/`: `Enabling--mvcgen--For-Monads`, `Overview`, `Predicate-Transformers`, `Proof-Mode`, `Verification-Conditions`
- `The--vcgen--tactic/`: `Discharging-Verification-Conditions`, `Enabling--vcgen--For-Monads`, `Overview`, `Predicate-Transformers`, `Verification-Conditions`
- `Notations-and-Macros/`: `Custom-Operators`, `Defining-New-Syntax`, `Elaborators`, `Extending--do--Notation`, `Extending-Lean___s-Output`, `Macros`, `Notations`, `Precedence`
- `Run-Time-Code/`: `Boxing`, `Foreign-Function-Interface`, `Multi-Threaded-Execution`, `Reference-Counting`
- `Build-Tools-and-Distribution/`: `Lake`, `Managing-Toolchains-with-Elan`
- `Lean-as-a-Library/`: `HTML`, `JSON`
- `Linters-and-Code-Quality/`: `Implementing-Linters`, `Linters-and-Warnings`, `Linting-Workflows`
- `Error-Explanations/`: index plus `ctorResultingTypeMismatch`, `dependsOnNoncomputable`, `inductionWithNoAlts`, `inductiveParamMismatch`, `inductiveParamMissing`, `inferBinderTypeFailed`, `inferDefTypeFailed`, `invalidDottedIdent`, `invalidField`, `projNonPropFromProp`, `propRecLargeElim`, `redundantMatchAlt`, `synthInstanceFailed`, `unknownIdentifier`

**Theorem Proving in Lean 4** — https://lean-lang.org/theorem_proving_in_lean4/ (13 pages): (index), `Introduction`, `Dependent-Type-Theory`, `Propositions-and-Proofs`, `Quantifiers-and-Equality`, `Tactics`, `Interacting-with-Lean`, `Inductive-Types`, `Induction-and-Recursion`, `Structures-and-Records`, `Type-Classes`, `The-Conversion-Tactic-Mode`, `Axioms-and-Computation`

**Functional Programming in Lean** — https://lean-lang.org/functional_programming_in_lean/ (71 pages)
- (index), `Introduction`, `Acknowledgments`, `Next-Steps`, `Interlude___-Propositions___-Proofs___-and-Indexing`, `Interlude___-Tactics___-Induction___-and-Proofs`
- `Getting-to-Know-Lean/`: index, `Additional-Conveniences`, `Characters___-Strings___-and-Slices`, `Datatypes-and-Patterns`, `Evaluating-Expressions`, `Functions-and-Definitions`, `Polymorphism`, `Structures`, `Summary`, `Types`
- `Hello___-World___/`: index, `Additional-Conveniences`, `Running-a-Program`, `Starting-a-Project`, `Step-By-Step`, `Summary`, `Worked-Example___--cat`
- `Overloading-and-Type-Classes/`: index, `Additional-Conveniences`, `Arrays-and-Indexing`, `Coercions`, `Controlling-Instance-Search`, `Positive-Numbers`, `Standard-Classes`, `Summary`, `Type-Classes-and-Polymorphism`
- `Monads/`: index, `Additional-Conveniences`, `Example___-Arithmetic-in-Monads`, `One-API___-Many-Applications`, `Summary`, `The-IO-Monad`, `The-Monad-Type-Class`, `do--Notation-for-Monads`
- `Functors___-Applicative-Functors___-and-Monads/`: index, `Alternatives`, `Applicative-Functors`, `Structures-and-Inheritance`, `Summary`, `The-Applicative-Contract`, `The-Complete-Definitions`, `Universes`
- `Monad-Transformers/`: index, `A-Monad-Construction-Kit`, `Additional-Conveniences`, `Combining-IO-and-Reader`, `More-do-Features`, `Ordering-Monad-Transformers`, `Summary`
- `Programming-with-Dependent-Types/`: index, `Indexed-Families`, `Indices___-Parameters___-and-Universe-Levels`, `Pitfalls-of-Programming-with-Dependent-Types`, `Summary`, `The-Universe-Design-Pattern`, `Worked-Example___-Typed-Queries`
- `Programming___-Proving___-and-Performance/`: index, `Arrays-and-Termination`, `Bounded-Numbers`, `Insertion-Sort-and-Array-Mutation`, `More-Inequalities`, `Proving-Equivalence`, `Special-Types`, `Summary`, `Tail-Recursion`

**Metaprogramming in Lean 4** (community book, https://github.com/leanprover-community/lean4-metaprogramming-book, `lean/` sources, read for the metaprogramming research): `main/01_intro`, `02_overview`, `03_expressions`, `04_metam`, `05_syntax`, `06_macros`, `07_elaboration`, `08_dsls`, `09_tactics`, `10_cheat-sheet`; `extra/01_options`, `extra/03_pretty-printing` (`extra/02_attributes` is an empty file upstream)

**ProofWidgets4** (https://github.com/leanprover-community/ProofWidgets4, `main`): `README.md`, `ProofWidgets/Data/Html/Basic.lean`, `Data/Html/Jsx.lean`, `Data/Html/Elab.lean` (first 140 of 161 lines), `ProofWidgets/Component/Basic.lean`, `Demos/Jsx.lean`, `Demos/Macro.lean`

**Lean 4 source** (https://github.com/leanprover/lean4, `master`): `src/Init/Dynamic.lean`, `src/Lean/ToExpr.lean` (first 80 lines), `src/Lean/Meta/Eval.lean`

**Papers, release notes, packages**
- de Moura & Ullrich, *The Lean 4 Theorem Prover and Programming Language* (CADE 2021), read in full: https://lean-lang.org/papers/lean4.pdf
- Ullrich & de Moura, *Counting Immutable Beans* (IFL 2019), abstract only for these pages; [memory](memory.md#sources) read the full text, whose 16-byte header and per-page allocator are superseded (8-byte header; mimalloc since 4.35): https://arxiv.org/abs/1908.05647
- Lean 4.22.0 release notes (new compiler default, `grind`, experimental module system): https://lean-lang.org/doc/reference/latest/releases/v4.22.0/
- de Moura, *Scalable Software Verification in Lean 4* (2026 talk slides; `SymM`, `vcgen` scaling, Velvet vs Dafny, preliminary): https://leodemoura.github.io/static/svil26/
- lean-smt README: https://github.com/ufmg-smite/lean-smt
- lean-auto README: https://github.com/leanprover-community/lean-auto

**Not read:** Mathlib's own documentation; the full text of *Counting Immutable Beans*; the *Beyond Notations* paper (IJCAR 2020, cited by the manual and book); the ProofWidgets ITP 2023 paper; Lean's `Lean.Elab.Deriving.*` sources; Mathlib's tactic sources. Claims about `MetaM`/`TacticM` internals in the `my_assumption` elaborator, `getStructureFieldsFlattened`, `registerSimplePersistentEnvExtension`'s exact field names, `match_expr`, `mkDecideProof` and the `ac_nat` reifier come from general knowledge and are marked as sketches.
