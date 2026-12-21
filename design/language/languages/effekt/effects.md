# Effekt: effects

Effekt's effect system starts from a different reading of what an effect is. In Koka an effect row says what a function *does*; in Effekt an effect set says which **capabilities** (unforgeable handles to a handler, passed like arguments) the *caller must provide*. Handlers are **lexical**: an operation is handled by the handler that is in scope where the code was written, not the one nearest on the call stack when it runs. The compiler makes this literal by translating every program into **capability-passing style**, where each handler becomes an object passed to the code that uses it. Functions are **second-class** by default (they can be passed but not returned or stored), which gives effect polymorphism without effect variables. When a function must be first-class, it is **boxed**, and the capabilities it closes over appear in its type as a **capture set** (`() => Unit at {exc}`). Resumptions may be used zero, one or many times. Back to [overview](overview.md). Memory consequences are on [memory](memory.md#10-effects-continuations-and-async); compilation details on [runtime](runtime.md#compilation-pipeline).

Snippets are **(real)** when copied or lightly abridged from a cited source (tour = `examples/tour/*.effekt.md` in the compiler repository, which is the source of <https://effekt-lang.org/tour>; docs = `effekt-website/docs/**`; stdlib = `libraries/common/**`; tests = `examples/pos|neg/**`, where `.check` files hold the expected compiler output), and **(sketch)** when written for this page and not compiled. Repository read at `7a76a63` (2026-12-17); latest release v0.89.0 (2026-12-14).

| | |
| --- | --- |
| Effect typing | `T / { E1, E2 }`: a set of required effects; no effect variables in source; capture sets `at {c1, c2}` only on boxed (first-class) functions |
| Handler binding | Lexical. Each handler introduces a capability; the compiler passes it to the use site |
| Polymorphism | Contextual: a block parameter `{ f: A => B }` may use any effect from its caller's context, invisible to the callee |
| Resumptions | Zero, one or many times; `resume` is itself a block, boxable and storable |
| Built-in effects | None handleable. `io`, `async`, `global` are **resources**: tracked in capture sets, never in effect sets |
| State | `var` (stack-allocated, backtracks with continuations), `region r { var x in r = … }`, global `ref` |
| Compilation | Core (capability-passing) → CPS → JavaScript / Chez Scheme, or Core → Machine → LLVM with segmented stacks and stable prompts |
| Concurrency | Single-threaded cooperative tasks (`spawn`, `promise`) over the JS event loop or libuv; no parallelism |

---

## 1. Effects in one example

An interface declares operations, `do` performs one, `try … with` handles it, and `resume` continues the computation at the `do`. **(real, tour "Effects and handlers")**

```effekt
interface Yield[A] {
  def yield(x: A): Unit
}

// Infinite fibonacci sequence as a generator function
def fib(): Unit / { Yield[Int] } = {
  def inner(a: Int, b: Int): Unit = {
    do yield(a)
    inner(b, a + b)
  }
  inner(0, 1)
}

def collect[A](n: Int) { prog: () => Unit / Yield[A] }: List[A] = {
  var yielded: List[A] = []
  var count = 0
  try {
    prog()
  } with Yield[A] {
    def yield(x) =
      if (count < n) {
        yielded = Cons(x, yielded)
        count = count + 1
        resume(())
      }
  }
  yielded
}

def filter[A] { keep: A => Bool } { prog: () => Unit / Yield[A] }: Unit / Yield[A] =
  try prog()
  with Yield[A] {
    def yield(x) = if (keep(x)) { do yield(x); resume(()) } else { resume(()) }
  }

def evenFibs(limit: Int): List[Int] = {
  with collect(limit)
  with filter { x => x.mod(2) == 0 }
  fib()
}
```

Four things carry the design. `fib`'s type says it *requires* a `Yield[Int]` handler from its caller. `prog` is a **block** (a second-class function, written in braces) whose type is `() => Unit / Yield[A]`. The handler in `collect` does not resume once `count` reaches `n`, which aborts `fib`. `with f(args)` passes the rest of the block as the last block argument, so stacked handlers read top to bottom ("`with f(args);` is syntactic sugar: it passes the remainder of the current block as the last block argument to `f`").

## 2. Interfaces, operations, `do`

Effect signatures are ordinary **interfaces**, the same construct objects implement; `effect name(...)` is shorthand for a one-operation interface. **(real, tour)**

```effekt
interface Exception {
  def throw(msg: String): Nothing
}

def div(a: Double, b: Double) =
  if (b == 0.0) { do throw("division by zero") }
  else { a / b }
// inferred: Double / { Exception }

effect tell(): Int
// equivalent to: interface tell { def tell(): Int }
```

Operations may be type-polymorphic (the stdlib's `splice[A]`), may take block parameters, and may themselves require effects (§12). Effect sets can be named with **effect aliases**. **(real, `examples/pos/effectalias.effekt` and the Dynamic Wind artifact's parser)**

```effekt
effect Pure = {}
effect Bar = { Foo, Foo }               // duplicates collapse: effects are sets
effect Parser = {read, fail, fork}
effect Single[S] = Parametric[S]
```

Unlike Koka's rows, effect sets have no duplicates and no tail variable (see [§7](#7-contextual-effect-polymorphism-no-effect-variables)).

## 3. Handlers: `try … with`

A handler gives a body to each operation. Several `with` clauses can follow one `try`, and the capability can be named. **(real, tour "Captures")**

```effekt
try {
  val res = divide(10, 0) {exc} // here we pass it explicitly
  println(res)
} with exc: Exception {
  def throw(msg) = println("ERROR: " ++ show(msg))
}
```

A handler is typed as an expression of the `try` body's type; it removes its effect from the body's set. `main` must have an empty set, and an unhandled effect is reported where it is used. **(real, `examples/neg/unhandled_under_handler.check`)**

```text
[error] examples/neg/unhandled_under_handler.effekt:12:5: Effect Flip is not allowed in this context. [typer]
12      do Flip();
        ^^^^^^^^^

    * note: main cannot have effects.
 8  |  def main(): Unit = {
    |      ^^^^
```

Handlers are also libraries: the stdlib's `Exception[E]` handlers (`panicOn`, `report`, `ignore`, `default`, `finalize`) are ordinary higher-order functions (§14).

## 4. Resuming: never, once, many

`resume` is the rest of the computation from the `do` up to the `try`. For an operation `yield(x: A): Unit` handled at a `try` of type `T`, `resume` has type `Unit => T`. **(real, tour)**

> "There are three ways of using `resume`: Not calling `resume` aborts the producer, and the continuation is discarded (as with `throw` above). Calling `resume` once is the ordinary case seen in generators and state. Calling `resume` multiple times runs the rest of the computation multiple times: this is how nondeterminism and backtracking work."

Multi-shot search, from the docs. **(real, docs "Effect Handlers")**

```effekt
def handledTriple(n: Int, s: Int): List[Solution] / {} =
  try {
    try {
      [ triple(n, s) ]
    } with fail { () => [] }
  } with flip { () => resume(true).append(resume(false)) }
```

`resume` is a **block** like any other: it can be called inside the clause, or boxed and stored to be called after the clause, or after the whole `try` has returned. This test stores resumptions in a queue held in a region and drains it after the handler finished. **(real, `examples/pos/resume_after_handler.effekt`; output `a b c`)**

```effekt
import dequeue

effect suspend(): Unit

def main() = region r {
  var queue: Dequeue[() => Unit at {io, r}] in r = emptyQueue()
  try {
    println("a")
    do suspend()
    println("b")
    do suspend()
    println("c")
  } with suspend {
    queue = queue.pushFront(box { resume(()) })
  }
  def drain(): Unit = queue.popBack match {
    case None() => ()
    case Some((k, q)) => queue = q; k(); drain()
  }
  drain()
}
```

The type `() => Unit at {io, r}` is what makes this safe: the resumption closes over `io` and the region `r`, and may only be unboxed where both are in scope. Contrast Koka, where a `ctl` clause's `resume` may not be called after the clause returned and a `raw ctl` is needed to store it ([Koka effects](../koka/effects.md#6-resuming-never-once-many)).

Two run-time limits remain. On the LLVM backend, a continuation may not be resumed while it is already running (re-entrant resumption): the runtime prints `PANIC: Continuation invoked itself` (`libraries/llvm/panic.c`, raised from `@invalidate` in `rts.ll`). The ICFP 2025 paper states this as a limitation: sequential re-resumption works, concurrent resumption of the same continuation does not ([memory §10](memory.md#10-effects-continuations-and-async)). Earlier backends allowed it. There is no static distinction between one-shot and multi-shot operations; every `resume` may be called many times.

## 5. Lexical versus dynamic handler binding

In most languages with handlers (Koka, OCaml 5, Eff), `do op()` is handled by the **dynamically** closest handler: the nearest one on the call stack when the operation runs. In Effekt it is handled by the handler that was in **lexical** scope where the code was written. The ECB paper's motivating example is JavaScript: **(real, ECB §2.1)**

```js
function process(path) {                    // (1) a caller's handler
  function abort() { throw("processing aborted") }
  try {                                     // (2) this handler
    eachLine(open(path), line => {          // (3) a handler inside eachLine?
      /*...*/ abort() }) }
  catch { msg => /*... handle IO exception, raised by open ...*/ }
}
```

> "what actually happens is that the exception will be handled by 2 unless it happens to be handled by 3. This is impossible to know without inspecting the source code of `eachLine`."

The same shape in Effekt, from the historical lift-inference page: `abort` is defined under the `Exc1` handler and called under the `Exc2` handler. **(real, docs "Lift Inference")**

```effekt
effect Exc1(): String
effect Exc2(): String

def main() =
  try {
    def abort(): String / {} = { do Exc1() }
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

`abort`'s type is `String / {}`: its use of `Exc1` is already resolved to the capability in scope at its definition, so its callers owe it nothing. Even if the inner handler also handled `Exc1`, it could not intercept the call. This is the property that rules out **accidental handling** (a higher-order function's internal handler catching an effect of its argument), which Koka solves with `mask` and duplicate row labels ([Koka effects](../koka/effects.md#7-masking-overriding-and-duplicate-labels)).

| | Dynamic binding (Koka, OCaml 5) | Lexical binding (Effekt) |
| --- | --- | --- |
| Which handler runs | Nearest on the stack at run time | The one in scope at definition |
| Higher-order function with an internal handler | May capture the argument's operations unless `mask`ed | Cannot capture them |
| Run-time lookup | Search the stack or index an evidence vector | None: the capability is an argument |
| Duplicate handlers of one effect | Rows with duplicate labels | Two capabilities, two names |
| Cost of the guarantee | Row variables, duplicate labels, masking | Second-class functions, boxes, capture sets |

## 6. Capability-passing style

The compiler's frontend rewrites every handler into a binder for a capability and every `do op()` into a method call on the capability in scope. The tour shows the source-level equivalence: an interface implemented by an object, or by a handler whose capability is passed explicitly. **(real, tour "Objects")**

```effekt
interface Counter {
  def increment(): Unit
  def get(): Int
}

def useCounter {c: Counter} = {
  println(c.get())
  c.increment()
  c.increment()
  println(c.get())
}

def counterAsEffect2() = {
  var count = 0;
  try {
    useCounter {counter}
  } with counter: Counter {
    def increment() = { count = count + 1; resume(()) }
    def get() = resume(count)
  }
}
```

> "As part of its compilation pipeline, and guided by the type-and-effect system, the Effekt compiler performs this translation from implicitly handled effects to explicitly passed capabilities."

The lift-inference page prints the resulting Core for §5's example: `Exc1$capability` is bound by the outer `try` and closed over by `abort`. **(real, docs "Lift Inference", generated Core)**

```effekt
def main2916() =
  try { (){Exc1$capability4096} =>
    def abort2920() = Exc1$capability4096.Exc1()

    try { (){Exc2$capability4099} =>
      abort2920()
    } with Exc22915 {
      def Exc22918(){resume2921} =  "aborted two"
    }
  } with Exc12914 {
    def Exc12917(){resume2919} =  "aborted one"
  }
```

Multiple instances of one effect come for free, because each is a different capability. **(real, website example "Multiple Named Handlers")**

```effekt
interface Cell {
  def get(): Int
  def set(n: Int): Unit
}

def add {c1: Cell} {c2: Cell} {dst: Cell} =
  dst.set(c1.get + c2.get)

def fresh[T](init: Int) { prog: {Cell} => T }: T = {
  var contents: Int = init;
  try { prog {c} } with c: Cell {
    def get() = resume(contents)
    def set(n) = { contents = n; resume(()) }
  }
}
```

The "Effects as Capabilities" paper (OOPSLA 2020) defines the semantics this way: "We define the semantics of Effekt as a translation to System Ξ, a calculus in explicit capability-passing style." Its predecessor, the Scala library Effekt (JFP 2020), passed capabilities explicitly as values with path-dependent effect members: **(real, JFP 2020 §2.1)**

```scala
def div(x: Int, y: Int)(exc: Exc): Int / exc.effect =
  if (y == 0) exc.raise("y is zero") else pure(x / y)

def maybe[R,E](prog: ( exc: Exc ) => R / ( exc.effect & E)): Option[R] / E
```

That library represented an effect row as "the contravariant intersection of effect types" and got "effect subtyping and effect polymorphism for free" from Scala's type system. The standalone language hides the capability arguments again, which is what makes signatures short.

## 7. Contextual effect polymorphism (no effect variables)

A block parameter's effect set is read relative to the callee. `{ f: String => Unit / {} }` does not mean "`f` is pure"; it means "`f` imposes no requirements on *me*". Whatever `f` uses is handled where `f` was written. **(real, docs "Lightweight Effect Polymorphism")**

```effekt
def eachLine(file: File) { f: String => Unit / {} }: Unit / {}

def printLines(file: File) = try {
    eachLine(file) { line =>
      if (line == "") { do Break() }
      else { println(line) }
    }
  } with Break {
    println("found an empty line, aborting!")
  }
```

> "In traditional effect systems, this would be read as: 'given a block `f` that has no effects, `eachLine` also has no effects'. … In Effekt, we apply a different reading, which we call **contextual**: 'given a block `f` without any further requirements, `eachLine` does not require any effects.'"

The ECB paper contrasts the same higher-order function in Koka and Effekt. Koka infers: **(real, ECB §2.2–2.3)**

```koka
fun rethrow(func, prog) {
  handle ({ prog() }) except throw(msg) { throw(func(msg)) }
}
// forall<a,e> (func: (string) -> <exc|e> string, prog: () -> <exc,exc|e> a) -> <exc|e> a

fun prependInfo(prog) { rethrow(fun(str) { getInfo() ++ str }, prog) }
// forall<a,e> (prog : () -> <exc,exc,info|e> a) -> <exc,info|e> a
```

and Effekt:

```effekt
def rethrow[A] { func: String => String / {} } { prog: () => A / {Exc} }: A / {Exc} =
  try { prog() } with Exc { def throw(msg) => throw(func(msg)) }

def prependInfo[A] { prog: () => A / {Exc} }: A / {Exc, Info} =
  rethrow { str => info() ++ str } { () => prog() }
```

> "The signature of rethrow is polymorphic in the result type A, but does not abstract over any effects. No effect variables show up in types nor error messages. Yet, it features effect polymorphism and guarantees effect safety."

The paper names the cost in the next sentence: the block "closes over capability info, hiding it in its closure. While this leads to concise signatures, it means we cannot require function parameters to not use certain effects!" The docs add that callers gain a guarantee ("the implementation cannot observe … any effects used by `f`") and implementors lose one: "Calling `f` might have side-effects observable to the user, losing referential transparency … Even though `f` is annotated with the empty effect set, it thus cannot be assumed to be 'pure'." Recovering "this argument is pure" requires a box (§9).

| | Koka (rows) | Effekt (capabilities) |
| --- | --- | --- |
| `map`'s type | `(list<a>, (a) -> e b) -> e list<b>` | `def map[A, B](xs: List[A]) { f: A => B }: List[B]` |
| Effect variables | Inferred, shown in types and errors | None in source |
| Effect encapsulation (an internal handler leaking into a parameter's type) | `<exc,exc,info|e>`; needs `mask` | Does not arise |
| "This argument performs no effect" | Closed row `() -> total a` | Box with an empty capture set: `() => A at {}` |
| Purity of a function with `/ {}` | Means total (if no `div`) | Means "requires nothing from its caller"; it may still close over capabilities |

Since 2025 there is a formal comparison: Tang and Lindley's "Rows and Capabilities as Modal Effects" encodes both System Fε (Koka's core) and System C into one modal calculus Met(X). Two of its stated insights: "we do not need to sacrifice first-class functions to obtain the benefits of the contextual effect polymorphism of Effekt", and "instead of having a built-in form of capabilities which can appear at both term and type levels as in Effekt and Scala, we can simulate it by introducing an effect variable for each argument and wrap the argument into an absolute modality".

## 8. Blocks versus values

Following call-by-push-value, Effekt splits **values** (first-class: numbers, data, boxed blocks) from **computations** (second-class: blocks, objects, regions). Values go in parentheses, computations in braces. **(real, tour "Computations", table)**

| | Values (first-class) | Computations (second-class) |
| --- | --- | --- |
| Term-level | `42`, `"hello"`, `true`, `Cons(1, Nil)`, `box { [A](x: A) => x }` | `{ [A](x: A) => x }`, `new Exception`, `region r`, `unbox exc` |
| Type-level | `Int`, `String`, `List[Int]`, `[A](A) => A at {}` | `[A](A) => A`, `Exception`, `Region` |

A computation can be passed down but not returned, stored in data, or assigned to a variable. Returning one is a type error. **(real, `examples/neg/must_box_block_param.check` and `must_box_resume.check`)**

```text
[error] examples/neg/must_box_block_param.effekt:3:36: Expected a value, but block is a computation. [unbox]
3  def foo { block: (Int) => Unit } = block
                                      ^^^^^

   * help: Use `box block` to pass it as a value.
```

```text
[error] examples/neg/must_box_resume.effekt:6:17: Expected a value, but resume is a computation. [unbox]
6  } with e: exc { resume }
                   ^^^^^^

   * help: Use `box resume` to pass it as a value.
   * help: Did you mean to resume using `resume(...)`?
```

Functions are always applied fully: "There is no currying / uncurrying in Effekt. As we will see, this is important to reason about (side) effects" (docs "Introduction").

## 9. Boxes and capture sets

`box b` turns a block into a value whose type records which capabilities it may use: `σ at C`. `unbox` turns it back, and is only allowed where every capability in `C` is in scope. **(real, ECB §1.3)**

> "Boxing converts a second-class value to a first-class value, reifying the contextual information annotated on the binder into the boxed value's type … To use a boxed block, we have to unbox it. We make sure to only perform this operation when the capabilities are still in scope, which guarantees effect safety. … Conceptually, we treat mentioning capabilities as an effect. In the terminology of call-by-push-value, boxing corresponds to 'thunking' and unboxing corresponds to 'forcing' the effect of mentioning capabilities."

This is the escape check. A capability bound by a handler is **tracked**, so any box that closes over it carries its name, and that type is not well-formed outside the handler. **(real, `examples/neg/lambdas/simpleescape.effekt` and `.check`)**

```effekt
effect Raise(msg: String): Unit
effect Flip(): Bool

def main() = {
  try {
    def block(msg: String): Unit / {} = { do Raise(msg) }
    val f = if (do Flip()) {
      box { block("first") }
    } else {
      box { block("second") }
    }
    f
  } with Raise { msg =>
    println("exception" ++ msg); resume(())
  } with Flip {
    resume(true); resume(false)
  }
  ()
}
```

```text
[error] examples/neg/lambdas/simpleescape.effekt:15:5: Capture Raise escapes through type () => Unit at {Raise} inferred as return type of operation Raise. [wellformedness]
15      println("exception" ++ msg); resume(())
        ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
```

Capture sets also express restrictions. A scheduler that runs two functions in parallel can demand that neither holds any capability. **(real, tour "Captures" and `examples/neg/global_caps_captures.check`)**

```effekt
def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = <>

def globalCapabilities { console: Console } { time: Time }: Unit = {
  def parallel(f: () => Unit at {}, g: () => Unit at {}): Unit = ()
  parallel(
      box { () => () },
      box { () => time.now(); console.myprintln("world!")  } // ERROR Not allowed {time, console}
  )
}
```

```text
[error] examples/neg/global_caps_captures.effekt:12:7: Not allowed {time, console} [typer]
12        box { () => time.now(); console.myprintln("world!")  } // ERROR Not allowed {time, console}
          ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^
```

A block parameter may appear in its own function's return type, a "limited form of term dependent types" (ECB §3.2.3): **(real, ECB)**

```effekt
def repeater { f: () => Unit }: Int => Unit at { f } {
  return box { n => repeat(n) { f } }
}
val repeatTime : Int => Unit at { console, time } = repeater { sayTime }
```

> "By design, block arguments, such as f are always capability polymorphic. In contrast, block definitions, such as sayTime are always capability monomorphic."

**Effects vs captures.** The tour summarizes the two dimensions: "**Effects** express a *requirement* on the context … **Captures** express a *restriction* on where a computation can be used … an effect is an open demand; a capture is a fixed capability." **(real, tour)**

```effekt
effect get(): Int
def effectsVsCaptures() =
  try {
    def closure(): Unit = println(x.get())
    def free(): Unit / {get} = println(do get())

    val boxedClosure = box closure   // () => Unit at {x, io}
    val boxedFree = box free         // () => Unit / {get} at {io}

    try {
      closure() // prints 1
      free()    // prints 2
    } with y: get { resume(2) }
  } with x: get { resume(1) }
```

Compared with Scala 3 capture checking, which shares the idea and two authors (Boruch-Gruszecki, Brachthäuser): Scala tracks a capture set on every type, with subtyping and the universal capability; Effekt tracks captures only on boxed values and keeps them on binders otherwise. The ECB paper: "Unlike their calculus, System C distinguishes between first-class values (where capture is tracked in types) and second-class values (where capture is tracked on binders), improving the ergonomics." See [Scala 3 effects](../scala3/effects.md#capture-checking).

## 10. Built-in resources: `io`, `async`, `global`

No built-in effect can be handled, so none appears in effect sets. `println`'s type is `Unit / {}`; its use of the console shows up only as the capture `io` when the code is boxed. The ECB paper explains the change: "Before this paper, we talked about 'user-defined effects' and 'builtin effects' … After this paper, we understood that there are no builtin effects, but that these are captures / resources that are closed over and thus never can be changed. Consequently, the `Console` effect was removed and replaced by the builtin `io` capability" (website "Language Evolution").

```effekt
// (real, compiler `symbols/builtins.scala`)
val rootCaptures: Map[String, Capture] = Map(
  "io" -> IOCapability.capture,
  "async" -> AsyncCapability.capture,
  "global" -> GlobalCapability.capture
)
```

`io` is console and system I/O, `global` is allocation into the global heap (`ref`, arrays), `async` is capturing the continuation from foreign code. Externs declare their captures, defaulting to `io`; users may declare new resources. **(real, tour "FFI")**

```effekt
extern def now() at io: Int =
  js "Date.now()"

extern interface MyResource
extern resource foo: MyResource
```

A function's capture can be asserted: **(real, `examples/neg/captures.effekt`)**

```effekt
def fn() at {} = println("hello") // ERROR Not allowed {io}
```

## 11. Effect sets as least privilege, and their limit

The capture-set machinery is the closest thing in the studied set to "which effects may this closure perform", computed by the compiler with no annotation. `spawn`'s type shows a practical use: a spawned task may capture only the three global resources, never a local handler or region. **(real, stdlib `io.effekt`)**

```effekt
extern def spawn[T](task: () => T at {io, async, global}) at async: Unit
```

The limit is granularity. `io` covers every system call (file, network, console, process); there is no `io.s3` or per-resource capability unless a library introduces one as an interface and passes it. A library *can* model per-resource authority as user interfaces (the `Files` interface in `io/filesystem` is one, with a handler that delegates to the real filesystem), and then capture sets name each handler instance. For the new language's IAM-from-types goal ([design §11.2](../../design.md#112-iam-from-effect-rows)), an option is capabilities as handler instances indexed by the resource they guard, with the box's capture set as the policy input; Effekt shows the type machinery, not the policy derivation.

## 12. Bidirectional effects

An operation may itself require effects, which are raised *at the call site* of the operation from inside the handler. This is "bidirectional control flow" (Zhang, Salvaneschi, Myers, OOPSLA 2020). **(real, docs "Bidirectional Effects")**

```effekt
effect exc(msg: String): Nothing

interface Config {
  def port(): Int / { exc }
}

def noConfig { prog: => Unit / Config }: Unit / {} = try {
  prog()
} with Config {
  def port() = resume { do exc("No port configured.") }
}

def user2(): Unit / { Config } = try {
  println(do port())
} with exc { msg => println(msg) }
```

The handler resumes with a *block* (`resume { … }`) that runs at the `do port()` site, so `noConfig` itself requires nothing. Without the `/ { exc }` on `port`, the exception would be raised at the handler and `noConfig`'s type would become `Unit / { exc }`. This interacts badly with escaping resumptions today (§21).

## 13. Local state: `var`, regions, `ref`

`var` is mutable local state allocated on the stack; it interacts with multi-shot resumption by **backtracking** when declared inside the handled computation and **persisting** when declared outside it. **(real, tour "Regions")**

```effekt
interface Amb { def flip(): Bool }

def allChoices { prog: () => Unit / Amb }: Unit = {
  try { prog() }
  with Amb {
    def flip() = {
      resume(true); resume(false)
    }
  }
}

def example1() = {
  var x = 1
  allChoices {
    if (do flip()) { x = 2 }
    println(x)
  }
}   // prints 2, 2: x lives outside the handler, changes carry over

def example2() = {
  allChoices {
    var x = 1
    if (do flip()) { x = 2 }
    println(x)
  }
}   // prints 2, 1: x is captured with the continuation and restored
```

> "This is because the state (like mutable variables) is allocated on the stack, and thus, the captured continuation includes the initial state of `x` and is therefore restored when resumed."

Every `var` lives in a **region**; a region can be named and passed as a second-class value, and closures over its variables carry the region in their capture set. **(real, tour "Regions")**

```effekt
def exampleProgram {r: Region} = {
  var x in r = 1
  if (do flip()) { x = 2 }
  println(x)
}

def example1Region() =
  region r {
    allChoices {
      exampleProgram {r}
    }
  }
```

The ECB paper gives the typing (Fig. 4: `region { f => s }` binds a tracked `Reg` capability; `new b(e)` allocates a `Ref[τ]` in it) and the motivation: "references that are used in a second-class way, and therefore naturally follow a stack discipline, do not need any special precautions to prevent them from escaping. It is only when we want to return a reference, or a closure that uses it, that the region becomes visible in the type. We believe that even for languages without effect handlers this design for region-based resource management would be worth investigating."

Escaping a variable through a box is rejected. **(real, `examples/neg/lambdas/localstate.check`)**

```text
[error] examples/neg/lambdas/localstate.effekt:5:17: Capture x escapes through type () => Unit at {x, y, io} inferred as return type of local. [wellformedness]
5    def local() = {
                   ^
```

For state that must outlive every scope, the `ref` module allocates in the global heap, captured as `global`. **(real, tour)**

```effekt
import ref

def example5() = {
  val x = ref(1)
  val closure = box { () => x.get }
  closure
}
```

Koka's analogue is `var` (second-class, handler-aware) plus `ref`/`run` with heap-indexed types ([Koka effects](../koka/effects.md#9-local-state-var-ref-sth-and-run)). Effekt reuses capture sets for both regions and handlers; Koka uses rank-2 heap types.

## 14. Errors

There are no exceptions in the language. The stdlib's `Exception[E]` is an interface, handled by library functions; `panic` is an uncatchable abort. **(real, stdlib `exception.effekt`)**

```effekt
interface Exception[E] {
  def raise(exception: E, msg: String): Nothing
}

def panicOn[E, T] { prog: => T / Exception[E] }: T =
  try { prog() } with Exception[E] { def raise(exception: E, msg: String) = panic(msg) }

/**
 * Runs the finalizer and rethrows E
 */
def finalize[E, T] { finalizer: => Unit } { prog: => T / Exception[E] }: T / Exception[E] =
  try { val res = prog(); finalizer(); res } with Exception[E] {
    def raise(exception: E, msg: String) = { finalizer(); do raise(exception, msg) }
  }

record on[E]()   // a proxy value to enable partial type application: with on[MissingValue].ignore
```

Typical use, reading a file. **(real, stdlib `io/filesystem.effekt`)**

```effekt
def readFile(path: String): String / Exception[IOError] = {
  val file = openForReading(path);
  with on[IOError].finalize { close(file) }
  …
}
```

Errors are distinguished by type argument: `Exception[IOError]` and `Exception[WrongFormat]` are different effects. `panic` on LLVM prints and calls `exit(1)`; on JS it throws. `finalize` only intercepts `Exception[E]` of the one `E`; a `panic`, another effect that aborts, or a resumption that is never resumed skips it (§15).

## 15. Resources and finalization

There is no `finally`, no destructor and no `defer` on `main` (v0.89). A resource is released by a handler that wraps it, as `finalize` above does for one exception type. The gap this leaves (an abort by an unrelated effect, or a continuation captured and never resumed, skips the release; a continuation resumed twice runs it twice) is the subject of "Dynamic Wind for Effect Handlers" (Voigt, Schuster, Brachthäuser, OOPSLA 2025), which adds `on suspend` / `on resume` / finalization clauses to handlers. Its abstract: "the behavior of capturing and resuming continuations in the pre- or postlude is well-defined and respects resource bracketing. We demonstrate how these features can be used to express backtracking of external state and finalization of external resources." **(real, paper artifact `examples/section-2-parser.effekt`, a patched compiler)**

```effekt
def feedArray[R](input: Array[Char]) { reader: () => R / read }: R = {
  val position = ref(0)
  try {
    reader()
  } with read { () =>
    val current = position.get()
    if (current < input.size) {
      position.set(current + 1)
      resume(input.unsafeGet(current))
    } else {
      resume('\u0')
    }
  } on suspend {
    // save position in continuation
    position.get()
  } on resume { p =>
    // restore position from continuation
    position.set(p)
  }
}
```

The artifact claims "little to no overhead" on the JS backend. The clauses are **not** in the compiler's lexer or parser on `main` at `7a76a63` (no `suspend` keyword; grep of `Lexer.scala`/`Parser.scala`), so this is research, not the shipped language.

On the I/O side, the stdlib made file and socket handles **generational** in v0.85.0: a handle is a slot plus the generation the slot had when opened, so a use after `close` returns `EBADF` instead of touching a reused descriptor. **(real, stdlib `io.effekt`)**

```js
// Files, connections and listeners are generational handles into a single table of open I/O resources,
// as on the LLVM backend (see `io.c`): a slot of the table, and the generation which the slot had when it was opened.
// Closing a resource starts the next generation of its slot, so its handles no longer match.
// This is a sort-of cheap way to recover at least some safety :)
```

## 16. Async and concurrency

I/O is direct-style: "Effekt establishes the principle of _direct-style IO first_" (tour "IO"). An extern marked `at async` captures the continuation and returns to the event loop; ordinary code calling it is not coloured. Concurrency is cooperative tasks on one thread, with promises built from a `Ref` and signals. **(real, tour "IO")**

```effekt
def swapConcurrently() = {
  val p1 = promise(box { swap("test1.txt", "test2.txt") })
  val p2 = promise(box { swap("test3.txt", "test4.txt") })
  p1.await;
  p2.await
}
```

```effekt
// (real, stdlib io/promise.effekt)
def promise[T](task: () => T at {io, async, global}): Promise[T] = {
  val p = promise::make();
  spawn(box { p.resolve(task()) });
  return p
}
```

The capture restriction `at {io, async, global}` means every effect a task uses must be handled inside it, which the tour shows by putting `with on[IOError].panic;` at the top of each task body. On JS, `spawn` uses `setTimeout`; on LLVM, `c_yield` schedules on a libuv loop (`libraries/llvm/io.c`). There are no threads, no atomics, and no data-race question: the LLVM runtime's reference counts are plain loads and stores. Cancellation is not a language concept; a task is abandoned by never resuming it. The capability-passing reading makes `async` look like Koka's (an effect in a library), but in Effekt it is a resource captured by foreign functions, not a handler the user can replace.

## 17. Effects and linearity

Effekt has no linear or affine types. Every continuation may be resumed many times, so a value captured by a continuation (a socket, a file handle, a channel) may be used once per resumption. Tang, Hillerström, Lindley and Morris (POPL 2024) list Effekt among "research programming languages with multi-shot handlers" and show the soundness bug this causes when a language also has linear types (Links' session-typed channels, where a multi-shot `Choose` sent two integers on a channel typed `!Int.!String.End` and crashed the receiver). Their fix is **control-flow linearity**: an operation's type records whether its continuation may be resumed more than once, and a linear value may not be captured by a continuation that can be. Effekt neither has the bug (no linear types) nor the protection (resources may be duplicated by resumption). For the new language's [open question 21](../../design.md#open-question-21-linearity), this is the cost to price: multi-shot handlers plus linear capabilities need control-flow linearity in the types.

## 18. How handler overhead is removed

The compilation strategy has changed three times; each step is a paper.

| Period | Strategy | Paper |
| --- | --- | --- |
| Scala library (2017–2020) | Monad for multi-prompt delimited control; capabilities passed explicitly | JFP 2020 |
| Language ≤ v0.3.0 | Capability-passing (λCap) → **iterated CPS**; with a restricted type system, staging guarantees "no abstractions or applications related to effect handlers occur in the translated program" | ICFP 2020 |
| ≤ v0.3.0 | **Lift inference**: translate to a region calculus with explicit subregion evidence, then iterated CPS to System F, compiled by MLton; "evidence monomorphization … handlers are specialized to the stack shape they are used in" | PLDI 2022 (typed CPS without runtime labels), OOPSLA 2023 |
| v0.4.0 onward | Core → CPS IR → JavaScript / Chez (`chez-cps`); Core → Chez with `call/cc` or a monad; Core → **Machine** IR → LLVM with segmented stacks and stable prompts | ICFP 2025 (LLVM) |

The website records why the MLton pipeline was dropped: "the pipeline was quite involved (we published three papers about it), System F requires higher-rank polymorphism which is not supported by MLton, we only supported System Xi, but not System C (first-class functions were missing in their full generality)" and "The LLVM backend is a substitute for the MLton backend, but at the point of writing still significantly slower."

What the current compiler does to handlers, from the 2025–2026 release notes and source:

| Optimization | What it removes | Where |
| --- | --- | --- |
| Inlining and normalization in Core | Handlers whose body and clauses are visible collapse to direct calls | `core/optimizer` |
| Tail-resumptive analysis | A clause ending in `resume(e)` runs in place, no continuation capture | v0.50.0 fix, v0.80.0 "Optimize both tail resumptions and tail aborts, eliminate unobservable delimiter-likes" |
| Static resumptions | Resumptions known at compile time | v0.82.0 |
| Contification | Local continuations become jumps | v0.85.0 "Replace DirectStyle by Contification" |
| Capabilities "transparent" | Capability objects erased in Core translation | v0.82.0 |
| Monomorphization, lambda-set specialization, arity raising | Uniform representation and indirect calls | v0.77.0, v0.83.0, v0.84.0; OOPSLA 2025 |

The LLVM runtime makes one-shot capture and resume constant time: `shift` unlinks the stacks above the prompt and returns them as a resumption; `resume` relinks them, copying only if the resumption's count shows it is shared. **(real, `libraries/llvm/rts.ll`, abridged)**

```llvm
define private {%Stack, %StackPointer} @resume(%Stack %stack, %StackPointer %stackPointer, %Resumption %resumption) {
    %oldStack = call %Stack @saveStackPointer(%Stack %stack, %StackPointer %stackPointer)
    %uniqueResumption = call %Resumption @uniqueStack(%Resumption %resumption)
    ...
```

The ICFP 2025 abstract: "By building on garbage-free reference counting and associating stacks with stable prompts, our approach enables constant-time continuation capture and resumption when resumed exactly once, as well as constant-time state access. Nevertheless, we also support multiple resumptions by copying stacks when necessary." Koka's approach is different: no stack switching, continuations built from heap closures during unwinding ([Koka effects](../koka/effects.md#13-how-handlers-compile-evidence-passing)).

## 19. Performance evidence

| Claim | Source | How far to trust it |
| --- | --- | --- |
| Effekt (MLton backend, now removed) vs Eff, OCaml 5, Koka on the community suite: e.g. Parsing (20k) 88.6 ms vs Koka 3220.4 ms; Countdown 44.5 vs Koka 1598.0; Fibonacci 1335.4 vs Eff 1093.6 (Effekt slowest of the four there) | OOPSLA 2023 artifact `results-paper.md` (ps-tuebingen/oopsla-2023-liftinference-artifact) | Authors' own benchmarks, 2023, a backend that no longer exists; Koka was a 2023 version |
| LLVM backend "achieves competitive performance and the increased expressiveness only comes with limited overhead" | ICFP 2025 abstract | The paper's tables were not accessible (ACM blocked); not verified |
| Iterator, Parsing and Handler Sieve gain from "tail resumption optimisation and fast direct access to local mutable references" | ICFP 2025 §5, via a search summary | Secondary; not verified |
| Finalization clauses add "little to no overhead" on JS | OOPSLA 2025 artifact README | Authors' claim, JS backend only |
| Monthly per-backend timings (are-we-fast-yet, effect-handlers-bench, nofib) | github.com/effekt-lang/effekt-plots `data/backends/*.json` | Raw numbers, units not documented in the file; some entries (countdown: 176) are evidently optimized away |
| Tracing JIT (RPython) for Effekt bytecode, compared to mainstream implementations | OOPSLA 2025 "Tracing Just-in-Time Compilation for Effects and Handlers" | Research prototype, not the shipped compiler; tables not read |

## 20. Comparison with Koka and Scala 3

| | Effekt | Koka | Scala 3 capture checking |
| --- | --- | --- | --- |
| What an effect type says | Capabilities required from the caller | What the function does | Which capabilities a value retains |
| Handler binding | Lexical (capability passing) | Dynamic (evidence vector), `mask` to skip | Lexical (capabilities are values) |
| Effect polymorphism | Contextual via second-class blocks; no variables | Row variables, inferred | Through `=>` (impure function) and capture-set variables |
| First-class functions | `box`, capture set in the type | Always first-class | Always first-class; capture set on every type |
| Multi-shot | Yes, no restriction | Yes (`ctl`) | No (no handlers; Gears async is one-shot) |
| Built-in I/O | Resources (`io`, `global`, `async`) in capture sets only | Effects in rows (`console`, `net`, `fsys`) | Capabilities (`IO` classes) |
| Linear resources vs resumption | Not tracked | Not tracked | n/a |
| Soundness proof | System C in Coq (progress, preservation, effect safety) | Paper proofs (POPL 2017, ICFP 2020/2021) | CC<:□ paper proofs; implementation experimental |
| Status | Research, weekly 0.x releases | Research, "not quite ready for production" | Experimental language import |

## 21. Known holes and gaps

| Issue | State (2026-12-20) | Source |
| --- | --- | --- |
| **Resumption leaks a local handler through bidirectional or higher-order operations**: `resume`'s block parameter is typed as an arbitrary computation, so a handler installed inside a clause can be captured by the resumption without appearing in its capture set; boxing the resumption and calling it outside gives `Prompt not found` at run time | Open | [effekt#1176](https://github.com/effekt-lang/effekt/issues/1176): "It seems that I've broken effect safety…" |
| Capture-set inference for continuations: "we might have gathered cyclic constraints that would require fixed point computation to be solved … we leave solving the constraints in the general case to future work" | Paper statement (2022); status in the current Typer not verified | ECB §5.3 |
| Extern captures are trusted annotations; v0.85.0 "Fix dishonest captures of ByteArray/String conversions" shows mistakes in the stdlib | By design | Release notes |
| Re-entrant resumption on LLVM panics at run time | By design (ICFP 2025 §6) | `panic.c` |
| Earlier soundness bugs in capture checking (#50 "Undetected escaping capability", #362 "Soundness Bug with Capture", #365) | Closed | GitHub issues |

## 22. Ideas to take (options)

| Idea | What it buys | Cost |
| --- | --- | --- |
| Lexical handlers by capability passing | No accidental handling; no run-time handler search; multiple instances of one effect are just two names | Handlers are no longer found by type alone; every use site needs a capability in scope (inferred in Effekt) |
| Second-class functions by default, `box` to make them values | Effect polymorphism with no effect variables in signatures or errors | Two universes of functions; no currying; returning a closure needs a box and shows its captures |
| Capture sets on boxed values | A checked statement of what a closure may touch (`at {}` = pure; `at {io, async, global}` = only global resources); a natural input for "a closure shipped to another runtime may not capture a live handler" ([design §8.2](../../design.md#82-closure-serialization)) | Capture-set inference with continuations is not fully algorithmic (ECB §5.3); an open soundness bug (#1176) |
| Built-in I/O as unhandleable resources, user effects as interfaces | Clean split between "real world" and "replaceable" effects | Coarse resources (`io`) are too coarse for IAM; per-resource authority must be a library interface |
| Regions for local mutable state, visible only when it escapes | Stack-allocated state, backtracking under multi-shot, no region annotations in ordinary code | Regions are second-class; data structures cannot hold a region's variables without a box |
| Segmented stacks with stable prompts and copy-on-shared resumption (LLVM) | Constant-time one-shot capture/resume, multi-shot when needed | Re-entrant resumption is a run-time panic; native target only |
| Typed string interpolation as an effect (`write`/`splice[A]`) | Embedded languages (SQL, HTML) checked by the handler's types ([metaprogramming](metaprogramming.md#string-interpolation-as-effects)) | Only the splice types are checked, not the template's grammar |

## 23. Ideas to leave, or to handle differently (options)

- **Unrestricted multi-shot.** Effekt marks no operation as one-shot, so resources captured by a continuation are duplicated silently and the LLVM backend must check counts at run time. An option is one-shot by default with an explicit multi-shot kind, plus control-flow linearity if linear capabilities exist (POPL 2024) — [open question 11](../../design.md#open-question-11-continuations).
- **No finalization in the shipped language.** `finalize` covers one exception type; dynamic wind exists only in a research branch. An infrastructure language needs bracket semantics that hold under abort, never-resumed and twice-resumed continuations.
- **Single-threaded runtime.** Effekt avoids every concurrency question by having no threads; a native target that runs Workers or Lambdas concurrently does not have that luxury.
- **Effect sets as requirements, not behaviour.** `/ {}` does not mean pure. A verifier that treats `/ {}` as "no observable effect" would be wrong; purity must be read from a capture set `at {}`.

## 24. Questions it raises

1. **Rows or capabilities for Layers?** Effekt's capabilities are exactly "a service passed by the context". Is a Layer a handler instance (a capability) whose construction is a block that needs other capabilities? Met(X) suggests both encodings can coexist in one calculus.
2. **IAM from capture sets.** If a shipped closure's capture set lists handler instances indexed by resource (`bucket: S3[Photos]`), is the policy the union of the operations of those instances? What replaces Effekt's single `io`?
3. **Second-class by default in a dependently typed language.** Dependent types want functions as ordinary values (in types, in proofs). Can blocks be second-class at run time but first-class in the logic?
4. **One semantics, two dispatchers.** Capability passing gives static dispatch when the handler is known and dynamic dispatch otherwise, with no change in meaning ([design §7.4](../../design.md#74-dispatch)).

## Sources

All read 2026-12-20.

- Compiler repository, shallow clone of `main` at `7a76a63c9ad6d9ec516271c32644aa0a26d5207f` (2026-12-17): <https://github.com/effekt-lang/effekt>. Read in full: `examples/tour/*.effekt.md` (the language tour); `libraries/common/effekt.effekt` (parts on control, splices, C types, `repr`), `exception.effekt`, `io.effekt`, `io/promise.effekt`, `io/filesystem.effekt`, `ref.effekt` (head), `test.effekt` (signatures); `libraries/llvm/rts.ll`, `panic.c`; `libraries/js/effekt_runtime.js`; `effekt/shared/src/main/scala/effekt/symbols/builtins.scala`; negative tests and `.check` files under `examples/neg/` (`captures*`, `lambdas/*`, `must_box_*`, `unhandled_under_handler`, `global_caps_captures`, `capabilities/*`); positive tests `effectalias`, `resume_after_handler`, `exists`, `higher_rank_polymorphism`, `string_interpolation`.
- Website repository at `f2aae13` (2026-12-15): <https://github.com/effekt-lang/effekt-website>. Read in full: `docs/index.md`, `docs/getting-started.md`, `docs/concepts/*.md` (effect handlers, effect safety, effect polymorphism, bidirectional), `docs/implementation.md`, `docs/implementation/lift-inference.md`, `docs/evolution.md`, `publications.md`, `_examples/*.md` (regions, second-class regions, async, named handlers, polymorphism, stacktraces, comefrom, choreo head).
- GitHub releases v0.1.13–v0.89.0 (2020–2026), every release body for 2025–2026 read: <https://github.com/effekt-lang/effekt/releases>.
- Issue [#1176](https://github.com/effekt-lang/effekt/issues/1176) (open soundness bug), search results for #50, #362, #365.
- Papers read in full: Brachthäuser, Schuster, Lee, Boruch-Gruszecki, *Effects, Capabilities, and Boxes*, OOPSLA 2022 (PDF from the artifact repository <https://github.com/se-tuebingen/oopsla-2022-artifact>); Tang, Hillerström, Lindley, Morris, *Soundly Handling Linearity*, POPL 2024 (<https://arxiv.org/abs/2307.09383>); Tang, Lindley, *Rows and Capabilities as Modal Effects* (draft July 2025, <https://homepages.inf.ed.ac.uk/slindley/papers/met-encodings-draft-july2025.pdf>, also arXiv 2507.10301); Brachthäuser, Schuster, Ostermann, *Effekt: Capability-passing style for type- and effect-safe, extensible effect handlers in Scala*, JFP 2020 (Cambridge open access), §1–2 read closely.
- Papers known only from abstracts (Semantic Scholar API) and the website's evolution page, because ACM and the Tübingen servers were unreachable from this machine: *Effects as Capabilities* (OOPSLA 2020); *Compiling Effect Handlers in Capability-Passing Style* (ICFP 2020); *A Typed Continuation-Passing Translation for Lexical Effect Handlers* (PLDI 2022); *From Capabilities to Regions* (OOPSLA 2023); *Multiple Resumptions and Local Mutable State, Directly* (ICFP 2025); *Dynamic Wind for Effect Handlers*, *The Simple Essence of Monomorphization*, *The Simple Essence of Overloading*, *Tracing JIT Compilation for Effects and Handlers* (all OOPSLA 2025); *Lexical Effect Handlers, Directly* (Lexa, OOPSLA 2024) and *Virtualizing Continuations* (Lexa, PLDI 2026).
- Artifacts: <https://github.com/se-tuebingen/oopsla-2025-artifact-finalizers> (README, `examples/section-2-parser.effekt`); OOPSLA 2023 lift-inference artifact `results-paper.md` (<https://github.com/ps-tuebingen/oopsla-2023-liftinference-artifact>); <https://github.com/effekt-lang/effekt-plots> (`data/backends/202612.json`).
- Koka and Scala 3 pages in this repository: [Koka effects](../koka/effects.md), [Scala 3 effects](../scala3/effects.md).
- Not read: the ESOP 2022 regions paper (Springer PDF returned HTML), the full text of the 2020/2023/2025 compilation papers.
