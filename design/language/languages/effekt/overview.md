# Effekt

> A strict, statically typed research language built around **lexical effect handlers**: an effect operation is handled by the handler in scope where the code was *written*, and the compiler makes that literal by passing every handler to its users as a **capability** (an unforgeable handle, passed like an argument). Functions are second-class by default, so effect polymorphism needs no effect variables.

Effects research group, University of Tübingen (led by Jonathan Immanuel Brachthäuser) · Scala library 2017, standalone language v0.1 in 2020; current release **v0.89.0** (2026-12-14) · compiles to JavaScript (default), LLVM (native, no GC) and Chez Scheme; the compiler runs on the JVM · research language with weekly 0.x releases and no stability promise ("everything is subject to change", tour).

Snippets are **(real)** when copied or lightly abridged from a cited source (tour = the language tour at <https://effekt-lang.org/tour>, whose sources are `examples/tour/*.effekt.md` in the compiler repository; tests = `examples/pos|neg/**`, with `.check` files holding expected compiler output) and **(sketch)** when written for this page and not compiled. Effekt was not installed or run.

## The pitch in one program

A generator that never ends, a consumer that decides when it stops, and a filter stacked between them, with no effect variable in any signature. **(sketch, assembled from the tour's "Effects and handlers" and "Captures" chapters; the last line is a deliberate error)**

```effekt
interface Yield[A] { def yield(x: A): Unit }       // an effect signature is just an interface

def fib(): Unit / { Yield[Int] } = {               // "my caller must provide a Yield[Int] handler"
  def inner(a: Int, b: Int): Unit = { do yield(a); inner(b, a + b) }
  inner(0, 1)                                      // infinite: the consumer decides when to stop
}

def collect[A](n: Int) { prog: () => Unit / Yield[A] }: List[A] = {   // { ... } = a block parameter
  var yielded: List[A] = []
  var count = 0
  try { prog() } with Yield[A] {
    def yield(x) = if (count < n) {                // past n we simply don't resume: fib is aborted
      yielded = Cons(x, yielded); count = count + 1; resume(())
    }
  }
  yielded
}

def filter[A] { keep: A => Bool } { prog: () => Unit / Yield[A] }: Unit / Yield[A] =
  try prog() with Yield[A] {                       // handles Yield by re-yielding to the *outer* handler
    def yield(x) = if (keep(x)) { do yield(x); resume(()) } else { resume(()) }
  }

def evenFibs(limit: Int): List[Int] = {
  with collect(limit)                              // `with f(args)` passes the rest of the block to f
  with filter { x => x.mod(2) == 0 }               // `keep` may use any effect of *this* scope; filter never sees it
  fib()
}

def main() = {
  println(evenFibs(5))
  val leak = try { box { () => do yield(1) } } with Yield[Int] { def yield(x) = resume(()) }
  // ^ compile error: the box's type is `() => Unit at {Yield}`, which names a capability
  //   that no longer exists outside the `try`
}
```

Three things happened that are hard elsewhere. Generators, early exit and filtering came from one mechanism (a handler, with `resume` as the rest of the computation), not three language features. `filter` takes a user callback and installs its own `Yield` handler, yet cannot intercept `Yield` operations the callback performs, because handlers bind lexically; Koka needs `mask` for that, and OCaml 5 gives no guarantee. And a closure that would outlive its handler is a type error, not a run-time "unhandled effect".

## What makes it different

### An effect type is a requirement, and the handler is the one you can see

`T / { E }` reads "the caller must supply an `E` capability". Which handler serves an operation is decided where the code was written, so an inner handler cannot capture someone else's operation. **(real, docs "Lift Inference")**

```effekt
effect Exc1(): String
effect Exc2(): String

def main() =
  try {
    def abort(): String / {} = { do Exc1() }   // Exc1 already resolved to the outer handler
    try {
      abort()
    } with Exc2 {
      () => "aborted two"
    }
  } with Exc1 {
    () => "aborted one"
  }
// result: "aborted one"
```

The compiler resolved `do Exc1()` to the outer handler's capability at `abort`'s definition, which is why `abort` owes its callers nothing (`/ {}`). An unhandled operation is reported where it is used: `Effect Flip is not allowed in this context.` with the note `main cannot have effects.` ([effects §3](effects.md#3-handlers-try--with)).

### Handlers and objects are the same thing

An interface is both an effect signature and an object type. A handler can name the capability it introduces, so two instances of one effect are just two names. **(real, website example "Multiple Named Handlers"; `with def` from `examples/pos/withdefstatement.effekt`)**

```effekt
interface Cell {
  def get(): Int
  def set(n: Int): Unit
}

def add {c1: Cell} {c2: Cell} {dst: Cell} = dst.set(c1.get + c2.get)

def fresh[T](init: Int) { prog: {Cell} => T }: T = {
  var contents: Int = init;
  try { prog {c} } with c: Cell {            // `c` names this handler's capability
    def get() = resume(contents)
    def set(n) = { contents = n; resume(()) }
  }
}

def main() = {
  with def {target} = fresh(0)               // three independent Cells, no labels or rows
  with def c1 = fresh(0)
  with def c2 = fresh(0)
  c1.set(1); c2.set(2)
  add {c1} {c2} {target}
  println(target.get)
}
```

The compiler translates every program into this **capability-passing style**: handlers become objects passed to their users, `do op()` becomes a method call on the capability in scope, so there is no run-time search for a handler ([effects §6](effects.md#6-capability-passing-style)).

### Effect polymorphism without effect variables

Block parameters (second-class functions, written in braces) can be called but never returned or stored. So whatever a block uses is handled at the call site, and the callee's signature never mentions it. The same function in Koka and Effekt: **(real, ECB paper §2.2–2.3)**

```koka
fun prependInfo(prog) { rethrow(fun(str) { getInfo() ++ str }, prog) }
// Koka infers: forall<a,e> (prog : () -> <exc,exc,info|e> a) -> <exc,info|e> a
```

```effekt
def rethrow[A] { func: String => String / {} } { prog: () => A / {Exc} }: A / {Exc} =
  try { prog() } with Exc { def throw(msg) => throw(func(msg)) }

def prependInfo[A] { prog: () => A / {Exc} }: A / {Exc, Info} =
  rethrow { str => info() ++ str } { () => prog() }
```

The surprise for newcomers is the other side of this: `{ f: A => B / {} }` does **not** mean `f` is pure, only that it asks nothing of the callee; purity is stated with a box (next section) ([effects §7](effects.md#7-contextual-effect-polymorphism-no-effect-variables)).

### `box` makes a function a value, and its type lists what it captured

A block becomes first-class with `box`; its type `σ at C` records the **capture set** `C` (the capabilities, regions and built-in resources it closes over). A capture set can be demanded, which gives a checked "this closure touches nothing". **(real, tour "Captures"; the error text is the form in `examples/neg/subtract_capture_region.check`, abridged)**

```effekt
def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = <>

parallel(
  box { () => println("Hello, ") },   // captures {io}
  box { () => println("world!") }
)
```

```text
[error] Not allowed {io} [typer]
```

The checker also rejects a box that would outlive its handler, with errors like `Capture Raise escapes through type () => Unit at {Raise} inferred as return type of operation Raise.` ([effects §9](effects.md#9-boxes-and-capture-sets)). This escape check is the core calculus System C, mechanized in Coq ([verification](verification.md#the-coq-mechanization)).

### `resume` may be called never, once, or many times

`resume` is the rest of the computation from the `do` back to the `try`. Not calling it aborts; calling it twice runs the rest twice, which is backtracking search. **(real, docs "Effect Handlers")**

```effekt
def handledTriple(n: Int, s: Int): List[Solution] / {} =
  try {
    try {
      [ triple(n, s) ]
    } with fail { () => [] }                                   // abort this branch
  } with flip { () => resume(true).append(resume(false)) }     // explore both branches
```

`resume` is itself a block: it can be boxed, stored in a queue and called after the handler returned, with its capture set (`() => Unit at {io, r}`) checked like any closure ([effects §4](effects.md#4-resuming-never-once-many)).

### Local state lives on the stack and backtracks with it

`var` is allocated in the stack frame of the region that encloses it, so a continuation captures it: declared inside the handled code it is restored on each resumption, declared outside it carries over. **(real, tour "Regions", bodies condensed onto one line)**

```effekt
def example1() = {
  var x = 1
  allChoices { if (do flip()) { x = 2 }; println(x) }   // prints 2, 2: x is outside the handler
}

def example2() = {
  allChoices { var x = 1; if (do flip()) { x = 2 }; println(x) }   // prints 2, 1: x backtracks
}

def example4() = region r {           // an explicit region; closures over its vars carry {r}
  var x in r = 1
  val closure = box { () => x }       // () => Int at {r}: unusable once r is gone
  ()
}
```

Regions appear in a type only when a closure over their variables escapes, so ordinary code has no region annotations ([effects §13](effects.md#13-local-state-var-regions-ref)). On LLVM each handler runs on its own reference-counted stack segment, so one-shot capture and resume are O(1) and a segment is copied only when a resumption is shared ([memory §10](memory.md#10-effects-continuations-and-async)).

### I/O is direct style; concurrency is a library over one effect mechanism

No `async` keyword and no coloured functions: an extern marked `at async` captures the continuation and returns to the event loop. Concurrency is cooperative tasks on one thread. **(real, tour "IO" and stdlib `io/promise.effekt`)**

```effekt
def swap(file1: String, file2: String) = {
  with on[IOError].panic;               // handle Exception[IOError] for the rest of the block
  val contents1 = readFile(file1)
  val contents2 = readFile(file2)
  writeFile(file2, contents1)
  writeFile(file1, contents2)
}

def swapConcurrently() = {
  val p1 = promise(box { swap("test1.txt", "test2.txt") })
  val p2 = promise(box { swap("test3.txt", "test4.txt") })
  p1.await; p2.await
}

// stdlib: a task may capture only the global resources, never a local handler or var
def promise[T](task: () => T at {io, async, global}): Promise[T]
```

`io`, `async` and `global` are **resources**: they appear in capture sets but can never be handled, so tests replace a library interface (`Files`, `Exception[E]`), not the console ([effects §10](effects.md#10-built-in-resources-io-async-global)).

### String templates are effects too

`pre"…${e}…"` desugars to `do write("…"); do splice(e)` handled by the function named `pre`, so a custom interpolator is a handler and the splice type is checked. **(real, `examples/pos/string_interpolation.effekt`, abridged)**

```effekt
def pretty { prog: () => Unit / {write, splice[Expr]} }: String = {
  with stringBuffer
  with splicing[Expr] {
    case Var(id) => do write(id)
    case App(fn, arg) => do write(pretty"${fn} ${arg}")
    case Abs(param, body) => do write(s"\\ ${param} -> " ++ pretty"${body}")
  }
  prog()
}

println(pretty"Fix point combinator: ${fixpoint}")   // an Int splice here would be a type error
```

The same machinery is the language's only metaprogramming, alongside a compiler-derived `repr` for every data type ([metaprogramming](metaprogramming.md#string-interpolation-as-effects)).

### Type classes are replaced by overloading and name-based implicits

A `?`-prefixed parameter is filled at the call site with a binding of the same name and type, recursively. Two names are magic: `?sourcePosition` and `?callId`. **(real, tour "Name-based implicits")**

```effekt
def mySort2[A](x: List[A]){ ?compare: (A, A) => Ordering }: List[A] = …
def compare[A](x: Option[A], y: Option[A]){ ?compare: (A,A) => Ordering }: Ordering = …

mySort2([Some(12), None(), Some(2)])
// expands to: mySort2([...]){ (x,y) => compare(x, y){ (u, v) => compare(u, v) } }

def printSourcePos(?sourcePosition: SourcePosition): Unit = println(sourcePosition.show)
```

Implicits shipped in v0.68.0 (2026); the test library uses `?sourcePosition` on every assertion instead of macros ([type-system §6](type-system.md#6-generics-higher-rank-and-no-type-classes)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Exceptions, generators, async, backtracking, state and DI from one construct | Handlers with resumable continuations | Learning to read `resume` and `with` |
| No accidental handling; a higher-order function's handlers never see its argument's effects | Lexical binding by capability passing | Handlers are found by scope, not by type alone |
| Short signatures with no effect variables | Second-class blocks (contextual polymorphism) | Two kinds of functions; `box` to store or return one; `/ {}` does not mean pure |
| A checked list of what a closure may touch | Capture sets on boxed types, proved sound in Coq | One open soundness bug ([#1176](https://github.com/effekt-lang/effekt/issues/1176)); errors mention unsolved `?C` variables |
| Stack-allocated mutable state that backtracks correctly | `var` in regions, captured with the continuation | Variables cannot escape without a `ref` (global heap) |
| Fast native continuations with no GC | Segmented RC stacks with stable prompts (LLVM, ICFP 2025) | Re-entrant resumption panics at run time; reference cycles leak |
| One program on JS, native and Chez | Three backends from one typed Core | `Int` is a double on JS and `i64` on LLVM |

## Where it falls short

- An open effect-safety hole: a resumption can leak a handler through bidirectional operations, failing with `Prompt not found` at run time ([effects §21](effects.md#21-known-holes-and-gaps)).
- No `finally` or destructors; `finalize` covers one exception type, and dynamic wind exists only in a research branch ([effects §15](effects.md#15-resources-and-finalization)).
- Every continuation may be resumed many times and nothing is linear, so a captured file or socket is silently used once per resumption ([effects §17](effects.md#17-effects-and-linearity)).
- `io` is one coarse resource for all I/O; finer authority must be a library interface ([effects §11](effects.md#11-effect-sets-as-least-privilege-and-their-limit)).
- No union, literal, structural or dependent types, no type classes, and no macros or reflection ([type-system §4](type-system.md#4-unions-and-literals), [metaprogramming](metaprogramming.md#scorecard-against-the-six-goals)).
- `Int` semantics differ by backend ([type-system §2](type-system.md#2-numbers-and-text)); single-threaded runtime and no serialization ([runtime](runtime.md#serialization-of-values-and-closures)); cycles through `ref` leak on LLVM ([memory §8](memory.md#8-cyclic-and-shared-data)).
- No package manager, no formatter, breaking changes in ordinary weekly releases ([tooling](tooling.md#stability-policy)).

## Try reading this

A small config parser: a user effect for warnings, the stdlib's `fail` effect for bad numbers, two handlers that interpret the same code differently, and tests. **(sketch, composed from stdlib signatures in `string.effekt`, `partial.effekt`, `list.effekt` and `test.effekt`; not compiled)**

```effekt
module config

import string
import partial
import test

record Entry(key: String, value: Int)

/// Reports a problem and keeps going.
interface Log {
  def warn(msg: String): Unit
}

def parseLine(line: String): Option[Entry] / Log =
  line.split("=") match {
    case Cons(key, Cons(value, Nil())) =>
      attempt { Some(Entry(key, value.toInt)) } {          // toInt: Int / fail
        do warn(s"not a number in '${line}'"); None()
      }
    case _ =>
      do warn(s"no '=' in '${line}'"); None()
  }

def parseAll(text: String): List[Entry] / Log = {
  var out: List[Entry] = []
  text.split("\n").foreach { line =>
    if (parseLine(line) is Some(entry)) { out = Cons(entry, out) }
  }
  out.reverse
}

/// Handler 1: print warnings as they happen.
def printWarnings[R] { prog: () => R / Log }: R =
  try { prog() } with Log { def warn(msg) = { println("warning: " ++ msg); resume(()) } }

/// Handler 2: collect warnings next to the result.
def collectWarnings[R] { prog: () => R / Log }: (R, List[String]) = {
  var warnings: List[String] = []
  val result = try { prog() } with Log {
    def warn(msg) = { warnings = Cons(msg, warnings); resume(()) }
  }
  (result, warnings.reverse)
}

def main() = mainSuite("config") {
  test("good lines parse") {
    val (entries, warnings) = collectWarnings { parseAll("a=1\nb=2") }
    assert(entries.size, 2)
    assert(warnings.size, 0)
  }
  test("bad lines warn instead of failing") {
    val (entries, warnings) = collectWarnings { parseAll("a=1\nb=two\nc") }
    assert(entries.size, 1)
    assert(warnings.size, 2)
  }
}
```

The texture: `record` and ADTs, `match` with nested constructor patterns, `is` in an `if`, blocks in braces everywhere (`attempt`, `foreach`, `test` are library functions taking blocks), `var` local to a function, and a user effect whose meaning is picked by the caller.

## Where to go next

| Page | What it answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with the operator table and keyword list |
| [assessment](assessment.md) | Status, history, what to take and leave, open questions, sources |
| [effects](effects.md) | Interfaces and `do`, handlers, resumptions, lexical vs dynamic binding, capability passing, boxes and capture sets, regions, async, linearity, compilation, comparison with Koka and Scala 3, known holes |
| [type-system](type-system.md) | Built-in types, backend-dependent numbers, ADTs and existentials, value vs block types, overloading and implicits, effect and capture sets, inference, soundness |
| [metaprogramming](metaprogramming.md) | Templates as effects, derived `show`/`repr`, `?sourcePosition`/`?callId`, holes, extern templates |
| [runtime](runtime.md) | Compilation pipeline and IRs, backends, JS and LLVM runtimes, FFI, serialization (none), performance |
| [memory](memory.md) | Host GC on JS/Chez, precise RC on LLVM, segmented stacks and prompts, `var`/regions/`ref`, cycles, resources, six Rosetta tasks |
| [verification](verification.md) | System C in Coq, paper proofs of the compilation strategies, trust in the implementation, testing |
| [tooling](tooling.md) | The `effekt` command, npm/Nix, community build, language server, holes, playground, stability |
