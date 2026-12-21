# F*

> A dependently typed functional language and proof assistant in which specifications are types and the Z3 SMT solver proves them, with Pulse (a separation logic for imperative and concurrent code) inside it, so one source can be proved and then compiled to OCaml, C or Rust.

Microsoft Research with Inria and others · first release 2011 / current release `v2026.12.20` (20 December 2026; weekly dated releases) · checks programs with Z3 and extracts them to OCaml, F#, C (three routes), Rust and compiler plugins · active, changing fast, deployed in Firefox, Linux, Python and Windows

Snippets are **(real)** when copied or lightly abridged from the cited file (paths relative to the F* repository at tag `v2026.12.20`), **(sketch)** when written for this page and not compiled. The full syntax is on [syntax](syntax.md); the research assessment is on [assessment](assessment.md).

## The pitch in one program

A mathematical specification in pure F*, and an imperative Pulse implementation on 32-bit machine integers that is proved to compute it. **(real, `pulse/share/pulse/examples/by-example/PulseTutorial.Loops.fst`, abridged: definitions from different parts of the file, statements joined onto shared lines, comments added; in the file `fibonacci32` is marked `noextract`)**

```pulse
module PulseTutorial.Loops
#lang-pulse                                // the rest of the file may contain Pulse `fn`s
open Pulse.Lib.Pervasives
module R = Pulse.Lib.Reference

let rec fib (n:nat) : nat =                // pure F*: the specification. `nat` is x:int{x >= 0}
  if n <= 1 then 1 else fib (n - 1) + fib (n - 2)

let rec fib_mono (n:nat) (m:nat { m <= n })
  : Lemma (ensures fib m <= fib n)         // a lemma is a total function returning a proof
  = if n = m then () else fib_mono (n - 1) m   // the recursive call is the induction hypothesis

open FStar.UInt32
fn fibonacci32 (k:U32.t)
  requires pure (0ul < k /\ fib (v k) < pow2 32)   // caller must prove the answer fits
  returns r:U32.t
  ensures pure (v r == fib (v k))                  // the result IS the specification
{
  let mut i = 1ul;  let mut j = 1ul;  let mut ctr = 1ul;  // stack locals, owned by this frame
  while (!ctr < k)
  invariant
    exists* vi vj vctr.
      R.pts_to i vi ** R.pts_to j vj ** R.pts_to ctr vctr **  // ownership of the three cells
      pure (1ul <= vctr /\ vctr <= k /\
            fib (v (vctr - 1ul)) == v vi /\ fib (v vctr) == v vj)
  decreases (v k - v (!ctr))                // so this is a terminating `fn`, not `divergent fn`
  {
    let vi = !i;  let vj = !j;  let c = !ctr;
    fib_mono (v k) (v c + 1);               // ghost lemma call: proves vi + vj cannot overflow
    ctr := c + 1ul;  i := vj;  j := vi + vj;  // `+` on U32.t requires its sum to fit: proved, not checked
  };
  !j
}
```

The whole file is checked by one command, `fstar.exe PulseTutorial.Loops.fst`, and nobody wrote a proof term. Z3 discharged the loop invariant, the termination measure, every ownership fact and every machine-integer addition, using the one lemma call as a hint. The postcondition mentions an exponential pure function, yet the code is a three-variable loop, and once checked the specification, the invariant, the lemma call and the ownership predicates are all erased: this style of function extracts to plain C with no run-time checks. Specification, proof and program are written in one language, and the proof obligations that are left over are almost entirely automatic.

## What makes it different

### Specifications are refinement types, and Z3 proves them

A **refinement type** `x:t{p}` is the subset of `t` whose values satisfy the formula `p`; it has the same run-time representation as `t` and carries no proof object. **(real, book `part1_getting_off_the_ground.rst`)**

```fstar
let nat  = x:int{x >= 0}
let even = x:int { x % 2 = 0 }
let incr5 (x:int) : y:int{y = x + 1} = x + 1   // the postcondition is the return type

let incr (x:int) : nat = x + 1                  // rejected: x + 1 can be negative
```

What the compiler printed for the last line **(real, same chapter)**:

```
Sample.fst(11,26-11,31): (Error 19) Subtyping check failed; expected type
Prims.nat; got type Prims.int; The SMT solver could not prove the query, try to
spell your proof in more detail or increase fuel/ifuel
```

The check was semantic: Z3 tried to prove `x + 1 >= 0` for every `int` and failed. "Error 19" is the error for every failed proof in F*.

### A lemma is a total function, and induction is recursion

Pre- and postconditions use `Pure` and `Lemma`; since August 2026 a `requires` is an ordinary implicit argument of type `squash P` and an `ensures` is a refinement of the result. **(real, `doc/book/code/Part1.Lemmas.fst`)**

```fstar
let rec rev_involutive #a (l:list a)
  : Lemma (reverse (reverse l) == l)
  = match l with
    | [] -> ()
    | hd :: tl ->
      rev_involutive tl;          // (1) induction hypothesis: reverse (reverse tl) == tl
      snoc_cons (reverse tl) hd   // (2) a helper lemma; Z3 combines (1) and (2)
```

F* proved the two cases from the facts the calls added; the proof is the program text, not a tactic script.

### Termination is a proof obligation like any other

Each recursive call must prove that a **measure** decreases in a built-in well-founded order `<<`; `%[m; n]` is a lexicographic measure. Code that may loop gets a different effect label. **(real, `doc/book/code/Part1.Termination.fst`, `Divergence.fst`)**

```fstar
let rec ackermann (m n:nat) : Tot nat (decreases %[m;n]) =
  if m = 0 then n + 1
  else if n = 0 then ackermann (m - 1) 1
  else ackermann (m - 1) (ackermann m (n - 1))

let rec dv_false () : Dv False = dv_false ()   // Dv: may diverge, partial correctness
[@@expect_failure]
let tot_false : Tot False = dv_false ()        // rejected: a Dv computation cannot flow into Tot
```

A missing or wrong `decreases` is reported as Error 19, because termination is checked by Z3 like a refinement.

### Every function type names its effect

A **computation type** `M t` says a term has effect at most `M` and returns a `t`. The labels form a lattice: `Tot` (pure, total), `GTot` (ghost: total, erased at extraction), `Nd` (total but nondeterministic, since September 2026), `Div` (may loop), `St`/`Ex`/`ML` (unverified ML-style state and exceptions), `Tac` (tactics). Ghost code may appear in specifications but never in extracted code. **(real, `doc/book/code/FactorialTailRec.fst`)**

```fstar
let rec factorial (n:nat) : GTot nat = if n = 0 then 1 else n * factorial (n - 1)

let rec factorial_tail (n:nat) (out:nat)
  : Tot (r:nat { r == out * factorial n })     // ghost function in the spec: fine
  = if n = 0 then out else factorial_tail (n - 1) (n * out)

[@@expect_failure]
let factorial_bad (n:nat) (out:nat) : Tot (r:nat { r == out * factorial n }) = out * factorial n
```

The rejection reads: `Computed type "r: nat{r == out * factorial n}" and effect "GTot" is not compatible with the annotated type ... effect "Tot"`. There are no effect handlers and no effect polymorphism; see [effects](effects.md).

### Types are values, and provably equal types are the same type

Types are computed by ordinary total functions, and with **equality reflection** anything Z3 proves equal converts, so index arithmetic needs no casts. The price is that type checking is undecidable. **(real, `doc/book/code/ProvableEquality.fst`, `Vec.fst`)**

```fstar
type vec (a:Type) : nat -> Type =
  | Nil  : vec a 0
  | Cons : #n:nat -> hd:a -> tl:vec a n -> vec a (n + 1)

let conv_vec_6 (#a:Type) (v:vec a (factorial 3)) : vec a 6 = v        // computed by the normalizer
let pconv_vec_nm (#a:Type) (#n #m:nat) (_:(n == m)) (v:vec a n) : vec a m = v  // proved by Z3
```

Lean or Agda would need an explicit cast for the second line; F* accepts it, and says plainly that it "can time-out and refuse to accept your program".

### Pulse: ownership in the specification, for code without a garbage collector

Pulse is a concurrent **separation logic** (a logic in which a proposition describes the memory a function owns) shipped inside F*. `pts_to r v` is ownership of cell `r` holding `v`, `**` joins disjoint ownership, and fractions (`#0.5R`) allow shared reading. Memory not mentioned is the untouched **frame**. **(real, `pulse/share/pulse/examples/by-example/PulseTutorial.Ref.fst`)**

```pulse
fn swap u#a (#a: Type u#a) (r0 r1:ref a)
requires pts_to r0 'v0
requires pts_to r1 'v1
ensures pts_to r0 'v1
ensures pts_to r1 'v0
{
    let v0 = !r0;
    let v1 = !r1;
    r0 := v1;
    r1 := v0;
}
```

Use after free is a static error, because `free` consumed the ownership the read needs **(sketch, error format from book `pulse_ch2.rst`)**:

```pulse
fn bad () { let b = Box.alloc 42; Box.free b; let x = !b; () }
// - Cannot prove:  Box.pts_to b ?v
// - In the context: emp
```

Pulse also has fork-join parallelism, locks, invariants and atomics, all specified in the same logic ([memory](memory.md#11-concurrency)). Its `raises`/`try`/`catch` exceptions (December 2026) verify but do not yet extract.

### Low*: the C subset that shipped HACL*

**Low\*** is F* restricted to a C-like subset, with a region memory model whose specifications name the heap before and after (`h0`, `h1`). It produced the deployed cryptography and parsers, but it left F*'s standard library in 2026 (now FStarLang/LowStar) and HACL* is frozen on an older F*. **(real, `doc/book/code/MemCpy.fst` at commit `19c09a029f`)**

```fstar
let rec memcpy (len:uint32) (cur:uint32{cur <= len}) (src dest:lbuffer len uint8)
  : ST unit
       (requires fun h -> live h src /\ live h dest /\ disjoint src dest /\
                          prefix_equal h src dest cur)
       (ensures fun h0 _ h1 -> modifies dest h0 h1 /\ prefix_equal h1 src dest len)
  = if cur < len then begin
      dest.(cur) <- src.(cur);
      memcpy len (cur + 1ul) src dest
    end
```

KaRaMeL turned it into the C below; every specification is gone **(real, `doc/book/code/out/MemCpy.c`)**:

```c
void MemCpy_memcpy(uint32_t len, uint32_t cur, uint8_t *src, uint8_t *dest)
{
  if (cur < len)
  {
    dest[cur] = src[cur];
    MemCpy_memcpy(len, MemCpy_Deps_op_Plus(cur, (uint32_t)1U), src, dest);
  }
}
```

The same function in Pulse needs no `disjoint`: two full ownerships of one buffer would exceed permission 1.0 ([memory](memory.md#1-the-model-in-one-example)).

### Tactics are F* programs, used where SMT is weak

**Meta-F\*** writes tactics in the `Tac` effect. `assert p by tau` hands one goal to a tactic and leaves the rest to Z3; `%splice` runs a metaprogram that generates declarations. **(real, `doc/book/code/Part5.Pow2.fst`; `examples/typeclasses/Deriving.fst`)**

```fstar
let pow2_bound_19'' (x:nat{x <= 19}) : Lemma (pow2 x < 1000000) =
  FStar.Math.Lemmas.pow2_le_compat 19 x;
  assert (pow2 19 == 524288) by compute ();   // evaluate, instead of asking Z3 to unfold pow2
  assert (pow2 x < 1000000)

%splice[] (derive_printable (`t1))            // generate a printable instance for type t1
```

The tactic's output is re-checked: since November 2026 "Core trusts nothing a tactic produces".

### One source, several targets, chosen at extraction

Checked code is **extracted**: proofs, ghost code and refinements are erased and the rest is printed in another language. Since October 2026 one whole-program, monomorphizing extractor (Custard) does it. **(real command from the book's Pulse extraction chapter, as quoted in the [assessment](assessment.md); the comment line is a sketch listing `--codegen` values from `CHANGES.md` and `doc/ref/targets.md`)**

```bash
fstar.exe --codegen C --custard_entry PulseTutorial.Algorithms.majority_mono -o PulseTutorial_Algorithms.c
# --codegen OCaml | FSharp | C | KrmlC | KrmlRust | Plugin   (Cherry: C with reference counting)
```

ML-style code runs on OCaml's garbage collector or on Cherry's reference counting (which now compiles F* itself to C); Pulse and Low* code becomes C or Rust with no runtime. Nothing in the translation is proved ([runtime](runtime.md)).

### What surprises newcomers

There are two equalities, and the solver's mood matters. **(real, book `part1_equality.rst`; sketch for the comments)**

```fstar
val ( = )  (#a:eqtype) (x:a) (y:a) : bool   // decidable, runs, only on types without functions
val ( == ) (#a:Type)   (x:a) (y:a) : prop   // a logical statement, any type, specs only

#push-options "--z3rlimit 20 --fuel 0 --ifuel 0"   // proofs carry solver budgets
#pop-options
```

A proof that checked can stop checking after an unrelated edit, a renamed variable or a new Z3 version (**proof instability**); 0.23–0.79% of queries in two F* projects were unstable in one study ([type-system](type-system.md#11-proof-instability)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Functional correctness of real code, not just memory safety | Specifications are types; pure F* is the specification language | Writing specifications, which the F* team now calls "the main bottleneck" |
| Proofs with little proof text | Z3 discharges refinements, VCs, termination and overflow checks | Undecidable, solver-dependent checking; proof instability |
| Index arithmetic without casts | Equality reflection (extensional type theory) | No small kernel; a large trusted base (Core, SMT encoding, Z3) |
| GC-free C and Rust with no run-time checks | Pulse separation logic; erasure; whole-program monomorphization | A second checker and language; manual `fold`/`unfold`; leaks allowed |
| Tactics, generators and DSLs in the same language | Meta-F* (`Tac`), splices, `#lang-` extensions | Two proof styles; plugin and reflection churn |
| Deployed track record | HACL*, EverParse, Hyper-V, Linux, Firefox, Python | An expert team; large codebases froze on older F* versions |
| Agent-friendly verification | Checkable specs; MCP server; agent guide | Agents can still prove the wrong specification |

## Where it falls short

- Proofs break for reasons unrelated to the code: solver versions, context, fresh names. → [type-system](type-system.md#11-proof-instability)
- "Verified" rests on a large trusted base with no proof terms to re-check. → [verification](verification.md#2-the-trusted-computing-base)
- Extraction and the C/Rust translators are tested, not proved, and have miscompiled. → [runtime](runtime.md#what-is-proved-about-the-translation)
- No effect polymorphism and no algebraic effect handlers. → [effects](effects.md#5-effect-polymorphism)
- No unions, literal types, structural records or linear types. → [type-system](type-system.md#12-unions-literals-linearity-what-f-does-not-have)
- Breaking changes arrive weekly; HACL* froze on a pre-2026 F*. → [tooling](tooling.md#6-stability-policy)
- Pulse and Low* allow leaks, and allocation failure is not modelled. → [memory](memory.md#13-what-can-still-go-wrong)
- Pulse's native exceptions do not extract yet, and the book still describes pre-2026 effects. → [effects](effects.md#exceptions)

## Try reading this

Boyer–Moore majority vote over an array, in Pulse, with its specification in pure F*. A ghost counting function states the spec, a lemma with an `SMTPat` trigger is used automatically, and the loop invariant states ownership plus the algorithm's arithmetic. **(real, `pulse/share/pulse/examples/by-example/PulseTutorial.Algorithms.fst`, abridged: phase 2 and one lemma body elided)**

```pulse
module PulseTutorial.Algorithms
#lang-pulse
open FStar.SizeT
open Pulse.Lib.Pervasives
open Pulse.Lib.Array
module SZ = FStar.SizeT
module G = FStar.Ghost
module R = Pulse.Lib.Reference

let count_until (#a:eqtype) (x:a) (s:Seq.seq a) (j:nat { j <= Seq.length s }) : GTot nat =
  Seq.count x (Seq.slice s 0 j)

let count_until_next (#a:eqtype) (x:a) (s:Seq.seq a) (j:nat { j < Seq.length s })
  : Lemma (ensures count_until (Seq.index s j) s (j + 1) == count_until (Seq.index s j) s j + 1 /\
                   (forall (y:a). y =!= Seq.index s j ==> count_until y s (j + 1) == count_until y s j))
  = ...

let count (#a:eqtype) (x:a) (s:Seq.seq a) : GTot nat = Seq.count x s
noextract
let has_majority_in (#a:eqtype) (x:a) (s:Seq.seq a) = Seq.length s < 2 * count x s
noextract
let no_majority (#a:eqtype) (s:Seq.seq a) = forall (x:a). ~(x `has_majority_in` s)

fn majority
  (#[@@@ Rust_generics_bounds ["Copy"; "PartialEq"]] a:eqtype)
  #p (#s:G.erased _) (votes:array a) (len:SZ.t { SZ.v len == Seq.length s })
  requires pts_to votes #p s                       // read-only (fraction p) access to the array
  requires pure (0 < SZ.v len /\ SZ.fits (2 * SZ.v len))
  returns x:option a
  ensures pts_to votes #p s **
          pure ((x == None ==> no_majority s) /\ (Some? x ==> (Some?.v x) `has_majority_in` s))
{
  let mut i = 1sz;
  let mut k = 1sz;
  let votes_0 = votes.(0sz);
  let mut cand = votes_0;
  while ((!i < len))
  invariant (
    pts_to votes #p s **
    (exists* vi vk vcand.
       R.pts_to i vi ** R.pts_to k vk ** R.pts_to cand vcand **
       pure (v vi <= Seq.length s /\
             0 <= v vk /\ v vk <= count_until vcand s (v vi) /\
             2 * (count_until vcand s (v vi) - v vk) <= v vi - v vk /\
             (forall (vcand':a). vcand' =!= vcand ==> 2 * count_until vcand' s (v vi) <= v vi - v vk))))
  decreases (v len - v (!i))
  {
    let vi = !i;  let vk = !k;  let vcand = !cand;
    let votes_i = votes.(vi);
    count_until_next vcand s (SZ.v vi);
    if (vk = 0sz)               { cand := votes_i; k := 1sz;       i := vi + 1sz }
    else if (votes_i = vcand)   {                  k := vk + 1sz;  i := vi + 1sz }
    else                        {                  k := vk - 1sz;  i := vi + 1sz }
  };
  ...   // phase 2 counts `cand` again with a second loop and returns Some cand or None
}
```

The same folder ships the C, OCaml and Rust this file extracts to (`PulseTutorial_Algorithms.c`, `.ml`, `voting.rs`). The attribute on `a` tells the Rust backend which trait bounds to emit.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of F*, Pulse and Low*, with the operator table and keyword lists |
| [assessment](assessment.md) | Status in December 2026, the 2026 changes, comparison with Lean 4 and Rattle, what to take and leave, sources |
| [type-system](type-system.md) | Refinements and SMT subtyping, dependent types and equality reflection, computation types, termination, erasure, universes, type classes, SMT patterns, proof instability, soundness bugs |
| [effects](effects.md) | The effect lattice, the history from Dijkstra monads to the 2026 simplification, `reify`/`reflect`, handlers as a library, Pulse computation types and exceptions, concurrency |
| [verification](verification.md) | The SMT-first workflow, the trusted base and the Core checker, the SMT encoding, Meta-F*, what was verified and what it cost, AI-assisted proof |
| [metaprogramming](metaprogramming.md) | The normalizer, Meta-F* (quotes, splices, plugins), partial evaluation for extraction, derivation, DSLs and `#lang-` extensions |
| [runtime](runtime.md) | The pipeline, Custard, erasure, the targets, KaRaMeL and what is proved about it, Cherry, FFI, performance |
| [memory](memory.md) | The three memory tiers (GC/RC, Low* regions, Pulse ownership), aliasing, closures, cycles, resources, concurrency, escape hatches, six Rosetta tasks |
| [tooling](tooling.md) | Installing, `.checked` files and builds, editors and the IDE protocol, proof diagnostics, agents, stability policy |
