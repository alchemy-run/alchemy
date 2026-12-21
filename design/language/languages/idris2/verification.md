# Idris 2: verification

In Idris 2 a proof is a total program whose type is the theorem; there are no tactics, no SMT integration and no separate proof language. Proofs are built interactively by **hole-driven development**: write the type, leave `?holes`, and let the editor case-split, add missing clauses, extract lemmas and search for terms. The trust story is the weak point. There is no small kernel: the elaborator, unifier, coverage and totality checkers, linearity checker and core type checker are all trusted; `Type : Type`; escape hatches (`believe_me`, `assert_total`, `assert_linear`, `%transform`, foreign types) are marked `%unsafe` for highlighting but not tracked; and twelve open issues are labelled "safety: proof of false". The project's own stance (FAQ): Idris "*allows* software developers to express invariants of their data and prove properties of programs, but will not *require* them to do so". Back to [overview](overview.md). Compare Lean 4's kernel approach in [Lean verification](../lean4/verification.md#kernel-trust).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Proofs are total programs

### Equality by recursion and `rewrite`

`plus` recurses on its first argument, so `plus Z n = n` holds by `Refl` but `plus n Z = n` needs induction, written as recursion.

```idris
plus_commutes_Z : (m : Nat) -> m = plus m Z            -- (real, docs "Pattern Matching Proofs")
plus_commutes_Z Z = Refl
plus_commutes_Z (S k)
   = let rec = plus_commutes_Z k in
         rewrite sym rec in Refl

total
plus_commutes_S : (k : Nat) -> (m : Nat) -> S (plus m k) = plus m (S k)
plus_commutes_S k Z = Refl
plus_commutes_S k (S j) = rewrite plus_commutes_S k j in Refl

plus_commutes : (n : Nat) -> (m : Nat) -> n + m = m + n
plus_commutes Z m = plus_commutes_Z m
plus_commutes (S k) m = rewrite plus_commutes k m in plus_commutes_S k m
```

The docs stress the `total` annotation: it "provides a guarantee that the proof is valid in *all* cases, not just those for which it happens to be well-defined". Without it a proof can be a non-terminating or non-covering program and still typecheck, because the default is only `covering`.

### Negation, `Void`, `Uninhabited`, `impossible`

`Not p = p -> Void`. Impossible clauses are written with `impossible` and checked by unification; `Uninhabited` gives `absurd`.

```idris
disjoint : (n : Nat) -> Z = S n -> Void       -- (real, tutorial "Theorem Proving")
disjoint n prf = replace {p = disjointTy} prf ()
  where
    disjointTy : Nat -> Type
    disjointTy Z = ()
    disjointTy (S k) = Void
```

### Proofs cost nothing at run time when they are at quantity 0

Most proof arguments are erased (`replace`, `sym`, `trans` take their equality at `0`; `auto 0 prf` for search-found proofs). Unlike Lean, this is per binder and must be written: a proof argument without `0` is passed at run time. `Subset a p` (value plus `(0 prf : p value)`) is the refinement type; it compiles to the value plus an erased field, which is removed.

---

## 2. Totality checking

| Check | Default | How |
| --- | --- | --- |
| Coverage | On (`%default covering`) | Case-tree compilation; `impossible` clauses checked by unification |
| Termination | Off unless `total`, `%default total` or `--total` | Size-change: on every recursive path some argument becomes a syntactic subterm; looks under constructors to depth `%totality_depth` (5); higher-order calls are not followed |
| Strict positivity | For `total` | Rejects non-positive data |
| Productivity | `Inf` arguments | Guarded corecursion |

```
(real, tutorial)
Void> :total empty1
Void.empty1 is not covering due to call to function empty1:hd
Void> :total empty2
Void.empty2 is possibly not terminating due to recursive path Void.empty2
```

Escape hatches: `assert_smaller x y` (claim `y` is smaller than `x`), `assert_total e`. The docs' own warning stands: "the current implementation has had limited effort put into it so far, so there may still be cases where it believes a function is total which is not. Do not rely on it for your proofs yet!" CHANGELOG_NEXT fixes several coverage and totality bugs after v0.8.0 (coverage checker issues #1800, #1998, #2318, #2539, #2822, #3357, #3679; totality in `namespace`/`mutual` blocks; recursive calls to the left of binders).

There is no well-founded recursion by measure in the language (a `Control.WellFounded` library exists, used by hand), no `partial_fixpoint`, and partial functions are not opaque constants: they are ordinary definitions that never unfold in types. Compare the Lean ladder in [Lean type-system](../lean4/type-system.md#3-termination).

---

## 3. Interactive, hole-driven development

### The editing commands

The REPL and the IDE protocol share one set of commands; each acts on a line and a name and returns new source (the `!` forms edit the file in place).

| Command | IDE protocol | Effect |
| --- | --- | --- |
| `:ac n f` | `:add-clause` | Template clause `f x y = ?f_rhs` from a signature |
| `:cs n c x` | `:case-split` | Split pattern variable `x`, dropping impossible cases |
| `:am n f` | `:add-missing` | Add clauses the coverage checker reports missing |
| `:ps n h` | `:proof-search` | Fill hole `h` by search over locals, recursive calls, constructors, hints |
| `:mw n f` | `:make-with` | Insert a `with` clause |
| `:ml` | `:make-lemma` | Lift a hole into a new top-level lemma with the right type |
| `:gd n f` | `generate-def` | Generate a whole definition by search plus case splitting |
| `:r` / refine | `:refine` | Fill a hole with a term, leaving new holes |
| `:t h` | `:type-of` | Show a hole's context (with quantities) and goal |

```idris
vzipWith : (a -> b -> c) -> Vect n a -> Vect n b -> Vect n c   -- (real, docs "Interactive Editing")
vzipWith f [] [] = ?vzipWith_rhs_1
vzipWith f (x :: xs) (y :: ys) = ?vzipWith_rhs_2
-- :ps 96 vzipWith_rhs_1   ==>  []
-- :ps 97 vzipWith_rhs_2   ==>  f x y :: vzipWith f xs ys
```

"This works because `vzipWith` has a precise enough type." `:gd` "works by a fairly simple brute force search… but is remarkably effective in a lot of situations": the docs list `my_cong`, `my_curry`, `append`, linear `lappend`, `zipWith` among definitions it generates, and the ECOOP paper notes `uncompress` for run-length encoding "was generated by type-directed program synthesis, rather than written by hand".

### Programming as a dialogue

The paper's framing: "Rather than trying to work out the complete program, with increasing frustration as the type checker rejects our attempts, we write the program step by step, and ask the type checker for more information on the variables in scope and the required result." With quantities, hole contexts also show what has been consumed:

```
(real, Brady 2021 §5)
cmd : Command
1 chan : Channel (ServerK (case cmd of ...) ...)
------------------------------
utilServer_rhs : L ()
```

Compared with Lean: Lean's goal display and `exact?`/`apply?` serve the same role, plus a full tactic language and `grind`; Idris 2 has holes, search and synthesis but no tactics (Idris 1 had an interactive tactic prover, not carried over; elaborator reflection can implement proof automation as a library, e.g. Frex).

### `failing` blocks as negative tests

```idris
failing                                       -- (real, docs "Failing blocks"): error if this typechecks
  validRefl : 1 === 1
  validRefl = Refl
-- Error: Failing block did not fail.
```

---

## 4. Trust: no small kernel

### What is trusted

Idris 2 has no de Bruijn-style kernel that re-checks elaborated terms. The FAQ calls the compile-time evaluator "part of the Idris kernel", meaning the `Core` modules; but elaboration writes directly into the core with unification solutions, and the checks that matter for soundness (coverage, totality, positivity, linearity, erasure of matches) run as separate passes in the same program. The trusted base is effectively the whole front end plus each backend's runtime.

| Component | Trusted for | Evidence of risk |
| --- | --- | --- |
| Unifier + elaborator | Every term | #3367 (meta solved at weaker quantity), #1031 (`?` implicit in patterns) |
| Linearity / erasure check | Quantities | #3010 (matching on erased values accepted, proof of `Void`) |
| Coverage checker | `impossible`, covering | #3800, CHANGELOG_NEXT fixes |
| Totality / positivity | Termination | #3907, #1771, #1988 ("total Omega : ⊥") |
| Universe checking | Consistency | None: `Type : Type` |
| Interfaces | Totality of methods | #2372 ("Interfaces with partial methods seen as total") |
| Primitives | Arithmetic laws | #601 ("Floats are inconsistent") |

Lean takes the opposite approach: everything above may be wrong because the kernel re-checks each declaration, and trust beyond the kernel is a named axiom visible to `#print axioms` ([Lean verification](../lean4/verification.md#axioms-are-tracked)). Idris 2 has no axiom tracking command; we found no equivalent of `#print axioms`.

### Escape hatches

```idris
||| Subvert the type checker.  This function is abstract, so it will not reduce
||| in the type checker.  Use it with care - it can result in segfaults or
||| worse!
public export %inline %unsafe
believe_me : a -> b -- TODO: make linear       -- (real, libs/prelude/Builtin.idr)

||| Assert to the usage checker that the given function uses its argument linearly.
public export %unsafe
assert_linear : (1 f : a -> b) -> (1 val : a) -> b
assert_linear = believe_me id
```

`%unsafe` only changes semantic highlighting ("highlighted in a different color to draw the user's attention"). Other unchecked claims: `assert_total`, `assert_smaller`, `%transform` rules, `%builtin IntegerToNatural` ("It is your responsibility to make sure this is correct"), every `%foreign` type, `unsafePerformIO`, and `idris_crash`. The `Consumable Int` implementation in the linear library uses `believe_me` with the comment "We can cheat to make built-in types consumable".

The cookbook gives the intended use of `believe_me`: casting `Refl` from `i === i` to `i === j` after a primitive `Int` equality test returned `True`, "assuming that Idris' primitives are correctly implemented".

### Known holes

The twelve open "safety: proof of false" issues on 2026-12-20: #3907 (positivity / structurally smaller), #3532 (constructor-less records), #3010 (matching on erased values), #2648 (dependent-pair pattern match), #2372 (partial interface methods seen as total), #2354, #2253 (proof of `Void` using holes the compiler never warns about), #1988 (`total Omega : ⊥`), #1771 (positivity checker), #1326 (type case on large parameters), #1031 (`?` implicit in patterns), #601 (floats). Plus `Type : Type`, which is a design state rather than a bug.

---

## 5. Laws and verified libraries

Interfaces do not carry laws. The FAQ gives two reasons: requiring proofs "goes against the philosophy… that Idris *allows* programmers to prove properties", and "A valid, lawful, implementation may not necessarily be provably lawful within the Idris system, especially if it involves higher order functions." The lawful `Control.Algebra` hierarchy in `contrib` was removed in v0.8.0; users are pointed to **Frex** (free extensions: normalising algebraic expressions by reflection, a research library) and `idris2-algebra`.

There is no SMT backend, no `decide` by kernel evaluation with recorded trust, no extraction to another prover, and no proof export format.

---

## 6. Testing as evidence

The compiler's own test suite is golden-file based (expected REPL/compiler output per directory, including expected type errors), and the `test` package exposes the runner for other projects. `failing` blocks put type-level negative tests in source. The `typedd-book` tests keep the *Type-Driven Development* book's code compiling. There is no property-based testing library in `base`/`contrib` (community libraries exist; not surveyed here).

---

## Trade-offs

| Choice | Gain | Cost |
| --- | --- | --- |
| Proofs as plain total programs | One language; proofs are ordinary code, erased by quantity | No tactics; long proofs are hand-written recursion |
| Hole-driven editing + `:gd` synthesis | Very fast feedback, generated boilerplate | Search is shallow (depth bounds, 1 s timeout) |
| No kernel | Fast implementation, self-hosted | Soundness depends on every checker; open proofs of false |
| Covering by default, total on request | Programs are not burdened by termination proofs | A "proof" without `total` may be bogus |
| `%unsafe` as highlighting | Visible in editors | Not tracked transitively |

## Options to take

- **Hole contexts with quantities, case-split, add-missing, make-lemma, generate-definition** as the default interaction model, exposed through a machine protocol so any editor or agent can drive it.
- **`failing` blocks** for negative tests.
- **Quantity 0 on proof arguments** as the erasure mechanism for refinements.

## Options to leave

- **No small kernel and no axiom tracking.** A design aiming at "SMT + a small kernel" needs the opposite of Idris's trust model.
- **Termination off by default** for anything used as a proof.
- **Laws omitted from interfaces** because some lawful instances are hard to prove; a middle ground is laws stated and checked by testing or SMT, with proofs optional.

## Questions it raises

- Can the interactive editing loop (holes, case split, synthesis) sit on top of a kernel-checked core without losing its speed? Lean suggests yes.
- Should unsafe escape hatches be tracked transitively, Lean-style, so a deploy can refuse code that depends on `believe_me` ([open question 4](../../design.md#open-question-4-smt-trust))?

## Sources

- Idris 2 documentation at `0f3cee3` (https://idris2.readthedocs.io/en/latest/): `proofs/index`, `proofs/definitional`, `proofs/propositional`, `proofs/inductive`, `proofs/patterns`, `proofs/pluscomm`, `tutorial/theorems`, `tutorial/interactive`, `implementation/ide-protocol`, `reference/failing`, `reference/pragmas` (`%unsafe`, `%transform`), `reference/builtins`, `backends/backend-cookbook` (`believe_me`), `faq/faq`, `updates/updates` (`:gd`).
- E. Brady, *Idris 2: Quantitative Type Theory in Practice*, ECOOP 2021, https://arxiv.org/abs/2104.00480: synthesis of `uncompress`, "dialogue with the type checker".
- Library sources at `0f3cee3`: `libs/prelude/Builtin.idr`, `libs/linear/Data/Linear/Interface.idr`.
- `CHANGELOG.md` v0.8.0 (`Control.Algebra` removal, totality under constructors) and `CHANGELOG_NEXT.md` (coverage/totality fixes).
- GitHub issue listing for label "safety: proof of false" (12 open, read 2026-12-20), issues #3010 and #3367 read in full: https://github.com/idris-lang/Idris2/issues
- C. Theocharis, E. Brady, *Type Theory With Erasure*, FSCD 2026, https://arxiv.org/abs/2605.00655 (#3367 analysis).
- Frex: https://github.com/frex-project/idris-frex (named in the v0.8.0 changelog; not read).
