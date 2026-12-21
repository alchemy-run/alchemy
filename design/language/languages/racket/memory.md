# Racket: memory model

Racket frees memory with a **tracing garbage collector**: a collector that starts from roots (registers, the stack, globals), finds every reachable object, and reclaims the rest. Racket CS uses Chez Scheme's generational, mostly copying collector, which the Racket port made parallel. Nothing about memory appears in Racket's types; the programmer never frees anything. What Racket adds beyond a typical GC language is control over *non-memory* lifetime and over *who is charged* for memory: weak boxes, ephemerons and will executors observe reachability, and custodians own resources in a tree and can be given memory limits. Continuations are first-class and multi-shot, and the stack representation is designed so capturing one is cheap. Back to [overview](overview.md); the compiler is on [runtime](runtime.md#1-pipeline).

Version read: Racket 9.3 (released 2026-08-13) documentation, the ICFP 2019 Racket CS paper, the Chez Scheme 10 User's Guide. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

| | |
| --- | --- |
| Mechanism | Generational tracing GC (Chez Scheme), mostly copying, parallel collection; objects in old generations may be marked in place |
| Decided when | Run time; the compiler only removes allocations it can prove unnecessary (closure elimination, flonum unboxing) |
| Tracing GC? | Yes |
| Reference counting? | No |
| Programmer annotations | None for memory. Optional: `#:mutable` fields, `racket/unsafe/ops`, FFI allocation modes |
| What goes wrong at run time | Leaks through reachable-but-unused data (caches, closures capturing too much, continuations); pauses (major collections); out-of-memory (`exn:fail:out-of-memory` under a custodian limit, otherwise process death); memory corruption only through unsafe ops or the FFI |

---

## 1. The model in one example

**(sketch)**

```racket
#lang racket/base
(struct posn (x y))                    ; instances: heap objects, header + 2 fields

(define (scale ps k)                   ; ps: a list = chain of immutable pairs on the heap
  (for/list ([p (in-list ps)])         ; for/list allocates a new pair per element
    (posn (* k (posn-x p))             ; small exact integers (fixnums) are immediates:
          (* k (posn-y p)))))          ;   no allocation for the coordinates
                                       ; a new posn per element: allocated in generation 0
(define big (for/list ([i 1000000]) (posn i i)))
(define bigger (scale big 2))          ; `big` is still referenced by the module: both lists live
(set! big #f)                          ; now the old list is unreachable;
                                       ; the next major collection that reaches its generation frees it
(collect-garbage)                      ; forces a major collection now
```

No count is kept and nothing is freed at `set!`. The old list and its posns survived several minor collections while `big` held them, so they have been promoted to an older generation; they are reclaimed when that generation is next collected. A closure that captured `big` before the `set!` would keep it alive; so would a saved continuation whose frames refer to it.

---

## 2. Where values live

### Immediates and heap objects

Fixnums, characters, booleans, `'()` and `#<void>` are *immediates*: encoded in the word itself, never allocated. A fixnum is "60-62 bits plus a sign bit" on 64-bit machines (Guide §19.8). Everything else is a reference to a heap object (Reference §1.1.5). Flonums are "typically boxed, which means that memory is allocated to hold every result of a flonum computation", unless flonum-specific operations let the compiler keep them unboxed in registers or local temporaries (Guide §19.8).

### Objects

Pairs, vectors, strings, structs (Chez records), closures, boxes, hash tables and continuations are heap objects with a header. There is no programmer control over layout except through `racket/flonum` and `racket/fixnum` vectors (`flvector`, `fxvector`), byte strings, and C structs through the FFI (`define-cstruct`).

### Stack

Chez Scheme keeps frames in *segmented* stacks: the stack is a linked list of heap-allocated segments, so recursion depth is limited only by memory ("continuations bounded only by heap size", ICFP 2019 §6). Deep non-tail recursion is therefore normal Racket style rather than a stack-overflow risk.

### Closures

A closure is a heap object holding a code pointer and the values of its free variables (Chez uses flat closures; not separately verified for this page). The compiler eliminates many closures: one whose calls are all visible is inlined, and a loop's helper closure "converts the closure to pass itself `n` as an argument instead" (Guide §19.12).

### Places

Each place has its own threads and, per the Reference, "separate garbage collection of separate places" is part of what place messages buy (§11.5). Interned symbols are "allocated only once (per place)" (Guide §19.13). Whether Racket CS collects places fully independently on the shared Chez heap was not verified.

---

## 3. Who frees, and when

### The collector

Chez Scheme's collector is triggered after roughly `collect-trip-bytes` of allocation. It "segregates objects based on their age" into generations 0 to `collect-maximum-generation`; new objects go to generation 0, survivors move up one generation per collection, and the oldest generation is collected back into itself. It "copies them (in most cases)", which compacts the heap; objects in generations at or above `in-place-minimum-generation` are marked and kept in place unless their region is too fragmented. A *static generation* holds objects that are never collected (boot code) (Chez Scheme User's Guide §13.1).

### What runs at run time

| Operation | Cost |
| --- | --- |
| Allocation | Bump a thread-local allocation pointer (Chez; thread-local allocation is credited in the parallel-threads post) |
| Minor collection | Proportional to surviving young objects; "brief pauses" |
| Major collection | Proportional to live heap; "long pauses" |
| Write to a mutable field of an old object | A write barrier records the old-to-young pointer ("the same write barrier that already supports generational garbage collection", parallel threads post) |
| Collection with parallel threads | The collector "is only parallel with itself, not the main program" (same post); every parallel task stops |

### Incremental mode

Racket BC 3m had a true incremental mode. On CS, `(collect-garbage 'incremental)` requests "a useful approximation": "objects are never promoted out of the category of 'recently allocated'", so a program whose long-lived data was allocated at startup may never need a major collection (Guide §19.15). The ICFP 2019 paper lists incremental GC under "accept mismatch, for now"; the later Guide text describes the CS approximation.

### Logging

Each collection logs a `gc-info` prefab at debug level on topic `GC` with mode (`'major`, `'minor`, `'incremental`), memory before and after, code size and timings (Reference §16.4). `racket -W "debug@GC error" main.rkt` prints them.

---

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| Type tags on primitive operations | — | Yes, every safe primitive | — |
| Bounds on vectors and strings | — | Yes (safe ops); Typed Racket's experimental refinements can prove some (`safe-ref1`) | `unsafe-vector-ref` |
| Use after free | — | Impossible in safe code: nothing is freed while reachable | Possible through FFI `'raw` memory and `free` |
| Mutating an immutable value | Typed Racket rejects `vector-set!` on `ImmutableVector` | `exn:fail:contract` | — |
| Data races | — | Coroutine threads: sequentially consistent; parallel threads: machine memory model, "never observes ill-formed Racket objects" | Logical races |
| Leaks | — | Custodian memory limits | Reachable garbage |
| Resource closing | — | `dynamic-wind`, custodians, wills | Forgotten ports without a custodian or will |

---

## 5. Aliasing, sharing and mutation

### References everywhere

Every non-immediate value is a reference; passing a vector passes the same vector. Pairs and lists are immutable, so sharing them is unobservable; vectors, strings, boxes, mutable hashes and `#:mutable` struct fields are not, so aliasing is observable. There is no `const`/`readonly` view of a mutable object other than a *chaperone* (a proxy that may check reads and writes) or an immutable copy (`vector->immutable-vector`).

### In-place update of immutable values

None. Racket has no uniqueness analysis; `map` on a list always allocates new pairs, and immutable hash updates (`hash-set`) create new nodes while sharing the unchanged parts of the HAMT. In-place update is explicit mutation (`vector-map!`, `vector-set!`, `hash-set!`).

### Copies

`vector-copy`, `string-copy`, `hash-copy` copy shallowly. Place messages copy (mutable data becomes immutable on the way, [effects](effects.md#84-places)).

---

## 6. Linearity, affinity, uniqueness in the types

None. Neither Racket nor Typed Racket has affine, linear or uniqueness types or modes. One-shotness exists only as a runtime notion inside Chez (`call/1cc`, §10).

---

## 7. Closures

A closure captures the *values* of its free variables, except that a variable assigned with `set!` anywhere is boxed so all closures share one location ("a new location is allocated for `x` on every iteration", Guide §19.6). Closures can be called any number of times, copied freely (copying copies the reference) and sent to other coroutine or parallel threads. They cannot be sent to another place (place messages allow only data, ports, place channels and C pointers), and they cannot be serialized unless written with `serial-lambda` or compiled by the web server's stateless language ([runtime](runtime.md#6-serializable-closures-and-continuations)).

A closure keeps everything it captured alive, and Chez's "precise liveness for variables with safe-for-space optimizations" means a closure retains only the variables it actually uses (ICFP 2019 §6).

---

## 8. Cyclic and shared data

The tracing collector reclaims cycles, so graphs, parent pointers and doubly linked lists are ordinary data. Racket can even build cycles out of *immutable* pairs: `shared` constructs graph-structured data that `letrec` would reject, and the reader can produce cyclic immutable data (Reference §3.11, §4.10). **(real, Reference §3.11 grammar, abridged)**

```racket
(require racket/shared)
(shared ([a (cons 1 a)]) a)      ; an infinite immutable list: '#0=(1 . #0#)
```

Caches use weak references so they do not keep their keys alive: weak hash tables hold keys weakly; *ephemeron* hash tables (`make-ephemeron-hash`) also drop entries whose value refers back to the key. An ephemeron's value is retained only while its key is reachable, and "nothing reachable from the value in an ephemeron counts toward the reachability of an ephemeron key" (Reference §16.2).

---

## 9. Resources that are not memory

### Scoped cleanup: `call-with-...*` and `dynamic-wind`

`call-with-input-file*` closes the port "whenever control escapes the dynamic extent ... whether through `proc`'s return, a continuation application, or a prompt-based abort" (Reference, "File Ports"). The plain `call-with-input-file` closes only on normal return. Both are built on `dynamic-wind`.

### Custodians

Ports, sockets, threads and places are registered with the current custodian; `custodian-shutdown-all` closes them all, recursively for subordinate custodians, without running user code. A custodian's memory can be limited, and per-custodian accounting reports "how much memory is occupied by objects that are reachable from the custodian's managed values"; an object reachable from two unrelated custodians "is arbitrarily charged to one or the other" (Reference §1.1.15). Allocation is charged to "the running thread's managing custodian", so a limit on a custodian applies only to threads it manages (Reference §14.7). Custodians hold managed values only *semi-weakly*: wills can run for them.

### Wills (finalizers)

A will executor holds values and *will procedures*; a will becomes ready when its value is unreachable except through weak references, and runs only when someone calls `will-execute`. **(real, Reference §16.3)**

```racket
> (define an-executor (make-will-executor))
> (void (thread (λ () (let loop () (will-execute an-executor) (loop)))))
> (define (executor-proc v) (printf "a-box is now garbage\n"))
> (define a-box-to-track (box #f))
> (will-register an-executor a-box-to-track executor-proc)
> (collect-garbage)
> (set! a-box-to-track #f)
> (collect-garbage)
a-box is now garbage
```

Wills resurrect their value (the will receives it), are readied in reverse registration order, and keep a weak box's content until all wills ran.

### Phantom bytes

`make-phantom-bytes` tells the collector that `k` bytes are held outside its heap (by a C library), so external allocation triggers collections and counts against custodian limits (Reference §16.5).

### On error

An exception unwinds through `dynamic-wind` post-thunks, so `call-with-...*` cleanup runs. `kill-thread` does not unwind; a killed thread's ports are closed only if its custodian is shut down or a will runs.

---

## 10. Effects, continuations and async

### Capture cost

Chez represents continuations with segmented stacks (Hieb, Dybvig and Bruggeman's design, cited by the Chez User's Guide): capturing a continuation splits the current segment and does not copy the whole stack; reinstating one copies a bounded portion back as frames are returned into (from the published design; not measured for this page). The cost of operations that walk continuation marks, such as reading a parameter, "can depend (to a limited degree) on continuation size" ([parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html)).

### Multi-shot and one-shot

Racket continuations are multi-shot: `(saved-k 0)` can be called again and again ([effects](effects.md#31-composable-continuations-behave-like-functions)). Each resumption shares the heap objects the captured frames refer to, so mutation through one resumption is visible in the next. Chez also provides `call/1cc`, one-shot continuations that are cheaper and are "promoted" to multi-shot if a `call/cc` captures them while active (Chez User's Guide, Control Structures). Racket's public API exposes only multi-shot continuations; whether its implementation uses `call/1cc` internally (for escapes or `with-continuation-mark`) was not verified. The ICFP 2019 paper explains why continuation marks were added to Chez directly: "call/cc reifies a continuation in a way that allows it to be applied multiple times, while an implementation of `with-continuation-mark` needs only a one-time continuation."

### Retention

A saved continuation keeps every frame it captured, and through them every value those frames reference. A generator that is never finished, or a web continuation stored on the server, is a common leak.

---

## 11. Concurrency

Coroutine threads share one heap with sequential consistency. Parallel threads (9.0) share the heap with the machine's memory model; Chez's fences ensure no ill-formed object is ever observed, and mutable hash tables and ports use internal locks ("Racket's predefined constructs ... are thread-safe and use locks internally", Guide §20.1). Futures share the heap but block on unsafe operations. Places do not share the heap except for explicitly shared `flvector`/`fxvector`/byte strings ([effects](effects.md#8-threads-and-parallelism)). There is no reference counting, so no atomic counts; synchronization costs come from locks, `box-cas!`, and stopping all threads for GC. Allocation-heavy parallel code scales worse: "the additional work and the use of the garbage collector limit scaling beyond" four cores in the announcement's string benchmark.

---

## 12. Escape hatches

### Unsafe operations

`racket/unsafe/ops` "assume[s] (instead of checking) that provided arguments are of the right type ... misusing the exports ... can lead to crashes or memory corruption" (Guide §19.9). `(#%declare #:unsafe)` compiles a whole module in unsafe mode.

### FFI allocation modes

`malloc` takes a mode that says how the collector treats the block. **(real, Foreign Interface Reference, `malloc`)**

| Mode | Collected? | Traced for pointers? | Moves? |
| --- | --- | --- | --- |
| `'raw` | No, must `free` | No | No |
| `'atomic` | Yes | No | May move |
| `'nonatomic` | Yes | Yes ("holding only pointers", zero-filled) | May move |
| `'atomic-interior` | Yes | No | No ("a better name ... would be `'atomic-immobile`") |
| `'interior` | Yes | Yes | No |
| `'zeroed-atomic`, `'zeroed-atomic-interior` | Yes | No | As above, zero-filled (8.14) |
| `'tagged`, `'stubborn`, `'eternal`, `'uncollectable` | BC/CGC only | | |

A `'fail-ok` flag makes allocation failure raise `exn:fail:out-of-memory` instead of crashing. Finalizers for foreign objects use `register-finalizer` or `ffi/unsafe/alloc`. Pointer reads and writes with fixed-size types are compiled inline (Guide §19.10).

### Custom allocators

None in Racket code; arenas exist only as C-side allocation through the FFI.

---

## 13. What can still go wrong

| Failure | Possible? | Ruled out by / handled by |
| --- | --- | --- |
| Use after free | Only via FFI or unsafe ops | GC |
| Double free | Only via FFI `free` | GC |
| Dangling pointer into a moved object | Only if C holds a pointer to a movable block | `'interior`/`'atomic-interior` modes, immobile allocation |
| Leak through reachable data | Yes | Weak boxes, ephemerons, custodian limits (detection) |
| Leak through saved continuations | Yes | — |
| Out of memory | Yes | Custodian limits turn it into an exception or shutdown for limited custodians |
| Stack overflow | Effectively no: stack segments are heap-allocated | Memory limit |
| GC pauses | Yes, major collections | CS incremental approximation; avoid allocation (flonum unboxing) |
| Fragmentation | Mostly avoided by copying; in-place-marked old generations can fragment | Chez falls back to copying regions "where previously keeping them in place resulted in too much fragmentation" |
| Data races producing ill-formed objects | No | Chez fences |

---

## 14. Proofs and erasure

n/a for memory: neither Racket nor Typed Racket reasons about memory. Typed Racket erases types (except contracts at boundaries and shape checks under Shallow); Rosette's symbolic evaluator has its own heap model for lifted mutable data ([rosette](rosette.md#4-symbolic-evaluation-lifting-the-interpreter)).

---

## 15. Other targets

No JavaScript or Wasm target in the distribution. RacketScript, the community JS compiler, uses JavaScript's GC and does not implement continuations ([runtime](runtime.md#5-targets)). Racket BC (C runtime, precise 3m or conservative CGC collector) is maintained but no longer distributed.

---

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Generational GC "makes allocation for short-lived results reasonably cheap"; avoiding allocation is "often faster" | Guide §19.8, §19.12 | Qualitative |
| Flonum-specific operations speed a Mandelbrot kernel "by a factor of 10 or so, even in sequential mode" by avoiding allocation | Guide §20.2 | One example |
| Allocation-heavy parallel code stops scaling past ~4 cores (×3.9 at 8 threads vs ×3.7 at 4), GC time rising from 10 ms to 59 ms | Parallel threads post, single run on an M2 | Single run |
| Continuation marks in Chez "on par with the existing Racket implementation and ... 3-4 times as fast as a library-based implementation" | ICFP 2019 §4 | Authors' measurement, 2019 |
| CS uses more memory than BC for programs like DrRacket because machine code is larger than bytecode | ICFP 2019 §5 | 2019 |

---

## 17. What it costs the programmer

Almost no annotation burden: no lifetimes, no ownership, no explicit frees. The costs are elsewhere. Predicting allocation requires knowing the compiler (which closures it eliminates, when flonums are unboxed); the Guide spends a chapter on it. Weak-box tests are easy to get wrong: a test can pass because the container itself became unreachable. **(real, Guide §19.14)**

```racket
(let* ([fishes (list (fish 8 'red) (fish 7 'blue))]
       [wb (make-weak-box (list-ref fishes 0))])
  (collect-garbage)
  (printf "still there? ~s\n" (weak-box-value wb)))   ; prints #f, but only because
                                                       ; `fishes` itself is no longer used
```

Resource lifetime is dynamic: forgetting `call-with-...*` or a custodian means a port lives until a will runs or the process exits. Error messages for misuse are run-time contract errors, such as using a closed port (`read-line: input port is closed`; sketch of the message format, not copied).

---

## 18. Rosetta: six small tasks

### 1. In-place map

Racket has no uniqueness, so "uniquely held" does not matter; in-place update is explicit mutation of a mutable vector. **(real, Reference §4.12 `vector-map!`)**

```racket
> (define v (vector 1 2 3 4))
> (vector-map! add1 v)
'#(2 3 4 5)
> v
'#(2 3 4 5)
```

On an immutable list, `(map (λ (x) (* 2 x)) xs)` always allocates a new list; the old one is collected when unreachable.

### 2. Call a closure twice

**(sketch)**

```racket
(define (apply-twice f x) (f (f x)))
(define big (make-vector 1000000 1))
(define (add-sum n) (+ n (vector-ref big 0)))   ; captures `big` (a module variable; a local would be a closure field)
(apply-twice add-sum 1)                          ; => 3
```

No restriction: closures are freely callable and shareable; `big` lives while `add-sum` is reachable.

### 3. Tree with parent pointers

A mutable parent field, or a cycle built with `shared`; the GC frees the whole graph when the root is unreachable. **(sketch)**

```racket
(struct node (value children [parent #:mutable]))
(define root (node 'root '() #f))
(define kid  (node 'kid '() root))
(define root* (struct-copy node root [children (list kid)]))
(set-node-parent! kid root*)
(set! root* #f)   ; nothing to free by hand; the cycle is collected
```

### 4. Open a file, use it, guarantee it is closed

**(sketch)**

```racket
(call-with-input-file* "config.json"
  (λ (in)
    (define cfg (read-json in))
    (unless (hash? cfg) (error 'load "not an object"))  ; exception: port still closed
    cfg))
```

`call-with-input-file*` closes on normal return, exceptions, aborts and continuation jumps. For a whole subsystem, run it under a custodian and `custodian-shutdown-all` closes every port it opened.

### 5. Share a large immutable value between two concurrent tasks

Threads share the heap, so pass the reference; immutability makes it safe. **(sketch)**

```racket
(define table (for/hash ([i 1000000]) (values i (* i i))))   ; immutable HAMT
(define (worker) (thread #:pool 'own #:keep 'results (λ () (hash-ref table 999))))
(define t1 (worker))
(define t2 (worker))
(list (thread-wait t1) (thread-wait t2))
```

Between places the table would be copied (immutable hashes are allowed messages) unless the data is a shared `flvector`/`fxvector`/byte string.

### 6. Use after free / use after move

Not expressible: nothing is freed or moved by the programmer. The analogue is use after *close*: **(sketch)**

```racket
(define in (open-input-file "a.txt"))
(close-input-port in)
(read-line in)   ; run-time exn:fail: the port is closed; memory is still valid
```

The language rejects nothing at compile time; the runtime raises an exception; memory safety is never at risk. With the FFI, `(free p)` followed by `(ptr-ref p _int)` is undefined behavior.

---

## 19. Takeaways as options

| Option | Cost |
| --- | --- |
| A tracing GC with segmented stacks so that deep recursion and multi-shot continuations are ordinary | A GC, which the new language prefers to avoid for native code; pauses |
| Custodian trees: hierarchical ownership of OS resources, threads and memory accounting, independent of lexical scope | Runtime support for accounting; two cleanup models |
| Ephemerons and will executors as the primitives for caches and finalization, with wills run explicitly | Requires a tracing collector to define reachability |
| Allocation modes at the FFI boundary that state "traced or not, movable or not" | Users must choose correctly |
| Immutable pairs by default, mutable as a separate type | In-place update needs explicit mutable types without RC/uniqueness |
| Phantom bytes: let external allocation count against limits | Manual bookkeeping |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

[memory-concepts.md](../../memory-concepts.md) mentions Chez Scheme only as Idris 2's backend ("Idris 2's Chez Scheme backend uses Chez's tracing GC"), which is consistent with what was read here. No contradiction found. One refinement: the Chez collector is not purely copying; objects in the oldest generations can be marked in place (`in-place-minimum-generation`, Chez User's Guide §13.1).

## Sources

All fetched 2026-12-20.

- Racket Guide [19 Performance](https://docs.racket-lang.org/guide/performance.html) (§19.6–19.15 on mutation, fixnums/flonums, unsafe ops, foreign pointers, memory management, reachability, weak boxes, GC pauses), read in full.
- Racket Reference: [1.1.5–1.1.6](https://docs.racket-lang.org/reference/eval-model.html) (objects, GC), [1.1.12 Threads](https://docs.racket-lang.org/reference/eval-model.html), [1.1.15 Custodians](https://docs.racket-lang.org/reference/eval-model.html); [16 Memory Management](https://docs.racket-lang.org/reference/memory.html): [weak boxes](https://docs.racket-lang.org/reference/weakbox.html), [ephemerons](https://docs.racket-lang.org/reference/ephemerons.html), [wills](https://docs.racket-lang.org/reference/willexecutor.html), [garbage collection](https://docs.racket-lang.org/reference/garbagecollection.html), [phantom bytes](https://docs.racket-lang.org/reference/phantom-bytes.html), read in full; [14.7 Custodians](https://docs.racket-lang.org/reference/custodians.html); [11.5 Places](https://docs.racket-lang.org/reference/places.html) (messages); [3.11 shared](https://docs.racket-lang.org/reference/shared.html); [file ports](https://docs.racket-lang.org/reference/file-ports.html); [vectors](https://docs.racket-lang.org/reference/vectors.html); [pairs](https://docs.racket-lang.org/reference/pairs.html).
- [Foreign Interface: Memory Management (`malloc`)](https://docs.racket-lang.org/foreign/foreign_pointer-funcs.html).
- Chez Scheme Version 10 User's Guide: [13 Storage Management](https://cisco.github.io/ChezScheme/csug10.0/smgmt.html) (§13.1), [Control Structures](https://cisco.github.io/ChezScheme/csug10.0/control.html) (`call/1cc`, continuation marks).
- Flatt et al., *Rebuilding Racket on Chez Scheme*, ICFP 2019, [PDF](https://www.cs.utah.edu/plt/publications/icfp19-fddkmstz.pdf).
- [Parallel Threads in Racket v9.0](https://blog.racket-lang.org/2025/11/parallel-threads.html).

Not verified: the segmented-stack capture costs (from the published Chez design, not measured); whether Racket CS uses `call/1cc` internally; whether places get fully independent collections on Racket CS; Chez's flat-closure representation; all Rosetta sketches were not run.
