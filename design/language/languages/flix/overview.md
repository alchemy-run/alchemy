# Flix

> Flix is a functional-first language on the Java Virtual Machine (JVM) in which every function's type says which effects it may perform, written as a set formula that the compiler infers. Purity, user-defined effects with handlers, scoped mutation and even what a dependency is allowed to do are all checked through that one effect type.

Made by Magnus Madsen (Aarhus University) with contributors from Waterloo, Tübingen and Copenhagen · first described at PLDI 2016, current release 0.82.2 (2026-12-19) · runs on the JVM (Java 21+) only · pre-1.0 research language under active development; minor releases change the language.

Labels: **(real)** is copied or lightly abridged from the cited source; **(sketch)** is written for this page from documented forms and was not compiled. The deeper research pages are listed at the end; the old research assessment is now [assessment](assessment.md) and the full grammar tour is [syntax](syntax.md).

## The pitch in one program

**(sketch, from the APIs in book `regions.md`, `effects-and-handlers.md`, `filesystem.md`)**

```flix
use Fs.FileSystem

eff Greeting {                                    // an algebraic effect: a set of operations
    def greeting(): String
}

// No effect after the return type: the compiler checks that `shout` is pure.
def shout(names: List[String]): List[String] =
    region rc {                                   // local mutable memory, scoped to this block
        let arr = List.toArray(rc, names);        // effect Write[rc]
        Array.transform(String.toUpperCase, arr); // effects Read[rc], Write[rc]
        Array.sort(arr);
        Array.toList(arr)                         // effect Read[rc]
    }                                             // rc ends: Read[rc] and Write[rc] disappear

// The signature is the permission set: reads files, asks for a greeting, nothing else.
def report(path: String): String \ { FileSystem, Greeting } =
    match FileSystem.readLines(path) {
        case Ok(names) => "${Greeting.greeting()}, ${shout(names)}"
        case Err(err)  => "cannot read ${path}: ${err}"
    }

def main(): Unit \ { FileSystem, IO } =
    run {
        println(report("/tmp/safe/names.txt"))
    } with handler Greeting {
        def greeting(_, resume) = resume("Hello") // resume = the rest of `report`
    } with FileSystem.withAllowList(Nel.singleton("/tmp/safe"))
                                                  // library middleware: re-raises FileSystem,
                                                  // refusing paths outside /tmp/safe
```

`shout` mutates an array and is still typed pure, because the region's effects end with the region. `report` cannot open a socket or read the clock: its type lists exactly `FileSystem` and `Greeting`, and calling anything else is a type error. `main` removes `Greeting` with a handler (a function that answers an effect's operations and can resume the caller), stacks a library handler that narrows the file system, and keeps `FileSystem`, which its default handler turns into `IO` at the entry point. None of the effects inside the function bodies were annotated; only the top-level signatures are written, and the compiler checks them against what it infers.

## What makes it different

### Effects are part of every function's type, and inferred

`\ {}` (or nothing) means pure; `\ IO` means it may do anything the JVM can. Inside a function nothing needs annotating. **(real, book `debugging.md`)**

```flix
def sum(x: Int32, y: Int32): Int32 =
    let result = x + y;
    println("The sum of ${x} and ${y} is ${result}");
    result
```

```
>> Unexpected effect 'IO' in {} function.
1 | def sum(x: Int32, y: Int32): Int32 =
                                      ^ function is inferred to be {}
3 |     println("The sum of ${x} and ${y} is ${result}");
        ^^^^ 'IO' used here
```

The compiler inferred `IO` and rejected the signature that claimed purity (error E8752, abridged).

### Effect types are set formulas: union, difference, complement

An effect type is a formula over effect names: `ef1 + ef2` (union), `ef1 & ef2` (intersection), `~ef` (complement), `ef - E` (difference). Two effect types are equal when the formulas denote the same set, and inference solves them by **Boolean unification** (finding a most general substitution that makes two Boolean formulas equivalent). **(real, book `effect-polymorphism.md`)**

```flix
def >>(f: a -> b \ ef1, g: b -> c \ ef2): a -> c \ (ef1 + ef2) = x -> g(f(x))

// the listener may do anything except block the UI thread
def onClick(listener: KeyEvent -> Unit \ (ef - Block), ...): ...

// the recovery handler may not itself throw
def recoverWith(f: Unit -> a \ Throw, h: ErrMsg -> a \ (ef - Throw)): a = ...
```

Exclusion (`ef - Block`) is checked at every call site: passing a callback that performs `Block` is a type error. Row-based effect systems (Koka's) cannot state "anything except X".

### Algebraic effects with deep, multi-shot handlers

An `eff` declares operations; `run … with handler` answers them. Handlers are dynamically scoped and **deep** (they stay installed after a resume), and `resume` may be called more than once. **(real, book `effects-and-handlers.md`)**

```flix
eff Amb { def flip(): Bool }
eff Exc { def raise(m: String): Void }

def handleAmb(f: a -> b \ ef): a -> List[b] \ ef - Amb =
    x -> run {
        f(x) :: Nil
    } with handler Amb {
        def flip(_, resume) = resume(true) ::: resume(false)   // run the rest twice
    }

def handleExc(f: a -> b \ ef): a -> Option[b] \ ef - Exc =
    x -> run { Some(f(x)) } with handler Exc {
        def raise(_, _) = None                                 // never resume: an exception
    }
```

The type `ef - Amb` records that the handler removed `Amb`; the same difference operator types handling and exclusion.

### The standard library is effects plus stackable middleware

File system, HTTP, clock, environment, processes, logging and randomness are effects with default handlers. Middleware handlers intercept an effect and re-raise it, so cross-cutting behaviour stacks like layers. **(real, book `http-and-https.md`, abridged)**

```flix
def main(): Unit \ { Clock, Http, Logger, IO } =
    run {
        foreach (url <- List#{"/api/users", "/api/posts"}) {
            match Http.get(url) {
                case Ok(resp) => println("${url} -> ${HttpResponse.status(resp)}")
                case Err(err) => println("${url} -> ${err}")
            }
        }
    } with Http.withBaseUrl("https://flix.dev")
      with Http.withRetry(Retry.linear(maxRetries = 2, delay = milliseconds(100)))
      with Http.withCircuitBreaker(failureThreshold = 3, cooldown = seconds(5))
      with Http.withLogging
```

Each middleware's type adds what it uses (`withCircuitBreaker` adds `Clock`, `withLogging` adds `Logger`); tests swap in handlers such as `withInMemoryFS` or `Random.runWithSeed` instead of mocks. Order is semantic and not checked: logging placed before retry sees only the first attempt.

### Regions: mutation inside pure functions

Arrays, references, structs and mutable collections live in a lexical **region**. Reading has effect `Read[r]`, writing or allocating `Write[r]`, and a value cannot escape its region. **(real, book `regions.md`)**

```flix
def escape(): Array[Int32, r] =
    region rc {
        Array#{1, 2, 3} @ rc
    }
```

```
>> Unable to unify the types: 'r' and 'rc'.
Type One: Array[Int32, r]
Type Two: Array[Int32, rc]
```

The compiler rejected the escape (E6794). Regions are a typing discipline only: the JVM's garbage collector frees the memory, and the compiler erases regions before code generation ([memory](memory.md)).

### Libraries choose parallel code when you pass a pure function

**Purity reflection** lets a higher-order function ask whether its argument is pure. The answer is fixed per specialization when the compiler monomorphizes (copies generic code per type), so no run-time check remains. **(real, book `purity-reflection.md`, abridged)**

```flix
@ParallelWhenPure
pub def count(f: a -> Bool \ ef, s: Set[a]): Int32 \ ef =
    match purityOf(f) {
        case Purity.Pure(g)   => /* parallel tree traversal using g */ ...
        case Purity.Impure(g) => foldLeft((b, k) -> if (g(k)) b + 1 else b, 0, s)
    }
```

`Set.count(x -> x > 3, s)` runs in parallel; `Set.count(x -> { println(x); x > 3 }, s)` runs sequentially, in order.

### Datalog programs are typed, first-class values

A Datalog program (facts and rules whose meaning is their least fixed point) is an expression with a row type over its predicates. Programs compose with `<+>` and are solved with `query` or `solve`. **(real, book `fixpoints.md`)**

```flix
def isConnected(s: Set[(Int32, Int32)], src: Int32, dst: Int32): Bool =
    let rules = #{
        Path(x, y) :- Edge(x, y).
        Path(x, z) :- Path(x, y), Edge(y, z).
    };
    let edges = inject s into Edge/2;
    let paths = query edges, rules select true from Path(src, dst);
    not (paths |> Vector.isEmpty)
```

Predicates are never declared; their types are inferred. The compiler also checks that every rule variable is bound and that negation is stratified (no recursion through `not`), even for programs assembled at run time ([datalog](datalog.md)).

### A dependency can only do what its signatures say

Each dependency is compiled in a **security context** chosen by the consumer. **(real, book `trusting-dependencies.md`)**

```toml
[dependencies]
"github:flix/museum-giftshop" = { version = "2.0.2", mount = "giftshop", security = "plain" }
"github:flix/museum"          = { version = "4.0.0", mount = "museum", security = "unrestricted" }
```

`plain` (the default) forbids Java interop and unchecked casts, so the package cannot escape its effect types; `paranoid` also forbids `IO`. `flix eff-lock` hashes every dependency's public type-and-effect signatures; `flix eff-check` fails the build when one widens. **(real, book `locking-effects.md`, abridged)**

```
@  WARNING! YOU MAY BE SUBJECT TO A SUPPLY CHAIN ATTACK!  @
            ~~ Signatures have changed! ~~
  github:flix/museum-giftshop:
    Giftshop.buyGift
      def buyGift(): Unit \ IO
```

### Traits carry associated effects

A trait (type class) can declare an effect that each instance chooses, so one abstraction covers pure and effectful implementations. **(real, book `associated-effects.md`)**

```flix
trait Dividable[t] {
    type Aef: Eff
    pub def div(x: t, y: t): t \ Dividable.Aef[t]
}

instance Dividable[Float32] {
    type Aef = {}                     // NaN, no exception
    pub def div(x: Float32, y: Float32): Float32 = x / y
}

instance Dividable[Int32] {
    type Aef = { DivByZero }
    pub def div(x: Int32, y: Int32): Int32 \ DivByZero =
        if (y == 0) DivByZero.raise() else x / y
}
```

### It refuses programs other compilers would warn about

There are no warnings, only errors: unused variables, shadowing, unused declarations and pure expressions whose result is discarded all fail the build. **(real, book `redundancy.md`)**

```
>> Useless expression: It is pure and its result is discarded.
2 |     List.forEach(_ -> (), List#{1, 2, 3});
```

The check works because the effect system knows the expression is pure. Other things that surprise newcomers: no `while` or `for` loops (recursion, `foreach`, `forM`), no `null`, no implicit numeric conversions, top-level signatures are mandatory, and integer division by zero returns zero.

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Purity and capabilities in every signature | Set-formula effects inferred inside functions, checked at signatures | Top-level signatures required; formula-shaped types in some errors; Boolean unification is NP-hard in general |
| "Anything except X" and upper bounds on callbacks | Difference and complement in the effect algebra | One more algebra to learn; exclusion exists only in types |
| Testable I/O without mocks | Library effects with default and middleware handlers | Handler order is untyped; no resource lifetimes (`finally`, scopes) |
| Local mutation in pure code | Regions with `Read[r]`/`Write[r]` | Region handles in signatures; regions do not free memory |
| Free parallelism for pure callbacks | Purity reflection resolved at monomorphization | Whole-program compilation from source |
| A typed logic sublanguage | Built-in Datalog with row types and stratification checks | A second evaluator; solver slower than Soufflé |
| Dependencies confined by their types | Security contexts plus effect lock files | Only meaningful with Java interop closed off |
| A mature runtime and library ecosystem | JVM bytecode, Java interop | JVM only; every Java call is `IO` |

## Where it falls short

- JVM is the only target, with no plans for LLVM and no WebAssembly yet. → [runtime](runtime.md#targets)
- No `finally`, no scoped resources, no cancellation; a file left open on an error waits for the garbage collector. → [memory](memory.md#9-resources-that-are-not-memory), [effects](effects.md#what-is-missing)
- No dependent or refinement types, no literal or union types; type-level Booleans are experimental. → [type-system](type-system.md#8-dependent-and-refinement-types)
- No macros or compile-time code; every DSL (Datalog included) needs compiler support. → [metaprogramming](metaprogramming.md#macros-quoting-staging)
- Polymorphic effects (`Emit[t]`) are experimental and limited to one instantiation per function. → [effects](effects.md#polymorphic-effects-experimental-077)
- The language changes in minor releases (regions, modules, packages and sub-effecting all changed in late 2026); no editions or migration tool. → [tooling](tooling.md#stability-policy)
- The Datalog solver is 8x to 13x slower than Soufflé's interpreter on the paper's benchmarks. → [datalog](datalog.md#9-the-solver)
- Soundness is proved per feature in separate calculi, not for the whole language, and escape hatches (`unsafe`, `unchecked_cast`) exist. → [verification](verification.md#soundness-of-the-design)

## Try reading this

A small inventory checker: a module with data types, pure parsing with `Result`, a user effect, library effects at `main`, and a test that handles the effect by collecting its operations. **(sketch, from forms in book `modules.md`, `monadic-for-yield.md`, `effects-and-handlers.md`, `polymorphic-effects.md`, `test-framework.md`)**

```flix
use Fs.FileRead
use Sys.Env

eff Alert {
    def lowStock(sku: String, qty: Int32): Unit
}

mod Inventory {
    pub enum Item with Eq, ToString { case Item({sku = String, qty = Int32}) }
    pub enum ParseError with Eq, ToString { case BadLine(String) }

    /// Parses lines of the form `sku,qty`. Pure.
    pub def parse(lines: List[String]): Result[ParseError, List[Item]] =
        Result.traverse(parseLine, lines)

    def parseLine(line: String): Result[ParseError, Item] =
        match String.splitOn(substr = ",", line) {
            case sku :: qtyText :: Nil =>
                forM (
                    qty <- Int32.parse(10, qtyText) |> Result.mapErr(_ -> ParseError.BadLine(line))
                ) yield Item.Item({sku = sku, qty = qty})
            case _ => Err(ParseError.BadLine(line))
        }

    /// Reports every item below the threshold. Its only effect is `Alert`.
    pub def check(threshold: {threshold = Int32}, items: List[Item]): Unit \ Alert =
        foreach (Item.Item({sku, qty}) <- items) {
            if (qty < threshold#threshold) {
                Alert.lowStock(sku, qty)
            }
        }
}

def main(): Unit \ { FileRead, Env, IO } =
    match List.head(Env.getArgs()) {
        case None       => println("usage: inventory <file>")
        case Some(path) => match FileRead.readLines(path) {
            case Err(err)   => println("cannot read ${path}: ${err}")
            case Ok(lines)  => match Inventory.parse(lines) {
                case Err(e)    => println("parse error: ${e}")
                case Ok(items) =>
                    run {
                        Inventory.check(threshold = 5, items)
                    } with handler Alert {
                        def lowStock(sku, qty, resume) = { println("LOW ${sku}: ${qty}"); resume() }
                    }
            }
        }
    }

@Test
def testCheck01(): Unit \ Assert =
    let low = run {
        Inventory.check(threshold = 5, List#{Inventory.Item.Item({sku = "a", qty = 2})});
        Nil
    } with handler Alert {
        def lowStock(sku, _, resume) = sku :: resume()   // collect instead of print
    };
    Assert.assertEq(expected = List#{"a"}, low)
```

Things to notice: `{threshold = Int32}` is a one-field record used as a named argument; `foreach` destructures in its generator; `if` without `else` must use braces; `Env` and `FileRead` in `main` are discharged by their default handlers; `Assert` is itself an effect.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the 0.82 surface syntax, with snippets and the keyword and operator tables |
| [assessment](assessment.md) | Status, history, design principles quoted in full, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Primitives, enums, row-polymorphic records, restrictable variants, traits, associated types, kinds, type-level Booleans, soundness holes |
| [effects](effects.md) | Set-formula effects, the three kinds of effects, handlers, polymorphic and default handlers, middleware, regions, purity reflection, security contexts, concurrency |
| [datalog](datalog.md) | First-class Datalog: row types, `inject`/`query`/`solve`, local predicates, stratification, lattices, the solver |
| [metaprogramming](metaprogramming.md) | What exists (derivation, purity and type reflection) and what does not (macros, compile-time execution) |
| [runtime](runtime.md) | Compiler phases, monomorphization, data representation, tail calls and handlers on the JVM, interop, targets, performance |
| [memory](memory.md) | JVM garbage collection under regions, aliasing, resources, concurrency safety, six small tasks |
| [verification](verification.md) | Termination and tail-call checks, redundancy errors, laws, soundness proofs, testing |
| [tooling](tooling.md) | CLI, packages and mounts, security contexts, effect locks, LSP, formatter, the "For LLMs" page, stability |
