# TLA+, PlusCal and Quint: memory model

A specification language has no memory model in the programming sense: values are immutable mathematical objects (sets, functions, records, integers), nothing is allocated or freed, there are no references, and a "state" is an assignment of values to variables. So most sections below are short and say "n/a". The memory story worth telling is the model checker's: how TLC, Apalache and the Quint tools store the states they visit, and how state-space explosion is fought with fingerprints, disk-backed queues, symmetry, views and abstraction. A second point matters for a language designer: memory safety is something these tools *model* (a "freed" set and an invariant), and that is how AWS and others found allocation-like bugs in designs. Back to [overview](overview.md).

| | |
| --- | --- |
| Mechanism (spec) | None: immutable values in an untyped (TLA+) or typed (Quint) universe; a state is a map from variable names to values |
| Mechanism (checkers) | TLC: JVM GC for values, 64-bit fingerprints of states in an in-memory/off-heap/disk hash set, disk-spilling FIFO of unexplored states, checkpoints. Apalache: SMT solver memory. Quint: JS or Rust evaluator memory; Veil: compiled Lean checker |
| Decided at | Nothing to decide in the spec; checker memory is configured at run time (`-fpmem`, `-fpbits`, `-gzip`, JVM heap) |
| GC? RC? | Spec: n/a. TLC and Apalache run on the JVM (tracing GC); Quint's Rust evaluator uses Rust ownership and RC inside the interpreter (implementation detail, not visible) |
| Annotations the programmer writes | None for memory. To control checker memory: model constants, `SYMMETRY`, `VIEW`, `CONSTRAINT`, abstraction choices |
| What can go wrong at run time | Spec: nothing memory-related. Checker: out of memory, disk full, state explosion (run never finishes), fingerprint collisions (states silently skipped, with a reported probability), unsound symmetry for liveness |

Terms used on this page:

- **State space**: the set of states reachable from `Init` by `Next`; its size is what a checker's memory and time scale with.
- **State-space explosion**: the size grows exponentially in the number of processes, messages or values.
- **Fingerprint**: a fixed-size hash of a state; TLC stores fingerprints, not states, in its "seen" set.
- **Symmetry reduction**: treating states that differ only by a permutation of interchangeable values (process ids) as the same state.
- **View**: a function of the state that the checker fingerprints instead of the full state, so states with equal views are merged.

---

## 1. The model in one example

A spec's "memory" is its variables; each step builds a new state out of values. Nothing is mutated and nothing is freed.

```quint
// (real, two_phase_commit.qnt, abridged)
var stages: str -> Stage            // a map value
var messages: Set[Message]          // a set value: the "message soup", never shrinks

action prepares(p: str): bool = all {
  stages.get(p) == Working,
  stages' = stages.put(p, Prepared),                              // a new map, conceptually
  messages' = messages.union(Set(ParticipantPrepared(p)))         // a new set, conceptually
}
```

Where things "live":

| Value | Spec semantics | TLC at run time | Apalache |
| --- | --- | --- | --- |
| `stages`, `messages` in one state | Values bound to variables | Java objects (value classes), shared between states where unchanged; the state is fingerprinted to 64 bits and enqueued | SMT constants in an arena, one copy per step of the unrolled execution |
| The old state after the step | Still a mathematical object | Its fingerprint stays in the seen-set forever, and a (predecessor location, fingerprint) record goes to the on-disk trace file (`TLCTrace.java`); the full state is dropped once its successors are generated, and states of a counterexample are reconstructed from the fingerprint chain | Kept as constraints for the whole bounded run |
| `ParticipantPrepared(p)` | A value | A Java object; GC'd when unreachable | A cell |

## 2. Where values live

In the logic: nowhere. In the checkers:

- **TLC**: values are JVM objects; a state is an array of value references (one per variable). Seen states are represented only by 64-bit fingerprints (`tlc2/util/FP64.java`, "A 64-bit fingerprint is stored in an instance of the type `long`", written by Allan Heydon and Marc Najork). Unexplored states are in a queue (`MemStateQueue`, `DiskStateQueue`, `DiskByteArrayQueue` in `tlc2/tool/queue`). Fingerprint sets come in several implementations (`MemFPSet`, `DiskFPSet`, `MSBDiskFPSet`, `OffHeapDiskFPSet`, `MultiFPSet` in `tlc2/tool/fp`).
- **Apalache**: the "arena" of symbolic cells; values become SMT terms; memory is the solver's.
- **Quint TypeScript evaluator**: JS objects (immutable collections); Rust evaluator: a `Value` type that v0.33.0 "shrank" "to cut allocations on the hot path", with MiMalloc as the allocator since v0.31.0.
- **everystate**: all states in memory, "25 to 45 bytes per distinct state" for a safety check, no disk spill (its README).

There is no boxed/unboxed distinction, no layout control, no value types in the language.

## 3. Who frees, and when

In the spec: n/a. In TLC, the three structures and their lifetime:

| Structure | Lifetime | Freed |
| --- | --- | --- |
| Seen-set of fingerprints | Whole run | Never (it is the answer); can spill to disk |
| Queue of unexplored states | Until dequeued | After the state's successors are generated; disk-backed when large (`-gzip` compresses it) |
| Trace file of (predecessor location, fingerprint) records | Whole run, on disk | Never during the run; TLC walks it backwards from a violating state and re-generates the states whose fingerprints match |
| Checkpoints | Every `-checkpoint` minutes (default 30) | `-cleanup` |

The fingerprint set is the memory bottleneck and the source of TLC's only probabilistic answer. Fingerprints are polynomial hashes over an irreducible polynomial; "TLC's state fingerprinting algorithm uses one of a list of irreducible polynomials, numbered 0 through 130" (`-fp`). Two distinct states with the same fingerprint make TLC believe the second was already seen and skip it and everything only reachable through it. TLC reports the probability on success (real template, `MP.java`):

```
Model checking completed. No error has been found.
  Estimates of the probability that TLC did not check all reachable states
  because two distinct states had the same fingerprint:
  calculated (optimistic):  %1%
  based on the actual fingerprints:  %2%
```

Configuration (real, `current-tools.md`): "`-fpmem` *num*: Tells TLC how much memory to use to store the fingerprints of found states... The default value of *num* is .25" (a fraction of memory); "`-fpbits` *num*: Directs TLC to partition its fingerprint set into 2^num separate disk files". For many cores: "`-Dtlc2.tool.fp.FPSet.impl=tlc2.tool.fp.OffHeapDiskFPSet`". Set sizes are capped: "`-maxSetSize`... defaults to 1000000".

## 4. Static vs runtime: what is checked when

| Property | Checked when |
| --- | --- |
| Use after free, double free, leaks of *program* memory | n/a (no memory) |
| Modelled resource safety (e.g. "no message delivered after its buffer was freed") | Run time of the checker: as an invariant, exhaustively for the instance |
| Every variable assigned once per step | Quint: statically (effect system, `QNT202`); Apalache: statically per symbolic transition; TLC: while evaluating |
| Checker runs out of memory | Run time of the checker; no static estimate |
| Fingerprint collision | Not detected; probability estimated after the run |

## 5. Aliasing, sharing and mutation

None observable: values are compared structurally (`==`), there is no identity, no mutation. `[f EXCEPT ![k] = v]` and Quint's `f.put(k, v)` denote a new function. Implementations share structure freely because nothing can observe it. This is exactly the "no observable identity, one canonical form per value" requirement of [design §1.1](../../design.md#11-javascripts-value-model), and the checkers show its cost: equality must be structural and canonical, which Quint's Rust evaluator got wrong once ("sets with different representations as set elements and map keys" compared unequal; fixed in v0.34.0).

## 6. Linearity, affinity, uniqueness in the types

None for values. The only linear discipline is on state variables per step: each must be assigned exactly once in each action (Quint `QNT202` "Multiple updates of variable x"; Apalache's assignment contract) ([type-system](type-system.md#the-effect-system-behind-the-modes)).

## 7. Closures

Operators are not values in Quint ("lambdas ... cannot be freely assigned to values or returned as a result of an operator") and TLA+ `LAMBDA` exists only as an operator argument. A lambda "captures" definitions in scope by substitution (Apalache inlines every application). Closures cannot be stored in state, sent, or serialized; traces (ITF) contain only data ("`{ "#unserializable": ... }`" for values that cannot be written, such as infinite sets).

## 8. Cyclic and shared data

Graphs are functions or sets of pairs over identifiers: `parent: Node -> Node`, `edges: Set[(Node, Node)]`. Cycles are values like any other; there is nothing to free. Shared immutable data is a `const` or `pure val` read by all processes.

## 9. Resources that are not memory

Not part of the language; *modelled* as state. A file handle is a variable (`open: Set[Handle]`), "closed on every path" is a temporal property or an invariant at termination, and the checker searches every interleaving including failures. This is where these languages are strong: the AWS lock-manager row ("Failed to find a liveness bug as we did not check liveness") is a resource-release bug class.

## 10. Effects, continuations and async

n/a: no continuations. PlusCal reifies the continuation of each process as the `pc` variable (and procedure call stacks as state), so "where a process is suspended" is ordinary data that properties can mention ([effects](effects.md#interleaving-concurrency-and-atomicity)). This makes suspended processes cost state-space size, not memory.

## 11. Concurrency

In the spec: interleaving over shared immutable state; no data races by construction (one action per step). In the checkers: TLC's workers share the fingerprint set and queue (`-workers auto`); the `ByteArrayQueue` exists to reduce "the critical section of the queue of unseen states"; with several workers "the reported diameter might differ across runs" and `TLCGet`/`TLCSet` registers are per worker. FuzzTLA found a race condition among TLC's verdict-affecting defects in 2026 (Konnov, arXiv 2612.06013).

## 12. Escape hatches

TLC Java module overrides (arbitrary Java, unchecked against the TLA+ definition), `TLCSet`/`TLCGet` (mutable per-worker registers visible to the spec), `RandomElement` (which makes `RandomElement(S) = RandomElement(S)` possibly FALSE), CommunityModules IO. Quint: `q::debug`. None touch the spec's memory, because there is none.

## 13. What can still go wrong

| Problem | In the spec | In the checker |
| --- | --- | --- |
| Use after free, leaks | Impossible (no memory) | JVM-managed |
| State-space explosion | The main failure: runs never finish | Mitigated by abstraction, symmetry, views, constraints, symbolic checking |
| Out of memory / disk | n/a | Yes; TLC spills to disk, everystate does not ("A memory size that is enough for TLC can be too small here") |
| Silent incompleteness | n/a | Fingerprint collisions (reported probability); symmetry with liveness (warned); state constraints (silently excluded states) |
| Wrong verdicts | n/a | Checker bugs: 4 incorrect-verdict defects in TLC found by FuzzTLA in 2026 |

How state-space explosion is fought, in order of typical payoff:

| Technique | Example | Caveat |
| --- | --- | --- |
| Abstraction | Message soup instead of per-message bookkeeping: reproposal witness in 37 vs 500+ steps (Quint soup post) | Must preserve the bug you are looking for |
| Small constants | `Proc = {p1, p2}`, `Adr = {a1}`, `QLen = 1` (MCWriteThroughCache.cfg: "try enlarging the model gradually to see how quickly the set of states 'explodes'") | `Checked` only for that instance |
| Symmetry | `SYMMETRY TxIdSymmetric` with `TxIdSymmetric == Permutations(TxId)` (MCKVsnap) | TLC: "might cause TLC to miss violations of the stated liveness properties" |
| State constraints | `CONSTRAINT Len(log) <= 3`; Veil's `--state-constraints` ("A state in which a state constraint fails is neither counted, checked against the invariants, nor explored") | Bugs beyond the bound are invisible |
| Views | `VIEW` merges states with equal projections | Unsound if the view drops relevant variables |
| Symbolic checking | Apalache keeps data symbolic (large integer domains) | Bounded depth |
| Inductive invariants | One step from any invariant state; no reachable-state storage | Human must find the invariant |
| Faster checkers | warpspec GPU, everystate | Vendor claims; new bugs |

The MongoDB data point shows how quickly detail costs: adding implementation-faithful detail to RaftMongo.tla took it "from 42,034 states to 371,368, and model-checking time from 2 seconds to 14 minutes", which ended the project.

## 14. Proofs and erasure

The logic has no notion of memory, so there is nothing to erase. TLAPS and Quint's Lean path reason about values only. A spec *can* model memory (heaps as functions from addresses to cells, a `freed` set) and prove or check safety properties about that model, which is how protocol-level use-after-free bugs are found.

## 15. Other targets

n/a for the spec. The checkers run on the JVM (TLC, Apalache), Node.js (Quint front end and TS evaluator), native Rust (Quint evaluator, everystate, warpspec), Wasm (everystate), GPUs (warpspec, Apple silicon and NVIDIA), and Lean-compiled native binaries (Veil: "a binary of about 100 MB" per spec).

## 16. Performance evidence

| Claim | Source | Trust |
| --- | --- | --- |
| everystate "25 to 45 bytes per distinct state" in memory | everystate README | Vendor |
| Apalache server "~125MB of memory" freshly launched | Quint ADR008 (2023) | First-hand, old |
| Quint simulator with `--n-traces=10000`: "If you run out of node memory... increase it with `NODE_OPTIONS="--max-old-space-size=8192"`. Shouldn't be the case for 10k on modern computers" | Quint MBT docs | Advice |
| Rust evaluator: lazy powersets so `1.to(30).powerset().exists(...)` "no longer runs out of memory" | Quint CHANGELOG v0.34.0 | First-hand |
| TLC distributed on ten 23 GB machines for DynamoDB | AWS 2014 | First-hand |

No published measurement of TLC's bytes per state was found for this page.

## 17. What it costs the programmer

No memory annotations, ever. The cost moves to the model's size: choosing abstractions and constants so the checker finishes. The errors users see are about the checker, not their memory (real, below):

```
Declaring symmetry during liveness checking is dangerous. It might cause TLC to miss violations of the stated liveness properties. Please check liveness without symmetry defined.
```

(real, `MP.java`, warning `TLC_FEATURE_UNSUPPORTED_LIVENESS_SYMMETRY`.)

## 18. Rosetta: six small tasks

None of the six is a program in a spec language; each is written as what a spec would say, and the "memory" outcome is described.

**1. In-place map.** No in-place anything; the new list is a new value. A model checker never sees the difference.

```quint
// (sketch)
var xs: List[int]
action double = xs' = xs.foldl([], (acc, x) => acc.append(2 * x))
```

**2. Call a closure twice.** Operators can be passed to operators; the "captured heap value" is a definition substituted into the body.

```quint
// (sketch) applyTwice takes an operator argument; `big` is captured by substitution
pure val big: Set[int] = 1.to(1000)
pure def applyTwice(f: int => int, x: int): int = f(f(x))
pure def addSize(x: int): int = x + big.size()
pure val r = applyTwice(addSize, 0)        // 2000
```

`applyTwice` cannot return `f` or store it in a variable ("They cannot be freely assigned to values or returned as a result of an operator").

**3. Tree with parent pointers.** A function from node ids; "freeing" is removing keys, and nothing dangles because there are no pointers.

```tla
\* (sketch)
VARIABLE parent                    \* [Node -> Node \cup {None}]
Remove(n) == /\ \A m \in DOMAIN parent : parent[m] # n     \* only leaves
             /\ parent' = [m \in DOMAIN parent \ {n} |-> parent[m]]
NoDangling == \A m \in DOMAIN parent : parent[m] \in DOMAIN parent \cup {None}
```

The invariant `NoDangling` is how a spec checks the property a borrow checker would enforce.

**4. Open a file, guarantee it is closed, including on failure.** Modelled: failure is an action, "closed" is a property.

```quint
// (sketch)
var open: Set[str]
var done: Set[str]
action openF(f: str): bool = all { not(open.contains(f)), open' = open.union(Set(f)), done' = done }
action fail(f: str): bool  = all { open.contains(f), open' = open.exclude(Set(f)), done' = done.union(Set(f)) } // the handler closes
action close(f: str): bool = all { open.contains(f), open' = open.exclude(Set(f)), done' = done.union(Set(f)) }
invariant closedWhenDone = done.forall(f => not(open.contains(f)))
// "closed eventually" needs a temporal property and fairness:
temporal eventuallyClosed = always(open.forall(f => eventually(not(open.contains(f)))))
```

If a `fail` path forgot to remove `f` from `open`, the checker reports a counterexample trace.

**5. Share a large immutable value between two concurrent tasks.** A `const` (or `pure val`) is read by every process; interleaving has no copying semantics.

```tla
\* (sketch)
CONSTANT Table                      \* large, immutable, shared by all processes
P(self) == /\ pc[self] = "read"
           /\ result' = [result EXCEPT ![self] = Lookup(Table, self)]
           /\ pc' = [pc EXCEPT ![self] = "done"]
```

**6. Use after free / use after move.** Not expressible as a mistake in the language (no memory). As a *modelled* bug, the checker finds it:

```quint
// (sketch) a buffer pool where a message may be read after its buffer is released
var freed: Set[int]
var inflight: Set[int]
action release(b: int): bool = all { inflight.contains(b), freed' = freed.union(Set(b)), inflight' = inflight }
action read(b: int): bool    = all { inflight.contains(b), freed' = freed, inflight' = inflight.exclude(Set(b)) }
invariant noUseAfterFree = inflight.intersect(freed) == Set()
// quint run reports the trace: release(b) then the state where b is both inflight and freed
```

The outcome: the compiler accepts it, and the checker reports a counterexample with a seed or a shortest trace.

## 19. Takeaways as options

| Option | Cost |
| --- | --- |
| Keep the verifier's own memory story explicit: report what was skipped (fingerprint collisions, symmetry, constraints) as part of a `Checked` verdict | Users must read more; honest |
| Use fingerprints (hashes) instead of stored states for explicit search, accepting a reported collision probability | Probabilistic exhaustiveness vs memory; content hashes of canonical values ([design §13](../../design.md#13-codebase-store-identity-gates)) could double as fingerprints, with the same collision caveat at 64 bits |
| Disk-backed queues and seen-sets for long searches | Engineering; TLC shows it works |
| Symmetry declared by the user (permutations of id types) | Unsound for liveness; needs the type system to know which values are interchangeable (an option: derive from nominal id types) |
| Make "message soup" / monotone sets the default model of the network in the verifier | Smaller state spaces; may hide bugs that depend on message loss order |
| Model memory and resources as data in the verified fragment rather than in the type system | Checks protocols, not code; the code still needs its own memory discipline |

## Corrections applied to other pages

Applied on 2026-12-20, except those aimed at `perspectives/`, which are handled in the perspective documents.

None found. `memory-concepts.md` does not discuss TLA+, PlusCal or Quint. One addition for [design §3](../../design.md#3-principles): the `Checked` verdict is described as "Exhaustive within stated bounds"; for an explicit-state engine that stores fingerprints (as TLC does, and as any engine `crates/symbolic`'s `tla` backend delegates to may), exhaustiveness is probabilistic, and the bound should include the fingerprint-collision estimate. This is a gap, not a contradiction.

## Sources

- tlaplus repo: `general/docs/current-tools.md` (fingerprint, queue and memory options), `tlc2/util/FP64.java`, file lists of `tlc2/tool/fp` and `tlc2/tool/queue`, `tlc2/output/MP.java` (messages)
- tlaplus/Examples: `SpecifyingSystems/CachingMemory/MCWriteThroughCache.cfg`, `KeyValueStore/MCKVsnap.*`
- Quint: `lang.md`, ADR004, ADR008, `model-based-testing.mdx`, `lean/README.md`, CHANGELOG v0.31–v0.35, `examples/classic/distributed/TwoPhaseCommit/two_phase_commit.qnt`, posts `soup.mdx`
- Apalache docs: `apalache/theory.md`, `adr/015adr-trace.md`
- everystate README https://github.com/mattzcarey/everystate; warpspec README https://github.com/praveenperera/warpspec
- Davis et al. 2020 (MongoDB), https://arxiv.org/abs/2006.00915; Newcombe et al. 2014 (AWS)
- Konnov 2026, https://arxiv.org/abs/2612.06013 (abstract)
- `/tmp/design-language-memory/BRIEF.md` (outline)
