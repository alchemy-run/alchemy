# Julia: verification

Julia has no prover, no contracts and no static type checker, so this page is short. What exists falls into three groups: **testing** (the `Test` stdlib, doctests, property-testing packages), **inference-based checks** that reuse the compiler (`@inferred`, JET, `TrimVerifier`, ambiguity and unbound-parameter detectors), and **formal models of the language itself** written by researchers (subtyping, world age, type stability), which found real bugs and one undecidability result but are not used to check user programs. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. Tests as evidence

`@test`, `@testset`, `@test_throws` and `@inferred` are the standard tools. `@inferred` fails when the inferred return type differs from the actual one, turning type stability into a test. **(sketch)**

```julia
using Test
@testset "pos" begin
    @test pos(-1.0) == 0.0
    @inferred pos(2.0)          # fails if pos(::Float64) infers Union{Int, Float64}
end
```

Detectors in `Test` check properties of the method table rather than behaviour: `detect_ambiguities`, `detect_unbound_args` (rewritten in 1.14 to use "a conservative rule derived from how subtyping assigns values to static parameters"), and `detect_closure_boxes` (1.14). Doctests (`jldoctest` blocks) keep documentation examples executable. Property-based testing is available in packages (Supposition.jl, PropCheck.jl; from general knowledge, not read).

## 2. Inference as a checker

| Tool | Checks | Guarantee |
| --- | --- | --- |
| `@code_warntype`, `@inferred` | One call's inferred types | None beyond that call |
| JET.jl (`@report_call`, `@report_opt`, `report_package`) | Possible `MethodError`s, undefined names, dynamic dispatch, by abstract interpretation | Neither sound nor complete: "a report of `No errors detected` does not imply that your entire codebase is free of errors" |
| `Compiler.TrimVerifier` | That every call reachable from entry points resolves statically | Required for `--trim`; checks reachability, not correctness |
| AllocCheck.jl (package) | No allocations in a call's LLVM IR | From general knowledge |

These checks are as strong as inference, which gives up on dynamic dispatch and depends on the Julia version.

## 3. Formal models of the language

| Work | What was formalized | Result |
| --- | --- | --- |
| Zappa Nardelli et al., OOPSLA 2018 | Subtyping relation, as a declarative and algorithmic system | Implementation differed "on 122 subtype tests out of 6,014,476"; 120 were a Julia bug "fixed once reported" |
| Belyakova et al., OOPSLA 2020 | World age, calculus "Juliette" | Proved optimizations such as inlining sound in the presence of `eval` |
| Pelenitsyn et al., OOPSLA 2021 | Type stability and groundedness, abstract machine "Jules" | Proved the JIT correct and that groundedness enables devirtualization |
| Belyakova, Chung, Tate, Vitek, PLDI 2024 | Bounded existential subtyping | **Undecidable**; a stratified fragment is decidable and covers all but 4 of ~2.28 million annotations in General |

None of these is mechanized in Julia itself or shipped with it, and none covers memory, threads or effects.

## 4. Unchecked assertions

Several features let users assert facts the compiler trusts, with undefined behaviour if they are false: `@assume_effects` ([effects](effects.md#5-the-compilers-effect-analysis)), `@inbounds`, `@generated` purity, `if @generated` branches agreeing, `unsafe_*` operations, and data-race freedom. A verified language could turn each into a proof obligation (analysis).

## Sources

- Julia manual and stdlib docs: `Test` (`@inferred`, detectors), release notes 1.14 (`detect_unbound_args`, `detect_closure_boxes`), `devdocs/trim.md` (TrimVerifier).
- JET.jl README, https://github.com/aviatesk/JET.jl .
- Papers: OOPSLA 2018 subtyping (http://janvitek.org/pubs/oopsla18a.pdf), OOPSLA 2020 world age (https://arxiv.org/abs/2010.07516), OOPSLA 2021 type stability (https://arxiv.org/abs/2109.01950), PLDI 2024 decidable subtyping (https://doi.org/10.1145/3656421). Read for abstracts, results and corpus numbers; proofs not checked.
