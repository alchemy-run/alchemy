# Terra: verification

Terra has no verifier, no contracts, no proofs and no laws: its type system describes layouts, and its semantics are C's. What formal material exists is about the *staging*, not about programs: a big-step semantics of specialization (Terra Core, PLDI 2013) and a termination theorem for exotype property lookup (PLDI 2014). Evidence of correctness for the implementation is a test suite and a calling-convention fuzzer. Back to [overview](overview.md).

## 1. What was formalized

| Formalization | What it covers | What it does not |
| --- | --- | --- |
| Terra Core (PLDI 2013 §3) | Lua evaluation (`L`), Terra specialization (`S`), Terra evaluation (`T`); hygiene by renaming; eager specialization; separate evaluation from the Lua store | Memory, pointers, types beyond base types; no soundness theorem |
| ExoTerra / ExoLua (PLDI 2014 §6) | Typing with property queries; cycle detection; **theorem**: with *individual termination* and a *closed universe* of properties, property lookup terminates with a value or error | Type safety of generated code; the paper: "it is still not possible to guarantee that they will work for all intended inputs" |

The termination conditions are worth quoting, because a computed-types design needs the same pair **(real, PLDI 2014)**:

> • Individual termination. A property evaluation e … reduces to … v or … error assuming that all of the subsequent property evaluations that it evaluates … also reduce to values …
> • Closed universe. There exist a finite number N of unique properties of the form (v0, ..., vm) that can be queried.

In practice the second condition fails for `__getmethod`-style unbounded families, so the implementation caps lookup depth.

## 2. What the compiler checks

Types and layouts; overload resolution; scope of every variable reference (which catches scope extrusion in generated code); label and `defer`/`goto` structure; that every referenced function is defined before compilation. Nothing about values, bounds, lifetimes or termination.

## 3. Testing as evidence

| Evidence | Detail |
| --- | --- |
| Test suite | About 450 test files under `tests/` (README: "471 tests passed"); `tests/fails/` holds 124 programs that must be rejected with a Terra diagnostic ("Errors reported during" / "Error occured while") |
| C ABI conformance | `cconv_fuzz.t`, `cconv_more.t`, `cconv_array.t`: Terra calls compared against Clang for primitive types and nested aggregates ("Successfully tested on POWER9 hardware up to `N` = 23", 1.0.2 notes) |
| CI | GitHub Actions (Linux, macOS, Windows), Cirrus (FreeBSD), AppVeyor, Docker across Ubuntu versions, PPC64le and ARM hardware |
| Stability policy | Breaking changes must be loud (a compile error), never silent, below a major version (`STABILITY.md`) |

## 4. In the Terra ecosystem

Regent's type system is the nearest thing to verification built on Terra: privileges on logical regions, with the guarantee that "a program with correct serial execution produces identical results on parallel and distributed machines" (Regent, SC 2015). It is a property of Regent programs, checked by Regent's compiler written in Lua, not something Terra provides.

## Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Formalize the staging rules even if programs are unverified | Precise answers to "when is this Lua value read?" | No guarantee about generated programs |
| Termination of computed-type queries via finiteness plus cycle detection | Composable type constructors with a stated condition | The condition is not checked; a depth cap backs it |
| Loud-breakage stability policy | Users can upgrade safely | Slows change |

## Sources

PLDI 2013 §3–4 and PLDI 2014 §6 (`docs/pldi071-devito.pdf`, `docs/pldi083-devito.pdf`), `tests/fail.lua` and `tests/fails/` listing, `README.md`, `CHANGES.md` (1.0.0, 1.0.2), `STABILITY.md`, all in the Terra repository at commit 97e1791, read 2026-12-20; Regent SC 2015, http://regent-lang.org/images/regent2015.pdf.
