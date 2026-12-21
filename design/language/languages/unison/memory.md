# Unison: memory model

Unison never asks the programmer about memory. Every value lives on the heap of GHC's runtime system (the "RTS", the garbage-collected runtime that compiled Haskell programs run on), and GHC's tracing garbage collector frees it. This holds for the interpreter and for the LLVM JIT added in 2.0, because the JIT allocates the same heap objects. What the type system does track is *where mutation may happen*: a `Ref` or mutable array carries an ability (`{IO}` or `{Scope s}`) in its type. Continuations are ordinary immutable heap values, so a handler may resume one any number of times. That is cheap under a GC, but nothing stops a captured continuation from using a file handle or a mutable array twice.

Back to [overview](overview.md). Interpreter, JIT and FFI basics are on [runtime](runtime.md), handlers on [effects](effects.md), and `Value`/`Code` on [metaprogramming](metaprogramming.md#3-code-as-data-at-runtime). Versions read: UCM 2.0.2 (Nov 2026), `@unison/base` 8.3.1, trunk on 2026-12-19/20. Things that exist only on trunk are marked **trunk**.

| | |
| --- | --- |
| Mechanism | Tracing GC: GHC's RTS collector. It is generational and copying by default, and `+RTS -xn` makes the old generation concurrent mark-and-sweep. The same collector serves interpreter and JIT |
| Decided when | At run time. No memory facts are computed at compile time, apart from the JIT's local escape analysis (§3) |
| GC? / RC? | GC: yes. Reference counting: none |
| Programmer annotations | None for memory. Ability rows gate mutation: `Ref {IO} a`, `mutable.Array {Scope s} a`. `Scope.run` takes a rank-2 `∀ s.` thunk, the ST-monad trick |
| What can go wrong at run time | Out of memory, GC pauses, leaks through retained references, lost sharing after deserialization. Undefined behaviour after `freeze!` or `unsafeThaw` followed by a write. Use-after-free through the FFI (`FFI.Ptr.free`, `FFI.freeCallback`). Using a closed handle (raises `Exception`). Skipped cleanup when a continuation is dropped. There is no stack overflow, because the Unison stack is a growable heap array |

---

## 1. The model in one example

Every name below points into one GHC heap. "Who frees it" always has the same answer, the collector, when nothing reaches the value any more.

```unison
-- (sketch) not compiled; uses only names from base 8.3.1
sumAndShow : [Nat] -> Text
sumAndShow xs =                 -- xs: pointer to a GList closure (a strict finger tree) on the GHC heap
  n = List.size xs              -- n: one raw 64-bit word in the unboxed stack, plus a pointer
                                --    to a static "Nat" type-tag closure in the boxed stack. No allocation
  total = Scope.run do          -- at run time Scope.run is just "call the thunk"; no frame, no arena
    acc = Scope.ref 0           -- a GHC MutVar# on the heap (the same primitive IO.ref uses)
    go i = if i < n then
             Scope.ref.modify acc (Nat.+ (List.at! i xs))
             go (i + 1)
           else ()
    go 0
    Ref.read acc                -- acc becomes garbage once Scope.run returns; nothing frees it eagerly
  label = "sum: " ++ Nat.toText total   -- a Text rope; ++ may append in place into a chunk's slack (§5)
  label                         -- returned by pointer; xs, acc and intermediate ropes are left to the GC
```

Nothing is freed at the end of `Scope.run`, at the end of the function, or when `acc` goes out of scope. The nursery (the young-generation allocation area) is reclaimed in bulk at the next minor collection. Anything still reachable is copied out of it.

## 2. Where values live

### Two stacks, one heap

The interpreter runs on a `Stack` of two arrays: unboxed 64-bit words (`ustk`) and boxed closure pointers (`bstk`). Slot *i* is the pair. A number lives in `ustk`, and its `bstk` slot holds a static type-tag closure. A boxed value lives in `bstk`.

```haskell
-- (real) unison-runtime/src/Unison/Runtime/Stack.hs, trunk
data Stack = Stack
  { ap :: !Int, -- arg pointer
    fp :: !Int, -- frame pointer
    sp :: !Int, -- stack pointer
    ustk :: {-# UNPACK #-} !(MutableByteArray (PrimState IO)),
    bstk :: {-# UNPACK #-} !(MutableArray (PrimState IO) Closure)
  }

data Val = Val {getUnboxedVal :: !UVal, getBoxedVal :: !BVal}
```

Both arrays are themselves GHC heap objects. They are "unpinned and are reallocated when the stack grows" (JIT design.md). So a Unison stack is not a C stack, and deep recursion grows a heap array instead of hitting a guard page.

### Boxed vs unboxed

`Nat`, `Int`, `Float` and `Char` stay unboxed on the stack, so arithmetic allocates nothing. Inside a data constructor, every field takes two words, a boxed half and an unboxed half, so a `Nat` field is still a raw word and not a pointer to a box.

```haskell
-- (real, abridged) Stack.hs: the closure kinds a boxed slot can point to
data GClosure comb
  = GList !(Deque Val)          -- List: strict finger tree
  | GText !U.Text               -- Text: rope (finger tree of chunks)
  | GEnum !PackedTag            -- nullary constructor
  | GData1 !PackedTag !Val      -- … GData2 … GData6: 0–6 fields, flat
  | GDataG !PackedTag !USeg !BSeg   -- seven or more fields: two arrays
  | GBytes !Bytes               -- Bytes: rope of byte arrays
  | GPAp !CombIx {-# UNPACK #-} !(GCombInfo comb) !USeg !BSeg   -- a function value
  | GCaptured !K !Int !USeg !BSeg   -- a captured continuation
  | GRecord !RecordShape !RecordVals
  | GForeign !Foreign           -- Ref, arrays, Map replacement, handles, Ptr…
  | GAffine …                   -- an affine handler's state cell
```

The layout per value kind, from the JIT design doc ("Layouts"):

| Value | Representation |
| --- | --- |
| Constructor with *n* ≤ 6 fields | One object of 2 + 2*n* words: *n* pointers, a packed tag (type number in the high 48 bits, constructor in the low 16), then *n* raw words. "The object does not hold its type's `Reference`" |
| 7+ fields | `GDataG` with an unboxed and a boxed array |
| `List` | Strict finger tree: digits of up to ten items, nodes of eight leaves inline or an array of 2–8 children. Cons/snoc amortized O(1), index/split/append O(log n) |
| `Text`, `Bytes` | Ropes over the same finger tree. Chunks are `Data.Text` or byte arrays, never empty. Adjacent chunks hold more than 64 elements between them |
| Record (2.0) | `GRecord shape vals`: an interned shape (field names sorted) plus a vector of `Val` boxes. Field lookup is a binary search |
| Function | `GPAp`: which supercombinator, its info, and the captured arguments as an unboxed and a boxed segment |
| `Ref`, `MutableArray`, `ImmutableArray`, `ByteArray` | `GForeign` wrappers around GHC's `MutVar#`, `MutableArray#`, `ByteArray#` |
| `PrimitiveArray` (**trunk**) | One pinned GHC byte array of `Float`/`Int`/`Nat`/`Boolean` at a chosen width (1–64 bits) |

### Layout control and value types

There is none at the language level. You cannot choose stack vs heap, request unboxing, or define a value type. The only layout choices a programmer has are which builtin to use: `ByteArray` (unboxed bytes), `PrimitiveArray` (unboxed numbers, **trunk**), or a pinned byte array for C.

## 3. Who frees, and when

### GHC's collector, with settings Unison ships

UCM is built with `-threaded -rtsopts "-with-rtsopts=-I0 -N -qn4 -qg1 -T"`. The standalone runner `unisonrt` hard-codes the same defaults, minus statistics:

```c
/* (real) unison-runtime/unisonrt/main.c, trunk */
  /* ucm's defaults (unison-cli-main/package.yaml), less its statistics */
  conf.rts_opts = "-I0 -N -qn4 -qg1";
```

| Flag | Meaning (GHC user's guide) |
| --- | --- |
| `-N` | One capability (an RTS scheduler slot that runs Haskell code on an OS thread) per core |
| `-I0` | Disable the idle GC, the collection the RTS otherwise runs after 0.3 s of idleness |
| `-qg1` | Parallel GC only for generation 1 and up. Minor (nursery) collections stay single-threaded |
| `-qn4` | At most 4 threads take part in a parallel GC |
| `-T` | Collect RTS statistics (UCM only) |

The collector is GHC's default unless the user passes `+RTS -xn`. The default is stop-the-world, generational and copying: a nursery per capability that is collected often, and an old generation collected rarely. "Copying" means survivors are moved, so addresses change at every GC. `-xn` (`--nonmoving-gc`) keeps the copying nursery but collects the oldest generation with a concurrent mark-and-sweep that does not move objects, to shorten pauses. Unison 2.0 added JIT support for it (PR #6331).

### What runs when you allocate

Allocation is a bump of a pointer in the nursery: "an add, a compare and the stores, with no call and no locking" (JIT design.md, "Allocation"). There is no free. When the nursery fills, a minor GC copies the live objects out and reuses the whole nursery.

```c
// (sketch) the JIT's inline allocation, paraphrasing design.md "Allocation"
void *alloc(Ctx *ctx, int64_t words) {
  if (ctx->hp + words <= ctx->hp_lim) { void *p = ctx->hp; ctx->hp += words; return p; }
  return unison_jit_alloc_words(ctx, words);   // next block, or note that the budget ran out
}
```

### What the JIT adds, and what it must not do

The JIT generates LLVM code that allocates ordinary GHC heap objects. Because the GC moves objects, the design has one hard rule: "native code should never retain heap pointers after returning control back to the interpreter". So the constants that native code needs live in one GHC-owned array, the *constant pool*, whose current address is passed in on every entry. The rule was learned the hard way:

> "Found the hard way on 2026-11-05: the empty value a new array is filled with was a heap object kept in a C static, dead after the first collection, so every array made without an initial value held pointers to freed memory and the next collection to scan one aborted." (JIT design.md, "The constant pool")

Native code also has to cooperate with the collector:

| Duty | How |
| --- | --- |
| Generational write barrier (a store of a young pointer into an old object must be recorded) | Stores into `bstk` go unbarriered during a native run. On return, the C entry point marks `bstk` dirty and marks its cards (one byte per 128 slots) between a low- and a high-water mark. `Ref.write` calls the RTS's `dirty_MUT_VAR` |
| Non-moving barrier (`-xn`) | Before each pointer store into `bstk` or an array, if marking is in progress, push the old value to the update remembered set. Generated only when the process runs with `-xn` |
| GC must still happen | Native code never triggers a GC, so it keeps an *allocation budget*. When the budget runs out it exits, and the interpreter's next heap check collects |
| No GC during native code | Native code runs inside an `unsafe` foreign call, during which GHC cannot collect on that capability |

### Escape analysis: allocations the optimizer removes

*Escape analysis* means deciding that a value never leaves the function that made it, so it need not be heap-allocated. The 2.0 optimizer (PR #6330) does this locally, in three ways:

| Rewrite | Effect |
| --- | --- |
| Wide calling convention | "A one-field data constructor (`Some`, `Left`, `Right`) returned by a call or bound by a let travels in two stack slots … and is allocated only where it escapes" |
| Loop state exploded | A loop over a tuple, record or sum gets a worker that takes the fields as parameters, so it "allocates nothing per round" |
| Results exploded | A function that always returns a product returns its leaves in several registers |

These rewrites change frame layouts. A continuation that gets serialized is therefore first converted back to unoptimized frames using deoptimization tables (see §10).

### Cost per operation

| Operation | Cost |
| --- | --- |
| Allocate a small object | Pointer bump in the nursery |
| Drop a reference | Free. No count to decrement |
| Minor GC | Proportional to the *live* young data |
| Major GC (default) | Copies the live old generation; stop-the-world |
| Major GC (`-xn`) | Concurrent marking; a barrier on every pointer store during marking. Measured at about 3% on the Store and handler benchmarks (§16) |
| `Ref.write` | A `MutVar#` write plus the generational barrier |

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Memory is freed | | GC | |
| No use-after-free of Unison values | (follows from GC) | | |
| Mutation only where allowed | Ability row: `Ref {IO}` needs `IO`; `Ref {Scope s}` needs `Scope s` | | |
| A `Scope` ref doesn't escape its `Scope.run` | Rank-2 `∀ s.` on `Scope.run` | | |
| Array bounds | | `MutableArray.read`/`write` raise `Exception` | |
| Don't mutate after `freeze!` / `unsafeThaw` | | | ✗ (documented as undefined behaviour) |
| Handle used after close | | `Exception` from the IO builtin | |
| `FFI.Ptr` used after `FFI.Ptr.free`; callback used after `freeCallback` | | | ✗ |
| A continuation resumed at most once | | | ✗ (multi-shot is always allowed) |
| Cleanup runs when a continuation is dropped | | | ✗ (the `bracket` docs warn about this) |
| A value can be serialized | | `Value.serialize` / `murmurHash` fail with "foreign value" on refs and handles | |
| Deserialized value has the expected type | | | ✗ (`Value.load` is an unchecked cast, see [metaprogramming](metaprogramming.md#the-value-is-untyped)) |
| Data races on `IO` refs and arrays | | | ✗ (GHC keeps pointers intact; atomicity is up to `Ref.cas`, `MVar`, STM) |

## 5. Aliasing, sharing and mutation

### Immutable by default, shared by pointer

Every value except `Ref`, the mutable arrays, `TVar`, `MVar` and FFI pointers is immutable. Passing or binding a value copies a pointer, and sharing is invisible because nothing can be changed through it. `Universal.==` compares structure, not identity. A mutable array is equal only to itself: "`MutablePrimitiveArray`s are equal only when they are the same array" (PrimitiveArray README).

### Two kinds of mutable cell

`Ref g a` is one type for both regions. The `g` says which ability you need to touch it.

```unison
-- (real) base 8.3.1, docs of mutable.Ref
IO.ref    : a ->{IO} Ref {IO} a
Scope.ref : a ->{Scope s} Ref {Scope s} a
Ref.read  : Ref g a ->{g} a
Ref.write : Ref g a -> a ->{g} ()
cas       : Ref {IO} a -> Ticket a -> a ->{IO} Boolean      -- IO only
```

### `Scope`: local mutation behind a pure type

`Scope` is Unison's version of Haskell's `ST` monad. `Scope.run` requires a thunk polymorphic in a phantom `s`, so no ref or array tagged `Scope s` can be returned.

```unison
-- (real) base 8.3.1, mutable.Scope docs
Scope.run : (∀ s. '{g, Scope s} r) ->{g} r

Scope.run do
  ref = Scope.ref 42
  Ref.write ref 43
  Scope.ref.modify ref Nat.increment
  Ref.read ref                       -- ⧨ 44
```

At run time `Scope` is erased. `Scope.run` applies the thunk to unit, and `Scope.ref` is the same primitive as `IO.ref`, only classified as "Untracked" so the sandbox allows it:

```haskell
-- (real) unison-runtime/src/Unison/Runtime/Builtin.hs, trunk
scope'run =
  unop0 1 $ \[e, un] ->
    TLetD un BX (TCon Ty.unitRef 0 []) $
      TApp (FVar e) [un]
…
        ("Scope.ref", (Untracked, ref'new)),
        ("IO.ref", (Tracked, ref'new)),
```

So `Scope` is a *type-level region*: a scope that the type checker tracks and that values cannot leave. It is not an arena, because memory is not released when the scope ends.

### Freezing and thawing: copy, or alias and trust

Converting between mutable and immutable arrays comes in a copying form and an aliasing form. The aliasing form puts the burden on the programmer.

```unison
-- (real) base 8.3.1
mutable.Array.freeze  : mutable.Array g a ->{g} data.Array a   -- copies
mutable.Array.freeze! : mutable.Array g a ->{g} data.Array a   -- same memory
-- doc of freeze!: "⚠️ This is an unsafe operation. After this operation, you must take care
-- not to modify the original array or any other arrays sharing the same underlying memory.
-- Modifying the original array will result in undefined behavior."
```

`data.Array.map` in base allocates a fresh mutable array inside `Scope.run`, fills it, and freezes it:

```unison
-- (real, abridged) base 8.3.1 data.Array.Raw.map
data.Array.Raw.map f arr =
  sz = data.Array.Raw.size arr
  handle
    Scope.run do
      dst = Scope.Raw.array sz
      go i = if i < sz then (Raw.write dst i (f (data.Array.Raw.read arr i)); go (Nat.increment i)) else ()
      go 0
      Array.Raw.freeze! dst
  with cases …
```

### In-place update of immutable values: one runtime trick

Nothing in the language updates an immutable value in place, and there is no uniqueness information that could license it. The runtime does have one controlled exception, for `Text` and `Bytes` appends. A chunk made by a join is over-allocated, and appending to the chunk that owns the array's tail "advances the used length by compare-and-swap and writes in place, so building a text one piece at a time is one write per piece instead of a copy of the chunk, and of two appends to the same chunk the second copies" (JIT design.md, "Text and bytes"). This is safe without ownership information because the bytes past the used length belong to no value yet. The CAS decides which append gets them.

## 6. Linearity, affinity, uniqueness in the types

None. Unison has no linear, affine or uniqueness types, no quantities, and no modes. (*Linear* means "used exactly once" and *affine* "at most once", see [concepts](../../concepts.md#6-affine-and-linear-values). *Uniqueness* means "this is the only reference", which would allow in-place update.) The kinds are `Type`, arrows and abilities ([type-system](type-system.md#scorecard)). I found no design document or open issue proposing them. The closest discussion is a 2019 thread in issue #502 about compiling typeclass-like abilities to plain dispatch, which asked whether linearity tracking would help:

> "(A) Each case is linear in the continuation `k`, in the sense of linear types, i.e. uses it exactly once. … Would it help if Unison had linearity tracking in its type system? It would help for (A). … But even if that worked out, that doesn't give us conditions (B) or (C)." (issue #502, comment of 2019-05-22)

Affinity appears only as a runtime *classification* of handlers, which the optimizer infers syntactically and never shows in types:

```haskell
-- (real) Stack.hs, trunk
-- A handler is 'affine' if its action does not change the structure
-- of the stack except possibly by truncation to that handler. The two
-- scenarios that satisfy this are:
--   1. Exception-like handlers that never resume the continuation
--   2. Handlers that call the continuation _in tail position_ and
--      also _with an (affine) handler for the same abilities_.
```

## 7. Closures

A lambda is lambda-lifted to a top-level *supercombinator* (a function with no free variables) that takes its free variables as extra parameters. The closure is a `GPAp`, a partial application holding the supercombinator's index and info plus the captured values in an unboxed and a boxed segment (JIT design.md, "Calling function values").

| Question | Answer |
| --- | --- |
| What is captured | The values of free variables, by pointer (or raw word for numbers). A captured `Ref` is the same cell, not a copy |
| Where it lives | GHC heap |
| Call it twice? | Yes, always. Closures are immutable |
| Copy it? | Copying is a pointer copy |
| Send it elsewhere? | Yes. `Value.value f` reflects any closure. It serializes as the code hashes plus the captured values, and the receiver loads missing code by hash ([runtime](runtime.md#serialization-of-values-and-closures)). It fails if a captured value is a mutable ref, a handle or another "foreign value" |
| Hash or compare it? | Yes: `crypto.hash Sha3_256 (x -> x + 1)` works ([metaprogramming](metaprogramming.md#functions-hash-and-round-trip)) |

```unison
-- (real) issue #6241: hashing a value that holds mutable memory fails at run time
> Scope.run do murmurHash <| Scope.Raw.pinnedByteArray 1
--   reflectValue: cannot prepare value for serialization: foreign value
```

## 8. Cyclic and shared data

Strict immutable constructors cannot form a cycle, because a node must exist before anything can point to it. Recursive `let` exists for functions, not data. A cyclic structure therefore goes through a mutable cell, or uses indices or keys. Either way the tracing GC collects cycles like any other garbage. There is nothing like a weak or strong edge to choose.

```unison
-- (sketch) a tree with parent pointers through Refs
type Node = Node Text (Ref {IO} (Optional Node)) (Ref {IO} [Node])   -- label, parent, children

mkChild : Node -> Text ->{IO} Node
mkChild parent label =
  n = Node label (IO.ref (Some parent)) (IO.ref [])
  match parent with Node _ _ kids -> Ref.write kids (Ref.read kids :+ n)
  n
-- To "free" it: drop every reference to the root. The parent ⇄ child cycle is collected.
```

Shared immutable data, such as a large `Map` referenced from many places, is a single heap object until it is **serialized**. `Value.serialize` writes each reference to a value as a full copy (issue #3449, closed for inactivity on 2026-11-18, not fixed). The reporter measured a list of 10 000 pointers to one `Text` serializing to 9 999× the bytes of the `Text`. The issue names the memory consequence: "when you deserialize … you won't have shared references, so your in-memory runtime representation will be larger than necessary." This affects `Remote.fork`, Cloud service calls, and stored values.

Caches are ordinary values (base's `Map`, which the interpreter swaps for a Haskell `Data.Map` by hash), or `Scratch` in Cloud, an in-memory cache bound to one location.

## 9. Resources that are not memory

### `bracket` and `finally` are handlers over `Exception`

```unison
-- (real) base 8.3.1
abilities.Exception.finally : '{g, Exception} () -> '{g, Exception} a ->{g, Exception} a
abilities.Exception.finally end ex =
  r = catch ex
  end()
  reraise r

abilities.Exception.bracket provision final run =
  r = provision()
  finally (do final r) do run r
```

Because cleanup is "catch, then run `end`", it runs only on the paths that `catch` sees. The docs say so:

> "🚨 It is possible that `onComplete` never runs, if `op` or `make` use an ability that can terminate the computation, such as `Abort` or `Throw`. Using `bracket` with such computations may lead to resource leaks. It's best to convert those abilities to `Exception` before calling `bracket`." (base 8.3.1, `bracket` doc)

The source also implies another case: `catch` handles the `Exception` ability only, and runtime failures such as `bug` or a failed pattern match are caught only by `IO.catchAll`/`tryEval` ([effects](effects.md#built-in-abilities-and-their-handlers)). So `finally`'s `end` does not run on a `bug`. (Inferred from the source; not run.)

### Scoped finalizers with `Threads`

`IO.Threads` is the structured-concurrency ability. It is the closest thing to a `Resource` ability: you register finalizers, and they run when the enclosing `scope` exits, whatever its `Outcome`.

```unison
-- (real) base 8.3.1, IO.Threads
ability IO.Threads where
  finalizer : (Outcome ->{IO, Exception, Random, Threads} ()) ->{Threads} ()
  tryScope  : '{IO, Exception, Random, Threads} a ->{Threads} Either Failure a
  detach    : '{IO, Exception, Random, Threads} () ->{Threads} Threads.ThreadId
  cancel    : Threads.ThreadId ->{Threads} ()
  …
type Outcome = Completed | Cancelled | Failed Failure
-- doc: "When scope returns, the finalisers registered in that scope are guaranteed to have
--       run to completion." "finalisers running in reverse order of declaration from
--       innermost to outermost, even in case of interruption."
```

### GC-driven release: `ForeignPtr` and memory maps

Some resources are released by the collector, at an unpredictable time:

```unison
-- (real) trunk unison-src/transcripts-manual/dll-ffi-unix.md
fp = ForeignPtr.new.foreign final p        -- C finalizer runs when fp is collected
fp = ForeignPtr.new (final p) p            -- Unison finalizer, likewise
```

**trunk:** memory-mapped files are released only by the GC: "There is no unmap. A mapping is released when the garbage collector finds that nothing refers to the buffer or to an array over it" (PrimitiveArray README).

### No must-consume

Nothing in the types says a `Handle` must be closed, can't be used after `Handle.close`, or is used by one thread. Closing twice is fine: `Handle.close` "is a no-op if the handle is already closed". Using a closed handle fails at run time: "Any further operations on the handle will fail (except for `Handle.close`)".

## 10. Effects, continuations and async

### How a continuation is represented

The interpreter's continuation `K` is a linked list of frames on the GHC heap, built eagerly at every non-tail call (a `Push` frame). `handle` pushes a `Mark` (a *prompt*, the delimiter a capture stops at), or an `AMark` for an affine handler.

```haskell
-- (real, abridged) Stack.hs, trunk
data K
  = KE
  | CB Callback
  | AMark !Int AEnv !AffineRef !K              -- affine prompt: handler state in a mutable ref
  | Mark !Int !(EnumSet Word64) DEnv !K        -- ordinary prompt
  | Push !Int !Int !CombIx !Int !(RSection Val) !(Ptr.Ptr NativeCell) !K   -- return frame
  | Local HEnv !Int !K
  | forall a. Keep !a !Int !K
```

### What capturing costs

A request to a non-affine handler runs `Capture`. `splitCont` walks `K` up to the matching `Mark` and rebuilds the frames it passes into a new list. Then `grabSeg` *copies* every stack slot those frames own into two fresh arrays, which are frozen and stored in a `GCaptured`:

```haskell
-- (real, abridged) Machine.hs splitCont / Stack.hs grabSeg, trunk
    walk !denv !sz !ck (Push n a br p brSect c k) =
      walk denv (sz + n + a) (Push n a br p brSect c ck) k        -- rebuild each frame
    finish !denv !sz !a !ck !k = do
      (seg, stk) <- grabSeg stk sz                                 -- copy sz slots off the stack
      …
      return (BoxedVal $ Captured ck asz seg, denv, stk, k)

grabSeg (Stack _ fp sp ustk bstk) sze = do
  … copyMutableByteArray mut 0 ustk (bfp - bsz) bsz; unsafeFreezeByteArray mut   -- unboxed half
  … unsafeFreezeArray =<< cloneMutableArray bstk (fp + 1 - sze) sze             -- boxed half
```

Resuming (`jump`) does the reverse. `dumpSeg` copies the segment back onto the live stack, and `repush` re-pushes each frame.

| Step | Cost |
| --- | --- |
| Capture | O(frames up to the prompt) for `K` plus O(slots in those frames) for the copy. One allocation each for the two segment arrays |
| Resume (each time) | The same again: copy the segment onto the stack and rebuild the frames |
| Resume twice | Safe for the runtime: the captured arrays are frozen and never written, so each resume starts from the same snapshot |
| Drop the continuation | Free. It is garbage |

This is the memory-model point. The copy is *shallow*. The stack slots are copied, but the heap objects they point to are not. Immutable data loses nothing by that. A captured `Ref`, mutable array or `Handle` is shared between every resumption.

### Why multi-shot fits a GC and clashes with linear resources

With a tracing GC, a continuation is just an immutable value that may hold pointers. Duplicating or dropping it needs no bookkeeping: no counts to adjust, no destructors to run or skip. In a linear or ownership discipline, a continuation that holds a resource must be used exactly once, or the resource is closed twice (duplicate) or never (drop). Unison resolves this by checking neither, and the docs warn about the drop case (§9). For the duplicate case, the following sketch shows the effect on `Scope`, whose purity depends on refs not escaping:

```unison
-- (sketch) not run. Each resumption of `k` shares the ref `acc`, because capture copies the
-- stack slot (a pointer to the MutVar#), not the MutVar#.
structural ability Choose where choose : [a] ->{Choose} a
all : '{g, Choose} r ->{g} [r]
all p = handle p() with cases
  { r } -> [r]
  { choose xs -> k } -> List.flatMap (x -> all do k x) xs       -- multi-shot

> all do Scope.run do
    acc = Scope.ref 0
    x = choose [1, 2]
    Scope.ref.modify acc (Nat.+ x)
    Ref.read acc
-- predicted: [1, 3], not the [1, 2] a "pure" Scope.run would give
```

Base's `data.Array.Raw.map` (§5) runs a caller-supplied `f : a ->{g} b` inside `Scope.run`, then calls `freeze!`. If `g` is a multi-shot ability, the reasoning above implies that a later resumption writes into memory the earlier one already froze. (Unverified; no issue about it was found.)

### Affine handlers avoid capture entirely

Most handlers (state, exceptions, streams) are affine. For them the optimizer adds a second matcher that keeps the handler's state in a mutable `AffineRef` and answers a request "straight back to the requester. Nothing is captured" (JIT design.md, "Affine handlers in the interpreter"). This applies to the interpreter as well as the JIT. It lasts only "until a non-affine one is installed". The JIT runs these requests natively; `Capture`, `Reset` and non-affine matchers always exit to the interpreter.

Using a mutable ref for handler state is safe only because an affine handler is never captured. The runtime treats a captured `AMark` as an internal error:

```haskell
-- (real) Machine.hs, trunk
    walk !denv !sz !ck (AMark {}) =
      die [] "splitCont: AMark frame" >> finish denv sz 0 ck KE
```

### Continuations leave the process

`Value.value` works on a continuation, so a workflow can store one and resume it later or elsewhere ([effects](effects.md#continuations-are-multi-shot)). Optimized frames are converted back to the canonical unoptimized frame layout only when a continuation is serialized: "A continuation resumed in the same process, and the capture of one at a request, never touch them, so the rewrites cost nothing at run time" (JIT design.md, "Continuations across processes"). A continuation holding a `Ref`, `Handle` or `Ptr` cannot be serialized ("foreign value").

### Fibers and cancellation

Unison threads are GHC green threads (`IO.forkComp.v2 : '{IO} a ->{IO} ThreadId`), each with its own Unison `Stack`. The JIT's native code polls GHC's context-switch flag so that it stays preemptible. Cancellation through `Threads` is cooperative: interruption can strike only inside `cancellable`, and code inside a `finalizer` "is always uninterruptible".

## 11. Concurrency

All threads share one GHC heap. Immutable values are shared by pointer with no synchronization. Mutable state is shared through `IO` primitives, and the type system says nothing about races on it.

| Tool | Type | Notes |
| --- | --- | --- |
| `Ref {IO}` | `Ref.readForCas`, `Ref.cas` | Lock-free compare-and-swap on a `MutVar#` |
| `MVar` | `MVar.new : a ->{IO} MVar a` | Blocking cell (GHC `MVar`) |
| `TVar` / `STM` | `TVar.write : TVar a -> a ->{STM} ()`, `STM.atomically : '{STM} a ->{IO} a` | GHC's software transactional memory |
| `Threads` | `Threads.fork`, `parMap`, `race`, `timeout` | Structured: children are cancelled and finalized when their scope ends |

A `Ref {Scope s}` can't be read on another thread without a type error. `IO.forkComp` takes a `'{IO} a` thunk, so a forked body has no `Scope s` in its row. (This follows from the signatures; I did not compile it. `unsafe.coerceAbilities : (a ->{e1} b) -> (a ->{e2} b)` would bypass it.)

Data-race freedom is not checked. Two threads can write the same `MutableArray {IO}` without synchronization. GHC guarantees that no pointer is torn and no memory is corrupted, but nothing about ordering. Garbage collection is shared: a stop-the-world collection stops every capability, and `-qg1 -qn4` limit how many threads help with the old generation.

## 12. Escape hatches

### The C FFI (1.x, callbacks in 2.0)

FFI values live outside the GC's control in four forms. A raw `Ptr` is freed by hand. A `ForeignPtr` gets a finalizer when it is collected. A pinned byte array is GHC memory the GC never moves. A callback holds a GHC `StablePtr` until it is freed by hand.

```unison
-- (real) trunk parser-typechecker/src/Unison/Builtin.hs (rendered from the Haskell DSL)
FFI.Ptr.Int.allocate         : Nat ->{IO} Ptr Int
FFI.Ptr.free                 : Ptr a ->{IO} ()
FFI.ForeignPtr.Int.allocate  : Nat ->{IO} ForeignPtr Int
FFI.ForeignPtr.addFinalizer  : ForeignPtr a -> '{IO} () ->{IO} ()
FFI.ForeignPtr.unsafeContents: ForeignPtr a -> Ptr a
PinnedByteArray.contents     : PinnedByteArray g -> Ptr Nat8
IO.keepAlive                 : a -> '{IO} b ->{IO} b             -- keep `a` reachable during a call
FFI.newCallback              : FFI.Spec a -> a ->{IO} FFI.Func a
FFI.freeCallback             : FFI.Func a ->{IO} ()
```

The tests pass a pinned array to C and use a callback with an explicit free:

```unison
-- (real, abridged) trunk unison-src/transcripts-manual/dll-ffi-unix.md
doArrTest = do
  ta = getDLLSym dll "testptr" (arr uint64 (baseIO pinnedByteArray void))
  pa = IO.pinnedByteArray 32            -- pinned: the copying GC will not move it under C
  ta 32 pa
  freeze! (PinnedByteArray.cast pa)

doCallbackTest = do
  apply = getDLLSym dll "apply_fn" applySpec
  inc : Nat ->{IO} Nat
  inc x = Nat.increment x
  cb = newCallback incSpec inc          -- keeps `inc` and its captures alive (a StablePtr)
  r = apply cb 41
  freeCallback cb                       -- after this, C calling cb is a use-after-free
  r
```

The runtime source states the contract: "The returned callback holds the Unison function (and anything it closes over) alive until 'freeCallback' is called; using the pointer afterwards is a use-after-free" (Foreign/Callback.hs). Freeing twice is safe ("The flag makes a double free safe"). A callback that is re-entered, or called from another thread, gets a fresh Unison stack. Arguments to C are copied into temporary memory "because libffi takes all arguments as pointers, so we need to copy the arguments to pinned memory to have a stable location" (Machine.hs).

FFI calls are in `{IO}` and are "Tracked", so `validateSandboxed` and Unison Cloud reject code that reaches them.

### Freeze, thaw and coercions without checks

`mutable.Array.freeze!` and `MutableByteArray.freeze!` (§5), `PrimitiveArray` `unsafeFreeze`/`unsafeThaw` (**trunk**), `Any.unsafeExtract`, `Value.load` at a caller-chosen type, and `unsafe.coerceAbilities`.

### Allocators and arenas

None. There is no custom allocator, arena or region allocator. GHC RTS flags (`+RTS -A…`, `-xn`, `-M`) are the only tuning, and they are accepted on `ucm` and `unisonrt` command lines, though not by a bundled executable, which passes all arguments to the program.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free of Unison values | No | Tracing GC |
| Use-after-free / double free in C memory | Yes | `FFI.Ptr.free`, `freeCallback`, a `ForeignPtr`'s contents used after it was collected (`IO.keepAlive` exists for this) |
| Undefined behaviour from aliasing | Yes | Writing after `freeze!`/`unsafeThaw`. **trunk:** a memory-mapped file shrunk by another process gives `SIGBUS` |
| Memory leaks | Yes, as retention | Anything reachable stays: a long-lived `Map`, a captured continuation, a stored closure. Compiled JIT code "lives for the life of the process", and I found no eviction of the runtime's code cache |
| Resource leaks | Yes | Cleanup skipped when a continuation is dropped (`Abort`, `Throw`, a handler that ignores `k`), or on `bug` under `finally`. A file handle that is never closed relies on the GC (unverified that a dropped Unison `Handle` is closed by GHC's handle finalizer) |
| Blow-up from lost sharing | Yes | Deserialized values are unshared (#3449) |
| Out of memory | Yes | No limits in the language. The GHC heap grows until the OS or `+RTS -M` stops it |
| Stack overflow | No, in effect | The Unison stack is a growable heap array. The JIT checks the C stack and exits to the interpreter instead of overflowing: "We do not want perfectly cromulent functional programs to crash because of a randomly low / fixed C stack limit" (JIT design.md) |
| GC pauses | Yes | Stop-the-world copying by default. `-xn` reduces old-generation pauses |
| Fragmentation | Possible for pinned data | The copying GC compacts unpinned data. Pinned byte arrays (FFI, **trunk** `PrimitiveArray`) are never moved (general GHC behaviour, not measured for Unison) |
| JIT/GC bugs | Happened | Two "intermittent JIT GC bugs" were fixed in PR #6330. The non-moving collector crashed without the new barrier: "internal error: mark_closure: unimplemented/strange closure type" (benchmarks/2026-11-06) |

## 14. Proofs and erasure

n/a. Unison has no prover, no ghost values and no erasure annotations ([type-system](type-system.md#6-what-is-missing)). Ability rows and the `Scope s` phantom are erased before run time; `Scope.run` compiles to a plain call.

## 15. Other targets

There is no JavaScript, Wasm or JVM target. The memory model is the same in every execution mode, because each one is the GHC heap:

| Mode | Memory |
| --- | --- |
| UCM interpreter (`run`) | GHC heap, UCM's RTS flags |
| `.uc` file run by `unisonrt` / `ucm run.compiled` | GHC heap, the same flags hard-coded in `unisonrt` |
| `ucm bundle` executable (2.0) | `unisonrt` plus the program. RTS flags from the command line are ignored, but `GHCRTS` is still read |
| JIT (`--jit on`, 2.0) | Allocates GHC heap objects; "there is no separate heap to size" (JIT usage.md) |
| Former Chez/Racket backend (`run.native`, 2022–2025) | Racket CS's collector (inherited from Chez Scheme). The backend was removed in July 2025 (PR #5805: "removes `scheme-libs/` … `run.native`, `compile.native`"). The team in Nov 2025: "We've put the Chez Scheme interpreter on ice" |
| Unison Cloud | Same runtime on Cloud nodes. Memory per node or service is not documented (see below) |

### Unison Cloud: memory vs durable storage

Program memory on Cloud is the node's GHC heap. The docs give no per-service memory limit; I found none on the docs, resources or pricing pages (unverified). Values that outlive a request go to typed storage, with hard size limits:

| Store | Lives in | Limit |
| --- | --- | --- |
| `Scratch` | Memory, bound to one `Location` | "ephemeral and do not persist after the Cloud job or service is completed" |
| `OrderedTable`, `Table`, `Cell` | DynamoDB | Per transaction: 100 records, 400 KB per record, 4 MB total, "the size of your records … includes the size of the serialized dependencies of the data" |
| `Blobs` | Blob storage | For large binary values |
| `Remote.Value` | Wherever it was created | Lazy reference that moves the function to the data ([effects](effects.md#distributed-data-remotevalue)) |

Because values are serialized without sharing (§8) and records carry their code dependencies, a large shared structure has to be broken into keyed records or blobs.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| JIT vs interpreter: count to a million 209× (66.5 ms → 318 µs), `fib 20` 38×, binary tree inserts 19× / lookups 47×, mutable byte array ops 131×, affine ability requests 4.4–6×, "typical code often 5–10×" | 2.0 release notes, from PR #6317's suites | Team microbenchmarks, one machine |
| Inline bump allocation: allocation-heavy rows 1.18–1.53× faster (binary tree inserts 245 → 197 µs; "Mutate a Ref 10000 times" 52.1 → 34.1 µs) | JIT benchmarks/2026-10-03 | Team, macOS arm64, one run each |
| Sharing nullary constructors instead of allocating them: "no row … moved by more than 2%"; "A three-word allocation in the nursery costs about what the two array reads and the tag test cost, and the garbage it leaves is free to a copying collector" | JIT optimization-ideas.md, 2026-10-28 | A direct team statement about allocation cost |
| Non-moving GC: "the collector itself costs the Store and handler rows 3% against the default collector"; the write barrier is within noise | benchmarks/2026-11-06-nonmoving-barrier | One run each on some rows |
| Affine handler requests in native code: 35 ns per request against 160 | benchmarks/2026-10-11-requests | Microbenchmark |
| ANF optimizations (escape and unboxing rewrites): "Up to 82× faster on top for contrived cases"; interpreter up to 5.4× | 2.0 release notes, PR #6330 | Self-described as contrived |
| Chez backend: "around 470x faster than our current interpreter, at least for this simple arithmetic loop" | Blog, Mar 2022 | One loop, pre-optimization interpreter |
| Racket JIT attempt: "other than simple arithmetic loops, we never saw major performance wins over the interpreter. Certain functional code was actually *faster* with our interpreter" | JIT design.md (2026) | Retrospective |
| **trunk** `Loop` fusion: "one loop with no intermediate arrays … 3.5 billion elements per second with the JIT on, and 290 million … off" | Loop README | Single benchmark, team hardware |

I found no published GC-time fractions, pause-time measurements or heap-size comparisons for Unison programs.

## 17. What it costs the programmer

Memory annotations cost nothing, because there are none. What the programmer does pay for:

**Choosing a region for mutation.** Mutable values carry `{IO}` or `{Scope s}`, and a mismatch is a type error. This one is real (trunk, numeric arrays):

```
-- (real) trunk unison-src/transcripts/idempotent/numeric-array-regions.md
noRegion : Nat -> MutablePrimitiveArray {} Nat
noRegion n = MutablePrimitiveArray.Nats.Scope.new n

  I found an ability mismatch when checking the expression in red
      1 | noRegion : Nat -> MutablePrimitiveArray {} Nat
      2 | noRegion n = MutablePrimitiveArray.Nats.Scope.new n

  The check that
      MutablePrimitiveArray (Scope s6) Nat
  is a subtype of
      MutablePrimitiveArray {} Nat
  failed because
      {Scope s6}
  is not a subtype of
      {}
```

**Remembering what is not checked.** Whether to use `freeze` or `freeze!`, calling `freeCallback`, converting `Abort`/`Throw` to `Exception` before `bracket`, and not resuming a continuation that holds a handle twice are all left to the programmer.

**Awkward or impossible patterns:**

| Pattern | Status |
| --- | --- |
| Update an immutable `List`/`data.Array` in place | Impossible. Rebuild it, or work on a mutable array and `freeze` |
| Cyclic immutable data | Impossible. Use `Ref` or indices |
| Value types, stack allocation, layout control | Impossible |
| Deterministic release of memory | Impossible, except C memory by hand |
| A `Scope` that frees its memory on exit | No. `Scope` scopes access, not lifetime |
| Serializing a value holding a `Ref`/`Handle` | Fails at run time with "foreign value" |
| Restricting a continuation to one shot | Not expressible. The runtime infers affinity only for handler performance |
| Huge immutable data shared across tasks | Free in one process, copied per reference across processes |

## 18. Rosetta: six small tasks

### 1. In-place map

A `List` cannot be updated in place, and nothing records that an array is uniquely held. In-place work means a mutable array in `IO` or `Scope`:

```unison
-- (sketch) uses base 8.3.1 mutable.Array API; not compiled
doubleInPlace : mutable.Array g Nat ->{g, Exception} ()
doubleInPlace arr =
  n = mutable.Array.size arr
  go i = if i < n then
           mutable.Array.write arr i (mutable.Array.read arr i Nat.* 2)
           go (i + 1)
         else ()
  go 0

result : [Nat]
result = catch' do Scope.run do                      -- (catch' : sketch for "handle Exception")
  arr = Scope.thawArray (data.Array.fromList [1, 2, 3])   -- copies the immutable array once
  doubleInPlace arr
  data.Array.toList (mutable.Array.freeze! arr)      -- no copy; safe because arr is not used again
```

Memory: one copy at `thawArray`, writes into a GHC `MutableArray#` (generational barrier per write), and no copy at `freeze!`. Nothing checks the "not used again".

### 2. Call a closure twice

```unison
-- (sketch)
applyTwice : (a ->{g} a) -> a ->{g} a
applyTwice f x = f (f x)

big = Text.repeat 1000000 "x"
> applyTwice (s -> s ++ big) ""
```

Accepted. The lambda is a `GPAp` holding a pointer to `big`, and calling it twice reads that pointer twice. The two `++` calls build ropes that share `big`'s chunks, so nothing is copied.

### 3. Tree with parent pointers

See §8. The parent links go through `Ref {IO}`, or `Ref {Scope s}` if the whole tree is built and consumed inside one `Scope.run`. To free it, drop the root; the GC collects the cycle.

### 4. Open a file, use it, guarantee it is closed

```unison
-- (sketch) using base 8.3.1 names: FilePath.open, Handle.close, bracket
firstLine : FilePath ->{IO, Exception} Text
firstLine path =
  bracket (do FilePath.open path Read) Handle.close (h -> Handle.getLine h)
```

On an `Exception` raised by `getLine`, `Handle.close` runs and the exception is re-raised. It does **not** run if the body uses `Abort`/`Throw` without converting to `Exception` (documented), on `bug` (inferred from `finally`'s source), or if an enclosing handler drops the continuation. The `Threads` alternative runs the close on every `Outcome`:

```unison
-- (sketch)
firstLine' path = Threads.scope do
  h = FilePath.open path Read
  finalizer (_ -> Handle.close h)
  Handle.getLine h
```

### 5. Share a large immutable value between two concurrent tasks

```unison
-- (sketch) base 8.3.1 Threads.fork : '{IO, Exception, Random, Threads} a ->{IO, Threads} '{IO, Exception, Threads} a
both : [Nat] ->{IO, Exception, Threads} (Nat, Nat)
both big =
  a = Threads.fork do List.foldLeft (Nat.+) 0 big
  b = Threads.fork do List.size big
  (a(), b())
```

Both green threads hold the same pointer to `big`, with no copy and no reference count. Across machines (`Remote.fork` to another location, or a Cloud service call) the value is serialized and copied, without sharing (§8). To avoid moving it, wrap it in `Remote.Value` and move the function to the data.

### 6. Use after free / use after move

Unison has no move, so "use after giving away" is accepted and works:

```unison
-- (sketch)
xs = [1, 2, 3]
t = Threads.fork do List.size xs      -- "give" xs to another thread
List.size xs                          -- still fine: immutable, shared, GC-managed
```

The two ways to use something after it is gone are resources and the FFI:

```unison
-- (sketch)
h = FilePath.open path Read
Handle.close h
Handle.getLine h        -- run time: raises Exception ("Any further operations on the handle will fail")

p = FFI.Ptr.Int.allocate 1
FFI.Ptr.free p
FFI.Ptr.Int.get p       -- accepted by the type checker; undefined behaviour at run time (not run)
```

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| Put the mutation region in the type (`Ref g a` with `g` an effect) | One `Ref` type for global (`IO`) and local (`Scope s`) state. Local mutation can sit behind a pure signature | Rank-2 types at `Scope.run`. Nothing about lifetime or freeing |
| ST-style regions as effects | Mutation is visible in the effect row, so the sandbox can tell "local" from "global" (`Scope.ref` is Untracked, `IO.ref` Tracked) | Multi-shot handlers can resume through a `Scope.run` and share its refs (§10). Making regions sound needs one-shot or region-aware capture |
| Classify handlers as affine at run time, without types | Most handlers need no capture, and the JIT runs them natively (4.4–6×) | Performance falls off a cliff when a non-affine handler is above (everything falls back to capture). The programmer cannot see or require it |
| Continuation capture as a shallow copy of stack segments | Multi-shot is simple and safe for the runtime. Continuations are values: hashable, serializable, storable | O(captured stack) per capture and per resume. Linear resources inside are duplicated or leaked silently |
| A JIT that allocates on the host GC's heap | No second heap, no conservative scanning. Fall back to the interpreter at any point | Native code must never keep a heap pointer across a return. Write barriers for each collector, an allocation budget, layouts probed at startup. GC bugs appeared |
| Local escape analysis instead of ownership | Removes small allocations (one-field constructors, loop tuples) with no annotations | Only within a batch of functions. Changes frame layouts, so continuation serialization needs deoptimization tables |
| Serialization by hash with no sharing | Simple, deterministic bytes, stable hashes | Deserialized data loses sharing, and size can grow by the reference count (#3449) |
| GC-driven release of external resources (`ForeignPtr`, memory maps) | No manual free | Release timing is unpredictable, and a mapping can't be unmapped on demand |
| `freeze!`/`unsafeThaw` as documented undefined behaviour | Zero-copy conversion without uniqueness types | Soundness depends on discipline. A uniqueness or linear type would make the same operation safe |
| Structured scopes with finalizers (`Threads.scope`) | Cleanup on success, failure and cancellation, in tree order | Runtime-only: no static guarantee that a resource is used inside its scope |

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [runtime.md](runtime.md#interop--ffi) names the callback type `FFI.FunctionPtr`. Release 2.0.2 reverted that rename ("Revert the rename of `FFI.Func` built-in type to `FFI.FunctionPtr`", PR #6356), and trunk transcripts write `FFI.Func (Nat ->{IO} Nat)`. The builtins `FFI.functionPtr`, `FFI.newCallback` and `FFI.freeCallback` keep their names, and `FFI.newCallback : FFI.Spec a -> a ->{IO} FFI.Func a`.
- [runtime.md](runtime.md#native-code-three-attempts) lists Chez Scheme (2022) and Racket (2023–24) as separate attempts with Racket "abandoned". The sources describe one line of work: the Chez plan led to Racket CS (Racket on Chez). Its `run.native`/`compile.native` commands and `scheme-libs/` were removed from UCM in July 2025 (PR #5805). That is an addition, not a contradiction.
- [effects.md](effects.md#continuations-are-multi-shot) says the 2.0 JIT runs affine handlers natively and "everything else exits to the interpreter". The interpreter already handles affine handlers without capturing a continuation (an `AMark` prompt plus a mutable handler cell), and only while no non-affine handler is installed above them (Stack.hs comment on `AEnv`). Not a contradiction, but the no-capture fast path is not JIT-only.

## Sources

All read 2026-12-20.

**Runtime source, unisonweb/unison trunk** (`https://github.com/unisonweb/unison/tree/trunk/…`):
- `unison-runtime/src/Unison/Runtime/JIT/design.md` (Overview; the stack, values, continuation; Memory: allocation, layouts, type numbers, pointer tagging, write barrier, non-moving barrier, allocation budget; Builtins and data structures; Ability requests; constant pool; Continuations across processes; Alternatives considered): representation, GC interaction, capture vs affine handlers, text/bytes slack append, the constant-pool bug quote
- `unison-runtime/src/Unison/Runtime/JIT/usage.md` ("Memory", supported collectors), `optimization-ideas.md` (static enums, allocation-cost quote), `benchmarks/README.md`, `benchmarks/2026-10-03-inline-bump-allocation.md`, `2026-10-11-requests.md`, `2026-11-06-nonmoving-barrier.md`: performance numbers
- `unison-runtime/src/Unison/Runtime/Stack.hs`: `Stack`, `Val`, `GClosure`, `K`, the affine-handler comment, `grabSeg`, `dumpSeg`
- `unison-runtime/src/Unison/Runtime/Machine.hs`: `splitCont`, `jump`, `repush`, the `DLLCall` and `newCallback` cases, `copyArgs`, `reflectValueWith` (what cannot be serialized)
- `unison-runtime/src/Unison/Runtime/Builtin.hs`: `scope'run`, `Scope.ref`/`IO.ref` as the same primitive, Tracked/Untracked
- `parser-typechecker/src/Unison/Builtin.hs`: type signatures of `Scope.*`, `Ref.*`, `MutableArray.*`, `ImmutableArray.*`, `FFI.*`, `IO.keepAlive`, `unsafe.coerceAbilities`, `IO.forkComp.v2`, `MVar.*`, `TVar.*`, `STM.atomically`
- `unison-runtime/src/Unison/Runtime/Foreign/Callback.hs`, `Foreign/Dynamic.hs`, `Foreign/Function.hs`, `Foreign/Function/Type.hs`, `Borrowed.hs`, `Array.hs`: FFI memory conventions, the callback lifecycle, pinned and borrowed bytes
- `unison-runtime/src/Unison/Runtime/PrimitiveArray/README.md` and `Loop/README.md` (**trunk**, PR #6448): numeric arrays, views, mmap release by GC, Loop fusion claim
- `unison-runtime/package.yaml`, `unison-cli-main/package.yaml`, `unison-cli/package.yaml`, `unison-runtime/unisonrt/main.c`: RTS flags shipped
- `unison-src/transcripts-manual/dll-ffi-unix.md`, `unison-src/transcripts/idempotent/scope-ref.md`, `numeric-array-regions.md` (the real type error), `docs/ffi-variadic.md`

**Releases and PRs:** release notes 2.0.0–2.0.2 (https://github.com/unisonweb/unison/releases/tag/release/2.0.2) for the JIT table, #6330, #6331 and the #6356 revert; the 2026-12-21 trunk build notes; PRs #6317 (JIT description and benchmarks), #5805 (removal of the Racket backend), #4675 (the Racket runtime); the list of PRs merged since 2.0.2 (#6448 numeric arrays and mmap).

**Issues:** #3449 (no sharing in `Value.serialize`; body, maintainer comment, closed 2026-11-18 for inactivity), #6241 (hashing pinned memory fails with "foreign value"), #502 (2019 linearity remark), #798 (2019 "pinned data" discussion: an ST-style idea for data that must not leave a node, never implemented as far as I found), and searches for "linear types", "uniqueness types", "affine types", "multishot", "memory leak", "out of memory".

**Unison Share API, `@unison/base` 8.3.1** (`https://api.unison-lang.org/users/unison/projects/base/releases/8.3.1/definitions/by-name/…`): `mutable.Ref` (doc), `IO.ref`, `mutable.Scope` (doc), `Scope.run`, `Scope.ref`, `Scope.arrayOf`, `mutable.Array.freeze`, `mutable.Array.freeze!` (UB warning), `data.Array.map`, `data.Array.Raw.map`, `abilities.Exception.bracket`, `abilities.Exception.finally`, `IO.catchAll`, `IO.Threads` (doc), `IO.Threads.scope`, `IO.Threads.fork`, `IO.FilePath.open`, `IO.Handle.close`, `IO.concurrent.TVar`. Name search through `/find` for `Scope`, `MutableArray`, `ByteArray`, `bracket`, `finally`, `Resource` (no results), `TVar`. The `mutable.Array` and `data.Array` type pages timed out.

**Blog and docs:** https://www.unison-lang.org/blog/jit-announce/ (Mar 2022 Chez post: 470× loop, why Chez, continuations); https://www.unison-lang.org/blog/where-unison-is-headed/ (2024 JIT plans); https://www.unison-lang.org/unison-1-0/; https://news.ycombinator.com/item?id=46049722 (Nov 2025: "We've put the Chez Scheme interpreter on ice"); Unison Cloud docs https://www.unison.cloud/docs/ {core-concepts, storage-solutions (Scratch), general-storage-faqs (transaction limits), resources ("Important limitations")}, https://www.unison.cloud/pricing/.

**GHC:** https://downloads.haskell.org/ghc/latest/docs/users_guide/runtime_control.html (`-I`, `-N`, `-qg`, `-qn`, `--nonmoving-gc`/`-xn`). https://docs.racket-lang.org/reference/garbagecollection.html (Racket CS collector; its generational design is stated from general knowledge, not verified there).

**Not verified:** memory limits per Unison Cloud node or service, and whether Cloud nodes run the JIT; whether a dropped Unison `Handle` is closed by GHC's handle finalizer; the predicted outputs of the multi-shot `Scope` sketch (§10) and the `Raw.map`/`freeze!` scenario; whether `FFI.Ptr` use after `free` crashes or returns garbage; whether the runtime's code cache ever evicts code.
