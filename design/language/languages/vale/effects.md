# Vale: effects, errors and concurrency

Back to [overview](overview.md).

Vale has no effect system, no async/await, no threads, no exceptions and no unwinding. What it has: `Result`/`Opt` values for errors, a `panic` that prints and exits the process, `pure` functions and blocks (which are a memory-model device, but also the nearest thing to an effect annotation), linear structs that force a future call (Higher RAII), and a prototype of **perfect replayability** that records every value entering through FFI so a run can be replayed exactly. Concurrency was designed in detail (structured `parallel foreach` over frozen regions, mutex-guarded regions, colorless virtual threads with segmented stacks, deterministic replay of channels and mutexes) and **none of it was built**; the parser accepts `parallel` and ignores it. Valen drops replayability and has published nothing on effects or async beyond "a better async story" on a wish list ([§7](#7-valen)).

Snippets are **(real)** (from a cited source) or **(sketch)**. Status labels: **Implemented**, **Prototype**, **Design only**.

## 1. Effects, or their absence

There is no way to say in a type that a function performs I/O, allocates, or may fail. Any function may call `extern` C functions, `println`, or `panic`. The only effect-like annotation is `pure`.

## 2. `pure`: read-only access to everything that existed before

A `pure` function or block may not modify data that existed before it began; data it creates itself is mutable. The compiler uses this to treat all pre-existing data as an immutable region and skip generation checks ([memory.md §5](memory.md#5-aliasing-sharing-and-mutation)). **(real, compiler test `programs/pure/pure_func_return_struct.vale`)**

```vale
struct Engine { fuel int; }
struct Spaceship { engine Engine; }
pure func makeSpaceship() Spaceship {
  Spaceship(Engine(10))            // creating new data is allowed
}
exported func main() int {
  s = makeSpaceship();
  pure block {
    x = s.engine;
    y = x.fuel;
    y
  }
}
```

**(real, `CompilerErrorHumanizer.scala`)**

```text
Parameter `ship` should be readonly, because it's in a pure function.
```

| Question | Answer |
| --- | --- |
| Status | Prototype: lexer, parser, typing and backend support exist on main; several region tests are commented out; the 2023 benchmarks used a `regions` branch |
| Does `pure` forbid I/O? | No. The prototype's own examples call `println` and `print` inside `pure` functions (`Display` in the benchmark). `pure` means "no mutation of pre-existing memory", not referential transparency |
| What about globals and externs? | The design says every global is in a mutex, so a `pure` function cannot mutate one without opening it; externs are not addressed (**unverified**) |
| Returned values | "Vale automatically 'isolates' anything that a pure function returns", sometimes at run-time cost (making-regions-part-2) |

The author describes regions as "ignorable complexity": "If a user sees any `pure` or `'`, they can ignore them and still understand the code, because regions don't change the semantics of the program." The test interpreter does ignore them.

## 3. Errors

### Values: `Result` and `Opt`

Both are sealed interfaces in the builtins ([type-system.md §3](type-system.md#3-algebraic-data-types-interfaces-and-sealed-interfaces)). Unwrapping is explicit. **(real, `result.vale`)**

```vale
abstract func expect<OkType, ErrType>(virtual result Result<OkType, ErrType>, msg str) OkType;
func expect<OkType, ErrType>(err Err<OkType, ErrType>, msg str) OkType { panic(msg); }
func expect<OkType, ErrType>(ok Ok<OkType, ErrType>, msg str) OkType {
  [value] = ok;
  return value;
}
```

There is no `?` operator; the roadmap lists "Bail" and "Map, FlatMap" operators as "later". A `vision/power-errors` page exists in the site source but is empty.

### Panics end the process

**(real, `Frontend/Builtins/.../panicutils.vale` and `Backend/src/function/expressions/externs.cpp`)**

```vale
func panic(msg str) __Never {
  print(msg);
  print("\n");
  return __vbi_panic();
}
```

```cpp
} else if (prototype->name->name == "__vbi_panic") {
  buildPrintToStderr(globalState, builder, "(panic)\n");
  // See MPESC for status codes
  auto exitCodeLE = makeConstIntExpr(functionState, builder, LLVMInt64TypeInContext(globalState->context), 1);
  globalState->externs->exit.call(builder, {exitCodeLE}, "");
```

`__Never` is a bottom type. No destructors or Higher-RAII destroyers run ([memory.md §9](memory.md#9-resources-that-are-not-memory)). A failed generation check is a panic of the same kind with exit code 14. The roadmap's "Continue on panic" is "later".

### The author's design for unwinding with linear types (Design only)

Regular RAII needs a zero-argument destructor because unwinding destroys everything in its path. For linear types the author proposes a separate handler: "we can add a separate `onException` function for any linear type; we don't have to conflate exception handling with destructors." Fallbacks if even that is too restrictive: let `onException` return data collected later, register a per-thread handler that introspects the type, or "add it to a global list for handling later" (higher-raii-uses-linear-types, 2024).

## 4. Resources and must-call protocols

Higher RAII turns "remember to call X" into a compile error; the essay lists eight uses, several about concurrency. A future that must be fulfilled: **(real, higher-raii-uses-linear-types)**

```vale
linear struct FutureVow<T> {
  future &Future<T>;
}
func set<T>(vow FutureVow<T>, x T) {
  vow.future.set(x);
  destruct vow;
}
```

The author's claims, as design arguments: "I suspect a lot of—maybe even all—Promises should be linear", "I suspect a lot of—maybe even most—messages should be linear", and a linear message type forces the channel's receiving end to be linear too, so a receiver cannot be dropped with unhandled messages ("Tokio channels ... drains the incoming message list and just drops them on the floor"). Valen keeps linear types; the author says Mojo added linear types after hearing this argument, to remind users to drive a coroutine to completion ([on-joining-mojo-compiler-team](https://verdagon.dev/blog/on-joining-mojo-compiler-team)).

## 5. Concurrency (Design only)

### Seamless, fearless, structured concurrency

The 2022 design: `parallel` in front of a loop runs iterations on threads, and the loop body sees everything created outside it as a read-only region, so no data race is possible and no `Sync`/`Send`-style markers are needed on existing types. **(real, seamless-fearless-structured-concurrency, "a theoretical feature")**

```vale
exported func main() {
  exponent = 3;
  results =
    parallel foreach i in range(0, 5) {
      a = pow(i, exponent);
      set a = a + 4;          // data created inside the block is mutable
      a
    };
  println(results);
}
```

"Seamless" means existing code can be parallelised without changing callers or data types, as OpenMP allows in C. Restrictions: the block only reads outside data; "All globals must be channels, mutexes, atomics, or immutable"; "no 'immutability escape hatches' such as RefCell; immutable must really mean immutable". Part 2 (mutexes, channels, splitting, atomics, isolated sub-regions, "region shifting") was promised and never published.

What shipped: **(real, `ExpressionParser.scala`)**

```scala
if (tentativeIter.trySkipWord(keywords.parallel).nonEmpty) {
  // do nothing for now
}
```

### Mutexed regions

**(real, guide Regions, marked `notest`, "These are planned features")**

```vale
exported func main() {
  mutex = Mutex(a' makeGame());     // a regioned object: refers only within itself

  roLock = mutex.rlock();           // many readers
  roGame = lock.root;
  println(roGame.ships.0.name);
  drop(roLock);

  rwLock = mutex.rwlock();          // one writer
  rwGame = lock.root;
  set rwGame.ships.0.from = rwGame.bases.0;
  drop(rwLock);
}
```

Moving an object between regions ("transmigrating") requires **seceding**: nullify weak references across the boundary, halt on non-weak ones, copy shared immutables. A compiler design note gives the cheaper mechanism: add a random number to every generation and every internal reference in the moved graph, so internal references still match and external ones stop matching (`docs/regions/Transmigration.md`).

### Virtual threads and colorless async

The compiler docs describe a "blend of async/await and goroutines": segmented stacks whose growth check runs only on recursive or virtual calls and only during concurrency, with stack sizes computed by the compiler; "Because it's colorless ... we can yield at any point during any function". Open problems are written up honestly: a task that computes for a second blocks its whole OS thread; FFI cannot yield; options include Tokio-style time budgets, spawning for CPU-heavy work, and a monitor thread that pins or suspends misbehaving tasks (`docs/concurrency/Blocking.md`, `VirtualThreads.md`). A prototype plan ends "Step 5: Write paper!" (`VirtualThreadsPrototype.md`). No implementation exists.

A `Future` sketch from the notes ties a thread to an immutable region: **(real, `docs/concurrency/ConcurrencyRegions.md`, a design scratch note)**

```vale
struct Future<imm'T, r'T, x'> {
  x pthread_thread_t;
}

func launch<imm'T, x' rw, R>(lambda &r'T)
where pure func(&T)'R Futurex'{
}
```

## 6. Perfect replayability (Prototype)

**Perfect replayability** means running a program twice and guaranteeing the second run behaves exactly like the first: record every value that enters through FFI (time, files, network, stdin, C return values), and on replay read them from the file instead of calling C. It requires no undefined behaviour and no nondeterminism in the language, which the author attributes to generational references (no reading of uninitialized memory), Fearless FFI, and removing pointer-to-integer casts. **(real, perfect-replayability-prototyped, usage)**

```text
valec build ... --enable_replaying true
./main --vale_record recording.bin
./main --vale_replay recording.bin
```

| Aspect | Status |
| --- | --- |
| Record/replay of extern calls and their struct arguments | Prototype, merged May–June 2022 (`Backend/src/determinism/determinism.cpp`); "Some things don't work yet, such as passing mutable references over the FFI boundary" |
| Adding prints or pure calls and reusing the recording ("pure resilience"); refactors that keep the FFI call order ("impure resilience") | Claimed property of the design |
| Multithreaded replay: one recording per OS thread, record the message ID of each channel receive and the version/read-count of each mutex open; `race` records which result won | Design only (`docs/PerfectReplayability.md`) |
| Whitelisting externs that should really run on replay (`println`) | `--replay_whitelist_extern module.name` flag exists |

Use reported by the author: in a 7DRL game (written in a C# subset, not Vale), random-input soak runs plus deterministic replay found five crash bugs overnight. Valen will not have this feature: "Valen won't have (and Vale did have) perfect replayability, fearless FFI", though "maybe if we're lucky we can bring back some subset".

## 7. Valen

Nothing on effects, errors or concurrency has been published for Valen beyond: group borrowing claims data-race safety as well as memory safety (README: "For memory safety and data-race safety, it uses the new group borrowing technique"), linear types are kept, a "better async story" is on the wish list, and closures are not yet borrow-checked. Since Valen calls Rust directly, Rust's `Send`/`Sync` and async ecosystem would be reachable in principle; no example does so.

## 8. Summary table

| Topic | Vale status |
| --- | --- |
| Effect rows / capabilities in types | None |
| `pure` | Prototype (memory-only meaning) |
| Errors | `Result`/`Opt` values, Implemented |
| Exceptions / unwinding | None; panic = print + `exit` |
| Must-call resources | Higher RAII, Implemented |
| Threads, tasks, async | None |
| Structured parallelism | Design only (`parallel` parsed and ignored) |
| Mutexes, channels | Design only |
| Deterministic replay | Prototype (single-threaded) |
| Capability-style FFI permissions (`--allow_ffi A:B`) | Design only |
| Cancellation | Not discussed |
| Continuations / handlers | Not discussed |

## Sources

All fetched 2026-12-20.

- verdagon.dev: [seamless-fearless-structured-concurrency](https://verdagon.dev/blog/seamless-fearless-structured-concurrency), [perfect-replayability-prototyped](https://verdagon.dev/blog/perfect-replayability-prototyped), [higher-raii-uses-linear-types](https://verdagon.dev/blog/higher-raii-uses-linear-types), [fearless-ffi](https://verdagon.dev/blog/fearless-ffi), [making-regions-part-2-generics](https://verdagon.dev/blog/making-regions-part-2-generics), [zero-cost-borrowing-regions-overview](https://verdagon.dev/blog/zero-cost-borrowing-regions-overview), [on-joining-mojo-compiler-team](https://verdagon.dev/blog/on-joining-mojo-compiler-team), [golden-spike-reviving-vale-valen](https://verdagon.dev/blog/golden-spike-reviving-vale-valen), [valen-group-borrowing](https://verdagon.dev/blog/valen-group-borrowing).
- vale.dev guide Regions, Unsafe, Externs; roadmap (site source `github.com/Verdagon/Site`).
- Vale compiler (`github.com/ValeLang/Vale`): `Frontend/ParsingPass/.../ExpressionParser.scala`, `Frontend/Builtins/.../{panicutils,result}.vale`, `Backend/src/function/expressions/externs.cpp`, `Backend/src/determinism/determinism.cpp`, `Backend/src/valeopts.cpp`, `docs/concurrency/{Blocking,VirtualThreads,VirtualThreadsPrototype,ConcurrencyRegions}.md`, `docs/PerfectReplayability.md`, `docs/regions/Transmigration.md`, test programs under `programs/pure/`.
- Valen README (`github.com/valen-lang/Valen`).
