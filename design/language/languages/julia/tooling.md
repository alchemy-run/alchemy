# Julia: tooling

Julia's tooling is built around a long-lived interactive session: the **REPL** with modes for help, shell and packages; **Revise.jl**, which patches running code when files change (made sound by world age); a package manager, **Pkg**, whose environments are pinned by a **manifest** that records each dependency's source by **git tree hash**; a federated **registry** (General) with semver compatibility bounds and a SAT-based resolver (1.14); per-package **precompile caches** of native code; and, since 2025–2026, a compiler-powered language server (**JETLS**). There is no codebase store: code lives in files and git. Stability is a semver promise for 1.x plus, since 1.14, per-package **editions** for syntax changes. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here and not run.

---

## 1. Versions and installation

Releases are managed by `juliaup` (a version multiplexer: `julia +1.13`, `julia +lts`, channels such as `1.14+opt`). As of 2026-12-20: stable **1.13.5**, LTS **1.10.14**, pre-release **1.14.0-rc1** ([downloads](https://julialang.org/downloads/manual-downloads/)). Minor releases arrive roughly yearly (1.12 October 2025, 1.13 September 2026).

## 2. Packages, environments and manifests

An environment is a `Project.toml` (direct dependencies by name and UUID, plus `[compat]` bounds) and a `Manifest.toml` (the full resolved graph). Each manifest stanza names a package by **UUID** and records its **source tree hash**; the package is stored under a directory derived from that hash, so two versions coexist and identical trees are shared. **(real, [manual: Code loading](https://docs.julialang.org/en/v1/manual/code-loading/))**

```toml
[[Pub]]
uuid = "c07ecb7d-0dc9-4db7-8803-fadaaeaf08e1"
git-tree-sha1 = "9ebd50e2b0dd1e110e842df3b433cb5869b0dd38"
version = "2.1.4"

  [Pub.deps]
  Priv = "2d15fe94-a1f7-436c-a4d8-07a9a496e01c"
  Zebra = "f7a24cb4-21fc-4002-ac70-f0e3a0dd3f62"
```

> If it has a `git-tree-sha1` entry, compute a deterministic hash function of `uuid` and `git-tree-sha1`—call it `slug`—and look for a directory named `packages/X/$slug` in each directory in the Julia `DEPOT_PATH`.

Binary dependencies are **artifacts**: tarballs identified by git tree hash in an `Artifacts.toml`, selected per platform, built reproducibly by BinaryBuilder and wrapped in `_jll` packages. Names are resolved by UUID, so two unrelated packages called `Priv` can coexist in one graph. This is content addressing at the *package source tree* level, not per definition as in Unison ([unison](../unison/overview.md), [perspectives/tooling](../../perspectives/tooling.md)).

Other environment features: **package extensions** (code loaded only when given "trigger" packages are also loaded, `[weakdeps]` + `[extensions]`), **workspaces** (several projects sharing one manifest, 1.12), **preferences** (compile-time configuration per environment), **apps** (`Pkg.Apps.add` installs CLI tools into `~/.julia/bin`, 1.12), `Manifest-v1.11.toml` files chosen per Julia version (1.11). 1.14 changed the resolver: "Pkg now resolves package versions with an exact SAT-based resolver … When the requirements cannot be satisfied it reports each conflict with the chain of compat entries behind it, the project file and line to edit".

## 3. Registries

The General registry is a git repository of package metadata (versions, tree hashes, dependencies, compat). Registration is automated (Registrator/TagBot bots, AutoMerge rules). Private registries use the same format. Since 1.14, Pkg caches compressed registries memory-mapped: "the first Pkg operation of a session is much faster (e.g. `Pkg.status()` from ~125 ms to ~19 ms)". The 2024 PLDI paper analyzed "all the source code of 9,335 Julia packages" in General, which gives a sense of scale.

## 4. Editor and language server

The long-standing LanguageServer.jl (VS Code "julia-vscode" extension) uses static, symbol-level analysis. **JETLS.jl** is the newer server built on the compiler's own inference (JET) and JuliaLowering. Per its release notes (via search summary), it is labelled experimental ("Not production-ready"), released by date tags (latest seen 2026-11-23), supports Julia 1.12.2–1.14, is the default server in the Zed Julia extension since its v0.2.0, and ships a `jetls check` CLI and a test runner. Diagnostics come from inference, so they share JET's limits ([type-system](type-system.md#10-what-static-checking-exists-jet)).

## 5. The REPL and Revise

The REPL is the primary interface: `?` help mode, `;` shell mode, `]` Pkg mode, tab completion of LaTeX symbols (`\alpha<tab>`), and since 1.13 built-in syntax highlighting and an fzf-style history search. In 1.14 `^C` cancels the current evaluation's cancellation scope instead of throwing into whatever is running ([effects](effects.md#4-cancellation-new-in-114)).

**Revise.jl** watches source files and re-evaluates changed definitions in the running session, so a long-lived session keeps its loaded data and compiled code. World age makes this well-defined: new methods become visible at the next top-level statement ([metaprogramming](metaprogramming.md#9-eval-and-world-age)). 1.12 allowed redefining structs (old instances keep the old type); Revise work "to automatically redefine functions on replaced bindings" was in progress at the 1.12 release. 1.14 added `Base.include_mapexprs` so Revise can re-apply `include(mapexpr, …)` transforms. Pluto.jl (reactive notebooks) and Jupyter (IJulia, the "Ju" in Jupyter) are the notebook environments.

## 6. Build, test, docs, formatting, profiling

| Tool | What |
| --- | --- |
| `Pkg.test` / `Test` stdlib | `@test`, `@testset`, `@test_throws`, `@inferred` (asserts type-stable return), `detect_ambiguities`, `detect_unbound_args`, `detect_closure_boxes` (1.14) |
| Documenter.jl | Docs from docstrings, with `jldoctest` blocks run as tests (the manual itself is built this way) |
| JuliaFormatter.jl, Runic.jl | Formatters (community; no official formatter in the toolchain, from general knowledge) |
| Aqua.jl, JET.jl | Quality checks (ambiguities, piracy, stale deps), inference-based error and dispatch reports |
| Profile stdlib, `Profile.Allocs`, PProf.jl, `--track-allocation`, Tracy integration | CPU and allocation profiling |
| Cthulhu.jl | Interactive descent through `@code_typed` of nested calls |
| SnoopCompile.jl | Find invalidations and inference time |
| PrecompileTools.jl | Declare workloads to cache during precompilation |
| PackageCompiler.jl, JuliaC.jl | Custom system images; executables and libraries (`--trim`) ([runtime](runtime.md#5-static-compilation---trim-and-juliac)) |

Precompilation in 1.14 runs packages in parallel under one CPU budget and can be detached, cancelled or inspected with keys (`c`, `d`, `i`, `v`).

## 7. Stability policy and editions

Julia 1.x follows semver: documented, `public` or exported API does not break within 1.x; internals (compiler IR, `Core.Compiler`, world age numbers, effect bits) change freely, which is why JET and Cassette-era tools track Julia versions closely. The `public` keyword (1.11) marks API that is not exported. 1.14 introduced **editions**: a package declares the syntax version it is written in, and "even if a new edition changes something, the code's behaviour won't change until you choose to update its edition." **(real, [manual: Editions](https://docs.julialang.org/en/v1/manual/editions/))**

```toml
name = "MyPackage"
uuid = "..."
julia.edition = "1.14"
```

> Julia version <=1.13 only supports edition 1.13, v1.14 only supports editions 1.13 and 1.14, v1.15 supports editions 1.13-1.15, and so on.

Edition 1.14 contains only parser changes (`typegroup`, labelled `break`/`continue`, wrapping operators, multi-line parenthesized macro calls). Migration tooling does not exist yet. Trimmability (`--trim`) is explicitly *not* guaranteed across minor versions.

## 8. AI and agent workflow

The Julia repository ships agent instructions (`AGENTS.md`, plus skills under `doc/src/devdocs/agents/`) requiring an `Assisted-by: <tool> (<model>)` commit trailer and forbidding agents from opening PRs without permission. For users, the REPL's introspection (`@code_typed`, `methods`, `@which`, docstrings) is the interface an agent would drive; no official agent tooling beyond that was found.

## Sources

- Julia manual: `code-loading.md` (environments, manifests, slugs, extensions, workspaces, preferences), `editions.md` (in full), `workflow-tips.md`, `stacktraces.md`; `doc/src/devdocs/pkgimg.md`, `sysimg.md`.
- Source tree: `stdlib/Artifacts/src/Artifacts.jl` (tree-hash artifacts), `AGENTS.md`, release notes 1.11–1.14 (`HISTORY.md`, Pkg sections).
- Julia downloads, https://julialang.org/downloads/manual-downloads/ : versions.
- "Julia 1.12 Highlights", https://julialang.org/blog/2025/10/julia-1.12-highlights/ : workspaces, apps, Revise and struct redefinition.
- JETLS.jl releases and README, https://github.com/aviatesk/JETLS.jl (via search summary): status and supported versions.
- Belyakova et al., PLDI 2024 (corpus size).
