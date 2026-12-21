# Blood: effects

`needs` and `fails` rows, failures and their handling, services, layers, bundles and `extern service` FFI, `provide`, capabilities in package manifests, how dispatch works, simulation and fault injection, and structured concurrency. Back to [overview](overview.md). Testing with layers is on [tooling](tooling.md#testing); derivers that write services on [metaprogramming](metaprogramming.md).

Labels: **Real**, **Verified**, **Claimed**, **Inferred**, **Sketch**, **Unknown** ([overview](assessment.md#labels)).

**What was read for this page.** Every compiler diagnostic that mentions `needs`, `provide`, service, layer, extern, fail, catch, try, fork, scope, task or suspends (~350 sentences); std `sys.blood`, `sys/host.blood`, `test.blood`, `sim_env.blood`, the heads of `sim_fs.blood` and `sim_net.blood`, `tasks.blood` (all public declarations and the scheduler layers), the `sync/*` APIs, `copy.blood` and `mem.blood`; all 41 public `package.blood` files; thermite's `CONTRIBUTING.md`; thorn's `api.blood`, `scheduler.blood`, `native.blood`; thermite's `destroy.blood`. Censuses over all 1,439 files: `needs {` 4,652 times, `provide {` 1,363, `fails {` 4,486, `fail ` 5,999.

---

## Declaring capabilities: `needs` (Real)

A function lists the services it uses after its return type. A service is a declaration with operations; calling one names the service, and the nearest `provide` decides which implementation answers.

```blood
// Real: std/sys/host.blood
/// The process's standard streams: input read in chunks, output written whole, and an error line
/// that cannot fail. A test provides its own layer to feed input or keep what was written.
pub service std.sys.Stdio {
    fn read_in(mut into: std.bytes.Bytes) -> u64 fails { std.sys.IoError };
    fn write_out(bytes: [u8]) fails { std.sys.IoError };
    fn eprintln(s: str);
    fn is_tty(fd: i32) -> bool;
}

pub fn std.sys.Stdio.read_all_bytes(cap: u64) -> std.bytes.Bytes needs { std.sys.Stdio } fails { std.sys.IoError } {
    let bytes: std.bytes.Bytes = std.bytes.Bytes.with_capacity(std.sys.READ_SPARE)
    loop {
        if std.sys.Stdio.read_in(mut bytes)? == 0 { break }
        if bytes.len() > cap { fail std.sys.io(std.sys.IoKind.Invalid, "<stdin>") }
    }
    bytes
}
```

Std's machine services: `Fs`, `Clock`, `Time`, `Zone`, `Sleep`, `Process`, `Net`, `Dns`, `Poll`, `Signals`, `Env`, `Stdio`, `Tty`, `Random`, `TlsRoots` (Real, the list in `std.sys.Host`'s doc), plus `std.tasks.Tasks`, `std.mem.Arena`, `std.test.Asserts` and the empty `std.Unsafe`. Real rows grow long; thermite's destroy worker pool needs thirteen:

```blood
// Real: anomalyco/thermite blood/thermite/destroy.blood
priv fn thermite_destroy_pool(n: u64, input: std.sync.Channel<thermite.DriverWork>, mut run: thermite.Run, parallel: u64, inline: bool, uses: jv.Json, left: jv.Json) -> Result<jv.Json, thermite.Diag> needs { http.HostLookup, tls.Aes, std.tasks.Tasks, thermite.WorkerMail, thermite.EvalBox, thermite.Crash, thermite.Schedule, rt.Backend, thermite.PluginBox, thermite.HandleStore, std.sys.Host, thermite.JournalCache, thermite.Events } {
```

The rules (Real diagnostics):

```text
`needs` names a service, never a layer
a `needs` entry names something that is not a service: name a service (`std.sys.Fs`) or a service bundle, never a layer (`std.sys.SystemFs`), value or plain `fn`
… needs a service nothing provides here: add a layer for that service to the same `provide { ... }`, or declare `needs { ... }` on the enclosing function and provide it one level up
a trait's ops need nothing: write `needs` on the method of each impl that uses the service
benchmark function cannot declare `needs`
```

## Typed failure: `fails`, `fail`, `try`/`catch`, `?` (Real)

A `fails` row lists error **types** ("a `fails` entry must name a type: write `fails { std.sys.IoError }` with a `struct` or `enum`, never a service or a value"). `fail v` raises a value, `?` passes a failure on, `try { … } catch { Pattern => value }` handles it as an expression, and `x ?? fallback` replaces "any failure, or `.None`" (thermite CONTRIBUTING). `try e` alone turns a failing call into a `Result` (guide: "try e->Result").

```blood
// Real: std/sys/host.blood, std.sys.SystemEnv.var
try {
    std.Option.Some { value: provide { std.os.Libc } { std.os.env(name)? } }
} catch {
    std.NotFound {} => std.Option.None,
}

// Real: std/sys/host.blood, std.sys.stdin_stat
let got: std.Option<std.sys.Stat> = (try std.sys.Fs.stat_fd(fd0)).ok();

// Real: anomalyco/thorn src/scheduler.blood
let path = Sys.spool() ?? { return }
Events.emit(std.json.decode<Progress>(line) ?? fail problem("invalid worker event"))
```

A row may hold several types (`fails { BadTitle, Busy, Taken, std.NotFound, std.Malformed, std.Overflow, std.sys.IoError }`, Real, `pkg/http/status_tests.blood`). Callback failures are a row variable: `f: |K, V| -> () fails E` with the caller `fails E` (Real, std/map_table.blood). A derived function's `fails` is inferred from its body (Real, `std.meta.DerivePlan.Define` doc). Tests omit `fails`, and "a `?` in a test fails the test" (thermite CONTRIBUTING).

The checker treats swallowed failures as errors (Real diagnostics):

```text
catch-all arm drops the failure: it neither fails again, reports it, nor returns an error value
this `catch` arm names a failure the body cannot raise: delete the arm, or make the body raise it
a `catch` arm must name its error type (e.g. `Error.Variant { .. }`), not a leading-dot variant
a block forwards a failure nothing where it was written catches
an `errdefer` action cannot fail: it runs while a failure is already leaving
```

A failure travels as an ordinary return, with a thread-local `FailTrace` record for reporting (`@__blood_fail`, `%FailTrace`, Verified IR). A **trap** (bounds, overflow, `requires`) is different: it ends the process with exit code 101 and skips `defer` ([memory](memory.md#9-resources-that-are-not-memory)).

## FFI is an effect: `extern service` (Real)

A C function is an operation of an `extern service` whose body is the symbol name. Calling it needs the service like any other. `@target` gates it per OS, and `shareable` declares the C functions thread-safe, which is what lets a forked worker reach them.

```blood
// Real: std/sys/host.blood
/// The process-global environment read calls (`getenv` for `std.os.env` and `std.sys.SystemEnv`).
/// Not `shareable`: reading the process environment races a foreign `setenv`, so anything that
/// reaches this service stays on one thread.
@target(os = "linux", os = "macos", os = "wasm")
pub extern service std.sys.EnvSys {
    fn getenv(name: str) -> std.Option<str> = "getenv";
    fn getenv_cstr(name: std.ffi.CStr) -> std.Option<str> = "getenv";
}
```

- An extern service is "provided by the host at run time", and a program's root may need only extern services: "a program's needs may name only extern services, which the host supplies" (Real diagnostics).
- Std declares 48 extern services, 39 of them `shareable`; app code mentions `extern service` 23 times (Verified census).
- Other bindings: `@intrinsic("monotonic_ns")` for compiler built-ins (`fn now() -> u64 = @intrinsic("monotonic_ns")`, Real), and `@indirect`, `@c_symbol`, `@objc`, `@objc_super`, `@objc_class` in place of `= "symbol"` (Real diagnostics).
- The C boundary is typed: "bare `str` and `view str` cannot cross C ABI; use `std.ffi.CStr` …", "a record crosses only when flat (scalars, bool, refined scalars, fixed arrays, flat records, nothing linear)", "an extern op needs a C symbol, a service with no generics, and no suspends" (Real).
- `@export` turns a Blood function into a C entry point; "an `@export` function is a native library root: calling it from Blood would reach capabilities only a root may hold" (Real).

## Swapping handlers: `provide` (Real)

`provide { L1, L2 } { body }` runs the body with those layers answering their services. A layer that names its service can also be written `provide { S = L }`. The root of a program provides the machine; a test provides fakes.

```blood
// Real: std/sys/host.blood
/// Every machine layer std has, as one provider: what a `main`, a test or a driver entry
/// provides so the code under it may name any of `Fs`, `Clock`, `Time`, `Zone`, `Sleep`,
/// `Process`, `Net`, `Dns`, `Poll`, `Signals`, `Env`, `Stdio`, `Tty`, `Random` and
/// `TlsRoots`.
pub layer std.sys.Host = { std.sys.SystemFs, std.sys.SystemClock, std.sys.SystemTime, std.sys.SystemZone, std.sys.SystemSleep, std.sys.SystemProcess, std.sys.SystemNet, std.sys.SystemDns, std.sys.SystemPoll, std.sys.SystemSignals, std.sys.SystemEnv, std.sys.SystemStdio, std.sys.SystemTty, std.sys.SystemRandom, std.sys.SystemTlsRoots }
```

`provide` also scopes single foreign services tightly, as in `provide { std.sys.SleepSys } { std.sys.SleepSys.usleep(us) }` inside `SystemSleep` (Real). The rules (Real diagnostics):

```text
layers go in `provide { ... }` at `main` or `test`; in a function signature's `needs { ... }` clause, name the service (e.g. `std.sys.Fs`), never a layer
two providers supply one service: keep the nearest single `provide` for it, or make the wiring explicit with `provide { S = L }`
two providers need each other: break the cycle by passing one in as a value, or merge them into one `provide` layer
`provide { ... }` wires services at run time, so it cannot appear inside a `const`: move the wiring into `main` or the function that needs the service
a `provide` wiring captures a borrow: give the layer an owned value (`.clone()` or `.to_owned()` before the `provide`)
dead `provide { Arena }`: body reaches zero `std.mem.Arena` requirements
```

## Services, layers, handlers

A **layer** implements every operation of one or more services. Its own needs go on its header, it may take parameters and hold state in `let` fields, and a **bundle** (`layer B = { L1, L2 }` or `bundle B = { … }`) groups layers. All Real:

```blood
// Real: anomalyco/thorn src/api.blood and src/scheduler.blood (abridged)
pub service Events { fn emit(update: Progress); }
pub layer Silent: Events { fn emit(update: Progress) { () } }

priv layer Spool: Events needs { Runtime } {
    fn emit(update: Progress) {
        let path = Sys.spool() ?? { return }
        try {
            let fd: std.os.Fd = std.sys.Fs.open(path, std.sys.OpenHow.Append)?
            // …
        } catch { std.sys.IoError { .. } => () }
    }
}

// Real: anomalyco/thorn src/native.blood
pub layer Runtime = { thorn.Native, std.mem.Arena }
pub layer Native = { std.sys.Host, thorn.Sys, casket.Native, casket.CopySys, casket.DarwinSys, std.sys.ProcSys }

// Real: std/sys/dns.blood — a layer with parameters and state
pub layer std.sys.MemDnsStore(): std.sys.DnsTable {
    let store: std.sync.Shared<std.sync.Mutex<std.sys.DnsRecords>> = std.sync.Shared.new_mutex<std.sys.DnsRecords>(empty_dns_records());
    fn lookup(host: str) -> std.Vec<str> fails { std.sys.DnsError } { mem_dns_lookup(store, host)? }
    fn set(host: str, addrs: std.Vec<str>) { mem_dns_set(store, host, addrs) }
    // …
}
```

What a layer may hold (Real diagnostics):

```text
a layer cannot hold the caller's value (`mut` or `move`): for state with one owner, write a trait whose ops take it as an explicit `mut` parameter; for state the layer makes and its operations change, give the layer a `let` field of a `Mutex<T>` or an `Atomic<T>`
a layer's step cannot change its state in place: its operations read the state for as long as the `provide` lasts
a layer ends its own linear state: after this `let`, write a `defer` whose call takes it by `move`
…, a layer that holds state, takes parameters or has a `fails` row: only a caller can build one, so declare it where it is written
each service op can be implemented only once in a layer
`suspends` and the body disagree about whether the op pauses: restate `suspends` on the op whose body makes the async call
```

A service may also name a `default` layer ("a `default` names a layer whose header answers the service", Real diagnostic; no use in the corpus). App code declares 54 services (extern ones included) and 93 layers and almost no traits (Verified census, [type-system](type-system.md#methods-declared-as-typename-real)): services are the apps' unit of abstraction.

**Layers are not resumable handlers.** An operation's body runs and returns its value to the caller. There is no `resume`, no `perform` and no continuation value: none of those words appears in the compiler's strings, and `setjmp`/`longjmp` are used only to leave on a trap (Verified absence). In algebraic-effect terms every layer operation is tail-resumptive, so the question one-shot vs multi-shot does not arise (Inferred, high).

### `suspends`: operations that may pause (Real)

`suspends` marks a service operation that can pause the running task. Std marks two: `Sleep.sleep` and `Signals.wait`.

```blood
// Real: std/sys.blood
/// Pausing the program. Fake it with `std.r#test.NoSleep`, which returns at once, or a layer
/// that records or advances a simulated clock.
pub service std.sys.Sleep {
    /// Blocks for at least about `ns` nanoseconds (microsecond resolution natively).
    suspends fn sleep(ns: u64);
}
```

Natively a suspending op blocks its OS thread. Under the BIR VM, tests run tasks as cooperative fibers, and `std.tasks.SimSleep` parks the fiber on a virtual clock ("a sleep parks the fiber on the VM's clock instead of the machine's", Real). The reflected `std.meta.OpSig` carries a `suspends: bool` (Real). **Inferred (high):** `suspends` is a checked colour on operations so the VM and deterministic schedulers know where a task may switch; it is not `async`/`await`, and users cannot write their own suspension points except by calling such an op.

## Capabilities in the package manifest (Real)

A package's `package.blood` is a Blood value. Its `caps` say which machine services its code may provide, and each dependency is granted caps explicitly. A dependency gets nothing it is not given.

```blood
// Real: anomalyco/thorn cli/package.blood (abridged)
entry: "thorn_cli.main"
deps: [Dep { name: "thorn", allow_ffi: true, caps: [.Fs, .Env, .Stdio, .Clock, .Time, .Random, .Net, .Process, .Tty, .Zone, .Sleep] }]
caps: [.Fs, .Env, .Stdio, .Clock, .Time, .Random, .Net, .Process, .Tty, .Zone, .Sleep]
ffi: .Some { value: Ffi { symbols: ["thorn_*"] } }

// Real: toolchain release, pkg/tls/package.blood (abridged)
caps: []
test_caps: [.Fs, .Net, .Process, .Env, .Stdio, .Tty, .Clock, .Time, .Zone, .Sleep, .Random, .Scheduler]
```

The capability names the compiler knows: `.Fs`, `.Net`, `.Process`, `.Tty`, `.Stdio`, `.Random`, `.Clock`, `.Time`, `.Sleep`, `.Env`, `.Zone`, `.Scheduler` (real threads: `PoolTasks`), `.Ffi` and `.Unsafe` (Verified strings). The rules (Real diagnostics):

```text
add the missing capability to `caps: [...]` in `package.blood`, or provide only the needed layers
transitive deps require caps: [] and allow_ffi: false
`.Unsafe` is reserved for `std` and the compiler and cannot be granted in `package.blood`; wire a safe layer instead
cannot provide `std.Unsafe` outside `std` and the compiler without holding `needs { std.Unsafe }`
```

`ffi.symbols` lists the C symbols a package may bind (`["blood_diff_*", "blood_differ_*", "blood_edit_*"]`, Real). A lint flags direct use of the raw libc service (`AmbientLibc`, psychoscript rule 13, Real). So authority is checked twice: per function by `needs`, and per package by the manifest (Inferred, high).

## How dispatch works

| Claim or evidence | Source | Label |
| --- | --- | --- |
| Tests: "in-memory handlers · static dispatch · 0 temp dirs"; production: "direct OS calls · monomorphized · 0 vtable dispatch" | home-page demo | Claimed |
| Closure literals are expanded into the callee ("a trailing block is expanded into its caller"), and "a block that uses failures, regions, or ambient services is passed to a function whose body cannot be expanded here" is an error | `std.meta.ClosureSpelling` doc; diagnostic | Real |
| "`\|T\| -> U` carries no `needs` clause"; "`fn` values capture no environment or ambient services" | diagnostics | Real |
| Service and bound uses are checked as "evidence" ("a bound or service need this call gives no evidence for", "an impl's evidence does not match the needs its ops name") | diagnostics | Real |
| Nearest `provide` wins; at most 8 layers deep under a root | diagnostics | Real |

**Inferred (medium):** each `provide` is resolved at compile time and every function that `needs` a service is specialised for the layer that reaches it, the way Koka's evidence passing compiles to direct calls when handlers are known. The two closure rules follow from that: a closure literal can use the caller's services only if it is inlined where those services are known, and a first-class `fn` value cannot carry any. There is no row variable over `needs`, so a higher-order function is polymorphic in its callback's services only through that inlining.

## Fault injection (Real)

The home page animates a database writing `open → wal → fsync → page → rename` with `EIO` faults and a replay after reboot (Claimed). Std now ships the machinery as layers (Real):

```blood
// Real: std/sim_fs.blood
/// The three steps one cut sweep drives: a pre-operation tree, the operation under test, and the
/// recovery invariant. A caller implements this layer beside `std.sim.Disk` and `std.sys.SimFs`
/// instead of hand-rolling a `Cuts`/`Process` harness (a closure cannot carry `needs { Fs }`
/// into a non-inline helper, so the body arrives as a service).
pub service std.sim.CutSweepTarget {
    fn setup() fails { std.sys.IoError };
    fn run() fails { std.sys.IoError };
    fn verify() -> bool fails { std.sys.IoError };
}
```

`std.sim.Disk` keeps a `live` tier (what reads see) and a `disk` tier (what a crash keeps); `std.sim.sim_fs_cut_sweep` runs the operation once, then replays a power loss before and after every mutating edge, and reports the first edge whose recovery invariant fails (Real doc comments). `std.sim.Env` bundles deterministic `Clock`, `Time`, `Sleep`, `Random` (driven by a `std.Tape`), `Fs`, `Net`, `Poll`, `Env`, `Stdio`, `Zone` and `Process` layers, and `std.r#test` has `FixedClock`, `NoSleep`, `FakeProcess`, `UtcZone` (Real).

## What remains unknown

| Question | Evidence now |
| --- | --- |
| Resumable handlers or service injection only? | Service injection only: layers return, no `resume` (Verified absence) |
| Is dispatch always static? | Claimed; consistent with every rule above. `dyn Trait` exists for traits, not services. How a program chooses a layer from run-time data (a flag) is **Unknown** |
| Effect polymorphism (`needs { ..E }`)? | None for `needs`; `fails E` exists for callback failures (Real) |
| Are errors a set or a single type? | A set of types (Real) |
| How layer state is allocated and shared across tasks | **Unknown**; a worker may reach a layer only if its state is `Portable` and `Shareable` (Real diagnostic) |

---

## Concurrency: structured tasks (Real)

`scope { … }` opens a structured block; each `fork { … }` inside it runs as a task, returns a linear `Task<T, E>`, and must be joined or cancelled before the scope exits. The compiler lowers both onto the `Tasks` service ("`compiler/check/conc.blood`'s `conc_fork` … lowers `fork { .. }`", std/tasks.blood doc, Real), so concurrency is a capability and the scheduler is a layer.

```blood
// Real: anomalyco/thermite blood/thermite/destroy.blood
scope {
    let task = provide { thermite.WorkerEnv, thermite.WorkerProcess, thermite.WorkerTty, thermite.WorkerZone, std.sys.SystemSignals, rt.PsBackend } {
        fork { thermite_worker(input) }
    }
    let result = thermite_destroy_pool(n - 1, input, mut run, parallel, inline, uses, left)
    let _ = std.tasks.Task.join(move task)
    result
}
```

```blood
// Real: std/tasks.blood
pub service Tasks {
    fn scope_enter(parent: CancelToken, max_concurrency: std.Option<u64>) -> ScopeFrame
    fn scope_exit(frame: ScopeFrame)
    fn token(frame: ScopeFrame) -> CancelToken from { frame }
    fn fork(frame: ScopeFrame, job: || -> ()) -> Task<(), NoError> from {}
    fn join(task_id: u64, cell: TaskCell)
    fn cancel(token: CancelToken)
    fn is_cancelled(token: CancelToken) -> bool
    fn yield_now(frame: ScopeFrame) -> u64
    /// How many forks can run at once: `1` when every fork runs on the calling fiber or thread.
    fn width() -> u64
    // …
}
```

| Layer | What it does (Real doc comments) |
| --- | --- |
| `PoolTasks` | "every fork a job on the process's work-stealing pool"; asked for by name with the `.Scheduler` cap: `provide { std.tasks.Tasks = std.tasks.PoolTasks } { ... }` |
| `BlockingTasks` | every fork on its own cached OS thread, for blocking work, with `BlockingLimiter` admission (`Overloaded` instead of stalling) |
| `DeterministicTasks` | "Pure deterministic seeded scheduler layer; runs in the BIR VM …, each fork a fiber" |

Cancellation is a scope-bound flag: `Task.cancel(move t)` flips it and never joins, "because a fiber blocked on a channel or a sleep cannot be interrupted"; code polls with `check_cancel(tok)` or blocking calls that take a `CancelToken` (`recv_cancel`, `send_cancel`) (Real). The rules (Real diagnostics):

```text
a `Task` spawned inside `scope` cannot outlive that `scope`
 consume it with `.join()` (or `.join_ok()`) or `Task.cancel(move task)` before `scope` exits
fork body may raise at most one error type
`return` cannot leave a concurrent arm: it runs as its own task
`?` returns early, and it cannot leave a concurrent arm: it runs as its own task
expected at least two concurrent arms
cannot move a non-copy or linear outer local into a `fork` job: borrow it if `Shareable`, or transfer it via a `Channel`
the worker reaches an `extern service` not declared `shareable`: mark the foreign binding `shareable extern service` only if its C functions are thread-safe, or call it outside the fork
```

"Concurrent arms" are a construct with at least two arms, each its own task. Its spelling is **Unknown**: the highlighter listed `all` and `race`, but app code uses both as ordinary variable names (`if all { … }`), and no public file writes the construct.

Data parallelism is library code over `Tasks`: `par_for`, `par_map_dynamic`, `par_map_cancellable` take a slice and a closure, "a worker forwards only `std.tasks.Tasks` and `shareable extern service` bindings" (Real). Shared state uses `std.sync`: `Channel` (`new`, `unbounded`, `send`, `recv`, `recv_cancel`, `sink`, `close`, `close_drain`), `Mutex` (`with`, `try_with`, `with_both`, poisoning), `Atomic`, and the linear counted handle `Shared` (`new_mutex`, `share`, `release`, `with`) (Real). A mutex is entered through a closure that gets exclusive `mut` access:

```blood
// Real: site excerpt, apps/bfd/par_walk.blood:478-521 (abridged)
let keep_going: bool = out_mx.with_try(|mut po: ParOut| -> bool {
    if cnt > 0 { po.found = true; po.count += cnt }
    // … write to stdout, set po.epipe on EPIPE
})
```

`pkg/verify` (toolchain) model-checks state machines and replays shrunk schedules; it is on [tooling](tooling.md#testing).

---

## What we take

- **`needs` / `fails` rows, unchanged as a surface.** Real Blood code shows they stay readable at systems scale, though rows of a dozen services appear. They match [design.md §7.1](../../design.md#71-rows).
- **FFI as an `extern service`, with `shareable` as a declared property.** A foreign symbol is an effect operation, so calling it needs a capability, a test can provide a fake, and thread safety is part of the binding. This answers part of [open question 19](../../design.md#open-question-19-trust-boundary) and feeds [§11.2 IAM from effect rows](../../design.md#112-iam-from-effect-rows).
- **Capabilities granted per dependency in the manifest.** A dependency gets `caps: []` unless the depending package says otherwise, and `Unsafe` cannot be granted at all. This is the package-level half of least authority that our rows alone don't give.
- **`provide { … } { … }` as the block form of Layers** ([§7.3](../../design.md#73-layers)), with static dispatch when the provided layer is known ([§7.4](../../design.md#74-dispatch)).
- **Concurrency as a service with swappable schedulers.** `scope`/`fork` lower to `Tasks`, and the same code runs on a work-stealing pool, on blocking threads, or as seeded fibers in the VM ([§7.5](../../design.md#75-runtime), [open question 12](../../design.md#open-question-12-concurrency-in-the-verifier)).
- **Crash-cut sweeps through a simulated disk as the test model for reconcilers** ([§10](../../design.md#10-verification-engines)).
- **Swallowed failures as compile errors.** A catch-all arm that drops a failure is refused.

## Questions for us

1. **Static vs dynamic handlers.** Blood compiles a known layer to direct calls and refuses what it can't resolve (a closure stored as a value can't use services). Our verifier needs dynamic handlers over the same code ([§7.4](../../design.md#74-dispatch)). Do we compile twice, as Blood appears to, or interpret kernel terms for search?
2. **FFI services and IAM.** If every `extern` symbol belongs to a service, should cloud SDK calls be `extern service`s whose operations carry refined resource arguments, so the IAM policy is the row ([open question 16](../../design.md#open-question-16-iam-model))? Blood's per-package `caps` and `ffi.symbols` are a second, coarser list we may want too.
3. **Continuations.** Blood chose no continuations: `suspends` marks where a task may pause, and the runtime does the pausing. That settles [open question 11](../../design.md#open-question-11-continuations) one way; it rules out user-written generators and resumable workflows.

## Sources

- Std source from the 0.0.4 store: `std/sys.blood`, `sys/host.blood`, `sys/dns.blood`, `test.blood`, `sim_env.blood`, `sim_fs.blood`, `sim_net.blood`, `tasks.blood`, `sync/channel.blood`, `sync/mutex.blood`, `sync/shared.blood`, `copy.blood`, `map_table.blood`, `meta.blood`, `meta_nodes.blood`
- `blood` 0.0.4 binary: `blood guide`, diagnostics (quoted), capability names, IR templates (`FailTrace`)
- `anomalyco/thorn` `src/api.blood`, `src/scheduler.blood`, `src/native.blood`, `cli/package.blood`; `anomalyco/thermite` `blood/thermite/destroy.blood`, `blood/CONTRIBUTING.md`; toolchain release packages `pkg/tls/package.blood`, `pkg/diff/package.blood`, `pkg/http/status_tests.blood`; `anomalyco/psychoscript` `blood/ARCHITECTURE.md`
- Site excerpts and demos (earlier pass): `apps/bfd/par_walk.blood`, `RedactedDossierPage-BgTNO65L.js` (effects and fault-injection demos), `bgrepSpec-DRaMFDG-.js` (handler table)
- Joel Hooks with Kit Langton, "Why AI Makes New Programming Languages Possible Again" (metadata only): https://www.youtube.com/watch?v=QOGvNOcbE5U
- Full list: [overview](assessment.md#sources)
