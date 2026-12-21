# F*: type system

F* is a dependent type theory with **refinement types** whose side conditions are proved by an SMT solver (Z3) rather than by proof terms, and with **equality reflection**: anything the solver can prove equal is treated as the same type. Those two choices make F* code read like ML with comments that happen to be checked, and they make type checking undecidable. Since mid-2026 the type system is also much simpler than the papers describe: computation types carry no weakest-precondition indices any more, and a `requires` is just an implicit `squash` argument. This page covers data, refinements, dependent types, computation types, termination, erasure, positivity and universes, type classes, normalization, SMT patterns, the proof-instability problem and the soundness record. Back to [overview](overview.md). Effects in depth are on [effects](effects.md); the trusted base and proof workflow on [verification](verification.md).

Snippets are **(real)** when copied or lightly abridged from a cited file (path relative to the F* repository at tag `v2026.12.20` unless stated), **(sketch)** when written for this page and not compiled.

---

## 1. Values and data

### Inductive types and records

A **constructor** is a function that builds a value of an inductive type; every constructor `C` gets a **discriminator** `C?` (a boolean test) and **projectors** `C?.field` whose argument type is refined by the discriminator. **(real, `doc/book/code/Part1.Inductives.fst`)**

```fstar
type three =
  | One_of_three : three
  | Two_of_three : three
  | Three_of_three : three

let only_two_as_int (x:three { not (Three_of_three? x) })
  : int
  = match x with
    | One_of_three -> 1
    | Two_of_three -> 2                 // no third arm: SMT proves it unreachable

type point3D = { x:int; y:int; z:int}
let translate_X (p:point3D) (shift:int) = { p with x = p.x + shift}
```

Exhaustiveness is a semantic check: the solver proves the missing cases impossible from the refinement on `x`. Records are nominal; the book calls a record "just a tuple with user-chosen names for its fields". Tuples go up to arity 14 (`a & b`, `(x, y)`); dependent pairs are written `x:a & b x` with values `(| x, y |)`. There is no `null`.

### Numbers and text

`int` is the unbounded mathematical integer; `/` and `%` are Euclidean; `nat` is a refinement of `int` (section 2). Machine integers (`FStar.UInt8`…`UInt128`, `Int8`…, `SizeT`) are separate abstract types whose arithmetic takes an overflow **precondition** instead of wrapping. Since the 2026 "overloading by type" change they use the ordinary operator names. **(real, `doc/book/PoP-in-FStar/book/part1/part1_modules.rst`)**

```fstar
let f (x y : FStar.UInt32.t) (n m : FStar.SizeT.t) (i j : int)
  : Pure (FStar.UInt32.t & FStar.SizeT.t & int)
         (requires FStar.UInt32.fits (v x + v y) /\ FStar.SizeT.fits (v n + v m))
         (ensures fun _ -> True)
  = x + y,     // FStar.UInt32.( + )
    n + m,     // FStar.SizeT.( + )
    i + j      // Prims.( + )
```

Wrapping arithmetic is a different operator (`+%^`). `string` has been kept valid UTF-8 since December 2026 (PR #4947), and real literals have been parsed into an exact mantissa/exponent form since a 2026 soundness fix (section 13). Floats exist as `FStar.Float32`/`Float64` (model files), outside the SMT-proved core.

### Equality: `=`, `==` and `eqtype`

`=` is decidable boolean equality and only exists on an **`eqtype`** (a type F* has checked to contain no functions); `==` is **propositional equality**, a logical statement on any type, usable only in specifications. **(real, part1_equality.rst)**

```fstar
val ( = ) (#a:eqtype) (x:a) (y:a) : bool
val ( == ) (#a:Type) (x:a) (y:a) : prop
```

F* derives `eqtype` for each type definition. A type that contains functions must be declared `noeq`, and `unopteq` asks F* to decide per instance. `=` is compiled to the target language's structural comparison.

| Trade-off | Gain | Cost |
| --- | --- | --- |
| Two equalities | `==` works on functions, infinite objects, `prop`; `=` runs | Users must learn which is which; `f1 = f2` is a type error, `f1 == f2` is fine |
| `eqtype` inferred | No `deriving Eq` boilerplate | A function field silently changes a type's equality class; `noeq` is required |

---

## 2. Refinement types and subtyping

A **refinement type** `x:t{p}` is the subset of `t` whose values satisfy the formula `p`. It has the same run-time representation as `t`, and no proof object is stored. **(real, part1_getting_off_the_ground.rst)**

```fstar
let nat  = x:int{x >= 0}
let pos  = x:int { x > 0 }
let even = x:int { x % 2 = 0 }
let zero = x:int{ x = 0 }          // a singleton: F*'s nearest thing to a literal type
let incr5 (x:int) : y:int{y = x + 1} = x + 1
```

### How SMT discharges a refinement

**Subtyping** here is semantic: `x:t{p}` is a subtype of `t`, and `e : t` is accepted at `x:t{p}` when the solver proves `p[e/x]`. No proof term is built, so F* "implicitly trusts its encoding to SMT logic and the correctness of the Z3 solver", proofs are irrelevant by construction, and one term has many types (`17 : int`, `nat`, `x:int{x = 17}`). **(real, part1_prop_assertions.rst, verbatim list)**

```
* Trust: F* implicitly trusts its encoding to SMT logic and the correctness of the Z3 solver.
* Proof irrelevance: Since no proof term is constructed for proofs done by SMT, a program cannot
  distinguish between different proofs of a fact proven by SMT.
* Subtyping: Since no proof term is constructed, a term like 17 can have many types ...
* Undecidability: ... Yes, typechecking in F* is undecidable.
```

### Error 19

A failed refinement, assertion or termination check is reported as **Error 19**. The book's first error message comes from `let incr (x:int) : nat = x + 1`. **(real, part1_getting_off_the_ground.rst)**

```
Sample.fst(11,26-11,31): (Error 19) Subtyping check failed; expected type
Prims.nat; got type Prims.int; The SMT solver could not prove the query, try to
spell your proof in more detail or increase fuel/ifuel (see also prims.fst(626,
18-626,24))
```

Since the August 2026 SMT restructuring (PR #4378), a failure prints the one obligation that failed and its context instead of the whole verification condition. **(real, PR #4378 description)**

```
  - The SMT solver could not prove the query.
  - Failed to prove: Calc.q
  - In context:
      uu___: Prims.unit
      uu___: Prims.squash Calc.p
```

`assert p` checks `p` at compile time and leaves nothing at run time. `assume p` and `admit ()` add unproved facts; the book says "a proof isn't done until it's free of them".

---

## 3. Dependent types and equality reflection

### Dependent arrows and type-level functions

Arrows are dependent (`x:t0 -> t1` where `t1` mentions `x`), and types are ordinary values computed by ordinary total functions. **(real, `doc/book/code/Part2.HOAS.fst`)**

```fstar
let rec denote_typ (t:typ)
  : Type
  = match t with
    | Bool -> bool
    | Int -> int
    | Arrow t1 t2 -> (denote_typ t1 -> denote_typ t2)
```

### Indexed families, and why F* discourages them

An **index** is an argument of a type constructor that each constructor may set differently (the length in `vec a n`), while a **parameter** is uniform. **(real, `doc/book/code/Vec.fst`)**

```fstar
type vec (a:Type) : nat -> Type =
  | Nil : vec a 0
  | Cons : #n:nat -> hd:a -> tl:vec a n -> vec a (n + 1)

let rec reverse #a #n (v:vec a n) : vec a n =
  match v with
  | Nil -> Nil
  | Cons hd tl -> append (reverse tl) (Cons hd Nil)   // vec a ((n-1)+1) accepted as vec a n: no cast
```

The book's own verdict is "Vectors: Probably not worth it … in F*, where regular lists can easily be used with refinement types, length-indexed vectors are redundant". The idiomatic version is a plain list plus a refinement. **(real, `doc/book/code/LList.fst`)**

```fstar
let rec split_at #a (i:nat) (v:list a { i <= length v })
  : r:(list a & list a){ length (fst r) == i /\ length (snd r) == (length v - i) }
  = if i = 0 then [], v
    else let hd :: tl = v in
         let l, r = split_at (i - 1) tl in
         hd::l, r
```

### Equality reflection makes checking undecidable

**Equality reflection** means a provable equality `x == y` in the context makes `x` and `y` interchangeable in types, which makes F* an **extensional** type theory. Lean, Coq and Agda are **intensional**: they keep "provably equal" and "the same by computation" apart and need explicit casts. **(real, `doc/book/code/ProvableEquality.fst`)**

```fstar
let pconv_vec_nm (#a:Type) (#n #m:nat) (_:(n == m)) (v:vec a n) : vec a m = v

let pconv_der (#a #b:Type) (x y:int)
              (h:((x > 0 ==> a == int) /\ (y > 0 ==> b == int) /\ (x > 0 \/ y > 0)))
              (aa:a) (bb:b)
  : int
  = if x > 0 then aa - 1 else bb + 1          // a == int in this branch, so aa - 1 typechecks
```

The intro states the price directly: "this design also makes typechecking in F* undecidable. The practical consequences of this are that F* typechecker can time-out and refuse to accept your program". Strong normalization is also lost: only closed `Tot` terms are guaranteed to terminate, and "there are no closed proofs of `False`". This is the reason `vec a ((n-1)+1)` needs no cast in F* while Lean needs `▸` ([Lean type system](../lean4/type-system.md#indexed-families-vect-and-fin)).

### Functional extensionality is restricted

Full function extensionality (`(forall x. f x == g x) ==> f == g`) is **unsound** in F*, because the SMT solver's equality is untyped and refinement subtyping can shrink a domain. The book derives `False` from it. **(real, `doc/book/code/ProvableEquality.fst`)**

```fstar
let f (x:nat) : int = 0
let g (x:nat) : int = if x = 0 then 1 else 0
let pos = x:nat{x > 0}
let full_funext_false (ax:funext) : False =
  ax #pos f g;              // f and g agree on pos ...
  assert (f == g);          // ... so the (untyped) SMT equality says f == g
  assert (f 0 == g 0);
  false_elim()
```

The sound version, `FStar.FunctionalExtensionality`, only equates η-expanded functions with an explicit domain (`F.on`, `a ^-> b`). The Core checker has "no eta rule: `fun (x:a) -> f x` is not equal to `f`" (`doc/ref/core_typechecking.md` §6.4).

---

## 4. Computation types

A **computation type** `M t` says that running a term may have at most effect `M` and returns a `t`; the arrows `t -> C` always end in one. **Effect labels** form a lattice, a `let` takes the least upper bound of its parts, and the checker lifts silently up the lattice. Details are on [effects](effects.md).

### The lattice in December 2026

Since PR #4378 (merged 2026-08-11, "+15501 −42827"), `Tot`, `GTot` and `Div` are primitive, and `Pure`, `Ghost`, `Dv`, `PURE`, `GHOST` and `DIV` are bare aliases. **(real, `ulib/Prims.fst` L152–170)**

```fstar
(**** Effects
    In this simplified effect system an effect is just a name.  A
    computation type is [M t (requires pre) (ensures post)], where
    [pre] is a proposition and [post] is a predicate on the result. *)
total assume effect Tot
total assume effect GTot
assume sub_effect Tot ~> GTot
effect Pure  (a: Type) = Tot a
effect Ghost (a: Type) = GTot a
```

| Label | Meaning | Terminates? | Extracted? | Since |
| --- | --- | --- | --- | --- |
| `Tot` | pure, total | yes (checked) | yes | always |
| `GTot` | ghost: total, must be erased | yes | no | always |
| `Nd` (`NDET`) | total but nondeterministic: two calls are not equal | yes | yes | Sep 2026 (#4532) |
| `Div` / `Dv` | may diverge; partial correctness | no | yes | always |
| `Ex`, `St`, `ML` | exceptions / state / everything, as abstract assumed effects | no | yes | reshaped 2026 |
| `Tac` | metaprograms ([metaprogramming](metaprogramming.md)) | no | as plugins | 2018 |

The lattice is `Tot ~> GTot`, `Tot ~> NDET ~> Div ~> STATE ~> ALL`, `EXN ~> ALL`, `NDET ~> TAC` (from `ulib/Prims.fst`, `ulib/FStar.Pervasives.fsti`, `ulib/FStar.All.fsti`). There is deliberately no `GTot ~> Div` edge, because it would let a ghost value of informative type flow into extracted code (CHANGES.md, "The `GHOST ~> DIV` lift has been removed").

### Specifications are a binder and a refinement

A precondition now becomes a trailing implicit `squash` argument and a postcondition becomes a refinement of the result, so `Pure` and `Lemma` are ordinary arrow types. **(real, `doc/ref/simplified_effect_system.md` §4)**

| Position | `E t (requires P) (ensures Q)` becomes |
| --- | --- |
| Arrow codomain | `... -> #(_ : squash P) -> E (x:t{Q x})` |
| Ascription | assert `P` here, and ascribe `E (x:t{Q x})` |

```fstar
val f (bs) : Lemma (requires P) (ensures Q) [SMTPat pats]
// desugars to
bs -> #(_ : squash P) -> Tot (squash Q)
```

A **lemma** is a total function returning `unit` (now `squash Q`), and calling it adds `Q` to what the solver knows. **(real, `doc/book/code/Part1.Lemmas.fst`)**

```fstar
let rec factorial_is_pos (x:int)
  : Lemma (requires x >= 0)
          (ensures factorial x > 0)
  = if x = 0 then ()
    else factorial_is_pos (x - 1)          // the recursive call is the induction hypothesis
```

The migration notes list what users noticed: an `ensures` now participates in unification; `let x : t = e` drops facts when `t` is unrefined; and "`let _ : unit = assert False` … otherwise poisons everything after it" (`simplified_effect_system.md` §12). Two consequences followed shortly after. A pre- or postcondition can no longer determine an implicit argument. Computation types are now invariant in their specification under an equality constraint, because the old covariance "was unsound in negative positions" (CHANGES.md, "Effects").

### `Div` and `Nd`

`Dv t` means "may loop; if it returns, the result has type `t`" (**partial correctness**: correct if it terminates, with no promise that it does). `Dv` code is outside the logic, so a property of it can only be stated in its own type. **(real, `doc/book/code/Divergence.fst`)**

```fstar
let rec collatz_ends_in_one (n:pos)
  : Dv (l:list pos { Cons? l /\ last l == 1 })
  = ...

let rec dv_false () : Dv False = dv_false()
[@@expect_failure]
let tot_false : Tot False = dv_false()                  // rejected: Dv cannot flow into Tot
```

Since August 2026 a top-level `Dv` definition must prove its type inhabited (`nonempty ty`), which "mirrors what Lean does for `partial def`". Before that, `let bad : False = loop ()` was accepted with a warning (CHANGES.md, "Core typechecker", issue #4401, PR #4404). `Nd` sits between `Tot` and `Dv`: it terminates but is not a function. It exists so that global allocation can be total without making two allocations provably equal. **(real, CHANGES.md)**

```fstar
assume val f : unit -> Nd int
let _ () : Nd unit = let x = f () in let y = f () in assert (x == y) // fails
let rec loop (x:int) : Nd int = loop x                               // fails: termination
```

---

## 5. Termination

F*'s check is semantic: each recursive call must prove that a **measure** decreases in the built-in well-founded order `<<`, so termination becomes a refinement proved by SMT. **(real, part1_termination.rst)**

```fstar
let rec length #a (l:list a)
  : Tot nat (decreases l)
  = match l with
    | [] -> 0
    | _ :: tl -> 1 + length tl
// inside the body, length : #a:Type -> m:list a{ m << l } -> nat
```

`<<` relates naturals by `<` and a constructor's sub-terms (including `f x` for a function field `f`, which makes infinitely branching trees work). Lexicographic tuples are written `%[a; b]`. The default measure is "the lexicographic ordering of all the non-function-typed arguments, taken in order from left to right", implicit arguments included, which is why some functions need an explicit `decreases`. **(real, `doc/book/code/Part1.Termination.fst`)**

```fstar
let rec ackermann (m n:nat)
  : Tot nat (decreases %[m;n])
  = if m=0 then n + 1
    else if n = 0 then ackermann (m - 1) 1
    else ackermann (m - 1) (ackermann m (n - 1))

let rec foo (l:list int) : Tot int (decreases %[l;0]) = match l with [] -> 0 | x :: xs -> bar xs
and bar (l:list int) : Tot int (decreases %[l;1]) = foo l    // mutual recursion via the 2nd component
```

Custom well-founded relations plug in with `decreases {:well-founded ...}` (`FStar.LexicographicOrdering`, `FStar.WellFounded` with `acc`). A failed termination proof is Error 19, like any other refinement. The termination story compared with Lean:

| Mechanism | F* | Lean 4 ([type system](../lean4/type-system.md#3-termination)) |
| --- | --- | --- |
| Check | SMT proves `m << l` at each call | structural recursion or a well-founded measure; obligations closed by tactics |
| Default | lexicographic over all non-function args | tries structural recursion on each argument, then guesses a measure |
| Non-termination | the `Dv` effect (partial correctness; nothing stated about it extrinsically) | `partial` (opaque), `partial_fixpoint` (partial-correctness lemmas) |
| Top-level divergent definition | needs `nonempty t` since Aug 2026 | `partial def` needs `Inhabited` |

No coinduction ("F* does not yet support coinduction", part4_div.rst).

---

## 6. Erasure: `GTot`, `erased` and non-informative types

**Ghost** code (`GTot`) is total and fully reasoned about, but guaranteed erased at extraction; `Tot` code may not depend on it. **(real, `doc/book/code/FactorialTailRec.fst`)**

```fstar
let rec factorial (n:nat) : GTot nat = if n = 0 then 1 else n * factorial (n - 1)

let rec factorial_tail (n:nat) (out:nat)
  : Tot (r:nat { r == out * factorial n })          // ghost function used in a spec: fine
  = if n = 0 then out else factorial_tail (n - 1) (n * out)

[@@expect_failure]
let factorial_bad (n:nat) (out:nat) : Tot (r:nat { r == out * factorial n }) = out * factorial n
```

The error is "Computed type "r: nat{r == out * factorial n}" and effect "GTot" is not compatible with the annotated type "r: nat{r == out * factorial n}" effect "Tot"" (part4_ghost.rst). `erased t` is a type of values that exist only in proofs. `hide` and `reveal` move in and out of it, and the checker inserts them automatically. **(real, `ulib/FStar.Ghost.fsti` as quoted in part4_ghost.rst)**

```fstar
[@@ erasable]
val erased (t:Type u#a) : Type u#a
val reveal (#a: Type u#a) (v:erased a) : GTot a
val hide (#a: Type u#a) (v:a) : Tot (erased a)
```

A **non-informative** type is one no `Tot` code can branch on: `Type`, `prop`, `unit` and its subtypes, erasable types, and functions into them. A `GTot s` is promoted to `Tot s` when `s` is non-informative, which is how ghost computations appear freely in types. Erased arguments extract to `()` in OCaml and disappear in C. **(real, `doc/book/code/VecErased.ml`, generated)**

```ocaml
type ('a, 'dummy) vec =
  | Nil
  | Cons of unit * 'a * ('a, unit) vec       (* the erased length index is () *)
```

Compared with Lean, F* has no impredicative proof-irrelevant `Prop` as the erasure boundary. It uses an *effect* (`GTot`) plus a *type* (`erased`), and `prop` is a separate impredicative universe of SMT-provable facts (section 7).

---

## 7. Inductive types: positivity and universes

### Strict positivity

The type being defined may not appear to the left of an arrow in its own constructors, because otherwise a total function can loop and `False` becomes provable. **(real, `doc/book/code/Part2.Positivity.fst`)**

```fstar
[@@expect_failure]
noeq type dyn = | Bool : bool -> dyn | Int  : int -> dyn | Function : (dyn -> dyn) -> dyn
// "Inductive type dyn does not satisfy the strict positivity condition"

#push-options "--__no_positivity"
noeq type non_positive = | NP : (non_positive -> False) -> non_positive
#pop-options
let almost_false (f:non_positive) : False = let NP g = f in g f
let ff : False = almost_false (NP almost_false)        // the escape hatch proves False
```

Higher-order parameters are annotated `[@@@strictly_positive]`, and parameters used nowhere as data are annotated `[@@@unused]`. Misuse is reported as "Binder (t: Type) is marked strictly positive, but its use in the definition is not". Under `Dv`, a negative type like `dyn` with `dyn -> Dv dyn` is allowed, because divergent code cannot be used as a proof.

### Universes

There is a predicative, non-cumulative hierarchy `Type u#0 : Type u#1 : …` ("more similar to Agda's and Lean's than Coq's"), with universe polymorphism only at top level and `FStar.Universe.raise_t` for explicit lifting. **(real, `doc/book/code/Universes.fst`, part2_universes.rst)**

```fstar
let ty_poly : Type u#(a + 1) = Type u#a
type pair (a:Type u#a) (b:Type u#b) : Type u#(max a b) = | Pair : fst:a -> snd:b -> pair a b

[@@expect_failure]
let ty_bad : Type u#0 = Type u#0
// Expected expression of type "Type0"; got expression "Type0" of type "Type u#1"
// without --print_universes:  Expected expression of type "Type"; got expression "Type" of type "Type"
```

The impredicative part is `prop`, an opaque `Type u#0` of propositions. Quantifying over anything, even `Type u#999`, stays in `prop`. **(real, `doc/book/code/Universes.fst`)**

```fstar
let _ : Type u#0 = a:prop -> a
let _ : prop = forall (a:prop). a
let _ : prop = forall (t: Type u#999). t == t
```

The book shows why stratification matters by assuming an unsound `lower : Type u#a -> Type u#0` with an inverse and rebuilding Russell's paradox to obtain `ff : False` (`Russell.fst`). A 2026 fix found that `universe_of_comp` was "unsound for a total effect whose `repr` does not preserve universes" (`simplified_effect_system.md` §7).

---

## 8. Type classes, overloading and coercions

### Type classes

A `class` is a record, an `instance` is a `let` registered for resolution, and `{| ... |}` is an implicit argument found by search. **(real, `doc/book/code/Typeclasses.fst`)**

```fstar
class printable (a:Type) = { to_string : a -> string }
instance printable_int : printable int = { to_string = Prims.string_of_int }
instance printable_list (#a:Type) (x:printable a) : printable (list a) =
  { to_string = (fun l -> "[" ^ FStar.String.concat "; " (List.Tot.map to_string l) ^ "]") }
let print_any_list #a {| _ : printable a |} (l:list a) = to_string l
```

Classes can carry proofs as `squash` fields marked `no_method`, discharged by SMT when an instance is built (`TypeclassesAlt3.fst`). Inheritance is an encoding (a `base` field plus an instance function), and the book warns that **coherence** (one instance per type) is not enforced: in its diamond example, `bound` resolves two inequivalent ways and the proof fails with Error 19. Resolution was a Meta-F* tactic until November 2026, and the book still says so. Since PR #4883 it is native (`FStarC.TypeChecker.TcResolve`), cached by goal with functional dependencies erased, "so that searches through hierarchies with many diamonds no longer take exponential time (#2612)" (CHANGES.md).

### Overloading by type (August 2026)

A name can now denote several definitions, chosen by arity, then by argument types, then by the expected type, comparing only head symbols. **(real, CHANGES.md)**

```fstar
module Client
open IntOps
open BoolOps
let a : int  = f 0      // IntOps.f
let b : bool = f true   // BoolOps.f
let c : int -> int = f  // IntOps.f, from the expected type alone
```

"Overloading resolves a name by type but is not parametric polymorphism", and the change removed the type class that had emulated it for machine integers.

### Coercions

`bool → prop` (`b2t`), `prop → Type` (`squash`), `t ↔ erased t` (`hide`/`reveal`), and any function marked `[@@coercion]` are inserted automatically on a type mismatch (`doc/ref/coercions.txt`). A coercion can carry a precondition. **(real, `doc/ref/coercions.txt`)**

```fstar
[@@coercion]
let int_to_bv1 (#n : pos) (x : int) : Pure (BV.bv_t n) (requires fits x n) (ensures fun _ -> True) = BV.int2bv x
let test1 : BV.bv_t 2 = 1
```

---

## 9. Normalization as proof

The **normalizer** is F*'s built-in evaluator: it reduces terms during type checking (β, δ unfolding, ι matching, ζ recursion). It is how F* computes types (`vec a (factorial 3)` is `vec a 6`), and it can be invoked explicitly instead of the SMT solver. **(real, `ulib/FStar.Pervasives.fsti`; `doc/book/code/Vec.fst`)**

```fstar
val normalize_term (#a: Type) (x: a) : Tot a
val norm (s: list norm_step) (#a: Type) (x: a) : Tot a
(** [assert_norm p] reduces [p] as much as possible and then asks the
    SMT solver to prove the reduct, concluding [p] *)
val assert_norm (p: prop) : Pure unit (requires (normalize p)) (ensures (fun _ -> p))

let proof_by_normalization () : Lemma (pow2 12 == 4096) = normalize_term_spec (pow2 12)
```

The book uses `assert_norm` to test programs and to check a concurrency semantics by evaluation (`assert_norm (forall x. snd (interpret par_inc x) == x + 1)` in `Part2.Par.fst`). `[@@"opaque_to_smt"]` hides a definition from the solver, and `reveal_opaque (`%f) f` (`= norm_spec [delta_once [s]]`) exposes it locally. Compile-time specialization uses the same normalizer ([metaprogramming](metaprogramming.md#4-partial-evaluation-for-extraction)).

---

## 10. SMT patterns, fuel and rlimit

### Lemmas with `SMTPat`

A **trigger** (an SMT pattern) tells the solver when to instantiate a universally quantified fact: when a term matching the pattern appears. `[SMTPat ...]` on a lemma turns it into such a quantifier. This is how F* libraries make an abstract type behave like a built-in theory. **(real, `doc/book/code/SimplifiedFStarSet.fsti`)**

```fstar
#set-options "--fuel 0 --ifuel 0"
val set (a:eqtype) : Type0
val mem (#a:eqtype) (x:a) (s:set a) : bool
val union (#a:eqtype) (s0 s1: set a) : set a
val mem_union (#a:eqtype) (x:a) (s1 s2:set a)
  : Lemma
    (ensures (mem x (union s1 s2) == (mem x s1 || mem x s2)))
    [SMTPat (mem x (union s1 s2))]
```

The book explains the classic failure: writing `[SMTPat (mem x s1); SMTPat (mem x s2)]` instead creates a **matching loop**, in which every instantiation creates new terms that match again ("`mem x (union s s)`, `mem x (union s (union s s))`, and so on … disastrous for solver performance", `under_the_hood/uth_smt.rst`). Since May 2026, patterns can also sit on record fields and type-class methods (#4261).

### Fuel, ifuel and rlimit

Recursive functions are encoded with a **fuel** argument that bounds how many times the solver may unfold them, and **ifuel** bounds how many times it may invert an inductive type. The defaults in `src/basic/FStarC.Options.fst` are:

| Option | Default | Meaning |
| --- | --- | --- |
| `initial_fuel` / `max_fuel` | 2 / 8 | unfoldings of a recursive definition; failed goals are retried at higher fuel |
| `initial_ifuel` / `max_ifuel` | 1 / 2 | inversions of an inductive type |
| `z3rlimit` | 5 | Z3's deterministic resource limit, in F*'s units (scaled by `--z3rlimit_factor`) |
| `z3version` | 5.3.0 | default since October 2026 (was 4.8.5 until early 2025, then 4.13.3) |

`--query_stats` prints each attempt with its fuel and resources. In the book's example, `factorial 3 == 6` fails at fuel 0 and 2 and succeeds at 4.

---

## 11. Proof instability

**Proof instability** means that a proof which verified stops verifying after a change that should not matter: renaming a variable, reordering declarations, adding an unrelated lemma to scope, a new Z3 version, or the operating system. It is F*'s best-known practical problem, and the F* team documents it frankly.

### How big the problem is

| Evidence | Source |
| --- | --- |
| "Between 2–5% of proofs can be unstable in the various projects"; Everest's own "number of unstable proofs is considerably lower", partly because of "all the effort expended to make proofs stable" | Everest perspectives (TOPLAS 2026, §4.3.2), citing Zhou et al.'s Mariposa work |
| Everest: >600,000 SMT-automated obligations in ~80,000 queries; median query 17 ms; **0.74% of queries take >1 s and account for 50.51% of SMT time**; without proof replay "the top 1% of queries accounts for 77%" | Everest perspectives §4.3.1 |
| F* was "pinned to a 2019 version of Z3 for so long" (4.8.5) because upgrades break proofs; behaviour also differs "on Windows versus macOS" | Everest perspectives §4.1, §4.3.2 |
| A proof with no margin "can be knocked over by a shifted fresh-name counter" (`uu___79` → `uu___83`) | `simplified_effect_system.md` §14 |
| "An isolated module check is not evidence": one definition used 0.34 rlimit alone and timed out at rlimit 20 in a full build | `simplified_effect_system.md` §14 |
| Identical SMT text went "from 0.087 rlimit to exhausting 5.000 — a ~57x blow-up" because the VC carried 32 duplicate guards | `simplified_effect_system.md` §6.4 |
| Mariposa (FMCAD 2023) mutated queries by shuffling assertions, renaming symbols and reseeding. Under Z3 4.12.1 the two F* projects were 0.79% (DICE*, 1,536 queries) and 0.23% (vWasm, 1,755 queries) unstable, against 5.01% for a Dafny project; under F*'s then-pinned Z3 4.8.5, 0.53% and 0.06% | Mariposa extended version, appendix Fig. 9 |
| vWasm's stability was engineered: "they disable the non-linear arithmetic solver …, reduce F⋆'s fuel/ifuel settings …, minimize the use of ambient lemmas … manually pick good quantifier triggers … using F⋆'s tactic framework to perform manually-controlled normalization" | Mariposa §IV |
| A Poly1305 lemma proved by SMT succeeded in 0.5% of 200 seeds at the default rlimit and 24% at 100× rlimit; with a canonicalizing tactic, 100% | Meta-F* (ESOP 2019), evaluation table |
| Context pruning (Shake) found "irrelevant query context accounts for 78% of the instability" across projects, but mitigated F* (DICE*) poorly, which the authors blame on the pervasive `ApplyTT` symbol in F*'s encoding | Shake (FMCAD 2024) |

The book reproduces the symptom: with a badly triggered assumption in scope, the same query "took 14 seconds and failed. But if you try the same proof a second time, it succeeds. That's not very satisfying" (`uth_smt.rst`).

### What the community does

| Practice | Mechanism |
| --- | --- |
| Small rlimits | "Committing a proof with a large resource limit is usually a bad idea"; the proof-copilot skill says to cut rlimit "to 2-4x the `used rlimit`" once a proof works |
| `--quake N/k` | re-run each goal N times, report successes ("succeeded 4/5 times") |
| `--z3seed`, `--z3refresh`, `#restart-solver` | expose and reduce dependence on solver state |
| Abstraction | interfaces, `opaque_to_smt`, `irreducible`, explicit instantiation lemmas |
| Context control | `--using_facts_from '* -M.lemma'`; **context pruning** (`--ext context_pruning`, on by default), which removes facts not syntactically reachable from the goal ("learnings from Verus") |
| Turn theories off | `--z3cliopt smt.arith.nl=false` (Vale, Zeta); wrap nonlinear terms in helper functions |
| Structured proofs | `calc` chains, explicit `introduce forall … with`, hoist an arithmetic fact into a lemma "proved in an empty context" ("It is the *context* that is expensive, not the goal") |
| Not SMT | tactics and normalization for the brittle parts ([metaprogramming](metaprogramming.md)) |
| Profile | `--log_queries`, `z3 smt.qi.profile=true`, the Z3 axiom profiler, looking for quantifiers instantiated tens of thousands of times |

### What changed in 2026

**Hints were removed in August 2026.** A **hint** was a recorded **unsat core**, the subset of facts Z3 used, replayed on later runs. Everest called them "instrumental", with drawbacks in repository churn and cores that failed to replay. The changelog: "Proof hints and unsat cores have been removed … Context pruning (`--ext context_pruning`) subsumes what hints used to be good for", and dropping unsat-core production "also removes a significant Z3 performance penalty". At the same time, each leaf goal became its own `(push) (assert (not goal)) (check-sat) (pop)`. `--split_queries` and `--detail_errors` are gone, and only failing goals are retried. The stated side effect: "a proof that relied on ground terms appearing only in a sibling conjunct may need help" (CHANGES.md "SMT"). The same PR deleted "190/222 rlimit settings". HACL* still builds on "a frozen F* version" with hints (hacl-star README, December 2026).

The Pulse checker attacks the problem structurally. It uses "symbolic execution with several small SMT queries, rather than a single query for an entire procedure" and ensures "the proof of a prefix of a procedure body, once completed, cannot be affected by the suffix" (Everest perspectives §4.4).

---

## 12. Unions, literals, linearity: what F* does not have

| Feature | Status in F* | Nearest substitute |
| --- | --- | --- |
| Untagged unions (`A \| B`) | None | Tagged inductives; `either` |
| Literal types | None as such | Singleton refinements `x:int{x = 17}`, `s:string{s = "GET"}` |
| Intersection types | None | Refinement conjunction `x:t{p /\ q}` |
| Structural records / row types | None (nominal records) | Type-level functions computing a record type (section 3) |
| Subtyping beyond refinements | None (no width or depth subtyping on records) | Coercions, type classes |
| Linear / affine types | Removed in 2015 ("the affine types added a lot of complexity to F*'s metatheory") | Separation logic in Pulse: linearity lives in `slprop` resources, not in types ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)) |
| Quotient types | None built in | Custom equivalences with SMT patterns (e.g. `FStar.Set.equal` + `lemma_equal_elim`) |
| Coinduction | None | `Dv` and partial correctness |

The Everest retrospective notes, in a footnote: "With the benefit of hindsight, given the remarkable trajectory of Rust and its use of affine types, one might argue that F★ should have retained support for affine types, allowing it to more easily verify Rust-style code today."

---

## 13. Soundness record

F* has no small kernel that re-checks proof terms, because SMT proofs leave none. Soundness rests on the type checker, the SMT encoding and Z3 ([verification](verification.md#2-the-trusted-computing-base)). The Everest retrospective counts "26 soundness bugs in F★, including three open issues", most of them implementation bugs. Three were conceptual: functional extensionality mixed with subtyping (2018), injectivity of type formers (2020), and classical axioms against monotonic state.

2026 alone fixed these (CHANGES.md and PRs):

| Bug | How `False` was reachable | Fix |
| --- | --- | --- |
| `assume new type b : int -> bool` (#4521) | A distinctness axiom contradicted `bool_inversion` | Emit the axiom only for real type constructors |
| Real literals (#4481, #4486) | The literal string was printed verbatim into SMT-LIB ("could inject arbitrary SMT-LIB (including `(assert false)`)"); the normalizer and Z3 disagreed on negative reals | Exact mantissa/exponent literals |
| Local `let rec` SMT encoding | Results with different captured values were equated | Free variables become arguments |
| `Pulse.Lib.GlobalVar.mk_gvar` (#4534) | Two globals with the same initializer were provably equal, but extraction allocated twice | `mk_gvar` is now `Nd` |
| Top-level `Div` (#4401, fixed Aug 2026) | `let bad : False = loop ()` accepted with a warning | `nonempty` obligation |
| Covariant specs under equality | Unsound in negative positions | Invariance |
| `inspect_pack_comp_inv` | An assumed reflection axiom was refutable by the normalizer | Precondition / new view |
| `--compat_pre_core` (#4605) | Tactics could skip the Core check | Option removed |
| Core guard caching (#4891) | Guards were dropped silently | Fixed |

PR #4378 records how they were found: "We ran Opus 5 to find unsoundnesses in this PR: it found 2 preexisting ones, and 4 new ones. All of them are fixed."

---

## Scorecard

| Feature | F* (December 2026) |
| --- | --- |
| Dependent types | Full, with universes, indexed inductives, type-level functions |
| Refinement types | Central; proved by Z3; no proof terms |
| Type equality | Extensional (equality reflection); undecidable checking |
| Effects in types | A lattice of labels; specs as `squash` binders + result refinements (no WPs since Aug 2026) |
| Termination | Semantic, SMT-checked `decreases`; `Dv` for partial correctness; `Nd` for terminating nondeterminism |
| Erasure | `GTot` effect + `erased` type + non-informative types |
| Positivity / universes | Strict positivity with annotations; predicative, non-cumulative, top-level polymorphism; impredicative `prop` |
| Type classes | Dictionaries; native resolution since Nov 2026; no coherence |
| Overloading | By type, head-symbol based (Aug 2026) |
| Unions / literal / structural types | None (singleton refinements only) |
| Linearity | None in the type system (Pulse separation logic instead) |
| Main pain | Proof instability; undecidable, solver-dependent checking |

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Refinements proved by SMT, no proof terms | ML-like code with checked comments; one value, many types | Trust in an encoder and Z3; no kernel re-check; instability |
| Equality reflection | No casts on index arithmetic; type-level programs "just work" | Undecidable, solver-dependent type checking; loss of strong normalization |
| Specifications as plain types (squash binder + result refinement) instead of WP indices | One representation; F*'s maintainers removed ~140 special cases and found bugs doing it | WP-style compositional reasoning moves into libraries (Pulse) |
| An effect lattice with `Tot`/`GTot`/`Nd`/`Div` | Termination, erasure and nondeterminism are separate, explicit axes | Every function annotation picks a label; no effect polymorphism (see [effects](effects.md)) |
| Lists + refinements over indexed families | Less dependent-pattern-matching pain | Relies on SMT for the index arithmetic |
| Small rlimits, context pruning, per-goal queries as defaults | Stability improves structurally | Some proofs need restating; still not deterministic across solver versions |
| Linearity outside the type system (separation logic) | A simple core calculus | Linearity is a proof obligation, not a type error |

## Sources

- F* repository, tag `v2026.12.20` (https://github.com/FStarLang/FStar), read-only shallow clone:
  - `CHANGES.md` master section (2026 changes: `Nd`, overloading, Core, effects, SMT, hints removal, soundness fixes)
  - `ulib/Prims.fst`, `ulib/FStar.Pervasives.fsti`, `ulib/FStar.All.fsti`, `ulib/FStar.Ghost.fsti` (effect declarations, norm API)
  - `src/basic/FStarC.Options.fst` (fuel, rlimit, Z3 defaults)
  - `doc/ref/simplified_effect_system.md` (the August 2026 effect change; migration notes; instability anecdotes)
  - `doc/ref/core_typechecking.md` (Core checker; no-eta rule)
  - `doc/ref/coercions.txt`
- *Proof-Oriented Programming in F\** (book sources in `doc/book/PoP-in-FStar/book/`): every chapter of parts 1–4 and `under_the_hood/uth_smt.rst`, read in full by me and by reading agents. Code files in `doc/book/code/` cited inline. Online: https://fstar-lang.org/tutorial/
- GitHub PRs read for descriptions and dates: #4378 (simplify effect system, 2026-08-11), #4532 (`Nd`), #4605 (Core as the only VC generator, 2026-11-04), #4883 (native type-class resolution)
- F* releases v2025.01.07 to v2026.12.20 (https://github.com/FStarLang/FStar/releases), for the Z3 version history and dates
- Ahman et al., *Project Everest: Perspectives from Developing Industrial-Grade High-Assurance Software*, ACM TOPLAS 48(2), 2026 (PDF: https://project-everest.github.io/assets/everest-perspectives-2025.pdf), §2.1.1, §4.1–4.4: soundness bugs, instability figures, affine-types footnote
- Swamy et al., *Dependent Types and Multi-Monadic Effects in F\**, POPL 2016 (https://fstar-lang.org/papers/mumon/paper.pdf), abstract and §1: the original effect lattice
- FStarLang/proof-copilot `smtprofiling` skill (https://github.com/FStarLang/proof-copilot), for the rlimit-reduction practice
- hacl-star README (https://github.com/hacl-star/hacl-star), for the frozen F* version
