# ATS

> ATS (Applied Type System) is an ML-family language that compiles to C with no runtime, whose types carry integers, addresses and proofs checked by a constraint solver. Its one idea: keep a small, decidable language of types and proofs strictly apart from the program, check the program against it, then erase it, so dependent types, linear types and proofs about pointers cost nothing at run time.

Hongwei Xi (Boston University) · ATS2 "Postiats" first released September 2013, last tagged release v0.4.2 (2020-11-04, repository `VERSION` 0.4.3) · ATS2 compiles to C99 (plus JS, PHP, Python, Erlang through side tools); ATS3 "Xanadu" runs to JavaScript, Python, Scheme, Perl and Ruby · ATS2 is stable and effectively frozen; ATS3 is pre-release, with no dependent type checking and an unfinished C backend as of 2026-12-20.

This page is the tour. The research assessment is in [assessment](assessment.md); every construct used here is in [syntax](syntax.md). Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page from documented forms. Nothing was compiled.

## The pitch in one program

Reverse a linked list in place. The type says the list is linear (must be used exactly once) and has exactly `n` elements; the code reuses every node, frees nothing it should keep, leaks nothing, and compiles to the C pointer-reversal loop. The function is **(real, *Introduction to Programming in ATS*, ch. 15 "Linear List-Reversing")**; `main0` is **(sketch)**.

```ats
#include "share/atspre_staload.hats"

fn{a:t@ype}                          // template: one C function per element type
reverse{n:nat}                       // for every natural number n ...
(xs: list_vt (a, n)): list_vt (a, n) // ... consume a linear list of n elements, return one of n
= let
  fun revapp
    {i,j:nat | i+j==n} .<i>.         // static invariant; termination metric i
    (xs: list_vt (a, i), ys: list_vt (a, j)): list_vt (a, n) =
    case+ xs of                      // case+: a missing case is an error
    | @list_vt_cons (_, xs1) => let  // @: open the node in place; xs1 is now its tail field
        val xs1_ = xs1               // remember the old tail
        val () = xs1 := ys           // point this node at the reversed prefix
        prval () = fold@ (xs)        // proof step: close the node again (erased)
      in revapp (xs1_, xs) end       // tail call: becomes a jump in C
    | ~list_vt_nil () => ys          // ~: consume the nil (a null pointer, so no free)
in
  revapp (xs, list_vt_nil)
end

implement main0 () = {
  val xs = $list_vt{int}(1, 2, 3)    // three heap nodes, owned by xs
  val ys = reverse<int> (xs)         // xs is gone; ys owns the same three nodes
  val () = println! ("ys = ", ys)
  val () = list_vt_free<int> (ys)    // delete this line and typechecking fails
}
```

The checker proved four things a C programmer keeps in their head: the result has the same length as the input (`i+j==n` is discharged by a linear-arithmetic solver), the recursion terminates (the metric `.<i>.` shrinks), each node is owned by exactly one variable at every point, and every node is eventually freed. None of that survives into C: `{…}`, `.<…>.`, `prval` and `fold@` are erased, and what remains is a `while` loop over pointers. Rust gets the ownership part with a borrow checker; the length and termination parts would need a separate verifier.

## What makes it different

### Types are indexed by numbers the compiler reasons about

A type can mention static integers, booleans and addresses. `int(i)` is the type of the one integer equal to `i`; `arrayref(a, n)` is an array of exactly `n` elements. Typechecking produces arithmetic constraints, and a built-in Fourier–Motzkin solver (an algorithm for linear inequalities over integers) discharges them. **(real, book ch. 9)**

```ats
fun{a:t@ype}
arrayref_get_at {n:int}{i:nat | i < n} (A: arrayref (a, n), i: size_t i): a
overload [] with arrayref_get_at

fun{a:t@ype} bsearch_arr{n:nat}
  (A: arrayref (a, n), n: int n, x0: a, cmp: (a, a) -> int) : int = let
  fun loop {i,j:int | 0 <= i; i <= j+1; j+1 <= n}  // invariant on the bounds l and u
    (A: arrayref (a, n), l: int i, u: int j) :<cloref1> int =
    if l <= u then let
      val m = l + half (u - l)
      val x = A[m]                                   // proved in bounds: no runtime check
      val sgn = cmp (x0, x)
    in if sgn >= 0 then loop (A, m+1, u) else loop (A, l, m-1) end
    else u
in loop (A, 0, n-1) end
```

The array read compiles to a bare C load: "these two function templates do not incur any run-time array-bounds checking". An out-of-bounds index is rejected as `unsolved constraint: C3NSTRprop(C3TKmain(); S2Eeqeq(S2Eintinf(3); S2Eintinf(4)))` (real patsopt output, 2026; see [type-system](type-system.md#error-messages)).

### Proofs are values, written left of `|`, and erased

When the solver cannot see a fact (anything nonlinear, anything recursive), the programmer writes it as a relation (`dataprop`) and returns a proof of it beside the result. Proof functions must be total; then they are deleted before C generation. **(real, book ch. 12)**

```ats
dataprop FACT (int, int) =                 // FACT(n, r) means r = n!
  | FACTbas (0, 1)
  | {n:nat}{r1,r:int} FACTind (n, r) of (FACT (n-1, r1), MUL (n, r1, r))

fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT (n, r) | int r) =
  if n = 0 then (FACTbas () | 1)
  else let
    val (pf1 | r1) = ifact (n-1)           // pf1 : FACT(n-1, r1)
    val (pfmul | r) = imul2 (n, r1)        // pfmul : MUL(n, r1, r)
  in (FACTind (pf1, pfmul) | r) end
```

The type promises the result is `n!`; `:<>` promises the function is pure and terminates. At run time this is the plain recursive factorial. The book: "there is no need for proof construction at run-time" ([verification](verification.md#programming-with-theorem-proving)).

### Linear values must be consumed exactly once

A type of sort `viewtype` (written `vtype`, `vt@ype`) is linear. Each parameter says what the call does to it: plain means consumed, `!T` means borrowed and returned, `!T >> U` means returned with a new type. Dropping or reusing a linear value is a type error. **(sketch; message format from `src/pats_trans3_dynexp_up.dats`)**

```ats
fun{a:t@ype} list_vt_length {n:nat} (xs: !list_vt (a, n)): int n   // borrows
fun{a:t@ype} list_vt_free   {n:nat} (xs: list_vt (a, n)): void     // consumes

val xs = $list_vt{int}(1, 2, 3)
val () = list_vt_free (xs)
val n = list_vt_length (xs)   // error(3): the linear dynamic variable [xs] is no longer available.
```

Use after free and leaks of linear data are compile errors; forgetting the free gives "the linear dynamic variable [xs] needs to be consumed but it is preserved …" ([memory](memory.md#18-rosetta-six-small-tasks)).

### Memory ownership is a linear proof about an address

`T @ l` (an "at-view") is a linear proof that address `l` holds a `T`. Reading or writing through a pointer needs it; allocation returns it together with a capability to free. Pointers can be copied freely; the proof cannot, so only one place can use the memory at a time. This is separation logic (a logic of disjoint heap regions) encoded as linear types. **(real, book ch. 13 and 16)**

```ats
fun{a:t@ype} ptr_get0 {l:addr} (pf: a @ l | p: ptr l): (a @ l | a)
fun{a:vt0p} ptr_alloc () :<> [l:agz] (a? @ l, mfree_gc_v (l) | ptr l)   // a?: uninitialized
fun ptr_free {a:t@ype}{l:addr} (pfgc: mfree_gc_v (l), pfat: a @ l | p: ptr l):<> void

fn{a:t@ype} swap1 {l1,l2:addr} (pf1: !a @ l1, pf2: !a @ l2 | p1: ptr l1, p2: ptr l2): void =
  let val tmp = !p1 in !p1 := !p2; !p2 := tmp end   // !p finds the proof for p's address
```

Double free, freeing stack memory, null dereference and reading uninitialized memory are type errors; the proofs are erased, so `swap1` is three C assignments ([memory](memory.md#5-aliasing-sharing-and-mutation)).

### Linear data is matched, freed and updated in place

Linear datatypes (`datavtype`) are heap nodes. In a pattern, `~` frees the node as it matches, `@` opens it so its fields become assignable, and `fold@` closes it. **(real, book ch. 15)**

```ats
fun list_vt_2x {n:nat} (xs: !list_vt (int, n) >> _): void =   // >> _ : same type afterwards
  case+ xs of
  | @list_vt_cons (x, xs1) => let
      val () = x := 2 * x               // write into the node's head field
      val () = list_vt_2x (xs1)         // recurse on the tail field
      prval () = fold@ (xs)             // re-fold: erased
    in end
  | list_vt_nil () => ()
```

Functional-looking code that allocates nothing; the book's merge sort and quicksort on linear lists work the same way ([memory](memory.md#1-the-model-in-one-example)).

### Effects are tags on the arrow

Every function type carries an effect set over four fixed effects: non-termination, exceptions, references, writes. `:<>` means pure and total; `:<!wrt>` allows writes. The tag also says what kind of function it is: envless C function, GC'd closure, linear closure. **(real, `libats/libc/SATS/stdio.sats` and the book)**

```ats
fun fopen{m:fm} (path: NSH(string), fmode(m)) :<!wrt> FILEptr0(m) = "mac#%"
fun fclose0_exn (filr: FILEref):<!exnwrt> void = "ext#%"
fun addx (x: int): int -<cloref1> int = lam y => x + y   // returns a heap closure (needs GC)
```

Calling `fopen` from a `:<>` function is rejected with "some disallowed effects may be incurred". There are no handlers and no user-defined effects ([effects](effects.md#effect-tags-on-function-types)).

### Templates give higher-order code with no closures

Generic code is a template compiled per instance. A template can call another template that the caller implements locally, so a "function argument" is bound at compile time and no closure is allocated. **(real, book ch. 17)**

```ats
fun tally4 (n: int) : int = let
  var res: int = 0                                          // stack variable
  implement for_loop3$fwork<int> (i, res) = res := res + i  // the loop body, bound here
in
  for_loop3<int> (0, n, res); res
end
```

The book: the generated C "is essentially equivalent to the implementation of tally in C". The same mechanism gives local overrides (`fun{}` templates replaced inside a `local … in … end`), which act as compile-time dependency injection ([metaprogramming](metaprogramming.md#templates-as-late-binding)).

### ATS is a front end to C

ATS data has C's layout, so C functions and values are used directly, and C can be pasted in. **(real, book ch. 8; the `$extfcall` arguments adapted)**

```ats
extern fun fact2 (n: int, res: int): int = "ext#fact2_in_c"   // bind a C symbol
%{
int fact2_in_c (int n, int res) { while (n > 0) { res *= n ; n -= 1 ; } ; return res ; }
%}
val _ = $extfcall (int, "fprintf", stdout_ref, "fact(%i) = %i\n", 10, fact2 (10, 1))
```

No wrappers, no boxing; the price is that the C is trusted: "the portion of C code inside my ATS code is highly likely to be the culprit for most of encountered bugs" (book). On an Arduino Uno with 2 KB of RAM, seven ATS programs were within 50 bytes of their C versions ([runtime](runtime.md#performance-evidence)).

### Garbage collection is a choice per value, and the type shows which

Non-linear values (`datatype` lists, boxed tuples `'(…)`, `ref`, `cloref` closures) need a GC; ATS2 links the Boehm collector only if asked, otherwise they leak. Linear values never need one. Closures come in four kinds, by who frees the environment. **(sketch over forms in book ch. 3 and 13; `ifold_` signature real, tutorial `CHAP_STKCLO`)**

```ats
val f = lam (x: int): int =<cloref1> x + 1       // heap, GC'd
val g = lam (x: int): int =<cloptr1> x + 1       // heap, linear: must be freed
var h = lam@ (x: int): int => x + 1              // in this stack frame: no heap at all
fun ifold_ {n:nat} (n: int n, fopr: &(res, natLt n) -<clo1> res, ini: res): res // takes h by reference
```

This surprises newcomers: most library types exist twice (`list0`/`list_vt`, `cloref`/`cloptr`, `$delay`/`$ldelay`), and moving between the two worlds takes casts ([memory](memory.md#7-closures)).

### ATS3 (Xanadu) is a rewrite aimed at the learning curve

ATS3 checks a program first with ML-style types and makes dependent checking a later, optional layer; templates move to `#impltmp`, and `~T`/`!T` mark consumed and borrowed parameters. **(real, ATS3 `prelude/DATS/VT/list000_vt.dats`)**

```ats
#impltmp
< x0:vt >
list_vt_length0 (xs) = (loop (xs, 0)) where
{
fun loop {i,j:i0} (xs: ~list_vt (x0, i), j0: sint(j)): sint(i+j) =
  case+ xs of
  | ~list_vt_nil () => j0
  | ~list_vt_cons (x1, xs) => (g_free<x0>(x1); loop (xs, j0+1))
}
```

As of 2026-12, ATS3 compiles to JavaScript and Python (also Scheme, Perl, Ruby), its linearity checker works, dependent type checking is a placeholder, and the C backend begun in February 2026 is unfinished. ATS3 does not compile ATS2 code ([assessment](assessment.md#current-status-2026-12-20)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| C speed and C layout with no runtime | Types, indices and proofs are erased; output is C99 | Debugging happens in generated C; C's undefined behaviour is inherited |
| Array bounds, lengths and sizes checked at compile time | Indexed types plus a linear-arithmetic solver | Nonlinear facts need hand-written lemmas (`mul_elim`, `MUL`) |
| Memory safety for raw pointers without a GC or borrow checker | Linear views (`T @ l`) threaded through calls | Every pointer function threads proofs; complex structures fall back to `$UNSAFE` casts |
| No leaks, no double free, files and locks always released | Linear types must be consumed | Annotations (`!`, `>>`, `~`, `@`, `fold@`) on every signature and match |
| Proved properties (`n!`, sortedness, termination) | Proof functions in the same file, erased | No tactics, no automation beyond arithmetic; unproved `praxi` axioms are silently trusted |
| Zero-allocation higher-order code | Templates resolved by lexical scope | Instance errors appear late, at C generation |
| Any C library, directly | Shared data representation, `ext#`, `%{ %}` | The C parts are unchecked |

## Where it falls short

- Error messages print compiler internals like `S2Eapp(S2Ecst(le); …)`; ATS3's README blames them for the learning curve ([type-system](type-system.md#error-messages)).
- The statics has no user-defined recursive functions, so "the type computed from this value" is not expressible ([type-system](type-system.md#what-cannot-be-said)).
- The standard library implements its own linear structures with unsafe casts behind safe interfaces: about 950 lines use `$UN.` in `libats/` ([verification](verification.md#what-gets-proved-in-practice)).
- Axioms (`praxi`) and C code are trusted with no list of what a theorem rests on ([verification](verification.md#the-trusted-base-and-its-holes)).
- Index arithmetic is unbounded while machine `int` overflows, so `int(i+j)` can lie ([type-system](type-system.md#soundness-and-known-holes)).
- Two programming styles (GC'd and linear) with duplicated libraries and casts between them ([memory](memory.md#17-what-it-costs-the-programmer)).
- One maintainer; ATS2 has had no release since 2020 and ATS3 cannot yet check dependent types or emit C ([tooling](tooling.md#stability-policy)).
- No package manager, language server or formatter from the project ([tooling](tooling.md)).

## Try reading this

Eratosthenes' sieve over **linear lazy streams**: infinite, lazily evaluated, and freed without a GC. `$ldelay(e, free)` suspends `e` and says how to free what it captured; `!s` forces a stream; `~` frees a cell as it is matched. **(real, ATS2 `doc/EXAMPLE/INTRO/sieve_llazy.dats`, comments abridged)**

```ats
#include "share/atspre_staload.hats"

#define nil stream_vt_nil
#define :: stream_vt_cons                 // macro: use :: as the cons constructor
#define cons stream_vt_cons

fun{a:t0p}
stream_vt_nth (xs0: stream_vt a, i: intGte(0)) : a = let
  val xs0_con = !xs0                      // force the head of the stream
in
  case+ xs0_con of
  | ~(x :: xs) =>                         // free the cell, keep x and the rest
    ( if i = 0
        then (~xs; x)                     // ~xs: free the unforced rest
        else stream_vt_nth<a> (xs, i-1) )
  | ~nil ((*void*)) => $raise StreamSubscriptExn(*void*)
end

fun from_con{n:int} (n: int n) :<!laz> stream_vt_con (intGte n) =
  stream_vt_cons{intGte(n)}(n, from (n+1))
and from{n:int} (n: int n) :<!laz> stream_vt (intGte n) = $ldelay (from_con n)

typedef N2 = intGte(2)                    // integers >= 2

fun sieve_con (ns: stream_vt N2) : stream_vt_con (N2) = let
  val ns_con = !ns
  val-@cons(n, ns2) = ns_con; val p = n   // val-: partial match; @: open the cell
  val ps = sieve
  ( stream_vt_filter_cloptr (ns2, lam x => g1int_nmod(x, p) > 0) )
  val () = (ns2 := ps)                    // replace the tail in place
in
  fold@ ns_con; ns_con
end
and sieve (ns: stream_vt N2): stream_vt (N2) =
  $ldelay (sieve_con ns, ~ns)             // second part: how to free ns if never forced

fn primes (): stream_vt N2 = sieve (from 2)
fn prime_get (n: Nat): Nat = stream_vt_nth<N2> (primes (), n)

implement main0 () = begin
  println! ("prime(1000) = ", prime_get (1000)) ; // = 7927
end
```

The texture to notice: `#define` as a macro layer, templates (`fun{a:t0p}`, `<N2>`), subset types (`intGte(2)`), effect tags (`:<!laz>`), `and` for mutual recursion, `val-` for a partial pattern, `@` and `fold@` for in-place update, `~` for freeing, a linear closure literal, and `println!` (a built-in variadic printing form). The tutorial: "linear stream-based lazy evaluation is currently a unique programming feature of ATS."

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of ATS2 (and where ATS3 differs), with code: keywords, literals, sorts and quantifiers, patterns, operators, effects, views, templates, FFI |
| [assessment](assessment.md) | Status as of 2026-12-20, history, what a new language could take or leave, open questions, sources |
| [type-system](type-system.md) | Statics and dynamics, sorts, quantifiers, constraint solving, the four `data…` forms, termination metrics, soundness holes, real error messages |
| [metaprogramming](metaprogramming.md) | Templates and late binding, `#define`/`macdef`, `#codegen2`, inline C, what is missing (no comptime, no reflection) |
| [effects](effects.md) | Effect tags, exceptions, references, threads, linear locks and channels, session types, linear lazy streams |
| [runtime](runtime.md) | Compilation to C, allocator selection, `setjmp` exceptions, FFI data layout, the JS/PHP/Erlang backends, ATS3 targets, benchmarks |
| [memory](memory.md) | Views and viewtypes in depth, who frees what, closures, cyclic data, concurrency, escape hatches, six worked tasks |
| [verification](verification.md) | Programming with theorem proving, how constraints are discharged, Z3 export, the trusted base, what the library actually proves |
| [tooling](tooling.md) | `patsopt`/`patscc`, files and builds, packages, editors, ATS3 workflow, the third-party `bats` tool |
