# Rosette: solver-aided programming on Racket

Rosette is a Racket language (`#lang rosette`) in which values may be *symbolic*: placeholders that an SMT solver later instantiates. Running a Rosette program on symbolic inputs does not explore one path; it evaluates all paths at once, merges program states at every join, and accumulates a *verification condition* (a formula over the symbolic constants). Four queries hand that formula to a solver: `verify` (find inputs that break an assertion), `solve` (find inputs that satisfy all assertions), `synthesize` (fill holes so assertions hold for all inputs), `optimize`. The key design idea is that the language implementer writes an ordinary *interpreter* for a domain language in Rosette, and gets a verifier, a synthesizer and an angelic executor for that language for free, because Rosette's *symbolic virtual machine* lifts the interpreter. Serval used this to build verifiers for RISC-V, x86-32, LLVM and BPF by writing interpreters. This page matters for the new language because the current verifier, `crates/symbolic`, is a symbolic and explicit-state engine over lowered user programs, and Rosette is the most mature system built the other way round. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

| | |
| --- | --- |
| What | A solver-aided extension of Racket: `#lang rosette/safe` (the lifted core) and `#lang rosette` (all of Racket, unsafe outside the core) |
| Who | Emina Torlak (originally with Rastislav Bodík); maintained at the University of Washington |
| Version read | Rosette 4 (the Guide's footnote: "Rosette 4 is not backward compatible with these versions [of the papers]"); the `rosette` package was last updated 2026-07-21 in the catalog; Guide rendered with Racket 9.3 |
| Solvers | Z3 (default), CVC4, CVC5, Boolector, Bitwuzla, STP, Yices2 (Guide §4.9.2) |

---

## 1. Symbolic values, assertions, assumptions

`define-symbolic` binds a fresh symbolic constant of a *solvable type*: `boolean?`, `integer?`, `real?`, `(bitvector n)`, or uninterpreted functions over them. Symbolic values flow through ordinary code; lifted operations build terms. **(real, Rosette Guide §2.1–2.2)**

```racket
> (define-symbolic b boolean?)
> (not b)
(! b)
> (vector b 1)
(vector b 1)
> (define-symbolic i j integer?)
> (assume (> j 0))
> (assert (< (- i j) i))
> (vc)
(vc (< 0 j) (|| (! (< 0 j)) (< (+ i (- j)) i)))
```

`assert` records a property every legal execution must satisfy; `assume` records which executions are legal. "If a program violates an assertion on a legal input, we blame the program. But if it violates an assertion on an illegal input, we blame the caller" (Guide §2.2): the same split as contract blame ([type-system](type-system.md#32-blame)).

`define-symbolic` creates the same constant every time it is evaluated; `define-symbolic*` creates a fresh one each time, which is what a loop needs:

```racket
> (eq? (dynamic) (dynamic))      ; dynamic uses define-symbolic*
(= y$1 y$2)
```

---

## 2. The four queries

### 2.1 `verify`: find a counterexample

The Guide's example specifies a midpoint function on 32-bit bitvectors and verifies it. **(real, Guide §2.3, §2.3.1)**

```racket
(define int32? (bitvector 32))
(define (int32 i) (bv i int32?))
(define (bvmid lo hi) (bvsdiv (bvadd lo hi) (int32 2)))

(define (check-mid impl lo hi)
  (assume (bvsle (int32 0) lo))
  (assume (bvsle lo hi))
  (define mi (impl lo hi))
  (define diff (bvsub (bvsub hi mi) (bvsub mi lo)))
  (assert (bvsle lo mi))
  (assert (bvsle mi hi))
  (assert (bvsle (int32 0) diff))
  (assert (bvsle diff (int32 1))))

(define-symbolic l h int32?)
> (define cex (verify (check-mid bvmid l h)))
> cex
(model
 [l (bv #x394f0402 32)]
 [h (bv #x529e7c00 32)])
> (verify (check-mid bvmid-no-overflow l h))
(unsat)
```

The counterexample is the classic binary-search overflow. A model is a first-class value: `(evaluate l cex)` substitutes it into any value.

### 2.2 `synthesize`: fill holes from a grammar

A *sketch* is a program with holes; `(?? int32?)` is a constant hole and `define-grammar` defines holes that range over expressions. Holes are macros over `define-symbolic` and `if`: "holes and sketches are not fundamental concepts in Rosette" (Guide §2.3.2). **(real, Guide §2.3.2)**

```racket
(require rosette/lib/synthax)
(define-grammar (fast-int32 x y)
  [expr (choose x y (?? int32?) ((bop) (expr) (expr)) ((uop) (expr)))]
  [bop  (choose bvadd bvsub bvand bvor bvxor bvshl bvlshr bvashr)]
  [uop  (choose bvneg bvnot)])
(define (bvmid-fast lo hi) (fast-int32 lo hi #:depth 2))

> (define sol (synthesize #:forall (list l h)
                          #:guarantee (check-mid bvmid-fast l h)))
> (print-forms sol)
(define (bvmid-fast lo hi) (bvlshr (bvadd hi lo) (bv #x00000001 32)))
```

### 2.3 `solve`: angelic execution

`solve` finds a binding that makes every assertion and assumption hold, which runs incomplete code or inverts a program (Guide §2.3.3).

### 2.4 `optimize`

`(optimize #:minimize ... #:maximize ... #:guarantee expr)` asks for an optimal model, delegating to Z3's optimization (Guide §3.2.6).

The 2014 paper also had a `debug` query that returns a minimal unsatisfiable core of program expressions responsible for a failure (PLDI 2014 §2.2); the Rosette 4 Guide's query list does not include it, and this page does not establish whether it was removed.

---

## 3. A solver-aided DSL: write an interpreter, get a verifier

The 2013 and 2014 papers' running example: a macro implements an automaton DSL, and because macros expand before symbolic evaluation, the DSL needs no symbolic compiler. **(real, PLDI 2014 Fig. 2 and §2.2, Rosette 1 syntax)**

```racket
(define-syntax automaton
  (syntax-rules (: →)
    [(_ init-state [state : (label → target) ...] ...)
     (letrec ([state
               (lambda (stream)
                 (cond
                   [(empty? stream) true]
                   [else (case (first stream)
                           [(label) (target (rest stream))] ...
                           [else false])]))] ...)
       init-state)]))

> (define w (word* 4 '(c a d r)))
> (verify (assert (eq? (spec #px"^c[ad]*r$" w) (m w))))
verify: no counterexample found
```

Serval scales the same idea to instruction sets: a RISC-V verifier is a RISC-V interpreter written in Rosette. **(real, Serval SOSP 2019 Fig. 2, abridged)**

```racket
#lang rosette
(require (prefix-in serval: serval/lib/core))
(struct cpu (pc regs) #:mutable)
(define (interpret c program)
  (serval:split-pc [cpu pc] c
    (define insn (fetch c program))
    (match insn
      [(list opcode rd rs imm)
       (execute c opcode rd rs imm)
       (when (not (equal? opcode 'ret))
         (interpret c program))])))
(define (fetch c program)
  (define pc (cpu-pc c))
  (serval:bug-on (< pc 0))
  (serval:bug-on (>= pc (vector-length program)))
  (vector-ref program pc))
```

Run on concrete state it is an emulator; run on symbolic state it produces the verification condition for a program. This is "lifting": "transforming a regular program to work on symbolic values" (Serval §1). The verifiers "inherit from Rosette vital optimizations for free, such as constraint caching, partial evaluation, and state merging".

---

## 4. Symbolic evaluation: lifting the interpreter

### 4.1 Two classical strategies

*Symbolic execution* explores each path separately: maximum concrete evaluation, exponential paths. *Bounded model checking* merges states at every join: polynomial encoding, but merged values become symbolic and every operation that touches them must be encoded. "The difference between the two approaches boils down to how they perform state merging" (Torlak and Bodík, *A Lightweight Symbolic Virtual Machine for Solver-Aided Host Languages*, PLDI 2014, §1).

### 4.2 Type-driven state merging

Rosette's *symbolic virtual machine* (SVM) merges at every join like a model checker, but by type: two values of a primitive solvable type merge into a symbolic term (`(ite b 3 1)`); two lists of the same length merge element-wise into a concrete list; values that cannot be merged become a *symbolic union*, a set of guarded values with disjoint guards (PLDI 2014 §1). **(real, Guide §7.1.2)**

```racket
> (define-symbolic b boolean?)
> (define v (vector 1))
> (define w (vector 2 3))
> (define s (if b v w))
> s
(union [b #(1)] [(! b) #(2 3)])
> (type-of s)
vector?
> (eq? s v)
b
```

When a union flows into a lifted operation, the SVM runs the operation concretely on each member and merges the results, so "complex lifted constructs, such as list operations ... are simply evaluated with the Racket interpreter, under the SVM's guidance". The solver only ever sees formulas over primitive types: "the solver receives encodings that are free of symbolic unions" (PLDI 2014 §1). `for/all` exposes the splitting to programmers: it evaluates its body once per guarded member. **(real, Guide §7.1.3)**

```racket
> (define u (if b (list 1 2) (list 3)))
> (for/all ([v u]) (map add1 v))
(union [b (2 3)] [(! b) (4)])
```

### 4.3 Mutable state

The SVM tracks writes under symbolic path conditions. **(real, Guide §8)**

```racket
> (define y (vector 0 1 2))
> (if b (vector-set! y 1 3) (vector-set! y 2 4))
> y
(vector 0 (ite b 3 1) (ite b 2 4))
```

### 4.4 What is lifted, and the "effectively concrete" rule

`#lang rosette/safe` lifts a core of Racket: modules, `lambda`, `let`, `if`/`cond`/`case`, `set!`, `define`, macros, pairs and lists, vectors, boxes, structs, equality, bitvectors, integers and reals (Guide §3.1, §4). `#lang rosette` exposes all of Racket, but "as soon as a `rosette` program calls an unlifted Racket construct ... the execution escapes back to the Racket interpreter", which may silently give wrong answers. **(real, Guide §8)**

```racket
> (define h (make-hash '((1 . 2))))
> (define-symbolic key integer?)
> (hash-ref h key 0)
0                         ; wrong: should be (ite (= key 1) 2 0)
> (when b (hash-clear! h))
> h
'#hash()                  ; wrong: should be empty only if b
```

The conservative rule: use an unlifted construct only "in an effectively concrete program state": the verification condition is true and every value it reads is fully concrete (Guide §8). Macros are always safe because they run before evaluation.

### 4.5 Symbolic reflection

Rosette programs can inspect terms (`term?`, `expression`, `constant` match patterns, `symbolics`) and unions (`union-contents`), which lets a DSL author lift an unlifted operation by hand (PLDI 2014 calls this *symbolic reflection*; Guide §7).

---

## 5. Theories, precision and what must be bounded

### 5.1 SMT theories

| Rosette type | SMT theory | Notes |
| --- | --- | --- |
| `boolean?` | Core | |
| `(bitvector n)` | Bitvectors (QF_BV) | "the theory of bitvectors tends to elicit fastest solving times" (Guide §2.4.1) |
| `integer?`, `real?` | Linear/nonlinear integer and real arithmetic | Expensive or undecidable in the worst case (Guide §9.1.1) |
| `~>` (uninterpreted functions) | UF | Guide §4.4 |
| `forall`, `exists` | Quantifiers | Guide §4.2.2 |

Mixing theories hurts: the Guide's mixed bitvector/integer specification made one query ~5× slower and the other time out after 10 minutes, where the pure bitvector version finished in 160 ms (Guide §2.4.1, single recorded runs). `current-bitwidth` approximates integers as k-bit bitvectors during solving; too few bits is unsound (with `(current-bitwidth 5)`, `(solve (assert (> x 15)))` returns `(unsat)`), too many is slow (Guide §9.1.1). The Guide's advice: leave it at `#f`, keep integers to concrete code, and configure the solver for `QF_BV` so a stray integer fails fast.

### 5.2 Termination and finitization

"If a program is slow or runs forever under standard (concrete) evaluation, it will perform at least as poorly under all-path (symbolic) evaluation", and a program that terminates on all concrete inputs may not terminate on symbolic ones: "recursion terminates under symbolic evaluation only when the stopping condition is reached with concrete values" (Guide §2.4.3). The fix is *finitization*: bound recursion with fuel. **(real, Guide §2.4.3)**

```racket
(define fuel (make-parameter 5))
(define-syntax-rule
  (define-bounded (id param ...) body ...)
  (define (id param ...)
    (assert (> (fuel) 0) "Out of fuel.")
    (parameterize ([fuel (sub1 (fuel))])
      body ...)))
```

With `assert`, the policy is *sound*: `(unsat)` means the bound covers every input and all executions are correct (fuel 16 verified `bvsqrt` in ~68 s in the recorded run). With `assume`, it is *complete*: a counterexample is a real bug within k steps, but `(unsat)` says nothing about longer runs. "What kind of policy to use depends on the application, and Rosette leaves that choice to the programmer." Serval's systems are verified this way: their interfaces are "finite", with no unbounded loops per system call (Serval §1).

---

## 6. Performance pitfalls and the symbolic profiler

Bornholt and Torlak, *Finding Code That Explodes under Symbolic Evaluation* (OOPSLA 2018), model symbolic evaluation cost through two hidden structures, the *symbolic heap* (terms created) and the *symbolic evaluation graph* (paths and merges), and catalog anti-patterns. The Rosette Guide reproduces them (§9.1):

| Anti-pattern | Example | Repair |
| --- | --- | --- |
| Algorithmic mismatch | `list-set` via `split-at` on a symbolic index: union of 6 parts | Map over indices comparing each to `idx`: union of 4 parts |
| Irregular representation | Nested vectors for a 2D grid | One flat vector indexed by `y*width+x`: "about 2×" |
| Missed concretization | `(if (<= 0 idx 1) (list-ref lst idx) -1)` still encodes `idx = 2` | Branch on each concrete value: `(cond [(= idx 0) ...] [(= idx 1) ...])` |
| Mixed theories | Integers inside bitvector code | One theory |

`raco symprofile prog` instruments evaluation and ranks procedures by time, term count, unused terms, union size and merge cases (Guide §9.2). Applied to 15 published tools, SymPro found "8 previously undiagnosed performance issues"; "repairing these issues improves performance by orders of magnitude, and our patches were accepted by the tools' developers" (OOPSLA 2018, abstract).

Serval adds *symbolic optimizations* that use domain knowledge. A symbolic program counter (an `ite` from merging) makes every later fetch explore infeasible paths; `split-pc` "recursively breaks an `ite` value, evaluates each branch separately using a concrete value, and merges the results ... effectively clones the program state for each concrete value". Symbolic memory addresses are handled by a block-structured memory model (structured blocks, uniform blocks, cells) chosen per region from the binary's symbol table. Without these, "the refinement proof [times] out (after two hours) for either system" (Serval §4–6).

---

## 7. Serval: verifying systems code

| | |
| --- | --- |
| What | A framework for "automated verifiers for systems software" by lifting instruction-set interpreters in Rosette |
| Verifiers built | RISC-V, x86-32, LLVM, BPF |
| Retrofitted systems | CertiKOS (previously verified in Coq) and Komodo (previously verified in Dafny), "for automated verification" |
| Bugs found | Keystone security monitor and Linux BPF JIT compilers: "18 new bugs ... all confirmed and fixed by developers" |
| Method | Refinement between an implementation (binary or LLVM IR, interpreted symbolically) and a specification, plus safety properties over the specification |
| Assumptions | Finite interfaces (bounded executions per call); no concurrency or side channels in scope (Serval §3) |

Source: Nelson, Bornholt, Gu, Baumann, Torlak, Wang, *Scaling symbolic evaluation for automated verification of systems code with Serval*, SOSP 2019. Comparison quoted from its related-work section: seL4's proof "took 11 person-years, with a proof-to-implementation ratio of 20:1" (§2).

Other DSLs on Rosette named in the papers and docs include the OpenCL and secure stack machine languages of PLDI 2014, and Ocelot (relational logic; Bornholt and Torlak); none were read for this page.

---

## 8. Rosette and this project's verifier

### 8.1 What `crates/symbolic` is

From its README in this repository: it parses a Domain model's TypeScript with oxc, lowers each handler to an IR (`ir.rs`), evaluates it (`eval.rs`), proves aggregate properties by running `decide`/`evolve` "on names for any state and any command" and asking z3 (`prove.rs`), and searches with engines behind one trait: `explicit` (every reachable state on the given values), `walk` (seeded random walks) and `tla` (emits TLA+ for an external model checker). [design.md §1](../../design.md#1-requirements) lists what that cost: ~700 hand ports of effect functions, refusals for most of JavaScript's value model, and "~20 hand summaries of library functions; everything else on a symbolic value is 'not followed'".

### 8.2 The architectural difference

| | `crates/symbolic` today | Rosette |
| --- | --- | --- |
| Who writes the semantics | The verifier reimplements the user language (lowering TS + hand ports of effect) | The language's own interpreter *is* the semantics; the SVM lifts it |
| Symbolic values | Inside the verifier's own evaluator | First-class values of the host language |
| Library code | Hand summaries; otherwise "not followed" | Any code written in the lifted subset is followed; unlifted code is the escape hatch (and unsafe) |
| State merging | Engine-specific (explicit-state search does not merge) | Type-driven merging with symbolic unions at every join |
| Unbounded loops | Search depth bounds | Finitization (fuel), sound or complete by choice |
| Explicit-state search | Yes (`explicit`, `walk`, `tla`) | No: one all-paths evaluation, then a solver call |
| Trust | z3 result trusted | Solver trusted; Rosette's SVM trusted |

### 8.3 Options Rosette's design suggests

Phrased as options, each with its cost.

| Option | What it would mean | Cost / risk |
| --- | --- | --- |
| The language's reference interpreter is written so it can be lifted, and the verifier is "the interpreter on symbolic inputs" | No second semantics to keep in sync ([design.md §10](../../design.md#10-verification-engines): "no engine reimplements the language") | The interpreter must use only liftable constructs; performance tuning becomes tuning of the interpreter (Serval needed `split-pc` and a custom memory model) |
| Symbolic values as ordinary run-time values of the language, with a small set of solvable base types (Bool, bitvectors, Int) and everything else as guarded unions | Standard-library code (maps, lists, sets) runs concretely per union member instead of being hand-modelled | Union blow-up; needs the profiler's metrics |
| Type-driven merging tied to the language's ADTs: merge same-constructor values field-wise, union different constructors | ADT-heavy domain code stays mostly concrete | Needs canonical forms for maps and sets (two equal maps with different shapes merge badly), matching [design.md §1.1](../../design.md#11-javascripts-value-model) |
| A "lifted core" with a checked boundary instead of Rosette's unchecked `#lang rosette` escape | Calls to unlifted code become a type or effect error in verified code | Must design the boundary (an effect such as `extern`, [open question 19](../../design.md#open-question-19-trust-boundary)) |
| Assume/assert with blame, and finitization policies (sound vs complete) as declared, visible choices | Verdicts can say which policy and bound produced them ([design.md §3](../../design.md#3-principles) grades `Proved`/`Checked`) | A bounded `unsat` must not be reported as `Proved` |
| A symbolic profiler as part of the toolchain (term count, union size, merge cases per function) | Users can fix "code that explodes" themselves | More tooling |
| Synthesis from sketches as a feature of the same engine (holes are symbolic constants) | Policy or IAM synthesis, repair suggestions | Solver time |
| Keep explicit-state search as a separate engine for concurrency and sagas | Rosette does not cover interleavings; `crates/symbolic`'s `explicit`/`tla` engines do | Two engines to keep consistent |

What Rosette does *not* offer: proofs of unbounded properties (no induction; everything is bounded or solver-decided), proof objects (the solver is trusted; Turnstile+'s `define-axiom/z3` makes the same trade, [metaprogramming §9.3](metaprogramming.md#93-dependent-types-as-macros)), or typed effects that would tell the SVM which code is pure.

---

## Sources

All fetched 2026-12-20.

- The Rosette Guide (docs.racket-lang.org/rosette-guide), read: [index](https://docs.racket-lang.org/rosette-guide/index.html), [1 Getting Started](https://docs.racket-lang.org/rosette-guide/ch_getting-started.html), [2 Essentials](https://docs.racket-lang.org/rosette-guide/ch_essentials.html) (in full), [3.1 Lifted Racket Forms](https://docs.racket-lang.org/rosette-guide/ch_syntactic-forms_racket.html) and [3.2 Solver-Aided Forms](https://docs.racket-lang.org/rosette-guide/ch_syntactic-forms_rosette.html), §4 datatype sections (`sec_bools_ints_reals`, `sec_bitvectors`, `sec_UF`, `sec_pair`, `sec_vec`, `sec_box`, `sec_solvers-and-solutions`: skimmed), [6.1 Exported Racket Libraries](https://docs.racket-lang.org/rosette-guide/sec_racket-libs.html), [7.1 Reflecting on Symbolic Values](https://docs.racket-lang.org/rosette-guide/sec_value-reflection.html) (read), [8 Unsafe Operations](https://docs.racket-lang.org/rosette-guide/ch_unsafe.html) (in full), [9 Performance](https://docs.racket-lang.org/rosette-guide/ch_performance.html) (in full), [error tracing](https://docs.racket-lang.org/rosette-guide/ch_error-tracing.html) (skimmed). Chapter 5 (Structures) was not fetched.
- [Rosette package catalog entry](https://pkgs.racket-lang.org/package/rosette) (last updated date).
- Torlak and Bodík, *Growing Solver-Aided Languages with Rosette*, Onward! 2013, [PDF](https://homes.cs.washington.edu/~bodik/ucb/Files/2013/onward13.pdf): downloaded; abstract and tutorial skimmed (the PLDI 2014 paper covers the same examples).
- Torlak and Bodík, *A Lightweight Symbolic Virtual Machine for Solver-Aided Host Languages*, PLDI 2014, [PDF](https://homes.cs.washington.edu/~bodik/ucb/Files/2014/rosette-pldi2014.pdf): §1–2 read in full; §3–5 skimmed.
- Bornholt and Torlak, *Finding Code That Explodes under Symbolic Evaluation*, OOPSLA 2018, [PDF](https://unsat.cs.washington.edu/papers/bornholt-sympro.pdf): abstract, §1 and the anti-pattern catalog read.
- Nelson et al., *Scaling symbolic evaluation for automated verification of systems code with Serval*, SOSP 2019, [PDF](https://unsat.cs.washington.edu/papers/nelson-serval.pdf): abstract, §1–3, symbolic optimizations, memory model and evaluation extracts read.
- This repo: `crates/symbolic/README.md`, [design.md](../../design.md) §1, §3, §10, [typescript-effect overview](../typescript-effect/overview.md).

Not verified: whether Rosette 4 still has a `debug` query; Ocelot and other DSLs were not read; no Rosette program was run.
