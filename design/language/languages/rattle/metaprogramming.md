# Rattle: metaprogramming

How far Rattle and AnTT get toward Sam's goal: *"the best of dependent types, mapped types, runtime type and code syntax reflection, literal types and derived structural types."* Back to [overview](overview.md). Ghost code, constants and const generics are on [type-system](type-system.md); contracts-as-one-`spec`, the derivation checker and generated goals on [verification](verification.md).

Read from `anthropics/rattle` at commit `3237c14` (2026-12-17), a read-only clone. Nothing was built or run. Code below is quoted from the repo unless it says **(sketch)**.

The short answer: **Rattle's source language has almost no metaprogramming** (Rust's `macro_rules!`, no procedural macros, no reflection), **and AnTT rejects macros, reflection and `deriving` by design.** The metaprogramming is in the *compiler*: it reifies every type, every MIR body and every contract into AnTT data, and generates the derives, goals and proofs as terms. Code is data, but only for the prover.

| Layer | Metaprogramming it has |
| --- | --- |
| Rattle source | `macro_rules!` (may write contracts), declarative derive macros, built-in derives that come with proofs, traits with ghost members, named impls, const generics, compile-time constants |
| The bridge (compiler → AnTT) | Types become AnTT data types, MIR becomes an AnTT `Body`, contracts become one predicate on runs, derivations are data that a proved checker runs |
| AnTT | Tactics as terms, proof by reflection (`reify` + verified solvers), derived definitions per data type, host plug-ins that embed another language's syntax |

---

## Part A. Rattle source

### 1. `macro_rules!`, which may write contracts

Rattle keeps Rust's declarative macros and drops procedural ones ("We also don't have procedural macros, build scripts or a package manager", `rattle/docs/GUIDE.md`). A macro's rules may write clauses, ghost members, ghost fields and marks (`rattle/docs/MACROS.md`, "This is provisional"):

```rattle
macro_rules! counters {
    ($($name:ident: $integer:ty, $limit:literal;)*) => {$(
        pub fn $name(count: $integer) -> $integer
            requires { count < $limit }
            ensures { result ≡ count + 1 }
        {
            count + 1
        }
    )*};
}

counters! { next_small: u8, 255; next_large: u16, 65535; }
```

The clause text is AnTT, not Rattle. A `$name` inside it isn't spliced as text: "AnTT parses the text as it is written, and each `$name` in it is a variable that a `let` binds around the term." The argument must be a number, a `bool`, or a public item of the crate's `specs/`.

| Argument | Value in the clause |
| --- | --- |
| `255`, `0xff` | That `ℕ`, with no sign or suffix |
| `true`, `false` | That `Bool` |
| `specs::Order::Less` | That item of `specs/` |

So macros splice **values into the logic**, never syntax. That keeps a macro from producing an ill-formed proposition.

#### What a macro can't do

The limits all protect one property: every contract of a crate is written in that crate's own source, where a reviewer reads it (`MACROS.md`).

| A macro can't | Why it matters |
| --- | --- |
| Write a contract into another crate | A crate's contracts are its own text |
| Take a clause, ghost code or `#[total]` from its caller | The caller can't smuggle a contract through arguments |
| Let its caller choose a clause's kind | `requires` vs `ensures` is fixed in the rule |
| Add a ghost member to its caller's impl | Impls can't change what their trait promises |
| Write a contract in a body (closure, `prove!`) | |
| Let its caller name a parameter of a function with clauses | Only a proved build refuses it: "beside a clause, each parameter must be a name or `_`" |

#### Macro hygiene reaches the proof names

Generated goal names carry the macro's name, so editing a macro renames no goal outside its calls (`rattle/compiler/proving/derivation/README.md`, "Macros"):

```text
check!overflow_add-sum      -- the overflow goal of `+` inside a call of `check!`
total!                      -- a variable `total` that a macro introduced
total!2                     -- a second such variable in scope
args.count!                 -- how a proof sees a parameter the macro named
```

`total` always means the caller's variable, and an invariant can speak of both. `rattle expand ROOT --crate-name NAME --output FILE` prints each expansion with each `$name`'s value. A runaway expansion stops at `--max-macro-depth` and refuses the crate.

### 2. Declarative derive macros

A derive is a `macro_rules!` with `derive()` rules, and `#[macro_derive(attributes(…))]` names the helper attributes it reads (`rattle/tests/language/macros/helpers/describe/src/lib.rt`):

```rattle
#[macro_export]
#[macro_derive(attributes(base, code))]
macro_rules! Coded {
    derive() (#[base = $base:literal] enum $name:ident { $($(#[doc = $doc:literal])* #[code($code:expr)] $variant:ident,)* }) => {
        impl $name {
            fn code(&self) -> u8 {
                match self { $($name::$variant => $base ^ $code,)* }
            }

            fn doc(&self) -> &'static str {
                match self { $($name::$variant => concat!($($doc),*),)* }
            }
        }
    };
    derive() (struct $name:ident(#[code] $ty:ty);) => {
        impl $name {
            fn code(&self) -> $ty { self.0 }
        }
    };
}
```

The derive pattern-matches the item's tokens. Docs reach it as `#[doc = ".."]` attributes. **Ghost fields are removed before the derive sees the type** (`compiler/syntax/expand/src/derive.rt`: "The type without its derives or its ghost fields"), so a derive can't read or break an invariant:

```rattle
// rattle/tests/language/macros/fragments/src/main.rt
macro_rules! Count {
    derive() (struct $name:ident { $($field:ident: $type:ty,)* }) => {
        impl $name {
            fn fields() -> u8 { 0 $(+ { let $field: $type = 1; $field })* }
        }
    };
}

#[derive(Count)]
struct Ordered {
    low: u8,
    ghost in_order: { low ≤ high },   // the derive never sees this line
    high: u8,
}
```

A derive may write contracts, "unless a macro wrote its type" (`MACROS.md`).

### 3. Built-in derives come with proofs

The standard derives produce code **and** what callers may assume about it. Each is generated by the compiler (`compiler/elaborate/src/derived/{plain,comparisons,hash,supplied}.rt`) and stated in `compiler/proving/statements/src/data/*.rt`. In the front end, derives take their own path beside elaboration ([runtime](runtime.md#front-end-check-elaborate-lower)).

| Derive | What a caller learns (`compiler/proving/statements/README.md`) |
| --- | --- |
| `Drop` | Total if every field's drop is, its type isn't recursive and has no `dyn`; a recursive type needs a size in `Invariants.antt` |
| `Clone` | `is_clone` per field by name; the clone equals the original if each field's clone is equality |
| `Default` | Each field's `is_default`; for an enum, the `#[default]` variant |
| `Debug` | `shows` the variant's name and each field's text |
| `PartialEq`, `Eq`, `PartialOrd`, `Ord`, `Hash` | Ghost members, laws (equivalence, total order, hash respects equality) and the method's proof, from the fields' impls |

A derived `Debug` proves the exact bytes it prints (`rattle/tests/prover/derives/shown/src/lib.rt`):

```rattle
#[derive(Debug, Drop)]
pub struct Point { x: bool, pub y: () }

/// `Point { x: true, y: () }`
pub fn point() -> String
    ensures {
        result ≡ [ 80, 111, 105, 110, 116, 32, 123, 32, 120, 58, 32, 116, 114, 117, 101 ]
          ++ [ 44, 32, 121, 58, 32, 40, 41, 32, 125 ]
    }
{
    format!("{:?}", Point { x: true, y: () })
}
```

The derive is honest about where it stops. "It says nothing at all if the type is recursive, or has a model or an `impl Owns`." A field whose impl can't be found uniquely ("as when a named impl does too") also says nothing. `#[derive_where(Drop)]` derives without bounds on phantom parameters.

### 4. The derive library: generic programming over a type's shape

How do derived laws get proved once, for every type? The compiler passes each type to an AnTT function as a **shape**: a list of variants, each a list of fields, each field carrying the evidence that its own impl is lawful (`rattle/library/core/specs/Derive/Shapes.antt`):

```antt
-- A derive sees a type as a list of variants, each a list of fields.
pub record Field (Has : Type 0 → Type 0) : Type 1 where
  pub Value : Type 0
  pub has : Has Value

abbrev pub Shape : (Has : Type 0 → Type 0) → Type 1
Shape Has = List (List (Field Has))

abbrev pub Fields : List (Field Has) → Type 0
Fields [] = Unit
Fields (first ∷ rest) = first.Value × Fields rest

abbrev pub Variants : Shape Has → Type 0
Variants [] = ⊥
Variants (first ∷ rest) = Fields first ⊎ Variants rest
```

`Fields` and `Variants` are **type-level functions over a reflected description**: a mapped type in the logic. A derive is then one generic function, and its laws come from a generic lemma `on_shape` (`rattle/library/core/specs/Derive.antt`):

```antt
pub record Has-Ord (A : Type 0) : Type 0 where
  pub eq : A → A → Bool
  pub partial_cmp : A → A → Option Ordering
  pub cmp : A → A → Ordering
  pub total : IsTotalOrder cmp
  pub matches_partial_cmp : (x y : A) → partial_cmp x y ≡ some (cmp x y)
  pub matches_eq : (x y : A) → eq x y ≡ is_eq (cmp x y)

abbrev pub derive-Ord :
    (Self : Type 0) (shape : Shape Has-Ord) → (Self → Variants shape) → Derived-Ord Self
derive-Ord Self shape view = record {
  cmp = λ x y. compare orders (λ A (has : Has-Ord A). has.cmp) shape (view x) (view y);
  total =
      on_shape total_order (λ A (has : Has-Ord A). has.cmp) (λ A (has : Has-Ord A). has.cmp)
        (λ A (has : Has-Ord A). has.total) Self shape view;
  …
}
```

The compiler supplies three things per type: `Self`, the shape (fields in written order, variants in discriminant order, each with its `Has-T`), and `view : Self → Variants shape`. Recursive types use `recursive-Ord`, which proves each law "about one layer of its arguments, as if that were a type that doesn't recur" and lifts it by a size measure.

This is the [§6.4](../../design.md#64-derivation) design, already built: **derivation is ordinary code over a reflected type description, and each derived law is proved once, generically.** The difference: in Rattle only the compiler can reflect a type into a `Shape`; users can't write a new derive this way.

### 5. Traits as specification interfaces

Traits carry **ghost members**: types and functions that only contracts see. Every clause lives on the trait; impls supply ghost values and code but can't add clauses (the `Score` example is on [type-system](type-system.md#3-invariants-models-and-twins)). Three features go further than Rust:

**Named impls.** A type can implement a trait several ways (`rattle/tests/programs/orders/README.md`):

```rattle
pub impl PartialOrd for Point as ByX { .. }
pub impl Ord for Point as ByX { .. }
pub impl<T: Key> Key for T as Reversed { .. }

max::<ByX>(a, b)           // the parameter is Point; ByX meets each bound it can
use orders::ByX;           // overrides the default impl in this module
```

**Types that hold an impl.** `#[keyed_by(Ord)]` makes the impl part of the type, so `Set<ByX>` and `Set<Point>` differ, and a ghost field may cite the bound's members:

```rattle
#[keyed_by(Ord)]
pub struct Set<T: Ord> { .. }
// an invariant inside may say `T-Ord.cmp`
```

**Trait laws are owed.** A handwritten `PartialEq` or `Ord` proves its laws: the spec goes in `specs/Impls.antt`, the proof in `proofs/Impls.antt` ("a function goes in `specs/`, and a law in `proofs/`"). A bound's members reach clauses as one record, `T-Shape`, whose type is `Shape-Members` from the trait's crate.

### 6. Generics compiled once, with run-time type information

"The compiler is free to compile a generic function just once and pass in its types' sizes and methods at run time, similar to Swift" (`GUIDE.md`). MIR has generic terms and witnesses as values (`rattle/logic/semantics/README.md`: "Generic code isn't copied. It takes types, constants and witnesses as arguments, and builds more from them. A witness is the impl that meets a bound, and a table is a witness at run time.").

```antt
-- rattle/logic/semantics/language/src/Syntax.antt
pub data Term : Type 0 where
  type_term : Ty → Term
  named_term : TypeId → (arguments : List TermIndex) → Term
  const_term : ℕ → Term
  impl_term : ImplId → (arguments : List TermIndex) → Term
  part_term : (witness : TermIndex) (index : ℕ) → Term   -- an associated type or supertrait
  apply_term : (witness : TermIndex) (arguments : List TermIndex) → Term
```

Consequences:

- **Every generic function is verified once, for all types that meet its bounds.** Monomorphization is an optimization.
- **Layouts are computed at run time** from these terms, so "a type that is too large, nests too deeply or contains itself may compile and then abort at run time, even in a verified program" (`type_overflow`, depth limit 128).
- **This is run-time type information, but not user-facing reflection.** Users get `TypeId` and `Any`; "a proof knows nothing of their hash or order", and a downcast is provable only at the types `descriptions/src/Generics/Any.antt` names.

The runtime's witness tables are written in a small word language, not Rattle ([runtime](runtime.md#backend-search-then-a-proved-check)).

### 7. Const evaluation

**Constants are computed by an unproved interpreter.** "What the compiler computes, such as a constant or an array's length, is run and not proved. So its calls prove no `requires` and assume no `ensures`" (`rattle/docs/REFERENCE.md`). The MIR interpreter computes them, and "the compiler trusts it to compute constants" (`compiler/interpreter/README.md`). To get a compile-time call checked, put it in a `const fn`. How clauses see constants, const parameters and trait constants is on [type-system](type-system.md#6-constants-const-generics-and-literal-types).

---

## Part B. The bridge: code as data for the prover

This is where Rattle does most of its metaprogramming. The compiler is an AnTT host ("a host describes a [`Project`] as data, and [`check`] replays it", `compiler/antt-facade/src/lib.rs`). It writes AnTT modules no human edits: `Rattle.CRATE.types`, `crate.needs`, `crate.given`, `crate.goals`, `crate.contracts`. Three of the bridge's outputs are on [verification](verification.md): every contract becomes one `spec` predicate ([§1](verification.md#every-clause-is-sugar-for-one-spec)), the borrow checker's derivation is data that a proved checker runs ([proving](verification.md#proving-untrusted-generators-a-proved-checker)), and goals are generated records ([§2](verification.md#2-proofs-and-goal-records)).

### 8. Rattle types become AnTT data types

A crate's structs and enums are reified as AnTT types under `Rattle.CRATE.types`. A set of mutually recursive types (a **ring**) becomes one block of AnTT data types that specs can match and recurse on (`rattle/tests/prover/derives/rings`):

```rattle
// src/lib.rt
#[derive(Clone, Drop, PartialEq)]
pub struct Rose {
    pub value: u32,
    pub children: Vec<Rose>,
}

pub fn bud(value: u32) -> Rose
    ensures { specs.count result ≡ 1 }
{ Rose { value, children: Vec::new() } }
```

```antt
-- specs/Lib.antt
from Rattle.rings.types use Rose, Rose-list, Rose-list-cons, Rose-list-nil, make

abbrev mutual
  pub count : Rose → ℕ
  count (make _ children) = count_all children + 1

  pub count_all : Rose-list → ℕ
  count_all Rose-list-nil = 0
  count_all (Rose-list-cons first rest) = count first + count_all rest
```

AnTT data can't recur inside a list, so the compiler **derives copies** of the containers it recurs through (`statements/README.md`, "Recursive types"):

| A field | Its generated copy | Constructors |
| --- | --- | --- |
| `Vec<Node>` or `[Node; 2]` | `Node-list` | `-nil`, `-cons` |
| `Option<Box<Node>>` | `Node-option` | `-none`, `-some` |
| `(String, Json)` in `Json::Object` | `Json-Object-pair` | `-make` |

`Node-list-view` and `Node-list-back` convert between a copy and the list it stands for. A type that recurs any other way (through a map or a reference) is `Unseen`: a clause can name and compare one, but goals don't relate it to its fields. A struct's constructor is `make`; a variant's is its name; and because "AnTT takes fields by position", a clause must spell a struct's fields in order, which the compiler checks against the source.

### 9. MIR is an AnTT data type

Every function is lowered to MIR, and MIR's syntax is an AnTT inductive type with wasm-style structured control (blocks, loops, exits by depth). Its semantics are trusted. The listing below merges the two excerpts our research quoted from `rattle/logic/semantics/language/src/Syntax.antt`; both elide constructors with `…`:

```antt
mutual
  pub data Statement : Type 0 where
    assign : Local → Rvalue → Statement
    store : Place → Operand → Statement
    call : (destination : Local) → FunctionRef → (arguments : List Operand) → Statement
    -- Runs a body with `pointer` set to fresh stack memory. A variable whose address is taken lives there.
    with_storage : (pointer : Local) → Ty → Body → Statement
    with_witness :
        (table : Operand) → TraitId → List Term → (variables : List Ty) → Body → Statement
    cond : (condition : Operand) (on_true on_false : Body) → Statement
    switch : Operand → Arms → Statement
    block : Body → Statement
    loop : Body → Statement  -- repeats until something leaves it
    exit : (depth : ℕ) → Statement
    return : Operand → Statement
    abort : AbortKind → Statement
    …

  pub data Body : Type 0 where
    skip : Body
    seq : Statement → Body → Body

pub record Function : Type 0 where
  pub generics : Generics
  pub parameters : List Ty
  pub result : Ty
  pub variables : List Ty
  pub body : Body
```

A function's meaning is a tree ("A function means a tree, and its contract is a spec, which is any predicate on its run", `rattle/logic/README.md`); the semantics are on [runtime](runtime.md#mir-semantics). The prover quotes each crate's MIR into AnTT ("Defines a crate's MIR in antt", `proving/prover/src/code.rt`), so theorems talk about the exact MIR the backend compiles. Clauses that work below the source level read MIR values directly: `x-mir` is a value as MIR sees it, `Self-mir` is a type's MIR description, used in an `impl Owns` as `ghost definition = { specs.definition Self-mir };` ([type-system](type-system.md#2-ownership-and-borrows)).

The same holds for machine code: an `asm fn` carries its instructions as an AnTT term, proved against the reference body's contract ([runtime](runtime.md#3-inline-assembly-is-proved-too)).

---

## Part C. AnTT

### 10. Absent by design: macros, reflection, `deriving`

AnTT's overview lists what it leaves out on purpose (`antt/docs/overview.md`):

> "**Absent by design:** `Prop` and irrelevance …, K and UIP, cumulativity, connections and reversal, coercions, tactic scripts, macros and reflection, `with`, copatterns, `deriving` (`hlevel` does its work)."

`deriving` is still a reserved word "even when escaped" (`antt/docs/primer-language.md`). The stated reason is the agent-first stance: "we favor more predictable algorithms at the cost that the user must sometimes provide additional annotations" (`antt/README.md`). A `#[tactic]` attribute in Rattle source "is an error": the source can't choose how a proof is found.

### 11. Tactics are elaborator code, called as terms

"A tactic is an item of a module that stands for code of the elaborator … the call is checked against the goal it stands at and elaborated to an ordinary kernel term" (`antt/docs/surface-syntax.md` §2.5). A tactic is not a value: "it cannot be named by itself, passed or applied in part."

```antt
+_comm (suc k) n = rw (+-suc, +_comm k n) refl
mirror-mirror (node l x r) = rw (mirror-mirror l, mirror-mirror r) refl
f-goal known = grind (elements, known.loop-i.invariant i)
```

There is no in-language way to write a tactic. New tactics come from **plug-ins of the host program**, in Rust: "a builder of terms; plug-ins that supply modules, syntax and tactics; errors as data" (`overview.md`). What a tactic reports is data too: "What AnTT KNEW when it made a message stays a value that a caller can match on" (`antt/docs/elaborator/messages-as-data.md`). The tactic catalogue is on [verification](verification.md#tactics-are-terms).

### 12. Proof by reflection: `reify` and verified solvers

`reify` is the one reflective tactic. It reads a goal into an expression data type plus an environment of atoms, so a solver written and proved in AnTT can decide it by computation (`antt/docs/primer-tactics.md`):

```antt
data Expr : Type 0 where
  var : ℕ → Expr
  op : Expr → Expr → Expr

abbrev run : (ℕ → ℕ → ℕ) → List ℕ → Expr → ℕ
run f xs (var i) = nth xs i
run f xs (op a b) = f (run f xs a) (run f xs b)

-- it finds `y ∷ x ∷ []` and `op (var 0) (op (var 1) (var 0))`
t14 : (f : ℕ → ℕ → ℕ) (x y : ℕ) → (xs : List ℕ) × (e : Expr) × run f xs e ≡ f y (f x y)
t14 f x y = reify var
```

`reify` is generic in the evaluator: it reads the user's `run` function's clauses to learn which constructor stands for which operation. "What no clause reads is an atom." The solver library is built on it (`antt/lib/README.md`):

| Call | Proves |
| --- | --- |
| `ring (reify atoms) tt` | Identities of commutative (semi)rings and fields |
| `linarith (over L & h & k) (reify atoms) found tt` | Orders and equations from listed facts |
| `tauto (over L & h & k) (reify atoms) tt` | Classical propositional consequences |
| `order (over C & h & k) (reify atoms) tt` | Consequences of order and lattice laws |

"Each solver reads its goal by `reify`, runs a test on what was read, and is proved sound once." Searches (`Simplex`, `Groebner`) are unproved: "`found` stands for what they find, and a proved test checks it." This is the certificate pattern again: untrusted search, proved check ([verification](verification.md#9-untrusted-search-proved-check)).

### 13. Derived definitions per data type

AnTT has no `deriving`, but the elaborator generates fixed equipment for every data type (`antt/docs/elaborator/s6-derived-definitions.md`):

| Derived | What it is |
| --- | --- |
| `Y.no_confusion`, `Y.ap_c`, `Y.diag` | Constructors are injective and distinct |
| `Y.Below`, `Y.below`, `Y.rec_below` | Course-of-values recursion, used to compile deep patterns |
| `Y.set_by_fields`, `Y.discrete_by_fields` | `Y` is a set (decidable, for `discrete`) if its fields are, from `Prim.Derive` |

"A host may ask for none (`Built::derives_nothing`), since for many sorts they take long." `hlevel` uses these to prove `IsProp`/`IsSet` goals, which is what `deriving` would otherwise do.

### 14. Imported syntax: another language inside AnTT

A host plug-in can give AnTT a pair of delimiters whose contents are **another language's text**; the plug-in builds the term each use stands for (`antt/docs/surface-syntax.md`, "Imported syntax"):

```antt
from Host.code use syntax ⟦◌⟧, function

lemma : P ⟦len⟧ ⟦*src⟧

from R use syntax quote {◌}        -- a word before the pair: `quote { … }`
```

"From the opener to that closer the text is the plug-in's: nothing there is a comment or a quoted text of AnTT's." The term is "elaborated and kernel-checked like written text". This is the mechanism a language like Rattle could use to write `⟦x + 1⟧` inside a spec instead of maintaining an AnTT twin. **Rattle's released code doesn't use it**: no `.antt` file under `rattle/` imports a `syntax` item (we searched; the only uses are AnTT's own tests and tooling).

### 15. Native extensions

Big naturals, characters and strings are computed by Rust code the kernel trusts without comparing against the module's definition. It is how terms compute fast enough for step-limited kernel checks, and a trust boundary every verdict carries; details on [verification](verification.md#native-extensions).

### 16. Type-level computation in AnTT

AnTT is fully dependent, so type-level functions are ordinary definitions. The derive library's `Fields`/`Variants` (§4) compute record and sum types from lists; the IO specs compute predicates over the system-call log (`Copying` in `rattle/tests/programs/cat/specs/Lib.antt`, quoted on [effects](effects.md#2-io-is-a-log-of-exchanges)).

None of this reaches Rattle types. A clause is an AnTT proposition about Rattle values; a Rattle signature can't use an AnTT-computed type.

---

## 17. Scorecard vs Sam's goals

| Goal | Rattle (source) | AnTT (logic) | One line |
| --- | --- | --- | --- |
| Dependent types | **None** | **Strong** | Full dependent type theory for contracts; program types are Rust's, and dependency lives in ghost fields, ghost parameters and clauses |
| Mapped types | **None** | **Partial** | `Fields : List (Field Has) → Type 0` maps a description to a record type, but only the compiler can produce a description of a Rattle type |
| Runtime type reflection | **Partial** | n/a | Generic code gets layouts and witness tables at run time; users only get `TypeId`/`Any`, with downcasts provable at listed types |
| Runtime code/syntax reflection | **None** | **Partial** (static) | No run-time access, but every MIR body is an AnTT `Body` value and `reify` turns goals into expression data; both exist only at proof time |
| Literal types | **None** | **None** | Constants are visible to clauses by value (`types.LIMIT`), but no literal becomes a type |
| Derived structural types | **Partial** | **Partial** | The compiler derives AnTT mirrors of every type (`Rose-list`, `Node-option`) and proof-carrying derives; users write derives only as `macro_rules!` |

---

## What we take

- **Derives are generic functions over a reflected shape, with laws proved once.** Rattle's `Shape`/`Variants`/`derive-Ord`/`on_shape` is a working version of [§6.4](../../design.md#64-derivation). We take the structure (variants of fields, each with its `Has-T` evidence, a `view` into the generic sum) and open it to users: in our language `reflect(T)` returns that shape at `comptime`, so a library can write a derive the way core writes `derive-Ord`.
- **Proof-carrying derivation.** Every derived `eq`, `cmp`, `hash`, `clone`, `default` and `show` comes with what callers may assume, down to `Debug`'s exact bytes. Our derived codecs should ship their round-trip lemma the same way ([§1.4](../../design.md#14-crossing-between-real-code-and-the-engine)), and say nothing rather than something wrong where they can't prove it.
- **Derives can't see invariants.** Ghost fields are stripped before a derive runs. Our derived code should see a refined type's carrier and get the refinement back as an obligation, never inspect or construct proofs itself.
- **Macros splice values into the logic, not text.** A `$limit` in a clause becomes a `let`-bound variable. Whatever our syntax extension is ([open question 15](../../design.md#open-question-15-native-constructs-or-libraries)), generated laws should be built from typed terms, so a generator can't produce an ill-formed proposition.
- **Contracts stay in the source a reviewer reads.** A macro can't write a contract into another crate or take one from its caller. With our `gate @live reject (!changed (law _) _)` ([§13.3](../../design.md#133-gates)), generated laws need the same rule: a law's text is attributable to one definition.
- **Hygiene that reaches the proof names.** `check!overflow_add-sum`, `total!2`: macro-introduced names are marked wherever a person sees them, including goals and verdicts. Our generated obligations should be named the same way.
- **Proof by reflection as the extension mechanism for automation.** `reify` + a solver proved once replaces in-language tactic metaprogramming. That is a cleaner answer to [open question 4](../../design.md#open-question-4-smt-trust) than trusting more tactics: library-defined decision procedures whose soundness is a theorem, with untrusted search producing certificates (`found`) that a proved test checks.
- **Whole-function reflection keeps tools out of the TCB.** The borrow checker's derivation is data a proved checker runs ([verification](verification.md#proving-untrusted-generators-a-proved-checker)). Our refinement checker, IAM inference ([§11.2](../../design.md#112-iam-from-effect-rows)) and symbolic engine can emit data the kernel evaluates in the same way ([§9.2](../../design.md#92-trust)).
- **The IR is an inductive type in the logic.** MIR as `data Statement`, with a denotation into trees. If our verifier needs to state facts about closures *as code* (closure hashes, deploy diffs, [§8.2](../../design.md#82-closure-serialization)), the kernel-term syntax should likewise be an ordinary `data` type in the standard library, with `reflect` producing values of it.
- **Plug-in syntax delimiters.** `⟦◌⟧` / `quote { … }` from a host plug-in, elaborated and kernel-checked like written text, is a clean way to embed a foreign language's text (SQL, HTML, IAM policy JSON) in ours ([§11.4](../../design.md#114-typed-dom), [§11.5](../../design.md#115-dataframes-and-other-dsls)).

## What we leave

- **Two languages, with reflection only into the logic.** Rattle reflects code and types into AnTT because the program language can't talk about itself. One language whose definitions are the specification ([§3](../../design.md#3-principles)) makes the mirror types (`Rose-list`) and twins unnecessary.
- **Compiler-only reflection.** Users can't produce a `Shape` for their own derive, can't call `reify` on program types, and can't write tactics except as Rust plug-ins. We want `reflect`/`reify` as a library API at `comptime`, with the law `reify(reflect(T)) == T` ([§6.4](../../design.md#64-derivation)).
- **Constants computed by an unproved interpreter.** "What the compiler computes … is run and not proved." Our `comptime` runs the same total code the prover reasons about, so a computed type or constant needs no separate trust ([§8.1](../../design.md#81-three-stages)).
- **Generated names as the interface to proofs.** `if-y-gt100` renames when `LIMIT` changes; the skill tells agents "Never guess a name: copy it." Our obligations should be addressed by stable ids tied to source spans or `@id`s ([§13.1](../../design.md#131-identity)), not by names computed from expressions.
- **`macro_rules!` token matching as the derive language.** It works for Rust compatibility. We'd rather derives be functions over typed descriptions than token patterns.

## Questions for us

1. **Should `reflect` exist at run time at all?** Rattle gives the prover full syntax (MIR as data) and the running program almost nothing (`TypeId`). That is one answer to the parametricity conflict in [§8.3](../../design.md#83-reflection): reflection is total at proof time and absent at run time. Our "total but tracked by a `Reflect` effect" goes further. Do we have a run-time use case (closure shipping already uses hashes, not trees) that justifies it?
2. **Is `reify` the right user-facing reflection for proofs?** It reads a goal through the user's own evaluator (`run`). That avoids a fixed term-syntax API. Should our tactic library expose `reify` the same way, or a full `Syntax` type of kernel terms ([open question 2](../../design.md#open-question-2-reflection))?
3. **Where should derived-law proofs live?** Rattle proves each law once, generically, and per type only instantiates it. If our derivation is user-extensible, every user derive needs its own `on_shape`-style lemma. Do we require it (no derive without laws) or allow derives that say nothing, as Rattle does for recursive types with models?
4. **Recursive types inside containers.** AnTT needs a derived copy (`Node-list`) because data can't recur inside `List`. Does our kernel allow nested inductives directly (Lean does, with restrictions) so reflected shapes need no copies ([§4](../../design.md#4-core-calculus), [open question 7](../../design.md#open-question-7-quotients-and-canonical-forms))?
5. **Run-time witness tables.** Rattle compiles generics once and passes layouts at run time, so each generic is verified once. Our [§7.4](../../design.md#74-dispatch) plan monomorphizes known handlers. Do generic functions over `data` types also compile once, and can the generated "shape" from derivation double as the run-time layout table?

## Sources

Repository `anthropics/rattle` at commit `3237c1496bb7566637d2bacf51c67d8c984d4e56` (2026-12-17), read-only clone at `/tmp/rattle-src/rattle`. Nothing was executed. This research was done separately from the main language reading; its coverage is recorded here and in [overview](assessment.md#sources).

**Read in full**
- `rattle/docs/MACROS.md`
- `rattle/compiler/proving/statements/README.md` (all 615 lines: contracts as specs, trait methods, bounds, derived drops, clones, defaults, `Debug`, comparisons and hashes, invariants, `facts`, constants and statics, trait constants, const parameters, levels, field order, recursive types, cells, the prelude, imports, closures)
- `rattle/compiler/proving/derivation/README.md` (goals, answers, what a goal knows, inferred closure contracts, macros, proofs by hand)
- `rattle/logic/README.md`, `rattle/logic/checker/README.md`, `rattle/logic/semantics/README.md`
- `rattle/compiler/types/README.md`, `compiler/interpreter/README.md`, `compiler/body/README.md`, `compiler/known/README.md`, `compiler/lower/README.md`, `compiler/syntax/README.md`
- `rattle/tests/programs/orders/README.md` (named impls, `#[keyed_by]`)
- `rattle/library/core/specs/Derive.antt`; `rattle/library/core/specs/Derive/Shapes.antt` (first 80 lines); `Derive/Laws.antt` (first 60 lines)
- `rattle/compiler/syntax/expand/src/derive.rt`; `derive/projections.rt` (first 60 lines); `expand/src/antt_text.rt` (first 40 lines)
- `rattle/tests/language/macros/helpers/describe/src/lib.rt`; `tests/language/macros/fragments/src/main.rt` (the `Count` derive); `tests/prover/derives/shown/src/lib.rt` (first 80 lines); `tests/prover/derives/rings/src/lib.rt` (first 60 lines) and `rings/specs/Lib.antt`
- `antt/docs/elaborator/s6-derived-definitions.md`

**Read in part**
- `rattle/compiler/proving/proof-terms/README.md` (first 120 lines: what it writes, big ideas, checked operators, statics, unsupported bounds)
- `rattle/docs/GUIDE.md` (lines 236–285: generics, every type has a size, SIMD, named impls, what is missing); `rattle/docs/REFERENCE.md` (rule attributes, compile-time computation, generic code compiled once, the compiler may give up; grep of all headings and of derive/macro/const/ghost lines)
- `rattle/library/core/README.md` (lines 20–60: reading a contract, `x-mir`, `Self-mir`, `impl Owns`)
- `rattle/logic/semantics/language/src/Syntax.antt` (lines 41–70 and 259–320: `Ty`, `Term`, `Statement`, `Body`, `Function`); `rattle/logic/descriptions/src/DataType.antt` (first 60 lines)
- `rattle/compiler/elaborate/src/derived.rt` (first 70 lines); file listing of `compiler/syntax/expand/src` and `built_in/` (`debug`, `format`, `stringify`, `template`)
- `rattle/compiler/antt-facade/src/lib.rs` (head), `module.rs` (plug-in imports)
- `antt/docs/overview.md` (tactics row, embedding row, "Absent by design"); `antt/docs/surface-syntax.md` (§2.5 tactics; "Imported syntax", line 367); `antt/docs/primer-tactics.md` (lines 800–870: `reify`); `antt/docs/primer-language.md` (reserved words, `deriving`); `antt/lib/README.md` (lines 205–260: `reals` solvers and `solver/`); `antt/docs/native-extensions.md` (§1–4); `antt/docs/elaborator/messages-as-data.md` (§1–2); `antt/docs/packaging.md` (the `syntax` import line)
- `skills/rattle/SKILL.md`, `skills/rattle/references/*` (grep for macro, derive, reify, const, generic)

**Searches**
- Every `.rt` file under `rattle/` for `macro_derive` and for `derive()` rules that write `ensures` or `ghost`
- All `.antt`, `.md`, `.rs` and `.py` files for `use syntax` / `syntax ⟦` (no Rattle uses; AnTT tests and `tools/own-library-paths` only)
- `antt/docs`, `antt/README.md`, `antt/lib/README.md` for reify, reflect, quote, macro, notation, deriving, metaprogram

**Background**: the main language research (now [overview](overview.md) and its sibling pages) for everything not about metaprogramming.
