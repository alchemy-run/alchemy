# Lean 4: verification

Proofs, tactics, decision procedures, SMT bridges and how trust is recorded and checked. Back to [overview](overview.md). Proof by reflection is on [metaprogramming](metaprogramming.md#5-proof-by-reflection). Snippets are copied from the sources unless marked **(sketch)**.

---

## Term-mode proofs and `calc`

A theorem is a definition whose type is a `Prop`. Structural pattern matching is induction.

```lean
theorem or_self : ∀ (b : Bool), or b b = b
  | true  => rfl
  | false => rfl

theorem Nat.le_succ_of_le : n ≤ m → n ≤ m + 1
  | .refl   => .step .refl
  | .step h => .step (Nat.le_succ_of_le h)

example (h1 : a < b) (h2 : b ≤ c) (h3 : c = d) : a < d :=
  calc a < b := h1
    _ ≤ c := h2
    _ = d := h3                              -- chained through Trans instances
```

Theorems are irreducible, elaborated statement-first, and only see section variables their statement mentions, so a proof edit cannot change the statement.

## Tactics

`by` switches to tactic mode anywhere a term is expected. Tactics build terms; the kernel re-checks them. (Writing tactics: [metaprogramming](metaprogramming.md#custom-tactics-by-macro).)

```lean
theorem sum_append (xs ys : List Nat) : sum (xs ++ ys) = sum xs + sum ys := by
  induction xs with
  | nil => simp [sum]
  | cons x xs ih => simp [sum, ih, Nat.add_assoc]

example (x y : Nat) (h : x < y) : 2 * x + 1 < 2 * y + 1 := by omega
example : (List.range 10).sum = 45 := by decide
theorem ack_gt_zero : ack n m > 0 := by fun_induction ack <;> simp [*, ack]
```

| Tactic | Does |
| --- | --- |
| `simp`, `simp only [...]`, `simp?` | Directed rewriting with `@[simp]` sets and simprocs; not confluent |
| `omega` | Linear `Nat`/`Int` arithmetic with literal `/` and `%` |
| `decide`, `decide +kernel` | Evaluate a `Decidable` instance |
| `cases`, `induction`, `rcases`, `obtain` | Case analysis and induction with patterns |
| `fun_induction f` | Induction following `f`'s branches |
| `conv => …` | Rewrite a chosen subterm, under binders |
| `cbv` | Call-by-value evaluation through equation lemmas (works on WF functions) |
| `exact?`, `apply?`, `rw?` | Library search |

## `decide`: evaluation as proof

`decide` synthesizes `Decidable p` ([type-system](type-system.md#decidable)), reduces it to `true`, and closes the goal with `of_decide_eq_true`. `+kernel` reduces in the kernel (ignores transparency, reduces once). `+native` runs compiled code and records **one axiom per call**, rejected unless `trustEvalAsAxioms` is set.

```lean
example : 2 + 2 ≠ 5 := by decide
set_option trustEvalAsAxioms true in
theorem bigSum : (List.range 1_001).sum = 500_500 := by native_decide
#print axioms bigSum    -- [bigSum._native.native_decide.ax_1]
```

`decide` gets stuck on instances defined by well-founded recursion (irreducible) or with `Eq.rec` from `rw`/`simp`. The manual's advice is `decidable_of_iff`.

## `grind`: an SMT-style tactic that emits kernel proofs

Shipped in Lean 4.22 (Aug 2025). Proof by contradiction over a shared E-graph ("whiteboard"): congruence closure, constraint propagation, E-matching, bounded case splits, and satellite solvers for linear integer arithmetic (cutsat/`lia`, complete for LIA), commutative rings and fields (Gröbner), ordered modules (`linarith`) and AC. Every fact it adds is an ordinary proof term.

```lean
example (a b c : Nat) (h₁ : a = b) (h₂ : b = c) : a = c := by grind
example (x y : Int) :
    27 ≤ 11 * x + 13 * y → 11 * x + 13 * y ≤ 45 →
    -10 ≤ 7 * x - 9 * y → 7 * x - 9 * y ≤ 4 → False := by grind
example [CommRing α] [IsCharP α 256] (x : α) : (x + 16)*(x - 16) = x^2 := by grind

theorem BinTree.mirror_count (t : BinTree α) : t.mirror.count = t.count := by
  induction t <;> grind [BinTree.mirror, BinTree.count]
```

Libraries teach `grind` with trigger annotations, the analogue of SMT `:pattern`:

```lean
@[grind =] theorem gf (x : Nat) : g (f x) = x := by simp [f, g]   -- trigger on the LHS
@[grind →] axiom Rtrans {x y z : Int} : R x y → R y z → R x z      -- forward, from hypotheses
grind_pattern fMono => f x, f y where
  guard x ≤ y
  x =/= y
attribute [grind cases] Not30                                       -- split on this predicate
```

Bounds: `(gen := 8)`, `(ematch := 5)`, `(branches := 1024)`. `grind?` prints the minimal `grind only [...]` call and a replayable script keyed by stable term hashes (`cases #3f5e`). Not for combinatorial search (pigeonhole, SAT-shaped puzzles); nonlinear terms are opaque to `lia` (`x * x ≥ 0` fails).

## `bv_decide`, `native_decide` and recorded trust

`bv_decide` bit-blasts to CaDiCaL and checks the LRAT certificate with a verified checker run as native code. `native_decide` trusts the compiler outright. Both add a named axiom per call and are refused unless trust is opted into.

```lean
set_option trustEvalAsAxioms true in
theorem Float.sin_zero_eq_zero :
    ((0.0 : Float).sin == (0.0 : Float)) = true := by
  native_decide
-- #print axioms: Float.sin_zero_eq_zero._native.native_decide.ax_1
```

## `vcgen`: Hoare triples over any monad

`Std.WP` gives programs a weakest-precondition semantics; `@[spec]` lemmas are Hoare triples; `vcgen` turns a goal about a monadic program into pure verification conditions that `grind` finishes. `mvcgen` is its deprecated predecessor; `vcgen` is experimental. This is the only route to verifying code in `IO`-like monads, which are otherwise opaque ([effects](effects.md)).

```lean
@[spec] theorem better_double_spec {Q : Unit → Nat → Prop} :
    ⦃ fun s => Q () (2 * s) ⦄ double ⦃ Q ⦄

example : … := by                           -- (sketch: syntax per the vcgen pages)
  vcgen [bump] invariants
  · I1
  with try finish
```

A program type opts in with a `WP` instance and adequacy lemmas (`Id.of_run_eq_wp`, `StateM.of_run_eq_wp`, `EStateM`…). De Moura's 2026 talk reports a new `SymM` framework making VC generation linear to n=1000 and a Dafny-style verifier on it (Velvet) faster than Dafny on 24/27 benchmarks (preliminary).

## External SMT: lean-smt and lean-auto

Community packages, not core. lean-smt (beta) calls cvc5 and **replays the proof in Lean**, possibly leaving goals; lean-auto monomorphizes higher-order goals and calls z3/cvc5/Zipperposition **without proof reconstruction**, or Duper (a Lean prover) with it.

```lean
import Smt
example [Nonempty U] {f : U → U → U} {a b c d : U}
  (h0 : a = b) (h1 : c = d) (h2 : p1 ∧ True) (h3 : (¬ p1) ∨ (p2 ∧ p3))
  (h4 : (¬ p3) ∨ (¬ (f a c = f b d))) : False := by
  smt [h0, h1, h2, h3, h4]

example : … := by auto [h1, h2]      -- general form: auto [<term>,*] u[<ident>,*] d[<ident>,*]
```

### Trade-offs

| Route | Trusted | Speed | Fit for our refinements |
| --- | --- | --- | --- |
| `grind`, `omega`, `simp` | Kernel only | Fast for their fragment | Good: proof terms, triggers in the library |
| `bv_decide` | Kernel + native checker axiom | SAT-scale | Good for bit-level IAM/ARN masks |
| lean-smt | Kernel (reconstructed) | Solver + replay | Good, but beta |
| lean-auto SMT, `native_decide` | Solver or compiler (axiom) | Fastest | Matches our "SMT, trust recorded" verdict |

---

## Contracts in `do` blocks (experimental, 4.34–4.36)

Lean 4.34–4.36 added experimental function contracts (`given` / `requires` / `ensures` / `throws`), loop `invariant` and `decreasing` clauses, and `assert` and `erased` inside `do` blocks, which moves Lean toward the contract style of Dafny and SPARK. The forms are listed in [syntax §15](syntax.md#15-specification-and-proof-syntax) and [§19](syntax.md#19-syntax-that-changed-recently-or-is-unstable); this page's other sections predate them and do not analyse them.

## Kernel trust

### Axioms are tracked

The standard axioms are listed on [type-system](type-system.md#axioms). `#print axioms` gives the transitive set a declaration depends on:

```lean
#print axioms nextOdd
-- 'nextOdd' depends on axioms: [propext, Classical.choice, Quot.sound]
```

Each untrusted computation is its own axiom: Lean moved from one `trustCompiler` axiom to one per native computation (`…._native.native_decide.ax_1`), and `sorry` shows up as `sorryAx`. The escape table (what each of `partial`, `unsafe`, `native_decide`, `sorry` trusts) is on [metaprogramming](metaprogramming.md#7-limits-soundness-and-cost).

### Checking proofs you did not write

The manual's trust ladder: the kernel accepted it; `#print axioms` lists only standard axioms; `lake comparator` builds a trusted statement file and an untrusted proof file in sandboxes, exports terms and replays them through independent kernels (`con-leche` in Lean, `con-ron` in Rust, nanoda, lean4lean).

```json
{
  "challenge_module": "Challenge",
  "solution_module": "Solution",
  "theorem_names": ["add_assoc"],
  "permitted_axioms": ["propext", "Quot.sound", "Classical.choice"]
}
```

The manual shows why the replay matters: `debug.skipKernelTC` plus `addDecl` admits `False` with "does not depend on any axioms"; only the external replay rejects it. The kernel export format is newline-delimited JSON with name, level and expression tables.

---

## What we take

- **Small kernel, untrusted elaborator.** Unchanged and reinforced. Our refinements, SMT and tactics produce kernel terms or recorded trust ([§9.2 Trust](../../design.md#92-trust)).
- **Trust as named axioms, one per external decision (one axiom per untrusted computation, listed by `#print axioms`).** Lean moved from one `trustCompiler` axiom to one per native computation, with `#print axioms` and permitted-axiom lists. Our verdicts should record each SMT call the same way ([open question 4](../../design.md#open-question-4-smt-trust)).
- **`grind` as the shape of our automation.** An E-graph with theory solvers, library-supplied triggers, bounded instantiation, proof terms out. New from this research: it is the closest existing answer to "SMT discharges refinement obligations without leaving the kernel".
- **Hoare triples over handlers (`vcgen`).** Weakest preconditions per effect, `@[spec]` lemmas, VCs closed by `grind`. Directly applicable to `reconcile_converges`-style laws over effectful code ([§10](../../design.md#10-verification-engines)).
- **External kernel replay** (`lake comparator`, NDJSON export) as the model for checking proofs produced by agents.

## Questions for us

- **Do we copy `grind`'s trigger annotations as part of `law` declarations?** Pattern quality is `grind`'s main usability issue; laws could carry triggers by default.
- **Is a WP-per-handler semantics enough for Layers?** `vcgen` needs a `WP` instance per monad; our handlers would need the same, and the question is whether it composes across Layers ([§7.3](../../design.md#73-layers)).
- **Floats:** Lean models bit-level IEEE ops in the logic and leaves libm opaque, with `native_decide` as the only escape. Is that our answer too ([open question 10](../../design.md#open-question-10-floats-in-verified-code))?

## Sources

- Lean reference manual (https://lean-lang.org/doc/reference/latest/): `Tactic-Proofs/` (all pages, incl. `Tactic-Reference`), `The-Simplifier/`, `The--grind--tactic/`, `The--mvcgen--tactic/`, `The--vcgen--tactic/`, `Definitions/Theorems`, `Terms/Proofs`, `Axioms/`, `External-Kernels/`, `ValidatingProofs/`
- *Theorem Proving in Lean 4*: `Propositions-and-Proofs`, `Quantifiers-and-Equality`, `Tactics`, `The-Conversion-Tactic-Mode`
- *Functional Programming in Lean*: `Interlude___-Tactics___-Induction___-and-Proofs`, `Programming___-Proving___-and-Performance/`
- Lean 4.22.0 release notes (`grind`): https://lean-lang.org/doc/reference/latest/releases/v4.22.0/
- de Moura, *Scalable Software Verification in Lean 4* (2026 talk slides; `SymM`, `vcgen` scaling, Velvet vs Dafny, preliminary): https://leodemoura.github.io/static/svil26/
- lean-smt README: https://github.com/ufmg-smite/lean-smt
- lean-auto README: https://github.com/leanprover-community/lean-auto
- Full page list: [overview](assessment.md#sources)
