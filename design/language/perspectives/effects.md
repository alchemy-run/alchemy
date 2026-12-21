# Perspective: effects

Effects, errors, handlers, services and Layers, concurrency, cancellation, resources and distribution, compared across all forty-two language folders under `languages/`: the original thirteen, Batch A (Rust, Swift, Hylo, Vale, Koka, OxCaml, ATS, Move, SPARK, Effekt), Batch B (Idris 2, Agda, Rocq, F*, Dafny, Cedar, TLA+/Quint, P, Haskell, Racket) and Batch C (Ur/Web, Links, PureScript, Elixir, Julia, Terra, Nix, CUE, Flix). This is a **reduce** document: it lays out options side by side and decides nothing. The open choices it feeds are [design.md §7](../design.md#7-effects-errors-handlers-layers), [§8.2](../design.md#82-closure-serialization), [§11.2](../design.md#112-iam-from-effect-rows) and open questions [11](../design.md#open-question-11-continuations), [12](../design.md#open-question-12-concurrency-in-the-verifier), [15](../design.md#open-question-15-native-constructs-or-libraries), [16](../design.md#open-question-16-iam-model), [19](../design.md#open-question-19-trust-boundary) and [21](../design.md#open-question-21-linearity).

Inputs: every `languages/*/effects.md`, plus the effect-related parts of each `overview.md`, `type-system.md`, `runtime.md`, and a few `metaprogramming.md`/`verification.md`/`tooling.md` sections. Python has no effects page; its concurrency facts come from [python/runtime.md](../languages/python/runtime.md). Wing's phases and permission inference come from [wing/phases.md](../languages/wing/phases.md) as well as its effects page. Code keeps the source page's labels (**Real**, **Verified**, **Claimed**, **Inferred**, **Sketch**, *(sketch)*). Syntax marked "ours" is the provisional syntax from design.md, not a decision. Blood's pages were rewritten from the public Blood 0.0.4 compiler (its embedded guide and diagnostics), the full standard library source and ~1,400 public `.blood` files; Blood entries below follow that rewrite, and where an earlier version of this page said something different the change is noted.

Batch A labels are kept as their pages give them: Koka, Effekt, Rust, Swift, ATS, Move and SPARK use **(real)** / **(sketch)**; OxCaml tags each fact **[OCaml 5]** or **[OxCaml · Stable / Beta / Alpha]**; Hylo marks features **Implemented**, **Implemented (old)**, **Specified** or **Planned**; Vale marks them **Implemented**, **Prototype** or **Design only**. Koka, Effekt and OCaml 5/OxCaml are the three handler implementations in the batch and get the fullest treatment; Rust and Swift are the two languages whose effects are separate, non-polymorphic colours; SPARK (`Global`/`Depends` flow contracts) and Move (exact abort specifications, hot-potato obligations) are the two verification-first languages whose effect descriptions are contracts rather than types. Changes to earlier conclusions are marked "Changed with <language>".

Batch B pages all label snippets **(real)** / **(sketch)**. They bring evidence of four kinds. Haskell and Racket are the two languages with years of production experience of handlers and continuations: Haskell as eight competing effect libraries whose semantics disagree on scoped operations (§2.18), Racket as a runtime whose single control primitive is the multi-shot delimited continuation. F*, Idris 2, Rocq, Agda and Dafny are provers in which effects are monads with fixed meanings (F*), a linear world token plus a library that types whether code may throw (Idris 2), executable models with an equational theory (Rocq's interaction trees), host postulates (Agda) or heap frames (Dafny). TLA+/Quint and P are specification languages: nothing runs, so effects are state transitions and nondeterminism has several interpretations (§2.19). Cedar is effect-free and enters through IAM: its [aws-iam](../languages/cedar/aws-iam.md) and [policies-as-types](../languages/cedar/policies-as-types.md) pages give the target shape for §2.17.

Batch C pages label snippets **(real)** / **(sketch)** too. Two languages bring new handler designs: **Flix** (effects as set formulas with union, intersection, complement and difference; complete inference; multi-shot handlers on the JVM; regions with `Read[r]`/`Write[r]`; a standard library of effects with "middleware" handlers; and package security contexts plus an effect lock file, the closest design in the set to effects as a supply-chain permission boundary) and **Links** (Rémy rows with presence and absence; deep, shallow and parameterised handlers; `wild`, an effect that means "cannot run in the database"; session types; and control-flow linearity, which ships but is off by default). **PureScript** is the one language that *removed* an effect row (the type-only `Eff`, 2018) and kept handlers as a library (`Run`). **Elixir** has no effect typing but the most developed runtime structure for effects: processes, links, monitors, and supervision trees that start, stop and restart services. **Ur/Web** has one effect, `transaction`, in which every server effect is undoable and restarted on conflict. **Julia** infers an effect lattice for optimization only and added structured cancellation in 1.14. **Nix** and **CUE** keep evaluation pure and put effects in separate stages (build and activation; `cue cmd` tasks), and Nix's import from derivation is the set's documented case of stage mixing (§2.21). **Terra** has no effects in its object language; it appears in the matrices only. Changes to earlier conclusions are marked "Changed with <language>"; where Batch C fills or narrows a gap, §5 says so.

The requirements this perspective answers to ([design.md §1](../design.md#1-requirements)):

| Requirement | Row |
| --- | --- |
| No exceptions; failure is a typed effect; total functions are total | §1.1 |
| Clock, randomness, locale, zones, IO are effects in types | §1.1 |
| Effects are native; no promise or generator protocol | §1.1 |
| Fibers, interruption, scheduling, `Scope`, `Layer`, `Context` are part of the language runtime, with a specified semantics | §1.3 |
| IAM inferred, least privilege guaranteed | §1.6.6 |
| Effects and Layers in the runtime; LLVM and JS targets; closure serialization; interop with effect | §1.6.7–11 |

---

## 1. Matrix

### 1.1 Representation, handlers, dispatch, errors

| Language | Effect representation | Handlers (resume?) | Dispatch | Typed errors |
| --- | --- | --- | --- | --- |
| [TS + effect](../languages/typescript-effect/effects.md) | Monad-like value `Effect<A, E, R>`; `R` is a set of service keys | Services provided by value or Layer; no user continuations | Dynamic (`Context` is a `ReadonlyMap<string, any>`) | `E` channel, union of tagged classes; defects outside the type |
| [Unison](../languages/unison/effects.md) | Ability rows on every arrow `a ->{g, Abort} a`, inferred | `handle … with cases`, **multi-shot** `resume` | Dynamic; JIT runs tail-resumptive handlers natively | `Abort`, `Throw e`, `Exception` abilities |
| [Blood](../languages/blood/effects.md) | `needs { … }` rows of services + `fails { … }` rows of error types; FFI symbols are ops of `extern service`s | Layers implement every op of a service and return; **no resume**, no continuations (Verified absence); `suspends` marks ops that may pause | Inferred (medium) compile-time: each `provide` resolved and callers specialised; vendor claims "monomorphized · 0 vtable" | `fails { E1, E2 }` set of types, `fail`, `try`/`catch`, `?`, `??`; swallowed failures are compile errors |
| [Ship](../languages/ship/effects.md) | `effects [...]`, `errors [...]`, `provides [...]`, `forbid [...]` rows | `provide c = Impl <: Svc { … }`; **no resume** | Not stated | Polymorphic error tags matched with `error :tag` arms |
| [Lean 4](../languages/lean4/effects.md) | Monads and transformer stacks; `IO = EIO IO.Error` | Monad instances; order of transformers is semantics | Type-class resolution | `ExceptT`, `MonadExcept`; `ε := Empty` proves no failure |
| [Rattle](../languages/rattle/effects.md) | None; five marks over one `spec` predicate; IO is a syscall log | None ("no way to swap an implementation for a model") | n/a | `Result<_, Errno>` values; `#[never_panics]`, `panics_only_if` |
| [Bend 2](../languages/bend2/effects.md) | Library monad `IO(A)` over `Emit/Halt/Exit` | None; fixed foreign imports per backend | Per-backend import | Library `Result`, `IO.try` |
| [Vine](../languages/vine/effects.md) | One linear `&IO` handle (world token) | None; fixed extrinsic set | Built-in IVM agents | Not covered |
| [Zig](../languages/zig/effects.md) | None; `std.Io` and `Allocator` values passed by hand | Swappable vtable implementations (`Io.Threaded`, `Io.failing`) | Dynamic vtable (`anyopaque`) | Error unions `E!T`, **inferred** sets, exhaustive `switch` |
| [Scala 3](../languages/scala3/effects.md) | Capabilities captured by values `T^{c}` (experimental) | `given`/`using` capabilities; `try` provides `CanThrow` | Term inference | `throws E` = erased `CanThrow[E]` |
| [C# / F#](../languages/csharp/effects.md) | `Task<T>` (async only); F# computation expressions | Interfaces + DI containers (ecosystem) | Dynamic | Unchecked exceptions; F# `Result<'T,'E>` by convention |
| [Python](../languages/python/runtime.md) | None in the surveyed pages | n/a | n/a | Not covered (typing spec Exceptions chapter not read) |
| [Wing](../languages/wing/effects.md) | None; a two-valued phase (preflight/inflight) on every function type, plus a compiler-inferred permission set (`_liftMap`) outside the types | None | A platform picks each resource's implementation at synthesis (`newInstance`) | None; `throw` takes a string, `catch e` binds `e: str`; `try*` methods return `T?` |
| [Koka](../languages/koka/effects.md) | Row on every arrow `<l1,l2\|e>`, inferred (HM + row unification); duplicate labels allowed, no effect subtyping; `div`, `ndet`, `st<h>` are effects too | `handler`/`with`; **zero, one or many** resumes; operation kinds `val`/`fun`/`ctl`/`final ctl`/`raw ctl` priced differently; named and scoped handler instances; `mask`, `override` | Evidence passing: each function gets a vector of handlers; constant offset when the row is closed, tag lookup when open; tail-resumptive ops run in place | `exn` is a user-level effect with one `final ctl` and one `exception` payload type; typed errors are user effects (`raise`); `result`/`error` convert both ways |
| [Effekt](../languages/effekt/effects.md) | `T / { E1, E2 }`: the capabilities the *caller must provide*; no effect variables; boxed functions carry capture sets `at {c}`; `io`/`async`/`global` are resources, never effects | `try … with`, **lexical**; zero, one or many resumes; `resume` is a block that can be boxed and stored | Capability passing: each handler becomes an object passed to its use sites; no run-time search | `Exception[E]` interface per error type (library); `panic` uncatchable |
| [OCaml 5 / OxCaml](../languages/oxcaml/effects.md) | **[OCaml 5]** untyped: any function may `perform` any extension of `Effect.t`; **[OxCaml]** a zero-size `Handler.t @ local` token and a `yielding` mode bit | `try … with effect`, deep and shallow; **one-shot**, at-most-once checked at run time (`Continuation_already_resumed`) | Nearest handler on the fiber stack; fibers are growable heap stack segments | Untyped extensible `exn`; `Result`/`Or_error` by convention; an unhandled effect raises `Effect.Unhandled` at run time |
| [Rust](../languages/rust/effects.md) | None; separate colours: `async`, `const`, `unsafe`, `-> Result`, nightly `gen` | None; `async fn` compiles to a stackless state machine polled by a library executor | Static (monomorphized futures); executor is a library (tokio, embassy) | `Result<T, E>` + `?` (one `E` per function, no unions); `panic!` unwinds or aborts, untracked |
| [Swift](../languages/swift/effects.md) | Two keyword effects on function types: `throws(E)` and `async`; isolation (`@MainActor`, `isolated`) beside them | None; one-shot bridging continuations (`withCheckedContinuation`; noncopyable `Continuation` in 6.4) | Tasks on executors; actors are serial executors | Typed throws: exactly one type, `throws(Never)` = cannot throw; several sources collapse to `any Error`; traps uncatchable |
| [Hylo](../languages/hylo/effects.md) | Only access effects `let`/`inout`/`sink`/`set` on parameters (**Implemented**) | None; subscripts yield exactly once (**Implemented**) | n/a | Traps (**Implemented**); `throws`/`try` **Specified**, not implemented |
| [Vale](../languages/vale/effects.md) | None; `pure` (**Prototype**) freezes pre-existing memory and does not forbid I/O | None | n/a | `Result`/`Opt` values; `panic` prints and exits, no unwinding |
| [ATS](../languages/ats/effects.md) | Four fixed effects on arrows (`ntm`, `exn`, `ref`, `wrt`) as a bit set; `:<>` = pure and total | None | n/a | One extensible `exn`, **linear** (a handler must free it); proof-returning results (`fclose1`) |
| [Move](../languages/move/effects.md) | None; compute, storage, abort; gas bounds every run | None | Static; Aptos function values add dynamic calls with a run-time reentrancy lock | `abort` with a `u64` code: uncatchable, rolls back the transaction; specified exactly by `aborts_if` (a biconditional) |
| [SPARK](../languages/spark/effects.md) | Contract aspects, not types: `Global` (each object with a mode), `Depends`, `Side_Effects`, `Exceptional_Cases`, `Always_Terminates`, `Program_Exit`; generated from bodies when omitted | None | Static: the package body that owns the state implements it | Ada exceptions listed in `Exceptional_Cases`, a postcondition per exception; run-time-check exceptions must be proved impossible |

Batch B (split into a second table to keep the first readable):

| Language | Effect representation | Handlers (resume?) | Dispatch | Typed errors |
| --- | --- | --- | --- | --- |
| [Haskell](../languages/haskell/effects.md) | `IO` (a state-passing function over an erased token); transformer stacks and mtl classes; eight effect libraries over a type-level list `es` (`e :> es`) or value capabilities (Bluefin) | Library-dependent: freer libraries (polysemy, fused-effects, Heftia) resume many times; `ReaderT IO` libraries (effectful, Bluefin, cleff) cannot capture the continuation; GHC 9.6 `prompt#`/`control0#` primops are multi-shot with "no safe API … in base" | Type-class resolution (mtl; fused-effects carriers fused by specialisation); effectful: an environment array, static or dynamic per effect (`DispatchOf`); Bluefin: capability values | `Either`/`ExceptT`/`Error e` effects; beside them untyped `SomeException` (imprecise, synchronous, asynchronous) |
| [Racket](../languages/racket/effects.md) | None in types; direct style; everything is defined on continuations, frames and continuation marks | Delimited, composable continuations with prompt tags: **zero, one or many** resumes; handlers are a dozen-line library | Nearest prompt with the given tag (dynamic); a fresh tag is caught by no other library | `raise` any value, `with-handlers` by predicate; no types (contracts check at run time) |
| [F*](../languages/fstar/effects.md) | A lattice of labels (`Tot`, `GTot`, `Nd`, `Div`, `St`, `Ex`, `ML`, `Tac`), binds and lifts inserted by the checker; user effects from a representation monad with `reify`/`reflect`; WP indices removed in Aug 2026 | None; handlers only as a free-monad library (`tree a labs`), multi-shot by construction | Fixed per effect (its `repr`) | `Ex` (partial correctness only); Pulse `raises` with an ownership protocol per payload (checked; extraction refused, Dec 2026) |
| [Idris 2](../languages/idris2/effects.md) | `IO` is a linear world-passing function (`%World` at quantity 1); `HasIO`; transformers; `Control.App` (`App {l} es a`: an error list plus a `Path` saying whether it may throw) | None in the libraries; Idris 1's `Effects` and `ST` not ported; community freer monads | Interface resolution | `IO` cannot throw ("the continuation is executed exactly once"); `App es` an ordered list with `HasErr` membership proofs, `handle` removes one |
| [Agda](../languages/agda/effects.md) | None; `IO` is a postulate implemented by the backend; the stdlib wraps it in a coinductive deep embedding | None (research formalisations only) | The host's | Values (`Either`, `Maybe`, `Dec`) |
| [Rocq](../languages/rocq/effects.md) | None in Gallina; effects are modelled as monads, freer monads and **interaction trees** | ITrees `interp`: a handler `E ~> itree F` folded over a tree; the continuation is a function, so a handler may call it more than once | n/a: an extraction driver performs events | Values; no exceptions, no `panic` |
| [Dafny](../languages/dafny/effects.md) | Functions vs methods; `reads`/`modifies` frames; arrow kinds `->`/`-->`/`~>`; `{:print}` under a flag | None | Static | Failure-compatible types with `:-`; `expect` halts |
| [Cedar](../languages/cedar/effects.md) | None: total and effect-free; failure is the only effect | None | n/a | Six typed run-time errors; an erroring policy is skipped and reported |
| [TLA+ / Quint](../languages/tla/effects.md) | Actions are relations between this state and the next; Quint's modes (Stateless, State, Non-determinism, Action, Run, Temporal) sit on an inferred effect system `Read[vars]`/`Update[vars]`/`Temporal[vars]` | None; `oneOf` is interpreted differently by each engine (§2.19) | n/a | None: a disabled action or a property violation |
| [P](../languages/p/effects.md) | A fixed set of effectful statements (`send`, `new`, `raise`, `goto`, `receive`, `announce`, `$`, `choose`), each restricted by context | None; `receive` is a one-shot blocking wait inside a handler | `raise` looks up the *state's* handler table, not the call stack | None: `assert`, unhandled events and deadlocks end the schedule; protocol errors are data |

Batch C:

| Language | Effect representation | Handlers (resume?) | Dispatch | Typed errors |
| --- | --- | --- | --- | --- |
| [Flix](../languages/flix/effects.md) | A set formula on every expression (`{}`, `IO`, `ef1 + ef2`, `ef - Block`, `~ef`), inferred completely by Boolean unification; three kinds: primitive (`IO`, `NonDet`, `Chan`, unhandleable), algebraic (`eff`), heap (`Read[r]`/`Write[r]`, gone at region end) | `run … with handler`; dynamic, deep, **multi-shot**; first-class handlers; default handlers per effect; no operation kinds, masking, named instances or `finally` | Nearest handler at run time; on the JVM a suspension unwinds by copying frames (§2.3) | `Result`/`Validation` values; exceptions as an `eff` with a `Void` operation; `bug!` untyped |
| [Links](../languages/links/effects.md) | Rémy row on every arrow, labels present, absent (`Op-`) or presence-polymorphic (`Op{_}`); built-ins `wild` ("cannot run in SQL") and `hear:A` (mailbox type) | `handle` (deep), `shallowhandle`, parameterised; **multi-shot**; behind `--enable-handlers`; built-ins unhandleable | Nearest handler (generalised continuations on the server, CPS JavaScript on the client; shallow handlers not on the client) | None in the language; `error` aborts; failure as a user operation; session exceptions (`raise`, `try … otherwise`, flag) |
| [PureScript](../languages/purescript/effects.md) | `Effect a` (a zero-argument JS function, untracked) and `Aff a` (async, fibers); the row-indexed `Eff` (2014–2018) was removed; typed effects only in libraries (mtl classes, `Run` over `VariantF` rows) | `Run`: interpreters over a free monad, multi-shot (`runChoose`); none for `Effect`/`Aff` | Dictionary passing (classes); `Run`: a loop over data | `Either`/`ExceptT`; untyped JS `Error` in `Effect`/`Aff`; `Variant`-typed checked exceptions (library) |
| [Elixir](../languages/elixir/effects.md) | None; any function may do I/O, send, raise, throw or exit | None; `receive` is the only suspension point | n/a | `{:ok, v} \| {:error, r}` tuples by convention; three untyped exception classes (error, throw, exit) |
| [Ur/Web](../languages/urweb/effects.md) | One monad `transaction` (plus pure `signal` on the client); which effects and which side (server/client) are not in the type | None; internal one-shot CPS for client `rpc` | n/a | None: `error` aborts the transaction; `tryDml`/`tryRpc` return `option` |
| [Julia](../languages/julia/effects.md) | None in types; the compiler infers an effect bit vector per call (`:consistent`, `:effect_free`, `:nothrow`, `:terminates`, `reset_safe`, …) for optimization; `@assume_effects` overrides it, unchecked | None; tasks are one-shot coroutines | Multiple dispatch | Untyped exceptions; `nothing` returns by convention |
| [Terra](../languages/terra/effects.md) | None; C control flow plus `defer` | None | n/a | Return codes; Lua errors at code-generation time |
| [Nix](../languages/nix/effects.md) | None: evaluation is pure; effects live in the build and activation stages; a few impure builtins disabled in pure mode | None in the language (Snix's evaluator suspends internally) | n/a | Untyped `throw`/`assert` (catchable as a boolean by `tryEval`), `abort` (not) |
| [CUE](../languages/cue/effects.md) | None in evaluation; effects are typed task values in `_tool.cue` files, run by `cue cmd` as a dataflow graph | None | Task `$id` names a Go implementation | Errors are values (bottom); `error(msg)`; experimental `try` |

### 1.2 DI, concurrency, cancellation, resources, distribution, testability

| Language | DI / Layers | Concurrency | Cancellation | Resource safety | Distribution | Testability |
| --- | --- | --- | --- | --- | --- | --- |
| TS + effect | `Layer<ROut, E, RIn>`, memoized by reference | Fibers, four fork lifetimes, `concurrency` option, STM | Asynchronous interruption, uninterruptible regions | `Scope`, `acquireRelease`, finalizers get `Exit` | `effect/cluster` entities, `effect/workflow` | `TestClock`, `provideService`, `Random.withSeed` |
| Unison | Handlers nest; `Cloud.main` vs `.local` | `Remote.fork`/`await`, `STM`, `Threads` | Not covered | Not covered | `Remote` ability, closures by hash, `Location g` | `Remote.pure.run`, swapped outer handler |
| Blood | `layer` implements services (params, `let` state, own `needs`); `bundle`s; `provide { … } { … }`; package manifests grant caps per dependency | `scope { fork { … } }` lowered onto a `Tasks` service; schedulers are layers (`PoolTasks`, `BlockingTasks`, seeded `DeterministicTasks`) | Scope-bound `CancelToken`, polled (`check_cancel`, `recv_cancel`); `Task.cancel` never interrupts | `linear` must-consume + `defer`/`errdefer`; traps skip both | Not covered | `std.sim.Env` deterministic machine, `std.r#test` fakes, seeded/searchable tests, crash-cut sweeps (`sim_fs_cut_sweep`) in std |
| Ship | Provider struct with `init`/`drop` | `Std.Fiber.Scope`, domains with `@ shared`, actors | Scope tears down siblings | `drop(exit)`, `uses Must`, `escape Never` | Typed RPC, schema hash, 1-RTT pipelining, remote signals | `Std.Timer.Virtual.run`, in-memory providers |
| Lean 4 | `ReaderT`, `MonadLiftT` | `Task`, `Async` over libuv | IO tasks cooperative; pure tasks die when dropped | Refcount finalization | None | `vcgen` proofs over monads |
| Rattle | n/a | `thread::join`, lock levels | `canceled { … }` postcondition at each `await` | Linear by default | None | Proofs over syscall logs |
| Bend 2 | n/a | `IO.fork`/`IO.join`, `Chan` | Not covered | Affine handles, returned even on failure | None | Proof gate fails on foreign code |
| Vine | n/a | Interaction-net parallelism | n/a | `IO` has no `Fork`/`Drop` | None | n/a |
| Zig | Explicit parameters | `Io.Evented`, `Io.Threaded`, io_uring, GCD | Not covered | `defer`, `errdefer` | None | `Io.failing`, `FailingAllocator` |
| Scala 3 | Context parameters | Gears `Async` (Caprese, a `Control` capability) | Not covered | Escape checking of captured capabilities | None | n/a |
| C# / F# | DI containers (runtime-resolved) | Hot `Task`s, `WhenAll`, F# `and!` | `CancellationToken` passed by hand | `using`, `await using`, `finally` | None | n/a |
| Python | n/a | GIL / free-threading, subinterpreters, `asyncio` | Not covered | Not covered | None | n/a |
| Wing | Platforms per target (`sim`, `tf-aws`, user `*.wplatform.js`); no services | Every inflight call auto-awaited, so none within a call; parallelism through `invokeAsync`, queues, topics | None in the language; a Lambda timeout ends the process | `try`/`finally`; `cloud.Service` stop closure; provisioning delegated to Terraform/CloudFormation | Inflight closures bundled per host; captures copied as JS literals or env-var-backed clients; IAM inferred from call sites | `sim` platform enforcing lift-derived permissions; `test` blocks run on `sim` or a real cloud |
| Koka | Handlers are the services; named handler instances `ev<h>`; implicit parameters | `std/async` strands over libuv/JS (v3.2.9, "only basic operations"); `std/os/task` threads take total functions only ("very experimental") | Cancellation is an effect: a cancelled await resumes with `Cancel`, the strand then calls `discontinue` (a `final ctl`) and its `finally` clauses run | `finally`/`initially`; under multi-shot a `finally` runs once per strand; no linear types | None (no serialization of values or closures) | Swapped handlers |
| Effekt | A handler is a capability is an object; two instances of one effect are two names | Single-threaded cooperative `spawn`/`promise`; a task may capture only `{io, async, global}` | None: a task is abandoned by never resuming it | `Exception[E].finalize` for one `E`; dynamic wind (OOPSLA 2025) only in a research branch; generational I/O handles | None | Swapped handlers |
| OCaml 5 / OxCaml | None built in; Eio passes capabilities (`env#net`); **[OxCaml]** fiber-local `Dynamic` | Fibers; domains; **[OxCaml]** `Parallel.fork_join2` needing `portable`/`contended` modes; preemptible fibers (experimental) | None built in; a scheduler `discontinue`s a fiber; Eio raises `Cancel.Cancelled` at the next suspension | `Fun.protect ~finally`; a continuation never resumed leaks its fiber and resources | — | — |
| Rust | Capability traits passed as arguments; Axum/Bevy extractors | `async` over library executors; `std::thread::scope` (no async equivalent on stable) | Drop the future; "cancellation safety" is prose in docs; no async drop on stable | RAII `Drop`, `DropGuard` (1.100); leaks are safe | None | — |
| Swift | `@TaskLocal` values; protocol parameters | Structured: `async let`, task groups; actors; `Sendable` + region isolation (`sending`) | Cooperative flag; `checkCancellation`; shields (6.4), cancellation scopes and deadlines (6.5) | `defer` (may `await` since 6.4); `~Copyable` + `deinit` | Distributed actors: calls serialized, closures never | — |
| Hylo | Givens (implicit parameters), **Implemented** | Structured `spawn`/`await` on stackful coroutines, no `async` colour (**Specified**) | `StopToken`, or dropping the handle (**Specified**) | Destruction at last use; types without `Deinitializable` must be consumed | None | — |
| Vale | — | None; `parallel` parsed and ignored (**Design only**) | Not discussed | Higher RAII: a struct without `drop` must reach a destroyer; panics skip destroyers | — | Record/replay of every FFI input (**Prototype**, single-threaded) |
| ATS | `fun{}` templates overridden by a local `implement` (compile time) | pthreads taking linear closures; linear lock tokens; session-typed channels | None | Linear values and views must be consumed; `longjmp` runs no cleanup | — | — |
| Move | Capabilities as explicit parameters (`&signer`, `&Clock`, `&Random`, `&AdminCap`) | None in the language; the chain runs transactions in parallel (Block-STM inferred, Sui declared object sets) | None: a transaction completes or aborts | Hot potatoes (no abilities) must be discharged; abort rolls everything back | Transactions; Aptos stores closures as function identity + BCS of captures | — |
| SPARK | Abstract state refined in the package body | Ravenscar/Jorvik tasks and protected objects; data races excluded by flow analysis, deadlocks by priority ceilings | None (`abort` forbidden) | `finally` (SPARK 26); ownership with `Needs_Reclamation` proves release | None | Proof (flow + Why3) |

Batch B:

| Language | DI / Layers | Concurrency | Cancellation | Resource safety | Distribution | Testability |
| --- | --- | --- | --- | --- | --- | --- |
| Haskell | `ReaderT Env IO`: a record of services built at start-up; effect-library handlers; mtl instances | Green threads, `MVar`, STM (`retry`/`orElse`), the `async` library | Asynchronous exceptions (`throwTo`, `killThread`, timeouts) with `mask`/`uninterruptibleMask` | `bracket`, `ResourceT`; lazy I/O can outlive `withFile` | `static` pointers plus a serialised environment, same binary only (Cloud Haskell, `distributed-closure`) | Pure interpreters per effect; QuickCheck |
| Racket | Parameters (dynamic, with defaults); units (components linked and checked at link time) | Coroutine threads; Concurrent ML events and `sync`; futures, places, parallel threads (9.0) | `kill-thread` (immediate, no unwinding) or breaks (`exn:break`, unwinds) | `dynamic-wind` (on every exit *and* re-entry); custodian trees (close OS resources, no user code, memory limits); wills | Serializable closures and continuations by whole-program defunctionalization (stateless servlets) | `racket/sandbox`, engines |
| F* | Type classes or record arguments; no environment effect | Pulse `par`, task pools, locks; interleaving semantics; no async | None | Pulse `defer` plus exact ownership transfer at every exit (static) | None | Proof |
| Idris 2 | Interfaces over `es` (`Console`, `FileIO`) chosen by interface search | OS threads, mutexes, channels (Chez and RefC only, none on JS); `Control.App`'s `fork` starts the child in a fresh error list | None | Bracket over `Either`; linear handles on paths that cannot throw; GC finalisers | None | — |
| Agda | — | Haskell FFI only | — | — | None | — |
| Rocq | n/a (ITree handlers model it) | None in Gallina; `fork`/CAS in Iris's embedded languages | — | Embedded languages only | None | Proof (`≈`, Iris WPs) |
| Dafny | `replaceable module`s and abstract module imports at build time | None; `{:concurrent}` = empty frames; IronFleet state machines | None | Ghost state and contracts | Modelled (IronFleet) | Proof; `:- expect` |
| Cedar | — | None | — | — | — | Determinism; analysis |
| TLA+ / Quint | — | Interleaving of actions; a "message soup" network | Modelled as an action that disables others | State | Modelled | `run` scenarios, model checking, Choreo interpreters |
| P | Module binding `{ Abstract -> Real }` per test | Machines with unbounded FIFO queues, no shared memory | `halt` (later sends are dropped) | None (foreign code) | Machines model nodes; PObserve checks production logs | Schedule exploration with replayable `.schedule` files; timer and failure-injector machines |

Batch C:

| Language | DI / Layers | Concurrency | Cancellation | Resource safety | Distribution | Testability |
| --- | --- | --- | --- | --- | --- | --- |
| Flix | Default handlers inserted at `main`/`@Test`; library "middleware" handlers stacked with `with` (§2.7); no lifetime or sharing | `spawn e @ rc` on JVM virtual threads, joined when region `rc` ends; channels and `select`; `par` only for pure expressions | None | None (no `finally`); regions scope mutation, not resources | None; spawned code may carry only primitive effects | Swapped handlers; `withInMemoryFS`, `Random.runWithSeed` in the stdlib |
| Links | Handlers | Erlang-style processes with typed mailboxes; session-typed channels; cooperative on both tiers | None user-visible | Linear session endpoints (`End` must be closed); failure cancels a discarded continuation's endpoints | `client`/`server` annotations; server continuations shipped to the browser and back (§2.11) | Handlers (not for built-ins) |
| PureScript | mtl classes over one application monad (`ReaderT Env Aff`); no memoized graph | `Aff` fibers, cooperative on JS; `ParAff` | `killFiber`, cancelers from `makeAff`, `supervise`, `invincible` | `bracket` (acquire and release uncancellable) | None | `Run` pure handlers |
| Elixir | Supervision trees: ordered start, reverse shutdown, restart strategies; services found by registered name | Preemptive processes with private heaps, copied messages; `Task`, `GenServer`; GenStage back-pressure | Kill the process (`:kill` untrappable, `:shutdown` runs `terminate/2`) | A process owns its ports, sockets, tables; its exit releases them | Same primitives across nodes; closures by module MD5; FLAME | — |
| Ur/Web | None | Server: one thread and one serializable SQL transaction per request, retried on conflict; client: cooperative threads | None | Per-request runtime ownership; FFI cleanup hooks and commit/rollback callbacks | Closures serialized into URLs (functions refused) | — |
| Julia | `ScopedValue` (dynamic, inherited by child tasks) | Tasks on OS threads, channels, locks, atomics; data races are undefined behaviour | Structured, level-triggered tokens (1.14) | `try`/`finally`, do-block functions; GC finalizers | `Distributed`: closures by name, REPL lambdas with their IR | — |
| Terra | — | `pthread` via C; experimental atomics; GPU kernels | None | `defer` | Object files (`saveobj`) | — |
| Nix | `callPackage` fills function arguments by name (untyped) | None in the language; parallel and remote builds | Builder processes killed | None (builds are processes) | Ships built artifacts, never functions | Pure evaluation mode |
| CUE | — | One goroutine per ready task | Go `context` | Inside each task's Go implementation | None | — |

---

## 2. Axes

### 2.1 Where the effect shows in a signature

One function, "reads the store and may fail", in each representation.

```ts
// TS + effect: three covariant channels
declare const getUser: (id: string) => Effect.Effect<User, NotFound, Db>
declare const charge: (u: User) => Effect.Effect<Receipt, Declined, Payments>
// sequenced: Effect<Receipt, NotFound | Declined, Db | Payments>
```

```unison
-- Unison: a row on each arrow, inferred; {g} passes the caller's effects through
stopIfTrue : (a ->{g} Boolean) -> a ->{g, Abort} a
List.map : (a ->{e} b) -> [a] ->{e} [b]               -- no map/traverse split
```

```blood
// Blood (Real, std/sys/host.blood, std/map_table.blood): needs + fails after the return type;
// a callback's failures pass through as `fails E`, but there is no row variable over `needs`
pub fn std.sys.Stdio.read_all_bytes(cap: u64) -> std.bytes.Bytes needs { std.sys.Stdio } fails { std.sys.IoError } {
pub fn std.Map.retain<K: std.Eq + std.Hash, V>(mut m: std.Map<K, V>, keep: |K, V| -> bool fails E) fails E {
```

```ship
// Ship: effects, errors, and forbid rows
fn pair_ids(): (Int, Int) effects [Counter] = (Counter.next(), Counter.next());
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] = (acc * 31 + byte_val) % 65521;
```

```lean
-- Lean: the monad is the effect; polymorphism via classes
def StateT  σ m α := σ → m (α × σ)
def ExceptT ε m α := m (Except ε α)
-- [Monad m] [MonadStateOf σ m] [MonadExcept ε m]
```

```scala
// Scala 3: capabilities captured by the closure, not a row
def runOnNewThread[T](body: () ->{any.except[Control]} T): T
def f(x: Double): Double throws LimitExceeded = ...    // = (using CanThrow[LimitExceeded])
```

```vi
// Vine: a linear handle; no handle, no IO
pub fn main(&io: &IO) { while io.read_line() is Some(line) { io.println(line); } }
```

```zig
// Zig: only failure is in the type; I/O is a value passed by hand
fn parse(s: []const u8) !u32 { ... }   // inferred: error{ Empty, BadDigit, Overflow }
```

```csharp
// C#: only asynchrony is in the type
async Task<int> GetTaskOfTResultAsync() { ... }
```

```rattle
// Rattle: no effect type; a limit over the run
fn len(&self) -> usize
    spec { λ run. limited_to (λ _ _. no_effects) this-clauses run }
```

```wing
// Wing (sketch, from wing/effects.md): only the phase is in the type; failure is an untyped exception;
// `get` on `photos` is recorded in the compiler's _liftMap, not in the signature
let f = inflight (k: str): str => { return photos.get(k); };   // inflight (k: str): str
```

```koka
// Koka (real, book "Polymorphic effects", "Effect types"): a row on every arrow with a tail variable;
// arguments' rows unify, so the result is the union; div and exn are effects like any other
map   : (xs : list<a>, f : (a) -> e b) -> e list<b>
fun square4( x : int ) : exn int     { throw( "oops" ); x*x }
fun catch( hnd : (string) -> e a, action : () -> <raise|e> a ) : e a   // instantiable at <raise,raise>
```

```effekt
// Effekt (real, docs "Lightweight Effect Polymorphism", tour "Captures"): the set says what the
// caller must provide; a block parameter's effects stay with the caller, so no effect variable
def eachLine(file: File) { f: String => Unit / {} }: Unit / {}   // f may still use the caller's handlers
def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = <> // boxed: captures listed, here none
```

```ocaml
(* OxCaml (real, stdlib/effect.mli, [OxCaml]): a zero-size, non-escaping token says "inside some handler";
   it does not say which effects *)
val perform : Handler.t @ local -> 'a t -> 'a                   (* Effect.Safe.perform *)
```

```swift
// Swift (real, SE-0413): one thrown type per function; generic E = Never means "doesn't throw"
func map<U, E: Error>(body: (Element) throws(E) -> U) throws(E) -> [U]
```

```ats
// ATS (real, libats/libc/SATS/stdio.sats, book ch. 12): four fixed effects; <> = pure and total
fun fopen{m:fm} (path: NSH(string), fmode(m)) :<!wrt> FILEptr0(m) = "mac#%"
fun ifact {n:nat} .<n>. (n: int(n)) :<> [r:int] (FACT(n, r) | int r)
```

```ada
-- SPARK (real, UG "Subprogram Contracts"): data effects per object with a mode, plus information flow
procedure Add_To_Total (Incr : in Integer) with
  Global  => (In_Out => Total),     --  may read and write Total, nothing else
  Depends => (Total =>+ Incr);      --  new Total depends on old Total and Incr
```

```move
// Move (real, Aptos Move Book "Move Prover User Guide"): no effect in the type; the spec states
// exactly when it aborts (an unlisted abort fails verification)
spec increment {
  aborts_if !exists<Counter>(a);
  aborts_if global<Counter>(a).value == 255;
}
```

```haskell
-- Haskell (real, Bluefin module docs): effects are capability *arguments*; each carries a scope
-- variable that ties it to the handler that made it, so two states of one type are two variables
incrementReadLine ::
  (e1 <: es, e2 <: es, e3 <: es) =>
  Modify Int e1 -> Throw String e2 -> IOE e3 -> Eff es ()
-- effectful (real, Effectful.Dispatch.Dynamic): the same need as a constraint on a type-level list
readFile :: (HasCallStack, FileSystem :> es) => FilePath -> Eff es String
```

```fstar
// F* (sketch, from fstar/effects.md §1): direct style; the checker inserts binds and lifts the
// Tot expression into St, the least upper bound of the labels involved
let read_twice (r:ref int) : St int =
  let a = !r in
  let b = !r in
  a + b
```

```idris
-- Idris 2 (real, docs "Introducing App", "Linear Resources"): which errors, and separately whether
-- the computation may throw at all; a linear continuation is allowed only after a NoThrow step
data App : {default MayThrow l : Path} -> (es : List Error) -> Type -> Type
bindL : App {l=NoThrow} e a -> (1 k : a -> App {l} e b) -> App {l} e b
```

```dafny
// Dafny (real, Reference Manual §7.1.5): a function value carries its precondition and read frame
// as ghost functions, and higher-order code passes them on by hand
function Sum(f: int ~> real, lo: int, hi: int): real
  requires lo <= hi
  requires forall i :: f.requires(i)
  reads f.reads
```

```
// Quint (real, ADR004): modes are declared, effects inferred; `pure` means "adds no read"
pure def P(a) = a + 1 // (Read[r1] & Temporal[t1]) => Read[r1] & Temporal[t1]
def S(a) = y + a      // (Read[r1] & Temporal[t1]) => Read['y', r1] & Temporal[t1]
action A2 = x' = S(1) // Read['y'] & Update['x']
```

```flix
// Flix (real, book "effect-polymorphism.md", "effects-and-handlers.md"): effects are set formulas;
// composition is union, handling is difference, a parameter can exclude an effect
def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2) = x -> g(f(x))
def onClick(listener: KeyEvent -> Unit \ (ef - Block), ...): ...
def handleAmb(f: a -> b \ ef): a -> List[b] \ ef - Amb = ...
```

```links
# Links (real, tests/handlers.tests; quick-help): a row label can be absent (Choose-), and the
# arrow says whether code may run in the database: -> is tame, ~> is wild
sig allChoices : (Comp(a, {Choose:Bool|e})) -> Comp([a], {Choose- |e})
links> fun (e) {query {e}};
fun : ([(|a::Base)]) -> [(|a::Base)]
```

```purescript
-- PureScript (real, purescript-eff v3.1.0, removed in 0.12): a row of effect labels with no handlers;
-- at run time every Eff was the same zero-argument JavaScript function
foreign import data Eff :: # Effect -> Type -> Type
-- today:  main :: Effect Unit     -- nothing in the type says what main does
```

```ur
(* Ur/Web (real, basis.urs): one effect; side and kind of effect are not in the type
   (query, dml, alert and send all return `transaction …`) *)
val dml : dml -> transaction unit                 (* aborts on a constraint violation *)
val tryDml : dml -> transaction (option string)   (* returns the database's message instead *)
```

```
// ours (provisional)
fn place(o: Order) -> Receipt needs { Inventory, Payments, Clock } fails { OutOfStock, PaymentDeclined }
```

| Option | Seen in | Inferred? | Polymorphism | Visible in signatures |
| --- | --- | --- | --- | --- |
| Value with phantom channels | effect | Yes, through `gen` conditional types | Union + `Exclude` | `E`, `R` |
| Row on every arrow | Unison | Yes | `{g}` row variables | All abilities |
| `needs`/`fails` rows | Blood, Ship | Blood: written by hand, except a derived function's rows, which are inferred from its body; Ship infers modes | Blood: `fails E` for callbacks, none over `needs` (a closure literal is inlined into its callee instead); Ship rows polymorphic in errors | All services + errors; Blood rows reach a dozen services (thermite's worker pool names 13) |
| Monad stack | Lean, Bend, F#, Haskell (transformers + mtl), Idris 2 (transformers), Rocq and Agda (library monads) | Type classes | `[MonadX m]`; mtl's functional dependencies allow one state per type | The monad only |
| Type-level list over `ReaderT IO`, or value capabilities with a scope variable | Haskell effectful, cleff (`e :> es`); Bluefin (`Modify Int e1`, `e1 <: es`) | Constraints inferred; Bluefin capabilities are explicit arguments | The list variable `es` | Every effect |
| Label lattice, binds and lifts inserted | F* | Yes (least upper bound) | None: a tag-and-thunk encoding or a free-monad index; Pulse: "no effect polymorphism over raising" | One label (`Tot`, `St`, `ML`, …) |
| Error list plus a may-throw bit | Idris 2 `Control.App` | Interface search | Over `es` | `App {l} es a` |
| Read and update sets over state variables, separate from types | Quint modes (ADR004) | Yes | Effect and "entity" variables | The qualifier only (`pure def`, `def`, `action`, `temporal`) |
| Heap frames and arrow kinds | Dafny | Written | `f.reads`, `f.requires` threaded by hand | `reads`/`modifies`; `->` / `-->` / `~>` |
| Captured capabilities | Scala 3 | Yes (separate phase) | Capture-set variables `C^` | Captures |
| Linear world token | Vine | n/a | None | "has `&IO`" |
| Explicit capability parameters | Zig | No | None | Parameter list |
| Async marker only | C# | n/a | n/a | `Task<T>` |
| Predicate on runs | Rattle | No | `m-allows` through bounds | `spec` clauses |
| Two-valued phase | Wing | Phase from the enclosing scope; operations inferred after type checking | None (`unphased` rejected, #435) | `inflight` or preflight only |
| Row with tail, duplicate labels, no subtyping | Koka | Yes (HM); closed for display, reopened at use | Row tail variables only; no abstraction over labels | Every effect, including `div`, `ndet`, heap `st<h>` |
| Required capabilities; captures only on boxes | Effekt | Yes; capture sets inferred | Contextual, through second-class blocks; no variables | Effects the caller must handle; `/ {}` does **not** mean pure |
| Handler token + one mode bit | OxCaml | Modes inferred within a file | None needed (one bit) | Whether, not which |
| Separate keyword colours | Rust (`async`, `const`, `unsafe`, `Result`), Swift (`throws(E)`, `async`) | Rust: no; Swift: thrown type not inferred for closures (behind `FullTypedThrows`) | Swift: errors only, by generic `E` with `Never`; `async` none (no `reasync`); Rust: none (keyword generics abandoned, const traits on nightly) | The colour only |
| Access effects on parameters | Hylo | Bundles pick the variant per call site | Specified only (`base_access: access`) | `let`/`inout`/`sink`/`set` per parameter; nothing about I/O |
| Fixed four-bit set | ATS | Checked, written | Effect variables exist in syntax, rarely used | `<>`, `!exn`, `!wrt`… |
| Contract aspects beside the signature | SPARK | `Global`/`Depends` generated from SPARK bodies; coarse from non-SPARK ones | None; access-to-subprogram may not touch globals | Every global object and its mode |
| Exact abort spec, no type | Move | Spec inference (2026) | Behavioral predicates `aborts_of<f>` for function values | Nothing in the type |
| Set formula (`+`, `&`, `~`, `-`) compared modulo Boolean equivalence | Flix | Yes, complete within a function (Boolean unification, NP-hard; ~1.4× slower inference in the 2020 evaluation) | Effect variables; exclusion `ef - X`; abstraction-site sub-effecting (0.80) | Every effect, including heap `Read[r]`/`Write[r]` |
| Rémy row with presence and absence, one row per effect scope | Links | Yes (row unification); eight "effect sugar" options to hide variables | Row and presence variables | User operations plus `wild`, `hear:A`, `SessionFail` |
| Phantom row over one runtime representation (removed) | PureScript `Eff` (2014–2018) | Yes | Row variables | Every label; nothing handled them |
| One monad, no labels | Ur/Web (`transaction`), PureScript today (`Effect`, `Aff`) | n/a | None | Whether, not which |
| Inferred bits used by the optimizer, outside signatures | Julia (`Base.infer_effects`); Ur/Web's optimizer (`ReadDb`, `WriteDb`, `WritePage`) | Yes | n/a | Nothing |
| Nothing | Vale (`pure` is a memory device), Racket (direct style), Agda (postulated `IO`), Rocq (no effects in Gallina), Cedar (effect-free), P (fixed statements restricted by context), Elixir, Terra, Nix and CUE (pure evaluation, effects in other stages) | — | — | — |

Koka and Effekt are the two complete designs for typed handlers, and they read the same annotation differently. In Koka a row is an upper bound on what a function *does* (POPL 2017: "effect types cannot be discarded (except through handlers)"), so a closed row like `<console,exn>` is a guarantee. In Effekt a set is what a function *requires from its caller*; a block parameter typed `/ {}` may still use the caller's handlers, and purity is stated only by a box with an empty capture set (`at {}`). The Effekt page tabulates the consequences ([Effekt §7](../languages/effekt/effects.md#7-contextual-effect-polymorphism-no-effect-variables), [§20](../languages/effekt/effects.md#20-comparison-with-koka-and-scala-3)); Tang and Lindley's *Rows and Capabilities as Modal Effects* (2025) encodes both in one calculus. A verifier that reads `/ {}` as "no observable effect" would be wrong for Effekt and right for Koka (analysis).

Batch B adds a third and fourth reading of "pure". Quint's `pure def` means "adds no read effect on top of the effects that the parameters may carry" (ADR004), the row-polymorphic idea applied to state access; F*'s `Tot` means total and effect-free, the bottom of a fixed lattice. Haskell's library history explains the shape of the two designs that won there: the Bluefin docs split libraries into **synthetic** (mtl, fused-effects, polysemy: effects as data interpreted later; multi-shot works; performance "depends critically on GHC optimization") and **analytic** (effectful, Bluefin: a typed wrapper around `IO`; predictable performance and `bracket`; no multi-shot), and the 2022–2025 adoption went to the analytic side ([Haskell §6.9](../languages/haskell/effects.md#69-comparison)). effect-ts's `Effect<A, E, R>` is analytic in that sense (analysis).

Batch C adds a third algebra and the one recorded retreat. Flix's effects are Boolean formulas over effect names, so the same operator that types handling (`ef - Amb`) also states exclusion ("any effect but `Block`"), upper bounds and disjointness, which a row cannot say directly; its `{}` means pure in Koka's sense. The ECOOP 2023 paper argues that rows "poison" sibling sub-expressions that share an effect variable; the Flix page itself notes that whether a given row system does so depends on how it generalizes (Koka instantiates `map`'s variable per call), so the claim is about naive row unification ([Flix §2](../languages/flix/effects.md#2-effects-are-set-formulas)). PureScript is the counter-evidence on rows: its `Eff` row was removed after four years because it was "purely a phantom type" over one runtime representation, with no handlers and "So many unintuitive errors for things which *should* work". Its page draws the lesson that "an effect row with no handlers and no per-effect semantics was judged not worth its inference cost" ([PureScript §2](../languages/purescript/effects.md#2-the-eff-row-and-why-it-was-removed)); rows came back as `Run`, a library with handlers. Links' absence (`Choose-`) is a negative capability in the row ("this callback may not do X"), the row-based route to what Flix does with difference.

### 2.2 A service and its test double

```ts
// TS + effect: a key, a live value, a test value
class Random extends Context.Service<Random, { readonly next: Effect.Effect<number> }>()("MyRandomService") {}
const program = Effect.gen(function* () {           // Effect<void, never, Random>
  const random = yield* Random
  console.log(yield* random.next)
})
const runnable = Effect.provideService(program, Random, { next: Effect.sync(Math.random) })
program.pipe(Effect.provideService(Random, { next: Effect.succeed(7) }))   // test double
```

```unison
-- Unison: a handler is a recursive function over requests, state threaded by recursion
inMemory : '{g, KVStore k v} r ->{g} r
inMemory prog =
  impl : Map k v -> Request {KVStore k v} r -> r
  impl m = cases
    { pure }                      -> pure
    { KVStore.get k -> resume }   -> handle resume (Map.get k m) with impl m
    { KVStore.put k v -> resume } -> handle resume () with impl (Map.insert k v m)
  handle prog() with impl Map.empty
```

```blood
// Blood (Real, anomalyco/thorn src/api.blood and src/scheduler.blood, abridged):
// a service, a silent layer for tests, and a layer with its own needs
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

// Real: std/sys/dns.blood — a layer with parameters and state
pub layer std.sys.MemDnsStore(): std.sys.DnsTable {
    let store: std.sync.Shared<std.sync.Mutex<std.sys.DnsRecords>> = std.sync.Shared.new_mutex<std.sys.DnsRecords>(empty_dns_records());
    fn lookup(host: str) -> std.Vec<str> fails { std.sys.DnsError } { mem_dns_lookup(store, host)? }
    // …
}
// a test or `main` installs one: provide { std.r#test.FixedClock, std.r#test.NoSleep } { … }
```

```ship
// Ship: a provider is a struct with init/drop and the operations
module service interface Counter { op next(): Int; }
module struct MemoryCounter <: Counter {
  fn drop(self: t @ local, exit: Std.Provided): Unit = ();
  fn init(start: Int): t = t(value = start);
  fn next(self: t @ local): Int = { let cur = self.value; self.value := cur + 1; cur };
  type t = { value: mut Int };
}
provide c = MemoryCounter(10) <: Counter { let ids = pair_ids(); #expect ids == (10, 11) },
```

```zig
// Zig: implementations of std.Io are values: Io.Threaded, Io.Evented, io_uring, GCD, Io.failing
// main receives it through std.process.Init (no row says a function uses it)
```

```csharp
// C#/.NET: "Interfaces + dependency injection containers (library, runtime-resolved)";
// "A missing registration is a runtime error" (csharp/effects.md §3)
```

```wing
// Wing (docs/docs/02-concepts/04-tests.md): no user services; the platform is the implementation, `sim` the test double
bring cloud;
let b = new cloud.Bucket();
test "bucket starts empty" {
  assert(b.list().length == 0);
}
// `wing test example.w` runs it on the simulator; `wing test example.w -t tf-aws` runs terraform apply, the test, destroy
```

```koka
// Koka (real, book "A State Effect"): a handler is a value; state is a `var` the clauses close over;
// the handler's type shows the discharge: (action: () -> <state<a>,div|e> b) -> <div|e> (b,a)
fun pstate( init : a, action : () -> <state<a>,div|e> b ) : <div|e> (b,a)
  var st := init
  with handler
    return(x)  (x,st)
    fun get()  st
    fun set(i) st := i
  action()
```

```effekt
// Effekt (real, website "Multiple Named Handlers"): the handler is a capability passed by name,
// so two instances of one interface coexist without masking
def add {c1: Cell} {c2: Cell} {dst: Cell} = dst.set(c1.get + c2.get)
def fresh[T](init: Int) { prog: {Cell} => T }: T = {
  var contents: Int = init;
  try { prog {c} } with c: Cell {
    def get() = resume(contents)
    def set(n) = { contents = n; resume(()) }
  }
}
```

```swift
// Swift (real, SE-0311): a task-local is the nearest built-in; the requirement is not in any type,
// and the property needs a default instead of a "missing service" error
enum MyLibrary { @TaskLocal static var requestID: String? }
await MyLibrary.$requestID.withValue("1234-5678") { await asyncPrintRequestID() }
```

```haskell
-- Haskell effectful (real, Effectful.Dispatch.Dynamic, abridged): one effect, a live handler and a
-- pure one that reinterprets it into State over a Map
runFileSystemIO :: (IOE :> es, Error FsError :> es) => Eff (FileSystem : es) a -> Eff es a
runFileSystemIO = interpret $ \_ -> \case
  ReadFile path           -> adapt $ IO.readFile path
  WriteFile path contents -> adapt $ IO.writeFile path contents
runFileSystemPure :: Error FsError :> es => M.Map FilePath String -> Eff (FileSystem : es) a -> Eff es a
runFileSystemPure fs0 = reinterpret (evalState fs0) $ \_ -> \case
  ReadFile path -> gets (M.lookup path) >>= \case
    Just contents -> pure contents
    Nothing       -> throwError . FsError $ "File not found: " ++ show path
  WriteFile path contents -> modify $ M.insert path contents
```

```racket
;; Racket (sketch, racket/effects.md §6): a parameter is a reader effect with a default, bound for a
;; dynamic extent; the requirement appears in no type
(define current-region (make-parameter "us-east-1"))
(define (bucket-arn name) (format "arn:aws:s3:~a::~a" (current-region) name))
(parameterize ([current-region "eu-west-1"])
  (bucket-arn "photos"))
```

```p
// P (real, Tutorial/1_ClientServer PSrc/ClientServerModules.p, PTst/Testscript.p): a test closes the
// system and may swap a component for its abstraction
module Bank = { BankServer, Database };
module AbstractBank = { AbstractBankServer -> BankServer };
test tcAbstractServer [main=TestWithSingleClient]:
  assert BankBalanceIsAlwaysCorrect, GuaranteedWithDrawProgress in
  (union Client, AbstractBank, { TestWithSingleClient });
```

```flix
// Flix (real, book "default-handlers.md", "http-and-https.md", abridged): main may use effects unhandled
// and the compiler inserts each effect's @DefaultHandler; "middleware" handlers intercept an effect
// and perform it again for the next outer handler
def main(): Unit \ { Clock, Env, Logger } = ...      // run { … } with Clock.runWithIO with Env.runWithIO with Logger.runWithIO
run { … } with Http.withBaseUrl("https://flix.dev")
          with Http.withRetry(Retry.linear(maxRetries = 2, delay = milliseconds(100)))
          with Http.withCircuitBreaker(failureThreshold = 3, cooldown = seconds(5))
          with Http.withLogging
```

```purescript
-- PureScript Run (real, purescript-run README): a handler interprets one label and forwards the rest
runTalk :: forall r. Run (EFFECT + TALK + r) ~> Run (EFFECT + r)
runTalk = interpret (on _talk handleTalk send)
```

```
// ours (provisional)
service Clock { op now() -> Instant }
handler FixedClock(t: Instant) : Clock { now() => t }
```

| Option | Seen in | Missing implementation is | Handler state |
| --- | --- | --- | --- |
| Provide a value for a key | effect | Type error at `run*` (`R` not `never`); Alchemy Stack dies at run time if a Layer is missing | Closures, `Ref` |
| Handler function over requests | Unison | Type error (row not discharged) | Recursion with new arguments |
| `provide { … } { … }` block over layers | Blood | Compile error: "… needs a service nothing provides here: add a layer for that service to the same `provide { ... }`, or declare `needs { ... }` on the enclosing function" (Real) | `let` fields of a `Mutex`/`Atomic` set up by the layer; it may not hold the caller's `mut`/`move` value, and ends its own linear state with `defer` |
| Provider struct (`init`/`drop`/ops) | Ship | Type error (top level must handle everything) | `mut` fields |
| Vtable value | Zig | Can't happen: passed explicitly | Implementation-defined |
| DI container | C# | Run-time error | Object |
| Platform per target, chosen at synthesis | Wing | Synthesis error (`does not support inflight operation`) or code that compiles for `sim` but not for GCP | The resource's simulator backend (`sim.Resource` fields) |
| Handler value installed with `with` | Koka | Type error (row not discharged); a `main` with `exn` gets a default handler | `var` in the handler's scope, saved and restored per resumption |
| Handler as a named capability passed to use sites | Effekt | Type error where the operation is used ("Effect Flip is not allowed in this context") | `var` in the handler's region; backtracks under multi-shot |
| Untyped handler matching effect constructors | OCaml 5 | Run time: `Effect.Unhandled` at the `perform` | Closures, mutable fields |
| Task-local value bound for a scope | Swift (`@TaskLocal`), OxCaml (`Dynamic`, fiber-local) | Not an error: the default value is used | The bound value |
| Given (implicit parameter) in scope | Hylo (**Implemented**) | Type error (no given found) | The given's value |
| Template overridden by a local `implement` | ATS | Compile-time instance resolution error | n/a |
| Package body owns the state; no swap | SPARK, Move (module owns its types) | n/a | Package/module state |
| Capability as an explicit parameter | Rust (traits), Move (`&Clock`, `&Random`), Eio (`env#net`), Haskell Bluefin (with a scope variable) | Can't happen: passed explicitly | Implementation-defined (Bluefin: an `IORef`) |
| `interpret`/`reinterpret` over `Eff (e : es)` | Haskell effectful, polysemy, cleff, fused-effects (carriers) | Type error (constraint not discharged) | Reinterpreted into `State`; `IORef`s in the `ReaderT IO` libraries |
| A record of services in `ReaderT Env IO` | Haskell (pattern) | Type error (no such field), but every function sees the whole `Env` | `IORef`s inside the read-only environment |
| Interface instance over an error list | Idris 2 `Control.App` | Type error (no instance) | `new` labelled state, stored in an `IORef` |
| Parameter with a default, `parameterize` | Racket | Not an error: the default is used | A thread cell in the parameterization |
| Module binding `{ Abstract -> Real }` per test | P | Compile error in the test's module expression | Machine variables |
| `replaceable module` / abstract module import | Dafny | Build-time error | n/a; resolved at build time |
| Handler `E ~> itree F` folded by `interp` | Rocq interaction trees | Type error (signature `E` not discharged) | Recursion; laws proved up to `≈` |
| Handler fold over a free-monad tree | F* (`Alg.fst`, a library) | Type error (the `labs` index) | Arguments |
| Effect interpreter passed to the framework (`choreo::step(listener, apply_custom_effect)`) | Quint Choreo | Type error | The global context value |
| Fixed per effect; no swap | F* built-in effects, Dafny externs | n/a | n/a |
| `run … with handler`; a `@DefaultHandler` per effect inserted at `main` and `@Test` | Flix | Type error (effect left in the set); at entry points the default is used | Closures; `withInMemoryFS` keeps a map |
| Middleware handler: intercept, act, re-raise for the next outer handler | Flix stdlib (`withRetry`, `withChroot`, `withAllowList`, `withReadOnly`, `withDryRun`) | n/a: the effect stays in the type until a real handler removes it | Per `run` block; no sharing across blocks |
| `interpret (on _label handler send)` over a free monad | PureScript `Run` | Type error (label left in the row) | Recursion (`runAccumPure`) |
| A type-class instance on one application monad (`AppM`) | PureScript (mtl / capability pattern) | Type error (no instance) | The `ReaderT Env` record |
| Deep, shallow or parameterised `handle` | Links | Type error (operation present in the row) | The handler parameter, threaded through resumptions |
| A supervised child process found by registered name | Elixir | Run time: a call to an unregistered name fails | The process's recursion |
| Scoped value bound for a dynamic extent, inherited by child tasks | Julia (`ScopedValue`, `@with`) | Not an error: the default is used | The bound value |
| Function arguments filled by name (`callPackage`) | Nix | Evaluation `abort`, deliberately uncatchable | n/a |
| None | Ur/Web, Terra, CUE | n/a | n/a |

### 2.3 Resumption and continuations

| Language | Resume | Notes |
| --- | --- | --- |
| Unison | Zero, once, or many times | "The 2.0 JIT runs affine handlers natively (those that resume once, in tail position). Everything else exits to the interpreter" |
| effect | None at user level | `Effect.callback` resumes once: "extra resume calls are ignored" |
| Ship | None | "handlers are service implementations, and control effects (fibers) are built in" |
| Blood | None | A layer op runs and returns (tail-resumptive in algebraic-effect terms, Inferred high); no `resume`, `perform` or continuation value in the compiler (Verified absence). `suspends` marks ops that may pause a task (`Sleep.sleep`, `Signals.wait`); the runtime pauses, natively by blocking the thread, in the VM by parking a fiber. `quote` is check-time code only |
| Lean | Via monads | Since 4.29 the `do` elaborator is continuation-passing and user-extensible |
| C# | Compiler state machine | `await` is `bind` for `Task`; F# `task` cannot tail-call, `async` can |
| Bend 2 | Continuation monad | `IO(A)` is `@R -> @k: (A -> IO.OP<R>) -> IO.OP<R>` |
| Wing | None | No handlers; inflight code is `async` JavaScript with an `await` inserted before every call |
| Koka | Zero, once, or many; the operation's declared kind bounds what a handler may do | `fun`/`val` run in place; `ctl` builds a heap continuation while unwinding; `final ctl` never resumes and runs `finally` on the way; `raw ctl` hands out a first-class `rcontext`. A `ctl` clause's `resume` is valid only while the clause runs: "Calling a `resume` that escaped the clause when the clause is not running is a fatal error" (`hnd.kk`, 2026) |
| Effekt | Zero, once, or many, with no static one-shot/multi-shot distinction | `resume` is a block: callable in the clause, or boxed (`() => Unit at {io, r}`) and called after the `try` returned; on LLVM re-entrant resumption panics ("Continuation invoked itself") |
| OCaml 5 / OxCaml | At most once (run-time check); at-least-once unchecked | Fibers are heap stack segments; "Not resuming continuations will leak the memory allocated for the fibers"; multi-shot refused because it "would easily break linearity of resources such as sockets and file descriptors" (manual) |
| Rust | None at user level | `async` is a one-shot compiler state machine; nightly `gen` blocks; `effing-mad` does one-shot effects on nightly coroutines |
| Swift | None at user level | One-shot bridging continuations; noncopyable `Continuation` "must be resumed exactly once" (SE-0528, 6.4) |
| Hylo | Once | Subscripts yield exactly once on the same stack (**Implemented**); concurrency coroutines would be one-shot (**Specified**) |
| Vale, ATS, Move, SPARK | None | No handlers or continuations (ATS has linear lazy thunks, `$ldelay`) |
| Racket | Zero, once, or many times | Composable continuations up to the nearest prompt with a tag; `call/cc` aborts first; `dynamic-wind` re-runs its pre-thunk on every re-entry; barriers forbid re-entry into exception handlers, macro transformers and other protected regions. Chez represents continuations with segmented stacks, so capture splits a segment rather than copying the stack ([Racket memory §10](../languages/racket/memory.md#10-effects-continuations-and-async)) |
| Haskell | Library-dependent | Freer libraries (polysemy, fused-effects, Heftia) resume many times; effectful, Bluefin and cleff cannot capture "the rest of the computation"; GHC 9.6's `control0#` "copies the stack above the `prompt#` frame into the heap", so each resume copies; capture through `unsafePerformIO` or an STM transaction raises; `eff`, the library built on it, is "under construction" |
| F* | Many, in a library only | A free-monad tree's continuation is a total function, so it may be called any number of times; Pulse's resource-indexed trees (Dec 2026) are "a description of code, not an owned live resumption", so duplicating one "neither executes its actions nor duplicates the ownership needed to run them" |
| Idris 2 | Exactly once (`IO`) | `io_bind` takes the continuation at quantity 1, so `IO` cannot throw; there are no delimited continuations in the runtime |
| Rocq | Once by default, more if the handler chooses | ITree handlers are deep and resume once per operation; the continuation in `Vis` is a function, which nondeterminism and backtracking interpretations call several times |
| P | Once | `receive` parks the machine's task with its locals and resumes it when a listed event arrives; no multi-shot anywhere |
| TLA+ / Quint | n/a | "the program counter `pc` is the continuation, reified as a state variable" |
| Agda, Dafny, Cedar | None | Dafny's iterators are CLU-style coroutines compiled to classes |
| Flix | Zero, once, or many times, for every operation | Dynamic, deep; no operation kinds and no linearity check on `resume`; on the JVM an operation returns a `Suspension` and each caller copies its frame onto it, so a resumption can be called twice. Tail-resumptive and abortive handlers are not yet specialized (`docs/PROJECTS.md`, open) |
| Links | Zero, once, or many times | Deep, shallow and parameterised; on the client deep handlers compile to CPS JavaScript, shallow ones are refused ("CPS compilation of shallow handlers is currently not supported"). Server continuations are also serialized into HTTP responses (§2.11). Control-flow linearity (`=@`, `lindo`, `xlin`) restricts resumptions of linear operations, behind a flag |
| PureScript | `Run`: many (a continuation is a plain function in a `Free` node); `Aff`: none at user level | `runChoose` resumes `k true` and `k false`; stack safety is an explicit choice of interpreter |
| Ur/Web | None at user level | Client `rpc` converts the caller to CPS internally; one-shot |
| Julia | None at user level | Tasks are one-shot coroutines (`yieldto`); multi-shot continuations are not available |
| Elixir, Terra, Nix, CUE | None | Elixir's `receive` is the only suspension point; Nix's Snix evaluator suspends internally on generator frames |

Koka prices each operation by the kind its effect declares, and the declaration constrains every handler. **(real, Koka `std/core/hnd.kk` and `test/algeff/wrong/linear1.kk.out`)**

```koka
// tail-resumptive clause: resumes exactly once at the end
// (these can be executed 'in-place' without capturing a resumption)
pub fun clause-tail1<e,r,h,a,b>(op : a -> e b) : clause1<a,b,h,e,r>
  Clause1(fn(_m,ev,x){ under1(ev,op,x) })

// generic control clause
pub fun clause-control1( clause : (x:a, k: b -> e r) -> e r ) : clause1<a,b,h,e,r>
  Clause1(fn(m,_ev,x){ yield-to(m, fn(k) protect(x,clause,k) ) })
```

```
type error: operation put needs to be linear but is handled in a non-linear way (as 'ctl')
 hint : use a 'val' or 'fun' operation clause instead
```

| Koka clause | Cost (from [Koka effects §4](../languages/koka/effects.md#operation-kinds-and-what-each-costs)) |
| --- | --- |
| `val v = e` | A field load |
| `fun op(x) e` | "very similar to virtual method calls"; no allocation |
| `ctl op(x) e` | Unwinds to the handler, builds a heap continuation |
| `final ctl op(x) e` | Unwinds, runs `finally` clauses; no continuation built |
| `raw ctl op(x) e` | Like `ctl`; resuming and finalizing are the programmer's job |

A `linear effect` (every operation tail-resumptive, handlers use only linear effects) removes the monadic translation from all code that uses it. In the stdlib only `async-cancel` and `async-ioc` are declared `linear effect`.

Effekt stores a resumption and calls it after the handler returned; the box's capture set is what keeps that safe. **(real, Effekt `examples/pos/resume_after_handler.effekt`)**

```effekt
effect suspend(): Unit
def main() = region r {
  var queue: Dequeue[() => Unit at {io, r}] in r = emptyQueue()
  try {
    println("a"); do suspend(); println("b"); do suspend(); println("c")
  } with suspend {
    queue = queue.pushFront(box { resume(()) })
  }
  // … drain() pops and calls each stored resumption: prints a b c
}
```

OCaml 5 refuses the second resume at run time. **(real, OCaml manual 5.5 "Effect handlers", [OCaml 5])**

```ocaml
try perform (Xchg 0) with
| effect Xchg n, k -> continue k 21 + continue k 21
(* Exception: Stdlib.Effect.Continuation_already_resumed. *)
```

Racket calls one captured continuation three times, and shows what re-entry does to a scoped resource. **(real, Racket Guide §10.3; Reference §10.4)**

```racket
> (define saved-k #f)
> (define (save-comp!)
    (call-with-composable-continuation
     (lambda (k) (set! saved-k k) 0)))
> (+ 1 (+ 1 (+ 1 (save-comp!))))
3
> (saved-k 10)
13
> (saved-k (saved-k 0))
6
```

```racket
> (let ([v (let/ec out
             (dynamic-wind
              (lambda () (display "in "))
              (lambda ()
                (display "pre ")
                (display (call/cc out))
                #f)
              (lambda () (display "out "))))])
    (when v (v "post ")))
in pre out in post out
```

```unison
-- zero resumes: abort
toOptional! : '{g, Abort} a ->{g} Optional a
toOptional! f = handle f() with cases
  { r }                -> Some r
  { Abort.abort -> _ } -> None
```

```fsharp
// one-shot without tail calls overflows; with them, it doesn't
let rec taskLoopBad (count: int) : Task<string> =
    task { if count = 0 then return "done!" else return! taskLoopBad (count-1) }   // StackOverflowException
let rec asyncLoopGood (count: int) =
    async { if count = 0 then return "done!" else return! asyncLoopGood (count-1) }  // a real tail call
```

| Option | Cost on LLVM/JS (from inputs) | Enables |
| --- | --- | --- |
| No user continuations (Ship, effect, Blood, Rust, Swift, Hylo, Vale, ATS, Move, SPARK, Idris 2, Agda, Dafny, Cedar; Haskell effectful and Bluefin; Ur/Web, Julia, Elixir, Terra, Nix, CUE, PureScript `Effect`/`Aff`) | None beyond fibers; Blood compiles to LLVM and wasm32 with no unwinder at all ("nounwind · unwind tables 0 B"); Rust's stackless futures need no per-task stack but need `Pin` for self-reference | Services, fibers built in; Blood: pause points as a checked `suspends` colour on ops |
| One-shot, tail-resumptive fast path | Unison runs it natively; Koka `fun`/`val` run in place ("speeds up the counter benchmarks by 10×", genev §5); Effekt optimizes tail resumptions and tail aborts (v0.80.0) | Most service handlers |
| One-shot general | C#/F# compile state machines; F# `task` loses tail calls; Rust `async` state machines, sizes known statically; OCaml 5 fibers: 23 ns allocate+switch, 5 ns `perform`, 11 ns `continue`, "mean 1% overhead" on code not using effects (PLDI 2021); Effekt LLVM: O(1) capture and resume by relinking stack segments | `await`-style code |
| Multi-shot by frame copying on a VM without continuations | Flix on the JVM: every effectful call returns a `Result` (an allocation and a type test); frames are copied only when an operation is performed; "control-pure" code takes a cheaper path. No published benchmark ([Flix runtime](../languages/flix/runtime.md#effect-handlers-on-the-jvm)) | Handlers on a host with no stack capture (JVM; by analogy JS) |
| Multi-shot | Unison exits to the interpreter; Koka: a resumption is a reference-counted chain of closures, shared ones dup each frame (nqueens: "OCaml is about 5× slower than Koka"; but non-tail-resumptive `mstate` "about 5× slower than multi-core OCaml"); Effekt LLVM copies stack segments only when the resumption is shared; Racket on Chez: segmented stacks in a production runtime, with parameter reads whose cost "can depend (to a limited degree) on continuation size"; GHC `control0#` copies the captured slice on each resume | Search, backtracking ([open question 11](../design.md#open-question-11-continuations)) |
| Declared operation kinds (`fun`/`ctl`/`final ctl`/`raw ctl`, `linear effect`) | Koka: the declaration lets the compiler skip capture and the monadic translation per effect; every effect-polymorphic call still pays a `yielding()` test | Cheap services and full continuations in one language |
| Stored resumption with a capture set | Effekt: `box { resume(()) }` typed `at {io, r}`, usable only where those are in scope; Koka needs `raw ctl` and manual finalization | Schedulers, async parking |
| Serializable continuations | Unison freezes captured types ("a stored value of a type won't update"); Koka's evidence vectors are run-time values a shipped closure would need re-provided ([Koka question 5](../languages/koka/effects.md#19-questions-it-raises)); Racket's stateless servlets get them by a whole-program ANF and defunctionalization pass, and "if you change your program in a trivial way … all serialized continuations will be obsolete" ([Racket runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations)); Links ships server continuations to the browser as defunctionalized frames (IR id plus locals) in OCaml `Marshal`, with no MAC and no version, so a redeploy that renumbers IR ids breaks or redirects them ([Links tiers §4.1–4.3](../languages/links/tiers.md#41-what-a-serialised-continuation-contains)) | Durable workflows, sagas, stateless servers |
| Continuations only as a free-monad data structure (F* `Alg.fst`, Rocq ITrees, Agda research, Haskell freer libraries, PureScript `Run`) | Every program runs as a tree interpreter; F*'s user writes `let!` and `widen` by hand | Multi-shot and proofs about handlers, with no runtime support |

Batch A adds the cost evidence the table lacked. Koka shows multi-shot is cheap *if* continuations are reference-counted closure chains built while unwinding, with no stack switching, so the same Core compiles to C, Wasm and JS; the price is a flag test after every effect-polymorphic call and an allocation per non-tail-resumptive operation. Effekt's LLVM backend shows the opposite representation (segmented stacks with stable prompts, copy on share). OCaml 5 shows the one-shot end: nanosecond fiber switches and no multi-shot at all. Changed with Koka and Effekt: the earlier wording "Multi-shot: Unison exits to the interpreter" was the only multi-shot cost data point; two compiled implementations now exist, both with GC-free (reference-counted) native backends. All numbers are the authors' own micro-benchmarks ([Koka §14](../languages/koka/effects.md#14-performance-evidence), [Effekt §19](../languages/effekt/effects.md#19-performance-evidence), [OxCaml](../languages/oxcaml/effects.md#how-fibers-work-pldi-2021)).

Changed with Racket and Haskell: multi-shot delimited control is not only a research-compiler feature. Racket runs it in production, with exceptions, parameters, generators and the REPL defined on top, and its page names the three prices: every resource protocol must decide what re-entry means (`dynamic-wind` above), capture cost depends on stack depth, and serializing a continuation needs a whole-program transformation ([Racket §4.3](../languages/racket/effects.md#43-what-this-means-for-multi-shot-handlers)). Haskell shows the other half: GHC added the primitive (`prompt#`/`control0#`) in 9.6, and four years later "no safe API to access this functionality is provided anywhere in base"; effectful's README says `eff`'s development "has stalled due to a few subtle issues related to its use of delimited continuations underneath". The Haskell page's summary: "the primitive is easy; a safe library API over an exception- and STM-laden runtime is the hard part" ([Haskell §6.8](../languages/haskell/effects.md#68-eff-and-ghcs-delimited-continuation-primops)).

Batch C adds two hosts with no native continuations. Flix compiles multi-shot handlers to the JVM by capture-by-unwinding: a function that may perform a control effect becomes a class whose locals are fields plus a `pc`, and performing an operation copies frames onto a list a handler later replays; the page found no benchmark and notes the common one-shot cases are still compiled the general way ([Flix §14](../languages/flix/effects.md#14-how-handlers-run-on-the-jvm)). Links compiles deep handlers to CPS JavaScript (FSCD 2017, JFP 2020) but not shallow ones, and its last `master` commit fixed "CPS compilation is broken for inlined handled computations" (#1097). PureScript's `Run` shows the library end: multi-shot with no compiler support, at an allocation per operation and opt-in stack safety ([PureScript §4.2](../languages/purescript/effects.md#42-costs)).

### 2.4 Static vs dynamic dispatch

```
// Blood home page (Claimed)
tests       MemFs (ram), FixedClock (1700)     "in-memory handlers · static dispatch · 0 temp dirs"
production  SystemFs (disk), SystemClock (os)  "direct OS calls · monomorphized · 0 vtable dispatch"
```

```text
// Blood (Real, 0.0.4 diagnostics and std.meta.ClosureSpelling doc): the rules static dispatch implies
a trailing block is expanded into its caller
a block that uses failures, regions, or ambient services is passed to a function whose body cannot be expanded here
`|T| -> U` carries no `needs` clause
`fn` values capture no environment or ambient services
two providers supply one service: keep the nearest single `provide` for it, or make the wiring explicit with `provide { S = L }`
```

Blood's dispatch is **Inferred (medium)** to be resolved at compile time: each `provide` is resolved and every function that `needs` a service is specialised for the layer that reaches it, like Koka's evidence passing with known handlers. The closure rules follow: a closure literal can use the caller's services only because it is inlined where they are known, and a first-class `fn` value can carry none ([Blood effects](../languages/blood/effects.md#how-dispatch-works)). Std even turns a callback into a service for that reason: `std.sim.CutSweepTarget` exists because "a closure cannot carry `needs { Fs }` into a non-inline helper, so the body arrives as a service".

```ts
// effect: dynamic, string-keyed
export interface Context<in Services> { readonly mapUnsafe: ReadonlyMap<string, any> }
// "two service keys with the same identifier refer to the same instance"
```

```unison
-- Unison: the same Cloud program under two outermost handlers
deploy = Cloud.main do                        -- Cloud.main.local / .local.serve to run locally
  h = deployHttp Environment.default() helloWorld
  ServiceName.assign (ServiceName.named "hello-world") h
```

```js
// Wing (generated preflight, hello.test.w snapshot): every `new` of an SDK type asks the platforms, last first
const bucket = globalThis.$ClassFactory.new("@winglang/sdk.cloud.Bucket", cloud.Bucket, this, "Bucket");
```

Koka gets static handler lookup without monomorphizing: evidence is kept sorted by label, so "if the effect type is fully known at compile time, we can statically determine the index for a particular effect in the runtime evidence vector" (genev §2.5); open rows look the handler up by tag at run time. **(real, genev §2.11, the authors' simplified C)**

```c
int expr( unit_t u, context_t* ctx) {
  int x = perform_ask( ctx→w[0], unit, ctx );
  if (ctx→is_yielding) { yield_extend(&join2,ctx); return 0; }
  int y = perform_ask( ctx→w[0], unit, ctx );
  if (ctx→is_yielding) { yield_extend(alloc_closure_join1(x,ctx),ctx); return 0; }
  return (x+y); }
```

Effekt removes lookup altogether: every handler is translated to a capability argument, and the operation is a method call on whatever capability was in scope where the code was written. **(real, Effekt docs "Lift Inference", generated Core)**

```effekt
def main2916() =
  try { (){Exc1$capability4096} =>
    def abort2920() = Exc1$capability4096.Exc1()   // bound lexically, not found on the stack
    try { (){Exc2$capability4099} => abort2920() } with Exc22915 { … }
  } with Exc12914 { … }
```

That is also a different semantics, **lexical** handler binding, which the document had no row for. **(real, table abridged from [Effekt §5](../languages/effekt/effects.md#5-lexical-versus-dynamic-handler-binding))**

| | Dynamic binding (Koka, OCaml 5, Unison; Racket prompts; Haskell mtl, freer libraries and effectful; Flix, Links, PureScript `Run`) | Lexical binding (Effekt; Scala 3 capabilities; Haskell Bluefin) |
| --- | --- | --- |
| Which handler runs | Nearest on the stack at run time | The one in scope at definition |
| Higher-order function with an internal handler | May capture the argument's operations unless `mask`ed | Cannot capture them |
| Run-time lookup | Search the stack or index an evidence vector | None: the capability is an argument |
| Two handlers of one effect | Rows with duplicate labels (`<exn,exn>`) | Two capabilities, two names |
| Cost of the guarantee | Row variables, duplicate labels, masking | Second-class functions, boxes, capture sets |

Batch B adds two data points to the table. Bluefin is lexical binding in a mainstream ecosystem: the handler passes a capability value, and an `ST`-style scope variable makes escaping it a type error ("because type variable ‘e’ would escape its scope"), so "two states of the same type are just two variables" ([Haskell §6.6](../languages/haskell/effects.md#66-bluefin-real-bluefin-module-docs)). Racket's prompts are dynamic, but `make-continuation-prompt-tag` creates a tag `equal?` to nothing else, "so independent libraries never catch each other's control effects", the role an effect label plays ([Racket §2](../languages/racket/effects.md#2-prompts-and-aborts)).

Koka's answer to accidental handling is `mask<l>` and duplicate labels in the row. **(real, Koka book "Masking Effects")**

```koka
fun mask-print( action : () -> e int ) : e int
  with ctl raise(msg) 42
  val x = mask<raise>(action)        // action's raise skips this handler
  if x.is-odd then raise("wrong")    // internal exception
  x
```

Koka's named handlers (`named effect file`, instances of type `ev<h>`) and Effekt's named capabilities converge on the same thing for services: an instance chosen by value, not by type. An unscoped Koka instance can escape and then fails at run time; `scoped` effects close the hole with a rank-2 type, like `runST` ([Koka §8](../languages/koka/effects.md#8-named-and-scoped-handlers-handler-instances)).

```
// ours (provisional, design.md §7.4)
main  = run(app) with static { S3Live }   // zero-cost
check = run(app) with { S3Model }          // interpreted by search and prover
```

| Option | Seen in | For | Against |
| --- | --- | --- | --- |
| Always static (monomorphize) | Blood (Inferred, medium; vendor Claimed) | Zero-cost production; layers are plain code | How a program picks a layer from run-time data (a flag) is Unknown; tests need their own specialisations; closures stored as values can't use services; no row variables over `needs` |
| Always dynamic | effect, Zig vtables, C# DI | One compiled program, swap anything | Indirection; string identity (effect) |
| Static by type class | Lean, C# static abstract members | Resolved per instantiation | "Only for types, not for effects" (C#) |
| Both, chosen at `run` | design.md §7.4 (leaning) | Prod speed + verifier search | Two compilations to keep equivalent |
| JIT with fallback | Unison | Fast common case, nothing rejected | Needs an interpreter at run time |
| Chosen per build by the target platform | Wing (`sim`, `tf-aws`, `tf-gcp`, user platforms) | Same program local and in the cloud; one implementation per bundle | A second implementation of every resource; per-cloud gaps; swapping means synthesizing for another target |
| Evidence vector, constant offset when the row is closed | Koka | Static lookup with no second compilation; one compiled program still swaps handlers | Open rows (every effect-polymorphic function) pay a run-time index and a `yielding` test after each call; join-point code growth |
| Capability passing (lexical) | Effekt; Scala 3 | No lookup at all; static when the handler is known (inlined away), dynamic otherwise, with one meaning ([Effekt question 4](../languages/effekt/effects.md#24-questions-it-raises)) | Second-class functions; boxes and capture sets for anything first-class |
| Nearest handler on the fiber stack | OCaml 5 | Simple; nanosecond `perform` | Untyped: an unhandled effect is a run-time exception |
| Monomorphized state machines, library executor | Rust | Zero-cost futures | No handlers to swap; libraries tie to one executor (tokio) |
| Handler fused into code by type-class specialisation | Haskell mtl, fused-effects | Fast when GHC specialises | Performance "depends critically on GHC optimization"; *n²* instances (mtl) |
| Environment array indexed by a type-level list, static or dynamic dispatch chosen per effect | Haskell effectful (`DispatchOf`) | Predictable cost; `bracket` and concurrency behave like `IO` | No continuation capture |
| One meaning per effect, fixed by its representation | F*, Dafny | Each action has one spec; extraction needs no continuation runtime | Swapping an interpretation means a free-monad tree and an interpreter at run time ([F* §8](../languages/fstar/effects.md#8-monads-versus-handlers)) |
| Nearest prompt with a fresh tag | Racket | Library-defined control with no type machinery | No static check that a prompt exists; parameters and handlers found by walking continuation marks |
| Effect-aware monomorphization: a function asks whether its argument is pure (`purityOf`) and each specialization keeps one branch | Flix (`@ParallelWhenPure`, `@LazyWhenPure`) | Parallel or lazy implementations chosen by effect at zero run-time cost; 0–5% code growth on real programs (ECOOP 2023) | Whole-program compilation; reflects only pure vs impure, because finer effects would need alias information to reorder |
| Inferred effect bits used to constant-fold and delete calls; unchecked user overrides (`@assume_effects`) | Julia | No annotations | Bits are flow-insensitive, absent from signatures, invalidated by later method definitions; a wrong assertion is undefined behaviour |

Changed with Koka and Effekt: the "Both, chosen at `run`" row assumed two compilations kept equivalent. Koka's evidence passing and Effekt's capability passing each give static lookup where the handler is known and dynamic lookup elsewhere *from one compilation with one semantics*; neither needs a second build for the verifier (analysis: whether the verifier can then read the same code as a model with a swapped handler is a separate question, and Effekt's inlining of known handlers would have to be undone for it).

Flix adds a use of the effect type at specialization time that no earlier language had: a library function inspects its argument's effect and picks an implementation, and the compiler resolves the `match` per instantiation, so no run-time check remains. **(real, Flix book "purity-reflection.md", abridged)**

```flix
@ParallelWhenPure
pub def count(f: a -> Bool \ ef, s: Set[a]): Int32 \ ef =
    match purityOf(f) {
        case Purity.Pure(g) => … RedBlackTree.parCount(h, t) …     // parallel when f is pure
        case Purity.Impure(g) => foldLeft((b, k) -> if (g(k)) b + 1 else b, 0, s)
    }
```

(analysis) This is the same move as choosing a static or dynamic handler at `run`, applied to evaluation strategy: the effect type, not a flag, decides how code is compiled. Julia does the opposite with the same information: its compiler infers effect bits and uses them to fold and delete calls, but no user code can depend on them ([Julia §5](../languages/julia/effects.md#5-the-compilers-effect-analysis)).

### 2.5 Typed errors

```ts
// effect: catchTag removes the member from E
class NetworkError extends Data.TaggedError("NetworkError")<{ readonly status: number }> {}
declare const request: Effect.Effect<string, NetworkError | ValidationError>
const recovered = request.pipe(                              // Effect<string, ValidationError>
  Effect.catchTag("NetworkError", (e) => Effect.succeed(`cached after ${e.status}`)),
)
```

```ship
// Ship: success and error arms in one match
fn describe_range(lo: Int, hi: Int): String =
  match dynamic_range(lo, hi) {
    | r -> f"${r.low}..${r.high}"
    | error :bad_port(p) -> f"bad port ${p}"
    | error :inverted(a, b) -> f"inverted ${a}>${b}"
  };
```

```blood
// Blood (Real, std/sys/host.blood; anomalyco/thorn src/scheduler.blood): try/catch as an
// expression, ? to propagate, `try e` to get a Result, ?? for "any failure or .None"
try {
    std.Option.Some { value: provide { std.os.Libc } { std.os.env(name)? } }
} catch {
    std.NotFound {} => std.Option.None,
}
let got: std.Option<std.sys.Stat> = (try std.sys.Fs.stat_fd(fd0)).ok();
Events.emit(std.json.decode<Progress>(line) ?? fail problem("invalid worker event"))
```

```text
// Blood (Real, diagnostics): a dropped failure is a compile error
catch-all arm drops the failure: it neither fails again, reports it, nor returns an error value
this `catch` arm names a failure the body cannot raise: delete the arm, or make the body raise it
```

```zig
// Zig: inferred set, exhaustive handling
fn parse(s: []const u8) !u32 { ... }               // inferred: error{ Empty, BadDigit, Overflow }
_ = parse("12") catch |err| switch (err) {
    error.Empty, error.BadDigit => 0,
    error.Overflow => std.math.maxInt(u32),        // omitting a case is a compile error
};
```

```lean
-- Lean: instantiate the error at Empty to prove a call cannot fail
match f (ε := Empty) n with
| .error e => Empty.elim e
| .ok v => v
```

```scala
// Scala 3: try provides the capability; escaping it is rejected
try xs.map(f).sum catch case ex: LimitExceeded => -1
def escaped(xs: Double*): (() => Double) throws LimitExceeded =
  try () => xs.map(f).sum catch case _: LimitExceeded => () => -1   // rejected under captureChecking
```

```rattle
// Rattle: Result in the value, failure in the IO contract
fn write_all(mut bytes: &[u8]) -> Result<(), Errno>
    ensures io { elim result [ Ok _ ↦ specs.Behind io.new [] | Err _ ↦ specs.HasFailed io.new ] }
```

```fsharp
// F#: one error type per function; combining two needs a manual union
let validateRequest reqResult = reqResult |> Result.bind validateName |> Result.bind validateEmail
```

```wing
// Wing (tests/valid/try_catch.test.w, abridged): the payload is a string; catch binds the message
try {
  throw "hello";
} catch e {
  assert(e == "hello");      // e: str; a NoSuchKey and an AccessDenied differ only by text
}
```

```swift
// Swift (real, SE-0413): exactly one thrown type; the proposal rejects unions because they would bring
// "nearly all of the complexity of sum types, but without the generality"
func callCatBadly() throws(CatError) -> Cat {
  throw SimpleError(message: "sleeping")  // error: SimpleError cannot be converted to CatError
}
```

```ada
-- SPARK (real, ug__exceptions): each propagated exception carries its own postcondition, proved
procedure Incr_All (A : in out Nat_Array) with
  Post => (for all I in A'Range => A'Old (I) /= Natural'Last and then A (I) = A'Old (I) + 1),
  Exceptional_Cases =>
    (Overflow => Index in A'Old'Range and then A'Old (Index) = Natural'Last);
-- info: exceptional case proved / info: only expected exception raised
```

```move
// Move (real, Aptos Move Book): aborts_if is a biconditional by default, so error behaviour is exact
spec increment {
  pragma aborts_if_is_partial = false; // This is the default
  aborts_if !exists<Counter>(a);
  aborts_if global<Counter>(a).value == 255;
}
```

```ats
// ATS (real, libats/libc/SATS/stdio.sats): the error result hands the resource proof back
fun fclose1 {l:addr}{m:fm}
  (filp: !FILEptr(l, m) >> ptr(l)) :<!wrt>
  [i:int | i <= 0] (option_v (FILE_v (l, m), i < 0) | int i) = "mac#%"
// if fclose fails (i < 0), the caller still owns the open file
```

```idris
-- Idris 2 (real, docs "Exceptions and State"): the error list is ordered; membership is a proof
-- found by search; only `handle` removes an element
data HasErr : Error -> List Error -> Type where
     Here : HasErr e (e :: es)
     There : HasErr e es -> HasErr e (e' :: es)
throw : HasErr err es => err -> App es a
handle : App (err :: e) a -> (onok : a -> App e b) -> (onerr : err -> App e b) -> App e b
```

```dafny
// Dafny (real, Reference Manual §8.6.4): `j, k :- Callee(i);` desugars to an early return through
// the caller's first out-parameter, which must be the same failure-compatible type
var tmp;
tmp, k := Callee(i);
if tmp.IsFailure() {
  rr := tmp.PropagateFailure();
  return;
}
j := tmp.Extract();
```

```pulse
// F* Pulse (real, doc/ref/pulse_exceptions.md): the exceptional postcondition is an ownership
// protocol per payload; "A reachable unhandled raise is a verification failure"
fn f (arg:t)
  requires p
  returns x:a
  ensures q x
  raises (fun (e:exn_ty) -> r e)
{ body }
```

```cedar
// Cedar (sketch, cedar/effects.md §2): an error skips the policy, so a forbid stops forbidding
forbid (principal, action, resource)
when { resource.sensitivity > 3 };   // if `sensitivity` is missing or a String, this errors and is skipped
```

```flix
// Flix (real, book "effects-and-handlers.md"): an operation returning Void cannot resume, so the
// effect is an exception tracked in the set; handling it removes it
eff DivByZero {
    def divByZero(): Void
}
def divide(x: Int32, y: Int32): Int32 \ DivByZero =
    if (y == 0) { DivByZero.divByZero() } else { x / y }
```

```
# Nix (real, builtins.tryEval doc): errors are catchable only as a boolean
"tryEval intentionally does not return the error message, because that risks bringing
 non-determinism into the evaluation result"
```

```cue
// CUE (real, try proposal 4019): errors are values (bottom); only references marked ? may be absent
x: try { foo?[a?.b]? } else { "fallback" }
```

| Option | Seen in | Set or single? | Inferred? | Identity of an error | Exhaustiveness |
| --- | --- | --- | --- | --- | --- |
| Union of tagged classes | effect | Set | Yes | `_tag` string; duplicates "indistinguishable… neither the compiler nor the runtime warns" | `catchTags` |
| Polymorphic tags | Ship | Set (open/closed rows) | Yes | Tag | Top level, `comptime`, `drop`, tests must handle all |
| `fails { E1, E2, … }` | Blood | Set of types (`fails { BadTitle, Busy, Taken, std.NotFound, … }`) | Only for derived functions; `fails E` passes a callback's failures through | Type | `catch` arms by type; a catch-all that drops the failure, or an arm the body can't raise, is an error |
| Error union `E!T` | Zig | Set | Yes, but "no recursion, no plain function pointers" | Global enum namespace | Compile error |
| `ExceptT` / `MonadExcept` | Lean | Single `ε` | Via classes | Type | `match` |
| `CanThrow[E]` | Scala 3 | Per capability | Yes | Exception class | n/a |
| Ability (`Abort`, `Throw e`, `Exception`) | Unison | One per ability; same ability twice not allowed | Yes | `Failure` carries a `typeLink` | Handler cases |
| Unchecked exceptions | C#, Python | n/a | n/a | Class | None |
| String exceptions; `try*` methods returning `T?` | Wing | Single (`str`) | n/a | Message text | None |
| `exn` effect with one `exception` type; typed errors as user effects | Koka | `exn` single; user effects (`raise`) any number | Yes (rows) | `exception-info` constructor (open type); a user effect label | Handler clauses; a partial `match` adds `exn` |
| `Exception[E]` interface per error type | Effekt | One effect per `E`; several in one set | Yes | Type argument | Handler per `E`; `finalize` intercepts one `E` only |
| Typed throws `throws(E)`, `Never` = none | Swift | **Single**; several sources become `any Error` | Not for closures (flag `FullTypedThrows`) | Type | `catch` patterns; generic `E` subsumes `rethrows` |
| `Result<T, E>` + `?` (via `Try`/`FromResidual`, unstable) | Rust | Single `E` per function; enums or `Box<dyn Error>` (thiserror, anyhow) | No | Type | `match`; `Result<T, !>` is infallible since 1.100 |
| Untyped extensible `exn`; `Result` by convention | OCaml 5 / OxCaml | n/a | n/a | Constructor | None |
| `Result`/`Opt` values, no `?` | Vale | Single | No | Type | Explicit unwrap (`expect`) |
| One linear `exn` sum; `_exn`/`_opt`/proof-returning API pairs | ATS | n/a | n/a | Constructor; the handler must free the value (`~`) | None |
| `Exceptional_Cases` with a postcondition per exception; `Exit_Cases` partitions inputs by exit kind | SPARK | Set (per procedure) | Default `(others => False)`: an unannotated procedure propagates nothing | Exception name | Proof: "only expected exception raised" |
| `abort code`, uncatchable, rolled back; `aborts_if` exact in specs | Move | Set of codes (`aborts_with`) | Spec inference (2026) | `u64` code (Aptos 2.4: a message; Sui: "clever errors" packing line and constant) | Prover: an unlisted abort fails verification unless `aborts_if_is_partial` |
| Ordered error list `App es` plus a `Path` (may throw or not) | Idris 2 `Control.App` | Set (as a list, order matters for proofs) | Membership by search | Type | `handle` per type; `NoThrow` paths admit linear continuations |
| `ExceptT e` / `Error e` effect beside untyped `SomeException` | Haskell | Single `e` per effect; several `Error` effects in one list | Constraints | Type; exceptions by class in an open hierarchy | `catch` by type; exceptions none |
| Failure-compatible type (`IsFailure`/`PropagateFailure`/`Extract`) and `:-`, with `:- expect` / `:- assert` / `:- assume` | Dafny | Single; "one such failure-compatible type should be used for an entire program" | No | Type | `match`; no error unions |
| `raises` with an ownership protocol per payload; `defer` checked to `emp` | F* Pulse (Dec 2026, extraction refused) | Per function | No; "no effect polymorphism over raising" | Payload type | Verification: a reachable unhandled raise fails |
| Any value `raise`d; `with-handlers` by predicate; `exn` structs carry continuation marks | Racket | n/a | n/a | Predicate | None |
| Six fixed run-time errors; an erroring policy is skipped | Cedar | Fixed set | n/a | Error kind | Validation leaves three possible; `neverErrors?` analysis |
| Values only (`option`, `sum`, `Either`, `Dec`) | Rocq, Agda | n/a | n/a | Type | `match` |
| `assert`, unhandled event, deadlock end the run; protocol errors as enum data | P | n/a | n/a | n/a | Checker |
| None: a disabled action or a violated property | TLA+ / Quint | n/a | n/a | n/a | Model checker |
| `Result`/`Validation` values for recoverable errors (`forA` gathers all errors); an `eff` with a `Void` operation where the error belongs in the effect set | Flix | Set (effects) or single (`Result[e, t]`) | Yes | Type; effect name | Handler; `match` |
| Failure as a user operation (`Fail`) handled like any other; session exceptions cancel the discarded continuation's channels | Links | Per row label | Yes (rows) | Operation label | Handler clauses |
| `Either`/`ExceptT`; `Variant`-typed open error rows (`ExceptV`, `Run (EXCEPT e + r)`); untyped JS `Error` in `Effect`/`Aff` | PureScript | Set (as a row) in the libraries; single `Error` in the platform | Yes (rows) | Row label | Handler per label; `try` for native errors |
| `{:ok, v}`/`{:error, r}` tuples by convention, `fun!` variants raise | Elixir | n/a | The gradual type checker infers tuple shapes | Atom | `with … else`, `case` |
| Abort-only: `error` aborts the transaction, `tryDml`/`tryRpc` return `option` | Ur/Web | n/a | n/a | A string or nothing | None |
| Untyped exceptions; `nothing` returns (`tryparse`, `findfirst`) | Julia | n/a | n/a | Exception type | None |
| Return codes and tuples; Lua errors raised by generators | Terra | n/a | n/a | n/a | None |
| `throw`/`assert` catchable only as a boolean (`tryEval`); `abort` and builtin type errors not catchable | Nix | n/a | n/a | String message, hidden from `tryEval` | None |
| Bottom with a message (`error(msg)`), incomplete vs permanent; `*expr \| fallback` hides errors, `try` with `?` markers names the tolerated ones | CUE | n/a | n/a | Position + message | Disjunction |

Two Batch A languages move error precision out of the type and into the verifier: SPARK proves a postcondition per exception and Move proves the exact condition under which each code is raised. Both are stronger than a set of error tags (they say *when*, not just *which*), and both are invisible to an untyped caller. Swift is the counterpoint on unions: it chose one thrown type explicitly to avoid sum-type complexity, which a language with first-class unions (effect's `E`) does not face ([Swift question](../languages/swift/assessment.md#questions-it-raises)).

Batch B adds a single-error design that states its own cost, and two reasons to type error paths that have nothing to do with which error occurred. Dafny's manual states the cost of a single failure-compatible type: "it is inconvenient to mix types such as `Outcome` and `Status` above within the same program", so libraries should share one ([Dafny §2](../languages/dafny/effects.md#2-errors-failure-compatible-types-and-the-elephant-operator)). Idris 2's `Path` exists because of linearity, not errors: a linear resource must be used exactly once, so a throw between its creation and its use would skip the use; "Linearity and exceptions do not mix well" ([Idris 2 §3](../languages/idris2/effects.md#why-path-exists-linearity-and-exceptions-do-not-mix)). Pulse reaches the same conclusion from the other side: every exit, "including ordinary `return`, `break`, and `continue`", must transfer exactly the declared ownership, so error paths cannot abandon resources ([F* §6](../languages/fstar/effects.md#exceptions)). Cedar is the one language whose errors change a decision: skip-on-error was chosen over deny-on-error for availability ("An application that was working fine with 100 policies might suddenly start denying *all* requests if the 101st policy has an error"), and its page asks whether generated, validated policies change that trade-off ([Cedar effects §2](../languages/cedar/effects.md#2-errors-and-the-skip-on-error-rule)).

Batch C adds two reasons to keep error *contents* out of reach, both from pure evaluation. Nix's `tryEval` hides the message because which error surfaces first depends on evaluation order, so a visible message would make order observable ([Nix §3](../languages/nix/effects.md#3-errors)); CUE treats every error as bottom, a value that unification and disjunction handle like any other, and its `try` proposal makes the tolerated failures explicit instead of hiding all of them behind a default ([CUE §2](../languages/cue/effects.md#2-errors-are-values)). Links adds an error semantics for linear protocols: a `raise` discards its continuation, so every channel the continuation held is cancelled and a blocked peer raises in turn (Fowler et al., POPL 2019; [Links §5](../languages/links/effects.md#exceptions-over-session-channels)). Flix applies the Midori split as a written principle ("Bugs are Not Recoverable"): recoverable errors are values or effects, bugs abort, and "if a process fails, Flix aborts the entire program".

### 2.6 Defects: failures outside the type

```ts
// effect: die is invisible to callers
const divide = (a: number, b: number) =>
  b === 0 ? Effect.die(new Error("Cannot divide by zero")) : Effect.succeed(a / b)
// Effect<number, never, never>
export type Reason<E> = Fail<E> | Die | Interrupt   // a flat Cause lists them all
```

```unison
-- Unison: bug aborts and is not caught by catch, only by IO.catchAll
catch do divExn 1 0      -- Left (Failure (typeLink Generic) "div by zero" (Any 0))
```

```ship
// Ship: "`divide(1, 0)` raises :division_by_zero, which nothing handles" is a compile error at top level
```

```rattle
// Rattle: panics are a mark, proved
#[never_panics]
fn main() -> u8 ...
```

Wing has no typed/defect split: every failure is an exception, and the phase decides where it lands: "An uncaught exception in preflight causes a compilation error, while an uncaught exception in inflight causes a runtime error" ([Wing effects §1](../languages/wing/effects.md#1-errors)).

| Option | Seen in |
| --- | --- |
| Typed failure + untyped defect, both in a `Cause` | effect |
| Defect only via `bug`, caught only by `IO.catchAll` | Unison |
| Everything must be handled at roots (no defects) | Ship |
| Panic freedom as a proved contract | Rattle |
| Typed failures as ordinary returns; a trap (bounds, overflow, unproved `requires`) ends the process with exit 101, runs no `defer`, and poisons any held mutex; checks the prover discharges never trap | Blood ([effects](../languages/blood/effects.md#typed-failure-fails-fail-trycatch--real), [memory §9](../languages/blood/memory.md#9-resources-that-are-not-memory)) |
| Arithmetic total by convention (`x / 0 = 0`) | Lean ([runtime](../languages/lean4/runtime.md)) |
| Exceptions only; uncaught in the deploy stage fails compilation | Wing |
| `panic!` untracked; unwinds running destructors (stoppable by `catch_unwind`) or, with `panic = "abort"`, ends the process with none | Rust ([effects](../languages/rust/effects.md#panic-unwinding-or-aborting)) |
| Traps (`fatalError`, failed `precondition`, overflow, force unwrap) cannot be caught | Swift, Hylo ("trapping … is one way to achieve safety") |
| `panic` prints and calls `exit`; no destroyers run | Vale, Effekt LLVM (`panic` on JS throws) |
| Abort rolls back the whole transaction, so nothing needs cleaning up | Move |
| Run-time-check failures must be proved impossible (silver level), then checks are compiled out (`-gnatp`) | SPARK ([levels](../languages/spark/levels.md#silver-absence-of-run-time-errors)) |
| An unhandled effect is a run-time exception at the `perform` | OCaml 5 (`Effect.Unhandled`) |
| `exn` effect for everything, including a partial `match` (`ExnPattern`); `div` for possible non-termination | Koka |
| Three untyped kinds: imprecise exceptions from pure code (any expression may be bottom), synchronous `throwIO`, asynchronous `throwTo`; all in the open `SomeException` hierarchy, none in function types | Haskell ([effects §7](../languages/haskell/effects.md#7-exceptions)) |
| Exceptions defined on prompts and aborts; handlers run under a continuation barrier; breaks are asynchronous `exn:break` | Racket |
| `expect` halts with a message and is `assume` to the verifier; a postcondition holds only *if* the method returns; stack overflow, out-of-memory and extern throws are not modelled | Dafny |
| `idris_crash` (`%unsafe`, `partial`) aborts; partial definitions are allowed but do not reduce in types | Idris 2 |
| None: Gallina and safe Agda are total; Agda's `TERMINATING`/`NON_TERMINATING` pragmas are excluded by `--safe` | Rocq, Agda |
| A reachable unhandled `raise` is a verification failure; `Ex` code "IS ONLY CHECKED FOR PARTIAL CORRECTNESS" | F* (Pulse; `ulib`) |
| An erroring policy is skipped and reported (`erroringPolicies`); the application may turn that into a deny | Cedar |
| `assert` false, an unhandled event or a deadlock ends the schedule as a bug | P |
| "Let it crash": the process dies, its heap is freed, linked processes are signalled, a supervisor restarts it from `init`; `:kill` runs no cleanup | Elixir ([effects §4](../languages/elixir/effects.md#4-supervision-trees-lifecycle-as-structure)) |
| `error` aborts the whole transaction, so SQL writes, cookies, output and queued messages roll back together; serialization failures restart it invisibly | Ur/Web ([effects §2](../languages/urweb/effects.md#2-server-transactions-are-database-transactions)) |
| `bug!`/`unreachable!` abort; a failing process aborts the whole program; division by zero returns zero | Flix |
| `@inbounds` turns an out-of-range index into undefined behaviour; a wrong `@assume_effects` is undefined behaviour | Julia |
| `abort` and builtin type errors cannot be caught, so a wiring mistake (`callPackage`) cannot be skipped | Nix |
| `C.abort()`; `std.t`'s `assert` macro prints the source location captured at generation time | Terra |

### 2.7 Dependency injection: Layers and their composition

```ts
// effect: Layer<ROut, E, RIn> builds ROut from RIn; requirements stay out of methods
const LoggerLive = Layer.effect(Logger, Effect.gen(function* () {   // Layer<Logger, never, Config>
  const config = yield* Config
  return { log: (m: string) => Effect.log(`[${config.level}] ${m}`) }
}))
const MainLive = DatabaseLive.pipe(Layer.provide(AppConfigLive), Layer.provide(ConfigLive))
Effect.runPromise(app.pipe(Effect.provide(MainLive)))       // R becomes never

// memoization is by reference
Layer.merge(Layer.provide(BLive, ALive), Layer.provide(CLive, ALive))     // ALive built once
const makeDb = () => Layer.effect(Db, connect)
Layer.merge(Layer.provide(A, makeDb()), Layer.provide(B, makeDb()))      // two connections (sketch)
```

```ts
// effect: "service operations should have the Requirements parameter set to never"
readonly query: (sql: string) => Effect.Effect<unknown, never, Config | Logger>   // ❌ leaks
```

```blood
// Blood (Real, std/sys/host.blood, abridged; anomalyco/thorn src/native.blood):
// layers compose into bundles; a program's root provides the machine
pub layer std.sys.Host = { std.sys.SystemFs, std.sys.SystemClock, std.sys.SystemTime, std.sys.SystemSleep, std.sys.SystemNet, std.sys.SystemEnv, std.sys.SystemStdio, … }
pub layer Runtime = { thorn.Native, std.mem.Arena }
pub layer Native = { std.sys.Host, thorn.Sys, casket.Native, casket.CopySys, casket.DarwinSys, std.sys.ProcSys }
```

```blood
// Blood (Real, anomalyco/thorn cli/package.blood, abridged; toolchain pkg/tls/package.blood):
// the manifest grants capabilities per dependency; a transitive dependency gets none
deps: [Dep { name: "thorn", allow_ffi: true, caps: [.Fs, .Env, .Stdio, .Clock, .Time, .Random, .Net, .Process, .Tty, .Zone, .Sleep] }]
caps: [.Fs, .Env, .Stdio, .Clock, .Time, .Random, .Net, .Process, .Tty, .Zone, .Sleep]
ffi: .Some { value: Ffi { symbols: ["thorn_*"] } }

caps: []
test_caps: [.Fs, .Net, .Process, .Env, .Stdio, .Tty, .Clock, .Time, .Zone, .Sleep, .Random, .Scheduler]
```

```text
// Blood (Real, diagnostics)
transitive deps require caps: [] and allow_ffi: false
`.Unsafe` is reserved for `std` and the compiler and cannot be granted in `package.blood`; wire a safe layer instead
```

```lean
-- Lean: dependencies as ReaderT; order of transformers changes meaning
-- ExceptT String (StateM Nat)  keeps state after a throw
-- StateT Nat (Except String)   rolls it back
```

```
// ours (provisional, design.md §7.3)
layer S3Live : S3 needs { AwsCredentials, Http }
main = run(app) with { S3Live, HttpLive, CredsFromRole }   // a missing handler is a type error
```

Wing has no services or Layers. The nearest thing is a preflight class with an inflight face: its preflight fields hold resources, its inflight methods see their runtime clients, and `inflight new()` runs once per client ([Wing phases §5](../languages/wing/phases.md#5-preflight-classes-with-inflight-members)).

None of the Batch A languages has a Layer (a value that builds a service from other services, memoized). What they have are the pieces. Effekt's capabilities are "a service passed by the context", and its page asks whether a Layer is a handler instance whose construction is a block needing other capabilities ([Effekt question 1](../languages/effekt/effects.md#24-questions-it-raises)). Hylo's givens are lexically scoped, statically resolved injection with no row. **(real, Hylo `State-of-Generics.md`; Implemented)**

```hylo
given let global_logger = Logger(terminator: ", ")
fun log<where let logger: Logger>(item: String) { logger.log(item) }
fun f2() {
  given let local_logger = Logger(terminator: "!\n")
  f1("World")
}
```

SPARK's abstract state is the nearest thing to a service *interface* with a hidden implementation: clients write contracts against a name, the package body refines it to variables, and GNATprove checks the two levels agree. **(real, SPARK UG "State Abstraction")**

```ada
package Account with Abstract_State => (State, Internal_State) is ...
package body Account with
  Refined_State => (State => Total, Internal_State => (Log, Log_Size)) is ...
```

Haskell's `ReaderT`-over-`IO` pattern is the closest Batch B relative of Layers, and its page draws the correspondence: "`Env` plays the role of `Context<R>`, a record of services; constructing `Env` at start-up (opening the pool, reading config) plays the role of building Layers; `MonadReader Env` is `yield* Service`". What it lacks is a per-function `R`: every function sees the whole `Env`. The pattern has a formal reason. Unlifting a monad back into `IO` (needed by `bracket`, `catch`, `forkIO`) is lawful only for monads with "no monadic state", so mutable state lives in `IORef`s inside a read-only environment and exceptions never discard updates. **(real, `Control.Monad.IO.Unlift` docs)**

```haskell
class MonadIO m => MonadUnliftIO m where
  withRunInIO :: ((forall a. m a -> IO a) -> IO b) -> m b
-- "the intuition is that a monad must have no monadic state, but may have monadic context.
--  This essentially limits MonadUnliftIO to ReaderT and IdentityT transformers on top of IO."
```

effectful and Bluefin keep that runtime and add the per-function tracking back (a type-level list, or capability arguments). Racket offers two pieces: parameters (dynamic services with defaults, `current-custodian`, `current-output-port`) and units, "first-class, linkable components with signatures, checked at link time" ([Racket §10](../languages/racket/effects.md#10-what-racket-has-and-lacks-against-effect)). None of the Batch B languages memoizes service construction by reference or by content.

Batch C brings the one lifecycle structure in the set that is older and more used than Layers: Elixir's supervision trees. A supervisor starts children in declaration order, stops them in reverse order with a per-child budget (5,000 ms by default, then `:kill`), and restarts them by strategy, escalating after `max_restarts` in `max_seconds`. **(sketch, from [Elixir effects §4](../languages/elixir/effects.md#compared-with-effect-ts-layer-and-scope))**

```elixir
children = [
  MyApp.Repo,                                   # started first
  {Phoenix.PubSub, name: MyApp.PubSub},         # may use Repo
  MyAppWeb.Endpoint                             # started last, stopped first
]
Supervisor.start_link(children, strategy: :rest_for_one)
```

| Concern | Supervision tree | `Layer` + `Scope` |
| --- | --- | --- |
| Start order | Declaration order in the child list | Dependency order of the Layer graph |
| Shutdown order | Reverse declaration order, per-child timeout, then `:kill` | Reverse acquisition order of finalizers |
| Dependency declaration | Implicit (order + registered names); not checked | Explicit in types (`RIn`), checked by the compiler |
| Failure after start | **Restart** by strategy (`:one_for_one`, `:one_for_all`, `:rest_for_one`), with intensity limits and escalation | Not modelled; a failed service fails the program unless wrapped in `retry` |
| Sharing a built service | By name (`Registry`, `:global`) | Memoized by reference in one graph |

(real, table abridged from [Elixir effects §4](../languages/elixir/effects.md#compared-with-effect-ts-layer-and-scope)). The page's summary: "supervisors restart but do not type dependencies; Layers type dependencies but do not restart". Flix's middleware handlers cover the other half of what a Layer does, wrapping a service (retry, rate limits, chroot, dry run, an in-memory file system) with the added effects visible in each middleware's type; its page notes they are "functions over a thunk, not values with a lifetime: there is no acquire/release, no sharing of one constructed service across several `run` blocks, and no dependency graph between them" ([Flix §8](../languages/flix/effects.md#middleware-handlers-that-re-raise)). PureScript's mtl pattern puts requirements in constraints and wires them with one instance per application monad, "the dictionary *is* the service". Memoized construction remains effect's alone in the set (analysis).

| Choice | effect | Others |
| --- | --- | --- |
| Where dependencies appear | Layer construction, not methods | Unison: "an operation cannot require another ability"; Ship: provider `init`; Wing: preflight objects captured by the closure, lifted at synthesis; Effekt: an operation *may* require effects, raised at its call site ("bidirectional effects", `def port(): Int / { exc }`) |
| Identity | Global string key; Layer by reference | Content hash (TS [question 4](../languages/typescript-effect/effects.md#questions-for-us)); Koka: effect label, or a named instance `ev<h>`; Effekt: the capability's binder |
| Missing dependency | Type error at `provide`; Alchemy's `Stack.build` dies at run time | Unison, Ship, Blood, Koka, Effekt, Hylo (no given), Haskell effect libraries, Idris 2 (no instance), P (test module expression): type or compile error; OCaml 5: run-time `Effect.Unhandled`; Swift task-locals and Racket parameters: silently the default; Flix, Links and PureScript (`Run`, mtl): type error; Julia scoped values: the default; Elixir: a run-time failure on an unregistered name |
| Two implementations of one service in scope | Not covered in the inputs | Koka: duplicate labels, `mask` to reach the outer one; Effekt and Haskell Bluefin: two names; Hylo: smallest derivation wins; mtl: one state per type (functional dependencies) |
| Who may provide what | Anyone may provide any Layer | Blood: a package may provide only the machine services its manifest `caps` grant, each dependency gets caps only by name, and `std.Unsafe` can't be granted at all; Flix: a dependency built in the `plain` or `paranoid` security context cannot reach Java or cast, so it can perform only the effects its signatures name (§2.17) |
| Restart after a failure | Not modelled | Elixir supervisors restart by strategy with intensity limits; nothing else in the set restarts a service |
| Order of wrapping handlers | Layer composition | Flix middleware: order is semantic and untyped ("If we moved `withLogging` before `withRetry`, it would only see the original requests") |
| Services with defaults | `Context.Reference` never in `R` (Clock, Random, Console) | Ship, Blood list Clock in the row (Blood also allows a `default` layer per service; no public use); Koka lists `ndet`, `console`, `net`, `fsys` in rows but they need no handler ("handled by the system"), so they show in types and can't be swapped; Effekt makes `io` an unhandleable resource visible only in capture sets; Racket parameters are `Context.Reference` built into the language, but reading one blocks a future and parameterizations are not serializable; Flix names `Clock`, `Env`, `Logger` in `main`'s type and inserts a `@DefaultHandler` (one per effect, no configuration) only at `main` and `@Test`, so the effects stay honest and swappable; Julia's `ScopedValue` has a default and no type |
| Swapping a component for its abstraction in tests | `Layer` provision | P: `{ AbstractBankServer -> BankServer }` with `refines` tests (ModP found five bugs that monolithic testing missed in 10⁶ schedules, [P overview](../languages/p/assessment.md#what-to-take-as-options)); Dafny: `replaceable module`s at build time |
| Lifetime | `Scope` per graph; `ManagedRuntime` keeps a failed build forever | Elixir: the supervised process, which owns its resources; Racket: custodians own threads and OS handles of everything created under them (§2.10); Ship: `drop(exit)` per `provide` block; Wing: a client per host process and lift path, so `inflight new` can run twice for one object (#3244) |

### 2.8 Concurrency

```ts
// effect: fibers, four lifetimes, concurrency as an option
const fiber = yield* Effect.forkChild(fib(10))     // supervised by parent
Effect.all([task1, task2, task3, task4, task5], { concurrency: 2 })
yield* Effect.tx(Effect.gen(function* () { yield* TxRef.set(ref1, 10); yield* Effect.tx(TxRef.set(ref2, 20)) }))
```

```blood
// Blood (Real, anomalyco/thermite blood/thermite/destroy.blood): structured scope; the compiler
// lowers scope/fork onto whichever `Tasks` layer is provided
scope {
    let task = provide { thermite.WorkerEnv, thermite.WorkerProcess, thermite.WorkerTty, thermite.WorkerZone, std.sys.SystemSignals, rt.PsBackend } {
        fork { thermite_worker(input) }
    }
    let result = thermite_destroy_pool(n - 1, input, mut run, parallel, inline, uses, left)
    let _ = std.tasks.Task.join(move task)
    result
}

// Real: std/tasks.blood (abridged) — the scheduler is a service; its layers are
// PoolTasks (work-stealing, needs the `.Scheduler` cap), BlockingTasks, DeterministicTasks (seeded VM fibers)
pub service Tasks {
    fn scope_enter(parent: CancelToken, max_concurrency: std.Option<u64>) -> ScopeFrame
    fn fork(frame: ScopeFrame, job: || -> ()) -> Task<(), NoError> from {}
    fn join(task_id: u64, cell: TaskCell)
    fn cancel(token: CancelToken)
    // …
}
```

```ship
// Ship: fibers under a provided scope; domains share only immutable values
let result = provide Std.Fiber.Scope {
  let reply = Std.Fiber.OneShot.new();
  Std.Fiber.Control.fork(fn() { let _ = Std.Fiber.OneShot.fill(reply, 42); ... });
  Std.Fiber.Control.park();
  wait reply
},
fn run_shared_work(work: (fn(Int) -> Int) @ shared, input: Int): Int = Std.Worker.async(work, input);
```

```lean
-- Lean: Async over libuv, no CPS transform
def fetchBoth : Async (String × String) := do
  let color ← async fetchColor
  let flavor ← async fetchFlavor
  return (← await color, ← await flavor)
```

```fsharp
// F# 10: applicative and! makes independence visible
task { let! x = getX()
       and! y = getY()
       return x, y }
```

```rattle
// Rattle: deadlock freedom by lock levels (ghost arguments)
fn count_on_two_threads<Brand>(...) -> u32
    ensures { result ≡ 200 }
    total_if { 2 < this-call.lock_limit }
```

```python
# Bend 2: fork returns a channel
chan : Chan(String) <- IO.fork(String, greet(name))
text : String <- IO.join(String, chan)
```

```wing
// Wing (docs/by-example/14-async-functions.md, abridged): every inflight call is awaited; parallelism is infrastructure
let longTask = new cloud.Function(inflight () => {
  util.sleep(30s);
  log("done!");
});
new cloud.Function(inflight () => {
  longTask.invokeAsync("");   // invokes async
  log("task started");        // continue to execute
}) as "Invoke Me";
```

```swift
// Swift (real, TSPL Concurrency): structured children, cancelled and awaited at scope exit
async let firstPhoto = downloadPhoto(named: photoNames[0])
async let secondPhoto = downloadPhoto(named: photoNames[1])
let photos = await [firstPhoto, secondPhoto]
```

```ocaml
(* OxCaml (real, parallelism tutorial, abridged, [OxCaml · Stable]): fork/join whose tasks must be
   `portable`, reading shared data only at `contended` *)
Parallel.fork_join2 par
  (fun par -> total par l)
  (fun par -> total par r)
val price : t @ contended -> float @@ portable
```

```hylo
// Hylo (real, tour "Concurrency", Specified): no `async` colour; await may resume on another thread
fun concurrent_greeting() -> Int {
  var handle = spawn(do_greet)
  let x = prime_number()
  let y = handle.await() // switching threads
  return x + y
}
```

```text
// SPARK (real, ug__bank1/test.out): data races are a whole-program flow check over all tasks
 high: possible data race when accessing variable "account1.num_accounts"
      + task "bank1.special_accounts" accesses "account1.num_accounts"
      + task "bank1.all_accounts" accesses "account1.num_accounts"
```

```haskell
-- Haskell (sketch after Harris et al., PPoPP 2005, from haskell/effects.md §8): STM transactions
-- compose; `retry` blocks until a read variable changes; the type STM admits only TVar effects
withdraw :: TVar Int -> Int -> STM ()
withdraw acc n = do
  bal <- readTVar acc
  when (bal < n) retry
  writeTVar acc (bal - n)
transfer from to n = atomically $ do withdraw from n; deposit to n      -- both or neither
withdrawEither a b n = withdraw a n `orElse` withdraw b n
```

```racket
;; Racket (sketch after Guide §18.7, from racket/effects.md §8.2): Concurrent ML events are values;
;; `sync` waits for the first ready one; a server is a recursive function over `sync`
(define (serve items)
  (sync
   (handle-evt producer-chan (λ (i) (serve (append items (list i)))))
   (if (null? items)
       never-evt
       (handle-evt (channel-put-evt consumer-chan (car items))
                   (λ (_) (serve (cdr items)))))))
```

```p
// P (real, Tutorial/2_TwoPhaseCommit PSrc/Coordinator.p): the queue is part of the state;
// `defer` keeps an event queued in this state, `ignore` drops it
state WaitForTransactions {
  ignore ePrepareResp, eTimeOut;
}
state WaitForPrepareResponses {
  defer eWriteTransReq;
}
```

```scala
// Flix compiler (real, ConstraintGen.scala): a spawned thread keeps only primitive effects and the
// global region, so every algebraic effect must be handled inside it and no local region is shared
// Γ ⊢ spawn e1 @ e2 : Unit \ (ef1 ∩ allowed) ∪ ef2
//
// where allowed = prims ∪ Read[Global] ∪ Write[Global]
```

```elixir
# Elixir (real, Task moduledoc): a task is a process, linked both ways, and its inputs are copied
large_data = fetch_large_data()
task = Task.async(fn -> do_some_work(large_data) end)    # copies large_data
res = do_some_other_work()
res + Task.await(task)
```

Koka's `std/async` (v3.2.9) runs cooperative strands as stored resumptions over libuv or the JS event loop; real threads (`std/os/task`) take only *total* functions, so "effects cannot cross threads" ([Koka §12](../languages/koka/effects.md#12-async-and-concurrency)). Effekt is single-threaded: `spawn`'s argument must have type `() => T at {io, async, global}`, so every local handler must be handled inside the task ([Effekt §16](../languages/effekt/effects.md#16-async-and-concurrency)). Rust's async tasks are `'static` because any future can be dropped or forgotten mid-scope, so scoped spawning is sound only for threads (`std::thread::scope`) ([Rust structured concurrency](../languages/rust/effects.md#structured-concurrency-and-its-gaps)). Move has no concurrency in the language; the chain parallelizes transactions, by speculation (Aptos Block-STM) or from declared input objects (Sui) ([Move concurrency](../languages/move/effects.md#concurrency-none-in-the-language-a-lot-in-the-runtime)).

Inflight is implicitly async: the compiler emits `await` before every inflight call (`Phase::Inflight => "await "` in `jsify.rs`), so users never see promises, and `defer`/`await`/`Promise<T>` parse but are rejected (#116, #529). Within one call, operations are strictly sequential ([Wing effects §2](../languages/wing/effects.md#2-inflight-is-implicitly-async)).

| Option | Seen in | Concurrency in the type? | Shared state |
| --- | --- | --- | --- |
| Fibers + structured forks | effect, Ship | No (effect); `Std.Fiber.Scope` provided (Ship) | `Ref`, `TxRef` STM (effect); `@ shared` immutable only (Ship) |
| Structured `scope { fork }` lowered onto a swappable scheduler service | Blood | `needs { std.tasks.Tasks }`; forks may borrow only `Shareable` data and reach only `shareable extern service`s | `Mutex`, `Atomic`, `Channel`, linear counted `Shared` |
| Tasks + promises | Lean, Bend | `Async`/`IO` monad | `Chan` |
| Hot tasks | C# | `Task<T>` | Unrestricted |
| Applicative independence | F# `and!` | Syntax | n/a |
| Proved threads | Rattle | `total_if` lock limits | `Mutex::with_level` |
| Interaction nets | Vine | Implicit | Linear |
| Threads, GIL | Python | No | Unrestricted |
| Auto-awaited sequential calls; parallelism only between processes (`invokeAsync`, queues, topics) | Wing | No | None in memory (each host a separate process); coordination through resources (`cloud.Counter`) |
| Structured tasks + actors, compile-time data-race safety | Swift | `async` colour; isolation (`@MainActor`, `nonisolated`) and `Sendable`/`sending` in signatures | Actor state; non-`Sendable` values only across a disconnected region |
| Stackless futures over library executors | Rust | `async` colour; `Send` auto trait, not expressible on an AFIT future without RTN (nightly) | `Send`/`Sync`, `Mutex`, `Arc` |
| Cooperative strands as handlers; threads for total functions | Koka | `async` row (four effects); `task` requires `total` | Atomic RC once shared |
| Single-threaded cooperative tasks | Effekt | `at async` on externs; task closures `at {io, async, global}` | None (no threads) |
| Fibers + domains; modes for data-race freedom | OCaml 5 / OxCaml | **[OxCaml]** `portable`/`contended` modes, `yielding` | Atomics, capsules with keys, mutexes (proved DRF, POPL 2025) |
| Structured `spawn`/`await` on stackful coroutines, no colour | Hylo (**Specified**) | No | Exclusivity on captures; no channels ("a communication channel is essentially a mutable reference") |
| Static task set (Ravenscar/Jorvik) | SPARK | `Part_Of`, protected types | Protected objects, atomics; data races excluded, race conditions not; deadlock by priority ceiling (one VC per caller/object pair) |
| Linear closures to pthreads; session-typed channels | ATS | Linear types (`-<lincloptr1>`), `chpos(S)` | Linear `shared(a)` + `locked_v` token |
| None in the language; parallel transactions in the runtime | Move | Sui: input objects declared per transaction | Owned objects skip consensus; shared ones ordered per object |
| Designed structured `parallel foreach` over frozen regions | Vale (**Design only**; parsed and ignored) | No | Read-only outside data |
| Green threads, STM, structured concurrency as a library (`withAsync`, `concurrently`, `race`) | Haskell | `IO`; `STM a` admits only `TVar` effects | `MVar`, `TVar`; unscoped `forkIO` remains the primitive |
| Coroutine threads, CML events (`sync`, `choice-evt`, `handle-evt`, `nack-guard-evt`), futures, places, parallel threads (9.0) | Racket | No | Shared heap (threads); immutable messages and explicit shared vectors (places); parallel threads "expose the underlying machine's memory-consistency model" |
| OS threads, mutexes, channels; a forked `App` gets a fresh error list | Idris 2 | `Control.App` isolates state per thread | `IORef` sharing allowed; no data-race guarantee |
| Fork-join, task pools and locks specified in concurrent separation logic; interleaving semantics, scheduler as "an infinite input tape of randomness" | F* Pulse | `stt`; locks and `par` are `divergent` | Ownership with `is_send` |
| None; `{:concurrent}` requires empty frames | Dafny | Frames | Trusted externs (`Lock`, `AtomicBox`) specified by an invariant |
| None in the language; concurrency of embedded languages (Iris `heap_lang`, λRust) | Rocq | — | Separation logic |
| Interleaving of actions; a monotone "message soup" as the network | TLA+ / Quint | Each step is one process's action | State variables |
| Machines with unbounded FIFO queues; scheduling points only at `send`, `new`, `receive` | P | No | None (message passing only) |
| Threads tied to a region and joined at its end (`spawn e @ rc`); CSP channels and `select`; `par` only for pure expressions | Flix | `Chan` on send, `Chan` + `NonDet` on receive; a spawned body may carry only primitive effects | Only `Global` refs and Java objects, unprotected |
| Preemptive processes with private heaps and collectors, copied messages, links and monitors; GenStage demand for back-pressure | Elixir | No (types infer message shapes, not protocols) | None in memory; ETS and `persistent_term` outside the heaps |
| Processes with typed mailboxes (`hear:A`); session-typed channels, location-transparent between client and server | Links | `hear:A` in the row; session types | None |
| `Aff` fibers, cooperative on JavaScript; `ParAff` races and cancels losers | PureScript | `Aff` | None (one JS thread) |
| Server: each request one serializable SQL transaction, retried on conflict; client: cooperative threads switching only at `sleep`, `rpc`, `recv` | Ur/Web | No | Only the database |
| Tasks with own stacks on OS threads, migrating at yields; channels, locks, atomics; I/O yields without colouring | Julia | No | Unrestricted; "If data-races are introduced, Julia is not memory safe" |
| One goroutine per task whose inputs are concrete | CUE `cue cmd` | No: order is data dependency (plus `$after`) | Task outputs filled back into the configuration |
| `pthread` through C; experimental LLVM atomics; GPU kernels | Terra | No | Unrestricted |
| None in the language; parallel and remote builds; parallel evaluation in Determinate Nix (fibers) | Nix | No | None (pure evaluation makes parallel evaluation safe) |

Nondeterminism that a verifier sees in effect today: "Forked fibers begin execution after the current fiber completes or yields"; batches are "requests started together, in the same synchronous run of the fiber"; the fiber loop yields after 2048 ops ([runtime](../languages/typescript-effect/runtime.md#effects-runtime)). Blood makes that order a choice of layer: under `--engine vm`, `DeterministicTasks` runs each fork as a fiber in a seeded order that `--seeds START:COUNT` sweeps, while a native run "executes fiber_spawn inline and fiber_sleep as a no-op, so it tests no interleaving" ([Blood tooling](../languages/blood/tooling.md#testing)). Move removes the question inside the language: "A Move function's results and effects are fully determined by its arguments and the pre-state of global storage" (2026 higher-order paper), and Block-STM must commit the same result as the block's sequential order. Vale's design for multithreaded replay records the message ID of each channel receive and the version of each mutex open, so a recorded interleaving can be replayed (**Design only**; single-threaded replay is a **Prototype**, [Vale §6](../languages/vale/effects.md#6-perfect-replayability-prototype)).

Batch B's specification languages answer the same question with reductions. P interleaves machines only at `send`, `new` and `receive`, which its page calls sound "because a machine's private steps commute with everyone else's", and asks whether the same reduction is available for fibers that share nothing ([P questions](../languages/p/assessment.md#questions-it-raises), [open question 12](../design.md#open-question-12-concurrency-in-the-verifier)). IronFleet removes interleaving from Dafny proofs with a per-step obligation ("all receives before this time-dependent operation, and all sends after it"), enforced through a ghost I/O journal, with the reduction argument itself only sketched ([Dafny §6](../languages/dafny/effects.md#ironfleet-concurrency-as-state-machines-plus-reduction)). TLA+ makes atomicity the author's choice, and trace validation found "a grain-of-atomicity mismatch" between specs and two Raft implementations ([TLA+ effects](../languages/tla/effects.md#interleaving-concurrency-and-atomicity)). Racket's 9.0 parallel threads are the cost data point for adding real parallelism to an existing runtime: ×3.7 on four performance cores for `fib 40`, and "up to 6-8%" lock overhead on sequential programs ([Racket §8.5](../languages/racket/effects.md#85-parallel-threads-racket-90)).

Batch C adds a whole-system version of the same reduction. Ur/Web's POPL 2015 model says "at any moment in time, at most one thread is running across all clients of the application", and the implementation ensures that no behaviour occurs "that could not also be simulated with the simpler one-thread-at-a-time model": server transactions are serializable and retried, client threads switch only at `sleep`, `rpc`, `tryRpc` and `recv` ([Ur/Web §5](../languages/urweb/effects.md#5-client-concurrency-cooperative-threads)). (analysis) That is the interleaving model P and TLA+ check, obtained by construction from transactions and explicit switch points, at the price of no client parallelism and retries under contention. Elixir takes the other end: no shared memory at all, so data races on language values cannot happen, and every interaction is a copy and an asynchronous message ([Elixir memory](../languages/elixir/memory.md)). Flix reaches data-race freedom for local data by typing: a spawned thread may not touch any region but `Global`. Julia is the counterpoint: data races are undefined behaviour.

### 2.9 Cancellation and interruption

```ts
// effect: the runtime interrupts; regions opt out
yield* Fiber.interrupt(fiber)                      // waits for finalizers ("back-pressuring")
const handler = Effect.onInterrupt(() => Console.log("Cleanup completed"))
// acquireRelease's acquire, onExit/onError and finalizers run uninterruptibly;
// a timeout over an uninterruptible region "may wait longer than the configured duration"
```

```csharp
// C#: cooperative, threaded by hand
token.ThrowIfCancellationRequested();   // throws OperationCanceledException
// "Code that forgets to pass it to one call makes that call uncancellable."
```

```rattle
// Rattle: cancellation is a proof goal at each await
async fn set_later(target: &mut u8, value: u8)
    ensures { target.new ≡ value }
    canceled { target.new ≡ target.old }
```

```ship
// Ship: Std.Fiber.Scope "tears down siblings on exit or failure"
```

```rust
// Rust (sketch, from rust/effects.md): cancel = drop the future at whatever .await it is parked on
tokio::select! {
    msg = rx.recv() => handle(msg),               // cancel-safe: no message is lost
    _ = tokio::time::sleep(Duration::from_secs(5)) => timeout(),
}
// "If you have a future that has not yet completed, then it must be a no-op to drop that future
//  and recreate it" (tokio docs): cancellation safety is prose, not a type
```

```swift
// Swift (real, 6.5 CHANGELOG): cooperative cancellation, plus composable deadlines added in 2026
let result = try await withDeadline(in: .seconds(5)) {
  try await fetchUserData()
}
// withTaskCancellationShield (6.4): cleanup inside does not observe cancellation
```

```koka
// Koka (real, std/async): cancellation is delivered through handlers, so timeout composes over any
// async code; the cancelled strand calls `discontinue`, a `final ctl`, and its `finally` clauses run
pub fun timeout( secs : duration, action : () -> <async,ndet|e> a ) : <async,ndet|e> maybe<a>
  firstof { wait(secs); Nothing } { Just(action()) }
```

```haskell
-- Haskell (real, base Control.Exception docs): asynchronous exceptions can arrive between any two
-- steps, so acquisition is masked; `restore` returns to the *enclosing* masking state
mask :: ((forall a. IO a -> IO a) -> IO b) -> IO b
mask $ \restore -> do
    x <- acquire
    restore (do_something_with x) `onException` release
    release
```

```
# Julia (real, 1.14 release notes, abridged): structured, level-triggered cancellation added to an
# existing language; the token travels as a scoped value inherited by child tasks
`Base.CancellationTokenSource` is a level-triggered, tree-structured cancellation scope
(cancelling a source cancels its whole subtree, at monotonically escalating severities) ...
blocking operations (`wait`, `lock`, Channel operations, `sleep`, stream and command I/O, ...)
accept a `cancel` keyword argument defaulting to the scoped token and throw a
`Base.CancellationRequest` while it is cancelled. ... cleanup code that must block under a
cancelled scope shields itself with `cancel = nothing`
```

```purescript
-- PureScript Aff (real, src/Effect/Aff.purs): fibers with cancelers, supervision and shields
killFiber  :: forall a. Error -> Fiber a -> Aff Unit   -- runs cancelers and cleanup, blocks until exited
supervise  :: forall a. Aff a -> Aff a                 -- kills fibers forked inside when the parent completes
invincible :: forall a. Aff a -> Aff a                 -- runs an effect such that it cannot be killed
```

Wing has no cancellation in the language; a Lambda timeout simply ends the process ([Wing memory §10](../languages/wing/memory.md#10-effects-continuations-and-async)).

| Option | Seen in | Who decides | What the type says |
| --- | --- | --- | --- |
| Asynchronous interruption + uninterruptible regions | effect | Runtime | Nothing (TS [question 2](../languages/typescript-effect/effects.md#questions-for-us): region or row?) |
| Scope teardown of siblings | Ship, effect `forkChild`, F# `parallelLimit` | Runtime | Nothing |
| Token parameter | C# | Callee, cooperatively | A parameter |
| Implicit token | F# `async` | Runtime, checked implicitly | Nothing |
| Postcondition on cancel | Rattle | Prover | `canceled { … }` |
| Cooperative task cancel | Lean IO tasks | Callee | Nothing |
| Scope-bound cancel flag, polled; cancel never joins "because a fiber blocked on a channel or a sleep cannot be interrupted" | Blood (`Task.cancel(move t)`, `check_cancel`, `recv_cancel`) | Callee | A `CancelToken` parameter where blocking calls take one; the linear `Task` must be joined or cancelled before `scope` exits |
| None | Wing | The platform (process killed at timeout) | Nothing |
| Drop the future; it stops at its current `.await`, destructors run, no async cleanup | Rust | The owner, synchronously | Nothing ("cancellation safety" documented per method) |
| Cooperative flag propagated to children; shields, sub-scopes, nearest deadline wins | Swift (6.4–6.5) | Callee (`checkCancellation` throws `CancellationError`) | Nothing beyond `throws` |
| Cancellation as an effect: outstanding awaits resume with `Cancel`, then `discontinue` (`final ctl`) unwinds running `finally` | Koka `std/async` | Handler, at await points | `async` row includes `async-cancel` and `discontinue` |
| `discontinue k exn` raises at the suspension; Eio cancels at the next suspension point; switches wait for children | OCaml 5 / Eio | Scheduler | Nothing |
| `StopToken` polled, or dropping the handle | Hylo (**Specified**) | Callee | A parameter |
| Abandon by never resuming | Effekt | Nobody: nothing runs | Nothing |
| None: a transaction completes or aborts | Move | n/a | n/a |
| None: Ravenscar forbids `abort` and asynchronous transfer of control | SPARK | n/a | n/a |
| Asynchronous exceptions thrown into a thread (`throwTo`, `killThread`, timeouts); `mask` defers them except at *interruptible* blocking operations (`takeMVar`), hence `uninterruptibleMask` | Haskell | The thrower; the target at its interruptible points | Nothing |
| `kill-thread` terminates "immediately" without unwinding; breaks (`exn:break`) unwind and are enabled per dynamic extent; a custodian shutdown kills everything below it | Racket | The caller | Nothing |
| `halt` stops a machine; later sends to it are dropped | P | The machine itself or a sender of `halt` | Nothing |
| An action that disables others | TLA+ / Quint | The spec | n/a |
| Tree of cancellation sources with escalating severities (safe, abandon external, abandon all); token in a scoped value; blocking operations take `cancel`; `@cancel_check`; asynchronous reset of `reset_safe` code; `@ccall cancel_handler`/`reset_safe` for foreign code | Julia 1.14 | Holder of the source; observed at cancellation points | Nothing; `reset_safe` is an inferred compiler bit (§2.15) |
| Kill the process: `:kill` is untrappable and runs nothing; `:shutdown` lets a trapping process run `terminate/2`; the process's resources are released | Elixir | The caller or a supervisor, preemptively | Nothing |
| `killFiber` runs cancelers and `bracket` releases; `supervise` kills forked children; `invincible` shields; `ParAff` cancels race losers | PureScript `Aff` | The killer; primitives supply cancelers (`makeAff`) | Nothing |
| Go `context` cancelled when a run stops early; tasks still running are not awaited | CUE `cue cmd` | The runner | n/a |
| Interrupting Nix kills builder processes (cgroups since 2.36) | Nix | The user | n/a |
| None | Idris 2, F*/Pulse, Dafny, Agda, Rocq, Cedar, Flix, Links (none user-visible), Ur/Web, Terra | n/a | n/a |

Batch A spans every point between "the runtime interrupts" and "nothing can". Rust and Koka are the instructive pair: both cancel by unwinding the suspended computation, but Rust's unwind runs only synchronous destructors and leaves data loss to documented convention, while Koka's runs ordinary `finally` handlers, so "this `timeout` abstraction can reliably time out over any composition of asynchronous operations" (`interleave.kk`). Swift shows the cost of cooperative cancellation discovered late: shields, sub-scopes and deadlines arrived in 6.4 and 6.5, years after 5.5 ([Swift §4](../languages/swift/effects.md#4-cancellation)).

Haskell is the long-running precedent for effect's model (interruption delivered asynchronously, regions that defer it), and its documentation records the two traps a language would inherit: `restore` restores the enclosing state rather than unmasking, and a masked thread can still be interrupted while blocked, which is why `uninterruptibleMask` exists ([Haskell §7](../languages/haskell/effects.md#mask-and-bracket)). Racket separates the two things effect's interruption does: `kill-thread` stops a thread without running anything, and custodians close what it owned without user code (§2.10), while breaks are the unwinding, cleanup-running form.

Batch C adds the second late retrofit after Swift's. Julia 1.14 made `@sync` and `Threads.@threads` scope a cancellation source over their children, so structured cancellation reaches everything spawned inside; its three severities say how long to wait for things that cannot cancel safely, and the last one freezes unresponsive tasks, which "should in general be considered a bug" ([Julia §4](../languages/julia/effects.md#4-cancellation-new-in-114)). Its asynchronous reset is new in the set: code the compiler proves `reset_safe` can be stopped at any instruction and rewound to its last cancellation point. Elixir is the opposite end, cancellation by killing a process, which is simple and total because the process owns its resources, but runs no cleanup on `:kill`; its 1.21 changelog fixed tasks leaving late replies in the caller's mailbox, "the BEAM's version of a leaked fiber" ([Elixir §6](../languages/elixir/effects.md#6-timeouts-and-cancellation)).

### 2.10 Resource safety

```ts
// effect: release sees the Exit; rollback in two lines
return yield* Effect.acquireRelease(createBucket, (bucket, exit) =>
  Exit.isFailure(exit) ? deleteBucket(bucket) : Effect.void)
const make = Effect.scoped(Effect.gen(function* () {
  const bucket = yield* createBucket
  const index = yield* createIndex
  return yield* createEntry(bucket, index)        // fails → index deleted, then bucket
}))
```

```csharp
// C#: the same rollback, by hand
string withdrawalTrxID = from.Withdrawal(amount);
try { to.Deposit(amount); }
catch { from.RollbackTransaction(withdrawalTrxID); throw; }
```

```zig
// Zig: defer always, errdefer only on the error path
```

```blood
// Blood (Real, std/tasks.blood; anomalyco/crypt client/evidence.blood, abridged):
// a linear value must be consumed; `defer` consumes it on every normal exit
pub linear struct Task<T, E> { priv inner: TaskInner<T, E> }
let link = provider.gmail_open(provider.GMAIL_API, evidence_limits())?
defer provider.GmailLink.close(move link)     // runs on return and on failure, not on a trap
```

```ship
// Ship: providers are told how the block ended; foreign handles are must-use
fn drop(self: t @ local, exit: Std.Provided): Unit = ();
(type t (opaque) (meta (escape Never) (uses Must)))
```

```scala
// Scala 3: a captured capability cannot escape its scope
val later = usingLogFile { f => () => f.write(0) }
//  Note that capability f cannot be included in outer capture set 's3.
```

```wing
// Wing (docs/api/04-standard-library/cloud/service.md): the stop hook is a closure returned from start
new cloud.Service(inflight() => {
  let server = startHttpServer();
  log("Service started...");
  return () => {
    log("Service stopped...");
    server.close();
  };
});
```

```rust
// Rust (real, 1.100 announcement): RAII as onError; the rollback runs on `?` and on unwinding
let mut nums = DropGuard::new(nums, move |nums| {
    nums.truncate(len);    // ← 1. Reset the vec on failure
});
for s in strings {
    nums.push(s.parse()?); // ← 2. If `?` returns an error, roll back
}
DropGuard::dismiss(nums);  // ← 3. Parsing successful, dismiss the guard
```

```move
// Move (real, Sui Move Book "Entry Functions"): a hot potato (no abilities) is an obligation the
// transaction cannot finish without discharging
public struct Loan { amount: u64 }
public fun issue(bank: &mut Bank, amount: u64): (Balance<SUI>, Loan) { … }
public fun repay(bank: &mut Bank, loan: Loan, repayment: Balance<SUI>) {
    let Loan { amount } = loan;
    assert!(repayment.value() == amount);
    bank.holdings.join(repayment);
}
```

```ats
// ATS (real, book ch. 16): unlocking cannot be forgotten, because locking returns a linear proof
fun shared_lock{a:vtype}(!shared(a)): (locked_v | a)
fun shared_unlock{a:vtype}(locked_v | !shared(a), x: a): void
```

```koka
// Koka (real, book "Initially and Finally"): a resource wrapped as an effect
fun with-file( path : string, action : () -> <fread,exn,filesys|e> a ) : <exn,filesys|e> a
  val h = fopen(path)
  with finally
    hclose(h)
  with fun fread()
    hreadline(h)
  action()
// the book: "if someone calls `choice` inside the `action`, the second time it resumes the file
// handle will be closed again"
```

That last warning is the interaction this section had no row for: **multi-shot resumption duplicates whatever a continuation captured**. Koka runs a `finally` once per strand, and its book has no static answer ("active research"). Effekt duplicates captured sockets and handles silently and has no finalization in the shipped language (dynamic wind, with `on suspend`/`on resume` clauses, is an OOPSLA 2025 research branch). OCaml 5 refuses multi-shot for exactly this reason. The Effekt page cites the fix from Tang, Hillerström, Lindley and Morris (*Soundly Handling Linearity*, POPL 2024): **control-flow linearity**, where an operation's type records whether its continuation may be resumed more than once and a linear value may not be captured by one that can ([Effekt §17](../languages/effekt/effects.md#17-effects-and-linearity)). In the other direction, a continuation that is never resumed skips release: OCaml's fibers leak, Effekt's `finalize` is skipped, Koka's `raw ctl` leaves finalization to the programmer.

Batch B adds three positions on that interaction. Racket allows multi-shot everywhere and makes re-entry visible: `dynamic-wind` re-runs its pre-thunk when a saved continuation jumps back in (§2.3), so "a `dynamic-wind` that closes a file on exit would have to reopen it on re-entry", and barriers forbid re-entry into code that cannot tolerate it. Idris 2 takes the opposite end for the zero-resume case: a linear continuation (`bindL`) is accepted only after a step whose type says it cannot throw, and the `FileIO` docs choose bracketing over linear handles "for most programming tasks" (analysis: this is the "may the continuation be dropped?" half of control-flow linearity, enforced by a library over a monad rather than by handler types). Pulse's December 2026 effect trees avoid the duplication half by construction: a tree "is a description of code, not an owned live resumption", so duplicating it "neither executes its actions nor duplicates the ownership needed to run them" ([F* §4](../languages/fstar/effects.md#4-handlers-a-library-not-a-language-feature)).

Changed with Links: control-flow linearity is implemented, in the language the POPL 2024 paper was written for. Links shipped multi-shot handlers and linear session channels together for years, and a handler that resumed twice sent an `Int` where a `String` was expected ("Running the program causes a segmentation fault", issue #544). With the fix, a linear operation is written `=@` and performed with `lindo`, `xlin` switches an effect scope to linear irreversibly, and resuming a linear continuation twice is a type error. **(real, Links wiki "Control-flow linearity")**

```links
links> fun g1() {xlin; if (lindo Choose) 42 else 84};
g1 = fun : () {Choose:() =@ Bool|_::Lin}-> Int

links> handle (g1()) {case <Choose =@ r> -> r(true) + r(false)};
<stdin>:1: Type error: Variable r has linear type
    `(Bool) {}~@ Int'
but is used 2 times.
```

The check is behind `--track-control-flow-linearity` (the wiki and CHANGES.md write `--control-flow-linearity`), off by default on `master` (2025-06) and on the `eio` branch (2026-12); with it off the pre-2024 rules apply, and the paper's annotation-free ML-style variant is not implemented ([Links §8](../languages/links/effects.md#8-linear-values-meet-multi-shot-continuations)). Flix has multi-shot handlers and no linear types, so the question does not arise there; it has no `finally` either.

Racket also has a hierarchical owner (the BEAM's process is the other; the column below was added with Elixir). A custodian owns the threads, ports, sockets and places created while it is current; shutting it down closes them and stops the threads recursively, and it can carry a memory limit. **(sketch, racket/effects.md §7)**

```racket
(define (run-untrusted-plugin thunk)
  (define cust (make-custodian))
  (custodian-limit-memory cust (* 64 1024 1024))      ; shut down if it holds > 64 MB
  (parameterize ([current-custodian cust])
    (thread-wait (thread thunk)))
  (custodian-shutdown-all cust))                       ; closes everything it opened
```

| | Racket custodian | effect `Scope` | Unix process group | BEAM process (added with Elixir) |
| --- | --- | --- | --- | --- |
| Owns | Threads, OS handles, places, sub-custodians | Finalizers registered with it | Processes | Its heap, ports, sockets, ETS tables, monitors |
| Shutdown runs user code | No | Yes (finalizers, in reverse) | No (signals) | Only `terminate/2` on `:shutdown` when trapping exits; nothing on `:kill` |
| Hierarchical | Yes | Yes (child scopes) | Partly | Through links and supervisors |
| Memory accounting/limits | Yes | No | Via cgroups | Per-process `max_heap_size` |

(real, first three columns from [Racket §7](../languages/racket/effects.md#7-custodians-hierarchical-resource-management); the BEAM column from [Elixir effects §6](../languages/elixir/effects.md#6-timeouts-and-cancellation) and [Elixir memory](../languages/elixir/memory.md))

Ur/Web avoids most resource questions by making server effects undoable: memory, output, cookies, queued messages and FFI actions registered as transactional all roll back with the SQL transaction, and actions that cannot be undone (sending e-mail) register with no rollback and run only after `COMMIT` succeeded (§2.20).

Idris 2 writes a resource protocol as a linear handle indexed by its state; the next state can depend on a run-time result, so the program must branch before it may dispense. **(real, Brady, ECOOP 2021, Listing 2)**

```idris
insertCard : (1 _ : ATM Ready) -> L {use=1} (ATM CardInserted)
checkPIN   : (1 _ : ATM CardInserted) -> (pin : Int) ->
             L {use=1} (Res PINCheck (\res => ATM (case res of
                                                     CorrectPIN => Session
                                                     IncorrectPIN => CardInserted)))
dispense   : (1 _ : ATM Session) -> L {use=1} (ATM Session)
ejectCard  : HasCard st => (1 _ : ATM st) -> L {use=1} (ATM Ready)
```

Leaving out the final `shutDown` is a "0 uses of linear name" error, and dispensing in `CardInserted` a unification error ([Idris 2 §4](../languages/idris2/effects.md#a-protocol-in-types-the-atm)). Haskell shows the failure no type caught: with lazy I/O a thunk reading a handle outlives `withFile`, so `withFile "data.txt" ReadMode hGetContents` returns a string whose read fails after the handle has closed ([Haskell §9](../languages/haskell/effects.md#9-laziness-and-resources)).

| Option | Seen in | Lifetime is | Leak is |
| --- | --- | --- | --- |
| `Scope` + finalizers with `Exit` | effect | A value; scopes can be extended (`Scope.provide`) | Possible (forkDetach, global scope) |
| `drop(exit)` on providers | Ship | The `provide` block | Prevented by `uses Must` for handles |
| Linear must-consume | Blood (plus `defer`/`errdefer`; a layer ends its own linear state with `defer`), Rattle, Vine (`IO` no `Drop`) | Type | Compile error (Blood: traps skip defers, so a trapped lock is poisoned) |
| Affine handles returned on every op | Bend 2 | Type | Allowed to drop |
| Capture/escape checking | Scala 3 | Capture sets | Compile error on escape |
| Lexical `using`/`defer` | C#, Zig | Syntax | "`using (expression)` leaves the disposed object in scope" |
| Refcount finalization | Lean | Last reference | n/a; "JS has no equivalent" |
| Stop closure returned from start; `try`/`finally` inside handlers | Wing (`cloud.Service`, `sim.Resource.onStop`) | The service's run; cloud resources live as long as the deployment (Terraform/CloudFormation) | Possible: no hook when a Lambda instance is frozen or killed |
| Affine ownership + `Drop`; `DropGuard` | Rust | The owner's scope | Safe (`mem::forget`); no async drop on stable (nightly `async_drop` had soundness bugs filed in October 2026) |
| `defer` that may `await` (6.4); `~Copyable` with `deinit`; `@once` linear closures in review (SE-0571) | Swift | Scope / owner | Possible (ARC cycles) |
| `finally`/`initially` as handlers | Koka | The handled action | Possible; double release under multi-shot |
| `finalize` per exception type; generational I/O handles (use after close returns `EBADF`) | Effekt | The handled block | Possible: other aborts and never-resumed continuations skip it |
| Must-consume types (no `Deinitializable`) | Hylo | Type | Compile error |
| Higher RAII: withholding `drop` makes a struct linear; destroyers take arguments and return values | Vale (`FutureVow`, linear messages) | Type | Compile error; panics skip destroyers |
| Linear views and tokens (`locked_v`, `FILE_v`) | ATS | Type | Compile error, except across `longjmp` (unverified) |
| Hot potatoes; transaction rollback | Move | The transaction (Sui: the whole PTB) | Prevented by abilities, checked on source and bytecode; Sui dynamic fields can be orphaned |
| Ownership with `Needs_Reclamation` (proved release); `finally` (SPARK 26) | SPARK | Proof | Proof failure |
| Continuation never resumed | OCaml 5 | The fiber | Leaks fiber and resources; a GC finaliser can `discontinue` it (4.1× slower generator benchmark) |
| `bracket` and `mask`; `ResourceT`; effect-library `Resource` effects | Haskell | The callback | Possible: lazy I/O escapes `withFile`; unscoped `forkIO` |
| `dynamic-wind` (runs on every exit and re-entry); custodian trees with memory limits; wills run explicitly | Racket | The dynamic extent; the custodian | Custodians close OS resources but run no user code; `kill-thread` skips unwinding |
| Linear handles indexed by protocol state (`ATM st`, `Socket st`), only on paths that cannot throw; brackets over `Either` elsewhere | Idris 2 | Type | Compile error ("0 uses of linear name"); `withFile` skips `closeFile` on a crash |
| `defer` checked from its precondition to `emp`; exact ownership transfer at every `return`, `break`, `continue` and raise | F* Pulse | Proof | Allowed by the logic (leaks are permitted in Pulse, [F* memory](../languages/fstar/memory.md#13-what-can-still-go-wrong)); never on an error path |
| Ghost state and contracts over extern objects | Dafny | Proof | n/a |
| None in the language (Haskell FFI) | Agda; Rocq (embedded languages only) | n/a | n/a |
| Linear session endpoints (`End` must be `close`d since 0.9); exceptions cancel a discarded continuation's channels; control-flow linearity behind a flag | Links | Type (endpoints only) | Database connections are not scoped; other resources not tracked |
| `bracket` with uncancellable acquire and release; `supervise` | PureScript `Aff` | The bracket; the supervised fiber | Possible outside `bracket` |
| The process owns its resources; exit releases them | Elixir | The process | Stray late replies; no cleanup on `:kill` |
| Transactional rollback per request; FFI cleanup stacks and commit/rollback/free callbacks | Ur/Web | The request (transaction) | "a bug to let a page request handler finish successfully with unpopped cleanup actions" |
| `try`/`finally`; do-block functions (`open(f, path)`); GC finalizers at an unspecified time | Julia | The block | Possible; finalizers must not task-switch |
| `defer` | Terra | The block | Possible |
| None; regions confine mutation but free nothing (the JVM GC does) | Flix | n/a | Possible: "resource safety is the main gap compared with effect-ts" |
| None in the language; a task opens and closes inside its Go implementation | CUE; Nix (builds are processes, temporary directories removed) | n/a | n/a |

Host fact from this repo: on Cloudflare Workers the root scope "never" closes, on Lambda it gets "best-effort 500 ms on `SIGTERM`" ([TS runtime](../languages/typescript-effect/runtime.md#hosts-close-scopes-differently)).

### 2.11 Distribution: Remote, RPC, closures

```unison
-- Unison: ship a thunk to a location; Location g carries the target's abilities
forkedTasks : '{Remote} Nat
forkedTasks = do
  t1 = Remote.fork here! do 1 + 1
  t2 = Remote.fork here! do 2 + 2
  Remote.await t1 + Remote.await t2
-- fork : Location g -> '{g, Remote, Exception} t ->{Remote} Task t

-- the deployment's row is its capability set
Cloud.deploy : Environment -> (a ->{Config, Exception, Http, Blobs, Services,
                                    Storage, Remote, Random, Log, Scratch} b)
            ->{Exception, Cloud} ServiceHash a b
```

```ship
// Ship: typed RPC, schema hash at handshake, 1-RTT pipelining; "Closures never cross the wire"
let p_doc = Std.Rpc.Pipeline.call_cap(p, NotesGroup.open_doc(), OpenReq { doc_name = "guide.md" });
let p_l1 = Std.Rpc.Pipeline.call_on(p, p_doc, NotesGroup.read_line(), ReadLineReq { line = 1 });
let res = Std.Rpc.Pipeline.execute(p, client, timeout = Std.Option.Some(Std.Time.Duration.seconds(2)));
```

```ts
// effect/cluster: an entity is a set of RPCs addressed by id
export const Counter = Entity.make("Counter", [Increment, GetCount])
// Alchemy today: a Binding.Service attaches IAM from author-typed strings
yield* bind`${tag}(${queue})`({ policyStatements: [{ Effect: "Allow", Action: [...actions], Resource: [...] }] })
```

```wing
// Wing (tests/valid/hello.test.w): the closure is bundled into the consumer Lambda; IAM comes from its calls
let bucket = new cloud.Bucket();
let queue = new cloud.Queue();
queue.setConsumer(inflight (message: str) => {
  bucket.put("wing.txt", "Hello, {message}");
});
```

```text
// synthesized for the consumer Lambda (main.tf.json, abridged): only s3:PutObject* / s3:Abort* on the bucket
{"Action":["s3:PutObject*","s3:Abort*"],"Resource":["${aws_s3_bucket.Bucket.arn}","${aws_s3_bucket.Bucket.arn}/*"],"Effect":"Allow"}
"environment": { "variables": { "BUCKET_NAME_1357ca3a": "${aws_s3_bucket.Bucket.bucket}" } }
```

```move
// Move (real, Aptos Move Book "Functions"): a closure is storable only over a persistent function
// with storable captures; it is stored as function identity + BCS of the captures, linked lazily
#[persistent] fun add(x: u64, y: u64) { x + y }
let x = 22;
let f: |u64|u64 has copy+drop+store = |y| add(x, y);  // 1st argument captured, 2nd argument delayed
```

```effekt
// Effekt (real, stdlib io.effekt): the capture set is the boundary check for code that leaves its scope
extern def spawn[T](task: () => T at {io, async, global}) at async: Unit
```

```haskell
-- Haskell (real, GHC User's Guide §6.15.3; distributed-closure README): code by a key into the
-- binary's static table, captured data serialised beside it
ref2 = static inc                    -- accepted
ref7 y = let x = y in static x       -- rejected: x is not closed
spawn "someAddress" (static hello `cap` name)     -- code by key, name serialised
```

```racket
;; Racket (real, web-server internals §5.3): a closure as a struct of free variables plus a
;; module-level name for the code; the receiver must have the same module loaded
(define-closure foo (a b) (x y)
 (+ (- a b) (* x y)))
(define f12 (make-foo (lambda () (values 1 2))))
(serialize f12)
'((1) 1 (('page . foo:deserialize-info)) 0 () () (0 1 2))
```

```elixir
# Elixir FLAME (real, FLAME moduledoc, abridged): a closure, with everything it captures, runs on a
# freshly booted copy of the same application image
FLAME.call(MyApp.FFMpegRunner, fn ->
  System.cmd("ffmpeg", ~w(-i #{vid.url} -s 720x480 -c:a copy #{path}))
  {1, _} = Repo.update_all(from v in Video, where v.id == ^vid.id, set: [file_720p: path])
end)
children = [{FLAME.Pool, name: MyApp.FFMpegRunner, min: 0, max: 10, max_concurrency: 5, idle_shutdown_after: 30_000}]
```

```
// Links (real, Cooper et al. 2006 Fig. 11, redrawn on tiers §4): a server→client call ends the HTTP
// response with the server's serialized continuation k; the browser posts it back with the result
 Client                          Server
 main ── {Call f} ─────────────▶ f
      ◀── {Call g, k} ──────────  (server keeps nothing)
 g runs
 ──── {Continue r, k} ────────▶ k(r)
```

```
// ours (provisional, design.md §8.2 and §11.2)
let bad = fn () => ${awsCredentials}.sign(req)        // ✗ cap captured into a shipped closure
fn thumbnail(k: Text where startsWith(k, "uploads/")) -> Unit
  needs { S3.GetObject(Photos, k), S3.PutObject(Thumbs, "t/" ++ k) }
```

| Option | Seen in | What ships | Capability control |
| --- | --- | --- | --- |
| Closures by hash, sync missing hashes | Unison | `Value` + `Code` of dependencies | One fixed row per deploy; `Location g` phantom; `validateSandboxed` walks the hash graph |
| Typed RPC with schema hash | Ship | Data only | Hash covers hand-written ids/tags, not (as far as shown) field structure |
| Entities + RPC groups | effect/cluster | Data via Schema | `R` of handlers |
| Bindings with author-typed IAM | Alchemy today | Bundled JS | "good enough" IAM |
| Inflight closures bundled per host; captures copied as JS literals, resources as env-var-backed clients | Wing | One esbuild bundle per host + env vars | Inferred per closure, object and method from call sites (`_liftMap` → `onLift` → IAM); the simulator enforces the same grants ([§2.16](#216-phases-and-inferred-permissions-wing)) |
| Capture checking forbids escape | Scala 3 | n/a | `any.except[Control]` |
| Capture sets on boxed closures; `spawn` admits only `{io, async, global}` | Effekt | Nothing crosses a machine | A box's capture set names every handler instance it holds; a local handler can't leave its scope |
| Storable closures: persistent function identity + BCS of captures, re-linked lazily | Move (Aptos) | Data + a function *name* (address, module, function, type args), not a code hash | Abilities: a closure's abilities are the intersection of its captures'; only `store` closures persist |
| Distributed actors: calls serialized by a user `DistributedActorSystem`, closures never | Swift | Arguments satisfying `SerializationRequirement` (usually `Codable`) | Isolation; nothing per resource |
| Static pointer + serialisable environment | Haskell (`static`, Cloud Haskell, `distributed-closure`) | A key into the binary's static table plus `Binary` data | "only processes launched from the same program binary are guaranteed to use the same set of keys"; since GHC 10.0 the free variables of `static e` must be top-level |
| Closures and whole continuations as code name + captured data, by defunctionalization | Racket (`serial-lambda`, `#lang web-server`) | Module path and definition name + serialized fields | Parameters and the mutable store cannot travel; library code not transformed fails at run time ("unsafe context") |
| Messages between machines; models only | P, TLA+ / Quint | Data | n/a |
| Closures on the wire as `{module, function index, MD5 of the module, captured values}`; FLAME boots a copy of the same image and runs the closure there, linked to the caller | Elixir ([runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is), [effects §9](../languages/elixir/effects.md#9-flame-shipping-a-closure-to-another-machine)) | The closure + copied captures; the code must already be on the receiver | None: distribution "assumes full trust between nodes (a shared cookie gives remote code execution)" |
| Server continuations and closure environments shipped to the browser and back (resumption passing); client→server calls name a function by IR id | Links ([tiers §3–4](../languages/links/tiers.md#4-a-call-from-server-to-client-resumption-passing)) | Defunctionalized frames in OCaml `Marshal`; JSON environments | None found: no MAC, no allow-list of callable ids, a `Database` value's connection string can reach the client; any redeploy breaks payloads |
| Links and form actions as calls to named functions; arguments and captured variables serialized into URLs; functions, XML and blobs refused at compile time | Ur/Web ([typed-web §4](../languages/urweb/typed-web.md#4-links-a-link-is-a-function-call)) | Data in the URL | GET handlers may not have side effects (whole-program check) |
| `remotecall`/`@spawnat` with `Serialization`: package functions by name, REPL lambdas with their lowered IR | Julia ([runtime](../languages/julia/runtime.md)) | Name or IR | None; no hash or version |
| Never a function: built artifacts whose captured references are store paths | Nix ([store §9](../languages/nix/store.md#9-what-the-store-cannot-express)) | Store closures | n/a |
| None | Lean, Rattle, Bend, Vine, Zig, C#, Python, Koka, OCaml 5, Rust, Hylo, Vale, ATS, SPARK, Idris 2, Agda, Rocq, F*, Dafny, Cedar, Flix (closures are not `Serializable`; spawned code may carry only primitive effects), PureScript, CUE, Terra (exports compiled object files instead) | n/a | n/a |

Koka's page names the obstacle for handler languages: evidence vectors are run-time values threaded through every call, so a shipped closure would need its handlers re-provided at the receiver; generalized evidence passing was motivated in part by resuming continuations "on a different host" ([Koka question 5](../languages/koka/effects.md#19-questions-it-raises)). Move is the production precedent for the other half: shipping a closure by name plus captured data, with layouts derived from the function signature rather than stored (the 2026 V2 format), and upgrades that may change a persistent function's body but not its signature ([Move runtime](../languages/move/runtime.md#serialization-of-values-and-closures)).

Haskell and Racket are two more precedents for "code identity plus captured data", each with a lesson. GHC proposal #732 (implemented in 10.0) restricted `static` to top-level free variables because allowing "morally top-level" locals "never worked": a monomorphic local binding silently used a dictionary from its enclosing function. The Haskell page draws the design point: "deciding 'is this capture-free?' from let-bound locals interacts badly with type classes (dictionaries are hidden captures)" ([Haskell metaprogramming §8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers)). Racket's identity is syntactic position, so any edit obsoletes every stored closure, dynamic context (parameters) cannot travel, and violations are run-time errors, not static checks; its page notes that a content hash of the definition fixes the first problem only if unchanged code keeps its hash ([Racket runtime §6.5](../languages/racket/runtime.md#65-relevance-to-closure-shipping)).

Batch C adds the strongest production example and the clearest warning. FLAME ships closures at run time in production because code identity is "the same image": the runner boots the caller's image, connects back over Erlang distribution, and runs `Node.spawn_monitor(runner_node, func)`; its limits follow from the closure format (a module edit invalidates every closure of that module, captures are copied, distribution is fully trusted). Its page asks whether "ship a closure to the same binary" is enough for three stages, or closures must be portable across versions, content-addressed per function ([Elixir questions](../languages/elixir/effects.md#questions-it-raises)). Links is the warning: its shipped continuations and closure environments are readable, forgeable and unversioned (an OCaml `Marshal` payload loaded from the browser is also a memory-safety exposure), where Next.js uses per-build encryption keys and Unison content hashes ([Links tiers §4.2](../languages/links/tiers.md#42-security-implications)). Flix has no closure shipping but supplies a candidate rule: spawned code may carry no unhandled algebraic effect, only primitive ones, and its page asks whether that is the serializability rule for shipped closures ([Flix question 4](../languages/flix/effects.md#19-questions-it-raises)).

Links also puts "where may this code run" into an effect. Code that cannot be translated to SQL carries `wild` (general recursion, I/O, most primitives); a query body must be tame and return a flat relation, and then normalizes to exactly one SQL query, so a higher-order query abstraction is accepted only for arguments that can run in the database. **(real, Lindley & Cheney, TLDI 2012 §1.3)**

```
filterEmployees(λe. (e.salary < 20000))          -- one SQL query
filterEmployees(λe. primes(e.salary) > 2000)     -- type error: primes is wild
```

The Links page generalizes it: "this closure may run on Lambda" iff its row is a subset of Lambda's capabilities, which "needs every primitive's location in its effect" ([Links tiers §13](../languages/links/tiers.md#13-options-this-suggests)). In the IUPHAR case study the disease list took 2 queries in Links against 8,995 in the Java original. Its client/server locations, by contrast, are run-time hints, not types (§2.16).

### 2.12 Durable workflows

```ts
// effect/workflow: execution id = hash of tag + idempotency key
const makeExecutionIdFromPayload = (self, payload) =>
  makeHashDigest(`${self._tag.length}:${self._tag}:${self.idempotencyKey(payload)}`)
sleep({ name, duration, inMemoryThreshold /* default 60 seconds */ }): Effect<void, never, WorkflowEngine | WorkflowInstance>
// Activity.make({ name, success, error, execute }); withCompensation runs on later failure
```

```unison
-- Unison: durable storage typed by hash; evolution is by renaming
type db.v1.User = User Text
type db.v2.User = User Text Text
userTable = OrderedTable.named db "users-v2" Universal.ordering
-- "a stored value of a type won't update when your codebase's version of the type updates"
```

```csharp
// C#: the compensation lives in a catch
catch { from.RollbackTransaction(withdrawalTrxID); throw; }
```

| Option | Seen in | Step identity | Versioning |
| --- | --- | --- | --- |
| Library on the effect runtime (activities, `DurableClock`, compensation) | effect | Name + idempotency key | Not covered |
| Serialized continuations / values by hash | Unison | Hash | Version in the type name; "can't easily recover" mixed versions |
| Hand-written compensation | C# | n/a | n/a |
| Language construct the verifier understands | design.md [open question 15](../design.md#open-question-15-native-constructs-or-libraries) | Open | Open |
| Serializable continuations: an interaction suspended into a URL or form field and resumed on any server after a restart | Racket stateless servlets ([runtime §6.3](../languages/racket/runtime.md#63-stateless-servlets-serializable-continuations)) | The continuation itself, defunctionalized | None: "all serialized continuations will be obsolete" after any edit, "a feature, not an error" |
| Models of durable protocols, checked (crash recovery as part of the state machine) | Dafny IronFleet and VeriBetrKV, TLA+, P | n/a (specifications) | n/a |
| Durable jobs in a database: code by module name, arguments as JSON, at-least-once with retries and uniqueness, enqueued in the same transaction as other writes | Elixir Oban ([effects §8](../languages/elixir/effects.md#8-durable-execution-oban)) | Job id; uniqueness keys | Manual: `perform` changes are not versioned |
| The server's continuation stored in the page and resumed on the next request | Links resumption passing ([tiers §4](../languages/links/tiers.md#4-a-call-from-server-to-client-resumption-passing)) | IR variable ids | None: "we assume that the program itself is fixed over time" |
| Every request one serializable transaction, restarted on conflict; periodic and start-up `task`s | Ur/Web (§2.20) | The request | n/a |
| Generations: activation switches to a new one; rollback switches back (state in `/var` is not rolled back) | Nix ([effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation)) | Store path of the system closure | Old generations kept until GC |
| Atomic transaction instead of steps; upgrade as a hot-potato protocol (`authorize_upgrade` → `Upgrade` → `commit_upgrade`) | Move ([storage](../languages/move/storage.md#upgrades-and-compatibility)) | The transaction; no durable multi-step runs | Aptos: frozen struct layouts, add-only enum variants; Sui: old packages stay callable, so state carries a `version` field checked by hand |

Move has no durable workflows, but it is Batch A's evidence on the versioning half of this row: durable values whose types are frozen after publish, and a three-step upgrade that cannot be left half-finished because the ticket and receipt are hot potatoes. Nothing forces every function to check the stored version; Certora lists "Old package versions that still accept calls" as a missed property class.

Wing has none: no durable steps or sleeps; `cloud.OnDeploy` runs a closure on each deployment, and long work is handed to queues and `invokeAsync`.

Racket's servlets are the only production system in the set that persists whole continuations rather than named steps (Links, a research language, ships them in every server→client call). They give the durable-workflow shape with no step annotations, and they show the price of identity by syntax: any edit invalidates every suspended run, while effect/workflow's named activities and Unison's hashes each keep some runs alive across edits (analysis). Links' resumption passing is the same design used for every server→client call rather than for durability, and it shares the problem: nothing in the payload names the program version ([Links tiers §4.3](../languages/links/tiers.md#43-versions-and-redeploys)). Oban takes the opposite position from both: jobs name code by module and carry only JSON, so nothing is replayed and versioning is the author's job; its page contrasts it with effect `workflow`: "at-least-once job execution with retries and uniqueness, not a replayed journal of steps".

### 2.13 Testability: swapped handlers, virtual time, fault injection

```ts
// effect: TestClock advances only when told
const fiber = yield* Effect.sleep("5 minutes").pipe(Effect.map(Option.some),
  Effect.timeoutOrElse({ duration: "1 minute", orElse: () => Effect.succeed(Option.none<void>()) }),
  Effect.forkChild)
yield* TestClock.adjust("1 minute")
Random.next.pipe(Random.withSeed("myseed"))         // deterministic
```

```ship
// Ship: inside Std.Timer.Virtual.run an hour passes in microseconds
let fired = select { | v = never -> v == -1 | Std.Timer.after(Std.Time.Duration.hours(1)) -> true };
```

```unison
-- Unison: Remote.pure.run is an in-memory handler; another renders a run as a flowchart Doc
-- Random is handled by `splitmix 42`
```

```blood
// Blood (Real, std/sim_fs.blood): fault injection is std code. A caller implements this service
// beside `std.sim.Disk` and `std.sys.SimFs`; `std.sim.sim_fs_cut_sweep` runs `run` once, then replays
// a power loss before and after every mutating edge and reports the first edge whose `verify` fails
pub service std.sim.CutSweepTarget {
    fn setup() fails { std.sys.IoError };
    fn run() fails { std.sys.IoError };
    fn verify() -> bool fails { std.sys.IoError };
}
```

```text
// Blood (Real, blood test usage): seeds, property search with shrinking, replay tokens, a VM engine for fibers
[TARGET...] [-k TEXT] [--all-reaching] [--list] [--seeds START:COUNT | --search N|Ns | --replay TOKEN] [--engine vm|native|release|guarded] [--trace] [--timeout SEC|TEST=SEC]... [--show-output]
```

`std.sim.Disk` keeps a `live` tier (what reads see) and a `disk` tier (what a crash keeps). `std.sim.Env` bundles deterministic `Clock`, `Time`, `Sleep`, `Random` (driven by a `std.Tape`), `Fs`, `Net`, `Poll`, `Env`, `Stdio`, `Zone` and `Process` layers ([Blood effects](../languages/blood/effects.md#fault-injection-real), [tooling](../languages/blood/tooling.md#testing)). The home page's animated `open → wal → fsync → page → rename` demo is still only Claimed; the machinery behind it is Real.

```zig
// Zig: deliberately failing implementations: Io.failing, FailingAllocator
```

```text
// Wing (#6673, real error from `wing test` on the simulator): a missing grant fails locally, as IAM would in the cloud
Resource "root/env0/test:test preflight/Handler" does not have permission to perform operation "put" on resource "root/env0/Bucket".
```

| Technique | effect | Unison | Blood | Ship | Zig | Lean | Rattle | Wing |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Swap implementation | `provideService`, Layers | Handlers | `provide` | `provide` | Pass a value | Instances | — | Platform per target (`sim`, `tf-aws`) |
| Virtual time | `TestClock` | — | `std.r#test.FixedClock`, `NoSleep`; `SimSleep` parks a VM fiber on a virtual clock | `Timer.Virtual.run` | — | — | — | — |
| Seeded randomness | `withSeed` | `splitmix 42` | `Random` driven by a `std.Tape`; `--seeds`, `--search` shrinks to the shortest tape, `--replay TOKEN` | — | — | — | — | — |
| Fault injection | — | — | Crash-cut sweeps over a two-tier simulated disk (`sim_fs_cut_sweep`) in std | — | `Io.failing` | — | — | — |
| Schedule exploration | — | — | Seeded `DeterministicTasks` scheduler layer; `pkg/verify` model checking (`explore`, liveness under fairness, replayed shrunk schedules) | — | — | — | Lock levels | — |
| Proof over effects | — | — | — | — | — | `vcgen` | `io` clauses | — |

The same techniques across Batch A (split into a second table to keep the first readable):

| Technique | Koka | Effekt | OCaml 5 / OxCaml | Rust | Swift | Hylo | Vale | ATS | Move | SPARK |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Swap implementation | Handlers | Handlers (capabilities) | Handlers; Eio capabilities | Trait parameters | Task-locals, protocols | Givens | — | Local `implement` | — | — |
| Virtual time | — | — | — | — | — | — | — | — | — | — |
| Seeded randomness | — | — | — | — | — | — | — | — | — | — |
| Fault injection | — | — | — | — | — | — | — | — | — | — |
| Record and replay | — | — | — | — | — | — | Every FFI input recorded, replayed exactly (**Prototype**) | — | — | — |
| Schedule exploration | — | — | — | — | — | — | Multithreaded replay (**Design only**) | — | — (concurrency is the runtime's) | — (data races and ceilings proved instead, §2.8) |
| Proof over effects | Effect types as upper bounds (POPL 2017 Lemma 4b) | System C in Coq (effect safety) | — | — | — | — | — | — | `aborts_if`, `modifies`, `reads_of<f>` | `Global`, `Depends`, `Exceptional_Cases` proved |

A "—" means the language's pages do not cover it, not that no library exists. Vale's replay is the one new technique: record every value entering through FFI (time, files, network, C return values) and replay the run exactly. **(real, Vale "perfect-replayability-prototyped")**

```text
valec build ... --enable_replaying true
./main --vale_record recording.bin
./main --vale_replay recording.bin
```

It needs a language with no undefined behaviour and no nondeterminism outside FFI; Valen drops it ([Vale §6](../languages/vale/effects.md#6-perfect-replayability-prototype)).

Wing adds one technique the table has no row for: the simulator's RPC server checks every call against the permissions lifting recorded, so a test, itself an inflight closure that gets exactly the grants its body's calls produce, also checks lift qualification ([Wing phases §8](../languages/wing/phases.md#8-the-simulator), [§9](../languages/wing/phases.md#9-tests-are-inflight)). Each test runs in a fresh environment (`root/env0`, `root/env1`, …); on a real cloud that is a full `terraform apply`/`destroy`.

The same techniques across Batch B:

| Technique | Haskell | Racket | F* | Idris 2 | Agda | Rocq | Dafny | Cedar | TLA+ / Quint | P |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Swap implementation | Pure interpreters per effect (`runFileSystemPure`) | Parameters, units | Free-monad handlers (library) | Interface instances | — | ITree handlers | `replaceable module` | — | Choreo effect interpreters | Module binding to an abstraction |
| Virtual time | — | — | — | — | — | — | — | Time only via `context` | Integer clock variables | Timer machines that may fire at any point |
| Seeded randomness | QuickCheck | — | — | — | — | — | — | — | `quint run` seeds; `mbt::nondetPicks` | Checker-controlled `choose`, `$`; `machine.TryRandom` in foreign code |
| Fault injection | — | — | — | — | — | — | — | — | Crashes as actions; Byzantine soup pre-populated | Failure-injector machines; lossy sends from `$` |
| Record and replay | — | — | — | — | — | — | — | — | ITF traces with the action taken and each pick | `.schedule` files |
| Schedule exploration | — | — | — | — | — | Schedulers as handlers (examples) | — | — | TLC, Apalache, Quint simulator | PChecker strategies, PEx exhaustive |
| Checking production logs | — | — | — | — | — | — | — | — | Trace validation (CCF in CI) | PObserve |
| Proof over effects | — | — | Pulse `stt`; `reify` to a pure function | — | Hefty algebras, Cubical free monads (research) | `≈`, Iris WPs | Frames, IronFleet refinement | Lean theorems over a pure evaluator | TLAPS; Quint via Lean (Veil) | PVerifier (UCLID5) |

The same techniques across Batch C:

| Technique | Flix | Links | PureScript | Elixir | Ur/Web | Julia | Terra | Nix | CUE |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Swap implementation | Handlers; default handlers replaced by explicit ones; stdlib `withInMemoryFS`, `withMemoryOverlay`, `withDryRun` | Handlers (not for built-ins: "a handler cannot intercept I/O for testing") | `Run` pure interpreters (`runDinnerPure`); mtl instances | — | — | Scoped values | — | `callPackage` overrides | `@tag` injection |
| Virtual time | — | — | — | — | — | — | — | Clock disabled in pure mode | — |
| Seeded randomness | `Random.runWithSeed` (removes `Random` "without introducing `IO`") | — | — | — | — | — | — | — | — |
| Fault injection | — | — | — | — | — | — | — | — | — |
| Record and replay | — | — | — | — | — | — | — | Pure evaluation is repeatable by construction (hash-pinned inputs) | Evaluations are "repeatable" |
| Schedule exploration | — | — | — | Concuerror ([verification](../languages/elixir/verification.md)) | — | — | — | — | — |
| Proof over effects | System F<:BE in Rocq (OOPSLA 2025) | Paper proofs per calculus, not mechanised | — | — | — | — | — | — | — |

P's environment models are the closest relative of Blood's simulation layers and of the `S3Sim.failAt(fault)` idea in [design.md §10](../design.md#10-verification-engines), with one difference the P page names: "in P the fault model is a *machine* in the closed system, not a handler wrapped around code" ([P effects](../languages/p/effects.md#failures-timers-and-networks-are-machines)). Replay holds only while every nondeterministic choice goes through the checker, and "Nothing enforces these rules: a foreign function that calls `System.Random` or reads a clock breaks replay without any error". Quint's `run` declarations add scenarios as programs over actions (`init.then(preparation("p1")).then(...)`), which the verifier also accepts as witnesses, because "counterexamples produced by TLC and Apalache are not first-class TLA+ citizens" ([TLA+ effects](../languages/tla/effects.md#combining-actions-all-any-then)).

### 2.14 Bounding what code may do

```ts
// Alchemy Domain: R as an upper bound; decide may require only what middleware provides
| Effect.Effect<ReadonlyArray<InstanceOf<C["events"][number]>>, InstanceOf<C["rejects"][number]>, Command.ContextOf<C>>
```

```ship
// Ship: forbid transitively; comptime has a closed row
fn mix_checksum(acc: Int, byte_val: Int): Int forbid [Std.Effect.GC] = ...
;> a `comptime` may perform Std.Asset.Build.Service, Std.Build.Service, Std.Codebase.Read.Service and
;> Std.Files.Read.Service, but `Std.Console.Service.print("hi")` performs Std.Console.Service
```

```scala
// Scala 3: bounded capability parameters
def runSecure[C^ <: {trusted}](block: () ->{C} Unit): Unit
```

```rattle
// Rattle: limits name syscall-table rows; "a ban on write leaves writev and pwrite64"
fn parse(byte: u8) -> u8
    spec { λ run. partial (λ _ _. all_but system_calls) (λ _ _. ⊤) run (λ _ _ _. ⊤) }
```

```unison
-- Unison: capability by reflection, independent of the type
validateSandboxed [termLink putBytes.impl, termLink std] v   -- Right [] : allowed
```

```csharp
// .NET: [RequiresUnreferencedCode] / [RequiresDynamicCode] "bubble to every caller" as warnings
```

```wing
// Wing (tests/valid/explicit_lift_qualification.test.w, abridged): the allow-list is inferred;
// a lift block names it where inference cannot see the receiver
class Foo {
  pub inflight mehtod() {
    lift { bucket1: [delete, put, list], bucket2: [put] } {
      let b1 = bucket1;              // an inflight variable holding a preflight object
      b1.put("k2", "value2");        // no error inside the block
    }
  }
}
// and the phase bounds both directions: `inflight () => { new cloud.Bucket(); }`
// error: Cannot create preflight class "Bucket" in inflight phase
```

```text
// Effekt (real, examples/neg/global_caps_captures.check): a parameter that demands a capture-free box
[error] examples/neg/global_caps_captures.effekt:12:7: Not allowed {time, console} [typer]
12        box { () => time.now(); console.myprintln("world!")  } // ERROR Not allowed {time, console}
```

```text
// SPARK (real, ug__data_initialization/test.out): touching a global outside the declared contract
 high: "G3" is not an input in the Global contract of subprogram "Call_Proc" at data_initialization.ads:20
      + either make "G3" an input in the Global contract or initialize it before use
```

```move
// Move (real, Aptos Move Book "Compositional Specifications"): frames declared per callback parameter,
// and the compiler checks closures passed in against them
spec apply_mixed {
    pragma opaque;
    modifies Data[x];
    reads_of<f> Config;
    modifies_of<f>(a: address) Data[a];
}
// error: function argument accesses resource `Config`
//        which is not declared in `modifies_of`/`reads_of` for `f`
```

```text
// Quint (real, ADR004): a mode bounds the inferred effects of a definition
test.qnt:4:3 - error: [QNT200] def operators may only read state variables, but operator `bar` updates variables 'x'. Use action instead.
4:   def bar(y) = x' = y
```

```text
// P (real, DefaultTranslationErrorHandler.cs templates): specification monitors may not act on the system
'$', '$$', 'this', 'new', 'send', 'announce', 'receive', and 'pop' are not allowed in spec monitor '{monitor}'
function '{f}' is non-deterministic or has side effects (new/send/receive/announce); cannot be called from spec monitor '{monitor}'
```

```flix
// Flix (real, ICFP 2023 §4.5): exclusion gives upper bounds and disjointness, from 59 "must not"
// rules found in callback documentation
def hof(f: a -> Unit \ {(StdOut + StdErr) - ef})          // f may write stdout and/or stderr, nothing else
def par(x: a, f: a -> b \ ef1, g: a -> b \ {ef2 - ef1})    // f and g share no effect
```

```text
// Ur/Web (real error text, mailing list): links are GET and may not have side effects
A handler (URI prefix "PikadayPage/main") accessible via GET could cause side effects
```

```text
// Nix (real, pure-eval setting doc): a whole evaluation bounded to hash-pinned inputs
Restrict file system and network access to files specified by cryptographic hash
Disable impure constants: builtins.currentSystem, builtins.currentTime, builtins.nixPath, builtins.storePath
```

```dafny
// Dafny (sketch, dafny/effects.md §1): with --track-print-effects, printing is an annotated effect
method {:print} Log(s: string) { print s, "\n"; }
method Quiet() { Log("x"); }     // error under --track-print-effects
```

| Option | Seen in | Allow-list or deny-list |
| --- | --- | --- |
| Row as upper bound | effect (`R`), Unison (deploy row), Ship (`Stream(effects [BoardRegion.Patch])`) | Allow |
| `forbid [...]` transitive | Ship | Deny |
| Closed row per phase (`comptime`) | Ship | Allow |
| Bounded capability parameters | Scala 3 | Allow |
| Syscall limits + per-module allowances | Rattle | Allow ("list what is allowed, not what is banned") |
| Reachability walk of code | Unison `validateSandboxed` | Allow-list |
| Attributes that propagate as warnings | .NET trimming/AOT, C# 15 unsafe | Mark |
| Ops inferred from call sites, explicit `lift {obj: [ops]}` where inference fails | Wing | Allow (computed per closure) |
| Two-valued phase: no infrastructure at runtime, no runtime calls at deploy | Wing | Deny across the phase boundary |
| Capabilities granted per dependency in the package manifest (`caps: [.Fs, .Net, …]`, `ffi.symbols`); transitive deps get `caps: []`; `.Unsafe` ungrantable | Blood ([effects](../languages/blood/effects.md#capabilities-in-the-package-manifest-real)) | Allow, per package, on top of per-function `needs` |
| Root may need only host-supplied `extern service`s; forks reach only `shareable` ones | Blood | Allow |
| Closed row as an upper bound, proved ("effect types cannot be discarded (except through handlers)") | Koka | Allow |
| Capture set demanded by a parameter (`f: () => Unit at {}`), checked on boxes | Effekt | Allow (per closure) |
| Every global object with a mode (`Input`/`Output`/`In_Out`/`Proof_In`), generated and checked; abstract state for groups; `Modifies` for parts (SPARK 27) | SPARK ([effects](../languages/spark/effects.md#global-data-effects-as-a-checked-list)) | Allow, per object and direction |
| Information flow per output (`Depends`) | SPARK | Allow (which inputs may reach which outputs) |
| Frames per callback parameter (`reads_of<f>`, `modifies_of<f>`), checked against closures | Move (Aptos 2.4) | Allow |
| Fixed four-effect set; `:<>` pure and total | ATS | Allow |
| One bit: may perform effects handled further up (`yielding`); `portable`, `contended`, `stateless` modes | OxCaml | Allow (coarse) |
| `unsafe` as a scoped proof obligation; `const fn` | Rust | Mark |
| Isolation domains and `Sendable` | Swift | Allow (per domain) |
| Mutated paths on the signature (`mut(self)`); "this call changes an outside group, but function does not declare a mut effect for it" | Valen ([successor](../languages/vale/successor.md#one-kind-of-reference-mutability-lives-on-the-function)) | Allow (per path) |
| Declared input objects per transaction | Move (Sui) | Allow (per object) |
| Modes with inferred `Read[vars]`/`Update[vars]`; each state variable assigned at most once per step | Quint ([type-system](../languages/tla/type-system.md#quint-modes-are-an-effect-system)) | Allow (per state variable and direction) |
| A context-restricted statement set: monitors may not send, create, receive or choose; value-returning functions may not change state | P | Allow (per context) |
| `reads`/`modifies` frames per object; `{:concurrent}` ⇔ empty frames; `{:print}` and `--enforce-determinism` as flags | Dafny | Allow (per heap object) |
| A transaction type that admits only `TVar` effects (`STM a`) | Haskell | Allow (fixed) |
| A label lattice: a `Tot` computation can depend only on `Tot`; `GTot` code is erased | F* | Allow (coarse) |
| `--safe` forbids the escape pragmas per module; totality is the only enforced discipline | Agda | Deny (per module) |
| A whole sublanguage with no effects at all, so time and identity arrive only through an explicit context | Cedar | Nothing to allow |
| Custodians with memory limits; `racket/sandbox` combines custodians, inspectors and security guards | Racket | Allow (run time) |
| Effect exclusion `ef - X`, upper bounds `{(A + B) - ef}`, disjointness `{ef2 - ef1}` in the same algebra as handling | Flix ([effects §4](../languages/flix/effects.md#effect-exclusion)) | Deny (exclusion) and allow (upper bound), in types |
| A spawned thread keeps only primitive effects and `Global` | Flix | Allow (fixed) |
| Security contexts per dependency (`paranoid` forbids `IO`, Java and casts; `plain` forbids Java and casts); a lock file of every dependency's effect signatures | Flix (§2.17) | Allow, per package, checked |
| Run-time narrowing middleware (`withAllowList`, `withChroot`, `withReadOnly`); the type still says `FileSystem` | Flix | Allow (run time) |
| Absence in the row (`Choose-`); tame arrows (`->`) for code that may become SQL | Links | Deny (absence); allow (tame = runnable in the database) |
| GET handlers may not have side effects; sidedness (server-only, client-only primitives) checked by whole-program analysis | Ur/Web | Deny, after type checking |
| Pure evaluation mode: reads only hash-pinned files, no clock, no environment; IFD forbidden in CI (`allow-import-from-derivation = false`) | Nix | Allow (per evaluation) |
| `_tool.cue` files: effects only in `cue cmd`; the loader excludes them otherwise | CUE | Allow (per file kind) |
| Unchecked assertions (`@assume_effects`) | Julia | Mark (trusted; undefined behaviour if wrong) |

### 2.15 Effects and verification

```lean
-- Lean: Hoare triples over any monad with a WP instance
@[spec] theorem better_double_spec {Q : Unit → Nat → Prop} :
    ⦃ fun s => Q () (2 * s) ⦄ double ⦃ Q ⦄
-- IO itself: "essentially black boxes… not amenable to verification"
```

```rattle
// Rattle: IO as a log of exchanges; always holds after every syscall
#[never_panics]
fn main() -> u8
    always io { specs.Own specs.Copying io.log }
    ensures io { specs.Exits result (specs.all_calls io.log) }
```

```python
# Bend 2: a proof that depends on foreign code fails the gate
def Clock.now() -> IO(U32):
  import "./clock.c"
  import "./clock.js"
```

Wing has no prover; its nearest check is the simulator enforcing inferred grants (§2.13).

```ada
-- SPARK (real, ug__swap_bad_depends; first line of each message): flow analysis checks Depends
-- with no values, before any proof
procedure Swap_Bad_Depends (X, Y : in out Integer) with
  Depends => (X => Y, Y => X)
is begin X := Y; Y := X; end Swap_Bad_Depends;
--  medium: missing dependency "null => X"
--  medium: missing self-dependency "Y => Y"
--  medium: incorrect dependency "Y => X"
```

```move
// Move (real, Aptos Move Book "Compositional Specifications"): a higher-order function's spec
// quotes its argument's contract
spec apply_seq {
    let y = result_of<f>(x);
    requires requires_of<f>(x) && requires_of<f>(y);
    aborts_if aborts_of<f>(x) || aborts_of<f>(y);
    ensures result == result_of<f>(y);
}
```

SPARK splits the work the way its page suggests for IAM inference: a value-free flow pass decides *which* state is touched and how (`Global`, `Depends`, initialization; the "bronze" level), and the prover decides *what* values (no run-time errors, postconditions; "silver" and up) ([SPARK levels](../languages/spark/levels.md#the-ladder)). Termination and abrupt exit are contract aspects too (`Always_Terminates`, `Program_Exit`), so a SPARK procedure's signature states reads, writes, flows, normal result, each exception's result, exit, and termination.

Batch B adds the two clearest answers to "what does a handler mean to a prover?". Rocq's interaction trees make an effectful, possibly non-terminating program a coinductive tree of requests; a handler is a function `E ~> itree F`, `interp` folds it, and equivalence up to silent steps (`≈`) is the equational theory in which handler laws are proved. The programs stay executable. **(real, InteractionTrees `examples/ReadmeExample.v`)**

```coq
Definition echo : itree inputE nat
  := x <- trigger Input ;;
     Ret x.

Definition handler {E} (n : nat)
  : inputE ~> itree E
  := fun _ e => match e with
                | Input => Ret n
                end.

Theorem echoed_id : forall n, echoed n ≈ Ret n.
Proof.
  intros n. unfold echoed, echo.
  rewrite interp_bind. rewrite interp_trigger. cbn.
  rewrite bind_ret_l. rewrite interp_ret. reflexivity.
Qed.
```

The gap is at the edge: an extracted tree is run by a hand-written OCaml loop that answers events through `Obj.magic`, so "if it implements the event's meaning differently from the handler that was verified, the proof says nothing about the run" ([Rocq §5](../languages/rocq/effects.md#5-running-interaction-trees)). Agda's postulated `IO` is the extreme form: "Nothing can be proved about an `IO` program beyond its type" ([Agda §1](../languages/agda/effects.md#1-io-is-a-postulate)).

F* is the other answer: effects are monads whose meaning is fixed, so `reify` turns an effectful computation back into a pure function the prover can unfold. For ten years each computation type also carried a weakest-precondition transformer; in August 2026 F* removed effect indices altogether, keeping pre- and postconditions as an implicit binder and a result refinement. **(real, F* `doc/ref/simplified_effect_system.md` §1)**

```
Before this change, `PURE`, `GHOST` and `DIV` were the primitive effects, each
indexed by a weakest-precondition transformer; `Tot` and `GTot` were
abbreviations of them; *and* `comp'` had dedicated `Total`/`GTotal`
constructors. One concept had three representations, and roughly 140 hardwired
`lident` comparisons existed to keep them in step.
...
The point of the exercise is that arrow types can no longer be compared without
comparing their specifications, because the specification is part of the type in
the ordinary way: a binder and a refinement.
```

The F* page tabulates what the choice costs: monadic effects suit verification (one meaning per action, specs compose by `bind`, extraction needs no continuation runtime), and give up "everything handlers are good at: swapping an interpretation (a test handler versus production), effect rows inferred from code, and generic code over effects" ([F* §8](../languages/fstar/effects.md#8-monads-versus-handlers)). Dafny's IronFleet shows verification of effectful event loops without either: a trusted main loop records every I/O event in a ghost journal and asserts a reduction obligation on each step. **(real, IronFleet Figure 8)**

```dafny
method Main() {
  var s := ImplInit();
  while (true)
    invariant ImplInvariant(s);
  {
    ghost var journal_old := get_event_journal();
    ghost var ios_performed:seq<IoEvent>;
    s, ios_performed := ImplNext(s);
    assert get_event_journal() == journal_old + ios_performed;
    assert ReductionObligation(ios_performed);
  }
}
```

| Option | Seen in | What the prover sees |
| --- | --- | --- |
| WP semantics per monad, `@[spec]` lemmas | Lean `vcgen` | Pure VCs; `IO` opaque |
| Trace of request/reply exchanges | Rattle | Every syscall; no handlers |
| Opaque foreign effects | Bend 2 | Nothing; proof fails |
| Sequential subset of a fiber runtime | Alchemy's `crates/symbolic` today | "only a sequential subset modeled" |
| Handlers as models (`S3Model`) | design.md §7.4 (leaning) | The handler's code |
| Model checking a state-machine model, then checking real code's conformance to it, over the same `Tape` as property tests | Blood `pkg/verify` (verdicts `Proved` / `Bounded` / `Sampled` / `Violated` / `Unknown`) | The model, explored breadth-first with liveness under fairness; not the effects of arbitrary code |
| Effect types as proved upper bounds; `total` as a specification | Koka (MSFP 2014 theorems for `exn`, `st`, `div`; POPL 2017 Lemma 4b) | Nothing per value; the row is the spec. `pretend-decreasing` in the handler runtime is trusted |
| A mechanized core calculus for effect safety | Effekt (System C in Coq: preservation, progress) | The calculus, not the compiler or inference; open soundness bug #1176 in the implementation |
| Flow analysis (`Global`, `Depends`) then deductive proof (`Post`, `Exceptional_Cases`) | SPARK | Every global read/write and flow; external state through volatile flags (`Async_Writers`, `Effective_Writes`) |
| `aborts_if` biconditional, `modifies` frames, behavioral predicates for function values | Move Prover | Storage as values (ownership removes references); closures' contracts via `result_of<f>`/`aborts_of<f>` |
| Interaction trees: handlers as folds, `≈` as the equational theory, executable; Iris WPs for embedded languages | Rocq | The model; the extraction driver is outside the proof |
| Postulated `IO`; totality as the only enforced discipline; coinductive `IO` with one `NON_TERMINATING` `run` | Agda | Nothing about `IO`; pure functions as theorems |
| Fixed-meaning monadic effects with `reify`; specs as ordinary types since Aug 2026 (WP indices before); Pulse `stt pre post` in separation logic | F* | Pure functions (via `reify`); separation-logic triples; `Ex` code only for partial correctness |
| Frames on functions and methods; `decreases *` as contagious divergence; ghost I/O journals and reduction (IronFleet) | Dafny | Heap reads and writes as SMT frames; I/O only as ghost history |
| Actions as relations, refinement as implication, fairness as an assumption | TLA+ / Quint | The model, not the code ("How do we know that the executable code correctly implements the verified design? The answer is that we don't") |
| Observer monitors with `hot` states for liveness; models proved by induction (PVerifier) | P | Sends and announces, not receives; a PVerifier model is "a *different* program" |
| A pure, terminating evaluator in Lean's `Except` | Cedar | Everything: there are no effects |
| Linear world token, `Path`, linear protocols | Idris 2 | Sequencing and protocol order, not which effects happen |
| None for effects; the zoo programs as ready-made acceptance tests for handler semantics | Haskell | — |
| An inferred effect lattice used by the optimizer (`:consistent`, `:effect_free`, `:nothrow`, `:terminates`, `:notaskstate`, `:inaccessiblememonly`, `:noub`, `reset_safe`); `:foldable` calls run at compile time, `:removable` ones are deleted | Julia ([effects §5](../languages/julia/effects.md#5-the-compilers-effect-analysis)) | Flow-insensitive bits per call; overrides by `@assume_effects` are trusted |
| A fixed effect classification inside the optimizer (`WritePage`, `ReadDb`, `WriteDb`, unknown) deciding which calls commute | Ur/Web ([effects §9](../languages/urweb/effects.md#9-effect-classification-inside-the-compiler)) | Commutation for code motion and fusion; FFI functions must be declared `effectful` or `benignEffectful` |
| A calculus for set-formula effects mechanized in Rocq (System F<:BE, OOPSLA 2025); earlier papers' proofs on paper | Flix | The calculus, not the compiler |
| A core calculus per feature (handlers, CPS, session exceptions, control-flow linearity) with paper proofs | Links | The calculi; none mechanized or checked against the OCaml implementation |
| TLA+ model of the inter-node link protocol (OTP 23.3); Concuerror for schedules | Elixir / Erlang | The protocol and test schedules, not user code |
| None | Rust, Swift, Hylo, Vale, OCaml 5 / OxCaml (Modal Effect Types is research), ATS (proofs about values, not effects), Racket (contracts are run-time checks; Rosette is covered in [perspectives/verification](verification.md)), PureScript, Terra, Nix, CUE | — |

Batch C brings the reverse direction: effects inferred for the optimizer rather than declared for the prover. Julia's bits have precise definitions (":consistent" asserts that for egal inputs "the manner of termination … will always be the same"; allocation, elapsed time and GC are "explicitly not semantically visible") and its page maps each to a declared counterpart: `consistent + effect_free + terminates` to a pure total function, `nothrow` to an empty error row, `notaskstate` to "no `Random`/`Clock`/fiber-local requirements", `inaccessiblememonly` to an `ST`-style region, `reset_safe` to "safe to interrupt and replay". Its overview asks whether one analysis should serve optimization and semantics ([Julia questions](../languages/julia/assessment.md#questions-it-raises)). (analysis) A typed effect system already holds most of that information; Julia shows which bits an optimizer wants from it, and that an unchecked override (`@assume_effects`, "Improper use of this macro causes undefined behavior") is the escape hatch a verified language would turn into a proof obligation.

### 2.16 Phases and inferred permissions: Wing

Wing has no effect system, but two of its mechanisms act like one: a two-valued colour on every function, and a per-closure permission set the compiler infers. Details: [Wing effects §3](../languages/wing/effects.md#3-phases-as-a-coarse-colour), [§6](../languages/wing/effects.md#6-permissions-as-an-inferred-effect), [Wing phases](../languages/wing/phases.md).

**The phase is a colour.** A call is allowed only within one phase; a compiler-internal `Independent` phase covers structs, enums, primitives and `log`/`assert`, but users can't declare it.

```rust
// Wing compiler (packages/@winglang/wingc/src/ast.rs)
pub enum Phase { Inflight, Preflight, Independent }

impl Phase {
	pub fn can_call_to(&self, to: &Phase) -> bool {
		match to {
			Phase::Independent => true,
			Phase::Inflight | Phase::Preflight => to == self,
		}
	}
}
```

| Colour system | Values | Where in the type | Polymorphic | What it rules out |
| --- | --- | --- | --- | --- |
| Wing phase | preflight, inflight | Every function, method, field, class | No (`unphased` rejected, #435) | Infrastructure created at runtime; runtime calls at deploy; reassigning captured values |
| Alchemy `RuntimeContext` | Requires it or not | `R` of the inner Effect a binding returns | Yes: code not requiring it runs in both | Running runtime-only effects where `RuntimeContext` is absent |
| Blood `suspends` | May pause the task or not | Each service operation (reflected as `OpSig.suspends`) | n/a (a colour on ops, not functions) | An op whose body pauses without saying so; an `extern` op that suspends |
| Effect rows (Unison, Ship, [design.md §7.1](../design.md#71-rows)) | Sets of operations | Every arrow | Row variables | Any operation not in the row |
| Rust `async`, `const`, `unsafe`, `-> Result`, nightly `gen` | One bit each | Function signature | No (keyword generics abandoned; only const traits survive, nightly) | Calling async from sync without an executor; non-const calls at compile time; unchecked preconditions |
| Swift `throws(E)`, `async` | Thrown type; may suspend or not | Function type, marked at call sites (`try`, `await`) | `throws`: yes (generic `E`, `Never`); `async`: no (`reasync` never proposed; SE-0533 macro rejected 2026) | Unmarked throwing or suspending calls; sync code calling async (no `runBlocking`) |
| OxCaml `yielding` | May perform effects handled in the parent stack, or not | Mode on every value, inferred within a file | Mode variables Alpha | A `yielding` closure where `unyielding` is required |
| Hylo (**Specified**) | None: stackful `spawn`/`await` | — | n/a | Nothing; the cost moves to a stack per in-flight task and a hard JS story |
| Links locations | `client`, `server`, unannotated (both) | The IR, not the type ("location attributes are hints that are used at run-time") | Unannotated functions run wherever their caller runs | Nothing statically: a server call from the client becomes an RPC; a DOM call on the server fails at run time (`ForbiddenClientCall`) |
| Links `wild` | Tame (`->`) or wild (`~>`) | Every arrow, as an effect label | Row variables | Running wild code inside a database query |
| Ur/Web sidedness | Server, client, both, neither | Nowhere: computed by whole-program analysis (`Rpcify`, `Sidecheck`) | Unannotated code runs on either side | Server code calling client primitives and vice versa, after type checking |
| Nix stages | Evaluation, build, activation | Nowhere: the language is all evaluation; builders are strings | n/a | Effects during evaluation (pure mode); network in non-fixed-output builds (sandbox) |
| CUE files | Ordinary vs `_tool.cue` | The file name | n/a | Effects outside `cue cmd` |

Rust and Swift are the evidence for what colours without effect polymorphism cost: every colour splits APIs in two (sync and async crates; `async` and sync overloads), and both projects tried and failed to retrofit polymorphism (Rust's 2022 keyword-generics initiative, of which "the only surviving part is const traits"; Swift's `reasync`, where "the design is easy … but a decent implementation in the compiler is a bunch of work"). Rust's page concludes that one effect system "must be designed in from the start" ([Rust options](../languages/rust/effects.md#what-a-new-language-could-take-options), [Swift §9](../languages/swift/effects.md#9-effects-as-function-colours)). Hylo avoids the `async` colour with stackful coroutines; its own roadmap floats "stackful by default, with stack information surfaced in the type system so the compiler can generate stackless code where possible".

Wing's colour says nothing about what inflight code does: it may make any HTTP call, read files, or run `extern` JS, and none of that shows in its type or its policy.

Changed with Ur/Web: the case for putting sidedness in the type now has user evidence. Ur/Web chose analysis to avoid type complexity, and the POPL 2015 paper reports the result as "the most mentioned pain point": "we were worried that it would be too complex to extend the type system to track such constraints, tagging monadic computation types with sidedness information. However, the approach we adopted instead, with ad-hoc static analysis on whole programs at compile time, leads to error messages that confuse even experienced Ur/Web programmers" ([Ur/Web typed-web §10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets)). The optimizer could also move server-only work into client code by inlining, which "can make valid programs invalid". Links keeps locations out of types too and finds mistakes at run time; the typed and polymorphic RPC calculi (Choi, Cheney, Fowler, Lindley) put locations in function types with monomorphizing slicing but are not implemented in Links. Ur/Web's own question is whether "server", "client", "deploy" are effect labels in the row and `rpc` a handler that removes `Server` from a client computation ([Ur/Web question 4](../languages/urweb/assessment.md#questions-it-raises)). Links also separates **where** code runs at one time, where Wing and Alchemy separate **when** ([Links tiers §12](../languages/links/tiers.md#12-comparisons)).

**Permissions are an inferred effect set.** For each closure the compiler emits, per method, the lifted objects and the operations called on them:

```js
// generated (capture_resource_and_data.test.w snapshot)
get _liftMap() {
  return ({
    "handle": [
      [data, ["size"]],
      [queue, ["push"]],
      [res, [].concat(["put"], ["get"])],
    ],
    "$inflight_init": [ [data, []], [queue, []], [res, []] ],
  });
}
```

At synthesis `collectLifts` follows `_liftMap` transitively from the host's `handle`, and each object's `onLift(host, ops)` turns its op list into IAM statements and environment variables. The op → IAM mapping is a hand-written table per resource per cloud (`calculateQueuePermissions`: `push` → `sqs:SendMessage`), not checked against the SDK calls inside the client ([Wing phases §6.5](../languages/wing/phases.md#65-onlift-from-operations-to-iam-and-environment)).

| Property | Wing's inferred set | Effect rows ([design.md §11.2](../design.md#112-iam-from-effect-rows)) | Alchemy bindings ([TS §16](../languages/typescript-effect/effects.md#a-bindingservice)) |
| --- | --- | --- | --- |
| Where it lives | Generated `_liftMap`, outside the types | Function types | The `Binding.Service`s yielded in Construction, recorded on the Stack |
| How it is computed | Syntactic: the receiver must be a preflight reference at the call site | Type inference with row unification | By running Construction (`host.bind` calls) |
| Granularity | Object × method name | Operation × refined resource argument | Object × binding (one binding may grant several IAM actions) |
| Through variables, parameters, collections | Lost: compile error, or a `lift` block | Preserved | Preserved (clients are values) |
| Through interfaces | Lost silently: runtime permission error (#6673) | Preserved if the interface carries the row | Preserved |
| Unused capability | Never granted | Never inferred | Granted if bound, even if never called |
| Arbitrary I/O | Not covered | Covered if every builtin is an operation | Not covered |
| Enforced at run time | Simulator on every RPC call; IAM in the cloud | n/a | IAM in the cloud; `CapabilityGraph` policy checks per tool call ([Wing phases §11.1](../languages/wing/phases.md#111-mechanism-by-mechanism)) |

Where the inference gives up, or is unsound:

| Case | Behaviour | Evidence |
| --- | --- | --- |
| Receiver reached through a variable (`let b = this.bucket; b.put(…)`), a parameter, `if let`, or a collection element | Gives up: `references an unknown preflight object, can't qualify its capabilities` | `resource_captures.test.w`, #7037, #5636 |
| Collection of resources captured whole | Gives up on the items: "we can't calculate what ops to put for the collection items" | `sdk/src/core/lifting.ts` |
| Call through an inflight interface implemented by a preflight class | **Unsound**: compiles, grants nothing, fails at run time with a permission error | #6673 |
| Body of `lift { b: [put] } { … }` | Op names checked against the object; the body is not, so a missing grant fails at run time | concepts doc, [Wing phases §6.7](../languages/wing/phases.md#67-explicit-lift-blocks) |
| Op → IAM table | Trusted, hand-written; least privilege on `tf-azure`/`tf-gcp` is an open issue | `shared-aws/permissions.ts`, #5598 |
| I/O outside lifted objects (HTTP, files, `util.exec`, `extern` JS) | Not accounted at all; `extern` code cannot use lifted resources | #76 |

Wing's set is finer than Unison Cloud's one deploy row (per closure, per object, per method) and needs no annotation, which is what the requirement "IAM inferred, least privilege guaranteed" asks for. It stops being a guarantee at the first abstraction step. Alchemy's bindings sit at the other end: abstraction over clients is free, but the action list is declared by the binding author and a bound-but-unused capability is still granted. [Wing phases §11.4](../languages/wing/phases.md#114-where-each-model-puts-the-hard-part) states the option that sits between them: carry operations in the client's type, so they survive parameters and interfaces, and compute the policy from the closure's row rather than from call-site syntax.

Changed with Cedar: the op → IAM table is no longer only something Wing and Alchemy write by hand. AWS publishes the Service Authorization Reference as JSON mapping SDK operations to authorized actions, resource ARN formats and condition keys, and IAM Policy Autopilot (2025) derives policies from SDK calls with it; §2.17 covers what that data does and does not settle ([Cedar aws-iam §6](../languages/cedar/aws-iam.md#6-the-service-authorization-reference-as-data)).

### 2.17 Resource lists, capture sets and frames as permission sets (added with Batch A)

Four Batch A mechanisms compute or check "which resources may this code touch, and how", which is the input least-privilege IAM needs ([design.md §11.2](../design.md#112-iam-from-effect-rows)). None of them derives a cloud policy; each supplies a different part of the shape.

SPARK's `Global` is a per-object, per-direction list, generated from bodies and checked when written; `Proof_In` marks state read only by contracts, which maps to "needed only by the verifier, grant nothing" ([SPARK what to take](../languages/spark/effects.md#what-to-take-options)). Abstract state gives a public name to a group of private resources, with rules for how the coarse permission relates to the fine ones (an abstract `Output` must write *all* constituents, an abstract `Input` read at least one). **(real, SPARK UG "Data Dependencies", "Printing Generated Globals")**

```ada
function Get_Sum return Integer with
  Global => (Input => (X, Y, Z));
```

```text
Generated contracts for Gen_Ada_Global.Set_Global_Twice
   Global =>
      In_Out =>
         V
```

Volatile external state gives the vocabulary for a call to another system: `Async_Writers` (two reads may differ), `Effective_Writes` (every write acts, even if overwritten), `Effective_Reads` (reading consumes, so the object must be `In_Out`) ([SPARK external state](../languages/spark/effects.md#volatile-and-external-state)).

Effekt computes, with no annotation, the set of handler instances a boxed closure holds. Its own page says the type machinery is there and the policy derivation is not: `io` covers every system call, so per-resource authority needs capabilities indexed by resource as library interfaces ([Effekt §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit)). Koka's scoped and named effects show the indexing in types (`file<s>`, `ev<file<s>>`), but its built-in I/O labels (`net`, `fsys`) are unparameterized ([Koka question 4](../languages/koka/effects.md#19-questions-it-raises)). Move checks frames for callbacks (`reads_of<f>`, `modifies_of<f>(a) Data[a]`) and Sui transactions declare their input objects up front, a declared read/write set that the runtime schedules on.

| Property | Wing `_liftMap` (§2.16) | SPARK `Global` | Effekt capture sets | Koka rows | Move frames / Sui inputs |
| --- | --- | --- | --- | --- | --- |
| Granularity | Object × method | Object (or abstract group) × mode; `Modifies` down to fields under a guard | Handler instance | Effect label; named instance for scoped effects | Resource type at an address (`Data[a]`); object |
| Read vs write | Per method name | `Input`/`Output`/`In_Out`/`Proof_In` | No | `read<h>`/`write<h>` for heaps only | `reads_of` vs `modifies_of` |
| Inferred | Yes, syntactically | Yes, from SPARK bodies; coarse from non-SPARK ones (`__HEAP`, all writes `In_Out`) | Yes | Yes | Aptos: spec inference (2026); Sui: declared by the transaction |
| Through parameters and higher-order code | Lost | None: access-to-subprogram may not touch globals (except `Higher_Order_Specialization`) | Preserved: contextual for blocks, explicit in boxes | Preserved: row variables | Preserved: frames per callback parameter |
| Information flow | No | `Depends` | No | No | No |
| Unused capability | Never granted | Never listed when generated | Never captured | Never inferred | Declared sets may be wider than use (Sui) |

(analysis) SPARK supplies the directionality and the grouping, Effekt and Koka the inference through higher-order code, Move the frames on callbacks; none supplies the resource-to-cloud-action mapping, which Wing writes by hand per resource and Alchemy per binding. SPARK's page asks the matching ladder question: bronze = rows inferred and checked, silver = every access proved within declared ARNs, gold = least privilege proved ([SPARK levels questions](../languages/spark/levels.md#questions-it-raises)).

Batch B adds two more read/write sets and, through Cedar, the other end of the pipeline. Dafny's frames name heap objects per function and method, function values carry theirs (`f.reads`), and an empty frame is exactly the condition for `{:concurrent}`. Quint's effect system infers, per definition, which state variables are read and which updated, with effect variables for higher-order operators, and keeps it separate from types ("there's no evidence of a need to correlate both systems").

| Property | Dafny frames | Quint modes (ADR004) |
| --- | --- | --- |
| Granularity | Heap object (often a ghost `Repr: set<object>`) | State variable |
| Read vs write | `reads` vs `modifies` | `Read[vars]` vs `Update[vars]` (plus `Temporal`) |
| Inferred | No: written, proved by SMT | Yes |
| Through parameters and higher-order code | `f.reads` threaded by hand; methods are not values | Effect variables; `pure` = "adds no read" |
| Information flow | No | No |
| Unused capability | A wider frame is allowed | Never inferred |

#### From a permission set to an IAM policy: Cedar

Cedar's [policies-as-types](../languages/cedar/policies-as-types.md) page takes the permission sets above as given and asks what it takes to turn one into a policy. For a deployed function the principal is fixed, so "a policy is a predicate over (action, resource, context)", and a type system that carries authorization must produce that set per closure plus a translation into the target's language (analysis on that page). **(sketch, [policies-as-types §1](../languages/cedar/policies-as-types.md#1-the-target-shape))**

```
fn thumbnail(k: Text where startsWith(k, "uploads/")) -> Unit
  needs { S3.GetObject(Photos, k), S3.PutObject(Thumbs, "t/" ++ k) }

// row → request set:
//   { (s3:GetObject, arn:aws:s3:::photos/k, _)      | k starts with "uploads/" }
// ∪ { (s3:PutObject, arn:aws:s3:::thumbs/t/k, _)    | k starts with "uploads/" }
// request set → least IAM policy covering it:
//   Allow s3:GetObject arn:aws:s3:::photos/uploads/*
//   Allow s3:PutObject arn:aws:s3:::thumbs/t/uploads/*
```

The operation → action relation is not one-to-one. The Service Authorization Reference lists six authorized actions for S3 `GetObject`, some only for certain arguments (`GetObjectVersion` when a version id is passed), and its operation mapping is "not supported for all services" and omits Forward Access Session calls (S3 calling KMS on the caller's behalf) ([aws-iam §6](../languages/cedar/aws-iam.md#6-the-service-authorization-reference-as-data)). The page therefore models actions as a function of the operation *and its argument shape*, "which a dependent type can express and a plain row cannot" (analysis on that page). **(real, "Simplified AWS service information for programmatic access", abridged)**

```json
"Operations": [
    {
        "Name" : "GetObject",
        "AuthorizedActions" : [
            { "Name" : "GetObject", "Service" : "s3" },
            { "Name" : "GetObject", "Service" : "s3-object-lambda" },
            { "Name" : "GetObjectLegalHold", "Service" : "s3" },
            { "Name" : "GetObjectRetention", "Service" : "s3" },
            { "Name" : "GetObjectTagging", "Service" : "s3" },
            { "Name" : "GetObjectVersion", "Service" : "s3" }
        ],
        "SDK" : [ { "Name" : "s3", "Method" : "get_object", "Package" : "Boto3" } ]
    }
]
```

Least privilege, on that page, is a two-sided containment over `Need(P)` (the requests a program can make), `Grant` (what the deployed policy allows) and the target's expressible patterns. **(sketch, [policies-as-types §5](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment))**

```
Need(P)  ⊆  Grant                         -- sufficiency: the program never gets AccessDenied
Grant    ⊆  ⌈Need(P)⌉_Expressible          -- least: no more than the smallest expressible cover
```

The upper bound is easy if the policy is generated as the least cover of the row; the lower bound is hard because a type proves `Need(P) ⊆ Row(P)` only, the row is only as complete as the operation → action table, and SCPs, resource policies and boundaries outside the program also decide. The guarantee the page says a language could state precisely is "the derived policy is the least policy, in the target's pattern language, covering every request the types permit, assuming the operation → action table". Deploy-time resource identity fits Cedar's *templates*: a policy shape checked before slot values exist, linked later, so a row could compile to a template at compile time and be linked with ARNs at deploy ([§3](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time)). Containment is decidable for Cedar (SymCC: sound, complete, Lean-checked) and PSPACE-complete for IAM because of `*` and `?` (Zelkova, which "may return unknown"); a generator that emits only literal ARNs and single trailing `*` patterns stays in the decidable part ([§6](../languages/cedar/policies-as-types.md#6-options-for-checking-containment)).

| Source of a policy | Bound it gives | Misses |
| --- | --- | --- |
| CloudTrail logs (Access Analyzer generation) | Under-approximation of need | Unexercised paths, S3 data events, `iam:PassRole` ("not tracked by CloudTrail") |
| Static SDK-call analysis (IAM Policy Autopilot, iamfast) | Over-approximation of actions; `*` resources | Calls through generic wrappers; FAS entries not in the table; resource identity |
| Call-site inference in a compiler (Wing) | Per closure, object and method | Anything not a syntactic receiver |
| Declared bindings (Alchemy today) | Author-typed actions on resource ARNs | Unused bindings stay granted; the action list is unchecked |
| Effect rows indexed by resources (design.md §11.2) | The row's request set, given the table | The table's gaps; policies outside the program |

(real, first four rows from [aws-iam §7](../languages/cedar/aws-iam.md#what-these-approaches-establish); last row from [policies-as-types §8](../languages/cedar/policies-as-types.md#8-how-existing-systems-approximate-this))

Changed with Cedar: the earlier (analysis) paragraph said no studied mechanism supplies the resource-to-cloud-action mapping. As a language feature that still holds; as data it exists, published by AWS and already used by one static generator, with documented holes (unmapped services, FAS, argument-dependent actions). The policies-as-types page's reading of its own comparison table is that each existing system holds one or two of "inferred, survives abstraction, resource-scoped" and none all three with a check (analysis on that page).

#### Effect sets as a permission boundary for dependencies: Flix (added with Batch C)

Flix is the one language in the set that uses its effect types as a security boundary, at the package level. Each dependency is compiled in a **security context**, and the rule is that a package that cannot reach the host and cannot cast "can only do what its types and effects say it does". **(real, Flix book "trusting-dependencies.md")**

| Security Context  | Java Interop | Unchecked Casts | The `IO` Effect |
|-------------------|--------------|-----------------|-----------------|
| `paranoid`        | Forbidden    | Forbidden       | Forbidden       |
| `plain` (default) | Forbidden    | Forbidden       | Allowed         |
| `unrestricted`    | Allowed      | Allowed         | Allowed         |

Contexts are transitive and the most restrictive request wins; the recommended library shape is two packages, effects-only core code in `plain` and the handlers that do Java interop and I/O in `unrestricted`. The **effect lock** records a hash of every public function's type-and-effect signature in every dependency, and `eff-check` fails the build when one widens. **(real, Flix book "locking-effects.md", abridged)**

```toml
[packages."github:flix/museum-clerk".defs]
"Clerk.welcomeVisitor" = "sha256:527d67f451945e784feca592a8e17b91f2a5152039171ce326efbdd200a01015"
```

```
These declarations are not the ones that were locked. A dependency may now
be able to do things it could not do when you locked it.

  github:flix/museum-giftshop:
    Giftshop.buyGift
      def buyGift(): Unit \ IO
```

The standard library gives least privilege per operation without subtyping: file-system effects form a tree (`FileSystem` → `FileStat`, `FileRead`, `DirList`, `Glob`, `FileWrite`, with leaves such as `FileTest` and `FileSize`), and handlers written by hand "run" a leaf into its parent, which the Flix page compares with `s3:GetObject` under `s3:*` ([Flix §8](../languages/flix/effects.md#an-effect-hierarchy-for-least-privilege)). The OOPSLA 2026 paper on this design reportedly found 48 of 51 attacks in a supply-chain corpus preventable; the page could not download it, so the number is unverified, and the tier names in the summary differ from the book's ([Flix §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies)).

| Property | Flix security contexts + effect lock | Blood manifest `caps` (§2.7) | Wing `_liftMap` (§2.16) |
| --- | --- | --- | --- |
| Unit | Package × public function signature | Package × machine service | Closure × object × method |
| Inferred | Yes: effect sets are inferred; the lock records them | No: declared in the manifest | Yes, syntactically |
| What makes it trustworthy | No Java interop and no unchecked casts in `plain`/`paranoid` | `.Unsafe` ungrantable; transitive deps get `caps: []` | Nothing for `extern` JS |
| Resource granularity | None: `FileRead` does not say which files; `withAllowList` checks paths at run time, outside the type | None | Object (resource) |
| A widened permission | Fails `eff-check` (CI exits 1) | Needs a manifest edit (a package may provide only granted services) | Granted at the next synthesis |

(analysis) Flix supplies two pieces the earlier rows lacked: a committed, reviewed record of what each component may do that fails closed when it widens (the deploy-time analogue would be a hash of each runtime closure's effect set, as its overview's question 1 suggests), and an algebra in which a policy check is a type-level formula. Its page asks: "Could a deploy-time policy be checked as `programEffects - allowed == {}` by the type checker rather than by a separate tool?", and whether resources can be lifted into the effect (`FileRead["/tmp/safe/**"]`) while Boolean unification stays decidable ([Flix questions](../languages/flix/effects.md#19-questions-it-raises)). What it does not supply is the resource half, which is exactly what Cedar's pages (above) and design.md §11.2's indexed rows address.

Links adds the target half: `wild` is an effect whose absence means "this code may be moved to the database", and the Links page states the generalization as an option: "this closure may run on Lambda" iff its row is a subset of what Lambda can serve (§2.11). (analysis) Combined with Flix's algebra, a target is a set of effects it can handle, and deployability is `closureEffects - targetEffects == {}`, the same shape as the permission check.

### 2.18 Scoped operations and handler order (added with Batch B)

An operation is **first-order** (algebraic) when its arguments are values (`get`, `put`, `throw`, `readFile`), and **higher-order** or scoped when it takes a computation (`catch m h`, `local f m`, `bracket`, a `Profile label m` timing wrapper). Algebraic effect theory handles the first kind by capturing the continuation at the operation; for the second, the computation *inside* the operation has effects of its own, and theories disagree on where those are handled ([Haskell §4](../languages/haskell/effects.md#4-higher-order-effects-and-the-semantics-zoo)). None of the earlier sections had a place for this, because the languages in them either have no scoped operations as effects (effect's `catchTag` is a combinator on a value) or fix their meaning in one compiler (Koka, Effekt).

Haskell has eight libraries and therefore the evidence. Alexis King's "effect semantics zoo" runs the same program through each. **(real, `eff` `notes/semantics-zoo.md`)**

```haskell
action :: (State Bool :< es, Error () :< es) => Eff es Bool
action = do
  (put True *> throw ()) `catch` \() -> pure ()
  get

main = do
  print $ run (evalState False $ runError @() action)   -- Error handler inner
  print $ run (runError @() $ evalState False action)   -- State handler inner
```

| Library | `Error` inner | `State` inner |
| --- | --- | --- |
| mtl, fused-effects, polysemy | `Right True` | `Right False` (the `put` inside `catch` is rolled back) |
| eff (delimited continuations) | `Right True` | `Right True` |

With `NonDet` the answers spread further (fused-effects and polysemy drop a branch that `eff` keeps), and with `Writer`'s `listen` plus `NonDet` four libraries give three answers. The note concludes that "without any well-defined laws or underlying semantics, there is no definitive answer". The Haskell page states the risk for a language with user handlers: "handler order silently changes program meaning unless the semantics is fixed by design".

| Option | Seen in | Meaning of `catch` around a `put` | Cost |
| --- | --- | --- | --- |
| Transactional: state inside a caught region rolls back, depending on handler order | mtl, fused-effects, polysemy | Depends on which handler is inner | Order-dependent semantics |
| Continuation-based: handler order cannot change what `catch` means | eff, Heftia (and freer-simple, per Heftia) | `put` survives | eff stalled; Heftia needs `-fconstraint-solver-iterations=16` |
| Everything is `IO`: state in `IORef`s, errors as real exceptions | effectful, cleff, Bluefin | `put` survives; "semantics that are predictable in the presence of concurrency and exceptions" (cleff) | No multi-shot, no `NonDet` handler |
| Elaborate higher-order operations into first-order ones first (hefty algebras, POPL 2023) | Heftia; formalised in Agda ([Agda §5](../languages/agda/effects.md#5-algebraic-effects-and-handlers-research-libraries-only)) | Fixed by the elaborating handler | A second kind of handler |
| Scoped combinators on values, not effects | effect (`catchTag`, `acquireRelease`, `Scope`) | `Ref` updates survive (they are `IO`-like) (analysis) | No user-defined scoped operations as effects |

The zoo programs are ready-made acceptance tests for any handler semantics ([Haskell overview questions](../languages/haskell/assessment.md#questions-it-raises)). effectful's documentation shows the same issue at the type level: a naive handler for `Profile label action` does not type-check ("Couldn't match type ‘localEs’ with ‘es’") because the inner action lives in the caller's effect context, and the fix runs it through the handler's local environment (`localSeqUnliftIO`).

Batch C adds handler order outside scoped operations. Flix's stdlib middleware makes order part of the meaning of a program and leaves it untyped: "If we moved `withLogging` before `withRetry`, it would only see the original requests, not the retries" (§2.7). Flix's own handler example gives two answers for two orders, by design (`handleAmb(handleExc(drunkFlip))` prints three results, `handleExc(handleAmb(drunkFlip))` prints `None`), the same split as the zoo's `NonDet` rows ([Flix §5](../languages/flix/effects.md#semantics-dynamic-deep-multi-shot)). PureScript's book shows it for transformers: with `ExceptT` innermost, the log is lost on error. Links' shallow handlers are the other control: the continuation runs unhandled unless the clause re-wraps it, so a state machine decides per step which handler applies. (analysis) None of these is a scoped-operation problem; they show that even first-order handler stacks need their order visible, either in types or in a documented convention.

### 2.19 Nondeterminism and the environment as handled effects (added with Batch B)

The specification languages have no handlers, but they treat nondeterministic choice as one construct with several interpretations, which is a handler semantics "in all but name" ([TLA+ effects](../languages/tla/effects.md#nondeterminism)). Quint's manual: "a random simulator may implement the operator `oneOf(S)` as a random choice of an element from the set `S`. Further, an interactive simulator may ask the user to choose an element of `S`. Non-determinism is only important to us when reasoning exhaustively about all executions." **(real, Quint `lang.md`)**

```quint
action next = {
  nondet i = oneOf(0.to(10))
  all {
    i > n,
    n' = i,
  }
}
```

| Engine | How `oneOf(S)` is handled |
| --- | --- |
| `quint run` (Rust evaluator) | Seeded random pick; recorded in `mbt::nondetPicks` |
| `quint verify` (Apalache) | A fresh SMT variable constrained to `S` |
| `--backend tlc` | Enumeration of every element |
| `--backend veil` | Enumeration (model checking) or a universally quantified variable (proof) |

(real, table from [TLA+ effects](../languages/tla/effects.md#nondeterminism)). `oneOf` on an empty set disables the action, so a choice over a filtered set doubles as a guard. The same three interpretations are the interpreter, search and prover engines of [design.md §10](../design.md#10-verification-engines); the Quint page draws the consequence that one program must then avoid constructs only one engine supports.

P makes the environment a set of machines built from choices: timers, lossy networks and node failures are ordinary code over `$` and `choose`, and the checker owns every choice and every scheduling point. Its other default check is **responsiveness**: an event that arrives in a state with no handler is a bug unless the state `defer`s or `ignore`s it, which the USB driver team found to be the majority of their bugs ("A majority of the bugs were due to unhandled events", [P overview](../languages/p/assessment.md#2-every-event-must-be-handled-deferred-or-ignored)). **(real, P `Tutorial/Common/Timer/PSrc/Timer.p`)**

```p
state TimerStarted {
  entry {
    // Only fire the timer with a chance of 1/10 to avoid livelocks
    if(choose(10) == 0) {
      send client, eTimeOut;
      goto WaitForTimerRequests;
    } else {
      send this, eDelayedTimeOut;
    }
  }
  on eDelayedTimeOut goto TimerStarted;
  on eCancelTimer goto WaitForTimerRequests;
  defer eStartTimer;
}
```

| Mechanism | Seen in | Who resolves a choice | What it buys |
| --- | --- | --- | --- |
| `nondet x = oneOf(S)` as a mode between State and Action | Quint | The engine: sample, enumerate, symbolic | One program, several verdicts |
| `$`, `$$`, `choose(n ≤ 10,000)`; environment machines | P | The checker; foreign code must use `machine.TryRandom` (unenforced) | Replayable schedules; faults as code |
| Every incoming event handled, deferred or ignored | P | Checked per state | An exhaustiveness property over a machine's inputs (analysis: a row-like "which events may this state receive") |
| Choice as a set of possible transitions returned by a pure listener | Quint Choreo | The framework (`choreo::step`) | Effects as data with an interpreter |
| `Nd`: total but nondeterministic | F* (Sep 2026) | Extraction | A label between `Tot` and `Div` |
| `x := *`, `:\|` in methods; `--enforce-determinism` forbids them in compiled code | Dafny | n/a | Determinism as a checked build mode |
| `NonDet` (`<\|>`) as an effect | Haskell freer libraries | The handler | Backtracking; the zoo shows it interacts with `catch` (§2.18) |
| Stuttering and fairness | TLA+ | The spec: a step may change nothing; `WF`/`SF` assume progress | Refinement by implication; liveness only under stated assumptions |
| `NonDet` as a primitive, unhandleable effect; receiving from a channel has `Chan` + `NonDet` | Flix | The runtime | Nondeterminism visible in the type, not swappable |
| `Choose` handled by `enumerate` (resume with `true` and `false`), `positive`, or a random handler | Links, PureScript `Run` (`runChoose`), Flix (`Amb`) | The handler | Search and backtracking as library code |
| Clock, environment and unpinned files disabled in pure evaluation | Nix | Refused | Evaluation fully determined by hash-pinned inputs |
| `@tag` and `@inject` as declared injection points; evaluation "repeatable" | CUE | The caller of the evaluation | Every non-hermetic input visible at its use site |

Quint's mode lattice is the most direct statement of why the split matters for a verifier: reading state, choosing, updating state and temporal reasoning are four capabilities, and "the tools exploit knowing which code has which" ([TLA+ effects](../languages/tla/effects.md#mapping-to-effects-handlers-and-layers)).

### 2.20 Transactional effects: undo, restart, release at commit (added with Batch C)

Ur/Web has one effect, and it is defined by what can be undone: "The standard library defines a monad transaction, meant to stand for actions that may be undone cleanly. By design, no other kinds of actions are supported." On the server a `transaction` is a serializable SQL transaction, and a serialization failure is never seen by the program. **(real, POPL 2015 §3.1)**

> Any serialization failure in an Ur/Web transaction execution undoes and restarts the transaction. The transaction monad is carefully designed so that all side effects may be undone as necessary. The Ur/Web runtime system uses C's setjmp/longjmp to allow reverting to the start of a transaction, from arbitrary code running within it. Since server threads share state only through the database, it is easy to run each remote call with a fresh private heap, so that undoing heap effects is a constant-time operation.

| Effect | Mechanism on abort/retry |
| --- | --- |
| SQL reads/writes | SQL `ROLLBACK` |
| Request memory | Heap pointer reset |
| Page output, headers, cookies | Buffers reset; nothing was sent yet |
| Messages to clients (`send`) | Queued, delivered only at commit |
| FFI actions | `uw_register_transactional(ctx, data, commit, rollback, free)` |
| Irreversible FFI actions (e-mail) | `rollback = NULL`: run only after `COMMIT` succeeded |

(real, table from [Ur/Web effects §2](../languages/urweb/effects.md#2-server-transactions-are-database-transactions)). The page's consequence: "any server code may run more than once", which is invisible for pure code and transactional effects and dangerous only for FFI code that ignores the protocol. The guarantee rests on PostgreSQL's serializable isolation; on MySQL and SQLite the semantics weaken.

| | Ur/Web `transaction` | effect (`Scope`, `Effect.retry`) | Move transaction (§2.10) | Haskell `STM` (§2.8) |
| --- | --- | --- | --- | --- |
| What rolls back | SQL, memory, output, messages, registered FFI actions | Nothing automatically; finalizers run | All storage writes | `TVar` writes |
| Retry | Automatic and invisible on conflict | Explicit, with a schedule | None (the transaction aborts) | `retry` blocks until a read variable changes |
| Irreversible effects | Deferred to after commit | Run when called | Impossible inside (no I/O) | Forbidden by the type |
| Typed | No: one monad, no error channel | Yes (`E`, `R`) | Abort codes in specs | `STM a` |

(analysis) This is the only design in the set in which "an effect may be retried" is the default for every server effect, and it answers a question the reconciler doctrine poses informally (each step independently idempotent, crash and re-run converges) by construction, inside one database. Ur/Web's own question is what replaces it "when a handler touches S3, a queue and a database with no shared transaction" ([Ur/Web question 7](../languages/urweb/assessment.md#questions-it-raises)); Julia's `reset_safe` bit (§2.9) is the same property ("safe to interrupt and replay") inferred for code without any database.

### 2.21 Stages that keep evaluation pure: Nix and CUE (added with Batch C)

Nix and CUE are the two languages in the set whose language has no effects at all, because the effects happen in later stages that the system keeps apart. Nix's architecture chapter: "The Nix language evaluator transforms Nix expressions into self-contained *build plans*". **(real, [Nix effects §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation), abridged)**

| | Evaluation | Build | Activation |
| --- | --- | --- | --- |
| Can do | Compute, read pinned files | Write `$out`; network only if fixed-output | Anything: users, `/var`, setuid wrappers, restart services |
| Deterministic | Yes, in pure mode | Intended; measured at 69–93% bitwise | No |
| Rollback | — | — | Switch generation; state not rolled back |

The page maps the stages to Alchemy: "evaluation ≈ Alchemy's plan, build ≈ bundling a Lambda, activation ≈ apply/reconcile". The one place the stages mix is **import from derivation** (IFD), where evaluation needs a build's output. **(real, Nix manual "Import From Derivation")**

> When the store path needs to be accessed, evaluation will be paused, the corresponding store object realised, and then evaluation resumed. … Without IFD it is ensured that evaluation is complete and Nix can produce a build plan before starting any realisation.

| Without IFD | With IFD |
| --- | --- |
| Evaluation finishes, then the whole plan is known; builds run in parallel; `--dry-run` is exact | The plan depends on build results; evaluation blocks per read; dry runs cannot see past the first IFD |
| CI can evaluate on any machine | Evaluation needs a builder for the right platform |

Nix's responses over twenty years were to forbid IFD in CI (`allow-import-from-derivation = false`), warn on it (2.30), and design **dynamic derivations**, which move the dependency into the store so evaluation stays one pure stage while the store schedules "derivations that build derivations" (a monadic build system in the *Build Systems à la carte* sense, for which resolution "is not guaranteed to terminate"). Alchemy's deploy stage has the same question: a bucket ARN known only after apply, needed by code evaluated earlier. The page states the two answers: block evaluation (IFD) or "a typed placeholder resolved by the store" (deriving paths, `builtins.outputOf`), which is what `Output<T>` is ([Nix effects §4](../languages/nix/effects.md#import-from-derivation-mixing-two-stages)). It also suggests an effect-system reading: evaluation as a computation that performs `Read`, `Build` and `Fetch`, with pure mode as a handler that refuses unhashed reads and IFD as a handler that calls the builder ([Nix §7](../languages/nix/effects.md#7-handlers-and-continuations)).

CUE keeps its core pure the same way and runs effects as a dataflow graph of typed task values. **(real, `cue help commands`, abridged)**

```cue
command: prompter: {
	ask: cli.Ask & {
		prompt:   "What is your name?"
		response: string
	}
	// starts after ask
	echo: exec.Run & {
		cmd:    ["echo", "Hello", ask.response + "!"]
		stdout: string // capture stdout
	}
	// also starts after echo
	print: cli.Print & {
		text: echo.stdout
	}
}
```

`cue cmd` "only starts tasks that are fully specified. Upon completion of each task, cue rewrites the instance, filling in the completed task, and reevaluates which other tasks can now start"; every ready task gets its own goroutine, and a task's output that violates a constraint fails like any other unification ([CUE §3](../languages/cue/effects.md#3-the-tooling-layer-commands-and-tasks)). Its page asks whether that is the execution model for a deploy plan ("create A, read its ARN, create B"), with effect handlers only at run time, and names the costs: discovery is dynamic, so which effects a command performs is not known statically (which makes IAM inference from such a graph hard), and the `tools/flow` authors note that long-running tasks that replace their results break the lattice's monotone refinement. CUE's functions proposal explains why effects stay out of the core: "unrestricted side effects during unification or disjunction exploration would make evaluation unpredictable".

| | Nix | CUE | Alchemy today (analysis) |
| --- | --- | --- | --- |
| Pure stage | Evaluation, hash-pinned inputs (`flake.lock`) | Evaluation, `@tag`/`@embed`/`@inject` declared | Plan (TypeScript, not checked pure) |
| Effect stage | Build (sandboxed), activation (imperative) | `cue cmd` tasks as dataflow | Apply: reconcile per resource in dependency order |
| Later-stage values | Deriving paths, placeholders; IFD discouraged | Task outputs filled back as constraints | `Output<T>` |
| Plan visible before effects | Yes without IFD | No: tasks are discovered as outputs arrive | Yes (`plan`) |

---

## 3. Tensions

| Tension | One side | Other side | Evidence |
| --- | --- | --- | --- |
| Resumable continuations vs LLVM/JS cost | Multi-shot handlers for search/backtracking (open question 11) | Unison's JIT runs only tail-resumptive handlers natively; F# `task` loses tail calls; Ship, effect and Blood have no user resume (Blood ships to LLVM and wasm with no unwinder, and pauses only at `suspends` ops the runtime implements). Changed with Koka and Effekt: compiled multi-shot exists on GC-free native targets and on JS (Koka: RC'd closure chains, no stack switching; Effekt: segmented stacks, copy on share), so the cost is no longer "an interpreter" but a `yielding` test per effect-polymorphic call (Koka), allocation per non-tail-resumptive op (Koka `mstate` ~5× slower than OCaml), and run-time checks for re-entrant or escaped resumptions (both). OCaml 5 picked one-shot for nanosecond switches. Changed with Racket and Haskell: Racket runs multi-shot in production on Chez's segmented stacks, paying in re-entry semantics for every resource protocol and a whole-program pass to serialize; GHC has the primitive but no safe API after four years, and Haskell's most-adopted libraries gave up multi-shot for predictable `bracket` and cost. Batch C (added): Flix runs multi-shot on the JVM by frame copying, at a `Result` allocation and type test per effectful call and with no published benchmark; Links compiles deep handlers to CPS JavaScript but not shallow ones | [unison runtime](../languages/unison/runtime.md#native-code-three-attempts), [csharp §5.1](../languages/csharp/effects.md#5-f-async-task-and-result), [koka §14](../languages/koka/effects.md#14-performance-evidence), [effekt §18](../languages/effekt/effects.md#18-how-handler-overhead-is-removed) |
| Static dispatch vs verifier search | Blood's dispatch, Inferred (medium) to be resolved at compile time, with Real rules that follow from it: closure literals are inlined into callees, stored `fn` values carry no services | Verifier and distributed closures need dynamic handlers over the same code; Blood pays for static layers with second-class callbacks and turns some callbacks into services (`CutSweepTarget`). Changed with Koka and Effekt: both get static lookup where the handler is known from one compilation that still swaps handlers (Koka: constant evidence-vector offsets for closed rows; Effekt: capability passing, known handlers inlined), so the "two compilations" cost of design §7.4 is not forced; Effekt pays, like Blood, with second-class functions. F* (added) is the verification-first extreme: one fixed meaning per effect makes `reify` and extraction simple and swapping an interpretation require a free-monad interpreter | [blood dispatch](../languages/blood/effects.md#how-dispatch-works), [blood questions](../languages/blood/effects.md#questions-for-us), design.md §7.4, [koka §13](../languages/koka/effects.md#13-how-handlers-compile-evidence-passing), [effekt §6](../languages/effekt/effects.md#6-capability-passing-style) |
| Effect rows vs signature noise | Every capability visible (IAM, hermetic tests) | Thermite's worker pool `needs` thirteen services; Ship's four-service WebSocket row; Blood has no row variable over `needs` (only `fails E` for callbacks) and gets polymorphism by inlining closures instead. Koka's inferred types show duplicate labels (`<exc,exc,info\|e>`) until `override`; Effekt removes effect variables from signatures and errors entirely, at the price that `/ {}` no longer means pure; OxCaml's research direction (Modal Effect Types, OOPSLA 2025) is the same goal by modes. Haskell (added) shows both ends in one ecosystem: `ReaderT Env IO` gives every function the whole `Env` with no row at all, mtl pays *n²* instances, and the Haskell page's open question is whether the per-function row is "worth its inference cost" (effectful and Bluefin say yes). Changed with PureScript: one language removed its effect row after four years, because a phantom row with no handlers was "unification cost only"; Links needed eight effect-sugar options to keep rows readable; Flix avoids row variables in user code with set formulas, which display as formulas instead | [blood trade-offs](../languages/blood/assessment.md#trade-offs-compactly), [ship overview](../languages/ship/assessment.md#effect-rows-list-exactly-what-code-touches), [effekt §7](../languages/effekt/effects.md#7-contextual-effect-polymorphism-no-effect-variables), [oxcaml typed effects](../languages/oxcaml/effects.md#typed-effects-research-status) |
| Inference vs stable signatures | Zig/Unison/effect infer rows and error sets; Flix infers set formulas completely within a function | Inferred error sets block recursion and function pointers (Zig); a new error silently widens callers unless exhaustiveness forces updates. Flix (added): top-level signatures are required and must name *exactly* the effects (an unused `IO` is error E6217), sub-effecting only at lambdas and local defs, because sub-effecting everywhere would multiply unification variables "by orders of magnitude"; Boolean unification is NP-hard and needed aggressive simplification. Its effect lock turns "widened silently" into a CI failure for dependencies | [zig](../languages/zig/effects.md#error-sets-and-error-unions) |
| Concurrency vs verification | Fibers, races, STM, batching | Start order, batch membership and interruption points are "scheduler facts, not program facts"; Rattle's proven deadlock freedom needs a `#[total]` `main`, "which can't do IO"; Blood turns scheduling into a layer so tests can pick a seeded order, but a native run "tests no interleaving". SPARK proves absence of data races and (on one core) deadlocks, but only for a static Ravenscar/Jorvik task set with no cancellation; Move proves sequential code and leaves parallelism to a runtime that must match sequential order. Batch B adds reductions: P interleaves only at `send`/`new`/`receive`; IronFleet's per-step obligation (receives, one time-dependent op, sends) is enforced but its reduction argument only sketched; TLA+ leaves atomicity to the author, and trace validation found grain mismatches against two Raft implementations. Batch C (added): Ur/Web gets a single interleaving of atomic steps by construction (serializable transactions plus cooperative client threads), at the cost of retries and no client parallelism; Julia leaves data races undefined | [TS §17](../languages/typescript-effect/effects.md#concurrency-the-verifier-cannot-see-13), [rattle §4](../languages/rattle/effects.md#4-threads-and-deadlock-freedom), [blood concurrency](../languages/blood/effects.md#concurrency-structured-tasks-real) |
| Defaults vs honest rows | `Context.Reference` keeps Clock/Random out of `R` (ergonomic) | §1.1 requires clock and randomness in types. Koka sits between: `ndet`, `console`, `net` appear in every row but need no handler, so they are honest but not swappable; Effekt makes `io` an unhandleable resource seen only in capture sets; Swift's task-locals fall back to a default silently; Racket's parameters are defaults built into the language (`current-output-port`, `current-custodian`) and show two further costs: reading one blocks a future, and parameterizations cannot be serialized; Cedar takes the strict end, with time passed only in `context` because "`currentTime()` is stateful … and cannot be modeled in SMT"; Flix (added) shows a middle that keeps both: `Clock` is named in `main`'s type and a default handler is inserted only at entry points, so the row is honest and tests can swap it; Nix and CUE take the strict end for whole evaluations (no clock, no environment, injection points declared) | [TS §17](../languages/typescript-effect/effects.md#nondeterminism-with-r--never-11), [koka §3](../languages/koka/effects.md#3-the-built-in-effects), [effekt §10](../languages/effekt/effects.md#10-built-in-resources-io-async-global) |
| Identity by string/reference vs by content | effect keys and Layer memoization are global strings / object identity | Content hash identity (Unison, Ship) — but Unison durable data typed by hash has no migration story | [TS questions](../languages/typescript-effect/effects.md#questions-for-us), [unison schema evolution](../languages/unison/effects.md#the-schema-evolution-problem) |
| Serializable continuations vs evolving types | Durable workflows and sagas resume where they stopped | Stored continuations freeze captured types. Move's stored closures take the other side: identity is a function *name* whose signature is frozen (`#[persistent]`) while its body may be upgraded, so a stored closure keeps its type and runs whatever body the latest upgrade installed. Racket (added) keeps neither: identity is syntactic position, so any edit obsoletes every stored continuation, by design. Links (added) is the unversioned case: IR ids with no version or MAC, so a redeploy can make a stored continuation resolve to different code; Elixir closures name the module's MD5, so any edit to the module invalidates them, and FLAME avoids the question by running the same image | [unison questions](../languages/unison/effects.md#questions-for-us), [move runtime](../languages/move/runtime.md#serialization-of-values-and-closures) |
| One coarse deploy row vs least privilege | Unison Cloud: one row for every service | IAM wants refined per-operation rows (§11.2) | [unison what we leave](../languages/unison/effects.md#what-we-leave); Wing (added) shows the fine end without rows: per closure, object and method, inferred, but only while receivers are syntactic (§2.16). Changed with SPARK: `Global` is per object and per direction, generated and checked, with abstract state for groups, but has no polymorphism for higher-order code; Koka's `net`/`fsys` and Effekt's `io` are as coarse as Unison's row (§2.17). Changed with Cedar: the fine end now has a precise target (a set of (action, resource, context) triples per closure, least privilege as two-sided containment with the op → action table as a named assumption) and published data for the table, with gaps (§2.17). Changed with Flix: effect sets are enforced as a permission boundary per dependency (security contexts, effect lock), and an effect hierarchy gives per-operation privilege, but still without resources (`FileRead` names no file) |
| Errors as a special mechanism vs one row among many | Zig error unions, Blood `fails`, Ship `errors` are separate rows; Swift `throws(E)` and Rust `Result` are separate colours | Unison: failure is just an ability; effect: `E` is a channel beside `R`; Koka: `exn` is an ordinary effect with one `final ctl`, but its payload is one `exception` type, so typed errors become user effects; Idris 2 (added) separates *whether* code may throw (`Path`) from *what* it throws (`es`), because linear resources need the first; Flix (added) uses both sides by intent: `Result` values for recoverable errors, a `Void` operation when the error belongs in the effect set | [zig what we leave](../languages/zig/effects.md#what-we-leave), [koka §10](../languages/koka/effects.md#10-exceptions-and-errors) |
| Interruption in the runtime vs in the type | effect: regions, asynchronous | Rattle: a `canceled` postcondition per `await`; C#: a token parameter; Koka: cancellation is itself an effect in the `async` row; Rust: drop, with cancellation safety as prose; Swift: a cooperative flag, shields and deadlines added in 6.4–6.5; Haskell (added): asynchronous exceptions with `mask`, whose documented traps (`restore` restores the enclosing state; interruptible blocking points) a runtime-level design inherits; Julia 1.14 (added): structured, level-triggered tokens in a scoped value, severities, and asynchronous reset of `reset_safe` code, none of it typed; Elixir (added): kill the process, which releases its resources but runs no cleanup on `:kill` | §2.9 |
| Linear capabilities vs ergonomics | Vine/Blood/Rattle/ATS/Move: resources can't leak | Blood: "explicit `move`/`mut` noise at every call site"; ATS: lock implementations need unchecked casts; Move: obligations visible only as "this type has no `drop`", and Sui needs pessimistic "clique" rules for obligations the types don't show; Idris 2 (added): two binds and two monads (`App`, `App1`), and its own docs choose bracketing over linear file handles "for most programming tasks" | [blood trade-offs](../languages/blood/assessment.md#trade-offs-compactly), [move hot potato](../languages/move/effects.md#must-use-obligations-the-hot-potato-as-an-effect) |
| Swappable in tests vs proof-level trust | Handlers make models cheap | Bend: any foreign dependency fails the proof gate; Lean: `IO` is opaque; Agda (added): `IO` is postulates with no equations; Rocq (added): handlers are proved over interaction trees, but the extracted driver that performs events is hand-written and unverified | §2.15 |
| Capability derivation: types vs reachability | Row says what code may do (static) | Unison's `validateSandboxed` computes it from the hash graph; they can disagree. Wing (added) is a third source, call-site syntax, which disagrees with what runs when a call goes through an interface (#6673). Cedar's IAM page (added) adds two outside the program: CloudTrail logs under-approximate what is needed, static SDK-call analysis over-approximates it. Flix (added) makes the type authoritative only where escape hatches are closed: in `unrestricted` packages Java interop and casts make the effect set a claim, not a bound; Terra's compiler records the globals each function uses (`globalsused`), reachability data no API exposes | [unison metaprogramming](../languages/unison/metaprogramming.md), [wing phases §6.3](../languages/wing/phases.md#63-lift-qualification) |
| Inferred permissions vs abstraction (added with Wing) | Zero annotations: Wing grants exactly the ops its closures call | Any variable, parameter, collection or interface between the closure and the resource loses the op (#7037, #5636, #6673); Alchemy declares per binding and keeps abstraction | [wing phases §11.4](../languages/wing/phases.md#114-where-each-model-puts-the-hard-part), §2.16 |
| Phase colour vs shared helpers (added with Wing) | Wing's phase forbids infrastructure at runtime and runtime calls at deploy, which Alchemy's types do not | No phase polymorphism: helpers written once per phase (#435, #6741); Alchemy's `RuntimeContext` colours only runtime-only effects, so everything else runs in both | [wing phases §4](../languages/wing/phases.md#4-phase-independent-code) |
| Implicit awaiting vs intra-call concurrency (added with Wing) | Wing: no promise plumbing, every inflight call awaited | No concurrency within one call; parallelism only through infrastructure (`invokeAsync`, queues) | [wing effects §2](../languages/wing/effects.md#2-inflight-is-implicitly-async) |
| Per-function rows vs per-package grants (added with the Blood rewrite) | A `needs` row says what one function may touch | Blood also checks authority per package: a dependency may provide only the machine services its manifest grants, and `ffi.symbols` lists the C symbols it may bind. Two lists can drift; rows alone don't stop a dependency from wiring a real layer. Flix (added) derives the package grant from the rows instead of listing it: the security context closes the escape hatches and the effect lock records the inferred signatures, so there is one list | [blood manifest](../languages/blood/effects.md#capabilities-in-the-package-manifest-real) |
| Hot vs cold effects | C# hot tasks start on creation | effect and F# `async` are cold values a runner interprets | [csharp questions](../languages/csharp/effects.md#questions-for-us) |
| Monad transformers vs rows | Lean: precise semantics, order = meaning | "Ordering changes meaning, lifting needs `MonadControl`"; PureScript (added): with `ExceptT` innermost the log is lost on error, and the platform's answer was to drop typed effects from `Effect`/`Aff` altogether; Haskell (added): *n²* instances, `StateT` loses state on exceptions, and performance depends on specialisation | [lean trade-offs](../languages/lean4/effects.md#trade-offs), [haskell §2](../languages/haskell/effects.md#2-monad-transformers-and-mtl) |
| Multi-shot handlers vs linear resources (added with Batch A) | Koka and Effekt resume any `ctl` many times; search and backtracking need it | A captured file is closed once per strand (Koka `finally`), duplicated silently (Effekt), or the language refuses multi-shot to protect sockets (OCaml 5); a never-resumed continuation skips release in all three. The proposed fix, control-flow linearity (POPL 2024), was in no shipped language studied before Batch C; changed with Links: it ships there, but behind a flag that is off by default two years later, and the annotation-free variant is unimplemented. Batch B (added): Racket allows re-entry and makes `dynamic-wind` re-run on it; Idris 2's `bindL` admits a linear continuation only after a step typed `NoThrow` (the zero-resume half, in a library over a monad); Pulse's resource-indexed trees are descriptions, so duplicating one duplicates no ownership | [koka §11](../languages/koka/effects.md#11-resources-and-finalizers-finally-and-initially), [effekt §17](../languages/effekt/effects.md#17-effects-and-linearity), [oxcaml one-shot](../languages/oxcaml/effects.md#one-shot-continuations), §2.10 |
| Lexical vs dynamic handler binding (added with Effekt) | Dynamic (Koka, OCaml 5, Unison; Flix and Links added): handlers found by type, any handler on the stack can serve; Flix's page lists that "a callback can be intercepted by a handler the caller did not intend" among its ideas to leave | Lexical (Effekt): no accidental handling, no lookup, two instances are two names; but every use site needs the capability in scope, and functions become second-class | §2.4, [effekt §5](../languages/effekt/effects.md#5-lexical-versus-dynamic-handler-binding) |
| Second-class functions vs first-class closures (added with Effekt) | Effekt: effect polymorphism with no variables, escape checked by capture sets | Closures shipped across stages ([design.md §8.2](../design.md#82-closure-serialization)) and functions used in types and proofs must be values; Effekt's page asks whether blocks can be second-class at run time but first-class in the logic | [effekt question 3](../languages/effekt/effects.md#24-questions-it-raises) |
| Colours vs effect polymorphism (added with Rust and Swift) | Separate keyword colours are simple to implement and cheap at run time | Each colour splits APIs; Rust's keyword generics and Swift's `reasync` were both abandoned as retrofits; Hylo removes the `async` colour by stackful coroutines, which are hard to lower to JS | §2.16, [rust colours](../languages/rust/effects.md#effect-like-colours), [hylo](../languages/hylo/effects.md#structured-concurrency-without-colouring) |
| Cancellation by drop vs cancellation with cleanup (added with Rust and Koka) | Rust: dropping a future is composable and needs no runtime support | No awaited cleanup (async drop is nightly and had soundness bugs in 2026); data loss on drop is documented per method. Koka and Swift run cleanup (`finally`; `defer` with `await` plus shields) at the price of cooperative points | §2.9, [rust async drop](../languages/rust/effects.md#async-drop) |
| Exact error specifications vs typed error rows (added with Move and SPARK) | Move `aborts_if` (biconditional) and SPARK `Exceptional_Cases` prove *when* each error happens | Callers see nothing in the type; abort conditions are tedious, so Aptos's framework turns on `aborts_if_is_partial` widely | §2.5, [move verification](../languages/move/verification.md#aborts_if-is-a-biconditional) |
| Flow contracts vs higher-order code (added with SPARK) | `Global`/`Depends` give per-object, per-direction effect lists with no annotation | No effect polymorphism: access-to-subprogram values may not touch globals at all, except under per-call specialisation | §2.17, [spark comparison](../languages/spark/effects.md#comparison-with-effect-systems) |
| Data-race freedom by types vs by isolation (added with Batch A) | OxCaml modes (`portable`/`contended`, capsules, proved in Iris) and Rust `Send`/`Sync` keep shared mutable state possible | Swift's actors + region isolation needed a "presumption of concurrency" rollback (6.2 default main-actor isolation, a per-module dialect); Rust's `Send` leaks into every generic async signature; Hylo and Vale forbid sharing mutable state between tasks altogether | [swift §7](../languages/swift/effects.md#7-swift-6-data-race-safety-and-the-62-approachable-concurrency-changes), [rust send](../languages/rust/effects.md#the-send-bound-problem) |
| Scoped operations: continuation semantics vs handler-order semantics (added with Haskell) | eff, Heftia: handler order cannot change what `catch` means | mtl, fused-effects, polysemy: a `put` inside `catch` is rolled back or not depending on which handler is inner; with `NonDet` and `listen` four libraries give three answers | §2.18, [haskell zoo](../languages/haskell/effects.md#the-zoo-same-program-different-answers) |
| Synthetic vs analytic effects (added with Haskell) | Effects as data, interpreted: multi-shot, many interpreters (polysemy, fused-effects, Heftia) | A typed wrapper over a direct-style runtime: predictable cost and `bracket`, no multi-shot (effectful, Bluefin); the analytic side won Haskell's 2022–2025 adoption | [haskell §6.9](../languages/haskell/effects.md#69-comparison) |
| Fixed-meaning effects vs swappable handlers (added with F*) | F*: one meaning per action, specs compose by `bind`, `reify` gives a pure function, extraction needs no continuation runtime | No test handlers, no inferred rows, no generic code over effects; interpretation means a free-monad interpreter at run time | [fstar §8](../languages/fstar/effects.md#8-monads-versus-handlers) |
| Specifications as effect indices vs as ordinary types (added with F*) | Dijkstra monads and layered indexed effects carried WPs or Hoare pairs in every computation type (2013–2026) | F* removed them in Aug 2026 ("One concept had three representations, and roughly 140 hardwired `lident` comparisons"); stateful reasoning moved to Pulse | [fstar 2026 simplification](../languages/fstar/effects.md#the-2026-simplification) |
| Model separate from code vs model is code (added with TLA+, P, Rocq) | TLA+ and P check a design, not the code; P gave up compiling its models in favour of log monitors | "How do we know that the executable code correctly implements the verified design? The answer is that we don't" (AWS 2014); MongoDB abandoned trace checking after 10 weeks; Rocq's extracted drivers sit outside the proof | [tla overview](../languages/tla/assessment.md#the-spec-is-not-connected-to-the-code), [tla practice](../languages/tla/practice.md#mongodb-2020), [p runtime](../languages/p/runtime.md#from-executable-language-to-modelling-language) |
| Lower vs upper bound of least privilege (added with Cedar) | `Grant ⊆ cover(Need)` is easy if the policy is generated from the row | `Need ⊆ Grant` needs every call to be an effect operation, a complete op → action table (FAS, `iam:PassRole` gaps), and agreement from policies outside the program | §2.17, [cedar policies-as-types §5](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment) |
| Skip-on-error vs deny-on-error (added with Cedar) | Skipping an erroring policy keeps one bad policy from denying everything | A broken `forbid` silently stops forbidding; the page asks whether generated, validated policies change the trade-off | [cedar effects §2](../languages/cedar/effects.md#2-errors-and-the-skip-on-error-rule) |
| Hierarchical ownership vs lexical cleanup (added with Racket) | Custodians close everything below them, kill threads and enforce memory limits, without running user code | Lexical finalizers (effect's `Scope`, `dynamic-wind`) run user code but only in the dynamic extent; Racket keeps both, "two cleanup mechanisms to explain" | §2.10, [racket §7](../languages/racket/effects.md#7-custodians-hierarchical-resource-management) |
| Set formulas vs rows (added with Flix) | Flix: union, intersection, complement, difference; exclusion, upper bounds and disjointness in one algebra; no row variables in user code | Boolean unification is NP-hard and needs simplification (without it "the compiler runs out of memory"); principal types only modulo equivalence; polymorphic effects limited to one instantiation per function because `F[t]` is one set element; Koka's rows give duplicate labels and masking, which Flix lacks | [flix §2](../languages/flix/effects.md#2-effects-are-set-formulas), [flix §6](../languages/flix/effects.md#polymorphic-effects-experimental-077) |
| Restart vs typed dependencies (added with Elixir) | Supervision trees restart failed services by strategy, with intensity limits and per-child shutdown budgets | Their dependencies are list order and registered names, unchecked; Layers type dependencies and memoize but never restart; the Elixir page asks whether restart policies belong in a Layer's type or its runtime configuration | §2.7, [elixir §4](../languages/elixir/effects.md#4-supervision-trees-lifecycle-as-structure) |
| Middleware handlers vs Layers (added with Flix) | Flix's stacked handlers wrap a service with retry, rate limits, chroot and dry run, each adding its effects to the type | No lifetime, no sharing across `run` blocks, no dependency graph, and an untyped order | §2.7, [flix §8](../languages/flix/effects.md#8-library-effects-and-middleware-handlers) |
| Transparent retry vs irreversible effects (added with Ur/Web) | Every server effect undoable; conflicts restart the request invisibly | Irreversible actions must be deferred to after commit by a protocol every FFI author follows; one serializable database is assumed; throughput falls under contention | §2.20 |
| Sidedness in types vs by analysis (added with Ur/Web and Links) | Ur/Web and Links keep "where code runs" out of types (fewer types; Links: most helpers "just work" on either side) | Ur/Web's top user complaint was the resulting errors; Links finds tier mistakes at run time; Wing and Alchemy's `RuntimeContext` put the stage in types | §2.16 |
| A complete plan vs stage mixing (added with Nix) | Without import from derivation, evaluation finishes before any build: exact dry runs, parallel builds | Generators must run as separate steps; with IFD evaluation blocks per build and dry runs stop at the first one; dynamic derivations move the dependency into the store at the price of possibly non-terminating resolution | §2.21 |
| Effects inferred for optimization vs declared for semantics (added with Julia) | Julia's compiler infers `:consistent`, `:effect_free`, `:nothrow` and more without annotations | Callers cannot require them; one dynamic dispatch taints them; overrides are unchecked and undefined behaviour if wrong | §2.15 |
| Shipped state: stateless servers vs authenticated, versioned payloads (added with Links) | Links ships server continuations in pages and keeps no server state | Payloads are readable, forgeable and unversioned; Next.js needs per-build keys, Unison hashes | §2.11, [links tiers §4.2](../languages/links/tiers.md#42-security-implications) |
| Exhaustive event handling vs boilerplate (added with P) | "Unhandled event" as a default property caught most of the USB driver's bugs | Every state must `defer` or `ignore` what it does not handle; `defer` adds a liveness risk the current checker does not test by default | §2.19, [p effects](../languages/p/effects.md#defer-and-ignore-the-queue-as-part-of-the-state) |

---

## 4. Ideas available to us

Phrased as options; each names its source.

### Representation and rows

| # | Option | Source |
| --- | --- | --- |
| R1 | Three channels `-> A fails E needs R`, covariant, union on sequencing, subtraction on handling | [TS](../languages/typescript-effect/effects.md#1-the-model), [type-system](../languages/typescript-effect/type-system.md#r-is-a-capability-set) |
| R2 | A row on every arrow, so a curried function can be effectful at one argument and pure at the next | [Unison type-system §5](../languages/unison/type-system.md#5-abilities-in-types) |
| R3 | `{g}` row variables so `map` has no `map`/`traverse` split | [Unison](../languages/unison/type-system.md#ability-rows-on-arrows) |
| R4 | Indexed abilities: a handler at a concrete index may omit impossible operations | [Unison](../languages/unison/type-system.md#indexed-abilities-15) |
| R5 | `forbid [...]` as a transitive deny row (GC, commands) | [Ship](../languages/ship/assessment.md#allocation-is-an-effect-you-can-forbid) |
| R6 | `provides [...]` row for foreign libraries, refused on compile-time paths | [Ship metaprogramming](../languages/ship/metaprogramming.md) |
| R7 | Closed rows per phase (`comptime` = four read-only services, empty error row) | [Ship metaprogramming](../languages/ship/metaprogramming.md) |
| R8 | All surface marks (`total`, `never_panics`, limits, IO) desugar to one predicate on runs | [Rattle §1](../languages/rattle/effects.md#1-no-effect-system-five-marks-over-one-spec) |
| R9 | `m-allows` on bounds: generic code promises "no more than its parameters do" | [Rattle §3](../languages/rattle/effects.md#3-effect-limits) |
| R10 | Capabilities as captured values with classifiers (`Control`, `Unscoped`) and `.rd` read-only views | [Scala 3](../languages/scala3/effects.md#capability-classes-uses-classifiers) |
| R11 | `uses` clauses on modules/classes declaring global capabilities | [Scala 3](../languages/scala3/effects.md#capability-classes-uses-classifiers) |
| R12 | Linear root `IO` (no `Fork`, no `Drop`) as the ordering mechanism | [Vine](../languages/vine/effects.md#the-linear-io-handle) |
| R13 | No services-with-defaults: Clock/Random named in rows, default handler at `main` | [TS question 1](../languages/typescript-effect/effects.md#questions-for-us) |
| R14 | A two-valued phase on every function type, forbidding infrastructure at runtime and runtime calls at deploy | [Wing effects §3](../languages/wing/effects.md#3-phases-as-a-coarse-colour) |
| R15 | Rows with duplicate labels and no subtyping: principal, terminating unification without "lacks" constraints. Cost: duplicates show in inferred types until `override` | [Koka §2](../languages/koka/effects.md#rows-are-ordered-sets-with-duplicates) |
| R16 | `div` and heap state `st<h>` as effects, with `run` erasing a heap that cannot escape by rank-2 polymorphism (proved sound in a strict setting). Cost: a weak termination checker makes `div` noisy | [Koka §9](../languages/koka/effects.md#ref-and-run-first-class-state-encapsulated-by-types) |
| R17 | Effect types as requirements on the caller, polymorphic by second-class blocks, with no effect variables in signatures or errors. Cost: `/ {}` is not purity; functions split into blocks and boxed values | [Effekt §7](../languages/effekt/effects.md#7-contextual-effect-polymorphism-no-effect-variables) |
| R18 | Capture sets on first-class closures (`() => Unit at {io, r}`), inferred; a parameter can demand `at {}`. Cost: capture inference with continuations "not fully algorithmic"; open soundness bug #1176 | [Effekt §9](../languages/effekt/effects.md#9-boxes-and-capture-sets) |
| R19 | Built-in I/O as unhandleable resources tracked only in captures; user effects as interfaces. Cost: `io` is too coarse for IAM | [Effekt §10](../languages/effekt/effects.md#10-built-in-resources-io-async-global) |
| R20 | A zero-size, non-escaping handler token (`Handler.t @ local`) plus a one-bit `yielding` mode instead of rows; used by js_of_ocaml to decide which functions need CPS. Cost: says whether, not which | [OxCaml](../languages/oxcaml/effects.md#the-safe-interface-a-handler-token) |
| R21 | Modal effect types: effects as modes on the context, so unannotated `map` is effect-polymorphic. Research (OOPSLA 2025), not in OxCaml | [OxCaml typed effects](../languages/oxcaml/effects.md#typed-effects-research-status) |
| R22 | A per-object read/write list (`Global` with `Input`/`Output`/`In_Out`/`Proof_In`), generated from bodies and checked when written; printable (`--flow-show-gg`); a project can demand it be declared. Cost: no polymorphism for higher-order code | [SPARK](../languages/spark/effects.md#global-data-effects-as-a-checked-list) |
| R23 | Abstract state with refinement: a public name for a group of private resources, coarse permissions checked against fine ones | [SPARK](../languages/spark/effects.md#abstract-state-naming-resources-a-caller-cannot-see) |
| R24 | Information-flow contracts (`Depends`) as an optional layer over rows (a secret never reaches a log) | [SPARK](../languages/spark/effects.md#depends-information-flow) |
| R25 | External-state flags (`Async_Writers`, `Async_Readers`, `Effective_Reads`, `Effective_Writes`) for calls to other systems that the prover must not optimise away | [SPARK](../languages/spark/effects.md#volatile-and-external-state) |
| R26 | A small fixed effect set with `<>` meaning pure and total, as a cheap purity/termination check for proofs and helpers. Cost: names no resource | [ATS](../languages/ats/effects.md#effect-tags-on-function-types) |
| R27 | Mutated paths on the signature (`mut(self)`, `entity in world.entities[] mut`) as a declared mutation effect | [Valen](../languages/vale/successor.md#valens-version-paths) |
| R28 | Access effects (`let`/`inout`/`sink`/`set`) per parameter as the ownership half of a row | [Hylo](../languages/hylo/effects.md#access-effects-are-the-effect-system) |
| R29 | One effect mechanism designed in from the start, rather than separate colours retrofitted later (Rust's keyword generics, Swift's `reasync`, both abandoned) | [Rust](../languages/rust/effects.md#the-keyword-generics--effect-generics-initiative), [Swift §9](../languages/swift/effects.md#9-effects-as-function-colours) |
| R30 | Modes over an inferred effect system: reading state, choosing nondeterministically, updating state and temporal reasoning as separate capabilities; `pure` = "adds no read"; at most one assignment per state variable per step. Cost: Quint's checker has no proofs ("we don't get any proven properties") and works around unifying unions of effect variables | [Quint](../languages/tla/type-system.md#quint-modes-are-an-effect-system) |
| R31 | A lattice of effect labels with checker-inserted binds and lifts, so direct-style code is monadic underneath; termination, ghostness, nondeterminism and divergence as separate labels (`Tot`, `GTot`, `Nd`, `Div`). Cost: no effect polymorphism | [F* §1](../languages/fstar/effects.md#1-the-model-labels-lifts-and-direct-style) |
| R32 | Specifications as ordinary types (an implicit `squash` binder plus a result refinement) rather than as indices on computation types. Cost: compositional WP reasoning moves into libraries (Pulse) | [F* §2](../languages/fstar/effects.md#the-2026-simplification) |
| R33 | Heap frames (`reads`/`modifies`) as the "what it touches" effect, carried by function values (`f.reads`), with `{:concurrent}` meaning empty frames. Cost: frames are SMT obligations, not type checks | [Dafny](../languages/dafny/effects.md#1-functions-versus-methods-the-only-effect-split) |
| R34 | Divergence as a declared, contagious property (`decreases *` in Dafny; `Div` and Pulse's `divergent fn` in F*), excluded from anything used in specifications | [Dafny §4](../languages/dafny/effects.md#4-non-termination), [F* §6](../languages/fstar/effects.md#6-state-exceptions-and-resources-in-pulse) |
| R35 | "May this code throw?" typed separately from "what may it throw?" (`Path` beside `es`), so linear resources are touched only on paths that cannot abort | [Idris 2 §3](../languages/idris2/effects.md#why-path-exists-linearity-and-exceptions-do-not-mix) |
| R36 | A linear world token in `IO`, so the world is never duplicated or dropped. Cost: proves sequencing, not which effects happen; `unsafePerformIO` breaks it | [Idris 2 §1](../languages/idris2/effects.md#1-io-is-a-linear-world-passing-function) |
| R37 | Effects as Boolean set formulas (`+`, `&`, `~`, `-`) with complete inference by Boolean unification; handling is difference. Cost: NP-hard unification, needs aggressive simplification; formulas in error messages; principal types only modulo equivalence | [Flix §2](../languages/flix/effects.md#2-effects-are-set-formulas) |
| R38 | Effect exclusion (`ef - Block`), upper bounds (`{(StdOut + StdErr) - ef}`) and disjointness (`{ef2 - ef1}`) for callbacks, recasting documented "must not" rules (59 found in open-source code). Cost: the paper's term-level `without` did not survive | [Flix §4](../languages/flix/effects.md#effect-exclusion) |
| R39 | Abstraction-site sub-effecting only: lambdas and local defs may over-declare, top-level functions must name exactly their effects. Cost: `checked_ecast` for fixed signatures | [Flix §4](../languages/flix/effects.md#sub-effecting) |
| R40 | Absence and presence variables in rows (`Op-`, `Op{_}`) as a negative capability without subtyping | [Links §2](../languages/links/effects.md#2-effect-rows-on-arrows) |
| R41 | Associated effects: an effect member of a trait chosen per instance, so one abstraction covers pure and effectful implementations (`Dividable.Aef`) | [Flix §7](../languages/flix/effects.md#7-associated-effects) |
| R42 | Heap effects `Read[r]`/`Write[r]` per region in the same algebra as other effects, removed at the region's end and erased before code generation; regions fixed by types before effects (stratified inference). Cost: regions scope mutation only; spawned threads may touch only `Global` | [Flix §9](../languages/flix/effects.md#9-regions-and-heap-effects) |
| R43 | "May run on target T" as an effect: `wild` marks code that cannot be translated to SQL, so a query is accepted only if it normalizes to one SQL query; generalized, a closure deploys to a target iff its row is within the target's. Cost: coarse when one label covers all I/O; needs every primitive's location in its effect | [Links tiers §8](../languages/links/tiers.md#8-the-database-tier-translation-guaranteed-by-an-effect), [§13](../languages/links/tiers.md#13-options-this-suggests) |
| R44 | Give every effect label an operational meaning (handlers, per-effect compilation, or a capability IAM is read from) or drop the row: PureScript removed a phantom `Eff` row after four years | [PureScript §2](../languages/purescript/effects.md#2-the-eff-row-and-why-it-was-removed) |
| R45 | Polymorphic effects (`Emit[t]`). Cost: in Flix one instantiation per function, because `F[t]` is one set element | [Flix §6](../languages/flix/effects.md#polymorphic-effects-experimental-077) |
| R46 | Sidedness ("server", "client", "deploy") as effect labels, with `rpc` as a handler that removes `Server` from client code, instead of a whole-program analysis | [Ur/Web question 4](../languages/urweb/assessment.md#questions-it-raises), [typed-web §10](../languages/urweb/typed-web.md#10-tiering-one-source-two-targets) |
| R47 | An inferred effect lattice (`consistent`, `effect_free`, `nothrow`, `terminates`, `notaskstate`, `noub`, `reset_safe`) printed on demand (`Base.infer_effects`) and used by the optimizer; overrides as proof obligations rather than unchecked assertions | [Julia §5](../languages/julia/effects.md#5-the-compilers-effect-analysis) |

### Handlers, services, Layers

| # | Option | Source |
| --- | --- | --- |
| H1 | Handler as a recursive function over requests, state threaded by recursion; result type may differ (`(r, Map k v)`) | [Unison §1](../languages/unison/effects.md#handlers-handle--with-cases-resume) |
| H2 | Provider struct with `init`, `drop(exit)` and operations, scoped to a `provide` block | [Ship](../languages/ship/effects.md#services-and-provide) |
| H3 | `provide { A, B } { … }` block form | [Blood](../languages/blood/effects.md#swapping-handlers-provide-real) |
| H4 | Layers: dependencies at construction, never in service methods | [TS §6](../languages/typescript-effect/effects.md#6-layers) |
| H5 | Memoize Layers by content hash instead of reference | [TS question 4](../languages/typescript-effect/effects.md#questions-for-us) |
| H6 | Static dispatch when the handler is known, dynamic otherwise (Blood appears to do only the static half, Inferred medium) | [Blood](../languages/blood/effects.md#how-dispatch-works), design.md §7.4 |
| H7 | Tail-resumptive handlers compiled natively, everything else via an interpreter | [Unison runtime](../languages/unison/runtime.md#native-code-three-attempts) |
| H8 | One-shot in production, multi-shot only for verifier search | [design.md open question 11](../design.md#open-question-11-continuations) |
| H9 | Extensible `do` elaboration retargeted to handlers | [Lean](../languages/lean4/effects.md#what-we-take) |
| H10 | Applicative `and!` so independence is visible (batching, parallel grants) | [F#](../languages/csharp/effects.md#52-applicative-and-and-bounded-concurrency) |
| H11 | Exception-filter-style handlers that inspect without capturing (observability) | [C#](../languages/csharp/effects.md#11-unchecked-and-invisible) |
| H12 | Cold effects only, with a runner; no hot tasks | [C# question 1](../languages/csharp/effects.md#questions-for-us), F# `async` |
| H13 | Services implemented by layers with no continuations; pausing marked by `suspends` on the op and done by the runtime | [Blood](../languages/blood/effects.md#suspends-operations-that-may-pause-real) |
| H14 | Layers with parameters and `let` state, their own `needs`, grouped into bundles (`std.sys.Host`) | [Blood](../languages/blood/effects.md#services-layers-handlers) |
| H15 | Operation kinds declared on the effect (`val`/`fun`/`ctl`/`final ctl`/`raw ctl`) and checked at every handler: tail-resumptive ops cost a virtual call, `final ctl` builds no continuation, full continuations stay available. Cost: a kind system users must learn | [Koka §4](../languages/koka/effects.md#operation-kinds-and-what-each-costs) |
| H16 | `linear effect`: statically one-shot, tail-resumptive effects that remove the monadic translation from all code using them (a precedent for "one-shot by default, multi-shot as an explicit kind", open question 11) | [Koka §4](../languages/koka/effects.md#4-declaring-effects-and-operations) |
| H17 | Evidence passing with canonical vectors: constant-offset handler lookup when rows are closed, continuations from RC'd closure chains, portable to C, Wasm and JS. Cost: a `yielding` test after every effect-polymorphic call; allocation per non-tail-resumptive op | [Koka §13](../languages/koka/effects.md#13-how-handlers-compile-evidence-passing) |
| H18 | Lexical handlers by capability passing: no accidental handling, no run-time search, two instances are two names. Cost: second-class functions | [Effekt §5–6](../languages/effekt/effects.md#6-capability-passing-style) |
| H19 | Named and scoped handler instances (`ev<file<s>>`, rank-2 scope) for "this instance of this service"; umbrella effects create instances dynamically. Cost: unscoped instances fail at run time; umbrella restrictions unenforced | [Koka §8](../languages/koka/effects.md#8-named-and-scoped-handlers-handler-instances) |
| H20 | `resume` valid only while its clause runs; long-lived resumptions are an explicit kind (`raw ctl`) with manual finalization. Cost: violations are run-time aborts | [Koka §6](../languages/koka/effects.md#the-rules-on-resume-2026) |
| H21 | Resumptions as boxable blocks whose capture set bounds where they may be called | [Effekt §4](../languages/effekt/effects.md#4-resuming-never-once-many) |
| H22 | Segmented, reference-counted stacks with stable prompts: O(1) one-shot capture/resume, copy only when shared, `var`s addressed from the prompt. Cost: re-entrant resumption panics; native only | [Effekt §18](../languages/effekt/effects.md#18-how-handler-overhead-is-removed) |
| H23 | Fibers as growable heap stack segments with one-shot continuations: ns-scale `perform`, ~1% overhead on effect-free code. Cost: no multi-shot; C and JS frames block effects | [OxCaml](../languages/oxcaml/effects.md#how-fibers-work-pldi-2021) |
| H24 | Bidirectional effects: an operation may itself require effects, raised at its call site (`resume { do exc(…) }`) | [Effekt §12](../languages/effekt/effects.md#12-bidirectional-effects) |
| H25 | Implicit parameters (givens) as typed, scoped, statically resolved injection | [Hylo](../languages/hylo/effects.md#resources-and-scopes) |
| H26 | Fiber-local dynamic variables inherited by child fibers (`Dynamic`), the nearest built-in to `FiberRef`; Swift's `@TaskLocal` and Julia's `ScopedValue` (which also carries the 1.14 cancellation token) are the same with a default instead of a type error | [Julia §3](../languages/julia/effects.md#3-scoped-values-dynamic-scope-across-tasks), [OxCaml](../languages/oxcaml/effects.md#fiber-local-dynamic-variables-oxcaml), [Swift §10](../languages/swift/effects.md#10-task-local-values-as-dependency-injection) |
| H27 | Masking (`mask<l>`) and `override` for effect abstraction under dynamic binding | [Koka §7](../languages/koka/effects.md#7-masking-overriding-and-duplicate-labels) |
| H28 | Value-level capabilities with an `ST`-style scope variable (Bluefin): handlers pass capabilities as arguments, escape is a type error, two effects of one type are two variables. Cost: an argument per effect; rank-2 types | [Haskell §6.6](../languages/haskell/effects.md#66-bluefin-real-bluefin-module-docs) |
| H29 | Analytic effects: a typed wrapper over a direct-style runtime (`ReaderT IO` with an effect array, static or dynamic dispatch per effect), for predictable cost and `bracket`. Cost: no multi-shot continuations | [Haskell §6.5](../languages/haskell/effects.md#65-effectful-real-effectfuldispatchdynamic-with-its-filesystem-example) |
| H30 | A fixed, documented semantics for scoped operations before handlers ship, with the effect semantics zoo as acceptance tests; elaboration of higher-order operations into first-order ones (hefty algebras) as one principled option | [Haskell §4](../languages/haskell/effects.md#4-higher-order-effects-and-the-semantics-zoo), §2.18 |
| H31 | Multi-shot delimited continuations with prompt tags as the single control primitive; exceptions, parameters, generators and handlers as libraries on top. Cost: re-entry semantics for every resource protocol; capture cost; no effect types | [Racket](../languages/racket/effects.md#options-this-suggests) |
| H32 | Continuation marks for dynamic context (request ids, tracing, handler chains) that keep tail position. Cost: runtime support ("3-4 times as fast as a library-based implementation" natively) | [Racket §3.6](../languages/racket/effects.md#36-continuation-marks) |
| H33 | Delimited-control primops in the runtime (`prompt#`/`control0#`, copying stack slices), so multi-shot handlers are possible even if the default library does not use them. Cost: GHC's safe API never arrived | [Haskell §6.8](../languages/haskell/effects.md#68-eff-and-ghcs-delimited-continuation-primops) |
| H34 | Interaction trees as the semantic core: effects as signatures, handlers `E ~> itree F` folded by `interp`, `≈` as the equational theory, executable. Cost: classical axioms and UIP in the library; coinduction for every loop proof | [Rocq §4](../languages/rocq/effects.md#4-interaction-trees) |
| H35 | User effects from a representation monad with `reflect` (define actions) and `reify` (run and reason about effectful code as a pure function) | [F* §3](../languages/fstar/effects.md#3-user-defined-effects-representation-reify-and-reflect) |
| H36 | A component replaced by its abstraction per test (`{ Abstract -> Real }`), with `refines` tests checking the abstraction | [P overview](../languages/p/assessment.md#what-to-take-as-options) |
| H37 | Effects as data returned from pure listeners (`{ post_state, effects }`) and interpreted by a framework-supplied handler (`apply_custom_effect`) | [Quint Choreo](../languages/tla/effects.md#effects-as-data-choreo) |
| H38 | Units: first-class components with signatures, linked and checked at link time, as a statically linked Layer precedent | [Racket §10](../languages/racket/effects.md#10-what-racket-has-and-lacks-against-effect) |
| H39 | Default handlers keyed to entry points: `main` and tests may leave an effect unhandled and the compiler inserts its `@DefaultHandler`, so rows stay honest and swappable. Cost: one default per effect, no configuration | [Flix §6](../languages/flix/effects.md#default-handlers) |
| H40 | Middleware handlers that intercept and re-raise (retry, circuit breaker, rate limit, chroot, allow-list, dry run, in-memory FS), each adding its own effects to the type. Cost: order semantic and untyped; no lifetime or sharing | [Flix §8](../languages/flix/effects.md#middleware-handlers-that-re-raise) |
| H41 | Effect hierarchies with explicit "run leaf into parent" handlers (`FileExists` → `FileTest`) for least privilege per operation without subtyping. Cost: a handler per edge | [Flix §8](../languages/flix/effects.md#an-effect-hierarchy-for-least-privilege) |
| H42 | Purity reflection resolved by effect-aware monomorphization: a library picks a parallel or lazy implementation when its argument is pure. Cost: whole-program compilation; only pure vs impure | [Flix §10](../languages/flix/effects.md#10-purity-reflection) |
| H43 | Shallow and parameterised handlers beside deep ones (shallow for state machines; a parameter threaded through resumptions). Cost: shallow handlers not compiled to CPS JS in Links | [Links §4](../languages/links/effects.md#4-handlers-deep-shallow-parameterised) |
| H44 | Handlers as a library over a free monad on row-typed variants (`Run`), multi-shot with no compiler support. Cost: allocation per operation; opt-in stack safety | [PureScript §4](../languages/purescript/effects.md#4-run-extensible-effects-on-variant-functors) |
| H45 | Supervision as part of the Layer graph: ordered start, reverse shutdown with per-child budgets, restart strategies (`one_for_one`, `one_for_all`, `rest_for_one`) with intensity limits and escalation. Cost: restart needs idempotent construction and loses in-flight messages | [Elixir §4](../languages/elixir/effects.md#4-supervision-trees-lifecycle-as-structure) |
| H46 | Multi-shot handlers on a host with no stack capture by frame copying (capture by unwinding), with a cheaper path for control-pure code. Cost: a `Result` allocation and a type test per effectful call; no published benchmark | [Flix runtime](../languages/flix/runtime.md#effect-handlers-on-the-jvm) |

### Errors

| # | Option | Source |
| --- | --- | --- |
| E1 | Typed failures vs defects, with a flat `Cause` listing every reason (`Fail`/`Die`/`Interrupt`) | [TS §2](../languages/typescript-effect/effects.md#2-errors) |
| E2 | Error tags as nominal identities (no duplicate-tag collision) | [TS](../languages/typescript-effect/effects.md#tagged-errors-and-selective-handling) (problem stated) |
| E3 | Polymorphic error tags matched in the same `match` as success | [Ship](../languages/ship/effects.md#error-rows) |
| E4 | Inferred error sets + exhaustive handling forcing callers to update | [Zig](../languages/zig/effects.md#error-sets-and-error-unions) |
| E5 | Instantiate the error at `Empty` to prove infallibility | [Lean](../languages/lean4/effects.md#exceptions) |
| E6 | `try` provides the capability; returning a closure that captures it is rejected | [Scala 3](../languages/scala3/effects.md#checked-exceptions-canthrow) |
| E7 | Roots (top level, comptime, `drop`, tests) must handle every error | [Ship](../languages/ship/effects.md#error-rows) |
| E8 | `errdefer`: cleanup only on the error path | [Zig](../languages/zig/effects.md#error-sets-and-error-unions) |
| E9 | Error return traces per `try` hop, nearly free on success | [Zig](../languages/zig/effects.md#error-sets-and-error-unions) |
| E10 | Error accumulation (`validate`, `all(…, { mode: "result" })`) beside fail-fast | [TS](../languages/typescript-effect/effects.md#error-operators) |
| E11 | Swallowed failures as compile errors (a catch-all that drops the failure; an arm the body can't raise) | [Blood](../languages/blood/effects.md#typed-failure-fails-fail-trycatch--real) |
| E12 | One thrown type per function, `Never` for "cannot throw", generic `E` subsuming `rethrows`. Cost: no unions, so several sources become `any Error` | [Swift §1](../languages/swift/effects.md#typed-throws-se-0413-swift-60) |
| E13 | A postcondition per propagated exception (`Exceptional_Cases`), proved; `Exit_Cases` partitioning inputs by exit kind; unannotated procedures assumed not to propagate | [SPARK](../languages/spark/effects.md#exceptions) |
| E14 | Error behaviour specified exactly (`aborts_if` as a biconditional; an unlisted abort fails verification), with partial mode as an explicit opt-out | [Move verification](../languages/move/verification.md#aborts_if-is-a-biconditional) |
| E15 | Transaction-wide rollback instead of handlers: linear values can't leak on error, no cleanup code. Cost: only where a transaction boundary exists | [Move](../languages/move/effects.md#transactions-as-the-unit-of-atomicity) |
| E16 | An error result that hands the resource proof back (`fclose1` returns the `FILE_v` view on failure) | [ATS](../languages/ats/effects.md#options-and-error-results) |
| E17 | Failure as an ordinary effect whose only operation never resumes (`final ctl throw-exn`), so `finally` runs on the unwind; errors as values and as effects convert both ways (`try`/`untry`) | [Koka §10](../languages/koka/effects.md#10-exceptions-and-errors) |
| E18 | Panics separate from errors, configurable unwind or abort per build. Cost: untracked; unwinding needs landing pads | [Rust](../languages/rust/effects.md#panic-unwinding-or-aborting) |
| E19 | A failure-compatible protocol (`IsFailure`/`PropagateFailure`/`Extract`) with `:-`, and `:- expect` (halt), `:- assert` (prove success), `:- assume` variants. Cost: one canonical result type per ecosystem | [Dafny §2](../languages/dafny/effects.md#2-errors-failure-compatible-types-and-the-elephant-operator) |
| E20 | Exceptions whose postcondition is an ownership protocol per payload; a reachable unhandled raise is a verification failure; exact ownership transfer at every jump, including `return` and `break`. Cost: extraction not yet supported (Dec 2026); no polymorphism over raising | [F* §6](../languages/fstar/effects.md#exceptions) |
| E21 | Skip-on-error for hand-written policies, deny-on-error (or rejection at build) for generated ones | [Cedar effects §5](../languages/cedar/effects.md#5-options-this-suggests) |
| E22 | An ordered error list with membership proofs, where only `handle` removes an element | [Idris 2 §3](../languages/idris2/effects.md#exceptions-handlers-state) |
| E23 | Recoverable errors as values or as an effect whose operation returns `Void` (cannot resume), bugs as aborts, by written principle (the Midori split) | [Flix §12](../languages/flix/effects.md#12-errors) |
| E24 | Errors catchable only as a boolean (`tryEval`), so evaluation order stays unobservable; wiring errors uncatchable (`abort`) | [Nix §3](../languages/nix/effects.md#3-errors) |
| E25 | Errors as values in the lattice (bottom with a message), with `try` naming exactly which absent references are tolerated | [CUE §2](../languages/cue/effects.md#2-errors-are-values) |
| E26 | A raise cancels every linear value its discarded continuation held, so peers on session channels fail too | [Links §5](../languages/links/effects.md#exceptions-over-session-channels) |
| E27 | Abort-only errors inside an undoable transaction, with conflicts retried invisibly | [Ur/Web §3](../languages/urweb/effects.md#3-errors) |

### Concurrency, cancellation, resources

| # | Option | Source |
| --- | --- | --- |
| C1 | Structured concurrency with four fork lifetimes (child, detach, scoped, in-scope) | [TS §3](../languages/typescript-effect/effects.md#four-lifetimes) |
| C2 | Concurrency itself as a capability in the row (`Tasks`, `Par`) | [Blood](../languages/blood/effects.md#concurrency-structured-tasks-real), design.md §7.5 |
| C3 | Only immutable `@ shared` values cross domains | [Ship](../languages/ship/effects.md#crossing-domains-with--shared) |
| C4 | Lock levels as ghost arguments for proven deadlock freedom | [Rattle §4](../languages/rattle/effects.md#4-threads-and-deadlock-freedom) |
| C5 | A model checker with replayed, shrunk schedules for concurrent code (`pkg/verify`) | [Blood tooling](../languages/blood/tooling.md#testing) |
| C6 | `Effect.tx` as one atomic step the verifier can treat as a unit | [TS question 5](../languages/typescript-effect/effects.md#questions-for-us) |
| C7 | Asynchronous interruption with uninterruptible regions — or interruptibility as a row | [TS question 2](../languages/typescript-effect/effects.md#questions-for-us) |
| C8 | `canceled { … }` postconditions per `await` | [Rattle §5](../languages/rattle/effects.md#5-async-and-cancellation) |
| C9 | Release receives the `Exit` (rollback pattern) | [TS §4](../languages/typescript-effect/effects.md#acquirerelease-and-acquireuserelease) |
| C10 | Linear must-consume handles (`linear`, `uses Must`, `escape Never`) | [Blood](../languages/blood/assessment.md#4-linear-must-consume-ownership-marked-at-the-call-site-real), [Ship runtime](../languages/ship/runtime.md) |
| C11 | Affine handles returned by every operation, even on failure | [Bend 2](../languages/bend2/effects.md#handles) |
| C12 | Schedules as values (`max`, `min`, `concat`, `modifyDelay` from the error) | [TS §7](../languages/typescript-effect/effects.md#7-schedules) |
| C13 | Capability-split views (`Enqueue`/`Dequeue`) | [TS §9](../languages/typescript-effect/effects.md#9-state-and-coordination) |
| C14 | Glitch-free batched signals as a runtime service | [Ship](../languages/ship/effects.md#signals) |
| C15 | Auto-await every call (no promises in user code), with parallelism left to infrastructure | [Wing effects §2](../languages/wing/effects.md#2-inflight-is-implicitly-async) |
| C16 | Lifecycle hook as a closure returned from start (`cloud.Service`) | [Wing effects §5](../languages/wing/effects.md#5-resource-lifecycle) |
| C17 | `scope`/`fork` lowered onto a scheduler service whose layers are swappable: work-stealing pool, blocking threads, seeded deterministic fibers | [Blood](../languages/blood/effects.md#concurrency-structured-tasks-real) |
| C18 | `shareable` on an `extern service` as the declared thread-safety of foreign code a fork may reach | [Blood](../languages/blood/effects.md#ffi-is-an-effect-extern-service-real) |
| C19 | Cancellation as an effect: cancelled awaits resume with `Cancel`, the strand calls `discontinue` (a `final ctl`) and `finally` clauses run, so `timeout` composes over any async code | [Koka §12](../languages/koka/effects.md#cancellation-is-an-effect) |
| C20 | Cancellation by dropping the suspended computation: composable `select`/timeouts with no runtime support. Cost: no awaited cleanup; data loss is per-method prose ("cancellation safety") | [Rust](../languages/rust/effects.md#cancellation-by-drop-and-cancellation-safety) |
| C21 | Cancellation shields, sub-scopes and composable deadlines ("the 'nearest' deadline is the effective one") over cooperative cancellation | [Swift §4](../languages/swift/effects.md#4-cancellation) |
| C22 | Structured `spawn`/`await` on stackful coroutines, no `async` colour; spawned work borrows the spawner's frame. Cost: a stack per in-flight task; hard to lower to JS | [Hylo](../languages/hylo/effects.md#structured-concurrency-without-colouring) |
| C23 | Compile-time data-race freedom by isolation domains + `Sendable` + region analysis (`sending`) | [Swift §6](../languages/swift/effects.md#6-sendable-and-region-based-isolation) |
| C24 | Data-race freedom by modes (`portable`, `contended`) with capsules for shared mutable state, proved in Iris (POPL 2025) | [OxCaml memory §11](../languages/oxcaml/memory.md#11-concurrency) |
| C25 | Control-flow linearity: an operation's type says whether its continuation may resume more than once, and linear values may not be captured by one that can (POPL 2024). Implemented in Links (`=@`, `lindo`, `xlin`), off by default | [Effekt §17](../languages/effekt/effects.md#17-effects-and-linearity), [Links §8](../languages/links/effects.md#8-linear-values-meet-multi-shot-continuations) |
| C26 | Handler clauses that run on suspend and resume (`on suspend` / `on resume`, dynamic wind) for resource bracketing under capture. Research branch only | [Effekt §15](../languages/effekt/effects.md#15-resources-and-finalization) |
| C27 | Linear futures and messages (Higher RAII): a promise must be fulfilled, a receiver can't drop unhandled messages | [Vale §4](../languages/vale/effects.md#4-resources-and-must-call-protocols) |
| C28 | Hot potatoes: values with no abilities as obligations a transaction must discharge (flash loans, the three-step upgrade) | [Move](../languages/move/effects.md#must-use-obligations-the-hot-potato-as-an-effect) |
| C29 | A dropped guard as rollback (`DropGuard`, with `dismiss` on success) | [Rust](../languages/rust/effects.md#dropguard-1100) |
| C30 | `defer` bodies that may `await`, run to completion under a cancellation shield | [Swift §1](../languages/swift/effects.md#defer) |
| C31 | Linear lock tokens (`locked_v`) and session-typed channels with proved global progress | [ATS](../languages/ats/effects.md#async-concurrency-and-cancellation), [session types](../languages/ats/effects.md#session-types) |
| C32 | Whole-program data-race check over a static task set, plus one VC per caller/protected-object pair for the priority ceiling | [SPARK](../languages/spark/effects.md#concurrency-tasks-protected-objects-ravenscar-and-jorvik) |
| C33 | STM with `retry` and `orElse`, typed so that only transactional effects run inside a transaction | [Haskell §8](../languages/haskell/effects.md#stm-composable-blocking-transactions) |
| C34 | Masking as part of the runtime model: acquisition uninterruptible by default, interruptible blocking points named | [Haskell §7](../languages/haskell/effects.md#mask-and-bracket) |
| C35 | Custodian trees as the unit of resource ownership and memory accounting, separate from lexical cleanup. Cost: two cleanup mechanisms | [Racket §7](../languages/racket/effects.md#7-custodians-hierarchical-resource-management) |
| C36 | Concurrent ML events (`sync`, `choice-evt`, `wrap-evt`, `nack-guard-evt`) as the concurrency algebra. Cost: unfamiliar to most programmers | [Racket §8.2](../languages/racket/effects.md#82-events-and-sync-concurrent-ml) |
| C37 | Several parallelism primitives with different sharing guarantees (futures, places with immutable messages, parallel threads with the machine's memory model) | [Racket §8](../languages/racket/effects.md#8-threads-and-parallelism) |
| C38 | Linear handles indexed by protocol state, with `Res` results whose next state depends on a run-time value; session types computed from one global protocol | [Idris 2 §4](../languages/idris2/effects.md#4-linear-resources-and-indexed-monads) |
| C39 | `defer` checked from its precondition to `emp`, and exact ownership at every exit, as a static `acquireRelease` | [F* §6](../languages/fstar/effects.md#cleanup-defer) |
| C40 | Actors with FIFO queues and per-state `defer`/`ignore`; "every event handled, deferred or ignored" as a default check | [P effects](../languages/p/effects.md#defer-and-ignore-the-queue-as-part-of-the-state) |
| C41 | Interleave only at communication points (`send`, `new`, `receive`), sound when private steps commute; or a per-step reduction obligation (receives, one time-dependent op, sends) | [P overview](../languages/p/assessment.md#questions-it-raises), [Dafny IronFleet](../languages/dafny/effects.md#ironfleet-concurrency-as-state-machines-plus-reduction) |
| C42 | Structured, level-triggered cancellation: a tree of token sources with escalating severities, the token in a scoped value, blocking operations that take `cancel`, shields by `cancel = nothing`, and asynchronous reset of code proven `reset_safe` | [Julia §4](../languages/julia/effects.md#4-cancellation-new-in-114) |
| C43 | Cancellation by killing an isolated process that owns its resources. Cost: no cleanup on `:kill`; late replies left in mailboxes | [Elixir §6](../languages/elixir/effects.md#6-timeouts-and-cancellation) |
| C44 | Fibers with cancelers supplied by each async primitive, `bracket` with uncancellable acquire and release, `supervise`, `invincible`, racing that cancels losers | [PureScript §3](../languages/purescript/effects.md#3-aff-asynchronous-effects-fibers-cancellation) |
| C45 | Threads tied to a lexical region and joined at its end, whose bodies may keep only primitive effects (algebraic effects handled inside) | [Flix §13](../languages/flix/effects.md#13-concurrency-and-parallelism) |
| C46 | Demand-driven back-pressure between stages (consumers ask for N events) | [Elixir §7](../languages/elixir/effects.md#7-back-pressure) |
| C47 | Cooperative client threads switching only at named points plus serializable server transactions, so the whole system has one interleaving of atomic steps | [Ur/Web §5](../languages/urweb/effects.md#5-client-concurrency-cooperative-threads) |

### Distribution and IAM

| # | Option | Source |
| --- | --- | --- |
| D1 | Closures shipped by hash; receiver fetches missing hashes | [Unison §2](../languages/unison/effects.md#2-distributed-computing-the-remote-ability) |
| D2 | `Location g`: a target's abilities as a phantom, so shipping code it can't run is a type error | [Unison](../languages/unison/effects.md#forking-computations-to-locations) |
| D3 | Same program, swapped outermost handler for local vs production | [Unison §3](../languages/unison/effects.md#same-code-swapped-interpreter) |
| D4 | The deployment's row is its capability set — refined per resource for IAM | [Unison](../languages/unison/effects.md#the-deployments-ability-row-is-the-capability-set), design.md §11.2 |
| D5 | Cross-check the row against reachable `extern`s (`validateSandboxed`) | [Unison metaprogramming](../languages/unison/metaprogramming.md) |
| D6 | FFI as `extern service`: each foreign symbol is an operation needing a capability, so each cloud API is a grant unit | [Blood](../languages/blood/effects.md#ffi-is-an-effect-extern-service-real) |
| D7 | Schema hash checked at handshake — hashed over the derived codec | [Ship RPC](../languages/ship/effects.md#schema-groups-and-hashes) |
| D8 | Promise pipelining on not-yet-returned capabilities (1 RTT) | [Ship](../languages/ship/effects.md#1-rtt-promise-pipelining) |
| D9 | Remote signals: snapshot then coalesced deltas, swappable transports | [Ship](../languages/ship/effects.md#remote-signals) |
| D10 | `Remote.Value`: move the function to the data | [Unison](../languages/unison/effects.md#distributed-data-remotevalue) |
| D11 | Durable steps keyed by name + idempotency key, durable sleep, compensation | [TS §13](../languages/typescript-effect/effects.md#13-durable-workflows-and-clusters-effectworkflow-effectcluster) |
| D12 | Typed durable tables with transactions; versioned types by `@id` instead of by hash | [Unison storage](../languages/unison/effects.md#typed-durable-storage), [what we leave](../languages/unison/effects.md#what-we-leave) |
| D13 | Capture checking forbids a shipped closure from holding a `cap` (`any.except[Control]`) | [Scala 3](../languages/scala3/effects.md#capture-checking-vs-our-cap-kind-and-rows) |
| D14 | Operations per captured resource inferred from call sites, followed transitively (`_liftMap`, `collectLifts`) | [Wing phases §6.3](../languages/wing/phases.md#63-lift-qualification), [§6.4](../languages/wing/phases.md#64-transitive-lifts) |
| D15 | A resource-owned hook from operations to policy and environment, per host type (`onLift(host, ops)`) | [Wing phases §6.5](../languages/wing/phases.md#65-onlift-from-operations-to-iam-and-environment) |
| D16 | A scoped, checked escape hatch naming objects and operations (`lift {obj: [ops]} { … }`) | [Wing phases §6.7](../languages/wing/phases.md#67-explicit-lift-blocks) |
| D17 | Deploy-time unknowns lifted as environment variables on the host (tokens → `WING_TOKEN_*`) | [Wing phases §6.6](../languages/wing/phases.md#66-deploy-time-unknowns-tokens-and-environment-variables) |
| D18 | Granted operations as the client's visible type (`lift({ bucket }).grant({ bucket: ["get"] })` → `put` is a type error) | [Wing phases §10](../languages/wing/phases.md#10-the-same-model-as-a-typescript-library) |
| D19 | Capabilities granted per dependency in the package manifest (`caps: [.Fs, .Net, …]`, `ffi.symbols`); transitive deps get none; `.Unsafe` can't be granted | [Blood](../languages/blood/effects.md#capabilities-in-the-package-manifest-real) |
| D20 | A generated, checked per-object read/write list (`Global`) with abstract groups as the shape of a policy; `Proof_In` = "needed only by the verifier, grant nothing" | [SPARK](../languages/spark/effects.md#what-to-take-options), §2.17 |
| D21 | The capture set of a boxed closure as the policy input for what a shipped closure may hold, with capabilities indexed by resource | [Effekt §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit) |
| D22 | A capture-set boundary for code leaving its scope (`spawn` admits only `{io, async, global}`) as the check for "crosses a stage" | [Effekt §16](../languages/effekt/effects.md#16-async-and-concurrency) |
| D23 | Effect labels indexed by a resource instance (`file<s>`, `ev<file<s>>`) as "this function may write *this* bucket" | [Koka question 4](../languages/koka/effects.md#19-questions-it-raises) |
| D24 | Storable closures as a persistent function's identity plus canonical bytes of captures, layouts derived from the signature, linked lazily; storable only when every capture is | [Move runtime](../languages/move/runtime.md#serialization-of-values-and-closures) |
| D25 | Frames declared per callback parameter (`reads_of<f>`, `modifies_of<f>`), checked against the closures passed in | [Move verification](../languages/move/verification.md#higher-order-specifications-move-24) |
| D26 | Declared read/write object sets per transaction, used both for scheduling and as a permission boundary (Sui), vs sets inferred by speculation (Aptos Block-STM) | [Move](../languages/move/effects.md#concurrency-none-in-the-language-a-lot-in-the-runtime) |
| D27 | Distributed actors: serialize calls through a pluggable actor system, never closures; remote references hold only an id | [Swift §11](../languages/swift/effects.md#11-distributed-actors) |
| D28 | A run-time reentrancy lock per module for stored callbacks (`#[module_lock]`) | [Move](../languages/move/effects.md#reentrancy-and-the-module-lock) |
| D29 | Closures as static code plus a serialisable environment, with captures restricted to top-level bindings (GHC 10.0's fix, because dictionaries are hidden captures) | [Haskell metaprogramming §8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers) |
| D30 | Closures and whole continuations as (code identity, captured data) via a compiler pass (defunctionalization), refusing dynamic context and the mutable store. Cost: identity by syntactic position; run-time errors only | [Racket runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations) |
| D31 | Least privilege stated as two-sided containment, `Need(P) ⊆ Grant ⊆ ⌈Need(P)⌉`, with the operation → action table as a named assumption | [Cedar policies-as-types §5](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment) |
| D32 | Generate the effect operations from SDK models and attach the operation → action map from the Service Authorization Reference at generation time, with an "assumed" marker on hand-filled entries (FAS, unmapped services). Cost: both sources have gaps | [Cedar policies-as-types §2.2](../languages/cedar/policies-as-types.md#22-where-the-action-sets-come-from) |
| D33 | Argument-dependent action sets (`GetObjectVersion` only when a version id is passed) expressed with dependent types | [Cedar policies-as-types §2.1](../languages/cedar/policies-as-types.md#21-operations-as-actions) |
| D34 | Compile each closure's row to a policy template at compile time and link resource ARNs at deploy time, as Cedar links templates | [Cedar policies-as-types §3](../languages/cedar/policies-as-types.md#3-resource-identity-known-only-at-deploy-time) |
| D35 | Keep generated policies in a decidable fragment (literal ARNs, single trailing `*`) and check them with containment queries both ways plus a "no new access" deploy gate (SymCC `implies?`, or Access Analyzer `CheckNoNewAccess`, paid and possibly spurious on `FAIL`) | [Cedar policies-as-types §6](../languages/cedar/policies-as-types.md#6-options-for-checking-containment), [aws-iam §5](../languages/cedar/aws-iam.md#custom-policy-checks) |
| D36 | Logs-based policy generation as a test oracle (does the static policy cover observed calls?), not as the source | [Cedar aws-iam §11](../languages/cedar/aws-iam.md#11-options-this-suggests) |
| D37 | Security contexts per dependency (no host interop, no unchecked casts, optionally no `IO`), so a package's effect set bounds what it can do | [Flix §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies) |
| D38 | An effect lock: hashes of every dependency's public type-and-effect signatures, checked in CI; the deploy-time analogue hashes each runtime closure's effect set and refuses widened permissions | [Flix tooling](../languages/flix/tooling.md#effect-locks-experimental), [Flix overview question 1](../languages/flix/assessment.md#questions-it-raises) |
| D39 | A policy check as a formula in the effect algebra (`programEffects - allowed == {}`), and deployability to a target the same way (`closureEffects - targetEffects == {}`) (analysis from Flix's and Links' questions) | [Flix questions](../languages/flix/effects.md#19-questions-it-raises), [Links tiers §13](../languages/links/tiers.md#13-options-this-suggests) |
| D40 | Ship a closure to a freshly booted copy of the same image (FLAME), linked to the caller, with a pool that scales to zero. Cost: identical code on both sides; full trust between nodes | [Elixir §9](../languages/elixir/effects.md#9-flame-shipping-a-closure-to-another-machine) |
| D41 | No unhandled algebraic effects in shipped code, only primitive ones (Flix's rule for `spawn`), as the serializability rule for closures that cross machines | [Flix question 4](../languages/flix/effects.md#19-questions-it-raises) |
| D42 | Stateless servers by resumption passing: ship the server's continuation in the response. Cost: payloads must be authenticated and versioned, which Links does not do (Next.js: per-build keys) | [Links tiers §4](../languages/links/tiers.md#4-a-call-from-server-to-client-resumption-passing) |
| D43 | Durable jobs by code name plus JSON arguments, enqueued in the same transaction as other writes (Oban) | [Elixir §8](../languages/elixir/effects.md#8-durable-execution-oban) |
| D44 | Session-typed channels across client and server, with disconnection cancelling channels so peers raise | [Links §7](../languages/links/effects.md#7-session-types), [tiers §7](../languages/links/tiers.md#7-the-persistent-server-processes-sockets-distribution) |

### Testing and verification

| # | Option | Source |
| --- | --- | --- |
| T1 | Virtual time as a handler (`TestClock.adjust`, `Timer.Virtual.run`) | [TS §14](../languages/typescript-effect/effects.md#14-testing-time), [Ship](../languages/ship/effects.md#virtual-time-and-select) |
| T2 | Crash-cut sweeps through a simulated two-tier disk (power loss before and after every mutating edge, then a recovery invariant) as the reconciler test model; std code in Blood, no longer only a demo | [Blood](../languages/blood/effects.md#fault-injection-real) |
| T3 | Deliberately failing implementations (`Io.failing`, `FailingAllocator`) | [Zig](../languages/zig/effects.md#stdio-as-a-capability) |
| T4 | Fake and recording layers (`std.r#test.FakeProcess`, a `Stdio` layer that keeps what was written, `Silent: Events`) | [Blood](../languages/blood/effects.md#services-layers-handlers) |
| T5 | A handler that renders a run as a diagram | [Unison](../languages/unison/effects.md#forking-computations-to-locations) |
| T6 | Hoare triples / WP per handler, VCs closed automatically | [Lean verification](../languages/lean4/verification.md) |
| T7 | IO contracts over request/reply logs; `always` after every call beside `ensures` | [Rattle §2](../languages/rattle/effects.md#2-io-is-a-log-of-exchanges) |
| T8 | Proof gate that fails when a proof leans on foreign code | [Bend 2](../languages/bend2/effects.md#foreign-effects) |
| T9 | Test results cached per definition hash | [Blood tooling](../languages/blood/tooling.md#testing) |
| T10 | A local emulator that enforces the derived permissions, so a too-narrow grant fails in tests | [Wing phases §8](../languages/wing/phases.md#8-the-simulator) |
| T11 | Tests as runtime closures, each granted only what its body calls, run on the emulator or a real cloud | [Wing phases §9](../languages/wing/phases.md#9-tests-are-inflight) |
| T12 | One choice stream (`Tape`) behind property tests, seeded schedules and model checking; `--search` shrinks, `--replay TOKEN` reproduces | [Blood tooling](../languages/blood/tooling.md#testing) |
| T13 | A whole deterministic machine as one bundle of layers (`std.sim.Env`: clock, time, sleep, random, fs, net, env, process) | [Blood](../languages/blood/effects.md#fault-injection-real) |
| T14 | Record every FFI input and replay the run exactly; multithreaded replay by recording channel message IDs and mutex versions (design) | [Vale §6](../languages/vale/effects.md#6-perfect-replayability-prototype) |
| T15 | A ladder of effect assurance like SPARK's levels: bronze = flow and data effects checked, silver = no run-time errors, gold = key properties | [SPARK levels](../languages/spark/levels.md#the-ladder) |
| T16 | Print the inferred effect description on demand (`--flow-show-gg`) and let a project demand declared ones | [SPARK](../languages/spark/effects.md#questions-it-raises) |
| T17 | A mechanized core calculus for effect safety (System C in Coq) | [Effekt verification](../languages/effekt/verification.md#the-coq-mechanization) |
| T18 | Higher-order specs that quote an argument's contract (`result_of<f>`, `aborts_of<f>`) and closures that carry inline specs | [Move verification](../languages/move/verification.md#higher-order-specifications-move-24) |
| T19 | Handler laws proved up to `≈` over interaction trees, with the driver that performs events kept as small as possible because it is outside the proof | [Rocq §5](../languages/rocq/effects.md#5-running-interaction-trees) |
| T20 | One nondeterminism construct interpreted three ways: sampled by the simulator, enumerated by the model checker, a fresh symbolic variable for the prover | [TLA+ effects](../languages/tla/effects.md#nondeterminism), §2.19 |
| T21 | Scenarios as programs over actions (`run`, `then`, `expect`, `fail`) that are tests and witnesses at once | [TLA+ effects](../languages/tla/effects.md#combining-actions-all-any-then) |
| T22 | Monitors checked against production logs (PObserve; TLA+ trace validation in CCF's CI). Cost: a hand-written log parser is a trusted bridge; logs need the spec's atomicity | [P overview](../languages/p/assessment.md#5-many-engines-one-model), [TLA+ practice](../languages/tla/practice.md#microsoft-azure-cosmos-db-and-ccf) |
| T23 | Failures, timers and lossy networks as environment code built from checker-owned choices, with every schedule replayable from a file | [P effects](../languages/p/effects.md#failures-timers-and-networks-are-machines) |
| T24 | Specification monitors that observe synchronously and cannot act (no `send`, `new`, `$`), with `hot` states for liveness | [P effects](../languages/p/effects.md#monitors-observe-synchronously) |
| T25 | Determinism as a build mode (`--enforce-determinism`) and printing as an opt-in tracked effect (`{:print}`) | [Dafny §1](../languages/dafny/effects.md#nondeterminism) |
| T26 | Test doubles shipped as standard-library handlers (`withInMemoryFS`, `withMemoryOverlay`, `withDryRun`, `Random.runWithSeed`) beside the production defaults | [Flix §8](../languages/flix/effects.md#8-library-effects-and-middleware-handlers) |
| T27 | A useless-expression check from purity (`e1; e2` rejected when `e1` is pure) | [Flix §15](../languages/flix/effects.md#15-inference-and-error-messages) |

### Stages and transactions (added with Batch C)

| # | Option | Source |
| --- | --- | --- |
| S1 | One transactional effect: every server effect undoable (SQL, memory, output, messages, registered FFI actions), conflicts restarted invisibly, irreversible actions released only after commit. Cost: one serializable database; FFI authors must follow the commit protocol; retries under contention | [Ur/Web §2](../languages/urweb/effects.md#2-server-transactions-are-database-transactions), §2.20 |
| S2 | A pure planning stage with hash-pinned inputs and a lock file (pure evaluation mode, `flake.lock`), so plans are reproducible and cacheable. Cost: lock maintenance | [Nix §2](../languages/nix/effects.md#2-the-few-impurities) |
| S3 | Forbid stage mixing by default and give later-stage values typed placeholders (deriving paths, `outputOf`; `Output<T>`), so the whole plan is known before any effect runs. Cost: generators run as separate steps | [Nix §4](../languages/nix/effects.md#import-from-derivation-mixing-two-stages), §2.21 |
| S4 | Planning-stage I/O as effects with handlers: pure mode refuses unhashed reads, IFD calls the builder, tests answer from memory | [Nix §7](../languages/nix/effects.md#7-handlers-and-continuations) |
| S5 | Deploy-time effects as typed task values run as a dataflow graph: a task starts when its inputs are concrete, its outputs flow back as constraints. Cost: tasks are discovered dynamically, so the effect set is not known statically; re-evaluation per task | [CUE §3](../languages/cue/effects.md#3-the-tooling-layer-commands-and-tasks), §2.21 |
| S6 | An explicit activation stage with its own rollback story (generations), naming where purity ends. Cost: without a plan and diff it stays imperative scripting | [Nix §4](../languages/nix/effects.md#4-three-stages-evaluation-build-activation) |
| S7 | Pure core, effects only in files of a marked kind (`_tool.cue`), with every non-hermetic input declared at its use (`@tag`, `@embed`, `@inject` with an authorization callback) | [CUE §1](../languages/cue/effects.md#1-evaluation-is-pure-and-repeatable), [§7](../languages/cue/effects.md#7-toward-foreign-functions) |

---

## 5. Contradictions and gaps in the inputs

| Item | Where |
| --- | --- |
| design.md §7.4 says "Blood claims static dispatch; unverified". Blood's page now has Real rules consistent with it (closure literals inlined into callees, `fn` values carry no services) and grades compile-time dispatch **Inferred (medium)**; how one program chooses a layer from run-time data is still unknown | [design.md](../design.md#74-dispatch) vs [blood](../languages/blood/effects.md#how-dispatch-works) |
| Blood: how layer state is allocated and shared across tasks is unknown, beyond the rule that a worker may reach a layer only if its state is `Portable` and `Shareable` | [blood](../languages/blood/effects.md#what-remains-unknown) |
| Unison calls tail-resumptive handlers "affine"; concepts.md defines affine as "at most once", without the tail-position condition | [unison runtime](../languages/unison/runtime.md#native-code-three-attempts) vs [concepts §6](../concepts.md#6-affine-and-linear-values) |
| Scala's universal capability is `any` (3.10) but was `cap`; design.md's `cap` kind uses the old word with a different meaning | [scala3](../languages/scala3/effects.md#capture-checking) |
| C#'s "interfaces + DI containers" row is general knowledge, not from pages read (flagged on the page) | [csharp sources](../languages/csharp/effects.md#sources) |
| Python: no effects page; the typing spec's Exceptions chapter was not read; asyncio only mentioned | [python overview](../languages/python/assessment.md#sources) |
| Zig's async story is not covered beyond `Io.Evented` | [zig](../languages/zig/effects.md#stdio-as-a-capability) |
| Ship's schema hash: whether it covers field structure is "not stated" | [ship RPC](../languages/ship/effects.md#schema-groups-and-hashes) |
| Wing issue #7199 says the docs' `lift {…} {…}` syntax is deprecated; the compiler and tests at `bedcb17` accept exactly that syntax | [wing phases §6.7](../languages/wing/phases.md#67-explicit-lift-blocks) |
| Wing: how SDK client errors surface on each platform was not traced, and whether the simulator's permission checks match IAM semantics is not measured | [wing effects sources](../languages/wing/effects.md#sources), [wing phases §14](../languages/wing/phases.md#14-options-this-suggests) ("Emulator and cloud policy semantics can diverge") |
| Koka's `linear effect` means "every operation tail-resumptive" (resumed exactly once, in tail position); concepts.md defines linear as "exactly once" without the tail-position condition. Same shape as the Unison "affine" entry above | [koka §4](../languages/koka/effects.md#4-declaring-effects-and-operations) vs [concepts §6](../concepts.md#6-affine-and-linear-values) |
| Koka's book says `var` state is "saved and restored on resumptions (as part of the stack)"; the implementation allocates each `var` as a heap cell restored by `prompt-local-var`, and the README still lists stack allocation as a task. The Koka page records both | [koka §9](../languages/koka/effects.md#var-second-class-handler-aware) |
| Koka version: the rendered book's news says v3.2.8 (2026-09-17) while the repository and release tags say v3.2.9 | [koka sources](../languages/koka/effects.md#sources) |
| Koka's umbrella-effect soundness restrictions (OOPSLA 2022) are not enforced by the implementation; a run-time exception is raised instead. Effekt has an open effect-safety bug (#1176: a resumption leaks a local handler, `Prompt not found` at run time). Both are type systems whose implementation is weaker than its paper | [koka §8](../languages/koka/effects.md#8-named-and-scoped-handlers-handler-instances), [effekt §21](../languages/effekt/effects.md#21-known-holes-and-gaps) |
| Effekt's page calls capture sets "the closest thing in the studied set to 'which effects may this closure perform', computed by the compiler with no annotation". Wing's `_liftMap` (§2.16) and SPARK's generated `Global` (§2.17) are also computed with no annotation; the Effekt claim holds for inference through higher-order code, where Wing loses the receiver and SPARK has no polymorphism. Flix (added) also infers effect sets through higher-order code with no annotation, per expression rather than per boxed closure | [effekt §11](../languages/effekt/effects.md#11-effect-sets-as-least-privilege-and-their-limit) vs [wing phases §6.3](../languages/wing/phases.md#63-lift-qualification), [spark](../languages/spark/effects.md#global-data-effects-as-a-checked-list) |
| Effekt's performance numbers (Parsing 88.6 ms vs Koka 3220.4 ms) are from the MLton backend removed after v0.3.0 and a 2023 Koka; the current LLVM backend's tables were not accessible. Koka's numbers are its authors' micro-benchmarks with an explicit "should not be interpreted as a measure of absolute performance" | [effekt §19](../languages/effekt/effects.md#19-performance-evidence), [koka §14](../languages/koka/effects.md#14-performance-evidence) |
| Hylo's tour says "No function colouring (e.g., marking functions with `async`)"; Hylo's (outdated) specification grammar has `async` expressions and types. The site calls the spec "quite outdated" | [hylo status](../languages/hylo/effects.md#status) |
| Rust's keyword-generics syntax (`?async fn`) and the `effing-mad` and "context and capabilities" entries are from memory, not re-fetched; the nightly `AsyncDrop` signature is unverified | [rust sources](../languages/rust/effects.md#sources) |
| ATS: whether the checker prevents `$raise` while linear values are live in frames the `longjmp` skips is not established | [ats exceptions](../languages/ats/effects.md#exceptions) |
| Vale: whether `pure` constrains `extern` calls is unverified; the design says every global is in a mutex | [vale §2](../languages/vale/effects.md#2-pure-read-only-access-to-everything-that-existed-before) |
| Move: the Aptos `std::result` module's date of addition was not checked; Aptos `acquires` is now optional, so the one effect-like annotation the Move overview names is no longer required | [move errors](../languages/move/effects.md#errors-are-aborts) |
| OxCaml effects facts on Lwt, Async, Domainslib, Picos and Miou come from the libraries' public descriptions, not re-read | [oxcaml concurrency libraries](../languages/oxcaml/effects.md#concurrency-libraries) |
| "Pure" means four different things across the set: Koka's closed row (does nothing), Effekt's `/ {}` (requires nothing from the caller, may still use its handlers), F*'s `Tot` (total and effect-free) and Quint's `pure def` ("adds no read effect on top of the effects that the parameters may carry"). A shared design vocabulary would need to pick one. Batch C adds no fifth meaning but two neighbours: Flix's `{}` is Koka's sense (and Flix rejects a discarded pure expression as useless), while Julia's inferred `:effect_free` excludes allocation and elapsed time from what counts as visible | §2.1; [tla type-system](../languages/tla/type-system.md#the-effect-system-behind-the-modes), [fstar §1](../languages/fstar/effects.md#1-the-model-labels-lifts-and-direct-style) |
| Rocq's page says ITree handlers "are **deep** and resume exactly once per operation" and, in the same sentence, that the continuation "could be called several times by a handler that wants to"; the first describes the library's standard handlers, the second what the encoding allows | [rocq §4](../languages/rocq/effects.md#effects-handlers-interpreters) |
| F*'s book still describes WP-indexed effects in its effects chapters; the 2026 code has no indices. The F* page follows the code | [fstar overview](../languages/fstar/assessment.md#limitations-and-known-holes) |
| Idris 2's tutorial shows a single linear `HasIO` signature; the source at `0f3cee3` splits it into `HasIO` and `HasLinearIO` | [idris2 §1](../languages/idris2/effects.md#hasio-and-haslineario) |
| P: the 2013 paper made sending to a deleted machine an error (SEND-FAIL2) and "an event cannot be potentially deferred forever" a default check; current P drops sends to halted machines silently and documents no deferred-forever check. `$$`'s fairness is undocumented (unverified). The 2PC tutorial calls `ChooseRandomTransaction` a foreign function; the current code implements it in P | [p halt](../languages/p/effects.md#halt-termination-as-an-event), [p defer](../languages/p/effects.md#defer-and-ignore-the-queue-as-part-of-the-state), [p foreign](../languages/p/effects.md#foreign-functions-and-determinism) |
| Haskell: the "maintained"/"quieter" status of polysemy, fused-effects and cleff is unverified; the STM code is a sketch after the paper, not copied; "Effects for Less" and the Hefty Algebras paper were read only through other docs | [haskell §6.9](../languages/haskell/effects.md#69-comparison), [haskell sources](../languages/haskell/effects.md#sources) |
| Racket: the `run-state` handler and generator sketches were not run; `effect-racket` was not read; whether Racket uses Chez's one-shot `call/1cc` internally is unverified | [racket sources](../languages/racket/effects.md#sources), [racket memory §10](../languages/racket/memory.md#10-effects-continuations-and-async) |
| Cedar's IAM page: the link from Zelkova to Access Analyzer is "stated in later AWS material but was not verified in a primary source"; Access Analyzer's external- and unused-access pages were summarized from general knowledge | [cedar aws-iam §5](../languages/cedar/aws-iam.md#5-iam-access-analyzer) |
| design.md §11.2 and §1.6.6 say "least privilege guaranteed"; Cedar's policies-as-types page argues that only the upper half (`Grant ⊆ cover(Row)`) can be guaranteed by construction, and the precise statement must name the operation → action table as an assumption. A refinement of the requirement's wording, not a contradiction of its intent | [cedar policies-as-types §5](../languages/cedar/policies-as-types.md#5-least-privilege-as-two-sided-containment) vs [design.md §11.2](../design.md#112-iam-from-effect-rows) |
| Brooker and Desai's 2024/2025 AWS article could not be read in full by either the TLA+ or the P researcher (HTTP 403 / Cloudflare block); both pages cite it from excerpts | [tla practice](../languages/tla/practice.md#aws-20242025), [p overview sources](../languages/p/assessment.md#sources) |
| Agda: whether the standard library has a `bracket` that guarantees release on failure is "unverified beyond reading the module list" | [agda §6](../languages/agda/effects.md#6-concurrency-cancellation-resources) |
| Control-flow linearity was described in this document (Batch A, from the Effekt page) as "in no shipped language studied". Links implements it, but the flag is off by default, and its name differs between the code (`--track-control-flow-linearity`, `basicsettings.ml`) and CHANGES.md and the wiki (`--control-flow-linearity`). The Links `memory.md` correction targets `memory-concepts.md` and `perspectives/memory.md` with the same qualification; applied here to §2.10 and §3 | [links §8](../languages/links/effects.md#8-linear-values-meet-multi-shot-continuations) vs [effekt §17](../languages/effekt/effects.md#17-effects-and-linearity) |
| Flix's purity-reflection paper says row-based systems "poison" sibling sub-expressions; the Flix page itself qualifies this (Koka instantiates `map`'s effect variable per call) and treats it as a claim about naive row unification. Koka's own page was not checked against the specific pipeline | [flix §2](../languages/flix/effects.md#2-effects-are-set-formulas) |
| Flix's 2020 paper says "we do not permit sub-effecting" and its 2022 principles paper says the effect system does not distinguish reads from writes; since 0.80 lambdas have sub-effecting and since 0.82 (2026-12-17) `Read[r]`/`Write[r]` are separate effects and a region is no longer an effect. Pages quoting the older papers are out of date | [flix overview](../languages/flix/assessment.md#the-design-values-and-principles-quoted), [flix memory](../languages/flix/memory.md) |
| Flix's supply-chain paper (OOPSLA 2026) was not read: "48 of 51 attacks preventable" comes from a search summary, and its tier names ("secure, trusted, unsafe") differ from the book's (`paranoid`, `plain`, `unrestricted`). The PLDI 2024 associated-effects numbers are from the abstract only. The 2022 paper's `Sendable` message constraint is absent from the 2026 `Channel.send` | [flix §11](../languages/flix/effects.md#11-effects-as-a-security-boundary-for-dependencies), [flix §13](../languages/flix/effects.md#channels-and-select) |
| "Region" means different things across the set: in Flix a lexical scope that types and confines mutation and frees nothing (closer to `runST`), in PureScript's `ST` a phantom state thread, in Ur/Web a request heap that is reset, in Tofte–Talpin/MLKit memory freed at scope end. The Flix `memory.md` correction targets `memory-concepts.md`; this document uses the word only as each language does | [flix memory](../languages/flix/memory.md), [purescript §7](../languages/purescript/effects.md#7-st-local-mutation-with-a-region-type) |
| Links: `SessionFail` hiding became the default after the last release (commit #1202); whether parameterised handlers compile to the client is "Not verified"; no check rejecting the #544 programs without the flag was found | [links §3](../languages/links/effects.md#3-the-built-in-effects), [links §4](../languages/links/effects.md#4-handlers-deep-shallow-parameterised) |
| Links' 2006 paper chose stateless resumption passing "for scalability"; its 2019 paper moved to a persistent server with session channels to avoid inversion of control. Both models coexist, and the `eio` branch documents abandoned callbacks that "can remain until runtime shutdown" | [links tiers §7](../languages/links/tiers.md#7-the-persistent-server-processes-sockets-distribution) |
| PureScript: issue #3080 was read through a summary of the issue page; `purescript-checked-exceptions` signatures are a sketch not checked against its source; whether `Run` integrates with `Aff` cancellation is "not documented; inferred" | [purescript sources](../languages/purescript/effects.md#sources), [purescript §4.2](../languages/purescript/effects.md#42-costs) |
| Elixir: Broadway, Oban Pro and the full `GenServer` moduledoc were not read | [elixir sources](../languages/elixir/effects.md#sources) |
| Ur/Web's serializable guarantee holds only on PostgreSQL; on MySQL and SQLite the manual warns of "known concurrency issues", so the "single interleaving" model of §2.8 is backend-dependent | [urweb §2](../languages/urweb/effects.md#2-server-transactions-are-database-transactions) |
| Terra: whether a Lua error unwinding through Terra frames runs pending `defer`s is not documented (unverified) | [terra §2](../languages/terra/effects.md#crossing-the-boundary) |
| Nix: the Build Systems à la Carte paper classifies Nix as monadic without saying which Nix feature it had in mind; Determinate Nix and Lix facts are from fetch summaries | [nix §4](../languages/nix/effects.md#import-from-derivation-mixing-two-stages), [nix sources](../languages/nix/effects.md#sources) |
| CUE: `tool/http.Serve` is experimental, and its stdlib reference was read through a search summary; `NewPureFunc` purity is asserted by the Go author, not checked | [cue §5](../languages/cue/effects.md#5-cue-as-a-server-toolhttpserve-experimental), [cue §7](../languages/cue/effects.md#7-toward-foreign-functions) |

Resolved since the Blood rewrite (each was a gap or an "unknown" in an earlier version of this page):

- **Blood resumption.** Was "Unknown, `suspends` and `quote` hint at more". Layers return and nothing resumes; `suspends` marks pause points and `quote` is check-time code ([blood](../languages/blood/effects.md#services-layers-handlers)).
- **Blood layer semantics.** Was "`layer` keyword (semantics unknown)" and a Sketch. Layers, bundles, layer parameters and state, and the `provide` rules are Real ([blood](../languages/blood/effects.md#services-layers-handlers)).
- **Blood errors.** Was "every excerpt shows one type". `fails` is a set of types ([blood](../languages/blood/effects.md#typed-failure-fails-fail-trycatch--real)).
- **Blood fault injection and virtual time.** Were Claimed from a home-page demo. Crash-cut sweeps, `std.sim.Env` and the `std.r#test` fakes are std code ([blood](../languages/blood/effects.md#fault-injection-real)).
- **Blood cancellation.** Was "not shown". Cooperative, scope-bound tokens ([blood](../languages/blood/effects.md#concurrency-structured-tasks-real)).

Narrowed with Batch A:

- **Cost of multi-shot handlers on native and JS targets.** The only evidence was Unison exiting to an interpreter. Koka (C, Wasm, JS) and Effekt (LLVM, JS, Chez) compile multi-shot handlers without a GC, with published (author-run) numbers (§2.3).
- **Static and dynamic dispatch from one compilation.** §2.4 listed "two compilations to keep equivalent" as the cost of choosing at `run`. Koka's evidence vectors and Effekt's capability passing are precedents for one compilation with both (§2.4).
- **A checked, generated per-resource read/write list.** Wing was the only inferred permission set; SPARK's `Global` adds direction, grouping and checking, and Move adds frames for callbacks (§2.17). Still unmet by any studied language: inference that survives higher-order code *and* maps to cloud actions.

Narrowed with Batch B:

- **The operation → cloud-action mapping.** §2.17's (analysis) said none of the mechanisms supplies it. AWS publishes it as data (the Service Authorization Reference), IAM Policy Autopilot uses it from SDK calls, and Cedar's pages give the precise target (per-closure request sets, two-sided containment with the table as an assumption, templates linked at deploy, decidable containment for a restricted pattern language). Still unmet: a language that derives the request set from types and checks the generated policy.
- **Production evidence for multi-shot continuations.** Racket runs them in production and names the costs; GHC shows a runtime primitive without a safe library API (§2.3).
- **A semantics for scoped operations.** The document had no entry; Haskell's zoo shows libraries disagreeing, and gives acceptance tests and three candidate semantics (§2.18).
- **A Layer precedent outside effect.** Haskell's `ReaderT Env IO` is the documented ancestor (a record of services built at start-up), and Racket units are link-checked components; neither memoizes construction or tracks requirements per function (§2.7).
- **Nondeterminism with several interpretations.** Quint's `oneOf` and P's `choose` give working precedents for one construct handled by sampling, enumeration and symbolic variables (§2.19).

Narrowed with Batch C:

- **Effect types as a checked permission boundary.** Flix's security contexts and effect lock make inferred effect sets bound and record what each dependency may do, failing CI when one widens (§2.17). Its resource granularity is none: `FileRead` names no file.
- **Control-flow linearity in a shipped language.** Links implements it, behind a flag that is off by default (§2.10).
- **A lifecycle structure that restarts services.** Elixir's supervision trees give ordered start, reverse shutdown with budgets, and restart strategies; they do not type dependencies or memoize (§2.7).
- **"This closure may run on target T" as an effect.** Links' `wild` does it for one target, the database (§2.11, §2.17).
- **Evidence on effect rows without handlers.** PureScript removed one; the §2.1 option "row as a phantom" now has a recorded outcome (§2.1).
- **Closures shipped at run time in production.** FLAME runs a closure on a fresh copy of the same image; code identity is the image, not the function (§2.11).
- **Structured cancellation added to an existing language.** Julia 1.14, beside Swift's 6.4–6.5 additions (§2.9).
- **Stage mixing.** Nix's import from derivation is the documented case of a planning stage that must wait for an effect stage, with twenty years of mitigations (§2.21).
- **Automatic retry of effects.** Ur/Web retries every server effect on conflict, because every server effect is undoable (§2.20).

Still open after all three batches (analysis; each item says what the closest evidence lacks):

- **IAM inferred from types, least privilege checked, through abstraction.** Wing infers per call site but loses the receiver through abstraction; Effekt, Koka and Flix infer through higher-order code but name no resource; SPARK and Move give per-object frames without cloud actions; Cedar's pages and the Service Authorization Reference give the target and the table; Flix gives the checked, diffable record. No studied language combines inference through abstraction, resource-indexed operations and a checked cloud policy.
- **Layers as one construct.** Memoized construction (effect), typed requirements (effect, Haskell effect libraries), restart (Elixir), stacked wrapping (Flix middleware) and link-time checking (Racket units) exist in different languages; none has all of them.
- **Multi-shot handlers and linear resources by default.** Control-flow linearity exists (Links, opt-in); no language has it on by default or in the annotation-free form.
- **Serializable closures and continuations that survive a redeploy, authenticated.** Unison (hashes), Move (persistent function names), Haskell (static keys, same binary), Racket (syntactic position), Links (IR ids, unauthenticated), Elixir (module MD5, same image) each fix at most one of identity, versioning and authentication.
- **A verifier that reads handlers as models of the production code.** Rocq proves handler laws over interaction trees but trusts the extraction driver; P and TLA+ check separate models; Blood checks models against code by shared tapes.
- **Sidedness or stage in the effect type.** Wing has a two-valued phase and Alchemy's `RuntimeContext` one requirement; Ur/Web and Links keep location out of types and report the cost; the typed RPC calculi are unimplemented.
- **Transactions across services.** Ur/Web's atomic effects rest on one serializable database; nothing in the set covers a handler that touches several services without a shared transaction.

---

## 6. Sources

Language pages used:

- TypeScript + effect: [effects](../languages/typescript-effect/effects.md), [overview](../languages/typescript-effect/overview.md), [type-system](../languages/typescript-effect/type-system.md), [runtime](../languages/typescript-effect/runtime.md)
- Unison: [effects](../languages/unison/effects.md), [overview](../languages/unison/overview.md), [type-system](../languages/unison/type-system.md), [runtime](../languages/unison/runtime.md), [metaprogramming](../languages/unison/metaprogramming.md)
- Blood (rewritten from the 0.0.4 compiler, std source and public corpus): [effects](../languages/blood/effects.md), [overview](../languages/blood/overview.md), [tooling](../languages/blood/tooling.md), [memory](../languages/blood/memory.md), [runtime](../languages/blood/runtime.md); also read: [type-system](../languages/blood/type-system.md), [metaprogramming](../languages/blood/metaprogramming.md)
- Ship: [effects](../languages/ship/effects.md), [overview](../languages/ship/overview.md), [runtime](../languages/ship/runtime.md), [metaprogramming](../languages/ship/metaprogramming.md)
- Lean 4: [effects](../languages/lean4/effects.md), [overview](../languages/lean4/overview.md), [runtime](../languages/lean4/runtime.md), [verification](../languages/lean4/verification.md)
- Rattle: [effects](../languages/rattle/effects.md), [overview](../languages/rattle/overview.md)
- Bend 2: [effects](../languages/bend2/effects.md), [overview](../languages/bend2/overview.md), [type-system](../languages/bend2/type-system.md)
- Vine: [effects](../languages/vine/effects.md), [overview](../languages/vine/overview.md)
- Zig: [effects](../languages/zig/effects.md), [overview](../languages/zig/overview.md)
- Scala 3: [effects](../languages/scala3/effects.md), [overview](../languages/scala3/overview.md), [type-system](../languages/scala3/type-system.md)
- C# / F#: [effects](../languages/csharp/effects.md), [type-system](../languages/csharp/type-system.md)
- Python: [overview](../languages/python/overview.md), [runtime](../languages/python/runtime.md), [metaprogramming](../languages/python/metaprogramming.md)
- Wing: [effects](../languages/wing/effects.md), [phases](../languages/wing/phases.md), [overview](../languages/wing/overview.md), [type-system](../languages/wing/type-system.md), [runtime](../languages/wing/runtime.md), [memory](../languages/wing/memory.md), [tooling](../languages/wing/tooling.md), [metaprogramming](../languages/wing/metaprogramming.md)
- Koka: [effects](../languages/koka/effects.md), [overview](../languages/koka/overview.md); also read: [memory §10](../languages/koka/memory.md#10-effects-continuations-and-async), [verification](../languages/koka/verification.md)
- Effekt: [effects](../languages/effekt/effects.md), [overview](../languages/effekt/overview.md); also read: [memory §10](../languages/effekt/memory.md#10-effects-continuations-and-async), [verification](../languages/effekt/verification.md)
- OCaml 5 / OxCaml: [effects](../languages/oxcaml/effects.md), [overview](../languages/oxcaml/overview.md), [modes](../languages/oxcaml/modes.md)
- Rust: [effects](../languages/rust/effects.md), [overview](../languages/rust/overview.md)
- Swift: [effects](../languages/swift/effects.md), [overview](../languages/swift/overview.md)
- Hylo: [effects](../languages/hylo/effects.md), [overview](../languages/hylo/overview.md)
- Vale: [effects](../languages/vale/effects.md), [overview](../languages/vale/overview.md), [successor](../languages/vale/successor.md)
- ATS: [effects](../languages/ats/effects.md), [overview](../languages/ats/overview.md)
- Move: [effects](../languages/move/effects.md), [overview](../languages/move/overview.md), [storage](../languages/move/storage.md); also read: [runtime](../languages/move/runtime.md#serialization-of-values-and-closures), [verification](../languages/move/verification.md)
- SPARK: [effects](../languages/spark/effects.md), [overview](../languages/spark/overview.md), [levels](../languages/spark/levels.md); also read: [verification §2](../languages/spark/verification.md#2-flow-analysis)
- No Batch A `memory.md` "Corrections to other pages" entry targets this document.
- Haskell: [effects](../languages/haskell/effects.md), [overview](../languages/haskell/overview.md); also read: [metaprogramming §8](../languages/haskell/metaprogramming.md#8-closures-that-cross-machines-staticpointers)
- Racket: [effects](../languages/racket/effects.md), [overview](../languages/racket/overview.md); also read: [runtime §6](../languages/racket/runtime.md#6-serializable-closures-and-continuations), [memory §10](../languages/racket/memory.md#10-effects-continuations-and-async)
- F*: [effects](../languages/fstar/effects.md), [overview](../languages/fstar/overview.md)
- Idris 2: [effects](../languages/idris2/effects.md), [overview](../languages/idris2/overview.md)
- Agda: [effects](../languages/agda/effects.md), [overview](../languages/agda/overview.md)
- Rocq: [effects](../languages/rocq/effects.md), [overview](../languages/rocq/overview.md)
- Dafny: [effects](../languages/dafny/effects.md), [overview](../languages/dafny/overview.md)
- Cedar: [effects](../languages/cedar/effects.md), [overview](../languages/cedar/overview.md), [aws-iam](../languages/cedar/aws-iam.md), [policies-as-types](../languages/cedar/policies-as-types.md)
- TLA+ / Quint: [effects](../languages/tla/effects.md), [overview](../languages/tla/overview.md), [practice](../languages/tla/practice.md); also read: [type-system (Quint modes)](../languages/tla/type-system.md#quint-modes-are-an-effect-system)
- P: [effects](../languages/p/effects.md), [overview](../languages/p/overview.md)
- No Batch B `memory.md` "Corrections applied to other pages" entry targets this document.
- Flix: [effects](../languages/flix/effects.md), [overview](../languages/flix/overview.md); also read: [runtime (handlers on the JVM, serialization)](../languages/flix/runtime.md#effect-handlers-on-the-jvm), [tooling (security contexts, effect locks)](../languages/flix/tooling.md#packages-security-contexts-and-effect-locks), [memory corrections](../languages/flix/memory.md)
- Links: [effects](../languages/links/effects.md), [overview](../languages/links/overview.md), [tiers](../languages/links/tiers.md); also read: [memory corrections](../languages/links/memory.md)
- PureScript: [effects](../languages/purescript/effects.md), [overview](../languages/purescript/overview.md)
- Elixir: [effects](../languages/elixir/effects.md), [overview](../languages/elixir/overview.md); also read: [runtime §5](../languages/elixir/runtime.md#5-distribution-and-what-a-serialized-closure-is), [memory corrections](../languages/elixir/memory.md)
- Ur/Web: [effects](../languages/urweb/effects.md), [overview](../languages/urweb/overview.md), [typed-web](../languages/urweb/typed-web.md)
- Julia: [effects](../languages/julia/effects.md), [overview](../languages/julia/overview.md); also read: [runtime](../languages/julia/runtime.md)
- Terra: [effects](../languages/terra/effects.md), [overview](../languages/terra/overview.md), [staging-compared](../languages/terra/staging-compared.md)
- Nix: [effects](../languages/nix/effects.md), [overview](../languages/nix/overview.md), [store](../languages/nix/store.md)
- CUE: [effects](../languages/cue/effects.md), [overview](../languages/cue/overview.md)
- Batch C `memory.md` corrections: the Links entry (control-flow linearity is opt-in) targets `memory-concepts.md` and `perspectives/memory.md`, but this document made the related claim that it was in no shipped language, so §2.10, §3 and §5 were updated. The Flix entry (a Flix region frees nothing; reads and writes are separate effects since 0.82) is reflected in §2.1, §2.10 and §5. The Elixir, Julia, PureScript, Ur/Web, Terra, Nix and CUE entries do not target this document.

Shared: [README](../README.md), [concepts](../concepts.md), [design.md §1](../design.md#1-requirements), [§7](../design.md#7-effects-errors-handlers-layers), [§8.2](../design.md#82-closure-serialization), [§7.1](../design.md#71-rows), [§11.2](../design.md#112-iam-from-effect-rows).
