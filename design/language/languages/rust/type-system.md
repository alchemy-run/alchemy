# Rust: type system

Rust's type system is nominal ML-family data (structs, enums, exhaustive pattern matching) plus Haskell-style type classes called **traits**, resolved at compile time and compiled by **monomorphization** (one copy of generic code per concrete type). What makes it unusual is that **lifetimes** (names for regions of code where a borrow is valid) are part of types, so `&'a str` and `&'static str` are different types related by subtyping, and that ownership lives in the types: every type is affine unless it implements `Copy`. It has no dependent types, no refinement types, no higher-kinded types, no literal or structural record types; const generics are the only way a value reaches a type. Back to [overview](overview.md). Memory-related typing (moves, borrows, variance in practice) is on [memory](memory.md); macros and derives on [metaprogramming](metaprogramming.md).

Snippets are labelled **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled. Nothing was compiled for this page.

---

## Values and data

### Structs, tuples, enums

Three ways to declare a product, one way to declare a sum. Enums are **tagged unions** (each value carries which variant it is), called algebraic data types elsewhere. **(sketch)**

```rust
struct Point { x: f64, y: f64 }          // named fields
struct Meters(f64);                       // tuple struct: the newtype pattern
struct Marker;                            // unit struct: zero-sized

enum Shape {
    Circle { center: Point, r: f64 },
    Rect(Point, Point),
    Empty,
}

enum Option<T> { None, Some(T) }          // the standard library's own definition, simplified
enum Result<T, E> { Ok(T), Err(E) }
```

Tuples `(A, B)` and arrays `[T; N]` are the only structural (anonymous) compound types. There are no anonymous records `{ x: f64 }` and no anonymous unions `A | B`.

### Pattern matching

`match` must be exhaustive; patterns destructure nested data, bind by value or by reference, and take guards. **(sketch)**

```rust
fn area(s: &Shape) -> f64 {
    match s {                                         // matching on &Shape binds fields by reference
        Shape::Circle { r, .. } => std::f64::consts::PI * r * r,
        Shape::Rect(a, b) => ((b.x - a.x) * (b.y - a.y)).abs(),
        Shape::Empty => 0.0,
    }
}

fn first_word(s: &str) -> Option<&str> {
    let Some(w) = s.split_whitespace().next() else { return None };   // let-else (1.65)
    if let Some(rest) = w.strip_prefix('#') && !rest.is_empty() {     // let chains (1.88, edition 2024)
        return Some(rest);
    }
    Some(w)
}
```

Missing a variant is an error, not a warning:

```text
error[E0004]: non-exhaustive patterns: `Shape::Empty` not covered
```

**(sketch of the message format; the code E0004 and wording "non-exhaustive patterns" are rustc's)**. `if let` guards on match arms were stabilized in 1.95, and 1.95 also made "operational semantics of pattern matching independent of crate and module" ([RELEASES.md](https://github.com/rust-lang/rust/blob/master/RELEASES.md)). `#[non_exhaustive]` on a library enum forces downstream matches to have a `_` arm, so variants can be added without a breaking change.

### Numbers and text

Fixed-width integers (`i8`…`i128`, `u8`…`u128`, `isize`, `usize`), `f32`/`f64` (`f16`/`f128` unstable), `bool`, `char` (a Unicode scalar value, 4 bytes). Overflow panics in debug builds and wraps in release builds unless you call `checked_*`, `wrapping_*`, `saturating_*` or `overflowing_*`. There are no implicit numeric conversions; `as` casts truncate silently, `From`/`TryFrom` convert checked.

Text is UTF-8 throughout: `str` is an unsized UTF-8 byte slice (always behind a pointer: `&str`, `Box<str>`), `String` is the owned, growable version. Indexing a string by integer is not allowed; slicing by byte range panics if it splits a character. `OsStr`, `CStr`, `Path` exist for non-UTF-8 platform text.

| Type | Owned | Borrowed | Sized? |
| --- | --- | --- | --- |
| Text | `String` | `&str` | `str` is unsized |
| Sequence | `Vec<T>` | `&[T]` | `[T]` is unsized |
| Fixed array | `[T; N]` | `&[T; N]` | sized, `N` is a const generic |
| Trait object | `Box<dyn Trait>` | `&dyn Trait` | `dyn Trait` is unsized |

**Unsized types** (dynamically sized types, DSTs) have no compile-time size, so they only appear behind a **fat pointer** (a pointer plus length, or pointer plus vtable). `T: ?Sized` opts out of the implicit `Sized` bound on every generic.

---

## Traits

### Traits as type classes

A trait declares methods, associated types and associated constants; `impl Trait for Type` provides them. Bounds `T: Trait` constrain generics. **(sketch)**

```rust
trait Shape {
    const SIDES: u32;                       // associated constant
    fn area(&self) -> f64;                  // required method
    fn describe(&self) -> String {          // default method
        format!("{} sides, area {:.2}", Self::SIDES, self.area())
    }
}

struct Square(f64);
impl Shape for Square {
    const SIDES: u32 = 4;
    fn area(&self) -> f64 { self.0 * self.0 }
}

fn total<S: Shape>(items: &[S]) -> f64 { items.iter().map(Shape::area).sum() }
```

Operators are traits (`Add`, `Index`, `Deref`, `Drop`, `Fn`). Supertraits (`trait Ord: Eq + PartialOrd`) express hierarchies; trait upcasting (`&dyn Sub` to `&dyn Super`) was stabilized in 1.86.

### Coherence and the orphan rule

**Coherence** means there is at most one implementation of a trait for a given type, program-wide, so dispatch never depends on which module you are in. The **orphan rule** enforces it locally: you may implement a trait only if the trait or the type is defined in your crate. **(real, [E0117](https://doc.rust-lang.org/error_codes/E0117.html))**

```rust
impl Drop for u32 {}
// error[E0117]: only traits defined in the current crate can be implemented for arbitrary types
```

The fix is a local **newtype** (a one-field tuple struct that wraps the foreign type at zero run-time cost) or a local trait. **(real, E0117 fixes)**

```rust
pub struct Foo; // you define your type in your crate

impl From<Foo> for i32 { // or you use a type from your crate as
                         // a type parameter
    fn from(i: Foo) -> i32 {
        0
    }
}
```

The rule's exact shape is RFC 1023 and RFC 2451 ("re-rebalancing coherence"). Its cost is the "serde problem": crate C cannot implement crate A's trait for crate B's type, so the ecosystem relies on A or B adding optional features for each other. Overlapping impls are forbidden; **specialization** (letting a more specific impl override a blanket one) has been unstable since 2015 because the full version is unsound with lifetimes; a "minimal implementation" is a 2026 project goal. Since 1.100 the orphan check runs on the next-generation trait solver ("Enable next solver by default in orphanck").

### Associated types and GATs

An **associated type** is a type chosen by each impl (`Iterator::Item`). A **generic associated type** (GAT, stable since 1.65) is an associated type with its own parameters, usually a lifetime; it is how Rust encodes a "lending iterator" whose items borrow from the iterator itself. **(sketch)**

```rust
trait LendingIterator {
    type Item<'a> where Self: 'a;                         // a GAT
    fn next<'a>(&'a mut self) -> Option<Self::Item<'a>>;
}

struct Windows<'s> { buf: &'s mut [u8], pos: usize }
impl<'s> LendingIterator for Windows<'s> {
    type Item<'a> = &'a mut [u8] where Self: 'a;          // each item borrows the iterator mutably
    fn next<'a>(&'a mut self) -> Option<&'a mut [u8]> {
        let w = self.buf.get_mut(self.pos..self.pos + 2)?;
        self.pos += 1;
        Some(w)
    }
}
```

GATs are also the standard workaround for the lack of higher-kinded types (below). Their ergonomics were limited by the old trait solver; the next-generation solver's blog post calls "associated types in higher-ranked types" its "most impactful change" ([blog](https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/)).

### Trait objects and dyn compatibility

`dyn Trait` is a value whose concrete type is erased; calls go through a **vtable** (a table of function pointers stored next to the data pointer). Only **dyn-compatible** traits (formerly "object safe") can be used this way. The Reference's rules, abridged: no `Self: Sized` supertrait, no associated constants, no generic associated types, and every dispatchable method has no type parameters, mentions `Self` only in the receiver, takes `&self`/`&mut self`/`Box<Self>`/`Rc<Self>`/`Arc<Self>`/`Pin<P>`, and is not `async fn` and does not return `impl Trait`. **(real, [Reference: traits](https://doc.rust-lang.org/reference/items/traits.html))**

```rust
// Examples of dyn-incompatible traits.
trait DynIncompatible {
    const CONST: i32 = 1;  // ERROR: cannot have associated const

    fn foo() {}  // ERROR: associated function without Sized
    fn returns(&self) -> Self; // ERROR: Self in return type
    fn typed<T>(&self, x: T) {} // ERROR: has generic type parameters
    fn nested(self: Rc<Box<Self>>) {} // ERROR: nested receiver cannot be dispatched on
}
```

The `async fn` rule is the practical pain: a trait with `async fn` cannot be `dyn` today. "Native async fn dynamic dispatch in traits" is a 2026 goal; the workaround is the `async-trait` crate (boxes every future) or `dynosaur` ([effects](effects.md#async-closures-and-async-fn-in-traits)). `AsyncFn*` traits are also not dyn-compatible. 1.100's compatibility notes: "Check dyn-compatibility of trait objects in more places".

---

## Generics and monomorphization

Generic functions and types are type-checked once against their bounds, then **monomorphized**: the compiler emits one specialised copy per set of concrete type arguments. Calls are static and inlinable; the cost is code size and compile time. **(sketch)**

```rust
fn largest<T: PartialOrd + Copy>(xs: &[T]) -> T {
    let mut m = xs[0];
    for &x in xs { if x > m { m = x } }
    m
}
// largest::<i32> and largest::<f64> are two separate machine-code functions.

fn largest_dyn(xs: &[&dyn std::fmt::Debug]) { /* one copy, vtable calls */ }
```

The choice between static (`T: Trait`, `impl Trait`) and dynamic (`dyn Trait`) dispatch is explicit at every use. Generic code cannot inspect the type it was instantiated with at run time except through `TypeId` for `'static` types (see [metaprogramming](metaprogramming.md)). Bounds are checked at definition (unlike C++ templates), so errors point at the generic code's contract, not its expansion.

### Const generics

Values of a few types can be type parameters. Stable since 1.51 ("min const generics"): integers, `bool` and `char`, used as bare parameters or fully concrete expressions. **(sketch)**

```rust
struct Matrix<const R: usize, const C: usize> { data: [[f64; C]; R] }

fn transpose<const R: usize, const C: usize>(m: &Matrix<R, C>) -> Matrix<C, R> { todo!() }

let a: [u8; _] = [1, 2, 3];          // `_` as an inferred const argument (generic_arg_infer, 1.89)
```

What is not stable, as of 2026-12-20:

| Feature | What it adds | State |
| --- | --- | --- |
| `generic_const_exprs` | Arithmetic on const parameters in types: `[T; N + 1]`, `where [(); N * 2]:` | Nightly, marked incomplete; not on a stabilization path |
| `min_generic_const_args` (mGCA) | Associated constants as arguments: `Foo<T::LEN>`; const constructors, tuple/array expressions | Nightly prototype; the goal's point of contact told the types team it is "not close to stabilization" (2026 planning notes) |
| `adt_const_params` | Structs/enums/`&str` as const parameters: `Foo<{ Config { .. } }>` | Implementation "mostly finished"; RFC pending; the "Constify all the things" roadmap targeted end of 2026, unconfirmed |
| Const traits (`const fn` calling trait methods) | `T: [const] Add` | Nightly; RFC under discussion (lang design meeting 2026-09-30) ([effects](effects.md#effect-like-colours)) |

So `Matrix<R, C> * Matrix<C, K>` works, but `fn concat<const A: usize, const B: usize>(..) -> [T; A + B]` does not on stable. This is the closest Rust gets to dependent types, and it stops before arithmetic.

### `impl Trait` in its positions

`impl Trait` means "some type implementing `Trait`", but who picks the type depends on where it is written.

| Position | Meaning | Stable since |
| --- | --- | --- |
| Argument (`fn f(x: impl Display)`) | Caller picks: sugar for a generic parameter | 1.26 |
| Return (`fn f() -> impl Iterator<Item = u8>`) | Callee picks one hidden type (an **opaque type**) | 1.26 |
| Return in trait methods (RPITIT) | Each impl picks its own opaque type; `async fn` in traits desugars to this | 1.75 |
| `use<'a, T>` precise capturing | Declares which generic parameters the opaque type may mention | 1.82; in traits 1.87 |
| Type alias (`type Foo = impl Trait;`, TAIT) | Name an opaque type, define it in one place | Nightly |
| Associated type (`type Item = impl Trait;`, ATPIT) | Opaque associated types | Nightly |
| `let x: impl Trait` | Local opaque binding | Nightly |

Edition 2024 changed return-position `impl Trait` to capture **all** in-scope lifetime parameters by default; `use<..>` opts out. TAIT and return-type notation are held back by the old trait solver: the next-solver post says the opaque-type rework "is why the next-generation trait solver is necessary to stabilize TAIT and RTN", and "Prepare TAIT + RTN for stabilization" is a 2026 goal. The new solver also accepts recursive uses of an RPIT that the old one rejected. **(real, [next-solver blog](https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/))**

```rust
fn foo(b: bool) -> impl Sized {
    if b {
        // The old implementation errored here.
        foo(false) + 1
    } else {
        0
    }
}
```

### The never type

`!` is the type of expressions that never produce a value (`return`, `break`, `panic!()`, `loop {}`). It coerces to any type. It became nameable everywhere in **1.100** after "10 years and 5 failed stabilization attempts"; `Infallible` is now an alias for `!`, and the "never type fallback" (what an unconstrained diverging expression defaults to) changed from `()` to `!` on all editions. **(real, [1.100 announcement](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/))**

```rust
fn infallible_unwrap<T>(res: Result<T, !>) -> T {
    // ^^ writing `Result<_, !>` was not allowed before
    let Ok(v) = res;
    v
}
```

`let Ok(v) = res;` is irrefutable because `Err(!)` is uninhabited: the empty type finally participates in exhaustiveness the way an empty inductive type does in Lean.

---

## Lifetimes as part of types

A reference type carries a lifetime: `&'a T`. Lifetimes are inferred inside function bodies and written in signatures only when elision (three rules, see [memory](memory.md#lifetimes-and-elision)) cannot fill them in. A struct that holds a borrow is generic over that lifetime, which propagates to every user. **(real, [Book ch. 10.3](https://doc.rust-lang.org/book/ch10-03-lifetime-syntax.html))**

```rust
struct ImportantExcerpt<'a> {
    part: &'a str,
}
```

### Subtyping and variance

The only subtyping in Rust is between lifetimes: `'long: 'short` ("outlives") makes `&'long T` a subtype of `&'short T`. **Variance** says how that lifts through type constructors: covariant (subtyping passes through), contravariant (reversed), invariant (none). **(real, [Nomicon: subtyping](https://doc.rust-lang.org/nomicon/subtyping.html))**

| | `'a` | `T` | `U` |
| --- | --- | --- | --- |
| `&'a T` | covariant | covariant | |
| `&'a mut T` | covariant | invariant | |
| `Box<T>`, `Vec<T>` | | covariant | |
| `UnsafeCell<T>`, `Cell<T>` | | invariant | |
| `fn(T) -> U` | | contravariant | covariant |
| `*const T` | | covariant | |
| `*mut T` | | invariant | |

Variance of a user type is inferred from its fields; `PhantomData<T>` (a zero-sized marker) is how unsafe code declares the variance and drop behaviour it wants. Why `&mut T` must be invariant is shown with a use-after-free on [memory](memory.md#variance).

### Higher-ranked trait bounds

A **higher-ranked trait bound** (HRTB) quantifies over all lifetimes: `for<'a> F: Fn(&'a str) -> &'a str` says "for every lifetime the caller may pick". Closure bounds get it implicitly. **(sketch)**

```rust
fn call_on_both<F>(f: F) -> (usize, usize)
where
    F: for<'a> Fn(&'a str) -> usize,          // works for any borrow lifetime
{
    let owned = String::from("local");
    (f("static"), f(&owned))
}
```

Only lifetimes can be higher-ranked; `for<T>` over types does not exist (that would be rank-2 polymorphism). The next-solver work fixed inference for associated types under binders, e.g. `for<'a> fn(<T as OtherTrait>::Assoc<'a>)` **(real example in the [next-solver blog](https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/))**.

---

## Marker traits and auto traits

A **marker trait** has no methods; it states a property. An **auto trait** is a marker the compiler implements automatically for any type whose fields all implement it; `impl !Send for T` opts out (unstable syntax for user types; std uses it).

| Trait | Means | Auto? | Example non-implementor |
| --- | --- | --- | --- |
| `Copy` | Bitwise copy, no move semantics | No (derive) | `String` |
| `Sized` | Size known at compile time | Implicit bound | `str`, `[T]`, `dyn Trait` |
| `Send` | May be moved to another thread | Yes | `Rc<T>`, raw pointers |
| `Sync` | `&T` may be shared across threads | Yes | `Cell<T>`, `RefCell<T>` |
| `Unpin` | May be moved after being pinned | Yes | `async fn` futures, `PhantomPinned` |
| `UnwindSafe` / `RefUnwindSafe` | Safe to observe after a caught panic | Yes | `&mut T` |
| `Freeze` (internal) | No interior mutability at the top level | Yes | `Cell<T>` |

Auto traits are what make `Send`/`Sync` cheap to use ([memory](memory.md#11-concurrency)), and what makes them leak: whether an `async fn`'s future is `Send` depends on every local held across an `.await` ([effects](effects.md#the-send-bound-problem)). Proposals for new implicit-default traits (`Move` for immovable types, `Forget` for "must not be leaked" types) are mentioned in the next-solver post as features it unblocks, and "Immobile types and guaranteed destructors" is a 2026 goal; a "Sized hierarchy" (`MetaSized`, `PointeeSized`, RFC 3838) is another.

## The newtype pattern

Wrapping a type in a one-field struct gives a distinct nominal type with the same layout (`#[repr(transparent)]` guarantees it). It is used for units, for validated values, and to get around the orphan rule. **(sketch)**

```rust
#[repr(transparent)]
pub struct Email(String);

impl Email {
    pub fn parse(s: String) -> Result<Self, String> {
        if s.contains('@') { Ok(Email(s)) } else { Err(s) }
    }
    pub fn as_str(&self) -> &str { &self.0 }
}
// The only way to get an Email is `parse`, so "contains '@'" is an invariant the type carries,
// but the compiler knows nothing about it: it is a convention, not a refinement.
```

---

## What Rust does not have

| Feature | Absent? | Workaround people use |
| --- | --- | --- |
| Dependent types | Yes; const generics over integers/bool/char only | Typenum-style type-level numbers (`typenum`, `generic-array`), const generics |
| Refinement types | Yes on stable. **Pattern types** (`u32 is 1..`) exist as an internal, unstable experiment used for `NonZero`-style niches | Newtypes with private constructors; `NonZeroU32`; external verifiers (Prusti, Creusot, Verus, Flux: see [verification](verification.md)) |
| Higher-kinded types (`F<_>` as a parameter) | Yes | GATs (`type Wrapped<T>`), "family" traits, macros |
| Literal types (`"GET"`, `3` as types) | Yes | Unit structs per value, enums, const generics `Method<const M: u8>` |
| Structural records | Yes (tuples only) | Named structs; `derive` |
| Anonymous unions / sum types (`A \| B`) | Yes | Declared enums; `either` crate; `Box<dyn Error>` for errors |
| Mapped / derived structural types (`Partial<T>`, `Pick<T, K>`) | Yes | Derive macros that generate sibling structs (see [metaprogramming](metaprogramming.md)) |
| Row polymorphism | Yes | Traits with getters |
| Rank-N types | Only for lifetimes (`for<'a>`) | Traits with generic methods ("rank-2 via trait") |
| Function overloading | Yes | Traits; a 2026 experiment covers FFI bindings only |
| Default / named arguments | Yes | Builder pattern, `Default` + struct update `..Default::default()` |
| Variadic generics | Yes | Macros implementing a trait for tuples up to arity 12 |
| Implicit conversions / subtyping between data types | Yes (only lifetimes and unsizing/deref coercions) | `From`/`Into`, `AsRef`, `Deref` |

The workaround column is long because Rust's answer to most of these is the macro system; see the scorecard on [metaprogramming](metaprogramming.md).

---

## Ownership and linearity in the types

Every type is **affine** (usable at most once) unless it implements `Copy`; `Clone` is the explicit duplication. There is no linear ("must be used exactly once") kind on stable: any value may be dropped, and `mem::forget` is safe, so destructors are not guaranteed ([memory](memory.md#leaks-are-safe-the-leakpocalypse)). `#[must_use]` is a lint, not a type rule. Borrows are types: `&'a T` is `Copy`, `&'a mut T` is affine (moves, but is implicitly **reborrowed** at call sites, [memory](memory.md#reborrowing)). There is no polymorphism over "owned vs borrowed vs mutable" (no mode polymorphism): APIs duplicate (`iter`, `iter_mut`, `into_iter`; `get`, `get_mut`). Details on [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types).

---

## The trait solver

The **trait solver** is the part of the compiler that proves `T: Trait` obligations and normalizes associated types. Rust's original solver grew ad hoc and is the root of many inference bugs and soundness holes. The **next-generation trait solver** "completely replaces how we prove where-clauses, normalize associated types, and much more", is "the largest single change to the Rust compiler since its initial release", and fixes "more than 200 issues on GitHub" ([blog, 2026-08-21](https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/)).

| Milestone | Date |
| --- | --- |
| Used for coherence checking | 1.84 (January 2025) |
| Used for the orphan check | 1.100 (November 2026) |
| Default on nightly | nightly-2026-08-22 |
| `-Znext-solver=globally` stabilized | Merged into 1.102 (stable 2027-02-04) ([releases.rs](https://releases.rs/docs/1.102.0/)) |

Performance on the top 20,000 crates: "Nearly all crates we tested in the top 20k had effectively the same performance with both implementations"; `datafusion` "compiles more than 8x faster now" (same post; author-run measurements). What it unblocks: TAIT, return-type notation, new implicit traits, and fixes for the remaining type-system unsoundnesses.

## Soundness and known holes

**Soundness** here means: a program with no `unsafe` cannot cause undefined behaviour. Rust treats every violation as a bug, labelled [`I-unsound`](https://github.com/rust-lang/rust/issues?q=is%3Aissue%20state%3Aopen%20label%3AI-unsound); on 2026-12-20 that label has **181 open issues**, most in `unsafe` library code, codegen, or niche features (e.g. `asm!` operands, a `BTreeMap` Debug impl). A few are type-system holes that can be hit from plain safe code. The oldest famous one, opened in 2015 and still open, turns any reference into a `&'static` one by combining implied bounds and variance. **(real, [#25860](https://github.com/rust-lang/rust/issues/25860), current reproduction)**

```rust
static UNIT: &'static &'static () = &&();

fn foo<'a, 'b, T>(_: &'a &'b (), v: &'b T, _: &()) -> &'a T { v }

fn bad<'a, T>(x: &'a T) -> &'static T {
    let f: fn(_, &'a T, &()) -> &'static T = foo;
    f(UNIT, x, &())
}
```

The issue notes the original form was fixed for non-higher-ranked function pointers in #129021, and lcnr notes a full fix needs where-bounds on binders, which are blocked on the next-generation solver. The formal side: RustBelt (POPL 2018) proved a model of Rust's type system and core unsafe libraries sound in Iris/Coq; it covers a model ("λRust"), not rustc, and not the trait system (see [verification](verification.md)).

---

## Editions

An **edition** is an opt-in language version per crate (`edition = "2024"` in `Cargo.toml`); crates of different editions link together, because editions only change the front end (parsing, name resolution, lints, some desugarings), never the type system's core or ABI. `cargo fix --edition` migrates code.

| Edition | Stable in | Selected changes |
| --- | --- | --- |
| 2015 | 1.0 | Original |
| 2018 | 1.31 | `async`/`await`/`dyn` keywords, path changes, NLL first enabled here |
| 2021 | 1.56 | Disjoint closure captures ([memory](memory.md#disjoint-captures-edition-2021)), `IntoIterator` for arrays, panic macro consistency |
| 2024 | 1.85 | RPIT captures all lifetimes; `if let` temporaries dropped before `else`; tail-expression temporaries dropped before locals; `unsafe extern` blocks and `unsafe` attributes; `unsafe_op_in_unsafe_fn` warns; references to `static mut` denied; never-type fallback to `!`; `gen` keyword reserved; let chains (1.88) |

1.100 then changed the never-type fallback to `!` on all editions, so editions are not a permanent fork: an edition-gated change can later become universal.

## What a new language could take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Coherent traits (one impl per trait/type pair) | Predictable dispatch, specialisation-free reasoning, works with monomorphization | Orphan rule friction; a dependently typed language with instance arguments (Lean) chooses incoherence plus priorities instead |
| Lifetimes as types with variance | Borrow safety expressed in the type system, checkable modularly per function | Variance and HRTBs are among the hardest concepts for users; soundness bugs (#25860) live exactly here |
| Monomorphization by default, `dyn` on request | Zero-cost generics | Code size, compile time; dyn-compatibility rules constrain trait design |
| Opaque types (`impl Trait`) | Hide concrete types (closures, futures) without boxing | Many positions with different semantics; TAIT took 8+ years |
| Never type as a real type | Exhaustiveness with uninhabited types, `Result<T, !>` | Fallback changes are breaking; Rust needed 10 years |
| Const generics restricted to simple values | Arrays and matrices typed by size | No arithmetic in types on stable; a dependent type system subsumes it |
| Editions | Evolve syntax without breaking dependencies | Only front-end changes; cadence debates |
| A rewritten, more principled solver (next-gen) | Fixes inference holes and soundness bugs at once | Four years of work; shows the cost of growing a solver ad hoc |

## Sources

All read 2026-12-20.

- The Rust Reference, traits / dyn compatibility, https://doc.rust-lang.org/reference/items/traits.html — dyn compatibility rules and examples.
- Rust error index, https://doc.rust-lang.org/error_codes/E0117.html — orphan rule error and fixes.
- The Rust Programming Language, ch. 10.3, https://doc.rust-lang.org/book/ch10-03-lifetime-syntax.html — `ImportantExcerpt`, elision.
- The Rustonomicon, subtyping and variance, https://doc.rust-lang.org/nomicon/subtyping.html — variance table.
- "Announcing Rust 1.100.0", https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/ — never type.
- "Enabling the next-generation trait solver on nightly", https://blog.rust-lang.org/2026/08/21/enabling-next-solver-on-nightly/ — solver rewrite, examples, performance, what it unblocks.
- releases.rs 1.102.0, https://releases.rs/docs/1.102.0/ — `-Znext-solver=globally` stabilization merged; PR https://github.com/rust-lang/rust/pull/164209.
- RELEASES.md, https://github.com/rust-lang/rust/blob/master/RELEASES.md — 1.85–1.100 language items (let chains 1.88, generic_arg_infer 1.89, trait upcasting 1.86, `use<..>` in traits 1.87, if-let guards 1.95, orphanck on next solver 1.100).
- Rust Project Goals 2026, https://goals.rust-lang.org/2026/goals.html — const generics, specialization, Move trait, Sized hierarchy, TAIT+RTN, async dyn dispatch.
- Full Const Generics goal, https://goals.rust-lang.org/2026/const-generics.html ; types-team planning notes, https://hackmd.io/@rust-types-team/ry7Pl8GvZl ; "Constify all the things" roadmap, https://goals.rust-lang.org/2026/roadmap-constify-all-the-things.html — const generics status (read via search summaries).
- Prepare TAIT + RTN goal, https://goals.rust-lang.org/2026/rtn.html (via search summary).
- Issue #25860, https://github.com/rust-lang/rust/issues/25860 — implied-bounds soundness hole.
- `I-unsound` label query, https://github.com/rust-lang/rust/issues?q=is%3Aissue%20state%3Aopen%20label%3AI-unsound — 181 open on 2026-12-20.
- Edition Guide, https://doc.rust-lang.org/edition-guide/ — edition contents (2021 disjoint captures page read in full; 2024 contents from memory of the guide's table of contents, cross-checked against the 1.85 release).

Not verified: the exact E0004 message text (format shown is a sketch); whether `adt_const_params` reached stabilization FCP after May 2026; the internal status of pattern types beyond "unstable experiment".
