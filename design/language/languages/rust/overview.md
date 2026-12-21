# Rust

> A compiled systems language that frees memory without a garbage collector: every value has one **owner**, and the compiler's **borrow checker** proves that every reference to it is gone before the owner frees it, and that nothing writes to a value while something else reads it.

Made by the Rust Project (open-source teams, with the non-profit Rust Foundation) · 1.0 on 2015-05-15; current stable **1.100.1** (2026-11-27), edition **2024**, 1.101 due 2026-12-24 · native code through LLVM on every major OS, plus WebAssembly and bare-metal `no_std` targets · stable, released every six weeks with a backwards-compatibility promise.

Snippets are labelled **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled. Nothing here was compiled. The research assessment (status, open questions, sources) is on [assessment](assessment.md); the full syntax is on [syntax](syntax.md).

## The pitch in one program

Parse a file of numbers on several threads, writing straight into one shared output buffer, with no locks, no reference counting, no copies of the text and no garbage collector. **(sketch)**

```rust
use std::thread;

fn parse_all(lines: &[&str], out: &mut [Option<f64>]) {
    for (line, slot) in lines.iter().zip(out.iter_mut()) {
        *slot = line.trim().parse().ok();             // Option instead of null or an exception
    }
}

fn main() {
    let text = std::fs::read_to_string("readings.txt").expect("readable file");
    let lines: Vec<&str> = text.lines().collect();    // views into `text`'s buffer: no string copies
    let mut parsed = vec![None; lines.len()];         // one heap buffer, owned by `parsed`

    thread::scope(|s| {
        // chunks_mut hands out non-overlapping &mut slices of the same buffer
        for (ls, out) in lines.chunks(1024).zip(parsed.chunks_mut(1024)) {
            s.spawn(move || parse_all(ls, out));      // each thread borrows; no Arc, no Mutex
        }
    });                                               // every thread is joined here; the borrows end

    let good: Vec<f64> = parsed.into_iter().flatten().collect(); // `parsed` is moved: unusable after
    let mean = good.iter().sum::<f64>() / good.len() as f64;
    println!("{} readings, mean {mean:.2}", good.len());
}                                                     // `text` and `good` freed here, deterministically
```

Several threads mutate one array at the same time, and the compiler has proved there is no data race: each thread got an exclusive `&mut` slice, the scope joins them before the borrows expire, and `lines` points into `text` without copying because the checker knows `text` outlives every thread. Give two threads the same slice and it refuses to compile (**sketch**, error code and wording as in [The Book ch. 4.2](https://doc.rust-lang.org/book/ch04-02-references-and-borrowing.html)):

```rust
thread::scope(|s| {
    s.spawn(|| parsed[0] = Some(1.0));
    s.spawn(|| parsed[1] = Some(2.0));
    // error[E0499]: cannot borrow `parsed` as mutable more than once at a time
});
```

In C or C++ this program compiles either way and the bug is found by a sanitizer or not at all; in Java, Go or TypeScript the same speed needs locks, atomics or copying, plus a garbage collector.

## What makes it different

### Every value has exactly one owner, and moving it ends the old name

Assignment and argument passing **move** a value (a cheap byte copy of its header; the heap buffer stays put) unless its type is `Copy`. The old name is then dead, and the value is freed when its last owner goes out of scope. **(real, [Book ch. 4.1](https://doc.rust-lang.org/book/ch04-01-what-is-ownership.html))**

```rust
let s1 = String::from("hello");
let s2 = s1;
println!("{s1}, world!");
```

```text
error[E0382]: borrow of moved value: `s1`
3 |     let s2 = s1;
  |              -- value moved here
5 |     println!("{s1}, world!");
  |                ^^ value borrowed here after move
help: consider cloning the value if the performance cost is acceptable
3 |     let s2 = s1.clone();
```

The compiler rejected a use-after-move, and inserted the `free` for `s2` at its scope end; the error message shows the whole story and a fix. Error messages like this are the feature users cite most ([tooling](tooling.md#10-error-messages-as-a-tooling-asset)).

### References are checked: many readers or one writer, never both

A **borrow** is a reference that does not own: `&T` (shared, read-only) or `&mut T` (exclusive). A **lifetime** (written `'a`) names how long a borrow is valid; it is inferred inside functions and written in signatures only when ambiguous. **(real, Book ch. 4.2 and ch. 10.3)**

```rust
let mut s = String::from("hello");
let r1 = &s;
let r3 = &mut s;          // error[E0502]: cannot borrow `s` as mutable
println!("{r1}, {r3}");   //   because it is also borrowed as immutable

fn longest<'a>(x: &'a str, y: &'a str) -> &'a str {   // result lives as long as both inputs
    if x.len() > y.len() { x } else { y }
}
```

The same rule rules out dangling pointers, iterator invalidation (`v.push` inside `for x in &v` is E0502) and data races, at zero run-time cost: a borrow is a plain pointer ([memory](memory.md#5-aliasing-sharing-and-mutation)).

### Data is enums and structs, and `match` must cover every case

Enums are **tagged unions** (each value records which variant it is). There is no `null`: absence is `Option<T>`, failure is `Result<T, E>`. **(sketch)**

```rust
enum Shape { Circle { r: f64 }, Rect(f64, f64), Empty }

fn area(s: &Shape) -> f64 {
    match s {
        Shape::Circle { r } => std::f64::consts::PI * r * r,
        Shape::Rect(w, h) => w * h,
        Shape::Empty => 0.0,
    }
}

fn first_tag(s: &str) -> Option<&str> {
    let Some(w) = s.split_whitespace().next() else { return None };   // let-else
    if let Some(t) = w.strip_prefix('#') && !t.is_empty() { Some(t) } // let chains (1.88, edition 2024)
    else { None }
}
```

Delete the `Shape::Empty` arm and compilation fails with `error[E0004]: non-exhaustive patterns: `Shape::Empty` not covered`.

### Errors are values, propagated with `?`

`?` returns early with the error (converting it via `From`), or unwraps the success value. Bugs are separate: `panic!` unwinds the stack running destructors, or aborts. **(real, [Book ch. 9.2, Listing 9-8](https://doc.rust-lang.org/book/ch09-02-recoverable-errors-with-result.html))**

```rust
use std::fs::File;
use std::io::{self, Read};

fn read_username_from_file() -> Result<String, io::Error> {
    let mut username = String::new();
    File::open("hello.txt")?.read_to_string(&mut username)?;
    Ok(username)
}
```

The file is closed on every exit path, including the `?` returns, because `File` implements `Drop` (a destructor): cleanup is tied to scope, not to `finally` ([effects](effects.md#errors)).

### Traits give type classes with zero-cost generics

A **trait** is an interface that types implement separately from their definition, like a Haskell type class. Generic code is **monomorphized** (copied and optimized per concrete type); dynamic dispatch is opt-in with `dyn`. **(sketch)**

```rust
trait Shape {
    fn area(&self) -> f64;
    fn describe(&self) -> String { format!("area {:.2}", self.area()) }  // default method
}

struct Square(f64);
impl Shape for Square { fn area(&self) -> f64 { self.0 * self.0 } }
fn total<S: Shape>(items: &[S]) -> f64 { items.iter().map(S::area).sum() } // static: one copy per S
fn total_dyn(items: &[Box<dyn Shape>]) -> f64 { items.iter().map(|s| s.area()).sum() } // vtable
```

Only one impl of a trait may exist per type in the whole program (**coherence**), enforced by the orphan rule: you can implement a trait only if you own the trait or the type ([type-system](type-system.md#coherence-and-the-orphan-rule)).

### Closures and iterators compile to plain loops

Each closure has its own anonymous type and is inlined into the generic function it is passed to, so an iterator chain usually compiles to the loop you would write by hand. The compiler infers whether a closure only reads (`Fn`), mutates (`FnMut`) or consumes (`FnOnce`) what it captures. **(sketch)**

```rust
let words = ["apple", "Bob", "cherry", "Dave"];
let total: usize = words.iter()
    .filter(|w| w.starts_with(char::is_uppercase))
    .map(|w| w.len())
    .sum();                                    // no intermediate Vec is allocated

let mut seen = Vec::new();
let mut record = |w: &str| seen.push(w.to_owned());   // FnMut: mutably borrows `seen`
record("x"); record("y");
```

While `record` is alive, `seen` is mutably borrowed, so reading `seen` before the last call to `record` is a compile error ([memory](memory.md#7-closures)).

### Thread safety is inferred from the types

`Send` (may move to another thread) and `Sync` (may be shared between threads) are **auto traits**: a type has them when all its fields do. `Rc` (non-atomic reference counting) is neither, so it cannot reach another thread. **(sketch, error code real)**

```rust
use std::sync::{Arc, Mutex};
let counter = Arc::new(Mutex::new(0));           // atomic count + lock: Send + Sync
let c = Arc::clone(&counter);
std::thread::spawn(move || *c.lock().unwrap() += 1);

let rc = std::rc::Rc::new(5);
std::thread::spawn(move || println!("{rc}"));
// error[E0277]: `Rc<i32>` cannot be sent between threads safely
```

Nobody annotated anything; the property came from the fields. Deadlocks and logic races remain possible ([memory](memory.md#11-concurrency)).

### `async` compiles to a state machine; the runtime is a library

An `async fn` returns a **future**, an enum of its suspension points whose size is known at compile time. Nothing runs until an **executor** polls it, and the language ships none: tokio (servers) and embassy (microcontrollers) are ordinary crates. **(sketch, shortened from the echo server in the [tokio README](https://github.com/tokio-rs/tokio); the full version is on [runtime](runtime.md#9-async-runtimes-are-libraries))**

```rust
#[tokio::main]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let listener = TcpListener::bind("127.0.0.1:8080").await?;
    loop {
        let (mut socket, _) = listener.accept().await?;
        tokio::spawn(async move {
            let mut buf = [0; 1024];
            let n = socket.read(&mut buf).await.unwrap_or(0);
            let _ = socket.write_all(&buf[..n]).await;
        });
    }
}
```

Cancelling a task means dropping its future. The costs are real: `Pin`, `Send` bounds on spawned futures, no async destructors, and sync/async API splits ([effects](effects.md#async)).

### Macros and `derive` generate code from a type's definition

`#[derive]` runs a **procedural macro** (a Rust program executed by the compiler on the tokens of the item) to write trait impls. `serde` turns a struct into a serializer for any format. **(real, [serde.rs](https://serde.rs/derive.html))**

```rust
#[derive(Serialize, Deserialize, Debug)]
struct Point { x: i32, y: i32 }

let serialized = serde_json::to_string(&Point { x: 1, y: 2 }).unwrap();   // {"x":1,"y":2}
let back: Point = serde_json::from_str(&serialized).unwrap();
```

Macros see tokens, not types, and run unsandboxed at build time ([metaprogramming](metaprogramming.md#running-arbitrary-code-at-build-time)).

### `unsafe` is a marked, local escape hatch

Inside an `unsafe` block you may dereference raw pointers, call `unsafe fn`s (including C), and implement `Send`/`Sync` by hand. Everything else stays checked. `Vec`, `Rc` and `Mutex` are safe APIs built on `unsafe` internals. **(sketch)**

```rust
let v = vec![10, 20, 30];
let p: *const i32 = v.as_ptr();
// SAFETY: index 2 is within the vector's length.
let third = unsafe { *p.add(2) };
unsafe extern "C" { fn abs(x: i32) -> i32; }        // edition 2024: extern blocks are `unsafe`
let a = unsafe { abs(-3) };
```

Safe code cannot cause undefined behaviour, provided every `unsafe` block it depends on is correct; the exact aliasing rules `unsafe` code must follow are still not normative ([memory](memory.md#12-escape-hatches)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| C/C++ speed with no GC pauses | Ownership inserts frees at compile time; values are unboxed; generics are monomorphized | Long compile times and large binaries ([tooling](tooling.md#5-build-times-and-incremental-compilation)) |
| No use-after-free, double free, null deref, data race in safe code | Borrow checker + `Option` + `Send`/`Sync` | Choosing owned / `&` / `&mut` everywhere; some correct programs are rejected |
| Exhaustive, explicit error handling | `Result`, `?`, exhaustive `match` | An error enum per module, or `anyhow`/`thiserror` |
| One binary from servers to microcontrollers to Wasm | `core`/`alloc`/`std` layering; executors as libraries | Ecosystem split between async runtimes |
| Code that keeps compiling for years | Six-week trains, nightly-only feature gates, editions, Crater runs | Features spend years on nightly (the never type took ten) |
| A tooling bundle that just works | Cargo, crates.io, rustup, rust-analyzer, Clippy, rustfmt, doctests | Build scripts and proc macros run arbitrary code on your machine |
| A good base for verification | `&mut` uniqueness removes aliasing from proofs | Verifiers live outside the language, each with its own spec syntax ([verification](verification.md)) |

## Where it falls short

- Graphs, parent pointers and observers do not fit single ownership: they need `Rc<RefCell<_>>`, indices or `unsafe` ([memory](memory.md#17-what-it-costs-the-programmer)).
- Compile times are the top complaint; 45% of people who left Rust cite them ([tooling](tooling.md#5-build-times-and-incremental-compilation)).
- Async has gaps: no async drop, no scoped tasks, `Send` bounds on trait methods need return-type notation, still nightly ([effects](effects.md#the-send-bound-problem)).
- No effect system: `async`, `const`, `unsafe` and fallibility are separate "colours" that split APIs ([effects](effects.md#effect-like-colours)).
- No dependent, refinement, literal or higher-kinded types; const generics cannot do arithmetic on stable ([type-system](type-system.md#what-rust-does-not-have)).
- The flow-sensitive borrow checker (Polonius) is still nightly-only, so some correct code is rejected ([memory](memory.md#nll-and-polonius)).
- Known soundness holes exist in the type checker, one open since 2015 ([type-system](type-system.md#soundness-and-known-holes)).

## Try reading this

A small command-line tool that loads a TOML config, checks it, and prints a summary, written the way application code usually is: `serde` for parsing, `thiserror` for the error type, a trait, an iterator chain, and a unit test module. **(sketch)**

```rust
use serde::Deserialize;
use std::{collections::HashSet, fs, path::Path};

#[derive(Debug, Deserialize)]
pub struct Config {
    pub region: String,
    #[serde(default)]
    pub buckets: Vec<Bucket>,
}

#[derive(Debug, Deserialize)]
pub struct Bucket {
    pub name: String,
    pub versioned: bool,
}

#[derive(Debug, thiserror::Error)]
pub enum ConfigError {
    #[error("cannot read {path}: {source}")]
    Read { path: String, #[source] source: std::io::Error },
    #[error("invalid TOML: {0}")]
    Parse(#[from] toml::de::Error),
    #[error("bucket name `{0}` is used twice")]
    Duplicate(String),
}

pub trait Summary {
    fn summary(&self) -> String;
}

impl Summary for Config {
    fn summary(&self) -> String {
        let versioned = self.buckets.iter().filter(|b| b.versioned).count();
        format!("{}: {} buckets ({versioned} versioned)", self.region, self.buckets.len())
    }
}

pub fn load(path: &Path) -> Result<Config, ConfigError> {
    let text = fs::read_to_string(path).map_err(|source| ConfigError::Read {
        path: path.display().to_string(),
        source,
    })?;
    let config: Config = toml::from_str(&text)?;          // `From` turns toml's error into ours

    let mut seen = HashSet::new();                        // insert returns false on a repeat
    if let Some(b) = config.buckets.iter().find(|b| !seen.insert(b.name.as_str())) {
        return Err(ConfigError::Duplicate(b.name.clone()));
    }
    Ok(config)
}

fn main() {
    match load(Path::new("infra.toml")) {
        Ok(config) => println!("{}", config.summary()),
        Err(e) => { eprintln!("error: {e}"); std::process::exit(1) }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_duplicates() {
        let c: Config = toml::from_str(r#"
            region = "us-east-1"
            buckets = [{ name = "a", versioned = true }, { name = "a", versioned = false }]
        "#).unwrap();
        assert_eq!(c.buckets.len(), 2);
        assert!(c.summary().contains("1 versioned"));
    }
}
```

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code: tokens, items, patterns, operators, attributes, editions |
| [assessment](assessment.md) | Status on 2026-12-20 (1.100, Polonius, next solver), what a new language could take or leave, open questions |
| [type-system](type-system.md) | Structs, enums, traits, coherence, GATs, `dyn` compatibility, const generics, `impl Trait`, the never type, variance, soundness holes, editions |
| [memory](memory.md) | Ownership, borrows, lifetimes, NLL and Polonius, `Rc`/`Arc`/`RefCell`, `Pin`, leaks, `unsafe` and aliasing models, allocators, Wasm, six worked tasks |
| [effects](effects.md) | `Result`/`?`/panic, async/await and `Future`, cancellation, the `Send` problem, async drop, generators, `const`/`unsafe` as colours, `try` blocks |
| [metaprogramming](metaprogramming.md) | `macro_rules!`, procedural macros, `build.rs`, `const fn`, const generics, reflection (nightly), serde, sqlx and other macro DSLs |
| [runtime](runtime.md) | The compiler pipeline and MIR, LLVM/Cranelift/GCC backends, monomorphization, targets, Wasm and JS, `no_std`, FFI, closure serialization, async runtimes |
| [verification](verification.md) | Why ownership helps provers; RustBelt, Miri; Verus, Creusot, Prusti, Kani, Aeneas, Flux side by side; contracts; the trust ledger |
| [tooling](tooling.md) | Cargo and crates.io, editions and stability, rustup, rust-analyzer, build times, Clippy, rustdoc, supply chain, error messages, agent workflows |
