# Lean 4: tooling

Lake, Mathlib, and what dominates build time. Back to [overview](overview.md). Independent proof checking (`lake comparator`, external kernels) is on [verification](verification.md#checking-proofs-you-did-not-write); the module system and `meta` phase on [metaprogramming](metaprogramming.md#the-meta-phase).

---

## Lake

Build tool and package manager. Content-hashed traces, an artifact cache, remote caches (S3, Reservoir), and optional sandboxed builds. Toolchains are managed with Elan.

```toml
name = "greeting"
version = "0.1.0"
defaultTargets = ["greeting"]

[[lean_lib]]
name = "Greeting"

[[lean_exe]]
name = "greeting"
root = "Main"

[[require]]
name = "mathlib"
scope = "leanprover-community"
```

## Editor

An IR interpreter runs code in the editor and switches to native code where it exists ([runtime](runtime.md#pipeline)). Elaboration emits info trees that map syntax to types and goals for the editor ([metaprogramming](metaprogramming.md#the-pipeline-is-per-command)).

## Mathlib and performance

Mathlib is the large community library (the system paper reported half a million lines in 2021). Compile time is dominated by elaboration, not the kernel: instance search heartbeats, `simp` set size and definitional unfolding. Levers the docs name: `theorem` (irreducible, parallel), reducibility levels (`abbrev` < `def` < `@[irreducible]`), `simp only` in non-terminal positions, `grind only`, the module system, and precompiled tactics.

## Sources

- Lean reference manual (https://lean-lang.org/doc/reference/latest/): `Build-Tools-and-Distribution/` (`Lake`, `Managing-Toolchains-with-Elan`), `Interacting-with-Lean/`, `The-Simplifier/Terminal-vs-Non-Terminal-Positions`, `Linters-and-Code-Quality/`
- de Moura & Ullrich, *The Lean 4 Theorem Prover and Programming Language* (CADE 2021): https://lean-lang.org/papers/lean4.pdf
- Not read: Mathlib's own documentation.
- Full page list: [overview](assessment.md#sources)
