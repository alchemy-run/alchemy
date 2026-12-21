# Cedar: syntax

Describes Cedar language version 4.7 as implemented by `cedar-policy` 4.16.0 (2026-12-16), and the AWS IAM JSON policy language (`"Version": "2012-10-17"`) for contrast.
Checked against the Cedar policy grammar ([syntax-grammar](https://docs.cedarpolicy.com/policies/syntax-grammar.html)) and the LALRPOP grammar it is generated from (`cedar-policy-core/src/parser/grammar.lalrpop` at `37a8eb4`), the Cedar schema grammar ([human-readable-schema-grammar](https://docs.cedarpolicy.com/schema/human-readable-schema-grammar.html), `validator/cedar_schema/grammar.lalrpop`), the [JSON schema grammar](https://docs.cedarpolicy.com/schema/json-schema-grammar.html), the [entities JSON syntax](https://docs.cedarpolicy.com/auth/entities-syntax.html), the [JSON policy format](https://docs.cedarpolicy.com/policies/json-format.html), and the IAM User Guide's [grammar of the IAM JSON policy language](https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_grammar.html).

Labels: **(real)** = copied or abridged from the cited reference; **(sketch)** = composed here from documented forms; **(unverified)** = not confirmed in a primary source. Back to [overview](overview.md).

Cedar has four textual artifacts and a JSON twin for each: **policies** (`.cedar`, or the JSON "EST"), **schemas** (`.cedarschema`, or `.cedarschema.json`), **entities and context** (JSON only), and **requests** (JSON in the CLI and APIs). Part A covers all of them; Part B covers IAM.

---

## Part A: Cedar

### 1. Lexical structure

**Comments.** Line comments only. No block comments, no doc comments (use a `@doc("…")` annotation instead). JSON forms take no comments.

```cedar
// a comment runs to the end of the line
permit (principal, action, resource);  // trailing comments are fine
```

**(real)** token rules, `grammar.lalrpop`:

```text
r"\s*"                        => skipped   // whitespace
r"//[^\n\r]*[\n\r]*"          => skipped   // comments
r"[_a-zA-Z][_a-zA-Z0-9]*"     => IDENTIFIER
r"[0-9]+"                     => NUMBER    // non-negative; `-` is a unary operator
r#""(\\.|[^"\\])*""#          => STRINGLIT
"?principal" | "?resource"    => slots     // any other `?ident` lexes but is rejected: "`?x` is not a valid template slot"
```

**Identifiers.** ASCII letter or `_`, then letters, digits, `_`. Case-sensitive. Names are paths joined by `::` (`ExampleCo::Photos::User`). Identifiers containing a `__cedar` component are reserved (since 4.0, RFC 52); `__cedar::Long` names the built-in type in schemas.

**Layout.** Free-form. Every policy ends with `;`. Every schema declaration ends with `;`. Trailing commas are allowed in policy scopes, sets, records and call argument lists (language 4.4, RFC 71) and in schema bracketed lists (`cedar-policy` 4.16.0).

```cedar
// (sketch) trailing commas, since 4.4
permit (principal, action in [Action::"a", Action::"b",], resource,)
when { { foo: 1, bar: 3, } == context && ip("10.0.0.1",).isLoopback() };
```

**Keywords.** **(real)** grammar `RESERVED` and `VAR`, plus the policy-structure words:

```text
reserved (never identifiers):  true  false  if  then  else  in  like  has  is  __cedar
variables:                     principal  action  resource  context
policy structure (contextual): permit  forbid  when  unless
template slots:                ?principal  ?resource
schema keywords:               namespace  entity  action  type  in  appliesTo  principal  resource  context
                               tags  enum  external  attributes  Set  Long  String  Bool
schema type names that cannot be common-type names (TYPERESERVED):
                               Bool  Boolean  Entity  Extension  Long  Record  Set  String
```

`permit`, `forbid`, `when`, `unless` and the four variables are ordinary identifiers to the lexer (`CommonIdent`), so they may be attribute names (`resource.action`); they cannot be used as free variables. Annotation keys accept any identifier, including reserved words (`@if`, `@__cedar`).

### 2. Literals

```cedar
// booleans
true   false

// integers: decimal digits only; no hex, octal, separators or suffixes; type Long (64-bit signed)
0   42   9223372036854775807
-9223372036854775808          // a unary minus applied to a literal; the parser folds it
// no floating-point literals at all; see decimal("…") below

// strings: double quotes only, Rust-style escapes
"hello"   "tab\there"   "quote \" backslash \\"   "nul \0"   "\x41"   "\u{1F600}"
// documented escapes: \"  \\  \n  \r  \t  \0  \xHH  \u{1-6 hex digits}
// no raw strings, no multi-line strings, no interpolation, no single quotes

// sets: brackets, comma-separated, unordered, duplicates collapse
[1, 2, 3]   ["a"]   [User::"alice", User::"bob"]
[]                            // evaluates; does not validate (element type unknown)
[1, "two"]                    // evaluates; does not validate (heterogeneous)

// records: braces, keys are identifiers or string literals
{}   {os: "Windows", version: 11}   {"owner info": {name: "Alice", age: 18}}
// duplicate keys are a parse error (RFC 20, since 3.0)

// entity references: TypePath::"id"
User::"alice"
Action::"view"
PhotoFlash::User::"a1b2c3d4-e5f6-a1b2-c3d4-EXAMPLE11111"   // namespaced type
ExampleCo::Photos::Action::"view"                          // namespaced action
```

Extension values have no literal syntax; they are built by constructor calls on string literals (the validator requires a literal string that parses):

```cedar
ip("192.168.1.100")   ip("10.50.0.0/24")   ip("::1")   ip("1:2:3:4::/48")   // ipaddr: address or CIDR range
decimal("12345.1234")   decimal("-0.0123")       // 1+ digits, '.', 1–4 digits; range ±922337203685477.5807
datetime("2024-10-15")                           // date only
datetime("2024-10-15T11:35:00Z")                 // UTC
datetime("2024-10-15T11:35:00.000Z")             // UTC, milliseconds
datetime("2024-10-15T11:35:00+0100")             // offset ±hhmm
datetime("2024-10-15T11:35:00.000+0100")
duration("2h30m")   duration("-1d12h")   duration("1h30m45s")   duration("500ms")
// duration units, largest first, each at most once: d h m s ms
```

**(real)** rejected forms, `syntax-operators.md`:

```cedar
decimal("1234")                  //error - missing decimal
decimal("0.12345")               //error - too many fractional digits
datetime("2024-01-01T00:00:00")  //error - no timezone specified
datetime("2016-12-31T23:59:60.000Z") //error - leap second in seconds field
duration("1s1d")                 //error - invalid order
ip("127.0.0.1/8/24")             //error – invalid CIDR notation
"127.0.0.1".ip()                 //error – invalid call style
```

No null, unit, tuple, map, range, regex, byte, char or symbol literals exist. `like` patterns (§9) are string literals in which `*` is a wildcard and `\*` a literal star.

### 3. Bindings and declarations

None inside policies: no variables, `let`, constants or destructuring. The only names in scope are the four request variables, fixed per request:

```cedar
principal   // an entity
action      // an entity of type Action (or NS::Action)
resource    // an entity
context     // a record
```

Top-level declarations exist only in schemas (`entity`, `action`, `type`, `namespace`; §6, §17.3). Policies are not named in Cedar text; an id is supplied by the API, or by the CLI from an `@id("…")` annotation, otherwise `policy0`, `policy1`, … by position.

### 4. Functions

Users cannot define functions. Built-ins come in two call styles: **constructor style** `f(args)` (extension constructors only) and **method style** `x.f(args)`. Calling a method as a function or vice versa is a parse error ("`{0}` is a method, not a function"). No lambdas, partial application, pipelines, operators-as-functions or recursion.

**(real)** the complete built-in function set (from `syntax-operators.md`; names checked in `cedar-policy-core/src/extensions/*.rs`):

```cedar
// sets
s.contains(x)            // x ∈ s
s.containsAll(t)         // t ⊆ s
s.containsAny(t)         // s ∩ t ≠ ∅
s.isEmpty()              // since 4.2

// entity tags (entities only, not records), since 4.1
e.hasTag(k)              // k is any String-typed expression
e.getTag(k)

// ipaddr
ip(str)                  // constructor
a.isIpv4()   a.isIpv6()   a.isLoopback()   a.isMulticast()
a.isInRange(r1)          // a within r1
a.isInRange(r1, r2, …)   // within any; variadic stable in language 4.7 (cedar-policy 4.15.0)

// decimal
decimal(str)
d.lessThan(d2)   d.lessThanOrEqual(d2)   d.greaterThan(d2)   d.greaterThanOrEqual(d2)

// datetime and duration (language 4.3; experimental in 4.2)
datetime(str)   duration(str)
t.offset(dur)            // datetime + duration
t.durationSince(t2)      // datetime − datetime → duration
t.toDate()               // datetime truncated to midnight UTC
t.toTime()               // duration since midnight
dur.toMilliseconds()   dur.toSeconds()   dur.toMinutes()   dur.toHours()   dur.toDays()   // → Long, truncating
```

`datetime` and `duration` also support `<`, `<=`, `>`, `>=` directly; `decimal` does not (use the methods). `ipaddr` has no ordering.

### 5. Types

Policies carry no type annotations. Types appear only in schemas, which the optional validator checks policies against.

```cedarschema
// (sketch) every schema type form, Cedar schema syntax
type Everything = {
  b: Bool,                       // primitives: Bool, Long, String
  n: Long,
  s: String,
  u: User,                       // an entity type, by (qualified) name
  q: PhotoApp::Album,
  ip: ipaddr,                    // extension types: ipaddr, decimal, datetime, duration
  amt: decimal,
  at: datetime,
  ttl: duration,
  tags: Set<String>,             // homogeneous sets
  nested: { city: String, zip?: String },   // records; `?` marks an optional attribute
  alias: Address,                // a common type (alias)
  exact: __cedar::String,        // fully qualified built-in, bypassing shadowing
};
```

| Form | Exists? |
| --- | --- |
| Records, optional fields (`a?: T`) | Yes; depth subtyping only, no extra fields |
| Sets `Set<T>` | Yes, homogeneous |
| Entity types, nominal | Yes; no subtyping between entity types |
| Enumerated entity types | Yes (`enum [...]`, language 4.3) |
| Aliases (`type X = …`) | Yes ("common types"); cycles rejected |
| Unions, intersections, generics, literal types, function types, tuples, optionals as values | No |
| `True`, `False` singleton types | Internal to the validator only; not writable |
| `Action` type | All actions share one entity type `Action` per namespace |

**Name resolution** in schemas: common type > entity type > primitive/extension type; `__cedar::` forces the built-in. A namespace may not shadow an empty-namespace definition (RFC 70, 4.0).

### 6. Data type declarations

All declarations live in the schema. **(real)** `human-readable-schema.md`:

```cedarschema
entity User in [Group] {               // `in`: allowed parent types (the hierarchy)
    personalGroup: Group,
    delegate?: User,
    blocked: Set<User>,
    team: Team,
} tags String;                         // `tags T`: string-keyed tags of type T (4.1)
@doc("Only three values of EIDs are valid for entities of type `Group`.")
entity Group enum ["G1", "G2", "G3"];  // enumerated entity type: no attrs, parents or tags (4.3)
external entity Team in [Organization];   // declared, defined by another schema (4.6)
external entity Organization;
```

```cedarschema
// (sketch) the remaining entity forms
entity UserA, UserB, UserC;            // several types, one declaration
entity Album in Album;                 // single parent type without brackets; self-nesting
entity Account = { owner: User };      // optional `=` before the record
entity Doc in [Folder,] { title: String, };   // trailing commas (4.16.0 for `in [..,]`)
```

Actions, action groups and `appliesTo`. **(real)** `human-readable-schema.md`:

```cedarschema
action ViewDocument in [ReadActions, ExampleNS::Action::"Write"] appliesTo {
    principal: [User,Public],
    resource: Document,
    context: {
        network: ipaddr,
        browser: String
    }
};
external action ReadActions;
```

```cedarschema
// (sketch)
action "view photo", edit, delete appliesTo { principal: User, resource: [Photo, Album] };
action readOnly;                        // no appliesTo: an action group only, never in a request
action list in readOnly appliesTo { principal: User, resource: Album, context: Ctx };  // context may name a common type
type Ctx = { authenticated: Bool };
```

The grammar also accepts an empty `attributes {}` block after `appliesTo` on actions (`grammar.lalrpop` comment: `['attributes' '{' '}']`); it carries nothing **(unverified: purpose)**.

No classes, traits, interfaces, objects, ADTs or deriving.

### 7. Patterns

No pattern matching. The closest forms are tests:

```cedar
resource is Photo                       // entity type test
principal is User in Group::"friends"   // type test plus hierarchy test
context has role                        // attribute presence
principal has contactInfo.address.zip   // presence along a path (extended has, 4.2)
context has "owner info"                // string form for non-identifier names
resource.name like "*.jpg"              // string glob, `*` only
```

### 8. Expressions and control flow

The whole expression language: literals, the four variables, entity references, `if`, `&&`, `||`, unary and binary operators, attribute access, `has`, `like`, `is`, sets, records, built-in calls. No loops, comprehensions, blocks, `return`, `break`, `match`, `let`.

```cedar
if principal.numberOfLaptops < 5 then principal.jobLevel > 6 else false   // if-then-else, both branches same type to validate
a && b                     // short-circuit
a || b                     // short-circuit
!a
principal.manager          // attribute access
context["owner info"].name // index access: string literal only
(a)                        // grouping
```

Conditions attach to a policy, not to expressions:

```cedar
permit (principal, action == Action::"remoteAccess", resource)
when   { principal.numberOfLaptops < 5 }     // must be true
when   { principal.jobLevel > 6 }            // several clauses are conjoined
unless { principal has blocked && principal.blocked };   // must be false
```

**(real)** `syntax-operators.md` on `if` vs `&&`: "`e1 || e2` is _not_ equivalent to `if e1 then true else e2`, due to the possibility of type errors": `false || "foo"` is a type error, `if false then true else "foo"` evaluates to `"foo"`.

### 9. Operators

**(real)** precedence from `grammar.lalrpop`, loosest first:

```text
Expr     := Or | 'if' Expr 'then' Expr 'else' Expr
Or       := And {'||' And}
And      := Relation {'&&' Relation}
Relation := Add [RelOp Add] | Add 'has' (IDENT{'.'IDENT} | STR) | Add 'like' PAT | Add 'is' Path ['in' Add]
RelOp    := '<' | '<=' | '>=' | '>' | '!=' | '==' | 'in'
Add      := Mult {('+' | '-') Mult}
Mult     := Unary {'*' Unary}
Unary    := ['!' | '-']{1..4} Member          // at most four repeats: "too many occurrences"
Member   := Primary {'.' IDENT ['(' args ')'] | '[' STR ']'}
```

| Level (tight → loose) | Operators | Operand types | Assoc. |
| --- | --- | --- | --- |
| 1 | `.attr`, `["attr"]`, `.method(…)` | entity/record; per method | left |
| 2 | `!`, unary `-` | Bool; Long | prefix, ≤ 4 |
| 3 | `*` | Long × Long (general multiplication since 3.2) | left |
| 4 | `+`, `-` | Long | left |
| 5 | `==` `!=` | any | none |
| 5 | `<` `<=` `>` `>=` | Long, datetime, duration | none |
| 5 | `in` | entity in entity or set of entities | none |
| 5 | `has`, `like`, `is … [in …]` | see §7 | none |
| 6 | `&&` | Bool, short-circuit | left |
| 7 | `\|\|` | Bool, short-circuit | left |
| 8 | `if … then … else …` | Bool guard | right (nests) |

Relational operators do not chain: `a < b < c` is a parse error ("multiple relational operators (>, ==, in, etc.) must be used with parentheses to make ordering explicit"). These tokens lex but are refused with a message: `/` ("division is not supported"), `%` ("remainder/modulo is not supported"), `=` ("'=' is not a valid operator in Cedar"), and 4.16.0 suggests `&&`/`||` for `and`, `or`, `&`, `|`. Arithmetic overflow is a run-time error. There are no user-defined operators.

**(real)** `in`, `==` and `like` examples, `syntax-operators.md`:

```cedar
User::"bob" in [Group::"janefriends", Group::"joefriends"]  // in any of; does not short-circuit
Stranger::"jimmy" in Stranger::"jimmy"        //true by reflexivity.
[1, 2, 40] == [1, 40, 2]                      //true
User::"alice" == Admin::"alice"               //false -- entities of two different types //Validates
5 == "5"                                      //false -- operands have two different types //Doesn't validate
"ham and eggs" like "*ham*"                   //true
"string*with*stars" like "string\*with\*stars" //true
```

### 10. Errors

No `throw`, `try`, `catch`, `finally`, assertions or result sugar. An expression evaluates to a value or to one of six errors (`Cedar/Spec/Value.lean`): `entityDoesNotExist`, `attrDoesNotExist`, `tagDoesNotExist`, `typeError`, `arithBoundsError`, `extensionError`. A policy whose condition errors is skipped and its id listed in the response's errors. Guarding is done with short-circuit operators:

```cedar
principal has manager && principal.manager == User::"kirk"
!(principal has age) || principal.age < 21
resource.hasTag("level") && resource.getTag("level") > 4
```

### 11. Effects, async and concurrency

None. Evaluation is pure and terminating; there is no clock (the current time is passed in `context`), no randomness and no I/O ([effects](effects.md)).

### 12. Ownership and memory syntax

None ([memory](memory.md)).

### 13. Modules and visibility

No modules, imports, exports or visibility. Namespaces qualify names:

```cedar
// in policies: always fully qualified
permit (principal is PhotoFlash::User, action == PhotoFlash::Action::"viewPhoto", resource);
```

```cedarschema
// in schemas: one block per namespace; names inside are relative
@doc("the photo app")
namespace PhotoFlash {
  entity User;
  action viewPhoto appliesTo { principal: User, resource: Photo };
}
entity Global;                          // empty namespace: no block
```

Schemas compose by **linking** (language 4.6): a schema may declare `external entity T;` or `external action a;` and is linked with one that defines it. A partial schema validates requests and entities but cannot validate policies.

**(real)** `schema-linking.md`, two schemas that resolve each other:

```cedarschema
// Documents schema
external entity User;
entity Document {
    owner: User,
};
```

```cedarschema
// Users schema
external entity Document;
entity User {
    lastRead: Document,
};
```

### 14. Metaprogramming syntax

Two forms. **Annotations** are uninterpreted metadata before a policy or schema declaration; **templates** are policies with slots (§17.2). No macros, quoting, compile-time evaluation or reflection.

```cedar
// (real) syntax-policy.md
@advice("My advice")
@id("My ID")
@shadow_mode              // value omitted = "" (language 4.1)
permit (
    ...
);
```

```text
Annotation := '@' ANYIDENT ['(' STR ')']      // policies: only before the effect; a key may appear once
```

```cedarschema
// (sketch) schema annotations, language 4.2 (RFC 48): namespaces, entity types, actions, common types, attributes
@doc("this is a Foo") namespace Foo {
  @doc("user entity") entity User { @doc("display name") name: String };
  @doc("B is a record") type B = { a: Long };
  @doc("view document") action view appliesTo { principal: User, resource: User };
}
```

The empty namespace cannot be annotated. `@id` has meaning only to the CLI.

### 15. Specification and proof syntax

None in the language; policies are themselves the specification. Validation, level validation and symbolic analysis are run by tools over policies and schemas ([verification](verification.md)). Tests are JSON (§17.8).

### 16. Foreign interface

None. Extension types and functions (§4) are implemented inside the engine; there is no user-facing extension mechanism. Hosts call Cedar through the Rust crate, Wasm (`@cedar-policy/cedar-wasm`), Java bindings, or the Go port ([runtime](runtime.md#5-bindings-and-other-implementations)).

### 17. Language-specific forms

#### 17.1 Policies

**(real)** grammar, `syntax-grammar.md`:

```text
Policy    ::= {Annotation} Effect '(' Scope ')' {Conditions} ';'
Effect    ::= 'permit' | 'forbid'
Scope     ::= Principal ',' Action ',' Resource
Principal ::= 'principal' [(['is' PATH] ['in' (Entity | '?principal')]) | ('==' (Entity | '?principal'))]
Action    ::= 'action' [( '==' Entity | 'in' ('[' EntList ']' | Entity) )]
Resource  ::= 'resource' [(['is' PATH] ['in' (Entity | '?resource')]) | ('==' (Entity | '?resource'))]
Condition ::= ('when' | 'unless') '{' Expr '}'
```

```cedar
// (sketch) every scope shape
permit (principal, action, resource);                         // unconstrained
permit (principal == User::"alice", action == Action::"view", resource == Photo::"a.jpg");
permit (principal in Group::"g", action in Action::"readOnly", resource in Album::"x");
permit (principal is User, action in [Action::"a", Action::"b"], resource is Photo);
permit (principal is User in Group::"g", action, resource is Photo in Album::"x");
forbid (principal, action, resource) unless { context.mfa };
```

Scope rules enforced at parse time: the three variables appear in order, `is` cannot appear on `action`, `is` cannot combine with `==`, `is` must come before `in`, a condition body cannot be empty, and the scope takes only entity literals or slots on the right (no attributes, no expressions).

#### 17.2 Templates and template-linked policies

```cedar
// (real) templates.md
permit (
  principal in ?principal,
  action in [Action::"view", Action::"comment"],
  resource in ?resource
)
unless {
  resource.tag =="private"
};
```

Slots may appear only in the scope, only on the right of `==` or `in` (including `is T in ?slot`), and not in conditions ("found template slot … in a `when` clause"). Linking is an API call, not syntax; in JSON it is a `templateLinks` entry (§17.6).

#### 17.3 Schemas, Cedar format

**(real)** grammar, `human-readable-schema-grammar.md`:

```text
Schema    := {Namespace}
Namespace := (Annotations 'namespace' Path '{' {Decl} '}') | Decl
Decl      := Entity | Action | TypeDecl
Entity    := Annotations 'entity' Idents ['in' EntOrTyps] [['='] RecType] ['tags' Type] ';'
           | Annotations 'entity' Idents 'enum' '[' STR {',' STR} ']' ';'
           | Annotations 'external' 'entity' Idents ['in' EntOrTyps] ';'
Action    := Annotations 'action' Names ['in' RefOrRefs] [AppliesTo] ';'
           | Annotations 'external' 'action' Names ['in' RefOrRefs] ';'
TypeDecl  := Annotations 'type' TYPENAME '=' Type ';'
Type      := Path | SetType | RecType
SetType   := 'Set' '<' Type '>'
RecType   := '{' [AttrDecls] '}'
AttrDecls := Annotations Name ['?'] ':' Type [',' | ',' AttrDecls]
AppliesTo := 'appliesTo' '{' AppDecls '}'
AppDecls  := ('principal' | 'resource') ':' EntOrTyps [',' | ',' AppDecls]
           | 'context' ':' (Path | RecType) [',' | ',' AppDecls]
Ref       := Path '::' STR | Name
RefOrRefs := Ref | '[' Refs ']'
EntOrTyps := EntType | '[' [EntTypes] ']'
Name      := IDENT | STR
```

Action names are identifiers or strings (`action "view photo"`); a parent action in another namespace is written as an entity reference (`ExampleNS::Action::"Write"`). Without `appliesTo` an action applies to nothing; with it, `principal` and `resource` are required, `context` defaults to `{}`.

#### 17.4 Schemas, JSON format

**(sketch)** every key, following `json-schema.md` and `json-schema-grammar.md`:

```json
{
  "PhotoFlash": {
    "annotations": { "doc": "the photo app" },
    "commonTypes": {
      "Ctx": { "type": "Record", "attributes": { "authenticated": { "type": "Boolean" } } }
    },
    "entityTypes": {
      "User": {
        "memberOfTypes": ["UserGroup"],
        "shape": {
          "type": "Record",
          "attributes": {
            "department": { "type": "String" },
            "jobLevel":   { "type": "Long", "required": false },
            "manager":    { "type": "Entity", "name": "User" },
            "home":       { "type": "Extension", "name": "ipaddr" },
            "groups":     { "type": "Set", "element": { "type": "Entity", "name": "UserGroup" } },
            "ctx":        { "type": "Ctx" },
            "either":     { "type": "EntityOrCommon", "name": "Ctx" }
          }
        },
        "tags": { "type": "String" },
        "annotations": { "doc": "a user" }
      },
      "UserGroup": {},
      "Group": { "enum": ["G1", "G2", "G3"] },
      "Team":  { "external": true, "memberOfTypes": ["UserGroup"] }
    },
    "actions": {
      "read": { "appliesTo": { "principalTypes": [], "resourceTypes": [] } },
      "viewPhoto": {
        "memberOf": [ { "id": "read" }, { "id": "write", "type": "Other::Action" } ],
        "appliesTo": {
          "principalTypes": ["User"],
          "resourceTypes": ["Photo"],
          "context": { "type": "Ctx" }
        }
      }
    }
  },
  "": { "entityTypes": { "Photo": {} }, "actions": {} }
}
```

The top-level key is the namespace (`""` for none). Type tags: `"Long"`, `"String"`, `"Boolean"` (alias `"Bool"`), `"Set"` + `element`, `"Record"` + `attributes`, `"Entity"` + `name`, `"Extension"` + `name`, `"EntityOrCommon"` + `name` (4.0), or a common type's name directly. Attributes are required unless `"required": false`. `"external": true` is the JSON spelling of `external` (4.6; checked in `validator/json_schema.rs`); its use on actions in JSON is **(unverified)**. `cedar translate-schema` converts between the two formats, dropping comments.

#### 17.5 Entities and context JSON

**(real)** `entities-syntax.md`:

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
    },
    {
        "uid": { "type": "User", "id": "ahmad"},
        "attrs" : {
            "department": "HardwareEngineering",
            "jobLevel": 4,
            "manager": { "__entity": { "type": "User", "id": "alice" } }
        },
        "parents": []
    }
]
```

Mapping: JSON string → `String`, integer → `Long`, boolean → `Bool`, array → `Set`, object → `Record`. Escapes: `{"__entity": {"type", "id"}}` for entity references, `{"__extn": {"fn", "arg"}}` for extension values. Optional `"tags": { … }` uses the `attrs` format (4.1). With a schema ("schema-based parsing") the escapes may be dropped: `"manager": {"type": "User", "id": "78EF12"}`, `"home_ip": "222.222.222.101"`. Entity type strings must be normalized (no whitespace or comments). Context is one JSON object in the `attrs` format:

```json
{ "sourceIp": "10.0.1.101", "authnMfa": true }
```

#### 17.6 Policies and policy sets as JSON

**(real)** abridged from `json-format.md`: a policy set with a static policy, a template and a link.

```json
{
    "staticPolicies": {
        "policy0": {
            "effect": "permit",
            "principal": { "op": "==", "entity": { "type": "User", "id": "12UA45" } },
            "action":    { "op": "==", "entity": { "type": "Action", "id": "view" } },
            "resource":  { "op": "in", "entity": { "type": "Folder", "id": "abc" } },
            "conditions": []
        }
    },
    "templates": {
        "template0": {
            "effect": "forbid",
            "principal": { "op": "==", "entity": { "type": "User", "id": "12UA45" } },
            "action":    { "op": "==", "entity": { "type": "Action", "id": "view" } },
            "resource":  { "op": "in", "slot": "?resource" },
            "conditions": []
        }
    },
    "templateLinks": [
        { "templateId": "template0", "newId": "policy1",
          "values": { "?resource": { "type": "Folder", "id": "def" } } }
    ]
}
```

Scope `op` values: `"All"`, `"=="`, `"in"` (`entity`, `entities` for actions, or `slot`), `"is"` (`entity_type`, optional `in`). Conditions are `{ "kind": "when" | "unless", "body": JsonExpr }`; `"annotations": { "k": "v" }` sits beside them.

**(sketch)** every JsonExpr node, keys from `json-format.md`:

```json
{ "Value": 1 }                                     // literal; entities as {"__entity": …}
{ "Var": "principal" }                             // principal | action | resource | context
{ "Slot": "?principal" }
{ "!": { "arg": E } }   { "neg": { "arg": E } }   { "isEmpty": { "arg": E } }
{ "==": { "left": E, "right": E } }                // also != in < <= > >= && || + - * contains containsAll containsAny hasTag getTag
{ ".": { "left": E, "attr": "name" } }
{ "has": { "left": E, "attr": "a" } }              // or "attr": ["a", "b", "c"] for e has a.b.c (language 4.5)
{ "is": { "left": E, "entity_type": "User", "in": E } }
{ "like": { "left": E, "pattern": [ { "Literal": "/home/" }, "Wildcard", { "Literal": ".txt" } ] } }
{ "if-then-else": { "if": E, "then": E, "else": E } }
{ "Set": [E, E] }
{ "Record": { "k": E } }
{ "decimal": [ { "Value": "10.0" } ] }             // any other key: extension function; methods take the receiver first
{ "isInRange": [ E_receiver, E_range ] }
```

`cedar translate-policy` converts Cedar text to this form ("except comments").

#### 17.7 Requests

**(real)** `cedar-policy-cli/sample-data/tiny_sandboxes/sample2/request.json`:

```json
{
  "principal": "User::\"bob\"",
  "action": "Action::\"view\"",
  "resource": "Photo::\"VacationPhoto94.jpg\"",
  "context": { }
}
```

A response is a decision (`Allow`/`Deny`), the determining policy ids, and the erroring policy ids with their errors.

#### 17.8 Test files

**(real)** shape of `tests-combined.json` for `cedar run-tests` (abridged):

```json
[
  {
    "request": { "principal": "User::\"bob\"", "action": "Action::\"edit\"",
                 "resource": "Photo::\"BAA\"", "context": {} },
    "entities": [ { "uid": { "type": "User", "id": "bob" }, "attrs": {}, "parents": [] } ],
    "decision": "allow",
    "reason": ["policy0"],
    "num_errors": 0
  }
]
```

### 18. A complete file

**(sketch)**: a document-sharing app. Schema first, then policies; every form used is from the references above.

```cedarschema
// docs.cedarschema
namespace Docs {
  type Network = { ip: ipaddr, vpn?: Bool };

  entity Org;
  entity Team in [Team, Org];
  entity User in [Team, Org] { clearance: Long, email: String, manager?: User } tags String;
  entity Folder in [Folder] { owner: User, isPublic: Bool };
  entity Document in [Folder] {
    owner: User,
    classification: Long,
    expires?: datetime,
  };
  entity Region enum ["eu", "us"];

  action read, comment appliesTo {
    principal: [User], resource: [Document, Folder],
    context: { now: datetime, net: Network }
  };
  action write in [read] appliesTo {
    principal: User, resource: Document,
    context: { now: datetime, net: Network }
  };
  action share appliesTo { principal: User, resource: Document };
}
```

```cedar
// docs.cedar
@id("owner-full-access")
permit (principal, action, resource is Docs::Document)
when { resource.owner == principal };

@id("public-folders-readable")
permit (
  principal is Docs::User,
  action in [Docs::Action::"read", Docs::Action::"comment"],
  resource in Docs::Folder::"public"
)
when { resource is Docs::Folder && resource.isPublic };

@id("team-share")                       // template: linked per (team, folder)
permit (principal in ?principal, action == Docs::Action::"read", resource in ?resource);

@id("clearance")
forbid (principal is Docs::User, action, resource is Docs::Document)
when { principal.clearance < resource.classification };

@id("expired")
forbid (principal, action, resource is Docs::Document)
when {
  context has now &&                     // `share` has no context; guard keeps it validating
  resource has expires &&
  context.now >= resource.expires.offset(duration("-1h"))
};

@id("corp-network-only")
@severity("high")
forbid (principal, action == Docs::Action::"write", resource)
unless {
  context.net.ip.isInRange(ip("10.0.0.0/8"), ip("192.168.0.0/16")) ||
  (context.net has vpn && context.net.vpn)
};

@id("email-domain")
forbid (principal is Docs::User, action == Docs::Action::"share", resource)
unless {
  principal.email like "*@example.com" &&
  (principal.hasTag("department") && principal.getTag("department") != "contractors")
};
```

### 19. Syntax that changed recently or is unstable

| Change | Language version (SDK) | Note |
| --- | --- | --- |
| Trailing commas in schema bracket lists (`in [A, B,]`, `enum [..,]`) | (4.16.0) | RFC 71 finished for schemas |
| Variadic `isInRange(r1, r2, …)` stable | 4.7 (4.15.0) | was feature `variadic-is-in-range` |
| `external entity` / `external action`, schema linking | 4.6 (4.14.0) | RFC 116 |
| JSON `has` with `attr` as an array | 4.5 (4.10.0; converter changed in 4.13.0) | starred: language-breaking |
| Trailing commas in policies | 4.4 (4.5.0) | RFC 71 |
| Enumerated entity types; `datetime`/`duration` stable | 4.3 (4.4.0) | RFC 53, RFC 80 |
| `isEmpty()`; extended `has a.b.c`; schema annotations | 4.2 (4.3.0) | RFC 62, RFC 48 |
| Entity tags (`tags T`, `hasTag`, `getTag`); `@key` without value | 4.1 (4.2.0) | RFC 82 |
| `__cedar` reserved; "unspecified" entities removed (`appliesTo` required to apply); no empty-namespace shadowing; `EntityOrCommon` | 4.0 (4.0.0) | RFC 52, 55, 70 |
| JSON policy-set format | 3.4 | |
| Cedar (non-JSON) schema syntax | 3.1 | RFC 24 |
| General multiplication (`e * e`, previously only by a constant) | 3.2 | RFC 57 |
| `is` operator; strict validation; duplicate record keys rejected | 3.0 | RFC 5, 19, 20 |

Proposed, not in the language: an entity-data text syntax (RFC 104; the grammar already parses `Type::{ k: lit }` and rejects it as "invalid entity literal"), more-than-four-digit years in `datetime` (RFC 110), template slots beyond `?principal`/`?resource` (lexed as `OTHER_SLOT`, rejected). Rejected: `any?`/`all?` set quantifiers (archived RFC 21). Experimental features that add API but no syntax: `tpe`, `partial-eval`, `permissive-validate`, `partial-validate`, `protobufs`, `analyze` (`cedar symcc`).

---

## Part B: AWS IAM JSON policy grammar (contrast)

IAM's language is JSON with string conventions inside it. Abridged to the sections that apply.

### B1. Lexical structure and literals

Plain JSON (RFC 7159): no comments, no trailing commas. A single-element array may be written as the bare value. Keys are case-sensitive element names; condition key *names* are case-insensitive (`aws:CurrentTime` = `AWS:currenttime`). Values are strings; numbers and booleans may be quoted or not. Inside strings: wildcards `*` (any run) and `?` (one character) in `Action`, `Resource` and `*Like`/`Arn*` values; policy variables `${key}`, `${key, 'default'}`, and the escapes `${*}`, `${?}`, `${$}`.

### B2. Grammar

**(real)** IAM User Guide, "Grammar of the IAM JSON policy language":

```text
policy  = {
     <version_block?>,
     <id_block?>,
     <statement_block>
}
<version_block> = "Version" : ("2008-10-17" | "2012-10-17")
<id_block> = "Id" : <policy_id_string>
<statement_block> = "Statement" : [ <statement>, <statement>, ... ]
<statement> = {
    <sid_block?>,
    <principal_block?>,
    <effect_block>,
    <action_block>,
    <resource_block>,
    <condition_block?>
}
<sid_block> = "Sid" : <sid_string>
<effect_block> = "Effect" : ("Allow" | "Deny")
<principal_block> = ("Principal" | "NotPrincipal") : ("*" | <principal_map>)
<principal_map> = { <principal_map_entry>, <principal_map_entry>, ... }
<principal_map_entry> = ("AWS" | "Federated" | "Service" | "CanonicalUser") :
    [<principal_id_string>, <principal_id_string>, ...]
<action_block> = ("Action" | "NotAction") :
    ("*" | <action_string> | [<action_string>, <action_string>, ...])
<resource_block> = ("Resource" | "NotResource") :
    ("*" | <resource_string> | [<resource_string>, <resource_string>, ...])
<condition_block> = "Condition" : { <condition_map> }
<condition_map> = {
  <condition_type_string> : { <condition_key_string> : <condition_value_list> },
  <condition_type_string> : { <condition_key_string> : <condition_value_list> }, ...
}
<condition_value_list> = [<condition_value>, <condition_value>, ...]
```

Notes from the same page: blocks may appear in any order; a key may not repeat; `Principal` is required in resource-based and trust policies and forbidden in identity-based ones; `Id` is not allowed in identity-based policies; policy variables need `"Version": "2012-10-17"` (otherwise `${…}` is literal text).

### B3. Strings with structure

```json
"Action": "s3:GetObject"                          // service:Action
"Action": ["s3:Get*", "s3:List*"]                 // wildcards
"NotAction": "iam:*"                              // complement
"Resource": "arn:aws:s3:::amzn-s3-demo-bucket/*"  // ARN: arn:partition:service:region:account:resource
"Resource": "arn:aws:sqs"                         // incomplete ARN = arn:aws:sqs:*:*:* (identity policies only)
"Principal": { "AWS": "arn:aws:iam::123456789012:root", "Service": "sns.amazonaws.com" }
"Principal": "*"                                  // everyone, including anonymous
"Resource": "arn:aws:s3:::bucket-${aws:PrincipalTag/team, 'company-wide'}"   // variable with default
```

Variables may appear only in the resource part of an ARN (after the fifth colon) and in string and ARN condition values.

### B4. Conditions: the operator set

**(real)** operator names from "Condition operators":

```text
String   StringEquals  StringNotEquals  StringEqualsIgnoreCase  StringNotEqualsIgnoreCase  StringLike  StringNotLike
Numeric  NumericEquals  NumericNotEquals  NumericLessThan  NumericLessThanEquals  NumericGreaterThan  NumericGreaterThanEquals
Date     DateEquals  DateNotEquals  DateLessThan  DateLessThanEquals  DateGreaterThan  DateGreaterThanEquals
Boolean  Bool
Binary   BinaryEquals                         // base-64 value
IP       IpAddress  NotIpAddress              // CIDR; bare address = /32
ARN      ArnEquals  ArnLike  ArnNotEquals  ArnNotLike
Null     Null                                 // "true" = key absent
suffix   …IfExists                            // any operator except Null: absent key ⇒ condition true
prefix   ForAllValues:…  ForAnyValue:…        // multivalued keys (String, Bool, ARN operators documented)
```

```json
// (real) "Condition operators", IfExists
"Condition": {
  "StringLikeIfExists": { "ec2:InstanceType": ["t1.*", "t2.*", "m3.*"] }
}
```

Combination (from the IAM Condition element page, not re-read here): operators in one `Condition` are ANDed, keys within an operator are ANDed, values in a key's list are ORed **(unverified for this release)**. A key absent from the request makes positive operators false and negated ones (`StringNotLike`, `ArnNotLike`) true; `ForAllValues` is true on an absent key.

### B5. Side by side

```cedar
// Cedar (sketch)
forbid (principal, action == Action::"ReplicateObject", resource in Bucket::"amzn-s3-demo-bucket")
unless { context.secureTransport };
```

```json
// IAM (real), "Condition operators", Boolean example
{
  "Sid": "BooleanExample",
  "Action": "s3:ReplicateObject",
  "Effect": "Deny",
  "Resource": ["arn:aws:s3:::amzn-s3-demo-bucket", "arn:aws:s3:::amzn-s3-demo-bucket/*"],
  "Condition": { "Bool": { "aws:SecureTransport": "false" } }
}
```

| | Cedar | IAM |
| --- | --- | --- |
| Container | Text grammar + JSON AST | JSON document |
| Rule | `permit`/`forbid` with scope + conditions | `Allow`/`Deny` statement |
| Identities | Typed entity refs; `in` over a DAG | ARN strings with `*`/`?` |
| Conditions | Expressions (`&&`, `if`, arithmetic, methods) | Fixed operator × key × value-list table |
| Missing data | Error, policy skipped; guard with `has` | Operator-specific rules, `IfExists`, `Null` |
| Variables | `principal`, `action`, `resource`, `context` | `${aws:…}` substitution in strings |
| Types | Schema + validator | Condition-key types in the Service Authorization Reference; no checker |

See [aws-iam](aws-iam.md#2-the-policy-language) for semantics and evaluation logic.

---

## Sources

Cedar (read 2026-12-20; repository snapshots from the earlier research, not built or run):

- Policy grammar: https://docs.cedarpolicy.com/policies/syntax-grammar.html (`cedar-docs/docs/collections/_policies/syntax-grammar.md` at `e9c3f7b`); policy basics, data types, operators, entities, templates, JSON format: `_policies/{syntax-policy,syntax-datatypes,syntax-operators,syntax-entity,templates,json-format}.md`
- Schema: `_schema/{human-readable-schema,human-readable-schema-grammar,json-schema,json-schema-grammar,schema-linking}.md`
- Entities and context: `_auth/entities-syntax.md`; language version history: `_other/doc-history.md`
- Implementation: `cedar` at `37a8eb4`: `cedar-policy-core/src/parser/grammar.lalrpop`, `parser/err.rs`, `parser/cst_to_ast.rs`, `validator/cedar_schema/grammar.lalrpop`, `validator/json_schema.rs`, `extensions/{ipaddr,decimal,datetime}.rs`, `cedar-policy/CHANGELOG.md`, `cedar-policy-cli/src/command/symcc.rs`, `cedar-policy-cli/sample-data/`
- RFCs: 0071 (trailing commas), 0104 (entity data syntax, pending), 0110 (pending); archived 0021
- Examples: `cedar-examples/tinytodo`, `cedar-examples/cedar-example-use-cases/streaming_service`

AWS IAM (fetched 2026-12-20):

- Grammar: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_grammar.html
- Condition operators: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_elements_condition_operators.html
- Policy variables: https://docs.aws.amazon.com/IAM/latest/UserGuide/reference_policies_variables.html

Not verified: the purpose of the schema grammar's empty `attributes {}` block on actions; `"external": true` on JSON actions; the IAM AND/OR combination rule for multiple operators, keys and values (from the Condition element page, not fetched this session).
