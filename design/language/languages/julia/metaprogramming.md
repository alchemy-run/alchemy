# Julia: metaprogramming

Julia exposes code as data at every stage of its pipeline, and each stage has its own hook: **macros** rewrite the parsed expression tree (`Expr`) before anything else runs; **`@generated` functions** compute a method body from the *types* of the arguments when the method is first specialized; **constant propagation and effect annotations** let ordinary calls run at compile time; **compiler plugins** (custom abstract interpreters, overlay method tables) rewrite typed IR; and **`eval`** adds code at run time under a precise visibility rule, *world age*. Underneath all of it is the most important staging mechanism, which needs no syntax: **every generic function is compiled separately for each concrete tuple of argument types**, so dispatch on types acts as a partial evaluator. The ecosystem's DSLs (broadcast fusion, DataFramesMeta, JuMP, ModelingToolkit, Zygote/Enzyme) are built on these hooks. There is no static type checking anywhere in this tower, which is the main thing a typed language would have to add. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. Code as data: `Expr`, `Symbol`, quoting

The parser produces `Expr` objects: a `head` symbol plus an `args` vector of symbols, literals and nested `Expr`s. It is an S-expression in Julia clothing. **(real, [manual: Metaprogramming](https://docs.julialang.org/en/v1/manual/metaprogramming/))**

```julia
julia> ex1 = Meta.parse("1 + 1")
:(1 + 1)

julia> ex1.head
:call

julia> ex1.args
3-element Vector{Any}:
  :+
 1
 1

julia> Meta.show_sexpr(Meta.parse("(4 + 4) / 2"))
(:call, :/, (:call, :+, 4, 4), 2)
```

`:(…)` and `quote … end` quote code; `$x` splices a value or expression in ("interpolation"); `$(xs...)` splices a list. **(real, manual)**

```julia
julia> a = 1;
julia> ex = :($a + b)
:(1 + b)

julia> args = [:x, :y, :z];
julia> :(f(1, $(args...)))
:(f(1, x, y, z))
```

Two consequences matter for a design. First, the tree is **untyped and unscoped**: `:b` is just a symbol, resolved when the expression is evaluated, in whatever module evaluates it. Second, expressions built by code can contain **arbitrary run-time values** (not only literals), so a quoted tree can carry a closure, an array or a type object directly. The manual's distinction: "the value of the *variable* `a` at expression construction time is used as an immediate value … the *symbol* `:b` is … resolved by looking up the value of the variable `b`" at evaluation time.

`QuoteNode` quotes without interpolation; nested quotes need `$$x` to interpolate from the outer level. The parser is JuliaSyntax.jl (default since 1.10), which also keeps a lossless green tree with byte positions; `Expr` is what macros see.

## 2. Macros and hygiene

A macro is a function from expressions to an expression, run when the enclosing top-level form is lowered, before the code is compiled. It receives syntax, never values, plus two implicit arguments: `__source__` (a `LineNumberNode`) and `__module__`. **(real, manual)**

```julia
julia> macro twostep(arg)
           println("I execute at parse time. The argument is: ", arg)
           return :(println("I execute at runtime. The argument is: ", $arg))
       end

julia> ex = macroexpand(Main, :(@twostep :(1, 2, 3)) );
I execute at parse time. The argument is: :((1, 2, 3))
```

`@assert` shows what a function cannot do: it puts the *source text* of the condition into the error. **(real, manual)**

```julia
julia> macro assert(ex)
           return :( $ex ? nothing : throw(AssertionError($(string(ex)))) )
       end

julia> @assert 1 == 0
ERROR: AssertionError: 1 == 0
```

Macros are generic functions too, so they dispatch, but on the **syntax** they receive: `@m 2` hits a method for `::Int`, `@m x` does not, even when `x == 2`.

### Hygiene: rename locals, resolve globals at the definition site, `esc` to opt out

Julia's hygiene is a renaming pass over the macro's output. Variables assigned in the result are renamed with `gensym`; free variables are resolved in the **macro's** module; anything wrapped in `esc(...)` is left alone and resolved at the **call site**. The manual's `@time` case:

```julia
macro time(ex)                       # (real, manual, abridged)
    return quote
        local t0 = time_ns()         # renamed: cannot clash with the user's t0
        local val = $(esc(ex))       # user code: resolved where @time is called
        local t1 = time_ns()         # time_ns: resolved in the macro's module
        println("elapsed time: ", (t1-t0)/1e9, " seconds")
        val
    end
end
```

Forgetting `esc` silently makes user code refer to the macro module's bindings; deliberate `esc(:(x = 0))` writes a user variable. The manual is blunt: "Getting the hygiene rules correct can be a formidable challenge." The current implementation (the "legacy scope resolution" written in femtolisp) is being replaced. 1.13 added a `legacyscope` keyword to `macroexpand` because "The legacy scope resolution code has known design bugs and will be disabled by default in a future version", and **JuliaLowering.jl** (in the main repo, "not active by default yet") aims to "Bring automatic hygiene to Julia macros" and keep provenance down to byte offsets through lowering.

### Editions and macros (1.14)

1.14 lets each package choose a syntax edition (`julia.edition = "1.14"` in `Project.toml`); the edition is attached to parsed AST nodes so a macro can tell which syntax it was given. The manual notes that this part "require[s] hygienic macros, which are not present in edition 1.14" ([tooling](tooling.md#7-stability-policy-and-editions)).

## 3. String macros: embedded syntax

`r"…"` is not built into the parser: a prefixed string literal `x"…"` calls the macro `@x_str` with the raw string. The macro runs once at compile time, so a regex is compiled once, not per loop iteration. **(real, manual)**

```julia
macro r_str(p)
    Regex(p)
end
```

The same mechanism gives `b"…"` (bytes), `raw"…"`, `html"…"`, `L"…"` (LaTeX in plots), `u"m/s"` (units, [arrays-and-dataframes](arrays-and-dataframes.md#5-sizes-and-units-in-types)) and command literals `` `…` `` (`@cmd`). A string macro can parse any language and return code, so an `sql"…"` macro could validate SQL and emit a prepared statement; it sees only the string and the module, not the types of interpolated values. **(sketch)**

```julia
macro sql_str(s)
    ast = MySQLParser.parse(s)             # runs at macro-expansion time; syntax errors fail the load
    :(PreparedQuery($(QuoteNode(ast))))    # the parsed tree is embedded in the code as a constant
end
users = run(db, sql"SELECT id, name FROM users WHERE age > 21")
```

## 4. Staging by dispatch and specialization

The main staging mechanism is not a syntax. When a generic function is called with a new tuple of concrete argument types, the compiler infers types through the body, inlines and devirtualizes calls whose targets are now known, and emits LLVM IR for that **method instance**. The manual: "Julia will compile `mysum` twice, once for `x::Int, y::Int` and again for `x::Float64, y::Float64`." The devdocs' SSA example shows constant folding inside a specialization (`exp(2)` became `7.38905609893065`). **(real, [devdocs: SSA IR](https://docs.julialang.org/en/v1/devdocs/ssair/))**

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

Because types can carry values (`Val{3}`, `SVector{3}`, `NamedTuple{(:a,:b)}`), specialization doubles as partial evaluation: code written as recursion over a tuple's type unrolls into straight-line code. The manual's recursive `sub2ind_rec` over `Tuple{Integer, Vararg{Integer}}` is an example: each recursive call has a shorter tuple type, so each is a different method instance and the whole recursion inlines.

The heuristics that stop specialization are part of the language's cost model. Julia does **not** specialize on `Type`, `Function` and `Vararg` arguments that are only passed through; adding a type parameter forces it. **(real, manual: Performance tips)**

```julia
f_func(f, num) = ntuple(f, div(num, 2))                       # does not specialize on f
h_func(h::H, num) where {H} = ntuple(h, div(num, 2))          # does
f_vararg(x::Int...) = tuple(x...)                             # does not specialize on the count
g_vararg(x::Vararg{Int, N}) where {N} = tuple(x...)           # does
```

| | C++ templates / Rust generics | Julia specialization |
| --- | --- | --- |
| When | Ahead of time, for every instantiation the program names | On first call with a new concrete type tuple (JIT), or during precompilation for traced calls |
| Checked before instantiation | C++ no (concepts optional), Rust yes (trait bounds) | No |
| Escape to dynamic | `dyn`/virtual | Automatic: if inference fails, the call becomes a dynamic dispatch |
| New instances at run time | No | Yes, any time, which is why invalidation exists ([runtime](runtime.md#4-invalidation-and-world-age-in-the-compiler)) |

## 5. Values in types, `Val`, and constant propagation

Because plain bits values can be type parameters, a value lifted into a type becomes a compile-time constant for every specialization that sees it. `ntuple(f, Val(3))` builds a 3-tuple with no loop, because `3` is in the type. **(sketch)**

```julia
ntuple(i -> i^2, Val(3))     # (1, 4, 9): unrolled; the length is a type parameter
ntuple(i -> i^2, 3)          # same value; the length is a run-time Int, result type not inferred exactly
```

Without `Val`, **constant propagation** often reaches the same result: inference re-analyzes a call with known constant arguments when it judges that worthwhile. `Base.@constprop :aggressive` asks for it. For the compiler to *run* a call at compile time ("concrete evaluation"), it must prove the call `:foldable` (consistent, effect-free, terminating, no UB). Users can assert what it cannot prove. **(real, `@assume_effects` docstring)**

```julia
julia> Base.@assume_effects :terminates_locally function fact(x)
           res = 1
           0 ≤ x < 20 || error("bad fact")
           while x > 1
               res *= x
               x -= 1
           end
           return res
       end

julia> code_typed() do
           fact(12)
       end |> only
CodeInfo(
1 ─     return 479001600
) => Int64
```

This is compile-time execution with no separate language and no `comptime` keyword: the call was folded because the loop was promised to terminate. The promise is unchecked: "Improper use of this macro causes undefined behavior (including crashes, incorrect answers, or other hard to track bugs)." The effect lattice itself is on [effects](effects.md#5-the-compilers-effect-analysis).

## 6. `@generated` functions: code from types

A generated function's body runs **at specialization time**, sees only the argument **types** (bound to the argument names), and returns an expression that becomes the method body for those types. The result is cached per specialization. **(real, manual)**

```julia
julia> @generated function foo(x)
           Core.println(x)
           return :(x * x)
       end

julia> x = foo(2); # note: output is from println() statement in the body
Int64

julia> foo(4)      # same type: generator not re-run
16
```

The manual's realistic example unrolls an index computation over the tuple length `N`, which is in the type. **(real, manual)**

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

`Base` uses this for record operations: `merge` on named tuples computes the merged field names and types from the two input *types* and emits a constructor call. **(real, `base/namedtuple.jl`)**

```julia
function merge(a::NamedTuple{an}, b::NamedTuple{bn}) where {an, bn}
    if @generated
        names = merge_names(an, bn)
        types = merge_types(names, a, b)
        vals = Any[ :(getfield($(sym_in(names[n], bn) ? :b : :a), $(QuoteNode(names[n])))) for n in 1:length(names) ]
        :( _new_NamedTuple(NamedTuple{$names,$types}, ($(vals...),)) )
    else
        merge_fallback(a, b, an, bn)
    end
end
```

That is a **derived structural type computed by an ordinary function over field-name tuples**: the closest Julia comes to TypeScript's `A & B` / `Omit<A, K>` (`structdiff` is the `Omit`). It is evaluated at run time per type, not checked statically.

### Restrictions

Generators run inside type inference, so they must be pure. The manual's list: they "can only read global constants, and cannot have any side effects", may call only functions defined *before* the generator (world age, §9), "cannot define a closure or generator", must not take locks, cache pointers or interact with `Core.Compiler`. Enforcement is partial: "the set of operations that should not be attempted in a generated function is unbounded, and the runtime system can currently only detect a subset". The manual's own counter-example, nondeterministic output, makes "*the behavior of all subsequent code*" undefined.

### Optionally generated

`if @generated … else … end` gives the compiler two implementations, and it "will use it if convenient, but otherwise may choose to use the normal implementation instead." The manual recommends this form because purely generated functions "might be impossible to statically compile" ([runtime](runtime.md#5-static-compilation---trim-and-juliac)). The two branches must behave identically, which nothing checks.

## 7. Compiler plugins: abstract interpreters and overlay method tables

The compiler is written in Julia (`Compiler/src/`), runs inside the process, and is parameterized by an `AbstractInterpreter`. A package can subclass it to change inference, optimization or which methods calls resolve to. Since 1.12, the `Compiler` stdlib can be swapped for a custom implementation (the `Compiler/README.md`: "switching to a custom compiler implementation is supported only from Julia v1.12 onwards").

**Overlay method tables** redirect specific methods during a custom compilation without touching the global table. GPU compilers use this to replace CPU-only methods (exceptions, `sin` via libm) with device versions. **(real, `Base.Experimental.@overlay` docstring)**

```julia
callx(::Real) = :real
@overlay SOME_OVERLAY_MT callx(::Real) = :overlay_real
callx(::Float64) = :float64

# some overlay callsite
let x::Float64
    callx(x) #> :overlay_real
end
```

The overlay is consulted *before* the global table, so the overlay method wins even over a more specific global one. Inference tracks whether a call may hit an overlay (the `:nonoverlayed` effect bit) so that results computed with the native table are not reused unsoundly.

**IR-level transforms.** Earlier generations of tools (Cassette.jl's "overdubbing": "dynamically injecting code transformation passes into Julia's just-in-time (JIT) compilation cycle", and IRTools.jl) were built on `@generated` functions that return transformed lowered code. Zygote.jl, a source-to-source reverse-mode AD ("Zygote hooks into Julia's compiler, and generates the backwards pass for you – as if you had written it by hand"), is in this family. Its README lists the limit that matters: "Mutation and exception handling are currently not supported." Enzyme.jl takes the other route and differentiates **LLVM IR after Julia's optimizations** ("automatic differentiation (AD) of statically analyzable LLVM"), so it handles mutation and works across languages that compile to LLVM. **(real, READMEs)**

```julia
julia> using Zygote
julia> f(x) = 5x + 3
julia> f(10), f'(10)
(53, 5.0)

using Enzyme, Test
f1(x) = x*x
@test first(autodiff(Reverse, f1, Active(1.0))[1]) ≈ 2.0
```

| Hook | Sees | Runs | Used by |
| --- | --- | --- | --- |
| Macro | Untyped `Expr` | Lowering of the enclosing top-level form | DSL syntax (JuMP, DataFramesMeta, `@.`) |
| `@generated` | Argument types | First specialization per type tuple (inside inference) | `NamedTuple` ops, StaticArrays, old Cassette/Zygote |
| Constant propagation + effects | Typed IR with constants | Inference | Folding `fact(12)`, `Val`-free unrolling |
| `AbstractInterpreter` / overlays | Typed IR, method tables | Custom compilation pipeline | GPU compilers, JET, Enzyme's front end |
| LLVM passes | LLVM IR | Codegen | Enzyme |
| `eval` | `Expr` | Run time, at top level | Code generation loops, REPL, notebooks |

## 8. Reflection on every stage

The whole pipeline is inspectable from the REPL, and each stage is also a function returning data. **(sketch, API names from `base/reflection.jl` and the manual)**

```julia
fieldnames(Point)                 # (:x, :y)
fieldtypes(Point{Float64})        # (Float64, Float64)
methods(+)                        # all ~180+ methods of +, with file/line
@which 1 + 2.0                    # the method dispatch would pick
Meta.@lower f(x) .+ 1             # lowered code: broadcast turned into Broadcast.broadcasted calls
@code_lowered f(1)                # untyped lowered IR (CodeInfo)
@code_typed f(1)                  # inferred, optimized SSA IR
@code_llvm f(1)                   # LLVM IR for this specialization
@code_native f(1)                 # machine code
Base.return_types(f, (Int,))      # inferred return types without running
Base.infer_effects(f1, (Int,))    # the effect bits (next block)
```

The effect query from the docstring. **(real, `Base.infer_effects` docstring)**

```julia
julia> f1(x) = x * 2;
julia> Base.infer_effects(f1, (Int,))
(+c,+e,+re,+n,+t,+s,+m,+u,+o,+r)

julia> f2(x::Int) = x * 2;
julia> Base.infer_effects(f2, (Integer,))
(+c,+e,+re,!n,+t,+s,+m,+u,+o,+r)      # :nothrow lost: an Integer that is not an Int hits a MethodError
```

**What survives at run time.** In a normal Julia process, everything: types are first-class values (`typeof(x)`, `T.parameters`, `fieldnames`), method tables are queryable, and the lowered source of every method is kept (compressed) so it can be re-inferred. Closures are ordinary structs whose field names are the captured variables ([memory](memory.md#7-closures)). What does **not** survive is the original surface syntax of a function body (lowered code only, with line numbers), and in a `--trim`med executable IR is usually stripped ("It typically makes sense to strip the IR from a trimmed image"), and reflection that would require compiling new code is unavailable.

## 9. `eval` and world age

`eval(expr)` evaluates at the **top level of a module**, never in a local scope, which is what lets local code be optimized. Defining methods at run time raises a global **world age** counter; each task runs in a fixed world and sees only methods that existed when that world began. A new world becomes visible at top-level statement boundaries, after definitions, or explicitly. **(real, [manual: World age](https://docs.julialang.org/en/v1/manual/worldage/))**

```julia
julia> function f end

julia> begin
           @show (Int(Base.get_world_counter()), Int(Base.tls_world_age()))
           Core.eval(@__MODULE__, :(f() = 1))
           @show (Int(Base.get_world_counter()), Int(Base.tls_world_age()))
           f()
       end
(Int(Base.get_world_counter()), Int(Base.tls_world_age())) = (38452, 38452)
(Int(Base.get_world_counter()), Int(Base.tls_world_age())) = (38453, 38452)
ERROR: MethodError: no method matching f()
The applicable method may be too new: running in current world age 38452, while global world is 38453.
```

`invokelatest(f)` runs one call in the newest world. The invariant this buys: "Julia may assume that the world age does not change within the execution of an ordinary function … This is the key invariant that allows Julia to optimize based on the current state of its global data structures, while still having the well-defined ability to change these data structures." Since 1.12 the rule also covers **bindings** (constants, types, imports), so redefining a `struct` is allowed and old instances print as `@world(MyStruct, 38452:38455)(1)`. Tasks capture the world age of their creation; so do opaque closures (`Base.Experimental.@opaque`).

The 2020 paper formalized this (calculus "Juliette") and measured use: of 4,011 registered packages, "only 49% of packages bypass world age" was the abstract's headline; the body gives the bounds as 186 to 360 packages possibly affected, with 71 using `invokelatest`. **(real, Belyakova et al. OOPSLA 2020)**

For a three-stage language (compile / deploy / run), world age is a worked answer to "code defined by a later stage must not change the meaning of already-compiled code in an earlier one": each stage runs against a snapshot, and crossing into newer definitions is explicit.

## 10. DSL case studies

### Broadcast fusion: syntax that builds a lazy tree

`f.(x)` and `.+` are lowered into nested `Broadcast.broadcasted` calls, which by default build a lazy `Broadcasted` tree; the outermost `copy`/`copyto!` (or `.=`) materializes it in one loop. The manual: "This loop fusion is not a compiler optimization that may or may not occur, it is a *syntactic guarantee*." Types intercept any node by dispatching on `broadcasted(::Style, f, args...)`, or the whole tree via `copyto!(dest, ::Broadcasted{MyStyle})`. Ranges use this to negate without allocating. **(real, manual: Interfaces)**

```julia
broadcasted(::DefaultArrayStyle{1}, ::typeof(-), r::OrdinalRange) = range(-first(r), step=-step(r), length=length(r))
```

Full mechanics, styles and output selection are on [arrays-and-dataframes](arrays-and-dataframes.md#4-broadcasting-a-dsl-built-into-the-syntax).

### DataFramesMeta: column symbols as variables

Macros rewrite `:a + :b` into a column-wise function plus the `source => fun => target` pairs DataFrames.jl accepts; `$var` refers to a column named by a variable. **(real, [DataFramesMeta docs](https://juliadata.org/DataFramesMeta.jl/stable/))**

```julia
df = DataFrame(a = [1, 2], b = [3, 4]);

# With DataFrames
transform(df, [:a, :b] => ((x, y) -> x + y) => :c)

# With DataFramesMeta
@transform(df, :c = :a + :b)

x_thread = @chain df begin
    @transform(:y = 10 * :x)
    @subset(:a .> 2)
    @by(:b, :meanX = mean(:x), :meanY = mean(:y))
    @orderby(:meanX)
    @select(:meanX, :meanY, :var = :b)
end
```

Column names are checked when the code runs, not when it compiles: `:agee` is an `ArgumentError` at run time. Query.jl ("heavily inspired by LINQ") is the older LINQ-style macro DSL.

### JuMP: algebraic modelling macros

`@variable`, `@constraint` and `@objective` parse the mathematical expression at macro-expansion time and build solver data structures, avoiding temporaries for long sums. **(real, [JuMP getting started](https://jump.dev/JuMP.jl/stable/tutorials/getting_started/getting_started_with_JuMP/))**

```julia
using JuMP
import HiGHS
model = Model(HiGHS.Optimizer)
@variable(model, x >= 0)
@variable(model, 0 <= y <= 3)
@objective(model, Min, 12x + 20y)
@constraint(model, c1, 6x + 8y >= 100)
@constraint(model, c2, 7x + 12y >= 120)
optimize!(model)
value(x)          # ≈ 15
value(y)          # ≈ 1.25
```

"The macro creates a new Julia object, `x`, in the current scope", which is the hygiene opt-out (`esc`) used on purpose.

### ModelingToolkit: symbolic programs compiled to code

ModelingToolkit (on Symbolics.jl) builds equations as symbolic expressions at run time, simplifies them (index reduction, structural simplification), and then *generates Julia code* (functions, Jacobians) that is compiled by `eval`-like machinery. **(real, [ModelingToolkit README](https://github.com/SciML/ModelingToolkit.jl))**

```julia
using ModelingToolkit
using ModelingToolkit: t_nounits as t, D_nounits as D

@parameters σ ρ β
@variables x(t) y(t) z(t)
eqs = [
    D(D(x)) ~ σ * (y - x),
    D(y) ~ x * (ρ - z) - y,
    D(z) ~ x * y - β * z,
]
@mtkcompile sys = System(eqs, t)
prob = ODEProblem(sys, sim_cond, tend; jac = true)    # generated Jacobian
```

This is staging in the "collapsing towers" sense: a symbolic model (data) is turned into specialized native code at run time. Generated functions are typically created with RuntimeGeneratedFunctions.jl so that they do not hit world-age errors (unverified in this reading).

## 11. Limits

| Limit | Consequence |
| --- | --- |
| No types in macros | DSL macros cannot check column names, units or dimensions; errors arrive at run time |
| Hygiene by renaming, `esc` by hand | Easy to capture the wrong binding; replacement (JuliaLowering) not yet default |
| `@generated` purity by contract | Undefined behaviour if broken; hard to statically compile |
| Unchecked `@assume_effects`, `@inbounds` | Optimizations based on false claims are UB |
| Compiler internals change every release | JET supports Julia 1.12–1.14 only; Cassette-era tools broke as IR changed |
| Specialization explosion | Each new `Val`/size/closure type is a new compile; latency and code size |
| No static check that two branches of `if @generated` agree | Divergence possible |

## 12. Scorecard

| Goal | Julia | Why |
| --- | --- | --- |
| Dependent types | **None** | Values in type parameters (`SVector{3}`, `Val{n}`) give indices without any checking or type-level proof |
| Mapped types | **Partial (run time)** | `NamedTuple{names, types}` can be computed by ordinary functions inside `@generated` (`merge`, `structdiff`); nothing static, no mapping over a declared `struct`'s fields except by `fieldnames` + `@eval` |
| Runtime type reflection | **Strong** | Types are first-class values; `typeof`, `fieldnames`, `fieldtypes`, `T.parameters`, `methods`, subtyping (`<:`) available at run time |
| Runtime code reflection | **Strong** | `Expr` for macros and `eval`; lowered, typed, LLVM and native code of any method on request; source text only via files and line numbers |
| Literal types | **Partial** | Bits values and symbols as type parameters, `Val`; no singleton string types; misuse is a performance trap |
| Derived structural types | **Partial** | `NamedTuple` and `Tuple` types can be derived by functions; structs are nominal and generated by macros (`@kwdef`, `@eval`) |

## What to take (as options)

| Idea | What it gives | What it costs |
| --- | --- | --- |
| Specialization per concrete type tuple as the staging mechanism | Generic code at native speed without a template language | Latency, invalidation, a performance model users must learn |
| Hooks at every stage (syntax, types, typed IR, LLVM IR, run time) | AD, GPU, symbolic and optimization DSLs as libraries | Each hook needs its own safety rules; most are unchecked in Julia |
| `@generated` with a non-generated fallback | Type-directed code generation that still has a plain semantics | Two implementations to keep equal; an option is to require a proof they agree |
| World age | A precise, testable rule for code that defines code | Users meet "method too new" errors; needs an explicit escape (`invokelatest`) |
| Effects inferred to decide compile-time evaluation | Compile-time execution without a `comptime` keyword | Unchecked user assertions are UB; an option is proof obligations instead |
| Broadcast as a lazy expression tree with syntactic fusion | Composable array/dataframe DSLs without temporaries | Fusion boundaries must be learned |
| String macros as embedded-language hooks | `r"…"`, units, SQL parsed once at compile time | Macros see only strings, not types |

## What to leave (as options)

| Julia choice | Why it may not fit |
| --- | --- |
| Untyped `Expr` and hand-written hygiene | A typed language can offer typed quotes and checked hygiene (Scala 3, Lean) |
| Purity of generators by contract | A dependently typed language can demand totality and well-typedness of generated code |
| DSL errors at run time | Column names and units can be literal types checked statically |
| Compiler internals as the plugin API | Unstable; an option is a small, specified IR for plugins |

## Questions it raises

1. **Can specialization replace a separate `comptime` language?** Julia gets loop unrolling, record operations and constant folding from types-carrying-values plus inference. A dependently typed language has the same information in its types; is a Julia-style "specialize on concrete indices" pass enough for the native backend?
2. **What is the typed version of `@generated`?** A function from types (or type codes) to well-typed terms, total, checked once, with the fallback as its specification.
3. **World age for deploy time.** Should deploy-stage definitions (resources, bindings) be visible to runtime closures only through a snapshot, as world age does for `eval`?
4. **Effect analysis for optimization vs effect types for semantics.** Julia's `:consistent`/`:effect_free`/`:terminates` are exactly the facts a verifier needs; can declared effect rows and an optimizer's effect lattice be one thing?

## Sources

- Julia manual (`doc/src/manual/`, https://docs.julialang.org/en/v1/manual/): `metaprogramming.md` (read in full: `Expr`, quoting, interpolation, `QuoteNode`, `eval`, macros, hygiene, macro dispatch, code generation, string literals, `@generated`, optionally generated), `worldage.md` (in full), `methods.md` (specialization), `performance-tips.md` (specialization heuristics, `Val`), `functions.md` (dot syntax, fusion), `interfaces.md` (broadcasting), `editions.md`.
- Developer docs: `ssair.md` (typed IR example), `eval.md` (pipeline), `functions.md` (closures as structs, compiler-efficiency heuristics), `EscapeAnalysis.md`.
- Source: `base/expr.jl` (`@assume_effects` docstring, `@constprop`), `base/reflection.jl` (`infer_effects`, `code_typed`, `return_types`), `base/experimental.jl` (`@overlay`), `base/opaque_closure.jl`, `base/namedtuple.jl` (`merge`, `structdiff`), `Compiler/src/types.jl` (`AbstractInterpreter`, `method_table`), `Compiler/src/methodtable.jl` (`OverlayMethodTable`), `Compiler/README.md`, `JuliaLowering/README.md`; `HISTORY.md` (1.13 `legacyscope`, 1.14 editions).
- Belyakova, Chung, Gelinas, Nash, Tate, Vitek, "World Age in Julia: Optimizing Method Dispatch in the Presence of Eval", OOPSLA 2020, https://arxiv.org/abs/2010.07516 : Juliette calculus, corpus numbers.
- Cassette.jl README, https://github.com/JuliaLabs/Cassette.jl ; Zygote.jl README, https://github.com/FluxML/Zygote.jl ; Enzyme.jl README, https://github.com/EnzymeAD/Enzyme.jl : descriptions and examples.
- DataFramesMeta.jl docs, https://juliadata.org/DataFramesMeta.jl/stable/ ; Query.jl README, https://github.com/queryverse/Query.jl ; JuMP getting started, https://jump.dev/JuMP.jl/stable/tutorials/getting_started/getting_started_with_JuMP/ ; ModelingToolkit README, https://github.com/SciML/ModelingToolkit.jl .
- Not read: the Cassette/IRTools papers, the Zygote paper (arXiv 1810.07951) and Enzyme papers beyond their READMEs; "Abstraction without regret in computer algebra systems" was not located. Claims about how GPU compilers use overlays and about RuntimeGeneratedFunctions come from general knowledge.
