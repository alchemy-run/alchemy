# Vine

> A Rust-flavoured language whose programs compile to **interaction nets** (graphs that compute by local rewriting), so imperative-looking code is pure, linear by default, implicitly parallel, and able to use a value before it exists.

VineLang project (`VineLang/vine` on GitHub) · no tagged release; `main` at `cf0c325` (2026-08-24) is current as of 2026-12-20 · compiles to Ivy, runs on the IVM (a Rust interaction-net runtime, sequential or multi-threaded) · experimental: crate version `0.0.0`, docs partly out of date, no commits since August 2026.

Labels: **(real)** is copied or lightly abridged from the docs, `root/` (the standard library), `vine/examples/` or `tests/` (file named); **(sketch)** was written for this page and not compiled. *(source only)* marks forms that exist in the compiler but not in the docs. Full grammar: [syntax](syntax.md).

## The pitch in one program

Subtract a list's minimum from every element, in **one** pass, by reading the minimum before it has been computed. **(real, `vine/examples/sub_min.vi`; comments added)**

```vi
pub fn main(&io: &IO) {                // the program receives the only IO handle
  let list = [4, 3, 7, 9];
  sub_min(&list);                      // &list: let sub_min rewrite `list` in place
  io.println("{list.show()}");         // prints [1, 0, 4, 6]
}

pub fn sub_min(&list: &List[N32]) {
  let loop min: N32;                   // a variable whose LAST value is visible in every iteration
  let min_acc = None[N32]();

  for &val in list.iter_ref() {        // each element as a place: read it, write it back
    if min_acc is Some(m) impl val < m {   // "no minimum yet, or val is smaller"
      min_acc = Some(val);
    }
    val -= min;                        // uses the minimum that is only known after the loop
  }

  min = min_acc.assume();              // fill `min`; the value flows back to every iteration
}
```

Output **(real, snapshot `tests/snaps/examples/sub_min/`, abridged)**:

```
[1, 0, 4, 6]

Interactions
  Total                1_033
Memory
  Allocated           21_040 B
  Freed               21_040 B
```

This is Bird's "repmin" circular program, which Haskell needs laziness and knot-tying to write. In Vine it is a for-loop with a mutable-looking variable, and it is still pure: in a net a variable is a wire, a wire has no direction, so a value can be wired to a read that happens "earlier". The run is fully described by a deterministic interaction count (the same on every machine), and every allocated byte was freed with no garbage collector.

## What makes it different

### Programs are interaction nets

A Vine function compiles to a graph of agents (constructor, duplicator, eraser, plus number and IO primitives) that reduces by local rewrites of facing pairs. Two rewrites never share an agent, so any order and any number of threads give the same result in the same number of steps ([runtime](runtime.md#1-interaction-nets-in-five-pictures)). **(real, snapshot `tests/snaps/examples/stream_primes/stats`)**

```
Interactions  Total 144_878_474
Parallelism   Depth     379_041    Breadth 382     // ideal speedup with unlimited cores
Memory        Heap      227_072 B  Allocated 2_781_361_584 B  Freed 2_781_361_584 B
```

What you get: implicit parallelism with no parallel code (`vine run --workers 16`), and a cost model that is an exact count, not a timing.

### Linear by default; copying and dropping are traits

A value must be used exactly once unless its type implements `Fork` (copy) or `Drop` (discard). A mark after `struct`, `enum`, a type parameter or `fn` says which, like regex quantifiers: none = once, `?` = at most once, `+` = at least once, `*` = any. **(real, docs fork-drop)**

```vi
pub struct* Named[T](String, T);          // derives Fork and Drop when T has them
fn lots_of[T*](value: T, length: N32) -> List[T] { .. }   // ≡ [T; Fork[T], Drop[T]]
let called_at_most_once = fn? (..) { .. };

let n = 123;
(n, n)                                    // the compiler inserts n.fork(); copying a list is lazy
```

The compiler rejects misuse statically. **(real, `tests/snaps/fail/inflexible.error`)**

```
error: cannot drop `Fork`
    @ inflexible.vi:21:3
 21 |   fork = Fork(); // error
```

### Mutation is rewiring, so imperative code stays pure

Every expression is a **value** (data out), a **space** (a hole data goes into) or a **place** (both). `x = 5` plugs a value into `x`'s space; a reference `&x` is the pair (current value, hole for the final value), so references need no lifetimes and cannot dangle ([type-system](type-system.md#3-values-spaces-places-and-references)). **(real, docs references)**

```vi
fn increment_pair(r: &Pair) {
  let &Pair(*x, *y) = r;    // split a reference into references to its fields
  increment(x);
  increment(y);
}
let x = [1, 2, 3];
x.push_back(4);             // means List::push_back(&x, 4)
x.get(2).* = 4;
```

No borrow checker runs: there is no shared mutable memory to protect, only wires with two ends.

### The inverse `~T`: a value consumed before it exists

`~T` is an *expectation* of a `T` that someone must fill; `~~T = T`. It gives out-parameters, and, when every use of a variable is inverted, writes that flow to **earlier** reads. **(real, docs inverse; the docs call this page "niche, low-level")**

```vi
fn foo(~n: ~N32) { n = 123; }     // fulfils the expectation
let x: N32;
foo(~x);
x                                  // 123

let ~x: String;
~x = "a";
io.println("0: " ++ ~x);          // prints "0: b"
~x = "b";
io.println("2: " ++ ~x);          // prints "2: c"
~x = "c";
```

The standard `List` uses an inverse for its unfilled tail, so `++` is O(1) with no copy ([memory](memory.md#the-inverse-t)).

### Effects are one linear IO handle

`IO` implements neither `Fork` nor `Drop`, so exactly one exists and every IO call is ordered through it; a function not given `&IO` is pure ([effects](effects.md)). Resources reuse the rule: a `File` must be closed on every path. **(real, docs io; `tests/programs/file.vi`)**

```vi
pub fn main(&io: &IO) {
  while io.read_line() is Some(line) { io.println(line); }
}

match File::open(&io, "no-way-this-file-exists.txt") {
  Ok(f) { f.close(&io) }        // leaving out `close` is `cannot drop File` at compile time
  Err(_) {}
}
```

There are no effect handlers, async or tasks; the extrinsic set (stdio, files, args) is fixed by the runtime.

### Conditions that bind: `is`, `impl`, chains, loops with values

What users write every day. `is` tests a pattern and binds along the "true-path"; `impl` is logical implication; comparisons chain; loops `break` a value and take an `else` ([surface](surface.md#conditions-is-implication-chains)). **(real, docs conditions; `vine/examples/stream_primes.vi`)**

```vi
if option is Some(value) and value > 0 { .. }
value is Some(value) impl validate(value)       // "null or valid"
'0' <= c <= '9'                                  // chained comparison

let prime = for d in 2..n {
  if n % d == 0 { break false; }
} else {
  true
};
```

There is no `else if`: `when { cond { .. } cond { .. } _ { .. } }` is the multi-way `if`.

### Traits with named impls, and generic code over structure

An impl is a named value; generic functions take impls after `;`, and a call can pass one explicitly ([metaprogramming](metaprogramming.md#1-traits-and-generics)). Builtin traits take any record or enum apart field by field, so `Show`, JSON and `Default` are written once and **derived** by naming them. **(real, docs traits/intro; `tests/programs/named_impls.vi`; `tests/programs/json.vi`)**

```vi
impl equal_list[T; Equal[T]]: Equal[List[T]] { .. }
fn not_equal[T; Equal[T]](a: T, b: T) -> Bool { !a.equal(b) }
Value::value[; pair[; zero, one]]                // pick impls by hand

#[impl(Show, ToJson, FromJson)]                  // derive (source only): reuse the structural impls
enum* Shape { Point(F32, F32), Circle({ radius: F32 }) }
```

Monomorphization means no trait dispatch at run time. The current trait declaration is `trait[T] Equal { .. }`; the docs still show `trait Equal[T]` ([syntax](syntax.md#19-syntax-that-changed-recently-or-is-unstable)).

### Inverses as protocols: session types in a library

A channel whose payload is an expectation is a *send*; without `~` it is a *receive*. Duality is literally `~`, and linearity means a protocol step cannot be skipped or repeated. **(real, `tests/programs/par.vi`)**

```vi
struct Channel[T, S](T, S);
type Recv[T, S] = Channel[T, S];
type Send[T, S] = Channel[~T, S];

pub fn .send[T, S](Channel[~T, S](~out, s), value: T) -> S {
  out = value;
  s
}
type Round  = Send[Move, Recv[Outcome, ()]];
type Player = Recv[Move, Send[Outcome, ()]];     // the dual of Round
```

### The compiled program is a readable net

`vine build` emits **Ivy**, a text format for nets: named nets of agents linked by wire names. The standard library writes its primitives in it through `$ivy { .. }` *(source only)* ([syntax, Part II](syntax.md#part-ii-ivy)). **(real, `ivm/examples/hi.iv`, `root/util.vi`)**

```iv
iv:main {
  ^ = ivm:x(io0 io_final)
  io0 = ivm:ext:merge[root:io:print_char](ivm:n32#72 io1)   // print 'H', thread the IO through
  ...
}
```

```vi
pub unsafe fn duplicate[T](&value: &T) -> T {
  $ivy { ${value} = vi:dup(${~value} ^) }        // Fork for any type bottoms out in one duplicator
}
```

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Parallel speedup without writing parallel code | Independent net rewrites can run on any thread | Large constant overhead per core (our estimate 50–100× native) |
| Identical results and step counts on every machine | Strong confluence of interaction nets | Wall time is not what is counted |
| No GC, no refcounts, no use-after-free, no data races | Every wire has two ends; erasers free memory | No shared pointers: two readers means a (lazy) copy |
| Resource safety (`IO`, `File` used exactly once) | Linear types by default, `Fork`/`Drop` as traits | A flexibility mark on every data type; silent forks when a value is reused |
| Imperative syntax with pure semantics | Mutation is rewiring; references are (value, hole) pairs | Ordering is implicit in wiring and can be hard to see |
| Circular programs, out-parameters, session types | Wires have no direction: `~T` | Cycles with no value become deadlocks found only at run time |
| Write-once generic `Show`/JSON/`Default` | Impl search over structural views | Type-level code as Prolog-style search: no negation, opaque errors |

## Where it falls short

- Slow on one core; the speed only returns with many cores and high parallel breadth. [runtime](runtime.md#our-estimate-of-the-overhead-unverified-back-of-envelope)
- Release builds report every failure as "the net did not return its `IO` handle". [tooling](tooling.md#debug-and-release-modes)
- Deadlocks ("vicious circles") and leaks are detected only after the run, as Allocated ≠ Freed. [memory](memory.md#13-what-can-still-go-wrong)
- No back pointers, doubly linked lists or persistent data structures; sharing is copying. [memory](memory.md#8-cyclic-and-shared-data)
- No user-defined effects or handlers; the extrinsic set is fixed. [effects](effects.md#what-we-leave)
- Core features (deriving, `let loop`, `assert`, labels, `.try`, `$ivy`) are undocumented, and two documented forms no longer parse. [syntax](syntax.md#19-syntax-that-changed-recently-or-is-unstable)
- Mapped types like `Pick`/`Omit` cannot be expressed; type-level code is impl search with a step budget. [metaprogramming](metaprogramming.md#5-mapped-types-as-impl-search)
- One backend (the IVM); no JS, Wasm or native target. [memory](memory.md#15-other-targets)

## Try reading this

Part of the standard library's JSON parser: local functions that share mutable state, guard statements, `.try`, chained comparisons and `when`. **(real, `root/codec/Json.vi`, abridged)**

```vi
pub fn parse[T; FromJson[T]](str: String) -> Result[T, String] {
  match FromJson::from_json[T](_parse(str).try) {   // .try: return early on Err
    Ok(value) { Ok(value) }
    Err(value) { Err(value as String) }
  }
}

fn _parse(str: String) -> Result[Json, String] {
  let char;                                // declared without a value

  let fn advance() {                       // local functions capture `char` and `str` as places
    char = str!.pop_front();               // `!` unwraps the String struct to its List[Char]
  }

  let fn skip() {
    while char is Some(c) and c <= ' ' and (c == ' ' or c == '\t' or c == '\n' or c == '\r') {
      advance();
    }
  }

  let fn expect(expected: Char) -> Result[(), String] {
    assert char == Some(expected) else { Err("expected `{expected}`") }   // guard
    advance()
    Ok(())
  }

  let fn _parse_char() -> Result[Char, String] {
    assert char is Some(char_) else { return Err("unexpected eof in string"); }
    advance();
    Ok(when {
      char_ == '\\' {
        assert char is Some(char_) else { return Err("unexpected eof in escape"); }
        advance();
        when {
          char_ == '"' or char_ == '\\' { char_ }
          char_ == 'n' { '\n' }
          char_ == 't' { '\t' }
          _ { return Err("invalid escape"); }
        }
      }
      char_ < ' ' { return Err("unexpected control character in string"); }
      _ { char_ }
    })
  }

  let fn parse_str() -> Result[String, String] {
    skip();
    expect('\"').try;
    let str = "";
    while char != Some('\"') {
      let char = _parse_char().try;
      str!.push_back(char);
    }
    advance();
    Ok(str)
  }
  ..
}
```

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of Vine and of Ivy, with the forms the docs leave out |
| [surface](surface.md) | A short narrative of the everyday syntax: modules, conditionals, loops, patterns, `is`, methods |
| [assessment](assessment.md) | The research verdict: what nets offer our design, positions A–D, what to take and leave, sources |
| [type-system](type-system.md) | Primitive and composite types, structs, enums, traits, flexibility, places, references, the inverse |
| [metaprogramming](metaprogramming.md) | Impl search, structural reflection, deriving, `if const`, `#[configurable]`, inline Ivy, nets as code-as-data |
| [effects](effects.md) | The linear `IO` handle and why extrinsics are the whole effect system |
| [runtime](runtime.md) | Interaction nets in pictures, how a function becomes a net, Ivy, the IVM, statistics and performance |
| [memory](memory.md) | No GC and no RC: who frees what, references, inverses, vicious circles, costs, a Rosetta of six tasks |
| [tooling](tooling.md) | Install, CLI, REPL, editor support, debug vs release builds |
