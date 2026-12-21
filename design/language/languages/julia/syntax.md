# Julia: syntax

Describes Julia **1.13** (stable) and the **1.14** edition (1.14.0-rc1, 2026-12-19); forms newer than 1.10 (the LTS) are marked with their version.
Checked against the manual and docstrings in the Julia source tree (`master`, 1.15-DEV, read 2026-12-20; published at [docs.julialang.org](https://docs.julialang.org/en/v1/)) and the parser, [JuliaSyntax.jl](https://github.com/JuliaLang/julia/tree/master/JuliaSyntax) (`src/julia/kinds.jl`, `src/julia/parser.jl`), which has been the default parser since 1.10. Julia has no published EBNF grammar; the parser source and the manual's precedence table are the reference.

`…` inside code marks elided code (it is also a valid Julia operator, so it never appears unelided below). Blocks are **(real)** when copied or lightly abridged from the manual or a docstring, **(sketch)** when composed here from documented forms. Nothing was run. Back to [overview](overview.md).

---

## 1. Lexical structure

```julia
# line comment
#= block comment, #= and these nest =# =#
x = 1  # trailing comment

"""
    area(shape) -> Float64

Docstring: a string literal placed immediately before a definition. Markdown.
"""
area(s) = 0.0

@doc "Docstring attached explicitly" area
```

**(sketch)** Docstrings are plain string literals before a definition (or `@doc`); the doc system renders them as Markdown, and `jldoctest` fences inside them are run as tests by Documenter.

**Identifiers.** Start with a letter, `_`, or most Unicode letters and symbols above U+00A0; continue with those plus digits, `!`, primes and modifying marks. Identifiers are NFC-normalized; `µ` ≡ `μ`, `−` (U+2212) ≡ `-`. Names made only of underscores are write-only. **(real, manual: Variables)**

```julia
δ = 0.00001            # Greek, entered as \delta<tab> at the REPL
안녕하세요 = "Hello"
push!(v, 1)            # `!` suffix: convention for "mutates an argument" (not enforced)
x′ = 2x                # prime is an identifier character
x, ___ = size([2 2; 1 1])    # all-underscore: assigned and discarded
var"#odd name#" = 3    # var"..." spells any identifier (1.3)
(+) = f                # operators are identifiers in parentheses
```

Conventions (manual: Style guide): `lower_case` or `lowercase` functions and variables, `CamelCase` types and modules, `UPPER_CASE` rarely for constants, `!` for mutating functions.

**Whitespace and layout.** Not indentation-sensitive. Newlines end statements; `;` separates statements on one line. An expression continues onto the next line when it is syntactically incomplete (open bracket, trailing binary operator). Inside `[...]`, whitespace and newlines are *significant* (they separate columns and rows). Some spacing is required: `a ? b : c` needs spaces around `?` and `:`; `1 .+ x` not `1.+x`; no space before `(` in a call (`f (x)` is an error) or before `.(` in a broadcast.

```julia
total = a +
        b              # continues: line ends with an operator
total = a
        + b            # two statements: `total = a`, then `+b`
[1 2 3]                # 1×3 matrix: spaces separate columns
[1, 2, 3]              # 3-element vector
[1 -2]                 # 1×2 matrix! (space then unary minus) vs [1 - 2] == [-1]
```

**Keywords.** **(real, manual: Base, "Keywords"; JuliaSyntax `kinds.jl`)**

```text
reserved (cannot be identifiers):
  baremodule begin break catch const continue do else elseif end export
  false finally for function global if import let local macro module quote
  return struct true try using while
  typegroup                      # reserved in edition 1.14; an identifier in edition 1.13

reserved two-word sequences (the single words stay usable as names):
  abstract type   mutable struct   primitive type

contextual (keywords only in position):
  public   # at the start of a top-level statement (1.11)
  outer    # in a for-loop iteration spec
  as       # renaming in import / using
  var      # var"..." identifiers
  doc      # (parser-internal kind for docstrings)
word operators (parsed as infix, still usable as names):
  in   isa   where
```

Names beginning and ending with `__` (`__init__`, `__module__`, `@__DIR__`) are reserved for Julia by convention, not enforced.

## 2. Literals

### Numbers

```julia
42            # Int (Int64 on 64-bit systems)
1_000_000     # `_` digit separator
-7            # unary minus applied to 7
0x2a          # UInt8 — hex literals are UNSIGNED, sized by digit count
0x002a        # UInt16
0b101010      # UInt8 (binary)
0o52          # UInt8 (octal)
0xdead_beef   # UInt32
9223372036854775808     # too big for Int64 → Int128
big"123456789012345678901234567890"   # BigInt via string macro
int128"1", uint128"1"   # string macros for 128-bit integers
1.0, 1.        # Float64
.5, 1e10, 2.5e-4, 1E3   # Float64
1.5f0, 2f-3   # Float32 (exponent letter f)
0x1p0, 0x1.8p3  # hexadecimal float (Float64)
big"1.23456789012345678901"           # BigFloat
Inf, -Inf, NaN, Inf32, NaN32          # special floats (constants, not syntax)
2im, 1 + 2im, 3.0im                   # Complex (im is the imaginary unit constant)
3//4                                  # Rational{Int} via the // operator
π, ℯ                                  # Irrational constants (\pi, \euler)
```

**(sketch from manual: Integers and floating-point numbers)** There is no `Float16` literal (write `Float16(1.5)`).

**Numeric literal coefficients**: a numeric literal directly before a variable or parenthesis means multiplication, with higher precedence than other binary operators. **(real, manual)**

```julia
x = 3; 2x^2          # 18: 2*(x^2)
2^2x                 # 64: 2^(2x)
2(x - 1)             # 4
(x - 1)x             # 6: a parenthesized expression times a variable
# (x - 1)(x + 1)     # NOT multiplication: calls the value (x-1) as a function
```

### Characters and strings

```julia
'a'  '\n'  '\''  '\\'  '\t'  '\0'
'\x41'  '\101'  '\u2200'  '\U1F600'   # hex, octal, 16- and 32-bit Unicode escapes (Char)

"hello"                     # String (UTF-8, immutable, byte-indexed)
"tab\there, quote \", dollar \$"
"x = $x, sum = $(x + y)"    # interpolation: $name or $(expr); calls string()
"""
    Triple-quoted: may contain "quotes";
    common leading indentation is removed
    """
raw"C:\path\$no_interp"     # raw string: no escapes, no interpolation (except \" )
r"^\s*(\w+)\s*$"            # Regex (PCRE), compiled once at parse time
r"abc"i                     # flags after the closing quote: i m s x a
s"\1-\g<name>"              # substitution string for replace(…, r"…" => s"…")
b"DATA\xff"                 # Vector{UInt8} (bytes)
v"1.14.0-rc1"               # VersionNumber
html"<b>hi</b>"             # Docs.HTML
lazy"value: $x"             # LazyString: interpolation deferred until printed (1.8)
styled"{bold:hi}"           # AnnotatedString, StyledStrings stdlib (1.11)
`ls -l $dir`                # command literal (Cmd), not run until run(...)
```

**(sketch from manual: Strings, Running external programs)** Any `x"..."` calls the macro `@x_str` with the raw text (and `` x`...` `` calls `@x_cmd`), so packages add literals: `u"m/s"` (Unitful), `L"\alpha"` (LaTeXStrings), `sql"..."`. Text after the closing quote (`r"…"i`) is passed as an extra string argument.

### Booleans, nothing, missing, symbols

```julia
true, false          # Bool (a subtype of Integer: true + true == 2)
nothing              # the value of type Nothing: "no value" (returned by statements, println)
missing              # the value of type Missing: "unknown", propagates through arithmetic
undef                # sentinel for uninitialized arrays: Vector{Float64}(undef, 3)
:name                # Symbol (interned string, used as identifiers and enum-like tags)
Symbol("with space") # a Symbol not writable as :literal
:(a + b)             # quoted expression (Expr), see §14
```

### Collections

```julia
(1, "a", 2.0)            # Tuple{Int, String, Float64}
(1,)                     # one-element tuple: trailing comma required
()                       # empty tuple
(a = 1, b = "x")         # NamedTuple{(:a, :b), Tuple{Int, String}}
(; a = 1)                # one-element named tuple
(; a, b)                 # named tuple from variables: (a = a, b = b)
(;)                      # empty named tuple

[1, 2, 3]                # Vector{Int}
Float64[1, 2, 3]         # typed array literal: Vector{Float64}
Any[]                    # empty Vector{Any}
[1 2 3]                  # 1×3 Matrix (hcat)
[1; 2; 3]                # 3-element Vector (vcat)
[1 2; 3 4]               # 2×2 Matrix: rows by `;` or newline
[1 2
 3 4]                    # same
[1;; 2;; 3]              # 1×3: `;;` concatenates along dimension 2 (1.7)
[1 2;;; 3 4]             # 1×2×2 array: `;;;` along dimension 3

Dict("a" => 1, "b" => 2) # Dict{String, Int}; `=>` builds a Pair
Dict{Symbol, Any}()      # empty typed Dict
Set([1, 2, 3])           # Set{Int}
"k" => 1                 # Pair{String, Int}
```

**(sketch from manual: Arrays, Functions, Collections)** `Dict`, `Set` and `Pair` have no dedicated literal syntax; they are constructor calls.

### Ranges

```julia
1:10          # UnitRange{Int}: 1, 2, …, 10 (inclusive)
1:2:10        # StepRange: 1, 3, 5, 7, 9
10:-1:1       # descending
0:0.1:1       # StepRangeLen of Float64 (computed without accumulated error)
'a':'e'       # character range
range(0, 1; length = 5)   # 0.0, 0.25, …, 1.0
1:0           # empty range
```

### Units and durations

No built-in syntax. Durations are library values (`Dates.Second(5)`, `Millisecond(300)`); `sleep(0.5)` takes seconds. Units come from Unitful's string macro: `9.81u"m/s^2"`.

## 3. Bindings and declarations

```julia
x = 1                      # binding; the type of x may change on reassignment
x = "now a string"         # allowed
a = b = 0                  # chained: assignment is an expression whose value is the RHS
const N = 100              # global constant; redefining with a different value follows world age (1.12)
global counter::Int = 0    # typed global (1.8): reads become type-stable
local y                    # declare a local without assigning

a, b = 1, 2                # tuple destructuring (any iterable on the right)
a, b = b, a                # swap
first, rest... = [1, 2, 3] # slurping: rest == [2, 3] (1.6)
(; re, im) = 1 + 2im       # property destructuring by name (1.8): re = 1, im = 2
(x, (y, z)) = (1, (2, 3))  # nested
_, b = (1, 2)              # `_` discards

x::Float64 = 1             # in a local scope: declares x's type; assignments convert to Float64
```

**(sketch from manual: Variables, Scope of variables, Functions)**

**Scoping.** Global scope is per module. `function`, `let`, `for`, `while`, `try`, comprehensions and `struct` bodies introduce local scopes; `begin` and `if` do not. Assigning to a name inside a local scope creates a new local unless the name is declared `global`, or is an existing local of an enclosing local scope. Loops at top level are *soft* scopes: in the REPL, assignment to an existing global updates it; in a file it warns and creates a local. **(real, manual: Scope of variables)**

```julia
let x = 1, y              # new bindings for the block; y is local and unassigned
    x + 1
end

function f()
    s = 0                 # local to f
    for i in 1:3
        s += i            # updates f's s (enclosing local)
    end
    return s
end

for outer i in 1:3 end    # `outer`: reuse the enclosing local `i` as the loop variable
```

Shadowing is allowed in nested local scopes (`let x = x`); a fresh binding per loop iteration means closures in a loop capture different variables.

## 4. Functions

### Definition forms

```julia
function add(x, y)          # long form; the last expression is returned
    x + y
end
add(x, y) = x + y           # assignment form (one expression; may be a begin…end block)
function add end            # declare a generic function with no methods

function divide(x, y)
    y == 0 && return nothing   # early return
    return x / y
end

function parts(x)
    return x, -x            # multiple values = one tuple
end
p, n = parts(3)
```

### Parameters

```julia
f(x::Int, y::Float64) = x * y           # type annotations: dispatch filters, not checks
f(x, y = 1, z = y + 1) = (x, y, z)      # optional positional (defaults may use earlier params)
g(x; scale = 1.0, offset) = x * scale + offset   # keywords after `;`; `offset` is required
g(2; offset = 3)
g(2; offset)                 # shorthand: passes offset = offset (1.5)
g(2; :offset => 3)           # keyword from a Pair
h(xs...) = sum(xs)           # varargs: xs is a Tuple
h(xs::Int...)                # typed varargs
k(; kws...) = kws            # keyword varargs: a Base.Pairs over a NamedTuple
args = (1, 2); opts = (offset = 1,)
f(args...); g(1; opts...)    # splatting positional and keyword arguments
norm2((x, y)) = x^2 + y^2    # argument destructuring
area((; w, h)) = w * h       # property destructuring in a parameter (1.8)
function r(x)::Float64       # return-type annotation: converts the result to Float64
    x
end
```

**(sketch from manual: Functions)** Positional defaults generate several methods (`f(x)`, `f(x, y)`, `f(x, y, z)`); keywords do not take part in dispatch.

### Parametric methods

```julia
same(x::T, y::T) where {T} = true          # both arguments exactly the same type
same(x, y) = false
mysum(v::AbstractVector{T}) where {T<:Real} = sum(v; init = zero(T))
first2(t::NTuple{N, T}) where {N, T} = N   # static parameters are usable as values
f(x::Vector{<:Real}) = 1                   # shorthand for Vector{T} where T<:Real
```

### Anonymous functions, closures, do-blocks

```julia
x -> x^2
(x, y) -> x + y
() -> 42
(x; k = 1) -> x + k
x::Int -> x + 1
function (x)
    x^2
end
map(x -> 2x, [1, 2, 3])

make_adder(n) = x -> x + n       # closure: captures n

map([1, 2, 3]) do x              # do-block: the block is passed as the FIRST argument
    x * 2
end
open("f.txt", "w") do io         # same as open(io -> write(io, "hi"), "f.txt", "w")
    write(io, "hi")
end
foreach(pairs(d)) do (k, v)      # destructuring in a do-block argument
    println(k, v)
end
```

### Callable objects, operators as functions

```julia
struct Poly; c::Vector{Float64}; end
(p::Poly)(x) = evalpoly(x, p.c)            # make instances callable
Poly([1, 2])(3.0)

+(1, 2)               # infix operators are ordinary functions
(+)(1, 2, 3)          # `+`, `*`, `++` are parsed as varargs calls when chained
Base.:+(a::Poly, b::Poly) = Poly(a.c .+ b.c)    # add a method to Base's +
import Base: *        # alternatively import, then define *(…)
⊗(a, b) = kron(a, b)  # define a new infix operator (Unicode Sm characters)
a ⊗ b
map(+, [1, 2], [3, 4])
```

### Composition, piping, partial application

```julia
(sqrt ∘ abs)(-16)            # ∘ (\circ) composes: sqrt(abs(-16))
-16 |> abs |> sqrt           # pipe: x |> f == f(x)
[1, 4, 9] .|> sqrt           # broadcast pipe
filter(==(3), xs)            # ==(3) returns Base.Fix2(==, 3): a one-argument predicate
filter(in(Set([1, 2])), xs)  # many Base functions have curried one-argument forms
Base.Fix1(-, 10)(3)          # 10 - 3
Base.Fix{2}(/, 2)(10)        # fix argument N (1.12)
```

No general partial-application syntax; closures fill the gap. Recursion is ordinary (no tail-call optimization). `@__FUNCTION__` (1.13) names the innermost enclosing function, for anonymous recursion.

## 5. Types

Annotations appear in two places: `x::T` in an expression or signature (an assertion or dispatch filter), and `T{P}` for parameters. Types are values (`typeof(1) == Int`).

```julia
(1 + 2)::Int              # type assertion on a value: TypeError if it fails
f(x::Integer) = x         # dispatch filter
Int8 Int16 Int32 Int64 Int128 UInt8 … UInt128 Int UInt   # Int/UInt: platform word size
Float16 Float32 Float64 BigFloat BigInt Bool Char String Symbol
Nothing Missing Any Union{}                               # Any = top, Union{} = bottom
Rational{Int} Complex{Float64} Irrational
```

| Type form | Syntax | Notes |
| --- | --- | --- |
| Tuple | `Tuple{Int, String}`, `NTuple{3, Float64}`, `Tuple{Int, Vararg{Int}}` | Covariant |
| Named tuple | `NamedTuple{(:a, :b), Tuple{Int, String}}`, `@NamedTuple{a::Int, b::String}` | Field names are a type parameter |
| Union | `Union{Int, String}`, `Union{T, Nothing}` (optional), `Union{T, Missing}` | Finite, unordered |
| Parametric | `Vector{Float64}` = `Array{Float64, 1}`, `Dict{String, Int}` | Invariant parameters |
| Existential (`UnionAll`) | `Vector{T} where T<:Real`, `Vector{<:Real}`, `Array{T, N} where {T, N}`, `Dict{K, V} where {K, V>:Int}` | Upper `<:`, lower `>:` bounds |
| Value parameters | `Val{3}`, `Val{:fast}`, `SVector{3, Float64}`, `Array{Int, 2}` | Bits values and symbols as parameters |
| Singleton kind | `Type{Int}` | The type whose only instance is `Int` |
| Function | `Function`, `typeof(sin)`, `Base.Callable` | No arrow types; each function has its own singleton type |
| Alias | `const IntVec = Vector{Int}`, `const Vec{T} = Vector{T}` | Aliases are constants |
| Literal | `Val{:GET}` | No string literal types |

```julia
Int <: Integer             # subtype test (also a type-level operator)
Integer >: Int             # supertype test
isa(1, Integer)            # 1 isa Integer
typejoin(Int, Float64)     # Real: least common supertype
promote_type(Int, Float64) # Float64: promotion result
supertype(Int), subtypes(Integer)    # reflection (subtypes is in InteractiveUtils)
```

**(sketch from manual: Types)** There are no intersection types in user syntax (`typeintersect` computes one), no newtypes beyond a one-field struct, no kinds beyond `DataType`, `UnionAll`, `Union` and `TypeVar`, and no type-level computation except ordinary functions on type values and `@generated` (§14).

## 6. Data type declarations

```julia
abstract type Shape end                     # abstract: no fields, can have subtypes
abstract type Polygon <: Shape end          # `<:` declares the single supertype

struct Circle <: Shape                      # immutable composite type
    r::Float64
end
Circle(2.0).r                               # default constructor + field access

mutable struct Counter                      # mutable: fields can be reassigned; has identity
    n::Int
    const name::String                      # const field of a mutable struct (1.8)
end
c = Counter(0, "a"); c.n += 1

struct Point{T<:Real}                       # parametric struct
    x::T
    y::T
end
Point(1, 2)                                 # Point{Int}: T inferred by the default constructor
Point{Float64}(1, 2)                        # explicit parameter, arguments converted

struct Interval                             # inner constructor enforces an invariant
    lo::Float64
    hi::Float64
    Interval(lo, hi) = lo <= hi ? new(lo, hi) : throw(ArgumentError("lo > hi"))
end
Interval(x) = Interval(x, x)                # outer constructor: just another method

struct Lazy{T}
    f::Function
    Lazy{T}(f) where {T} = new{T}(f)        # parametric inner constructor uses new{T}
end

mutable struct Node                         # incomplete initialization: new() with fewer fields
    next::Node
    Node() = (x = new(); x.next = x)        # self-reference
end

primitive type Int24 <: Signed 24 end       # raw bits type (size in bits; 1.14: any width)

@kwdef struct Config                        # keyword constructor with defaults (exported 1.9)
    port::Int = 8080
    host::String = "localhost"
end
Config(port = 9000)

@enum Color red green blue                  # integer-backed enum, no payloads
@enum Level::UInt8 begin
    low = 1
    high = 10
end

typegroup                                   # 1.14 edition: mutually recursive struct types
    struct Edge
        from::Vertex
        to::Vertex
    end
    struct Vertex
        edges::Vector{Edge}
    end
end
```

**(sketch from manual: Types, Constructors; `typegroup` and `@enum` from their docstrings)** A struct without `<:` has supertype `Any`. Concrete types cannot be subtyped.

**Interfaces, traits, instances.** There is no `interface`/`trait`/`class` syntax and no `impl` block. An "interface" is a documented set of methods to define (iteration: `Base.iterate`; arrays: `size`, `getindex`; printing: `Base.show`), and an "instance" is those method definitions anywhere:

```julia
Base.iterate(r::Countdown, s = r.n) = s < 1 ? nothing : (s, s - 1)   # join the iteration protocol
Base.length(r::Countdown) = r.n
Base.show(io::IO, c::Circle) = print(io, "Circle(r=", c.r, ")")
Base.:(==)(a::Circle, b::Circle) = a.r == b.r     # operator names need :( ) quoting
Base.hash(c::Circle, h::UInt) = hash(c.r, h)

# Holy trait: a function from type to a singleton trait value, then dispatch on it
struct HasArea end; struct NoArea end
arealike(::Type{<:Circle}) = HasArea()
describe(x) = describe(arealike(typeof(x)), x)
describe(::HasArea, x) = "area $(area(x))"
```

**(sketch, pattern from manual: Methods, "Trait-based dispatch")** No deriving: equality is `===` by default for structs; `@kwdef`, `@enum` and packages (e.g. StructTypes, AutoHashEquals) generate methods by macro. Modules are values, not types.

## 7. Patterns

Julia has **no `match`/`case` and no pattern syntax** beyond destructuring and dispatch. Pattern matching comes from packages via macros (Match.jl, MLStyle.jl, Moshi.jl). The built-in forms:

```julia
a, b = t                      # tuple/iterable destructuring
a, b... = xs                  # rest pattern (1.6)
(; x, y) = p                  # property (record) destructuring (1.8)
(a, (b, c)) = (1, (2, 3))     # nested
_, y = t                      # wildcard
for (i, x) in enumerate(xs)   # destructuring in for-loop heads
f((a, b)) = a + b             # in parameters
g((; name)) = name

# "constructor patterns", "type tests" and "guards" are written as methods + conditions:
area(c::Circle) = π * c.r^2           # match on type
area(s::Square) = s.side^2
fact(n::Integer) = n <= 1 ? 1 : n * fact(n - 1)
classify(x) = x isa Number ? :num : x isa AbstractString ? :str : :other
@enum E a b; name(e::E) = e == a ? "A" : "B"   # literal cases by comparison
```

**(sketch)** Dispatch on `Val{x}` gives literal matching on values lifted into types (`f(::Val{:get}) = …`), at the cost of a specialization per value.

## 8. Expressions and control flow

```julia
if x < 0
    "neg"
elseif x == 0
    "zero"
else
    "pos"
end                                 # an expression; value of the taken branch, else nothing
y = x > 0 ? x : -x                  # ternary (spaces required)
x > 0 && println("positive")        # short-circuit as control flow
isempty(v) || error("not empty")

begin                               # compound expression (no new scope); value of last
    a = 1
    a + 1
end
z = (a = 1; b = 2; a + b)           # parenthesized compound expression

while i <= 3
    i += 1
end
for i = 1:3 end                     # `=`, `in` and `∈` are interchangeable here
for x in xs end
for x ∈ xs end
for (k, v) in dict end
for i in 1:3, j in 1:i              # nested loops in one header; `break` exits both
    println((i, j))
end
for i in 1:10
    iseven(i) && continue
    i > 7 && break
end

[x^2 for x in 1:10]                 # comprehension → Vector
[x for x in xs if x > 0]            # with a filter
[(i, j) for i in 1:3, j in 1:2]     # multi-dimensional: 3×2 Matrix
[(i, j) for i in 1:3 for j in 1:i]  # flattened nested loops
Float64[x / 2 for x in 1:4]         # typed comprehension
Dict(k => v^2 for (k, v) in d)      # generator passed to a constructor
sum(x^2 for x in 1:10)              # generator expression: lazy, no array
(x for x in xs)                     # a Base.Generator value
```

**(sketch from manual: Control flow, Arrays)** There is no `do`-notation for monads, no `with`/`let…in` expression beyond `let … end`, and no `switch`.

**Labeled blocks and value-carrying `break` (1.14 edition).** **(real, `@label`, `break` and `continue` docstrings)**

```julia
julia> result = @label myblock begin
           for i in 1:10
               if i > 5
                   break myblock i * 2  # exits the @label block with value 12
               end
           end
           0  # default value if no break
       end
12

julia> for i in 1:3
           @label inner for j in 1:3
               if j == 2
                   continue inner
               end
               println((i, j))
           end
       end
```

`@label expr` makes an anonymous block that a plain `break` (or `break _ value`) exits. The older `@label name` / `@goto name` pair is an unconditional jump within one top-level statement.

## 9. Operators

Highest to lowest precedence. Operators in parentheses parse with that precedence but have no methods in `Base`. **(real, manual: Mathematical operations, "Operator Precedence and Associativity")**

| Category | Operators | Associativity |
| --- | --- | --- |
| Unary quote | `:` (as in `:sym`) | — |
| Field access | `.` | Left (no spaces around) |
| Postfix unary | `'` (adjoint) | Left |
| Declaration | `::` | Left |
| Exponentiation | `^` (`↑ ↓ ⇵ ⟰ ⟱ ⤈ ⤉ ⤊ ⤋ ⤒ ⤓`, …) | Right |
| Unary | `+ - ! ~ √ ∛ ∜ <: >:` (`¬ ⋆ ± ∓`) | Right |
| Juxtaposition | `2x`, `2(x+1)` | — |
| Bitshift | `<< >> >>>` | Left |
| Fraction | `//` | Left |
| Multiplication | `* / ÷ % & ∘ \ ∩ ⊼` (`⋅ × ⋆ ⊗ ⊘ ⊠ ⊡ ⊓ ∧`, …); `*%` (1.14) | Left (`*` varargs) |
| Addition | `+ - \| ∪ ⊻ ⊽` (`++ ± ∓ ⊕ ⊖ ⊞ ⊟ ⊔ ∨ $`, …); `+% -%` (1.14) | Left (`+`, `++` varargs) |
| Dots | `:` `...` (`.. … ⁝ ⋮ ⋱ ⋰ ⋯`) | Left (`:` groups by three) |
| Pipe | `\|>` | Left |
| Pipe | (`<\|`) | Right |
| Comparison | `in isa > < >= ≥ <= ≤ == === ≡ != ≠ !== ≢ ∈ ∉ ∋ ∌ ⊆ ⊈ ⊊ ≈ ≉ ⊇ ⊉ ⊋ <: >:` (`⊂ ⊄ ∝ ∥`, …) | Chaining |
| Control flow | `&&` then `\|\|` | Right |
| Arrow | (`← → ↔ ↚ ↛ ↢ ↣ ↦ ↤ ↮ ⇎ ⇍ ⇏ ⇐ ⇒ ⇔`, …) | Right |
| Ternary | `? :` | Right |
| Pair | `=>` | Right |
| Assignment | `= += -= *= /= //= \= ^= ÷= %= <<= >>= >>>= \|= &= ⊻= ->` (`~ ≔ ⩴ ≕ :=`) | Right |
| Tuple | `,` | Varargs |

Notes from the same section, as code:

```julia
-2^2          # -(2^2) == -4: unary minus binds looser than ^ on the left
2^-3          # 2^(-3): but tighter on the right
1 < x <= 3    # chained comparison: 1 < x && x <= 3 (evaluation order unspecified)
a + b + c     # parsed as +(a, b, c)
a, b = c      # top-level assignment is lower than comma: (a, b) = c
x .+ y        # every binary operator has a dotted broadcasting form (§17)
x .= y; x .+= 1               # dotted assignment: in place
a === b       # identity ("egal"); == is value equality; ≈ is isapprox
x ⊻ y         # xor (\xor); ÷ is integer division (\div)
A \ b         # left division: solve A*x = b
A'            # adjoint (conjugate transpose)
f(xs...)      # splat (postfix ...)
p => q        # Pair
Base.operator_precedence(:+)  # 11 — query precedence; `.` is 18 since 1.15-DEV
```

**User-defined operators.** Any operator symbol from the parser's list can get methods (`⊕(a, b) = …`). New operators are made by appending suffixes (combining marks, sub/superscripts, primes) to existing ones; they inherit the base operator's precedence: `+̂ₐ″`, `⋆′`. No user-declared precedence or new operator characters.

## 10. Errors

```julia
throw(ArgumentError("bad input"))     # throw any value; conventionally an Exception subtype
error("message")                      # throw(ErrorException("message"))

struct ParseFailure <: Exception      # custom exception
    line::String
end
Base.showerror(io::IO, e::ParseFailure) = print(io, "cannot parse ", e.line)

try
    risky()
catch e                               # catch everything; filter by testing the type
    e isa KeyError || rethrow()       # rethrow() continues with the current exception
    @warn "missing key" exception = e
else                                  # runs only if no exception (1.8)
    println("ok")
finally                               # always runs
    cleanup()
end

try risky() catch; nothing end        # no variable; `catch;` or newline needed before a body
x = try parse(Int, s) catch; 0 end    # try is an expression
current_exceptions()                  # the exception stack inside a catch (1.7)

@assert n > 0 "n must be positive"    # AssertionError; may be disabled at some optimization levels
@boundscheck checkbounds(A, i)        # elided under @inbounds by callers
```

**(sketch from manual: Control flow, "Exception handling")** No `?`/`!`/`try` sugar for results and no checked exceptions. The convention for expected failure is returning `nothing` (`tryparse`, `findfirst`, `match`) and testing with `isnothing`, `something(x, default)` or `@something` (1.7). There is no `defer`; `finally` and do-block functions (`open(f, path)`) release resources.

## 11. Effects, async and concurrency

No effect declarations, effect rows, handlers or `async`/`await` keywords exist. Concurrency is library calls and macros over tasks. **(sketch from manual: Asynchronous programming, Multi-threading; 1.14 cancellation from release notes)**

```julia
t = @task work()                     # create a Task (coroutine), not started
schedule(t); wait(t)
t = @async work()                    # start on the current thread (sticky)
t = Threads.@spawn work()            # start on any thread in the default pool
Threads.@spawn :interactive ui()     # choose a threadpool
Threads.@spawn :samepool more()      # same pool as the caller (1.12)
fetch(t)                             # wait and return the result (rethrows as TaskFailedException)

@sync begin                          # wait for every task started lexically inside
    @async a()
    Threads.@spawn b()
end
Threads.@threads for i in 1:n        # split a loop across threads
    out[i] = f(i)
end
Threads.@threads [f(i) for i in 1:n] # threaded comprehension (1.14)

ch = Channel{Int}(32)                # bounded queue
put!(ch, 1); take!(ch)
for x in ch                          # iterate until closed
    println(x)
end
ch = Channel{Int}() do c             # generator-style producer task
    for i in 1:3; put!(c, i); end
end
close(ch)

lk = ReentrantLock()
@lock lk push!(shared, x)            # lock for the expression
lock(lk) do
    push!(shared, x)
end
mutable struct Acc
    @atomic n::Int                   # atomic field
end
@atomic a.n += 1
@atomic v[3] += 4                    # atomic element update (1.12)
x = Threads.Atomic{Int}(0); Threads.atomic_add!(x, 1)

using Base.ScopedValues              # dynamic scope inherited by child tasks (1.11)
const LEVEL = ScopedValue(1)
@with LEVEL => 2 begin
    LEVEL[]                          # 2 here and in tasks spawned here
end

Base.@cancel_check                   # 1.14: cancellation point in compute-bound code
wait(ev; cancel = nothing)           # 1.14: shield a blocking call from cancellation
src = Base.CancellationTokenSource() # 1.14: cancel!(src) cancels its subtree
```

Generators in the Python sense do not exist; lazy sequences are generator expressions, `Iterators.*`, `Channel` producers, or a type implementing `iterate`. Resource scopes are `try`/`finally` and do-blocks. Distributed computing (`Distributed` stdlib) adds `@spawnat`, `remotecall`, `@distributed`.

## 12. Ownership and memory syntax

None in the type system: no move, borrow, lifetime, linearity or region syntax. What exists:

```julia
struct P; x::Int; end            # immutable: value semantics, stored inline when isbits
mutable struct M; x::Int; end    # mutable: heap object with identity
mutable struct C; const id::Int; x::Int; end   # per-field immutability (1.8)
push!(v, 1)                      # `!` naming convention for mutation (not checked)
copy(v); deepcopy(v)             # explicit copies
r = Ref(0); r[] += 1             # a mutable box
Vector{Float64}(undef, n)        # uninitialized allocation
Memory{Float64}(undef, n)        # fixed-size buffer primitive (1.11)
p = pointer(v); unsafe_load(p)   # raw pointers (Ptr{T})
GC.@preserve v unsafe_load(pointer(v))   # keep v alive while its pointer is used
@inbounds v[i]                   # drop the bounds check (UB if wrong)
finalizer(close, obj)            # GC-time cleanup for a mutable object
Libc.malloc(n); Libc.free(p)     # manual memory outside the GC
unsafe_wrap(Array, p, n; own = true)
```

**(sketch from manual: Memory management, Calling C; see [memory](memory.md))** There are no `unsafe` blocks; unsafe operations are functions and macros named `unsafe_*` or `@inbounds`.

## 13. Modules and visibility

```julia
module Geometry                  # a module is a namespace (and a global scope)
using LinearAlgebra              # bring a package's exported names into scope
using Statistics: mean, std      # only these names
using Base.Iterators: take as first_n   # rename (1.6)
import Base: show, +             # import to ADD METHODS to these functions
import JSON                      # only the module name; use JSON.parse
import JSON as J                 # module alias (1.6)
using .Sub                       # relative: a submodule of this module
using ..Parent                   # relative: the parent module

export Point, area               # names that `using Geometry` brings into scope
public helper                    # public API but not brought in by `using` (1.11)

include("shapes.jl")             # paste-evaluate another file into this module

function __init__()              # run at load time (after precompilation)
end

module Sub                       # nested module
end
end # module Geometry

baremodule Tiny                  # module without implicit `using Base`
end

Geometry.area(x)                 # qualified access always works, exported or not
```

**(sketch from manual: Modules)** There are no `private` modifiers: everything is reachable by qualification; `export`/`public` declare intent, and marking a name both is an error (1.12). A package is a directory with `Project.toml` and `src/<Name>.jl` defining `module <Name>`; `using Name` loads it through the active environment. Every module implicitly has `Core`, `Base` (except `baremodule`), `eval` and `include`. Script entry point: `function @main(args) … end` (1.11; parenthesis-free since 1.12).

## 14. Metaprogramming syntax

### Quoting, splicing, `Expr`

```julia
:x                          # Symbol
:(a + b * c)                # Expr(:call, :+, :a, Expr(:call, :*, :b, :c))
quote                       # multi-statement quote (Expr(:block), with line numbers)
    x = 1
    x + 1
end
:($a + b)                   # $ splices the value of a into the expression
:(f($(args...)))            # splat a list of expressions
:(:($$x))                   # $$ splices from an outer quote level
QuoteNode(:sym)             # quote without interpolation
Expr(:call, :+, 1, 2)       # build directly
Meta.parse("1 + 1")         # string → Expr
eval(ex); @eval f(x) = $val # evaluate at module top level
Meta.@lower x .+ 1          # show lowered form
```

### Macros

```julia
macro sayhello(name)                     # receives syntax, returns syntax
    return :(println("Hello, ", $name))
end
@sayhello "world"                        # space-separated arguments
@sayhello("world")                       # parenthesized: no space before (
(@info "msg"
    x = 1
    y = 2)                               # 1.14 edition: paren-wrapped macrocall spans lines
@m [1, 2]                                # one argument, a vector
@m[1, 2]                                 # also a macro call with a vector argument

macro time2(ex)                          # hygiene: locals renamed, globals resolved here
    quote
        local t0 = time_ns()
        local val = $(esc(ex))           # esc: resolve the user's code at the call site
        println((time_ns() - t0) / 1e9)
        val
    end
end
@gensym tmp                              # fresh hygienic names
__source__, __module__                   # implicit macro arguments
@macroexpand @time2 f(x)                 # show the expansion
macro r_str(p) Regex(p) end              # string macro: r"…" calls @r_str
macro shout_cmd(s) uppercase(s) end      # command macro: shout`…`
```

### Code from types: `@generated`

```julia
@generated function unroll(t::NTuple{N, Any}) where {N}
    :( tuple($((:(t[$i] * 2) for i in 1:N)...)) )  # body computed from the TYPE, per specialization
end

function f(x)
    if @generated
        :(x * 2)                         # generated version
    else
        x * 2                            # fallback; must behave the same (not checked)
    end
end
```

### Attribute-like macros (annotations and pragmas)

```julia
@inline f(x) = x + 1          @noinline g(x) = x
@inbounds a[i]                @propagate_inbounds h(a, i) = a[i]
@simd for i in eachindex(x) … end          @fastmath x * y + z
@nospecialize(x)              @specialize
Base.@constprop :aggressive k(x) = x
Base.@assume_effects :foldable fact(n) = …  # unchecked: false claims are UB
@static if Sys.iswindows() … end           # compile-time conditional on constants
@deprecate old(x) new(x)
@__MODULE__  @__FILE__  @__LINE__  @__DIR__  @__FUNCTION__ (1.13)
Base.Experimental.@opaque x -> x + 1        # opaque closure (experimental)
Base.Experimental.@overlay MT f(x) = …      # overlay method table (experimental)
```

### Reflection

```julia
typeof(x); fieldnames(Point); fieldtypes(Point{Int}); methods(+)
@which 1 + 2.0                 # the method dispatch picks
@code_lowered f(1); @code_typed f(1); @code_warntype f(1); @code_llvm f(1); @code_native f(1)
@code_typed sum(::Vector{Float64})   # type annotations as stand-ins for values (1.13)
Base.infer_effects(f, (Int,))
invokelatest(g, x)             # call in the newest world age
@invoke f(x::Real)             # call a less specific method explicitly (1.9)
```

**(sketch from manual: Metaprogramming, Performance tips; Base docstrings)** See [metaprogramming](metaprogramming.md) for semantics.

## 15. Specification and proof syntax

None: no contracts, invariants, refinements, ghost code or proof forms. The nearest constructs are run-time checks and tests:

```julia
@assert 0 <= p <= 1 "probability out of range"
struct Port                                    # invariant via inner constructor
    n::Int
    Port(n) = 0 ≤ n ≤ 65535 ? new(n) : throw(ArgumentError("bad port $n"))
end
x::Int                                         # type assertion

using Test
@testset "arith" begin                         # tests are macros, not syntax
    @test 1 + 1 == 2
    @test 0.1 + 0.2 ≈ 0.3
    @test_throws DomainError sqrt(-1.0)
    @test_throws ErrorException "bad" error("bad")   # type + message pattern (1.13)
    @inferred sum([1, 2])                      # fails if the return type is not inferred
    @test_broken flaky()
end
```

**(sketch from Test stdlib docs)** `jldoctest` blocks in docstrings are executed by Documenter. `Base.@assume_effects` is a trusted claim, not a checked one ([verification](verification.md)).

## 16. Foreign interface

```julia
len = @ccall strlen("hello"::Cstring)::Csize_t           # C call: arg::CType, then ::ReturnType
t = @ccall time(C_NULL::Ptr{Cvoid})::Clong
@ccall "libfoo".bar(x::Cint, y::Cdouble)::Cvoid          # explicit library
@ccall printf("%d %s\n"::Cstring; 1::Cint, "a"::Cstring)::Cint   # varargs after `;`
ccall((:strlen, "libc"), Csize_t, (Cstring,), "hello")   # older function form
r = Ref{Cint}(0); @ccall get_value(r::Ref{Cint})::Cvoid; r[]     # out-parameter
@ccall gc_safe=true long_compute()::Cvoid              # GC may run during the call (1.12)
@ccall cancel_handler=(fn, state) slow()::Cint         # 1.14: cancellation callback
@ccall reset_safe=true gmp_op()::Cvoid                 # 1.14: async unwind allowed

cmp = @cfunction(mycompare, Cint, (Ptr{Cdouble}, Ptr{Cdouble}))   # C function pointer
Base.@ccallable function entry(x::Cint)::Cint            # export a C entry point (trimmed binaries)
    x + 1
end
Base.llvmcall("ret i32 %0", Int32, Tuple{Int32}, x)      # inline LLVM IR
const LIB = LazyLibrary("libfoo")                        # loaded on first use (1.11)
```

**(sketch from manual: Calling C and Fortran code; 1.12/1.14 release notes)** C types: `Cint`, `Cuint`, `Clong`, `Csize_t`, `Cdouble`, `Cfloat`, `Cchar`, `Cstring`, `Cwstring`, `Ptr{T}`, `Ref{T}`; an `isbits` struct matches the C struct with the same fields. Python, R and C++ interop are packages (PythonCall.jl, RCall.jl, CxxWrap.jl) with their own macros (`py"…"`, `R"…"`).

## 17. Language-specific forms: indexing, slicing, broadcasting, dataframes

### Indexing and slicing

```julia
A = reshape(collect(1:12), 3, 4)   # 3×4 Matrix, column-major, 1-based
A[1]          # linear index
A[2, 3]       # Cartesian index
A[end]        # `end` inside brackets = lastindex along that dimension
A[begin, end] # `begin` = firstindex (1.4)
A[end-1, :]   # `:` = whole dimension → a COPY (Vector)
A[2:end, 1]   # range slice → copy
A[1:2:end, :] # step
A[end:-1:1, 1]# reverse
A[[1, 3], [2, 4]]   # index vectors → 2×2 copy
A[A .> 6]     # logical (boolean mask) indexing → Vector
A[CartesianIndex(2, 3)]
A[:]          # all elements as a Vector (copy)
Z = fill(7); Z[]    # zero-dimensional indexing
t[2]; nt.a; nt[:a]  # tuples and named tuples
d["k"]              # Dict: getindex
s[1]; s[2:4]        # strings: BYTE indices; s[nextind(s, 1)] for the next char

A[1, :] = [9, 9, 9, 9]   # indexed assignment (shapes must match, 1.14)
A[:, 1] .= 0             # broadcast assignment into a slice
setindex!(A, 5, 1, 1)    # what A[1, 1] = 5 calls
v = view(A, :, 2)        # SubArray aliasing A (no copy)
v = @view A[:, 2]        # same
@views s = sum(A[2:end, 1])    # every slice in the expression becomes a view
A'                        # adjoint; transpose(A)
vec(A), reshape(A, 4, 3), permutedims(A)
eachindex(A), axes(A, 1), CartesianIndices(A)   # index-generic iteration
```

**(sketch from manual: Arrays)** `A[i, j]` lowers to `getindex(A, i, j)`, `A[i] = x` to `setindex!(A, x, i)`, `end` to `lastindex(A, d)`, so any type can define indexing. Slices copy; views alias ([arrays-and-dataframes](arrays-and-dataframes.md#2-copies-views-and-aliasing)).

### Broadcasting dots

```julia
sin.(x)               # broadcast(sin, x)
f.(x, y)              # elementwise over both; shapes expand along singleton dimensions
x .+ y; x .* 2; x .^ 2; .-x; .!mask     # dotted operators
x .== y; a .&& b; a .|| b               # comparisons and short-circuit forms (.&&, .|| 1.7)
y .= f.(x)            # in-place: fused into one loop writing y
y .+= 1               # y .= y .+ 1
@. y = 2x^2 + sin(x)  # @. dots every call and operator in the expression
@. y = $sort(x) + 1   # $ protects a call from @.
f.(x, Ref(table))     # Ref(...) or (v,) makes an argument act as a scalar
getproperty.(pts, :x) # broadcast field access
[1, 2] .+ [10 20]     # 2-vector with 1×2 → 2×2 matrix
xs .|> abs            # broadcast pipe
broadcast(+, x, y); broadcast!(+, out, x, y)   # function forms
```

**(sketch from manual: Functions "Dot syntax", Mathematical operations "Vectorized dot operators")** Nested dotted calls fuse into one loop; a non-dotted call ends the fused expression. Operators that never broadcast: `:= $= ?: in isa : .. $ :: . ' ... -> ,` (the manual's exception list).

### Dataframe forms (DataFrames.jl and DataFramesMeta.jl packages)

Not language syntax: ordinary calls, `Pair`s and macros. **(real/sketch from [DataFrames.jl](https://dataframes.juliadata.org/stable/) and [DataFramesMeta.jl](https://juliadata.org/DataFramesMeta.jl/stable/) docs)**

```julia
using DataFrames, DataFramesMeta, Statistics

df = DataFrame(a = 1:4, b = ["M", "F", "F", "M"])
df.a                 # column, no copy
df[!, :a]            # column, no copy
df[:, :a]            # column, copy
df[2, :b]            # one cell
df[df.a .> 2, :]     # rows by mask, all columns (copy)
df[:, [:a, :b]]      # column subset
df.c = df.a .* 2     # add a column

# mini-language: source => function => target
select(df, :a, :b => ByRow(uppercase) => :B)
transform(df, [:a, :c] => ((x, y) -> x + y) => :d)
combine(groupby(df, :b), :a => mean => :mean_a, nrow => :n)
transform(df, AsTable([:a, :c]) => ByRow(r -> r.a + r.c) => :e)
subset(df, :a => ByRow(>(1)))

# DataFramesMeta: column symbols as variables inside macros
@transform(df, :d = :a + :c)       # whole-column expression
@rtransform(df, :e = :a * 2)       # row-wise (r prefix)
@subset(df, :a .> 2)
@rsubset(df, :b == "F")
@select(df, :a, :z = :a .^ 2)
@orderby(df, -:a)
@by(df, :b, :m = mean(:a))
col = :a; @transform(df, :w = $col .+ 1)   # $ refers to a column named by a variable
@chain df begin                    # thread a value through steps (Chain.jl)
    @rsubset(:a > 1)
    @by(:b, :m = mean(:a))
    @orderby(:m)
end
```

Column names are checked when the code runs; misspelling one is an `ArgumentError` at run time.

### Other Julia-specific forms

```julia
∑ = sum; ∑([1, 2])       # Unicode identifiers entered by LaTeX tab completion (\sum<tab>)
x ∈ s, x ∉ s, A ⊆ B      # Unicode infix operators
√2, ∛8                   # Unicode prefix operators
f(x) = x |> sqrt         # also works as `f = sqrt`
`echo $(files)`          # command interpolation: an array splices as separate words
run(pipeline(`ls`, `wc -l`))
```

## 18. A complete file

**(sketch)** A small job queue: module, abstract and parametric types, inner constructor, `@kwdef`, `@enum`, multiple dispatch, keyword and variadic arguments, closures, comprehension and generator, broadcasting, string interpolation, exceptions with `finally`, a macro, tasks and channels, a test set, and a `@main` entry point.

```julia
module Jobs

using Statistics: mean
export Job, Queue, submit!, drain!, @timed_job

@enum Status pending running done failed

abstract type AbstractJob end

struct Job{F} <: AbstractJob
    name::String
    work::F                                   # parametric: specializes on the closure type
    priority::Int
    function Job(name, work::F; priority::Int = 0) where {F}
        isempty(name) && throw(ArgumentError("job needs a name"))
        new{F}(name, work, priority)
    end
end

Base.@kwdef mutable struct Queue
    jobs::Vector{AbstractJob} = AbstractJob[]
    status::Dict{String, Status} = Dict{String, Status}()
    const lock::ReentrantLock = ReentrantLock()
end

describe(j::Job) = "$(j.name) (p=$(j.priority))"
describe(q::Queue) = join(describe.(q.jobs), ", ")

function submit!(q::Queue, jobs::AbstractJob...)
    @lock q.lock for j in jobs
        push!(q.jobs, j)
        q.status[j.name] = pending
    end
    sort!(q.jobs; by = j -> -j.priority)
    return q
end

macro timed_job(name, body)
    :(Job($(esc(name)), () -> begin
        t0 = time(); r = $(esc(body)); (r, time() - t0)
    end))
end

function drain!(q::Queue)
    results = Channel{Tuple{String, Any}}(length(q.jobs))
    @sync for j in q.jobs
        Threads.@spawn begin
            @lock q.lock q.status[j.name] = running
            try
                put!(results, (j.name, j.work()))
                @lock q.lock q.status[j.name] = done
            catch err
                @lock q.lock q.status[j.name] = failed
                put!(results, (j.name, err))
            end
        end
    end
    close(results)
    empty!(q.jobs)
    return Dict(name => r for (name, r) in results)
end

end # module

using Test, .Jobs

@testset "Jobs" begin
    q = Jobs.Queue()
    submit!(q, Job("sum", () -> sum(1:10); priority = 2), @timed_job("sq", sqrt.([4.0, 9.0])))
    @test Jobs.describe(q) == "sum (p=2), sq (p=0)"
    out = drain!(q)
    @test out["sum"] == 55
    @test first(out["sq"]) == [2.0, 3.0]
    @test_throws ArgumentError Job("", () -> 1)
end

function @main(args)
    println("ran ", length(args), " args")
    return 0
end
```

## 19. Syntax that changed recently or is unstable

```julia
# edition 1.14 (opt in with julia.edition = "1.14" in Project.toml, or [compat] julia = "1.14")
typegroup struct A; b::B; end; struct B; a::A; end end     # mutually recursive structs
@label blk begin … break blk value … end                    # labeled, value-carrying break
continue inner                                              # labeled continue
x +% y; x -% y; x *% y                                      # explicitly wrapping arithmetic
(@info "msg"
    x = 1)                                                  # multi-line paren macrocall
```

| Version | Change |
| --- | --- |
| 1.15-DEV (`master`) | `--trim` CLI flag removed (trimming via JuliaC.jl / `Compiler` APIs); `Base.operator_precedence(:.)` is 18 |
| 1.14 | Editions; `typegroup`; labeled `break`/`continue` and `@label` blocks; wrapping `+% -% *%`; multi-line parenthesized macro calls; arbitrary-width `primitive type`; `Threads.@threads` comprehensions; `@ccall cancel_handler=`/`reset_safe=` |
| 1.13 | `@__FUNCTION__`; `@test_throws Type pattern expr`; introspection macros accept `::T` placeholders |
| 1.12 | `function @main(args)` without parentheses; `@atomic v[i] += x`; `Base.Fix{N}`; constant/struct redefinition under world age; `public` + `export` on one name is an error |
| 1.11 | `public` keyword; `@main` entry point; `ScopedValue`/`@with`; `Memory{T}` |
| 1.10 | JuliaSyntax.jl becomes the parser; `Base.@pure` deprecated for `@assume_effects` |
| 1.8 | `try … else`; `const` fields in `mutable struct`; typed globals `x::Int = 1`; property destructuring `(; a) = x` |
| 1.7 | `;;` n-dimensional concatenation; `.&&`/`.||`; `@something` |
| 1.6 | `import A as B`; `a, b... = xs` slurping |
| 0.7/1.0 | Removed: `type` → `mutable struct`, `immutable` → `struct`, `abstract T` → `abstract type T end`, `bitstype` → `primitive type`, `typealias` → `const`, `function f{T}(x::T)` → `where T` |

**Unstable or experimental:** everything under `Base.Experimental` (`@opaque`, `@overlay`, `@sync`), `@generated` restrictions (partly enforced), macro hygiene (the legacy scope pass is slated to be disabled; JuliaLowering.jl's automatic hygiene is "not active by default yet"; `macroexpand(...; legacyscope=false)` since 1.13), `EXPERIMENTAL_EDITION`, and the 1.14 edition's AST-carried editions, which "require hygienic macros, which are not present in edition 1.14" ([tooling](tooling.md#7-stability-policy-and-editions)).

## Sources

All read 2026-12-20, from a shallow clone of https://github.com/JuliaLang/julia (`master`, `VERSION` 1.15.0-DEV), whose `doc/src` is the published manual at https://docs.julialang.org/en/v1/.

- Manual: `variables.md` (identifiers, underscore names), `variables-and-scoping.md`, `integers-and-floating-point-numbers.md` (literals, separators, coefficients), `strings.md` (escapes, interpolation, triple quotes, non-standard literals), `mathematical-operations.md` (operator tables, precedence and associativity, dot operators, updating operators), `functions.md` (definitions, varargs, keywords, destructuring, do-blocks, composition, dot syntax), `control-flow.md` (compound expressions, conditionals, loops, exceptions, tasks), `types.md` (declarations, parametric and `UnionAll` types, `Type{T}`, value types, `typegroup`), `constructors.md`, `methods.md`, `modules.md`, `metaprogramming.md`, `arrays.md` (literals, concatenation, comprehensions, indexing, broadcasting), `calling-c-and-fortran-code.md`, `asynchronous-programming.md`, `multi-threading.md`, `editions.md`, `style-guide.md`.
- `doc/src/base/base.md` "Keywords" (reserved, two-word and contextual keywords).
- Docstrings in `base/docs/basedocs.jl` (`break`, `continue`, `typegroup`, `+%`, `*%`) and `base/essentials.jl` (`@label`, `@goto`).
- JuliaSyntax.jl in the same tree: `src/julia/kinds.jl` (keyword kinds, contextual keywords), `src/julia/parser.jl` (`typegroup` only a keyword from 1.14), https://github.com/JuliaLang/julia/blob/master/src/julia-parser.scm (the full operator list referenced by the manual).
- Release notes `HISTORY.md` (1.0–1.14) and `NEWS.md` (1.15-DEV) for version tags.
- DataFrames.jl docs, https://dataframes.juliadata.org/stable/ ; DataFramesMeta.jl docs, https://juliadata.org/DataFramesMeta.jl/stable/ (macro names; the `@rtransform`/`@rsubset`/`$col` forms are from the package docs as recalled, *unverified* against the current release).
