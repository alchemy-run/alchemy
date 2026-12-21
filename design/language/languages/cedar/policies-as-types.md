# Cedar: policies as types (extra page)

Back to [overview](overview.md).

This page lays out options, not recommendations, for a programming language whose type or effect system carries authorization: what it would take to map effect rows or capabilities to (principal, action, resource, condition) tuples, where the action sets come from, how deploy-time resource identity and conditions fit, what "least privilege guaranteed" can mean as a two-sided containment, how an SMT encoding like Cedar's or Zelkova's could check it, and how Wing, Alchemy bindings, Blood's package capability grants and Unison's deploy-time ability row each approximate it. Facts are cited to sibling pages; every sentence that is this page's own analysis ends with **(analysis)**. The requirement it serves is [design.md §1.6](../../design.md#16-additional-requirements-from-the-design-discussion) item 6 and [§11.2](../../design.md#112-iam-from-effect-rows), with the open [question 16](../../design.md#open-question-16-iam-model).

Snippets are **(real)** (copied or abridged from a cited source) or **(sketch)**.

---

## 1. The target shape

Every system on [aws-iam](aws-iam.md#10-other-policy-languages-one-rule-four-ways) reduces a grant to a set of request tuples (principal, action, resource, context) and a policy to a predicate over them **(analysis)**. Cedar makes this literal: `isAuthorized` is a function of exactly those four components and an entity store ([type-system](type-system.md#5-the-authorization-semantics-in-14-lines-of-lean)). For a deployed function, the principal is fixed (its role), so a policy is a predicate over (action, resource, context) **(analysis)**. A type system that "carries authorization" therefore has to produce, for each deployable closure, a description of a set of (action, resource, context) triples, and a translation of that set into the target's policy language **(analysis)**.

**(sketch)** The shape, in the provisional notation of design.md §11.2:

```
fn thumbnail(k: Text where startsWith(k, "uploads/")) -> Unit
  needs { S3.GetObject(Photos, k), S3.PutObject(Thumbs, "t/" ++ k) }

// row → request set:
//   { (s3:GetObject, arn:aws:s3:::photos/k, _)      | k starts with "uploads/" }
// ∪ { (s3:PutObject, arn:aws:s3:::thumbs/t/k, _)    | k starts with "uploads/" }
// request set → least IAM policy covering it:
//   Allow s3:GetObject arn:aws:s3:::photos/uploads/*
//   Allow s3:PutObject arn:aws:s3:::thumbs/t/uploads/*
```

## 2. Mapping effects to tuples

### 2.1 Operations as actions

The plainest option is one effect operation per API operation, indexed by the resource it touches: `S3.GetObject(b)` where `b : Bucket` **(analysis)**. The operation contributes the action; the index contributes the resource; refinements on arguments contribute resource suffixes or condition-key constraints **(analysis)**.

| Option | Granularity | Row size | Notes |
| --- | --- | --- | --- |
| One operation per API operation (`S3.GetObject`) | Exact | Large | Matches SDK structure; the Service Authorization Reference maps operations to actions ([aws-iam §6](aws-iam.md#6-the-service-authorization-reference-as-data)) **(analysis)** |
| One capability per resource-and-access-level (`Bucket.Read`) | Coarse | Small | Like Cedar's Read/Write split in Alchemy's Cloudflare bindings; the action set is a table per level **(analysis)** |
| One capability per IAM action | Exact on the target | Large | Ties the program to AWS's naming; harder to port to GCP roles or Azure data actions **(analysis)** |

An operation does not map to one action. The Service Authorization Reference lists six authorized actions for S3 `GetObject`, some needed only for certain arguments (`GetObjectVersion` when a version id is passed) ([aws-iam §6](aws-iam.md#6-the-service-authorization-reference-as-data)). So the operation → action map is a function of the operation and its argument shape, which a dependent type can express and a plain row cannot **(analysis)**.

**(sketch)** An argument-dependent action set:

```
actions(S3.GetObject, req) =
  { s3:GetObject }
  ∪ (if req.versionId ≠ none then { s3:GetObjectVersion } else ∅)
  ∪ (if req.checksumMode = ENABLED then { … } else ∅)
```

### 2.2 Where the action sets come from

| Source | Trust | Freshness | Seen in |
| --- | --- | --- | --- |
| Hand-written table per resource | Trusted, unchecked | Manual | Wing `onLift` ([Wing phases §6.5](../wing/phases.md#65-onlift-from-operations-to-iam-and-environment)); Alchemy binding action literals ([TypeScript + effect](../typescript-effect/effects.md#a-bindingservice)) |
| Service Authorization Reference JSON | AWS-published; incomplete for some services; no FAS | Updated within 24 h of changes (per the page) | IAM Policy Autopilot ([aws-iam §7](aws-iam.md#7-deriving-least-privilege-from-code-prior-work)) |
| SDK service models (Smithy) | Authoritative for operations and shapes, not for IAM | Generated | Alchemy's distilled SDKs are generated from Smithy models (AGENTS.md "Typed Error Doctrine") |
| Observed CloudTrail activity | Ground truth for what happened | Lagging | Access Analyzer policy generation ([aws-iam §5](aws-iam.md#5-iam-access-analyzer)) |
| Forward Access Session maps | Expert-written in Autopilot, "not exhaustive" | Manual | Autopilot |

An option is to generate the effect operations themselves from the SDK models and attach the action map from the Service Authorization Reference at generation time, so the typed SDK and the policy facts come from one build step **(analysis)**. The cost is that both sources have gaps (unmapped services, FAS), so the generator needs an explicit "assumed" marker for hand-filled entries, the way Lean records each untrusted decision as a named axiom ([lean4/verification](../lean4/verification.md#axioms-are-tracked)) **(analysis)**.

### 2.3 Rows, capabilities and abstraction

The difference between Wing and Alchemy on [Wing phases §11.4](../wing/phases.md#114-where-each-model-puts-the-hard-part) is where the requirement lives: Wing infers operations from call-site syntax and loses them through variables, parameters and interfaces; Alchemy grants at bind time, so abstraction is free, but the grant is not connected to calls. Carrying the operation in the client's type (an effect row or a capability type) keeps it through abstraction because the type travels with the value **(analysis)**.

**(sketch)** Two encodings:

```
-- effect row: the closure's type says what it may call
handler : Event ->{S3.GetObject(Photos), S3.PutObject(Thumbs)} Unit

-- capability value: the client is a value whose type names its rights
handler : (photos : Client<Photos, {GetObject}>, thumbs : Client<Thumbs, {PutObject}>) -> Event -> Unit
```

| | Effect row | Capability type |
| --- | --- | --- |
| Policy source | The row of the deployed closure | The capability types captured by the closure |
| Unused grant | Excluded if the row is inferred from the body **(analysis)** | Included if the capability is captured but not used, unless usage is tracked **(analysis)** |
| Polymorphism | Row variables (`e`) needed for higher-order code **(analysis)** | Ordinary type parameters **(analysis)** |
| Matches | Unison abilities, Koka, Ship rows | Alchemy clients, Blood `needs` on services **(analysis)** |

## 3. Resource identity known only at deploy time

A bucket's name and ARN exist only after deployment (Alchemy `Output<T>`, Wing tokens). Cedar entity identifiers are plain strings fixed when the policy is written, and Cedar's docs warn that reusing identifiers leaks access ([type-system](type-system.md#2-entities-and-the-hierarchy)). In IAM, resources are ARN patterns with `*` ([aws-iam §2](aws-iam.md#2-the-policy-language)).

| Option | What the type mentions | When the ARN is known | Cost |
| --- | --- | --- | --- |
| Resource as a phantom type index (`Client<Photos, …>`) | Logical id | Deploy | Policy is a template until deploy; like a Cedar template with slots filled at link time **(analysis)** |
| Resource as a deploy-stage value in a dependent type | The `Output` itself | Deploy, as a stage-2 value | Needs the three-stage design ([design.md §8.1](../../design.md#81-three-stages)) **(analysis)** |
| Wildcards | Nothing | Never | Autopilot's choice ("replaced with wildcards (*)") ([aws-iam §7](aws-iam.md#7-deriving-least-privilege-from-code-prior-work)); not least privilege **(analysis)** |

Cedar templates are a close match to the first option: the policy shape is fixed and checked before the slot values exist, and template validation enumerates slot types so a link cannot make an otherwise valid policy ill-typed ([type-system](type-system.md#9-templates-and-links)) **(analysis)**. An option is to compile each closure's row to a policy template at compile time and link it with resource ARNs at deploy time, so analysis of the template happens once and linking is a substitution **(analysis)**.

## 4. Conditions

IAM conditions constrain context keys (`aws:SourceIp`, `kms:ViaService`, `s3:prefix`), and some are needed rather than optional (Autopilot attaches `kms:ViaService` to the KMS grant S3 needs) ([aws-iam §7](aws-iam.md#7-deriving-least-privilege-from-code-prior-work)).

| Condition kind | Where it could come from in a program | Example |
| --- | --- | --- |
| Argument refinements | Refinement types on operation arguments | `k where startsWith(k, "uploads/")` → `s3:prefix`/resource suffix **(analysis)** |
| Calling path | Which service the effect is performed through | `kms:ViaService` for FAS **(analysis)** |
| Environment | Deploy-time configuration (VPC, org id) | `aws:SourceVpc`, `aws:PrincipalOrgID` **(analysis)** |
| Time, MFA, tags | Usually policy, not code | Out of scope for inference **(analysis)** |

Refinements are the natural input because they are exactly what both Cedar's analysis and Zelkova's encoding consume: string-prefix constraints, integer ranges and IP masks are decidable theories in both ([verification](verification.md#7-what-the-language-gave-up-for-decidability), [aws-iam §4](aws-iam.md#4-zelkova-smt-reasoning-over-iam)) **(analysis)**. A refinement language richer than those theories (arbitrary predicates) would have to be widened to the nearest pattern the target can express, and the widening reported, as design.md §11.2 already proposes **(analysis)**.

## 5. Least privilege as two-sided containment

Let `Need(P)` be the set of requests program `P` can make in some run, `Grant` the set the deployed policy allows, and `Expressible` the sets the target pattern language can write **(analysis)**.

```
Need(P)  ⊆  Grant                         -- sufficiency: the program never gets AccessDenied
Grant    ⊆  ⌈Need(P)⌉_Expressible          -- least: no more than the smallest expressible cover
```

| Side | What proves it | Difficulty |
| --- | --- | --- |
| `Need(P) ⊆ Grant` (lower bound on the grant) | Every reachable effect operation's requests are covered | Requires all calls to be effect operations (no ambient I/O, no SDK escape), and an operation → action map that is complete including FAS **(analysis)** |
| `Grant ⊆ ⌈Need(P)⌉` (upper bound) | The policy was computed from the row by a least-cover function | Easy by construction if the generator is trusted or verified **(analysis)** |

The upper bound is the easy half: if the policy is generated as the least expressible cover of the type-level request set, and the generator is verified or its output checked against the row by an SMT query, the policy cannot exceed the row **(analysis)**. The lower bound is hard for three reasons **(analysis)**:

1. The type gives an over-approximation of what the program can do, not the exact set; `Need(P)` as defined is undecidable in general, so a type system proves `Need(P) ⊆ Row(P)` and the guarantee becomes "the grant covers the row" **(analysis)**.
2. The row is only as complete as the operation → action table; an action AWS requires but the table omits (Access Analyzer misses `iam:PassRole`, Autopilot's FAS maps are "not exhaustive") breaks sufficiency without any type error **(analysis)**.
3. AWS evaluation involves other policies (SCPs, RCPs, resource policies, boundaries) outside the program; sufficiency of the identity policy does not imply the request is allowed ([aws-iam §3](aws-iam.md#3-policy-kinds-and-evaluation-logic)) **(analysis)**.

So the guarantee a language could state precisely is: "the derived policy is the least policy, in the target's pattern language, covering every request the types permit, assuming the operation → action table" **(analysis)**. That matches design.md §11.2's wording and names its assumption **(analysis)**.

## 6. Options for checking containment

| Option | Query | Engine | Trust | Seen in |
| --- | --- | --- | --- | --- |
| A. Least cover by construction | none | Generator | Generator | Autopilot (unverified) **(analysis)** |
| B. Generated IAM vs a bound, with Zelkova semantics | `CheckNoNewAccess(new, old)`, `CheckAccessNotGranted(policy, forbidden)` | AWS Access Analyzer | AWS; `FAIL` may be spurious | [aws-iam §5](aws-iam.md#5-iam-access-analyzer) |
| C. Compile row and policy into a Cedar-like fragment; ask `implies?` both ways | `implies?(Row, Policy)` and `implies?(Policy, Cover(Row))` | cvc5 via a proved-complete encoding | Solver + encoding proof | Cedar SymCC ([verification](verification.md#6-cedar-analysis-the-symbolic-compiler)) **(analysis)** |
| D. Decide "policy covers row" by evaluation in the kernel with one soundness lemma | Reflection | Kernel | Kernel | Floated in [perspectives/verification §3.7](../../perspectives/verification.md#37-proof-by-reflection) |
| E. Diff gate: reject deploys where the new policy is not ⊆ old unless approved | `implies?(new, old)` | Any of B–D | As above | Ship topic gates; design.md §13.3 **(analysis)** |

**(sketch)** Option C as queries:

```
-- sufficiency: every request the row permits is allowed by the generated policy
implies?(RowAsPolicy(handler), Generated(handler))      -- expect none (no counterexample)
-- leastness w.r.t. a reference cover
implies?(Generated(handler), Cover(RowAsPolicy(handler)))  -- expect none
-- deploy gate
implies?(Generated_v2(handler), Generated_v1(handler))  -- counterexample = the new access
```

Option C needs the row to be expressible as a policy in the analysable fragment, which holds if refinements stay within prefix/equality/range/mask constraints **(analysis)**. Cedar's own experience gives the constraints such a fragment must satisfy: no quantifiers over sets (RFC 21 was rejected for this), finite footprints so hierarchy axioms can be grounded, bit-vector integers, and regular-membership-only strings ([verification](verification.md#7-what-the-language-gave-up-for-decidability)) **(analysis)**. IAM itself is outside that fragment in one respect: `?` and multiple `*` wildcards push Zelkova to automata and a PSPACE-complete problem with "unknown" answers ([aws-iam §4](aws-iam.md#4-zelkova-smt-reasoning-over-iam)) **(analysis)**. A generator can stay inside a decidable subset by emitting only literal ARNs and single trailing `*` patterns, which makes checks of its own output fast even though IAM in general is not **(analysis)**.

## 7. What Cedar's design choices buy for analysis

| Choice | What it buys | Transferable to a policy fragment of a general language? |
| --- | --- | --- |
| No loops, total, bounded evaluation | Finite footprint; ground constraints; termination | Yes, if the policy fragment is first-order and non-recursive **(analysis)** |
| Default deny | A policy set is a union of permits minus forbids; empty set means nothing | Yes; IAM shares it **(analysis)** |
| Forbid overrides permit, order independence | Monotone composition; `implies?` is meaningful per policy | Yes; matches IAM explicit deny **(analysis)** |
| Schema-typed entities, typecheck per environment | One small SMT problem per (principal type, action, resource type) | Yes; per (role, operation, resource type) **(analysis)** |
| Validator guarantees compilation (`compile_well_typed`) | No "unknown" from the analysis | Yes, if the type system is designed with the encoding **(analysis)** |
| Skip-on-error | Robustness for hand-written policies | Less relevant for generated, validated policies; deny-on-error becomes viable **(analysis)** |
| Strings with `*` only | Regular membership, no word equations | Yes for ARN patterns; IAM's `?` is the exception **(analysis)** |

## 8. How existing systems approximate this

| System | Requirement source | Granularity | Survives abstraction | Least privilege? | Checked? |
| --- | --- | --- | --- | --- | --- |
| Wing ([phases](../wing/phases.md#63-lift-qualification)) | Inferred from call-site method names | Closure × object × method | No (variables, parameters, interfaces lose it) | Per method, with hand tables | Simulator enforcement; no proof |
| Alchemy bindings ([TS + effect](../typescript-effect/effects.md#a-bindingservice)) | Declared by yielding a `Binding.Service` | Object × binding (several actions) | Yes | No: bound-but-unused grants remain; actions author-typed | IAM at run time only |
| Blood package caps ([effects](../blood/effects.md#capabilities-in-the-package-manifest-real)) | Manifest `caps: [.Fs, .Net, …]` per dependency plus function `needs` | Package × machine service | Yes (types) | Coarse (no resource identity) | Compiler |
| Unison Cloud ([effects](../unison/effects.md#the-deployments-ability-row-is-the-capability-set)) | The deployed function's ability row | One fixed row per deploy | Yes | No: the row is fixed by `Cloud.deploy`'s type, not inferred per resource | Type checker |
| IAM Policy Autopilot ([aws-iam §7](aws-iam.md#7-deriving-least-privilege-from-code-prior-work)) | Static SDK-call analysis + Service Authorization Reference | Action; resources `*` | n/a (whole program) | Over-approximates actions, wildcards resources | Tested on apps |
| Access Analyzer generation ([aws-iam §5](aws-iam.md#5-iam-access-analyzer)) | CloudTrail | Action (some services) | n/a | Under-approximates | None |

**(real)** Unison's deploy row, for comparison:

```unison
Cloud.deploy : Environment -> (a ->{Config, Exception, Http, Blobs, Services,
                                    Storage, Remote, Random, Log, Scratch} b)
            ->{Exception, Cloud} ServiceHash a b
```

**(real)** Blood's per-dependency grant:

```blood
deps: [Dep { name: "thorn", allow_ffi: true, caps: [.Fs, .Env, .Stdio, .Clock, .Time, .Random, .Net, .Process, .Tty, .Zone, .Sleep] }]
```

Read together, the table shows each system holding one or two of the three properties (inferred, survives abstraction, resource-scoped) but none holding all three with a check **(analysis)**. Rows indexed by resources, inferred by the type checker, compiled to a template, linked at deploy and checked with a decidable containment query would hold all three, at the price of row polymorphism, a dependent resource index and a trusted or verified operation → action table **(analysis)**.

## 9. Open problems

| Problem | Why it is hard **(analysis)** |
| --- | --- |
| Completeness of operation → action maps | AWS's own data omits some services and FAS; a missing entry is an unsound "least" policy **(analysis)** |
| Resource-based policies and cross-account trust | The program's row describes the caller; the callee's resource policy must also allow; generating both sides means the type of a resource carries who may call it **(analysis)** |
| Multiple targets (AWS, GCP roles, Azure data actions, Cloudflare token groups) | The unit of grant differs: action, role, data action, permission group; a least cover in one is not in another **(analysis)** |
| Dynamic resource choice | `Client<Photos>` vs "a bucket chosen at run time"; the latter needs a set-valued index or a wildcard **(analysis)** |
| Proving the generator | Either verify the least-cover function against a model of IAM matching (Zelkova's semantics, not published as a model) or check outputs with an SMT query each deploy **(analysis)** |

## Sources

- Sibling pages: [aws-iam](aws-iam.md), [verification](verification.md), [type-system](type-system.md)
- Other folders: [Wing phases](../wing/phases.md) (§6.3, §6.5, §11.4), [TypeScript + effect effects §16](../typescript-effect/effects.md#a-bindingservice), [Blood effects](../blood/effects.md#capabilities-in-the-package-manifest-real), [Unison effects](../unison/effects.md#the-deployments-ability-row-is-the-capability-set), [Lean 4 verification](../lean4/verification.md#axioms-are-tracked)
- [perspectives/effects.md §2.16](../../perspectives/effects.md#216-phases-and-inferred-permissions-wing), [perspectives/verification.md §3.14](../../perspectives/verification.md#314-permissions-checked-statically-vs-enforced-at-run-time)
- [design.md §11.2](../../design.md#112-iam-from-effect-rows), [open question 16](../../design.md#open-question-16-iam-model)
- Alchemy `AGENTS.md` (Binding.Service, Typed Error Doctrine) in this repository
