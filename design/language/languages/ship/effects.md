# Ship: effects, concurrency, signals, RPC

Back to [overview](overview.md). A full effect row example (WebSockets) is in [overview.md](assessment.md#effect-rows-list-exactly-what-code-touches); GC as a forbiddable effect in [runtime.md](runtime.md).

## Services and `provide`

```ship
module service interface Counter {
  op next(): Int;
}

module struct MemoryCounter <: Counter {
  fn drop(
    self: t @ local,
    exit: Std.Provided
  ): Unit = ();
  fn init(start: Int): t = t(value = start);
  fn next(self: t @ local): Int = {
    let cur = self.value;
    self.value := cur + 1;
    cur
  };
  type t = { value: mut Int };
}

fn pair_ids(): (Int, Int) effects [Counter] =
  (Counter.next(), Counter.next());
```

```ship
provide c = MemoryCounter(10) <: Counter {
  let ids = pair_ids();
  #expect ids == (10, 11)
},
```

A provider is a struct with `init`, `drop` (told how the block ended) and the operations: scoped, RAII-style, like an effect `Layer` built from one value. Effects are colourless.

| Row | Lists |
| --- | --- |
| `effects [...]` | Services used |
| `errors [...]` | Polymorphic error tags |
| `provides [...]` | Foreign libraries (e.g. `provides [Libm]`) |
| `forbid [...]` | Effects denied transitively (`Std.Effect.GC`, `Domain.Command`) |

There is no `resume`/continuation: handlers are service implementations, and control effects (fibers) are built in. Platform callbacks on JVM/Android are effect interfaces, so app logic stays testable with in-memory providers ([runtime.md](runtime.md#foreign-bindings-with-modes)). What may run inside `comptime` is itself a closed effect row ([metaprogramming.md](metaprogramming.md#what-a-comptime-may-perform)).

## Error rows

```ship
fn describe_range(lo: Int, hi: Int): String =
  match dynamic_range(lo, hi) {
    | r -> f"${r.low}..${r.high}"
    | error :bad_port(p) -> f"bad port ${p}"
    | error :inverted(a, b) -> f"inverted ${a}>${b}"
  };
```

Errors are polymorphic tags ([type-system.md](type-system.md#polymorphic-tags-open-and-closed-rows)); `match` handles success and error arms together. Top-level values, `comptime`, a provider's `drop`, and tests must handle everything: "`divide(1, 0)` raises :division_by_zero, which nothing handles". `ensure` adds typed errors at construction ([type-system.md](type-system.md#ensure-invariants)).

## Concurrency

| Layer | Mechanism |
| --- | --- |
| Fibers | `Std.Fiber.Scope` owns forked children, tears down siblings on exit or failure |
| Handoff | `Std.Fiber.OneShot`, `wait`, `select` over channels and timers |
| Time | `Std.Timer.Virtual.run` advances simulated time deterministically |
| Domains | OS threads with their own heaps; only `@ shared` (immutable) values cross |
| Workers, actors | `Std.Worker.async`, `Std.Actor.Singleton`, `Std.Domain.OnActors` |

### Structured fibers

```ship
let result = provide Std.Fiber.Scope {
  let main_id = Std.Fiber.Control.current();
  let reply = Std.Fiber.OneShot.new();
  Std.Fiber.Control.fork(
    fn() {
      let _ = Std.Fiber.OneShot.fill(reply, 42);
      Std.Fiber.Control.wake(main_id)
    }
  );
  Std.Fiber.Control.park();
  wait reply
},
```

### Virtual time and `select`

```ship
let fired =
  select {
    | v = never -> v == -1
    | Std.Timer.after(
      Std.Time.Duration.hours(1)
    ) -> true
  };
```

Inside `Std.Timer.Virtual.run`, an hour passes in microseconds and the test is deterministic.

### Crossing domains with `@ shared`

```ship
fn run_shared_work(
  work: (fn(Int) -> Int) @ shared,
  input: Int
): Int = Std.Worker.async(work, input);
```

```ship
let item @ shared =
  Std.Share.share(
    WorkItem { name = "scale", factor = 7 }
  ),
let work @ shared = fn(x: Int): Int {
  x * item.factor
},
```

Scalars become shared for free; heap values need an explicit `Std.Share.share` "so any copy cost is visible" (whether `share` itself copies is not stated; [memory](memory.md#11-concurrency)); mutable builders, slices and `Drop` resources never share. "Ship has no cross-domain shared mutable memory." A shared immutable GC heap and cross-process `memfd` sharing are listed as pending.

## Signals

```ship
let count = Std.Signal.Var.new(1);
let doubled =
  Std.Signal.derived(
    fn() { Std.Signal.Var.get(count) * 2 }
  );
Std.Signal.batch(
  fn() {
    Std.Signal.Var.put(count, 2);
    Std.Signal.Var.put(count, 4)
  }
);
```

Glitch-free and batched: the diamond test expects exactly two recomputations. Signals need a provided `Std.Signal.Runtime`.

### Remote signals

```ship
Std.Signal.Remote.expose(
  r,
  NotesGroup.counter(),
  counter_sig,
  on_unsubscribe = on_unsub
);
```

```ship
let live =
  Std.Signal.Remote.remote_read(
    client,
    NotesGroup.counter(),
    (),
    timeout = Std.Option.Some(Std.Time.Duration.seconds(2))
  );
let remote_sig = Std.Signal.Remote.read(live);
```

A server signal becomes a local `Signal.Read` on the client: initial snapshot, then deltas coalesced by `batch` and deduplicated by `Std.Equality` (three puts in a batch send one frame). Transports are swappable (`Transport.Memory`, `Transport.Unix`); long-lived subscriptions default to `Backpressure.CoalesceLatest` and reconnect with backoff. `Std.Signal.Datastar` bridges the same graphs to browser SSE, and one `Ui.Surface` app runs as both a TUI and a browser app.

### Datastar regions and signals

```ship
fn saving_sig(): LocalSignal(Bool) =
  LocalSignal.of(#name(SavingTag));
```

The browser runtime is Datastar (server-sent morphs) rather than a client-side framework. `Region(...)` defines a morph target with a stable DOM id; `Scope` holds server-visible signals; `LocalSignal` stays client-side; `Std.Datastar.Page` serves a full document on cold load and a partial patch on navigation. Misuse is a type error: binding a `Computed(Bool)` ("needs ... `Std.Datastar.Writable`"), or passing a server `Signal(Bool)` to `Protocol.indicator`. HTML builders are in [metaprogramming.md](metaprogramming.md#typed-html-builders); `#name` in [metaprogramming.md](metaprogramming.md#name-stable-names-as-values).

## RPC

### Schema groups and hashes

```ship
module NotesGroup {
  fn open_doc(): Std.Rpc.Typed.CapExportProc(
    OpenReq,
    DocCap,
    OpenRes,
    RpcErr
  ) @ global effects [] errors [] =
    Std.Rpc.Typed.cap_export(
      id = 1,
      name = "open_doc",
      req_tag = "OpenReq",
      res_tag = "OpenRes",
      err_tag = "RpcErr"
    );
  // read_line (cap_method, id 2), counter (stream, id 3) ...
  fn spec(): Std.Rpc.Schema.GroupSpec effects [] errors [] =
    Std.Rpc.Schema.must_of_procs(
      name = "NotesGroup",
      procs =
        [
          Std.Rpc.Typed.cap_export_spec(open_doc()),
          Std.Rpc.Typed.cap_method_spec(
            read_line()
          ),
          Std.Rpc.Typed.stream_spec(counter())
        ]
    );
}

module NotesSvc = Std.Rpc.Service(NotesGroup);
module NotesClient = Std.Rpc.Client(NotesGroup);
module NotesServer = Std.Rpc.Server(NotesGroup);
```

Procedures are unary, capability export, capability method, or stream. The functors stamp a 64-bit `SHP8` schema hash into each peer's 24-byte preface; a mismatch fails at handshake with `:rpc.schema_mismatch`. The test reads `NotesSvc.schema_hash()`.

The gap: ids and type tags (`req_tag = "OpenReq"`) are written by hand, so the hash covers what the author declared, not the derived codec of `OpenReq`. Whether it also covers `OpenReq`'s field structure is **not stated**; as far as the book shows, renaming `OpenReq`'s fields without touching the tags would not change it.

### 1-RTT promise pipelining

```ship
let p = NotesClient.pipeline();
let p_doc =
  Std.Rpc.Pipeline.call_cap(
    p,
    NotesGroup.open_doc(),
    OpenReq { doc_name = "guide.md" }
  );
let p_l1 =
  Std.Rpc.Pipeline.call_on(
    p,
    p_doc,
    NotesGroup.read_line(),
    ReadLineReq { line = 1 }
  );
let res =
  Std.Rpc.Pipeline.execute(
    p,
    client,
    timeout =
      Std.Option.Some(
        Std.Time.Duration.seconds(2)
      )
  );
```

`call_on` targets a capability that has not been returned yet; the whole graph goes out in one frame (the test asserts `frames_after_pipe - frames_before_pipe == 1`). This is Cap'n Web's model, built explicitly rather than by awaiting promises. Closures never cross the wire ([metaprogramming.md](metaprogramming.md#closures-are-opaque)).

## Sources

Book: [effects](https://ship-lang.dev/book/effects/), [errors](https://ship-lang.dev/book/errors/), [concurrency](https://ship-lang.dev/book/concurrency/), [shared](https://ship-lang.dev/book/shared/), [rpc](https://ship-lang.dev/book/rpc/), [datastar-guide](https://ship-lang.dev/book/datastar-guide/), [web](https://ship-lang.dev/book/web/), [shared-tui-browser](https://ship-lang.dev/book/shared-tui-browser/). All read 2026-12-20; full list in [overview.md](assessment.md#sources).
