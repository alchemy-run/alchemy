# Rattle

> A Rust-like systems language in which every function's contract is a proposition in **AnTT**, a new dependently typed proof assistant, and in which a build fails unless every contract, every array index and every `+` is proved. The idea it is built around: the proof reaches the executable's bytes, because the backend from the compiler's intermediate language (MIR) to x86-64 is itself proved.

Anthropic · one release, 2026-12-17 (commit `3237c14`, "Initial release"; no version numbers, edition "2026") · x86-64 Linux only, no glibc, built through Bazel · research preview, "not maintained and not accepting contributions", and its own README says it is not security audited

Snippets are **(real)** when copied or lightly abridged from the repository (the path is given) and **(sketch)** when written for this page and never compiled. Nothing was built or run.

## The pitch in one program

A whole crate from the repository's agent skill: the code, the vocabulary its contract uses, the loop invariant, and the proof of the one goal that the default tactic leaves open.

**(real)** `skills/rattle/SKILL.md`, the `sift` crate (imports abridged)

```rattle
// src/lib.rt: ordinary Rust-looking code, plus contracts in braces
#![targets("x86_64-linux")]                       // goals need hold only for a 64-bit usize
ghost { from native.List use get_elem? as item_at };   // an AnTT import, for clauses only

#[total]                                          // must not panic, must terminate
pub fn find(items: &[u32], key: u32) -> Option<usize>
    ensures hit  { (i : ℕ) → result ≡ Some i → item_at items.now i ≡ Some key }
    ensures miss { result ≡ None → (i : ℕ) → item_at items.now i ≢ Some key }
{
    let mut i = 0;
    while i < items.len() {
        if items[i] == key { return Some(i); }    // goal: i is in bounds (no run-time check)
        i += 1;                                   // goal: no overflow
    }
    None
}
```

```antt
-- proofs/Invariants.antt: what holds at the loop head, and what makes it end
abbrev pub find {𝓁} : find-given {𝓁, _}
find = record {
  loop-i = λ now. (j : ℕ) → j < now.i → get_elem? now.items.now j ≢ Some now.key;
  loop-i-measure = λ now. length now.items - now.i;
}

-- proofs/Lib.antt: a default tactic tries every goal; one is answered by hand
pub ruleset default_tactic = (auto, append-nil, append_assoc)

pub find-returns-clause-miss {𝓁} : find-returns-clause-miss-goal {𝓁}
find-returns-clause-miss known _ i found = grind (elements, known.loop-i.invariant i)
```

The `ensures` clauses are not Rattle: they are AnTT propositions over mathematical values (`items.now` is a list of naturals), and they never run. The compiler turned the body into named goals (`loop-i`, `returns-clause-miss`, an in-bounds goal for `items[i]`, an overflow goal for `i += 1`), discharged everything about memory and ownership itself, and asked the author for a record of answers. The resulting binary has no bounds check and no overflow check, and its verdict holds of the x86-64 bytes that the proved backend wrote, not only of the source.

## What makes it different

### A contract is a proposition in another language, and it never runs

The text between a clause's braces is AnTT. It sees mathematical values: a `u8` is a natural number `ℕ`, a `Vec<T>` is a `List T`, a `&mut` has an `.old` and a `.new`.

**(real)** `rattle/docs/GUIDE.md`, and `tests/programs/separate/a/specs/Lib.antt`

```rattle
#[total]
pub fn max(x: u8, y: u8) -> u8
    ensures { result ≡ specs.larger x y }
{
    if x < y { y } else { x }
}

pub fn push(&mut self, value: T)
    ensures { self.new ≡ self.old ++ [ value ] }   // .new: the value when the borrow ends
```

```antt
abbrev pub larger : ℕ → ℕ → ℕ
larger x y = cond (ltb x y) y x
```

A clause can't call a Rattle function, so the vocabulary lives in the crate's `specs/` folder, written in AnTT and read by a human reviewer.

### Every partial operator is a proof obligation, not a run-time check

**(real)** `rattle/docs/GUIDE.md`, "Operators need proofs"

| You write | You prove |
| --- | --- |
| `a + b`, `a - b`, `a * b`, `-a` | It doesn't overflow |
| `a / b`, `a % b` | `b` isn't zero and the quotient doesn't overflow |
| `a << n`, `a >> n` | `n` is in range |
| `a[i]`, `&a[i..j]` | In bounds (and on character boundaries for text) |
| `n as u8` | The number fits |
| `f32`/`f64` arithmetic | The result isn't NaN |

**(real)** `tests/programs/allowing/reading/src/main.rt`

```rattle
pub fn double(items: &mut Vec<u8>) {
    for item in items.as_mut_slice() {
        *item = item.wrapping_mul(2);   // wraps on purpose: no goal
    }
}
```

With `*item * 2` instead, the build leaves a goal that each element is below 128, which a caller can only meet through a `requires` ([memory](memory.md#1-in-place-map)). In the `#![dialect(Rust)]` dialect, or a `.rs` file, the same operators panic instead, so unmodified Rust is proved memory-safe with no contracts at all.

### A proof is a record that the compiler asks you to fill in

The compiler generates one record type per function, with a field per goal, named after the code's shape. `known` holds the facts at that point: callees' `ensures`, which way each branch went, and `prove!` hints.

**(real)** `tests/programs/separate/a/proofs/Lib.antt`

```antt
from RattleGenerated.Prelude use ThisTarget
mod proofs ⦃this_target : ThisTarget⦄ where

use Rattle.a.crate.needs as needs
from std.Logic use inl, inr

pub max {𝓁} : needs.max-needs {𝓁}
max = record { returns = λ known. elim known.if-x-y.branch [ inl way ↦ grind_qf | inr way ↦ grind_qf ] }
```

The goal names come from the build's output: `if-x-y` is the `if x < y`, and a constant appears by its value, so changing `LIMIT` from 100 to 120 renames `if-y-gt100`. The skill's first rule is "Never guess a name: copy it."

### Types are linear unless they implement `Drop`

A value must be used up exactly once. `#[derive(Drop)]` gives Rust's affine behaviour, and `Copy` makes a type duplicable.

**(real)** `compiler/borrowck/tests/moves.rt` and its expected output

```rattle
fn bad_linear_lost_on_one_path(c: bool, it: Linear) -> Option<Linear> { if c { Some(it) } else { None } }
```

```
error: a value that can't be dropped is lost here; pass it on, or give its type `Drop` by a derive or a bound
  --> moves.rt:25:71
```

Generic code that discards a `T` needs `T: Drop`, a discardable closure is `impl Fn(u8) + Drop`, and a `for` loop drops its iterator, so linear items are taken with `while let` ([memory](memory.md#6-linearity-affinity-uniqueness-in-the-types)).

### The borrow checker is untrusted; raw pointers are proved in separation logic

The Polonius-style borrow checker only proposes a typing derivation. A checker written and proved in AnTT re-runs it, so a borrow-checker bug costs a missing proof, never a false theorem. Unsafe code states what memory it owns with starred clauses, and is proved by hand.

**(real)** `library/core/src/alloc/allocator.rt`, abridged

```rattle
pub unsafe trait Allocator<level l> logic l {
    ghost heap: { specs.Model → specs.allocator.HeapModel };

    unsafe fn deallocate(&self, p: *mut u8, size: usize, align: usize)
        requires* { specs.allocator.lent_bytes (heap self-model) p size }
        requires* { specs.allocator.may_free Extra (heap self-model) p size align };
}
```

`allocate` hands out the bytes and one `may_free` token, and `deallocate` takes both back, so use-after-free and double free are ruled out once, for every allocator ([memory](memory.md#12-escape-hatches)).

### Termination, panics and effects are marks over one predicate on a run

`#[total]`, `#[never_panics]`, `panics_only_if`, `total_if`, `#[unconfined]` and effect limits all desugar to one `spec`: an *allows* predicate on operations plus a pre- and postcondition.

**(real)** `compiler/proving/statements/README.md`

```rattle
fn divide(x: u8, y: u8) -> u8
    spec {
        λ run. total (λ _ _ _. no_effects) (λ _ _ y. 0 < y) run (λ _ x y result. result ≡ x / y)
            × partial (λ _ _ _. any_effects) (λ _ _ _. ⊤) run (λ _ _ y _. 0 < y)
    }

fn len(&self) -> usize
    ensures { result ≡ length self.now }
    spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }
```

The first reads "if `0 < y` it ends with no effects and returns `x / y`; on any call, if it returns, `0 < y`." There are no effect handlers and no effect rows; the README lists unifying these marks into an effect system as its first open question ([effects](effects.md#1-no-effect-system-five-marks-over-one-spec)).

### IO is a log of system calls, and `always io` holds after every one

**(real)** `tests/programs/cat/src/main.rt`, one function

```rattle
fn write_all(mut bytes: &[u8]) -> Result<(), Errno>
    requires io { specs.Behind io.old bytes.now × (length bytes.now ≤ 4096) }
    always io { specs.Own specs.Copying io.log }
    ensures io { elim result [ Ok _ ↦ specs.Behind io.new [] | Err _ ↦ specs.HasFailed io.new ] }
{
    while bytes.len() > 0 {
        let written = io::write(OUTPUT, bytes)?;
        bytes = bytes.split_at(written).1;
    }
    Ok(())
}
```

The logic knows no system call by name. `always io` is a safety property checked after each call, so it holds even when the input never ends. The reference says "the syntax in this section is still changing".

### The proof reaches the bytes, including inline assembly

The function that writes the executable carries the end-to-end theorem as its own contract, and an `asm fn` is proved against the contract of a reference body.

**(real)** `rattle/logic/assembly/README.md`

```rattle
#[total]
asm fn add_scaled(to: &mut [u32], from: &[u32], scale: u32)
    requires { length to.old ≡ length from.now }
    ensures { specs.IsScaledSum to.old from.now scale to.new }
    for "x86-64-v3" { specs.in_avx2 }     // the machine code, an AnTT term
{
    // The reference, in Rattle.
}
```

What is proved is MIR → bytes, over a formal x86 + Linux model whose match with real chips is tested, not proved. Source → MIR (the front end) is trusted, and has a list of known bugs ([runtime](runtime.md#4-checked-down-to-x86-what-exactly-is-proved)).

### AnTT: a cubical proof assistant built to be predictable for agents

Contracts, specs and proofs are written in AnTT: Agda-like syntax, Unicode-only tokens, tactics that are terms rather than scripts, and definitions that are sealed unless a proof says `unfolding`.

**(real)** `skills/antt/SKILL.md` and `antt/README.md`

```antt
mirror-mirror {ℓ} : {A : Type ℓ} (t : Tree A) → mirror (mirror t) ≡ t
unfolding mirror
mirror-mirror leaf = refl
mirror-mirror (node l x r) = rw (mirror-mirror l, mirror-mirror r) refl

data Bag : Type 0 where              -- a higher inductive type: lists up to swapping
  [] : Bag
  ◌∷◌ : ℕ → Bag → Bag
  swap : (x y : ℕ) (xs : Bag) → x ∷ y ∷ xs ≡ y ∷ x ∷ xs
```

The elaborator solves a blank only when one answer is forced, produces the same report bytes at any thread count, and has no macros, reflection or `deriving`. It checked a translation of nearly all of Lean's Mathlib (about 230,000 theorems) ([verification](verification.md#4-antt-the-proof-assistant)).

### What surprises newcomers: the contract language has its own traps

**(real)** `rattle/docs/THREAT_MODEL_DETAILS.md`, "Contracts that mislead"

```rattle
// Looks like "result is Some(LIMIT)". Actually binds a fresh variable LIMIT: matches any Some.
ensures { elim result [ Some LIMIT ↦ ⊤ | None ↦ ⊥ ] }
// Correct:
ensures { result ≡ Some types.LIMIT }
```

These are accepted with no warning. Others: `-` on `ℕ` stops at 0, `n / 0` is 0, `--` starts an AnTT comment, and an impossible `requires` proves anything. The skill's advice is to "break the body on purpose and check that the build refuses it."

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Memory safety for safe code with no annotations (Rust dialect) | The compiler generates every ownership proof and AnTT checks it | Each overflow and bad index panics; the proof says only "safe" |
| No bounds or overflow checks in fast code | Each operator is a goal you prove instead | Writing loop invariants and answering goals |
| Functional correctness, stated in a reviewable `specs/` | Contracts are full dependent-type-theory propositions | Learning AnTT; "twin" copies of code in specs |
| Claims that hold of the executable | The backend is proved MIR → x86 bytes | One target (x86-64 Linux); a trusted front end |
| A small trusted base for a ~1M-line compiler | Borrow checker, proof generator, register allocation and optimizers are untrusted searches whose answers are checked | A 17k-line kernel and a large cache are still trusted |
| Proofs that an agent can write | Goals as records, a default tactic, stable error codes, forced-only inference | Generated goal names change when the code changes |
| Demos that rival C libraries on large inputs (zlib decoding ~1.5× libdeflate on whole files) | O3 backend, inline `asm fn` that is proved too | 0.13–0.36× libdeflate on fresh 4 KiB inputs; 4–6 hour bootstrap; benchmarks marked "preliminary" |

## Where it falls short

- The front end (parsing, macros, type checking, lowering to MIR) is trusted, with known silent miscompilations → [verification](verification.md#8-the-trusted-computing-base)
- AnTT is months old; 31 false statements were accepted during red-teaming, 21 through the cache → [verification](verification.md#6-an-unusually-honest-soundness-record)
- Clauses that mislead are accepted with no warning → [verification](verification.md#contracts-can-mislead)
- Stack overflow can't be ruled out, and generic code can abort at run time with `type_overflow` "even in a verified program" → [memory](memory.md#13-what-can-still-go-wrong)
- Foreign functions' contracts are axioms, and no theorem covers such an executable → [runtime](runtime.md#the-theorem)
- About 200 safe-code forms get "no proof can be generated yet" → [verification](verification.md#2-proofs-and-goal-records)
- One userspace process on x86-64 Linux; no package registry; a Bazel monorepo is assumed → [tooling](tooling.md#1-crate-layout)
- Effects are five separate mechanisms with no handlers or polymorphism → [effects](effects.md#1-no-effect-system-five-marks-over-one-spec)

## Try reading this

The whole `cat` program, which copies its input to its output and proves, of its log of system calls, that the output is always a prefix of the input at most one buffer behind.

**(real)** `rattle/tests/programs/cat/src/main.rt` and `cat/specs/Lib.antt` (excerpt)

```rattle
//! Copies its input to its output. The input may never end.

#![never_panics]

use std::io::{self, Errno};

const INPUT: u32 = 0;
const OUTPUT: u32 = 1;

/// A write may take only some of the bytes.
fn write_all(mut bytes: &[u8]) -> Result<(), Errno>
    requires io { specs.Behind io.old bytes.now × (length bytes.now ≤ 4096) }
    always io { specs.Own specs.Copying io.log }
    ensures io { elim result [ Ok _ ↦ specs.Behind io.new [] | Err _ ↦ specs.HasFailed io.new ] }
{
    while bytes.len() > 0 {
        let written = io::write(OUTPUT, bytes)?;
        bytes = bytes.split_at(written).1;
    }
    Ok(())
}

fn copy() -> Result<(), Errno>
    requires io { specs.Behind io.old [] }
    always io { specs.Own specs.Copying io.log }
    ensures io { elim result [ Ok _ ↦ specs.IsDone io.new | Err _ ↦ specs.HasFailed io.new ] }
{
    let mut buffer = [0; 4096];
    loop {
        let count = io::read(INPUT, &mut buffer)?;
        if count == 0 {
            return Ok(());
        }
        write_all(buffer.split_at(count).0)?;
    }
}

#[never_panics]
fn main() -> u8
    always io { specs.Own specs.Copying io.log }
    ensures io { specs.Exits result (specs.all_calls io.log) }
{
    match copy() {
        Ok(()) => 0,
        Err(_) => 1,
    }
}
```

```antt
-- specs/Lib.antt: the output is a prefix of the input, at most one buffer behind
abbrev pub Lags : List Exchange → (waiting : List ℕ) → Type 0
Lags calls waiting =
    (all is_copying calls ≡ true) × (bytes_out 1 calls ++ waiting ≡ bytes_in 0 calls)

abbrev pub Copying : List Exchange → Type 0
Copying calls = (waiting : List ℕ) × Lags calls waiting × (length waiting ≤ 4096)
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Rattle's surface and of AnTT's proof language, with code |
| [assessment](assessment.md) | The research assessment: status, core ideas, limitations, external coverage, comparison with Lean, Bend, F* and Dafny, what to take and leave, sources |
| [type-system](type-system.md) | Rust syntax with four sharp differences, linearity, operators as obligations, invariants and models, twins, ghost code, where the dependent types are |
| [metaprogramming](metaprogramming.md) | `macro_rules!` that write contracts, proof-carrying derives, generics compiled once, types and MIR mirrored into AnTT, AnTT's lack of macros, `reify` |
| [effects](effects.md) | The five surface marks over one `spec`, IO as logs of system calls, effect limits, deadlock freedom, async and cancellation |
| [runtime](runtime.md) | The pipeline from source to bytes, the proved backend, what "checked down to x86" means, the x86/Linux model, performance |
| [memory](memory.md) | Ownership, linear/`Drop`/`Copy`, the untrusted borrow checker, `&mut` final values, `Rc`/`Arc`, the proved allocator, what can still go wrong |
| [verification](verification.md) | Contracts, goal records, loop invariants, separation logic by hand, AnTT's design, kernel and soundness record, the trusted base |
| [tooling](tooling.md) | Crate layout, Bazel and the CLI, incremental queries and early cutoff, build times, the AI workflow and its Agent Skills |
