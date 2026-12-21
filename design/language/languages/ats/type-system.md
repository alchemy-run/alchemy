# ATS: type system

ATS types have two layers. The **dynamics** is an impure, call-by-value ML with tuples, records, datatypes, exceptions and references. The **statics** is a separate, simply typed language whose terms index the types of the dynamics: integers, booleans, addresses, and also types, propositions (`prop`) and linear propositions (`view`). Type checking a program generates constraints over the statics, which a solver discharges. Because programs never appear inside types, dependent types coexist with effects and general recursion; the price is that anything you want to say about a program must first be expressed in the static language, which has no user-defined recursive functions. This page covers ATS2 (Postiats) unless it says ATS3. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## Statics and dynamics

The book: "The statics of ATS is a simply-typed language, and the types in this language are called **sorts** so as to avoid some potential confusion (with the types for dynamic terms)." A **sort** is the type of a static term; a **static term** is anything that may appear inside a type.

```
statics:   sorts   int  bool  addr  type  t@ype  viewtype  viewt@ype  prop  view
           terms   n+1   i < j   l+sizeof(a)   list(a, n)   int @ l   FACT(n, r)
dynamics:  types   int(n)   list(a, n)   (pf: a @ l | p: ptr l) -> a
           values  3   list_cons(x, xs)   p
```

Singleton types connect the layers: `int(i)` is the type of the one integer equal to the static `i`, `bool(b)` of the one boolean `b`, `ptr(l)` of the one pointer to address `l`. **(real, book ch. 9)**

```ats
fun g1int_add {i,j:int} (int i, int j): int (i+j) // addition
fun g1int_lt  {i,j:int} (int i, int j): bool (i < j) // less-than
```

The paper that introduced the framework states the design goal directly: "The key salient feature of ATS lies in a complete separation between statics, in which types are formed and reasoned about, and dynamics, in which programs are constructed and evaluated. With this separation, it is no longer possible for a program to occur in a type." (Xi, *Applied Type System*, TYPES 2003.)

## Sorts

The built-in sorts and what inhabits them. "Predicative" sorts (`int`, `bool`, `addr`) are data you compute with in types; "impredicative" ones (`type`, `t@ype`, …) classify dynamic values.

| Sort | Static terms | Notes |
| --- | --- | --- |
| `int` | `0`, `n+1`, `m*n`, `max(a,b)` | Unbounded integers in the solver by default (GMP build) |
| `bool` | `true`, `i < j`, `p && q` | |
| `addr` | `null`, `l + sizeof(a)` | For views; `agz` = non-null addresses |
| `type` | boxed types (one machine word) | `list0(int)`, `string` |
| `t@ype` (`t0p`) | types of any size | `int`, `double`, `@(int, double)` |
| `viewtype` / `viewt@ype` (`vtype`, `vt0p`) | linear types, boxed / any size | `list_vt(a, n)`, `strptr(l)` |
| `prop` | non-linear proof types | `FIB(n, r)`, `MUL(m, n, p)` |
| `view` | linear proof types | `a @ l`, `array_v(a, l, n)` |
| user `datasort` | algebraic static terms | `datasort tree = E of () \| B of (tree, tree)` |

Subset sorts add a predicate. **(real, book ch. 9; `prelude/basics_pre.sats`)**

```ats
sortdef nat = {a: int | a >= 0} // for natural numbers
sortdef pos = {a: int | a >= 1} // for positive numbers
sortdef agz = { l:addr | l > null }
```

The `type` versus `t@ype` split is about **boxing** (whether a value is one pointer-sized word). Polymorphic *functions* need boxed types because their code is shared; *templates* accept any size because they are compiled per instance. Getting this wrong typechecks and then fails during C generation, which the book calls "a compile-time error that may seem mysterious to many programmers". **(real, book ch. 5)**

```ats
fun swap_boxed{a,b:type} (xy: (a, b)): (b, a) = (xy.1, xy.0)    // ok: boxed only
fun swap_boxed{a,b:t@ype} (xy: (a, b)): (b, a) = (xy.1, xy.0)   // typechecks, fails in C codegen:
                                                                 // "cannot figure out the size of a and b"
fun{a,b:t@ype} swap (xy: (a, b)): (b, a) = (xy.1, xy.0)         // template: any size, one C function per instance
```

## Values and data

### Numbers, text, tuples, records

Primitive types map to C types one for one: `int`, `uint`, `lint`, `llint`, `size_t`, `ssize_t`, `char`, `float`, `double`; `bool` becomes C `int`; `string` is a C `char*`. Each integer type has an unindexed form (`int`, "g0") and an indexed form (`int(i)`, "g1"); `Int = [i:int] int(i)`. Arithmetic on `int` is C arithmetic: the book notes that `fact(100)` on `int` "is likely to return 0". The constraint solver uses infinite precision for indices, so **index arithmetic does not model overflow** of the machine values it describes (see [Soundness](#soundness-and-known-holes)).

Strings are C strings, indexed by length; access is bounds-checked statically. **(real, book ch. 9)**

```ats
typedef charNZ = [c:int | c != '\000'] char (c)
fun string_get_at{n:int}{i:nat | i < n} (str: string n, i: size_t i): charNZ
```

Tuples and records come **flat** (unboxed, `@(…)`, `@{…}`) or **boxed** (`'(…)`, `'{…}`, a pointer to a heap block). The book: "if we want to run code with no support of garbage collection (GC), then we should definitely avoid using boxed tuples." **(real, book ch. 2)**

```ats
typedef point2D = @{ x= double, y= double }   // flat record, C struct
val xyz = '( 'A', 1, 2.0 )                     // boxed tuple, heap-allocated, GC'd
```

### Algebraic datatypes, refined by indices

A plain `datatype` is ML's. A **dependent datatype** gives each constructor an index equation; pattern matching then adds those equations as assumptions. **(real, book ch. 10)**

```ats
datatype list (a:t@ype+, int) =
  | list_nil (a, 0) of ()
  | {n:nat} list_cons (a, n+1) of (a, list (a, n))

fun{a:t@ype} list_length {n:nat} .<n>. (xs: list (a, n)): int (n) =
  case+ xs of
  | list_nil () => 0                          // assumption n = 0
  | list_cons (_, xs1) => 1 + list_length (xs1) // assumption n = n1 + 1
```

`t@ype+` declares covariance. `case+` makes non-exhaustive matching an error, `case` a warning, `case-` silent; the same suffixes apply to `val`. The unindexed `list0` and indexed `list` share one runtime representation, with zero-cost casts between them.

There are four "data" declaration forms, one per combination of linear/non-linear and program/proof:

| Declaration | Sort of the result | Runtime | Linear | Example |
| --- | --- | --- | --- | --- |
| `datatype` | `type` | heap nodes, GC or leak | no | `list(a, n)` |
| `datavtype` (`dataviewtype`) | `viewtype` | heap nodes, freed by `~` | yes | `list_vt(a, n)` |
| `dataprop` | `prop` | erased | no | `FIB(n, r)` |
| `dataview` | `view` | erased | yes | `array_v(a, l, n)` |

### Unions, literals, structural types

There are no untagged unions or structural record subtyping; unions are datatypes. Literal types exist only as **singleton types** over the index sorts: `int(3)`, `bool(true)`, `char('a')`. There are no string-literal types (string indices are lengths, not contents). Two shapes recur instead of unions: existentials (`[n:nat] int(n)`) and the opt-type `opt(T, b)` (`T` when `b` holds, uninitialized `T?` otherwise).

## Quantifiers

`{…}` is universal, `[…]` existential, and both may carry guards. **(real, book ch. 9)**

```ats
typedef Nat = [a:int | a >= 0] int (a)          // existential: some natural number
{i:nat} int (i) -> int (i+1)                     // universal with a guard
fun f91 {i:int} .<max(101-i,0)>. (x: int i)
  : [j:int | (i < 101 && j==91) || (i >= 101 && j==i-10)] int (j) =
  if x >= 101 then x-10 else f91 (f91 (x+11))
```

Static arguments are usually inferred; `{..}` asks the checker to synthesize one, `{...}` the rest. `#[b:bool]` binds an existential that the caller can name.

## Constraint solving

Typechecking `fact` below produces three constraints; the built-in solver proves the linear ones and rejects the nonlinear one. **(real, book ch. 9)**

```ats
fun fact{n:nat} (x: int n): [r:nat] int r = if x > 0 then x * fact (x-1) else 1
```

```
For each natural number n, n > 0 implies n - 1 >= 0                         -- linear: solved
For each natural number n and each natural number r1, n > 0 implies n * r1 >= 0  -- nonlinear: rejected
For each natural number n, 1 >= 0 holds                                      -- linear: solved
```

The solver is "based on the Fourier-Motzkin variable elimination method", negating the goal and testing unsatisfiability; DML's paper calls it "a sound but incomplete procedure" with a gcd tightening step for integers, and says a simplex-based solver was tried and "Fourier-Motzkin's method is almost always superior … due to the nature of the constraints encountered in practice" (Xi, *Dependent ML*, JFP). ATS2 can instead export constraints to Z3 ([verification](verification.md#external-solvers-z3)).

Clauses are typechecked **independently**, not under the assumption that earlier clauses failed, because the sequential reading "can have a great negative impact on the efficiency of typechecking". `=>>` opts a clause into sequential reasoning. **(real, book ch. 10)**

```ats
  case+ (xs1, xs2) of
  | (list_cons (x1, xs1), list_cons (x2, xs2)) => list_cons{b}(f (x1, x2), list_zipwith<a1,a2><b> (xs1, xs2, f))
  | (_, _) =>> list_nil ()      // with plain =>, this clause fails: length equality not used
```

## Generics, overloading, abstraction

Polymorphism comes in two forms: **polymorphic functions** `{a:type}` (first-class, boxed only) and **templates** `fun{a:t@ype}` (not first-class, any size, compiled per instance). Ad hoc overloading is by name (`overload + with g1int_add`), not by type classes. Abstraction uses `abstype`/`absvtype`/`absprop`/`absview` with one `assume` per program. Templates also stand in for type classes: a "specific template implementation" (`implement eq_elt_elt<int> (x, y) = …`) plays the role of an instance. Details: [metaprogramming](metaprogramming.md#templates-generics-with-late-binding).

## Dependent and refinement types

ATS's dependent types are **DML-style**: indices come from a fixed constraint domain, not from arbitrary programs. This is closer to refinement types (a base type plus a decidable predicate) than to Lean's full dependent types ([concepts §7](../../concepts.md#7-dependent-types-and-refinement-types)).

### What cannot be said

The book, on the factorial function: "a static function like fact cannot be defined in ATS. The statics of ATS is a simply-typed language that does not allow any recursive means to be employed in the construction of static terms. This design is adopted primarily to ensure that the equality on static terms can be decided based on a practical algorithm."

The workaround is to encode the function as a relation (`dataprop`) and return a proof of it alongside the value. **(real, book ch. 12)**

```ats
dataprop FACT(int, int) =
  | FACTbas(0, 1)
  | {n:nat}{r1,r:int} FACTind(n, r) of (FACT(n-1, r1), MUL(n, r1, r))

fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r) =
  if n = 0 then (FACTbas() | 1)
  else let
    val (pf1 | r1) = ifact (n-1)       // pf1: FACT(n-1, r1)
    val (pfmul | r) = imul2 (n, r1)    // pfmul: MUL(n, r1, r)
  in (FACTind(pf1, pfmul) | r) end
```

A second workaround, with an external solver, is an uninterpreted static constant plus axioms (`stacst fact: int -> int` and two `praxi`s; [verification](verification.md#external-solvers-z3)).

| Want | ATS answer |
| --- | --- |
| Length-indexed lists, bounded indices, sizes | Native: index sorts + solver |
| Type computed by a recursive function of a value (`Row(schema)`) | Not expressible; statics has no recursion over user data. Datasorts give static data, but no functions over them |
| Proof that `f(x)` equals a specification | Relational `dataprop` returned with the result |
| Equality of two programs | Not expressible; programs are not in the statics |
| Quotients, universes, large elimination | Absent |

## Proof functions and erasure

`prfun`/`prfn` define proof functions, `praxi` declares axioms, `prval` binds proofs, `sif`/`scase` branch on statics, `primplement` implements a proof. Proof functions must be **total**: pure, terminating (a metric is required for recursion), exhaustive. Everything left of `|` in a tuple or argument list is a proof and is erased. **(real, book ch. 11)**

```ats
prfun mul_istot {m,n:int} (): [p:int] MUL(m, n, p)
primplement mul_istot{m,n}() = let
  prfun istot {m:nat;n:int} .<m>. (): [p:int] MUL(m, n, p) =
    sif m > 0 then MULind(istot{m-1,n}()) else MULbas()
in
  sif m >= 0 then istot{m,n}() else MULneg(istot{~m,n}())
end
```

Erasure is a theorem of the core calculus: "the evaluation of a well-typed closed dynamic term d can be performed by simply evaluating the erasure of d" (Chen and Xi, ICFP 2005, Theorem 2.6), relying on proof totality. Props may not contain types ("types may contain props but props may never contain types"), which is what lets programs be impure while proofs stay total. Full treatment: [verification](verification.md).

## Termination metrics

A metric is a tuple of naturals in `.<…>.`, ordered lexicographically; each recursive call must decrease it. Required for proof functions, optional for programs (a program without one carries the non-termination effect `ntm`, see [effects](effects.md#effect-tags-on-function-types)). **(real, book ch. 9)**

```ats
fun acker {m,n:nat} .<m,n>. (x: int m, y: int n): Nat =
  if x > 0 then
    if y > 0 then acker (x-1, acker (x, y-1)) else acker (x-1, 1)
  else y + 1

fun isevn {n:nat} .<2*n>.   (n: int n) : bool = if n = 0 then true else isodd (n-1)
and isodd {n:nat} .<2*n+1>. (n: int n) : bool = not (isevn (n))
```

The book's "dependent types for debugging" example shows the practical use: an `isqrt` that loops forever is fixed by adding `{l,r:nat | l < r} .<r-l>.`, after which the looping call becomes a type error. Failed metrics are reported as "unsolved constraint for termetric being strictly decreasing" (string from `src/pats_constraint3_solve.dats`).

## Ownership and linearity in the types

Linearity is a property of the **sort**: a static term of sort `viewtype`/`viewt@ype`/`view` is linear, one of sort `type`/`t@ype`/`prop` is not. "The linearity of a viewtype comes entirely from the view part residing within it": every viewtype `VT` is equivalent to some `(V | T)`, a linear proof `V` paired with plain data `T` (book ch. 13). Argument annotations say what a call does to a linear value. **(real, book ch. 13–15)**

```ats
fun{a:t@ype} ptr_get1 {l:addr} (pf: !a @ l >> a @ l | p: ptr l): a   // !V >> V': borrow, possibly changing type
fun list_vt_2x{n:nat} (xs: !list_vt (int, n) >> _): void               // !T >> _ : preserved, same type
fun{a:t@ype} list_vt_free {n:nat} .<n>. (xs: list_vt (a, n)): void     // no ! : consumed
fn{a:t@ype} swap2 (x1: &a, x2: &a) : void                              // & : call by reference (a left-value)
```

ATS3 writes the same distinction as `~T` (consumed) and `!T` (preserved). **(real, ATS3 `prelude/DATS/VT/list000_vt.dats`)**

```ats
fun loop {i,j:i0} (xs: ~list_vt(x0, i), j0: sint(j)): sint(i+j) = ...   // list_vt_length0: frees the list
fun loop {i,j:i0} (xs: !list_vt(x0, i), j0: sint(j)): sint(i+j) = ...   // list_vt_length1: borrows it
```

There is no affine mode, no uniqueness type, no lifetime or region in the types; borrowing is "consume and give back" (`!`) or a proof function that splits a view and returns a linear function to put it back (`vtakeout`). Full detail: [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## Soundness and known holes

The core calculi are proved sound (subject reduction and progress for DML's λΠ,Σ with exceptions and references; erasure for λpf). The implementation adds holes the programmer can open deliberately or by accident:

| Hole | What it does | Where |
| --- | --- | --- |
| `praxi`, `extern prfun` without implementation, `$solver_assert` | Assumes a proposition | Used throughout the prelude (`lemma_string_param`, `mul_assoc` in the book) |
| `$UNSAFE.cast`, `castvwtp0`, `castview0` | Retypes any value or view | `prelude/SATS/CODEGEN/unsafe.atxt`; used in `libats` implementations |
| `=/=>` clause | Programmer asserts a clause is unreachable ("It is the responsibility of the programmer to establish the falsehood") | Book ch. 11 |
| Machine integers vs unbounded indices | `int(i+j)` is the type of C `int` addition, which can overflow | `g1int_add` signature; book's note that the solver's machine-arithmetic mode "can be incorrect" |
| `$extfcall`, `mac#`, `%{ … %}` C code | Arbitrary C with an asserted type | Book ch. 8: "the portion of C code inside my ATS code is highly likely to be the culprit for most of encountered bugs" |
| Exceptions with live linear values | Raising runs `longjmp`; linear values in skipped frames are never consumed (unverified whether the checker rejects this) | [effects](effects.md#exceptions) |
| Typechecking does not check template instantiation | Instances are resolved after typechecking; missing implementations surface at C generation | [metaprogramming](metaprogramming.md#templates-generics-with-late-binding) |

## Error messages

The book promises that converting code is "almost entirely guided by the error messages received during typechecking". The messages themselves print internal representations. Real outputs from patsopt (October 2026, quoted in bats-lang PRs):

```
.../nul-index-equals-length.bats: 570(line=12, offs=43) -- 576(line=12, offs=49): error(3): unsolved constraint: C3NSTRprop(C3TKmain(); S2Eeqeq(S2Eintinf(3); S2Eintinf(4)))
typechecking has failed: there are some unsolved constraints: please inspect the above reported error message(s) for information.
exit(ATS): uncaught exception: _2tmp_2ATS_2dPostiats_2src_2pats_error_2esats__FatalErrorExn(1025)
```

```
.../nul-index-equals-length.bats: 555(line=12, offs=28) -- 558(line=12, offs=31): error(3): mismatch of sorts:
the needed sort is [S2RTbas(S2RTBASdef(cells))];
the actual sort is [S2RTbas(S2RTBASpre(int))].
.../nul-index-equals-length.bats: 542(line=12, offs=15) -- 561(line=12, offs=34): error(3): static application cannot be properly typechecked.
patsopt(TRANS3): there are [2] errors in total.
```

A bounds error reads as an arithmetic term over inference variables, as quoted in bats-lang/bridge PR #252 (whose author wrote `le` and `to` for patsopt's `<=` and `->`): `unsolved constraint: C3NSTRprop(C3TKmain(); S2Eapp(S2Ecst(le); S2Eapp(S2Ecst(+); S2EVar(7647 to S2Evar(n(12350))), S2Eintinf(121883)), S2Ecst(BUILDER_CAP)))`. Linearity errors are clearer; the format strings in `src/pats_trans3_env_dvar.dats` and `pats_trans3_dynexp_up.dats`:

```
error(3): the linear dynamic variable [xs] needs to be consumed but it is preserved with the type [...] instead.
error(3): the linear dynamic variable [xs] is no longer available.
error(3): a value matching this pattern may not be freed: it contains a linear component of the following type: [...]
```

A third-party wrapper, `ats-acc`, pretty-prints a subset of these. ATS3's compiler was restructured around this problem: translation passes are paired with "proofread" passes that store errors in the tree and report them later, because "type-errors are reported immediately after they are found. This style yields very poor quality of type-error messages, resulting in so steep a learning curve for ATS that most programmers find learning ATS daunting or even a _mission impossible_" (ATS3 `srcgen2/README.md`).

## ATS3 changes to the type system

ATS3 returns to DML's two layers: "a program in ATS3 that passes ML-like type-checking can be compiled and executed. So one can skip dependent type-checking in ATS3 if one so chooses." Simple type checking omits let-generalization ("largely a hindrance in programming language design; it is in direct conflict with symbol overloading"); template selection uses only the algebraic layer, fixing "the problem of template instance resolution that causes so much annoyance in ATS2 (due to the very use of dependent types for template selection)". Patterns gain `!` (bind addressable left-values), `~` (free the matched value) and `@` (flat content) uniformly. As of 2026-12, linearity checking exists in `xsyncpy` and dependent checking is not implemented (see [overview](assessment.md#current-status-2026-12-20)).

## Scorecard

| Property | ATS2 |
| --- | --- |
| Dependent types | Indexed types over decidable domains; relational proofs for the rest |
| Refinements | Yes, via subset sorts and guards; solver is linear arithmetic (or Z3) |
| Literal types | Singleton types for ints, bools, chars, addresses; not strings |
| Unions | Tagged datatypes only |
| Structural types | Tuples/records are structural; no row polymorphism |
| Linear types | Yes, by sort; per-argument consume/preserve annotations |
| Type classes | No; templates and name overloading |
| Inference | Local; static arguments mostly inferred; annotations required on functions |
| Soundness | Core calculi proved; implementation trusts `praxi`, casts, C code |

## Sources

- *Introduction to Programming in ATS*, chapters 2, 5, 9–13, 15 (sorts, singleton types, constraint solving, termination, datatype refinement, `=>>`, ATS/LF, `FACT`, viewtypes): http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html
- Hongwei Xi, *Applied Type System (extended abstract)*, TYPES 2003, LNCS 3085: https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/ATS-types03.pdf (abstract and introduction read; formal sections skimmed): statics/dynamics separation.
- Hongwei Xi, *Dependent ML: An Approach to Practical Programming with Dependent Types*, JFP: https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/DML-jfp07.pdf (introduction, §6.2–6.3, §7 opening, §9 read; formal §2–5 skimmed): index languages, Fourier–Motzkin, existentials, effects.
- Chiyan Chen and Hongwei Xi, *Combining Programming with Theorem Proving*, ICFP 2005: https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/CPwTP-icfp05.pdf (§1, §2 theorems, §3 opening, related work and conclusion read): erasure, totality, props vs types.
- ATS2 source: `prelude/basics_pre.sats` (subset sorts), `src/pats_constraint3_solve.dats`, `src/pats_trans3_env_dvar.dats`, `src/pats_trans3_dynexp_up.dats`, `src/pats_staexp2_error.dats` (error strings).
- ATS3 source: `README.md`, `srcgen2/README.md` (two-layer checking, proofread passes, patterns), `prelude/DATS/VT/list000_vt.dats`.
- Real error outputs: https://github.com/bats-lang/process/pull/84 (2026-10-24), https://github.com/bats-lang/bridge/pull/252 (2026-10-26).
- ats-acc: https://github.com/sparverius/ats-acc (existence only).
