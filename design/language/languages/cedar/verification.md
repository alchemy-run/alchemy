# Cedar: verification

Back to [overview](overview.md).

Cedar is built by **verification-guided development**: an executable model of each component is written in Lean, properties are proved about the model, and the Rust production code is checked against the model by **differential random testing** (DRT: generate millions of inputs, run both, compare outputs) plus **property-based testing** (PBT) for parts with no model. The proved properties cover the authorizer (default deny, forbid overrides permit, order and duplicate independence), the validator (type soundness), slicing (policy and entity slices give the same answer), partial and batched evaluation, and the **symbolic compiler**, which turns policies into SMT formulas and is proved both sound and complete. That compiler, open-sourced in 2025 as **Cedar Analysis**, decides equivalence, subsumption ("no new access"), always-allows, always-denies, never-errors and disjointness with concrete counterexamples. The encoding stays inside decidable SMT theories because the language was cut to fit it. This page shows the process, the theorems, the encoding, what was given up for decidability, and the measured costs.

Snippets are **(real)** (copied or abridged from the cited source) or **(sketch)**.

---

## 1. Verification-guided development

The FSE 2024 paper names three parts: "writing an executable model of the system and mechanically proving properties about the model; writing production code for the system and using differential random testing (DRT) to check that the production code matches the model; and using property-based testing (PBT) to check properties of unmodeled parts of the production code."

```
            ┌───────────────┐   proofs (Lean kernel)
            │  Lean model   │◀──────────────────────── properties
            └──────┬────────┘
   random input    │ same output?            ┌──────────────┐
   (schema → ──────┼────────────────────────▶│  Rust prod   │◀── PBT (round trips, parser)
    entities →     │                          └──────────────┘
    policies)      ▼
              bug or evidence
```

The team considered and rejected two alternatives. Writing everything in Lean and shipping its generated C was rejected for the developer pool, debugging through generated C, and because "C is a memory-unsafe language, so a bug in the Lean compiler could lead to security issues." Proving the Rust directly was rejected because Rust verifiers "cannot handle much of the standard library, they support only certain code idioms, they sometimes have trouble scaling" (FSE §1). A release is gated on it: "A new version of Cedar isn't released unless its model, proofs, and differential tests are up to date" (Lean blog). The RFC process makes the same rule a stabilization requirement: "corresponding changes have been made to the cedar-spec repo, both the formal model and the DRT infrastructure."

### From Dafny to Lean

The first model (2023) was in Dafny. RFC 32 (accepted 2023-10-24) moved it to Lean: Dafny's automation suited "basic security properties of Cedar's authorizer", but "proving Cedar's meta-theoretic properties (such as validator soundness) is less suited for Dafny's automation … they need to be highly detailed, favoring the use of an interactive theorem prover." At the time the Dafny development was "~6,000 lines of modeling code", the validation soundness proof "~2,000 LOC". The Dafny model was deprecated in `cedar-spec` v3.1.0 (2024-03-08).

The 2024 Lean blog gives sizes and times after the port:

| Component | Lean model (LOC) | Lean proofs (LOC) | Rust production (LOC) |
| --- | --- | --- | --- |
| Custom sets and maps | 244 | 681 | n/a |
| Evaluator and authorizer | 897 | 347 | 13,664 |
| Validator | 532 | 4,686 | 11,251 |
| Total | 1,673 | 5,714 | 24,915 |

"At 4,686 lines of code, this proof took 18 person-days to develop." "On average, Lean takes 5 microseconds to evaluate a differential testing input, compared to 7 microseconds for Rust." "It takes 185 seconds in total to check all proofs and compile models for execution." (The FSE paper reports 6 µs vs 10 µs and "about 3 minutes" for the same period, and a different Rust LOC split.) The model has grown since: at `b182068` the `cedar-lean` directory holds about 137,000 lines of `.lean` (counted with `wc`, including tests, protobuf glue and the symbolic compiler and its proofs); no recent per-component breakdown was found.

One modelling cost the blog names: Lean's standard sets and maps carry invariants that make a recursive `Value` type non-well-founded, so the team wrote "custom set and map data types that replace embedded invariants with separate theorems".

## 2. Authorization theorems

**(real)** `cedar-spec/cedar-lean/Cedar/Thm/Authorization.lean` (statements only):

```lean
/-- Forbid trumps permit: if a `forbid` policy is satisfied, the request is denied. -/
theorem forbid_trumps_permit (request : Request) (entities : Entities) (policies : Policies) :
  (IsExplicitlyForbidden request entities policies) →
  (isAuthorized request entities policies).decision = .deny

/-- A request is allowed only if it is explicitly permitted. -/
theorem allowed_only_if_explicitly_permitted (request : Request) (entities : Entities) (policies : Policies) :
  (isAuthorized request entities policies).decision = .allow →
  IsExplicitlyPermitted request entities policies

/-- Default deny: if not explicitly permitted, the request is denied. -/
theorem default_deny (request : Request) (entities : Entities) (policies : Policies) :
  ¬ IsExplicitlyPermitted request entities policies →
  (isAuthorized request entities policies).decision = .deny

/-- Order and duplicate independence -/
theorem order_and_dup_independent (request : Request) (entities : Entities) (policies₁ policies₂ : Policies) :
  policies₁ ≡ policies₂ →
  isAuthorized request entities policies₁ = isAuthorized request entities policies₂

/-- Adding a forbid policy won't change a Deny decision. -/
theorem unchanged_deny_when_add_forbid (request : Request) (entities: Entities) (policies: Policies) (policy₂: Policy) :
  policy₂.effect = .forbid →
  (isAuthorized request entities policies).decision = .deny →
  (isAuthorized request entities (policy₂ :: policies)).decision = .deny
```

The file also proves `allowed_iff_explicitly_permitted_and_not_denied`, `unchanged_allow_when_add_permit`, `determiningPolicies_of`, `unchanged_erroring_when_add_policy` and `determining_erroring_disjoint_when_unique_ids`. These are short because the definition is short; the FSE paper prints the whole proof of `forbid_trumps_permit` as three tactics (`intro h; unfold isAuthorized; simp [...]`).

Monotonicity is the property a deploy tool cares about: adding a `permit` never removes access, adding a `forbid` never adds it. With order independence, a policy set behaves like a set of rules, not a program.

## 3. Validator, slicing and level theorems

**(real)** `Cedar/Thm/Typechecking.lean`:

```lean
theorem typecheck_is_sound (policy : Policy) (env : TypeEnv) (t : CedarType) (request : Request) (entities : Entities) :
  InstanceOfWellFormedEnvironment request entities env →
  typecheck policy env = .ok t →
  (∃ (b : Bool), EvaluatesTo policy.toExpr request entities b)
```

`EvaluatesTo` allows `entityDoesNotExist`, `extensionError` or `arithBoundsError`; the policy-set version `validation_is_sound` is on [type-system](type-system.md#what-validation-guarantees-the-soundness-theorem).

**(real)** `Cedar/Thm/PolicySlice.lean`:

```lean
theorem isAuthorized_eq_for_sound_policy_slice (req : Request) (entities : Entities) (slice policies : Policies) :
  IsSoundPolicySlice req entities slice policies →
  isAuthorized req entities slice = isAuthorized req entities policies

theorem isAuthorized_eq_for_scope_based_policy_slice (request : Request) (entities : Entities) (policies : Policies) :
  isAuthorized request entities (BoundAnalysis.slice scopeAnalysis request entities policies) =
  isAuthorized request entities policies
```

Level validation (`validate_with_level_is_sound`, [type-system](type-system.md#8-level-validation)) and its corollary `validate_with_level_no_dne` (no `entityDoesNotExist` when the store is closed at level `n`) complete the picture: with both, a validated policy can fail only on overflow.

## 4. Partial evaluation, batched evaluation and slicing

**(real)** `Cedar/Thm/TPE.lean` and `Cedar/Thm/BatchedEvaluator.lean`:

```lean
/-- Main partial authorization soundness theorem: If partial authorization
returns a decision, then concrete authorization will reach the same. -/
theorem partial_authorize_decision_is_sound {schema : Schema}
  {policies : List Policy} {req : Request} {es : Entities}
  {preq : PartialRequest} {pes : PartialEntities}
  {response : TPE.Response} {decision : Decision} :
  TPE.isAuthorized schema policies preq pes = Except.ok response →
  isValidAndConsistent schema req es preq pes = Except.ok () →
  response.decision = some decision →
  (Spec.isAuthorized req es policies).decision = decision

theorem batched_authorize_decision_eq_authorize {schema : Schema} {policies : List Policy} {req : Request}
  {es : Entities} {response : TPE.Response} {d : Decision} :
  EntityLoader.WellBehaved es loader →
  schema.validateWellFormed = .ok () →
  validateEntities schema es = .ok () →
  batchedAuthorize schema policies req loader iters = .ok response →
  response.decision = some d →
  (Spec.isAuthorized req es policies).decision = d
```

`reauthorize_is_sound` (re-authorizing residuals with concrete data equals direct authorization) and six more theorems about determining and erroring policies are in the same file.

## 5. Differential random testing and property-based testing

Inputs are generated **type-directed**: schema first, then a conforming entity store, then policies and requests that use it. A second generator keeps names valid but lets conditions be ill-typed, to exercise error paths. "The type-directed generator produces more complicated inputs, like set operations, than the non type-directed version, leading to deeper coverage of core logic and faster bug discovery. So we use both" (FSE §4.1). Each target ran "for 6 hours" daily on 4 vCPUs/8 GB in 2024; minimized corpora become integration tests.

The FSE paper's bug count by target (2024):

| Property | Generator | Bugs found |
| --- | --- | --- |
| Rust/Lean authorizer parity | ABAC type-directed, ABAC, RBAC | 6 |
| Rust/Lean validator parity | ABAC type-directed | 4 |
| Parser round trip | ABAC | 6 |
| Formatter round trip | ABAC | 2 |
| Parser safety | random bytes | 0 |
| Validation soundness (PBT) | ABAC type-directed | 3 |

Twenty-one bugs from DRT/PBT plus four from proofs. Examples from the paper: a bug in a third-party IP-address parsing crate (Cedar now has its own parser), and the dropped string-length feature. Its limits are stated: DRT missed the validator non-termination bug found by Lean's termination checker ("the probability of generating inputs triggering this bug is extremely low"), and AST-based generators cannot produce malformed text.

At `b182068` the DRT README lists about 80 targets. New since 2024: TPE parity (`tpe-is-authorized-drt`, `tpe-residual-reauthorize-drt`), partial request/entity validation, schema linking (`partial-schema-link-drt`, plus an order-independence PBT), level validation, batched evaluation, entity transitive-closure repair, protobuf round trips, and symbolic-compiler targets (`symcc-term-drt-*` comparing Lean and Rust compilers term for term, `symcc-cex-drt`, `symcc-smt-script-drt`, `symcc-check-*-ok`).

## 6. Cedar Analysis: the symbolic compiler

### What it answers

**(real)** `cedar-spec/cedar-lean/Cedar/SymCC.lean` (doc comments, abridged):

```lean
/-- Returns `none` iff the authorization decision of `ps₁` implies that of `ps₂` for
every well-formed input in `εnv`. That is, every input allowed by `ps₁` is
allowed by `ps₂` … Otherwise returns an input `some env` that is allowed by `ps₁` but denied by `ps₂`. -/
def implies? (ps₁ ps₂ : Policies) (εnv : SymEnv) : SolverM (Option Env) :=
  sat? (ps₁ ++ ps₂) (verifyImplies ps₁ ps₂) εnv

def alwaysAllows? (ps : Policies) (εnv : SymEnv) : SolverM (Option Env)
def alwaysDenies? (ps : Policies) (εnv : SymEnv) : SolverM (Option Env)
def equivalent?   (ps₁ ps₂ : Policies) (εnv : SymEnv) : SolverM (Option Env)
def disjoint?     (ps₁ ps₂ : Policies) (εnv : SymEnv) : SolverM (Option Env)
def neverErrors?  (p : Policy) (εnv : SymEnv) : SolverM (Option Env)
-- plus per-policy matchesEquivalent?, matchesImplies?, matchesDisjoint?, alwaysMatches?, neverMatches?
```

| Question | Query | Use |
| --- | --- | --- |
| Policy set A ⊆ B ("no new access") | `implies? A B` | Gate a change; check a policy against an upper bound |
| A = B | `equivalent?` | Refactoring |
| Allows everything / nothing | `alwaysAllows?`, `alwaysDenies?` | Vacuity, over-broad grants |
| A ∩ B = ∅ | `disjoint?` | Separation of duty |
| Policy never errors | `neverErrors?` | Catch the errors validation cannot (overflow, missing entities) |
| Per-policy shadowing, override, redundancy | `matches*` family | Lint findings |

Each query is per **symbolic environment**, one per (principal type, action, resource type) from the schema, mirroring the validator's environments. Counterexamples are concrete requests plus entity stores that can be replayed through the concrete authorizer, as in the Rust crate's example.

**(real)** `cedar/cedar-policy-symcc/README.md` (abridged):

```rust
for req_env in schema.request_envs() {
    let compiled_policies = CompiledPolicySet::compile(&policy_set, &req_env, &compiled_schema).unwrap();
    let always_allows = compiler.check_always_allows_opt(&compiled_policies).await.unwrap();
    assert!(!always_allows);
    let cex = compiler.check_always_allows_with_counterexample_opt(&compiled_policies).await.unwrap().unwrap();
    let resp = Authorizer::new().is_authorized(&cex.request, &policy_set, &cex.entities);
    assert!(resp.decision() == Decision::Deny);
}
```

### The encoding

The compiler takes a symbolic environment built from the schema and produces a term of type `Option τ`, where `none` encodes an error. Types map directly to SMT sorts.

**(real)** OOPSLA paper, Fig. 8 (rendered from the PDF):

```
T(Bool) := Bool    T(Long) := (_ BitVec 64)    T(String) := String    T(Set τ) := (Set T(τ))
T(E) := ι(E)  where E is an entity type          -- a datatype with one String field eid
T(R) := ι(R)  where R = {ω1 f1 : τ1, ..., ωn fn : τn}   -- a datatype; optional fields are Option
```

The entity store becomes uninterpreted functions: one from each entity type to its attribute record, one per (type, ancestor type) pair to a set of ancestors, and (since RFC 82) one binary function per type for tags.

**(real)** OOPSLA paper, Example 4.1 (TinyTodo, `GetList`):

```smt
(declare-datatype User ((User (eid String)))) ; Entity types
(declare-datatype Team ((Team (eid String))))
(declare-datatype List ((List (eid String)))) ; Record types
(declare-datatype ListRecord ((ListRecord (readers Team) (editors Team) (owner User))))
(declare-fun listAttrs (List) ListRecord) ; Attribute functions
(declare-fun userInTeam (User) (Set Team)) ; Ancestor functions
(declare-fun teamInTeam (Team) (Set Team))
(declare-const principal User) ; principal constant
(declare-const resource List) ; resource constant
```

`principal in resource.readers` compiles to `(some (set.member (readers (listAttrs resource)) (userInTeam principal)))`. `like` compiles to `str.in_re` against a regular expression built from the pattern (`Cedar/SymCC/Encoder.lean`). The Lean term language lists exactly which SMT operators can appear.

**(real)** `Cedar/SymCC/Op.lean` (abridged):

```lean
public inductive Op : Type where
  ---------- SMTLib core theory of equality with uninterpreted functions (`UF`) ----------
  | not | and | or | eq | ite
  | uuf : UUF → Op
  ---------- SMTLib theory of finite bitvectors (`BV`) ----------
  | bvneg | bvadd | bvsub | bvmul | bvslt | bvsle | bvult | bvule
  | bvnego | bvsaddo | bvssubo | bvsmulo   -- overflow predicates
  | zero_extend : Nat → Op
  -- (division, remainder and shift operators also appear)
  ---------- CVC theory of finite sets (`FS`) ----------
  | set.member | set.subset | set.inter
  ---------- Core ADT operators with a trusted mapping to SMT ----------
  | option.get | record.get : Attr → Op | string.like : Pattern → Op
  ---------- Extension ADT operators with a trusted mapping to SMT ----------
  | ext : ExtOp → Op
```

The solver is cvc5 (1.0.5 in the paper, 1.3.1 for the Rust crate), because finite sets are a cvc5 theory, not standard SMT-LIB. The encoder emits `(set-logic ALL)`.

### Ground hierarchy constraints instead of quantifiers

Unconstrained ancestor functions admit cyclic hierarchies, which give spurious counterexamples (`Team::"A" in Team::"B" && Team::"B" in Team::"A"` would be satisfiable). Quantified acyclicity and transitivity axioms would fix that but "the quantifiers make the encoding undecidable, causing timeouts or unknown results". The compiler instead computes the expression's **footprint** (every subexpression of entity type, a finite set because there are no loops) and emits acyclicity and transitivity facts only for those terms.

**(real)** OOPSLA paper, Example 4.4:

```smt
(assert (not (set.member (Team "A") (teamInTeam (Team "A")))))
(assert (not (set.member (Team "B") (teamInTeam (Team "B")))))
(assert (=> (set.member (Team "B") (teamInTeam (Team "A")))
    (set.subset (teamInTeam (Team "B")) (teamInTeam (Team "A")))))
(assert (=> (set.member (Team "A") (teamInTeam (Team "B")))
    (set.subset (teamInTeam (Team "A")) (teamInTeam (Team "B")))))
```

**(real)** `Cedar/SymCC/Enforcer.lean` header: "A valid Cedar hierarchy graph is the irreflexive transitive closure of a DAG … The grounding relies on the fact that a Cedar expression can reference only a finite number of entities (so the domain of the quantification is finite), and we can compute an overapproximation of that set by statically analyzing the expression."

### Soundness and completeness theorems

The paper (2024) had the proof "on paper" with Lean proofs "underway". They are now in `cedar-spec`.

**(real)** `Cedar/Thm/SymbolicCompilation.lean`:

```lean
theorem compile_is_sound {x : Expr} {env : Env} {εnv : SymEnv} {t : Term.Outcome εnv} :
  εnv.WellFormedFor x →
  env.WellFormedFor x →
  env ∈ᵢ εnv →
  compile x εnv = .ok t →
  ∃ (o : Outcome Value),
    o ∈ₒ t ∧
    evaluate x env.request env.entities ∼ o

theorem compile_is_complete {x : Expr} {εnv : SymEnv} {t : Term.Outcome εnv} {o : Outcome Value} :
  εnv.WellFormedFor x →
  compile x εnv = .ok t →
  o ∈ₒ t →
  ∃ (env : Env),
    env.WellFormedFor x ∧
    env ∈ᵢ εnv ∧
    evaluate x env.request env.entities ∼ o

theorem compile_well_typed {tx : TypedExpr} {Γ : TypeEnv} :
  Γ.WellFormed →
  TypedExpr.WellTyped Γ tx →
  ∃ t : Term,
    compile tx.toExpr (SymEnv.ofEnv Γ) = .ok t ∧
    t.WellFormed (SymEnv.ofEnv Γ).entities ∧
    t.typeOf = .option (TermType.ofType tx.typeOf)
```

Soundness: every concrete run is represented by the term. Completeness: every outcome the term admits is produced by some concrete, well-formed environment, so a counterexample is never spurious. `compile_well_typed`: every validated policy compiles. Each analysis then gets its own pair.

**(real)** `Cedar/Thm/Verification.lean`:

```lean
theorem verifyImplies_is_sound {ps₁ ps₂ : Policies} {εnv : SymEnv} {asserts : Asserts} :
  εnv.StronglyWellFormedForPolicies ps₁ →
  εnv.StronglyWellFormedForPolicies ps₂ →
  verifyImplies ps₁ ps₂ εnv = .ok asserts →
  εnv ⊭ asserts →
  ∀ env,
    env ∈ᵢ εnv →
    env.StronglyWellFormedForPolicies ps₁ →
    env.StronglyWellFormedForPolicies ps₂ →
    ifFirstAllowsSoDoesSecond
      (Spec.isAuthorized env.request env.entities ps₁)
      (Spec.isAuthorized env.request env.entities ps₂)
```

Its `_is_complete` twin says that if the assertions are satisfiable there is a strongly well-formed, enum-complete `env` on which `ps₁` allows and `ps₂` denies. The same pair exists for `verifyNeverErrors`, `verifyAlwaysMatches`, `verifyNeverMatches`, `verifyMatchesEquivalent`, `verifyMatchesImplies`, `verifyMatchesDisjoint`, `verifyEquivalent`, `verifyDisjoint`, `verifyAlwaysDenies` and `verifyAlwaysAllows`.

### What is trusted

| Component | Trusted? |
| --- | --- |
| Lean model ↔ Lean compiler and proofs | Kernel-checked |
| The SMT-LIB printer and the mapping of `Op` constructors to SMT symbols | Trusted ("Core ADT operators with a trusted mapping to SMT") |
| cvc5's answer | Trusted: `unsat` is taken as proof; there is no proof reconstruction into Lean |
| Rust `cedar-policy-symcc` | Differentially tested against the Lean compiler (`symcc-term-drt-*`) |
| Rust parser producing the AST both consume | Tested (round-trip PBT), not modelled |

The 2025 announcement says "The underlying SMT solver constructs a mathematical proof to verify this" (about soundness); the cvc5 proof is not checked by Lean in the code read.

## 7. What the language gave up for decidability

The OOPSLA paper states the design target: "Cedar's design has been finely balanced to allow for a sound and complete logical encoding." Each restriction below is visible in the sources.

| Restriction | Where it shows | What it keeps decidable |
| --- | --- | --- |
| No loops, recursion, user functions, `let` | Grammar; `Expr` has 13 constructors | Finite footprint ⇒ ground hierarchy constraints |
| No quantifiers over sets (`any?`/`all?`) | RFC 21 accepted 2023-11-08, rejected 2024-05-21: "even the revised version is not analyzable … further restrictions would be needed" | Finite-set theory without quantifier instantiation |
| `in` excluded from the proposed quantifier predicates | RFC 21: "it is expensive to analyze" | |
| `Long` is 64-bit with overflow errors | Bit-vector theory with overflow predicates (`bvsaddo`, …) | Exact arithmetic semantics in BV |
| General multiplication allowed (2024) | RFC 57: "multiplication by a general expression is not much more expensive than multiplication by an arbitrary constant" in BV; "we'd prefer to use a linter to warn users about … expensive expressions" | Still decidable (BV), possibly slow |
| Strings: equality and `like` with `*` only | `string.like` → `str.in_re` | Regular membership on constant patterns |
| No string length/concat | FSE §4.3 (length dropped); validator help "Cedar does not support string concatenation" | Avoids word equations |
| No time zones, no `currentTime()` | RFC 80 | No input-dependent loops, purity |
| Depth-only record subtyping, no entity subtyping | Paper §3.4 | Records as fixed datatypes |
| Tags as dedicated operators | RFC 82 | One uninterpreted function per type |
| Strict validation default | RFC 19, `ValidationMode::Strict` "amenable for analysis" | Every validated policy compiles |
| Sets homogeneous, no empty literal | Strict rules | One SMT element sort per set |

A recurring pattern in the RFCs is that a feature request is judged by three questions: can it be modelled in Lean, does validation stay sound, does the SMT encoding stay decidable.

## 8. Performance of the analysis

| Measurement | Number | Source |
| --- | --- | --- |
| Refactoring check (expand action lists into one policy per action), encode + solve, median of 50 | github 27.1+33.8 ms, gdrive 16.4+28.9 ms, TinyTodo 52.2+67.4 ms (correct); 29.9+40.9, 19.6+34.9, 56.2+77.3 ms (buggy) | OOPSLA Table 1, cvc5 1.0.5, Xeon 8124M |
| Average over examples | "on average, 75.1 ms to encode and solve" | OOPSLA §1 |
| Validation cost | O(n·a) for policy size n, actions a (estimate) | OOPSLA §2.5 |

No published numbers were found for the 2025 Lean-based compiler or the Rust `cedar-policy-symcc` on large policy stores; the `cedar-benchmarking` tool in `cedar-spec` measures parsing, validation and authorization only.

## 9. Comparison with Zelkova (AWS IAM)

AWS's analyzer for IAM policies, Zelkova (FMCAD 2018), is the closest system; details on [aws-iam](aws-iam.md#4-zelkova-smt-reasoning-over-iam).

| | Cedar SymCC | Zelkova |
| --- | --- | --- |
| Target | A language designed for it | An existing JSON language (IAM) |
| Encoding claims | Sound and complete, decidable, proved in Lean | Sound; "PSPACE-complete" problem; returns "unknown" on unsupported constructs or timeout |
| Strings | `like` with `*` → regex membership | `*` and `?` wildcards: prefix/suffix/contains for ≤2 `*`, else regex; in-house Z3Automata |
| Hierarchy | Uninterpreted ancestor functions + ground constraints | None in policies (principals are strings) |
| Core question | `implies?`, `equivalent?`, … | "less-or-equally-permissive" between two policies |
| Scale | Not published | "many millions of times daily"; "99% of policy questions can be answered in less than 160 milliseconds" |

## 10. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Executable model in the language's own prover + DRT against the native implementation | Proofs on a readable spec, freedom in the production code | Two implementations; generator engineering; tests not proofs |
| Make "compilable to SMT" a theorem about the type checker (`compile_well_typed`) | Every accepted policy is analyzable; no "unknown" | The type system must be designed with the encoding |
| Per-analysis sound+complete theorem pairs | Users trust both "verified" and counterexamples | Proof effort per analysis |
| Ground constraints from a finite footprint instead of quantifiers | Decidability with transitive relations | Requires a loop-free fragment |
| Record solver calls as trusted (like Lean's named axioms) | Honest trust accounting | Without proof reconstruction, the solver is in the trust base |
| Judge every feature by Lean-model / validator / SMT cost (RFC practice) | Language stays analyzable | Users lose expressiveness (quantifiers, string ops, time zones) |

## Sources

- `cedar-spec/cedar-lean`: `README.md` (verified properties list), `Cedar/Thm/{Authorization,Typechecking,Validation,PolicySlice,SymbolicCompilation,Verification,TPE,BatchedEvaluator}.lean` (statements), `Cedar/SymCC.lean`, `Cedar/SymCC/{Op,Term,TermType,Env,Enforcer,Encoder,Compiler}.lean`; line count via `wc` over `cedar-lean/**/*.lean`
- `cedar-spec/cedar-drt/README.md` (target table), `cedar-drt/fuzz/fuzz_targets/` (listing); `cedar-spec/cedar-lean-cli/README.md`; `cedar-spec/cedar-benchmarking/README.md`
- `cedar/cedar-policy-symcc/README.md`
- RFCs 0019, 0021 (archived), 0032, 0057, 0080, 0082; `rfcs/README.md` (stabilization requirements)
- Disselkoen et al., FSE Companion 2024, full: https://arxiv.org/abs/2407.01688
- Cutler et al., OOPSLA 2024, §2.6, §3.5, §4, §5.4: https://arxiv.org/abs/2403.04651
- Hietala and Torlak, *Lean Into Verified Software Development* (2024-04-08), full: https://aws.amazon.com/blogs/opensource/lean-into-verified-software-development/
- Hicks, *How we built Cedar with automated reasoning and differential testing* (2023, Dafny-era): https://www.amazon.science/blog/how-we-built-cedar-with-automated-reasoning-and-differential-testing
- Erickson and Hadarean, *Introducing Cedar Analysis* (2025-06-16), full: https://aws.amazon.com/blogs/opensource/introducing-cedar-analysis-open-source-tools-for-verifying-authorization-policies/
- Backes et al., *Semantic-based Automated Reasoning for AWS Access Policies using SMT* (FMCAD 2018): https://www.cs.utexas.edu/~hunt/FMCAD/FMCAD18/papers/paper3.pdf

Not verified: the full proofs (read statements only); whether any part of the Lean symbolic compiler reconstructs cvc5 proofs (none seen); current analysis performance at scale.
