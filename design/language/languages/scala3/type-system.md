# Scala 3: type system

Scala 3's type language as it bears on ours: one `enum` for ADTs and GADTs, first-class unions and intersections, singleton types for every literal, path-dependent and polymorphic function types, `given`/`using` for term inference, and opaque types. Type-level computation (match types, `compiletime.ops`, tuple and named-tuple operations) is on [metaprogramming.md](metaprogramming.md). Capabilities as effects are on [effects.md](effects.md).

Unless marked otherwise, code is quoted or adapted from the Scala 3 reference (3.10.1 / `main`). Snippets marked *ours* were written for these pages and have not been compiled.

---

## Values and data: enums, ADTs, GADTs

One `enum` construct covers enumerations, ADTs and GADTs. It desugars to a `sealed abstract class` with cases in the companion object.

```scala
enum Color(val rgb: Int):
  case Red   extends Color(0xFF0000)
  case Green extends Color(0x00FF00)
  case Mix(mix: Int) extends Color(mix)        // a class case beside value cases

enum Option[+T]:
  case Some(x: T)
  case None                                    // inferred: extends Option[Nothing]

enum Expr[A]:                                  // GADT: cases refine the index
  case Var(name: String)
  case Apply[A, B](fun: Expr[B => A], arg: Expr[B]) extends Expr[A]
```

A case constructor's application is widened to the enum type unless a more specific type is expected: `Option.Some("hello"): Option[String]`, not `Some[String]`. Every case has an `ordinal`. Value cases also get `values`, `valueOf` and `fromOrdinal`.

## Numbers, text and literal types

Every literal has a singleton type, and `inline val` is a constant of literal type. Arithmetic, comparison and string operators on these types (`scala.compiletime.ops`) are on [metaprogramming.md](metaprogramming.md#11-singleton-types-and-compiletimeops).

```scala
val m: "GET" = "GET"
inline val four = 4                    // four: 4
```

Type inference widens singletons unless the expected type keeps them. The experimental `modularity` work proposes `X: Precise` to turn widening off for one type variable and `X: Singleton` as a context bound (the current `<: Singleton` bound is unsound for `x.type | y.type`).

## Unions and intersections

`A | B` and `A & B` are first-class and commutative, and `&` distributes over `|`. The least upper bound of any set of types is their union, so every LUB is finite.

```scala
def help(id: UserName | Password) = id match
  case UserName(name) => lookupName(name)
  case Password(hash) => lookupPassword(hash)   // exhaustive over the union

def f(x: Resettable & Growable[String]) =
  x.reset(); x.add("first")                      // members of both
```

### How unions are inferred and widened

A union you write is *hard* and stays. A union produced by `if`/`match` is *soft*: when it becomes the inferred type of a `val`/`def` or a type argument, it is widened to its *visible join*, the smallest intersection of shared base classes with `transparent` traits dropped.

```scala
trait ID
case class UserName(name: String) extends ID
case class Password(hash: Int) extends ID

val a = if cond then UserName("Eve") else Password(123)   // a: ID   (soft union widened)
val b: UserName | Password = if cond then UserName("Eve") else Password(123)  // kept

transparent trait ID2                                      // or no common parent at all
// ...then the same `if` infers UserName | Password: nothing visible to widen to
val c = if cond then 1 else "hello"                        // Int | String (Any is transparent)
```

Members of a union are the members of its join, so `x.hello` on `A | B` only typechecks if `hello` is declared on a common parent. `-Winfer-union` (E225) warns whenever a type argument is inferred to be a union. A union erases to the erased LUB, so at run time `Int | String` is `Object`.

| Scala 3 choice | Consequence for us |
| --- | --- |
| Soft unions widen to the join unless the parent is `transparent` | TypeScript keeps the literal union; we want TS's behaviour for `data` (see [design §5.5](../../design.md#55-records-rows-unions-literals)) |
| Union members = members of the join | Narrowing by pattern, never by structural member lookup |
| Unions are erased | We cannot erase: untagged unions need the canonical runtime tag |

## Named tuples

Stable since 3.7. A named tuple is an opaque alias over a plain tuple, `NamedTuple[("name","age"), (String, Int)]`; the names are types and are erased at run time. Their type-level operations (`From`, `Map`, `Concat`) and computed fields (`Selectable.Fields`) are on [metaprogramming.md](metaprogramming.md#14-named-tuples-and-their-type-level-operations).

```scala
type Person = (name: String, age: Int)
val bob: Person = (name = "Bob", age = 33)
bob.age
bob match { case (age = a) => a }                      // named, partial, any order
city match { case City(name = "London") => ... }       // named patterns on case classes too
```

## Functions

### Type lambdas

A higher-kinded type written inline. `type T[X] = R` is sugar for `type T = [X] =>> R`.

```scala
type ConfigDependent = [Result] =>> Config => Result
given readerMonad: [Ctx] => Monad[[X] =>> Ctx => X]:
  def pure[A](x: A): Ctx => A = _ => x
  extension [A](x: Ctx => A)
    def flatMap[B](f: A => Ctx => B): Ctx => B = ctx => f(x(ctx))(ctx)
```

Type lambda parameters take bounds but not variance. `AnyKind` provides kind polymorphism: `def f[T <: AnyKind]` accepts `Int`, `List` or `[X] =>> String`.

### Polymorphic function types

```scala
val bar: [A] => List[A] => List[A] = [A] => (xs: List[A]) => xs.reverse

def mapSubexpressions[A](e: Expr[A])(f: [B] => Expr[B] => Expr[B]): Expr[A] =
  e match
    case Apply(fun, arg) => Apply(f(fun), f(arg))
    case Var(n)          => Var(n)

type Comparer = [X: Ord] => (x: X, y: X) => Boolean   // = [X] => (x: X, y: X) => Ord[X] ?=> Boolean
```

Type lambdas are applied in types, polymorphic functions in terms. How polymorphic functions drive heterogeneous maps is on [metaprogramming.md](metaprogramming.md#17-polymorphic-functions-and-tupledfunction).

## Polymorphism: `given`, `using`, extensions

A `given` defines the canonical value of a type. A `using` clause declares a parameter the compiler fills in. `summon` returns the given at its precise type.

```scala
trait Ord[T]:
  def compare(x: T, y: T): Int
  extension (x: T) def < (y: T) = compare(x, y) < 0

given Ord[Int]:
  def compare(x: Int, y: Int) = x - y
given listOrd: [T: Ord] => Ord[List[T]]:                // 3.6+ syntax: condition => result
  def compare(xs: List[T], ys: List[T]) = ???

def max[T](x: T, y: T)(using ord: Ord[T]): T = if ord.compare(x, y) < 0 then y else x
def reduce[A: Monoid as m](xs: List[A]): A = xs.foldLeft(m.unit)(_ `combine` _)  // named bound

max(2, 3); max(2, 3)(using summon[Ord[Int]])
import Instances.{given Ordering[?]}                     // givens are imported explicitly
```

Context functions `A ?=> B` abstract over context. `NotGiven[Q]` succeeds when no `Q` exists. Since 3.5, when two givens both match, the *most general* one wins.

| Feature | What it does | Hazard |
| --- | --- | --- |
| Implicit scope | Companion objects of every part of the type, not package prefixes | Resolution is non-local; errors name what is missing, not why |
| `given () => T` | Re-evaluated on each summon | Hidden effects |
| `deferred` givens | Context bounds on abstract type members | Another implicit indirection |
| `Conversion` | Implicit conversions; need an import or an `into` target | Mostly discouraged |

### Extension methods

```scala
extension (c: Circle) def circumference: Double = c.radius * math.Pi * 2

extension [T](xs: List[T])(using Ordering[T])          // collective extension
  def smallest(n: Int): List[T] = xs.sorted.take(n)
  def smallestIndices(n: Int): List[Int] = ???          // calls `smallest` unqualified
```

An extension is found when it is in lexical scope, a member of a visible given, or in the implicit scope of the receiver's type. That last rule is how opaque types and type classes publish their operations. Type class *derivation* (`derives`, `Mirror`) is on [metaprogramming.md](metaprogramming.md#21-mirror-as-the-structural-description).

### Opaque types

Abstraction without boxing: transparent inside the defining scope, abstract outside. Bounds expose chosen subtyping.

```scala
object Access:
  opaque type Permissions = Int
  opaque type PermissionChoice = Int
  opaque type Permission <: Permissions & PermissionChoice = Int
  val Read: Permission = 1
  val Write: Permission = 2
  extension (x: Permissions) def & (y: Permissions): Permissions = x | y

val p: Access.Permissions = Access.Read     // ok: Permission <: Permissions
val i: Int = Access.Read                    // error outside Access
```

Opaque members of a class are path-dependent: `l1.Logarithm` and `l2.Logarithm` differ. An opaque alias is invariant whatever its right-hand side. `Matchable` exists to stop pattern matching from breaking the abstraction ([below](#null-safety-and-matchable)).

## Dependent and refinement types

Methods with path-dependent results existed before; Scala 3 can now turn them into function values. The result may mention the parameter's type members, but not its value.

```scala
trait Entry { type Key; val key: Key }
def extractKey(e: Entry): e.Key = e.key
val extractor: (e: Entry) => e.Key = extractKey      // dependent function value

trait DB:
  def get(k: Key): Option[k.Value]                    // dependent result
  def getOrElse(k: Key)[V >: k.Value](default: V): V  // type clause after a term clause
```

This is "dependent on paths, not on terms". Nothing like `Vec[A, n + 1]` over arbitrary terms exists. The experimental `tracked val` class parameters and applied constructor types (`C(42)` as a type, `C { val v: 42 }`) extend paths to class instances. Refinement types in the predicate sense come from libraries: Iron builds them from `inline` and opaque types ([metaprogramming.md](metaprogramming.md#62-iron-refinement-types-from-inline)).

### Erased definitions

Compile-time-only evidence: `erased` parameters and values leave no trace at run time, and arguments must be *pure* expressions, so evidence cannot be faked.

```scala
import language.experimental.erasedDefinitions
class IsOff[S <: State]
object IsOff { inline given IsOff[Off]() }
class Machine[S <: State]:
  def turnOn(using erased s: IsOff[S]): Machine[On] = new Machine[On]

class CanSerialize[T] extends compiletime.Erased       // every instance is erased
```

This is proof irrelevance on a small scale ([design §4](../../design.md#4-core-calculus)): evidence is checked and then thrown away.

## Capture checking and ownership

Capture sets are part of function and value types. The arrow forms:

```scala
A -> B            // pure: captures nothing
A ->{c, d} B      // may capture c and d   == (A -> B)^{c, d}
A => B            // impure == A ->{any} B
A ?-> B; A ?=> B  // context-function forms
def f(x: -> Int)  // by-name argument that may use no capabilities
```

Subcapturing makes smaller sets subtypes: `A <: A^{lg} <: A^{out} <: A^`. A value's capture set is widened to its visible capabilities when it leaves scope (avoidance), so `Logger^{l}` becomes `Logger^{fs}`. With *capture tunneling*, a generic container does not report what its elements capture (`Pair[Int ->{ct} String, Logger^{fs}]` is itself pure), and the capture reappears when an element is read. That is why the standard collections are effect-polymorphic with almost no annotations: `def map[B](f: A => B): List[B]` stays as it is, and only lazy structures need `LzyList[B]^{xs, f}`.

### State, read-only access, separation

Ownership-like rules: `update` methods mutate, `.rd` is a read-only capability, separation checking forbids aliasing, and `consume` makes a parameter linear in the reference's words, though by [concepts.md](../../concepts.md) the rule is affine: the argument cannot be used again, but nothing forces it to be used or closed ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)). Reach capabilities (`xs*`, `@use`), found in older papers, were dropped in 3.10.0 (#26246).

```scala
class Ref[T](init: T) extends caps.Mutable:
  private var current = init
  def get: T = current
  update def set(x: T): Unit = current = x          // only `update` methods may mutate `this`

val r: Ref[Int]^ = Ref(22)
val g: () ->{r.rd} Int  = () => r.get               // read-only capability
val f: () ->{r}    Unit = () => r.set(1)            // full capability
def copy[T](from: Buffer[T], to: Buffer[T]^): Unit   // `from` read-only, `to` writable

import language.experimental.separationChecking
def multiply(a: Matrix, b: Matrix, c: Matrix^): Unit  // c may not alias a or b
multiply(a, b, a)                                     // error
def incr(consume a: Ref^): Ref^ = { a.set(a.get + 1); a }  // linear: `a` unusable after the call
val frozen: Arr[String]^{} = { val a = Arr[String](2); a(0) = "x"; caps.freeze(a) }
```

`fresh` in a function result (`() -> Ref^{fresh}`) promises a new, unaliased capability on every call. A plain `any` in the result shares one bound across calls. Enabling capture checking, capability classes, `CanThrow` and the comparison with our effect rows are on [effects.md](effects.md).

## Null safety and `Matchable`

```scala
// -Yexplicit-nulls
val x: String = null                 // error
val s: String | Null = j.g()
if s != null then s.length           // flow typing narrows to String
s.nn                                 // assert non-null
// Java members get "flexible" types T? with T | Null <: T? <: T
```

`Matchable` stops a pattern match from seeing through an abstract or opaque type (`imm: IArray[Int] match case a: Array[Int]`). The reference ties this to parametricity, as in our [design §8.3](../../design.md#83-reflection). Sound type tests on abstract types (`TypeTest`, `Typeable`) are on [metaprogramming.md](metaprogramming.md#42-classtag-typetest-typeable).

## Soundness

The calculus underneath is DOT (Amin et al., *Type soundness for DOT*). The holes we read about sit at the edges:

| Where | Hole or patch |
| --- | --- |
| `<: Singleton` bound | Unsound for `x.type \| y.type`; `modularity` proposes `X: Singleton` |
| `ClassTag` type tests | Unsound on generic types; replaced by `TypeTest` |
| Opaque types vs pattern matching | `Matchable` keeps matches from seeing through |
| Match types | Sound only relative to four disjointness facts; otherwise stuck ([metaprogramming.md](metaprogramming.md#12-match-types-as-type-functions)) |
| `Selectable`, `Mirror` value sides | Trusted casts ([metaprogramming.md](metaprogramming.md#71-where-the-guarantees-stop)) |

## Other features we read

```scala
export scanUnit.scan; export printUnit.{status as _, *}      // composition by forwarding
inline trait Vec[T: {Specialized, Numeric}](elems: Array[T]) // monomorphize on use (experimental)
case Some(x) if x.version match                              // sub-cases (experimental)
  case Version.Stable(m, n) if m > 2 => s"$m.$n"
def parseDate(str: String): Option[Date] =                   // spec strings (experimental, `magic`)
  '''spec
  Parse date string into a `Date` structure
  '''
  ???
```

Spec strings keep an agent prompt beside the code it produced. Backticked names inside them are typechecked as real references, so rename and go-to-definition work through the spec. `@unroll` (preview) adds parameters without breaking binary compatibility, and `into[T]` marks where implicit conversions are allowed.

---

## Scorecard

| Area | Scala 3 | Strength | Cost / gap |
| --- | --- | --- | --- |
| ADTs, GADTs | One `enum` construct | Enumerations, ADTs, GADTs in one form | Case applications widen to the enum type |
| Unions | `\|`, `&`, finite LUBs | Finite LUBs, typed dynamic APIs | Soft unions widen; members only via the join; erased |
| Literal types | Every literal a singleton | Exact constants in types | Inference widens unless the expected type keeps them |
| Dependent types | Path-dependent, dependent function values | Results mention parameter type members | Paths, not terms; no `Vec[A, n + 1]` |
| `given`/`using` | Term inference | Explicit arguments always possible | Non-local resolution, priority rules that changed in 3.5/3.7 |
| Opaque types | Unboxed abstraction | Zero cost, chosen subtyping | Invariant; needs `Matchable` to stay abstract |
| Capture checking | Capabilities in types | See [effects.md](effects.md#scorecard) | Experimental |

## What we take

- **Literal, union and intersection types with exhaustive matching on unions**, plus `transparent` as precedent for controlling what inference widens to.
- **Named tuples with `NamedTuple.From` and `Selectable.Fields`** as a precedent for typed, computed records.
- **Erased evidence** as a small, practical form of proof irrelevance.

## What we leave

- Implicit resolution as the main abstraction mechanism, with its changing priority rules. Our Layers resolve handlers by type at compile time and say which handler won.
- Soft-union widening to a nominal join for `data`.

---

## Sources

Read on 2026-12-20 from the `scala/scala3` `main` branch (`docs/_docs/reference/**`), the nightly of the reference published for 3.10.1. Pages marked † are index or nightly-only pages that return 404 on the published site.

- new-types: [intersection-types](https://docs.scala-lang.org/scala3/reference/new-types/intersection-types.html), [intersection-types-spec](https://docs.scala-lang.org/scala3/reference/new-types/intersection-types-spec.html), [union-types](https://docs.scala-lang.org/scala3/reference/new-types/union-types.html), [union-types-spec](https://docs.scala-lang.org/scala3/reference/new-types/union-types-spec.html), [type-lambdas](https://docs.scala-lang.org/scala3/reference/new-types/type-lambdas.html), [type-lambdas-spec](https://docs.scala-lang.org/scala3/reference/new-types/type-lambdas-spec.html), [dependent-function-types](https://docs.scala-lang.org/scala3/reference/new-types/dependent-function-types.html), [dependent-function-types-spec](https://docs.scala-lang.org/scala3/reference/new-types/dependent-function-types-spec.html), [polymorphic-function-types](https://docs.scala-lang.org/scala3/reference/new-types/polymorphic-function-types.html)
- enums: [enums](https://docs.scala-lang.org/scala3/reference/enums/enums.html), [adts](https://docs.scala-lang.org/scala3/reference/enums/adts.html), [desugarEnums](https://docs.scala-lang.org/scala3/reference/enums/desugarEnums.html)
- contextual: [givens](https://docs.scala-lang.org/scala3/reference/contextual/givens.html), [more-givens](https://docs.scala-lang.org/scala3/reference/contextual/more-givens.html), [deferred-givens](https://docs.scala-lang.org/scala3/reference/contextual/deferred-givens.html), [using-clauses](https://docs.scala-lang.org/scala3/reference/contextual/using-clauses.html), [context-bounds](https://docs.scala-lang.org/scala3/reference/contextual/context-bounds.html), [given-imports](https://docs.scala-lang.org/scala3/reference/contextual/given-imports.html), [extension-methods](https://docs.scala-lang.org/scala3/reference/contextual/extension-methods.html), [context-functions](https://docs.scala-lang.org/scala3/reference/contextual/context-functions.html), [conversions](https://docs.scala-lang.org/scala3/reference/contextual/conversions.html)
- other-new-features: [opaques](https://docs.scala-lang.org/scala3/reference/other-new-features/opaques.html), [opaques-details](https://docs.scala-lang.org/scala3/reference/other-new-features/opaques-details.html), [named-tuples](https://docs.scala-lang.org/scala3/reference/other-new-features/named-tuples.html), [matchable](https://docs.scala-lang.org/scala3/reference/other-new-features/matchable.html), [transparent-traits](https://docs.scala-lang.org/scala3/reference/other-new-features/transparent-traits.html), [kind-polymorphism](https://docs.scala-lang.org/scala3/reference/other-new-features/kind-polymorphism.html), [into](https://docs.scala-lang.org/scala3/reference/other-new-features/into.html), [export](https://docs.scala-lang.org/scala3/reference/other-new-features/export.html)
- experimental: [erased-defs](https://docs.scala-lang.org/scala3/reference/experimental/erased-defs.html), [erased-defs-spec](https://docs.scala-lang.org/scala3/reference/experimental/erased-defs-spec.html), [explicit-nulls](https://docs.scala-lang.org/scala3/reference/experimental/explicit-nulls.html), [modularity](https://docs.scala-lang.org/scala3/reference/experimental/modularity.html), [inline-traits](https://docs.scala-lang.org/scala3/reference/experimental/inline-traits.html), [specialized-traits](https://docs.scala-lang.org/scala3/reference/experimental/specialized-traits.html), [sub-cases](https://docs.scala-lang.org/scala3/reference/experimental/sub-cases.html), [spec-strings](https://docs.scala-lang.org/scala3/reference/experimental/spec-strings.html), [purefuns](https://docs.scala-lang.org/scala3/reference/experimental/purefuns.html)
- experimental/capture-checking: [basics](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/basics.html), [mutability](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/mutability.html), [separation-checking](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/separation-checking.html)
- changed-features: [implicit-resolution](https://docs.scala-lang.org/scala3/reference/changed-features/implicit-resolution.html), [type-inference](https://docs.scala-lang.org/scala3/reference/changed-features/type-inference.html)
- preview: [unrolled-defs](https://docs.scala-lang.org/scala3/reference/preview/unrolled-defs.html)
- error-codes: [E225](https://docs.scala-lang.org/scala3/reference/error-codes/E225.html)
- Paper: Amin et al., *Type soundness for DOT* (https://infoscience.epfl.ch/record/227176)
