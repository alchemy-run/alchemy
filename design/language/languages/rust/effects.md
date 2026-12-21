# Rust: effects

Rust has no effect system: no effect rows, no handlers, no user-definable control effects. What it has instead is a set of separately designed mechanisms that each behave like one hard-coded effect: `Result` and `?` for errors, `panic!` for unrecoverable failure (unwinding or aborting), `async`/`await` compiled into stackless state machines driven by a library executor, nightly-only generators, and `const` and `unsafe` as "colours" a function carries. Each colour splits APIs in two (sync and async, const and non-const, fallible and infallible), and the 2022 "keyword generics" initiative that tried to abstract over them now survives only as const traits. Cancellation is "drop the future", which is cheap and composable but makes "cancellation safety" a convention, and there is no stable async destructor. Back to [overview](overview.md). Memory consequences (Pin, self-referential futures, `Send`) are on [memory](memory.md#10-effects-continuations-and-async).

Snippets are labelled **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## Errors

### `Result` and `?`

Recoverable errors are values: `Result<T, E>`. The `?` operator returns early with the error, converting it with `From::from`. It also works on `Option`. **(real, [Book ch. 9.2, Listing 9-8](https://doc.rust-lang.org/book/ch09-02-recoverable-errors-with-result.html), wrapper `fn main` removed)**

```rust
use std::fs::File;
use std::io::{self, Read};

fn read_username_from_file() -> Result<String, io::Error> {
    let mut username = String::new();
    File::open("hello.txt")?.read_to_string(&mut username)?;
    Ok(username)
}
```

`?` desugars through the `Try` and `FromResidual` traits, which are still unstable ("Stabilize the Try trait" is a 2026 goal), so user types can be returned from `?` only through `Result`, `Option`, `ControlFlow` and `Poll` today. **(sketch of the desugaring)**

```rust
// expr?  ≈
match Try::branch(expr) {
    ControlFlow::Continue(v) => v,
    ControlFlow::Break(residual) => return FromResidual::from_residual(residual), // calls From::from on the error
}
```

The error type is part of the signature, but there is no union of errors: a function that can fail two ways declares an enum, or erases with `Box<dyn Error>`. That is why error crates exist.

| Crate | Role |
| --- | --- |
| `thiserror` | Derive `Error` + `Display` + `From` for a library's error enum |
| `anyhow` / `eyre` | One erased error type (`anyhow::Error`) with context chains, for applications |
| `snafu` | Context selectors; one error enum per module |

With 1.100's never type, `Result<T, !>` marks an infallible result and `let Ok(v) = r;` is irrefutable ([type-system](type-system.md#the-never-type)); 1.92 stopped `unused_must_use` warning on `Result<(), !>`.

### `panic!`: unwinding or aborting

A **panic** is an unrecoverable error (a bug: index out of bounds, `unwrap` on `None`, overflow in debug builds). By default it **unwinds**: walks up the stack running destructors, then ends the thread. `std::panic::catch_unwind` can stop it at a boundary (FFI, thread pools). With `panic = "abort"` in the Cargo profile, a panic terminates the process immediately and no destructors run. **(sketch)**

```rust
let r = std::panic::catch_unwind(|| {
    let v: Vec<i32> = Vec::new();
    v[3]                                   // panics: index out of bounds
});
assert!(r.is_err());                       // only with panic = "unwind"
```

A panic during unwinding (a destructor that panics while another panic is in flight) aborts. Panics crossing FFI must use the `"C-unwind"` ABI; plain `extern "C"` aborts at the boundary (1.101 guarantees `extern "C"` and `extern "C-unwind"` are ABI-compatible). Kernel and embedded code use `panic = "abort"` and `no_std` with a `#[panic_handler]` ([memory](memory.md#9-resources-that-are-not-memory)). Panics are not tracked in types: any function may panic.

### `DropGuard` (1.100)

Cleanup-on-error patterns used to need a hand-written guard type; 1.100 stabilized `core::mem::DropGuard`, a value plus a closure run on drop, with `dismiss` to cancel it. **(real, [1.100 announcement](https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/))**

```rust
use std::mem::DropGuard;
use std::num::ParseIntError;

/// Attempt to parse all `strings` and push them into `nums`.
/// If parsing any of them fails, `nums` remains unchanged.
fn parse_all(nums: &mut Vec<u32>, strings: &[&str]) -> Result<(), ParseIntError> {
    let len = nums.len();
    let mut nums = DropGuard::new(nums, move |nums| {
        nums.truncate(len);    // ← 1. Reset the vec on failure
    });

    for s in strings {
        nums.push(s.parse()?); // ← 2. If `?` returns an error, roll back
    }

    DropGuard::dismiss(nums);  // ← 3. Parsing successful, dismiss the guard
    Ok(())
}
```

This is RAII used as a poor man's `finally`/`onError`: the rollback runs whether the function returns `Err` via `?` or unwinds from a panic. 1.101 adds a lint against `let _ = guard;`, which would drop it immediately.

---

## Async

### `async`/`await` as stackless state machines

An `async fn` returns a **future**: a value that represents a computation not yet run. The compiler turns the function body into a state machine (an enum with one variant per `.await` point, holding the locals live across it). It is **stackless**: no separate stack per task; a suspended task is just that enum, and its size is computed at compile time. Nothing runs until something **polls** the future. **(sketch)**

```rust
async fn fetch_two(a: &Client, b: &Client) -> (Page, Page) {
    let x = a.get("/x").await;     // state 1: waiting on a.get, holds `a`, `b`
    let y = b.get("/y").await;     // state 2: waiting on b.get, holds `x`
    (x, y)
}

// Roughly what the compiler builds (sketch, not the real lowering):
enum FetchTwo<'c> {
    Start { a: &'c Client, b: &'c Client },
    AwaitX { b: &'c Client, fut: GetFuture<'c> },
    AwaitY { x: Page, fut: GetFuture<'c> },
    Done,
}
```

Calling `fetch_two(..)` allocates nothing; the future lives wherever its owner puts it (on the caller's stack, inside another future, or in a `Box` when spawned).

### `Future`, `Pin`, `Waker`

The whole async machinery is one trait plus a callback handle. **(real, [`std::future::Future`](https://doc.rust-lang.org/std/future/trait.Future.html), [`std::task::Poll`](https://doc.rust-lang.org/std/task/enum.Poll.html))**

```rust
pub trait Future {
    type Output;
    fn poll(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<Self::Output>;
}

pub enum Poll<T> {
    Ready(T),
    Pending,
}
```

`poll` either finishes (`Ready`) or registers `cx.waker()` with whatever it is waiting on and returns `Pending`; when the event fires, the **waker** tells the executor to poll again. `Pin<&mut Self>` is a pointer that promises the future will not be moved again, which the state machine needs because a local held across `.await` may be borrowed by another local, making the future **self-referential** ([memory](memory.md#pin-and-self-referential-data)).

| Piece | Provided by |
| --- | --- |
| `Future`, `Poll`, `Context`, `Waker`, `Pin` | `core` (works in `no_std`) |
| Executor (the loop that polls tasks), timers, I/O reactor | A library: `tokio`, `smol`, `async-std` (discontinued), `embassy` (embedded), `glommio`/`monoio` (thread-per-core) |
| Spawn, join, select, channels | The executor's library, or `futures` |

There is no standard executor and no standard `spawn`, so libraries that need to spawn tasks are tied to one runtime (in practice tokio).

### Cancellation by drop and "cancellation safety"

To cancel a future you **drop** it. It stops at whichever `.await` it was suspended at, its locals' destructors run, and it is never polled again. There is no exception, no cleanup hook that can `await`, and no way for the future to refuse. `select!` uses this: when one branch finishes, the others are dropped. **(sketch)**

```rust
tokio::select! {
    msg = rx.recv() => handle(msg),               // cancel-safe: no message is lost
    _ = tokio::time::sleep(Duration::from_secs(5)) => timeout(),
}
// If the timeout wins, the `rx.recv()` future is dropped mid-await.
```

Whether dropping loses data depends on the future, so tokio documents a convention it calls **cancellation safety**. **(real, [tokio `select!` docs](https://docs.rs/tokio/latest/tokio/macro.select.html), tokio 1.55.0)**

> Cancellation safety can be defined in the following way: If you have a future that has not yet completed, then it must be a no-op to drop that future and recreate it.

Cancel-safe per tokio: `mpsc::Receiver::recv`, `TcpListener::accept`, `AsyncReadExt::read`, `StreamExt::next`. Not cancel-safe "and can lead to loss of data": `read_exact`, `read_to_end`, `read_to_string`, `write_all`. Not cancel-safe because "cancellation makes you lose your place in the queue": `Mutex::lock`, `Semaphore::acquire`, `Notify::notified`. None of this is in the type system; it is prose in each method's docs.

### Async closures and async fn in traits

**Async fn in traits** (AFIT) has been stable since 1.75; it desugars to a method returning `impl Future`. **(real, [blog 2023-12-21](https://blog.rust-lang.org/2023/12/21/async-fn-rpit-in-traits/))**

```rust
trait HttpService {
    async fn fetch(&self, url: Url) -> HtmlBody;
//  ^^^^^^^^ desugars to:
//  fn fetch(&self, url: Url) -> impl Future<Output = HtmlBody>;
}
```

Such a trait cannot be used as `dyn HttpService` (an `async fn` has an opaque return type, [type-system](type-system.md#trait-objects-and-dyn-compatibility)); "Native async fn dynamic dispatch in traits" is a 2026 goal, and the workarounds are `#[async_trait]` (boxes every future) or `dynosaur`.

**Async closures** have been stable since 1.85, with traits `AsyncFn`, `AsyncFnMut`, `AsyncFnOnce` in the prelude. Their point is that the returned future may borrow the closure's captures, which `|| async {}` could not. **(real, [1.85 announcement](https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/))**

```rust
let mut vec: Vec<String> = vec![];

let closure = async || {
    vec.push(ready(String::from("")).await);
};
```

They also make higher-ranked async callbacks expressible. **(real, same source)**

```rust
async fn f2(_: impl for<'a> AsyncFn(&'a u8))
{ todo!() }
```

### The `Send` bound problem

A future is `Send` (movable to another thread) only if every value it holds across an `.await` is `Send`. Multi-threaded executors require `Send + 'static` for spawned tasks. With AFIT, a generic caller has no way to say "and the future `fetch` returns must be `Send`". **(real, [blog 2023-12-21](https://blog.rust-lang.org/2023/12/21/async-fn-rpit-in-traits/))**

```rust
fn spawn_task(service: impl HttpService + 'static) {
    tokio::spawn(async move {
        let url = Url::from("https://rust-lang.org");
        let _body = service.fetch(url).await;
    });
}
// error: future cannot be sent between threads safely
```

Today's fix is for the trait author to decide, usually by generating two traits. **(real, same source)**

```rust
#[trait_variant::make(HttpService: Send)]
pub trait LocalHttpService {
    async fn fetch(&self, url: Url) -> HtmlBody;
}
```

and rustc warns on bare `async fn` in public traits: "use of `async fn` in public traits is discouraged as auto trait bounds cannot be specified". The planned fix is **return-type notation** (RTN): bounds on a method's return type written by the user, `T: HttpService<fetch(..): Send>`. It is on nightly (`return_type_notation`), an earlier stabilization FCP was closed over unresolved TAIT questions, and "Prepare TAIT + RTN for stabilization" is a 2026 goal gated on the next-generation trait solver ([type-system](type-system.md#the-trait-solver)). Not stable on 2026-12-20.

### Async drop

There is no async destructor on stable: `Drop::drop` is synchronous, so a future or connection that must `await` to clean up (flush a buffer, send a close frame, roll back a transaction) cannot do so when dropped. Nightly has `#![feature(async_drop)]` (tracking issue #126482, an `AsyncDrop` trait whose drop is an async method). **(sketch of the nightly shape; signature unverified)**

```rust
#![feature(async_drop)]
use std::future::AsyncDrop;
use std::pin::Pin;

struct Conn { /* … */ }
impl AsyncDrop for Conn {
    async fn drop(self: Pin<&mut Self>) {
        // send close frame, await the ack
    }
}
```

Status: still nightly-only, and in October 2026 a batch of soundness bugs was filed against it (a stale `Context` used after free, #164704; a double free in `async_drop_in_place`, #164614; locals freed without being dropped, violating the `Pin` drop guarantee, #164976), plus a regression bisected to nightly-2026-06-02. No 2026 project goal covers it. Workarounds: explicit `async fn close(self)` methods, or spawning cleanup onto the runtime from `Drop`.

### Structured concurrency, and its gaps

**Structured concurrency** means a task cannot outlive the scope that started it, so it may borrow from that scope and its errors propagate to it. Rust has it for **threads**: `std::thread::scope` (1.63) lets spawned threads borrow locals, because the scope joins them before returning. **(real, [`std::thread::scope`](https://doc.rust-lang.org/std/thread/fn.scope.html) docs)**

```rust
use std::thread;

let mut a = vec![1, 2, 3];
let mut x = 0;

thread::scope(|s| {
    s.spawn(|| {
        println!("hello from the first scoped thread");
        // We can borrow `a` here.
        dbg!(&a);
    });
    s.spawn(|| {
        println!("hello from the second scoped thread");
        // We can even mutably borrow `x` here,
        // because no other threads are using it.
        x += a[0] + a[2];
    });
    println!("hello from the main thread");
});

// After the scope, we can modify and access our variables again:
a.push(4);
assert_eq!(x, a.len());
```

For **async tasks** there is no equivalent on stable. A scoped-spawn API would rely on the scope's future being polled to completion, but any future can be dropped (cancelled) or `mem::forget`-ten mid-scope, after which spawned tasks would hold dangling borrows. This is the async version of the 2015 "leakpocalypse" ([memory](memory.md#leaks-are-safe-the-leakpocalypse)). So `tokio::spawn` requires `'static`, and borrowing work is done with `join!`/`FuturesUnordered` inside one task (concurrent, not parallel), or with `Arc`. Library attempts (`async-scoped`, `moro`) either block, use `unsafe` with documented caveats, or stay within one task. The "Immobile types and guaranteed destructors" 2026 goal (`Move`/`Forget`-style traits) is one proposed route to sound scoped tasks.

---

## Generators and `gen` blocks

A **generator** (Rust calls the general form a **coroutine**) is a function that can `yield` values and be resumed; `async` is built on the same compiler machinery. User-facing generators are unstable. The 2024 edition reserved the `gen` keyword (RFC 3513); `gen` blocks and `gen fn` are on nightly as `#![feature(gen_blocks)]` (tracking #117078), with no stabilization PR found. **(sketch of the nightly syntax)**

```rust
#![feature(gen_blocks)]

fn evens(limit: u32) -> impl Iterator<Item = u32> {
    gen move {
        let mut n = 0;
        while n < limit {
            yield n;              // suspends; the block is an Iterator state machine
            n += 2;
        }
    }
}
```

On stable the substitutes are `std::iter::from_fn`, hand-written `Iterator` impls, or the `genawaiter`-style crates built on async. The open design questions include self-borrowing generators (would need pinning, which `Iterator::next(&mut self)` does not provide) and async generators (`async gen`, which would make `Stream`/`AsyncIterator` easy to write; `AsyncIterator` itself is unstable).

---

## Effect-like colours

Each of these is a property of a function that callers must match, like an effect, but each has its own rules and none can be abstracted over.

| Colour | Means | Calls allowed inside | Callable from | Polymorphism over it |
| --- | --- | --- | --- | --- |
| `async fn` | Returns a future; may suspend | async and sync | async only (sync must block on an executor) | No (`?async` was proposed) |
| `const fn` | May run at compile time | const fns only | anywhere; at compile time in const contexts | Const traits (nightly) |
| `unsafe fn` | Caller must uphold a documented precondition | anything (inside `unsafe {}` blocks since edition 2024's lint) | inside `unsafe {}` | No |
| Fallible (`-> Result`) | May fail | anything | anywhere, but caller handles | No (`?` per type) |
| `gen` (nightly) | Yields values | | | No |
| Panicking | May unwind | | | Not tracked at all |

### `const fn`

A **`const fn`** can be evaluated by the compiler's interpreter (CTFE, compile-time function evaluation) when called in a const context (array lengths, `const` items, const generic arguments). Its body is restricted: no heap allocation that survives to run time, no non-const trait methods. **(sketch)**

```rust
const fn kib(n: usize) -> usize { n * 1024 }
const BUF: [u8; kib(4)] = [0; kib(4)];     // evaluated at compile time

// error on stable: trait methods are not const
// const fn sum<T: Add<Output = T> + Copy>(a: T, b: T) -> T { a + b }
```

**Const traits** (`impl const Add for X`, bounds `T: [const] Add` meaning "const if called in a const context") are the remaining piece of the effect-generics work: nightly `const_trait_impl` (tracking #143874), RFC 3762 (possibly refiled as RFC 4008, which had a lang design meeting on 2026-09-30), and a 2026 goal; syntax (`[const]` vs `~const`, `impl const` vs `const impl`) is not settled.

### `unsafe` as a colour

`unsafe fn` marks a precondition the type system cannot check; calling it requires an `unsafe {}` block, which is the caller's assertion that the precondition holds. Edition 2024 made `unsafe_op_in_unsafe_fn` warn, so the body of an `unsafe fn` is no longer implicitly an unsafe block, separating "this function has preconditions" from "this code discharges them". It also made `extern` blocks and some attributes (`no_mangle`, `export_name`, `link_section`) explicitly `unsafe`, and `std::env::set_var` an `unsafe fn` (data races with C code reading the environment). "Unsafe fields" (fields whose writes need `unsafe`) is a 2026 goal. See [memory](memory.md#12-escape-hatches).

### The keyword generics / effect generics initiative

In July 2022 the lang team announced the **Keyword Generics Initiative** to let one function be generic over `async` and `const` (proposed syntax `?async fn`, `~const`), so the ecosystem would not need parallel sync and async crates. Its 2023 progress report sketched `?async`/`?const` bounds and called the underlying idea "effect generics". **(sketch of the proposed, never-adopted syntax)**

```rust
// Proposed in the initiative's posts; not implemented in this form.
?async fn read_to_string(r: &mut impl ?async Read) -> io::Result<String> { /* … */ }
```

Status on 2026-12-20: no 2026 project goal covers async-generics or a general effect system; the only surviving part is const traits (above). The compiler briefly had an internal `effects` feature implementing const traits as a desugaring to an effect parameter; it was replaced by a dedicated implementation. Field-projection design meetings still ask "What compatibility with effects do we need or want to support?" (April 2026 goals update), which shows the idea is not dead, only unscheduled.

### `try` blocks

A **`try` block** scopes `?` to an expression instead of the whole function. Nightly only. After a successful experiment, the default became **homogeneous** (the block's error type is the same as the `?`-ed values', with no `From` conversion; PR #148725), with RFC 3721 heading for FCP in March 2026 and a new tracking issue #154391; heterogeneous blocks with an explicit type are a separate experiment (#149489). Lang triage on 2026-09-30 still listed stabilization blockers, including what homogeneity means for `Poll`. **(sketch)**

```rust
#![feature(try_blocks)]
let total: Result<i32, ParseIntError> = try {
    let a: i32 = "1".parse()?;
    let b: i32 = "2".parse()?;
    a + b
};
```

---

## Community effect-system experiments

Without language support, effect systems in Rust are encodings.

| Approach | Example | Limits |
| --- | --- | --- |
| Algebraic effects on nightly coroutines | `effing-mad` crate: effects declared as types, handlers as closures, built on `#![feature(coroutines)]` | Nightly only; one-shot (a coroutine cannot be cloned to resume twice) |
| Capability traits passed as arguments | `fn run(fs: &impl FileSystem, clock: &impl Clock)`; the "context and capabilities" proposal (Tyler Mandry, 2021) to make them implicit | Explicit threading, or a never-adopted language extension |
| Free monads / tagless final | Possible with traits + GATs | Heavy types, no HKT, closures fight the borrow checker |
| Stackful coroutines | `corosensei`, `may` | Separate stacks; FFI and `Send` hazards |
| Dependency injection through the type system | Axum extractors, Bevy systems (`fn system(q: Query<&Pos>, r: Res<Time>)`) | Domain-specific; resolved by trait impls on function signatures |

**(assessment)** The common obstacle is the ownership model: a multi-shot continuation would have to duplicate every captured value, which Rust can do only for `Clone` captures, and resuming a handler while holding a `&mut` borrow across the effect is exactly the self-referential, borrow-across-suspension case that `Pin` exists for.

---

## What a new language could take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Errors as values with a propagation operator | Explicit, cheap, composable | Without anonymous unions, every function needs an error enum or erasure |
| Panics separate from errors, configurable unwind/abort | Bugs vs expected failures; kernels pick abort | Untracked: every call may panic; unwinding needs landing pads and `UnwindSafe` |
| Stackless futures compiled to state machines | No per-task stack, sizes known statically, works in `no_std` | Self-reference needs `Pin`; colours; no multi-shot; recursion needs boxing |
| Library executors | Embedded and server runtimes from one design | Ecosystem split; libraries tie to one runtime |
| Cancellation by drop | Composable timeouts and `select` with no runtime support | "Cancellation safety" is prose; no async cleanup |
| One effect system instead of separate colours | `async`, `const`, `try`, `gen`, `unsafe` as one mechanism with polymorphism | What Rust tried to retrofit (keyword generics) and could not; must be designed in from the start |
| Structured concurrency guaranteed by the language | Tasks may borrow from their scope | Requires that scopes cannot be leaked or cancelled away: linear or non-forgettable scope handles |

## Sources

All read 2026-12-20 unless noted.

- The Rust Programming Language, ch. 9.2, https://doc.rust-lang.org/book/ch09-02-recoverable-errors-with-result.html — Listing 9-8, `?` chaining.
- `std::future::Future`, https://doc.rust-lang.org/std/future/trait.Future.html ; `std::task::Poll`, https://doc.rust-lang.org/std/task/enum.Poll.html — trait definitions (stable since 1.36; quoted from long-standing docs).
- `std::thread::scope`, https://doc.rust-lang.org/std/thread/fn.scope.html — scoped threads example.
- "Announcing Rust 1.100.0", https://blog.rust-lang.org/2026/11/12/Rust-1.100.0/ — `DropGuard`, never type.
- "Announcing Rust 1.85.0 and Rust 2024", https://blog.rust-lang.org/2025/02/20/Rust-1.85.0/ — async closures, 2024 edition list.
- "Announcing `async fn` and return-position `impl Trait` in traits", https://blog.rust-lang.org/2023/12/21/async-fn-rpit-in-traits/ — AFIT, Send problem, trait_variant, lint text.
- releases.rs 1.101.0, https://releases.rs/docs/1.101.0/ — `let_underscore_drop_guard`, C-unwind ABI guarantee.
- tokio `select!` docs (1.55.0), https://docs.rs/tokio/latest/tokio/macro.select.html — cancellation safety.
- async drop: Unstable Book, https://doc.rust-lang.org/beta/unstable-book/language-features/async-drop.html ; issues https://github.com/rust-lang/rust/issues/164704 , /164614 , /164976 , /164892 (via search results).
- `gen` keyword, Edition Guide, https://doc.rust-lang.org/edition-guide/rust-2024/gen-keyword.html ; tracking issue #117078 (status via search results).
- Const traits: tracking issue https://github.com/rust-lang/rust/issues/143874 ; RFC 3762 https://github.com/rust-lang/rfcs/pull/3762 ; lang design meeting notes https://hackmd.io/@rust-lang-team/rkMPO29qfe (via search results).
- try blocks: tracking https://github.com/rust-lang/rust/issues/154391 ; https://github.com/rust-lang/rust/pull/149489 ; lang triage https://hackmd.io/@rust-lang-team/SkBcQj5qGg (via search results).
- RTN: goal https://goals.rust-lang.org/2026/rtn.html (via search results).
- Rust Project Goals 2026, https://goals.rust-lang.org/2026/goals.html ; April 2026 update, https://blog.rust-lang.org/2026/05/18/project-goals-2026-04/ — Try trait, async dyn, Move trait, effects remark.
- Keyword Generics Initiative: "Announcing the Keyword Generics Initiative" (Inside Rust blog, July 2022) and its 2023 progress report — from memory of those posts; not re-fetched, so the exact syntax shown is labelled a sketch.
- `effing-mad` (crates.io), "Context and capabilities" (T. Mandry, 2021) — from memory; not re-fetched.

Not verified: the exact signature of the nightly `AsyncDrop` trait; the current `effing-mad` API; whether RFC 3721 (try blocks) completed FCP.
