# Dafny

> An ordinary imperative-and-functional language in which every method carries a contract (`requires`, `ensures`, loop `invariant`s, `decreases`), and an SMT solver proves, as you type, that the code meets it. You write code and specifications; there are no proof terms, and often no proof text at all.

Made by K. Rustan M. Leino at Microsoft Research (first paper 2010), maintained since the early 2020s mostly by AWS's Automated Reasoning Group · current release **4.11.0** (2025-08-25; no release in 2026, a burst of fixes on master in December 2026) · verifies through Boogie and the Z3 SMT solver, compiles to C#, Java, JavaScript, Go, Python, Rust and (limited) C++ · mature, MIT-licensed, in production at AWS.

Snippets are **(real)** when copied or lightly abridged from the named source (mostly the Reference Manual and Online Tutorial in the `dafny-lang/dafny` repo at commit `44eac13`), **(sketch)** when written for this page and not run. Error messages are copied from the `.expect` files the Dafny test suite checks. The research behind each claim is on the pages linked from each section; the old research summary is now [assessment](assessment.md).

## The pitch in one program

A binary search whose contract says what it returns in both cases. **(real, Online Tutorial `guide.md`, "Binary Search")**

```dafny
// A predicate is a boolean function; `reads a` says which heap object it may look at.
predicate sorted(a: array<int>)
  reads a
{
  forall j, k :: 0 <= j < k < a.Length ==> a[j] <= a[k]
}

method BinarySearch(a: array<int>, value: int) returns (index: int)
  requires 0 <= a.Length && sorted(a)                          // the caller must prove this
  ensures 0 <= index ==> index < a.Length && a[index] == value // found: a real hit
  ensures index < 0 ==> forall k :: 0 <= k < a.Length ==> a[k] != value // not found: truly absent
{
  var low, high := 0, a.Length;
  while low < high
    invariant 0 <= low <= high <= a.Length                     // the window stays in bounds
    invariant forall i ::                                      // nothing outside the window matches
         0 <= i < a.Length && !(low <= i < high) ==> a[i] != value
  {
    var mid := (low + high) / 2;
    if a[mid] < value {
      low := mid + 1;
    } else if value < a[mid] {
      high := mid;
    } else {
      return mid;
    }
  }
  return -1;
}
```

Running `dafny verify` proves, for every input array, that no index is out of bounds, the loop terminates (Dafny guessed `high - low` as the measure), and both postconditions hold on every return path. The only proof text is the two loop invariants. Change `low := mid + 1` to `low := mid` and the verifier reports that it cannot prove termination; drop `sorted(a)` and the "not found" postcondition fails. The same file then compiles to C#, Java, JavaScript, Go, Python or Rust with the contracts erased.

## What makes it different

### Contracts are checked, and callers see only the contract

A *postcondition* (`ensures`) must hold on every return path; a *precondition* (`requires`) is what callers must establish. Verification is *modular*: each method is checked against its own contract using only the contracts of what it calls. **(real, Online Tutorial, `guide.3`)**

```dafny
method MultipleReturns(x: int, y: int) returns (more: int, less: int)
  ensures less < x
  ensures x < more
{
  more := x + y;
  less := x - y;
}
```

```
text.dfy(4,0): Error: a postcondition could not be proved on this return path
text.dfy(2,15): Related location: this is the postcondition that could not be proved
```

The verifier found that `y` may be zero or negative; adding `requires 0 < y` makes it verify, and every caller must then prove `0 < y` at its call site. → [verification §1](verification.md#1-contracts-in-one-example)

### Specifications are code, and they are erased

*Ghost* code exists only for the verifier: ghost variables, lemmas, `assert`, specification functions. A *lemma* is a ghost method whose postcondition is the theorem. `function … by method` pairs a mathematical definition with an efficient body that is proved equal and is the only part compiled. **(real, Reference Manual §6.4.3 and §12.5.2)**

```dafny
function Fib(n: nat): nat {
  if n < 2 then n else Fib(n - 2) + Fib(n - 1)   // the spec: exponential, never run
} by method {
  var x, y := 0, 1;                               // the implementation: linear, compiled
  for i := 0 to n
    invariant x == Fib(i) && y == Fib(i + 1)
  {
    x, y := y, x + y;
  }
  return x;
}

lemma FibProperty(n: nat)
  ensures Fib(n) % 2 == 0 <==> n % 3 == 0
{ }   // empty: automatic induction plus Z3 prove it
```

Ghost inference rejects any flow from ghost into compiled state: "Error: ghost variables such as g are allowed only in specification contexts". → [verification §2](verification.md#2-ghost-code-and-erasure)

### Types refine with predicates, and overflow is a proof obligation

A *subset type* is a base type plus a predicate; a *newtype* is the same but a distinct type. `int` is unbounded; machine integers are newtypes whose range the compiler maps to a native type. **(declarations and the two `mid` lines real, Reference Manual §5.6.3, §5.7; the `Mid` wrapper is a sketch)**

```dafny
type Pos = i: int | i > 0 witness 1           // the witness proves the type is inhabited
type NonEmptySeq = x: seq<int> | |x| > 0 witness [0]
newtype int32 = x | -0x8000_0000 <= x < 0x8000_0000

method Mid(lo: int32, hi: int32) returns (m: int32)
  requires 0 <= lo <= hi
{
  m := (lo + hi) / 2;          // rejected: lo + hi may leave int32's range
  m := lo + (hi - lo) / 2;     // accepted
}
```

The verifier, not the type checker, checks each assignment into such a type: "value does not satisfy the subset constraints of 'nat'", and for a newtype `byte` in the User Guide, "result of operation could not be proved to satisfy newtype constraint for 'byte'". There are no dependent types beyond this: types cannot be indexed by values. → [type-system §5](type-system.md#5-subset-types-the-refinement-types)

### Mathematics is built in: unbounded numbers and immutable collections

`int` and `real` are exact; `seq`, `set`, `multiset` and `map` (plus the possibly infinite `iset` and `imap`, for specs) are immutable values with operators Z3 reasons about directly. **(sketch, from Reference Manual §5.5)**

```dafny
method Collections() {
  var s := [3, 1, 4];                    // seq<int>
  var t := s[1 := 9];                    // [3, 9, 4]; s is unchanged
  assert s[1..] + [5] == [1, 4, 5];      // slicing and concatenation
  assert multiset(s) == multiset{1, 3, 4};   // "is a permutation of"
  var evens := set x | 0 <= x < 10 && x % 2 == 0;
  var m := map[1 := "a", 2 := "b"];
  assert m.Keys == {1, 2} && 4 in evens;
}
```

Specifications use the same vocabulary as code, so `ensures multiset(a[..]) == old(multiset(a[..]))` states "sorting permutes" in one line. The cost is at run time: every update copies. → [type-system §7](type-system.md#7-collections-as-mathematical-values), [memory §5](memory.md#5-aliasing-sharing-and-mutation)

### The heap is in the logic: frames instead of ownership

Objects alias freely. A function's `reads` clause and a method's `modifies` clause say which heap objects it may touch, and the solver proves every access stays inside. The usual idiom is a ghost set `Repr` of the objects a structure is made of. **(real, Online Tutorial, `guide.20` error for `sorted` without `reads a`)**

```dafny
predicate sorted(a: array<int>)        // no reads clause
{
  forall j, k :: 0 <= j < k < a.Length ==> a[j] <= a[k]
}
```

```
text.dfy(3,44): Error: insufficient reads clause to read array element; Consider adding 'reads a' in the enclosing predicate specification for resolution
```

After a call to a method with `modifies S`, every object outside `S` is known to be unchanged. There are no lifetimes, borrows or `free`; the targets' garbage collectors (or `Rc` on Rust) reclaim memory. → [memory §5](memory.md#5-aliasing-sharing-and-mutation)

### Errors are values, propagated with `:-`

There are no exceptions. A type is *failure-compatible* if it has `IsFailure()`, `PropagateFailure()` and optionally `Extract()`; the "elephant" operator `:-` unwraps a success or returns the failure early, like Rust's `?`. **(sketch, using `Std.Wrappers.Result` from the standard library)**

```dafny
import opened Std.Wrappers   // Option, Result, Outcome; needs --standard-libraries
// Config, ReadFile and Parse are assumed declared elsewhere, each returning a Result.

method ReadConfig(path: string) returns (r: Result<Config, string>) {
  var text :- ReadFile(path);       // on Failure: r := that failure; return
  var cfg :- Parse(text);
  return Success(cfg);
}
```

Variants `:- expect` (halt at run time), `:- assert` (prove success) and `:- assume` change what failure means. Failure travels only through callers whose first out-parameter is failure-compatible, so one shared result type per program is the recommended style. → [effects §2](effects.md#2-errors-failure-compatible-types-and-the-elephant-operator)

### Divergence is declared, and the only effect split is function vs method

*Functions* are pure, deterministic and always terminate; *methods* may allocate, write what `modifies` allows, print, be nondeterministic, and, with `decreases *`, run forever. That marker is contagious to callers. **(real, Reference Manual §7.1.3: verifies with no `decreases` at all)**

```dafny
method Outer(x: nat) {
  var y :| 0 <= y;        // pick any value satisfying the predicate
  Inner(x, y);
}

method Inner(x: nat, y: nat) {
  if y != 0 {
    Inner(x, y-1);
  } else if x != 0 {
    Outer(x-1);
  }
}
```

Dafny guessed the lexicographic measures `(x, ⊤)` and `(x, y, ⊤)` for this mutual recursion. There is no effect system, async or concurrency beyond this. → [effects §1](effects.md#1-functions-versus-methods-the-only-effect-split), [verification §6](verification.md#6-termination)

### Proof engineering is mostly hiding facts from the solver

What surprises newcomers: Z3 sees every fact in scope, and too many facts make proofs slow or *brittle* (they break under irrelevant edits or solver upgrades). Dafny's daily tools are for removing facts. **(real, Reference Manual §8.24 and the Verification Optimization guide)**

```dafny
method OpaqueBlockUser() returns (x: int)
  ensures x > 4
{
  x := 1;
  var y := 1;
  opaque                    // since 4.9: code after the block sees only its ensures
    ensures x > 3
  {
    x := x + y;
    x := x + 2;
  }
  assert x == 4; // error: the block hid x's exact value
  x := x + 1;
}

method OpaquePrecondition(x: int) returns (r: int)
  requires P: x > 0         // a labelled precondition is hidden until revealed
  ensures r > 0
{
  r := x + 1;
  assert r > 0 by { reveal P; }   // facts inside `by` are discarded afterwards
}
```

`hide F;` / `hide *;` (4.8), `opaque function`, `{:fuel}`, `provides`-only exports and `{:resource_limit}` complete the kit; `dafny measure-complexity --mutations N` measures how much a proof's solver cost varies across random seeds. → [verification §4](verification.md#4-controlling-what-the-solver-sees), [§9](verification.md#9-proof-brittleness)

### One verified source, seven compile targets

After verification, ghost code is erased and a backend translates the program to source in another language plus a runtime library. `{:extern}` connects to foreign code, whose contract is trusted; `expect` checks it at run time. **(real, User Guide §13.8)**

```dafny
method {:extern} Random(n: nat) returns (r: nat)   // implemented in the target language

method Random'(n: nat) returns (r: nat)
  ensures r < n
{
  r := Random(n);
  expect r < n;   // assumed by the verifier, checked when the program runs
}
```

`dafny run --target:js`, `dafny build --target:java` and `dafny translate rs` choose the backend; `dafny audit` lists every `{:extern}`, `assume` and `{:axiom}` the proof relies on. None of the compilers is verified. → [runtime](runtime.md), [verification §11](verification.md#11-auditing-how-a-project-knows-what-is-proved)

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Functional correctness proofs for ordinary loops, arrays and objects | Contracts in the signature, discharged by Z3 through Boogie | Writing invariants and frames; proofs that may stop verifying after a Z3 upgrade or a rename |
| Most small obligations need no proof text | SMT automation plus automatic induction and trigger selection | Large projects spend weeks on brittleness (AWS: deployments delayed "up to 14 days") |
| Specs as rich as mathematics, code as fast as the target allows | Ghost code and `function … by method`, erased before compilation | Two definitions per optimized function; ghost-leak errors to learn |
| No null dereferences, no out-of-bounds, no overflow on bounded types | Non-null reference types, well-formedness obligations at every partial operation | Every subset-type assignment is a proof obligation |
| Arbitrary aliasing of heap objects, still verified | Dynamic frames (`reads`/`modifies` over ghost `Repr` sets) | Every frame is an SMT problem; frame mistakes surface as unrelated postcondition failures |
| One codebase published as Java, .NET, Python, Rust and Go packages (AWS crypto libraries) | Source-to-source backends, `replaceable` modules, smithy-dafny | Non-idiomatic generated code, generic runtimes, an unverified compiler in the trust base |
| The easiest verification language for LLMs today (82% on the 2025 vericoding benchmark, vs 27% for Lean) | Imperative surface, uniform mathematical types, automation hiding steps | "Verified" means "Z3 said unsat"; there is no proof certificate |

## Where it falls short

- "Verified" rests on Z3, Boogie, a hand-written axiom prelude and the Dafny front end; nothing re-checks the answer, and recent releases each fix a "false was provable" bug. → [verification §8](verification.md#8-the-pipeline-and-the-trusted-base)
- Proof brittleness dominates large projects; stabilizing proofs often means *more* proof text (one AWS module went from 300 to 1,100 proof lines). → [verification §9](verification.md#9-proof-brittleness)
- No dependent types, literal types, untagged unions or metaprogramming; derivation and code generation live outside the language. → [type-system §4](type-system.md#4-unions-and-literals-absent), [metaprogramming](metaprogramming.md)
- Frames are the only aliasing discipline; the largest Dafny system (VeriBetrKV) moved 91% of its code to a linear-types fork for speed, which was never merged. → [memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)
- The stock backends copy collections on every update, and the JavaScript runtime uses linear-time sets and a BigNumber per integer; AWS wrote its own Java compiler. → [runtime §4](runtime.md#4-the-javascript-backend), [runtime §8](runtime.md#8-performance-evidence)
- No async, concurrency or effect polymorphism; iterators are described by the manual as "regrettably tricky to use". → [effects](effects.md)
- The CLI caches nothing between runs, there is no package registry, and release cadence fell sharply after August 2025. → [tooling](tooling.md)

## Try reading this

A small verified module in typical style: a refinement type, a datatype, a pure specification, a parser that returns failures as values, a loop proved equal to the spec, a lemma with a hint, and a test. **(sketch, not compiled; uses `Std.Wrappers`, enable with `--standard-libraries`)**

```dafny
module Inventory {
  import opened Std.Wrappers

  type Sku = s: string | |s| > 0 witness "x"            // non-empty strings only
  datatype Line = Line(sku: Sku, qty: nat, priceCents: nat)

  // The specification: total value of an order.
  function Total(lines: seq<Line>): nat {
    if |lines| == 0 then 0
    else lines[0].qty * lines[0].priceCents + Total(lines[1..])
  }

  predicate IsDigits(s: string) {
    forall i | 0 <= i < |s| :: '0' <= s[i] <= '9'
  }

  function Digits(s: string): nat
    requires IsDigits(s)
  {
    if |s| == 0 then 0
    else 10 * Digits(s[..|s|-1]) + (s[|s|-1] as int - '0' as int)
  }

  function ParseNat(s: string): Result<nat, string> {
    if |s| > 0 && IsDigits(s) then Success(Digits(s))
    else Failure("not a number: " + s)
  }

  // "sku,qty,price" fields to a Line; `:-` returns the first failure.
  function ParseLine(fields: seq<string>): Result<Line, string> {
    if |fields| != 3 then Failure("expected 3 fields")
    else if |fields[0]| == 0 then Failure("empty sku")
    else
      var qty :- ParseNat(fields[1]);
      var price :- ParseNat(fields[2]);
      Success(Line(fields[0], qty, price))     // fields[0] proved to be a Sku here
  }

  // The implementation: a loop, proved equal to the specification.
  method Checkout(lines: seq<Line>) returns (total: nat)
    ensures total == Total(lines)
  {
    total := 0;
    for i := |lines| downto 0
      invariant total == Total(lines[i..])
    {
      total := total + lines[i].qty * lines[i].priceCents;
    }
    assert lines[0..] == lines;
  }

  lemma TotalAppend(a: seq<Line>, b: seq<Line>)
    ensures Total(a + b) == Total(a) + Total(b)
  {
    if |a| == 0 {
      assert a + b == b;
    } else {
      assert (a + b)[1..] == a[1..] + b;       // the one hint the solver needs
      TotalAppend(a[1..], b);                  // the induction hypothesis
    }
  }

  method {:test} ParsesALine() {
    expect ParseLine(["apple", "3", "50"]) == Success(Line("apple", 3, 50));
    expect ParseLine(["apple", "x", "50"]).Failure?;
  }
}
```

The texture to notice: declarations start with keywords and need no semicolons, statements end in `;`, specifications sit between the signature and the body, and the proof parts (`invariant`, `assert`, the lemma) are the same syntax as the code. `dafny test` runs the `{:test}` method after compiling.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with the grammar it was checked against |
| [assessment](assessment.md) | The research summary: status, comparison with Rattle and Lean 4, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Values vs references, numbers and text, datatypes, subset types and newtypes, collections, traits, type characteristics `(==)`/`(0)`/`(!new)`, inference |
| [verification](verification.md) | Contracts, ghost code, lemmas and `calc`, hiding, triggers, termination, refinement, the Boogie→Z3 pipeline and trusted base, brittleness, auditing, LLM results |
| [effects](effects.md) | Functions vs methods, nondeterminism, `:-` errors, function values with `requires`/`reads`, `decreases *`, iterators, IronFleet's state machines |
| [memory](memory.md) | The heap in the logic, frames as the aliasing discipline, per-target representations, Linear Dafny, six small memory tasks |
| [runtime](runtime.md) | The compile pipeline, the seven targets and their status, the JavaScript backend in detail, `{:extern}`, the trusted-compiler problem, performance |
| [metaprogramming](metaprogramming.md) | Constant folding, modules and refinement, `replaceable` modules, attributes, smithy-dafny code generation, why there is no reflection |
| [tooling](tooling.md) | The `dafny` CLI, project files and `.doo` libraries, the language server, formatter/test/audit, caching and CI, the standard library, releases and governance |
