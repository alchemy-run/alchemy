# Rocq: type system

Gallina, the language of Rocq terms, is the Calculus of Inductive Constructions (CIC): dependent functions, inductive and coinductive types, a hierarchy of sorts with an impredicative `Prop`, cumulative and optionally polymorphic universes, and a syntactic termination check in the kernel. This page shows the calculus through code and compares it with Lean 4 at each step: the two share an ancestor but differ on proof irrelevance, quotients, cumulativity, termination checking and dependent matching. Back to [overview](overview.md). Erasure and extraction are on [runtime](runtime.md); trust, axioms and kernel bugs on [verification](verification.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not compiled.

---

## 1. Gallina in one screen

A **term** is anything the kernel types: functions, data, types and proofs are all terms. `Definition`, `Fixpoint` and `Inductive` add constants to the **global environment** (the ordered list of declarations the kernel has accepted). **(sketch)**

```coq
Inductive color := Red | Green | Blue.             (* an enumeration *)

Definition next (c : color) : color :=
  match c with Red => Green | Green => Blue | Blue => Red end.

Fixpoint length {A} (l : list A) : nat :=
  match l with nil => 0 | cons _ t => S (length t) end.

Theorem next_3 : forall c, next (next (next c)) = c.
Proof. destruct c; reflexivity. Qed.               (* a theorem is a constant whose type is a proposition *)
```

The manual's formal grammar has only sorts, variables, constants, `∀`, `λ`, application and `let`; inductive types, `match` and `fix` are added by the inductive chapter. **(real, manual "Typing rules", abridged)**

```
#. the sorts SProp, Prop, Set, Type(i) are terms.
#. variables … are terms.   #. constants … are terms.
#. if x is a variable and T, U are terms then ∀x:T, U (forall x:T, U) is a term.
#. if x is a variable and T, u are terms then λx:T. u (fun x:T => u) is a term.
#. if t and u are terms then (t u) is a term.
#. if x is a variable, and t, T and u are terms then let x := t : T in u is a term.
```

## 2. Inductive and coinductive types

### Inductive types, parameters and indices

**Parameters** are fixed across constructors; **indices** vary per constructor and make an **inductive family** (a type indexed by values). The kernel generates eliminators `_rect`, `_ind`, `_rec`, `_sind` and checks **strict positivity** (the type being defined never occurs to the left of an arrow in a constructor argument). **(real, manual "Matching objects of dependent types")**

```coq
Inductive listn : nat -> Set :=
| niln : listn 0
| consn : forall n:nat, nat -> listn n -> listn (S n).
```

`Variant` declares a non-recursive type without induction schemes; 9.3 adds sugar for anonymous constructor arguments. **(real, 9.3 release notes)**

```coq
Variant t := C1 of a & b & c | C2 x y of P x & Q y.
```

Mutual and nested inductives are kernel primitives (Lean translates them away). Since 9.2 induction hypotheses for nested arguments are generated when an `All` predicate is registered (`Scheme All`).

### Coinductive types: positive versus negative

A **coinductive** type has possibly infinite values, built by **corecursion** that must be **guarded** (every corecursive call is under a constructor). The manual itself warns that the classic "positive" style breaks **subject reduction** (the property that reducing a well-typed term keeps its type) and recommends records with primitive projections. **(real, manual "Coinductive types")**

```coq
CoInductive Stream : Set := Seq : nat -> Stream -> Stream.          (* positive: discouraged *)

Set Primitive Projections.
CoInductive Stream : Set := Seq { hd : nat; tl : Stream }.          (* negative: "advised" since 8.9 *)
Axiom Stream_eta : forall s: Stream, s = Seq (hd s) (tl s).         (* η is lost, consistent to assume *)
```

Lean 4 has no coinductive data types in the kernel (only `coinductive` predicates in `Prop`, [Lean type system](../lean4/type-system.md#partial_fixpoint-non-termination-you-can-still-reason-about)); Rocq's interaction trees ([effects](effects.md#4-interaction-trees)) depend on them.

## 3. Numbers and text

The logical numbers are inductive: `nat` (unary, `O`/`S`) in `Corelib`, and binary `positive`, `N`, `Z` (in `Stdlib`, written `5%Z`). Since 8.10–8.20 the kernel also has **primitive** types implemented by machine operations, each declared as an axiom with a specification. **(real, manual "Primitive objects")**

```coq
Primitive int := #int63_type.
Primitive eqb := #int63_eq.
Axiom eqb_correct : forall i j, (i == j)%uint63 = true -> i = j.

Primitive float := #float64_type.
Primitive mul := #float64_mul.
Axiom mul_spec : forall x y, Prim2SF (x * y)%float = SF64mul (Prim2SF x) (Prim2SF y).

Primitive array := #array_type.          (* persistent arrays, Conchon–Filliâtre representation *)
Primitive string := #string_type.        (* byte strings, 8.20 *)
```

"These primitive declarations are regular axioms. As such, they must be trusted and are listed by the `Print Assumptions` command." Primitive arrays are *persistent*: `t.[i <- a]` leaves `t` usable; one version is a real OCaml array and the others are lists of differences, so access to an old version can be O(n). The traditional `string` of `Stdlib` is a list of `ascii` characters.

| Type | Logic | Kernel reduction | Extraction |
| --- | --- | --- | --- |
| `nat` | unary inductive | by constructors (slow) | inductive, or user-mapped to `int` (unchecked) |
| `Z`, `N`, `positive` | binary inductives | by constructors | inductive, or mapped to `Zarith` (unchecked) |
| `PrimInt63.int` | axiomatized + specs | native machine ops | `Uint63` module the user supplies |
| `PrimFloat.float` | axiomatized + specs (Flocq-style `SF64`) | IEEE ops of the host | `Float64` module the user supplies |
| `PArray.array` | axiomatized + specs | persistent array | `Parray` module (copy of the kernel's) |
| `PrimString.string` | axiomatized + specs | native | OCaml `string` |

Lean takes the opposite route for `Nat`: it is an ordinary inductive that the kernel accelerates with GMP, so no axiom appears. Rocq's primitives *are* axioms whose specifications must be trusted; one critical bug was an incorrect specification of `PrimFloat.leb` ([verification](verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)).

## 4. Unions and literals

There are no union types and no literal types. Sums are inductives (`sum A B`, `sumbool`, `option`); a "string literal type" is a subset type. `bool` and `Prop` are distinct, and SSReflect's coercion `is_true : bool -> Prop` (`b = true`) bridges them. **(sketch)**

```coq
Definition Get := { s : string | s = "GET"%string }.       (* a singleton by refinement *)
Inductive method := GET | POST.                             (* or an enumeration *)
Definition port (m : method) : nat := match m with GET => 80 | POST => 443 end.
```

Number and string *notations* (`Number Notation`, `String Notation`) map literals to arbitrary inductive types at parse and print time; they do not create types ([metaprogramming](metaprogramming.md#4-notations-custom-entries-and-literals)).

## 5. Dependent pattern matching

### `match … as … in … return`

In a dependent match the type of each branch differs; the **elimination predicate** (the "motive") must be given when Rocq cannot infer it. Its full form binds the matched term (`as`), the indices (`in`) and the result type (`return`). **(real, manual "Dependent pattern matching")**

```coq
Fixpoint concat (n:nat) (l:listn n) (m:nat) (l':listn m) {struct l} :
 listn (n + m) :=
  match l in listn n return listn (n + m) with
  | niln => l'
  | consn n' a y => consn (n' + m) a (concat n' y m l')
  end.
```

Impossible branches are not omitted: they must be filled. **(real, manual "Patterns in `in`")**

```coq
Definition tail n (v: listn (S n)) :=
  match v in listn (S m) return listn m with
  | niln => False_rect unit          (* "In an impossible branch, you can answer anything" *)
  | consn n' a y => y
  end.
```

### The convoy pattern

The kernel's `match` only refines the *result* type, not hypotheses already in scope. To use the refinement on another variable, the match must return a function over it and the variable is passed after the match: the **convoy pattern**. **(sketch)**

```coq
Definition head_or (n : nat) (v : listn n) (H : n <> 0) : nat :=
  match v in listn k return k <> 0 -> nat with     (* abstract H's type over the index *)
  | niln => fun H0 => match H0 eq_refl with end    (* 0 <> 0 is absurd *)
  | consn _ a _ => fun _ => a
  end H.                                            (* "convoy" H through the match *)
```

When inference fails the error is generic. **(real, manual "When does the expansion strategy fail?")**

```
Error: Unable to infer a match predicate
Either there is a type incompatibility or the problem involves dependencies.
```

### Equations

Equations (Sozeau and Mangin, ICFP 2019) compiles Agda-style clauses to eliminators and `noConfusion`, adds well-founded recursion with `by wf`, and generates equation lemmas and a functional elimination principle (`funelim`). The plugin is outside the kernel and "the resulting definitions are axiom-free". **(real, Equations `examples/Basics.v`)**

```coq
Equations vtail {A n} (v : vector A (S n)) : vector A n :=
  vtail (cons a v') := v'.                                  (* no impossible branch to write *)

Equations vzip {A B C n} (f : A -> B -> C) (v : vector A n) (w : vector B n) : vector C n :=
vzip f nil _ := nil ;
vzip f (cons a v) (cons a' v') := cons (f a a') (vzip f v v').

Equations diag {A n} (v : vector (vector A n) n) : vector A n :=
diag (n:=O) nil := nil ;
diag (n:=S ?(n)) (cons (@cons a n v) v') := cons a (diag (vmap vtail v')).
```

Index arithmetic is still painful. Equations' own vector example opens with: "To avoid transport hell, we reason on the total space `[Σ n : nat, vector A n]`", and needs `Set Equations With UIP` for that. **(real, `examples/working_with_vectors.v`)**

### Why it is harder than in Agda or Lean

| | Rocq | [Agda](../agda/overview.md) | [Lean 4](../lean4/type-system.md#pattern-matching) |
| --- | --- | --- | --- |
| Kernel match | `match … as … in … return`, one level, motive explicit or inferred | Clauses checked by unification (`--without-K` optional) | Compiled by the elaborator to `casesOn`; kernel sees recursors |
| Impossible cases | Must be written (`False_rect`, absurd matches) unless Equations | Absurd pattern `()` | Omitted; elaborator proves them |
| Refining other hypotheses | Convoy pattern by hand | Automatic | Automatic (`match h : e`, generalization) |
| UIP / K | Not provable in general; `Eqdep.eq_rect_eq` axiom or `Definitional UIP` flag | On by default (K), off with `--without-K` | Holds definitionally (proof-irrelevant `Prop`) |

## 6. Termination: the guard condition

### Structural recursion checked syntactically in the kernel

A `Fixpoint` must recurse on a **strict subterm** of one argument (its **structural argument**), and the kernel checks this with a syntactic **guard condition**: "a syntactic check triggered every time a fixpoint is type-checked". It reduces terms before checking, propagates subterm information through `match` and nested fixpoints, and recognizes nested inductives (`list tree` inside `tree`). **(real, manual "Minimal guard condition")**

```coq
Fixpoint mod2 (n : nat) : nat :=
  match n with
  | 0 => 0
  | S p => match p with 0 => 1 | S q => mod2 q end      (* q is a subterm of p, hence of n *)
  end.

Fail Fixpoint wrongplus (n m : nat) {struct n} : nat :=
  match m with 0 => n | S p => S (wrongplus n p) end.   (* recurses on m, annotated n *)
```

The error names the offending call. **(sketch: assembled from the message templates in `vernac/himsg.ml`, not captured from a run)**

```
Recursive definition of wrongplus is ill-formed.
In environment …
Recursive call to wrongplus has principal argument equal to "n" instead of a subterm of "n".
```

Turning the check off proves `False`, and re-enabling it does not re-check earlier definitions. **(real, manual "The Guard Condition")**

```coq
#[bypass_check(guard)]
Fixpoint loop (n : nat) : False := loop n.
Goal False. Proof. exact (loop 0). Qed.
```

### Beyond structural recursion

| Mechanism | How | Unfolds in proofs |
| --- | --- | --- |
| `Fixpoint` | guard condition | by `simpl`/`cbn` (when the structural argument is a constructor) |
| `Program Fixpoint … {measure f}` | `Fix` over `well_founded`, obligations | through a generated `fix_eq` lemma, often painful |
| `Function … {wf R x}` | generates induction principle and equations | via lemmas |
| `Equations … by wf x` | `Acc`-based recursion, `funelim` | via `simp` equations |
| `bypass_check(guard)` | none | yes, but unsound |

There is no partiality construct (no `partial def`): non-termination is modelled with coinduction (`itree` `Tau` steps, [effects](effects.md#4-interaction-trees)), fuel, or `Acc` with a separate termination proof. Compare Lean's ladder of structural / well-founded / `partial_fixpoint` / `partial` ([Lean type system §3](../lean4/type-system.md#3-termination)): Lean keeps termination out of the kernel; Rocq keeps it in, and pays with the largest single category of kernel bugs ([verification](verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)).

## 7. Sorts: `Prop`, `SProp`, `Set`, `Type`

A **sort** is the type of a type. **(real, manual "Sorts")**

```
Sort ≡ {SProp, Prop, Set, Type(i) | i ∈ {1, 2, …}}
Prop : Type(1),  Set : Type(1),  Type(i) : Type(i+1)
```

### Impredicative `Prop`

A sort is **impredicative** when a type quantifying over the whole sort still lives in that sort. Products into `Prop` stay in `Prop` whatever the domain. **(real, manual typing rules)**

```
Prod-Prop:   E[Γ] ⊢ T : s    s ∈ Sort    E[Γ::(x:T)] ⊢ U : Prop
            ─────────────────────────────────────────────────────
                        E[Γ] ⊢ ∀x:T, U : Prop
```

`Set` is predicative unless `-impredicative-set` is passed, which changes the theory and is reported by `Print Assumptions`.

### Elimination restrictions are the erasure rule

A `match` on a proof in `Prop` may only build another proof, except for **empty** and **singleton** inductives (one constructor whose arguments are all proofs: `eq`, `and`, `False`), which may eliminate into any sort. The manual states the reason: "All values of a type that has a sort `Set` are extractable. No values of a type that has a sort `Prop` are extractable." **(real, manual "Destructors")**

```coq
Fail Definition choice (A B: Prop) (x:or A B) :=
  match x with or_introl _ _ a => true | or_intror _ _ b => false end.
```

The kernel's message, as printed for a sort-polymorphic `sum` instantiated at `Prop`: **(real, `test-suite/output/sort_poly_elim_error.out`)**

```
Incorrect elimination of "p" in the inductive type "sum@{Prop ; ℓ1 ℓ2}":
the return type has sort "Type" while it should be SProp or Prop.
Elimination of an inductive object of sort Prop
is not allowed on a predicate in sort "Type"
because proofs can be eliminated only to build proofs.
```

Data with a proof inside uses `sig` (`{x : A | P x}`, data in `Type`) instead of `ex` (`exists x, P x`, a proof in `Prop`); the standard library keeps both families (`sig`/`ex`, `sumbool`/`or`, `sumor`), the price of the split.

### `Prop` is not definitionally proof-irrelevant

Two proofs of the same `Prop` are not convertible. Proof irrelevance is an optional axiom (`ProofIrrelevance.proof_irrelevance`), consistent with the theory. This is the main logical difference from Lean, where `Prop` *is* definitionally irrelevant ([Lean type system](../lean4/type-system.md#proof-irrelevance-and-erasure)).

### `SProp`: definitional irrelevance, opt-in

`SProp` (Gilbert et al., POPL 2019) holds **strict propositions**: all inhabitants are convertible. It is impredicative and not cumulative; only empty `SProp` types eliminate into relevant sorts. **(real, manual "SProp")**

```coq
Theorem irrelevance (A : SProp) (P : A -> Prop) : forall x : A, P x -> forall y : A, P y.
Proof. intros * Hx *. exact Hx. Qed.

Fail Check (fun (A:SProp) => A : Type).          (* no cumulativity out of SProp *)
Inductive Squash (A:Type) : SProp := squash : A -> Squash A.
```

The manual's status line matters for trust: "The status of strict propositions is experimental. In particular, conversion checking through bytecode or native code compilation currently does not understand proof irrelevance."

### `Definitional UIP`

**UIP** (uniqueness of identity proofs) says any two proofs of `x = y` are equal. The flag `Definitional UIP` lets an equality type live in `SProp`, which makes UIP a definitional rule. It also breaks termination of reduction when combined with impredicative `Prop`. **(real, manual "Non Termination with UIP", abridged)**

```coq
Set Definitional UIP.
Inductive seq {A} (a:A) : A -> SProp := srefl : seq a a.
Axiom all_eq : forall (P Q:Set), seq P Q.
Definition transport (P Q:Set) (x:P) : Q := match all_eq P Q with srefl _ => x end.
...
Fail Timeout 1 Eval lazy in c (top -> top) (fun x => x) c.   (* "infinitely reduces to itself" *)
```

### Sort polymorphism (8.19+)

Definitions can quantify over sorts as well as levels, so one inductive serves `Prop`, `SProp` and `Type`; 9.2 infers **elimination constraints** between sort variables. **(real, manual "SProp", 9.3)**

```coq
Inductive eq@{s; u} (A : Univ@{s;u}) (a : A) : A -> Prop := eq_refl : eq A a a.
Record RSToS'@{s s'; u u'| s' -> s +} (A : Univ@{s;u}): Univ@{s';u'} := { rsprj : A }.
```

## 8. Universes

### Cumulativity and algebraic universes

`Type(i) ≤ Type(j)` for `i ≤ j`, and `Prop ≤ Set ≤ Type(i)` (`SProp` is related to nothing): **cumulativity** makes a small type usable where a larger one is expected, so Rocq needs no `ULift`/`PLift` in everyday code. Users write `Type` and the system invents a level per occurrence, keeping a global graph of constraints that must stay acyclic. **(real, manual "Sorts")**

> "From the user point of view we consequently have `Type : Type`. … Typing expressions that violate the acyclicity of the graph of constraints results in a Universe inconsistency error."

### Monomorphic by default, polymorphic on request

A monomorphic definition fixes one global level for each `Type` in it, so self-application fails; `Polymorphic` binds the levels per definition. **(real, manual "Polymorphic Universes")**

```coq
Definition identity {A : Type} (a : A) := a.
Fail Definition selfid := identity (@identity).          (* identity.u0 < identity.u0 *)

Polymorphic Definition pidentity {A : Type} (a : A) := a.
Polymorphic Definition selfpid := pidentity (@pidentity).  (* instantiated at u and u0, u0 < u *)
```

Universe errors name constraints, often far from the code that created them. **(real, `test-suite/output/bug_17002.out`, `UnivBinders.out`)**

```
Universe inconsistency. Cannot enforce u < v because v = u.
Universe inconsistency. Cannot enforce a < a because a = a.
```

**Template polymorphism** (the older mechanism that makes `prod nat nat : Set` and `prod True True : Prop` without explicit instances) still exists for standard inductives; 9.0 reworked it "bringing it closer to a complete subsumption by sort polymorphism". Several critical bugs came from template polymorphism missing constraints.

**Cumulative inductives** (`#[universes(cumulative)]`) add subtyping between instances of one polymorphic inductive, with variance inferred by the kernel. Five critical bugs fixed in 9.2.1/9.3.1 were variance-inference errors.

| | Rocq | Lean 4 |
| --- | --- | --- |
| Cumulativity | Yes (`Type i ≤ Type j`, `Prop ≤ Set`) | No (`ULift`, `PLift`, `PSum`…) |
| Default | Monomorphic global levels | Every definition universe-polymorphic |
| User annotation | `@{u v}`, `Polymorphic`, `Set Universe Polymorphism` | `.{u}` |
| Sort polymorphism | Yes (8.19) | No (`Sort u` covers `Prop` via `imax`) |
| Typical error | `Universe inconsistency. Cannot enforce …` | `stuck at solving universe constraint` |

## 9. Records, type classes, canonical structures, coercions

### Records and primitive projections

`Record` declares a one-constructor inductive with projections; with `Set Primitive Projections` the projections are kernel primitives with **η** (any record value is convertible to the constructor applied to its projections). 9.3 adds update syntax `{| t with n := v |}`.

### Type classes: proof search by `eauto`

A class is a record; an instance is a definition; resolution "is a variant of the `eauto` tactic that does proof search with a set of lemmas (the instances)". **(real, manual "Typeclasses")**

```coq
Class EqDec (A : Type) :=
  { eqb : A -> A -> bool ;
    eqb_leibniz : forall x y, eqb x y = true -> x = y }.

Program Instance prod_eqb `(EA : EqDec A, EB : EqDec B) : EqDec (A * B) :=
  { eqb x y := match x, y with
               | (la, lb), (ra, rb) => andb (eqb la ra) (eqb lb rb)
               end }.
```

### Canonical structures: unification hints

A **canonical structure** registers an instance that unification uses to solve problems of the form `projection ?s ≡ value`, keyed only by the head symbol of the value. This is how Mathematical Components builds its algebraic hierarchy. **(real, manual "Canonical Structures")**

```coq
Module EQ.
  Record class (T : Type) := Class { cmp : T -> T -> Prop }.
  Structure type := Pack { obj : Type; class_of : class obj }.
  Definition op (e : type) : obj e -> obj e -> Prop :=
    let 'Pack _ (Class _ the_cmp) := e in the_cmp.
  ...
End EQ.

Fail Check 3 == 3.
Definition nat_eq (x y : nat) := Nat.compare x y = Eq.
Definition nat_EQcl : EQ.class nat := EQ.Class nat_eq.
Canonical Structure nat_EQty : EQ.type := EQ.Pack nat nat_EQcl.
Check 3 == 3.                                    (* now resolves: nat is the key *)
```

Hierarchy Builder (Cohen, Sakaguchi, Tassi, FSCD 2020) generates the packed-class boilerplate from declarations; MathComp 2 is built on it ([metaprogramming](metaprogramming.md#hierarchy-builder)).

| | Type classes | Canonical structures |
| --- | --- | --- |
| Mechanism | Proof search over instances (backtracking `eauto`) | Unification hints keyed on head symbols |
| Predictability | Can loop or be slow; `Hint Mode`, priorities | Deterministic, but key overlap is silently ignored with a warning |
| Used by | `Proper`/setoid rewriting, std++, Iris | MathComp, Hierarchy Builder |
| Lean analogue | Lean's only mechanism (tabled resolution) | None; Lean uses classes everywhere |

### Coercions

`Coercion f : A >-> B` inserts `f` where an `A` is found but a `B` expected; also coercions to functions (`Funclass`) and sorts (`Sortclass`), as in `mon_car :> Type` in a record. Coercion paths form a graph; ambiguous paths are warned about.

## 10. Modules and functors

Rocq has an ML-style module system: **module types** (signatures), **functors** (modules parameterized by modules), opaque (`:`) and transparent (`<:`) ascription, `Include`. It is in the kernel. **(sketch)**

```coq
Module Type ORDERED.
  Parameter t : Type.
  Parameter lt : t -> t -> Prop.
  Axiom lt_trans : forall x y z, lt x y -> lt y z -> lt x z.
End ORDERED.

Module MakeSet (O : ORDERED).
  Definition set := list O.t.
  ...
End MakeSet.

Module NatSet := MakeSet NatOrdered.   (* NatOrdered : ORDERED proved elsewhere *)
```

The module system is the second-largest source of critical bugs after the guard condition: missing substitutions when strengthening functors (fixed 9.0.1 and 9.2.0), subtyping ignoring uniform parameters (9.3.1), and two 2026 bugs where `rocqchk` accepted forged module aliases proving `False` ([verification](verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)). Lean has no module system in the kernel.

## 11. Equality, setoids, and no quotients

The kernel's equality is the inductive `eq` (Leibniz equality). There are **no quotient types**: to treat two values as equal by a relation, Rocq uses **setoids** (a type with an equivalence relation) and **generalized rewriting**, where functions must be shown to respect the relation (`Proper`) before `rewrite` can work under them. **(sketch, after manual "Generalized rewriting")**

```coq
From Stdlib Require Import Setoid Morphisms.

Definition eqmod3 (a b : nat) := a mod 3 = b mod 3.
#[export] Instance eqmod3_equiv : Equivalence eqmod3. Admitted.
#[export] Instance add_proper : Proper (eqmod3 ==> eqmod3 ==> eqmod3) Nat.add. Admitted.

Goal forall a b c, eqmod3 a b -> eqmod3 (a + c) (b + c).
Proof. intros a b c H. rewrite H. reflexivity. Qed.     (* setoid rewrite, using add_proper *)
```

| | Rocq | Lean 4 | Cubical [Agda](../agda/overview.md) |
| --- | --- | --- | --- |
| Quotients | None; setoids, `Proper`, canonical representatives | `Quot` primitive + `Quot.sound` axiom ([Lean](../lean4/type-system.md#quotients)) | Higher inductive types (set quotients) with computation |
| Function extensionality | Axiom (`functional_extensionality_dep`) | Theorem (from `Quot.sound`) | Theorem (paths) |
| Cost | "Setoid hell": every function needs a `Proper` proof | One axiom; awkward under nested inductives | Cubical type checking cost |

Rewrite rules (8.20, experimental) let users declare symbols with computation rules, which can encode quotient-like types, but "ill-typed rewrite rules will lead to mistyped expressions" and their use is reported by `Print Assumptions` and `rocqchk -axiom-free`.

## 12. Axioms

Gallina with no axioms is constructive; everything classical is an axiom from `Stdlib`, and `Print Assumptions` lists what a constant depends on ([verification](verification.md#axioms-and-consistency)).

| Axiom (Stdlib module) | States | Notes |
| --- | --- | --- |
| `functional_extensionality_dep` (`FunctionalExtensionality`) | pointwise-equal functions are equal | Consistent; Lean proves it |
| `propositional_extensionality` | equivalent propositions are equal | Inconsistent with some guard-condition corner cases, fixed in 9.0.1 and 9.3.1 |
| `classic` (`Classical_Prop`) | `P \/ ~P` | Consistent with impredicative `Prop` |
| `proof_irrelevance` | two proofs of a `Prop` are equal | Lean has it definitionally |
| `Eqdep.Eq_rect_eq.eq_rect_eq` (`Eqdep`) | UIP / Streicher's K | Used by `dependent destruction`; Equations avoids it |
| `constructive_indefinite_description`, `choice` variants | choice principles | Description + excluded middle is inconsistent with impredicative `Set` (critical bug list) |

## 13. Ownership and linearity

None. CIC has no linear, affine or uniqueness types, no notion of memory, and no mutation. Ownership enters Rocq only as a *logic* embedded in it: Iris's separating conjunction and points-to, RustBelt's lifetime logic, VST ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

## 14. Soundness and known holes

| Hole | Status | Reported by `Print Assumptions` |
| --- | --- | --- |
| `Admitted`, `Axiom` | User-visible | Yes |
| `bypass_check(guard / positivity / universes)`, `Unset Guard Checking` | Disables a kernel check | Yes (flags) |
| `Definitional UIP`, `-impredicative-set`, rewrite rules | Changes the theory | Yes |
| Primitive types | Axioms with specs | Yes |
| `vm_compute`, `native_compute` | Trusted engines | **No** |
| Kernel bugs | About 110 recorded since 8.0; 5 open | n/a |

Details and the bug history are on [verification](verification.md).

## Scorecard against Lean 4

| Feature | Rocq | Lean 4 |
| --- | --- | --- |
| Inductive families | Kernel; strict positivity; mutual and nested in the kernel | Kernel; mutual/nested translated by the elaborator |
| Coinductive data | Kernel (positive or negative via primitive records) | No (predicates only) |
| Dependent matching | `as/in/return`, convoy pattern, Equations plugin | Elaborated, impossible cases automatic |
| Termination | Syntactic guard in the kernel; WF via plugins | Elaborator; WF via `WellFounded.fix` |
| Proof irrelevance | `SProp` only; axiom for `Prop` | Definitional for `Prop` |
| Universes | Cumulative, monomorphic by default, sort polymorphism | Non-cumulative, polymorphic by default |
| Quotients | None (setoids) | `Quot` |
| Classes | Type classes and canonical structures | Type classes only |
| Modules | ML module system with functors in the kernel | Namespaces, no functors |
| Primitive numbers | int63, float64, arrays, strings as axioms | `Nat`/`Int` GMP-accelerated inductives; `UInt*`/`Float` |

## Options and questions

- **An option is a `Prop`/`Type` split enforced by elimination restrictions**, which makes erasure a typing rule; the cost is duplicated families (`sig`/`ex`). Lean has the same rule with definitional irrelevance on top. A third choice is erasure by quantity (Idris 2's `0`, [Idris 2](../idris2/overview.md)).
- **Termination in the kernel or in the elaborator?** Rocq's kernel guard condition accepts more programs directly but produced about 21 critical bugs; Lean compiles recursion to recursors outside the kernel.
- **Cumulativity** removes lifting boilerplate but brings variance inference into the kernel (five critical bugs fixed in December 2026).
- **Quotients:** Rocq shows the cost of having none (setoid rewriting everywhere); Lean shows the cost of one axiom. Open question 7 ([design](../../design.md#open-question-7-quotients-and-canonical-forms)) has both data points.
- **Two instance mechanisms** (classes and canonical structures) serve different libraries well; one mechanism is simpler to learn.

## Sources

- Rocq reference manual sources (`doc/sphinx` at `rocq-prover/rocq` master, 2026-12-19): `language/cic.rst` (read in full: terms, typing rules, subtyping, impredicative `Set`), `language/core/sorts.rst` (full), `language/core/inductive.rst` (inductives, positivity, eliminators, guard condition, elimination restrictions; sections read), `language/core/coinductive.rst` (full), `language/core/primitive.rst` (full), `language/core/records.rst`, `language/core/modules.rst` (skimmed), `language/extensions/match.rst` (dependent matching sections and error list), `language/extensions/canonical.rst` (first half), `addendum/type-classes.rst` (first third), `addendum/universe-polymorphism.rst` (introduction, errors, template polymorphism), `addendum/sprop.rst` (full), `addendum/program.rst` (first half), `addendum/rewrite-rules.rst` (first part), `addendum/generalized-rewriting.rst` (skimmed)
- `doc/sphinx/changes.rst`: summaries of 8.19, 8.20, 9.0, 9.1, 9.2, 9.3
- `test-suite/output/sort_poly_elim_error.out`, `bug_16219.out`, `bug_17002.out`, `UnivBinders.out`, `Fixpoint.out`: real error messages; `vernac/himsg.ml`: guard error text
- Equations (https://github.com/mattam82/Coq-Equations): `README.md`, `examples/Basics.v`, `examples/working_with_vectors.v`, `examples/Equations_Tutorial_VeriMag.v`
- Sozeau and Mangin, *Equations Reloaded*, ICFP 2019 (cited for the plugin's design; not re-read here)
- Gilbert, Cockx, Sozeau, Tabareau, *Definitional Proof-Irrelevance without K*, POPL 2019 (cited by the manual for `SProp`)
- Hierarchy Builder README (https://github.com/math-comp/hierarchy-builder)
- `dev/doc/critical-bugs.md`: counts of guard, module, universe and variance bugs
