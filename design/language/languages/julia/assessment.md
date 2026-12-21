# Julia: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

Julia is a dynamically typed language that compiles each function separately for every tuple of concrete argument types it is called with, through LLVM, at run time. Code that is "type stable" (the output type follows from the input types) becomes native code close to C. Three ideas make that work, and all three are relevant to the language we are researching: **multiple dispatch over a rich type lattice** (the only abstraction mechanism; types are not checked statically), **metaprogramming at every stage** (macros over a plain expression tree, `@generated` functions that compute code from types, and a compiler that can be inspected and extended from inside the language), and **composable array DSLs** (dot-broadcasting fused by syntax, views, sizes and units in types, dataframes). Julia has no static type checker, no ownership and no JavaScript target; it is in this set for what it shows about staging and DSLs, not for its safety story. Other pages: [type system](type-system.md), [metaprogramming](metaprogramming.md), [arrays and dataframes](arrays-and-dataframes.md), [effects](effects.md), [runtime](runtime.md), [memory](memory.md), [verification](verification.md), [tooling](tooling.md).

Snippets are labelled **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for these pages and not run. Nothing was compiled or run.

| | |
| --- | --- |
| What | Dynamically typed, garbage-collected, JIT-compiled (LLVM) language for technical computing; multiple dispatch as the core abstraction |
| Version read | Source tree at `master` (`VERSION` = `1.15.0-DEV`, commit of 2026-12-20), with release notes for 1.9 through 1.14 |
| Current status (2026-12-20) | Stable **1.13.5** (2026-12-10); LTS **1.10.14** (2026-11-21); **1.14.0-rc1** (2026-12-19); `master` is 1.15-DEV ([downloads](https://julialang.org/downloads/manual-downloads/)) |
| Who makes it | Jeff Bezanson, Stefan Karpinski, Viral B. Shah, Alan Edelman (MIT, 2009–2012); now a large open-source community with JuliaHub as the main company |
| License | MIT |
| History | Announced 2012; 1.0 in August 2018 with a semver promise for 1.x; package images (native code in precompile caches) 1.9; `public` keyword and `Memory{T}` 1.11; world age for bindings, `--trim` (experimental) 1.12; `JuliaC.jl` replaces the in-tree `juliac` script 1.13; editions, `typegroup`, task cancellation 1.14 |

## One representative program

A generic function, two methods, and the compiler showing what it did with them. **(sketch)**, in the style of the manual's `@code_warntype` example ([performance tips](https://docs.julialang.org/en/v1/manual/performance-tips/)).

```julia
abstract type Shape end
struct Circle <: Shape; r::Float64; end
struct Rect   <: Shape; w::Float64; h::Float64; end

area(c::Circle) = π * c.r^2           # one method per concrete type
area(r::Rect)   = r.w * r.h

total(shapes) = sum(area, shapes)     # generic: no types written

total([Circle(1.0), Circle(2.0)])     # compiles total(::Vector{Circle}): area is inlined, no dispatch
total(Shape[Circle(1.0), Rect(2, 3)]) # compiles total(::Vector{Shape}): area dispatched per element

@code_warntype total(Shape[Circle(1.0)])   # prints the typed IR; abstract types are flagged
```

Nothing above is checked before it runs: `area("hi")` is a `MethodError` at run time. What the compiler knows is whatever type inference recovers per specialization, and the user can print every stage of it (`@code_lowered`, `@code_typed`, `@code_llvm`, `@code_native`).

## Core ideas

### Dispatch on every argument

Every function is a *generic function* whose methods are selected by the run-time types of **all** arguments. The manual's ambiguity example shows dispatch is symmetric. **(real, [Methods](https://docs.julialang.org/en/v1/manual/methods/#man-ambiguities))**

```julia
julia> g(x::Float64, y) = 2x + y
julia> g(x, y::Float64) = x + 2y
julia> g(2.0, 3.0)
ERROR: MethodError: g(::Float64, ::Float64) is ambiguous.

Candidates:
  g(x, y::Float64)
    @ Main none:1
  g(x::Float64, y)
    @ Main none:1

Possible fix, define
  g(::Float64, ::Float64)
```

### Specialization as staging

A method is compiled once per concrete argument-type tuple. Writing generic code and letting the JIT specialize it is how Julia gets templates/monomorphization without a separate compile step ([metaprogramming](metaprogramming.md#4-staging-by-dispatch-and-specialization)). The cost is latency ("time to first X") and a performance model that depends on inference succeeding ([type-system](type-system.md#7-type-stability-the-property-the-compiler-needs)).

### Code is data, at every stage

`Expr` trees at parse time (macros), types at specialization time (`@generated`), typed SSA IR and LLVM IR at compile time (compiler plugins, overlay method tables), and `eval` at run time with a precise visibility rule, *world age* ([metaprogramming](metaprogramming.md#9-eval-and-world-age)).

### Arrays and DSLs as libraries

`f.(x) .+ y` is a *syntactic* promise of one fused loop, built as a lazy `Broadcasted` tree that array types can intercept. `SVector{3,Float64}`, `Quantity{Float64, 𝐋, m}`, `DataFrame` and JuMP models are ordinary packages ([arrays-and-dataframes](arrays-and-dataframes.md)).

## What to take (as options)

| Idea | What it gives | What it costs |
| --- | --- | --- |
| Specialize generic code per concrete type tuple, on demand | Generic libraries at native speed; one definition serves every element type | Compile latency, code size, invalidation when new methods appear; Julia needs precompile caches and `--trim` to recover |
| Values in type parameters (`Array{T,N}`, `Val{3}`, `NamedTuple{(:a,:b)}`) | Literal and size information available to dispatch and codegen | Without static checking, mistakes appear as slow code or run-time errors |
| `@generated`: code computed from argument *types*, cached per specialization, with an optional non-generated fallback | Type-directed code generation (unrolled loops, record operations) inside the language | Must be pure; restrictions are enforced only partly; hard to statically compile |
| World age: code runs against a frozen snapshot of the method table; new definitions become visible at defined points | A precise rule for mixing `eval` (run-time code generation) with optimized code | Surprising errors ("method too new"); `invokelatest` escape hatch |
| Broadcast fusion as a syntactic guarantee with a lazy, interceptable expression tree | Dataframe/array DSLs that compose and avoid temporaries | Users must learn when fusion stops |
| The compiler as a library: effects analysis, escape analysis, abstract interpreters, overlay method tables | AD, GPU compilers, static analyzers (JET) built as packages | APIs are internal and change every minor release |
| Editions per package (1.14) | Syntax can evolve without breaking dependents | Macros must handle code from several editions |

## What to leave (as options)

| Julia choice | Why it may not fit the language being researched |
| --- | --- |
| No static type checking; types matter only for dispatch and performance | The target language wants sound types the verifier consumes ([design §1.2](../../design.md#12-typescripts-types)) |
| Mutable arrays and structs with observable identity (`===`) | The target wants immutable values with one canonical form ([design §1.1](../../design.md#11-javascripts-value-model)) |
| Exceptions from any call, including `MethodError` | The target wants no exceptions ([design §1.1](../../design.md#11-javascripts-value-model)) |
| Tracing GC, no ownership | The stated preference is native code without a GC ([memory](memory.md#19-takeaways-as-options)) |
| `@assume_effects`: unchecked user assertions that can cause undefined behaviour | An option for a verified language is to make such claims proof obligations |
| JIT-first deployment | Static binaries are experimental (`--trim`), and there is no JS target |

## Questions it raises

1. **Specialization or erasure?** Julia's performance rests on compiling one copy per concrete type tuple. A dependently typed language erases types; does it want Julia-style specialization for the native target (with caching by content hash), and how would that interact with closure serialization by hash ([design §8.2](../../design.md#82-closure-serialization))?
2. **Is world age the right model for the deploy stage?** Deploy-time code that defines new behaviour, then runtime code that must see a fixed snapshot, is exactly the problem world age solves for `eval` ([metaprogramming](metaprogramming.md#9-eval-and-world-age)).
3. **Effects inferred for optimization vs effects declared for semantics.** Julia infers `:consistent`, `:effect_free`, `:nothrow`, `:terminates` and uses them to constant-fold and delete calls, but users cannot rely on them as types ([effects](effects.md#5-the-compilers-effect-analysis)). Should one analysis serve both purposes?
4. **What does static typing of the broadcast/dataframe DSLs need?** Column names as literal types, shapes as type parameters, units as type parameters: Julia has all three at run time ([arrays-and-dataframes](arrays-and-dataframes.md#8-what-static-typing-of-these-dsls-would-need)).
5. **Can `@generated` be made total and checked?** Julia's version is "pure by contract"; a dependently typed language could require generators to be total functions from types to well-typed terms.

## Pages

- [type-system.md](type-system.md): the type lattice, parametric invariance, `Union`, `UnionAll`, `Type{T}`, values in types, dispatch and specificity, Holy traits, type stability, JET, undecidable subtyping
- [metaprogramming.md](metaprogramming.md): `Expr`, macros and hygiene, string macros, `@generated`, `Val`, constant propagation and `@assume_effects`, staging by dispatch, compiler plugins and overlays, reflection on every stage, `eval` and world age, DSL case studies, scorecard
- [arrays-and-dataframes.md](arrays-and-dataframes.md): indexing, views, broadcasting, custom arrays, StaticArrays, units, Tables.jl, DataFrames
- [effects.md](effects.md): exceptions, tasks, channels, threads, cancellation (1.14), scoped values, the compiler's effect analysis
- [runtime.md](runtime.md): pipeline, JIT and latency, package images, invalidation, `--trim`/JuliaC, Wasm efforts, C/Python interop, serialization of closures
- [memory.md](memory.md): the GC, `isbits` layout, escape analysis, closures and boxes, finalizers, the six Rosetta tasks
- [verification.md](verification.md): tests, JET, type-stability checks, formal models of subtyping, world age and type stability
- [tooling.md](tooling.md): Pkg, manifests, registries, Revise, the REPL, JETLS, editions, stability policy

## Sources

All fetched or read 2026-12-20.

- Julia source tree, shallow clone of https://github.com/JuliaLang/julia (`master`, `VERSION` 1.15.0-DEV): `NEWS.md` (1.15), `HISTORY.md` (release notes 1.14 back to 1.0; 1.9–1.14 read), the manual (`doc/src/manual/`) and developer docs (`doc/src/devdocs/`). Used across all pages.
- Julia downloads, https://julialang.org/downloads/manual-downloads/ : current stable, LTS and pre-release versions with dates.
- "Julia 1.13 Highlights", https://julialang.org/blog/2026/09/julia-1.13-highlights/ (via search summary): release date 2026-09-10, precompile and GC changes.
- Bezanson, Edelman, Karpinski, Shah, "Julia: A Fresh Approach to Numerical Computing", SIAM Review 2017, https://arxiv.org/abs/1411.1607 : design goals ("two language problem").
- Bezanson, Chen, Chung, Karpinski, Shah, Zoubritzky, Vitek, "Julia: Dynamism and Performance Reconciled by Design", OOPSLA 2018, http://janvitek.org/pubs/oopsla18b.pdf : performance results, corpus study.
- Methods chapter, https://docs.julialang.org/en/v1/manual/methods/ : ambiguity error.
