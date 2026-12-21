# Dafny: memory model

Dafny has no memory management of its own: it has a *heap in the logic*, not in the runtime. Values (numbers, datatypes, sequences, sets, maps) are immutable mathematical objects; classes and arrays are heap objects named by references; nothing is ever freed by the program. Instead of ownership types, the verifier controls aliasing with *frames*: each function says which objects it `reads`, each method which objects it `modifies`, and the SMT solver proves every access stays inside. At run time the target language's garbage collector (C#, Java, JavaScript, Go, Python) or reference counting (Rust, C++) reclaims everything. Back to [overview](overview.md); the compilers are on [runtime](runtime.md).

Sources are the Dafny Reference Manual and runtime sources at repo commit `44eac13` (2026-12-21), the Rust integration guide, and the VeriBetrKV and Linear Dafny papers. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

| | |
| --- | --- |
| Mechanism | None in the language. The target's GC (C#, Java, JS, Go, Python) or `Rc`/`shared_ptr` reference counting (Rust, C++) |
| Decided when | Aliasing and mutation rights: compile time, by the verifier, from `reads`/`modifies` frames. Freeing: run time, by the target runtime |
| Tracing GC? | Yes on five targets; no on Rust and C++ (reference counting, cycles leak) |
| RC? | Rust (`Rc`, or `Arc` with `--rust-sync`), C++ (`std::shared_ptr`); no reuse or in-place update of shared values |
| Programmer annotations | `reads`, `modifies`, `fresh`, `old`, `unchanged`, ghost `Repr: set<object>` sets, `Valid()` predicates, two-state lemmas. No lifetimes, no ownership, no `free` |
| What goes wrong at run time | Nothing memory-unsafe in verified Dafny (no null derefs, no out-of-bounds, no use-after-free since there is no free). Possible: leaks (cycles under Rust/C++ RC; anything reachable under GC), out-of-memory, stack overflow, O(n) copies on every sequence/map update, GC pauses |

---

## 1. The model in one example

A singly linked list of `Node` objects, with the *dynamic frames* idiom: each node carries a ghost set `Repr` of the objects it is made of, and `Valid()` says the structure is well formed and non-cyclic. **(real, Reference Manual §1 "Introduction", abridged)**

```dafny
class Node {
  ghost var List: seq<int>      // ghost: erased; the abstract value
  ghost var Repr: set<Node>     // ghost: erased; the objects this list owns, logically
  var head: int                 // heap field
  var next: Node?               // heap field: a reference or null

  ghost predicate Valid()
    reads this, Repr            // may only look at these objects
  {
    this in Repr &&
    1 <= |List| && List[0] == head &&
    (next == null ==> |List| == 1) &&
    (next != null ==>
      next in Repr && next.Repr <= Repr && this !in next.Repr &&   // disjointness = no cycle back to this
      next.Valid() && next.List == List[1..])
  }

  static method Cons(x: int, tail: Node?) returns (n: Node)
    requires tail == null || tail.Valid()
    ensures n.Valid()
    ensures if tail == null then n.List == [x]
                            else n.List == [x] + tail.List
  {
    n := new Node;                // heap allocation; never freed by the program
    n.head, n.next := x, tail;    // allowed: n is fresh, so writing it needs no modifies clause
    if (tail == null) {
      n.List := [x];
      n.Repr := {n};
    } else {
      n.List := [x] + tail.List;  // a sequence value: immutable, compared by value
      n.Repr := {n} + tail.Repr;
    }
  }
}
```

Where things live and who frees them:

| Thing | Lives | Freed by |
| --- | --- | --- |
| `List`, `Repr` | Nowhere at run time (ghost, erased) | n/a |
| `head`, `next` | Fields of a heap object in the target language | Target GC, or `Rc` drop in Rust |
| `[x] + tail.List` | Would be a target-language sequence object, but it is ghost here | n/a |
| `n` (the `Node`) | Target heap | Target GC when unreachable |

The only memory "discipline" the programmer writes is the frame: `reads this, Repr` and the disjointness facts `next.Repr <= Repr && this !in next.Repr`.

## 2. Where values live

Dafny's semantics has two places, and the target decides the physical layout.

| Dafny kind | Semantics | C# | Java | JavaScript | Rust (default) |
| --- | --- | --- | --- | --- | --- |
| `int`, `nat` | Unbounded integer value | `BigInteger` | `BigInteger` | `bignumber.js` object | `DafnyInt` = `Rc<num::BigInt>` (or `i128` with feature `small-int`) |
| Bounded newtype | Value | `sbyte`…`long` | primitive | JS `number` only if ≤ 53 bits, else BigNumber | `i8`…`i128` |
| `bvN` | Value | native up to 64 | native | BigNumber + `mod 2^N` | `u8`…`u128` |
| `datatype` | Immutable value | class instance (reference) | class instance | object with `$tag` | `Rc<D>` (or plain struct with `{:rust_rc false}`) |
| `seq<T>` | Immutable value | `ArraySequence` / lazy `ConcatSequence` | similar | JS `Array` subclass (or JS string for `seq<char>`) | `Sequence<T>`: `Rc<Vec<T>>` or lazy concat tree |
| `set`, `map` | Immutable value | `ImmutableHashSet` / `ImmutableDictionary` | hash-based | `Array` subclass with linear search | `Rc<HashSet>` / `Rc<HashMap>` |
| `class C` | Heap object | object | object | object | `Object<C>` = `Option<Rc<UnsafeCell<C>>>` |
| `array<T>` | Heap object, fixed length | `T[]` | array | `Array` | `Object<[T]>` |
| Ghost anything | Nowhere | erased | erased | erased | erased |

There are no stack-allocated objects, no value structs with layout control, no regions and no arenas in the language. Datatypes are *values* semantically but are compiled as boxed heap objects on every target except Rust with `{:rust_rc false}`. `{:nativeType}` on a newtype is the only layout control (§11.1.2). The `--optimize-erasable-datatype-wrapper` option removes single-field wrapper datatypes.

## 3. Who frees, and when

Nobody, in Dafny. There is no `free`, `delete`, destructor or `drop` in the language. The Rust guide says plainly that with `--raw-pointers` "The Dafny team will have to make a deallocation statement available in the future, as it is not available yet", and `Source/DafnyRuntime/DafnyRuntimeRust/src/lib.rs` has a `deallocate` helper whose comment is "Dafny won't call this function unless it can guarantee the object is still allocated", but no Dafny statement emits it. Freeing is therefore entirely the target's:

| Target | Reclamation | Cycles |
| --- | --- | --- |
| C#, Java, Go, Python, JavaScript | Tracing GC of the host runtime | Collected |
| Rust (default) | `Rc` reference counts on classes, arrays, datatypes, sequences; `Arc` + `Mutex`-style cells under `--rust-sync` | Leaked |
| Rust `--raw-pointers` (hidden option) | Raw pointers; "All class instances are raw pointers and need to be manually deallocated", but there is no deallocation statement | Everything leaked |
| C++ (limited backend) | `std::shared_ptr` | Leaked |

The verifier's model is consistent with "never freed": a reference, once allocated, stays allocated forever in the logic; `allocated(e)` and `fresh(e)` talk about allocation *history*, not liveness (§9.23–9.24).

## 4. Static vs runtime: what is checked when

| Property | When | By |
| --- | --- | --- |
| Null dereference | Compile time | Non-null types `C` (vs `C?`) and verifier obligations ("target object could not be proved to be non-null") |
| Array/sequence index in bounds | Compile time | Verifier ("index out of range") |
| Write to an object outside the frame | Compile time | Verifier ("modified field could not be proved to be in the current modifies clause") |
| Function reads outside its frame | Compile time | Verifier ("insufficient reads clause to invoke function") |
| Use of a field of an unallocated object in an old state | Compile time | Verifier ("receiver could not be proved to be allocated in the state in which its fields are accessed") |
| Variable read before assignment | Compile time | Definite-assignment check (strict by default) |
| Arithmetic overflow of bounded newtypes | Compile time | Verifier |
| Use after free / double free | Not applicable | No free exists |
| Data races | Not checked | No concurrency in the language; `{:concurrent}` only requires empty `reads`/`modifies` |
| Leaks | Not checked | Target runtime |
| Out of memory, stack overflow | Not checked | Target runtime; the logic assumes unbounded memory |
| `expect` conditions | Run time | Compiled check, halts on failure |

Real errors, from the integration-test `.expect` files (counts are occurrences in the corpus):

```
Error: modified array location could not be proved to be in the current modifies clause      (13)
Error: modified field could not be proved to be in the current modifies clause                (10)
Error: insufficient reads clause to invoke function                                          (30)
Error: target object could not be proved to be non-null                                      (45)
Error: receiver could not be proved to be allocated in the state in which its fields are accessed
```

## 5. Aliasing, sharing and mutation

### Frames instead of ownership

A *frame* is the set of heap locations a piece of code may touch. `modifies S` lets a method write any field of any object in `S` (or allocated during the call); `reads S` bounds what a function may depend on (§7.1.4–7.1.6). Because `S` is an ordinary set-valued expression, it can be computed from ghost state; this is *dynamic frames* (Kassios 2006): the frame is a value the program maintains, not a static region.

```dafny
class C {
  var next: C?
  var value: int
  method M()
    modifies next   // may modify this.next.next and this.next.value, but NOT this.next
  { ... }
}
```
**(real, §7.1.6)**

Non-aliasing is then something you *prove*: `this !in next.Repr`, `a != b`, `Repr !! other.Repr` (disjointness). Leino's 2010 paper calls the design "crude and simple" and "in retrospect ... contributed greatly to the flexibility and simplicity of Dafny".

### What the verifier knows after a call

After `M()` with `modifies S`, every field of every object outside `S` that was allocated before the call is unchanged; fields inside `S` are unknown except what `ensures` says. Functions get a *frame axiom*: if two heaps agree on everything in `reads R`, the function returns the same value (Leino 2010 §1.4). This is where the cost lives: for every call, the solver must reason about which objects are in which sets.

### `old`, `fresh`, `unchanged`, `allocated`

```dafny
assert old(value) == 42;          // field value in the method's pre-state
assert old@L(value) == 43;        // ... at label L
ensures fresh(r)                  // r was allocated during this call
ensures unchanged(`x0)            // field x0 of this has its old value
ensures fresh(Repr - old(Repr))   // every object added to Repr is new
```
**(real fragments, §9.22–9.25)**

`old` affects only heap dereferences: `old(j)` for a local `j` is just `j` (Dafny warns). `fresh(e)` is literally `old(!allocated(e))`.

### Mutation of values: always a copy

Values are immutable, so `s[i := v]`, `m[k := v]` and `s + t` produce new values. No backend performs in-place update even when the old value is dead: the C# runtime's `Sequence.Update` calls `CloneAsArray()` and writes one slot; Rust's `update_index` does `self.to_array().as_ref().clone()`; JavaScript's `Seq.update` does `s.slice()`; Rust `Map::update_index` clones the whole `HashMap`. **(real, runtime sources)**

```rust
pub fn update_index(&self, index: &DafnyInt, value: &T) -> Self {
    let mut result = self.to_array().as_ref().clone();
    result[index.as_usize()] = value.clone();
    Sequence::from_array_owned(result)
}
```

Concatenation is cheaper on C# and Rust: a lazy `ConcatSequence` tree flattened on first indexed read (the upcoming release fixes a Rust stack overflow when dropping long concat chains, `docs/dev/news/6620.fix`). On JavaScript, `Seq.Concat` copies both arrays. So the idiom for performance is to switch to arrays (heap objects with frames), which is exactly IronFleet's lesson: "first, we develop an implementation using immutable value (functional) types ... In the second stage, we replace the value types with mutable heap types" (IronFleet §6.2).

## 6. Linearity, affinity, uniqueness in the types

None in mainline Dafny. The closest relative is a research fork.

**Linear Dafny** (Hance et al., OSDI 2020; Li et al., OOPSLA 2022) added two modes on variables, parameters, fields and sequence elements: `linear` (non-aliased, mutable, must be consumed exactly once) and `shared` (a temporary immutable borrow of a linear value). Linear values are updated in place and freed explicitly; the type checker does the work "with no SMT solving". **(real, VeriBetrKV Figure 2)**

```dafny
function method seq_get<A>(shared s:seq<A>, i:uint64) : (a:A)
function method seq_set<A>(linear s1:seq<A>, i:uint64, a:A) : (linear s2:seq<A>)
function method seq_free<A>(linear s:seq<A>)
method M(a:array<uint64>, o:seq<uint64>, linear l:seq<uint64>, shared s:seq<uint64>) ... {
  linear var l2:seq<uint64> := l;      // ok: consumes l
  linear var l3:seq<uint64> := l;      // error: l already consumed
  var n:uint64 := seq_get(l2, 10);     // ok: borrows l2
  l2 := seq_set(l2, 10, 20);           // ok: consumes l2, then restores l2
  seq_free(l2);                        // ok: consumes l2
  seq_free(l2);                        // error: l2 already consumed
}
```

Linear and ordinary data mix both ways: linear structures can hold ordinary references, and a trusted class `BoxedLinear<A>` stores a linear value inside an ordinary (aliasable) heap object, with `Has()` tracked by the verifier so the value can be taken out only once. Results reported: on the VeriBetrKV storage system (~24K lines at the implementation layer), 91% of code converted to linear reasoning, "28% fewer lines of proofs and 30% shorter verification time overall", and in one module a lemma that took "19s" for 74 lines under dynamic frames (OOPSLA 2022 §6). Mariposa later measured that the linear version was "only slightly more stable" than the dynamic-frames version. The fork was not merged; the same group went on to build Verus, "Verifying Rust Programs using Linear Ghost Types".

## 7. Closures

A lambda captures the *values* of the variables it mentions; for references that means it captures the reference, so it can see later heap changes, which is why lambdas can have `reads` clauses and why function types distinguish `->`, `-->` and `~>` (§5.12, §9.13). Lambdas cannot modify anything ("lambdas are not allowed to modify any memory") and cannot be recursive.

```dafny
method M(a: array<int>)
  requires a.Length > 0
{
  var f: int ~> int := x reads a => x + a[0];   // captures the reference a; reads the heap
  var g: int -> int := x => x + 1;              // total, heap-independent
}
```
**(sketch)**

Closures are first-class values compiled to the target's closures (`Func<>` in C#, JS functions, `Rc<dyn Fn>` in Rust with arguments "always borrowed"). They can be called any number of times; they are not serializable; with `--rust-sync` they become `Send + Sync`. A closure can never outlive anything it refers to, because nothing is ever freed.

## 8. Cyclic and shared data

Cycles are allowed among heap objects (a class field can point anywhere) and impossible among values (datatypes are finite trees; codatatypes are lazily infinite but built by productive recursion, not by mutation). Proving properties of cyclic structures requires the ghost `Repr`/`Valid()` idiom (§1), often with `{:autocontracts}`, an "experimental" rewriter that inserts the standard `Valid()`/`Repr`/`fresh(Repr - old(Repr))` boilerplate (§7.7). `Std.Frames` packages it as a trait (`Validatable` with `Repr`, `Valid()`, `ValidChange()`, `ValidComponent(c)`).

At run time, GC targets collect cycles; Rust and C++ leak them, and Dafny gives no way to break a cycle (`Weak` does not exist at the Dafny level).

Shared immutable data is free on every target: values are immutable, so sharing a `seq` or `map` between structures copies only the reference (C#, Java, JS, Go, Python) or bumps an `Rc` (Rust).

## 9. Resources that are not memory

There are no destructors, `defer`, `using`/`try-with-resources`, or linear "must consume" resources. A resource is modelled as a class or extern with ghost state, and the protocol is a contract. **(sketch)**

```dafny
class {:extern} File {
  ghost var isOpen: bool
  static method {:extern} Open(path: string) returns (r: Result<File, string>)
    ensures r.Success? ==> fresh(r.value) && r.value.isOpen
  method {:extern} Read() returns (r: Result<seq<bv8>, string>)
    requires isOpen modifies this ensures isOpen
  method {:extern} Close()
    requires isOpen modifies this ensures !isOpen
}
```

Because every `ensures` is checked on every return path, including early returns from `:-` ([effects](effects.md#2-errors-failure-compatible-types-and-the-elephant-operator)), a method can *prove* it closed the file whenever it returns. What it cannot do is force callers to call `Close` at all (no linearity), or survive a halt: a failing `expect` or a target exception skips everything. The shipped standard library avoids handles entirely: `Std.FileIO.ReadBytesFromFile(path)` reads the whole file and returns a `Result` (JavaScript extern: `fs.readFileSync`).

## 10. Effects, continuations and async

Not applicable to memory: Dafny has no continuations, async or fibers. Iterators are the only suspended computation: an `iterator` compiles to a class (a heap object) whose `MoveNext` resumes the body, with ghost `_new` tracking objects it allocated and `_reads`/`_modifies` sets ([effects](effects.md#5-iterators-and-actions)).

## 11. Concurrency

Dafny is sequential; the manual says it "does not support any native concepts for spawning or controlling concurrent execution". The `{:concurrent}` attribute marks a function or method as safe to run concurrently from target-language code, and "Currently, the only way to satisfy this requirement is to ensure that the specification ... includes the equivalent of `reads {}` and `modifies {}`" (§11.2.6). `Std.Concurrent` provides `Lock`, `AtomicBox<T>` and `MutableMap<K,V>` whose contracts are axioms implemented per target (Java, C#, Go, Python, JS; the JS `MutableMap` is a plain map since Node runs one thread). **(real, `Std/TargetSpecific/Concurrent-notarget-java-cs-js-go-py.dfy`)**

```dafny
class AtomicBox<T> {
  ghost const inv: T -> bool
  constructor (ghost inv: T -> bool, t: T)
    requires inv(t)
    ensures this.inv == inv
  method Get() returns (t: T)
    reads {}
    ensures inv(t)
  method Put(t: T)
    reads {}
    requires inv(t)
}
```

The pattern is "the only thing you know about shared state is an invariant" (no linearizability). On Rust, `--rust-sync` "Ensures that all values implement the Sync and Send traits" by switching `Rc` to `Arc` and cells to locks; the upcoming release fixes lost elements and crashes when several threads read one sequence (`6620.fix`). Data-race freedom across threads is not proved by Dafny.

## 12. Escape hatches

| Hatch | What it allows | Checked? |
| --- | --- | --- |
| `{:extern}` classes, methods, types | Arbitrary target code with a Dafny contract | Contract assumed; `dafny audit` lists it. Extern classes must compare by identity or "a compiled program can contradict what was verified" (User Guide §13.8.2.1) |
| `--raw-pointers` (Rust, hidden) | Raw pointers instead of `Rc` | No deallocation exists, so no unsafety, only leaks |
| `{:rust_rc false}` on a datatype | Unboxed struct instead of `Rc<D>` | Codegen choice |
| `dafny_runtime_conversions` (Rust) | `unsafe fn dafny_class_to_rc_struct`, `dafny_array_to_vec`... | Rust `unsafe`, outside Dafny |
| `{:nativeType}` | Native integers | Range must be proved |
| `assume`, `{:axiom}` | Any fact about the heap | `dafny audit` |

There are no raw pointers, pointer arithmetic, custom allocators or arenas in the language.

## 13. What can still go wrong

| Failure | Possible? | Why |
| --- | --- | --- |
| Null dereference | No (verified code) | Non-null types + obligations |
| Out-of-bounds | No | Obligations |
| Use-after-free, double free | No | Nothing is freed |
| Dangling reference into a dead frame | No | No stack objects or borrowed references |
| Data race | Yes, if target code runs Dafny concurrently outside `{:concurrent}` discipline | Not modelled |
| Leak | Yes | Anything reachable under GC; cycles under Rust/C++ RC; everything under `--raw-pointers` |
| Out of memory | Yes | The logic has unbounded memory; on JS, `int` arithmetic allocates a BigNumber per operation |
| Stack overflow | Yes | Recursion depth is not modelled; Rust concat-tree drop overflowed until the upcoming fix; tail calls are optimized only for self-recursive methods/functions marked or detected (`{:tailrecursion}`) |
| Quadratic time from copies | Yes | Every value update copies (§5); JS sets and maps use linear search (`Set.contains` loops over an array) |
| Compiled program contradicting the proof | Yes | Untrusted compilers; e.g. extern equality, 32-bit array limits ("not all target programming languages can represent arrays larger than the maximum signed 32-bit integer", User Guide §13.6.1.4) |

## 14. Proofs and erasure

The prover *is* the memory checker here, the reverse of Rust. The heap is part of the logic: Boogie models it as a polymorphic map `⟨α⟩[Ref, Field α]α`, `o.f` is `H[o, C.f]`, each function takes the heap as an argument, and a function's `reads` clause becomes a frame axiom over two heaps (Leino 2010 §1.4). **(real, Leino 2010, the frame axiom for `function F(x: T) reads R`)**

```
(∀H, K : HeapType, this: [[C]], x: [[T]] •
   GoodHeap(H) ∧ GoodHeap(K) ∧
   (∀⟨α⟩ o: Ref, f: Field α • o ≠ null ∧ [[o ∈ R]] ⇒ H[o, f] = K[o, f])
   ⇒ C.F(H, this, x) = C.F(K, this, x))
```

Ghost state about memory (`Repr`, abstract `List` views, `isOpen`) is erased at compile time with all other ghost code. Two-state predicates and lemmas (`twostate predicate Increasing(c: Cell) reads c { old(c.data) <= c.data }`) let proofs relate heaps at different program points, with `new` parameters for objects allocated in between (§6.3.4). The allocation state is also in the logic, which is why quantifiers over types that may contain references need `(!new)` or bounds ([type-system](type-system.md#9-generics-and-type-characteristics)).

The cost, measured: Linear Dafny's authors moved 91% of VeriBetrKV off this encoding precisely because "the SMT solver must then reason about these arbitrarily complex expressions, which provides programmers with great flexibility, but painfully slows verification", and because errors mix "something deep about the invariants" with "just a missing non-aliasing requirement" (VeriBetrKV §5).

## 15. Other targets

Every Dafny target is "other"; there is no native backend. The memory model per target is §2–3's table. JavaScript specifics: `int` is a `bignumber.js` object per value, `seq<char>` may be a JS string or an array of `CodePoint` objects, sets and maps are arrays with linear-time membership, objects are plain JS objects with `_tname`, and the runtime is CommonJS (`require('bignumber.js')`). See [runtime](runtime.md#4-the-javascript-backend).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| Dafny-to-Rust output "at most 22% slower than native Rust implementations" in 9 of 10 benchmarks, 2 at parity | Mayer et al., Dafny 2025 workshop abstract | Workshop abstract; benchmarks not read |
| VeriBetrKV (C++ backend, linear types): query performance similar to unverified databases; insertion "24× faster than unverified BerkeleyDB and 8× slower than RocksDB" | Hance et al., OSDI 2020 | Peer-reviewed; custom backend and fork |
| AWS AuthV2 (custom Dafny-to-Java compiler) computes decisions "three times faster than AuthV1" | Chakarov et al., ICSE 2025 | Compared against the legacy engine, not against hand-tuned Java; used a non-standard compiler |
| IronRSL "competitive with an unverified baseline" | IronFleet §7 | C# backend with heap-optimized second-stage code |

No source measures the stock JavaScript backend's performance; the runtime code (§5, §15) suggests heavy costs for integer- and collection-heavy code.

## 17. What it costs the programmer

The annotation burden moves from types to specifications. A method that mutates an object graph needs `modifies` sets, the objects need `Repr` and `Valid()`, constructors need `fresh(Repr)`, and postconditions need `fresh(Repr - old(Repr))` to tell callers nothing old was absorbed. Loops inherit the method's `modifies` clause and may need their own to keep facts about objects they don't touch. **(real, §8.15.3, with the checked error)**

```dafny
method M0(c: Cell, d: Cell)
  requires c != d
  modifies c, d
  ensures c.data == d.data == 100
{
  c.data, d.data := 100, 0;
  var i := 0;
  while i < 100
    invariant d.data == i
    // Needs "invariant c.data == 100" or "modifies d" to verify
  {
    d.data := d.data + 1;
    i := i + 1;
  }
}
```

```
text.dfy(12,2): Error: a postcondition could not be proved on this return path
text.dfy(8,17): Related location: this is the postcondition that could not be proved
```

The error points at the postcondition, not at the missing frame: the user must infer that the loop havocked `c`. VeriBetrKV's authors make the same complaint (§14). In exchange, no lifetime annotations, no borrow checker, and arbitrary aliasing patterns are expressible: Linear Dafny's authors note that dynamic frames let them verify "highly-aliased code that would require run-time checks or unsafe code in Rust".

## 18. Rosetta: six small tasks

### 1. In-place map over a uniquely held array

Arrays are the only mutable sequences. The method states the frame and relates new contents to old. **(sketch)**

```dafny
method DoubleAll(a: array<int>)
  modifies a
  ensures forall i :: 0 <= i < a.Length ==> a[i] == 2 * old(a[i])
{
  forall i | 0 <= i < a.Length {
    a[i] := 2 * a[i];         // simultaneous assignment; no allocation
  }
}
```

Memory: no allocation; the target array is mutated in place. "Uniquely held" is not a concept; `modifies a` lets callers keep facts about every other object. With a `seq<int>` instead, `seq(|s|, i requires 0 <= i < |s| => 2 * s[i])` allocates a new sequence every time.

### 2. Call a closure twice

```dafny
function ApplyTwice<T>(f: T ~> T, x: T): T
  requires forall y :: f.requires(y)
  reads f.reads
{
  f(f(x))
}

method Main() {
  var a := new int[1];
  a[0] := 5;
  var add := (y: int) reads a => y + a[0];   // captures the reference a
  print ApplyTwice(add, 1), "\n";            // 11
}
```
**(sketch; the `reads f.reads` pattern is real, §7.1.5)**

Memory: the closure holds a reference to the array; calling it twice is fine; the array is reclaimed by the target GC (or `Rc`) when both are unreachable. If `f` were total and heap-free, the signature would be `f: T -> T` with no `requires`/`reads`.

### 3. Doubly linked list with back pointers: build and free

```dafny
class DNode {
  var val: int
  var prev: DNode?
  var next: DNode?
  constructor (v: int) ensures val == v && prev == null && next == null { val := v; prev := null; next := null; }
}

method Pair() returns (a: DNode, b: DNode)
  ensures fresh(a) && fresh(b) && a.next == b && b.prev == a
{
  a := new DNode(1);
  b := new DNode(2);
  a.next := b;      // allowed: a and b are fresh
  b.prev := a;      // a cycle between two heap objects
}
```
**(sketch)**

Building is easy; proving list invariants needs a ghost `Repr` and a `Valid()` stating `forall n :: n in Repr && n.next != null ==> n.next.prev == n`, with frames over `Repr`. Freeing: there is no statement. Under GC targets the cycle is collected once unreachable; under the Rust backend (`Rc`) and C++ (`shared_ptr`) it leaks.

### 4. Open a file, use it, guarantee it is closed

Using the sketched `File` extern from §9: **(sketch)**

```dafny
method FirstLine(path: string) returns (r: Result<seq<bv8>, string>)
{
  var f :- File.Open(path);          // on failure: returns early; nothing to close
  var data := f.Read();
  f.Close();                          // must happen before any further early return
  var bytes :- data;                  // propagate a read error only after closing
  return Success(bytes);
}
```

To *guarantee* closing, `File` would need an owner-level invariant the caller's postcondition can mention (e.g., `ensures forall g: File :: fresh(g) ==> !g.isOpen` over a ghost registry of opened files); every return path, including the two `:-` exits, is then checked. If `Read` threw a target-language exception or an `expect` failed, the method never returns and nothing runs. The shipped library sidesteps handles with `Std.FileIO.ReadBytesFromFile(path): Result<seq<bv8>, string>`.

### 5. Share a large immutable value between two concurrent tasks

Dafny cannot spawn tasks. The verified part is a `{:concurrent}` function over an immutable value; the target code runs it on two threads. **(sketch)**

```dafny
function {:concurrent} CountZeros(s: seq<int>): nat
  reads {}
{
  if |s| == 0 then 0 else (if s[0] == 0 then 1 else 0) + CountZeros(s[1..])
}
```

```csharp
// C# host (sketch): the Dafny seq compiles to an immutable ISequence<BigInteger>
var big = /* Dafny-built sequence */;
var t1 = Task.Run(() => __default.CountZeros(big));
var t2 = Task.Run(() => __default.CountZeros(big));
```

Memory: no copy; both threads read the same immutable object. On Rust, the value must be compiled with `--rust-sync` to be `Send + Sync` (`Arc` instead of `Rc`). Dafny proves nothing about the concurrency itself.

### 6. Use after free / use after move

There is no free and no move, so the program is accepted and works. **(sketch)**

```dafny
method Give(c: Cell) modifies c { c.data := 0; }

method UseAfterGive() {
  var c := new Cell;
  Give(c);
  c.data := 7;        // fine: c is still a valid reference; GC keeps it alive
  print c.data, "\n";
}
```

What the verifier does track is *rights*: if `UseAfterGive` had `modifies {}` and `c` were a parameter rather than a fresh object, `c.data := 7` would fail with "modified field could not be proved to be in the current modifies clause". In the Linear Dafny fork, the analogous linear program is a type error ("error: l2 already consumed", §6).

## 19. Takeaways as options

- **Frames as an aliasing discipline without ownership types.** Arbitrary aliasing is expressible and errors appear only where frames matter. Cost: every frame is an SMT obligation; the largest Dafny systems moved 91% of their code off it for speed (Linear Dafny), and frame errors surface as unrelated postcondition failures.
- **Immutable mathematical collections as the default data.** Specs and code share one vocabulary (`seq`, `set`, `map`, `multiset`), and sharing is free. Cost without uniqueness: every update copies. An option is Lean/Koka-style reuse when the count is 1, which no Dafny backend does.
- **Function-by-method as the bridge from values to mutation.** Spec over values, implementation over arrays, proved equal. Cost: two definitions.
- **Hybrid linear + SMT (Linear Dafny's design).** Linear types for the common unaliased case, `BoxedLinear`-style escape into verified aliasing for the rest. Cost: two systems to learn; the hybrid was never adopted upstream.
- **Leaving reclamation to the target.** Simple semantics and portable verification. Cost: performance and leak behaviour differ per target, and an RC target (Rust, C++, or LLVM without GC) leaks every cycle the language allows.
- **`{:concurrent}` = empty frames.** A cheap, checkable criterion for "safe to call from any thread". Cost: it excludes all shared mutable state, which then lives in trusted externs.

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

- [rattle/overview.md](../rattle/assessment.md#beside-lean-4-bend-2-f-dafny) gives Dafny's memory as "GC (Dafny)". That holds for five of seven targets; the Rust and C++ backends use reference counting (`Rc`/`shared_ptr`) and leak cycles, and Rust's hidden `--raw-pointers` mode never frees.
- The same table says Dafny is "code + ghost spec language in one syntax" with proof automation "SMT (Z3) is the default". Correct, with one refinement: Z3 is not a default but the only supported solver in practice (Mariposa found cvc5 could not parse Dafny's queries).

## Sources

- Dafny Reference Manual (repo `docs/DafnyRef/`, commit `44eac13`): §1 Introduction (Node example), §5.1–5.3 (value vs reference types, `(!new)`), §5.9–5.12 (traits, arrays, iterators, arrows), §6.3.4 (two-state), §6.4.6 (`older`), §7.1.4–7.1.6, §7.7 (`autocontracts`), §8.15.3 (loop framing), §9.13, §9.22–9.25, §11.1.2, §11.2.6, §12.6; User Guide §13.6.1.4, §13.8.2.1.
- `docs/DafnyRef/integration-rust/IntegrationRust.md` (Rust type mapping, `--raw-pointers`, no deallocation).
- Runtime sources: `Source/DafnyRuntime/DafnyRuntime.cs` (`Sequence.Update`, `ImmutableHashSet`/`ImmutableDictionary`), `DafnyRuntimeJs/DafnyRuntime.js` (array-backed `Set`/`Map`/`Seq`, BigNumber), `DafnyRuntimeRust/src/lib.rs` (`Object`, `Ptr`, `deallocate`, `Sequence::update_index`, concat drop), `DafnyRuntimeRust/Cargo.toml` (`sync`, `small-int` features); `Source/DafnyCore/Options/CommonOptionBag.cs` (`--raw-pointers`); `Source/DafnyCore/Backends/Cplusplus/CppCodeGenerator.cs` (`shared_ptr`).
- Standard library: `Source/DafnyStandardLibraries/src/Std/{Frames.dfy, TargetSpecific/Concurrent-*.dfy, FileIOInternalExterns/.../FileIO.js}`.
- `docs/dev/news/6620.fix` (Rust concat drop, `--rust-sync` reads).
- Leino, "Dafny: An Automatic Program Verifier for Functional Correctness", LPAR 2010 (heap and frame-axiom encoding): https://www.microsoft.com/en-us/research/wp-content/uploads/2016/12/krml203.pdf
- Hance et al., "Storage Systems are Distributed Systems (So Verify Them That Way!)", OSDI 2020, §5 (linear Dafny, C++ backend): https://www.usenix.org/conference/osdi20/presentation/hance
- Li et al., "Linear Types for Large-Scale Systems Verification", OOPSLA 2022: https://homes.cs.washington.edu/~jlli/papers/oopsla2022.pdf
- Hawblitzel et al., IronFleet, SOSP 2015, §6.2 (functional first, heap second).
- Zhou et al., Mariposa, FMCAD 2023 (linear vs dynamic frames stability).
- Mayer et al., "Performant, Readable and Interoperable Rust from Dafny", Dafny 2025 workshop: https://popl25.sigplan.org/details/dafny-2025-papers/14/Performant-Readable-and-Interoperable-Rust-from-Dafny (abstract only).
- Chakarov et al., ICSE 2025 (AuthV2 performance).
