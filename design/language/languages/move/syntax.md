# Move: syntax

Describes the common core of Move plus the two living dialects as of 2026-12-20: **Aptos Move language 2.4** (Aptos CLI v9.7.0, compiler v2) and **Sui Move 2024 edition** (Sui v1.86.1). Checked against [The Move on Aptos Book](https://aptos-labs.github.io/move-book/), [The Move Reference (Sui)](https://move-book.com/reference/), the Sui [Move 2024 migration guide](https://move-book.com/guides/2024-migration-guide), and the grammar comments in each compiler's parser: Aptos [`legacy-move-compiler/src/parser/syntax.rs`](https://github.com/aptos-labs/aptos-core/blob/main/third_party/move/move-compiler-v2/legacy-move-compiler/src/parser/syntax.rs) and Sui [`move-compiler/src/parser/syntax.rs`](https://github.com/MystenLabs/sui/blob/main/external-crates/move/crates/move-compiler/src/parser/syntax.rs) (plus their `lexer.rs` and `keywords.rs`).

Blocks are **(real)** when copied from the reference/docs or grammar comments, **(sketch)** when composed here from documented forms. Nothing was compiled. "Aptos" and "Sui" mark dialect-only forms; unmarked forms are shared. Version tags ("2.2", "2024") are the release that introduced the form. Back to [overview](overview.md).

Notation used below: in Sui, local variables that are reassigned or mutably borrowed must be declared `let mut`; Aptos has no `mut` on locals. Sketches use the Sui spelling in Sui blocks and the Aptos spelling in Aptos blocks.

## 1. Lexical structure

### Comments

```move
// (sketch)
// line comment
/* block comment */
/* block comments /* nest */ (Aptos lexer: "Block comments can be nested") */
/// doc comment on the next item (module, struct, field, function, constant)
/** block doc comment */
//// four slashes: an ordinary comment, not a doc comment
```

Doc comments attach to the following declaration and feed `aptos move document` / Sui docgen. A doc comment that attaches to nothing is a warning (both lexers track "unmatched doc comments").

### Identifiers and naming rules

```move
// (real, Aptos Move Book, "Local Variables", "Functions", "Structs", "Constants")
let x = e;  let _x = e;  let _A = e;  let x0 = e;  let foobar_123 = e;   // locals: start with a-z or _
let X = e;  // ERROR: locals cannot start with an uppercase letter
fun FOO() {}  fun bar_42() {}  fun _bAZ19() {}   // last is an error: functions cannot start with _
struct Foo {}  struct BAR {}  struct B_a_z_4_2 {} // structs/enums: must start with A-Z
const FLAG: bool = false;                         // constants: must start with A-Z
module my_module {}                               // modules: start with a letter
```

| Kind | Rule | Convention |
| --- | --- | --- |
| Local variable, parameter | `[a-z_][A-Za-z0-9_]*` | `snake_case` |
| Function | `[A-Za-z][A-Za-z0-9_]*` | `snake_case` |
| Struct, enum, variant, schema | `[A-Z][A-Za-z0-9_]*` | `PascalCase` |
| Constant | `[A-Z][A-Za-z0-9_]*` | `UPPER_SNAKE`; error constants `E_NAME` (Aptos) or `EName` (Sui) |
| Module | `[A-Za-z][A-Za-z0-9_]*` | `snake_case`, one per file `name.move` |
| Macro parameters (Sui) | `$name`, `$T`; `$_` for an unused one | — |
| Block / loop label | `'name` | — |
| Spec functions and spec variables | must start lowercase; schemas uppercase | `spec_`-prefix when shadowing a Move fun |

Sui also lexes `r#ident` ("restricted identifier") so a keyword can be used as a name, e.g. `r#match`.

### Whitespace, layout and semicolons

Whitespace is insignificant. A block `{ … }` is a sequence of items separated by `;`; the last expression without a trailing `;` is the block's value. `if`/`while`/`loop`/`match` used as statements need a trailing `;` when followed by more items.

```move
// (real, Aptos Move Book, "Local Variables and Scope")
let x = 0;
let y = { let z = x + 1; z * 2 };   // block expression: value of last expression
while (i < n) { i = i + 1 };        // ';' separates the loop from what follows
```

Sui 2024 allows a whole file to be one module with a *module label* instead of braces: `module book::my_module;` followed by members (see §13).

### Keywords

Reserved (cannot be identifiers), from the lexers' `get_name_token`:

```text
-- Aptos (always reserved)
abort  acquires  as  break  const  continue  copy  else  false  friend  fun
if  inline  invariant  let  loop  module  move  native  public  return
script  spec  struct  true  use  while

-- Sui (always reserved)
abort  as  break  const  continue  copy  else  false  friend  fun  if  let
loop  module  move  native  public  return  struct  true  use  while
-- Sui, reserved only in the 2024 edition
mut  enum  type  match  for
-- Sui, reserved only in the legacy (2020) edition
spec  invariant
```

Contextual (identifiers elsewhere; meaningful in position):

```text
-- both
address  phantom  Self  entry  has  copy  drop  store  key  mut
-- Aptos: Move code
enum  match  for  in  is  package  friend (as visibility)  
-- Aptos: specification language (keywords.rs CONTEXTUAL_KEYWORDS, plus 2.4 additions)
aborts_if  aborts_with  apply  assume  axiom  choose  decreases  emits  ensures
except  forall  exists  global  include  internal  local  min  modifies  post
pragma  requires  schema  succeeds_if  to  update  where  with
proof  lemma  calc  split  reads_of  modifies_of  ghost
-- Sui
macro  (function modifier)   package (in public(package))
```

Primitive type names (`u8` … `u256`, `bool`, `vector`, Aptos `i8` … `i256`) and builtins (`assert`, `freeze`; Aptos `move_to`, `move_from`, `borrow_global`, `borrow_global_mut`, `exists`, `old`) are predeclared names, not keywords.

## 2. Literals

### Integers

```move
// (real, Aptos Move Book, "Primitive Types")
let explicit_u8 = 1u8;        let explicit_u256 = 1u256;
let explicit_u64_underscored = 154_322_973u64;
let hex_u32: u32 = 0xDEAD80;  let hex_u256: u256 = 0x1123_456A_BCDE_F;
let complex_u128 = 133_876;   // type inferred from use; defaults to u64 if unconstrained
let explicit_i8 = -1i8;       // Aptos 2.3: signed suffixes i8 i16 i32 i64 i128 i256
let explicit_i64 = -2i64;
```

Bases: decimal and hex (`0x`) only; no octal or binary. Separators: `_` anywhere after the first digit. Suffixes: `u8 u16 u32 u64 u128 u256` (both), `i8 … i256` (Aptos 2.3). A literal too large for its type is a compile error. Sui has no signed integers and no unary minus.

### Booleans, unit

```move
// (sketch)
let t = true;  let f = false;
let u: () = ();               // unit; also the value of a block ending in ';'
```

### Addresses

```move
// (real, Aptos Move Book, "Address")
let a1: address = @0x1;       // shorthand for 0x00…01 (32 bytes)
let a5: address = @std;       // named address, bound in Move.toml or on the CLI
let a6: address = @66;        // any u256 numeral is a valid address
module 66::some_module { use 0x1::other_module; }   // no '@' outside expressions
```

`@` turns an address from a namespace item into a value. Addresses are opaque: no arithmetic, no conversion from integers in the language.

### Byte strings, hex strings, strings

```move
// (real, Aptos Move Book, "Vector")
assert!(b"" == x"", 0);
assert!(b"Hello!\n" == x"48656C6C6F210A", 1);
assert!(b"\x48\x65\x6C\x6C\x6F\x21\x0A" == x"48656C6C6F210A", 2);
```

`b"…"` is a `vector<u8>` with escapes `\n \r \t \\ \0 \" \xHH`. `x"…"` is hex pairs. There is no `char` type, no raw strings, no multi-line string form, and no interpolation (Aptos 2.4 formats only inside `assert!`/`abort` messages, §10).

```move
// (real, Sui Move 2024 migration guide, "String Literals")
let str: String = "Hello";                 // Sui 2024: "…" typed by context
let ascii: std::ascii::String = "ASCII";   // checked to be ASCII at compile time
let bytes: vector<u8> = "raw";             // or a vector<u8>
// Move 2020 / Aptos: string::utf8(b"Hello")
```

### Vectors (the only collection literal)

```move
// (real, Aptos Move Book, "Vector")
(vector[]: vector<bool>);
(vector[0u8, 1u8, 2u8]: vector<u8>);
(vector<u128>[]: vector<u128>);
(vector<address>[@0x42, @0x100]: vector<address>);
```

### Tuples

```move
// (real, Aptos Move Book, "Tuples and Unit")
fun returns_unit() {}
fun returns_2_values(): (bool, bool) { (true, false) }
fun returns_4_values(x: &u64): (&u64, u8, u128, vector<u8>) { (x, 0, 1, b"foobar") }
```

Tuples exist only as multiple return values and in patterns; they cannot be stored, nested or bound as one value.

### Absent

No float, char, map, set, record, regex, duration, symbol or range *values*. Ranges `a..b` appear only in Aptos `for` headers, Aptos 2.4 `match` patterns (§7) and the specification language (§15). Maps and sets are libraries (`Table`, `SimpleMap`, `OrderedMap`, `VecMap`, `VecSet`, `Bag`).

## 3. Bindings and declarations

### `let`

```move
// (real, Aptos Move Book, "Local Variables and Scope")
let x = 1;
let x: u64 = 1;                 // annotation
let x;                          // declared, assigned later
if (cond) x = 1 else x = 0;
let (x, y): (u64, u64) = (0, 1);
let Foo { f, g: x } = Foo { f: 0, g: 1 };     // destructuring (unpacks Foo: module-private)
let Foo { f, g } = &foo;        // f: &u64, g: &u64
let Foo { f, g } = &mut foo;    // f: &mut u64, g: &mut u64
let _ = e;                      // discard (needs `drop`)
```

Grammar **(real, Aptos Move Book)**:

```text
let-binding     → let pattern-or-list type-annotation? initializer?
pattern-or-list → pattern | ( pattern-list )
pattern         → local-variable | struct-type { field-binding-list }
field-binding   → field | field : pattern
```

A variable must be assigned before use on every path ("use of unassigned variable").

### `let mut` (Sui 2024)

```move
// (real, Sui Move 2024 migration guide)
let mut x: u64 = 10;
x = 20;
let (mut x, y) = point::get_point();
let Point { x, mut y } = point::get_point();
fun takes_by_value_and_mutates(mut v: Value): Value { v.field = 10; v }
```

Without `mut`, Sui rejects reassignment and `&mut x`.

### Assignment and mutation

```move
// (real, Aptos Move Book, "Mutations")
x = e;                          // assign
(x, y) = (1, 2);                // tuple assign
Foo { x, y } = Foo { x: 3, y: false };   // destructuring assign
*r = e;                         // write through &mut (needs `drop` on the old value)
s.f = e;  r.f = e;              // field write (direct or through &mut)
x += 1;  *p += 1;  z.f += 1;    // Aptos 2.1 compound assignment: += -= *= /= %= &= |= ^= <<= >>=
```

Sui has no compound assignment operators (its lexer has no `+=` token).

### Scoping and shadowing

```move
// (real, Aptos Move Book, "Shadowing")
let x = 0;
let x = b"hello";      // shadows; the type may change
{ let x = 1; };        // inner block scope ends at '}'
```

A shadowed value without `drop` still has to be consumed before the function returns.

### `move` and `copy`

```move
// (real, Aptos Move Book, "Move and Copy")
let y = copy x;        // explicit copy (needs `copy`)
let z = move x;        // explicit move; x is now unavailable
let w = x;             // inferred: copy if the type has `copy`, else move
```

### Constants

```move
// (real, Aptos Move Book, "Constants")
const MY_ERROR_CODE: u64 = 0;
const MY_ADDRESS: address = @0x42;
const CAP: u64 = 10 * 100 + 1;                // folded at compile time
const SHIFTY: u8 = { (1 << 1) * (1 << 2) };   // blocks allowed
// Aptos 2.4: visibility
public const PUB: u64 = 10;
package const PKG: u64 = 20;
friend const FRD: u64 = 30;
```

Constant types: `bool`, integers, `address`, `vector<…>` of those. Sui constants are always module-private; `#[error]` constants may be `vector<u8>` messages (§10). Builtin constants (Aptos): `__COMPILE_FOR_TESTING__` (all versions), `MAX_U8` … `MAX_U256`, `MAX_I8` … `MAX_I256`, `MIN_I8` … `MIN_I256` (2.3); a user `const` may shadow them.

## 4. Functions

### Declaration

```text
(real, Aptos Move Book)  fun <identifier><[type_parameters: constraint],*>([identifier: type],*): <return_type> <acquires [identifier],*> <function_body>
(real, Sui reference)    <visibility>? macro fun <identifier><[$type_parameters: constraint],*>([$identifier: type],*): <return_type> <function_body>
```

```move
// (real, Aptos Move Book, "Functions")
fun foo<T1, T2>(x: u64, y: T1, z: T2): (T2, T1, u64) { (z, y, x) }
fun zero(): u64 { 0 }
fun just_unit1(): () { () }
fun just_unit3() {}                        // implicit (): unit
native public fun empty<Element>(): vector<Element>;   // body supplied by the VM
```

### Modifiers and visibility

```move
// (sketch, from Aptos Move Book "Visibility" and Sui reference "Functions")
fun internal() {}                    // default: callable only in this module
public fun anywhere() {}             // any module or script
public(friend) fun f1() {}           // modules listed as `friend` (both; deprecated on Sui)
friend fun f2() {}                   // Aptos 2.0 shorthand
public(package) fun p1() {}          // same package (Aptos 2.0, Sui)
package fun p2() {}                  // Aptos 2.0 shorthand
entry fun start() {}                 // may be called directly by a transaction
public entry fun both() {}
inline fun percent(x: u64, y: u64): u64 { x * 100 / y }     // Aptos: expanded at call sites
macro fun n_times($n: u64, $body: |u64| -> ()) { /* … */ }  // Sui 2024: expanded at call sites
#[persistent] fun is_odd(x: u64): bool { x % 2 == 1 }       // Aptos 2.2: storable as a function value
#[view] public fun balance(a: address): u64 { /* … */ }     // Aptos: read-only API
```

`entry` functions take only primitive types, `&signer`/`signer` (Aptos), `&mut TxContext` (Sui, last), vectors, `String`, `Option`, object references or ids, and (Aptos 2.4) `public` structs/enums with `copy` and no `key`; they return nothing.

### Parameters

```move
// (sketch)
fun add(x: u64, y: u64): u64 { x + y }
fun f(_: u64, _: u64) {}                   // Aptos 2.1: `_` params bind nothing, may repeat
fun g(mut v: vector<u8>) { v.push_back(1) } // Sui: mutable parameter
fun takes_ref(s: &S, m: &mut S) {}
```

No default, named, optional, variadic or implicit parameters. Aptos script/entry functions take `signer`s first.

### Return

```move
// (real, Aptos Move Book, "Returning values")
fun safe_sub(x: u64, y: u64): u64 {
    if (y > x) return 0;      // early return
    x - y                     // last expression is the result
}
fun foo1() { return }         // == return ()
```

### Calls, type arguments, method syntax

```move
// (real, Aptos Move Book)
0x42::example::zero();  example::zero();  zero();   // qualified, module-aliased, member-aliased
example::id(0);  example::id<u64>(0);               // explicit or inferred type arguments
fun foo(self: &S, x: u64) {}                        // Aptos 2.0: `self` first enables
s.foo(1);                                           //   receiver syntax; sugar for foo(&s, 1)
let e2 = v.remove::<u8>(0);                         // explicit type args on a method call
```

```move
// (real, Sui reference, "Methods" and migration guide)
public fun count(c: &Counter): u64 { /* … */ }      // Sui: any function whose first param is
let n = c.count();                                  //   a type of this module is a method
use fun my_custom_function as vector.do_magic;      // alias a function as a method locally
public use fun cup_borrow as Cup.borrow;            // export a method alias with the type
```

Receivers auto-borrow (`&`/`&mut`) and auto-copy as needed.

### Lambdas and function types

```move
// (real, Aptos Move Book, "Inline Functions" and "Function Values")
public inline fun fold<Accumulator, Element>(
    v: vector<Element>, init: Accumulator, f: |Accumulator, Element|Accumulator
): Accumulator { /* … */ }
for_each(v, |elem| accu = f(accu, elem));     // inline lambda may assign captured locals
|x| x + 1    |x, y| x + y    || 1    || { 1 } // lambda forms (Aptos type: |A, B|R, no arrow)

let f: |u64|bool has copy = |x| x > 0;        // Aptos 2.2 function value, called by value
let f: |u64|bool has copy+drop+store = is_even;   // a public (or #[persistent]) fun by name
let f: |u64|u64 has copy+drop+store = |y| add(x, y); // curried persistent fun: storable
struct Predicate<T>(|&T|bool) has copy;       // function-type wrapper, converts implicitly
let p: Predicate<u64> = |x| *x > 0;  assert!(p(&22));
```

```move
// (real, Sui reference, "Macro Functions")
|u64, u64| -> u128                     // Sui lambda type: arrow before the result type
|&mut vector<u8>, u64| -> ()
|x: u64| -> vector<u8> { std::bcs::to_bytes(&x) }   // annotated lambda; body block required
let doubled: vector<u64> = map!(v, |x| 2 * x);       // macro call: name!
```

Rules: Aptos inline-function lambdas cannot be type-annotated, cannot `return`, and cannot escape. Aptos function-value lambdas capture by value only (no references, no mutation of captures); their abilities are the intersection of the captures' abilities. Aptos grammar also accepts `move |x| …` / `copy |x| …` capture prefixes and a `has …` suffix on a lambda (grammar comment `( "move" | "copy" )? <LambdaBindList> <Exp> <WithAbilities>`; not described in the book, unverified). Sui lambdas exist only as macro arguments, may capture anything including `&mut`, and support labeled `return` (§8).

### Partial application, pipelines, operators as functions

None. Currying is written as a lambda (Aptos). Method chaining (`v.map!(…).fold!(…)`) is the idiomatic pipeline. Operators are not first-class functions and cannot be overloaded; Sui's `#[syntax(index)]` (§14) is the only operator customization.

### Recursion

Direct and mutual recursion are allowed for ordinary functions (bounded by gas and call-depth limits). Inline (Aptos) and macro (Sui) functions cannot form recursive cycles. Generic recursion that would create infinitely many instantiations is rejected:

```move
// (real, Aptos Move Book)
struct A<T> {}
fun foo<T>() { foo<A<T>>(); }   // NOT allowed: foo<T> -> foo<A<T>> -> ...
```

## 5. Types

### Annotations

```move
// (sketch)
let x: u64 = 0;
fun f(v: &vector<u8>): (u64, bool) { (0, true) }
(e: T)                      // type ascription in an expression: (vector[]: vector<bool>)
```

### Primitive and built-in types

| Type | Notes | Abilities |
| --- | --- | --- |
| `bool` | | copy, drop, store |
| `u8` `u16` `u32` `u64` `u128` `u256` | Checked arithmetic | copy, drop, store |
| `i8` `i16` `i32` `i64` `i128` `i256` | Aptos 2.3 only | copy, drop, store |
| `address` | 32 bytes, opaque | copy, drop, store |
| `signer` | VM-created authority token | drop (Aptos book shows it as `struct signer has drop`) |
| `vector<T>` | The only built-in collection | those of `T` |
| `&T`, `&mut T` | No `&&T`; never stored | copy, drop |
| `(T1, …, Tn)`, `()` | Return values and patterns only | — |
| `\|T1, …\|R has a` | Aptos 2.2 function type | declared `a` |
| `\|T1, …\| -> R` | Sui: macro lambda parameters only | — |

Library types used everywhere: `std::string::String`, `std::option::Option<T>`, Sui `UID`/`ID`/`TxContext`/`Balance<T>`/`Coin<T>`, Aptos `Object<T>`/`FungibleAsset`/`Table<K, V>`.

### Generics and constraints

```move
// (real, Aptos Move Book, "Generics and Type Abilities")
fun id<T>(x: T): T { x }
fun example<T1: copy, T2>(x: T1, y: T2): (T1, T1, T2) { (copy x, x, y) }
struct Box<T> { value: T }
struct Cup<T> has copy, drop, store { item: T }          // abilities conditional on T
fun consume<T: drop>(x: T) {}
fun f<T: copy + drop + store>() {}                        // constraints join with '+'
struct S1<phantom T1, T2> { f: u64 }                      // phantom: T1 unused in fields
struct Coin<phantom Currency> has store { value: u64 }
```

```move
// (real, Sui reference, "Generics")
let bar = Bar<u64, _> { x: 0, y: vector[b"hello"] };      // `_`: infer this argument (expressions only)
```

Constraints are abilities only; there are no trait bounds. Unconstrained type parameters are treated as having no abilities.

### Kinds and type-level operators

The only "kind" information is abilities. There are no type aliases (`type` is reserved on Sui but unused), no newtypes beyond one-field structs (`struct Wrapped(u64)`), no unions, intersections, literal types, optional types (use `Option<T>`), associated types or type-level computation. Recursive types are forbidden, directly or through generics.

## 6. Data type declarations

### Structs

```move
// (real, Aptos Move Book, "Structs, Resources, and Enums")
struct Foo { x: u64, y: bool }                  // no abilities: linear
struct Bar {}
struct Baz { foo: Foo, }                        // trailing comma allowed
struct Foo2 has copy, drop { x: u64, y: bool }  // abilities before the fields
struct Pair(u64, u8);                           // positional (2.0); fields .0 .1
struct Pair2(u64, u8) has copy, drop;           // positional: abilities after
struct TypeTag has copy, drop;                  // no fields at all
```

```move
// (real, Sui reference, "Structs")
public struct Foo { x: u64, y: bool }                       // `public` required in 2024
public struct PosFoo(u64, bool)
public struct PostNamedAbilities { x: u64, y: bool } has copy, drop;   // postfix form needs ';'
public struct PrePositionalAbilities has copy, drop (u64, bool)
public struct Hero has key { id: UID, level: u8 }           // a Sui object: key + first field `id: UID`
```

Visibility of structs differs:

| Form | Aptos | Sui |
| --- | --- | --- |
| `struct S` | Module-private type operations (pack/unpack/fields) | Not allowed in 2024 |
| `public struct S` | 2.4: any module may pack, unpack, read and write fields (not for `key` types) | The type name is public; pack/unpack/fields stay module-private |
| `package struct S`, `friend struct S` | 2.4: same package / friends | Not available ("in the future") |

### Enums

```move
// (real, Aptos Move Book, "Enums", 2.0)
enum Shape {
    Circle{radius: u64},
    Rectangle{width: u64, height: u64}
}
enum Color has copy, drop, store, key { Red, Blue, Green }
enum Result<T> has copy, drop, store { Err(u64), Ok(T) }   // positional variants
public enum Status has copy, drop { Active, Inactive }      // Aptos 2.4 visibility (not on key types)

let data = VersionedData::V1{name: s};
let color = Color::Blue;
```

```move
// (real, Sui reference, "Enums")
public enum Segment has copy, drop {
    Empty,
    String(String),
    Special { content: vector<u8>, encoding: u8 },
}
public enum PostNamedAbilities { Variant } has copy, drop;
```

Variants must be qualified (`Shape::Circle`) except where the enum type is known from context (e.g. in a `match` on Aptos). Aptos also allows field selection across variants (`data.name`, aborts if the variant lacks the field) and variant tests (`data is V1|V2`).

### Interfaces, traits, objects, deriving

None. There are no classes, interfaces, traits, type classes, instances, impls or `deriving`; abilities are always written by hand. Behaviour attaches to types by method syntax (§4). Structural equality `==` and (Aptos 2.2) ordering `<` are built in; BCS serialization is automatic.

### Native structs

```move
// (sketch, Aptos grammar: native struct <StructDefName> <Abilities>? ";")
native struct Table<phantom K, phantom V> has store;   // framework only
```

## 7. Patterns

Irrefutable patterns appear in `let`, assignments, function-free destructuring, and lambda parameters; refutable ones only in `match`.

```move
// (sketch, from Aptos Move Book and Sui reference)
x                        // variable
_                        // wildcard (value needs `drop` unless matched by reference)
mut x                    // Sui: mutable binding
(a, b)                   // tuple
Foo { x, y: foo_y }      // struct, field punning and renaming
Foo { x, .. }            // 2.0 / Sui: rest of the fields ("..", once, at the end for named)
Bar(x, ..)  Bar(.., z)  Bar(1, .., 1)    // positional rest: beginning, middle or end
Bar { foo: Foo { x, y } } // nested
```

`match`-only forms:

```move
// (real, Sui reference, "Pattern Matching")
1                                    // literal
MyConstant                           // constant (Sui)
MyEnum::Variant(1, true)             // constructor with nested literals
MyEnum::Variant(..)                  // multi-arity wildcard
x @ MyEnum::Variant(..)              // at-pattern (Sui)
MyEnum::Variant(..) | MyEnum::OtherVariant(..)    // or-pattern (Sui)
MyEnum::Variant(x, _) | MyEnum::OtherVariant(_, x) // or-pattern binding the same name
x @ (1 | 2 | 3)
```

```move
// (real, Aptos Move Book, "Match Expressions", 2.4)
200 => …   b"start" => …   x"00" => …   true => …     // primitive literals (not address)
0..100     100..=999    ..0    ..=9    1..           // range patterns on integers
(0, 1) => …                                           // tuple of primitives
(Data::V1(a), 1) => …                                 // mixed tuple
Outer::W(Inner::A(1)) => …   S { x: 1, y } => …   E::V1(0..100) => …   // nested literals/ranges
```

Guards: Aptos `pattern if cond => e`; Sui `pattern if (cond) => e`. Guard bindings are read-only. Arms with guards do not count toward exhaustiveness. Matching on `&e` or `&mut e` binds references to the fields. Literal and range patterns are rejected in `let` and lambda parameters (Aptos). Or-patterns and at-patterns on Aptos: not documented in the Aptos book (unverified).

No view patterns and no type-test patterns; the Aptos variant test is an expression, `e is V1 | V2`.

## 8. Expressions and control flow

Everything is an expression; `return`, `abort`, `break`, `continue` and `loop` without `break` have any type.

### `if`

```move
// (real, Aptos Move Book, "Conditionals")
if (x > 5) x = x - 5;
if (y <= 10) y = y + 1 else y = 10;
let z = if (x < 100) x else 100;
if (maximum < 10) { x = x + 10; } else if (x >= 10 && y >= 10) { x = x - 10; }
```

```text
(real, Aptos Move Book) if-expression → if ( expression ) expression else-clause?
                        else-clause   → else expression
```

No ternary operator; `if` is the ternary.

### `match`

```move
// (real, Aptos Move Book, "Matching Enum Values")
fun area(self: &Shape): u64 {
    match (self) {
        Circle{radius}           => mul_with_pi(*radius * *radius),
        Rectangle{width, height} => *width * *height
    }
}
let v = match (r) {
  Ok(Err(c)) if c < 42  => 0,
  Ok(Err(c)) if c >= 42 => 1,
  Ok(_)                 => 2,
  _                     => 3
};
```

```text
(real, Sui reference)   match (expression) {
                            pattern1 if (guard_expression) => expression1,
                            pattern2 => expression2,
                            pattern3 => { expression3, expression4, ... },
                        }
```

Exhaustiveness is checked. Aptos 2.0 (enums), 2.4 (primitives, ranges, references, mixed tuples); Sui 2024 (enums, structs, primitives).

### Loops

```move
// (real, Aptos Move Book, "While, For, and Loop")
while (i <= n) { sum = sum + i; i = i + 1 };
loop { i = i + 1; if (i > n) break; sum = sum + i };
for (i in 0..n) { sum = sum + i; };          // Aptos only: integer range, upper bound exclusive
for (_ in 0..n) { … };
let () = while (i < 10) { i = i + 1 };       // while/for have type ()
(loop (): u64);                              // loop with no break has any type
```

Sui has no `for` loop (`for` is reserved); iteration uses standard-library macros:

```move
// (sketch, from Sui Move Book "Macros" list: std::vector and std::u64 macros)
v.do!(|el| sum = sum + el);
v.do_ref!(|el| total = total + *el);
let doubled = v.map!(|n| n * 2);
let evens = v.filter!(|n| *n % 2 == 0);
let sum = v.fold!(0, |acc, n| acc + n);
10u64.do!(|i| log(i));
0u64.range_do!(5, |i| log(i));
let squares = vector::tabulate!(n, |i| i * i);
```

### `break`, `continue`, labels

```move
// (real, Aptos Move Book, "Loop Labels", 2.1)
'label1: while (x > 10) {
  loop {
    if (x % 2 == 0) { x -= 1; continue 'label1; }
    else if (x < 10) { break 'label1 }
    else x -= 2
  }
};
```

```move
// (real, Sui reference, "Labeled Control Flow")
let x = 'outer: loop {
    'inner: while (cond) {
        if (cond0) { break 'outer value };   // `loop` may break with a value
        if (cond1) { continue 'inner } else if (cond2) { continue 'outer }
    }
};
let x = 'a: {                                // labeled block (Sui)
    if (n % 2 == 0) { return 'a b"even" };   // `return 'label v` leaves the block
    b"odd"
};
'result: {
    for_ref!(&vs, |n| if (*n % 2 == 0) { return 'result option::some(*n) });
    option::none()
}
```

`break`/`continue` target loop labels; `return 'l` targets block labels only. `while` breaks never carry a value.

### Blocks, `return`, `abort`

```move
// (sketch)
let y = { let z = x + 1; z * 2 };
if (bad) return 0;
if (bad) abort 42;
```

### Do-notation, comprehensions, with/let-in, pipelines

None. Sui macros (`map!`, `filter!`) replace comprehensions; method chaining replaces pipelines.

## 9. Operators

Binary operators, lowest to highest precedence (from both parsers' `get_precedence`; same-precedence operators associate to the left):

| Prec. | Operators | Meaning | Notes |
| --- | --- | --- | --- |
| 1 | `==>`, `<==>` | Implication, equivalence | Spec only |
| 2 | `\|\|` | Short-circuit or | |
| 3 | `&&` | Short-circuit and | |
| 4 | `==` `!=` `<` `>` `<=` `>=` | Equality (needs `drop`), comparison | Aptos 2.2: `<` etc. on all types; Sui: integers only |
| 4½ | `as` | Cast | Sui: a binary-precedence operator here; Aptos: only as a top-level expression `e as T` (else parenthesize) |
| 5 | `..` | Range | Spec and `for` headers |
| 6 | `\|` | Bitwise or | Unsigned only |
| 7 | `^` | Bitwise xor | |
| 8 | `&` | Bitwise and | |
| 9 | `<<` `>>` | Shifts (rhs is `u8`) | Abort if shift ≥ width; bits shifted out are lost |
| 10 | `+` `-` | Add, subtract | Abort on overflow/underflow |
| 11 | `*` `/` `%` | Multiply, divide, remainder | Abort on overflow or division by zero |

Unary prefix (bind tighter than binary): `!e`, `-e` (Aptos 2.3, signed), `&e`, `&mut e` (Sui also `& mut e`), `*e` (needs `copy`), `move x`, `copy x`. Postfix (tightest): `e.f`, `e.0`, `e[i]`, `e(args)`, `e.m(args)`, `e.m!(args)`. Lowest of all: `=` and the Aptos 2.1 compound assignments, and the Aptos variant test `e is V | W`, `|~` (spec state labels, Aptos 2.4).

```move
// (real, Aptos Move Book, "Primitive Types" / "Move 2.0")
(x as u8)   x as u8   (1 + 3 as u128)   (x as u64) + (y as u64)
function(x as u256)                          // 2.0: no parens needed at top level
```

Casts work only between integer types and abort if the value does not fit. There are no user-defined operators and no overloading.

## 10. Errors

```move
// (real, Aptos Move Book, "Abort and Assert")
abort 42;                                   // u64 code; type of `abort e` is any type
assert!(n > 0, EMPTY_VECTOR);               // aborts with the code if false
assert!(balance >= amount);                 // 2.0: code optional (0xCA26CBD9BE0B0000)
abort b"insufficient balance";              // 2.4: UTF-8 message, ≤ 1024 bytes
assert!(balance >= amount, b"insufficient balance");             // 2.4
assert!(idx < len, b"index {} out of bounds for vector of length {}", idx, len); // 2.4, 1–4 args
assert_eq!(left, right);   assert_ne!(left, right, b"mismatch for key {}", key);  // 2.4
```

```move
// (real, Sui reference "Clever Errors" and migration guide)
#[error]
const ENotAuthorized: vector<u8> = "The caller is not authorized to perform this action";
assert!(is_authorized, ENotAuthorized);     // abort code encodes line, constant name, value
#[error(code = 0)]                          // explicit 8-bit code stored in its own field
const EObjectAlreadyExists: vector<u8> = b"Derived object is already claimed.";
if (!is_valid) abort;                       // 2024: bare abort, code derived from location
assert!(is_valid);
```

There is no `try`/`catch`, `?`, `finally`, `defer` or exception type; an abort reverts the whole transaction. Recoverable failures return `Option<T>` (or an enum such as the Aptos book's `Result<T>`). Arithmetic, casts, out-of-range vector access, missing storage resources and enum field selection on the wrong variant also abort.

Tests (§14) assert aborts with `#[expected_failure(abort_code = …, location = …)]`.

## 11. Effects, async and concurrency

Move has no effect declarations, handlers, async/await, generators, threads, channels, actors or cancellation syntax. Code runs single-threaded inside a transaction. The effect-like syntax is:

```move
// (real, Aptos Move Book, "Global Storage")
public fun extract_balance(addr: address): u64 acquires Balance {   // Aptos: may borrow/move Balance
    let Balance { value } = move_from<Balance>(addr);
    value
}
// 2.2: `acquires` is optional and inferred
#[module_lock] fun transfer(from: address, to: address, amount: u64, notify: |u64|) { /* … */ }
#[randomness] entry fun roll(user: &signer) { /* uses aptos_framework::randomness */ }
```

```move
// (sketch, Aptos grammar "AccessSpecifier"; unverified beyond the grammar comment)
fun f(a: address) acquires R(a), Config(*) { /* access restricted to these addresses */ }
```

Sui expresses observable inputs as ordinary parameters: `ctx: &mut TxContext`, `clock: &Clock`, `r: &Random`, `cap: &AdminCap`. Events are library calls: `event::emit(MyEvent { … })` (both; Aptos event structs carry `#[event]`). Parallelism is the chain's (Aptos Block-STM; Sui owned vs shared objects), with no syntax in Move. Resource scopes are hot-potato values (§17).

## 12. Ownership and memory syntax

```move
// (real, Aptos Move Book, "References")
&e          // immutable reference to a local, field or vector element
&mut e      // mutable reference
&e.f        &mut e.f    &a.b.c      // field paths (extend an existing reference too)
*r          // read through a reference (needs `copy`)
*r = v      // write through a reference (needs `drop` on the old value)
freeze(r)   // &mut T -> &T (also inferred)
copy x      move x
```

```move
// (sketch)
fun get(v: &vector<u64>, i: u64): &u64 { &v[i] }    // returned refs must derive from ref params
let r: &&u64 = &&x;                                  // error: no references to references
```

Abilities (`has copy, drop, store, key`), constraints (`T: drop`), `phantom` and function-type abilities (`|u64|u64 has copy`) are the ownership annotations. There are no lifetimes, no explicit allocation, no pointers, no `Box`, no `unsafe`. Mutable access to storage goes through `borrow_global_mut<T>(a)` / `&mut T[a]` (Aptos) or `&mut obj` parameters (Sui). Aptos `std::mem::swap(&mut a, &mut b)` and `std::mem::replace` are library functions.

## 13. Modules and visibility

### Modules, address blocks, scripts

```move
// (real, Aptos Move Book, "Modules and Scripts")
module 0x42::example {
    struct Example has copy, drop { i: u64 }
    use std::debug;
    friend 0x42::another_example;
    const ONE: u64 = 1;
    public fun print(x: u64) { debug::print(&x) }
}
module example_addr::example { /* named address */ }
address 0x42 {                        // address block holding several modules
    module m { /* … */ }
    module other { /* … */ }
}
script {                              // Aptos: one function, run as a transaction
    use std::debug;
    const ONE: u64 = 1;
    fun main(x: u64) { debug::print(&(x + ONE)) }
}
```

```move
// (real, Sui reference, "Modules" and migration guide)
module book::my_module;               // 2024 module label: the rest of the file is the module
use std::debug;
public struct Book {}
```

Members may appear in any order. Sui has no scripts (transactions are programmable transaction blocks built off chain).

### Imports

```move
// (real, Aptos Move Book, "Uses and Aliases")
use std::vector;                       // module alias `vector`
use std::vector as V;
use std::vector::empty;                // member
use std::vector::empty as empty_vec;
use std::vector::{push_back, length as len, pop_back};
use std::vector::{Self, empty};        // Self = the module itself
fun f() { use std::vector; vector::empty<u8>(); }   // `use` inside an expression block
```

```move
// (real, Sui reference, "Nested imports")
use std::{
    vector::{Self as vec, push_back},
    string::{String, Self as str}
};
```

Sui imports some names implicitly (Sui Move Book, "Standard Library" and "Sui Framework"): `std::vector`, `std::option`, `std::option::Option`, `std::internal` (as a module), `sui::object`, `sui::object::ID`, `sui::object::UID`, `sui::tx_context`, `sui::tx_context::TxContext`, `sui::transfer`. `String` still needs `use std::string::String`.

### Friends

```move
// (real, Aptos Move Book, "Friends")
module 0x42::a {
    friend 0x42::b;          // or: use 0x42::b; friend b;
    public(friend) fun f() {}
}
```

A module cannot befriend itself or a module at another address. Sui deprecates `friend` in favour of `public(package)`.

### Visibility summary

| Item | Default | Options |
| --- | --- | --- |
| Function | module-private | `public`, `public(package)` / `package`, `public(friend)` / `friend`, `entry` |
| Struct/enum operations | module-private | Aptos 2.4: `public`, `package`, `friend` (not `key` types) |
| Struct/enum type name | public (Aptos) / must write `public` (Sui) | — |
| Constant | module-private | Aptos 2.4: `public`, `package`, `friend` |
| Field | module-private | follows Aptos 2.4 struct visibility |

### Packages and named addresses

```toml
# (real, Aptos Move Book, "Packages")
[package]
name = "AName"
version = "0.0.0"
upgrade_policy = "compatible"     # Aptos; or "immutable"

[addresses]
address_to_be_filled_in = "_"
specified_address = "0xB0B"

[dependencies]
LocalDep = { local = "projects/move-awesomeness", addr_subst = { "std" = "0x1" } }
MoveStdlib = { git = "https://github.com/aptos-labs/aptos-framework", subdir="move-stdlib", rev = "mainnet" }

[dev-addresses]
address_to_be_filled_in = "0x101010101"
```

Sui manifests add `edition = "2024"` under `[package]` and `[lints]`/`[warnings]` tables. A package is `Move.toml` plus `sources/`, `tests/`, `scripts/` (Aptos), `examples/`.

## 14. Metaprogramming syntax

### Attributes

```text
(real, Aptos grammar) Attributes = ("#" "[" Comma<Attribute> "]")*
Attribute = <AttributeName> | <AttributeName> "=" <AttributeValue> | <AttributeName> "(" Comma<Attribute> ")"
```

| Attribute | Dialect | Effect |
| --- | --- | --- |
| `#[test]`, `#[test(a = @0x1, b = @0x2)]` | Both (signer params: Aptos) | Unit test |
| `#[expected_failure]`, `(abort_code = C, location = Self)`, `(arithmetic_error \| vector_error \| out_of_gas, minor_status = n, …)` | Both | Test must abort as described |
| `#[test_only]` | Both | Only in test builds (module, member, `use`, Aptos named address) |
| `#[random_test]` | Sui | Property test; primitive parameters get random values |
| `#[mode(name, …)]` | Sui | Conditional compilation; `#[test_only]` ≡ `#[mode(test)]`; any mode ⇒ not publishable |
| `#[error]` | Sui | Constant usable as a clever abort code |
| `#[syntax(index)]` | Sui | Function implements `e[i, …]` for its type |
| `#[allow(unused_variable)]`, `#[allow(lint(...))]`, `#[lint::skip(...)]` | Both | Warning/linter control |
| `#[persistent]`, `#[module_lock]` | Aptos 2.2 | Storable function values; reentrancy lock |
| `#[view]`, `#[event]`, `#[randomness]` | Aptos | Read-only API, event type, randomness entry |
| `#[resource_group]`, `#[resource_group_member(group = …)]` | Aptos | Storage grouping (framework docs; not in the book) |
| `#[ext(...)]` | Both | Uninterpreted, read by tools (e.g. the Sui Prover) |

### Macros and inlining

```move
// (real, Sui reference, "Macro Functions")
macro fun map<$T, $U>($v: vector<$T>, $f: |$T| -> $U): vector<$U> {
    let mut v = $v;                  // bind once: arguments are substituted by expression
    v.reverse();
    let mut result = vector[];
    while (!v.is_empty()) { result.push_back($f(v.pop_back())); };
    result
}
let doubled: vector<u64> = map!(v, |x| 2 * x);
macro fun create_two($f: |_| -> Box<_>): (Box<u8>, Box<u16>) { ($f(0u8), $f(0u16)) }   // `_` types
```

Aptos uses `inline fun` (§4) for the same purpose. `assert!`, `assert_eq!`, `assert_ne!` are compiler-provided macros on Aptos; on Sui `assert!` is an ordinary macro.

### Index syntax (Sui)

```move
// (real, Sui reference, "Index Syntax")
#[syntax(index)]
public fun borrow<T>(s: &Matrix<T>, i: u64, j: u64): &T { /* … */ }
#[syntax(index)]
public fun borrow_mut<T>(s: &mut Matrix<T>, i: u64, j: u64): &mut T { /* … */ }
let m_0_0 = mat[0, 0];          // copy matrix::borrow(&mat, 0, 0)
*(&mut m[i, j]) = 2;            // matrix::borrow_mut
```

Aptos index notation (2.0) is fixed: `v[i]`, `&v[i]`, `&mut v[i]` on vectors, and `T[addr]`, `&T[addr]`, `&mut T[addr]` on storage (§17).

### Module extensions (Sui, 2024.alpha)

```move
// (real, Sui reference, "Module Extensions")
#[test_only]
extend module pyth::price_info;      // adds test-only members with access to private types
```

### Compile-time blocks, reflection, quotation

No quotes, splices, compile-time functions or derive. Constants are folded (§3). `__COMPILE_FOR_TESTING__` (Aptos) is the only build-time value. Reflection is library calls: Aptos `type_info::type_of<T>()`, `type_info::type_name<T>()`, `std::reflect::resolve<F>(addr, &module, &func)` (AIP-133); Sui `std::type_name::with_defining_ids<T>()`, `with_original_ids<T>()`, `defining_id<T>()`.

## 15. Specification and proof syntax

The Move Specification Language (MSL) is Aptos-maintained and checked by `aptos move prove`; it is erased from bytecode. Sui's 2024 edition removed `spec`/`invariant` as keywords and deprecates spec-only operators; Sui verification uses separate tools (end of this section).

### Where spec blocks go

```move
// (real, Aptos Move Book, "Move Specification Language")
module addr::M {
  public fun increment(a: address) acquires Counter {
    let r = borrow_global_mut<Counter>(a);
    spec { /* inline: assert / assume / loop invariant at this point */ };
    r.value = r.value + 1;
  }
  spec increment { /* function spec */ }
  spec increment(a: address) { /* with signature, for readability */ }
  spec Counter { /* struct invariants */ }
  spec schema Schema { /* reusable conditions */ }
  spec fun f(x: num): num { /* helper */ }
  spec module { /* pragmas, global invariants, ghost variables, axioms, lemmas */ }
}
spec addr::M { spec increment { /* … */ } }   // separate specification module
```

### Spec types and expressions

```move
// (sketch, from Aptos Move Book "Expressions")
num                                   // unbounded signed integer: all non-bitwise integers widen to it
type                                  // type of types, for quantifiers
range                                 // i..j
p ==> q        p <==> q               // implication, equivalence
forall x: address where exists<R>(x): global<R>(x).v > 0
exists i in 0..len(v): v[i] == 0
forall x: num, y: num {f(x), f(y)}: f(x) <= f(y)      // explicit triggers
choose a: address where exists<R>(a) && global<R>(a).value > 0
choose min i: num where in_range(v, i) && v[i] == 2
v[i]   v[i..j]   len(v)   concat(v, w)   contains(v, x)   index_of(v, x)   vec<T>()   vec(x)
global<T>(a)   exists<T>(a)   T[a]                   // storage reads
old(e)   result   result_1                           // pre-state, return value(s)
update(v, i, x)   update_field(s, f, x)              // functional updates
int2bv(x)   bv2int(b)   TRACE(e)   MAX_U64           // conversions, debug, bounds
{ let x = foo(); x + x }   if (c) a else b           // limited sequencing
::len(v)                                             // builtin when shadowed
```

`&T`, `&mut T` and `T` are the same type in specs; `&`, `&mut` and `*` are not available.

### Function conditions

```move
// (real, Aptos Move Book, "Move Specification Language")
spec increment {
    pragma aborts_if_is_partial = false;      // default: aborts_if is an "if and only if"
    requires global<Counter>(a).value < 255;  // caller obligation
    aborts_if !exists<Counter>(a);
    aborts_if global<Counter>(a).value == 255 with EXECUTION_FAILURE;
    aborts_with 3, EXECUTION_FAILURE;         // allowed codes
    ensures global<Counter>(a).value == old(global<Counter>(a)).value + 1;
    modifies global<Counter>(a);              // frame (with pragma opaque)
    let addr = signer::address_of(account);   // spec let: pre-state
    let post v = global<Counter>(a).value;    // spec let: post-state
    invariant x < 10;                         // = requires + ensures
}
```

Grammar-only conditions (Aptos parser): `decreases e;`, `emits msg to handle [if c];`, `succeeds_if` (contextual keyword); not covered in the 2026 book (unverified).

### Invariants

```move
// (real, Aptos Move Book)
spec Counter { invariant value < 128; }                         // struct invariant, checked at pack
spec module {
    invariant forall a: address where exists<Counter>(a): global<Counter>(a).value > 0;  // global
    invariant<T> forall a: address where exists<Counter<T>>(a): global<Counter<T>>(a).value > 0;
    invariant update forall a: address where old(exists<Counter>(a)) && exists<Counter>(a):
        global<Counter>(a).value <= old(global<Counter>(a).value);                         // two-state
    invariant [global, isolated] exists<T1>(a) == exists<T2>(a);      // properties in [ … ]
    invariant [suspendable] P;
}
spec setup { pragma disable_invariants_in_body; }               // or delegate_invariants_to_caller
```

### Inline assertions and loop invariants

```move
// (real, Aptos Move Book)
spec { assume x > y; };
spec { assert z > 2 * y; };
loop { spec { invariant x <= n; }; if (x < n) x = x + 1 else break };
for (i in 0..n spec { invariant i <= n; invariant sum == i * (i - 1) / 2; }) { sum = sum + i; };
for (i in 0..n) { sum = sum + i; } spec { invariant i <= n; };
while ({ spec { assert front_index + back_index == vlen - 1; }; (front_index < back_index) }) { … };
```

### Helpers, ghost state, axioms, schemas

```move
// (real, Aptos Move Book)
spec fun exists_balance<Currency>(a: address): bool { exists<Balance<Currency>>(a) }
spec fun something(x: num): num;                          // uninterpreted
spec module {
    axiom forall x: num: something(x) == x + 1;           // trusted; --check-inconsistency smoke test
    global sum_of_counters: num;                          // ghost ("specification") variable
    global some_generic_var<T>: num;
    apply Unchanged to * except initialize;               // schema applied by name pattern
    apply TotalSupplyTracked<CoinType> to *<CoinType> except initialize;
}
spec schema IncrementAborts {
    a: address;                                           // schema variables bind to the context
    aborts_if !exists<Counter>(a);
}
spec increment { include IncrementAborts; }
spec f { include IncrementAborts{a: some_helper_address()}; }
spec g { include P ==> IncrementAborts; include if (c) S1 else S2; include S1 && S2; }
spec schema Unchanged { let resource = global<R>(ADDR); ensures resource == old(resource); }
```

`invariant pack` / `invariant unpack` for ghost updates are documented as "currently not implemented".

### Pragmas and properties

```move
// (real, Aptos Move Book)
spec module { pragma verify = false; }
spec increment { pragma verify = true; pragma opaque; pragma timeout = 60; }
spec hash {
    pragma opaque;
    ensures [concrete] result == compute(v);
    ensures [abstract] result == spec_hash_abstract(v);    // trusted abstraction
}
// others: intrinsic, seed, split_vcs_by_assert, verify_duration_estimate,
//         aborts_if_is_partial, aborts_if_is_strict, bv = b"0", bv_ret = b"0"; property [deactivated]
```

### Compositional specs (Aptos 2.4)

```move
// (real, Aptos Move Book, "Compositional Specifications")
spec apply_seq {
    let y = result_of<f>(x);
    requires requires_of<f>(x) && requires_of<f>(y);
    aborts_if aborts_of<f>(x) || aborts_of<f>(y);
    ensures result == result_of<f>(y);
}
apply_opaque(|y| y + 5 spec { ensures result == y + 5; }, x)   // spec on a closure
spec apply_mixed {
    pragma opaque;
    modifies Data[x];
    reads_of<f> Config;                         // frame of a function parameter
    modifies_of<f>(a: address) Data[a];
    ensures ensures_of<f>(x, result);
}
spec fun counter_increased(addr: address): bool {               // two-state spec function
    old(Counter[addr].value) < Counter[addr].value
}
spec double_update(addr: address, v1: u64, v2: u64) {           // state labels
    ensures ..S |~ update<Counter>(addr, update_field(old(Counter[addr]), value, v1));
    ensures S.. |~ update<Counter>(addr, update_field(S |~ Counter[addr], value, v2));
}
ensures ..S |~ publish<Counter>(addr, Counter{value: 0});       // mutation primitives:
ensures cond ==> remove<Counter>(addr);                         //   publish / remove / update
```

`S1..S2 |~ e` evaluates `e` between two named states; `..S`, `S..` and `S` are the entry-to-S, S-to-exit and single-state forms. `folds_of` (capture-accumulating lambdas) and quantification over states (`forall S in *`) appear in the same chapter and the 2026 higher-order paper.

### Proofs and lemmas (Aptos 2.4)

```move
// (real, Aptos Move Book, "Proofs and Inference")
spec double {
    aborts_if 2 * x > MAX_U64;
    ensures result == 2 * x;
} proof {
    assert x + x == 2 * x;                 // extra verification condition
    assume [trusted] x < 1000;             // unproved fact; warning
    let y = x + 1;
    if (x > 10) { assert y > 11; } else { assert y <= 11; }   // case split
    split e;                               // bool/enum case split
    calc(a == b <= c);                     // one VC per step
    post assert result == 2 * x;           // checked at the return point
    apply monotonicity(x, y);              // use a lemma
    forall x: num, y: num {sum(x), sum(y)} apply monotonicity(x, y);
}
spec lemma monotonicity(x: num, y: num) {
    requires 0 <= x;  requires x <= y;
    ensures sum(x) <= sum(y);
} proof {
    if (x < y) { assert sum(y - 1) <= sum(y); apply monotonicity(x, y - 1); }
}
spec module { lemma add_zero_left(x: u64) { ensures 0 + x == x; } }   // shortcut form
```

### Sui verification syntax (outside the language)

```move
// (real, asymptotic-code/sui-prover README; specs are ordinary Move in a spec mode)
#[mode(spec), ext(spec(prove, target = amm::simple_lp::withdraw))]
fun withdraw_spec<T>(pool: &mut Pool<T>, shares_in: Balance<LP<T>>): Balance<T> {
    requires(shares_in.value() <= pool.shares_value());
    let old_pool = clone!(pool);
    let result = pool.withdraw(shares_in);
    ensures(pool.shares_value().to_int().mul(old_pool.balance_value().to_int())
        .lte(old_pool.shares_value().to_int().mul(pool.balance_value().to_int())));
    result
}
```

### Tests as syntax

```move
// (real, Aptos Move Book, "Unit Tests")
#[test] fun this_is_a_test() { /* … */ }
#[test, expected_failure] public fun aborts() { abort 1 }
#[test] #[expected_failure(abort_code = 0, location = Self)] fun f() { 1/0; }
#[test] #[expected_failure(vector_error, minor_status = 1, location = Self)] fun g() { /* … */ }
#[test(arg = @0xC0FFEE)] fun with_signer(arg: signer) { /* … */ }
#[test_only] module 0x42::helpers { /* … */ }
```

```move
// (real, Sui Move Book, "Random Inputs")
#[random_test]
fun test_safe_add_never_overflows(a: u64, b: u64) {
    let result = safe_add(a, b);
    assert!(result >= a && result >= b);
}
```

## 16. Foreign interface

No user FFI. `native fun` and `native struct` declare items implemented in Rust by the node and are accepted only in framework packages ("Without modifying the VM source code, a programmer cannot add new native functions", Aptos Move Book).

```move
// (real, Aptos Move Book; Aptos type_info.move)
module std::vector {
    native public fun empty<Element>(): vector<Element>;
}
public native fun type_of<T>(): TypeInfo;
```

The boundary to the outside world is the transaction: BCS-encoded arguments to `entry` functions (Aptos also `#[view]` functions and scripts; Sui programmable transaction blocks).

## 17. Language-specific forms

### Global storage operators (Aptos)

```move
// (real, Aptos Move Book, "Global Storage")
move_to<T>(&signer, T)                       // publish under signer's address; aborts if present
move_from<T>(address): T                     // remove; aborts if absent
borrow_global<T>(address): &T
borrow_global_mut<T>(address): &mut T
exists<T>(address): bool
// 2.0 index notation
&T[addr]   &mut T[addr]   T[addr]   T[addr] = x   T[addr].field   T[addr].field = x   &mut T[addr].field
```

`T` must have `key` and be declared in the current module. Generic `T` indexes storage per instantiation (`borrow_global<Coin<T>>(a)`).

### Objects and ownership (Sui)

```move
// (sketch, from Sui Move Book "Storage Functions", "Dynamic Fields", "One Time Witness")
public struct Config has key { id: UID, message: String }
let c = Config { id: object::new(ctx), message };   // fresh UID from the transaction context
transfer::transfer(c, recipient);                    // internal: only Config's module
transfer::public_transfer(obj, recipient);           // requires key + store
transfer::share_object(c);                           // shared, consensus-ordered
transfer::freeze_object(c);                          // immutable forever
let Config { id, message: _ } = c;  id.delete();     // delete an object
sui::dynamic_field::add(&mut parent.id, b"hat_key", hat);   // dynamic fields keyed by name

public struct MY_COIN has drop {}                    // one-time witness: module name, uppercase
fun init(otw: MY_COIN, ctx: &mut TxContext) { /* runs once, at publish */ }
```

### Abilities as protocols: the hot potato

```move
// (real, Sui Move Book, "Entry Functions")
public struct Loan { amount: u64 }              // no abilities: must be repaid in this transaction
public fun issue(bank: &mut Bank, amount: u64): (Balance<SUI>, Loan) { /* … */ }
public fun repay(bank: &mut Bank, loan: Loan, repayment: Balance<SUI>) {
    let Loan { amount } = loan;
    assert!(repayment.value() == amount);
    bank.holdings.join(repayment);
}
```

### Programmable transaction blocks (Sui; not Move syntax)

```text
(real, Sui Move Book, "What is a Transaction")
Inputs:
- sender = 0xa11ce
Commands:
- payment = SplitCoins(Gas, [ 1000 ])
- item = MoveCall(0xAAA::market::purchase, [ payment ])
- TransferObjects(item, sender)
```

## 18. A complete file

**(sketch, Sui Move 2024; every form is documented in the Sui Move Book or Reference)** A shared counter with an admin capability, an enum mode, a clever error, an event, method calls, a macro loop, and a test.

```move
/// A shared counter that an admin can pause.
module counter::counter;

use sui::event;

#[error]
const EPaused: vector<u8> = b"Counter is paused";

/// Authority to change the mode. Only `init` creates one.
public struct AdminCap has key { id: UID }

public enum Mode has copy, drop, store {
    Running,
    Paused { reason: u8 },
}

public struct Counter has key {
    id: UID,
    value: u64,
    mode: Mode,
}

public struct Incremented has copy, drop { by: u64, value: u64 }

fun init(ctx: &mut TxContext) {
    transfer::transfer(AdminCap { id: object::new(ctx) }, ctx.sender());
    transfer::share_object(Counter { id: object::new(ctx), value: 0, mode: Mode::Running });
}

public fun increment_by(c: &mut Counter, by: u64) {
    assert!(c.mode == Mode::Running, EPaused);
    c.value = c.value + by;                      // aborts on overflow
    event::emit(Incremented { by, value: c.value });
}

public fun bump_all(cs: &mut vector<Counter>, by: u64) {
    cs.length().do!(|i| increment_by(&mut cs[i], by));
}

public fun set_mode(_: &AdminCap, c: &mut Counter, mode: Mode) {
    c.mode = mode;
}

public fun is_paused(c: &Counter): bool {
    match (&c.mode) {
        Mode::Paused { .. } => true,
        Mode::Running => false,
    }
}

public fun value(c: &Counter): u64 { c.value }

#[test_only]
public fun new_for_testing(ctx: &mut TxContext): (Counter, AdminCap) {
    (
        Counter { id: object::new(ctx), value: 0, mode: Mode::Running },
        AdminCap { id: object::new(ctx) },
    )
}

#[test, expected_failure(abort_code = EPaused)]
fun paused_counter_aborts() {
    let mut ctx = tx_context::dummy();
    let (mut c, cap) = new_for_testing(&mut ctx);
    c.increment_by(2);
    assert!(c.value() == 2);
    set_mode(&cap, &mut c, Mode::Paused { reason: 1 });
    assert!(c.is_paused());
    c.increment_by(1);                           // aborts here
    abort                                        // linear `c` and `cap` never reach the end
}
```

## 19. Syntax that changed recently or is unstable

| Change | Dialect, version | Status |
| --- | --- | --- |
| Enums, `match` on enums | Aptos 2.0 (2024); Sui 2024 edition | Stable |
| Receiver syntax `x.f()` | Aptos 2.0 (`self` param); Sui 2024 (first param of the module's type) | Stable |
| Index notation `v[i]`, `T[addr]` | Aptos 2.0 | Stable |
| `#[syntax(index)]` user index functions | Sui 2024 | Stable |
| Positional structs, `..` partial patterns | Aptos 2.0; Sui 2024 | Stable |
| `package fun` / `friend fun` shorthands; `public(package)` | Aptos 2.0; Sui 2024 (`friend` deprecated) | Stable |
| `assert!` without code; casts without parentheses; left-to-right evaluation order | Aptos 2.0 | Stable |
| `acquires` checked across call-graph cycles (rejects previously accepted code) | Aptos 2.0 | Stable |
| Compound assignment `+=` etc.; loop labels; `_` parameters bind nothing | Aptos 2.1 | Stable |
| Function values, function types with abilities, `#[persistent]`, `#[module_lock]`; optional `acquires`; `<` on all types | Aptos 2.2 | Stable |
| Signed integers `i8`…`i256`, unary `-`; builtin `MAX_*`/`MIN_*` constants | Aptos 2.3 | Stable; CLI default language version |
| Abort messages, formatted `assert!`, `assert_eq!`/`assert_ne!` | Aptos 2.4 | Latest (opt-in via `--language-version`) |
| `public`/`package`/`friend` structs, enums and constants | Aptos 2.4 | Latest |
| `match` on primitives, ranges, references, mixed tuples | Aptos 2.4 | Latest |
| Compositional specs, state labels, proofs and lemmas | Aptos 2.4 | MSL "should be considered evolving" |
| `for` upper bound evaluated outside the iterator's scope | Aptos 2.5 (book text; 2.5 not released as of 2026-12-20) | Changes behaviour of `for (i in 0..i)`; compiler warns |
| `std::reflect::resolve` | Aptos framework, AIP-133 (merged 2025-11) | Library |
| `public struct` required; `let mut`; module label `module a::m;`; `macro fun`; `use fun`; `"…"` string literals; bare `abort`; `#[error]` clever errors | Sui 2024 edition | Stable; `sui move migrate` rewrites legacy code |
| `spec`, `invariant` no longer keywords; spec-only operators (`==>`, `..`) rejected | Sui 2024 edition | Specs moved to external provers |
| `#[mode(...)]` compilation modes | Sui (2025–2026) | Stable |
| `extend module` | Sui `2024.alpha` edition | In development |
| `script { … }` blocks | Aptos only; never on Sui | Supported |
| `public(friend)` | Both: accepted; Aptos discourages in favour of `friend`, Sui deprecates in favour of `public(package)` | Deprecated (Sui) |

## Sources

All read 2026-12-20.

- The Move on Aptos Book (source `aptos-core/third_party/move/documentation/book/src/`): [move-versions](https://aptos-labs.github.io/move-book/move-versions.html), [primitive-types](https://aptos-labs.github.io/move-book/primitive-types.html), [vector](https://aptos-labs.github.io/move-book/vector.html), [variables](https://aptos-labs.github.io/move-book/variables.html), [tuples](https://aptos-labs.github.io/move-book/tuples.html), [functions](https://aptos-labs.github.io/move-book/functions.html), [structs-and-enums](https://aptos-labs.github.io/move-book/structs-and-enums.html), [generics-and-abilities](https://aptos-labs.github.io/move-book/generics-and-abilities.html), [conditionals-and-loops](https://aptos-labs.github.io/move-book/conditionals-and-loops.html), [constants](https://aptos-labs.github.io/move-book/constants.html), [abort-and-assert](https://aptos-labs.github.io/move-book/abort-and-assert.html), [references](https://aptos-labs.github.io/move-book/references.html), [global-storage](https://aptos-labs.github.io/move-book/global-storage.html), [modules-and-packages](https://aptos-labs.github.io/move-book/modules-and-packages.html), [unit-testing](https://aptos-labs.github.io/move-book/unit-testing.html), [spec-lang](https://aptos-labs.github.io/move-book/spec-lang.html), [spec-compositional](https://aptos-labs.github.io/move-book/spec-compositional.html), [spec-proofs](https://aptos-labs.github.io/move-book/spec-proofs.html)
- The Move Reference (Sui) and The Move Book (Sui), cloned from https://github.com/MystenLabs/move-book: [functions](https://move-book.com/reference/functions), [macros](https://move-book.com/reference/functions/macros), [structs](https://move-book.com/reference/structs), [enums](https://move-book.com/reference/enums), [pattern-matching](https://move-book.com/reference/control-flow/pattern-matching), [labeled-control-flow](https://move-book.com/reference/control-flow/labeled-control-flow), [loops](https://move-book.com/reference/control-flow/loops), [method-syntax](https://move-book.com/reference/method-syntax), [index-syntax](https://move-book.com/reference/index-syntax), [uses](https://move-book.com/reference/uses), [modules](https://move-book.com/reference/modules), [modes](https://move-book.com/reference/modes), [extensions](https://move-book.com/reference/extensions), [generics](https://move-book.com/reference/generics), [clever-errors](https://move-book.com/reference/abort-and-assert/clever-errors), [2024 migration guide](https://move-book.com/guides/2024-migration-guide), [random-test](https://move-book.com/testing/random-test), comments chapter, `packages/samples` and `packages/todo_list`
- Compiler sources (grammar comments, keyword lists, precedence tables), fetched read-only: Aptos `third_party/move/move-compiler-v2/legacy-move-compiler/src/parser/{lexer,keywords,syntax}.rs`; Sui `external-crates/move/crates/move-compiler/src/parser/{lexer,keywords,syntax}.rs`
- Sui Prover README: https://github.com/asymptotic-code/sui-prover
- AIP-112 (function values) and AIP-133 (reflection): https://github.com/aptos-foundation/AIPs

Not verified: Aptos or-patterns and at-patterns in `match`; the Aptos lambda capture prefixes (`move |x|`) and `has` suffix on lambdas; Aptos access specifiers with addresses (`acquires R(a)`); MSL `decreases`, `emits`, `succeeds_if`.
