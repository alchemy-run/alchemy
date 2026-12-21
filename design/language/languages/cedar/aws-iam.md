# Cedar: AWS IAM and other authorization systems (extra page)

Back to [overview](overview.md).

Cedar decides authorization inside an application. The system Alchemy actually writes policies for is AWS Identity and Access Management (IAM), whose policy language is a JSON grammar of `Allow`/`Deny` statements over principals, actions, resources and conditions, evaluated by AWS across five or more kinds of policy. AWS also reasons about IAM policies automatically: **Zelkova** encodes them into SMT and answers "is policy A less-or-equally permissive than B?"; **IAM Access Analyzer** uses it for external-access findings and custom checks (`CheckNoNewAccess`, `CheckAccessNotGranted`, `CheckNoPublicAccess`), and separately generates policies from CloudTrail activity; the **Service Authorization Reference** is now machine-readable JSON mapping SDK operations to IAM actions, resource ARN formats and condition keys; and **IAM Policy Autopilot** (2025) generates baseline policies from application code by static analysis over that data. This page covers each, then Google Cloud IAM, Azure RBAC, and three other policy-language families (OPA/Rego, Zanzibar-style relationship systems, XACML), with one snippet each for the same rule.

Snippets are **(real)** (copied or abridged from the cited source) or **(sketch)**.

---

## 1. Cedar versus IAM at a glance

| | AWS IAM | Cedar |
| --- | --- | --- |
| Who evaluates | AWS, on every API call | The application, via a library or AVP |
| Syntax | JSON statements | `permit`/`forbid` text or JSON AST |
| Identities | ARN strings with `*`/`?` wildcards | Typed entity references with a hierarchy |
| Groups and roles | IAM groups, roles assumed via STS; no transitive hierarchy in the policy language | `in` over a DAG of entities |
| Conditions | Fixed operators (`StringLike`, `IpAddress`, `ArnEquals`, …) on condition keys | Expressions over attributes, context, tags |
| Combining | Allow if allowed somewhere and not explicitly denied, across policy kinds with intersection and union rules (§3) | Allow iff some permit and no forbid |
| Types | Condition key types in the Service Authorization Reference; no checker in the language | Schema and validator |
| Analysis | Zelkova: sound, PSPACE-complete, may return "unknown" | SymCC: sound, complete, decidable |

## 2. The policy language

An identity policy is a list of statements. Each has `Effect`, `Action` (or `NotAction`), `Resource` (or `NotResource`), optional `Condition`, and in resource policies `Principal` (or `NotPrincipal`).

**(real)** IAM Policy Autopilot paper (ASE 2026), Listing 1, a policy for uploading to a KMS-encrypted bucket:

```json
{ "Version": "2012-10-17", "Statement": [
  { "Effect": "Allow",
    "Action": ["s3-object-lambda:PutObject", "s3:PutObject", "s3:PutObjectAcl",
               "s3:PutObjectLegalHold", "s3:PutObjectRetention", "s3:PutObjectTagging"],
    "Resource": ["arn:aws:s3:*:*:accesspoint/*/object/*", "arn:aws:s3:::*/*"]
  },
  { "Effect": "Allow",
    "Action": ["kms:GenerateDataKey"],
    "Resource": "arn:aws:kms:*:*:key/*",
    "Condition": {"StringLike": {"kms:ViaService": "s3.*.amazonaws.com"}}
  }
]}
```

Zelkova's abstract syntax is a compact summary of the grammar.

**(real)** Backes et al., FMCAD 2018, Fig. 1:

```
Policy→ Statement∗
Statement→ (Effect, Principal, Action, Resource, Condition?)
Effect→ allow| deny
Principal→ principal : string∗
Action→ action : string∗
Resource→ resource : string∗
Condition→ condition : Operator∗
Operator→ (OpName, KeyName, Value∗)
OpName→ StringEquals| StringEqualsIfExists| StringLike| StringNotEquals| IpAddress| . . .
KeyName→ aws:sourceVpc| aws:sourceIp| s3:prefix| . . .
```

| Feature | Meaning |
| --- | --- |
| Wildcards | `*` any characters, `?` one character, in actions, resources, principals and `*Like` values |
| `NotAction`, `NotResource`, `NotPrincipal` | Complement of a set; with `Allow` easily grants more than intended |
| Condition operators | String, numeric, date, boolean, binary, IP address, ARN, `Null`; `…IfExists` variants; `ForAllValues:`/`ForAnyValue:` for multi-valued keys |
| Global condition keys | `aws:SourceIp`, `aws:PrincipalArn`, `aws:PrincipalOrgID`, `aws:ResourceTag/k`, `aws:CalledVia`, `aws:CurrentTime`, … |
| Service condition keys | `s3:prefix`, `kms:ViaService`, `iam:PassedToService`, … |
| Policy variables | `${aws:username}`, `${aws:PrincipalTag/team}`, `${aws:PrincipalAccount}` substituted into resources and condition values at evaluation |

A small example of a trap the analysis literature cites: `ForAllValues:` is vacuously true when the key is absent.

**(real)** FMCAD 2018 §V.B: "The semantics for the operator prefix ForAllValues states that if the condition aws:sourceArn exists, then its value is mytopic … When a request context does not have the condition key aws:sourceArn set, the above formula is true. Thus any principal can send a message to the SQS queue."

**(sketch)** A policy variable scoping S3 objects to the caller's own prefix:

```json
{ "Effect": "Allow", "Action": "s3:GetObject",
  "Resource": "arn:aws:s3:::home-bucket/${aws:username}/*" }
```

## 3. Policy kinds and evaluation logic

| Kind | Attached to | Grants or only limits |
| --- | --- | --- |
| Identity-based | User, group, role | Grants |
| Resource-based | Bucket, queue, key, role trust policy, … | Grants (to listed principals) |
| Permissions boundary | User or role | Limits (intersection with identity policies) |
| Service control policy (SCP) | Organization, OU, account | Limits principals in the account |
| Resource control policy (RCP) | Organization, OU, account | Limits resources in the account |
| Session policy | Passed when assuming a role or federating | Limits the session |
| ACLs, VPC endpoint policies | Some services | Service-specific |

**(real)** IAM User Guide, "How AWS enforcement code logic evaluates requests" (abridged):

> By default, all requests are implicitly denied with the exception of the AWS account root user, which has full access. Requests must be explicitly allowed by a policy or set of policies following the evaluation logic below to be allowed. An explicit deny overrides an explicit allow.

The documented order within one account: explicit deny anywhere → RCPs must allow → SCPs must allow → resource-based policies (which may allow on their own, depending on the principal type) → identity-based policies must allow → permissions boundary must allow → session policy must allow.

**(real)** IAM User Guide, "Policy evaluation logic":

> When an IAM entity (user or role) requests access to a resource within the same account, AWS evaluates all the permissions granted by the identity-based and resource-based policies. The resulting permissions are the union of the permissions of the two types. … An explicit deny in either of these policies overrides the allow.

> When AWS evaluates the identity-based policies and permissions boundary for a user, the resulting permissions are the intersection of the two categories.

Exceptions matter for any generator: "IAM role trust policies and KMS key policies are exceptions to this logic, because they must explicitly allow access for principals"; a resource policy naming a role *session* ARN is "not limited by an implicit deny in an identity-based policy, a permissions boundary, or session policy"; cross-account requests need both the identity policy in the caller's account and the resource policy in the owner's account to allow.

**(sketch)** The single-account decision as a formula, for comparison with Cedar's `isAuthorized`:

```
allow(r) =  ¬∃ deny statement matching r in any policy
          ∧ RCP(r) ∧ SCP(r)
          ∧ ( ResourcePolicy(r) grants the calling principal directly
            ∨ (Identity(r) ∨ ResourcePolicy(r)) ∧ Boundary(r) ∧ Session(r) )
```

The real rules are longer (the resource-policy branch depends on whether it names a user, role, role session or federated user), which is why AWS published a separate formal model ("Modeling the AWS Authorization Engine", FMCAD; not read beyond its abstract).

## 4. Zelkova: SMT reasoning over IAM

Zelkova encodes a policy as a formula over request variables (principal `p`, action `a`, resource `r`, condition keys) that is true exactly when the policy allows the request, and answers whether one policy is less-or-equally permissive than another by checking an implication.

**(real)** FMCAD 2018, equations (1)–(3):

```
[[Policy]] := ( ⋁_{S∈Allow} [[S]] ) ∧ ¬( ⋁_{S∈Deny} [[S]] )
[[S]]      := ( ⋁_{v∈P(S)} p = v ) ∧ ( ⋁_{v∈A(S)} a = v ) ∧ ( ⋁_{v∈R(S)} r = v ) ∧ ( ⋀_{O∈C(S)} [[O]] )
[[O]]      := ⋀_{⟨op,k,V⟩∈CO(O)} ( condExists_k ∧ ⋁_{v∈V} op(k, v) )
```

Wildcards become string constraints: up to two `*` are encoded with `prefixOf`/`suffixOf`/`contains` (plus disequalities to rule out overlaps, e.g. `"ab*bc"` excludes `"abc"`), and anything harder with regular expressions. IP ranges are bit-vector masks.

**(real)** FMCAD 2018, (4) and (7):

```
"cs2∗/Exam∗" ↦ "cs2" prefixOf Var ∧ Var contains "/Exam"
C0 : (IpAddress, aws:SourceIp, 11.22.33.0/24) ↦ ipV4Exists ∧ (0x0B162100 = (ipV4 & 0xFFFFFF00))
```

Properties are written as policies: an upper bound ("getObject only from vpc-111bbb222") is a policy that allows that and everything else; `input ⇒ bound` proves the property or yields a counterexample request. Built-in checks include "is this S3/SQS/SNS/Glacier/Elasticsearch/Lambda policy world-accessible?". Reported facts: the problem is PSPACE-complete because of `*` and `?`; "99% of policy questions can be answered in less than 160 milliseconds"; Zelkova runs Z3, CVC4 and an in-house automata extension (Z3Automata) in parallel and takes the first answer; it is invoked "from a few million to tens of millions" of times a day; when it "is unable to handle any construct in the policy or the solver times out, it returns unknown". Integrations named in 2018: the S3 console "Public / Not Public" label, AWS Config managed rules, Macie, Trusted Advisor, GuardDuty, internal auditing.

| | Zelkova | Cedar SymCC |
| --- | --- | --- |
| Encoding proved | "sound" (paper) | Sound and complete, Lean-checked |
| Undecidable or hard inputs | Possible; "unknown" | None for validated policies |
| Where the hardness comes from | Wildcard string matching; many condition operators | Avoided by design |

## 5. IAM Access Analyzer

Access Analyzer is the customer-facing product over Zelkova-style reasoning (the 2018 paper predates it; the link is stated in later AWS material but was not verified in a primary source here).

| Feature | What it does | Basis |
| --- | --- | --- |
| External access findings | Lists resources whose resource policies grant access outside a zone of trust (account or organization) | Policy analysis |
| Unused access findings | Reports unused roles, unused access keys/passwords, and unused permissions on roles and users | Activity (last accessed) |
| Policy validation | Lint-style findings (errors, warnings, suggestions) on policy grammar and best practice | Syntax and semantics checks |
| Custom policy checks | `CheckNoNewAccess`, `CheckAccessNotGranted`, `CheckNoPublicAccess` | Automated reasoning |
| Policy generation | Builds a policy from CloudTrail activity | Logs |

### Custom policy checks

**(real)** Access Analyzer API reference, `CheckAccessNotGranted`:

```
POST /policy/check-access-not-granted HTTP/1.1
Content-type: application/json

{
   "access": [
      {
         "actions": [ "string" ],
         "resources": [ "string" ]
      }
   ],
   "policyDocument": "string",
   "policyType": "string"
}
```

The `access` array holds at most one item; `policyType` is `IDENTITY_POLICY | RESOURCE_POLICY`; the result is `PASS` ("the specified policy doesn't allow any of the specified permissions") or `FAIL` ("the specified policy might allow some or all"). `FAIL` is phrased as "might": the check is sound for `PASS` and may report false failures. `CheckNoNewAccess` compares an updated policy to an existing one ("check whether the updated policy grants new access compared to the existing version"), the same question as Cedar's `implies?`. Each check is charged.

### Policy generation from CloudTrail

**(real)** IAM User Guide, "IAM Access Analyzer policy generation":

> IAM Access Analyzer reviews your AWS CloudTrail logs and generates a policy template that contains the permissions that the entity used in your specified date range.

| Fact (from the same page) | Consequence for least privilege |
| --- | --- |
| Up to 90 days of CloudTrail | Only actions exercised in the window |
| Action-level detail for some services; service-level (from last-accessed data) for others | Some output is a list of services, not actions |
| "IAM Access Analyzer does not identify action-level activity for data events, such as Amazon S3 data events" | `s3:GetObject`-style data actions are not inferred |
| "The `iam:PassRole` action is not tracked by CloudTrail and is not included in generated policies." | A required action is always missing |
| Resource ARNs are placeholders to fill in | Resource scoping is manual |
| "Do not use policy generation for auditing purposes" | It is a template, not evidence |

This is least privilege inferred from observed behaviour: it under-approximates what the code needs (missing untested paths, data events and `PassRole`) and needs a deployed, over-permissioned workload first.

## 6. The Service Authorization Reference as data

AWS publishes, per service, the IAM actions, resource types with ARN formats, condition keys with types, and (newer) the mapping from API operations to authorized actions and SDK method names.

**(real)** "Simplified AWS service information for programmatic access" (abridged):

```json
{
    "Name": "s3",
    "Actions": [
        {
            "Name": "GetObject",
            "ActionConditionKeys": ["s3:ExistingObjectTag/key", "s3:TlsVersion", "s3:authType", "..."],
            "Annotations" : { "Properties" : {
                "IsDataPlane" : true, "IsList" : false, "IsPermissionManagement" : false,
                "IsTaggingOnly" : false, "IsWrite" : false } },
            "Resources": [ { "Name": "object" } ]
        }
    ],
    "ConditionKeys": [ { "Name": "s3:TlsVersion", "Types": [ "Numeric" ] } ],
    "Operations": [
        {
            "Name" : "GetObject",
            "AuthorizedActions" : [
                { "Name" : "GetObject", "Service" : "s3" },
                { "Name" : "GetObject", "Service" : "s3-object-lambda" },
                { "Name" : "GetObjectLegalHold", "Service" : "s3" },
                { "Name" : "GetObjectRetention", "Service" : "s3" },
                { "Name" : "GetObjectTagging", "Service" : "s3" },
                { "Name" : "GetObjectVersion", "Service" : "s3" }
            ],
            "SDK" : [ { "Name" : "s3", "Method" : "get_object", "Package" : "Boto3" } ]
        }
    ],
    "Resources": [
        { "Name": "bucket", "ARNFormats": [ "arn:${Partition}:s3:::${BucketName}" ] }
    ]
}
```

Entry points: `https://servicereference.us-east-1.amazonaws.com/` (service list), `/v1/global-condition-keys.json`, `/v1/mapping.json` (SDK client name → service file). Two caveats from the page: "This operation to action mapping is not supported for all services", and the authorized actions "do not include permissions that might be required for operations called on your behalf with Forward Access Sessions" (one service calling another with the caller's identity, e.g. S3 calling KMS).

The table shows a one-to-many relation: one SDK operation can authorize several actions, some conditionally (`GetObjectVersion` only when a version id is passed). Which of them a particular call needs depends on its arguments.

## 7. Deriving least privilege from code: prior work

### IAM Policy Autopilot (AWS, 2025)

An open-source (Apache-2.0) static analyzer, CLI and MCP server, announced 2025-11-30, paper at ASE 2026. Pipeline: **Extract** SDK calls with ast-grep patterns per language (Python, Java, Go, TypeScript/JavaScript); **Enrich** each (service, operation) to actions and ARN templates via the Service Authorization Reference, expanding Forward Access Session dependencies to a fixed point; **Generate** merged statements with provenance per action.

**(real)** ASE 2026 paper, Algorithm 1 (abridged):

```
Input: Extracted operations O = {(s1, op1), ..., (sn, opn)}
Output: Enriched actions A; dependency map D (provenance)
W ← O ; D ← {(o, ∅) ↦ ∅ | o ∈ O}
while W ≠ ∅ do
  (s, op) ← Pop(W)
  for all (s′, op′, C) ∈ FasLookup(s, op) do
    if (s′, op′, C) ∈ D then D(s′, op′, C) ← D(s′, op′, C) ∪ {(s, op)}
    else D(s′, op′, C) ← {(s, op)} ; W ← W ∪ {(s′, op′)}
A ← ∅
for all (s, op, C) ∈ D do A ← A ∪ MapToActions(s, op, C)
```

| Design point (from the paper) | Quote or fact |
| --- | --- |
| Goal | "a conservative baseline: a policy that includes every IAM action the application could require at runtime" |
| Resources | "Resource-specific placeholders (BucketName, TableName, KeyId) are replaced with wildcards (*), since these values are typically determined at runtime." |
| Name clashes | "of the 14 283 unique operation names across all AWS services, 1257 (8.8%) are shared by two or more services"; resolved by argument shapes (Python), receiver types (Java), import paths (Go), command class (JS) |
| Over-approximation | JS `new XxxCommand(…)` is counted even if never sent |
| Merging | Statements are not merged when one resource set subsumes another, "doing so would grant the more-specific statement's actions to the broader resource set" |
| FAS maps | "currently compiled manually by experts" and "not exhaustive" |
| Evaluation | Sufficient to run 9 of 10 synthetic apps and 11 of 12 handlers of a chatbot; "about an order of magnitude fewer permissions than the optimal selection of managed policies and about 60% fewer permissions than an expert developer-authored set" |

The paper positions related tools: Access Analyzer (after deployment, from logs), Parliament (linter), cfn-lint and Checkov (IaC scanners), and **iamfast** (deterministic static analysis of SDK calls to IAM actions, "limited to direct API-to-action mappings").

### What these approaches establish

| Approach | Bound it gives | Misses |
| --- | --- | --- |
| Logs (Access Analyzer) | Under-approximation of need | Unexercised paths, data events, `PassRole` |
| Static SDK-call analysis (Autopilot, iamfast) | Over-approximation of actions; `*` resources | Calls through reflection or generic wrappers; FAS dependencies not in the table; resource identity |
| Call-site inference in a compiler (Wing) | Per closure, per object, per method; resource scoped to the captured object | Anything not a syntactic receiver ([Wing phases §6.3](../wing/phases.md#63-lift-qualification)) |
| Declared bindings (Alchemy today) | Author-typed actions scoped to resource ARNs | Unused bindings still granted; action list unchecked ([TypeScript + effect](../typescript-effect/effects.md#a-bindingservice)) |

Academic work on over-privilege in cloud applications is cited by the Autopilot paper ("Measurement studies of real-world applications find such overprivilege to be systemic [33, 38]"); those studies were not read.

## 8. Google Cloud IAM

Google Cloud IAM attaches **allow policies** (bindings of members to roles, inherited down the organization → folder → project → resource hierarchy) to resources. Roles are bundles of permissions (`storage.objects.get`). Conditions are expressions in the Common Expression Language (CEL). Deny policies and Principal Access Boundary policies exist alongside.

**(sketch, in the documented shape, using an expression quoted from the docs)** A conditional binding:

```json
"bindings": [
  {
    "role": "roles/storage.objectViewer",
    "members": ["user:alice@example.com"],
    "condition": {
      "title": "Expires 2021",
      "description": "Temporary access",
      "expression": "request.time < timestamp('2021-01-01T00:00:00Z')"
    }
  }
]
```

**(real)** CEL attributes from the conditions overview:

```cel
resource.type == 'compute.googleapis.com/Instance'
resource.name.startsWith('projects/_/buckets/exampleco-site-assets/')
resource.matchTag('123456789012/env', 'prod')
principal.type == 'iam.googleapis.com/ServiceAccount'
```

Documented limits relevant to generation: conditions cannot be used on basic roles (Owner, Editor, Viewer) or for `allUsers`; "Only some resource types accept conditions in role bindings"; "Conditional role bindings do not override role bindings with no conditions"; for deny policies, "If the condition evaluates to `true` or cannot be evaluated, the deny rule applies". The unit of grant is a role, not an action, so least privilege means custom roles or the narrowest predefined role.

## 9. Azure RBAC

Azure role definitions list control-plane `Actions`, data-plane `DataActions` and their `Not…` subtractions, plus `AssignableScopes`; a role assignment binds (principal, role, scope) and may carry an ABAC condition. Deny assignments are separate.

**(real)** Azure docs, "Understand Azure role definitions", Storage Blob Data Reader:

```json
{
  "Name": "Storage Blob Data Reader",
  "Actions": [
    "Microsoft.Storage/storageAccounts/blobServices/containers/read",
    "Microsoft.Storage/storageAccounts/blobServices/generateUserDelegationKey/action"
  ],
  "NotActions": [],
  "DataActions": [
    "Microsoft.Storage/storageAccounts/blobServices/containers/blobs/read"
  ],
  "NotDataActions": [],
  "AssignableScopes": [ "/" ]
}
```

**(real)** Same page: "`NotActions` is not a deny rule – it is simply a convenient way to create a set of allowed actions when specific actions need to be excluded." Effective permissions are `Actions - NotActions` per role, unioned across roles; only deny assignments subtract across roles. Scope inheritance (management group → subscription → resource group → resource) does the resource scoping that ARNs do in AWS.

## 10. Other policy languages: one rule, four ways

The rule: "a user may read a document if they own it or are a member of a group that is a reader of its folder (transitively)".

**Cedar (sketch)**

```cedar
permit (principal, action == Action::"readDocument", resource is Document)
when { resource.owner == principal || principal in resource.folder.readers };
```

**OpenFGA / Zanzibar-style (real, OOPSLA 2024 Fig. 12a, OpenFGA's gdrive model)**

```
type doc
  relations
    define owner: [user]
    define parent: [folder]
    define viewer: [user, user:*, group#member]
    define can_read: viewer or owner or viewer from parent
```

Relationship-based (ReBAC) systems store tuples (`doc:1#owner@user:alice`) and define permissions as unions/intersections over relations; Google's Zanzibar is the design, SpiceDB, OpenFGA and Ory Keto are open implementations. The OOPSLA paper's assessment: Zanzibar-style systems support RBAC and ReBAC but not ABAC conditions, and "forbid-style policies are supported by expressing one relationship in terms of non-membership".

**SpiceDB schema (sketch)**

```
definition document {
  relation owner: user
  relation folder: folder
  permission read = owner + folder->reader
}
definition folder {
  relation reader: user | group#member
}
```

**OPA / Rego (real, OOPSLA 2024 Fig. 13b–c, TinyTodo)**

```rego
allow = true {
  input.Request.Resource.Owner == input.Request.Principal
}
allow = true {
  some group in input.Request.Resource.Writers
  group in graph.reachable(input.Data.Groups, [input.Request.Principal])
}
```

Rego is a Datalog-derived language: rules derive facts, `allow` is just a conventionally named rule, and transitivity needs `graph.reachable` or precomputed closure. The paper: "Datalog program equivalence is undecidable", Rego's worst case is exponential, and in their benchmarks Cedar's median authorization was 42.8×–80.8× faster than Rego's and 28.7×–35.2× faster than OpenFGA's (in-memory OpenFGA store, which its developers said is not optimized).

**XACML 3.0 (sketch, abridged XML)**

```xml
<Rule RuleId="owner-can-read" Effect="Permit">
  <Target><AnyOf><AllOf>
    <Match MatchId="urn:oasis:names:tc:xacml:1.0:function:string-equal">
      <AttributeValue DataType="http://www.w3.org/2001/XMLSchema#string">read</AttributeValue>
      <AttributeDesignator Category="urn:oasis:names:tc:xacml:3.0:attribute-category:action"
        AttributeId="action-id" DataType="http://www.w3.org/2001/XMLSchema#string"/>
    </Match>
  </AllOf></AnyOf></Target>
  <Condition>
    <Apply FunctionId="urn:oasis:names:tc:xacml:1.0:function:string-equal"> … owner == subject-id … </Apply>
  </Condition>
</Rule>
```

XACML has targets (used for indexing, like Cedar's scope), rules, policies and policy sets with explicit **combining algorithms** (deny-overrides, permit-overrides, first-applicable, …). Group transitivity has no built-in operator. The OOPSLA paper notes analyses exist for subsets (Margrave with decision diagrams; a SAT encoding "neither sound nor complete").

| | Hierarchy | Conditions | Combining | Decidable analysis |
| --- | --- | --- | --- | --- |
| Cedar | `in` over DAG | Expressions | Fixed: forbid overrides | Yes, proved |
| AWS IAM | None in language | Fixed operators | Fixed: explicit deny overrides; policy kinds intersect/union | Zelkova; PSPACE-complete; may say unknown |
| GCP IAM | Resource hierarchy inheritance | CEL | Allow union; deny policies | Not public |
| Azure RBAC | Scope inheritance | ABAC conditions on assignments | Union; deny assignments | Not public |
| Zanzibar/OpenFGA/SpiceDB | Relations, arbitrary depth | Limited (caveats in SpiceDB) | Set algebra | Not in the language |
| OPA/Rego | User-encoded | Arbitrary rules | User-defined | No (Datalog equivalence undecidable) |
| XACML | User-encoded | Function library | Pluggable combining algorithms | Subsets only |

## 11. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Generate IAM JSON as the deploy artifact, and check it with Access Analyzer `CheckNoNewAccess` against the previous deploy | A real "no widening" gate using AWS's own semantics | Paid per check; network call; `FAIL` may be spurious |
| Use the Service Authorization Reference as the source of operation → action → resource-type → condition-key facts | Replaces hand-written tables like Wing's `onLift` and Alchemy's binding action lists | Mapping incomplete for some services; FAS dependencies separate |
| Model IAM evaluation itself in the prover (like Cedar's `isAuthorized`) | Proofs about what a deployed policy set allows | Five policy kinds, principal-type special cases; the semantics is AWS's, not published formally |
| Treat logs-based generation as a test oracle (does the static policy cover observed calls?) | Catches missing actions | Under-approximate; needs a deployment |
| Target Cedar internally and translate to IAM | Decidable reasoning in the language | Translation must be proved, and IAM's wildcards and condition operators differ |

## Sources

- IAM User Guide: "Policy evaluation logic" https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic.html ; "How AWS enforcement code logic evaluates requests" https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_evaluation-logic_policy-eval-denyallow.html ; "IAM Access Analyzer policy generation" https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-policy-generation.html ; "Custom policy checks" https://docs.aws.amazon.com/IAM/latest/UserGuide/access-analyzer-custom-policy-checks.html (read 2026-12-20)
- Access Analyzer API: `CheckAccessNotGranted` https://docs.aws.amazon.com/access-analyzer/latest/APIReference/API_CheckAccessNotGranted.html
- Service Authorization Reference, programmatic access: https://docs.aws.amazon.com/service-authorization/latest/reference/service-reference.html
- Backes et al., *Semantic-based Automated Reasoning for AWS Access Policies using SMT*, FMCAD 2018, read in full: https://www.cs.utexas.edu/~hunt/FMCAD/FMCAD18/papers/paper3.pdf
- Filieri et al., *IAM Policy Autopilot: Static Analysis for Policy Generation from Application Code*, ASE 2026, read through §5.1: https://cdn.amazon.science/8a/78/f1e07aef4dd492bf109ddcddabf7/main-camera-ready-1.pdf ; repository https://github.com/awslabs/iam-policy-autopilot ; announcement https://aws.amazon.com/about-aws/whats-new/2025/11/iam-policy-autopilot-generate-iam-policies-code
- *Modeling the AWS Authorization Engine* (FMCAD): https://cdn.amazon.science/79/1a/75c609d44c3e9fc7a8bf534fa9f2/deku-fmcad-camera-ready.pdf (downloaded; only the abstract/introduction skimmed)
- Google Cloud IAM Conditions overview: https://docs.cloud.google.com/iam/docs/conditions-overview
- Azure RBAC role definitions: https://learn.microsoft.com/en-us/azure/role-based-access-control/role-definitions
- Cutler et al., OOPSLA 2024 §5–6 (OpenFGA, Rego, XACML, Zanzibar comparisons and benchmarks): https://arxiv.org/abs/2403.04651

Not read: Access Analyzer's external-access and unused-access documentation pages (summarized from general knowledge, marked as such by the absence of quotes), the Zanzibar paper, SpiceDB and OpenFGA docs (SpiceDB snippet is a sketch), the XACML 3.0 standard (snippet is a sketch), iamfast's source, the over-privilege measurement studies.
