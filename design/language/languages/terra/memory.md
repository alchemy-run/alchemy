# Terra: memory model

Terra manages memory like C: values live in registers, on the stack, or in memory the program obtained from `malloc` (or any C allocator) and must `free` itself. The compiler inserts no frees, no counts and no checks. The only language-level help is `defer`, which runs a call at the end of a block. Around this sits a second, garbage-collected world: Lua (LuaJIT), which holds every Terra function, type and quote as a GC'd object while the program is being built, and can allocate Terra values that its collector later frees. Automatic destructors (RAII) exist only as an open pull request. Back to [overview](overview.md); the compiler and targets are on [runtime](runtime.md).

| | |
| --- | --- |
| Mechanism | Manual (`malloc`/`free` from C) for Terra data; tracing GC (LuaJIT) for the meta-level objects and for values Lua allocates |
| Decided when | Entirely at run time, by the program; the compiler only lays out stack frames |
| GC? | Not for Terra code. Lua's GC exists in the same process during JIT use and is absent from binaries saved with `saveobj` |
| RC? | None |
| Annotations | None for memory; `defer` for cleanup; casts `[&T](C.malloc(...))` |
| What can go wrong at run time | Everything C allows: leaks, use-after-free, double free, dangling stack pointers, out-of-bounds, uninitialized reads, data races, stack overflow; plus Lua freeing memory a Terra pointer still uses, and leaked JIT code |

Snippets are **(real)** when copied or lightly abridged from a cited source (the Terra repository's `docs/`, `tests/`, `lib/`, `src/`, or the RAII pull request), and **(sketch)** when written for this page. Terra was not installed or run; no output below was produced by running it.

---

## 1. The model in one example

A heap array, a stack struct, a `defer`, and a pointer that outlives what it points to. **(sketch)**

```lua
local C = terralib.includec("stdlib.h")

struct Buf { data : &double; n : int }      -- Lua evaluates this: a Terra type, itself a GC'd Lua object

terra sum(n : int) : double
    var b : Buf                              -- stack: 16 bytes in sum's frame, fields uninitialized
    b.data = [&double](C.malloc(sizeof(double) * n))   -- heap: n doubles from C's allocator
    b.n = n
    defer C.free(b.data)                     -- queued: runs when this block exits, on every return path
    var s = 0.0
    for i = 0, n do
        b.data[i] = i                        -- no bounds check
        s = s + b.data[i]
    end
    return s                                 -- s copied out; then the deferred free runs; b's frame dies
end

terra leak() : &double
    var x = 1.0
    return &x                                -- accepted: a pointer to a dead stack slot
end

print(sum(10))                               -- Lua: converts 10 to int, JIT-compiles sum, calls it
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `b` (the struct) | `sum`'s stack frame | Nobody: the frame is popped on return |
| `b.data[0..n)` | C heap | The `defer`red `C.free`, after the `return` value is computed |
| `leak`'s result | Points to a popped frame | Nobody; reading it is undefined behaviour |
| `Buf`, `sum`, `leak` as objects | Lua heap | LuaJIT's GC, when unreachable; `sum`'s machine code is never freed (§8) |

## 2. Where values live

| Place | How a value gets there |
| --- | --- |
| Registers / stack | Every `var` and parameter. Aggregates (structs, arrays, tuples, vectors) are passed and returned by value, laid out per the C ABI |
| C heap | `C.malloc`/`C.realloc`, or any allocator imported with `includec` |
| Global data | `global(T, init)` and `constant(T, init)`: one instance in the JIT's memory, or in the object file's data section after `saveobj` |
| Lua heap | `terralib.new(T)` (LuaJIT `ffi.new`): "This object will be garbage collected if it is no longer reachable from Lua" (`docs/api.md`) |
| GPU memory | Pointers with an LLVM address space; CUDA allocation through the CUDA runtime |

Values are unboxed everywhere: a struct is its fields, an array its elements, a `vector(float,4)` a SIMD register. The layout is C's: `__getentries` lists fields in order, unions overlap, and the compiler lays them out "linearly by default" (PLDI 2014 §3). There is no hidden header and no compiler-chosen reordering, which is what lets `includec` share structs with C and what the exotype papers rely on for AoS/SoA layouts.

The standard library's `S.Object` decorator offers a stack-allocated object whose destructor is deferred to the end of the caller's block **(real, `lib/std.t`)**:

```lua
T.methods.salloc = macro(function()
    return quote
        var t : T
        defer t:destruct()
    in
        &t
    end
end)
```

The `quote … in &t end` splices a declaration and a `defer` into the calling block and returns a pointer to the stack slot: the macro gives the call site a scope-bound object without any language feature for it.

## 3. Who frees, and when

The program frees, by calling a C function. The compiler inserts nothing except the calls queued by `defer`.

### `defer`

`defer` queues a function call to run when the enclosing block exits, in reverse order of `defer` statements, including on `return` and `break`. **(real, `docs/getting-started.md`)**

```lua
do
    var f = C.fopen("some_file.txt", "r")
    defer C.fclose(f) -- This file gets closed...
    C.fprintf(f, "Hello defer\n")
end                   -- ... at the end of the block.
```

The docs mark `defer` **Experimental**. Its rules, from the compiler's `semanticcheck` and the failure tests (real message strings, `src/terralib.lua`):

| Rule | Message |
| --- | --- |
| The deferred thing must be a call | `deferred statement must resolve to a function call` |
| Not inside `if`/`while` conditions or `and`/`or` | `defer statements are not allowed in conditional expressions` |
| A `goto` may not jump into or out of a deferred scope | `goto crosses the scope of a deferred statement` |

`break` and `return` run the deferred calls of every block they leave. **(real, `tests/deferbreak.t`)**

```lua
terra doit()
    d(0)
    for i = 0,10 do
        defer d(2*i+2)
        if true then
            defer d(2*i + 1)
            if i == 8 then
                break
            end
        end
    end
    d(19)
end
```

Arguments of the deferred call are evaluated at the `defer` statement, like Go's `defer`: `tests/defer.t` runs `d(0); defer side(3,d(1)); d(2)` and its counter check only passes if `d(1)` runs before `d(2)` and `side`'s own `d(3)` runs at exit (inferred from the test's ordering check; not run).

### Cost per operation

Allocation and freeing cost whatever the chosen C allocator costs; Terra adds nothing. A `defer` costs the call it schedules.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| Memory is not freed while referenced | Not at all | — |
| Pointer validity, bounds | Not at all | — |
| Initialization | Not at all (`var b : double` is "undefined until it is assigned") | — |
| Types of loads and stores | Compile time | Type checker, but every pointer cast is allowed explicitly |
| Cleanup on every block exit | Compile time (scheduling) | `defer` lowering |
| `goto` does not skip a `defer` | Compile time | `semanticcheck` |
| A variable reference is inside its binder (scope extrusion) | Compile time of the receiving function | `semanticcheck` ([metaprogramming §3](metaprogramming.md#scope-extrusion-is-caught-late)) |
| Atomicity | Run time, only where `terralib.cmpxchg`/`atomicrmw`/`fence` are used | LLVM |
| Data races | Not at all | — |
| Stack overflow | Run time, by the OS (crash) | — |
| Lua-owned memory kept alive while Terra uses it | Not at all | Programmer must keep a Lua reference |

## 5. Aliasing, sharing and mutation

Every value is mutable unless it is a `constant`. Pointers alias freely, and a write through one is visible through all. There is no `const`, no `restrict`, no borrow and no copy-on-write. Assignment of a struct copies its bytes (a shallow copy: pointers inside are duplicated, not their targets). The receiver rule for methods inserts `&` implicitly, so `a:add(b)` passes a pointer to `a` and the method may mutate it. **(real, `docs/getting-started.md`)**

```lua
terra doit(c : Complex)
    var pc = &c
    return pc.real --sugar for (@pc).real
end
```

In-place update of "immutable" values does not arise: nothing is immutable. Regent, the main Terra-based language, adds what Terra lacks: "Regent has improved information about aliasing through type, field, and region-based analysis" and passes it to its vectorizer (Regent SC 2015 §4.7). That knowledge lives in Regent's compiler, not in Terra's types.

## 6. Linearity, affinity, uniqueness in the types

None. **Linear** means used exactly once, **affine** at most once, **unique** the only reference ([concepts](../../concepts.md#6-affine-and-linear-values)); Terra's types say none of these.

### The RAII proposal (open, not merged)

Pull request #689 ("RAII-V3 - automated resource management", opened 2025-06-12, last activity 2026-08-16, unmerged on 2026-12-20) adds compiler-called methods. **(real, `docs/raii.md` on the contributor's branch)**

| Method | Role |
| --- | --- |
| `A.methods.__init(self : &A)` | "Optionally user-implemented, auto-generated with memory zero-initialized" |
| `A.methods.__dtor(self : &A)` | "User-implemented, auto-generated for aggregates with managed fields" |
| `(A or B).methods.__copy(from : &A, to : &B)` | "User-implemented, auto-generated for aggregates with copyable fields" |
| `A.methods.__move(from : &A, to : &A)` | "Auto-generated to handle move semantics for resource transfer" |
| `__move__(x)`, `__handle__(x)` | Force a move; get a bit-copy without ownership |

A type with `__dtor` is **managed**; the compiler then inserts `__init` after declarations without initializers and a deferred `__dtor` for every local not returned:

```
terra foo(x : A)
    var y : A, z : A
    ...
    defer x:__dtor()    --generated by the compiler
    defer z:__dtor()    --generated by the compiler
    return y
end
```

**(real, same document)** Passing an lvalue by value copies (if `__copy` exists) or moves; an rvalue always moves; `&T` borrows. A move is `memcpy` followed by re-initializing the source, so a use after a move reads a zeroed object rather than a dangling one. The document is candid about what is not checked: "Planned safety features … Initialization Tracking: … Flags use of uninitialized variables (e.g., after a move) as compile errors" and "Constant References (`const&`) … Allows safe, unsynchronized sharing in parallel programs" are both future work, and "The implementation is not aware of when an actual heap allocation is made and therefore assumes that a managed variable always carries a heap resource."

The feature is enabled by `require "terralibext"`, which changes the language for the rest of the process. The maintainer's review comment (2026-08-16): "for anything as fundamental as RAII the final version should be integrated directly so it's available all the time, which would also avoid questions about what happens when you transitively load `terralibext` via a dependency." The same review attached an AI-generated audit of places where the documentation and implementation disagree; the author replied that they would resume in October. No further activity was visible on 2026-12-20.

## 7. Closures

Terra has **no closures** in the object language. A `terra` function is defined by Lua, not inside another Terra function, so it cannot capture Terra locals. What exists instead:

| Mechanism | What is captured | When | Where it lives |
| --- | --- | --- | --- |
| A `terra` function written inside a Lua function | Lua values in scope, copied in as constants or references at definition | Compile time | Machine code; captured constants baked in |
| A function pointer `{int} -> int` | Nothing | — | A code address |
| A struct `{ fn : {&opaque, int} -> int; env : &opaque }` | Whatever the program puts in `env` | Run time | Wherever `env` was allocated; freed by hand |
| `terralib.cast({int}->{}, luafunction)` | A Lua closure | Run time | A LuaJIT FFI callback into the Lua VM |

The first row is Terra's substitute for a closure: a *staged* closure whose environment is fixed at compile time. **(real, `docs/getting-started.md`)**

```lua
local mymath = {}
for i = 1,10 do
    mymath["pow"..tostring(i)] = terra(a : double)
        var r = 1
        for i = 0, i do
            r = r * a
        end
        return r
    end
end
```

Each of the ten functions "captures" a different `i`, by value, at definition. Such a function can be copied (as a pointer), called any number of times, sent to another thread, and saved to an object file, because it has no run-time environment. A run-time environment must be built by hand, and nothing tracks who frees it.

## 8. Cyclic and shared data

Cycles are ordinary pointers; there is nothing to collect and nothing to break. Freeing a cyclic structure means walking it with a visited set or knowing its shape. Shared immutable data is any memory several pointers reach; nothing marks it immutable.

### The meta-level heap and leaked code

Terra functions, types, quotes and symbols are Lua objects collected by LuaJIT's GC. Their compiled code is not. The JIT uses LLVM's MCJIT, and the compiler's own comment says **(real, `src/tcompiler.cpp`)**:

```cpp
// MCJIT can't free individual functions, so we need to leak the generated code
```

so a long-running program that keeps generating functions (an auto-tuner, a DSL compiling user input) grows its code memory monotonically. The 2016 TODO lists "tests for garbage collection of objects that mix LLVM state with Lua state to check for memory leaks from dangling references" (`TODO.txt`).

## 9. Resources that are not memory

`defer` is the mechanism; there are no destructors in released Terra.

```lua
terra doit6(a : int)
    defer d(2)
    d(0)
    if a == 0 then
        defer d(1)
        return 4
    end
    d(1)
    return 3
end
```

**(real, `tests/defer.t`)** Both paths run `d(2)` last.

### On errors

Terra has no exceptions ("no exceptions, avoiding complexity", `_terraforcpp.txt`); errors are return values, and `defer` runs on every `return`. Two non-local exits bypass that reasoning:

| Exit | `defer` runs? |
| --- | --- |
| `return`, `break`, end of block | Yes |
| `goto` out of a deferred scope | Rejected at compile time |
| C `longjmp` (the C++ guide suggests "consider longjmp, setjmp") | No (unverified; `longjmp` bypasses compiled cleanup in C) |
| A Lua `error` raised from Terra through a cast Lua function (the tests do this: `errint = terralib.cast(int -> {}, error)`) | Unverified: LuaJIT unwinds to the enclosing `pcall`; whether Terra frames' deferred calls run was not found in the sources |
| `abort()`, a crash | No |

`lib/std.t`'s `S.Object` adds `destruct` (recursively destructing fields that have a `destruct` method) and `delete` (`destruct` then `free`) as library methods called by hand or via `salloc`'s `defer`.

## 10. Effects, continuations and async

Terra has no effects, continuations, coroutines or async in the object language ([effects](effects.md)). Lua has coroutines, which run at the meta level and do not interact with Terra memory except that a Terra frame cannot be part of a suspended Lua coroutine in any documented way. Concurrency in Terra code is whatever C libraries provide (§11). Multi-shot continuations, the hard case for memory models, cannot be expressed.

## 11. Concurrency

Threads come from C (`pthread`), and Terra code may be called on them because it does not touch Lua's runtime. The test suite **(real, abridged, `tests/pthreads.t`)**:

```lua
C = terralib.includecstring [[
#include <pthread.h>
#include <stdio.h>
]]

acc = global(int[4])

terra forkedFn(args : &opaque) : &opaque
  var threadid = @[&int](args)
  C.printf("threadid %d\n",threadid)
  acc[threadid] = threadid
  return nil
end

terra foo()
  var thread0 : C.pthread_t
  ...
  var args = arrayof(int,0,1,2,3)
  C.pthread_create(&thread0,nil,forkedFn,&args[0])
  ...
  C.pthread_join(thread0,nil)
```

Nothing prevents two threads writing the same location. Atomics are experimental built-ins mapping to LLVM instructions: `terralib.cmpxchg`, `terralib.atomicrmw`, `terralib.fence`, with explicit LLVM memory orderings **(real, `docs/api.md`)**:

```lua
var i = 1
terralib.atomicrmw("add", &i, 20, {ordering = "acq_rel"})
```

The SNAPL paper presents this separation as the design: "We can run Terra code in another thread (we use pthreads directly) without worrying about interaction with Lua's runtime or garbage collector." The reverse direction is not safe by default: calling a Lua function from a Terra thread re-enters a single Lua VM (unverified in Terra's docs; LuaJIT states are single-threaded).

Regent adds what Terra lacks for parallelism: tasks over logical regions with declared privileges, and "a program with correct serial execution produces identical results on parallel and distributed machines" (Regent abstract). That guarantee is Regent's type system, compiled to Terra.

## 12. Escape hatches

Everything is an escape hatch. In addition:

| Hatch | What it does |
| --- | --- |
| `terralib.includec` / `includecstring` | Imports C functions and types through Clang; calls have "no additional overhead" and can inline "if the source of the C function is available" |
| `terralib.linkllvm`, `linkllvmstring` | Links LLVM bitcode (e.g. from `clang++ -emit-llvm`) for cross-language inlining |
| `terralib.intrinsic(name, type)` | Any LLVM intrinsic |
| `terralib.asm` | Inline assembly (`inlineasm` node in the AST) |
| `terralib.attrload` / `attrstore` | Non-temporal, volatile, aligned loads and stores |
| Custom allocators | Ordinary Terra code; nothing is privileged about `malloc` |

## 13. What can still go wrong

| Failure | Possible? | Notes |
| --- | --- | --- |
| Use after free, double free | Yes | No checks |
| Dangling stack pointer | Yes | `return &x` compiles |
| Out-of-bounds | Yes | "There are no run time checks for arrays out of bounds, invalid pointers, etc." |
| Uninitialized read | Yes | Locals are undefined until assigned |
| Leaks | Yes | Missing `free`; and JIT code is never freed (§8) |
| Lua frees memory Terra uses | Yes | `terralib.new` objects are GC'd when Lua no longer references them |
| Process-specific pointers in saved code | Yes | Lua-allocated aggregates referenced from Terra are baked as integer addresses, also in `saveobj` output ([metaprogramming §12](metaprogramming.md#12-cross-stage-values-that-do-not-travel)) |
| Data races | Yes | No checks |
| Stack overflow | Yes | No checks |
| OOM | Whatever `malloc` returns (`nil`) | Programmer must check |
| GC pauses in Terra code | No | Terra code never runs Lua's collector unless it calls into Lua |
| Fragmentation | Allocator's problem | — |

## 14. Proofs and erasure

n/a: Terra has no prover and no erased types. Types do not survive compilation at all (there are no run-time type descriptors unless generated, [metaprogramming §8](metaprogramming.md#8-reflection-on-functions-and-code)).

## 15. Other targets

| Target | Memory |
| --- | --- |
| Native (x86-64, AArch64, PPC64le), JIT or `saveobj` | As above |
| NVIDIA GPUs (`terralib.cudacompile`, `nvptx64-nvidia-cuda`) | GPU address spaces via pointer address spaces; allocation through CUDA; Terra code "can run where Lua cannot" (SNAPL) |
| AMD GPUs (LLVM 13+), Intel GPUs via SPIR-V (experimental) | Same model; release notes advise LLVM 18 with ROCm 6 because older combinations "generate bad code to varying degrees" |
| WebAssembly | Not documented as a target. The code generator has a Wasm calling-convention path (`Triple::ArchType::wasm32`/`wasm64` in `tcompiler.cpp`) and 1.1.0 lists "Fixes for WASM calling convention"; memory would be linear memory managed by a C allocator (unverified) |
| JavaScript | None |

## 16. Performance evidence

All numbers are the authors', from 2013–2015, on one machine (Core i7-3720QM) with LLVM 3.x; none are current.

| Claim | Source | Trust |
| --- | --- | --- |
| DGEMM auto-tuner "within 20% of ATLAS", ">60% of peak GFLOPs", "over 65 times faster than the naïve unblocked code", ~200 lines | PLDI 2013 §6.1 | Medium: single core, 2013 |
| Orion stencil DSL: area filter 3.4× and fluid solver 2.3× faster than hand-written C, given vectorization and line buffering | PLDI 2013 Fig. 8 | Medium: the speedups come from schedules the C code did not use |
| Class-system dispatch "within 1% of analogous C++ code" | PLDI 2013 §6.3.1 | Microbenchmark |
| AoS vs SoA: vertex normals 3.42 vs 2.20 GB/s, translation 9.90 vs 14.2 GB/s | PLDI 2013 Fig. 9 | Shows layout control, not Terra vs C |
| Serializer 7.00 GB/s vs Kryo 432 MB/s; assembler 1.64–15 GB/s vs Chrome's ~700 MB/s | PLDI 2014 §7 | Medium: specialized to the benchmark |
| Reverse-mode AD: runtime comparable to Stan, 25% smaller peak tape memory | PLDI 2014 §7.3 | One workload |
| `nbody` and `fannkuch` "within 5% of the speed of their C equivalents when compiled with Clang" | Website front page (`docs/index.md`) | Vendor claim, no table |
| Regent "achieves performance comparable to hand-tuned Legion" | Regent SC 2015 | Three applications, 2015 |

No measurement of allocation behaviour exists because there is no allocation machinery to measure.

## 17. What it costs the programmer

Everything a C programmer pays, plus two Terra-specific costs.

| Cost | Example |
| --- | --- |
| Every allocation and free by hand | `[&T](C.malloc(sizeof(T)))` / `C.free(p)` |
| Cleanup ordering | `defer` per resource; `S.Object`'s `destruct` called by hand or via `salloc` |
| Two heaps in one process | Values from `terralib.new` are GC'd by Lua; values from `malloc` are not; both are `&T` in Terra |
| Baked constants | A Lua value referenced in Terra is frozen at definition; a Lua-allocated aggregate becomes a raw address |
| Closures by hand | Environment structs plus function pointers |

The few memory-related compiler errors are scheduling rules, not safety rules:

```
goto crosses the scope of a deferred statement
defer statements are not allowed in conditional expressions
deferred statement must resolve to a function call
```

(real message strings, `src/terralib.lua`; output format around them not reproduced).

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch)**

```lua
terra double_in_place(xs : &double, n : int64)
    for i = 0, n do
        xs[i] = xs[i] * 2
    end
end
```

Always in place: there is no notion of "uniquely held". If another pointer aliases `xs`, it sees the change. A vectorized version would use `vector(double,4)` loads through `@[&vector(double,4)](&xs[i])`, as the DGEMM kernel does.

### 2. Call a closure twice

No closures. Two ways **(sketch)**:

```lua
-- (a) staged: the "captured" heap value is fixed when the function is generated
local C = terralib.includec("stdlib.h")
local function makeAdder(k)                       -- k is a Lua number known at definition
    return terra(x : int) : int return x + k end
end
local add5 = makeAdder(5)
local apply_twice = macro(function(f, x) return `f(f(x)) end)
terra demo() return apply_twice(add5, 1) end      -- 11

-- (b) run-time environment by hand
struct Closure { fn : {&opaque, int} -> int; env : &opaque }
terra addk(env : &opaque, x : int) : int return x + @[&int](env) end
terra apply_twice2(f : Closure, x : int) : int
    return f.fn(f.env, f.fn(f.env, x))
end
terra demo2() : int
    var k = [&int](C.malloc(sizeof(int)))
    @k = 5
    defer C.free(k)
    return apply_twice2(Closure { addk, k }, 1)
end
```

(a) has no run-time environment at all. (b) works, and the environment is freed by the `defer`; if `apply_twice2` stored `f` somewhere, it would dangle after `demo2` returns, and nothing would say so.

### 3. Tree with parent pointers

**(sketch)**

```lua
local C = terralib.includec("stdlib.h")
struct Node { label : int; parent : &Node; kids : &&Node; nkids : int }

terra mk(label : int, parent : &Node) : &Node
    var n = [&Node](C.malloc(sizeof(Node)))
    n.label, n.parent, n.kids, n.nkids = label, parent, nil, 0
    return n
end

terra free_tree(n : &Node) : {}
    for i = 0, n.nkids do free_tree(n.kids[i]) end
    C.free(n.kids)
    C.free(n)
end
```

The back pointer is a plain `&Node`. Freeing follows the child edges only; following `parent` would loop. Whether `free_tree` is correct is the programmer's knowledge, not the compiler's.

### 4. Open a file, use it, guarantee it is closed

**(sketch, after the `defer` example in `docs/getting-started.md`)**

```lua
local C = terralib.includec("stdio.h")
terra first_char(path : rawstring) : int
    var f = C.fopen(path, "r")
    if f == nil then return -1 end
    defer C.fclose(f)                 -- runs on both returns below
    var c = C.fgetc(f)
    if c == C.EOF then return -2 end  -- the failure path: fclose still runs
    return c
end
```

Guaranteed for `return`/`break`; not for `longjmp`, `abort`, or (unverified) a Lua error raised through a callback. `C.EOF` only exists if Clang's import turned the macro into a number ("It will also import any macros whose definitions are a single number"); `EOF` is `(-1)` in glibc, which may not qualify (unverified).

### 5. Share a large immutable value between two threads

**(sketch, after `tests/pthreads.t`)**

```lua
local C = terralib.includecstring [[
#include <pthread.h>
#include <stdlib.h>
]]
struct Job { data : &double; n : int64; out : double }

terra work(arg : &opaque) : &opaque
    var j = [&Job](arg)
    var s = 0.0
    for i = 0, j.n do s = s + j.data[i] end
    j.out = s
    return nil
end

terra both(data : &double, n : int64) : double
    var a = Job { data, n, 0 }
    var b = Job { data, n, 0 }        -- same pointer: no copy
    var t1 : C.pthread_t; var t2 : C.pthread_t
    C.pthread_create(&t1, nil, work, &a)
    C.pthread_create(&t2, nil, work, &b)
    C.pthread_join(t1, nil); C.pthread_join(t2, nil)
    return a.out + b.out
end
```

No copy and no counting; correctness rests on nobody writing `data` while the threads run and on `data` outliving the joins. Nothing checks either.

### 6. Use after free / use after move

**(sketch)**

```lua
local C = terralib.includec("stdlib.h")
terra uaf() : int
    var p = [&int](C.malloc(sizeof(int)))
    @p = 42
    C.free(p)
    return @p          -- compiles; undefined behaviour at run time
end
```

Accepted by the compiler, no run-time trap (unless the C library or a sanitizer catches it). There is no "move" in released Terra. Under the RAII proposal, `var b = __move__(a)` would leave `a` re-initialized by `__init` (zeroed by default), so a later use reads a zero object; compile-time detection is listed as planned.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Manual memory in the object language, GC in the meta-language (Terra) | Generators are easy to write; generated code has no runtime and predictable performance | No safety at all in generated code; two heaps meet at raw pointers |
| Compartmentalized runtimes: generated code never calls the generator's runtime | Runs on threads, GPUs, in saved binaries without the meta runtime | Cross-stage values must be data; references into the generator's heap need a rule (Terra has none) |
| `defer` as the only cleanup construct | Simple, explicit, works with `return`/`break`; `goto` checked | Must be written per resource; skipped by non-local exits |
| Destructors added by a library that changes compilation (`terralibext`) | No new keywords | Language behaviour depends on what was loaded; the maintainer objects to this shape |
| Staged closures (environments fixed at generation time) | Zero-cost specialization; closures that can be saved to object files | No run-time capture; dynamic closures by hand |
| C layout for every value, no hidden headers | Free interop with C, CUDA, and hand-chosen layouts (AoS/SoA) | Layout becomes part of every type's meaning |
| An unfreeable JIT (MCJIT) | Simple | Unbounded code growth in long-running generators |

(analysis) For a new language with a pure semantics, the transferable idea is not the manual heap but the *split*: a stage that may allocate and collect freely, producing code for a stage that has no collector. That split only stays safe if what crosses between them is checked; Terra shows what goes wrong when it is not (baked pointers, Lua-collected memory).

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

None. No existing page in this repository mentions Terra. Within Terra's own sources, three statements are out of date and noted on the relevant pages: the 2013/2014 papers' lazy type checking (changed in 2016, [metaprogramming §7](metaprogramming.md#7-when-type-checking-happens-the-papers-are-out-of-date-here)), the website front page's "An escape is evaluated when a Terra function is _compiled_", and `api.md`'s reference to an "asynchronous compilation" section that does not exist.

## Sources

All read 2026-12-20.

- Terra repository at commit 97e1791 (2026-08-18), https://github.com/terralang/terra: `docs/getting-started.md` (pointers, `malloc`, `defer`, scoping, closures by staging), `docs/api.md` (`terralib.new` GC, globals, constants, atomics, intrinsics, includec, linkllvm), `docs/_terraforcpp.txt` (no exceptions, no RAII, no runtime checks, allocation, `longjmp` advice), `docs/index.md` (performance claims), `README.md`, `CHANGES.md` (GPU and Wasm notes), `TODO.txt`, `lib/std.t` (`S.Object`, `salloc`, `destruct`, `Vector`), `src/terralib.lua` (`semanticcheck` defer rules, constant conversion), `src/tcompiler.cpp` (MCJIT leak comment, pointer constants, Wasm calling convention), tests `defer.t`, `deferbreak.t`, `pthreads.t`, `fails/defer.t`, `fails/defergoto.t`.
- PLDI 2013, PLDI 2014 and SNAPL 2015 papers (`docs/*.pdf` in the repository): layout, compartmentalized runtimes, threads, GPUs, performance.
- RAII pull request https://github.com/terralang/terra/pull/689 (state, dates, review comments) and its design document `docs/raii.md` at https://github.com/renehiemstra/terra/blob/raii-v3-refac/docs/raii.md.
- Regent, SC 2015, http://regent-lang.org/images/regent2015.pdf: aliasing information, serial-equivalence guarantee, performance.
- In this repo: [concepts.md](../../concepts.md), [memory-concepts.md](../../memory-concepts.md) (vocabulary only; it does not cover Terra).

Not verified: whether `defer`'s deferred calls run when a Lua error unwinds through Terra frames; whether `C.EOF` imports; whether Lua callbacks from non-main threads are rejected or simply unsafe; Wasm as a working target; signed-overflow semantics. None of the sketches were compiled.
