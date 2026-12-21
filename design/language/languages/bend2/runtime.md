# Bend 2: runtime

BendRT, parallelism, targets, packages, and the HVM history: what interaction nets gave, what they cost, and why Bend 2 left them. Back to [overview](overview.md). IO and foreign effects are on [effects](effects.md).

---

## Parallelism

Exactly two marks create parallelism. A **parallel let** binds n names to n calls and promises they are independent (always true: pure and affine) and **balanced** (your job). A **bang** `f!(x)` runs that call, and every parallel call inside it, on the GPU.

```python
def pow2(+d: Nat) -> U32:
  match d:
    case 0n:
      1
    case 1n+p:
      a b = pow2(p) pow2(p)       # parallel let: fork, then join
      (a + b : U32)

def main() -> IO(Unit):
  IO.print(U32.show(pow2!(20n)))  # 2^20 leaves spread over the GPU's lanes
```

The scheduler is a contention-free binary fork-join machine with no work stealing. An unequal split silently loses parallelism. The GPU is bimodal: uniform numeric work (mandelbrot, n-body, game of life) reaches 52–67x the sequential build on an M4 Max, while divergent work (n-queens, symbolic regression) loses to 16 CPU threads. The JS target runs sequentially. Bend 1 instead parallelized *any* independent subterm automatically ([below](#bend-1-on-hvm2)); Bend 2 moved the burden to the programmer.

## Targets and how compilation works

```bash
bend file.bend            # check; run main (IO compiled to JS in memory; a value normalized by the checker)
bend file.bend -o file    # native binary via clang 14+ (19+ with `!`)
bend file.bend -o file.c  # one C file: CPU program and GPU kernel
bend file.bend -o file.js # JS program; -o f.mjs exports non-IO defs as an ES module
bend file.bend --verdict  # check, then recheck with the Lean-proved BendTT kernel
bend page.html -o dist    # bundle a web page that imports .bend files
./file +RTS --threads 8 --gpu 4GB -RTS
```

The pipeline, from BendRT:

| Stage | What happens |
| --- | --- |
| Check | `bend.ts`: bidirectional, live/dead split, descent and affinity counting |
| Flatten | Each def is a case tree; every call becomes a **tail**, a **cut** (named result, continuation def `f$k`) or a **fork** (parallel let, joiner `f$j`); lambdas lift to `f$c` |
| Analyse | Whole-program *share inference* (which types need counts: "hot" types) and *borrow inference* (callees that only read an argument get it lent, no count) |
| Emit | One C file: every def is a segment of one worklist function, no C call stack (`preserve_none` + `musttail` on host; a switch on device). Each fork reads two ways, sequential and parallel |
| Run | Terms are 64-bit words; one heap shared by CPU and GPU (8 GB reserved, grows to 8 TB); a match frees the node it opens; tasks live in a 128×128 "cube" of rings that grows by rows and drains by columns |
| JS | The same flattened defs print as JS over the host GC: tail calls trampoline, forks run in sequence |

A user-facing consequence: proofs are about the theory, and backends can still disagree (F32 NaN, a 2^24 share-count cap on C only, an unbalanced `Array` tree trapping at run time). The CHANGELOG is full of compiler fixes found by fuzzing and live use. What survives to run time (tags, names, closures) is on [metaprogramming: reflection](metaprogramming.md#runtime-what-survives).

```c
// What `sum` over a Tree compiles to (BendRT, abridged): owned match, fork read two ways
WL_CASE(FID_SUM) {
  if (term_aux(t) == CID_LEAF) { WL_RET(term_loc(t)); }
  u64 nd = term_loc(t);
  Term l = e.mem[nd + 0], r = e.mem[nd + 1];
  heap_free(e, cls_fit(2), nd);                    // affinity: free on match
  if (!seq) { /* mint a join task + two child tasks; return to scheduler */ }
  STK(0) = r; STK(1) = FID_SUM_S_1; WL_PUSHN(2);    // sequential: push frame, loop
  t = l; WL_AGAIN;
}
```

Measured (M4 Max, BendRT paper): sequential build 0.8–1.5x the time of a hand-written C twin; 16 threads 8.8–12.1x over one. Benchmarks are self-reported on one machine; CUDA is unmeasured.

## BendRT: the runtime

Three ideas, each a direct consequence of affinity: (1) the one owner of a value is the match that consumes it, so deallocation is compiled code and there is no GC; (2) the evaluator is flat (no C stack), so the same C file is also the GPU shader; (3) tasks own their arguments, so the only cross-thread protocol is delivering an answer into a join, and the task cube needs no locks on the task path and no work stealing (the heap's shared bank of free chains and corpus growth do take a spinlock on the host, a no-op on the device; see [memory](memory.md#2-where-values-live)). The price is the balance contract. The paper's related-work section on HVM is the most important paragraph for us:

> HVM evaluates interaction combinators: optimal sharing and parallelism at every redex. BendRT keeps the goals and drops the mechanism: affinity gives unique ownership directly, so the graph and its duplication machinery become unnecessary. Lost is optimal reduction of shared redexes; gained are native-speed sequential code, flat memory and a cost model a programmer can read.

Admitted limits: the equal-parts contract is unverified, CPU and GPU never compute together, CUDA is in source but not measured, and the C runtime is unverified ("the companion paper's theorems stop at the calculus").

## Modules and packages

```python
import Base
import ./math.bend as M                     # local file, local alias
import 0x<hash>/main.bend as P              # hub package by content hash
import bend-tensors@0.0.0.1/bend_tensors.bend as T   # by name, resolved once to a hash
```

`bend main.bend --publish` uploads a file with everything it imports and prints its hash. A published package is permanent; adding a `LICENSE` changes the hash.

---

## Bend 1 on HVM2

Bend 1 (May 2024) was untyped, Python-shaped, and compiled to HVM2 interaction combinators. Any independent subterms ran in parallel with no annotation; `bend` and `fold` were the idiomatic parallel loops.

```python
def main() -> u24:
  bend d = 0, i = 0:
    when d < 28:
      sum = fork(d+1, i*2+0) + fork(d+1, i*2+1)
    else:
      sum = i
  return sum
```

```python
def sum(tree):
  fold tree:
    case Tree/Node:
      return tree.left + tree.right
    case Tree/Leaf:
      return tree.value
```

What users hit, in Taelin's words on HN: "u24 numbers (yes), 2 GB memory limit, pervasive strictness". HVM2 was strict, so recursive definitions that are fine in Haskell expanded forever unless lifted into lazy top-level combinators (Bend 1 docs, *lazy-definitions*). Its own README warned of lower single-core performance.

## HVM's model: what nets gave and what they cost

HVM2 evaluated Lafont's interaction combinators; HVM1, HVM3 and HVM4 evaluate Taelin's Interaction Calculus, a λ-calculus with first-class duplications (`! x &L= v`) and superpositions (`&L{a, b}`) whose four rules mirror the combinator rewrites.

```
! f &= λx.(x + 1);          // duplicate a lambda...
(f₀(10), f₁(20))
------------------- DUP-LAM: the bound variable becomes a superposition
! b &= (&{$x0, $x1} + 1);
((λ$x0.b₀)(10), (λ$x1.b₁)(20))
------------------- APP-LAM ×2, OP2-SUP, DUP-SUP
(11, 21)                     // the body was shared, then split
```

```
! F &= (λx. λy. ! z &= x; ((z₀ + z₁), y) 2);
(F₀(10), F₁(20))
...
((4, 10), (4, 20))           // (2 + 2) computed once across both copies: optimal sharing
```

| Gave | Cost |
| --- | --- |
| Parallelism at every redex, no annotation (strong confluence) | Graph overhead "prevents us from compiling to maximally efficient assembly" (Taelin); Bend 1 single-core was well behind GHC/OCaml |
| No GC: duplication and erasure are explicit, the calculus is affine | Every non-linear use becomes a lazy, incremental clone walking the structure |
| Optimal sharing, even under lambdas; exponential speedups on some higher-order terms | Some functions GHC runs in linear time are quadratic on HVM; Taelin called it "a limitation of the underlying theory" (HVM1 FAQ, issue #60) |
| Superpositions enable program search (SupGen) | **Dup-of-dup**: labels without the full bookkeeping ("oracle") make two interacting duplications "destructively interfere"; the result is well defined in HVM but wrong as λ-calculus |
| A semantics where reduction order cannot change results | IO was absent or awkward on HVM2; a cost model hard to read; small changes can flip asymptotics (a Dec 2026 HVM5 sugar caused a "1,000,000x slowdown" by blocking fusion) |

The "oracle" terminology is ours (common usage around optimal reduction); HOC's docs describe the symptom, not that word. The dup-of-dup rule, from the Bend 1 docs: "a variable should not duplicate another variable that itself duplicates some variables." This silently breaks ordinary code:

```python
def List/map(xs, f):          # f is duplicated (once per element)
  fold xs:
    case List/Cons:
      return List/Cons(f(xs.head), List/map(xs.tail, f))
    case List/Nil:
      return List/Nil

def main():
  return List/map([1, 2, 3], lambda x: x + x)   # the lambda duplicates x: wrong result
```

Bend 2 closes exactly this hole by the opposite route: functions can never be duplicated at all ([type-system: affinity](type-system.md#4-affinity-closures-templates-what-cannot-be-shared)). Affinity is the type-level version of HVM's "one source of duplication" rule.

## Why Bend 2 left HVM

The README only says "Bend 1 programs and HVM do not carry over". Taelin's own statements are consistent and all point to performance on ordinary hardware, plus the observation that parallelism does not need nets:

| Date | Source | Statement |
| --- | --- | --- |
| 2025-11-03 | X | "about 1 year ago, we launched Bend1 … based on HVM2, a strict runtime for Interaction Nets. Problems: interpretation overhead still…" (the API returns the post truncated there; a secondary search-engine summary adds that Bend 1 needed an RTX 4090 to beat 1-core OCaml/JS, plus int24, no IO, no packages: **unverified**) |
| 2026-06-04 | X | "Interaction Nets are not needed for *massive parallelism* specifically … I finally managed to get rid of HVM for GPU compilation … HVM is still needed for SupGen, or for anything that demands beta-optimality. It still outperforms anything that exists there." Also: "Over years I've spent more time trying to throw HVM away than using it." |
| 2026-07-11 | X | "parallelism is inherently competing with laziness … that realization is partly why Bend2 is not using interaction nets, and why I'm not chasing hardware today for the inet stuff, and instead going all in on the optimal evaluation wizardry route" |
| 2026-09-16 | X (launch post) | "Bend2 doesn't have interaction nets, because I could not make them as fast as lower-order variants on everyday hardware, and Bend2 is designed to be practical, not idealistic … It is closer to C than it is to Haskell." |
| 2026-09-17 | X reply | "interaction combinators still parallelize better than anything else, but the graph overhead prevents us from compiling to maximally efficient assembly. bend2 is basically inets without the overhead. in a way, inets live in it architecturally, but they don't exist at runtime" |
| 2026-09 | HN (as LightMachine) | "HVM has been reimplemented in Bend 2" (`demos/pure_hvm5_mini`, an Interaction Calculus evaluator written in Bend); "in the first sense, Bend2 supersedes HVM. in the last sense, HVM is still king" |
| 2026-09 | BendRT paper | "keeps the goals and drops the mechanism … Lost is optimal reduction of shared redexes; gained are native-speed sequential code, flat memory and a cost model a programmer can read." |

Synthesis:

1. **Not a correctness retreat.** Nobody at HOC says nets were wrong. The dup-of-dup problem was real in Bend 1, but Bend 2's answer (affinity) would have fixed it on HVM too.
2. **Performance of first-order code.** A graph rewrite per step cannot compete with a compiled match + free on today's CPUs and GPUs. Bend 2's sequential build is near C; Bend 1's was far from it.
3. **Parallelism without nets.** Once the type system guarantees each value has one owner, fork/join over ownership gives the parallelism nets promised, on flat memory, for balanced workloads. What is lost is *automatic* parallelism of arbitrary, irregular programs.
4. **Nets kept for what only they do.** β-optimal evaluation of highly higher-order terms (program synthesis via superpositions, SupGen) still runs on HVM4/HVM5. HOC now runs two tracks: Bend 2 for practical code, HVM for optimal evaluation research.
5. **Laziness vs parallelism.** Taelin sees them as competing; nets are the best way to be optimally lazy, not the best way to be parallel.

Caveat: the YouTube video "Bend 2: How It Still Scales Without Interaction Nets" could not be read (no description or transcript retrieved); its author and claims are unknown.

---

## What we take

- **Ownership-driven memory without a GC**: share inference (count only types actually shared) and borrow inference (lend arguments a callee only reads). This is complementary to Perceus and supports the [§12 leaning](../../design.md#12-memory-model).
- **Proof facts feeding codegen**: BendRT drops checks the type system already guarantees, which is the same move we want for LLVM ([§14](../../design.md#14-compilation-and-interop)).
- **The data point for open question 1**: interaction nets are not needed for parallelism once ownership is known statically.

## What we leave

- **Programmer-balanced parallelism** as the only parallel model, and the GPU focus generally.

## Questions for us

1. **Open question 1 now has its answer about Bend** ([design.md#open-question-1-interaction-nets](../../design.md#open-question-1-interaction-nets)): HVM was dropped for single-core and GPU throughput on first-order code, not for unsoundness, and nets survive at HOC for β-optimal, higher-order work. Does that push us toward position **B** (nets as an optional backend for specific workloads) rather than **A** or **D**?
2. Taelin keeps HVM for **SupGen, a search over programs using superpositions**. Our explicit-state search is mostly first-order (states, events), but proof search and normalization-by-evaluation in the kernel are higher-order. Which of our workloads, concretely, would benefit from optimal sharing? Bend's own checker is *not* β-optimal and lists exponential cases as WONTFIX ([verification](verification.md#checker-speed-and-caching)).
3. Bend gets net-like parallelism from **static ownership**. If we adopt Perceus-style RC plus optional uniqueness modes ([§12](../../design.md#12-memory-model)), do we get the same fork/join parallelism for pure code without a net runtime? What contract replaces "balanced calls" for us?
4. The **dup-of-dup** failure and Bend 2's fix (never duplicate functions) both say: duplication of closures is where nets get hard. If we pursued nets, would we restrict them to `data` and `cap` kinds, never `code`? That restriction is also exactly what would make inverse/expected values for Alchemy Outputs safe (position **C**).
5. **Does the net question change the metaprogramming picture?** Type-level computation is exactly the higher-order, sharing-heavy workload where optimal evaluation could matter (the Merkle-root conversion went from 2^32 steps to 0.07 s by sharing; [metaprogramming](metaprogramming.md#sharing-cells-conversion-is-a-graph-walk)). Is the kernel's normalizer a candidate for a net backend even if runtime code isn't?

## Sources

- README: https://github.com/bendlang/bend/blob/main/README.md
- Shaders guide: https://github.com/bendlang/bend/blob/main/guide/SHADERS.md
- BendRT paper source: https://github.com/bendlang/bend/blob/main/bend2/docs/BendRT/main.typ (PDF: https://github.com/bendlang/bend/blob/main/paper/BendRT.pdf)
- CHANGELOG (2.0.0–2.0.41): https://github.com/bendlang/bend/blob/main/CHANGELOG.md
- `demos/pure_hvm5_mini/LAWS.bend` and the header of its `main.bend`
- HVM1 README and FAQ: https://github.com/HigherOrderCO/HVM1
- HVM2 README: https://github.com/HigherOrderCO/HVM2
- HVM3 README: https://github.com/HigherOrderCO/HVM3
- HVM4 README and Interaction Calculus theory: https://github.com/HigherOrderCO/HVM4/blob/main/docs/theory/interaction_calculus.md
- Bend 1 README and GUIDE: https://github.com/HigherOrderCO/Bend1 , https://github.com/HigherOrderCO/Bend1/blob/main/GUIDE.md
- Bend 1 docs: https://github.com/HigherOrderCO/Bend1/blob/main/docs/dups-and-sups.md , https://github.com/HigherOrderCO/Bend1/blob/main/docs/lazy-definitions.md
- Taelin on X: [2025-11-03](https://x.com/VictorTaelin/status/1985423273304473788) (truncated), [2026-06-04](https://x.com/VictorTaelin/status/2062564713347588511), [2026-07-11](https://x.com/VictorTaelin/status/2075929097486659585), [2026-09-16](https://x.com/VictorTaelin/status/2100374221671051472), [2026-09-17](https://x.com/VictorTaelin/status/2100387075648373242), [2026-12-07 HVM5 sugar slowdown](https://x.com/VictorTaelin/status/2130001978025529483)
- Hacker News launch thread: https://news.ycombinator.com/item?id=49746163
- bend2.dev, "Interaction nets, explained" (third-party, operator unknown): https://bend2.dev/notes/interaction-nets-explained/
- Not read: YouTube https://www.youtube.com/watch?v=vR4ERX38mXA ; https://bend2.dev/notes/hvm4-explained/ ; the HVM2 paper PDF
- Full list: [overview](assessment.md#sources)
