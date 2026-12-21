# Cedar: assessment

The research assessment: status, what to take and leave, open questions, sources. For the code-first tour see [overview](overview.md); for the syntax see [syntax](syntax.md).

| | |
| --- | --- |
| What | A small, total, effect-free language for authorization policies: `permit`/`forbid` rules over (principal, action, resource, context) requests, an optional schema and validator, and a symbolic compiler to SMT |
| Version read | Cedar language 4.7, `cedar-policy` crate 4.16.0 (released 2026-12-16); `cedar` repo at `37a8eb4`, `cedar-spec` at `b182068` (2026-12-09), `cedar-docs` at `e9c3f7b`, `rfcs` at `7fe9dd4`; read 2026-12-20 |
| Who | Amazon Web Services (Automated Reasoning group in AWS Identity); open source under Apache-2.0 since 2023-05-10; a CNCF Sandbox project since 2025-10-08 (secondary sources, see [Sources](#sources)) |
| Hosted form | Amazon Verified Permissions (AVP), a managed policy store and authorization API ([runtime](runtime.md#6-amazon-verified-permissions-the-hosted-form)) |
| Related | [design](../../design.md), [concepts](../../concepts.md), [Wing phases](../wing/phases.md), [Alchemy bindings](../typescript-effect/effects.md#a-bindingservice) |

Cedar is not a general-purpose language. It is in this set because one of the goals is "IAM policies expressed in the type system, inferred from code, with least privilege guaranteed" ([design.md §1.6](../../design.md#16-additional-requirements-from-the-design-discussion), [§11.2](../../design.md#112-iam-from-effect-rows)), and Cedar is the most carefully engineered recent policy language. Its design was cut to fit three things at once: fast evaluation, a sound type checker, and an SMT encoding that is decidable, sound and complete. The language is specified as an executable Lean model with machine-checked proofs, and the production Rust implementation is differentially tested against that model. The weight of these pages is on [verification](verification.md), [type-system](type-system.md), and two extra pages: [aws-iam](aws-iam.md), the system Alchemy actually targets, and [policies-as-types](policies-as-types.md), options for carrying authorization in a programming language's types.

Snippets are labelled **(real)** (copied or lightly abridged from a cited source) or **(sketch)** (written here, not run).

---

## One representative program

A schema declares entity types, their attributes and parents, and which principal/resource types each action applies to. Policies are checked against it.

**(real)** `cedar-examples/tinytodo/tinytodo.cedarschema` (abridged):

```cedarschema
entity Application enum ["TinyTodo"];
entity User in [Team, Application] = {
  "joblevel": Long,
  "location": String,
};
entity Team in [Team, Application];
entity List in [Application] = {
  "editors": Team,
  "name": String,
  "owner": User,
  "readers": Team,
  "tasks": Tasks,
};
action DeleteList, GetList, UpdateList appliesTo {
  principal: [User],
  resource: [List]
};
```

**(real)** `cedar-examples/tinytodo/policies.cedar` (abridged):

```cedar
// Policy 1: A User can perform any action on a List they own
permit (
  principal,
  action,
  resource is List
)
when { resource.owner == principal };

// Policy 2: A User can see a List if they are either a reader or editor
permit (
    principal,
    action == Action::"GetList",
    resource
)
when { principal in resource.readers || principal in resource.editors };
```

An application builds a request (principal, action, resource, context) plus the entity data the policies may read, and asks `isAuthorized`. The answer is `Allow` or `Deny` with the determining and erroring policy ids ([type-system](type-system.md#5-the-authorization-semantics-in-14-lines-of-lean)).

## Current status (2026-12-20)

| Item | State | Source |
| --- | --- | --- |
| Language version | 4.7 (variadic `isInRange`, 2026-12-17); 4.6 added `external` entity types and schema linking (2026-10-17) | `cedar-docs` doc-history |
| Rust SDK | `cedar-policy` 4.16.0, 2026-12-16 | `cedar-policy/CHANGELOG.md` |
| Formal model | Lean 4 model of evaluator, authorizer, validator, level validation, type-aware partial evaluation (TPE), batched evaluation, symbolic compiler (SymCC), schema linking | `cedar-spec/cedar-lean` |
| Symbolic analysis | Open-sourced 2025-06-16 as "Cedar Analysis": symbolic compiler with Lean soundness and completeness proofs, `cedar-lean-cli analyze`, and a Rust port `cedar-policy-symcc` (needs cvc5 1.3.1) | AWS Open Source Blog; `cedar-policy-symcc/README.md` |
| Experimental features | `tpe` (type-aware partial evaluation, batched evaluation, `query_actions`), `partial-eval` (older untyped), `permissive-validate`, `partial-validate`, protobufs | changelog |
| Implementations | Rust (reference), Go (`cedar-go`, a native reimplementation), Java (bindings), JS/TS via Wasm (`@cedar-policy/cedar-wasm`) | [runtime](runtime.md#5-bindings-and-other-implementations) |
| Hosted | Amazon Verified Permissions; Cedar 2 policy stores lost authorization calls in April 2026 | AVP Cedar 4 FAQ |

## Core ideas

### 1. Decide what the language may not do, then prove it

No loops, no recursion, no user functions, no I/O, no mutation, no null, bounded integer arithmetic that errors on overflow, string matching only by `*` patterns. Every evaluation terminates. These omissions are what make the SMT encoding decidable. An RFC for `any?`/`all?` quantifiers over sets was accepted and then rejected because it broke analyzability. → [verification](verification.md#7-what-the-language-gave-up-for-decidability)

```cedar
// (real) rejected RFC 21, archive/rfc/0021-any-and-all-operators.md
context.portNumbers.all? >= 8000
```

### 2. Default deny, forbid overrides permit, order does not matter, errors skip

Four authorization properties, each a Lean theorem. → [verification](verification.md#2-authorization-theorems)

```lean
-- (real) cedar-spec/cedar-lean/Cedar/Thm/Authorization.lean
theorem forbid_trumps_permit (request : Request) (entities : Entities) (policies : Policies) :
  (IsExplicitlyForbidden request entities policies) →
  (isAuthorized request entities policies).decision = .deny
```

### 3. A validator with singleton booleans and capabilities

The type checker gives `true`-sure expressions type `True`, `false`-sure ones `False`, and tracks which optional attributes a `has` test has proved present (a form of occurrence typing). Its soundness theorem says a validated policy, on schema-conforming data, can only fail with three named errors. → [type-system](type-system.md#7-the-validators-type-system)

### 4. A symbolic compiler that is sound and complete

Every well-typed policy set compiles to an SMT term over bit-vectors, strings with regular-expression membership, finite sets, algebraic datatypes and uninterpreted functions, plus finitely many ground constraints for the entity hierarchy. Equivalence, subsumption, always-allows/denies and never-errors are decided with counterexamples. → [verification](verification.md#6-cedar-analysis-the-symbolic-compiler)

### 5. Verification-guided development

An executable Lean model is the specification; proofs are about the model; the Rust code is differentially tested against it on millions of random inputs nightly. → [verification](verification.md#1-verification-guided-development)

### 6. Policies are data with a scope you can index

The `(principal, action, resource)` scope is restricted to `==`, `in`, `is` on entity literals or template slots, so a store can index policies and evaluate only the slice relevant to a request; slicing is proved sound. → [runtime](runtime.md#3-slicing-indexing-and-level-validation)

## Options to take

Each is an option for the new language, with its cost. Details on each page.

| Option | Gain | Cost |
| --- | --- | --- |
| A decidable policy sublanguage with a proved sound and complete SMT encoding ([verification](verification.md#6-cedar-analysis-the-symbolic-compiler)) | "Granted ⊆ allowed" and "new policy grants nothing new" become push-button checks with counterexamples | Expressiveness: no quantifiers, no user functions, no string operations beyond `like` |
| An executable model in a prover plus differential random testing ([verification](verification.md#5-differential-random-testing-and-property-based-testing)) | Proofs about a readable spec; a fast production implementation in another language | The production code is tested, not proved; generators must be engineered |
| Boolean singleton types and capability tracking ([type-system](type-system.md#capabilities-occurrence-typing-for-optional-attributes)) | Precise checking of guarded optional access without a full refinement system | Small, special-purpose; no user-defined refinements |
| Typecheck once per request environment ([type-system](type-system.md#one-check-per-request-environment)) | Precise types for each (principal, action, resource) combination; fewer false alarms | Cost is the number of environments; unions appear only by enumeration |
| Errors skip a policy rather than deny all ([effects](effects.md#2-errors-and-the-skip-on-error-rule)) | One broken policy cannot take a system down | A broken `forbid` silently stops forbidding; validation becomes essential |
| Typed partial evaluation to residual policies ([type-system](type-system.md#11-partial-evaluation-and-residual-policies)) | Permission queries ("which resources can Alice see?") and data filtering | Unknowns limited to whole request components and entity parts |
| A schema format and a JSON AST for policies ([type-system](type-system.md#12-the-json-policy-format)) | Tools can generate and inspect policies without string concatenation | Two syntaxes to keep in sync |

## Options to leave

| Cedar choice | Why it may not fit a general language | Where |
| --- | --- | --- |
| Optional validation (policies may run unvalidated) | A language whose types carry guarantees would make the check mandatory | [type-system](type-system.md#optional-validation) |
| Strings as entity identifiers with no structure | AWS ARNs and Alchemy resource identities have structure and are often known only at deploy time | [policies-as-types](policies-as-types.md#3-resource-identity-known-only-at-deploy-time) |
| No user-defined functions or abstractions | A typed host language provides these; Cedar's lack is deliberate for analysis | [metaprogramming](metaprogramming.md) |
| Runtime engine inside the application | AWS IAM is enforced by AWS, not by a library; Cedar is the application-side half | [aws-iam](aws-iam.md#1-cedar-versus-iam-at-a-glance) |

## Questions it raises

1. **Is the policy that code needs expressible as a Cedar-like decidable fragment?** If effect rows are compiled into such a fragment, "granted ⊆ needed-upper-bound" is decidable with counterexamples. [policies-as-types](policies-as-types.md#6-options-for-checking-containment)
2. **Which target pattern language?** AWS IAM's own language has `*`/`?` wildcards, condition operators and five policy kinds; Zelkova already decides containment for it. [aws-iam](aws-iam.md#4-zelkova-smt-reasoning-over-iam)
3. **Where does the action set come from?** IAM Policy Autopilot (2025) maps SDK calls to IAM actions through the machine-readable Service Authorization Reference; the same data could type effect operations. [aws-iam](aws-iam.md#7-deriving-least-privilege-from-code-prior-work)
4. **What is the lower bound of least privilege, and can it be proved?** Cedar proves upper-bound properties easily; "the code needs at least this" is a statement about the program's reachable calls, not about the policy. [policies-as-types](policies-as-types.md#5-least-privilege-as-two-sided-containment)
5. **Skip-on-error or deny-on-error for generated policies?** Generated policies can be validated by construction, which changes the trade-off Cedar made for hand-written ones. [effects](effects.md#2-errors-and-the-skip-on-error-rule)

## Pages

- [assessment.md](assessment.md): this page; [overview.md](overview.md): the code-first tour; [syntax.md](syntax.md): the syntax reference
- [type-system.md](type-system.md): data model, entities and hierarchy, extension types, schemas, the validator (singleton booleans, capabilities, strict vs permissive, environments), soundness theorem, templates, entity tags, partial evaluation, JSON format
- [verification.md](verification.md): verification-guided development, Lean model, proved properties, DRT and PBT, Cedar Analysis (SMT encoding, decidability, soundness/completeness), performance
- [aws-iam.md](aws-iam.md) (extra): the AWS IAM policy language, evaluation logic, Zelkova, Access Analyzer (policy generation, custom checks), the Service Authorization Reference, IAM Policy Autopilot and prior work, GCP IAM, Azure RBAC, OPA/Rego, Zanzibar/SpiceDB/OpenFGA, XACML
- [policies-as-types.md](policies-as-types.md) (extra): options for carrying authorization in a type or effect system
- [effects.md](effects.md): totality, no effects, errors and skip-on-error, determinism
- [metaprogramming.md](metaprogramming.md): templates, schema-to-host-types, policy generation, scorecard
- [runtime.md](runtime.md): Rust evaluator, performance, slicing, bindings, AVP, partial evaluation for data filtering
- [tooling.md](tooling.md): CLI, formatter, language server, testing, policy stores, analysis CLI
- [memory.md](memory.md): the fixed memory outline, mostly "n/a"

## Sources

Repositories (shallow clones read 2026-12-20, not built or run):

- https://github.com/cedar-policy/cedar at `37a8eb4`: `README.md`, `cedar-policy/CHANGELOG.md` (4.x in full), `Cargo.toml` (lints), `cedar-policy-cli/src/command.rs`, `command/symcc.rs`, `tests/sample.rs` (error snapshots), `cedar-policy-symcc/README.md`, `cedar-wasm/README.md`, `cedar-policy/src/api.rs` (`ValidationMode`), `cedar-policy-core/src/ast/value.rs`, `ast/entity.rs`, `validator/diagnostics/validation_errors.rs`, `validator/typecheck/test/tags.rs`
- https://github.com/cedar-policy/cedar-spec at `b182068`: `README.md`, `cedar-lean/README.md`, `Cedar/Spec/{Expr,Evaluator,Authorizer,Response,Value,Policy}.lean`, `Cedar/Validation/{Types,Typechecker,Validator}.lean`, `Cedar/SymCC.lean`, `SymCC/{Term,TermType,Op,Env,Enforcer,Encoder,Compiler,ExtFun}.lean`, theorem statements of `Cedar/Thm/{Authorization,Typechecking,Validation,PolicySlice,SymbolicCompilation,Verification,TPE,BatchedEvaluator}.lean`, `cedar-drt/README.md`, `cedar-lean-cli/README.md`, `cedar-benchmarking/README.md`
- https://github.com/cedar-policy/cedar-docs at `e9c3f7b`: every page under `docs/collections/` (overview, policies, schema, auth, best practices, other)
- https://github.com/cedar-policy/rfcs at `7fe9dd4`: all texts under `text/` and `archive/rfc/`; full reads of 0005, 0019, 0032, 0034, 0055, 0057, 0062, 0082, 0095, archived 0021; summaries and status of the rest
- https://github.com/cedar-policy/cedar-examples: `tinytodo` policies and schema

Papers and posts:

- Cutler et al., *Cedar: A New Language for Expressive, Fast, Safe, and Analyzable Authorization* (OOPSLA 2024, extended version), read in full: https://arxiv.org/abs/2403.04651
- Disselkoen et al., *How We Built Cedar: A Verification-Guided Approach* (FSE Companion 2024), read in full: https://arxiv.org/abs/2407.01688
- Hicks, *How we built Cedar with automated reasoning and differential testing* (Amazon Science, 2023-05-10; Dafny era): https://www.amazon.science/blog/how-we-built-cedar-with-automated-reasoning-and-differential-testing
- Hietala and Torlak, *Lean Into Verified Software Development* (AWS Open Source Blog, 2024-04-08): https://aws.amazon.com/blogs/opensource/lean-into-verified-software-development/
- Erickson and Hadarean, *Introducing Cedar Analysis* (AWS Open Source Blog, 2025-06-16): https://aws.amazon.com/blogs/opensource/introducing-cedar-analysis-open-source-tools-for-verifying-authorization-policies/
- CNCF Sandbox: application https://github.com/cncf/sandbox/issues/371; acceptance date 2025-10-08 from secondary pages (https://gluu.org/topics/cedar-policy-languages, https://aws-news.com/article/2025-12-15-cedar-joins-cncf-as-a-sandbox-project); the CNCF project page itself was not read
- AVP Cedar 4 FAQ: https://docs.aws.amazon.com/verifiedpermissions/latest/userguide/cedar4-faq.html

IAM and other systems: see [aws-iam sources](aws-iam.md#sources).

Not read: the Cedar playground and website prose beyond the docs repo; cedar-java and cedar-go source; the "Lean Into" post's linked talks; the full proofs (only definitions and theorem statements). See each page's Sources for gaps.
