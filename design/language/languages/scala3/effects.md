# Scala 3: capabilities as effects

Scala 3 has no effect rows. Its experimental capture checker tracks which capabilities a value may retain, and effects follow from which capabilities a closure holds. The arrow syntax, subcapturing, tunneling and the mutation/separation rules are on [type-system.md](type-system.md#capture-checking-and-ownership). This page covers how capture checking is used: escape checking, capability classes, checked exceptions, the Caprese direction, safe mode, and the comparison with our `cap` kind and rows.

Code is quoted or adapted from the Scala 3 reference (3.10.1 / `main`).

---

## Capture checking

Enabled by `import language.experimental.captureChecking`. A type `T^{c₁,…,cₙ}` is a `T` that may retain capabilities `c₁…cₙ`; `T^` means `T^{any}`.

**Syntax note:** the universal capability is spelled `any` in the 3.10 reference and on `main`. It was `cap` in earlier releases, and older papers and blog posts still use `cap`. The rename (#24923) merged the day before 3.8.0 was tagged, so whether 3.8.x already uses `any` is unverified; 3.9.0 and later do, and `caps.cap` is still accepted "for a limited time" (#25076; [memory](memory.md#sources)).

```scala
import language.experimental.captureChecking

def usingLogFile[T](op: FileOutputStream^ => T): T =
  val f = FileOutputStream("log"); val r = op(f); f.close(); r

val later = usingLogFile { f => () => f.write(0) }
//  Found:    (f: FileOutputStream^'s1) ->'s2 () ->{f} Unit
//  Required: FileOutputStream^ => () ->'s3 Unit
//  Note that capability f cannot be included in outer capture set 's3.

val xs = usingLogFile { f => List(1, 2, 3).map { x => f.write(x); x * x } }   // ok: strict
```

## Capability classes, `uses`, classifiers

Classes can be declared capabilities, objects and classes declare the global capabilities they use, and classifiers group capabilities so a signature can keep or exclude a kind.

```scala
class FileSystem extends caps.SharedCapability     // every FileSystem is tracked as FileSystem^
class Logger(using fs: FileSystem):                 // Logger(using xfs): Logger^{xfs}
  def log(s: String) = ()

object SimpleLogger uses Console:                   // global capabilities are declared
  def log(str: String) = Console.out.println(str)

class D() uses out initially, out:                  // used during init, and retained
  val str = { out.println("init"); "abc" }

trait Control extends SharedCapability, Classifier  // predefined: CanThrow, Label, Async are Control
object Try:
  def apply[T](body: => T): Try[T]^{body.only[Control]} = ???   // keep only control capabilities
def runOnNewThread[T](body: () ->{any.except[Control]} T): T = ???   // anything but stack-bound control
```

Hierarchy: `Capability` splits into `SharedCapability` (with classifier `Control`) and `ExclusiveCapability` (with classifier `Unscoped`). `Unscoped` capabilities, such as a `Ref` cell, may escape the scope they were created in. A `Mutable` is `Stateful` and `Unscoped`.

## Checked exceptions: `CanThrow`

`throws` is sugar for a `CanThrow` context parameter that `try` provides.

```scala
import language.experimental.saferExceptions
class LimitExceeded extends Exception
def f(x: Double): Double throws LimitExceeded =        // = (using CanThrow[LimitExceeded])
  if x < limit then x * x else throw LimitExceeded()

try xs.map(f).sum                                       // `try` provides an erased CanThrow
catch case ex: LimitExceeded => -1                      // map needs no `throws` parameter

def escaped(xs: Double*): (() => Double) throws LimitExceeded =
  try () => xs.map(f).sum catch case _: LimitExceeded => () => -1   // rejected under captureChecking
```

`CanThrow` is `erased` and `Control`. A `try` cannot return a value that captures the capabilities it created. `import unsafeExceptions.canThrowAny` turns the whole discipline off.

## The direction: Caprese, concurrency, access control

The Caprese programme (Odersky et al.) aims to express effects as tracked capabilities, which gives effect polymorphism for free. Its examples are checked exceptions, async through Gears' `Async` (`Control`), regions, mutation and its aliasing, and labels for delimited control. Capability polymorphism goes further: `class Source[X^]`, `def collect[T, C^](fs: Set[Future[T]^{C}])`, capability members `type Cap^ <: {ui, log}`, and bounded capability parameters for access control:

```scala
def runSecure[C^ <: {trusted}](block: () ->{C} Unit): Unit   // only `trusted`-derived capabilities
```

## Safe mode

`import language.experimental.safe` (newest) bans unchecked casts, `caps.unsafe`, `@unchecked`, and runtime reflection. It forces full capture and mutation tracking and lets code reach only globals that are themselves safe or `@assumeSafe`. It is aimed at agent-generated code (the TACIT project). Exceptions are not tracked there and are contained at run time with `Try`.

```scala
import language.experimental.safe
```

## Capture checking vs our `cap` kind and rows

| Capture checking | Our `cap` kind and effect rows ([§5.1](../../design.md#51-three-kinds-of-runtime-thing), [§7.1](../../design.md#71-rows)) |
| --- | --- |
| Capabilities are values; effects are implied by which values a closure holds | Effects are declared operations (`needs {…}`) handled by handlers |
| Effect polymorphism through `=>` and tunneling | Row polymorphism |
| `runOnNewThread(body: () ->{any.except[Control]} T)` | "A closure shipped to another runtime may not capture a `cap`" |
| `uses` on classes and objects for global capabilities | IAM: what a deployed function may touch |
| `.rd` vs full, `update`, `consume`, `fresh` | Read/write split of grants; in-place updates of unique values ([§12](../../design.md#12-memory-model)) |
| Escape hatches: `caps.unsafe`, `@untrackedCaptures`, `@assumeSafe` | One trust boundary, `extern` |
| Separate phase after typing; inferred capture-set variables | Must be part of the kernel's types if verdicts depend on it |

---

## Scorecard

| Mechanism | Strength | Cost |
| --- | --- | --- |
| Capture checking | Effects as capabilities, effect polymorphism nearly free | Experimental, separate phase, `any`/`fresh`/levels subtle; syntax still moving |

## What we take

- **Capture checking as the precedent for the `cap` kind.** `any.except[Control]` and `uses` clauses are close to "a shipped closure captures no live handler", and to "a deployed function declares what it touches". Read-only vs full capabilities give a read/write split of grants.

## What we leave

- Capture sets inferred in a separate phase after typing. If verdicts depend on capabilities, the kernel has to check them.

---

## Sources

Read on 2026-12-20 from `scala/scala3` `main` (`docs/_docs/reference/**`), the nightly of the reference published for 3.10.1. Pages marked † return 404 on the published site.

- experimental/capture-checking: [overview](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/overview.html), [basics](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/basics.html), [classes](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/classes.html), [polymorphism](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/polymorphism.html), [advanced](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/advanced.html), [scoped-capabilities](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/scoped-capabilities.html), [classifiers](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/classifiers.html), [checked-exceptions](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/checked-exceptions.html), [mutability](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/mutability.html), [separation-checking](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/separation-checking.html), [safe](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/safe.html), [how-to-use](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/how-to-use.html), [internals](https://docs.scala-lang.org/scala3/reference/experimental/capture-checking/internals.html), cc†
- experimental: [canthrow](https://docs.scala-lang.org/scala3/reference/experimental/canthrow.html), [purefuns](https://docs.scala-lang.org/scala3/reference/experimental/purefuns.html)
- Paper: Odersky et al., *Safer exceptions for Scala* (Scala Symposium 2021, https://infoscience.epfl.ch/record/290885)
- Not accessible as content: `docs.scala-lang.org/scala3/reference/experimental/cc.html` (a redirect stub) and the published capture-checking index (a table of contents only). Both were read from source instead.
