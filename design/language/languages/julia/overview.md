# Julia

> A dynamically typed language for technical computing that compiles every function separately for each combination of concrete argument types it meets, through LLVM, while the program runs. The one idea underneath is **multiple dispatch**: a call picks its implementation from the run-time types of *all* its arguments, and that same mechanism drives abstraction, operator overloading, composition between packages and code generation.

Made by Jeff Bezanson, Stefan Karpinski, Viral B. Shah and Alan Edelman (MIT), now a large open-source community · announced 2012, 1.0 in 2018; stable **1.13.5** (2026-12-10), LTS 1.10.14, **1.14.0-rc1** (2026-12-19) · runs natively on x86-64 and AArch64 (Linux, macOS, Windows, FreeBSD), GPUs through packages, no official JavaScript or Wasm target · mature and widely used in science and numerics; static binaries still experimental.

Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not run. Nothing was run. The research behind every claim is on the other pages of this folder ([assessment](assessment.md) summarizes it).

## The pitch in one program

A dual number type (a value paired with its derivative) in a dozen lines, then *generic code that was never written for it* differentiating and solving with it. **(sketch)**, after the dual-number idea behind ForwardDiff.jl.

```julia
struct Dual{T<:Real} <: Real                # a new kind of number: value + derivative
    val::T
    der::T
end

# teach the existing operators about it: new methods on Base's own functions
Base.:+(a::Dual, b::Dual) = Dual(a.val + b.val, a.der + b.der)
Base.:-(a::Dual, b::Dual) = Dual(a.val - b.val, a.der - b.der)
Base.:*(a::Dual, b::Dual) = Dual(a.val * b.val, a.der * b.val + a.val * b.der)
Base.:/(a::Dual, b::Dual) = Dual(a.val / b.val, (a.der * b.val - a.val * b.der) / b.val^2)
Base.sin(a::Dual) = Dual(sin(a.val), cos(a.val) * a.der)

# one promotion rule instead of a method for every (Dual, Int), (Float64, Dual), … pair
Base.convert(::Type{Dual{T}}, x::Real) where {T} = Dual(T(x), zero(T))
Base.promote_rule(::Type{Dual{T}}, ::Type{S}) where {T, S<:Real} = Dual{promote_type(T, S)}

derivative(f, x) = f(Dual(x, one(x))).der

f(x) = x^3 - 2x + sin(x)                    # plain code; `2x` is 2*x
newton(f, x; steps = 20) = (for _ in 1:steps; x -= f(x) / derivative(f, x); end; x)

derivative(f, 2.0)              # 3·2² − 2 + cos 2, compiled for Dual{Float64}
derivative(f, big"2.0")         # the same code, now compiled for Dual{BigFloat}
newton(f, 1.0)                  # a root of f, found by code that knows nothing about Dual
derivative.(f, [0.0, 1.0, 2.0]) # the trailing dot broadcasts over the vector
```

`f` was written for numbers and runs unchanged on `Dual`: `2x` is a call `*(::Int, ::Dual)`; the only matching method is Base's generic `*(::Number, ::Number)`, which promotes both sides to `Dual` through the one rule above and dispatches again, now to the `Dual` method. Each call with new argument types (`Dual{Float64}`, `Dual{BigFloat}`) is compiled separately, so the struct stays two unboxed floats in registers and the dispatch disappears from the machine code. In a single-dispatch or statically typed language the same extension needs either a wrapper hierarchy or access to `f`'s source; here a library of numbers and a library of algorithms that never heard of each other compose, which is how Julia's differential-equation, units, uncertainty and autodiff packages interoperate.

## What makes it different

### Dispatch on every argument

Every function is a *generic function*, a name with a table of *methods*; a call picks the most specific method for the types of all its arguments, and an unresolvable tie is an error. **(real, [manual: Methods](https://docs.julialang.org/en/v1/manual/methods/#man-ambiguities))**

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

The runtime rejected the call because neither method is more specific; nothing checks this before the call runs ([type-system](type-system.md#6-multiple-dispatch-and-specificity)).

### Generic code is compiled once per concrete type, and you can watch it

There are no templates and no `impl` blocks: an untyped function becomes a family of specialized native functions, one per argument-type tuple. Every compiler stage is printable. **(real, [devdocs: SSA IR](https://docs.julialang.org/en/v1/devdocs/ssair/))**

```julia
function foo(x)
    y = sin(x)
    if x > 5.0
        y = y + cos(x)
    end
    return exp(2) + y
end
# @code_typed foo(1.0)
CodeInfo(
1 ─ %1 = invoke Main.sin(x::Float64)::Float64
│   %2 = Base.lt_float(5.0, x)::Bool
└──      goto #3 if not %2
2 ─ %4 = invoke Main.cos(x::Float64)::Float64
└── %5 = Base.add_float(%1, %4)::Float64
3 ┄ %6 = φ (#2 => %5, #1 => %1)::Float64
│   %7 = Base.add_float(7.38905609893065, %6)::Float64
└──      return %7
) => Float64
```

Inference typed every value as `Float64`, resolved calls to direct `invoke`s and folded `exp(2)` to a constant; `@code_lowered`, `@code_llvm` and `@code_native` show the other stages ([metaprogramming](metaprogramming.md#4-staging-by-dispatch-and-specialization)).

### Speed depends on *type stability*, which you check by looking

A function is *type stable* when its result type follows from its argument types. Unstable code still runs, only slower, and `@code_warntype` points at the cause. **(real, [manual: Performance tips](https://docs.julialang.org/en/v1/manual/performance-tips/))**

```julia
julia> @noinline pos(x) = x < 0 ? 0 : x;     # returns Int or the input's type

julia> function f(x)
           y = pos(x)
           return sin(y*x + 1)
       end;

julia> @code_warntype f(3.2)
...
Locals
  y::Union{Float64, Int64}                   # printed in red: inference lost precision here
Body::Float64
```

Nothing was rejected; the fix (`zero(x)` instead of `0`) is found by reading the report. Turning inference off makes benchmarks 5.6× to 2151× slower ([type-system](type-system.md#7-type-stability-the-property-the-compiler-needs)).

### Types carry values: sizes, units and names live in type parameters

Any plain bits value (an integer, a symbol, a tuple of them) can be a type parameter, so sizes, physical units and record field names reach dispatch and code generation. **(real, [StaticArrays README](https://github.com/JuliaArrays/StaticArrays.jl) and [Unitful docs](https://juliaphysics.github.io/Unitful.jl/stable/))**

```julia
v1 = SVector(1, 2, 3)
size(typeof(v1)) == (3,)              # the length is part of the type: loops unroll

julia> 1u"kg" == 1000u"g"             # Quantity{T, Dimension, Units}: units in the type
true

julia> uconvert(°C, 212°F)
100//1 °C
```

When types are inferred the unit bookkeeping compiles away; adding metres to seconds is a `DimensionError` at run time, not at compile time ([arrays-and-dataframes](arrays-and-dataframes.md#5-sizes-and-units-in-types)).

### A dot fuses array expressions into one loop, by syntax

`f.(x)` broadcasts `f`; dotted operators and nested dot calls fuse into a single loop, and `.=` writes in place. **(real, [manual: Functions](https://docs.julialang.org/en/v1/manual/functions/#man-vectorized))**

```julia
julia> Y = [1.0, 2.0, 3.0, 4.0];
julia> X = similar(Y);       # pre-allocate output array
julia> @. X = sin(cos(Y))    # equivalent to X .= sin.(cos.(Y)): one loop, no temporaries
```

The manual calls fusion "a *syntactic guarantee*", not an optimization; GPU and sparse array types intercept the lazy expression tree to emit one kernel ([arrays-and-dataframes](arrays-and-dataframes.md#4-broadcasting-a-dsl-built-into-the-syntax)).

### Code is data, and macros rewrite it before compilation

The parser produces `Expr` trees; a macro is a function from trees to a tree, run at load time. `@assert` puts the condition's *source text* into its error, which a function could not do. **(real, [manual: Metaprogramming](https://docs.julialang.org/en/v1/manual/metaprogramming/))**

```julia
julia> macro assert(ex)
           return :( $ex ? nothing : throw(AssertionError($(string(ex)))) )
       end

julia> @assert 1 == 0
ERROR: AssertionError: 1 == 0
```

The same mechanism builds the ecosystem's DSLs: `@.`, JuMP's `@constraint(model, 6x + 8y >= 100)`, DataFramesMeta's `@transform(df, :c = :a + :b)` ([metaprogramming](metaprogramming.md#10-dsl-case-studies)).

### Functions can compute their own body from their argument types

A `@generated` function runs once per new type tuple, sees only the types, and returns the code to compile; here the tuple length `N` in the type unrolls the loop. **(real, manual: Metaprogramming)**

```julia
julia> @generated function sub2ind_gen(dims::NTuple{N}, I::Integer...) where N
           ex = :(I[$N] - 1)
           for i = (N - 1):-1:1
               ex = :(I[$i] - 1 + dims[$i] * $ex)
           end
           return :($ex + 1)
       end;

julia> sub2ind_gen_impl(Tuple{Int,Int}, Int, Int)   # the generator, called on types
:(((I[1] - 1) + dims[1] * (I[2] - 1)) + 1)
```

Generators must be pure, and the runtime detects only some violations: "the set of operations that should not be attempted in a generated function is unbounded" ([metaprogramming](metaprogramming.md#6-generated-functions-code-from-types)).

### Concurrency without `async` colouring, now with structured cancellation

Tasks are coroutines scheduled onto threads; I/O yields under the hood, so code stays in direct style. 1.14 adds cancellation scopes carried in a *scoped value* (a dynamically scoped binding inherited by child tasks). **(sketch)** after the [1.14 release notes](https://github.com/JuliaLang/julia/blob/master/HISTORY.md).

```julia
using Base.ScopedValues
const REQUEST_ID = ScopedValue("none")

handle(req) = @with REQUEST_ID => req.id begin
    @sync for part in req.parts          # 1.14: @sync scopes a cancellation source over its children
        Threads.@spawn process(part)     # each task sees REQUEST_ID[] == req.id
    end
end
```

Nothing in a signature says a function blocks, throws or spawns; data races are undefined behaviour ("If data-races are introduced, Julia is not memory safe") ([effects](effects.md#4-cancellation-new-in-114)).

### The surprise: a running program sees a frozen snapshot of its own methods

Code that defines new methods with `eval` does not see them until it returns to top level, because each task runs in a fixed *world age* (a counter of method-table versions). **(real, [manual: World age](https://docs.julialang.org/en/v1/manual/worldage/))**

```julia
julia> function f end

julia> begin
           Core.eval(@__MODULE__, :(f() = 1))
           f()
       end
ERROR: MethodError: no method matching f()
The applicable method may be too new: running in current world age 38452, while global world is 38453.
```

The rule is what lets the compiler optimize against the current method table while `eval`, Revise.jl and notebooks keep redefining it; `invokelatest(f)` crosses explicitly ([metaprogramming](metaprogramming.md#9-eval-and-world-age)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Generic code at close to C speed | Per-type-tuple specialization plus type inference through LLVM | Latency on first call ("time to first X"); precompile caches to amortize it |
| Libraries that compose without adapters | Open multiple dispatch: anyone can add a method to any function | Ambiguities and *type piracy* (methods on types and functions you do not own) found at run time; cached code invalidated when new methods load |
| Array, dataframe, units and optimization DSLs as plain packages | Macros over `Expr`, values in types, broadcast as a lazy tree | DSL mistakes (wrong column, wrong unit) surface when the code runs |
| An interactive, inspectable compiler | Every stage printable; the compiler is a Julia library | Its internals change every minor release; tools built on them track versions |
| No type annotations required | Types are for dispatch and layout, not checking | No static guarantee: `area("hi")` is a `MethodError` at run time |
| Native interop with C, Fortran and Python | `@ccall` with C-compatible `isbits` layout; PythonCall.jl | Raw pointers and data races are unchecked |

## Where it falls short

- No static type checker; JET.jl reuses inference but is neither sound nor complete ([type-system](type-system.md#10-what-static-checking-exists-jet)).
- No sum types or exhaustiveness checking; an abstract type plus subtypes stands in ([type-system](type-system.md#3-algebraic-data-there-are-no-sum-types)).
- Startup and first-call latency, mitigated by package images, still shape the workflow ([runtime](runtime.md#3-jit-latency-system-images-and-package-images)).
- Loading one package can invalidate and recompile another's cached code ([runtime](runtime.md#4-invalidation-and-world-age-in-the-compiler)).
- Standalone executables need fully type-stable code and remain experimental ([runtime](runtime.md#5-static-compilation---trim-and-juliac)).
- Data races are undefined behaviour and nothing detects them ([memory](memory.md#11-concurrency)).
- `@assume_effects`, `@inbounds` and `@generated` purity are trusted claims; a false one is undefined behaviour ([effects](effects.md#5-the-compilers-effect-analysis)).
- Macro hygiene is manual (`esc`) and its implementation is being replaced ([metaprogramming](metaprogramming.md#2-macros-and-hygiene)).

## Try reading this

A small module that parses request-latency lines and summarizes them per route, with a custom exception, keyword arguments, a do-block for the file, a generator building a `Dict` of named tuples, and a test set. **(sketch)**

```julia
module LatencyStats

using Statistics: mean, quantile
export Sample, summarize, parse_line

"""
    Sample(route, ms)

One request: the route it hit and how long it took.
"""
struct Sample
    route::String
    ms::Float64
end

struct ParseFailure <: Exception
    line::String
end
Base.showerror(io::IO, e::ParseFailure) = print(io, "cannot parse: ", repr(e.line))

function parse_line(line::AbstractString)
    parts = split(line, ',')
    length(parts) == 2 || throw(ParseFailure(line))
    ms = tryparse(Float64, strip(parts[2]))      # nothing on failure, not an exception
    isnothing(ms) && throw(ParseFailure(line))
    return Sample(strip(parts[1]), ms)
end

function summarize(samples::AbstractVector{Sample}; q = 0.95)
    byroute = Dict{String, Vector{Float64}}()
    for s in samples
        push!(get!(byroute, s.route, Float64[]), s.ms)
    end
    return Dict(r => (n = length(v), mean = mean(v), p = quantile(v, q))
                for (r, v) in byroute)
end

# a second method of the same function, chosen when the argument is a path
summarize(path::AbstractString; kw...) =
    open(path) do io                             # closed even if parse_line throws
        summarize([parse_line(l) for l in eachline(io) if !isempty(l)]; kw...)
    end

end # module

using Test, .LatencyStats

@testset "LatencyStats" begin
    @test parse_line("/a, 12.5") == Sample("/a", 12.5)
    @test_throws LatencyStats.ParseFailure parse_line("garbage")
    stats = summarize([Sample("/a", 10.0), Sample("/a", 30.0), Sample("/b", 5.0)])
    @test stats["/a"].n == 2
    @test stats["/a"].mean ≈ 20.0                # ≈ is isapprox, typed as \approx<tab>
end
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code: literals, functions, types, macros, broadcasting, indexing, 1.14 additions |
| [assessment](assessment.md) | The research verdict: status, what to take and leave, open questions, sources |
| [type-system](type-system.md) | The type lattice, invariance, `Union`, `UnionAll`, values in types, dispatch and specificity, type stability, JET, undecidable subtyping |
| [metaprogramming](metaprogramming.md) | `Expr`, macros and hygiene, string macros, `@generated`, constant propagation, compiler plugins, reflection, `eval` and world age, DSL case studies |
| [arrays-and-dataframes](arrays-and-dataframes.md) | Indexing, views vs copies, broadcasting internals, StaticArrays, units, Tables.jl, DataFrames.jl, what static typing of them would need |
| [effects](effects.md) | Exceptions, tasks, channels, threads, scoped values, 1.14 cancellation, the compiler's inferred effect lattice |
| [runtime](runtime.md) | The compilation pipeline, JIT latency and caches, invalidation, `--trim`/JuliaC, targets, closure serialization, FFI |
| [memory](memory.md) | The GC, inline `isbits` layout, escape analysis, closures and boxes, finalizers, six small memory tasks |
| [verification](verification.md) | Tests, inference-based checks, formal models of subtyping and world age, unchecked assertions |
| [tooling](tooling.md) | Pkg, manifests and registries, the REPL and Revise, JETLS, editions, the stability policy |
