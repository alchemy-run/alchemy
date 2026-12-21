# Idris 2: memory model

Idris 2 has quantities on every binder, including linear ones, but **linearity does not manage memory**. Quantities are checked, then dropped before code generation; the untyped intermediate code goes to a backend that brings its own memory manager. The default backend (Chez Scheme) and the Racket, Gambit and JavaScript backends use their host's tracing garbage collector. The experimental RefC backend counts references, frees eagerly and, since v0.8.0, reuses a constructor cell when a run-time check finds its count is 1, the same idea as Lean's and Koka's reuse, decided at run time, not from the types. What quantities do for memory is **erasure**: anything at quantity 0 (types, indices, proofs) costs nothing at run time, guaranteed by the type checker. Linearity is used for protocols and for libraries (linear arrays, sockets) whose only constructor hands the resource to a linear continuation, which makes in-place mutation safe by API design. Back to [overview](overview.md); the compiler pipeline is on [runtime](runtime.md#pipeline).

Version read: the repository at commit `0f3cee3` (2026-12-19, after v0.8.0): docs, `libs/`, `src/Compiler/`, `support/refc/`. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | Backend-specific: tracing GC (Chez, Racket, Gambit, JS); reference counting with eager frees and run-time-checked reuse (RefC, experimental) |
| Decided when | Erasure: compile time (quantity 0). Freeing: run time (GC or count reaching zero). Reuse in RefC: run time (`refCounter == 1`) at sites the compiler chose |
| Tracing GC? | Yes on the default backend. RefC: none, and no cycle collector |
| Reference counting? | RefC only; 16-bit counts, non-atomic, saturating ("immortal" at 65535) |
| Programmer annotations | Quantities `0`/`1` on binders (for erasure and protocols, not for memory); `onCollect` finalisers on foreign pointers |
| What goes wrong at run time | GC pauses and memory use (Chez); leaked cycles through `IORef` and counter saturation leaks (RefC); stack overflow; out of memory; `believe_me`/FFI misuse can crash ("segfaults or worse") |

---

## 1. The model in one example

`bump` adds one to every element of a list. **(sketch)**

```idris
bump : List Int -> List Int                   -- xs arrives unrestricted (ω); the type says nothing about sharing
bump xs = map (+ 1) xs                        -- map rebuilds every cons cell (map is %transform'ed to a tail-recursive mapTR)

main : IO ()
main = do
  let xs = [1 .. 1000000]                     -- heap: 1M cons cells (Chez: Scheme pairs/records; RefC: Idris2_Constructor)
  let ys = bump xs                            -- Chez: 1M new cells; old ones become garbage when xs is dead,
                                              --       collected at the next GC (generational, decided by Chez)
                                              -- RefC: at each cell, if refCounter == 1 the cell is reused for the
                                              --       result; otherwise a new cell is allocated and the old count drops
  printLn (length ys)                         -- end of main: Chez collects whenever it likes; RefC frees ys when its count hits 0
```

Making the argument linear does not change any of this:

```idris
bumpL : (1 xs : List Int) -> List Int         -- (sketch) the caller promises nothing about past sharing,
                                              -- and no backend sees the 1: it is gone before code generation
```

The difference between the two backends is not in the source at all. With the Chez backend, which is the default, the program runs on Chez's garbage collector; nothing the programmer writes affects when memory is freed.

## 2. Where values live

### Erased values live nowhere

A binder at quantity 0 is guaranteed absent at run time ([type-system](type-system.md#quantity-0-erasure)). Erased constructor fields are removed from the representation; erased function arguments are replaced by a placeholder (`'erased` in Scheme, `undefined` in JS, `NULL` in RefC). So `Vect n a` at run time is a list without lengths, and `Subset a p` is the value plus nothing.

```idris
data Subset : (type : Type) -> (pred : type -> Type) -> Type where   -- (real, backend cookbook)
  Element : (value : type) -> (0 prf : pred value) -> Subset type pred
-- "prf will be represented as Erased in the IR"
```

Atkey's QTT paper opens with exactly this problem: a naive length-indexed vector that stores each tail's length in unary "consumes memory space quadratic in the length of the list". Quantity 0 removes it by construction.

### Everything else is a boxed heap value

The cookbook: "Idris assumes that the back-end representation of the data is not strongly typed and that all the data type have the same kind of representation… Official backends represent primitive data types as boxed ones." There are no value types, no unboxed records, no layout control, no stack allocation in the language. Representation choices are made by the compiler from a constructor's shape (`ConInfo`): enums become integers, `Nat`-shaped types become `Integer`, list/option shapes get special encodings ([runtime](runtime.md#data-representation-decisions-made-before-the-backend)).

### RefC's layout

Every heap value starts with a 4-byte header: a 16-bit count, an 8-bit tag, 8 reserved bits. Small integers (`Int8`…`Int32`, `Bits8`…`Bits32`, `Char`) are **unboxed** into the pointer itself (low bits flag them) since v0.8.0; `Int64`/`Bits64`/`Double`/`Integer` are heap objects; `Nil`/`Nothing`-like constructors are `NULL`; small integer constants and literal strings are statically allocated "immortal" values.

```c
typedef struct {                              // (real, support/refc/_datatypes.h)
  // Objects that reach the maximum reference count will be immortalized.
  // This 'immortalization' feature is also utilized to prevent statically
  // allocated objects from being destroyed.
#define IDRIS2_VP_REFCOUNTER_MAX UINT16_MAX
  uint16_t refCounter;
  uint8_t tag;
  uint8_t reserved;
} Idris2_header;

typedef struct {
  Idris2_header header;
  int32_t total;
  int32_t tag;
  char const *name;
  Idris2_Value *args[];
} Idris2_Constructor;

typedef struct {
  Idris2_header header;
  void *f;
  uint8_t arity;
  uint8_t filled; // length of args.
  Idris2_Value *args[];
} Idris2_Closure;
```

Compare Lean's 8-byte header with a 32-bit count and a three-way single-threaded/shared/persistent split ([Lean memory](../lean4/memory.md#the-object-header)).

### Chez, Racket, Gambit, JS

Constructors are Scheme vectors/records or JS objects `{h: tag, a1: …}`; integers up to the host's fixnum range are immediates; everything else is on the host heap. Layout is the host's.

## 3. Who frees, and when

### Default: the host collector

On Chez (and Racket, Gambit, JS) memory is reclaimed by the host's tracing collector: Chez's is generational (general knowledge, not from the Idris docs). Idris inserts nothing. The v0.8.0 changelog touches the Chez GC only to fix shutdown ("cannot collect when multiple threads are active", now `collect-rendezvous`) and to use "a more efficient `collect-request-handler`". After v0.8.0, `sleep`, `usleep`, `system` and friends were changed so that "a thread blocked in one [no longer] made every other thread wait at its next garbage collection": Chez's collector is stop-the-world across threads.

### RefC: compiler-inserted counts, eager drops, run-time reuse

RefC's code generator tracks, per variable, whether it is **owned** (this scope holds a count) or **borrowed** (it does not); using a borrowed variable where ownership is needed calls `idris2_newReference`, and owned variables are dropped (`idris2_removeReference`) as soon as they are dead. v0.8.0: "Compiler can emit precise reference counting instructions where a reference is dropped as soon as possible. This allows you to reuse unique variables and optimize memory consumption."

```idris
||| Environment for precise reference counting.                       -- (real, src/Compiler/RefC/RefC.idr)
||| If variable borrowed (that is, it is not in the owned set) when used, call a function idris2_newReference.
||| If variable owned, then use it directly.
||| Reuse Map contains the name of the reusable constructor and variable
record Env where
  constructor MkEnv
  owned : Owned
  reuseMap : ReuseMap
```

When a `case` takes apart a constructor that is about to be dropped and the branch builds a constructor of the same name, the generated C tests the count at run time and reuses the cell:

```idris
emit EmptyFC $ "Idris2_Constructor* " ++ constr ++ " = NULL;"     -- (real, RefC.idr addReuseConstructor)
-- If the constructor variable is unique (has 1 reference), then assign it for reuse
emit EmptyFC $ "if (idris2_isUnique(" ++ sc ++ ")) {"
emit EmptyFC $ constr ++ " = (Idris2_Constructor*)" ++ sc ++ ";"
emit EmptyFC "}"
-- Otherwise, delete and duplicate constructor variables
emit EmptyFC "else {"
dupVars (conArgs \\ shouldDrop)
removeVars [sc]
```

```c
#define idris2_isUnique(x) ((x)->header.refCounter == 1)   // (real, support/refc/runtime.h)
```

This is the Perceus pattern (Reinking et al., PLDI 2021; Lean's `reset`/`reuse`), restricted to same-constructor reuse. It is driven by run-time counts, not by quantity 1.

### Freeing in RefC

When a count reaches zero the value is freed and its children are released recursively (no deferred or iterative freeing; a long list freed at once recurses once per cell). Counts that reach 65535 freeze: "Values that reference counters reaching their maximum limit are immortalized to prevent counter overflow. This can potentially cause memory leaks, but they occur rarely and are a better choice than crashing."

```c
void idris2_removeReference(Idris2_Value *elem) {          // (real, support/refc/memoryManagement.c, abridged)
  if (!elem || idris2_vp_is_unboxed(elem))
    return;
  else if (elem->header.refCounter == IDRIS2_VP_REFCOUNTER_MAX) {
    return;                                                // immortal
  } else if (elem->header.refCounter != 1) {
    --elem->header.refCounter;
    return;
  } else {
    switch (elem->header.tag) {
    case CONSTRUCTOR_TAG: {
      Idris2_Constructor *constr = (Idris2_Constructor *)elem;
      for (int i = 0; i < constr->total; i++)
        idris2_removeReference(constr->args[i]);
      break;
    }
    ...
```

### Cost per operation

| Operation | Chez/JS | RefC |
| --- | --- | --- |
| Allocate a constructor | Bump allocation in the nursery (host) | `malloc` |
| Copy a reference | Nothing | `++refCounter` unless unboxed or immortal (non-atomic) |
| Drop a reference | Nothing | `--refCounter`; at 1, free and release children |
| Rebuild same constructor | New allocation | Reuse if count is 1, else allocate |
| Erased argument | Pass a placeholder | Pass `NULL` |

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Erased values are never needed | Quantity check (except #3010, #3367) | | |
| A linear variable is used exactly once | Linearity check | | Across `assert_linear`, `believe_me`, `unsafePerformIO` |
| A value is unshared (safe to mutate) | | RefC reuse test | In the type system |
| Memory is freed | | GC / counts | Cycles under RefC |
| No use after free | By construction (no explicit free) | | FFI pointers, `believe_me` |
| No data races on memory | | | Shared `IORef`s across threads |
| Foreign types match | | | "There is no way for the machine to check this!" |

## 5. Aliasing, sharing and mutation

### Values are immutable; mutation is through `IORef`/`IOArray`/`Buffer`

Pure data is immutable and freely shared. Mutable cells are `IORef a` (`Data.IORef`), arrays `IOArray` (`Data.IOArray`) and byte buffers `Buffer`; all are created and updated in `IO`, and any number of aliases may exist.

```idris
%extern prim__newIORef : forall a . a -> (1 x : %World) -> IORes (Mut a)     -- (real, libs/base/Data/IORef.idr)
%extern prim__writeIORef : forall a . Mut a -> a -> (1 x : %World) -> IORes ()
```

### In-place update of immutable values

Not available in the language. On Chez, `{ field := v } r` always allocates. On RefC, a rebuild of the same constructor from a uniquely held cell reuses it (§3). There is no Lean-style `Array.set!` that mutates a pure array when unshared: arrays are `IOArray`, in `IO`.

### Linear arrays: in-place mutation by API discipline

`contrib`'s `Data.Linear.Array` gives pure, constant-time mutable arrays. Safety comes from the API, not from the meaning of `1`: the only way to get a `LinArray` is `newArray`, whose continuation receives it at quantity 1, so no alias can ever exist. Underneath it is an `IOArray` mutated with `unsafePerformIO`.

```idris
interface Array arr => MArray arr where       -- (real, libs/contrib/Data/Linear/Array.idr)
  newArray : (size : Int) -> (1 _ : (1 _ : arr t) -> a) -> a
  -- Array is unchanged if the index is out of bounds
  write : (1 _ : arr t) -> Int -> t -> Res Bool (const (arr t))
  mread : (1 _ : arr t) -> Int -> Res (Maybe t) (const (arr t))
  msize : (1 _ : arr t) -> Res Int (const (arr t))

MArray LinArray where
  newArray size k = k (MkLinArray (unsafePerformIO (newArray size)))
  write (MkLinArray a) i el
      = unsafePerformIO (do ok <- writeArray a i el
                            pure (ok # MkLinArray a))

toIArray : (1 _ : LinArray t) -> (IArray t -> a) -> a   -- freeze: ends linearity, O(1)
```

The ECOOP paper states the principle: "if this is the only way of constructing an `Array`, then all arrays are guaranteed to be used linearly, so we can have in-place update."

## 6. Linearity, affinity, uniqueness in the types

### Quantities

Three quantities on binders: `0` (erased), `1` (linear: exactly once), ω (unrestricted). Defaults: explicit binders ω, implicitly bound names 0. Holes print them; consumption drops a variable's displayed quantity to `0`. Full rules and real errors: [type-system](type-system.md#2-quantities-0-1-and-unrestricted-on-every-binder).

### Linear, not unique, and not affine

`(1 x : a) -> b` promises how the function will use `x`, not that nobody else holds it: "there is no requirement that it has not been shared in the past" (Brady 2021). In the vocabulary of the primer, quantity 1 is a statement about the future, uniqueness one about the past ([primer §5.2](../../memory-concepts.md#52-uniqueness-types-vs-linear-types-clean)). Consequences:

- A function taking `(1 xs : List a)` cannot mutate `xs` in place: the caller may have passed a shared list.
- Uniqueness is obtained only by construction: a resource whose sole constructor passes it to a `(1 _ : …)` continuation (`newDoor`, `newArray`, `newSocket`, `initATM`).
- Dropping is an error too ("There are 0 uses of linear name"), so linear means *must use*, which is stronger than Rust's affine moves. Discarding requires an explicit consumer: `Consumable a` gives `consume : a -@ ()`, deliberately with no instance for `%World` or file handles.

```idris
interface Consumable a where                  -- (real, libs/linear/Data/Linear/Interface.idr)
  consume : a -@ ()

Consumable Int where
  consume = believe_me (\ 0 i : Int => ())    -- "We can cheat to make built-in types consumable"
-- But crucially we don't have `Consumable World` or `Consumable Handle`.

interface Duplicable a where
  duplicate : (1 v : a) -> 2 `Copies` v
```

### Polymorphism over quantities

None. `id : (1 _ : a) -> a` cannot be passed to `map`; the Prelude therefore uses almost no linear types, and `Control.Linear.LIO` computes continuation types from a `Usage` value instead. The FAQ: "we consider linearity an experimental new feature… if you don't want to use linearity, its presence mustn't impact the way you write programs."

### The docs on linearity for memory

The Multiplicities page lists it among open questions: "Can we use linearity information to inform memory management and, for example, have type level guarantees about functions which will not need to perform garbage collection?" The ECOOP paper's future-work section does not take it up; it names quantity polymorphism and higher quantities. We found no later Idris 2 work that does. `%language Borrowing`, accepted but "never implemented", was removed after v0.8.0.

## 7. Closures

A closure captures its free variables. On Chez/JS it is a host closure on the GC heap; on RefC it is an `Idris2_Closure` (function pointer, arity, captured arguments), counted like any value, with partial application filling `args` until `filled == arity`.

A closure can be called any number of times unless it is bound at quantity 1. A linear closure must be applied exactly once, and anything linear it captures is used exactly once.

```idris
twice : (a -> a) -> a -> a                    -- (sketch) fine
twice f x = f (f x)

twiceL : (1 f : a -> a) -> a -> a             -- (sketch) rejected
twiceL f x = f (f x)
-- There are 2 uses of linear name f          (message format as in the docs' duplicate example)
```

A local function cannot capture a linear variable: "anything bound with multiplicity 1 is passed to the local definition with multiplicity 0, so if you want to use it in a local definition, you need to pass it explicitly" (implementation notes). Closures cannot be serialized or sent between processes ([runtime](runtime.md#serialization)). `fork` takes its action at quantity 1, so a thread's body runs once.

## 8. Cyclic and shared data

Pure data cannot be cyclic (it is built bottom-up, strictly); `Inf`/`Lazy` codata can be self-referential through thunks (`ones = 1 :: ones`). Graphs, parent pointers and doubly linked lists need `IORef`s or indices into a map.

| Backend | A cycle through `IORef` | Shared immutable data |
| --- | --- | --- |
| Chez/Racket/Gambit/JS | Collected by the tracing GC | Shared freely |
| RefC | Leaks (no cycle detection); counts never reach 0 | Shared; each alias costs a count, up to 65535, then immortal (never freed) |

The v0.8.0 changelog fixed RefC `IORef` leaks ("Now that `IORef` holds values by itself, `global_IORef_Storage` is no longer needed"); a cycle formed through `IORef`s is still a leak by design of reference counting.

## 9. Resources that are not memory

Three mechanisms, none tied to memory freeing ([effects](effects.md#8-resources)):

- **Brackets** (`withFile`) close a handle after the callback returns. `System.File.withFile` returns `Either`; it does not catch crashes or foreign exceptions.
- **Linear handles** (`Socket st`, `Door`, `ATM`) make "not closed" a type error, on code paths that cannot throw (`Control.App`'s `Path`/`bindL`).
- **Finalisers** on foreign pointers run when the collector finds the pointer unreachable "or at the end of execution"; "finalisers might not be supported by all back ends… They are certainly supported in the Chez Scheme and Racket back ends."

```idris
onCollect : Ptr t -> (Ptr t -> IO ()) -> IO (GCPtr t)    -- (real, docs "FFI Overview")
onCollectAny : AnyPtr -> (AnyPtr -> IO ()) -> IO GCAnyPtr
```

On error: `IO` has no exceptions, so cleanup is skipped only by a crash (`idris_crash`, a partial function hitting a missing case, a foreign abort), in which case the process ends.

## 10. Effects, continuations and async

There are no first-class continuations, no effect handlers in the runtime, and no async. `IO` is a world-passing function; `Control.App` is an exception-and-state library over `IO`; freer-monad effect libraries reify the continuation as an ordinary closure on the heap, which a handler may call more than once (multi-shot is just calling a closure twice; nothing is copied, since data is immutable). Linear resources and multi-shot handlers do not mix: a linear value captured by a continuation forces that continuation to be linear, which is why `Control.App`'s linear bind `bindL` only follows actions that cannot throw.

## 11. Concurrency

`fork` creates an OS thread on Chez (and Racket); the heap is shared and collected by the host GC; `Mutex`, `Condition`, `Semaphore`, `Barrier`, `Channel` are in `System.Concurrency`. Nothing prevents two threads from writing the same `IORef` (`Data.IORef.atomically` exists on Chez since v0.8.0).

RefC has no threads. Its `fork` prints a message and exits:

```c
Idris2_Value *refc_fork(Idris2_Closure *fct) {            // (real, support/refc/threads.c)
  printf("Threads not implemented in the RefC backend!\n");
  exit(0);
}
```

so its non-atomic counts are never shared across threads. The JavaScript backends have no `fork` implementation. Isolation in the types exists only as a library convention: `Control.App`'s `fork` starts the child "in a new list of errors… so that states are only available in a single thread".

## 12. Escape hatches

| Hatch | What it bypasses |
| --- | --- |
| `believe_me : a -> b` | Types; "can result in segfaults or worse!" |
| `assert_linear` (`= believe_me id`) | Linearity |
| `unsafePerformIO`, `unsafeCreateWorld` | World linearity; used inside `Data.Linear.Array` |
| `%foreign` | Everything at the boundary; strings returned from C are copied and the C buffer freed |
| `Ptr`, `AnyPtr`, `Struct`, `Buffer` | Raw memory; `Struct` with missing fields "will fail with memory access errors" |
| `GCPtr` via `onCollect` | Hands a foreign pointer to the collector |
| Custom allocators/arenas | None in the language; only via FFI |

## 13. What can still go wrong

| Failure | Chez/JS | RefC | Ruled out by |
| --- | --- | --- | --- |
| Leak | Retained references only | Cycles; saturated (immortal) counts | Nothing in the types |
| Use after free | Not possible in safe code | Not possible in safe code | No explicit free; FFI and `believe_me` excepted |
| Double free | No | No in safe code | |
| GC pause | Yes, stop-the-world across threads | None | |
| Deep recursion | Stack overflow possible (Scheme stack is large; non-tail recursion on big data) | Recursive frees and calls on the C stack | `%transform` to tail-recursive versions for `map`, `length`, `++`… |
| Erased value used at run time | Crash (`erased is not a number`, #3367) | Likely crash (`NULL`) | Quantity check, when correct |
| OOM | Host error | `malloc` failure | |

## 14. Proofs and erasure

### Erasure is the memory feature quantities deliver

The guarantee: anything at quantity 0 is absent at run time, and the type checker rejects programs that would need it. The paper calls it "the most valuable user-visible new feature enabled by QTT". Idris 1 inferred erasure by whole-program analysis, which "doesn't allow a programmer to require specific arguments to be erased, and means that separate compilation is difficult"; Idris 2 makes it explicit and no longer infers extra erasure.

How to check: `:t` on a hole shows `0` beside erased names; `:di f` lists "Erasable Arguments"; `--dumpcases`, `--dumplifted`, `--dumpanf`, `--dumpvmcode` write the compiled forms, where erased arguments appear as placeholders and erased fields are gone.

```scheme
;; (real, issue #3367) a hole compiled before its solution existed: arg-0 replaced by 'erased
(define Main-fun (lambda (arg-0) (Main-fun_rhs 'erased)))
```

That issue is the known failure: a metavariable solved later at a relevant quantity, after code assumed its arguments unused, produces code that reads an erased value and crashes. Theocharis and Brady (FSCD 2026) propose a structural "type theory with erasure" whose unification handles erasure directly, citing it.

### The logic does not see memory

No type or proof mentions allocation, aliasing or freeing; there is nothing like ATS views or separation logic. The QTT literature models resource use semantically: Atkey's realisability models interpret quantities as actual resource usage and note the information could allow "in place update of memory", but Idris 2's compiler does not use it.

## 15. Other targets

The JavaScript backends erase quantities and types and represent constructors as `{h, a1, a2…}` objects on the JS heap; V8's collector does the rest ([runtime](runtime.md#javascript)). Large integers (`Integer`, `Nat`, `Int64`, `Bits64`) become `BigInt` allocations. RefC output has been compiled to 32-bit WebAssembly with Emscripten (a CHANGELOG_NEXT fix mentions "WASM32"); there it is RC on linear memory with no threads. No GPU target.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| RefC "Performance is not as good as the Scheme based code generators, partly because the reference counting has not yet had any optimisation" | RefC docs (written before v0.8.0's precise RC) | Qualitative, possibly dated |
| Precise drops "reduce memory consumption"; pattern matching changes "reduce `malloc`/`free`" | v0.8.0 changelog | No numbers |
| Benchmark script (5 programs, Chez vs RefC) exists "to optimise the reference counting backend" | `benchmark/readme.md` | No published results |
| Unary `Nat` compiled to `Integer`: "This will massively reduce the memory usage" | Builtins docs | Qualitative |

We found no measured comparison of Idris 2's memory behaviour, and none of RefC after v0.8.0. The external `Idris2-rc2` project reimplements RefC with an ownership-analysis pass and reuse over an ANF IR; its README criticises upstream RefC for deciding counts "ad hoc during C emission" (search result summary; not read in full).

## 17. What it costs the programmer

On the default backend, nothing: no annotations affect memory. The costs are in the other two uses of quantities.

Erasure costs edits when an index is needed at run time:

```
(real, "Multiplicities")
vlen.idr:7:20--7:28:While processing right hand side of Main.sumLengths at vlen.idr:7:1--10:1:
m is not accessible in this context
```

Linearity costs threading a handle through every call, `Res` pairs for results, computed continuation types for `do`, and no exceptions on linear paths:

```
(real, tests/idris2/linear/linear007)
Error: While processing right hand side of foo. There are 0 uses of linear name y.
...
Suggestion: linearly bounded variables must be used exactly once.
```

Awkward or impossible: pure in-place array updates without the linear-array library; mutable graphs without `IORef`; controlling layout or unboxing records; predictable memory use on Chez (GC-dependent); threads on RefC or JS.

## 18. Rosetta: six small tasks

### 1. In-place map

With a linear array, every write mutates the underlying `IOArray` in place; uniqueness comes from `newArray`'s linear continuation. **(sketch)** over the real `MArray` API.

```idris
doubleAll : (1 _ : LinArray Int) -> LinArray Int
doubleAll arr = let n # arr = msize arr in go 0 n arr
  where
    go : Int -> Int -> (1 _ : LinArray Int) -> LinArray Int
    go i n arr =
      if i >= n then arr
      else let Just v # arr = mread arr i
                 | Nothing # arr => go (i + 1) n arr
               _ # arr = write arr i (v * 2)
           in go (i + 1) n arr

main : IO ()
main = printLn $ newArray 3 $ \arr =>
         let _ # arr = write arr 0 1
             _ # arr = write arr 1 2
             _ # arr = write arr 2 3
             arr = doubleAll arr
         in toIArray arr (\ia => read ia 2)     -- Just 6
```

Totality: `go` recurses on an increasing `i`, which the size-change checker will not accept as `total`; it is only `covering`. A pure `List` version allocates new cells on Chez and reuses unique cells on RefC (§3), with no static guarantee either way.

### 2. Call a closure twice

```idris
applyTwice : (a -> a) -> a -> a               -- (sketch) works; f captured on the heap, shared
applyTwice f x = f (f x)

main : IO ()
main = let big = [1 .. 100000]
           f = \n => n + length big           -- captures big (a heap list)
       in printLn (applyTwice f 0)
```

`big` is shared by the closure and lives until the closure is unreachable (GC) or its count reaches 0 (RefC). Declaring `(1 f : a -> a)` makes `applyTwice` a type error ("There are 2 uses of linear name f").

### 3. Tree with parent pointers

Immutable data cannot point back up. Use `IORef`s. **(sketch)**

```idris
record Node where
  constructor MkNode
  value    : Int
  parent   : IORef (Maybe Node)
  children : IORef (List Node)

addChild : Node -> Int -> IO Node
addChild p v = do
  par  <- newIORef (Just p)
  kids <- newIORef []
  let c = MkNode v par kids
  modifyIORef p.children (c ::)
  pure c
```

Freeing: on Chez, the whole structure is collected when unreachable. On RefC, parent and child references form a cycle through `IORef`s and are never freed; break the cycle by hand (write `Nothing` into each `parent`) before dropping the root, or store parents as indices into a map.

### 4. Open a file, use it, guarantee it is closed

```idris
import System.File                            -- (real API: libs/base/System/File/Handle.idr)

firstLine : String -> IO (Either FileError String)
firstLine path = withFile path Read pure fGetLine
-- withFile : HasIO io => String -> Mode -> (onError : FileError -> io a)
--            -> (onOpen : File -> io (Either a b)) -> io (Either a b)
```

`withFile` opens, runs the callback, and calls `closeFile` after it returns, including when the callback returns `Left`. If the middle step crashes (a partial function, `idris_crash`, a foreign abort) the process dies and the OS closes the descriptor. `Control.App.FileIO.withFile` closes after a `catch`, so `App` exceptions also close it. A linear handle (as `Control.Linear.Network` does for sockets) would make forgetting `close` a type error.

### 5. Share a large immutable value between two concurrent tasks

```idris
import System.Concurrency                     -- (sketch) Chez backend only

main : IO ()
main = do
  let big = [1 .. 1000000]
  ch <- makeChannel
  t1 <- fork (channelPut ch (sum big))
  t2 <- fork (channelPut ch (cast (length big)))
  a <- channelGet ch
  b <- channelGet ch
  printLn (the Integer (a + b))
```

Both threads read the same list on Chez's shared heap; nothing is copied; the GC keeps it alive while either thread references it. Immutability makes this race-free. On RefC this program exits at the first `fork` ("Threads not implemented in the RefC backend!"); on JS there is no `fork`.

### 6. Use after free / use after move

No explicit free exists, so "use after free" cannot be written in safe code. "Use after move" is a linearity error:

```idris
doorProg : IO ()                              -- (real pattern, "Multiplicities"; this variant is a sketch)
doorProg = newDoor $ \d =>
             let d' = openDoor d
                 d2 = openDoor d in           -- d already consumed
                 ...
```

The checker reports `d` used twice ("There are 2 uses of linear name d"), and a hole placed after the first `openDoor` shows ` 0 d : Door Closed`. For unrestricted values, reusing them is always allowed: the GC or the counts keep them alive.

## 19. Takeaways as options

| Option | What Idris 2 shows | Cost |
| --- | --- | --- |
| Quantity 0 for erasure | Proofs, indices and types guaranteed free at run time; error when a program needs one | Annotations on binders; implicit-default rules to learn; a correct implementation needs unification that respects quantities (#3367) |
| Quantity 1 for protocols, not memory | Typestate and session types in libraries | No exceptions on linear paths; no quantity polymorphism makes libraries awkward |
| Uniqueness by construction (sole constructor hands out at 1) | Safe in-place arrays and handles today | Continuation-passing style or a special bind; every API must be designed this way |
| Run-time reuse at count 1 (RefC, Perceus-style) | In-place rebuilds without types | Counts on every copy; cycles leak; reuse invisible to the programmer |
| Keep quantities in the backend IR | Not done by Idris; would let a backend skip counts for linear-and-unique values | Requires uniqueness, not just linearity, and validation after optimisation |
| Linearity + uniqueness together | Not in Idris; the research answer is Marshall, Vollmer and Orchard's "Entente Cordiale" (ESOP 2022, Granule) and FP²/fully-in-place functions in Koka (Lorenzen, Leijen, Swierstra, ICFP 2023) | A second annotation, or a mode system |
| Backend-chosen memory manager | Same source runs with GC (Chez, JS) or RC (C) | Behaviour (pauses, leaks, threads) differs by backend |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- `memory-concepts.md` §5.4 and §12.11 say Idris 2's Chez backend uses a tracing GC and that linearity is not a memory mechanism. Both correct. They omit the **RefC backend** (experimental, reference counting, no GC), which since v0.8.0 emits precise drops and reuses constructor cells when a run-time count is 1. So "does linearity remove the GC?" is still "no", but "Idris 2 runs on Chez's GC" is true only of the default backend; RefC runs without a tracing GC, and its reuse comes from run-time counts, not from quantity 1.
- `memory-concepts.md` §5.4 lists `%World` linearity as how `IO` is built. Correct; add that `unsafePerformIO` manufactures a fresh world, so the guarantee is library-level.
- `perspectives/memory.md` line on "Linear Haskell and Idris 2 already run on GC'd back ends with linearity erased": correct for every Idris backend, including RefC (RC, not GC, but still with linearity erased).
- No contradictions with the other Idris 2 pages (written together).

## Sources

- Idris 2 documentation at `0f3cee3` (https://idris2.readthedocs.io/en/latest/): `tutorial/multiplicities` (open questions, erasure, linearity), `backends/refc`, `backends/chez`, `backends/javascript`, `backends/backend-cookbook` (boxing, `Erased`, memory is the backend's job), `ffi/ffi` (strings, structs, finalisers), `implementation/overview` (local definitions see linear vars at 0; erasure rules), `reference/builtins`, `reference/debugging` (`:di`, dump flags), `app/linear`, `faq/faq`.
- E. Brady, *Idris 2: Quantitative Type Theory in Practice*, ECOOP 2021, https://arxiv.org/abs/2104.00480 (read in full): linear-not-unique, `newArray` principle, erasure as main benefit, Idris 1 erasure inference.
- R. Atkey, *Syntax and Semantics of Quantitative Type Theory*, LICS 2018, https://bentnib.org/quantitative-type-theory.pdf: quadratic vector example, "in place update of memory", realisability models.
- C. McBride, *I Got Plenty o' Nuttin'*, 2016, https://personal.cis.strath.ac.uk/conor.mcbride/PlentyO-CR.pdf: zero as contemplation; in-place list-to-vector example in the abstract.
- C. Theocharis, E. Brady, *Type Theory With Erasure*, FSCD 2026, https://arxiv.org/abs/2605.00655; *Custom Representations of Inductive Families*, 2025, https://arxiv.org/abs/2505.21225.
- Sources at `0f3cee3`: `src/Compiler/RefC/RefC.idr` (owned/borrowed env, reuse), `support/refc/_datatypes.h`, `memoryManagement.c`, `runtime.h`, `threads.c`; `src/Core/CompileExpr.idr`; `libs/contrib/Data/Linear/Array.idr`; `libs/linear/Data/Linear/Interface.idr`; `libs/base/Data/IORef.idr`, `Data/IOArray.idr`, `System/File/Handle.idr`; `libs/prelude/Prelude/IO.idr` (`fork`).
- `CHANGELOG.md` v0.8.0 (RefC precise RC, unboxing, immortal counts, `IORef` leak fix, Chez GC fixes) and `CHANGELOG_NEXT.md` (`Borrowing` removal, WASM32, blocking calls and GC).
- Issue #3367, https://github.com/idris-lang/Idris2/issues/3367.
- `benchmark/readme.md`.
- Background, not re-read for this page: Reinking, Xie, de Moura, Leijen, *Perceus*, PLDI 2021; Marshall, Vollmer, Orchard, *Linearity and Uniqueness: An Entente Cordiale*, ESOP 2022; Lorenzen, Leijen, Swierstra, *FP²: Fully in-Place Functional Programming*, ICFP 2023; Idris2-rc2 (https://github.com/seagull-kamome/Idris2-rc2), via search summary.
