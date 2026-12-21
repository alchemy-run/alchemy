# Blood: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

> **Status on 2026-12-20: there is no official release, no public compiler source and no language reference, but a working compiler and the full standard library source are public.** The `anomalyco/crypt` repository has a public GitHub release, `toolchain-3e3a92ed-6ad85ad3a` ("Blood toolchain 3e3a92ed-6ad85ad3a (macOS arm64)", 2026-12-20). It ships a prebuilt `blood` 0.0.4 compiler and the sealed standard-library store, which holds the source text of every std definition (8,874 definitions in 184 files, ~96k lines). The compiler binary embeds the `blood guide` text and its full diagnostic catalogue, the closest thing to documentation. On top of that, eight `anomalyco` repos hold 1,439 `.blood` files (~659k lines), with style guides that state rules outright. The `anomalyco/blood` repo itself still holds only a README; its compiler (`blood-private`) stays private, and the site's `/docs` still 404s.
>
> These pages are built from that material. We read and censused it; we never ran the compiler or any downloaded binary.

*An unrelated open-source language by another author is also called "Blood".*
*It is out of scope here; search results that mix the two should be read with care.*

| | |
| --- | --- |
| What | "A safe systems programming language with zero `unsafe`, typed effects, value semantics, and a self-hosting compiler" (site) |
| Who | Kit Langton at Anomaly (anomalyco, the OpenCode company). MIT |
| Site | https://blood-lang.org |
| Announced | On X, 2026-11-07 |
| Inspirations (his list) | "Unison, Haskell, Scala, Rust, Zig, TypeScript, Koka, Elm, Swift and Lean" |
| Version | Compiler 0.0.4 (`#3e3a92ed`); app repos pin later private revisions |
| Compiler | Self-hosted: 10,175 compiler functions in the binary carry Blood definition names (`blood.check.*`, `blood.own.*`, `blood.prove.*`, `compiler.*`), Verified |
| Related | [design](../../design.md), [concepts](../../concepts.md), [unison](../unison/overview.md), [ship](../ship/overview.md), [zig](../zig/overview.md) |

Blood is a Rust-shaped, imperative systems language. Every capability a function uses (files, clock, tasks, a C library) is a **service** named in its `needs` row, and every error type in its `fails` row. A `provide { … } { … }` block supplies **layers** that implement services, so tests swap the machine for in-memory or crash-simulating layers. Values have one owner. Parameters are read borrows, `mut` and `move` are written at both ends of a call, `linear` types must be consumed, and there is no tracing GC ([memory](memory.md)). Integer **refined types** (`type Month = u8 where self >= 1 && self <= 12`) and `requires`/`ensures` contracts are checked by the compiler or become traps. Metaprogramming is **derivation**: a trait names a deriver, an ordinary Blood function that reads a reflected `std.meta.Schema` and returns generated code built with `quote`. Code is kept in a content-addressed **store** that the compiler syncs from the files on disk. The language is built agent-first; Kit: "I wouldn't expect a human to read or write much blood".

## Labels

Every claim and code block on these pages carries one:

| Label | Meaning |
| --- | --- |
| **Real** | Code or prose published by Anomaly: std source from the released store, app and toolchain-package source from `anomalyco` repos, the `blood guide` text, a compiler diagnostic, or the site's own code excerpts. Cited by repo/path or std module |
| **Verified** | Something we observed ourselves in an artifact: a string, symbol or count in a binary, a file layout, a census over the corpus |
| **Claimed** | A vendor statement we cannot check, including Kit's two November sketch images |
| **Inferred** | Our conclusion from the evidence, with a confidence (high, medium, low) |
| **Sketch** | Code we wrote. Not compiled |
| **Unknown** | No evidence either way |

Diagnostics are quoted from the binary's strings. A string can be split across fragments, so the exact rendering is unknown.

## At a glance

| Area | What we know | Label |
| --- | --- | --- |
| Syntax | Rust-like; `.` paths (`std.sys.Fs`), methods as `fn Type.name(...)`, `.Some(x)` variant shorthand, `@attr`, string interpolation `"$x ${e}"`, list comprehensions, `loop (state) { … continue(next) }` | Real |
| Types | structs, enums with record variants and field defaults, generics with trait bounds, traits and `impl`, `dyn Trait` (non-generic), tuples, fixed arrays, slices, `simd<T, N>` | Real |
| Refinements | `type T = u64 where <rule>` over unsigned integer bases; `T(x)` traps, `T.check(x)` returns `Option`; `requires`/`ensures` on functions | Real |
| Effects | `needs { Service }`, `fails { Error }`; `service`, `layer`, `bundle`, `extern service`; `provide { … } { … }`; package manifests grant capabilities to dependencies | Real |
| Handlers | Layers implement every op of a service and return; no `resume`, no continuations | Real + Verified absence |
| Concurrency | `scope { fork { … } }` lowered onto a `Tasks` service; linear `Task<T, E>`; `par_map`; `Channel`, `Mutex`, `Atomic`, `Shared`; `suspends` marks ops that may pause | Real |
| Ownership | read borrows, `mut`, `move`, `view T … from { p }`, `linear`, `?Discard`, structural `Copy`/`Portable`/`Shareable` | Real ([memory](memory.md)) |
| Escape hatch | "zero `unsafe`" holds for app code, but std has an `unsafe` capability: `pub service std.Unsafe {}`, which "`main` is never granted" and no package can be granted; 0 uses in app code | Real + Verified census |
| Metaprogramming | `@deriver(f, attrs:, uses:)` on a trait, `@derive(T)` on structs, enums, functions and services; `std.meta` reflection; `quote { … $x … }` | Real |
| Not shipped | the sketched `fn route(path: str) -> Type`, `partial(User)`, `regex("…")` type providers; no `comptime` or `macro` | Verified absence |
| Store | Content-addressed "K2" store of definitions with stable lineages across renames; files on disk stay the editing surface; signed bundles push and pull | Real diagnostics + Verified files |
| Targets | LLVM (via a dynamically loaded libLLVM 23) for macOS, Linux, Windows, iOS and other Apple platforms, wasm32; a direct x64/arm64 emitter for dev builds and test JIT; the BIR VM interpreter | Verified |
| Evidence | 1,439 public `.blood` files; five shipped tools; the compiler and std | Verified |

## Core ideas

### 1. Capabilities and errors are rows (Real)

Every service a function touches is listed in `needs`, every error in `fails`. → [effects](effects.md)

```blood
// Real: std/sys/host.blood (Blood 0.0.4 std-store)
pub fn std.sys.temp_dir() -> str needs { std.sys.Env } {
    std.sys.temp_dir_for(std.path.host_flavor())
}
```

### 2. FFI is an effect (Real)

A C symbol is an operation of an `extern service`. Calling it needs the service, and `shareable` declares the C functions thread-safe. → [effects](effects.md#ffi-is-an-effect-extern-service-real)

```blood
// Real: std/sys.blood
/// `shareable`: `usleep` is POSIX MT-Safe.
@target(os = "linux", os = "macos", os = "wasm")
pub shareable extern service std.sys.SleepSys {
    fn usleep(us: i32) -> i32 = "usleep";
}
```

### 3. Handlers are swapped by block (Real)

A layer implements a service; `provide` installs layers for a block. A program's root provides the machine (`std.sys.Host`), and a test provides fakes. → [effects](effects.md#swapping-handlers-provide-real)

```blood
// Real: the scaffold `blood new` writes (string in the compiler binary)
pub fn main() -> u8 {
    provide { std.sys.SystemStdio } {
        try {
            run()?
            0u8
        } catch {
            std.sys.IoError { .. } => 1u8
        }
```

### 4. `linear` must-consume, ownership marked at the call site (Real)

An unconsumed `linear` value is a compile error; `move` and `mut` appear in signatures and at calls. → [type-system](type-system.md#ownership-kinds-and-parameter-modes), [memory](memory.md)

```blood
// Real: std/tasks.blood
pub linear struct Task<T, E> { priv inner: TaskInner<T, E> }
pub fn Task.join<T, E>(move t: Task<T, E>) -> std.Result<T, E> needs { Tasks } { … }
```

### 5. Checks proved away, or kept as traps (Real)

Refined types and contracts are discharged by the compiler where guards prove them, and trap otherwise. → [type-system](type-system.md#refinements-and-check-elision)

```blood
// Real: std/text.blood, std/bytes_ops.blood
pub type std.text.Ascii = u8 where self < 128;
pub fn std.bytes.find(buf: [u8], from: u64, to: u64, needle: [u8]) -> u64
    requires from <= to && to <= buf.len ensures |r| r >= from && r <= to { … }
```

### 6. Derivers are ordinary Blood functions (Real)

A trait names the function that writes its impls. The function receives a reflected schema of the target and returns code built with `quote`. → [metaprogramming](metaprogramming.md)

```blood
// Real: std/num.blood
@deriver(std.meta.derive_eq)
@prelude
pub trait Eq {
    fn eq(a: Self, b: Self) -> bool;
}
```

### 7. Code in a definition-addressed store (Real + Claimed)

Files on disk are loaded into a content-addressed store keyed by definition. Each definition keeps a lineage across renames, and the compiler rechecks only what an edit reaches. → [tooling](tooling.md#the-definition-addressed-store)

```text
// Real: blood guide
Workflow (auto-syncs disk; --frozen skips):
  blood load .                  bind and check the whole checkout
  blood check [PATH|SYM...]     types+ownership (--fix, --verbose)
```

### 8. Structured concurrency as a capability (Real)

`scope { fork { … } }` joins every task before the scope exits; the compiler lowers it onto whichever `Tasks` layer is provided. → [effects](effects.md#concurrency-structured-tasks-real)

```blood
// Real: anomalyco/thermite blood/thermite/destroy.blood (abridged)
scope {
    let task = provide { thermite.WorkerEnv, thermite.WorkerProcess, rt.PsBackend } {
        fork { thermite_worker(input) }
    }
    let result = thermite_destroy_pool(n - 1, input, mut run, parallel, inline, uses, left)
    let _ = std.tasks.Task.join(move task)
    result
}
```

## Trade-offs, compactly

| Choice | Gains | Costs |
| --- | --- | --- |
| Capabilities as rows (`needs`) + FFI as services + package `caps` | Least authority down to the package graph, hermetic tests, every syscall visible in signatures | Long rows (thermite's `thermite_destroy_pool` names 13 services); no row variables over `needs`, so polymorphism comes from inlining closures into their callees |
| Layers instead of resumable handlers | Static, monomorphizable dispatch; layers are plain code | No user-level continuations, generators or async; pausing is a `suspends` op the runtime implements |
| Value semantics + `linear` | No GC, no lifetime variables, deterministic release | `move`/`mut` noise at every call; ~9,000 `.clone()`s in app code ([memory](memory.md#the-model-as-best-we-can-reconstruct-it)) |
| Refinements over unsigned integers, checked or trapped | Safe indexing and SIMD without `unsafe` | Only integer bases; a refined `str` is not supported yet |
| Derivers in Blood over `std.meta` | One metaprogramming mechanism, used for Eq/Hash/Json/CLI/HTTP routes/C and shader ABIs/statecharts | No type-level functions; a deriver writes impls and sibling definitions, never new syntax |
| Definition-addressed store | Rename-proof identity, per-definition caching, semantic merges in git | A second source of truth beside the files, kept in sync by the CLI |
| Agent-first development | Fast feature velocity; diagnostics written as instructions with fixes | App code reads like generated code; app repos use almost no traits (1 `impl` in 869 files) |

## Reception

The HN thread "Blood: A memory-safe systems language" (51 points, 41 comments) was mostly skeptical ("no compiler, no docs", "vaporware", "how does it manage memory then?"). Armin Ronacher's "A Language For Nobody" uses Blood as the example of a language "built by agents for agents" ("initially built in under 12 hours, now supposedly has 35k commits"). Kit cited 7,049 commits on 2026-11-08; his images show a private `blood` repo at 6,888 commits and "Blood 2: the Blood compiler, written in Blood" at 11,012 commits. The compiler binary confirms the self-hosting claim (Verified, table above). Independent benchmark checks are on [runtime](runtime.md#independent-checks).

## What we take

Detailed items on each page; headlines:

- `needs`/`fails` rows; FFI as `extern service`; layers and `provide` as block-form Layers; capabilities granted per dependency in the package manifest; `scope`/`fork` over a `Tasks` service with deterministic and simulated layers for tests; crash-cut sweeps through a simulated disk → [effects](effects.md#what-we-take)
- `linear` as a kind with `?Discard`; call-site `move`/`mut`; refined integer types with a checked constructor and a derived `check`; `requires`/`ensures` with an `ensures |r|` binder → [type-system](type-system.md#what-we-take)
- Derivers as ordinary functions over a reflected schema; field and parameter attributes typed by an attrs struct; derivation on functions and services, not only types; `quote` with `$x`/`..$xs` splices → [metaprogramming](metaprogramming.md#what-we-take)
- Lineage-preserving renames; a git merge driver over definitions; the diagnostic style of "what is wrong, then the fix" → [tooling](tooling.md#what-we-take)

## What we leave

- **"Humans won't read it" as a goal.** Our verifier, reviews and diff gates assume human-readable definitions.
- Rust surface syntax; imperative core; `[u8]`/`u64` as everyday types → [type-system](type-system.md#what-we-leave)
- Derivation as the only metaprogramming; the flat attribute namespace for built-ins → [metaprogramming](metaprogramming.md#what-we-leave)

## Questions for us

- Static layers vs dynamic handlers; capability grants per package; `suspends` without continuations → [effects](effects.md#questions-for-us)
- `linear` vs regions → [runtime](runtime.md#questions-for-us)
- Contracts and refinement types together → [type-system](type-system.md#questions-for-us)
- Files plus a store → [tooling](tooling.md#questions-for-us)
- Derivers vs type-level functions; derivation on functions → [metaprogramming](metaprogramming.md#questions-for-us)

**Revisit when the compiler source or a reference ships.** Read the grammar for the concurrent-arms construct (`all`/`race`), the `dyn` runtime, the totality check, how layer state is laid out, the store's hash function and row format, and the prover's fragment. Then re-grade every Inferred item on these pages.

## Pages

- [assessment.md](assessment.md) — this page; [overview.md](overview.md) — the code-first tour; [syntax.md](syntax.md) — the syntax reference
- [type-system.md](type-system.md) — syntax, keyword list, ADTs/`match`/`is`, methods and traits, `loop`/`continue`, generics, `linear`/`move`/`mut`/`view`/`?Discard`, refined types, `requires`/`ensures`, check elision, scorecard
- [metaprogramming.md](metaprogramming.md) — the November sketches and what shipped instead: `@deriver`/`@derive`, `std.meta` reflection, `quote`, attributes, derivation on functions and services, const evaluation, runtime reflection, scorecard
- [effects.md](effects.md) — `needs`/`fails`, `fail`/`try`/`catch`/`?`/`??`, services, layers, bundles, `extern service`, `provide`, package capabilities, dispatch, simulation and fault injection, `scope`/`fork`/`Task`/`par_map`/`suspends`
- [runtime.md](runtime.md) — memory model summary, backends (LLVM, direct emitter, BIR VM, wasm), targets, runtime facts, tools written in Blood, benchmarks
- [tooling.md](tooling.md) — the K2 store, lineages, the `blood` CLI, testing (property tests, seeds, simulation, `pkg/verify`), packages, git integration, diagnostics
- [memory.md](memory.md) — memory model: owners, read borrows and views, `mut`/`move`/`linear`, `Portable` data, arenas, closures, concurrency, rosetta tasks

## Sources

Everything was fetched or inspected on 2026-12-20. Nothing downloaded was executed.

**Released artifacts (static inspection only)**
- https://github.com/anomalyco/crypt/releases/tag/toolchain-3e3a92ed-6ad85ad3a, asset `crypt-toolchain-3e3a92ed-6ad85ad3a-macos-arm64.tar.gz`: `bin/blood` (40,235 strings read by category, including the `blood guide` text, the verb table and ~2,000 diagnostic sentences; 10,185 hashed compiler symbol names), `bin/std-store/k2-std/…/std.pack` (std source carved into 184 files), `std.paths`, `std.names`, `proofs/` (names only), `pkg/*`, `libs/ws`
- https://blood-lang.org/releases/bgrep/latest.json and `bgrep-0.1.7-macos-arm64.tar.gz`; https://blood-lang.org/wasm/blood_motion.wasm

**Repositories**
- `anomalyco/crypt`, `thermite`, `psychoscript`, `hex`, `thorn`, `bpack`, `casket`, `baku` (shallow clones; censused with grep, ~80 files read closely across all pages). Rule files: `thermite/blood/CONTRIBUTING.md`, `psychoscript/blood/ARCHITECTURE.md` ("Hard Blood Rules"), `pkg/ui/AGENTS.md`, `pkg/verify/README.md`
- https://github.com/anomalyco/blood: README, LICENSE, SECURITY.md, issue template; all 25 issues and comments (key: #6, #7, #8, #9, #10, #11, #12, #13, #15, #16, #18, #20, #25)
- https://github.com/anomalyco/homebrew-tap: formulas `blood-tools`, `bgrep`, `bfd`, `bdu`, `bjq`, `bawk`, `bcsv`, `bdiff`, `bsort`, `btoml`, `bpm`, `thorn`, `casket`
- `anomalyco/thorn-packages`: `blood/delegate.json`, `blood-bin/package.json` (pins to private compiler commits)

**blood-lang.org (earlier pass)**
- Every page in sitemap.xml, the JS bundles holding the tool excerpts (`BgrepPage`, `BfdPage`, `BduPage`, `BjqPage`, `BawkPage`, `*Spec-*.js`), the highlighter keyword table in `bgrepSpec-DRaMFDG-.js`, the home-page demos in `RedactedDossierPage-BgTNO65L.js`, `/changelog`, `/shims`, `llms.txt`, `llms-full.txt`. `/docs`, `/book`, `/reference`, `/learn`, `/blog` return 404

**Author posts (X API, earlier pass)**
- Kit Langton, all 53 posts matching "blood" from 2026-11-07 to 2026-12-19, including https://x.com/kitlangton/status/2119137520529375499 (announcement), …/2119140466725880248 (inspirations), …/2119531858673414192 (LLVM, 7,049 commits), …/2119596857022460041 (near-miss parser), …/2119521296698806406 (metaprogramming sketches `HWoNCTabAAANovm.jpg`, `HWoNCyjbwAAoKRd.jpg`), …/2119675225323540730 (Unison AST), …/2131309046917726209 (file-first / git mirror / store mode), …/2134433917596000467 ("all blood everything … wasm")

**Discussion and coverage**
- https://news.ycombinator.com/item?id=50883381, https://news.ycombinator.com/item?id=50853238, https://news.ycombinator.com/item?id=50926089
- Armin Ronacher, "A Language For Nobody": https://lucumr.pocoo.org/2026/12/13/a-language-for-nobody/
- https://news.sulat.com/2026/12/11/blood-language/
- YouTube metadata only: https://www.youtube.com/watch?v=1yjQ6zu91a0, https://www.youtube.com/watch?v=QOGvNOcbE5U
