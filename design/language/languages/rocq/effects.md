# Rocq: effects

Gallina has no effects at all: no IO, no exceptions, no mutation, no non-termination, no concurrency. A Gallina function is a total mathematical function, and the only way a Rocq program touches the world is through extraction to a host language whose driver performs the effects. Effects are therefore *modelled*: as monads, as free monads over an effect signature, as **interaction trees** (a coinductive, executable representation of effectful and possibly non-terminating programs with handlers), and as program logics such as Iris's weakest preconditions for languages defined inside Rocq. This page covers each, with the costs, and compares with Lean 4, where `IO` is executable. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not compiled.

---

## 1. Pure and total, by construction

**Totality** means every function terminates on every input; the guard condition enforces it ([type-system](type-system.md#6-termination-the-guard-condition)). Purity and totality are what make Gallina a logic: if a function of type `nat -> False` could loop, `False` would be inhabited.

| Effect | In Gallina | How it is modelled |
| --- | --- | --- |
| Errors | No exceptions | `option`, `sum`, `Exc`, error monads |
| State | No mutation | State monad; Iris/VST heaps for embedded languages |
| Non-termination | Rejected | Fuel, `Acc`, coinduction (`itree` `Tau`), `Program`/`Equations` with a termination proof |
| IO | None | Effect signatures + interpreters; extraction drivers |
| Concurrency | None | Iris `fork`, CertiKOS layers, ITree schedulers |
| Nondeterminism | None | Relations, `Prop`-valued semantics, choice trees |

Lean 4, in contrast, runs `IO` natively and keeps it opaque to the logic ([Lean effects](../lean4/effects.md#io-eio-baseio-st)). Rocq has nothing to run, so there is nothing opaque: every effect is a datatype or a relation the user can reason about, at the cost of always needing a driver.

## 2. Monads without a built-in `do`

There is no monad class in `Corelib` and no `do` syntax. Libraries (ExtLib, std++, ITrees) define `Monad` type classes and notations such as `x <- m ;; k`. **(sketch, ExtLib style)**

```coq
Class Monad (M : Type -> Type) := {
  ret : forall {A}, A -> M A;
  bind : forall {A B}, M A -> (A -> M B) -> M B }.

Notation "x <- c1 ;; c2" := (bind c1 (fun x => c2)) (at level 61, c1 at next level, right associativity).

Definition State (S A : Type) := S -> A * S.
#[export] Instance Monad_State S : Monad (State S) :=
  { ret A a := fun s => (a, s);
    bind A B m k := fun s => let (a, s') := m s in k a s' }.

Definition tick : State nat unit := fun n => (tt, S n).
Definition twice : State nat unit := _ <- tick ;; tick.
```

Monad laws are theorems the user proves for each instance; nothing enforces them.

## 3. Free monads and the positivity check

A **free monad** over an effect signature `E` represents a program as a tree of requests. The direct definition is rejected by strict positivity when the signature is a functor parameter, so Rocq libraries use the "freer" form, which stores the continuation as a function out of the answer type. **(sketch)**

```coq
(* Rejected: F could put Free F A in a negative position *)
Fail Inductive Free (F : Type -> Type) (A : Type) :=
| Pure : A -> Free F A
| Impure : F (Free F A) -> Free F A.

(* Accepted: an effect E X, and a continuation from its answer X *)
Inductive Freer (E : Type -> Type) (A : Type) : Type :=
| Ret : A -> Freer E A
| Vis : forall X, E X -> (X -> Freer E A) -> Freer E A.
```

`Vis` quantifies over `X : Type`, so `Freer E A` lives one universe above `X`; universe polymorphism or a fixed universe of answers is needed, and impredicative encodings in `Prop` do not compute. The inductive version also cannot represent a program that never stops.

## 4. Interaction trees

**Interaction trees** (ITrees: Xia, Zakowski, He, Hur, Malecha, Pierce, Zdancewic, POPL 2020) make the freer monad *coinductive* and add a silent step `Tau`, so divergence is representable and every program is executable. **(real, `theories/Core/ITreeDefinition.v`)**

```coq
Section itree.
  Context {E : Type -> Type} {R : Type}.

  Variant itreeF (itree : Type) :=
  | RetF (r : R)
  | TauF (t : itree)
  | VisF {X : Type} (e : E X) (k : X -> itree)
  .

  CoInductive itree : Type := go
  { _observe : itreeF itree }.
End itree.
```

The ITree definition is a negative coinductive (a primitive record with one projection), the style the manual recommends because it preserves subject reduction ([type-system](type-system.md#coinductive-types-positive-versus-negative)).

### Effects, handlers, interpreters

An **effect** is a type family `E : Type -> Type` (each constructor is an operation, its index is the answer type). A **handler** is a function `E ~> itree F` (forall `X`, `E X -> itree F X`). `interp` folds a handler over a tree, and **equivalence up to taus** (`≈`, "eutt") is the equational theory. **(real, `examples/ReadmeExample.v`)**

```coq
Variant inputE : Type -> Prop :=
| Input : inputE nat.

Definition echo : itree inputE nat
  := x <- trigger Input ;;
     Ret x.

Definition handler {E} (n : nat)
  : inputE ~> itree E
  := fun _ e => match e with
                | Input => Ret n
                end.

Definition echoed (n : nat)
  : itree void1 nat
  := interp (handler n) echo.

Theorem echoed_id : forall n, echoed n ≈ Ret n.
Proof.
  intros n.
  unfold echoed, echo.
  rewrite interp_bind.
  rewrite interp_trigger.
  cbn.
  rewrite bind_ret_l.
  rewrite interp_ret.
  reflexivity.
Qed.
```

| ITrees concept | Algebraic effects with handlers | Effect (TypeScript) |
| --- | --- | --- |
| `E : Type -> Type` | effect signature | a service tag's operations |
| `trigger e` | `perform e` | `yield* Service` and a method call |
| `h : E ~> itree F` | a handler interpreting `E` into `F` | a `Layer` implementing a service in terms of others |
| `interp h t` | `handle t with h` | `Effect.provide(layer)` |
| `E +' F` (sum of signatures) | effect rows | union of requirements `R` |
| `Tau` | a silent step | a fiber yield |
| `≈` (eutt) | observational equivalence | none |

Handlers here are **deep** and resume exactly once per operation (the continuation `k` is a function, so it could be called several times by a handler that wants to, which gives nondeterminism and backtracking interpretations). Recursion is provided by `ITree.iter` and `mrec` (mutual recursion as an effect), which is how ITrees give semantics to `while` loops without a termination proof.

### The library's trust base

ITrees reasons with **paco** (parameterized coinduction) and assumes classical axioms. **(real, `theories/Axioms.v`)**

```coq
From Coq Require Import
  Logic.Classical_Prop
  Logic.ClassicalChoice
  Logic.EqdepFacts
  Logic.FunctionalExtensionality.

(* Consequence of UIP; used by tactic [dependent destrcution] *)
Definition eq_rect_eq := Eqdep.Eq_rect_eq.eq_rect_eq.
Definition classic := Classical_Prop.classic.
Definition choice := ClassicalChoice.choice.
Definition functional_extensionality := @FunctionalExtensionality.functional_extensionality.
Axiom guarded_choice : forall {A B}, @GuardedFunctionalChoice_on A B.
```

The axioms are in `Prop` and are erased by extraction, so the extracted programs still run.

### Who uses it

Vellvm gives LLVM IR an executable, compositional semantics in ITrees (Zakowski et al., ICFP 2021); the ITrees tutorial compiles an imperative language to assembly and proves it correct (`tutorial/Imp2AsmCorrectness.v`); **choice trees** (Chappe et al., POPL 2023) extend the idea with nondeterministic choice for concurrency.

## 5. Running interaction trees

An `itree` is extracted to an OCaml lazy structure; a hand-written OCaml loop observes it, performs each visible event, and feeds the answer back. Because extraction erases the answer type `X`, the driver passes the answer through `Obj.magic`. **(real, `examples/extract-threads/runthread.ml`)**

```ocaml
let rec step fuel m : unit =
  if fuel <= 0 then
    Printf.printf "Out of fuel!\n%!"
  else
    let step = step (fuel - 1) in
    match observe m with
    (* Internal steps compute as nothing *)
    | TauF x -> step x

    (* We finished the computation *)
    | RetF _ -> ()

    (* The only residual effect is Print, which carries just a string *)
    | VisF (s, k) ->
      Printf.printf "%s\n%!" (camlstring_of_coqstring s);
      step (k (Obj.magic ()))
```

The driver is outside the proof. If it answers an event with a value of the wrong type, the program is unsound at run time; if it implements the event's meaning differently from the handler that was verified, the proof says nothing about the run. That is the effect-system version of the extraction trust gap ([runtime](runtime.md#2-extraction-what-is-erased-and-what-is-trusted)). Simpler programs realize IO operations as axioms with `Extract Constant` (the `coq-simple-io` library does this systematically; it is in Rocq's CI).

## 6. Program logics for effectful languages embedded in Rocq

The strongest use of Rocq for effects is to define *another* language with effects and a program logic for it.

### Iris: weakest preconditions and Hoare triples

Iris (Jung et al., "Iris from the ground up", JFP 2018) is a higher-order concurrent separation logic built in Rocq, with a proof mode (Krebbers et al., POPL 2017; MoSeL, ICFP 2018). For a language like `heap_lang` (ML-like, with references, `fork`, CAS), the **weakest precondition** `WP e {{ Φ }}` holds when running `e` is safe and every result satisfies `Φ`; a **Hoare triple** `{{{ P }}} e {{{ x, RET v; Q }}}` is sugar over it. **(real, `iris_heap_lang/lib/spin_lock.v`)**

```coq
Local Definition newlock : val := λ: <>, ref #false.
Local Definition try_acquire : val := λ: "l", CAS "l" #false #true.
Local Definition acquire : val :=
  rec: "acquire" "l" := if: try_acquire "l" then #() else "acquire" "l".
Local Definition release : val := λ: "l", "l" <- #false.

Local Lemma acquire_spec γ lk R :
  {{{ is_lock γ lk R }}} acquire lk {{{ RET #(); locked γ ∗ R }}}.
Proof.
  iIntros (Φ) "#Hl HΦ". iLöb as "IH". wp_rec.
  wp_apply (try_acquire_spec with "Hl"). iIntros ([]).
  - iIntros "[Hlked HR]". wp_if. iApply "HΦ"; auto with iFrame.
  - iIntros "_". wp_if. iApply ("IH" with "[HΦ]"). auto.
Qed.
```

`iLöb` is **Löb induction**: the spin loop is proved by assuming its own spec "later" (one step from now), which is how Iris handles non-terminating loops without a termination argument. Iris proves *partial* correctness by default; a total weakest precondition (`[{ Φ }]`) exists too. The ownership side of the same proof (points-to, invariants, tokens) is explained on [memory](memory.md#3-who-frees-and-when).

### VST: separation logic for CompCert C

VST's Floyd system proves C programs (parsed by CompCert's `clightgen` into Rocq ASTs) against specs written as `PRE`/`POST` with separation-logic `SEP` clauses ([memory](memory.md#vst-separation-logic-for-c)).

### CompCert: effects as traces

CompCert's semantics treats IO as **observable events** (external calls, volatile accesses) collected in a trace; its correctness theorem says the compiled program's traces are those of the source. CertiRocq's `CompileIO` theorem is stated the same way ("terminates with exit code 0 after printing exactly `print_value p v` … or runs out of memory"), with `getchar`/`putchar` and the GC specified as external calls.

## 7. The metalanguage is effectful: Ltac2

Ltac2 is an effectful ML whose effects are specified by laws: non-backtracking IO and mutable data, panics (exceptions not caught by backtracking), and first-class backtracking modelled as streams ([metaprogramming](metaprogramming.md#ltac2-a-typed-ml-with-first-class-backtracking)). It is a working example of giving an effect (backtracking over proof states) an algebraic specification inside a typed language.

## 8. Errors

Errors are values: `option`, `sum`, `Result`-like inductives, or an error effect in an `itree`. There is no exception mechanism and no `panic`. A common unsound shortcut is `Extract Constant failwith_never => "failwith ..."` for a branch the programmer believes unreachable; extraction does not check it.

## 9. Concurrency, async, cancellation, resources

None in Gallina. Concurrency is a property of embedded languages:

| Embedded system | Concurrency model | What is proved |
| --- | --- | --- |
| Iris `heap_lang` | `fork`, CAS, FAA; sequentially consistent | Safety, functional specs, logical atomicity, refinement |
| λRust (RustBelt) | `fork`, non-atomic and atomic accesses; data races get stuck | Soundness of Rust's type system for a core language; `Arc`, `Mutex`, `RwLock`… |
| RustBelt Relaxed (POPL 2020) | C11-style relaxed memory (iRC11) | Found a real data race in `Arc::get_mut` |
| CertiKOS | Concurrent abstraction layers, multicore | Functional correctness of a concurrent kernel |
| ITrees + schedulers | Interleaving as an effect | Example drivers (`extract-threads`) |

Resources (files, sockets) and their cleanup exist only in embedded languages and in extracted host code.

## 10. Rocq versus Lean 4

| | Rocq | Lean 4 |
| --- | --- | --- |
| Effects in the language | None | `IO`, `ST`, `EIO`, tasks, `Async` |
| Reasoning about effectful code | Over models (monads, ITrees, WP of embedded languages) | `vcgen`/`mvcgen` over `WP` instances; `IO` opaque |
| Non-termination | Coinduction (`Tau`), fuel, `Acc` | `partial`, `partial_fixpoint` |
| `do` notation | Library notations | Built in, extensible |
| Running a program | Extraction + host driver | Compiled binary |
| Handlers | ITrees `interp` (a library function, verified laws) | None (transformers) |

## Options and questions it raises

- **An option is interaction trees as the semantic core of effects.** They give handlers, interpreters and an equational theory with proofs, and are executable. The costs: classical axioms and UIP in the library, `Obj.magic` drivers after extraction, and coinduction (paco) for every loop proof.
- **An option is a program logic (weakest preconditions) per handler**, as Iris does per language and Lean's `vcgen` does per monad. A Layer could carry a WP-style spec of the service it provides.
- **Totality plus coinduction** is Rocq's answer to servers and event loops: a server is an `itree` that may produce infinitely many events. Does a new language want that, or Lean's `partial` with partial-correctness lemmas, or a `Div` effect ([open question 3](../../design.md#open-question-3-non-termination))?
- **The driver gap:** whatever performs effects at run time must agree with the handler that was proved. Extraction leaves that to hand-written OCaml; a language with native effects and handlers could close it.
- **Ltac2's laws** show a backtracking effect specified by equations inside an ML; an option for specifying handlers in a new language.

## Sources

- InteractionTrees (https://github.com/DeepSpec/InteractionTrees, shallow clone): `theories/Core/ITreeDefinition.v`, `theories/Axioms.v`, `examples/ReadmeExample.v`, `examples/extract-io/IO.v`, `examples/extract-threads/runthread.ml`, file list of `tutorial/`
- Xia et al., *Interaction Trees: Representing Recursive and Impure Programs in Coq*, POPL 2020 (design summarized from the library's documentation and README; paper not re-read in full)
- Zakowski et al., *Modular, Compositional, and Executable Formal Semantics for LLVM IR* (Vellvm), ICFP 2021; Chappe et al., *Choice Trees*, POPL 2023: cited for their use of ITrees
- Iris (https://gitlab.mpi-sws.org/iris/iris): `iris_heap_lang/lib/spin_lock.v`, `tests/heap_lang.v`; Jung et al., *Iris from the ground up*, JFP 2018; Krebbers, Timany, Birkedal, *Interactive Proofs in Higher-Order Concurrent Separation Logic*, POPL 2017 (cited)
- λRust / RustBelt (https://gitlab.mpi-sws.org/iris/lambda-rust): `README.md`, `lifetime/lifetime_sig.v`; Dang et al., *RustBelt Meets Relaxed Memory*, POPL 2020 (Arc bug, via the paper's page and a search summary)
- CertiRocq README (https://github.com/CertiRocq/certirocq): `CompileIO` theorem statement
- Rocq manual `proof-engine/ltac2.rst` (effects of Ltac2), `language/core/coinductive.rst`
- Gu et al., *CertiKOS*, OSDI 2016 (via search summary of the paper)
