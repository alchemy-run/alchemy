# Dafny: verification

Dafny is a program verifier: ordinary imperative and functional code carries `requires`/`ensures`/`invariant`/`decreases`/`reads`/`modifies` clauses, the compiler translates each method or function into a verification condition in the Boogie intermediate language, and the Z3 SMT solver discharges it. There is no proof kernel and no proof object: "verified" means "Z3 said `unsat` to the formula Dafny produced", so the trusted base is the Dafny front end, the Boogie translation, a 1,700-line hand-written axiomatization (the *prelude*), Boogie and Z3. The flip side of that automation is the subject of most of this page: proofs are *brittle* (a renaming or a solver upgrade can break them), and large projects (IronFleet, VeriBetrKV, the AWS authorization engine) report that managing brittleness costs as much engineering as writing proofs. Back to [overview](overview.md). Types and refinements are on [type-system](type-system.md); frames and the heap on [memory](memory.md); effects and `:-` on [effects](effects.md).

Snippets are **(real)** when copied or lightly abridged from a cited source (mostly the Dafny Reference Manual in the repo, `docs/DafnyRef/*.md`, at commit `44eac13` of 2026-12-21, and its checked-in `.expect` output files), **(sketch)** when written for this page and not run. Error messages marked (real) are copied from `.expect` files the Dafny test harness checks.

---

## 1. Contracts in one example

A method states what it needs and what it gives; the body is checked against the contract, and callers see only the contract. **(real, Reference Manual §6.4.3 "Function-by-method")**

```dafny
function Fib(n: nat): nat {
  if n < 2 then n else Fib(n - 2) + Fib(n - 1)
} by method {
  var x, y := 0, 1;
  for i := 0 to n
    invariant x == Fib(i) && y == Fib(i + 1)
  {
    x, y := y, x + y;
  }
  return x;
}
```

The `function` part is the mathematical definition (the *specification*); the `by method` part is the loop that actually runs. Dafny proves the loop returns `Fib(n)` and compiles only the loop. This pattern, a pure spec plus an efficient implementation proved equal to it, is the core of Dafny's DX.

| Clause | On | Meaning |
| --- | --- | --- |
| `requires P` | method, function, lambda, iterator | Caller must prove `P`; callee assumes it |
| `ensures Q` | method, function, iterator | Callee must prove `Q` on every return path; caller assumes it |
| `invariant I` | loop | Holds on entry and is preserved by each iteration |
| `decreases D` | recursive function/method, loop | A well-founded measure that strictly decreases; `decreases *` opts a method or loop out |
| `reads R` | function, lambda, predicate (methods only with `--reads-clauses-on-methods` or `{:concurrent}`) | The heap locations the result may depend on |
| `modifies M` | method, loop, iterator | The heap locations that may be written |

Defaults matter: no `requires` means `requires true`; no `reads` on a function means it reads *nothing* from the heap; no `modifies` on a method means it modifies *no pre-existing object* (it may still allocate and mutate fresh ones). Source: Reference Manual §7.1.

### Partial functions are checked at every use

Every partial operation (division, indexing, a function with a precondition, a subset-type conversion) generates a *well-formedness* obligation at its use site, and specifications themselves must be well-formed independently of the body. **(real, §7.8)**

```dafny
method Test(a: array<int>) returns (j: int)
  requires a.Length >= 1
  ensures a.Length % 2 == 0 ==> j >= 10 / a.Length
{
  j := 20;
  var divisor := a.Length;
  if divisor % 2 == 0 {
    j := j / divisor;
  }
}
```

Here `10 / a.Length` in the `ensures` is checked for a non-zero divisor before the body is even considered. The tally of the 2,114 `.expect` files in the integration test suite shows which obligations users meet most: "assertion could not be proved" (825), "a postcondition could not be proved on this return path" (246), "possible division by zero" (110), "value does not satisfy the subset constraints of 'nat'" (106), "function precondition could not be proved" (72), "cannot prove termination" (41) (our count over `Source/IntegrationTests/TestFiles/**/*.expect`).

---

## 2. Ghost code and erasure

*Ghost* code exists only for the verifier: ghost variables, ghost fields, ghost functions, lemmas, `assert`, `calc`, `reveal`. The compiler erases it. A *ghost context* is any code whose effect cannot reach compiled state. **(real, §12.3 "Ghost Inference")**

```dafny
var x := 1;
if(f(x)) {        // f is a ghost function
  x := 2;         // error: x is compiled, but this if is ghost
}
```

The resolver infers ghostness after type inference and rejects any flow from ghost to compiled. Real errors from the test corpus:

```
Error: ghost variables such as g are allowed only in specification contexts. g was inferred to be ghost based on its declaration or initialization.
Error: a call to a ghost function is allowed only in specification contexts (consider declaring the function without the 'ghost' keyword)
Error: assignment to non-ghost variable is not allowed in this context, because the statement is in a ghost context; e.g., it may be guarded by a specification-only expression
```

What is ghost by construction:

| Construct | Ghost? | Note |
| --- | --- | --- |
| `function` (Dafny 4) | Compiled by default; `ghost function` to make it spec-only | Before 4.0 it was the reverse (`function method` meant compiled) |
| `predicate` | Same as `function` returning `bool` | |
| `lemma`, `twostate lemma`, `least`/`greatest lemma` | Always ghost | A lemma "may not change anything about even the ghost state" and may not allocate |
| `ghost method` | Ghost; may modify ghost fields | |
| `greatest`/`least predicate` | Always ghost | Evaluation might not terminate |
| `assert`, `assume`, `calc`, `reveal`, `hide`, `forall` proofs | Ghost statements | `expect` and `print` are never ghost |
| Equality on a type without `(==)` | Allowed only in ghost code | e.g. functions, codatatypes |

Erasure is what makes the spec language richer than the run-time language for free: `iset`, `imap`, unbounded quantifiers, `ORDINAL`, `old(...)`, `fresh(...)`, two-state predicates and non-terminating coinductive definitions are all usable in specs and none needs a run-time representation.

---

## 3. Lemmas, induction and `calc`

A *lemma* is a ghost method whose postcondition is the theorem and whose body is the proof; calling it adds its postcondition to the caller's facts. Proof structure is program structure: `if` is case analysis, a recursive call is the induction hypothesis. **(real, §12.5.2)**

```dafny
lemma FibProperty(n: nat)
  ensures fib(n) % 2 == 0 <==> n % 3 == 0
{
  if n < 2 {
  } else {
    FibProperty(n-2); FibProperty(n-1);
  }
}
```

Dafny inserts an induction hypothesis automatically (a `forall` over smaller arguments at the top of every lemma), so this lemma also verifies with an empty body `{ }`. Since 4.9.1 the auto-induction hypothesis comes with computed triggers, and is suppressed (with an informational message) when no trigger is found (RELEASE_NOTES 4.9.1, #5835); `--manual-lemma-induction` and `{:induction false}` turn it off.

`forall x | P(x) { Lemma(x); }` calls a lemma for infinitely many arguments at once (universal introduction); `var x :| Q(x);` picks a witness (existential elimination, with an obligation that one exists).

### Calculations

`calc` chains steps, each optionally justified by a hint block; every consecutive pair becomes one proof obligation. **(real, Verification Optimization guide)**

```dafny
lemma UnitIsUnique<T(!new)>(bop: (T, T) -> T, unit1: T, unit2: T)
  requires IsUnital(bop, unit1)
  requires IsUnital(bop, unit2)
  ensures unit1 == unit2
{
  calc {
    unit1;
  == { assert IsRightUnital(bop, unit2); }
    bop(unit1, unit2);
  == { assert IsLeftUnital(bop, unit1); }
    unit2;
  }
}
```

### Two-state lemmas

A two-state lemma talks about an old heap and the current heap, e.g. "a sum over cells did not decrease". **(real, §6.3.4)**

```dafny
twostate lemma IncSumDiff(s: seq<Cell>)
  requires forall c :: c in s ==> Increasing(c)
  ensures old(SeqSum(s)) <= SeqSum(s)
{
  if s == [] {
  } else {
    calc {
      old(SeqSum(s));
    ==  old(s[0].data + SeqSum(s[1..]));
    ==  old(s[0].data) + old(SeqSum(s[1..]));
    <=  { assert Increasing(s[0]); }
      s[0].data + old(SeqSum(s[1..]));
    <=  { IncSumDiff(s[1..]); }
      s[0].data + SeqSum(s[1..]);
    ==  SeqSum(s);
    }
  }
}
```

### Coinduction

`greatest predicate` / `greatest lemma` reduce coinduction to induction on a hidden depth `_k` (prefix predicates `P#[k]`), following Leino–Moskal "Co-induction Simply". The proof below verifies "even given an empty body" according to the manual. **(real, §5.14.3)**

```dafny
greatest lemma Theorem_BelowSquare(a: IStream<int>)
  ensures Below(a, Mult(a, a))
{ assert a.head <= Mult(a, a).head;
  if a.head == Mult(a, a).head {
    Theorem_BelowSquare(a.tail);
  }
}
```

The restrictions are syntactic (calls in positive, "continuous" positions), and the upcoming release notes include an unsoundness fix exactly there: "`1 == 2` was provable" in extreme predicates that recursed under an unbounded quantifier over an `ORDINAL`-containing type (`docs/dev/news/6522.fix`).

---

## 4. Controlling what the solver sees

Because Z3 sees everything in scope, the main proof-engineering skill in Dafny is *removing* facts. The Verification Optimization guide states the principle: "the solver works best when it has exactly the information it needs ... If too many irrelevant facts are available ... the solver can get lost pursuing fruitless chains of reasoning".

### `assert … by`

Facts proved inside a `by` block are discarded afterwards; only the asserted conclusion survives. **(real, User Guide §13.7.2.2)**

```dafny
  assert X by {
    assert SOMETHING_HELPING_TO_PROVE_LEMMA_PRECONDITION;
    LEMMA();
  }
```

### Labels and `reveal` for assertions and preconditions

A labelled assertion or precondition is proved but hidden from later code until revealed. **(real, Verification Optimization guide)**

```dafny
method OpaquePrecondition(x: int) returns (r: int)
  requires P: x > 0
  ensures r > 0
{
  r := x + 1;
  assert r > 0 by { reveal P; }
}
```

### `opaque`, `reveal`, `hide` and fuel for functions

By default a function body is visible wherever the function is called, and a recursive body is unrolled to depth 2 in assertions and 1 in assumptions. `opaque` hides it; `reveal F();` shows it from that point; `hide F;` / `hide *;` (Dafny 4.8, which the release notes say "make the opaque keyword on functions obsolete") hides bodies for the rest of a block; `{:fuel F, lo, hi}` changes unroll depth. **(real, Verification Optimization guide)**

```dafny
datatype URL = URL(scheme: string, host: string, path: string) {
  opaque predicate Valid() {
    scheme in { "http", "https", "ftp", "gopher", "mailto", "file" }
  }
  opaque function ToString(): string
    requires Valid()
  {
    scheme + "://" + host + "/" + path
  }
  static function Parse(text: string): (url: URL)
    ensures url.Valid()
}
```

How it is encoded (`docs/Compilation/Boogie.md`): every Boogie function takes an extra *fuel* argument in unary (`$LS($LS($LZ))` is 2); an opaque function gets uninterpreted start-fuel constants, and `reveal foo()` is a call to a generated axiom lemma that sets them. So opacity is not a kernel notion (contrast AnTT's sealing on [Rattle verification](../rattle/verification.md#opacity-is-sealing)); it is a quantity of unrolling the SMT encoding allows. The global switch `--default-function-opacity` can make everything opaque by default, or `autoRevealDependencies` (reveal to a call-graph depth `k`).

### Opaque blocks (Dafny 4.9)

An `opaque` block hides everything it did except what its `ensures` says. **(real, §8.24; the error is `Statements.opaqueBlock.expect`)**

```dafny
method OpaqueBlockUser() returns (x: int)
  ensures x > 4
{
  x := 1;
  var y := 1;
  opaque
    ensures x > 3
  {
    x := x + y;
    x := x + 2;
  }
  assert x == 4; // error
  x := x + 1;
}
```

### Modules as an information boundary

Export sets distinguish `provides` (signature only, body hidden) from `reveals` (body visible). The optimization guide recommends exporting functions with `provides` plus lemmas that state their key properties, so client proofs never see bodies.

### Nonlinear arithmetic

`--disable-nonlinear-arithmetic` (or `{:disableNonlinearArithmetic}` per module) turns off Z3's nonlinear heuristics; you then build facts about `*`, `/`, `%` from small lemmas (the `Std.Arithmetic` library does this). Ironclad (2014) introduced this discipline after finding "Z3's theory of nonlinear arithmetic to be slow and unstable; small code changes often caused unpredictable verification failures" (Ironclad §7.1).

---

## 5. Quantifiers and triggers

A *trigger* (or *matching pattern*) is a term shape that tells the SMT solver when to instantiate a universally quantified fact: `forall x {:trigger f(x)} :: P(x)` is instantiated only for `x` such that some `f(t)` already appears among known terms. Dafny selects triggers itself before handing the formula to Z3. **(real, §11.6.3)**

```dafny
lemma {:axiom} PHoldEvenly()
  ensures  forall i {:trigger Q(i)} :: P(i) ==> P(i + 2) && Q(i)

lemma PHoldsForTwo()
  ensures forall i :: P(i) ==> P(i + 4)
{
  forall j: int
    ensures P(j) ==> P(j + 4)
  {
    if P(j) {
      PHoldEvenly();
      assert Q(j);     // instantiated at j because Q(j) appears
      assert P(j + 2);
      assert P(j + 4); // fails: nothing mentions Q(j+2)
    }
  }
}
```

```
text.dfy(25,6): Error: assertion could not be proved
```

The trigger machinery comes from Leino and Pit-Claudel, "Trigger Selection Strategies to Stabilize Program Verifiers" (CAV 2016). It identifies *matching loops* ("ill-behaved quantifiers causing an SMT solver to repeatedly instantiate a small set of quantified formulas") as "a significant contributor" to instability, and adds three techniques in Dafny: quantifier splitting, trigger sharing between the split parts, and matching-loop detection, all done at the source level "using information that is easily available at the source level but would be hard to extract from the heavily encoded terms that the solver works with". Arithmetic, `match`, `let` and logical connectives cannot appear in triggers (§12.8), so `forall x :: f(x) > f(x+1)` gets trigger `f(x)` only, and Dafny warns when it finds no trigger or a likely loop. Since 4.11 the `:|` statement also gets computed triggers (RELEASE_NOTES 4.11.0).

Existentials need triggers too, because a negated `exists` becomes a `forall`; so do set and map comprehensions. The most common trigger-related error in the corpus (33 occurrences):

```
Error: cannot establish the existence of LHS values that satisfy the such-that predicate. Note, no trigger was found for the such-that predicate, which may be the reason the proof failed. To give a trigger explicitly, use the {:trigger} attribute. For more information, see the section on quantifier instantiation rules in the reference manual.
```

The guide's advice is to avoid "auto" lemmas with quantified postconditions and prefer parameterized ones: in the `libraries` repo, code that used `LemmaMulEqualityAuto` broke on a Z3 upgrade and was fixed by calling `LemmaMulEquality(x, y, z)` directly.

---

## 6. Termination

Every function and lemma must terminate; methods and loops must too unless marked `decreases *`. Termination measures are lexicographic tuples over a built-in well-founded order, and Dafny guesses the tuple (usually the parameters in order) when none is written. **(real, §7.1.3)**

```dafny
method Outer(x: nat)
{
  var y :| 0 <= y;
  Inner(x, y);
}

method Inner(x: nat, y: nat)
{
  if y != 0 {
    Inner(x, y-1);
  } else if x != 0 {
    Outer(x-1);
  }
}
```

This verifies with no `decreases` at all: the guessed measures are `(x, ⊤)` and `(x, y, ⊤)`, where `⊤` is a fictitious top element appended to every tuple. Dafny also prepends the module's position in the import order and the method's position in the call graph, so non-recursive calls always decrease.

| Type | `x` strictly below `X` (§12.7) |
| --- | --- |
| `int` | `x < X && 0 <= X` |
| `real` | `x <= X - 1.0 && 0.0 <= X` |
| `set`, `multiset`, `map` (keys) | proper subset |
| `seq` | consecutive proper sub-sequence |
| inductive datatype | structural inclusion (also through sets/seqs inside) |
| reference | `x == null && X != null` |
| codatatype, type parameter, function | `false` |

`decreases *` is not unsound for partial correctness ("Use of this feature is sound only with respect to partial correctness"), but it is contagious: a method calling a possibly non-terminating method must itself say `decreases *`. Functions can never use it, so a function is always total. `dafny audit` lists every `decreases *`.

---

## 7. Refinement and abstraction

Two mechanisms let a proof be done once against an interface and reused against implementations.

### Traits

A class implementing a trait must meet a *behavioural subtyping* check: weaker-or-equal `requires`, stronger-or-equal `ensures`, smaller `reads`/`modifies`, smaller-or-equal `decreases` (§5.9.2). The `Std.Actions` library builds a whole "action" hierarchy on this, with abstract lemmas passed around in traits ("the trait proof pattern").

### Module refinement

An `abstract module` declares types and members with contracts and maybe no bodies; `module B refines A` fills them in and Dafny checks the refinement; `import X : A` abstracts over any refinement. **(real, §4.6)**

```dafny
abstract module Interface {
  function addSome(n: nat): nat
    ensures addSome(n) > n
}
abstract module Mod {
  import A : Interface
  method m() {
    assert 6 <= A.addSome(5);
  }
}
module Implementation {
  function addSome(n: nat): nat
    ensures addSome(n) == n + 1
  {
    n + 1
  }
}
module Mod2 refines Mod {
  import A = Implementation
  ...
}
```

`replaceable module` (Dafny 4.4) is the same idea for whole-program configuration: the program verifies against a placeholder; build and run require a `replaces` module (the standard library uses this per target: `Std.JavaScriptConcurrent replaces Concurrent`). See [metaprogramming](metaprogramming.md#3-modules-refinement-and-replaceable-modules).

### State-machine refinement for systems

Dafny itself has no notion of refinement between state machines; projects encode it. IronFleet (SOSP 2015) layered a high-level spec (a state machine: `SpecInit`, `SpecNext`), a distributed protocol, and an imperative implementation, proving TLA-style refinement between the first two and Hoare-style refinement between the last two, all in Dafny with a hand-built embedding of TLA. **(real, IronFleet Figure 11, complete IronKV spec, abridged)**

```dafny
type Hashtable = map<Key,Value>
predicate SpecInit(h:Hashtable) { h == map [] }
predicate SpecNext(h:Hashtable,h':Hashtable) { ... Set(h, h', ...) || Get(h, h', ...) }
```

More on this on [effects](effects.md#6-concurrency-and-distribution-modelled-not-built-in).

---

## 8. The pipeline and the trusted base

```
.dfy ─parse/resolve/typecheck/ghost-infer→ AST ─BoogieGenerator→ Boogie program + DafnyPrelude.bpl
     ─Boogie: VC generation, splitting into assertion batches→ SMT-LIB ─Z3 4.x→ unsat / sat+model / unknown / timeout
     ─(separately) compiler → C# / Java / JS / Go / Python / Rust / C++ source → target toolchain
```

The *assertion batch* is the unit of verification: by default all assertions of one method form one Z3 query; on failure Dafny re-queries to find more errors; `{:isolate_assertions}`, `{:isolate}`, `{:isolate "paths"}`, `{:split_here}` and `{:focus}` split it (User Guide §13.7.3).

| Component | Trusted for proofs? | Note |
| --- | --- | --- |
| Parser, resolver, type checker, ghost inference | Yes | A ghost leak or mis-typed program is a false proof |
| `BoogieGenerator` (Dafny → Boogie) | Yes | Encodes heap, frames, fuel, triggers, well-formedness |
| `DafnyPrelude.bpl` (1,696 lines on master) | Yes | Axioms for sequences, sets, multisets, maps, boxing, heap. Since 4.9 part of it is *generated* from Dafny models (`Source/DafnyCore/Prelude/Sequences.dfy` etc.) whose lemmas Dafny proves, "to justify various axioms" |
| Boogie (`Boogie.ExecutionEngine` 3.5.8 on master) | Yes | VC generation, splitting |
| Z3 (default 4.16.0 on master; 4.12.1 was default from Dafny 4.0) | Yes | No proof certificate is checked |
| `{:axiom}`, `assume`, body-less lemmas/functions, `{:extern}` contracts, `{:verify false}` | Yes, by declaration | Listed by `dafny audit` |
| Compilers + runtime libraries + target toolchains | Yes, for the running program | Not verified; see [runtime](runtime.md#7-the-trusted-compiler-problem) |

There is no independent checker: a Z3 bug or an inconsistent prelude axiom yields a false "verified", and nothing downstream notices. The repository tracks soundness bugs under the label `logic` ("An inconsistency in Dafny's logic (e.g. in the Boogie prelude)"): 53 issues ever, 3 open as of 2026-12-20, including #4400 "Potential Unsoundness in Prelude.bpl" and #4053 "Unsound verification with /proverOpt:O:smt.arith.solver=6" (GitHub search, 2026-12-20). The unreleased changelog for the next version alone lists four fixes whose text is "Fix unsoundness ("false" was provable)": newtype constraints on `seq(n, f)` and collection updates (6368), rank-bounded comprehensions over generic types (6659), extreme predicates over `ORDINAL` (6522), and reading an unassigned local after `new;` in a constructor (definite-assignment-after-new). Releases 4.8–4.11 each fixed one or two more (opaque blocks with `old`/`fresh`; alloc-consequence axioms; `this` in the first phase of a constructor).

A design note on counterexamples follows from this: because quantified queries make Z3 answer `unknown` rather than `sat`, "`dafny` reports it as a "counter-example" but it might not be a real counter-example" (User Guide footnote on SMT encoding).

---

## 9. Proof brittleness

*Brittleness* (also *instability*, the *butterfly effect*) is when a proof that verified stops verifying after a semantically irrelevant change: renaming, reordering declarations, an unrelated edit in the same method, a new Z3 release, a different machine. The User Guide states the cause plainly: Z3 "attempts to efficiently search for proofs, but does so using both incomplete heuristics and a degree of randomness, with the result that it can sometimes fail to find a proof even when one exists (or continue searching forever)" (§13.7.6).

### How big the problem is

| Source | Finding |
| --- | --- |
| Ironclad Apps (OSDI 2014) | First report: nonlinear arithmetic "slow and unstable"; fixed with opaque functions (which they added to Dafny) and a hand-built nonlinear math library |
| IronFleet (SOSP 2015) | Added `fuel` to Dafny; made recursive and quantified predicates opaque; "we define □ and ♦ to be opaque by default"; full serial build ~6 hours, so verification was farmed out to cloud VMs |
| Leino & Pit-Claudel (CAV 2016) | Matching loops as a major cause; automatic trigger selection |
| Mariposa (FMCAD 2023) | 17,043 queries from six projects, 3 mutation kinds (shuffling assertions, renaming symbols, reseeding). Newest Z3 (4.12.1) unstable on 2.6% overall, up to 5.0% per project; "all of the Dafny-based projects in our study show more instability in newer Z3 versions"; 40% of the regressions between Z3 4.8.5 and 4.8.8 bisected to one 8-line commit changing the sort order of flattened disjunctions; Dafny's queries are so Z3-specific that cvc5 "cannot even parse" them, and after conversion solved ~14% of one project |
| Mariposa, linear vs dynamic frames | VeriBetrKV with linear types was faster but "only slightly more stable" than with dynamic frames |
| AWS authorization engine (ICSE 2025) | "most code or environment changes broke at least one proof, causing delays in deployment by up to 14 days"; at peak 41 verification conditions flagged brittle, reduced to 4 by refactoring |
| Cedar (2023–2024) | Moved its formal model from Dafny to Lean; the POPL'24 SRC abstract says meta-theory such as validator soundness "proved less suitable for Dafny's automation", and that "highly detailed proofs are better" for "robust performance and minimal maintenance" |

### What Dafny offers

Resource counts first: Z3 reports a deterministic *resource count* for a query, unlike wall-clock time; the IDE shows it per assertion batch in "Resource Units", and `--resource-limit` / `{:resource_limit N}` fail a proof that exceeds it. **(real, §11.2.15 and `Attributes.4.expect`)**

```dafny
method {:rlimit 30} f(a: int, b: int, c: int) {
  assert ((1 + a*a)*c) / (1 + a*a) == c;
}
```

```
text.dfy(1,23): Error: Verification out of resource (f)

Dafny program verifier finished with 0 verified, 0 errors, 1 out of resource
```

Then measurement: `dafny measure-complexity --mutations N` verifies each batch `N` times with seeds derived from `--random-seed`; each seed permutes names and declaration order in the SMT query and seeds Z3. **(real, Verification Optimization guide; `--max-resource-deviation` is in the upcoming release, `docs/dev/news/measure-complexity-brittleness.feat`)**

```sh
$ dafny measure-complexity ProveSomeArithmetic.dfy --log-format csv --mutations 10
$ dafny-reportgenerator summarize-csv-results --max-resource-cv-pct 20 --max-resource-count 200000 some-file.csv
$ dafny measure-complexity ProveSomeArithmetic.dfy --mutations 10 --max-resource-deviation 20
```

The recommended metric is the coefficient of variation (standard deviation / mean) of resource counts across seeds, kept "under 20%, perhaps even as low as 5%". With `--mutations >= 2` the upcoming release also lists "the assertion batches that verified with some mutations but not with others". The AWS team ran exactly this in CI and blocked merges on it.

Then repair, which is mostly *hiding*: `opaque`, labels, `assert … by`, smaller lemmas, `{:isolate_assertions}`, avoiding quantifiers, `--disable-nonlinear-arithmetic`, separating `int` from `bv` reasoning ("Dafny is unable to prove this variant at all" for an int/bitvector round trip in the guide). The AWS team's string module grew from 800 lines (300 proof) to 1,200 lines (1,100 proof) and its resource count dropped "by two orders of magnitude on the brittle parts". Proof text more than tripled to make it *stable*.

`-mimicVerificationOf:3.3` (legacy CLI) existed so old proofs could be replayed with old encodings during migrations, which says something about how encoding changes break proofs.

### Trade-offs

| For SMT-first automation | Against |
| --- | --- |
| Most simple obligations (bounds, arithmetic, case splits) need no proof text; Cedar's Dafny authorizer lemmas could be stated with empty bodies | Proof success is a property of (formula, Z3 version, seed), not of the program; it changes under irrelevant edits |
| IronFleet reports a 3.6:1 proof-to-code ratio at the implementation layer; AWS authorization 5:1 overall (vs ~20:1 cited for seL4) | The fix for instability is more, finer-grained proof text, eroding the automation advantage |
| Instant IDE feedback (1–10 s per method in IronFleet's report) | Whole-project verification is hours serially; no persistent CLI cache (see [tooling](tooling.md#5-verification-caching-and-ci)) |

---

## 10. Counterexamples, dependency analysis and tests

### Counterexamples

`--extract-counterexample` turns Z3's model into assumptions you can paste back; the manual says to treat them as hints, since they may not violate the assertion. The upcoming release fixes several counterexample bugs (locale-dependent model parsing; server reporting; hanging after a parse error).

### Proof dependencies: vacuity and redundancy

Z3's unsat cores tell Dafny which facts a proof used. `--warn-contradictory-assumptions` flags assertions proved *only because the assumptions contradict each other* (a vacuous proof); `--warn-redundant-assumptions` flags `requires`/`assume` that no proof needed; `--verification-coverage-report` renders used/unused/partly-used source as HTML (§13.7.5). This is the closest thing Dafny has to detecting a spec that is trivially satisfiable, and it is opt-in.

### Test generation and dead code

`dafny generate-tests Block|Path|InlinedBlock` uses the verifier to find inputs reaching each basic block and emits `{:test}` methods with `expect` checks of postconditions; `dafny find-dead-code` reports blocks no input can reach. Both are marked "under development and not yet fully functional". **(real, §13.6.1.13)**

```dafny
module UnitTests {
  import M
  method {:test} Test0() {
    var r0 := M.Max(7719, 7720);
    expect r0 == if 7719 > 7720 then 7719 else 7720;
  }
}
```

### `expect`: assumptions checked at run time

`expect P` is `assume P` to the verifier and a run-time check (halting on failure) in compiled code. The manual's main use is wrapping unverified externs; `--test-assumptions` (experimental) inserts run-time checks for compilable assumptions automatically. **(real, §8.19)**

```dafny
method {:extern} Random(n: nat) returns (r: nat)

method Random'(n: nat) returns (r: nat)
  ensures r < n
{
  r := Random(n);
  expect r < n;
}
```

---

## 11. Auditing: how a project knows what is proved

Dafny has several ways to leave a hole; all compile except `assume` without `{:axiom}`.

| Hole | Effect | Compiler | `dafny audit` |
| --- | --- | --- | --- |
| `assume P` | `P` taken as true | Refuses unless `{:axiom}`; warns otherwise | Reported |
| `{:axiom}` on lemma/function/method | Body not checked against `ensures` (well-formedness still checked) | Accepted | Reported |
| Body-less lemma / function / method with `ensures` | Postcondition assumed | Refuses without `{:axiom}`/`{:extern}` | Reported |
| `{:verify false}` | Nothing checked, not even well-formedness | Accepted | Reported |
| `{:extern}` with `requires`/`ensures` | Contract assumed of foreign code | Accepted | Reported |
| Body-less loop or `forall` statement | Invariant / conclusion assumed | Refuses | Reported |
| `decreases *` | Termination not proved | Accepted | Reported |
| `--allow-axioms`, `--relax-definite-assignment`, `/noCheating:0` | Project-wide relaxations | | Not a declaration |
| `{:only}`, `--filter-symbol`, unlisted included files | Other code simply not verified this run | | Not reported |

`dafny audit` (§13.6.1.8, "under development") prints these as warnings or as a text/HTML/Markdown/IETF report and can `--compare-report` against a checked-in one to fail CI on new assumptions. It does not report what was not verified because it wasn't on the command line: "by default, only those files listed on the command-line are verified", and "a verification failure in one file (which is not on the command-line and thus not checked) may hide a verification failure in a file that is being checked" (§13.3). `--verify-included-files` or a `dfyconfig.toml` covering everything is required for a full check, and `.doo` library files record that their contents were verified and with which options (Dafny 4.1+).

LLM benchmarks had to build their own auditors: DafnyBench rejects outputs containing `assume false` or `{:verify false}` (its Appendix E shows both from real model outputs); the vericoding benchmark (2025) also blocks spec edits such as `ensures true` and anticipated comment tricks. Its manual inspection found "Dafny exhibited no issues (except for redundant lemmas)" once those checks ran.

---

## 12. Verification time at scale

| Project | Size | Verification time (as reported) |
| --- | --- | --- |
| IronFleet (2015) | 1,400 spec + 5,114 impl + 39,253 proof SLOC | 395 min summed over components; ~6 h serial build; devs "rarely" wait > 6–8 min with cloud parallelism |
| VeriBetrKV (2020/2022) | 44K lines code+proof (~24K implementation layer) | Linear-type version 30% shorter verification time overall than dynamic frames |
| AWS AuthV2 (2025) | 11,570 spec+proof, 1,557 library axioms, 2,751 implementation (Dafny) → 3,303 Java | 30 min wall-clock reduced to under 10 min with "massively parallel" cloud infrastructure |
| Cedar Dafny model (2023) | ~3,200 lines | 115.12 s average vs 61.79 s for the Lean port (5-run average, SRC abstract) |

---

## 13. Agents writing Dafny proofs

Dafny is, by published numbers, the easiest verification target for LLMs today.

| Study | Task | Result |
| --- | --- | --- |
| Clover (2023) | Consistency of code, docstring and Dafny annotations, 60–66 textbook programs | Accepts up to 87% of correct examples, rejects 100% of adversarial incorrect ones; found 6 wrong programs in MBPP-DFY-50 |
| DafnyBench (June 2024) | Fill in hints (invariants, asserts, decreases) for 782 programs, ~53K lines | Claude 3 Opus 67.8%, GPT-4o 59.3%; "no LLM" baseline 26.9% (programs that verify without hints); first-try ~54%, plateau ~65% by 5 retries |
| Vericoding (Sept 2025) | Write code+proofs from formal specs: 3,029 Dafny, 2,334 Verus, 7,141 Lean tasks | Model union: Dafny 82.2%, Verus 44.2%, Lean 26.8%; DafnyBench rerun: 89% Opus-4.1, 96% union |
| DafnyPro (Jan 2026) | DafnyBench | 86%; fine-tuned 7B/14B Qwen 68%/70% |
| AxDafny (June 2026) | DafnyBench; new LiveCodeBench-Pro-Dafny (250 competitive-programming problems) | 725/782 = 92.7% on DafnyBench; 56.4% vs 11.6% direct generation on LCB-Pro-Dafny, 28.0% on its hard split |
| DafnyComp (2025) | Compositional specifications | Best model 7% at Pass@8 (from search summary; not read in full) |

Why Dafny does well, per the vericoding authors: "Dafny's uniform mathematical types" versus Verus's split between ghost and machine types and overflow obligations, plus more training data; for Lean, that LLMs are trained mostly on math and get proof-state feedback only once per attempt. Two cautions matter for a designer. First, these are *small* programs; the brittleness that dominated IronFleet and AuthV2 does not show up at this scale. Second, the success criterion is "Z3 accepted it and no banned construct appears", so benchmark authors had to write auditors (§11); a language that makes holes syntactically impossible in "verified" code would not need them.

---

## What a new language could take (options)

- **Contracts in the signature, bodies opaque to callers by default for methods.** Modular verification and early cutoff fall out: callers depend on the contract only.
- **Function-by-method.** A pure spec and an efficient imperative body proved equal, with only the body compiled. Cost: two definitions per function.
- **Ghost inference with a clear erasure rule.** Specs get infinite sets, unbounded quantifiers and coinduction for free. Cost: ghost-leak errors users must learn.
- **Source-level trigger selection with warnings for no-trigger and matching loops.** Cost: a trigger language users must eventually learn.
- **Resource counts, seed mutation and coefficient-of-variation gates in CI** as first-class tooling, not research scripts. Cost: N× verification time in CI.
- **Hiding as a language feature** (`opaque`, `hide *`, `assert … by`, opaque blocks, `provides`-only exports). Cost: proofs that need `reveal` lines.
- **An audit command and a recorded "verified with these options" artefact (`.doo`).** Cost: one more build artefact.
- **Generating prelude axioms from proved models** (Dafny's `{:extract_boogie}`), shrinking the hand-written axiom base.

## What to leave (options)

- **"Verified" meaning "the SMT solver said unsat" with no certificate.** An option is to record each SMT discharge as a named assumption (Lean's model, [Lean verification](../lean4/verification.md#kernel-trust)) or reconstruct proofs; Dafny shows the cost of not doing so is a long tail of soundness fixes no user can detect.
- **One query per method by default.** It is fast until it isn't; per-obligation queries with caching change the failure mode from "the whole method timed out" to "this assertion".
- **Z3-specific encodings.** Mariposa found Dafny's queries unusable by cvc5, which locks the project to one solver's heuristics and regressions.
- **Assumption holes that compile** (`{:axiom}`, `{:verify false}`, extern contracts) without the verdict carrying them.

## Questions it raises

- If SMT discharge stays (design §9.2), what is the stability contract? Dafny shows that without one, teams spend weeks on proofs broken by solver upgrades. Options: pin solver versions per project, gate on resource variance, or reconstruct proofs into a kernel so a solver upgrade cannot invalidate a proved law.
- Are triggers part of a law's declaration (as `grind` patterns in Lean) or inferred (as in Dafny)? Dafny infers and warns; users still annotate when inference fails.
- Agents do best on Dafny, by a wide margin. Is that the surface (imperative + contracts, uniform math types) or the automation (SMT hides most steps)? If the latter, a kernel-based design with strong automation (Lean `grind`, [Lean verification](../lean4/verification.md#grind-an-smt-style-tactic-that-emits-kernel-proofs)) might close the gap; vericoding's 27% for Lean suggests it has not yet.

## Sources

- Dafny repository `dafny-lang/dafny`, shallow clone at commit `44eac13` (2026-12-21 UTC): Reference Manual `docs/DafnyRef/{Specifications,Statements,Expressions,Types,Topics,Attributes,Modules,Refinement,UserGuide}.md` read in full or in the sections cited; `.expect` files beside them (real outputs); `docs/VerificationOptimization/VerificationOptimization.md` (in full); `docs/Compilation/Boogie.md`; `RELEASE_NOTES.md` (4.0–4.11); `docs/dev/news/*` (unreleased changes, all read); `Source/DafnyCore/DafnyPrelude.bpl` (size), `Source/DafnyCore/Prelude/{README.md,Sequences.dfy}`; `Source/DafnyCore/DafnyOptions.cs` (default Z3 4.16.0), `Source/Directory.Packages.props` (Boogie 3.5.8); `Source/IntegrationTests/TestFiles/**/*.expect` (error tallies, our count).
- GitHub issue search on `dafny-lang/dafny`, label `logic` and `misc: brittleness`, 2026-12-20 (via `gh api`).
- Leino, "Dafny: An Automatic Program Verifier for Functional Correctness", LPAR-16, 2010: https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/krml203.pdf (heap and function encoding, frame axioms, `ContextHeight`; Schorr–Waite "less than 5 seconds").
- Leino, Pit-Claudel, "Trigger Selection Strategies to Stabilize Program Verifiers", CAV 2016: https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/krml253.pdf
- Zhou, Bosamiya, Takashima, Li, Heule, Parno, "Mariposa: Measuring SMT Instability in Automated Program Verification", FMCAD 2023: https://repositum.tuwien.at/handle/20.500.12708/188825 (text read in full through results).
- Hawblitzel et al., "Ironclad Apps", OSDI 2014: https://www.usenix.org/conference/osdi14/technical-sessions/presentation/hawblitzel (§6.3, §7).
- Hawblitzel et al., "IronFleet: Proving Practical Distributed Systems Correct", SOSP 2015: https://www.microsoft.com/en-us/research/wp-content/uploads/2015/10/ironfleet.pdf (§2–4, §6, §7, Figure 12).
- Chakarov et al., "Formally Verified Cloud-Scale Authorization", ICSE 2025: https://cdn.amazon.science/bb/40/22ac44f84f6d8eb625ac9666a00f/formally-verified-cloud-scale-authorization.pdf (§I–V, brittleness and CI).
- Shah, "A Lean Formalization of Cedar", POPL 2024 SRC abstract: https://bhaktishh.github.io/papers/popl-24-src-abs.pdf
- Sun, Sheng, Padon, Barrett, "Clover: Closed-Loop Verifiable Code Generation", 2023: https://arxiv.org/abs/2310.17807
- Loughridge et al., "DafnyBench", 2024: https://arxiv.org/abs/2406.08467
- Bursuc et al., "A benchmark for vericoding", 2025: https://arxiv.org/abs/2509.22908 (§3–4, Table 3).
- Breen et al., "AxDafny: Agentic Verified Code Generation in Dafny", 2026: https://arxiv.org/abs/2606.32007 (abstract and §1).
- DafnyPro (arXiv 2601.05385) and DafnyComp (arXiv 2509.23061): numbers from search summaries and the DafnyComp abstract; not read in full.
