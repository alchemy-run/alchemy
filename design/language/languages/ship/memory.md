# Ship: memory model

Ship keeps a **tracing garbage collector** (a runtime that finds unreachable objects and reuses their memory) and adds **modes**: compile-time labels on values, taken from OxCaml, that let the compiler put some values on the stack, update some arrays in place, and refuse code that would let a borrowed value escape. Modes are an optimisation and safety layer *over* the GC; they never replace it. You can ask the compiler to prove a function never touches the GC (`forbid [Std.Effect.GC]`) and test that a call allocates exactly `n` heap words (`#expect.allocates(..., heap: n)`).

| | |
| --- | --- |
| Mechanism | Tracing GC, described as generational, with a heap per domain; modes on top (locality, linearity, uniqueness) |
| Decided when | Lifetimes and reclamation: run time (GC). Stack placement, in-place reuse, escape and sharing rules: compile time (modes) |
| GC? | Yes, on native. The JS and JVM targets run on their host's GC |
| RC? | No reference counting is documented |
| Annotations | Optional: `@ local`, `@ global`, `@ shared`, `@ unique`, `@ aliased`, `@ once`, `mode 'm`; most are inferred. Explicit `Std.Share.share` to cross domains |
| Can go wrong at run time | GC pauses (undocumented size), memory held after objects die, OOM, stack overflow outside `TailLoop`/`#tail`, leaks through live references. Use-after-free and data races are ruled out by the GC plus the mode checker |

Every Ship snippet below is labelled **(real)** (copied or lightly abridged from the book `https://ship-lang.dev/book/<slug>.md` or code reference `/code/<slug>/`) or **(sketch)** (written for this page, never compiled). Lines beginning `// error:` or `;>` are the compiler's own messages as the book prints them. Ship was not installed or run for this page.

## 1. The model in one example

One builder, one borrow, one hand-off. **(real, `uniqueness` chapter)**

```ship
fn append_tag(
  buf: Std.String.Buf @ local,   // borrowed: append_tag may not keep `buf`
  tag: String
): Unit = {
  Std.String.Buf.push(buf, "[");
  Std.String.Buf.push(buf, tag);
  Std.String.Buf.push(buf, "] ")
};

fn format_metric(tag: String, name: String, count: Int): String = {
  let buf = Std.String.Buf.new(capacity = 64);  // fresh allocation: starts @ unique
  append_tag(buf, tag);                          // lent @ local: still unique after the call
  Std.String.Buf.push(buf, name);
  Std.String.Buf.push(buf, "=");
  Std.String.Buf.push(buf, Std.Int.to_string(count));
  Std.String.Buf.take(buf)                       // consumes the unique buffer: its storage
};                                               // becomes the returned String, no copy
```

| Value | Lives | Who frees it, when |
| --- | --- | --- |
| `buf` (the builder) | Domain heap. The book says a *local scalar* builder "can borrow 256 bytes from the stack" ([`variants`](https://ship-lang.dev/book/variants.md)); whether a `String.Buf` does too is not stated | Nobody frees it explicitly; `take` hands its storage to the result |
| The returned `String` | Same storage, now an immutable `String @ global unique` | The GC, once no reference to it remains |
| `Std.Int.to_string(count)` | Domain heap | The GC, after `push` copied its bytes and nothing else refers to it |
| `tag`, `name` | Wherever the caller put them | Not this function's concern: they are `@ aliased` by default |

What the compiler checked: `append_tag` cannot store `buf`, and `take` is legal only because nothing else refers to `buf`. What the runtime does: allocate, and later collect.

## 2. Where values live

Locality says how long a value may live; the compiler uses it to choose stack or heap. A `local` value is one that "can't leave" the call or block that made it ([`modes`](https://ship-lang.dev/book/modes.md)).

```ship
type Point = { x: Int; y: Int };

fn length_squared(p: Point @ local): Int =
  p.x * p.x + p.y * p.y;

#expect.allocates(
  length_squared(Point { x = 3, y = 4 }),
  heap: 0
)
```

**(real, `modes`)** The `Point` literal passed to a `@ local` parameter costs zero heap words, so it is either on the stack or never materialised (the book does not say which).

| Place | How a value gets there | Source |
| --- | --- | --- |
| Registers / immediate words | `Int`, `Bool`, `Byte`, `Float`, `Bits`, compact variants (`Retry` = 2 bits) | [`variants`](https://ship-lang.dev/book/variants.md) |
| Stack | `@ local` values that do not escape; small local scalar builders (256 bytes) | [`modes`](https://ship-lang.dev/book/modes.md), [`variants`](https://ship-lang.dev/book/variants.md) |
| Caller's storage | A result whose mode is `@ placed` ("each call decides where to store the new string") | [`inference`](https://ship-lang.dev/book/inference.md) |
| Domain heap | `@ global` values: anything that outlives its frame | [`shared`](https://ship-lang.dev/book/shared.md) |
| Shared immutable heap | **Pending**: "Later milestones add a shared immutable GC heap" | [`shared`](https://ship-lang.dev/book/shared.md) |

`@ placed` appears only in inferred signatures (`fn(User) { String @ placed }`). It reads like OxCaml's `exclave_` (allocate in the caller's region), but the book never explains the mechanism (**unverified**).

### Layout control and unboxed values

There is no `box` keyword and no layout kinds as in OxCaml; layout is chosen by the compiler (`Repr.of_type`) and pinned by tests. **(real, `introduction`)**

```ship
/// A 4-byte flat pixel record stored inline in contiguous untraced arrays with zero GC scans.
type Rgba = { r: Std.U8.t; g: Std.U8.t; b: Std.U8.t; a: Std.U8.t };
```

| Rule | Effect |
| --- | --- |
| `Option(Int)` | One word; `0x8000000000000000` is reserved for `None` |
| `Repr.Niche` | `Option(NonZeroU32)` uses `0`; `Option(String)` uses `null` |
| `Repr.Flat` | Records of small scalars stored inline in arrays |
| Compact variants | Tag + payload in one word when bounds are proven ("compact variants require proven unsigned bounds and space for the tag", else a boxed fallback) |
| Array element width | Chosen from the element type: `Array(Bool)` packs 64 per word, `Retry` 32 per word |
| Newtypes | `type ByteOffset = new Int` is free: "The native representation query follows both wrappers" |
| Traced vs untraced | An array of scalars is "untraced" (the GC never scans it); an array of strings is traced |

`Std.Array.map` picks the result's storage from the result element type, so mapping strings to their byte counts allocates an untraced `Int` array **(real, `modes`)**:

```ship
#expect.allocates(
  Std.Array.map(fragments, f = Std.String.byte_len),
  heap: 8      // four words of payload + four words of array overhead
),
```

## 3. Who frees, and when

The GC frees everything on the heap. The compiler inserts no frees. What it inserts are **write barriers** (a small check on every pointer store into an old object, so a generational GC can find young objects referenced from old ones): "`TailCons` compiles ... into an O(1)-stack destination-patching loop with generational GC write barriers" ([`functions`](https://ship-lang.dev/book/functions.md)). It also maintains a **shadow stack** (a list of live pointers on the stack that the GC can scan): `#tail(...)` does "shadow-stack teardown before the jump".

What the documentation says about collection itself is short. **(real, `records`)**

> Once no references to an earlier sample remain, the collector can reuse its space. The native runtime keeps a bounded amount of free space ready for the next tick, so the process can hold on to memory even after old samples are gone.

| GC property | Documented? |
| --- | --- |
| Tracing (follows references) | Yes: "the collector follows those references. Once it reaches a particle, it can stop" |
| Generational | Implied by "generational GC write barriers" |
| One heap per domain | Yes for `@ global`: "a domain-local `@ global` record or `String` lives on one domain's heap" |
| Domain = OS thread | **Not stated.** `Std.Worker.async` runs on "the OS worker pool"; SQLite steps can hop "to the blocking pool" |
| Moving or non-moving, algorithm, pause times | **Not documented.** SQLite binds "pin the value on the statement", and a test checks a bind "stays readable across 300 steps while the GC runs", which suggests a pinning API exists (**unverified** whether objects ever move) |
| Concurrent or stop-the-world | Not documented |

### Measuring it

**(real, `modes`)**

```ship
let before = Std.Runtime.stats(),
let xs = labels(1000),
let d = Std.Runtime.since(before, Std.Runtime.stats()),
#expect d.allocations >= 1000,
#expect d.allocated_words > 2 * 1000
```

Counters: "objects and words allocated, collections and their time, live and peak live words, words the collector traced, user-mode instructions and cycles, and peak RSS". `SHIP_GC=stats` prints them at exit; `SHIP_GC=stress,stats` "collects at every poll" (a *poll* is a point where the program checks whether the GC wants to run). "Interpreted runs read zero."

### What `#expect.allocates` and `forbid [Std.Effect.GC]` guarantee

| Tool | Checked | Guarantees | Does not guarantee |
| --- | --- | --- | --- |
| `#expect.allocates(e, heap: n)` | At test run time, native backend | Evaluating `e` *on that input* allocated exactly `n` heap **words** ("The native allocation checks count heap words") | Anything about other inputs; stack use; allocation on JS/JVM/interpreter |
| `forbid [Std.Effect.GC]` | At compile time | "any transitive heap allocation fails at compile time" | Bounded time, bounded stack |

**(real, `introduction`)**

```ship
/// Statically verified zero-GC kernel function: any transitive heap allocation fails at compile time.
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] =
  (acc * 31 + byte_val) % 65521;
```

So allocation is an effect in the row (see [effects.md](effects.md#services-and-provide)), and `forbid` denies it through every callee. The book shows no example of a function that is `forbid [Std.Effect.GC]` *and* uses `@ unique` in-place updates; whether the in-place rewrite is visible to the effect checker (so that `Array.map` on a unique array could be called from a GC-forbidden function) is **unverified**.

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| Memory is never freed while referenced | Run time | GC |
| Borrowed (`@ local`) value does not escape | Compile time | Locality mode |
| Destructive `take` / in-place update only on the sole reference | Compile time | Uniqueness mode |
| Closure that consumes a unique capture runs at most once | Compile time | Linearity (`@ once`) |
| No mutable data reaches another domain | Compile time | `@ shared` + derived `Std.Share` |
| A function allocates nothing on the heap | Compile time | `forbid [Std.Effect.GC]` |
| A call allocates exactly n words | Test time | `#expect.allocates` |
| A `Must` handle is used / closed | Compile time | `uses = Must` metadata (rules not spelled out) |
| Array bounds | Run time, removed at compile time when the Facts pass proves them | Facts |
| `ensure` invariants | Run time; compile time for constant inputs | `ensure` |
| Stack depth | Compile time only for `TailLoop`/`TailCons`/`#tail` | Call policies |
| Data races | Ruled out by construction: no shared mutable memory | Mode checker |
| Pause times, heap size | Not at all | — |

Modes have "no runtime tags" ([`uniqueness`](https://ship-lang.dev/book/uniqueness.md)): they cost nothing at run time and vanish after checking.

## 5. Aliasing, sharing and mutation

Values are immutable by default; `mut` fields and `mut` locals opt in, and mutation is visible through every alias **(real, `mutability`)**:

```ship
type Tally = { label: String; count: mut Int };

fn bump(t: Tally, delta: Int): Int = {
  t.count := t.count + delta;
  t.count
};
// test: bump(t, 3); bump(t, 4); #expect t.count == 7
```

A **borrow** (a temporary reference you may read but not keep) is just a `@ local` parameter or callback argument. `with_slice` lends a view of a buffer without copying **(real, `modes`)**:

```ship
fn verb_of(request: Std.Bytes.Buf, len: Int): Std.Bytes =
  Std.Bytes.Buf.with_slice(
    request,
    to = len,
    f = fn(view) { Std.Clone.clone(view) }   // `view` is @ local: copy it out
  );
```

Returning `view` instead gives: *"the callback result may hold `view`, which is borrowed @ local for the call, but the result must outlive the call"*; storing it gives *"`view` is borrowed @ local for the callback and cannot escape into global storage"*.

### In-place update of immutable values

**Uniqueness** means "you hold the sole live reference to a value". When the receiver of `Std.Array.filter`, `map`, `reverse`, `Bytes.map` or `Bytes.reverse` is `@ unique` and this is its last use, the compiler rewrites the call into an in-place loop; otherwise "the exact same call falls back cleanly to an allocating copy" **(real, `uniqueness`)**:

```ship
fn transform_scores(scores: Std.Array(Int) @ unique): Std.Array(Int) effects [] errors [] =
  Std.Array.reverse(
    Std.Array.map(
      Std.Array.filter(scores, f = fn(x) { x >= 10 }),
      f = fn(x) { x * 2 }));

fn double_copy(scores: Std.Array(Int)): Std.Array(Int) effects [] errors [] =
  Std.Array.map(scores, f = fn(x) { x * 2 });   // aliased: copies
```

```ship
#expect.allocates({ piped := transform_scores(owned); 0 }, heap: 0),
```

For `map`, in-place also needs "input and output element storage layouts match". The library source of `Array.map` itself allocates a fresh `Array.Buf` ([code reference](https://ship-lang.dev/code/std-array/)), so the in-place version is a compiler specialisation, not a second library function. Explicit unique-only APIs exist for indexed writes: `Std.Array.Unique.set`, `truncate`, `into_buf`.

### Builders: `freeze` copies, `take` moves

**(real, `uniqueness`)**

```ship
fn consume_buf(buf: Std.String.Buf @ unique): String @ global unique =
  Std.String.Buf.take(buf);       // hands over storage

fn freeze_aliased(buf: Std.String.Buf @ aliased): String =
  Std.String.Buf.freeze(buf);     // snapshot copy; buffer stays usable
```

## 6. Linearity, affinity, uniqueness in the types

Three axes, each a small ordered set where a value may always move to the *weaker* side (`<:` reads "may be used as"). **(real, `uniqueness`)**

| Axis | Order | Default for unannotated params | Meaning |
| --- | --- | --- | --- |
| Locality | `@ shared <: @ global <: @ local` | (inferred; see below) | How long a value lives; whether it may cross domains |
| Linearity | `@ many <: @ once` | `@ many` | How many times a value or closure may be invoked |
| Uniqueness | `@ unique <: @ aliased` | `@ aliased` ("for 100% backwards compatibility") | Whether this is the only live reference |

Two terms from [concepts.md](../../concepts.md#6-affine-and-linear-values): **affine** = used at most once; **linear** = used exactly once. Ship's `@ once` is affine (at most once). The closest thing to linear is `uses = Must` on a type (must be consumed); it appears on foreign handles and in the `Std.Share` exclusion list ("`Once`/`Must` resources"), but its exact rules are not written down.

There is no contention or portability axis (see §19 and the OxCaml table in §11).

### Defaults and inference

"Fresh allocations (`Std.String.Buf.new()`, `Std.Array.Buf.new()`, `Std.Bytes.Buf.new()`, record literals, array literals, variant constructors, and `Buf.take`) start `@ unique`." Passing a unique binding to a `@ local` parameter "borrows it for the call without aliasing it — provided the same binding is not passed twice in one call and no returned value borrows it." Signatures are inferred with modes: **(real, `inference`)**

```ship
fn greet(user) = "Hi, " ++ name(user);
#expect.type(greet, fn(User) { String @ placed }),
```

The code reference has a "Modes: show ownership & regions" toggle that shows inferred modes on every definition; it renders client-side and was not captured.

### Mode polymorphism

A function can be generic over modes with `mode 'm` binders. **(real, [code reference `std-array`](https://ship-lang.dev/code/std-array/))**

```ship
fn map('a, 'b, mode 'm, mode 'n)(
  array: t('a) @ 'n,
  ~f: fn('a @ 'n) -> 'b @ 'm
): t('b) @ 'm effects [] errors [] ensures trusted |res| Equality.equal(len(res), len(array))
```

```lisp
(fn map (types 'a 'b) (modes 'm 'n)
  ((array (at ('n) (t 'a))) (~f (fn ((at ('n) 'a)) (at ('m) 'b))))
  (returns (at ('m) (t 'b))) ...)
```

Modes also go on type binders (`fn run_shared('a @ shared, 'b @ shared)(...)`) and on container arguments (`Std.Array.Buf(Check @ shared)`), "enforcing covariance on immutable containers and invariance on mutable containers". In Tree syntax a mode is `(at (local) T)`, `(at (global unique) String)`, `(at (once) (fn () ...))`.

### Submoding errors (real compiler messages)

**(real, `modes`, Tree batch with verdicts)**

```lisp
;> returns `user`, which may be local, but its result is global
(fn leak ((user (at (local) User))) (returns (at (global) User)) user)

;> `Team { lead = user, size = 1 }` must be global, but it holds `user`, which may be local
(fn team_of ((user (at (local) User))) (returns (at (global) Team)) (Team .lead user .size 1))

;> returns `b`, which may be local, but its result is at 'm
(fn kept (modes 'm) ((a (at ('m) User)) (b (at (local) User))) (returns (at ('m) User)) b)

;> `check` takes fn(User) -> Bool for `rule`, but `keeps` is fn(User @ global) -> Bool
(fn checks_strictly ((user User)) (returns Bool) (check user keeps))

;> `slot` must be global, but `slot.held := user` writes `user`, which may be local
(fn handed ((user (at (local) User))) (returns (at (global) Slot)) ...)
```

The fourth error is function subtyping: a function that *requires* a global argument cannot be passed where any `User` (possibly local) may be supplied.

### Uniqueness errors

**(real, `uniqueness`)**

```ship
fn aliased_take(): String {
  let b = Std.String.Buf.new();
  let alias = b;
  Std.String.Buf.push(alias, "hello");
  Std.String.Buf.take(b)
}
// error: cannot satisfy `@ unique`: `b` is `@ aliased` (aliased by multiple uses of `b`)

type UnitOut = { code: Std.String.Buf };
fn emit_unit(p: UnitOut): String = Std.String.Buf.take(p.code);
// error: cannot satisfy `@ unique`: field `.code` projected from `@ aliased` binding `p`
// Fix: call `Std.String.Buf.freeze(p.code)` when `p` is aliased, or take `p: UnitOut @ unique`.
```

Uniqueness is deep (a field of an aliased record is aliased), branch-aware (each branch of `if`/`match` may consume the same binding), field-disjoint (consume `pair.header` and `pair.body` separately), and loop-aware (consuming an outer buffer inside a loop body is rejected because the body "could execute twice").

## 7. Closures

A closure is an ordinary GC-managed value. Its modes decide where it may go and how often it may run.

| Closure mode | Can | Cannot |
| --- | --- | --- |
| `@ local` | Borrow a unique buffer and call it many times (`for_each_tag`) | Escape the call |
| `@ global`, `@ many` (default) | Be stored, called many times | Consume a `@ unique` capture |
| `@ once` | Consume a `@ unique` capture | Be called twice |
| `@ shared` | Cross to another domain | Capture anything not `@ shared` |

**(real, `uniqueness`)**

```ship
fn run_once(work: (fn() -> String) @ once): String = work();

fn for_each_tag(tags: Std.Array(String), visit: (fn(String) -> Unit) @ local): Unit =
  for t in tags { visit(t) };

fn handoff_builder(tags: Std.Array(String), label: String): String = {
  let buf = Std.String.Buf.new(capacity = 64);
  for_each_tag(tags, fn(t) { append_tag(buf, t) });   // @ local @ many: borrows buf
  Std.String.Buf.push(buf, label);
  run_once(fn() { Std.String.Buf.take(buf) })         // @ once: consumes buf
};
```

```ship
fn run_many(f: fn(): String): String = f() ++ f();
fn bad_capture(): String {
  let b = Std.String.Buf.new();
  run_many(fn() { Std.String.Buf.take(b) })
}
// error: cannot satisfy `@ unique`: `b` is `@ aliased`
//   (captured by a `@ many` closure (which may run more than once); mark the closure `@ once`)
```

A closure capturing a local value cannot become global: *"a function value captures `user`, which may be local, but the function value must be global"* ([`modes`](https://ship-lang.dev/book/modes.md)). "Top-level stateless functions are `@ shared` for free" ([`shared`](https://ship-lang.dev/book/shared.md)). Closures are never serialised or sent over RPC ([metaprogramming.md](metaprogramming.md#closures-are-opaque)).

## 8. Cyclic and shared data

The GC traces, so cycles are collected like anything else; there is nothing to break by hand. Cycles need mutation or indices, since immutable records cannot point back at themselves. The book's preferred structure is an **arena** (one array holding many nodes, with integer ids as edges) whose ids are typed by the arena value itself **(real, `type-system` / `modules`)**:

```ship
module struct Graph {
  fn add_node(self: t): self.Node = {
    let node = self.Node(self.size);
    self.size := self.size + 1;
    node
  };
  type self.Node = new Int;
  type t = { size: mut Int };
}
```

"`Graph.is_last(b, first)` fails with expected b.Node, got a.Node": an id from one arena cannot index another (see [type-system.md](type-system.md#value-dependent-types-instance-types)). `Std.AppendArray` indices carry their owner too, and because growth preserves earlier slots, "native code can skip the bounds check in `get`" ([`collections`](https://ship-lang.dev/book/collections.md)). There are no weak references, finalizers or caches with eviction in the book.

Shared immutable data within a domain is just aliasing: any number of references to one immutable value, freed by the GC when the last goes.

## 9. Resources that are not memory

Memory is the GC's job; everything else is scoped. Two mechanisms:

**Providers** (service implementations) are values with `init` and `drop`; `provide` runs `drop` when the block ends and tells it how (**real, `effects`**):

```ship
module struct MemoryCounter <: Counter {
  fn drop(self: t @ local, exit: Std.Provided): Unit = ();
  fn init(start: Int): t = t(value = start);
  fn next(self: t @ local): Int = { let cur = self.value; self.value := cur + 1; cur };
  type t = { value: mut Int };
}
```

`drop` must raise nothing: *"a provider's `drop` takes its `t` and how its block ended as a Std.Provided, returns Unit, and raises nothing, but this one is fn(Int, Std.Provided) -> Unit errors [ :broken ]"* ([`errors`](https://ship-lang.dev/book/errors.md)).

**`Std.Drop` types** close themselves (RAII: cleanup tied to scope). Foreign handles add `escape = Never` (cannot leave the scope that got them) and `uses = Must` (cannot be silently forgotten) **(real, `jvm-and-android`)**:

```lisp
(type t (opaque) (meta (escape Never) (uses Must)))
(fn open_write ((self (at (local) t)) (name String) (off Int) (len Int))
  (returns OutputStream) (throws (:android.io "java/io/IOException")))
(fn commit_and_close ((self t) (receiver IntentSender)) (returns Unit))
(fn abandon_and_close ((self t)) (returns Unit))
```

Helpers borrow with `@ local`; terminal operations take `self` by value, so "leaked streams or double-commits" are rejected. `TailLoop` refuses "live `Drop`/`provide` scopes" inside a loop body. Not documented: the exact point where a `Std.Drop` value is dropped (end of scope or last use), and whether `drop` runs on a defect (`Std.Defect.panic`) rather than a typed error (**unverified**).

## 10. Effects, continuations and async

Ship has **no user-visible continuations**: an effect operation is a call into the provided service, which returns normally. So the hard case for memory models (a **multi-shot** continuation, resumed twice, duplicating everything it captured) cannot arise, and no mode rules are needed for it. Fibers are built in (`Std.Fiber.Control.fork/park/wake`) and their hand-off is `Std.Fiber.OneShot`, a one-shot cell, not a continuation (see [effects.md](effects.md#structured-fibers)).

| Concern | Ship |
| --- | --- |
| Handler state | A provider value; methods take `self: t @ local`, so the handler cannot be leaked by its own operations |
| Resumption | Not a user concept; fibers are scheduled by the runtime |
| Cancellation | `Std.Fiber.Scope` "tears down siblings automatically on exit or failure"; what memory or `drop` work runs on teardown is not documented |
| `@ once` | Closures, not continuations |
| Async colouring | None: "Concurrency in Ship is a control effect (`Std.Fiber`), never colored `async`/`await`" |

Fibers in one domain share that domain's heap, so a fiber may capture ordinary (non-shared) values: `worker(id)` in the `shared` chapter "runs on a fiber in the same domain".

## 11. Concurrency

A **domain** is a unit of parallelism with its own heap. Only `@ shared` values cross, and `@ shared` means *deeply immutable*. "Ship has no cross-domain shared mutable memory" ([`uniqueness`](https://ship-lang.dev/book/uniqueness.md)), so data races between domains cannot be written. No atomics or mutexes appear anywhere in the book.

**(real, `shared`)**

```ship
fn publish('a: Std.Share)(value: 'a @ local): 'a @ shared = Std.Share.share(value);

let item @ shared = Std.Share.share(WorkItem { name = "scale", factor = 7 }),
let work @ shared = fn(x: Int): Int { x * item.factor },
let computed = Std.Worker.async(work, 6),
```

"Immediate scalars cross from `@ global` to `@ shared` for free, but heap-backed values ... require explicit promotion via `Std.Share.share(value)` so any copy cost is visible at the call site." `Std.Share` is derived for immutable types (records, variants, tuples, `Option`, recursive types, `String`, `Bytes`, `Array`) and refused for "mutable fields, mutable builders, slices, `Std.Drop`, `Once`/`Must` resources, `escape Never` values, and non-shared functions".

**(real, `shared`) rejections**

```ship
fn queue_borrowed(job: Check @ local): Int = schedule_shared(job);
// error: borrowed @ local value cannot satisfy @ shared
fn queue_domain_heap(m: Module @ global): Int = distribute_module(m);
// error: domain-local @ global value cannot satisfy @ shared
fn share_builder(buf: Std.String.Buf @ local): Std.String.Buf @ shared = Std.Share.share(buf);
// error: Std.String.Buf does not implement Std.Share
// error: a @ shared function cannot capture a domain-local @ global value
```

Does crossing copy today? The pending note says the shared immutable heap will be "eliminating cross-domain copies", which implies values are currently copied when they reach another domain (**unverified** where the copy happens: at `share`, or at the worker boundary).

### Ship vs OxCaml vs OCaml 5

| Concern | OCaml 5 | OxCaml | Ship |
| --- | --- | --- | --- |
| Domains | "Each domain maps 1:1 to an operating system thread" | Same runtime | Domain-local heaps; thread mapping not documented |
| Heap | One logical heap: per-domain minor heaps, a major heap collected by "a concurrent mark-and-sweep algorithm" with "a few short stop-the-world pauses" | Same | Per-domain heaps; a shared immutable heap is pending |
| Race freedom | Not static; "for data race free (DRF) programs, OCaml provides sequentially consistent (SC) semantics" | Contention (`uncontended < shared < contended`) and portability (`portable < nonportable`) modes; atomics, capsules | No shared mutable memory at all; `@ shared` = deeply immutable |
| `shared` means | — | A contention mode: read-only access to shared mutable data | A locality mode: immutable, cross-domain |
| Uniqueness | — | `unique < aliased`; "overwriting hasn't been implemented yet"; `borrow_` now exists ([OxCaml memory §5](../oxcaml/memory.md#borrowing-a-unique-value-borrow_-oxcaml-on-main-ungated)) | `@ unique <: @ aliased`; drives in-place `filter/map/reverse` today |
| Linearity | — | `many < once` | `@ many <: @ once` |
| Locality | — | `global < local`; "local values go on the stack", regions, `exclave_` (allocates in the caller's region, unlike Ship's `@ placed`: [OxCaml modes](../oxcaml/modes.md#where-ship-differs-from-oxcaml)), `stack_` | `@ global <: @ local` plus `@ shared` below; `@ placed` results |
| Other axes | — | Forkable, yielding, visibility, statefulness | None documented |

OxCaml quotes are from [modes intro](https://oxcaml.org/documentation/modes/intro/), [stack allocation](https://oxcaml.org/documentation/stack-allocation/intro/), [uniqueness](https://oxcaml.org/documentation/uniqueness/intro/) and [parallelism tutorial 1](https://oxcaml.org/documentation/tutorials/intro-to-parallelism-part-1/); OCaml 5 quotes from the [parallelism chapter](https://ocaml.org/manual/5.3/parallelism.html). Ship's own note: "In OxCaml, `unique` is paired with `aliased` and `shared` lives on the uniqueness/contention side. In Ship, `@ shared` lives strictly on Axis 1 (Locality)." (In OxCaml `shared` is on the contention axis only: [OxCaml modes](../oxcaml/modes.md#where-ship-differs-from-oxcaml).)

## 12. Escape hatches

| Hatch | What it is |
| --- | --- |
| `provides [Lib]` | A C library dependency in the row (e.g. `provides [Libm]`); refused on every compile-time path |
| `module foreign "JVM"` | JVM classes typed against `android.jar`; modes on parameters (`self @ local`), `escape Never`, `uses Must` |
| JNI trampolines | Generated C11 (`AndroidJni.generate_c_checked`) with an ABI hash check |
| `#builtin` | Compiler intrinsics, restricted to `Std` ("enforces Std provenance") |
| `ensures trusted` | A postcondition the compiler accepts without proof (on `Array.map`, `Array.filter`) |
| Arenas, `AppendArray` | Library arenas over GC'd arrays; no custom allocators documented |
| Raw pointers, `unsafe` | None documented |

`Std.Database.Sqlite.Engine` passes values to C with `SQLITE_STATIC` and "pin[s] the value on the statement until it is reset", so foreign code can hold a pointer into the GC heap under a library-managed pin.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free | No | GC; `take` on a consumed buffer is a compile error |
| Dangling borrow | No | `@ local` cannot escape |
| Data race across domains | No | Nothing mutable crosses |
| Race inside a domain (fibers) | Logical races yes (shared `mut` fields between fibers); memory-unsafe no | Fibers share a heap; scheduling is cooperative (**unverified**) |
| Leak through a live reference | Yes | Any tracing GC |
| Memory held after objects die | Yes | "the process can hold on to memory even after old samples are gone" |
| GC pauses | Yes; size undocumented | — |
| OOM | Yes | No documented limits or handling |
| Stack overflow | Yes, except where `TailLoop`/`TailCons`/`#tail` guarantee O(1) stack | Call policies |
| Fragmentation | Undocumented | — |
| Unclosed handle | Prevented for `uses = Must` types; other resources rely on `Std.Drop`/`provide` | — |

## 14. Proofs and erasure

Ship has no user-level prover; its compiler-internal proofs (the **Facts** pass, `DeclProofs`) remove run-time checks. **(real, `errors`)**

```ship
/// Canonical while (< i len) loop proves 0 <= i < Array.len and no-overflow on (+ i 1),
/// eliding bounds and overflow guards
fn sum_indexed(items: Std.Array(Int)): Int = {
  let mut total = 0;
  let mut i = 0;
  let len = Std.Array.len(items);
  while i < len {
    total := total + Std.Array.at(items, i);
    i := i + 1
  };
  total
};
```

Also proven: `Byte.try_from_int(12)` is `Some` (the `None` arm and tag switch are deleted), `if d > 0 { n / d }` lowers to an unchecked `sdiv`. Facts does not reason about aliasing; the mode checker does. Modes are erased ("no runtime tags"). Facts proofs are not visible to users (see [runtime.md](runtime.md#facts-proofs-used-to-delete-checks)).

## 15. Other targets

| Target | Memory | What modes mean there |
| --- | --- | --- |
| Native (LLVM) | Ship's own GC, per-domain heaps | Stack placement, in-place reuse, untraced arrays |
| Interpreter | Not documented; `Std.Runtime.stats` "read zero" | Type checking only, as far as shown |
| JavaScript (`Ecma`) | The JS engine's GC | Not documented. Modes have no run-time tags, so they are presumably erased; whether `@ unique` pipelines become in-place loops in JS is **unverified** |
| JVM / Android | The JVM's GC | `@ local` on JNI callback arguments stops platform objects (a `MotionEvent`) being stored; `escape Never` + `uses Must` on closeable handles. Here modes protect platform lifetimes, not Ship's own memory |
| WebGL shaders | GPU, no heap | Not documented |

`#expect.allocates` measures the native backend; `ship test --mode both` runs native and interpreter for byte-identical `#observe` output.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| `transform_scores` on a unique array allocates 0 heap words | Book test (passes on the published nightly) | High for that input; it is an allocation count, not a timing |
| `count_reads(128)` allocates 0 words; `count_reads(129)` allocates 65 ("64 words plus one allocation header") | Book test, `variants` | High; shows the 256-byte stack builder limit |
| Instruction counts "stay steady to a few thousand across runs" | `modes` chapter prose | Author's statement |
| sgrep / sfd / sdu / sjq / sawk vs Blood and system tools: Ship had the fastest median in 4 of 18 sgrep workloads, 2/7 sfd, 0/8 sdu, 7/7 sjq, 7/7 sawk | [Tools page](https://ship-lang.dev/tools/), measured 2026-12-15, 24 timed runs, one machine | Medium: author-run, one machine; times only, no memory figures |
| Example: `sgrep` literal search on a 20.3 MB file 11.0 ms vs `rg` 7.8 ms; backreference 7.4 ms vs `rg -P` 191.8 ms | [sgrep page](https://ship-lang.dev/sgrep/) | Same caveats |

No GC pause, throughput or heap-size numbers are published.

## 17. What it costs the programmer

Little, by design. Unannotated code is legal (`@ aliased`, `@ many` defaults) and keeps working; modes are opt-in for speed or safety. Costs that do appear:

| Cost | Example |
| --- | --- |
| Knowing which calls are in-place | `Array.map` is in-place only for a unique receiver at last use *and* matching element layout; otherwise it silently copies. `#expect.allocates` is how you find out |
| Explicit sharing | `Std.Share.share` at every heap value that crosses a domain |
| Builders cannot be shared | `take` first, then `share` |
| No shared mutable state across domains | Counters, caches, pools must be owned by one domain/actor (`Std.Actor.Singleton`) |
| Deep aliasing | A buffer inside an aliased record cannot be taken: `freeze` (copy) or make the record `@ unique` |
| Error messages | Plain and specific, often with the fix (`mark the closure @ once`, `call Std.String.Buf.freeze(p.code)`) |

```
// error: `b` was already consumed as `@ unique` and cannot be used again
```

**(real, `uniqueness`)**

## 18. Rosetta: six small tasks

### 1. In-place map

**(sketch, after the real `transform_scores`)**

```ship
fn double_in_place(xs: Std.Array(Int) @ unique): Std.Array(Int) effects [] errors [] =
  Std.Array.map(xs, f = fn(x) { x * 2 });

// test sketch:
// let b: Std.Array.Buf(Int) = Std.Array.Buf.new(capacity = 4), push 1 2 3,
// let owned = Std.Array.Buf.take(b),
// #expect.allocates({ out := double_in_place(owned); 0 }, heap: 0)
```

`Int -> Int` keeps the layout, so the compiler reuses the array. Passing an aliased array is not an error; it copies.

### 2. Call a closure twice

**(sketch)**

```ship
fn apply_twice('a)(f: fn('a) -> 'a, x: 'a): 'a = f(f(x));

fn demo(): String = {
  let prefix = Std.Int.to_string(42);              // heap string
  apply_twice(fn(s) { prefix ++ s }, "!")          // closure captures `prefix`; default @ many
};
```

Fine: the closure is `@ many` and `prefix` is aliased; the GC keeps `prefix` alive. If the closure consumed a unique capture (`fn(s) { Std.String.Buf.take(b) }`), the real error is *"captured by a `@ many` closure (which may run more than once); mark the closure `@ once`"*, and marking it `@ once` makes `apply_twice` reject it.

### 3. Tree with parent pointers

**(sketch)** A mutable back-pointer, or an arena with typed ids (preferred by the book, see §8).

```ship
type Node = { label: String; parent: mut Std.Option(Node); children: mut Std.Array(Node) };

fn build(): Node = {
  let root = Node { label = "root", parent = Std.Option.None, children = [] };
  let leaf = Node { label = "leaf", parent = Std.Option.Some(root), children = [] };
  root.children := [leaf];
  root
};
```

Freeing: drop the last reference to `root`; the GC collects the cycle. Nothing to write. Whether `Std.Array` literal syntax and `mut Std.Option(Node)` work exactly like this is unverified.

### 4. File closed even when the middle fails

**(sketch, after the real `MemoryCounter` and Android `Must` handles; the file API names are invented)**

```ship
module struct OpenFile <: FileAccess {
  fn init(path: String): t = t(fd = Os.open(path));
  fn drop(self: t @ local, exit: Std.Provided): Unit = Os.close(self.fd);  // runs on normal or error exit
  fn read_line(self: t @ local): String errors [:eof] = ...;
  type t = { fd: Int };
}

fn first_line(path: String): String errors [:eof] =
  provide OpenFile(path) <: FileAccess {
    FileAccess.read_line()        // an error here still ends the block, so drop runs
  };
```

`drop` is told how the block ended and may not raise. Whether it runs on a defect (`Std.Defect.panic`) is not documented. For foreign handles, `uses = Must` + `escape Never` make forgetting to close a compile error.

### 5. Share a large immutable value between two concurrent tasks

**(sketch, after real `shared`/`concurrency` code)**

```ship
fn both_counts(text: String): (Int, Int) = {
  let big @ shared = Std.Share.share(text);
  let a = Std.Worker.async(fn(s: String @ shared): Int { Std.String.byte_len(s) }, big);
  let b = Std.Worker.async(fn(s: String @ shared): Int { count_lines(s) }, big);
  (a, b)
};
```

`Std.Worker.async` runs on the OS worker pool, so this crosses domains: `share` is required, and until the shared immutable heap lands the value is apparently copied (§11). Two fibers forked under one `Std.Fiber.Scope` stay in *one* domain and share `text` with no copy and no annotation, but do not run in parallel (**unverified**: the book does not say whether fibers ever run on several threads). Whether `count_lines` (a top-level function) is accepted inside a `@ shared` closure follows from "top-level stateless functions are `@ shared` for free".

### 6. Use after move

**(real, `uniqueness`)**

```ship
fn use_after_take(): String {
  let b = Std.String.Buf.new();
  let s = Std.String.Buf.take(b);
  Std.String.Buf.push(b, "too late");
  s
}
// error: `b` was already consumed as `@ unique` and cannot be used again
```

Rejected at compile time for consuming APIs. Ordinary values are never "moved": `let alias = x` makes a second reference, both stay valid, and the GC frees the object later.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Modes over a GC (Ship, OxCaml) | Stack allocation and in-place reuse where proven, safe everywhere else; zero annotations required in implementations (OxCaml needs modes in `.mli` interfaces for cross-file use: [OxCaml memory](../oxcaml/memory.md)) | Still a GC: pauses, a runtime, heap headroom. Not the "native without GC" target on its own |
| Uniqueness that silently falls back to a copy | Unannotated code compiles; hot paths get faster | Performance cliffs nobody sees without allocation tests |
| Explicit `*.Unique` APIs beside the silent ones | Call sites that must be in place say so and fail to compile otherwise | Two APIs per operation |
| Allocation as an effect (`forbid [Std.Effect.GC]`) | A checkable "no-GC" subset, function by function | Every allocating library function carries the effect; generic code needs effect polymorphism |
| Allocation tests in words (`#expect.allocates`) | Pins layout and reuse decisions in CI | Per-input; target-specific |
| `@ shared` = deeply immutable, no shared mutable memory | Race freedom with one simple rule, no contention/portability axes | No atomics, locks or shared caches across domains; copies until a shared heap exists |
| `@ placed` / caller-chosen result storage | Constructors work for both stack and heap callers | Mechanism undocumented in Ship; OxCaml's `exclave_` is the documented analogue |
| Layout chosen by the compiler + tests (`Repr.Niche`, `Flat`, packed variants) | Dense data without user-written layouts | Layout is not in the type; it changes when the compiler does |
| Typed arena ids (`self.Node`) | Graphs without pointer cycles, bounds checks removable | Needs path-dependent types |
| No user continuations | Removes the multi-shot-capture problem entirely | No user-defined control effects (generators, backtracking) |

**What a GC-free subset of Ship would require** (an option, inferred from the documentation, not proposed by Ship): every function in it `forbid [Std.Effect.GC]`; data only in registers, `@ local` stack values, or buffers that are `@ unique` from creation to a consuming end; a way to free a unique buffer explicitly (OxCaml's motivating `free : t @ unique -> unit`), which Ship does not document; `@ once` closures for anything that consumes; cycles only through arena ids; and cross-domain transfer of unique (not just immutable) values, which Ship's `@ shared` does not offer. Today the book shows only leaf kernels (`mix_checksum`) in that subset.

## Corrections applied to other pages

Applied to the sibling pages on 2026-12-20.

- [runtime.md](runtime.md#gc-and-allocation) says "Generational GC per domain (each domain is an OS thread with its own heap)". The book supports per-domain heaps ("a domain-local `@ global` ... lives on one domain's heap") and a generational GC ("generational GC write barriers"), but never says a domain is an OS thread. It mentions "the OS worker pool" for `Std.Worker.async` and a "blocking pool" for SQLite steps. Treat "domain = OS thread" as unverified.
- [runtime.md](runtime.md#packed-representations) and [tooling.md](tooling.md#testing) describe `#expect.allocates(..., heap: n)` without units. `n` counts **heap words**, including headers ("The native allocation checks count heap words"; `heap: 65` = "64 words plus one allocation header"), not allocations.
- [overview.md](overview.md) says "Linux x86-64 binaries only". The download page lists "Supported platforms: Linux (x86-64, ARM64), macOS (Intel, Apple Silicon), and Windows (x86-64, ARM64)", although the only archive published is Linux x86-64. Both are true of different things; the overview line could say "only a Linux x86-64 archive is published".
- [effects.md](effects.md#crossing-domains-with--shared) says heap values need `Std.Share.share` "so the copy is visible". The book's wording is "so any copy cost is visible"; whether `share` itself copies, or the copy happens at the domain boundary, is not stated.

## Sources

All fetched 2026-12-20.

Ship book (Markdown, `https://ship-lang.dev/book/<slug>.md`), read in full for this page: [modes](https://ship-lang.dev/book/modes/) (locality, borrows, `Std.Runtime.stats`, `SHIP_GC`, error list), [uniqueness](https://ship-lang.dev/book/uniqueness/) (three axes, defaults, in-place pipes, `@ once`, errors), [shared](https://ship-lang.dev/book/shared/) (`@ shared`, `Std.Share`, domain heaps, pending shared heap), [concurrency](https://ship-lang.dev/book/concurrency/) (fibers, OS worker pool), [mutability](https://ship-lang.dev/book/mutability/), [effects](https://ship-lang.dev/book/effects/) (providers, `drop`), [errors](https://ship-lang.dev/book/errors/) (Facts, `drop` must not raise), [functions](https://ship-lang.dev/book/functions/) (call policies, write barriers, shadow stack), [variants](https://ship-lang.dev/book/variants/) (layouts, word counts, stack builder), [collections](https://ship-lang.dev/book/collections/) (`AppendArray`, packed buffers), [records](https://ship-lang.dev/book/records/) (collector prose), [inference](https://ship-lang.dev/book/inference/) (`@ placed`), [introduction](https://ship-lang.dev/book/introduction/) (`forbid [Std.Effect.GC]`, `Repr`), [jvm-and-android](https://ship-lang.dev/book/jvm-and-android/) (foreign modes, `Must`, `escape Never`), [web](https://ship-lang.dev/book/web/) (`Std.Drop` RAII in WebSockets), [databases](https://ship-lang.dev/book/databases/) (pinning, copies, blocking pool), [testing](https://ship-lang.dev/book/testing/). Also searched for memory terms: tuples, pattern-matching, behaviors, modules (arenas), comptime, serialization, rpc, shared-tui-browser, domain-modeling, domain-database-guide, cad-and-hashing, topic-policies, datastar-guide.

Ship code reference: [modes](https://ship-lang.dev/code/modes/), [uniqueness](https://ship-lang.dev/code/uniqueness/), [shared](https://ship-lang.dev/code/shared/), [std-array](https://ship-lang.dev/code/std-array/) (mode-polymorphic `map`, `ensures trusted`), [std-option](https://ship-lang.dev/code/std-option/), [concurrency](https://ship-lang.dev/code/concurrency/), [effects](https://ship-lang.dev/code/effects/), [introduction](https://ship-lang.dev/code/introduction/) (Tree forms of modes).

Ship site: [tools](https://ship-lang.dev/tools/) and [sgrep](https://ship-lang.dev/sgrep/) (benchmarks), [download](https://ship-lang.dev/download/index.md) (platforms), [search index](https://ship-lang.dev/search/) (to enumerate pages), [home](https://ship-lang.dev/). Third party checked for GC details, none found: [launch post](https://x.com/teej_dv/status/2132610884199702915), [Hacker News thread](https://news.ycombinator.com/item?id=50899107).

OxCaml and OCaml (for the origin of each idea and comparison): [OxCaml modes intro](https://oxcaml.org/documentation/modes/intro/) (axes, orderings, defaults), [stack allocation](https://oxcaml.org/documentation/stack-allocation/intro/) (regions, `exclave_`, `stack_`), [uniqueness](https://oxcaml.org/documentation/uniqueness/intro/) (unique/aliased, once, overwriting not implemented), [parallelism tutorial part 1](https://oxcaml.org/documentation/tutorials/intro-to-parallelism-part-1/) (contended, portable), [OCaml 5.3 manual: parallelism](https://ocaml.org/manual/5.3/parallelism.html) (domains, GC, DRF-SC).

In this repo: [overview.md](overview.md), [type-system.md](type-system.md#modes), [runtime.md](runtime.md), [effects.md](effects.md#concurrency), [metaprogramming.md](metaprogramming.md), [tooling.md](tooling.md), [domain.md](domain.md), [concepts.md](../../concepts.md#6-affine-and-linear-values).

Not available: the GC algorithm, pause times, whether objects move, how domains map to threads, the mechanism behind `@ placed`, the rules of `uses = Must` and `Once` resources, when `Std.Drop` runs and whether it runs on defects, what modes mean on the JS backend, and the compiler test sources (`ship:bootstrap/compiler#Modes/...` links are not public pages).
