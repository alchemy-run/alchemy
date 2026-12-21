# Elixir: verification

Back to [overview](overview.md).

Elixir has no proof system, no contracts and no kernel. What it has is a layered set of *evidence*: Dialyzer's success typings (no false positives), the new gradual type system (proved sound on a core calculus, with machine-checked work mentioned for 1.21 but not published as far as this research found), property-based testing (StreamData, PropEr, including stateful models), systematic concurrency testing (Concuerror), and TLA+ models used by the OTP team for VM protocols. The interesting lesson for a verification-oriented language is the BEAM community's bias: tools that *never* produce false alarms (Dialyzer) won adoption early, and the new type system was designed to emit warnings only for code that will certainly fail when its inputs are dynamic.

## 1. Dialyzer: success typings

A **success typing** for a function is a type outside which the function *certainly* fails; Dialyzer infers these by over-approximation and reports only contradictions, so it has no false positives but many false negatives. It reads `@spec`s and checks them against inferred success typings. **(sketch)**

```elixir
@spec double(integer()) :: integer()
def double(x), do: x * 2

def bad, do: double(:atom)
# Dialyzer: "The call double(:atom) will never return since it differs in
#            the 1st argument from the success typing arguments: (number())"   (message shape from memory, not copied)
```

The design-principles paper: Dialyzer "is a static analysis tool that detects errors with a discipline of no false positive, while our static type system ensures soundness, that is, no false negative. Dialyzer lacks support for conditional types or intersection types … and record types are parsed but not used." Dialyzer builds a PLT (persistent lookup table) of dependencies; OTP 26 added an incremental mode, OTP 28 implemented EEP 69 nominal types (Dialyzer-only). In Elixir it is run through the `dialyxir` package; the typespecs reference now warns that typespecs "may be phased out".

## 2. The type system as a verifier

What the compiler proves today, with no annotations: a call is reported when **all** materializations of its argument's type fail (for `dynamic()` inputs) or when its static type does not fit (for static inputs); a clause is reported redundant when the types reaching it are empty; a `case` is incomplete when the matched type is not covered by surely-accepted types. Formal results from the LMCS paper (Castagna & Duboc 2026): **(real, statements)**

> If a closed expression is of type t, then it either diverges, or produces a value of type t, or fails on a dynamic check either of the virtual machine or inserted by the programmer.

| Theorem | Covers |
| --- | --- |
| 2.3 / 3.1 Static soundness | Programs typed without "ω-rules" (no possibly out-of-range projections) and without `dynamic()` |
| 2.4 / 3.2 ω-soundness | Programs typed using rules that emit warnings: may additionally fail on those projections |
| 2.5 / 3.3 Gradual soundness ("erasure soundness") | Programs with `dynamic()`: may additionally fail on a VM or guard check, never produce a wrong-typed value silently |
| E.6, F.12 | Decidability of multi-arity and weak/strong arrow subtyping |

The proofs are on paper (appendices B–F, ~70 pages). The 1.21 changelog states: "Several techniques, such as property-based testing, fuzzing, and proof assistants have been used to uncover bugs in the compiler and the type system." No public mechanized proof was found for this page; treat "proof assistants" as unverified detail.

Empirical evidence of precision is in [type-system](type-system.md#12-precision-evidence) (If-T benchmark 12/13, dead code found in Phoenix, LiveView, Postgrex, FLAME).

## 3. Property-based testing

**StreamData** provides generators and `check all` in ExUnit (`ExUnitProperties`); **PropEr** (Erlang) and the commercial **QuickCheck** (Quviq) add **stateful** testing: a model of a system as a state machine, from which random command sequences are generated, run against the real implementation, and shrunk on failure. **(sketch)**

```elixir
use ExUnitProperties

property "reverse is an involution" do
  check all list <- list_of(integer()) do
    assert Enum.reverse(Enum.reverse(list)) == list
  end
end
```

```erlang
%% PropEr stateful (sketch of the shape)
command(S) -> oneof([{call, kv, put, [key(), value()]}, {call, kv, get, [key()]}]).
next_state(S, _Res, {call, kv, put, [K, V]}) -> S#{K => V}.
postcondition(S, {call, kv, get, [K]}, Res) -> Res =:= maps:get(K, S, undefined).
```

Stateful property testing is the BEAM ecosystem's main way of checking that a process's protocol matches a model, which is what a typed effect/protocol system would check statically. ExUnit also has **doctests** (examples in `@doc` executed as tests) and, since 1.18, parameterized test modules ("run the same test module multiple times under different parameters"); 1.21 gives "each parameter set of parameterized tests its own random seed".

## 4. Concuerror: systematic concurrency testing

**Concuerror** is a stateless model checker for Erlang: it re-runs a test under every relevant interleaving of process steps (using partial-order reduction to skip equivalent ones) and reports deadlocks, crashes and assertion failures with the schedule that triggers them. **(sketch of use)**

```
$ concuerror -m my_test -t race_test
# explores interleavings of sends, receives, ETS ops; prints an erroneous schedule if found
```

It works because the BEAM's only shared-state operations (messages, ETS, registered names, process flags) are a small, instrumentable set. Concuerror's documentation was not read for this page; the description is from general knowledge.

## 5. TLA+ in the Erlang world

The OTP team models VM-level distributed protocols in TLA+. The new link protocol (OTP 23.3) ships with its model: **(real, `erts/emulator/internal_doc/NewLinking.tla`, header)**

```
(*
    --- Model of the new link protocol introduced in Erlang/OTP 23.3 ---
    ...
    This model only models a link between two processes. This since a link
    between one pair of processes is completely independent of links between
    other pairs of processes. This model also assumes that the connection
    between the processes does not fail. ...
    Messages are tagged with a message number in order to model the signal
    order of Erlang.
    The model has been checked with the following parameters:
      Declared constants:
        PROCS <- {"a", "b"}
*)
```

The same file explains the abstraction step: connection loss "is trivially taken care of since we just start over again from scratch". Application-level teams (e.g. RabbitMQ's quorum queues, Raft libraries) also publish TLA+ specs; those were not read for this page.

## 6. Runtime checks as verification

Because types are erased and checks are not inserted, the *runtime* is the backstop: every BIF checks its arguments, pattern matches fail with `MatchError`/`FunctionClauseError`/`CaseClauseError`, and processes crash rather than corrupt shared state. The type system's "strong arrows" turn this into a static argument: a function whose body (or guards) checks its inputs can be given a static result type even when called with dynamic data. This is a distinctive bridge between testing-style runtime checking and static typing.

## What to take / what to leave (options)

| Option | Cost |
| --- | --- |
| A "no false positives" mode for warnings (Dialyzer's and the gradual checker's default) | Misses bugs; users must opt into stricter modes |
| Soundness relative to runtime checks ("fails on a VM check" is an allowed outcome) | Weaker than "well-typed programs do not go wrong"; acceptable for an erased gradual system, not for proofs |
| Stateful property testing as the protocol-checking tool | Probabilistic; needs a hand-written model |
| Model checking of interleavings (Concuerror) enabled by a small set of shared-state primitives | Exponential; small tests only |
| TLA+ for runtime protocols, kept beside the code | Model and implementation drift unless tied by refinement |
| Leave: no contracts, no prover | Nothing to reuse for SMT or kernel-checked proofs |

## Sources

- Castagna, Duboc, *Guard Analysis and Safe Erasure Gradual Typing* (LMCS 2026), §1.2.1, §2.2, Theorems 2.3–2.5, 3.1–3.3, appendices (statements only): https://arxiv.org/abs/2408.14345
- Castagna, Duboc, Valim (2024), §6 Related work (Dialyzer): https://arxiv.org/abs/2306.06391
- Elixir `CHANGELOG-1.21` (proof assistants, fuzzing, parameterized test seeds); typespecs reference (phase-out warning).
- OTP release notes 26.0 (Dialyzer incremental mode) and 28.0 (EEP 69 nominal types).
- OTP `erts/emulator/internal_doc/NewLinking.tla` (196 lines; header read).
- Not read: StreamData, PropEr, Concuerror and dialyxir documentation (examples above are labelled sketches); RabbitMQ / Raft TLA+ specs.
