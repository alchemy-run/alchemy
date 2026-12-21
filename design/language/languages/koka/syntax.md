# Koka: syntax

Describes Koka v3.2.9 (latest release, September 2026) as implemented on `master` at `d370c01` (2026-12-19, 3.3.0-dev).
Checked against the language specification ([`doc/spec/spec.kk.md`](https://github.com/koka-lang/koka/blob/master/doc/spec/spec.kk.md), rendered in the [book](https://koka-lang.github.io/koka/doc/book.html)), the Flex/Bison grammar that "functions as _the_ specification" ([`lexer.l`](https://github.com/koka-lang/koka/blob/master/doc/spec/grammar/lexer.l), [`parser.y`](https://github.com/koka-lang/koka/blob/master/doc/spec/grammar/parser.y)), and the compiler's own lexer and parser (`src/Syntax/Lexer.x`, `src/Syntax/Parse.hs`), which are newer than the spec in a few places noted below.

Blocks are **(real)** when copied from the book, spec, stdlib, samples or tests (named), **(sketch)** when composed for this page from documented forms, and **(unverified)** where a form is accepted by the parser but no use or documentation was found. Back to [overview](overview.md); the research pages are listed in [the overview's last section](overview.md#where-to-go-next).

---

## 1. Lexical structure

### Comments

```koka
// line comment, to end of line
/* block comment; /* block comments nest */ still inside */
// A comment directly before a declaration is its documentation (rendered by `koka --html`);
// it is Markdown, and `:int` / `std/core/map` style references are linked.
fun documented() : int
  42
```

A line that starts with `#` is a line directive and is ignored ("ignored for now", `Lexer.x`). There is no separate doc-comment token.

### Character set

Program text is 7-bit ASCII; only comments, strings and character literals may contain other Unicode. C0/C1 control codes (except space, tab, CR, LF), surrogates and bidirectional controls are rejected everywhere, for security (spec "Character classes"). **Tabs are an error**: "tab characters: configure your editor to use spaces instead" (`Lexer.x`).

### Identifiers

Grammar fragment **(real, spec "Identifiers")**:

```
varid    ::= lowerid  (minus reserved words)       conid ::= upperid
lowerid  ::= lower idtail                          upperid ::= upper idtail
idtail   ::= { idchar } { ' }                      idchar  ::= letter | digit | _ | -
qvarid   ::= modulepath varid                      modulepath ::= varid / { varid / }
implicitid ::= ? [modulepath] varid                wildcardid ::= _ idtail
```

```koka
x   concat1   visit-left   is-nil   x'   x''       // variables and functions: lowercase start
Cons   True   Person                                // constructors: uppercase start
_   _x   _e                                         // wildcards (in patterns, parameters, types)
?eq   ?a/eq                                         // implicit parameter names
std/core/map   core/map   int/show   list/map       // qualified: module path or local qualifier
(+)   (++.)   std/core/(&)                          // an operator used as an identifier
```

Dashes are part of identifiers, so spacing matters around minus. **(real, spec)**

```koka
fold-right
n-1        // illegal, a digit cannot follow a dash
n - 1      // n minus 1
n-x-1      // illegal, a digit cannot follow a dash
n-x - 1    // identifier "n-x" minus 1
n - x - 1  // n minus x minus 1
```

Naming conventions are enforced by case only: values, functions, types, effects and modules are lowercase (`list`, `exn`, `std/core`); constructors are uppercase. Type variables are short (`a`, `b1`, `e`, `h`) and implicitly quantified when they appear free in a signature.

### Layout (indentation)

Koka is brace-and-semicolon based, with a **layout rule** that inserts them: an indented block gets braces, aligned lines get semicolons, and a line does not get either when it is clearly a continuation. **(real, spec "Layout")**

```koka
fun show-messages2( msgs : list<string> ) : console ()
  msgs.foreach fn(msg)
    println(msg)
    println("--")
  println("done")
```

elaborates to

```koka
fun show-messages2( msgs : list<string> ) : console () {
  msgs.foreach fn(msg){
    println(msg);
    println("--");
  };
  println("done");
}
```

Continuation rule (spec): a line gets no brace or semicolon if it **starts** with an operator (including `.`), `then`, `else`, `elif`, a closing `)` `>` `]` `}`, or one of `,` `->` `{` `=` `|` `::` `.` `:=`; or if the **previous** line ends with an operator, an opening `(` `<` `[` `{`, or `,`.

```koka
fun eq2( x : int,
          y : int ) : io bool      // `,` continues the parameter list
  print("calc " ++
        "equ" ++                    // previous line ends in an operator
        "ality")
  val result = if (x == y)
                then True           // starts with `then`
                else False
  result
```

Explicit braces and semicolons are always allowed: `fun equal-line( x : int, y : int ) : io bool { print("calculate equality"); (x == y) }`. Indenting less than the enclosing layout column, or putting comments in the indentation, is an error. `koka --nolayout` disables the rule.

### Keywords

Reserved words, from `reservedNames` in `src/Syntax/Lexer.x` **(real)**:

```
infix  infixr  infixl
module  import  as
pub  abstract
type  alias  effect  struct  con
forall  exists  some
fun  fn  val  var  extern
if  then  else  elif
match  return  with  in
handle  handler  mask
ctl  final  raw
override  named
ctx  hole

-- deprecated (still reserved): private public rawctl brk prefix postfix
-- old paper names (reserved):   control rcontrol except ambient context inject use using function instance
-- future reserved:              interface unsafe break continue
-- reserved operators:           =  .  :  ->  <-  :=  |
```

Contextual ("special") identifiers, keywords only in certain positions, so they can still be used as names elsewhere:

```
co  div  open  extend  behind  linear  value  reference  lazy  scoped
inline  noinline  tail  fip  fbip  initially  finally
c  js  cs  default  file  include
```

The spec's keyword table predates `hole` (v3.2.0) and still lists `_` as the context hole; the compiler's list above is authoritative.

## 2. Literals

```koka
// integers: arbitrary precision `int`; decimal or hex; `_` separators between digit groups
0   42   -7   1_000_000   0xFF   0XDEAD_BEEF
// floats: `float64`; digits on both sides of the dot, decimal or hex exponent
1.5   -0.25   6.02e23   1e-9   1.5E+3   0x1.8p3   0x1p-2
// characters: a Unicode code point
'a'   '\n'   '\t'   '\\'   '\''   '\x41'   '\u03BB'   '\U01F600'
// strings: UTF-8, single line; escapes \n \r \t \\ \" \' \xHH \uHHHH \UHHHHHH
"hello"   "tab\there"   "quote: \" "
// raw strings: no escapes, may span lines; add # to allow " inside
r"C:\no\escapes"
r#"a "quoted" word"#
r##"contains "# too"##
```

**(sketch, from the spec "Literals" grammar and `Lexer.x`)** Integer literals have no type suffixes; fixed-width numbers come from conversion functions (`42.int32`, `x.float64`). A leading `-` is part of the literal token. There is no string interpolation (build strings with `++` and `show`).

```koka
True   False                     // bool constructors
()                               // unit value (type `()`, constructor `Unit`)
(1, "a")   (1, 'b', 2.0)         // tuples (value types up to three words)
[1, 2, 3]   []   [1, 2, 3,]      // lists; a trailing comma is accepted
[1, 2, 3].vector                 // vector: no literal; convert a list (list/vector)
vector(10, 0)   vector-init(5, fn(i) i*i)
list(1, 10)                      // the list [1..10]: a function, not range syntax
Nothing   Just(1)                // maybe
Ok(1)   Error("bad")             // result<a,e> (std/core/types)
100.milli-seconds                // std/time/duration: a function call via dot syntax
regex(r"\d+")                    // std/text/regex: a function, no regex literal
```

**(sketch)** There are no literal forms for maps, sets, arrays, bytes, ranges, regular expressions, symbols or durations; all are library functions. `std/data/map` is a stub (its module comment reads "Todo").

## 3. Bindings and declarations

```koka
val answer = 42                        // top-level immutable value
pub val greeting : string = "hi"       // annotated, exported
inline val tau = 6.28                  // inlining hint

fun area( w : int, h : int ) : int     // local values inside blocks
  val a = w * h                        // immutable; type inferred
  val b : int = a + 1                  // annotated
  val (q, r) = (a / 7, a % 7)          // destructuring pattern
  val Person(age=n) = someone          // constructor pattern (a failed match throws)
  b + q + r + n

fun counter()
  var i := 0                           // mutable local: `var` + `:=`
  i := i + 1                           // assignment (expression of type ())
  i

fun shadow()
  val x = 1
  val x = x + 1                        // shadowing a previous binding is allowed
  x

fun with-in()
  val x = 2 in x * x                   // `val ... in expr` expression form
```

**(sketch, grammar "Statements" and "Expressions")** A block is a sequence of declarations and expressions whose last statement is its value; a block that ends in a declaration is an error ("Last statement in a block must be an expression"). `var`s are second-class: they cannot be captured by a closure that escapes ([effects](effects.md#var-second-class-handler-aware)). First-class mutable cells are `ref`s:

```koka
val r = ref(0)      // ref<h,int>, effect alloc<h>
r := !r + 1         // `!` reads (prefix), `:=` writes
```

## 4. Functions

### Definition forms

```koka
fun inc( x : int ) : int  x + 1                 // body on the same line
fun inc2( x : int ) : int { x + 1 }             // braced
fun inc3( x : int ) : int                       // indented block
  x + 1
fun inc4( x ) x + 1                             // all types inferred
fun sum3( x : int, y : int, z : int ) : total int  x + y + z   // explicit (empty) effect
fun idf<a>( x : a ) : a  x                      // explicit type parameters
fun bad() : _e int  42                          // `_e`: let the effect be inferred
fun noeffect() : () -> int                      // a function returning a function...
  fn() 1                                        // ...whose type is `() -> int`
```

**(sketch)** Modifiers come before `fun`, in this order: visibility, inlining, tail/fip:

```koka
pub inline fun twice-it( x : int ) : int  2 * x
noinline fun cold() : console ()  println("rare")
tail fun map-tail( xs : list<a>, ^f : a -> e b ) : e list<b>   // warn unless TRMC applies
fip fun rev-acc( xs : list<a>, acc : list<a> ) : list<a>     // fully in place
fbip fun filter-odd( xs : list<int> ) : list<int>             // may deallocate, not allocate
fip(1) fun insert( t : tree<int>, k : int ) : tree<int>       // at most one allocation
```

`fip(n)` with the letter `n` parses as "finitely many allocations" (`AllocFinitely` in `Parse.hs`) **(unverified semantics)**.

### Parameters

```koka
fun sublist( xs : list<a>, start : int, len : int = xs.length ) : list<a>   // optional, with default
"hi there".replace-all( repl="world", pattern="there" )                     // named arguments, any order
fun show-all( xs : list<a>, ?show : a -> string ) : list<string>            // implicit parameter
  xs.map(show)
list-eq( [], [], ?eq = int/eq )                                             // pass an implicit explicitly
[1].println(list/show)                                                      // or positionally (v3.2.0)
fun map-std( xs : list<a>, ^f : a -> e b ) : e list<b>                      // `^`: borrowed parameter
fun first( _ : int, y : int ) : int  y                                      // wildcard parameter
fun tuple/eq( (x1,y1) : (a,b), (x2,y2) : (a,b), ?a/eq : (a,a) -> bool, ?b/eq : (b,b) -> bool ) : bool
  eq(x1,x2) && eq(y1,y2)                                                    // pattern parameters; locally
                                                                            // qualified implicit names
```

**(real, book "Optional and Named Parameters", `samples/learn/implicits.kk`, `contexts.kk`)** An optional parameter has type `? int` (internally `@optional<int>`). There are no variadic parameters (pass a list). Borrow annotations are allowed only on top-level functions and are not part of the type.

### Lambdas, trailing lambdas, suspenders

```koka
fn(x) x + 1                        // anonymous function (`fn`, never `fun`)
fn(x : int) : int { x + 1 }        // annotated
fn(){ println("hi") }              // no parameters
{ println("hi") }                  // "suspenders": a block in argument position is fn(){ ... }

list(1,5).map( fn(i) println(i) )  // ordinary argument
list(1,5).map fn(i)                // trailing lambda: f(args) fn(..) ~> f(args, fn(..))
  println(i)
twice{ println("hi") }             // trailing block
choice{ many1(p) }{ [] }           // several trailing blocks
while { i < 10 }                   // a trailing block, then an indented trailing block
  i := i + 1
```

**(real, `samples/learn/basic.kk`, `samples/handlers/parser.kk`)** In conditions of `if`/`match`/`elif` trailing lambdas are not parsed (the grammar's "non trailing lambda expression", `ntlexpr`); parenthesise there.

### Dot calls, appliers, underscore eta-expansion

```koka
s.encode(3).count.println        // println(count(encode(s,3)))
c.int                            // int(c)
x.f.(42)                         // (x.f)(42): call a function-valued field (v3.1.3)
[1].map(inc(_))                  // [1].map(fn(x) inc(x))            (v3.2.0)
[1].map(1 + _)                   // [1].map(fn(x) 1 + x)
zipwith([1],[3], _.inc.max(_))   // fn(x,y) x.inc.max(y)
[21,21].foldl(0,(+))             // an operator as a function value
```

**(real, book, `whatsnew.md` v3.1.3 and v3.2.0)** There is no currying (`f(a)(b)` and `f(a,b)` are different) and no pipeline operator; dot chaining plays that role.

### `with`: the rest of the block as an argument

```koka
with f(e1,...,eN)        ↦   f(e1,...,eN, fn(){ <body> })
<body>

with x <- f(e1,...,eN)   ↦   f(e1,...,eN, fn(x){ <body> })
<body>

with ctl op(x){ <body> } ↦   with handler{ ctl op(x){ <body> } }
```

**(real, book "With Statements")** `with x = f(...)` is accepted as a synonym of `with x <- f(...)` (`Parse.hs`) **(unverified in docs)**. `with ... in expr` scopes the continuation to one expression.

### Local functions, recursion, return

```koka
fun encode( s : string, shift : int )
  fun encode-char(c)                         // local function (may be recursive)
    if c < 'a' || c > 'z' then return c      // early return from encode-char
    val base = (c - 'a').int
    val rot  = (base + shift) % 26
    (rot.char + 'a')
  s.map(encode-char)

fun sublist( xs : list<a>, start : int, len : int = xs.length ) : list<a>
  if start <= 0 return xs.take(len)          // `if c return e`: no `then` needed
  match xs
    Nil        -> Nil
    Cons(_,xx) -> xx.sublist(start - 1, len)
```

**(real, book)** Adjacent local `fun` declarations form one mutually recursive group. `return` exits the innermost `fun` or `fn`. Recursion that the checker cannot see as structurally decreasing adds `div` to the effect.

## 5. Types

```koka
x : int                            // annotation on a binder, parameter or expression `(e : t)`
int  int8  int16  int32  int64  uint8  ssize_t  intptr_t  float32  float64
bool  char  string  bytes  ()  void
list<int>   [int]                  // list type; `[t]` is accepted shorthand in types (grammar)
maybe<a>   either<a,b>   result<a,e>   vector<a>   ref<h,a>   delayed<e,a>
(int, string)                      // tuple type
(int, int) -> int                  // function type, total by default
(int) -> exn int                   // with an effect (between `->` and the result)
int -> exn int                     // one argument: parentheses optional
(x : int, y : int) -> <console,exn> ()  // parameter names are allowed in function types
(list<a>, a -> e b) -> e list<b>   // polymorphic in the effect row `e`
() -> <exn,div|e> a                // open row: at least exn and div, plus `e`
<>    total                        // the empty row
<exn|e>   <st<h>,div>   <console>  // rows; a single label may omit the angle brackets
forall<a> a -> a                   // explicit quantifier (needed for higher rank)
(action : forall<h> () -> <st<h>|e> a) -> e a   // rank-2 argument
some<a> list<a> -> int             // `some`: a type variable bound only in this annotation
_   _e   _a                        // type wildcards: inferred
? int                              // optional-parameter type (shown on hover)
st<h>   pure   io   ioc            // aliases from std/core
```

**(sketch, grammar "Types", "Type schemes")** Grammar fragment **(real, spec)**:

```
tarrow  ::= tatom [ -> tresult ]          tresult ::= tatom [ tbasic ]
tatom   ::= tbasic | < anntype {, anntype} [ | tatom ] > | < >
tbasic  ::= typeapp | ( ) | ( tparam ) | ( tparam {, tparam} ) | [ anntype ]
typeapp ::= typecon [ < anntype {, anntype} > ]
type    ::= [ forall typeparams ] tarrow [ qualifier ]
```

What does not exist, by design: union or intersection types, literal/singleton types, structural records, nullable types (use `maybe<a>`), type-level functions, GADTs, dependent types ([type-system](type-system.md#10-dependent-and-refinement-types)).

### Aliases, newtypes, generics, kinds

```koka
alias mparse = <parse,many>              // row alias
pub alias st<h> = <read<h>, write<h>, alloc<h>>
alias error<a> = result<a,exception>
pub alias ctx<a> = cctx<a,a>

struct userid( id : int )                // "newtype": one constructor, one field: unboxed by default

type ref :: (H,V) -> V                   // kind annotation with `::`
effect heap<s::S>                        // kinded type parameter
pub type alloc :: H -> X                 // a primitive type declared with only a kind
```

**(real, stdlib and samples; `userid` sketch)** Kinds **(real, spec "Kinds")**:

```
V   value type            X   single effect label     E   effect row
H   heap                  S   scope                   P   predicate
HX  handled effect        HX1 handled linear effect   (k1,k2) -> k   kind arrow
```

There are no constraints or bounds on type parameters; what other languages put there is an implicit parameter (`?show : a -> string`). The `with ( predicates )` type qualifier is in the spec grammar but predicates were removed in v3.2.0 ("it is all just implicit parameters now").

## 6. Data type declarations

### `struct`

```koka
struct person
  age : int
  name : string
  realname : string = name          // field default (gives the constructor an optional parameter)

struct person{ age : int; name : string; realname : string = name }   // braced form
struct person( age : int, name : string )                             // parenthesised form (parser comments it as deprecated)

val brian = Person( 29, "Brian" )              // constructor = capitalised type name
val b2 = Person( name = "Brian", age = 19 )    // named arguments
brian.age                                      // generated accessor: age(brian)
brian( age = brian.age + 1 )                   // copy with update: brian.copy(age = ...)
```

**(real, book "Structs", "Copying")**

### `type`: algebraic data types

```koka
type color                       // enumeration
  Red
  Green
  Blue

type number
  Infinity
  Integer( i : int )             // constructor with a field

type list<a>
  Nil
  Cons{ head : a; tail : list<a> }    // braced field block

type tree<a>
  Node(color : color, left : tree<a>, key : int, value : a, right : tree<a>)
  Leaf

type void                        // no constructors
pub type ()                      // stdlib declares unit like this
  ()
```

**(real, book "Alternatives", `samples/basic/rbtree.kk`)** Per constructor, the compiler generates field accessors (`t.key`), testers (`is-node`, `is-leaf`), and a copy function. Constructors may be prefixed with `con` and with `pub`:

```koka
pub value type maybe<a>
  con Nothing
  con Just( value : a )
```

### Type modifiers

```koka
co type stream<a> { SCons( head : a, tail : stream<a> ) }   // co-inductive (unverified example)
div type hello                       // arbitrary recursion, may occur negatively (was `rec type`, v3.1.3)
  World(i : int)
open type exception-info             // extensible sum...
  ExnError
extend type exception-info           // ...extended in another module
  ExnSync
value struct argb{ alpha: int; color-red: int; color-green: int; color-blue: int }   // force unboxed
reference type pad                   // force heap allocation (was `ref type`, v3.1.3)
abstract type config<s,a,c>          // exported, constructors hidden
  Start
lazy type stream1<a>                 // lazy constructors (v3.1.3)
  Nil1
  Cons1( head : a, tail : stream1<a> )
  lazy Append1( xs : stream1<a>, ys : stream1<a> ) ->
    match xs
      Nil1 -> ys
      Cons1(x,xx) -> Cons1(x, Append1(xx,ys))
```

**(real, stdlib, tests, `samples/learn/lazycons.kk`; `co type` line sketch)** Grammar: `typemod ::= co | div | open | extend | value | reference` plus `lazy` (`Parse.hs`); constructors may carry their own type parameters (`[typeparams]` before the fields), which introduces existentials **(unverified usage)**.

### Effects as declarations

```koka
effect raise                               // effect with one operation (block form)
  ctl raise( msg : string ) : a
effect ctl choice() : bool                 // one-operation shorthand
effect fun emit( msg : string ) : ()
effect val width : int
effect state<a>                            // type parameters
  fun get() : a
  fun set( x : a ) : ()
effect parse
  fun satisfy<b>( pred: string -> maybe<(b,string)> ) : b   // operation with its own type parameter
linear effect async-cancel { ... }         // all operations tail-resumptive; no monadic translation
div effect cow                             // may occur negatively in its own operations
  ctl moo() : (() -> cow ())
named effect file                          // handled by first-class handler instances
  fun read-line() : string
named scoped effect file<s::S>             // instances confined to a rank-2 scope
  fun read-line() : string
scoped effect heap<s::S>
  ctl new-ref(init:a) : ev<ref<s,a>>
named effect ref<s::S,a::V> in heap<s>     // named effect under an "umbrella" effect
  fun get() : a
  fun set( value : a ) : ()
pub effect exn
  final ctl throw-exn( exn : exception ) : a
```

**(real, book, samples, stdlib)** Operation kinds in a declaration: `val`, `fun`, `ctl`. `final ctl` and `raw ctl` appear only in handlers, plus `final ctl` in declarations of effects whose operations never resume (as in `exn`).

### No classes, traits or instances

There are no type classes, interfaces, traits, objects or deriving clauses. Overloading uses locally qualified names and implicit parameters ([section 13](#13-modules-and-visibility), [type-system](type-system.md#6-overloading-without-type-classes)):

```koka
fun int/foo(i)    i.count-digits          // two definitions named foo,
fun string/foo(s) int/foo(s.parse-int.default(42))   // told apart by a local qualifier
fun example3()    foo(11) + foo("hi there")          // resolved by argument type
```

**(real, `samples/learn/qualifiers.kk`)** `show`, `==`, `cmp` and `map` for a new type are generated as source text by editor code actions ([metaprogramming](metaprogramming.md#derivation-as-an-editor-action)).

## 7. Patterns

```koka
match t
  Node(Red, l, kx, vx, r) -> ...          // constructor with positional sub-patterns
  Node(Red)               -> ...          // fewer arguments: remaining fields are wildcards
  Node(color=Black, key=k)-> ...          // named field patterns
  Leaf                    -> ...          // nullary constructor
  _                       -> ...          // wildcard

match xs
  Cons(x, xx as Cons) -> ...              // as-pattern: name `as` pattern; `Cons` alone matches any Cons
  [c]                 -> ...              // list pattern (closed lists only: no rest pattern)
  []                  -> ...
  Cons(_x, _)         -> ...              // `_x`: a named wildcard

match (x, y)                              // tuple scrutinee for multi-way matching
  (0, _)     -> "zero"
  (_, 'a')   -> "char a"                  // literal patterns: int, float, char, string
  ("hi", _)  -> ...
  (n : int, _) -> ...                     // type annotation in a pattern

match xs
  Cons(y,yy) | eq(x,y) -> ...             // guard
             | y > 0   -> ...             // several guards for one pattern
             | _       -> ...             // `_` guard: otherwise
  Nil -> ...

lazy match xs                             // inspect lazy constructors without forcing them (v3.1.3)
  Append1(_,_) -> "unevaluated"
  _            -> "evaluated"
```

**(sketch from the grammar "Matching" and `Parse.hs`; `xx as Cons` real, `std/core/list.kk`; guards real, `samples/learn/implicits.kk`)** Patterns also appear in `val` bindings and function parameters. Not available: or-patterns, range patterns, view patterns, type tests, open-list `[x, ...rest]` patterns. A non-exhaustive match compiles and adds `exn` to the inferred effect (failure throws `ExnPattern`). The book's "Matching" section is still "Todo". `match!` in the FP² paper's figures is paper notation, not accepted syntax (no use in the compiler, stdlib, samples or tests).

## 8. Expressions and control flow

```koka
if x > 0 then "pos" elif x < 0 then "neg" else "zero"   // if is an expression
if done then println("ok")                              // `else` may be omitted (unit)
if start <= 0 return xs                                 // early-return form
val result = if (x == y)
               then True
               else False

match xs                                                // match: see section 7
  Cons(x,xx) -> x
  Nil        -> 0
```

**(sketch)** An `if` without `then` is accepted with a deprecation warning. Loops are library functions taking blocks **(real signatures, `std/core.kk`)**:

```koka
while { i < 10 }  { i := i + 1 }             // while( pred, action ) : <div|e> ()
repeat(10) { println("hi") }                 // n times
for(10) fn(i) println(i)                     // i = 0 .. 9
for(1, 10) fn(i) println(i)                  // range/for: 1 .. 10 inclusive
for-while(1, 100) fn(i)                      // stop early by returning Just(..)
  if i*i > 50 then Just(i) else Nothing
xs.foreach fn(x) println(x)
xs.foreach-indexed fn(i,x) println(i.show ++ ": " ++ x)
with x <- list(1,10).foreach                 // `with` as a loop over the rest of the block
println(x)
fold(0, n - 1, Leaf) fn(i,t) t.insert(i, True)   // range/fold
```

There is no `break`/`continue` (reserved for the future); use the `-while` variants, or an effect. Comprehensions do not exist; use `map`, `filter`, `flatmap` or the `with x <- xs.foreach` style. "Do-notation" is unnecessary: effects are direct style.

Braces mean two things, decided by position (grammar: `blockexpr` "_block_ is interpreted as statements" vs `expr` "_block_ interpreted as `fn(){...}`"):

```koka
val y = { 1 + 2 }          // (sketch) after `=`, `then`, `else`, `->`, or as a body: a block, y == 3
twice{ println("hi") }     // as an argument: a suspended function, fn(){ println("hi") }
val f = fn(){ 1 + 2 }      // write `fn` to get a function value in a block position
```

## 9. Operators

Fixities declared in `std/core/types.kk` **(real)**:

```koka
pub infixr 80  (^)
pub infixl 70  (*), (%), (/), cdiv, cmod
pub infixr 60  (++)
pub infixl 60  (+), (-)
pub infixr 55  (++.)
pub infix  40  (!=), (==), (<=), (>=), (<), (>)
pub infixr 30  (&&)
pub infixr 20  (||)
```

| Precedence | Operators | Assoc | Meaning |
| --- | --- | --- | --- |
| prefix | `!` `~` | | `!b` boolean not, `!r` read a `ref`; `~i` integer negation |
| postfix-like | `f(..)` `x[i]` `x.f` `x.f.(..)` | left | application, index (`@index`), dot call, applier |
| 80 | `^` | right | power |
| 70 | `*` `/` `%` `cdiv` `cmod` | left | multiply, Euclidean division and modulo (total: `x/0 == 0`), C-style |
| 60 | `++` | right | string/list append, constructor-context composition |
| 60 | `+` `-` | left | add, subtract |
| 55 | `++.` | right | apply a constructor context to its hole |
| 50 | any operator without a fixity declaration (including `:=`) | none | default fixity (`FixityResolve.hs`) |
| 40 | `==` `!=` `<` `<=` `>` `>=` | none | comparison |
| 30 | `&&` | right | and; short-circuit because the compiler inlines it ("inlined in the compiler for short-circuit evaluation", `types.kk`) |
| 20 | `\|\|` | right | or |
| — | `:=` | | assignment to a `var`, `ref`, or `v[i]` on a local vector |

The parser reads every binary operator as left-associative at one precedence and a later pass re-associates by the fixities in scope (spec "Operator expressions"). Named functions may be given a fixity (`cdiv`, `cmod`). User-defined operators are ordinary functions whose names are symbol sequences from `$ % & * + ~ ! \ ^ # = . : - < > |` (spec), declared in parentheses, with an optional fixity (precedence 0–100):

```koka
infixl 65 (<+>)                         // (sketch) fixity declarations come after imports
fun (<+>)( a : vec, b : vec ) : vec  Vec(a.x + b.x, a.y + b.y)
fun int/(<+>)( a : int, b : int ) : int  a + b    // overloaded by local qualifier
val plus = (+)                          // operator as a value
```

There is no user-definable prefix or postfix operator (`prefix`/`postfix` are reserved but commented out in the parser).

## 10. Errors

```koka
throw("oops")                                    // raise: exn a
throw("bad index", ExnRange)                     // with an exception-info
fun safe() : int
  try( fn(exn) 0 ) { risky() }                   // handle/try: handler first, then action
catch( fn(exn) 0 ) { risky() }                   // same, name used in stdlib
val e : error<int> = try { risky() }             // error/try: exception -> result value
untry(e)                                         // and back to an exception
x.parse-int.default(42)                          // maybe<a> -> a with a default
with finally { println("cleanup") }              // runs on return and on unwinding
on-exit( { close(h) } ) { work() }               // on-exit( handler, action )
assert("non-empty", xs.is-cons)                  // removed in optimised builds
```

**(sketch from signatures in `std/core/exn.kk` and `std/core/debug.kk`)** There is no `?`/`!`/`try` sugar operator: the absence of an `exn` handler simply leaves `exn` in the effect row, and a `main` with `exn` gets a default handler. Typed errors are user effects:

```koka
effect raise
  ctl raise( msg : string ) : a
fun raise-maybe( action : () -> <raise|e> a ) : e maybe<a>
  with handler
    return(x)      Just(x)
    ctl raise(msg) Nothing
  action()
```

**(real, book)** Resources: `finally`, `initially` and `on-exit`; there is no `defer` keyword, no destructor and no `using`.

## 11. Effects, async and concurrency

### Handlers

```koka
handler                                  // a handler value: a function taking the action
  return(x)    Just(x)                   // optional return clause
  fun get()    st                        // tail-resumptive clause
  ctl choice() resume(False) ++ resume(True)   // general clause; `resume` is in scope
  final ctl throw-exn(e) hndl(e)         // never resumes (unwinds, runs finally)
  raw ctl do-await(x) setup(rcontext)    // `rcontext`: a first-class resumption to resume/finalize later
  val width = 80                         // value clause
  finally { println("leaving") }         // runs when the handler scope is exited
  initially(n) { println(n) }            // runs at start and on each extra resumption

handler<state<int>> { ... }              // explicit effect annotation
handle(action)                           // apply clauses to an action directly
  fun get() s
handle<state<int>>(action) { ... }
named handler { fun read-line() ... }    // produces an instance: `with f <- named handler ...`
override handler { fun emit(msg) emit("\"" ++ msg ++ "\"") }   // replace the outer handler
```

**(sketch from the grammar "Handler Expressions" and `Parse.hs`; clause forms real from the book and stdlib)** Grammar fragment **(real, spec)**:

```
handlerexpr ::= [override] handler heff opclauses
              | [override] handle heff ( expr ) opclauses
              | named handler heff opclauses | named handle heff ( expr ) opclauses
opclause    ::= val qidentifier [: type] = blockexpr
              | fun qidentifier opargs blockexpr
              | [final | raw] ctl qidentifier opargs blockexpr
              | return ( oparg ) blockexpr
opclausex   ::= opclause | finally blockexpr | initially ( oparg ) blockexpr
```

At most one `return`, one `finally` and one `initially` per handler. Deprecated clause spellings (warned): `return x` without parentheses, a bare operation name without `fun`/`ctl`, `brk`/`except` (now `final ctl`), `rawctl`/`rcontrol` (now `raw ctl`), `control` (now `ctl`).

### Using handlers

```koka
with handler
  fun emit(msg) println(msg)
hello()

with fun emit(msg) println(msg)          // one operation: `handler` keyword omitted
with val width = 40
with ctl raise(msg) 42
with final ctl throw-exn(e) 0
with override fun emit(msg) emit("> " ++ msg)
with f <- named handler                  // bind a handler instance
  fun read-line() "line"
f.read-line()                            // call an operation on an instance

mask<emit>{ emit("skips the innermost emit handler") }
mask<emit>(action)                       // mask<l> : (action : () -> e a) -> <l|e> a
mask behind<emit>{ ... }                 // only skip already-masked operations
mask<exn,emit>{ ... }                    // several labels
```

**(real/sketch: forms from book "Masking Effects", "Overriding Handlers", "Named and Scoped Handlers")** `resume(x)` continues the operation's caller; calling it twice runs the rest twice; calling a `resume` after its clause has returned is a fatal run-time error ([effects](effects.md#the-rules-on-resume-2026)).

### Built-in effect names

```koka
total   exn   div   ndet   console   net   fsys   ui   blocking
alloc<h>   read<h>   write<h>   st<h>   local<s>
pure = <exn,div>     io = <exn,ioc>     ioc = <div,ioc-total>
```

### Async and parallelism (libraries, not syntax)

```koka
import std/async
fun example1()
  val (a,b) = interleaved(stranda, strandb)   // cooperative strands
  val r = firstof(slow, fast)                 // the loser is cancelled
  timeout(1.seconds) { work() }               // (sketch) maybe<a>

import std/os/task
val p = task { heavy() }                      // (sketch) a promise; task takes a total function
await(p)
parallel([ fn() a(), fn() b() ])
```

**(real API names from `std/async/async.kk`, `std/os/task.kk`; v3.2.9; "only basic operations are supported")** There is no `async`/`await` keyword, no `spawn`, no channel or actor syntax: all of it is handler-based library code.

## 12. Ownership and memory syntax

```koka
fun map-std( xs : list<a>, ^f : a -> e b ) : e list<b>    // `^` borrowed parameter (not a type)
fip fun ...   fbip fun ...   fip(2) fun ...   tail fun ...   // checked allocation/stack claims
value type   value struct   reference type                // representation choice
ctx Cons(x, hole)                                         // first-class constructor context (v2.6.0; `hole` since v3.2.0)
acc ++ ctx Cons(f(x), hole)                               // compose contexts
acc ++. Nil                                               // fill the hole
```

**(real, `samples/learn/contexts.kk`, `fip.kk`)** There are no lifetimes, no move/copy markers, no pointers, no `unsafe` blocks (`unsafe` is reserved for the future), no explicit allocation and no linear or unique types. Reference counting is inserted by the compiler ([memory](memory.md)). Unsafe operations are ordinary library functions (`unsafe-total`, `pretend-no-div`, `pretend-decreasing`, `unsafe-ptr-eq`).

## 13. Modules and visibility

```koka
module std/core/list            // optional; names the module after its path (lib/std/core/list.kk)
module learn/basic

import std/num/float64          // import a module
import std/os/env
import float = std/num/float64  // alias (spec: `import [moduleid =] moduleid`)
pub import std/core/types       // re-export
import async/api/evloop         // conditional import (v3.2.9): first matching target wins
  [host=libc|jsnode]    async/api/uv/evloop
  [host=jsweb|wasmweb]  async/api/web/evloop
import async/channel            // inside `module async/os/file`: relative to `async/` (v3.2.9)

pub fun visible() ...           // exported
fun hidden() ...                // private is the default (`private` keyword deprecated)
pub type t { ... }              // exported with its constructors
abstract type t { ... }         // exported, constructors private
pub effect e { ... }
pub infixl 65 (<+>)             // exported fixity
```

**(sketch; conditional import real, `std/async/async.kk`)** Top-level order is fixed by the grammar: `module`, then `import`s, then `extern import`s, then fixity declarations, then declarations. Names are referred to unqualified, by a partial module path (`core/map`), or by a local qualifier (`list/map`, `int/show`, `default/compare/eq`); definitions whose qualifier starts with `wrong/` may contain type errors, shown as warnings (v3.2.3). There are no packages and no namespaces beyond module paths; `std/core` is imported implicitly.

## 14. Metaprogramming syntax

None: no macros, quotation, splices, attributes, decorators, compile-time blocks, derive or reflection ([metaprogramming](metaprogramming.md)). The nearest forms:

```koka
inline fun ...   noinline fun ...           // optimiser hints
fip fun ...   tail fun ...                  // checked annotations (warnings)
fun test-parse() ...                        // `test…` / `example…` / `main`: runnable from the editor
fun wrong/escape() ...                      // allowed to fail type checking (v3.2.3)
fun at( ?kk-file-line : string ) ...        // phantom implicits filled by the compiler
c [buildcfg=debug] "..."                    // target guards in externs and imports (unverified attribute use)
```

## 15. Specification and proof syntax

None beyond types: no `requires`/`ensures`, invariants, refinements, theorems or tactics. What is checkable:

```koka
fun sqr( x : int ) : total int  x * x       // `total`: no exceptions, no divergence, no state
fip fun rev-acc(...)                        // allocation claim (warning on violation)
assert("message", condition)                // run-time check, removed in optimised builds
```

Tests are ordinary functions named `test…`/`example…` ([verification](verification.md#8-testing-as-evidence)).

## 16. Foreign interface

```koka
pub inline extern set( ^ref : ref<h,a>, assigned : a) : write<h> ()
  c  "kk_ref_set_borrow"                   // call a C function
  cs inline "#1.Set(#2)"                   // inline template; #1, #2 are the arguments
  js inline "((#1).value = #2)"

pub extern run<e,a>( action : forall<h> () -> <alloc<h>,read<h>,write<h> | e> a ) : e a   // type-only form

extern import
  c  file "inline/hnd"                     // include inline/hnd.h and inline/hnd.c
  js file "inline/hnd.js"

extern import
  c { conan="pcre2/[>=10.37]"; vcpkg="pcre2"; library="pcre2-8" }   // link a C library
```

**(real, `std/core/types.kk`, `std/core/hnd.kk`, `std/text/regex.kk`)** Backends: `c`, `js`, `cs`, `default`; `inline` marks a template rather than a function name. Each entry may carry a target guard `[attr=v1|v2, …]` with attributes `os`, `arch`, `host`, `backend`, `target`, `platform`, `buildcfg` (`Parse.hs`) **(unverified in docs)**. An `extern` may be `pub`, `inline`, and `fip`. `##1` in a template refers to a type argument (as in `cs inline "new Ref<##1,##2>(#1)"`).

## 17. Language-specific forms

### Effect rows in signatures

```koka
fun looptest() : <exn,ndet,div|e> ()        // the inferred row of while + random + throw
fun emit-console( action : () -> <emit,console|e> a ) : <console|e> a   // a handler's type discharges `emit`
fun catch( hnd : (string) -> e a, action : () -> <raise|e> a ) : e a    // rows may contain duplicates (<raise,raise>)
```

### Heaps and isolation

```koka
fun fib3(n)                                  // `run` inserted: the heap h does not escape
  val x = ref(0)
  ...
pub fun modify( ref : ref<h,a>, f : forall<s> local-var<s,a> -> <local<s>|e> b ) : <read<h>,write<h>|e> b
```

### Constructor contexts

```koka
fip fun map-td( xs : list<a>, ^f : a -> e b, acc : ctx<list<b>> ) : e list<b>
  match xs
    Cons(x,xx) -> xx.map-td( f, acc ++ ctx Cons(f(x), hole) )
    Nil        -> acc ++. Nil
```

**(real, `samples/learn/contexts.kk`)** `acc[ctx C(.., hole)]` parses as composition with a new context (`nameCCtxComposeExtend` in `Parse.hs`) **(unverified)**.

## 18. A complete file

**(sketch, not compiled; every form is documented above)**

```koka
// A tiny key-value store with a logging effect and a typed "not found" effect.
module kvstore

import std/num/int64

// A log effect: tail-resumptive, so handling it costs a function call
effect fun log( msg : string ) : ()

// A typed failure, separate from `exn`
effect missing
  ctl missing( key : string ) : a

type entry
  Entry( key : string, value : int )

alias store = list<entry>

fun lookup( s : store, k : string ) : <log,missing> int
  log("lookup " ++ k)
  match s
    Cons(Entry(key, v), rest) | key == k -> v
                              | _        -> rest.lookup(k)
    Nil -> missing(k)

fun insert( s : store, k : string, v : int ) : log store
  log("insert " ++ k ++ " = " ++ v.show)
  Cons(Entry(k, v), s.filter(fn(e) e.key != k))

// Discharge `missing` with a default
fun or-default( default : int, action : () -> <missing|e> int ) : e int
  with ctl missing(_k) default
  action()

// Collect log lines instead of printing them
fun collect-log( action : () -> <log|e> a ) : e (a, list<string>)
  var lines := []
  with handler
    return(x)     (x, lines.reverse)
    fun log(msg)  lines := Cons(msg, lines)
  action()

fun total-of( s : store, keys : list<string> ) : <log,missing> int
  keys.foldl(0, fn(acc, k) acc + s.lookup(k))

pub fun main() : console ()
  val s0 = []
  val (result, lines) = collect-log {
    val s1 = s0.insert("a", 1).insert("b", 2)
    or-default(-1) { s1.total-of(["a", "b", "c"]) }
  }
  lines.foreach fn(l) println(l)
  println("total: " ++ result.show)

pub fun test-missing() : console ()
  with fun log(_) ()
  val r = or-default(0) { [].lookup("x") }
  assert("default used", r == 0)
```

## 19. Syntax that changed recently or is unstable

| Version | Change |
| --- | --- |
| v2.4.0 (2022-02) | `pub` replaces `public`; `private` deprecated (the default); `final ctl` replaces `brk`; `_` separators in numbers; `double` renamed `float64` |
| v2.4.2 (2023-07) | `fip` and `fbip` keywords |
| v2.6.0 (2023-12) | First-class constructor contexts (`ctx`) in the stdlib |
| v3.0.1 (2024-01) | Locally qualified names (`int/show`); implicit parameters (`?eq`), "experimental" |
| v3.1.0 (2024-02) | Named-effect generation redesigned "to match the formal systems more closely" |
| v3.1.3 (2025-07) | `reference type` replaces `ref type`; `div type`/`div effect` replace `rec type`/`rec effect`; `lazy type` and lazy constructors; `lazy match`; applier `x.f.(42)` |
| v3.2.0 (2025-07) | **Breaking:** context hole is `hole`, not `_`; `_` eta-expansion in arguments; implicits must resolve unambiguously; implicits may be passed positionally; local qualifiers on parameters and locals; qualified types/predicates removed in favour of implicits |
| v3.2.3 (2026-03) | `wrong/`-qualified definitions may contain type errors; new implicit resolution algorithm |
| v3.2.9 (2026-09) | Conditional imports (`[host=…]`); relative imports inside nested modules |
| 3.3.0-dev (`master`) | Release notes read "Todo" |

Deprecated but still parsed with a warning: `public`, `private`, `if` without `then`, handler `return x` without parentheses, bare operation clauses, `brk`/`except`/`rawctl`/`rcontrol`/`control`, `extern include` (use `extern import`), parenthesised `struct` fields (commented as deprecated), match branches written with a block instead of `->`. Removed: local handler parameters ("local parameters are no longer supported, use a local 'var' instead"). Reserved for the future: `interface`, `unsafe`, `break`, `continue`. The book's "Matching", "Extensible Data Types", "Linear Effects" and "Named and Scoped Handlers" sections are still "Todo", so the parser is the only full reference for those forms.

## Sources

All read 2026-12-20.

- Koka repository, `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2` (2026-12-19): <https://github.com/koka-lang/koka>
  - `doc/spec/spec.kk.md` (lexical grammar, layout, context-free grammar, kinds), rendered in the book
  - `doc/spec/grammar/lexer.l`, `doc/spec/grammar/parser.y` (Flex/Bison specification)
  - `src/Syntax/Lexer.x` (reserved names, literals, raw strings, tabs), `src/Syntax/Parse.hs` (declarations, modifiers, imports, target guards, handlers, patterns, guards, `lazy match`, `with`), `src/Static/FixityResolve.hs` (default fixity)
  - Book sources `doc/spec/tour.kk.md`, `why.kk.md`; `support/vscode/koka.language-koka/whatsnew.md` (version history)
  - Stdlib `lib/std/core/types.kk` (fixities, primitive types), `core.kk` (loops), `exn.kk`, `list.kk`, `vector.kk`, `debug.kk`, `hnd.kk`, `lib/std/async/async.kk`, `lib/std/os/task.kk`, `lib/std/text/regex.kk`, `lib/std/data/map.kk`
  - Samples `samples/learn/*.kk`, `samples/basic/rbtree.kk`, `samples/handlers/parser.kk`, `samples/handlers/named/*.kk`
- Koka book (rendered): <https://koka-lang.github.io/koka/doc/book.html>; standard library reference: <https://koka-lang.github.io/koka/doc/toc.html>
