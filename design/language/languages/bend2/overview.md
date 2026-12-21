# Bend 2

> A pure, Python-shaped language with dependent types and affine values, in which a program and machine-checked proofs about it live side by side and compile to C, GPU kernels and JavaScript. It is built around one idea: affinity (every value used at most once unless it is plain data) is what makes its logic consistent, its memory GC-free and its parallelism race-free.

Victor Taelin and the Higher Order Company (HOC) · 2.0.0 on 2026-09-17, 2.0.41 on 2026-12-10 (repository head `6dda209`, 2026-12-18) · native binaries via clang, Metal and CUDA from the same C file, plus JavaScript · three months old: frequent releases, a human-written checker, a compiler its README calls "99% AI-written and not yet fully audited".

Snippets are labelled **(real)** when copied or lightly abridged from the cited file of [bendlang/bend](https://github.com/bendlang/bend) and **(sketch)** when written here and not compiled.

## The pitch in one program

A sum over 2^d numbers, written as a fork/join tree that runs on every core or the GPU, plus the law that it equals the plain sequential loop. **(real, `demos/pure_par_sum/{main,LAWS}.bend`, abridged, comments added)**

```python
# main.bend: the program (by convention, the AI edits this)
import Base

def pow2(d: Nat) -> Nat:
  match d:
    case 0n:
      1n
    case 1n+p:                     # successor pattern: d = 1 + p
      +h = pow2(p)                 # + : h is Data, so it may be used twice
      Nat.add(h, h)

def sum(d: Nat, +i: Nat) -> Nat:   # adds i, i+1, .., i + 2^d - 1
  match d:
    case 0n:
      i
    case 1n++p:                    # 1n+ then +p: a reusable predecessor
      a b = sum(p, i) sum(p, Nat.add(pow2(p), i))   # parallel let: fork, then join
      Nat.add(a, b)

def main() -> IO(Unit):
  IO.print(Nat.show(sum!(16n, 0n)))   # `!`: this call tree runs on the GPU

# LAWS.bend: the claim (by convention, the human owns this)
import ./main.bend as Par
import ./SPEC.bend as Spec          # seq(n, i): the n numbers from i, added one by one

law tree_is_seq:
  for +d: Nat
  for +i: Nat
  {Par.sum(d, i) == Spec.seq(Spec.pow2(d), i) : Nat}
```

```bash
bend demos/pure_par_sum/PROOF.bend      # ALL PROOFS CHECK  (52 lines of induction and rewrites)
bend demos/pure_par_sum/main.bend -o sum && ./sum   # 2147450880, parallel on CPU or GPU
```

One file was checked for affinity (no value used twice without `+`), for termination (`sum` recurses on a strictly smaller `p`), and against a law stating its meaning; the same file then compiled to a native binary whose parallel let became fork/join tasks, with no GC, threads or locks in the source. Getting a proof of functional correctness and a GPU build from one source is what is unusual here.

## What makes it different

### Laws are claims the compiler holds the code to

A `law` states a type; a `def` with the same name proves it. There are no tactics: a proof is an ordinary recursive function, a recursive call is the induction hypothesis, and `%e : P` rewrites the goal with an equation `e`. **(real, `README.md`)**

```python
law add_zero:
  for x: Nat
  {Nat.add(x, 0n) == x : Nat}              # propositional equality at type Nat

def add_zero(x):
  match x:
    case 0n:
      {==}                                  # reflexivity: both sides compute to 0n
    case 1n+xp:
      %add_zero(xp) : {1n+Nat.add(xp, 0n) == 1n+_ : Nat}   # rewrite with the IH
      {==}
```

`bend PROOF.bend` prints `ALL PROOFS CHECK`, or `SOME PROOFS FAIL` with the open, false or `@unsafe`-dependent laws named. `--verdict` rechecks the file in a second kernel whose soundness is proved in Lean. The marketed workflow puts the human's claims in `LAWS.bend` and the AI's code and proofs in `main.bend`/`PROOF.bend`. → [verification](verification.md#laws-and-proofs)

### Values are affine; only `Data` may be copied

Every binder has a quantity: `-x` erased (types and proofs only), `x` used at most once (the default), `+x` used any number of times. `+` is allowed only at kind `Data` (labels, numbers, strings, records of them); functions, arrays and IO handles have kind `Type` and are never copied. **(real, `guide/GUIDE.md`)**

```python
# -A: erased    n: affine    +x: reusable (A must be Data)
def replicate(-A: Data, n: Nat, +x: A) -> List<A>:
  match n:
    case 0n:
      Nil{}
    case 1n+p:
      x <> replicate(A, p, x)               # x used twice: allowed by +
```

Asking for a reusable binder at a non-`Data` type is rejected. **(real, `tests/check/plus_binder_note.bend`)**

```
#|- expected : Data
#|- observed : Type
#|Note: +res can be used many times, so its type must be Data.
```

Kinds are computed, not declared per instance: `type List<a, -A: Kind(a)> is Kind(a)` makes a list exactly as copyable as its elements. → [type-system](type-system.md#2-definitions-and-quantities)

### A closure runs at most once; templates fill the gap

A closure is affine even if it captures only data, so the textbook `map` is rejected. **(real, BendTT paper §6)**

```python
def map(f: Nat -> Nat, l: List<Nat>) -> List<Nat>:
  match l:
    case Nil{}:
      Nil{}
    case Con{h, t}:
      Con{f(h), map(f, t)}
# Error:
# - expected : f
# - observed : f (consumed more than once)
```

A `~` template parameter takes a closed argument and is specialized at compile time, so it may be called freely; the template body is checked once, generically. **(real, `guide/GUIDE.md`)**

```python
def twice(~f: U32 -> U32, x: U32) -> U32:
  f(f(x))

def main() -> U32:
  twice(~(x => (x + 1 : U32)), 40)          # 42
```

This rule is also what keeps the logic consistent: Girard's and Curry's paradoxes need to copy a function. → [type-system: affinity](type-system.md#4-affinity-closures-templates-what-cannot-be-shared)

### Parallelism is two marks: a parallel let and a bang

`a b = f(x) g(y)` evaluates both calls as independent tasks and joins them; `f!(x)` hands that call and every parallel let inside it to the GPU. Purity and affinity make the calls independent; balancing them is the programmer's job. **(real, `guide/GUIDE.md`)**

```python
def pow2(+n: Nat) -> U32:
  match n:
    case 0n:
      1
    case 1n+p:
      a b = pow2(p) pow2(p)   # parallel call
      (a + b : U32)

def main() -> IO(Unit):
  IO.print(U32.show(pow2!(20n)))  # `!` runs on GPU
```

The scheduler is a lock-free binary fork/join machine with no work stealing; an unequal split silently serializes. HOC reports 8.8–12.1x on 16 threads and up to 67x on an M4 Max GPU for uniform numeric work, self-measured. → [runtime: parallelism](runtime.md#parallelism)

### Types are ordinary terms

There is one term language. A dependent type is a `def` that returns `Type` or `Data`, and a field's type may call such a def. **(real, `bend2/base.bend`)**

```python
def Word(n: Nat) -> Data:        # the type of an n-bit word, computed from n
  match n:
    case 0n:
      Word.Nil
    case 1n+p:
      Word.Con<p>

type Word.Con<-p: Nat> is Data:
  WCon{head: Bool, tail: Word(p)}

type U32 is Data:
  U32{data: Word(32n)}           # U32 is a record over a computed type
```

The theory has `Type : Type` and no positivity check; it stays consistent because types are "dead" code that never runs, while "live" code must be affine and terminating. → [metaprogramming: types are terms](metaprogramming.md#1-types-are-terms)

### Every live recursion terminates, by a simple rule

Recursive calls are read left to right: each argument must be passed unchanged until one is a strictly smaller piece obtained by matching. Mutual recursion is forbidden. **(real, `tests/halt/size_change_accept.bend`, law omitted, error re-wrapped)**

```python
def interleave(xs, ys):            # (its law gives the types)
  match xs:
    case Nil{}:
      ys
    case h <> t:
      h <> interleave(ys, t)
# Error:
# - expected : a call smaller than interleave(h <> t, ys) (arguments are read
#              left to right: each passed unchanged until one shrinks)
# - observed : interleave(ys, t)
```

A server loop counts down a `Nat` fuel argument; `@unsafe def` (or `def f?(..)`) opts out, and every proof that depends on it fails the gate. → [type-system: termination](type-system.md#7-termination-and-opt-outs)

### No garbage collector: a match frees what it opens

Because each value has one owner, the compiler emits the free at the `match` that consumes a node; reference counts appear only for `Data` types the whole-program analysis finds shared. Arrays are the one mutable structure, updated in place because they have one owner. **(real, `guide/GUIDE.md`)**

```python
def main() -> Array<U32> & U32:
  a = [0 : U32*8n] # new array with 8 copies of 0
  a[5] <- 42       # performs an in-place rewrite (rebinds a)
  a[5]             # reads index 5: returns the array AND the element
```

A read hands the array back beside the element, because returning only the element would consume the array. → [memory](memory.md#5-aliasing-sharing-and-mutation)

### IO is a monad in the library, with foreign C and JS effects

`IO(A)` is defined in Base as a continuation type; `do M<..>:` desugars to `M.bind`/`M.pure` for any monad. An effect is a def whose body is two imports, one per backend. **(real, `guide/GUIDE.md`, `bend2/base.bend`)**

```python
def main() -> IO(Unit):
  do IO<Unit>:
    name : String <- IO.try(String, IO.get_env("USER"))    # every bind annotated
    chan : Chan(String) <- IO.fork(String, greet(name))     # runs concurrently
    IO.print("Waiting...")
    text : String <- IO.join(String, chan)
    IO.print(text)

def IO.print(text: String) -> IO(Unit):    # a foreign effect
  import "./effs/print.c"
  import "./effs/print.js"
```

Handles (`File`, `Socket`, `Window`) are constructor-less affine types; every effect hands the handle back beside its `Result`, so no error path loses one. There are no algebraic effects or handlers. → [effects](effects.md)

### What surprises newcomers

Nothing is inferred; there is no `if`; operators need a type; a `match` takes only a variable. **(real, `guide/GUIDE.md`; sketch for the commented-out lines)**

```python
def area(x: Shape) -> U32:
  match x:                         # branch on Bool the same way: case True{} / case False{}
    case Circle{+r}:
      (3 * r * r : U32)            # `( .. : T)` names T.mul/T.add; a bare `3 * r` is refused
    case Square{+s}:
      (s * s : U32)

# match area(x):                   # refused: match a parameter, or pass the value to a helper
# x == y                           # not a value test: == only forms the type {x == y : T}; call U32.is_eq(x, y)
```

The checker is one linear bidirectional pass with no unification, which is why the pinned checker benchmark checks 12,800 generated defs in 0.30 s where Lean takes 36 s (synthetic files, self-reported). → [verification: checker speed](verification.md#checker-speed-and-caching)

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Machine-checked laws about the code you run | A dependent type theory whose kernel is also the compiler's front end | Proofs written by hand (no tactics, no SMT); 93 lines of proof for a 30-line guard in one review |
| A trust story with two checkers | `--verdict` rechecks in a Lean-proved kernel | The parser, the translation and the compiler are unproved |
| No GC, no RC on unshared values | Affinity: one owner per value, frees compiled into matches | Closures run once; `map` needs a template; arrays are threaded through every read |
| Parallel CPU and GPU code from plain recursion | Pure, affine fork/join over one shared heap | Balance is the programmer's job; no work stealing; divergent work loses on the GPU |
| Sub-second checking | No inference, no unification, no search | Every def and every operator annotated |
| `Type : Type` and computed types with no universe ladder | The live/dead wall | Strict termination; no mutual recursion; fuel for servers |

## Where it falls short

- Nothing is inferred, so code and proofs are verbose. → [type-system](type-system.md#2-definitions-and-quantities)
- Closures and arrays can never be shared; higher-order code needs templates or fuel. → [memory: closures](memory.md#7-closures)
- Numbers are `Nat`, `U32` and `F32` only; floats are axioms, so nothing about them can be proved. → [type-system: numbers](type-system.md#8-numbers-and-strings)
- No records with computable field names, no reflection, no deriving, no type classes. → [metaprogramming](metaprogramming.md#scorecard-vs-sams-goals)
- Laws "only protect what you remember to write" (Taelin), and proving U32 arithmetic is impractical. → [verification](verification.md#the-lawsbend--proofbend-workflow)
- Whole-program share inference has silently corrupted memory in past releases; one C file per program. → [memory: share inference](memory.md#3-who-frees-and-when)
- The compiler is mostly AI-written and unaudited; backends can disagree (F32 NaN, a 2^24 share cap on C only). → [verification: trust](verification.md#the---verdict-kernel)
- Effects are a fixed monad plus foreign code: no handlers, no capability typing, no cancellation. → [effects](effects.md#what-we-leave)

## Try reading this

An HTTP server whose accept loop counts down fuel so that it checks, plus its two laws. **(real, `demos/io_http_server/{main,LAWS}.bend`, header comments shortened, LAWS imports abridged)**

```python
# main.bend: binds port 8080 and answers every connection with a page.
import Base

# the response for a page: the status line, the headers, a blank line, the page
def http_response(page: String) -> String:
  "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nConnection: close\r\n\r\n" ++ page

def http_sent(m: Socket & Result<&1, &1, (U32 & String) & List<&2, U32>, Unit>) -> IO(Unit):
  (s, r) = m
  Socket.close(s)

def http_reply(m: Socket & Result<&1, &1, U32 & String, Maybe<&1, String>>) -> IO(Unit):
  (s, r) = m                                   # the handle comes back beside the result
  match r:
    case Done{Some{req}}:
      do IO<Unit>:
        sent : Socket & Result<&1, &1, (U32 & String) & List<&2, U32>, Unit> <- TCP.send(s, http_response("<h1>Hello, world!</h1>"))
        http_sent(sent)
    case Done{None{}}:
      Socket.close(s)
    case Fail{e}:
      Socket.close(s)

def http_talk(s: Socket) -> IO(Unit):
  do IO<Unit>:
    read : Socket & Result<&1, &1, U32 & String, Maybe<&1, String>> <- TCP.recv(s, 8192)
    http_reply(read)

def http_conn(m: Listener & Result<&1, &1, U32 & String, Socket>) -> IO(Listener):
  (l, r) = m
  do IO<Listener>:
    s : Socket <- IO.pass(Socket, r)
    IO.spawn(Unit, http_talk(s))               # a computation of its own
    return l

def http_serve(fuel: Nat, l: Listener) -> IO(Unit):
  match fuel:
    case 0n:
      Listener.close(l)
    case 1n+fuel2:
      do IO<Unit>:
        m  : Listener & Result<&1, &1, U32 & String, Socket> <- TCP.accept(l)
        l2 : Listener <- http_conn(m)
        http_serve(fuel2, l2)                  # descends on fuel, so it checks

def main() -> IO(Unit):
  do IO<Unit>:
    l : Listener <- IO.try(Listener, TCP.listen("127.0.0.1", 8080))
    IO.print("serving http://127.0.0.1:8080")
    http_serve(4294967295n, l)

# LAWS.bend
import ./main.bend as Srv

# LAW: the response of any page is some head, a blank line, then the page
law page_after_blank:
  for +page: String
  exs head: String                             # the proof must return a witness
  {head ++ ("\r\n\r\n" ++ page) == Srv.http_response(page) : String}

# LAW: two equal responses come from equal pages
law response_inj:
  for +a: String
  for +b: String
  for  e: {Srv.http_response(a) == Srv.http_response(b) : String}
  {a == b : String}
```

`PROOF.bend` fills the first law with `("HTTP/1.1 200 OK\r\n...close", {==})` (the witness and reflexivity) and the second by dropping 63 characters from both sides with `Equal.cong`. The IO half is outside the provable surface; only `http_response` is pinned.

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Bend 2's surface syntax, checked against the parser, plus how Bend 1 differed |
| [assessment](assessment.md) | Status, the trade-offs at a glance, what to take and leave, open questions, the full source list |
| [type-system](type-system.md) | Kinds and quantities, pattern matching, affine closures and templates, equality, literal-like types, termination, numbers, BendTT's `Type : Type` |
| [metaprogramming](metaprogramming.md) | Types as terms, mapped types through codes, templates as theorems, name-directed sugar, the absence of reflection, how the checker represents terms |
| [verification](verification.md) | Laws and rewriting proofs, the LAWS/PROOF workflow, field reports, the `--verdict` Lean kernel, checker speed |
| [runtime](runtime.md) | Parallel lets and `!`, targets and the compilation pipeline, BendRT, packages, Bend 1 on HVM2 and why Bend 2 left interaction nets |
| [memory](memory.md) | Term layout, frees at matches, share and borrow inference, arrays, handles, concurrency, GPU and JS targets, the HVM lineage |
| [effects](effects.md) | `IO` as a library monad, `do` blocks, foreign effects, affine handles |
