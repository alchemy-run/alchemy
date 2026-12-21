# Cedar

> A small, total language for authorization policies: `permit` and `forbid` rules over a (principal, action, resource, context) request, checked against a schema. It is built around one idea: cut the language down until every policy can be type-checked, evaluated in microseconds, and translated exactly into a decidable logic, then prove all of that in Lean.

Made by Amazon Web Services (Automated Reasoning group) · open source 2023-05-10 (language 2.0) · current: language 4.7, `cedar-policy` crate 4.16.0 (2026-12-16) · runs as a Rust library, Wasm for JS/TS, Java bindings, a native Go port, and hosted as Amazon Verified Permissions · stable, CNCF Sandbox; the symbolic analyzer (`cedar symcc`) and type-aware partial evaluation ship only in the experimental build.

Labels: **(real)** = copied or lightly abridged from a cited source; **(sketch)** = written here from documented syntax, not run. In Cedar the "program" is a **policy set** plus a **schema** (the declared entity types and actions) and a **request**; the application supplies the entity data.

For the full grammar see [syntax](syntax.md); for the research assessment see [assessment](assessment.md).

---

## The pitch in one program

**(sketch)**, built from the TinyTodo example (`cedar-examples/tinytodo`):

```cedarschema
// schema.cedarschema: types for entities and actions
entity Team in [Team];                       // teams nest: Team in Team
entity User in [Team] { joblevel: Long, location?: String };
entity List { owner: User, readers: Team, editors: Team };
action GetList, UpdateList appliesTo { principal: User, resource: List };
```

```cedar
// policies.cedar: order does not matter; any forbid beats every permit
@id("owner")
permit (principal, action, resource is List)
when { resource.owner == principal };

@id("readers")
permit (principal, action == Action::"GetList", resource)
when { principal in resource.readers || principal in resource.editors };  // `in` is transitive

@id("interns-read-only")
forbid (principal in Team::"interns", action == Action::"UpdateList", resource);

@id("offsite")
forbid (principal, action, resource)
unless { principal has location && principal.location like "HQ-*" };   // guard, then read
```

```text
request:  principal = User::"ana", action = Action::"UpdateList", resource = List::"groceries"
entities: User::"ana" in Team::"interns", location "HQ-2"; List::"groceries".owner = User::"ana"
decision: Deny   determining: ["interns-read-only"]   (the "owner" permit matched, but a forbid wins)
```

Three things happened that would be hard to get from a general-purpose language. The validator checked each policy once per (principal type, action, resource type) the schema allows, and it would reject `principal.location` without the `has` guard because `location` is optional. Evaluation cannot loop, allocate, call out or fail except in a closed set of ways, so the decision takes microseconds. And because the language fits a decidable SMT encoding, a tool can answer "does this new policy set allow anything the old one denied?" for all possible requests and entity graphs, with a concrete counterexample, and that encoding is proved sound and complete in Lean ([verification](verification.md#6-cedar-analysis-the-symbolic-compiler)).

## What makes it different

### A policy is a scope plus conditions, and the scope is indexable

The scope `(principal, action, resource)` only allows `==`, `in` and `is` against entity literals or template slots. Everything else goes in `when`/`unless`.

**(real)** `cedar-docs`, `syntax-policy.md`:

```cedar
principal                                   //matches any principal entity of any type
principal == User::"alice"                  //matches only the one specified entity of type User
principal in Group::"alice_friends"         //matches any principal in the hierarchy of the specified Group
principal is User in Group::"alice_friends" //matches any principal of type User in that Group
action in [Action::"listAlbums", Action::"listPhotos", Action::"view"]
resource is Photo in Album::"alice_vacation"
```

A policy store can index on the scope and evaluate only the slice that can match a request; slicing is proved not to change the decision ([runtime](runtime.md#3-slicing-indexing-and-level-validation)).

### Default deny, forbid overrides permit, order never matters

**Default deny** means nothing is allowed unless some `permit` matches; **forbid overrides** means one matching `forbid` beats every `permit`. Each is a Lean theorem.

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Authorizer.lean` (abridged): the entire decision procedure.

```lean
public def isAuthorized (req : Request) (entities : Entities) (policies : Policies) : Response :=
  let forbids := satisfiedPolicies .forbid policies req entities
  let permits := satisfiedPolicies .permit policies req entities
  let erroringPolicies := errorPolicies policies req entities
  if forbids.isEmpty && !permits.isEmpty
  then { decision := .allow, determiningPolicies := permits, erroringPolicies }
  else { decision := .deny,  determiningPolicies := forbids, erroringPolicies }
```

Proved: `forbid_trumps_permit`, `default_deny`, `order_and_dup_independent`, and that adding a `forbid` never turns a Deny into an Allow ([verification](verification.md#2-authorization-theorems)).

### Entities form a hierarchy, and `in` follows it

An **entity** is a typed identifier (`User::"alice"`) with attributes, optional tags, and parent entities. Parents form a DAG; `in` is reflexive and transitive over it.

**(real)** `syntax-operators.md`:

```cedar
principal in User::"bob"             //true by reflexivity
principal in Group::"janefriends"    //true
principal in Group::"all"            //true by transitivity
Group::"all" in User::"bob"          //false -- in is not symmetric
1 in Group::"janefriends"            //error -- LHS not an entity
```

This is what role- and relationship-based access look like without a graph query language: the application sends the entities with their parents, and the engine precomputes the transitive closure.

### A schema and a validator with occurrence typing

The schema declares entity shapes and what each action applies to. The validator is a type checker with two unusual features: singleton types `True`/`False` for expressions known to evaluate one way, and **capabilities**, which record which optional attributes a `has` test has proved present (occurrence typing: a test narrows what later code may assume).

**(real)** `cedar-docs`, `human-readable-schema.md`:

```cedarschema
entity User in [Group] {
    personalGroup: Group,
    delegate?: User,
    blocked: Set<User>,
} tags String;
entity Group enum ["G1", "G2", "G3"];
action ViewDocument in [ReadActions] appliesTo {
    principal: [User, Public],
    resource: Document,
    context: { network: ipaddr, browser: String }
};
```

Reading an optional attribute without a guard is rejected. **(real)** error text, `cedar-policy-core/.../typecheck/test/tags.rs`:

```text
for policy `0`, unable to guarantee safety of access to optional attribute `opt` on entity type `F`
help: try testing for the attribute's presence with `e has opt && ..`
```

The soundness theorem says a validated policy, on schema-conforming data, evaluates to a boolean or fails with one of three named errors (missing entity, overflow, bad extension literal) ([type-system](type-system.md#what-validation-guarantees-the-soundness-theorem)).

### The language is cut to fit a decidable logic

No loops, recursion, `let`, user functions, I/O, mutation, null, division, string length or concatenation. Strings are compared with `==` and `like` (`*` wildcards only). Integers are 64-bit and error on overflow. Even a set quantifier was rejected.

**(real)** the rejected proposal, archived RFC 21:

```cedar
context.portNumbers.all? >= 8000
```

The RFC was accepted, then reversed: "even the revised version is not analyzable". Every feature request is judged by whether the Lean model, validator soundness and SMT decidability survive ([verification](verification.md#7-what-the-language-gave-up-for-decidability)).

### Whole-policy-set questions, answered with proofs or counterexamples

The symbolic compiler turns a validated policy set into an SMT formula (bit-vectors, strings with regular-expression membership, finite sets, datatypes, uninterpreted functions for the entity store) and asks cvc5. Queries: `implies`, `equivalent`, `disjoint`, `always-allows`, `always-denies`, `never-errors`.

**(sketch)** using the flags in `cedar-policy-cli/src/command/symcc.rs` (experimental CLI build, needs cvc5):

```sh
# "does the new policy set grant anything the old one didn't?" for User × view × Photo
cedar symcc --principal-type User --action 'Action::"view"' --resource-type Photo \
            --schema schema.cedarschema \
            implies --policies1 new.cedar --policies2 old.cedar
```

A failed check returns a concrete request plus entity store that the ordinary authorizer can replay. `compile_is_sound` and `compile_is_complete` are Lean theorems, so a counterexample is never spurious and "verified" is never vacuous; cvc5's answer itself is trusted ([verification](verification.md#soundness-and-completeness-theorems)).

### Templates: the only abstraction

A **template** is a policy with `?principal` and/or `?resource` slots in the scope; a **link** fills them and stays tied to the template.

**(real)** `cedar-examples/tinytodo/policies-templates.cedar`:

```cedar
// Policy 2: Users who are members of [?principal] are readers of [?resource]
@id("reader-template")
permit (
    principal in ?principal,
    action == Action::"GetList",
    resource == ?resource
);
```

Templates typecheck once, unlinked; editing a template changes every linked policy. This is how "share this list with that team" becomes data instead of code ([type-system](type-system.md#9-templates-and-links)).

### Errors skip a policy instead of failing the request

A policy whose evaluation errors (missing attribute, overflow, type error) is not satisfied and is reported in `erroringPolicies`. The rest of the set still decides.

**(sketch)**, from the docs' warning in `syntax-datatypes.md`:

```cedar
forbid (principal, action, resource)
when { resource.sensitivity > 3 };   // if `sensitivity` is missing, this errors and is skipped: it stops forbidding
```

This is the decision newcomers find surprising. The docs chose it so that "the 101st policy" with a bug cannot deny all traffic; the cost is that a broken `forbid` fails open, which is why validation and `never-errors` matter ([effects](effects.md#2-errors-and-the-skip-on-error-rule)).

## The value proposition

| You get | Because | You pay |
| --- | --- | --- |
| Authorization rules as reviewable data, separate from application code | Policies are a standalone language with a JSON AST and a formatter | The application must build entities and context for every request |
| Decisions in single-digit microseconds | Total, first-order, tree-walking evaluation over precomputed ancestor sets ([runtime](runtime.md#2-performance-evidence)) | No computation in policies; the host prepares every value |
| Type errors before deploy | Schema + validator with `has`-narrowing, proved sound | Validation is optional; unvalidated policies can fail open |
| "No new access" and "never errors" checks with counterexamples | Language designed for a sound and complete SMT encoding | No quantifiers, no string functions, no user abstractions; analysis is still experimental |
| Composable rule sets | Default deny, forbid overrides, order independence (all proved) | No priorities, no "first match", no explicit exceptions except via `unless` |
| A spec you can read | 13-constructor expression language, executable Lean model, Rust differentially tested against it | Two implementations; the Rust engine is tested, not proved |

## Where it falls short

- Validation is not mandatory, and the soundness theorem only holds if requests and entities are validated too ([type-system](type-system.md#optional-validation)).
- Skip-on-error means a malformed `forbid` silently stops forbidding ([effects](effects.md#2-errors-and-the-skip-on-error-rule)).
- Entity identifiers are bare strings; reused ids leak access and deploy-time identities (ARNs) have no structure ([policies-as-types](policies-as-types.md#3-resource-identity-known-only-at-deploy-time)).
- No abstraction beyond two-slot templates: no functions, no `let`, no shared conditions ([metaprogramming](metaprogramming.md#1-templates-the-only-abstraction)).
- The symbolic analyzer and typed partial evaluation are experimental features, the solver is trusted, and no performance data exists for large stores ([verification](verification.md#8-performance-of-the-analysis)).
- It is an application-side engine; it does not govern AWS APIs, which use IAM's own language ([aws-iam](aws-iam.md#1-cedar-versus-iam-at-a-glance)).

## Try reading this

A streaming service's rules: subscriptions, rentals, early access with time arithmetic, and a bedtime `forbid` for kid profiles.

**(real)** `cedar-examples/cedar-example-use-cases/streaming_service/policies.cedarschema` and `policies.cedar` (abridged):

```cedarschema
type Subscription = { tier: String };
type Profile = { isKid: Bool };
entity FreeMember;
entity Subscriber = { subscription: Subscription, profile: Profile };
entity Movie = { isFree: Bool, needsRentOrBuy: Bool, isOscarNominated: Bool };
entity Show = { isFree: Bool, releaseDate: datetime, isEarlyAccess: Bool };

action watch appliesTo {
  principal: [FreeMember, Subscriber],
  resource: [Movie, Show],
  context: { now: { datetime: datetime, localTimeOffset: duration } }
};
```

```cedar
// Subscriber Content Access (Movies)
@id("subscriber-content-access/movie")
permit (principal is Subscriber, action == Action::"watch", resource is Movie)
unless { resource.needsRentOrBuy };

// Free Content Access
@id("free-content-access")
permit (principal is FreeMember, action == Action::"watch", resource)
when { resource.isFree };

// Early Access (24h) to Shows for Premium Subscribers
@id("early-access-show")
permit (principal is Subscriber, action == Action::"watch", resource is Show)
when
{
  resource.isEarlyAccess &&
  principal.subscription.tier == "premium" &&
  context.now.datetime >= resource.releaseDate.offset(duration("-24h"))
};

// Forbid Bedtime Access to Kid Profile
@id("forbid-bedtime-watch-kid-profile")
forbid (principal is Subscriber, action == Action::"watch", resource)
when { principal.profile.isKid }
unless
{
  // `toTime()` returns the duration modulo one day (i.e., it ignores the "date"
  // component). Here, we use it to calculate the subscriber's local time and
  // compare the result against durations that represent 6:00AM and 9:00PM.
  duration("6h") <= context.now.datetime.offset(context.now.localTimeOffset).toTime() &&
  context.now.datetime.offset(context.now.localTimeOffset).toTime() <= duration("21h")
};
```

Notice the texture: "now" arrives in `context` because Cedar has no clock; `is` in the scope lets the validator know `resource` is a `Show` before `releaseDate` is read; the local-time expression is repeated because there is no `let`. A test is a JSON case run by `cedar run-tests`:

**(real)** shape from `cedar-policy-cli/sample-data/tiny_sandboxes/sample2/tests-combined.json` (abridged):

```json
[{ "request":  { "principal": "User::\"bob\"", "action": "Action::\"edit\"",
                 "resource": "Photo::\"BAA\"", "context": {} },
   "entities": [{ "uid": { "type": "Photo", "id": "BAA" },
                  "attrs": { "owner": { "__entity": { "type": "User", "id": "bob" } } },
                  "parents": [] }],
   "decision": "allow", "reason": ["policy0"], "num_errors": 0 }]
```

## The AWS IAM contrast

AWS's own policy language, which governs every AWS API call, is a JSON list of `Allow`/`Deny` statements over ARN patterns with `*`/`?` wildcards and a fixed menu of condition operators. Same default-deny, deny-wins core; no types, no hierarchy, more policy kinds.

**(real)** IAM User Guide, "Variables and tags":

```json
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": ["s3:ListBucket"],
      "Resource": ["arn:aws:s3:::amzn-s3-demo-bucket"],
      "Condition": {"StringLike": {"s3:prefix": ["${aws:PrincipalTag/team}/*"]}}
    },
    {
      "Effect": "Allow",
      "Action": ["s3:GetObject", "s3:PutObject"],
      "Resource": ["arn:aws:s3:::amzn-s3-demo-bucket/${aws:PrincipalTag/team}/*"]
    }
  ]
}
```

AWS analyzes IAM with Zelkova, which is sound but faces a PSPACE-complete problem and may answer "unknown"; Cedar was designed so its analyzer never has to ([aws-iam](aws-iam.md#4-zelkova-smt-reasoning-over-iam)). The grammar is in [syntax Part B](syntax.md#part-b-aws-iam-json-policy-grammar-contrast).

## Where to go next

| Page | Answers |
| --- | --- |
| [syntax](syntax.md) | Every construct of policies, both schema formats, entities JSON, templates, annotations, extension functions; the IAM JSON grammar |
| [assessment](assessment.md) | Status, versions, core ideas, what to take and leave, open questions, sources |
| [type-system](type-system.md) | Values, entities, schemas, the validator (singleton booleans, capabilities, environments), soundness, tags, partial evaluation, JSON AST |
| [verification](verification.md) | Verification-guided development, the Lean theorems, differential testing, the symbolic compiler and what was given up for decidability |
| [effects](effects.md) | Totality, no effects, skip-on-error, determinism |
| [runtime](runtime.md) | The Rust evaluator, performance numbers, slicing, bindings, Amazon Verified Permissions |
| [memory](memory.md) | Why there is no memory model, and what can still go wrong (input size, nesting depth) |
| [metaprogramming](metaprogramming.md) | Templates, annotations, policies as data, schema linking, partial evaluation as staging |
| [tooling](tooling.md) | The `cedar` CLI, the Lean-backed analyzer, formatter, language server, testing, RFC process |
| [aws-iam](aws-iam.md) (extra) | IAM's language and evaluation logic, Zelkova, Access Analyzer, the Service Authorization Reference, other policy systems |
| [policies-as-types](policies-as-types.md) (extra) | Options for carrying authorization in a programming language's types and effects |
