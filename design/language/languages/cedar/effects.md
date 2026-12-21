# Cedar: effects

Back to [overview](overview.md).

Cedar is total and effect-free: no I/O, no mutation, no clock, no randomness, no exceptions that can be caught, and every evaluation terminates. The only "effect" is failure. An expression evaluates to a value or to one of six typed errors; a policy whose evaluation errors is not satisfied, so it is **skipped** in the authorization decision, and its id is reported. This rule (skip-on-error) was chosen over deny-on-error for availability, and it is the one place where an error changes a decision. Evaluation is deterministic: the same request, entities and policies always give the same response, including which errors are reported. The application does all I/O: it fetches entities, builds the context, and supplies "now".

Snippets are **(real)** or **(sketch)**.

---

## 1. No effects, by construction

**(real)** `cedar-docs/.../_other/security.md`:

> Cedar policies of a bounded size are guaranteed to terminate, and are effect free.
> Cedar has no facilities for I/O, so Cedar policies are unable to perform activities like reading files or talking to the network.
> The evaluation of one Cedar policy can't effect the evaluation of another policy.

The datetime RFC shows the rule applied to a proposed feature: "`currentTime()` is stateful, i.e. not pure, and cannot be modeled in SMT. It's also not useful: `currentTime() == currentTime()` may return false" (RFC 80). The current time is passed in `context`.

The Lean evaluator is a pure function in `Except`, so purity and termination are checked by Lean's type and termination checkers.

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Evaluator.lean` (signature):

```lean
public def evaluate (x : Expr) (req : Request) (es : Entities) : Result Value
-- Result α := Except Error α
```

## 2. Errors and the skip-on-error rule

The six run-time errors are listed on [type-system](type-system.md#5-the-authorization-semantics-in-14-lines-of-lean). `&&`, `||` and `if` short-circuit, so a `has` guard prevents the error from a later access. Errors cannot be caught inside Cedar; there is no `try`.

**(real)** `cedar-docs/.../_auth/authorization.md`:

> **skip on error**: if a policy's evaluation returns `error`, the policy does not factor into the authorization response; it is skipped.

> An alternative authorization algorithm we considered would be to `Deny` a request when any policy evaluation exhibits an error. While this might sound good at first, deny-on-error raises concerns of *safety*. An application that was working fine with 100 policies might suddenly start denying *all* requests if the 101st policy has an error.

The cost is explicit in the data-type docs, repeated for every numeric type:

**(real)** `syntax-datatypes.md`:

> A policy that results in an error is ignored, meaning that a Permit policy might unexpectedly fail to allow access, or a Forbid policy might unexpectedly fail to block access.

**(sketch)** A `forbid` that stops forbidding when data is malformed:

```cedar
forbid (principal, action, resource)
when { resource.sensitivity > 3 };   // if `sensitivity` is missing or a String, this errors and is skipped
```

The mitigations are validation (rules out all but three errors, [type-system](type-system.md#what-validation-guarantees-the-soundness-theorem)), the `neverErrors?` analysis ([verification](verification.md#6-cedar-analysis-the-symbolic-compiler)), and reading `erroringPolicies` in the response, which an application may turn into a deny.

## 3. Determinism

Evaluation order inside an expression is left to right, so which error is raised is defined; across policies, order and duplicates do not matter (`order_and_dup_independent`, [verification](verification.md#2-authorization-theorems)). Determinism was a reason to reject a semantics for the proposed `any?`/`all?`.

**(real)** archived RFC 21:

> Violates Cedar's design as a deterministic language. Error non-determinism would be visible to `is_authorized` callers.

## 4. Concurrency, async, resources

None in the language. The Rust API is synchronous; batched evaluation (`is_authorized_batch` under `tpe`) loads entities on demand through an application-provided loader and is proved to agree with full evaluation (`batched_authorize_decision_eq_authorize`, [verification](verification.md#4-partial-evaluation-batched-evaluation-and-slicing)).

## 5. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| A policy sublanguage with no effect row at all (pure, total) | Analysis and caching are trivial | Every input must be prepared by the host |
| Skip-on-error for hand-written policies, deny-on-error (or reject at build) for generated ones | Availability where humans err; safety where a generator can validate | Two behaviours to explain |
| Time and identity only through an explicit context | Deterministic, analysable | The host must supply them correctly |

## Sources

- `cedar-docs/docs/collections/_other/security.md`, `_auth/authorization.md`, `_policies/syntax-datatypes.md`
- `cedar-spec/cedar-lean/Cedar/Spec/Evaluator.lean`, `Value.lean`; `Cedar/Thm/Authorization.lean`
- RFC 80 (datetime), archived RFC 21 (`any?`/`all?`)
- OOPSLA 2024 §2.4: https://arxiv.org/abs/2403.04651
- "Why ignore errors" design note linked from the docs (https://cedarland.blog/design/why-ignore-errors/content.html), not read
