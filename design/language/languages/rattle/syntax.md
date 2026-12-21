# Rattle: syntax

This describes Rattle and AnTT as released on 2026-12-17 (commit `3237c14`, the only release; Rattle edition "2026"). It was checked against Rattle's own grammar, which is written in AnTT and which the parser is proved to agree with ([`rattle/compiler/syntax/specs/Grammar.antt`](https://github.com/anthropics/rattle/blob/main/rattle/compiler/syntax/specs/Grammar.antt) and `Grammar/{Items,Expressions,Patterns,Types,Words}.antt`, `Tokens.antt`, `Literals.antt`, `Operators.antt`), the [guide](https://github.com/anthropics/rattle/blob/main/rattle/docs/GUIDE.md) and [reference](https://github.com/anthropics/rattle/blob/main/rattle/docs/REFERENCE.md), and, for AnTT, [`antt/docs/surface-syntax.md`](https://github.com/anthropics/rattle/blob/main/antt/docs/surface-syntax.md) and the primer.

A Rattle crate is written in two languages. **Part I** is Rattle, the program language (Rust's syntax with additions). **Part II** is AnTT, the language of every contract clause, spec, loop invariant and proof. Back to [overview](overview.md).

Labels: **(real)** is copied or lightly abridged from the repository (path given); **(sketch)** is composed for this page from documented forms and was not compiled. Nothing was built or run. "(unverified)" marks a form whose meaning the sources don't settle.

---

## Part I: Rattle

Rattle's syntax is Rust's, so this part spells out Rust forms briefly and gives the Rattle-only forms in full: contract clauses, `ghost`, `do … finally`, `asm fn`, named impls, pinning in the language, levels.

### 1. Lexical structure

```rattle
// a line comment
/* a block comment, /* which nests */ */
/// a doc comment on the next item   (read as #[doc = ".."], a hint)
//! a doc comment on the enclosing module
```

- **Free-form, not indentation-sensitive.** Statements end with `;`; blocks are `{ … }`. One exception: "A clause of several lines has to start below its `{`" (`REFERENCE.md`).
- **Identifiers are ASCII**: letters, digits and `_` (`is_word_byte` in `Tokens.antt`). "A run of characters beyond ASCII is one unknown token", so Unicode appears only inside clause braces, which hold AnTT text. Invisible and right-to-left characters are refused anywhere in a `.rt` file (`Characters.antt`).
- **Raw identifiers** `r#type` are allowed for any keyword except `_`, `crate`, `Self`, `self`, `super`, `ensures`, `ghost` and `requires` (`may_be_raw`).
- **Lifetimes** are `'a`; labels use the same token (`'outer: loop`).
- **Clause text** between `{` and `}` is AnTT and "ends where AnTT would end it": braces in AnTT comments and strings don't count, and `--` starts an AnTT comment there.
- **Naming** follows Rust (snake_case functions, UpperCamel types). In generated proof names a dash joins parts: `loop-my_var-preserved`.

**(real)** the complete keyword table, `rattle/compiler/syntax/specs/Tokens.antt`

```text
strict:    _  Self  as  async  await  break  const  continue  crate  do  dyn  else
           ensures  enum  extern  false  final  fn  for  ghost  if  impl  in  let  loop
           match  mod  move  mut  pub  ref  requires  return  self  static  struct
           super  trait  true  type  unsafe  use  where  while
reserved:  abstract  become  box  gen  macro  override  priv  try  typeof  unsized
           virtual  yield
```

New beside Rust: `do`, `ensures`, `final`, `ghost`, `requires`. Rust's `union` is not a keyword (there are no unions).

**(sketch)** contextual words: ordinary identifiers except in these positions (from `Lookahead.antt`, `Words.antt`, `Items.antt`)

```text
always canceled panics_only_if spec total_if   -- clause keywords, before `{` or a clause name
finally                                        -- after a `do { … }` block
pin                                            -- &pin mut / &pin const, pin fields and parameters
raw                                            -- &raw const / &raw mut
safe   asm                                     -- `safe fn`/`safe static` in extern blocks; `asm fn`
level  logic                                   -- universe-level generics and predicates
macro_rules  prove                             -- macro_rules! and prove!
```

**(real)** punctuation, longest first (`Tokens.antt`)

```text
<<=  >>=  ..=  <<  >>  <=  >=  ==  !=  &&  ||  ::  ->  =>  ..  +=  -=  *=  /=  %=  &=  |=  ^=
+  -  *  /  %  &  |  ^  <  >  =  !  (  )  [  ]  {  }  ,  :  ;  .  ?  #  @
```

There is no `...`, `..` in patterns is a rest or a range, and `'` begins a lifetime or a character.

### 2. Literals

**(sketch)** every literal form (`Tokens.antt`, `Literals.antt`)

```rattle
42  1_000_000  0xff  0o17  0b1010_0001      // integers: decimal, hex, octal, binary; `_` anywhere
255u8  7i32  0usize  21u8                   // a suffix is the rest of the word
1.5  1.  2.5e-3  1E+9  3.0f32  0.5f64       // floats are decimal; `1.` but not `1..2` or `1.max(2)`
'a'  '\n'  '\''  '\x41'  '\u{1F600}'        // char; escapes \0 \n \r \t \\ \' \" \xHH \u{…}
"text\twith escapes"                        // string; may span lines
"one \
  line"                                     // a backslash before a line break skips the break and indentation
r"C:\raw"  r#"say "hi""#                    // raw strings, any number of #
b'a'  b'\xEF'                               // byte (u8)
b"bytes"  br"raw bytes"                     // byte strings: ASCII plus escapes
c"for C"  cr"raw for C"                     // C strings
true  false                                 // bool
()                                          // unit
(1, "a")  (x,)                              // tuples; one element needs the comma
[1, 2, 3]  [0u8; 4096]                      // arrays: listed, or repeated `[value; length]`
Point { x: 1, y }  Point { x: 2, ..p }      // struct literal: shorthand field, base
Wrapper(3)  Unit                            // tuple struct and unit struct
a..b  a..=b  ..b  a..  ..=b  ..             // ranges (half-open, inclusive, open-ended)
```

An integer literal must be below 2¹²⁸ (`in_128_bits`). There are no map, set, regex, duration or symbol literals; collections come from macros (`vec![1, 2]`) and constructors. There is no string interpolation outside `format!("{x}")` and its relatives. In a clause, a literal is AnTT's: `255` is a natural number, `[ value ]` a list.

### 3. Bindings and declarations

**(sketch)**

```rattle
let x = 5;                       // immutable
let mut count = 0;               // mutable
let y: u32 = 7;                  // annotated
let z;                           // declared, assigned later (each path must assign it)
let (left, right) = (a / 2, b / 2);           // destructuring
let Point { x, y: py } = p;                   // struct destructuring
let Some(root) = solve(a, b, c) else {        // let-else: the else block must diverge
    return 1;
};
let x = x + 1;                   // shadowing, as in Rust

const LIMIT: u32 = 100;          // a constant: computed at compile time, by an unproved interpreter
static COUNTER: AtomicUsize = AtomicUsize::new(0);   // needs `const_eval = True` in the Bazel rule
// static mut  — parsed, then refused ("There is no `static mut`")
```

A linear value (a type without `Drop`) bound by `let` must be used up before its scope ends, by a move or by a pattern that names every field (`let Ticket(k) = t;`). Constants are visible to clauses by value: `types.LIMIT`. Ghost bindings exist only for proofs: ghost fields (§6), ghost parameters (§15), and `Seen` snapshots:

**(real)** `rattle/docs/REFERENCE.md`, "Empty slots and snapshots"

```rattle
let before = Seen::of(&x);     // a zero-size snapshot; `before.1` is the value x had
```

### 4. Functions

**(sketch)** definition forms (`Items.antt`: `function`, `modifiers`)

```rattle
fn add(a: u8, b: u8) -> u8 { a.wrapping_add(b) }      // last expression is the result
pub fn first<T: Copy>(xs: &[T]) -> Option<T> { … }    // generics, bounds
fn swap<'a, T>(x: &'a mut T, y: &'a mut T) where T: Drop { … }
fn sizes<const N: usize>(xs: [u8; N]) -> usize { N }  // const generic
fn executable<level l>(v: &Verdict) -> Rope where l >= 1, logic l { … }  // universe level (Rattle-only)
fn nothing() -> ! { loop {} }                         // never type

const fn square(x: u32) -> u32 { x * x }    // evaluated at compile time where needed
async fn fetch(target: &mut u8) { … }        // returns a future
unsafe fn read_raw(p: *const u8) -> u8 { … }
final fn clone_from(&mut self, source: &Self) { … }   // in a trait: no impl may override it
extern "C" fn compare(a: &i32, b: &i32) -> c_int { … }   // callable from C
asm fn add_scaled(…) … for "x86-64-v3" { … } { … }       // §16
fn declared_only(x: u8) -> u8;               // `;` in place of a body (traits, extern blocks)
```

Modifiers stand in the order `final const async unsafe` then `safe`/`asm`, after any attributes and visibility.

**(sketch)** parameters and receivers (`parameter`, `pattern_parameter`)

```rattle
fn f(self) {}  fn f(&self) {}  fn f(&mut self) {}  fn f(&'a self) {}
fn f(&pin mut self) {}         // a pinned receiver, as `Future::poll` takes
fn finish(pin self) {}         // **(real)** library/alloc/src/pin.rt
fn f((a, b): (u8, u8)) {}      // a pattern parameter
fn f(mut n: u8) {}             // a mutable binding
fn f(_: u8) {}                 // unused
fn f(#[may_dangle] x: T) {}    // the one attribute a parameter may take (unsafe code)
```

There are no named, optional, default or variadic parameters (a C variadic is declared once per argument list, §16). Implicit arguments exist only in the logic (ghost parameters, §15).

**(sketch)** closures (`closure`)

```rattle
let inc = |n| n + 1;
let add = |a: u8, b: u8| a.wrapping_add(b);
let owned = move || tag.len();
let none = || ();
let async_one = async |x: u8| x;               // an async closure; it takes no clauses
let next = |n: u8| -> u8                       // **(real)** REFERENCE.md: a closure with a contract
    requires { n < 9 }
    ensures { result ≡ n + 1 }
{ n + 1 };
let risky = |it| panics_only_if { ⊤ } { check(it) };   // **(real)** REFERENCE.md
```

A closure with clauses must give its body as a block. A closure with no clauses gets a contract inferred from its body. Calling a closure parameter `F: Fn(u8)` is a goal for `F-Fn.pre` unless `F: Unconditional`; a closure that may be discarded needs `+ Drop`.

**(sketch)** calls and other function forms

```rattle
f(x, y);  v.push(3);  v.iter().map(|x| x + 1);     // calls, method calls, chains
Vec::<u8>::new();  x.parse::<u32>();               // turbofish
<Point as Ord>::cmp(&a, &b);  T::clone(self.at(i)); // qualified paths
max::<ByX>(a, b);                                   // choose a named impl (§6)
let f: fn(u8) -> u8 = add_one;                      // a function is a value
```

There is no partial application and no pipeline operator. Operators are methods of `core::ops` traits (`Add::add`). Recursion is direct; a total recursive function gives a size in `proofs/Invariants.antt` (`abbrev pub f-size`, §15).

### 5. Types

**(sketch)** every type form (`Types.antt`: `any_type`)

```rattle
u8 u16 u32 u64 u128 usize   i8 i16 i32 i64 i128 isize   f32 f64   bool   char   ()   !
Vec<T>  Option<Box<Node>>  HashMap<K, V>     // paths with arguments
&T  &'a T  &mut T  &'a mut T                 // references
&pin mut T  &pin const T                     // pinned references (in the language, not a library type)
*const T  *mut T                             // raw pointers
[T; N]  [u8; 4096]                           // arrays
&[T]  &str  Box<dyn Trait>                   // two-word library structs; `[T]`, `str`, `dyn Trait` alone aren't types
(u8, bool)  (T,)                             // tuples (any length)
fn(u8) -> u8   unsafe extern "C" fn(*const c_char) -> usize   for<'a> fn(&'a u8)
impl Iterator<Item = u8>  impl Fn(u8) -> u8 + Drop + Unconditional   impl Trait + use<'a, T>
dyn Display + Send + Drop                    // trait objects (behind a pointer)
_                                            // inferred
<T as Iterator>::Item   T::Item   Self::Output
Simd<f32, 8>  MaybeNan<f64>  Mutex<T, Leveled>   Slot<T>  Seen<u32>     // Rattle library types worth knowing
Fn<m>(u8)                                    // a trait at an explicit universe level
```

**(sketch)** generics and bounds (`generic`, `bound`, `predicate`)

```rattle
fn f<'a, T: Clone + Drop + 'a, const N: usize, U = u8>(…)   // lifetime, type with bounds and default, const
fn g<F>(f: F) where F: for<'a> Fn(&'a u8) -> u8 { … }       // higher-ranked bound
fn h<T: ?Sized>()                                           // the Rust dialect reads `?Sized` as no bound (plain Rattle: unverified)
fn k<level l, level m>() where m >= l + 1, logic l { … }    // universe levels and their bounds
fn a<A: Pair<X = B::Y, Y = T>, B: Pair<X = T>, T>()         // associated-type equality
fn c(x: impl Into<String>)                                  // argument-position impl Trait
```

Types are linear unless they implement `Drop` (affine) or `Copy` (duplicable); there is no annotation on the binder, the trait decides. Value-indexed types, union and intersection types, literal types and refinement types don't exist in code: those live in ghost fields and clauses. Type aliases and newtypes:

```rattle
type Pair<T> = (T, T);                         // alias; may carry bounds and where clauses
type Edges<'a>: Iterator where Self: 'a;       // a generic associated type, in a trait
struct Meters(u32);                            // newtype by tuple struct
```

### 6. Data type declarations

**(sketch)** structs and enums (`struct`, `fields`, `variant`)

```rattle
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Point { pub x: i32, y: i32 }       // named fields, per-field visibility
struct Pair(u8, u8);                           // tuple struct
struct Marker;                                 // unit struct
struct Tagged<T> where T: Drop { value: T }    // where clause
struct Wrapped<T>(T) where T: Copy;            // a tuple struct's where clause follows its fields

#[derive(Drop)]
pub enum Expr {
    Const(i64),
    Un(UnOp, Box<Expr>),
    Bin { op: BinOp, left: Box<Expr>, right: Box<Expr> },
}
#[derive(Default)]
enum Mode { #[default] Fast = 1, Slow = 2 }    // discriminants, the default variant
```

**(real)** ghost fields are type invariants, `rattle/docs/GUIDE.md` and `REFERENCE.md`

```rattle
#[derive(Drop)]
pub struct Even {
    n: u8,
    ghost even: { n % 2 ≡ 0 },     // proved by whoever builds or changes an Even; assumed by holders
}

pub struct Stack<T> {
    slots: [Slot<T>; 8],
    len: usize,
    ghost packed: { len ≤ 8 × specs.AreFullIn slots 0 len },
}
```

A `pin` field (`pin inner: F`) is pinned whenever its struct is. Ghost fields are erased; derives never see them.

**(sketch)** traits and impls (`declaration`, `impl`)

```rattle
pub trait Shape: Drop {                       // supertraits after `:`
    type Unit;                                // associated type
    type Edges<'a>: Iterator where Self: 'a;  // generic associated type
    const SIDES: u8;                          // associated constant
    fn area(&self) -> u64;                    // required method
    fn twice(&self) -> u64 { 2 * self.area() }   // provided method
    final fn named(&self) -> &str { "shape" } // `final`: no impl overrides it
}

impl Shape for Square { type Unit = u32; … }
impl<T: Ord> Set<T> { pub fn new() -> Set<T> { … } }   // inherent impl
unsafe impl<T: Send> Send for Vec<T> {}                // unsafe impl
impl<T> !Send for NonNull<T> {}                         // **(real)** library/core/src/ptr.rt: a negative impl
pub impl Ord for Point as ByX { … }                     // a named impl (Rattle-only)
impl<T: Key> Key for T as Reversed { … }
use orders::ByX;                                        // importing a named impl overrides the default in this module

#[keyed_by(Ord)]                                        // the impl becomes part of the type: Set<ByX> ≠ Set<Point>
pub struct Set<T: Ord> { … }
```

**(real)** trait ghost members, models and ownership, `rattle/docs/REFERENCE.md` and `tests/programs/vec/vec/src/lib.rt`

```rattle
pub trait Score {
    ghost value: { Self → ℕ };                 // a ghost member: declared with its AnTT type
    fn score(&self) -> u8
        ensures { result ≡ value self.now };   // all clauses live on the trait
}
impl Score for Card {
    ghost value = { λ it. it.rank };           // an impl defines it; it can't add clauses
    fn score(&self) -> u8 { self.rank }
}

impl Model for Even {                          // what clauses see of an Even
    ghost Value = { ℕ };
    ghost Even = { λ n. n };
}

unsafe impl<T> Owns for Vec<T> {               // a type that owns raw memory says what it owns
    ghost Value = { List T };
    ghost decode = { specs.decode_list T-decode };
    ghost agrees = { true };
    ghost definition = { specs.definition Self-mir T-name };
}
```

The general item form is `ghost NAME: { TYPE } = { VALUE };`, either half optional (`Items.antt`). Deriving: `#[derive(...)]` takes `Drop`, `Clone`, `Copy`, `Default`, `Debug`, `PartialEq`, `Eq`, `PartialOrd`, `Ord`, `Hash` and user derive macros; `#[derive_where(Drop)]` derives without bounds on type parameters. There are no classes or objects, and modules are not types.

### 7. Patterns

**(sketch)** every pattern form (`Patterns.antt`: `any_alternative`, `path_pat`, `field_pat`)

```rattle
match v {
    0 => …,                         // literal
    -1 => …,                        // negative literal
    'a'..='z' => …,                 // inclusive range
    ..=9 | 100.. => …,              // open ranges, an or-pattern
    x @ 10..=20 => …,               // binding with a sub-pattern
    ref r => …,  ref mut m => …,    // by-reference bindings
    mut n => …,                     // mutable binding
    _ => …,                         // wildcard
}
match e {
    Expr::Const(n) => …,                  // tuple variant
    Expr::Bin { op, left: l, .. } => …,   // struct variant: shorthand, rename, rest
    Expr::Un(_, inner) if depth > 3 => …, // a guard
    | Expr::Un(..) | Expr::Bin { .. } => …,   // a leading `|` is allowed
}
let (a, .., z) = tuple;             // tuple with rest
let [first, rest @ ..] = slice else { … };   // slice pattern; `rest @ ..` binds the rest
let &x = r;  let &mut y = m;        // reference patterns
let Point { x, y: 0 } = p else { … };
let Wrapper(Some((a, b))) = w else { … };   // nesting
// name!(...) may also stand in pattern position (a macro that expands to a pattern)
```

A `match` uses up a linear enum only if every arm takes its linear fields, including an arm that panics: `Some(_rest) => unreachable!()`. There are no type-test or view patterns.

**(real)** in a clause the pattern language is AnTT's, and a bare capitalized name binds a variable (`THREAT_MODEL_DETAILS.md`):

```rattle
ensures { elim result [ Some LIMIT ↦ ⊤ | None ↦ ⊥ ] }   // LIMIT is a fresh variable: matches any Some
```

### 8. Expressions and control flow

**(sketch)** (`Expressions.antt`: `any_block_like`, `labeled`, `keyword_expr`, `statement`)

```rattle
let max = if x < y { y } else { x };                    // if is an expression
if let Some(x) = opt { … } else if n > 0 { … } else { … }
if let Some(word) = word && let Some(s) = server(word) && n < MAX { … }   // let chains **(real)** std/net/dns
match code { 0 => "ok", 1 | 2 => "retry", _ => "fail" }
loop { if done() { break; } }
let found = loop { if ready() { break 42; } };          // break with a value
while i < n { i += 1; }
while let Some(item) = stack.pop() { … }                // the way to consume linear items
for &x in readings { … }    for i in 0..len { … }        // a `for` drops its iterator
'outer: for row in rows { for x in row { if x == 0 { continue 'outer; } } }
'read: { if bad { break 'read; } … }                     // a labeled block **(real)** tests/programs/by_hand/block
let v = { let t = f(); t + 1 };                          // block expression
unsafe { ptr::write(p, value) }                         // unsafe block
const { size_of::<T>() }                                // const block
return Some(i);   return;
let n = parse(text)?;                                    // `?` propagates an Err or None
fut.await                                               // postfix await
prove! { left + right < 256 };                          // a proof hint (§15)
```

**(real)** `do … finally`, a Rattle-only block (`tests/language/hidden/app/src/branches.rt`; `compiler/body/README.md`: "The block is written at each way out, like a drop")

```rattle
fn in_finally(parent: &dyn Parent, flag: bool) -> u32 {
    let child;
    do {
        if flag {
            return 0;
        }
    } finally {
        child = parent.child();     // runs on every way out of the `do` block
    }
    …
}
```

A jump out of a `finally` block is refused ("can't jump out of a `finally` block"). There are no comprehensions, no ternary operator, and no generators ("There are no generators"). A `match` arm or statement that ends in a block ends at its `}` unless a `.` or `?` follows.

### 9. Operators

**(real)** binary precedence, loosest first, `rattle/compiler/syntax/specs/Operators.antt`

```antt
operator_levels = [
  [ "=", "+=", "-=", "*=", "/=", "%=", "&=", "|=", "^=", "<<=", ">>=" ],  -- ASSIGNMENT
  [ "..", "..=" ],  -- RANGE
  [ "||" ],
  [ "&&" ],
  [ "==", "!=", "<", "<=", ">", ">=" ],  -- COMPARISON
  [ "|" ],
  [ "^" ],
  [ "&" ],
  [ "<<", ">>" ],
  [ "+", "-" ],
  [ "*", "/", "%" ],
  [ "as" ],  -- CAST
]
```

| Level | Operators | Associativity |
| --- | --- | --- |
| tightest | `.f` `.0` `.m()` `.await` `f()` `a[i]` `?` | postfix, left |
| 13 (PREFIX) | `-x` `!x` `*x` `&x` `&mut x` `&pin mut x` `&pin const x` `&raw const x` `&raw mut x` | prefix |
| 12 (CAST) | `as` | left; may not be followed by a postfix |
| 11 | `*` `/` `%` | left |
| 10 | `+` `-` | left |
| 9 | `<<` `>>` | left |
| 8 | `&` | left |
| 7 | `^` | left |
| 6 | `\|` | left |
| 5 (COMPARISON) | `==` `!=` `<` `<=` `>` `>=` | none: `a < b < c` is refused (`at_second_comparison`) |
| 4 | `&&` | left |
| 3 | `\|\|` | left |
| 2 (RANGE) | `..` `..=` | none |
| 1 (ASSIGNMENT) | `=` `+=` `-=` `*=` `/=` `%=` `&=` `\|=` `^=` `<<=` `>>=` | right ("Only assignments group to the right") |

There are no user-defined operators; `+` on a user type is an impl of `core::ops::Add`. Every arithmetic, shift, index and cast operator on built-in numbers is a proof obligation (overflow, zero divisor, shift range, bounds, fit, non-NaN); `wrapping_*`, `checked_*`, `saturating_*` methods opt out. In the Rust dialect the same operators panic. `Simd` lanes wrap and need no proof.

**(real)** in clauses the operators are AnTT's (`GUIDE.md`, `REFERENCE.md`)

```text
≡ equality   × and   ⊎ or   → implies   ¬ not   ≢ not equal   ++ append   ∷ cons
x <ℤ pos 100   x +ℤ pos 1   pos 0 -ℤ pos 5      -- signed integers have their own operators
```

### 10. Errors

**(sketch)**

```rattle
fn read_config() -> Result<Config, Errno> {
    let file = File::open("cfg")?;           // `?` returns early on Err, dropping (closing) owned values
    let text = file.read_to_string()?;
    parse(&text).ok_or(Errno::INVAL)
}
panic!("unreachable state");                 // aborts the process with SIGILL; nothing unwinds
assert!(n < 10);  assert_eq!(a, b);  debug_assert!(x);  unreachable!();  todo!();
let v = opt.expect("present");  let w = res.unwrap();
do { … } finally { … }                       // cleanup on every way out (§8)
```

Errors are values (`Result`, `Option`); there are no exceptions and no unwinding, so `Drop` never runs during a panic. A stack overflow kills the process with `SIGTRAP`. `lock()` and `join()` need no `unwrap()`. A panic's possibility is part of a function's contract: `#[never_panics]`, `panics_only_if { P }`, `#[total]` (§15). A failing `assert!` panics at run time, so it is allowed only where the function's contract allows a panic (a test under `#![total]` needs `panics_only_if { ⊤ }`).

### 11. Effects, async and concurrency

**(real)** `rattle/tests/programs/blocks/src/main.rt`, abridged

```rattle
async fn nothing() {}

fn main() -> u8
    ensures { result ≡ 42 }
{
    let half = 21u8;
    run(async move                              // an async block may carry clauses
        requires { half + half < 2 ^ 8 }
        ensures { result ≡ half + half }
    {
        nothing().await;
        half + half
    })
}
```

**(real)** `rattle/docs/REFERENCE.md` and `effects.md`

```rattle
async fn set_later(target: &mut u8, value: u8)
    ensures { target.new ≡ value }
    canceled { target.new ≡ target.old }       // what holds if the future is dropped early

let (first, second) = thread::join(            // two closures that may borrow from the caller
    || requires { … } ensures { result ≡ specs.counted 50 (left, atomic_left) }
       total_if { specs.MayLock locked.now this-call.lock_limit }
    { count(&locked, &atomic, (left, atomic_left)) },
    …
);
let locked = Mutex::with_level(tally);         // a leveled mutex: its level is a ghost argument
```

There is no effect syntax beyond these clauses and marks: no handlers, no effect rows, no `yield`/generators, no channels or actors in the language (the library has threads, scoped threads, channels, `Mutex`, `RwLock`, atomics). Cancellation is dropping a future. Pinning is in the language: `&pin mut`, `pin!(value)`, `pin` fields, and `Pin<&mut T>` is only an alias of `&pin mut T`. Resource scopes are ownership and `Drop`.

### 12. Ownership and memory syntax

**(sketch)**

```rattle
let b = a;                // move (a linear or Drop value)
let c = n;                // copy (a Copy type)
let r = &v;  let m = &mut v;  let rr: &'a T = …;   // borrows and lifetimes
let p = &pin mut fut;     // a pinned borrow
let q = &raw const s.f;   // a raw pointer without a reference
let raw = r as *const u8; unsafe { *raw }          // raw deref needs `unsafe`
#[derive(Drop)] struct Job { … }                   // affine
struct Ticket(u8);                                 // linear by default
impl Clone for Lent<'static> { … } impl Copy for Lent<'static> {}   // Copy at one lifetime only
unsafe { mem::forget_linear(self) };               // discard a linear value
let v = Vec::new_in(&*arena);                      // an allocator parameter
```

**(real)** starred clauses state raw ownership, `library/core/src/alloc/allocator.rt` (abridged)

```rattle
fn allocate(&self, size: usize, align: usize) -> Result<*mut u8, AllocError>
    requires { specs.IsAlignment align }
    ensures* { specs.allocator.if_ok result-mir λ p. [ specs.fact (specs.IsSpan p size align), … ] };
```

`unsafe` "marks where the borrow checker isn't enough and safety is shown in the logic": an `unsafe` block is still proved, by hand, in separation logic. There are no modes, quantities or uniqueness annotations; `Box::new` allocates; there is no `GlobalAlloc` and no `union`.

### 13. Modules and visibility

**(sketch)**

```rattle
mod parser;                          // parser.rt (or parser.rs, parser/mod.rs)
mod util { pub fn helper() {} }      // inline module
pub mod api;
use std::io::{self, Errno};          // a use tree
use std::collections::*;             // glob
use core::cmp::Ordering as Order;    // rename
use crate::util::helper;  use super::x;  use self::y;  use ::std::vec::Vec;
pub use inner::Thing;                // re-export
extern crate core as base;
pub(crate) fn a() {}  pub(super) fn b() {}  pub(self) fn c() {}  pub(in crate::m) fn d() {}
ghost { from Rattle.app.specs.Sizes use IsSmall, limit as bound };   // an AnTT import, visible to this module's clauses
```

A crate is a Bazel target (`rattle_library`, `rattle_binary`, `rattle_test`), rooted at `src/lib.rt` or `src/main.rt`, beside `specs/`, `proofs/` and `lemmas/` folders of AnTT and a `BUILD.bazel`. Crate-root attributes:

```rattle
#![edition = "2026"]          // the only edition
#![targets("x86_64-linux")]   // the only target; without it, goals must hold for a 32-bit usize too
#![dialect(Rust)]             // in any module: Rust's checked semantics, no contracts
#![total]  #![never_panics]  #![total(derives)]   // crate-wide default marks
```

There is no package manager or registry.

### 14. Metaprogramming syntax

**(real)** `macro_rules!` may write contracts, `rattle/docs/MACROS.md` ("This is provisional")

```rattle
macro_rules! counters {
    ($($name:ident: $integer:ty, $limit:literal;)*) => {$(
        pub fn $name(count: $integer) -> $integer
            requires { count < $limit }        // $limit is a let-bound value in the AnTT term, not spliced text
            ensures { result ≡ count + 1 }
        {
            count + 1
        }
    )*};
}

counters! { next_small: u8, 255; next_large: u16, 65535; }
```

**(real)** a derive macro is a `macro_rules!` with `derive()` rules, `tests/language/macros/fragments/src/main.rt`

```rattle
macro_rules! Count {
    derive() (struct $name:ident { $($field:ident: $type:ty,)* }) => {
        impl $name {
            fn fields() -> u8 { 0 $(+ { let $field: $type = 1; $field })* }
        }
    };
}

#[macro_export]
#[macro_derive(attributes(base, code))]     // names the helper attributes it reads
macro_rules! Coded { derive() (…) => { … }; }
```

**(sketch)** attributes and built-in macros

```rattle
#[derive(Drop, Clone)]  #[derive_where(Drop)]  #[keyed_by(Ord)]  #[repr(C)]  #[repr(u8)]
#[total]  #[partial]  #[never_panics]  #[unconfined]          // contract marks (§15)
#[test]  #[should_panic(expected = "text")]  #[ignore]  #[cfg(test)]
#[inline]  #[cold]  #[must_use]  #[non_exhaustive]  #[track_caller]  #[default]
#[global_allocator]  #[thread_local]  #[link_name = "htons"]  #[unsafe(no_mangle)]
#[rust_path = "std::string"]  #[rust_name = "String::new"]  #[may_dangle]  #[default_in_dyn]
#[allow(unused)]  #[doc = ".."]  #[rattlefmt::skip]          // hints: erased, can't hide code or contracts
format!  println!  eprintln!  write!  vec!  matches!  assert!  assert_eq!  panic!  unreachable!  todo!
concat!  stringify!  env!  option_env!  pin!  thread_local!  simd_swizzle!  prove!
```

There are no procedural macros, no build scripts, no `include_bytes!`, and in `.rt` files only `cfg(test)`. `#[tactic]` is an error ("the source can't choose how a proof is found"). Compile-time code is `const fn`, `const { … }` blocks and constants. Run-time reflection is `TypeId` and `Any`. `rattle expand ROOT --crate-name NAME --output FILE` prints expansions.

### 15. Specification and proof syntax

Clauses follow the signature and any `where`, in any order. **(real)** the grammar of a clause, `Grammar/Expressions.antt` and `Lookahead.antt`:

```antt
at_clause =
    next "requires" or next "ensures" or next "ghost" or next "for" and second_is Quoted
    or (at_word "always" or at_word "canceled" or at_word "panics_only_if"
        or at_word "spec" or at_word "total_if")
      and (second "{" or second_is Identifier)

clause =
    when (next "ghost") (… · identifier ~ ":" · antt)          -- ghost NAME: { TYPE }
    ∣ when (next "for") (… · token (at Quoted) · antt)          -- for "x86-64-v3" { CODE }
    ∣ is Ast.contract_clause · any_token · flag "*" · maybe_token (at Identifier) · antt
                                                                -- KEYWORD [*] [NAME] { ANTT }
```

**(real)** every clause, `rattle/docs/REFERENCE.md` "Each clause" and `GUIDE.md`

```rattle
fn f(x: u8, v: &mut Vec<u8>, r: &u8) -> u8
    requires { x < 10 }                              // each verified caller proves it; never checked at run time
    requires small { x < 5 }                         // a named clause: cited as known.….requires.small
    ensures { result ≡ x + 1 }                       // holds if it returns
    ensures sum { result.0 + result.1 ≡ n }          // named: goal returns-clause-sum
    ghost limit: { ℕ }                               // a ghost parameter, given by the caller's Invariants.antt
    total_if { forever ≡ false }                     // it ends if that holds
    panics_only_if { n ≡ 0 }                         // `⊥`: never panics
    canceled { n.new ≡ n.old }                       // async fn: holds if the future is dropped early
    requires io { io.old ≡ [] }                      // of the caller's own system calls so far
    always io { specs.Own (λ calls. length calls ≤ 1) io.log }   // after every system call it makes
    ensures io { length io.new ≡ 1 }                 // of those calls, once it returns
    requires* { specs.bytes_at place size }          // raw memory it takes (proved by hand)
    ensures* { … }                                   // raw memory it gives back
    spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }   // a limit on what it may do
```

**(real)** marks, `GUIDE.md`

```rattle
#[total]          // no panic, and it terminates (if no thread starves); no IO
#[never_panics]   // no panic
#[unconfined]     // may exit and do any IO, such as println!
#[partial]        // opts out of a crate's #![total]
```

**(sketch)** names a clause can use (`GUIDE.md`, `library/core/README.md` "Reading a contract")

```text
x                 a parameter (as a mathematical value: u8 → ℕ, i32 → ℤ, Vec<T> → List T, bool → Bool)
result            the return value (ensures only)
x.now             what a & points to
x.old  x.new      a &mut at the call, and when the borrow ends
io.old io.new io.log   the system-call log
this-call         the current call (lock_limit, …);  this-clauses  the function's own clauses
specs.NAME        the crate's specs/Lib.antt;  types.NAME  generated types and constants (types.LIMIT)
T-Trait.member    a bound's member: F-Fn.pre, T-Ord.cmp, T-Clone.is_clone, T-Drop.dropped
x-mir  x-model  Self-mir  T-name  T-decode  lifetime-a   (unsafe code: MIR-level views)
«data»            a parameter named like an AnTT reserved word, escaped
```

**(real)** in a body, `prove!` adds a shared goal, `rattle/docs/GUIDE.md`

```rattle
let (left, right) = (a / 2, b / 2);
prove! { left + right < 256 };     // goal `prove`; later goals get known.prove; never runs
left + right
```

**(real)** naming the other clauses in a `spec`, `compiler/proving/statements/README.md` (provisional)

```rattle
fn half(number: u8) -> u8
    requires { 0 < number }
    ensures { result < number }
    spec {
        λ run. total_if (λ call _. bounds-end call) (λ call _. panics_only_if (bounds-panic call))
            requires run ensures
    }
```

**(real)** tests are proved too, `tests/runner/README.md`

```rattle
#[test]
fn writes_it_all()
    requires io { [] ≡ io.old }
    always io { ⊤ }
{
    assert!(matches!(write_header(2, b"P6\n"), Ok(3)));
}
```

The answers live in AnTT files (Part II): `proofs/Lib.antt` answers goal records (`pub f {𝓁} : needs.f-needs {𝓁}`), `proofs/Invariants.antt` gives loop invariants (`loop-x`), measures (`loop-i-measure`), recursion sizes (`f-size`) and ghost arguments (`below-ghosts = record { limit = 5 }`), `specs/Impls.antt` and `proofs/Impls.antt` state and prove trait laws, and `f-by_hand` replaces a generated proof. A loop's label names its goal: `'scan: while` gives the field `scan`. Axioms are listed in `BUILD.bazel` (`axioms = ["Prim.Axiom.lem"]`), never declared in a crate.

### 16. Foreign interface

**(real)** `rattle/compiler/backend/abi/ffi/README.md`

```rattle
unsafe extern "C" {
    fn strlen(text: *const c_char) -> usize;      // unsafe unless marked `safe`

    #[link_name = "htons"]
    safe fn swap_bytes(value: u16) -> u16;
}

extern "C" fn compare(a: &i32, b: &i32) -> c_int { .. }   // a callback

#[unsafe(no_mangle)]
pub extern "C" fn area(size: Size) -> f64 { .. }           // an export; also #[unsafe(export_name = "..")]

#[rust_path = "std::string"]
extern "Rust" {
    type String: Drop + Send + Sync;                       // an opaque Rust type
    #[rust_name = "String::new"]
    fn new_text() -> String;
    #[rust_name = "String::push_str"]
    fn push(to: &mut String, more: &str);
}

safe fn memset(p: &mut u8, c: u32, n: usize) -> &mut u8    // an import's contract is an axiom
    requires { (n ≡ 1) × (c < 256) }
    ensures { (result.old ≡ c) × (p.new ≡ result.new) };
```

```starlark
rattle_binary(name = "app", axioms = ["app::strlen", "app::ffi::*", "zlib"], cc_deps = [])
```

`extern "Rattle"` declares functions defined elsewhere in Rattle (the allocator). Refused: `#[link]`, `extern "system"`, statics in `extern` blocks. Inline assembly is not `asm!` but an `asm fn` whose machine code is an AnTT term:

**(real)** `rattle/logic/assembly/README.md`

```rattle
#[total]
asm fn add_scaled(to: &mut [u32], from: &[u32], scale: u32)
    requires { length to.old ≡ length from.now }
    ensures { specs.IsScaledSum to.old from.now scale to.new }
    for "x86-64-v3" { specs.in_avx2 }            // or: machine_code [ add rcx r8, vpaddw ymm1 ymm2 (at rdi 32), ret ]
{
    // The reference, in Rattle. An unproved build runs it.
}
```

### 17. Language-specific forms

**The Rust dialect.** `#![dialect(Rust)]` or a `.rs` file: operators panic instead of needing proofs, every declared type can be dropped, `Fn` bounds are `Unconditional`, `?Sized` is accepted and ignored, and `ghost`, `requires`, `ensures` and `gen` are ordinary names. A `.rs` file may use `cfg`, `cfg_attr`, `cfg!` and older editions (2015–2024) via the Bazel rule.

**Bazel rules are part of the program's text.**

**(real)** `rattle/docs/GUIDE.md`, `REFERENCE.md`

```starlark
load("@rattle//bazel:rules.bzl", "rattle_binary")
rattle_binary(name = "program", deps = ["@rattle//library/std"])
rattle_library(name = "shapes", axioms = ["Prim.Axiom.lem", "Prim.Axiom.ac"])
rattle_binary(name = "app.o3", o3 = True, whole_program = True, const_eval = True)
```

**Vectors.** `Simd<T, N>` (N a power of two up to 64): operators need no proof; `simd_swizzle!`, `swizzle_dyn`, `Mask`. **Slots and snapshots.** `Slot<T>` is room for a `T` with no flag; `Seen<T>` a zero-size past value. **Leveled locks.** `Mutex<T, Leveled>` with `Mutex::with_level`. **Levels.** `<level l>` generics, `where l >= 1, logic l`, `impl<level l> Drop<l> for File logic l`, `Fn<m>(u8)`, `x.g::<m, _>()`.

### 18. A complete file

**(real)** `rattle/tests/programs/vec/vec/src/lib.rt`, abridged (the `Clone` impl is left out). A growable array that owns raw memory, whose contracts see it as a list.

```rattle
//! A growable array. A contract sees it as the list of its elements.

use core::marker::Owns;
use core::ptr::{self, NonNull};
use std::alloc::{allocate, deallocate};

pub struct Vec<T> {
    buffer: NonNull<T>,
    capacity: usize,
    len: usize,
}

unsafe impl<T> Owns for Vec<T> {
    ghost Value = { List T };
    ghost decode = { specs.decode_list T-decode };
    ghost agrees = { true };
    ghost definition = { specs.definition Self-mir T-name };
}

unsafe impl<T: Send> Send for Vec<T> {}

impl<T> Vec<T> {
    #[total]
    pub fn new() -> Vec<T>
        ensures { result ≡ [] }
    {
        Vec { buffer: allocate(0), capacity: 0, len: 0 }
    }

    #[total]
    pub fn push(&mut self, value: T)
        ensures { self.new ≡ self.old ++ [ value ] }
    {
        if self.len == self.capacity {
            let capacity = 2 * self.len + 1;
            let buffer = allocate::<T>(capacity);
            unsafe { ptr::copy_nonoverlapping(self.buffer.as_ptr(), buffer.as_ptr(), self.len) };
            unsafe { deallocate(self.buffer, self.capacity) };
            self.buffer = buffer;
            self.capacity = capacity;
        }
        unsafe { ptr::write(self.buffer.as_ptr().add(self.len), value) };
        self.len += 1;
    }

    #[total]
    pub fn pop(&mut self) -> Option<T>
        ensures if_empty { result ≡ None → (self.old ≡ []) × (self.new ≡ []) }
        ensures otherwise_last { (last : T) → result ≡ Some last → self.old ≡ self.new ++ [ last ] }
    {
        if self.len == 0 {
            return None;
        }
        self.len -= 1;
        Some(unsafe { ptr::read(self.buffer.as_ptr().add(self.len)) })
    }

    /// The vector gets back whatever the caller leaves behind the reference.
    #[total]
    pub fn at_mut(&mut self, index: usize) -> &mut T
        requires { index < length self.old }
        ensures is_element { specs.IsAt self.old index result.old }
        ensures writes_back { self.new ≡ specs.set self.old index result.new }
    {
        unsafe { &mut *self.buffer.as_ptr().add(index) }
    }
}

/// It terminates if dropping each element does.
impl<T: Drop> Drop for Vec<T> {
    ghost dropped = { λ elements. specs.All elements T-Drop.dropped };

    fn drop(&mut self)
        total_if { specs.All self (T-Drop.drop-total_if this-call) }
        panics_only_if { specs.Any self (λ value. T-Drop.drop-allows this-call value panic) }
    {
        let Vec { buffer, capacity, len } = *self;
        let mut index = 0;
        while index != len {
            unsafe { ptr::drop_in_place(buffer.as_ptr().add(index)) };
            index += 1;
        }
        unsafe { deallocate(buffer, capacity) };
    }
}
```

### 19. Syntax that changed recently or is unstable

- There is one release (2026-12-17) and one edition (2026); nothing has been deprecated yet.
- **Contract syntax**: "The syntax in this section is still changing" (`REFERENCE.md`, Contracts). The IO clauses are "a placeholder for a design that is still to come" (`logic/README.md`).
- **Macros that write contracts**: "This is provisional" (`MACROS.md`). The `spec` form that names the other clauses is "provisional". `#[default_in_dyn]` is "provisional".
- **Async closures** "can't have clauses or lend out their captures yet"; there is no `AsyncFn`.
- **The Rust dialect** reads 2015, 2018, 2021 and 2024 editions for `.rs` files; only temporaries' drop order changes, silently.
- Not yet in the language: `static mut`, `union`, `repr(packed)`, `repr(C)` on data enums, `asm!`, `core::arch`, `include_bytes!`, procedural macros, generators, `GlobalAlloc`.
- **Unknown** from the public sources: a stability policy, a formatter's canonical style for `.rt` (only `#[rattlefmt::skip]` appears), and whether the parsed `impl ?Trait` form has a meaning.

---

## Part II: AnTT

AnTT is the proof assistant in which Rattle's clauses, `specs/`, `proofs/` and `lemmas/` are written, and in which Rattle's own grammar, MIR semantics and backend theorem are stated. It is "a minimal Agda with some rough edges sanded off", over a Cartesian cubical type theory (`surface-syntax.md`). Its sections follow the same numbering; several are short because AnTT is a pure proof language.

### 1. Lexical structure

- **Unicode only, one spelling per token**: `→ λ × ≡ ↦ ⊔ 𝕀`, with no ASCII alternatives (no `->`, `\`, `forall`). `=` defines, `:` types, `.` ends a λ's binders.
- **A name is any run of non-space characters** other than `( ) { } ⦃ ⦄ . ; , @ " « »`. So `n+n` is one name: operators need spaces (`n + n`, `x ≡ y`, `[ 1, 2 ]`). `[` and `]` are name characters, so `[]` and `[[◌]]` are names, and the brackets of `elim`, systems and lists are free-standing tokens.
- **`◌` marks an operator's argument places**: `◌+◌`, `¬◌`, `∥◌∥₁`, `if◌then◌else◌`. An operator is infix only once a fixity is in scope; `◌+◌ a b` is its prefix form. `_` in a name marks nothing (`max_len`).
- **Escaped names**: `«in»`, `«package»`, `«0»`. `deriving` can't be a name even escaped.
- **Comments**: `-- line` and `{- block -}`. `{-# … #-}` is just a comment: no pragmas, no options.
- **Layout is Agda's offside rule**: `where`, `data … where`, `record … where`, `mutual` and `do` open blocks. There is no brace-and-semicolon alternative.
- **Separators follow OCaml**: an optional leading `|` before the first case of `elim` or a system; `;` between record fields and `,` between tuple components, list items and import lists, with an optional trailing one.
- **Naming style** (unenforced): types and modules UpperCamel, everything else snake case; a dash joins two names (`length-drop`, `mul-eq-zero`); `'` is the one prime.

**(real)** the reserved words, `antt/docs/primer-language.md` §4.1

```text
data record deriving module where use mod pub package open as
unfoldable abbrev axiom unfold unfolding ruleset mutual infix infixl infixr elim let in do
λ Type 𝕀 𝔽 coe fcoe tcoe hcom com
```

`from` is a word only at the start of an import line. The tactics (`rw rw⁻¹ simp search grw cc omega grind grind_qf hlevel assumption reify first_of`) and `cap V vin vproj in_s out_s` are ordinary names exported by the prelude `Prim`, so a definition of yours can shadow them. `instance`, `instances` and `pattern` act as marks before a signature. A Rattle clause must escape these words when they are parameter names: `«data»`.

### 2. Literals

**(sketch)** assembled from `surface-syntax.md` §2.1 and `primer-language.md` §4.1

```antt
three : ℕ
three = 3                 -- a numeral is checked against the expected type, never inferred
-- other numerals: 0x1f  0o37  0b1_1111  1_000   (hex, octal, binary; one `_` between two digits)
-- a byte is a numeral too: b'a' is 97, b'\n' is 10, b'\xEF' is 239
greeting : String
greeting = "aλ\n"         -- quoted text: a String, or a Char if one character (native extensions)
xs : List ℕ
xs = [ 1, 2, 3 ]          -- list sugar for 1 ∷ 2 ∷ 3 ∷ [], by the ◌∷◌ and [] in scope
pair : ℕ × ℕ
pair = (zero , suc zero)  -- tuple; three components make one flat triple
-- record { x = 1; y = 2 }   a record value      record {}   the empty record type and its value
-- tt  Prim's unit value     0  1  interval endpoints      Type 0  Type (ℓ + 1)  universes
```

A numeral can't stand in a pattern (`f zero`, not `f 0`), and quoted text is no pattern either. A numeral means that many successors of `zero` at a type shaped like ℕ, or a native literal at a type bound to a native extension.

### 3. Bindings and declarations

**(real)** `antt/docs/primer-language.md` §4.2–4.6 and `surface-syntax.md`

```antt
const' {ℓ κ} : {A : Type ℓ} {B : Type κ} → A → B → A    -- a mandatory signature; levels follow the name
const' a b = a                                          -- then clauses, or `name = term`

twice-half : ℕ → ℕ
twice-half n = let h : ℕ = half n in h + h              -- typed let … in

sum_of : record { x : ℕ; y : ℕ } → ℕ
sum_of p = let record { y = b; x = a } = p in a + b     -- a destructuring let

vlast {A} (x ∷ xs) = go x xs  where                     -- a where block: helpers with signatures
  go : {k : ℕ} → A → Vec A k → A
  go x []       = x
  go x (y ∷ ys) = go y ys

axiom pub choice {ℓ} : Ac {ℓ}                            -- (sketch) an axiom: a name and a type, no body
```

There is no type ascription `(e : T)`: a typed `let` or a helper serves. A name is visible only below its declaration. One module has one meaning per name, except constructors. Marks stand before a signature in the order `pattern unfoldable abbrev pub` or `axiom pub`, with `instance` first.

### 4. Functions

**(sketch)** from `surface-syntax.md` §1–2 and `primer-language.md` §4.1–4.3

```antt
id {ℓ} : {A : Type ℓ} → A → A          -- an implicit argument {x : A}
id x = x

λ x y. x + y                            -- lambda; a dot ends the binders
λ (x : ℕ). x                            -- typed binder
λ (a , b). a                            -- tuple pattern in a binder (irrefutable)
λ record { x = a; .. }. a               -- record pattern in a binder
f x y                                   -- application by juxtaposition
f {A = ℕ}                               -- an implicit argument given by name
id {1}   map {0, 1}                     -- level arguments: all or none, with commas
f ⦃o = e⦄                               -- an instance argument given explicitly
(x +◌)  (◌+ 1)                          -- operator sections
◌+◌ a b                                 -- an operator in prefix form
m >>= λ a. f a >>= λ b. g a b           -- a λ, let or do ending an application needs no parentheses
map (λ x. x) xs                         -- elsewhere it is parenthesized
```

Recursion is structural only, read from the text of each call; course-of-values recursion (`fib`, `half (suc (suc n))`) works through the derived `Below`; anything else uses fuel or `WellFounded.fix`. Mutual recursion is a `mutual` block. There are no default, optional or variadic arguments.

### 5. Types

**(sketch)** every type former

```antt
Type ℓ   Type (ℓ ⊔ κ)   Type (ℓ + 1)            -- predicative, non-cumulative universes; no Prop, no Set
(x : A) → B x   (x y : A) → B   A → B           -- dependent and plain functions
{x : A} → B   ⦃x : A⦄ → B                       -- implicit and instance binders (outer binders only)
(x : A) × B x × C x                             -- a flat n-ary Σ type: fields .0 .1 .2
A × B                                           -- sugar for record { 0 : A ; 1 : B }
record { x : A ; y : B x }                      -- a record type with no name (structural)
𝕀                                               -- the interval;  𝔽 cofibrations
(i : 𝕀) → A [ i = 0 ↦ a | i = 1 ↦ b ]           -- an extension type: paths, squares, cubes
[ φ ] → A                                       -- partial elements
A [ φ ↦ u ]                                     -- cubical subtype
a ≡ b                                           -- library: PathP (λ _. A) a b
V r A B e                                       -- univalence (in place of Glue)
⊥  ¬ A  A ⊎ B  A ↔ B  ∥ A ∥₁  Dec A  IsProp A  IsSet A   -- prelude and library
```

Generics are ordinary Π over `Type ℓ`; constraints are instance arguments (`⦃o : Ord A⦄ →`) or records passed explicitly. A type-level function is a definition into `Type ℓ`, usually marked `abbrev` so signatures can compute with it.

### 6. Data type declarations

**(real)** `antt/docs/surface-syntax.md` §1

```antt
data List {ℓ} (A : Type ℓ) : Type ℓ where       -- parameters left of the colon
  []  : List A
  ◌∷◌ : A → List A → List A

data Vec {ℓ} (A : Type ℓ) : ℕ → Type ℓ where     -- indices right of it
  []  : Vec A zero
  ◌∷◌ : {n : ℕ} → A → Vec A n → Vec A (suc n)

mutual                                          -- mutually inductive types
  data Even : ℕ → Type 0 where
    ezero : Even zero
    esuc  : {n : ℕ} → Odd n → Even (suc n)
  data Odd : ℕ → Type 0 where
    osuc  : {n : ℕ} → Even n → Odd (suc n)

data S¹ : Type 0 where                          -- a higher inductive type
  base : S¹
  loop : (i : 𝕀) → S¹ [ i = 0 ↦ base | i = 1 ↦ base ]   -- a path constructor

record Monoid {ℓ} (A : Type ℓ) : Type ℓ where    -- a nominal, non-recursive record
  infixl 7 ◌·◌
  ε     : A
  ◌·◌   : A → A → A
  assoc : (x y z : A) → (x · y) · z ≡ x · (y · z)
```

**(sketch)** more declaration forms (`primer-language.md` §4.3–4.5, §4.11; `surface-syntax.md` §2.2)

```antt
pub record Pointed : Type 1 where               -- fields are private unless marked pub
  pub carrier : Type 0
  pub point : carrier
record Pos : Type 0 where
  pub 0 as n : ℕ                                -- a numbered field, named n for later fields
  pub ok : 0 < n

instance abbrev nat_default : Default ℕ         -- an instance (looked up for ⦃d : Default ℕ⦄)
nat_default = record { value = zero }
pub instances ring = (ring_monoid, ring_group)  -- one name that brings several instances

pattern abbrev two+ : ℕ → ℕ                     -- **(real)** a named pattern
two+ n = suc (suc n)

pub ruleset nat_laws = (+-zero, +-suc, ← lemma)  -- a named list of lemmas for tactics
pub unfolding K = (f, g, h)                     -- a named unfolding list
infixl 6 ◌+◌                                    -- fixity declarations: infix / infixl / infixr N
```

Each data type gets derived equipment: `Y.no_confusion`, `Y.Below`, `Y.set_by_fields` and more. A type can't recur inside another type former (`node : List (Rose A) → Rose A` is `NestedRecursion`): declare the collection in a `mutual` block. There are no classes, no `constructor` lines, no copatterns and no `deriving`.

### 7. Patterns

**(sketch)** (`surface-syntax.md` §2.3, `primer-language.md` §4.5)

```antt
pred : ℕ → ℕ
pred zero    = zero                  -- constructor
pred (suc n) = n                     -- constructor with a variable
f _ = …                              -- wildcard
f (x ∷ xs) ys = …                    -- infix constructor; nested patterns
f {n} (x ∷ xs) = …                   -- bind an implicit by its own name;  {a = y}  under another
f ⦃o⦄ = …                            -- bind an instance argument
swap (a , b) = (b , a)               -- tuple pattern (irrefutable: η, not a match)
x_less_one record { x = suc a; .. } = a      -- record pattern with a rest
less_two (two+ n) = n                -- a pattern abbrev
room zero i = elim i [ ]             -- an absurd case: an empty elim
elim [ zero ↦ refl | suc (m → h) ↦ ap suc h ]   -- (m → h) names the induction hypothesis (elim only)
elim [ base ↦ base | loop i ↦ (loop ∙ loop) i ]  -- a path constructor's case binds its dimension
ℕ.zero                               -- a constructor qualified by its type
```

Clauses are tried top to bottom and the first match wins; a catch-all is checked once for each case it covers. A bare name that is a constructor (or `pattern abbrev`) in scope matches it; any other name binds a variable, including a typo or an unimported constructor. There are no as-patterns, dot patterns, numeral or string patterns, or `with`.

### 8. Expressions and control flow

**(real)** the three forms of `elim`, `primer-language.md` §4.5

```antt
pred : ℕ → ℕ
pred = elim [ zero ↦ zero | suc n ↦ n ]                       -- as a function

or_one : ℕ → ℕ
or_one n = elim n [ zero ↦ suc zero | suc m ↦ suc m ]         -- on a scrutinee: the goal is NOT refined

is_zero' : (n : ℕ) → Option (n ≡ zero)
is_zero' n = elim n as (λ x. Option (x ≡ zero)) [ zero ↦ some refl | suc m ↦ none ]   -- with a motive
```

**(real)** `do`, sugar for whatever `◌>>=◌` and `◌>>◌` are in scope, `primer-language.md` §4.6

```antt
two_ticks : State ℕ
two_ticks = do
  a ← tick                -- ◌>>=◌ tick (λ a. …)
  b ← tick
  λ s. (a + b, s)         -- the last statement is an expression

two_ticks' : State ℕ
two_ticks' = do a ← tick; b ← tick; λ s. (a + b, s)
```

`let x = e` inside `do` holds for the rest; `f (← t)` is a nested action, lifted before its statement. `unfold f g in e` reads one expression with definitions unfolded. There is no `if`, `match`, `with`, loop or early return: `cond c a b` and `ite d a b` are library functions, and a user's `if◌then◌else◌` is an ordinary operator.

### 9. Operators

There is no fixed operator table. Built in: application (tightest after projection: `h r.f` is `h (r.f)`), `→`, `×` (`infixr 2`), `λ`, `↦`, `=`, `:`. Every other operator is a definition with a declared fixity, and using an operator with no fixity in scope is an error.

**(real)** fixities declared in AnTT's libraries and Rattle's prelude (`antt/lib/src/{Logic,Path,Bool}.antt`, `antt/lib/native/src/Str.antt`, `antt/crates/antt-elab/prelude/Prim.antt`, `rattle/logic/generated/src/Prelude.antt`, `antt/README.md`)

| Fixity | Operators |
| --- | --- |
| `infix 0` | `◌↔◌` |
| `infixr 1` | `◌⊎◌` `◌∨₁◌` |
| `infixr 2` | `×` (built in), `◌≡⟨◌⟩◌` (equational chains) |
| `infix 3` | `¬◌`, `◌∎` |
| `infix 4` | `◌≡◌` `◌≢◌` |
| `infixr 5` | `◌∷◌` `◌++◌` (the README's and bench libraries' declaration; unverified for every library) |
| `infixl 30` / `35` | `◌\|\|◌` / `◌&&◌` |
| `infixr 30` / `infixl 31` | `◌∙◌` / `◌∙⁻¹◌` (path composition) |
| `infix 50` | `◌≤◌` `◌<◌` `◌>◌` `◌≥◌` `◌∣◌` |
| `infixl 65` | `◌+◌` `◌-◌` |
| `infixl 70` | `◌*◌` `◌/◌` `◌%◌` |
| `infixr 75` | `◌^◌` |

`→` is looser than all of these, so `A ↔ B → C` is `(A ↔ B) → C`. Signed integers in Rattle clauses use `◌+ℤ◌`, `◌<ℤ◌` and the like. A section leaves open the places it doesn't fill: `(x +◌)`.

### 10. Errors

AnTT has no exceptions. Impossibility is `⊥` with `absurd`; decisions are `Dec A` (`yes`/`no`) or `Option`. Unfinished work is a hole:

```antt
todo a b p = rw p ?rest          -- a named hole: prints its goal; the file is accepted only with --allow-holes
f x = ?                          -- an anonymous hole
f x = {! g x !}                  -- a probe: a hole that also says whether `g x` fits
f x = _                          -- not a hole: asks AnTT to infer a forced solution
```

The first is **(real)** from `skills/antt/SKILL.md`. Refusals are data with stable codes (`TypeMismatch`, `NotStructural`, `MissingCases`, `IndexEquationNotSolved`, `ScrutineeInCase`, `ResourceLimit`…), and exit statuses are 0 accepted, 1 refused, 2 wrong call, 3 a limit was met.

### 11. Effects, async and concurrency

None in the language. `do` is sugar over user-defined `◌>>=◌`, so a monad is a library (the `State` example in §8). Rattle's effects are AnTT predicates over runs and logs (Part I §15).

### 12. Ownership and memory syntax

None. Ownership in Rattle proofs is a separation logic defined as an AnTT library (`room`, `points`, `raw_bytes`, `own`, `shared`, `∗`, `⇛`), written with ordinary operators.

### 13. Modules and visibility

**(real)** `antt/docs/primer-language.md` §4.7–4.8 and `rattle/docs/REFERENCE.md`

```antt
from Prim.Native.Nat use ℕ, ◌+◌, ◌≤◌          -- items from a module
from Rattle.CRATE.specs.Sizes use IsSmall, limit as bound   -- rename with `as`
use Rattle.core.specs.Text.Utf8 as utf8         -- a module, used as utf8.encode
use std.Nat                                     -- then Nat.zero-add
from Basic use *                                -- a glob: only of a module below this one
pub from Basic use *                            -- re-export
unfoldable pub from M use f                     -- pass on the right to unfold f
pub mod Foo                                     -- src/Foo.antt is a module because its parent says so
mod _ {ℓ} {A : Type ℓ} (M : Monoid A) where     -- a section: parameters prepended to each declaration
  open M use ◌·◌, ε as unit                     -- fields of a record VALUE as names (never of a module)
mod X (G : Group) where …                       -- a named block, used as X.f
from M {ℓ} use f   use M {0} as N               -- apply a parametrized module
package.std.Nat.zero-add                         -- a path from the libraries, past local names
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where     -- a whole file as a parametrized module (Rattle's proof files)
```

Visibility is Rust's: private to a module and the modules below it unless `pub`; record fields are marked one by one; constructors share their type's. A library's root is `src/Lib.antt` with an `antt-project.json` (`"mounts"`, `"native-extensions"`, `"axioms"`). The prelude `Prim` is open in every file. There is no `hiding`, `open` of a module, `self`, `super` or `crate`.

### 14. Metaprogramming syntax

"Absent by design: … tactic scripts, macros and reflection, `with`, copatterns, `deriving`" (`antt/docs/overview.md`). What remains:

**(real)** controlled unfolding, `antt/docs/primer.md` §4.11 and `surface-syntax.md` §2.1

```antt
twice : ℕ → ℕ
twice n = n + n                      -- sealed: `twice 2` is stuck for everyone, its own file too

twice-zero : twice zero ≡ zero
unfolding twice                      -- this body may compute with twice
twice-zero = refl

abbrev pub larger : ℕ → ℕ → ℕ        -- unfolds everywhere
unfoldable pub f : A                 -- others may write `unfolding f`
lemma : … → unfold plus in (◌≡◌ {A = D (plus zero n)} e e)   -- unfold for one expression
```

**(real)** imported syntax from a host plug-in, `surface-syntax.md` §2.1

```antt
from Host.code use syntax ⟦◌⟧, function
lemma : P ⟦len⟧ ⟦*src⟧               -- the text between the delimiters is another language's
from R use syntax quote {◌}          -- a word before the pair: quote { … }
```

Proof by reflection is the `reify` tactic (§15). New tactics come only from Rust plug-ins of the host program.

### 15. Specification and proof syntax

All of AnTT is specification and proof: a proposition is a type, a proof is a term. Tactics are terms that stand where a proof is expected; each call elaborates to an ordinary kernel term.

**(real)** tactic calls, `antt/docs/surface-syntax.md` §1.6, §2.5 and `skills/antt/SKILL.md`

```antt
+_comm (suc k) n = rw (+-suc, +_comm k n) refl     -- rewrite the goal by a list of equations, then `refl`
lower h = rw +-zero at h                           -- rewrite a hypothesis
total_mono f g h = rw⁻¹ (total-tsub-add f g h) (le-add_left (total g) (total (f ∸ᶠ g)))   -- right to left
s3 = simp (+-suc, +-zero) refl                      -- rewrite with all equations until none fits
le-two k = search (≤_step, ≤_refl)                  -- apply lemmas backward;  search L depth 7 fits 2000
step = grw (via, mono_l, mono_r, upd_mono, ab) rest -- rewrite along a relation such as ≤ or ⊢
join = cc (q, p)                                    -- congruence closure
grows = omega                                       -- linear arithmetic over native numbers
size-mirror (node l x r) = omega (size-mirror l, size-mirror r)   -- recursive calls listed as facts
larger_is a b = grind                               -- arithmetic + equations + case splits + lemmas
find-returns-clause-miss known _ i found = grind (elements, known.loop-i.invariant i)
max = record { returns = λ known. elim known.if-x-y.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
grind_qf only (s.test, e)                           -- `only`: keep hypotheses out
⦃s = hlevel⦄                                        -- IsProp / IsSet / Discrete by structure
first_of (cc, grind)                                -- the next call if one is refused
t14 f x y = reify var                               -- read a goal into an expression type (proof by reflection)
ring (reify atoms) tt                               -- a solver proved in AnTT, called by reflection
```

**(real)** the cubical crib, `surface-syntax.md` §1.6

```antt
𝕀   0   1                                   -- the interval and its endpoints
i = 0    i = j    φ ∧ ψ    φ ∨ ψ    ∀ i. φ   -- cofibrations
[ i = 0 ↦ a | i = 1 ↦ b ]                   -- a system
λ i. e     p i                              -- path abstraction and application are λ and application
coe r s (i. A) a                            -- coercion along i.A from r to s
hcom r s a [ φ ↦ j. u ]                     -- homogeneous composition
com r s (i. A) a [ φ ↦ j. u ]               -- heterogeneous composition
V r A B e      vin r a b      vproj r v e   -- univalence
fcoe r s (i. X p e) a    tcoe r s (i. X p) a -- what coe computes to at an indexed data type
```

**(real)** a proof by hand in separation logic, a `do` block over a Rattle library's steps, `rattle/docs/BY_HAND.md` via [verification](verification.md#raw-pointers-separation-logic-by-hand)

```antt
main-by_hand G B x uses _ _ =
    implementing src.main [] (goal_contract main-contract none B x)
      (known_by G B.callees goals.main-uses uses) refl refl
      λ _ _ _ _ _. do
        _ ← reserving "byte" "storage" refl
        is_place ← learn [ "byte" ] (room_place _ _)
        storing "byte" refl itself
        …
        returning refl
```

**(sketch)** the shapes Rattle generates for a crate named `app` (`compiler/proving/derivation/README.md`, `REFERENCE.md`)

```antt
from Rattle.app.crate.needs use f-needs            -- a record type: one field per goal of f
from Rattle.app.crate.given use f-given            -- what Invariants.antt gives f
pub f {𝓁} : needs.f-needs {𝓁}                       -- all of f's goals
pub f-GOAL {𝓁} : f-GOAL-goal {𝓁}                    -- one goal
pub f-by_hand : goals.f                             -- the whole contract, by hand
pub from Rattle.core.specs.Lemmas.Auto use auto as default_tactic
abbrev pub f {𝓁} : f-given {𝓁, _}                   -- in proofs/Invariants.antt
f = record { loop-i = λ now. …; loop-i-measure = λ now. …; below-ghosts = record { limit = 5 } }
```

Axioms are `axiom NAME : T` (refused unless the project lists them; Rattle crates may only use library axioms, such as `Prim.Axiom.lem` and `Prim.Axiom.ac`).

### 16. Foreign interface

No in-language FFI. **Native extensions** (`nat`, `char`, `string`) give a data type a Rust representation the kernel calls and trusts, enabled per project (`"native-extensions": ["nat"]`, `--allow-native-ext`). **Host plug-ins** in Rust supply modules, imported syntax and tactics. Rattle is such a host.

### 17. Language-specific forms

- **Paths are functions from the interval**: `refl = λ i. a`, `ap f p = λ i. f (p i)`, `fun_ext h = λ i x. h x i`. Equality `≡` is a library definition over extension types.
- **Higher inductive types** with path constructors give quotients (`◌/◌` with `cls`/`eq`) and truncations (`∥◌∥₁`).
- **Sealing**: every definition is opaque unless marked, so the `unfolding` line is the everyday tool.
- **Habits to drop** (`skills/antt/SKILL.md`): `by omega` → `omega`; `rw [a] at h` → `rw a at h`; `sorry` → `?name`; `->` → `→`; `fun x => e` → `λ x. e`; `rfl` → `refl`; `∧` → `×`; `∃` → `(x : A) × P x` or its truncation; `p.1` → `p.0`; `(e : T)` → `let x : T = e in …`; `match` → clauses or `elim`; `if c then a else b` → `cond c a b`; `postulate` → `axiom`.

### 18. A complete file

**(real)** `skills/antt/SKILL.md`, "A worked file", abridged

```antt
from Prim.Native.Nat use suc, zero, ℕ, ◌+◌, ◌<◌, ◌≤◌
from native.Bool use leb
from native.Nat use add_assoc, zero-add
from std.Bool use Bool, cond, false, true
from std.List use List, [], ◌++◌, ◌∷◌
from std.Logic use inl, inr, ◌⊎◌
from std.Path use ap, refl, sym, ◌∙◌, ◌≡◌

data Tree {ℓ} (A : Type ℓ) : Type ℓ where
  leaf : Tree A
  node : Tree A → A → Tree A → Tree A

-- A function by clauses. Levels stand after the name, in the signature only.
size {ℓ} : {A : Type ℓ} → Tree A → ℕ
size leaf = 0
size (node l x r) = suc (size l + size r)

mirror {ℓ} : {A : Type ℓ} → Tree A → Tree A
mirror leaf = leaf
mirror (node l x r) = node (mirror r) x (mirror l)

-- Induction is recursion. `unfolding` opens definitions, also those of this file.
mirror-mirror {ℓ} : {A : Type ℓ} (t : Tree A) → mirror (mirror t) ≡ t
unfolding mirror
mirror-mirror leaf = refl
mirror-mirror (node l x r) = rw (mirror-mirror l, mirror-mirror r) refl

-- No tactic does induction: list the recursive calls as facts.
size-mirror {ℓ} : {A : Type ℓ} (t : Tree A) → size (mirror t) ≡ size t
unfolding size mirror
size-mirror leaf = refl
size-mirror (node l x r) = omega (size-mirror l, size-mirror r)

-- `elim` is the match expression. `(r → ih)` names the induction hypothesis.
sum : List ℕ → ℕ
sum = elim [ [] ↦ 0 | x ∷ (r → ih) ↦ x + ih ]

sum-append : (xs ys : List ℕ) → sum (xs ++ ys) ≡ sum xs + sum ys
unfolding sum
sum-append [] ys = sym (zero-add (sum ys))
sum-append (x ∷ xs) ys = simp (sum-append xs ys, add_assoc)

record Span : Type 0 where
  lo : ℕ
  hi : ℕ
  ordered : lo ≤ hi

widen : Span → Span
widen s = record s { hi = s.hi + 1; ordered = omega s.ordered }

-- Σ is `×` with a binder. It is flat: the fields are .0 .1 .2
between : (a b : ℕ) → a + 2 ≤ b → (m : ℕ) × (a < m) × (m < b)
between a b h = (a + 1, omega, omega)

-- To split on a computed value and keep the equation, pass it and `refl` to a helper.
zero_or_suc : (f : ℕ → ℕ) (n : ℕ) → (f n ≡ 0) ⊎ ((m : ℕ) × (f n ≡ suc m))
zero_or_suc f n = go (f n) refl
  where
    go : (k : ℕ) → f n ≡ k → (f n ≡ 0) ⊎ ((m : ℕ) × (f n ≡ suc m))
    go zero e = inl e
    go (suc m) e = inr (m, e)
```

### 19. Syntax that changed recently or is unstable

- AnTT is "three months old, both kernels and the elaborator's core are days old" (`antt/docs/overview.md`); no versioned releases.
- **Imports**: older text writes `use M.{a, b}` and `use (M t).{a}`; "Those are still read: write the new forms" (`from M use a, b`, `from M t use a`).
- **Numerals**: the design first had no term-level numerals (Q1); "superseded": numerals are check-only, by the expected type.
- **Anonymous record types**: first ruled out (Q7), then "reversed": `record { x : A ; y : B x }` is a type and `×` is sugar for it.
- **`rw` limits** "in this version": no occurrence selection, no rewriting at type positions in `simp`, `NotYetSupported` under stuck cubical operations.
- `elim` and `record` as layout keywords were "considered and not made the default".

---

## Sources

Repository `anthropics/rattle` at commit `3237c1496bb7566637d2bacf51c67d8c984d4e56` (2026-12-17), read-only clone. Nothing was built or run.

- **Rattle grammar and lexer**: `rattle/compiler/syntax/README.md`; `specs/Grammar.antt`, `specs/Grammar/{Items,Expressions,Patterns,Types,Words}.antt`, `specs/Operators.antt`, `specs/Tokens.antt`, `specs/Literals.antt`, `specs/Lookahead.antt` (clause keywords), `specs/Hints.antt`; `src/escapes.rt`
- **Rattle docs**: `rattle/docs/GUIDE.md`, `REFERENCE.md`, `MACROS.md`, `BY_HAND.md`, `THREAT_MODEL_DETAILS.md`; `rattle/compiler/proving/statements/README.md` (clauses, `spec`, levels, closures, traits); `rattle/compiler/proving/derivation/README.md`; `rattle/compiler/body/README.md` (`do … finally`); `rattle/compiler/backend/abi/ffi/README.md`; `rattle/logic/assembly/README.md`; `rattle/library/core/README.md` ("Reading a contract"); `rattle/tests/dialect/README.md`; `rattle/tests/runner/README.md`
- **Rattle source read for attributes and options**: `rattle/compiler/resolve/src/attributes.rt`, `collect/options.rt`; `rattle/logic/generated/src/Prelude.antt`
- **Programs**: `rattle/tests/programs/{cat,blocks,vec/vec,separate/a,orders,allowing/reading}`, `tests/language/hidden/app/src/branches.rt`, `tests/language/macros/**`; `library/core/src/{ptr,alloc/allocator,clone}.rt`, `library/alloc/src/pin.rt`, `library/std/src/net/dns/settings.rt` (searched for forms)
- **AnTT**: `antt/docs/surface-syntax.md` (read in full), `primer-language.md` §4.1–4.11, `primer-tactics.md` (headings, `first_of`), `primer.md` (headings); `antt/lib/src/{Logic,Path,Bool}.antt`, `antt/lib/native/src/Str.antt`, `antt/crates/antt-elab/prelude/Prim.antt` (fixities)
- **Skills**: `skills/rattle/SKILL.md`, `skills/rattle/references/errors.md`, `skills/antt/SKILL.md`
- **This folder**: [type-system](type-system.md), [verification](verification.md), [effects](effects.md), [memory](memory.md), [metaprogramming](metaprogramming.md), [runtime](runtime.md), [tooling](tooling.md)
