# Rust: syntax

Describes stable Rust **1.100.1** (2026-11-27) with **edition 2024**; nightly-only forms are marked "nightly" and named by their feature gate.
Checked against [The Rust Reference](https://doc.rust-lang.org/reference/) (its grammar fragments are quoted below) and [RELEASES.md](https://github.com/rust-lang/rust/blob/master/RELEASES.md) for the version each form needs. The Reference is informative; the adopted normative-style document is the [Ferrocene Language Specification](https://rust-lang.github.io/fls/).

Labels: **(real)** copied from the Reference, the Book or the std docs; **(sketch)** composed for this page from documented forms, not compiled. Back to [overview](overview.md).

## 1. Lexical structure

### Comments **(sketch)**

```rust
// line comment
/* block comment /* block comments nest */ still a comment */

/// Outer doc comment: documents the item that follows (Markdown; rendered by rustdoc).
/** Outer block doc comment. */
fn documented() {}

//! Inner doc comment: documents the enclosing module or crate (top of lib.rs/main.rs).
/*! Inner block doc comment. */

// Doc comments are sugar for attributes:
#[doc = "Same as a /// line."]
fn also_documented() {}
```

Code blocks inside doc comments are compiled and run as **doctests** (see §15).

### Identifiers and naming **(sketch)**

```rust
let café = 1;            // identifiers are Unicode XID_Start XID_Continue*, NFC-normalized
let _unused = 2;         // leading `_` silences the unused-variable lint
let _ = compute();       // `_` alone is not a binding: the value is dropped immediately
let r#match = 3;         // raw identifier: use a keyword as a name (not for crate/self/super/Self)
let r#gen = 4;           // needed in edition 2024, where `gen` is reserved

// Conventions (enforced as warnings by the non_snake_case / non_camel_case_types /
// non_upper_case_globals lints):
mod snake_case_module {}
fn snake_case_function() {}
struct UpperCamelCase;   // types, traits, enum variants
const SCREAMING_SNAKE: u32 = 1;   // consts and statics
fn f<'a, T>(x: &'a T) {}          // lifetimes: short lowercase; type parameters: single capital
```

### Layout

Rust is free-form: whitespace and newlines are insignificant except to separate tokens. Statements end with `;`. A block `{ ... }` is an expression whose value is its final expression **without** a trailing `;`; with the `;` the block evaluates to `()`. Items that end in a `}` (fn, struct with braces, impl, mod) take no `;`; items that do not (`struct S;`, `struct P(i32);`, `use`, `const`, `static`, `type`) need one. **(sketch)**

```rust
fn two() -> i32 {
    let x = 1;     // statement
    x + 1          // tail expression: the block's value
}
fn unit() { 1 + 1; }   // `;` makes it a statement; the block is `()`
```

A file may start with a shebang line `#!/usr/bin/env ...` (not followed by `[`, which would be an inner attribute).

### Keywords **(real, [Reference: Keywords](https://doc.rust-lang.org/reference/keywords.html))**

```text
Strict (reserved everywhere):
_        as       async    await    break    const    continue
crate    dyn      else     enum     extern   false    fn
for      if       impl     in       let      loop     match
mod      move     mut      pub      ref      return   self
Self     static   struct   super    trait    true     type
unsafe   use      where    while

Reserved for future use (also cannot be identifiers):
abstract   become   box       do        final     gen      macro
override   priv     try       typeof    unsized   virtual  yield

Weak (keywords only in specific positions):
'static   macro_rules   raw   safe   union
```

Edition notes: `async`, `await`, `dyn` became strict in 2018; `try` was reserved in 2018; `gen` was reserved in 2024. `raw` is a keyword only in `&raw const`/`&raw mut`; `safe` only on items in an `unsafe extern` block; `union` only at the start of a union declaration.

### Punctuation **(real, Reference: Tokens)**

```text
...  ..=  <<=  >>=
!=  %=  &&  &=  *=  +=  -=  ->  ..  /=  ::  <-  <<  <=  ==  =>  >=  >>  ^=  |=  ||
!  #  $  %  &  (  )  *  +  ,  -  .  /  :  ;  <  =  >  ?  @  [  ]  ^  {  |  }  ~
```

`<-` and `~` are tokens with no current use. Since edition 2021, an identifier immediately followed by `"`, `'` or `#` is a reserved prefix (except the literal prefixes `b`, `c`, `r`, `br`, `cr`), so `k"x"` is a lexer error; since edition 2024, `#"..."#` and `##` are reserved as well.

## 2. Literals

### Integers **(sketch, forms from Reference: Tokens)**

```rust
98_222          // decimal; `_` is a separator anywhere after the first digit
0xff            // hexadecimal
0o77            // octal
0b1111_0000     // binary
123i32          // suffix fixes the type: i8 i16 i32 i64 i128 isize u8 u16 u32 u64 u128 usize
0xff_u8         // suffix after a separator
b'A'            // byte literal: a u8 (65)
-1i8            // two tokens: unary minus applied to 1i8
```

Without a suffix the type is inferred, defaulting to `i32`. `0x01_f32` is an integer (hex digits), not a float.

### Floats **(sketch)**

```rust
1.0      2.5e10     12E+99_f64     0.1f32     2.     // `2.` is a float; `2.f64` would be a method call
1e3      // float (has an exponent)
5f32     // integer token accepted as an f32 literal
```

Floats are decimal only; default type `f64`. `f16` and `f128` types and suffixes are nightly.

### Characters and strings **(sketch, forms and escapes from Reference: Tokens)**

```rust
'a'   '\n'   '\''   '\\'   '\x7F'   '\u{1F980}'      // char: one Unicode scalar value (4 bytes)
"text with \"quotes\", \t tab, \0 nul, \u{e9}"       // &'static str, UTF-8
"multi-line strings
keep their newlines"
"line continuation: a backslash before the newline \
 skips the newline and leading whitespace"
r"raw: \n is two characters"                          // raw string: no escapes
r#"raw with "quotes" inside"#                         // up to 255 `#` on each side
r##"contains "# safely"##
b"bytes"         // &'static [u8; 5]; ASCII and \x escapes only
br"raw bytes"    // raw byte string
c"hello"         // &'static CStr, NUL-terminated (1.77, edition 2021+); no interior NUL
cr"raw C string" // raw C string
b'\xff'          // byte
```

Escapes: `\n \r \t \\ \0 \' \"`, `\x41` (char/str: up to `\x7F`; bytes: any), `\u{...}` (1–6 hex digits, not in byte literals).

There is no string interpolation in literals; formatting is done by macros, which capture identifiers in braces (1.58) **(sketch)**:

```rust
let name = "Ferris"; let width = 8; let pi = 3.14159;
format!("{name}");          // "Ferris": inline capture
format!("{} {}", 1, 2);     // positional
format!("{0} {0}", "x");    // explicit index
format!("{n}", n = 5);      // named argument
format!("{:?}", vec![1]);   // Debug;  {:#?} pretty Debug
format!("{pi:.2}");         // precision: "3.14"
format!("{:>8}|{:<8}|{:^8}", "r", "l", "c");   // alignment in a width
format!("{:08.3}", pi);     // zero-pad width 8, precision 3
format!("{:+}", 5);         // sign
format!("{:x} {:#x} {:X} {:o} {:b} {:e}", 255, 255, 255, 8, 5, 1234.5);
format!("{:width$}", "w");  // width from a variable; {:.*} takes precision from an argument
format!("{{literal braces}}");
```

### Booleans, unit, null

```rust
true   false     // bool
()               // the unit value and type: "no meaningful value"
None             // there is no null; absence is Option::None
```

### Compound values **(sketch)**

```rust
let tup = (1, "two", 3.0);       // tuple
let single = (5,);               // one-element tuple needs a trailing comma; (5) is just 5
let arr = [1, 2, 3];             // array [i32; 3]
let zeros = [0u8; 1024];         // repeat expression: [value; length], length is a const
let slice: &[i32] = &arr[1..];   // slice of an array
let v = vec![1, 2, 3];           // Vec via macro (no built-in list literal)
let p = Point { x: 1.0, y: 2.0 };          // struct expression
let p2 = Point { x: 5.0, ..p };            // struct update: remaining fields from `p`
let q = Point { x, y };                    // field init shorthand
let w = Wrapper(3);                        // tuple struct
let m = std::collections::HashMap::from([("a", 1), ("b", 2)]);  // no map/set literals
let s = std::collections::HashSet::from([1, 2, 3]);
```

### Ranges **(sketch)**

```rust
0..10      // Range: 0 to 9
0..=10     // RangeInclusive: 0 to 10
5..        // RangeFrom
..5        // RangeTo
..=5       // RangeToInclusive
..         // RangeFull (e.g. &v[..])
'a'..='z'  // any ordered type
```

### Other

No regex, duration, symbol or atom literals: these are library types (`regex::Regex::new(r"\d+")`, `Duration::from_secs(5)`). There are no user-defined literal suffixes for values (a macro may accept any suffix as a token).

## 3. Bindings and declarations

**(sketch)**

```rust
let x = 5;                    // immutable binding; type inferred
let y: u64 = 5;               // annotated
let mut count = 0;            // mutable binding
count += 1;
let z;                        // declared, initialized later (must be assigned before use, once)
z = compute();

let x = x * 2;                // shadowing: a new binding with the same name (may change type)
let spaces = "   ";
let spaces = spaces.len();

let (a, b) = (1, 2);                          // destructuring a tuple
let Point { x: px, y: py } = point;           // struct, renaming fields
let Point { x, .. } = point;                  // ignore the rest
let [first, .., last] = [1, 2, 3, 4];         // array
let &(c, d) = &(3, 4);                        // through a reference

let Some(v) = maybe else { return; };         // let-else (1.65): refutable pattern, `else` must diverge

(a, b) = (b, a);                              // destructuring assignment (1.59)
[x0, _] = [10, 20];
Point { x: px, .. } = point;

const MAX: u32 = 1_000;                       // compile-time constant, inlined at each use
static GREETING: &str = "hi";                 // one address for the whole program, 'static
static mut COUNTER: u32 = 0;                  // mutable static: every access is `unsafe`;
                                              // edition 2024 denies taking `&`/`&mut` to it
const _: () = assert!(MAX > 10);              // unnamed const: a compile-time check
```

Scoping is lexical by block. A `const`/`static`/`fn` item inside a function body is visible throughout that block (items are not ordered), while `let` bindings are visible only after their statement. Locals are dropped in reverse declaration order at the end of their scope.

## 4. Functions

### Definitions **(sketch)**

```rust
fn add(a: i32, b: i32) -> i32 { a + b }       // tail expression returns
fn early(x: i32) -> i32 { if x < 0 { return 0; } x }
fn nothing() {}                               // returns ()
fn never() -> ! { panic!("diverges") }         // `!`: never returns (nameable everywhere since 1.100)

fn swap((a, b): (i32, i32)) -> (i32, i32) { (b, a) }   // irrefutable patterns as parameters
fn ignore(_: i32) {}
fn mutable_param(mut v: Vec<i32>) -> Vec<i32> { v.push(1); v }

fn largest<T: PartialOrd + Copy>(xs: &[T]) -> T { xs[0] }      // generic with bounds
fn show<T>(x: T) -> String where T: std::fmt::Display { format!("{x}") }   // where clause
fn print_it(x: impl std::fmt::Display) {}                    // argument-position impl Trait
fn evens() -> impl Iterator<Item = u32> { (0..).step_by(2) }  // return-position impl Trait
fn first<'a>(xs: &'a [u8]) -> &'a u8 { &xs[0] }               // explicit lifetime
fn array_len<const N: usize>(_: [u8; N]) -> usize { N }       // const generic parameter

// Qualifiers, in this order: const? async? (unsafe | safe)? (extern "ABI")? fn
const fn square(x: u32) -> u32 { x * x }          // callable at compile time
async fn fetch() -> u32 { 1 }                     // returns impl Future<Output = u32>
unsafe fn read_raw(p: *const u8) -> u8 { unsafe { *p } }   // caller must uphold a contract
extern "C" fn callback(x: i32) -> i32 { x }       // C calling convention
pub(crate) const unsafe fn both() {}
```

There are no default arguments, named arguments, overloading, or variadic Rust functions (variadics exist only for C, §16). Idioms: builders, `Option` parameters, `Default` + struct update, traits for overloading, macros for variadics.

### Methods and receivers **(sketch)**

```rust
impl Counter {
    pub fn new() -> Self { Counter { n: 0 } }      // associated function (no self): Counter::new()
    fn get(&self) -> u32 { self.n }                // &self   = self: &Self
    fn bump(&mut self) { self.n += 1 }             // &mut self = self: &mut Self
    fn into_inner(self) -> u32 { self.n }          // self    = by value (consumes)
    fn boxed(self: Box<Self>) {}                   // also Rc<Self>, Arc<Self>, Pin<&mut Self>
    fn reborrow<'a>(&'a mut self) -> &'a mut u32 { &mut self.n }
}

let mut c = Counter::new();
c.bump();                     // method call: auto-references to &mut c
Counter::bump(&mut c);        // the same call, fully qualified
<Counter as Clone>::clone(&c);   // fully qualified trait method (needs Counter: Clone)
```

### Calls and the turbofish **(sketch)**

```rust
let n = "42".parse::<i32>();             // ::<> supplies generic arguments in expressions
let v = Vec::<u8>::with_capacity(10);
let w: Vec<_> = (0..3).collect();         // `_` asks inference to fill a type
let a: [u8; _] = [1, 2, 3];               // `_` for a const argument (1.89)
```

### Closures **(sketch)**

```rust
let add_one = |x| x + 1;                     // parameter and return types inferred
let add = |a: i32, b: i32| -> i32 { a + b }; // annotated; a body with a return type needs braces
let greet = || println!("hi");               // no parameters
let mut total = 0;
let mut acc = |x: i32| total += x;           // captures `total` by &mut: FnMut
let s = String::from("owned");
let consume = move || s.len();               // `move`: captures by value
let fut = async |x: u32| x + 1;              // async closure (1.85): AsyncFn(u32) -> u32
let fut2 = async move || { };                // async move closure

fn apply<F: Fn(i32) -> i32>(f: F) -> i32 { f(1) }        // Fn / FnMut / FnOnce bounds
fn make_adder(n: i32) -> impl Fn(i32) -> i32 { move |x| x + n }
fn boxed() -> Box<dyn Fn(i32) -> i32> { Box::new(|x| x * 2) }
let fp: fn(i32) -> i32 = |x| x + 1;          // non-capturing closures coerce to fn pointers
```

### Functions as values, operators as functions **(sketch)**

```rust
let lens: Vec<usize> = words.iter().map(|w| w.len()).collect();
let lens: Vec<usize> = words.iter().copied().map(str::len).collect(); // path to a method
let m = [3, 1, 2].into_iter().fold(0, i32::max);                         // associated fn as value
let sum = std::ops::Add::add(1, 2);                                       // operator trait method
let f: fn(&str) -> usize = str::len;
```

There is no partial application, currying or pipeline operator; method chaining plays that role. Recursion is ordinary; tail calls are not guaranteed to be optimized (`become` for explicit tail calls is nightly, `explicit_tail_calls`). Functions can be nested inside functions but cannot capture locals (closures can).

## 5. Types

### Primitive types

```rust
bool
char                                   // Unicode scalar value, 4 bytes
i8 i16 i32 i64 i128 isize              // signed; isize is pointer-sized
u8 u16 u32 u64 u128 usize              // unsigned; usize indexes collections
f32 f64                                // f16, f128: nightly
str                                    // UTF-8 text, unsized: always behind a pointer (&str)
()                                     // unit
!                                      // never (stable as a type everywhere since 1.100)
```

### Compound and pointer types **(sketch)**

```rust
(i32, &str, f64)          // tuple
[u8; 16]                  // array: length is part of the type
[u8]                      // slice: unsized, used as &[u8], &mut [u8], Box<[u8]>
&T  &mut T                // shared / exclusive reference
&'a T  &'static str       // reference with an explicit lifetime
*const T  *mut T          // raw pointers (dereference needs unsafe)
fn(i32) -> i32            // function pointer
unsafe extern "C" fn(*const u8) -> i32
for<'a> fn(&'a str) -> &'a str     // higher-ranked function pointer
dyn Trait                 // trait object, unsized: &dyn Trait, Box<dyn Trait + Send + 'static>
impl Trait                // opaque type (argument or return position)
_                         // inferred type in expressions and let annotations
Self                      // the implementing type inside trait/impl blocks
<T as Trait>::Assoc       // qualified path to an associated type
T::Item                   // shorthand when unambiguous
```

### Aliases and newtypes **(sketch)**

```rust
type Map = std::collections::HashMap<String, Vec<u32>>;    // alias: same type, new name
type Res<T> = Result<T, std::io::Error>;                  // generic alias

struct Meters(f64);                                       // newtype: distinct nominal type
#[repr(transparent)] struct UserId(u64);                  // guaranteed same layout as u64
```

### Generics, bounds and where clauses **(sketch)**

```rust
struct Wrapper<T> { inner: T }
struct Pair<'a, T: ?Sized, const N: usize = 4> { a: &'a T, len: [u8; N] }  // lifetime, type, const; defaults

fn f<T: Clone + Send + 'static>(x: T) {}          // multiple bounds with +; lifetime bound 'static
fn g<T>(x: T) where T: Iterator<Item = u8> {}     // associated type equality
fn h<I: Iterator<Item: std::fmt::Display>>(i: I) {}   // associated type bounds (1.79)
fn k<T: ?Sized>(x: &T) {}                          // opt out of the implicit Sized bound
fn l<'a, 'b: 'a>(x: &'a str, y: &'b str) {}       // 'b outlives 'a
fn m<F>(f: F) where F: for<'a> Fn(&'a str) -> &'a str {}   // higher-ranked trait bound
fn n() -> impl Iterator<Item = u8> + use<> { std::iter::empty() }  // precise capturing (1.82)
fn o<T: Default>() -> T { T::default() }
```

Kinds are not written: a generic parameter is a lifetime (`'a`), a type (`T`) or a const (`const N: usize`, of an integer type, `bool` or `char` on stable). There are no higher-kinded parameters, no type-level functions beyond associated types, no union, intersection or literal types. Trait bounds use `+` as conjunction; `?Sized` is the only "maybe" bound on stable.

### Function-like trait sugar **(sketch)**

```rust
Fn(i32) -> i32          // sugar for Fn<(i32,), Output = i32>
FnMut(&str)
FnOnce() -> String
AsyncFn(u8) -> u8       // async closure traits (1.85)
```

## 6. Data type declarations

### Structs **(sketch)**

```rust
struct Point { x: f64, y: f64 }            // named fields
pub struct Config { pub name: String, retries: u32 }   // per-field visibility
struct Rgb(u8, u8, u8);                    // tuple struct; fields .0 .1 .2
struct Marker;                             // unit struct (zero-sized)
struct Holder<'a> { text: &'a str }        // struct holding a borrow is lifetime-generic
struct Node<T> { value: T, next: Option<Box<Node<T>>> }   // recursion needs indirection

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Default)]
struct Id(u32);

#[non_exhaustive]                          // other crates cannot construct it or match exhaustively
pub struct Options { pub verbose: bool }
```

Field default values in the declaration (`struct S { x: i32 = 0 }`) are nightly (`default_field_values`).

### Enums **(sketch)**

```rust
enum Shape {
    Circle { center: Point, r: f64 },      // struct-like variant
    Rect(Point, Point),                    // tuple-like variant
    Empty,                                 // unit variant
}

#[repr(u8)]
enum Level { Low = 1, Mid = 5, High }      // explicit discriminants; High = 6
let n = Level::Mid as u8;                  // cast a fieldless enum to its discriminant

enum Option<T> { None, Some(T) }           // std's definitions (simplified)
enum Result<T, E> { Ok(T), Err(E) }
enum Never {}                              // empty enum: uninhabited

use Shape::*;                              // bring variants into scope
```

There are no GADTs or inductive families; a variant's fields may mention the enum's parameters only.

### Unions **(sketch)**

```rust
#[repr(C)]
union IntOrFloat { i: u32, f: f32 }        // untagged; reading a field is unsafe
let u = IntOrFloat { i: 1 };
let f = unsafe { u.f };
```

### Traits **(sketch)**

```rust
pub trait Shape: std::fmt::Debug {               // supertrait
    const SIDES: u32;                            // associated constant
    type Unit;                                   // associated type
    type Iter<'a>: Iterator<Item = &'a f64> where Self: 'a;   // generic associated type (1.65)

    fn area(&self) -> f64;                       // required method
    fn describe(&self) -> String {               // provided (default) method
        format!("{} sides", Self::SIDES)
    }
    fn new_unit() -> Self where Self: Sized;     // associated function; excluded from dyn
    fn points<'a>(&'a self) -> Self::Iter<'a>;
    async fn refresh(&mut self) {}               // async fn in traits (1.75)
    fn ids(&self) -> impl Iterator<Item = u32>;  // return-position impl Trait in traits (1.75)
}

pub unsafe trait Zeroable {}                    // implementing it needs `unsafe impl`
trait Marker {}                                 // marker trait: no items
```

Not on stable: trait aliases (`trait_alias`), negative impls `impl !Send for T` (std only), `auto trait` declarations, specialization (`default fn`), `const trait`.

### Implementations **(sketch)**

```rust
impl Point {                                     // inherent impl: methods and associated items
    pub const ORIGIN: Point = Point { x: 0.0, y: 0.0 };
    pub fn dist(&self, o: &Point) -> f64 { ((self.x - o.x).powi(2) + (self.y - o.y).powi(2)).sqrt() }
}

impl std::fmt::Display for Point {               // trait impl
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "({}, {})", self.x, self.y)
    }
}

impl<T: std::fmt::Debug> Show for Vec<T> {}     // generic impl
impl<T> From<T> for Wrapper<T> { fn from(t: T) -> Self { Wrapper { inner: t } } }
impl<T: Display> Render for T {}                // blanket impl over all T
unsafe impl Send for MyPtr {}                   // asserting an unsafe/auto trait
impl Trait for dyn OtherTrait {}                // impl on a trait-object type
```

The orphan rule: a trait impl must have its trait or its type (roughly) defined in the current crate.

### Deriving **(sketch)**

```rust
#[derive(Debug, Clone, PartialEq)]               // built-in derives:
struct S;                                        // Clone Copy Debug Default Eq Hash Ord PartialEq PartialOrd
#[derive(serde::Serialize)]                      // third-party derive (procedural macro)
#[serde(rename_all = "camelCase")]               // its helper attribute
struct T { user_id: u32 }

#[derive(Default)]
enum Mode { #[default] Fast, Slow }              // #[default] variant for derive(Default)
```

### Modules as namespaces

Modules (§13) group items; they are not values or types. There is no object or class syntax: data is structs/enums, behaviour is `impl` blocks and traits, and dynamic dispatch is `dyn Trait`.

## 7. Patterns

**(real, [Reference: Patterns](https://doc.rust-lang.org/reference/patterns.html), grammar)**

```text
Pattern → |? PatternNoTopAlt ( | PatternNoTopAlt )*
PatternWithoutModernRange →
      LiteralPattern | IdentifierPattern | WildcardPattern | RestPattern
    | ReferencePattern | StructPattern | TupleStructPattern | TuplePattern
    | GroupedPattern | SlicePattern | PathPattern | MacroInvocation
IdentifierPattern → ref? mut? IDENTIFIER ( @ PatternNoTopAlt )?
```

Every form **(sketch)**:

```rust
match value {
    0 => {}                               // literal (integers, chars, strings, bools, floats except NaN)
    -1 => {}                              // negative literal
    "text" => {}                          // &str literal
    x => {}                               // identifier: binds anything
    _ => {}                               // wildcard: matches, does not bind
}

match pair { (0, y) => {}, (x, _) => {} }                       // tuple
match p { Point { x: 0, y } => {}, Point { x, .. } => {} }     // struct, field shorthand, rest
match s { Shape::Rect(a, _) => {}, Shape::Circle { r, .. } => {}, Shape::Empty => {} }  // enum variants
match opt { Some(Some(n)) => {}, Some(None) | None => {} }     // nested; or-pattern
match n { 1 | 2 | 3 => {}, _ => {} }                           // or-patterns nest: Some(1 | 2)
match n {
    0..10 => {},                          // exclusive range (1.80)
    10..=99 => {},                        // inclusive range
    100.. => {},                          // half-open from
    ..0 => {},                            // half-open to; ..=b also allowed
}
match c { 'a'..='z' | 'A'..='Z' => {}, _ => {} }
match n { e @ 1..=5 => println!("{e}"), _ => {} }             // binding with @
match msg { Message::Move { x: px @ 0..=9, .. } => {}, _ => {} }
match slice {
    [] => {},                             // slice patterns
    [one] => {},
    [first, .., last] => {},              // rest `..`
    [head, tail @ ..] => {},              // bind the rest as a subslice
}
match &opt { Some(v) => {}, None => {} }  // default binding mode: `v` is a reference
match &pair { &(a, b) => {} }             // reference pattern (& or &mut)
match value { ref r => {}, }              // bind by reference
match value { ref mut r => {}, }
match value { mut m => {}, }              // bind a mutable copy/move
match opt { Some(x) if x > 5 => {}, _ => {} }          // match guard
match opt { Some(x) if let Ok(n) = x.parse::<i32>() => {}, _ => {} }  // if-let guard (1.95)
match color { Color::RED => {}, _ => {} }               // path to a const
match (x) { (inner) => {} }                              // grouped pattern
```

Rules worth knowing:

```rust
let [mut x] = &[()];      // edition 2024: error — `mut`, `ref`, `ref mut` and `&` patterns
let [ref y] = &[()];      // are only allowed while the default binding mode is "move"
match v { x @ (A(..) | B(..)) => {} _ => {} }   // or-patterns bind loosest; group them under @
match &x { &(0..=5) => {} _ => {} }   // a range under & needs parentheses
// `a...b` range patterns are an error from edition 2021 on; use `..=`.
```

Patterns appear in `let`, `let ... else`, `if let`, `while let`, `match` arms, `for` loops, function and closure parameters, and destructuring assignment. `let`/parameter patterns must be **irrefutable** (always match). Not on stable: `box` patterns, deref patterns, guard patterns inside or-patterns, inline `const { }` patterns.

## 8. Expressions and control flow

Everything with a block is an expression. **(real, Reference: Expressions grammar)**

```text
ExpressionWithBlock → BlockExpression | ConstBlockExpression | UnsafeBlockExpression
                    | LoopExpression | IfExpression | MatchExpression
```

### Conditionals **(sketch)**

```rust
let sign = if n < 0 { -1 } else if n == 0 { 0 } else { 1 };   // if is an expression; no ternary
if let Some(x) = maybe { use_it(x) } else { fallback() }
if let Some(x) = maybe && x > 3 && let Ok(y) = parse(x) { }    // let chains (1.88, edition 2024)
let ok = matches!(c, 'a'..='z' | '0'..='9');                   // macro: pattern test as bool
```

### match **(sketch)**

```rust
let text = match code {
    200 => "ok",
    301 | 302 => "redirect",
    400..=499 => "client error",
    c if c >= 500 => "server error",
    _ => "other",
};                                         // arms are expressions; `,` optional after a block arm
match command {
    Cmd::Quit => return,
    Cmd::Move { x, y } => { go(x, y); }
}
```

### Loops **(sketch)**

```rust
loop { if done() { break; } }                 // infinite loop
let found = loop { if let Some(v) = next() { break v; } };   // `break value` from loop
while n > 0 { n -= 1; }
while let Some(top) = stack.pop() { visit(top); }
for i in 0..10 { }                            // over any IntoIterator
for (i, item) in items.iter().enumerate() { }
for x in &v {}  for x in &mut v {}  for x in v {}   // borrow, borrow mutably, consume
'outer: for row in grid {
    for cell in row {
        if cell == 0 { continue 'outer; }     // labelled continue
        if cell < 0 { break 'outer; }         // labelled break
    }
}
let r = 'block: {                             // labelled block (1.65)
    if a { break 'block 1; }
    2
};
```

`while` and `for` evaluate to `()`; only `loop` and labelled blocks can `break` with a value.

### Blocks and special blocks **(sketch)**

```rust
let y = { let t = f(); t * 2 };      // block expression
let v = unsafe { *ptr };             // unsafe block
let n = const { 1 << 10 };           // inline const block, evaluated at compile time (1.79)
let fut = async { fetch().await };   // async block: a Future
let fut = async move { owned };      // async block capturing by value
```

### Early exit and propagation **(sketch)**

```rust
return x;          // from the function (or closure)
break; continue;   // loops and labelled blocks
let v = may_fail()?;   // propagate Err/None (§10)
```

There are no list comprehensions, `do`-notation or `with` blocks: iterator adaptors (`map`, `filter`, `flat_map`, `collect`) and `?` cover those roles. Not on stable: `try { }` blocks (`try_blocks`), `gen { }` blocks (`gen_blocks`), `do yeet` (`yeet_expr`).

## 9. Operators

### Precedence and associativity **(real, [Reference: Expressions](https://doc.rust-lang.org/reference/expressions.html), strongest first)**

| Operator / expression | Associativity |
| --- | --- |
| Paths | |
| Method calls | |
| Field expressions | left to right |
| Function calls, array indexing | |
| `?` | |
| Unary `-` `!` `*` borrow (`&`, `&mut`, `&raw const`, `&raw mut`) | |
| `as` | left to right |
| `*` `/` `%` | left to right |
| `+` `-` | left to right |
| `<<` `>>` | left to right |
| `&` | left to right |
| `^` | left to right |
| `\|` | left to right |
| `==` `!=` `<` `>` `<=` `>=` | require parentheses (`a < b < c` is an error) |
| `&&` | left to right |
| `\|\|` | left to right |
| `..` `..=` | require parentheses |
| `=` `+=` `-=` `*=` `/=` `%=` `&=` `\|=` `^=` `<<=` `>>=` | right to left |
| `return` `break` closures | |

### Every operator **(sketch)**

```rust
-x   !b   !bits            // negation; logical NOT on bool, bitwise NOT on integers (no `~`)
*r                         // dereference
&x   &mut x                // borrow
&raw const x   &raw mut x  // raw pointer without an intermediate reference (1.82)
a + b  a - b  a * b  a / b  a % b      // arithmetic; overflow panics in debug, wraps in release
a & b  a | b  a ^ b  a << n  a >> n    // bitwise; `>>` is arithmetic on signed types
a == b  a != b  a < b  a > b  a <= b  a >= b
a && b  a || b             // short-circuit, bool only
x as u8   p as *const u8   e as i32    // primitive casts (truncating, lossy); no other implicit conversion
x = y;  x += 1;  x <<= 2;  // assignment and compound assignment evaluate to ()
v?                          // error propagation
a..b  a..=b                 // ranges
t.0   s.field   s.method() // tuple index, field, method call
f(x)  arr[i]                // call, index
```

There is no `++`/`--`, no `?:` ternary, no `**` power (`x.pow(2)`, `x.powi(2)`), no `??` (`opt.unwrap_or(d)`), no `?.` (`opt.map(...)`, `?`).

### Overloading through traits **(sketch)**

```rust
use std::ops::{Add, Index};

#[derive(Clone, Copy)]
struct V2 { x: f64, y: f64 }

impl Add for V2 {                       // a + b  →  Add::add(a, b)
    type Output = V2;
    fn add(self, o: V2) -> V2 { V2 { x: self.x + o.x, y: self.y + o.y } }
}
```

| Syntax | Trait (in `std::ops` unless noted) |
| --- | --- |
| `a + b` `-` `*` `/` `%` | `Add` `Sub` `Mul` `Div` `Rem` |
| `-a` `!a` | `Neg` `Not` |
| `&` `\|` `^` `<<` `>>` | `BitAnd` `BitOr` `BitXor` `Shl` `Shr` |
| `a += b` and every compound form | `AddAssign` … `ShrAssign` |
| `a[i]` / `a[i] = v` | `Index` / `IndexMut` |
| `*a`, auto-deref in method calls | `Deref` / `DerefMut` |
| `==` `!=` | `PartialEq` (`std::cmp`) |
| `<` `>` `<=` `>=` | `PartialOrd` (`std::cmp`) |
| `f(x)` | `Fn` / `FnMut` / `FnOnce` (implementable only via closures on stable) |
| `?` | `Try` / `FromResidual` (unstable to implement; works on `Result`, `Option`, `ControlFlow`, `Poll`) |
| `a..b` | constructs `Range` (not overloadable) |

`&&`, `||`, `=`, `as` and `.` are not overloadable. New operator symbols cannot be defined.

## 10. Errors

### Recoverable: `Result`, `Option`, `?` **(sketch)**

```rust
use std::{fs, io, num::ParseIntError};

fn read_port(path: &str) -> Result<u16, Box<dyn std::error::Error>> {
    let text = fs::read_to_string(path)?;          // io::Error → Box<dyn Error> via From
    let port: u16 = text.trim().parse()?;          // ParseIntError → same
    Ok(port)
}

fn first_char_upper(s: &str) -> Option<char> {
    let c = s.chars().next()?;                     // `?` on Option returns None
    Some(c.to_ascii_uppercase())
}

#[derive(Debug)]
enum AppError { Io(io::Error), Parse(ParseIntError) }
impl From<io::Error> for AppError { fn from(e: io::Error) -> Self { AppError::Io(e) } }  // enables `?`

fn main() -> Result<(), AppError> {                // main may return a Result
    let r: Result<i32, String> = Err("no".into());
    let v = r.clone().unwrap_or(0);                // also unwrap_or_else, unwrap_or_default
    let w = r.as_ref().map(|x| x + 1);             // map, map_err, and_then, ok(), ok_or(e)
    if let Err(e) = &r { eprintln!("{e}"); }
    let n = "5".parse::<i32>().expect("a number"); // panics with the message on Err
    Ok(())
}
```

### Unrecoverable: panics and assertions **(sketch)**

```rust
panic!("bad state: {}", code);      // unwinds (default) or aborts (panic = "abort" in Cargo.toml)
unreachable!("cannot happen");
todo!();                            // placeholder; panics if reached
unimplemented!();
assert!(x > 0, "x was {x}");        // always checked
assert_eq!(a, b);  assert_ne!(a, b);
debug_assert!(cheap_invariant());   // only in debug builds; also debug_assert_eq!
assert_matches!(r, Ok(1..=5));      // 1.96 (std::assert_matches)
let r = std::panic::catch_unwind(|| risky());   // stop an unwinding panic at a boundary
```

### Cleanup **(sketch)**

```rust
struct TempFile(std::path::PathBuf);
impl Drop for TempFile {                          // destructor: runs at scope end, on `?`, on unwind
    fn drop(&mut self) { let _ = std::fs::remove_file(&self.0); }
}

use std::mem::DropGuard;                         // 1.100: a value plus a closure run on drop
let mut g = DropGuard::new(&mut v, |v| v.clear());
g.push(1);                                       // DropGuard derefs to the value
DropGuard::dismiss(g);                           // cancel the cleanup
```

There is no `try`/`catch`/`finally`/`throw` (the `try` keyword is reserved; `try { }` blocks are nightly).

## 11. Effects, async and concurrency

There are no effect declarations or handlers. The built-in "effects" are `async`, `const`, `unsafe` and (nightly) `gen`.

### async / await **(sketch)**

```rust
async fn get(url: &str) -> Result<String, Error> { /* ... */ Ok(String::new()) }

async fn both() -> (String, String) {
    let a = get("/a").await.unwrap();      // `.await` is postfix
    let b = async { get("/b").await }.await.unwrap();
    (a, b)
}

trait Service { async fn call(&self, req: Request) -> Response; }   // async fn in traits (1.75)
let f = async |x: u8| x * 2;                                        // async closure (1.85)
fn takes(f: impl AsyncFn(u8) -> u8) {}

// The trait every future implements (real, std::future::Future):
pub trait Future {
    type Output;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output>;
}
```

Executors are libraries, entered with an attribute macro or a `block_on`: `#[tokio::main] async fn main()`, `tokio::spawn(async move { .. })`, `tokio::select! { a = f() => .., _ = g() => .. }`, `futures::join!(a, b)`. Cancelling a future is `drop(fut)`. `std::future::ready`, `std::pin::pin!` and `std::task` are in std.

### Threads, channels, locks **(sketch)**

```rust
use std::sync::{Arc, Mutex, RwLock, mpsc, atomic::{AtomicUsize, Ordering}};
use std::thread;

let h = thread::spawn(move || compute());      // needs F: Send + 'static
let result = h.join().unwrap();

thread::scope(|s| {                            // scoped threads may borrow locals (1.63)
    s.spawn(|| println!("{}", data.len()));
});

let (tx, rx) = mpsc::channel();                // multi-producer, single-consumer
thread::spawn(move || tx.send(42).unwrap());
let got = rx.recv().unwrap();

let shared = Arc::new(Mutex::new(Vec::new()));
shared.lock().unwrap().push(1);                // guard unlocks when dropped
let hits = AtomicUsize::new(0);
hits.fetch_add(1, Ordering::Relaxed);
static INIT: std::sync::OnceLock<String> = std::sync::OnceLock::new();
```

### Generators (nightly) **(sketch)**

```rust
#![feature(gen_blocks)]
fn evens() -> impl Iterator<Item = u32> { gen { let mut n = 0; loop { yield n; n += 2; } } }
```

Also nightly: `async gen`, `AsyncIterator`, `#![feature(async_drop)]`, return-type notation `T: Trait<method(..): Send>`.

## 12. Ownership and memory syntax

**(sketch)**

```rust
let a = String::from("x");
let b = a;                     // move (no marker: moves are the default for non-Copy types)
let c = b.clone();             // explicit deep copy
let n = 5; let m = n;          // Copy types are copied
drop(c);                       // end ownership early (std::mem::drop)

fn read(s: &String) {}         // shared borrow
fn write(s: &mut String) {}    // exclusive borrow
read(&b); write(&mut c2);

fn pick<'a>(x: &'a str, _y: &str) -> &'a str { x }    // named lifetime
fn elided(x: &str) -> &str { x }                       // elision fills in the lifetime
struct Parser<'src> { input: &'src str }
impl<'src> Parser<'src> {}
impl Parser<'_> {}                                     // '_ : anonymous lifetime
fn stat() -> &'static str { "forever" }
fn bound<T: 'static>(t: T) {}                          // T holds no non-'static borrows

let closure = move || a.len();                         // `move` transfers captures into the closure
let boxed: Box<[u8]> = vec![1, 2].into_boxed_slice();   // heap, single owner
let shared = std::rc::Rc::new(5);                       // single-thread shared ownership
let shared_mt = std::sync::Arc::new(5);                 // thread-safe shared ownership
let weak = std::rc::Rc::downgrade(&shared);             // non-owning
let cell = std::cell::RefCell::new(1);                  // borrow checking at run time
*cell.borrow_mut() += 1;

let p: *const i32 = &n;                                 // raw pointers: no lifetime, no checks
let q: *mut i32 = &raw mut m2;                          // &raw (1.82)
let val = unsafe { *p };                                // dereference needs unsafe
let pinned = std::pin::pin!(fut);                       // Pin<&mut F>: cannot move again
let md = std::mem::ManuallyDrop::new(v);                // suppress the destructor
std::mem::forget(x);                                    // safe: leaks are not UB

use std::alloc::Global;                                 // custom allocators (1.100)
let v: Vec<u8, Global> = Vec::new_in(Global);
#[global_allocator] static A: std::alloc::System = std::alloc::System;
```

`unsafe` forms **(sketch)**:

```rust
unsafe { ptr.write(1) }                       // unsafe block: discharge obligations here
unsafe fn f(p: *mut u8) { unsafe { *p = 0 } } // edition 2024 warns on unsafe ops not in a block
unsafe trait Plugin {}  unsafe impl Plugin for X {}
unsafe extern "C" { fn puts(s: *const core::ffi::c_char) -> i32; }
#[unsafe(no_mangle)] pub extern "C" fn exported() {}   // unsafe attributes (1.82; required in 2024)
```

There are no mode or quantity annotations, no linear-type markers, and no `new`/`delete`: allocation happens inside constructors (`Box::new`, `Vec::with_capacity`) and freeing is implicit at scope end.

## 13. Modules and visibility

### Files and modules **(sketch)**

```text
my_crate/
├── Cargo.toml          # package manifest (TOML)
└── src/
    ├── lib.rs          # library crate root   (or main.rs for a binary; both may exist)
    ├── net.rs          # module `net`, declared by `mod net;` in lib.rs
    ├── net/
    │   └── tcp.rs      # module `net::tcp`, declared by `mod tcp;` in net.rs
    └── util/mod.rs     # older layout for module `util`, still accepted
```

```rust
mod net;                       // load src/net.rs (or src/net/mod.rs)
mod inline { pub fn f() {} }   // inline module
#[path = "gen/out.rs"] mod generated;   // explicit file path
#[cfg(test)] mod tests;        // conditionally compiled module
```

### Paths and imports **(sketch)**

```rust
use std::collections::HashMap;
use std::io::{self, Read, Write as _};       // group; `self`; import a trait only for its methods
use std::fmt::Result as FmtResult;           // rename
use crate::net::tcp::*;                      // glob
use super::helper;                           // parent module
use self::inline::f;                         // current module
use ::serde::Serialize;                      // leading :: = an external crate
pub use crate::net::Client;                  // re-export
use Shape::{Circle, Rect};                   // enum variants
extern crate alloc;                          // needed only for sysroot crates like alloc in no_std
crate::net::connect();                       // absolute path from the crate root
```

### Visibility **(sketch)**

```rust
pub fn public() {}                 // visible wherever the parent module is
pub(crate) fn in_crate() {}        // anywhere in this crate
pub(super) fn in_parent() {}       // parent module
pub(self) fn private_again() {}    // same as no modifier
pub(in crate::net) fn scoped() {}  // a given ancestor module
fn private() {}                    // default: this module and its children
pub struct S { pub a: u8, b: u8 }  // field visibility is separate from the struct's
pub enum E { A, B }                // variants are always as visible as the enum
```

Packages, crates and features live in `Cargo.toml` **(sketch)**:

```toml
[package]
name = "infra-core"
version = "0.3.1"
edition = "2024"

[dependencies]
serde = { version = "1", features = ["derive"] }

[features]
runtime = ["dep:tokio"]
```

```rust
#[cfg(feature = "runtime")] pub mod runtime;    // feature-gated code
```

## 14. Metaprogramming syntax

### Attributes **(sketch)**

```rust
#![allow(dead_code)]                 // inner attribute: applies to the enclosing item/crate
#[derive(Debug)]                     // outer attribute: applies to the next item
#[cfg(target_os = "linux")]          // conditional compilation: all(), any(), not()
#[cfg_attr(feature = "serde", derive(serde::Serialize))]
#[inline] #[inline(always)] #[cold] #[track_caller]
#[must_use = "results must be checked"]
#[deprecated(since = "1.2.0", note = "use g")]
#[allow(lint)] #[warn(lint)] #[deny(lint)] #[forbid(lint)] #[expect(lint)]   // #[expect] 1.81
#[repr(C)] #[repr(u8)] #[repr(transparent)] #[repr(packed)] #[repr(align(64))]
#[non_exhaustive]
#[test] #[should_panic(expected = "boom")] #[ignore]
#[doc(hidden)]
#[diagnostic::on_unimplemented(message = "`{Self}` is not a handler")]   // 1.78
#[diagnostic::do_not_recommend]                                          // 1.85
#[unsafe(no_mangle)] #[unsafe(export_name = "x")] #[unsafe(link_section = ".s")]
#[target_feature(enable = "avx2")]
#[panic_handler] #[global_allocator]
#[rustfmt::skip] #[clippy::cognitive_complexity = "30"]   // tool attributes
#[macro_export] #[macro_use]
```

```rust
if cfg!(debug_assertions) { }                  // cfg as a boolean expression
std::cfg_select! {                             // pick one branch by cfg (1.95)
    unix => { fn os() -> &'static str { "unix" } }
    _ => { fn os() -> &'static str { "other" } }
}
```

### Declarative macros **(sketch)**

```rust
#[macro_export]                                   // export at the crate root
macro_rules! hashmap {
    () => { ::std::collections::HashMap::new() };
    ($($k:expr => $v:expr),+ $(,)?) => {{         // repetition: $( ... ) sep? *, +, ?
        let mut m = ::std::collections::HashMap::new();
        $( m.insert($k, $v); )+
        m
    }};
}
let m = hashmap! { "a" => 1, "b" => 2 };
let v = vec![1, 2];  let w = vec!(1, 2);  hashmap!{};   // any delimiter: (), [], {}

macro_rules! call_helper { () => { $crate::helper() }; }   // $crate: path to the defining crate
```

Fragment specifiers **(real, Reference: Macros by example)**: `block`, `expr`, `expr_2021`, `ident`, `item`, `lifetime`, `literal`, `meta`, `pat`, `pat_param`, `path`, `stmt`, `tt`, `ty`, `vis`. In edition 2024 `expr` also matches `const { }` blocks and `_`; `expr_2021` keeps the old meaning (1.83). `macro_rules!` is hygienic for local variables and labels only. Nightly: `macro` items (`decl_macro`), `attr(...)` and `derive(...)` rules in `macro_rules!` (`macro_attr`, `macro_derive`).

### Procedural macros **(real, Reference: Procedural macros)**

```rust
// in a crate with `[lib] proc-macro = true`
use proc_macro::TokenStream;

#[proc_macro]                       // function-like: make_answer!()
pub fn make_answer(_item: TokenStream) -> TokenStream {
    "fn answer() -> u32 { 42 }".parse().unwrap()
}

#[proc_macro_derive(AnswerFn)]      // #[derive(AnswerFn)]; may add `attributes(helper)`
pub fn derive_answer_fn(_item: TokenStream) -> TokenStream {
    "fn answer() -> u32 { 42 }".parse().unwrap()
}

#[proc_macro_attribute]             // #[return_as_is]
pub fn return_as_is(_attr: TokenStream, item: TokenStream) -> TokenStream {
    item
}
```

Real-world proc macros parse with `syn` and emit with `quote! { impl #name { .. } }` (`#var` interpolates, `#(...)*` repeats).

### Compile-time evaluation **(sketch)**

```rust
const fn kib(n: usize) -> usize { n * 1024 }
const BUF: [u8; kib(4)] = [0; kib(4)];
static TABLE: [u32; 4] = make_table();
fn check<const N: usize>() { const { assert!(N.is_power_of_two()) }; }   // per-instantiation check
```

### Built-in macros **(sketch)**

```rust
println!("{x}"); eprintln!(); print!(); format!(); write!(f, ".."); writeln!(f);
dbg!(expr);                           // prints file:line and the value, returns it
include_str!("a.txt"); include_bytes!("a.bin"); include!("gen.rs");
env!("CARGO_PKG_VERSION"); option_env!("X");
concat!("a", 1); stringify!(a + b); line!(); column!(); file!(); module_path!();
compile_error!("unsupported target");
matches!(x, Some(_)); assert!(..); todo!(); unreachable!();
std::mem::offset_of!(Point, y);       // nested fields 1.82
```

### Reflection

Run time: `std::any::{Any, TypeId, type_name}` (`v.downcast_ref::<String>()`). Compile-time reflection is nightly (`#![feature(type_info)]`, `const { TypeId::of::<Point>().field(0, 0).name() }`). There are no quotes/splices over typed syntax, no staging annotations, and no Zig-style `comptime` types.

`build.rs` (a program Cargo runs before compiling the crate) is the code-generation hook; it prints `cargo::rerun-if-changed=...` and the crate pulls output in with `include!(concat!(env!("OUT_DIR"), "/gen.rs"))`.

## 15. Specification and proof syntax

Stable Rust has no contracts, invariants, refinements or proof syntax. What exists **(sketch)**:

```rust
assert!(i < v.len());                       // run-time checks
debug_assert!(sorted(&v));
const _: () = assert!(std::mem::size_of::<usize>() == 8);   // compile-time assertion

/// ```
/// assert_eq!(mycrate::add_one(1), 2);
/// ```
/// ```compile_fail,E0308
/// mycrate::add_one("1");
/// ```
pub fn add_one(x: i32) -> i32 { x + 1 }     // doctests: run by `cargo test`; also should_panic, no_run, ignore

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn adds() { assert_eq!(add_one(1), 2); }
    #[test] #[should_panic] fn panics() { panic!() }
    #[test] fn fallible() -> Result<(), String> { Ok(()) }   // tests may return Result
}

/// # Safety
/// `p` must be non-null and aligned.            // convention: documented preconditions
pub unsafe fn get(p: *const u8) -> u8 { unsafe { *p } }
// SAFETY: `p` came from a live reference.       // convention on every unsafe block
```

Nightly: `#![feature(contracts)]` with `#[core::contracts::requires(x < 10)]` and `#[core::contracts::ensures(|ret| *ret > x)]` (checked at run time under `-Zcontract-checks`); unsafe fields `pub unsafe pow: u8` (`unsafe_fields`); `#[bench]` (`test` crate). External verifiers add their own syntax (Verus `requires`/`ensures` inside `verus!`, Creusot and Prusti attributes, Kani harnesses): see [verification](verification.md#5-one-function-six-verifiers).

## 16. Foreign interface

**(sketch)**

```rust
use core::ffi::{c_char, c_int, CStr};

#[link(name = "m")]                             // link a native library
unsafe extern "C" {                             // edition 2024: extern blocks must be `unsafe`
    fn cos(x: f64) -> f64;                      // unsafe to call (default)
    pub safe fn abs(x: c_int) -> c_int;         // `safe`: callable without unsafe (1.82)
    static errno: c_int;
    fn printf(fmt: *const c_char, ...) -> c_int;   // C variadic declaration
}

#[repr(C)]
pub struct Point { x: f64, y: f64 }

#[unsafe(no_mangle)]                            // export with an unmangled symbol name
pub extern "C" fn point_len(p: *const Point) -> f64 {
    let p = unsafe { &*p };
    (p.x * p.x + p.y * p.y).sqrt()
}

pub extern "C-unwind" fn may_unwind() {}         // panics may unwind across this boundary
let s: &CStr = c"hello";                         // C string literal
unsafe { printf(c"%d\n".as_ptr(), 5) };

// ABI strings: "Rust" (default), "C", "C-unwind", "system", "cdecl", "stdcall", "fastcall",
// "vectorcall", "thiscall", "efiapi", "sysv64", "win64", "aapcs", "custom" (1.100), …

// Defining a C-variadic function (1.99): (sketch, unverified exact VaList API)
pub unsafe extern "C" fn sum(n: usize, mut args: ...) -> usize {
    (0..n).map(|_| unsafe { args.arg::<usize>() }).sum()
}

// Inline assembly (1.59) and naked functions (1.88)
let x: u64;
unsafe { core::arch::asm!("mov {}, 5", out(reg) x) };
#[unsafe(naked)]
pub extern "C" fn nop() { core::arch::naked_asm!("ret") }
```

Other targets use libraries rather than syntax: `#[wasm_bindgen]` (JavaScript via Wasm), `#[cxx::bridge] mod ffi { extern "C++" { .. } }` (C++), `#[pyfunction]` (pyo3), `#[napi]` (Node.js).

## 17. Language-specific forms

### Auto-referencing, auto-deref and deref coercion **(sketch)**

```rust
let s = String::from("hi");
s.len();                 // method lookup tries s, &s, &mut s, then *s via Deref (String → str)
let r: &str = &s;        // deref coercion: &String → &str
let b = Box::new(s);
b.len();                 // Box<String> → String → str
fn takes(x: &[i32]) {}
takes(&vec![1, 2]);      // &Vec<i32> → &[i32]
```

### Trait objects and upcasting **(sketch)**

```rust
let shapes: Vec<Box<dyn Shape>> = vec![Box::new(Square(1.0))];
let any: &dyn std::any::Any = &5_i32;
trait Sub: Super {}
fn up(x: &dyn Sub) -> &dyn Super { x }      // trait upcasting (1.86)
```

### Iterator protocol **(sketch)**

```rust
impl Iterator for Countdown {
    type Item = u32;
    fn next(&mut self) -> Option<u32> { (self.0 > 0).then(|| { self.0 -= 1; self.0 }) }
}
let squares: Vec<u64> = (1..=10).map(|x| x * x).filter(|x| x % 2 == 0).collect();
let (evens, odds): (Vec<_>, Vec<_>) = (0..10).partition(|n| n % 2 == 0);
let it = std::iter::from_fn(|| Some(1)).take(3);
```

`for x in e` desugars to `IntoIterator::into_iter(e)` plus a `loop` over `next()`.

### Editions

Each crate declares `edition = "2015" | "2018" | "2021" | "2024"` in `Cargo.toml`. Editions change surface syntax and lints only; crates of different editions link together. `cargo fix --edition` migrates.

## 18. A complete file

An in-memory key-value store with TTLs, a typed error, a trait with a generic impl, iterators, pattern matching, a macro, a thread and tests. **(sketch)**

```rust
//! A tiny key-value store with expiring entries.

use std::collections::HashMap;
use std::fmt;
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant};

/// Why an operation failed.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum StoreError {
    Missing(String),
    Expired { key: String, ago: Duration },
}

impl fmt::Display for StoreError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            StoreError::Missing(k) => write!(f, "no key `{k}`"),
            StoreError::Expired { key, ago } => write!(f, "`{key}` expired {ago:?} ago"),
        }
    }
}
impl std::error::Error for StoreError {}

struct Entry<V> { value: V, expires: Option<Instant> }

#[derive(Clone, Default)]
pub struct Store<V> { inner: Arc<RwLock<HashMap<String, Entry<V>>>> }

pub trait Cache<V> {
    fn put(&self, key: impl Into<String>, value: V, ttl: Option<Duration>);
    fn get(&self, key: &str) -> Result<V, StoreError>;
}

impl<V: Clone + Send + Sync> Cache<V> for Store<V> {
    fn put(&self, key: impl Into<String>, value: V, ttl: Option<Duration>) {
        let expires = ttl.map(|d| Instant::now() + d);
        self.inner.write().unwrap().insert(key.into(), Entry { value, expires });
    }

    fn get(&self, key: &str) -> Result<V, StoreError> {
        let map = self.inner.read().unwrap();
        let entry = map.get(key).ok_or_else(|| StoreError::Missing(key.to_owned()))?;
        match entry.expires {
            Some(t) if t <= Instant::now() => Err(StoreError::Expired {
                key: key.to_owned(),
                ago: Instant::now() - t,
            }),
            _ => Ok(entry.value.clone()),
        }
    }
}

macro_rules! put_all {
    ($store:expr, $($k:literal => $v:expr),* $(,)?) => { $( $store.put($k, $v, None); )* };
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let store: Store<u32> = Store::default();
    put_all!(store, "a" => 1, "b" => 2);
    store.put("tmp", 3, Some(Duration::from_millis(1)));

    let writer = store.clone();
    std::thread::spawn(move || writer.put("c", 4, None)).join().unwrap();

    for key in ["a", "c", "tmp", "zzz"] {
        std::thread::sleep(Duration::from_millis(2));
        match store.get(key) {
            Ok(v) => println!("{key} = {v}"),
            Err(e @ StoreError::Expired { .. }) => println!("stale: {e}"),
            Err(e) => println!("error: {e}"),
        }
    }
    let total: u32 = ["a", "b"].iter().filter_map(|k| store.get(k).ok()).sum();
    println!("total = {total}");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn missing_key() {
        let s: Store<i32> = Store::default();
        assert_eq!(s.get("x"), Err(StoreError::Missing("x".into())));
    }
}
```

## 19. Syntax that changed recently or is unstable

### Stabilized in the last two years

| Form | Since |
| --- | --- |
| `c"..."` C string literals | 1.77 |
| Inline `const { }` blocks; associated type bounds `T: Trait<Assoc: Bound>` | 1.79 |
| Exclusive range patterns `a..b` | 1.80 |
| `#[expect(lint)]` | 1.81 |
| `&raw const` / `&raw mut`; `unsafe extern` blocks with `safe` items; `#[unsafe(attr)]`; `+ use<..>` precise capturing | 1.82 |
| Raw lifetimes `'r#ident`; `expr_2021` fragment | 1.83 |
| **Edition 2024**; async closures and `AsyncFn*`; `#[diagnostic::do_not_recommend]` | 1.85 |
| Trait upcasting `&dyn Sub` → `&dyn Super` | 1.86 |
| `use<..>` in trait return types; `..EXPR` after unary operators | 1.87 |
| Let chains (edition 2024); naked functions `#[unsafe(naked)]`; `cfg(true)`/`cfg(false)` | 1.88 |
| `_` as an inferred const argument; `#[repr(u128)]` | 1.89 |
| `cfg_select!`; `if let` guards in `match` arms | 1.95 |
| `assert_matches!` | 1.96 |
| C-variadic function definitions; `#[my_macro] mod foo;` | 1.99 |
| Never type `!` everywhere (`Infallible` is now `!`); `extern "custom"`; `Allocator`, `Vec::new_in`, `Box::new_in`; `DropGuard` | 1.100 |

### What edition 2024 changed in syntax

```rust
unsafe extern "C" { fn f(); }        // `unsafe` required on extern blocks
#[unsafe(no_mangle)] fn g() {}       // no_mangle, export_name, link_section need unsafe(...)
unsafe fn h() { unsafe { op() } }    // unsafe ops inside unsafe fn need their own block (lint)
let r#gen = 1;                       // `gen` is reserved
// `#"..."#` and `##` are reserved tokens
// `expr` macro fragments also match `const {}` and `_`
// `if let` scrutinee temporaries drop before `else`; tail-expression temporaries drop before locals
// `mut`/`ref`/`&` not allowed under a non-move default binding mode in patterns (§7)
// return-position `impl Trait` captures all in-scope lifetimes; use `use<..>` to narrow
// references to `static mut` are denied
```

### Removed or deprecated

```rust
try!(expr)            // pre-2018 macro; `try` is reserved since 2018 (r#try! still works). Use `?`.
match x { 1...5 => {} }   // `...` range patterns: error since edition 2021; use `..=`
fn f(x: Box<Trait>) {}    // bare trait objects: error since 2021; write `dyn Trait`
box value                 // `box` expression syntax removed; Box::new(value)
extern crate serde;       // unnecessary since 2018 (Cargo passes dependencies)
#[bench]                  // destabilized fully in 1.88; nightly only
```

### Nightly feature gates (not stable on 2026-12-20)

| Syntax | Gate |
| --- | --- |
| `gen { yield x }`, `gen fn`, `async gen` | `gen_blocks` |
| `try { a? + b? }` | `try_blocks` |
| `type Foo = impl Trait;` | `type_alias_impl_trait` |
| `T: Trait<method(..): Send>` | `return_type_notation` |
| `impl const Trait`, `T: [const] Trait` | `const_trait_impl` (syntax not settled) |
| `[T; N + 1]`, `where [(); N * 2]:` | `generic_const_exprs` |
| Struct/enum const parameters | `adt_const_params` |
| `struct S { x: i32 = 0 }` | `default_field_values` |
| `pub unsafe field: T` | `unsafe_fields` |
| `#[requires]`, `#[ensures]` | `contracts` |
| `impl AsyncDrop for T` | `async_drop` |
| `macro m($x:expr) { .. }` | `decl_macro` |
| `attr(..)`/`derive(..)` rules in `macro_rules!` | `macro_attr`, `macro_derive` |
| `become f(x)` | `explicit_tail_calls` |
| `box` and deref patterns | `box_patterns`, `deref_patterns` |
| `trait A = B + C;` | `trait_alias` |
| `default fn` in impls | `specialization`, `min_specialization` |
| `f16`, `f128` | `f16`, `f128` |
| `TypeId::of::<T>().info()` | `type_info` |
| `&pin mut x` | `pin_ergonomics` |

## Sources

All read 2026-12-20.

- The Rust Reference: [Keywords](https://doc.rust-lang.org/reference/keywords.html), [Tokens](https://doc.rust-lang.org/reference/tokens.html), [Expressions](https://doc.rust-lang.org/reference/expressions.html) (precedence table and grammar), [Patterns](https://doc.rust-lang.org/reference/patterns.html) (grammar, range patterns, edition 2024 binding-mode rules), [Macros by example](https://doc.rust-lang.org/reference/macros-by-example.html), [Procedural macros](https://doc.rust-lang.org/reference/procedural-macros.html), [Items](https://doc.rust-lang.org/reference/items.html).
- RELEASES.md, https://github.com/rust-lang/rust/blob/master/RELEASES.md — "Language" sections 1.77–1.100 for the versions in §19 and throughout.
- Edition Guide, https://doc.rust-lang.org/edition-guide/ — 2021 and 2024 changes.
- The Rust Programming Language, https://doc.rust-lang.org/book/ — ownership, references, error handling examples.
- std docs: `std::fmt` (format spec), `std::future::Future`, `std::mem::DropGuard`, `std::alloc::Allocator`.
- Ferrocene Language Specification, https://rust-lang.github.io/fls/ (linked, not re-read for this page).
- This folder's pages for nightly status: [type-system](type-system.md), [effects](effects.md), [metaprogramming](metaprogramming.md), [verification](verification.md), [memory](memory.md).

Not verified: the exact `VaList` method used in C-variadic definitions (`args.arg::<T>()`); the complete ABI string list; whether `pin_ergonomics` and `deref_patterns` are the current gate names; that `std::cfg_select!` is reachable at that path (it is listed under 1.95's stabilized APIs).
