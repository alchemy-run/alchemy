# Julia: arrays and dataframes

Julia's array and table libraries are the best-developed example in this research set of **typed array DSLs built entirely as libraries over multiple dispatch**: indexing and slicing are ordinary methods (`getindex`, `view`, `setindex!`), broadcasting is a syntax (`.`) that builds a lazy expression tree any array type can intercept, sizes and physical units can live in type parameters, and dataframes are a library with a small `source => function => target` mini-language. Slices **copy by default**; `view`/`@views` alias. Element types are tracked precisely (`Array{Float64,2}`, `Union{Int, Missing}`), but column names, shapes and units are checked when code runs, never before. This page compares with NumPy/pandas ([python memory](../python/memory.md), [python metaprogramming](../python/metaprogramming.md)) and ends with what a static type system for these DSLs would need. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. The array model

`AbstractArray{T,N}` is the interface: an element type `T` and a number of dimensions `N`, both type parameters. `Array{T,N}` is the dense, column-major built-in; since 1.11 it is a thin mutable wrapper over `Memory{T}` (a fixed-size buffer) plus a size tuple. **(real, comment in `base/boot.jl`)**

```julia
#struct GenericMemory{kind::Symbol, T, AS::AddrSpace}
#   length::Int
#   const data::Ptr{Cvoid}
#   ...
#end
#mutable struct Array{T,N} <: DenseArray{T,N}
#  ref::MemoryRef{T}
#  size::NTuple{N,Int}
#end
```

Indexing a 4-d array with mixed index kinds; the result's rank is the sum of the index ranks. **(real, [manual: Arrays](https://docs.julialang.org/en/v1/manual/arrays/))**

```julia
julia> A = reshape(collect(1:16), (2, 2, 2, 2));

julia> A[1, 2, 1, 1] # all scalar indices
3

julia> A[[1, 2], [1], [1, 2], 1] # a mix of index types
2×1×2 Array{Int64, 3}:
[:, :, 1] =
 1
 2

[:, :, 2] =
 5
 6
```

Indices are 1-based by default; `OffsetArrays.jl` gives arbitrary axes, which is why generic code uses `eachindex`, `axes` and `firstindex` rather than `1:length(A)`.

## 2. Copies, views and aliasing

`A[1:5, :]` on the right-hand side **allocates a copy**; on the left-hand side of `=` it assigns in place. `view(A, …)` or the `@views` macro returns a `SubArray` that aliases the parent. **(real, manual: Performance tips)**

```julia
julia> fcopy(x) = sum(x[2:end-1]);

julia> @views fview(x) = sum(x[2:end-1]);

julia> x = rand(10^6);

julia> @time fcopy(x);
  0.003051 seconds (3 allocations: 7.629 MB)

julia> @time fview(x);
  0.001020 seconds (1 allocation: 16 bytes)
```

A `SubArray` stores the parent and the index tuple, and translates indices lazily. "`view` drops 'singleton' dimensions (ones that are specified by an `Int`)" (devdocs: SubArrays). Views of views stay views; a view with unit-stride ranges stays `IndexLinear` and can be passed to BLAS by pointer and strides. A reversed range gives a negative stride. **(real, manual: Arrays)**

```julia
julia> V = @view A[1:3:4, 2:2:6, 2:-1:1];   # A = rand(5, 7, 2)
julia> stride(V, 3)
-35
```

Writes through a view change the parent, and nothing in the types says two arrays alias. Broadcasting checks aliasing at run time with `Base.mightalias`/`dataids` and copies an argument that overlaps the destination (1.15 extends `dataids` to `Slices`).

| | NumPy | pandas 3 (Copy-on-Write) | Julia |
| --- | --- | --- | --- |
| Basic slice `a[1:5]` | View | Behaves as a copy, lazily | **Copy** |
| Explicit alias | — | Not exposed | `view`, `@views` |
| Fancy/boolean index | Copy | Copy | Copy (`view` with a mask also works) |
| Write through alias visible | Yes | No | Yes |

## 3. Index types and logical indexing

Any type can be an index if it converts to integers or `CartesianIndex` via `to_indices`. Boolean masks select `true` positions; an `N`-d mask indexes as a vector of `CartesianIndex{N}`. **(real, manual: Arrays)**

```julia
julia> x = reshape(1:12, 2, 3, 2);
julia> mask = map(ispow2, x);
julia> x[mask]
4-element Vector{Int64}:
 1
 2
 4
 8
```

`CartesianIndices(A)` iterates N-d positions with no division; `LinearIndices` converts. Since 1.14, non-scalar indexed assignment "throw[s] `DimensionMismatch` on incompatible shapes that the previous implementation would permit."

## 4. Broadcasting: a DSL built into the syntax

`f.(args...)` means `broadcast(f, args...)`; dotted operators and nested dot calls **fuse** into one loop, and `.=` writes into an existing array. The manual: "This loop fusion is not a compiler optimization that may or may not occur, it is a *syntactic guarantee* whenever nested `f.(args...)` calls are encountered." Fusion stops at a non-dotted call. **(real, manual: Functions)**

```julia
julia> Y = [1.0, 2.0, 3.0, 4.0];
julia> X = similar(Y); # pre-allocate output array
julia> @. X = sin(cos(Y)) # equivalent to X .= sin.(cos.(Y))
```

Shapes broadcast by expanding singleton dimensions "without using extra memory". Lowering turns `5 .+ 2 .* x` into `broadcasted(+, 5, broadcasted(*, 2, x))`, a lazy `Broadcasted` tree whose first type parameter is a **style** computed from the argument types. Array types customize broadcasting at three levels ([interfaces](https://docs.julialang.org/en/v1/manual/interfaces/#man-interfaces-broadcasting)). **(real, manual: Interfaces)**

| Methods to implement | Brief description |
| --- | --- |
| `Base.BroadcastStyle(::Type{SrcType}) = SrcStyle()` | Broadcasting behavior of `SrcType` |
| `Base.similar(bc::Broadcasted{DestStyle}, ::Type{ElType})` | Allocation of output container |
| `Base.BroadcastStyle(::Style1, ::Style2) = Style12()` | Precedence rules for mixing styles |
| `Base.copyto!(dest, bc::Broadcasted{DestStyle})` | Custom implementation of `broadcast!` |
| `Base.Broadcast.broadcasted(f, args...)` | Override the default lazy behavior within a fused expression |

A GPU array package defines a style so that `x .+ y .* z` on device arrays compiles to one GPU kernel; a sparse-matrix package uses it to keep sparsity. This is the closest thing in the set to an *expression-tree dataframe DSL* (Polars expressions, LINQ) that is built from ordinary operator syntax with no quoting.

## 5. Sizes and units in types

**StaticArrays.jl** puts the size in the type, so loops unroll and small arrays live in registers or on the stack. **(real, [StaticArrays README](https://github.com/JuliaArrays/StaticArrays.jl))**

```julia
v1 = SVector(1, 2, 3)
v1.data === (1, 2, 3) # SVector uses a tuple for internal storage
m2 = @SMatrix [ 1  3 ;
                2  4 ]
size(typeof(v1)) == (3,)
typeof(eigen(m3).vectors) == SMatrix{3,3,Float64,9}
typeof(v1[[1,2,3]]) <: Vector # Can't determine size from the type of [1,2,3]
```

Its benchmark (3×3 `Float64`, "Intel i7-7700HQ using Julia-1.2", "very roughly indicative") reports 5.9× for multiplication, 33.1× for addition and 112.9× for the determinant against `Array`; the README advises "a normal `Array` for arrays larger than 100 elements" because large static sizes stress the compiler.

**Unitful.jl** puts physical units and dimensions in the type. "`struct Quantity{T,D,U} <: AbstractQuantity{T,D,U}`": `T` is the number type, `D` a `Dimensions` *value* used as a type parameter, `U` a singleton `Units` type; "the type parameters are kept separate to permit convenient dispatch on dimensions." **(real, [Unitful docs](https://juliaphysics.github.io/Unitful.jl/stable/))**

```julia
julia> 1u"kg" == 1000u"g"             # Equivalence implies unit conversion
true

julia> uconvert(°C, 212°F)
100//1 °C

isa(1u"m", Unitful.Length) == true   # dispatch on the dimension
```

Adding metres to seconds is a `DimensionError` **at run time**; when types are inferred, the unit bookkeeping is compiled away, so correct code costs nothing. NamedDims.jl, AxisKeys.jl and DimensionalData.jl add named dimensions the same way.

## 6. Custom array types

Implementing `size` and `getindex` (and `setindex!` for mutable arrays) makes a type an `AbstractArray`, and the whole library (printing, `sum`, broadcasting, `map`, views) works. The `IndexStyle` trait picks linear vs Cartesian iteration. `similar` decides the output container. The manual's `ArrayAndChar` example keeps metadata through broadcasting by defining a style and `similar` ([interfaces](https://docs.julialang.org/en/v1/manual/interfaces/#man-interfaces-broadcasting)). Lazy arrays (ranges, `Fill`, `Diagonal`, `Adjoint`, `reshape` of a range) are `AbstractArray`s that store no elements, and dispatch picks algorithms for them (`Diagonal * Matrix` is O(n²)).

## 7. Tables.jl and DataFrames.jl

**Tables.jl** is an interface, not a container: a source says whether it gives row access or column access, and consumers ask for `Tables.rows` or `Tables.columns`. A `NamedTuple` of vectors and a vector of `NamedTuple`s are both tables (from general knowledge; the fetched index page did not show the API). A row is typically a `NamedTuple{names, types}`, so a type-stable row carries its column names and types in its type ([type-system](type-system.md#4-unions-singletons-and-literal-types)).

**DataFrames.jl** stores a vector of column vectors with names, **not** parameterized by the column types, so `df.a` is not inferable from `df`'s type alone; the idiom is to pass columns into a function (a "function barrier") so that the callee specializes on the column's concrete type. Missing data is `Union{T, Missing}` per column, stored inline with a tag byte ([memory](memory.md#2-where-values-live)). **(real, [DataFrames getting started](https://dataframes.juliadata.org/stable/man/getting_started/))**

```julia
julia> DataFrame(a=1:4, b=["M", "F", "F", "M"]) # keyword argument constructor
4×2 DataFrame
 Row │ a      b
     │ Int64  String
─────┼───────────────
   1 │     1  M
   2 │     2  F
   3 │     3  F
   4 │     4  M

julia> df.A === df[!, :A]       # no copy
true

julia> df.A === df[:, :A]       # copy
false

julia> df[:, :B] = df.B .== "F"  # `:` writes in place into a String column
ERROR: MethodError: Cannot `convert` an object of type Bool to an object of type String
```

Split-apply-combine uses a pair mini-language: `cols => function => target`, `ByRow(f)` for row-wise functions, `AsTable` to pass or return several columns as a `NamedTuple`, `nrow` for counts. **(real, [split-apply-combine](https://dataframes.juliadata.org/stable/man/split_apply_combine/))**

```julia
julia> combine(groupby(iris, :Species), :PetalLength => mean)
3×2 DataFrame
 Row │ Species          PetalLength_mean
     │ String15         Float64
─────┼───────────────────────────────────
   1 │ Iris-setosa                 1.464
   2 │ Iris-versicolor             4.26
   3 │ Iris-virginica              5.552
```

The docs note the `=>` forms run faster than passing a `SubDataFrame` to a function "as the Julia compiler is able to better optimize execution of such operations", and that with `threads=true` each transformation may run on its own task, so transformation functions "must therefore be pure or use locks". DataFramesMeta.jl's macros (`@transform(df, :c = :a + :b)`) translate to these pairs ([metaprogramming](metaprogramming.md#dataframesmeta-column-symbols-as-variables)).

## 8. What static typing of these DSLs would need

Julia already carries most of the information a static checker would need, in type parameters and run-time values. The table records what each DSL feature would require as a *static* type. (analysis)

| Feature | Julia today | A static version would need |
| --- | --- | --- |
| Element type | `Array{T,N}`, inferred per specialization | Same, checked before running |
| Rank (`N`) | Type parameter | Same; indexing rules that compute the result rank from index types |
| Size | Run-time (`Array`) or type parameter (`SVector{3}`) | Sizes as indices (dependent types or type-level naturals) with obligations for `A[i]` and `A[1:k]` |
| Column names | Run-time `Symbol`s in a `DataFrame`; `NamedTuple` names in row types | Rows as records with literal field names; projection `df[:, :a]` typed by key lookup |
| Column types | Not in `DataFrame`'s type | A row type parameter (`Frame{n, {name: Text, age: Nat}}`, [design §11.5](../../design.md#115-dataframes-and-other-dsls)) |
| Missing | `Union{T, Missing}` per column | Same, plus propagation rules as typing rules |
| Units | Type parameters, checked at run time | Same parameters, checked statically (dimension arithmetic at the type level) |
| Broadcast shapes | Checked when `axes` are combined at run time | Shape unification at compile time; singleton expansion as a typing rule |
| Aliasing (views) | Unchecked; run-time `mightalias` | Ownership or immutability; or copy-on-write as in pandas 3 |
| Fusion | Syntactic | Same; a typed lazy expression tree whose type records the fused shape |

Julia shows that all of this is *expressible* as type parameters on library types and that dispatch can then pick fast code; what it does not show is checking any of it before running.

## Sources

- Julia manual: `arrays.md` (in full: construction, indexing, indexed assignment, index types, Cartesian and logical indexing, broadcasting, implementation, strides), `interfaces.md` (abstract arrays, strided arrays, broadcasting), `functions.md` (dot syntax), `performance-tips.md` (views, StaticArrays, pre-allocation), `missing.md`.
- Developer docs: `subarrays.md`, `isbitsunionarrays.md`, `offset-arrays.md`.
- Source: `base/boot.jl` (`GenericMemory`, `Array` layout comments); release notes 1.14 (indexed assignment), 1.15 (`Slices` `dataids`).
- StaticArrays.jl README, https://github.com/JuliaArrays/StaticArrays.jl : API, benchmark table, size advice.
- Unitful.jl docs, https://juliaphysics.github.io/Unitful.jl/stable/ and `/types/` : `Quantity{T,D,U}`, examples.
- Tables.jl docs index, https://tables.juliadata.org/stable/ : interface audience (API details from general knowledge).
- DataFrames.jl docs, https://dataframes.juliadata.org/stable/man/getting_started/ and `/split_apply_combine/` : constructor, copy semantics, operation pairs, threading note.
- In this repo: [python/memory.md](../python/memory.md) and [python/metaprogramming.md](../python/metaprogramming.md) for NumPy/pandas comparisons.
