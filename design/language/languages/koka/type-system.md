# Koka: type system

Koka's types are ML types with two additions that run through everything: every function type carries an **effect row** ([effects](effects.md#2-effect-rows-and-row-polymorphism)), and polymorphism is **higher-rank** and impredicative (a `forall` may appear inside an argument type), inferred in the Hindley–Milner style where possible and guided by annotations where not. Data is algebraic data types and nominal structs; small non-recursive types are unboxed `value` types. There are no type classes: overloading is done by **qualified names** that the compiler disambiguates by type, plus **implicit parameters** resolved by name at each call site. There are no dependent types, no refinements, no GADTs, no literal or union types, and no ownership in the types: uniqueness is a run-time property ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)). Back to [overview](overview.md).

Repository read at `d370c01` (2026-12-19, 3.3.0-dev); latest release v3.2.9. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

| | |
| --- | --- |
| Inference | Hindley–Milner + row unification + higher-rank impredicative polymorphism (HMF-style; annotations needed for rank-2) |
| Generalisation | Only of total expressions (replaces ML's value restriction) |
| Data | `type` (ADT), `struct`, `co type`, `div type`, `open type` + `extend type`, `lazy type`; `value`/`reference` modifiers |
| Overloading | Locally qualified names (`int/show`) disambiguated by type; implicit parameters `?show`; no type classes, no instances |
| Kinds | `V` value, `E` effect row, `X` effect label, `H` heap, `S` scope, `HX`/`HX1` handled effects, `P` predicate |
| Absent | Dependent types, refinements, GADTs, type families, literal types, untagged unions, structural records, linear/unique types |

---

## 1. Functions carry their effect

A function type has three parts: arguments, effect, result. Arguments are a tuple, not curried (MSFP 2014: "so that it is clear where effects occur"); a missing effect in an annotation means `total`. **(real, book "Effect Typing" and "Effect types")**

```koka
fun sqr    : (int) -> total int       // total: mathematical total function
fun divide : (int,int) -> exn int     // exn: may raise an exception (partial)
fun turing : (tape) -> div int        // div: may not terminate (diverge)
fun print  : (string) -> console ()   // console: may write to the console
fun rand   : () -> ndet int           // ndet: non-deterministic

fun square6( x : int ) : _e int       // wildcard: "some inferred effect"
  println("I did not want to write down the \"console\" effect")
  x*x
```

Single-letter type names (`a`, `e`, `h`) are implicitly quantified, so `map( xs : list<a>, f : a -> e b ) : e list<b>` needs no `forall`.

## 2. Values and data

### Algebraic data types and structs

**(real, book "Data Types"; stdlib `types.kk`)**

```koka
type color
  Red
  Green
  Blue

type list<a>
  Nil
  Cons{ head : a; tail : list<a> }

struct person
  age : int
  name : string
  realname : string = name          // field default

val brian = Person( 29, "Brian" )
val older = brian( age = brian.age + 1 )   // copy constructor with named arguments
```

Each named field generates an accessor (`brian.age` is `age(brian)`), and each type gets a copy function with optional parameters, which is how record update works ("there are no special rules for record updates but using plain function calls with optional and named parameters", book). `struct` is sugar for a one-constructor `type`. Types are nominal; there are no anonymous record types.

### Inductive, co-inductive, divergent

"For the purposes of equational reasoning and termination checking, a `type` declaration is limited to finite inductive types. There are two more declarations, namely `co type` and `div type` that allow for co-inductive types, and arbitrary recursive types respectively" (book). A type that occurs negatively in its own definition must be `div type`; the error for effects is shown on [effects](effects.md#15-effect-inference-and-its-error-messages). `div type` was spelled `rec type` before v3.1.3.

### Value and reference types

Non-recursive types of at most three words are passed by value; `value` forces it, `reference` forces heap allocation ([memory](memory.md#integers-floats-value-types)). **(real, stdlib `types.kk`)**

```koka
pub value struct tuple2<a,b>(fst:a,snd:b)
pub value type maybe<a>
  con Nothing
  con Just( value : a )
pub value type maybe2<a,b>     // "can be used instead of `:maybe<(a,b)>` to avoid boxing and heap allocating the tuple"
  con Nothing2
  con Just2( fst : a, snd : b )
```

### Extensible and lazy types

`open type` declares a type other modules may add constructors to with `extend type`; the stdlib uses it for `exception-info`, which `std/async` extends with `ExnSync`. Pattern matches on an open type need a catch-all. `lazy type` allows `lazy` constructors with bodies ([runtime](runtime.md#evaluation-strategy)). The book's "Matching" and "Extensible Data Types" sections are still "Todo".

### First-class constructor contexts

`ctx C(..., hole, ...)` builds a value of type `cctx<a,b>` (a structure of type `a` with one hole of type `b`), composed with `++` and filled with `++.`. Since v3.2.0 the hole is written `hole` (previously `_`). **(real, `samples/learn/contexts.kk`)**

```koka
// `(++)  : (cctx<a,b>, cctx<b,c>) -> cctx<a,c>`  // append
// `(++.) : (cctx<a,b>, b) -> a`                  // apply
fip fun map-td( xs : list<a>, ^f : a -> e b, acc : ctx<list<b>> ) : e list<b>
  match xs
    Cons(x,xx) -> xx.map-td( f, acc ++ ctx Cons(f(x), hole) )
    Nil        -> acc ++. Nil
```

## 3. Numbers and text

| Type | Representation | Notes |
| --- | --- | --- |
| `int` | Arbitrary precision; small values tagged inline, big values heap bignums | Default integer; overflow is impossible |
| `int8`, `uint8`, `int16` | Value types | "Provides no operations and used only for storage and interaction with external code" |
| `int32`, `int64` | Value types | Operations in `std/num/int32`, `std/num/int64` |
| `ssize_t`, `intptr_t` | Value types | FFI sizes; on JS `int32`/`int64` |
| `float64` | Value type, boxed in place except at extreme magnitudes | `std/num/float64`; also `std/num/ddouble` and `std/num/decimal` libraries |
| `float32` | Value type | Storage only |
| `char` | Unicode code point | |
| `string` | UTF-8; no constant-time indexing | `sslice` for slicing and matching |
| `bytes` | Immutable byte sequence | `bslice` views |
| `vector<a>` | Immutable boxed array | In-place updates only through `var`/`ref` |

Integer literals may use `_` separators and hex; floats have a hex form (spec "Literals"). Integer division is total, like Lean's: `/` and `%` are "Euclidean-0" division, where "for the case where `d==0` we have that ``D%0 == D`` and ``D/0 == 0``" (comment in `std/core/int.kk`), so `x / y` has effect `total`, not `exn`.

## 4. Inference

The engine is HM with row unification for effects and an impredicative, higher-rank extension (the book calls the system "a higher-rank impredicative polymorphic type- and effect system"; the OOPSLA 2022 paper says Koka uses HMF for rank-2 inference). Local types never need annotations; parameter and result annotations are recommended and sometimes required for overload resolution. **(real, book "Type Inference")**

> "For the `encode` function it is actually essential to give the type of the `s` parameter: since the `map` function is defined for both `:list` and `:string` types and the program is ambiguous without an annotation."

Higher-rank types are written with `forall` inside an argument and checked against annotations; `some<a>` introduces a type variable scoped over an annotation. Rank-2 types are how `run` erases a heap and how scoped handlers stop escape ([effects](effects.md#8-named-and-scoped-handlers-handler-instances)). **(real, `test/type/wrong/hr7.kk` and output)**

```koka
fun wrong() {
  (throw("hi") : some<a> list<a -> a> -> int)(throw("there") : some<c> list<(forall<d> d -> c) -> c>)
}
```

```
test/type/wrong/hr7@kk(4,47): type error: types do not match (due to an infinite type)
 context : @@@ d -> c) -> c>
 term : @@@ d -> c) -> c>
 inferred type: list<(forall<b> (b) -> _a) -> _a>
 expected type: list<(_a) -> _a>
 because : type cannot be instantiated to match the annotation
 hint : give a type to the function definition?
```

A plain HM mismatch. **(real, `test/type/wrong/hm1.kk.out`)**

```koka
val wrong = if (True) then 1 else True
```

```
test/type/wrong/hm1@kk(1,35): type error: True does not match the argument types
 context : True
 term : True
 inferred type: bool
 expected type: int
```

Two PLDI 2025 distinguished papers formalise parts of this engine: *Practical Type Inference with Levels* (Fan, Xu, Xie) and *Principal Type Inference under a Prefix* (Leijen, Ye), the latter "formaliz[ing] the static overloading resolution used in the Koka language" (news, 2025-07-17). I did not read either.

### Generalisation requires a total effect

Instead of ML's value restriction, a binding is generalised only if its effect is total; allocation, for example, blocks it ([effects](effects.md#generalisation-instead-of-a-value-restriction)). MSFP 2014 notes "it is still sound to allow more effects at generalization and let bindings. In particular, we can allow exn, div."

## 5. Kinds

Kinds are inferred and can be annotated with `::`. **(real, spec "Kinds" and stdlib)**

```koka
pub type ref :: (H,V) -> V           // a reference in heap H holding a value
pub type alloc :: H -> X             // an effect label indexed by a heap
scoped effect heap<s::S>             // an effect indexed by a scope
named effect ref<s::S,a::V> in heap<s>
```

`HX` is the kind of a user handler type `(E,V) -> V`; `HX1` the kind of a linear one. Kinds separate value types from effect rows, so a row variable can never be instantiated with `int`.

## 6. Overloading without type classes

### Qualified names

Any definition may carry a local qualifier (`int/show`, `list/map`); uses are written unqualified and resolved by the argument types. **(real, `samples/learn/qualifiers.kk`)**

```koka
fun int/foo(i)
  i.count-digits

fun string/foo(s)
  int/foo(s.parse-int.default(42))

fun example3()
  foo(11) + foo("hi there")       // resolved to int/foo and string/foo

fun example4b(x)
  int/foo(x) + foo("hi there")    // without more type information, we need to qualify explicitly

// In Koka, a program with fully qualified names has an _untyped dynamic semantics_,
// i.e. we can execute a program without knowing any types (including effect handlers).
```

That last comment is the design argument against type classes: once names are resolved, behaviour does not depend on types, whereas with type classes "the behavior depends on the type of sub-expression `[]`" (`show []`). An unresolvable name reports all candidates. **(real, `test/overload/wrong/overload1.kk.out`, issue 758)**

```koka
fun wrong(x)
  show(x)
```

```
test/overload/wrong/overload1@kk(3, 3): type error: identifier show cannot be resolved
 context : show(x)
 inferred type: (_10) -> _
 candidates : show/show
 show/show
 show/char/show
 tuple/unit/show
 bytes/show
 int/show
 bool/show
 show
 htag/show
 maybe/show
 @@@
 hint : qualify the name?
```

### Implicit parameters

A parameter written `?eq` is filled at each call site with whatever `eq` resolves to there, recursively. **(real, `samples/learn/implicits.kk`)**

```koka
fun list-eq( xs : list<a>, ys : list<a>, ?eq : (a,a) -> bool ) : bool
  match xs
    Cons(x,xx) -> match ys
      Cons(y,yy) | eq(x,y) -> list-eq(xx,yy)
      _ -> False
    Nil -> ys.is-nil

fun example2()
  list-eq( [1,2], [1,2] )               // ?eq resolved to int/eq

fun example3()
  list-eq( [], [], ?eq = int/eq )       // passed explicitly ("like a named instance")

fun tuple/eq( (x1,y1) : (a,b), (x2,y2) : (a,b), ?a/eq : (a,a) -> bool, ?b/eq : (b,b) -> bool ) : bool
  eq(x1,x2) && eq(y1,y2)

fun example8()
  eq(([1],"a"),([1],"a"))
  // `tuple/eq(_,_,?a/eq=list/eq(_,_,int/eq),?b/eq=default/compare/eq(_,_,string/compare))`
```

Rules (sample comments and Leijen and Whiting, *Syntactic Implicit Parameters with Static Overloading*, MSR-TR-2025-56 v5): resolution must be unique (v3.2.0 dropped the "shortest chain" rule); inner scopes win; names under the `default/` qualifier count as an outer scope so they lose ties; functions that themselves take implicits act as conversions (`default/compare/eq` builds `eq` from `compare`). There is no automatic generalisation over constraints: a function that calls `show` on a polymorphic argument must declare `?show` itself. The stdlib uses this everywhere: `pub fun show( xs : list<a>, ?show : a -> e string ) : e string`.

The resolution problem is undecidable in general; the test suite encodes a busy-beaver Turing machine in implicit resolution (`test/overload/busy-beaver.kk`). The paper: "general type checking undecidable where we can encode a Turing machine on the type level"; Koka bounds it: "the size of the types of implicit parameters must decrease within 4 recursive elaborations" (implicits TR §4).

### Phantom implicits

Some implicit parameters are solved by the compiler, not by name lookup: `?kk-file`, `?kk-line` (source locations for `assert`, `trace`) and `?hdiv : hdiv<h,a,e>` (forces `div` when reading a heap that may contain functions). "There is no more support for predicates and qualified types -- it is all just implicit parameters now" (v3.2.0 notes). **(real, stdlib `std/core/debug.kk`)**

```koka
pub fip fun assert( message : string, condition : bool, ?kk-file-line : string ) : ()   // Compiler removes assert calls in optimized builds
  if !condition then unsafe-abort(kk-file-line ++ ": assertion failed: " ++ message)
```

## 7. Calls: named, optional, dot, trailing lambdas

**(real, book "Optional and Named Parameters")**

```koka
fun sublist( xs : list<a>, start : int, len : int = xs.length ) : list<a>   // len : ? int
  ...

fun world2()
  "hi there".replace-all( repl="world", pattern="there" )
```

`x.f(y)` is `f(x,y)`; `x.f.(42)` is `(x.f)(42)` (v3.1.3); a trailing `fn` or `{...}` block is the last argument; `with` captures the rest of a block; `_` in an argument eta-expands (`[1].map(1 + _)`, v3.2.0). Optional parameters are passed internally as `@optional<a>` (`@OptArg`/`@NoOptArg`), a value type.

## 8. Divergence in the types

Recursion adds `div` unless the termination checker sees a structurally decreasing argument. The book's own example: "the type inference engine is currently not powerful enough to prove that this recursive function always terminates". **(real, book "Local Mutable Variables")**

```koka
fun fib(n : int) : div int
  if n <= 0   then 0
  elif n == 1 then 1
  else fib(n - 1) + fib(n - 2)
```

The checker handles "only termination of inductively defined single recursive functions"; "for mutual recursion, we assume it is divergent for now" (`src/Core/Divergent.hs`). `std/core/undiv` provides `pretend-decreasing` and `pretend-no-div` to override it ("Use with care to not accidentally allow actual divergence"). MSFP 2014 proves the guarantee for programs without those: "If Γ ⊢ e : τ | ε where div ∉ ε then e ↦→→ a" (Theorem 4). Divergence also arises from heaps holding functions (`hdiv`) and from effects occurring negatively in their own operations (rejected unless `div effect`).

## 9. Unions and literals

None. Sums are tagged and nominal (`type`); there are no untagged unions, no singleton or literal types (`"GET"` is a `string`), no polymorphic variants, and no structural records. Enumerations (`type color { Red; Green; Blue }`) compile to tags. The closest thing to an open union is `open type` + `extend type`.

## 10. Dependent and refinement types

Absent. Types do not depend on values; there are no indexed families, no GADTs (the First-order Laziness paper lists "No GADTs" as a limitation of lazy constructors), no type-level functions or type families, no refinements, and no proof terms. What Koka has instead:

- Phantom type parameters used as indices (`config<s,a,c>` in the busy-beaver test; `ref<h,a>`; `cctx<a,b>`).
- Rank-2 quantification for encapsulation (`run`, scoped effects).
- Effect rows as a precise but non-dependent specification of behaviour.

## 11. Ownership and linearity in the types

None in the types. Borrowing (`^x`) is a parameter annotation outside the type ("Borrow information is not part of a type", FP² §5), `fip`/`fbip` are function modifiers checked syntactically, and `linear effect` restricts how an effect's operations may be handled ([effects](effects.md#operation-kinds-and-what-each-costs)). Uniqueness is decided at run time by reference counts ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

## 12. Soundness and known holes

The core calculi are proved sound on paper: MSFP 2014 (Theorems 1–4 for the effect system with `run`), POPL 2017 (handlers), Evidently ICFP 2020 and generalized evidence passing ICFP 2021 (evidence translation, tail-resumptive optimisation), OOPSLA 2022 (named and scoped handlers; progress only for "handle-safe" expressions), implicits TR (coherence, stability). None is mechanised ([verification](verification.md)). Holes in the implementation:

| Hole | Effect | Source |
| --- | --- | --- |
| `unsafe-total`, `pretend-no-div`, `pretend-decreasing`, `pretend-no-ndet`, `unsafe-ptr-eq` | Lie about effects; `unsafe-total` on a user effect "can cause a segfault" | stdlib |
| Unscoped named handlers | Escaping instance raises an exception at run time | OOPSLA 2022 §6 |
| Umbrella effects | The paper's two restrictions are not enforced; run-time exception instead | OOPSLA 2022 §6 |
| Escaped `resume` | Fatal run-time error | `hnd.kk` |
| `hdiv` approximation | Conservative: may add `div` where unnecessary | MSFP 2014 §2.3 |
| `lvar` in `std/os/task` | "currently unsafe in the pure effect!!" | stdlib |
| Lazy constructors | Assumed to perform no effects except divergence; RepMin-style code needs `unsafe-total`; a wrong `lazy match` "can thus break referential transparency" | First-order Laziness §8 |
| Implicit resolution | Undecidable in general; capped heuristically | implicits TR |
| `wrong/`-prefixed definitions | Allowed to contain type errors (reported as warnings) since v3.2.3, for documentation and tests | whatsnew |

## 13. Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Effects in every arrow type, with `total` as the silent default | Readers see rows in every polymorphic signature |
| Generalise only total bindings (no separate value restriction) | Some polymorphic constants need eta-expansion |
| Overloading by locally qualified names + implicit parameters instead of type classes, with "fully qualified program = untyped semantics" | No automatic constraint generalisation; explicit `?show` parameters spread through signatures; resolution undecidable in general |
| Phantom implicits for compiler-supplied evidence (`?kk-line`, `hdiv`) | One more resolution rule |
| `value` types chosen by size, forced by keyword | Boxing in polymorphic positions remains |
| First-class constructor contexts as a typed, purely functional hole | Needs RC or linearity to be efficient |
| `co type`/`div type` to make termination checking sound by construction | Users must pick the right declaration |

## 14. Ideas to leave (options)

| Koka choice | Trade-off |
| --- | --- |
| No dependent or refinement types | Specifications live in comments; nothing to verify against |
| No literal, union or structural record types | TypeScript-style APIs (string literal unions, mapped records) have no encoding |
| Termination checker limited to single direct structural recursion | `div` in ordinary code; `pretend-decreasing` used in the stdlib itself (`hnd.kk`) |
| Higher-rank inference that needs annotations in non-obvious places (handler clauses, scoped actions) | Error messages talk about "not polymorphic enough" clauses |

## 15. Questions it raises

1. **[§6.1 Refinements and dependent types](../../design.md#61-refinements-and-dependent-types).** Koka's evidence that a strong effect system is usable without dependent types cuts both ways: would a dependent language keep Koka's rows as an index (effects as a type-level row value) or as a separate, non-dependent layer?
2. **Type classes vs implicits.** A dependent language often uses instance arguments (Agda, Lean). Koka's "names, not instances" keeps an untyped semantics. Is that property worth keeping when types are already computationally relevant?
3. **[Open question 3](../../design.md#open-question-3-non-termination).** `co type`/`div type` plus a `div` effect is a cheap, sound baseline; is its noise acceptable for infrastructure code where long-running servers are `div` by nature?
4. **[§5.5 Records, rows, unions, literals](../../design.md#55-records-rows-unions-literals).** Koka has rows for effects only. Would the same scoped-label row machinery serve records and unions, as Leijen's earlier scoped-label records work suggests?

## Sources

All read 2026-12-20.

- Koka repository `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2`: <https://github.com/koka-lang/koka>
  - Book sources `doc/spec/why.kk.md`, `tour.kk.md`, `spec.kk.md` (grammar, kinds); `support/vscode/koka.language-koka/whatsnew.md`; `doc/spec/news.mdk`
  - Stdlib `lib/std/core/types.kk`, `core.kk`, `exn.kk`, `debug.kk`, `undiv.kk`, `unsafe.kk`, `list.kk`, `lib/std/os/task.kk`
  - Samples `samples/learn/qualifiers.kk`, `implicits.kk`, `contexts.kk`, `fip.kk`, `lazycons.kk`
  - Tests with expected output: `test/type/wrong/hm1.kk`, `hr7.kk`, `st1.kk`, `val1.kk`, `test/overload/wrong/*.kk`, `test/overload/busy-beaver.kk`
  - Compiler `src/Core/Divergent.hs`
- Leijen, *Koka: Programming with Row Polymorphic Effect Types*, MSFP 2014: <https://arxiv.org/abs/1406.2061>
- Leijen, Whiting, *Syntactic Implicit Parameters with Static Overloading*, MSR-TR-2025-56 v5 (2026-02-23): <https://www.microsoft.com/en-us/research/wp-content/uploads/2025/11/implicits-tr-v5.pdf> (read by a research assistant from a text extraction, with quotes and page numbers)
- Xie, Cong, Ikemori, Leijen, *First-Class Names for Effect Handlers*, OOPSLA 2022: <https://xnning.github.io/papers/oopsla22namedh.pdf>
- Lorenzen, Leijen, Swierstra, *FP²*, ICFP 2023: <https://www.microsoft.com/en-us/research/uploads/prod/2023/05/fbip.pdf>
- Lorenzen, Leijen, Swierstra, Lindley, *First-order Laziness*, ICFP 2025: <https://antonlorenzen.de/papers/lazycons.pdf>
- Not read: Fan, Xu, Xie, *Practical Type Inference with Levels* (PLDI 2025); Leijen, Ye, *Principal Type Inference under a Prefix* (PLDI 2025); the HMF paper.
