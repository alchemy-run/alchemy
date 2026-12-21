# TLA+, PlusCal and Quint: logic and types

TLA+ has no type system. Every value is a set (or a function, which is also a set in the logic), and "types" are predicates a spec states as an invariant, conventionally named `TypeOK`. TLA+ instead has *levels*: constant, state, action and temporal expressions, checked by the parser. Apalache added a type checker (Snowcat) driven by annotations in comments, because symbolic encoding to SMT needs sorts. Quint makes types part of the language (records with row variables, sum types, maps, sets, lists, no recursion) and adds *modes*, which are TLA+'s levels refined and checked by an inferred read/update effect system. For our purposes the interesting parts are the untyped-to-typed migration path, Quint's row-polymorphic records, and the mode lattice as an effect system for verification code. Back to [overview](overview.md).

Terms used on this page:

- **Level** (TLA+): what an expression may mention. Constant level: only constants. State level: unprimed variables. Action level: primed and unprimed variables (a relation between two states). Temporal level: formulas over whole behaviors (`[]`, `<>`).
- **Behavior**: an infinite sequence of states. A spec is true or false of a behavior.
- **Row type / row polymorphism**: a record type with a variable standing for "any other fields", so a function can accept every record that has at least the fields it reads.
- **Mode** (Quint): a qualifier on a definition (`pure def`, `def`, `action`, `temporal`, ...) that says which levels it may touch.

---

## Values in TLA+: everything is a set

TLA+ is ZF set theory with `CHOOSE` (Hilbert's ε) and a few built-in structures. Integers, strings, records, tuples, sequences and functions are all values of one universe; a record is a function from strings, a sequence is a function from `1..n`, a tuple is a sequence.

```tla
\* (sketch) all of these are values of the same untyped universe
x == 3
s == {1, "a", <<1, 2>>, [a |-> 1]}       \* a heterogeneous set is fine
f == [n \in 1..3 |-> n * n]               \* a function
r == [name |-> "p1", stage |-> "working"] \* a record = function on {"name","stage"}
q == <<1, 2, 3>>                          \* a tuple = sequence = function on 1..3
DOMAIN r = {"name", "stage"}              \* records have a domain like functions
```

`TypeOK` is how a TLA+ spec states its types: an ordinary invariant checked by TLC like any other. A type error is a state where it is false, found by search, not at parse time.

```tla
\* (real, from Specifying Systems' HourClock: the "type" is a state predicate)
HCini  ==  hr \in (1 .. 12)
HCnxt  ==  hr' = IF hr # 12 THEN hr + 1 ELSE 1
HC  ==  HCini /\ [][HCnxt]_hr
THEOREM  HC => []HCini
```

When TLC compares values of incomparable kinds (a string with a set) it stops with an error; model values (uninterpreted constants in the `.cfg`) compare with anything, which can hide bugs. TLC's docs introduce "typed model values" as a patch: a model value named `x_1` has type `x` and TLC "reports an error if it tries to compare a typed model value to anything other than a model value of the same type or an untyped model value" (`current-tools.md`, real).

### Numbers and text

TLA+ integers are mathematical (`Integers`, `Naturals`, `Reals` modules); TLC "cannot handle natural numbers greater than 2^31 - 1" (`current-tools.md`). Apalache translates integers to SMT integers and does not distinguish `Nat` from `Int`; reals are "not supported, not a priority". Quint has arbitrary-precision `int` in the TypeScript evaluator, i64 only in the Rust evaluator from v0.31.0 until v0.34.0 restored big integers there ("integer literals outside the i64 range were rejected with `QNT600`", CHANGELOG v0.34.0). No floats anywhere, which is why these languages fit SMT well.

Strings are weak in all three. TLA+ defines strings as sequences of characters but TLC "does not regard them as first-class sequences"; Apalache maps each string literal "to a unique uninterpreted constant" and does not support `STRING`; Quint: "You cannot do much with strings. They can be compared for equality and inequality ... In this sense, strings are just more liberal identifiers." RFC007 (foreign calls, 2023) names "the absence of string manipulation" as "the most glaring omission" for engineers, and decides against adding string theory because "we should not introduce hard problems, if they are caused by non-functional features such as the user interface."

### Levels

Levels are TLA+'s only static discipline: the parser (SANY) checks that `'` is not applied twice, that `[]` does not appear inside an action, and so on. Lamport's book introduces them only in the semantics chapter; Quint's manual says "the lack of such a clear separation causes lots of confusion".

| Level | May mention | Example |
| --- | --- | --- |
| Constant | constants, constant operators | `N > 0` |
| State | + unprimed variables | `hr \in 1..12` |
| Action | + primed variables | `hr' = hr + 1` |
| Temporal | + `[]`, `<>`, `WF`, `SF`, `~>` | `[]<>(hr = 12)` |

---

## Apalache's Snowcat: types in comments

Apalache needs types to choose SMT sorts. Its checker, Snowcat, reads annotations from TLA+ comments, so annotated specs still parse in SANY and run in TLC. Snowcat refuses unannotated variables and constants.

```tla
\* (real, test/tla/LamportMutexTyped.tla in the Apalache repo, abridged)
VARIABLES
    \* @type: Int -> Int;
    clock,
    \* @type: Int -> (Int -> Int);
    req,
    \* @type: Int -> Set(Int);
    ack,
    \* @type: Set(Int);
    crit

  \* @typeAlias: message = { ... };
  \* @type: Int -> (Int -> Seq($message));
```

The error is one missing annotation at a time (real, Snowcat tutorial):

```
Typing input error: Expected a type annotation for VARIABLE clock
```

Snowcat's first record typing was knowingly imprecise. ADR-014 (2021) explains: given a set of differently shaped records, the checker "assigns the type `Set([type: Str, a: Int, b: Int])` to `S`. As a result, one can write the expression `m.a > m.b`, which does not make a lot of sense". The fix was row types plus an explicit `Variants` module, at the cost that users "modify their specs to use the variant operators". Apalache's "Known issues" page still calls its record discipline "the current (unsound) typing discipline".

```tla
\* (real, Apalache docs, "Variants")
\* @typeAlias: drink =
\*     Water({ sparkling: Bool })
\*   | Beer({ malt: Str, strength: Int });
\*
\* @type: Bool => $drink;
Water(sparkling) == Variant("Water", [ sparkling |-> sparkling ])

LET Drinks == { Water(TRUE), Water(FALSE), Beer("Radler", 2) } IN
\E d \in VariantFilter("Beer", Drinks):
    d.strength < 3
```

The migration lesson: untyped TLA+ idioms (records tagged with a `type` string, heterogeneous sets) had to be replaced by typed constructs before the symbolic checker could reason soundly. A constructed variant with no annotation gets an *open* row type, `Apple(Str) | a`.

---

## Quint's types

Quint uses "the same type system as in Apalache" (lang.md, "Type System 1.2"), with its own syntax, a constraint-based checker written for Quint (ADR005), and mandatory annotations on `var` and `const`. The manual explains the reversal: "In the earlier versions of Quint, we allowed the user to omit types altogether. In retrospect, we find this to be a bad idea."

| Type | Syntax | Notes |
| --- | --- | --- |
| Basic | `bool`, `int`, `str` | `int` is unbounded |
| Uninterpreted | `type MY_TYPE` | A type with no constructors, like a TLC model value |
| Type variable | `a` ... `z` | Lower-case single letters |
| Set, list | `Set[T]`, `List[T]` | Lists 0-indexed (TLA+ sequences are 1-indexed) |
| Tuple | `(T1, T2, ...)` | `()` is unit |
| Record | `{ f1: T1, f2: T2 }`, row `{ f: T | r }` | Structural |
| Map | `T1 -> T2` | TLA+ functions; `keys()` is `DOMAIN` |
| Operator | `(T1, ..., Tn) => R` | Not first-class values |
| Sum | `type T = L1(T1) \| ... \| Ln(Tn)` | Tagged; `match` with mandatory exhaustiveness |
| Polymorphic alias | `type Option[a] = Some(a) \| None` | Type constructors |

Errors are located and coded (real, `integration-tests/lang/io.md`):

```
Error [QNT000]: Couldn't unify str and int
Trying to unify str and int

  at ./testFixture/TrivialTypeError.qnt:2:7
  2:   val x : int = "not an int"
           ^

error: typechecking failed
```

### Records with rows

Quint records are structural and support row variables, so a type can say "at least these fields". The spread syntax `{ ...r, f: e }` is TLA+'s `[r EXCEPT !.f = e]`.

```quint
// (real, quint/testFixture/apalache/genericRowParam.qnt)
module base {
  type Generic[other] = { foo: int | other }
  var s: Generic[other]
}

module genericRowParam {
  import base.*
  type Concrete = Generic[{ bar: bool }]

  action init = s' = { foo: 1, bar: true }
  action step = s' = if (s.bar) { ...s, foo: s.foo + 1 } else s
}
```

Choreo, the distributed-protocol framework, uses an open row in a parameter so one helper works over every message kind that has `src` and `round` (real, `choreo/custom-effects-extensions.mdx`):

```quint
pure def equivocation_in(n: Node, evidence: Set[{ src: Node, round: Round | other }]): bool = {
  tuples(evidence, evidence).exists(((e1, e2)) => {
    e1 != e2 and e1.src == n and e2.src == n and e1.round == e2.round
  })
}
```

This is row polymorphism in Leijen's style (ADR-014 cites "Extensible records with scoped labels"), which is the theory behind TypeScript-like "has at least these fields" typing. There are no mapped types, no `keyof`, no type-level computation over rows ([metaprogramming](metaprogramming.md#type-level-computation)).

### Sum types

Sum types replace TLA+'s tagged-record idiom. `match` must be exhaustive; the manual removes TLA+'s `CASE` because "If two branches are evaluated to `TRUE` in the same state, then one of them is deterministically chosen with `CHOOSE` (there is no predefined way of telling which one is chosen)".

```quint
// (real, lang.md)
type Elem = S(str) | I(int)
val mySet: Set[Elem] =  Set(S("Foo"), I(1), S("Bar"), I(2))
val transformMySet: Set[Str] = mySet.map(e => match e { S(s) => s | I(_) => "An int"})
```

Projecting one variant from a set needs `filterMap`; the Choreo tutorial says "We hope to add an easier way of doing this to Quint soon".

### Literal and union types

None. Strings are not singleton types; `"A" | "B"` is not a type. Enumerations are sum types with nullary constructors (`type Stage = Working | Prepared | Committed | Aborted`). Untagged unions do not exist; TLA+ itself has them trivially (any set), which is what made types hard to retrofit.

### No recursion, no first-class operators

Quint: "there are **no recursive operators** (though you can fold over a list or a set)". Lambdas "can be only passed as arguments to other operators. They cannot be freely assigned to values or returned as a result of an operator." Apalache dropped TLA+'s recursive operators after 0.23.1 in favour of `ApaFoldSet` and `ApaFoldSeqLeft`. TLAPS, conversely, does not support recursive *operators* but handles recursive *functions*. The reason is encoding: a fold over a finite set unrolls into SMT; general recursion does not.

```quint
// (sketch) recursion is replaced by folds
pure def sum(xs: List[int]): int = xs.foldl(0, (acc, x) => acc + x)
```

### Generics, traits, type classes

Parametric polymorphism only (Hindley–Milner-style schemes from the constraint solver). No type classes or traits; ADR005 notes the language avoids "ambiguity present in TLA+, eliminating the need for ad-hoc polymorphism". Built-in operators are monomorphic per kind (`iadd`, `imul`) behind infix syntax.

### Dependent and refinement types

None. Properties that a dependent language would express in types (`votes ⊆ participants`, `stages.keys() == participants`) are invariants, and in the Lean path ([verification](verification.md#quint-and-lean-proofs-through-veil)) they become a Lean `structure` of propositions. The 2PC proof's `Inv` record is effectively a refinement of the state type written after the fact:

```lean
-- (real, examples/classic/distributed/TwoPhaseCommit/two_phase_commit_proofs.lean, abridged)
structure Inv (ps : Std.ExtTreeSet String compare) (s : State (FieldAbstractType ps)) : Prop where
  consistency : ∀ q ∈ Quint.Set.tuples2 ps ps,
    ¬(Quint.Map.get s.stages q.1 = .Committed ∧ Quint.Map.get s.stages q.2 = .Aborted)
  stageDomain : ∀ p, p ∈ s.stages ↔ p ∈ ps
  votesSent : ∀ p ∈ s.votes, Message.ParticipantPrepared p ∈ s.messages
  -- ...
```

---

## Quint modes are an effect system

Quint's manual introduces six modes "similar in spirit to TLA+ levels, but more refined": Stateless, State, Non-determinism, Action, Run, Temporal. A definition's qualifier declares its mode; the checker infers effects and rejects a body that does more than its qualifier allows.

| Qualifier | Mode | May |
| --- | --- | --- |
| `pure val`, `pure def` | Stateless | Read parameters only |
| `val`, `def` | State | Read state variables |
| `nondet x = oneOf(S)` | Non-determinism | Pick a value (only inside actions) |
| `action` | Action | Read and assign `x' = e` |
| `run` | Run | Sequence actions (`then`, `reps`, `expect`, `fail`) |
| `temporal` | Temporal | `always`, `eventually`, `next`, `weakFair`, ... |
| `invariant`, `observation` | State | A `val` collected by name by the tools |

The subsumption order (real, lang.md): "action mode and temporal mode are incomparable. This is intentional: We do not want to mix actions with temporal formulas."

| More general mode | Less general modes |
| --- | --- |
| State | Stateless |
| Non-determinism | Stateless, State |
| Run | Stateless, State, Action |
| Action | Non-determinism, Stateless, State |
| Temporal | Stateless, State |

### The effect system behind the modes

ADR004 (Gabriela Moreira, 2023) defines effects `Read[vars]`, `Update[vars]`, `Temporal[vars]`, with *entity variables* standing for unknown sets of state variables, and effect polymorphism through quantified effect variables. It is a separate system from types: "there's no evidence of a need to correlate both systems, so we chose a standalone effect system for the isolation simplicity."

```
// (real, ADR004) inferred effects
var x: int
var y: int

pure def P(a) = a + 1 // (Read[r1] & Temporal[t1]) => Read[r1] & Temporal[t1]
def S(a) = y + a      // (Read[r1] & Temporal[t1]) => Read['y', r1] & Temporal[t1]

action A1 = x' = x + 1 // Read['x'] & Update['x']
action A2 = x' = S(1)  // Read['y'] & Update['x']
```

`pure` means "adds no read", not "reads nothing": ADR004 chose that "a definition is considered pure if it does not add any read effect on top of the effects that the parameters may carry", so `+` stays usable on state variables. This is exactly the row-polymorphic effect idea (Koka, Effekt) applied to state access.

The checker uses the effects for two errors (real, ADR004):

```
test.qnt:4:3 - error: [QNT200] def operators may only read state variables, but operator `bar` updates variables 'x'. Use action instead.
4:   def bar(y) = x' = y
     ^^^^^^^^^^^^^^^^^^^
```

And (real, ADR004):

```
test.qnt:5:5 - error: [QNT202] Multiple updates of variable x
5:     x' = 1,
       ^^^^^^
```

The second is a linearity check: every state variable is assigned at most once per step, and (checked separately) every variable is assigned in every step. Apalache enforces the same contract on TLA+ ("For every variable `x` declared with `VARIABLE`, there is exactly one assignment of the form `x' := e` in every symbolic transition"). A step is a function from the old state to a new state, and the effect system proves it is total and single-valued per variable.

Implementation note from ADR004: unifying unions of entity variables is "too complicated to implement", so the checker introduces hashed variables (`r1#r2#r3`) as a workaround. ADR005 admits the type system has no proofs: "we don't get any proven properties that a state-of-the-art system would provide."

### What a mode system buys a verifier

| Mode boundary | What the tools exploit |
| --- | --- |
| Stateless vs State | Pure definitions can be lifted to Lean as plain functions (`quint_library` declares "its definitions that read no state") and proved once for all specs |
| State vs Action | Invariants are state predicates; actions are transitions; the SMT encoding treats them differently |
| Non-determinism | The simulator samples, Apalache makes the value symbolic, TLC enumerates, `--mbt` records each pick |
| Action vs Temporal | Temporal formulas never appear in transitions, so model checkers can assume `Init /\ [][Next]_vars` |
| Run | Scenarios are written as programs over actions and become tests |

---

## Ownership and linearity in the types

None in values. The only linearity is the per-step "assign each variable exactly once" rule above, which is a property of actions, not of values. Values are immutable mathematical objects; there is no aliasing to track ([memory](memory.md)).

## Soundness and known holes

| Layer | Status |
| --- | --- |
| TLA+ logic | Has a formal semantics (Lamport's TLA papers; Part III of *Specifying Systems* defines the operators and the meaning of a module; chapter numbers not re-verified for this page). TLAPS reasons about it; there is no machine-checked semantics of all of TLA+ |
| TLC | Evaluates; reports errors when it cannot (unbounded `CHOOSE`, `Nat` greater than 2^31 - 1, infinite sets). `Any` and untyped model values can make it "verify incorrect modules" (its docs). FuzzTLA (2026) found 4 TLC defects causing incorrect verdicts |
| Snowcat | Self-described unsound record typing for some patterns ("Known issues") |
| Quint types | Custom constraint system, "no proven properties" (ADR005); untested corners showed up as crashes fixed in 2026 (e.g. arity errors "instead of crashing with an internal unification error", v0.34.0) |
| Translation Quint → TLA+ | Goes through Apalache's pretty printer; Quint post-processes it "to fix issues in its pretty printer" (v0.33.0); name collisions between `a::x` and `a_x` produced "a different model" before an unreleased fix (CHANGELOG) |
| Translation Quint → Lean | New (v0.35.0); its CHANGELOG lists fixes for identifiers like `st`, `th`, `x_conc` colliding with generated names |

The table matters for any design that emits another tool's language: every translation boundary in this ecosystem has had silent-mismatch bugs.

## Comparison with TypeScript

| Feature | TypeScript | Quint | TLA+ |
| --- | --- | --- | --- |
| Structural records | Yes | Yes, with explicit row variables | Records are functions |
| Literal types | Yes | No | No types |
| Untagged unions + narrowing | Yes | No; sum types + `match` | Any set |
| Mapped/conditional types | Yes | No | No |
| Effects in signatures | No (effect-ts encodes them in `Effect<A, E, R>`) | Inferred, checked against modes | Levels only |
| Recursion | Yes | No | Yes (functions and operators) |

## Sources

- Quint `docs/content/docs/lang.md` (language manual, read in full): types, modes, records, sums, no recursion, lambdas, `case` removal
- Quint ADR004 (effect system) and ADR005 (type system), read in full: effect notation, inference rules, error messages, design rationale
- Quint `docs/content/docs/faq.mdx` (pure vs def, val vs def), `choreo/custom-effects-extensions.mdx` (row-typed parameter), `choreo/tutorial.mdx` (`filterMap` note)
- Quint `quint/integration-tests/lang/io.md` (real error output), `quint/testFixture/apalache/genericRowParam.qnt`, `examples/classic/distributed/TwoPhaseCommit/*`, RFC007 (strings), CHANGELOG
- Apalache docs: `apalache/features.md` (supported constructs, strings, integers), `apalache/known-issues.md`, `tutorials/snowcat-tutorial.md`, `lang/variants.md`, `adr/014adr-precise-records.md`, `apalache/principles/assignments.md`; `test/tla/LamportMutexTyped.tla`
- tlaplus `general/docs/current-tools.md` (TLC limitations, typed model values, `Any`)
- tlaplus/Examples `SpecifyingSystems/HourClock/HourClock.tla`
- tlapm `doc/web/content/Documentation/Unsupported_features.html`
- Konnov, "Who Checks the Model Checkers: Hardened Testing of TLA+ Tools", arXiv 2612.06013 (abstract), https://arxiv.org/abs/2612.06013
