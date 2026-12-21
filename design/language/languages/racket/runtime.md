# Racket: runtime and compilation

Racket CS, the only implementation distributed since August 2025, compiles each module through three layers: the macro expander (written in Racket) produces *linklets*, a *schemify* pass rewrites them into Chez Scheme, and Chez Scheme compiles to machine code that is cached in `.zo` files. Chez supplies proper tail calls, first-class continuations bounded only by heap size, exact arithmetic and a generational garbage collector. There is no maintained JavaScript target in the distribution. The web server's stateless servlets are the precedent for shipping closures: a whole-program transformation makes continuations serializable, with sharp limits. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

---

## 1. Pipeline

```
source ─read-syntax─▶ syntax objects ─expand (Racket-implemented expander)─▶ fully expanded module
       ─▶ linklets (one per phase + one for syntax literals) ─schemify─▶ Chez Scheme lambda
       ─▶ Chez compiler ─▶ machine code in compiled/*.zo
```

A *linklet* is a code bundle that imports and exports *variables* (not values), so the expander and compiler can cooperate on cross-module optimization. The ICFP 2019 paper shows one module split into a run-time linklet, a compile-time linklet and a syntax-literals linklet. **(real, ICFP 2019 Fig. 2)**

```racket
;; source module
#lang racket
(define-syntax (zero stx) #'(random 1))
(define (add0 n) (+ (zero) n))
;; run-time linklet
(linklet [(random)] (add0)
  (define add0 (lambda (n) (+ (random 1) n))))
;; compile-time linklet
(linklet [(set-syntax!) (stxes)] ()
  (set-syntax! 'zero (lambda (stx) (vector-ref stxes 0))))
```

Linklets rely on "roughly 1500" primitives. Schemify enforces Racket's left-to-right evaluation order and `letrec` semantics where Chez leaves them unspecified, converts applicable structs, and performs cross-module inlining; very large linklets are interpreted at the outer layer with only inner `lambda`s compiled (ICFP 2019 §2–3). Racket 9.2 added `#%foreign-inline`, an unsafe core form that reaches the linklet layer directly.

## 2. Implementations: CS and BC

| | Racket CS (default since 8.0; only distributed build since Aug 2025) | Racket BC (maintained, not distributed) |
| --- | --- | --- |
| Back end | Chez Scheme, machine code ahead of time | C runtime, bytecode + JIT |
| `(system-type 'vm)` | `'chez-scheme` | `'racket` |
| GC | Chez generational collector, parallel (since the port) | Precise "3m" or conservative "CGC" |
| Parallel threads | Yes (9.0) | No: "treats all threads as coroutine threads" |

Sources: Guide §19.2, [parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html). The ICFP 2019 code-size comparison: Racket v7 BC was ~231k lines (much of it C), Chez ~115k, Racket CS ~208k with most of the Racket-specific layers in Racket or Scheme. Making the switch required Chez patches for continuation marks, procedure arity reflection, ephemerons, ordered finalization, memory accounting, phantom bytes and immutable vectors and strings (ICFP 2019 Fig. 3).

## 3. Evaluation strategy and optimizations

Strict, left to right, with proper tail calls (also a semantic guarantee about continuation marks, since a tail call must not add a frame that a mark could see). The compiler does constant propagation and folding, inlining, dead-code elimination, closure conversion and loop detection; definitions in a module are constant unless the module `set!`s them, which is what makes cross-module inlining possible (Guide §19.3–19.7). Fixnum and flonum operations are inlined; flonum-specific operations let the compiler unbox. `begin-encourage-inline` hints inlining across modules. Racket 9.0 added `black-box` to stop the optimizer from deleting benchmark work.

## 4. Performance evidence

| Claim | Source | How far to trust it |
| --- | --- | --- |
| Racket CS keeps Chez's performance on standard Scheme benchmarks except with mutable pairs; "production Racket programs tend to perform somewhere between slightly faster and 50% slower on Racket CS" than BC | ICFP 2019 §5 | 2019 measurement, before CS became default; later releases improved CS |
| CS has "longer compile times, larger code sizes, and longer load times" than BC; startup+load of `racket` measured 462 ms on CS vs 269 ms on BC in the paper's table | ICFP 2019 §5, Fig. 4 | 2019 numbers on the authors' machine |
| Parallel threads: ×3.7–×5.4 on 4–8 threads for compute-bound kernels; I/O-bound scaling limited by coarse locks; up to 6–8% overhead for sequential fine-grained hash/port code | [Parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html), single runs on an M2 | Single runs, microbenchmarks |
| Gradual typing boundaries: slowdowns up to 105x in a 2016 benchmark; median worst case ~3x with Deep+Shallow mixing in 2022 | POPL 2016; PLDI 2022 | Benchmark suite (GTP), see [type-system](type-system.md#62-the-measured-cost) |
| Rhombus performance | rhombus-lang.org links a benchmark page | Not read |

## 5. Targets

| Target | Status |
| --- | --- |
| Native (x86-64, AArch64, others Chez supports) | Primary; `raco exe` and `raco distribute` build standalone executables |
| Machine-independent `.zo` | `current-compile-target-machine` = `#f`, converted at load (Guide §19.3) |
| JavaScript | No distribution target. RacketScript (community) compiles fully expanded programs to ES6 but is "work-in-progress and is not mature and stable", lacks proper tail calls, continuations, contracts and the numeric tower ([README](https://github.com/racketscript/racketscript)); its catalog entry was updated Feb 2026 with tests failing ([catalog](https://pkgs.racket-lang.org/package/racketscript-compiler)) |
| WebAssembly | None in the distribution (not further researched) |
| Pille | A language built on Rhombus that uses LLVM as a back end ([Rhombus v1.0 post](https://blog.racket-lang.org/)); not read |

The difficulty RacketScript documents is the general one: a JavaScript target must either drop tail calls and continuations or pay for a trampolined/CPS runtime.

## 6. Serializable closures and continuations

### 6.1 `racket/serialize`

`serialize` turns values into an S-expression and `deserialize` rebuilds them; structs opt in with `serializable-struct`, which also provides a `deserialize-info` binding that `deserialize` looks up *reflectively* by module path and name (Guide §8.4). Ordinary closures are not serializable.

### 6.2 `serial-lambda` and `define-closure`

`web-server/lang/serial-lambda` defines a closure as a struct whose fields are the free variables, plus a module-level name for the code. **(real, web-server internals §5.3)**

```racket
(require racket/serialize)
(define-closure foo (a b) (x y)
 (+ (- a b) (* x y)))
(define f12 (make-foo (lambda () (values 1 2))))
(serialize f12)
'((1) 1 (('page . foo:deserialize-info)) 0 () () (0 1 2))
(f12 6 7)
1
```

The serialized form names the code by *module and definition name* and carries the captured values as data; the receiving side must have the same module loaded.

### 6.3 Stateless servlets: serializable continuations

`#lang web-server` makes every continuation of a servlet serializable, so a web interaction can be suspended into a URL or hidden form field and resumed on any server, after a restart. The transformation runs after macro expansion. **(real, web-server §3.2)**

> All uses of `letrec` are removed and replaced with equivalent uses of `let` and imperative features. The program is converted into ANF (A-Normal Form), making all continuations explicit. All continuations and continuations marks are recorded in the continuation marks of the expression they are the continuation of. All calls to external modules are identified and marked. All uses of `call/cc` are removed and replaced with equivalent gathering of the continuations through the continuation marks installed earlier. The program is defunctionalized with a serializable data-structure for each `lambda`.

*Defunctionalization* replaces each `lambda` with a struct holding its free variables plus a dispatch on which `lambda` it was, so a closure becomes data. The papers are Pettyjohn et al. 2005 (*Continuations from Generalized Stack Inspection*), McCarthy, *Automatically RESTful Web Applications* (ICFP 2009) and *The Two-State Solution* (OOPSLA 2010).

### 6.4 The documented limits

| Limit | Quote (web-server §3.2) |
| --- | --- |
| Code identity is syntactic | "if you change your program in a trivial way, for example, changing a constant, then all serialized continuations will be obsolete and will error when deserialization is attempted. This is a feature, not an error!" |
| Captured values must be serializable | "you must use `define-serializable-struct` rather than `define-struct`" |
| No dynamic binding | "you may not use `parameterize`, because parameterizations are not serializable" |
| Only transformed code | "this process only runs on your code, not on the code you require"; a continuation inside `map` fails with an "unsafe context" exception unless wrapped in `serial->native`/`native->serial`, which stores the native part on the server |
| No mutable store | "the store is not serialized. If you rely on the store you will be taking huge risks" (hence `file-box`, `web-cell`) |
| Cost | "It will create an immense number of lambdas and structures ... The performance implication of this has not been studied with Racket." |

### 6.5 Relevance to closure shipping

The goal in [design.md §8.2](../../design.md#82-closure-serialization) is a `code` value of (body hash, captures). Racket's precedent supports the shape (closures as code-name plus captured data, derived by a compiler pass) and marks the pitfalls: identity by syntactic position breaks on any edit (a content hash of the definition fixes the "obsolete continuation" problem only if unchanged code keeps its hash); dynamic context (parameters) and mutable store cannot travel; library code must be compiled the same way or the continuation is stuck; and there is no static check, only a run-time "unsafe context" error. Unison's approach (hash + captures, fetch missing code) is the content-addressed version ([Unison §4](../unison/metaprogramming.md#4-shipping-closures)).

## 7. FFI

`ffi/unsafe` describes C types as Racket values (`_int32`, `_pointer`, `_fun`, `define-cstruct`) and calls C dynamically, with no generated stubs. Callbacks, `malloc` with allocation modes, finalizers and `#:blocking?` calls are supported ([memory](memory.md#12-escape-hatches)). Every FFI binding is "unsafe" in the separate-compilation sense too: its effects "cannot be discarded by Racket" (Reference §1.1.9.2). 9.2 added internal support for a "more static 'ffi2' foreign interface (to be used in a future package)", and 9.3 added `define-runtime-lib` for locating shared libraries relative to source. Rhombus ships its own `ffi` library.

## 8. Startup, loading and modules

Each module's compiled code is loaded lazily per phase; a module's phase-1 code is not loaded when only its run-time code is needed, which is the deliverable-stripping promised in [metaprogramming §6.1](metaprogramming.md#61-why-phases-exist). Racket 9.3 reduced `racket/base` instantiation work. Submodules (`module+ test`, `module+ main`) keep tests and entry points in the same file but load independently.

## 9. Memory

Chez Scheme's generational, mostly copying collector manages everything; weak boxes, ephemerons, will executors, custodian memory accounting and FFI allocation modes are covered in [memory](memory.md).

## Options this suggests

| Option | From | Cost |
| --- | --- | --- |
| An explicit linklet-like IR whose imports and exports are variables, so the front end and back end share cross-module information | §1 | Another IR to specify |
| Targeting an existing functional back end (Chez) and patching it, rather than a mainstream VM | §2 | Owning patches to another project |
| Closures as (code identity, captured data) produced by defunctionalization; refuse dynamic context and mutable store in shipped closures | §6 | Whole-program transformation; libraries must be compiled the same way |
| Code identity by content hash rather than syntactic position, so unchanged code keeps working across deploys | §6.4 (contrast) | Requires a hash-addressed store |

## Sources

All fetched 2026-12-20.

- Flatt, Derici, Dybvig, Keep, Massaccesi, Spall, Tobin-Hochstadt, Zeppieri, *Rebuilding Racket on Chez Scheme (Experience Report)*, ICFP 2019, [PDF](https://www.cs.utah.edu/plt/publications/icfp19-fddkmstz.pdf): read in full except the appendix tables.
- Racket Guide [19 Performance](https://docs.racket-lang.org/guide/performance.html) (read in full), [8.4 Serialization](https://docs.racket-lang.org/guide/serialization.html), [21 Running and Creating Executables](https://docs.racket-lang.org/guide/running.html).
- Racket Reference [1.2.4 Compilation](https://docs.racket-lang.org/reference/syntax-model.html), [1.1.9.2 Separate Compilation Guarantee](https://docs.racket-lang.org/reference/eval-model.html).
- Web server: [3 Stateless Servlets](https://docs.racket-lang.org/web-server/stateless.html) (read in full), [Serializable Closures](https://docs.racket-lang.org/web-server-internal/closure.html).
- [Parallel Threads in Racket v9.0](https://blog.racket-lang.org/2025/11/parallel-threads.html); release notes [9.0](https://blog.racket-lang.org/2025/11/racket-v9-0.html), [9.1](https://blog.racket-lang.org/2026/02/racket-v9-1.html), [9.2](https://blog.racket-lang.org/2026/05/racket-v9-2.html), [9.3](https://blog.racket-lang.org/2026/08/racket-v9-3.html).
- RacketScript: [README](https://github.com/racketscript/racketscript) (via summary), [package catalog](https://pkgs.racket-lang.org/package/racketscript-compiler).
- McCarthy, *Automatically RESTful Web Applications*, ICFP 2009: abstract and bibliographic data only via search results ([ACM DL](https://dl.acm.org/doi/10.1145/1631687.1596594)); the full text was not obtained.

Not verified: current CS-vs-BC performance (the only numbers are from 2019); Rhombus benchmark page not read.
