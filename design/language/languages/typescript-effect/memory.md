# TypeScript + effect: memory model

Every object in JavaScript is reached through a reference, has an identity, and is freed by a tracing garbage collector (a runtime that periodically finds every object still reachable from the program's roots and reclaims the rest). TypeScript adds nothing: its types are erased and say nothing about who owns, shares or frees a value. What exists for non-memory resources is a separate, explicit protocol: `using` / `Symbol.dispose` in the language, and `Scope` / `acquireRelease` / Layers in effect. Both release *resources*; neither frees memory, and neither stops a disposed value from still being used.

| | |
| --- | --- |
| Mechanism | Tracing GC in the engine (V8: generational, parallel scavenger + concurrent mark-compact; JavaScriptCore: concurrent, generational, non-moving mark-sweep) |
| Decided at | Run time. The spec never requires anything to be collected; the type checker decides nothing about memory |
| GC? | Yes, for everything: objects, closures, strings, promises, fibers, effect values |
| Reference counting? | Not in the language. Library-level RC exists: effect's `RcRef`/`RcMap` and the observer count on each memoized Layer; Cloudflare RPC stubs (`dup()` / dispose) |
| Annotations the programmer writes | None for memory. For resources: `using`, `await using`, `[Symbol.dispose]()`; in effect, `Scope` in the `R` channel and `acquireRelease` |
| What can go wrong at run time | Leaks through reachability (closures, caches, listeners, a forgotten `Map`), out-of-memory at a heap or isolate limit, GC pauses, use-after-dispose (logical, never memory-unsafe), `TypeError` on a detached `ArrayBuffer`, data races only on `SharedArrayBuffer`, stack overflow (`RangeError`) |

Terms used on this page are defined where first used; the cross-language glossary is [concepts.md](../../concepts.md#6-affine-and-linear-values). The type-level side of TypeScript is on [type-system.md](type-system.md#ownership-and-linearity), effect's runtime on [runtime.md](runtime.md#effects-runtime) and [effects.md](effects.md#4-scopes-and-resources).

Snippets are labelled **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page. No snippet was compiled or run.

---

## 1. The model in one example

A small effect program that reads a file, transforms it, and shares the result. Every value below is a heap object reached by reference; the comments say who releases what.

```ts
// (sketch)
const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem          // a service object, shared; lives as long as the Layer that built it
  const file = yield* fs.open("data.bin")          // Effect<File, PlatformError, Scope>: closed when the Scope closes
  const buf = new Uint8Array(1024)                 // an ArrayBuffer (off-heap bytes) + a view object, both GC'd
  const n = yield* file.read(buf)                  // fills buf in place; no copy
  const doubled = buf.subarray(0, n).map((b) => b * 2) // NEW Uint8Array: .map allocates
  const cache = HashMap.set(HashMap.empty(), "k", doubled) // persistent map: a new root node, nothing copied from `doubled`
  return cache                                     // `cache` escapes the scope; `file` does not (it is closed below)
})

Effect.runPromise(Effect.scoped(program).pipe(Effect.provide(NodeFileSystem.layer)))
// 1. scoped: a Scope is created; fs.open registers "close the handle" as a finalizer in it
// 2. the generator runs; every object is allocated in V8's young generation
// 3. the effect ends (success, failure or interruption) → the Scope closes → the handle is closed
// 4. the generator, buf, the File object: unreachable → reclaimed at some later GC, at an unspecified time
// 5. `cache` and `doubled` stay alive as long as the caller holds the resolved value
```

The two halves never meet. The Scope closed the file handle deterministically; the GC frees the `File` object whenever it likes, and nothing stops code that still holds `file` from calling `file.read` after step 3 (it would fail with a platform error, not crash).

---

## 2. Where values live

### As specified: primitives and objects

The language has primitives (number, bigint, string, boolean, symbol, undefined, null), which have no identity and compare by value, and objects, which have identity: `===` on two objects compares *which* object, never contents. There are no user-defined value types (a value type is one copied on assignment and compared by contents, like a C struct).

```ts
// (sketch)
const a = { x: 1 }
const b = { x: 1 }
a === b                       // false: two identities
const c = a; c.x = 2; a.x     // 2: assignment copies the reference, not the object
"ab" + "c" === "abc"          // true: strings are primitives, compared by value
```

The proposal that would have added deeply immutable, compare-by-value Records and Tuples (`#{ x: 1 } === #{ x: 1 }`) was withdrawn; its repository was archived on 2025-04-15. The Structs proposal (fixed-layout, sealed objects, plus `shared struct` for threads) is at Stage 2 ([§11](#11-concurrency)).

### As implemented in V8: tagged words, Smis and hidden classes

A V8 value is one machine word, *tagged* (low bits say whether it is a pointer). Small integers are stored in the word itself (a **Smi**, "small integer"); every other number is a separate heap object unless the compiler unboxes it.

```text
(real, v8.dev "Fast properties")
"integers are directly encoded as so called small integers (Smis) in place."
"Unlike Smis, floating point numbers are usually represented as full objects occupying several words."
"However, V8 stores raw doubles for pure double arrays to avoid memory and performance overhead."
```

An object's first field points to its **hidden class** (V8 calls it a Map: a shared descriptor of which properties exist and at which offset). Objects built with the same properties in the same order share one; adding a property moves the object to another. Properties live inside the object up to a size fixed at allocation, then in a separate "properties store", or in a dictionary if the object is used like a hash map.

```text
(real, v8.dev "Fast properties")
"Objects with the same structure (same properties in the same order) have the same HiddenClass"
"If more properties get added than there is space in the object, they are stored in the properties store."
"Since inline caches don't work with dictionary properties, the latter, are typically slower than fast properties."
```

**Pointer compression** (on in Chrome since 2020) stores each tagged field as a 32-bit offset from a 4 GB-aligned base, which halves pointer fields and caps a heap at 4 GB.

```text
(real, v8.dev "Pointer compression in V8")
"instead of storing 64-bit pointers we can store 32-bit offsets from some “base” address."
"We can also make Smis compressible by limiting the Smi payload to 31 bits and placing it to the lower 32 bits."
```

Stock Node.js builds do not enable it; Platformatic's `node-caged` images do, made possible by V8 "IsolateGroups" (one cage per isolate) (secondary source, [§16](#16-performance-evidence)).

### As implemented in JavaScriptCore: NaN-boxing

JSC packs every value into a 64-bit word by hiding pointers and integers inside the unused bit patterns of IEEE "not a number" doubles, so doubles are never boxed.

```text
(real, WebKit Source/JavaScriptCore/runtime/JSCJSValue.h)
 * The top 15-bits denote the type of the encoded JSValue:
 *     Pointer {  0000:PPPP:PPPP:PPPP
 *     Double  {         ...  FFFC:****:****:****
 *     Integer {  FFFE:0000:IIII:IIII
```

### The stack, and escape analysis

No JavaScript value is ever on the stack by specification. An optimizing compiler may still avoid the heap: **escape analysis** proves that an object never leaves a function (is never stored, returned or passed somewhere unknown) and then replaces it with its fields in registers (**scalar replacement**). The spec allows this explicitly, and allows the optimization to be visible through `WeakRef`:

```text
(real, ECMA-262 2027 draft, §9.9.3 Note 1)
"Optimizations such as dead variable elimination and scalar replacement on properties of non-escaping objects
whose identity is not observed are allowed. These optimizations are thus allowed to observably empty WeakRefs
that point to such objects."
```

TurboFan (V8's top tier) has done this for years; V8 v7.1 extended it to closure contexts ([§7](#7-closures)). Maglev (the mid tier, shipped in Chrome 117) gained an escape analysis behind `maglev_escape_analysis` (flag help text: "avoid inlined allocation of objects that cannot escape"), added March 2024; a bug in it was CVE-2024-9370. None of this is visible to, or controllable by, the programmer.

### The only layout control: `ArrayBuffer` and typed arrays

An `ArrayBuffer` is a block of raw bytes outside the object heap; `Uint8Array`, `Float64Array`, `DataView` are views onto it. This is the only place a JavaScript program chooses a memory layout, and it is untyped bytes.

```ts
// (sketch)
const buf = new ArrayBuffer(16, { maxByteLength: 64 })   // resizable (ES2024)
const f64 = new Float64Array(buf)                          // 2 doubles, unboxed
const u8 = new Uint8Array(buf, 8, 8)                       // aliases the second double's bytes
u8[7] = 0x7f; f64[1]                                       // the same memory, read two ways
```

### Where effect's values live

effect adds no allocation mechanism of its own: an `Effect` is a plain object describing a computation, a fiber is an object with an explicit `_stack` array of continuations ([runtime.md](runtime.md#a-fiber-is-an-interpreter-loop-with-an-operation-budget)), a `Chunk` is a tree of backings, a `HashMap` a tree of nodes ([runtime.md](runtime.md#persistent-collections-are-trees-with-caches)). All are GC'd heap objects.

---

## 3. Who frees, and when

### The collector, not the program

Nothing in a JavaScript program frees memory. The engine's collector reclaims what is unreachable, and the spec explicitly promises nothing:

```text
(real, ECMA-262 2027 draft, §9.9.1 and §9.9.2)
"This specification does not make any guarantees that any object or symbol will be garbage collected.
Objects or symbols which are not live may be released after long periods of time, or never at all."
"Liveness as defined here is undecidable. In practice, engines use conservative approximations such as reachability."
```

### V8: Orinoco

V8 splits the heap by age, on the **generational hypothesis** ("most objects die young"). New objects go into a small young generation collected by a **scavenger** (a copying collector: live objects are copied to an empty half and the old half is discarded wholesale), and survivors are promoted to the old generation, collected by **mark-compact** (mark everything reachable, sweep the rest into free lists, compact only fragmented pages).

```text
(real, v8.dev "Trash talk: the Orinoco garbage collector")
"V8 uses a ‘semi-space’ design for the young generation."
"This means that half of the total space is always empty, to allow for this evacuation step."
"Today, V8 uses parallel scavenging to distribute work across helper threads during the young generation GC."
"Major GC in V8 starts with concurrent marking."
"Concurrent marking happens entirely in the background while JavaScript is executing on the main thread."
```

**Parallel** means helper threads share the work during a pause; **incremental** means the main thread does the work in small slices; **concurrent** means helpers work while JavaScript keeps running. V8 uses all three. An alternative young-generation collector, **MinorMS** (minor mark-sweep: marks the young generation and promotes whole pages without copying), exists in the V8 source behind `v8_flags.minor_ms`; whether it is the default in current Chrome or Node was not verified (Andy Wingo's December 2023 reading of the code said Parallel Scavenge was still the default). V8 is also moving from precise roots to **conservative stack scanning** (treating any stack word that looks like a pointer as one, which pins that object in place) (Wingo, same post).

### What the compiler inserts

The programmer writes nothing, but the JIT emits two things around every allocation and pointer store:

| Inserted | What it does | Cost |
| --- | --- | --- |
| Bump-pointer allocation | Young-generation allocation is an add and a bounds check; the slow path triggers a scavenge | a few instructions |
| **Write barrier** | On a pointer store, record old→young pointers (so the scavenger need not trace the old generation) and, during concurrent marking, newly created references | a check per store; Maglev skips it for a freshly allocated object |
| Safepoints / stack maps | Let the collector find and update pointers held in registers and frames | none per operation |

```text
(real, v8.dev "Maglev")
"if we just allocated an object, we know it's a new object and we can skip expensive write barriers entirely."
```

### JavaScriptCore: Riptide

JSC's collector does not move objects. It is generational through **sticky mark bits** (an "eden" collection simply does not clear mark bits, so old objects count as already marked), concurrent, and scans the stack conservatively.

```text
(real, WebKit blog "Introducing Riptide", 2017)
"Our collector does not move objects."
"Quite simply, we don't clear any mark bits at the start of an eden collection."
"The collector scans the stack and registers conservatively".
```

### The heap limit

The limit is set by the embedder, not the program. Node exposes V8's flags; a Cloudflare Worker isolate gets 128 MB shared by every request it serves; a Lambda function gets 128–10,240 MB, and CPU scales with it.

```text
(real, Node.js CLI docs)
--max-old-space-size=SIZE (in MiB): "Sets the max memory size of V8's old memory section. As memory consumption
approaches the limit, V8 will spend more time on garbage collection in an effort to free unused memory."

(real, Cloudflare Workers limits)
"Each isolate can consume up to 128 MB of memory, including the JavaScript heap and WebAssembly allocations."
"This limit is per-isolate, not per-invocation. A single isolate can handle many concurrent requests."
"When an isolate exceeds 128 MB, the Workers runtime lets in-flight requests complete and creates a new isolate"

(real, AWS Lambda docs)
"You can configure memory between 128 MB and 10,240 MB in 1-MB increments. At 1,769 MB, a function has the
equivalent of one vCPU"
```

### What effect frees: nothing, but it closes

effect never frees memory either. What it adds is deterministic *release of resources* through `Scope`: a scope holds finalizers in a `Map` keyed by object, and closing it runs them in reverse insertion order, sequentially by default.

```ts
// (real, effect@4.2.0 src/internal/effect.ts, scopeCloseFinalizers, abridged)
const arr = Array.from(finalizers)
for (let i = arr.length - 1; i >= 0; i--) {
  const [key, finalizer] = arr[i]
  if (self.strategy === "sequential") {
    exits.push(yield* exit(runFinalizer(finalizer, exit_)))
  } else if (key !== parent) {
    fibers.push(forkUnsafe(parent, runFinalizer(finalizer, exit_), true, true, "inherit"))
  }
}
```

A child scope registers itself as one finalizer in its parent (`scopeForkUnsafe`), so scopes form a tree and closing a parent closes its children.

---

## 4. Static vs runtime: what is checked when

| Property | Compile time (TypeScript) | Run time | Not at all |
| --- | --- | --- | --- |
| Memory safety (no dangling pointer, no use-after-free of memory) | — | by construction: GC + bounds checks | — |
| Out-of-bounds typed-array access | — | reads `undefined`, writes are dropped | — |
| Every object eventually freed | — | — | ✓ (spec: "or never at all") |
| Resource released at scope end | — | `using` / `Scope` run disposers | forgetting `using` |
| No use after dispose | — | only if the resource checks a flag | ✓ |
| No use after transfer (`ArrayBuffer`) | — | `TypeError` / `byteLength === 0` | — |
| `readonly` respected | partly: direct writes rejected | — | through aliases ([type-system.md hole 8](type-system.md#soundness-and-holes)) |
| `Scope` provided before running | ✓ (`Scope` in `R` blocks `runPromise`) | — | that the resource does not escape the scope |
| Data-race freedom | — | ordinary objects cannot be shared across threads | on `SharedArrayBuffer` |
| Unique ownership / linearity | — | — | ✓ |
| Hash/equality caches stay valid | — | — | mutation after first hash ([runtime.md](runtime.md#hashes-and-equality-are-cached)) |

---

## 5. Aliasing, sharing and mutation

**Aliasing** means two names referring to the same object, so a write through one is seen through the other. In JavaScript every non-primitive assignment, argument and return creates an alias; there is no copy unless the code asks for one (`structuredClone`, spread, `.slice()`).

### `readonly` is a view, not a guarantee

TypeScript's `readonly` and `ReadonlyArray<T>` remove the mutating members from one *view* of an object. The same object can be held by a mutable alias, and a readonly view converts to a mutable one by plain assignment for properties (hole 8) or by a cast for arrays.

```ts
// (sketch)
const xs: number[] = [1, 2, 3]
const view: ReadonlyArray<number> = xs   // ✓ no copy
xs.push(4)
view.length                              // 4: the "readonly" array changed
view.push(5)                             // ✗ 2339 Property 'push' does not exist on type 'readonly number[]'
const back: number[] = view              // ✗ 4104 The type 'readonly number[]' is 'readonly' and cannot be assigned to the mutable type 'number[]'
const back2 = view as number[]           // ✓ cast
```

The diagnostic texts are from the checker's message table (`typescript@6.0.3/lib/typescript.js`, codes 2339 and 4104); the instantiated wording above is filled in by hand. `Object.freeze` is the run-time counterpart, and it is shallow.

### effect's immutable APIs alias their inputs

effect's data types are typed `readonly` throughout, and several constructors deliberately share the caller's array instead of copying it. The type says "immutable"; the memory says "shared".

```ts
// (real, effect@4.2.0 src/Stream.ts)
export const fromArray = <A>(array: ReadonlyArray<A>): Stream<A> =>
  Arr.isReadonlyArrayNonEmpty(array) ? fromChannel(Channel.succeed(array)) : empty

// (real, effect@4.2.0 src/Chunk.ts, doc of fromIterable)
// "Array inputs are copied, so later changes to the array do not affect the chunk.
//  Use fromArrayUnsafe to wrap an array without copying."

// (sketch) what that permits
const arr = [1, 2, 3]
const s = Stream.fromArray(arr)   // the stream's one chunk IS `arr`
arr[0] = 99                       // runs later see 99
```

In v4 a `Stream<A>` is a channel of `NonEmptyReadonlyArray<A>` chunks (`DefaultChunkSize` 4096), plain arrays, not `Chunk` values.

The third aliasing trap is hashing: `Hash.hash` caches each object's hash in a `WeakMap` on first use, so mutating an object after it went into a `HashSet` silently breaks the set ([runtime.md](runtime.md#hashes-and-equality-are-cached)).

### In-place update of immutable values: structural sharing and transients

effect's `HashMap` is a **HAMT** (hash array mapped trie: a tree indexed by successive bits of the key's hash). `set` copies only the nodes on the path from the root to the changed leaf and shares every other node with the old map, which is **structural sharing**. `HashMap.mutate` opens a **transient**: a temporary editable copy whose new nodes carry an edit number, so further writes inside the same `mutate` update those nodes in place.

```ts
// (real, effect@4.2.0 src/internal/hashMap.ts, setHash, abridged)
const edit = impl._editable ? impl._edit : NaN            // NaN never matches a node's edit number
const newRoot = impl._root.set(edit, 0, hash | 0, key, value, added)
if (impl._editable) { impl._root = newRoot; if (added.value) impl._size++; return self }   // in place
if (impl._root === newRoot) return self
return new HashMapImpl(false, impl._edit, newRoot, impl._size + (added.value ? 1 : 0))      // path copy
```

This is the GC-language substitute for what a language with uniqueness types does statically: here the "unique" region is a runtime flag (`_editable`) scoped to one callback, and nothing stops the callback from leaking the editable map.

### Deliberately mutable cells

`MutableRef`, `MutableHashMap`, `MutableHashSet` and `MutableList` are effect's synchronous, in-place structures; `Ref` is the effectful one. None copies what you store in it.

```ts
// (real, effect@4.2.0 src/MutableRef.ts, module doc)
// "Unlike `Ref`, its operations are synchronous and update the same object in place."

// (sketch) a Ref holding a mutable array is a shared array
const ref = yield* Ref.make<number[]>([])
const xs = yield* Ref.get(ref)
xs.push(1)                        // Ref's contents changed without Ref.set
```

---

## 6. Linearity, affinity, uniqueness in the types

None. A **linear** value must be used exactly once, an **affine** one at most once, a **unique** one has no other alias ([concepts.md](../../concepts.md#6-affine-and-linear-values)). TypeScript has no way to say any of these, because its types describe the shape of a value at a point, never how many references to it exist or whether one has been used up.

### What can be expressed

| Want | TypeScript tool | Why it falls short |
| --- | --- | --- |
| "Don't mutate this" | `readonly`, `ReadonlyArray`, `as const` | a view; aliases and casts bypass it (§5) |
| "This is a distinct kind of thing" | brands (`string & Brand<"UserId">`) | says nothing about how many copies exist ([type-system.md](type-system.md#branded-and-nominal-patterns)) |
| "After this call, the value is in another state" | `asserts this is T` | narrows only; one variable at a time; other aliases keep the old type |
| "Use this once" | none | variables can always be read again |
| "Release before scope end" | `using` | runtime protocol; the type checks only that `[Symbol.dispose]` exists |

### Typestate by assertion signatures, and how aliasing breaks it

A **typestate** is a type that changes as operations are performed (a file goes from `Open` to `Closed`). TypeScript's maintainers point to assertion signatures as the nearest feature:

```ts
// (real, RyanCavanaugh, microsoft/TypeScript#41339 "Add Session types")
interface RoundStart {
    bet(): asserts this is RoundFinished;
    pass(): asserts this is RoundFinished;
    fold(): asserts this is GameFinished;
}
const g: PokerGame = new PokerGame();
g.bet();
// Not legal if moved above prior line
g.nextRound();
```

It cannot work as a linearity check, because narrowing belongs to the variable, not the object, and it can only add information, never take it away (jcalz in the same thread: "Assertion methods only narrow… You can't use them to widen or otherwise modify types").

```ts
// (sketch)
declare class Handle { close(): asserts this is Closed; read(): string }
interface Closed { readonly closed: true }

const h = new Handle()
const alias = h
h.close()          // h: Handle & Closed
alias.read()       // ✓ compiles: `alias` was never narrowed
h.read()           // ✓ compiles too: Handle & Closed still has read()
```

Proposals for argument types that change at a call site (`-> stream is Stream<'read'>`, #57424) were closed as duplicates of #41339, which has been open with "Awaiting More Feedback" since 2020.

### Tokens and `never`

A common attempt is a capability token passed in and returned, with the old one typed so it cannot be reused. TypeScript cannot invalidate the old binding: `const` bindings stay readable forever, and nothing forbids passing the same token twice.

```ts
// (sketch)
declare const used: unique symbol
type Token<S extends string> = { readonly state: S; readonly [used]?: never }
declare function write(t: Token<"open">, s: string): Token<"open">
declare function close(t: Token<"open">): Token<"closed">

const t0 = open()
const t1 = close(t0)
write(t0, "x")     // ✓ compiles: t0 is still Token<"open">
```

### effect: `R` is a capability set, not a linear one

effect's `R` channel tracks which services an effect needs ([type-system.md](type-system.md#r-is-a-capability-set)). A service can be yielded any number of times, captured in a closure, and stored, so `R` is an upper bound on what code may touch, not an ownership discipline. `Scope` in `R` is the closest thing to a **region** (a lifetime that bounds a set of allocations): the type forces a scope to exist before the effect can run, but the value acquired in it can escape.

```ts
// (sketch)
const leaked = Effect.scoped(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    return yield* fs.open("data.bin")   // Effect<File, PlatformError, never> after scoped: compiles
  }),
)
// the File is returned after its scope closed the handle; every later read fails at run time
```

A language with regions (Rust lifetimes, Cyclone, OCaml's local mode) rejects this program; TypeScript and effect accept it.

---

## 7. Closures

A closure captures **bindings** (variables), not values: it sees later assignments, and it keeps every captured variable alive as long as the closure is reachable. V8 allocates one **context** object per scope that has captured variables, shared by all closures created in that scope.

```ts
// (sketch)
let n = 0
const inc = () => ++n
const get = () => n
inc(); get()        // 1: both closures share the one context holding `n`
```

### Shared contexts retain more than you named

Because one context serves every closure in a scope, a closure that uses nothing big can keep a big value alive if a sibling closure mentions it. This was found in production at Meteor in 2013; whether current V8 still shares contexts this way was not re-verified.

```js
// (real, abridged: David Glasser, "A surprising JavaScript memory leak found at Meteor", 2013)
var theThing = null
var replaceThing = function () {
  var originalThing = theThing
  var unused = function () { if (originalThing) console.log("hi") }   // mentions originalThing
  theThing = {
    longStr: new Array(1000000).join("*"),
    someMethod: function () { console.log(someMessage) },             // shares unused's context
  }
}
setInterval(replaceThing, 1000)   // each theThing keeps the previous one alive
```

### When the context disappears

If the closure does not escape, TurboFan can remove the context entirely.

```js
// (real, v8.dev "V8 release v7.1")
function mapAdd(a, x) {
  return a.map(y => y + x);
}
// "can now fully elide the context allocation of `x`, yielding an improvement of up to 40% in some cases."
```

### Calling, copying, sending

| Question | Answer |
| --- | --- |
| Can a closure be called twice? | Always; there is no notion of a one-shot function in the types |
| Can it be copied? | Only the reference; both copies share the context |
| Can it be sent to another thread or isolate? | No: functions are not structured-cloneable (`postMessage` throws `DataCloneError`); bundlers ship *code* by module instead ([metaprogramming.md](metaprogramming.md#code-as-data-functionprototypetostring)) |
| effect values | An `Effect` is a reusable description: running it twice runs the computation twice. A generator inside `Effect.gen` is created fresh per run, and each generator is one-shot ([metaprogramming.md](metaprogramming.md#generators-as-do-notation)) |

---

## 8. Cyclic and shared data

### Cycles are free

A tracing collector reclaims unreachable cycles, so parent pointers, doubly linked lists and graphs need no special handling.

```ts
// (sketch)
type Node = { value: number; parent?: Node; children: Node[] }
const root: Node = { value: 0, children: [] }
const child: Node = { value: 1, parent: root, children: [] }
root.children.push(child)
// drop `root` and `child`: the cycle is unreachable and will be collected
```

### Weak tables for metadata

`WeakMap` keys are held weakly: an entry disappears when its key is otherwise unreachable, and the value is kept alive only through its key (an **ephemeron**). This is how JavaScript attaches data to objects it does not own, and how effect caches hashes.

```ts
// (real, effect@4.2.0 src/Hash.ts, abridged; see runtime.md)
const cached = hashCache.get(self)
if (cached !== undefined) return cached
/* … compute h … */
hashCache.set(self, h)
```

`WeakRef` and `FinalizationRegistry` give weak references and post-mortem callbacks, with deliberately weak guarantees: a target seen in a job stays alive until the job ends, and a callback may never run.

```text
(real, MDN WeakRef, "Notes on WeakRefs")
"that target object will not be reclaimed until the end of the current JavaScript job … you can only "see" an
object get reclaimed between turns of the event loop."
"A WeakRef might never return undefined from deref, even if nothing strongly holds the target"

(real, MDN FinalizationRegistry)
"A conforming JavaScript implementation, even one that does garbage collection, is not required to call cleanup
callbacks."
```

### Cycles across two heaps are not collected

The GC sees one heap. As soon as memory lives elsewhere (Wasm linear memory, another isolate, a remote object), a cycle through it is invisible and leaks unless someone releases it explicitly.

```text
(real, v8.dev "A new way to bring garbage collected programming languages efficiently to WebAssembly")
"there is no way to have bidirectional links between Wasm and JS that allow cycles to be collected in a
fine-grained manner" … "links back to the Wasm can only refer to the entire Wasm instance as a single big object"

(real, Cloudflare Workers RPC lifecycle)
"As long as the stub still exists on the client, the corresponding object on the server cannot be garbage collected."
```

Cloudflare's answer is manual reference counting with `using` on every RPC result, `dup()` to keep a stub, and automatic disposal when the request ends ([§9](#9-resources-that-are-not-memory)).

### Shared immutable data

Sharing is the default: any number of references to one object cost nothing. effect's persistent `HashMap`, `HashSet` and `Chunk` make sharing safe by never mutating after construction (outside `mutate`), and share structure between versions (§5).

---

## 9. Resources that are not memory

### `using` and `Symbol.dispose` (ECMAScript)

A `using` declaration calls the value's `[Symbol.dispose]()` when the enclosing block exits, normally or by exception, in reverse declaration order. `await using` awaits `[Symbol.asyncDispose]()`. `DisposableStack` collects disposers by hand; `SuppressedError` keeps both the body's error and the disposer's.

```ts
// (real, TypeScript 5.2 release notes)
class TempFile implements Disposable {
    #path: string;
    #handle: number;
    constructor(path: string) {
        this.#path = path;
        this.#handle = fs.openSync(path, "w+");
    }
    [Symbol.dispose]() {
        fs.closeSync(this.#handle);
        fs.unlinkSync(this.#path);
    }
}

export function doSomeWork() {
    using file = new TempFile(".some_temp_file");
    // use file...
    if (someCondition()) {
        return;
    }
}
```

Status as of 2026-12: TypeScript has compiled `using` since 5.2 (2023), with a `Symbol.dispose` polyfill and `lib: ["esnext.disposable"]` on older targets. TC39 lists Explicit Resource Management among finished (Stage 4) proposals with expected publication year 2027, and `DisposableStack` is in the ES2027 draft (§27.3); the proposal's own README still says Stage 3. MDN marks `using` "Baseline 2026, newly available" since December 2026.

Disposal is a protocol, not ownership. The binding can escape through a closure, and the spec only asks disposers to be idempotent ("this requirement is not enforced", ES2027 draft §27.2):

```js
// (real, MDN "using")
function example() {
  using resource = new Resource();
  return () => resource.getValue();
}
// "if you call example()(), you will always execute getValue on a resource that's already disposed"
```

A missing disposer is a type error in TypeScript:

```text
(real, typescript@6.0.3 diagnostic table)
2850: The initializer of a 'using' declaration must be either an object with a '[Symbol.dispose]()' method, or be 'null' or 'undefined'.
2851: The initializer of an 'await using' declaration must be either an object with a '[Symbol.asyncDispose]()' or '[Symbol.dispose]()' method, or be 'null' or 'undefined'.
```

### effect: `Scope`, `acquireRelease`, finalizers

effect's resource model predates `using` and is more general: a finalizer receives the `Exit` (so it can roll back on failure), acquisition is uninterruptible, and a scope can outlive a lexical block (a Layer's scope lives as long as the services it built). Details are on [effects.md](effects.md#4-scopes-and-resources).

```ts
// (real, effect@4.2.0 src/internal/effect.ts)
export const acquireRelease = <A, E, R, R2>(
  acquire: Effect.Effect<A, E, R>,
  release: (a: A, exit: Exit.Exit<unknown, unknown>) => Effect.Effect<unknown, never, R2>,
  options?: { readonly interruptible?: boolean }
): Effect.Effect<A, E, R | R2 | Scope.Scope> =>
  contextWith((context: Context.Context<R2>) =>
    uninterruptibleMask((restore) =>
      flatMap(scope, (scope) =>
        tap(options?.interruptible ? restore(acquire) : acquire,
          (a) => scopeAddFinalizerExit(scope, (exit) => provideContext(release(a, exit), context))))))

// bridging to the language protocol
export const acquireDisposable = <A extends AsyncDisposable | Disposable, E, R>(acquire: Effect.Effect<A, E, R>) =>
  acquireRelease(acquire, (resource) =>
    hasProperty(resource, Symbol.asyncDispose)
      ? promise(() => resource[Symbol.asyncDispose]())
      : sync(() => resource[Symbol.dispose]()))
```

`ManagedRuntime` also implements `[Symbol.asyncDispose]`, so `await using runtime = ManagedRuntime.make(layer)` disposes it.

### Layers are reference counted

Each memoized Layer build is an entry with an observer count. Every scope that uses the Layer increments it and registers a finalizer; the last finalizer to run removes the entry and closes the Layer's own scope. This is reference counting of resources, done at run time by the library.

```ts
// (real, effect@4.2.0 src/Layer.ts, makeMemoMapEntry, abridged)
finalizer: (exit) =>
  internalEffect.suspend(() => {
    if (--entry.observers > 0) return internalEffect.void
    memoMap.map.delete(layer)
    return Scope.close(entry.scope, exit)
  })
```

`RcRef` exposes the same pattern for any scoped resource: "finalizes it when the final borrowing scope closes unless an idle timeout keeps it available" (module doc).

### On error and on interruption

| Event | `using` | effect `Scope` |
| --- | --- | --- |
| Normal exit | disposers run, reverse order | finalizers run with `Exit.Success`, reverse order |
| Exception / typed failure | disposers run; errors chained in `SuppressedError` | finalizers run with the `Exit.Failure`; finalizer failures are combined into the cause |
| Fiber interruption | n/a | finalizers run, uninterruptibly |
| Process killed / isolate evicted | nothing runs | nothing runs: Workers have no teardown hook; Lambda gets a best-effort 500 ms on `SIGTERM` ([runtime.md](runtime.md#hosts-close-scopes-differently)) |

### A trap: `try/finally` and `using` inside `Effect.gen`

When an effect yielded inside `Effect.gen` fails or is interrupted, the fiber unwinds its continuation stack and **drops** the generator without calling its `return()` or `throw()`. JavaScript `finally` blocks and `using` declarations inside the generator body therefore do not run on that path; only effect finalizers do. This is read from the source and was not run.

```ts
// (real, effect@4.2.0 src/internal/effect.ts, the Iterator primitive behind Effect.gen: only a success continuation)
[contA](this: any, value, fiber) {
  const iter = this.iterator
  while (true) {
    const state = iter.next(value)
    if (state.done) return fiber.succeedWith(state.value)
    if (!effectIsExit(state.value)) { fiber._stack.push(this); return state.value }
    else if (state.value._tag === "Failure") return state.value   // the generator is abandoned here
    value = state.value.value
  }
}

// FiberImpl.getCont pops frames until one has the needed continuation; frames without it are discarded.

// (sketch) consequence
Effect.gen(function* () {
  using tmp = new TempFile("x")       // disposed on success…
  yield* Effect.fail("boom")          // …but not here: the generator is dropped, not closed
})
```

### `FinalizationRegistry` is not a resource mechanism

Because cleanup callbacks may never run, MDN: "Developers shouldn't rely on cleanup callbacks for essential program logic." wasm-bindgen nevertheless uses it as a safety net for Rust memory behind JS objects ([§15](#15-other-targets)).

---

## 10. Effects, continuations and async

### Promises and async functions

An `async` function's suspended frame is a heap object kept alive by whatever holds the pending promise; a promise that never settles keeps its reaction closures alive as long as the promise is reachable. There is no cancellation in the language: `AbortSignal` is a cooperative host API.

### Generators are one-shot continuations

A **continuation** is "the rest of the computation" captured as a value; **multi-shot** means it can be resumed more than once. A JavaScript generator is a one-shot continuation on the heap: it cannot be cloned, so it cannot be resumed twice from the same point. effect's do-notation inherits this ([metaprogramming.md](metaprogramming.md#generators-as-do-notation)): to "resume twice", effect re-runs the whole `Effect` value from the start, which creates a fresh generator.

```ts
// (sketch)
function* g() { const x = yield 1; return x }
const it = g()
it.next()        // { value: 1, done: false }
it.next(10)      // { value: 10, done: true }
it.next(20)      // { value: undefined, done: true }: the continuation is used up
```

### Fibers keep their stack on the heap

An effect fiber evaluates primitives in a loop and pushes continuations onto its own `_stack` array ([runtime.md](runtime.md#a-fiber-is-an-interpreter-loop-with-an-operation-budget)). So deep `flatMap` chains grow a heap array, not the JavaScript call stack, and a suspended fiber is just an object; thousands of them cost only their reachable state. Reading the loop suggests `Effect.gen` with a long synchronous chain of yields does not overflow the JS stack, but this was not tested.

### Cancellation releases resources, not memory

Interrupting a fiber runs its finalizers and the finalizers of its children (structured concurrency, [effects.md](effects.md#3-fibers-and-structured-concurrency)). The interrupted fiber's memory is reclaimed by the GC once nothing references the fiber. A fiber forked with `forkDetach` that waits forever on a `Deferred` nobody completes is a leak: it stays reachable from the global scope.

```ts
// (sketch)
const d = yield* Deferred.make<number>()
yield* Effect.forkDetach(Deferred.await(d))   // never completed, never interrupted: lives for the process
```

---

## 11. Concurrency

### One heap per agent; messages copy or move

An **agent** is a thread of JavaScript execution (the main thread, a Worker, a Node worker thread) with its own heap. Ordinary objects can never be shared between agents. `postMessage` sends a **structured clone** (a deep copy) by default; listing an `ArrayBuffer` in the transfer list **moves** it instead: the bytes change owner without copying and the sender's buffer is **detached** (emptied, unusable). This is the one place JavaScript has move semantics, and the check happens at run time.

```js
// (real, MDN "Transferable objects")
const uInt8Array = new Uint8Array(1024 * 1024 * 8).map((v, i) => i);
console.log(uInt8Array.byteLength); // 8388608

worker.postMessage(uInt8Array, [uInt8Array.buffer]);
console.log(uInt8Array.byteLength); // 0
```

The same move without threads, in ES2024:

```js
// (real, MDN ArrayBuffer.prototype.transfer)
const buffer = new ArrayBuffer(8);
const buffer2 = buffer.transfer();
console.log(buffer.detached); // true
buffer.transfer(); // TypeError: Cannot perform ArrayBuffer.prototype.transfer on a detached ArrayBuffer
```

`MessagePort`, streams, `ImageBitmap`, `OffscreenCanvas` and others are transferable too.

### `SharedArrayBuffer` and Atomics

A `SharedArrayBuffer` is the one shared mutable memory: cloning it gives the receiver a new object over the *same* bytes. On the web it requires cross-origin isolation (COOP/COEP headers). It cannot shrink, only grow.

```js
// (real, MDN SharedArrayBuffer)
const sab = new SharedArrayBuffer(1024);
worker.postMessage(sab);
```

The spec defines a memory model for it: `Atomics` operations are sequentially consistent, plain accesses are unordered, and a program with no data races behaves as if steps were interleaved. A race is not undefined behaviour in the C sense; it can produce surprising values but not break the engine.

```text
(real, ECMA-262 2027 draft, §29.1, §29.10, §29.11)
"Atomic accesses are sequentially consistent … Non-atomic accesses do not have a strict total ordering"
"No orderings weaker than sequentially consistent and stronger than unordered, such as release-acquire, are supported."
"The memory model guarantees sequential consistency of all events for data race free programs."
"if memory is treated as strongly typed the racing accesses will not “tear” (bits of their values will not be mixed)."
```

The Structs proposal (Stage 2) would add `shared struct` objects that can be sent to another agent without copying (fields may hold only primitives or other shared structs), plus `Atomics.Mutex` whose lock token works with `using`.

### effect fibers: concurrency without parallelism

All fibers of one effect runtime run on one JavaScript thread, cooperatively, yielding every 2048 operations or at async boundaries. So there are no data races on ordinary objects, and `Ref` is atomic simply because nothing else runs during its update. Logical races remain at every `yield*` that can suspend (the classic read-modify-write across an await); `Ref.update`, `SynchronizedRef` and STM (`TxRef`) exist for that ([effects.md](effects.md#9-state-and-coordination)). effect has no API over `SharedArrayBuffer`; parallelism means separate Workers or processes with messages.

### Isolates on the server

A Cloudflare Worker isolate serves many requests on one event loop, sharing one 128 MB heap, so module-level state is shared between concurrent requests and survives until the isolate is evicted (Cloudflare: "it is generally advised that you not store mutable state in your global scope"). This repo's rule follows from it: Layers are built once per isolate, and disposable resources (sockets, pools) are acquired per request in a request `Scope` ([runtime.md](runtime.md#hosts-close-scopes-differently)).

---

## 12. Escape hatches

JavaScript has no raw pointers, no manual `free`, and no unsafe block. The escape hatches are all about bytes or about leaving JavaScript.

| Hatch | What it gives | What it risks |
| --- | --- | --- |
| `ArrayBuffer` / `DataView` / typed arrays | manual layout, unboxed numbers, a hand-rolled allocator over bytes | logic bugs only; bounds are checked |
| `Buffer.allocUnsafe` (Node) | uninitialized memory from a shared 64 KiB pool | reading stale data; `buf.buffer` is the pool, not your bytes |
| `WebAssembly.Memory` | a linear memory you manage yourself (malloc/free inside Wasm) | leaks and use-after-free *inside* Wasm memory; views detach on `grow` |
| Native addons (Node-API), host objects | memory outside the JS heap | the GC only sees a small wrapper, so it underestimates pressure |
| `--expose-gc`, `global.gc()` | force a collection (testing) | not available in production hosts |
| effect `*Unsafe` APIs (`Chunk.fromArrayUnsafe`, `runSync`, `fiber.interruptUnsafe`) | skip a copy or a fiber | aliasing, bypassing structured concurrency |

```js
// (real, Node.js Buffer docs)
const buf = Buffer.allocUnsafe(10);
console.log(buf);
// Prints (contents may vary): <Buffer a0 8b 28 3f 01 00 00 00 50 32>

// "allocations less than Buffer.poolSize >>> 1 (32KiB when default poolSize is used) are sliced from a single
//  pre-allocated Buffer." (Buffer.poolSize default 65536 since v26.3.0)
```

```js
// (real, MDN WebAssembly.Memory.prototype.grow)
const memory = new WebAssembly.Memory({ initial: 1 });
const oldMemoryView = new Uint8Array(memory.buffer);
memory.grow(1);
console.log(oldMemoryView); // Uint8Array []   "Every call to grow will detach any references to the old buffer, even for grow(0)!"
```

---

## 13. What can still go wrong

| Failure | Possible? | Ruled out by / caused by |
| --- | --- | --- |
| Use-after-free of memory | No | GC: an object reachable from code is never freed |
| Double free | No | no `free` |
| Use-after-dispose / use-after-close | Yes | `using` and `Scope` release resources but leave the object reachable (§6, §9) |
| Use-after-transfer | Caught at run time | detached `ArrayBuffer`: `byteLength` 0, `TypeError` on operations |
| Leaks | Yes, common | anything reachable stays: module-level `Map`s, listeners, closure contexts (§7), detached fibers (§10), cross-heap cycles (§8), Layers built by factories ([effects.md](effects.md#memoization-is-by-reference)) |
| Out of memory | Yes | heap limit (`--max-old-space-size`), 128 MB per Worker isolate (then a new isolate, error 1102), Lambda's configured size; 4 GB cap per cage with pointer compression |
| Stack overflow | Yes | deep plain recursion: `RangeError: Maximum call stack size exceeded`; effect fibers trampoline on a heap stack instead |
| GC pauses | Yes, short | mostly concurrent marking; parallel scavenges; JSC "remaining pauses tend to be 1 ms or less" (Riptide post, 2017) |
| Fragmentation | Mostly no | V8 compacts fragmented pages; JSC does not move objects; Wasm linear memory can fragment |
| Data races | Only on `SharedArrayBuffer` | no other shared memory; races there are defined, not UB |
| Silent corruption of hash structures | Yes | mutating an object after effect cached its hash (§5) |
| Finalizers not run | Yes | process kill, isolate eviction; `FinalizationRegistry` may never call back |

---

## 14. Proofs and erasure

n/a for TypeScript: there is no prover, and the type checker knows nothing about memory, lifetimes or aliasing. Types are erased before run time ([type-system.md](type-system.md#soundness-and-holes)).

This repo's verifier (`crates/symbolic`, [runtime.md](runtime.md#the-native-verifier-reads-source-not-values)) chose not to model identity at all: "Whether two objects are one and the same is not followed … reported as code that was not run." So aliasing is precisely the part of the JavaScript memory model it treats as out of scope, which is consistent with how hard the semantics above (identity, mutation through aliases, caches keyed by identity) are to reason about.

---

## 15. Other targets

TypeScript targets only JavaScript, so this section is about the reverse question: what happens to a memory model when a language compiles **to** a JavaScript host.

### A GC language on JS: reuse the host GC

Compiling to JavaScript objects (Scala.js, ReScript, PureScript, Elm, Gleam, ClojureScript) inherits everything on this page for free: cycles are collected, closures are JS closures, and identity is JS identity (in safe PureScript identity is not observable at all, only through the FFI or `unsafe-reference`: [PureScript memory](../purescript/memory.md#5-aliasing-sharing-and-mutation)). Value types become objects or are flattened by the compiler.

### A GC language on Wasm: WasmGC

WasmGC lets Wasm code allocate structs and arrays that the host's GC manages, including references between JS and Wasm objects.

```text
(real, v8.dev "A new way to bring garbage collected programming languages efficiently to WebAssembly", 2023)
"Those objects are managed by the Wasm VM's own GC implementation"
"only WasmGC can handle stack references without overhead"
"we can have proper references from Wasm to JavaScript and back"
```

The same post lists Dart, Java (J2Wasm), Kotlin, OCaml (wasm_of_ocaml) and Scheme (Hoot) as WasmGC toolchains, and that Chrome 119 shipped it.

### A non-GC language on a JS host: linear memory plus a handle per object

A language with ownership or manual memory (C, Rust, Zig) compiles to Wasm **linear memory**: one resizable `ArrayBuffer` in which the program runs its own allocator (`dlmalloc` "requires 6K", per the WasmGC post). From JavaScript's side, every object the program exports is a small JS wrapper holding an integer address into that buffer. Three consequences follow.

| Consequence | Why |
| --- | --- |
| Ownership ends at the boundary | the JS side can copy the wrapper freely, so a "unique" value has unlimited aliases in JS |
| JS must call `free()` or the Wasm memory leaks | the host GC frees the wrapper, never the bytes behind it |
| Cycles through JS are not collected | "links back to the Wasm can only refer to the entire Wasm instance" (WasmGC post, §8) |

Rust's `wasm-bindgen` papers over this with both mechanisms on this page: it registers each wrapper in a `FinalizationRegistry` ("By default wasm-bindgen does use the TC39 weak references proposal if support is detected"), and generated classes carry `[Symbol.dispose]` (added experimentally in 0.2.94, 2024; reported on every exported class by 0.2.120 in downstream projects, not checked in the changelog). Its docs claim the registry "will ensure that all memory is cleaned up", which the ECMAScript spec does not promise (§8).

```ts
// (sketch) what consuming a Rust-owned value looks like from TypeScript
using parser = new WasmParser(input)   // [Symbol.dispose] → frees the Rust allocation
const ast = parser.parse()             // `ast` may itself be another wrapper to dispose
```

A non-GC language that targets plain JavaScript (not Wasm) has the opposite problem: its `free` has nothing to do, so deterministic destruction becomes a call to the resource's `[Symbol.dispose]` (or effect's finalizers), and its ownership checks still hold for code it compiled but not for values handed to JavaScript callers.

---

## 16. Performance evidence

All numbers are the vendors' own measurements, on their benchmarks and hardware; none was reproduced.

| Claim | Number | Source | Trust |
| --- | --- | --- | --- |
| Pointer compression shrinks the V8 heap | "up to 43%"; Chrome renderer memory "up to 20%" on desktop | v8.dev "Pointer compression in V8" (2020) | vendor, "up to" |
| Tagged values share of the heap | "around 70% of the V8 heap" | same | vendor |
| Parallel scavenger | young-gen main-thread GC time cut "by about 20%–50%, depending on the workload" | v8.dev "Trash talk" (2019) | vendor |
| Concurrent marking/sweeping | pause times "reduced … in heavy WebGL games by up to 50%" | same | vendor, "up to" |
| Idle-time GC | "can reduce Gmail's JavaScript heap memory by 45% when it is idle" | same | vendor, one app |
| Closure context elision | "up to 40% in some cases" | v8.dev v7.1 release (2018) | vendor microbenchmarks |
| Riptide pauses | JetStream splay-latency 5×; pauses ">10 ms" → "below 3 ms"; barrier "about 5% during GC and 0% when not GCing" | WebKit blog (2017) | vendor, 2017 hardware |
| Maglev compile speed | "roughly 10x slower than Sparkplug, and 10x faster than TurboFan" | v8.dev "Maglev" (2023) | vendor |
| Pointer compression in Node | ~50% less memory, 2–4% higher average latency, P99 7% better | Platformatic blog (2026), via search summary | secondary, not read in full |
| effect runtime overhead vs Promises | not found | — | no primary measurement located |

---

## 17. What it costs the programmer

### Memory: almost nothing to write, little to control

There are no lifetimes, owners or free calls to write, and no borrow-checker errors to read. The cost moves to run time and to discipline: leaks are found with heap snapshots, not compiler errors; layout is controllable only through typed arrays; allocation is controllable only by not allocating (reusing buffers, avoiding closures in hot loops), and whether an allocation was removed depends on the JIT tier.

### Resources: two systems, both opt-in

The checker complains only when a `using` initializer has no disposer, or when an effect with `Scope` in `R` is run without one:

```text
(real, typescript@6.0.3 diagnostic table)
2850: The initializer of a 'using' declaration must be either an object with a '[Symbol.dispose]()' method, or be 'null' or 'undefined'.
2540: Cannot assign to '{0}' because it is a read-only property.
2345 (effect, from type-system.md): runSync(program) where R is not never
```

Nothing complains when a disposable is created without `using`, when a resource escapes its scope, or when a closed handle is used.

### Patterns that are awkward or impossible

| Pattern | Status |
| --- | --- |
| "This value can be used once" (tokens, one-shot callbacks, nonces) | impossible in types; enforced by a runtime flag |
| "This function consumes its argument" (move) | only for `ArrayBuffer` via `transfer`, checked at run time |
| "No other alias exists, so mutate in place" | impossible to state; effect uses a runtime `_editable` flag inside `mutate` |
| Value types / unboxed records | impossible; typed arrays of numbers only |
| Deterministic destruction of memory | impossible; only of resources |
| Sharing objects across threads | impossible today (Structs proposal Stage 2); bytes only, via `SharedArrayBuffer` |
| Cleanup in `Effect.gen` with `try/finally` | does not run on failure (§9); use `acquireRelease` / `ensuring` |

---

## 18. Rosetta: six small tasks

### 1. In-place map

Typed arrays and plain arrays are mutable, so in-place update is a loop; nothing proves the array is uniquely held.

```ts
// (sketch)
function doubleInPlace(xs: number[]): void {
  for (let i = 0; i < xs.length; i++) xs[i] *= 2   // no allocation; every alias sees the change
}
const a = [1, 2, 3]
const alias = a
doubleInPlace(a)        // alias is now [2, 4, 6] too
a.map((x) => x * 2)     // by contrast: allocates a new array
```

With effect's immutable `Chunk` the closest is `Chunk.map`, which allocates; for `HashMap`, `HashMap.mutate` updates in place inside a transient (§5).

### 2. Call a closure twice

```ts
// (sketch)
const applyTwice = <A>(f: (a: A) => A, x: A): A => f(f(x))
const big = new Array(1_000_000).fill(1)
const addLen = (n: number) => n + big.length   // captures the binding `big`; context on the heap
applyTwice(addLen, 0)                           // 2_000_000; `big` lives as long as addLen is reachable
```

Always accepted: any function can be called any number of times. The effect analogue, an `Effect` run twice, re-runs the computation (`Effect.suspend` re-evaluates its thunk each run).

### 3. Tree with parent pointers

```ts
// (sketch)
class TreeNode {
  children: TreeNode[] = []
  constructor(readonly value: number, public parent?: TreeNode) { parent?.children.push(this) }
}
let root: TreeNode | undefined = new TreeNode(0)
new TreeNode(1, root); new TreeNode(2, root)
root = undefined        // "free": drop the last outside reference; the cycles are collected at some later GC
```

No weak pointer or special type is needed; a `WeakRef` parent would only be needed if the child must not keep the tree alive.

### 4. Open a file, use it, guarantee it is closed

```ts
// (sketch) language level, Node
import { open } from "node:fs/promises"
async function firstLine(path: string) {
  await using fh = await open(path)     // FileHandle implements Symbol.asyncDispose (Node, unverified version)
  const text = await fh.readFile("utf8")
  if (text.length === 0) throw new Error("empty")   // fh is still closed
  return text.split("\n")[0]
}

// (sketch) effect: the handle is a scoped acquisition
const firstLineE = (path: string) =>
  Effect.scoped(Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const file = yield* fs.open(path)   // Effect<File, PlatformError, Scope>; "closed when the scope is closed"
    const chunk = yield* file.readAlloc(1024)
    if (Option.isNone(chunk)) return yield* Effect.fail("empty")   // scope closes, handle closed
    return new TextDecoder().decode(chunk.value).split("\n")[0]
  }))
```

The `fs.open` signature and doc sentence are real (`effect@4.2.0 src/FileSystem.ts`); `readAlloc` is the `File` method "Reads up to `size` bytes into a new buffer, returning `Option.none()` at EOF" (`readAlloc: (size, options?) => Effect<Option<Uint8Array>, PlatformError>`). Both forms close on failure; neither stops `fh` or `file` from escaping (§6).

### 5. Share a large immutable value between two concurrent tasks

Within one thread (effect fibers), sharing is just passing the reference:

```ts
// (sketch)
const table = HashMap.fromIterable(bigEntries)   // persistent; never mutated
yield* Effect.all([lookupMany(table, keysA), lookupMany(table, keysB)], { concurrency: 2 })   // no copy
```

Across threads, objects cannot be shared: `postMessage(table)` deep-copies it (and a `HashMap` loses its prototype in the clone). Sharing without copying requires putting the data into bytes:

```ts
// (sketch)
const sab = new SharedArrayBuffer(bytes.byteLength)
new Uint8Array(sab).set(bytes)                     // one copy in, then shared
workerA.postMessage(sab); workerB.postMessage(sab) // both see the same bytes; no further copies
// "immutable" only by convention: either worker can write; Object.freeze cannot freeze typed-array contents
```

### 6. Use after free / use after move

Memory use-after-free cannot happen. Use after *move* exists only for transferred buffers, and the runtime catches it; use after *dispose* compiles and runs.

```js
// (real, MDN ArrayBuffer.prototype.transfer) use after move: run-time TypeError
const buffer = new ArrayBuffer(8);
const buffer2 = buffer.transfer();
console.log(buffer.detached); // true
buffer.transfer(); // TypeError: Cannot perform ArrayBuffer.prototype.transfer on a detached ArrayBuffer
```

```js
// (real, MDN "using") use after dispose: compiles; the object's own guard throws
let useResource;
{
  useResource = () => resource.getValue();
  using resource = new Resource();
  useResource(); // Valid
}
useResource(); // Error: Resource is disposed
```

```ts
// (sketch) use after "giving away" an ordinary object: works, because nothing was given away
const xs = [1, 2, 3]
queue.offer(xs)        // the consumer now holds the same array
xs.push(4)             // the consumer sees [1, 2, 3, 4]: GC keeps it alive, nothing rejects it
```

---

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| A tracing GC for the JS target, whatever the native target does | Cycles, closures and sharing need no annotations; interop with JS objects is direct | Two memory models for one language; ownership checks are lost at the JS boundary |
| Typed "move" at the type level, mapped to `ArrayBuffer.transfer` / transfer lists on the JS target | A compile-time version of the one move JavaScript has; zero-copy messages to Workers | Only byte buffers are transferable; other values still copy |
| Resource release as a first-class scoped construct (like effect's `Scope`), with the `Exit` passed to the finalizer | Rollback on failure, interruption-safe acquisition, scopes that outlive a block (Layers) | Needs a runtime structure (a finalizer map per scope); still does not stop escape |
| Region or escape checking for scoped resources | Rejects returning a value out of the scope that closes it (§6's `leaked`) | Annotation or inference burden; closures and fibers complicate it |
| Compile to `using` / `[Symbol.dispose]` on the JS target | Interop with the standard protocol; TS consumers get `using` for free | The protocol is not enforced: disposers must be idempotent, escape is possible |
| Uniqueness types to justify in-place update of persistent structures | effect's `mutate` without a runtime flag; Koka/Lean-style reuse | Inference or annotations; aliasing in JS-facing code defeats it |
| Value types that lower to typed arrays or WasmGC structs | Unboxed layout, compare-by-value | On a JS host they become objects or byte offsets; identity semantics differ by target |
| Library RC for shared resources (`RcRef`, Layer observers) | Deterministic release of shared connections | Counting overhead; cycles between resources leak |
| Treating `FinalizationRegistry` only as a leak detector | Honest semantics | Cross-heap memory (Wasm, RPC) still needs explicit release |
| A typed alternative to `readonly` (deep, non-bypassable immutability) | Caches keyed by content stay valid; no aliasing bugs like `Stream.fromArray` | Must be checked at every cast/FFI boundary; costs copies at mutable boundaries |

---

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20. No contradictions found. Three refinements:

- [effects.md, Memoization is by reference](effects.md#memoization-is-by-reference) presents memoization as "built once per graph". The source shows each memo entry is also **reference counted** (`observers`): the shared build is released when the last scope using it closes (`Layer.ts`, `makeMemoMapEntry`). Not a contradiction; it adds the release side.
- [effects.md §8](effects.md#8-streams-and-sinks) says streams are "chunked". In v4 the chunks are `NonEmptyReadonlyArray<A>` (plain arrays, `DefaultChunkSize` 4096), not `Chunk` values, and `Stream.fromArray` emits the caller's array without copying.
- [metaprogramming.md, Generators as do-notation](metaprogramming.md#generators-as-do-notation) notes generators are one-shot. A related fact: when a yielded effect fails or is interrupted, `Effect.gen` abandons the generator without calling `return()`, so `finally`/`using` inside it do not run (§9 here; from source, not run).

---

## Sources

ECMAScript and TC39:

- [ECMA-262 2027 draft, Memory Model (§29)](https://tc39.es/ecma262/multipage/memory-model.html): fundamentals, data race freedom, shared memory guidelines (fetched as HTML, quoted)
- [ECMA-262 2027 draft, Executable Code (§9.9)](https://tc39.es/ecma262/multipage/executable-code-and-execution-contexts.html): WeakRef/FinalizationRegistry objectives, liveness, the scalar-replacement note
- [ECMA-262 2027 draft, Control Abstraction Objects (§27.2–27.4)](https://tc39.es/ecma262/multipage/control-abstraction-objects.html): Disposable interface text, DisposableStack in the draft
- [TC39 finished proposals](https://github.com/tc39/proposals/blob/main/finished-proposals.md): Explicit Resource Management (2027), ArrayBuffer transfer and resizable buffers (2024), WeakRefs (2021)
- [proposal-explicit-resource-management](https://github.com/tc39/proposal-explicit-resource-management): semantics, disposal order, `SuppressedError`, grammar restrictions (README says Stage 3)
- [proposal-record-tuple](https://github.com/tc39/proposal-record-tuple): withdrawn, archived 2025-04-15
- [proposal-structs](https://github.com/tc39/proposal-structs): Stage 2, shared structs, `Atomics.Mutex` with `using`

MDN:

- [WeakRef](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/WeakRef), [FinalizationRegistry](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/FinalizationRegistry): notes and warnings
- [Transferable objects](https://developer.mozilla.org/en-US/docs/Web/API/Web_Workers_API/Transferable_objects), [ArrayBuffer.prototype.transfer](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/ArrayBuffer/transfer), [SharedArrayBuffer](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/SharedArrayBuffer): move semantics, detachment, shared memory, cross-origin isolation
- [`using`](https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Statements/using): Baseline status, escape examples
- [WebAssembly.Memory.prototype.grow](https://developer.mozilla.org/en-US/docs/WebAssembly/Reference/JavaScript_interface/Memory/grow): detachment on grow

TypeScript:

- [TypeScript 5.2 release notes](https://www.typescriptlang.org/docs/handbook/release-notes/typescript-5-2.html): `using`, `await using`, `DisposableStack`, polyfill and `lib` settings
- `node_modules/.pnpm/typescript@6.0.3/node_modules/typescript/lib/typescript.js`: diagnostic messages 2339, 2540, 2850, 2851, 4104
- [microsoft/TypeScript#41339](https://github.com/microsoft/TypeScript/issues/41339) (session types; assertion-signature workaround), [#57424](https://github.com/microsoft/TypeScript/issues/57424) (type propagation; closed as duplicate)

Engines:

- [v8.dev: Trash talk (Orinoco)](https://v8.dev/blog/trash-talk): generational design, scavenger, mark-compact, parallel/concurrent/incremental, numbers
- [v8.dev: Pointer compression](https://v8.dev/blog/pointer-compression): design and numbers
- [v8.dev: Fast properties](https://v8.dev/blog/fast-properties): hidden classes, in-object/backing store, Smis
- [v8.dev: Maglev](https://v8.dev/blog/maglev): tier position, write-barrier elision, numbers
- [v8.dev: V8 release v7.1](https://v8.dev/blog/v8-release-71): closure-context escape analysis
- [Chromium issue 326091155](https://issues.chromium.org/issues/326091155) and `flag-definitions.h` (via search summary): Maglev escape analysis flag and history; [STAR Labs CVE-2024-9370](https://starlabs.sg/advisories/24/24-9370/) (search summary only)
- [Andy Wingo: the last 5 years of V8's garbage collector](https://wingolog.org/archives/2023/12/07/the-last-5-years-of-v8s-garbage-collector): MinorMS, conservative stack scanning, sandbox (secondary, read via summary)
- [WebKit: Introducing Riptide](https://webkit.org/blog/7122/introducing-riptide-webkits-retreating-wavefront-concurrent-garbage-collector/): JSC collector design and numbers
- [WebKit JSCJSValue.h](https://github.com/WebKit/WebKit/blob/main/Source/JavaScriptCore/runtime/JSCJSValue.h): NaN-boxing comment (downloaded, quoted)
- [v8.dev: WasmGC porting](https://v8.dev/blog/wasm-gc-porting): linear memory vs WasmGC, cross-boundary cycles, toolchains, sizes

Hosts:

- [Cloudflare Workers limits](https://developers.cloudflare.com/workers/platform/limits/): 128 MB per isolate; [How Workers works](https://developers.cloudflare.com/workers/reference/how-workers-works/): isolates, global state; [RPC lifecycle](https://developers.cloudflare.com/workers/runtime-apis/rpc/lifecycle/): stub disposal, `dup()`
- [AWS Lambda memory](https://docs.aws.amazon.com/lambda/latest/dg/configuration-memory.html): 128–10,240 MB, CPU scaling
- [Node.js CLI](https://nodejs.org/api/cli.html): `--max-old-space-size`, `--max-semi-space-size`; [Node.js Buffer](https://nodejs.org/api/buffer.html): `allocUnsafe`, pool, `byteOffset`
- [Platformatic: halving Node.js memory](https://blog.platformatic.dev/we-cut-nodejs-memory-in-half) and [TryGhost/node-caged](https://github.com/TryGhost/node-caged): pointer compression in Node (via search summary only)

Compile-to-JS:

- [wasm-bindgen: weak references](https://rustwasm.github.io/docs/wasm-bindgen/reference/weak-references.html): `FinalizationRegistry` default, `.free()`; [wasm-bindgen PR #4118](https://github.com/rustwasm/wasm-bindgen/pull/4118): `Symbol.dispose` generation (search summary)
- [David Glasser: a surprising JavaScript memory leak](http://point.davidglasser.net/2013/06/27/surprising-javascript-memory-leak.html): shared closure contexts (via search summary)

effect source, `node_modules/.pnpm/effect@4.2.0/node_modules/effect/src/`:

- `internal/effect.ts`: `scopeCloseUnsafe`, `scopeCloseFinalizers`, `scopeForkUnsafe`, `scopeAddFinalizerUnsafe`, `makeScope`, `scoped`, `acquireRelease`, `addFinalizer`, `acquireDisposable`, `fromIteratorUnsafe` (the `Effect.gen` primitive), `FiberImpl.getCont`
- `Layer.ts`: `MemoMap`, `makeMemoMapEntry`, `memoMapObserve`, `MemoMapImpl.getOrElseMemoize`, `fromBuild`
- `internal/hashMap.ts`: `setHash`, `beginMutation`, `endMutation`, `canEdit`
- `RcRef.ts` (module doc), `MutableRef.ts` (module doc), `MutableHashMap.ts` (`backing`/`buckets`), `Chunk.ts` (`fromIterable` doc), `Stream.ts` (`Stream` interface, `fromArray`, `DefaultChunkSize`), `Channel.ts` (`DefaultChunkSize = 4096`), `Queue.ts` (`bounded` backpressure doc), `FileSystem.ts` (`open`, `File`), `ManagedRuntime.ts` (`Symbol.asyncDispose`)

Not verified:

- Every **(sketch)** block; no compiler, test or runtime was run. The TypeScript diagnostics are message templates from the checker, instantiated by hand.
- That `try/finally`/`using` inside `Effect.gen` do not run on failure (read from `fromIteratorUnsafe` and `getCont`, not executed).
- Whether MinorMS or Parallel Scavenge is V8's default young-generation collector today; whether V8 still shares one closure context per scope (the Meteor leak dates from 2013).
- Node's `FileHandle` `Symbol.asyncDispose` support version; whether Node marks the `Buffer` pool untransferable.
- The Node pointer-compression and wasm-bindgen `Symbol.dispose` facts come from search summaries, not full reads.
- No primary measurement of effect's runtime overhead was found.
