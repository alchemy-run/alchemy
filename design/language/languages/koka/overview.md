# Koka

> A strict functional language in which every function's type lists the effects it may perform, and in which exceptions, state, generators, backtracking and async are all user-definable **effect handlers**. It compiles to C with compiler-inserted reference counting (no garbage collector) that reuses memory in place.

Daan Leijen, Microsoft Research (with Anton Lorenzen, Ningning Xie, Tim Whiting and others) · v1 in 2012; latest release **v3.2.9** (September 2026), `master` reads 3.3.0-dev · native code via C, WebAssembly via Emscripten, JavaScript · a research language: "_not quite ready for production use_" (README), no package manager.

Snippets are **(real)** when copied or lightly abridged from a cited source, and **(sketch)** when written for this page and not compiled. "Book" is the Koka book (<https://koka-lang.github.io/koka/doc/book.html>), whose sources are `doc/spec/*.kk.md` in the repository.

## The pitch in one program

Two user-defined effects, functions that use them, and handlers that give them meaning. One handler resumes the rest of the computation twice. **(sketch, assembled from the book's "Resuming more than once" and "Return Operations" examples)**

```koka
effect ctl choice() : bool               // an operation; a handler decides what it returns
effect raise
  ctl raise( msg : string ) : a          // never needs to return: any result type

fun xor() : choice bool                  // the type says: calls choice, nothing else
  val p = choice()
  val q = choice()
  if p then !q else q

fun safe-div( x : int, y : int ) : raise int
  if y == 0 then raise("divide by zero") else x / y

fun choice-all( action : () -> <choice|e> a ) : e list<a>   // removes `choice` from the row
  with handler
    return(x)    [x]
    ctl choice() resume(False) ++ resume(True)               // run the rest twice
  action()

fun raise-maybe( action : () -> <raise|e> a ) : e maybe<a>  // removes `raise` from the row
  with handler
    return(x)      Just(x)
    ctl raise(msg) Nothing                                   // never resumes: an exception
  action()

fun main() : console ()
  println( choice-all(xor) )             // [False,True,True,False]
  println( raise-maybe{ safe-div(10,0) } ) // Nothing
  with ctl choice() resume(True)         // a third meaning for the same xor
  println( xor() )                       // False
```

`xor` never says how a choice is made: `choice-all` explores both branches by resuming its continuation twice, and the last handler always answers `True`. The effect row (`<choice|e>`) is inferred, threaded through `choice-all` by row polymorphism, and checked: delete one of the handlers in `main` and its annotation `console` is rejected with "effects do not match". All three handlers compile to plain C without stack switching, and the lists are freed by reference counting the moment they are last used.

## What makes it different

### Every function type says what the function may do

An effect row sits between the arguments and the result. It is inferred; `total` means no effect at all. **(real, book "Effect types")**

```koka
fun square1( x : int ) : total int   { x*x }
fun square2( x : int ) : console int { println( "a not so secret side-effect" ); x*x }
fun square3( x : int ) : div int     { x * square3( x ) }   // div: may not terminate
fun square4( x : int ) : exn int     { throw( "oops" ); x*x }

// a higher-order function's effect is whatever its argument does (row polymorphism)
map : (xs : list<a>, f : (a) -> e b) -> e list<b>
```

Non-termination (`div`), heap state (`st<h>`), exceptions and I/O all live in the same row. The newcomer surprise: the book's own `fib` is typed `div int` because the termination checker only sees direct structural recursion ([type-system](type-system.md#8-divergence-in-the-types)).

### Exceptions, state and iterators are handlers, not built-ins

`exn` is an ordinary effect whose single operation never resumes; `try` is a library function. **(real, stdlib `std/core/exn.kk`, abridged)**

```koka
pub effect exn
  final ctl throw-exn( exn : exception ) : a

pub fun handle/try( hndl: exception -> e a, action : () -> <exn|e> a ) : e a
  with final ctl throw-exn(exn) hndl(exn)
  action()
```

Composition order decides semantics: wrapping state outside an exception handler keeps state after a throw, inside makes it transactional. **(real, book "Combining Handlers")**

```koka
fun state-raise(init) : div (maybe<int>,int)   // state survives the exception
  with pstate(init)
  with raise-maybe
  no-odds()

fun raise-state(init) : div maybe<(int,int)>   // state lost on exception
  with raise-maybe
  with pstate(init)
  no-odds()
```

### Operations declare how much control they need, and pay only for that

`val` (a constant), `fun` (resumes once, in tail position) and `ctl` (may resume zero or many times). A `fun` operation runs "very similar to virtual method calls" (book); only `ctl` builds a continuation. **(real, book)**

```koka
effect ask<a>
  fun ask() : a                      // every handler must be tail-resumptive

effect val width : int               // dynamically bound value

linear effect state<s>               // statically one-shot: skips the monadic translation entirely
  fun get() : s
  fun put(x : s) : ()
```

Handling a `linear effect` operation with `ctl` is rejected: **(real, `test/algeff/wrong/linear1.kk.out`)** `type error: operation put needs to be linear but is handled in a non-linear way (as 'ctl')`.

### No garbage collector: Perceus reference counting with in-place reuse

The compiler inserts increments and decrements so each object is freed at its last use, and pairs each `match` with a same-size allocation so a unique cell is overwritten instead of reallocated. **(sketch, comments on the book's `map`)**

```koka
fun map( xs : list<a>, f : a -> e b ) : e list<b>
  match xs
    Cons(x,xx) -> Cons( f(x), map(xx,f) )   // xs unique at run time? reuse its cell in place
    Nil        -> Nil                       // otherwise copy; the types do not change
```

What it costs you is invisible: one extra reference makes the same code copy. **(real, `samples/learn/fip.kk`)**

```koka
pub fun example-bad()
  val xs = list(1,5)
  val ys = rev(xs)        // `xs` gets copied as it used later on for its `length`
  val n  = xs.length      // if we would swap the `ys` and `n` definitions we would avoid a copy of `xs`
  (ys,n).println
```

On the authors' allocation-heavy benchmarks this is close to C++ (red-black tree insertion "within 10%" of `std::map`, Perceus PLDI 2021) ([memory](memory.md#16-performance-evidence)).

### "Functional but in-place", checked by the compiler

`fip` asks the compiler to check that, if the arguments are unique at run time, the function allocates nothing and uses constant stack. **(real, `samples/learn/fip.kk`)**

```koka
fip fun rev-acc( xs : list<a>, acc : list<a> ) : list<a>
  match xs
    Cons(x,xx) -> rev-acc(xx, Cons(x,acc))   // the matched Cons cell becomes the new Cons
    Nil        -> acc

fip(1) fun insert( t : tree<int>, k : int ) : tree<int>   // at most one allocation
  match t
    Bin(l,x,r) -> if (x==k) then Bin(l,k,r)
                  elif (x < k) then Bin(l,x,insert(r,k))
                  else Bin(insert(l,k),x,r)
    Tip        -> Bin(Tip,k,Tip)
```

A violation is a warning, not an error, for example `the variable x is used multiple times (causing sharing and preventing reuse)` (`src/Core/CheckFBIP.hs`).

### Control structures are ordinary functions

Braces suspend (`{ e }` is `fn(){ e }`), trailing lambdas follow a call, dot is first-argument call syntax, and `with` turns the rest of a block into a lambda argument. So `while`, `finally` and `foreach` are library code. **(real, book "Minimal but General" and "With Statements")**

```koka
fun print11()
  var i := 10
  while { i >= 0 }              // while( fn(){ i >= 0 }, fn(){ ... } )
    println(i)
    i := i - 1

fun test-finally()
  with finally{ println("exiting..") }   // finally( fn(){..}, fn(){ rest of block } )
  println("entering..")
  throw("oops") + 42

pub fun test-with2()
  with x <- list(1,10).foreach           // list(1,10).foreach( fn(x){ println(x) } )
  println(x)
```

There are no macros, no reflection and no compile-time evaluation ([metaprogramming](metaprogramming.md)).

### Overloading by qualified names and implicit parameters, not type classes

Names carry a local qualifier and are resolved by type; a `?eq` parameter is filled at each call site by whatever `eq` resolves to there. **(real, `samples/learn/implicits.kk`)**

```koka
fun list-eq( xs : list<a>, ys : list<a>, ?eq : (a,a) -> bool ) : bool
  match xs
    Cons(x,xx) -> match ys
      Cons(y,yy) | eq(x,y) -> list-eq(xx,yy)
      _ -> False
    Nil -> ys.is-nil

fun example2()
  list-eq( [1,2], [1,2] )               // ?eq resolved to int/eq
fun example3()
  list-eq( [], [], ?eq = int/eq )       // or passed explicitly
```

The design argument, from `samples/learn/qualifiers.kk`: "a program with fully qualified names has an _untyped dynamic semantics_".

### Local mutation that the type system erases

A `ref` cell carries a heap effect; when the heap cannot escape, the compiler discharges it and the function is `total`. A `var` is second-class and cannot escape its scope at all. **(real, book "Reference Cells and Isolated state")**

```koka
fun fib3(n)            // inferred: (n:int) -> int, no effect
  val x = ref(0)
  val y = ref(1)
  repeat(n)
    val y0 = !y
    y := !x + !y
    x := y0
  !x
```

The same rank-2 trick ("this action must work for every scope `s`") makes **scoped** handler instances that cannot outlive their handler. **(real, `samples/handlers/named/file-scoped.kk`)**

```koka
named scoped effect file<s::S>
  fun read-line() : string

fun read-both( f1 : ev<file<s1>>, f2 : ev<file<s2>> ) : <console,file<s1>,file<s2>|e> ()
  println( f1.read-line() ++ "\n" ++ f2.read-line() )
```

### One Core, three targets, no runtime system

Handlers are compiled away by **evidence passing** (each function receives a vector of the handlers in scope; an operation that yields sets a flag and each frame returns normally). The same optimised Core goes to C (with reference counting), to Wasm (that C through Emscripten), and to JavaScript (host GC, no in-place reuse). **(real, `std/async/async.kk`: per-target imports, v3.2.9)**

```koka
import async/api/evloop
  [host=libc|jsnode]    async/api/uv/evloop        // libuv for C or node for javascript
  [host=jsweb|wasmweb]  async/api/web/evloop       // javascript or wasm (emscripten) in a browser
```

C libraries link directly, since there is no collector to cooperate with ([runtime](runtime.md#ffi-and-interop)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Every side effect visible in every signature, inferred | Effect rows on all arrows, row polymorphism instead of subtyping | Rows in polymorphic signatures; higher-rank annotations for scoped handlers and `run`-like combinators |
| Exceptions, generators, backtracking, async, cancellation as libraries | One general mechanism: algebraic effect handlers, resumable many times | Multi-shot resumptions re-run `finally` once per strand; no static protection |
| C-like speed on allocation-heavy functional code, no GC pauses | Perceus: precise RC, drop specialisation, reuse of unique cells | Performance depends on an invisible count; `ref` cycles leak; arrays lag |
| Pure algorithms that run as in-place imperative ones | `fip`/`fbip` checks plus reuse | Checks are warnings and conditional on callers passing unique values |
| Small, regular syntax where control flow is library code | Suspending braces, trailing lambdas, `with`, dot calls | No macros or compile-time evaluation for anything else |
| Portable output (C, Wasm, JS) with no runtime | Evidence passing: no stack switching | Every effectful call tests a `yielding` flag; general `ctl` allocates per operation |

## Where it falls short

- Research status: breaking syntax changes in minor releases, no package manager, no formatter → [tooling](tooling.md#stability-policy)
- Async is new and basic; parallel tasks are "very experimental" and take only total functions → [effects](effects.md#12-async-and-concurrency)
- Uniqueness is invisible: one extra reference silently copies a whole spine → [memory](memory.md#17-what-it-costs-the-programmer)
- Resources under multi-shot handlers are closed once per strand; an escaped `resume` is a run-time abort → [effects](effects.md#11-resources-and-finalizers-finally-and-initially)
- No dependent, refinement, literal, union or structural record types → [type-system](type-system.md#9-unions-and-literals)
- Weak termination checking puts `div` in ordinary code → [verification](verification.md#2-totality-and-divergence-as-a-specification)
- No reflection, serialisation or metaprogramming → [metaprogramming](metaprogramming.md#8-scorecard)
- Imperative array code is slower than ADT code, and the JS target loses in-place reuse → [runtime](runtime.md#targets)

## Try reading this

A backtracking parser built from two effects: `many` (non-determinism and failure) and `parse` (consume input). Grammar rules are direct-style code; swapping the handler turns "all parses" into "first parse". **(real, `samples/handlers/parser.kk`, abridged)**

```koka
// First define the `many` effect to describe multiple of results and failure
effect many
  ctl flip() : bool          // flip a coin and return either `True` or `False` .. or both
  ctl fail() : a             // fail the current computation

// Return all solutions
val solutions = handler
  return(x)  [x]          // wraps final result in singleton list
  ctl fail() []           // never resumes, but returns directly with an empty list
  ctl flip() resume(True) ++ resume(False)

// Return the first solution
val eager = handler
  return(x)  [x]
  ctl fail() []
  ctl flip() match resume(True)
               Nil -> resume(False)
               xs  -> xs

fun choice(p1,p2)
  if flip() then p1() else p2()

fun many(p : () -> <many,div|e> a ) : <div,many|e> list<a>
  choice{ many1(p) }{ [] }

fun many1(p : () -> <many,div|e> a ) : <div,many|e> list<a>
  Cons(p(),many(p))

effect parse
  fun satisfy<b>( pred: string -> maybe<(b,string)> ) : b

alias mparse = <parse,many>

// local state is saved/restored among multiple parser strands
fun parse( inp : string, action : () -> <parse,many|e> a ) : <many|e> (a,string)
  var input := inp
  handle action
    return(x) (x,input)
    fun satisfy(pred)
      match pred(input)
        Nothing          -> fail()
        Just((res,rest)) -> { input := rest; res }

fun char(p : char -> bool) : parse char
  satisfy fn(input)
    val sc = input.head
    match sc.list
      [c] | p(c) -> Just((c,input.tail))
      _   -> Nothing

fun digit() : parse int
  int(char(is-digit) - '0')

fun number()
  many1(digit).foldl(0, fn(n,d) 10*n + d)

fun mparse(p,input)
  with solutions
  parse(input,p)

pub fun example1()
  mparse( number, "123" ).println
```

Things to notice: `handler` values bound with `val`; `handle action` with a `return` clause; a `var` captured by a handler clause and restored per strand; a match guard `[c] | p(c)`; trailing `fn` and brace arguments (`choice{...}{...}`); `div` appearing because `many`/`many1` are mutually recursive.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of the surface syntax, with code: lexical rules, layout, declarations, patterns, handlers, operators |
| [assessment](assessment.md) | Status, history, what to take and leave for a new language, open questions, sources |
| [type-system](type-system.md) | Effect-annotated arrows, ADTs and `value` types, numbers, higher-rank inference, kinds, qualified names and implicits, divergence, soundness holes |
| [effects](effects.md) | Rows, built-in effects, operation kinds, handlers and `with`, resumption rules, masking, named/scoped handlers, `var`/`ref`/`run`, exceptions, `finally`, async, evidence passing, performance |
| [metaprogramming](metaprogramming.md) | Why there are no macros or reflection, what replaces them, editor-generated derivations |
| [runtime](runtime.md) | Compiler pipeline and Core, specialisation, evaluation and laziness, targets, `kklib`, FFI, serialisation, REPL |
| [memory](memory.md) | Perceus in detail: dup/drop, reuse tokens, borrowing, TRMC and constructor contexts, `fip`/`fbip`, closures, cycles, threads |
| [verification](verification.md) | Totality as a specification, `fip` checks, the Coq/Iris BST proofs, paper proofs, the compiler's test suite |
| [tooling](tooling.md) | Compiler as build tool, no packages, language server, playground, REPL, profiling, stability |
