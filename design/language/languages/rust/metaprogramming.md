# Rust: metaprogramming

Rust computes over code in four separate places, each with its own language: `macro_rules!` (pattern-matching on token trees, partly hygienic), procedural macros (ordinary Rust programs that run inside the compiler and rewrite token streams, unhygienic and unsandboxed), `build.rs` (an arbitrary program Cargo runs before compiling a crate), and `const fn` evaluation (a MIR interpreter that runs a growing subset of Rust at compile time). Type-level computation exists through traits and const generics but is awkward. There is no runtime reflection beyond `TypeId` and `Any`; compile-time reflection over types is a 2026 project goal, implemented on nightly as `core::mem::type_info` and not stable. The ecosystem's answer to "derive a structural mapping from a type" is a derive macro, and `serde` is the canonical case. Typed DSLs (SQL checked against a live database, JSX-like view trees, dataframe expressions) are all built from proc macros or builder APIs. Back to [overview](overview.md). Types and traits are on [type-system](type-system.md); compile-time cost of all of this is on [tooling](tooling.md#5-build-times-and-incremental-compilation). Snippets are marked **(real)** (copied or lightly abridged from the cited source) or **(sketch)** (written for this page, not compiled).

## Summary

| Layer | Mechanism | Runs | Sees types? | Status 2026-12-20 |
| --- | --- | --- | --- | --- |
| Token rewriting | `macro_rules!` | Compiler, during expansion | No | Stable; attribute and derive forms nightly |
| Token rewriting with code | Procedural macros (`syn`, `quote`) | Compiler process, as a compiled plugin | No (tokens only) | Stable |
| Code generation before compile | `build.rs` | Cargo, as a host executable | No | Stable |
| Values at compile time | `const fn`, `const {}` blocks, `static` initializers | Compiler's MIR interpreter (the const evaluator, shared with Miri) | Yes | Stable subset; traits in `const` nightly |
| Types indexed by values | Const generics | Type checker | — | Integers, `char`, `bool` stable; ADTs and expressions nightly |
| Type-level functions | Traits with associated types, GATs | Trait solver | — | Stable |
| Reflection at compile time | `core::mem::type_info` (`TypeId::info`, `#[rustc_comptime]`) | Const evaluator | Yes | Nightly; 2026 goal |
| Reflection at run time | `TypeId`, `Any`, `type_name` | Program | Identity only | Stable |

The headline: Rust's macros run **before** type checking and see only tokens, so a macro cannot ask "what are the fields of the type named here?" unless it is attached to that type's definition (a derive). That single constraint shapes every derived structural type in the ecosystem.

---

## 1. Declarative macros: `macro_rules!`

### Patterns over token trees

A `macro_rules!` macro is a list of rules; each **matcher** binds **metavariables** to syntax fragments of a declared kind, and the **transcriber** writes tokens back out. The fragment specifiers are (real, Rust Reference, "Macros by example"): `block`, `expr`, `expr_2021`, `ident`, `item`, `lifetime`, `literal`, `meta`, `pat`, `pat_param`, `path`, `stmt`, `tt` (a single token tree), `ty`, `vis`. Repetition uses `$(...)*`, `$(...)+`, `$(...)?` with an optional separator.

```rust
// (sketch) a vec!-like macro, the canonical first example
macro_rules! my_vec {
    () => { Vec::new() };
    ($($x:expr),+ $(,)?) => {{
        let mut v = Vec::new();
        $( v.push($x); )+
        v
    }};
}
```

### Hygiene is mixed-site

**Hygiene** means that names introduced by a macro do not collide with names at the call site. `macro_rules!` is only partly hygienic (real, Rust Reference):

> "Macros by example have mixed-site hygiene. This means that loop labels, block labels, and local variables are looked up at the macro definition site while other symbols are looked up at the macro invocation site."

```rust
let x = 1;
fn func() {
    unreachable!("this is never called")
}

macro_rules! check {
    () => {
        assert_eq!(x, 1); // Uses `x` from the definition site.
        func();           // Uses `func` from the invocation site.
    };
}

{
    let x = 2;
    fn func() { /* does not panic */ }
    check!();
}
```

Items, types and functions are resolved where the macro is used, so exported macros refer to their own crate through the `$crate` metavariable: `() => { $crate::helper!() }`.

### Limits

| Limit | Consequence |
| --- | --- |
| **Follow-set restrictions**: an `expr` or `stmt` fragment may only be followed by `=>`, `,` or `;`; `pat_param` by `=>`, `,`, `=`, `|`, `if`, `in` | Grammar of the macro's input is constrained to keep future syntax unambiguous |
| A parsed fragment (`$e:expr`) is opaque afterwards: it cannot be re-matched against literal tokens | Macros that need to inspect an expression must take `tt`s and parse them by recursion ("tt-munchers") |
| No counting, arithmetic, string building or `if` over matched input | Recursion depth limits (`#![recursion_limit]`) and quadratic expansion in tt-munchers |
| No type information | A macro cannot know whether `$t:ty` is `Copy`, or what fields a struct has |
| Only function-like on stable | Attributes and derives need proc macros |

**Status of improvements.** Declarative attribute and derive macros (RFC 3697, RFC 3698, by Josh Triplett) are implemented on nightly behind `macro_attr` and `macro_derive` (tracking issues #143547, #143549). A rule prefixed with `attr(...)` becomes an attribute (real, RFC 3697):

```rust
macro_rules! main {
    attr() ($func:item) => { make_async_main!($func) };
    attr(threads = $threads:literal) ($func:item) => { make_async_main!($threads, $func) };
}

#[main]
async fn main() { ... }

#[main(threads = 42)]
async fn main() { ... }
```

The 2026 goal "Declarative (macro_rules!) macro improvements" aims to stabilize both and states the long-term design goal: "There should never be a capability that requires using a proc macro", with planned work on "macro fragment fields (aligning with the planned work on reflection), and comptime `macro fn` macros". rust-analyzer did not yet support the declarative attribute/derive forms (issue #21043).

**Macros 2.0** (`macro` items with definition-site hygiene, `#![feature(decl_macro)]`, tracking issue #39412) has been on nightly since 2017 and is used inside the standard library; it is not on a stabilization path that I could find.

---

## 2. Procedural macros

### Three kinds, one signature

A **procedural macro** is a Rust function compiled into a separate `proc-macro` crate, loaded by the compiler as a plugin, and called on a `TokenStream` (real, Rust Reference, "Procedural macros"):

```rust
#[proc_macro]                       // function-like: custom!(...)
pub fn make_answer(_item: TokenStream) -> TokenStream {
    "fn answer() -> u32 { 42 }".parse().unwrap()
}

#[proc_macro_derive(AnswerFn)]      // derive: #[derive(AnswerFn)]
pub fn derive_answer_fn(_item: TokenStream) -> TokenStream {
    "fn answer() -> u32 { 42 }".parse().unwrap()
}

#[proc_macro_attribute]             // attribute: #[return_as_is]
pub fn return_as_is(_attr: TokenStream, item: TokenStream) -> TokenStream {
    item
}
```

A derive can only **add** items next to the type; an attribute **replaces** the item it annotates; a function-like macro replaces its call. Derives may declare **helper attributes** (`#[proc_macro_derive(WithHelperAttr, attributes(helper))]`), which is how `#[serde(rename = "...")]` works.

### `syn` and `quote`: parse, then quasi-quote

The compiler hands over tokens, not an AST. Almost every proc macro uses `syn` (a full Rust parser as a library) and `quote` (quasi-quotation: Rust code as a template with `#var` holes). The canonical derive (real, `syn` repository, `examples/heapsize/heapsize_derive/src/lib.rs`, abridged):

```rust
#[proc_macro_derive(HeapSize)]
pub fn derive_heap_size(input: proc_macro::TokenStream) -> proc_macro::TokenStream {
    // Parse the input tokens into a syntax tree.
    let input = parse_macro_input!(input as DeriveInput);
    let name = input.ident;

    // Add a bound `T: HeapSize` to every type parameter T.
    let mut generics = input.generics;
    add_trait_bounds(&mut generics);
    let (impl_generics, ty_generics, where_clause) = generics.split_for_impl();

    let sum = heap_size_sum(&input.data);

    let expanded = quote! {
        impl #impl_generics ::heapsize::HeapSize for #name #ty_generics #where_clause {
            fn heap_size_of_children(&self) -> usize {
                #sum
            }
        }
    };
    proc_macro::TokenStream::from(expanded)
}
```

The field walk uses the field's **span** (source location) so errors point at the right field (real, same file):

```rust
let recurse = fields.named.iter().map(|f| {
    let name = &f.ident;
    let field_access = quote_spanned!(f.span()=> &self.#name);
    quote! {
        ::heapsize::HeapSize::heap_size_of_children(#field_access)
    }
});
quote! {
    0 #(+ #recurse)*
}
```

Two things to notice. The macro adds `T: HeapSize` to every type parameter **syntactically**, because it cannot know which parameters actually need it (the classic "derive adds over-strict bounds" problem). And `Data::Enum(_) | Data::Union(_) => unimplemented!()`: the macro sees syntax, so every shape of type is a case the author must handle by hand.

### Hygiene limits

(Real, Rust Reference): "Procedural macros are *unhygienic*. This means they behave as if the output token stream was simply written inline to the code it's next to." Authors are told to use absolute paths (`::std::option::Option`) and unlikely names (`__internal_foo`). `Span::mixed_site()` (stable since 1.45) gives `macro_rules!`-style hygiene for locals; `Span::def_site()` (full definition-site hygiene) is unstable.

### Running arbitrary code at build time

(Real, Rust Reference): "Procedural macros run during compilation, and thus have the same resources that the compiler has. For example, standard input, error, and output are the same that the compiler has access to. Similarly, file access is the same. Because of this, procedural macros have the same security concerns that Cargo's build scripts have." And: "Panics are caught by the compiler and are turned into a compiler error. Endless loops are not caught by the compiler which hangs the compiler."

Consequences recorded elsewhere:

| Consequence | Evidence |
| --- | --- |
| Opening a project in an editor runs its proc macros (rust-analyzer expands them) | rust-analyzer can be configured to disable proc-macro expansion; no sandbox exists |
| Verifiers trust proc macros | Verus guide: "Rust proc-macros can make arbitrary changes to Rust source code before Verus sees the code… Verus does not prevent such shenanigans" ([verification](verification.md#what-verus-trusts)) |
| Derive output is not cached | 2025 compiler performance survey: "expansion of derive proc macros is not currently cached" |
| Proc macros need a full build of themselves and `syn` before `cargo check` can proceed | 2026 macro goal: proc macros "require a full build of the proc macro crate and its dependencies" and "add a heavy dependency chain (syn/quote/proc-macro2)" |

Two community responses are worth knowing: `watt` (dtolnay) runs proc macros compiled to WebAssembly in an interpreter, which sandboxes them and skips compiling their dependencies; and in 2023 `serde_derive` briefly shipped a precompiled binary to save build time, which was reverted after users objected to unauditable binaries in the build.

---

## 3. Build scripts: `build.rs`

A `build.rs` at a package root is compiled and run by Cargo before the package (real, Cargo book, "Build scripts"):

```rust
// Example custom build script.
fn main() {
    // Tell Cargo that if the given file changes, to rerun this build script.
    println!("cargo::rerun-if-changed=src/hello.c");
    // Use the `cc` crate to build a C file and statically link it.
    cc::Build::new()
        .file("src/hello.c")
        .compile("hello");
}
```

The book lists its uses: "Building a bundled C library", "Finding a C library on the host system", "Generating a Rust module from a specification", "Performing any platform-specific configuration needed for the crate". It talks to Cargo through printed `cargo::` instructions (`rerun-if-changed`, `rustc-link-lib`, `rustc-cfg`, `rustc-env`, `warning`, `error`, `metadata`, …) and writes generated code to `OUT_DIR`, which the crate pulls in with `include!(concat!(env!("OUT_DIR"), "/gen.rs"))`. The book says scripts "should not modify any files outside of that directory"; nothing enforces it.

`build.rs` is the escape hatch for anything the language cannot express at compile time: protobuf/gRPC code from `.proto` files (`prost-build`, `tonic-build`), C bindings (`bindgen`, see [runtime](runtime.md#7-ffi)), embedding git hashes. It sees no Rust types; it generates text.

---

## 4. Compile-time evaluation: `const fn`

### What runs at compile time

A **const context** is a place whose expression must be evaluated during compilation: array lengths, `const` and `static` initializers, enum discriminants, const generic arguments and `const { ... }` blocks (real, Rust Reference, "Constant evaluation"). A `const fn` may be called from one. When it is, "it is interpreted by the compiler at compile time. The interpretation happens in the environment of the compilation target and not the host. So `usize` is `32` bits if you are compiling against a `32` bit system". The evaluator is a MIR interpreter that shares its engine with Miri ([verification](verification.md#4-executable-aliasing-models-miri-stacked-borrows-tree-borrows)).

What is allowed has grown release by release:

| Capability | Stable since |
| --- | --- |
| `let`, `if`, `match`, `loop`, `while` | 1.46 |
| Inline `const { ... }` blocks | 1.79 |
| Floating-point arithmetic in `const fn` | 1.82 |
| `&mut`, `*mut`, `&Cell` in const | 1.83 |
| Copying pointers byte by byte | 1.93 |
| Trait method calls (`impl const Trait`, `T: [const] Trait`) | Nightly (`const_trait_impl`); 2026 goal |
| Heap allocation (`const_heap`, `const_make_global`) | Nightly |
| `for` loops and `?` | Need const traits (`Iterator`, `Try`) |

The const-traits goal states the gap: "const fn on stable are unable to invoke trait methods… people are unable to use `?` to handle results, nor use iterators e.g. `for x in 0..5`." Syntax is still moving: RFC 3762 used `impl const Trait` and `T: [const] Trait`; a September 2026 design meeting on RFC 4008 discussed `const impl` and `const trait` with conditional constness inferred.

### Compile-time panics are assertions

A panic during const evaluation is a compile error, so `const` blocks double as static assertions:

```rust
// (sketch)
const fn checked_port(p: u32) -> u16 {
    assert!(p > 0 && p <= 65535, "port out of range");
    p as u16
}

const HTTP: u16 = checked_port(80);        // fine
const BAD: u16 = checked_port(70_000);     // error[E0080]: evaluation panicked: port out of range

fn buffer<const N: usize>() -> [u8; N] {
    const { assert!(N.is_power_of_two()) }; // checked per instantiation
    [0; N]
}
```

This is the nearest thing to a refinement type that stable Rust offers: the check runs once per constant or monomorphized instance, not as a proof over all inputs. Out-of-bounds indexing and overflow behave the same way: "compiler errors if the value must be evaluated at compile time".

### What it cannot do

No I/O, no reading files (`include_bytes!` and `include_str!` are macros), no access to types beyond `TypeId` and `size_of` until reflection lands (§8), no `async`, and (stable) no traits. Any code that needs the outside world goes to `build.rs` or a proc macro.

---

## 5. Const generics: values in types

**Const generics** let a type or function be parameterized by a value. Stable since 1.51 for "`u8`, `u16`, `u32`, `u64`, `u128`, `usize`, `i8`, `i16`, `i32`, `i64`, `i128`, `isize`, `char` and `bool`" (real, Rust Reference, "Generic parameters"):

```rust
fn foo<const N: usize>(arr: [i32; N]) {
    let x: [i32; N];
    println!("{}", N * 2);
}

struct Foo<const N: usize>([i32; N]);

impl<const N: usize> Foo<N> {
    const CONST: usize = N * 4;
}
```

The restriction that matters for type-level computation (real, same page): "const parameters may only appear as a standalone argument inside of a type or array repeat expression… they cannot be combined with other expressions."

```rust
// Not allowed to combine in other expressions in types, such as the
// arithmetic expression in the return type here.
fn bad_function<const N: usize>() -> [u8; {N + 1}] {
    // Similarly not allowed for array repeat expressions.
    [1; {N + 1}]
}
```

So `fn concat<const A: usize, const B: usize>(…) -> [T; A + B]` is not expressible on stable. And instances are not checked exhaustively (real, same page):

```rust
struct Foo<const B: bool>;
trait Bar {}
impl Bar for Foo<true> {}
impl Bar for Foo<false> {}

fn needs_bar(_: impl Bar) {}
fn generic<const B: bool>() {
    let v = Foo::<B>;
    needs_bar(v); // ERROR: trait bound `Foo<B>: Bar` is not satisfied
}
```

The 2026 "Full Const Generics" goal covers `adt_const_params` (structs and enums as const parameters, "largely complete", RFC pending) and `min_generic_const_args` (associated constants like `Foo<T::ASSOC>`, a prototype); `generic_const_exprs` (arbitrary expressions such as `N + 1`) remains an incomplete feature. These are modelled in a-mir-formality before stabilization.

Compared with a dependently typed language: Rust's const parameters are values in types, but there is no way to state or use a fact about them (`N > 0`) in the type system. The `const { assert!(...) }` trick above is checked at monomorphization, after type checking.

---

## 6. Trait-level computation

### Type-level naturals with `typenum`

Before const generics, and still for arithmetic in types, crates encode numbers as types and arithmetic as trait impls with associated output types (real, `typenum` README):

```rust
use typenum::{Sum, Exp, Integer, N2, P3, P4};

type X = Sum<P3, P4>;
assert_eq!(<X as Integer>::to_i32(), 7);

type Y = Exp<N2, P3>;
assert_eq!(<Y as Integer>::to_i32(), -8);
```

The README's own warning: "Typenum's error messages aren't great, and can be difficult to parse"; a separate tool (`tnfilt`) exists to filter them. `generic-array` (array lengths as typenum types) and `dimensioned` (units of measure) build on it.

### HLists and labelled generics with `frunk`

A **heterogeneous list** (HList) is a type-level linked list `HCons<A, HCons<B, HNil>>`. `frunk` derives a generic representation of a struct as an HList whose elements are labelled by type-level field names, then converts structurally between types (real, `frunk` README):

```rust
#[derive(LabelledGeneric)]
struct NewUser<'a> {
    first_name: &'a str,
    last_name: &'a str,
    age: usize,
}

#[derive(LabelledGeneric)]
struct SavedUser<'a> {
    first_name: &'a str,
    last_name: &'a str,
    age: usize,
}

let s_user: SavedUser = frunk::labelled_convert_from(n_user);

// Uh-oh ! last_name and first_name have been flipped!
#[derive(LabelledGeneric)]
struct DeletedUser<'a> {
    last_name: &'a str,
    first_name: &'a str,
    age: usize,
}

//  This would fail at compile time :)
let d_user: DeletedUser = frunk::labelled_convert_from(s_user);

// This will, however, work, because we make use of the Sculptor type-class
// to type-safely reshape the representations to align/match each other.
let d_user: DeletedUser = frunk::transform_from(s_user);
```

This is the closest Rust gets to TypeScript's mapped types: a derive turns a struct into a type-level record, and trait resolution searches for a reshaping. It works, but costs compile time and produces trait-resolution errors rather than field-level messages.

### Generic associated types

**GATs** (stable since 1.65) let an associated type take parameters, most often a lifetime. The motivating example is a "lending" iterator whose items borrow from the iterator itself (real, Rust blog, "Generic associated types to be stable in Rust 1.65"):

```rust
trait LendingIterator {
    type Item<'a> where Self: 'a;

    fn next<'a>(&'a mut self) -> Option<Self::Item<'a>>;
}
```

GATs also allow type-constructor parameters ("a `Pointer` family" with `type Pointer<T>`), the Rust encoding of higher-kinded types. They are type-level *functions* without type-level *computation*: an impl picks a fixed output.

### Specialization

**Specialization** lets an impl override a more general overlapping impl. It has been on nightly since RFC 1210 (2015) and is still unsound in its full form; the 2026 goal "Specialization: minimal implementation" describes the status (real): "there are soundness issues with this design… A feature gate, `min_specialization`, was split out… not intended as a stable user-facing feature… it is not clear if this subset of specialization is truly sound". The standard library uses `min_specialization` internally (e.g. faster `ToString` for `str`). Stable code imitates it with "autoref specialization" (method resolution preferring `&self` over `&&self` impls), which works only in macro-generated code where the concrete type is known.

---

## 7. Runtime reflection: what exists

| API | Gives | Limits |
| --- | --- | --- |
| `std::any::TypeId::of::<T>()` | A 128-bit identity for a type | `T: 'static`; no structure |
| `std::any::Any` + `downcast_ref::<T>()` | Dynamic typing for `'static` values | Only "is it exactly `T`?" |
| `std::any::type_name::<T>()` | A string for diagnostics | Explicitly not stable across compiler versions |
| `size_of`, `align_of`, `needs_drop` | Layout facts | — |

```rust
// (sketch)
use std::any::Any;

fn describe(v: &dyn Any) -> String {
    if let Some(s) = v.downcast_ref::<String>() {
        format!("string {s}")
    } else if let Some(n) = v.downcast_ref::<i64>() {
        format!("i64 {n}")
    } else {
        "unknown".into()
    }
}
```

There is no field iteration, no method lookup by name, and closures are opaque values with unnameable types. Runtime reflection is a library concern: `bevy_reflect` (derive-based, used by the Bevy engine) and `facet` give types a static descriptor. `facet`'s README (real): "The core crates give types a `SHAPE` associated constant with their kind, layout, fields, documentation, attributes, and type-specific operations. `facet-reflect` builds, reads, and mutates values through those shapes while preserving their invariants." On top of it sit JSON, TOML, YAML, MessagePack, Postcard, ASN.1, XDR, CSV, XML, SQLite and diffing crates, so one derive replaces a derive per format. Its README also notes that its website "is not super reliable as LLMs have been doing too much of the writing".

---

## 8. Compile-time reflection: the 2026 work

The 2026 goal "min type reflection" (real, summary): "Enable anyone to write general purpose functionality that works on any data type from any crate. We do this by adding compile time only functions to the language… We aim to stabilize the minimum set of functions required for introspection applications like serialization and logging." Its motivation is the orphan problem behind derives: today a serialization crate only works on types whose authors added its derive, and "Most crate maintainers do not want to depend on 2+ serialization crates".

On nightly (`#![feature(type_info)]`, tracking issue #146922) this is `core::mem::type_info`. Methods marked `#[rustc_comptime]` may only be called during const evaluation (real, `library/core/src/mem/type_info.rs` doc tests):

```rust
#![feature(type_info)]
use std::any::TypeId;

struct Point {
    x: u32,
    y: u32,
}
assert_eq!(const { TypeId::of::<Point>().field(0, 0).type_id() }, TypeId::of::<u32>());
assert_eq!(
    const { TypeId::of::<Point>().field(0, 0).name() },
    "x",
);
```

```rust
struct Kitty;
enum Color {}
trait Cute {}

assert_eq!(const { TypeId::of::<Kitty>().name() },"Kitty");
assert_eq!(const { TypeId::of::<Vec<Kitty>>().name() },"Vec");
assert_eq!(const { TypeId::of::<dyn Cute>().name() }, "Cute");
```

The surface (from the same file) includes `TypeId::info() -> TypeKind` (`Tuple`, `Array`, `Slice`, `DynTrait`, `Struct`, `Enum`, `Union`, `Bool`, `Char`, `Int`, `Float`, `Str`, `Reference`, `Pointer`, `FnPtr`, `Never`, `Other`), `variants`, `fields`, `field(variant, index)`, `FieldId::{name, type_id, offset, docs, reflected_attrs}`, `generics`, `size`, `alignment`, `docs`, `reflected_attrs` (attributes of tools registered with `reflect`), `get_impl_fn_ty(name)` and `get_impl_const(name)`, `fn_def_to_fn_ptr`, and `variant_getter` (a function pointer that reads an enum value's variant at run time). Out-of-range indexes are compile errors (`E0080`).

Two design choices are stated in the goal. Reflection is **procedural const-eval code, not associated-const machinery** ("We picked const fn in general evaluation over associated const based designs that are equally expressive but are essentially a DSL"), and it **respects privacy** ("do not expose method ordering, documentation text, …" for the minimal subset). The goal also explains why not Zig-style comptime (types produced by compile-time code): "the compiler is not set up in a way to permit proc macros from accessing type information from the current crate… that future seems to be more than 5 years away". A companion goal ("Architectural groundwork for expansion-time evaluation") starts the refactoring: query-based name resolution and a restricted trait-solver mode (`#[rustc_expansion_time]`) so functions can run during macro expansion, enabling a future `macro fn`.

What this reflection will not do: it **reads** types, it does not **create** them. A function can walk `Point`'s fields at compile time and produce a serializer, but cannot produce `Partial<Point>` as a new type. Type construction remains the job of derive macros.

---

## 9. Derivation

### Built-in derives

`#[derive(...)]` on the standard traits generates field-wise impls: `Clone`, `Copy`, `Debug`, `Default`, `PartialEq`, `Eq`, `PartialOrd`, `Ord`, `Hash`. The generated impl requires every type parameter to implement the trait (`#[derive(Clone)] struct S<T>` gives `impl<T: Clone> Clone for S<T>`), even when the field is `PhantomData<T>`. A derive is the only way a type's structure becomes code; there is no structural `impl<T: struct> Debug for T`.

### `serde`: the canonical derived mapping

`serde` separates **data structures** (implement `Serialize`/`Deserialize`) from **data formats** (implement `Serializer`/`Deserializer`), connected by a 29-type data model. Derive generates the first (real, serde.rs, "Using derive"):

```rust
use serde::{Serialize, Deserialize};

#[derive(Serialize, Deserialize, Debug)]
struct Point {
    x: i32,
    y: i32,
}

fn main() {
    let point = Point { x: 1, y: 2 };

    let serialized = serde_json::to_string(&point).unwrap();
    println!("serialized = {}", serialized);

    let deserialized: Point = serde_json::from_str(&serialized).unwrap();
    println!("deserialized = {:?}", deserialized);
}
```

```
serialized = {"x":1,"y":2}
deserialized = Point { x: 1, y: 2 }
```

Attributes at container, variant and field level adjust the mapping (real, serde.rs, "Attributes"):

```rust
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]  // <-- this is a container attribute
struct S {
    #[serde(default)]  // <-- this is a field attribute
    f: i32,
}

#[derive(Serialize, Deserialize)]
#[serde(rename = "e")]  // <-- this is also a container attribute
enum E {
    #[serde(rename = "a")]  // <-- this is a variant attribute
    A(String),
}
```

Other attributes include `rename_all = "camelCase"`, `tag = "type"` / `content` / `untagged` (enum representations), `flatten`, `skip_serializing_if`, `with = "module"`. The design properties a language designer can take: the mapping is generated once per type, is static (no reflection at run time), and is format-agnostic. The costs: one derive per trait ecosystem (`serde`, `borsh`, `bincode`'s own traits, `schemars` for JSON Schema), the orphan rule preventing a third crate from adding the derive to a type it does not own, and compile time (serde derive is the most common proc macro in a typical dependency graph).

### Derived structural types do not exist as types

The TypeScript operations `Partial<T>`, `Pick<T, K>` or `Omit<T, K>` have no Rust equivalent as types. Crates generate them as new named structs via derive: `#[derive(Builder)]` produces `FooBuilder` with every field optional; `optional_struct`, `partial_derive` and similar produce a `PartialFoo`; `struct-patch` produces `FooPatch` with `Option` fields and an `apply` method. Each such crate is a separate proc macro, and the generated type is unrelated to the original in the type system (no subtyping, no mapped-type identity).

---

## 10. Typed DSLs built on macros

### SQL checked against a live database: `sqlx`

`sqlx::query!` connects to a database **during compilation**, asks it to prepare the query, and generates an anonymous record type for the result (real, `sqlx` README):

```rust
let countries = sqlx::query!(
        "
SELECT country, COUNT(*) as count
FROM users
GROUP BY country
WHERE organization = ?
        ",
        organization
    )
    .fetch_all(&pool) // -> Vec<{ country: String, count: i64 }>
    .await?;
```

The README's conditions: "The `DATABASE_URL` environment variable must be set at build time to a database which it can prepare queries against… must be the same kind (MySQL, Postgres, etc.) and have the same schema as the database you will be connecting to at runtime." An "offline mode" caches query metadata in files (`sqlx prepare`) so CI builds without a database. Because the result type "cannot be named (due to Rust not officially supporting anonymous records)", `query_as!(Country, ...)` maps into a named struct. The README also advises compiling `sqlx-macros` with `opt-level = 3` because "Compile-time verified queries do quite a bit of work at compile time".

This is the strongest example in any mainstream language of a type derived from an external system at build time, and it is built from a proc macro doing network I/O, which is exactly the capability the proc-macro security note (§2) describes.

### Typed view trees: Yew, Leptos, Dioxus

JSX-like syntax is a function-like proc macro that parses an HTML-ish token stream. Leptos (real, Leptos README):

```rust
#[component]
pub fn SimpleCounter(initial_value: i32) -> impl IntoView {
    let (value, set_value) = signal(initial_value);

    let clear = move |_| set_value(0);
    let decrement = move |_| set_value.update(|value| *value -= 1);
    let increment = move |_| set_value.update(|value| *value += 1);

    view! {
        <div>
            <button on:click=clear>Clear</button>
            <button on:click=decrement>-1</button>
            <span>"Value: " {value} "!"</span>
            <button on:click=increment>+1</button>
        </div>
    }
}
```

The README adds that "the `view` macro above expands to this builder syntax": `div().child((button().on(ev::click, clear).child("Clear"), …))`. Since Leptos 0.7 (the `tachys` renderer) the builder produces a **statically typed view tree**: the element nesting is in the type, behind `impl IntoView`. Dioxus uses a non-HTML `rsx!` syntax (real, Dioxus README):

```rust
rsx! {
    h1 { "High-Five counter: {count}" }
    button { onclick: move |_| count += 1, "Up high!" }
    button { onclick: move |_| count -= 1, "Down low!" }
}
```

The cost of typed trees is visible in Leptos's issues: branches returning different elements have different types and must be erased (`.into_any()`); deep trees hit "queries overflow the depth limit!" in the trait solver; and a `--cfg erase_components` flag exists to erase types in development builds for compile time and clearer errors (Leptos PR #3562 and issues #3621, #3821).

### Dataframe expressions: `polars`

Polars' Rust API is a builder of an expression tree, not a macro (real, Polars user guide source, `lazy-vs-eager.rs`):

```rust
let q = LazyCsvReader::new(PlRefPath::new("docs/assets/data/iris.csv"))
    .with_has_header(true)
    .finish()?
    .filter(col("sepal_length").gt(lit(5)))
    .group_by(vec![col("species")])
    .agg([col("sepal_width").mean()]);
let df = q.collect()?;
```

`col("sepal_length")` is a string, so a misspelled column is a run-time error at `collect()`. The schema is not in the type; Rust has no way to derive a row type from a CSV header at compile time without a build script or a database-style macro.

---

## 11. Macro-free alternatives

### Builders

The common substitute for named and optional arguments is a builder. `bon` generates compile-time-checked builders for functions and structs (real, `bon` README):

```rust
use bon::builder;

#[builder]
fn greet(name: &str, level: Option<u32>) -> String {
    let level = level.unwrap_or(0);

    format!("Hello {name}! Your level is {level}")
}
```

Calls become `greet().name("Bon").level(24).call()`, and forgetting `name` is a compile error because each setter moves the builder to a type-state recording which fields are set (a **type-state** pattern: the state of a value encoded in its type parameters). `bon` is itself an attribute macro, so it replaces hand-written builders, not macros.

### Hand-written impls and generic functions

Much of what derives do can be written as generic functions over traits (`impl<T: Display> Render for T`), and the macro goal's stated aim is that `macro_rules!` will eventually cover what proc macros do. Until reflection lands, the only macro-free way to treat "any struct" uniformly is to require each struct to implement a trait by hand.

---

## 12. Limits, soundness and cost

| Issue | Detail |
| --- | --- |
| Macros run before types | No macro can ask about a type defined elsewhere; derives see only their own item |
| Proc macros are unsandboxed | Same privileges as the compiler; same trust as `build.rs`; also run by the IDE |
| Proc macros are unhygienic | Name capture is the author's problem |
| Expansion is not cached | Derive output is recomputed on every build of the crate |
| `syn` re-parses Rust | Every proc-macro crate links its own copy of a Rust parser; new syntax needs a `syn` release |
| Const eval lacks traits | `for`, `?`, generic algorithms over traits unavailable in `const fn` on stable |
| Const generics lack arithmetic | `[T; N + 1]` not expressible on stable |
| Specialization unsound | Ten years on nightly |
| Reflection nightly-only | Read-only, privacy-respecting, compile-time first |

---

## Scorecard

Against the six goals: "the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types."

| Goal | Rust | Why |
| --- | --- | --- |
| Dependent types | Weak | Const generics give values in types (integers, `bool`, `char`), but no expressions over them on stable and no propositions about them; `const { assert!() }` checks per instance. External tools (Flux refinements, Verus specs) add what the language lacks ([verification](verification.md)) |
| Mapped types | Weak | No type-to-type functions over records. Derives generate new named structs (`FooBuilder`, `PartialFoo`); `frunk` reshapes through type-level HLists at a compile-time and error-message cost |
| Runtime type reflection | Minimal | `TypeId`, `Any`, `type_name` only. Library descriptors (`facet`, `bevy_reflect`) by derive. Compile-time `type_info` on nightly can produce runtime tables (e.g. `variant_getter`) |
| Runtime code reflection | None | Closures are opaque; no access to function bodies at any stage. Proc macros see the tokens of the item they annotate and nothing else |
| Literal types | None | No string or numeric literal types; enums and const generics (`Foo<true>`) are the substitutes |
| Derived structural types | Partial | Strong for **code** derived from a type (serde, Debug, builders, sqlx rows from a live DB), weak for **types** derived from a type; every derivation is a separate proc macro with its own conventions |

## Options worth taking

| Idea | Why it is relevant |
| --- | --- |
| `serde`'s split between data structures and data formats, joined by a small fixed data model | One derivation per type, any number of formats; a template for codecs, IAM documents and schemas generated from one declaration |
| Compile-time reflection as procedural const code over opaque ids (`TypeId::field(v, i)`), privacy-respecting | Reflection without a type-level DSL; the "comptime-only function" marker (`#[rustc_comptime]`) is a stage annotation |
| Const panics as compile errors | Static assertions with no separate mechanism |
| `sqlx` offline mode (cache build-time external queries as files) | A pattern for deploy-time facts (cloud schemas, account limits) that must be reproducible without network |
| Spans carried through generated code (`quote_spanned!`) | Generated code reports errors at the user's source |

## Trade-offs observed

| Rust's choice | Cost |
| --- | --- |
| Macros as token transformers before type checking | Every derived structural type is an ad hoc code generator; no macro sees types |
| Four metaprogramming languages (`macro_rules!`, proc macros, `build.rs`, `const fn`) | Different power, hygiene and trust for each; reflection is a fifth |
| Arbitrary code at build time, unsandboxed | Supply-chain exposure; verifiers and IDEs must trust it ([tooling](tooling.md#9-supply-chain)) |
| Monomorphized type-level encodings (typenum, frunk, typed view trees) | Compile time and unreadable trait errors |

## Questions raised

1. **Can derivation be a typed function instead of a token rewriter?** Rust's reflection goal reads types at compile time but still cannot create them. A language with dependent types could make `Partial : Type → Type` an ordinary function over a reflected record ([§6.2](../../design.md#62-type-level-computation), [§6.4](../../design.md#64-derivation)).
2. **Should compile-time code be able to do I/O?** `sqlx` shows the value (types from a live schema) and `build.rs`/proc macros show the risk. An effect row on compile-time code (as Ship does) would make the I/O explicit and recordable ([§8.1](../../design.md#81-three-stages)).
3. **Where does reflection stop?** Rust chose read-only, privacy-respecting, compile-time-first. The new language wants runtime code reflection too ([open question 2](../../design.md#open-question-2-reflection)).

---

## Sources

All accessed 2026-12-20.

- Rust Reference: "Macros by example" (fragment specifiers, hygiene, follow-set rules), "Procedural macros" (kinds, hygiene, security note), "Constant evaluation" (const contexts, const fn), "Generic parameters" (const generics examples): https://doc.rust-lang.org/reference/
- Rust RELEASES.md (1.85–1.100, const-eval and macro changes): https://github.com/rust-lang/rust/blob/master/RELEASES.md
- Rust project goals 2026: const traits, min type reflection, full const generics, specialization, declarative macro improvements, expansion-time evaluation: https://goals.rust-lang.org/2026/goals.html (pages `const-traits.html`, `min-type-reflection.html`, `const-generics.html`, `specialization.html`, `macro-improvements.html`, `expansion-time-evaluation.html`)
- `core::mem::type_info` source and nightly docs (1.103.0-nightly, 2026-12-20): https://github.com/rust-lang/rust/blob/master/library/core/src/mem/type_info.rs, https://doc.rust-lang.org/nightly/core/mem/type_info/index.html
- RFC 3697 (declarative attribute macros): https://rust-lang.github.io/rfcs/3697-declarative-attribute-macros.html ; unstable book `macro_attr`; rust-analyzer issue #21043
- Const traits status: tracking issue rust-lang/rust#143874 and the 2026-09-30 RFC 4008 design meeting notes (via search summary): https://hackmd.io/@rust-lang-team/rkMPO29qfe
- `syn` README and heapsize example: https://github.com/dtolnay/syn
- Cargo book, build scripts: https://doc.rust-lang.org/cargo/reference/build-scripts.html
- Rust compiler performance survey 2025 results: https://blog.rust-lang.org/2025/09/10/rust-compiler-performance-survey-2025-results/
- `typenum` README: https://github.com/paholg/typenum ; `frunk` README: https://github.com/lloydmeta/frunk
- GATs stabilization post (LendingIterator), Rust blog 2022-10-28: https://blog.rust-lang.org/2022/10/28/gats-stabilization/ (example from memory of the post, not re-fetched)
- serde: https://serde.rs/derive.html, https://serde.rs/attributes.html
- `facet` README: https://github.com/facet-rs/facet
- `sqlx` README: https://github.com/launchbadge/sqlx
- Leptos README and issues #3621, #3821, PR #3562: https://github.com/leptos-rs/leptos ; Dioxus README: https://github.com/DioxusLabs/dioxus
- Polars docs source (`docs/source/src/rust/user-guide/concepts/lazy-vs-eager.rs`): https://github.com/pola-rs/polars
- `bon` README: https://github.com/elastio/bon
- In this repo: [design.md](../../design.md)

Not verified: the exact rustc message for the `checked_port` sketch (shape follows E0080 "evaluation panicked" from recent compilers); the serde_derive precompiled-binary episode and `watt` details are from memory; the `decl_macro` status beyond "still unstable".
