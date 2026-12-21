# Ur/Web: memory model

Ur/Web's server code runs without a garbage collector and without reference counting. Each worker thread owns a private heap; every request allocates into it by bumping a pointer, and the whole heap is reset when the request ends, aborts or is retried. Inside a request, the compiler wraps any sub-expression whose *type* contains no pointers in a nested region that is freed in constant time when the sub-expression finishes. This is safe without a region type system because Ur is pure and the language has no server-side mutable memory at all: anything that must outlive a request goes into the SQL database (or into top-level constants computed once at start-up). The browser side is ordinary JavaScript on the browser's GC.

Back to [overview](overview.md).

| | |
| --- | --- |
| Mechanism | Server: per-thread bump heap reset per request, plus compiler-inserted nested regions around pointer-free sub-expressions. Client: JavaScript GC |
| Decided when | Region boundaries at compile time (from types and syntax); heap reset at run time per request |
| GC? | No on the server; yes in the browser |
| RC? | No |
| Annotations the programmer writes | None. Indirectly: no closures or polymorphism that survive to run time on the server ([runtime.md](runtime.md#3-heuristic-compilation-well-typed-but-not-compilable)); FFI code must follow `uw_malloc` rules |
| Can go wrong at run time | Request heap exhaustion (`limit heap` → fatal error), heap growth by retry, stack overflow in deep non-tail recursion, peak memory of a large request, unbounded growth of start-up allocations or client-side JS state; FFI use-after-request bugs |

Snippets are labelled **(real)** when copied or abridged from the Ur/Web manual, the ICFP 2015 paper, or the runtime/compiler source (`src/c/urweb.c`, `src/cjr_print.sml`, commit `55a881f`), and **(sketch)** when written for this page. Nothing was compiled or run.

## 1. The model in one example

The ICFP paper's Fortunes handler: read rows, add one, sort, render **(real, ICFP'15 Figure 5)**:

```ur
table fortune : {Id : int, Message : string}
val new_fortune = {Id = 0, Message = "XXX"}

fun fortunes () =
    fs <- queryL1 (SELECT fortune.Id, fortune.Message FROM fortune);
    return <xml>
      <head><title>Fortunes</title></head>
      <body><table>
        <tr><th>id</th><th>message</th></tr>
        {List.mapX (fn f => <xml><tr><td>{[f.Id]}</td><td>{[f.Message]}</td></tr></xml>)
                   (List.sort (fn x y => x.Message > y.Message) (new_fortune :: fs))}
      </table></body>
    </xml>
```

After specialisation and fusion, the rendering step is one call that writes straight to the page buffer and returns the empty record, so the compiler wraps it in a region **(real, ICFP'15 §3.6)**:

```c
begin_region(ctx);
mapXprime_w(ctx, sort({.head = new_fortune, .tail = fs}));
end_region(ctx);
```

| Value | Lives in | Freed by | When |
| --- | --- | --- | --- |
| `new_fortune` | Static/global, initialised once at process start | Never | Process exit |
| `fs` (list of rows) | Thread heap, request region; strings copied out of the DB result with `uw_strdup` | Heap reset | End of request |
| `new_fortune :: fs` and all list cells built by `sort` (merge sort's intermediate lists too) | Thread heap, inner region | `end_region` | Right after `mapXprime_w` returns, in O(1) |
| The HTML | Page buffer (`ctx->page`), not the heap | Buffer reset | After the response is sent |
| `Id`, loop counters | C stack/registers | Function return | Immediately |

The ICFP paper: "the sorted list is only used to generate output via mapXprime_w, leading to an empty-record type for the whole expression. Therefore, the C rendering wraps it in begin- and end-region operations, so that all of the new list cells are freed immediately afterward, in constant time. The same optimization can apply inside of a larger loop ... so that this inferred region allocation can reduce the high-water mark of the Ur/Web heap by arbitrarily much."

## 2. Where values live

| Place | What lives there | Source |
| --- | --- | --- |
| Registers / C stack | `int`, `float`, `bool`, `char`, `time`, enum-like datatypes, records as C structs (named per record type) | ICFP'15 §2–3.5; Cjrize names every record type |
| Thread heap (`ctx->heap`) | Strings, lists, non-enum datatypes, `option` of non-pointer types, SQL and XML values (strings after Monoize), query result rows | `uw_malloc` in `src/c/urweb.c` |
| Page / script / header buffers | Response HTML, JavaScript, headers; grown separately with their own `limit page`, `limit script`, `limit headers` | manual §"limit" |
| Global C variables | Top-level `val`s, computed once by `uw_initializer` at start-up with `posix_memalign` while `amInitializing` is set | `src/cjr_print.sml` (`global_initializers`), `uw_malloc` |
| Per-context globals | FFI state via `uw_set_global(ctx, name, data, free)` | manual |
| SQL database | All persistent and cross-request state; also `client` and `channel` handles | manual, POPL'15 |
| Per-client server buffers | Queued channel messages for clients not currently polling | POPL'15 §3.2 |
| Browser heap | Client values, sources, signals, closures, DOM | JS runtime |

There is no layout control in the language: no unboxed annotations, no arrays, no packed types. Representation is chosen by the compiler: `option t` is a nullable pointer when `t` is a pointer type ("we represent NC with NULL", manual §"Writing C FFI Code"); enumerations are C `enum`s; other datatypes are tagged structs.

## 3. Who frees, and when

### The request heap

Allocation is a pointer bump with a bounds check **(real, `src/c/urweb.c`, abridged)**:

```c
void *uw_malloc(uw_context ctx, size_t len) {
  if (ctx->amInitializing) {                 /* start-up: real malloc, never freed */
    int error = posix_memalign(&result, sizeof(void *), len);
    ...
  } else {
    align_heap(ctx);
    uw_check_heap(ctx, len);                 /* grow if needed (see below) */
    result = ctx->heap.front;
    ctx->heap.front += len;
    return result;
  }
}
```

At the end of every request, and before every retry, the runtime resets the context: `uw_buffer_reset(&ctx->heap); ctx->regions = NULL;` (`uw_reset_keep_error_message`). That is the only "free" for request data. The context and its heap are kept for the thread's next request, so the memory is reused, not returned to the OS.

### Nested regions

`uw_begin_region` pushes the current heap front onto a region stack stored in the heap itself; `uw_end_region` pops it and moves the front back **(real)**:

```c
void uw_begin_region(uw_context ctx) {
  align_heap(ctx);
  regions *r = (regions *) ctx->heap.front;
  uw_check_heap(ctx, sizeof(regions));
  ctx->heap.front += sizeof(regions);
  r->next = ctx->regions;
  ctx->regions = r;
}

void uw_end_region(uw_context ctx) {
  regions *r = ctx->regions;
  if (r == NULL)
    uw_error(ctx, FATAL, "Region stack underflow");
  ctx->heap.front = (char *) r;
  ctx->regions = r->next;
}
```

The C printer inserts these around `e1` in `e1; e2` sequences, around the bound expression in `let x = e1 in e2` when `x`'s type is "not leaky", and around query loops whose accumulator type is not leaky (`src/cjr_print.sml`). "Not leaky" is a purely syntactic check on the type **(real, abridged)**:

```sml
val notLeakies = SS.fromList ["int", "float", "char", "time", "bool", "unit", "client", "channel",
                              "xhtml", "page", "xbody", "css_class"]

fun notLeaky env allowHeapAllocated =
    ... case t of
            TFun _ => false
          | TRecord n => all fields notLeaky
          | TDatatype (dk, n, cons) => (allowHeapAllocated orelse dk = Enum) andalso all constructors notLeaky
          | TFfi ("Basis", t) => SS.member (notLeakies, t) ...
          | TOption t | TList (t, _) => allowHeapAllocated andalso nl ok t
```

The ICFP paper gives the soundness argument in one sentence **(real, §3.6)**: "any expression of a pointer-free type may be evaluated in its own region, since there is no way for pointers to flow indirectly from within an expression to the rest of the code." Purity is what makes that true: there is nowhere else a pointer could be stored. The XML types (`page`, `xbody`) are on the list; the code suggests this is because rendered HTML is written to the page buffer rather than returned as a heap pointer, but the paper does not discuss it (**unverified**).

### Query results

Database rows arrive in a buffer the client library reuses on each `next_row`, so string columns are normally copied into the heap with `uw_strdup`. When the loop's accumulator type cannot hold a string (`wontLeakStrings`), the copy is skipped: "it is sound to skip the uw_strdup operations, because there is no place that the body could hide a string" (ICFP'15 §3.6).

### Growth by restart

When the heap is too small, `uw_check_heap` doubles it with `realloc`. If `realloc` moved it, every pointer into the old heap is invalid, so the runtime aborts and restarts the request **(real, `uw_buffer_check_ctx`)**:

```c
new_heap = realloc(b->start, next);
...
if (new_heap != b->start) {
  b->start = new_heap;
  uw_error(ctx, UNLIMITED_RETRY, "Couldn't allocate new %s contiguously; increasing size to %llu", desc, next);
}
```

"An Ur/Web server thread may run out of space in its private heap, but instead of running garbage collection in that situation, we simply allocate a new heap of twice the original size and abort and restart the transaction. Thread heaps do not shrink, so a given thread can only experience a few such restarts over its lifetime" (ICFP'15 §3.6). Past `limit heap N` the request fails with `Memory limit exceeded (heap)`. `minHeap` sets the starting size to avoid early restarts.

### Cost per operation

| Operation | Cost |
| --- | --- |
| Allocate | Align, compare, bump (plus rare `realloc` and restart) |
| Free one object | Not possible |
| End a region | Two pointer writes |
| End a request | Reset of a few buffer pointers |
| Read a DB string | One copy, unless proven unnecessary |
| Write/barrier, RC increment | None exist |

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| No pointer escapes a nested region | Compile time | Region placed only around expressions of pointer-free type; language has no server mutation |
| No pointer survives a request | By construction | No server-side mutable memory; cross-request state only in SQL |
| No closure exists at run time (server) | Compile time | Especialize/Reduce; Cjrize rejects leftovers ("Anonymous function remains at code generation") |
| No polymorphism at run time | Compile time | Unpoly/Specialize/Monoize |
| Heap is big enough | Run time | `uw_check_heap`, grow-and-restart |
| Request heap stays under a limit | Run time | `limit heap` |
| Stack depth | Not checked | Thread stack size from `URWEB_STACK_SIZE` (`src/c/request.c`) |
| FFI code respects `uw_malloc` rules | Not checked | Manual's rules only |
| Client memory | Run time | Browser GC |

## 5. Aliasing, sharing and mutation

Every server value is immutable, so aliasing is unobservable and sharing is free: passing a list to two functions copies nothing. There is no in-place update of anything on the server; "updating" a record or list builds a new one in the heap, and the old one dies at the end of its region or request. The only mutable things are outside the heap: the page buffer (append-only, via `write` in the Mono IR), the database, cookies, and on the client, `source` cells.

On the client, sources are mutable cells shared by reference; signals re-read them. Cooperative scheduling means no two threads ever touch a source at the same time ([effects.md](effects.md#5-client-concurrency-cooperative-threads)).

## 6. Linearity, affinity, uniqueness in the types

None. Ur's types have no modes, quantities or ownership; every value can be used any number of times. Region placement uses ordinary types (does the type contain a pointer?), not a separate region type system. This is the main contrast with Tofte–Talpin region inference (see [memory-concepts §7.1](../../memory-concepts.md#71-region-inference-toftetalpin-mlkit)): MLKit infers a region variable for every allocation and needs a GC fallback for programs that leak into outer regions; Ur/Web infers only "this sub-expression returns nothing pointer-like" and relies on the request boundary as the outermost region.

## 7. Closures

| Where | What a closure is |
| --- | --- |
| Server, after compilation | Nothing. Named local functions are lambda-lifted (Unnest); calls to higher-order functions are specialised to their function arguments (Especialize); free variables of the closure become extra parameters ("Those free variables become new parameters to the specialized functions", ICFP'15 §3.3). A program that needs a closure value at run time does not compile |
| Server → browser | A closure in an event handler or signal is shipped inside the page as an expression tree plus captured values, interpreted by the JS runtime (`exec1`) |
| In a link or form action | The target function's arguments and the closure's free variables are serialised into the URL; functions, XML and blobs may not be captured (manual §"The Structure of Web Applications") |
| Browser | Ordinary JavaScript closures, on the GC; closures referenced from rendered HTML are held in a global array and released when their `<dyn>` subtree is recomputed (POPL'15 §3.3) |

So a closure can be "called twice" freely (nothing is consumed), but it cannot be stored, put in the database, or sent from client to server.

## 8. Cyclic and shared data

Server data cannot be cyclic: values are immutable and built bottom-up, and there are no references. Graphs and trees with parent links are stored in SQL with integer keys; the demos do exactly that (`demo/tree.ur` uses a table with a nullable `Parent` column and a foreign key).

Within one request, sharing a sub-structure between several values (a DAG) is free and is freed with the request.

On the client, sources can point to structures containing other sources, so cycles are possible and the GC collects them. Clients and channels stored in database rows act as weak references: when a client leaves, rows holding them are deleted or nulled (manual §"Asynchronous Message-Passing").

## 9. Resources that are not memory

| Resource | Lifetime | Mechanism |
| --- | --- | --- |
| Database connection | Per thread, reused across requests | Runtime |
| SQL transaction | Per request | Commit or rollback by the runtime, always |
| Page/headers/cookies | Per request | Buffers; nothing sent until commit |
| FFI resources | Per request or per context | `uw_push_cleanup`/`uw_pop_cleanup` (run "if any kind of error condition arises"), `uw_register_transactional` `free` callback (run after commit or rollback, told whether a retry follows), `uw_set_global` with `free` |
| Files, sockets, processes | Not in the standard library | FFI only |

Errors and retries cannot skip cleanup: they `longjmp` to the request start, after which the runtime runs pending cleanups ("pending actions are executed in first-in-first-out order") and transactional rollbacks.

## 10. Effects, continuations and async

There are no user-visible continuations and no effect handlers, so there is no multi-shot resumption to account for. The two control mechanisms that interact with memory:

- **Server abort/retry** uses `setjmp`/`longjmp` to the start of the request. Because the request owns its heap, undoing memory effects is resetting one pointer: "it is easy to run each remote call with a fresh private heap, so that undoing heap effects is a constant-time operation" (POPL'15 §3.1). The FFI rule follows: "All pointers to the context-local heap ... become invalid at the start and end of any execution of a main entry point function ... if the request handler is restarted because of a uw_error() call with BOUNDED_RETRY or for any other reason, it is unsafe to access any local heap pointers that may have been stashed somewhere beforehand" (manual).
- **Client blocking calls** (`rpc`, `recv`, `sleep`) are compiled with internal continuation capture (CPS in Rpcify; the `K` form in the JS interpreter). These continuations are one-shot and live on the JS heap.

## 11. Concurrency

Server threads share no heap memory: "it allows us to give each server thread a private heap. An important consequence is that the C code we generate involves no sharing of C-level objects across threads, avoiding synchronization overhead in highly concurrent server operation. Synchronization only occurs in dividing HTTP requests across threads and in the off-the-shelf database-access libraries that we use" (ICFP'15 §3.6). Exceptions are the read-only start-up globals (§2) and runtime-internal structures for clients and message queues, protected by mutexes in `urweb.c`. Data races in user code cannot be written: there is no shared mutable memory to race on; all shared state is in the database under serialisable transactions.

The browser is single-threaded with cooperative threads.

## 12. Escape hatches

| Hatch | What it allows | Rule |
| --- | --- | --- |
| `uw_malloc` in C FFI | Allocate in the request heap | "There is no uw_free(), but you need to be careful not to keep ad-hoc C pointers to this area of memory ... it is almost never safe to store uw_malloc()ed pointers in global variables" (manual) |
| `malloc` in C FFI | Long-lived memory | Programmer frees it; "uses global data structures that may face contention" |
| `uw_set_global` | Per-context state with a `free` callback | "It is never safe to store uw_malloc()ed pointers in global variable slots" |
| `uw_register_transactional` | Commit/rollback/free callbacks | Handlers "should not access a context-local heap ... nor should any new calls to [uw_malloc] be made" |
| `lessSafeFfi` | Inline `ffi` declarations in `.ur` files | Opt-in; breaks auditability |
| JavaScript FFI | Arbitrary JS, including DOM mutation | "imperative DOM manipulation may confuse the Ur/Web runtime system" |

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free | Not in Ur code; yes in FFI C | No `free` in the language; FFI may stash heap pointers |
| Dangling pointer across region | No | Regions only around pointer-free types |
| Leak within a request | Bounded by the request | Everything is freed at request end; a long request's peak can still be large (regions only shrink pointer-free sub-computations) |
| Leak across requests (server) | Only through start-up globals, FFI `malloc`, or per-client message buffers for clients that have not yet timed out | No other long-lived memory |
| Heap growth restarts | Yes, rarely | Doubling; heaps never shrink, so a thread that once served a huge request keeps that much memory |
| Out of memory | Yes | `Memory limit exceeded (heap)` if a limit is set, else `realloc` failure |
| Stack overflow | Yes for deep non-tail recursion | Only self tail calls become loops (`goto restart`); stack size is a per-thread setting |
| GC pauses (server) | No | No GC |
| Fragmentation | Little | Bump allocation into one block per thread |
| Client-side leaks | Yes | JS GC; closures and sources held by live DOM |
| Compile-time "too higher order" | Yes | Not a run-time failure, but programs that would need run-time closures are rejected |

## 14. Proofs and erasure

n/a for memory. The Coq formalization of Featherweight Ur ([verification.md](verification.md#3-featherweight-ur-in-coq)) covers the type system's semantics, not the compiler or the region scheme. The region-safety argument is the informal one in ICFP'15 §3.6. Types, kinds, disjointness proofs and class dictionaries are all erased or specialised away before C.

## 15. Other targets

| Target | Memory model |
| --- | --- |
| Native server (C) | Regions as above |
| Browser (JavaScript) | Browser GC. The "too higher order" restrictions do not apply: "this warning only applies to server-side code, as client-side code runs in a normal JavaScript environment with garbage collection" (manual). The runtime keeps explicit closure slots and per-`<dyn>` source sets so it can unsubscribe and release them on re-render (POPL'15 §3.3) |
| SQL | The database manages its own memory and storage; this is where long-lived data is supposed to go |

So the same function can be fine on the client and rejected on the server if it keeps functions as data.

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| No GC, private heaps, no synchronisation in generated code | ICFP'15 §3.6 | Design statement, confirmed by reading `urweb.c` |
| TechEmpower fortunes: 219k req/s, rank 2/103 (Round 10, 2015); 637,818 req/s, rank 49/518 (Round 23, 2025) | ICFP'15 Table 1; Round 23 raw data (my computation, see [runtime.md](runtime.md#5-performance-evidence)) | Third-party benchmark; mostly measures fused HTML generation and prepared statements, not the allocator alone |
| Visit application: resident set "only about 10 MB" after days in production; 2.4 GB resident after the heaviest load test (N = 1000 users, 8 cores) | ICFP'15 §4.2 | Author-run, one machine |
| "the standalone web server generated for the demo uses less RAM than the bash shell" | Homepage | Unquantified |
| Region inference "can reduce the high-water mark of the Ur/Web heap by arbitrarily much" | ICFP'15 §3.6 | Qualitative; no measurement given |

No allocator microbenchmarks or memory-over-time measurements are published.

## 17. What it costs the programmer

No annotations, no lifetimes, no explicit frees. The costs are elsewhere:

| Cost | Example |
| --- | --- |
| No in-memory state between requests | Caches, counters, sessions must be SQL tables (or the experimental `-sqlcache` flag, or FFI) |
| Server code must be first-order after optimisation | Keep functions as leading curried arguments; no functions in records stored for later; polymorphic recursion fails |
| Errors arrive after type checking | "Anonymous function remains at code generation", pointing at generated code |
| Heavy computation is a poor fit | "the complex allocation pattern of a compiler will fall well beyond what Ur/Web's region analysis understands, and an Ur/Web program that needs to include such code is most likely best served by making a foreign function interface call to another language" (ICFP'15 §3.6) |
| No arrays, no in-place update | Lists and records only |
| FFI authors must follow heap rules | Manual §"Writing C FFI Code" |

The ICFP paper's own summary: "this simple region-based memory management is not suitable for all applications. Rather, it is tuned to provide good performance for typical Web applications that avoid heavy computation, focusing instead on querying data sources and rendering the results."

## 18. Rosetta: six small tasks

### 1. In-place map

Not expressible: there are no arrays and no mutation on the server. A list map allocates a new list in the request heap **(sketch)**:

```ur
fun doubleAll (xs : list int) : list int = List.mp (fn x => x * 2) xs
```

What happens: `List.mp` is specialised to the lambda (no closure), the new cells are bump-allocated, the old list stays until its region or request ends. If the result feeds only page output (pointer-free result), the whole computation runs in a nested region and is freed at once. On the client, the same code allocates JS objects collected by the GC.

### 2. Call a closure twice

**(sketch)**

```ur
fun applyTwice [a] (f : a -> a) (x : a) : a = f (f x)

fun handler (n : int) =
    let
        val prefix = "n=" ^ show n                      (* heap string *)
    in
        return <xml>{[applyTwice (fn s => prefix ^ s) "!"]}</xml>
    end
```

Accepted. On the server no closure is built: Especialize creates a copy of `applyTwice` for this call pattern, with `prefix` as an extra parameter, and Reduce probably inlines it entirely; `prefix` and both concatenations live in the request heap. If `f` were instead read from data computed at run time (a list of functions chosen by user input), the server build fails with "Anonymous function remains at code generation" or similar; the same code in a client `onclick` handler compiles to JS and works.

### 3. Tree with parent pointers

Not expressible as linked memory on the server (immutable, acyclic data). The idiom is a table, and the demo's tree renderer is a functor generic over which columns are the key and the parent link **(real, `demo/tree.ur`)**:

```ur
sequence s
table t : { Id : int, Parent : option int, Nam : string }
  PRIMARY KEY Id,
  CONSTRAINT F FOREIGN KEY Parent REFERENCES t (Id) ON DELETE CASCADE

open TreeFun.Make(struct
                      con id = #Id
                      con parent = #Parent
                      val tab = t
                  end)

and del id () =
    dml (DELETE FROM t WHERE Id = {[id]});
    main ()
```

"Freeing" the subtree is one `DELETE`; the database's `ON DELETE CASCADE` removes the descendants. Rendering it (`tree row None`) builds the HTML in the request heap, freed when the request ends. On the client, mutable links through sources are possible; the demo's buffer is a list whose tail is a source pointing at the next node **(real, `demo/buffer.ur`)**:

```ur
datatype lines = End | Line of string * source lines
type t = { Head : source lines, Tail : source (source lines) }

fun write t s =
    oldTail <- get t.Tail;
    newTail <- source End;
    set oldTail (Line (s, newTail));
    set t.Tail newTail
```

A parent pointer would be one more `source` field; the browser GC frees the structure when nothing references it.

### 4. Open a file, use it, guarantee it is closed

The standard library cannot open files. Through the C FFI, the guarantee comes from the request lifecycle **(sketch, using the real FFI API from the manual)**:

```ur
(* fileLines.urs, declared with `ffi fileLines` and `serverOnly FileLines.firstLine` in the .urp *)
val firstLine : string -> transaction string
```

```c
static void close_file(void *f) { fclose((FILE *)f); }

uw_Basis_string uw_FileLines_firstLine(uw_context ctx, uw_Basis_string path) {
  FILE *f = fopen(path, "r");
  if (!f) uw_error(ctx, FATAL, "cannot open %s", path);
  uw_push_cleanup(ctx, close_file, f);          /* runs if anything below aborts */
  char *buf = uw_malloc(ctx, 1024);             /* request heap; never freed by hand */
  if (!fgets(buf, 1024, f)) uw_error(ctx, FATAL, "empty file");
  uw_pop_cleanup(ctx);                          /* pops and runs close_file */
  return buf;
}
```

If the middle step fails, `uw_error` longjmps out and the runtime runs pending cleanups; if the request is retried, the function runs again from the start. `buf` is valid only until the request ends.

### 5. Share a large immutable value between two concurrent tasks

Two requests on two server threads can share a value only if it is a top-level constant (computed once by `uw_initializer` at start-up into `posix_memalign`ed memory, then read by every thread) or if it lives in the database **(sketch)**:

```ur
val table_of_primes : list int = sieve 100000      (* top-level: computed at start-up, shared read-only *)

fun page1 () = return <xml>{[List.length table_of_primes]}</xml>
fun page2 () = return <xml>{[List.nth table_of_primes 9999]}</xml>
```

No copy, no reference count, no synchronisation; the memory is never freed. (Whether the optimiser keeps a given top-level value as a global rather than inlining it at each use is decided by its size heuristics; **unverified** for this example.) On the client, two `spawn`ed threads share any value by reference under cooperative scheduling.

### 6. Use after free / use after move

Not expressible in Ur: there is no free, no move, and no way to name memory. The only place it can happen is FFI C that keeps a `uw_malloc` pointer past the request (**sketch**, a bug the manual warns about):

```c
static char *cached;                                  /* global */
uw_Basis_string uw_Bad_remember(uw_context ctx, uw_Basis_string s) {
  if (!cached) cached = s;                            /* s lives in the request heap */
  return cached;                                      /* next request: dangling */
}
```

Nothing rejects it; the next request reads memory the reset has already reused.

## 19. Takeaways as options

| Option | Gain | Cost |
| --- | --- | --- |
| Request-scoped bump heap with O(1) reset | No GC, no RC, no frees, trivial undo for transactional retry | Only works when nothing in memory outlives the request |
| "All long-lived state lives in an external store" as a language rule | Makes the above sound by construction; sessions, caches and queues become explicit | Every cross-request cache is a database round trip or an FFI escape |
| Nested regions placed by *type* (pointer-free result) instead of region inference | Simple, no region variables, big peak-memory wins for render-style code | Helps only when the result is pointer-free; no help for building large structures |
| Grow-by-restart instead of GC | No pauses; pointers never move during a request | Work is redone; heaps never shrink |
| Whole-program defunctionalisation so no closures exist at run time | No closure allocation, plain C | Some well-typed programs do not compile |
| Different memory models per target (regions native, GC in JS) | Each target uses what it has | One source with two sets of rules |
| Thread-private heaps with shared state only in a transactional store | No data races, no synchronisation in generated code | No shared in-memory structures at all |
| Start-up constants shared read-only across threads | Large immutable tables at zero per-request cost | Never freed; computed before serving |

For a language that wants native code without a GC *and* request-scoped runtimes (a Lambda invocation, a Worker request), the Ur/Web arrangement is the extreme point: it shows how far "pure + per-request arena + persistent state elsewhere" goes with no annotations, and where it stops (long-lived in-memory state, heavy allocation, closures as data).

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md §7.1](../../memory-concepts.md#71-region-inference-toftetalpin-mlkit) concludes from MLKit that "Pure inference is not enough on its own; regions work best as a fast path." Ur/Web is a deployed counterexample for one domain: a region-only server runtime with no GC fallback, made sound not by better inference but by forbidding long-lived in-memory data (it lives in SQL) and resetting the heap per request, with grow-and-restart instead of collection. The primer's statement holds for general-purpose ML; it does not hold for request-scoped pure code with an external store. The primer does not mention Ur/Web.
- [design.md §12](../../design.md#12-memory-model) lists memory-model options without the "per-request arena + persistent state outside the heap" option, which is the model closest to Alchemy's request-scoped runtimes (Lambda, Workers). Not a contradiction; an omission.
- No existing page in this repository mentions Ur/Web, so there are no direct contradictions.

## Sources

- Ur/Web manual (`doc/manual.tex`, commit `55a881f`), read in full: `limit` and `minHeap` directives, FFI memory rules (`uw_malloc`, cleanups, transactionals, globals), client/server channel lifetimes, heuristic compilation.
- A. Chlipala, "An Optimizing Compiler for a Purely Functional Web-Application Language", ICFP 2015, http://adam.chlipala.net/papers/UrWebICFP15/UrWebICFP15.pdf, read in full: §3.6 regions, grow-and-restart, private heaps, `uw_strdup` elision, limits of the approach; §4 Visit memory figures.
- A. Chlipala, "Ur/Web: A Simple Model for Programming the Web", POPL 2015: §3.1 fresh heap per remote call, §3.3 client closure management.
- Runtime source `src/c/urweb.c` (`uw_malloc`, `uw_begin_region`, `uw_end_region`, `uw_buffer_check_ctx`, `uw_reset_keep_error_message`, `uw_initialize`), `src/c/request.c` (start-up initialisation, `URWEB_STACK_SIZE`), `src/cjr_print.sml` (`notLeakies`, `notLeaky`, `potentiallyFancy`, region insertion, `global_initializers`, `goto restart`), `lib/js/urweb.js` (`exec1`, sources).
- Demos `constraints.ur`, `buffer.ur`, `tree.ur`; https://github.com/urweb/urweb/tree/master/demo.
- In this repository: [memory-concepts.md](../../memory-concepts.md), [design.md §12](../../design.md#12-memory-model).
