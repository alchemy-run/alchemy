# Cedar: type system

Back to [overview](overview.md).

Cedar has two type disciplines. At run time every value is tagged and every operator checks its operands, failing with a typed error (the policy is then skipped). Before run time, an optional **validator** checks policies against a **schema** (a declaration of entity types, their attributes and parents, and which principal/resource/context types each action applies to). The validator's type system is small but unusual: it has **singleton boolean types** `True`/`False`, **capabilities** that record which optional attributes a `has` test proved present (a form of occurrence typing, where a test narrows what later code may assume), no width subtyping, and it typechecks each policy once per **request environment** (a concrete principal type, action and resource type). Its soundness theorem, proved in Lean, says a validated policy on schema-conforming inputs evaluates to a boolean or fails with one of exactly three errors. This page covers the data model, schemas, the validator, templates, entity tags, partial evaluation and the JSON format.

Snippets are **(real)** (copied or abridged from the cited source) or **(sketch)**.

---

## 1. Values

Seven kinds of value, each fixed in the Lean model. There is no null, no float, no function value.

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Value.lean`:

```lean
public inductive Prim where
  | bool (b : Bool)
  | int (i : Int64)
  | string (s : String)
  | entityUID (uid : EntityUID)

public inductive Value where
  | prim (p : Prim)
  | set (s : Set Value)
  | record (m : Map Attr Value)
  | ext (x : Ext)
```

| Kind | Notes |
| --- | --- |
| `Bool` | |
| `Long` | 64-bit signed; `+ - *` error on overflow (no division) |
| `String` | Compared by equality and `like` patterns with `*` only; no length, concatenation or indexing |
| Entity reference | `Type::"id"`, e.g. `User::"alice"`, `ExampleCo::Database::Table::"…"` |
| `Set` | Unordered, duplicate-free; `contains`, `containsAll`, `containsAny`, `isEmpty` |
| `Record` | String keys; duplicate keys are an error (RFC 20) |
| Extension | `ipaddr`, `decimal`, `datetime`, `duration`, built with constructor calls on strings |

Strings had a size operation in an unreleased early version; differential testing found the Lean model and Rust disagreed (bytes vs code points vs graphemes) and the feature was dropped (FSE paper §4.3).

## 2. Entities and the hierarchy

An **entity** is a typed identifier with attributes, optional tags, and a set of parent entities. Parents form a directed acyclic graph; `in` tests reflexive-transitive membership.

**(real)** `cedar-docs/.../_policies/syntax-operators.md`:

```cedar
principal in User::"bob"             //true by reflexivity
principal in Group::"janefriends"    //true
Group::"janefriends" in Group::"all" //true
principal in Group::"all"            //true by transitivity
Group::"all" in User::"bob"          //false -- in is not symmetric
1 in Group::"janefriends"            //error -- LHS not an entity
```

Equality on entities is **nominal**: two references are equal iff type and id are equal, whatever their attributes. A reference to an entity that is not in the store is still a value; `==` and `in` work on it, but reading its attributes errors. The OOPSLA paper calls this deliberate: "We considered creating a null value, but decided to avoid repeating that 'billion dollar mistake'."

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Evaluator.lean`:

```lean
public def inₑ (uid₁ uid₂ : EntityUID) (es : Entities) : Bool :=
  uid₁ == uid₂ || (es.ancestorsOrEmpty uid₁).contains uid₂
```

Entity data travels as JSON. Entity references and extension values use `__entity` and `__extn` escapes, which may be left implicit when parsing against a schema.

**(real)** `cedar-docs/.../_auth/entities-syntax.md`:

```json
[
    {
        "uid": { "type": "User", "id": "alice" },
        "attrs": {
            "department": "HardwareEngineering",
            "jobLevel": 5,
            "homeIp": { "__extn": { "fn": "ip", "arg": "222.222.222.7" } },
            "confidenceScore": { "__extn": { "fn": "decimal", "arg": "33.57" } }
        },
        "parents": [
            { "type": "UserGroup", "id": "aliceFriends" },
            { "type": "UserGroup", "id": "bobFriends" }
        ]
    }
]
```

## 3. Extension types

Four extension types. Each has a constructor from a string literal and method-style operations. `decimal`, `datetime` and `duration` are 64-bit integers internally, and the symbolic compiler encodes each as a `(_ BitVec 64)` datatype; `ipaddr` is a two-constructor datatype `V4 (BitVec 32, Option (BitVec 5))` / `V6 (BitVec 128, Option (BitVec 7))` (`Cedar/SymCC/Encoder.lean`).

**(real)** `cedar-docs/.../_policies/syntax-datatypes.md` and `syntax-operators.md` (abridged):

```cedar
ip("10.50.0.0/24")                                     // IPv4 range
ip("192.168.0.75").isInRange(ip("10.0.0.0/8"), ip("192.168.0.1/24"))  //true (variadic since 4.7)
decimal("12345.1234")                                  // at most 4 fractional digits
decimal("1.23").lessThan(decimal("1.24"))              //true
datetime("2024-10-15T11:35:00+0100")                   // ms since epoch, normalized to UTC
datetime("2024-10-15").offset(duration("1h"))
duration("2h30m")
datetime("2025-02-20T10:35:00Z").toTime()              // duration("10h35m")
```

What was left out is as telling. The datetime RFC (RFC 80) declined time zones, day-of-week and a `currentTime()` function: conversions "will likely require input-dependent loops, it is unlikely that this can be reasoned about efficiently with SMT", and `currentTime()` "is stateful, i.e. not pure, and cannot be modeled in SMT". The current time arrives in `context`.

## 4. Policies, scope and conditions

A policy is an effect, a scope, zero or more `when`/`unless` conditions, and optional annotations. The scope is deliberately restricted.

**(real)** `cedar-docs/.../_policies/syntax-grammar.md`:

```
Policy ::= {Annotation} Effect '(' Scope ')' {Conditions} ';'
Effect ::= 'permit' | 'forbid'
Scope ::= Principal ',' Action ',' Resource
Principal ::= 'principal' [(['is' PATH] ['in' (Entity | '?principal')]) | ('==' (Entity | '?principal'))]
Action ::= 'action' [( '==' Entity | 'in' ('[' EntList ']' | Entity) )]
Resource ::= 'resource' [(['is' PATH] ['in' (Entity | '?resource')]) | ('==' (Entity | '?resource'))]
Condition ::= ('when' | 'unless') '{' Expr '}'
```

Semantically a policy is one boolean expression: the conjunction of its scope constraints and conditions, with `unless` negated.

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Policy.lean`:

```lean
public def Policy.toExpr (p : Policy) : Expr :=
  .and
    p.principalScope.toExpr
    (.and
      p.actionScope.toExpr
      (.and
        p.resourceScope.toExpr
        p.condition.toExpr))
```

The expression language has thirteen constructors and nothing else: literals, the four variables, `if`, `&&`, `||`, unary and binary operators, attribute get/has, extended `has`, set and record literals, and extension calls.

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Expr.lean`:

```lean
public inductive Expr where
  | lit (p : Prim)
  | var (v : Var)
  | ite (cond : Expr) (thenExpr : Expr) (elseExpr : Expr)
  | and (a : Expr) (b : Expr)
  | or (a : Expr) (b : Expr)
  | unaryApp (op : UnaryOp) (expr : Expr)
  | binaryApp (op : BinaryOp) (a : Expr) (b : Expr)
  | getAttr (expr : Expr) (attr : Attr)
  | hasAttr (expr : Expr) (attr : Attr)
  | extHasAttr (expr : Expr) (attr : Attr) (attrs : List Attr)
  | set (ls : List Expr)
  | record (map : List (Attr × Expr))
  | call (xfn : ExtFun) (args : List Expr)
```

## 5. The authorization semantics in 14 lines of Lean

Evaluation is call-by-value, left to right, short-circuiting on `&&`, `||`, `if`. A policy is **satisfied** iff its expression evaluates to `.ok true`; errors count as not satisfied.

**(real)** `cedar-spec/cedar-lean/Cedar/Spec/Authorizer.lean` (abridged):

```lean
public def satisfied (policy : Policy) (req : Request) (entities : Entities) : Bool :=
  (evaluate policy.toExpr req entities) = .ok true

public def isAuthorized (req : Request) (entities : Entities) (policies : Policies) : Response :=
  let forbids := satisfiedPolicies .forbid policies req entities
  let permits := satisfiedPolicies .permit policies req entities
  let erroringPolicies := errorPolicies policies req entities
  if forbids.isEmpty && !permits.isEmpty
  then { decision := .allow, determiningPolicies := permits, erroringPolicies }
  else { decision := .deny,  determiningPolicies := forbids, erroringPolicies }
```

The run-time errors are a closed set.

**(real)** `Cedar/Spec/Value.lean`:

```lean
public inductive Error where
  | entityDoesNotExist
  | attrDoesNotExist
  | tagDoesNotExist
  | typeError
  | arithBoundsError
  | extensionError
```

## 6. Schemas

A **schema** declares namespaces, entity types (parents, attribute record with required/optional fields, optional `tags` type, or an `enum` of allowed ids), actions (parent action groups, `appliesTo` principal types, resource types and context record) and common type aliases. There are two interchangeable formats, a Cedar-like one and JSON.

**(real)** `cedar-docs/.../_schema/human-readable-schema.md`:

```cedarschema
entity User in [Group] {
    personalGroup: Group,
    delegate?: User,
    blocked: Set<User>,
    team: Team,
} tags String;
@doc("Only three values of EIDs are valid for entities of type `Group`.")
entity Group enum ["G1", "G2", "G3"];
external entity Team in [Organization];
external entity Organization;

action ViewDocument in [ReadActions, ExampleNS::Action::"Write"] appliesTo {
    principal: [User,Public],
    resource: Document,
    context: {
        network: ipaddr,
        browser: String
    }
};
```

| Schema feature | Since | Effect on types |
| --- | --- | --- |
| Optional attribute `a?: T` | 2.0 | Access requires a capability (§8) |
| `appliesTo` | 2.0 (required since 4.0, RFC 55 removed "unspecified" entities) | Defines the request environments (§7) |
| Enumerated entity types | 4.3 (RFC 53) | Literals with other ids are validation errors; such entities have no attributes, parents or tags |
| `tags T` | 4.1 (RFC 82) | `getTag` returns `T`; keys are computed strings |
| Annotations | 4.3 (RFC 48) | None (metadata) |
| `external` entity types and actions, schema linking | 4.6 (RFC 116) | A partial schema validates entities and requests but not policies; linking must not change the ancestors of a defined type ("to avoid unsound validation behavior caused by linking") |

The validator's view of a schema is a small Lean structure.

**(real)** `Cedar/Validation/Types.lean` (abridged):

```lean
public inductive BoolType where
  | anyBool
  | tt
  | ff

public inductive Qualified (α : Type u) where
  | optional (a : α)
  | required (a : α)

public inductive CedarType where
  | bool (bty : BoolType)
  | int
  | string
  | entity (ety : EntityType)
  | set (ty : CedarType)
  | record (rty : Map Attr (Qualified CedarType))
  | ext (xty : ExtType)

public structure ActionSchemaEntry where
  appliesToPrincipal : Set EntityType
  appliesToResource : Set EntityType
  ancestors : Set EntityUID
  context : RecordType
```

## 7. The validator's type system

### One check per request environment

The validator substitutes the concrete action into the policy and typechecks it once for every (principal type, action, resource type) triple the schema allows. A policy is rejected if it fails in any environment, or flagged as impossible if it is `False` in all of them.

**(real)** `Cedar/Validation/Validator.lean`:

```lean
public def typecheckPolicyWithEnvironments (tc : Policy → TypeEnv → Except ValidationError TypedExpr) (policy : Policy) (schema : Schema) : ValidationResult := do
  (checkEntities schema policy.toExpr).mapError (.typeError policy.id)
  let policyTypes ← schema.environments.mapM (tc policy)
  if allFalse policyTypes then .error (.impossiblePolicy policy.id) else .ok ()
```

The paper's cost estimate: "validation time tends to be O(na) where n is the size of the policies and a is the number of actions." The per-environment check replaces union types: in one environment `resource` is `List`, in another `Application`, and `resource is List` is `True` in one and `False` in the other.

### Singleton boolean types

`True` and `False` are subtypes of `Bool`. Expressions sure to evaluate one way get the singleton, and `&&`, `||` and `if` use it to skip code that cannot run.

**(real)** `Cedar/Validation/Typechecker.lean`:

```lean
public def typeOfAnd (r₁ : TypedExpr × Capabilities) (r₂ : ResultType) : ResultType :=
  let c₁ := r₁.snd
  match r₁.fst.typeOf with
  | .bool .ff  => ok r₁.fst
  | .bool ty₁  => do
    let (ty₂, c₂) ← r₂
    let ok ty (c := ∅) := ok (TypedExpr.and r₁.fst ty₂ ty) c
    match ty₂.typeOf with
    | .bool .ff     => ok (.bool .ff)
    | .bool .tt     => ok (.bool ty₁) (c₁ ∪ c₂)
    | .bool _       => ok (.bool .anyBool) (c₁ ∪ c₂)
    | _             => err (.unexpectedType ty₂.typeOf)
  | ty₁        => err (.unexpectedType ty₁)
```

The paper's example: TinyTodo Policy 3 converts to `true && (action == Action::"GetList" && (...))`. When validating for `Action::"CreateList"`, the substituted equality `Action::"CreateList" == Action::"GetList"` has type `False`, so the right operand (which reads `resource.readers`, an attribute `Application` lacks) is never typechecked. Without singletons the policy would be rejected in that environment.

The documented behaviour on literals (the validator models short-circuiting only when it knows the value):

**(real)** `syntax-operators.md`:

```cedar
false && 3                                  //Evaluates to false (due to short circuiting) //Validates
(3 == 4) && 3                               //Evaluates to false (due to short circuiting) //Doesn't validate
(User::"alice" == Action::"viewPhoto") && 3 //Evaluates to false //Validates
```

`(3 == 4)` gets `Bool`, not `False`: the equality rules give `False` only for distinct entity types or distinct literals of one entity type, and `True` for syntactically identical operands.

### Capabilities: occurrence typing for optional attributes

The judgment is `α; Γ ⊢ e : τ; ε`: under capability set `α` (attribute accesses known safe), `e` has type `τ` and, if it evaluates to `true`, proves the capabilities `ε`. `e has f` produces `{e.f}`; `e.f` on an optional `f` requires `e.f ∈ α`; `&&` and `if` thread the guard's capabilities into the branch; `if` with an unknown guard intersects.

**(real)** `Cedar/Validation/Typechecker.lean`:

```lean
public def hasAttrInRecord (rty : RecordType) (x : Expr) (a : Attr) (c : Capabilities) (knownToExist : Bool) : Except TypeError (CedarType × Capabilities) :=
  match rty.find? a with
  | .some qty =>
    if (x, .attr a) ∈ c || (qty.isRequired && knownToExist)
    then ok (.bool .tt)
    else ok (.bool .anyBool) (Capabilities.singleton x (.attr a))
  | .none     => ok (.bool .ff)

public def getAttrInRecord (ty : CedarType) (rty : RecordType) (x : Expr) (a : Attr) (c : Capabilities) : Except TypeError (CedarType × Capabilities)  :=
  match rty.find? a with
  | .some (.required aty) => ok aty
  | .some (.optional aty) => if (x, .attr a) ∈ c then ok aty else err (.attrNotFound ty a)
  | .none                 => err (.attrNotFound ty a)

public def typeOfIf (r₁ : TypedExpr × Capabilities) (r₂ r₃ : ResultType) : ResultType :=
  -- …
  | .bool .anyBool => do
    let (ty₂, c₂) ← r₂
    let (ty₃, c₃) ← r₃
    match ty₂.typeOf ⊔ ty₃.typeOf with
    | .some ty => ok (.ite r₁.fst ty₂ ty₃ ty) ((c₁ ∪ c₂) ∩ c₃)
    | .none    => err (.lubErr ty₂.typeOf ty₃.typeOf)
```

Capabilities are keyed on the **expression** (`(x, .attr a)`), so `principal has manager && principal.manager == …` checks, but binding the expression to a name is impossible because Cedar has no `let`. A `has` on an attribute the type lacks is `False`; on an entity type with no `tags` declaration, `hasTag` is `False` and `getTag` is an error. Tags reuse the same mechanism with `.tag t` keys (RFC 82).

The real error for a missing guard, with its hint:

**(real)** `cedar-policy-core/src/validator/typecheck/test/tags.rs`:

```text
for policy `0`, unable to guarantee safety of access to optional attribute `opt` on entity type `F`
help: try testing for the attribute's presence with `e has opt && ..`
```

And a CLI diagnostic:

**(real)** `cedar-policy-cli/tests/sample.rs` snapshot:

```text
  × policy failed to validate against the schema

Error:
  × for policy `policy0`, attribute `nonexistent` on entity type `Document`
  │ not found
   ╭────
 1 │ permit ( principal, action == Action::"View", resource) when { resource.nonexistent };
   ·                                                                ────────────────────
   ╰────
  help: did you mean `owner`?
```

### Subtyping, equality and the strict restrictions

Subtyping is reflexive, transitive, `True <: Bool`, `False <: Bool`, covariant on sets, and **depth-only** on records (a required field may be seen as optional; no extra fields). There is no subtyping between entity types. The paper: "To make the SMT encoding (Section 4) tractable, the subtyping rules … support depth subtyping but not width subtyping, and there is no subtyping among entity types."

Strict mode (the default, and the only stable mode; `Permissive` is behind the experimental `permissive-validate` feature) adds restrictions that make every validated policy translatable to SMT. From RFC 19:

| Strict restriction | Consequence |
| --- | --- |
| `==`, `contains`, `containsAll`, `containsAny` need compatible operand types, unless the result is known `False` | `5 == "5"` evaluates to `false` but does not validate |
| Branches of `if` and set elements must have a least upper bound | Union types cannot be constructed |
| No empty set literals | Element type cannot be inferred |
| Extension constructors only on string literals | `ip(context.addr)` evaluates but does not validate |
| All actions share one type `Action` | Actions cannot carry differing attributes |

RFC 19's motivating example: under the old design, a policy containing `(if context.sudo then Admin::"root" else principal) == resource.owner` was rejected when `owner : User` and accepted when `owner : Org`, because permissive mode found the comparison always false and transformed it away. The RFC chose "understandability over precision".

### What validation guarantees: the soundness theorem

**(real)** `cedar-spec/cedar-lean/Cedar/Thm/Validation.lean`:

```lean
/--
If a set of policies is well-typed (valid) with respect to the schema according to the validator,
and the input request and entities are consistent with the schema, then evaluating a policy in this set
either produces a boolean value, or throws an error of type `entityDoesNotExist`, `extensionError`, or
`arithBoundsError`. …
-/
theorem validation_is_sound (policies : Policies) (schema : Schema) (request : Request) (entities : Entities) :
  schema.validateWellFormed = .ok () →
  validate policies schema = .ok () →
  validateRequest schema request = .ok () →
  validateEntities schema entities = .ok () →
  AllEvaluateToBool policies request entities
```

| Error still possible after validation | Why the validator cannot rule it out |
| --- | --- |
| `entityDoesNotExist` | Referenced entity absent from the store; ruled out separately by level validation plus a closed store (`validate_with_level_no_dne`, §9) |
| `arithBoundsError` | Overflow of `Long` arithmetic is not tracked |
| `extensionError` | Malformed strings to extension constructors; only possible in permissive mode (strict requires literals that parse) |
| `typeError`, `attrDoesNotExist`, `tagDoesNotExist` | Ruled out |

The theorem is conditional on `validateRequest` and `validateEntities`. Those checks are optional in the API; the docs call the schema "a contract between the application and the policies".

### Optional validation

Evaluation never requires validation. The docs compare this with Java: "Java typechecking is _mandatory_ … whereas for Cedar policy validation is _optional_ -- it is still possible to evaluate policies that do not validate." Several documented expressions evaluate but do not validate, such as heterogeneous set literals `[1, "something", 2]` and `if 1 == 2 then User::"foo" else "ok"`.

## 8. Level validation

**Level validation** bounds the length of entity-dereference chains in a policy (attribute, `has`, tag access, and the left side of `in`). At level `n`, a request can be decided with only the entities reachable in `n` steps from the request; dereferencing an entity literal is forbidden at every level.

**(real)** `cedar-docs/.../_policies/level-validation.md`:

```cedar
// level 1
principal.is_admin
action in Action::"read_only"
principal has manager && principal.manager == User::"Ethel"
resource.hasTag("level") && resource.getTag("level") > 4
// rejected at any level
User::"alice".is_admin
Doc::"my_doc" in principal.folder
```

**(real)** `Cedar/Thm/Validation.lean`:

```lean
theorem validate_with_level_is_sound {ps : Policies} {schema : Schema} {n : Nat} {request : Request} {entities : Entities}
  (hwf : schema.validateWellFormed = .ok ())
  (hr : validateRequest schema request = .ok ())
  (he : validateEntities schema entities = .ok ())
  (htl : validateWithLevel ps schema n = .ok ()) :
  isAuthorized request entities ps = isAuthorized request (entities.sliceAtLevel request n) ps
```

## 9. Templates and links

A **template** has slots `?principal` and/or `?resource`, allowed only on the right of `==` or `in` in the scope. A **link** fills the slots and stays tied to the template: editing the template changes every linked policy.

**(real)** `cedar-docs/.../_policies/templates.md`:

```cedar
permit (
  principal in ?principal,
  action in [Action::"view", Action::"comment"],
  resource in ?resource
)
unless {
  resource.tag =="private"
};
```

Templates are typechecked unlinked: RFC 19 extends each request environment with every possible slot type, and `principal == ?principal` gets type `False` when the types differ, so the rest of the policy is checked only for compatible slot types. The 4.16.0 changelog fixed a soundness-relevant gap: "The validator now rejects a template-linked policy whose slot is filled with an entity of an enumerated entity type but an eid that is not one of the declared choices."

## 10. Entity tags

Tags are a single string-keyed map per entity, typed by the schema's `tags T`, accessed only through `hasTag`/`getTag` with computed keys. RFC 82 chose dedicated operators after a first design (RFC 68, record-typed "EA-maps" made second-class by the type checker) proved hard to model: "the type-based enforcement of second-class status of EA-maps makes it difficult to prove a key property of the validator (every policy that is accepted by the validator is also accepted by the symbolic compiler)".

**(real)** RFC 82:

```
entity User = {
  jobLevel: Long,
} tags Set<String>;
```

```cedar
resource.hasTag("write") &&
principal.hasTag("write") &&
resource.getTag("write").containsAny(principal.getTag("write"))
```

The symbolic encoding is an uninterpreted binary function per entity type, `E -> String -> Option T` (RFC 82 §Symbolic compilation).

## 11. Partial evaluation and residual policies

**Partial evaluation** runs a policy with some inputs unknown and returns a **residual** policy over the unknowns. Cedar has two: the older untyped `partial-eval` (can return ill-typed residuals and cannot safely simplify `true && e`), and **type-aware partial evaluation** (TPE, RFC 95, experimental `tpe`), which works on typechecked ASTs. TPE lets `principal`, `resource` and `context` be unknown (action always known; context all or nothing) and lets entity attributes, ancestors and tags each be known or unknown.

**(real)** RFC 95: for "documents Alice can view", with `resource` unknown and `context.hasMFA` true, TPE returns:

```cedar
permit (principal, action, resource)
when {
  resource.isPublic
};
permit (principal, action, resource)
when {
  resource.owner == User::"Alice"
};
```

"If the entity data is stored in a relational database, we can retrive the relevant resources by translating the residuals to a SQL query." TPE also answers "which actions may this principal perform on this resource" (`PolicySet::query_actions`). Soundness is proved: `partial_authorize_decision_is_sound` says a decision reached on partial inputs equals the concrete decision for every consistent completion ([verification](verification.md#4-partial-evaluation-batched-evaluation-and-slicing)).

## 12. The JSON policy format

Every policy has a JSON form (the "EST") with the scope as structured operands and conditions as a tagged expression tree. Tools are told to build policies this way or through templates, never by string concatenation (the security docs show a Cedar "code injection" by concatenation).

**(real)** `cedar-docs/.../_policies/json-format.md`:

```json
{
    "effect": "permit",
    "principal": { "op": "==", "entity": { "type": "User", "id": "12UA45" } },
    "action":    { "op": "==", "entity": { "type": "Action", "id": "view" } },
    "resource":  { "op": "in", "entity": { "type": "Folder", "id": "abc" } },
    "conditions": [
        {
            "kind": "when",
            "body": {
                "==": {
                    "left": { ".": { "left": { "Var": "context" }, "attr": "tls_version" } },
                    "right": { "Value": "1.3" }
                }
            }
        }
    ]
}
```

Policy sets have a JSON form with `staticPolicies`, `templates` and `templateLinks`. A newer public syntax tree (`pst`, 4.11) is meant for programmatic construction and inspection.

## 13. Soundness and known holes

| Claim | Status |
| --- | --- |
| Validation soundness (§7) | Proved in Lean for the model; Rust validator differentially tested against it |
| Level-slicing soundness (§8) | Proved |
| Strict-validated ⇒ compilable to SMT | Proved (`compile_well_typed`, [verification](verification.md#soundness-and-completeness-theorems)) |
| Overflow | Not tracked by the validator |
| Missing entities | Not tracked unless level validation + closed store |
| Requests/entities not validated by the application | Theorem does not apply |
| Schema change after validation | "Policies that you validated before the change might no longer be valid" (docs) |
| Proof bugs found | Four validator bugs found while doing the proofs, including a non-termination bug found by Lean's termination checker (FSE paper) |

## 14. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Singleton `True`/`False` types inside a richer system | Dead-branch precision without dependent types | One special case; refinements generalize it |
| Capabilities keyed on expressions | Occurrence typing for optional fields in a language with no binding | Fragile under refactoring; a language with `let` would key on variables |
| Typecheck per environment instead of with unions | Simple types, precise results | Exponential in independent dimensions if generalized |
| Depth-only record subtyping | Exact SMT encoding of records as datatypes | Less flexible structural typing than TypeScript |
| A closed error set and a soundness theorem naming the survivors | Users know exactly what can still fail | Requires a mechanized semantics |
| Typed residuals | Permission queries and data filtering from the same policies | Restricted unknowns |

## Sources

- Lean model: `cedar-spec/cedar-lean/Cedar/Spec/{Value,Expr,Evaluator,Authorizer,Policy}.lean`, `Cedar/Validation/{Types,Typechecker,Validator}.lean`, `Cedar/Thm/{Validation,Typechecking}.lean` (definitions and theorem statements)
- Docs (`cedar-docs/docs/collections/`): `_overview/terminology.md`, `_policies/{syntax-policy,syntax-entity,syntax-datatypes,syntax-operators,syntax-grammar,validation,level-validation,templates,json-format}.md`, `_schema/{schema,human-readable-schema,human-readable-schema-grammar,json-schema,schema-linking}.md`, `_auth/{authorization,entities-syntax}.md`, `_other/{security,doc-history}.md`
- RFCs: 0005 (`is`), 0019 (strict validation, full), 0020, 0048, 0053, 0055 (full), 0062 (extended `has`, full), 0076, 0080 (datetime, analyzability sections), 0082 (tags, full), 0095 (TPE, full), 0116
- Rust: `cedar-policy/src/api.rs` (`ValidationMode`), `cedar-policy-core/src/validator/diagnostics/validation_errors.rs`, `validator/typecheck/test/tags.rs`, `cedar-policy-cli/tests/sample.rs`, `cedar-policy/CHANGELOG.md`
- OOPSLA 2024 paper §2.5, §3 (typing rules Fig. 7, properties §3.5): https://arxiv.org/abs/2403.04651
- FSE 2024 paper §3.1, §4.3: https://arxiv.org/abs/2407.01688
- `cedar-examples/tinytodo`
