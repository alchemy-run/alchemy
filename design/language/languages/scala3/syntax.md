# Scala 3: syntax

Describes Scala 3.10.1 (released 2026-11-11), with experimental and preview forms marked, as of 2026-12-20.
Checked against the [Scala 3 syntax summary](https://docs.scala-lang.org/scala3/reference/syntax.html) (stable grammar), its companion [internals/syntax.md](https://github.com/scala/scala3/blob/main/docs/_docs/internals/syntax.md) (the parser's grammar, including experimental forms), the [language specification](https://github.com/scala/scala3/tree/main/docs/_spec) and the [reference](https://docs.scala-lang.org/scala3/reference/), all read from `scala/scala3` `main`.

Blocks are labelled **(real)** when copied or abridged from the reference or specification; every unlabelled block is a **(sketch)** composed from documented forms. Nothing here was compiled. "Experimental" forms need a `scala.language.experimental.*` import or `-experimental`; "preview" forms need `-preview`. Back to the [overview](overview.md); design notes are on [type-system](type-system.md) and [metaprogramming](metaprogramming.md).

---

## 1. Lexical structure

### Comments

```scala
// line comment
/* block comment /* nested comments are allowed */ still a comment */
/** Scaladoc: attached to the next definition.
  * @param x the input
  * @return  its successor
  */
def succ(x: Int): Int = x + 1
//> using scala 3.10.1      // a scala-cli directive: an ordinary comment to the compiler, read by the build tool
```

### Identifiers **(real, lexical grammar)**

```ebnf
op       ::=  opchar {opchar}                      -- + ++ :: <=> ->
varid    ::=  lower idrest                         -- x  map  _tmp
alphaid  ::=  upper idrest | varid                 -- Foo  foo
idrest   ::=  {letter | digit} [‘_’ op]            -- unary_!  empty_?
id       ::=  plainid | ‘`’ { charNoBackQuoteOrNewline | escapeSeq } ‘`’
opchar   ::=  ‘!’ | ‘#’ | ‘%’ | ‘&’ | ‘*’ | ‘+’ | ‘-’ | ‘/’ | ‘:’ | ‘<’ | ‘=’ | ‘>’ | ‘?’ | ‘@’ | ‘\’ | ‘^’ | ‘|’ | ‘~’
              and Unicode categories Sm, So
```

```scala
val count = 1; val Count = 2          // case matters: in patterns, lowercase binds, uppercase refers
val `type` = "kw"                     // backquotes make any string an identifier (also Java names like `yield`)
def ::(x: Int) = ???                  // an operator identifier
def isEmpty_? = true                  // letters, then `_`, then operator characters
val π = 3.14159                       // Unicode letters are letters
// `$` is reserved for compiler-generated names; `_` alone is not an identifier
```

Conventions (not enforced): `camelCase` for values and methods, `UpperCamelCase` for types, classes, objects and enum cases, `UPPER` rarely.

### Layout: optional braces, semicolons, `end`

Semicolons are inferred at line ends where a statement can end. Any keyword that can be followed by `{` can instead be followed by an indented block; class, object, trait, enum, given and package bodies use `:` and an indented block. **(real, reference: indentation)**

```ebnf
 <<< ts >>>   ::=  ‘{’ ts ‘}’ | indent ts outdent
:<<< ts >>>   ::=  [nl] ‘{’ ts ‘}’ | colon indent ts outdent
-- an <indent> may be inserted after:  =  =>  ?=>  <-  catch  do  else  finally  for
--                                     if  match  return  then  throw  try  while  yield
--   and after `:` opening a template body, after `with` in a given, after extension parameters
```

```scala
trait A:                              // `:` opens a template body
  def f: Int
class C(x: Int) extends A:
  def f = x
object O:
  def f = 3
enum Color:
  case Red, Green, Blue
new A:
  def f = 3
package p:
  def a = 1
```

```scala
val str = "hello"                     // leading infix operators continue the previous line
  ++ " world"
  ++ "!"

f(x + 1)
  (2, 3)                              // indented `(`: same as f(x + 1)(2, 3)
g(x + 1)
(2, 3)                                // not indented: two statements

x match                               // `case` may sit at the `match` column
case 1 => "one"
case _ => "many"
```

```scala
def largeMethod(n: Int) =             // `end` markers close long regions (optional)
  if n > 0 then
    println(n)
  end if
  while n > 0 do
    ()
  end while
end largeMethod
// legal tags: an identifier, or  if while for match try new this val given extension
```

Rules worth knowing: an `else` or `case` that does not line up with a previous indentation level is an error; tabs and spaces may mix only if widths stay comparable; inside `(...)` and `[...]` no indentation regions are opened; `-no-indent` turns the whole scheme off and `-rewrite -indent` / `-rewrite -no-indent` convert between styles.

### Keywords **(real, syntax summary)**

```
-- regular (reserved) keywords
abstract  case      catch     class     def       do        else
enum      export    extends   false     final     finally   for
given     if        implicit  import    lazy      match     new
null      object    override  package   private   protected return
sealed    super     then      throw     trait     true      try
type      val       var       while     with      yield
:         =         <-        =>        <:        >:        #
@         =>>       ?=>

-- soft keywords (identifiers except in specific positions)
as  derives  end  extension  infix  inline  opaque  open  transparent  using  |  *  +  -

-- soft keywords of experimental features (parser grammar)
consume  erased  initially  throws  tracked  update
-- also contextual: `into` (modifier, 3.9+), `uses` (capture checking), `.rd` `.only` `.except` in capture sets
```

Soft modifiers (`infix inline opaque open transparent`) are modifiers only before a definition keyword; `end` only at the start of a line after a statement; `extension` only at a statement start followed by `(` or `[`; `using` only at the start of a parameter or argument list; `as` only in imports and context bounds; `derives` only after a class/enum header; `+ -` only before a type parameter; `*` in wildcard imports, after a parameter type, and in splices `xs*`.

---

## 2. Literals

```ebnf
integerLiteral ::=  (decimalNumeral | hexNumeral | binaryNumeral) [‘L’ | ‘l’]
decimalNumeral ::=  ‘0’ | digit [{digit | ‘_’} digit]
hexNumeral     ::=  ‘0’ (‘x’ | ‘X’) hexDigit [{hexDigit | ‘_’} hexDigit]
binaryNumeral  ::=  ‘0’ (‘b’ | ‘B’) binaryDigit [{binaryDigit | ‘_’} binaryDigit]
floatingPointLiteral ::= [decimalNumeral] ‘.’ digit [{digit | ‘_’} digit] [exponentPart] [floatType]
                      |  decimalNumeral exponentPart [floatType] | decimalNumeral floatType
floatType      ::=  ‘F’ | ‘f’ | ‘D’ | ‘d’
```

```scala
// integers (Int unless suffixed or the expected type is Long/Byte/Short/Char)
42   -7   1_000_000   0xFF   0xCAFE_BABE   0b1010_0000   9_000_000_000L
val b: Byte = 127                     // narrowed by the expected type; no byte/short suffix exists
// no octal literals

// floating point (Double unless suffixed F/f)
3.14   .5   1e10   6.02e23   1.5f   2d   1_000.000_1

// characters and escapes
'a'   '\n'   '\''   'A'
// escapes: \b \t \n \f \r \" \' \\ \uXXXX, and \s (a space, since 3.10); no octal escapes

// strings
"plain\ttext"
"""raw multi-line: \n is two characters,
   "quotes" need no escaping"""
"""|margin
   |stripped""".stripMargin

// booleans, unit, null
true   false   ()   null
```

### Interpolated strings

```scala
val name = "Ada"; val n = 3
s"hello $name, ${n + 1} items"        // s: escapes processed, values via toString
f"$n%04d ${math.Pi}%.2f"              // f: printf formats, type-checked against the values
raw"no\tescape $name"                 // raw: escapes not processed
s"price: $$5"                         // $$ is a literal dollar
s"she said $"hi$""                    // $" is a literal double quote (Scala 3)
s"""multi
   |line $name""".stripMargin
// any `id"..."` calls StringContext(...).id(args*): user interpolators are extension methods
extension (sc: StringContext) def json(args: Any*): String = ???
json"""{"name": $name}"""
```

### Collections, tuples, ranges, others (all are ordinary calls)

```scala
List(1, 2, 3)      Vector(1, 2)      Seq("a")       Array(1, 2, 3)    IArray(1, 2)
Set(1, 2)          Map("a" -> 1, "b" -> 2)          Nil               List.empty[Int]
1 :: 2 :: Nil                         // cons
(1, "a", true)                        // tuple: (Int, String, Boolean); arity unlimited since 3.0
1 *: "a" *: EmptyTuple                // the same tuple built with *:
(name = "Bob", age = 33)              // named tuple (3.7+): (name: String, age: Int)
Some(1)   None   Left("e")   Right(2)
1 to 10   1 until 10   10 to 1 by -2   'a' to 'z'   // ranges are values built by methods, not syntax
"[a-z]+".r                            // a Regex from a String
import scala.concurrent.duration.*
5.seconds   250.millis                // durations are extension methods
"bytes".getBytes("UTF-8")             // no byte-string literal
Symbol("sym")                         // symbol literals 'sym were dropped
```

### Literal types

```scala
val one: 1 = 1          val get: "GET" = "GET"     val t: true = true
inline val limit = 10   // limit: 10, a constant
final val size = 4      // also a constant of literal type
```

### Experimental literal forms

```scala
import scala.language.experimental.genericNumberLiterals
val big: BigInt = 0x123_abc_789_def_345_678_901    // any type with a given FromDigits[T]

import scala.language.experimental.dedentedStringLiterals
val poem = '''
  i am cow
  hear me moo
  '''                                               // indentation up to the closing ''' removed

// XML literals (<a href={url}>text</a>) still parse but are "to be dropped" in favour of an xml"..." interpolator
```

---

## 3. Bindings and declarations

```scala
val x = 1                       // immutable binding; type inferred
val y: Long = 1                 // annotated
var counter = 0                 // mutable
counter += 1                    // x op= e  is  x = x op e  unless an `op=` method exists
lazy val conf = load()          // evaluated once, on first use, thread-safely
inline val Max = 100            // a compile-time constant (must be a constant expression)
final val Version = "3.10"      // constant in an object; literal type "3.10"
val a, b = 0                    // several names, one right-hand side (evaluated per name)
val p, q: Int = 0

// destructuring (pattern definitions)
val (first, second) = (1, "two")
val Point(px, py) = point                 // case-class extractor
val head :: tail = xs: @unchecked         // refutable patterns warn (since 3.2) unless @unchecked
val (a1, (b1, c1)) = (1, (2, 3))         // nested patterns

// fields that start uninitialized
import scala.compiletime.uninitialized
class Cache:
  var data: Array[Int] = uninitialized    // replaces Scala 2's `= _`

// definitions may appear at the top level of a file (no wrapper object needed)
val greeting = "hi"
def twice(n: Int) = 2 * n
```

Scoping: a block `{ ... }` or indented region is a scope; inner scopes may shadow outer names, but a name may not be defined twice in one scope. Forward references among local `val`s are errors; among members and top-level definitions they are allowed (with initialization checks under `-Ysafe-init`). `given` definitions are bindings too (§6).

---

## 4. Functions

### Method definitions

```scala
def add(x: Int, y: Int): Int = x + y          // `=` then the body; return type usually optional
def sign(x: Int) =                            // indented body
  if x < 0 then -1 else 1
def log(msg: String): Unit = println(msg)     // procedure syntax `def f() { ... }` is dropped
def now(): Long = System.nanoTime()           // empty parameter list: call as now()
def pi: Double = 3.14159                      // no parameter list: call as pi
def sum(xs: Int*): Int = xs.sum               // repeated (variadic) parameter
sum(1, 2, 3); sum(list*)                      // spread a Seq into varargs (old `: _*` form removed)
def greet(name: String, greeting: String = "Hello") = s"$greeting, $name"   // default argument
greet(greeting = "Hi", name = "Ada")          // named arguments, any order
def fold[A, B](xs: List[A])(z: B)(f: (B, A) => B): B = xs.foldLeft(z)(f)  // several clauses (currying)
def unless(cond: Boolean)(body: => Unit) =    // by-name parameter: evaluated at each use
  if !cond then body
def show[T](x: T)(using s: Show[T]) = s.show(x)  // context (using) parameter
show(1)(using intShow)                        // passing it explicitly
def maximum[T: Ord](xs: List[T]): T = ???     // context bound = (using Ord[T])
def showMax[X: {Ord, Show}](x: X, y: X) = ??? // several bounds (3.6+)
def reduce[A: Monoid as m](xs: List[A]) = xs.foldLeft(m.unit)(_ `combine` _)  // named bound (3.6+)
def get(k: Key)[V >: k.Value](default: V): V = ???   // type clause after a term clause (3.6+)
inline def assertPos(inline x: Int) = ???     // inline parameter: the argument's code is pasted
def legacy(x: Int)(implicit ec: ExecutionContext) = ???  // Scala 2 implicit parameters, still accepted
@tailrec def loop(n: Int, acc: Int): Int =    // checked tail recursion
  if n == 0 then acc else loop(n - 1, acc + n)
def outer(n: Int) =                           // local (nested) definitions
  def helper(i: Int) = i * n
  helper(2)
```

### Function values

```scala
val inc = (x: Int) => x + 1                   // lambda
val add: (Int, Int) => Int = (x, y) => x + y  // parameter types from the expected type
xs.map(x => x * 2)
xs.map(_ * 2)                                 // placeholder: one `_` per parameter
xs.reduce(_ + _)
xs.map((_: Int).toString)
val f: () => Int = () => 42
xs.map { x =>                                 // block lambda
  val y = x - 1
  y * y
}
xs.map: x =>                                  // colon argument (standard since 3.3)
  x + 1
pairs.map((a, b) => a + b)                    // parameter untupling: a 2-ary lambda over tuples
pairs.map { case (a, b) => a + b }            // pattern-matching anonymous function
val pf: PartialFunction[Any, Int] = { case i: Int => i }
val id = [T] => (x: T) => x                   // polymorphic function value
val ctx: Config ?=> String = summon[Config].name   // context function value
val ctx2 = (c: Config) ?=> c.name
val g = add.curried                           // Int => Int => Int
val h = add(1, _)                             // partial application: Int => Int
val m = greet                                 // methods eta-expand to functions automatically
xs.foreach(println)
val k: Runnable = () => println("run")        // SAM conversion to a one-method interface
```

### Calling sugar

```scala
f(a, b)                 // apply
obj(1)                  // obj.apply(1)
arr(0) = 5              // arr.update(0, 5)
obj.field = v           // obj.field_=(v)  when a getter/`_=` setter pair exists
a + b                   // a.+(b): every binary method can be infix if symbolic
a max b                 // alphanumeric infix: deprecated unless declared `infix` (or compiled by Scala 2)
1 :: xs                 // ends in `:` => right-associative: xs.::(1)
-x  !b  ~n  +x          // x.unary_-  b.unary_!  n.unary_~  x.unary_+
times(3):               // a trailing block or indented `:` block as the last argument
  println("hi")
import scala.util.chaining.*
x.pipe(f).tap(println)  // pipelines are library methods, not syntax
```

### Preview and experimental function syntax

```scala
// preview (-preview, 3.10): single-line lambdas after `:`, curried multi-line lambdas, bare case lambdas
xs.map: x => x + 1
Seq(Pair(1, 2)).collect(case Pair(a, b) if b > 2 => a)
val partial: PartialFunction[(Int, Int), Int] = case (a, b) if b > 2 => a

// experimental: named type arguments
import scala.language.experimental.namedTypeArguments
construct[Coll = List, Elem = Int](1, 2, 3)

// experimental (3.8+): several spreads in one argument list
import scala.language.experimental.multiSpreads
f(xs*, 0, ys*)

// preview (3.10): @unroll adds parameters without breaking binary compatibility
final def foo(s: String, i: Int, @unroll b: Boolean = true): String = s + i + b
```

---

## 5. Types

### Annotations and primitive types

```scala
val i: Int = 1
def f(x: Double): String = x.toString
(expr: Long)                      // type ascription
(expr: @unchecked)                // annotation ascription

Byte  Short  Int  Long  Float  Double  Char  Boolean  Unit     // value types (JVM primitives)
String  BigInt  BigDecimal                                     // library classes
Any  AnyVal  AnyRef  Matchable  Nothing  Null                 // the top and bottom of the lattice
```

```
Any ─┬─ Matchable ─┬─ AnyVal ── Int, Double, Boolean, Unit, ...
     │             └─ AnyRef ── String, List[T], every class ... ─┐
     └─ (universal traits, opaque types)                          Null ─┐
                                                                        Nothing
```

### Structural forms **(sketch, every form from the syntax summary)**

```scala
(Int, String)                       // tuple
Int *: String *: EmptyTuple         // the same tuple type, as a list of types
(name: String, age: Int)            // named tuple (3.7+)
EmptyTuple   Tuple   NonEmptyTuple
Int => String                       // function
(Int, Int) => Int
() => Unit
=> Int                              // by-name (parameter types only)
Int ?=> String                      // context function
(e: Entry) => e.Key                 // dependent function
[A] => List[A] => List[A]           // polymorphic function
[X: Ord] => (x: X, y: X) => Boolean // polymorphic function with a context bound (3.6+)
Option[Int]   List[String]   Map[String, List[Int]]   Array[Byte]   IArray[Int]
Int | String                        // union
Resettable & Growable[String]       // intersection (`A with B` as a type is an error since 3.10)
1   "GET"   true   'c'              // literal (singleton) types
x.type                              // the singleton type of a stable path
p.Inner                             // path-dependent type
Outer#Inner                         // type projection (only on class types; abstract projection dropped)
String | Null                       // nullable reference (meaningful under -Yexplicit-nulls)
List[?]   Map[? <: AnyRef, ? >: Null]  // wildcard arguments (`_` deprecated in 3.4 for this)
Seq[Int] { def size: Int }          // refinement / structural type
{ def close(): Unit }               // structural type with an AnyRef parent
T @uncheckedVariance               // annotated type
```

### Aliases, opaque types, lambdas, newtypes

```scala
type Pair[A] = (A, A)                    // parameterized alias
type ConfigDependent = [R] =>> Config => R  // type lambda; `type T[X] = R` is sugar for `type T = [X] =>> R`
type Id = [X] =>> X
opaque type Meters = Double              // opaque alias: transparent only in its defining scope
opaque type Pos <: Int = Int             // with an exposed upper bound
infix type or[X, Y] = X | Y              // infix type, written  Int or String
class Meter(val v: Double) extends AnyVal // value class (older unboxing; allocates in generic positions)
```

### Generics, variance, bounds, kinds

```scala
class Box[+A](a: A)                      // covariant
trait Sink[-A]                           // contravariant
class Cell[A]                            // invariant
def lub[A >: Int](x: A): A = x           // lower bound
def sorted[A <: Ordered[A]](xs: List[A]) = ???   // upper bound
def both[A >: Null <: AnyRef] = ???      // both bounds
def sort[A: Ordering](xs: List[A]) = ??? // context bound
trait Functor[F[_]]:                     // higher-kinded parameter
  extension [A](fa: F[A]) def map[B](f: A => B): F[B]
trait Monad[F[+_]]                       // variance on a higher-kinded parameter's parameter
def anyKind[T <: AnyKind] = ???          // kind polymorphism: Int, List, [X] =>> String all fit
class Collection:
  type Element: Ord                      // abstract type member with a context bound (3.6+)
  type Key <: String                     // abstract type member with a bound
  type Value = Int                       // concrete type member
```

### Type-level operators **(real, reference: match-types, compiletime-ops)**

```scala
type Elem[X] = X match                   // match type
  case String      => Char
  case Array[t]    => t                  // lowercase `t` binds a type variable
  case Iterable[t] => t
type Concat[Xs <: Tuple, +Ys <: Tuple] <: Tuple = Xs match   // recursive, with a result bound
  case EmptyTuple => Ys
  case x *: xs    => x *: Concat[xs, Ys]

import scala.compiletime.ops.int.*       // also .long .float .double .string .boolean .any
val seven: 1 + 2 * 3 = 7
type Arn[B <: String] = compiletime.ops.string.+["arn:aws:s3:::", B]

summon[Int =:= Int]                      // type equality evidence
summon[String <:< Any]                   // subtype evidence
summon[NotGiven[Ord[Any]]]               // "no instance exists"
```

### Experimental type forms

```scala
import language.experimental.captureChecking     // see §12
A -> B   A ->{c} B   T^   T^{a, b}   A ?-> B

import language.experimental.modularity
class SetFunctor(tracked val ord: Ordering)      // `tracked` keeps the argument's precise type in C's type
def f[X: Precise](x: X) = ???                    // proposed: no widening of X (unverified status)

import language.experimental.erasedDefinitions
def turnOn(using erased s: IsOff[S]): Machine[On] = ???   // erased: no run-time trace
```

---

## 6. Data type declarations

### Classes, case classes, objects, traits

```scala
class Point(val x: Int, var y: Int):        // primary constructor; val/var make fields
  def norm = math.sqrt(x * x + y * y)
  def this(x: Int) = this(x, 0)             // auxiliary constructor
  override def toString = s"($x, $y)"

class Secret private (code: Int)            // private constructor; plain params are private
abstract class Shape:
  def area: Double                          // abstract member
final class Circle(r: Double) extends Shape:
  def area = math.Pi * r * r
open class Base                             // `open`: may be extended in other files without a warning
sealed trait Animal                         // sealed: subclasses only in this file
case class Dog(name: String) extends Animal // case class: equals, hashCode, toString, copy, unapply, companion apply
case object Cat extends Animal              // singleton case
object Registry:                            // a singleton object
  def lookup(id: String) = ???
object Point:                               // companion object: same name, same file
  def origin = Point(0, 0)                  // creator application: `new` optional for any class

trait Greeter(name: String):                // trait parameters (Scala 3)
  def greet = s"hi $name"
class Bob extends Greeter("Bob"), Serializable   // `,` between parents (or `with`)
trait Logger:
  self: Service =>                          // self type: anything mixing in Logger must be a Service
transparent trait Kind                      // never inferred as a widened type

val anon = new Runnable:                    // anonymous class
  def run() = println("ran")
val p2 = Dog("Rex").copy(name = "Max")
```

### Enums and ADTs **(real, reference: enums, adts; `Tree` is a sketch)**

```scala
enum Color:                                 // a plain enumeration
  case Red, Green, Blue
Color.values; Color.valueOf("Red"); Color.fromOrdinal(0); Color.Red.ordinal

enum Planet(mass: Double, radius: Double):  // parameters, members
  case Mercury extends Planet(3.303e+23, 2.4397e6)
  case Earth   extends Planet(5.976e+24, 6.37814e6)
  def surfaceGravity = 6.673e-11 * mass / (radius * radius)

enum Option[+T]:                            // ADT
  case Some(x: T)
  case None                                 // inferred: extends Option[Nothing]

enum Expr[A]:                               // GADT: cases fix the type argument
  case IntLit(n: Int)                       extends Expr[Int]
  case If[T](c: Expr[Boolean], t: Expr[T], e: Expr[T]) extends Expr[T]

enum Tree[T] derives CanEqual:              // deriving
  case Leaf(value: T)
  case Branch(l: Tree[T], r: Tree[T])
```

### Type classes, instances, extensions **(real forms from givens, more-givens, extension-methods; combined as a sketch)**

```scala
trait Ord[T]:                               // a type class is a trait
  def compare(x: T, y: T): Int
  extension (x: T) def < (y: T) = compare(x, y) < 0

given intOrd: Ord[Int]:                     // named structural given
  def compare(x: Int, y: Int) = x - y
given Ord[String]:                          // anonymous: name synthesized as given_Ord_String
  def compare(x: String, y: String) = x.compareTo(y)
given listOrd: [T: Ord] => Ord[List[T]]:    // conditional given (3.6+ syntax)
  def compare(xs: List[T], ys: List[T]) = ???
given [T] => (ord: Ord[T]) => Ord[Option[T]] = ???   // condition as a term parameter
given global: ExecutionContext = ForkJoinPool()      // alias given, initialized lazily
given () => Position = currentPos()                  // re-evaluated at every use
given intOrd2: Ord[Int] with                         // pre-3.6 syntax (`with`, `: ` + using), to be deprecated
  def compare(x: Int, y: Int) = x - y

summon[Ord[Int]]                            // obtain the given in scope
extension (c: Circle)                       // extension methods
  def circumference: Double = c.radius * math.Pi * 2
extension [T](xs: List[T])(using Ordering[T])   // generic, with a using clause
  def smallest(n: Int): List[T] = xs.sorted.take(n)
extension [T](x: T) def ::: (xs: Seq[T]) = x +: xs  // right-associative extension operator

trait Monoid[A]:
  def unit: A
  extension (x: A) def combine(y: A): A
object Monoid:
  given Monoid[Int]:                        // instances in the companion are found automatically
    def unit = 0
    extension (x: Int) def combine(y: Int) = x + y

trait Sorted:
  type Element: Ord                         // a context bound on a type member
class SortedSet[E: Ord] extends Sorted:
  type Element = E                          // the given is supplied by the class's bound
// deferred givens: `given Ord[Element] = compiletime.deferred` in the trait
```

### Derivation and composition

```scala
case class Person(name: String, age: Int) derives Show, CanEqual  // calls Show.derived via a Mirror
export printer.{print as printIt, *}       // export: forwarders to another object's members
export scanner.scan
class Wrapper(inner: Service):
  export inner.{status as _, *}             // all except status
```

---

## 7. Patterns

```scala
x match
  case 0 | 1 | 2             => "small"           // literal and alternative patterns
  case -1                    => "minus one"       // negative literals
  case n if n > 100          => "big"             // variable pattern with a guard
  case _: Long               => "a long"          // type pattern, nothing bound
  case s: String             => s"string $s"      // typed pattern
  case Some(v)               => v                 // constructor / extractor pattern
  case Point(x, 0)           => x                 // nested
  case City(name = "London") => "LDN"             // named fields of a case class (3.7+)
  case (a, b)                => a                 // tuple
  case (age = a)             => a                 // named tuple, partial, any order (3.7+)
  case head :: tail          => head              // infix extractor ( ::(head, tail) )
  case List(a, b, rest*)     => rest              // sequence with a vararg binder
  case Seq(_, _*)            => "non-empty"       // wildcard vararg
  case Array(1, _*)          => "starts with 1"
  case p @ Point(_, _)       => p                 // binder `@`
  case Color.Red             => "red"             // qualified stable identifier
  case `expected`            => "same as val expected"   // backquotes: compare, do not bind
  case MaxValue              => "uppercase: a constant, not a binder"
  case null                  => "null"
  case s"$user@$domain"      => domain            // interpolator pattern (s, or user-defined unapplySeq)
  case l: List[t]            => "type variable t bound in a type pattern"
  case _                     => "wildcard"

for case (k, Some(v)) <- pairs do println(k)      // `case` filters refutable patterns in `for`
val f: ((Int, Int)) => Int = { case (a, b) => a + b }
```

Extractors are objects with `unapply` (returning `Boolean`, an `Option`, or a product) or `unapplySeq` (for `xs*` patterns):

```scala
object Even:
  def unapply(n: Int): Boolean = n % 2 == 0
object Email:
  def unapply(s: String): Option[(String, String)] = s.split("@") match
    case Array(u, d) => Some((u, d))
    case _           => None
"a@b" match { case Email(u, d) => u; case _ => "" }
```

```scala
// in implicit search patterns (summonFrom) and quoted code (§14)
summonFrom { case given Ordering[T] => TreeSet[T](); case _ => HashSet[T]() }
e match { case '{ ($x: Int) + ($y: Int) } => ??? }

// experimental sub-cases: a guard that is itself a match
import scala.language.experimental.subCases
d match
  case Some(x) if x.version match
    case Version.Stable(m, n) if m > 2 => s"$m.$n"
    case Version.Legacy => "legacy"
  case _ => "unsupported"
```

Exhaustiveness is checked for sealed types, enums, unions and tuples of them; a missing case is a warning. `x.runtimeChecked match` (standard since 3.8) suppresses the check and documents that a failure throws `MatchError`. Since 3.10 (SIP-71), matching an enum constant under `strictEquality` no longer needs a `CanEqual` instance.

---

## 8. Expressions and control flow

```scala
// if (an expression; `then` form or parenthesized form)
val s = if x < 0 then "neg" else if x == 0 then "zero" else "pos"
if (x < 0) "neg" else "pos"
if debug then println("…")                  // no else: Unit

// match is an expression, can be chained and follow `.`
val label = n match
  case 0 => "zero"
  case _ => "other"
xs match { case Nil => 0; case _ => 1 } match { case 0 => "empty"; case _ => "full" }
if xs.match { case Nil => false; case _ => true } then "yes" else "no"

// while (no do-while: it was dropped)
while i < 10 do i += 1
while (i < 10) { i += 1 }
while
  val more = step()
  more
do ()                                       // a "do-while" written as a while with a block condition

// for loops (do) and comprehensions (yield)
for x <- xs do println(x)
for x <- 1 to 3; y <- 1 to 3 if x != y do println((x, y))
for
  x <- xs
  if x > 0                                 // guard
  y = x * 2                                // value definition
  z <- f(y)
yield z                                    // desugars to flatMap / map / withFilter
for (x <- xs; y <- ys) yield (x, y)        // parenthesized enumerators
for { x <- xs } yield x                    // braced enumerators
for
  as = List(1, 2, 3)                       // starting with an alias (standard since 3.8)
  a <- as
yield a

// blocks are expressions: the last expression is the value
val area = { val w = 3; val h = 4; w * h }
locally:
  val tmp = 1
  println(tmp)

// early exit
def find(xs: List[Int]): Int =
  for x <- xs do if x > 10 then return x  // `return` from the enclosing method
  -1
import scala.util.boundary, boundary.break
val first = boundary:                      // break/continue are library calls on a label
  for x <- xs do
    if x > 10 then break(x)
  -1

// inline control flow (compile-time)
inline if debug then log("x") else ()      // must reduce at compile time
inline x match { case _: Int => 1; case _ => 2 }

// placeholders
def todo: Int = ???                         // throws NotImplementedError
```

There is no `?:` ternary, no `break`/`continue` keyword, no `do ... while`, and no `with`/`let ... in` form: blocks and `if` cover them. Do-notation is the `for` comprehension.

---

## 9. Operators

Operators are methods; precedence comes from the operator's **first character** and associativity from its **last** **(real, spec §6.12.3)**:

```
(lowest)  all letters, including `_` and `$`     -- a max b, a until b, a match {...}
          |
          ^
          &
          =  !
          <  >
          :
          +  -
          *  /  %
(highest) all other operator characters (# ? @ \ ~ and Unicode Sm/So)
-- assignment operators (`=`, `+=`, `-=`, …; not `<=`, `>=`, `!=`, or ones starting with `=`) are below all of these
-- operators ending in `:` are right-associative; all others left-associative
-- operators of one precedence in a chain must share associativity
-- prefix: + - ! ~ (as unary_+ …) bind tighter than any infix operator
-- postfix (x op) needs `import scala.language.postfixOps` and binds loosest
```

```scala
// common operators (all library methods, except the type-level ones)
+  -  *  /  %                    // arithmetic
== !=                           // structural equality (calls equals; null-safe)
eq ne                           // reference identity (alphanumeric, AnyRef only)
<  <=  >  >=                    // comparison
&& || !                         // boolean, short-circuit
&  |  ^  ~  <<  >>  >>>         // bitwise
::  +:  :+  ++  ++:  :::        // list/sequence building
->                              // pair: "a" -> 1 == ("a", 1) (an inline method since 3.10)
=  +=  -=  *=  ++=              // assignment and compound assignment
// type-level operators
A | B   A & B   A => B   A ?=> B   [X] =>> F[X]   H *: T   A =:= B   A <:< B   C#T
```

```scala
// defining operators
case class Vec(x: Double, y: Double):
  @targetName("plus") def +(o: Vec) = Vec(x + o.x, y + o.y)   // @targetName: JVM name for a symbolic op
  def unary_- = Vec(-x, -y)                                    // prefix operator (no parameter list)
  infix def dot(o: Vec) = x * o.x + y * o.y                    // alphanumeric infix needs `infix`
  def *:(k: Double) = Vec(k * x, k * y)                        // ends in ':' => 2.0 *: v is v.*:(2.0)
v1 + v2; -v1; v1 dot v2; 2.0 *: v1
a `min` b                                // any method in backquotes can be used infix
```

---

## 10. Errors

```scala
throw IllegalArgumentException("bad")    // an expression of type Nothing (`new` optional)

try riskyOp()
catch
  case e: IOException      => recover(e)
  case NonFatal(e)         => log(e); fallback
finally cleanup()
try body catch case _: Exception => 0   // a single case on one line
val r = try parse(s) catch { case _: NumberFormatException => 0 }

import scala.util.{Try, Success, Failure, Using}
Try(s.toInt) match
  case Success(n) => n
  case Failure(e) => 0
val n: Either[String, Int] = s.toIntOption.toRight(s"not a number: $s")
for a <- parseA(x); b <- parseB(y) yield (a, b)   // Either/Option/Try compose with for
opt.getOrElse(0); opt.fold(0)(_ + 1); either.left.map(_.length)

Using.resource(Source.fromFile(p)) { src => src.getLines().size }   // try-with-resources

require(n >= 0, "n must be non-negative")   // IllegalArgumentException
assert(xs.nonEmpty)                         // AssertionError (elidable)
assume(cond)
def sqrt(x: Double) = { math.sqrt(x) }.ensuring(_ >= 0)   // postcondition
@throws[IOException]("when the disk is full") def save(): Unit = ???   // for Java callers
s.nn                                        // under -Yexplicit-nulls: assert non-null
```

There is no `?` operator or checked exception by default. Experimental checked exceptions **(real, reference: canthrow)**:

```scala
import language.experimental.saferExceptions
class LimitExceeded extends Exception
def f(x: Double): Double throws LimitExceeded =   // sugar for (using CanThrow[LimitExceeded])
  if x < limit then x * x else throw LimitExceeded()
try xs.map(f).sum                                 // the try supplies the CanThrow capability
catch case _: LimitExceeded => -1
```

---

## 11. Effects, async and concurrency

The language has no effect declarations, handlers, `async`/`await`, generators or channels in its syntax. Concurrency and effects come from libraries, written with ordinary syntax: by-name parameters, context parameters and `for` comprehensions. **(sketch)**

```scala
import scala.concurrent.{Future, Await, ExecutionContext}, scala.concurrent.duration.*
given ExecutionContext = ExecutionContext.global
val fa = Future { slowA() }                       // runs on the given executor
val both = for a <- fa; b <- Future(slowB()) yield a + b
Await.result(both, 5.seconds)

class Account:                                    // JVM monitors and volatile fields
  @volatile private var open = true
  private var balance = 0
  def deposit(n: Int) = this.synchronized { balance += n }

// Effect libraries (Cats Effect, ZIO, Kyo) describe effects as values composed with for:
//   for { line <- IO.readLine; _ <- IO.println(line) } yield ()
// Direct-style libraries (Gears, Ox) use capabilities passed as context parameters:
//   Async.blocking:
//     val f = Future(work())
//     f.await
```

Capabilities as effects (experimental) use capture-checking syntax (§12): `def runOnNewThread[T](body: () ->{any.except[Control]} T): T` accepts only closures that hold no stack-bound control capability. Resource scopes are library functions (`Using`, `boundary`, `Zone`).

---

## 12. Ownership and memory syntax

Standard Scala has none: values are references to garbage-collected objects (or JVM primitives), with no move, borrow, lifetime or `unsafe` syntax. Opt-in, experimental capture and separation checking add capability tracking **(real, reference: capture-checking/basics, mutability, separation-checking, classifiers, classes)**:

```scala
import language.experimental.captureChecking      // or separationChecking (implies capture checking)

FileOutputStream^             // a value that may retain any capability (T^ = T^{any})
Logger^{fs}                   // may retain fs only
A -> B                        // pure function: captures nothing
A ->{c, d} B                  // may capture c and d
A => B                        // = A ->{any} B
A ?-> B                       // pure context function
def f(x: -> Int)              // by-name argument that may use no capabilities
() -> Ref^{fresh}             // returns a new, unaliased capability on each call

class FileSystem extends caps.SharedCapability    // instances are tracked capabilities
class Logger(using fs: FileSystem)                // Logger(using xfs) : Logger^{xfs}
object SimpleLogger uses Console:                 // declares the global capabilities it uses
  def log(s: String) = Console.out.println(s)
class D() uses out initially, out:                // used in the constructor, and retained

class Ref[T](init: T) extends caps.Mutable:
  private var current = init
  def get: T = current                            // read access
  update def set(x: T): Unit = current = x         // only `update` methods may mutate
val r: Ref[Int]^ = Ref(22)
val g: () ->{r.rd} Int = () => r.get              // `.rd`: read-only capability

def multiply(a: Matrix, b: Matrix, c: Matrix^): Unit   // c may not alias a or b (separation)
def incr(consume a: Ref^): Ref^ = { a.set(a.get + 1); a }  // a is unusable after the call
val frozen = caps.freeze(arr)                     // give up the last writable reference

def apply[T](body: => T): Try[T]^{body.only[Control]}   // keep only Control capabilities
def runOnNewThread[T](body: () ->{any.except[Control]} T): T   // everything except Control
class Source[X^]                                  // capture-set parameter
def collect[T, C^](fs: Set[Future[T]^{C}]): Set[T]^{C} = ???
trait Ctx { type Cap^ <: {ui, log} }              // capture-set member
caps.unsafe.unsafeAssumePure(x)                   // escape hatch (refused in safe mode)
import language.experimental.safe                 // safe mode: no unchecked casts, no caps.unsafe
```

`cap` was the universal capability's name before 2026 (`any` since about 3.8/3.9, `caps.cap` still accepted for now); reach capabilities (`xs*`, `@use`) were removed in 3.10.0.

Scala Native adds unmanaged memory through a library, not syntax **(real, Scala Native interop docs)**:

```scala
import scala.scalanative.unsafe.*
Zone {                                    // memory freed when the block exits
  val buf: Ptr[Byte] = alloc[Byte](64)
}
val p = stackalloc[CStruct2[Int, Int]]()  // valid until the method returns
p._1 = 10                                 // field access on a struct pointer
!p                                        // dereference
```

JVM memory-model markers: `@volatile var`, `x.synchronized { ... }`, `@threadUnsafe lazy val`, `@transient`.

---

## 13. Modules and visibility

```scala
package com.acme.shop              // a package clause
// or chained, which also opens com.acme's members in this file:
//   package com.acme
//   package shop

package geometry:                  // a packaging block (or { ... })
  class Point

import scala.collection.mutable                // a package or object
import scala.collection.mutable.ArrayBuffer    // one member
import java.util.{List as JList, Map as _, *}  // rename, hide, wildcard (Scala 2's `=>` and `_` deprecated)
import scala.annotation as ann                 // rename a single import without braces
import Instances.given                         // all givens (not included in `*`)
import Instances.{given Ordering[?], *}        // givens of a type, plus everything else
import a.b.c, d.e                              // several import expressions
import _root_.scala.util.Try                   // absolute path
def f() = { import Math.*; sqrt(2.0) }         // imports are scoped like definitions
import scala.language.implicitConversions      // feature imports (§19)

// implicitly imported in every file:  java.lang.*,  scala.*,  scala.Predef.*

export inner.{f, g as h}                       // re-export members as forwarders

// visibility
private val a = 1             // this class and its companion
private[shop] val b = 2       // anywhere inside package shop (qualified private)
protected def c = 3           // subclasses
protected[acme] def d = 4
private[this] val e = 5       // deprecated; plain `private` is inferred object-private
// public is the default; there is no `public` keyword
open class Extensible         // may be extended in other files (else a warning, or the adhocExtensions import)
sealed trait Closed           // only extended in this file
final class Leaf              // never extended
```

Top-level definitions replace Scala 2 package objects (`package object p { ... }`, still accepted, to be deprecated). Preview (3.10): a package object can be referenced as a value (`val z = a.b`). File and directory layout need not match packages, but usually does.

---

## 14. Metaprogramming syntax

### Annotations

```scala
@main def hello(name: String, n: Int): Unit = ???    // entry point; arguments parsed by FromString
// standard annotations: @tailrec @inline @deprecated("use g", "1.2") @nowarn("msg=unused") @unchecked
//   @uncheckedVariance @targetName("plus") @static @varargs @throws[E] @transient @volatile @threadUnsafe
//   @implicitNotFound("No codec for ${T}") @experimental @publicInBinary @unroll (preview)
@SerialVersionUID(1L) class S extends Serializable
class route(path: String) extends scala.annotation.StaticAnnotation   // user annotation
@route("/users") def users = ???
(e: @switch) match { case 1 => ??? }                 // annotations on expressions and types
```

### `inline` and `scala.compiletime` **(real forms, reference: inline, compiletime-ops; `walk` is a sketch)**

```scala
inline val Debug = false
inline def log(inline msg: String): Unit = inline if Debug then println(msg) else ()
transparent inline def choose(b: Boolean): A = if b then new A else new B   // result type = expansion's type
transparent inline def toInt(n: Nat): Int = inline n match
  case Zero     => 0
  case Succ(n1) => toInt(n1) + 1
transparent inline given Show[Int] = ???                                     // failure = search miss

import scala.compiletime.*
constValue[3]; constValueOpt[N]; constValueTuple[("a", "b")]
erasedValue[T]                    // a fake value to match on in inline match
summonInline[Show[T]]             // implicit search delayed to expansion
summonFrom { case given Ordering[T] => ???; case _ => ??? }
error("bad call: " + codeOf(x))   // user compile error
inline def walk[T <: Tuple]: List[String] = inline erasedValue[T] match
  case _: EmptyTuple => Nil
  case _: (t *: ts)  => constValue[t].toString :: walk[ts]
```

### Macros: quotes and splices **(grammar and `powerCode` real, reference: macros; the rest a sketch)**

```ebnf
Quoted      ::=  ‘'’ ‘{’ Block ‘}’  |  ‘'’ ‘[’ TypeBlock ‘]’
ExprSplice  ::=  spliceId  |  ‘$’ ‘{’ Block ‘}’  |  ‘$’ ‘{’ Pattern ‘}’   -- spliceId: $x inside a quote
quoteId     ::=  ‘'’ alphaid                                               -- 'x inside a splice
```

```scala
import scala.quoted.*
inline def powerMacro(x: Double, inline n: Int): Double = ${ powerCode('x, 'n) }   // top-level splice
def powerCode(x: Expr[Double], n: Expr[Int])(using Quotes): Expr[Double] =
  n match
    case Expr(m) => unrolledPowerCode(x, m)                  // `Expr(m)` unlifts a constant
    case _       => '{ power($x, $n) }                       // quote with splices
def unrolledPowerCode(x: Expr[Double], n: Int)(using Quotes): Expr[Double] =
  if n == 0 then '{ 1.0 } else '{ $x * ${ unrolledPowerCode(x, n - 1) } }
'{ 1 + 2 }                         // Expr[Int]
'[List[Int]]                       // Type[List[Int]] (type quote)
Type.of[T]; TypeRepr.of[T]         // types as values
Expr(42)                           // lift a value (ToExpr)
x.valueOrAbort                     // unlift a constant (FromExpr)
'{ val y = $x; y * y }             // $x splices an Expr inside a quote
x match                            // quoted patterns
  case '{ ($a: Int) + ($b: Int) }       => ???
  case '{ ($ls: List[t]).map[u]($f) }   => ???   // lowercase names bind types
  case '{ (y: Int) => $body(y): Int }   => ???   // higher-order pattern over a bound variable
Type.of[T] match
  case '[List[t]] => ???
import quotes.reflect.*            // TASTy reflection: Tree, Term, TypeRepr, Symbol, Flags, Position
report.errorAndAbort("message", x)
```

Experimental: macro annotations (`class memoize extends MacroAnnotation` with `transform(using Quotes)(definition, companion)`), and quoted patterns over polymorphic functions (`import scala.language.experimental.quotedPatternsWithPolymorphicFunctions`). Runtime staging: `staging.run { '{ ... } }` with a `given staging.Compiler`.

### Derivation, structural access, dynamic access

```scala
case class P(x: Int, y: Int) derives Show       // companion gets: given Show[P] = Show.derived
inline def derived[T](using m: Mirror.Of[T]): Show[T] = ???   // the hook a type class provides
class Record(elems: (String, Any)*) extends Selectable:      // typed members over a dynamic store
  def selectDynamic(name: String): Any = ???
type Person = Record { val name: String; val age: Int }
import scala.language.dynamics
class Dyn extends Dynamic:                       // any member name is accepted
  def selectDynamic(name: String) = name
  def applyDynamic(name: String)(args: Any*) = ???
```

---

## 15. Specification and proof syntax

Scala has no contract, invariant, refinement-predicate, theorem or tactic syntax. What exists:

```scala
require(x > 0); assert(ok); assume(p)          // run-time checks (Predef)
def f(x: Int): Int = { x * 2 }.ensuring(r => r % 2 == 0)   // run-time postcondition
summon[A =:= B]                                 // compile-time "proof" by implicit search
def turnOn(using erased s: IsOff[S]) = ???       // experimental: evidence checked, then erased
inline def check(inline n: Int) =               // compile-time assertion on constants
  inline if n < 0 then compiletime.error("negative") else n
val ok: compiletime.ops.string.Matches["photos", "[a-z]+"] = true   // a check computed by the typer
```

Refinement types are libraries built on `inline` and opaque types (Iron: `val b: Int :| Greater[5] = 7`, see [metaprogramming](metaprogramming.md#62-iron-refinement-types-from-inline)). Tests are library DSLs, not syntax:

```scala
class MathSuite extends munit.FunSuite:          // MUnit
  test("adds"):
    assertEquals(1 + 1, 2)
```

Experimental spec strings keep a natural-language specification beside the code, with backticked names checked as references **(real, reference: spec-strings)**:

```scala
import language.experimental.magic
def parseDate(str: String): Option[Date] =
  '''spec
  Parse date string into a `Date` structure
  '''
  ???
```

---

## 16. Foreign interface

```scala
// JVM: Java classes are used directly
import java.util.concurrent.ConcurrentHashMap
val m = ConcurrentHashMap[String, Int]()
m.put("a", 1)
import scala.jdk.CollectionConverters.*
val s: List[Int] = javaList.asScala.toList
@varargs def log(xs: String*) = ()             // also emits a Java varargs method
@throws[IOException] def read() = ???          // declares the checked exception for Java callers
object Util { @static val Version = "1" }      // a real JVM static field (needs a companion class Util)
// Java null: under -Yexplicit-nulls, Java members get "flexible" types T? with T | Null <: T? <: T

// Scala.js
import scala.scalajs.js
import scala.scalajs.js.annotation.*
@js.native @JSImport("bar.js", "Foo")
class Foobaz extends js.Object:
  def bar(x: Int): String = js.native
@JSExportTopLevel("greet") def greet(n: String) = s"hi $n"
val dyn = js.Dynamic.global.document.title    // untyped access

// Scala Native
import scala.scalanative.unsafe.*
@extern object libc:
  def malloc(n: CSize): Ptr[Byte] = extern
  def puts(s: CString): CInt = extern
@link("z") @extern object zlib { def zlibVersion(): CString = extern }
Zone { libc.puts(toCString("hi")) }
libc.puts(c"literal C string")
```

---

## 17. Language-specific forms

### `for` comprehensions desugar to method calls **(real, spec)**

```scala
for x <- xs yield f(x)                     // xs.map(x => f(x))
for x <- xs; y <- ys yield (x, y)          // xs.flatMap(x => ys.map(y => (x, y)))
for x <- xs if p(x) yield x                // xs.withFilter(x => p(x)).map(x => x)
for x <- xs do g(x)                        // xs.foreach(x => g(x))
// any type with map/flatMap/withFilter/foreach works: Option, Either, Future, IO, parsers
```

### Multiversal equality

```scala
import scala.language.strictEquality       // `==` needs a CanEqual instance
case class Id(n: Int) derives CanEqual
Id(1) == Id(2)                              // ok
Id(1) == 1                                  // error under strictEquality
given CanEqual[Id, Int] = CanEqual.derived  // opt a pair of types in
```

### Implicit conversions, `into`

```scala
given Conversion[Int, Expr] = Const(_)       // definition needs no import;
import scala.language.implicitConversions    // using it implicitly needs this import (warning otherwise)
def ++(elems: into[IterableOnce[A]]): List[A]   // `into[T]` (stable 3.9): conversions allowed here, no import
into trait Expr                                 // `into` modifier: conversions into this type allowed
```

### Context functions as DSLs **(real, abridged from reference: context-functions)**

```scala
def table(init: Table ?=> Unit) = { given t: Table = Table(); init; t }
def row(init: Row ?=> Unit)(using t: Table) = { given r: Row = Row(); init; t.add(r) }
def cell(str: String)(using r: Row) = r.add(Cell(str))
table:
  row:
    cell("top left")
    cell("top right")
```

### scala-cli directives and `@main`

```scala
//> using scala 3.10.1
//> using dep com.lihaoyi::os-lib::0.11.4
//> using options -Wunused:all
//> using test.dep org.scalameta::munit::1.0.2
@main def run(path: String, times: Int = 1): Unit = ???   // `scala run.scala -- file.txt 3`
```

### Source versions and feature flags

```scala
import scala.language.`3.10`          // pin the source version for one file (also `-source 3.10`)
import scala.language.`future`        // opt into announced future rules
import scala.language.`3.11-migration`   // warnings + -rewrite for the next version (nightly)
import scala.language.postfixOps      // also: dynamics, reflectiveCalls, implicitConversions, existentials
import scala.language.experimental.captureChecking   // one object per experimental feature (§19)
```

---

## 18. A complete file

**(sketch)** A small rate limiter service: package, imports, an opaque type, an enum, a type class with givens, an extension, a case class with `derives`, pattern matching, `for` comprehension over `Either`, `boundary`, context bound, a `given` executor, `@main`, and `end` markers.

```scala
//> using scala 3.10.1
package ratelimit

import scala.collection.mutable
import scala.concurrent.duration.*
import scala.util.boundary, boundary.break

object Ids:
  opaque type ClientId = String
  object ClientId:
    def parse(s: String): Either[String, ClientId] =
      if s.matches("[a-z0-9-]{3,32}") then Right(s) else Left(s"bad client id: $s")
  extension (id: ClientId) def value: String = id
import Ids.*

enum Decision derives CanEqual:
  case Allow(remaining: Int)
  case Deny(retryAfter: FiniteDuration)

trait Render[A]:
  extension (a: A) def render: String
object Render:
  given Render[Decision]:
    extension (d: Decision) def render = d match
      case Decision.Allow(n)   => s"200 OK ($n left)"
      case Decision.Deny(wait) => s"429 Too Many Requests (retry in ${wait.toSeconds}s)"

final case class Policy(limit: Int, window: FiniteDuration)

final class Limiter(policy: Policy, clock: () => Long):
  private val hits = mutable.Map.empty[ClientId, List[Long]]

  def check(id: ClientId): Decision =
    val now    = clock()
    val recent = hits.getOrElse(id, Nil).filter(t => now - t < policy.window.toMillis)
    if recent.sizeIs < policy.limit then
      hits(id) = now :: recent
      Decision.Allow(policy.limit - recent.size - 1)
    else
      val oldest = recent.min
      Decision.Deny((policy.window.toMillis - (now - oldest)).millis)
  end check
end Limiter

def firstDenied(l: Limiter, ids: List[ClientId]): Option[ClientId] =
  boundary:
    for id <- ids do
      if l.check(id) match { case _: Decision.Deny => true; case _ => false } then
        break(Some(id))
    None

def describe[A: Render](xs: List[A]): String = xs.map(_.render).mkString("\n")

@main def demo(rawIds: String*): Unit =
  val parsed: Either[String, List[ClientId]] =
    rawIds.toList.foldRight(Right(Nil): Either[String, List[ClientId]]): (raw, acc) =>
      for id <- ClientId.parse(raw); rest <- acc yield id :: rest
  parsed match
    case Left(err) => Console.err.println(err)
    case Right(ids) =>
      val limiter = Limiter(Policy(limit = 2, window = 1.second), () => System.currentTimeMillis)
      println(describe(ids.map(limiter.check)))
      println(s"first denied: ${firstDenied(limiter, ids).map(_.value)}")
```

---

## 19. Syntax that changed recently or is unstable

| Form | Status |
| --- | --- |
| Indentation syntax, `then`/`do`, `end` markers, `enum`, `given`/`using`, `extension`, `export`, `opaque`, top-level definitions, trait parameters, `?` wildcards, `*` imports, `as` renames, `xs*` splices | New in 3.0 |
| Colon arguments `xs.map: x =>` (`fewerBraces`) | Standard since 3.3 |
| `_` as a type wildcard | Deprecated since 3.4 (use `?`) |
| New `given` syntax (`given x: [T: C] => C[List[T]]`), named and aggregate context bounds (`[T: {A, B as b}]`), clause interleaving | Since 3.6; old `given ... with` / `using` form to be deprecated |
| Named tuples, named patterns on case classes, `Selectable.Fields` | Standard since 3.7 |
| `for` starting with an alias, simpler desugaring (`betterFors`), `runtimeChecked` | Standard since 3.8; JDK 17+ required |
| `into[T]` and the `into` modifier | Stable since 3.9 |
| `\s` escape; `strictEqualityPatternMatching` on by default; `A with B` as a type is an error; `this` in top-level definitions forbidden; `->` is an inline method | 3.10 |
| Relaxed lambdas (`: x => e` on one line, bare `case` lambdas), `@unroll`, package-object values | Preview in 3.10 (`-preview`) |
| Old import syntax (`_` wildcard, `=>` rename) | Warns from 3.11 (nightly), to be dropped |
| Capture checking (`^`, `->`, `.rd`, `update`, `consume`, `fresh`, `uses`, classifiers), separation checking, safe mode | Experimental; `cap` renamed `any` (2026), reach capabilities dropped in 3.10 |
| `erased`, `saferExceptions`/`throws`, `namedTypeArguments`, `genericNumberLiterals`, `modularity` (`tracked`), `multiSpreads`, `subCases`, `methodBlockEndMarkers`, `dedentedStringLiterals`, `inlineTraits`/`specializedTraits`, `magic` (spec strings), `quotedPatternsWithPolymorphicFunctions`, macro annotations, `-Yexplicit-nulls` | Experimental |
| Dropped from Scala 2: `do`-`while`, procedure syntax, symbol literals, existential `forSome`, abstract type projection, `DelayedInit`, early initializers, auto-application, non-local `return` from lambdas, XML literals (still parsed, to be dropped), `private[this]` (deprecated) | Removed or deprecated |

Feature imports live in `scala.language` (`implicitConversions`, `postfixOps`, `dynamics`, `reflectiveCalls`, `strictEquality`, `adhocExtensions`, `noAutoTupling`, `unsafeNulls`, source versions `3.0` … `3.11-migration`, `future`) and `scala.language.experimental` (one object per experimental feature; deprecated objects mark features that became standard).

---

## Sources

Read on 2026-12-20 from `scala/scala3` `main` (raw Markdown under `docs/_docs/` and `docs/_spec/`), the nightly of the reference published for 3.10.1.

- Grammar: [syntax summary](https://docs.scala-lang.org/scala3/reference/syntax.html); [internals/syntax.md](https://github.com/scala/scala3/blob/main/docs/_docs/internals/syntax.md) (experimental productions); [spec ch. 1 lexical syntax](https://github.com/scala/scala3/blob/main/docs/_spec/01-lexical-syntax.md); [spec ch. 6 expressions](https://github.com/scala/scala3/blob/main/docs/_spec/06-expressions.md) (operator precedence)
- Layout and keywords: [indentation](https://docs.scala-lang.org/scala3/reference/other-new-features/indentation.html), [control-syntax](https://docs.scala-lang.org/scala3/reference/other-new-features/control-syntax.html), [soft-modifier](https://docs.scala-lang.org/scala3/reference/soft-modifier.html), [operators](https://docs.scala-lang.org/scala3/reference/changed-features/operators.html), [match-syntax](https://docs.scala-lang.org/scala3/reference/changed-features/match-syntax.html)
- Literals: [binary-literals](https://docs.scala-lang.org/scala3/reference/other-new-features/binary-literals.html), [interpolation-escapes](https://docs.scala-lang.org/scala3/reference/changed-features/interpolation-escapes.html), [numeric-literals](https://docs.scala-lang.org/scala3/reference/experimental/numeric-literals.html), [dedented-string-literals](https://docs.scala-lang.org/scala3/reference/experimental/dedented-string-literals.html), [symlits](https://docs.scala-lang.org/scala3/reference/dropped-features/symlits.html), [xml](https://docs.scala-lang.org/scala3/reference/dropped-features/xml.html)
- Declarations and functions: [givens](https://docs.scala-lang.org/scala3/reference/contextual/givens.html), [context-bounds](https://docs.scala-lang.org/scala3/reference/contextual/context-bounds.html), [using-clauses](https://docs.scala-lang.org/scala3/reference/contextual/using-clauses.html), [given-imports](https://docs.scala-lang.org/scala3/reference/contextual/given-imports.html), [extension-methods](https://docs.scala-lang.org/scala3/reference/contextual/extension-methods.html), [right-associative-extension-methods](https://docs.scala-lang.org/scala3/reference/contextual/right-associative-extension-methods.html), [context-functions](https://docs.scala-lang.org/scala3/reference/contextual/context-functions.html), [conversions](https://docs.scala-lang.org/scala3/reference/contextual/conversions.html), [enums](https://docs.scala-lang.org/scala3/reference/enums/enums.html), [export](https://docs.scala-lang.org/scala3/reference/other-new-features/export.html), [targetName](https://docs.scala-lang.org/scala3/reference/other-new-features/targetName.html), [creator-applications](https://docs.scala-lang.org/scala3/reference/other-new-features/creator-applications.html), [parameter-untupling](https://docs.scala-lang.org/scala3/reference/other-new-features/parameter-untupling.html), [open-classes](https://docs.scala-lang.org/scala3/reference/other-new-features/open-classes.html), [trait-parameters](https://docs.scala-lang.org/scala3/reference/other-new-features/trait-parameters.html), [toplevel-definitions](https://docs.scala-lang.org/scala3/reference/other-new-features/toplevel-definitions.html), [main-functions](https://docs.scala-lang.org/scala3/reference/changed-features/main-functions.html), [named-tuples](https://docs.scala-lang.org/scala3/reference/other-new-features/named-tuples.html), [into](https://docs.scala-lang.org/scala3/reference/other-new-features/into.html)
- Patterns and control: [pattern-matching](https://docs.scala-lang.org/scala3/reference/changed-features/pattern-matching.html), [pattern-bindings](https://docs.scala-lang.org/scala3/reference/changed-features/pattern-bindings.html), [vararg-splices](https://docs.scala-lang.org/scala3/reference/changed-features/vararg-splices.html), [wildcards](https://docs.scala-lang.org/scala3/reference/changed-features/wildcards.html), [imports](https://docs.scala-lang.org/scala3/reference/changed-features/imports.html), [better-fors](https://docs.scala-lang.org/scala3/reference/other-new-features/better-fors.html), [runtimeChecked](https://docs.scala-lang.org/scala3/reference/other-new-features/runtimeChecked.html), [sub-cases](https://docs.scala-lang.org/scala3/reference/experimental/sub-cases.html), [this-qualifier](https://docs.scala-lang.org/scala3/reference/dropped-features/this-qualifier.html)
- Experimental and preview: [experimental overview](https://docs.scala-lang.org/scala3/reference/experimental/overview.html), [preview overview](https://docs.scala-lang.org/scala3/reference/preview/overview.html), [relaxed-lambdas](https://docs.scala-lang.org/scala3/reference/preview/relaxed-lambdas.html), [unrolled-defs](https://docs.scala-lang.org/scala3/reference/preview/unrolled-defs.html), [package-object-values](https://docs.scala-lang.org/scala3/reference/preview/package-object-values.html), [named-typeargs](https://docs.scala-lang.org/scala3/reference/experimental/named-typeargs.html), [canthrow](https://docs.scala-lang.org/scala3/reference/experimental/canthrow.html), [erased-defs](https://docs.scala-lang.org/scala3/reference/experimental/erased-defs.html), [modularity](https://docs.scala-lang.org/scala3/reference/experimental/modularity.html), [method-block-end-markers](https://docs.scala-lang.org/scala3/reference/experimental/method-block-end-markers.html), [spec-strings](https://docs.scala-lang.org/scala3/reference/experimental/spec-strings.html), [explicit-nulls](https://docs.scala-lang.org/scala3/reference/experimental/explicit-nulls.html), [experimental-defs](https://docs.scala-lang.org/scala3/reference/other-new-features/experimental-defs.html); capture checking: [basics](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/basics.html), [classes](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/classes.html), [classifiers](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/classifiers.html), [mutability](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/mutability.html), [separation-checking](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/separation-checking.html), [how-to-use](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/how-to-use.html)
- Metaprogramming: [inline](https://docs.scala-lang.org/scala3/reference/metaprogramming/inline.html), [compiletime-ops](https://docs.scala-lang.org/scala3/reference/metaprogramming/compiletime-ops.html), [macros](https://docs.scala-lang.org/scala3/reference/metaprogramming/macros.html), [match-types](https://docs.scala-lang.org/scala3/reference/new-types/match-types.html)
- Library: [language.scala](https://github.com/scala/scala3/blob/main/library/src/scala/language.scala) (feature and source-version imports, with the version each experimental import became standard)
- Release notes: [3.8.0](https://github.com/scala/scala3/releases/tag/3.8.0), [3.9.0](https://github.com/scala/scala3/releases/tag/3.9.0), [3.10.0](https://github.com/scala/scala3/releases/tag/3.10.0); release dates from the GitHub releases API
- Back ends: [Scala.js facade types](https://www.scala-js.org/doc/interoperability/facade-types.html), [Scala Native interop](https://scala-native.org/en/stable/user/interop.html)
- Not verified: the `X: Precise` bound's current status; whether `0755`-style leading zeros are rejected (the grammar allows only `0` or a non-zero first digit); exact compiler messages not quoted from a source; every **(sketch)**.
