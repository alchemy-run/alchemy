# Blood: memory model

Anomaly's Blood checks memory mostly **at compile time**. A parameter is a read borrow by default, `mut` lends it for in-place writes, and `move` gives it away. A returned or stored borrow has to name its lender (`-> view T from { p }`), or be `.clone()`d. Non-`Copy` values have one owner and are dropped where that owner's scope ends; `linear` values must be consumed. A `provide { std.mem.Arena } { … }` block is a bump region that is rewound when the block exits. There is no tracing GC. Reference counting is narrow: the compiler counts recursive-enum cells and `fn`-value environments, and `std.sync.Shared<T>` is a counted handle that the program must `release`. Library handles (memory-mapped views, hot-reload boxes) and opt-in allocator sanitizers add run-time use-after-free and double-free traps. Ordinary references carry no generation checks.

*Disambiguation: an unrelated open-source language by another author is also called "Blood" and uses generational references. It is out of scope here; search results mixing the two should be read with care ([overview](overview.md)).*

Labels, extending [overview](assessment.md#labels):

| Label | Meaning on this page |
| --- | --- |
| **Real** | Code or prose published by Anomaly, quoted with repo and path. Includes standard-library source text we extracted from Anomaly's released `std-store` |
| **Verified** | Something we observed ourselves in a released artifact: a string or symbol in a binary, an instruction count, a file layout |
| **Claimed** | Stated by the authors and not checkable by us |
| **Inferred** | Our conclusion. We give the evidence and a confidence: high, medium or low |
| **Sketch** | Code we wrote. It has not been compiled |
| **Unknown** | No evidence either way |

| Fact box | |
| --- | --- |
| Mechanism | Owned values with read/`mut`/`move` parameter conventions; views that may be returned only with a named lender; implicit drops; `linear` must-consume; lexical arena regions (Inferred, high) |
| Decided when | Compile time, plus a second ownership verifier over the compiler's IR ("BIR ownership rule …", Verified) |
| GC? | None (Claimed; no collector runtime found, Verified by absence in the stdlib and the runtime IR templates) |
| RC? | Yes, but narrow: atomic counts on compiler-made "cells" and on `std.sync.Shared<T>` (Real/Verified); none on `str`, `Vec`, `buf` (Real) |
| What the programmer writes | `mut x`, `move x` (signature and call site), `x: view T`, `-> view T from { p }`, `.clone()` / `.to_owned()`, `@derive(Copy)`, `linear`, `?Discard`, `defer` / `errdefer`, `provide { std.mem.Arena } { … }`, `Shared.share` / `release` |
| Run-time memory failures | Traps for bounds, overflow, arena and heap budgets; `use_after_free` / `double_free` traps in library handles and allocator checks; stack overflow (guard page); leaks (a `Shared` that is never released, arenas, cycles of ids); OOM |

---

## Evidence base

The compiler source is still private. Anomaly has, however, published a prebuilt toolchain: a public GitHub release on `anomalyco/crypt`, tag `toolchain-3e3a92ed-6ad85ad3a` ("Blood toolchain 3e3a92ed-6ad85ad3a (macOS arm64)", 2026-12-20). It contains the `blood` compiler binary and the standard library's sealed store. The store holds the source text of every std definition. We downloaded it and inspected it statically; we did not execute anything.

| Source | How much | What it can tell us |
| --- | --- | --- |
| App code in 8 `anomalyco` repos: `crypt` (442 files), `thermite` (210), `hex` (87), `psychoscript` (51), `thorn` (35), `bpack` (23), `casket` (18), `baku` (3) | 869 `.blood` files, ~424k lines; every file searched by census (below), ~60 files read closely | What working programmers write: idioms, workarounds, what never appears |
| Toolchain packages (`pkg/ui`, `verify`, `http`, `tls`, `sqlite`, `image`, …, `libs/ws`) | 386 files, ~139k lines | Library-author idioms: `view` types, `from`, arenas, closures as parameters |
| Standard library source, carved from `std.pack` in the toolchain's `std-store` (our extractor: 8,874 definition texts in 184 files) | ~96k lines; memory-relevant modules read in full (`copy`, `box`, `mem`, `sync/shared`, `rt_mem`, `arena`, parts of `rt_arena`, `rt_slab`, `rt_buf`, `rt_str`, `rt_libc`, `rt_guard`, `sync/mutex`, `sync/channel`, `tasks`, `par_bytes`, `hot`, `json_cursor`) | The library's own documentation of the rules (trait docs state them outright), allocator and RC implementations, trap codes |
| `blood` compiler binary (Mach-O arm64, 35 MB, links only `libSystem`) | `strings` (40,235 strings), import table, instruction histogram (8.4M instructions) | Compiler error texts, the ownership checker's rule names, runtime IR templates (allocator, arena, RC cells, traps), the embedded `blood guide` |
| `bgrep` 0.1.7 binary (macOS arm64, from blood-lang.org) | `strings`, imports, disassembly (591k lines) | Which runtime pieces reach an ordinary shipped program; atomic-instruction counts |
| `blood_motion.wasm` (44 KB, blood-lang.org) | Exports (and the compiler's wasm runtime template) | The wasm32 allocator and trap ABI |
| Prose: `thermite/blood/CONTRIBUTING.md`, `psychoscript/blood/ARCHITECTURE.md` ("Hard Blood Rules"), `pkg/ui/AGENTS.md`, READMEs, std doc comments, the site and issues (previous pass) | All rule-like prose files in the repos (10 found) | Rules the authors state |
| Web search, X posts (previous pass) | — | Nothing new on memory from the authors; third-party pages repeat the "value semantics, no GC" claim |

Versions differ across sources. Thermite comments cite "Blood 0.0.2", psychoscript pins 0.0.14 (a different numbering), and the toolchain is "pinned Blood 0.0.4 #3e3a92ed" (`crypt/scripts/install-toolchain.sh`). Where they disagree, the toolchain wins. In particular, the older rule "Blood can't return a borrow" (thermite) no longer holds: see rule 4.

### Census across all 1,439 files (Verified counts, `scripts/census.sh`)

| Construct | Apps (869 files) | Toolchain pkgs | Std |
| --- | ---: | ---: | ---: |
| `.clone()` | 8,980 (in 622 files) | 783 | 711 |
| `move x` | 3,197 | 1,796 | 961 |
| `defer` / `errdefer` | 613 / 24 | 328 / 0 | 160 / 16 |
| `linear struct/enum` declarations | 6 | 31 | 33 |
| `@derive(...Copy...)` | 339 | 868 | 465 |
| `view T` in types / `-> view` / `from { }` | 178 / 1 / 54 | 164 / 5 / 74 | 164 / 9 / 102 |
| `provide { … Arena }` / `needs { … Arena }` | 15 / 46 | 142 / 0 | 33 / 7 |
| `Shared<` / `Mutex` / `Channel` | 22 / 22 / 233 | 5 / 5 / 3 | 59 / 102 / 51 |
| `Box<` or `Box.new` | 6 | 0 | 14 |
| closure literals `\|…\|` as arguments | ~227 | 90 | 54 |
| `fn(…)` types | 17 | 11 | 2 |
| `scope {` / `fork {` | 23 / 34 | 9 / 7 | 3 / 3 |
| self-referential types (`recursive.py`) | 5 | 0 | 5 |
| `std.Unsafe` | 0 | 3 | 2 |
| `@budget(max_heap_allocs = 0)` | (992 across apps + pkgs) | | |

What the numbers say. Cloning is the everyday tool: about one `.clone()` per 47 lines of app code. Closures are rare: about one per 1,900 lines, and four out of five are `sort_by`, transactions or `with_mutex`. Recursive types are nearly absent: 10 in 659k lines. Trees are built from vectors and indices (§8).

---

## The model as best we can reconstruct it

1. **Parameters are read borrows.** **Real**: "Ownership: params borrow; `mut x: T` (not `x: mut T`), `move x: T`; `let x = ..` (mutable)" (the `blood guide` text embedded in the compiler, Verified string). The compiler message is: "`view` is not a call-argument modifier: pass `x` directly (arguments borrow by default)". Whether a small read parameter is passed by address or by value is the compiler's choice (**Unknown**). A borrowed `str` carries a `STR_CAP_BORROWED` capacity word (Real, `std/rt_str.blood`).
2. **`mut` is an exclusive in/out borrow, marked at both ends; `move` transfers ownership.** **Real** (thermite CONTRIBUTING). The checker refuses aliasing: "two arguments of this call reach the same `mut` owner: compute one into a local first" (Verified string). This is Swift/Hylo `inout` exclusivity.
3. **Every non-`Copy` value has one owner and is dropped implicitly where its scope ends, unless it is `linear`.** **Real**: `std.Discard` doc: "A scope may drop a value of `T: std.Discard`: every type but a `linear` one and whatever holds one." The compiler emits drop glue (`@__blood_drop_…`, "DropSlot of an owning slot needs the drop glue", Verified). Deep drops are scheduled iteratively, not recursively: "Shallow drops (<= 64 entries) stay in TLS with zero allocation; deeper drops spill" (Verified IR comment).
4. **A borrow can leave a function only with its lender named.** **Real/Verified**: `pub fn std.Box.view<T>(b: std.Box<T>) -> view T from { b }`; the error text is "the view outlives its lender: `.to_owned()` or `.clone()` where it is kept, or return `-> view T` to hand back the parameter itself". With one possible lender it can be left implicit (`crypt/libs/paper/css.blood`: `priv fn css_value(s: str) -> view str`). With several, "name the one it lends (`-> T from { <parameter> }`)". This is Rust's lifetime elision with parameter names in place of lifetimes (**Inferred, high**).
5. **Copies are never implicit, except for `Copy` types.** **Verified string**: "a value that is kept (stored, returned or moved on) must be owned, and copies are stated, never implicit: write `.clone()` where it is kept, `move x` if the caller gives it up, or return `-> view T` to hand back the parameter itself". `.clone()` is O(N) for a heap owner: "free for a bitwise value, and for a heap owner (`str`, `buf`, `Vec`, `Map`, `Set`) an O(N) allocation the caller sees" (Real, `std.Clone` doc). An unmarked struct **moves** on read: "add `@derive(Copy)` and its reads keep copying; left unmarked, a read will move it" (Verified).
6. **`v[i]`, `match`/`is` bindings and `for x in v` give views.** **Real** (psychoscript rules 8–9, thermite "Patterns give views"). An element cannot be moved out of a `Vec` by index: "`move v[i]` cannot move an element out of a `Vec`: bind it first (`let x = v[i].clone(); f(move x)`), or take it out with `v.swap_remove(i)`" (Verified). A loop may not write the collection it iterates: "iterate `for i in 0..v.len()` and index" (Verified). `match move x` and `for x in move v` consume (Real).
7. **A struct field must be owned to be stored somewhere long-lived, but a struct may hold a slice as a view type.** **Real**: `std.json.Cursor { priv src: [u8], … }` is `@derive(Copy)` and is built by `Cursor.new(src: [u8]) -> Cursor`. `std.Storable` ("owns everything it reaches … no `view`, slice, closure, bare `fn` or unbounded type parameter") is required by boxes and process-wide cells. `std.Portable` is required by thread crossings. **Inferred (medium)**: a struct holding a slice is itself a borrowed type whose lender is tracked like a `view`. We could not see the rule that tracks it.
8. **Closure literals are second-class; `fn` values copy their captures.** **Verified strings**: "a closure is second-class: pass a closure literal directly as a call argument … rather than storing a closure", and "keep it as a `fn(T) -> R` value, which copies its captures". A closure parameter's type says what its result may borrow: `f: |T| -> R from { f }` or `from {}` (Real, `std.sync.Shared.with`). A capturing stack closure lives in the caller's frame ("stack closure outlived its frame" is an internal check, Verified). A `fn` value's environment is heap-allocated through `@__blood_cell_alloc` (Verified IR, `%fenv_~n = call ptr @__blood_cell_alloc`) and is therefore reference-counted (**Inferred, medium**).
9. **The heap comes from a size-class slab allocator over `malloc`/`mmap`, with per-thread caches.** **Real** (`std/rt_mem.blood`, `rt_buf.blood`, `rt_slab.blood`): power-of-two classes 32 B to 4 KiB, per-thread free lists with byte budgets ("216 KiB a thread at most"), and 1 MiB chunks. `str` is 24 bytes `{data, len, cap}` with up to 23 bytes inline (Real, `rt_str.blood`). `buf<T>` (inside `Vec`, `Box`, `Map`) is a header-less 24-byte owner (Real, `BUF_ITEMS_OFFSET`).
10. **`provide { std.mem.Arena } { … }` is a lexical region.** Allocations inside it bump a thread-local arena; at block exit the arena rewinds to its watermark and runs registered drops (`@__blood_arena_restore`, `%ArenaDropNode`, Verified IR). The checker refuses an escape: "a slice or view leaves the `Arena` block that supplies it: return an owned value" (Verified). The old `region { }` syntax was renamed to this: "`region { .. }` becomes `provide { std.mem.Arena } { .. }`" (Verified). Only a few std functions need it (C strings for FFI, `std.slice.new`) (Real). Confidence: **high**.
11. **Reference counting exists in two narrow places.** (a) Compiler-made **cells** hold recursive-enum payloads and `fn` environments. `__blood_cell_alloc` stores count 1, `__blood_cell_retain` increments, and `__blood_cell_drop` frees at the last reference, through acquire loads (Verified IR). A count above `RC_STATIC_FLOOR` marks an immortal static cell (Real, `IMMORTAL_RC`, "recursive enums / closures"). Cloning a recursive enum probably retains its cell instead of deep-copying (**Inferred, medium**: clone glue calls `__blood_cell_retain` on payloads). (b) **`std.sync.Shared<T>`** is "Explicit atomic-RC handle (`linear`: `.copy()` refused …)" (Real). `share` increments, `release` decrements, and the handle is linear, so forgetting to release is a compile error.
12. **`linear` means "consumed exactly once".** **Verified**: "linear value must be consumed before scope exit", "a `linear` value must be consumed exactly once: pass it on to the function that consumes it (`close(move x)`, `send(move x)`), or return it". `?Discard` on a generic parameter admits linear types (Real, `std.Discard`). The string "expected modifier `copy`, `linear`, or `affine`" (Verified) belongs to the `blood find --rules` codemod step `set_modifier` and to an ownership filter, not to the declaration grammar: no declaration writes `affine`, which names the default ownership class of an unmarked type ([tooling](tooling.md#cli-commands-seen)).
13. **`defer` runs on every normal exit, failures included; `errdefer` runs only when a failure leaves the block; neither runs on a trap.** **Verified**: "an `errdefer` action cannot fail: it runs while a failure is already leaving". **Real** (`std/sync/mutex.blood`): "a normal `fail`, `return`, `break` or `continue` writes `T` back, pops and unlocks, while a trap that `_longjmp`s past those defers leaves the node linked … to poison". A failure (`fail`) is a value returned along ordinary paths; binaries have no unwind tables (overview). Confidence: **high**.
14. **`Portable` means "may move to another thread"; `Shareable` means "may be read from several threads at once". Both are derived structurally.** **Real**: "Structurally derived thread-crossing bounds, checked by access at each call." **Verified**: "Generic captures and direct fork views must be Shareable; values moved across threads must be Portable"; "cannot move a non-copy or linear outer local into a `fork` job: borrow it if `Shareable`, or transfer it via a `Channel`"; "a `Task` spawned inside `scope` cannot outlive that `scope`". So a `fork` body may *borrow* outer data with no copy, because `scope` joins it first (**Inferred, high**).
15. **Interior mutability is std-only.** **Verified**: "`@interior_mut` is written only in the std or compiler realm: an application holds a std.sync type instead". Applications share mutable state through `Mutex`, `Atomic`, `Channel` and `Shared`.
16. **Run-time memory checks exist, but only for library handles and allocator sanitizers.** **Real**: `std.rt.ReadView` ("generation-checked, reader-pinned slot … Any read after `close` traps `use_after_free`"), `std.hot` handles (20-bit slot generation), and Windows fd tables. The allocator always traps some double frees (a block already at its free-list head, a misaligned pointer, a slab block already marked free), and checks more under `BLOOD_RT_SCRUB`, `BLOOD_RT_GUARD` (page-guarded "vault" with canaries and a quarantine ring) and `BLOOD_RT_POISON`. A `change_under_view` trap kind exists in every binary (Verified string). We did not find what emits it (**Unknown**). We found **no** per-dereference generation check on ordinary values (**Inferred, high**: no such runtime function among the IR templates, and few atomic or check instructions in `bgrep`).
17. **Escape hatches are capabilities.** **Real**: `pub service std.Unsafe {}`, "The ambient capability unchecked work needs: pointer arithmetic, transmute, uninitialized memory. A package that holds it `provide`s it; `main` is never granted it." Zero app uses.

## What would confirm or refute each inference

| Rule | Cheapest observation once the compiler and docs ship |
| --- | --- |
| 1 | `blood build --emit llvm` of `fn f(x: Big) -> u64` to see whether `x` arrives as a pointer |
| 4 | Compile `fn first(a: str, b: str) -> view str { a }` and read the error naming `from` |
| 5 | Check that `let y = x` on an unmarked struct then reading `x` gives "use of moved value" |
| 7 | Store a `Cursor` built from a temporary `Vec` in a struct that outlives it; expect a lender error |
| 8 | Declare `let f: fn(u64) -> u64 = \|x\| x + n` and look in the IR for `__blood_cell_alloc` and a retain on copy |
| 8 (services) | Pass a closure literal that calls `std.sys.Clock.now()` to an inlinable callee and to one that cannot be expanded; expect only the second to be refused ([effects](effects.md#how-dispatch-works)) |
| 10 | Return a `[u8]` from inside `provide { std.mem.Arena }`; read the error. Time a loop that allocates inside and outside an arena |
| 11a | Clone a deep recursive enum and count `malloc` calls (`@budget(max_heap_allocs = 0)` around the clone would trap if it deep-copies) |
| 11b | Drop a `Shared<T>` without `release`: expect a linear-value error |
| 13 | A test that `fail`s inside a block with `defer` and `errdefer` that print |
| 14 | A `fork` that reads an outer `Vec<str>` without cloning; check that it compiles, and that a `mut` borrow does not |
| 16 | `grep` the compiler source for the emitter of `__blood_trap_change_under_view`; run a program that writes a `Map` while iterating it |
| §10 | The grammar of the concurrent-arms construct ("expected at least two concurrent arms"); `all`/`race` are only variable names in public code |
| general | The language reference's chapter on ownership, if one exists |

## How this sits next to documented designs

| Design ([memory-concepts](../../memory-concepts.md)) | Where Blood matches | Where it differs or is unknown |
| --- | --- | --- |
| Hylo ([§8.3](../../memory-concepts.md#83-hylo-four-parameter-conventions-and-projections)) | Default read borrow, `mut` ≈ `inout`, `move` ≈ `sink`; no first-class references; closures limited | Blood returns views with `from { p }`, close to Hylo's projections. It is unknown whether Blood has anything like `subscript` yields. Blood has `linear` and arenas; Hylo has neither |
| Swift MVS ([§8.1](../../memory-concepts.md#81-swift-copy-on-write-inout-exclusivity), [§8.2](../../memory-concepts.md#82-swift-ownership-borrowing-consuming-copyable)) | Exclusivity of `mut`, `consuming` ≈ `move` | Swift copies implicitly with copy-on-write; Blood never copies implicitly (`.clone()` is explicit and O(N)). No COW on `Vec`/`str` (Real: `Shared.with` says "zero COW") |
| Mojo ([§8.4](../../memory-concepts.md#84-mojo)) | read / `mut` / owned (`move`) argument conventions; `^`-like explicit transfer | Mojo has lifetimes as types and `ref` returns; Blood names the lender parameter instead |
| Rust ([§6](../../memory-concepts.md#6-ownership-and-borrowing-rust), [§6.3](../../memory-concepts.md#63-lifetimes-and-elision)) | Affine owners, drops at scope end, borrow-checking on an IR, `Send`/`Sync` ≈ `Portable`/`Shareable`, `Arc` ≈ `Shared` | Parameters borrow by default (Rust moves). No lifetime variables, only `from { param }`. No `&` reference values. `Shared` must be released explicitly (linear), where `Arc` drops itself. Closures are second-class |
| Austral ([§5.7](../../memory-concepts.md#57-austral-a-minimal-specified-design)) | `linear` must-consume; capabilities as values (`std.Unsafe`, services) | Austral is linear-first with explicit borrow regions; Blood is affine-by-default with `linear` opt-in |
| Zig `defer` + arenas ([§7.3](../../memory-concepts.md#73-arenas-manual-regions)) | `defer`/`errdefer` with the same meaning; arenas | Blood's arena is a checked lexical region (escapes rejected). Zig's arena is an allocator value with no checks |
| Generational references ([§9.1](../../memory-concepts.md#91-vale-generational-references), [§9.2](../../memory-concepts.md#92-slot-maps-and-generational-indices)) | Only as library handles (`ReadView`, `std.hot`): generational indices, not generational references | Ordinary values are not checked at run time |

---

## 1. The model in one example

A real hot-path function from `hex`. `dst` is the caller's buffer, written in place through a `mut` slice. `count` is a scalar the caller sees incremented. `p` is a `Copy` struct passed by value.

```blood
// Real: anomalyco/hex site/scripts/annotate/ink_core.blood:65-77 (@83ea140), abridged
fn stamp(mut dst: [f64], mut count: u64, p: Point, a: f64, b: f64, pressure: f64, time: f64, kind: f64) {
    let i = count * STRIDE
    count += 1
    if i + STRIDE > dst.len { return }    // bounds checks would trap otherwise
    dst[i] = p.x
    dst[i + 1] = p.y
    // …
}
```

Nothing is allocated or freed. Functions like this are compiled to wasm with `@budget(max_heap_allocs = 0)`, which makes any allocation trap at run time (Real, `hex/site/scripts/annotate/band_feedback.blood`; the compiler's allocator template counts allocations against `__blood_heap_deadline`, Verified).

A second real example shows an owner, a linear handle, `defer`, `errdefer` and a failure path in one function:

```blood
// Real: anomalyco/crypt libs/post/check_mail.blood (@c526fb6), abridged
pub fn compare_inbox(mut db: sqlite.Db, account: str, …) -> str
    needs { sqlite.SqliteSys } fails { sqlite.SqliteError, Fault } {
    db.exec("BEGIN IMMEDIATE")?
    errdefer rollback_quiet(mut db)               // only if a failure leaves
    ready_to_compare(mut db, account)?
    {
        let st = db.prepare("SELECT …")?          // st owns a statement handle
        defer { let _ = try st.close() }          // every exit of this block
        bind(mut st, [.Text(account.clone()), .Text(place.clone())])?   // owned copies into a Vec
        if !st.step()? { fail stale() }           // defer runs, then errdefer
        here = st.int(0)?
    }
    // …
}
```

`account` is a read borrow, so putting it in a `Vec` needs `.clone()` (rule 5). The two `Vec`s and their `str`s are dropped by the callee or at scope end.

---

## 2. Where values live

Scalars, `@derive(Copy)` structs and `simd<…>` values live in registers or on the stack. Heap owners are three-word values on the stack whose bytes are on the heap. The layouts are Real (std doc comments):

```blood
// Real: std/rt_mem.blood (Blood 0.0.4 std-store)
/// A `str`'s `cap` field (word 2): `0` for static/empty/non-owning, `> 0` for owned heap bytes.
pub const std.rt.STR_CAP: u64 = 2;
/// Byte offset from a `buf<T>` allocation base to element 0 (zero-header 24-byte layout).
pub const std.rt.BUF_ITEMS_OFFSET: u64 = 0;
// Real: std/rt_str.blood
/// The `n` bytes at `p` as an owned `str`: inline up to 23 bytes, so a short slice or unchecked
/// view allocates nothing, else a block of the class it needs.
```

`Vec<T>` is `struct std.Vec<T> { items: buf<T> }` and `Box<T>` is `struct std.Box<T> { slot: buf<T> }` (Real). A box is a one-element buffer; there is no separate pointer type.

| Place | Holds | Freed by | Evidence |
| --- | --- | --- | --- |
| Stack / registers | scalars, `Copy` structs, the 24-byte headers of `str`/`buf`/`Vec` | return | Real |
| Slab heap | `str` > 23 bytes, `buf` contents, `Shared` boxes, cells | the owner's drop (`buf`), the last release (`Shared`, cells) | Real |
| Thread arena | allocations inside `provide { std.mem.Arena }` | block exit (rewind) | Verified IR + Real |
| Static read-only memory | `const` data, immortal cells | never | Real (`RC_STATIC_FLOOR`) |
| Process root / TLS block | runtime words only (`RtRoot`, `RtTls`) | — | Real; applications get "No user statics/globals" (psychoscript rule 13) |

A `const` "is read each time it is named, so it cannot hold a linear value" (Verified). Self-recursion by value is rejected: "it holds itself by value, so its size is infinite; put the recursion behind a variant of a recursive enum or a buffer" (Verified).

---

## 3. Who frees, and when

The compiler inserts drops where an owner's scope ends. For a `buf`, a drop frees the block into the thread's size-class cache. A drop of a 32- or 64-byte string is inlined and also catches a double free:

```blood
// Real: std/rt_str.blood, doc of str_free_place (abridged)
/// Frees the heap block of the owned `str` at `place` (`cap == 0` is a no-op): … A
/// 32- or 64-byte block under no sanitizer goes onto its free list inline, … and traps
/// `double_free` when it already heads that list (the O(1) check …)
```

The cost per allocation is a thread-local free-list pop. The cost per free is a push, plus a heap-budget counter increment when `@budget` is active (Verified IR):

```text
// Verified: IR template in the compiler binary (abridged)
noalias nonnull ptr @__blood_cell_alloc(i64 %size, i64 %align, ptr %site) {
  %count = load i64, ptr %tls_allocs ; %limit = load i64, ptr %tls_deadline
  %over = icmp uge i64 %count, %limit
  br i1 %over, label %budget, label %alloc       ; @budget(max_heap_allocs = N) traps here
  …
  store i64 1, ptr %p                            ; a cell starts with count 1
```

Arena regions free in bulk. The arena is a per-thread 1 MiB block chain: "Bumps `bytes` at `align` … from the current 1 MiB slab, chaining a fresh segment only when the active slab cannot fit the request" (Real, `std/rt_arena.blood`). At block exit `@__blood_arena_restore(wm)` rewinds and runs the `ArenaDropNode` list (`{ptr, i64, ptr, i64, ptr}`: next, watermark, data, length, drop function; Verified type). An arena's overflow "is region memory, so `@budget(max_heap_allocs = 0)` inside `provide { Arena }` still holds" (Real).

Reference-counted things are freed at their last release: `Shared` explicitly (rule 11b), cells by compiler glue.

---

## 4. Static vs runtime: what is checked when

| Property | When | Evidence |
| --- | --- | --- |
| Use after move, partial moves ("hole at drop") | compile time | Verified: "use of moved value", "BIR ownership rule HoleAtDrop" |
| A view outliving its lender, unnamed lender | compile time | Verified (rule 4) |
| Writing through a read borrow; writing while a view is live | compile time | Verified: "a write lands while a view or loan still reads the value" |
| `mut` aliasing at a call | compile time | Verified: "aliased_call_arguments" |
| Slice escaping an Arena block | compile time | Verified (rule 10) |
| Linear consumed exactly once | compile time | Verified (rule 12) |
| Thread crossing (`Portable`, `Shareable`), task outliving `scope` | compile time | Verified (rule 14) |
| The above, re-checked on the compiler's IR | compile time (second pass) | Verified: eleven "BIR ownership rule …" names (`BorrowedWrite`, `LenderKilled`, `BorrowWithoutLoan`, `LinearAtExit`, `BorrowedReturn`, `UseUninit`, …) |
| Bounds, overflow, shift, divide by zero, UTF-8 boundary, `requires`/`ensures` | run time trap unless "proved away" | Verified trap names; Claimed elision ([type-system](type-system.md#refinements-and-check-elision)) |
| `@budget` heap/step/copy limits | run time trap | Verified |
| Use after close of `ReadView` / `std.hot` handles | run time trap (`use_after_free`) | Real |
| Double free | run time trap, some always on, more under `BLOOD_RT_SCRUB`/`GUARD` | Real |
| Use after free of ordinary memory | ruled out statically (Inferred); additionally caught by the guarded heap when enabled | Real (`rt_guard.blood`) |
| Leaks | not checked (a forgotten `Shared` is a linear error; cycles of ids or arena growth are not) | Inferred |

---

## 5. Aliasing, sharing and mutation

There are no reference values. A *view* (a temporary, read-only permission to look at a value someone else owns) appears as a parameter, a `view T` type, a slice `[T]`, a pattern binding, or a function result tied to a parameter. This is the returning form:

```blood
// Real: std/box.blood (Blood 0.0.4 std-store)
/// A read of the boxed value where it lies, so no copy is made.
pub fn std.Box.view<T>(b: std.Box<T>) -> view T from { b } {
    b.slot[0u64]
}
```

Mutation goes through `mut` parameters and through places such as `v[i].field = x` (Real rule 8). Pattern bindings never alias mutably: "pattern bindings cannot be marked `mut`: pattern matching binds a value or copy rather than an in-place mutable alias into the scrutinee" (Verified). That is why "an enum's payload can't be changed in place … Mutable trees are structs" (Real, thermite CONTRIBUTING).

Before `from` existed, thermite paid for the missing returned borrow with clones:

```blood
// Real: anomalyco/thermite blood/thermite/openapi.blood:6-8 (@ebdfb7b)
// Rust walks the description by reference. Blood can't return a borrow, so a place in the description is an OaNode:
// the value (a clone) and its JSON pointer from the root, …
```

Moving out of a place without leaving a hole uses `std.mem.replace`/`take`/`swap` (71 app uses). Each works "even for a linear value":

```blood
// Real: std/mem.blood
/// Put `value` in `place` and return its previous contents, even for a linear value.
/// The value must own everything it contains. A field of a vector element works:
/// `std.mem.replace(mut tracks[i].notes, Vec.new())`.
pub fn std.mem.replace<T: std.Storable + ?Discard>(mut place: T, move value: T) -> T {
    let old: T = move place
    place = move value
    old
}
```

---

## 6. Linearity, affinity, uniqueness in the types

Kinds are per type and derived from parts. An unmarked type is affine: it moves on use and is dropped implicitly. `@derive(Copy)` makes it unrestricted. `linear` makes it must-consume. The "can it be dropped?" question is a trait, `Discard`, that every generic parameter assumes unless it says `?Discard`:

```blood
// Real: std/copy.blood
/// A scope may drop a value of `T: std.Discard`: every type but a `linear` one and whatever holds
/// one. On `fn`, `trait` and `impl` headers, unmarked `<T>` carries the bound implicitly and
/// `<T: ?Discard>` relaxes it so the body must consume each `T`. … A type meets it by its parts,
/// never by an impl; this trait has no methods.
@prelude pub trait std.Discard {}
```

Five structural traits make up the ownership vocabulary: `Clone`, `Copy`, `Discard`, `Storable`, `Portable` (plus `Shareable`). All are "met by its parts, never by an impl" (Real). Linearity is polymorphic through `?Discard`, as in `Shared.release_with<T: ?Discard + …>(move s, drop_value: |move T| -> () …)`, which hands a linear payload to a caller-given disposer (Real). Conflicts are rejected: "`… cannot be both `linear` and Copy`" (Verified).

App code uses `linear` for connections whose closing matters:

```blood
// Real: anomalyco/crypt libs/relay/link.blood (@c526fb6)
/// One connection to the service. Linear: every path ends in `close` (a caller writes
/// `defer relay.close(move link)` once it has one).
pub linear struct Link {
    client: ws.WsClient
    session: Session
}
```

---

## 7. Closures

A closure literal can only be passed as a call argument. It lives in the caller's frame and may capture by view. A function that takes one says what the closure's result may borrow:

```blood
// Real: std/sync/shared.blood
/// Borrows `T` in place for `f` (zero copies, zero COW, `T` stays at its heap address).
/// `from { f }` rejects views borrowed from `T` escaping the closure at check time.
pub fn Shared.with<T: ?Discard + std.Portable + std.Shareable, R>(s: Shared<T>, f: |T| -> R from { f }) -> R {
```

The compiler's rules (Verified strings):

```text
a closure is second-class: pass a closure literal directly as a call argument (such as `|x| { my_fn(x) }`
  or `|a| -> u64 { a + 1 }`) rather than storing a closure or passing a generic/effectful/fallible named `fn` directly
pass the closure as a call argument, or keep it as a `fn(T) -> R` value, which copies its captures
a stack closure capture moves a buffer owner by value: every call would drop its handle words
a closure in the loop captures a value the loop moves: capture a `.clone()` made inside the body, or hoist the closure out of the loop
```

A `fn(T) -> R` value is first-class enough to pass down (`send: fn(move ui.FieldChange) -> Msg`, Real, `pkg/ui/view.blood`). The UI library still avoids keeping one: "No function or message slot is retained in a field route" (Real, same file). Whether a `fn` value can be called twice after its captures were *moved* in is **Unknown**. Copied captures suggest it can (Inferred, medium). Callback-shaped Rust code was rewritten into services with state in layers (thermite `eval.blood:8-10`, Real). That follows the authors' rule that a closure can't use a service, which is stricter than what the compiler enforces: a closure literal may use the caller's ambient services when the callee's body can be expanded where those services are known, and only a callee that cannot be inlined, or a `fn` value, refuses them ("a block that uses failures, regions, or ambient services is passed to a function whose body cannot be expanded here", "`fn` values capture no environment or ambient services", Real, [effects](effects.md#how-dispatch-works)).

---

## 8. Cyclic and shared data

Graphs and trees are vectors of `Copy` records with integer links. This is the real HTML tree in Crypt's renderer, with parent links:

```blood
// Real: anomalyco/crypt libs/paper/model.blood (@c526fb6)
/// One node of the tree, in document order. The children of node `i` are `i + 1`, then the
/// `end` of each child in turn, up to `nodes[i].end`.
@derive(Copy)
pub struct Node {
    tag: Tag
    /// `NO_NODE` for a root.
    parent: u32 = 4294967295
    /// One past the last descendant; `i + 1` for a leaf.
    end: u32 = 0
    // …
}
// in Document: nodes: Vec<Node>
```

The std library offers this pattern as a type: `std.arena.Arena<Id, T>`, "Dense contiguous storage indexed strictly by a typed ordinal `Id` … so callers cannot … mix IDs from two arenas" (Real). Freeing the graph means dropping the vector. A stale id is a logic bug, not a memory error. psychoscript runs a mark-sweep collector over such ids for the JavaScript heap it implements (Real, `gc.blood`).

Recursive enums exist (`std.json.Value { List { items: buf<Value> } }`, `std.meta.QuoteTree { Binary { lhs: QuoteTree, rhs: QuoteTree } }`, Real). Direct recursion is stored in RC cells (rule 11a). Cells have no weak references we could find, and an immutable enum cannot form a cycle, so cells cannot leak through cycles (**Inferred, medium**).

Shared mutable state between tasks uses `Shared<Mutex<T>>`:

```blood
// Real: anomalyco/thermite blood/thermite/apply_worker_host.blood:26-33 (@ebdfb7b), abridged
let env_cache: std.sync.Shared<std.sync.Mutex<Map<str, Option<str>>>> =
    std.sync.Shared.new_mutex<Map<str, Option<str>>>(Map.new())
let cached = std.sync.Shared.with_mutex<…>(env_cache, |mut cache: Map<str, Option<str>>| -> Option<Option<str>> {
    cache.lookup_str(name)
})
```

---

## 9. Resources that are not memory

There are two tools: `linear` types, so a handle must reach its `close`, and `defer`/`errdefer`, so it does on every exit. Crypt combines them:

```blood
// Real: anomalyco/crypt client/evidence.blood (@c526fb6), abridged
let link = provider.gmail_open(provider.GMAIL_API, evidence_limits())?
defer provider.GmailLink.close(move link)     // consumes the linear link at scope exit
let profile = link.profile(login.secret)?     // still usable as a read borrow until then
if !profile.address.eq_ignore_ascii_case(login.address) { fail provider.ProviderError.Authorization }
```

The rules for `defer` bodies (Verified strings): "a `return`, `break`, `continue` or `?` cannot leave a `defer` body", "a `defer` action cannot pass on a callback's failures; handle them with `try ... catch` inside it". A layer that owns linear state must free it the same way: "a layer ends its own linear state: after this `let`, write a `defer` whose call takes it by `move`".

A trap is different from a failure. It does not run defers, and it poisons any mutex a critical section held:

```blood
// Real: std/sync/mutex.blood, doc of mutex_unwind_enter
/// … a normal `fail`, `return`, `break` or `continue` writes `T` back, pops and unlocks,
/// while a trap that `_longjmp`s past those defers leaves the node linked for
/// `@__blood_export_unwind` to poison.
```

Thermite's rule for applications: overflow "traps and ends the process" (Real). Exit code 101 (overview, runtime).

---

## 10. Effects, continuations and async

Effects in Blood are capabilities (`needs`) and typed failures (`fails`), not resumable handlers. We found no continuation capture in the std or in the IR templates. `fiber_spawn(job: || -> ())` exists. Its native body only runs the job inline (`{ job(); 0u64 }`, Real, `std/tasks.blood`); fibers are a feature of the compiler's VM ("VM fibers have typed TLS blocks", Real). So the memory model needs no snapshot of references across a suspension (**Inferred, high**). Cancellation uses tokens (`recv_cancel(…, tok: CancelToken)`, Real). `suspends` is used in std: it marks a service operation that may pause the running task (`Sleep.sleep`, `Signals.wait`), which natively blocks the thread and under the VM parks the fiber (Real, [effects](effects.md#suspends-operations-that-may-pause-real)). `all` and `race` appear in app code only as ordinary variable names; the multi-arm concurrent construct the diagnostics mention has an **Unknown** spelling ([effects](effects.md#concurrency-structured-tasks-real)).

One effect does interact with memory: a closure parameter's `fails E` is forwarded through `with_mutex`, which uses `defer` to write the value back and unlock "on every exit, so a failing closure cannot leave a stale value or a held lock" (Real).

---

## 11. Concurrency

Threads are structured: `scope { fork { … } }` joins every task. A fork can borrow `Shareable` outer data, must move only `Portable` data, and cannot take a `linear` or non-`Copy` local by move ("transfer it via a `Channel`", Verified). Data-parallel helpers read a shared slice without copying it:

```blood
// Real: std/par_bytes.blood
/// `data` is only *viewed*, never moved: `R: Portable` plus `from {}` on `f` is the whole proof
/// that a chunk-derived view cannot outlive the call, with zero shared counters and zero `unsafe`.
pub fn par_line_slices<R: std.Portable>(data: [u8], min_chunk: u64, f: |LineChunk| -> R from {}) -> Vec<R> needs { std.tasks.Tasks } {
```

Foreign code must be marked thread-safe: "the worker reaches an `extern service` not declared `shareable`: mark the foreign binding `shareable extern service` only if its C functions are thread-safe" (Verified). Atomic RC appears only where the program asks for it (`Shared`, `Channel` sinks, cells). In `bgrep` we counted 71 atomic adds and 142 compare-and-swaps in 591k lines of disassembly (Verified). Pervasive atomic RC would produce thousands (Inferred, medium; counts are static, not dynamic).

---

## 12. Escape hatches

`unsafe` is a capability, `std.Unsafe` (Real, rule 17), and app code never uses it. FFI goes through `extern service` with typed pointers (`std.ffi.Ptr`, `MutPtr`, `CStr`). The compiler restricts what crosses the boundary: "bare `str` and `view str` cannot cross C ABI", "C may only read this type; lend it without mut or move" (Verified). C strings for FFI are built in the arena (`CStr.from_str(s: str) -> CStr needs { std.mem.Arena }`, Real). The manual allocators open to applications are `SlabArena` (`alloc_bytes`, `reset`, `free(move s)`) and `Arena<Id, T>` (Real).

---

## 13. What can still go wrong

| Failure | Status | Why |
| --- | --- | --- |
| Use after free / dangling view | ruled out statically for ordinary code (Inferred, high); traps for library handles (Real) | rules 4, 10, 16 |
| Double free | ruled out by single ownership; the allocator traps cheap cases anyway | Real |
| Data race | ruled out by `Portable`/`Shareable` + std-only `@interior_mut` (Inferred, high) | Verified strings |
| Leak | possible: arena growth inside a long block, ids nobody reclaims, `fn`-environment cells if cycles were possible (Unknown), FFI memory | Inferred |
| Stale index | possible, program logic | Real pattern |
| Stack overflow | possible; guard pages (`pthread_attr_setguardsize`, `sigaltstack` imports, Verified) print "possible stack overflow" | Verified |
| OOM | trap `arena_out_of_memory` or host refusal | Verified |
| Pauses | none from memory management; a deep drop is drained iteratively (rule 3) | Verified |
| Fragmentation | size-class slabs with per-thread caches; caches are capped by byte budgets | Real |

---

## 14. Proofs and erasure

Refinements remove bounds and overflow checks when a guard proves them (Claimed; [type-system](type-system.md#refinements-and-check-elision)). Unproved `requires`/`ensures` become run-time traps (`requires_violation`, Verified). The compiler checks ownership twice: once in the front end (`blood.own.*`) and again on its IR (`blood.prove.own_*`, "BIR ownership rule …", Verified symbol and string names). The std-store ships a `proofs/` directory (`std.proof`, `behavior-N` files, Verified file names, contents not decoded). Nothing shows the user-facing prover reasoning about aliasing (**Unknown**).

---

## 15. Other targets

wasm32 uses the same model with its own allocator: a bump pointer plus 28 size-class bins, growing with `memory.grow`. Modules export `blood_alloc`, `blood_free` and `__blood_last_trap_ptr` (Verified: compiler IR template and the site's `blood_motion.wasm`, [runtime](runtime.md#the-wasm-module-verified)). The JavaScript host owns what it borrows:

```text
// Real: anomalyco/hex site/scripts/annotate/INTERFACE.md:52-55 (@83ea140)
- A Blood slice is `(byte address, element count)`. … Re-read `.data` after anything that can grow
  memory. Reuse frame scratch and call `.free()` when a temporary buffer's owner finishes.
```

There is also an interpreter ("BIR VM", `--engine vm`) that holds "no raw pointers" (Real, `std.rt.slice_eq_u8` doc). There is no JavaScript backend.

---

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| 30 MB OpenAPI: 1.4 s in Blood vs 0.6 s in Rust, because Blood "can't return a borrow" and clones | thermite `blood/workers/scaffold.md` (Real) | One workload, measured on an older Blood without `from` |
| Per-change instruction deltas inside std ("forcing it into every clone site cost `str_join` 19% more instructions") | std doc comments (Real) | Internal measurements, no harness published |
| Thread free-list caps: "216 KiB a thread at most, where one flat depth of 4096 pinned 33.4 MiB" | `std/rt_mem.blood` (Real) | Authors' measurement |
| Tool RSS: bdu 8.94 MiB vs dust 113 MiB; bjq 108× less RAM on `-s length` | blood-lang.org (Claimed) | Vendor |
| Few atomic RMW instructions in shipped binaries (bgrep 71 adds + 142 CAS; compiler ~430 adds in 8.4M instructions) | our disassembly (Verified) | Static counts only |

---

## 17. What it costs the programmer

The main costs are explicit clones, index-based structures, and a vocabulary of conventions. The compiler's messages teach the conventions. These are real texts from the binary (Verified):

```text
this parameter is a read borrow, so it cannot be written through: declare it `mut` in the signature
  (`mut x: T`) and pass `mut x` at every call site, or mutate an owned `x.clone()`
a borrowed view cannot be kept here: make an owned `.clone()` at the place that keeps it (a store, a return
  or a call argument); a slice of a view inside a conditional, or a method call on a join of views, has no legal spelling yet
the value was moved once already: move it once, at its last use, or `.clone()` it before the move
`.copy()` is retired: write `.clone()` to duplicate the value, `.to_owned()` to own what a view looks at, or nothing where the value copies
```

Awkward or impossible, per the texts: a view chosen by a conditional ("has no legal spelling yet"), storing closures, mutating an enum payload in place, moving an element out of a `Vec` by index, and returning a view without `from`. The 8,980 app clones are the measured price.

---

## 18. Rosetta: six small tasks

### 1. In-place map

The idiom comes from the compiler's advice ("iterate `for i in 0..v.len()` and index") and `mut` parameters (Real).

```blood
// Sketch, not compiled
fn double_all(mut v: Vec<u64>) {
    for i in 0..v.len() { v[i] = v[i] * 2 }     // writes in place; overflow traps
}
// call site: double_all(mut xs)
```

No allocation. `for x in v` would give read views, and writing `v` inside it is rejected.

### 2. Call a closure twice

Closure parameter syntax is Real (`f: |T| -> R from {}`, `std/tasks.blood`).

```blood
// Sketch, not compiled
fn apply_twice(x: u64, f: |u64| -> u64 from {}) -> u64 { f(f(x)) }

fn demo(names: Vec<str>) -> u64 {
    apply_twice(1, |n| n + names.len())          // captures `names` as a view; no copy, no heap
}
```

Allowed, because the closure only reads its capture. A closure that captured `names` by `move` is refused ("every call would drop its handle words"). Storing the closure needs a `fn(u64) -> u64` value, which copies its captures into a counted heap cell (rule 8).

### 3. Tree with parent pointers

Pointers are impossible: there are no reference values and no `@interior_mut` outside std. The real workaround is Crypt's `Node` (§8). A minimal version:

```blood
// Sketch, not compiled, following crypt libs/paper/model.blood
@derive(Copy)
struct Node { parent: u32 = 4294967295, first_child: u32 = 4294967295, next: u32 = 4294967295, value: u64 = 0 }

fn add_child(mut nodes: Vec<Node>, parent: u32, value: u64) -> u32 {
    let id = nodes.len().to_u32()
    nodes.push(Node { parent, next: nodes[parent.to_u64()].first_child, value })
    nodes[parent.to_u64()].first_child = id     // place write through a view (rule 6)
    id
}
// freeing: the Vec's owner leaves scope; one free for the whole tree
```

### 4. Open a file, use it, guarantee it is closed

Real code (§9): a `linear` handle plus `defer … close(move h)`, with `errdefer` for rollback. Any `fail` or `?` runs the defers. A trap does not (Real, mutex doc), but a trap ends the process, and the OS reclaims the descriptor.

```blood
// Sketch, not compiled; shape of crypt client/evidence.blood
fn first_line(path: str) -> str needs { std.sys.Fs } fails { std.sys.IoError } {
    let f = open_handle(path)?             // a linear handle
    defer close_handle(move f)             // runs on return and on failure
    read_line(f)?                          // read borrow of f
}
```

### 5. Share a large immutable value between two tasks

Borrow it into forked tasks. `scope` joins them before the owner can go away (rule 14), so no copy and no count is needed:

```blood
// Sketch, not compiled; rules from the Verified fork messages and par_bytes doc
fn count_both(corpus: Vec<str>) -> u64 needs { std.tasks.Tasks } {
    scope {
        let a = fork { count_words(corpus) }     // `Vec<str>` is Shareable: borrowed, not copied
        let b = fork { count_lines(corpus) }
        a.join_ok() + b.join_ok()
    }
}
```

For data that must outlive the scope, use `Shared.new(move v)` and one `share()` per task, with a `release` on every path (Real API, rule 11b).

### 6. Use after free / use after move

The compiler rejects it. The texts are Verified strings from the binary, so the exact rendering is unknown:

```blood
// Sketch, not compiled
fn f(move s: str) { … }
fn g() { let s = "x".clone(); f(move s); f(move s) }
// error: the value was moved once already: move it once, at its last use, or `.clone()` it before the move
```

A dangling library handle is a run-time trap instead: a `ReadView` read after `close` "traps `use_after_free`" (Real).

---

## 19. Takeaways as options

| Option | Cost |
| --- | --- |
| Borrow-by-default parameters with call-site `mut`/`move` | Noise at every call; the 8,980 clones show where owned data is needed |
| Return views by naming the lender parameter (`-> view T from { p }`), instead of lifetime variables | Cannot express a view chosen by a conditional (the authors' own error says so); no views stored in long-lived structs |
| Structural ownership traits (`Discard`, `Storable`, `Portable`, `Shareable`) derived from parts, never implemented by hand | Fixed vocabulary; generic code writes `?Discard` |
| Linear opt-in on an affine default, with `defer`/`errdefer` for exits | Traps skip defers; a resource manager needs poisoning for locks |
| Checked lexical arenas as an effect (`needs { Arena }`, `provide { Arena }`) | Escapes must be copied out; long blocks accumulate memory |
| Narrow RC: counted cells for recursive enums and `fn` environments; a linear, explicitly released `Shared` | Explicit `share`/`release` bookkeeping; trees are usually indices anyway |
| Generation-checked handles only for resources that really can be closed under you (mmaps, hot-reload) | A second safety mechanism to explain |
| Allocator sanitizers as environment switches (`BLOOD_RT_GUARD`, `SCRUB`, `POISON`) | Only catch what a test run touches |
| `@budget(max_heap_allocs = 0)` as a checked "no allocation here" contract | Checked at run time, not proved |

---

## Corrections applied to other pages

These corrections were applied to the other Blood pages on 2026-12-20.

- **[overview](overview.md) banner, [runtime](runtime.md#memory-model):** a prebuilt compiler and std **are** public. The `anomalyco/crypt` release `toolchain-3e3a92ed-6ad85ad3a` (2026-12-20) carries `bin/blood` (Blood 0.0.4) and `bin/std-store`, whose `std.pack` holds the source text of all 184 std files. `anomalyco/thorn-packages` points `blood` 0.0.4 at private `blood-private` commits. Public Blood source also grew: `crypt` (442 files) and `baku` (3) are new beyond the six repos listed before.
- **[runtime](runtime.md#memory-model), "zero RC":** right for `str`/`Vec`, wrong in general. The compiler emits atomic RC for cells (recursive enums, closure environments), and `std.sync.Shared<T>` is a linear atomic-RC handle.
- **[runtime](runtime.md#memory-model) and [type-system](type-system.md#the-full-keyword-list-verified), `region`:** `region { .. }` is retired syntax that "becomes `provide { std.mem.Arena } { .. }`" (compiler message). The page's `region r { … }` sketch should use the `provide` form. "`Arena` is a service" is now Real (`pub service std.mem.Arena {}`).
- **[type-system](type-system.md#parameter-modes-move-mut-plain-real), `view`/`inout`:** `inout` is retired ("`inout` becomes `mut`"). `view` is a *type* modifier, not a parameter mode ("`view` goes on the type, not the parameter: write `x: T` … or `x: view T`").
- **[overview](overview.md) "zero `unsafe`":** a `std.Unsafe` capability exists. `main` is never granted it, and app code never uses it.
- **[effects](effects.md#ffi-is-an-effect-extern-service-real), `shareable`:** the meaning is now known. It marks an extern service whose C functions are thread-safe, which a `fork` worker may reach.
- **The previous version of this page:** "There is no `Box`" (wrong: `std.Box<T>` is in the prelude, though psychoscript's style rules ban it); "Blood can't return a borrow" (true only of older Blood); "closures cannot be stored" (closure literals cannot, `fn(T) -> R` values can); "`linear` appears only twice" (now 6 in apps, 64 in std and packages); "whether `defer` runs on `fail` is not stated" (it does; traps skip it).

## Sources

All fetched or inspected 2026-12-20/21. Nothing was executed.

- Toolchain release: https://github.com/anomalyco/crypt/releases/tag/toolchain-3e3a92ed-6ad85ad3a (asset `crypt-toolchain-3e3a92ed-6ad85ad3a-macos-arm64.tar.gz`, sha256 `bf92d21f…3f13e`): `bin/blood` (strings, imports, instruction histogram), `bin/std-store/k2-std/…/std.pack` (std source text; extractor `scripts/carve_pack.py`), `std.paths`, `proofs/` (names only), `pkg/*`, `libs/ws`
- `anomalyco/crypt` @`c526fb6`: `scripts/install-toolchain.sh` (version pin), `libs/relay/link.blood`, `conn.blood`, `libs/post/check_mail.blood`, `client/evidence.blood`, `client/main.blood`, `client/imap_idle.blood`, `libs/paper/model.blood`, `libs/paper/css.blood`, `libs/provider/drive_gmail.blood`
- `anomalyco/thermite` @`ebdfb7b`: `blood/CONTRIBUTING.md` (ownership rules), `blood/thermite/openapi.blood`, `eval.blood`, `apply_worker_host.blood`, `blood/pkg/jv/value.blood`, `blood/workers/scaffold.md`
- `anomalyco/psychoscript` @`51daa10`: `blood/ARCHITECTURE.md` (Hard Blood Rules), `blood/psychoscript/src/gc.blood`
- `anomalyco/hex` @`83ea140`: `site/scripts/annotate/ink_core.blood`, `band_feedback.blood`, `set_nerves.blood`, `INTERFACE.md`
- `anomalyco/casket` @`aac4200`, `thorn` @`916dd0c`, `bpack` @`a4d2b79`, `baku` @`7e1bd56`: censused, Arena uses read
- `anomalyco/thorn-packages`: `blood/delegate.json`, `blood-bin/package.json` (private compiler source pins)
- Std modules quoted (from the store): `std/copy.blood`, `box.blood`, `mem.blood`, `core.blood`, `rt_mem.blood`, `rt_str.blood`, `rt_arena.blood`, `arena.blood`, `sync/shared.blood`, `sync/mutex.blood`, `sync/channel.blood`, `rt_libc.blood` (`ReadView`), `rt_guard.blood`, `hot.blood`, `tasks.blood`, `par_bytes.blood`, `json_cursor.blood`, `json_value.blood`, `meta_nodes.blood`, `slice.blood`, `ffi/cstr.blood`
- https://blood-lang.org/releases/bgrep/latest.json and `bgrep-0.1.7-macos-arm64.tar.gz` (strings, imports, disassembly); https://blood-lang.org/wasm/blood_motion.wasm
- Org and author repo scans via the GitHub API (73 `anomalyco` repos pushed since 2026-10-15; the author's personal repos), GitHub code search for `.blood` files
- Third party, secondary: https://github.com/neiii/awesome-blood (no new source); web search results [The Factum](https://thefactum.ai/articles/afbb8f3b-e782-4e33-a18a-64135f2b3d3d), [Sulat](https://news.sulat.com/2026/12/11/blood-language/), [hn.today](https://hn.today/s/blood-a-memory-safe-systems-language), [dailylaunch](https://dailylaunch.org/p/blood) (repeat the vendor claims only)
- Earlier pass (kept): blood-lang.org pages and `llms-full.txt`, anomalyco/blood issues, the author's posts; see [overview](assessment.md#sources)
