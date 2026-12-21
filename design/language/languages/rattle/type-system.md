# Rattle: type system

Syntax, types, ownership, ghost state and where the "dependent types" really live. Back to [overview](overview.md). Contracts and proofs are on [verification](verification.md); derives, traits, generics compiled once and const evaluation on [metaprogramming](metaprogramming.md); effect marks on [effects](effects.md). Code is quoted from `anthropics/rattle` at commit `3237c14` unless marked **(sketch)**.

---

## 1. Syntax: Rust, with four sharp differences

Code reads like Rust: structs, enums, traits, closures, `async`, borrowing. This `find` comes from the skill's worked crate (`skills/rattle/SKILL.md`).

```rattle
#![targets("x86_64-linux")]

ghost { from native.List use get_elem? as item_at };

#[total]
pub fn find(items: &[u32], key: u32) -> Option<usize>
    ensures hit { (i : ℕ) → result ≡ Some i → item_at items.now i ≡ Some key }
    ensures miss { result ≡ None → (i : ℕ) → item_at items.now i ≢ Some key }
{
    let mut i = 0;
    while i < items.len() {
        if items[i] == key {
            return Some(i);
        }
        i += 1;
    }
    None
}
```

Here `items[i]` and `i += 1` each create a proof obligation (an in-bounds index, no overflow). Nothing is checked at run time.

### Types are linear unless they implement `Drop`

The default is linear: a value must be consumed exactly once. `Drop` makes a type affine, as in Rust, and `Copy` makes it duplicable (`GUIDE.md`, "Types are linear unless they implement `Drop`").

```rattle
#[derive(Drop)]
struct Pause {
    is_over: bool,
}
```

Generic code that drops a `T` needs `T: Drop`, and a closure that may be discarded needs `impl Fn(u8) + Drop`. A linear value is consumed by a pattern that names every field. Linearity does not rule out leaks (an `Rc` cycle, a static, a `Slot`).

### Operators are proof obligations

| You write | You prove |
| --- | --- |
| `a + b`, `a - b`, `a * b`, `-a` | No overflow |
| `a / b`, `a % b` | `b ≠ 0`, and the quotient doesn't overflow |
| `a[i]`, `&a[i..j]` | In bounds (and, on text, on character boundaries) |
| `n as u8` | The value fits |
| `f32`/`f64` arithmetic | The result isn't NaN (`MaybeNan<f64>` opts out) |

`wrapping_add` and its relatives wrap. In the `#![dialect(Rust)]` / `.rs` dialect these operators panic instead, so ordinary Rust gets memory-safety proofs with no contracts (`rattle/tests/dialect/README.md`). That dialect has its own surprises: about 45 documented method-lookup gotchas ("a call takes the first method that fits … nothing warns of it yet"), and older editions silently change drop order.

### Other departures from Rust

| Rattle | Rust |
| --- | --- |
| Panics abort with `SIGILL`; nothing unwinds | Unwinding by default |
| `str`, `[T]`, `dyn Trait` aren't types; `&[T]` is a two-word library struct | Unsized types |
| Generics compile once with runtime size/witness tables (Swift-style); monomorphization is an optimization. Each function is verified once for all types ([metaprogramming](metaprogramming.md#6-generics-compiled-once-with-run-time-type-information)) | Always monomorphized |
| Pinning is in the language: `&pin mut T`, `pin` fields (after withoutboats' *Pinned Places*) | `Pin<P>` library type |
| Named impls: `impl Ord for Point as ByX` ([metaprogramming](metaprogramming.md#5-traits-as-specification-interfaces)) | One impl per (trait, type) |
| `Mutex<T, Leveled>` with lock levels for proven deadlock freedom ([effects](effects.md#4-threads-and-deadlock-freedom)) | — |
| No `static mut`, `union`, `asm!`, proc macros, build scripts or package manager | Has them |

#### Trade-offs

| For | Against |
| --- | --- |
| Rust syntax is what models already write well | A clause is AnTT, not Rattle. Specs need "twin" copies of Rattle functions (§3) |
| Linear by default makes resource-discipline proofs simple | `derive(Drop)` boilerplate; linear types interact badly with `await` and `for` |
| Obligations replace runtime checks: correctness and speed come from one mechanism | Without proofs (`--unproved`) "even safe code can corrupt memory" |

---

## 2. Ownership and borrows

Rattle keeps Rust's model: one owner, `&`/`&mut` borrows, a Polonius-style borrow checker that "tracks loans separately along each path" (more precisely, each loan is first checked with all flows merged, and only a loan that fails is followed path by path; [memory](memory.md#the-borrow-checker-is-an-untrusted-search)). But the borrow checker is **not trusted**. Its output becomes a derivation, and AnTT checks the proof built from it ([verification](verification.md#proving-untrusted-generators-a-proved-checker)).

| Layer | Status |
| --- | --- |
| MIR semantics: "no aliasing rules", heap as ordinary library code | Trusted definition (`logic/semantics`) |
| Program logic (Iris/RustBelt/RefinedRust/Nola lineage) | Proved sound in AnTT (`logic/sep`, "and its adequacy") |
| Borrow checker, derivation, proof-term generator | Untrusted: their output is checked |
| `core`/`alloc`/`heap`/`global`/`std` contracts | Trusted: they rule out heap overflow, use-after-free and double free |

A `&mut` gets a ghost name that tracks its final value ("Its lender learns the last value, with no prophecy"), which is how `self.new` works in clauses. Types that own raw memory declare it with `unsafe impl Owns`:

```rattle
pub struct Held(NonNull<u64>);

unsafe impl Owns for Held {
    ghost Value = { ℕ };
    ghost decode = { λ _ model. specs.number_of model };
    ghost definition = { specs.definition Self-mir };
}
```

There is no GC and no RC in the language (though `std` ships `Rc`, `Arc` and `Weak`, see [memory](memory.md#8-cyclic-and-shared-data)); the allocator and the concurrency model are on [runtime](runtime.md#2-memory-allocation-and-concurrency). For our purely functional design ([§12](../../design.md#12-memory-model)) the relevant lesson is narrower: a verified language can keep its whole ownership discipline **out of the TCB** by making the checker emit a certificate.

---

## 3. Invariants, models and "twins"

A `ghost` field is a type invariant: code that builds or changes the value proves it, and holders assume it. An `impl Model` chooses what contracts see (`GUIDE.md`).

```rattle
use std::marker::Model;

#[derive(Drop)]
pub struct Even {
    n: u8,
    ghost even: { n % 2 ≡ 0 },
}

impl Model for Even {
    ghost Value = { ℕ };
    ghost Even = { λ n. n };
}
```

A model can forget representation detail. Here a fixed array of `Slot`s is seen as a list (`REFERENCE.md#empty-slots-and-snapshots`):

```rattle
pub struct Stack<T> {
    slots: [Slot<T>; 8],
    len: usize,
    ghost packed: { len ≤ 8 × specs.AreFullIn slots 0 len },
}

impl<T> Model for Stack<T> {
    ghost Value = { List T };
    ghost Stack = { λ slots len. specs.contents (specs.take len slots) };
}

impl<T> Stack<T> {
    pub fn pop(&mut self) -> T
        requires { 0 < length self.old }
        ensures { self.old ≡ self.new ++ [ result ] }
    { self.len -= 1; self.slots[self.len].take() }
}
```

Traits carry ghost members, and impls can't add clauses. All clauses live on the trait (`rattle/tests/programs/impl_trait/cards/src/lib.rt`); named impls, `#[keyed_by]` and owed trait laws are on [metaprogramming](metaprogramming.md#5-traits-as-specification-interfaces):

```rattle
pub trait Score {
    ghost value: { Self → ℕ };
    fn score(&self) -> u8
        ensures { result ≡ value self.now };
}
impl Score for Card {
    ghost value = { λ it. it.rank };
    fn score(&self) -> u8 { self.rank }
}
```

### Twins: the price of two languages

Clauses can't call Rattle functions, so a spec that needs `eval` gets an AnTT copy. The verified compiler example admits that "this duplication is a little ugly" (`rattle/examples/exprc/README.md`). The twin isn't trusted, because the Rattle function's own contract says it equals the twin:

```rattle
pub fn eval(&self) -> u64
    ensures { word result ≡ twin.eval self.now }
{
    match self {
        Expr::Const(n) => n.cast_unsigned(),
        Expr::Un(op, operand) => op.eval(operand.eval()),
        Expr::Bin(op, left, right) => op.eval(left.eval(), right.eval()),
    }
}
```

```antt
abbrev pub eval : Expr → U64
eval (Const n) = bits n
eval (Un op e) = UnOp-eval op (eval e)
eval (Bin op left right) = BinOp-eval op (eval left) (eval right)
```

Our principle "the meaning is the specification" ([§3](../../design.md#3-principles)) needs one language whose definitions are directly usable in laws. AnTT's imported-syntax plug-ins could remove twins, but Rattle doesn't use them ([metaprogramming](metaprogramming.md#14-imported-syntax-another-language-inside-antt)).

---

## 4. Ghost code

Ghost code is source that exists only for proofs and is erased. Rattle has more kinds of it than most verifiers:

```rattle
// rattle/docs/REFERENCE.md, "Empty slots and snapshots"
#[derive(Drop)]
pub struct Countdown {
    start: Seen<u32>,                  // a zero-size snapshot of a past value
    left: u32,
    ghost within: { left ≤ start.1 },  // a ghost field: the type's invariant
}

// rattle/tests/programs/by_hand/clauses/src/lib.rt
pub fn below(value: u8) -> u8
    ghost limit: { ℕ }                 // a ghost parameter, given by the caller's Invariants.antt
    requires { value < limit }
    ensures { result < limit }
{
    value
}
```

```rattle
prove! { twice ≡ 2 * value + 2 };                     // in a body: a hint, "no part of any theorem"
ghost { from Rattle.app.specs.Sizes use IsSmall };   // an AnTT import, scoped to its module
```

The first line is from `rattle/tests/programs/macros/src/main.rt`, the second from `statements/README.md`, "Imports". On traits, `impl Model` (what clauses see of a value), `impl Owns` (what raw memory a type owns) and members such as `facts` and `given` are ghost too. `std::algebra` gives user-defined ghost state, used to prove what a channel delivers.

---

## 5. Where the dependent types are

The README says "dependently-typed", but Rattle's own types are Rust's: no `Vec<T, n>`, no types indexed by values. The dependency lives in:

| Mechanism | Example |
| --- | --- |
| Clauses over arbitrary AnTT propositions | `ensures hit { (i : ℕ) → result ≡ Some i → … }` |
| Ghost fields (invariants depending on other fields) | `ghost even: { n % 2 ≡ 0 }` |
| Ghost parameters | `ghost limit: { ℕ }`, supplied by the caller's `Invariants.antt` |
| Trait ghost members (types and functions) | `ghost Value = { List T }` |
| `Seen<T>` snapshots: zero-size ghost copies of past values | `start: Seen<u32>, ghost within: { left ≤ start.1 }` |
| Universe-level generics and truncated ghost fields | `pub struct Verdict<level l> logic l { … pub ghost was_checked: { ∥ (WasChecked {l}) … ∥₁ } }` |

### Universe-generic code

The last row comes from the compiler's own source (`rattle/compiler/proving/prover/src/verdict.rt`). A Rattle item can be generic over an AnTT universe level, and a ghost field can hold a propositionally truncated proof that AnTT accepted the program. The logic "is generic in a universe level": an item with further levels is proved once, and the link instantiates it at each list of levels the program uses (`rattle/logic/README.md`, `proving/prover/src/instances.rt`). The compiler's `executable` function uses the same form, `fn executable<level l>(…) where l >= 1, logic l` ([runtime](runtime.md#backend-search-then-a-proved-check)).

So Rattle is closer to Verus/Dafny's "code + specification logic" layering than to Lean's or Bend's "the program is a term of the type theory". F* belongs with Lean here: specifications and programs are terms of one dependent type theory (a spec is a type, a lemma is a function, ghost code is code in the `GTot` effect), and even Pulse's separation-logic assertions are F* terms, with no spec copy of the code ([F* type system](../fstar/type-system.md)). AnTT itself is fully dependent ([verification](verification.md#4-antt-the-proof-assistant)).

### Contracts' relation to types

Clauses see **mathematical values**, not Rattle types: a `u8` is a `ℕ`, a `Vec<T>` is a `List T`, a `&T` is `x.now`, and a `&mut T` is `x.old` (at the call) and `x.new` (when the borrow ends). A Rattle signature can't use an AnTT-computed type; a clause is an AnTT proposition about Rattle values. Every Rattle struct and enum is mirrored into AnTT data so clauses can match on it ([metaprogramming](metaprogramming.md#8-rattle-types-become-antt-data-types)). The full clause table is on [verification](verification.md#1-contracts).

---

## 6. Constants, const generics and literal types

**A scalar constant is visible to contracts as its value.**

```rattle
const LIMIT: u32 = 100;

fn f(y: u32) -> bool
    ensures { result ≡ true → types.LIMIT < y }   // (sketch) of the documented naming
{ y > LIMIT }
```

`types.LIMIT`, `types.window-SIZE` and `types.impl-Window-ALL` name integer, `bool` and `char` constants; arrays of up to 10,000 scalars become lists. Any other constant is "a total function, which ensures `result ≡ NAME-value`". The goal named after a test includes the constant's value, so `if-y-gt100` becomes `if-y-gt120` when `LIMIT` changes (`derivation/README.md`). How constants are computed (an unproved interpreter) is on [metaprogramming](metaprogramming.md#7-const-evaluation).

**Const parameters** are seen by clauses as `ℕ`, `ℤ` or `Bool`. Arrays (`[T; N]`) and vectors (`Simd<T, N>`, "N is a power of two up to 64") take them. A proof file sees "just the bits, as `generics.N`", so `-5i8` is 251 unless read through `signed_parameter`.

**Trait constants** (`T::MAX`) are members of the trait and a total call: "Reading `T::MAX` is a total call, which ensures that it returns that."

There are **no literal types**. A `&str` or a number never becomes a type.

---

## Scorecard

Summary of the facts above.

| Feature | Rattle |
| --- | --- |
| Value-indexed types | None in the program language; dependency lives in clauses, ghost fields and ghost parameters |
| Refinements / invariants | Ghost fields, proved at construction and update, assumed by holders; `impl Model` picks the view |
| Ownership | Linear by default, `Drop` → affine, `Copy` → duplicable; Polonius-style borrows, checker untrusted |
| Arithmetic | Every operator is a proof obligation (overflow, bounds, division, casts, NaN); `wrapping_*` opt-out |
| Panics | Abort with `SIGILL`, no unwinding; `#[never_panics]` / `panics_only_if` in contracts |
| Unsized types | None: `str`, `[T]`, `dyn Trait` aren't types |
| Generics | Compiled once with witness tables; verified once; universe-level generics for logic code |
| Constants | Scalars visible to clauses by value; const parameters as `ℕ`/`ℤ`/`Bool` |
| Literal types | None |
| Spec-to-code link | Two languages; AnTT twins whose equality is itself a contract |

## What we take

- **Ownership checking as an untrusted certificate producer** (§2): the borrow checker's answer is checked, never trusted, so the whole ownership discipline stays out of the TCB. The general rule is on [verification](verification.md#what-we-take).

## What we leave

- **Two languages joined by twins.** Our principle is one semantics. Laws must be able to call the code they talk about ([§3](../../design.md#3-principles), [§4](../../design.md#4-core-calculus)).
- **Linear-by-default for everyday code.** It suits systems code. For us, linearity belongs on `cap` only ([§5.1](../../design.md#51-three-kinds-of-runtime-thing)).

## Questions for us

- **Floats.** Rattle makes non-NaN a proof obligation per operator and keeps a `MaybeNan` type. Is that our answer for verified `Float` ([open question 10](../../design.md#open-question-10-floats-in-verified-code))?

## Sources

- `rattle/docs/GUIDE.md` ("Types are linear unless they implement `Drop`", "Contracts", generics, named impls, what is missing), `rattle/docs/REFERENCE.md` ("Empty slots and snapshots", constants), `rattle/docs/THREAT_MODEL_DETAILS.md`
- `skills/rattle/SKILL.md` (the `find` crate)
- `rattle/tests/dialect/README.md`, `rattle/tests/programs/impl_trait/cards/src/lib.rt`, `tests/programs/by_hand/clauses/src/lib.rt`, `tests/programs/macros/src/main.rt`
- `rattle/examples/exprc/README.md` (twins)
- `rattle/logic/README.md`, `rattle/compiler/proving/prover/src/{verdict,instances}.rt`
- `rattle/compiler/proving/statements/README.md` (constants, const parameters, trait constants, imports), `rattle/compiler/proving/derivation/README.md`
- Full list and coverage notes: [overview](assessment.md#sources)
