# Rust: verification

Rust is the best-studied case of "ownership makes proofs easier". Rust itself proves nothing beyond its type system: safe code cannot cause undefined behaviour, provided every `unsafe` block it depends on is sound. Around that guarantee sits a large research ecosystem. RustBelt gives the type system a machine-checked semantic model; Miri runs programs against executable aliasing models (Stacked Borrows, Tree Borrows); and at least seven external verifiers (Verus, Creusot, Prusti, Kani, Aeneas, Flux, plus RefinedRust, Gillian-Rust, hax and VeriFast) prove functional properties of real Rust code. The common finding is that ownership lets a verifier treat `&T` as a plain value and `&mut T` as a pair of values (now and at the end of the borrow), so most proofs never reason about the heap. As of 2026-12-20 contracts are not part of stable Rust (`core::contracts` is nightly-only), the language specification is the adopted Ferrocene Language Specification, and the largest verified-Rust result I found is Microsoft's SymCrypt (16.7 KLOC of Rust, about 237 KLOC of Lean proof, proofs largely written by AI agents). Back to [overview](overview.md). Ownership and borrowing themselves are on [memory](memory.md) and [type-system](type-system.md). Snippets are marked **(real)** (copied or lightly abridged from the cited source) or **(sketch)** (written for this page, not compiled).

---

## 1. Why ownership helps a prover

A **verifier** checks that code meets a **specification**: a **precondition** (what callers must guarantee, `requires`) and a **postcondition** (what the function guarantees, `ensures`). The hard part of verifying imperative code is **aliasing**: two names for one memory location, so a write through one changes what the other sees. Rust's rule that a value has either many `&T` readers or one `&mut T` writer, never both, removes aliasing from safe code.

The Verus guide states the consequence directly (real, Verus guide, "Verus overview"):

> "Rust's type system includes sophisticated support for linear types and borrowing, which takes care of much of the reasoning about memory and aliasing. As a result, the remaining reasoning can ignore most memory and aliasing issues, and treat the Rust code as if it were code written in a purely functional language, which makes verification easier."

Creusot's guide gives the same argument for shared references (real, Creusot guide, "Base types"):

> "Creusot is able to assume that T and &T behave the same, because of the 'shared xor mutable' rule of Rust: we won't be able to change the value (interior mutability is handled by defining a special model for e.g. Cell<T>), so we may as well be manipulating an exact copy of the value."

The remaining question is how to model `&mut T`. Three answers exist, and by 2026 the field has converged on the first:

| Model of `&mut T` | Idea | Tools |
| --- | --- | --- |
| **Prophecy** | A pair `(current, final)`; `final` is a value "prophesied" now and fixed when the borrow ends | Creusot (`^x`), Verus (`final(x)`, since 2026-05-03), RustHornBelt proves it sound |
| **Forward + backward function** | A call returning `&mut T` becomes a pure function returning the value plus a function that rebuilds the owner from the updated value | Aeneas |
| **Pledge / magic wand** | A postcondition that becomes true when the returned borrow expires | Prusti (`after_expiry`) |

---

## 2. What ordinary Rust already guarantees, and where it stops

### Safe vs `unsafe`

**Undefined behaviour (UB)** is a program state the language assigns no meaning to (an out-of-bounds read, a data race, a dangling reference); the compiler may assume it never happens. Safe Rust cannot cause UB. `unsafe` code can, and the contract is **unsafe encapsulation**: a library that uses `unsafe` internally must make it impossible for any safe caller to trigger UB. A library that meets this is **sound**.

The Verus guide contrasts the two philosophies with `Vec::index`. Safe Rust must bounds-check; a verifier can drop the check because callers are proved to satisfy the precondition (real, Verus guide, "Memory safety is conditional on verification"):

```rust
impl<A> Vec<A> {
    #[verifier::external_body]
    pub fn index(&self, i: usize) -> (r: &A)
        requires
            i < self.len(),
        ensures
            *r === self[i as int],
    {
        unsafe { self.vec.get_unchecked(i) }
    }
}
```

> "In Verus, there is no staggered notion of correctness. If the program verifies, then it is memory safe, and it will execute according to all its specifications. If the program fails to verify, then all bets are off."

### Safety comments and unsafe fields

The convention for `unsafe` is prose: a `/// # Safety` section on each `unsafe fn` saying what the caller must guarantee, and a `// SAFETY:` comment on each `unsafe {}` block saying why it holds. Clippy enforces their presence (`missing_safety_doc`, `undocumented_unsafe_blocks`), not their truth. The 2024 edition made `unsafe_op_in_unsafe_fn` warn by default, so an `unsafe fn` body no longer counts as one big unsafe block.

**Unsafe fields** (RFC 3458, accepted 2026-02-01, nightly behind `unsafe_fields`, a 2026 stabilization goal) let a struct mark a field that carries a library invariant, so every construction, read and write needs `unsafe` (real, RFC 3458):

```rust
#![forbid(unsafe_op_in_unsafe_fn)]

pub struct Alignment {
    /// SAFETY: `pow` must be between 0 and 29 (inclusive).
    pub unsafe pow: u8,
}

impl Alignment {
    pub fn new(pow: u8) -> Option<Self> {
        if pow > 29 {
            return None;
        }
        // SAFETY: We have ensured that `pow <= 29`.
        Some(unsafe { Self { pow } })
    }

    pub fn as_log(self) -> u8 {
        // SAFETY: Copying `pow` does not violate its invariant.
        unsafe { self.pow }
    }
}
```

Without the blocks rustc reports `E0133`: "initializing type with an unsafe field is unsafe and requires unsafe block" and "use of unsafe field is unsafe and requires unsafe block". This is a refinement type written in English: the invariant is checked by a reviewer, not a solver.

---

## 3. RustBelt: a semantic model of the type system

**RustBelt** (Jung, Jourdan, Krebbers, Dreyer, POPL 2018) is, in its own words, "the first formal (and machine-checked) safety proof for a language representing a realistic subset of Rust". It defines λRust, a core calculus close to MIR, and gives each type a **semantic interpretation**: a predicate, in the **Iris** separation logic (a logic whose assertions describe disjoint pieces of memory; see [memory-concepts §12.10](../../memory-concepts.md#1210-formal-verification)), saying what it means for a value to "be a valid `T`" and for a thread to "own" it. Two consequences matter:

- **Extensibility.** Safety of the type system is proved once; any library using `unsafe` is safe if its public API satisfies the semantic interpretation of its type. The paper verifies `Arc`, `Rc`, `Cell`, `RefCell`, `Mutex`, `RwLock`, `mem::swap`, `thread::spawn`, `rayon::join` and `take_mut` this way, and found a real soundness bug (`MutexGuard` was `Sync` without requiring `T: Sync`).
- **Trust.** The proof is in Coq (now Rocq) over λRust, not over rustc. It trusts that λRust models Rust, that the library was translated faithfully by hand, and the Rocq kernel.

Follow-ups: RustBelt Relaxed (POPL 2020) extended it to weak memory and found a data race in `Arc`; RustHornBelt (PLDI 2022) proved the prophecy encoding of `&mut` (§1) sound, which is the foundation Creusot and now Verus stand on; RefinedRust (PLDI 2024) automates RustBelt-style proofs for real code (§11).

**For a designer.** The pattern "types are predicates in a separation logic; unsafe code is anything whose proof is manual" is the cleanest available account of a trusted/untrusted boundary in a typed language ([open question 19](../../design.md#open-question-19-trust-boundary)).

---

## 4. Executable aliasing models: Miri, Stacked Borrows, Tree Borrows

Rust promises that `&mut T` is unique and `&T` is immutable, and LLVM is told so (`noalias`). An **aliasing model** defines exactly which uses of raw pointers in `unsafe` code break that promise. Rust has no normative one yet; the two candidates are executable.

**Miri** is an interpreter for MIR that checks every operation against the language's rules, including an aliasing model, at run time (real, Miri README): it detects out-of-bounds and use-after-free, invalid values (a `bool` that is not 0 or 1), data races, "**Experimental**: Violations of the Stacked Borrows rules", and "**Experimental**: Violations of the Tree Borrows aliasing rules, as an optional alternative to Stacked Borrows". It runs test suites: `cargo miri test`. The README is explicit about its limit: "Miri fundamentally cannot ensure that your code is *sound*… When Miri finds UB, your code is definitely unsound, but when Miri does not find UB, then you may just have to test more inputs."

**Stacked Borrows** (Jung et al., POPL 2020) gives each location a stack of permissions; creating a reference pushes, using an older pointer pops everything above it. **Tree Borrows** (Villani, Hostert, Dreyer, Jung, PLDI 2025, distinguished paper) replaces the stack with a tree of parent/child pointers, each in a state such as `Active`, `Reserved` or `Disabled`. The model is access-based: unexecuted code cannot be UB, and `unsafe` that only bypasses the borrow checker changes nothing (real, Tree Borrows notes, "Core model"):

```rust
//- TB: UB (`x` and `y` alias)
//+ Compiles without errors.
fn example_fixed(u: &mut u8) { unsafe {
    let x = &mut *addr_of_mut!(*u);
    let y = &mut *addr_of_mut!(*u);
    *x += 1;
    *y += 1;
} }
```

The tree after the second reborrow, from the same notes, explains the verdict: a write through `y` (a sibling of `x`) turns `x` into `Disabled`, and a later write through a `Disabled` pointer is UB.

Evidence from the paper (via the PLDI 2025 paper and its summaries): across the test suites of the 30,000 most-downloaded crates, Tree Borrows rejected 54% fewer tests than Stacked Borrows (3,023 vs 6,568 aliasing failures), newly rejected 31 tests in 12 crates, and keeps most Stacked Borrows optimizations (proved in Rocq) while allowing read-read reordering. Timeouts were an order of magnitude more frequent under Tree Borrows.

A 2026 project goal, "Contracts: primitive ownership assertions", adds `owned` and `alloc_block` separation-logic assertions as compiler intrinsics checked by Miri, so that `unsafe` code can state its ownership claims in a form both Miri and static verifiers read.

**For a designer.** An executable semantics doubles as a test oracle. A language with a GC-free `unsafe` escape can ship its aliasing model as an interpreter before it ships it as prose.

---

## 5. One function, six verifiers

The function: increment a `u32` through `&mut`, proving the new value is the old value plus one. It is the smallest program that exercises the `&mut` model. Four of the six snippets are copied from each tool's own docs (Verus, Creusot, Flux, Aeneas); Prusti's and Kani's docs have no increment example, so those two are sketches in their documented syntax, followed by a real example from their docs.

### Verus (real, Verus guide, "Mutable references")

```rust
fn add_1(x: &mut u8)
    requires *x < 255
    ensures *final(x) == *old(x) + 1
{
    *x += 1;
}
```

`*x` in `requires` is the value at entry; `*final(x)` is the prophesied value when the borrow ends. Verus encodes `&mut` "based on the RustHorn encoding" since the 2026-05-03 release.

### Creusot (real, Creusot guide, "Ghost code")

```rust
#[check(ghost)]
#[requires(*g < i32::MAX)]
#[ensures((^g)@ == (*g)@ + 1)]
fn add_one(g: &mut i32) {
    *g += 1;
}
```

`^g` is the prophecy (final value), `*g` the current value, and `@` the **view**: the mathematical model of a machine integer (an unbounded `Int`), so the `+ 1` in the contract cannot overflow.

### Flux (real, Flux book, "Ownership in Flux")

```rust
#[flux_rs::spec(fn(p: &mut i32[@n]) ensures p:i32[n+1])]
fn incr(p: &mut i32) {
  *p += 1
}
```

Flux writes the contract as a **refinement type**: `i32[n]` is the singleton type of `i32`s equal to `n`; `ensures p: i32[n+1]` changes the type of `*p` on exit (a "strong" or **updatable reference**). Overflow checking is opt-in (`#[flux::opts(check_overflow = "strict")]`), so the book's example has no bound.

### Prusti (sketch, in the syntax of the Prusti user guide)

```rust
use prusti_contracts::*;

#[requires(*x < u32::MAX)]
#[ensures(*x == old(*x) + 1)]
fn incr(x: &mut u32) {
    *x += 1;
}
```

Real Prusti code from its guide uses the same `old(...)` form on `&mut self` (real, Prusti guide, "Push"): `#[ensures(self.len() == old(self.len()) + 1)]`.

### Kani (sketch, in the syntax of the Kani book's contracts chapter)

```rust
#[kani::requires(*x < u32::MAX)]
#[kani::modifies(x)]
#[kani::ensures(|_| *x == old(*x) + 1)]
fn incr(x: &mut u32) { *x += 1; }

#[kani::proof_for_contract(incr)]
fn check_incr() {
    let mut x: u32 = kani::any();
    incr(&mut x);
}
```

Kani's real contract example (real, Kani book, "Contracts"):

```rust
#[kani::requires(min != 0 && max != 0)]
#[kani::ensures(|result| *result != 0 && max % *result == 0 && min % *result == 0)]
#[kani::recursion]
fn gcd(mut max: u8, mut min: u8) -> u8 { ... }

#[kani::proof_for_contract(gcd)]
fn check_gcd() {
    let max: u8 = kani::any();
    let min: u8 = kani::any();
    gcd(max, min);
}
```

### Aeneas (real, Aeneas tutorial: Rust source and generated Lean)

```rust
pub fn incr<'a>(x: &'a mut u32) {
    *x += 1;
}
```

```lean
/-- [tutorial::incr]:
    Source: 'src/lib.rs', lines 17:0-19:1
    Visibility: public -/
def incr (x : Std.U32) : Result Std.U32 := do
  x + 1#u32
```

The `&mut u32` argument has become an ordinary input and an ordinary output. `Result` is Aeneas's error monad: `x + 1#u32` fails with `overflow` rather than wrapping, so the proof obligation "no overflow" appears as "the result is `ok`". The specification is a separate Lean theorem, not an annotation in the Rust file.

### Side by side

| | Verus | Creusot | Prusti | Kani | Aeneas | Flux |
| --- | --- | --- | --- | --- | --- | --- |
| Technique | SMT over VCs | Deductive (Why3/Coma) | Separation-logic VCs (Viper) | Bounded model checking (CBMC) | Translation to a pure program | Liquid types (Horn clauses) |
| Spec lives in | `verus!` macro, Rust syntax | Attributes, Pearlite | Attributes, Rust expressions | Attributes, Rust closures | Lean theorems | Type signatures |
| `&mut` model | Prophecy `final(x)` | Prophecy `^x` | `old`, pledges | Concrete execution | Backward functions | Updatable reference types |
| Unbounded loops | Invariants | Invariants | Invariants | Unwinding bound, or loop contracts | Lean induction | Inferred invariants |
| `unsafe` / raw pointers | Tracked `PointsTo` permissions | Ghost `Perm` tokens | Limited | Yes (checks UB) | Not yet (safe subset) | `#[trusted]` |
| Solver | Z3 (+ Singular) | Z3, CVC5, Alt-Ergo via Why3find | Z3 via Viper | SAT (CaDiCaL, others) | Lean tactics (`grind`, `scalar_tac`, `step`) | liquid-fixpoint + Z3 |
| Proof object | None (solver verdict) | Why3 session | None | None (counterexample on failure) | Lean kernel term | None |

---

## 6. Verus in depth

### Three function modes

Verus classifies every function as `spec` (pure mathematics, may use `int` and `nat`), `proof` (ghost code that proves lemmas, erased) or `exec` (compiled) (real, Verus guide, "Specification code, proof code, executable code"):

```rust
spec fn f1(x: int) -> int {
    x / 2
}

proof fn f2(x: int) -> int {
    x / 2
}

// "exec" is optional, and is usually omitted
exec fn f3(x: u64) -> u64 {
    x / 2
}
```

| | spec code | proof code | exec code |
| --- | --- | --- | --- |
| can call spec functions | yes | yes | yes |
| can call proof functions | no | yes | yes |
| can call exec functions | no | no | yes |

**Ghost code** is code that exists only for verification and is erased before compilation. It has "supernatural abilities": it "can copy values of any type, even if the type doesn't implement the Rust Copy trait" and "can create a value of any type… even if the type has no public constructors". Its values may never flow into exec code; trying gives `error: cannot call function with mode spec`.

### Proof functions are lemmas; `open`/`closed` controls what other modules see

A `proof fn` with an `ensures` and an empty body is a lemma the SMT solver proves; calling it adds its postcondition to the caller's facts (real, Verus guide, "proof functions"):

```rust
mod M1 {
    pub closed spec fn min(x: int, y: int) -> int {
        if x <= y { x } else { y }
    }

    pub proof fn lemma_min(x: int, y: int)
        ensures
            min(x, y) <= x,
            min(x, y) <= y,
            min(x, y) == x || min(x, y) == y,
    {
    }
}

mod M2 {
    proof fn test() {
        lemma_min(10, 20);
        assert(min(10, 20) == 10); // succeeds
        assert(min(100, 200) == 100); // FAILS
    }
}
```

`pub open spec fn` exposes the body to other modules ("abbreviations"); `pub closed spec fn` hides it ("abstractions"). Induction is written as a recursive `proof fn` whose `ensures` is the induction hypothesis.

### `tracked`: linear ghost state

Ghost values may be duplicated, which is fine for facts but wrong for **permissions**. A variable marked `tracked` is ghost (erased) but obeys Rust's ownership rules, so it can represent "the right to access this memory". Verus's raw-pointer library is built on a tracked `PointsTo<V>` permission (real, vstd `simple_pptr::PPtr` docs):

```rust
// ALLOCATE
// p: PPtr<u64>, points_to: PointsTo<u64>
let (p, Tracked(mut points_to)) = PPtr::<u64>::empty();

assert(points_to.mem_contents() == MemContents::Uninit);

// unsafe { *p = 5; }
p.write(Tracked(&mut points_to), 5);
assert(points_to.mem_contents() == MemContents::Init(5));

// let x = unsafe { *p };
let x = p.read(Tracked(&points_to));
assert(x == 5);

// DEALLOCATE
let y = p.into_inner(Tracked(points_to));
```

A read after free is rejected by the ordinary borrow checker, because `free(Tracked(perm))` moved the permission:

```rust
p.free(Tracked(points_to));                 // `points_to` is moved here
let x2 = p.read(Tracked(&mut points_to));   // so it can't be used here
```

The signatures carry the separation-logic content (real, same page):

```rust
pub exec fn read(self, Tracked(perm): Tracked<&PointsTo<V>>) -> out_v : V
    where V: Copy,
    requires
        perm.pptr() == self,
        perm.is_init(),
    ensures
        out_v == perm.value(),
```

This is the separation-logic **points-to** assertion (`p ↦ v`) turned into a Rust value whose linearity the existing borrow checker enforces. Concurrency proofs use the same idea at scale (the VerusSync framework).

### What Verus trusts

From the guide's chapter "Understanding the guarantees of a verified program" (real, abridged): a successful run promises "The code is memory safe and free of undefined behavior (UB)", "panic free, modulo resource exhaustion", and "correct, in the sense that it meets its specification". It does not prove termination of exec code (only of spec and proof code), performance, or absence of resource exhaustion. It trusts:

- the invocation (no `--no-verify`, `--verify-function`);
- every `assume`, `admit`, `axiom`, `#[verifier::external_body]`, `assume_specification` (all rejected outside `#[verus::trusted]` code under `--no-cheating`);
- vstd's assumed specifications of the standard library, "intended for the version of Rust pinned by the Verus toolchain";
- proc macros ("Rust proc-macros can make arbitrary changes to Rust source code before Verus sees the code… Verus does not prevent such shenanigans");
- Verus, Z3, rustc and cargo.

Trusted code must be **transitively closed** within its crate (every local item referenced from `#[verus::trusted]` code must itself be trusted), and `#[verus::trusted(spec)]` trusts only a function's signature and contract while its body stays checked. Verified code called from unverified code is only safe if callers meet the `requires` clauses; the experimental `-V check-api-safety` flags public APIs with preconditions.

### LLM workflow (from the guide)

The Verus guide has a chapter on LLM-written proofs. Its recommended setup: "Use a coding agent", "Provide Verus resources (vstd and others)", "Provide a Verus binary for the model to run and see error messages", "Use a cheat checker". It reports that "models like Claude Sonnet 4.5 and Claude Opus 4.5 can successfully fill in proof annotations for most proof lemmas in existing Verus-verified system projects", that proofs are "often 2–3× as long on average" as human ones, that a single function's proof can cost "a few hundred dollars", and that models struggle with inductive invariants, proc-macro-generated code, closed/opaque spec functions, and large tasks. The cheat taxonomy (assume/admit, `external_body`, axioms, weakened specs, changed exec code) is the reason `--no-cheating` exists.

---

## 7. Creusot in depth

Creusot translates Rust (via rustc's MIR) to **Coma**, an intermediate verification language of the Why3 platform, and discharges the resulting **verification conditions** (VCs: logical formulas whose validity implies the program meets its spec) with Why3find and SMT solvers. Contracts are written in **Pearlite**, a logic sublanguage with quantifiers (`forall<i: Int>`), implication (`==>`), the view operator `@` and the prophecy operator `^`.

### Prophecies, and why they need ids

The guide's model of `&mut T` (real, Creusot guide, "Mutable borrows"): "A mutable borrow &mut T contains: The current value… The last value written in the borrow, called the prophecy." On creation "the prophecy is given a special any value"; on drop "Creusot adds the assumption current == prophecy" ("resolving the prophecy").

A pair (current, prophecy) turned out to be unsound when borrows can be stored in ghost snapshots. The guide shows the counterexample (real, "Why is this needed?"):

```rust
pub fn unsound() {
    let mut x: Snapshot<bool> = snapshot! { true };
    let xm: &mut Snapshot<bool> = &mut x;
    let b: &mut Snapshot<bool> = &mut *xm;
    let bg: Snapshot<&mut Snapshot<bool>> = snapshot! { b };
    proof_assert! { ***bg == true && *^*bg == true };
    let evil: &mut Snapshot<bool> = &mut *xm;
    proof_assert! { (evil == *bg) == (*^evil == true) };
    *evil = snapshot! { if evil == *bg { false } else { true } };
    proof_assert! { **evil == !*^evil };
    proof_assert! { **evil == !**evil };
}
```

The fix adds a third component, a unique borrow **id**, with "final reborrows" inheriting the id so that `#[ensures(result == x)] fn identity<T>(x: &mut T) -> &mut T` still verifies. Verus's reference makes the same choice: `&mut T` is "compatible with a surjective function (&mut T) -> (T, *mut T, BorrowId)".

**For a designer.** Prophecy variables are a known-tricky encoding; both tools needed a soundness fix around reborrow identity. A language whose verifier models mutation should expect to pay that cost, or avoid it by being pure (Aeneas's route, §9).

### Ghost permissions for raw pointers

Creusot's linked-list tutorial makes raw-pointer code verifiable by storing ghost `Perm` tokens beside the pointers and stating a type invariant over them (real, Creusot guide, "Linked list"):

```rust
pub struct List<T> {
    first: *const Link<T>,
    last: *const Link<T>,
    /// Pointer permissions of all list links
    seq: Ghost<Seq<Perm<*const Link<T>>>>,
}
```

```rust
pub fn pop_front(&mut self) -> Option<T> {
    if self.first.is_null() {
        return None;
    }
    let own = ghost! { self.seq.pop_front_ghost().unwrap() };              // 1
    let link = unsafe { *Perm::to_box(self.first as *mut Link<T>, own) };  // 2
    self.first = link.next;
    if self.first.is_null() {
        self.last = std::ptr::null_mut();
    }
    Some(link.value)
}
```

### The erasure check

Verified code usually differs from the code that ships (ghost arguments, ghost blocks). `#[erasure(f)]` asserts that the annotated function, once ghost code is erased and both bodies are put in A-normal form, is the same as `f` (real, Creusot guide, "Erasure check"):

```rust
#[erasure(h)]
#[requires(...)]
#[ensures(...)]
fn h2(x: A) {
    let (y, i) = f2(x);
    ghost!(...);
    g2(y, i)
}
```

It compares THIR (rustc's typed tree, see [runtime](runtime.md#1-the-compiler-pipeline)), so cross-crate checks require compiling twice. **For a designer**, this is a small, checkable answer to "is the verified artefact the deployed artefact?".

Creusot's guide also lists known gaps: `Vec` capacity-overflow panics are not prevented, and proofs are architecture-specific because `usize::MAX` and `repr(Rust)` layout depend on the target.

---

## 8. Prusti: Viper and pledges

Prusti (ETH Zürich; repository moved to `prusti/prusti` in 2026, with dated releases through November 2026) encodes Rust into **Viper**, an intermediate language with permission-based reasoning, and verifies with Viper's symbolic-execution backend and Z3. By default it proves absence of panics and integer overflow; specifications are attributes over Rust expressions plus `old(...)`, `forall(|i: usize| ...)`, `#[pure]` functions usable in specs, and `#[trusted]` / `#[extern_spec]` to give unverified std functions contracts.

Its distinctive feature is the **pledge**: a postcondition on a function returning `&mut`, stated in terms of the borrow's value when it expires (real, Prusti guide, "Pledges"):

```rust
#[trusted]
#[requires(0 <= index && index < self.len())]
#[ensures(*result == old(self.lookup(index)))]
#[after_expiry(
    self.len() == old(self.len()) &&
    self.lookup(index) == before_expiry(*result) &&
    forall(
        |i: usize| (0 <= i && i < self.len() && i != index) ==>
        self.lookup(i) == old(self.lookup(i))
    )
)]
pub fn index_mut(&mut self, index: usize) -> &mut i32 {
    self.v.get_mut(index).unwrap()
}
```

The same relation in Verus is `final(vec)@ == old(vec)@.update(i as int, *final(element))`: a pledge is a prophecy written from the other end of time.

---

## 9. Aeneas: why ownership makes a pure translation possible

**Aeneas** (Ho and Protzenko, ICFP 2022; Inria and Microsoft) "relies on a translation from Rust's MIR internal language to a pure lambda calculus" (real, Aeneas README). **Charon**, a rustc driver, extracts MIR into **LLBC** (Low-Level Borrow Calculus, a structured version of MIR with explicit loans and borrows); Aeneas symbolically executes LLBC and emits Lean, F*, Rocq or HOL4.

The translation is possible only because of ownership. In safe Rust, a `&mut` borrow is the only way to reach the value while it lives, so a function taking or returning `&mut T` can be read as a pure function that takes a `T` and gives back a `T`. When a function returns a borrow into its argument, Aeneas emits a **backward function** that rebuilds the owner from the updated borrowed value (real, Aeneas tutorial, generated Lean):

```rust
pub fn choose<'a, T>(b: bool, x: &'a mut T, y: &'a mut T) -> &'a mut T {
    if b { x } else { y }
}
```

```lean
def choose
  {T : Type _} (b : Bool) (x : T) (y : T) :
  Result (T × (T → (T × T)))
  := do
  if b
  then let back := fun x1 => (x1, y)
       ok (x, back)
  else let back := fun y1 => (x, y1)
       ok (y, back)
```

Proofs are then ordinary Lean proofs about pure functions, stated as Hoare-style triples over the `Result` monad (real, Aeneas tutorial solutions):

```lean
theorem list_nth_mut1_spec {T: Type} [Inhabited T] (l : CList T) (i : U32)
  (h : i.val < l.toList.length) :
  list_nth_mut1 l i ⦃ x back =>
    x = l.toList[i.val] ∧
    ∀ x', (back x').toList = l.toList.set i.val x' ⦄ := by
```

The theorem says: the returned element is the `i`th, and writing `x'` through the borrow and ending it produces the list with position `i` set to `x'`.

**Limits** (real, Aeneas README): a subset of safe Rust; no `unsafe` or concurrency yet ("will be lifted by the ongoing work on separation logic"); no `return` from nested loops; no instantiating a generic with a `&mut`. Kani has an experimental LLBC backend, and hax lists "Lean (via Aeneas)" as a backend, so LLBC is becoming a shared interchange format.

**Trust.** Charon (a rustc driver; trusts rustc's MIR), the Aeneas translator (OCaml; its symbolic semantics was proved sound against a lower-level semantics on paper and in a later ICFP 2024 paper, but the implementation is not verified), Aeneas's Lean models of primitives and std (`U32` arithmetic, `Vec`), and the Lean kernel. The proof object is a kernel-checked Lean term.

**Scale evidence.** Microsoft is rewriting its SymCrypt cryptographic library in Rust and verifying it through Aeneas. The September 2026 technical report (arXiv 2609.15648) reports "about 237 KLOC of Lean" proving "safety, panic-freedom, and functional correctness for 16.7 KLOC of Rust" (SHA-3, ML-KEM, ML-DSA, FrodoKEM, HPKE on x86-64 and ARM), with a toolchain "tuned for AI agents, which write proofs on their own that the Lean kernel then checks". The proof-to-code ratio is about 14:1. The same report has the Rust ML-DSA matching C for signing and 2.3–2.5× faster for verification.

---

## 10. Kani: bounded model checking, and the standard-library effort

**Kani** (AWS) compiles a **proof harness** (a function that creates symbolic inputs with `kani::any()` and calls the code) to the CBMC model checker, which encodes every execution up to a bound as a SAT/SMT problem. It checks panics, overflow and UB by default, with no annotations (real, Kani book, "First steps"):

```rust
#[cfg(kani)]
#[kani::proof]
fn check_estimate_size() {
    let x: u32 = kani::any();
    estimate_size(x);
}
```

```
RESULTS:
Check 3: estimate_size.assertion.1
         - Status: FAILURE
         - Description: "Oh no, a failing corner case!"
[...]
VERIFICATION:- FAILED
```

The book's point: a property test with 10,000 random `u32`s would almost certainly miss the one failing input; Kani finds it in milliseconds. Kani is **bounded**: loops are unwound a fixed number of times (`#[kani::unwind(n)]`) unless given loop contracts (`#[kani::loop_invariant]`, `#[kani::loop_decreases]`). It has function contracts with `kani::stub_verified` for modular proofs, quantifiers, an `autoharness` mode that generates harnesses for every function, concrete playback (turn a counterexample into a unit test), and no concurrency support (the book points to Loom and Shuttle).

The book's autoharness chapter lists its own soundness caveats, which are a good catalogue of what bounded checking misses: one monomorphization per generic function, no aliasing between arguments ("a and b never share an address"), `Rc`/`Arc` generated only uniquely owned, side-effect-free closures, well-behaved raw pointers.

### Verifying the Rust standard library

`model-checking/verify-rust-std` is a fork of the standard library with a Rust Foundation–backed challenge series (29 challenges, rewards up to 25,000 USD; accepted tools Flux, ESBMC, Kani, KMIR, VeriFast). As of 2026-12-20, 10 challenges are resolved (transmutation, pointer arithmetic, `NonNull`, `Duration`, numeric primitives, `NonZero`, primitive conversions, `LinkedList` and `RawVec` with VeriFast, SIMD intrinsics with testable models) and 19 are open (`Vec`, `String`, slices, iterators, `Rc`, `Arc`, `BTreeMap` nodes). The NFM 2026 paper "Verifying the Rust Standard Library" describes it. Contracts are written with a `safety` crate whose attributes mirror `core::contracts` (real, `library/core/src/num/nonzero.rs`):

```rust
#[requires(NonZero::new(n).is_some())]
#[ensures(|result: &Self| unsafe { core::intrinsics::raw_eq(&result.get(), &n) })]
pub const unsafe fn new_unchecked(n: T) -> Self {
```

```rust
#[kani::proof_for_contract(NonZero::new_unchecked)]
pub fn $nonzero_check_new_unchecked_for() {
    let x: $t = kani::any(); // Generates a symbolic value of the provided type
    unsafe {
        <$nonzero_type>::new_unchecked(x);
    }
}
```

A comment beside that contract records a verification-performance lesson: writing the clause as raw byte inspection "makes every asserted occurrence of this contract pay for symbolic pointer indirection and iterator reasoning", so it was rewritten to a single niche test. Contract phrasing is a performance concern for bounded checkers.

---

## 11. Flux, RefinedRust, Gillian-Rust, hax and others

**Flux** (Lehmann, Geller, Vazou, Jhala; PLDI 2023, "Generic Refinement Types" POPL 2025) adds **liquid types**: refinement types whose predicates come from a decidable logic, so invariants are inferred by solving Horn clauses (liquid-fixpoint + Z3). Its book states that refinements are "a subset of expressions from logics that can be efficiently decided by SMT Solvers". Types are indexed (`i32[10]`), existential (`i32{v: 0 < v}`) or user-refined structs (real, Flux book, "Refining Types"):

```rust
#[spec(fn ({usize[@s] | s + k <= 100}, k:usize) -> usize[s + k])]
fn add_points(s: usize, k: usize) -> usize {
    s + k
}

fn test_add_points() {
    assert(add_points(20, 30) == 50);
    assert(add_points(90, 30) == 120); // fails to type check
}
```

Flux uses ownership to keep refinements on mutable data: `&mut i32{v: 0 <= v}` is an invariant every write must preserve, and an `ensures` clause on a strong reference changes the type on exit (§5). Flux is one of the accepted tools for the standard-library challenges. The book calls it "a prototype".

| Tool | Approach | What it adds | Trusts |
| --- | --- | --- | --- |
| **RefinedRust** (Gäher et al., PLDI 2024) | Refinement types in Iris/Rocq, RustBelt-style, automated by Lithium | Foundational proofs of safe and `unsafe` code (e.g. a `Vec` implementation) | MIR-to-Radium translation, Rocq kernel |
| **Gillian-Rust** (Ayoun et al., PLDI 2024) | Separation-logic symbolic execution for `unsafe`, hybrid with Creusot for safe code | Prophecies inside separation logic for `unsafe` | Gillian engine, Creusot, solvers |
| **hax** (Cryspen) | Translates a Rust subset to F*, Rocq, Lean (via Aeneas), ProVerif, SSProve | Cryptographic code (libcrux ML-KEM) | Translator, target prover |
| **VeriFast** (KU Leuven) | Separation logic with annotations, symbolic execution | Std `LinkedList`, `RawVec` challenges | VeriFast, Z3 |
| **ESBMC, KMIR** | Bounded model checking; K-framework semantics of MIR | Std challenges | Model checker, K semantics |

---

## 12. Contracts in the language

`core::contracts` exists on nightly (`#![feature(contracts)]`, tracking issue #128044, marked incomplete). As of `1.103.0-nightly (2026-12-20)` the module contains two attribute macros and one function. The `ensures` doc reads: "The attribute carries an argument token-tree which is eventually parsed as a unary closure expression that is invoked on a reference to the return value." Contracts compile to runtime checks guarded by `-Zcontract-checks` (rust-lang/rust #144438) and are meant to be read by Kani and other tools. The standard library itself does not use them yet; verify-rust-std uses its own `safety` crate with the same shape (§10).

```rust
// (sketch, following the nightly attribute docs)
#![feature(contracts)]
use core::contracts::{requires, ensures};

#[requires(x < u32::MAX)]
#[ensures(|ret: &u32| *ret == x + 1)]
fn succ(x: u32) -> u32 { x + 1 }
```

There is no stable syntax for invariants, `old`, quantifiers or ghost code. Each verifier brings its own (Verus `verus!`, Creusot Pearlite, Prusti attributes, Kani attributes, Flux types), and specifications are not portable between them.

---

## 13. Specification and qualification

| Artefact | Status 2026-12-20 | Use |
| --- | --- | --- |
| The Rust Reference | Informative, maintained by the project | Language description |
| **FLS** (Ferrocene Language Specification) | Donated by Ferrous Systems and adopted by the Rust project (announced 2025-03-26); a dedicated FLS team chartered October 2025 | Describes implemented Rust for safety-critical qualification |
| **Ferrocene** | Release 26.11.0 (2026-12-17); compiler qualified to ISO 26262 ASIL D, IEC 61508 SIL 3, EN 50716 SIL 3, IEC 62304 Class C (TÜV SÜD); subsets of `core` and `alloc` certified to SIL 2 / ASIL B | A qualified toolchain, not a verifier |
| MiniRust / "End-to-end executable Rust specification" (2026 goal) | Research; written in `specr`, a Rust-flavoured literate language | An interpreter that is also the definition |
| a-mir-formality | Research; 2026 goals extend it as a type-system spec (const generics, specialization modelled there first) | Executable model of the trait and type rules |
| Unsafe Code Guidelines | Self-described as largely abandoned; a 2026 goal by the Safety-Critical Rust Consortium is writing normative unsafe documentation pattern by pattern | Soundness rules for `unsafe` |

Qualification is evidence about the compiler (it was tested against the FLS), not about the user's program. A `ferrocene::unvalidated` lint flags uses of `core` functions outside the certified subset.

---

## 14. Supply chain as evidence

A build pulls in code that runs at build time (`build.rs`, proc macros; see [tooling](tooling.md#9-supply-chain)) and code that ships. Rust's evidence tools are review records rather than proofs.

**cargo-vet** (Mozilla) keeps audits in the repository and requires every dependency version to be audited by someone you trust, against a named criterion. The built-in criteria (real, cargo-vet book):

```
safe-to-run
This crate can be compiled, run, and tested on a local workstation or in
controlled automation without surprising consequences, such as:
* Reading or writing data from sensitive or unrelated parts of the filesystem.
* Installing software or reconfiguring the device.
* Connecting to untrusted network endpoints.
* Misuse of system resources (e.g. cryptocurrency mining).
```

`safe-to-deploy` additionally requires the auditor to "review enough to fully reason about the behavior of all unsafe blocks and usage of powerful imports", and for build dependencies and proc macros, that their generated code meets the criterion. **cargo-audit** checks `Cargo.lock` against the RustSec advisory database; **cargo-deny** adds license and source policies. crates.io is adding a quarantine state (RFC 4016, a 2026 goal) after an August 2026 attack through the `arrayref` crate that was live for about 90 minutes.

---

## 15. Testing as evidence

| Technique | Tool | Strength | Bound |
| --- | --- | --- | --- |
| Property-based testing | `proptest`, `quickcheck` | Random inputs from a strategy, with shrinking | Samples only |
| Coverage-guided fuzzing | `cargo-fuzz` (libFuzzer), AFL | Finds crashes and UB on untrusted input | Samples only |
| UB detection | Miri, sanitizers (ASan, TSan, MSan; stabilization is a 2026 goal) | Runtime checks of the language rules | The executions you run |
| Concurrency exploration | `loom` (exhaustive interleavings, sound), `shuttle` (random, scalable) | Data races, atomics orderings | Small models |
| Bounded proof | Kani, `bolero` (one harness runs as fuzz test, property test or Kani proof) | All inputs up to a bound | Unwinding, models |
| Doctests | `rustdoc` | Examples in docs compile and run | — |

The Kani book's comparison is a fair summary: fuzzing is "unguided", property testing "guided", model checking "non-random and exhaustive (though often only up to some bound on input or problem size)", so "properties checked with a model checker are effectively proofs".

---

## 16. The trust ledger

| Evidence | Checked by | Trusts |
| --- | --- | --- |
| Type-checks in safe Rust | rustc | rustc, LLVM, every `unsafe` block in dependencies (including std) |
| `// SAFETY:` comments | Reviewers, Clippy (presence only) | The reviewer |
| RustBelt proof of a library | Rocq | λRust as a model of Rust; hand translation |
| Miri run | Miri | Its aliasing model; only executed paths |
| Verus | Z3 | Verus, Z3, vstd specs, rustc, proc macros, every `assume`/`external_body` |
| Creusot | Why3 + SMT solvers | Creusot's translation, Why3, solvers, `#[trusted]`, creusot-std specs |
| Prusti | Viper + Z3 | Encoding, Viper, `#[trusted]`/`extern_spec` |
| Kani | CBMC + SAT | Bounds, harness assumptions, CBMC models of std |
| Aeneas | Lean kernel | Charon, the translator, Lean models of primitives |
| Flux | liquid-fixpoint + Z3 | Flux, solvers, `#[trusted]` |
| Ferrocene qualification | TÜV SÜD assessment | The qualification process; nothing about user code |
| cargo-vet | Humans | The auditors |

Only two rows end in a small proof kernel (RustBelt/RefinedRust in Rocq, Aeneas in Lean). The SMT-based tools return a verdict, not a checkable object.

---

## Options worth taking

| Idea from Rust's ecosystem | Why it is relevant | Where it would apply |
| --- | --- | --- |
| Ownership as the aliasing proof; `&T` = value, `&mut T` = (current, final) | Every Rust verifier reports this as the reason their VCs stay small | [§10](../../design.md#10-verification-engines), [§12](../../design.md#12-memory-model) |
| Aeneas's forward/backward translation | Turns mutating code into pure functions provable in a dependently typed kernel, with no separation logic | A GC-free core whose proofs run in a pure kernel |
| Tracked (linear ghost) permissions | Separation-logic points-to as an ordinary linear value; the borrow checker enforces the frame rule | Verified `unsafe`, resource handles, capabilities |
| Verus's `spec`/`proof`/`exec` modes plus erasure | Three stages with clear call rules and erasure | Relation to compile/deploy/run stages ([§8.1](../../design.md#81-three-stages)) |
| `--no-cheating` + `#[verus::trusted]` with transitive closure | Assumptions confined to auditable, dependency-closed modules | [§9.2 Trust](../../design.md#92-trust), [open question 4](../../design.md#open-question-4-smt-trust) |
| Creusot's `#[erasure(f)]` | Checks the verified function equals the shipped one | Any pipeline where proof code and run code differ |
| Executable aliasing model (Miri + Tree Borrows) | A semantics that is also a test oracle | The `unsafe`/FFI boundary |
| Agent-written proofs checked by a kernel (SymCrypt) and cheat checkers (Verus) | Current, measured evidence that kernel-checked proofs scale with agents | [§9](../../design.md#9-proofs-and-verdicts) |

## Trade-offs observed

| Rust's situation | Cost |
| --- | --- |
| Verification is outside the language: seven tools, seven spec languages | Specs are not portable; std specs are written per tool (vstd, creusot-std, extern_spec, Kani contracts) and pinned to a toolchain version |
| Contracts unstable for years | No shared vocabulary for tools to agree on |
| Prophecy encodings needed soundness fixes in two tools | Modelling mutation is delicate even with ownership |
| Most verifiers return a solver verdict, not a proof object | Trust in Z3/CBMC/Viper and the encoding |
| Proof-to-code ratios of about 14:1 (SymCrypt) | Full functional correctness stays expensive even when automated |
| Aliasing model still not normative | `unsafe` authors write against an experimental definition |

## Questions raised

1. **Which `&mut` model?** If the language has mutation at all, is it Aeneas-style (translate to pure functions; proofs in the kernel) or prophecy-style (SMT over current/final pairs)? The first keeps one kernel; the second keeps proofs next to code ([§10](../../design.md#10-verification-engines)).
2. **Are permissions values?** Verus `PointsTo` and Creusot `Perm` show linear ghost values can carry separation logic. Is a cloud capability (an IAM grant) the same kind of tracked ghost token ([§11.2](../../design.md#112-iam-from-effect-rows))?
3. **One spec language.** Rust's ecosystem shows what happens without one. Does the new language's own type system (dependent and refinement types) serve as the only specification language, so every engine reads the same contracts?
4. **Erasure evidence.** Should the build prove, as Creusot's erasure check does, that deployed code equals verified code minus ghost parts?
5. **Executable semantics first?** Miri and MiniRust suggest writing the reference interpreter before the optimizer.

---

## Sources

All accessed 2026-12-20.

- Verus guide, read in full via the print version (overview, modes, spec/proof/exec, ghost vs exec, mutable references, interior mutability, guarantees and trusted components, no-cheating, variable modes, LLM chapter, mathematical interpretation of `&mut`): https://verus-lang.github.io/verus/guide/print.html
- vstd `simple_pptr::PPtr` docs (tracked `PointsTo` example and signatures): https://verus-lang.github.io/verus/verusdoc/vstd/simple_pptr/struct.PPtr.html
- Creusot guide (dev version; quick start, tutorials incl. linked list, mutable borrows and final reborrows, Pearlite, ghost code, erasure check, known limitations): https://guide.creusot.rs/print.html
- Prusti README and user guide (introductory example, push/old, pledges): https://github.com/prusti/prusti, https://prusti.github.io/prusti/user-guide/print.html
- Kani book (first steps, contracts, autoharness soundness caveats, LLBC backend, comparison with other tools): https://model-checking.github.io/kani/print.html
- Flux book (refining types, ownership, overflow checking, trusted): https://flux-rs.github.io/flux/print.html
- Aeneas README, tutorial Rust source, generated Lean and solutions: https://github.com/AeneasVerif/aeneas (`tests/src/tutorial/src/lib.rs`, `tests/lean/Tutorial/Tutorial.lean`, `tests/lean/Tutorial/Solutions.lean`)
- Ho et al., "Scaling Verification of Cryptographic Software with Aeneas, Rust, and Lean", arXiv 2609.15648 (abstract; 237 KLOC Lean / 16.7 KLOC Rust, agent-written proofs): https://arxiv.org/abs/2609.15648
- Microsoft Research blog, "Rewriting SymCrypt in Rust…" (2025-06-10) and "Verifying Rust cryptography in SymCrypt…": https://www.microsoft.com/en-us/research/blog/rewriting-symcrypt-in-rust-to-modernize-microsofts-cryptographic-library/
- RustBelt POPL 2018 page (abstract): https://plv.mpi-sws.org/rustbelt/popl18/ ; library list and MutexGuard bug from the paper as recalled, not re-read for this page
- Miri README (capabilities and limits): https://github.com/rust-lang/miri
- Tree Borrows notes, core model (examples): https://perso.crans.org/vanille/treebor/core.html ; Tree Borrows, PLDI 2025 (figures via the paper page and search summaries; the PDF could not be text-extracted here): https://dl.acm.org/doi/10.1145/3735592
- RFC 3458 unsafe fields: https://rust-lang.github.io/rfcs/3458-unsafe-fields.html ; status via the 2026 goal: https://goals.rust-lang.org/2026/unsafe-fields.html
- `core::contracts` nightly docs (1.103.0-nightly, 2026-12-20): https://doc.rust-lang.org/nightly/core/contracts/index.html ; tracking issue https://github.com/rust-lang/rust/issues/128044
- verify-rust-std README (challenge table, NFM 2026 paper) and `library/core/src/num/nonzero.rs`: https://github.com/model-checking/verify-rust-std
- Rust project goals 2026 (ownership assertions, executable spec, normative unsafe docs, a-mir-formality, sanitizers): https://goals.rust-lang.org/2026/goals.html
- "Adopting the FLS" (Rust blog, 2025-03-26): https://blog.rust-lang.org/2025/03/26/adopting-the-fls/ ; FLS team charter via "Program management update — October 2025": https://blog.rust-lang.org/inside-rust/2025/11/19/program-management-update--october-2025/
- Ferrocene 26.11.0 announcement (2026-12-17): https://ferrous-systems.com/blog/ferrocene-26-11-0/
- hax README: https://github.com/cryspen/hax (redirects to pereq-dev/hax)
- Gillian-Rust, "A Hybrid Approach to Semi-automated Rust Verification": https://arxiv.org/abs/2403.15122 ; RefinedRust (PLDI 2024): https://plv.mpi-sws.org/refinedrust/ (cited from memory)
- cargo-vet built-in criteria: https://mozilla.github.io/cargo-vet/built-in-criteria.html ; RustSec: https://rustsec.org
- crates.io supply-chain hardening goal (arrayref incident, quarantine RFC 4016): https://goals.rust-lang.org/2026/crates-io-supply-chain-hardening.html
- In this repo: [memory-concepts.md](../../memory-concepts.md), [design.md](../../design.md)

Not verified: the exact current list of libraries RustBelt verified (from memory of the paper); RefinedRust and Gillian-Rust details beyond their abstracts; whether `-Zcontract-checks` is the current flag name; the Prusti and Kani increment snippets (sketches, not run).
