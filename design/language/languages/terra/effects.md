# Terra: effects, errors, concurrency

Terra's object language has no effect system, no exceptions, no async and no continuations: it is C's control flow plus `defer`, `goto`, `switch` and multiple return values, and errors are return codes. Everything effect-like lives elsewhere: in C libraries (threads, I/O), in experimental LLVM atomics, or in Lua at the meta level, where errors are Lua errors raised during code generation and coroutines are available to generators. This page is short because the material is. Back to [overview](overview.md).

Snippets are **(real)** when copied from the Terra repository (docs, tests, compiler) and **(sketch)** otherwise.

---

## 1. No effects in types

A Terra function type is `{params} -> {results}`; nothing records I/O, allocation, failure or non-termination. Any function can call any C function imported with `includec`.

```lua
local C = terralib.includecstring [[
   #include <stdio.h>
]]

terra main()
    C.printf("hello, world\n")
end
```

**(real, `docs/getting-started.md`)** (analysis) For capability-style reasoning (IAM derived from what code may call, [design §11.2](../../design.md#112-iam-from-effect-rows)), Terra offers only what a meta-program can see: the set of global functions a compiled function references is recorded by the compiler (`globalsused` on each function definition, `src/terralib.lua`) and could be walked from Lua, but it is not an API.

## 2. Errors

### In Terra code: return values

"no exceptions, avoiding complexity" and "throw x; // no exceptions, consider using longjmp,setjmp" (`docs/_terraforcpp.txt`). The idiom is a status code or a tuple. **(sketch)**

```lua
terra parse(s : rawstring) : {bool, int}
    if s == nil then return false, 0 end
    return true, C.atoi(s)
end

terra use(s : rawstring)
    var ok, v = parse(s)        -- tuples destructure
    if not ok then return -1 end
    return v
end
```

`panic`-like failure is `C.abort()`; `lib/std.t`'s `assert` macro prints the file and line (captured from the quote's tree at compile time) and aborts **(real)**:

```lua
S.assert = macro(function(check)
    local loc = check.tree.filename..":"..check.tree.linenumber
    return quote
        if not check then
            C.printf("%s: assertion failed!\n",loc)
            C.abort()
        end
    end
end)
```

### In Lua: errors during generation

Generator code raises ordinary Lua errors; the compiler wraps every call into user code (escapes, macros, property functions, `__cast`) so the message carries both the Lua stack and the Terra location being checked. The 2016 release notes show it **(real, `CHANGES.md`)**:

```
error.t:2: NYI - dosomething
stack traceback:
    [C]: in function 'error'
    error.t:2: in function 'dosomething'
    error.t:5: in function 'userfn'
    error.t:10: Errors reported during evaluating Lua code from Terra
        var c = [dosomethingmore(d)]
                               ^
    .../terra/src/terralib.lua:1748: in function 'evalluaexpression'
    ...
    error.t:9: in main chunk
```

The type checker collects type errors per definition and aborts with "Errors reported during typechecking." (real string). Before 2016 it tried to recover after errors in user code; the release notes call the result "long inscrutable error messages" and the change stopped recovery for those.

User-defined `__cast` functions signal "not applicable" by raising a Lua error; the compiler tries the next one ("The Terra compiler will try any applicable `__cast` metamethod until it finds one that works (i.e. does not call `error`)"). Errors are control flow at the meta level.

### Crossing the boundary

A Lua function cast to a Terra type can be called from Terra and can raise. The test suite uses this to fail tests from Terra code **(real, `tests/defer.t`)**:

```lua
errint = terralib.cast(int -> {}, error)
terra d(a : int)
    if cur ~= a then
        C.printf("found %d while expecting %d\n",a,cur)
        errint(cur)
    end
    cur = cur + 1
end
```

How the Lua error unwinds through the Terra frames (and whether pending `defer`s run) is not documented (unverified).

## 3. Concurrency

| Layer | Mechanism | Status |
| --- | --- | --- |
| Threads | C libraries (`pthread_create`), called directly | Works; tested in `tests/pthreads.t` |
| Atomics | `terralib.cmpxchg`, `terralib.atomicrmw`, `terralib.fence` with LLVM orderings and sync scopes | Experimental (since 1.0.0) |
| GPU kernels | `terralib.cudacompile`; AMD GPUs; SPIR-V | CUDA mature; AMD and SPIR-V newer |
| Task parallelism | None in Terra; Regent adds tasks and regions on Legion | Regent is a separate language |
| Data-race freedom | None | — |

```lua
var i = 1
terralib.cmpxchg(&i, 2, 3, {success_ordering = "acq_rel", failure_ordering = "monotonic"})
terralib.cmpxchg(&i, 1, 4, {success_ordering = "acq_rel", failure_ordering = "monotonic"})
```

**(real, `docs/api.md`)** The design point that makes threads work is "compartmentalized runtimes": Terra code never calls into Lua unless told to, so it can run "in another thread (we use pthreads directly) without worrying about interaction with Lua's runtime or garbage collector" (SNAPL 2015).

## 4. Cancellation, resources, handlers, continuations

| Concern | Terra |
| --- | --- |
| Cancellation | None |
| Resources | `defer` ([memory §9](memory.md#9-resources-that-are-not-memory)) |
| Handlers / algebraic effects | None |
| Continuations | None; `goto` within a function; `setjmp`/`longjmp` via C |
| Async | None |

## 5. Lua coroutines at the meta level

Lua 5.1 coroutines (LuaJIT) are available to generators like any Lua feature. They run while code is being built, never inside Terra code. The test suite uses one to run a failing compilation inside a coroutine (`tests/ssimple.t`); an old pull request, "debug.traceback does not handle coroutines" (#182), was closed on 2026-12-17 (whether merged was not checked). No documented pattern uses coroutines for code generation.

(analysis) A generator that wanted effect handlers (to collect bindings, or let-insert declarations as MetaOCaml's `genlet` does) would use Lua's mutable state or coroutines; Terra's `quote … in … end` and `escape … emit … end` are the built-in substitutes for let-insertion.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| No effects in the object language; all policy at the meta level | Object language stays C-simple; generators enforce what they like | Nothing checks effects in generated code; IAM-style inference has nothing to read |
| Errors as Lua exceptions during generation, with Terra locations attached | Good error messages for generator bugs | Meta-level control flow by exception (`__cast` search) |
| Run-time code isolated from the generator's runtime | Threads and GPUs for free | Callbacks into the generator are unsafe across threads |

## Sources

All read 2026-12-20 from the Terra repository at commit 97e1791: `docs/getting-started.md`, `docs/api.md` (atomics, `__cast`, `terralib.cast`), `docs/_terraforcpp.txt` (no exceptions), `CHANGES.md` (error-reporting change and example), `lib/std.t` (`assert`), `src/terralib.lua` (`invokeuserfunction`, diagnostics, `globalsused`), tests `defer.t`, `pthreads.t`, `ssimple.t`. SNAPL 2015 (`docs/snapl-devito.pdf`). Issue #182 state from the GitHub API. Not verified: unwinding of Lua errors through Terra frames.
