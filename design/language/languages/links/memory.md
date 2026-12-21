# Links: memory model

Links has no memory model of its own: every value lives in a host's garbage-collected heap (OCaml's on the server, the browser's JavaScript engine on the client, the WasmFX GC proposal on an experimental branch), and the programmer never writes an annotation about memory. What makes Links interesting here is the other two things a memory model decides. **Where state lives**: the 2006 design moves the server's suspended computation into the browser as a serialised continuation, so the server holds nothing between requests, and the 2019 design keeps processes and channel buffers on a persistent server, which must then be freed when clients vanish. **Use-once values**: session-typed channels are linear, and Links is the language where multi-shot continuations were found to duplicate them, unsoundly, until control-flow linearity was added behind a flag. Back to [overview](overview.md); the pipeline is on [runtime](runtime.md#1-pipeline).

Version read: Links `master` at `7100e28` (2025-06-20; release 0.9.8 of 2023-11-16) and the `eio` branch (last commit 2026-12-13). Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | Host tracing GC: OCaml (server), JavaScript engine (client), Wasm GC (branch) |
| Decided when | Everything at run time; linearity of channels and of continuations at compile time |
| GC? RC? | GC on every tier; no reference counting |
| Programmer annotations | None for memory. For channels: session types, `linfun`, `-@`; for continuations: `xlin`, `lindo`, `=@` (opt-in flag) |
| What can go wrong at run time | Leaked server mailboxes and suspended callbacks when a browser vanishes; unbounded mailboxes; continuation payloads too large; stack overflow in the interpreter without a raised OCaml stack limit; without the control-flow-linearity flag, a channel duplicated by a multi-shot handler (a segmentation fault in the POPL 2024 example) |

---

## 1. The model in one example

A server function calls a client function in a loop. Read the comments for where each value is between steps. **(real, `examples/webserver/progress.links`; comments are mine)**

```links
fun showProgress(count, total) client {          # runs in the browser; count, total arrive as JSON numbers
 var percent = 100.0 *. intToFloat(count) /. intToFloat(total);
 replaceNode(<div id="bar" style="width:{floatToString(percent)}%;">|</div>,   # Xml value on the JS heap,
             getNodeById("bar"))                                               # copied into a DOM node
}

var one = 1;
fun compute(count, total) server {               # runs in the OCaml interpreter
 if (count < total) {
  showProgress(count, total);                    # (1) server builds its continuation: frames of
                                                 #     (IR var id, locals {count, total}); `one` is global, not sent
                                                 # (2) Marshal + base64 → HTTP response body; the request ends,
                                                 #     the OCaml GC can reclaim everything the evaluation held
                                                 # (3) the browser holds the string until showProgress returns,
                                                 #     then POSTs it back with the result
                                                 # (4) server unmarshals: a fresh copy of the frames on the OCaml heap
  compute(count+one, total)
 } else "done counting to " ^^ intToString(total)
}
```

Nothing is freed explicitly. Between (2) and (4) the server's memory for this computation is zero; the browser holds it, as text. "Note that no state whatsoever is maintained on the server when computation is moved to the client" (Cooper et al. 2006 §2.3).

## 2. Where values live

On the server every value is an OCaml variant; a closure is a code id and an environment record. **(real, `core/value.mli` and `core/serialisation.ml`, abridged)**

```ocaml
type primitive_value = [ `Bool of bool | `Char of char | `Float of float | `Int of int
                       | `XML of xmlitem | `String of string | `Database of … | `Table of … | … ]
(* plus `List, `Record of (string * t) list, `Variant of string * t,
   `FunctionPtr of (Ir.var * t option), `ClientFunction of string, `Continuation of …,
   `Pid, `SessionChannel, `AccessPointID, `SpawnLocation, `Socket, `Alien *)
```

| Place | What lives there | Layout control |
| --- | --- | --- |
| OCaml heap (server) | All server values, interpreter frames, mailboxes, channel buffers, process tables | None; records are association lists of labels |
| JavaScript heap (client) | Client values (records as objects tagged `_tag`, lists as cons cells), closures, CPS continuations, client processes | None |
| DOM | Mutable `DomNode`s; Links `Xml` values are immutable copies | Browser-owned |
| HTTP payloads | Serialised server continuations, closure environments | Text |
| Database | Tables; queries return copies | SQL |
| Stack | Host stack only; the client discards it periodically by `setTimeout` or a trampoline | None |

There are no arrays, no unboxed types, no value types, no regions. "Links does not support arrays" (Chevalier 2025 §4): the only collection is an immutable linked list, and `String` is a separate immutable base type.

## 3. Who frees, and when

The host GC frees every value. The runtime frees its own tables explicitly: process ids, mailboxes, endpoints, suspended return tokens. The `eio` branch spells out when. **(real, `HANDOVER.md` on `eio`, Step 3e)**

> A final result, error or Eio cancellation releases the active mailbox. Closing the client's current WebSocket releases its suspended return tokens. … If an HTTP-only client abandons a callback after exposing its PID, its mailbox can remain until runtime shutdown.

That last case was then narrowed with a browser beacon. **(real, `HANDOVER.md`, "Abandoned HTTP-only callbacks")**

> The browser now registers its document before its first RPC. On a `pagehide` with `persisted === false` it sends the document's private key in a beacon. Receiving that key releases suspended return tokens, mailboxes and queued messages, and cancels active RPCs belonging to that document. … A silent crash, an undelivered beacon or eviction of a previously cached page can still leave a callback until shutdown. The server has no positive evidence of abandonment in those cases.

Session channel buffers are freed when both ends are done; `End` was made linear in 0.9 for exactly this reason: "The `End` session type is now linear, and must be eliminated using `close`. This solves a class of memory leaks with session-typed applications" (CHANGES.md 0.9).

## 4. Static vs runtime: what is checked when

| Property | When | By what |
| --- | --- | --- |
| Use-after-free, double free | Not applicable | GC |
| Channel endpoint used exactly once | Compile time | Linear subkinding, session types |
| Channel `End` closed | Compile time | `End` linear since 0.9 |
| Continuation holding a channel resumed at most once | Compile time with `--track-control-flow-linearity`; not checked without it | Control-flow linearity |
| A value may be sent to the client | Run time | `jsonize_value'` raises "Can't jsonize" |
| A function runs on the right tier | Run time | Location hints ([tiers §2](tiers.md#2-location-annotations)) |
| A server payload from the client is well-formed | Not checked (no MAC; `Marshal`) | — |
| Mailbox growth | Not checked | — |
| Stack depth | Run time | Host stack; OCaml stack limit |

## 5. Aliasing, sharing and mutation

Values are immutable; variables are single-assignment. Aliasing is therefore harmless and invisible, and the interpreter shares structure freely. Mutable state exists only outside values: the DOM (`DomNode` is "a mutable reference (similar to a ref type in ML)", Cooper et al. 2006 §2.1), the database (`insert`/`update`/`delete`), and process state threaded through recursive receive loops. There is no `ref` type in the core language that I found, and no in-place update of values. Every crossing between tiers copies: JSON or `Marshal` produce a new value on the other side, so identity is not preserved.

## 6. Linearity, affinity, uniqueness in the types

Linearity is in the kinds, and it means usage, not exclusive ownership. **(real, Lindley & Morris 2017 §1.3)**

> Our notion of linearity corresponds to usage, not alias freedom. Thus, any unlimited type can be used linearly, but not vice versa.

**(real, `tests/sessions.tests`)**

```links
Linear identity
fun (x) {x}
stdout : fun : (a::Any) -> a::Any

Non-linear dup
fun (x) {(x, x)}
stdout : fun : (a) -> (a, a)
```

`a::Any` means "may be instantiated with a linear type"; plain `a` means unlimited. Inference defaults functions to unlimited, so linear functions (`linfun`, `-@`) need annotations where they matter. There is no affinity (dropping is not allowed for a linear endpoint, except by `cancel` with session exceptions), no uniqueness, and no use of linearity for memory. Effect rows carry a linearity too (`e::Row(Lin)`), for control-flow linearity (§10).

## 7. Closures

A closure is a code identifier and a captured environment, on both tiers. On the server it is `` `FunctionPtr (var, Some env) ``; to the client it travels as `{func, location, environment}` with the environment as JSON ([tiers §5](tiers.md#5-which-values-may-cross)). It can be called any number of times unless it captured a linear value, in which case it must itself be linear (`linfun`) and is called once. **(real, `tests/handlers.tests` regex, control-flow linearity suite)**

```
Using linear variables in unlimited continuations (1)
fun() {var lf = linfun(x) {x}; lf(1)}
stderr : @.*Type error: Variable .* of linear type .* is used in a non-linear continuation.*
```

Sending a closure elsewhere is routine (event handlers, `spawnClient`, call packages); the code is not sent, only its id, so the receiver must be running the same compiled program. Client closures cannot be serialised by value: they travel back to the server as a name or an index (`ClientFunction`, `ClientClosure`).

## 8. Cyclic and shared data

Immutable values cannot form cycles except through recursive functions; recursive types are equi-recursive (`mu a. …`) and describe trees, not graphs. Graphs are built with identifiers: process ids, DOM ids (`getNodeById`), database keys. Shared immutable data is shared by reference within one heap and copied across tiers. The DOM is cyclic (parent/child pointers) but owned by the browser and reached through `DomNode` operations.

## 9. Resources that are not memory

There are no destructors, `finally`, `defer` or scoped resources. Database connections are opened on demand and kept ("When a database expression is evaluated on the server a connection is automatically opened if one is not already open", quick-help). Channels are the resource the types protect, and failure is handled by cancellation: raising an exception cancels every endpoint in the discarded continuation, and a peer blocked on a cancelled endpoint raises in turn. **(real, Fowler et al. 2019 §5.5)**

> Should a process attempt to read from a when the buffer for a is empty, then the runtime will check to see whether b is in the set of cancelled endpoints. If so, then a is cancelled and an exception is raised in the blocked process … when a connection is closed, the runtime looks up the endpoints owned by the terminated client and notifies all other clients containing the peer endpoints.

## 10. Effects, continuations and async

On the server a captured continuation is a list of interpreter frames on the OCaml heap; resuming it twice runs from the same immutable frames twice, and the GC keeps them alive while either resumption may still run. Nothing is copied. That sharing is exactly what makes multi-shot resumption unsound for linear values, and Links is the worked example. **(real, Tang et al., POPL 2024 §1)**

```links
handle({
  var oc = outch();                       # oc : !Int.!String.End, a linear endpoint
  var msg = if (do Choose) 42 else 84;    # the continuation of Choose captures oc
  var oc = send(msg, oc);
  do Fail;
  var oc = send("well-typed", oc);
  close(oc)
}) {
  case <Fail> -> ()
  case <Choose => resume> -> resume(true); resume(false)   # oc used twice
}
```

"Running the program causes a segmentation fault when printing the received values, as it erroneously attempts to concatenate a string with an integer." With `--track-control-flow-linearity`, an operation whose continuation captures linear values must be declared control-flow-linear (`=@`) and its continuation is then itself linear. **(real, wiki "Control-flow linearity")**

```links
links> handle (g1()) {case <Choose =@ r> -> r(true) + r(false)};
<stdin>:1: Type error: Variable r has linear type
    `(Bool) {}~@ Int'
but is used 2 times.
```

The flag is off by default on `master` and `eio`. Across tiers, a continuation is serialised by value (Marshal), so resuming it twice from the client means two independent copies; nothing stops a browser from posting the same continuation twice, and the `eio` branch adds a one-use token for the mailbox attached to it, not for the continuation in general.

## 11. Concurrency

Processes share nothing at the language level: they communicate by messages and channels. Inside one OCaml process, messages are passed by reference (values are immutable, so this is unobservable); between client and server they are copied as JSON over WebSockets. There is no parallelism on the server: "Keep one OCaml domain" (`HANDOVER.md`). Data races cannot occur in Links code because there is no shared mutable state except the DOM (client, one thread) and the database (transactional, external).

## 12. Escape hatches

| Hatch | What it allows |
| --- | --- |
| `alien javascript` | Any JavaScript, at a trusted declared type; allocations and lifetimes are the browser's |
| OCaml primitives in `core/lib.ml` | Server built-ins; not user-extensible without rebuilding Links |
| `unsafe sig` | Asserts a recursive function's type without the `wild` effect it would infer, so prelude `map`/`concatMap` can be used in queries (`prelude.links`, `tests/annotations.tests`) |
| Disabling the CFL flag | The default; permits the #544 programs |

There are no raw pointers, allocators or arenas.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Use-after-free, double free | No | GC |
| Leak of server state for vanished clients | Yes | Documented on `eio`; narrowed by the `pagehide` beacon, not eliminated |
| Unbounded mailbox | Yes | Asynchronous sends, no back-pressure found |
| Large serialised continuations | Yes | The serialiser prints "Marshalled continuation larger than 4K" in debug mode; payloads grow with the captured frames |
| Stack overflow | Yes | OCaml stack (raise with `OCAMLRUNPARAM=l=…`); the client discards its stack by trampolining |
| Duplicated linear channel | Yes without the CFL flag; segmentation fault in the published example | #544 |
| Run-time type confusion from a forged payload | Possible in principle | `Marshal.from_string` on client-supplied bytes ([tiers §4.2](tiers.md#42-security-implications)) |
| GC pauses | Yes | Host GCs |

## 14. Proofs and erasure

n/a for the implementation: Links has no prover. The calculi have paper proofs about linear resources: `F°eff` "preserves the integrity of linear values in the sense that no linear value is discarded or duplicated", proved with "a linearity-aware semantics" (Tang et al. 2024, abstract), and FST/EGV are deadlock-free in their cores ([verification](verification.md)). Types are erased at run time except where the query compiler needs the row type of a table.

## 15. Other targets

| Target | Memory |
| --- | --- |
| JavaScript (main client target) | Browser GC; CPS closures for every continuation; whole prelude loaded |
| SQL | The database's; Links holds result lists in memory after the query |
| WasmFX (branch) | Wasm GC proposal for values, WasmFX stacks for continuations; multishot was a separate student's extension (Chevalier 2025 §5) |

## 16. Performance evidence

No memory measurements were found. The CLI flag `--measure_performance` "Prints measurements for memory and execution time" (`doc/settings.rst`), but no published numbers use it for memory. Time measurements are on [runtime §9](runtime.md#9-performance-evidence).

## 17. What it costs the programmer

Nothing for memory. For channels, every operation rebinds the endpoint and every path must close it. **(real, `examples/sessions/calc.links`)**

```links
sig user : (~Calc) ~> Int
fun user(s) {
  var s = select Mul s;
  var (x, s) = receive(send(6,send(7,s)));
  close(s);
  x
}
```

With control-flow linearity on, using a channel in the default (unlimited) effect scope fails, with an error about kinds rather than about effects. **(real, wiki "Control-flow linearity")**

```
links> fun(ch) {var x = if (lindo Choose) 42 else 84; close(send(x,ch))};
<stdin>:1: Type error: The function
    `send'
has type
    `(Int, !(Int).a::Session) ~b~> a::Session'
while the arguments passed to it have types
    `Int'
and
    `c::(Unl,Mono)'
```

The fix is `xlin;` at the start of the function, after which only control-flow-linear operations may be performed there.

## 18. Rosetta: six small tasks

### 1. In-place map

Impossible: there are no arrays and no mutation of values. A list map allocates a new list. **(real, `prelude.links`)**

```links
unsafe sig map : ((a) -b-> c, [a]) -b-> [c]
fun map(f, l) {
  switch (l) {
    case []     -> []
    case hd::tl -> f(hd) :: map(f,tl)
  }
}
```

Memory: n new cons cells on the host heap; the old list is collected when unreferenced.

### 2. Call a closure twice

**(sketch)**

```links
fun applyTwice(f, x) { f(f(x)) }

var big = [1..1000];
fun addLen(y) { y + length(big) }     # captures `big` by reference to the shared immutable list
applyTwice(addLen, 0)                  # 2000
```

Allowed for any unlimited closure. If `addLen` captured a session endpoint it would be a `linfun` and `applyTwice` would be rejected ("Non-linear use of linear function", `tests/sessions.tests`).

### 3. Tree with parent pointers

Immutable values cannot point back to their parent; a parent link is an identifier into a table (here an association list). **(sketch)**

```links
typename Node = (id:Int, parent:Maybe(Int), label:String);

var nodes = [(id=1, parent=Nothing, label="root"),
             (id=2, parent=Just(1), label="a"),
             (id=3, parent=Just(1), label="b")];

fun parentOf(n) {
  switch (n.parent) {
    case Nothing -> Nothing
    case Just(p) -> Just(hd(for (m <- nodes) where (m.id == p) [m]))
  }
}
```

Freeing: drop the reference to `nodes`; the GC reclaims it. In a web app the natural home is a database table with a `parent` column, queried with comprehensions. (`Maybe` replaced `Option` in 0.9.7.)

### 4. Open a file, use it, guarantee it is closed

There is no file API in the prelude that I found, and no `finally`/`bracket`. The resource Links protects is a session channel: a forked child that must close its end on every path, with failure cancelling the endpoint. **(real, wiki "Exceptions and Session Types")**

```links
fun go() {
  try {
    var t = fork (fun (s) { cancel(s) });
    var (res, _) = receive(t);
    res
  } as (x) in {
    "result: " ^^ intToString(x)
  } otherwise {
    "exception"
  }
}
```

The child discards its endpoint with `cancel`; the parent's `receive` raises instead of blocking forever. With `End` linear, forgetting `close` on a path is a type error.

### 5. Share a large immutable value between two concurrent tasks

**(sketch)**

```links
var big = [1..100000];
var p1 = spawn { ignore(length(big)) };
var p2 = spawn { ignore(sum(big)) };
```

Both server processes reference the same OCaml list; no copy, safe because it is immutable. Sending `big` to a client process (`spawnClient`) or across a WebSocket copies it as JSON.

### 6. Use after move

For ordinary values there is no move: using a value after passing it is fine (GC). For a session endpoint, reuse is rejected statically. **(sketch, consistent with `tests/sessions.tests`)**

```links
sig twice : (!Int.End) ~> ()
fun twice(c) {
  var c1 = send(1, c);
  var c2 = send(2, c);     # c used a second time: rejected (linear variable used 2 times)
  close(c1)
}
```

Fowler et al. (2019 §6): "Links will statically detect an unused endpoint (e.g. the developer forgets to finish a protocol) or an endpoint being used more than once". The exact error text for this program was not captured; the regex in the test suite is "Variable .* has linear type .* is used 2 times".

## 19. Takeaways as options

| Option | Evidence | Cost |
| --- | --- | --- |
| Treat "where does suspended state live" as part of the memory model | Links' stateless server moves state into the client as a continuation | That state must be authenticated, versioned and size-bounded; Links does none |
| A persistent runtime needs explicit lifetime for per-client state | `eio` adds mailbox release on result/error/cancel, socket close, and a `pagehide` beacon | Still leaks on silent crashes; needs leases or timeouts |
| Linearity as usage (subkinding), not ownership | Reuses polymorphic code for channels | Gives no memory benefit; inference defaults to unlimited |
| Control-flow linearity when multi-shot continuations and linear values coexist | The unsoundness is real (segfault) and the fix is proved | Another kind on effect rows and new syntax; still opt-in in Links |
| GC everywhere, immutable values | Sharing between processes and resumptions is free and safe | No in-place update, no arrays, no control over layout; each tier copies |
| An escape hatch (`unsafe sig`) for the one place the effect system is too strict | Lets `map` be used inside queries | Trusts the programmer that recursion terminates |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [memory-concepts.md](../../memory-concepts.md) §12.2 table, "Linear types" row: "'Soundly Handling Linearity' (POPL 2024) fixed a soundness bug in Links". The fix is opt-in: Links tracks control-flow linearity only under `--track-control-flow-linearity` (`core/basicsettings.ml`; CHANGES.md 0.9.8 says `--control-flow-linearity`), which is off by default on `master` (2025-06) and the `eio` branch (2026-12). The default build keeps the old rules. The paper's ML-style variant (`Q°eff`, no annotations) is not implemented.
- [perspectives/memory.md](../../perspectives/memory.md) repeats the same claim in its continuations discussion ("fixed a multi-shot handler duplicating a linear channel in Links") and lists "Links fix (research)" as the only shipping example of sound multi-shot handlers with linear resources; the same qualification applies: it ships, but disabled by default.

## Sources

- Source (`master` at `7100e28`): `core/value.mli`, `core/serialisation.ml` (frames, `MarshalSerialiser`, the 4K warning), `core/json.ml`, `core/basicsettings.ml` (`track_control_flow_linearity`), `core/lib.ml`, `prelude.links` (`map`, `unsafe sig`, session primitives), `tests/sessions.tests`, `tests/annotations.tests`, `tests/handlers.tests`, `tests/control_flow_linearity.tests`, `examples/webserver/progress.links`, `examples/sessions/calc.links`, `CHANGES.md`, `doc/settings.rst`.
- `eio` branch: `HANDOVER.md` (read in full; mailbox lifetime, abandoned callbacks, single domain).
- Wiki: "Control-flow linearity", "Exceptions and Session Types".
- Cooper, Lindley, Wadler, Yallop, FMCO 2006: https://www.cl.cam.ac.uk/~jdy22/papers/links.pdf.
- Lindley & Morris 2017: https://homepages.inf.ed.ac.uk/slindley/papers/fst.pdf (§1.3, §1.5).
- Fowler, Lindley, Morris, Decova, POPL 2019: https://homepages.inf.ed.ac.uk/slindley/papers/zap.pdf (§5.5, §6).
- Tang, Hillerström, Lindley, Morris, POPL 2024: https://arxiv.org/abs/2307.09383 (abstract, §1).
- Chevalier 2025: https://links-lang.org/papers/interns/chevalier.pdf (arrays, Wasm memory).
