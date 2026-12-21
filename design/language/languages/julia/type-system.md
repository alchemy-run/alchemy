# Julia: type system

Julia's types are a **dynamic, nominal lattice** used for two things only: choosing which method runs (multiple dispatch) and telling the compiler what memory layout and code to generate. Nothing is checked before a program runs; a type annotation is a run-time assertion or a dispatch filter. The lattice is still unusually rich for a dynamic language: parametric types (invariant), covariant tuples, finite unions, bounded existential types (`UnionAll`, written `where`), singleton types for every type (`Type{T}`), and *values* as type parameters (`Array{Float64,2}`, `Val{3}`, `NamedTuple{(:a,:b)}`). Its subtyping relation was formalized in 2018 and proved **undecidable** in 2024. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. Values and data

Every value has exactly one concrete type, available at run time with `typeof`. Concrete types are *final*: they have no subtypes. Only abstract types have subtypes, and abstract types have no fields. **(real, [manual: Types](https://docs.julialang.org/en/v1/manual/types/))**

```julia
abstract type Number end
abstract type Real          <: Number end
abstract type AbstractFloat <: Real end
abstract type Integer       <: Real end
abstract type Signed        <: Integer end

struct Point{T}            # immutable composite type ("struct")
    x::T
    y::T
end
mutable struct Counter     # mutable: has identity, can be updated in place
    n::Int
end
```

An immutable `struct` is a value: two instances with equal fields are indistinguishable under `===` ("egal"). A `mutable struct` has identity: two instances are `===` only if they are the same object. That distinction drives memory layout ([memory](memory.md#2-where-values-live)).

`Any` is the top of the lattice and `Union{}` the bottom. **Mutually recursive struct types** need the 1.14 `typegroup` block, because top-level code is procedural. **(real, manual: Types, "Mutually Recursive Types")**

```julia
julia> typegroup
           struct Node
               edges::Vector{Edge}
           end
           struct Edge
               from::Node
               to::Node
           end
       end

julia> fieldtype(Node, :edges)
Vector{Edge} (alias for Array{Edge, 1})
```

## 2. Numbers and text

Numbers are a type hierarchy with machine types at the leaves (`Int8`…`Int128`, `UInt*`, `Float16/32/64`, `Bool`), plus `BigInt`, `BigFloat`, `Rational{T}`, `Complex{T}` and irrationals (`π`). Integer arithmetic **wraps** on overflow; 1.14 added explicit wrapping operators so that a future release can check the plain ones. **(real, 1.14 release notes)**

```
* Introduced explicitly wrapping arithmetic operators `+%`, `-%`, `*%` to annotate arithmetic operations
  that are semantically safe to wrap/overflow. Their behavior is currently identical to the default `+`, `-`, `*`
  operators. However, in a future version, there may be opt-in support to detect unannotated wrapping
  in the default operators ([#50790]).
```

Mixed arithmetic goes through **promotion**: `promote_rule` methods declare the common type of two types, and `+(x::Number, y::Number) = +(promote(x, y)...)` converts both operands before dispatching again (§5). There are no implicit conversions outside promotion and declared-type assignment.

`String` is immutable UTF-8 bytes indexed by **byte** offset; invalid UTF-8 is representable (`Base.ismalformed`). 1.14 added `StringView` (a string over any byte vector).

## 3. Algebraic data: there are no sum types

Julia has product types (`struct`, tuples, named tuples) but no tagged unions or `enum` with payloads. A sum type is written as an abstract type plus subtypes, or as a `Union`. Exhaustiveness is not checked. **(sketch)**

```julia
abstract type Shape end
struct Circle <: Shape; r::Float64; end
struct Square <: Shape; s::Float64; end

area(c::Circle) = π * c.r^2
area(s::Square) = s.s^2
# area(::Triangle) missing → MethodError at run time, not a compile error
```

`@enum` gives integer-backed enumerations without payloads. Packages (SumTypes.jl, Moshi.jl) add closed sums with pattern matching through macros.

## 4. Unions, singletons and literal types

`Union{A, B}` is a finite, unordered set union of types. `Nothing` (`nothing`) and `Missing` (`missing`) are singleton types, so `Union{T, Nothing}` plays the role of an optional and `Union{T, Missing}` the role of a nullable data cell ([arrays-and-dataframes](arrays-and-dataframes.md#7-tablesjl-and-dataframesjl)). Small unions of bits types are stored inline with a tag byte ([memory](memory.md#2-where-values-live)).

Every type `T` has a **singleton kind** `Type{T}` whose only instance is `T`, which lets methods dispatch on types passed as values. **(real, manual: Types, "`Type{T}` type selectors")**

```julia
julia> isa(Float64, Type{Float64})
true

julia> isa(Real, Type{Float64})
false
```

1.14 fixed a long-standing soundness hole in how `Type{T}` relates to the kinds (`DataType`, `UnionAll`, …). **(real, 1.14 release notes)**

```
* `Type{T} <: S` now holds only if every type `==` to `T` is an instance of `S`, fixing a
  long-standing soundness hole where e.g. `Type{Int} <: DataType` held even though types like
  `Tuple{S} where S<:Int` are `==` (and `isa`) their canonical spelling without being `DataType`s.
```

**Literal types.** Julia has no `"GET"` type, but any *plain bits value* (integers, floats, `Symbol`s, `Char`s, tuples of these, and types) may be a type parameter, and `Val{x}` turns a value into a type. This is how literals reach dispatch. **(real, manual: Types, "Value types")**

```julia
julia> struct Val{x}
       end

julia> Val(x) = Val{x}()

julia> firstlast(::Val{true}) = "First"
julia> firstlast(::Val{false}) = "Last"

julia> firstlast(Val(true))
"First"
```

The manual warns that misused value types make code slower, because each distinct value is a new type and a new specialization.

| TypeScript | Julia |
| --- | --- |
| `"GET" \| "POST"` | `Union{Val{:GET}, Val{:POST}}` (rare in practice; symbols are usually ordinary values) |
| `[number, string]` | `Tuple{Float64, String}` |
| `{ a: number; b: string }` | `NamedTuple{(:a, :b), Tuple{Float64, String}}` (field names are a tuple of symbols in the type) |
| `Array<number>` with length 3 | `SVector{3, Float64}` from StaticArrays.jl ([arrays-and-dataframes](arrays-and-dataframes.md#5-sizes-and-units-in-types)) |

## 5. Generics: parametric types, `UnionAll`, invariance

Type parameters are **invariant**: `Point{Float64}` is not a subtype of `Point{Real}`. The manual's reason is layout, not theory. **(real, manual: Types, "Parametric Composite Types")**

> An instance of `Point{Float64}` can be represented compactly and efficiently as an immediate pair of 64-bit values; an instance of `Point{Real}` must be able to hold any pair of instances of `Real` … in practice an instance of `Point{Real}` must be represented as a pair of pointers to individually allocated `Real` objects.

To accept "any `Point` of reals" one writes a **bounded existential** type, which Julia calls `UnionAll`: `Point{<:Real}` = `Point{T} where T<:Real`. Bounds can be upper, lower, or both, and may refer to outer variables. **(real, manual: Types, "UnionAll Types")**

```julia
julia> const T1 = Array{Array{T, 1} where T, 1}
Vector{Vector} (alias for Array{Array{T, 1} where T, 1})

julia> const T2 = Array{Array{T, 1}, 1} where T
Vector{Vector{T}} where T (alias for Array{Array{T, 1}, 1} where T)
```

`T1` is a concrete type (a vector whose elements are vectors of possibly different element types); `T2` is abstract (vectors of vectors that all share one element type). Where the `where` sits changes meaning.

**Tuples are covariant**: `Tuple{Int} <: Tuple{Any}`, because tuples are immutable and their types describe the arguments of a call. A method signature *is* a tuple type: `f(x::Int, y)` has signature `Tuple{typeof(f), Int, Any}` ([devdocs: functions](https://docs.julialang.org/en/v1/devdocs/functions/)).

**Diagonal variables.** A type variable that occurs more than once in covariant position ranges only over *concrete* types, so `f(x::T, y::T) where T` means "both arguments have exactly the same type". **(real, devdocs: More about types, "Diagonal types")**

> if a variable occurs more than once in covariant position, it is restricted to ranging over only concrete types … `Tuple{Real,Real}` is not a subtype of `Tuple{T,T} where T`, because it includes some types like `Tuple{Int8,Int16}`.

## 6. Multiple dispatch and specificity

A call `f(x, y)` builds the tuple type `Tuple{typeof(f), typeof(x), typeof(y)}`, finds all methods whose signatures it is a subtype of, and picks the **most specific**. If none is most specific, the call is ambiguous (error shown on [overview](assessment.md#dispatch-on-every-argument)). Specificity is a partial order that extends subtyping with extra rules; the devdocs call them "less formal". **(real, devdocs: More about types, "Subtyping and method sorting")**

> `Tuple{Int,AbstractFloat}` is more specific than `Tuple{Integer}`, even though it is not a subtype. … if 2 methods are defined with identical signatures … the later method is more specific than the earlier one.

Methods can be added to any function from any module, including `Base` functions on `Base` types. This openness is what lets packages compose (a units package and a differential-equations package that never heard of each other work together), and it is also *type piracy*: defining a method on a function and types you do not own, which can change behaviour globally.

### No interfaces: Holy traits

There are no declared interfaces, protocols or type classes, and a type has only one supertype. "Iteration", "indexing" and "abstract array" are documented conventions (methods you are expected to define), not checked contracts. Orthogonal classifications use the **Holy-trait** pattern: a function that maps a type to a singleton trait value, then dispatch on that value. **(real, manual: Methods, "Trait-based dispatch")**

```julia
map(f, a::AbstractArray, b::AbstractArray) = map(Base.IndexStyle(a, b), f, a, b)
# generic implementation:
map(::Base.IndexCartesian, f, a::AbstractArray, b::AbstractArray) = ...
# linear-indexing implementation (faster)
map(::Base.IndexLinear, f, a::AbstractArray, b::AbstractArray) = ...
```

Because `IndexStyle(::Type{MyArray})` is a pure function of a type, the compiler folds it away; the manual: "If this function is pure there is no impact on performance compared to normal dispatch."

## 7. Type stability: the property the compiler needs

There is no static checker, but there is a static *analysis*: type inference runs per specialization and the result decides whether code is fast. A function is **type stable** if its output type is determined by its input types; **type grounded** (a stricter notion from the 2021 paper) if every variable's type is. **(real, manual: Performance tips)**

```julia
julia> @noinline pos(x) = x < 0 ? 0 : x;

julia> function f(x)
           y = pos(x)
           return sin(y*x + 1)
       end;

julia> @code_warntype f(3.2)
MethodInstance for f(::Float64)
  from f(x) @ Main REPL[9]:1
Arguments
  #self#::Core.Const(f)
  x::Float64
Locals
  y::Union{Float64, Int64}
Body::Float64
1 ─      (y = Main.pos(x))
│   %2 = (y * x)::Float64
│   %3 = (%2 + 1)::Float64
│   %4 = Main.sin(%3)::Float64
└──      return %4
```

`pos` returns `Int` for negative input and `Float64` otherwise, so `y` is a `Union` (printed in red in the REPL). The fix is `pos(x) = x < 0 ? zero(x) : x`. The penalty for instability is large: the OOPSLA 2018 paper measured that turning off type inference makes benchmarks 5.6× to 2151× slower ([runtime](runtime.md#7-performance-evidence)).

How often real code is stable, per the 2021 corpus study. **(real, Pelenitsyn et al., Table 2, abridged)**

| Package | Methods | Stable | Grounded |
| --- | --- | --- | --- |
| DifferentialEquations | 1355 | 70% | 44% |
| Flux | 381 | 76% | 70% |
| JuMP | 2377 | 83% | 63% |
| Genie | 532 | 93% | 78% |
| Knet | 594 | 16% | 8% |

The paper's conclusion: "more than half of compiled methods are grounded, and over two-thirds are stable", and it proposes as future work "a user-facing static type system that would soundly determine whether a method is type stable or not."

## 8. Dependent and refinement types

None. Values in type parameters (`SVector{3}`, `Val{n}`) give a shadow of indexed types, but there is no type-level computation beyond running ordinary Julia functions on types (which `@generated` functions and constant propagation do, see [metaprogramming](metaprogramming.md#5-values-in-types-val-and-constant-propagation)), and no checking that a value satisfies a predicate. Inner constructors are the idiom for invariants, checked at run time. **(sketch)**

```julia
struct Port
    n::Int
    Port(n) = 0 ≤ n ≤ 65535 ? new(n) : throw(ArgumentError("bad port $n"))
end
```

## 9. Ownership and linearity in the types

None. Mutation, aliasing and lifetime are not in types; `!` at the end of a name (`push!`, `sort!`) is a convention meaning "mutates an argument". See [memory](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## 10. What static checking exists: JET

JET.jl runs Julia's own type inference as an abstract interpreter over a call and reports possible errors (`@report_call`) or dynamic dispatch (`@report_opt`). **(real, [JET README](https://github.com/aviatesk/JET.jl))**

```julia
julia> @report_call foldl(+, Char[])
═════ 2 possible errors found ═════
...
││││││││ no matching method found `+(::Char, ::Char)`: (op::Base.BottomRF{typeof(+)}).rf::typeof(+)(acc::Char, x::Char)
...
││││││││││ no matching method found `zero(::Type{Char})`: zero(T::Type{Char})

julia> @report_opt foldl(+, Any[]; init=0)
═════ 2 possible errors found ═════
...
││││││││ runtime dispatch detected: +(acc::Int64, x::Any)::Any
```

It is neither sound nor complete: the README warns that "a report of `No errors detected` does not imply that your entire codebase is free of errors", because JET cannot see through dynamic dispatch, and that results "can vary significantly depending on the version of Julia" (v0.13 supports Julia 1.12–1.14 only). Its language-server successor is JETLS ([tooling](tooling.md#4-editor-and-language-server)).

## 11. Soundness and known holes

"Sound" in the static sense does not apply: there is no static type system to be sound. What can be wrong is the *dynamic* subtyping relation that dispatch uses.

**Formalization.** Zappa Nardelli et al. (OOPSLA 2018) gave the first formal definition and tested it against the implementation: "Our subtype implementation differs on 122 subtype tests out of 6,014,476. The first 120 differences are due to a bug in Julia that was fixed once reported."

**Undecidability.** Belyakova, Chung, Tate and Vitek (PLDI 2024) proved subtyping undecidable by encoding Pierce's F≤ result; the implementation's symptom is a stack overflow. Their footnoted encoding of Ghelli's looping gadget (with `Neg` a contravariance-encoding helper defined in the paper): **(real, PLDI 2024 §4, footnotes 6–7)**

```julia
const Theta = Pair{Z, <:Neg(Kappa(Z))} where Z
Kappa(T) = Pair{Y, <:Neg(Y)} where Y>:T
```

> This valid Julia program causes a StackOverflowError when executed. A method with a parameter of type `Ref{<:Theta}` would similarly fail if called with a value of type `Ref{Kappa(Theta)}`.

Their fix is a restriction, not adopted by Julia as of 1.14: method signatures may use bounded existentials freely, but types of *values* only use-site variance (`Ref{<:T}`). Over the whole General registry, "Out of more than 2 million type annotations, only 4 do not conform to stratification up to equivalence."

**Other holes.** The 1.14 `Type{T}` fix (§4); specificity rules that are "less formal" than subtyping (§6); `@assume_effects` and `@inbounds` let users assert facts that, if false, give undefined behaviour ([effects](effects.md#5-the-compilers-effect-analysis)); data races are undefined behaviour ([memory](memory.md#11-concurrency)).

## 12. Compared with TypeScript

| | TypeScript | Julia |
| --- | --- | --- |
| When types are checked | Compile time, then erased | Run time (dispatch, `::` assertions); inference for optimization only |
| Structural or nominal | Structural | Nominal (except `Tuple`, `NamedTuple`, `Union`) |
| Generic variance | Inferred, often bivariant | Invariant parameters, covariant tuples, explicit `<:` existentials |
| Literal types | First class | Values as type parameters, `Val` |
| Union narrowing | Control-flow narrowing | Dispatch (each method sees one concrete type); inference splits small unions ("union splitting", up to 4 members by default) |
| Overloading | Signatures only, one implementation | Multiple implementations, chosen at run time by all argument types |
| Decidable | Not guaranteed (TS is Turing-complete at the type level) | Undecidable (PLDI 2024) |

## Sources

- Julia manual (`doc/src/manual/` in the source tree, also https://docs.julialang.org/en/v1/manual/): `types.md` (lattice, invariance, `UnionAll`, singleton types, `Type{T}`, value types, `typegroup`), `methods.md` (specialization, ambiguities, traits), `performance-tips.md` (`@code_warntype`, `Val` misuse), `integers-and-floating-point-numbers.md`, `conversion-and-promotion.md`, `strings.md`.
- Developer docs: `devdocs/types.md` (diagonal types, specificity), `devdocs/functions.md` (call tuple types), `devdocs/isbitsunionarrays.md`.
- Release notes (`HISTORY.md`): 1.14 (`typegroup`, wrapping operators, `Type{T}` soundness fix, `StringView`).
- Zappa Nardelli, Belyakova, Pelenitsyn, Chung, Bezanson, Vitek, "Julia Subtyping: A Rational Reconstruction", OOPSLA 2018, http://janvitek.org/pubs/oopsla18a.pdf : formal subtyping, 122/6,014,476 differences, tuple covariance.
- Belyakova, Chung, Tate, Vitek, "Decidable Subtyping of Existential Types for Julia", PLDI 2024, https://doi.org/10.1145/3656421 (open copy https://par.nsf.gov/servlets/purl/10531339): undecidability proof, gadget, stratification, corpus numbers.
- Pelenitsyn, Belyakova, Chung, Tate, Vitek, "Type Stability in Julia", OOPSLA 2021, https://arxiv.org/abs/2109.01950 : definitions of stability/groundedness, Table 2, conclusion.
- Bezanson et al., "Julia: Dynamism and Performance Reconciled by Design", OOPSLA 2018, http://janvitek.org/pubs/oopsla18b.pdf : slowdowns without inference.
- JET.jl README, https://github.com/aviatesk/JET.jl : `@report_call`/`@report_opt` output, limitations, version support.
