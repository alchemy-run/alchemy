# Rocq (formerly Coq)

> A proof assistant whose language, Gallina, is a pure, total, dependently typed functional language in which programs, specifications and proofs are all terms. Its one idea: anything you write, however it was produced, is re-checked by a small kernel, so a theorem is only as trusted as that kernel.

The Rocq Team (Inria and partners) · origins 1984, named Coq until **Rocq 9.0 (March 2025)**; current release **9.3.1 (2026-12-15)**, 9.4 in development · implemented in OCaml; programs run only after extraction to OCaml, Haskell or Scheme, or compilation by CertiRocq to C or Wasm · mature and active, two releases a year.

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. The full surface is on [syntax](syntax.md); the research assessment is on [assessment](assessment.md).

---

## The pitch in one program

A compiler from arithmetic expressions to a stack machine, a proof that it is correct for every input, an audit of what the proof rests on, and the OCaml that comes out. **(sketch)**

```coq
From Stdlib Require Import List. Import ListNotations.
From Corelib Require Extraction.

Inductive expr := Const (n : nat) | Plus (a b : expr).          (* source language *)
Fixpoint eval (e : expr) : nat :=
  match e with Const n => n | Plus a b => eval a + eval b end.  (* its meaning *)

Inductive instr := Push (n : nat) | Add.                        (* target language *)
Fixpoint run (p : list instr) (s : list nat) : list nat :=
  match p, s with
  | [], _ => s
  | Push n :: p', _ => run p' (n :: s)
  | Add :: p', x :: y :: s' => run p' (y + x :: s')
  | Add :: p', _ => run p' s                                    (* underflow: total, so must answer *)
  end.

Fixpoint compile (e : expr) : list instr :=
  match e with Const n => [Push n] | Plus a b => compile a ++ compile b ++ [Add] end.

Lemma compile_run : forall e p s, run (compile e ++ p) s = run p (eval e :: s).
Proof.
  induction e as [n | a IHa b IHb]; intros p s; simpl.
  - reflexivity.
  - rewrite <- app_assoc, IHa, <- app_assoc, IHb. reflexivity.
Qed.

Theorem compile_correct : forall e, run (compile e) [] = [eval e].   (* for ALL programs *)
Proof. intros e. rewrite <- (app_nil_r (compile e)), compile_run. reflexivity. Qed.

Print Assumptions compile_correct.   (* "Closed under the global context": no axioms *)
Extraction compile.                  (* let rec compile = function | Const n -> Cons (Push n, Nil) | ... *)
```

The theorem quantifies over every expression, not a test sample; the tactic script between `Proof` and `Qed` is untrusted, because it only builds a proof term that the kernel re-checks. `Print Assumptions` answers "what did I have to believe?", and extraction prints the same function as ordinary OCaml with the proof erased. This is CompCert's method at toy scale: CompCert, the verified C compiler, is the same shape written in Rocq over about 100,000 lines by a 2019 count ([verification](verification.md#large-verified-systems-and-what-they-cost)).

## What makes it different

### A specification is a type, and a proof is a program

By the **Curry–Howard correspondence** (propositions are types, proofs are terms of those types), `Theorem` declares a constant whose type is a proposition. A type can carry its specification: `{ m | m = n + n }` is "a number together with a proof that it doubles `n`". **(sketch)**

```coq
Definition spec (n : nat) := { m : nat | m = n + n }.        (* data in Set + proof in Prop *)

Fixpoint double (n : nat) : nat := match n with O => O | S p => S (S (double p)) end.

Lemma double_ok : forall n, double n = n + n.
Proof. induction n as [|p IH]; simpl; [reflexivity|]. rewrite IH, Nat.add_succ_r. reflexivity. Qed.

Definition double_spec (n : nat) : spec n := exist _ (double n) (double_ok n).
```

The kernel accepts `double_spec` only because `double_ok n` has exactly the type `double n = n + n`; `Extraction double_spec` prints `let double_spec n = double n`, the proof gone.

### Tactics build the proof term; the kernel checks it

A **tactic** is a command that transforms the current **goal** (hypotheses above a line, the claim below) and records a piece of proof term. Editors show the goal after every step. **(sketch)**

```coq
Lemma app_length : forall A (l1 l2 : list A), length (l1 ++ l2) = length l1 + length l2.
Proof.
  intros A l1 l2. induction l1 as [| x t IH]; simpl.
  - reflexivity.
  - rewrite IH. reflexivity.
Qed.
(* goal shown before `rewrite IH`:
     IH : length (t ++ l2) = length t + length l2
     ============================
     S (length (t ++ l2)) = S (length t + length l2)                *)
```

Tactics, type-class search, notations and plugins are all outside the trusted base; the **kernel** (about 36,000 lines of OCaml) re-checks every term, and `rocqchk` can re-check compiled libraries again ([verification](verification.md#the-de-bruijn-criterion-and-rocqs-architecture)).

### Types depend on values

An **inductive family** is a type indexed by values; a function's result type can mention its arguments. **(real, manual "Dependent pattern matching")**

```coq
Inductive listn : nat -> Set :=
| niln : listn 0
| consn : forall n:nat, nat -> listn n -> listn (S n).

Fixpoint concat (n:nat) (l:listn n) (m:nat) (l':listn m) {struct l} : listn (n + m) :=
  match l in listn n return listn (n + m) with
  | niln => l'
  | consn n' a y => consn (n' + m) a (concat n' y m l')
  end.
```

The kernel checks that each branch has the type the `return` clause computes for that constructor; a length bug is a type error. The cost is visible in the `in … return` annotation ([type-system](type-system.md#5-dependent-pattern-matching)); the Equations plugin hides it.

### Every function terminates, and the kernel checks it

Gallina is **total**: a `Fixpoint` must recurse on a structural subterm, checked by a syntactic **guard condition**. Otherwise `Fixpoint loop (n : nat) : False := loop n` would prove anything. **(real, manual "Minimal guard condition")**

```coq
Fail Fixpoint wrongplus (n m : nat) {struct n} : nat :=
  match m with 0 => n | S p => S (wrongplus n p) end.   (* recurses on m, annotated n *)
```

```
Recursive definition of wrongplus is ill-formed.
Recursive call to wrongplus has principal argument equal to "n" instead of a subterm of "n".
```

(error text assembled from the message templates, a sketch.) Non-structural recursion goes through `Program Fixpoint … {measure f}`, `Function` or `Equations … by wf`, each with a termination proof.

### Proofs vanish at run time by a typing rule

`Prop` holds proofs and `Set`/`Type` holds data. A `match` on a proof may only build another proof, so no data can depend on a proof, and extraction can delete every proof. **(real, manual CIC chapter)**

```coq
Fail Definition choice (A B: Prop) (x:or A B) :=
  match x with or_introl _ _ a => true | or_intror _ _ b => false end.
```

```
Elimination of an inductive object of sort Prop
is not allowed on a predicate in sort "Type"
because proofs can be eliminated only to build proofs.
```

(the closing lines of the kernel's message for this kind of match, real, from `test-suite/output/sort_poly_elim_error.out`.) The price is duplicated families: `sig`/`ex`, `sumbool`/`or` ([type-system](type-system.md#elimination-restrictions-are-the-erasure-rule)).

### Decision procedures run inside the kernel

**Proof by reflection** writes a checker in Gallina, proves it sound once, and lets the kernel run it on each goal. `lia` (linear integer arithmetic), `ring`, `field` and `congruence` work this way; an untrusted oracle finds a certificate and a verified checker confirms it. **(sketch)**

```coq
From Stdlib Require Import ZArith Lia.
Goal forall x y : Z, 27 <= 11*x + 13*y <= 45 -> -10 <= 7*x - 9*y <= 4 -> False.
Proof. lia. Qed.
```

`vm_compute` (a bytecode VM in C) and `native_compute` (compile to OCaml) make the kernel's evaluation fast; both are trusted and, unlike axioms, not listed by `Print Assumptions` ([verification](verification.md#vm_compute-and-native_compute-in-the-tcb)).

### Notations build embedded languages that also print

A **notation** maps concrete syntax to a term and is used both for parsing and printing; **custom entries** add a whole grammar. **(real, manual "Custom entries")**

```coq
Declare Custom Entry expr.
Notation "[ e ]" := e (e custom expr at level 3).
Notation "1" := One (in custom expr at level 0).
Notation "x y" := (Mul x y) (in custom expr at level 1, left associativity).
Notation "x + y" := (Add x y) (in custom expr at level 2, left associativity).
Notation "( x )" := x (in custom expr, x at level 3).
Notation "{ x }" := x (in custom expr, x constr).           (* escape back to ordinary terms *)
Notation "x" := x (in custom expr at level 0, x ident).

Check fun x y z => [1 + y z + {f x}].                      (* printed back in the same syntax *)
```

This is how Iris, VST and MathComp present their logics; notations cannot run code at parse time, only `Number Notation`/`String Notation` hooks can.

### Program logics for other languages are libraries

Rocq is the language in which other languages' semantics and logics are proved sound. Iris, a concurrent separation logic, proves a spin lock correct with ownership (`∗`), invariants and Löb induction. **(real, Iris `iris_heap_lang/lib/spin_lock.v`)**

```coq
Local Definition acquire : val :=
  rec: "acquire" "l" := if: try_acquire "l" then #() else "acquire" "l".

Local Lemma acquire_spec γ lk R :
  {{{ is_lock γ lk R }}} acquire lk {{{ RET #(); locked γ ∗ R }}}.
Proof.
  iIntros (Φ) "#Hl HΦ". iLöb as "IH". wp_rec.
  wp_apply (try_acquire_spec with "Hl"). iIntros ([]).
  - iIntros "[Hlked HR]". wp_if. iApply "HΦ"; auto with iFrame.
  - iIntros "_". wp_if. iApply ("IH" with "[HΦ]"). auto.
Qed.
```

RustBelt (Rust's type system), VST (C), CompCert's memory model and interaction trees (effects with handlers) are built the same way ([memory](memory.md#14-proofs-and-erasure), [effects](effects.md#4-interaction-trees)).

### The surprise: Gallina cannot run, print or fail

There is no IO, no exception, no mutation and no `main`. A program runs only after **extraction**, and the user's mappings onto host types are not checked. **(real, manual "Program extraction")**

```coq
Extract Inductive nat => int [ "0" "succ" ]
   "(fun fO fS n -> if n=0 then fO () else fS (n-1))".
(* "it is theoretically possible to build nat values that are larger than OCaml max_int" *)
```

Effects are modelled as monads or interaction trees and executed by a hand-written OCaml driver outside the proof ([effects](effects.md#5-running-interaction-trees)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Theorems about all inputs, re-checked by a kernel | Proofs are terms; tactics and plugins are untrusted | Writing proofs: often 4–10× the code (CompCert: about 3 person-years for the first 42k lines) |
| A precise trust report | `Print Assumptions` lists axioms and disabled checks | VM/native evaluation is not listed; about 110 recorded kernel soundness bugs |
| Specifications in types, erased at run time | The `Prop`/`Set` elimination restriction | Duplicated `sig`/`ex` families, dependent matching by hand |
| Executable code from verified definitions | Extraction to OCaml/Haskell/Scheme; CertiRocq to C/Wasm | Unchecked `Extract` mappings, `Obj.magic`, no native effects |
| The largest body of verified software of any prover | CompCert, Iris/RustBelt, Fiat-Crypto, VST, CertiKOS | Four tactic languages and three metaprogramming systems to learn |
| Proof libraries that survive prover upgrades | ~80 projects in the prover's CI with overlays | A curated Platform that lags releases by months |

## Where it falls short

- Kernel bugs are real: 64 fixed in 9.x releases, many found by AI reviewers in 2026 ([verification](verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)).
- Dependent pattern matching needs `as … in … return` and the convoy pattern ([type-system](type-system.md#the-convoy-pattern)).
- No quotient types: equivalence relations mean setoid rewriting and `Proper` proofs ([type-system](type-system.md#11-equality-setoids-and-no-quotients)).
- Universe inconsistency errors appear far from their cause ([type-system](type-system.md#8-universes)).
- Running anything means extraction with unchecked mappings ([runtime](runtime.md#2-extraction-what-is-erased-and-what-is-trusted)).
- Metaprogramming is fragmented across Ltac, Ltac2, Elpi, MetaRocq and OCaml plugins ([metaprogramming](metaprogramming.md#14-limits)).
- Memory-manipulating proofs need an expert: a four-function spin lock is about 100 lines in Iris ([memory](memory.md#17-what-it-costs-the-programmer)).
- The curated distribution lags the prover by two minor releases ([tooling](tooling.md#opam-the-rocq-platform-and-packages)).

## Try reading this

A small key–value store as it would appear in a real development: imports, a section with a context variable, a type class, lemmas in Ltac and with `lia`, `Example` tests checked by computation, and extraction. **(sketch)**

```coq
From Stdlib Require Import List Arith Lia.
Import ListNotations.
From Corelib Require Extraction.

(** * Association-list store *)

Section Store.
  Context {V : Type}.

  Definition store := list (nat * V).

  Fixpoint lookup (k : nat) (s : store) : option V :=
    match s with
    | [] => None
    | (k', v) :: rest => if k =? k' then Some v else lookup k rest
    end.

  Definition put (k : nat) (v : V) (s : store) : store := (k, v) :: s.

  Lemma lookup_put_eq k v s : lookup k (put k v s) = Some v.
  Proof. simpl. rewrite Nat.eqb_refl. reflexivity. Qed.

  Lemma lookup_put_neq k k' v s : k <> k' -> lookup k (put k' v s) = lookup k s.
  Proof.
    intros Hne. simpl. destruct (k =? k') eqn:E.
    - apply Nat.eqb_eq in E. contradiction.
    - reflexivity.
  Qed.

  Lemma length_put k v s : length (put k v s) = S (length s).
  Proof. reflexivity. Qed.
End Store.                                   (* V is now an implicit argument of each definition *)

Class Default (A : Type) := default : A.
#[export] Instance default_nat : Default nat := 0.

Definition find_or {V} `{Default V} (k : nat) (s : @store V) : V :=
  match lookup k s with Some v => v | None => default end.

Example ex_found : find_or 2 (put 1 10 (put 2 20 [])) = 20.  Proof. reflexivity. Qed.
Example ex_default : find_or 3 (put 1 10 []) = 0.            Proof. reflexivity. Qed.

Lemma lookup_size_bound (s : @store nat) k v :
  lookup k s = Some v -> 1 <= length s.
Proof. intros H. destruct s as [| p s']; simpl in *; [discriminate | lia]. Qed.

Extraction "store.ml" lookup put find_or.
```

`Example` is a theorem whose proof is a computation (`reflexivity` runs `find_or`); `` `{Default V} `` asks type-class resolution for an instance; `#[export]` scopes the instance to importers of this file.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Gallina, the vernacular, Ltac, Ltac2, SSReflect, notations, modules, universes and extraction |
| [assessment](assessment.md) | Status, history, comparison with Lean 4, what to take and leave, open questions |
| [type-system](type-system.md) | CIC, inductive and coinductive types, dependent matching, guard condition, sorts, universes, classes, modules, setoids, axioms |
| [metaprogramming](metaprogramming.md) | Reduction engines, notations, Ltac/Ltac2/SSReflect, MetaRocq, Rocq-Elpi, plugins, proof by reflection |
| [effects](effects.md) | Purity and totality, monads, free monads, interaction trees, Iris weakest preconditions, the driver gap |
| [runtime](runtime.md) | The pipeline, extraction and its trust, verified extraction, CertiRocq, kernel evaluation engines, FFI |
| [memory](memory.md) | Extracted code on OCaml's GC, CertiRocq's GC, and memory models proved in Rocq (Iris, RustBelt, VST, CompCert) |
| [verification](verification.md) | The kernel, `rocqchk`, flags and axioms, the critical-bugs list, proof styles, hammers, MetaRocq, large verified systems |
| [tooling](tooling.md) | opam and the Platform, dune, editors and LSP, CI of reverse dependencies, proof repair and AI, governance |

## Sources

- Rocq reference manual sources (`rocq-prover/rocq` master `c522905`, 2026-12-19): `language/core/inductive.rst`, `language/cic.rst`, `language/extensions/match.rst`, `user-extensions/syntax-extensions.rst` (custom entries), `addendum/extraction.rst`; `test-suite/output/sort_poly_elim_error.out`
- Iris `iris_heap_lang/lib/spin_lock.v`; CompCert figures via [verification](verification.md#large-verified-systems-and-what-they-cost)
- Per-topic sources on each page of this folder
