# Flix: syntax

Describes Flix 0.82.2 (released 2026-12-19), checked against the book "Programming Flix" ([doc.flix.dev](https://doc.flix.dev/), source `flix/book` at HEAD on 2026-12-20) and the compiler's hand-written lexer and parser ([`Lexer.scala`](https://github.com/flix/flix/blob/master/main/src/ca/uwaterloo/flix/language/phase/Lexer.scala), [`Parser2.scala`](https://github.com/flix/flix/blob/master/main/src/ca/uwaterloo/flix/language/phase/Parser2.scala), commit `872d75c`).
Flix publishes no separate formal grammar; the parser is the reference. Precedence tables below are read from `Parser2.scala`.

Labels: **(real)** = copied or lightly abridged from the book, the standard library or the compiler's test suite (`main/test/flix/`); **(sketch)** = composed here from documented forms, not compiled; **(parser only)** = accepted by the 0.82 parser and exercised by compiler tests, but not documented in the book; **(unverified)** = could not be confirmed either way. Back to [overview](overview.md).

---

## 1. Lexical structure

### Comments

**(sketch)**

```flix
// line comment
/// doc comment: exactly three slashes; attaches to the next declaration
//// four or more slashes is an ordinary line comment
/* block comment /* block comments nest */ still inside */
```

### Identifiers and naming rules

**(sketch)** Names are ASCII letters, digits, `_`, `!` and `$` after the first letter (`Lexer.isNameChar`). Case is semantic.

```flix
x  fstName  acc2  bug!  unreachable!      // lowercase: values, functions, parameters, labels, type variables
List  Option  Shape  Read  Path           // uppercase: types, enum cases, modules, traits, effects, Datalog predicates
_                                         // wildcard
_unused                                   // leading underscore: an intentionally unused variable (otherwise an error)
⊆  ⊔  ⊑                                   // "math names" (U+2200–U+22FF): usable as names and as infix operators
$run                                      // `$` escapes a keyword so it can name a Java method (`def $run(...)`)
Map$Entry                                 // `$` inside a Java class name (nested class)
?step   s?                                // typed holes (see §14)
```

Unused variables, unused declarations and shadowing are compile errors, not warnings (book `redundancy.md`).

### Layout

Not indentation-sensitive. Braces delimit blocks, modules and bodies; `;` separates the statements of a sequence (no trailing `;` after the last expression). A Datalog constraint ends with `.` followed by whitespace. A dot with whitespace before it is a lexer error (`Shape. Circle` is rejected). Whitespace distinguishes two tokens:

**(real, lexer comments)**

```flix
a->b      // struct field access (no spaces)
a -> b    // lambda / function-type arrow (spaces)
a::b      // in a `use`: package mount separator
a :: b    // list cons
```

### Keywords

The complete keyword table of the 0.82 lexer (`Lexer.scala`). All are reserved. **(real)**

```text
Array#  List#  Map#  Set#  Vector#            (collection-literal openers)
Global  Univ
alias  and  as  case  catch  checked_cast  checked_ecast  choose  choose*
def  discard  eff  else  ematch  enum  false  fix  forA  forM  forall  force
foreach  from  handler  if  import  inject  instance  instanceof  into  lazy
let  match  mod  mut  new  not  null  open_variant  open_variant_as  or  par
pquery  project  psolve  pub  query  redef  region  restrictable  run  rvadd
rvand  rvnot  rvsub  sealed  select  solve  spawn  static  struct  super  throw
trait  true  try  type  unchecked_cast  unsafe  use  val  where  with  xor  xvar
yield
```

Notes: `forall` and `static` are lexed as keywords but no parser rule uses them in 0.82. `do`, `law`, `rel`, `lat`, `without`, `class`, `opaque`, `namespace` were keywords in older papers or releases and are gone. `Nil`, `Cons`, `Some`, `None`, `Ok`, `Err` are ordinary constructors that are always in scope, not keywords.

Other tokens: `#{`, `#(`, `#|`, `|#`, `???` (anonymous hole), `@` (annotations, region placement), `\` (effect), `` ` `` (infix function), `%%NAME%%` (compiler intrinsic, standard library only).

## 2. Literals

### Numbers

Grammar from the lexer: `\D([.]\D)?(e([+]|[-])?\D([.]\D)?)?(i8|i16|i32|i64|ii|f32|f64|ff)?` with `\D = [0-9]+(_[0-9]+)*`; hex `0x\h+(_\h+)*(i8|i16|i32|i64|ii)?`. **(real, book `primitive-types.md`, plus lexer)**

```flix
123        123i32       // Int32 (default for integer literals)
0i8  -128i8  127i8      // Int8
123i16                  // Int16
123i64                  // Int64
123ii                   // BigInt (arbitrary precision)
1_000_000               // digit separators
0xFF  0xAB_CD  0xFFi64  // hexadecimal (integers only; no binary or octal literals)
21.42      21.42f64     // Float64 (default for decimal literals)
21.42f32                // Float32
123.45ff                // BigDecimal
2.1e4  1e-3  3_456.78f32// exponent
-21.42f32               // a negative literal is unary minus applied to a literal
```

### Characters and strings

**(real, book `primitive-types.md`, `string-interpolation.md`; escapes from `Weeder2.scala`)**

```flix
'a'   '\n'   'ÿ'                  // Char: one UTF-16 code unit
"hello"                                // String = java.lang.String
"tab\t newline\n quote\" backslash\\ apostrophe\' dollar\$ percent\% unicodeA"
"Hello Mr. ${lstName}, you are ${age + 1}"   // interpolation calls ToString on each ${e}
"${x}${y}"                             // the idiomatic string concatenation
d"x = ${x}"                            // debug interpolator: shows values with debug formatting (book `debugging.md`)
regex"\\w+"                            // Regex literal
```

Strings end at the line: there are no multi-line or raw strings (a newline inside `"…"` is an `UnterminatedString` error). `\r` is the remaining escape. The lexer also mentions a debug form `"%{x}"` (unverified).

### Unit, booleans, null

```flix
()            // Unit
true  false   // Bool
null          // Java null; its type is `Null`. Only for Java interop; Flix values are never null
```

### Collections

**(real, book `primitive-types.md`, `arrays.md`, `chains-and-vectors.md`)**

```flix
1 :: 2 :: 3 :: Nil              // List by cons (sugar for Cons(1, Cons(2, Cons(3, Nil))))
List#{1, 2, 3}                  // List literal
Vector#{1, 2, 3}                // Vector (immutable, contiguous)
Set#{1, 2, 3}                   // Set (inserted left to right)
Map#{1 => "Hello", 2 => "World"}// Map (rightmost duplicate key wins)
Array#{"Apple", "Pear"} @ rc    // mutable Array, allocated in region rc
(123, true)                     // tuple
{ x = 1, y = 2 }                // record (immutable, structural)
Nel(1, 2 :: Nil)                // non-empty list (ordinary constructor)
```

There are no range literals (`List.range(1, 10)`, `Array.range(rc, 0, 100)`), no symbol or atom literals, no byte-string literals, and no duration literals (`Time.Duration.seconds(5)`, `milliseconds(100)` are functions).

## 3. Bindings and declarations

**(real, book `functions.md`, `pattern-matching.md`, `type-ascriptions.md`)**

```flix
let x = 42;                      // immutable local; the rest of the block is its scope
let l: List[String] = Nil;       // with a type ascription
let (a, b, c) = (1, 2, 3);       // destructuring: the pattern must be exhaustive
let { height | _ } = r;          // record destructuring
let Some(y) = o;                 // REJECTED: not exhaustive
x + 1
```

Every `let` is followed by `;` and an expression. There are no mutable variables: mutation goes through `Ref`, arrays and structs in a region (§12). Shadowing a name is a compile error.

Constants are zero-argument functions:

```flix
def pi(): Float64 = 3.14159        // (real, book FAQ) inlined by the compiler
```

**(parser only)** Top-level `val` declarations of pure values exist in the 0.82 compiler (`Test.Dec.Val.flix`); the book still says Flix has no top-level constants.

```flix
pub val answer: Int32 = 42
pub val names: List[String] = List.Nil
```

## 4. Functions

### Top-level definitions

**(real, book `functions.md`, `effect-polymorphism.md`, `traits.md`)**

```flix
def add(x: Int32, y: Int32): Int32 = x + y                      // pure: no effect written
def hello(): Unit \ IO = println("Hello")                       // `\` introduces the effect
def map(f: a -> b \ ef, l: List[a]): List[b] \ ef = ...          // type and effect variables are implicit
def fst1[a: Type, b: Type](p: (a, b)): a = let (x, _) = p; x    // explicit type parameters with kinds
def memberOf(x: t, l: List[t]): Bool with Eq[t] = ...            // trait constraint
def sum(c: t): Int32 with Collection[t] where Collection.Elm[t] ~ Int32 = ...   // equality constraint
pub def area(w: Int32, h: Int32): Int32 = w * h                  // `pub`: visible outside the module
```

General form: `annotations? pub? def name [tparams]? (params) : Type (\ Effect)? (with C[t], …)? (where T ~ U, …)? = body`. Signatures are mandatory on top-level functions and complete inference runs inside them. Parameters cannot have defaults, and there are no variadic Flix functions (Java varargs are passed as arrays).

### Named arguments (records)

**(real, book `records.md`)**

```flix
def translate(src: {src = Language}, dst: {dst = Language}, text: String): String = ???
translate({src = English}, {dst = French}, "Where is the library?")
translate(src = English, dst = French, "Where is the library?")    // sugar for the line above
Int32.modulo(x, 2)    String.contains(substr = "foo", "foobar")
```

### Local functions

**(real, book `calling-methods.md`; `List.flix`)**

```flix
def main(): Unit \ IO =
    def replaceAll(s, src, dst) = s.replaceAll(src, dst);     // local def: types optional, may recurse
    let f = replaceAll("Hello World");
    println(f("World")("Galaxy"))

pub def map(f: a -> b \ ef, l: List[a]): List[b] \ ef =     // (real, List.flix)
    @Tailrec                                                // annotations apply to local defs too
    def loop(ll, acc) = match ll {
        case Nil     => acc
        case x :: xs => loop(xs, f(x) :: acc)
    };
    reverse(loop(l, Nil))
```

### Lambdas

**(real, book `functions.md`, `pattern-matching.md`)**

```flix
x -> x + 1
(x, y) -> x + y
() -> println("thunk")
_ -> 0
(x: Int32) -> x + 1                        // parameter ascription (sketch; parameters accept `: Type`)
match (x, y) -> x + y                      // match-lambda: one tuple argument, destructured
ematch A(x) -> x                           // (parser only) match-lambda over an extensible variant
```

### Application, currying, pipelines, composition

**(real, book `functions.md`; operators from `Prelude.flix`)**

```flix
add(1, 2)
let inc = add(1);             // curried by default: partial application
inc(42)
l |> List.map(x -> x * 2) |> List.filter(x -> x < 4)   // x |> f  ==  f(x)
let h = f >> g;               // forward composition: x -> g(f(x))
(a, b) ||> f                  // f(a, b) from a pair
arr !> Array.put("Hello", 0)  // apply for effect, return the subject: x !> f  ==  { f(x); x }
123 `sum` 456                 // any function used infix with backticks
`Int32.modulo`                // qualified names work in backticks: x `Int32.modulo` 2
(+)                           // an operator in parentheses is a lambda (parser rule OperatorAsLambda)
```

Recursion needs no keyword: top-level and local `def`s may be self- and mutually recursive, and calls in tail position never grow the stack.

## 5. Types

### Annotations and primitive types

**(real, book `primitive-types.md`, `type-ascriptions.md`)**

```flix
let n: Int32 = 1;
(("Hello" :: Nil) : List[String])          // expression ascription must be parenthesized
Unit  Bool  Char  String  Int8  Int16  Int32  Int64  BigInt  Float32  Float64  BigDecimal
```

### Compound types

**(real, book `functions.md`, `records.md`, `higher-kinded-types.md`, `fixpoints.md`)**

```flix
(Int32, Bool)                               // tuple
{ x = Int32, y = Int32 }                    // closed record: exactly these labels
{ x = Int32, y = Int32 | r }                // open record: row variable r (kind RecordRow)
{|}                                         // the empty record type (parser: `{` `|` `}`)
Unit -> Int32                               // nullary function
Int32 -> Int32                              // unary function
(Int32, Int32) -> Int32                     // n-ary function
a -> b \ ef                                 // function with an effect
a -> b \ {}                                 // explicitly pure function
Option[Int32]   Result[String, Int32]       // type application uses square brackets
Array[Int32, r]   Ref[Int32, r]   MutList[String, r]   // mutable types carry their region last
Region[r]                                   // a region handle's type
Lazy[Int32]                                 // the type of `lazy e`
#{ Edge(Int32, Int32), Path(Int32, Int32) | r }   // Datalog program type (schema row; §17)
Null                                        // the type of `null`
```

### Type-level formulas

Types of kind `Eff`, `Bool` and the restrictable-variant case sets are formulas. **(real, book `effect-polymorphism.md`, `type-level-programming.md`; parser precedence table)**

```flix
\ {}                 \ IO              \ { Clock, Http }     // effect sets
\ ef1 + ef2          \ ef - Block      \ ~ef      \ ef1 & ef2 // union, difference, complement, intersection
\ Read[r]            \ { Read[r], Write[r], IO }             // heap effects
Univ                                                    // the universal effect set (parser only)
Person[isAlive1 and isAlive2]   true   false   not b   b1 or b2   b1 xor b2   // type-level Booleans (experimental)
Expr[s rvadd <Expr.A>]   Expr[s rvsub <Expr.A>]   rvnot s   s rvand t   <Expr.A, Expr.B>   // restrictable-variant sets (parser only)
```

Type-operator precedence, loosest to tightest, all left-associative (`TYPE_OP_PRECEDENCE`):

```text
->              function arrow
rvadd rvsub
rvand
+  -            effect union, difference
&               effect intersection
xor
or
and
rvnot  ~  not   (prefix)
```

### Aliases, kinds, absence

**(real, book `type-aliases.md`, `higher-kinded-types.md`, `references.md`)**

```flix
type alias M[k, v] = Map[k, Result[String, v]]   // not a new type; expanded before checking; no recursion
type alias Alive = true                           // aliases of type-level Booleans

trait Functor[m: Type -> Type] { ... }            // kind ascription on a parameter
enum Counter[r: Region] { case Counter(Ref[Int32, r]) }
def sum[t: Type, r: RecordRow](r: {x = t, y = t | r}): t with Add[t] = r#x + r#y
```

Kinds: `Type`, `Eff`, `Bool`, `Region`, `RecordRow`, `SchemaRow`, `Predicate`, and arrows between them (`Type -> Type`, `Region -> Eff`). Kind annotations are required only for non-`Type` parameters of enums, aliases and traits, and for non-`Type` associated types.

Flix has no union types, no intersection types, no literal or singleton types, no `Option`-sugar (`T?`), no nullable types, no newtype keyword (a singleton `enum USD(Int32)` plays that role), and no subtyping (Java upcasts use `checked_cast`, §10).

## 6. Data type declarations

### Enums (algebraic data types)

**(real, book `enums.md`)**

```flix
enum Weekday {
    case Monday,
    case Tuesday
}
enum Weekday { case Monday, Tuesday, Wednesday }      // shorthand: several cases on one line
enum Shape {
    case Circle(Int32)
    case Rectangle(Int32, Int32)                       // commas between cases are optional
}
enum Tree[a] { case Leaf(a), case Node(Tree[a], Tree[a]) }   // recursive, polymorphic
enum Shape2 { case Circle({ radius = Int32 }) }       // record payloads give named fields
enum USD(Int32)                                       // singleton enum: one case named like the type
pub enum Size(Int64) with Eq, Order, Hash             // derivation (`with` list)
```

Cases are referenced as `Shape.Circle(1)`, or `Circle(1)` after `use Shape.Circle` or inside the enum's companion module. `Some`/`None`, `Ok`/`Err`, `Nil`/`Cons` are always in scope.

Derivable traits: `Eq`, `Order`, `ToString`, `Hash`, `Coerce` (singleton enums only). There is no user-extensible deriving.

### Restrictable enums (research, parser only)

An enum indexed by the set of cases that may be present (ECOOP 2023). **(real, `Test.Exp.Choose.Simple.flix`, `Test.Def.ChooseStar.Simple.flix`)**

```flix
restrictable enum Expr[s] {
    case Cst, Var, Not, And, Or, Xor
}

let v = open_variant Expr.Cst;                 // a value whose case set is open
choose v {                                      // non-exhaustive match over the allowed cases
    case Expr.Cst => true
    case Expr.Var => false
}

pub def rbSwapAny(c: Color[s]): Color[(s rvand <Color.Green>) rvadd <Color.Red, Color.Blue>] =
    choose* c { ... }                           // structure-preserving match
```

### Extensible variants (parser only)

Structural, open sums written `#| … |#`, built with `xvar` and matched with `ematch`. Used by provenance queries (§17). **(real, `Test.Exp.ExtMatch.flix`)**

```flix
def generatesAOpen(): #| A(Int32) | r |# = xvar A(1)

def matchesA(v: #| A(Int32), B(Int32) |#): Bool = ematch v {
    case A(_) => true
    case B(_) => false
}
```

### Structs (mutable, region-scoped)

**(real, book `structs.md`)**

```flix
mod Person {
    struct Person[r] {               // the region parameter is required and comes last
        name: String,                // immutable field
        mut age: Int32               // mutable field
    }

    pub def mk(rc: Region[r]): Person[r] \ Write[r] =
        new Person @ rc { name = "Lucky Luke", age = 30 }   // all fields initialized

    pub def birthday(p: Person[r]): Unit \ { Read[r], Write[r] } =
        p->age = p->age + 1                                 // get with s->f, put with s->f = e
}
```

A struct must be the companion of a module of the same name, and its fields are visible only inside that module.

### Traits and instances

**(real, book `traits.md`, `associated-types.md`, `associated-effects.md`, `essential-traits.md`; `Eq.flix`)**

```flix
trait Equatable[t] {                              // exactly one type parameter
    pub def equals(x: t, y: t): Bool              // every signature mentions it
    pub def notEquals(x: t, y: t): Bool = not Equatable.equals(x, y)   // default implementation
}

trait Order[a] with Eq[a] { ... }                 // super-trait

trait Addable[t] {
    type Rhs = t                                  // associated type with a default
    pub def add(x: t, y: Addable.Rhs[t]): t
}

trait ForEach[t] {
    type Elm: Type
    type Aef: Eff = {}                            // associated effect with a default
    pub def forEach(f: ForEach.Elm[t] -> Unit \ ef, t: t): Unit \ (ef + ForEach.Aef[t])
}

instance Equatable[Option[t]] with Equatable[t] {  // constrained instance
    pub def equals(x: Option[t], y: Option[t]): Bool = ...
}

instance Eq[Bool] {
    pub def eq(x: Bool, y: Bool): Bool = ...
    redef neq(x: Bool, y: Bool): Bool = ...       // override a default: `redef`, not `def`
}

instance Addable[Set[a]] with Order[a] {
    type Rhs = a                                  // choose the associated type
    pub def add(s: Set[a], x: a): Set[a] = Set.insert(x, s)
}

mod Zoo {
    pub sealed trait Animal[a] { pub def isMammal(x: a): Bool }   // instances only inside Zoo
}
```

Instance heads must be one type constructor applied to distinct type variables (`List[a]`, not `List[Int32]`), and instances may not overlap. Associated types are referenced as `Trait.Name[t]`. There are no multi-parameter traits, no `law` declarations, and records cannot have instances.

### Effects

**(real, book `effects-and-handlers.md`, `polymorphic-effects.md`, `default-handlers.md`; `Prelude.flix`)**

```flix
eff Ask {
    def ask(): String                             // an operation
}
eff DivByZero { def divByZero(): Void }          // `Void` result: the handler cannot resume
eff Emit[t] { def emit(x: t): Unit }             // polymorphic effect (experimental, since 0.77)
pub eff IO                                        // an operation-less effect (as the Prelude declares IO)
@Unhandleable pub eff Read[r: Region]             // annotation reserved for the standard library

mod Clock {                                       // an effect as the companion of its module,
    pub eff Clock { def currentTime(u: TimeUnit): Int64 }
    @DefaultHandler                               // with its default handler beside it
    pub def runWithIO(f: Unit -> a \ ef): a \ (ef - Clock) + IO = ...
}
```

(The `Clock` block is a sketch of the documented shape; the library's real operation list differs.)

### Modules as declarations, objects, classes

Modules are namespaces, not types (§13). Flix has no classes or objects of its own; `new Interface { … }` creates JVM objects (§16).

## 7. Patterns

The complete pattern grammar of `Parser2.Pattern`: variable, wildcard, literal, negative literal, tag (enum case), tuple, record, and cons. **(real, book `pattern-matching.md`, `lists.md`, `bug-and-unreachable.md`; parser)**

```flix
match v {
    case 0              => "zero literal"                  // Int, Float, BigInt, BigDecimal, Char, String, Bool literals
    case -1             => "negative literal"
    case "Mango"        => "string literal"
    case x if x > 100   => "variable with a guard"         // guards belong to the case, written `if expr`
    case _              => "wildcard"
}

match s {
    case Shape.Circle(r)       => r                        // tag with payload
    case Shape.Rectangle(h, w) => h * w
    case Shape.Empty           => 0                        // nullary tag
}

match (x, y) {
    case (None, None)         => true                      // tuple of tags
    case (Some(v1), Some(v2)) => v1 == v2
    case _                    => false
}

match l {
    case Nil       => 0
    case x :: xs   => 1 + length(xs)                       // cons (right-associative)
    case _ :: _ :: Nil => 2
}

match r {
    case {}                    => ...                      // empty record
    case { radius = rad }      => ...                      // exactly `radius`, bound to `rad`
    case { radius }            => ...                      // sugar for { radius = radius }
    case { height | _ }        => ...                      // at least `height`
    case { height | rest }     => ...                      // rest of the record bound to `rest`
}

match o { case null => "a Java null" case _ => "not null" }   // (parser only) null literal pattern
```

Also valid: `regex"…"` as a literal pattern (parser only). Absent: or-patterns, as-patterns, range patterns, array/list-literal patterns (`List#{…}`), view patterns and type-test patterns (use `instanceof` in a guard for Java types). Matches must be exhaustive (`bug!`/`unreachable!()` fill impossible branches); `let` patterns and match-lambdas must also be exhaustive.

## 8. Expressions and control flow

### Blocks and sequencing

**(real, book `functions.md`)**

```flix
{
    let msg = "Hello";
    println(msg);          // `e1; e2`: e1 must be effectful, or it is a "useless expression" error
    msg                    // the last expression is the value of the block
}
discard e                  // explicitly ignore an effectful result (book `boxing-and-unboxing.md`)
```

### If and match

**(real, book `if-then-else.md`, `pattern-matching.md`)**

```flix
if (1 == 1) "Hello" else "World"                // parentheses around the condition are mandatory
if (x < 0) { "negative" } else if (x == 0) { "zero" } else { "positive" }
if (p->age < 18) { p->height = p->height + 10 } // `if` without `else` only with a braced then-branch; Unit
match e {
    case Some(x) if x > 0 => x
    case _ => 0
}
```

### Loops and comprehensions

There are no `while` or `for` loops, no `break`, `continue` or `return`. Iteration is recursion, `foreach`, `forM`, `forA` and library functions. **(real, book `foreach.md`, `monadic-for-yield.md`, `applicative-for-yield.md`, `parallelism.md`)**

```flix
foreach (fruit <- fruits) println(fruit)                  // over any ForEach instance; result Unit
foreach (fruit <- fruits; cream <- creams) println("${fruit} ${cream}")   // nested generators
foreach (fruit <- fruits; if isExotic(fruit); cream <- creams) { ... }   // guard
foreach ((i, lang) <- ForEach.withIndex(langs)) { ... }   // pattern in a generator

forM (x <- l1; y <- l2; if x < y) yield (x, y)            // monadic: Monad + MonadZero for guards
forM (
    x <- divide(5, 2);
    y <- divide(x, 8)
) yield x + y                                             // `do`-notation for Option, Result, List, ...

forA (user <- validateUser(u); pass <- validatePass(p))
    yield Connection.Connection(user, pass)               // applicative: Validation collects all errors

par (x <- e1; y <- e2; z <- e3) yield x + y + z           // evaluate pure expressions in parallel
```

`forM` also accepts `x = e` fragments between generators (parser `generatorOrLetFragment`; not shown in the book).

### Laziness, holes, debug

**(real, `Test.Exp.Lazy.flix`; book `holes.md`)**

```flix
lazy expensive()         // Lazy[t] (compiler tests; not described in the book)
force l                  // evaluate a Lazy[t] (same)
???                      // anonymous hole: type-checks as anything, crashes if reached
?base                    // named hole
s?                       // variable hole: the editor suggests functions that consume `s`
```

## 9. Operators

### Expression operators

Read from `Parser2.Op.precedence` (higher binds tighter; the source comment says the opposite but the comparison `right.precedence > left.precedence` makes higher bind tighter). All binary operators are left-associative except `::` and `:::`. **(real, parser)**

| Level (loosest first) | Operators | Meaning |
| --- | --- | --- |
| 0 | `e instanceof C` | Java instance test |
| 1 | `or` | Boolean or (short-circuit) |
| 2 | `and` | Boolean and |
| 3 | `==` `!=` `<=>` | equality (`Eq`), comparison returning `Comparison` (`Order`) |
| 4 | `<` `<=` `>` `>=` | ordering (`Order`) |
| 5 | `::` `:::` (right) | list cons, list append |
| 6 | `+` `-` | `Add`, `Sub` traits (also string `+`) |
| 7 | `*` `/` | `Mul`, `Div` traits |
| 8 | `<+>` | Datalog program composition |
| 9 | `discard` (prefix) | discard a value |
| 10 | `` `f` `` | backtick infix function |
| 11 | user-defined operators, math names | `|>`, `>>`, `++`, `<*>`, `⊔`, … |
| 12 | `lazy`, `force` (prefix) | laziness |
| 13 | `-`, `+` (prefix) | negation (`Neg`) |
| 14 | `not` (prefix) | Boolean not |
| postfix (tightest) | `f(args)` `e.m(args)` `e.f` `r#label` `s->field` `s->field = e` `e[i]` `e[i] = v` | call, Java method/field, record select, struct get/put, index get/put |

There is no `%` operator (use `Int32.remainder` / `Int32.modulo`; the book's quick reference lists `%`, but the 0.82 lexer has no such token), no `**` (`Int32.pow`), and no bitwise operators (`Int32.bitwiseAnd`, `bitwiseOr`, `bitwiseXor`, `bitwiseNot`, `shiftLeft`). Because user-defined operators sit above `+`, `x + 1 |> f` parses as `x + (1 |> f)`.

### User-defined operators

A function whose name is two or more of `+ - * < > = ! & | ^ $`, or a math name in U+2200–U+22FF, is used infix. **(real, `Prelude.flix`, `Test.Def.Op.flix`)**

```flix
pub def |>(x: a, f: a -> b \ ef): b \ ef = f(x)
pub def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ { ef1, ef2 } = x -> g(f(x))
pub def ++(x: a, y: a): a with SemiGroup[a] = SemiGroup.combine(x, y)
def ⊆(x: String, y: String): String = "${x} ⊆ ${y}"
"a" ⊆ "b"
```

Standard-library operators: `|>`, `||>`, `!>`, `>>`, `++`, `|+|`, `<$>`, `<$$>`, `<$`, `$>`, `<*>`, `<**>`, `<*`, `*>`, `>>=`, `=<<`, `>=>`, `<=<`, `==>`, `<==>`. All user-defined operators share one precedence and are left-associative; there are no fixity declarations. Principle 37 asks that every symbolic operator also have a named function.

## 10. Errors

**(real, book `exceptions.md`, `bug-and-unreachable.md`, `checked-casts.md`, `unchecked-casts.md`, `test-framework.md`)**

```flix
// recoverable errors are values
def safeDivide(x: Int32, y: Int32): Result[String, Int32] =
    if (y == 0) Err("Division by zero") else Ok(x / y)
forM (a <- r1; b <- r2) yield a + b              // short-circuiting sugar (there is no `?` operator)

// exceptions as an effect: an operation returning Void
eff Throw { def raise(msg: String): Void }

// bugs abort
bug!("The value of `o` cannot be empty.")
unreachable!()

// Java exceptions, only at the Java boundary
try {
    let r = new BufferedReader(new FileReader(f));
    r.readLine()
} catch {
    case _: FileNotFoundException => "missing"
    case ex: IOException          => ex.getMessage()
}
throw new NullPointerException("test")           // (parser only) throw a Java exception

// assertions are an effect too
Assert.assertEq(expected = 5, add(2, 3))         // \ Assert
```

There is no `finally`, `defer`, `ensure` or `bracket` ("Flix does not (yet) support a `finally` block"). Casts:

```flix
checked_cast("Hello World")                      // upcast to a Java supertype, checked at compile time
checked_ecast(42)                                // widen an effect, checked at compile time
unchecked_cast("Hello" as Object)                // any type, checked at run time
unchecked_cast(println("x") as _ \ {})           // remove effects: unsound if misused
```

## 11. Effects, async and concurrency

### Performing and handling effects

**(real, book `effects-and-handlers.md`, `default-handlers.md`, `polymorphic-effects.md`)**

```flix
def greeting(): Unit \ { Ask, Say } =
    let name = Ask.ask();                        // an operation is called like a function (no `do`)
    Say.say("Hello Mr. ${name}")

def main(): Unit \ IO =
    run {
        greeting()
    } with handler Ask {
        def ask(_, resume) = resume("Bond, James Bond")    // clause: operation arguments, then the continuation
    } with handler Say {
        def say(s, resume) = { println(s); resume() }
    }

run { divide(3, 0) } with handler DivByZero {
    def divByZero(_resume) = println("Oops")             // the book also writes a nullary clause with one parameter
}

run { f(); Nil } with handler Emit {
    def emit(x, resume) = x :: resume()                   // multi-shot / non-tail resumption is allowed
}

run { ... } with Sleep.withJitter(0.2) with Sleep.withLogging   // a handler can be any function (Unit -> a \ ef) -> b
let h = handler Print { def doIt(_cont) = () };              // (parser only) a handler as a first-class value
run Print.doIt() with h
```

Handlers are deep and dynamically scoped; `with` clauses chain and the innermost runs first. A function that handles `E` has the type `… \ ef - E`. Operations, effects and handler clauses carry no `fun`/`ctl` distinction, and there is no `mask`, `finally` or named handler.

Default handlers let `main` and `@Test` functions leave an effect unhandled; the compiler wraps them with the effect's `@DefaultHandler` function:

```flix
def main(): Unit \ { Clock, Env, Logger } =
    Logger.info("UNIX Timestamp: ${Clock.currentTime(TimeUnit.Milliseconds)}")
```

### Escaping the effect system

**(real, book `calling-methods.md`, `Test.Exp.Unsafe.flix`, `Test.Exp.Discard.flix`)**

```flix
unsafe IO { Math.sqrt(2.0) }                         // treat IO as absent: "breaks the type and effect system" if misused
unsafe KeyNotFound { Map#{'a' => 42}['a'] }          // remove any effect
unsafe { Read[Global], Write[Global] } as IO { ... } // (parser only) replace effects with another
```

### Threads, channels, parallelism

**(real, book `concurrency.md`, `parallelism.md`)**

```flix
def main(): Unit \ { Chan, NonDet, IO } = region rc {
    let (tx, rx) = Channel.buffered(1);              // also Channel.unbuffered()
    spawn Channel.send(42, tx) @ rc;                 // a virtual thread tied to region rc
    let timeout = Channel.timeout(5, Time.TimeUnit.Seconds);
    select {
        case m <- recv(rx)      => m                 // only `recv(...)` / `Channel.recv(...)` may appear here
        case _ <- recv(timeout) => 0
        case _                  => -1                // default branch must be last
    } |> println
}                                                    // the region does not exit until its threads finish

par (x <- e1; y <- e2) yield x + y                   // parallel evaluation of pure expressions
```

There is no `async`/`await`, no generators or `yield` statements outside `forM`/`forA`/`par`, no futures as values, and no cancellation syntax. A spawned expression may only have primitive effects plus `Read[Global]`/`Write[Global]`.

## 12. Ownership and memory syntax

No ownership, borrowing, lifetimes, linear or uniqueness markers, pointers or `unsafe` memory blocks. Memory is garbage collected. The memory-related syntax is regions: **(real, book `regions.md`, `references.md`, `arrays.md`, `mutable-collections.md`; `Test.Exp.IndexableMut.flix`)**

```flix
region rc {                                          // opens a region; `rc: Region[rc]`
    let c   = Ref.fresh(rc, 0);                      // Ref[Int32, rc]          \ Write[rc]
    Ref.put(Ref.get(c) + 1, c);                      //                        \ { Read[rc], Write[rc] }
    let arr = Array#{1, 2, 3} @ rc;                  // `@ rc` places a literal or struct in a region
    let big = Array.repeat(rc, 1_000, 42);           // library allocation takes the handle
    arr[0] = 4;                                      // (parser only) index write via IndexableMut, effect OutOfBounds
    let first = arr[0];                              // (parser only) index read via Indexable
    let ml = MutList.empty(rc);
    MutList.push("Apple", ml)
}

def toMutDeque(rc: Region[r], l: List[a]): MutDeque[a, r] \ { Read[r], Write[r] } = ...   // a caller's region
def printFruits(fruits: MutList[String, r]): Unit \ { Read[r], IO } = ...                // read-only access
let g = Array#{1, 2} @ Global;                       // the global region: effects Read[Global]/Write[Global]
```

Signatures must name exactly the heap effects a function has; a missing or an unused `Read[r]`/`Write[r]` is an error. Before 0.82 the region itself was the effect (`\ r`); that syntax is now rejected. More in §17.

## 13. Modules and visibility

**(real, book `declaring-modules.md`, `using-modules.md`, `companion-modules.md`, `using-dependencies.md`)**

```flix
// src/Museum.flix
pub mod Museum {                          // a public module: top level of its own file, path matches name
    use Chain.Empty                       // uses come before the module's declarations
    use Paint.Color.{Red, Green}          // several names
    use Paint.{Color => Shade}            // rename (always in braces)
    use giftshop::Giftshop                // a dependency, through its mount (`::` only in `use`)
    import java.io.File                   // a Java class
    import java.util.{List => JList}      // a renamed Java class

    mod Entrance {                        // a private nested module: visible to Museum and its children
        pub def buyTicket(): Unit \ IO = println("ticket")
    }

    pub def visit(): Unit \ IO =
        use Museum.Entrance.buyTicket;    // a use inside an expression, followed by `;`
        buyTicket()
}

// src/Museum/Entrance2.flix
pub mod Museum.Entrance2 { ... }          // a public child module in its own file

mod Color {                               // a companion: the enum/struct/effect/trait named like the module,
    enum Color { case Red, Green, Blue }  // declared first; its cases are in scope in the module
    pub def isWarm(c: Color): Bool = ...
}
```

Rules: everything is private by default and `pub` exports it; a module is declared exactly once (no reopening); there are no wildcard imports; a top-level module is always in scope without a `use`; standard-library module names (`List`, `Math`, …) and `Main` cannot be reused. Packages are declared in `flix.toml` (§17). Only `pub` is a visibility modifier; `sealed` restricts trait instances to the declaring module.

## 14. Metaprogramming syntax

No macros, quoting, splicing, compile-time execution or user-defined annotations. What exists: **(real, book `annotations.md`, `automatic-derivation.md`, `purity-reflection.md`; `Annotation.scala`)**

```flix
enum Shape with Eq, Order, ToString { ... }      // built-in derivation

@Test  @Skip  @DefaultHandler  @Tailrec  @Terminates  @Inline  @DontInline
@Deprecated  @Experimental  @Lazy  @LazyWhenPure  @Parallel  @ParallelWhenPure
// compiler-internal or undocumented: @CompileTest @Unhandleable @NoSubEff @MaxEffVars(n)
//                                    @LoweringTargetChannel @LoweringTargetDatalog

match purityOf(f) {                               // purity reflection, resolved at monomorphization
    case Purity.Pure(g)   => ...
    case Purity.Impure(g) => ...
}
Reflect.reflectType((Proxy.Proxy: Proxy[t]))     // erased JVM shape of a type
%%REFLECT_EFF%%(p)                                // intrinsic syntax; standard library only
```

Annotations are capitalized and closed: an unknown annotation is an error. Datalog (§17) is the language's built-in DSL.

## 15. Specification and proof syntax

No contracts, invariants, refinement types, theorems, tactics or ghost code. What exists: **(real, book `termination-checking.md`, `tail-recursion.md`, `test-framework.md`)**

```flix
@Terminates                                      // checked structural recursion
def size(t: MyTree[Int32]): Int32 = match t {
    case MyTree.Leaf(_)    => 1
    case MyTree.Node(l, r) => size(l) + size(r)
}

@Tailrec                                         // checked: every self-call is in tail position
def sum(l: List[Int32], acc: Int32): Int32 = match l {
    case Nil     => acc
    case x :: xs => sum(xs, acc + x)
}

@Test
def testAdd01(): Unit \ Assert = Assert.assertEq(expected = 5, add(2, 3))

@Test @Skip
def testLater(): Unit = ()
```

A `@Test` function returns `Unit` and may have `Assert`, `IO`, or any effect with a default handler. Type-level Booleans (§5) and effect exclusion are the closest things to specifications.

## 16. Foreign interface

Java is the only foreign target. Every interaction with Java has the `IO` effect (reading a `final` static field is pure). **(real, book `creating-objects.md`, `calling-methods.md`, `reading-and-writing-fields.md`, `extending-classes-and-interfaces.md`, `nested-and-inner-classes.md`, `exceptions.md`; `Test.Exp.Jvm.Instanceof.flix`)**

```flix
import java.io.File                              // Java classes must be imported; no inline FQNs
import java.lang.{String => JString}             // rename to avoid clashing with Flix's String
import java.util.{Map$Entry => Entry}            // nested class via `$`
import java.lang.Math
import java.lang.Thread

def demo(p: java.awt.Point): Unit \ IO = ...     // REJECTED: import first, then write `Point`

def main(): Unit \ IO =
    let f  = new File("foo.txt");                // constructor
    let f2 = new File("bar", "foo.txt");         // overloads resolved by argument types
    println(f.getName());                        // instance method
    println(Math.abs(-123i32));                  // static method
    println(Math.PI);                            // static field
    let s  = JString.valueOf((true: Bool));      // ascription to pick an overload
    let t = new Thread {                         // anonymous subclass / interface implementation
        def new(): Thread \ IO = super("my-thread")             // constructor calling super(...)
        def $run(_this: Thread): Unit \ IO = println("hi")      // `$` escapes the keyword `run`
        def toString(_this: Thread): String \ IO = "T(" + super.toString() + ")"
    };
    t.start();
    if ("x" instanceof JString) println("a string") else ()

def area(p: Point): Int32 \ IO = p.x * p.y      // instance field read
def pythagoras(x: Float64, y: Float64): Float64 = unsafe IO { Math.sqrt(x * x + y * y) }
```

Primitive types map one-to-one (`Int32` = `int`, `String` = `java.lang.String`); boxing is explicit (`Int32.valueOf(x)`, `Int32.intValue(i)`); `null` returns are converted with `jvm::Null.toOption` from the `flix/jvm` package. Java dependencies are declared in `flix.toml` under `[mvn-dependencies]` or `[jar-dependencies]`.

## 17. Language-specific forms

### Datalog constraints

**(real, book `fixpoints.md`, `stratified-negation.md`, `local-predicates.md`, `functional-predicates.md`, `lattice-semantics.md`, `if-then-else.md`; tests `Test.Predicate.Nullary.flix`, `Test.Exp.Fixpoint.Query.flix`, `Test.Exp.Fixpoint.PSolve.flix`)**

```flix
let p = #{
    ParentOf("Pompey", "Strabo").                          // a fact
    A. B.                                                  // nullary facts
    AncestorOf(x, y) :- ParentOf(x, y).                    // a rule: head :- body.
    AncestorOf(x, z) :- AncestorOf(x, y), AncestorOf(y, z).
    Path(x, z) :- Path(x, y), Edge(y, z), if (x != z).     // guard (parentheses mandatory)
    R(p) :- P(b), Q(e), let p = primesInRange(b, e).       // functional predicate: a function generates values
    MovieWithoutDirector(t) :- Movie(t), not DirectedBy(t, _).   // stratified negation
    Dist(o; Down(0)).                                      // lattice predicate: last term after `;`
    Dist(y; add(d1, Down(d2))) :- Dist(x; d1), Edge(x, d2, y).
    Layer(n; Set#{x}) :- fix Degree(x; n).                 // `fix`: use a fully computed lattice value
};                                                          // every constraint ends with `.`

def getParents(): #{ ParentOf(String, String) | r } = #{ ... }                // program type with open row
def closure(): #{ LabelledEdge(String, l, String), LabelledPath(String, l, String) } with Order[l] = ...
def cyclic(): #{ Edge(Int32, Int32), Cyclic(Int32) } =
    #(Edge, Cyclic) -> #{ ... }                            // rho abstraction: hide all other predicates

let db  = inject edges, names into Edge/2, Name/1;         // collections into facts; arity required
let all = p1 <+> p2;                                       // composition
let m   = solve p1, p2 project ColorPath;                  // solved program, restricted to listed predicates
query m, rules select (x, y) from Path(x, y) where y >= 10 // Vector of results; `where` filters
query p select 42 from A                                   // nullary atom in `from`
let pm = psolve db;                                        // (parser only) solve with provenance
pquery pm select R(1) with {A, B}                          // (parser only) derivation of R(1) over A, B;
                                                           //   returns extensible variants matched with `ematch`
```

Predicates are not declared (the old `rel`/`lat` declarations are gone); their types come from use. Variables in rules are bound by positive body atoms (the range restriction), terms in rule bodies are patterns, terms in heads and guards are Flix expressions, and functions used in rules must be pure. Schema-row type variables have kind `SchemaRow`.

### Effect set formulas

The effect after `\` is a type of kind `Eff`. **(real, book `effect-polymorphism.md`; ICFP 2023 examples are in [effects](effects.md#effect-exclusion))**

```flix
def f(): Int32 = 1                                         // pure (same as \ {})
def g(): Unit \ IO = ...                                   // one effect
def h(): Unit \ { Clock, Http, Logger, IO } = ...          // a set
def map(f: a -> b \ ef, l: List[a]): List[b] \ ef           // effect variable
def compose(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2)   // union (also { ef1, ef2 })
def handleExc(f: a -> b \ ef): a -> Option[b] \ ef - Exc    // difference: what a handler removes
def onClick(listener: KeyEvent -> Unit \ (ef - Block)): ... // exclusion: anything but Block
def hof(f: a -> Unit \ {(StdOut + StdErr) - ef}): ...       // upper bound (ICFP 2023 example)
def par(x: a, f: a -> b \ ef1, g: a -> b \ {ef2 - ef1}): ... // disjointness (ICFP 2023 example)
~ef      ef1 & ef2                                         // complement, intersection
def runWithIO(f: Unit -> a \ ef): a \ (ef - Clock) + IO     // the shape of every default handler
trait Dividable[t] { type Aef: Eff; pub def div(x: t, y: t): t \ Dividable.Aef[t] }  // associated effect
```

Built-in effects: the primitive, unhandleable `IO`, `NonDet`, `Chan`; the heap effects `Read[r]`, `Write[r]`; library effects such as `Assert`, `Logger`, `Random`, `FileSystem`, `FileRead`, `FileWrite`, `Http`, `Console`, `Env`, `Exit`, `Process`, `Clock`, `Sleep`, `OutOfBounds`, `KeyNotFound`, `Debug`. Effect types are compared as sets, so `ef1 + ef2` and `ef2 + ef1` are the same type. Since 0.80 a lambda or local `def` may be given a larger effect than its body (sub-effecting); a top-level `def` may not, and uses `checked_ecast` instead.

### Regions

**(real, book `regions.md`, `concurrency.md`, `for-llms.md`)**

```flix
region rc { ... }                                  // a lexical region; the handle `rc` has type Region[rc]
region r1 { region r2 { spawn e @ r1; spawn e @ r2 }; ... }   // nested regions; spawn ties a thread to one
def mk(rc: Region[r]): Ref[Int32, r] \ Write[r] = Ref.fresh(rc, 0)
def get(c: Ref[Int32, r]): Int32 \ Read[r] = Ref.get(c)
def inc(c: Ref[Int32, r]): Unit \ { Read[r], Write[r] } = Ref.put(Ref.get(c) + 1, c)
struct Tree[k, v, r] { ... }                       // region type parameter last
enum Counter[r: Region] { case Counter(Ref[Int32, r]) }   // `Region` is the kind of r
Global                                             // the global region (a keyword) in types and expressions
```

### Manifest and security contexts

`flix.toml` is TOML. **(real, book `creating-a-project.md`, `using-dependencies.md`, `trusting-dependencies.md`, `publishing-a-package.md`)**

```toml
[package]
version    = "0.1.0"            # SemVer
flix       = "0.82.2"           # oldest compiler that can build the project
repository = "github:flix/museum"   # where `flix release` publishes; a package is named by its repository

[dependencies]
"github:flix/museum-giftshop" = { version = "2.0.2", mount = "giftshop" }                  # security = "plain" (default)
"github:flix/museum-clerk"    = { version = "1.0.0", mount = "clerk", security = "paranoid" }
"github:flix/museum"          = { version = "4.0.0", mount = "museum", security = "unrestricted" }

[mvn-dependencies]
"org.apache.commons:commons-lang3" = "3.12.0"

[jar-dependencies]
"commons-lang3.jar" = "url:https://repo1.maven.org/maven2/org/apache/commons/commons-lang3/3.12.0/commons-lang3-3.12.0.jar"
```

| `security` | Java interop | `unchecked_cast` (and `unsafe`) | `IO` effect |
| --- | --- | --- | --- |
| `paranoid` | forbidden | forbidden | forbidden |
| `plain` (default) | forbidden | forbidden | allowed |
| `unrestricted` | allowed | allowed | allowed |

A context applies transitively to a dependency's own dependencies, and the most restrictive request wins. The `mount` is the name used before `::` in `use`. `flix eff-lock` writes `effects.lock`, one SHA-256 per public signature of each dependency (`"Clerk.work" = "sha256:…"`), and `flix eff-check` compares against it (experimental). `packages.lock` pins the digests of every downloaded package file.

## 18. A complete file

**(sketch)** A word-frequency tool: an enum with a record payload, a type alias, a trait and instance, a module, regions, an effect with a handler, library effects, Datalog, a pipeline and tests.

```flix
use Fs.FileRead
use Sys.Env

/// The outcome of analysing a document.
enum Report with Eq, ToString {
    case Empty
    case Words({ total = Int32, top = List[(String, Int32)] })
}

type alias Counts = Map[String, Int32]

trait Weighted[t] {
    pub def weight(x: t): Int32
}

instance Weighted[String] {
    pub def weight(x: String): Int32 = String.length(x)
}

eff Progress {
    def step(msg: String): Unit
}

mod Words {
    /// Pure: counts are built in a local mutable map that cannot escape `rc`.
    pub def count(words: List[String]): Counts =
        region rc {
            let m = MutMap.empty(rc);
            foreach (w <- words) {
                MutMap.put(w, Option.getWithDefault(0, MutMap.get(w, m)) + 1, m)
            };
            MutMap.toMap(m)
        }

    /// Words that appear after a heavier word, computed with Datalog. Pure.
    pub def afterHeavy(words: List[String]): Vector[String] =
        let pairs = List.zip(words, List.drop(1, words));
        let heavy = List.filter(w -> Weighted.weight(w) > 6, words);
        let db = inject pairs, heavy into Next/2, Heavy/1;
        let rules = #{ AfterHeavy(y) :- Next(x, y), Heavy(x). };
        query db, rules select y from AfterHeavy(y)
}

def analyse(text: String): Report \ Progress =
    let words = String.words(text) |> List.map(String.toLowerCase);
    Progress.step("${List.length(words)} words");
    match words {
        case Nil => Report.Empty
        case _   =>
            let top = Words.count(words) |> Map.toList |> List.sortBy(match (_, n) -> -n) |> List.take(3);
            Report.Words({ total = List.length(words), top = top })
    }

def main(): Unit \ { FileRead, Env, IO } =
    match List.head(Env.getArgs()) {
        case None       => println("usage: words <file>")
        case Some(path) => match FileRead.read(path) {
            case Err(err) => println("cannot read ${path}: ${err}")
            case Ok(text) =>
                run {
                    println(analyse(text));
                    println(Words.afterHeavy(String.words(text)))
                } with handler Progress {
                    def step(msg, resume) = { println("[progress] ${msg}"); resume() }
                }
        }
    }

@Test
def testCount01(): Unit \ Assert =
    Assert.assertEq(expected = Map#{"a" => 2, "b" => 1}, Words.count(List#{"a", "b", "a"}))

@Test
def testAnalyseEmpty(): Unit \ Assert =
    let r = run analyse("") with handler Progress { def step(_, resume) = resume() };
    Assert.assertEq(expected = Report.Empty, r)
```

## 19. Syntax that changed recently or is unstable

From the book's "For LLMs" page and `docs/CHANGELOG.md`. **(real)**

| Old form | Current form | Since |
| --- | --- | --- |
| `def f(): Unit & IO` | `def f(): Unit \ IO` | 0.68 or earlier |
| `do Ask.ask()` | `Ask.ask()` | before 0.68 |
| `run { … } with Ask { … }` | `run { … } with handler Ask { … }` | 0.68 or earlier |
| one effect per element type (`EmitInt32`) | `eff Emit[t]` (experimental) | 0.77 |
| `\ r` (region as effect) | `\ Read[r]`, `\ Write[r]`, `\ { Read[r], Write[r] }` | 0.82 (2026-12-17) |
| `def main(args: Array[String]): Int32 & IO` | `def main(): Unit \ IO`, args via `Env.getArgs()` | 0.68 or earlier |
| `new java.io.File(…)`, `import java.io.File.length(): Int64 \ {}` inside bodies | top-level `import java.io.File`, then `f.length()` | 0.68 or earlier |
| `##java.io.File` type syntax | `File` after `import` | 0.68 or earlier |
| `@test` | `@Test` | 0.68 or earlier |
| `inject s into Edge` | `inject s into Edge/2` | 0.68 |
| `rel Edge(x: Int32, y: Int32)`, `lat …` | no declaration; predicates inferred | 0.68 or earlier |
| enum or trait next to its module | companion declared first inside the module | 0.68 |
| reopening `mod Shape { … }` twice | one declaration per module | 0.77 |
| every module public | private unless `pub mod`, in its own file | 0.77 |
| `use Giftshop` for a dependency | `use giftshop::Giftshop` (mount) | 0.78 |
| `Object.isNull`, `Box.box`, `ToJava`, `ToFlix`, `Adaptor` modules | `java.util.Objects`, `Int32.valueOf`, `flix/jvm` package | 0.82.2 per the book |
| no sub-effecting | lambdas and local defs may widen their effect | 0.80 |
| `Array.sort!` (`!` for destructive functions) | `Array.sort` | unrecorded |

Unstable or undocumented today: polymorphic effects (experimental); effect locks (experimental); type-level Booleans ("do not use in production"); restrictable enums with `choose`/`choose*`/`open_variant` and the `rv*` operators; extensible variants (`#| … |#`, `xvar`, `ematch`); provenance (`psolve`, `pquery`); top-level `val`; index syntax `e[i]` and `e[i] = v`; first-class `handler E { … }` values; `throw`; `unsafe … as …`. Flix has no feature flags ("One Language"); the compiler has internal `x`-prefixed options such as `xnewmono`, not language dialects.

## Sources

All read 2026-12-20.

- Book "Programming Flix", https://doc.flix.dev/ (source https://github.com/flix/book): `quick-reference.md`, `for-llms.md`, `primitive-types.md`, `string-interpolation.md`, `tuples.md`, `records.md`, `enums.md`, `pattern-matching.md`, `functions.md`, `control-structures.md`, `if-then-else.md`, `foreach.md`, `monadic-for-yield.md`, `applicative-for-yield.md`, `type-aliases.md`, `type-ascriptions.md`, `higher-kinded-types.md`, `type-level-programming.md`, `traits.md`, `essential-traits.md`, `associated-types.md`, `associated-effects.md`, `automatic-derivation.md`, `structs.md`, `arrays.md`, `references.md`, `regions.md`, `mutable-collections.md`, `effect-polymorphism.md`, `effects-and-handlers.md`, `polymorphic-effects.md`, `default-handlers.md`, `concurrency.md`, `parallelism.md`, `exceptions.md`, `bug-and-unreachable.md`, `checked-casts.md`, `unchecked-casts.md`, `debugging.md`, `holes.md`, `annotations.md`, `termination-checking.md`, `tail-recursion.md`, `test-framework.md`, `declaring-modules.md`, `using-modules.md`, `companion-modules.md`, `creating-objects.md`, `calling-methods.md`, `reading-and-writing-fields.md`, `extending-classes-and-interfaces.md`, `nested-and-inner-classes.md`, `boxing-and-unboxing.md`, `main.md`, `fixpoints.md`, `stratified-negation.md`, `local-predicates.md`, `functional-predicates.md`, `lattice-semantics.md`, `creating-a-project.md`, `using-dependencies.md`, `trusting-dependencies.md`, `locking-effects.md`, `publishing-a-package.md`
- Compiler, https://github.com/flix/flix commit `872d75c`: `main/src/ca/uwaterloo/flix/language/phase/Lexer.scala` (keywords, operators, number grammar, comments, names), `Parser2.scala` (expression, pattern, type and Datalog grammar; operator precedence tables), `Weeder2.scala` (string escapes, escaped names, `val`), `Resolver.scala` (kind names), `ast/shared/Annotation.scala` (annotation list), `main/src/library/Prelude.flix`, `Indexable.flix`, `IndexableMut.flix`, `Int32.flix`, `List.flix`, `Fs/FileSystem.flix`; tests `main/test/flix/Test.Dec.Val.flix`, `Test.Def.Op.flix`, `Test.Exp.Infix.flix`, `Test.Exp.IndexableMut.flix`, `Test.Exp.Unsafe.flix`, `Test.Exp.Discard.flix`, `Test.Exp.Lazy.flix`, `Test.Exp.Null.flix`, `Test.Exp.Jvm.Instanceof.flix`, `Test.Exp.ExtMatch.flix`, `Test.Exp.Choose.Simple.flix`, `Test.Def.ChooseStar.Simple.flix`, `Test.Exp.RunWith.flix`, `Test.Exp.Fixpoint.*.flix`, `Test.Predicate.Nullary.flix`, `Test.Exp.Regions.flix`; `docs/CHANGELOG.md`
- Lutze, Madsen, Schuster, Brachthäuser, "With or Without You: Programming with Effect Exclusion", ICFP 2023 (upper-bound and disjointness examples)
- In this folder: [effects](effects.md), [type-system](type-system.md), [datalog](datalog.md), [tooling](tooling.md)
