# Haskell (GHC): type system

Haskell's core is **Hindley–Milner** type inference (types inferred without annotations, generalised to the most polymorphic form) extended with **type classes** (overloading resolved by the compiler and passed as hidden dictionary arguments). GHC then adds, one extension at a time, higher-kinded and higher-rank polymorphism, GADTs, type families, kind polymorphism, roles and safe coercions, linear arrows and representation polymorphism. Everything is elaborated into **System FC**, a small typed core with explicit type arguments and equality proofs ("coercions"), which GHC's internal linter re-checks. Two facts shape everything else: every lifted type contains **bottom** (non-termination and `error`), so the types are not a logic; and there are no dependent function types. Type-level programming and derivation are on [metaprogramming](metaprogramming.md); refinement types are on [liquid-haskell](liquid-haskell.md). Back to [overview](overview.md).

Version read: GHC 9.14.2 User's Guide; GHC2024 is the default edition from GHC 10.0. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Values and data

### Algebraic data types

A `data` declaration defines a **sum of products**: alternatives (constructors), each with fields. Types are **nominal**: two declarations with the same shape are different types. (sketch)

```haskell
data Shape = Circle Double | Rect { width :: Double, height :: Double }
area :: Shape -> Double
area (Circle r) = pi * r * r
area (Rect w h) = w * h            -- -Wincomplete-patterns warns on a missing case
```

There are no anonymous unions or structural records (see [metaprogramming §3](metaprogramming.md#3-records-rows-and-the-mapped-type-question)). Pattern-match coverage checking is precise for GADTs (Lower Your Guards, GHC 9.0), but incomplete matches are warnings, not errors; 9.14 put `-Wincomplete-record-selectors` into `-Wall`, because a field selector on the wrong constructor crashes at run time.

### Laziness and bottom in every type

Haskell is **non-strict**: arguments are evaluated when needed, and every *lifted* type (the default kind `Type`) contains ⊥ ("bottom": a computation that diverges or throws). `undefined :: forall a. a` typechecks at every type. (sketch)

```haskell
loop :: Int
loop = loop               -- well-typed, never returns
proof :: 1 :~: 2
proof = undefined          -- a "proof" of a false equation that type-checks
```

Consequences: a value of type `a :~: b` is evidence only *if* it is forced; GADT pattern matches force their scrutinee, which is why matching on `Refl` is safe and just holding one is not. Strictness annotations (`!` fields, `BangPatterns`, `StrictData`, `Strict`) and **unlifted** types (`TYPE IntRep`, `UnliftedDatatypes`) are the ways to exclude ⊥ from parts of a program (see [memory §2](memory.md#2-where-values-live)).

### Numbers and text

`Int` is a machine word (64-bit on 64-bit targets, 32-bit on wasm32); `Integer` and `Natural` are arbitrary precision; `Int8`…`Word64` are fixed-width; `Double`/`Float` are IEEE. Overflow on `Int` wraps silently. Numeric **literals are overloaded**: `3 :: Num a => a` desugars to `fromInteger 3`, which is how `3 :: Rational` or a user's `Vec` type works and why an unannotated `x = 3` is subject to **defaulting** (`default (Integer, Double)`, generalised by `NamedDefaults` in 9.12). `String = [Char]` is a linked list; production code uses `Data.Text` (UTF-8 since text-2.0) or `ByteString`. `OverloadedStrings` makes string literals overloaded via `IsString`.

## 2. Type classes

### Dictionary passing

A **type class** declares overloaded operations; an **instance** implements them for a type. The compiler passes the chosen instance as an extra, hidden argument (a **dictionary**: a record of the methods). (sketch of the elaboration)

```haskell
class Eq a where (==) :: a -> a -> Bool
member :: Eq a => a -> [a] -> Bool
member x = any (== x)

-- after elaboration (Core, roughly):
-- member :: forall a. EqDict a -> a -> [a] -> Bool
-- member @a dEq x = any (\y -> (==) dEq y x)
```

Polymorphic code pays an indirect call per method unless GHC **specialises** it (copies it at the concrete type); `SPECIALISE` pragmas, `-fexpose-all-unfoldings` and, since 9.14, expression-level `SPECIALISE` control this. Effect-library performance debates (see [effects §2](effects.md#2-monad-transformers-and-mtl)) are largely about whether specialisation happens.

### Coherence and orphans

**Coherence** means one constraint always resolves to the same instance everywhere in the program. Haskell gets it by a global rule: at most one instance per type (head), visible program-wide. An **orphan instance** is one defined in a module that owns neither the class nor the type; two packages can each define the same orphan, and linking both is an error or, with overlapping flags, incoherence. `{-# OVERLAPPING #-}`/`{-# INCOHERENT #-}` relax the rule per instance. The Template Haskell page shows an `INCOHERENT` instance changing *run-time output* depending on declaration-group placement (see [metaprogramming §5](metaprogramming.md#levels-and-the-stage-restriction)). Classes default to the **nominal** role (below) precisely "to promote coherence of class instances".

### Multi-parameter classes and functional dependencies

`MultiParamTypeClasses` allows `class Convert a b`. A **functional dependency** `| a -> b` says `a` determines `b`, so inference can compute `b` from `a`; it is the older, relational alternative to associated type families. **(real, User's Guide §6.4.16, used for type-level labels)**

```haskell
class Has a l b | a l -> b where
  from :: a -> Label l -> b
```

mtl's `MonadState s m | m -> s` is why an mtl stack can hold only one state of each type, and effectful's docs show the "liberal coverage condition" error such dependencies produce when bridging libraries:

```
...Illegal instance declaration for ‘MonadInput i (Eff es)’...
...  The liberal coverage condition fails in class ‘MonadInput’...
...    for functional dependency: ‘m -> i’...
```

### Quantified constraints

`QuantifiedConstraints` (8.6) allows `forall x. Show x => Show (f x)` as a constraint, needed for higher-kinded data and monad transformer classes. The guide notes they "do not introduce incoherence" because the compiler, not the user, writes the local instances.

## 3. Higher kinds, higher ranks, kinds

### Higher-kinded types

Type variables can stand for type constructors: `Functor f` abstracts over `f :: Type -> Type`. This is what makes `Monad`, `Traversable`, transformers and higher-kinded data possible, and what TypeScript lacks natively. (sketch)

```haskell
class Functor (f :: Type -> Type) where fmap :: (a -> b) -> f a -> f b
traverse :: (Traversable t, Applicative f) => (a -> f b) -> t a -> f (t b)
```

### Rank-N types

A **rank-2** type has a `forall` to the left of an arrow: the *callee* chooses the type, not the caller. It gives encapsulation (the `ST` region trick, Bluefin capabilities) and natural transformations (Servant's `hoistServer`). Rank-N types are not inferred; they need signatures. **(real, Servant tutorial)**

```haskell
type (~>) m n = forall a. m a -> n a
runST :: (forall s. ST s a) -> a        -- s cannot escape
```

`ImpredicativeTypes` (Quick Look, GHC 9.2) allows instantiating type variables with polymorphic types (`[forall a. a -> a]`). GHC 9.0 removed "deep subsumption" (eta-expansion during subtyping between rank-N types) for simplicity and predictability; the community breakage led to `DeepSubsumption` being restored as an opt-in extension, and 9.14 fixed several bugs in it. The episode is a warning about how hard subsumption rules are to change once code depends on them.

### Kinds

Kinds classify types: `Type`, `Type -> Type`, `Constraint`, promoted kinds (`Nat`, `[Type]`, `Symbol`) and, since 8.0, kinds are types (`Type :: Type`). `StandaloneKindSignatures` (`type T :: forall k. k -> Type`) is the recommended way to state them. GHC 10.0 makes `Type` and `Constraint` "completely distinct types, just as much as `Int` and `Bool`" (alpha1 announcement), cleaning up a long-standing wrinkle in the core.

## 4. `newtype`s, `Coercible` and roles

### Zero-cost wrappers

A **`newtype`** is a single-field wrapper with no run-time representation: `newtype Age = MkAge Int` is an `Int` at run time but a distinct type for checking and instance selection. **`Coercible a b`** is a built-in class that holds when `a` and `b` have the same representation, and `coerce :: Coercible a b => a -> b` converts for free, even under type constructors (`[Age] -> [Int]`). (sketch)

```haskell
newtype Age = MkAge Int
ages :: [Age] -> [Int]
ages = coerce            -- no traversal, no allocation
```

### Roles: when is coercing under a type constructor safe?

A **role** says how a type parameter may be coerced: *nominal* (must be equal), *representational* (may differ if representations match), *phantom* (anything). The guide's motivating example shows why roles exist: deriving a class through a newtype must not be allowed when a type family can tell the two types apart. **(real, §6.4.25)**

```haskell
newtype Age = MkAge { unAge :: Int }
type family Inspect x
type instance Inspect Age = Int
type instance Inspect Int = Bool
class BadIdea a where bad :: a -> Inspect a
instance BadIdea Int where bad = (> 0)
deriving instance BadIdea Age    -- not allowed!

data Complex a = MkComplex (F a)  -- a has role nominal (used under a family)
type role Set nominal             -- an Ord-based Set must not be coerced
```

Before roles (GHC 7.8, POPL 2011 "Generative type abstraction"), `GeneralizedNewtypeDeriving` could be used to break type safety in exactly this way. Roles are inferred; libraries whose invariants depend on an instance (sorted sets) must annotate `nominal` by hand, and forgetting is a silent hole in the *library's* invariant, not in type safety.

## 5. Inference with extensions

HM inference is complete for Haskell 98. Each extension trades some of that away:

| Feature | What inference loses | What the user writes |
| --- | --- | --- |
| Rank-N types | Not inferred | Signatures on the binder |
| GADT matches | Return type cannot be guessed (`MonoLocalBinds`, in GHC2024) | Signature on the matching function |
| Type families | Ambiguity when a variable appears only under a non-injective family | Injectivity annotations, `TypeApplications` |
| `AllowAmbiguousTypes` + `@T` | Call sites must say the type | `f @Int` |
| Linear arrows | Never inferred ("always declared") | `%1 ->` in signatures |
| Representation polymorphism | Never inferred; defaulted to `LiftedRep` | Kinds in signatures |
| `RequiredTypeArguments` | Not optional at call sites | `vshow Int 42` |

`MonoLocalBinds` (implied by `TypeFamilies` and `GADTs`, in GHC2024) stops generalising local bindings that mention enclosing variables, a pragmatic retreat that makes inference with local equalities tractable. **Typed holes** (`_` in an expression) report the expected type and valid fits, and **partial type signatures** (`f :: _ -> Int`) let inference fill in parts.

## 6. Linear types

### Multiplicity on the arrow

`LinearTypes` (9.0, still **Experimental** in 9.14) puts a **multiplicity** on the function arrow: `a %1 -> b` (linear) or `a -> b` (= `a %Many -> b`). The guarantee is about the function, not the value: "if its result is consumed exactly once, then its argument is consumed exactly once". **(real, §6.4.22)**

```haskell
data T1 a = MkT1 a
construct :: a %1 -> T1 a
construct x = MkT1 x
deconstruct :: T1 a %1 -> a
deconstruct (MkT1 x) = x  -- must consume `x` exactly once

f :: (a -> b) %1 -> a -> b      -- g used linearly, x unrestricted
f g x = g x
```

Constructors are linear in their fields by default (and multiplicity-polymorphic as values: `MkT1 :: forall {m} a. a %m -> T1 a`), so existing data types work in linear code unchanged. 9.10 added linear `let`/`where` (`%1 y = f x`); 9.14 allowed unrestricted record fields (`data Record = Rec { x %'Many :: Int, y :: Char }`).

### Multiplicity polymorphism and limits

`a %m -> b` abstracts over the multiplicity. The guide's limitations list (9.14) is long and frank:

- "Multiplicity polymorphism is incomplete and experimental… Expect it to be really unreliable. (Multiplicity multiplication is not supported yet.)"
- No multiplicity annotations on lambda arguments; case inference "may over-eagerly guess" `Many`.
- No linear pattern synonyms; `@`-patterns and view patterns are not linear.
- "Attempting to use of linear types in Template Haskell will probably not work."
- Lazy pattern bindings `let (x, y) = u` consume `u` with multiplicity `Many`; linear code needs strict patterns `let !(x, y) = u`.

### What it is used for (and not)

Linear Haskell (POPL 2018) names two uses: **safe in-place mutation behind a pure interface** (mutable arrays, serialized buffers) and **typestate protocols** (a socket that must be bound before listening). `linear-base` (Tweag) is the library. Linearity does **not** change GHC's memory management: the GC still collects everything; linearity licenses *APIs* that mutate or free safely. Details and the paper's off-heap results are on [memory §6](memory.md#6-linearity-affinity-uniqueness-in-the-types).

## 7. Dependent and refinement types (absence)

There are no Π-types: no function whose result *type* depends on a run-time *value*. The substitutes are GADTs, type families, `DataKinds` and singletons; the current state and the `foreach` design are on [metaprogramming §1](metaprogramming.md#dependent-haskell-status-as-of-2026-12-20). There are no refinement types in GHC; Liquid Haskell supplies them as a plugin ([liquid-haskell](liquid-haskell.md)). The type system is also not a sound logic: ⊥ inhabits every lifted type, so `a :~: b` and `Dict c` are evidence only once evaluated.

## 8. Soundness and known holes

GHC's typed core, **System FC**, is a polymorphic lambda calculus with explicit **coercions** (proof terms for type equalities, including those from newtypes, GADTs and type families). `-dcore-lint` re-checks it after every pass; the type checker is trusted to produce well-typed Core, and Core Lint catches many compiler bugs but is not a verified kernel. There is no mechanised semantics of GHC Haskell (see [verification](verification.md#7-formal-semantics)).

| Hole or escape | What it breaks | Tracked? |
| --- | --- | --- |
| `unsafeCoerce`, `unsafePerformIO`, `unsafeInterleaveIO` | Type safety / purity | Safe Haskell marks modules that use them as unsafe |
| ⊥ in every lifted type | Types as proofs | No |
| `UndecidableInstances`, `UndecidableSuperClasses` | Type-checker termination | Flag per module |
| Overlapping/incoherent instances, orphans | Coherence | Warnings, pragmas |
| Type-checker plugins | Soundness of solved constraints (`UnivCo` "trust me") | No: plugin is trusted |
| Rewrite rules | Semantics preservation | No |
| FFI | Type and memory safety | Safe Haskell |
| Historical: GND before roles (fixed 7.8); open type family overlap with infinite types (fixed by the "infinite unifier" apartness check); superclass-expansion loops (warning in 9.6, rejection planned) | — | — |

**Safe Haskell** (`-XSafe`, `-XTrustworthy`) is GHC's mechanism for confining untrusted code: a `Safe` module may not use unsafe features or import unsafe modules, and `TemplateHaskell` and plugins make a module unsafe unless overridden.

## What to take (options)

- **HM inference with explicit escape points** (rank-N, GADTs, linear arrows need signatures): predictable rules for where annotations are required.
- **Dictionary passing as the semantics of type classes**, with specialisation as an optimisation. It makes the cost model explicit and allows type-class evidence to be ordinary values.
- **Newtypes plus `Coercible` plus roles**: zero-cost nominal wrappers that are safe to coerce in bulk, with roles as the rule that keeps type-level computation sound.
- **Multiplicity on arrows** so existing data types are reusable in linear code (backwards compatibility was the paper's central constraint).
- **A typed core (System FC) re-checked after every pass**, as cheap insurance even without a verified kernel.

## What to leave (options)

- **⊥ in every type** if types are to be propositions; Haskell needs Liquid Haskell's termination stratification to recover sound reasoning.
- **Global, unscoped instance coherence** with orphans and overlap pragmas as escape valves.
- **Records as selector functions** and incomplete selectors as a run-time crash.
- **Experimental features that stay experimental for years** (`LinearTypes` since 9.0 in 2021; `OverloadedRecordUpdate` since 9.2).

## Questions it raises

- Can type classes coexist with dependent types and content-addressed code without global coherence? (Lean uses scoped instances and instance priorities; Haskell's global rule depends on whole-program visibility.)
- Is linearity better on arrows (Haskell), on binders (Idris 2 QTT) or on types (uniqueness)? Haskell's choice maximised reuse of existing types and minimised inference.
- If `Int` overflow wraps and literals are overloaded, how does a verifier know which arithmetic it is reasoning about? Liquid Haskell's answer is to model `Int` as a mathematical integer, which its own papers list as imprecise.

## Sources

All read 2026-12-20.

- GHC 9.14.2 User's Guide (https://downloads.haskell.org/ghc/latest/docs/users_guide/): `exts/linear_types` (full), `exts/roles` (full), `exts/rank_polymorphism`, `exts/impredicative_types`, `exts/functional_dependencies`, `exts/multi_param_type_classes`, `exts/quantified_constraints` (coherence section), `exts/type_literals`, `exts/representation_polymorphism`, `exts/primitives` (unboxed/unlifted types), `exts/strict`, `exts/typed_holes` (skimmed), `exts/safe_haskell` (skimmed), `exts/table` (extension list, 132 entries), `extending_ghc` §7.3.4 (plugin evidence).
- Release notes 9.6.1 (superclass expansion warning), 9.10.1 (GHC2024 contents, linear `let`), 9.12.1 (`NamedDefaults`), 9.14.1 (incomplete record selectors in `-Wall`, unrestricted linear record fields, `DeepSubsumption` fixes); GHC 10.0.1-alpha1 announcement (GHC2024 default; `Type`/`Constraint` separation).
- Bernardy, Boespflug, Newton, Peyton Jones, Spiwack, "Linear Haskell", POPL 2018, https://arxiv.org/abs/1710.09756 (abstract, §1–2, §5.1 read in full).
- effectful `Effectful.Dispatch.Dynamic` docs (functional dependency error text); Servant tutorial (natural transformations).
- Not read: the System FC papers and GHC's Core Lint source (the description of FC above is from general knowledge); the Lower Your Guards paper; the Quick Look paper. Statements about the deep subsumption history come from general knowledge and the 9.14 notes' mention of `DeepSubsumption` fixes.
