# Dafny: effects

Dafny has no effect system, no handlers, no async and no concurrency. What it has instead is a split between *functions* (pure, deterministic, terminating expressions that may only read the heap locations named in `reads`) and *methods* (statements that may allocate, write the locations named in `modifies`, print, be nondeterministic and, with `decreases *`, diverge). Errors are values: a *failure-compatible* return type plus the `:-` ("elephant") operator gives early return in the style of Rust's `?`. Concurrency and distribution are modelled in specifications (IronFleet's state machines and refinement) or delegated to target-language code through `{:concurrent}` and trusted externs. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from the Dafny Reference Manual or standard library at repo commit `44eac13` (2026-12-21), **(sketch)** when written for this page.

---

## 1. Functions versus methods: the only effect split

| | `function` / `predicate` | `method` |
| --- | --- | --- |
| Body | Expression | Statements |
| Heap reads | Only `reads` frame (default: nothing) | Anything (unless `--reads-clauses-on-methods`) |
| Heap writes | None | `modifies` frame + freshly allocated objects |
| Allocation | No (except inside a `by method` body, invisible to callers) | Yes |
| Determinism | Required (same args + same frame ⇒ same result) | Not required (`:|`, `*`) |
| Termination | Always proved | Proved unless `decreases *` |
| `print` | No (except in `by method` bodies, unless `--track-print-effects`) | Yes |
| Callable in expressions/specs | Yes | No |

So "effect rows" in Dafny are fixed: the `reads`/`modifies` frames are the only parameterized part, and they describe *where* in the heap, not *what kind* of effect. A function's result type `A ~> B` records that it may read the heap; `A --> B` that it may not but may have a precondition; `A -> B` that it is total and heap-independent ([type-system §5](type-system.md#5-subset-types-the-refinement-types)).

`function … by method` is the escape: a pure spec function whose compiled implementation is a method that may allocate and loop, proved to return the spec's value and to modify nothing pre-existing (§6.4.3).

### Print as an opt-in tracked effect

By default `print` is untracked. With `--track-print-effects`, "a compiled method, constructor, or iterator is allowed to have print effects only if it is marked with `{:print}`", overriding methods may be `{:print}` only if the overridden one is, and function-by-method bodies may not print (§11.2.13). This is the one place Dafny has an effect annotation in the usual sense, and it is a flag. **(sketch)**

```dafny
method {:print} Log(s: string) { print s, "\n"; }
method Quiet() { Log("x"); }     // error under --track-print-effects
```

### Nondeterminism

`x := *` (havoc) and `var x :| P(x)` (assign-such-that) are nondeterministic in methods. In expressions, a compiled let-such-that must be uniquely determined ("to be compilable, the value of a let-such-that expression must be uniquely determined", 19 occurrences in the test corpus). `--enforce-determinism` forbids nondeterministic statements, iterators and constructor-less classes in compiled code and disables auto-initialization (§12.6). The standard library was made compatible with it in 4.11 by removing `Seq.SetToSeq`.

## 2. Errors: failure-compatible types and the elephant operator

Dafny has no exceptions. A type is *failure-compatible* if it has `IsFailure()`, optionally `PropagateFailure()` and, if it carries a value, `Extract()`. **(real, §8.6.1)**

```dafny
datatype Outcome<T> =
| Success(value: T)
| Failure(error: string)
{
  predicate IsFailure() {
    this.Failure?
  }
  function PropagateFailure<U>(): Outcome<U>
    requires IsFailure()
  {
    Failure(this.error) // this is Outcome<U>.Failure(...)
  }
  function Extract(): T
    requires !IsFailure()
  {
    this.value
  }
}
```

`j, k :- Callee(i);` desugars to a call, a check and an early return through the caller's *first* out-parameter. **(real, §8.6.4)**

```dafny
var tmp;
tmp, k := Callee(i);
if tmp.IsFailure() {
  rr := tmp.PropagateFailure();
  return;
}
j := tmp.Extract();
```

Variants: `:- expect` halts the program on failure (compiled check), `:- assert` makes success a proof obligation, `:- assume` assumes it. The same operator works in expressions (`var x :- E; body`, "let or fail"). The standard library's `Std.Wrappers` provides `Option`, `Result` and `Outcome` with these members.

The manual itself lists the costs (§8.6.8–8.6.9): failure travels only through callers that "have a failure-compatible first out-parameter, ... called in a `:-` statement"; "it is inconvenient to mix types such as `Outcome` and `Status` above within the same program", so "one such failure-compatible type should be used for an entire program", and libraries should share it. There is no error type union: two libraries with different `Result` types need explicit conversion. The upcoming release adds a verifier check that the LHS receiving `Extract()` differs from other LHSs (6624) and fixes a crash when it is an array element.

### Halting

`expect E, msg` compiles to a run-time check that "halts immediately" with `msg` printed; the verifier treats it as `assume E`. Halts are the only abrupt termination besides target-language exceptions (stack overflow, out-of-memory, extern throws), and Dafny's logic does not model any of those: a postcondition holds only *if* the method returns.

## 3. Functions as values: `requires` and `reads`

Every function value `f` carries `f.requires(x): bool` and `f.reads(x): set<object>` as ghost functions, so higher-order code passes effects and preconditions through explicitly. **(real, §7.1.5)**

```dafny
function Sum(f: int ~> real, lo: int, hi: int): real
  requires lo <= hi
  requires forall i :: f.requires(i)
  reads f.reads
  decreases hi - lo
{
  if lo == hi then 0.0 else
    f(lo) + Sum(f, lo + 1, hi)
}
```

The full eta-expansion of a Dafny function is therefore `x requires F.requires(x) reads F.reads(x) => F(x)` (§9.13). Lambdas cannot write memory and have no `ensures` ("the body is never opaque"). There is no method-typed value: you cannot pass a method around. `Std.Actions.GenericAction<I, O>` fills that gap as a trait, described by its docs as "the logical last step in the progression of arrow types, from the total, heap-independent `->`, to the partial but still heap-independent `-->`, to the heap-reading `~>`. A generic action is thus like a function that can also modify the heap."

## 4. Non-termination

Functions, lemmas and ghost methods must terminate. Methods and loops may opt out with `decreases *`, which is contagious upward ("A method that contains a possibly non-terminating loop or a call to a possibly non-terminating method must itself be declared as possibly non-terminating", §7.1.3). Partial correctness still holds. A server loop is written as: **(sketch)**

```dafny
method Serve(s: Server)
  requires s.Valid()
  modifies s.Repr
  decreases *
{
  while true
    invariant s.Valid()
    decreases *
  {
    s.HandleOne();
  }
}
```

This is close to design open question 3's "`partial` marker" option: divergence is a declared property of a method, visible to callers, and excluded from anything usable in specifications. Coinductive datatypes and greatest predicates give a second, *logical* treatment of infinite behaviour (productive corecursion, `Stream` values), usable in specs.

## 5. Iterators and actions

An `iterator` is a CLU-style coroutine compiled to a class with `MoveNext()`, yield-parameter fields, and ghost history fields (`xs` for yield-parameter `x`). **(real, §5.11)**

```dafny
iterator Gen(start: int) yields (x: int)
  yield ensures |xs| <= 10 && x == start + |xs| - 1
{
  var i := 0;
  while i < 10 invariant |xs| == i {
    x := start + i;
    yield;
    i := i + 1;
  }
}
```

The manual is frank: "It is regrettably tricky to use iterators. The language really ought to have a `foreach` statement", and "The design of iterators is under discussion and may change". Iterators are forbidden under `--enforce-determinism`, unsupported by the Java backend, and require `invariant i.Valid() && fresh(i._new)` at use sites. The 4.11 standard library adds `Std.Actions` (enumerators, producers, consumers as traits with `Valid()`/`Repr` and history-based specs) as the intended replacement.

## 6. Concurrency and distribution: modelled, not built in

### In the language

None. "Dafny is a sequential language and does not support any native concepts for spawning or controlling concurrent execution, it does support restricting the specification of declarations such that it is safe to execute them concurrently" (§11.2.6): `{:concurrent}` requires `reads {}` and `modifies {}` (or `{:assume_concurrent}` to override). `Std.Concurrent` supplies `Lock`, `AtomicBox<T>` and `MutableMap<K,V>` as `replaceable` modules whose methods are trusted externs per target, specified only by an invariant on stored values ([memory §11](memory.md#11-concurrency)).

### IronFleet: concurrency as state machines plus reduction

IronFleet (SOSP 2015) verified a Paxos-based replicated state machine (IronRSL) and a sharded key-value store (IronKV), safety and liveness, in Dafny. The method has three layers: a high-level spec state machine, a distributed protocol, and an implementation. Proofs between the first two are TLA-style refinement with a hand-built embedding of TLA's □ and ♦ ("we define □ and ♦ to be opaque by default"); proofs between the last two are ordinary Hoare-logic Dafny.

Interleaving is removed by a *reduction-enabling obligation* enforced on every host step: "A step may perform at most one time-dependent operation ... The step must perform all receives before this time-dependent operation, and all sends after it." Dafny enforces it through a ghost journal of I/O events in the trusted main loop. **(real, IronFleet Figure 8)**

```dafny
method Main() {
  var s := ImplInit();
  while (true)
    invariant ImplInvariant(s);
  {
    ghost var journal_old := get_event_journal();
    ghost var ios_performed:seq<IoEvent>;
    s, ios_performed := ImplNext(s);
    assert get_event_journal() == journal_old + ios_performed;
    assert ReductionObligation(ios_performed);
  }
}
```

The paper notes that "a machine-checked proof that this obligation enables reduction is future work; instead, we sketch an informal argument". Other lessons that generalize: put invariants on the monotonic set of sent messages (a free history variable); write the implementation first with immutable values, then optimize to heap types; structure protocols with *always-enabled actions* to simplify liveness proofs. Effort: about 3.7 person-years.

VeriBetrKV (OSDI 2020) applied the same method to a storage system, treating the disk as an asynchronous environment and crash recovery as part of the state machine.

### What target code does

In practice concurrency lives in the host: the AWS libraries are synchronous Dafny called from Java/.NET/Rust code that owns threads; the MPL README notes "The `KmsAsyncClient` and `DynamoDBAsyncClient` are not supported, only the synchronous clients".

## 7. Async, cancellation, resources

No async, no futures, no cancellation, no `defer`/finalizers. Resources are modelled with ghost state and contracts ([memory §9](memory.md#9-resources-that-are-not-memory)). An I/O action in Dafny is a method with a `modifies` clause over an extern object, and its effect on the world is whatever ghost state that object's contract exposes.

## Scorecard for the new language's effect goals

| Goal | Dafny |
| --- | --- |
| Algebraic effects and handlers | No |
| Effects visible in types | Only reads/writes of heap objects (frames) and print (flag); arrow kinds `->`/`-->`/`~>` |
| Typed errors without exceptions | Yes: failure-compatible types + `:-`; one shared result type recommended |
| Divergence as a declared property | Yes: `decreases *` on methods, contagious |
| Concurrency | No; `{:concurrent}` = empty frames; distributed systems via user-built state-machine refinement |
| Layers / dependency injection | `replaceable module` and abstract module imports at build time; nothing at run time |

## What a new language could take (options)

- **Frames as a precise "what it touches" effect**, checkable by an SMT solver and usable for parallel-safety (`{:concurrent}` ⇔ empty frames). Cost: frames are SMT obligations, not type checks.
- **`:-` with a failure-compatible protocol** (`IsFailure`/`PropagateFailure`/`Extract`) plus `:- expect`/`:- assert` variants. Cost: one canonical result type per ecosystem.
- **`decreases *` as an explicit, contagious divergence marker**, and coinduction for infinite behaviours in specs.
- **IronFleet's reduction-enabling obligation** as a pattern for verifying event-loop code: receives before one time-dependent op, sends after.

## What to leave (options)

- **No effect polymorphism.** Higher-order code must thread `f.requires`/`f.reads` manually, and methods cannot be passed as values; `Std.Actions` rebuilds this as a trait hierarchy with quantified history predicates.
- **Iterators bolted onto classes** with ghost history fields the manual calls "regrettably tricky".
- **Concurrency entirely in trusted externs**, specified by invariants only.

## Sources

- Dafny Reference Manual (repo `docs/DafnyRef/`, commit `44eac13`): §5.11 (iterators), §5.12 and §9.13 (arrows and lambdas), §6.4.1–6.4.3 (functions, by method), §7.1.3 (`decreases *`), §7.1.5 (reads), §8.6 (`:-`, read in full), §8.16 (print), §8.19 (expect), §11.2.6 and §11.3.1 (`{:concurrent}`), §11.2.13 (`{:print}`), §12.6 (`--enforce-determinism`).
- Standard library: `Source/DafnyStandardLibraries/src/Std/Actions/Actions.md`, `Std/TargetSpecific/Concurrent-*.dfy`, `Std/Wrappers.md`; `RELEASE_NOTES.md` 4.11.0; `docs/dev/news/6624.fix`, `update-with-failure-array-lhs.fix`.
- Hawblitzel et al., "IronFleet: Proving Practical Distributed Systems Correct", SOSP 2015, §2–4, §6, §7: https://www.microsoft.com/en-us/research/wp-content/uploads/2015/10/ironfleet.pdf
- Hance et al., "Storage Systems are Distributed Systems (So Verify Them That Way!)", OSDI 2020: https://www.usenix.org/conference/osdi20/presentation/hance
- `aws/aws-cryptographic-material-providers-library` README (synchronous clients only), fetched 2026-12-20.
