# TLA+, PlusCal and Quint: metaprogramming

Short page, because there is little. TLA+'s abstraction mechanisms are definitions that behave like macros (every use is replaced by the body), higher-order operators and `LAMBDA`, and module instantiation with substitution (`INSTANCE M WITH x <- e`), which is how refinement is expressed. The model-checker configuration file adds a second substitution layer (`foo <- bar`), and TLC lets Java classes replace modules. PlusCal is the one real metaprogramming artifact: a surface language translated into TLA+ inside the same file. Quint keeps instances (`import M(c = e) as I`), flattens everything before any tool runs, and recently gained a second translation target: a Lean elaborator (`quint_module "spec.qnt"`) that turns a Quint file into Lean definitions at Lean's compile time. Records double as runtime reflection (`DOMAIN r`, `fieldNames`). There is no type-level computation, no macros, and no quoting. Back to [overview](overview.md).

Terms used on this page:

- **Operator**: a TLA+ definition `F(x) == e`; not a value, so it cannot be stored, only applied or passed to another operator.
- **Instantiation**: `INSTANCE M WITH p <- e` copies module `M`'s definitions with each constant or variable `p` replaced by an expression `e`.
- **Refinement mapping**: the substitution in an instantiation that expresses an abstract spec's variables in terms of a concrete spec's.
- **Flattening** (Quint): replacing imports and instances with copied definitions so downstream tools see one module.

---

## Operators behave like macros

A TLA+ definition is an abbreviation. Apalache implements this literally: "Every application of `F` is replaced with its body" (features page); `LET` definitions are "replaced with the expressions"; `LOCAL` definitions become `LET`s. Higher-order operators take operator arguments, and `LAMBDA` creates anonymous ones.

```tla
\* (real, tlaplus/Examples TLC/TLCMC.tla) an operator taking an operator argument
SetToSeqs(set, Filter(_)) == UNION {{perm \in [1..Cardinality(set) -> set]:
                            Filter(perm)}}
SetToDistSeqs(set) == SetToSeqs(set,
                    LAMBDA p: Cardinality(SeqToSet(p)) = Cardinality(set))
```

Quint keeps the restriction that operators are not values: lambdas "can be only passed as arguments to other operators. They cannot be freely assigned to values or returned as a result of an operator." Higher-order use is through `map`, `filter`, `fold`, `mapBy`.

User-defined infix operators exist in TLA+ (`x (+) y == {x, y}`), which is one reason for its several import forms (lang.md: "Apparently, `EXTENDS` and anonymous instances are needed to define fancy operators"). Quint removes them.

## Instantiation with substitution

`INSTANCE` is TLA+'s only parameterization mechanism, and it is a substitution: every constant and variable of the instantiated module is replaced, by default by the same-named symbol in scope.

```tla
\* (real, SpecifyingSystems/CachingMemory/WriteThroughCache.tla)
M == INSTANCE InternalMemory WITH mem <- wmem

\* (real, Paxos/Paxos.tla) substitutes Paxos's defined `votes` for Voting's variable `votes`
V == INSTANCE Voting
THEOREM Spec => V!Spec
```

Parameterized instances (`IM(x) == INSTANCE M`) are allowed in TLA+ and used with `\EE` for hiding; TLC "cannot handle definitions that comes from a parametrized instantiation" and Apalache does not support them either.

Quint's version:

```quint
// (real, lang.md)
import Voting(Value = Set(0, 1), Acceptor = Acceptor, Quorum = Quorum) as V
val MyValues = V::Value

// (real, two_phase_commit.qnt) an instance per model size
module two_phase_commit_3 {
  import two_phase_commit(participants = Set("p1", "p2", "p3")).*
}
```

The type checker validates overrides (real error, `io.md`): `Error [QNT201]: Instance overrides must be pure, but the value for c reads variables 'x'`. Before any tool runs, Quint flattens all instances into copies of definitions with fresh IDs (ADR007), a step that in 2023 had "intrinsic problems" and needed a rewrite, and in 2026 still had name-collision bugs at the TLA+ boundary (`a::x` vs `a_x`, unreleased CHANGELOG).

## The configuration file as a second substitution layer

TLC models are built from the spec plus a `.cfg` that assigns constants and can replace definitions:

```tla
\* (real, MCPaxos.cfg)
CONSTANTS
  a1=a1  a2=a2  a3=a3  v1=v1  v2=v2
  Acceptor <- MCAcceptor
  Value    <- MCValue
  Ballot <-[Voting] MCBallot
SYMMETRY MCSymmetry
```

`<-` replaces a symbol with a definition from the module (`Nat <- 0..2` is the documented trick to make `Nat` finite); `=` introduces model values (uninterpreted constants). `foo <- [Mod] bar` replaces only inside module `Mod`. This is metaprogramming in the sense of rewriting the spec before checking, and it is where many TLA+ bugs hide: the checked model is not the spec.

## Java module overrides

"TLC permits definitions from a module *M* to be overridden by Java code in a file *M*.class" (`current-tools.md`). The TLA+ definition stays as the meaning; Java supplies the implementation. `TLC!Permutations`, `Sequences`, and CommunityModules' JSON operators work this way. The trust issue is the same as Lean's `@[implemented_by]`: nothing checks that the Java agrees with the TLA+ (the FuzzTLA report, arXiv 2612.06013, counts 2 issues in the Community Modules' Java overrides).

## PlusCal: a translated surface language

PlusCal source lives inside a comment in the `.tla` file; the translator writes TLA+ between markers in the same file. The generated text is ordinary TLA+ that users read and sometimes edit.

```tla
\* (real, test-model/dekker.tla, abridged)
(*--algorithm dekker
variables flag = [t \in Threads |-> FALSE], next_thread \in Threads;
define
  AtMostOneCritical == \A t1, t2 \in Threads:
    t1 /= t2 => ~(pc[t1] = "CS" /\ pc[t2] = "CS")
end define;
fair process thread \in Threads
begin
  P1: flag[self] := TRUE;
  ...
end process;
end algorithm;*)
\* BEGIN TRANSLATION
VARIABLES flag, next_thread, pc
...
P1(self) == /\ pc[self] = "P1"
            /\ flag' = [flag EXCEPT ![self] = TRUE]
            /\ pc' = [pc EXCEPT ![self] = "P2"]
            /\ UNCHANGED next_thread
...
Spec == /\ Init /\ [][Next]_vars
        /\ \A self \in Threads : WF_vars(thread(self))
\* END TRANSLATION
```

What the translator does: one action per label, an explicit `pc` function (the program counter, which also becomes visible to properties: `pc[t] = "CS"`), `UNCHANGED` for every untouched variable, `self` for the process id, `fair process` to `WF_vars`, and a `Terminating` disjunct. PlusCal has procedures with a call stack (also translated into state), `either`/`or`, `with`, `await`, `goto`, and two syntaxes (P-syntax shown above, C-syntax in `DieHard.tla`).

Two failure modes are documented. Divergence: the 1.8.0 release notes mention a "Re-worked PlusCal/TLA+ divergence warning" because users edit the translation and the source drifts. Expressiveness: Quint's FAQ reports "situations where the expressiveness constraints imposed by PlusCal were a problem for some of our systems". AWS in 2014: "engineers often find it easier to begin with PlusCal", and "PlusCal users do need to be familiar with TLA+ in order to write rich expressions".

## Quint's Lean elaborator: compile-time code generation in the other direction

`quint_module` is a Lean command that reads a `.qnt` file (or the JSON IR) during Lean elaboration and generates declarations: "its types become Lean types, its pure definitions Lean definitions, its state variables and actions a Veil module." `#gen_steps` then generates the transition relation as Lean inductive types, and `#gen_theorems` generates proof obligations for Veil's SMT backend.

```lean
-- (real, lean/README.md)
import Quint

quint_module "two_phase_commit.qnt" (main := two_phase_commit_3)

#model_check {} {}

end two_phase_commit_3
```

```lean
-- (real, lean/README.md) declare state-free definitions once, prove them once
quint_library "library.qnt" (main := clamp)

theorem clamp.read_under (LIMIT x : Int) (h : x ≤ LIMIT) : clamp.read LIMIT x = .Under x := by
  simp [clamp.read, h]
```

This is metaprogramming hosted by Lean, not by Quint: Quint has no macros of its own. It shows a workable division: a small, restricted spec language for engineers, and a host with full metaprogramming and a kernel for the proof engineers.

## Type-level computation

None. No type functions, no conditional or mapped types, no `keyof`. The only "types computed from types" are row variables in records (`type Generic[other] = { foo: int | other }`) and type-constructor aliases (`type Option[a] = Some(a) | None`) ([type-system](type-system.md#records-with-rows)).

## Derived structural types

None. Nothing derives a codec, an equality, an order or a generator from a type. The closest thing is that every value has one serialization (ITF) defined by its kind, and `quint run --mbt` traces can be deserialized into Rust types with `itf-rs` and serde derives on the Rust side.

## Compile-time execution

None beyond constant folding in tools. Apalache evaluates constant expressions where needed (ranges `a..b` need constant bounds: "Sometimes, `a..b` needs a constant upper bound"). TLC computes `ASSUME`s and constant definitions before the search; `TLCSet` in an `ASSUME` initializes per-worker registers.

## Runtime reflection

Values are inspectable because they are sets and functions. A record's field names are its domain; Quint exposes it and gives string-keyed normal forms that tools (not users) are meant to use:

```quint
// (real, lang.md)
r.fieldNames()            // DOMAIN r
field(r, "fld")           // r.fld, "fld" a string literal
variant("L_k", x)         // L_k(x)
matchVariant(L_k(x), "L_1", (x_1) => e_1, ..., (x_n) => e_n)
// "The Quint normal form is especially convenient for programs, so they should communicate in this form."
```

TLC exposes its own state to the spec being checked, which is reflection over the checker rather than over code (real, `current-tools.md`):

```tla
TLCGet("level")      \* length of the path from an initial state to this state
TLCGet("diameter")
TLCGet("distinct")   \* number of distinct states found
TLCSet("exit", TRUE) \* stop
ToString(v)          \* the TLA+ expression whose value equals v
```

Trace validation relies on `TLCGet("stats").diameter` as its acceptance check, and the KVsnap example uses `TLCGet("level") > 7` in a "bait" invariant to make TLC print a deep trace. Debug printing: `Print`, `PrintT` in TLC; `q::debug(msg, value)` in Quint.

There is no code reflection: no way to obtain the AST of an action from inside a spec. The tools see the AST, and the JSON IR (`quint parse --out`) is the external interface; Quint describes itself as "CLI-first" with "intermediate transpiler outputs ... available in JSON".

## DSL support

Library-level only. Quint's "spells" are modules of common definitions ("There is nothing special about these definitions"). Choreo is a framework module that fixes the shape of a distributed-protocol spec (types `Message`, `StateFields`, `CustomEffects`, a `main_listener`, `choreo::step`), which is the closest thing to a DSL ([effects](effects.md#effects-as-data-choreo)). Literate specs extract Quint blocks from Markdown with `lmt` (` ```quint myspec.qnt += `).

## Limits, soundness, cost

| Mechanism | Risk |
| --- | --- |
| `.cfg` substitutions (`<-`) | The checked model differs from the spec; errors silent |
| Java overrides | Implementation not checked against the TLA+ definition |
| PlusCal translation | Users edit generated TLA+; source and translation diverge |
| Quint flattening, TLA+ printing, Lean elaboration | Every boundary has had silent mismatch bugs (CHANGELOG 2026 entries) |

## Scorecard against the six goals

| Goal | TLA+ / PlusCal | Quint | Note |
| --- | --- | --- | --- |
| Dependent types | No (untyped) | No | Properties are invariants; the Lean path is where dependent types appear |
| Mapped types | No | No | Rows only describe "at least these fields" |
| Runtime type reflection | Partial: `DOMAIN r` gives record fields; no types to reflect | Partial: `fieldNames`, string-keyed normal forms | Reflection over values, which are self-describing |
| Runtime code reflection | No | No (JSON IR is external) | TLC reflects its own search state (`TLCGet`) |
| Literal types | No | No | Enums are nullary sum constructors |
| Derived structural types | No | No | ITF gives one serialization per kind, not derived per type |

## Sources

- Quint `lang.md` (instances, namespaces, lambdas, normal forms), ADR007 (flattening), `literate.md`, `faq.mdx` (PlusCal, spells), `design-principles.md`, `builtin.md` (`q::debug`), `integration-tests/lang/io.md`, `lean/README.md`, CHANGELOG
- Apalache `docs/src/apalache/features.md`
- tlaplus `general/docs/current-tools.md` (Java overrides, `TLCGet`/`TLCSet`, `ToString`, `.cfg` replacement), `changelogs/ch1_8_0.md`, `test-model/dekker.tla`, `test-model/DieHard.tla`
- tlaplus/Examples: `TLC/TLCMC.tla`, `Paxos/Paxos.tla`, `Paxos/MCPaxos.cfg`, `SpecifyingSystems/CachingMemory/*`, `KeyValueStore/MCKVsnap.tla`
- Newcombe et al. 2014 (PlusCal quotes), https://lamport.azurewebsites.net/tla/formal-methods-amazon.pdf
- Konnov, "Who Checks the Model Checkers", https://arxiv.org/abs/2612.06013 (abstract)
