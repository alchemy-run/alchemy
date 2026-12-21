# Scala 3

> A statically typed language that fuses object-oriented and functional programming on one type system (DOT, the calculus of path-dependent types), and lets the compiler do much of the writing: it infers terms (`given`/`using`), computes types (match types, `inline`), and generates typed code (quotes and splices).

Made by the `scala/scala3` project (EPFL's LAMP lab and the Scala Center, with industry maintainers) · Scala 3.0 in May 2021 (Scala itself dates from 2004); current release 3.10.1 (2026-11-11), with 3.9 and 3.3 as long-term-support lines · runs on the JVM (JDK 17+), on JavaScript and WebAssembly through Scala.js, and natively through Scala Native (LLVM) · mature and widely used; capture checking, safe mode and several other features shown below are experimental.

Snippets are labelled **(real)** when copied or lightly abridged from the Scala 3 reference or a page in this folder, and **(sketch)** when written for this page and not compiled.

## The pitch in one program

A typed expression language in 30 lines: one `enum` declares a GADT (a data type whose cases fix its type parameter), extension methods give it operators, a type class prints results, and the evaluator needs no casts. **(sketch)**

```scala
enum Expr[A]:                                         // one construct for enums, ADTs and GADTs
  case Lit(n: Int)                                     extends Expr[Int]
  case Flag(b: Boolean)                                extends Expr[Boolean]
  case Add(l: Expr[Int], r: Expr[Int])                 extends Expr[Int]
  case Less(l: Expr[Int], r: Expr[Int])                extends Expr[Boolean]
  case If[T](c: Expr[Boolean], t: Expr[T], e: Expr[T]) extends Expr[T]
import Expr.*

extension (l: Expr[Int])                              // operators added from outside the type
  def +(r: Expr[Int]): Expr[Int]     = Add(l, r)
  def <(r: Expr[Int]): Expr[Boolean] = Less(l, r)

def eval[A](e: Expr[A]): A = e match                  // each case refines A
  case Lit(n)      => n                               // here A = Int
  case Flag(b)     => b                               // here A = Boolean
  case Add(l, r)   => eval(l) + eval(r)
  case Less(l, r)  => eval(l) < eval(r)
  case If(c, t, f) => if eval(c) then eval(t) else eval(f)

trait Show[A]:                                        // a type class
  extension (a: A) def show: String
given Show[Int]:
  extension (n: Int) def show = n.toString
given Show[Boolean]:
  extension (b: Boolean) def show = if b then "yes" else "no"

def run[A: Show](e: Expr[A]): String = eval(e).show   // `A: Show` asks the compiler for an instance
@main def demo() =
  println(run(If(Lit(1) + Lit(2) < Lit(4), Lit(10), Lit(20))))  // 10
  println(run(Lit(3) < Lit(2)))                                  // no
  // If(Flag(true), Lit(1), Flag(false))   rejected: Expr[Boolean] is not an Expr[Int]
```

`eval` returns an `Int` in one branch and a `Boolean` in another, and the type checker accepts both because matching on `Lit` teaches it that `A` is `Int` there. `run` never mentions which `Show` to use: the compiler finds the `given` for the result type and passes it. The syntax is indentation-based, but every `:` block could be braces instead. In Java or TypeScript the evaluator needs casts or a visitor; in Haskell the type class part is the same, but the operators could not be added to a type defined elsewhere without a wrapper.

## What makes it different

### The compiler fills in arguments: `given`, `using`, `derives`

A `given` is the canonical value of a type; a `using` parameter is one the compiler supplies; `derives` asks the compiler to build an instance from the type's structure. This is how Scala does type classes, dependency passing and configuration, and it is the feature users meet daily. **(real, reference: givens, context-bounds)**

```scala
trait Ord[T]:
  def compare(x: T, y: T): Int
  extension (x: T) def < (y: T) = compare(x, y) < 0

given intOrd: Ord[Int]:
  def compare(x: Int, y: Int) = if x < y then -1 else if x > y then +1 else 0
given listOrd: [T: Ord] => Ord[List[T]]:            // a conditional instance (3.6+ syntax)
  def compare(xs: List[T], ys: List[T]): Int = ???

def max[T](x: T, y: T)(using ord: Ord[T]): T = if ord.compare(x, y) < 0 then y else x

max(List(1, 2), List(1, 3))                          // finds listOrd(using intOrd)
enum Color derives CanEqual { case Red, Green }      // a derived instance
```

The compiler built `listOrd(using intOrd)` from the types alone. When no instance exists the error names the missing type (`No given instance of type Ord[...] was found`), not why the search failed ([type-system](type-system.md#polymorphism-given-using-extensions)).

### Unions, intersections and literal types are first-class

`A | B` and `A & B` are types you can write anywhere, every literal is its own type, and a match over a union is checked for exhaustiveness. **(real, reference: union-types; type-system page)**

```scala
case class UserName(name: String)
case class Password(hash: Int)

def help(id: UserName | Password) = id match
  case UserName(name) => lookupName(name)
  case Password(hash) => lookupPassword(hash)      // drop this case: warning "match may not be exhaustive"

def f(x: Resettable & Growable[String]) = { x.reset(); x.add("first") }

val m: "GET" = "GET"                                // a literal type
val c = if cond then 1 else "hello"                 // inferred Int | String
```

The surprise for TypeScript users: a union produced by `if` is widened to the common parent class unless that parent is `transparent` or you annotate the type ([type-system](type-system.md#how-unions-are-inferred-and-widened)).

### Opaque types: a newtype that costs nothing

Inside its defining scope an opaque type is its representation; outside it is abstract. There is no wrapper object at run time. **(real, reference: opaques)**

```scala
object Access:
  opaque type Permissions = Int
  opaque type Permission <: Permissions = Int       // exposed subtyping, chosen by the author
  val Read: Permission  = 1
  val Write: Permission = 2
  extension (x: Permissions) def & (y: Permissions): Permissions = x | y
val p: Access.Permissions = Access.Read & Access.Write   // ok
val i: Int = Access.Read                                  // rejected: Permission is not an Int out here
```

The type checker enforced the abstraction; the bytecode holds plain `int`s.

### Types compute: match types and `compiletime.ops`

A match type is a function from types to types, reduced by the type checker. Literal types support arithmetic and string operations. **(real, reference: match-types, compiletime-ops)**

```scala
type Elem[X] = X match
  case String      => Char
  case Array[t]    => t
  case Iterable[t] => t

type Concat[Xs <: Tuple, +Ys <: Tuple] <: Tuple = Xs match
  case EmptyTuple => Ys
  case x *: xs    => x *: Concat[xs, Ys]

import scala.compiletime.ops.int.*
val seven: 1 + 2 * 3 = 7            // checked by the type checker; `= 8` is a type mismatch
```

`Elem[String]` reduces to `Char` at compile time. When the checker cannot prove which case applies (`Elem[X]` for an unknown `X`) the type stays "stuck" rather than guessing ([metaprogramming](metaprogramming.md#12-match-types-as-type-functions)).

### `inline`, quotes and splices: typed metaprogramming

`inline` expands a definition at every call site, guaranteed. A macro is an `inline def` whose body splices (`${ ... }`) code built from quotes (`'{ ... }`), and a well-typed quote always produces well-typed code. **(real, reference: inline, macros)**

```scala
transparent inline def toInt(n: Nat): Int = inline n match
  case Zero     => 0
  case Succ(n1) => toInt(n1) + 1
val two: 2 = toInt(Succ(Succ(Zero)))                // the result type is the literal 2

import scala.quoted.*
inline def powerMacro(x: Double, inline n: Int): Double = ${ powerCode('x, 'n) }

def powerCode(x: Expr[Double], n: Expr[Int])(using Quotes): Expr[Double] =
  n match
    case Expr(m) => unrolledPowerCode(x, m)         // n known at compile time: unroll
    case _       => '{ power($x, $n) }              // otherwise call an ordinary `power` at run time
def unrolledPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  if n == 0 then '{ 1.0 } else '{ $x * ${ unrolledPowerCode(x, n - 1) } }
```

`powerMacro(y, 3)` compiles to `y * (y * (y * 1.0))`. Using a local `n` inside the quote instead of splicing it is a compile error ("level consistency"). All of this reads and writes TASTy, the typed tree the compiler also ships next to every class file ([metaprogramming](metaprogramming.md#53-hygiene-and-the-level-phase-consistency-principle)).

### Records derived from data: named tuples and `Selectable.Fields`

Since 3.7, `(name: String, age: Int)` is a type, `NamedTuple.From[T]` derives one from a case class, and a `Selectable` can expose those fields as typed members without a macro. **(real, reference: named-tuples; metaprogramming page)**

```scala
type Person = (name: String, age: Int)
val bob: Person = (name = "Bob", age = 33)
bob.age                                              // 33
bob match { case (age = a) => a }                    // named, partial pattern

case class City(zip: Int, name: String, population: Long)
trait Q[T] extends Selectable:                        // a typed query builder
  type Fields = NamedTuple.Map[NamedTuple.From[T], Q]
  def selectDynamic(fieldName: String) = ???
val city: Q[City] = ???
city.population                                      // : Q[Long];  city.populaton is a compile error
```

The field list was computed from `City` at compile time; the run-time side is a `selectDynamic` call and a cast the compiler trusts ([metaprogramming](metaprogramming.md#23-computed-fields-selectablefields)).

### Context functions turn ambient context into a type

`A ?=> B` is a function whose argument is passed implicitly, so a builder DSL can pass its current node without naming it. **(sketch, abridged from reference: context-functions)**

```scala
class Table { val rows  = collection.mutable.ArrayBuffer[Row]() }
class Row   { val cells = collection.mutable.ArrayBuffer[String]() }

def table(init: Table ?=> Unit): Table = { given t: Table = Table(); init; t }
def row(init: Row ?=> Unit)(using t: Table): Unit = { given r: Row = Row(); init; t.rows += r }
def cell(s: String)(using r: Row): Unit = r.cells += s

table:
  row:
    cell("top left"); cell("top right")
```

Calling `cell` outside a `row` block is a compile error: there is no `Row` given in scope.

### Two layouts for one grammar

Every brace that follows a keyword is optional; indentation can replace it, and `end` markers close long regions. The compiler can rewrite one style into the other (`-rewrite -indent` / `-no-indent`). Newcomers from Scala 2 meet this first. **(real, reference: indentation, control-syntax)**

```scala
object Main:                       // indentation-based
  def sign(x: Int): String =
    if x < 0 then "negative"
    else if x == 0 then "zero"
    else "positive"
  end sign

  val ys = xs.map: x =>
    x + 1
```

```scala
object Main {                      // the same program with braces
  def sign(x: Int): String = {
    if (x < 0) "negative"
    else if (x == 0) "zero"
    else "positive"
  }

  val ys = xs.map { x =>
    x + 1
  }
}
```

Both parse to the same tree; a badly aligned `else` in the first is an error ("does not align correctly").

### Capabilities in types (experimental)

With `import language.experimental.captureChecking`, `T^` is a `T` that holds capabilities, `A -> B` is a pure function, and a scoped capability cannot escape its scope. **(real, reference: capture-checking/basics, with the compiler output)**

```scala
import language.experimental.captureChecking

def usingLogFile[T](op: FileOutputStream^ => T): T =
  val f = FileOutputStream("log"); val r = op(f); f.close(); r

val xs = usingLogFile { f => List(1, 2, 3).map { x => f.write(x); x * x } }  // ok: used inside
val later = usingLogFile { f => () => f.write(0) }                           // rejected:
//  Found:    (f: FileOutputStream^'s1) ->'s2 () ->{f} Unit
//  Required: FileOutputStream^ => () ->'s3 Unit
//  Note that capability f cannot be included in outer capture set 's3.
```

The checker rejected a closure that would use the file after it is closed. Its syntax (`cap` became `any` in 2026, reach capabilities were dropped in 3.10) is still moving ([effects](effects.md#capture-checking)).

### One source, three back ends

The same source compiles to JVM class files, to JavaScript or WebAssembly (Scala.js 1.22, Wasm stable since 2026), and to native code (Scala Native 0.5.14), each starting from TASTy. **(real, from [runtime](runtime.md) and Scala Native interop docs)**

```scala
@js.native @JSImport("bar.js", "Foo")                 // Scala.js: a JavaScript class
class Foobaz extends js.Object

@extern object libc:                                   // Scala Native: a C function
  def malloc(n: CSize): Ptr[Byte] = extern
```

Java libraries are called directly on the JVM; JavaScript and C need these facades.

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| ADTs, GADTs, type classes and objects in one language | `enum`, traits and `given` share one type system | Two paradigms to learn; many ways to write one thing |
| Libraries that read like built-in syntax | Extension methods, infix operators, context functions, `:` blocks | Code whose meaning depends on what is imported |
| Type-level guarantees (refinements, typed queries, records) | Literal, union and match types, `inline`, opaque types | Error messages over large computed types; compile time |
| Metaprogramming that cannot produce ill-typed code | Quotes and splices over TASTy | `quotes.reflect` gives that guarantee up; macros are not hermetic |
| The JVM ecosystem, plus JS, Wasm and native | Java interop, Scala.js, Scala Native | JVM erasure, GC, start-up time; back ends differ at the edges |
| Effects tracked as capabilities (experimental) | Capture checking | Experimental syntax still changing |

## Where it falls short

- Implicit resolution is non-local and its priority rules changed in 3.5 and 3.7, so "which given won?" can be hard to answer ([type-system](type-system.md#polymorphism-given-using-extensions)).
- Types are erased on the JVM: unions, literal types and type arguments vanish at run time, and patches like `TypeTest` and `Matchable` fill the gaps ([metaprogramming](metaprogramming.md#41-what-survives-erasure)).
- Three separate compile-time languages (match types, `inline`, quotes plus reflection), with type-level arithmetic only on literals ([metaprogramming](metaprogramming.md#71-where-the-guarantees-stop)).
- Macros run arbitrary JVM code, cannot add definitions user code can see, and must be compiled before the file that uses them ([metaprogramming](metaprogramming.md#72-what-macros-cannot-do)).
- Derivation casts on its value side (`fromProduct`, `selectDynamic`), so the trust boundary is inside every deriver ([metaprogramming](metaprogramming.md#21-mirror-as-the-structural-description)).
- Capture and separation checking are experimental, with a new vocabulary (`any`, `fresh`, `.rd`, `consume`) and a standard library only partly annotated ([memory](memory.md#17-what-it-costs-the-programmer)).
- Memory is a tracing GC on every target; nothing in the language frees memory or rules out data races ([memory](memory.md#13-what-can-still-go-wrong)).

## Try reading this

A small order-report tool in the style of real Scala 3 code: a `scala-cli` header, an opaque type, an `enum`, `Either` for errors in a `for` comprehension, a `given Ordering`, extension methods, and a MUnit test. **(sketch)**

```scala
//> using scala 3.10.1
//> using test.dep org.scalameta::munit::1.0.2
package shop

import scala.util.Try

object Money:
  opaque type Cents = Long                  // transparent only inside Money
  object Cents:
    def apply(c: Long): Cents = c
  extension (c: Cents)
    def +(d: Cents): Cents = c + d
    def show: String = f"$$${c / 100}%d.${c % 100}%02d"
  given Ordering[Cents] = Ordering.Long
import Money.*

enum Status derives CanEqual:
  case Open, Paid, Refunded
final case class Order(id: String, customer: String, total: Cents, status: Status)

enum ParseError:
  case WrongArity(line: Int, fields: Int)
  case BadNumber(line: Int, text: String)
  case UnknownStatus(line: Int, text: String)

def parseLine(n: Int, line: String): Either[ParseError, Order] =
  line.split(',').map(_.trim).toList match
    case List(id, customer, amount, status) =>
      for
        cents <- amount.toLongOption.toRight(ParseError.BadNumber(n, amount))
        st    <- Try(Status.valueOf(status)).toOption.toRight(ParseError.UnknownStatus(n, status))
      yield Order(id, customer, Cents(cents), st)
    case fields => Left(ParseError.WrongArity(n, fields.length))

def report(orders: List[Order]): List[(String, Cents)] =
  orders
    .filter(_.status == Status.Paid)
    .groupMapReduce(_.customer)(_.total)(_ + _)
    .toList
    .sortBy((_, total) => total)(using Ordering[Cents].reverse)

@main def run(path: String): Unit =
  val lines = scala.io.Source.fromFile(path).getLines().toList
  val (errors, orders) = lines.zipWithIndex.map((l, i) => parseLine(i + 1, l)).partitionMap(identity)
  errors.foreach(e => Console.err.println(s"skipped: $e"))
  for (customer, total) <- report(orders) do println(s"$customer\t${total.show}")

// a second file, ReportSuite.test.scala (scala-cli treats *.test.scala as tests)
package shop
class ReportSuite extends munit.FunSuite:
  test("paid orders are summed per customer, largest first"):
    val orders = List("1,ann,250,Paid", "2,bob,900,Paid", "3,ann,800,Paid", "4,bob,5,Open")
      .zipWithIndex.flatMap((l, i) => parseLine(i, l).toOption)
    assertEquals(report(orders).map(_._1), List("ann", "bob"))
    assertEquals(parseLine(9, "x,y,z"), Left(ParseError.WrongArity(9, 3)))
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code: lexical rules, literals, declarations, types, patterns, operators, metaprogramming, experimental forms |
| [assessment](assessment.md) | The research assessment: what Scala 3 is, what to take and leave, open questions, full source list |
| [type-system](type-system.md) | Enums and GADTs, literal and union types and how they widen, named tuples, type lambdas, polymorphic and dependent functions, givens, opaque types, erased evidence, capture sets, null safety, soundness holes |
| [metaprogramming](metaprogramming.md) | Match types and `compiletime.ops`, tuples and named tuples, `Mirror` derivation, `Selectable`, `inline`, macros, quoted patterns, TASTy reflection, staging, Quill, Iron, Magnolia, ZIO Schema, Kyo, limits |
| [effects](effects.md) | Capture checking as an effect system: escape checking, capability classes and classifiers, `CanThrow`, Caprese, safe mode |
| [runtime](runtime.md) | The JVM, Scala.js and Scala Native back ends, interop, TASTy as the distribution format |
| [memory](memory.md) | Garbage collectors, value classes and opaque types, escape analysis, capture and separation checking as ownership, resources, continuations, concurrency, Scala Native's unmanaged memory |
