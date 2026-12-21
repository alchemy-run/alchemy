# Unison: metaprogramming

How Unison computes over types, derives code, and treats code as data. Back to [overview](overview.md). Records, GADTs and structural types are on [type-system](type-system.md); the Cloud deploy artifact that uses this API on [runtime](runtime.md#cloud-deploy-artifact); transcripts and the MCP server on [tooling](tooling.md).

Unison has almost nothing at the **type level** (no type-level computation, no deriving, no macros), and a great deal at the **value level**. Every runtime value, closure and continuation can be turned into a `Value`, hashed, serialized, shipped and reloaded. Every definition is reachable as a `Link.Term` and its compiled `Code`. Documentation is a data type whose leaves are live terms. The codebase manager is itself a metaprogram over a database of syntax trees, and since 2.0 that metaprogram is exposed to agents. Structured metaprogramming *inside* the language (quotes, splices, typecheck-and-store) exists only as an unmerged prototype (PR #6251), and partial evaluation (`specialize`) is on trunk but unreleased.

Status (Dec 2026): base `@unison/base` 8.3.1, cloud `@unison/cloud` 27.3.1, UCM 2.0.2. Code marked *(sketch)* was not run or found verbatim in a source.

---

## 1. Type level

### No type-level computation

Types are not values, and there are no type families, type-level literals, conditional types or type operators. What exists is higher-rank inference with higher-kinded parameters, abilities, GADTs (1.5) and records with rows (2.0) ([type-system](type-system.md)).

```unison
unique type Functor f = Functor (forall a b. (a -> b) -> f a -> f b)   -- higher-kinded + rank-2 field
fmapWith : Functor f -> (a -> b) -> f a -> f b
fmapWith inst g x = match inst with Functor.Functor m -> m g x
```

(From the `meta-derive-functor-nested.md` transcript in PR #6251.) There is no way to write `Partial<R>`, `Getters<R>` or `"arn:" ++ bucket` as a type, so all of [§6.2](../../design.md#62-type-level-computation) is out of reach. GADT index refinement is the closest Unison gets to computing with types ([type-system](type-system.md#4-gadts-15)).

### Rows: one mapped-type operation

A record setter may change a field's type (`{x: 5}@{x: Nat.toText @x}`, `setName : {name: Text | r} -> v -> {name: v | r}`, see [type-system](type-system.md#3-anonymous-records-with-rows-20)). That is the one "mapped type" operation Unison has, and it works on one named field at a time.

### What rows cannot express

Rows name fields; they cannot be iterated, mapped, filtered or reflected. There is no `keyof`, no "every field becomes `Optional`", no field deletion operator, and no way to get a row's labels at the type or term level.

```unison
-- none of these exist (sketch of what is missing)
Partial : Row -> Row
keys    : {| r} -> [Text]
omit    : {name: a | r} -> {| r}
```

Records of different shapes cannot be compared directly: `{a: 1, b: 2} Universal.== {a: 1}` is a type error. Wrapping both in `Any` erases the types, and then they compare by sorted field-name lists first.

### Structural vs unique as "derived structural types"

A `structural` type *is* its shape ([type-system](type-system.md#structural-vs-unique)), and anonymous records are always structural. This gives TypeScript-style structural identity for data, but not structural *derivation* (computing one type from another). Literal types do not exist ([type-system](type-system.md#6-what-is-missing)).

---

## 2. Derived behavior: universal builtins instead of deriving

### No deriving, no typeclasses

There is no `deriving`, no instance resolution and no macro system to write one. Behavior that other languages derive per type is either **universal** (one builtin works on every value by walking its runtime representation) or **hand-written** (codecs, pretty-printers, per-type equality).

| Capability | How Unison provides it | Per type? |
| --- | --- | --- |
| Equality | `Universal.==` (shown as `===`), structural on the runtime representation | No |
| Ordering | `Universal.compare : a -> a -> Int`, `Universal.ordering : a -> a -> Ordering` | No |
| Fast hash | `murmurHash : a -> Nat` (untyped), `murmurHashTyped` (mixes in type refs) | No |
| Crypto hash | `crypto.hash : HashAlgorithm -> a -> Bytes`, including functions | No |
| Binary encoding | `Value.value` + `Value.serialize`, including closures | No |
| JSON | `@unison/json` `Decoder` combinators, written by hand | Yes |
| Pretty-printing | `Debug.toText` (decompiler, text), `Doc` renderers | No |
| Semantic equality | Hand-written: `Set.==`, `data.Map.==`, `time.LocalDate.ordering` | Yes |
| Record accessors | Generated only by the deprecated `type P = { a : Nat }` form | Codegen at declaration |

### Universal equality, ordering and hashing

The universals compare and hash the bits of the runtime value, so they are total, free and occasionally wrong. Base documents the trap itself: two equal sets with different tree shapes are not `===`.

```unison
Set.fromList [0, 1, 2, 3] === Set.fromList [3, 1, 2, 0]      -- false: different trees
Set.fromList [0, 1, 2, 3] Set.== Set.fromList [3, 1, 2, 0]   -- true: hand-written set equality

murmurHash (Some 1)        -- 1217198852676103838
murmurHash (Right 1)       -- 1217198852676103838: same constructor index, same payload
murmurHashTyped (Some 1)   -- 15033972586146065812: constructor's type reference mixed in
```

`murmurHashTyped` (the builtin `Universal.murmurHash`) hashes the value's hash-serialization, in which each data constructor carries its type's reference, so runtime values have nominal type tags but not type arguments. Records order by field name, "not by the order the names happened to be interned, which would make the result depend on unrelated compilation history."

### Cloud storage leans on the universals

`OrderedTable` keys are compared with `Universal.ordering` and values need no codec, which is why typed durable storage costs nothing to write ([effects](effects.md#typed-durable-storage)). Base ships a rewrite rule, `Universal.ordering.rewriteToCompare`, to move code off it.

```unison
OrderedTable.named db "postsByAuthor" Universal.ordering   -- any key type, no Ord instance
```

### Hand-written codecs

JSON is the one place users pay for the missing deriving. `@unison/json` decoders are combinators run in a `Decoder` ability, one per type.

```unison
catch do run (array float) "[1.0,2.0,3.0,4.0]"           -- Right [1.0, 2.0, 3.0, 4.0]
tryRun (array6 nat text Decoder.null boolean float unparsed) j
tryRun (object.at "b" (array nat)) jt
```

### Implicits and derivers: prototypes only

Two 2026 PRs by Rúnar Bjarnason sketch the missing layer, neither merged. PR #6238 adds Scala-3-style `class`/`given`/`=>` implicits where **the resolved dictionary is baked into the caller's hash**, so adding an instance later can never change an existing program. PR #6251 builds derivers on top of it ([section 6](#6-structured-metaprogramming-the-pr-6251-prototype)).

```unison
class Show s = { show : s -> Text }
given Show.nat : Show Nat = Show Nat.toText
given Show.list : forall a. Show a => Show [a] =
  Show (xs -> "[" ++ textJoin ", " (List.map Show.show xs) ++ "]")
foo = Show.show [1, 2, 3]      -- "[1, 2, 3]"; dependencies foo lists Show.nat and Show.list
```

Its principles: givens are sugar for ordinary parameters, the namespace is the instance set (no orphans, no global registry), and "givenness" is namespace metadata, so marking a definition `given` does not rehash it.

---

## 3. Code as data at runtime

This is Unison's strength. Four builtin types in base's `reflection` namespace carry it.

| Type | What it is | Made by |
| --- | --- | --- |
| `Link.Term` | A term's hash (`#x`, `#x.n`, `##Builtin`) as a value | `termLink f` |
| `Link.Type` | A type's hash as a value | `typeLink Optional` |
| `Code` | The compiled form of one **named** definition | `Code.lookup : Link.Term ->{IO} Optional Code` |
| `Value` | The serializable form of **any** runtime value, closures included | `Value.value : a -> Value` |

### Links: hashes as values

`termLink` and `typeLink` are syntax that resolve a name to its hash at typecheck time, so a link survives renames. `Link = Term Link.Term | Type Link.Type` unifies them.

```unison
Term.toText (termLink List.map)   -- "#00o0k2eg4ul27bg6e6p9hesron1mj9cb8knts18899umv9g9k0ahg"
fDeps : [Link.Term]
fDeps = Value.dependencies (Value.value f)
```

### The `Value` API

`Value.value` reflects anything into a `Value`; `Value.serialize` writes bytes in a versioned format; `Value.load` reifies it back, or returns the links the local runtime is missing. The docs frame it as the substrate "for implementing new storage layers or distributed execution protocols."

```unison
value              : a -> Value
Value.dependencies : Value -> [Link.Term]
Value.serialize    : Nat -> Value -> Bytes          -- format version 4 or 5
Value.deserialize  : Bytes ->{Exception} Value
load               : Value ->{IO} Either [Link.Term] a

roundtrip : x ->{IO, Exception} Either [Link.Term] x
roundtrip x = load (Value.deserialize (Value.serialize 5 (value x)))
```

Format 4 writes each hash where it occurs; format 5 prefixes a reference table and numbers into it. For `List.fill 50 (0, 0)`: 11 857 bytes in v4 (269 zlibbed), 1 043 in v5 (176 zlibbed). Old formats stay producible "via their existing version numbers." Sharing is not preserved (issue #3449, [runtime](runtime.md#serialization-of-values-and-closures)).

### The `Code` API and the code cache

`Code` exists only for definitions in the codebase; `Value` covers anything, including local closures. `cache_` loads code into the runtime's **code cache**, a runtime-only map from hash to compiled code, initially holding the program's transitive dependencies.

```unison
Code.lookup        : Link.Term ->{IO} Optional Code
Code.dependencies  : Code -> [Link.Term]            -- immediate, may include itself
Code.serialize     : Nat -> Code -> Bytes           -- format 3 or 4
Code.deserialize   : Bytes ->{Exception} Code
Code.isMissing     : Link.Term ->{IO} Boolean
cache_             : [(Link.Term, Code)] ->{IO} [Link.Term]    -- [] means loaded
Code.validateLinks : [(Link.Term, Code)] ->{Exception} Either [Link.Term] [Link.Term]
```

`validateLinks` recomputes hashes: `Left missing` when a mutually recursive group is incomplete, `Right mismatched` when code does not hash to its claimed link. The `codeops` transcript checks both, rejecting groups with a member dropped or with links swapped.

### The receive loop

`load` and `cache_` fail with the missing links instead of throwing, so a receiver can ask the sender for exactly those and retry. That is the whole "sync on demand" protocol, written in ordinary Unison.

```unison
receive : Bytes ->{IO, Exception, Remote} a        -- (sketch)
receive bytes =
  v = Value.deserialize bytes
  match load v with
    Right a -> a
    Left missing ->
      codes = askSender missing                       -- [(Link.Term, Code)]
      match Code.validateLinks codes with
        Right [] -> (_ = cache_ codes; receive bytes)
        _        -> Exception.raise (Generic.failure "bad code" missing)
```

### Functions hash and round-trip

Because a closure is a code hash plus captured values, every universal works on functions. `codeops` round-trips handler closures, constructors, mutually recursive groups and closures over abilities, then checks extensional equality on 300 inputs.

```unison
hash Blake2b_512 [Left "including functions!", Right do 1 Nat.+ 1]   -- 0xsf9c07e7…
identicality "ident compound" (x -> handle f x with zapper (zero 5))  -- passes
Value.crossVersion 4 5 "cross version h" h                            -- v4 bytes re-saved as v5
```

### The `Value` is untyped

A `Value` carries no type, and `load` returns whatever `a` the caller asks for. This is the same unchecked cast as `Any.unsafeExtract`, so deserializing a value at the wrong type is a runtime fault, not a decode error.

```unison
r : { a: Nat, z: Nat }
r = match Value.load v with
  Right x -> x            -- the annotation picks the type; nothing checks it
  Left deps -> bug deps
```

This is also why Cloud's schema-evolution story is weak ([effects](effects.md#the-schema-evolution-problem)): stored bytes have no type to check against.

### Sandboxing by reflecting dependencies

Every builtin is classified **Tracked** (IO, FFI, mutable state, `Debug.toText`) or **Untracked**. `Value.validateSandboxed` walks a value's transitive code and reports every tracked builtin it can reach outside an allow-list, before loading it. The `test` command runs on this sandboxed runtime since 1.1.

```unison
validateSandboxed : [Link.Term] -> Value ->{IO} Either [Link.Term] [Link.Term]

example = do
  v = value do printLine "hi"
  validateSandboxed [termLink putBytes.impl, termLink std] v   -- Right [] : allowed
-- Right nonEmpty: the violating terms; Left needed: fetch that Code and cache_ it first
```

This is capability inference by reflection: the set of side effects a closure *can* perform is computed from its hash graph, independent of its type.

### Decompilation to text

The runtime can turn any value back into source. `Debug.trace` prints a "partial decompilation" of its argument; `Debug.toText : a -> Optional (Either Text Text)` returns it; the builtin `Code.display : Text -> Code -> Text` pretty-prints compiled code under a name. All three produce **text**, not a syntax tree, and none is exposed as a structured AST.

```unison
Debug.trace "Calling f" (f 1234)     -- trace: Calling f \n 2468
```

### `Any`: the only dynamic type

`Any` is an existential with one constructor, `Any : a -> Any`, and one unsafe eliminator. It carries no type tag, so there is no `typeOf`, no safe downcast and no `instanceof`.

```unison
(unsafeExtract (Any "yay!")) : Text   -- "yay!"
unsafeExtract (Any "nay!") Nat.+ 42   -- 41: wrong type, no error, garbage result
```

### `typeLink` as a runtime type tag

Where Unison needs to dispatch on a type at runtime, it passes a `Link.Type` explicitly. `Failure` pairs a type link with a message and an `Any` payload, which is how exceptions are classified ([effects](effects.md#built-in-abilities-and-their-handlers)).

```unison
type Failure = Failure Link.Type Text Any
catch do divExn 1 0
-- Left (Failure (typeLink Generic) "div by zero" (Any 0))
Exception.raise (Failure (typeLink UnknownTerm) "missing code for term" (Any term))
```

### Partial evaluation: `specialize` (trunk, unreleased)

`specialize f x` means `f x` but returns a closure over freshly generated residual code, partially evaluated with `x` known. It reads the runtime's stored A-normal form for the closure, so it is runtime code generation without a quote syntax; known handlers are fused away. Added to trunk after 2.0.2; not in a release or in base 8.3.1.

```unison
specialize          : (a ->{g} b) -> a ->{g} b
specialize.boundary : (a ->{g} b) -> a ->{g} b      -- keep this call a call
runtime.ir          : a -> Text                      -- show the code a value runs

power n x = if n == 0 then 1 else x * power (n - 1) x
-- runtime.ir (specialize power 3):
--   power.specialized#013qo80bla n x = lit = 1; v1 = x Nat.* lit; v2 = x Nat.* v1; x Nat.* v2
fib = specialize run fibProg     -- first Futamura projection: interpreter + program = compiled code
```

The result is an ordinary closure: it hashes (by its generated code), serializes, and syncs via `Code.lookup` like any other. It "can compare unequal to `f x` and hash differently", a concrete instance of the reflection-vs-rewriting conflict in [§8.3](../../design.md#83-reflection). Budgets (200 000 steps, 500 residual functions, depth 200) fall back to returning `f x` unchanged.

---

## 4. Shipping closures

Cloud is this API at product scale: `Cloud.deploy` serializes a function's `Value` plus the `Code` of its transitive dependencies (`encodeService`), and `Cloud.submit` answers the server's requests for missing links with `Code.serialize 4`. Code and details: [runtime](runtime.md#cloud-deploy-artifact). The deployment's ability row is its capability set, and `Remote.Location g` carries a target's abilities as a phantom: [effects](effects.md#the-deployments-ability-row-is-the-capability-set).

---

## 5. Docs as structured syntax

### Documentation literals

`{{ … }}` is an expression of type `Doc`. A doc written directly above a definition becomes `name.doc`. Code inside a doc is typechecked and linked by hash, so it follows renames. Triple-backtick blocks are evaluated when the doc renders.

```unison
{{
  ``repeat n text`` repeats `text` n times. See {Text.join} and {type Optional}.

  @signature{repeat}

  ```
  repeat 2 "rose is a " ++ "rose"
  ```

  {{ repeat.doc.examples }}
}}
repeat : Nat -> Text -> Text
```

Docs support `@source{}`, `@inlineSignature{}`, `@eval{}`, tables (`docTable`), mermaid and LaTeX fences, and folded sections. `docs foo`, `display`, `docs.to-html` and Share all render them.

### `Doc` is an ordinary data type

`Doc` is a 28-constructor ADT (`Paragraph`, `Section`, `CodeBlock`, `Table`, `Callout`, …) whose `Special` leaves hold live terms. Docs can be built and transformed by ordinary functions.

```unison
type Doc = Word Text | Paragraph [Doc] | Section Doc [Doc] | Table [[Doc]]
         | Special SpecialForm | …                                -- 28 constructors

type Doc.SpecialForm
  = Embed Any | EmbedInline Any
  | Example Nat Doc.Term | ExampleBlock Nat Doc.Term
  | Link (Either Link.Type Doc.Term)
  | Signature [Doc.Term] | SignatureInline Doc.Term
  | Eval Doc.Term | EvalInline Doc.Term
  | Source [(Either Link.Type Doc.Term, [Doc.Term])]
  | FoldedSource [(Either Link.Type Doc.Term, [Doc.Term])]

type Doc.Term = Term Any
```

### A term link is a closure, not a string

`{List.map}` desugars to a thunk wrapped in `Any`. The renderer decompiles that closure to find the hash and print the name, which is why links typecheck and follow renames.

```unison
{{ A link to the {List.map} function }}
-- Paragraph [ Word "A", Word "link", Word "to", Word "the",
--             Special (Link (Right (Doc.Term.Term (Any (_ -> List.map))))), Word "function" ]

docEval do 1 Nat.+ 1
-- Special (Eval (Doc.Term.Term (Any (do 1 Nat.+ 1))))
```

### Syntax reflection in docs

`@source`, `@signature` and `@eval` are the only place a Unison program can ask for another definition's source or type, and only the doc **renderer** (UCM, Share, `docs.to-html`) answers. Evaluated blocks share the watch-expression cache, so docs behave "like well-commented spreadsheets."

````unison
{{
  @source{type Optional, sqr}        -- full source, pretty-printed from the AST
  @foldedSource{type Optional, sqr}
  @signatures{sqr, +}                 -- sqr : Nat -> Nat / Nat.+ : Nat -> Nat -> Nat
  ``sqr x``                           -- typechecked inline example
  {{ docExample 2 do f x -> f x + sqr 1 }}   -- drop 2 binders, show `f x Nat.+ sqr 1`
  @eval{1 + 1}                        -- `2`
  @typecheck ```
  cube : Nat -> Nat
  cube x = x * x * x
  ```
}}
````

A program can *build* a `Source` special form, but cannot *read* source text from one: `Any` hides the closure, and the decompiler lives in the host.

---

## 6. Structured metaprogramming: the PR #6251 prototype

Open from June 2026 and auto-closed for inactivity on 2026-12-19, never merged. It is the clearest picture of what Unison's authors think metaprogramming should look like on a content-addressed runtime, and it is closer to our design than anything merged.

### Quotes and splices over a mirrored AST

`[| e |]` produces a `meta.Term meta.TermF`, an ordinary Unison data type mirroring the internal ABT; `${ e }` splices. Free variables become named `meta.ABT.Var`s, which makes Oleg-style staged `power` work. `view` prints a quoted term back as `[| … |]` source, splices included.

```unison
withDefault : meta.Term meta.TermF -> meta.Term meta.TermF -> meta.Term meta.TermF
withDefault defVal optExpr =
  [| match ${optExpr} with
       None -> ${defVal}
       Some y -> y |]

type TermF a = App a a | Lam a | Let a a | LetRec [a] a | If a a a | Match a [MatchCase a]
             | Handle a a | Ann a (Term TypeF) | Ref Reference | Constructor ConstructorReference
             | Request ConstructorReference | Sequence [a] | Lit Literal
```

### Every bridge is in `{IO}`

Decompiling a runtime value, typechecking a meta-term, storing it as a new hash, and asking for a type's constructor shapes are all `IO` builtins. That makes reflection an effect, as [§8.3](../../design.md#83-reflection) leans.

| Builtin | Type |
| --- | --- |
| `Meta.decompile` | `a -> {IO} meta.Term meta.TermF` |
| `Meta.typecheck` | `meta.Term meta.TermF -> {IO} Either Text (meta.Term meta.TypeF, Link.Term)` |
| `Meta.store` | `meta.Term meta.TermF -> {IO} Either Text Link.Term` |
| `Meta.load` / `Meta.eval` | `Link.Term -> {IO} …` |
| `Meta.dataDeclShape` | `meta.Reference -> {IO} Optional [(meta.ConstructorReference, [meta.Term meta.TypeF])]` |
| `Meta.aliasTerm`, `moveTerm`, `deleteTerm`, `lookup`, `dependents` | UCM commands as builtins; mutations queue and apply when the program returns |

### Derivation as a program over type shapes

The deriving demo reads `Tree`'s constructors with `dataDeclShape`, builds a `match` with one arm per constructor, `Meta.store`s it, and marks it `given`. About 80 lines of Unison produce:

```unison
myMap f = cases
  Leaf -> Leaf
  Node x0 x1 x2 -> Node (f x0) (myMap f x1) (myMap f x2)
```

A field typed `Optional (Search a)` is handled by looking up an existing `Functor` given for `Optional` and composing it with the recursive map.

### What it did not build, and why the AST is fragile

No typed `Code a` (everything is untyped `meta.Term`), and no cross-stage persistence. The mirror types are pinned `unique[…]` types, so growing the internal `TermF` means bumping the mirror's GUID and invalidating every stored meta-term, "same as any other tracked-hash type's evolution."

---

## 7. The codebase as the metaprogram

### UCM operations are AST-database queries

Unison has no macros because the editor does what macros do elsewhere, on the database, with typechecking at every step ([tooling](tooling.md#how-updates-propagate) covers `update` propagation). The commands map to reflection primitives:

| Command | What it computes over the store |
| --- | --- |
| `find : [a] -> [a]` | Type-indexed search |
| `dependencies` / `dependents` | Forward and reverse hash graph |
| `text.find "99"` | Literal and doc-text index |
| `view`, `edit.to work.u 1-` | Pretty-print ASTs back to source |
| `update`, `upgrade`, `todo` | Re-point dependents to new hashes, frontier of what no longer typechecks |
| `move foo bar` | Rename: changes a name pointer, rehashes nothing |
| `rewrite.find`, `rewrite` | Structural search and replace with typed rules |

### Rewrite rules are typed values

`@rewrite` blocks are ordinary terms whose types are built from `RewriteTerm`, `RewriteCase` and `RewriteSignature`, so a rule typechecks before it runs. Names in a rule are matched by hash, not spelling, and rule variables are capture-avoiding.

```unison
eitherToOptional e a = @rewrite
  term Left e ==> None
  term Right a ==> Some a
  case Left e ==> None
  case Right a ==> Some a
  signature e a . Either e a ==> Optional a
-- : e1 -> a1 -> Rewrites ( RewriteTerm (Either e1 b1) (Optional a5), …,
--                          RewriteSignature (Either e a) (Optional a) )

etaReduce f = @rewrite term x -> f x ==> f
```

```
scratch/main> rewrite.find :findEitherFailure      -- @rewrite signature a . Either Failure a ==> ()
  1. catch  2. printText  3. reraise  4. toEither  5. toEither.handler
scratch/main> rewrite work.u:rules.r1,rules.r2 work.u
  I rewrote `work.u` in place; the version before is saved as rewrites/…-work-….u
```

A rewrite cannot define anything or add a match case. The 2.0 refactoring recipe is: define `foo_v2`, write rules for every arity of partial application, rewrite the work file, strip `_v2`, `update`.

### Transcripts and MCP

Transcripts are programs over a codebase, and the 2.0 MCP server runs them at four privilege tiers (read, reversible edit, run, external): an effect hierarchy for the metaprogram. Both are on [tooling](tooling.md#2-transcripts).

---

## Scorecard vs Sam's goals

| Goal | Rating | Why |
| --- | --- | --- |
| Dependent types | None | GADTs refine type indices; no values in types, no proofs |
| Mapped types | None | Rows abstract "other fields" but cannot be mapped, keyed or iterated; type-changing update is per named field |
| Runtime type reflection | Partial | Constructors carry type refs (seen by `murmurHashTyped`, `Failure`'s `typeLink`), but `Any` and `Value` carry no type and `load` is an unchecked cast |
| Runtime code / syntax reflection | Strong (code), Partial (syntax) | Any closure hashes, serializes, lists dependencies, reloads and is sandbox-checked; syntax only as decompiled text, `Doc` renderers, or the unmerged `Meta.decompile` |
| Literal types | None | No singleton types; enums are nominal constructors |
| Derived structural types | Partial | `structural` types and anonymous records are identified by shape, with row polymorphism; no way to compute one type from another, and no deriving |

## What we take

- **`Value.dependencies` plus a missing-links protocol** as the closure-shipping core ([§8.2](../../design.md#82-closure-serialization)). `load` returning `Left [Link.Term]` instead of failing turns sync-on-demand into twenty lines of library code.
- **`validateLinks` on receipt.** A runtime must recompute hashes of loaded code and reject mismatches and incomplete cycles; trusting the sender's hash is the gap behind Unison issue #3057.
- **Capability sets by reflecting the hash graph** (`validateSandboxed`). Walking a closure's transitive code for tracked builtins is a second, type-independent derivation of what a shipped function can do. We should compute IAM from the effect row ([§11.2](../../design.md#112-iam-from-effect-rows)) and cross-check it against the reachable `extern`s.
- **Versioned wire formats with a reference table** (v5: refs prefixed and numbered). Content-addressed code serializes well only with that table; keep every old format producible.
- **`Doc` as a data type with live term leaves** and renderers that resolve links and `@source` by hash, typechecked and with evaluated examples. Our verdict reports and `LAWS` docs should be values whose leaves are hashes, not strings.
- **Rewrite rules as typed terms** (`RewriteTerm`, `RewriteCase`, `RewriteSignature`) matched by hash with capture avoidance. That is the right shape for codemods over our store, and for "upgrade to the new `effect` contract" migrations ([§13.3](../../design.md#133-gates)).
- **Coherence by hashing the resolution** (PR #6238): pin the chosen instance in the caller's hash. It applies directly to our auto-derived equality, encoders and optics ([§6.4](../../design.md#64-derivation)): a derived instance is a dependency, so changing the deriver produces new hashes, never silent behavior changes.
- **Reflection builtins in `{IO}`** (PR #6251's `Meta.*`). Independent evidence for "total but tracked" ([§8.3](../../design.md#83-reflection)); `Value.serialize` stays pure because it treats the body as opaque, matching our note that serialization needs no `Reflect`.
- **`specialize` as runtime staging without quotes**, and its honest admission that the result hashes differently from `f x`. Our `comptime` partial evaluation should state which identity a specialized closure has (generated-code hash) and keep `specialize.boundary`-style escape hatches.

## What we leave

- **Untyped `Value` and `Any`.** `load : Value -> Either [Link.Term] a` lets the caller pick any `a`. Our encoded values carry their type's hash (and `@id`), and the decoder checks it and returns the refinement proof ([§6.4](../../design.md#64-derivation)).
- **Universal equality and ordering on representation.** `===` is wrong for `Set`, and `murmurHash (Some 1) == murmurHash (Right 1)`. Our derived equality must follow the type's quotient ([open question 7](../../design.md#open-question-7-quotients-and-canonical-forms)), with representation equality available only as a tracked, explicitly named operation.
- **No type-level computation and no derivation.** Unison pays for it with hand-written JSON decoders and per-type `==`. We keep types as values ([§6.2](../../design.md#62-type-level-computation)) and `comptime` derivation.
- **Syntax reflection only through the doc host.** `@source` works in a renderer but no program can read a definition's tree. We want `reflect(f) : Syntax` in the language, under `Reflect`.
- **An untyped mirror AST.** PR #6251's `meta.Term` has no type index and invalidates stored terms whenever the mirror changes. Our `Syntax` should be typed (`code<A>` in the Scala sense) and versioned by `@id`, not by a pinned GUID.

## Questions for us

1. Does reflection need to be an effect ([§8.3](../../design.md#83-reflection))? Unison lets every value be decompiled and hashed, yet `Value.serialize` stays pure in practice, and it reports no rewriting or parametricity problems because it does no proving.
2. Should a reflected value carry its full type (hash plus type arguments) or only the constructor's type reference, as Unison's runtime does? Full types make `load` safe but cost space per value ([§5.5](../../design.md#55-records-rows-unions-literals), [§8.2](../../design.md#82-closure-serialization)).
3. Do we compute a closure's capabilities twice, from its effect row (static) and from its reachable `extern`s (`validateSandboxed`-style), and fail the deploy when they disagree ([§11.2](../../design.md#112-iam-from-effect-rows))?
4. Should `specialize`-style partial evaluation be a `comptime` operation only, or also a runtime one? If runtime, a specialized closure's identity is its generated code's hash, which breaks "same source, same hash" for deploy diffing ([§8.1](../../design.md#81-three-stages), [§9.3](../../design.md#93-caching-and-early-cutoff)).
5. Does `Reflect` distinguish "read my own syntax" (needed by derivers and docs, harmless at `comptime`) from "decompile an arbitrary runtime value" (breaks parametricity) ([open question 2](../../design.md#open-question-2-reflection))?
6. If derived instances are pinned into callers' hashes (PR #6238), what happens when we fix a bug in the deriver: re-derive every dependent through update propagation, or keep old instances as long as old callers exist ([§6.4](../../design.md#64-derivation))?
7. Are rewrite rules part of the language (typed terms, as in Unison) or of the store's tooling? A typed `Rewrite<A, B>` value could also express our proven program transformations ([§9.1](../../design.md#91-laws)).
8. Should docs' `@eval` results be cached and gated like test verdicts, since they are just pure computations keyed by hash ([§9.3](../../design.md#93-caching-and-early-cutoff))?

## Sources

Read on 2026-12-20.

**Unison docs** (`https://www.unison-lang.org/docs/…`): language-reference/documentation-literals, usage-topics/documentation, tooling/transcripts, usage-topics/mcp-setup, language-reference/literal-hash-references, language-reference/built-in-types, fundamentals/data-types/record-types, fundamentals/data-types/gadts, fundamentals/data-types/unique-and-structural-types, fundamentals/abilities/faqs, the-big-idea, ucm-commands (full reference; `text.find`, `display`, `debug.doc-to-markdown`, `edit.dependents` read in detail), docs index navigation. `usage-topics/structural-find-and-replace` returns 404, and `https://unison-lang.org/learn/structured-find` is a JavaScript-only app; the rewrite material came from the sources below instead.

**Unison Share API, `@unison/base` 8.3.1** (`https://api.unison-lang.org/users/unison/projects/base/releases/8.3.1/…`): every definition and doc in the `reflection` namespace (`Code`, `Code.cache_`, `Code.dependencies`, `Code.deserialize`, `Code.isMissing`, `Code.lookup`, `Code.serialize`, `Code.validateLinks`, `Link`, `Link.Term`, `Link.Type`, `Link.Term.toText`, `Value`, `Value.value`, `Value.load`, `Value.dependencies`, `Value.serialize`, `Value.deserialize`, `Value.validateSandboxed` and its example, `validateSandboxed.deprecated`, `Rewrites`, `RewriteTerm`, `RewriteCase`, `RewriteSignature`, `Rewrites.examples.eitherToOptional`, `Rewrites.examples.etaReduce`); `Any`, `Any.Any`, `Any.unsafeExtract`; `Universal.===`, `Universal.compare`, `Universal.ordering`, `Universal.murmurHash`, `Universal.murmurHashTyped`; `crypto.hash`; `Debug.trace`; `Doc`, `Doc.Term`, `Doc.SpecialForm`; `syntax.docEval`, `syntax.docEmbedTermLink`; `find` queries for `==`, `Ordering`, `typeLink`, `termLink`, `specialize`, `runtime.ir`.

**Unison Share API, `@unison/json` 1.4.2**: `Readme`.

**unisonweb/unison on GitHub (trunk)**:
- `parser-typechecker/src/Unison/Builtin.hs` (builtin type signatures: `codeBuiltins`, `Universal.*`, `Any.*`, `Debug.*`, `specialize`, `runtime.ir`, `validateSandboxed`, `crypto.*`)
- `parser-typechecker/src/Unison/Builtin/Decls.hs` (`Link`, `Doc` constructor ids, `RewriteTerm`/`RewriteCase`/`RewriteSignature`/`Rewrites`)
- `unison-runtime/src/Unison/Runtime/Builtin.hs` (Tracked/Untracked classification, `Code_display`)
- `unison-runtime/src/Unison/Runtime/Machine.hs` (`reflectValue`, `reifyValue`, tracer and `Debug.trace`)
- `unison-runtime/src/Unison/Runtime/Machine/Primops.hs` (`dbtx`, the `Debug.toText` implementation)
- `unison-runtime/src/Unison/Runtime/Foreign/Function.hs` (`Universal_murmurHash` vs `Universal_murmurHashUntyped`)
- `unison-runtime/src/Unison/Runtime/ANF/Specialize/design.md` (full) and the commit history of `Specialize.hs`
- `unison-src/transcripts-using-base/codeops.output.md`, `unison-src/transcripts-using-base/doc.output.md`, `unison-src/transcripts-manual/rewrites.output.md`
- `docs/mcp/learn/ucm/rewrite.md`, `docs/mcp/learn/skills/refactor.md`, `docs/mcp/learn/lang/documentation.md`
- PR #6251 "Unison metaprogramming" (description, comments, file list), its branch `prototype/meta-decompile`: `docs/metaprogramming.md`, `unison-src/transcripts/meta-tour.md`, `unison-src/transcripts/meta-derive-functor-nested.md`
- PR #6238 "Implicit parameters for Unison — RFC + working prototype" (description)
- Issue #765 "Automatic code generation via 'tilde conversions'" (2019, closed)
- Issue search results for "macro", "typeclass" and "deriving" in the repository

**Not read:** the remaining PR #6251 transcripts (`meta-futamura.md`, `meta-quote-*.md`, `meta-rewrite.md`, `meta-ucm-builtins.md`), and the `specialize.md` / `specialize-differential.md` transcripts. The claims about them come from the PR description and the specializer design doc.

Full list: [overview](assessment.md#sources).
