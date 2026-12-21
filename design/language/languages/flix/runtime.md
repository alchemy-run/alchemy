# Flix: runtime and compilation

Flix compiles a whole program, from source, through about 30 phases to JVM bytecode for Java 21+. The backend monomorphizes (copies every polymorphic function per type instantiation), so primitives are never boxed; erases types to `Object` or a JVM primitive; and compiles every call to return a `Result` object, which is how it gets full tail-call elimination and algebraic effect handlers on a VM that has neither. Concurrency uses JDK virtual threads. The JVM is the only target: no native code, no JavaScript, no WebAssembly, and the FAQ says there are no plans for LLVM. There is no serialization of closures. Memory is the JVM's tracing garbage collector; see [memory](memory.md). Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled.

---

## Pipeline

The phase list in `Flix.scala` (2026-12-20). Frontend, each phase returning errors that are all reported. **(real, `main/src/ca/uwaterloo/flix/api/Flix.scala`, abridged)**

```scala
Lexer → Parser2 → Weeder2 → Desugar → Namer → Resolver → Kinder → Deriver → Typer
  → EntryPoints → Instances → PredDeps → Stratifier → PatMatch2 → Redundancy
  → Safety → Terminator → Dependencies
```

Backend, run only when code is generated. **(real, same file)**

```scala
TreeShaker1 → (Monomorpher2 | Specialization) → LambdaDrop → Optimizer → Simplifier
  → ClosureConv → LambdaLift → TreeShaker2 → EffectBinder → TailPos → Eraser
  → Reducer → CodeGen
```

| Phase | Role |
| --- | --- |
| `Lexer`, `Parser2`, `Weeder2` | Resilient lexing and parsing (0.48), so the language server works on broken files |
| `Kinder`, `Typer` | Kinds; type and effect inference with Boolean/set unification ([type-system](type-system.md#11-inference)) |
| `PredDeps`, `Stratifier` | Datalog predicate dependency graph and stratification ([datalog](datalog.md#7-stratified-negation)) |
| `Redundancy`, `Safety`, `Terminator` | Unused/shadowed/useless code; security-context and `@Unhandleable` checks; `@Terminates` and `@Tailrec` ([verification](verification.md)) |
| `TreeShaker1` | Removes everything unreachable from entry points (`main`, tests) |
| `Specialization` | Monomorphization, including effect-aware specialization for purity reflection |
| `Optimizer`, `LambdaDrop` | Inliner with occurrence analysis, copy propagation |
| `ClosureConv`, `LambdaLift` | Closures become classes with captured fields |
| `EffectBinder` | Let-binds so that "all effect operations will happen on an empty operand stack" |
| `TailPos` | Marks calls in tail position and self-tail calls |
| `Eraser` | Erases types to JVM representations, inserting casts |
| `CodeGen` | JVM classes via the JDK class-file API with "nominal class descriptors" (0.76) |

The compiler is incremental and parallel inside one JVM process (`parMapValues` over definitions); the REPL and LSP keep it warm. The OOPSLA 2020 measurements show where time went then: "51.5% of compilation time is spent on JVM bytecode generation, 12.1% on type inference, 9.0% on monomorphization". Compiler throughput is tracked at https://arewefast.flix.dev/ (not read).

## Whole-program compilation and monomorphization

Principle 8, "Whole-Program Compilation": "Flix requires all code to be available at compile-time." Its listed benefits are monomorphization, tree shaking, cross-module inlining, and "global uniqueness of type class instances". Packages are therefore distributed as source (`package.fpkg`, "essentially a zip-file of the source code", book `building-artifacts.md`) and compiled by each dependent.

Monomorphization keeps primitives unboxed in generic code: "Flix will never box primitive integers as `java.lang.Integer` objects but still permits primitives in generic collections and functions" (book `arrays.md`). It is also where effect information is consumed and discarded: purity reflection is resolved ([metaprogramming](metaprogramming.md#purity-reflection-a-compile-time-type-case-on-effects)), and "Monomorph … Erases `Read[r]` and `Write[r]` to `IO`, and region symbols to `Global`" (`docs/HEAP-EFFECT-INFERENCE.typ`). A second monomorphizer (`Monomorpher2`, behind `xnewmono`) is in progress.

## Data representation

| Flix | JVM |
| --- | --- |
| `Int32`, `Float64`, `Bool`, … | `int`, `double`, `boolean`; unboxed after monomorphization |
| `String` | `java.lang.String` |
| `Array[Int32, r]` | `int[]` ("Arrays are always unboxed") |
| Enum case | A `Tag$…` class with erased fields (`Object` for references) extending `Tagged$`; nullary cases are singletons |
| Tuple | A `Tuple$…` class per erased field shape |
| Record | A linked chain of `RecordExtend$…` objects, "one label of a record and the rest of the record" |
| Struct | A `Struct$…` class with unboxed fields |
| Closure | A class with captured variables as fields |
| Region | A `Region` object that tracks spawned threads |

The `checkcast` design note explains the cost of erasure: "Flix compiles enums, tuples, records, and structs to JVM classes with erased field types … When `GETFIELD` extracts a field, the JVM verifier sees the declared type (`Object`) … a `CHECKCAST` instruction must narrow the verifier type" (`docs/CHECKCAST-INVARIANT.md`). Records as linked chains make label access linear in the number of labels (my inference from `GenRecordExtend.scala`; not measured). The CC 2018 paper describes "tag tuple fusion" for representing `Some((1, 2))` in one object; whether today's `Tag$` classes do exactly that I did not verify.

## Tail calls

The JVM has no tail calls. Flix guarantees them anyway: "any call that is in tail position is guaranteed not to increase the stack height" (Onward! 2022, footnote to value 6). Every compiled function returns a `Result`: "one of `Value` (a finished computation), `Thunk` (a computation still to run), or `Suspension` (a computation stopped by an effect operation)" (`GenResult.scala`). A tail call returns a `Thunk` instead of calling; the caller's loop (`unwindThunk`) runs thunks until it has a `Value` or `Suspension`. Self tail calls become loops (`ApplySelfTail` in `TailPos.scala`).

Mutual recursion works. **(real, book `tail-recursion.md`)**

```flix
def isOdd(n: Int32): Bool =
    if (n == 0) false else isEvn(n - 1)

def isEvn(n: Int32): Bool =
    if (n == 0) true else isOdd(n - 1)

def main(): Unit \ IO =
    isOdd(12345) |> println
```

Non-tail recursion still uses the JVM stack and can overflow. **(real, book `tail-recursion.md`)**

```
java : Exception in thread "main" java.lang.StackOverflowError
	at Cont%Int32.unwind(Cont%Int32)
	at Def%factorial.invoke(Unknown Source)
	at Cont%Int32.unwind(Cont%Int32)
```

(The trace in the book predates the `Result`/`Thunk` class names.) `DIDYOUKNOW.md` says "Flix -- being on the JVM -- emulates tail calls until Project Loom arrives"; Loom's virtual threads have arrived (Flix uses them) but the JVM still has no tail calls.

The cost, measured in 2018 for an earlier design ("contextual IFOs", reusable function objects per call context): "the switch to contextual IFOs typically impose a slowdown of between 1.2x and 2.0x" against plain method calls, and on four Benchmarks Game programs Flix was 1.0x–2.5x slower than functional Scala (CC 2018 §5, Table 3). Those numbers are for a superseded implementation and are the only published ones I found.

## Effect handlers on the JVM

A function that may perform a control effect (calls something with a non-primitive effect, or performs an operation) is compiled to a class whose locals and arguments are fields, plus an integer `pc`. **(real, `GenFunAndClosureClasses.scala`, doc comment, abridged)**

```java
public final class Def$example extends Fn2$Obj$Int$Obj implements Frame {
  // locals variables
  public int l0;
  public String l2;
  // function arguments
  public Object arg0;
  public int arg1

  public final Result invoke() { return this.applyFrame(null); }

  public final Result applyFrame(Value resumptionArg) {
    // fields are put into the local frame according to symbol data
    ...
    // body code ...
  }

  public final Def$example copy { ... }
}
```

When a callee returns a `Suspension`, the caller saves its locals into a **copy** of its frame object, sets `pc` to the resume point, pushes the frame onto the suspension's frame list, and returns the suspension upward (`GenResult.handleSuspension`: "Add our new frame … Return the suspension up the stack"). A handler's `InstallHandler` method catches a suspension for its effect and applies the handler clause; otherwise it adds itself to the resumption and passes it on (`GenHandler.scala`). Resuming calls `applyFrame` on each saved frame, which jumps to its `pc`. Because frames are copied when captured, the same resumption can be invoked several times (multi-shot). `EffectBinder` exists so that "all effect operations will happen on an empty operand stack", which makes this save/restore possible.

The design is a variant of capture by unwinding (sometimes called generalized stack inspection): no runtime support beyond ordinary objects, a cost on every effectful call (a `Result` allocation and a type test), and a larger cost (frame copies) only when an operation is actually performed. "Control-pure" code uses a cheaper path that "crashes on suspensions" (`unwindSuspensionFreeThunkToType`). I found no published benchmark of Flix handler performance. The project list says the common cases are not yet specialized: "some never resume at all (abortive handlers), while others resume exactly once in tail position (tail-resumptive handlers). These special cases can be compiled far more efficiently than the general case" (`docs/PROJECTS.md`, "Abortive and Tail-Resumptive Handlers", open).

## Concurrency runtime

`spawn` creates a JDK virtual thread (`Thread.ofVirtual().unstarted(...)` in `GenRegion.scala`); 0.42-era notes say "Flix now uses `VirtualThread`s by default". The enclosing region joins its threads when its scope exits and rethrows a child's exception. Channels are implemented in Flix over `ReentrantLock`, `Condition` and `CyclicBarrier` from `java.util.concurrent` (`Channel.flix`). `par … yield` evaluates pure expressions in parallel; the Datalog solver and `@ParallelWhenPure` collections use the JDK's thread pools.

## Evaluation strategy

Strict (call-by-value). `lazy e` and `force e` keywords exist (`Lexer.scala`), and the purity-reflection paper proposed lazy collections (`DelayList`, `DelayMap`) that are lazy only for pure functions; the 2026 library has `@LazyWhenPure` annotations in some places but I found no `DelayList`.

## Interop

Flix calls Java directly: `import java.io.File`, `new File("foo.txt")`, `f.getName()`, static methods and fields, anonymous subclasses with `new Runnable { … }` and `super(...)`, `try … catch` for Java exceptions. "Any interaction with Java code always has the `IO` effect"; reading a `final` static field is pure. Primitive types map one-to-one (`Int32` ↔ `int`); boxing is explicit (`Int32.valueOf`). The `flix/jvm` package converts collections (`toJava`, `fromJava`, linear-time copies) and handles `null` (`Null.toOption`). Maven dependencies are declared in `flix.toml`. Java code cannot easily call Flix (no documented API for it).

## Targets

| Target | Status |
| --- | --- |
| JVM bytecode (Java 21+) | The only target; class files, JAR, fat JAR |
| GraalVM native image | Of the **compiler** only (0.76, experimental): faster startup and type checking, but `run`, `test` and `repl` "do not work" because they load compiled code into the JVM (`docs/GRAAL.md`) |
| Native code / LLVM | "No and we don't have any plans to target LLVM" (FAQ) |
| WebAssembly | "Not yet. It is something we are open to. We are waiting for the WASM ecosystem to mature." (FAQ) |
| JavaScript | None |

Whether a Flix program compiled to a fat JAR can itself be turned into a native image with GraalVM is not documented; nothing prevents trying, but I found no evidence that it works.

## Serialization of values and closures

None in the language or library. Values are JVM objects of generated classes; closures are generated classes without `Serializable` (no occurrence of `Serializable` in the JVM backend). `Util.Json` provides JSON encoding through traits. Shipping code to another process would mean shipping the JAR and invoking a named function; there is no closure-by-hash mechanism like Unison's. The language property that would make it safer is already there: spawned code may not carry unhandled algebraic effects ([effects](effects.md#restrictions)).

## Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| "performance of Flix programs is comparable to that of Java and Scala programs … sometimes, Flix programs run faster" | FAQ | A claim, no benchmark cited |
| Full tail calls cost 1.2x–2.0x vs method calls; Benchmarks Game 1.0x–2.5x slower than Scala | CC 2018 | Measured, but on a superseded backend |
| Effect inference: 1.4x type-inference time, ~1.1x end-to-end compile | OOPSLA 2020 | Measured on a 10k-line stdlib in 2020; inference was rewritten since (0.57, 0.80) |
| Effect-aware monomorphization: 0–5% code size, no compile-time change on real programs | ECOOP 2023 | Measured |
| Datalog: 2x–3x overhead moving data in and out; 8x–13x slower than Soufflé's interpreter | OOPSLA 2025 | Measured |
| Effect handler cost | None published | Unknown |

## Memory

The JVM's garbage collector frees everything; regions do not free memory and are erased before code generation. Arrays and struct fields are unboxed; records and tuples are objects. Full treatment: [memory](memory.md).

## Options

| Option | Gain | Cost |
| --- | --- | --- |
| Every call returns `Value | Thunk | Suspension` | Tail calls and multi-shot handlers on any VM without native support | Allocation and a type test on effectful calls; a JS target would pay the same |
| Copy-on-capture frames with a `pc` | Multi-shot resumption without stack copying | Every effectful function becomes a class with fields; harder debugging |
| Whole-program monomorphization | Unboxed generics; effect-directed specialization | No separate compilation; code size |
| Source-only packages | Security contexts can be checked on the dependency's code | Every build recompiles dependencies |
| Hosting on a mature VM | GC, JIT, threads, ecosystem for free | The memory model and target set are the VM's |

## Sources

- Compiler source, `https://github.com/flix/flix` commit `872d75c`: `main/src/ca/uwaterloo/flix/api/Flix.scala` (phase order), `language/phase/EffectBinder.scala`, `TailPos.scala`, `optimizer/*.scala`, `monomorph/Specialization.scala`, `jvm/GenFunAndClosureClasses.scala`, `jvm/classes/GenResult.scala`, `GenThunk.scala`, `GenSuspension.scala`, `GenHandler.scala`, `GenResumption*.scala`, `GenRegion.scala`, `GenRecordExtend.scala`; `main/src/library/Channel.flix`
- `docs/CHECKCAST-INVARIANT.md`, `docs/GRAAL.md`, `docs/HEAP-EFFECT-INFERENCE.typ`, `docs/DIDYOUKNOW.md`, `docs/CHANGELOG.md`
- Book: `tail-recursion.md`, `interoperability.md` and its sub-chapters, `arrays.md`, `structs.md`, `concurrency.md`, `parallelism.md`, `building-artifacts.md`, `getting-started.md`
- FAQ source (LLVM, Wasm, performance): https://github.com/flix/flix.dev/blob/master/src/pages/faq.astro
- Madsen, Zarifi, Lhoták, "Tail Call Elimination and Data Representation for Functional Languages on the Java Virtual Machine", CC 2018: https://cs.au.dk/~magnusm/papers/cc18/paper.pdf (§3–5 read)
- Madsen & van de Pol, OOPSLA 2020 §5 (compile-time breakdown and slowdowns)
- Madsen & van de Pol, ECOOP 2023 §7 (effect-aware monomorphization cost)
- Madsen & Lhoták, OOPSLA 2025 §5 (Datalog solver performance)
- Madsen, Onward! 2022 (principle 8, value 6)
