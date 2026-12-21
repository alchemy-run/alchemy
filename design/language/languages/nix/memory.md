# Nix: memory model

Nix has two memory managers, and only one of them manages RAM. The **evaluator** keeps every Nix value (16 bytes each, plus environments and strings) on a heap collected by the **Boehm** collector, a *conservative* tracing garbage collector (one that treats any word that looks like a heap address as a pointer, so it needs no help from the compiler). The programmer writes no annotations and cannot mutate anything; laziness means unevaluated expressions (**thunks**) are allocated and later overwritten with their values. The **store** is the second manager: it applies the same ideas to files on disk. Store paths are pointers, a build output's references are found by a conservative scan of its bytes, a closure is the reachable subgraph, profiles are roots, and `nix-collect-garbage` is a tracing collector for deployments. Dolstra's thesis derives the store from this analogy ("Deployment as Memory Management"), which is why both halves are on this page. The language has no ownership, linearity, regions, resources or concurrency to speak of; what can go wrong at run time is running out of memory, deep recursion, and, in the store, a reference the scanner did not see.

Back to [overview](overview.md).

| | Evaluator (RAM) | Store (disk) |
| --- | --- | --- |
| Mechanism | Boehm conservative mark-sweep GC (C++ Nix, Lix); reference counting with `Rc` in Snix | Tracing GC from roots over scanned references |
| Decided when | Run time | Run time (`nix-store --gc`, or automatic `min-free`) |
| GC? | Yes (C++ Nix without Boehm never frees: `calloc` only) | Yes |
| RC? | No in C++ Nix; yes in Snix | No |
| Annotations | None | None in the language; `allowedReferences`, `unsafeDiscardReferences` on derivations |
| What goes wrong at run time | OOM, `stack overflow; max-call-depth exceeded`, `infinite recursion encountered`, false retention by conservative scanning | Hidden references (incomplete closures), disk full, deleting a path a running process uses |

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written for this page, not run). Nix was not installed or run for this page.

## 1. The model in one example

**(sketch)**

```nix
let
  pkgs = import <nixpkgs> { };              # a huge lazy attribute set; mostly never forced
  names = [ "a" "b" "c" ];                  # list: spine allocated now, elements are thunks
  greet = n: "hello ${n}";                  # a lambda value: (env pointer, expression pointer)
  script = pkgs.writeShellScript "greet" ''
    ${pkgs.coreutils}/bin/echo ${builtins.concatStringsSep " " (map greet names)}
  '';
in script
```

| Value | Where it lives | Who frees it, when |
| --- | --- | --- |
| `pkgs` | Evaluator heap: one attribute set of thunks; forcing `pkgs.coreutils` evaluates only that package's chain | Boehm GC, when unreachable (in practice at process exit; see §3) |
| `names`, `greet`, the mapped strings | Evaluator heap, 16-byte `Value`s; `map` allocates a new list of thunks | Boehm GC |
| The string `script` text | GC heap (bytes) plus its **context** (a set of store paths: coreutils, bash) | Boehm GC |
| `/nix/store/…-greet.drv` | Disk, written during evaluation | Store GC, when no root reaches it (kept if `keep-derivations` and its output is live) |
| `/nix/store/…-greet` (the built script) | Disk, after the build; its references (coreutils, bash) were found by scanning | Store GC, when no profile, `result` link or other root reaches it |

The evaluator's memory is gone when the `nix` process exits. The store's "memory" lives for years and is freed only by collection from roots.

## 2. Where values live

Every Nix value is a 16-byte `Value` on the GC heap or inside a larger GC object. The type tag sits in spare alignment bits of the payload. **(real, `value.hh`, abridged)**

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

| Place | What goes there |
| --- | --- |
| Immediate in the `Value` | Integers, floats, booleans, null |
| GC heap, scanned | Attribute sets (sorted arrays of name/value pairs), list arrays, environments (`struct Env { Env * up; Value * values[0]; }`), thunks, lambdas |
| GC heap, not scanned ("atomic") | String bytes, via `allocBytesAtomic` |
| Symbol table | Interned attribute names (symbols are integers) |
| Bump allocator | AST nodes (since 2.32) |
| mimalloc | Non-GC C++ allocations (since 2.35) |
| Native stack | Recursion of `eval`/`forceValue`; bounded by `max-call-depth` (10,000) |

There is no stack allocation of Nix values, no unboxing control, and no value types; the programmer cannot influence layout. `Value`s are allocated in batches with `GC_malloc_many` from a thread-local cache.

In the store, a "value" is a store object: a file system tree whose layout is the builder's business.

## 3. Who frees, and when

**Evaluator.** Boehm GC frees unreachable objects during collections triggered by allocation. Nix tunes it to collect rarely. **(real, `eval-gc.cc`)**

```cpp
/* Don't look for interior pointers. This reduces the odds of
   misdetection a bit. */
GC_set_all_interior_pointers(0);
...
/* Set the initial heap size to something fairly big (25% of
   physical RAM, up to a maximum of 384 MiB) so that in most cases
   we don't need to garbage collect at all.  (Collection has a
   fairly significant overhead.) */
```

For many invocations (`nix build` of one package), no collection happens and the OS reclaims everything at exit. Large evaluations (all of Nixpkgs, many NixOS configurations, long-lived `nix repl` or language servers) do collect, which is why 2.31 enabled parallel marking. Built without Boehm, the evaluator allocates with `calloc` and never frees: **(real, `eval-inline.hh`)**

```cpp
#if NIX_USE_BOEHMGC
    p = GC_MALLOC(n);
#else
    p = calloc(n, 1);
#endif
```

What the evaluator inserts: nothing at compile time (there is no compile time). Per operation, a thunk is allocated when a lazy expression is created (a `let` binding, an attribute value, a function argument) and overwritten in place when forced. Each function call allocates an `Env` for its parameters.

**Snix** uses Rust reference counting instead: `pub struct Thunk(Rc<RefCell<ThunkRepr>>);` and closures in `Rc`, so values are freed when their count drops to zero, deterministically. Its source notes "Every reference cycle involving `Value`s will contain at least one `Thunk`"; no cycle collector was found in the sources read, so cyclic values (recursive sets) are presumably leaked until the evaluator exits (**unverified**).

**Store.** Nothing is freed on uninstall or upgrade. The collector computes the closure of the roots and deletes the rest. **(real, thesis §5.6)**

> Nix never deletes components from the Nix store on uninstallation or upgrade actions. Rather, to reclaim disk space, it is necessary to routinely run a garbage collector.

Roots: symlinks in `/nix/var/nix/gcroots` (including indirect roots such as `./result`), every profile generation, and paths in use by running processes (2.36: "Nix now finds Darwin runtime garbage collector roots without `lsof`"). `keep-outputs` and `keep-derivations` extend liveness from derivations to outputs and back.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No use of freed memory | Run time | GC (evaluator); store GC deletes only unreachable paths |
| No mutation of shared values | Always | The language has no mutation |
| Bounded recursion depth | Run time | `max-call-depth` |
| Self-dependent values detected | Run time | Black-holing on thunks |
| Runtime closure of an output is complete | Build time, heuristically | Reference scanning (conservative) |
| Output references only what is allowed | Build time | `allowedReferences`, `allowedRequisites`, `disallowedReferences`, `disallowedRequisites` |
| Output size bounded | Build time | `maxSize`, `maxClosureSize` |
| Store objects never change | Always | Read-only store, canonicalised permissions, content hashes |
| Evaluator memory bounded | Not at all | OOM is possible |

Nothing is checked at compile time because there is no compile time.

## 5. Aliasing, sharing and mutation

All values are immutable, so aliasing is unobservable, except through equality, where pointer identity short-circuits comparison (see [type-system](type-system.md#equality-is-partly-by-identity)). Sharing is pervasive and free: `a // b` creates a new set that shares the *values* of both, but copies the array of attribute entries. Nix 2.32 changed `//` to avoid reallocation "in cases when the second operand is small", which cut "~20% less memory allocated in total" for typical Nixpkgs evaluation.

There is no in-place update of immutable values. Snix lists this as a known cost and suggests the techniques of Lean and Koka. **(real, snix `known-optimisation-potential.md`)**

> naïvely expressed recursive algorithms will usually use `//` and `++` to do a single change to a `Value` at a time, requiring a full copy of the data structure each time. [...] An easier alternative is probably to rely on reference counting at runtime: If no other reference to a value exists, we can extend the list or update the attribute set in place.

In the store, sharing is structural: two packages that depend on the same glibc reference the same path; `nix-store --optimise` hard-links identical files. The NixOS paper measured that after a one-character change at the root of a configuration's graph, "out of the 89150 files in the new configuration, 77702 were identical to a file in the old configuration".

## 6. Linearity, affinity, uniqueness in the types

None. There are no types to carry them.

## 7. Closures

A lambda value is a pair (environment, expression); it captures the whole enclosing `Env` chain, not individual variables. **(real, thesis §4.4, on the general technique)**

> x is a pointer that points to a piece of memory containing code and environment pointers (the closure or thunk), which after evaluation is overwritten with the actual result.

Closures can be called any number of times, copied freely (copying a 16-byte `Value`), and never serialised: `builtins.toJSON` fails on a function. They cannot leave the evaluator process. What leaves is a *built* program in the store, whose "captures" are store paths baked into its files, found by scanning, and shipped as its closure. Because a closure keeps its whole environment alive, holding one small function can retain a large structure (for example a lambda defined inside a scope that also binds all of `pkgs`); the cost is retention, not correctness.

## 8. Cyclic and shared data

Cycles are easy, through laziness and `rec`, and the tracing GC collects them. **(real, "Operators" and "Language Constructs")**

```nix
let x = { x = x; }; in x == x        # true: compared by identity, a cyclic value
rec { x = y; y = 123; }.x            # 123
```

The module system's `config` and Nixpkgs' `final` are fixed points: cyclic graphs of thunks that refer to the whole result. The store forbids cycles: "References other than a self-reference must not form a cycle." Output-to-output references must form a DAG, so a package whose `bin` and `lib` outputs refer to each other fails to register.

## 9. Resources that are not memory

The language has no file handles, sockets, locks or destructors. `builtins.readFile` returns the whole file as a string; nothing needs closing. Resources live in the other stages:

| Resource | Owner | Cleanup |
| --- | --- | --- |
| Build working directory | The daemon | Removed after each build, unless `--keep-failed` |
| Builder processes | The daemon, per-build cgroup (2.36) | Killed on failure or interrupt; 2.34 fixed "runaway processes when Nix is killed with `SIGKILL`" |
| Store locks, temporary GC roots | The client process | Released on exit |
| `result` symlinks | The user | Deleting the link turns its indirect root dangling; next GC removes it |
| Services, `/var` state | Activation scripts and systemd | Not managed by Nix ([store](store.md#mutable-state)) |

## 10. Effects, continuations and async

The language has no effects or continuations. The one suspension is **import from derivation**: evaluation blocks while a build runs, holding the whole evaluator heap ([effects](effects.md#import-from-derivation-mixing-two-stages)). Snix's VM represents suspended evaluation as heap frames (Rust async generators) instead of native stack, so forcing deep thunks does not grow the C stack.

## 11. Concurrency

C++ Nix evaluates on one thread. Boehm marking is parallel since 2.31 (`GC_allow_register_threads`). Determinate Nix evaluates in parallel with fibers; purity makes sharing thunks between threads safe in principle, and the cost showed up in the collector: "roughly 65% of all futex waits came from the garbage collector". Builds run concurrently as separate processes that share the read-only store; no memory is shared between them.

## 12. Escape hatches

| Hatch | What it bypasses |
| --- | --- |
| `allow-unsafe-native-code-during-evaluation` → `builtins.importNative`, `builtins.exec` | Load a shared object into the evaluator or run commands |
| Plugins (`plugin-files`) | Native builtins and "External" values |
| C API | Embedders pin values against the GC with explicit reference counts (`nix_gc_incref`, `nix_gc_decref` in `nix_api_expr.h`) |
| `unsafeDiscardStringContext` | Drops a string's dependencies; the derivation may miss an input |
| `unsafeDiscardReferences` (per output) | Registers an output with no references; "copying the output elsewhere will not bring its dependencies along" |
| Unsandboxed builds (`sandbox = false`) | Builders see the whole store and the system |

## 13. What can still go wrong

| Failure | Possible? | Ruled out by / mitigated by |
| --- | --- | --- |
| Use-after-free, double free (evaluator) | No | GC |
| Memory leak (evaluator) | Retention only: conservative scanning can keep garbage alive; closures retain environments | Interior pointers disabled "reduces the odds of misdetection a bit" |
| Out of memory | Yes; large evaluations are memory-heavy | Value size cuts, `//` optimisation |
| Stack overflow | Converted to an error: `error: stack overflow; max-call-depth exceeded` | `max-call-depth` |
| Infinite recursion | Detected for self-dependent thunks: `error: infinite recursion encountered` | Black-holing |
| GC pauses | Yes, stop-the-world marking; not measured in sources read | Big initial heap; parallel marking |
| Dangling reference in a deployed closure | Yes, if a store path is hidden (compressed, UTF-16) | Scanning; `allowedReferences`; empirical rarity ("not a single example" in 2006) |
| Deleting software in use | Yes historically (thesis: Firefox collected while running) | Runtime roots from `/proc` and, on Darwin since 2.36, without `lsof` |
| Disk full | Yes: old generations keep everything | Delete generations, then GC; `min-free`/`max-free` auto-GC |

## 14. Proofs and erasure

n/a: no prover, no types.

## 15. Other targets

There is no JavaScript or Wasm *target* for Nix programs. The Snix evaluator runs in a browser as "snixbolt" (`bolt.snix.dev`, "an online version of the evaluator"); presumably compiled to WebAssembly with the same `Rc` model (**unverified**: the build was not inspected). Determinate Nix mentions compiling Wasm once per machine (3.23.3 changelog), which suggests Wasm builtins; details were not read.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| 24 → 16-byte `Value`: "~20% percent reduction in maximum heap size and ~17% in total bytes" | Nix 2.30 release notes | Maintainers' own measurement; workload unnamed |
| Parallel marking: `nix search nixpkgs` 24.3 s → 18.9 s; a flake regression test 86.1 s → 71.2 s, Ryzen 9 5900X | Nix 2.31 release notes | Concrete workloads, one machine |
| `//` optimisation: "~20% less memory allocated in total" | Nix 2.32 release notes | "typical evaluations of nixpkgs" |
| mimalloc: "5–12% wall-clock improvement" | Nix 2.35, Lix 2.96 | Range over named workloads |
| 65% of futex waits in GC under parallel evaluation; ~10% faster after fix | Determinate Nix 3.23.3 | Vendor blog |
| Store sharing: 77,702 of 89,150 files identical after a root change, saving 1139 MiB (57.3%) via hard links | NixOS JFP 2010 §6.2 | One configuration, 2010 |
| Upgrade may need "twice the amount of disk space of a conventional system" (~4 GiB vs 2 GiB) | NixOS JFP 2010 §6.2 | 2010 numbers |

No primary source read gives absolute peak memory for evaluating a NixOS system or Nixpkgs.

## 17. What it costs the programmer

Nothing to annotate, and no way to control memory. The costs are performance and debuggability. Real errors:

```
let x = x; in x
=> error: infinite recursion encountered          (real, manual "Evaluation")

let f = x: f (x + 1);
in f 0
=> error: stack overflow; max-call-depth exceeded (real, same)
```

Awkward patterns:

| Pattern | Problem |
| --- | --- |
| Building a set or list one element at a time with `//` or `++` in a fold | Each step copies; quadratic (snix's note) |
| `foldl'` over a large list | Forces accumulators to WHNF only; deep structures still build thunk chains |
| Holding `pkgs` in a closure | Retains the package set's evaluated parts |
| A module condition on `config` written as `if` | Infinite recursion; must use `mkIf` ([modules](modules.md#not-lazy-enough-mkif)) |
| Forgetting `keep-outputs` during development | GC deletes build-time dependencies; next build re-downloads them |

## 18. Rosetta: six small tasks

### 1. In-place map

Not expressible; `map` allocates a new list. **(sketch)**

```nix
let xs = [ 1 2 3 ]; in map (x: x * 2) xs     # [ 2 4 6 ]: a new list of 3 thunks; xs unchanged
```

Memory: a new list array plus one thunk per element; `xs` is collected when unreachable. No uniqueness information exists to reuse it.

### 2. Call a closure twice

**(sketch)**

```nix
let
  big = builtins.genList (i: i) 100000;          # heap list
  f = x: x + builtins.length big;                 # captures the Env that binds `big`
  applyTwice = f: x: f (f x);
in applyTwice f 1                                 # 200001
```

Memory: `f` is a lambda value pointing at the `let` environment; calling it twice allocates two call environments; `big` is shared, never copied, and stays alive as long as `f` does.

### 3. Tree with parent pointers

Laziness ties the knot; the GC frees the cycle. **(sketch)**

```nix
let
  mkNode = name: parent: childNames: rec {
    inherit name parent;
    children = map (c: mkNode c self [ ]) childNames;
    self = { inherit name parent children; };
  };
  root = mkNode "root" null [ "a" "b" ];
in (builtins.head root.children).parent.name      # "root"
```

Memory: nodes and back-pointers are thunks on the GC heap forming a cycle; Boehm collects it when unreachable. In Snix's `Rc` model this cycle would be leaked (**unverified**). The store forbids the equivalent (a cycle of references between store objects).

### 4. Open a file, use it, guarantee it is closed

There is no file handle. `readFile` reads the whole file and closes it internally; an error is an evaluation error that `tryEval` does not catch. **(sketch)**

```nix
let
  text = builtins.readFile ./config.json;          # opened, read, closed inside the builtin
  cfg = builtins.fromJSON text;                    # a parse error aborts evaluation
in cfg.port
```

The closest thing to a resource with a guaranteed release is a GC root: `nix-build --out-link result` keeps an output alive until `result` is deleted.

### 5. Share a large immutable value between two concurrent tasks

The language has no tasks. Two builds share a large input through the read-only store, without copying. **(sketch)**

```nix
let
  dataset = pkgs.fetchurl { url = "https://example.org/big.tar"; hash = "sha256-…"; };
  a = pkgs.runCommand "a" { } "tar tf ${dataset} | wc -l > $out";
  b = pkgs.runCommand "b" { } "sha256sum ${dataset} > $out";
in pkgs.linkFarm "both" [ { name = "a"; path = a; } { name = "b"; path = b; } ]
```

Memory: `dataset` exists once in `/nix/store`; `a` and `b` build in parallel and both see the same path, read-only. Inside Determinate Nix's parallel evaluator, two fibers can share the same evaluated thunk.

### 6. Use after free / use after move

Impossible in the language: no free, no move. In the store, deletion of a live path is refused. The command is a sketch; the message is the real format string from `src/libstore/gc.cc`.

```console
$ nix-store --delete /nix/store/…-hello-2.12      # still referenced by a profile
error: Cannot delete path '/nix/store/…-hello-2.12' since it is still alive. To find out why, use: nix-store --query --roots and nix-store --query --referrers
```

The real hazard is the store analogue of a dangling pointer: a program that reaches a path it never mentioned (computed at run time, or hidden in a compressed file) runs fine on the build machine and fails after `nix copy` to another, because the scanner did not add the reference.

## 19. Takeaways as options

| Option | What it gives | What it costs |
| --- | --- | --- |
| Treat deployment artefacts as a heap: hash-named immutable objects, references, roots, tracing GC | Atomic upgrades, rollback, sharing, safe deletion; proven at NixOS scale | Disk use (old generations); resurrection races; a daemon to own the heap |
| Find references by conservative scanning of outputs | No dependency declarations for runtime closures | Hidden pointers give incomplete closures; needs long, distinctive identifiers |
| Make references explicit in the language instead (typed artefact values with tracked dependencies, like string context but static) | Exact closures, no scanning | Every tool that writes paths must go through the language |
| Lazy evaluation of a huge configuration space | Only what is needed is computed; `pkgs` can be "everything" | Thunk overhead, retention, hard-to-predict memory; the fixed-point traps |
| A conservative GC for the planning language (Boehm) | Simple implementation | Retention, pauses, GC contention under parallel evaluation |
| Reference counting with reuse for the planning language (Snix's suggestion, Lean/Koka's technique) | In-place updates of unshared sets and lists; deterministic freeing | Cycles from fixed points need a collector or must be avoided |
| Keep secrets and mutable state out of the immutable heap, with a typed boundary | Avoids world-readable secrets in the store | A second storage model with its own lifecycle |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

None. Nix does not appear in [memory-concepts.md](../../memory-concepts.md), and nothing found here contradicts its description of conservative collection in §3.5 (Nix additionally disables interior-pointer recognition, which that page does not discuss and does not need to).

## Sources

- Nix source (clone of https://github.com/NixOS/nix at `2984107c`, 2026-12-20): `src/libexpr/eval-gc.cc` (Boehm configuration, initial heap, comments quoted), `src/libexpr/include/nix/expr/value.hh` (layout, black hole), `src/libexpr/include/nix/expr/eval.hh` (`struct Env`, `allocBytesAtomic`), `src/libexpr/include/nix/expr/eval-inline.hh` (`allocValue` with `GC_malloc_many`, `allocBytes` with/without Boehm), `src/libexpr/meson.options` (`gc` option), `src/libexpr/include/nix/expr/eval-settings.hh` (`max-call-depth`, native code setting)
- Nix manual (same clone): `language/evaluation.md`, `language/operators.md`, `language/syntax.md`, `store/store-object.md`, `store/building.md`, `store/derivation/outputs/index.md`, `package-management/garbage-collection.md`, `package-management/profiles.md`; release notes 2.30–2.36
- Dolstra, PhD thesis (2006), https://edolstra.github.io/pubs/phd-thesis.pdf: chapter 3 and §5.6 (read in full), §4.4
- Dolstra, Löh, Pierron, NixOS JFP 2010, §6.2 (sharing and disk-space measurements)
- Snix (clone of https://git.snix.dev/snix/snix at `a05e4a25`): `snix/eval/src/value/mod.rs`, `snix/eval/src/value/thunk.rs` (`Rc<RefCell<…>>`, cycle comment), `snix/eval/README.md` (snixbolt), `web/content/docs/components/eval/{known-optimisation-potential,vm-loop}.md`
- Determinate Nix 3.23.3 changelog, https://determinate.systems/blog/changelog-determinate-nix-3-23-3/ (via fetch summary)
- Lix 2.96 release post (mimalloc), https://lix.systems/blog/2026-10-13-lix-2.96-release/ (via fetch summary)
- In this repo: [memory-concepts.md](../../memory-concepts.md)
