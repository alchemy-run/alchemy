# PureScript: memory model

PureScript has no memory model of its own: it compiles to JavaScript and every value lives on the JavaScript engine's garbage-collected heap. A **tracing garbage collector** (GC) is a runtime component that periodically finds every object still reachable from the program and frees the rest; the PureScript compiler inserts no frees, no counts and no annotations. What PureScript adds is discipline on top: all values are immutable, so "updating" a record or array allocates a copy; local mutation is allowed only inside `ST`, whose rank-2 type keeps mutable cells from escaping; and resources other than memory are released by `bracket` in `Aff`. Back to [overview](overview.md); compilation and data layout are on [runtime](runtime.md#4-data-representation).

Version read: compiler 0.15.17, `prelude`, `record`, `st`, `arrays`, `aff`, `run`, PureScript by Example (2026-12-20). Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | The host JavaScript engine's tracing GC (V8, JavaScriptCore, SpiderMonkey); on other backends, the host's collector |
| Decided when | Everything at run time by the host GC; the compiler only decides *what* is allocated |
| Tracing GC? | Yes (the host's). Cycles are collected |
| Reference counting? | No |
| Programmer annotations | None. Optional: `ST` regions for local mutation; `Record.Builder` to batch record updates; `unsafeThaw`/`unsafeFreeze` |
| What can go wrong at run time | Out of memory; stack overflow (strict evaluation, deep non-tail recursion, `Effect` loops without `MonadRec`); leaks through long-lived closures, `Ref`s and un-killed fibers; GC pauses; aliasing bugs only through `unsafe*` functions or the FFI |

---

## 1. The model in one example

A record update in a loop, annotated with where each value lives and who frees it. **(sketch)**

```purescript
type Particle = { x :: Number, v :: Number }

step :: Particle -> Particle
step p = p { x = p.x + p.v }          -- allocates a NEW JS object {x, v}; p is untouched
                                      -- (closed row → compiled to an object literal, no copy loop)

simulate :: Int -> Particle -> Particle
simulate 0 p = p
simulate n p = simulate (n - 1) (step p)   -- self tail call → compiled to a while loop (TCO);
                                           -- each iteration allocates one object; the previous one
                                           -- becomes unreachable and the JS GC reclaims it later

main :: Effect Unit
main = logShow (simulate 1000000 { x: 0.0, v: 1.0 }).x
                                      -- Numbers are JS doubles; V8 may keep them unboxed in the
                                      -- object or box them as HeapNumbers (engine detail, not PureScript's)
```

The same computation in `ST` allocates one mutable cell and rewrites it in place; the book shows the generated JavaScript (§5).

## 2. Where values live

Everything that is not a small number lives on the JavaScript heap; PureScript has no stack allocation, no unboxed structs and no layout control of its own. Representations are fixed by the language ([type-system §1](type-system.md#1-values-and-data)):

| PureScript | JavaScript | Heap object? |
| --- | --- | --- |
| `Int` | number in 32-bit range | usually not (V8 "Smi", an immediate tagged integer) |
| `Number` | number | engine-dependent |
| `Boolean`, `Char`, `String` | primitives | strings are heap objects managed by the engine |
| `Array a` | JS array | yes |
| record | plain object | yes; V8 gives each shape a hidden class |
| `data` constructor | instance of a per-constructor class (`purs`) or `{tag, _1}` (`purs-backend-es`) | yes; nullary constructors are shared singletons (`Zero.value = new Zero()`) |
| `newtype` | the wrapped value | no extra object |
| function, partial application | JS closure | yes |
| type-class dictionary | JS object of methods | yes; constant dictionaries are module-level, derived ones are built per call |
| `Effect a` | zero-argument closure | yes |
| `Proxy`, `Unit` | a constructor singleton / `undefined` | negligible |

**Boxing** (storing a value behind a pointer to a heap object) is therefore the default for everything except numbers and booleans. Binary data needs `ArrayBuffer`/typed arrays through FFI libraries; there is no language-level way to lay out a struct.

## 3. Who frees, and when

The host GC frees memory when it is unreachable; the compiler inserts nothing. What the compiler does control is how much is allocated:

| Source of allocation | When | Avoidable? |
| --- | --- | --- |
| Record update `r { x = v }` | every update: a shallow copy (object literal for closed rows, `for…in` copy for open rows) | batch with `Record.Builder` (one copy) or use `ST` |
| `Record.set`/`insert`/`delete`/`union` | every call: copy loop in FFI | `Record.Builder` |
| Array `snoc`/`cons`/`updateAt` | every call: `slice` copy, O(n) | `ST` arrays, or `List`/`Seq` |
| Curried call `f a b` | each partial application can allocate a closure | `Fn2`/`mkFn2`, or the inliner when fully applied |
| Constrained call | dictionary objects for derived instances (`Show (Array a)` built from `Show a`) | `purs-backend-es` inlining |
| `do` in `Effect` | closures per bind, unless "magic do" turns the block into straight-line code | compiler does it for `Effect`/`ST` |
| `Aff` | one `Aff` node per bind plus fiber bookkeeping | inherent |
| `Run` | one `Free` node and one `VariantF` value per operation | inherent |

The record-update copy, as the core library implements it. **(real, `purescript-prelude` `src/Record/Unsafe.js`)**

```javascript
export const unsafeSet = function (label) {
  return function (value) {
    return function (rec) {
      var copy = {};
      for (var key in rec) {
        if ({}.hasOwnProperty.call(rec, key)) {
          copy[key] = rec[key];
        }
      }
      copy[label] = value;
      return copy;
    };
  };
};
```

The copy is **shallow**: field values are shared with the old record, so nested updates copy only the path to the change (structural sharing, safe because nothing is mutable).

## 4. Static vs runtime: what is checked when

| Property | Checked | By |
| --- | --- | --- |
| No use-after-free | not needed | GC never frees reachable memory |
| No double free | not needed | no frees |
| No data races | not needed on one JS thread | single-threaded host |
| Mutable cell does not escape its region | compile time | rank-2 type of `ST.run` (`EscapedSkolem` error) |
| Mutation only inside `Effect`/`ST` | compile time | types (outside the FFI) |
| An `unsafeFreeze`d array is not mutated later | not at all | programmer's promise |
| FFI value has the declared representation | not at all | programmer's promise |
| Memory is eventually reclaimed | run time | host GC |
| Stack does not overflow | not at all | (runtime `RangeError`) |
| Recursive binding not used before initialised | run time | `ReferenceError` since 0.15.0 |

## 5. Aliasing, sharing and mutation

Pure PureScript has no observable identity and no mutation, so aliasing is unobservable: two names for one object behave exactly like two copies. Mutation exists in three places.

**`Effect.Ref`** is a mutable cell usable from `Effect` (global state, caches). **`ST`** gives references and arrays that cannot escape. **`Record.Builder`** copies a record once and then mutates the copy, which is safe "because intermediate states can't be observed" (its docs). **(real, `purescript-record` `Record/Builder.purs` and `Builder.js`)**

```purescript
-- | A `Builder` can be used to `build` a record by incrementally adding
-- | fields in-place, instead of using `insert` and repeatedly generating new
-- | immutable records which need to be garbage collected.
newtype Builder a b = Builder (a -> b)

build :: forall r1 r2. Builder (Record r1) (Record r2) -> Record r1 -> Record r2
build (Builder b) r1 = b (copyRecord r1)
```

```javascript
export function unsafeInsert(l) {
  return function (a) {
    return function (rec) {
      rec[l] = a;      // mutates the private copy made by build
      return rec;
    };
  };
}
```

`ST` arrays make the copy explicit at the boundary: `thaw`/`freeze` copy (`xs.slice()`), while `unsafeThaw`/`unsafeFreeze` share and rely on the caller not touching the other side again. **(real, `purescript-arrays` `Data/Array/ST.purs`)**

```purescript
-- | A safe way to create and work with a mutable array before returning an
-- | immutable array for later perusal. This function avoids copying the array
-- | before returning it - it uses unsafeFreeze internally, but this wrapper is
-- | a safe interface to that function.
run :: forall a. (forall h. ST h (STArray h a)) -> Array a
run st = ST.run (st >>= unsafeFreeze)

-- | Perform an effect requiring a mutable array on a copy of an immutable array,
-- | safely returning the result as an immutable array.
withArray
  :: forall h a b
   . (STArray h a -> ST h b)
  -> Array a
  -> ST h (Array a)
withArray f xs = do
  result <- thaw xs
  _ <- f result
  unsafeFreeze result
```

There is no **in-place update of immutable values** of the kind Lean or Koka perform (reusing a cell whose reference count is 1): with a tracing GC the compiler cannot know a value is unshared, so `map` on an `Array` always allocates a new array. The book shows `ST` code compiling to a local `var`. **(real, PureScript by Example ch. 8, generated JS abridged)**

```javascript
var ref = { value: { x: x0, v: v0 } };
Control_Monad_ST_Internal["for"](0)(time * 1000 | 0)(function (v) {
  return Control_Monad_ST_Internal.modify(function (o) {
    return { v: o.v - 9.81 * 1.0e-3, x: o.x + o.v * 1.0e-3 };   // still a fresh object per step
  })(ref);
})();
return ref.value.x;
```

The cell is mutated, but each step still allocates a new `{x, v}` record, because records are immutable even inside `ST`.

## 6. Linearity, affinity, uniqueness in the types

None. No kinds, modes or quantities describe how often a value is used. The only substructural-flavoured feature is `ST`'s region variable, which is about *scope*, not use count: **(real, `purescript-st` `Control/Monad/ST/Internal.purs`)**

```purescript
foreign import data Region :: Type
foreign import data ST :: Region -> Type -> Type
type role ST nominal representational
foreign import data STRef :: Region -> Type -> Type
```

`ST.Global` provides a `Global` region convertible to `Effect` (`toEffect = unsafeCoerce`), for code that wants `ST`'s API with `Effect`'s lifetime.

## 7. Closures

A PureScript lambda is a JavaScript closure: it captures variables by reference to their (immutable) values and lives on the heap until unreachable. It can be called any number of times, stored, and passed anywhere in the same JS realm. It cannot be serialised or sent to another worker or process: there is no representation of a closure other than the engine's ([runtime §12](runtime.md#12-serialisation-of-values-and-closures)).

Currying multiplies closures: `f a b c` where `f` is not inlined allocates up to two intermediate closures. `Effect` values are closures too (`log s` is `function () { console.log(s) }`), so building an effect allocates even before it runs.

## 8. Cyclic and shared data

Strict immutable data cannot form cycles: a value must exist before anything can point to it. Cycles arise only through:

| Source | Example |
| --- | --- |
| Mutable cells | `Ref`/`STRef` holding a node that refers back to the cell |
| Recursive bindings | a recursive `let` group of functions or lazy values (initialised lazily since 0.15.0) |
| Laziness | `Data.Lazy` / `defer` closures |
| FFI | any JS object graph |

All are collected by the host GC. Shared immutable data is the norm: a value placed in two records is one object referenced twice. Parent pointers and doubly linked lists are written with mutable cells or replaced by indices into a map or by zippers (§18 task 3).

## 9. Resources that are not memory

Nothing ties a non-memory resource to the GC: there are no destructors or finalisers in the language or core libraries. Release is explicit and scoped. In `Aff`, `bracket` runs the release "regardless" of failure or cancellation, and neither acquire nor release can be cancelled (`Aff.purs` docs). In plain `Effect` there is no `bracket`; cleanup on exception requires `try` and rethrow by hand. A killed `Aff` fiber runs its pending **cancelers** (the cleanup effects that `makeAff` actions return) and its `bracket` releases before it exits ("Invokes pending cancelers in a fiber and runs cleanup effects. Blocks until the fiber has fully exited", `killFiber` docs).

## 10. Effects, continuations and async

`Aff` is an interpreted data structure ([effects §3](effects.md#3-aff-asynchronous-effects-fibers-cancellation)); a suspended fiber is a heap object holding its continuation stack, kept alive by whatever callback will resume it. A fiber that waits forever (`never`) and is not killed or supervised is a leak. `supervise` kills fibers forked inside a scope when the scope ends.

In `Run`, a handler's continuation is an ordinary PureScript function, so **multi-shot resumption** (calling it twice) is safe and cheap: both resumptions see the same immutable captured state. `Run.Choose` does it ([effects §4.1](effects.md#41-continuations-are-ordinary-functions-so-multi-shot-works)). In languages with in-place reuse (Koka) or linear continuations, multi-shot needs copying or is forbidden; with a GC and immutability it needs nothing.

## 11. Concurrency

One JavaScript thread runs all fibers; they interleave only at asynchronous boundaries, so there are no data races and no atomic operations. Sharing a value between fibers is passing a reference. Parallelism across Web Workers or Node `worker_threads` happens only through FFI libraries, and values cross by **structured clone** (a deep copy) or by transferring/sharing `ArrayBuffer`s; PureScript's types say nothing about either (not surveyed in detail).

## 12. Escape hatches

| Hatch | What it allows | Risk |
| --- | --- | --- |
| FFI (`foreign import`) | any JS object, mutation, identity | representation and purity unchecked |
| `unsafeCoerce` | reinterpret any value | wrong representation at run time |
| `unsafeThaw` / `unsafeFreeze` | share an array between mutable and immutable views | mutation visible through the "immutable" array |
| `unsafePerformEffect` | run `Effect` from pure code | ordering and purity lost |
| `Effect.Ref` | global mutable state | leaks, hidden coupling |
| `unsafeRefEq` (`unsafe-reference` package, not read) | observe object identity | breaks referential transparency |
| Typed arrays / `ArrayBuffer` bindings | binary layouts | FFI-level |

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use after free | no | GC |
| Double free | no | GC |
| Leak | yes | reachable but unused: long-lived closures, global `Ref`s, event listeners, un-killed fibers |
| Out of memory | yes | engine heap limit |
| Stack overflow | yes, common | strict evaluation; non-tail recursion; `Effect` binds in deep loops; point-free recursive generic instances ("RangeError: Maximum call stack size exceeded", deriving guide) |
| GC pauses | yes | engine's collector (V8's is incremental/concurrent) |
| Data race | no (single thread) | — |
| Aliased mutation | only via `unsafe*` or FFI | — |
| Uninitialised read | run-time `ReferenceError` | recursive bindings since 0.15.0 |

## 14. Proofs and erasure

Not applicable: there is no prover. Types, kinds, rows and `Proxy` arguments' type parameters are erased; what remains at run time is everything a constraint asks for. Type-class **dictionaries are not erased**: each constraint is a run-time argument, and type-level programs (`RowToList` recursion) become chains of dictionary objects that exist at run time unless an optimiser inlines them ([metaprogramming §5](metaprogramming.md#5-what-the-generated-code-looks-like)). That is a memory cost of type-level programming with no counterpart in TypeScript.

## 15. Other targets

The memory model is the target's:

| Backend | Memory management |
| --- | --- |
| JavaScript (`purs`, `purs-backend-es`) | the JS engine's tracing GC |
| Erlang (`purerl`, `backend-erl`) | BEAM: a separate garbage-collected heap per process, values copied when sent between processes, large binaries reference-counted (BEAM facts, not PureScript documentation) |
| Chez Scheme (`purescm`) | Chez's generational GC |
| Go / C++ (`purescript-native`) | Go's GC for Go; the C++ runtime's strategy was not verified |

No backend adds ownership, regions or reference counting at the PureScript level, and all of them must implement the same lazy initialisation of recursive bindings ([runtime §6](runtime.md#6-evaluation-strategy)).

## 16. Performance evidence

No memory-specific measurements were found. The evidence that exists is design statements: `Record.Builder` exists to avoid "repeatedly generating new immutable records which need to be garbage collected"; `ST` is "a good way to generate short JavaScript when working with locally-scoped mutable state" (book ch. 8); `purs-backend-es` claims smaller and faster output partly by "a much lighter-weight data encoding (using plain objects)" ([runtime §7](runtime.md#7-purs-backend-es-the-optimising-backend)). None of these quantify allocation.

## 17. What it costs the programmer

Almost nothing in annotations. The costs are performance awareness and stack safety:

- Writing fast loops means `ST`, `Fn`/`EffectFn` and inliner directives.
- Deep recursion needs tail calls or `MonadRec`; library authors choose `interpretRec` vs `interpret` in `Run`.
- `ST` escape is the one memory-related compile error. **(real, compiler test `failing/SkolemEscape2.purs` and its output)**

```purescript
test _ = do
  r <- pure (ST.run (STRef.new 0))
  pure r
```

```text
  The type variable r, bound at

    tests/purs/failing/SkolemEscape2.purs:10:21 - 10:34 (line 10, column 21 - line 10, column 34)

  has escaped its scope, appearing in the type

    t1 -> t2 (STRef r0 Int)
```

The error page adds a trap that is about syntax, not memory: `runST $ do …` fails because PureScript has no special typing rule for `$` (use `runST do …`).

## 18. Rosetta: six small tasks

### Task 1: in-place map

Pure code cannot avoid the allocation: `map (_ * 2) xs` builds a new array. In-place doubling needs `ST`. `withArray` copies once on entry; `unsafeThaw` avoids even that, at the price of an unchecked promise. **(sketch)**

```purescript
import Data.Array.ST as STA
import Control.Monad.ST as ST

doubleAll :: Array Int -> Array Int
doubleAll xs = ST.run do
  arr <- STA.unsafeThaw xs                  -- no copy: arr aliases xs; caller must not use xs again
  n <- STA.length arr
  ST.for 0 n \i -> STA.modify i (_ * 2) arr  -- mutates the JS array in place
  STA.unsafeFreeze arr                      -- no copy
```

Memory: zero allocations for the data (one closure per call). Safety: if the caller still holds `xs`, it now sees doubled values; nothing checks the "uniquely held" precondition.

### Task 2: call a closure twice

**(sketch)**

```purescript
applyTwice :: forall a. (a -> a) -> a -> a
applyTwice f x = f (f x)

addAll :: Array Int -> Int -> Int
addAll big = \n -> n + sum big          -- the closure captures a reference to `big`

example = applyTwice (addAll (range 1 1000000)) 0
```

Memory: `big` is allocated once and referenced by the closure; calling it twice reads it twice; it is freed by the GC after `example` is evaluated and nothing else references the closure. No copy, no restriction.

### Task 3: tree with parent pointers

Immutable strict data cannot point back to its parent. Two options: mutable cells, or indices. With `Effect.Ref`. **(sketch)**

```purescript
newtype Node = Node
  { label :: String
  , parent :: Ref (Maybe Node)
  , children :: Ref (Array Node)
  }

mkNode :: String -> Maybe Node -> Effect Node
mkNode label p = do
  parent <- Ref.new p
  children <- Ref.new []
  let node = Node { label, parent, children }
  for_ p \(Node pr) -> Ref.modify_ (_ `snoc` node) pr.children   -- cycle: parent ↔ child
  pure node

main = do
  root <- mkNode "root" Nothing
  _ <- mkNode "leaf" (Just root)
  pure unit    -- "free": drop the last reference; the GC collects the cycle
```

Memory: the cycle is ordinary for a tracing GC. The common idiomatic alternative is a `Map NodeId NodeData` with parent ids, or a zipper, which keep everything immutable.

### Task 4: open a file, use it, guarantee close

`bracket` in `Aff`, with the descriptor-level API of `node-fs` (function names verified in `Node.FS.Aff`; the snippet itself is a sketch). **(sketch)**

```purescript
import Node.FS.Aff (fdOpen, fdClose, fdNext)
import Node.FS.Constants (FileFlags(..))

readFirstChunk :: FilePath -> Buffer -> Aff Int
readFirstChunk path buf =
  bracket
    (fdOpen path R Nothing)          -- acquire: cannot be cancelled
    fdClose                          -- release: always runs, also on error or killFiber
    (\fd -> fdNext fd buf)           -- use: may throw; release still runs
```

Memory: the descriptor is an OS resource, not GC-managed; nothing closes it if `bracket` is not used. In synchronous `Effect` code there is no `bracket`; `try` plus manual rethrow is needed.

### Task 5: share a large immutable value between two concurrent tasks

**(sketch)**

```purescript
both :: Array Int -> Aff (Tuple Int Int)
both big = sequential $
  Tuple <$> parallel (pure (sum big))        -- fiber 1 reads big
        <*> parallel (pure (length big))     -- fiber 2 reads the same object
```

Memory: no copy; both fibers hold a reference to one JS array on one thread. True parallelism across workers would copy `big` by structured clone (or require an `ArrayBuffer` via FFI); PureScript has no shared-immutable cross-thread type.

### Task 6: use after free / use after move

There is no move and no free, so using a value after "giving it away" is simply allowed. **(sketch)**

```purescript
example :: Effect Unit
example = do
  let xs = [1, 2, 3]
  consume xs          -- passes a reference; xs is unchanged
  logShow xs          -- fine: [1,2,3]
```

The two analogues that do exist: a mutable cell escaping its `ST` region is rejected at compile time (the real `EscapedSkolem` error in §17), and using an array after `unsafeThaw`/`unsafeFreeze` is accepted and silently observes mutation (task 1). Neither the compiler nor the runtime traps.

## 19. Takeaways as options

- **Immutability plus a host GC needs no memory annotations at all**, and makes multi-shot continuations, sharing between fibers and closures trivially safe. Cost: every update allocates; no in-place reuse without RC or uniqueness information; dependence on a GC, which the stated preference excludes for native code.
- **A rank-2 region (`ST`) is a cheap, proven way to allow local mutation in a pure language** without linear types. Cost: values inside are still immutable (each record still allocates), and `unsafeFreeze`-style boundaries are unchecked. An option for a native target is the same region discipline backed by an arena that is freed when `run` returns.
- **"Copy once, then mutate privately" builders** (`Record.Builder`) recover efficiency for batch construction with a purely local argument. An option is to make the compiler do this automatically for chains of updates.
- **Dictionaries as run-time objects** make type-level programming cost memory at run time. An option is to guarantee their elimination (monomorphisation or staging) rather than leave it to an optional optimiser.
- **On a JavaScript target, any native memory model degrades to the host GC**; PureScript shows the semantic shape (immutable values, scoped resources, no identity) that survives the translation unchanged.

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [TypeScript + effect memory §15](../typescript-effect/memory.md) lists PureScript among languages where "identity is JS identity" on a JavaScript host. In *safe* PureScript, identity is not observable at all (no reference equality in the core libraries); it is JS identity only through the FFI or the `unsafe-reference` package. Not a contradiction of the GC claims on that page, a refinement.
- `memory-concepts.md` does not mention PureScript; nothing to correct.

## Sources

- `purescript-prelude` `src/Record/Unsafe.js` (record copy). https://github.com/purescript/purescript-prelude
- `purescript-record` `src/Record/Builder.purs`, `Builder.js`. https://github.com/purescript/purescript-record
- `purescript-st` `src/Control/Monad/ST/Internal.purs`, `Global.purs`, `Internal.js`. https://github.com/purescript/purescript-st
- `purescript-arrays` `src/Data/Array/ST.purs`, `ST.js` (`thaw`/`freeze` as `slice`, `unsafeThaw`/`unsafeFreeze`, `run`, `withArray`, `modify`). https://github.com/purescript/purescript-arrays
- `purescript-aff` `src/Effect/Aff.purs` (`bracket`, `killFiber`, `supervise` docs) and `Aff.js`. https://github.com/purescript-contrib/purescript-aff
- `purescript-node-fs` `src/Node/FS/Aff.purs` (`fdOpen`, `fdNext`, `fdClose`) and `Constants.purs` (`FileFlags`). https://github.com/purescript-node/purescript-node-fs
- `purescript-run` `src/Run/Choose.purs`. https://github.com/natefaubion/purescript-run
- Compiler `tests/purs/failing/SkolemEscape2.purs` and `.out`; `CHANGELOG.md` 0.15.0 (lazy recursive bindings); `CodeGen/JS.hs` (open-record copy). https://github.com/purescript/purescript
- Documentation repo `errors/EscapedSkolem.md`, `guides/Type-Class-Deriving.md` (stack overflow). https://github.com/purescript/documentation
- PureScript by Example ch. 8 (ST and generated JavaScript) and ch. 10 (runtime representation). https://book.purescript.org/
- purerl README (Erlang backend). https://github.com/purerl/purerl
