# Effekt: syntax

Describes Effekt **v0.89.0** (2026-12-14), checked against the compiler at `main` `7a76a63` (2026-12-17). Effekt has no written grammar; the reference is the hand-written lexer and parser ([`Lexer.scala`](https://github.com/effekt-lang/effekt/blob/main/effekt/shared/src/main/scala/effekt/Lexer.scala), [`Parser.scala`](https://github.com/effekt-lang/effekt/blob/main/effekt/shared/src/main/scala/effekt/Parser.scala), [`Precedence.scala`](https://github.com/effekt-lang/effekt/blob/main/effekt/shared/src/main/scala/effekt/Precedence.scala)), the [language tour](https://effekt-lang.org/tour), and the standard library ([`libraries/common`](https://github.com/effekt-lang/effekt/tree/main/libraries/common)).

Blocks are **(real)** when copied from the tour, docs, stdlib or compiler tests, and **(sketch)** when composed for this page from forms the parser accepts. Grammar fragments in `ebnf` blocks are transcribed by us from the parser's comments and code. Nothing here was compiled; forms marked **(unverified)** were not confirmed in the sources. Back to [overview](overview.md); semantics are on [effects](effects.md) and [type-system](type-system.md).

---

## 1. Lexical structure

### Comments

```effekt
// line comment
/* block comment; /* a nested opener is ignored, so block comments do not nest */
/// doc comment: attaches to the next definition, constructor or operation
#!/usr/bin/env effekt      // shebang lines are allowed at the very start of a file
```

A run of `///` lines before `module` documents the module. Docs are rendered by `effekt --write-docs`.

### Identifiers

```ebnf
ident     ::= nameFirst nameRest*
nameFirst ::= 'a'..'z' | 'A'..'Z' | '_'
nameRest  ::= nameFirst | '0'..'9' | '!' | '?' | '$'
qualified ::= ident ('::' ident)*
```

```effekt
val isEmpty? = true        // `?`, `!` and `$` may appear after the first character
outer::inner::x            // qualified name through namespaces
def foo::bar() = 1         // a definition may itself be declared under a qualified name (sketch)
```

Identifiers are ASCII only. No naming rule is enforced; by convention types, interfaces and constructors are `UpperCamel`, functions and values `lowerCamel`, and effect operations declared with `effect` often lower-case (`effect yield(x: Int): Unit`). Because `!` continues an identifier, `x!=y` lexes as `x!` `=` `y`; write `x != y` (the lexer warns on missing spaces around binary operators, v0.56.0).

### Whitespace, layout and semicolons

Effekt is not indentation-sensitive. Statements in a `{ … }` block are separated by `;` **or a newline**; a newline before `(`, `[` or `{` ends the expression, so an argument list cannot start on the next line. **(real, parser comment)**

```effekt
// argument lists cannot follow a linebreak:
//   foo      ==    foo;
//   ()             ()
```

```effekt
def f() = {
  val x = 1; val y = 2      // `;` separates on one line
  println(x + y)            // a newline separates otherwise
}                           // a block ending without an expression returns ()
```

Definitions (`def`, `val`, `var`, `type`, …) are allowed only inside braces. A function body without braces is a single expression.

### Keywords

Reserved (from `TokenKind.keywords`): **(real, `Lexer.scala`)**

```text
let  true  false  val  var  if  else  while  type  effect  interface
try  with  case  do  match  def  module  import  export  extern
include  record  box  unbox  return  region  resource  new  and  is
namespace  private
```

`let` and `export` are reserved but not used by the source grammar (they belong to the Core IR's own parser). `include` appears only in `extern include`.

Soft keywords (ordinary identifiers that the parser treats specially in some positions): **(real, `Lexer.scala`)**

```text
resume   // the continuation inside a handler clause
in       // var x in r = …
at       // capture sets: T at {c}, def f() at {io}
_        // wildcard pattern / ignored parameter
```

Contextual names: the feature flags of `extern` bodies (`js`, `jsNode`, `jsWeb`, `chez`, `chezCPS`, `chezCallCC`, `chezMonadic`, `llvm`, `c`, `default`) and the implicit parameter names `sourcePosition` and `callId`.

## 2. Literals

```effekt
// Int: 64-bit decimal; no separators, no suffixes, no octal/binary
0  42  -7                      // `-` directly before a digit is part of the literal
0xDEADBEEF                     // hex Int: exactly 8 hex digits (since v0.83.0)

// Byte
0xFF                           // hex Byte: exactly 2 hex digits (since v0.61.0)

// Double: digits '.' digits; no exponent form, no leading/trailing dot
3.14  -0.5

// Bool, Unit
true  false  ()

// Char: one code point
'c'  '\n'  'Ξ'  '\u{1F600}'
```

```effekt
// String: single line, escapes \\ \" \' \$ \n \r \t \uXXXX \u{…}
"hello\tworld\n"
"price: \${not a splice}"      // \$ escapes the interpolation opener

// Multi-line string: no escapes, interpolation allowed
"""
  line one
  line two
"""

// Line-based raw strings (since v0.84.0, labelled "Feature/Experiment"):
// `#|` to end of line, no escapes; consecutive lines join with a newline
val foo = #|Hello World!
          #|Second line \n #1 // doo de      (all of this is string content)
```

**(real, `examples/pos/string/raw_strings.effekt`; prints `Second line \n #1 // doo de`)**

```effekt
// Interpolation: prefix names the handler; `s` builds a String (stdlib stringbuffer)
s"hello ${name}, you are ${age.show}"
s#|raw with ${"interpolation"}
pretty"${expr}"                // any function taking { () => Unit / {write, splice[A]} }
foo::bar"…${x}…"               // qualified interpolators work
"${x}"                         // no prefix: defaults to `s` with a warning (v0.60.0)
```

```effekt
// Lists: sugar for Cons/Nil
[]  [1, 2, 3]                  // Cons(1, Cons(2, Cons(3, Nil())))

// Tuples: sugar for effekt::Tuple2 … Tuple6 records
(1, "a")  (1, 2, 3)            // there are no one-element tuples; `(x)` is grouping

// Records and constructors are calls
Vec2d(1, 2)  Some(3)  None()   // a nullary constructor needs its ()
```

No literal syntax exists for maps, sets, arrays, ranges, regexes, durations, symbols or byte strings: these are library values (`array::fromList`, `map::…`, `regex`, `bytearray`). `..` is a definable operator, not a range literal (§9).

## 3. Bindings and declarations

```effekt
val x = 42                       // immutable value
val y: Int = 42                  // annotated
val z = { val a = 1; a + 1 }     // the right-hand side is a statement; a block is allowed

var count = 0                    // mutable, stack-allocated in the enclosing region
var name: String = "a"
count = count + 1                // assignment
count += 1                       // also -=, *=, /= (desugar to infixPlus etc.); variables only
var x in r = 1                   // allocate in an explicit region `r` (see §12)

def counter = new Counter { … }  // `def` binds a computation (block, object) without parameters
def c: Counter = new Counter { … }
```

A `var` must be initialized: `var x: Int;` is a parse error. Top-level `val` and `def` are allowed (`val PI: Double = _pi()` in the stdlib); the parser also accepts a top-level `var` (semantics not confirmed, **unverified**).

Destructuring and refutable bindings: **(real, tour "Records", `examples/pos/issue1486.effekt`)**

```effekt
val (first, second) = t                  // tuple pattern
val Vec2d(a, b) = vec                    // constructor pattern
val Some(x) = { o } else { 0 }           // refutable: `else` runs when the pattern fails
val Some(x) and x > 2 = { o } else { 0 } // with a guard
val (c, d) = {                           // block on the right (since v0.86.0)
  val (p, q) = (1, 2)
  (q, p)
}
```

Scoping is lexical and block-structured; a later `val` with the same name shadows an earlier one. Only top-level functions can be mutually recursive (tour "Functions").

`with` binds the rest of a block as a block argument (§8): `with val x = f(…)`, `with def {c} = fresh(0)`.

## 4. Functions

```ebnf
funDef   ::= 'def' qualified typeParams? valueParams? blockParams* ('at' captureSet)? (':' type)? '=' stmts
blockDef ::= 'def' qualified ('at' captureSet)? (':' blockType)? '=' expr
```

```effekt
def fib(n: Int): Int =                        // recursive: return type required
  if (n == 0 || n == 1) 1 else fib(n - 1) + fib(n - 2)

def twice(x: Int) = x * 2                     // return type inferred (non-recursive)
def identity[A](x: A): A = x                  // type parameters in [ ]
def div(a: Double, b: Double): Double / { Exception } = …   // result type, then effects after `/`
def helloWorld() at {io} = println("hello")   // assert the captures (since v0.47.0)
def main() = { println("hello, world") }      // entry point; must have no effects
```

Parameters: value parameters in `( )`, each block parameter in its own `{ }`, always fully applied (no currying, no partial application, no default or variadic parameters).

```effekt
def myMap[A, B](xs: List[A]) { f: A => B }: List[B] = …       // one block parameter
def fresh[T](init: Int) { prog: {Cell} => T }: T = …          // block param taking a block param
def add {c1: Cell} {c2: Cell} {dst: Cell} = dst.set(c1.get + c2.get)   // no value params
def useCounter {c: Counter} = …                               // a capability as a block param
def exampleProgram {r: Region} = …                            // a region as a block param
def repeater { f: () => Unit }: Int => Unit at { f } = …      // result type mentions a block param
```

**(real, tour "Computations", website "Multiple Named Handlers", tour "Regions", ECB paper)**

Implicit parameters (`?`, since v0.68.0) are filled by a binding of the same name and type at the call site: **(real, tour "Name-based implicits")**

```effekt
def mySort2[A](x: List[A]){ ?compare: (A, A) => Ordering }: List[A] = …
def foo(?context: String): Unit = println(s"Called from ${context}")
def printSourcePos(?sourcePosition: SourcePosition): Unit = …   // compiler fills file/line/column
def here(?callId: Int): Int = callId                            // compiler fills a per-call-site id
def mySort3[A](x: List[A], ?compare: (A, A) => Ordering at {}): List[A] = …  // boxed implicit value
```

Calls: **(sketch, from tour forms and `examples/pos/named_arg.effekt`)**

```effekt
fib(5)
identity[Int](42)                     // explicit type arguments
[1, 2, 3].myMap { x => x * 2 }        // value args in ( ), block args in { }
f(1) { x => x } { y => y }            // several block arguments
useCounter {counter}                  // pass an existing block/capability by name
5.fib()                               // uniform function call syntax: receiver is the first argument
5.fib.show.println                    // parentheses may be omitted when there are no other args
length(x = 3.0, y = 4.0)              // named arguments, still in positional order (since v0.37.0)
12.increase(by = 2)
outer::double(21)                     // qualified call
```

Lambdas (block literals) appear only as block arguments, or after `box`: **(sketch, from parser `functionArg` and tour)**

```effekt
{ x => x + 1 }                        // one untyped parameter, no parentheses
{ (x, y) => x + y }                   // several
{ (x: Int, y: Int) => x + y }         // annotated
{ [A](x: A) => x }                    // type parameters
{ (n) {l} => if (n > 3) l.break() }   // value and block parameters
{ {l} => l.break() }                  // block parameters only
{ println("no parameters") }          // nullary: just statements
{ case Some(x) => x  case None() => 0 }            // lambda match on one argument
{ case Some(a), Some(b) => a + b  case _, _ => 0 } // lambda match on several (since v0.25.0)
```

Local functions are `def`s inside braces. There is no pipeline operator; UFCS chains (`xs.map { … }.filter { … }`) play that role. Operators are functions with fixed names (§9). Recursion is direct; loops are `while` or library functions over effects (§8).

## 5. Types

```ebnf
type      ::= functionType ('at' captureSet)? ('/' effects)?
functionType ::= refType ('=>' atomicType ('/' effects)?)?
              |  typeParams? ('(' type, … ')')? ('{' (ident ':')? type '}')* '=>' atomicType ('/' effects)?
              |  atomicType
atomicType ::= refType | '(' type ',' type, … ')' | '(' type ')'
refType   ::= qualified ('[' type, … ']')?
effects   ::= refType | '{' refType, … '}'
captureSet ::= qualified | '{' qualified, … '}'
```

```effekt
// Built-in value types
Int  Double  Bool  String  Char  Byte  Unit
Any      // top
Nothing  // bottom: the result of aborting operations

// Built-in block types
Region   IO

// Applied types (stdlib ADTs and records)
List[Int]  Option[String]  Result[Int, IOError]  Ref[Int]  Array[Double]

// Tuples: (A, B) … up to six elements, sugar for Tuple2 … Tuple6
(String, Int)

// Function (block) types: value params in ( ), block params in { }
Int => Bool                          // one value parameter, no parentheses needed
(Int, Int) => Int
() => Unit
=> Unit                              // no parameter list at all: a thunk, as in { body: => Unit }
[A](A) => A                          // polymorphic (higher-rank allowed)
(Int) { Label } => Unit              // value and block parameters
[A](A){ A => A } => A
{ f: () => Unit } => Int             // a named block parameter, referable in the result

// Effects on a function type or a result
() => Unit / Yield[Int]
() => Unit / { Yield[Int], Exception[IOError] }
Double / { Exception }               // result type of a def: "Double, requires Exception"

// Boxed (first-class) function types carry a capture set
() => Unit at {}                     // captures nothing
() => Unit at {io, r}
(Int => Unit) at io                  // single capture without braces
() => Unit / {get} at {io}           // effects and captures together
Exception at {exc}                   // a boxed object/capability
```

Interfaces (`Counter`, `Exception[E]`) and `Region` are block types: they can be parameters in `{ }` but are values only when boxed. Effect sets are sets: `{ Foo, Foo }` is `{ Foo }`.

Aliases: **(real, tour and `examples/pos/effectalias.effekt`)**

```effekt
type Point = (Int, Int)               // value type alias
effect Pure = {}                      // effect set alias
effect Parser = {read, fail, fork}
effect Single[S] = Parametric[S]
effect repr = repr::tree[repr::Leaf, repr::Kind, Unit]   // alias to an applied interface (stdlib)
```

Not in the language: union, intersection, literal, singleton, structural record, dependent, refinement, mapped or conditional types; no type classes, kinds annotations or type-level functions; no newtype (use a one-field `record`); no subtyping on value types (removed v0.56.0); no cast operator.

## 6. Data type declarations

```effekt
// Algebraic data type: constructors separated by newlines or `;`
type FileSystem {
  File(name: String, content: String)
  Directory(name: String, children: List[FileSystem])
}

type Option[A] {
  None()                              // field list is required, even when empty
  Some(value: A)
}

// Existential type parameter: on the constructor, not on the type
type Exists {
  Op[Z](el: Z, combine: (Z, Z) => Z at {}, show: Z => String at {})
}

// Record: a single-constructor type with field accessors
record Vec2d(x: Int, y: Int)
record Tuple2[A, B](first: A, second: B)
record on[E]()                        // a field-less record used as a type proxy
```

**(real, tour "Datatypes", `examples/pos/exists.effekt`, stdlib)** Function-typed fields must be boxed (`… at {}`). Variant fields cannot be selected with `.`; record fields can (`vec.x`). No GADTs.

Interfaces (effect signatures and object types are the same construct): **(real, tour)**

```effekt
interface Exception {
  def throw(msg: String): Nothing
}

interface Yield[A] {
  def yield(x: A): Unit
}

interface Config {
  def port(): Int / { exc }           // an operation may itself require effects (bidirectional)
}

interface Assertion {
  def assert(condition: Bool, msg: String, ?sourcePosition: SourcePosition): Unit
}

// one-operation shorthand: an interface named after its only operation
effect tell(): Int                    // ≡ interface tell { def tell(): Int }
effect splice[A](x: A): Unit          // operations may be polymorphic
```

Objects implement interfaces with `new`; handlers implement them with `try … with` (§11): **(real, tour "Objects")**

```effekt
def counter = new Counter {
  def increment() = { count = count + 1 }
  def get() = count
}
```

There are no classes, inheritance, traits, type classes or instance declarations. `show` and a structural `repr` are derived by the compiler for every data, record and extern type, with no `deriving` clause; a user definition takes priority. Ad-hoc polymorphism is overloading (same name, different parameter types) plus `?implicit` parameters.

## 7. Patterns

```ebnf
pattern ::= '_' | ident | qualified '(' pattern, … ')' | literal | '(' pattern ',' pattern, … ')'
clause  ::= 'case' pattern (',' pattern)* ('and' guard)* '=>' stmts
guard   ::= expr ('is' pattern)?
```

```effekt
x match {
  case 0 => "zero"                            // literal
  case n and n < 0 => "negative"              // variable + boolean guard
  case _ => "positive"                        // wildcard
}

fs match {
  case File(name1, _) and name1 == name => true                // constructor pattern + guard
  case Directory(_, children) => children.any { c => containsFile(c, name) }
} else { false }                                               // default branch after the match

t match { case (first, second) => first }     // tuple pattern (needs ≥ 2 elements)
xs match { case Cons(x, Cons(y, _)) => x + y  case _ => 0 }   // nested

// pattern guard: `e is p` binds p's variables in the rest of the guards and the body
case Cons((k2, v), rest) and k == k2 => Some(v)
case Some(json) and json is Dict(fields) and fields.lookup("user") is Some(u) => …
```

**(real, tour "Datatypes", `examples/pos/with_val_and_else.effekt`; first block is a sketch)**

Write nullary constructors with parentheses in patterns: `case None() =>`. A bare `case None =>` binds a new variable named `None` (the parser reads an identifier without `(` as a variable pattern). Qualified names cannot bind variables.

Where patterns appear: `match` clauses, lambda match `{ case … }`, destructuring `val p = … else …`, `with val p = …`, and `is` inside `if`/`while` conditions and guards. Not available: or-patterns, as-patterns, list-literal patterns, range patterns, type tests, record patterns by field name, view patterns. The match is checked for exhaustiveness.

## 8. Expressions and control flow

```effekt
// if: parentheses required; else optional (then the result is ())
if (b == 0.0) { do throw("division by zero") } else { a / b }
if (n <= 0) true else odd(n - 1)
if (x > 0) println("positive")
if (file is File(name, content)) { println(name) }            // pattern condition
if (a is Some(x) and x > 2 and b is Some(y)) { … }             // conditions chained with `and`

// match: postfix, optional else
opt match { case Some(v) => v  case None() => 0 }
e match {}                                                     // empty match eliminates Nothing

// while: the only built-in loop; optional `else` runs when the loop ends
while (iters < n) {
  iters = iters + 1
} else { println("ran " ++ show(iters)) }
while (d is Directory(_, children) and children is Cons(first, _)) { d = first }

// blocks are expressions; the last expression is the value
val r = { val a = 1; a + 1 }

// return: only as the final statement of a block (there is no early return)
def f(): Int = { val x = 1; return x + 1 }
```

**(real, tour "Loops", "Datatypes"; others sketch)**

Library control flow, built from blocks and effects: **(real, tour "Loops", stdlib `effekt.effekt`, `control.effekt`)**

```effekt
each(1, 11) { (n) => if (n.mod(2) == 0) println(n) }           // start inclusive, end exclusive
each(1, 11) { (n) {l} => if (n.mod(2) == 0) println(n) else l.continue() }
repeat(2) { println("Effekt!") }
loop { {l} => … l.break() … }                                  // control::loop with a Label
loop { do stop() }                                             // effekt::loop over the `stop` effect
xs.foreach { x => sum = sum + x }
```

`break`/`continue` are operations of the `Label` interface handled by `loop`/`each`, so early exit and early return are effects (`stop`, `Exception`, a never-resumed operation). There are no `for` comprehensions and no ternary operator (`if` is an expression).

`with` flattens nesting: it passes the rest of the current block as the last block argument. **(real, tour "Effects and handlers"; `examples/pos/withdefstatement.effekt`, `with_val_*.effekt`)**

```effekt
with collect(limit)                        // collect(limit) { filter {…} { fib() } }
with filter { x => x.mod(2) == 0 }
fib()

with on[IOError].panic;                    // rest of the block runs under the handler
with def {target} = fresh(0)               // binds the block argument's block parameter
with def c1 = fresh(0)
with val Tuple2(i, x) = list.foreach;      // binds the block argument's value parameter
with val i, Pos(j, x) = xs.foreachIndex;   // several, with patterns (since v0.57.0)
with val obj and obj is Dict(fields) = data() else None()   // guards and fallback
```

There is no do-notation, `let … in`, or pipeline operator: effects are direct style, and UFCS plus `with` cover the rest.

## 9. Operators

Binary operators are calls to functions with fixed names, so any of them can be defined (overloaded by type) by writing `def infixName`. `||` and `&&` pass both operands as blocks (short-circuit). **(real, `Parser.scala` `opName`)**

| Operator | Function | Stdlib defines it for |
| --- | --- | --- |
| `\|\|` | `infixBarBar { => Bool } { => Bool }` | Bool |
| `&&` | `infixAmpAmp` | Bool |
| `\|` | `infixBar` | — (user-definable) |
| `&` | `infixAmp` | — |
| `==` `!=` | `infixEq` `infixNeq` | Unit, Int, Double, Char, String, Bool, Byte |
| `<` `<=` `>` `>=` | `infixLt` `infixLte` `infixGt` `infixGte` | Int, Double, String, Char |
| `..` `...` | `infixDotDot` `infixDotDotDot` | — |
| `~` `~>` `<~` | `infixTilde` `infixTildeGt` `infixLtTilde` | — |
| `++` | `infixPlusPlus` | String, List, Heap |
| `--` | `infixMinusMinus` | — (since v0.86.0) |
| `+` `-` | `infixPlus` `infixMinus` | Int, Double |
| `<<` `>>` | `infixLtLt` `infixGtGt` | — |
| `^` `^^` | `infixHat` `infixHatHat` | — |
| `*` `/` | `infixStar` `infixSlash` | Int, Double (`/` truncates on Int) |
| `:=` | `infixColonEq` | `Ref[T]` (set) |

Precedence is a **partial order**, loosest first; operators in different rows of one line are unrelated, and mixing unrelated operators without parentheses is a parse error (`Ambiguous infix operator precedence … Consider adding parentheses.`). **(real, transcribed from `Parser.precedenceTable`)**

```text
||                                   loosest
&&
|
&
==  !=  <  <=  >  >=                 non-associative: a < b < c is an error
..  ...  ~  ~>  <~
++  --  +  -  <<  >>  ^  ^^          only + and - share a level; e.g. a ++ b + c needs parentheses
*  /                                 * and / share a level
                                     tightest
```

All operators are left-associative except the comparisons (none). A repeated operator always uses its associativity (`a ++ b ++ c`). Other notes:

```effekt
x = e            // assignment, only to a variable
x += e           // compound assignment, only directly after a variable (also -= *= /=)
r := 3           // infixColonEq: Ref set
e match { … }    // postfix; in `a + b match {…}` it applies to `b`
e.f  e.f(x)      // selection and method/UFCS call bind tightest
not(b)  neg(n)   // there are no prefix operators; `!` and unary `-` are not expressions
n - 1            // `n-1` is a parse error: `-1` lexes as a literal (helpful message given)
bitwiseAnd(x, y) bitwiseOr  bitwiseXor  bitwiseShl  bitwiseShr  mod(x, y)  div(x, y)
```

User-defined operators: **(real, `examples/pos/operators.effekt`)**

```effekt
def infixLtLt(x: Int, y: Int): Int = bitwiseShl(x, y)
def infixBar(x: Int, y: Int): Int = bitwiseOr(x, y)
def infixDotDot(x: Int, y: Int): Unit / emit[Int] = range(x, y)

val rgb = (redValue << 16) | (greenValue << 8) | blueValue
for[Int] { 0 .. 255 } { v => println(v) }
```

New operator symbols cannot be introduced; only the fixed set above.

## 10. Errors

There are no built-in exceptions. Failure is an effect from the stdlib; `panic` aborts the program. **(real, stdlib `exception.effekt`, `partial.effekt`, `result.effekt`)**

```effekt
interface Exception[E] {
  def raise(exception: E, msg: String): Nothing
}
record WrongFormat()       // error kinds are plain types: MissingValue, OutOfBounds, RuntimeError, IOError, …

do raise(WrongFormat(), "expected a digit")   // raise
wrongFormat("expected a digit")               // helper: Nothing / Exception[WrongFormat]
panic("unreachable")                          // uncatchable abort (exit 1 on LLVM, throw on JS)

effect fail(): Nothing                        // lightweight failure (partial.effekt)
do fail()
```

Handling, by library functions that take the guarded code as a block: **(real, stdlib signatures; tour "IO")**

```effekt
try { prog() } with Exception[IOError] { def raise(e, msg) = … }   // a handler written out
on[IOError].panic { readFile("a.txt") }       // `on[E]` is a proxy for partial type application
with on[IOError].panic;                       // … or for the rest of the block
on[MissingValue].default { 0 } { lookup(k) }  // fall back to a value
with on[IOError].finalize { close(file) }     // run on normal exit or on Exception[IOError], then rethrow
report[E] { … }  ignore[E] { … }  panicOn[E] { … }
result[A, E] { … }                            // reify as Result[A, E]; .value re-raises
attempt { s.toInt } { 0 }                     // handle `fail` with a fallback
optionally { s.toInt }                        // fail ↦ None()
```

No `?`/`try!` sugar, no `defer`/`finally` keyword (`finalize` covers only `Exception[E]` of one `E`; see [effects §15](effects.md#15-resources-and-finalization)), no `assert` keyword (assertions are the `Assertion` effect of the `test` library, §15). Unhandled effects are compile errors.

## 11. Effects, async and concurrency

Declaring and performing: **(real, tour)**

```effekt
interface Yield[A] { def yield(x: A): Unit }
effect tell(): Int

do yield(a)                         // perform: handled by the lexically enclosing handler
do tell()
do splice[Int](42)                  // explicit type arguments
exc.throw("boom")                   // call an operation on a named capability directly
```

Handling: **(real, tour and docs; grammar from parser comment)**

```ebnf
try      ::= 'try' stmt handler+
handler  ::= 'with' (ident ':')? implementation
implementation ::= refType '{' opClause+ '}'          -- all operations
                 | refType '{' '}'                     -- interface with no operations
                 | refType '{' lambdaParams '=>' stmts '}'   -- one-operation shorthand
                 | refType '{' ('case' …)+ '}'          -- one-operation shorthand with patterns
opClause ::= 'def' ident typeParams? ('(' param, … ')')? ('{' blockParam '}')* (':' type)? '=' stmt
```

```effekt
try { div(a, b) } with Exception {
  def throw(msg) = panic(msg)                 // parameter types are inferred from the interface
}

try { prog() } with Yield[A] {                // type arguments on the handled interface
  def yield(x) = { out = Cons(x, out); resume(()) }
}

try { … } with exc: Exception {               // name the capability
  def throw(msg) = println("ERROR: " ++ show(msg))
}

try { … } with fail { () => [] }              // one-operation shorthand
  with flip { () => resume(true).append(resume(false)) }   // several handlers on one try

with tell { () => resume(bench::timestamp()) }   // shorthand: the parser names the clause after the
                                                  // interface, so it fits one-operation `effect`s
with splicing[Expr] { case Var(id) => do write(id) … }     // not a handler clause: a library call
                                                           // whose block argument is a lambda match
```

`resume` is bound implicitly in every clause; it is a block of type `R => T` (operation result → `try` result): **(real, tour and docs "Bidirectional Effects")**

```effekt
resume(())                          // continue once
resume(true); resume(false)         // continue twice (multi-shot)
                                    // not calling it aborts
queue.pushFront(box { resume(()) }) // box and store it, call it later
def port() = resume { do exc("No port configured.") }   // resume with a block: runs at the `do` site
```

Objects as capabilities, regions as capabilities, and explicit capability passing: **(real, tour "Captures")**

```effekt
def divide(n: Int, m: Int) {exc: Exception}: Int =
  if (m == 0) { exc.throw("uhoh") } else { n / m }

try { divide(10, 0) {exc} } with exc: Exception { def throw(msg) = … }
```

Boxing and unboxing: **(real, tour "Captures", "Computations")**

```effekt
val firstClass = box secondClass              // (() => Nothing / {}) at {exc}
val f = box { () => println("x") }            // box a block literal
val g = box { (x: Int) => x } at {}           // assert the capture set (syntax since v0.33.0)
box { [A](x: A) => x }                        // polymorphic boxed block
(unbox compare)(x, y)                         // explicit unbox (reintroduced v0.50.0)
f()                                           // unboxing is otherwise inserted automatically
```

Async and concurrency are library functions over the `async` resource; there is no `async`/`await` keyword, no channels, no actors and no cancellation syntax. **(real, stdlib `io.effekt`, `io/promise.effekt`; tour "IO")**

```effekt
extern def spawn[T](task: () => T at {io, async, global}) at async: Unit
def promise[T](task: () => T at {io, async, global}): Promise[T]

val p = promise(box { swap("a.txt", "b.txt") })
p.await
extern def readFile(path: String) at async: String = js "$effekt.capture(k => …)"   // suspend in JS
```

Generators are handlers over `Yield`-like effects (the stdlib has `emit[A]` and `read[A]` in `stream`); there is no generator syntax. Resource scopes are handlers (`finalize`) or `region r { … }` for memory scope (§12).

## 12. Ownership and memory syntax

No ownership, borrowing, lifetime, mode, quantity or linearity markers; no pointers, `unsafe` blocks or allocation syntax. What exists is scope syntax: **(real, tour "Regions", "Captures")**

```effekt
region r {                      // a named region (second-class value of type Region)
  var x in r = 1                // allocate a variable in it
  val closure = box { () => x } // type () => Int at {r}
}

def exampleProgram {r: Region} = { var x in r = 1 … }   // pass a region as a block parameter

import ref
val x = ref(1)                  // global heap cell, captured as `global`
x.get  x.set(2)  x := 3

val arr = array::allocate(10)   // mutable arrays (stdlib); unsafeGet/unsafeSet skip bounds checks
```

Capture sets (`at {r, io, exc}`) are the only memory-relevant annotation, and they are about scope, not freeing ([memory](memory.md)). C interop types (`C::Obj`, `C::String` with `C::free`) carry ownership in their doc comments only (§16).

## 13. Modules and visibility

```effekt
/// Optional module documentation
module io/filesystem        // optional; defaults to the file name; must equal the path from an include root

import effekt               // imports come right after `module`, nothing else in between
import io/error             // path segments separated by `/`
import ref

namespace outer {           // nested namespaces
  def double(n: Int): Int = n * 2
  namespace inner { val x = 21 }
}
outer::double(outer::inner::x)

namespace flat              // without braces: ranges over the rest of the current scope
def g() = 1                 // flat::g
```

**(real, tour "Namespaces"; stdlib headers)** Every top-level definition of an imported module is visible (there are no export lists or selective imports); names are resolved by overloading and qualified with `::`. `private def twice(…)` parses (visibility modifiers, v0.41.0), but no use of the flag was found in the name resolver or type checker at `7a76a63`, so its effect is **unverified**. There are no packages: libraries are directories added with `effekt --includes`.

## 14. Metaprogramming syntax

No macros, quotation, splicing of Effekt code, compile-time blocks, attributes, decorators, pragmas, `derive` clauses or reflection forms. The metaprogramming-like forms are:

```effekt
// string templates are effect programs (desugaring is real, from the stdlib comment)
"foo ${42} bar ${43}"   ~>   s { do write("foo "); do splice(42); do write(" bar "); do splice(43) }

// compiler-supplied implicit values
def f(?sourcePosition: SourcePosition, ?callId: Int) = …

// typed holes: type-check, panic if reached, reported to the editor with their context
def todo(): Int = <>
def g() = <{ val x = 42 + <" here's a string ">; println(x); <> }>   // code hole with a prose hole
<" natural language ${ someCode() } more text ">                    // prose with code splices (v0.36.0)

// extern bodies are target-language templates with ${…} splices (§16)
```

**(holes real, `examples/pos/issue1301.effekt`, condensed)** Derived `show`/`repr` need no syntax. See [metaprogramming](metaprogramming.md).

## 15. Specification and proof syntax

None: no contracts, invariants, refinements, theorems, tactics or ghost code. Testing is a library whose assertions are an effect: **(real, stdlib `test.effekt` docs)**

```effekt
import test

def main() = mainSuite("My Tests") {          // exits 1 on failure
  test("1 + 1 == 2") {
    assertEqual(1 + 1, 2)
  }
  test("parse") {
    assert(parse("42"), 42)                   // ?sourcePosition filled in by the compiler
    assertTrue(xs.isEmpty, "expected empty")
  }
}
```

Capture-set assertions (`def f() at {} = …`, `T at {}`) are the closest thing to a checked specification.

## 16. Foreign interface

```ebnf
externDef ::= 'extern' ( 'type' ident typeParams? ('=' body+)?
                       | 'interface' ident typeParams?
                       | 'resource' ident ':' blockType
                       | 'include' flag? "path"
                       | flag? string
                       | 'def' ident params ('at' captureSet)? ':' type '=' body+ )
body      ::= flag? template | flag '{' stmts '}'        -- `default { … }` is an Effekt fallback
flag      ::= js | jsNode | jsWeb | chez | chezCPS | chezCallCC | chezMonadic | llvm | c | default
```

```effekt
extern def add(n: Int, m: Int): Int = js "${n} + ${m}"     // default capture is {io}

extern def mul(x: Int, y: Int) at {}: Int =                // `at {}`: pure, may be inlined
  js "(${x} * ${y})"
  chez "(* ${x} ${y})"
  llvm "%z = mul %Int ${x}, ${y} ret %Int %z"

extern def not(b: Bool) at {}: Bool =
  js "!${b}"
  llvm """
    %p = extractvalue %Pos ${b}, 0
    ...
  """
  default { primNot(b) }                                    // Effekt implementation for other backends

extern def now() at io: Int = js "Date.now()"
extern def readln() at {io, async}: String = jsNode "$effekt.capture(callback => $effekt.readln(callback))"

extern type MyRef[T]                                        // opaque
extern type Array[T] = js "Array" chez "vector" llvm "%Pos" // per-backend representation
extern interface MyResource                                 // a new tracked resource type
extern resource foo: MyResource                             // … and an instance usable in capture sets

extern include js "./mycoollibrary.js"                      // include a whole file
extern include chezCallCC "../chez/callcc/seq0.ss"
extern js """
  function set$impl(ref, value) { ref.value = value; return $effekt.unit; }
"""                                                         // inline target code

extern def f(x: C::Int64): C::Int64 = c"f ${x}"            // easy C externs, LLVM only (since v0.71.0)
```

**(real, tour "FFI", stdlib `effekt.effekt`, `examples/llvm/c_extern_splice.effekt`)** Capture sets on externs are trusted. The tour's prose mentions `extern def {global, io, async} …` and `extern global def`; the parser accepts captures only in the `at` position shown above.

## 17. Language-specific forms

Value vs computation positions are the form most specific to Effekt: **(real, tour "Computations")**

| | Values (parentheses, `val`) | Computations (braces, `def`) |
| --- | --- | --- |
| Terms | `42`, `"hello"`, `Cons(1, Nil())`, `box { [A](x: A) => x }` | `{ [A](x: A) => x }`, `new Exception { … }`, `region r { … }`, `unbox exc` |
| Types | `Int`, `List[Int]`, `[A](A) => A at {}` | `[A](A) => A`, `Exception`, `Region` |
| Bound by | `val x = …`, `(x: T)` | `def f = …`, `{ f: T }`, `try … with c: I` |
| Passed as | `f(x)` | `f {g}`, `f { x => … }` |

Literate programs: `.effekt.md` files compile their ```` ```effekt ```` fences (the website also uses `effekt:repl`, `effekt:sketch`, `effekt:hide`, `effekt:ignore` fence variants).

## 18. A complete file

**(sketch; composed from the forms above, not compiled)**

```effekt
/// A tiny stack calculator with pluggable output and failure.
module calc

import string
import exception
import test

type Instr {
  Push(n: Int)
  Add()
  Mul()
  Print()
}

record StackUnderflow()

interface Out { def emit(line: String): Unit }
effect Calc = { Out, Exception[StackUnderflow] }

def pop2(stack: List[Int]): (Int, Int, List[Int]) / Exception[StackUnderflow] =
  stack match {
    case Cons(a, Cons(b, rest)) => (a, b, rest)
    case _ => do raise(StackUnderflow(), "need two operands")
  }

def run(program: List[Instr]): List[Int] / Calc = {
  var stack: List[Int] = []
  program.foreach {
    case Push(n) => stack = Cons(n, stack)
    case Add() => val (a, b, rest) = pop2(stack); stack = Cons(a + b, rest)
    case Mul() => val (a, b, rest) = pop2(stack); stack = Cons(a * b, rest)
    case Print() =>
      if (stack is Cons(top, _)) do emit(s"top: ${top.show}")
      else do emit("empty")
  }
  stack
}

/// Collect output lines instead of printing them.
def captured[R] { prog: () => R / Out }: (R, List[String]) = {
  var lines: List[String] = []
  val r = try { prog() } with Out { def emit(line) = { lines = Cons(line, lines); resume(()) } }
  (r, lines.reverse)
}

def main() = {
  val program = [Push(2), Push(3), Add(), Push(4), Mul(), Print()]

  // run for real: print output, panic on underflow
  try {
    with on[StackUnderflow].panic
    run(program)
    ()
  } with Out { def emit(line) = { println(line); resume(()) } }

  mainSuite("calc") {
    test("2 + 3 then * 4") {
      val (stack, out) = captured { on[StackUnderflow].default { [] } { run(program) } }
      assert(stack.size, 1)
      assert(out.size, 1)
    }
    test("underflow is reported") {
      val (stack, _) = captured { on[StackUnderflow].default { [-1] } { run([Add()]) } }
      assert(stack.size, 1)
    }
  }
}
```

## 19. Syntax that changed recently or is unstable

| Form | Status | Version |
| --- | --- | --- |
| `effect Foo { def a(); def b() }` (multi-operation `effect`) | Removed; the parser suggests `interface` | before v0.33 (old docs) |
| Multiple value argument sections `f(a)(b)` | Deprecated | v0.2.x |
| `with def` / `with val` | `with def` added | v0.3.0 |
| String interpolation `s"…${e}…"` | Added; unprefixed interpolation warns | v0.20.0; warning v0.60.0 |
| Lambda match over several parameters `{ case a, b => }` | Added | v0.25.0 |
| `box … at {c}` explicit capture syntax | Changed (earlier form not recorded here) | v0.33.0 |
| Natural-language holes `<" … ">` | Added | v0.36.0 |
| Named arguments `f(x = 1)` | Added (positional order still required) | v0.37.0 |
| `private` modifier | Parsed; effect unverified (§13) | v0.41.0 |
| `def f() at {…}` capture annotations on definitions | Added | v0.47.0 |
| Box inference | Removed: `box` is always explicit | v0.48.0 |
| `unbox` | Reintroduced "for didactic use" | v0.50.0 |
| Missing whitespace around binary operators | Warning | v0.56.0 |
| Value subtyping | Removed (type system, not syntax) | v0.56.0 |
| `with val` with patterns, guards and `else` | Added | v0.57.0 |
| Hex `Byte` literals `0xFF` / hex `Int` `0x0000002A` | Added | v0.61.0 / v0.83.0 |
| Additional definable operators (`..`, `~>`, `^`, `\|`, `&`, …) | Added | v0.65.0 |
| `?implicit` parameters | Added | v0.68.0 |
| C externs `c"…"`, `C::` types | Added; stricter in v0.88.0 | v0.71.0 |
| Line-based raw strings `#|` | Added as "Feature/Experiment" | v0.84.0 |
| `--` operator; block right-hand side in destructuring `val` | Added | v0.86.0 |
| Handler clause `def op(x) => …` (ECB paper, 2022) | Paper syntax; the shipped parser uses `def op(x) = …` | — |
| `on suspend` / `on resume` handler clauses (Dynamic Wind, OOPSLA 2025) | Research branch only; not in the lexer or parser on `main` | — |
| `let`, `export` | Reserved keywords with no source-level meaning | — |

There are no feature flags for language features (the "feature flags" of §16 select backends). The tour warns that "everything is subject to change", and releases ship weekly ([tooling](tooling.md#stability-policy)).

## Sources

All read 2026-12-20.

- Compiler at `7a76a63` (2026-12-17), <https://github.com/effekt-lang/effekt>: `effekt/shared/src/main/scala/effekt/Lexer.scala` (full), `Parser.scala` (full), `Precedence.scala` (full), `source/Tree.scala` (feature flags), `Typer.scala` (named-argument errors), `generator/*/` (supported feature flags); tour sources `examples/tour/*.effekt.md` (all sixteen chapters); tests `examples/pos/string/raw_strings.effekt`, `issue1486.effekt`, `named_arg.effekt`, `operators.effekt`, `infix_minus_minus.effekt`, `with_val_*.effekt`, `withdefstatement.effekt`, `effectalias.effekt`, `exists.effekt`, `string_interpolation.effekt`, `issue1301.effekt`, `examples/neg/overload_documented_candidates.effekt`, `examples/llvm/c_extern_splice.effekt`.
- Standard library `libraries/common/`: `effekt.effekt` (operators, control, C namespace, splices), `control.effekt`, `exception.effekt`, `partial.effekt`, `result.effekt`, `option.effekt`, `list.effekt`, `string.effekt`, `ref.effekt`, `array.effekt`, `test.effekt`.
- Language tour: <https://effekt-lang.org/tour>; docs "Effect Handlers", "Bidirectional Effects", "Lift Inference": <https://effekt-lang.org/docs>.
- Release notes v0.1.13–v0.89.0 (version attributions above): <https://github.com/effekt-lang/effekt/releases>; latest release confirmed as v0.89.0 on 2026-12-20.
