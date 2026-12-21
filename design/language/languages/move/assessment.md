# Move: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

Move is a small, statically typed, bytecode-compiled language for programs that hold assets in shared, durable storage. Its central idea is that a programmer-defined type can be **linear**: a value that the type system forbids copying or silently discarding, so it can only be moved between storage locations until the module that defined the type destroys it. Four **abilities** (`copy`, `drop`, `store`, `key`) switch those restrictions off one by one. The rules are enforced by a **bytecode verifier** that runs on the chain before code is published, so safety does not depend on the source compiler. Move ships with the **Move Prover**, an SMT-based verifier with its own specification language, used on production code in CI. Two living dialects descend from the original Diem/Libra Move: **Aptos Move** (global storage keyed by address and type, function values since Move 2.2) and **Sui Move** (an object model, no runtime function values). Back to [README](../../README.md).

Snippets are labelled **(real)** (copied or lightly abridged from the cited source; trailing `//` comments are sometimes ours, the code is not) or **(sketch)** (written for this page, never compiled). Nothing was compiled or run.

| | |
| --- | --- |
| What | Statically typed, imperative, value-oriented language with linear resource types, compiled to a typed stack bytecode executed by the Move VM |
| Versions read (2026-12-20) | Aptos: Move language 2.4 (CLI default 2.3), Aptos CLI v9.7.0 (2026-12-17), node v1.50.2. Sui: Move 2024 edition, Sui v1.86.1 (protocol 147, 2026-12-16) |
| Who makes it | Created at Facebook/Novi for Diem (Libra), 2018–2019 (Sam Blackshear et al.). Now maintained in two forks: Aptos Labs (`aptos-core/third_party/move`) and Mysten Labs (`sui/external-crates/move`). The original `move-language/move` repository has been inactive since May 2024 |
| Verification | Move Prover (Aptos; Boogie → Z3/cvc5, plus an experimental Lean backend "Verex"); Sui Prover (Asymptotic; Boogie/Z3 plus a Lean backend); Certora's Sui Prover |
| License | Sui (including its Move fork): Apache-2.0. `aptos-core` (including its Move fork and the prover): the "Innovation-Enabling Source Code License" of the Aptos Foundation, not an OSI license; the archived `move-language/move`: Apache-2.0. The license terms were not analysed |
| Deployed | Aptos and Sui mainnets, plus smaller chains (Starcoin, IOTA's Move-based stack, others not checked) |

## Status as of 2026-12-20

Both dialects ship monthly or faster and evolve in different directions.

| Area | Aptos Move | Sui Move |
| --- | --- | --- |
| Language version | 2.0 (2024: enums, receiver syntax, index notation, package visibility) → 2.1 (compound assignment, loop labels) → 2.2 (function values, optional `acquires`, comparison on all types) → 2.3 (signed `i8`…`i256`, builtin constants) → 2.4 (abort messages, struct/enum visibility modifiers, richer `match`, compositional specs, proofs and lemmas) | "Move 2024" edition: `public struct`, `let mut`, method syntax, `use fun`, enums and `match`, `macro fun`, `#[mode(...)]`. No signed integers, no runtime function values |
| Storage model | Global storage `(address, type) → value`, plus Aptos "objects" built on it | Objects with a `UID`, owned by an address, another object, shared, frozen, or "party" |
| Dynamic dispatch | Yes, function values with a runtime reentrancy lock (AIP-112) and `std::reflect::resolve` (AIP-133, merged Nov 2025) | No; "Move has no function values at runtime" ([Sui Move book, macros](https://move-book.com/move-basics/macros)) |
| Prover | Move Prover in the Aptos CLI (`aptos move prove`); 2026 additions: behavioral predicates, state labels, proof blocks, lemmas, WP-based spec inference, prophecy-based reference encoding, MCP service and Claude plugin | Sui Prover (Asymptotic, specs as `#[mode(spec)]` functions), Certora Sui Prover |
| VM work | "MonoMove", a VM replacement announced 2026-10-06, "currently in production qualification" (vendor statement, relayed by press) | VM rewritten around a "jit" translation layer in `move-vm-runtime` |

## History

```mermaid
timeline
  2019 : Libra whitepaper and "Move - A Language With Programmable Resources"
  2020 : "Resources - A Safe Language Abstraction for Money" (resource-safety theorem)
       : Move Prover first version (CAV 2020)
  2022 : Diem shut down, Aptos and Sui launch on Move forks
       : TACAS 2022 prover paper, "The Move Borrow Checker"
  2024 : Aptos Move 2.0 (compiler v2), Sui Move 2024 edition
  2025 : Aptos 2.2 function values (AIP-112), Sui Prover released (Apr)
       : Cetus exploit on Sui (May, about $223M)
  2026 : Aptos 2.3 signed integers, 2.4 compositional specs and proofs
       : Prover papers on higher-order functions and agentic spec inference
       : MonoMove announced, Lean-backed verifiers on both chains
```

The Diem team set four goals in 2019: "first-class assets, flexibility, safety, and verifiability" ([2019 paper](#sources), §3). Verifiability was to come from three restrictions: "No dynamic dispatch", "Limited mutability" (references are temporary; storage is a tree), and "Modularity". Aptos gave up the first in 2025; Sui kept it.

## One representative program

**(real, Aptos Move Book, "Global Storage", abridged)** A counter stored under each account. `has key` lets the type live at the top level of global storage; only this module may `move_to`, `borrow_global` or `move_from` it.

```move
module 0x42::counter {
  use std::signer;

  struct Counter has key { i: u64 }

  public fun publish(account: &signer, i: u64) {
    move_to(account, Counter { i })          // only `account`'s signer can publish here
  }

  public fun increment(addr: address) acquires Counter {
    let c_ref = &mut borrow_global_mut<Counter>(addr).i;
    *c_ref = *c_ref + 1                      // aborts on overflow
  }

  public fun delete(account: &signer): u64 acquires Counter {
    let c = move_from<Counter>(signer::address_of(account));
    let Counter { i } = c;                   // "unpack": only possible in this module
    i
  }
}
```

**(real, Aptos Move Book, "Move Prover User Guide")** The same idea with a specification; the prover reports the overflow it finds.

```move
module 0x42::counter {
    struct Counter has key { value: u8 }

    public fun increment(a: address) acquires Counter {
        Counter[a].value = Counter[a].value + 1;
    }

    spec increment {
        aborts_if !exists<Counter>(a);
        ensures global<Counter>(a).value == old(global<Counter>(a)).value + 1;
    }
}
```

```
error: abort not covered by any of the `aborts_if` clauses
   ┌── tutorial.move:6:3 ───
 7 │       Counter[a].value = Counter[a].value + 1;
   │                                            - abort happened here
   =     at tutorial.move:7:15: increment
   =         a = 0x5,
   =     at tutorial.move:7:36: increment (ABORTED)
```

## Core ideas

### A type with no abilities is linear

A struct declares which of `copy`, `drop`, `store`, `key` it has. With none, a value must be used exactly once: passed on by value, stored, or unpacked by its own module. See [type-system.md](type-system.md#abilities-the-substructural-core).

```move
// (real, Sui Move Book, "Hot Potato")
public struct Request {}                         // no abilities: a "hot potato"
public fun new_request(): Request { Request {} }
public fun confirm_request(request: Request) {
    let Request {} = request;                    // the only way to get rid of it
}
```

### The module is the authority over its types

Packing, unpacking, field access and (on Aptos) global storage operations on `T` are legal only inside the module that declares `T`. "It is the module author's job to define and correctly implement safety invariants for the types inside her module. Once she has done so, encapsulation and resource safety will ensure that her local invariants are also global invariants" ([Resources paper](#sources), §3.2). Aptos Move 2.4 relaxes this with `public struct` (see [type-system.md](type-system.md#move-24-visibility-modifiers-weaken-the-guarantee)).

### The verifier, not the compiler, is the safety boundary

"The bytecode is checked on-chain for resource, type, and memory safety by a bytecode verifier and then executed directly by a bytecode interpreter. This choice allows Move to provide safety guarantees typically associated with a source language, but without adding the source compiler to the trusted computing base" ([2019 paper](#sources), §3.3). See [verification.md](verification.md#the-bytecode-verifier-as-a-second-line).

### Values are trees; references are temporary paths

References cannot be stored in structs or in global storage, and a function cannot return a reference into global storage. Every value is therefore a tree, and a reference is "a rooted path of fields" ([Borrow Checker paper](#sources)). This is what lets the prover replace references by values (see [verification.md](verification.md#why-ownership-makes-the-verification-conditions-simpler)).

### Specifications live next to code

`spec` blocks with `requires`/`ensures`/`aborts_if`/`modifies`, struct and global invariants, schemas and ghost variables are part of the source language and checked by an SMT pipeline "with response times comparable to type checkers and linters" ([2026 higher-order paper](#sources)).

## Positioning against other languages in the set

| | Move | Rust ([rust](../rust/overview.md)) | Rattle ([rattle](../rattle/overview.md)) | Dafny ([dafny](../dafny/overview.md)) |
| --- | --- | --- | --- | --- |
| Substructural rule | Per type, by abilities; default (no abilities) is linear | Affine moves; `Copy` opt-in; `Drop` always allowed | Linear by default | None (GC'd, aliasing heap) |
| References | Second-class: not storable, not returnable from storage | First-class, lifetimes | Rust-like | Heap pointers, frames by `modifies`/`reads` |
| Safety boundary | On-chain bytecode verifier | Source compiler | Untrusted compiler, re-checked by a proved checker | Compiler + Boogie |
| Specs | Separate MSL blocks, SMT via Boogie | External tools (Verus, Creusot, Prusti, Aeneas) | Contracts proved to x86 | Built-in, SMT via Boogie |
| Heap | None in the language | Yes | Yes | Yes |
| Effects | Abort only; transaction is the unit | Panics, `Result` | Contracts | `modifies`, ghost state |

Compared with Wing ([phases](../wing/phases.md)): Move has no phases. Its "deploy" step is publishing a package, after which the code is immutable or upgradeable under compatibility rules; data lives in storage and code is identified by address. Compared with TypeScript + effect ([overview](../typescript-effect/overview.md)): Move's `aborts_if` is a crude error row (aborts plus codes), and capabilities are values rather than services in a context.

## Options a new language could take

| Option | Gain | Cost |
| --- | --- | --- |
| Per-type abilities (`copy`/`drop`/`store`/`key`) instead of per-binder quantities | One declaration on the type decides linearity, storability and durability; generic code is checked by constraints (`T: drop`) | Linearity is not polymorphic over binders; a type that is sometimes linear needs two types |
| Linearity enforced on the shipped artefact (bytecode verifier) | Safety independent of the compiler and of who wrote the bytecode; useful when code crosses a trust boundary (deploy-time artefacts, closures shipped to runtimes) | A second checker to maintain; verifier bugs are critical (Zellic 2023, see [verification.md](verification.md#what-verification-did-and-did-not-catch)) |
| References that cannot be stored or escape to storage | Values stay trees; serialization is total; provers can eliminate references | No borrowed views inside data structures; parent pointers need ids |
| Module-private construction and destruction | Invariants local to a module become global; capabilities and witnesses fall out for free | Abstraction is per module, not per value; Move 2.4 had to add visibility modifiers for ergonomics |
| Must-use obligations as values ("hot potato") | Protocols that must complete (repay a loan, return a borrowed item, commit an upgrade) are checked statically | Obligations are visible only as "this type has no `drop`"; error messages talk about abilities, not protocols |
| A spec language with `aborts_if` as a biconditional | Errors are specified exactly, not just "may fail" | Abort conditions are tedious to write; the frameworks use `pragma aborts_if_is_partial` widely |
| Prover in the CLI and CI from day one | Specifications are kept up to date with code | SMT instability needs engineering (monomorphization, triggers, timeouts, seeds) |

## What Move leaves out (and the trade-offs)

| Absent | Why it matters for a new language |
| --- | --- |
| A heap, pointers, cycles | Simplifies memory and proofs completely; graphs need ids or tables |
| Dependent or refinement types | Invariants are spec-level only; the type checker knows nothing about values |
| Effect system | `acquires` (Aptos) is the only effect-like annotation, and it is now optional |
| Traits/type classes | Generics constrained only by abilities; no ad-hoc polymorphism (Sui's `macro fun` and Aptos `inline` fill some gaps) |
| Signed integers (Sui), floats (both) | Fixed-point libraries; the Aftermath exploit came from a signed value stored in an unsigned type |
| Concurrency inside a transaction | Parallelism is entirely the runtime's job |
| Closures (Sui), closure serialization (Aptos: by name + captured values) | See [runtime.md](runtime.md#serialization-of-values-and-closures) |

## Questions it raises

1. Should linearity live on the type (Move abilities) or on the binder (Idris 2 quantities, Bend 2 marks)? Move's choice makes `Coin` always linear and `u64` never; a type that is linear in some contexts cannot be expressed.
2. If closures ship from deploy time to run time, should the shipped artefact be re-verified at the receiving end (Move's model) rather than trusted because a compiler produced it?
3. Move proves invariants per module because only the module can touch its types. Can a language with type-level IAM inference reuse "the module is the only authority over its type" as the boundary for least privilege?
4. Is "references are second class" acceptable for infrastructure code, given that it makes values serializable by construction and proofs reference-free?
5. Move's `aborts_if` is exact. Should an effect row for errors be exact by default (an error not listed is a verification failure), with a partial mode as an explicit opt-out?
6. Aptos added dynamic dispatch and had to add a runtime reentrancy lock, `#[persistent]` functions, behavioral predicates and state labels in the spec language. What is the minimum a verified language needs before it allows stored closures?

## Pages

- [assessment.md](assessment.md): this page
- [overview.md](overview.md): the code-first tour
- [syntax.md](syntax.md): the syntax reference
- [type-system.md](type-system.md): values, integers, structs and enums, abilities as the substructural core, references and their rules, modules as authority, generics and phantom types, capabilities, witnesses and hot potatoes, function values, soundness holes
- [storage.md](storage.md): extra page. Aptos global storage vs Sui objects, ownership states, dynamic fields, upgrades and compatibility of durable types, versioned state
- [metaprogramming.md](metaprogramming.md): Sui `macro fun`, Aptos `inline`, attributes and modes, type reflection, `std::reflect`, on-chain bytecode, scorecard
- [effects.md](effects.md): aborts and codes, transactions, gas, determinism, parallel execution, reentrancy, events, randomness
- [runtime.md](runtime.md): compiler, bytecode, verifier, VM, gas metering, BCS, closure serialization, MonoMove, performance claims
- [verification.md](verification.md): the specification language, the prover pipeline, why linearity simplifies verification conditions, proofs and lemmas, higher-order specs, spec inference with agents, Sui and Certora provers, Lean backends, the verifier as TCB, what audits and incidents show
- [tooling.md](tooling.md): CLIs, packages, publishing and upgrade policies, tests, formatter, LSP, linter, AI workflow, stability policy
- [memory.md](memory.md): no heap, values as trees in frames and storage, who destroys a value, references as paths, closures, Rosetta tasks

## Sources

All fetched or cloned 2026-12-20.

Language references:
- The Move on Aptos Book, all chapters read in full (introduction, modules-and-packages, primitive-types, vector, references, tuples, structs-and-enums, generics-and-abilities, global-storage, equality-and-comparison, constants, functions, variables, abort-and-assert, conditionals-and-loops, unit-testing, cli, cli-develop, cli-deploy, cli-run, spec-lang, spec-compositional, spec-proofs, prover-guide, coding-conventions, move-versions): https://aptos-labs.github.io/move-book/ (source: `aptos-core/third_party/move/documentation/book/src/`)
- The Move Book (Sui) and The Move Reference (Sui), cloned from https://github.com/MystenLabs/move-book (last commit 2026-08-31): https://move-book.com/ and https://move-book.com/reference/
- Aptos developer docs (smart contracts, security guidelines, execution, gas, objects), cloned from https://github.com/aptos-labs/aptos-docs

Papers:
- Blackshear et al., "Move: A Language With Programmable Resources" (2019 whitepaper; design goals, no dynamic dispatch, verifier): https://diem-developers-components.netlify.app/papers/diem-move-a-language-with-programmable-resources/2020-05-26.pdf
- Blackshear, Dill, Qadeer, Barrett, Mitchell, Padon, Zohar, "Resources: A Safe Language Abstraction for Money" (resource-safety theorem): https://arxiv.org/abs/2004.05106
- Blackshear, Mitchell, Nowacki, Qadeer, "The Move Borrow Checker" (2022): https://arxiv.org/abs/2205.05181
- Dill, Grieskamp, Park, Qadeer, Xu, Zhong, "Fast and Reliable Formal Verification of Smart Contracts with the Move Prover" (TACAS 2022; LaTeX source in `aptos-core/third_party/move/move-prover/doc/paper21/`)
- Grieskamp et al., "Formal Verification of Imperative First-Class Functions in Move" (2026): https://arxiv.org/abs/2605.10007 (source in `doc/higher-order-paper-26/`)
- Grieskamp et al., "Combining Mechanical and Agentic Specification Inference for Move" (2026): https://arxiv.org/abs/2605.10005 (source in `doc/inference-paper-26/v2/`)
- Blackshear et al., "Sui Lutris: A Blockchain Combining Broadcast and Consensus": https://arxiv.org/abs/2310.18042
- Gelashvili et al., "Block-STM": https://arxiv.org/abs/2203.06871

Release status: `gh release list` for `aptos-labs/aptos-core` and `MystenLabs/sui` (dates above); Aptos `move-versions.md`; Sui release notes v1.85.2–v1.86.1.

Status reporting (secondary, vendor claims relayed by press): MonoMove announcement coverage, e.g. https://www.cryptotimes.io/2026/10/06/aptos-introduces-monomove-with-up-to-55x-faster-smart-contract-execution/

Not read: the original Move Prover CAV 2020 paper and the "Sui Move: Modularity and Object Composability" text (not located as a primary source; the Sui book's object chapters and Sui Lutris were used instead). Nothing was compiled or run.
