# Elixir: memory model

Elixir runs on the BEAM, where memory is **isolated per process**: every process (a green thread) has its own stack and heap in one block, collected by its own **generational copying garbage collector**, and a message to another process is **copied** into the receiver. There is no global heap of ordinary terms, so no global GC pause and no data races; a process that dies has its whole heap freed at once. The exceptions are deliberate shared areas: large binaries (reference counted, off-heap), module literals and `persistent_term` (a never-collected "literal area"), ETS tables (explicitly managed, copied in and out), and the atom table (never collected). Everything is immutable, so nothing in the language talks about ownership, borrowing or lifetimes. Back to [overview](overview.md); compilation and scheduling are on [runtime](runtime.md).

Sources read: Erlang/OTP `master` (30.0-rc0) and OTP 29.2 docs (ERTS internal doc *GarbageCollection*, efficiency guide chapters on processes, binaries, memory, system limits, tables), `erlang.erl` docs for `max_heap_size`, `hibernate`, `fun_info`, `persistent_term` docs, the NIF manual; Elixir `main` guides and `Task`/`Supervisor` docs. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

| | |
| --- | --- |
| Mechanism | Per-process generational semi-space copying GC (Cheney); reference counting for off-heap binaries > 64 bytes; literal area for module constants and `persistent_term`; ETS tables freed explicitly or with their owner |
| Decided when | Run time. The compiler decides only heap-space requests per function (`test_heap`) and, since OTP 27, when an unshared tuple may be updated in place |
| Tracing GC? | Yes, but one per process; collections pause only that process. `persistent_term` updates trigger a "global GC" pass over all processes |
| RC? | Only for large binaries (and NIF resource objects); decremented when the holding process's GC finds the handle dead |
| Programmer annotations | None in the language. Tuning knobs per process: `min_heap_size`, `max_heap_size`, `fullsweep_after`, `message_queue_data`, `hibernate` |
| What can go wrong at run time | Node-wide out of memory from one process or mailbox; "binary leaks" (small slices keeping big binaries alive); atom table exhaustion; loss of sharing when a deeply shared term is copied; no use-after-free in Erlang/Elixir code |

---

## 1. The model in one example

A parent reads a file, sends part of it to a task, and returns. Read the comments top to bottom. **(sketch)**

```elixir
def summarize(path) do
  bin = File.read!(path)          # 10 MB binary: > 64 bytes, so allocated OFF-heap with a refcount;
                                  # the parent's heap holds a small "ProcBin" handle (refcount 1)
  header = binary_part(bin, 0, 128)
                                  # a sub-binary: a pointer + offset + length into `bin`; no copy
  meta = %{path: path, size: byte_size(bin)}
                                  # a small map on the parent's heap (5 words + keys and values)

  task = Task.async(fn -> parse(header, meta) end)
                                  # spawn a process with its own 233-word heap;
                                  # the closure's captures are COPIED into it:
                                  #  - `meta` is copied word by word into the task's heap
                                  #  - `header` is a sub-binary of an off-heap binary: the task gets its
                                  #    own handle and the 10 MB binary's refcount becomes 2 (no bytes copied)
  result = Task.await(task)       # the task sends {ref, result}: result is copied into the parent's heap;
                                  # the task exits and its entire heap is freed at once; its handle to
                                  # the 10 MB binary is released (refcount 1)
  {meta, result}
end                               # `bin`, `header`, `meta` are now garbage in the parent's heap; nothing
                                  # happens until the parent's next GC, which copies only live data and
                                  # sweeps the handle list, dropping the binary's refcount to 0 → freed
```

Three things a newcomer should notice. Sending copies (except large binaries and literals). Freeing is by tracing, but per process, so its cost is proportional to *that process's* live data. And the 10 MB binary is freed only when **every** process that ever held a slice of it has garbage collected; a long-lived process that keeps `header` (128 bytes) keeps all 10 MB alive (§13).

## 2. Where values live

### Terms: immediate and boxed

A term is one machine word. **Immediates** fit in the word: small integers (60 bits on 64-bit), atoms (an index into the atom table), local pids and ports, `[]`. Everything else is a pointer to the current process's heap: tuples, cons cells, bignums, floats, maps, funs, references, and binary handles. **(real, ERTS *GarbageCollection*)**

```erlang
data(Foo) ->
   Cons = [42|Foo],
   Literal = {text, "hello world!"},
   {tag, Cons, Literal}.
```

```
{test_heap,6,1}.                          % one heap check for all allocations in the function
{put_list,{integer,42},{x,0},{x,1}}.
{put_tuple,3,{x,0}}.
{put,{atom,tag}}.
{put,{x,1}}.
{put,{literal,{text,"hello world!"}}}.    % a literal: allocated at module load, not here
return.
```

> The heap requirement in this function turns out to be only six words … The bulk of the data `{text, "hello world!"}` is a *literal*. Literals … are not allocated in the function since they are a part of the module and allocated at load time.

### Sizes

**(real, efficiency guide "Memory Usage", figures for erts-8.0 / OTP 19, 64-bit words)**

| Term | Size |
| --- | --- |
| Small integer, atom, local pid/port | 1 word (atom text stored once in the atom table, "**not** garbage-collected") |
| Large integer | At least 3 words |
| Float | 3 words (64-bit) |
| Tuple | 2 words + elements |
| List | 1 word + 1 word per element + elements (a cons cell is 2 words) |
| String as charlist | "1 word + 2 words per character" |
| Binary | "3-6 words + data (can be shared)" |
| Small map (≤ 32 keys) | 5 words + keys and values |
| Large map (> 32 keys) | N × F words, F ≈ 1.6–1.8 (a HAMT) |
| Fun | "9..13 words + the size of environment" |
| Erlang process | "338 words when spawned, including a heap of 233 words" (the OTP 27 guide measures 327) |
| ETS table | "Initially 768 words + the size of each element (6 words + the size of Erlang data)" |

### Areas

| Area | What lives there | Freed by |
| --- | --- | --- |
| Process heap + stack (one block, growing toward each other) | All boxed terms the process creates; stack frames | The process's GC; everything at process exit |
| Heap fragments | Terms that did not fit (a BIF result, a message) attached to the young heap | Next GC of that process |
| Message queue | Messages, on the receiver's heap (`on_heap`) or in fragments (`off_heap`) | GC once received and dropped |
| Binary heap (off-heap) | Binaries > 64 bytes, shared by refcounted handles from any processes | Refcount reaching 0 |
| Literal area (1 GB virtual reserved by default) | Module constants, `persistent_term` values | Module purge / `persistent_term` erase (copies them into processes still using them) |
| ETS tables | Rows (copied in and out) | `:ets.delete/1` or owner process exit |
| Atom table | Atom names | Never |
| NIF memory | `enif_alloc`, resource objects | Explicit free / resource destructor at last-handle GC |

There is no stack allocation of objects, no arena the user controls, no value types and no layout control (OTP 29 native records are still boxed terms). The stack is not a fixed-size OS stack: it shares the heap block, so deep recursion uses heap space.

## 3. Who frees, and when

### The per-process collector

**(real, ERTS *GarbageCollection*)**

> Erlang manages dynamic memory with a tracing garbage collector. More precisely a per process generational semi-space copying collector using Cheney's copy collection algorithm together with a global large object space.
> Each Erlang process has its own stack and heap which are allocated in the same memory block and grow towards each other. When the stack and the heap meet, the garbage collector is triggered and memory is reclaimed. If not enough memory was reclaimed, the heap will grow.

A **semi-space copying** collector copies live terms from "from space" to "to space" and drops the rest wholesale; allocation is a pointer bump. The compiler emits one `test_heap` per straight-line block; if it fails, a GC starts (or is deferred into heap fragments).

**Generational**: survivors of one minor collection (terms below the "high-watermark") are promoted to an **old heap** that minor GCs do not scan. A **fullsweep** collects both, triggered when the old heap fills, by `fullsweep_after` (N minor GCs), or by `:erlang.garbage_collect/0`.

The usual cost of generational GC, a **write barrier** on every pointer store, is absent: **(real, same doc)**

> any term on the young heap can reference terms on the old heap but *no* term on the old heap may refer to a term on the young heap. … Fortunately, this comes naturally for Erlang because the terms are immutable and thus there can be no pointers modified on the old heap to point to the young heap.

Heap sizing: starts at 233 words, grows along a Fibonacci-like sequence, then "at about 1 mega words the heap only grows in 20% increments"; shrinks when live data falls below 25%.

### Process exit

When a process ends (normally, by crash or by `kill`), its heap, stack, message queue and fragments are freed as blocks, its binary handles are released, and the resources it owns (ports, ETS tables without heirs, monitors, links) are closed. No tracing is needed. Short-lived processes that never GC are a documented pattern: "If the minimum heap size is calculated properly, the process might not have to do any garbage collections at all" (efficiency guide).

### Off-heap binaries (reference counting)

**(real, ERTS *GarbageCollection*, "Binary heap")**

> The binary heap works as a large object space for binary terms that are greater than 64 bytes … The binary heap is reference counted and a pointer to the off-heap binary is stored on the process heap. To keep track of when to decrement the reference counter of the off-heap binary, a linked list (the MSO - mark and sweep object list) containing funs and externals as well as off-heap binaries is woven through the heap. After a garbage collection is done, the MSO list is swept and any off-heap binary that does not have a move marker written into the header words has its reference decremented and is potentially freed.

So the refcount is decremented **at the holder's next GC**, not when the handle becomes unreachable. A **virtual binary heap** per process counts the bytes of off-heap binaries it references and triggers GC earlier when that number grows: "This approach does not catch all problems with binary memory not being released soon enough, but it does catch a lot of them."

OTP 27 rewrote the runtime's binary handling; the efficiency guide says its description "has not yet been updated to describe the implementation in Erlang/OTP 27" because "practically speaking, not much has changed from an efficiency and optimization perspective."

### Literals

Literals are "left in place and not copied" by every GC. When a module is unloaded, "the literal will be copied to the heap of all processes that hold references to that literal" (efficiency guide). `persistent_term` stores values in the same literal area: "Term lookup (using `get/1`) is done in constant time and without taking any locks, and the term is **not** copied to the heap", but replacing or erasing one runs a global pass in which every process scans its heap and those still holding the term do a fullsweep and copy it (persistent_term docs).

### Cost per operation

| Operation | Cost |
| --- | --- |
| Allocate | Bump pointer; one `test_heap` per block |
| Minor GC | Proportional to the process's live young data; only that process pauses |
| Fullsweep | Proportional to the process's total live data |
| `send` | Size of the message (flattened, sharing lost) + allocation in receiver |
| Off-heap binary reference | Refcount increment (atomic, the binary may be shared across schedulers) |
| ETS insert/lookup | Copy of the row in/out |
| `persistent_term.get` | Hash lookup, no copy |
| `persistent_term.put` on a non-immediate value | Copy of the hash table of keys + global GC pass |

## 4. Static vs runtime: what is checked when

| Property | Compile time | Run time | Not at all |
| --- | --- | --- | --- |
| No use-after-free | (by construction: no `free`) | | |
| No dangling pointers into another process | | Enforced by copying | |
| No data races on terms | (by construction: immutability + isolation) | | |
| Data races on ETS / atomics / NIF memory | | ETS has per-table concurrency options; atomics are atomic | NIF code |
| In-place update of a tuple is safe | `beam_ssa_destructive_update` proves the old value dead (OTP 27) | | |
| Binary append reuses the buffer | Compiler hints (OTP 26) | Runtime checks it is the latest version, copies otherwise | |
| A process stays within a heap budget | | `max_heap_size` (checked only at GC) | Default off |
| Atom table not exhausted | | Hard limit (1,048,576 default) | |
| Mailbox growth bounded | | | Not checked (unbounded queues) |
| Resource closed on error | | Owner process exit | |

## 5. Aliasing, sharing and mutation

Within one process, terms share structure freely: `{t, t, t}` stores `t` once; updating a map shares untouched parts; `%{jane | name: "J"}` on a struct shares the key layout ("both `john` and `jane` share the same key structure in memory", structs guide). There is no observable identity, so sharing never changes meaning.

Sharing is **lost** at process and table boundaries. **(real, efficiency guide "Loss of Sharing")**

```erlang
kilo_byte() ->
    kilo_byte(10, [42]).
kilo_byte(0, Acc) ->
    Acc;
kilo_byte(N, Acc) ->
    kilo_byte(N-1, [Acc|Acc]).
```

```text
2> erts_debug:size(efficiency_guide:kilo_byte()).
22
3> erts_debug:flat_size(efficiency_guide:kilo_byte()).
4094
```

> Shared subterms are _not_ preserved … When a term is sent to another process; When a term is passed as the initial process arguments in the `spawn` call; When a term is stored in an Ets table.

A 22-word term becomes 4,094 words on the other side. ("It is possible to build an _experimental_ variant of the runtime system that will preserve sharing when copying terms by giving the `--enable-sharing-preserving` option".)

### Mutation that exists

| Mechanism | Scope | Notes |
| --- | --- | --- |
| Compiler destructive update (OTP 27) | Tuples, records, binaries proven unshared | Invisible; an optimization |
| Binary append | `<<acc::binary, x>>` in a loop | Runtime keeps spare capacity; appending to an older version forces a copy (efficiency guide example: "the runtime system _copies_ the contents of `Bin1` to a new refc binary") |
| Process dictionary | One process | `Process.put/get`; discouraged |
| ETS | Tables shared by processes | Rows copied in and out; updates atomic per row |
| `:atomics`, `:counters` | Global arrays of 64-bit integers | Truly mutable, shared, lock-free |
| A process's state | One process | The idiomatic "mutable variable": a GenServer |

## 6. Linearity, affinity, uniqueness in the types

None. No term is linear or unique at the language level; values may be used any number of times. Uniqueness exists only **inside the compiler**: the alias analysis (`beam_ssa_alias`) and destructive-update pass infer that a value is unshared and mutate it in place, and binary matching keeps a mutable "match context" only "if it knows that the match context will not be shared. If it would be shared, the functional properties (also called referential transparency) of Erlang would break" (efficiency guide). OTP 28 notes say the alias analysis became "less conservative". This is inferred uniqueness with no annotations, like Lean's or Koka's reuse but decided statically and conservatively rather than by a runtime refcount check.

## 7. Closures

A fun is a heap object: a pointer to its code entry (module + index), arity, and an **environment** of captured values copied into the fun when it is created (9–13 words + environment). It can be called any number of times; captured values are immutable. **(sketch)**

```elixir
big = File.read!("data.bin")       # off-heap binary
f = fn x -> x + byte_size(big) end # fun object on this heap; env = [handle to `big`]
f.(1); f.(2)                       # fine: nothing is consumed
spawn(fn -> f.(3) end)             # the spawned process gets a copy of the fun and its env;
                                   # `big` is shared by refcount, small captures are copied
```

The Elixir anti-patterns guide warns that captures copy more than they seem to: **(real, "Sending unnecessary data")**

```elixir
spawn(fn -> log_request_ip(conn.remote_ip) end)
```

> This will still copy over all of `conn`, because the `conn` variable is being captured inside the spawned function.

```elixir
ip_address = conn.remote_ip
spawn(fn -> log_request_ip(ip_address) end)
```

Sending a fun to another **node** serializes it as (module, index, module MD5, captured values); the receiver must have the same module version loaded or loadable ([runtime](runtime.md#5-distribution-and-what-a-serialized-closure-is)). A local fun keeps its module's *old* code alive: if a process holds a fun into old code when a third version is loaded, the code server purges the old code and kills processes "lingering in it" (reference manual).

## 8. Cyclic and shared data

The heap is **acyclic**: an immutable term can only point to terms that existed before it, so no cycle can be built from terms. (This is also why the copying GC needs no cycle handling and why old→young pointers cannot exist.) Graphs, parent pointers and doubly linked lists are encoded:

| Need | Encoding |
| --- | --- |
| Graph | Map of `id => %{edges: [id]}`; the functional `graph` module (OTP 29); `:digraph` (mutable, backed by ETS tables, must be deleted explicitly) |
| Parent pointer | Store the parent's key, look it up in the map |
| Mutable shared node | A process per node (an actor graph) or an ETS row |
| Cache | ETS table (`:read_concurrency`), `persistent_term` for rarely changing data, or a GenServer |
| Shared immutable large data | A binary (refcounted), a literal, or `persistent_term` |

Cycles *between processes* exist (A holds B's pid and vice versa); pids are just identifiers, so they never keep a process alive: a process lives until it returns or is killed, regardless of references.

## 9. Resources that are not memory

Resources are owned by **processes**. A file opened with `File.open/2` is an I/O device process linked to the opener; a socket or port has a controlling process; an ETS table has an owner. When the owner exits, for any reason, the resource is closed. **(sketch; APIs real)**

```elixir
# 1. scoped by a function: closed when the function returns or raises
File.open("log.txt", [:write], fn file ->
  IO.write(file, "hello")
end)

# 2. explicit cleanup
{:ok, file} = File.open("log.txt", [:write])
try do
  IO.write(file, "hello")
after
  File.close(file)
end

# 3. ownership: if this process is killed, the file process (linked) and port die with it
```

What happens on failure: `after` runs on raise, throw and normal exit, but **not** when the process is killed with `:kill` (no code runs). The link/ownership rule still closes the resource, which is why process exit is the reliable cleanup and `after` is the convenient one. An ETS table can name an **heir** to inherit it. OTP behaviours run `terminate/2` on `:shutdown` only if the process traps exits ([effects](effects.md#4-supervision-trees-lifecycle-as-structure)).

NIF **resource objects** wrap native memory or handles; their destructor runs when "the last handle term is garbage collected by the VM and the resource is released with `enif_release_resource`" (NIF manual), i.e. at an unpredictable GC, so long-held native resources usually also get an explicit close function.

## 10. Effects, continuations and async

There are no continuations or effect handlers. The only suspension point is `receive`, which parks the process with its whole stack and heap; a parked process costs its heap. Two tools reduce that:

**(real, `erlang:hibernate/3` docs)**

> `erlang:hibernate/3` discards the call stack for the process, and then garbage collects the process. After this, all live data is in one continuous heap. The heap is then shrunken to the exact same size as the live data that it holds (even if that size is less than the minimum heap size for the process).

OTP 28 added `erlang:hibernate/0`, which keeps the stack. GenServers hibernate with `{:noreply, state, :hibernate}` or `hibernate_after`.

Cancellation is killing a process, which frees its memory immediately and completely. Compared with effect-ts, where an interrupted fiber's data stays in the shared JS heap until the JS GC finds it, BEAM cancellation has an exact memory cost model. Multi-shot resumption does not exist.

## 11. Concurrency

Terms cannot be shared mutably between processes, so **data-race freedom on terms is by construction** (isolation + immutability), with no type-level discipline such as `Send`/`Sync`. The shared mutable things are a closed list: ETS (with `:read_concurrency`, `:write_concurrency`, `:decentralized_counters` options), `:atomics`, `:counters`, `persistent_term` (rare writes), and NIF memory (the NIF author's problem: "Resource objects also require synchronization if you treat them as mutable"). Refcounts on off-heap binaries are updated atomically because handles live in processes on different schedulers.

Armstrong's thesis states the design: "Processes have 'share nothing' semantics … Message passing is the only way to pass data between processes … Since nothing is shared, everything necessary to perform a distributed computation must be copied." Copying is the price, and it is what makes the same code work across machines.

## 12. Escape hatches

| Hatch | What it allows | Risk |
| --- | --- | --- |
| NIFs (`erl_nif`) | Native code in the scheduler thread; raw `enif_alloc`; mutable binaries until made into terms | "A native function that crashes will crash the whole VM"; no preemption; memory unsafety |
| Resource objects | Native structs with GC-driven destructors, passed around as opaque terms | Destructor timing unknown; must synchronize if mutable |
| `enif_make_resource_binary` | A binary whose bytes are native memory (e.g. `mmap`), freed by the resource destructor | Lifetime tied to GC |
| `:atomics` / `:counters` | Shared mutable integers | Only integers |
| ETS | Shared mutable tables | Copy costs; table leaks if owner lives forever |
| Process dictionary | Per-process mutable map | Hidden state |
| `binary_to_term/1` on untrusted data | Can create atoms and funs | Atom exhaustion, code execution via funs (`[:safe]` mitigates) |
| Dirty schedulers | Long native work off the normal schedulers | Still no memory isolation |

There are no custom allocators in user code; the VM's `erts_alloc` has many tunable allocator instances (`+M…` flags), including the `+MIscs` literal area size.

## 13. What can still go wrong

| Failure | Possible? | Ruled out / mitigated by |
| --- | --- | --- |
| Use-after-free, double free, dangling pointer | No (in Erlang/Elixir code) | No `free`; immutability; copying |
| Data race on terms | No | Isolation |
| Global GC pause | Mostly no | Per-process GC; but `persistent_term` updates scan all processes |
| Out of memory (node-wide) | **Yes**: one process's heap or mailbox can exhaust the node | `max_heap_size` per process: "the runtime system sends an untrappable exit signal with reason `kill` … The size check is only done when a garbage collection is triggered" |
| Binary leak | **Yes**: a process that keeps a small sub-binary, or rarely GCs while touching many large binaries, keeps them alive | `:binary.copy/1` for slices, hibernate, `fullsweep_after`, virtual binary heap heuristics; `include_shared_binaries` in `max_heap_size` |
| Atom exhaustion | **Yes**: 1,048,576 atoms by default, never collected; exceeding the limit is fatal to the node (from general knowledge; not quoted from docs) | `String.to_existing_atom`; 1.21 renamed `to_atom` to `to_unsafe_atom` and deprecated atom interpolation |
| Mailbox growth | **Yes** | Back-pressure libraries (GenStage), `system_monitor` for long queues (OTP 27), `message_queue_data: :off_heap` |
| Loss-of-sharing blow-up | **Yes** (22 → 4,094 words in the guide's example) | Send smaller data; `persistent_term` |
| Stack overflow | Not as a crash: the stack grows in the heap block; deep non-tail recursion consumes memory until `max_heap_size` or OOM | Tail recursion for loops ("_must_ be tail-recursive") |
| Fragmentation | Within processes no (compacting); in off-heap allocators yes | `erts_alloc` carrier migration |
| Memory held by old code | Yes: a lingering process keeps old module code and literals | Purge kills lingering processes |
| NIF memory errors | Yes | None in the VM |

The `max_heap_size` docs advise observing before enforcing: "run it in production with `kill` set to `false` and inspect the log events to see what the normal peak sizes of the processes in the system is". The Elixir type-system tests themselves cap their own process: `Process.flag(:max_heap_size, %{size: 25_000_000, kill: true, error_logger: false})` (`recursive_test.exs`, real).

## 14. Proofs and erasure

n/a: Elixir has no prover. The type system is erased and says nothing about memory.

## 15. Other targets

| Target | Memory model |
| --- | --- |
| BEAM interpreter (no JIT) | Identical |
| AtomVM (microcontrollers; Wasm via emscripten) | Its own minimal VM running BEAM bytecode; memory management details not read for this page (unverified) |
| Popcorn (browser, Wasm) | "a BEAM virtual machine compiled to WebAssembly" with "OTP processes, message passing, and supervision": the VM's own heaps inside Wasm linear memory, not the JS GC (inferred from the README; not verified in source) |
| Gleam's JavaScript target (a different language) | Plain JS objects under the JS GC; no processes, no per-process heaps; "Tuples are JS arrays and must never be mutated" |
| Elixir → JS | No official compiler |

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| New process = 327 words (2,616 bytes), heap 233 words | Efficiency guide, shell session on OTP 27 | Reproducible measurement |
| GC cost "proportional to the amount of live data on the heap" (copying) | ERTS GC doc | Algorithmic property |
| `persistent_term.get` is constant time, lock-free, no copy | `persistent_term` docs | Vendor claim |
| Default `on_heap` messages "potentially faster" but use "more memory for a longer time" than `off_heap` | ERTS GC doc | Qualitative |
| OTP 27 tuple destructive update: "less copying but also … less garbage" | OTP 27 notes | No numbers |
| 22 → 4,094 words after loss of sharing | Efficiency guide | Reproducible |

No primary source found for GC pause distributions or throughput comparisons with RC or ownership-based runtimes.

## 17. What it costs the programmer

No annotations, no ownership errors, no lifetime errors: there are no memory-related compiler errors to show. The costs are in design and operations:

- Every boundary is a copy, so data placement is an architecture decision (what lives in which process; what goes in ETS; what goes in `persistent_term`). The `Task` docs and anti-patterns guide spend pages on not copying too much ("The code above copies over all of `large_data`").
- Large binaries invert the rule: they are shared, and slicing them can leak.
- Atoms are a global, unbounded resource; converting input to atoms is a memory bug.
- Some structures are awkward: anything with in-place mutation (arrays, graphs with back pointers, mutable caches) must be a map of ids, an ETS table, `:atomics`, or a process.
- Tuning is per process at run time (heap sizes, hibernation, GC options), not per type at compile time.

## 18. Rosetta: six small tasks

### 1. In-place map

Lists are immutable; `Enum.map/2` allocates a new list and the old one becomes garbage (collected with the process's next GC). There is no way to write "mutate this list". **(sketch)**

```elixir
doubled = Enum.map(list, &(&1 * 2))          # new list; old one garbage if unreferenced
```

The compiler may reuse a *tuple* in place when it proves the old value dead (OTP 27). For a genuinely mutable array of integers, `:atomics` is shared mutable memory: **(sketch; API real)**

```elixir
ref = :atomics.new(1_000, signed: true)
for i <- 1..1_000, do: :atomics.put(ref, i, :atomics.get(ref, i) * 2)
```

### 2. Call a closure twice

Works; captured values are immutable and stay referenced by the fun's environment. **(sketch)**

```elixir
apply_twice = fn f, x -> f.(f.(x)) end
prefix = String.duplicate("a", 1_000)         # off-heap binary (> 64 bytes)
f = fn s -> prefix <> s end                   # env holds a handle to `prefix`
apply_twice.(f, "x")                          # fine; each call allocates a new result binary
```

### 3. Tree with parent pointers, then free it

A term cannot point to its parent (that would be a cycle). Store ids. Freeing is dropping the last reference; the GC reclaims it. **(sketch)**

```elixir
tree = %{
  1 => %{parent: nil, children: [2, 3]},
  2 => %{parent: 1, children: []},
  3 => %{parent: 1, children: []}
}
parent_of_2 = tree[tree[2].parent]
tree = nil                                    # unreachable → freed at this process's next GC
```

With `:digraph` (ETS-backed, mutable) freeing is explicit: `:digraph.delete(g)`, or the owner process's exit.

### 4. Open a file, use it, guarantee it is closed

**(sketch; APIs real)**

```elixir
File.open("out.txt", [:write], fn file ->
  IO.write(file, "step 1")
  raise "middle step fails"                   # File.open/3 closes the file, then re-raises
end)
```

Even if this process is killed with `:kill` (no `after` runs), the file's I/O-device process is linked to it and exits too, closing the descriptor.

### 5. Share a large immutable value between two concurrent tasks without copying

Ordinary terms (maps, lists) **are copied** into each task. Two ways avoid it: make the value a binary (refcounted, shared), or put it in `persistent_term` (read without copying). **(sketch)**

```elixir
blob = File.read!("model.bin")                # off-heap binary: tasks share it by refcount
t1 = Task.async(fn -> checksum(blob) end)
t2 = Task.async(fn -> byte_size(blob) end)

:persistent_term.put({MyApp, :config}, big_map)   # copied once into the literal area
t3 = Task.async(fn -> :persistent_term.get({MyApp, :config}).feature_x end)   # no copy on get
```

The cost moves to updates: replacing `{MyApp, :config}` triggers a global GC scan of all processes.

### 6. Use after free / use after move

There is no free and no move. Sending a value gives the receiver a copy and leaves the sender's value intact, so "use after send" just works. **(sketch)**

```elixir
data = %{a: 1}
send(pid, data)
data.a                                        # => 1: still valid; the receiver has its own copy
```

The closest analogues are runtime errors on *resources*: using an ETS table after `:ets.delete/1` raises `ArgumentError` (in recent OTP the error explains that the table identifier does not refer to an existing table; wording not copied from a source), and writing to a closed file device returns `{:error, :terminated}` or raises in the `!` variants (unverified wording).

## 19. Takeaways as options

| Option | What it buys | What it costs |
| --- | --- | --- |
| **Isolation instead of sharing**: per-actor heaps, copy on send | No global pauses, no data races, crash = free, location transparency for distribution | Copies; large data needs special shared kinds; the programmer designs data placement |
| Per-actor tracing GC without write barriers (immutable heap) | Simple, cheap generational GC | Still a GC (excluded by the "native without GC" preference unless actors are tiny and short-lived) |
| Actor heaps managed by RC or regions instead of tracing | Could combine BEAM isolation with GC-free native code | Unexplored here; RC needs cycle-freedom, which immutable acyclic heaps give for free |
| Free a whole actor heap on exit (region per actor) | O(1) bulk free; exact cancellation cost | Long-lived actors still need in-actor reclamation |
| Refcounted shared large objects (binaries) | Zero-copy sharing of bulk bytes | Leak through slices; refcount updated at GC time, not eagerly |
| A literal area for compile-time and rarely-changed values | Zero-copy global reads | Expensive updates (global scan) |
| Shared mutable state limited to a closed list of primitives (ETS, atomics) | Race freedom elsewhere by construction | Awkward mutable data structures |
| Compiler-inferred uniqueness for in-place update (no annotations) | Functional code gets mutation where safe | Unpredictable; no way to require it |
| Per-actor heap budgets (`max_heap_size`) | Containment of runaway memory | Checked at GC only; tuning by observation |
| Leave: unbounded atom table | — | A whole class of DoS bugs |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §3.3](../../memory-concepts.md#33-generational-collection-and-write-barriers) presents the write barrier as the unavoidable "catch" of generational GC ("every pointer store goes through a write barrier"). The BEAM is a widely deployed counterexample: because terms are immutable, old→young pointers cannot be created, and its generational collector has no write barrier (ERTS *GarbageCollection*). Mutation (ETS, process dictionary) lives outside the GC'd heap.
- [memory-concepts.md §12.6](../../memory-concepts.md#126-concurrency-and-data-race-freedom) lists data-race-freedom techniques and puts tracing GC under "No". It omits **share-nothing isolation** (Erlang/Elixir): a tracing GC per process plus copy-on-send gives data-race freedom on all language values, with no type discipline. Not a contradiction of a stated fact, but a missing row that changes the table's conclusion.
- [memory-concepts.md §3.7](../../memory-concepts.md#37-costs-for-a-language-that-is-both-native-and-javascript) says tracing GC makes destruction time non-deterministic, so files and sockets need `finally`/`using`/`defer`. On the BEAM, resource release is deterministic at *process* granularity (owner exit closes ports, files, tables) even though memory is traced; this is a third option besides destructors and `finally`.
- No existing page in this folder predates this one, so there are no contradictions within `languages/elixir/`.

## Sources

- ERTS internal doc *Erlang Garbage Collector*, OTP `master`: `erts/emulator/internal_doc/GarbageCollection.md` — read in full (collector, generations, no write barrier, heap sizing, literals, binary heap, MSO list, virtual binary heap, message allocation strategies).
- OTP efficiency guide, `master`: `eff_guide_processes.md` (process size, sending, receive optimization, literal pool, loss of sharing), `binaryhandling.md` (refc/heap/sub binaries, match contexts, append, OTP 27 caveat), `memory.md` (size table), `system_limits.md` (atoms, processes) — read in full.
- `erts/preloaded/src/erlang.erl` docs: `process_flag(max_heap_size, _)`, `hibernate/0,3`, `fun_info/1`; `erts/preloaded/src/persistent_term.erl` moduledoc — read in full.
- `erts/doc/references/erl_nif.md`: description, functionality (resource objects, threads), lengthy work.
- OTP reference manual `code_loading.md` (old/current code, purge).
- OTP release notes 26–29 (binary append compiler support, OTP 27 tuple destructive update, OTP 28 alias analysis, OTP 29 `graph` module, `array` serialization change).
- Elixir `main`: `pages/anti-patterns/process-anti-patterns.md` ("Sending unnecessary data"), `pages/getting-started/structs.md`, `lib/elixir/lib/task.ex` moduledoc ("Tasks are processes"), `CHANGELOG-1.21` (atom API renames), `test/elixir/module/types/recursive_test.exs` (`max_heap_size` use).
- Armstrong thesis (2003) §2.4.3 "Process isolation".
- AtomVM README, Popcorn README, Gleam externals docs (targets).
- Not verified in a primary source: the exact behaviour and message when the atom table is full; the exact error text for ETS use after delete and closed files; AtomVM's and Popcorn's internal memory management.
