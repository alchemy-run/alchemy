# Effekt: memory model

Effekt has no memory model of its own at the language level: values are immutable, there are no pointers or ownership annotations, and the language never says when memory is freed. Each backend decides. The **JavaScript** and **Chez Scheme** backends use the host's tracing garbage collector. The **LLVM** backend, the native one, uses **precise reference counting** (the compiler inserts an increment wherever a value is used again and a decrement where it is last used) with no cycle collector, plus a runtime of **segmented stacks** (the call stack is a chain of separately allocated, reference-counted stack segments, one per handler) so that continuations can be captured and resumed in constant time and copied only when shared. What the type system does contribute is escape control: second-class blocks, regions and capture sets guarantee at compile time that no capability, region variable or handler is used after its scope ends. Back to [overview](overview.md); the compilation pipeline is on [runtime](runtime.md#compilation-pipeline).

Version read: compiler `main` at `7a76a63` (2026-12-17), latest release v0.89.0 (2026-12-14). Snippets are **(real)** when copied or lightly abridged from a cited source and **(sketch)** when written for this page and not compiled. Effekt was not installed or run.

| | |
| --- | --- |
| Mechanism | JS / Chez: host tracing GC. LLVM: precise, non-atomic reference counting via compiler-generated `share`/`erase`, per-type eraser functions, no cycle collector; stacks and prompts are themselves reference counted |
| Decided when | Where counts change: compile time (LLVM codegen). Whether a stack or byte array is unique: run time, one comparison. Scope safety of capabilities and regions: compile time (capture sets) |
| GC? | Yes on JS and Chez. No on LLVM |
| RC? | LLVM only. Counts are 64-bit, 0 means "unique", plain loads and stores (single-threaded runtime) |
| Programmer annotations | None for memory. Capture sets (`at {r}`) and `region r { var x in r = … }` are about scope, not freeing |
| Can go wrong at run time | Leaks through `ref` cycles on LLVM; OOM; deep non-tail recursion (stacks grow by doubling, so this is an OOM rather than a stack overflow on LLVM); re-entrant resumption panics; I/O handle use after close returns `EBADF`; integer overflow wraps on LLVM and loses precision on JS |

---

## 1. The model in one example

A multi-shot handler, a stack-allocated variable, and a list. Read the comments top to bottom. **(sketch; the program is the tour's `example2`, comments describe the LLVM backend from `rts.ll` and the ICFP 2025 abstract)**

```effekt
interface Amb { def flip(): Bool }

def allChoices { prog: () => Unit / Amb }: Unit = {
  try { prog() }                       // `try` = reset: a fresh stack segment + a fresh prompt (both malloc'd, count 0)
  with Amb {
    def flip() = {                     // `do flip()` = shift: the segment(s) above the prompt are unlinked
      resume(true);                    //   and become `resume` (count 0). First call: count was 1 (shared
      resume(false)                    //   by this clause), so the segment is memcpy'd and every frame's
    }                                  //   sharer runs. Second call: now unique, relinked without a copy.
  }
}

def example2() = {
  allChoices {
    var x = 1                          // lives in a frame of the handled segment, addressed as (prompt, offset)
    val xs = [1, 2, 3]                 // three heap cells; the list is shared by both resumptions (count bumped)
    if (do flip()) { x = 2 }           // each resumption has its own copy of the segment, so its own `x`
    println(x)                         // prints 2, then 1
  }                                    // segment returns: its frames are popped, the stack is pushed on a
}                                      //   free list for reuse; `xs` is erased when its count reaches 0
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `x` (a `var`) | In a stack frame of the handled segment | Popped with the frame; copied with the segment when a shared resumption is resumed |
| `xs` | Heap, three cells, each `{refcount, eraser, payload}` | `erasePositive` when the last reference is dropped; the cell's eraser frees fields recursively |
| `resume` | A `%Resumption`: the stack segment(s) between `do` and `try` | `eraseResumption` when its count drops below zero; frames are erased through their `eraser` entries |
| The prompt | A 16-byte heap object `{refcount, stack}` | `erasePrompt` when the last stack referring to it is freed |

On JS the same program allocates closures and continuation frames on the JS heap, keeps `x` in an `Arena` object whose writes are logged so that `resume` can restore them, and leaves freeing to the JS GC ([§15](#15-other-targets)).

## 2. Where values live

The LLVM backend splits types by polarity, from the "duality of compilation" view of data (**positive**: constructed values you match on) and codata (**negative**: objects you call methods on). **(real, `libraries/llvm/rts.ll`)**

```llvm
; Every heap object starts with a header
%Header = type {%ReferenceCount, %Eraser}

; Positive data types consist of a (type-local) tag and a heap object
%Pos = type {i64, %Object}

; Negative types (codata) consist of a vtable and a heap object
%Neg = type {ptr, %Object}

; Reference to a mutable variable (prompt, offset)
%Reference = type { %Prompt, i64 }

; Builtin Types
%Int = type i64
%Double = type double
%Byte = type i8
%Char = type i64
```

A value is two words passed in registers. Constructors without fields have a null object pointer and need no allocation; `Int` and `Double` are unboxed. Polymorphic positions **box** through coercions: `coerceIntPos` stores the integer in the tag word with a null object, `coerceDoublePos` bit-casts the double into the tag, so "boxing" an `Int` does not allocate. **(real, `rts.ll`)**

```llvm
define ccc %Pos @coerceIntPos(%Int %input) {
    %boxed1 = insertvalue %Pos zeroinitializer, i64 %input, 0
    %boxed2 = insertvalue %Pos %boxed1, %Object null, 1
    ret %Pos %boxed2
}
```

Release v0.80.0 ("Nonuniform representation") and v0.77.0 (monomorphization) moved toward specialized layouts; the details of which types are unboxed in which positions were not traced through the source.

**Stacks.** Each handler (`try`) and each region runs on its own stack segment, a `malloc`'d block whose header is a `StackValue`. **(real, `rts.ll`)**

```llvm
; Lives in a stable address
%PromptValue = type { %ReferenceCount, %Stack }

; This is used for two purposes:
;   - a refied first-class list of stacks (cyclic linked-list)
;   - as part of an intrusive linked-list of stacks (meta stack)
%StackValue = type { %ReferenceCount, %StackPointer, %Limit, %Prompt, %Stack }
```

A fresh segment is 128 bytes and grows by doubling (`checkLimit` → `growStack`): segments up to 64 KiB are copied into a larger block from per-size free lists ("are never returned to the system allocator"), larger ones are `realloc`'d (v0.84.0 "LLVM: add a small stack allocator").

**Mutable variables** are frame slots. A `%Reference` is a prompt plus a byte offset from that prompt's current stack base, so it survives the stack being moved by `realloc` or copied. **(real, `rts.ll`)**

```llvm
define private ptr @getVarPointer(%Stack %stack, %StackPointer %stackPointer, %Reference %reference) {
    %prompt = extractvalue %Reference %reference, 0
    %offset = extractvalue %Reference %reference, 1
    %targetStack = call %Stack @getStack(%Prompt %prompt)
    %varPointer = getelementptr i8, %Base %targetStack, i64 %offset
    ret ptr %varPointer
}
```

**Regions** are prompts: `region r { … }` becomes a `Reset` with a fresh prompt, and `var x in r = e` shifts to that prompt, pushes the variable into a frame there, and resumes. **(real, compiler `machine/Transformer.scala`)**

```scala
case core.Alloc(ref, init, region, body) =>
  ...
  Shift(temporary, Variable(transform(region), Type.Prompt()),
    Var(Variable(transform(ref), Type.Reference(value.tpe)), value, List(Positive()),
      Resume(temporary, body)))
```

**Heap data**: constructors, records, boxed closures, `ref` cells (`calloc(32)`: header + one `%Pos` field), arrays and byte arrays (strings are UTF-8 byte arrays). String literals are global singletons "never freed, never reused in place" (`generator/llvm/Transformer.scala`). There is no layout control in the source language beyond C FFI types (`C::Int32` etc.).

## 3. Who frees, and when

On LLVM, the code generator walks each statement knowing which variables are free in the rest of the body, and emits `share` (increment) for a variable that is passed on *and* still needed, and `erase` (decrement-or-free) for one that is bound but not needed. **(real, compiler `generator/llvm/Transformer.scala`)**

```scala
def shareValues(values: machine.Environment, freeInBody: Set[machine.Variable])(using FunctionContext, BlockContext): Unit = {
  @tailrec
  def loop(values: machine.Environment): Unit = {
    values match {
      case Nil => ()
      case value :: values =>
      if values.contains(value) then {
        shareValue(value);
        loop(values)
      } else if freeInBody.contains(value) then {
        shareValue(value);
        loop(values)
      } else {
        loop(values)
      }
    }
  };
  loop(values)
}

def eraseValues(environment: machine.Environment, freeInBody: Set[machine.Variable])(using ModuleContext, FunctionContext, BlockContext): Unit =
  environment.foreach { value =>
    if !freeInBody.contains(value) then eraseValue(value)
  }
```

This is ownership passing in the Perceus style (a callee receives one reference and must consume it), which the ICFP 2025 abstract calls "garbage-free reference counting". The runtime operations are short. **(real, `rts.ll`)**

```llvm
define void @erasePositive(%Pos %value) alwaysinline {
    %object = extractvalue %Pos %value, 1
    %isNull = icmp eq %Object %object, null
    br i1 %isNull, label %done, label %next
next:
    %referenceCount = load %ReferenceCount, ptr %objectReferenceCount, ...
    switch %ReferenceCount %referenceCount, label %decr [%ReferenceCount 0, label %free]
decr:
    %referenceCount.1 = sub %ReferenceCount %referenceCount, 1
    store %ReferenceCount %referenceCount.1, ptr %objectReferenceCount, ...
    ret void
free:
    %eraser = load %Eraser, ptr %objectEraser, ...
    musttail call void %eraser(%Pos %value)
    ret void
done:
    ret void
}
```

A count of 0 means one owner; "shared" is any value above 0. Each object stores a pointer to a compiler-generated **eraser** for its environment type, which frees the block and erases the fields; v0.84.0 made erasers tail-recursive ("LLVM: Make erasers tail-recursive, erasing their object"), so dropping a long list does not grow the C stack (`examples/pos/drop_long_list`). Stack frames carry a **sharer** and **eraser** as LLVM prefix data before their return address, so a whole stack segment can be copied or erased frame by frame (`shareFrames`, `eraseFrames`).

| Operation | Cost on LLVM |
| --- | --- |
| Use a value again | One load, add, store (`shareObject`); null check for nullary constructors |
| Last use | One load, compare; then a decrement or a tail call to the eraser |
| Allocate | `malloc(header + payload)`; no custom allocator besides the stack free lists |
| Capture a continuation (`do op()`) | Unlink segments; O(1) |
| Resume a unique continuation | Relink; O(1) |
| Resume a shared continuation | `memcpy` each segment's used part, run every frame's sharer, bump each prompt's count: O(stack size) |
| `var` read/write | Two loads to find the base, then a load or store |

What is **not** there, compared with Koka's Perceus: no reuse analysis that turns a match-then-construct into an in-place update of the matched cell, and no borrowing annotations. In-place behaviour exists for byte arrays and strings only, by an explicit uniqueness test (`uniqueByteArray`; v0.85.0 "LLVM: append in-place when string is uniquely owned").

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| A capability is used only while its handler is active | System C capture sets and second-class blocks (proved sound in Coq; open bug #1176) | `Prompt not found` on JS if the check is bypassed | — |
| A region variable is used only inside its region | Capture sets (`at {r}`) | — | — |
| No dangling pointers | By construction: no pointers in the language | — | Inside `extern` code |
| Freeing | — | RC (LLVM), GC (JS, Chez) | — |
| Cycles freed | — | GC (JS, Chez) | LLVM: never |
| A continuation resumed while running | — | `PANIC: Continuation invoked itself` (LLVM) | JS: allowed |
| Array bounds | — | `unsafeGet` vs checked `get`; v0.57.0 "Safer array primitives" | `unsafe*` functions |
| I/O handle used after close | — | Generational handle → `EBADF` | — |
| Data races | Irrelevant: single-threaded | — | — |
| A resource is released | — | Only if a handler runs the release | No static guarantee |

## 5. Aliasing, sharing and mutation

Immutable data is shared freely by counting; there is no observable identity. Mutation happens only through `var` (frame slots, second-class), `ref` (global cells, first-class), and arrays, which are mutable and aliasable with no uniqueness discipline. **(real, stdlib `array.effekt`)**

```effekt
extern type Array[T] = …
def map[A](arr: Array[A]) { f: A => A }: Unit = { … }      // in place
def mapped[A, B](arr: Array[A]) { f: A => B }: Array[B] = { … }  // copy
def copy[T](array: Array[T]): Array[T] = …
```

Strings are different: v0.85.0 made them "observationally immutable" and grow in place only when unique. **(real, `examples/pos/string_append_reuse.effekt`)**

```effekt
def main() = {
  // sharing the left string
  val a = "abc" ++ "def"
  val b = a ++ "!"
  val c = a ++ "?"
  println(a ++ " " ++ b ++ " " ++ c)

  // a uniquely owned accumulator string can grow in place
  def go(n: Int, acc: String): String = if (n == 0) acc else go(n - 1, acc ++ "x")
  …
  // two resumptions share the string captured before the effect
  println(try {
    val s = "ab" ++ "cd"
    if (do flip()) s ++ "-left" else s ++ "-right"
  } with flip {
    resume(true) ++ " | " ++ resume(false)
```

A `var` cannot be aliased: it is not a value, only a name, and a closure over it must be a block or a box carrying its region.

## 6. Linearity, affinity, uniqueness in the types

None. There are no linear, affine or unique types, no quantities on binders and no modes. The closest relatives are:

| Mechanism | What it restricts | Kind of restriction |
| --- | --- | --- |
| Second-class blocks | Where a function may go: passed down, never returned or stored | Escape (like OxCaml's `local`, without stack allocation guarantees) |
| Tracked capabilities | Where a capability or region may be used | Scope, through capture sets |
| Capture sets on boxes | Which capabilities a first-class function closes over | Scope, reified into the type |

None of these limits how many times a value is used. A continuation may be resumed any number of times, so anything it captured is effectively duplicated; the POPL 2024 paper "Soundly Handling Linearity" shows why adding linear types to such a language needs control-flow linearity ([effects §17](effects.md#17-effects-and-linearity)). The ECB paper notes the connection to borrowing: Osvald et al.'s second-class values "can even express borrowing".

## 7. Closures

Two kinds. A **block** (`{ x => … }`, or a local `def`) is second-class: it closes over values and capabilities by reference to its defining scope and is never returned. A **boxed** block is a heap object (`%Neg`: vtable + environment object) with a count; its capture set records the capabilities it holds. **(real, tour "Captures")**

```effekt
def example() =
  try {
    def secondClass() = exc.throw("ohno")          // () => Nothing / {}
    val firstClass = box secondClass;              // (() => Nothing / {}) at {exc}
    ()
  } with exc: Exception { def throw(msg) = panic("ohno") }
```

The ECB paper leaves block placement open: "One could imagine that blocks are stack-allocated, while boxed blocks are heap-allocated. Unboxing then could copy the closure back to the stack. We leave working out the details of this observation to future work." In the current compiler, blocks passed to known functions are often inlined or contified away; when they survive they are `%Neg` values (not verified whether any are stack-allocated).

| Question | Answer |
| --- | --- |
| What is captured | Values by count (shared); `var`s by `%Reference` (prompt + offset); capabilities as objects |
| Can it be called twice? | Yes, always |
| Can it be returned or stored? | Only boxed; then its capture set must be in scope where it is unboxed |
| Can it be sent elsewhere? | To another cooperative task: only with capture set ⊆ `{io, async, global}` (`spawn`'s type). To another machine: no serialization exists ([runtime](runtime.md#serialization-of-values-and-closures)) |

## 8. Cyclic and shared data

Immutable algebraic data cannot form cycles. Cycles need a `ref` (global heap) or a mutable array. On JS and Chez the GC collects them; on LLVM nothing does: the stdlib eraser for a `ref` frees the cell and erases its field, so a cycle through refs keeps every count above zero forever. **(real, stdlib `ref.effekt`)**

```llvm
define void @c_ref_erase_field(%Pos %ref) {
  %object = extractvalue %Pos %ref, 1
  %fieldPointer = getelementptr %Header, ptr %object, i64 1
  %field = load %Pos, ptr %fieldPointer, align 8
  call void @free(ptr %object)
  musttail call void @erasePositive(%Pos %field)
  ret void
}
```

A less obvious cycle: a resumption stored in a `ref` that is itself captured by that resumption's frames. Whether this leaks on LLVM was not tested; by the counting rules above it should (unverified). Region variables cannot form heap cycles because they are frame slots, and the type system prevents a box over a region variable from escaping its region.

Shared immutable data costs one increment per new owner and one decrement per drop; there is no "frozen" or "static" sticky count except for string literals.

## 9. Resources that are not memory

There are no destructors and no finalizers tied to memory. A file handle is an `Int`-like `extern type File` ("A file, either open or closed. Reading, writing or closing a closed file raises `EBADF`. Closing is explicit, for example with `with on[IOError].finalize { close(file) }`"). Release is a handler. **(real, stdlib `io/filesystem.effekt`)**

```effekt
def readFile(path: String): String / Exception[IOError] = {
  val file = openForReading(path);
  with on[IOError].finalize { close(file) }
  …
}
```

What happens on each exit path:

| Exit | `finalize` runs? |
| --- | --- |
| Normal return | Yes |
| `Exception[IOError]` raised inside | Yes, then rethrows |
| Another effect that aborts (a different `Exception[E]`, a `stop`, a never-resumed `yield`) | No |
| `panic` | No (process exits on LLVM; throws on JS) |
| The body's continuation is resumed twice by an outer multi-shot handler | Once per resumption (each copy runs to the end) |

The generational I/O table turns use-after-close into an error code rather than undefined behaviour. **(real, `libraries/llvm/io.c`)**

```c
// Files, connections and listeners are generational handles into one table of open I/O resources.
// A handle is a slot of the table and the generation which the slot had when the resource was opened,
...
    uint32_t generation;   // 31 bits, so that a handle is never negative (negative results are errors)
```

The research answer to the missing cases is dynamic wind (`on suspend`/`on resume` clauses, OOPSLA 2025), not merged ([effects §15](effects.md#15-resources-and-finalization)).

## 10. Effects, continuations and async

This is where the LLVM design is distinctive. A continuation is a list of stack segments; capturing it is unlinking; resuming a uniquely owned one is relinking. Resuming a shared one copies. **(real, `rts.ll`)**

```llvm
define private %Resumption @uniqueStack(%Resumption %resumption) alwaysinline {
entry:
    %referenceCount = load %ReferenceCount, ptr %referenceCount_pointer, ...
    switch %ReferenceCount %referenceCount, label %copy [%ReferenceCount 0, label %done]
done:
    ret %Resumption %resumption
copy:
    %newOldReferenceCount = sub %ReferenceCount %referenceCount, 1
    store %ReferenceCount %newOldReferenceCount, ptr %referenceCount_pointer, ...
    %firstCopy = call %Stack @copyStack(%Stack %resumption)
    ...
```

`copyStack` copies the used bytes, runs every frame's sharer (so values held by frames get their counts bumped), and shares the segment's prompt. The prompt is how references find their variable after a copy: each resumed copy re-registers its stack as the prompt's current stack (`revalidate`), and a `%Reference` is an offset from that base. This is the paper's "associating stacks with stable prompts", and it is what gives multi-shot handlers correct backtracking of `var`s "with constant-time state access". If a prompt already points at a live stack when another copy tries to take it (a continuation resumed from inside itself), `invalidate` reaches the end of the meta-stack and calls `duplicated_prompt`. **(real, `libraries/llvm/panic.c`)**

```c
__attribute__((cold, noreturn))
void duplicated_prompt() {
    printf("PANIC: Continuation invoked itself\n");
    exit(1);
}
```

| Pattern | Memory behaviour (LLVM) |
| --- | --- |
| Tail-resumptive operation (`resume(e)` last) | Optimized to run in place; no capture (v0.80.0) |
| One-shot `resume` | No copy, no allocation beyond the segment that already existed |
| Multi-shot `resume` | One full copy of the captured segments per extra resumption; values shared by count |
| Never resumed | The resumption's count drops; `eraseStack` erases every frame's values; nothing like `finally` runs |
| Resumption boxed and stored | Kept alive by its count; freed when the box is erased |
| `var` under multi-shot | Copied with the segment: backtracks |
| `ref` under multi-shot | Shared heap cell: does not backtrack |

Koka builds continuations from heap closures and never copies a C stack ([Koka memory](../koka/memory.md#10-effects-continuations-and-async)). Lexa (Zhang's group, PLDI 2026 "Virtualizing Continuations") addresses the same problem the other way, by giving each stack-allocated handler a virtual address translated by a software MMU, so that copied stacks need no re-registration and multishot continuations can even run in parallel; that is a different language, compared here only for context.

**Async.** An `at async` extern receives the current stack (`%Stack`) and hands it back to the runtime later (`resume_Pos`, `resume_Int` are the C entry points). A suspended task is therefore just a stack segment chain owned by a libuv callback. On JS, `$effekt.capture` packages the CPS continuation and the trampoline resumes it.

## 11. Concurrency

Single-threaded on every backend. Tasks interleave at `async` points; the reference counts are plain `load`/`add`/`store` with no atomics (`shareObject` in `rts.ll`), which is only correct because no second thread exists. Sharing a value between tasks is just sharing it by count. `spawn` requires the task's capture set to be within `{io, async, global}`, so a task cannot hold a local handler, a region, or a `var` of its parent. **(real, stdlib `io.effekt`)**

```effekt
extern def spawn[T](task: () => T at {io, async, global}) at async: Unit =
  js "$effekt.capture(k => { setTimeout(() => k($effekt.unit), 0); return $effekt.run(${task}) })"
  llvm """
    notail call void @c_yield(%Stack %stack)
    notail call void @run(%Neg ${task})
    ret void
  """
```

A multi-threaded native runtime would need atomic counts for shared objects (Koka's scheme: negative counts mark thread-shared objects) or a type-level separation of thread-local data; Effekt has neither.

## 12. Escape hatches

All escape hatches are `extern`. An extern definition contains target code as a string template per backend, and declares its captures; the compiler trusts both. **(real, tour "FFI")**

```effekt
extern def mul(x: Int, y: Int) at {}: Int =
  js "(${x} * ${y})"
  chez "(* ${x} ${y})"
  llvm "%z = mul %Int ${x}, ${y} ret %Int %z"
```

The C FFI (v0.71.0 "easy C externs", v0.74.0 "Memory managed C::Obj", v0.88.0 "fixed-width integers and stricter C externs") exposes ownership in comments, not types. **(real, stdlib `effekt.effekt`)**

```effekt
namespace C {
  /// An object managed by Effekt (`effekt_alloc` in C).
  /// A C function receiving a `C::Obj` owns that reference.
  extern type Obj = c"CObject"

  /// Create a NUL-terminated copy of `value` as a `C::String`.
  /// The result has to be freed by the caller with `C::free`.
  extern def String(value: effekt::String): String = …

  extern def free(value: String): Unit = …
}
```

C code can allocate Effekt-managed objects with `effekt_alloc(eraser, size)` and adjust counts with `effekt_share`/`effekt_erase` (exported from `rts.ll`). `ref`'s `unsafeAllocate` leaves the cell undefined; arrays have `unsafeGet`/`unsafeSet`. There is no custom allocator or arena API; regions are not memory arenas.

## 13. What can still go wrong

| Failure | Possible? | Ruled out by |
| --- | --- | --- |
| Use after free | Only in extern code | No pointers; RC/GC |
| Capability or handler used after its scope | Compile-time error in principle; open hole #1176 gives `Prompt not found` at run time | Capture sets (System C) |
| Region variable used after its region | No | Capture sets |
| Leak | LLVM: cycles through `ref`/arrays; stored resumptions in cycles (unverified). JS/Chez: only reachable garbage | — |
| Double free | Only in extern code or a compiler bug (e.g. v0.88.0 "fix 'C::String' conversion and ownership") | Generated share/erase |
| OOM | Yes | — |
| Stack overflow | LLVM: stacks grow by `realloc`, so deep recursion consumes heap; JS: trampolining for CPS code, but host stack limits apply to direct-style JS output (not measured) | — |
| GC pauses | JS, Chez | LLVM has none |
| RC pauses | LLVM: dropping a large structure frees it all at once | — |
| Re-entrant resumption | LLVM panics | — |
| Resource not released | Yes, on any exit that does not run the releasing handler | — |
| Integer overflow | Wraps (LLVM `add`), loses precision past 2^53 (JS doubles), Chez `fx+` (checked in safe mode; the Chez backends are compiled with `-O3`, v0.54.0, which "avoid[s] runtime checks") | Not at all |

## 14. Proofs and erasure

n/a for memory. There is no prover; types are erased. The mechanized System C proof (Coq, OOPSLA 2022) establishes progress, preservation and effect safety ("never results in an undelimited label") for the core calculus with regions as an extension; it says nothing about reference counts, stacks or freeing ([verification](verification.md)).

## 15. Other targets

| Backend | Memory | Continuations | Mutable state under multi-shot |
| --- | --- | --- | --- |
| `js`, `js-web` | JS GC | CPS with trampolining; a meta-stack of `{stack, prompt, arena, rest}` records | `Arena` of `Ref`s with persistent snapshots: `snapshot` is O(1), `restore` is O(writes since capture) by rerooting a diff chain |
| `chez-cps` | Chez GC | CPS, same IR as JS | Same arena scheme, ported from the JS runtime (v0.65.0 "Port Chez CPS runtime 'diffs' to JS runtime") |
| `chez-monadic`, `chez-callcc` | Chez GC | A monad, or Chez's native `call/cc` | Per runtime file (not traced) |
| `llvm` | Precise RC, no cycles | Segmented stacks, stable prompts, copy on shared resume | Frame slots copied with the stack |

The JS arena is a small persistent-memory structure worth knowing. **(real, `libraries/js/effekt_runtime.js`)**

```js
/**
 * A snapshottable arena: a bag of `Ref`s whose collective state can be
 * captured in O(1) and restored in O(#writes since capture).
 */
class Arena {
  constructor() {
    this.root       = { value: Mem };
    this.generation = 0;
  }
  fresh(v) {
    return new Ref(v, this);
  }
  /**
   * Region support (not implemented!).
   */
  newRegion() {
    return this;
  }
}
```

`newRegion` returning `this` means that on JS a `region r` allocates into the enclosing scope's arena rather than a separate one; the static scope rules still hold, and memory is the GC's concern anyway.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| "constant-time continuation capture and resumption when resumed exactly once, as well as constant-time state access"; multi-shot "by copying stacks when necessary"; "competitive performance" against "state-of-the-art systems, including dynamic and lexical effect handler implementations" | ICFP 2025 abstract | Authors' claim; tables not read (ACM blocked) |
| Earlier Koka and Effekt implementations lost performance because "state was backed up at continuation capture and restored at resumption" | ICFP 2025, via a search summary | Secondary |
| LLVM still "significantly slower" than the removed MLton backend "at the point of writing" | Website "Language Evolution" (undated section) | Authors' statement; may be stale |
| Max resident memory per benchmark on LLVM, monthly (e.g. `effect_handlers_bench/iterator` 2201 KB, `duality_of_compilation/lookup_tree` 1,576,148 KB in `202612.json`) | effekt-plots data | Raw, unit for `maxMem` assumed KB (not documented) |

No study isolates the cost of RC operations or of stack copying in Effekt.

## 17. What it costs the programmer

Nothing, for memory: there is nothing to annotate. The cost is paid in the scope discipline, and its error messages. **(real, `examples/neg/lambdas/localstate.check`, `subtract_capture_region.check`, `must_box_region.check`)**

```text
[error] examples/neg/lambdas/localstate.effekt:5:17: Capture x escapes through type () => Unit at {x, y, io} inferred as return type of local. [wellformedness]
```

```text
[error] examples/neg/subtract_capture_region.effekt:5:29: Not allowed {io} [typer]
5    val f: () => Unit at {} = box {
                               ^
```

```text
[error] examples/neg/must_box_region.effekt:4:3: Expected a value, but r is a computation. [unbox]
4    r
     ^

   * help: Use `box r` to pass it as a value.
```

Awkward or impossible patterns:

- Returning a closure over a local `var`: rejected; move the state to a `ref` (global, leaks if cyclic on LLVM) or a region the caller owns.
- Storing a block in a data structure: needs `box`, and then the capture set appears in the data's type parameter (`Dequeue[() => Unit at {io, r}]`).
- Freeing a cycle on LLVM: impossible without breaking it by hand.
- Knowing whether code allocates: not expressible; there is no allocation effect or test.

## 18. Rosetta: six small tasks

### 1. In-place map

Arrays are mutable, so in-place map is a library function; the list version allocates a new list (no reuse analysis). **(real, stdlib `array.effekt` signature; sketch call)**

```effekt
def map[A](arr: Array[A]) { f: A => A }: Unit   // stdlib: overwrites each slot

def main() = {
  val xs = array::fromList([1, 2, 3])            // (sketch)
  xs.map { x => x * 2 }                          // no allocation; any alias of xs sees the change
}
```

On LLVM, `List`'s `map` allocates every cell fresh even when the input is unique, because the compiler has no Perceus-style reuse; the input cells are freed as the match consumes them (unique count → eraser).

### 2. Call a closure twice

A block parameter is called twice; it captures a list by count. **(sketch)**

```effekt
def applyTwice[A](x: A) { f: A => A }: A = f(f(x))

def main() = {
  val suffix = [4, 5, 6]                      // heap list, count 0
  val r = applyTwice([1]) { xs => xs.append(suffix) }   // `suffix` shared once per call
  println(r)
}
```

Blocks may always be called many times; no annotation. As a first-class value the same function is `box { xs => xs.append(suffix) }` of type `List[Int] => List[Int] at {}` (lists are values, so nothing is captured in the capture set).

### 3. Tree with parent pointers

Immutable data cannot point back up. With `ref`, it can, and on LLVM the cycle is never freed. **(sketch)**

```effekt
import ref

type Node {
  Node(value: Int, parent: Ref[Option[Node]], children: Ref[List[Node]])
}

def build(): Node = {
  val root = Node(0, ref(None()), ref([]))
  val child = Node(1, ref(Some(root)), ref([]))
  root match { case Node(_, _, cs) => cs.set([child]) }   // root -> child -> root: a cycle
  root
}
// JS / Chez: collected when unreachable. LLVM: counts never reach zero; leaked.
```

The workaround is a zipper or indices into an array; the language offers no weak reference.

### 4. Open a file, use it, guarantee it is closed

**(real, stdlib `io/filesystem.effekt`, abridged)**

```effekt
def readFile(path: String): String / Exception[IOError] = {
  val file = openForReading(path);
  with on[IOError].finalize { close(file) }
  val chunkSize = 1048576 // 1MB
  var buffer = bytearray::allocate(chunkSize)
  …
  go()
}
```

Closed on normal return and on `IOError`. Not closed on `panic`, on any other aborting effect, or if an outer handler drops the continuation; closed twice (second close returns `EBADF`, raised as `IOError`) if an outer multi-shot handler resumes twice ([§9](#9-resources-that-are-not-memory)).

### 5. Share a large immutable value between two concurrent tasks

Tasks are cooperative and share by count. **(sketch, using stdlib `promise`)**

```effekt
import io
import io/promise

def main() = {
  val big: List[Int] = range(0, 1000000)          // built once
  val p1 = promise(box { big.sum })              // captures `big` (a value): count + 1
  val p2 = promise(box { big.size })             // count + 1
  println(p1.await + p2.await)
}
```

No copy and no atomics (one thread). The boxes' capture sets must fit `{io, async, global}`; `big` is a value, so it does not appear.

### 6. Use after free / use after move

There is no move, so the memory form of this task does not exist; using a value again is always allowed (it shares). The scope form does exist, and is rejected at compile time. **(real, `examples/neg/lambdas/capability_closure.effekt` and `.check`)**

```effekt
interface Get {
  def get(): Int
}

def outer() = {
  def inner(): Int / {} = do get()
  box { inner() }
}

def main() = {
  val f = try {
    outer()
  } with Get {
    def get() = resume(42)
  }
  f()
  ()
}
```

```text
[error] examples/neg/lambdas/capability_closure.effekt:14:17: Capture Get escapes through type () => Int at {Get} inferred as return type of operation get. [wellformedness]
14      def get() = resume(42)
                    ^^^^^^^^^^
```

For a resource, use after close is a run-time error code: reading a closed `File` raises `EBADF` through `Exception[IOError]` (generational handles, v0.85.0).

## 19. Takeaways as options

| Option | Benefit | Cost |
| --- | --- | --- |
| Precise RC with ownership passing on the native target, host GC on JS | No GC on native; the JS target needs no RC emulation | Cycles leak; no reuse unless a Perceus-style analysis is added |
| Segmented stacks with stable prompts, copy only when a resumption is shared | O(1) one-shot capture and resume, correct `var` backtracking under multi-shot, no CPS cost on native | A small custom stack runtime; re-entrant resumption becomes a run-time panic |
| Mutable variables as frame slots addressed by (prompt, offset) | Constant-time access that survives stack moves and copies | Variables are second-class; escaping requires `ref` |
| Persistent arenas for mutable state on CPS targets | O(1) snapshot at capture, O(writes) restore | A write barrier on every `var` write after a capture |
| Escape safety by capture sets instead of lifetimes | No lifetime annotations; regions are visible only when they escape | Says nothing about how often a value is used, so no in-place guarantees and no linear resources |
| Generational handles for external resources | Use-after-close is an error code, not a reused descriptor | Run-time check; does not ensure release |
| Count-based uniqueness for strings/byte arrays only | Simple in-place append | Silent copies when a second reference exists |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

1. **`memory-concepts.md` §12.2 table, row "RC + stacks (Effekt, LLVM backend)"**: the description matches the source (count check before resume, copy only when shared, re-entrant resumption aborts: `PANIC: Continuation invoked itself`). The row's second citation, "[PLDI 2026](https://cs.uwaterloo.ca/~yizhou/papers/multilexa-pldi2026.pdf)", is *Virtualizing Continuations* by Ma, Jung and Zhang, which describes **Lexa**, not Effekt; it should not be cited as a source for Effekt's mechanism. Its approach (virtual addresses for stack-allocated handlers, parallel multishot continuations) differs from Effekt's re-registration of stable prompts.
2. **`memory-concepts.md` §12.8 table, "Koka, Effekt JS backends use CPS-style translation"**: correct for Effekt (Core → CPS IR → JavaScript, trampolined; `docs/implementation.md`). Add that Effekt's JS runtime restores mutable state under multi-shot resumption with snapshottable arenas, not by copying.
3. No other page in this repository describes Effekt's memory model.

## Sources

All read 2026-12-20.

- Compiler, shallow clone of `main` at `7a76a63c9ad6d9ec516271c32644aa0a26d5207f`: <https://github.com/effekt-lang/effekt>. Read in full: `libraries/llvm/rts.ll` (the whole LLVM runtime), `libraries/llvm/panic.c`, `libraries/js/effekt_runtime.js`; read in part: `libraries/llvm/io.c` (header, generational handle table), `effekt/shared/src/main/scala/effekt/generator/llvm/Transformer.scala` (share/erase, consumers, erasers), `machine/Transformer.scala` (regions, `Alloc`, `Var`), `machine/Tree.scala`, `core/Tree.scala` (statement grammar); stdlib `ref.effekt`, `array.effekt` (signatures), `io.effekt`, `io/filesystem.effekt`, `io/promise.effekt`, `effekt.effekt` (numbers, `C` namespace); tests `examples/pos/string_append_reuse.effekt`, `resume_after_handler.effekt`, `examples/neg/lambdas/*`, `must_box_region`, `subtract_capture_region`.
- Language tour (`examples/tour/regions.effekt.md`, `captures.effekt.md`, `mutable-variables.effekt.md`, `ffi.effekt.md`, `IO.effekt.md`): <https://effekt-lang.org/tour>.
- Release notes v0.15–v0.89 (memory-related entries cited inline): <https://github.com/effekt-lang/effekt/releases>.
- Muhcu, Schuster, Steuwer, Brachthäuser, *Multiple Resumptions and Local Mutable State, Directly*, ICFP 2025 (<https://doi.org/10.1145/3747529>): abstract via Semantic Scholar; limitation and evaluation statements via a web search summary. Full text not accessible.
- Brachthäuser et al., *Effects, Capabilities, and Boxes*, OOPSLA 2022 (PDF in <https://github.com/se-tuebingen/oopsla-2022-artifact>): §4 (formal system), §5.2 (regions), footnote 6 (block placement).
- Tang et al., *Soundly Handling Linearity*, POPL 2024: <https://arxiv.org/abs/2307.09383>.
- Ma, Jung, Zhang, *Virtualizing Continuations*, PLDI 2026: abstract via Semantic Scholar (DOI 10.1145/3808289).
- Website "Language Evolution": <https://effekt-lang.org/evolution>.
- effekt-plots data: <https://github.com/effekt-lang/effekt-plots/tree/main/data/backends>.
- In this repository: [memory-concepts.md](../../memory-concepts.md), [Koka memory](../koka/memory.md).
