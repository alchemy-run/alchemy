# Vale: syntax

Describes Vale as implemented on the `ValeLang/Vale` main branch (last code commits May 2024; last release 0.2.0, May 2022), plus the public surface of its successor Valen (`valen-lang/Valen`, last commit 18 October 2026). Vale has no formal grammar or language reference; this page was checked against the [Vale language guide](https://vale.dev/guide/introduction) (site source `github.com/Verdagon/Site`), the compiler's hand-written lexer and parser (`Frontend/LexingPass/.../Lexer.scala`, `LexingIterator.scala`, `Frontend/ParsingPass/.../{Parser,ExpressionParser,PatternParser}.scala`, `templex/TemplexParser.scala`, `Utils/.../Keywords.scala`), the builtins and stdlib sources, and the compiler's test programs. Valen was checked against its Rust parser (`src/lexing/lexer.rs`, `src/parsing/*.rs`, `src/keywords.rs`), its examples and the author's 2026 posts.

Labels: **(real)** = copied or lightly abridged from the cited source; **(sketch)** = composed for this page from documented or parser-accepted forms, not compiled; **(unverified)** = the parser accepts it or a doc mentions it, but no test or example shows it type-checking. Status, as elsewhere in this folder: **Implemented**, **Prototype**, **Design only**. Unmarked forms are Implemented on main. Where the guide and the main-branch parser disagree, the parser wins and the difference is noted.

**Part I — Vale**: [1](#1-lexical-structure) · [2](#2-literals) · [3](#3-bindings-and-declarations) · [4](#4-functions) · [5](#5-types) · [6](#6-data-type-declarations) · [7](#7-patterns) · [8](#8-expressions-and-control-flow) · [9](#9-operators) · [10](#10-errors) · [11](#11-effects-async-and-concurrency) · [12](#12-ownership-and-memory-syntax) · [13](#13-modules-and-visibility) · [14](#14-metaprogramming-syntax) · [15](#15-specification-and-proof-syntax) · [16](#16-foreign-interface) · [17](#17-language-specific-forms) · [18](#18-a-complete-file) · [19](#19-syntax-that-changed-recently-or-is-unstable) · **Part II — [Valen](#part-ii-valen)** · [Sources](#sources)

# Part I: Vale

## 1. Lexical structure

### Comments

**(sketch, from `LexingIterator.consumeComments`)**

```vale
// line comment, to end of line
/// also a line comment (used by convention for notes in the compiler's own tests)
x = 3; «this is a comment too»   // chevron comment: «…», used by the guide for footnote markers
struct Human { ... }             // `...` is lexed as a comment: placeholder bodies parse
bases List<Base> = …;            // the single character `…` in an expression parses as the int 0
```

There is no block comment (`/* */`) and no doc-comment syntax. A function body of `{ ... }` therefore parses as an empty body.

### Identifiers and naming

```vale
ship   numWings   num_rows   Spaceship   __vbi_panic   T   r'      // letters, digits, `_`
func +(a int, b int) int { ... }         // operator symbols are function names (see §9)
tup.0   arr.3                            // digits after `.` name tuple members / array elements
```

Identifiers are case-sensitive; conventions are `lowerCamel` or `snake_case` for functions and locals and `UpperCamel` for types. Nothing in the parser enforces case. A word immediately followed by `'` is a region name (`r'`, `a'`, §12).

### Layout

Whitespace-insensitive and brace-delimited. Statements end with `;`; the last expression of a block without `;` is the block's value. **Binary operators must have whitespace on both sides** (`a + b`, not `a+b`): the parser reports `NeedWhitespaceAroundBinaryOperator` otherwise. `set` must be followed by a space to start a mutation. Generic brackets `<…>` after a name are lexed as an "angled" group (`List<int>`), distinct from the `<` operator, which needs surrounding spaces.

### Keywords

Vale has no reserved-word table: the lexer and parser recognise each word only in the position where it has meaning, so all of these are contextual. Collected from `Keywords.scala`, `Lexer.scala` and the parsers:

```text
declarations   func funky struct interface impl for where import export as region
attributes     exported extern abstract pure additive linear weakable sealed
               #DeriveStructDrop #!DeriveStructDrop #DeriveInterfaceDrop #!DeriveInterfaceDrop
               #DeriveAnonymousSubstruct #!DeriveAnonymousSubstruct
parameters     virtual self pre
statements     if else while foreach in parallel break return set destruct unlet block unsafe
expressions    and or not true false _
type words     imm mut vary final own borrow weak share inl heap ro rw
rune types     Int Ref Kind Region Prot RefList Ownership Variability Mutability Location
builtin types  int i8 i16 i32 i64 u8 u16 u32 u64 float bool str void __Never
```

`funky` is accepted by the lexer as a synonym of `func` (purpose undocumented, **unverified**). There is no `let`, `var`, `const`, `match`, `continue`, `enum`, `class`, `trait`, `try`, `async` or `await`; `match` appears only in the guide's planned features.

## 2. Literals

### Numbers

**(sketch, from `Lexer.lexNumber`)**

```vale
42            // int: 32-bit signed
-7            // a `-` directly before the digits is part of the literal
42i64         // width suffix: i followed by a bit count → i64
200096i64
7i8   7i16   7i32
3.14          // float
0.5
```

Integers are decimal only: no `0x`, `0b`, `0o`, no `_` separators, no unsigned suffix (the `u8`…`u64` type names exist, but the lexer only reads `i<bits>`). A float with an `f` suffix reaches `vimpl()` (unimplemented). `arr.2.1` reads as two member accesses, not the float `2.1`.

### Strings

**(sketch, from `Lexer.lexString`; interpolation is real, guide Structs)**

```vale
"Hello world!"
"Fuel was {fuel}."                   // interpolation: any expression inside { }
"{a} + {b} = {a + b}"
"escapes: \n \t \r \\ \" \/ \{ \} \u001b"   // \u takes exactly four hex digits
"""
multi-line string; a { at end of line is a literal brace
  if true {
    3 + 4
  }
"""
"""
  if true {\
    3 + 4
  }
"""                                  // {\ at end of line interpolates across the newline: "if true 7"
```

`str` is immutable. There are no character literals, raw strings or byte strings. Interpolation converts with `str(x)` overloads; `"Babylon " + tup.0` (concatenation with an `int`) works through `+(str, int)` in the stdlib.

### Booleans, void, tuples, arrays

```vale
true   false
()                    // empty tuple
(5, true, 42)         // tuple; members named 0, 1, 2: tup.0
(true,)               // one-element tuple (trailing comma)
(x)                   // parenthesised expression, not a tuple
[#](3, 4, 5)          // static-sized mutable array, from values (size inferred)
#[#](23, 31, 37)      // static-sized immutable array (leading #)
[#5](i => i * 2)      // static-sized, size 5, filled by a function of the index
[]int(n)              // runtime-sized mutable array: element type, capacity; push to fill
[](n, x => x * 5)     // runtime-sized, n elements from a generator
#[](5, x => x)        // runtime-sized immutable array
```

**(real, compiler tests `arrays/ssaimmfromvalues.vale`, guide Collections)**. The guide's `[#5][0, 2, 4, 6, 8]` (values in square brackets) does not match the main-branch parser, which takes values in parentheses (**unverified** whether 0.2 accepted it). There are no list, map, set, record, regex, duration or symbol literals; `List<int>()`, `HashMap<…>(…)` are constructor calls.

### Ranges

```vale
range(0, 3)           // stdlib function: 0, 1, 2 (end exclusive); Implemented
0..num_rows           // `..` parses as a range expression (RangePE) (unverified that it type-checks;
                      // the compiler's own benchmarks keep it in /// comments)
```

## 3. Bindings and declarations

**(real, guide Introduction)**

```vale
x = "world!";              // declare a local; type inferred
a str = "world!";          // with an explicit type after the name
set x = "Antarctica!";     // reassign: `set` is required
set ship.name = "Raza";    // reassign a member (the member must be varying, see §6)
set arr[i] = arr[i] * 2;   // reassign an element; `set` returns the old value
[a, b, c] = makeVec();     // destructure (§7)
Vec3[d, e, f] = makeVec(); // destructure with the struct name
_ = compute();             // discard
unlet x;                   // remove a local from scope without using it (unverified semantics)
```

There is no `let`, `let mut`, `var` or `const` (`let` and `let mut` were removed in 0.2, [on-removing-let-let-mut](https://verdagon.dev/blog/on-removing-let-let-mut)). Every local can be reassigned with `set`. `x = …` with a name already in scope is parsed as a new declaration; whether the checker allows redeclaring or shadowing is not documented (**unverified**). Scopes are blocks. There are no global variables or constants in the language; values at top level are only `func`, `struct`, `interface`, `impl`, `import` and `export`.

## 4. Functions

### Definitions

**(real, guide Functions; `programs/functions/overloads.vale`)**

```vale
func add2(x int) int {
  return x + 2;
}
func add2(x int) int { x + 2 }            // last expression is the result
func greet(name str) { println(name); }   // no return type: void
exported func main() { ... }              // `exported`: callable from C / the OS; main must be exported
func bork(a int, b int) int { return +(a, b); }
func bork(a str, b str) str { return +(a, b); }   // overloading by parameter types
func panic(msg str) __Never { ... }       // __Never: does not return (bottom type)
func lock<T>(weak &&T) Opt<&T>;           // declaration without body (with extern or abstract)
```

Every parameter needs a type in a named function (`LightFunctionMustHaveParamTypes`). There are no named, optional, default or variadic parameters (variadic spread was designed, §14). The return type follows the parameter list with no arrow.

### Parameters

```vale
func foo(s &Spaceship) { ... }            // borrow: caller passes &ship
func foo(s Spaceship) { ... }             // owned: caller moves the value in
func foo(s &&Spaceship) { ... }           // weak reference
func launch(virtual ship &IShip);         // virtual: the dispatching parameter (§6)
func refuelB(Vec3[x, y, z], len int) Vec3 { ... }   // destructuring parameter (Design only, guide notest)
```

### Lambdas and closures

**(real, guide Functions; `programs/lambdas/*.vale`; `migrate.vale`)**

```vale
add2 = (x int) => { x + 2 };          // typed parameter
add2 = (x) => { x + 2 };              // untyped: a generic lambda
f = x => x * 5;                       // one bare parameter; body may be an expression
g = { println("Launching!"); };       // a bare block is a zero-parameter lambda
h = { _ * 42 };                       // `_` is the implicit ("magic") parameter
drop_into(arr, &(e) => { set sum = sum + e.fuel; });   // lambdas may `set` captured locals
a = [#5](&{_ * 42});                  // passed by reference: &{ … }
return ({ ({ a })() })();             // immediately invoked
```

A lambda's type is an anonymous struct with a `__call` function. Any struct becomes callable by defining `__call`:

```vale
struct MyIntIdentity {}
func __call(this &MyIntIdentity, i int) int { i }    // (real, programs/arrays/rsamut.vale)
```

### Calls, UFCS, infix calls

```vale
split("Hail Hydra!", " ")             // plain call
"Hail Hydra!".split(" ")              // UFCS: same call (guide Functions)
a.f(3).g(true).h("Yendor")            // = h(g(f(a, 3), true), "Yendor")
longerShip<Firefly>(&a, &b)           // explicit generic arguments
a.getOr<int>(12)                      // generic arguments on a method call
3 bork 3                              // infix call: any identifier between operands = bork(3, 3)
map.len() should_equal 5              // (real, stdlib hashmap test)
(rand_int mod 2i64) == 0i64           // `mod` is an ordinary function used infix
+(a, b)                               // operators are callable by name
```

A method call on a local lends it implicitly (`ship.getFuel()` passes `&ship`); wrapping the receiver in parentheses passes the value itself, moving an owned local: `(ship).drop()`, `(ship).destroyShip(true)`, `(suite).finish()`.

### Recursion

Ordinary; no `rec` keyword, no tail-call guarantee documented. Mutual recursion between top-level functions needs no forward declarations.

## 5. Types

### Annotations and primitives

```vale
a str = "x";                   // local
func f(x int, y float) bool    // parameters and result
int      // 32-bit signed ("for compatibility and performance reasons", guide Externs)
i64 i32 i16 i8                 // signed widths
u64 u32 u16 u8                 // names exist in Keywords.scala; no literal form (unverified usage)
float    // floating point (width undocumented)
bool  str  void
__Never  // bottom type: panic returns it
```

### Reference kinds on a type

**(sketch, from `TemplexParser.parseInterpreted`; guide References)**

```vale
Ship          // owning reference (for a mutable struct); for imm types: shared value
&Ship         // borrow: non-owning, generation-checked, writable, aliasable
&&Ship        // weak: lock() gives Opt<&Ship>; target must be `weakable`
^Ship         // explicitly owning / heap (Design only as a location marker)
@MyList       // explicitly shared (immutable) reference (real, programs/virtuals/ordinarylinkedlist.vale)
r'Ship        // in region r (Prototype, §12)
&r'[][]bool   // a borrow into region r
```

### Composite types

```vale
(int, bool, str)          // tuple type; builtins provide tup0…tup2 on main (variadic tuples disabled)
[]int                     // runtime-sized mutable array
#[]int                    // runtime-sized immutable array
[#5]int                   // static-sized array of 5
#[#5]int                  // static-sized immutable
[]<imm>E                  // mutability as a generic argument (real, builtins arrays.vale)
[#S]<M, V>E               // static array with mutability M and variability V parameters
Array<mut, int>           // the named form of a runtime-sized array
List<int>   HashMap<int, int, IntHasher, IntEquator>    // stdlib generics
?&Spaceship               // optional borrow, as written in the guide = Opt<&Spaceship> (unverified parser support for `?`)
Opt<int>   Result<int, str>
func(&F, int)int          // a function "prototype" type, used in where-clauses
```

There are no union types, intersection types, literal types, structural record types or type aliases. Planned variants `(str|int)` are Design only.

### Generics, constraints, kinds

**(real, guide Generics; version-0.2 release notes; builtins)**

```vale
func longerShip<T>(a &T, b &T) &T { ... }               // type parameter
struct Flock<T> { ships List<T>; }
struct Vec<N Int, T> { elements [#N]T; }                // typed rune: N is an integer
func clone<T>(self &List<T>) List<T> where func clone(&T)T { ... }   // concept-function bound
func drop<T>(self XSome<T>) void where func drop(T)void { ... }
struct Some<T> where T Ref { value T; }                 // rune-type rule in where
func Array<M Mutability, E, G>(n int, generator G) []<M>E
where M Mutability = mut,                               // default / equality rule
      func(&G, int)E,                                   // G is callable with an int
      func drop(G)void
interface IFunction1<M Mutability, P1 Ref, R Ref> M { ... }   // mutability given by a parameter
func len<M Mutability, V Variability, S Int, E>(arr &[#S]<M Mutability, V>E) int;
struct Tup<T RefList> { _ ..T; }                        // type-list parameter (0.2 only; disabled on main)
```

Generic parameter kinds ("rune types"): a type (default), `Int`, `Ref` (a type with its ownership), `Kind` (a type without ownership), `Region`, `Prot` (a function prototype), `RefList`, `Ownership`, `Variability`, `Mutability`, `Location`. Values for them: `own borrow weak share`, `vary final`, `imm mut`, `inl heap`, integers, `true`/`false`, strings. Generic arguments are usually inferred at calls. There are no higher-kinded parameters, associated types or type-level functions.

## 6. Data type declarations

### Structs

**(real, guide Structs; `programs/structs/*.vale`)**

```vale
struct Spaceship {               // mutable by default; constructor Spaceship(name, numWings) generated
  name str;
  numWings int;
}
struct Carrier {
  hp int;                        // final member: cannot be `set`
  interceptors! int;             // `!` after the name: varying member, may be `set`
}
struct Vec3 imm {                // immutable: deeply immutable, shared, gets println/str/hash/==
  x int; y int; z int;
}
weakable struct Base { name str; }        // may be pointed at by &&Base
exported struct Ship { fuel int; }        // visible to C (generated header)
#!DeriveStructDrop struct Token { }       // no derived drop: linear
linear struct Transaction { ... }         // the same, keyword form (main only, unreleased)
struct Flock<T> { ships List<T>; }        // generic
struct Node { label str; parent ?&Node; children List<Node>; }   // (sketch) back-pointer member
```

Custom constructors are functions with the struct's name. Inside one, `self.member = …` constructs field by field, or it returns another constructor call. **(real, `programs/structs/constructor.vale`; guide Structs)**

```vale
func Marine() Marine {
  self.hp = 10;
  self.cool = true;
}
func Spaceship() Spaceship {
  Spaceship("Serenity", 2)
}
```

Main-branch checker: `set v.x = …` on a member declared without `!` fails with `Cannot mutate final member 'x' of container Vec3` (`CompilerMutateTests.scala`). The guide's "Modifying Struct Members" example (`name str;` then `set ship.name = "Raza"`) predates this rule (**unverified** in which release the `!` became required). An `imm` struct cannot have varying or mutable members: `Immutable struct ("Vec3") cannot have varying member ("x").`

### Interfaces and impls

**(real, guide Interfaces; builtins `opt.vale`; `programs/genericvirtuals/getOr.vale`)**

```vale
interface Bipedal {                              // open interface: any struct may implement it
  func hop(virtual b &Bipedal) void;             // method declared inside the body
  func skip(virtual b &Bipedal) void;
}
struct Human { ... }
func hop(h &Human) { ... }                       // implementations are overloads on the struct
func skip(h &Human) { ... }
impl Bipedal for Human;                          // declare the subtype relation

sealed interface XOpt<T Ref> { }                 // sealed: only structs in this file may implement
impl<T> XOpt<T> for XSome<T>;                    // generic impl
abstract func getOr<T>(virtual opt &XOpt<T>, default &T) &T;   // abstract method declared outside
func getOr<T>(opt &XSome<T>, default &T) &T { return opt.value; }

interface IFunction1<M Mutability, P1 Ref, R Ref> M { ... }    // mutability after the name
sealed weakable interface IUnit { func getHp(virtual self &&IUnit) int; }
#!DeriveInterfaceDrop sealed interface Opt<T> where T Ref { }  // suppress the derived drop
```

Open interfaces may not declare abstract methods outside the body ("Open (non-sealed) interfaces can't have abstract methods defined outside the interface."). An **open interface constructor** builds an anonymous implementation from lambdas:

```vale
x = IShip({ println("Launching!"); });    // (real, guide Interfaces)
x.launch();
```

Upcasting is implicit (`ship Ship = FireflyShip("Serenity");`); downcasting is `ship.as<FireflyShip>()`, returning `Result<FireflyShip, Ship>`.

Planned and not shipped (guide "Planned Features"): methods written as `func hop(self) void;`, `impl Bipedal { … }` inside a struct, `interface MaybeInt sealed { }` (the shipped form puts `sealed` first), sealed interface constructors `MaybeInt(7)`, and shortcalling `foo((7))`.

### Enums, ADTs, objects, deriving

No `enum`, GADTs or inductive types: sum types are sealed interfaces plus structs (above). No classes or objects beyond structs and interfaces. "Deriving" is the fixed set of compiler-generated members (constructor, `drop`, `as`, `lock`, and for `imm` structs `println`, `str`, `hash`, `==`), switched off by the `#!Derive…` attributes (§14).

## 7. Patterns

Patterns appear on the left of `=`, in `foreach … in`, and (designed) in parameters and `match`. **(real, guide Patterns; `PatternParser.scala`)**

```vale
a = 3 + 4;                       // variable
a int = 3;                       // variable with a type
_ = f();                         // wildcard: discard
[d, e, f] = makeVec();           // destructure an owned struct or tuple, in member order
Vec3[d, e, f] = makeVec();       // with the type name
[name, fuel] = s;                // destroys s: the "move destructure" that frees a linear struct
[] = row;                        // destructure a member-less value (here: an emptied array)
[[a1, a2], [a3, a4]] = s;        // nested (real, programs/pure/pure_block_read_ssa.vale)
[r, set rand] = RandInt(rand);   // `set` inside a pattern assigns an existing local
foreach [i, x] in l.entries() { … }   // destructuring in a loop
destruct ship;                   // statement form: destroy without binding members
```

Not implemented: literal patterns, constructor patterns with case selection, or-patterns, guards, as-patterns, range patterns, type-test patterns and the `match` expression. The guide's planned forms **(Design only, guide Patterns)**:

```vale
match inputInt() {
  1 { println("One!"); }
  2 { println("Two!"); }
  _ { println("Other!"); }
}
match serenity {
  Firefly(name) { println("Firefly name " + name); }
  Raza(name, fuel) { println("Raza name " + name); }
}
if ((o) = lock(ship.origin)) { ... }     // conditional destructure, "in future versions"
```

## 8. Expressions and control flow

### `if`

**(real, guide Introduction and Collections; `programs/if/*.vale`)**

```vale
if i == 1 {
  break;
}
if (not maybeOrigin.isEmpty()) { ... } else { ... }   // parentheses optional
new_walkable =
  if num_walkable_neighbors < 4 { false }
  else if num_walkable_neighbors > 4 { true }
  else { old_map[row_i][col_i] };                     // `if` is an expression
return if (a <= b) { a } else { b };
```

Both branches must have the same type ("If branches return different types: …") unless one does not return (`return`, `panic`). Conditions must be `bool`. There is no ternary operator.

### Loops

```vale
while i < l.len() {               // while
  set i = i + 1;
}
foreach x in l { println(x); }    // over lists, arrays, ranges, hash maps
foreach [i, x] in l.entries() { … }
foreach x in range(0, 3) { … }
results = foreach i in range(0, 10) { i };   // foreach is an expression: collects body values (real, programs/while/foreach.vale)
break;                            // leave the innermost loop
pure foreach x in big { … }       // the body may not modify outside data (Prototype)
parallel foreach i in range(0, 5) { … }   // parsed; `parallel` is ignored today (Design only)
```

There is no `continue`, no labelled break, no `loop`, no `for (init; cond; step)`, and no comprehension syntax beyond `foreach` as an expression. `break` and `return` are statements, not expressions (`CantUseBreakInExpression`, `CantUseReturnInExpression`).

### Blocks and early return

```vale
res = block { x = s[0]; x[0] };   // explicit block expression
pure block { … }                  // freeze pre-existing data inside (Prototype)
unsafe block { … }                // parses; Design only (§12)
return x;                         // early return; `;` required
{ println("hi"); }                // a bare block in expression position is a lambda, not a scope
```

No do-notation, `with`, or `let … in` forms exist. Pipelines are written with UFCS chains (`a.f().g()`) and the map-call operator (§9).

## 9. Operators

### Precedence and associativity

From `ExpressionParser.getPrecedence` and `descramble` (binary levels are left-associative; higher binds tighter):

| Level | Operators | Notes |
| --- | --- | --- |
| suffix (tightest) | `f(args)` `f<T>` `x.name` `x.0` `x*.f()` `x[i]` `x..y` | calls, generic args, member/method access, map-call, indexing, range |
| prefix | `not x` `&x` `&&x` `^x` `r' x` | `not` applies to the following data element; `&`/`&&` lend/weaken; `^` own (heap); region prefix transmigrates (Design only) |
| 5 | `*` `/` | |
| 4 | `+` `-` | |
| 3 | any identifier used infix: `a mod b`, `x should_equal y`, `3 bork 3` | "so we can have 3 mod 2 == 1" (parser comment) |
| 2 | `==` `!=` `<` `<=` `>` `>=` `===` `<=>` | `===`: same instance; `<=>`: three-way compare; not chainable (`a < b < c` is `(a < b) < c`) |
| 1 (loosest) | `and` `or` | short-circuit; the same level, so mix them only with parentheses |

```vale
x + y * 2            // x + (y * 2)
a - b - c            // (a - b) - c
3 mod 2 == 1         // (3 mod 2) == 1
row_i != neighbor_row_i or col_i != neighbor_col_i
not (a == b)
-(x)                 // unary minus is the function `-` with one argument; `-5` is a literal
```

There are no bitwise operators, `%`, `**`, compound assignments (`+=`), increment operators or a ternary. Assignment is the `set` statement, not an operator.

### User-defined operators

Operators are overloadable functions named by their symbol; only the fixed symbol set above exists, but any identifier works infix at level 3. **(real, builtins `arith.vale`, `sameinstance.vale`; `programs/readwriteufcs.vale`)**

```vale
func +(left int, right int) int { return __vbi_addI32(left, right); }
func -(x int) int { return __vbi_negateI32(x); }        // unary
func !=<T>(a &T, b &T) bool where func ==(&T, &T)bool { return not (a == b); }
extern("vale_same_instance")
func ===<T>(left &T, right &T) bool;
func +(s str, sett &HashSet<int, IntHasher, IntEquator>) str { ... }   // (real, stdlib hashset test)
```

### Map-call

```vale
ships*.launch()      // `*.` parses as a "map call" (MethodCallPE with isMapCall) (unverified semantics)
```

## 10. Errors

**(real, builtins `result.vale`, `panicutils.vale`; guide Interfaces)**

```vale
func board(ship &Ship) Result<int, str> {
  if ship.full { return Err<int, str>("full"); }    // errors are values
  return Ok<int, str>(ship.load);
}
r.is_ok()   r.is_err()
v = (r).expect("message");        // consume: Ok value, or panic with the message
e = (r).expect_err("message");
fireflyShip = ship.as<FireflyShip>().expect();   // downcast returns Result
o = lock(weak);  o.isEmpty();  o.get();          // Opt<T>
panic("Called get() on a None!");                // prints, then exit(1); returns __Never
```

There is no exception mechanism, no `throw`/`try`/`catch`, no `?` operator (the roadmap's "Bail" is "later"), no `defer` or `finally`, and no `assert` keyword (`vassert` is the compiler's own Scala helper; tests use stdlib functions such as `should_equal`, which panic). A panic runs no `drop` and no Higher-RAII destroyer.

## 11. Effects, async and concurrency

```vale
pure func makeSpaceship() Spaceship { … }        // may not modify pre-existing data (Prototype)
pure block { … }                                 // the same for a block (Prototype)
parallel foreach i in range(0, 5) { pow(i, exponent) }   // parsed, runs sequentially (Design only)
```

No effect declarations, handlers, `async`/`await`, generators, spawn, channels, actors or cancellation syntax exist. Designed and not built **(real, guide Regions, marked notest; Design only)**:

```vale
mutex = Mutex(a' makeGame());     // a regioned object wrapped in a mutex
roLock = mutex.rlock();           // many readers
rwLock = mutex.rwlock();          // one writer
drop(rwLock);
```

## 12. Ownership and memory syntax

### Owning, lending, moving

**(real, guide Structs and References)**

```vale
ship = Spaceship("Serenity", 2);  // ship owns the Spaceship
r = &ship;                        // lend: non-owning, generation-checked reference
w = &&base;                       // weak reference (base's struct must be weakable)
o = lock(w);                      // Opt<&Base>
b = a;                            // move: a is unusable afterwards
foo(a);                           // move into a parameter of type Spaceship
(ship).drop();                    // explicit early destruction
destruct ship;                    // move-destructure, discarding members
[name, fuel] = ship;              // move-destructure, keeping members
```

### Linearity, mutability, location, regions

```vale
#!DeriveStructDrop struct S { }   // linear (0.2 spelling)
linear struct S { }               // linear (main, unreleased)
struct S imm { }                  // immutable, shared, copied if ≤ 32 bytes, else refcounted
x = ^Spaceship("Enterprise", 4);  // `^`: explicitly heap (Design only: today everything is heap)
inl Spaceship                      // inline location keyword (parsed; Design only)
pure func f<r' imm>(m &r'[][]bool) [][]bool { … }   // region parameter r, immutable (Prototype)
func SumList<r' imm, x' rw>(list &r'List<r'int>) 'int { … }   // ro/rw/imm/additive region attributes
'Cannon(12, …)                    // isolate marker: parsed and currently ignored (Design only)
drawableInB = b' drawableInA;     // transmigrate into region b (Design only)
struct Ship<x'> { dock &x'Dock; } // regioned struct (Design only)
func f(x pre &Ship) { … }         // `pre`: pre-checked borrow parameter (parsed; unverified)
```

### Escape hatches

```vale
x!!.field   arr!![i]              // check override, requires an `unsafe` function (Design only, guide Unsafe)
unsafe block { notSafeShip = Spaceship(1448); }   // plain malloc/C stack region (Design only)
```

There are no raw pointers, address-of, pointer arithmetic, lifetimes or allocator syntax. Whole-program switches replace them: `--region_override unsafe-fast`, `--include_bounds_checks false` ([memory.md §12](memory.md#12-escape-hatches)).

## 13. Modules and visibility

**(real, guide Modules)**

```vale
import stdlib.*;                          // a whole namespace (module root)
import stdlib.collections.list.*;         // a sub-namespace = a subdirectory of the module
import simpleterrain.*;                   // another module, named on the command line
import v.builtins.arith.*;                // compiler builtins (used in tests)
import mymodule.bar.*;                    // own module's bar/ directory
```

```text
valec build mymodule=~/myprogram.vale --output_dir build
valec build mymodule=src simpleterrain=~/SimpleTerrain/src
```

A **module** is a name bound to files or directories on the `valec` command line; a **namespace** is a directory inside it. Only whole namespaces can be imported (`.*`); importing a single item is planned. There are no visibility modifiers (`pub`, `private`): everything in a module is visible to importers. `exported` is about C visibility, not module visibility. `destruct` is the one file-scoped operation: only the struct's own file may use it. Sealed interfaces are file-scoped too.

## 14. Metaprogramming syntax

```vale
#!DeriveStructDrop                 // don't generate drop for this struct
#DeriveStructDrop                  // do (the default)
#!DeriveInterfaceDrop              // the same for an interface
#!DeriveAnonymousSubstruct         // don't generate the open interface constructor
struct Vec<N Int, T> { elements [#N]T; }      // const generics (Implemented, 0.2)
struct Tup<T RefList> { _ ..T; }              // spread a type list into members (0.2; disabled on main)
func println<T RefList>(args T..) { ..print(args..); }   // spread over arguments (Design only)
extern("vale_lock_weak") func lock<T>(weak &&T) Opt<&T>; // bind a declaration to a compiler builtin
```

There are no user macros, quotes, splices, compile-time blocks, `comptime`, reflection or code-generation hooks. Attributes are a closed set: `exported`, `extern`, `extern("…")`, `abstract`, `pure`, `additive` (purpose undocumented, **unverified**), `linear`, `weakable`, `sealed`, and the `#…Derive…` markers.

## 15. Specification and proof syntax

None. Vale has no contracts, invariants, refinements, theorem forms, ghost code or tests-as-syntax. Tests are ordinary functions using the stdlib `testsuite` module:

```vale
suite = TestSuite();
suite.test("Hash map len", { …; map.len() should_equal 5; });   // (real, stdlib hashmap test)
(suite).finish();
```

## 16. Foreign interface

**(real, guide Externs)**

```vale
extern func readInt() int;              // implemented in C as mvtest_readInt (module prefix)
exported func triple(x int) int { x * 3 }   // callable from C as mvtest_triple
exported struct Vec3 imm { x int; y int; z int; }   // passed to C as a copy C must free()
exported struct Ship { fuel int; }      // passed to C as an opaque handle mvtest_ShipRef
extern func sum(v Vec3) int;
extern func halfFuel(s &Ship) int;
export #[]int as ImmIntArray;           // name an array type for C
extern func sumBytes(arr #[]int) int;
```

```c
#include "mvtest/readInt.h"             // headers generated in <output_dir>/include/<module>/
extern ValeInt mvtest_readInt() { int64_t x = 0; scanf("%ld", &x); return x; }
```

C sources in a module's `native/` directory are compiled automatically. Type mapping: `int` → `ValeInt` (`int32_t`), `i64` → `int64_t`, `bool` → `int8_t`, `str` → `ValeStr*` (`length`, null-terminated `chars`). There is no per-target syntax (no `#[cfg]`); `--wasm` is a compiler flag. Valen's Rust interop is in [Part II](#valen-modules-and-rust-interop).

## 17. Language-specific forms

### Higher RAII: destroyers with arguments and results

**(real, guide Structs)**

```vale
#!DeriveStructDrop
struct Spaceship { name str; fuel int; }
func destroyShip(s Spaceship, print bool) int {
  [name, fuel] = s;              // Deallocates ship
  if print { println("Destroyed {name}!"); }
  return fuel;
}
fuel = (ship).destroyShip(true);
func drop(s Spaceship) { [name, fuel] = s; println("Destroyed {name}!"); }   // or a custom drop
```

### Own-lending ("linear style")

Pass ownership in and back out to avoid generation checks. **(real, linear-types-borrowing post)**

```vale
func RandInt(rand Random) (i64, Random) {
  x = rand.num;
  set rand.num = x;
  return (x, rand);
}
[r, set rand] = RandInt(rand);
```

### Weak references

**(real, guide References)**

```vale
weakable struct Base { name str; }
struct Spaceship { name str; origin &&Base; }
maybeOrigin = lock(ship.origin);
if (not maybeOrigin.isEmpty()) { o = maybeOrigin.get(); println("Ship base: " + o.name); }
```

### Build flags that change semantics

```text
--region_override {resilient-v3 | unsafe-fast | naive-rc | safe | safe-fastest}
--gen_size {32 | 64}    --include_bounds_checks false    --fast_crash
--enable_replaying true   (then ./main --vale_record f.bin / --vale_replay f.bin)
--enable_side_calling true   --print_mem_overhead true   --census
```

## 18. A complete file

**(sketch, composed from forms on this page; not compiled)**

```vale
import stdlib.*;
import stdlib.collections.list.*;
import stdlib.testsuite.*;

/// A fleet that owns its ships and hands out linear launch permits.
weakable struct Dock { name str; }

struct Ship imm {                          // immutable: freely shared
  name str;
  mass int;
}

struct Fleet {
  home &&Dock;                             // weak back-reference
  ships List<Ship>;
  launched! int;                           // varying member
}

func Fleet(home &&Dock) Fleet {            // custom constructor overload
  Fleet(home, List<Ship>(), 0)
}

#!DeriveStructDrop                         // linear: must reach land() or abort()
struct Permit { fleet &Fleet; index int; }

func permit(fleet &Fleet, index int) Result<Permit, str> {
  if index >= fleet.ships.len() {
    return Err<Permit, str>("no ship {index}");
  }
  return Ok<Permit, str>(Permit(fleet, index));
}

func land(p Permit) int {
  [fleet, index] = p;                      // only this file can end a Permit
  set fleet.launched = fleet.launched + 1;
  return fleet.ships.get(index).mass;
}

func abort(p Permit) { destruct p; }

func heaviest(fleet &Fleet) int {
  best = 0;
  foreach ship in fleet.ships {
    if ship.mass > best { set best = ship.mass; }
  }
  return best;
}

func total(xs &List<int>) int {
  sum = 0;
  foreach [i, x] in xs.entries() { set sum = sum + x; }
  sum
}

exported func main() {
  dock = Dock("Zion");
  fleet = Fleet(&&dock);
  fleet.ships.add(Ship("Neb", 40));
  fleet.ships.add(Ship("Logos", 25));

  masses = List<int>();
  foreach i in range(0, 3) {
    r = permit(&fleet, i);
    if r.is_ok() {
      masses.add(land((r).expect("checked")));
    } else {
      println((r).expect_err("checked"));
    }
  }

  suite = TestSuite();
  suite.test("landed two", { fleet.launched should_equal 2; });
  suite.test("total mass", { total(&masses) should_equal 65; });
  suite.test("heaviest", { heaviest(&fleet) should_equal 40; });
  (suite).finish();

  (dock).drop();
  println(if lock(fleet.home).isEmpty() { "dock gone" } else { "dock alive" });
}
```

## 19. Syntax that changed recently or is unstable

| Change | When | Notes |
| --- | --- | --- |
| `let` / `let mut` removed; `=` declares, `set` reassigns | 0.2 (2022) | [on-removing-let-let-mut](https://verdagon.dev/blog/on-removing-let-let-mut) |
| One borrow form `&T` (readwrite/readonly and borrow/pointer distinctions removed) | 0.2 | download page |
| `#!DeriveStructDrop` for linear structs | 0.2 | still accepted on main |
| `linear struct` keyword | main, after 0.2, unreleased | sugar for `#!DeriveStructDrop` |
| Varying members need `!` after the name | main (date **unverified**) | the guide's examples still omit it |
| Templates replaced by generics (checked before substitution) | July–Sep 2022 | variadic tuples and the `..T` spread disabled; tuples are `tup0`–`tup2` |
| `pure` functions/blocks, `r'` region markers | 2023 regions prototype, partly on main | several tests commented out |
| Planned, never shipped | — | `match`, variants `(str\|int)`, shortcalling `foo((7))`, sealed interface constructors, `^`/`inl` locations, isolates `'T`, `!!` check override, `unsafe block`, `parallel`, `Mutex`, transmigration `b' x`, simplified interface syntax with `self` |
| The language | Sep 2026 | archived; superseded by Valen (Part II) |

# Part II: Valen

Valen (`valenc`, files `.valen`; the pure-Valen example still uses `.vale`) reuses Vale's grammar through a Rust port of the parser. This part lists only what differs. Everything is **Prototype** unless marked. The author's posts use syntax the compiler does not yet accept ("auto-deref, directly indexing a struct (`my_vec[0]`), and inferring types from groups … are coming in November"); those are marked **(post syntax)**.

### Valen: lexical structure and keywords

Same comments, literals and layout as Vale. Keyword changes visible in `src/keywords.rs` and the lexer:

```text
added      let  held  class  classinterface  usize  #!BorrowCheck
           in (now also in types)  mut (now also an effect)  not (now also in effect clauses)
gone       pure  linear  weakable  additive  borrow  share  inl  heap  ro  rw  vary  final
kept       func struct interface impl for where import export exported extern abstract sealed
           region if else while foreach parallel break return set destruct unlet block unsafe
           and or true false virtual self own weak imm
```

### Valen: bindings

**(real, valen-group-borrowing post; `expression_parser.rs`)**

```valen
let world = World(Vec<Entity>.new());   // `let` is optional
vec = Vec<Ship>.new();                  // still valid without let
set self.value = v;                     // set unchanged
```

### Valen: reference types carry paths

**(real, valen-group-borrowing; `templex_parser.rs`)**

```valen
&Entity in world.entities[]       // a reference into the elements of world.entities
&Gem in self.gem                  // into a field
&Gem in self...                   // "somewhere inside self" (wildcard descendant path)
my_engine.WarpEngine              // an enum-case segment in a path (post syntax)
held T                            // a borrow whose region is "held" (parser form; semantics unverified)
own T                             // an explicitly owning reference
```

Path grammar, from `TemplexParser.parse_group`:

```text
group   ::= Name ( "." Name | "[]" )* [ "..." ]
```

### Valen: functions and `mut` effects

**(real, valen-group-borrowing; `examples/mutable_aliases_pure_valen`; `parser.rs`)**

```valen
func mutate(self &Slot mut, v int) { set self.value = v; }   // `mut` after a parameter
func push<T>(self &Vec<T>) mut(self) { ... }                 // the same, as an effect clause
func step(world &World, entity in world.entities[] mut) { ... }   // path-typed parameter (post syntax: type inferred)
func add_buff<g'>(self &Entity in g) mut(g) { ... }          // a group parameter g'
func f<g'>(x &T in g) not(mut(g)) { ... }                    // an explicit "does not mutate" clause (parser form, unverified)
func gem(self &Chest) -> &Gem in self... { &self.gem }       // (post syntax, written with ->)
```

### Valen: data types

```valen
struct World { entities Vec<Entity>; }        // as in Vale
class World { entities Vec<Entity>; }         // reference-counted type (Design only; lexed)
classinterface IThing { ... }                 // (lexed; semantics undocumented)
#!DeriveStructDrop struct Token { }           // linear types: Implemented, Valen types only
```

### Valen: modules and Rust interop

**(real, Valen README and examples; golden-spike post)**

```valen
import chrono.TimeDelta;                 // a type from a Rust crate listed in Valen.toml
import chest.Chest;
import rust.nobiliav.NobiliaWindow;      // `rust.` prefix form (post syntax)

exported func main() i64 {
  d = TimeDelta.seconds(42i64);          // Type.function associated-function call
  return d.num_seconds();
}
&MainLoopCallback((win, input) => { ... })   // a Valen closure implementing a Rust trait (post syntax)
```

```toml
[rust-dependencies]
chrono = "0.4"
```

### Valen: what is not yet public

Generational references and `Rc`-style classes ("temporarily disabled" / Design only), `comptime` (Design only), closures under group borrowing (not checked yet), `unique(world.ships[])` annotations and associated groups (Design only), and any effect, async or error syntax beyond Vale's. There is no Valen reference or grammar document; the parser is the only specification.

## Sources

All read 2026-12-20.

- Vale guide, vale.dev (site source `github.com/Verdagon/Site`, `src/guide/*.vmd`): [Introduction](https://vale.dev/guide/introduction), [Functions](https://vale.dev/guide/functions), [Collections](https://vale.dev/guide/collections), [Modules](https://vale.dev/guide/modules), [Structs](https://vale.dev/guide/structs), [References](https://vale.dev/guide/references), [Interfaces](https://vale.dev/guide/interfaces), [Generics](https://vale.dev/guide/generics), [Patterns](https://vale.dev/guide/patterns), [Regions](https://vale.dev/guide/regions), [Externs](https://vale.dev/guide/externs), [Unsafe](https://vale.dev/guide/unsafe).
- Vale compiler, `github.com/ValeLang/Vale` main: `Frontend/Utils/src/dev/vale/Keywords.scala`; `Frontend/LexingPass/src/dev/vale/lexing/{Lexer,LexingIterator}.scala` (attributes, comments, strings, numbers); `Frontend/ParsingPass/src/dev/vale/parsing/{Parser,ExpressionParser,PatternParser}.scala` and `templex/TemplexParser.scala` (precedence, statements, lambdas, arrays, patterns, types, generic parameters, struct members); `Frontend/TypingPass/.../CompilerErrorHumanizer.scala` and `test/.../CompilerMutateTests.scala`; `Frontend/Builtins/src/dev/vale/resources/*.vale`; `stdlib/src/**` (`testsuite`, `collections`, `resultutils`); test programs under `Frontend/Tests/test/main/resources/programs/`.
- verdagon.dev posts: [version-0.2-released](https://verdagon.dev/blog/version-0.2-released), [on-removing-let-let-mut](https://verdagon.dev/blog/on-removing-let-let-mut), [const-generics-spread](https://verdagon.dev/blog/const-generics-spread), [concept-functions](https://verdagon.dev/blog/concept-functions), [higher-raii-uses-linear-types](https://verdagon.dev/blog/higher-raii-uses-linear-types), [linear-types-borrowing](https://verdagon.dev/blog/linear-types-borrowing), [making-regions-part-2-generics](https://verdagon.dev/blog/making-regions-part-2-generics), [seamless-fearless-structured-concurrency](https://verdagon.dev/blog/seamless-fearless-structured-concurrency), [golden-spike-reviving-vale-valen](https://verdagon.dev/blog/golden-spike-reviving-vale-valen), [valen-group-borrowing](https://verdagon.dev/blog/valen-group-borrowing), [reverse-borrow-checking](https://verdagon.dev/blog/reverse-borrow-checking).
- Valen, `github.com/valen-lang/Valen` (last commit 2026-10-18): `README.md`, `examples/*`, `src/keywords.rs`, `src/lexing/lexer.rs`, `src/parsing/{parser,expression_parser,pattern_parser,templex_parser}.rs`, `src/builtins/resources/`.
- Not verifiable from public sources: the release in which varying members began to require `!`; the semantics of `funky`, `additive`, `pre`, `held`, `classinterface`, the `*.` map call and `a..b` ranges; whether `?&T` is accepted by the parser; shadowing rules.
