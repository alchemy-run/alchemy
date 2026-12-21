# Terra

> A low-level, C-like, statically typed language whose every function, type and code fragment is a value of Lua. Lua code runs first and builds Terra code out of quotes, escapes and computed types; LLVM then compiles that code to native machine code that runs with no Lua in sight.

Made by Zachary DeVito, Pat Hanrahan, Alex Aiken and others at Stanford (PLDI 2013), maintained by Elliott Slaughter · first public release 2013, current release 1.2.2 (2026-08-14) · runs on LuaJIT + LLVM 11–22, targets x86-64, AArch64, PPC64le, NVIDIA/AMD GPUs, SPIR-V (experimental) · maintained, low traffic; no commits from 2026-08-19 to 2026-12-20.

Snippets are **(real)** when copied or lightly abridged from a cited source (the Terra repository's `docs/`, which is the source of [terralang.org](https://terralang.org), its `tests/`, or the papers) and **(sketch)** when written for this page from documented forms. Terra was not installed or run for this research. The syntax is on [syntax](syntax.md); the research assessment is on [assessment](assessment.md).

---

## The pitch in one program

A Lua loop generates ten specialized power functions, each with its exponent unrolled into straight-line multiplies; Lua calls one through the JIT, then writes one to an object file that links into a C program. **(real, `docs/index.md`; the `saveobj` line is a sketch following the docs' `terralib.saveobj("runlaplace.o", …)`)**

```lua
-- everything at the top level is Lua
function makePowN(N)
    local function emit(a, N)                  -- a Lua function that returns Terra code
        if N == 0 then return 1
        else return `a * [emit(a, N-1)]        -- ` quotes Terra; [ ] escapes back to Lua
        end
    end
    return terra(a : double)                   -- a Terra function is a Lua expression
        return [emit(a, N)]                    -- splice the generated multiply chain
    end
end

local mymath = {}
for n = 1, 10 do
    mymath["pow"..n] = makePowN(n)             -- ten different machine-code functions
end
print(mymath.pow3(2))                          -- 8: JIT-compiled by LLVM on first call

mymath.pow3:printpretty()                      -- the unrolled a * (a * (a * 1)); exact print format unverified
terralib.saveobj("pow3.o", { pow3 = mymath.pow3 })   -- a .o with no Lua inside
```

`makePowN` is ordinary Lua, run while the program is being built. `` `a * […] `` is a **quote** (code as a value) holding an **escape** (a Lua expression spliced into that code). The `terra(a : double) … end` expression is evaluated by Lua, which fixes `N` in the body, type-checks it, and returns a function object. The same file can JIT and call it, inspect it, or write it out as native code for a C linker: a generator, a compiler and its output in one process, sharing one lexical scope.

## What makes it different

### Lua is the compile-time language, and it shares scope with the code it builds

Any name in Terra code that is not a Terra variable is looked up in the surrounding Lua scope and its value is baked in when Lua evaluates the definition (**specialization**). **(real, `docs/getting-started.md`)**

```lua
local N = 4
terra powN(a : double)
    var r = 1
    for i = 0, N do       -- N is a Lua number: becomes the constant 4
        r = r * a
    end
    return r
end
N = 3
--powN still computes the 4th power
```

Lua tables are namespaces for free: `C.printf` resolves at definition time because `C` is a Lua table. The cost shows here too: mutating `N` afterwards is silently ignored.

### Quotes, escapes and symbols generate code hygienically

Backtick and `quote … end` build code; `[e]` and `escape … emit … end` splice; `symbol(T)` makes a fresh variable name when one fragment must define a variable another uses. **(real, `tests/blockescape.t`, `docs/getting-started.md`)**

```lua
terra foo()
    var c = 3
    escape
        for i = 1,10 do
            emit quote c = c + 1 end     -- ten statements, unrolled at definition
        end
    end
    return c
end
assert(foo() == 13)

local a = symbol(int)
defineA = quote var [a] = 3 end          -- defines the symbol's variable
twiceA  = `2*a                           -- uses the same variable
terra doit() defineA return twiceA end
```

The compiler keeps quotes **hygienic** (a quote's `var a` cannot capture or be captured by a user's `a`) and reports a spliced variable used outside its binder: `definition of variable with symbol … is not in scope in this context`.

### Types are Lua values, so generics are Lua functions

`int`, `&int`, `int[4]`, `vector(float,4)` and `struct { … }` are Lua expressions. A template is a memoized Lua function that returns a struct. **(real, `docs/_terraforcpp.txt`)**

```lua
function X(T)
    local struct X {
        myt : T
    }
    terra X:foo(t : T)
        self.myt = t
    end
    return X
end
-- only generate one struct per unique 'T'
X = terralib.memoize(X)

var x : X(int)
```

Nothing checks `X` itself; each instantiation is type-checked when it is built, like C++ templates without concepts, written in a real programming language.

### Exotypes: struct layouts and methods computed on demand

A struct's fields, methods, casts and operators can be answered by Lua functions the type checker calls lazily, in its `metamethods` table. **(real, PLDI 2014 §3)**

```lua
Student2.metamethods.__getentries = function()
    local file = io.open("data.csv","r") --e.g. name,year
    local titles = split(",",file:read("*line"))
    local data = split(",",file:read("*line"))
    local entries = {}
    for i,field in ipairs(titles) do
        local type = tonumber(data[i]) and int or rawstring
        entries[i] = { field = field, type = type}
    end
    return entries
end

Student2.metamethods.__methodmissing = macro(function(name,self,arg)
    local field = string.match(name, "set(.*)")
    if field then
        return quote self.[field] = arg end     -- obj:setyear(3) invented on demand
    end
    error("unknown method: "..name)
end)
```

The layout is a plain C struct decided by data read at compile time; the paper's generic proxy built this way ran at the speed of hand-written C++ ([metaprogramming §5](metaprogramming.md#5-exotypes-types-whose-layout-and-behaviour-are-computed)).

### Macros receive typed code

A `macro` runs during type checking and gets its arguments as already-typed quotes, so it can branch on their types. **(real, PLDI 2014)**

```lua
printnum = macro(function(num)
    local format
    if num:gettype() == float then
        format = "%f"
    else
        format = "%d"
    end
    return `C.printf([format],[num])
end)
terra printint(a : int) printnum(a) end
```

Since 2016 every quote is checked as soon as it is built, so generators can ask `q:gettype()`; the 2013/2014 papers describe the older lazy checking ([metaprogramming §7](metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here)).

### Generated code runs without the generator

Terra code never calls Lua's runtime unless told to, so it runs on pthreads, GPUs and in saved binaries. C headers import through an embedded Clang. **(real, `docs/getting-started.md`, `tests/cudahello.t` abridged)**

```lua
local C = terralib.includecstring [[
   #include <stdio.h>
]]
terra main() C.printf("hello, world\n") end
terralib.saveobj("hello", "executable", { main = main })   -- a native executable

local R = terralib.cudacompile({ bar = foo })              -- the same Terra as a CUDA kernel
```

Calling a C function costs nothing extra ("Since both clang … and Terra target the LLVM intermediate representation, there is no additional overhead"), and Terra can inline across it.

### The object language is C, with a strict `bool`

Sized integers, pointers (`&T`, `@p`), fixed arrays, SIMD vectors, nominal structs with unions, tuples, multiple returns, `defer`, `goto`, `switch`. No exceptions, no GC, no bounds checks. **(real, `docs/getting-started.md`)**

```lua
if 3 then end -- ERROR 3 is not bool
if 3 == 0 then end -- OK! 3 == 0 is bool

terra saxpy(a :float,  X : vector(float,3), Y : vector(float,3),)
    return a*X + Y                       -- SIMD arithmetic, scalar broadcast
end

do
    var f = C.fopen("some_file.txt", "r")
    defer C.fclose(f) -- This file gets closed...
    C.fprintf(f, "Hello defer\n")
end                   -- ... at the end of the block.
```

What surprises newcomers: `for i = 0, 10` is exclusive of 10 (Lua's is inclusive), `and`/`or` are bitwise on integers, `^` is xor in Terra but power in Lua, and implicit numeric conversions narrow silently (`var a : int8 = 300` is accepted, per the compiler's cast rules; [type-system §2](type-system.md#implicit-conversions-are-wide)).

### Reflection on every stage

Functions are Lua objects; you can print the typed tree, the LLVM IR and the assembly. **(real, `docs/getting-started.md`)**

```
> add1:disas()
definition     {double}->{double}

define double @add111(double) {
entry:
  %1 = fadd double %0, %0
  ret double %1
}
```

That makes run-measure-regenerate loops (auto-tuning) ordinary Lua: the PLDI 2013 DGEMM tuner reached within 20% of ATLAS in about 200 lines.

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Hand-specialized C speed from generic code | Lua computes exact code and types before LLVM sees them | Generators are untyped Lua; bad output shows up per input |
| Templates, namespaces, conditional compilation for free | Types and functions are Lua values; names are escapes | Definition order matters; later Lua mutation is ignored |
| User-defined layouts and class systems as libraries | Exotypes: lazily queried property functions | Termination and purity by convention only |
| Whole DSL compilers in one file (Regent, Darkroom, Opt) | Quotes + parser extensions + ASDL | Two languages to learn; DSL types opaque to Terra |
| Deployable native artifacts and GPU kernels | Compartmentalized runtimes; `saveobj`, `cudacompile` | Pointers into Lua's heap get baked into saved code |
| Zero-cost C interop | Clang header import, shared LLVM | Every C hazard: manual memory, no safety checks |

## Where it falls short

- No memory safety, no initialization checks, no RAII (an open PR, #689) — [memory](memory.md).
- No generics, sum types, enums or literal types in the object language; all abstraction is untyped Lua — [type-system](type-system.md).
- Nothing guarantees a generator emits well-typed code for all inputs — [metaprogramming §11](metaprogramming.md#11-limits).
- Implicit numeric conversions narrow silently — [type-system §10](type-system.md#10-soundness-and-known-holes).
- No effects, exceptions or async; errors are return codes — [effects](effects.md).
- The MCJIT leaks generated code; compile-time I/O is unrestricted and uncached — [runtime](runtime.md).
- No package manager, language server or formatter; docs partly predate a 2016 semantic change — [tooling](tooling.md).
- No verification story beyond a formal semantics of staging — [verification](verification.md).

## Try reading this

A small image kernel library: a memoized generic image type, a macro, a generated loop over a compile-time stencil, `defer`, C imports, and a test from Lua. **(sketch; every form is documented in `docs/getting-started.md` and `docs/api.md`; not compiled)**

```lua
local C = terralib.includecstring [[
#include <stdlib.h>
#include <stdio.h>
]]

-- a generic image type: one struct per pixel type
local Image = terralib.memoize(function(T)
    local struct Img { w : int; h : int; data : &T }
    terra Img:get(x : int, y : int) : T
        return self.data[y * self.w + x]
    end
    terra Img:set(x : int, y : int, v : T)
        self.data[y * self.w + x] = v
    end
    Img.metamethods.__typename = function(self) return "Image("..tostring(T)..")" end
    return Img
end)

local new = macro(function(typquote, n)
    local typ = typquote:astype()
    return `[&typ](C.malloc(sizeof(typ) * n))
end)

-- generate a convolution with the stencil unrolled at definition time
local function makeConv(T, stencil)               -- stencil: Lua list of {dx, dy, weight}
    local I = Image(T)
    return terra(src : &I, dst : &I) : bool
        if src.w ~= dst.w or src.h ~= dst.h then return false end
        for y = 1, src.h - 1 do
            for x = 1, src.w - 1 do
                var acc : T = 0
                escape
                    for _, s in ipairs(stencil) do
                        local dx, dy, wt = s[1], s[2], s[3]
                        emit quote acc = acc + [T](wt) * src:get(x + dx, y + dy) end
                    end
                end
                dst:set(x, y, acc)
            end
        end
        return true
    end
end

local blur = makeConv(float, { {-1,0,0.25}, {1,0,0.25}, {0,-1,0.25}, {0,1,0.25} })
local FI = Image(float)

terra test() : float
    var a = FI { 4, 4, new(float, 16) }
    var b = FI { 4, 4, new(float, 16) }
    defer C.free(a.data)
    defer C.free(b.data)
    for i = 0, 16 do a.data[i] = 1 end
    if not blur(&a, &b) then return -1 end
    return b:get(1, 1)
end

assert(test() == 1.0)                            -- Lua runs the JIT-compiled test
blur:printpretty()                               -- four unrolled multiply-adds per pixel
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every Terra construct, quotes/escapes/macros/metamethods, and the Lua syntax a Terra programmer needs |
| [assessment](assessment.md) | Status, what to take and leave for a new design, open questions, sources |
| [type-system](type-system.md) | C-like types, strict `bool`, wide implicit conversions, structs/tuples, methods, overloading, generics in Lua, soundness holes |
| [metaprogramming](metaprogramming.md) | The two-language model, the phase rule and its classic mistakes, exotypes, macros, reflection, a DSL compiler end to end |
| [staging-compared](staging-compared.md) | Terra beside MetaOCaml, LMS, Zig, Scala 3, Racket, Julia, Lean and Wing on the same axes |
| [effects](effects.md) | No effects or exceptions; errors as return values and Lua errors; threads and atomics through C and LLVM |
| [runtime](runtime.md) | Pipeline, MCJIT, `saveobj`, CPU/GPU targets, Clang import, LuaJIT FFI |
| [memory](memory.md) | Manual memory, `defer`, two heaps, staged closures, leaked JIT code, the RAII proposal |
| [verification](verification.md) | Terra Core semantics, the exotype termination theorem, testing |
| [tooling](tooling.md) | REPL, CMake/LLVM build, `require`, debugging by reflection, stability policy |
