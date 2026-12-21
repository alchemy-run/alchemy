# Vine: syntax

Describes Vine at `VineLang/vine` `main` `cf0c325` (2026-08-24, still the latest commit on 2026-12-20; no tagged releases, crate version `0.0.0`). Part I is the Vine surface language; Part II is **Ivy**, the textual net language Vine compiles to.
Vine has no published formal grammar. Checked against the hand-written parser ([`vine/src/components/lexer.rs`](https://github.com/VineLang/vine/blob/main/vine/src/components/lexer.rs), [`parser.rs`](https://github.com/VineLang/vine/blob/main/vine/src/components/parser.rs), the `parse_*` functions in `vine/src/features/*.rs`), the AST ([`structures/ast.rs`](https://github.com/VineLang/vine/blob/main/vine/src/structures/ast.rs)), and the docs at [vine.dev/docs](https://vine.dev/docs/). Ivy is checked against [`ivy/src/text/`](https://github.com/VineLang/vine/tree/main/ivy/src/text).

Labels: **(real)** is copied from the docs, `root/` (the standard library), `tests/` or `vine/examples/` (file named); **(sketch)** is written for this page from forms the parser accepts, never compiled. *(source only)* marks forms the parser and standard library use but the docs never mention. Where the docs and the parser disagree, the parser wins and §19 lists the difference. For the narrative tour of the same ground see [surface](surface.md); for what the types mean see [type-system](type-system.md).

**Contents.** Part I: [1 Lexical](#1-lexical-structure) · [2 Literals](#2-literals) · [3 Bindings](#3-bindings-and-declarations) · [4 Functions](#4-functions) · [5 Types](#5-types) · [6 Data types](#6-data-type-declarations) · [7 Patterns](#7-patterns) · [8 Control flow](#8-expressions-and-control-flow) · [9 Operators](#9-operators) · [10 Errors](#10-errors) · [11 Effects](#11-effects-async-and-concurrency) · [12 Ownership](#12-ownership-and-memory-syntax) · [13 Modules](#13-modules-and-visibility) · [14 Metaprogramming](#14-metaprogramming-syntax) · [15 Specification](#15-specification-and-proof-syntax) · [16 FFI](#16-foreign-interface) · [17 Vine-specific](#17-language-specific-forms) · [18 A complete file](#18-a-complete-file) · [19 Changes](#19-syntax-that-changed-recently-or-is-unstable). Part II: [Ivy](#part-ii-ivy). [Sources](#sources).

---

# Part I: Vine

## 1. Lexical structure

### Comments

```vi
// line comment
/* block comment, /* nests */ still inside */
/// doc comment: attaches to the next item (fn, const, struct, enum, type, mod, trait, impl, use)

/// Doc comment for the file's own module.
mod;          // `mod;` with no name attaches preceding docs and attributes to the enclosing file module
```

**(real, `root/root.vi`)** opens with `/// Vine's standard library.` followed by `mod;`. Block comments nest (`skip_block_comment_content` counts depth). A doc comment is `///` followed by anything to end of line; four slashes still lex as a doc comment.

### Identifiers

```
ident   = (XID_Start | "_") XID_Continue*      // Unicode identifiers, minus the keywords below
```

```vi
let größe = 1;        // Unicode identifiers are accepted (sketch)
let _unused = 2;      // leading underscore is an ordinary identifier
_                     // a lone `_` is the hole token, not an identifier
```

Conventions in `root/` (not enforced by the compiler): types, traits, enum variants and type parameters are `UpperCamel` (`List`, `Fork`, `Some`, `T`); functions, variables, constants, impls and most modules are `snake_case` (`push_back`, `end`, `equal_list`, `data`). A type's companion module has the type's name (`mod Shape { .. }` beside `enum Shape`).

### Whitespace, layout, semicolons

Whitespace is insignificant (the lexer skips ASCII whitespace; there is no layout rule). Semicolons after statements are **optional**: the parser `eat`s a `;` if present. A block's value is its last statement when that statement is an expression **without** `;`.

```vi
// tests/programs/json.vi (real): statements without `;`
for str in ["1", "0", "-0"] {
  io.println("int `{str}`: {Json::parse[Int](str).show()}")
  io.println("f64 `{str}`: {Json::parse[F64](str).show()}")
}

fn add(a: N32, b: N32) -> N32 {
  a + b          // no `;`: the block's value
}
fn nothing(a: N32) {
  a + 1;         // `;`: value discarded, block is `()`
}
```

Because newlines carry no meaning, `f\n(x)` is a call of `f` (inferred from the Pratt parser; sketch).

### Keywords

All keywords are reserved (from `keyword()` in `lexer.rs`):

```
_        pub      mod      use      as       fn       struct   enum     type
trait    impl     match    let      const    in       is       return   do
loop     while    for      break    continue if       assert   when     else
true     false    and      or       try      unsafe   safe
```

Contextual words (identifiers elsewhere):

```
builtin manual basic become frameless test self_dual configurable   // only inside #[...]
ivy                                                                  // only after `$`  ($ivy { .. })
```

Keywords with more than one role: `impl` (item, and the implication operator), `loop` (loop, and `let loop`), `const` (item, and `if const`), `try` (only as postfix `.try`), `fn` (item, closure, type `fn f`, bound `fn F(T) -> U`, impl argument `fn f`), `as` (cast, import alias), `else` (after `if`/`while`/`for`/`assert`).

### Punctuation tokens

```
.  ..  ...  ..=  ,  ;  :  ::  &  &&  |  ||  ^  @  #  #[  +  ++  -  *  **  /  %  !  ?  $  ~
=  ==  !=  <  >  <=  >=  ->  <<  >>  {  }  (  )  [  ]
.0 .1 ...        // "tuple key": a `.` immediately followed by digits
```

`@` and `||` are lexed but no grammar rule uses them.

## 2. Literals

```vi
// Natural numbers: N32 by default
46   0x2e   0b101110   0o56   1_000_000        // decimal, hex, binary, octal (0o: source only), `_` separators

// Signed: I32 needs an explicit sign (the sign is a prefix operator)
+46   -46   +0x2e   -0b101110

// Floats: F32 by default; the decimal point is required
4.6e1   3.6   1.0e-10   4.6E+1                  // `1e5` without `.` is an InvalidNum error

// Typed numeric literal: `[Type]` suffix (source only)
0[Int]    1[Int]    0.0[F64]    10[N64]          // root/numeric/Int.vi, root/codec/Json.vi (real)

true  false                                     // Bool
'a'   '.'   '\n'   '\u{1f95e}'   '{'   '"'       // Char: exactly one scalar
```

Strings (docs, `string.rs`):

```vi
"Hello, world!"
"{10} + {36} = {10 + 36}"        // interpolation: any expression in `{ }`, converted with `Cast[_, String]`
"literal brace: \{ ... }"        // `\{` escapes an opening brace; `}` needs no escape
"a\tb\n\"q\" \\ \' \r \0"        // escapes: \" \' \{ \\ \n \t \r \0
"\x41"                           // \xHH: first digit 0-7, second hex (ASCII only)
"\u{a9}\u{2328}\u{1f95e}"        // \u{hex}: any Unicode scalar
"
a very long list of strings
so long that all of the strings
"                                // raw newlines are allowed inside "..." (docs, traits/standard)
```

```vi
// vine/examples/guessing_game.vi (real): interpolation holds any expression, even a multi-line `if`
io.println("You got it {
  if guesses == 1 { "immediately?!" } else { "in {guesses} guesses!" }
}");
```

There are no raw strings, byte strings, regex, symbols or duration literals.

Collections and composites:

```vi
()                                 // unit: the empty tuple
(1, 'a', 4.6)                      // tuple: (N32, Char, F32)
(1,)                               // one-element tuple (trailing comma)
{}                                 // empty object
{ p: false, q: "xyz" }             // object (anonymous record), keys sorted structurally
{ a, b: 2 }                        // `{ a }` is shorthand for `{ a: a }`
[1, 2, 3]                          // List[N32]
[]                                 // empty list
[(1, "one"), (2, "two")] as Map    // a Map is built by casting a list of pairs (docs)
[1, 2, 3] as Array                 // Array from a list (docs)
0..6   0..=end   ..n   n..   ..    // ranges (see §9)
```

## 3. Bindings and declarations

All local variables are mutable; there is no `mut`.

```vi
let x = 4;              // declare with a value; type inferred
let x: String = "abc";  // annotation
let x;                  // declare without a value; reading it before writing is an error
x = 5;                  // assignment
let x = "shadow";       // shadowing; may change type; ends with the enclosing block

let (a, b) = (1, 2);                    // destructuring (any complete pattern, §7)
let { a, b: float } = { a: 1, b: 2.0 };
let Point(x, y) = p;

let ~x: String;          // an inverted variable: writes flow to earlier reads (§17)
let ~x = "a";
let loop min: N32;       // `let loop` (source only): the last value written is visible in every iteration (§17)

let fn advance() { .. }  // local named function (source only), see §4
```

Constants are items, at module or impl level, with an explicit type:

```vi
const answer: N32 = 42;                        // docs
pub const origin: Point = Point(0, 0);
pub const enabled: Bool = debug_state() is Some(_);   // root/debug/debug.vi (real)
pub unsafe const eraser[T]: T = $ivy { ^ = vi:eraser };   // generic, unsafe (root/util.vi, real)
const value: T;                                // in a trait: declared, no value
#[configurable] const end: N32 = 32;           // overridable with `vine build --config end 64` (§14)
```

Scoping: a `let` scopes to the rest of its block; variables bound by `is` scope to the true-path (§8).

## 4. Functions

```vi
fn add(a: N32, b: N32) -> N32 { a + b }        // item; return type after `->`, omitted means `()`
pub fn main(&io: &IO) { io.println("hi"); }   // every program's entry point
fn .sum(list: List[N32]) -> N32 { .. }         // `.` before the name: a method (first param = receiver)
fn not_equal[T; Equal[T]](a: T, b: T) -> Bool { !a.equal(b) }  // type params ; impl params
pub unsafe fn duplicate[T](&value: &T) -> T { .. }             // unsafe: callers must write `safe`
fn equal(x: T, y: T) -> Bool;                  // no body (`;`): only inside a trait
```

Parameters are **patterns** with optional annotations, so a parameter can destructure:

```vi
fn increment(&n: &N32) { n += 1; }                       // take a reference, bind its place as `n`
fn foo(~n: ~N32) { n = 123; }                            // take an expectation (out parameter)
pub fn .recv[T, S](Channel[T, S](t, s)) -> (T, S) { (t, s) }   // tests/programs/par.vi (real)
fn fork(&Named[T](name, value)) -> Named[T] { .. }       // docs, fork_drop
fn cast(_: !) -> T { safe eraser }                       // root/ops/ops.vi (real)
```

There are no named, optional, default or variadic parameters. `return` exits early; a body's last expression is its value.

```vi
fn primeness(n: N32) -> Result[Bool, String] {   // vine/examples/primeness.vi (real, abridged)
  if n <= 0 { return Err("primes have to be positive!"); }
  ..
}
return;          // in a `()` function
```

Calls and generics at the call site:

```vi
add(1, 2)
[1, 2, 3].sum()                       // method call
List::push_back(&x, 4)                // method called as a function (what `x.push_back(4)` means)
Json::parse[Stuff](str)               // explicit type argument
Value::value[; a]                     // explicit impl argument after `;` (tests/programs/named_impls.vi, real)
Value::value[; pair[; zero, one]]     // an impl applied to impl arguments
outcome1.choose[P = Player](fn (x) { Draw(x) })   // named type argument (par.vi, real)
x.as[N32]                             // generic method-like postfix cast (§9)
```

Closures (`fn` expressions). The mark after `fn` is how many times it may be called (§12):

```vi
let add_one = fn (x: N32) { x + 1 };          // called exactly once
let f = fn? (x: Nat) { -(x as Int) };         // at most once   (root/numeric/Int.vi, real)
let g = fn+ () { .. };                        // at least once
let h = fn* () { i += 1; (rng.gen_n32() % 100, i) };   // any number of times; mutates captured `i`, `rng` (tests/programs/sort.vi, real)
let k = fn (s) -> N32 { 0 };                  // return annotation (parser: params, `->` Ty, block)
add_one(1)
```

Closures capture outer variables as places: assignments inside are visible outside ([memory](memory.md#7-closures)).

Local named functions (`let fn`, source only). Consecutive `let fn`s form one mutually recursive group; they capture the enclosing places, including `io`:

```vi
// vine/examples/guessing_game.vi (real)
let fn prompt_num(msg: String) -> N32 {
  loop {
    if io.prompt(msg) is Some(input) and N32::parse(input) is Some(n) {
      n
    } else {
      continue;
    }
  }
}
let fn* tick() { .. }          // a flexibility mark is accepted after `let fn` (parser; sketch)
```

Function bounds and function impls:

```vi
pub fn .map[T, U, F?; fn F(T) -> U](self: Option[T], f: F) -> Option[U] { .. }   // root/logical/Option.vi (real)
fn fork[F; fn F(B)](f: F) -> A;                 // `fn F(B)`: F is callable with B, returns ()  (par.vi, real)
```

`fn F(T) -> U` as an impl parameter is sugar for the builtin `Fn[F, (T,), U]` trait (`#[builtin = "Fn"] trait[F] Fn[P, R]` in `root/ops/ops.vi`). An impl argument may be written `fn path` to pass a named function as that impl (parser: `ImplKind::Fn`; no use found in `root/`, unverified).

There is no partial application, no pipeline operator, and no operator sections; operators are trait methods (`Add::add`, §9).

## 5. Types

```vi
N32  I32  F32  F64  N64  Nat  Int  Char  Bool  String  IO      // prelude types
List[T]  Array[T]  Map[K, V]  Set[T]  Option[T]  Result[T, E]
()                     // unit (empty tuple)
(N32, Char, F32)       // tuple
(N32,)                 // 1-tuple
{ p: Bool, q: String } // object type
&T   &&T               // reference; `&&` is two references
~T                     // inverse: an expectation of a T; ~~T = T
!                      // never (uninhabited)
_                      // type hole: inferred (not allowed in item signatures)
fn path                // the type of a specific named function (parser: TyKind::Fn)
.key                   // a key type (internal; seen in object reflection, §14)
if const flag { A } else { B }   // type chosen by a closed Bool constant (source only, §14)
Pair[N32]   Y[N32, U = Bool]     // application; named type arguments allowed after positional ones
```

Generic parameters carry an optional flexibility mark, then impl parameters after `;`:

```vi
fn lots_of[T*](value: T, length: N32) -> List[T]          // T* ≡ [T; Fork[T], Drop[T]]
pub fn .or_use[T?](self: Option[T], default: T) -> T       // T? adds Drop[T]; T+ adds Fork[T]
fn f[T, U; Equal[T], e: Equal[U]](..)                       // anonymous and named impl params
impl pair[T; a: Value[T], b: Value[T]]: Value[(T, T)]       // named impl params (named_impls.vi, real)
```

Aliases and opaque types:

```vi
type Recv[T, S] = Channel[T, S];        // alias (par.vi, real)
type Send[T, S] = Channel[~T, S];
type Node[T] = (T, Heap[T], Heap[T]);   // root/data/Heap.vi (real)
pub type File;                          // opaque type: no definition, no Fork, no Drop (root/IO/File.vi, real)
pub type Char;                          // builtin types are declared this way in root/
```

A newtype is a `struct` (§6). There are no union or intersection types, no literal types, no optional-type sugar (`Option[T]` is an enum), no kinds or higher-kinded parameters, and no type-level operators beyond `~`, `&` and `if const`. Aliases must be fully applied (`type A = X;` for generic `X` is an error, `tests/fail/weird_generics.vi`).

## 6. Data type declarations

### Structs: one nominal wrapper around content

```vi
struct* Id(N32);                       // `*`: forkable and droppable (flexibility, §12)
struct* Point((N32, N32));             // content is a tuple
struct Pair(N32, N32);                 // several types: content is the tuple (N32, N32)
struct* Place({ latitude: F32, longitude: F32 });   // content is an object
struct* Pair[T]((T, T));               // generic
pub struct* Point(pub (N32, N32));     // `pub` before the content: content visibility (default: private to the module)
pub.root struct Rational({ num: Nat, den: Nat, exp: I32 });   // root/numeric/Float/parse.vi (real)
struct A();                            // empty content
struct? Drop();   struct+ Fork();      // affine / relevant (tests/fail/inflexible.vi, real)

let p = Point(1, 2);                   // constructor; inner parens may be omitted for tuple content
p!                                     // unwrap: the content (1, 2)
p.0   magnetic_north_pole.latitude     // field access may omit `!`
str!.push_back(c)                      // mutate through the unwrap (tests/programs/json.vi, real)
```

### Enums: variants with content

```vi
enum* Weekday { Monday(), Tuesday(), Friday() }   // every variant has parens, even empty
enum* Shape {
  Point(),
  Circle(F32),
  Rect({ width: F32, height: F32 }),
  Pair(F32, F32),                                  // several types: tuple content
}
enum* Option[T] { Some(T), None() }               // docs, standard enums
enum Outcome { Win(), Loss(), Draw(Round) }       // no mark: linear (par.vi, real)

Shape::Circle(1.0)    Weekday::Friday()    Some(1)    None()    None[N32]()
```

`unsafe enum` (source only) is an untagged union: no flexibility mark allowed, fields accessed without checks under `safe`:

```vi
pub unsafe enum Nullable[T] { .. }      // root/logical/Nullable.vi (real head)
unsafe enum Node[T] { .. }              // root/data/Array.vi
```

### Traits: `trait[inherent] Name[others] { .. }`

The bracket after `trait` (required, may be empty) lists the **inherent** parameters, whose modules are searched for impls; the full parameter list at use sites is inherent ++ others.

```vi
pub trait[T] Fork { fn .fork(&self: &T) -> T; }          // used as Fork[T]   (root/ops/flex.vi, real)
pub trait[A, B] Add[O] { fn add(a: A, b: B) -> O; }      // used as Add[A, B, O]  (root/ops/arithmetic.vi)
pub trait[C, T] Cast { fn cast(value: C) -> T; }         // `as`
trait[] Value[T] { const value: T; }                     // trait constants (named_impls.vi, real)
pub unsafe trait[] IfConst[I, T, F] { .. }               // unsafe trait (root/derive.vi)
```

### Impls: named values

```vi
impl equal_color: Equal[Color] {                       // name, then `:` trait
  fn equal(x: Color, y: Color) -> Bool { x.r == y.r and x.g == y.g and x.b == y.b }
}
impl equal_list[T; Equal[T]]: Equal[List[T]] { .. }    // generic impl with impl params
impl zero: Value[N32] { const value: N32 = 0; }
pub impl [T+]: Fork[List[T]] { .. }                    // unnamed impl (root/data/List.vi)
pub impl n32: ToJson[N32] = cast[Int];                 // indirect: this impl IS another impl (root/codec/Json.vi, real)
pub impl f64: Ext[F64] = safe Ext::identity;           // indirect to an unsafe impl
pub impl : Show[A];                                    // no body, no `=`: filled from #[basic] impls (tests/programs/opaque.vi)
pub unsafe impl duplicate[T]: Fork[T] { .. }           // unsafe impl (root/util.vi)
impl x: safe Trait[T] { .. }                           // `safe` before the trait (parser; unverified use)
```

Impl members are written without `.` (`fn equal`, `fn fork`); the trait declaration decides which are methods.

### Companion modules, generic modules, deriving

```vi
enum* Shape { .. }
mod Shape {                                  // same name as the type: its methods/impls need no import
  pub fn .perimeter(shape: Shape) -> F32 { .. }
}

pub mod composite_composite[                 // module-level generics shared by its items (root/ops/elementwise.vi)
  A, AI, AR, B, BI, BR, K, O, OI, OR;
  Composite[A, K, AI, AR], Composite[B, K, BI, BR]
] {
  pub impl add[...; Add[AI, BI, OI], Add[AR, BR, OR], Composite[O, K, OI, OR]]: Add[A, B, O] { .. }
}                                            // `[...` inherits the module's generics, then adds more

#[impl(Show, ToJson, FromJson)]              // deriving (source only, §14)
enum* Shape { .. }
```

There are no classes, objects-with-methods, interfaces separate from traits, or inheritance.

## 7. Patterns

Patterns appear in `let`, parameters, `match` arms, `is`, and `for`. **Complete** patterns (match every value) are allowed everywhere; **incomplete** ones (enum variants, or anything containing one) only in `match` and `is` (docs, [surface](surface.md#patterns)).

```vi
x                       // variable (binds a place)
_                       // discard (drops the value)
(x, y)   (x,)   ()      // tuple
{ a, b: float }         // object; `{ a }` binds `a`
{ a:: N32, b: x: String, c:: F32, d }   // `key:: Type` annotates the shorthand; `key: pat: Type`  (tests/snaps/fmt/objects.fmt.vi, real)
Foo(x)                  // struct
Point((x, y))   Point(x, y)             // inner tuple parens may be omitted
Place({ latitude, longitude })
Channel[~T, S](~out, s)                 // with explicit type arguments (par.vi, real)
Shape::Circle(radius)   Some(value)   None()   Up()   // enum variant (incomplete)
&p                      // reference pattern: unwrap &T into a place T
&&p                     // two references
*p                      // dereference pattern: a place pattern of type &T (split a reference)
~p                      // inverse pattern: unwrap ~T
p: T                    // type annotation
safe p                  // allow an unsafe pattern (unsafe enum variants)
(p)                     // grouping
term                    // a bare variable as the last match arm: catch-all that binds
```

```vi
let &Pair(*x, *y) = r;          // x: &N32, y: &N32 (docs, references)
let (~i, o) = add_one;          // docs, inverse
for &val in list.iter_ref() { val -= min; }   // pattern in `for` (sub_min.vi, real)
match &shape { &Shape::Circle(radius) { radius *= factor; } .. }   // docs, methods
```

There are **no** literal patterns, or-patterns, guards, ranges, as-patterns, rest/spread patterns, list patterns, or view patterns. Compare values with `==` or `when` instead; refine with `is ... and ...` (§8).

## 8. Expressions and control flow

Vine is expression-oriented; `if`, `when`, `match`, loops and `do` are expressions. Any of them may carry `-> Type` to annotate the result.

### Blocks and `do`

```vi
let sum = do {
  let a = 1;
  let b = 2;
  a + b
};
do -> N32 { 1 }          // annotated (parser)
do.label { .. break.label value; .. }   // labelled block; `break.do` exits the nearest do (source only)
```

### `if`, `when`, `match`

```vi
if condition { .. }
if condition { "hello" } else { "goodbye" }          // no `else if`: use `when`
if c -> String { .. } else { .. }

when {                                                // first true condition wins
  number == 0 { "zero" }
  number <= 5 { "several" }
  _ { "many" }                                        // `_` arm: the else
}

match day {
  Weekday::Monday() { ":(" }
  Weekday::Friday() { ":)" }
  _ { ":|" }
}
match (move1, move2, move3) {
  (Up(), Down(), Down()) { win1() }
  ..
}
```

Arms are `pattern { block }` with no `=>` and no separators.

### Conditions: `is`, implication, chains

```vi
option is Some(_)                         // Bool
if option is Some(value) and value > 0 { value }   // `value` bound on the true-path
while io.read_line() is Some(line) { io.println(line); }
value is Some(value) impl validate(value) // implication: "None, or valid"
1 == 1 < 2 <= 3 > 0 != 5                  // chain ≡ (1==1) & (1<2) & (2<=3) & (3>0) & (0!=5); no short-circuit
```

`!` and `or` break the true-path (`!(x is Some(v)) and v > 0` is rejected; `tests/fail/is_not.vi`). More: [surface](surface.md#conditions-is-implication-chains).

### Loops

```vi
while i < 6 { i += 1; }
for i in 0..6 { .. }                         // ranges are iterators
for message in messages.iter() { .. }
for value in list { .. }                     // iterate a list directly (root/codec/Json.vi)
loop { ..; if again { continue; } }          // runs once unless `continue`d
break;   continue;   break value;

// loops are expressions: `break value`, and `else` gives the value when the loop ends without `break`
let prime = for d in 2..n {                  // vine/examples/stream_primes.vi (real)
  if n % d == 0 { break false; }
} else {
  true
};
while d * d <= n { if n % d == 0 { break Ok(false); } d += 1; } else { Ok(true) }
```

A loop whose value is used but has no `else` yields the type's `Default` (inferred from `distill_expr_value_else`). More: [surface](surface.md#loops-with-values).

### Labels (source only)

A label is `.name` after `loop`, `while`, `for`, `do` or `when`; `break`/`continue` take `.name` or `.keyword` for the nearest construct of that kind.

```vi
loop.search {                     // tests/programs/find_primes.vi (real)
  n += 1;
  while d * d <= n {
    if d >= max_div { break.search; }
    if n % d == 0 { continue.search; }
    d += 1;
  }
}
when {                            // tests/programs/when_break_continue.vi (real)
  a { if b { continue.when; } .. }        // continue.when: try the next arms
  c { if d { break.when; } .. }           // break.when: leave the when
  _ { .. }
}
for.rows r in rows { while.cols c in cols { break.rows; } }   // sketch
break.loop;  break.while;  break.for;  break.do v;            // targets by keyword
```

### Guards with `assert`

`assert cond else { block }` (source only) continues the rest of the block when `cond` holds, else evaluates `block` as the value of the enclosing block. Variables bound by `is` in `cond` stay in scope.

```vi
assert str!.pop_front() is Some(prefix) else { None() }    // root/numeric/Int.vi (real)
assert list.len() != 0 else { "[]" }                        // root/codec/Json.vi (real)
```

### Other expression forms

```vi
(a, b) = (b, a + b);            // tuple assignment (vine/examples/fib.vi, real)
x += 1;  s ++= "x";  a.2 *= 10.0   // compound assignment: any binary operator then `=` (§9)
_                               // hole: a value of `Default` in value position; discards in space position
_[I]                            // typed hole (root/logical/Default.vi: `(_[I], _[R]) as C`)
```

There are no comprehensions, no ternary operator, no `with`, no `let ... in`, and no do-notation.

## 9. Operators

Precedence from `BP` and the operator tables in `parser.rs`, loosest first:

| Level | Operators | Assoc. | Meaning / trait |
| --- | --- | --- | --- |
| 1 | `=`  `~=`  `op=` | right | assignment, inverse assignment (§17), compound assignment |
| 2 | `impl` | right | implication (not overloadable) |
| 3 | `or` | left | short-circuit or (not overloadable) |
| 4 | `and` | left | short-circuit and (not overloadable) |
| 5 | `is` *pattern* | — | pattern test, binds on the true-path |
| 6 | `==` `!=` `<` `>` `<=` `>=` | chain | `Eq` (`==`, `!=`), `Lt`/`Le` (`>`/`>=` derived); chains of any length |
| 7 | `..` `..=` | — | range (`Range`, `Bound`) |
| 8 | `\|` | left | `BitOr` (also non-short-circuit `Bool` or) |
| 9 | `^` | left | `BitXor` |
| 10 | `&` | left | `BitAnd` |
| 11 | `<<` `>>` | left | `Shl`, `Shr` |
| 12 | `+` `-` `++` | left | `Add`, `Sub`, `Concat` |
| 13 | `*` `/` `%` | left | `Mul`, `Div`, `Rem` |
| 14 | `**` | right | `Pow` |
| 15 | `as` *Type* | left | `Cast` (also used by string interpolation) |
| 16 | prefix `-` `+` `!` `&` `&&` `*` `**` `~` `safe` | — | `Neg`, `Pos`, `Not`; reference, dereference, inverse, unsafe-allow |
| 17 | postfix (below) | left | |

Postfix forms (always bind tightest):

```vi
f(a, b)          // call
x.name           // object/struct field
x.0              // tuple field
x.m[T](a)        // method call with optional generics
x!               // struct unwrap
x.try            // propagate Err (§10)
x.as[T]          // postfix cast (source only)
x.[i]            // index (source only; `Index*` traits): value, space or place
x.&              // postfix reference (source only)
x.*              // postfix dereference (docs)
x.~              // postfix inverse (source only)
```

```vi
1 + 2 * 3                    // 7
5 << 3 | 6
-x * 2                       // prefix binds tighter than *
45 as F32 + 1.0              // `as` binds tighter than +
self.&.as[&List].*.show()    // root/data/Array.vi (real): postfix chain
words.[0]                    // tests/snaps/repl/index.repl.vi (real)
"a" ++ "b"    [1] ++ [2]     // Concat, O(1) for List and String
```

Compound assignment is any binary operator immediately followed by `=`: `+= -= *= /= %= **= ++= &= |= ^= <<= >>=`. Ranges: `a..b`, `a..=b`, `..b`, `..=b`, `a..`, `..`.

**User-defined operators**: none. The operator set is fixed; their meaning is overloaded by implementing the traits in `#root::ops` (`Add`, `Sub`, `Mul`, `Div`, `Rem`, `Pow`, `Neg`, `Pos`, `BitAnd`, `BitOr`, `BitXor`, `Shl`, `Shr`, `Not`, `Eq`, `Lt`, `Le`, `Ord`, `Concat`, `Cast`, `Index`, `IndexValue`, `IndexSpace`, `IndexPlace`, `Fn`). Element-wise arithmetic on tuples/objects is opt-in: `use #root::ops::elementwise as _;` makes `(1, 2) + (3, 4) == (4, 6)` (docs).

## 10. Errors

There are no exceptions, `throw`, `catch`, `finally` or `defer`. Errors are values (`Result`, `Option`) plus a run-time error node.

```vi
pub fn primeness(n: N32) -> Result[Bool, String] {
  if n == 1 { return Err("depends who's asking"); }   // return an error value
  ..
}
let file = File::open(&io, path).try;    // `.try`: unwrap Ok, or return the Err from the function (source only)
expect('\"').try;                         // root/codec/Json.vi (real)
option.assume()                           // unwrap; a None is a run-time error
return debug::error("attempted to divide by zero");   // run-time error with message (docs, debug)
debug::log("adding {x} and {y}");         // only in --debug builds
assert c else { Err("bad") }              // early exit as a guard (§8); not a runtime assertion
```

`.try` requires the function's return type to be `Result[_, E]` with the same `E` (`TryBadReturnType`, `NoReturn` diagnostics). There is no `?` operator (the `?` token is only the affine mark). A run-time error in a release build reports only `Error: the net did not return its IO handle` ([tooling](tooling.md#debug-and-release-modes)).

## 11. Effects, async and concurrency

No effect declarations, handlers, `async`/`await`, generators, tasks, channels, actors or cancellation syntax. Effects are a linear `IO` value passed by reference ([effects](effects.md)):

```vi
pub fn main(&io: &IO) {
  if io.prompt("What is your name? ") is Some(name) { greet(&io, name); }
}
fn greet(&io: &IO, name: String) { io.println("Hello, {name}!"); }   // no &IO parameter ⇒ pure
```

Parallelism is implicit (independent parts of the net reduce in parallel under `vine run --workers N`). Session-typed "channels" are a library pattern built from inverses (§17). Resources are scoped by linearity: a `File` must reach `.close(&io)` on every path.

## 12. Ownership and memory syntax

There are no lifetimes, `move`, `Box`, pointers or allocation syntax. Memory is the net ([memory](memory.md)). The syntax is:

```vi
struct* T(..)   enum? E {..}   struct+ F(..)   struct L(..)   // flexibility: * any, ? ≤1, + ≥1, none = exactly once
fn f[T*](..)   fn g[T?](..)   fn h[T+](..)                     // on type parameters
fn* (..) {..}   fn? (..) {..}   fn+ (..) {..}   fn (..) {..}  // on closures: how often callable

&x          // reference: a value standing for the place `x` (current value + space for the final value)
&io: &IO    // reference parameter pattern: mutate the caller's variable
*r = 2;  r.* = 2;              // dereference (prefix / postfix)
let &Pair(*x, *y) = r;         // split a reference into field references
~x  ~T  ~p                     // inverse expression / type / pattern
(value; space)                 // place expression: pair a value with a space (source only, parser; no use found)

safe expr        safe pat       // assert an unsafe use is fine
unsafe fn / const / impl / trait / enum   // mark an item unsafe
#[safe become(duplicate)]      // collapse a generic Fork impl to the primitive lazy copy (§14)
```

`Fork`/`Drop` calls are inserted by the compiler at extra and missing uses; a type with neither (like `IO`, `File`) is must-use exactly once.

## 13. Modules and visibility

Every file is a module; a program is the main file plus `#root` (the standard library). Children of a module are declared with `mod`:

```vi
mod messages { pub const greeting: String = "Hello, world!"; }   // inline module
mod messages;          // loads `messages.vi`, or `messages/messages.vi` (dir module), next to this file
mod;                   // attach this file's docs/attributes to the file module itself
pub mod data;          // public child
#[builtin = "prelude"] pub mod prelude;   // root/root.vi (real)
```

`mod name;` only works from a directory module (a file at `dir/dir.vi`); a plain file cannot have file children (`tests/fail/loader/`). Having both `name.vi` and `name/` is `AmbiguousSubmodule`. The docs' `mod messages = "./messages.vi";` is no longer accepted (§19).

Imports:

```vi
use messages::{greeting, farewell};
use #root::rng::Pcg32;                        // `#` makes a path absolute: `#root`, or the program's own `#name`
use #root::{codec::Json::{Json, ToJson}, data::Map};
use a::{a, b::{c, d as D}, e::e, f, g as G};  // repeating the parent's name imports the parent itself (fmt snapshot, real)
use data::Iterator::Iterate as _;             // import without a name: brings impls/methods into scope (root/prelude.vi)
pub use #root::{IO, numeric::{N32, F32}};     // re-export
use Move::{Down, Up};                         // `use` inside a function body (par.vi, real)
```

Paths: `a::b::c`, absolute `#root::data::List`, with generics `List::new[N32]`. Visibility:

```vi
fn private_item() {}            // default: visible in this module and its descendants
pub fn public_item() {}         // visible everywhere
pub.numeric fn .hi(..) {}       // visible within the named ancestor module (root/numeric/N64.vi, real)
pub.root unsafe enum Stream[T] {}
pub struct* Point(pub (N32, N32));   // separate visibility for a struct's content
```

Items may appear inside function bodies (they must be private). Methods defined in a type's module, and methods of candidate traits, need no import ([surface](surface.md#methods)). There are no packages or a package manager; `vine run --lib other.vi` loads extra library modules (docs, repl).

## 14. Metaprogramming syntax

No macros, quotation or compile-time blocks. `$ivy` is the only `$` form (`$other` is `UnknownMacro`). Attributes, all `#[...]` before an item, from `parse_attr`:

```vi
#[builtin = "Fork"]               // binds a lang item: traits, types, operator methods, prelude (root/)
#[impl(Show, ToJson, FromJson)]   // derive: each trait's impl is found among #[basic] impls (source only)
#[basic]                          // a generic structural impl, used only by #[impl(..)] and bodyless impls
#[manual]                         // excluded from automatic impl search; must be named
#[safe become(duplicate)]         // specialize the impl to another (Fork→duplicate, Drop→erase); needs `safe`
#[frameless]                      // no debug backtrace frame for calls to this fn
#[configurable]                   // a Bool/N32/String const overridable by `vine build --config KEY VALUE`
#[test]                           // a test function `fn t(&io: &IO)`, run by `vine test`
#[self_dual]                      // a struct/unsafe enum equal to its own inverse (tests/fail/other_dual.vi)
```

Compile-time branching on a closed constant (source only):

```vi
// root/debug/debug.vi (real)
pub struct* WithState[F](if const debug::enabled { (&DebugState, F) } else { F });
WithState(if const debug::enabled { (debug_state().assume(), f) } else { f })
```

Structural reflection is trait resolution over builtin traits in `#root::derive` (`Tuple`, `Object`, `Struct`, `Enum`, `Composite`, `IfConst`, `Opaque`, `Default`), not syntax; see [metaprogramming](metaprogramming.md#3-structural-reflection-through-builtin-traits). Inline Ivy, the target-code splice:

```vi
pub unsafe fn duplicate[T](&value: &T) -> T {
  $ivy { ${value} = vi:dup(${~value} ^) }     // ${expr}: a Vine value as a wire; `^`: the expression's result
}
let (init: Ext, rest: Ext) = safe $ivy { ${composite} = vi:ext#1[ivm:unpair](^0 ^1) };   // ^0 ^1: two results (root/Ext.vi)
```

The Ivy inside is Part II syntax; the expression is unsafe and its type is whatever the context says.

## 15. Specification and proof syntax

None: no contracts, invariants, refinements, theorems or ghost code. The nearest forms are `#[test]` functions run by `vine test`, `debug::error`/`.assume()` run-time failures, and the static linearity checks of §12.

```vi
#[test]
pub fn test_proper_div(&_io: &IO) { 1 / 1; }      // tests/misc/basic_test.vi (real)
```

## 16. Foreign interface

No `extern` or FFI declarations. The host's fixed set of **extrinsics** (stdio, files, args, `F64`, …) is reached only through inline Ivy on `vi:ext` agents, wrapped by the standard library:

```vi
// root/IO/IO.vi (real)
safe $ivy { ${io} = vi:ext#2[root:io:print_char](${char} ${~io}) }
```

`vi:ext#N[name](..)`: `N` inputs, then outputs; `name` must be an extrinsic the host registered. Programs cannot register new ones.

## 17. Language-specific forms

### Values, spaces and places

Every expression is a value (data out), a space (data in) or a place (both); the position decides which, and coercions insert `fork`/`drop`. More: [type-system](type-system.md#values-spaces-and-places).

```vi
let x = 1 + 2;   // value
x + 1;           // x in value position: fork
x = 5;           // x in space position: drop the old value
x *= 2;          // x in place position
```

### The inverse `~`

```vi
fn foo(~n: ~N32) { n = 123; }          // out parameter
let x: N32;  foo(~x);  x               // 123

let ~x: String;                        // inverted variable: writes flow to EARLIER reads
~x = "a";
io.println("0: " ++ ~x);               // prints b
~x = "b";

let add_one: (~N32, N32) = do { let x: N32; (~x, x + 1) };   // a hand-made function
~end ~= empty and ~end;                // `~=`: inverse assignment on an inverted variable (root/unicode/String.vi, real; semantics inferred)
```

### `let loop`

```vi
pub fn sub_min(&list: &List[N32]) {     // vine/examples/sub_min.vi (real)
  let loop min: N32;                    // every iteration sees the value assigned last
  let min_acc = None[N32]();
  for &val in list.iter_ref() {
    if min_acc is Some(m) impl val < m { min_acc = Some(val); }
    val -= min;                         // uses the minimum computed after the loop
  }
  min = min_acc.assume();
}
```

### Session types from inverses

```vi
struct Channel[T, S](T, S);             // tests/programs/par.vi (real)
type Recv[T, S] = Channel[T, S];
type Send[T, S] = Channel[~T, S];       // duality is `~`
```

## 18. A complete file

**(sketch)**, written for this page against the signatures in `root/` (`Map.at(&key) -> Option[&V]`, `Map.insert`, `Map.remove(&key)`, `IO.println`, `#[impl(Show)]`); not compiled.

```vi
/// A tiny inventory ledger.
mod;

use #root::data::Map;

#[impl(Show)]
pub struct* Item({ name: String, qty: N32, price: F32 });

pub enum* Change {
  Add(Item),
  Remove(String),
  Restock({ name: String, by: N32 }),
}

pub trait[T] Priced {
  fn .total(self: &T) -> F32;
}

pub mod Item {
  pub impl priced: Priced[Item] {
    fn total(&item: &Item) -> F32 {
      item.qty as F32 * item.price
    }
  }
}

const low_stock: N32 = 3;

fn apply(&stock: &Map[String, Item], change: Change) -> Result[(), String] {
  match change {
    Change::Add(item) {
      let name = item.name;
      assert stock.insert(name, item) is None() else { Err("{name} already listed") }
      Ok(())
    }
    Change::Remove(name) {
      if stock.remove(&name) is Some(_) { Ok(()) } else { Err("no {name}") }
    }
    Change::Restock({ name, by }) {
      assert stock.at(&name) is Some(&item) else { Err("no {name}") }
      item.qty += by;
      Ok(())
    }
  }
}

pub fn main(&io: &IO) {
  let stock = [] as Map;
  let changes = [
    Change::Add(Item({ name: "bolt", qty: 2, price: 0.25 })),
    Change::Restock({ name: "bolt", by: 10 }),
    Change::Remove("nut"),
  ];
  for change in changes {
    if apply(&stock, change) is Err(msg) {
      io.println("error: {msg}");
    }
  }
  let value = 0.0;
  for &item in stock.values() {
    value += item.total();
    when {
      item.qty == 0 { io.println("{item.name}: out") }
      item.qty < low_stock { io.println("{item.name}: low") }
      _ { io.println("{item.show()}") }
    }
  }
  io.println("total value: {value}");
}
```

Unverified in this sketch: that `stock.values()` yields `&Item` places matchable with `&item`, and that `[] as Map` casts an empty list.

## 19. Syntax that changed recently or is unstable

Vine has no releases or stability guarantees; everything below is at `main` `cf0c325`.

| Form | Status |
| --- | --- |
| `trait Equal[T] { .. }` | **Docs only, rejected by the parser.** Current form is `trait[T] Equal { .. }` (or `trait[] Name[..]`); the bracket after `trait` is required. The website ([traits/intro](https://vine.dev/docs/features/traits/intro), checked 2026-12-20) still shows the old form |
| `mod messages = "./messages.vi";` | **Docs only, rejected.** `mod name;` now resolves to `name.vi` or `name/name.vi`; `mod;` is the file-module form |
| `None[N32]` without `()` (docs, inverse page) | Current code writes `None[N32]()`; every variant constructor takes parens |
| `let ~min` + `val -= ~min` (docs' `sub_min`) | Still valid; the example now uses `let loop min` *(source only)* |
| `let loop`, `let fn`, `assert .. else`, labels (`loop.x`, `break.when`), `.try`, `.as[T]`, `.[i]`, `.&`, `.~`, `~=`, `(value; space)`, `0[Int]` typed literals, `0o` octal, `unsafe`/`safe`, `unsafe enum`, `$ivy`, `if const`, `pub.ancestor`, `use .. as _`, generic modules and `[...]` inheritance, every `#[...]` attribute | **Source only**: in the parser and `root/`, absent from the docs |
| Ivy text syntax | **Reworked by Hedera** ([#544](https://github.com/VineLang/vine/issues/544), closed Apr 2026); the docs' Ivy section is marked out of date (Part II) |
| `#[builtin = ..]`, `#[basic]`, `#[manual]`, `#[become]` | Standard-library internals; may change without notice |

**Not verified** (no compiler run): whether `@` and `||` are reserved for future use; the exact semantics of `~=` and of `(value; space)`; `ImplKind::Fn` (`fn path` as an impl argument) in practice; the §18 sketch.

---

# Part II: Ivy

Ivy is the textual language for interaction nets that Vine compiles to (`vine build prog.vi` prints it) and that the IVM runs. Since **Hedera** ([#544](https://github.com/VineLang/vine/issues/544)) Ivy is agnostic to the interaction system: agent names are namespaced (`vi:` for Vine's system, `ivm:` for the IVM's, `iv:` for Ivy-level names), and the compiler translates Vine-system nets into IVM-system nets. The docs' *Ivy and the IVM* pages describe the pre-Hedera syntax and say they are "significantly out of date"; this part follows the current lexer and parser in `ivy/src/text/` and the two example files in `ivm/examples/`. How nets reduce is on [runtime](runtime.md#1-interaction-nets-in-five-pictures).

## I.1 Lexical structure

```iv
// line comment
/* block comment, /* nested */ */
```

| Token | Form | Meaning |
| --- | --- | --- |
| path | identifier characters containing at least one `:`, or starting with `:` | an agent or net name: `ivm:x`, `vi:ext`, `:eof`, `:root::data::List` |
| ident | identifier characters with no `:` | a wire variable: `io0`, `char` |
| payload | `#` followed by ASCII alphanumerics | a number attached to a name: `#72`, `#0xffffffff` (decimal, `0x`, `0b`, `0o`) |
| free | `^` or `^` followed by digits | a free port of the net: `^` is `^0` |
| punctuation | `( ) { } [ ] , ; = $` | |

No keywords. Whitespace separates children; commas appear only inside `[...]`.

## I.2 Grammar

From `ivy/src/text/parser.rs` (written as EBNF for this page):

```
program  = { name "{" { stmt } "}" } ;          (* a sequence of named global nets *)
stmt     = tree "=" tree [ ";" ] ;               (* link two trees *)
tree     = node | wire | free | interp | tree "{" { stmt } "}" ;
node     = name [ "(" { tree } ")" ] ;           (* children = auxiliary ports, space-separated *)
name     = path [ payload ] [ "[" name { "," name } "]" ] ;
wire     = ident ;                               (* must occur exactly twice in a net *)
free     = "^" | "^" digits ;
interp   = "$" "{" vine-expr "}" ;               (* only inside Vine's `$ivy { .. }` *)
```

```iv
iv:main {                                   // a net named `iv:main` (the entry point)
  ^ = ivm:x(io0 io_final)                   // free port 0 is linked to an `ivm:x` node with aux ports io0, io_final
  io0 = ivm:ext:merge[root:io:print_char](ivm:n32#72 io1)   // `[..]` children name the extrinsic; `#72` is the payload
  io1 = ivm:ext:merge[root:io:print_char](
    char { ivm:n32#73 = ivm:ext:merge[vi:n32:xor](ivm:n32#32 char) }   // subnet: `char`, defined by the inner statements
    io2
  )
  io2 = ivm:ext:merge[root:io:print_char](ivm:graft[:constants:newline] io3)
  io_final = io3
}

:constants:newline { ^ = ivm:n32#10 }      // a constant is a net whose root is a value
```

**(real, `ivm/examples/hi.iv`)**: prints `Hi\n`. A node's own position in the tree is its **principal** port; its children are its auxiliary ports in order. A wire name occurring twice joins the two places it occurs (`DisconnectedWire` if once). Each net has one or more free ports (`^`, `^0`, `^1`, …); `MultipleFree`/`MissingFree` if they are misnumbered.

## I.3 Names

A name is `path#payload[children]`. The payload is a natural number (default 0); children are other names. Names are structured values, so a name can carry data the system needs (a number's value, an extrinsic's identity, the nets of both branches):

```iv
ivm:n32#72                         // the N32 value 72
ivm:f32#1065353216                 // an F32 given by its bit pattern (1.0)
ivm:graft[:constants:newline]      // a reference to the global net `:constants:newline`
ivm:branch[:char, :eof]            // a branch value naming the nets for true and false
vi:ext#2[root:io:print_char]       // Vine-system extrinsic call: 2 inputs, extrinsic `root:io:print_char`
:root::data::List::fork::fork#3[:root::util::duplicate]   // a compiled Vine function stage, specialized to an impl
```

The last form is how Vine names its output nets (path = item path, payload = stage, children = impl arguments); taken from [metaprogramming](metaprogramming.md#specialization-by-impl-arguments), not re-checked against `vine build` output (unverified).

## I.4 The IVM interaction system (`ivm:*`)

From `ivm/src/system.rs` and `ivm/src/program.rs`; these are the only agents the IVM loader accepts (`unknown node` panic otherwise):

```iv
ivm:x(a b)                        // binary combinator, label 0: pairs, functions, tuples, references
ivm:y(a b)                        // binary combinator, label 1: the duplicator
ivm:eraser                        // nilary eraser
ivm:error                         // nilary eraser that also flags a run-time error
ivm:graft[net]                    // nilary reference to a global net, expanded on demand
ivm:n32#N   ivm:f32#BITS   ivm:nil   // extrinsic values
ivm:branch[t, f]                  // a branch extrinsic value selecting net t or f
ivm:ext:merge[fn](a b)            // extrinsic function: two inputs merged into one output
ivm:ext:merge:swap[fn](a b)       // same with the inputs swapped
ivm:ext:split[fn](a b)            // extrinsic function: one input split into two outputs
```

```iv
// ivm/examples/cat.iv (real): echo stdin to stdout
iv:main {
  ^ = ivm:x(io0 io2)
  io0 = ivm:ext:split[root:io:read_char](ivm:y(char0 char1) io1)
  char0 = ivm:ext:merge[vi:n32:eq](ivm:n32#0xffffffff is_eof)
  is_eof = ivm:ext:merge[ivm:branch](ivm:branch[:char, :eof] ivm:x(char1 ivm:x(io1 io2)))
}

:eof {
  ^ = ivm:x(ivm:eraser ivm:x(ivm:ext:split[root:io:flush](io ivm:eraser) io))
}

:char {
  ^ = ivm:x(char ivm:x(io0 io2))
  io0 = ivm:ext:merge[root:io:print_char](char io1)
  ivm:graft[iv:main] = ivm:x(io1 io2)        // loop: re-enter main
}
```

Extrinsic function names registered by the host include `root:io:{print_char, print_byte, flush, read_char, read_byte, args}`, `root:io:file:{open, create, close, read_byte, read_char, write_byte, write_char}`, `root:io:error:{code, drop}`, `ivm:{pair, unpair, branch}`, `ivm:list:{new, push, pop, len, drop}`, and arithmetic/comparison families `vi:n32:*`, `vi:i32:*`, `vi:f32:*`, `vi:f64:*`, `vi:bool:*` (from `root/` and `vine/src`; the host's full table was not enumerated).

## I.5 The Vine interaction system (`vi:*`)

What `vine` emits before translation, and what `$ivy { .. }` blocks in Vine source use. Names from the `Guide` in `vine/src/compiler.rs`:

```iv
vi:fn(..)  vi:tuple(..)  vi:ref(..)  vi:interface(..)   // all lower to ivm:x
vi:dup(a b)                                              // lowers to ivm:y
vi:eraser   vi:error                                     // lower to ivm:eraser / ivm:error
vi:enum  vi:enum:variant  vi:enum:match                  // enum construction and matching
vi:bool:if[..]                                           // branch carrying both branch nets
vi:ext#N[extrinsic](inputs.. outputs..)                  // variadic extrinsic call (translated to merge/split)
vi:graft[..]  vi:closure  vi:closure:fork  vi:closure:drop
vi:synthetic:*                                           // compiler-synthesized bodies (reflection, names, frames)
iv:main   iv:black_box                                   // entry net; optimization barrier
```

```vi
// Vine source using Vine-system Ivy (root/util.vi, root/IO/IO.vi; real)
$ivy { ${value} = vi:dup(${~value} ^) }
$ivy { ^ = vi:eraser }
safe $ivy { ${io} = vi:ext#1[root:io:read_char](^ ${~io}) }
safe $ivy { ^ = iv:black_box(${value}) }
```

The arity and exact rules of each `vi:*` agent are not documented; the list is names only (unverified beyond their lowering in `vine/src/backend.rs`).

## I.6 Pre-Hedera Ivy (removed)

The docs still show the old syntax, which the current parser rejects: net names began with `::`, the **root tree came first** (no `^ =`), `_` was the eraser, `@name` an extrinsic function, bare numbers were values, and combinator labels were bare identifiers.

```iv
// docs/ivy_ivm/ivy.typ (real, out of date)
::main {
  fn(io _)
  io = @io_print_char(::char::i @io_print_char(::char::v _))
}
::char::i { 105 }
::char::v { 118 }
```

The same in current syntax (sketch): `iv:main { ^ = ivm:x(io ivm:eraser) io = ivm:ext:merge[root:io:print_char](ivm:graft[:char:i] ..) }`. Pre-Hedera labels were unbounded (`fn`, `dup`, …); the current IVM encodes only `ivm:x` (label 0) and `ivm:y` (label 1).

---

## Sources

- Vine docs (Typst sources at `main`, the same text as https://vine.dev/docs/): [usual](https://vine.dev/docs/features/usual), [variables](https://vine.dev/docs/features/variables), [modules](https://vine.dev/docs/features/modules), [root](https://vine.dev/docs/features/root), [blocks](https://vine.dev/docs/features/control-flow/blocks), [conditionals](https://vine.dev/docs/features/control-flow/conditionals), [loops](https://vine.dev/docs/features/control-flow/loops), [primitives](https://vine.dev/docs/features/types/primitives), [standard](https://vine.dev/docs/features/types/standard), [composite](https://vine.dev/docs/features/types/composite), [structs](https://vine.dev/docs/features/types/structs), [enums](https://vine.dev/docs/features/types/enums), [patterns](https://vine.dev/docs/features/patterns), [conditions](https://vine.dev/docs/features/conditions), [methods](https://vine.dev/docs/features/methods), [traits/intro](https://vine.dev/docs/features/traits/intro) (re-fetched 2026-12-20), [traits/standard](https://vine.dev/docs/features/traits/standard), [fork-drop](https://vine.dev/docs/features/traits/fork-drop), [io](https://vine.dev/docs/features/io), [values-spaces-places](https://vine.dev/docs/features/values-spaces-places), [references](https://vine.dev/docs/features/references), [inverse](https://vine.dev/docs/features/inverse), [hello-world](https://vine.dev/docs/starting/hello-world), [debug](https://vine.dev/docs/tooling/debug), [ivy](https://vine.dev/docs/ivy-ivm/ivy), [extrinsics](https://vine.dev/docs/ivy-ivm/extrinsics)
- Repository https://github.com/VineLang/vine at `cf0c325` (latest commit, checked 2026-12-20 via the GitHub API):
  - Vine front end: `vine/src/components/{lexer,parser,loader,charter}.rs`, `vine/src/structures/ast.rs`, `vine/src/features/*.rs` (every `impl Parser` block; `string.rs` escapes; `hole.rs`, `assert.rs`, `block.rs`, `try_.rs` resolution), `util/src/{lexer,parser}.rs` (comments, number radixes, delimited lists), `cli/src/vine_cli.rs` (subcommands)
  - Standard library: `root/{root,prelude,util,derive,Ext}.vi`, `root/ops/*.vi`, `root/logical/{Option,Result,Nullable}.vi`, `root/numeric/{Int,N32,N64}.vi`, `root/numeric/Float/parse.vi`, `root/data/{List,Map,Array,Heap}.vi`, `root/IO/{IO,File}.vi`, `root/codec/Json.vi`, `root/debug/debug.vi`, `root/unicode/{Char,String}.vi`
  - Examples and tests: `vine/examples/{fib,sub_min,fizzbuzz,guessing_game,stream_primes,primeness}.vi`; `tests/programs/{json,par,lambda,named_impls,find_primes,when_break_continue,sort}.vi`; `tests/fail/{is_not,weird_generics,other_dual,inflexible,loader/*}.vi`; `tests/misc/basic_test.vi`; `tests/snaps/fmt/{objects,uses,match}.fmt.vi`; `tests/snaps/repl/index.repl.vi`
  - Ivy and IVM: `ivy/src/text/{lexer,parser,ast}.rs`, `ivy/src/name.rs`, `ivm/src/{system,program}.rs`, `ivm/examples/{hi,cat}.iv`, `vine/src/compiler.rs` (`Guide`), `vine/src/backend.rs`
  - Issue [#544 Hedera](https://github.com/VineLang/vine/issues/544)
- Sibling pages: [surface](surface.md), [type-system](type-system.md), [metaprogramming](metaprogramming.md), [memory](memory.md), [runtime](runtime.md), [effects](effects.md), [tooling](tooling.md), [assessment](assessment.md)
