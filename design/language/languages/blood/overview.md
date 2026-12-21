# Blood

> Anomaly's Blood is a Rust-shaped systems language with no GC and no `unsafe`, built around one idea: every capability a function touches (files, clock, threads, a C library) and every error it can raise is written in its signature, and a block decides which implementation answers.

Made by Kit Langton at Anomaly (anomalyco) · announced 2026-11-07; compiler `blood` 0.0.4 (`#3e3a92ed`) published as a prebuilt toolchain on 2026-12-20, no official release · native via LLVM (macOS, Linux, Windows, iOS), wasm32, and an interpreter · **pre-release: no public compiler source, no language reference; everything here is read from the shipped std source, ~1,400 public `.blood` files and the compiler's own guide and diagnostics, never by running it**

*An unrelated open-source language by another author is also called "Blood". It is out of scope here.*

Labels on every snippet: **Real** (published by Anomaly, cited), **Claimed** (vendor statement), **Inferred**, **Sketch** (ours, not compiled; every form in it appears in Real code). Full definitions on the [assessment](assessment.md#labels).

## The pitch in one program

```blood
// Sketch (not compiled). Forms from the `blood new` scaffold, std/sys.blood, std/test.blood,
// anomalyco/thorn src/api.blood and the guide's canonical package.
namespace greet;

pub struct NotFound {}

pub service Users {                                  // a capability: operations, no implementation
    fn name_of(id: u64) -> str fails { NotFound };
}

pub fn greeting(id: u64) -> str needs { Users, std.sys.Clock } fails { NotFound } {
    let name = Users.name_of(id)?                    // `?` passes the failure on
    let ms = std.sys.Clock.now()                     // reading the clock is a capability too
    "hello $name at $ms"                             // interpolation; the tail expression is the result
}

priv layer Directory: Users {                        // one implementation of the service
    fn name_of(id: u64) -> str fails { NotFound } {
        if id == 1 { "ada" } else { fail NotFound {} }
    }
}

pub fn main() -> u8 {
    provide { Directory, std.sys.Host } {            // the real machine: files, clock, stdio …
        try {
            std.sys.Stdio.write_out(greeting(1)?)?
            0u8
        } catch {
            NotFound {} => 1u8,                       // handled failures are typed arms
            std.sys.IoError { .. } => 2u8,
        }
    }
}

test "greets at the epoch" {
    provide { Directory, std.r#test.FixedClock } {   // swap the clock for a fake: no machine at all
        assert greeting(1)? == "hello ada at 0"
    }
}
```

The signature of `greeting` says, and the compiler checks, that it may call `Users` and read the clock and nothing else: no files, no network, no threads, no C. Its only possible error is `NotFound`, and a `catch` arm that names an error the body cannot raise is itself an error. The same function runs against the real machine in `main` and against a frozen clock in the test, with no mocking framework, no dependency-injection container and no virtual dispatch: the layers are resolved at compile time ([effects](effects.md#how-dispatch-works)).

## What makes it different

### Capabilities and errors are part of every signature

A **service** is an interface of operations; `needs { … }` lists the services a function may use and `fails { … }` the error types it may raise. Both are checked.

```blood
// Real: std/sys/host.blood
pub fn std.sys.Stdio.read_all_bytes(cap: u64) -> std.bytes.Bytes needs { std.sys.Stdio } fails { std.sys.IoError } {
    let bytes: std.bytes.Bytes = std.bytes.Bytes.with_capacity(std.sys.READ_SPARE)
    loop {
        if std.sys.Stdio.read_in(mut bytes)? == 0 { break }
        if bytes.len() > cap { fail std.sys.io(std.sys.IoKind.Invalid, "<stdin>") }
    }
    bytes
}
```

What the compiler rejects (Real diagnostic): "… needs a service nothing provides here: add a layer for that service to the same `provide { ... }`, or declare `needs { ... }` on the enclosing function and provide it one level up".

### A block chooses the implementation, and tests swap the machine

A **layer** implements a service; `provide { L } { … }` installs it for a block. Std ships the real machine as one layer and deterministic fakes beside it.

```blood
// Real: std/sys/host.blood (doc abridged)
/// Every machine layer std has, as one provider: what a `main`, a test or a driver entry provides.
pub layer std.sys.Host = { std.sys.SystemFs, std.sys.SystemClock, std.sys.SystemTime, std.sys.SystemZone,
    std.sys.SystemSleep, std.sys.SystemProcess, std.sys.SystemNet, std.sys.SystemDns, std.sys.SystemPoll,
    std.sys.SystemSignals, std.sys.SystemEnv, std.sys.SystemStdio, std.sys.SystemTty, std.sys.SystemRandom,
    std.sys.SystemTlsRoots }

// Real: std/test.blood
pub layer std.r#test.FixedClock: std.sys.Clock {
    fn now() -> u64 { 0 }
}
```

Std also has `std.sim.Env`, a whole simulated machine, and a simulated disk that replays a power loss after every write to test crash recovery ([effects](effects.md#fault-injection-real)). Layers are not resumable handlers: an operation runs and returns, with no continuations.

### FFI is a capability, so there is no `unsafe`

A C function is an operation of an `extern service`. Calling it needs the service, a test can fake it, and `shareable` declares it thread-safe. Raw memory access is the `std.Unsafe` service, which `main` is never granted and app code never uses (0 uses in 869 app files).

```blood
// Real: std/sys.blood
/// `shareable`: `usleep` is POSIX MT-Safe.
@target(os = "linux", os = "macos", os = "wasm")
pub shareable extern service std.sys.SleepSys {
    fn usleep(us: i32) -> i32 = "usleep";
}
```

Packages add a second gate: a dependency gets only the capabilities its manifest grants (`caps: [.Fs, .Net]`), and `.Unsafe` "cannot be granted in `package.blood`" (Real).

### Ownership without lifetimes, written at both ends of a call

Parameters are read borrows. `mut` lends exclusively and `move` gives ownership away, and the caller writes the same word. A returned borrow names the parameter it comes from (`-> view T from { p }`), and copies are always explicit.

```blood
// Real: std/mem.blood
pub fn std.mem.replace<T: std.Storable + ?Discard>(mut place: T, move value: T) -> T {
    let old: T = move place
    place = move value
    old
}
// call site (Real doc): std.mem.replace(mut tracks[i].notes, Vec.new())
```

Rejected (Real): "the view outlives its lender: `.to_owned()` or `.clone()` where it is kept, or return `-> view T` to hand back the parameter itself". The cost is visible: app code has ~9,000 `.clone()` calls, one per 47 lines ([memory](memory.md#census-across-all-1439-files-verified-counts-scriptscensussh)).

### `linear` values must be consumed

An unmarked type moves and drops itself. A `linear` type must be consumed on every path, which makes "every connection gets closed" a type error instead of a review comment.

```blood
// Real: anomalyco/crypt libs/relay/link.blood, client/evidence.blood (abridged)
pub linear struct Link { client: ws.WsClient  session: Session }

let link = provider.gmail_open(provider.GMAIL_API, evidence_limits())?
defer provider.GmailLink.close(move link)     // consumes the linear link on every exit
let profile = link.profile(login.secret)?     // still usable as a read borrow until then
```

Rejected (Real): "linear value must be consumed before scope exit".

### Checks the compiler proves away, or keeps as traps

Integer **refined types** (a type plus a rule over its values) and `requires`/`ensures` contracts are proved where branch guards establish them; otherwise they compile to run-time traps, as do bounds and overflow checks.

```blood
// Real: std/time.blood, std/bytes_ops.blood
pub type std.time.Month = u8 where self >= 1 && self <= 12;
let month: std.time.Month = std.time.Month((r + 1).to_u8());   // traps if out of range; .check(x) gives Option

pub fn std.bytes.find(buf: [u8], from: u64, to: u64, needle: [u8]) -> u64
    requires from <= to && to <= buf.len ensures |r| r >= from && r <= to { … }
```

Rejected at compile time (Real): "the checker proved a `requires` or `ensures` law broken here". The prover is a difference-constraint solver, not SMT, and refinements work only over unsigned integers ([type-system](type-system.md#refinements-and-check-elision)).

### Structured concurrency is just another capability

`scope { fork { … } }` joins every task before the scope ends; the compiler lowers it onto a `Tasks` service, so the same code runs on a work-stealing pool, on OS threads, or as seeded fibers in a test.

```blood
// Real: anomalyco/thermite blood/thermite/destroy.blood (abridged)
scope {
    let task = provide { thermite.WorkerEnv, thermite.WorkerProcess, rt.PsBackend } {
        fork { thermite_worker(input) }           // returns a linear Task<T, E>
    }
    let result = thermite_destroy_pool(n - 1, input, mut run, parallel, inline, uses, left)
    let _ = std.tasks.Task.join(move task)
    result
}
```

Rejected (Real): "a `Task` spawned inside `scope` cannot outlive that `scope`". There is no `async`/`await`: an operation marked `suspends` is where a task may pause.

### Metaprogramming is ordinary Blood run by the compiler

A trait names a **deriver**: a Blood function that reads a reflected description of the type (or function) and returns code built with `quote`. `@derive(T)` runs it.

```blood
// Real: toolchain pkg/http/routes_tests.blood
@derive(Route)
pub fn post_api_tasks(mut todos: Todos, @Route(body: true, status: 201) new: NewTask) -> Task fails { Malformed } {
    let text: str = new.text.trim()
    if text.len == 0 { fail Malformed { at: 0 } }
    add_task(mut todos, text)
}
```

The deriver reads the name (`post_` + `/api/tasks`), the parameters and the `fails` row, and writes `Route_for_post_api_tasks`, the HTTP handler. No macro language and no type-level functions: the November sketches of functions returning types did not ship ([metaprogramming](metaprogramming.md#1-the-sketched-primitive-that-did-not-ship-a-function-that-returns-a-type)).

### Built for agents to write, including the compiler itself

The compiler is written in Blood (10,175 Blood-named functions in the binary, Verified), keeps code in a definition-addressed store beside the files, and every diagnostic states the fix. Kit Langton: "I wouldn't expect a human to read or write much blood" (Claimed).

```text
// Real: diagnostics from the 0.0.4 binary
this parameter is a read borrow, so it cannot be written through: declare it `mut` in the signature (`mut x: T`) and pass `mut x` at every call site, or mutate an owned `x.clone()`
a form Blood replaced: `as` becomes a conversion (`.to_u64()`), `inout` becomes `mut`, `region { .. }` becomes `provide { std.mem.Arena } { .. }`
```

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Least authority you can read off a signature | `needs` rows, FFI as `extern service`, per-package `caps` | Rows of a dozen services on real functions; no polymorphism over `needs` |
| Hermetic, deterministic tests of I/O code | layers swapped by `provide`; simulated machine, disk and scheduler in std | Closures cannot carry services into non-inlined code, so callbacks become services |
| Memory safety with no GC, no lifetimes, no `unsafe` | read/`mut`/`move` conventions, views tied to a named parameter, `linear`, arenas | `move`/`mut` at every call; explicit `.clone()` everywhere; trees as index vectors |
| Fewer run-time checks | refined integers and contracts proved from guards | Only unsigned-integer refinements; unproved checks trap and end the process |
| Generated codecs, CLIs, HTTP routes, C and shader ABIs | derivers over `std.meta` with `quote` | No computed types; generated code is untyped while built |
| Fast incremental rebuilds and rename-proof identity | definition-addressed store with lineages | A second source of truth beside the files |

## Where it falls short

- No public compiler source, grammar or reference; this page is reconstructed from artifacts ([assessment](assessment.md#reception)).
- Pre-1.0 and moving: app repos pin different revisions and still use retired forms (`let mut`, `copy struct`, `recur`) ([syntax](syntax.md#19-syntax-that-changed-recently-or-is-unstable)).
- Ownership is noisy and costly in practice: ~9,000 clones in app code, and some views "have no legal spelling yet" ([memory](memory.md#17-what-it-costs-the-programmer)).
- Closures are second-class and cannot use services unless inlined ([memory](memory.md#7-closures)).
- No user continuations, generators or async; concurrency is `scope`/`fork` only ([effects](effects.md#questions-for-us)).
- Refinements cover unsigned integers only; no dependent or computed types ([type-system](type-system.md#what-is-not-shown)).
- Vendor benchmarks are unverified, and one independent check found a tool 2.3× slower than its rival ([runtime](runtime.md#independent-checks)).
- Built "agent-first": application code reads like generated code, and apps define almost no traits ([type-system](type-system.md#methods-declared-as-typename-real)).

## Try reading this

A real file from `thorn`, Anomaly's package manager: typical app code, with a service row on every function, string interpolation, `?` and `??` for failures, `fail`, `is` patterns and plain loops.

```blood
// Real: anomalyco/thorn src/history.blood + src/discover.blood (two files, abridged)
namespace thorn;

@derive(std.Json)
pub struct Listing { name: str, description: str, homepage: str, build: str }

/// Use evaluated roots in output order.
priv fn sync_profile(cfg: Config, plan: Plan, outputs: Vec<str>) -> Vec<Change> needs { Machine } fails { Problem } {
    let packages: Vec<str> = []
    for id in plan.roots {
        let step = plan.steps[id]                   // indexing gives a view
        let name = step.action.name
        if step.version == "" { packages.push(name.clone()) }
        else {
            if !valid_version(step.version) { fail problem("invalid version for $name") }
            packages.push("$name@${step.version}")
        }
    }
    profile(cfg, .Sync, packages, outputs)?
}

priv fn previous_profile(base: str, stage: str) needs { Machine } fails { Problem } {
    let previous = "$base/previous"
    if !dir(previous) { fail problem("no previous profile") }
    snapshot(previous, stage)?
    for name in names("$stage/packages")? {
        let out = std.sys.Fs.read_link("$stage/outputs/$name") ?? fail problem("missing previous output: $name")
        if !dir(out) { fail problem("missing previous output: $name") }
        let _ = verify(parent(parent(out)))?
    }
}

priv fn search_registry(reg: str, term: str) -> Vec<Listing> needs { Machine } fails { Problem } {
    let query = std.text.lower(term.trim())
    let matches: Vec<Listing> = []
    for name in names(reg)? {
        if !word(name) || !has_recipe("$reg/$name")? { continue }
        let item = listing(reg, name)?
        if query != "" && !std.text.lower(name).contains(query) && !std.text.lower(item.description).contains(query) { continue }
        matches.push(item)                          // `item` is owned: moved into the Vec
    }
    matches
}
```

`Machine` is thorn's own group, `pub layer Machine = { Runtime, Events }` (Real, `src/native.blood`), which `needs` accepts as a bundle; `Problem` is its error struct. A test of this file would `provide` in-memory layers for the services `Machine` groups (Inferred, high).

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct, with corpus counts and what the parser rejects; retired and never-shipped forms |
| [assessment](assessment.md) | Status, evidence base, labels, reception, what to take and leave, open questions, all sources |
| [type-system](type-system.md) | ADTs, `match`/`is`, methods and traits, generics, `linear`/`move`/`mut`/`view`, refined types, contracts and check elision |
| [effects](effects.md) | `needs`/`fails`, services, layers, `provide`, `extern service`, package capabilities, dispatch, fault injection, `scope`/`fork` |
| [memory](memory.md) | Owners, read borrows and views, arenas, narrow reference counting, closures, what still goes wrong, six rosetta tasks |
| [metaprogramming](metaprogramming.md) | The November sketches vs what shipped: derivers, `std.meta` reflection, `quote`, typed attributes, compile-time evaluation |
| [runtime](runtime.md) | Backends (LLVM, direct emitter, VM, wasm), targets, runtime facts, interop, tools written in Blood, benchmarks |
| [tooling](tooling.md) | The definition-addressed store, the `blood` CLI, testing (seeds, property tests, simulation, model checking), packages, diagnostics |
