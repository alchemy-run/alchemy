# Ur/Web: effects

Ur is pure; every side effect is a value of the single monad `transaction`, run by the runtime when a page handler, form action, RPC, event handler or task fires. On the server a `transaction` really is a database transaction: everything it does (SQL reads and writes, cookies, messages to clients, FFI actions registered as transactional, the request's memory) commits or rolls back together, and a serialisation failure silently restarts it from the beginning. On the client the same monad runs in the browser with cooperative threads, `sleep`, `rpc` and `recv` as the only switch points. There is no effect polymorphism, no effect rows, no handlers and no user-visible continuations; failure is abort-only (`error`), with a few `try…` variants that return `option`. A second monad, `signal`, describes pure reactive computations over client-side sources. Security policies over SQL were checked statically in the UrFlow experiment ([verification.md](verification.md#4-urflow-static-checking-of-sql-policies)).

Back to [overview](overview.md).

Snippets are **(real)** when copied or abridged from `basis.urs`, the manual, the demos, the runtime source or the POPL 2015 paper; **(sketch)** when written for this page.

---

## 1. One monad

**(real, `basis.urs`)**

```ur
class monad :: (Type -> Type) -> Type
val return : m ::: (Type -> Type) -> t ::: Type -> monad m -> t -> m t
val bind : m ::: (Type -> Type) -> t1 ::: Type -> t2 ::: Type -> monad m -> m t1 -> (t1 -> m t2) -> m t2

con transaction :: Type -> Type
val transaction_monad : monad transaction
```

`x <- e1; e2` is `bind e1 (fn x => e2)`, and `e1; e2` requires `e1 : m {}` (manual). The manual states the intent: "The standard library defines a monad transaction, meant to stand for actions that may be undone cleanly. By design, no other kinds of actions are supported."

A page handler is a function returning `transaction page`. The smallest program has no effects but must still return a transaction **(real, `demo/hello.ur`)**:

```ur
fun main () = return <xml>
  <head><title>Hello world!</title></head>
  <body><h1>Hello world!</h1></body>
</xml>
```

| Ur/Web | effect (TypeScript) | Comment |
| --- | --- | --- |
| `transaction a` | `Effect<A, E, R>` | No error channel, no requirements channel |
| Which effects a transaction has | Not in the type | `query`, `dml`, `alert`, `send` all have type `… -> transaction …` |
| Side (server/client) | Not in the type; whole-program analysis ([typed-web.md](typed-web.md#10-tiering-one-source-two-targets)) | effect's `R` would be the natural home |
| `signal a` | Similar to a `Subscribable`/derived `Ref` | Pure; reads sources, cannot write |

## 2. Server transactions are database transactions

Every server request runs inside one SQL transaction; on PostgreSQL it is opened `ISOLATION LEVEL SERIALIZABLE` (read-only when the handler cannot write, see [runtime.md](runtime.md#page-handler-classification)) **(real, `src/postgres.sml`, generated C)**:

```c
PGresult *res = PQexec(conn, could_write ? "BEGIN ISOLATION LEVEL SERIALIZABLE"
                                         : "BEGIN ISOLATION LEVEL SERIALIZABLE, READ ONLY");
```

A serialisation failure (`40001`) or deadlock (`40P01`) is not an error the program sees; the runtime rolls back and reruns the handler. The POPL'15 paper **(real)**: "In contrast, Ur/Web hides serialization failures completely. Any serialization failure in an Ur/Web transaction execution undoes and restarts the transaction. The transaction monad is carefully designed so that all side effects may be undone as necessary. The Ur/Web runtime system uses C's setjmp/longjmp to allow reverting to the start of a transaction, from arbitrary code running within it. Since server threads share state only through the database, it is easy to run each remote call with a fresh private heap, so that undoing heap effects is a constant-time operation."

What rolls back together:

| Effect | Mechanism on abort/retry |
| --- | --- |
| SQL reads/writes | SQL `ROLLBACK` |
| Request memory | Heap pointer reset ([memory.md](memory.md#3-who-frees-and-when)) |
| Page output, headers, cookies set | Buffers reset; nothing was sent yet |
| Messages to clients (`send`) | Queued in a thread-local log, delivered only at commit (POPL'15 §3.2) |
| FFI actions | `uw_register_transactional(ctx, data, commit, rollback, free)` callbacks |
| Truly irreversible FFI actions (e-mail) | Register with `rollback = NULL`: run only after the SQL `COMMIT` succeeded |

The commit protocol for FFI actions **(real, manual §"Writing C FFI Code")**: "When a transaction commits, all commit actions that have non-NULL rollback actions are tried before any commit actions that have NULL rollback actions. Furthermore, an SQL COMMIT is also attempted in between the two phases, so the nicely transactional actions have a chance to influence whether data are committed to the database, while NULL-rollback actions only get run in the first place after committing data."

On MySQL and SQLite the isolation is weaker: "it is also possible to use other backends that do not quite provide serializable transactions, at the cost of weakening Ur/Web's operational semantics" (POPL'15), and the manual warns of "known concurrency issues with multi-threaded applications that employ message-passing on top of database engines that don't support true serializable transactions. Postgres (versions 9.1 and up) is the only supported engine that does this properly."

Consequence for programmers: any server code may run more than once. That is invisible for pure code and transactional effects, and dangerous only for FFI code that ignores the protocol.

## 3. Errors

There is no exception mechanism and no error type in the effect. Failure aborts the whole transaction **(real, `basis.urs`)**:

```ur
val error : t ::: Type -> xbody -> t              (* abort with an HTML message; usable in pure code *)
val readError : t ::: Type -> read t -> string -> t
val dml : dml -> transaction unit                 (* aborts on a constraint violation *)
val tryDml : dml -> transaction (option string)   (* returns the database's message instead *)
val tryRpc : t ::: Type -> transaction t -> transaction (option t)
val redirect : t ::: Type -> url -> transaction t
```

The C runtime classifies failures **(real, manual)**: `uw_error(ctx, kind, fmt, …)` with `FATAL` ("abort the whole execution" of the request), `BOUNDED_RETRY` (retry, but fail if this repeats too often) or `UNLIMITED_RETRY`. A server abort renders an error page (`onError` directive to customise it). A client abort calls handlers registered with `onError`, `onFail`, `onConnectFail`, `onDisconnect`, `onServerError`, or a JavaScript `alert`.

| Ur/Web | effect |
| --- | --- |
| `error` (abort) | Defect (`Effect.die`) |
| `tryDml`, `tryRpc` returning `option` | `Effect.either`-style recovery, but untyped (a string or nothing) |
| Retry on serialisation failure | Automatic and invisible; effect would need an explicit `Effect.retry` with a schedule |
| Typed recoverable errors | Must be returned as values (`option`, a datatype) |

## 4. Server concurrency

Each request runs on a server thread with its own heap and its own database connection; threads share nothing in memory ("Since server threads share state only through the database"). Concurrency control is entirely the database's serialisable isolation plus the retry loop. There are no locks, mutexes, `STM` or shared mutable state in the language; the runtime takes one global mutex only to make each transaction's channel sends atomic (`message_send_mutex` in `src/c/urweb.c`).

**Tasks** run transactions outside requests **(real, manual §"Tasks")**:

```ur
con task_kind :: Type -> Type
val initialize : task_kind unit          (* at start-up *)
val clientLeaves : task_kind client      (* for each departed client; may run more often than there were clients *)
val periodic : int -> task_kind unit     (* every n seconds *)

task periodic 60 = fn () => dml (DELETE FROM session WHERE Expires < CURRENT_TIMESTAMP)   (* sketch *)
```

## 5. Client concurrency: cooperative threads

Client code runs in the single JavaScript thread, as cooperative threads. The switch points are exactly `sleep`, `rpc`, `tryRpc` and `recv` (and any FFI function documented as switching) **(real, manual §"Client-Side Programming")**: "it is guaranteed that a running thread 'owns the processor' until it calls a context-switching function ... there is almost never any need for locking or other synchronization between threads."

```ur
val spawn : transaction unit -> transaction unit
val sleep : int -> transaction unit
```

Two threads appending to a shared buffer, with no locks **(real, `demo/threads.ur`)**:

```ur
fun main () =
    buf <- Buffer.create;
    let
        fun loop prefix delay =
            let
                fun loop' n =
                    Buffer.write buf (prefix ^ ": Message #" ^ show n);
                    sleep delay;
                    loop' (n + 1)
            in
                loop'
            end
    in
        return <xml><body onload={spawn (loop "A" 5000 0); spawn (loop "B" 3000 100)}>
          <dyn signal={Buffer.render buf}/>
        </body></xml>
    end
```

The POPL'15 paper extends the model to the whole system: "the programming model says that, at any moment in time, at most one thread is running across all clients of the application ... the implementation ensures that no behaviors occur that could not also be simulated with the simpler one-thread-at-a-time model." Server transactions are atomic and client threads are cooperative, so the observable semantics is a single interleaving of atomic steps.

Every event handler starts in a new thread. A blocking `rpc` is implemented by converting the calling code to continuation-passing style ("Some mixed functions may be converted to continuation-passing style to facilitate this transformation", manual §"Rpcify"); in the JavaScript runtime this shows up as the `K` expression form that captures the interpreter's stack (`exec1` in `lib/js/urweb.js`). These continuations are internal and one-shot; users never see them.

Missing: no thread handles, no `join`, no cancellation, no timeouts on `rpc` (only `tryRpc` returning `None` on failure). A thread runs until it returns or the page is left.

## 6. Signals: the pure reactive effect

`signal` is a second monad, client-only, for computations that read sources and are re-run when they change ([typed-web.md](typed-web.md#6-functional-reactive-client-code)). It cannot write, cannot call the server, and cannot do I/O; `current : signal t -> transaction t` samples it inside a transaction. The paper's choice of mutable sources over pure FRP streams is deliberate: some components (a shared log written from distant parts of a program) are "inherently easier to orchestrate modularly with mutable state" (POPL'15 §2.2), and effectful RPCs do not fit pure stream transformers.

## 7. Messages between server and clients

`send` (server) and `recv` (client) on typed channels ([typed-web.md](typed-web.md#7-channels-server-push)). Sends are part of the transaction: queued, then delivered atomically at commit, never if the transaction aborts. The guarantee in POPL'15: "Any remote call may trigger any number of sends to any number of channels. All sends in a single remote call appear to take place atomically."

## 8. Resources

There is no `bracket`, `Scope` or finaliser in the language. Resources that are not memory are either:

- **owned by the runtime per request**: the database connection (per thread), the page buffer, headers, cookies;
- **FFI-managed with cleanup hooks** **(real, manual)**: `uw_push_cleanup(ctx, func, arg)` / `uw_pop_cleanup(ctx)` ("Manipulate a stack of actions that should be taken if any kind of error condition arises ... It is a bug to let a page request handler finish successfully with unpopped cleanup actions"), and `uw_register_transactional`'s `free` callback, which runs after commit or rollback and is told whether the request will be retried;
- **database rows**, including weak-pointer-like `client` and `channel` values cleaned up when a client leaves.

The standard library has no file, socket or process access at all: "it is not possible for Ur/Web code to access the file system directly ... The FFI must be used to summon such rights explicitly" (manual §"Security Model").

## 9. Effect classification inside the compiler

The optimiser needs to know which effects commute, so it computes a small fixed effect set per expression **(real, ICFP'15 §3.4)**: `WritePage`, `ReadDb`, `WriteDb`, and `?` for anything unknown. Reads commute with each other and with page writes; database writes commute with nothing database-related; page writes do not commute with each other. This is what lets a query move next to the HTML that uses it so output can be fused. FFI functions must be declared `effectful` or `benignEffectful` in the `.urp` file, or "the optimizer may make invalid transformations" (manual). The classification is internal; it never appears in user types.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| One transactional effect with automatic restart | Programmers never handle serialisation failures, partial writes or half-sent messages | All server effects must be undoable; irreversible ones run after commit only; throughput loss under contention ([runtime.md](runtime.md#5-performance-evidence)) |
| Fresh heap per request, reset on abort | Undoing memory effects is O(1) | No in-memory state across requests |
| Messages and FFI actions logged and released at commit | Atomic multi-client notification | Needs a commit protocol for every FFI author |
| Cooperative client threads with explicit switch points | No locks; reasoning by atomic steps | No parallelism; long computations block the page |
| Abort-only errors | Simple semantics | No typed recoverable errors; `option string` from `tryDml` |
| Effect classes kept inside the optimiser | Fusion and code motion without user annotations | Users cannot state or check them; sidedness errors are separate |
| Side and effect set in the monad's type (the road not taken) | Early, local errors | More types; effect polymorphism needed |

## Sources

- `lib/ur/basis.urs`: monad, `transaction`, `signal`, `rpc`, `error`, `tryDml`, channels, tasks.
- Ur/Web manual (`doc/manual.tex`): Monads, Transactions, Client-Side Programming, Tasks, FFI (cleanup, transactionals, error kinds), compiler phases (Rpcify).
- POPL 2015 paper: transactions and retry (§3.1), message routing (§3.2), cooperative semantics (§2.3), FRP rationale (§2.2).
- ICFP 2015 paper §3.4: effect classes for code motion.
- Runtime and compiler source: `src/postgres.sml` (isolation level, SQLSTATE `40001`/`40P01`), `src/c/urweb.c` (commit protocol, `message_send_mutex`), `src/c/request.c` (retry loop), `lib/js/urweb.js` (`exec1`, `K`).
- Demos: `hello.ur`, `threads.ur`, `buffer.ur`, `increment.ur`.
