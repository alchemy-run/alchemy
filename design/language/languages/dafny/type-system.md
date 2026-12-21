# Dafny: type system

Dafny's types split cleanly in two: *value types* (unbounded `int`, `real`, `bool`, `char`, bitvectors, datatypes, codatatypes, tuples, functions, and the mathematical collections `seq`, `set`, `multiset`, `map` and their infinite versions) that have no identity and are compared structurally, and *reference types* (classes, traits, arrays, iterators) that live in a heap and are compared by identity. Refinement is done by *subset types* and *newtypes* whose predicates the verifier, not the type checker, proves; there are no dependent types proper (a type cannot mention a value except through such a predicate, and there is no type of types). Generics carry *type characteristics* such as `(==)` "has run-time equality", `(0)` "has a default value" and `(!new)` "contains no references". Back to [overview](overview.md); contracts and proofs are on [verification](verification.md); heap reasoning on [memory](memory.md).

Snippets are **(real)** when copied or lightly abridged from the Dafny Reference Manual (`docs/DafnyRef/Types.md`, commit `44eac13`, 2026-12-21) unless another source is named, **(sketch)** when written for this page.

---

## 1. Values versus references

"A Dafny type is a (possibly-empty) set of values or heap data-structures ... classified as mutable reference types or immutable value types" (§5). The distinction drives everything: only references appear in `reads`/`modifies` frames, only references are affected by `old(...)`, and only value types may be used as `(!new)` type arguments.

| Kind | Types | Equality | In frames? |
| --- | --- | --- | --- |
| Value | `bool`, `char`, `int`, `nat`, `real`, `ORDINAL`, `bvN`, `fp32`/`fp64` (master only), tuples, `datatype`, `codatatype`, `seq`, `set`, `iset`, `multiset`, `map`, `imap`, arrows | Structural (where compilable) | No |
| Reference | `class C` / `C?`, `trait T` / `T?`, `object` / `object?`, `array<T>`, `arrayN<T>`, `iterator` | Identity | Yes |

Every reference type comes in two flavours: `C?` includes `null`, `C` does not. `C` is literally a subset type of `C?`: `type C = c: C? | c != null` (§5.6.3.2). Non-null-by-default (since Dafny 2.0) means most null-checks are type errors rather than verification failures.

## 2. Numbers and text

`int` is unbounded and `real` is exact rational, in specs and in compiled code. Machine integers are *newtypes* the compiler can map to native types. **(real, §5.7)**

```dafny
newtype int32 = x | -0x8000_0000 <= x < 0x8000_0000

var mid := (lo + hi) / 2;          // error for int32: lo + hi may overflow
var mid := lo + (hi - lo) / 2;     // fine for int32 and int
```

The overflow check is a verification obligation ("result of operation could not be proved to satisfy newtype constraint for 'byte'", real error from `UserGuide.8.expect`). `{:nativeType "byte" | "int" | "long" | "number" | ...}` picks or forbids a native representation; JavaScript supports only `"number"` (53-bit), so every other bounded type is a big-number object there (see [runtime](runtime.md#4-the-javascript-backend)).

| Type | Spec meaning | Compiled (C#/Java/JS) |
| --- | --- | --- |
| `int`, `nat` | Mathematical integers | `BigInteger` / `BigInteger` / `bignumber.js` |
| newtype with a bounded range | Subset of `int`, distinct type | Native `sbyte`…`long` if it fits; otherwise big integer |
| `real` | Exact rationals | `BigRational` |
| `bvN` | N-bit unsigned, modular arithmetic | Native up to 64 (C#/Java); big number + `mod 2^N` in JS |
| `fp32`, `fp64` | IEEE 754 with NaN/infinity well-formedness checks (master, unreleased) | C# only so far |
| `char` | Unicode scalar value with `--unicode-char` (default in Dafny 4), else UTF-16 code unit | Backend-specific |
| `string` | `seq<char>` | Backend sequence type |

### Floating point arrived late, with obligations

The unreleased `fp32`/`fp64` types make the IEEE hazards proof obligations: arithmetic and `<` require operands that are not NaN; `==` in compiled code requires non-NaN and same-signed zeros; ghost `==` is bitwise (so `NaN == NaN` in specs); `fp64.Equal`, `fp64.Add` etc. give raw IEEE behaviour; approximate literals need a `~` prefix. **(real, §5.2.3)**

```dafny
method FloatingPointArithmetic() {
  var a: fp64 := ~0.1;
  var b: fp64 := ~0.2;
  var c: fp64 := ~0.3;
  assert a + b != c;  // 0.1 + 0.2 != 0.3 due to rounding
}
```

The manual admits a limitation: converting a variable (not a literal) to `fp64` "may cause verification timeouts due to Z3's difficulty combining quantifiers and floats". This is directly relevant to design open question 10 (floats in verified code).

### Text

`string` is a synonym for `seq<char>`, and `<`/`<=` on strings mean *prefix*, not alphabetical order (§5.5.3.5). `--unicode-char:false` (UTF-16 code units, surrogates allowed) still exists for compatibility, and verified libraries record which mode they were built with.

## 3. Algebraic datatypes

`datatype` declares an inductive type; each constructor gets a discriminator `C?` and named destructors; `d.(f := v)` is functional update; `<` on a datatype is structural inclusion, used for termination. **(real, §5.14.1)**

```dafny
datatype List<T> = Nil | Cons(head: T, tail: List<T>)

method m() {
  assert Cons(5, Nil).Cons? && Cons(5, Nil).head == 5;
  assert Cons(4, Nil).(tail := Cons(3, Nil)) == Cons(4, Cons(3, Nil));
}
```

Destructors are partial: `Cons(5, Nil).tail.head` is not well-formed, an obligation rather than a run-time exception. Datatypes may have members (functions, methods, constants), which is how failure-compatible types like `Result` get `IsFailure()` ([effects](effects.md#2-errors-failure-compatible-types-and-the-elephant-operator)).

`codatatype` declares possibly infinite values; constructor arguments are lazy, co-recursive calls are allowed in productive positions, and equality is a built-in greatest predicate with prefix equality `==#[k]` (§5.14.2–3). **(real)**

```dafny
codatatype Stream<T> = SNil | SCons(head: T, tail: Stream)
function Up(n: int): Stream<int> { SCons(n, Up(n+1)) }
```

Constructors may have `ghost` parameters (erased at run time; such a type then lacks run-time equality), and tuples may have ghost components: `const pair: (int, ghost int) := (1, ghost 2)`.

## 4. Unions and literals: absent

There are no untagged unions, no literal types, no intersection types and no structural records. A "union" is a `datatype`; "the type of exactly 3" is a subset type `x: int | x == 3`. Datatypes cannot extend traits (footnote: "Traits are new to Dafny and are likely to evolve"), so a closed sum and an open interface are two unrelated mechanisms. A design wanting TypeScript-style literal and union types gets nothing from Dafny here except the observation that refinement predicates can *simulate* literal types at the cost of proof obligations.

## 5. Subset types: the refinement types

A *subset type* is a base type plus a predicate; assigning into it is a verification obligation, and assigning out is free. **(real, §5.6.3)**

```dafny
type Pos = i: int | i > 0 witness 1
type Empty = n: nat | n < 0 witness *
type Big = n: nat | n > 1000 ghost witness 10000
type NonEmptySeq = x: seq<int> | |x| > 0 witness [0]
```

`nat` is just `type nat = n: int | 0 <= n`. The *witness* clause proves the type is inhabited (needed because every variable must hold a value); `ghost witness` proves it only for the verifier, so compiled code cannot auto-initialize; `witness *` declares a possibly empty type. Getting the witness wrong is an error, not an unsoundness:

```
Error: cannot find witness that shows type is inhabited (only tried 0); try giving a hint through a 'witness' or 'ghost witness' clause, or use 'witness *' to treat as a possibly empty type
```

The function arrows are themselves a chain of subset types: `A ~> B` (may read the heap, may be partial) ⊇ `A --> B` (heap-independent, may be partial) ⊇ `A -> B` (total). **(real, §5.6.3.3, "not legal Dafny syntax" as the manual notes)**

```dafny
type -A --> +B = f: A ~> B | forall a :: f.reads(a) == {}
type -A -> +B = f: A --> B | forall a :: f.requires(a)
```

Every function value carries `f.requires(x)` and `f.reads(x)` as first-class ghost functions, which is how higher-order code is specified ([effects](effects.md#3-functions-as-values-requires-and-reads)).

### What subset types cover, and what they do not

| Dependent-type idiom | Dafny equivalent | Gap |
| --- | --- | --- |
| `{x : Nat // x > 0}` (refinement) | `type Pos = x: int | x > 0` | None for first-order predicates |
| `Vec A n` (length-indexed) | `v: seq<A>` with `requires |v| == n`, or a subset type with a free `n` only via a function returning a type: not possible | Types cannot take value parameters; `type Vec<A>(n)` does not exist |
| Σ-type `(n : Nat) × Fin n` | `datatype P = P(n: nat, i: nat)` + invariant predicate | The invariant is not part of the type unless wrapped in a subset type over the whole datatype |
| Type-level computation | None | No type families, no type of types ("Dafny does not include types themselves as values") |
| Proofs as values | Lemmas are ghost methods; no proof terms | Cannot store or pass a proof; only call a lemma |

So subset types cover the *refinement* half of dependent types (predicates over values of a fixed base type) and nothing of the *indexing* half. Subset-type checks are dynamic-proof obligations, not type-checking: the error appears from the verifier ("value does not satisfy the subset constraints of 'nat'", 106 occurrences in the test corpus), and run-time type tests on subset types (`x is Pos`) are not supported by any backend (Features table: "Type test expressions on subset types" supported only by the `.doo` library backend).

## 6. Newtypes

A *newtype* is a subset of `int`, `real` (or, recently, other base types) that is a distinct type: no implicit conversion, `as` conversions with an obligation, and its own operations, each checked to stay in range. **(real, §5.7)**

```dafny
newtype int8 = x: int | -128 <= x < 128
// -128 <= c < 128 is ill-formed for c: int8 (128 is not an int8); write
// -128 <= c as int < 128
```

The `int8`-vs-literal trap above is a real usability cost: comparisons are typed in the newtype, so bounds outside it cannot be written without a conversion. Since a newtype is distinct, "a compiler for Dafny is free to specialize the run-time representation", which is how bounded arithmetic becomes native. The upcoming release fixes a case where "false" was provable because sequence/map/multiset updates were not checked against a newtype's constraint (`docs/dev/news/6368.fix`).

## 7. Collections as mathematical values

`seq`, `set`, `multiset`, `map` (and `iset`, `imap`) are immutable values with built-in operators the verifier understands natively (§5.5).

```dafny
var s := [3, 1, 4];         // seq<int>
var t := s[1 := 9];         // [3, 9, 4]; s is unchanged
var u := s[1..] + [5];      // slicing and concatenation
var m := map[1 := "a"];     // map<int,string>
var n := m[2 := "b"];
assert multiset(s) == multiset([1, 3, 4]);   // permutation reasoning
```
**(sketch)**

`set<T>` and `map<T,_>` can be used in compiled code only when `T` supports equality. `iset`/`imap` (possibly infinite) are fine in specs and cannot be iterated. Some map facts are deliberately not automatic: proving `v in m[k := v].Values` needs an intermediate `assert k in mm.Keys` (§5.5.4, real example with `Types.25.expect`), "to avoid causing circular reasoning chains or providing too much information". There is no ordered map, no hash-consing, and sets are unordered: `var x :| x in s` picks an arbitrary element (deterministic only under `--enforce-determinism`, which forbids such choices in compiled code).

## 8. Classes, traits and arrays

Classes have mutable fields (`var`), immutable fields (`const`), constructors, methods and functions. Traits are abstract supertypes that classes (not datatypes) extend; overriding members must refine the trait's contract (§5.9.2). `object` is the implicit supertrait of every class, used mostly as the element type of ghost `Repr: set<object>` frames. Arrays are reference types of fixed length with `a.Length`, and `a[..]` converts to a `seq`. **(real, §5.9.3)**

```dafny
trait Shape extends object
{
  function Width(): real
    reads this
    decreases 1
  method Move(dx: real, dy: real)
    modifies this
  method MoveH(dx: real)
    modifies this
  {
    Move(dx, 0.0);
  }
}
```

There is no method overloading, inheritance of a method is limited to a single override chain ("does not permit mixins"), and two traits that use the same member name for different things cannot both be extended. Since 4.11 classes can redeclare inherited trait methods.

## 9. Generics and type characteristics

Type parameters are unconstrained by default; *type characteristics* restrict them (§5.3.1).

| Suffix | Means | Why it exists |
| --- | --- | --- |
| `T(==)` | Supports equality in compiled code | All types have equality in ghost code; functions, codatatypes and ghost-carrying datatypes do not at run time |
| `T(0)` | Auto-initializable: compiler can produce a default value | Uninitialized variables and arrays must hold *some* value of their type |
| `T(00)` | Nonempty (ghost-initializable) | For ghost variables |
| `T(!new)` | No references, recursively | Quantifiers over `T` must not depend on what is allocated |

```dafny
datatype Result<T> = Failure(error: string) | Success(v: T)
datatype ResultN<T(!new)> = Failure(error: string) | Success(v: T)
class C {}
method m() {
  var x4: ResultN<C>; // error
}
```

```
text.dfy(10,10): Error: type parameter (T) passed to type ResultN must contain no references (got C)
```
**(real, §5.3.1.4 and `Types.9.expect`)**

`(!new)` is unusual and worth noting for a designer: the logic tracks *allocation state*, so a quantifier `forall x: X :: ...` over a type that may contain references changes meaning when the program allocates. Dafny rejects such "open-ended" quantifiers in predicates unless the type is `(!new)`, the range is bounded by a parameter (`x in S`), or an `older` parameter annotation vouches for it (§6.4.6). This is the cost of having a heap in the logic.

Variance is declared (`+T`, `-T`, `*T`, `!T`), with a cardinality-preservation rule: `type T<X> = X -> bool` is rejected unless `X` is marked `-` or `!`, because a type with more values than its parameter could break the logic's set-theoretic model (§5.3.2). There are no higher-kinded types ("Type constructors are not first-class entities in Dafny"), no type classes and no implicit arguments; polymorphism is parametric plus traits.

## 10. Functions, predicates, methods, lemmas

| Declaration | Body | Effects | Callable from |
| --- | --- | --- | --- |
| `function` | Expression | None; may read heap only via `reads` | Expressions and statements |
| `predicate` | `function … : bool` | Same | Same |
| `ghost function` | Expression | None | Specs only |
| `twostate function` | Expression over old and current heap | None | Two-state contexts |
| `function … by method` | Spec expression + compiled method | Method may allocate locally | Compiled code calls the method |
| `method` | Statements | `modifies`, allocation, `print` | Statements only (not expressions) |
| `constructor` | Two-phase statements | Initializes `this` | `new C(...)` |
| `lemma` | Statements (proof) | None; may not allocate | Statements and expressions |
| `least`/`greatest predicate`/`lemma` | Fixpoint definitions | None | Specs |

The function/method split is the language's effect system in miniature ([effects](effects.md#1-functions-versus-methods-the-only-effect-split)). Functions are deterministic and terminating by construction; methods are neither required to be deterministic (`:|`, `*`) nor (with `decreases *`) to terminate.

## 11. Type inference

Inference is "best effort" across a whole method body, with explicit annotations required on signatures, fields and datatype constructors (§12.2). It looks past an initial `var u := null` to find `Cell?` from later assignments, but gives up on member lookups before the receiver type is known:

```
Error: type of the receiver is not fully determined at this program point
```

A rewritten resolver ("type-system refresh", `--type-system-refresh`) has been in progress since 2023 and is used in several manual examples; the two resolvers still coexist.

## 12. Ownership and linearity in the types: none

Mainline Dafny has no ownership, linear, affine or uniqueness types. Aliasing is handled by *specification*: `modifies`/`reads` frames over sets of objects, proved by the SMT solver ([memory](memory.md#5-aliasing-sharing-and-mutation)). A research fork, Linear Dafny (Li et al., OOPSLA 2022), added `linear` and `shared` modes on variables and fields; it was not merged (the mainline grammar has no `linear` keyword at `44eac13`), and its authors' later work went into Verus for Rust ([memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

## 13. Soundness and known holes

The type system has no stand-alone soundness proof; Dafny's soundness argument is the translation to Boogie plus a hand-written (now partly proved) axiomatization ([verification §8](verification.md#8-the-pipeline-and-the-trusted-base)). Type-related soundness fixes in the last two years include newtype constraints on collection updates, definite assignment after `new;`, and `alloc` axioms for heap-reading functions. Design-level holes are opt-in: `--relax-definite-assignment` lets compiled variables hold *arbitrary* values of auto-init types, and the manual warns that auto-initialization "is nondeterministic" ("a variable may be auto-initialized to different values in different runs"), which `--enforce-determinism` forbids.

## Scorecard against the new language's goals

| Goal | Dafny |
| --- | --- |
| Dependent types | No. Refinement predicates only; no value-indexed types, no type of types |
| Refinement types discharged by SMT | Yes: subset types and newtypes, the strongest part of the design |
| Literal / union / intersection types | No |
| Exact numeric types | Yes: unbounded `int`, exact `real`, distinct newtypes, bitvectors; floats only on master |
| Immutable values with no identity | Yes for value types; references are a separate world |
| Text as Unicode scalar values | Yes with `--unicode-char` (default) |

## What a new language could take (options)

- **Subset types with witnesses**: `type Pos = x: int | x > 0 witness 1` is a readable refinement-type surface, with emptiness made explicit.
- **Newtypes as the route to machine integers**: unbounded `int` in specs, bounded newtypes in code with overflow as an obligation and native representation chosen by range.
- **A three-level arrow hierarchy** (`->` total, `-->` partial, `~>` effectful-read) with `f.requires`/`f.reads` as first-class ghost functions.
- **Type characteristics** (`(==)`, `(0)`, `(!new)`) as lightweight constraints instead of type classes. Cost: one-off sigils with a learning curve.

## What to leave (options)

- **Two kinds of "type" with different checking regimes**: subset-type membership is a proof obligation at use, not a property the type checker knows, so run-time `is` tests on subset types are unsupported.
- **A heap in the logic** forcing `(!new)` and `older` to keep quantifiers meaningful.
- **No literal or union types**, if the target is TypeScript-shaped data.

## Sources

- Dafny Reference Manual, repo `docs/DafnyRef/Types.md` (§5 and §6 read in full), `Topics.md` §12.1–12.3, §12.6–12.7, `Specifications.md` §7.1, `Features.md` (backend support table), `UserGuide.md` §13.7.2.5; `.expect` files `Types.9`, `Types.25`, `UserGuide.8`; repo commit `44eac13` (2026-12-21).
- `docs/dev/news/6368.fix`, `definite-assignment-after-new.fix` (unreleased soundness fixes); `RELEASE_NOTES.md` 4.0–4.11.
- `Source/DafnyCore/Dafny.atg` (grammar; checked for absence of `linear`/`shared`).
- Li et al., "Linear Types for Large-Scale Systems Verification", OOPSLA 2022: https://homes.cs.washington.edu/~jlli/papers/oopsla2022.pdf
- Integration-test `.expect` tallies (our count over `Source/IntegrationTests/TestFiles`).
