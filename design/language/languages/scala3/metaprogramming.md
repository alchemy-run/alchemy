# Scala 3: metaprogramming

How far does Scala 3's type-level computation go? How are structural types derived from data? What can `inline`, a macro and TASTy reflection see and build? What is left at run time? And what do libraries built on these features look like? The core types these rest on are on [type-system.md](type-system.md).

Sam's six goals are the yardstick: dependent types, mapped types, runtime type reflection, runtime code/syntax reflection, literal types, and derived structural types ([scorecard](#82-against-sams-goals)).

Sources were read on 2026-12-20, from the `main` branch of `scala/scala3` (the nightly of the 3.10 reference), the library sources it describes, the Scala 3 macros guide, and the docs of each library cited here. Code is quoted or adapted from those sources unless it is marked **(sketch)** or *ours*. Both were written for these pages and have not been compiled.

---

## 1. Type-level computation

### 1.1 Singleton types and `compiletime.ops`

Every literal has a singleton type. The `scala.compiletime.ops` packages define type operators that the compiler evaluates once every argument is a singleton. The complete set on `main` (from the library sources):

| Package | Operators |
| --- | --- |
| `ops.int` (also `long`, `float`, `double`) | `S` (successor), `+ - * / %`, `<< >> >>>`, `^`, `< > <= >=`, `BitwiseAnd`, `BitwiseOr`, `Abs`, `Negate`, `Min`, `Max`, `ToString`, `ToLong`, `ToFloat`, `ToDouble`, `NumberOfLeadingZeros` |
| `ops.string` | `+`, `< > <= >=`, `Length`, `Substring[S, Beg, End]`, `Matches[S, Regex]`, `CharAt[S, I]` |
| `ops.boolean` | `!`, `^`, `&&`, `\|\|` |
| `ops.any` | `==`, `!=`, `IsConst[X]`, `ToString[X]` |

```scala
import scala.compiletime.ops.int.*
import scala.compiletime.ops.string.{+ as ++, Matches}

val seven: 1 + 2 * 3 = 7                                        // checked by the type checker
type Plus[X <: Int | String, Y <: Int | String] = (X, Y) match
  case (Int, Int)       => int.+[X, Y]
  case (String, String) => string.+[X, Y]
val s: Plus["a", "b"] = "ab"

type Arn[B <: String] = "arn:aws:s3:::" ++ B ++ "/*"          // (sketch) our §6.2 example
val a: Arn["photos"] = "arn:aws:s3:::photos/*"                  // (sketch) checked by the typer
type ValidBucket[B <: String] = Matches[B, "[a-z0-9.-]{3,63}"]  // (sketch)
val ok: ValidBucket["photos"] = true                            // (sketch)
```

There is no `ToUpper`, `Split`, `IndexOf`, or `Replace`, and no way to turn a `Char` into a `String` at the type level. So TypeScript's `` `get${Capitalize<K>}` `` cannot be written. An operator applied to a non-singleton (`X + 1` with `X` abstract) stays unevaluated until `X` is known (`IsConst` tests for this). The values come back to the term level through `constValue[T]`, `constValueOpt[T]` and `constValueTuple[T]`.

### 1.2 Match types as type functions

A match type reduces by comparing the scrutinee with each pattern in turn. It is Scala's type-level function, the loop and the `if` of type-level code.

```scala
type Elem[X] = X match
  case String   => Char
  case Array[t] => t
  case Iterable[t] => t

type Concat[Xs <: Tuple, +Ys <: Tuple] <: Tuple = Xs match   // bound needed for recursion
  case EmptyTuple => Ys
  case x *: xs    => x *: Concat[xs, Ys]

def leafElem[X](x: X): LeafElem[X] = x match   // value-level counterpart, typed by the match type
  case x: String   => x.charAt(0)
  case x: Array[t] => leafElem(x(0))
  case x: Iterable[t] => leafElem(x.head)
  case x: AnyVal   => x
```

Recursion over tuples is standard; `Tuple.Filter` is quoted from the library:

```scala
type Filter[Tup <: Tuple, P[_ <: Union[Tup]] <: Boolean] <: Tuple = Tup match
  case EmptyTuple => EmptyTuple
  case h *: t => P[h] match
    case true  => h *: Filter[t, P]
    case false => Filter[t, P]

type IsString[x] <: Boolean = x match
  case String => true
  case _      => false
summon[Tuple.Filter[(1, "foo", 2, "bar"), IsString] =:= ("foo", "bar")]
```

**Reduction.** For each case in order: if `S <: Pi`, reduce to `Ti`. Otherwise the compiler must *prove* `S` and `Pi` disjoint before it may try the next case; if it cannot, the type is stuck. A scrutinee with no values (`Nothing`, `String & Int`) never reduces. Disjointness uses only four facts: single class inheritance, `final` classes, distinct constants, and distinct singleton paths (objects, enum value cases).

```scala
def g[X](x: X): Elem[X] = ???
val a: Char = g("s")          // Elem[String] reduces
def h[X](x: X) = g(x)         // Elem[X] stays stuck: X might be a String or not
```

| Limit | Detail |
| --- | --- |
| No unification | Matching never constrains the scrutinee or outer type variables (unlike Haskell type families) |
| Subtyping, not equality | Bodies compare by `<:`. All positions are invariant |
| No union distribution | Unlike TS conditional types; `Elem[String \| Array[Int]]` does not split |
| First-order scrutinee | A higher-kinded scrutinee is rejected (E179) |
| Contravariant captures | `case Consumer[List[t]] => t` is an error since 3.4 (E191) |
| Termination | Only by cycle and stack-overflow detection ("Recursion limit exceeded") |
| Dependent typing of `match` | Only with no guards, the same number of cases, typed patterns `=:=` the type patterns |

The reference lists the other differences from TS: match types work on abstract types and type parameters (not just ground types), and they recurse directly.

### 1.3 Tuples as HLists

Since 3.0, tuples are `H *: T` lists of any arity, and their operations exist both as types and as `inline` methods that keep the precise type. From `Tuple.scala`:

| Type | Method | Meaning |
| --- | --- | --- |
| `Head`, `Tail`, `Init`, `Last` | `head`, `tail`, … | Access |
| `Concat` / `++` | `++` | Append |
| `Append` / `:*` | `:*` | Snoc |
| `Elem[X, N]` | `apply(n)` | Index; result typed `Elem[This, n.type]` |
| `Size` | `size` | A literal `Int` |
| `Map[T, F]`, `FlatMap`, `Filter`, `Fold` | `map[F](f: [t] -> t -> F[t])` | Polymorphic map |
| `Zip`, `Take`, `Drop`, `Split`, `Reverse` | same | |
| `InverseMap[X, F]`, `IsMappedBy[F]` | | Peel `F` off each element |
| `Union[T]`, `Contains[X, Y]`, `Disjoint[X, Y]` | | Predicates as types |

```scala
val t: (Int, String, Boolean) = (1, "a", true)
val o = t.map[Option]([t] => (x: t) => Some(x))   // (Option[Int], Option[String], Option[Boolean])
val z = t.zip(("x", 2.0))                          // ((Int, String), (String, Double))
val third: Boolean = t(2)                          // Elem[(Int, String, Boolean), 2]
case class P(x: Int, y: Int)
val pt: (Int, Int) = Tuple.fromProductTyped(P(1, 2))  // uses Mirror.ProductOf[P]
```

### 1.4 Named tuples and their type-level operations

A named tuple is `NamedTuple[N <: Tuple, +V <: Tuple]`, an opaque alias of its values `V`, so the names are erased (value-level syntax on [type-system.md](type-system.md#named-tuples)). `NamedTuple` mirrors every tuple operation over both halves. `Names[X]` and `DropNames[X]` split a named tuple apart.

```scala
// from library/src/scala/NamedTuple.scala
type Map[X <: AnyNamedTuple, F[_ <: Tuple.Union[DropNames[X]]]] =
  NamedTuple[Names[X], Tuple.Map[DropNames[X], F]]
type Concat[X <: AnyNamedTuple, Y <: AnyNamedTuple] =
  NamedTuple[Tuple.Concat[Names[X], Names[Y]], Tuple.Concat[DropNames[X], DropNames[Y]]]
type Zip[X <: AnyNamedTuple, Y <: AnyNamedTuple] =
  Names[X] match
    case Names[Y] => NamedTuple[Names[X], Tuple.Zip[DropNames[X], DropNames[Y]]]
type From[T] <: AnyNamedTuple   // compiler-computed from a case class's first parameter list
```

`++` on values demands `Tuple.Disjoint[N, N2] =:= true`, so concatenating two records that share a field name is a type error. `toSeqMap` brings the names back at run time, using nothing but compile-time operations:

```scala
inline def toSeqMap: SeqMap[String, Tuple.Union[V]] =
  inline compiletime.erasedValue[Tuple.Union[N]] match
    case _: String => createSeqMap(names = compiletime.constValueTuple[N], values = x.toTuple)
```

Our [§6.2](../../design.md#62-type-level-computation) `Partial` and a value-level projection, derived from a case class:

```scala
case class User(id: Long, email: String, age: Int)
type UserRow     = NamedTuple.From[User]               // (id: Long, email: String, age: Int)
type PartialUser = NamedTuple.Map[UserRow, Option]     // (id: Option[Long], email: Option[String], age: Option[Int])
type WithTeam    = NamedTuple.Concat[UserRow, (team: String)]

val u: UserRow = (id = 1L, email = "a@b.c", age = 30)
val p: PartialUser = u.map[Option]([t] => (x: t) => Some(x))  // (sketch) values follow types
```

`Getters` from §6.2 (renaming every key) has no Scala counterpart: values can be mapped, but keys only through the `ops.string` operators above, and only on known literals **(sketch)**:

```scala
type Prefixed[N <: Tuple] <: Tuple = N match       // (sketch) "get_" ++ k; no Capitalize exists
  case EmptyTuple => EmptyTuple
  case (k & String) *: ks => compiletime.ops.string.+["get_", k] *: Prefixed[ks]
type Getters[X <: NamedTuple.AnyNamedTuple] =
  NamedTuple.NamedTuple[Prefixed[NamedTuple.Names[X]], Tuple.Map[NamedTuple.DropNames[X], [t] =>> () => t]]
```

### 1.5 Type-level JSON Schema from a case class (sketch)

Only match types, named tuples and `constValueTuple`; no macro and no reflection. The schema strings exist as constants in the generated code.

```scala
import scala.compiletime.constValueTuple
import NamedTuple.{From, Names, DropNames}

type JsonType[T] <: String = T match
  case Int | Long   => "integer"
  case String       => "string"
  case Boolean      => "boolean"
  case Option[t]    => JsonType[t]
  case List[t]      => "array"

inline def jsonSchema[T]: Map[String, String] =
  val names = constValueTuple[Names[From[T]]].toList.asInstanceOf[List[String]]
  val types = constValueTuple[Tuple.Map[DropNames[From[T]], JsonType]].toList.asInstanceOf[List[String]]
  names.zip(types).toMap

jsonSchema[User]   // Map(id -> integer, email -> string, age -> integer)
```

The casts after `toList` are the usual price: the tuple's precise type is erased to `List[Any]`.

### 1.6 Type-level SQL via `Selectable.Fields` (sketch)

Computed field access ([§2.3](#23-computed-fields-selectablefields)) turns a table description into typed column references. The skeleton is the reference's `Q[T]`; the operations are ours.

```scala
case class City(zip: Int, name: String, population: Long)

final class Col[T](val sql: String):
  def > (n: T): Pred = Pred(s"$sql > $n")
final case class Pred(sql: String)

final class Table[T](val name: String) extends Selectable:
  type Fields = NamedTuple.Map[NamedTuple.From[T], Col]
  def selectDynamic(f: String): Col[?] = Col(s"$name.$f")

val cities = Table[City]("city")
val q: Pred = cities.population > 1_000_000L      // Col[Long]; `cities.populaton` is a compile error
```

### 1.7 Polymorphic functions and `TupledFunction`

Polymorphic function values (`[t] => t => F[t]`, syntax on [type-system.md](type-system.md#polymorphic-function-types)) are how a single function works on every element of a heterogeneous tuple, a named tuple or a record. Library APIs written over them (`Tuple.map`, Shapeless's `inst.map2`, Kyo's `Record.map`) do not need casts. Dependent function types depend on paths only. `TupledFunction[F, G]` (experimental) converts between an arity-N function and a function of one tuple argument, so a combinator can be written once for every arity.

```scala
extension [F, Args <: Tuple, R](f: F)
  def tupled(using tf: TupledFunction[F, Args => R]): Args => R = tf.tupled(f)
```

---

## 2. Derived structural types

### 2.1 `Mirror` as the structural description

A `Mirror` describes a type's structure *as types*: `MirroredElemTypes`, `MirroredElemLabels`, `MirroredLabel`. Its run-time side is two weakly typed methods, `fromProduct` and `ordinal`.

```scala
// compiler-provided for: enum Tree[T] { case Branch(l, r); case Leaf(elem: T) }
new Mirror.Sum:
  type MirroredElemTypes[T] = (Branch[T], Leaf[T])
  type MirroredLabel = "Tree"
  type MirroredElemLabels = ("Branch", "Leaf")
  def ordinal(x: MirroredMonoType): Int = ...
```

The compiler always synthesizes one for enums, enum cases and case objects. It synthesizes one for case classes when their constructor is visible, and for sealed hierarchies when every child is reachable and itself mirrorable. Sums are ordered by definition order (Shapeless 2 sorted them alphabetically). A child list is an ordinary tuple, so no special HList or Coproduct type exists. A missing mirror explains itself:

```
No given instance of type deriving.Mirror.Of[A] was found ...
     * trait A is not a generic product because it is not a case class
     * trait A is not a generic sum because it is not a sealed trait
```

`derives TC` expands to `given [T: TC] => TC[D[T]] = TC.derived` in the companion, for kind-`*` type classes. For higher kinds the reference specifies a right-aligned kind match (`Functor` on `Either[A, B]` binds `B`). `CanEqual` gets its own double-parameter rule.

A small derived `Show` *(ours, built on the reference's `Eq` pattern)*:

```scala
import scala.deriving.Mirror
import scala.compiletime.{constValue, constValueTuple, erasedValue, summonInline}

trait Show[A]:
  def show(a: A): String

object Show:
  given Show[Int]    = _.toString
  given Show[String] = s => "\"" + s + "\""

  inline def derived[A](using m: Mirror.Of[A]): Show[A] =
    inline m match
      case s: Mirror.SumOf[A] =>
        lazy val cases = deriveAll[m.MirroredElemTypes]          // one Show per case
        (a: A) => cases(s.ordinal(a)).asInstanceOf[Show[A]].show(a)
      case p: Mirror.ProductOf[A] =>
        lazy val fields = summonAll[m.MirroredElemTypes]         // one Show per field
        val labels = constValueTuple[m.MirroredElemLabels].toList.map(_.toString)
        val name   = constValue[m.MirroredLabel]
        (a: A) =>
          val vs = a.asInstanceOf[Product].productIterator.toList
          labels.lazyZip(vs).lazyZip(fields)
            .map((l, v, s) => s"$l = ${s.asInstanceOf[Show[Any]].show(v)}")
            .mkString(s"$name(", ", ", ")")

  inline def summonAll[T <: Tuple]: List[Show[?]] = inline erasedValue[T] match
    case _: EmptyTuple => Nil
    case _: (t *: ts)  => summonInline[Show[t]] :: summonAll[ts]

  inline def deriveAll[T <: Tuple]: List[Show[?]] = inline erasedValue[T] match
    case _: EmptyTuple => Nil
    case _: (t *: ts)  => derived[t](using summonInline[Mirror.Of[t]]) :: deriveAll[ts]

enum Shape derives Show:
  case Circle(r: Int)
  case Rect(w: Int, h: Int)
// summon[Show[Shape]].show(Shape.Rect(2, 3)) == "Rect(w = 2, h = 3)"
```

The `lazy val` keeps recursive types like `enum Lst[+T] { case Cns(t: T, ts: Lst[T]) }` from looping. A `Codec` follows the same shape with a decoder built from `fromProduct`. The reference notes that `ordinal` and `fromProduct` are weakly typed (`MirroredMonoType`), so derivers cast, and a cast only stays safe while the type-level walk and the value-level walk stay in step.

### 2.2 Programmatic structural types: `Selectable`

A refinement `C { val x: T; def m(a: A): B }` whose members `C` does not declare is *structural*. On any `Selectable`, the compiler rewrites member access into calls:

```scala
type Person = Record { val name: String; val age: Int }

class Record(elems: (String, Any)*) extends Selectable:
  private val fields = elems.toMap
  def selectDynamic(name: String): Any = fields(name)

val person = Record("name" -> "Emma", "age" -> 42).asInstanceOf[Person]
person.name        // person.selectDynamic("name").asInstanceOf[String]
person.email       // error: value email is not a member of Person
```

| Rule (from the spec page) | Detail |
| --- | --- |
| Value member `v.a: U` | `v.selectDynamic("a").asInstanceOf[U]` |
| Method member `v.a(args)` | `v.applyDynamic("a")(args*)`, or `applyDynamic("a", classOf[T1], …)(args*)` when that overload exists |
| Not supported | Dependent methods, overloads introduced by a refinement, `var` members |
| Subtyping restriction | A structural method must match its implementation's parameter types *after erasure*, unless the class extends `Selectable.WithoutPreciseParameterTypes` |
| Java reflection | `import scala.reflect.Selectable.reflectiveSelectable` turns any value into a reflective `Selectable` (JVM, slow; [§4.3](#43-java-reflection-and-reflectiveselectable)) |
| Local classes | An anonymous `new Vehicle { val range = 240 }` whose parent is `Selectable` keeps its refinement: `Vehicle { val range: Int }` |

The `asInstanceOf` is the trust boundary. The compiler checks *accesses* against the refinement but never checks that `selectDynamic` returns a value of the predicted type.

### 2.3 Computed fields: `Selectable.Fields`

Since 3.7, a `Selectable` may define `type Fields` as a named tuple. Every name in it becomes a typed member. Combined with `NamedTuple.From`, this derives a structural type from a case class with no macro at all; it is the closest Scala gets to our row-typed records and dataframe columns ([§11.5](../../design.md#115-dataframes-and-other-dsls)).

```scala
trait Q[T] extends Selectable:                         // typed query builder
  type Fields = NamedTuple.Map[NamedTuple.From[T], Q]
  def selectDynamic(fieldName: String) = ...

case class City(zipCode: Int, name: String, population: Int)
val city: Q[City] = ...
city.zipCode   // : Q[Int], expands to city.selectDynamic("zipCode").asInstanceOf[Q[Int]]
```

`NamedTuple.From[T]` works on case classes, enum cases, abstract types bounded by a case class, aliases, and singleton types whose `classSymbol` is a case class. On a named tuple it is the identity. `NamedTuple.From[City]` for `City(zip: Int, name: String, population: Int)` is `(zip: Int, name: String, population: Int)`.

### 2.4 Records as intersections: Kyo's `Record`

Kyo's schema is an *intersection* of `Name ~ Value` pairs. Intersection is commutative, so field order is irrelevant. Width subtyping comes from `A & B <: A`.

```scala
import kyo.*
val person: Record["name" ~ String & "age" ~ Int] = "name" ~ "Alice" & "age" ~ 30
val name: String = person.name                     // selectDynamic with Fields.Have[F, "name"] evidence
val withEmail = person & "email" ~ "alice@example.com"

case class User(id: Int, name: String, email: String, signedUpAt: Instant)
val rec = Record.fromProduct(alice)                // transparent macro: Record["id" ~ Int & "name" ~ String & ...]
val optional = rec.map[Maybe]([t] => (v: t) => Maybe(v))
```

`~` is contravariant in its value, so `"f" ~ Int & "f" ~ String` normalizes to `"f" ~ (Int | String)`. `Record[F]` is invariant, and an implicit `widen` conversion supplies the subtyping (a covariant `F` would be unsound with the contravariant `~`). `==` requires `Fields.Comparable[F]`. `Record.fromObject` goes furthest: it turns an object's methods into a record of functions, each taking a record of the method's parameters. `Record.stage[T]` iterates over a type's fields *at compile time*, applying a polymorphic function to each (`.using[TC]` requires an instance per field). `Field[Name, Value]` is the reified per-field descriptor, carrying the name, a `Tag`, nested fields and the default value. `Tag[A]` is a cross-platform runtime type identity that, unlike `ClassTag`, can represent unions and intersections (`ConcreteTag`). This is the strongest structural-record encoding in the ecosystem.

### 2.5 `transparent inline` returning a refined type

When the field set comes from a computation rather than a case class, a transparent macro builds the refinement type with `quotes.reflect.Refinement` and casts to it. Records, typed JSON literals and Kyo's `fromProduct` all use this pattern **(sketch)**:

```scala
import scala.quoted.*

class Rec(val m: Map[String, Any]) extends Selectable:
  def selectDynamic(n: String): Any = m(n)

transparent inline def rec(inline fields: (String, Any)*): Rec = ${ recImpl('fields) }

def recImpl(fields: Expr[Seq[(String, Any)]])(using Quotes): Expr[Rec] =
  import quotes.reflect.*
  val pairs = fields match
    case Varargs(ps) => ps.map { case '{ ($k: String, $v: t) } => (k.valueOrAbort, TypeRepr.of[t].widen, v) }
    case _ => report.errorAndAbort("expected literal fields", fields)
  val refined = pairs.foldLeft(TypeRepr.of[Rec]) { case (acc, (k, t, _)) => Refinement(acc, k, t) }
  val map = '{ Map(${ Varargs(pairs.map((k, _, v) => '{ (${ Expr(k) }, $v) })) }*) }
  refined.asType match
    case '[r] => '{ Rec($map).asInstanceOf[r & Rec] }

val r = rec("name" -> "Ada", "age" -> 36)   // r: Rec { val name: String; val age: Int }
r.age + 1
```

`transparent` is what lets the refined type escape: a plain `inline` result would be typed `Rec`.

### 2.6 Derivation styles side by side

| Style | Mechanism | Generated code | Casts |
| --- | --- | --- | --- |
| Inline + `Mirror` | `inline erasedValue[Elems] match`, `summonInline` | Lists of instances, `productIterator` | Yes (`ordinal`/`fromProduct` are untyped) |
| Macro + `Mirror` | `Expr.summon[Mirror.Of[T]]`, `case '{ $m: Mirror.ProductOf[T] { type MirroredElemTypes = es } }` | Field-by-field, can call accessors via reflection | Fewer |
| Shapeless 3 | `K0.ProductInstances[Eq, A]` + polymorphic functions | Library folds | Hidden in the library |
| Magnolia | `join(ctx: CaseClass[TC, T])`, `split(ctx: SealedTrait[TC, T])` | Library | Hidden |
| ZIO Schema | Derive a `Schema[A]` *value* once; derivers interpret it | Interpreter over a reified schema | Hidden |

A macro deriver (`Expr.summon[Mirror.Of[T]]`, quoted type patterns over `MirroredElemTypes`) generates field-by-field code with no lists and no casts. The reference's macro deriver pulls the element types out with a quoted pattern on the refinement, because `$m.MirroredElemTypes` is not a stable path inside a quote:

```scala
ev match
  case '{ $m: Mirror.ProductOf[T] { type MirroredElemTypes = elementTypes } } =>
    val elemInstances = summonInstances[T, elementTypes]   // walks '[elem *: elems] with Expr.summon
```

---

## 3. Compile-time execution

### 3.1 `inline`

`inline` is a command, not a hint: the body is expanded at every call site during typing, and that expansion drives type-level computation.

```scala
inline def power(x: Double, n: Int): Double =            // recursive; max 32 nested inlines
  if n == 0 then 1.0 else if n == 1 then x
  else { val y = power(x, n / 2); if n % 2 == 0 then y * y else y * y * x }

inline def funkyAssertEquals(actual: Double, expected: => Double, inline delta: Double) = ...
// by-value: evaluated once; by-name: a def; inline: the argument's code is pasted (may duplicate)

inline def update(delta: Int) =
  inline if delta >= 0 then increaseBy(delta)            // must reduce or it is a compile error
  else decreaseBy(-delta)

transparent inline def choose(b: Boolean): A = if b then new A else new B
val obj2 = choose(false)                                 // obj2: B — the type of the expansion

transparent inline def toInt(n: Nat): Int = inline n match
  case Zero     => 0
  case Succ(n1) => toInt(n1) + 1
val two: 2 = toInt(Succ(Succ(Zero)))
```

| Feature | Semantics |
| --- | --- |
| `inline val x = 4` | Constant of literal type `4`; the RHS must be a constant expression *after* inlining |
| `inline if`, `inline match` | Must reduce at the call site or it is a compile error (`cannot reduce inline if … is not a constant value`) |
| Recursion | Limited to 32 nested inlines (`-Xmax-inlines`) |
| Overriding | An inline method may implement a non-inline one (then also callable dynamically); inline methods are effectively final; an abstract `inline def` can only be called on a static receiver |
| `transparent inline` | Expanded *during* typing; its result type is the expansion's, so it can drive later overload resolution and implicit search. An ordinary inline is expanded after typing |
| `transparent inline given` | An error during expansion counts as a *search miss*, so implicit search continues |

Inline alone is enough for the Peano `toInt`, Mirror derivation, Iron's checks ([§6.2](#62-iron-refinement-types-from-inline)), and Quill's static queries ([§6.1](#61-quill-protoquill-sql-compiled-from-quoted-scala)). Inlining expands code into every call site, and the best-practices guide warns that large methods defeat the JVM JIT.

### 3.2 `scala.compiletime`

```scala
constValue[N]                 // the value of a singleton type, or a compile error (E182)
constValueOpt[N]; constValueTuple[("a", "b")]
erasedValue[T]                // a fake T to scrutinize in `inline match`; must be inlined away
summonInline[Show[T]]         // a summon delayed until expansion
summonFrom { case given Ordering[T] => TreeSet[T]; case _ => HashSet[T] }   // implicit search as a compile-time match
error("failed on: " + codeOf(p))   // a user-defined compile error at expansion, with the argument's source
uninitialized; deferred       // field initializer; deferred given
```

Together these are an interpreter for a pure, first-order subset of the language that runs inside the typer. Nothing bounds its running time except the inline-depth limit.

### 3.3 Macros: anatomy and compilation rounds

`'{ e }` is code for the next stage (`Expr[T]`); `${ e }` runs now and inserts code. A macro is an `inline def` whose body is a single top-level splice calling an already compiled static method, passing literals, quoted arguments, `Type.of` and `Quotes`. The compiler calls it through Java reflection; the restriction exists so the compiler never needs a full interpreter.

```scala
import scala.quoted.*

inline def powerMacro(x: Double, inline n: Int): Double = ${ powerCode('x, 'n) }

def powerCode(x: Expr[Double], n: Expr[Int])(using Quotes): Expr[Double] =
  n match
    case Expr(m) => unrolledPowerCode(x, m)     // known constant: unroll at compile time
    case _       => '{ power($x, $n) }          // otherwise call at run time

def unrolledPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  if n == 0 then '{ 1.0 } else '{ $x * ${ unrolledPowerCode(x, n - 1) } }

inline def sumNow(inline nums: Int*): Int = ${ sumCode('nums) }

def sumCode(nums: Expr[Seq[Int]])(using Quotes): Expr[Int] =
  import quotes.reflect.report
  nums match
    case Varargs(numberExprs) => Expr(numberExprs.map(_.valueOrAbort).sum)
    case _ => report.errorAndAbort("Expected explicit varargs sequence. Notation `args*` is not supported.", nums)
```

A macro may be defined and used in the same project but not the same file. A source that calls a not-yet-compiled macro is *suspended* until a later compilation round (`-Xprint-suspension` lists suspended files). Rounds repeat until everything compiles or nothing progresses, which signals a definition/use cycle. A macro that touches a class not compiled yet fails with a JVM linking error, which the compiler detects.

### 3.4 The `Expr` toolkit

`Expr[+T]` and `Type[T <: AnyKind]` are opaque compiler-backed trees. `Quotes` is the context, and every quote needs one.

| API | Use |
| --- | --- |
| `Expr(v)` / `ToExpr[T]` | Lift a compile-time value (primitives, tuples, `Option`, `Either`, `Seq`/`List`/`Set`/`Map`, `BigInt`, `BigDecimal`, `Class`, `Array`, `StringContext`) |
| `e.value`, `e.valueOrAbort`, `case Expr(v)` / `FromExpr[T]` | Unlift a literal; user instances use quoted patterns |
| `Varargs(es)` | Build or match a vararg sequence |
| `Expr.ofList`, `ofSeq`, `ofTuple`, `ofTupleFromSeq`, `block` | Assemble code |
| `e.matches(other)` | Structural equality, with little normalization (`2` matches `{ 2 }`, not `{ val x = 2; x }`) |
| `Expr.betaReduce` | Inline a staged lambda application |
| `Expr.summon[T]` | Implicit search at the expansion site |
| `e.isExprOf[T]`, `e.asExprOf[T]` | Typed test/cast through a `Type[T]` (plain `isInstanceOf[Expr[T]]` is unchecked) |
| `Type.of[T]`, `Type.show[T]`, `Type.valueOfConstant[T]`, `Type.valueOfTuple[T]` | Types as values |

```scala
def later[T: Type, U: Type](f: Expr[T] => Expr[U]): Expr[T => U] = '{ (x: T) => ${ f('x) } }
def now[T: Type, U: Type](f: Expr[T => U]): Expr[T] => Expr[U] = x => Expr.betaReduce('{ $f($x) })

given OptionFromExpr: [T: {Type, FromExpr}] => FromExpr[Option[T]]:   // a user FromExpr is a quoted pattern
  def unapply(x: Expr[Option[T]])(using Quotes): Option[Option[T]] = x match
    case '{ Some(${Expr(x)}) } => Some(Some(x))
    case '{ None }             => Some(None)
    case _                     => None
```

### 3.5 Quoted patterns: analysis without the tree API

Quoted patterns are the safe way to *read* code: each match yields a well-typed `Expr`. `$x` binds a sub-expression, and lowercase type names in a pattern are type variables.

```scala
x match
  case '{ true }                              => ...    // exact
  case '{ Some($b) }                          => ...    // b: Expr[T]
  case '{ $x: Option[Boolean] }               => ...    // typed
  case '{ ($ls: List[Int]).sum }              => ...    // receivers need an ascription
  case '{ ($x: Int) + ($y: Int) }             => ...    // so do infix operands
  case '{ ($ls: List[t]).map[u]($f).map[Int]($g) } => '{ $ls.map($g.compose($f)) }   // type variables (map fusion)
  case '{ type t <: Seq[Int]; $x: t }         => ...    // bounded type variable
  case '{ $x: t }                             => '{ val y: t = $x; y }               // recover the precise type
```

```scala
Type.of[K] match                                    // types, including higher kinds
  case '[List[t]]                => '{ List.empty[t] }
  case '[type f[X]; f]           => ...
  case '[type f[X <: Int, Y]; f] => ...
```

Binders are hygienic. A `$z` matches only code that is *closed* with respect to the pattern's own binders. A HOAS pattern `$f(y)` opens one up: `f` binds to a lambda over `y`. Since an experimental extension, HOAS patterns can also abstract over type parameters:

```scala
'{ (x: Int) => x + 1 } match
  case '{ (y: Int) => $z } => ???                   // does NOT match: z would capture y
  case '{ (y: Int) => $f(y): Int } => ???           // HOAS pattern: f = '{ (y: Int) => y + 1 }

'{ ((x: Int) => x + 1).apply(2) } match
  case '{ ((y: Int) => $f(y): Int).apply($z: Int) } => Expr.betaReduce('{ $f($z) })   // '{ 2 + 1 }

import scala.language.experimental.quotedPatternsWithPolymorphicFunctions
x match
  case '{ [A] => (x: List[A]) => $y[A](x): Int } => '{ $y[Int](List(1, 2, 3)) }      // bounds on A not allowed yet
```

An *ours* example of the analysis we care about: list the cloud operations a closure performs.

```scala
def ops(body: Expr[Any])(using Quotes): List[String] = body match
  case '{ S3.get($b, $k) }    => List("s3:GetObject")
  case '{ S3.put($b, $k, $v) } => List("s3:PutObject")
  case _                       => Nil    // real code walks sub-trees: ExprMap or reflection
```

Under the hood, a quote pattern is elaborated into `ExprMatch[TypeBindings, Tup](tuplePattern)(using patternExpr)`, where each hole is a marker `pat[T](args)`. The matcher is the compiler's, exposed through `QuoteMatching` on `Quotes`, and it is available wherever a `Quotes` is, including at run time under staging ([§5.2](#52-runtime-staging-code-as-data-at-run-time)).

### 3.6 `ExprMap`: rewriting every sub-expression

```scala
object OptimizeIdentity extends ExprMap:
  def transform[T](e: Expr[T])(using Type[T])(using Quotes): Expr[T] =
    transformChildren(e) match
      case '{ identity($x) } => x
      case _ => e
```

`transform` receives the *expected* type at each position: `Some(1)` in `val x: Option[Int] = Some(1)` arrives as `Option[Int]`, so replacing it with `None` is type-safe. `ExprMap` reaches positions quoted patterns cannot, such as inside local class definitions.

### 3.7 TASTy reflection (`quotes.reflect`)

`Expr` is a black box. `quotes.reflect` opens the typed tree. Its guarantee is weaker: trees built here can fail at expansion time. The API follows one convention: `FooModule` holds the constructors and `unapply`, and `FooMethods` holds extension methods.

| Concept | Representative API |
| --- | --- |
| `Tree` / `Term` / `Statement` / `Definition` | `Apply`, `Select`, `Ident`, `Block`, `ValDef`, `DefDef`, `ClassDef`, `Inlined`, `Literal(IntConstant(n))`; `e.asTerm`, `t.asExprOf[T]` |
| `TypeRepr` | `AppliedType`, `TypeRef(prefix, sym)`, `TermRef`, `ConstantType`, `Refinement(parent, name, info)`, `AndType`, `OrType`, `MethodType`, `TypeBounds`; `TypeRepr.of[T]`, `tpe.asType match case '[t]` (back to quotes), `typeConstructorOf(classOf[X])` |
| `Symbol` | `declaredFields`, `declaredMethods`, `caseFields`, `children`, `flags`, `companionClass`, `baseClasses`, `pos`, `docstring`; compare definitions with `==` |
| Building | `Symbol.newVal`, `newMethod`, `newClass`, `newModule`, `freshName`; `newTypeAlias` and `newBoundedType` are `@experimental`. E.g. `Symbol.newVal(parent, name, TypeRepr.of[Int], Flags.EmptyFlags, Symbol.noSymbol)` then `ValDef(sym, rhs)` |
| `Flags` | Bit set: `ParamAccessor`, `Case`, `Inline`, `Given`, `Private`, … (`is`, `\|`, `&`) |
| `Implicits` | `search(tpe)`, `searchIgnoring(tpe)(syms*)` → `ImplicitSearchSuccess` / `Failure` |
| `Position` | `Position.ofMacroExpansion`: file, lines, columns, `sourceCode` |
| `report` | `error`, `errorAndAbort(msg, pos)`, `warning`, `info` |
| `Printer` | `TreeStructure`, `TreeShortCode`, `TreeAnsiCode`, `TypeReprStructure` |
| Traversal | `TreeAccumulator[X]`, `TreeTraverser`, `TreeMap` (rewrites), `ValDef.let`/`lets` |

```scala
// '{ val foo: Int = 0; foo + 1 }.asTerm is
// Block(List(ValDef(foo,Ident(Int),Literal(Constant(0)))),
//       Apply(Select(Ident(foo),+),List(Literal(Constant(1)))))
```

Pitfalls the guides call out:

| Pitfall | Detail |
| --- | --- |
| Symbols carry incomplete types | The symbol of `Outer[T].inner` is the same for every `T`, so the type must come from `TypeRepr.of[Outer[String]].memberType(sym)`, never from `sym.tree.tpe` |
| `Symbol.tree` may be missing | Exists only for code in the current run or compiled with `-Yretain-trees` (Magnolia needs this flag for case-class defaults), and never for Java symbols |
| Trees built here can be ill-typed | Unlike quotes, errors show up at expansion time; `-Xcheck-macros` and `-Ycheck:all` catch them early |
| Don't store `Quotes` in a field | Path-dependent `quotes.reflect` types then stop matching |

A macro that lists every method its argument calls **(sketch, extending the reference's accumulator)**:

```scala
inline def calls(inline body: Any): List[String] = ${ callsImpl('body) }

def callsImpl(body: Expr[Any])(using Quotes): Expr[List[String]] =
  import quotes.reflect.*
  val acc = new TreeAccumulator[List[String]]:
    def foldTree(xs: List[String], t: Tree)(owner: Symbol) = t match
      case Apply(fun, _) if fun.symbol.exists =>
        foldOverTree(fun.symbol.fullName :: xs, t)(owner)
      case _ => foldOverTree(xs, t)(owner)
  Expr(acc.foldTree(Nil, body.asTerm)(Symbol.spliceOwner).reverse.distinct)
  // a variant keyed on the receiver's type: s"${recv.tpe.widen.show}.$name" for Apply(Select(recv, name), _),
  // returned beside Printer.TreeStructure.show(tree)
```

`fun.symbol.fullName` (for example `S3.get`) is the operation's identity; an IAM derivation would map it to an action. The limit is the same as for any macro: it sees only the tree passed in, not the bodies of functions it calls that were compiled elsewhere (unless they are inline or `-Yretain-trees` kept them).

### 3.8 Building new definitions: `newClass`

Macros can define local classes and return them through a known interface. `newClass` is not marked `@experimental` on `main`:

```scala
// from the Symbol.newClass docs in Quotes.scala
val parents = List(TypeTree.of[Object], TypeTree.of[Foo])
def decls(cls: Symbol): List[Symbol] =
  List(Symbol.newMethod(cls, "foo", MethodType(Nil)(_ => Nil, _ => TypeRepr.of[Unit])))
val cls = Symbol.newClass(Symbol.spliceOwner, "myClass", parents.map(_.tpe), decls, selfType = None)
val fooDef = DefDef(cls.declaredMethod("foo").head, _ => Some('{ println("Calling foo") }.asTerm))
val clsDef = ClassDef(cls, parents, body = List(fooDef))
Block(List(clsDef), Typed(Apply(Select(New(TypeIdent(cls)), cls.primaryConstructor), Nil), TypeTree.of[Foo])).asExprOf[Foo]
```

The new class's type cannot escape the expansion. Callers see `Foo`, or `Foo` with a refinement if the macro is transparent.

### 3.9 Macro annotations (experimental)

`MacroAnnotation.transform` receives the annotated definition (and its companion) as reflect trees and returns a non-empty list of definitions: the transformed original, which must keep its symbol, plus any new siblings.

```scala
@experimental
class memoize extends MacroAnnotation:
  def transform(using Quotes)(definition: quotes.reflect.Definition,
                              companion: Option[quotes.reflect.Definition]): List[quotes.reflect.Definition] =
    import quotes.reflect.*
    definition match
      case DefDef(name, TermParamClause(param :: Nil) :: Nil, tpt, Some(rhsTree)) =>
        (param.tpt.tpe.asType, tpt.tpe.asType) match
          case ('[t], '[u]) =>
            val cacheSym = Symbol.newVal(Symbol.spliceOwner, Symbol.freshName(name + "Cache"),
              TypeRepr.of[concurrent.Map[t, u]], Flags.Private, Symbol.noSymbol)
            val cacheVal = ValDef(cacheSym, Some('{ concurrent.TrieMap.empty[t, u] }.asTerm))
            val newRhs =
              given Quotes = definition.symbol.asQuotes
              val cache = Ref(cacheSym).asExprOf[concurrent.Map[t, u]]
              '{ $cache.getOrElseUpdate(${ Ref(param.symbol).asExprOf[t] }, ${ rhsTree.asExprOf[u] }) }.asTerm
            List(cacheVal, DefDef.copy(definition)(name, TermParamClause(param :: Nil) :: Nil, tpt, Some(newRhs)))
      case _ =>
        report.error("Annotation only supported on `def` with a single argument"); List(definition)

@memoize def fib(n: Int): Int = if n <= 1 then n else fib(n - 1) + fib(n - 2)
```

Restrictions (from the source): every result has the same owner; a result cannot be a `type`; an annotated top-level class cannot emit top-level `def`/`val`; and **new definitions are not visible to user code**. That last rule rules out the main Scala 2 use (generating a companion's API). The docs also require `-Xcheck-macros -Ycheck:all` during development.

---

## 4. Runtime type reflection

### 4.1 What survives erasure

| Kept at run time | Lost |
| --- | --- |
| Class of each object; JVM generic *signatures* on declarations | Type arguments of values (`List[Int]` is `List`) |
| `Product.productElementNames`, `productArity`, `productElement(i)` | Unions (`Int \| String` is `Object`), intersections, singleton and literal types, refinements, opaque aliases |
| `Mirror` *instances* (companion objects with `ordinal`, `fromProduct`) | `Mirror`'s type members (compile-time only) |
| Enum `ordinal`, `values`, `valueOf` | Named tuple names (`NamedTuple` is an opaque alias of its values) |
| `.tasty` files next to class files (full typed trees, positions, docs) | Scala 2's runtime `TypeTag`: Scala 3 has no `scala-reflect` runtime universe |

### 4.2 `ClassTag`, `TypeTest`, `Typeable`

A `ClassTag[T]` checks only the class, so a pattern on it is unsound for `T = List[Int]`. `TypeTest[-S, T]` replaces it: an extractor returning `Option[s.type & T]` that the compiler inserts automatically for type tests on abstract types.

```scala
def f[T: Typeable]: Boolean = "abc" match
  case x: T => true
  case _    => false
f[String]  // true
f[Int]     // false

trait Peano:                                   // tests on abstract members, implemented by any representation
  type Nat; type Zero <: Nat; type Succ <: Nat
  given typeTestOfZero: TypeTest[Nat, Zero]
  given typeTestOfSucc: TypeTest[Nat, Succ]
```

The library decides what a type test means, so a representation-hiding type can provide an honest test. Any type test the compiler cannot back produces an unchecked warning.

### 4.3 Java reflection and `reflectiveSelectable`

`import scala.reflect.Selectable.reflectiveSelectable` lets a structural type such as `{ def close(): Unit }` dispatch with `getMethod` on the JVM. The mandatory import is deliberate, a signpost that the call is slow. Java reflection cannot see Scala-only structure (unions, opaque types, named-tuple names). It is not available on Scala Native or Scala.js, which offer only limited reflective instantiation **(unverified; not read for this page)**.

---

## 5. Runtime code and syntax reflection

### 5.1 TASTy Inspector: reflection over compiled programs

The same `quotes.reflect` API runs over `.tasty` files after compilation. That gives whole-program typed reflection to a tool, outside the compiler run and without the source:

```scala
import scala.quoted.*
import scala.tasty.inspector.*

class FindS3Calls extends Inspector:
  def inspect(using Quotes)(tastys: List[Tasty[quotes.type]]): Unit =
    import quotes.reflect.*
    for t <- tastys do
      new TreeTraverser:
        override def traverseTree(tree: Tree)(owner: Symbol): Unit = tree match
          case Apply(fun, _) if fun.symbol.fullName.startsWith("S3.") =>       // (sketch)
            println(s"${tree.pos.sourceFile.name}:${tree.pos.startLine} ${fun.symbol.fullName}")
            super.traverseTree(tree)(owner)
          case _ => super.traverseTree(tree)(owner)
      .traverseTree(t.ast)(Symbol.spliceOwner)

@main def run(files: String*) = TastyInspector.inspectTastyFiles(files.toList)(FindS3Calls())
```

This needs `scala3-tasty-inspector` and the compiler on the runtime classpath (`scala -with-compiler`). The CLI flags `-print-tasty` and `-decompile` show the same trees as text. Scala uses TASTy for separate compilation, the language server, and Scala 2.13 interoperability: the typed tree is the distribution format ([runtime.md](runtime.md#tasty-as-the-distribution-format)).

### 5.2 Runtime staging: code as data at run time

`scala.quoted.staging` embeds the compiler in the running program. Inside `run` or `withQuotes`, `Expr` values are real typed trees: they can be built, shown, matched with quoted patterns and `quotes.reflect`, then compiled and loaded.

```scala
import scala.quoted.*
given staging.Compiler = staging.Compiler.make(getClass.getClassLoader)

val power3: Double => Double = staging.run {
  val stagedPower3: Expr[Double => Double] = '{ (x: Double) => ${ unrolledPowerCode('x, 3) } }
  println(stagedPower3.show)            // ((x: scala.Double) => x.*(x.*(x)))
  stagedPower3
}
power3(2.0)                              // 8.0

val inspected: String = staging.withQuotes {         // (sketch) inspect without running
  val e = '{ (xs: List[Int]) => xs.map(_ + 1).map(_ * 2) }
  e match
    case '{ (ys: List[Int]) => $body(ys): List[Int] } => Printer.TreeStructure.show(body.asTerm)(using quotes)
}
```

`run[T](expr: Quotes ?=> Expr[T])(using Compiler): T` wraps the quote in a synthetic `RunInstance` class, compiles it, loads it with the given class loader and calls it. This works on the JVM only (`scala3-staging`, `-with-compiler`). `withQuotes` gives a `Quotes` to show code without running it. An ordinary closure stays opaque: staging reflects only code that was written as a quote. There is no `reflect(f)` for a plain `f: Int => Int`.

### 5.3 Hygiene and the level (phase) consistency principle

Quotes are hygienic: identifiers are symbolic references, so splicing cannot capture or rebind a name. If a quote typechecks, the code it generates typechecks. The reference now calls the staging rule *level consistency* (older papers say *phase consistency*). The level of a piece of code is the number of quotes around it minus the number of splices.

```scala
def badPower(x: Double, n: Int): Double =
  ${ unrolledPowerCode('x, n) }        // error: value of `n` not known yet (used one level lower)

def badPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  '{ power($x, n) }                    // error: local `n` may not exist in the next environment

def okPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  '{ power($x, ${ Expr(n) }) }         // lift by value through ToExpr[Int]
```

Its two rules: **local variables are used only at the level of their definition**, and **global definitions may be used at any level** (a reference to compiled code). The type rule says any generic `T` used one level higher needs a `Type[T]` (E202). Levels are checked after typing, in a separate phase; quoted code elaborates exactly like unquoted code. Scope extrusion (a quote leaked out of its splice by mutation or `run`) is caught at run time by `Scope` stacks under `-Xcheck-macros`, not statically.

The reference's soundness sketch ([simple-smp](https://docs.scala-lang.org/scala3/reference/metaprogramming/simple-smp.html), "symmetric metaprogramming") proves progress, substitution and preservation for a two-level calculus whose judgment `E1 ~ E2 |- t` keeps one environment per stage. It does not cover reflection or extrusion.

### 5.4 How quotes are compiled

A quote is *a serialized typed tree plus an environment of holes*, which is our closure format. The mechanics we would copy:

| Step | Mechanics |
| --- | --- |
| Splice normalization | Each level-1 splice becomes `${ <closed lambda>.apply(<quoted args>*) }`. Function references and assignments are eta-expanded (`'{ (y: Int) => x = $y }`) to fit |
| Type healing | `'{ List.empty[T] }` becomes `'{ type U = t.Underlying; List.empty[U] }`; `Underlying` acts as a type splice |
| Pickling | The closed quote body is serialized as TASTy bytes (in a string literal) with holes `<< idx; type; args >>` and type holes `<< idx; bounds >>`. Literals and non-generic types use cheaper encodings (`Expr(lit)`, `typeConstructorOf`) |
| Unpickling | `QuoteUnpickler.unpickleExpr(tasty, types, holes)` rebuilds the tree and fills each hole by calling one merged `(idx, args) => …` lambda |

### 5.5 Scala 3 staging vs our stages

| Scala 3 staging | Our design ([§8.1](../../design.md#81-three-stages), [§8.2](../../design.md#82-closure-serialization)) |
| --- | --- |
| Level 0 code builds a level 1 `Expr` | Deploy code builds a runtime closure |
| Local used across levels is an error; `Expr(v)` lifts via `ToExpr` | A capture must be `data` with a canonical codec; it becomes a binding |
| Global definitions usable at any level | Shipped code refers to definitions by hash |
| `Type[T]` carries an erased type to the next stage | We carry types by hash; nothing is erased |
| Quote pickled as TASTy with numbered holes + spliced args | Closure = (body hash, encoded captures) |
| Scope extrusion caught at run time | Must be a static check (the `cap` kind) |
| A macro may only call already compiled code; a source that calls an uncompiled macro is pushed to a later compilation round | Deploy code may only call definitions the store already holds; cycles between deploy and definition are errors |

---

## 6. DSL embedding in the ecosystem

### 6.1 Quill (ProtoQuill): SQL compiled from quoted Scala

Queries are `inline def`s. The `run` macro parses the inlined tree into Quill's AST and emits the SQL string at compile time. A query that is not fully inline becomes "dynamic" and is translated at run time instead.

```scala
import zio.quill.*
case class Person(firstName: String, lastName: String, age: Int)
val ctx = new PostgresJdbcContext(SnakeCase, "testPostgresDB"); import ctx.*

inline def adults = quote { query[Person].filter(p => p.age >= 18) }
inline def named(n: String) = quote { adults.filter(p => p.firstName == lift(n)) }
run(named("Joe"))     // SQL fixed at compile time; `lift` becomes a `?` bound at run time

inline def onlyJoes(p: Person) = p.firstName == "Joe"          // shared with ordinary Scala:
run(query[Person].filter(p => onlyJoes(p)))                    // SQL here
people.filter(p => onlyJoes(p))                                // a List filter there
```

User operators extend the parser with quoted patterns. The parser must live in a separately compiled module, which is the macro staging rule again:

```scala
case class CustomOperationsParser(root: Parser[Ast] = Parser.empty)(using Quotes) extends Parser.Clause[Ast]:
  def delegate: PartialFunction[Expr[?], Ast] =
    case '{ ($i: Int) ** ($j: Int) } => Infix(List("power(", " ,", ")"), List(astParse(i), astParse(j)), true, Quat.Value)
```

`filterByKeys(map)` and the Caliban integration produce SQL with `CASE WHEN ? THEN col ELSE null END` over every column, so a run-time column selection keeps one static, plan-cacheable query. Inline type classes (`Filterable[F]` with `inline` extension methods) let one definition target both `Query` and `List`.

### 6.2 Iron: refinement types from `inline`

`A :| C` is an opaque alias of `A`, so it costs nothing at run time. A constraint is a phantom type plus an inline `Constraint[A, C]`. Assigning a literal triggers a macro that evaluates `test` on the constant; anything not fully inlined is rejected with an explanation.

```scala
import io.github.iltotore.iron.*
import io.github.iltotore.iron.constraint.all.*

final class Greater[V]
given [V]: Constraint[Int, Greater[V]] with
  override inline def test(inline value: Int): Boolean = value > constValue[V]
  override inline def message: String = "Should be greater than " + stringValue[V]

type BucketName = DescribedAs[MinLength[3] & MaxLength[63] & Match["^[a-z0-9.-]+$"], "S3 bucket name"]
val b: String :| BucketName = "photos"            // checked at compile time
val y: Int :| Greater[5] = 3                       // -- Constraint Error -- Should be greater than 5
def parse(s: String): Either[String, String :| BucketName] = s.refineEither[BucketName]   // run time
```

Constraint algebra is type algebra: `C1 | C2` is OR, `C1 & C2` is AND, and `Not`, `ForAll`, `Exists`, `DescribedAs` are constraint constructors. Subsumption is a given-search proof built on `compiletime.ops`:

```scala
given [V1, V2](using V1 > V2 =:= true): (Greater[V1] ==> Greater[V2]) = Implication()
val x: Int :| Greater[5] = ...
val z: Int :| Greater[0] = x                  // accepted: 5 > 0 proved by the typer
```

`RefinedType[A, C]` adds an opaque newtype with smart constructors (`apply`, `option`, `either`, `applyUnsafe`). Error formatting can be configured (`-Diron.codeFormat`, `shortMessages`). The unfixable limit, in Iron's own words: "already-refined types cannot be tested at compile-time (unless proven by an `Implication`)". Iron's proof search covers only implications someone wrote by hand. No solver is involved.

### 6.3 Magnolia and Shapeless 3: derivation libraries

Magnolia reduces derivation to two methods:

```scala
object Print extends AutoDerivation[Print]:
  def join[T](ctx: CaseClass[Print, T]): Print[T] = value =>
    ctx.params.map(p => p.typeclass.print(p.deref(value))).mkString(s"${ctx.typeInfo.short}(", ",", ")")
  override def split[T](ctx: SealedTrait[Print, T]): Print[T] = value =>
    ctx.choose(value)(sub => sub.typeclass.print(sub.cast(value)))
```

Shapeless 3 is "type class derivation … generalized across kinds" (`*`, `* -> *`, `(* -> *) -> *`, `* -> * -> *`) and is built on polymorphic functions:

```scala
given monoidGen: [A] => (inst: K0.ProductInstances[Monoid, A]) => Monoid[A]:
  def empty: A = inst.construct([t] => (ma: Monoid[t]) => ma.empty)
  def combine(x: A, y: A): A = inst.map2(x, y)([t] => (mt: Monoid[t], t0: t, t1: t) => mt.combine(t0, t1))

case class OrderF[F[_]](item: F[String], quantity: F[Int]) derives FunctorK   // higher-kinded derivation
```

### 6.4 ZIO Schema: the structure as a value

ZIO Schema derives a `Schema[A]` *value* once, at compile time, and does everything else by interpreting it at run time: codecs (JSON, Protobuf, Avro, BSON, MessagePack, Thrift, XML), ordering, diff and patch, optics, generators, migration. This is the closest existing design to [§6.4](../../design.md#64-derivation)'s "derivation as ordinary code over reflected type descriptions".

```scala
final case class Person(name: String, age: Int) derives Schema
val dyn: DynamicValue = DynamicValue(Person("Alice", 42))          // self-describing value tree
dyn.toTypedValue[Employee]                                         // decodes by field names, ignores TypeId

val ast: MetaSchema = Schema[Person].ast        // the schema as plain, serializable data
val rebuilt: Schema[?] = ast.toSchema           // a GenericRecord schema on a receiver without Person
UserV1.schema.migrate(UserV2.schema)            // structural diff → Either[String, UserV1 => Either[String, UserV2]]
```

The docs are candid about the gaps, which are instructive for us:

| Gap | Detail |
| --- | --- |
| `Schema#serializable` | "does not work in the current version" |
| `migrate` | Returns `Right` for changes it cannot apply (an added field, an `Int` → `Double` change), and the resulting function then fails on every value |
| Unions | Pick the first member whose `isInstanceOf` succeeds, so `List[Int] \| List[String]` cannot work |
| Opaque types | Need a schema written by hand |
| Scaladoc | On Scala 3, becomes a `description` annotation, raw delimiters included |

A schema reflected and then reified (`ast` → `toSchema`) gives back the same *shape* but not the same type, which is exactly the law our §6.4 wants to state.

### 6.5 Kyo

Kyo's `Record` ([§2.4](#24-records-as-intersections-kyos-record)) is the strongest structural-record encoding in the ecosystem; its compile-time field iteration and `Tag` are described there.

### 6.6 scala-cli `using` directives

Build configuration lives in comments at the top of a source file, before any code. Here it is data, not metaprogramming, but it puts code and build in one file:

```scala
//> using scala 3.7
//> using dep dev.zio::zio-schema::1.7.5
//> using options -Xcheck-macros
//> using test.dep org.scalameta::munit::1.0.2
//> using options -coverage-out:${.}      // ${.} = this file's directory
```

Directives apply to the whole compilation scope, except the experimental `using target`, which applies per file.

---

## 7. Limits

### 7.1 Where the guarantees stop

| Layer | Guarantee | Hole |
| --- | --- | --- |
| Quotes and splices | Well-typed in → well-typed out; hygienic | Scope extrusion checked only at run time (`-Xcheck-macros`) |
| `quotes.reflect` | None beyond assertions | Ill-typed trees fail at expansion, or crash the compiler ("position not set", "unresolved symbols in pickling") |
| `Mirror` derivation | Types are precise | `fromProduct`/`ordinal` untyped; every deriver casts |
| `Selectable` | Accesses checked against the refinement | `selectDynamic` result is `asInstanceOf`'d, never checked |
| Match types | Reduction sound w.r.t. its disjointness facts | Stuck types; termination only by stack-overflow detection |
| `compiletime.ops` | Exact on literals | Nothing symbolic: `X + 0 =:= X` is not provable |
| Iron | Literal checks exact | Non-literals need run-time refinement or hand-written implications |
| Macros in general | Run in the compiler JVM | Not hermetic: may do I/O; results not cached by content |

### 7.2 What macros cannot do

| Cannot | Why / workaround |
| --- | --- |
| Run arbitrary code in a top-level splice | Only one call to a compiled static method; no splice inside a splice |
| Call a macro from the file that defines it | Suspension needs the implementation compiled first |
| Add definitions visible to user code | Macro annotations hide them; use `transparent` refinements or code generation instead |
| Introduce new named types to callers | Local classes cannot escape; only refinements of known types can |
| Change the typing of surrounding code | Only `transparent` expansions refine their own result type |
| See bodies compiled elsewhere | `Symbol.tree` only with `-Yretain-trees`; otherwise signatures only |
| Distinguish `Expr[T]` by `isInstanceOf` | Erasure; use `isExprOf` / quoted type patterns |
| Guarantee generated reflect trees typecheck | Only quotes are well-typed by construction |
| Stay deterministic | Macros are ordinary JVM code: they may read files, the clock, the network |

The last row matters most for us. Nothing makes a Scala macro hermetic, but our `comptime` must be ([§8.1](../../design.md#81-three-stages)).

### 7.3 Compile-time cost

| Cost | Detail |
| --- | --- |
| Code duplication | `inline` duplicates code at every call site. The derivation docs advise against calling `derived` recursively per child, and suggest summoning back the root instance instead. The `lazy val` of instances exists for recursive types |
| Recursion limits | 32 nested inlines by default, and the stack/"fuel" limit for match types (the error links to [compiling deeply nested code](https://docs.scala-lang.org/overviews/compiler-options/compiling-deeply-nested-code.html)) |
| Retyping | Transparent inlines expand during typing, so their bodies are retyped at every use |
| Separate compilation | A macro library forces it (Quill's parser module, suspension rounds) |
| Library claims | Magnolia claims it "incurs no significant time-penalty", and Shapeless 3 claims "dramatically improved" compile time over Shapeless 2. No numbers were published on the pages read |

### 7.4 Error messages

| Source | How |
| --- | --- |
| Inline | `compiletime.error("failed on: " + codeOf(p))`; `inline if` reports the non-constant condition with "This location is in code that was inlined at …" |
| Implicits | `@implicitNotFound("${F} cannot be tupled as ${G}")`; `summonInline` keeps it, `summonFrom` doesn't |
| Macros | `report.errorAndAbort(msg, expr)` points at the argument's position |
| Mirrors | Explains *why* a type isn't a product/sum |
| Match types | `Recursion limit exceeded … A recurring operation is (inner to outer): subtype LazyRef(Test.L[Int]) <:< Int` |
| Iron | Boxed `-- Constraint Error --` with value, message, and the inlining trace for non-constant inputs |

Errors raised inside derived code report the derivation site, not the field that caused the failure. Every library adds its own `DescribedAs`-style messages to compensate.

---

## 8. Scorecard

### 8.1 Mechanisms

| Mechanism | Strength | Cost |
| --- | --- | --- |
| Match types | Type functions with no new language | Stuck reductions, no unification, disjointness from class facts only |
| `inline` + `compiletime` | Typed, guaranteed, predictable expansion | A second, restricted language inside the first; code size grows |
| Quotes/splices | Hygienic, well-typed generation; one model for macros and staging | Levels are user-visible; extrusion checked at run time |
| `quotes.reflect` | Total access to typed trees | Loses the well-typedness guarantee; API is large and compiler-shaped |
| Mirrors + `derives` | Small, uniform derivation hook | Value side weakly typed; casts in every deriver |

### 8.2 Against Sam's goals

| Goal | Grade | Justification |
| --- | --- | --- |
| Dependent types | Partial | Path-dependent and singleton types, match types, dependent/polymorphic function types; no term-indexed families and no proofs (`compiletime.ops` evaluates literals only) |
| Mapped types | Partial | Values map well (`Tuple.Map`, `NamedTuple.Map`, `Selectable.Fields`); keys barely (six string operators, no case change, no union distribution) |
| Runtime type reflection | Partial | Erasure; only `ClassTag`/`TypeTest`/`Mirror` objects/`productElementNames` survive; full types only offline via TASTy files |
| Runtime code/syntax reflection | Partial | Quoted code is a typed tree at run time under staging (JVM only); ordinary closures are opaque; whole programs readable via the TASTy Inspector |
| Literal types | Strong | Every literal is a type, with arithmetic, comparison, regex match and `constValue` back to terms; soft widening in inference is the only friction |
| Derived structural types | Strong | `Mirror`, `NamedTuple.From`, `Selectable.Fields`, transparent macros building `Refinement`s, Kyo-style intersection records; the value side is trusted casts |

---

## 9. What we take, what we leave, questions for us

### What we take

- **One typed tree from source through distribution.** TASTy is the common input for the compiler, macros, staged quotes, the IDE, and offline tools. Our content-addressed store should play the same role, and reflection, closure shipping and the prover should all read the same tree ([§8.3](../../design.md#83-reflection), [§13.1](../../design.md#131-identity)).
- **Records derived from data types as a built-in operation.** `NamedTuple.From[T]` plus `Map`/`Concat`/`Zip` covers most of what [§6.2](../../design.md#62-type-level-computation)'s `Partial` needs. We make the row the primitive and the case class one way to name it ([§5.5](../../design.md#55-records-rows-unions-literals)).
- **Derivation from a structural description.** We keep it automatic for every `data` type ([§6.4](../../design.md#64-derivation)) and make the description well-typed on the value side so no deriver needs a cast.
- **Computed members from a type-level field set** (`Selectable.Fields`). This is the mechanism dataframe columns ([§11.5](../../design.md#115-dataframes-and-other-dsls)) and typed query builders need. Our version must not need the `asInstanceOf`: a row-typed record's field access should be total by construction.
- **Kyo's intersection encoding of records** (`"name" ~ String & "age" ~ Int`): order-independent, width subtyping for free, duplicate keys merging to unions. This is worth comparing directly with row types.
- **Quoted patterns (with HOAS and type variables) and `TreeAccumulator` as the model for analysing shipped code**, e.g. deriving the operations (and so the IAM policy) a closure performs. Analysis that yields well-typed pieces is what we want for IAM derivation and Domain rewriting ([§11.2](../../design.md#112-iam-from-effect-rows)). `ExprMap`'s "expected type at every position" is the right shape for a typed rewrite.
- **Iron's split:** compile-time checking for constants, `refineEither` at boundaries, `Implication` for subsumption. We keep the split and replace hand-written implications with SMT ([§6.1](../../design.md#61-refinements-and-dependent-types)).
- **ZIO Schema's reified schema** (`ast`, `DynamicValue`, `migrate`) as the model for [§6.4](../../design.md#64-derivation): derive a description once, interpret it everywhere. Its documented failures (`migrate` reporting success for steps it cannot apply, `serializable` broken) are the reason for our reflect/reify law and checked `migrate` declarations ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)).
- **Transparent expansion** as the one controlled way a compile-time computation may refine a type the caller sees.
- **Quill's "same code, two interpretations"** (`inline def onlyJoes` as SQL and as a `List` filter) as the pattern for handlers. One definition is run natively, compiled to SQL, or read by the prover.

### What we leave

- **Two languages for one job.** Scala's type-level language (match types, `ops`) is separate from its compile-time term language (`inline`), which is separate again from its macro language (quotes plus reflection). Our type-level functions are ordinary total functions, one language evaluated at `comptime` ([§6.2](../../design.md#62-type-level-computation), [§8.1](../../design.md#81-three-stages)).
- **Literal-only arithmetic.** `X + 0 =:= X` must be provable, by normalization or SMT, not only evaluated on constants.
- **Untyped value sides** (`fromProduct`, `selectDynamic`, `productIterator`) and the casts they force in every deriver.
- **Unrestricted `quotes.reflect` and runtime reflection.** We keep a quotes-only (well-typed) metaprogramming surface and put anything lower-level behind the trusted boundary; reflection is tracked ([§8.3](../../design.md#83-reflection)).
- **Non-hermetic macros.** Macros that do I/O and run without caching are incompatible with content-addressed builds.
- **Run-time-only staging (JVM, embedded compiler)**, and reflection that reaches only quoted code. Our requirement is that every closure is reflectable ([§8.3](../../design.md#83-reflection)).
- **Macro annotations whose output user code cannot see**, a restriction caused by Scala's typing order. That order shouldn't constrain our syntax-extension design ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)).

### Questions for us

1. Is a record type a row (`{ name: Text, ..R }`), an intersection of singleton-keyed fields (Kyo), or a named tuple (ordered)? Ordering decides whether `{a, b} == {b, a}`, and therefore canonical hashing ([§5.5](../../design.md#55-records-rows-unions-literals)).
2. Which type-level string operations are primitive? Scala's six (`+`, `Length`, `Substring`, `Matches`, `CharAt`, comparisons) cannot express `Capitalize`. If type-level functions are ordinary total functions, the whole `Text` library is available. Does that slow down typechecking?
3. Should quoted patterns be the *only* way to analyze code, with tree-level reflection reserved for the compiler? HOAS patterns already cover closure bodies, but not definitions in other modules unless their trees are retained. Our store always retains them.
4. Reflection on shipped closures: a closure's body is in the store by hash, so `reflect(f)` can return a typed tree as TASTy Inspector does. Is that a `Reflect` effect ([open question 2](../../design.md#open-question-2-reflection)), and does staging's "only quoted code" restriction become "only code whose type says `code`"?
5. Should `migrate` between schema versions be derived, as ZIO Schema does (and gets wrong), or declared and checked, as our §5.1 has it? A middle ground: derive a candidate and require the user to confirm the steps it cannot prove total.
6. Do we need a `transparent` marker at all, or does every `comptime` function refine its result type? Scala keeps opaque inlines so that typing stays modular. We have the same concern for `sig_hash` early cutoff ([§9.3](../../design.md#93-caching-and-early-cutoff)).
7. Typed DOM ([§11.4](../../design.md#114-typed-dom)) needs exact literal trees. Scala's named-tuple and refinement types grow the same way. What do Scala error messages look like when such a type is large? Nothing we read shows abbreviation.
8. Macro compilation rounds (suspend until the macro is compiled) is how Scala orders definition before use. Is our equivalent "a `comptime` call may only reference definitions already in the store", making cycles impossible by construction ([§8.1](../../design.md#81-three-stages))?

---

## Sources

Read in full on 2026-12-20 from `scala/scala3` `main` (`docs/_docs/reference/**`, nightly of the 3.10 reference) unless noted.

- Metaprogramming: [overview](https://docs.scala-lang.org/scala3/reference/metaprogramming.html), [inline](https://docs.scala-lang.org/scala3/reference/metaprogramming/inline.html), [compiletime-ops](https://docs.scala-lang.org/scala3/reference/metaprogramming/compiletime-ops.html), [macros](https://docs.scala-lang.org/scala3/reference/metaprogramming/macros.html), [macros-spec](https://docs.scala-lang.org/scala3/reference/metaprogramming/macros-spec.html), [staging](https://docs.scala-lang.org/scala3/reference/metaprogramming/staging.html), [reflection](https://docs.scala-lang.org/scala3/reference/metaprogramming/reflection.html), [tasty-inspect](https://docs.scala-lang.org/scala3/reference/metaprogramming/tasty-inspect.html), [simple-smp](https://docs.scala-lang.org/scala3/reference/metaprogramming/simple-smp.html)
- Derivation and structure: [derivation](https://docs.scala-lang.org/scala3/reference/contextual/derivation.html), [derivation-macro](https://docs.scala-lang.org/scala3/reference/contextual/derivation-macro.html), [type-classes](https://docs.scala-lang.org/scala3/reference/contextual/type-classes.html), [multiversal-equality](https://docs.scala-lang.org/scala3/reference/contextual/multiversal-equality.html), [structural-types](https://docs.scala-lang.org/scala3/reference/changed-features/structural-types.html), [structural-types-spec](https://docs.scala-lang.org/scala3/reference/changed-features/structural-types-spec.html), [named-tuples](https://docs.scala-lang.org/scala3/reference/other-new-features/named-tuples.html), [type-test](https://docs.scala-lang.org/scala3/reference/other-new-features/type-test.html), [matchable](https://docs.scala-lang.org/scala3/reference/other-new-features/matchable.html)
- Types: [match-types](https://docs.scala-lang.org/scala3/reference/new-types/match-types.html), [dependent-function-types](https://docs.scala-lang.org/scala3/reference/new-types/dependent-function-types.html), [polymorphic-function-types](https://docs.scala-lang.org/scala3/reference/new-types/polymorphic-function-types.html)
- Experimental: [quoted-patterns-with-polymorphic-functions](https://docs.scala-lang.org/scala3/reference/experimental/quoted-patterns-with-polymorphic-functions.html), [tupled-function](https://docs.scala-lang.org/scala3/reference/experimental/tupled-function.html), [erased-defs](https://docs.scala-lang.org/scala3/reference/experimental/erased-defs.html). There is no reference page for macro annotations (`experimental/macro-annotations.md` does not exist on `main`); the scaladoc in the source was read instead.
- Error codes: [E179](https://docs.scala-lang.org/scala3/reference/error-codes/E179.html), [E182](https://docs.scala-lang.org/scala3/reference/error-codes/E182.html), [E191](https://docs.scala-lang.org/scala3/reference/error-codes/E191.html), [E202](https://docs.scala-lang.org/scala3/reference/error-codes/E202.html)
- Library sources on `main`: [NamedTuple.scala](https://github.com/scala/scala3/blob/main/library/src/scala/NamedTuple.scala), [Tuple.scala](https://github.com/scala/scala3/blob/main/library/src/scala/Tuple.scala), [Selectable.scala](https://github.com/scala/scala3/blob/main/library/src/scala/Selectable.scala) (note: `type Fields` is not declared there; the compiler treats it specially), [MacroAnnotation.scala](https://github.com/scala/scala3/blob/main/library/src/scala/annotation/MacroAnnotation.scala), [compiletime/ops/int.scala](https://github.com/scala/scala3/blob/main/library/src/scala/compiletime/ops/int.scala), [ops/string.scala](https://github.com/scala/scala3/blob/main/library/src/scala/compiletime/ops/string.scala), [ops/any.scala](https://github.com/scala/scala3/blob/main/library/src/scala/compiletime/ops/any.scala), [ops/boolean.scala](https://github.com/scala/scala3/blob/main/library/src/scala/compiletime/ops/boolean.scala), [quoted/Expr.scala](https://github.com/scala/scala3/blob/main/library/src/scala/quoted/Expr.scala), [quoted/ToExpr.scala](https://github.com/scala/scala3/blob/main/library/src/scala/quoted/ToExpr.scala), [quoted/Quotes.scala](https://github.com/scala/scala3/blob/main/library/src/scala/quoted/Quotes.scala) (searched for `Refinement`, `newClass`, `newTypeAlias`, `Implicits`, and the `@experimental` markers; not read end to end, since it is 6,200 lines), [internals/debug-macros.md](https://github.com/scala/scala3/blob/main/docs/_docs/internals/debug-macros.md)
- Scala 3 macros guide (`scala/docs.scala-lang`, `_overviews/scala3-macros`): [index](https://docs.scala-lang.org/scala3/guides/macros/), [inline](https://docs.scala-lang.org/scala3/guides/macros/inline.html), [macros](https://docs.scala-lang.org/scala3/guides/macros/macros.html), [quotes](https://docs.scala-lang.org/scala3/guides/macros/quotes.html), [reflection](https://docs.scala-lang.org/scala3/guides/macros/reflection.html), [best-practices](https://docs.scala-lang.org/scala3/guides/macros/best-practices.html), [faq](https://docs.scala-lang.org/scala3/guides/macros/faq.html), [other-resources](https://docs.scala-lang.org/scala3/guides/macros/other-resources.html); [TASTy overview](https://docs.scala-lang.org/scala3/guides/tasty-overview.html)
- Quill: [zio-protoquill README](https://github.com/zio/zio-protoquill) (full)
- Iron (`Iltotore/iron`, `docs/_docs`): [overview](https://iltotore.github.io/iron/docs/overview.html), getting-started, reference/iron-type, reference/constraint, reference/refinement, reference/implication, reference/newtypes, reference/config, comparison-refined
- Magnolia: [README, scala3 branch](https://github.com/softwaremill/magnolia/tree/scala3)
- Shapeless 3: [README](https://github.com/typelevel/shapeless-3)
- ZIO Schema (`zio/zio-schema`, `docs/`): index, motivation, automatic-schema-derivation, basic-building-blocks, how-to/scala-3, how-to/custom-deriver, operations/dynamic-data-representation, operations/schema-migration, operations/serialization-of-the-schema-itself, derivations/optics-derivation ([site](https://zio.dev/zio-schema/))
- Kyo: [kyo-data README](https://github.com/getkyo/kyo/blob/main/kyo-data/README.md) ("Records and named fields" read in full; the rest skimmed), [Record.scala](https://github.com/getkyo/kyo/blob/main/kyo-data/shared/src/main/scala/kyo/Record.scala) (first 120 lines)
- scala-cli: [using directives guide](https://scala-cli.virtuslab.org/docs/guides/introduction/using-directives), [directives reference](https://scala-cli.virtuslab.org/docs/reference/directives) (section list)
- Papers: Stucki, Biboudis, Odersky, *A practical unification of multi-stage programming and macros* (GPCE 2018); Stucki, Brachthäuser, Odersky, *Multi-stage programming with generative and analytical macros* (GPCE 2021, https://dl.acm.org/doi/10.1145/3486609.3487203); Stucki, *Scalable Metaprogramming in Scala 3* (PhD thesis, https://infoscience.epfl.ch/record/299370); *Semantics-preserving inlining for metaprogramming* (Scala 2020, https://dl.acm.org/doi/10.1145/3426426.3428486)
- Background, not re-read: [../../design.md](../../design.md); [../../concepts.md](../../concepts.md)
- Not verified: Scala.js/Native reflection support ([§4.3](#43-java-reflection-and-reflectiveselectable)), and all code marked **(sketch)** or *ours*.
