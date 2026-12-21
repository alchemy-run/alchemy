# Nix: runtime

Nix is interpreted, never compiled, and its "output" is not a program but a build plan: derivations written to the store. There are now three evaluators. **C++ Nix** (the reference, 2.36.1 as of 2026-12-13) walks the syntax tree with environments and thunks, allocates values on a Boehm garbage-collected heap, and packs each value into 16 bytes. **Lix** is a community fork of C++ Nix that is moving parts to Rust and the daemon protocol to Cap'n Proto. **Snix** is a from-scratch Rust implementation with a bytecode VM and a content-addressed store using BLAKE3. Evaluation is call-by-need. Nothing a Nix program computes runs after evaluation except the builders and programs it describes, so "targets" means the platforms derivations are built for, chosen per derivation and handled by Nixpkgs' cross-compilation machinery. Values serialise to JSON; functions and closures do not. What *does* serialise and ship is the store closure of a build result. Performance is a constant concern: evaluating NixOS configurations or all of Nixpkgs is memory- and time-heavy, and recent releases quote 5–20% gains per change.

Back to [overview](overview.md).

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run).

## 1. Pipeline

```
.nix text ─parse→ AST (Expr nodes, bump-allocated) ─bind variables→ AST with resolved levels/displacements
           ─eval (tree-walking, lazy)→ Values (GC heap)
           ─derivation builtin→ .drv files in the store
           ─build (daemon, sandbox)→ store objects
```

There is no intermediate representation beyond the AST in C++ Nix. Nix 2.32 "Started moving AST allocations into a bump allocator". The evaluator is a set of `eval` methods on `Expr` subclasses (`src/libexpr/eval.cc`), with a hand-written `forceValue` hot path.

## 2. Evaluators

| | C++ Nix | Lix | Snix | Thesis-era Nix (2006) |
| --- | --- | --- | --- | --- |
| Language of implementation | C++ | C++ moving to Rust (zngur interop) | Rust | C++ over the ATerm library |
| Strategy | Tree-walking over AST + environments | Same lineage | Bytecode compiler + VM, frames as Rust async generators | Term rewriting with a global memo table |
| Laziness | Thunk per delayed expression, overwritten with its value | Same | Thunks; trampolined forcing | **Maximal laziness**: syntactically equal terms evaluated once |
| Memory | Boehm GC, conservative, non-moving; mimalloc for non-GC allocation | Boehm GC; mimalloc since 2.96 | Reference counting: `Thunk(Rc<RefCell<ThunkRepr>>)`, closures in `Rc`; no cycle collector found in the sources read | ATerm GC with maximal sharing |
| Compatibility target | Defines the language | C++ Nix, with deliberate divergences | "compatible with `nixpkgs`, on the foundation of Nix 2.3" | — |
| Status | 2.36.1, 2026-12-13 | 2.96 "Bingsu", 2026-10-13 | "not yet feature-complete" | Historical |

### Values: 16 bytes, tagged in the pointer bits

A `Value` is two machine words; the type tag lives in alignment bits of the payload. **(real, `src/libexpr/include/nix/expr/value.hh`, abridged)**

```cpp
enum InternalType {
    tUninitialized = 0,
    /* layout: Single/zero field payload */
    tInt = 1, tBool, tNull, tFloat, tFailed, tExternal, tPrimOp, tAttrs,
    /* layout: Pair of pointers payload */
    tListSmall, tString, tPath, tPrimOpApp, tApp, tThunk, tLambda,
    /* layout: Single untaggable field */
    tListN, tSymbol,
};
```

A thunk is the pair (environment pointer, expression pointer). Forcing it evaluates the expression and overwrites the 16 bytes with the result. While being forced, it holds a special `ExprBlackHole` expression; forcing a black hole is the `infinite recursion encountered` error. Nix 2.30 shrank `Value` from 24 to 16 bytes: "~20% percent reduction in maximum heap size and ~17% in total bytes".

### The thesis evaluator was different

The original evaluator rewrote terms and memoised every evaluation in a hash table keyed by maximally shared terms, which made it **maximally lazy** and detected some infinite loops that ordinary black-holing misses. **(real, thesis §4.4)**

> maximal laziness means that syntactically identical terms are evaluated at most once. This is not the case with mere laziness [...]

> The current evaluation cache never forgets the evaluation result of any term. This obviously does not scale very well.

It did not scale; modern Nix uses conventional thunks. The idea survives as the content-addressed store, which is a maximally shared, memoised cache of *builds*.

### Snix

Snix splits Nix into crates (`eval`, `glue`, `castore`, `store`, `build`, `nix-daemon`, `nar-bridge`). Its store (`castore`) is a Merkle DAG of directories and BLAKE3-addressed blobs in canonical protobuf, deliberately not Git's tree format ("very binary, error-prone and 'made-to-be-read-and-written-from-C'"). The November 2026 status update lists a rootless Bubblewrap build sandbox that has built "stdenv bootstrap, firefox, linux kernel", concurrent builds, structured attributes, and a new implementation-agnostic Nix language test suite run against "latest Nix, Nix 2.3 and Lix". The evaluator uses rnix-parser and does not implement its own parser. Snix was forked from Tvix in March 2025 (secondary sources disagree on how the two relate today).

## 3. Evaluation strategy

Call-by-need, with results shared in `let` bindings, attribute values and function parameters, but not across separate calls. **(real, "Evaluation")**

> the result of evaluation is preserved, in values, in `let` bindings, in function *parameters* [...] but with the notable exception of function *calls*. Results of function calls rely on being put into `let` bindings, etc to be reused.

Specific strictness rules matter in practice:

| Construct | Strictness |
| --- | --- |
| Lists | "lazy in values, and they are strict in length" |
| Set pattern `{ x, ... }:` | Strict in the argument to WHNF (to check its keys) |
| `a // b` | Strict in both sets, not their values |
| `==` on sets and lists | Evaluates until a difference is found |
| `builtins.seq`, `deepSeq` | Force to WHNF, or deeply |
| `foldl'` | Forces each intermediate accumulator, but not the initial one (Snix's list of surprises) |

`max-call-depth` (default 10000) turns deep recursion into `error: stack overflow; max-call-depth exceeded` instead of a crash.

## 4. Targets and cross-compilation

The language has no compilation targets. Each derivation names the `system` it must be built on; Nix schedules it on a matching machine or remote builder. Nixpkgs builds for other platforms by distinguishing three platforms per package. **(real, Nixpkgs manual, "Cross-compilation")**

> _build_ is the platform on which a package is being built, _host_ is the platform on which it will run. The third attribute, _target_, is relevant only for certain specific compilers and build tools.

Dependencies are classified by which of those platforms they run on, and `callPackage` arguments are "spliced" from six package sets so that `nativeBuildInputs` (tools run at build time) come from the build platform and `buildInputs` from the host platform. The manual is candid about it: splicing "is a bit slow for cross-compiling. We'd like to do something better, but haven't come up with anything yet." Guix exposes the same distinction syntactically with `#+` (native) vs `#$` splices in G-expressions ([metaprogramming](metaprogramming.md#guix-g-expressions-quoted-build-code)).

For the new language, this is the closest prior art for "one program, several targets": the same package expression yields a native build and a cross build, and the dependency kind (runs at build time vs ships in the output) decides which platform it comes from.

## 5. FFI and interop

| Mechanism | What it allows | Status |
| --- | --- | --- |
| `builtins.fromJSON`, `toJSON`, `fromTOML`, `toXML` | Data in and out | Stable |
| Plugins (`plugin-files`) | New builtins in C++; "External" values | Stable, rarely used |
| `builtins.importNative`, `builtins.exec` | Load a shared object / run a command during evaluation | Only with `allow-unsafe-native-code-during-evaluation` |
| C API (`libexpr-c`, `libstore-c`) | Embed the evaluator and store in other languages | Exists; changes noted each release (2.34 "Breaking: New value type `NIX_TYPE_FAILED`") |
| Daemon protocol | Other tools act as Nix clients; Snix "pretends to be `nix-daemon`" | Stable protocol; Lix moving to Cap'n Proto (`rpc-sockets`, "highly experimental") |
| Builders | Any executable, any language | The real interop: Nix calls Bash, Python, compilers |

devenv 2.0 (March 2026) was reported to use C FFI bindings to C++ Nix rather than Tvix (one secondary source, not verified).

## 6. Serialisation of values and closures

| Thing | Serialisable | How |
| --- | --- | --- |
| Data (sets, lists, numbers, strings) | Yes | `builtins.toJSON` (strings lose context unless discarded explicitly) |
| Paths | As store paths | Interpolation copies to store |
| Functions, closures | No | Opaque; `toJSON` fails on a lambda |
| Derivations | Yes | ATerm `.drv` text in the store, or the experimental JSON format |
| Store objects | Yes | NAR, deterministic; `.narinfo` metadata |
| A program and everything it needs | Yes | Its **closure**: `nix copy --to ssh://host /nix/store/…` |

The language cannot ship a function to another machine. The store ships *built* programs with all dependencies by hash, which is how NixOS, Colmena and deploy-rs deploy. In the new language's terms, Nix serialises the result of compiling a closure (an executable whose references are store paths), never the closure value itself. This differs from Unison, which ships closures by hash ([unison tooling](../unison/tooling.md#1-the-content-addressed-codebase)).

## 7. Caching

| Cache | Key | Value |
| --- | --- | --- |
| Store | Store path (hash of inputs or content) | The build output |
| Binary cache (substituter) | Store path hash | NAR + signed narinfo |
| Flake evaluation cache | Hash of the locked flake ("fingerprint") | Values of top-level attributes; "Intermediate results are not cached" |
| Tarball/Git cache | URL + revision | Unpacked trees in `~/.cache/nix` |
| Baked flakes (Determinate Nix, experimental) | The flake | `outputs.json` of precomputed store paths: `nix build` does "(almost) no evaluation at all" |

The flake evaluation cache is a SQLite database per fingerprint (`src/libexpr/eval-cache.cc`). There is no fine-grained incremental evaluation: changing one file in Nixpkgs re-evaluates from scratch, except for cached top-level attributes of an unchanged flake.

## Performance evidence

All numbers are as stated by the source; none were reproduced.

| Change | Claim | Source |
| --- | --- | --- |
| `Value` 24 → 16 bytes (2.30) | "~20% percent reduction in maximum heap size and ~17% in total bytes" | Nix 2.30 release notes |
| Parallel marking in Boehm GC (2.31) | `nix search nixpkgs` "from 24.3s to 18.9s"; a flake regression test "from 86.1s to 71.2s" (Ryzen 9 5900X) | Nix 2.31 release notes |
| `//` merge optimisation (2.32) | "~20% less memory allocated in total" for typical Nixpkgs evaluation | Nix 2.32 release notes |
| mimalloc (2.35; Lix 2.96) | "5–12% wall-clock improvement on evaluation workloads, ranging from `nix-instantiate hello` to `nix-env -qa` and full NixOS configurations" | Nix 2.35 release notes; Lix 2.96 says the same range |
| GC lock contention (Determinate) | "roughly 65% of all futex waits came from the garbage collector"; after the fix, with 24 threads, `nix search nixpkgs` "roughly 10% faster" | Determinate Nix 3.23.3 changelog |
| Daemon evaluation path (Determinate) | `nix flake show` of 3 NixOS configs "from 12.8 seconds to 8.5 seconds" | Same |
| NixOS laptop configuration, 2010 | Evaluation "imports 560 Nix expression files" and "takes 1.5 seconds of CPU time on an Intel Core 2 Duo 7700"; 1036 derivations, a 487-path closure of 1991 MiB | NixOS JFP 2010 §6.1 |
| Boehm initial heap | Set to 25% of RAM up to 384 MiB "so that in most cases we don't need to garbage collect at all. (Collection has a fairly significant overhead.)" | `eval-gc.cc` comment |

Apart from the 2010 figure, no absolute figures for the time or memory to evaluate a NixOS system were found in primary sources read for this page; the other numbers are relative. The sustained stream of 5–20% wins in 2025–2026 is itself evidence that evaluation cost is a first-order user problem.

## Memory

Values live on a conservative Boehm GC heap; the store is collected separately by reachability from roots. Both are covered in [memory](memory.md).

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| A language spec and an implementation-independent test suite | Multiple implementations without folklore (Snix's lesson) | Must be done early |
| Ship built closures by content hash, not source closures | No runtime evaluator on the target; reproducible deploys | Two artefacts (source and closure) to keep consistent |
| Platform-indexed dependencies (build/host/target) in the type of a dependency | Cross builds without splicing hacks | Needs the stage/platform distinction in the type system |
| Memoise evaluation by content hash at definition granularity (what Nix lacks) | Incremental evaluation of large configurations | Needs a content-addressed codebase (Unison, Ship) |
| A compiled, not interpreted, planning language | Planning time drops; no 16-byte-thunk heap | Must keep laziness or replace it with an explicit staged model |

## Sources

- Nix source (clone at `2984107c`, 2026-12-20): `src/libexpr/eval-gc.cc` (Boehm setup, initial heap, parallel marking), `src/libexpr/include/nix/expr/value.hh` (InternalType, black hole), `src/libexpr/include/nix/expr/eval-settings.hh` (`max-call-depth`, `eval-cache`, `allow-unsafe-native-code-during-evaluation`), `src/libexpr/eval-cache.cc` (SQLite per fingerprint), `src/libexpr/primops.cc` (`importNative`, `exec`); manual `language/evaluation.md`, `language/syntax.md`, `language/operators.md`; release notes 2.30–2.36
- Nix releases (GitHub tags `2.36.1`, `2.36.0`; the 2.36.1 annotated tag is dated 2026-12-13)
- Lix 2.96 release post, https://lix.systems/blog/2026-10-13-lix-2.96-release/ (via fetch summary)
- Snix (clone of https://git.snix.dev/snix/snix at `a05e4a25`, 2026-12-16): `README.md`, `snix/eval/README.md`, `web/content/blog/2026-11-30-update/index.md` (read in full), `web/content/docs/components/eval/{vm-loop,language-issues}.md`, `web/content/docs/components/castore/{data-model,why-not-git}.md`
- Search summaries for Snix/Tvix history and devenv (secondary; flagged in text)
- Dolstra, PhD thesis (2006), §4.4 (read in full)
- Nixpkgs manual, `doc/stdenv/cross-compilation.chapter.md` (introduction and splicing note)
- Determinate Nix 3.23.3 changelog, https://determinate.systems/blog/changelog-determinate-nix-3-23-3/ (via fetch summary)
