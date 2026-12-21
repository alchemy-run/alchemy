# ATS: verification

ATS's verification story is **programming with theorem proving** (PwTP): proofs are ordinary-looking functional code written in the same files as programs, typechecked by the same checker, and erased before compilation. Linear arithmetic is discharged automatically; everything else is a proof term the programmer writes by hand, or an axiom the programmer declares. There is no tactic language, no proof kernel separate from the typechecker, and no axiom tracking. Xi calls the intended use "programmer-centric": its "primary purpose is to greatly diminish the chance of a programmer making use of incorrect assumptions or claims", "rather similar to constructing informal paper-and-pencil proofs". Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## Programming with theorem proving

Proofs live in `prop` (non-linear) and `view` (linear) sorts. A function returns a proof next to its result, separated by `|`; the proof states a fact about the result's indices. **(real, book ch. 12)**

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

"After proof erasure is performed, this implementation of list_concat is essentially translated into the previous one … there is no need for proof construction at run-time." The ICFP 2005 paper names the reason erasure is needed: "we have a realistic example (array subscripting function) where the underlying algorithm is O(1)-time but an involved witnessing value takes O(n)-time to construct. This is simply unacceptable in practice."

It is explicitly not Curry–Howard program extraction: "PwTP as is supported in ATS makes little, if any, essential use of this isomorphism (between proofs and programs): The dynamics of ATS in which programs are written is certainly not pure and the proofs encoded in ATS/LF are not required to be constructive, either" (book ch. 12). The paper: "We allow proofs in programs but not programs in proofs."

## How a constraint is discharged

```
dynamic code ──typecheck──▶ constraints over statics (Σ; P ⊨ P′) ──▶ Fourier–Motzkin solver
                                    │                                    (linear int/bool/addr)
                                    └──── patsopt --constraint-export ──▶ patsolve_z3 / SMT-LIB
```

| Fact needed | Mechanism | Who does the work |
| --- | --- | --- |
| `i + 1 <= n`, `0 <= l`, address arithmetic | Built-in solver | Automatic |
| `m * n >= 0`, `i*n + j < m*n` | Proof functions from `arith_prf.sats` (`mul_elim`, `mul_nat_nat_nat`, `mul_gte_gte_gte`) | Programmer |
| `fact(n) = n * fact(n-1)` | `dataprop` relation, or `stacst` + `praxi` with Z3 | Programmer |
| Structural facts about trees, lists | `datasort` + `dataprop` + inductive `prfun` | Programmer |
| Memory safety of pointer code | Linear views, checked by the typechecker | Programmer threads proofs; checker verifies |

The nonlinear workaround in practice. **(real, book ch. 12)**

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

## Proof functions, induction and totality

A `prfun` must be total: terminating (a metric), exhaustive, effect-free. Induction is recursion with a decreasing metric; `sif` and `scase` branch on static terms. **(real, book ch. 11)**

```ats
prfun lemma_tree_size_height {t:tree}{s,h:nat}{p:int}
  (pf1: SZ (t, s), pf2: HT (t, h), pf3: POW2 (h, p)) : [s < p] void

prfun lemma{t:tree}{s,h:nat}{p:int} .<t>.        // structural metric on a static tree
  (pf1: SZ (t, s), pf2: HT (t, h), pf3: POW2 (h, p)) : [p > s] void =
  scase t of
  | E () => let
      prval SZE () = pf1
      prval HTE () = pf2
      prval POW2bas () = pf3
    in
      // nothing
    end
  | B (tl, tr) => let
      prval SZB (pf1l, pf1r) = pf1
      prval HTB {tl,tr}{hl,hr} (pf2l, pf2r) = pf2
      prval POW2ind (pf31) = pf3
      prval pf3l = pow2_istot {hl} ()
      prval pf3r = pow2_istot {hr} ()
      prval () = lemma (pf1l, pf2l, pf3l)
      prval () = lemma (pf1r, pf2r, pf3r)
      prval () = pow2_inc (pf3l, pf31)
      prval () = pow2_inc (pf3r, pf31)
    in
      // nothing
    end
```

Positivity is required for `dataprop`s: "we require that the defined prop itself have no negative occurrences in the definition. Otherwise, a nonterminating proof term can be constructed without using fixed-point operator" (ICFP 2005, footnote 3).

**ATS/LF** is the name for this proof subsystem: "proofs are constructed as total functions … ATS/LF can also serve as a logical framework (LF) for encoding various formal systems (such as logic systems and type systems) together with proofs of their (meta-)properties" (ATS home page). The LFMTP 2006 ATS/LF paper was not available; the book's chapter 11 and the ICFP paper describe the same system.

## Specifications for programs that differ from their specification

The verified tail-recursive factorial: the type carries `FACT(n, r)`, the loop invariant is a precondition proof `pf: FACT(i, r)`. **(real, book ch. 12)**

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

Generic algorithms use **stamps**: `abst@ype ELT(a:t@ype, x:elt) = a` attaches an imaginary static value `x` to a runtime value, so `fastpow_elt_int` can be proved to compute `POW(x, n, p)` for any type whose multiplication satisfies the `praxi mul_assoc` axiom (book ch. 12).

## External solvers: Z3

ATS-extsolve (built on Will Blair's work) exports constraints as JSON to a Z3-backed checker (`patsolve_z3`) or as SMT-LIB. This adds uninterpreted static functions and a `real` sort. **(real, `contrib/ATS-extsolve-z3/TEST/fact.dats` and `Makefile`)**

```ats
stacst fact: int -> int
extern praxi fact_bas(): [fact(0)==1] void
extern praxi fact_ind{n:pos}(): [fact(n)==n*fact(n-1)] void

fun fact {n:nat} (n: int(n)) : int(fact(n)) = let
  fun loop {n:nat}{r:int} .<n>. (n: int(n), r: int(r)) : int(fact(n)*r) =
    if n = 0 then let prval () = fact_bas() in (r) end
    else let prval () = fact_ind{n}() in loop(n-1, n*r) end
in loop(n, 1) end
```

```make
fib:: fib.dats; $(PATSCC) --constraint-ignore -o $@ $<
fib:: fib.dats; $(PATSOPT) -tc --constraint-export -d $< | $(PATSOLVE) -i
```

The `real` sort lets a program state `[x:real | A*x*x+B*x+C==i2r(0)] real(x)` for a quadratic solver implemented with C `double` and `sqrt` (`TEST/quadratic.dats`, which asserts `$solver_assert(lemma_sqrt_def)`). That proves facts about mathematical reals for code computing with floats: a soundness gap the type does not show.

## The trusted base and its holes

| Component | Trusted for |
| --- | --- |
| patsopt typechecker (ATS1 code, 180K+ lines), elaboration and erasure | Everything; there is no independent proof checker |
| Fourier–Motzkin solver (or Z3 and the JSON translation) | Arithmetic constraints |
| `praxi`, `extern prfun` with no implementation, `$solver_assert`, `=/=>` | Whatever they state |
| `$UNSAFE` casts, `castfn` declarations, `castview0` | Retyping values and views |
| C code via `%{ }`, `ext#`, `mac#`, `$extfcall` | Its asserted types |
| The C compiler | Generated code (ATS emits C with C's undefined behaviour) |

The book models leaving lemmas unproved: "I give no implementation of mylemma1 as I see the encoded proposition to be obviously true. Certainly, this is a kind of programmer-centric judgment." There is no command that lists the axioms a theorem depends on.

Counts in the ATS2 `libats/` tree (92,490 lines in the clone; grep of whole words, so approximate): 153 `praxi`, 114 `castfn`, about 950 lines using `$UN.`/`$UNSAFE.`, 137 `prfun`, 39 `primplmnt`/`primplement`. The prelude's `.sats` files are generated at build time and were not in the clone, so they are not counted; its `.dats` sources contain further `praxi` and casts.

## What gets proved in practice

The library's own data structures put the safety argument in the **interface** and implement it with casts. The doubly linked list is an abstract viewtype over `ptr` with axioms about its indices and an implementation through `castfn`s on raw nodes. **(real, `libats/SATS/dllist.sats`, `libats/DATS/dllist.dats`)**

```ats
absvtype dllist_vtype (a: viewt@ype+, f: int, r: int) = ptr // HX: f: front; r: rear
praxi lemma1_dllist_param {a:vt0p} {f,r:int} (xs: !dllist (INV(a), f, r)): [f >= 0;r >= 0] void
praxi dllist_free_nil {a:vt0p}{f:int} (xs: dllist (INV(a), f, 0)): void
// implementation:
extern castfn dllist_encode : {a:vt0p}{f,r:int} (g2node0 (INV(a))) -<> dllist (a, f, r)
```

The book says the same about its examples: the circular buffer implementation "employs a style of programming that deliberately eschews the need for proof construction. While code written in this style is not guaranteed to be type-safe, the style can nonetheless be of great practical value in a setting where constructing formal proofs is deemed too costly a requirement to be fully fulfilled." The shared-resource lock uses casts because "An implementation without such casts would be highly involved even if it could be done."

Fully proved code exists where the invariant is an index fact: bounds-checked arrays (`arrayref(a, n)` reads are unchecked at run time because the type proves the index), length-preserving list functions, red-black tree insertion that preserves color and black height (book ch. 10, 15), verified factorial and exponentiation, and the stateful-view examples (array split/unsplit, list segments, AVL and splay trees with parent pointers in ATS1's library according to Zhu and Xi).

## Testing as evidence

ATS has no property-testing or test framework of its own; `assertloc` and `val-` give runtime checks. The ATS2 CI "runs the documentation regression tests" (README). Third-party: bats-lang keeps `accept/` and `reject/` fixtures, where a reject must fail with exactly the patsopt error in its `expect` file, and mutates proofs to check that each guard is load-bearing ("Mutation-check the proofs of src/lib.bats under the GMP solver", PR #84, October 2026). That is the closest thing in the ecosystem to tests that the types reject what they should.

## Comparison of verification posture

| | ATS2 | Lean 4 ([verification](../lean4/verification.md)) | F* Low* / Pulse |
| --- | --- | --- | --- |
| Automation | Linear arithmetic; optional Z3 | `grind`, `omega`, `simp`, SMT bridges | SMT by default |
| Proof language | Total functions only | Terms + tactics | Terms + SMT + tactics |
| Kernel | None separate from the typechecker | Small kernel re-checks | Typechecker + SMT (trusted) |
| Axioms | Unrecorded `praxi` | `#print axioms` | `assume` visible in source |
| Memory reasoning | Linear views, erased | Not about memory | Separation logic, erased |
| Output | C | C via its compiler | C via KaRaMeL |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Proofs as erased values next to data (`(pf \| x)`) | Specifications at zero runtime cost; programs stay impure | Every lemma by hand without tactics; relations instead of functions |
| Decidable index domain with an automatic solver | Most bounds and size facts free | A sharp cliff at nonlinearity |
| Pluggable SMT back end over exported constraints | Nonlinear and uninterpreted reasoning | Trust moves to the solver and the export; float/real mismatch |
| "Programmer-centric" trust (unchecked axioms allowed) | Gradual adoption | No account of what a theorem rests on; an option is to record every `praxi` the way Lean records axioms |
| Safety in abstract interfaces, unsafe inside | Usable libraries | The guarantee is only as good as unreviewed cast code |

## Sources

- *Introduction to Programming in ATS*, chapters 9–12, 16: http://ats-lang.github.io/FROZEN000/DOCUMENT/INT2PROGINATS/HTML/INT2PROGINATS-BOOK-onechunk.html
- Chen and Xi, *Combining Programming with Theorem Proving*, ICFP 2005: https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/CPwTP-icfp05.pdf
- Zhu and Xi, *Safe Programming with Pointers through Stateful Views*, PADL 2005 (read in full): https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/SPPSV-padl05.pdf
- Xi and Zhu, *To Memory Safety through Proofs*, arXiv:1810.12190 (introduction, §4–5 read): https://arxiv.org/abs/1810.12190
- Hongwei Xi, *Dependent ML*, JFP (constraint solver): https://www.cs.bu.edu/~hwxi/atslangweb/MYDATA/DML-jfp07.pdf
- ATS2 repository: `contrib/ATS-extsolve{,-z3,-smt2}/README`, `contrib/ATS-extsolve-z3/TEST/{fact.dats,quadratic.dats,Makefile}`, `libats/SATS/dllist.sats`, `libats/DATS/dllist.dats`, grep counts over `libats/`.
- ATS home page (ATS/LF description): https://www.ats-lang.org/
- bats-lang: https://github.com/bats-lang/process/pull/84, https://github.com/bats-lang/bats (fixtures).
- Not read: the ATS/LF paper (LFMTP 2006); Xi and Pfenning, *Eliminating Array Bound Checking Through Dependent Types* (PLDI 1998).
