# Vine: runtime

Interaction nets, how a function becomes a net, Ivy and the IVM, performance, and the compiler. Back to [overview](overview.md). The verdict these facts feed is the [assessment for open question 1](assessment.md#assessment-for-open-question-1).

The docs' *Ivy and the IVM* section says it is "significantly out of date" since the **Hedera** rewrite of Ivy ([#544](https://github.com/VineLang/vine/issues/544), closed Apr 2026); where the current source differs, both are shown. Net diagrams and the compiled net in [§2](#2-how-a-function-becomes-a-net) are **illustrative**, hand-written, not compiler output (we did not build Vine).

---

## 1. Interaction nets in five pictures

### Agents, ports, active pairs

An agent has one **principal** port (`●`) and *n* auxiliary ports. Wires join ports pairwise. Two agents joined principal-to-principal form an **active pair**, the only place a rewrite can happen.

```
      a   b                         c   d
       \ /                           \ /
        γ ●━━━━━━━━━━━━━━━━━━━━━━━━━● δ          ← active pair (γ, δ)
```

### The three combinators (Lafont 1997; symmetric form, Mazza)

| Agent | Arity | Role |
| --- | --- | --- |
| γ (constructor) | 2 aux | Pairs, λ, application, data constructors |
| δ (duplicator) | 2 aux | Copying (the only way to use something twice) |
| ε (eraser) | 0 aux | Dropping (the only way to use something zero times) |

Three rule shapes cover every pair:

```
ANNIHILATE (same kind):      a   b       c   d           a ─────── c
                              \ /         \ /       ⟹
                               γ ●━━━━━━━● γ              b ─────── d

COMMUTE (different kinds):   a   b       c   d           a       b
                              \ /         \ /             │       │
                               γ ●━━━━━━━● δ       ⟹    δ       δ
                                                          │ ╲   ╱ │
                                                          │   ╳   │
                                                          │ ╱   ╲ │
                                                          γ       γ
                                                          │       │
                                                          c       d

ERASE (ε meets anything):     a   b                       a ── ε
                               \ /                  ⟹
                                γ ●━━━━━━━● ε             b ── ε
```

Commute is how a δ copies a γ (a data structure) and how an ε deletes one, one node at a time. Every rule is **local** (touches two agents), **linear** (each wire used once), and creates no new active pair that overlaps another. In the language, δ and ε surface as the `Fork` and `Drop` traits ([type-system](type-system.md#fork-and-drop-linearity-as-flexibility)).

### Strong confluence

Because two active pairs never share an agent, reducing one cannot disable or change another. Consequences:

```
net N with redexes r1, r2, r3   →   any order, any interleaving, any number of threads
                                →   same normal form, same number of interactions
```

This is the source of both selling points: **implicit parallelism** (every active pair is independent work) and a **deterministic cost model** (IVM's interaction count is identical on every machine, see [§4](#4-statistics-and-performance)).

### Optimal sharing, and the dup-of-dup ("oracle") problem

Encoding λ-terms with γ for λ/application and δ for sharing gives Lamping/Lévy *optimal* reduction: a redex under a λ that is shared is reduced once, not once per copy. The catch is when a δ must copy a net that itself contains δs:

```
   δ₁ ●━━━━━━━● δ₁        same label ⇒ ANNIHILATE  (correct if they are the same "fan" pair)
   δ₁ ●━━━━━━━● δ₂        different  ⇒ COMMUTE     (correct if they are unrelated)
```

The rule chosen must depend on whether the two fans came from the same sharing point, which is not visible locally. Full optimal reduction adds bookkeeping ("brackets/croissants", the **oracle**) that restores correctness for all λ-terms at a cost that often dominates. Practical runtimes (HVM, IVM) drop the oracle and instead use **labels** on fans: correct whenever a duplicator never ends up duplicating a copy of itself, incorrect otherwise. Ivy has "a (theoretically) unlimited number" of labels, and IVM only lets a combinator copy a global net if the combinator's label "does not appear in the global net (or any global net transitively referenced)": a cheap static guard against exactly this hazard.

Vine sidesteps most of it by design: values are mostly first-order data, copying is explicit (`Fork`), and the language is strict-ish rather than optimal-λ.

### Vicious circles

A net can wire a value back into its own input. That reduces to a cycle with no active pair left: a **deadlock**, visible as memory never freed.

```
x = add(x, 1)       // no principal port ever meets a value → "vicious circle"
```

IVM reports it via the memory stats: "if they differ, that indicates that there was a vicious circle in the interaction net." Keep this in mind for the [assessment](assessment.md#position-c-inverse-values-as-the-model-for-outputs-and-cycles): a circular Alchemy binding without a stub is the same thing.

---

## 2. How a function becomes a net

### λ-calculus encoding (the textbook view)

```
λx. body       :  γ ● principal = the function      aux = (x, body)
f a            :  γ ● principal → f                  aux = (a, result)
use x twice    :  x ── δ(x₁, x₂)
x unused       :  x ── ε
```

β-reduction is one γ-γ **annihilation**: `a` is wired to `x`, `body` to `result`. Substitution is free; copying the argument is paid lazily by the δ, one node per commute.

### A Vine function (illustrative)

```vi
fn double(x: N32) -> N32 {
  x + x
}
```

Hand-written net in the documented (pre-Hedera) Ivy syntax. `x` is used twice, so it is forked; `+` is an extrinsic function agent.

```iv
::double {
  fn(x out)             // root tree: a `fn` combinator, aux = (argument, result)
  x = dup(x0 x1)        // Fork: a combinator with label `dup`
  x0 = @add(x1 out)     // extrinsic fn: principal waits for x0, aux = (other operand, result)
}

::main {
  fn(io io)             // pass IO straight through
  ::double = fn(21 r)   // call: wire a `fn` agent to the global `::double`
  r = _                 // drop the result
}
```

Reduction trace (illustrative counts):

```
1. Expand    ::double ● fn(21 r)            global replaced by its net
2. Annihilate fn ● fn                        x := 21,  out := r
3. Copy      21 ● dup                        number copied: x0 := 21, x1 := 21
4. Call      21 ● @add(21 r)                 r := 42
5. Erase     42 ● _
```

Five interactions. A native `lea eax, [rdi+rdi]` is one instruction; that ratio is the interpretation overhead question in [§4](#4-statistics-and-performance).

### In current (Hedera) Ivy

Names are structured (`path#payload[children]`); the program is a set of link statements. Real example from the repo (`ivm/examples/hi.iv`):

```iv
// Prints `Hi\n`.
iv:main {
  ^ = ivm:x(io0 io_final)
  io0 = ivm:ext:merge[root:io:print_char](ivm:n32#72 io1) // 72 = 'H'
  io1 = ivm:ext:merge[root:io:print_char](
    // 73 = 'I'; lowercase by xoring with 32
    char { ivm:n32#73 = ivm:ext:merge[vi:n32:xor](ivm:n32#32 char) }
    io2
  )
  io2 = ivm:ext:merge[root:io:print_char](ivm:graft[:constants:newline] io3)
  io_final = io3
}

:constants:newline { ^ = ivm:n32#10 }
```

Conditionals are agents whose *names* carry both branch nets (`vi:bool:if[:f:true, :f:false](out)`), so branches are fixed at compile time (#544). The in-memory structures (`FlatNet`, `FlatNode`, `Name`) are on [metaprogramming](metaprogramming.md#a-program-is-already-a-data-structure).

---

## 3. Ivy, the interaction system, the IVM

### Interaction system (documented, pre-Hedera)

| Agent | Arity | Notes |
| --- | --- | --- |
| Combinator | 2 | Unlimited labels; same label annihilates, different commutes |
| Eraser | 0 | |
| Global | 0 | Named net, expands on demand (lazy code loading) |
| Extrinsic value | 0 | `N32`, `F32`, `IO`: opaque external entities |
| Extrinsic function | 2 | `@add`, `@lt`, `@io_print_char`, `@seq` … |
| Extrinsic branch | 3 | Boolean query selecting one of two wires |

| Rule | When |
| --- | --- |
| Annihilate | Same non-nilary type |
| Commute | Different non-nilary types |
| Copy | Nilary meets combinator: eraser always; extrinsic value always; global if the label is absent from it |
| Erase | Two nilary agents |
| Expand | Global meets anything else: replaced by its net |
| Call | Extrinsic value meets extrinsic function: side effect + result |
| Branch | Extrinsic value meets branch: pick a wire, erase the other |

Current IVM *(source)*: Expand is now **Graft** (`ivm:graft[...]`), Call and Branch are **Extrinsic** (`ivm:ext:merge[...]`), and branches are named `if` agents. Non-copyable extrinsics (e.g. `IO`) set an error flag instead of being copied or erased. How extrinsics serve as the effect system is on [effects](effects.md#extrinsics-are-the-effect-system).

### Heterogeneous nets (Hedera, #257)

Vine has its own interaction system (e.g. `vi:ref`, `vi:dup`, `vi:fn`) that the compiler used to lower to the IVM system privately. Hedera makes Ivy system-agnostic: namespaced agents from several systems in one net, with translators between systems. Vine-system Ivy is the portable artifact; IVM-system Ivy is one target.

```
vine source ──► Vine-system Ivy (vi:*) ──► IVM-system Ivy (ivm:*) ──► IVM
                                      └──► "TC"-system Ivy ──► some other runtime
```

### IVM: assembly and the main loop

Each global net becomes a list of instructions ("create a node, then link these two ports"), executed on Graft/Expand. Boot creates one active pair, `::main ● IO`; the run is done when no active pairs remain, and for a well-formed program the final net is empty.

```rust
// ivm/src/runtime/interact.rs (abridged)
match (a, b) {
  (Graft, Comb) if label != 0  => self.copy(c, d),      // share a global
  (Graft, _)                   => self._graft(c, p),    // expand
  (Comb, Comb) if same label   => self.annihilate(a, b),
  (Comb, Comb) | (Comb, ExtFn) => self.commute(a, b),
  (Erase, _)                   => self.copy(n, b),
  (ExtVal, Comb)               => self.copy(n, b),      // numbers copy in O(1)
  (ExtFn, ExtVal)              => self.call(f, v),
  _                            => invalid_interaction,
}
```

Linking routes cheap pairs (annihilate, erase, same-label) to an `active_fast` queue and expanding ones to `active_slow`.

### Parallel mode

```
dispatch thread (main) ── shared buffer per worker (Mutex + Condvar) ──► worker 0..n
                         each worker reduces its own local buffer of active pairs
```

Messages are `Dispatch`, `WorkerShare` (overloaded worker gives pairs up), `WorkerIdle`, `Exit`. Each worker has its own allocator slice. No GC anywhere: erasers free nodes.

---

## 4. Statistics and performance

### What the runtime reports

From the docs (older format, hardware unstated):

```
Interactions  Total 11_106_946   (Annihilate 4.3M, Copy 2.4M, Call 3.2M, Expand 0.56M, …)
Memory        Heap 784 B   Allocated 242_850_688 B   Freed 242_850_688 B
Sequential    Time 175 ms   Speed  63_375_794 IPS
Parallel ×16  Time  19 ms   Speed 569_167_395 IPS   Rate 48_201_985 IPS/worker   Moved 111
```

9.2× on 16 workers for that program; per-worker rate drops from 63M to 48M IPS.

### Current snapshots in the repo (deterministic counts)

| Program | Interactions | Depth | Breadth (= Total / Depth) | Heap |
| --- | --- | --- | --- | --- |
| `hello_world` | 291 (snapshot at `cf0c325`; the docs say 341) | — | — | 704 B (docs: 640 B) |
| `sub_min` | 1,033 | — | — | 3.7 KB |
| `fib` (32 steps) | 12,481 | 898 | 13 | 8.3 KB |
| `par` (sessions) | 8,964 | 982 | 9 | 28 KB |
| `mandelbrot` | 8,504,928 | 20,137 | 422 | 1.1 MB |
| `stream_primes` (≤ 10,000) | 144,878,474 | 379,041 | 382 | 227 KB |

"Depth" is the number of parallel steps when every active pair fires at once (`--breadth-first`); Breadth is the ideal speedup. (The snapshots print it as "Speedup … cB", which is 100·log₁₀(Total/Depth) centibels per the source formula in `ivm/src/runtime/stats.rs`: fib's 114 cB = 100·log₁₀(12,481/898); see [memory](memory.md#corrections-applied-to-other-pages).)

### Our estimate of the overhead *(unverified, back-of-envelope)*

`stream_primes` does ≈ 5.8M trial divisions (dominated by the 1,229 primes ≤ 10,000), so ≈ 25 interactions per loop iteration. At the docs' ~63M IPS, ≈ 2.3 s single-threaded, against tens of milliseconds for a native loop: **roughly 50–100× slower than native per core**, recoverable only when Breadth is high and cores are many.

### What Bend's history adds

Bend 1 ran on HVM2. Taelin (Nov 2025, via search snippet; the post itself was not fetchable): "interpretation overhead still significant" and it took "a full RTX 4090 to beat 1-core OCaml / JavaScript". Bend 2 (Sep 2026) compiles to C/CUDA/Metal/JS; HVM continues separately as a lazy optimal evaluator for program search. This answers design.md's question "(1) why Bend 2 dropped HVM": **constant-factor speed**, not correctness. See [Bend 2](../bend2/overview.md).

---

## 5. The compiler

### Pipeline

```
cli ─► loader (lexer, parser) ─► charter (chart of definitions)
    ─► resolver (type inference → TIR) ─► finder (impl search)
    ─► distiller (TIR → VIR: atomic steps + Stacked Flow Graph; forms & coercions)
    ─► normalizer (remove divergence) ─► analyzer (reachability, dataflow per stage)
    ─► specializer (monomorphize over impl arguments) ─► emitter (one Ivy net per stage)
```

The finder and specializer (and the names specializations get) are on [metaprogramming](metaprogramming.md#2-how-implementations-are-found); the backend's build-time net optimizer on [metaprogramming](metaprogramming.md#compile-time-evaluation-the-backend-reduces-nets).

### Stacked flow graphs

A CFG where basic blocks ("stages") live in **layers** that form a forest; entering a child layer is like a call, exiting returns. `return`/`break`/`continue` are **divergence** to an ancestor layer, which normalization removes by splitting stages. Each stage becomes its own net, and interfaces with several stages (e.g. a boolean interface: one stage for `true`, one for `false`) become the named branch agents above.

The point: control flow becomes a tree of small nets wired by values, so independent stages can reduce in parallel without the programmer writing parallel code.

---

## What we take

- **Deterministic cost counters**: an interaction-like step count for the `Checked` and `Sampled` engines, identical across machines.
- **Depth/Breadth reporting** for any parallel backend we build.
- **Hedera's structured names** (`path#payload[children]`) for specializations, stages and content-addressed nets: close to our hash ladder.
- **Heterogeneous IR**: one portable net/IR with per-runtime lowerings, the same shape as our "one semantics, four uses".

## What we leave

- **Nets as the reference semantics** ([position A](assessment.md#position-a-nets-as-reference-semantics)).

## Questions for us

1. Do we want an interaction-count-like deterministic cost in verdicts (`Checked in 1.2M steps`)? See [§10](../../design.md#10-verification-engines).

## Sources

- Vine docs: [compiler](https://vine.dev/docs/compiler/), [architecture](https://vine.dev/docs/compiler/architecture), [sfg](https://vine.dev/docs/compiler/sfg); Ivy and IVM (marked out of date by the docs): [/ivy-ivm/](https://vine.dev/docs/ivy-ivm/), [ivy](https://vine.dev/docs/ivy-ivm/ivy), [interaction-system](https://vine.dev/docs/ivy-ivm/interaction-system), [ivm](https://vine.dev/docs/ivy-ivm/ivm), [extrinsics](https://vine.dev/docs/ivy-ivm/extrinsics), [statistics](https://vine.dev/docs/ivy-ivm/statistics)
- Repository: `ivm/examples/hi.iv`, `ivm/src/runtime/{interact,parallel,graft}.rs`; stats snapshots `tests/snaps/examples/{fib,sub_min,mandelbrot,stream_primes}/stats`, `tests/snaps/programs/par/stats`; `vine/examples/{fib,stream_primes,hello_world,mandelbrot*}.vi`
- Issues: [#544 Hedera](https://github.com/VineLang/vine/issues/544), [#257 Ivy agnosticism](https://github.com/VineLang/vine/issues/257)
- T6, *An Illustrated Guide to Interaction Nets*: https://t6.fyi/guides/inets (fetched; page appeared truncated after the parallelism section)
- Lafont, *Interaction Nets* (POPL 1990); *Interaction Combinators* (Information and Computation, 1997); Mazza, symmetric interaction combinators (2007); Lamping, optimal λ-reduction (POPL 1990) — from our own knowledge, not re-fetched
- Bend/HVM: https://x.com/VictorTaelin/status/1985423273304473788 (**not accessible**, HTTP 402; quoted via search snippet), https://akitaonrails.com/en/2026/09/19/new-ai-language-just-released-bend-2/ (search result, not fetched), [Bend 2](../bend2/overview.md)
- Full list: [overview](assessment.md#sources)
