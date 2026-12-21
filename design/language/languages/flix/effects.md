# Flix: effects

Flix gives every expression a type and an **effect**, and the effect is a formula over a set of effect names: `{}` (pure), `IO`, `{ Clock, Http }`, `ef1 + ef2`, `ef - Block`, `~ef`. Inference is complete: within a function nothing needs annotating, and two effect types are equal when their formulas are equivalent as sets. Three kinds of effects share this language: **primitive** effects (`IO`, `NonDet`, `Chan`) that cannot be handled, **algebraic** effects declared with `eff` and handled with `run … with handler`, and **heap** effects `Read[r]`/`Write[r]` that vanish when a region's scope ends. Around this core sit polymorphic effects (`Emit[t]`), default handlers, associated effects on traits, purity reflection, a standard library of effects with stackable "middleware" handlers, and package security contexts that make effect signatures a supply-chain boundary. There are no finalizers, no cancellation model and no `finally`. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the cited source, **(sketch)** when written for this page and not compiled. Comparisons: [Koka effects](../koka/effects.md) (row-polymorphic effects), [Effekt](../effekt/effects.md) (effects as capabilities; page may be in progress), [typescript-effect](../typescript-effect/effects.md) (what Alchemy uses today).

---

## 1. Effects in one example

A function's signature names exactly the effects its body may perform; handling one removes it from the set. **(real, book `effects-and-handlers.md`)**

```flix
eff DivByZero {
    def divByZero(): Void
}

def divide(x: Int32, y: Int32): Int32 \ DivByZero =
    if (y == 0) {
        DivByZero.divByZero()
    } else {
        x / y
    }

def main(): Unit \ IO =
    run {
        println(divide(3, 2));
        println(divide(3, 0))
    } with handler DivByZero {
        def divByZero(_resume) = println("Oops: Division by Zero!")
    }
```

`Void` (an uninhabited type: no value has it) as the operation's result means the handler cannot resume, so `DivByZero` behaves as an exception. `main` has `IO` (from `println`) but not `DivByZero`.

## 2. Effects are set formulas

The book: "In Flix, the language of effects is based on set formulas". **(real, book `effect-polymorphism.md`)**

```
- The complement of ef is written ~ef.
- The union of ef1 and ef2 is written ef1 + ef2.
- The intersection of ef1 and ef2 is written ef1 & ef2.
- The difference of ef1 and ef2 is written ef1 - ef2.
```

Union is what composition produces. **(real, book `effect-polymorphism.md`)**

```flix
def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2) = x -> g(f(x))
```

Types are compared **modulo Boolean equivalence**: `ef1 + ef2` and `ef2 + ef1` are the same type, and a function can have several syntactically different principal (most general) types. Inference extends Algorithm W (the standard Hindley–Milner inference algorithm) with **Boolean unification**, which finds a most general substitution making two formulas equivalent, using Boole's successive variable elimination. The 2020 paper started with a two-point algebra (pure = true, impure = false); the ICFP 2023 paper generalized it to sets of effects. **(real, OOPSLA 2020 §2.2, in the old `&` syntax)**

```flix
def mapCompose(f: a -> b & e1, g: b -> c & (not e1 or e2), l: List[a]):
    List[c] & (e1 and e2) = ...
```

The paper's reading: "at most one of `f` and `g` can be impure". The cost is complexity: Boolean unification is NP-hard. The 2020 evaluation measured an average 1.4x slowdown of type inference and about 1.1x end-to-end on the standard library and five applications, and found simplification essential: without it "the compiler runs out of memory when trying to compile almost any program" (§5.5). The ICFP 2023 implementation notes that "the top element (i.e. the effect universe) should be represented symbolically" (§4.4).

Set formulas avoid what the purity-reflection paper calls the **poisoning problem** of row-based systems, where one effectful sub-expression forces its effect onto siblings that share a type variable. **(real, ECOOP 2023 purity paper §3.5)**

```flix
airplanes |>
List.map(plane -> plane.pilot) |>
List.map(pilot -> pilot.name) |>
List.foreach(println)
```

"Here a row polymorphic system infers that sub-expression `List.foreach(println)` has the Print effect. This in turn pollutes every sub-expression … However, the Boolean effect system can infer that each of the `List.map` operations is given pure arguments." Whether a given row system actually poisons this pipeline depends on how it generalizes; Koka, for example, instantiates `map`'s effect variable per call. Treat the paper's claim as about naive row unification.

## 3. Three kinds of effects

**(real, book `effect-system.md`)** "Flix has three types of effects: primitive effects, algebraic effects, heap effects."

| Kind | Examples | Handled? | Disappears when |
| --- | --- | --- | --- |
| Primitive | `IO`, `NonDet`, `Chan` | No (`@Unhandleable`) | Never ("viral": "once you have tainted yourself with impurity, you remain tainted") |
| Algebraic | `eff Ask`, `Clock`, `Http`, `FileRead` | Yes, by `run … with handler` | A handler for it encloses the call |
| Heap | `Read[r]`, `Write[r]` | No (`@Unhandleable`) | The `region` scope that created `r` ends |

All three are declared in the Prelude as operation-less effects. **(real, `main/src/library/Prelude.flix`, abridged)**

```flix
@Unhandleable
pub eff Read[r: Region]

@Unhandleable
pub eff Write[r: Region]

/// Effect for operations on channels in the global region.
@Unhandleable
pub eff Chan

/// Effect for actions not described by any other effect.
@Unhandleable
pub eff IO

/// Effect for non-deterministic actions.
@Unhandleable
pub eff NonDet
```

The compiler's primitive set is exactly `Chan, IO, NonDet` (`Symbol.PrimitiveEffs`). Every Java call has `IO`: "Any interaction with Java code always has the `IO` effect" (book `creating-objects.md`).

## 4. Effect polymorphism, exclusion and sub-effecting

### Effect polymorphism

An **effect-polymorphic** function has an effect variable that its callers instantiate. The book distinguishes this from a **polymorphic effect**, an effect with a type parameter (§6). **(real, book `effect-polymorphism.md`)**

```flix
def map(f: a -> b \ ef, l: List[a]): List[b] \ ef = ...

List.map(x -> x + 1, l)               // has the {} effect (i.e., is pure)
List.map(x -> {println(x); x + 1}, l) // has the IO effect
```

A library can still demand purity when it needs freedom of evaluation order. **(real, book `effect-polymorphism.md`)**

```flix
def exists(f: a -> Bool \ {}, s: Set[a]): Bool = ...
```

### Effect exclusion

**Effect exclusion** lets a parameter have any effect except a named one. **(real, book `effect-polymorphism.md`)**

```flix
def onClick(listener: KeyEvent -> Unit \ (ef - Block), ...): ...

def recoverWith(f: Unit -> a \ Throw, h: ErrMsg -> a \ (ef - Throw)): a = ...
```

The ICFP 2023 paper found 59 fragments in open-source code (Go, C, Scala, Java, …) whose documentation says a callback "must not" do something (commit a transaction, modify the event base, call the connection manager, close the stream), and recast each as an exclusion. Its examples go beyond `ef - X`. **(real, ICFP 2023 §4.5)**

```flix
// upper bound: f may write stdout and/or stderr, nothing else
def hof(f: a -> Unit \ {(StdOut + StdErr) - ef})

// disjointness: f and g share no effect, so they may run in parallel
def par(x: a, f: a -> b \ ef1, g: a -> b \ {ef2 - ef1})
```

The paper's calculus had a term-level `e without F` construct. The 2026 lexer has no `without` keyword (`main/src/.../Lexer.scala`): exclusion survives in types (`ef - F`), not as an expression form.

### Sub-effecting

**Sub-effecting** lets a less effectful value stand where a more effectful one is expected. The 2020 design deliberately had none ("a pure function cannot be passed where an impure is expected"). Since 0.80 (November 2026), Flix has **abstraction-site sub-effecting**: a lambda or local `def` may be given a larger effect than its body has, but a top-level function may not. **(real, book `effect-polymorphism.md`)**

```flix
def handle(f: Unit -> a \ Throw): a = ...

handle(x -> Throw.raise(x))    // OK, has the `Throw` effect.
handle(x -> x)                 // OK, because of sub-effecting.
handle(x -> println(x))        // Not OK, handle does not permit `IO`.
```

Top-level functions get a real error. **(real, book `effect-polymorphism.md`)**

```
-- Type Error [E6217] -------------------------------------------- src/Main.flix

1 | def foo(): Bool \ IO = true
                      ^^
                      Unused effect: 'IO'

Explanation: To fix this, either remove 'IO' from the signature
or use the effect in the function body
```

The workaround for a fixed signature is `checked_ecast`, a compile-time-checked effect upcast (`def f(): Int32 \ IO = checked_ecast(42)`, book `checked-casts.md`). The OOPSLA 2025 paper ("Qualified Types with Boolean Algebras") formalizes the system as System F<:BE in Rocq and reports that abstraction-site sub-effecting eliminated "all 47 effect upcasts" in the standard library; putting the sub-effecting rule everywhere "would increase the number of variables by orders of magnitude, which then exponentially impacts the performance of unification" (§4).

## 5. Declaring effects and handling them

### Effects and operations

An `eff` declares operations; a call `Ask.ask()` performs one. Older code wrote `do Ask.ask()`; the `do` keyword is gone (book `for-llms.md`). **(real, book `effects-and-handlers.md`)**

```flix
eff Ask {
    def ask(): String
}

eff Say {
    def say(s: String): Unit
}

def greeting(): Unit \ { Ask, Say } =
    let name = Ask.ask();
    Say.say("Hello Mr. ${name}")

def main(): Unit \ IO =
    run {
        greeting()
    } with handler Ask {
        def ask(_, resume) = resume("Bond, James Bond")
    } with handler Say {
        def say(s, resume) = { println(s); resume() }
    }
```

Each handler clause receives the operation's arguments plus `resume`, the captured continuation.

### Semantics: dynamic, deep, multi-shot

The book's one-line semantics: "Flix effect handlers use dynamic scope, deep handlers, and support multiple resumptions." **Dynamic scope** means an operation goes to the nearest enclosing handler at run time (as in Koka, unlike Effekt's lexical capability passing). A **deep** handler stays installed for the rest of the computation after a resume. **Multiple resumptions** means `resume` may be called several times. **(real, book `effects-and-handlers.md`)**

```flix
def handleAmb(f: a -> b \ ef): a -> List[b] \ ef - Amb =
    x -> run {
        f(x) :: Nil
    } with handler Amb {
        def flip(_, resume) = resume(true) ::: resume(false)
    }

def handleExc(f: a -> b \ ef): a -> Option[b] \ ef - Exc =
    x -> run {
        Some(f(x))
    } with handler Exc {
        def raise(_, _) = None
    }

def main(): Unit \ IO = {
    // Prints: Some(heads) :: Some(tails) :: None :: Nil
    handleAmb(handleExc(drunkFlip))() |> println;

    // Prints: None
    handleExc(handleAmb(drunkFlip))() |> println
}
```

The handler-function types use difference: `handleAmb` returns a function whose effect is `ef - Amb`. That is how handling is typed, with the same algebra as exclusion.

There are no operation kinds (Koka's `fun`/`val`/`ctl`), no linearity check on `resume`, no masking, no named or scoped handler instances, and no `finally`/`initially` clauses: every operation is a general control operation, and any resumption may be used any number of times.

### Restrictions

A handler must run in the same thread as the effect: "Flix does not permit unhandled effects in new object expressions nor in spawn expressions." **(real, book `effects-and-handlers.md`)**

```
-- Type Error [E6469] -------------------------------------------- src/Main.flix

>> Unable to unify the effect formulas: 'Ask' and '{}'.

7 |         spawn Ask.ask() @ rc
                  ^^^^^^^^^
                  mismatched effect formulas.

Type One: Ask
Type Two: {}
```

So a spawned thread may only have primitive effects plus `Read[Global]`/`Write[Global]` (§13); every algebraic effect must be handled inside the thread.

### Handlers as values

0.56 (January 2025) "Added support for first-class handlers" (`CHANGELOG.md`). In today's library a handler is an ordinary function of shape `(Unit -> a \ ef) -> a \ (ef - E) + …`, and `run { … } with f` applies it, as the library middlewares in §8 do. **(real, book `default-handlers.md`)**

```flix
@DefaultHandler
pub def runWithIO(f: Unit -> a \ ef): a \ (ef - Clock) + IO = ...
```

## 6. Polymorphic effects and default handlers

### Polymorphic effects (experimental, 0.77)

An effect can take type parameters. **(real, book `polymorphic-effects.md`)**

```flix
eff Emit[t] {
    def emit(x: t): Unit
}

def collect(f: Unit -> Unit \ ef): List[t] \ ef - Emit[t] =
    run {
        f();
        Nil
    } with handler Emit {
        def emit(x, resume) = x :: resume()
    }
```

There is a strong restriction: "within a function, a polymorphic effect must be used with the same type arguments everywhere", including in effects handled inside the function. **(real, book `polymorphic-effects.md`)**

```
-- Type Error [E6795] -------------------------------------------- src/Main.flix

>> Mismatched type arguments for effect 'Emit': 'Int32' and 'String'.

5 | def f(): Unit \ { Emit[Int32], Emit[String] } =
                                   ^^^^^^^^^^^^
                                   mismatched effect type argument.
```

The reason is in the heap-effect design note: set unification treats `F[t]` as one element, so "within a def all applications of `F` must agree … `F[t1]` and `F[t2]` are made equal by the type equation `t1 ~ t2`" (`docs/HEAP-EFFECT-INFERENCE.typ`). Only `Read[r]`/`Write[r]` are exempt, because `Read[r1]` and `Read[r2]` must coexist.

### Default handlers

An effect may declare one `@DefaultHandler` that turns it into `IO`; `main` and `@Test` functions may then use the effect unhandled, and the compiler inserts the handler. **(real, book `default-handlers.md`)**

```flix
def main(): Unit \ { Clock, Env, Logger } =
    let ts = Clock.currentTime(TimeUnit.Milliseconds);
    let os = Env.getOsName();
    Logger.info("UNIX Timestamp:   ${ts}");
    Logger.info("Operating System: ${os}")
```

"which the Flix compiler translates to" `run { … } with Clock.runWithIO with Env.runWithIO with Logger.runWithIO`. A default handler must have the shape `def runWithIO(f: Unit -> a \ ef): a \ (ef - E) + IO` and may not have trait constraints. This is the closest Flix analogue of effect-ts's default services: the program's type lists what it needs, and the entry point supplies production implementations unless the caller supplies others.

## 7. Associated effects

An **associated effect** is an effect member of a trait (type class) that each instance chooses, so one abstraction covers pure and effectful implementations (Lutze & Madsen, PLDI 2024). **(real, book `associated-effects.md`)**

```flix
trait Dividable[t] {
    type Aef: Eff
    pub def div(x: t, y: t): t \ Dividable.Aef[t]
}

instance Dividable[Float32] {
    type Aef = {} // No exception, div-by-zero yields NaN.
    pub def div(x: Float32, y: Float32): Float32 = x / y
}

instance Dividable[Int32] {
    type Aef = { DivByZero }
    pub def div(x: Int32, y: Int32): Int32 \ DivByZero =
        if (y == 0) DivByZero.raise() else x / y
}
```

Without it, the instance is rejected. **(real, book `associated-effects.md`)**

```
-- Instance Error [E2518] ---------------------------------------- src/Main.flix

>> Mismatched signature 'div' in instance declaration for trait 'Dividable'.

Expected: Int32 -> (Int32 -> Int32) with Dividable[Int32]
Actual:   Int32 -> (Int32 -> Int32 \ DivByZero) with Dividable[Int32]
```

The standard library uses this for collections over mutable memory: `ForEach.Aef` defaults to `{}` and is `Read[r]` for `MutList[a, r]` (book `associated-effects.md`), and `Formattable.Aef[a]` makes logging a mutable collection carry `Read[r]` (book `logger.md`). The PLDI paper's abstract (seen via search results; the PDF could not be downloaded) reports refactoring 11 type classes and enabling 28 new instances.

## 8. Library effects and middleware handlers

Since 0.70 (March 2026) the standard library exposes I/O as algebraic effects with default handlers. **(real, book `library-effects.md`, abridged)**

| Effect | Description |
| --- | --- |
| `Assert` | Runtime assertions with configurable handlers |
| `Logger` | Structured logging at five severity levels |
| `Math.Random` | Pseudorandom numbers, optional seeded determinism |
| `Fs.FileSystem`, `FileRead`, `FileWrite`, `FileStat` | File I/O and middleware (chroot, atomic writes, in-memory FS) |
| `Net.Http`, `Net.Https` | HTTP with middleware (retries, rate limiting, circuit breakers) |
| `Sys.Console`, `Sys.Env`, `Sys.Exit`, `Sys.Process` | Terminal, environment, exit, OS processes |
| `Time.Clock`, `Time.Sleep` | Wall-clock time; sleeping with middleware |

### Middleware: handlers that re-raise

A **middleware** handler intercepts operations of an effect, does something, and performs the same effect again for the next outer handler. Stacking `with` clauses composes them. **(real, book `http-and-https.md`)**

```flix
def main(): Unit \ { Clock, Http, Logger, IO } =
    run {
        let urls = List#{"/api/users", "/api/posts"};
        foreach (url <- urls) {
            match Http.get(url) {
                case Ok(resp) => println("${url} -> ${HttpResponse.status(resp)}")
                case Err(err) => println("${url} -> ${err}")
            }
        }
    } with Http.withBaseUrl("https://flix.dev")
      with Http.withDefaultHeaders(defaultHeaders)
      with Http.withRetry(Retry.linear(maxRetries = 2, delay = milliseconds(100)))
      with Http.withCircuitBreaker(failureThreshold = 3, cooldown = seconds(5))
      with Http.withSlidingWindow(maxRequests = 2, window = seconds(1))
      with Http.withLogging
```

Each middleware's type records what it adds: `withCircuitBreaker` brings in `Clock`, `withLogging` brings in `Logger`. The book warns that order is semantic and untyped: "If we moved `withLogging` before `withRetry`, it would only see the original requests, not the retries."

File-system middleware includes capability narrowing. **(real, book `filesystem.md`)**

```flix
def main(): Unit \ { FileSystem, IO } =
    run {
        match FileSystem.read("/tmp/safe/data.txt") {
            case Ok(content) => println(content)
            case Err(err)    => println("Error: ${err}")
        }
    } with FileSystem.withAllowList(Nel.singleton("/tmp/safe"))
```

The full menu: `withLogging`, `withBaseDir`, `withChroot`, `withAllowList`, `withDenyList`, `withAllowGlob`, `withDenyGlob`, `withFollowLinks`, `withTransferLimit`, `withChecksum`, `withDryRun`, `withReadOnly`, `withAtomicWrite`, `withBackup`, `withConflictCheck`, `withMkParentDirs`, `withSizeRotation`, `withMemoryOverlay`, `withInMemoryFS`. `withInMemoryFS` fully handles `FileSystem` (it disappears from the type) and adds `Clock`; `Random.runWithSeed` removes `Random` "without introducing `IO`".

Two limits are visible. A middleware like `withChroot` narrows paths at run time (a denied path returns `Err(PermissionDenied)`); the type still says `FileSystem`, so the restriction is not in the signature. And these handlers are functions over a thunk, not values with a lifetime: there is no acquire/release, no sharing of one constructed service across several `run` blocks, and no dependency graph between them. Compared with effect-ts, they cover `Layer.succeed`-style service provision and wrapping, not `Layer.scoped` construction.

### An effect hierarchy for least privilege

File-system effects form a tree; leaf effects can be "run into" their parents, so a function can ask for exactly one operation. **(real, book `filesystem.md`)**

```text
FileSystem                          (29 ops — unified root)
├── FileStat                        (11 ops)
│   ├── FileTest                    (4 ops: exists, isDirectory, isRegularFile, isSymbolicLink)
│   ├── FilePermission              (3 ops: isReadable, isWritable, isExecutable)
│   ├── FileTime                    (3 ops: accessTime, creationTime, modificationTime)
│   └── FileSize                    (1 op: size)
├── FileRead                        (3 ops: read, readLines, readBytes)
├── DirList                         (1 op: list)
├── Glob                            (1 op: glob)
└── FileWrite                       (13 ops: write, append, delete, copy, move, mkdir, etc.)
```

```flix
def main(): Unit \ { FileRead, FileTest, IO } =
    run {
        safeRead("example.txt")
    } with FileExists.runWithFileTest
      with ReadFile.runWithFileRead

def safeRead(file: String): Unit \ { FileExists, ReadFile, IO } = ...
```

There is no subtyping between `FileExists` and `FileTest`; the relationship is a handler, written by hand. That is the same structure an IAM-from-effects design needs (`s3:GetObject` under `s3:*`), with the mapping explicit in code.

## 9. Regions and heap effects

A **region** is a lexical scope that owns mutable memory: arrays, references (`Ref`), structs and the mutable collections. **(real, book `regions.md`)**

```flix
def sort(l: List[a]): List[a] with Order[a] =
    region rc {
        let arr = List.toArray(rc, l);
        Array.sort(arr);
        Array.toList(arr)
    }
```

`sort` is pure: reading region `rc` has effect `Read[rc]` and writing or allocating has `Write[rc]`, and "When the scope of a region ends, its `Read` and `Write` effects are gone". Escaping values are type errors. **(real, book `regions.md`)**

```
-- Type Error [E6794] -------------------------------------------- src/Main.flix

>> Unable to unify the types: 'r' and 'rc'.

2 |     region rc {
3 |         Array#{1, 2, 3} @ rc
4 |     }

mismatched types.

Type One: Array[Int32, r]
Type Two: Array[Int32, rc]
```

Region handles are values (`rc: Region[r]`), so functions can allocate into a caller's region and say so. **(real, book `regions.md`)**

```flix
def toMutDeque(rc: Region[r], l: List[a]): MutDeque[a, r] \ { Read[r], Write[r] } =
    let d = MutDeque.empty(rc);
    foreach (x <- l) {
        MutDeque.pushBack(x, d)
    };
    d
```

### The 0.82 split into `Read[r]` and `Write[r]`

Before 0.82 the region variable itself was the effect (`\ r`). Now the region has its own kind `Region` and the effects are `Read: Region -> Eff` and `Write: Region -> Eff`. **(real, book `for-llms.md`)**

```flix
def mk(rc: Region[r]): Ref[Int32, r] \ Write[r] = Ref.fresh(rc, 0)
def get(c: Ref[Int32, r]): Int32 \ Read[r] = Ref.get(c)
def inc(c: Ref[Int32, r]): Unit \ { Read[r], Write[r] } = Ref.put(Ref.get(c) + 1, c)
def show(c: Ref[Int32, r]): Unit \ { Read[r], IO } = println(Ref.get(c))
```

"A signature must name exactly the heap effects of the function: the compiler rejects both a missing and an unused `Read[r]` or `Write[r]`." The design note `docs/HEAP-EFFECT-INFERENCE.typ` explains inference in two **strata** (layers solved in a fixed order): types and regions by syntactic unification, then effects by set unification, which "never binds a region". The reason is that `Read[x] + ef ~ Read[r1] + Read[r2]` has two incomparable solutions (`x ↦ r1` or `x ↦ r2`), so effects must not decide regions. A region that no type fixes is an error, `UnpinnedRegion`: "Unable to determine the region of the effect 'Read[rc0]'". The note also states what happens after type checking: the monomorphizer "Erases `Read[r]` and `Write[r]` to `IO`, and region symbols to `Global`." Regions exist only for type checking.

The global region `Global` "is not `IO`: reading or writing global data, such as a `Ref[Int32, Global]` or a Java array, has the effects `Read[Global]` and `Write[Global]`" (book `for-llms.md`). The standard library allocates channel internals with `Ref.fresh(Global, 0)` (`Channel.flix`).

How this compares: Haskell's `runST` gives the same "local mutation, pure result" guarantee with a rank-2 type; Koka's `st<h>` heaps and `run` are the closest relative (see [Koka effects](../koka/effects.md)). Flix's addition is that region effects live in the same set algebra as every other effect, so a function can be polymorphic in them and exclusion can mention them.

## 10. Purity reflection

**Purity reflection** lets a higher-order function inspect whether its function argument is pure and choose a different evaluation strategy (Madsen & van de Pol, ECOOP 2023, Distinguished Paper). **(real, book `purity-reflection.md`)**

```flix
@ParallelWhenPure
pub def count(f: a -> Bool \ ef, s: Set[a]): Int32 \ ef =
    match purityOf(f) {
        case Purity.Pure(g) =>
            if (useParallelEvaluation(s))
                let h = (k, _) -> g(k);
                let Set(t) = s;
                RedBlackTree.parCount(h, t)
            else
                foldLeft((b, k) -> if (f(k)) b + 1 else b, 0, s)
        case Purity.Impure(g) => foldLeft((b, k) -> if (g(k)) b + 1 else b, 0, s)
    }
```

`purityOf` is ordinary library code over a compiler intrinsic. **(real, `main/src/library/Prelude.flix`)**

```flix
pub def purityOf(f: a -> b \ ef): Purity[a, b, ef] =
    match Reflect.reflectEff((ProxyEff.Proxy: ProxyEff[ef])) {
        case Reflect.Purity.Pure   => Purity.Pure(unchecked_cast(f as a -> b \ {}))
        case Reflect.Purity.Impure => Purity.Impure(f)
    }
```

The intrinsic is decided during monomorphization: `Specialization.scala` replaces `ReflectEff` with the constant `Pure` when the instantiated effect is `TypeConstructor.Pure`, otherwise `Impure`. So the `match` is resolved per specialization and the unused branch can be removed. The paper calls this **effect-aware monomorphization** and measured code-size growth of 0% to 5% on real programs (16% on its stress case) with no compile-time increase (§7.1). The paper's design choice is coarse on purpose: "our system makes the simple and sound assumption that effects should never be omitted nor re-ordered", because finer effects (`Read(p1)` vs `Write(p2)`) need alias information to reorder safely (§3.6). Flix now has `Read[r]`/`Write[r]`, but `reflectEff` still answers only pure or impure.

Annotations `@ParallelWhenPure` and `@LazyWhenPure` document the behavior in API docs; `Set`, `Map` and others use it ("operations are marked with `@ParallelWhenPure` in the API docs", book `sets-and-maps.md`).

## 11. Effects as a security boundary for dependencies

The book's motivation: "if a function is pure, it cannot have any side-effects … programs become more resistant to supply chain attacks" (book `effect-system.md`). Since 0.66 each dependency is compiled in a **security context**. **(real, book `trusting-dependencies.md`)**

| Security Context  | Java Interop | Unchecked Casts | The `IO` Effect |
|-------------------|--------------|-----------------|-----------------|
| `paranoid`        | Forbidden    | Forbidden       | Forbidden       |
| `plain` (default) | Forbidden    | Forbidden       | Allowed         |
| `unrestricted`    | Allowed      | Allowed         | Allowed         |

"a package that cannot reach Java, and cannot cast its way around the type system, can only do what its types and effects say it does … a `paranoid` package that returns a pure value cannot touch the file system, open a socket, or read the clock, however it is written inside." Contexts are transitive and the most restrictive request wins. The recommended library shape is two packages. **(real, book `trusting-dependencies.md`)**

| Package                  | Description                           | Security Context |
|--------------------------|---------------------------------------|------------------|
| `webserver-lib`          | Core functionality using effects      | `plain`          |
| `webserver-lib-handlers` | Handlers that perform Java interop/IO | `unrestricted`   |

Effect locking (experimental) records a SHA-256 hash of each dependency function's type-and-effect signature in `effects.lock`; `eff-check` fails the build when one changes. The full output is quoted on [tooling](tooling.md#packages-security-contexts-and-effect-locks). An OOPSLA 2026 paper, "Fighting Supply Chain Attacks with Effect Systems" (Madsen, Larsen, Villumsen, Askarov), describes this design; per the SPLASH listing summarized by search, it evaluates against the "Backstabbers Knife Collection" corpus and reports 48 of 51 attacks as preventable. I could not download the paper, so the number is unverified here, and the tier names in that summary ("secure, trusted, unsafe") differ from the book's (`paranoid`, `plain`, `unrestricted`).

This is the closest existing design to "IAM policies inferred from types": the effect set is the permission set, the security context decides whether the type can be trusted, and the lock file is a reviewed policy that a widened permission breaks. What is missing for IAM is resource granularity: `FileRead` does not say which files, and the allow-list middleware that does is a run-time check outside the type.

## 12. Errors

The **Midori error model** (Joe Duffy's split between recoverable errors and bugs) is principle 17: "Recoverable errors … we should enforce that they are checked and handled. For program bugs, we should terminate execution as quickly as possible."

| Mechanism | Use | Typed? |
| --- | --- | --- |
| `Result[e, t]`, `Option[t]`, `Validation[e, t]` | Recoverable errors; the stdlib returns `Result[IoError, …]` from every file and network operation | Yes, as values |
| An `eff` with a `Void` operation | Exceptions you want in the effect row (`DivByZero`, `Exit.exit`) | Yes, as an effect |
| `bug!("…")`, `unreachable!()` | Broken invariants; abort | No |
| Java `try … catch` | "should only be used on the boundary between Flix and Java code"; "Flix does not (yet) support a `finally` block" | No (`IO`) |
| Array out of bounds, stack overflow, OOM | Crash | No |

"In the presence of concurrency, if a process fails, Flix aborts the entire program" (website principles). Division by zero returns zero (FAQ, "Controversial").

`forM` (monadic) and `forA` (applicative) give `do`-notation for `Result` and `Validation`; `forA` gathers all errors. **(real, book `applicative-for-yield.md`)**

```flix
def connect(u: String, p: String): Validation[InvalidInput, Connection] =
    forA (
        user <- validateUser(u);
        pass <- validatePass(p)
    ) yield Connection.Connection(user, pass)
```

## 13. Concurrency and parallelism

### Structured concurrency with regions

`spawn e @ rc` runs `e` on a new thread tied to region `rc`; "the region will not exit until all the processes associated with it have completed". **(real, book `concurrency.md`)**

```flix
def main(): Unit \ IO =
    region r1 {
        region r2 {
            spawn println("Hello from r1") @ r1;
            spawn println("Hello from r2") @ r2
        };
        println("r2 is now complete")
    };
    println("r1 is now complete")
```

The generated `Region` class joins its threads on exit and rethrows a child's exception in the parent (`GenRegion.scala`: "relays exceptions from child threads back to the thread that opened the region"). Threads are JDK virtual threads (`Thread.ofVirtual()` in `spawn`).

The spawned body is typed against an allow-list. **(real, `ConstraintGen.scala`)**

```scala
// Γ ⊢ spawn e1 @ e2 : Unit \ (ef1 ∩ allowed) ∪ ef2
//
// where allowed = prims ∪ Read[Global] ∪ Write[Global]
```

So a thread cannot touch any region but `Global`, and cannot perform any algebraic effect. Local mutable data is therefore never shared between threads; data shared through `Global` refs or Java objects is not protected (see [memory](memory.md#11-concurrency)).

### Channels and select

CSP-style channels with `Sender`/`Receiver` halves, buffered or unbuffered, and `select` with `default` and timeouts. Sending has `Chan`; receiving has `Chan` and `NonDet` ("the value you receive will, in the general case, be non-deterministic"). The 2022 paper describes a `Sendable` constraint for messages; the 2026 `Channel.send(m: t, sender: Sender[t])` has no constraint (`Channel.flix`).

### Parallelism without concurrency

`par (x <- e1; y <- e2) yield …` evaluates pure expressions in parallel ("only works with pure expressions"). This is principle 16, "Concurrency vs. Parallelism": parallelism that cannot race.

### What is missing

| Feature | Flix |
| --- | --- |
| Cancellation / interruption | None documented. No timeout on a spawned thread; `select` with `Channel.timeout` waits, it does not cancel |
| Async/await, fibers as values | None in the language; the book says multi-shot handlers can implement them |
| Resource safety (`finally`, `bracket`, scopes with finalizers) | None. `Region` has an `onExit` list in its generated class, but nothing in the library or language registers to it |
| Supervision | Failure of any process aborts the program |

## 14. How handlers run on the JVM

Every compiled function returns a `Result`: "one of `Value` (a finished computation), `Thunk` (a computation still to run), or `Suspension` (a computation stopped by an effect operation)" (`GenResult.scala`). A function that may perform a control effect is compiled to a class whose locals are fields plus a `pc` (program counter); performing an operation copies the frame (`copy()`), pushes it onto a `Frames` list, and returns a `Suspension` up the stack until a handler's `InstallHandler` method catches it. Resuming re-enters each frame's `applyFrame` at its saved `pc`. Because frames are copied when captured, a resumption can be called twice. Details and costs: [runtime](runtime.md#effect-handlers-on-the-jvm).

## 15. Inference and error messages

The compiler reports effect errors in the same structured format as type errors (principle 27: summary, message, explanation). **(real, book `debugging.md`)**

```
-- Type Error [E8752] -------------------------------------------- src/Main.flix

>> Unexpected effect 'IO' in {} function.

1 | def sum(x: Int32, y: Int32): Int32 =
                                      ^
                                      function is inferred to be {}

3 |     println("The sum of ${x} and ${y} is ${result}");
        ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
        'IO' used here
```

The escape for debugging is `Debug.dprintln`, whose `Debug` effect "'disappears' once we exit the function". Kind errors appear when an effect variable is used where a type is expected: "Types and effects are different kinds. A type like 'Int32' has kind 'Type', while an effect like 'IO' has kind 'Eff'" (E3435, book `common-problems.md`).

The **useless-expression** check uses purity: `e1; e2` is rejected when `e1` is pure. **(real, book `redundancy.md`)**

```
-- Redundancy Error [E8956] -------------------------------------- src/Main.flix

>> Useless expression: It is pure and its result is discarded.

2 |     List.forEach(_ -> (), List#{1, 2, 3});
        ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
        useless expression.
```

## 16. Comparison

| Question | Flix | Koka | effect-ts |
| --- | --- | --- | --- |
| Effect representation | Set formulas with `+ & ~ -` | Rows (ordered, duplicates allowed) | Type parameter `R` (an intersection of service tags) |
| Exclusion (`ef - X`) | Yes | No | Partly (`Exclude<R, X>` at type level, not inferred) |
| Inference | Complete within a function; signatures required on top-level defs | Complete | TypeScript's, local |
| Handler binding | Dynamic, deep | Dynamic, deep; named/scoped handlers | Services looked up in context; `Effect.provide` |
| Resumption | Any number of times, any operation | `fun`/`val`/`ctl` kinds; linearity checked in 2026 | No continuations; fibers |
| Mutable state | Regions with `Read[r]`/`Write[r]` | `var`, `ref`, `st<h>` + `run` | `Ref` service |
| Resources | None | `finally`/`initially` | `Scope`, `acquireRelease` |
| Cancellation | None | `cancel` as an effect (std/async) | Interruption is pervasive |
| Security of dependencies | Security contexts + effect locks | None | None |
| Purity used by the library | Purity reflection picks parallel/lazy code | Total vs `div` vs effects | None |

## 17. Ideas to take (options)

| Option | Gain | Cost |
| --- | --- | --- |
| Effect types as a Boolean algebra over effect names | Exclusion, upper bounds, disjointness; one algebra for handling (`ef - E`) and restriction | NP-hard unification; needs aggressive simplification; formulas in error messages |
| Abstraction-site sub-effecting only | Keeps inference tractable; removes casts in practice | Top-level code cannot widen without `checked_ecast` |
| Default handlers keyed to the entry point | Program types list needed services; entry points supply production ones | One default per effect; no configuration |
| Middleware handlers that re-raise | Retry, rate limits, chroot, dry-run as composable library code | Order semantics untyped; no resource lifetime |
| Effect hierarchies with explicit "run leaf into parent" handlers | Least privilege per operation without subtyping | Boilerplate handlers for each edge |
| Security contexts + signature locks | A package's effect set is a checked, diffable permission | Only meaningful when the host escape hatches are closed |
| Region effects split into read and write | Precise frame conditions; read-only callbacks | Region must be fixed by types before effects (stratified inference) |
| Effect-aware monomorphization | Strategy choice by effect at zero run-time cost | Whole-program compilation |

## 18. Ideas to leave, or to handle differently (options)

- A single catch-all `IO` that every host call gets: fine-grained effects only exist where someone wrote an `eff` and a handler.
- No `finally` and no scopes with finalizers: resource safety is the main gap compared with effect-ts.
- Polymorphic effects limited to one instantiation per function: a consequence of treating `F[t]` as one set element.
- Dynamic handler binding: simple to explain, but a callback can be intercepted by a handler the caller did not intend (Effekt's lexical binding avoids this).
- Effect exclusion only in types: the paper's `without` term construct, which gave a run-time "stuck" semantics, did not survive.

## 19. Questions it raises

1. If effect sets are a Boolean algebra, IAM-style "allow these, deny those" policies are formulas over the same algebra. Could a deploy-time policy be checked as `programEffects - allowed == {}` by the type checker rather than by a separate tool?
2. Flix makes heap effects unhandleable and erases them after type checking. Should infrastructure resources (a bucket, a queue) be region-like (scoped, typed handles whose effects vanish at the scope's end) or service-like (handled effects)?
3. Middleware like `withAllowList` checks paths at run time. Can the allowed resources be lifted into the effect type (`FileRead["/tmp/safe/**"]`) with dependent or literal types, and would Boolean unification still be decidable?
4. Flix requires spawned threads to handle all algebraic effects locally. For closures shipped to another machine (the brief's deploy-time stage), is "no unhandled algebraic effects, only primitive ones" the right serializability rule?

## Sources

- Book "Programming Flix" (`https://github.com/flix/book`, read in full 2026-12-20): `effect-system.md`, `primitive-effects.md`, `effect-polymorphism.md`, `effects-and-handlers.md`, `polymorphic-effects.md`, `default-handlers.md`, `effect-oriented-programming.md`, `library-effects.md` and every library-effect chapter (`assert`, `clock`, `console`, `env`, `exit`, `filesystem`, `http-and-https`, `logger`, `process`, `random`, `sleep`), `associated-effects.md`, `regions.md`, `references.md`, `concurrency.md`, `parallelism.md`, `purity-reflection.md`, `checked-casts.md`, `unchecked-casts.md`, `trusting-dependencies.md`, `locking-effects.md`, `debugging.md`, `redundancy.md`, `common-problems.md`, `exceptions.md`, `for-llms.md`
- Compiler source (`https://github.com/flix/flix`, commit `872d75c`): `main/src/library/Prelude.flix` (primitive and heap effects, `purityOf`), `Channel.flix`, `Fs/FsLayer.flix`, `Net/TcpSocket.flix`; `language/phase/typer/ConstraintGen.scala` (spawn rule); `language/phase/monomorph/Specialization.scala` (`ReflectEff`); `language/ast/Symbol.scala` (`PrimitiveEffs`); `language/phase/Lexer.scala` (no `without` keyword); `language/phase/jvm/classes/GenResult.scala`, `GenSuspension.scala`, `GenRegion.scala`, `GenHandler.scala`, `GenFunAndClosureClasses.scala`; `docs/HEAP-EFFECT-INFERENCE.typ`; `docs/CHANGELOG.md`
- Madsen & van de Pol, "Polymorphic Types and Effects with Boolean Unification", OOPSLA 2020: https://cs.au.dk/~magnusm/papers/oopsla20/paper_b.pdf (motivation, SVE, evaluation numbers, comparison with rows)
- Lutze, Madsen, Schuster, Brachthäuser, "With or Without You: Programming with Effect Exclusion", ICFP 2023: https://pure.au.dk/ws/files/417147060/3607846.pdf (case study, `without`, upper bounds, disjointness)
- Madsen & van de Pol, "Programming with Purity Reflection", ECOOP 2023: https://doi.org/10.4230/LIPIcs.ECOOP.2023.18 (poisoning problem, effect-aware monomorphization, code-size numbers)
- Lee, Starup, Lhoták, Madsen, "Qualified Types with Boolean Algebras", OOPSLA 2025: https://plg.uwaterloo.ca/~olhotak/pubs/oopsla25.pdf (System F<:BE in Rocq, abstraction-site sub-effecting, 47 upcasts removed)
- Madsen, "The Principles of the Flix Programming Language", Onward! 2022 (principles 15–17)
- Website principles page source: `https://github.com/flix/flix.dev/blob/master/src/pages/principles.astro`
- Not read (download refused): Lutze & Madsen, "Associated Effects", PLDI 2024, https://doi.org/10.1145/3656393 (abstract numbers from search summary only); Madsen, Larsen, Villumsen, Askarov, "Fighting Supply Chain Attacks with Effect Systems", OOPSLA 2026, https://doi.org/10.1145/3839494 and https://2026.splashcon.org/details/oopsla-2026/120/Fighting-Supply-Chain-Attacks-with-Effect-Systems (summary only)
- In this repo: [Koka effects](../koka/effects.md), [typescript-effect effects](../typescript-effect/effects.md)
