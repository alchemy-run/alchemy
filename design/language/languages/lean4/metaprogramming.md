# Lean 4: metaprogramming

How Lean 4 computes types, derives structure, runs code at compile time, and reflects on itself, measured against Sam's goal: "the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types." Back to [overview](overview.md).

Code marked **(sketch)** was written for this research and not run. Everything else comes from the reference manual, the *Metaprogramming in Lean 4* book, the Lean 4 system paper, or ProofWidgets' source, trimmed to fit.

---

## 1. Type-level computation

### Types are ordinary functions

A type is a term of type `Type`, so a function can return one. Nothing special marks the "type level". (`LengthList` on [type-system](type-system.md#definitional-equality) is another example.)

```lean
def Arity : Nat → Type
  | 0     => Nat
  | n + 1 => Nat → Arity n

def sum3 : Arity 3 := fun a b c => a + b + c      -- Arity 3 reduces to Nat → Nat → Nat → Nat
```

The checker reduces `Arity 3` during unification. How far it reduces depends on *transparency* (below), so `abbrev` (reducible) definitions behave like TypeScript type aliases, while a plain `def` sometimes doesn't unfold where you expect.

### Computing record types: the universe pattern

Lean has no row types. A structure is nominal and closed. To compute record shapes you describe them as **data** (a "universe" of codes) and give that data a meaning as a type. From *Functional Programming in Lean*'s typed-queries chapter:

```lean
inductive DBType where | int | string | bool
abbrev DBType.asType : DBType → Type
  | .int => Int | .string => String | .bool => Bool

structure Column where
  name : String
  contains : DBType
abbrev Schema := List Column

abbrev Row : Schema → Type                       -- a schema computes a tuple type
  | []                   => Unit
  | [col]                => col.contains.asType
  | col1 :: col2 :: cols => col1.contains.asType × Row (col2 :: cols)

abbrev peak : Schema := [⟨"name", .string⟩, ⟨"elevation", .int⟩]
def everest : Row peak := ("Everest", 8849)
```

Field access is checked by an indexed family that is both a proof and an index into the row:

```lean
inductive HasCol : Schema → String → DBType → Type where
  | here  : HasCol (⟨name, t⟩ :: _) name t
  | there : HasCol s name t → HasCol (_ :: s) name t

def Row.get (row : Row s) (col : HasCol s n t) : t.asType := ...   -- total, no Option
```

The manual's warning applies to us: "functions that occur in types cannot be considered only in terms of their input/output behavior". `Row.bEq` must split on `[]`, `[_]` and `_::_::_` exactly as `Row` does, or the row type won't reduce to a pair.

### Mapped types, two ways

TypeScript's `Partial<T>` is one line. Lean offers two routes, and neither is one line over a real `structure`.

**Route A, in the language.** Map the schema (data), then reuse the meaning function. This is provable and needs no metaprogramming, but works only over codes, not over user-declared structures. (sketch)

```lean
inductive DBType' where | base (t : DBType) | opt (t : DBType')
abbrev DBType'.asType : DBType' → Type
  | .base t => t.asType
  | .opt t  => Option t.asType

def Schema.partial (s : List (String × DBType')) := s.map fun (n, t) => (n, DBType'.opt t)
-- Partial<T> = Row (s.partial); Getters<T> maps names with String.append
```

**Route B, reflection over a declared structure.** A command elaborator reads the structure's fields out of the environment and emits a new `structure` declaration. This is the only way to "map" a nominal structure. (sketch)

```lean
open Lean Elab Command in
elab "#derive_partial " id:ident : command => do
  let env ← getEnv
  let n := id.getId
  let fields := getStructureFieldsFlattened env n (includeSubobjectFields := false)
  let binders ← fields.mapM fun f => do
    let ty ← liftTermElabM do
      let some proj := env.find? (n ++ f) | throwError "no projection {f}"
      -- the projection's type is `(self : S) → T`; read T and delaborate it to syntax
      Meta.forallTelescope proj.type fun _ body => PrettyPrinter.delab body
    `(Lean.Parser.Command.structSimpleBinder| $(mkIdent f):ident : Option $ty)
  elabCommand (← `(structure $(mkIdent (n.appendAfter "Partial")) where $[$binders]*))

structure Point where (x y : Int)
#derive_partial Point        -- structure PointPartial where x : Option Int; y : Option Int
```

| | Route A (codes) | Route B (elaborator) |
| --- | --- | --- |
| Works over user `structure`s | No | Yes |
| Result is a nominal type with dot-access | No (tuples, `HasCol`) | Yes |
| Can be reasoned about in proofs | Yes (`Row` is a function) | No (generated once, no law linking it to `Point`) |
| Cost | Type-level functions users must mirror | `Expr`→`Syntax` round-trips and hygiene |

Neither route gives TypeScript's ergonomics. That gap is the central finding for [§6.2](../../design.md#62-type-level-computation) of our design.

### Literal types: singletons by subtype

Lean has no `"GET"` type. String literals have type `String`. A singleton or literal union is a subtype, an inductive enum, or an index.

```lean
abbrev Get := { s : String // s = "GET" }
def g : Get := ⟨"GET", rfl⟩                        -- proof erased at run time

abbrev Method := { s : String // s ∈ ["GET", "POST"] }
def m : Method := ⟨"POST", by decide⟩              -- literal union, checked by decide

inductive Method' where | GET | POST
  deriving Repr, DecidableEq, Lean.ToJson         -- ToJson encodes .GET as the JSON string "GET"

def port : Method' → Nat | .GET => 80 | .POST => 443   -- exhaustive
```

Numeric literals are the exception. They are polymorphic through `OfNat α n`, and the literal `n` reaches the instance as a type-level `Nat`. That is how `(5 : Fin 10)` type-checks while `(12 : Fin 10)` wraps around, and how `BitVec 32` and `Vector α 3` carry literal indices.

```lean
#check (3 : Fin 5)          -- OfNat (Fin 5) 3, found by instance search
def v : Vector Nat 3 := #v[1, 2, 3]
```

### Reduction, transparency and `whnf`

An expression has a normal form *per transparency level*: `none < reducible < instances < implicit < default < all`. Instance search runs at `instances`, so a type alias declared with `def` can hide an instance that `abbrev` would reveal.

```lean
@[irreducible] def irreducibleDef : Nat := 1
def defaultDef : Nat := irreducibleDef + 1
abbrev reducibleDef : Nat := defaultDef + 1

#eval traceConstWithTransparency .reducible ``reducibleDef   -- defaultDef + 1
#eval traceConstWithTransparency .default   ``reducibleDef   -- Nat.succ (Nat.succ irreducibleDef)
#eval traceConstWithTransparency .all       ``reducibleDef   -- 3
```

Metaprograms use `whnf` (weak head normal form) instead of full normalization: reduce only until the head constructor appears. Matching `P ∧ Q ∧ R` up to computation takes two `whnf` calls.

Evaluation as proof (`decide`, `+kernel`, `+native`) is on [verification](verification.md#decide-evaluation-as-proof).

### Type class resolution as computation

Instance search is a tabled logic program ([type-system](type-system.md#4-type-classes-and-coercions)). `outParam` turns a class into a function from inputs to outputs, which is how `HAdd α β γ` computes `γ`. (sketch)

```lean
class Plus (a b : Nat) (c : outParam Nat)
instance : Plus 0 b b := ⟨⟩
instance [Plus a b c] : Plus (a + 1) b (c + 1) := ⟨⟩

def plus (a b : Nat) {c : Nat} [Plus a b c] : Nat := c
#eval plus 2 3     -- 5, computed by instance search (relies on literal-offset unification)
```

This works but is the wrong tool: search is bounded by heartbeats, errors read as "failed to synthesize", and an ordinary `def` would do. Mathlib uses classes for structure (algebra hierarchies), not for type-level arithmetic.

---

## 2. Derived structural types

### Built-in deriving handlers

Lean core derives `BEq`, `DecidableEq`, `Hashable`, `Inhabited`, `LawfulBEq`, `Nonempty`, `Ord`, `ReflBEq`, `Repr`, `SizeOf` and `TypeName`. The `Lean` package adds `ToJson` and `FromJson`. Handlers are an extensible table. Deriving works inline or after the fact.

```lean
structure Foo where
  x : Bool := true
  y : String := "abc"
  z? : Option Nat := some 1
deriving ToJson, FromJson, Repr, DecidableEq, Hashable

#eval toJson { z? := none : Foo }   -- {"y": "abc", "x": true}   (trailing-? Option fields elided)

structure A where
structure B where
deriving instance BEq, Repr for A, B
```

The derived JSON encoding is a documented, fixed policy: argument-free constructors become strings, `UInt64` becomes a string (JavaScript precision), and `Option (Option α)` doesn't round-trip (`none` and `some none` both become `null`). Every derived encoding is a policy users must learn. Ours should state a round-trip law ([§6.4](../../design.md#64-derivation)).

### Writing a deriving handler

A handler is `Array Name → CommandElabM Bool`, registered in an `initialize` block. It reads the inductive's constructors from the environment, builds syntax, and calls `elabCommand`. From the manual, abbreviated:

```lean
class IsEnum (α : Type) where
  size : Nat
  toIdx : α → Fin size
  fromIdx : Fin size → α
  to_from_id : ∀ i, toIdx (fromIdx i) = i
  from_to_id : ∀ x, fromIdx (toIdx x) = x

def deriveIsEnum (declNames : Array Name) : CommandElabM Bool := do
  if h : declNames.size = 1 then
    if let some (.inductInfo ind) := (← getEnv).find? declNames[0] then
      let mut tos := #[]; let mut froms := #[]; let mut i := 0
      for ctorName in ind.ctors do
        let c := mkIdent ctorName
        let n := Syntax.mkNumLit (toString i)
        tos   := tos.push   (← `(matchAltExpr| | $c => $n))
        froms := froms.push (← `(matchAltExpr| | $n => $c))
        i := i + 1
      elabCommand (← `(instance : IsEnum $(mkIdent declNames[0]) where
                          size := $(quote ind.ctors.length)
                          toIdx $tos:matchAlt*
                          fromIdx $froms:matchAlt*
                          to_from_id := by decide
                          from_to_id := by decide))
      return true
  return false

initialize registerDerivingHandler ``IsEnum deriveIsEnum
```

The derived instance carries **proofs** (`to_from_id`), and the kernel checks them like any user proof. The handler itself is untrusted: if it generates a wrong proof, the result is an error, not unsoundness. That property belongs in our derivation design.

### Generating declarations from external data

Command elaborators run with full `IO`, so they can read a spec file at compile time and declare types from it. This is how we would generate resource types from AWS Smithy or Cloudflare OpenAPI specs. (sketch)

```lean
open Lean Elab Command in
elab "#resource_from_json " path:str : command => do
  let raw ← IO.FS.readFile path.getString                  -- compile-time IO
  let .ok (.obj fields) := Json.parse raw | throwError "expected object"
  let binders ← fields.toArray.mapM fun ⟨k, v⟩ => do
    let ty ← match v with
      | .str "string" => `(String) | .str "number" => `(Int) | _ => `(Json)
    `(Lean.Parser.Command.structSimpleBinder| $(mkIdent (.mkSimple k)):ident : $ty)
  elabCommand (← `(structure Bucket where $[$binders]* deriving ToJson, FromJson))

#resource_from_json "specs/s3-bucket.json"
```

The build system doesn't know about the read, so editing the JSON won't rebuild the module. That cost is real, and our hermetic `comptime` ([§8.1](../../design.md#81-three-stages)) should record such reads as inputs.

### Anonymous constructors, instance notation, structure eta

`⟨a, b⟩` works for any single-constructor type whose expected type is known. `{ p with x := 1 }` updates a structure. Structure eta makes every value definitionally equal to the constructor applied to its projections, so "rebuild from fields" is free in proofs.

```lean
example (p : Nat × String) : p = (p.fst, p.snd) := rfl            -- structure η
#reduce fun (p : Nat × String) => Prod.rec (fun x y => (y, x)) p   -- fun p => (p.2, p.1)

def origin : Point := ⟨0, 0⟩
def moved  := { origin with x := 5 }
```

Eta applies only to non-recursive, non-mutual, non-indexed, non-`Prop`-impredicative types. A derived "reflect then rebuild" law holds by `rfl` for exactly those types.

---

## 3. Macros, elaborators, syntax and the meta phase

### The pipeline is per command

Lean parses one command, expands macros, elaborates, kernel-checks, and compiles. Then it parses the next command against the *updated* state, so syntax declared on line 10 parses on line 11.

```
text ─parse→ Syntax ─macros (loop)→ Syntax ─elab→ Expr ─kernel→ ✔ ─compile→ IR → C
                ▲ extensible Pratt parser       ▲ untrusted          ▲ trusted
```

Elaboration also emits **info trees**, a side table that maps syntax to types, goals and custom data (`Info.ofCustomInfo` takes a `Dynamic`) for the editor.

### The tower: `notation` → `macro` → `syntax` + `macro_rules` → `elab`

`infix`, `notation` and `macro` are a tower: each expands into the next, ending in `syntax` + `macro_rules`.

```lean
infixl:65 " + " => HAdd.hAdd
-- = notation:65 lhs:65 " + " rhs:66 => HAdd.hAdd lhs rhs
-- = macro:65 … : term => `(HAdd.hAdd $lhs $rhs)
-- = syntax:65 term " + " term:66 : term   +   macro_rules | `($a + $b) => `(HAdd.hAdd $a $b)
```

Every surface form is sugar over three primitives: a syntax rule, a macro (`Syntax → MacroM Syntax`), and an elaborator. Rules, macros and elaborators are linked by the **syntax kind** name.

```lean
syntax (name := xxx) "red"   : command
syntax (name := yyy) "green" : command
syntax (name := zzz) "blue"  : command
@[macro xxx] def redMacro : Macro := fun _ => `(green)
@[macro yyy] def greenMacro : Macro := fun _ => `(blue)
@[command_elab zzz] def blueElab : CommandElab := fun _ => logInfo "finally, blue!"

red    -- info: finally, blue!
```

| Form | Defines syntax | Expansion | Unexpander generated |
| --- | --- | --- | --- |
| `infixl`, `notation` | yes, terms only | substitution | yes, if it expands to a named function, each argument once |
| `macro` | yes, any category | `MacroM` code | no |
| `macro_rules` | no | quote patterns, tried top to bottom | no |
| `elab`, `elab_rules` | `elab` yes | `TermElabM`/`CommandElabM`/`TacticM`/`DoElabM` | no |

### `Syntax` is data

`Syntax` is a concrete tree: `missing` (parse error recovery), `node info kind args`, `atom info val`, and `ident info rawVal val preresolved`. `TSyntax ks` tags it with categories. The tag is a convenience only: the constructor is public.

```lean
#eval do
  let stx ← `(List.length ["Rose", "Daffodil"])
  logInfo (toString stx)
-- (Term.app `List.length._@.Manual…._hyg.2 [(«term[_]» "[" [(str "\"Rose\"") "," …] "]")])
```

Parsed `node`s carry no position. Positions live on tokens, with leading and trailing whitespace, so the original file can be reprinted exactly. Synthetic positions mark macro output. A `canonical` flag makes generated syntax act as if the user wrote it, for hovers and errors.

### `Expr` is data

The kernel term language is twelve constructors, locally nameless (de Bruijn `bvar` under binders, `fvar` for context variables, `mvar` for holes).

```lean
inductive Expr where
  | bvar : Nat → Expr | fvar : FVarId → Expr | mvar : MVarId → Expr
  | sort : Level → Expr | const : Name → List Level → Expr
  | app : Expr → Expr → Expr
  | lam | forallE : Name → Expr → Expr → BinderInfo → Expr
  | letE : Name → Expr → Expr → Expr → Bool → Expr
  | lit : Literal → Expr | mdata : MData → Expr → Expr | proj : Name → Nat → Expr → Expr

def addOne : Expr := .lam `x (.const ``Nat []) (mkAppN (.const ``Nat.add []) #[.bvar 0, mkNatLit 1]) .default
elab "addOne" : term => return addOne        -- splice a hand-built Expr into source
#check addOne                               -- fun x => x.add 1 : Nat → Nat
```

Every implicit argument and universe level is explicit in `Expr`. The idiomatic way to build binders is `withLocalDecl` plus `mkLambdaFVars`, and `mkAppM` infers implicits:

```lean
def doubleExpr : MetaM Expr :=
  withLocalDecl `x .default (.const ``Nat []) fun x => do
    mkLambdaFVars #[x] (← mkAppM ``Nat.add #[x, x])
```

### Quotations, antiquotations and splices

`` `(…) `` parses at quotation time and produces **monadic** code: it reads the current macro scope and source reference (`MonadQuotation`). Inside, `$x` splices one node, `$x:num` (or `$x:ident`) fixes its category, `$xs,*` splices a separated array, `$[…]?` an optional, `$[…]*` a repetition, and `tok%$ref` moves a token's position.

```lean
syntax "mylet " ident (" : " term)? " := " term " in " term : term
macro_rules
  | `(mylet $x $[: $ty]? := $val in $body) => `(let $x $[: $ty]? := $val; $body)

syntax "foreach " "[" term,* "]" term : term
macro_rules
  | `(foreach [ $[$x:term],* ] $f) => `(let f := $f; [ $[f $x],* ])
```

Quote **patterns** compare node kinds, arity and identifier names modulo macro scopes. They ignore which binding a name refers to, and `0x15` doesn't match `21`.

### Hygiene

Each macro invocation adds a fresh **macro scope** to every identifier the quotation introduces (`x._@.Module._hyg.4`), so binders a macro introduces never capture user names. Global names in a quotation are **pre-resolved** at quotation time, so a later local or global with the same name can't hijack them.

```lean
macro "const" e:term : term => `(fun x => $e)
def x : Nat := 42
#eval (const x) 10           -- 42: the user's x, not the macro's binder

-- opt out deliberately
macro "mkDef" : command => `(def $(mkIdent `foo) := 1)   -- foo is visible to the user
```

The reference is Ullrich and de Moura's *Beyond Notations* (IJCAR 2020). Hygiene is per module, so no global counter is needed for separate compilation.

### `MacroM` is weak on purpose

`MacroM` is pure: it can throw errors, create fresh scopes, check whether a declaration exists, and resolve names. It can't read types, unify, or do IO. That keeps one macro mechanism usable for terms, commands, tactics, `do` elements and patterns. `throwUnsupported` passes to the next macro. Order matters: rules inside one `macro_rules` run top to bottom, but a *later* `macro_rules` command is tried *first*.

```lean
syntax (name := arbitrary!) "arbitrary! " term:arg : term
macro_rules
  | `(arbitrary! Nat) => `(42)
  | `(arbitrary! ($a × $b)) => `((arbitrary! $a, arbitrary! $b))
macro_rules | `(arbitrary! Nat) => `(0)       -- newer command wins
#eval arbitrary! (Nat × Nat)                   -- (0, 0)
```

### Custom tactics by macro

Several `macro_rules` for one tactic are tried in turn, which gives cheap backtracking automation.

```lean
syntax "triv" : tactic
macro_rules | `(tactic| triv) => `(tactic| assumption)
macro_rules | `(tactic| triv) => `(tactic| rfl)
macro_rules | `(tactic| triv) => `(tactic| apply And.intro <;> triv)
```

### The monad zoo

When a macro is not enough, an elaborator turns syntax into `Expr` with full access to the environment, unifier and instance search. Tactics are elaborators over goals. The stack is `CoreM` → `MetaM` → `TermElabM` → `TacticM`; commands run in `CommandElabM`.

| Monad | Adds | Used by |
| --- | --- | --- |
| `MacroM` | macro scopes, name resolution, errors | `macro`, `macro_rules` |
| `CoreM` | environment, options, name generator, heartbeats | everything below |
| `MetaM` | metavariable context, local context, `isDefEq`, `whnf`, `inferType`, `synthInstance` | tactic internals, `evalExpr` |
| `TermElabM` | expected type, postponement, synthetic mvars (instances, coercions, tactic blocks) | `elab … : term` |
| `TacticM` | the goal list | `elab … : tactic` |
| `CommandElabM` | env writes, scopes, message log, full `IO` | `elab … : command`, deriving handlers |
| `DoElabM` | mutable vars, `return`/`break`/`continue` continuations | `doElem` elaborators |
| `DelabM`, `UnexpandM` | position in `Expr` / syntax only | pretty printing |

`MetaM` supports backtracking: `saveState`/`restoreState`, `observing?`, `commitIfNoEx`. Plain `try … catch` doesn't roll state back, a documented trap.

### Term elaborators see the expected type and the context

A term elaborator gets syntax plus an optional expected type and returns an `Expr`. It can postpone itself until more types are known. They can also be registered by attribute (`@[term_elab notType] def elabNotType : TermElab := fun stx expected? => ...`). From the manual, a term-level `assumption`:

```lean
syntax "anything!" : term
elab_rules <= expected
  | `(anything!) => do
    for h in (← getLocalHyps).reverse do
      if ← Meta.isDefEq (← Meta.inferType h) expected then return h
    throwError m!"No assumption has type {expected}"

#eval (fun (n : Nat) => 2 + anything!) 5      -- 7
```

`tryPostponeIfNoneOrMVar expected?` is how anonymous-constructor-like syntax waits for the type. This mechanism is how a JSX literal can pick its result type from context.

### Tactic elaborators

The same idea over goals. (sketch, from general knowledge)

```lean
open Lean Elab Tactic Meta in
elab "my_assumption" : tactic => do
  let goal ← getMainGoal
  goal.withContext do
    for h in (← getLCtx) do
      if ← isDefEq h.type (← goal.getType) then
        goal.assign h.toExpr
        return
    throwError "no matching hypothesis"
```

### Command elaborators own the environment

```lean
syntax "#count_constants " ident : command
elab_rules : command
  | `(#count_constants%$tok $x) => do
    let mut count := 0
    for (y, _) in (← getEnv).constants do
      if x.getId.isSuffixOf y then count := count + 1
    logInfoAt tok m!"Found {count} instances of '{x.getId}'"
```

### Running code at compile time: `#eval`, `evalExpr`

`#eval` compiles and runs a term and can run `MetaM`, `TermElabM` and `CommandElabM` actions directly. It refuses terms that depend on `sorry`. `evalExpr` turns an `Expr` into a value: it adds a temporary definition, compiles it, and calls `evalConst`. It is `unsafe` because the caller asserts the Lean type `α` matches the `Expr`'s type.

```lean
unsafe def evalExpr (α) (expectedType : Expr) (value : Expr) … : MetaM α :=
  -- instantiate mvars, check type, addAndCompile a private `_tmp` def, then evalConst α name
```

Tactic configuration objects (`simp (config := …)`) are elaborated to `Expr` and then `evalExpr`'d, so compile-time evaluation is on the everyday path, not exotic.

### `initialize`, options, attributes, environment extensions

`initialize` blocks run `IO` when a module is *imported*, before elaboration starts. They register deriving handlers, linters, options and attributes. The number of environment extensions must be known before the environment is allocated. `builtin_initialize` is for the compiler itself.

```lean
register_option book.myGreeting : String := { defValue := "Hello World", descr := "greeting" }

-- (sketch) a persistent table carried in .olean files, e.g. "resources declared in this module"
initialize resourceExt : SimplePersistentEnvExtension Name NameSet ←
  registerSimplePersistentEnvExtension {
    addEntryFn := NameSet.insert
    addImportedFn := fun arrs => arrs.foldl (·.foldl NameSet.insert ·) {} }
```

Environment extensions are how `simp` sets, instances, `grind` annotations and compiler IR persist across modules. They are the mechanism for "compile-time registries", for example every `aggregate` in a codebase.

### The `meta` phase

In `module` files, any declaration that runs at compile time must be `meta`. A `meta` definition may call only `meta` code, and ordinary code may not call `meta` code. To use a function in both phases, put it in its own module and import it twice. There is no meta-meta phase. Bodies are private by default; `@[expose]` publishes them; proofs never leave the module.

```lean
module
public meta import Eval.Even        -- available to macros/elaborators
public import Eval.Even             -- available to run-time code
@[expose] public def isEven (n : Nat) : Bool := n % 2 == 0
```

```lean
module
meta import Phases.Pal          -- available to macros and elaborators
import Phases.Pal               -- available at run time

meta partial def palArrays : Syntax → m Term := …
macro "pal!" e:term : term => palArrays e
```

`meta import` also records that this module must rebuild when the imported module's *compiled code* changes, not only its signatures. Lean thus tracks the two phases' dependencies separately, which is the invalidation rule our `comptime` needs ([§9.3](../../design.md#93-caching-and-early-cutoff)). The manual credits the module system with fewer rebuilds and about 50% memory savings on Mathlib.

### Extensible `do` (Lean 4.29)

Since Lean 4.29 (opt-in; the default from 4.32, per the release notes) `do` blocks are elaborated by a continuation-passing framework (`DoElabM`, `DoElemCont`, join points) where each `doElem` elaborator receives a **continuation** for the rest of the block. A macro can add sugar. An elaborator can also add control flow, invoke the continuation more than once (with join points), or declare code dead. Control-flow facts (breaks, continues, returns, reassigns) are registered separately as `ControlInfo` (`doElem_control_info`). `erased mut` declares verification-only variables. The surface and its desugaring are on [effects](effects.md).

```lean
syntax (name := doNothing) "nothing" : doElem
elab_rules : doElem <= dec
  | `(doElem| nothing%$tk) => do
    let dec ← dec.ensureUnitAt tk
    dec.continueWithUnit
@[doElem_control_info doNothing] def doNothing.control : ControlInfoHandler := fun _ => return .pure
```

The context's `DoOps` field has **pluggable builders for `pure` and `bind`** (`mkPureApp`, `mkBindApp`). That is the hook a library would use to compile `do` into algebraic-effect handlers instead of `Monad.bind` ([§7](../../design.md#7-effects-errors-handlers-layers)).

---

## 4. Runtime reflection

### What survives compilation

| Thing | At compile time | In a compiled binary |
| --- | --- | --- |
| Types, universe levels | `Expr` in the environment | erased |
| Proofs, `Prop` fields of subtypes | `Expr`, kernel-checked | erased (a subtype is its value) |
| Definitions' bodies | `Expr` plus compiler IR (an env extension) | native code only |
| Source `Syntax` | parsed per command, then discarded | gone (only positions in `.ilean`) |
| Type names | `Name` | only via `TypeName` instances |
| Structure field names | `getStructureFields` | only via derived code (`Repr`, `ToJson`) |

A compiled Lean program can't inspect its own code unless it links the `Lean` package, imports the `.olean` files at run time, and reads the `Expr` of its own definitions from the environment. Even then it sees elaborated `Expr`, never the source syntax. `#print f` works by *delaborating* `Expr` back to syntax.

### `TypeName` and `Dynamic`

`Dynamic` is a name-tagged existential, implemented with `unsafeCast` and `implemented_by`. `TypeName` is derivable only for monomorphic types (no universe parameters, no type arguments).

```lean
structure Order where (id : Nat) (qty : Nat)
  deriving TypeName

def d : Dynamic := Dynamic.mk (Order.mk 1 2)
#eval d.typeName            -- `Order
#eval (d.get? Order).map (·.qty)   -- some 2
#eval (d.get? Nat).isSome   -- false
```

This is the full extent of runtime type identity: a `Name` compared with `==`. Lean has no runtime type description to walk and no `typeOf`.

### `Name` literals

`` `foo `` is an unchecked name. ` ``foo ` resolves against the current scope at compile time and fails on typos. That makes it a compile-time-checked symbol, the cheapest form of reflection.

```lean
#eval Expr.const ``Nat.zero []     -- resolved, typo-safe
open Nat in #eval ``zero            -- `Nat.zero
```

### `ToExpr` and `Quote`: reifying values

`ToExpr α` turns a run-time value into an `Expr` denoting it. `Quote α k` turns it into `Syntax` of category `k`. This is how a metaprogram's computed data (a parsed spec, a computed schema) becomes code. Instances should use `mkCIdent`/`mkCApp` so generated references can't be captured.

```lean
class ToExpr (α : Type u) where
  toExpr     : α → Expr
  toTypeExpr : Expr

instance [Quote α] : Quote (Tree α) where
  quote := go where
    go | .leaf => mkCIdent ``Tree.leaf
       | .branch l v r => mkCApp ``Tree.branch #[go l, quote v, go r]
```

`Quote` output isn't guaranteed to re-elaborate to an equal value (implicits are dropped). Lean has no `reify (reflect x) = x` law. Our design requires one ([§6.4](../../design.md#64-derivation)).

---

## 5. Proof by reflection

This is the technique that matters most for us. The steps:

1. Define a data type of syntax for the problem domain.
2. Write a `denote` function from the syntax to real propositions or values.
3. Write a decision or normalization function on the syntax.
4. Prove once that the decision function is sound with respect to `denote`.
5. In a tactic, **reify** the goal into that data (in `MetaM`), apply the soundness lemma, and let the kernel *evaluate* the decision function.

The proof term stays small. The work moves into kernel reduction. `decide` ([verification](verification.md#decide-evaluation-as-proof)) is the trivial instance, where the syntax *is* the proposition and `Decidable` is the decision function.

```lean
-- (sketch) commutative-monoid normalization for Nat addition
inductive Term | atom (i : Nat) | zero | add (a b : Term)

def Term.denote (ρ : List Nat) : Term → Nat
  | .atom i  => ρ.getD i 0
  | .zero    => 0
  | .add a b => a.denote ρ + b.denote ρ

def Term.atoms : Term → List Nat
  | .atom i => [i] | .zero => [] | .add a b => a.atoms ++ b.atoms

def Term.norm (t : Term) : List Nat := t.atoms.mergeSort        -- canonical form

theorem Term.denote_eq_sum (ρ) (t : Term) : t.denote ρ = (t.atoms.map (ρ.getD · 0)).sum := by
  induction t <;> simp_all [denote, atoms, List.sum_append]

theorem Term.sound (ρ) (a b : Term) (h : a.norm = b.norm) : a.denote ρ = b.denote ρ := by
  rw [denote_eq_sum, denote_eq_sum]
  exact List.Perm.sum_eq ((List.mergeSort_perm _ _).symm.trans (h ▸ List.mergeSort_perm _ _)) |>.map _
  -- (sketch) the permutation plumbing differs by library version
```

The reifier walks the goal's `Expr`, assigning each non-`+` subterm an atom index up to `isDefEq`:

```lean
-- (sketch)
open Lean Meta Elab Tactic in
partial def reify (atoms : IO.Ref (Array Expr)) (e : Expr) : MetaM Expr := do
  match_expr e with
  | HAdd.hAdd _ _ _ _ a b => mkAppM ``Term.add #[← reify atoms a, ← reify atoms b]
  | OfNat.ofNat _ n _     => if n.nat? == some 0 then pure (mkConst ``Term.zero) else atom
  | _                     => atom
where
  atom := do
    let xs ← atoms.get
    for h : i in [0:xs.size] do
      if ← isDefEq xs[i] e then return mkApp (mkConst ``Term.atom) (toExpr i)
    atoms.set (xs.push e)
    return mkApp (mkConst ``Term.atom) (toExpr xs.size)

elab "ac_nat" : tactic => withMainContext do
  let some (_, lhs, rhs) := (← getMainTarget).eq? | throwError "expected an equation"
  let atoms ← IO.mkRef #[]
  let a ← reify atoms lhs; let b ← reify atoms rhs
  let ρ ← mkListLit (mkConst ``Nat) (← atoms.get).toList
  -- `h : a.norm = b.norm` is closed by kernel evaluation: `decide` on concrete lists
  let h ← mkDecideProof (← mkEq (← mkAppM ``Term.norm #[a]) (← mkAppM ``Term.norm #[b]))
  closeMainGoal `ac_nat (← mkAppM ``Term.sound #[ρ, a, b, h])
  -- the goal must be defeq to `a.denote ρ = b.denote ρ`; the kernel unfolds denote to check

example (x y z : Nat) : x + (y + z) = z + x + y := by ac_nat
```

What to notice:

- **Reification is untrusted.** If `reify` builds the wrong `Term`, the kernel's final defeq check (`denote ρ a ≡ lhs`) fails. A bug produces an error, never a false theorem.
- **The kernel is the evaluator.** `Term.norm` must reduce in the kernel. Well-founded recursion and `Eq.rec` from tactics block reduction, so reflective code is written structurally, like the `Row` functions in §1. `decide +kernel` exists for this.
- **The module system interacts.** Under `module`, the functions the kernel must unfold need `@[expose]`. Otherwise the kernel can't unfold them, with "no readily available trace for debugging" (manual).
- **`native_decide` is the escape hatch.** It swaps kernel reduction for compiled code and records the trust as a named axiom. `bv_decide` and `grind` produce checkable certificates instead ([verification](verification.md)).

For us, the same shape could discharge IAM obligations: reflect an effect row and a policy into data, decide "policy covers row" by evaluation, and ship one soundness lemma ([§11.2](../../design.md#112-iam-from-effect-rows)).

---

## 6. DSL embedding

### Syntax categories and parser combinators

`declare_syntax_cat` adds a nonterminal. `syntax` rules add productions, with `*`, `+`, `?`, `,*`, `,*,?`, `sepBy(p, "S")`, `<|>` (commits after consuming a token), `!p`, `atomic(p)`, precedence (`max`, `arg`, `lead`, `min`, numbers) and layout (`withPosition`, `colGt`, `colGe`, `colEq`, `lineEq`). Rules can be `scoped` to a namespace or `local` to a section. Ambiguous parses become `choice` nodes that the elaborator resolves by trying each alternative.

```lean
declare_syntax_cat arith
syntax num : arith
syntax:50 arith:50 " + " arith:51 : arith
syntax:60 arith:60 " * " arith:61 : arith
syntax "(" arith ")" : arith
syntax " ⟪ " arith " ⟫ " : term                    -- embed the category in terms

declare_syntax_cat balanced
syntax "(" balanced ")" : balanced
syntax (name := termBalanced) "balanced " balanced : term

syntax "note " ppLine withPosition((colEq "◦ " str ppLine)+) : term   -- aligned bullets
```

Category boundaries are global: "parser categories are not scoped", so ProofWidgets names its categories `proofWidgetsJsxElement` to avoid collisions. Below `syntax`, a hand-written `Parser` (with `withAntiquot` and formatter/parenthesizer attributes) can tokenize however it likes. The manual itself is written in Verso, a Lean syntax extension that replaces Lean's concrete syntax with a Markdown-like language.

### A Boolean-expression DSL (system paper)

From the Lean 4 system paper: a DSL that reuses term syntax and builds constructor applications of `BoolExpr` ([type-system](type-system.md#inductive-types)).

```lean
syntax "`[BExpr|" term "]" : term
macro_rules
  | `(`[BExpr| true])        => `(BoolExpr.val true)
  | `(`[BExpr| false])       => `(BoolExpr.val false)
  | `(`[BExpr| $x:ident])    => `(BoolExpr.var $(quote x.getId.toString))
  | `(`[BExpr| $p ∨ $q])     => `(BoolExpr.or `[BExpr| $p] `[BExpr| $q])
  | `(`[BExpr| ¬ $p])        => `(BoolExpr.not `[BExpr| $p])

#check `[BExpr| p ∨ true]   -- BoolExpr.or (BoolExpr.var "p") (BoolExpr.val true)
```

### IMP: a grammar elaborated by `MetaM`

The book's IMP language: a grammar in its own categories, elaborated to an AST by `MetaM` code.

```lean
declare_syntax_cat imp_expr
syntax num : imp_expr
syntax ident : imp_expr
syntax imp_expr "+" imp_expr : imp_expr
declare_syntax_cat imp_program
syntax ident ":=" imp_expr : imp_program
syntax imp_program ";;" imp_program : imp_program
syntax "while" imp_expr "do" imp_program "od" : imp_program

partial def elabIMPProgram : Syntax → MetaM Expr
  | `(imp_program| $i:ident := $e:imp_expr) => do
    mkAppM ``IMPProgram.Assign #[mkStrLit i.getId.toString, ← elabIMPExpr e]
  | `(imp_program| $p ;; $q) => do mkAppM ``IMPProgram.Seq #[← elabIMPProgram p, ← elabIMPProgram q]
  | _ => throwUnsupportedSyntax

elab ">>" p:imp_program "<<" : term => elabIMPProgram p
#reduce >> a := 5 ;; while a do a := a + 1 od <<
```

### List comprehensions and multi-way `if`

The manual's list comprehension is a 10-line macro over `List.flatMap`. Its multi-way `if` is indentation-sensitive (`withPosition`, `colGe`) and has a `doElem` variant.

```lean
syntax qbind := ident "←" term
syntax qualifier := atomic(qbind) <|> term
syntax "[" term "|" qualifier,* "]" : term
#eval [ s!"{x}; {y}" | x ← (1...5).toList, x % 2 = 0, y ← [true, false] ]
```

### Core HTML literals: `html%{…}`

Lean core now ships an HTML grammar (`Lean.Data.Html.Syntax`) and a literal that elaborates to an untyped `Html` forest. `{e}` interpolates one node, `{...es}` many, and attributes can be interpolated by value or as a collection.

```lean
#eval html%{Hello, <b>world</b>!}
-- seq #[text "Hello, ", element "b" #[] (text "world"), text "!"]

def row (name : String) (attrs : Array (String × String)) :=
  html%{<li class="item" {...attrs}>{name}</li>}
```

The grammar comes with **views**: functions that decode one level of syntax (whitespace rules, character references) so other elaborators can target their own types. No category is declared. The parser is a plain `Parser` reused by downstream elaborators.

### ProofWidgets: `jsx%{…}` with components

ProofWidgets elaborates the same core HTML grammar into its own `Html`, which adds React **components**. Lowercase tags are HTML elements whose attributes are `String × Json`. Uppercase tags must be a `Component Props`, and attributes become the fields of the `Props` structure (structure-instance syntax), so a wrong prop is a type error.

```lean
structure MarkdownDisplay.Props where contents : String
  deriving ToJson, FromJson

@[widget_module] def MarkdownDisplay : Component MarkdownDisplay.Props where
  javascript := "import { Markdown } from '@leanprover/infoview' …"

#html jsx%{<b>You can use {...htmlLetters} in Lean {.text s!"{1 + 3}"}!<hr/></b>}
#html jsx%{<MarkdownDisplay contents={"## Hello\n$3 × 19$"} />}

-- elaborator core: uppercase → Html.ofComponent C { field := v, … } children
--                  lowercase → Html.element "tag" #[("k", (v : Json)), …] children
```

Three points matter for our typed DOM ([§11.4](../../design.md#114-typed-dom)):

- **A component is a typed value carrying its JS.** `Component Props` holds a JavaScript module, and `Html.component` stores `hash c.javascript`. Code identity by content hash is already the shipping model.
- **The old macro version had a delaborator**, so `Html` terms printed back as JSX in goals and errors. Output syntax is part of the DSL contract.
- **No content model.** `<ul><div/></ul>` is accepted. Both `Html` types are untyped forests, so our exact-tree `Html<"ul", …>` types are new ground.

### JSON literals: `json%`

```lean
#check json% { "a": 1, b: [2, 3], c: null, d: $(j) }     -- $(…) interpolates any ToJson
```

### Output: unexpanders, delaborators, `Format`

Unexpanders (`Syntax → UnexpandM Syntax`, per head constant) invert macros. Delaborators (`DelabM`, positioned in the `Expr`) invert elaborators; together they make DSL syntax appear in errors and goals (generated automatically only when the notation is a plain application). The pipeline is delaborate, then parenthesize, then format into `Std.Format` (a Wadler-style document with groups, nesting and width). `m!"…"` builds `MessageData`, which delaborates lazily and keeps hover links. `f!"…"` builds a plain `Format`.

```lean
@[app_unexpander ListCursor.mk]
def unexpandListCursor : Lean.PrettyPrinter.Unexpander
  | `($_ [$ls,*] [$rs,*]) => `([$((ls : Array Lean.Term).reverse),* 🚩 $(rs),*])
  | _ => throw ()

#check [1, 2, 3 🚩 4, 5]        -- prints in DSL syntax, not { before := [3,2,1], … }
```

---

## 7. Limits: soundness and cost

### The elaborator is untrusted; the kernel re-checks

Every declaration that enters the environment passes the kernel first. Macros, elaborators, tactics, deriving handlers and `evalExpr`'d configuration can be arbitrarily wrong without making Lean unsound. `lake check` re-exports the whole environment and re-validates it, in case a metaprogram bypassed `addDecl`.

| Escape | What it trusts | How it's tracked |
| --- | --- | --- |
| `partial def` | nothing logical (opaque to the kernel) | metaprogram may loop and hang the server |
| `unsafe`, `implemented_by`, `@[extern]` | runtime matches the logical model | visible in source. `native_decide` axioms name them |
| `native_decide`, `decide +native` | the compiler | one axiom per call, `trustEvalAsAxioms`, `#print axioms` |
| `sorry` | everything | `sorryAx` axiom. `#eval` refuses it |
| `TSyntax` constructor | nothing logical | category tags are advisory |

A distinction worth keeping: **soundness of the logic is protected; robustness of the toolchain is not.** The book warns that ill-typed `Expr`s can crash Lean before reaching the kernel, because internal functions assume well-typedness.

### Hygiene is automatic, with sharp edges

Quotation gives hygiene for free. Syntax built by hand (`mkNode`, `mkIdent`) does not. `mkIdent` is the deliberate opt-out for declaring user-visible names, and `mkCIdent` is the safe way to reference constants. Pattern matching on identifiers compares names, not bindings.

### Compile-time cost

- **Interpreted by default.** Metaprograms run in Lean's interpreter unless `precompileModules` compiles them to shared libraries. The manual calls the compile overhead usually larger than the savings.
- **Heartbeats** bound elaboration and instance search, a resource limit that surfaces as an error far from its cause.
- **Transparency** keeps `isDefEq` affordable. Unification is heuristic and "can become very expensive".
- **Rebuild coupling.** A `meta import` rebuilds dependents when compiled code changes. A plain import rebuilds only when public signatures change. Unchecked compile-time IO (reading a spec file) is invisible to Lake.
- **Expansion duplicates work.** `notation "dup!" t => (t, t)` evaluates `t` twice. Macro expansion has an iteration limit.

### Overall trade-off

One mechanism hosts all of Lean's own syntax (`do`, tactics, `json%`, `html%`), so user DSLs are first-class. The cost is a parser and elaborator that are hard to reason about, error positions that depend on `SourceInfo` discipline, and no meta-meta phase.

---

## 8. Scorecard

| Sam's goal | Lean 4 | Why |
| --- | --- | --- |
| Dependent types | **Strong** | Full CIC kernel. Types are functions (`Row : Schema → Type`), indices like `Fin n`, `Vector α 3`. |
| Mapped types | **Partial** | Only over data-encoded schemas (universe pattern) or by generating new `structure`s in an elaborator. No row types, no map over a declared structure's fields in the language. |
| Runtime type reflection | **None to Partial** | Types erased. `TypeName`/`Dynamic` give a monomorphic `Name` tag only. Full `Expr` only by importing the compiler as a library. |
| Runtime code / syntax reflection | **Partial** | `Syntax` and `Expr` are ordinary data at compile time, and quotation is first-class. A compiled program sees neither its source nor (without the `Lean` package) its terms. |
| Literal types | **Partial** | Numeric literals reach instances as type-level `Nat` (`OfNat α n`). String literals have no singleton type: subtypes or enums instead. |
| Derived structural types | **Strong** (instances), **Partial** (types) | Deriving handlers are user-extensible, produce kernel-checked proofs, and can read the environment. Deriving *new types* is ad hoc elaborator code with no reflect/reify law. |

---

## What we take

- **Syntax extension in the language, as one extensible pipeline: syntax kinds link parser, macro and elaborator.** It hosts JSX, dataframes and Alchemy DSLs, including an extensible `do`. Our `comptime` syntax extension should use the same three-part shape, with `notation`-level sugar on top ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)).
- **Hygienic quasiquotation by default**, with macro scopes and pre-resolved globals, and an explicit `mkIdent` opt-out for declared names.
- **Two levels of power: `MacroM` (pure, no types) and elaborators (types, env, IO).** Most DSL sugar should be expressible in the weak level. That keeps it cheap, cacheable and safe to run in the editor.
- **Untrusted derivation, trusted kernel.** Deriving handlers generate proofs the kernel checks. Our derived `law`s should work the same way ([§6.4](../../design.md#64-derivation), [§9.2](../../design.md#92-trust)).
- **Proof by reflection as a first-class library pattern**: `denote` + decision function + soundness lemma + untrusted reifier. Candidate engine for IAM coverage and Layer well-formedness ([§11.2](../../design.md#112-iam-from-effect-rows)).
- **A `meta` phase with private-by-default bodies that tracks compiled-code dependencies separately from signatures.** Lean's module system is a working version of our `comptime` stage and of signature-only invalidation ([§8.1](../../design.md#81-three-stages), [§9.3](../../design.md#93-caching-and-early-cutoff)).
- **An HTML grammar plus "views" in core, reused by several elaborators** (`html%`, `jsx%`). Our JSX should be one grammar with typed elaboration targets ([§11.4](../../design.md#114-typed-dom)).
- **Delaborators as part of every DSL.** Types and errors must print in the DSL's syntax ([open question 17](../../design.md#open-question-17-typed-dom-ergonomics)).

## What we leave

- **Mapped types via codes.** Making users choose between `Row s` tuples and real structures is the gap Sam's goal targets. Rows must be first-class types with `map`/`mapKeys` as ordinary functions ([§5.5](../../design.md#55-records-rows-unions-literals), [§6.2](../../design.md#62-type-level-computation)).
- **Transparency levels as user-facing knobs.** `abbrev` vs `def` changing whether an instance is found is a cliff. Type-level functions should have one evaluation story.
- **Type classes as the type-level compute engine.** `outParam` search works, but errors and bounds are poor. Ordinary total functions should do this job.
- **Runtime type identity by `Name` and `unsafeCast`.** Our `Reflect` effect should return structured type descriptions, not names ([§8.3](../../design.md#83-reflection)).
- **Unchecked compile-time IO.** Spec files read by elaborators must be recorded inputs.
- **Advisory syntax typing.** `TSyntax`'s public constructor makes category typing a lint. Ours should be checked.
- **Globally scoped syntax categories.** Category names collide across packages.

## Questions for us

- **Does `Reflect` need a `reify (reflect t) = t` law to be useful?** Lean's `Quote`/`ToExpr` don't promise round-trips, and it is fine for metaprogramming but not for derivation users can prove things about ([§6.4](../../design.md#64-derivation), [open question 2](../../design.md#open-question-2-reflection)).
- **Is "the kernel evaluates" fast enough for reflective proofs over real IAM policies?** Lean needed `decide +kernel`, structural-recursion discipline and `native_decide`. Do we accept a compiled evaluator with recorded trust from day one?
- **Do macros see types?** Lean says no (`MacroM`) and pushes type-directed sugar into elaborators. Scala 3 macros see types ([Scala 3](../scala3/overview.md)). Which line keeps our editor fast and our cache sound ([open question 13](../../design.md#open-question-13-implicit-or-explicit-stages))?
- **One grammar extension mechanism for JSX, dataframes and `aggregate`, or built-ins?** Lean's experience (Verso, `html%`, `jsx%`, `do`) shows libraries can reach built-in quality, at the cost of parser complexity ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)).
- **Can a compiled runtime closure carry its `Expr`?** Lean discards it. Our content-hashed closures could keep the tree, but should runtime access to it be a capability ([§8.2](../../design.md#82-closure-serialization), [§8.3](../../design.md#83-reflection))?

## Sources

All read in full on 2026-12-20 unless noted.

**Lean reference manual** (https://lean-lang.org/doc/reference/latest/)
- `Notations-and-Macros/` (chapter index), `Custom-Operators` (skimmed), `Precedence`, `Notations`, `Defining-New-Syntax`, `Macros`, `Elaborators`, `Extending--do--Notation` (first ~70%, through control-flow continuations), `Extending-Lean___s-Output`
- `Elaboration-and-Compilation/` (parsing, macro expansion, info trees, kernel, elaboration results, initialization)
- `Source-Files-and-Modules/` (sections on visibility, the meta phase, porting errors)
- `Type-Classes/Deriving-Instances`
- `Lean-as-a-Library/HTML`, `Lean-as-a-Library/JSON`
- `The-Type-System/Inductive-Types` (structure η section only)
- `Axioms/` (native_decide section), `Tactic-Proofs/Tactic-Reference` (`decide`, `native_decide`, `decide_cbv` entries)
- `Terms/Structures-and-Constructors`, `Terms/Quotation-and-Antiquotation` (stub pages)
- `Linters-and-Code-Quality/Implementing-Linters` (first section)

**Metaprogramming in Lean 4** (community book, https://github.com/leanprover-community/lean4-metaprogramming-book, `lean/` sources)
- `main/01_intro`, `02_overview`, `03_expressions`, `04_metam`, `05_syntax`, `06_macros`, `07_elaboration`, `08_dsls`, `09_tactics`, `10_cheat-sheet`
- `extra/01_options`, `extra/03_pretty-printing`. `extra/02_attributes` is an empty file upstream.

**Functional Programming in Lean**
- `Programming-with-Dependent-Types/Worked-Example___-Typed-Queries` (universe pattern, `Row`, `HasCol`, `Subschema`)

**Papers**
- de Moura & Ullrich, *The Lean 4 Theorem Prover and Programming Language* (CADE 2021): https://lean-lang.org/papers/lean4.pdf (BExpr DSL)

**ProofWidgets4** (https://github.com/leanprover-community/ProofWidgets4, `main`)
- `README.md`
- `ProofWidgets/Data/Html/Basic.lean`, `Data/Html/Jsx.lean` (deprecated macro version with delaborator), `Data/Html/Elab.lean` (current `jsx%{}` elaborator over core's HTML grammar, first 140 of 161 lines)
- `ProofWidgets/Component/Basic.lean`, `Demos/Jsx.lean`, `Demos/Macro.lean`

**Lean 4 source** (https://github.com/leanprover/lean4, `master`)
- `src/Init/Dynamic.lean` (`TypeName`, `Dynamic`)
- `src/Lean/ToExpr.lean` (first 80 lines: class and numeric instances)
- `src/Lean/Meta/Eval.lean` (`evalExpr`)

**Not read.** The *Beyond Notations* paper (cited by the manual and book). The ProofWidgets ITP 2023 paper. Lean's `Lean.Elab.Deriving.*` sources. Mathlib's tactic sources. Claims about `getStructureFieldsFlattened`, `registerSimplePersistentEnvExtension`'s exact field names, `match_expr`, `mkDecideProof`, the `ac_nat` reifier and the `my_assumption` elaborator come from general knowledge, and the code using them is marked (sketch).
