# Koka: effects

Koka puts an **effect row** in every function type: a list of the effects a function may perform, possibly ending in a polymorphic tail. Exceptions, state, divergence, I/O, async and user-defined effects all live in that one row, and almost all of them are handled by **algebraic effect handlers** (an effect handler is a dynamically scoped implementation of a set of operations that may capture "the rest of the computation" and resume it zero, one or many times). The compiler turns handlers into plain C or JavaScript by **evidence passing**: each function receives a vector of the handlers in scope, tail-resumptive operations run in place like virtual method calls, and only general control operations build a continuation, by unwinding through a compiler-inserted monadic translation. Back to [overview](overview.md). Memory consequences of continuations are on [memory](memory.md#10-effects-continuations-and-async); the C pipeline is on [runtime](runtime.md#compilation-pipeline).

Snippets are **(real)** when copied or lightly abridged from a cited source (book = `doc/spec/*.kk.md` in the repository, which is the source of <https://koka-lang.github.io/koka/doc/book.html>; samples = `samples/`; stdlib = `lib/std/`; tests = `test/`), and **(sketch)** when written for this page and not compiled. Repository read at commit `d370c01` (2026-12-19, version 3.3.0-dev); latest release v3.2.9.

| | |
| --- | --- |
| Effect typing | Every arrow is `(args) -> effect result`; rows `<l1,l2|e>` with duplicate labels allowed; inferred by HM-style unification |
| Built-in effects | `total`, `exn`, `div`, `ndet`, `alloc<h>`/`read<h>`/`write<h>` (`st<h>`), `console`, `net`, `fsys`, `ui`, `blocking`, aliases `pure`, `ioc`, `io` |
| User effects | `effect` declarations with `val`, `fun`, `ctl` operations; handlers clauses may also be `final ctl` or `raw ctl` |
| Resumptions | Zero, one or many times; multi-shot is fully supported |
| Compilation | Generalized evidence passing + multi-prompt monad, compiled to C (also JS) without a special runtime |
| Async | `std/async` reintroduced in v3.2.9 (Sept 2026), "currently only basic operations are supported" |
| Parallelism | `std/os/task`: "very experimental"; sequential on JS |

---

## 1. Effects in one example

A function's effect is inferred; annotations are optional. **(real, book "Effect types")**

```koka
fun square1( x : int ) : total int   { x*x }
fun square2( x : int ) : console int { println( "a not so secret side-effect" ); x*x }
fun square3( x : int ) : div int     { x * square3( x ) }
fun square4( x : int ) : exn int     { throw( "oops" ); x*x }
```

The book's claim is that the full type is the type of the mathematical function that is the program's meaning. **(real, book "Semantics of effects", table transcribed)**

| Koka type | Denotation |
| --- | --- |
| `int -> total int` | ℤ → ℤ |
| `int -> exn int` | ℤ → (ℤ + 1) |
| `int -> pure int` | ℤ → (ℤ + 1)⊥ |
| `int -> <st<h>,pure> int` | (ℤ × ℍ) → ((ℤ + 1) × ℍ)⊥ |

`total` is the empty row `<>`; `pure` is `<exn,div>` ("Haskell's notion of purity"); `⊥` is non-termination; ℍ a heap.

## 2. Effect rows and row polymorphism

An **effect row** is a sequence of effect labels with an optional tail variable: `<exn,console|e>` means "at least `exn` and `console`, plus whatever `e` stands for". **Row polymorphism** means functions are generic over that tail, so a higher-order function's effect is "whatever its argument does". **(real, book "Polymorphic effects")**

```koka
map   : (xs : list<a>, f : (a) -> e b) -> e list<b>
while : ( pred : () -> <div|e> bool, action : () -> <div|e> () ) -> <div|e> ()
```

At a call site the rows of the arguments are extended until they unify, so the result is the union. **(real, book)**

```koka
fun looptest()
  while { is-odd(srandom-int()) }
    throw("odd")
// predicate : <ndet|e1>   action : <exn|e2>   unified: <exn,ndet,div|e3>
```

### Rows are ordered sets with duplicates

Rows unify up to reordering of *different* labels, but a label may occur more than once: `<exn,exn>` is not `<exn>`. Leijen's MSFP 2014 paper chose this ("scoped labels") because it gives principal unification without "lacks" constraints: `<exn|μ> ~ <exn>` has the single solution `μ = <>`. Duplicates also match the runtime, where each duplicate is a nested handler. **(real, book "Abstracting Handlers", advanced note)**

```koka
fun catch( hnd : (string) -> e a, action : () -> <raise|e> a ) : e a
  with ctl raise(msg) hnd(msg)
  action()
// with a `hnd` that itself raises, catch is instantiated at
// (hnd: (string) -> <raise> a, action : () -> <raise,raise> a ) : <raise> a
```

### Open and closed types

Inferred function types are **open** (end in a tail variable). When a let-bound function's tail appears nowhere else, the compiler **closes** it for display and reopens it with a fresh variable at each use; the POPL 2017 paper proves this pair of rules does not change which programs type-check. The same distinction drives compilation: a closed row lets the compiler compute a handler's index in the evidence vector statically ([§13](#13-how-handlers-compile-evidence-passing)).

### No subtyping, no label variables

There is no effect subtyping: a `total` function is usable where an `exn` one is expected only because its type is polymorphic in the tail. MSFP 2014: "the combination of polymorphism with subtyping can make type inference undecidable". Effect *labels* cannot be abstracted over (only row tails can); *Effect Handlers, Evidently* (ICFP 2020) says "we do not allow type abstraction over effect labels – or otherwise equivalence between types cannot be decided statically". Absence of an effect can only be stated by writing a closed row (MSFP: "which is less modular").

## 3. The built-in effects

Kinds keep effects apart from types: `V` values, `X` a single effect label, `E` a row, `H` a heap, `S` a scope, `HX` a user handler. **(real, stdlib `std/core/types.kk` and `std/core.kk`, abridged)**

```koka
pub type total :: E
pub type div :: X
pub type ndet :: X
pub type alloc :: H -> X
pub type read  :: H -> X
pub type write :: H -> X
pub alias st<h> = <read<h>, write<h>, alloc<h>>
pub type global :: H
pub alias pure      = <exn,div>
pub alias ioc-total = <ndet,console,net,fsys,ui,st<global>>
pub alias ioc       = <div,ioc-total>       // "I/O as in C": no exceptions
pub alias io        = <exn,ioc>
```

| Effect | Meaning | Needs a handler? |
| --- | --- | --- |
| `total` (`<>`) | Terminates, no observable effect | — |
| `exn` | May throw; a real user-level effect with one `final ctl` operation | Yes (`try`, or the default handler around `main`) |
| `div` | May not terminate | No (built in) |
| `ndet` | Non-deterministic (random, time) | No |
| `alloc<h>`, `read<h>`, `write<h>` | Heap effects on heap `h`; `st<h>` together | No; removed by `run` when `h` is local ([§9](#9-local-state-var-ref-sth-and-run)) |
| `local<s>` | Second-class mutable `var`s in scope `s` | No; removed automatically |
| `console`, `net`, `fsys`, `ui`, `blocking` | Coarse I/O capabilities | No (built in) |
| user `effect`s | Declared operations | Yes |

The comment on `handled` in `types.kk` states the runtime split: "some built-in effects, like `:div` or `:st` do not require a handler as these are handled by the system. In particular, the runtime evidence vector only contains `:handled` (and `:handled1`) effects."

## 4. Declaring effects and operations

An `effect` declaration introduces an effect label and its operations. Each operation is declared as `val`, `fun` or `ctl`, which states the *most general* way a handler may implement it. **(real, book)**

```koka
effect raise
  ctl raise( msg : string ) : a      // general control: may resume 0..n times

effect ask<a>
  fun ask() : a                      // every handler must be tail-resumptive

effect val width : int               // a dynamically bound value

effect state<a>
  fun get() : a
  fun set( x : a ) : ()

effect ctl choice() : bool           // one-operation shorthand: effect choice { ctl choice() : bool }
```

Grammar extras (book "Effect Declarations"): `linear effect` (all operations tail-resumptive and the handler uses only linear effects), `div effect` (allows the effect to occur negatively in its own signatures), `named effect`, `scoped effect`, and `named effect l in umbrella` ([§8](#8-named-and-scoped-handlers-handler-instances)).

### Operation kinds and what each costs

A **tail-resumptive** operation is one whose clause ends by resuming exactly once with its result; such clauses can run on the caller's stack without capturing anything. The handler clause kinds below are compiled to different `clause` constructors in `std/core/hnd.kk`.

| Clause | Meaning | Compiled as (`hnd.kk`) | Cost |
| --- | --- | --- | --- |
| `val v = e` | Constant; sugar for `fun v() x` | `clause-value` | A field load |
| `fun op(x) e` | Tail-resumptive; sugar for `ctl op(x) resume(e)` | `clause-tail1` (`under1`) or `clause-tail-noop1` if the body performs no operations | "very similar to virtual method calls" (book); no allocation |
| `ctl op(x) e` | General; `resume` is a function in scope | `clause-control1` → `yield-to` + `protect` | Unwinds to the handler, builds a heap continuation |
| `final ctl op(x) e` | Never resumes (formerly `brk`) | `clause-never1` → `yield-to-final` | Unwinds; runs `finally` clauses on the way; no continuation built |
| `raw ctl op(x) e` | General, but `resume` and finalization are manual via `rcontext` | `clause-control-raw1` | Like `ctl`, without the `protect` bookkeeping |

**(real, stdlib `std/core/hnd.kk`)** The first two lines are the whole difference between `fun` and `ctl`:

```koka
// tail-resumptive clause: resumes exactly once at the end
// (these can be executed 'in-place' without capturing a resumption)
pub fun clause-tail1<e,r,h,a,b>(op : a -> e b) : clause1<a,b,h,e,r>
  Clause1(fn(_m,ev,x){ under1(ev,op,x) })

// generic control clause
pub fun clause-control1( clause : (x:a, k: b -> e r) -> e r ) : clause1<a,b,h,e,r>
  Clause1(fn(m,_ev,x){ yield-to(m, fn(k) protect(x,clause,k) ) })

// clause that never resumes (e.g. an exception handler)
// (these do not need to capture a resumption and execute finally clauses upfront)
pub fun clause-never1( op : a -> e r ) : clause1<a,b,h,e,r>
  Clause1(fn(m,_ev,x){ yield-to-final(m, fn(_k) op(x) ) })
```

The declaration constrains handlers: an operation declared `fun` may not be handled by a `ctl` clause in a `linear effect` (error), and gives a warning otherwise. **(real, test `test/algeff/wrong/linear1.kk` and its expected output)**

```koka
linear effect state<s> {
  fun get() : s
  fun put(x : s) : ()
}
fun state(init,action)
  var s := init
  handle(action)
    fun get()  { s }
    ctl put(t) { s := t; val x : int = resume(()); s := t; x + resume(()) }
```

```
test/algeff/wrong/linear1@kk(12, 9): type error: operation put needs to be linear but is handled in a non-linear way (as 'ctl')
 context: handle(action)
 ...
 hint : use a 'val' or 'fun' operation clause instead
test/algeff/wrong/linear1@kk(10, 3): type warning: operation put is declared as 'fun' but handled here using 'ctl'
```

**Linear effects** skip the monadic translation entirely (book: "this removes the need for the monadic transformation and improves performance of any effect polymorphic function that uses such effects as well"). A linear handler may not use a non-linear effect. **(real, `test/algeff/wrong/linear2.kk.out`)**

```
type error: handler for state needs to be linear but uses a non-linear effect: amb
 hint : ensure only linear effects are used in a handler
```

In the stdlib only `async-cancel` and `async-ioc` are declared `linear effect` (searched 2026-12-20).

## 5. Handlers and the `with` statement

A `handler{ clauses }` expression is a function that takes the action to run under the handler; `with` turns the rest of a block into that action. **(real, book "With Statements")**

```koka
with f(e1,...,eN)        ↦   f(e1,...,eN, fn(){ <body> })
<body>

with x <- f(e1,...,eN)   ↦   f(e1,...,eN, fn(x){ <body> })

with ctl op(x){ <body> } ↦   with handler{ ctl op(x){ <body> } }
```

Handlers are ordinary values and compose by nesting. **(real, book "Return Operations", "A State Effect", "Combining Handlers")**

```koka
fun raise-maybe( action : () -> <raise|e> a ) : e maybe<a>
  with handler
    return(x)      Just(x)   // normal return: wrap in Just
    ctl raise(msg) Nothing   // exception: return Nothing directly
  action()

fun pstate( init : a, action : () -> <state<a>,div|e> b ) : <div|e> (b,a)
  var st := init
  with handler
    return(x)  (x,st)
    fun get()  st
    fun set(i) st := i
  action()

fun state-raise(init) : div (maybe<int>,int)   // state survives the exception
  with pstate(init)
  with raise-maybe
  no-odds()

fun raise-state(init) : div maybe<(int,int)>   // transactional: state lost on exception
  with raise-maybe
  with pstate(init)
  no-odds()
```

The inferred type of a handler abstraction shows the discharge: `emit-console : (action : () -> <emit,console|e> a) -> <console|e> a` (book).

A handler must handle *every* operation of its effect (POPL 2017: "an effect handler must handle all operations of a particular effect type, and cannot pick and choose arbitrarily").

## 6. Resuming: never, once, many

**Never.** A clause that does not call `resume` aborts the computation back to the handler, like an exception. **(real, book "Resuming")**

```koka
fun ask-once() : int
  var count := 0
  with ctl ask()
    count := count + 1
    if count <= 1 then resume(42) else 0
  add-twice()            // evaluates to 0
```

**Once.** Most operations resume exactly once, usually in tail position (`fun`). The Evidently paper: "In practice, almost all important effects are tail-resumptive. The main exceptions we know of are asynchronous I/O (but that is dominated by I/O anyways) and the ambiguity effect for resuming multiple times."

**Many.** `resume` may be called more than once; each call runs the rest of the computation again with its own copy of the stack-local state. **(real, book "Resuming more than once")**

```koka
effect ctl choice() : bool

fun xor() : choice bool
  val p = choice()
  val q = choice()
  if p then !q else q

fun choice-all(action : () -> <choice|e> a) : e list<a>
  with handler
    return(x)    [x]
    ctl choice() resume(False) ++ resume(True)
  action()
// choice-all(xor) == [False,True,True,False]
```

### The rules on `resume` (2026)

The comments added to `hnd.kk` define exactly when a `resume` may be called. **(real, stdlib `std/core/hnd.kk`)**

```koka
// The `resume` of a `ctl` clause is valid while the clause runs; when the clause returns
// without having resumed, the resumption is finalized (its `finally` clauses run).
// Calling a `resume` that escaped the clause when the clause is not running is a fatal error:
// a clause whose `resume` outlives it is a `raw ctl`, which finalizes explicitly.
```

So `resume` may be stored and passed to other functions *during* the clause (a `twice(resume)` helper is fine), but calling it after the clause returned without resuming aborts the program. **(real, test `test/finally/resume-escape-fatal.kk`, abridged)**

```koka
effect ask
  ctl ask() : int

fun main()
  var saved := Nothing
  val r =
    with ctl ask()
      saved := Just(resume)   // the resume escapes the clause
      0                       // and the clause returns without resuming
    with finally
      println("finally")      // printed once, when the clause returns
    val x = ask()
    x + 1
  match saved
    Just(k) -> val y = k(41)  // fatal error: the resumption was finalized
    Nothing -> ()
```

The C runtime prints `trying to resume a finalized resumption` (`kk_fatal_resume_final` in `lib/std/core/inline/hnd.c`). A separate runtime check, `kk_evv_guard`, aborts with `trying to resume outside the (handler) scope of the original handler` when the evidence vector does not match.

### `raw ctl`: a first-class resumption

`raw ctl` gives the clause an `rcontext` value it may store and later `resume` or `finalize` from anywhere; "it is now the programmers' responsibility to ensure the resumption is eventually resumed or finalized" (book "Raw Control"). The async library uses it to park a strand until a callback arrives. **(real, stdlib `std/async/async.kk`)**

```koka
with handler<async-await>
  raw ctl do-await(setup,scope,lab)   setup-await(setup, scope, lab, fn(x) rcontext.resume(x) )
  fun no-await(setup,scope,lab,cb)    setup-await(setup, scope, lab, cb )
```

### What the implementation does in each case

| Case | Runtime behaviour (C backend) | Source |
| --- | --- | --- |
| `val`/`fun` (tail-resumptive) | Clause called directly on the current stack under an `under` frame that switches to the handler's evidence vector | `under1`, `hnd.kk`; genev §2.6 |
| `final ctl` | Sets `yielding = KK_YIELD_FINAL`; each frame returns; continuation extensions are dropped, not allocated | `kk_yield_final`, `kk_yield_extend` in `hnd.c` |
| `ctl`, resumed once | Each frame returning while `yielding` appends a heap closure (its join point) to `ctx->yield.conts`; at the prompt these are composed into one resumption function | `kk_yield_extend`, `new_kcompose` |
| `ctl`, resumed many times | The same resumption closure is called again; it is reference counted, so a shared resumption dups each frame closure (and their captures) instead of moving them | `kcompose` (unique vs shared paths) |
| `raw ctl` | Like `ctl`; `rcontext` exposes `resume`, `resume-shallow`, `finalize` | `resume-context` in `hnd.kk` |

Nothing copies a C stack: continuations are chains of closures built while unwinding (*yield bubbling*). The memory consequences of sharing a resumption are on [memory](memory.md#10-effects-continuations-and-async).

## 7. Masking, overriding, and duplicate labels

`mask<l>` makes the operations of `l` inside an action skip the innermost `l` handler; its type injects a duplicate label. **(real, book "Masking Effects")**

```koka
fun mask-emit()
  with fun emit(msg) println("outer:" ++ msg)
  with fun emit(msg) println("inner:" ++ msg)
  emit("hi")             // inner: hi
  mask<emit>
    emit("there")        // outer: there
// mask<l> : (action: () -> e a) -> <l|e> a
```

Its main use is **effect abstraction**: a higher-order function can handle an effect internally without capturing the caller's operations of the same effect. **(real, book)**

```koka
fun mask-print( action : () -> e int ) : e int
  with ctl raise(msg) 42
  val x = mask<raise>(action)
  if x.is-odd then raise("wrong")   // internal exception
  x
```

`override` replaces the outer handler for the body while letting the new clauses call the outer one; it is defined with `mask behind<eff>`, which masks only already-masked operations. **(real, book "Overriding Handlers", "Mask Behind")**

```koka
fun emit-quoted2( action : () -> <emit|e> a ) : <emit|e> a
  with override fun emit(msg) emit("\"" ++ msg ++ "\"" )
  action()

with override handler<eff> { <ops> }   ↦   (handler<eff> { <ops> })(mask behind<eff>{ <body> })
<body>
```

The book's `ppstate` example (state as `peek` + `poke`, resuming under a fresh `peek` handler each time) needs `mask` to keep the type finite, and notes "since the handler stack grows indefinitely on every `poke` this example is mostly of theoretical interest".

## 8. Named and scoped handlers, handler instances

Ordinary handlers are found by effect label: the innermost `emit` handler gets every `emit`. **Named handlers** instead produce a first-class **handler instance** (a value of type `ev<h>`) and operations are called on that value, so two instances of the same effect can coexist. They are not inserted into the evidence vector (`@named-handle` in `hnd.kk` uses a negative marker). **(real, sample `samples/handlers/named/file.kk`)**

```koka
named effect file
  fun read-line() : string   // `:(file)   -> <exn> a`

fun file(fname,action)
  var content := read-text-file(fname.path).lines
  with f <- named handler
    fun read-line()
      match content
        Nil -> ""
        Cons(x,xx) -> { content := xx; x }
  action(f)

pub fun main()
  with f1 <- file("package.yaml")
  with f2 <- file("stack.yaml")
  println( f1.read-line() ++ "\n" ++ f2.read-line() )
```

A plain named instance can escape its handler (`fun wrong-escape1() { with f <- file("stack.yaml"); f }` in the same sample). The OOPSLA 2022 paper says the implementation then "inserts an exception effect that is raised if a specific handler is not found at runtime".

**Scoped** effects close that hole with a rank-2 type: the effect is indexed by a scope variable `s` of kind `S`, and the action must be polymorphic in `s`, exactly like Haskell's `runST`. **(real, sample `samples/handlers/named/file-scoped.kk`)**

```koka
named scoped effect file<s::S>
  fun read-line() : string   // `: (f : ev<file<s>>) -> file<s> string`

fun file(fname : string, action : forall<s> ev<file<s>> -> <file<s>|e> a ) : e a
  var i := 0
  with f <- named handler
    fun read-line()
      i := i + 1
      (fname ++ ": line " ++ i.show)
  action(f)

fun read-both( f1 : ev<file<s1>>, f2 : ev<file<s2>> ) : <console,file<s1>,file<s2>|e> ()
  println( f1.read-line() ++ "\n" ++ f2.read-line() )

fun wrong/escape2()          // rejected: the instance would outlive its scope
  with f <- file("stack.yaml")
  fn() f.read-line()
```

(`wrong/`-prefixed definitions are allowed to have type errors since v3.2.3; the errors are shown as warnings.)

An **umbrella effect** lets named handlers be created dynamically under one scoped handler; the sample builds isolated first-class mutable references from effects alone. **(real, sample `samples/handlers/named/heap.kk`)**

```koka
scoped effect heap<s::S>
  ctl new-ref(init:a) : ev<ref<s,a>>

named effect ref<s::S,a::V> in heap<s>    // named under umbrella effect `:heap`
  fun get() : a
  fun set( value : a ) : ()

fun with-ref(init, action)
  var s := init
  with r <- named handler
    fun get()  s
    fun set(x) s := x
  action(r)

fun heap(action : forall<s> () -> <heap<s>,div|e> a) : <div|e> a   // required rank-2 signature
  with ctl new-ref(init) with-ref(init,resume)
  action()
```

The paper's two soundness restrictions on umbrella effects ("A named handler for effect ℓ can only be used inside a handler for its umbrella effect" and "A handler of an umbrella effect cannot return the resumption") are, per the paper, **not** enforced by the implementation; it raises an exception at run time instead. Named-effect typing was redesigned "to match the formal systems more closely" in v3.1.0 (2024-02).

## 9. Local state: `var`, `ref`, `st<h>` and `run`

### `var`: second-class, handler-aware

A `var` is a mutable local that cannot escape its lexical scope and is saved and restored correctly when a continuation is resumed more than once. **(real, book "Local Mutable Variables")**

```koka
fun fib2(n)
  var x := 0
  var y := 1
  repeat(n)
    val y0 = y
    y := x+y
    x := y0
  x

fun wrong() : (() -> console ())   // type error: x escapes through the lambda
  var x := 1
  (fn(){ x := x + 1; println(x) })
```

The interaction with multi-shot handlers decides where the state lives. **(real, book)**

```koka
fun surprising() : <choice,state<int>> bool
  val p = choice()
  val i = get()
  set(i+1)
  if i>0 && p then xor() else False

fun state-choice() : div (list<bool>,int)   // state outside: shared by all strands
  pstate(0)
    choice-all(surprising)                  // ([False,False,True,True,False],2)

fun choice-state() : div list<(bool,int)>   // state inside: one copy per strand
  choice-all
    pstate(0,surprising)                    // [(False,1),(False,1)]
```

Book: "`var` state is correctly saved and restored on resumptions (as part of the stack) and this is essential to the correct composition of effect handlers. If `var` declarations were instead heap allocated or captured by reference, they would no longer be local to their scope and side effects could 'leak' across different resumptions." In the current implementation a `var` *is* a heap cell (`local-new` calls `kk_ref_alloc`), and `prompt-local-var` in `hnd.kk` restores its value each time a captured continuation is resumed; the README task list still has "Improve compilation of local state to use local variables directly (in C) without allocation. Tricky though due to multiple resumptions."

### `ref` and `run`: first-class state, encapsulated by types

`ref<h,a>` is a first-class mutable cell in heap `h`; its operations carry `alloc<h>`, `read<h>`, `write<h>`. When `h` does not appear in a function's arguments or result, the compiler inserts `run` and the function is `total`. **(real, book "Reference Cells and Isolated state"; stdlib `types.kk`)**

```koka
fun fib3(n)            // inferred: (n:int) -> int
  val x = ref(0)
  val y = ref(1)
  repeat(n)
    val y0 = !y
    y := !x + !y
    x := y0
  !x

pub extern run<e,a>( action : forall<h> () -> <alloc<h>,read<h>,write<h> | e> a ) : e a
```

MSFP 2014 proves the rule sound ("the first proof of the safety of run in a strict setting (and in combination with other effects like exceptions)"). Global state uses the heap constant `global`; `io` contains `st<global>`.

### Generalisation instead of a value restriction

Instead of ML's value restriction, Koka only generalises total expressions. **(real, `test/type/wrong/st1.kk` and expected output)**

```koka
val r = ref([])
```

```
test/type/wrong/st1@kk(1, 9): type error: effects do not match
 context : ref([])
 term : ref
 inferred effect: <alloc<_h>|_e>
 expected effect: total
 because : Generalized values cannot have an effect
```

### Reading the heap can diverge

Storing a function in a reference can tie Landin's knot without recursion, so reads carry a phantom implicit `hdiv<h,a,e>`: "if the type `:a` contains a reference to `:h`, then the effect `:e` must contain the divergent effect" (comment in `types.kk`). **(real, stdlib `types.kk`)**

```koka
pub inline extern ref/(!)<h,a,e>( ref : ref<h,a>, ?hdiv : hdiv<h,a,e>) : <read<h>|e> a
```

MSFP 2014 admits the analysis is conservative: "if at generalization time we cannot guarantee τ will never contain a reference to the heap h, we conservatively assume that the function may diverge."

## 10. Exceptions and errors

`exn` is an ordinary effect whose only operation is a `final ctl`. **(real, stdlib `std/core/exn.kk`, abridged)**

```koka
pub effect exn
  final ctl throw-exn( exn : exception ) : a

pub value struct exception( message :string, info :exception-info )
pub open type exception-info          // extensible: other modules `extend type exception-info`
  ExnError
  ExnAssert
  ExnTodo
  ExnRange
  ExnPattern( location : string, definition : string )
  ExnSystem( errno : int )
  ExnInternal( name : string )

pub fun throw( message: string, info : exception-info = ExnError ) : exn a
pub fun handle/try( hndl: exception -> e a, action : () -> <exn|e> a ) : e a
  with final ctl throw-exn(exn) hndl(exn)
  action()
pub alias error<a> = result<a,exception>
pub fun error/try( action : () -> <exn|e> a ) : e error<a>
pub fun untry( err : error<a> ) : exn a
pub fun on-exit( hndler : () -> e (), action : () -> e a ) : e a
```

Errors as values (`result<a,e>`, `error<a>`, `maybe<a>`) and errors as effects convert both ways with `try`/`untry`. Pattern-match failure throws `ExnPattern`, so a partial `match` adds `exn` to the inferred type. A `main` with `exn` gets a default handler that prints `uncaught exception: …` (tests `test/jsgen/exn.kk`). The exception payload is a single fixed type (`exception` with an open `exception-info`), not a typed error row; typed errors are user effects (`effect raise`), as in [§5](#5-handlers-and-the-with-statement).

## 11. Resources and finalizers: `finally` and `initially`

`finally` runs its first argument when the action returns normally *or* is unwound by an operation that never resumes. **(real, book "With Finally")**

```koka
fun test-finally()
  with finally{ println("exiting..") }
  println("entering..")
  throw("oops") + 42
// entering..
// exiting..
// uncaught exception: oops
```

A file handle wrapped as an effect. **(real, book "Initially and Finally")**

```koka
fun with-file( path : string, action : () -> <fread,exn,filesys|e> a ) : <exn,filesys|e> a
  val h = fopen(path)
  with finally
    hclose(h)
  with fun fread()
    hreadline(h)
  action()
```

The book's own warning: "The current definition is robust for operations that never resume, or operations that resume once -- but there is still trouble when resuming more than once. If someone calls `choice` inside the `action`, the second time it resumes the file handle will be closed again which is probably not intended. There is active research into using the type system to statically prevent this from happening."

`initially(init, action)` calls `init(0)` once and `init(n)` again every time a continuation captured inside `action` is resumed for the n-th extra time (implemented in `hnd.kk` with a counter in an `unsafe-st` reference). The test `test/finally/resume-escape.kk` shows a `finally` printed once per run of a multiply-resumed continuation, and once more when a clause returns without resuming. Finalization is implemented without unwinding tables: `finally-prompt` checks the `yielding` flag after the action returns, captures a final yield with `yield-capture`, runs the finalizer, and re-yields with `unsafe-reyield`.

There are no destructors, no linear types and no must-consume check: a handle that is never closed simply leaks until the process ends (memory is reclaimed by reference counting; OS resources are not; see [memory](memory.md#9-resources-that-are-not-memory)).

## 12. Async and concurrency

### `std/async` (v3.2.9, September 2026)

Koka v1 had an async library on its JavaScript backend; v2/v3 dropped it, and v3.2.9 brings back an initial `std/async` (copyright "2018-2026, Tim Whiting, Microsoft Research, Daan Leijen"; release note: "Initial work on `std/async`; currently only basic operations are supported"). `async` is a row of four effects. **(real, stdlib `std/async/async.kk`)**

```koka
pub effect discontinue
  // Internal: The current strand of execution is canceled
  final ctl discontinue() : a

// The asynchronous effect is composed of four primitive effects.
// `:async-await` allows awaiting asynchronous operations,
// `:async-cancel` allows cancelation of outstanding asynchronous operations,
// `:async-ioc` allows execution of linear I/O (`:ioc`) at the handler scope,
// and `:discontinue` discontinues any running strand (using `final ctl`).
pub alias async = <async-await,async-ioc,async-cancel,discontinue>
```

Concurrency is cooperative **strands** (interleaved continuations on one thread) over an event loop chosen by a conditional import: libuv for C, Node or the browser for JS, an Emscripten libuv wrapper for Wasm. **(real, sample `samples/async/basic.kk`)**

```koka
import std/async
import std/time/duration

pub fun example1()
  fun stranda()
    wait(100.milli-seconds)
    "from A"
  fun strandb()
    wait(50.milli-seconds)
    "from B"
  val (a,b) = interleaved(stranda, strandb)
  println("got: " ++ a ++ ", " ++ b)

pub fun example2()
  val r = firstof(slow,fast)     // the loser is cancelled
  println("winner: " ++ r)
```

The surface API (all of it, 2026-12-20): `wait`, `yield`, `await0`/`await1`/`await`, `interleaved` (pairs and lists), `firstof`, `timeout`, `cancelation-scope`, `cancel-outstanding`, `in-parent-scope`, `unsafe-uncancel`, `channel`/`receive`/`emit`, `promise`/`await`/`resolve`, and a file module under `async/os/file`. **(real, stdlib signatures)**

```koka
pub fun timeout( secs : duration, action : () -> <async,ndet|e> a ) : <async,ndet|e> maybe<a>
  firstof { wait(secs); Nothing } { Just(action()) }
pub fun two/interleaved( action1 : () -> <async|e> a, action2 : () -> <async|e> b ) : <async|e> (a,b)
pub fun cancelation-scope( action : () -> <async|e> a) : <async|e> a
```

### Cancellation is an effect

Cancellation follows Leijen's *Structured Asynchrony with Algebraic Effects* (MSR-TR-2017-21): cancelling a scope resumes every outstanding await in it with `Cancel`, and the awaiting strand then calls `discontinue()`, a `final ctl` that unwinds it while running its `finally` clauses. **(real, module comment in `std/async/async.kk`)**

> "We use a separate effect `:discontinue` instead of an exception since it is intended that a `discontinue` is never handled and always discontinues a stsrand. Of course, `finally` blocks still execute so external resources can be released properly."

Because cancellation is delivered by unwinding through ordinary handlers, `timeout` works over any composition of async operations ("this `timeout` abstraction can reliably time out over any composition of asynchronous operations", `interleave.kk`).

### Parallel tasks

Real threads exist only in `std/os/task`, whose header says "Experimental: Parallel tasks. Note: very experimental and may not work as intended :-) … In JavaScript, tasks run sequentially". **(real, stdlib `std/os/task.kk`)**

```koka
pub noinline fun task( work : () -> a ) : promise<a>
pub fun await( p : promise<a> ) : a
pub fun parallel( xs : list<() -> a> ) : list<a>

// LVar's
// Note: currently unsafe in the pure effect!! needs work
pub fun put( lvar : lvar<a>, x : a, monotonic-combine : (a,a) -> a ) : ()
```

`task` takes a *total* function: effects cannot cross threads, so there is no effect-typed parallelism with handlers. Everything reachable from the task closure is marked thread-shared and switches to atomic reference counts ([memory](memory.md#11-concurrency)). README task list: "The current parallel task support is very basic; we need a great work-stealing thread pool, LVar's etc."

## 13. How handlers compile: evidence passing

Koka's compilation is a chain of refinements, each formalised by Xie and Leijen (*Generalized Evidence Passing for Effect Handlers*, ICFP 2021). Terms: a **prompt** is a stack frame that delimits a continuation and is identified by a unique **marker**; **evidence** for a handler is the tuple (tag, marker, handler, evidence vector at the handler's definition); the **evidence vector** is the list of all evidence in scope, passed implicitly to every function. **(sketch: a summary of genev §1–2)**

```
handlers ─(1) multi-prompt delimited control─▶ handle h becomes prompt m h; perform op = yield to m
         ─(2) evidence passing semantics─────▶ every function gets the evidence vector; finding the handler is a local lookup
         ─(3) tail-resumptive optimisation───▶ fun/val clauses run in place under an `under` frame
         ─(4) yield bubbling─────────────────▶ a yield returns frame by frame, each frame adds its continuation
         ─(5) monadic translation────────────▶ plain λ-calculus with Pure | Yield results
         ─(6) bind-inlining + join points────▶ fast path with no allocation when nothing yields
         ─(7) C───────────────────────────────▶ results returned normally + a thread-local `yielding` flag
```

### Canonical evidence vectors

Koka keeps evidence sorted by effect label, so "if the effect type is fully known at compile time, we can statically determine the index for a particular effect in the runtime evidence vector … This is the approach used in the Koka compiler" (genev §2.5). With an open row the index is found at run time by tag (`@evv-index` → `kk_evv_index`). **(real, genev §2.11, simplified C by the authors)**

```c
int expr( unit_t u, context_t* ctx) {
  int x = perform_ask( ctx→w[0], unit, ctx );
  if (ctx→is_yielding) { yield_extend(&join2,ctx); return 0; }
  int y = perform_ask( ctx→w[0], unit, ctx );
  if (ctx→is_yielding) { yield_extend(alloc_closure_join1(x,ctx),ctx); return 0; }
  return (x+y); }
```

### Why the `under` frame matters

A tail-resumptive clause runs on the caller's stack but must see the handlers that were in scope *where the handler was defined*, not where the operation was called; `under1` swaps in the evidence vector stored in the evidence. genev §2.12.2 reports that an earlier formalisation that captured the vector directly ("under w2" instead of "under tl") "turns out to be unsound" when a resumption is later resumed under different handlers. **(real, `hnd.kk`)**

```koka
inline fun under1( ev : ev<h>, op : a -> e b, x : a ) : e b
  val w0 = evv-swap-with(ev)
  val y = op(x)
  if yielding() return yield-cont( fn(cont,res) under1x(pretend-decreasing(ev),cont,res) )
  evv-set(w0)
  y
```

### Scoped vs generalized resumptions

*Effect Handlers, Evidently* (ICFP 2020) first restricted handlers to **scoped resumptions** ("resumptions can only be applied in the very scope of their original handler context"), which excludes shallow handlers and resuming a continuation on another host. The ICFP 2021 *generalized* evidence passing lifts that restriction: "EPS lifts the restriction and can fully express effect handlers". Current Koka implements the generalized version; `resume-shallow` exists in `hnd.kk`.

### Selective monadic translation

Only code that can observe a yield is translated. A function is "monadic" if its effect row has an open tail or contains a non-linear handled effect. **(real, compiler `src/Core/Core.hs`)**

```haskell
isMonEffect :: Effect -> Bool
isMonEffect eff
  = let (ls,tl) = extractEffectExtend eff
    in not (isEffectEmpty tl) ||
       any (\l -> case getOperationEffect l of
                    Just (ResumeMany,_) -> True
                    _                   -> False) ls
```

So every effect-polymorphic higher-order function (`map`, `foldr`) carries a `yielding()` check after each call to its argument; the book's generated `map` shows it (`if (yielding()) { ... }`). Total and closed, linear-only code is compiled directly.

## 14. Performance evidence

| Claim | Number | Setup | Source |
| --- | --- | --- | --- |
| Tail-resumptive optimisation | "speeds up the counter benchmarks by 10×" | 200M get/set; AMD 5950X, Koka v2.1.2 | genev §5 |
| Evidence vs segmented stacks with nested handlers | counter1: "Koka is 1.5× faster than OCaml"; counter10 time ~unchanged as handlers are added | vs multicore OCaml 4.10 | genev §5 |
| Non-tail-resumptive state (`mstate`) | Koka "about 5× slower than multi-core OCaml here" (fresh resumption per operation) | 20M ops | genev §5 |
| Multi-shot (`nqueens`) | "OCaml is about 5× slower than Koka" (OCaml must `clone_continuation`) | queens 12 | genev §5 |
| Stack-copying C library | libhandler "1.5× faster than Koka" on counter (no allocation) | | genev §5 |
| Short-cut resumptions | "a modest 10% improvement in mstate and nqueens" | | genev §5 |
| Evidence translation vs evidence passing | Ev.Eff "about twice as" fast as Mp.Eff (Haskell libraries) | | genev §5 |
| JS backend, evidence vs old CPS runtime | nqueens 46.09× faster; counter 1.94× | Koka JS, `dev-ev` branch | Evidently §7 |
| TRMC under multi-shot (hybrid context paths) | knapsack "about 25% at worst" slower than alternatives | Koka v2.4.1-dev | TRMC POPL 2023 §7 |

All are the authors' own micro-benchmarks; genev: "the results are meant to establish if the effect handler compilation strategies described in this paper are viable and can be competitive, but should not be interpreted as a measure of absolute performance between systems and languages."

## 15. Effect inference and its error messages

Inference is Hindley–Milner with row unification; types of definitions are generalised only when their effect is total. A handler's clauses must be polymorphic when the operation is, which shows up as a higher-rank error. **(real, `test/algeff/wrong/scoped1.kk.out`)**

```
test/algeff/wrong/scoped1@kk(62, 7): type error: type is not polymorphic enough
 context : handler {
 @@@
 }
 term : choice(xs) {
 @@@
 }
 inferred type : clause1<list<$a>,$a,nondet,<nondet,state<int>|_e>,$a>
 is less general than: forall<b> clause1<list<b>,b,nondet,<nondet,state<int>|_e>,$a>
 hint : give a higher-rank type annotation to a function parameter?
```

Misused masks surface as row unification failures. **(real, `test/algeff/wrong/mask1.kk.out`)**

```
test/algeff/wrong/mask1@kk(13,29): type error: types do not match (due to an infinite type)
 context : mask<reader<int>>(ask()
 term : ask()
 inferred effect: <reader<() -> _e int>|_e1>
 expected effect: _e
 because : inject expects a parameter-less function argument
 hint : give a type to the function definition?
```

An effect whose operation returns a function using the same effect could diverge without recursion (Bauer and Pretnar's `cow`), so negative occurrences are rejected unless declared `div`. **(real, `test/algeff/wrong/eff-rec1.kk` and output)**

```koka
effect cow {
  ctl moo() : (() -> cow ())
}
```

```
test/algeff/wrong/eff-rec1@kk(1, 1): kind error: Type cow is declared as being
 (co)inductive but it occurs recursively in a negative position@
 hint: declare it as a divergent (or retractive) type using 'div type' (or 'div effect') to allow negative occurrences
```

A declared row that omits an inferred effect. **(real, `test/algeff/wrong/eff-rec2.kk.out`; the test's own comment "currently not caught!! :-(" predates the expected output, which now shows the error)**

```
test/algeff/wrong/eff-rec2@kk(39,32): type error: effects do not match
 context : fun main() : <exn,console> int {
 ...
 inferred effect: <console,div,exn|_e>
 expected effect: <exn,console>
```

Polymorphic annotations interact with effect instantiation. **(real, `test/type/wrong/subsume.kk` and output; GitHub issue 836)**

```koka
fun foo(f) f()
val bar : forall<e> (() -> e ()) -> () = foo
```

```
type error: effects do not match
 context : forall<e> (() -> e ()) -> () = foo
 term : foo
 inferred effect: $e
 expected effect: total
 because : type cannot be instantiated to match the annotation
```

In the editor, hovering and inlay hints (`ctrl+alt`) show inferred effects and resolved implicit arguments ([tooling](tooling.md#editor-and-language-server)).

## 16. Known limits

| Limit | Detail | Source |
| --- | --- | --- |
| No effect subtyping | Only row polymorphism; closed rows must match exactly | MSFP 2014 §2 |
| No abstraction over effect labels | Only over row tails | Evidently §3 |
| Duplicate labels leak into types | `<emit,emit|e>` appears in inferred types until `override` is used | book "Overriding Handlers" |
| All operations must be handled together | A handler cannot pick a subset of an effect's operations | POPL 2017 §8 |
| Higher-rank annotations needed | Polymorphic operations, scoped effects and `run`-like combinators need explicit `forall` annotations on parameters | book; `scoped1.kk.out` |
| Termination analysis is weak | Only direct recursion on an inductive argument removes `div`; mutual recursion is always `div` (`src/Core/Divergent.hs`: "for mutual recursion, we assume it is divergent for now") | book; compiler |
| Multi-shot and resources | `finally` runs once per strand; nothing prevents double close | book §3.4.11 |
| Escaping named instances | Unscoped named handlers fail at run time with an exception; umbrella restrictions not enforced | OOPSLA 2022 §6 |
| Escaped `resume` | Calling it after its clause returned is a fatal runtime error, not a type error | `hnd.kk`, tests |
| Effects of tasks | `task` accepts only total functions | `std/os/task.kk` |
| Async | Initial; "only basic operations" | whatsnew v3.2.9 |
| Code size | Monadic translation duplicates join points for effect-polymorphic code (POPL 2017 reported "a modest 20%" from duplicating CPS/direct versions on the old JS backend; README: "in effectful code we generate many join-points") | papers; README |
| Unsafe escape hatches | `unsafe-total` ("can cause a segfault at runtime" if used on user effects), `pretend-no-div`, `pretend-decreasing`, `pretend-no-ndet` | stdlib `unsafe.kk`, `undiv.kk` |
| Book sections still "Todo" | "Linear Effects", "Named and Scoped Handlers", "Side-effect Isolation" are empty or marked Todo in the book source | `doc/spec/tour.kk.md` |

## 17. Ideas to take (options)

| Idea | Cost / caveat |
| --- | --- |
| One row for every effect, including `div` and heap state, with built-in effects that need no handler | Users read rows everywhere; aliases (`pure`, `io`) and inference keep them small |
| Row polymorphism with duplicate labels instead of subtyping | Principal, terminating unification; duplicates are visible in types |
| Operation kinds (`val`/`fun`/`ctl`/`final ctl`/`raw ctl`) declared at the effect and checked at the handler | A designer can make tail-resumptive operations cost a virtual call and keep full continuations available |
| `linear effect`: a statically one-shot, tail-resumptive effect that removes the monadic translation from all code using it | Splits effects into two classes users must understand |
| Evidence passing with canonical vectors: constant-offset handler lookup when rows are closed | Dynamic lookup for open rows; join-point code growth |
| Yield bubbling + monadic translation: continuations with no runtime stack switching, portable to C, Wasm and JS | Every effectful call is followed by a `yielding` test; non-tail-resumptive operations allocate per operation (mstate 5× slower than OCaml) |
| `run` erasing a heap effect by rank-2 polymorphism; named + scoped handlers by the same trick | Rank-2 annotations at handler definitions |
| Cancellation as a `final ctl` effect that runs `finally` clauses (`discontinue`) | Needs `finally` discipline in every resource wrapper |
| `resume` valid only while its clause runs; long-lived resumptions are an explicit `raw ctl` | Violations are runtime aborts, not type errors |

## 18. Ideas to leave, or to handle differently (options)

| Koka choice | Trade-off |
| --- | --- |
| Multi-shot by default for every `ctl` | Forces every `finally`/resource wrapper to reason about re-entry; Koka's own book has no static answer ("active research") |
| One `exception` type in `exn` | Typed errors require separate user effects |
| Heap-allocated `var` cells restored on resume | Correct but allocates; a one-shot-only design could keep them in registers |
| Effects forbidden across threads (`task` is total-only) | Simple, but no effect-typed parallel or distributed handlers |
| Termination checking limited to direct structural recursion | `div` appears in ordinary code (the book's own `fib` is `div`) |

## 19. Questions it raises

1. **[Open question 11](../../design.md#open-question-11-continuations).** Koka shows multi-shot can be cheap *if* the continuation is a reference-counted chain of closures. Is one-shot-by-default with an explicit multi-shot operation kind (like Koka's `raw ctl` vs `ctl`, or `linear effect`) the right default for infrastructure code, where resources dominate?
2. **[§7.4 Dispatch](../../design.md#74-dispatch).** Koka's canonical evidence vectors give "static dispatch" whenever a row is closed, without a separate monomorphisation pass. Is that enough for Layers, or do Layers need full specialisation?
3. **[Open question 3](../../design.md#open-question-3-non-termination).** `div` as an effect is cheap to adopt; Koka's weak termination checker makes it noisy. Would a stronger checker (or `partial_fixpoint`-style) keep `div` rare enough?
4. **[§11.2 IAM from effect rows](../../design.md#112-iam-from-effect-rows).** Koka's coarse built-ins (`net`, `fsys`) are labels without parameters. IAM needs labels indexed by resource and action; do scoped/named effects (`file<s>`, `ev<h>`) give the right shape for "this function may write *this* bucket"?
5. **Serializable closures.** Evidence vectors are runtime values threaded through every call; a closure shipped to another runtime would need its handlers re-provided there. Generalized evidence passing allows resuming under a different context ("code migration that resumes continuations on a different host" was the motivating restriction it lifts). How would a deploy-time closure capture "which handlers it expects"?

## Sources

All read 2026-12-20.

- Koka repository, shallow clone of `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2` (2026-12-19): <https://github.com/koka-lang/koka>
  - Book sources `doc/spec/why.kk.md`, `tour.kk.md`, `spec.kk.md`, `getstarted.kk.md`, `news.mdk` (read in full); rendered at <https://koka-lang.github.io/koka/doc/book.html> (table of contents checked; its news says "v3.2.8 released" on 2026-09-17 while the repository says v3.2.9)
  - `support/vscode/koka.language-koka/whatsnew.md` (release notes 2021–2026)
  - Stdlib: `lib/std/core/types.kk`, `hnd.kk`, `exn.kk`, `core.kk`, `unsafe.kk`, `undiv.kk`, `console.kk`; `lib/std/async/*.kk`; `lib/std/os/task.kk`; `lib/std/core/inline/hnd.c`, `hnd.js`
  - Samples: `samples/handlers/*.kk`, `samples/handlers/named/*.kk`, `samples/async/basic.kk`, `samples/learn/*.kk`
  - Tests with expected compiler output: `test/algeff/wrong/*`, `test/type/wrong/*`, `test/finally/*`
  - Compiler: `src/Core/Core.hs` (`isMonEffect`), `src/Core/Monadic.hs`, `src/Core/Divergent.hs`, `src/Compile/Optimize.hs`
- GitHub releases page (v3.2.9 latest, tagged 18 Sep): <https://github.com/koka-lang/koka/releases>
- Leijen, *Koka: Programming with Row Polymorphic Effect Types*, MSFP 2014: <https://arxiv.org/abs/1406.2061> (rows, duplicate labels, `run` soundness, `div`, `hdiv`)
- Leijen, *Type Directed Compilation of Row-Typed Algebraic Effects*, POPL 2017: <https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/algeff.pdf> (handlers, open/close, selective CPS on the old JS backend)
- Xie, Brachthäuser, Hillerström, Schuster, Leijen, *Effect Handlers, Evidently*, ICFP 2020 (TR with proofs): <https://www.microsoft.com/en-us/research/uploads/prod/2020/07/evidently-with-proofs-5f0b7d860b387.pdf> (scoped resumptions, evidence translation, JS numbers, `cow` divergence)
- Xie, Leijen, *Generalized Evidence Passing for Effect Handlers*, ICFP 2021: <https://www.microsoft.com/en-us/research/wp-content/uploads/2021/08/genev-icfp21.pdf> (sections 1–2 and 5–7 read in full; formal sections 3–4 read for structure and theorem statements)
- Xie, Cong, Ikemori, Leijen, *First-Class Names for Effect Handlers*, OOPSLA 2022: <https://xnning.github.io/papers/oopsla22namedh.pdf> (named, scoped and umbrella effects; implementation gaps)
- Leijen, Lorenzen, *Tail Recursion Modulo Context*, POPL 2023: <https://www.microsoft.com/en-us/research/wp-content/uploads/2023/07/trmc-popl23.pdf> (multi-shot handlers and TRMC)
- Leijen, *Structured Asynchrony with Algebraic Effects*, MSR-TR-2017-21 (cited by `std/async`; not read)

The four effect papers above were read in full by a research assistant working from text extractions of the PDFs, with verbatim quotes and page numbers returned; Generalized Evidence Passing and TRMC claims used here were checked against the text directly.
