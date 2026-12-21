# Agda: tooling

Agda's tooling is built around one thing: an interactive type checker that an editor drives through a command protocol (load, show goal, case split, refine, search). Emacs `agda-mode` ships with Agda; VS Code uses a separate extension and the Agda Language Server; Neovim has Cornelis. Packages are "libraries": `.agda-lib` files listing include paths and dependencies, registered by absolute path in a per-user file, with no registry, no version solver and no download step. Releases are roughly yearly with breaking changes in each; the project is open, active and tracks soundness bugs publicly. Back to [overview](overview.md).

---

## 1. The interaction protocol and editors

`agda --interaction` (S-expression) and `agda --interaction-json` accept commands on stdin and stream responses; editors are thin clients. The command type in `Agda.Interaction.Base` includes `Cmd_load`, `Cmd_compile`, `Cmd_constraints`, `Cmd_metas`, `Cmd_solveAll`, `Cmd_autoOne` (Mimer), `Cmd_give`, `Cmd_refine`, `Cmd_intro`, `Cmd_context`, `Cmd_helper_function`, `Cmd_infer`, `Cmd_goal_type_context`, `Cmd_make_case`, `Cmd_compute`, `Cmd_why_in_scope`, `Cmd_search_about_toplevel`, `Cmd_show_module_contents`, `Cmd_elaborate_give` and backend-specific `Cmd_backend_hole`/`Cmd_backend_top` (2.8).

### Emacs `agda-mode`

Since 2.8 the mode is embedded in the `agda` binary (`agda --emacs-mode setup`; the separate `agda-mode` executable is deprecated). Core bindings:

| Keys | Command |
| --- | --- |
| `C-c C-l` | Load (type-check) the file |
| `C-c C-,` | Goal type and context |
| `C-c C-.` | Goal, context and the type of the hole's contents |
| `C-c C-c` | Case split on variables (or on the result: copatterns) |
| `C-c C-r` | Refine: fill the hole with a constructor or a function applied to new holes |
| `C-c C-SPC` | Give the hole's contents |
| `C-c C-a` | Auto (Mimer proof search) |
| `C-c C-h` | Generate a helper function's type (used for `with` alternatives) |
| `C-c C-n` | Normalise an expression (`C-u` prefixes change normalisation level) |
| `C-c C-z` | Search About: definitions whose type mentions given names |
| `C-c C-x C-c` | Compile |
| `M-.` | Go to definition (Xref since 2.9) |

Input uses a TeX-like method (`\to` → `→`, `\bN` → `ℕ`, `\_1` → `₁`), essential because the standard library is Unicode-heavy. 2.9 added syntax highlighting and go-to-definition inside the goal buffer (fixing "long-standing Issue #706").

### VS Code and the Agda Language Server

`agda-mode` for VS Code (banacorn) talks either to `agda --interaction-json` or to the **Agda Language Server** (ALS), now under the `agda` organisation. ALS supports "at most 3 versions of Agda at a single time" (currently 2.9.0, 2.8.0, 2.7.0.1), ships prebuilt binaries (v12, 2026-12-11), and is standalone "for less impact on the Agda codebase". The 2.9 change to `Cmd_constraints` was flagged as "**breaking** for frontends … such as the VSCode `agda-mode`": the protocol has no stability guarantee.

### Other editors

The manual names Cornelis (Neovim) and an Atom mode; `--interaction-json` was added (2.6.1) for "other editors such as Atom".

---

## 2. Libraries and package management

A library is an `.agda-lib` file: **(real, manual "Library management")**

```text
name: LIBRARY-NAME  -- Comment
depend: LIB1 LIB2
  LIB3
include: PATH1
  PATH2
flags: OPTION1 OPTION2
```

The standard library's is two lines (`name: standard-library-3.0`, `include: src`); the cubical library's sets project-wide flags (`--safe --cubical --no-import-sorts -WnoUnsupportedIndexedMatch -WShadowingInTelescope --guardedness`). To be found, a library's absolute path goes in `AGDA_DIR/libraries` (default `~/.config/agda`), and names listed in `AGDA_DIR/defaults` are on every path. Library names may carry versions (`mylib-1.2.3`); without a version "any version will do", with one "an exact match is required"; 2.9 added a `LibraryVersionConflict` warning that prints the dependency tree when two versions meet, and per-compiler-version `defaults-X.Y.Z` files.

That is the whole package system: no lock file, no registry, no fetching, no build of non-Agda code. Installation is `git clone` + `echo path >> libraries`, or a Nix flake. agda2hs adds `agda2hs locate >> ~/.agda/libraries` for its prelude.

### Build

`agda File.agda` checks a file and its imports, writing `.agdai` interface files to `_build/VERSION/` under the project root (per Agda version, so versions can coexist). `--build-library` (2.8) checks everything under the library's include paths. `--parallel`/`-j` (2.9) checks independent modules in parallel, "~3x" faster for large libraries at roughly double memory; "Parallelism has module granularity", and it "does not yet work well with `--interaction`". `--no-write-interfaces` (2.9) skips writing them. Rebuilds are by interface-file staleness; there is no content-addressed cache and no remote cache.

---

## 3. Standard libraries and version coupling

| Library | Release (Dec 2026) | Agda compatibility | Notes |
| --- | --- | --- | --- |
| `agda-stdlib` | v2.4.1 (2026-11-17); master is 3.0 | 3.0 "tested using Agda 2.8.0 and Agda 2.9.0" | `--without-K --safe`; hierarchies split into Core/Definitions/Structures/Bundles |
| `agda/cubical` | v0.9 (2025-07-30); master | master and v0.9 known to work with `v2.8.0` | `--cubical --safe`; synthetic homotopy theory, HITs, quotients |
| `agda2hs-base` | ships with agda2hs v1.5 | Agda 2.9.0 | Haskell-shaped prelude; stdlib "not supported" |
| agda-prelude (Norell) | unversioned | — | Practical prelude with reflection tactics (deriving) |
| 1lab, agda-unimath | community | — | Large HoTT/univalent libraries (named in the cubical README) |

Each library pins a narrow band of Agda versions; the cubical README keeps a table from "v0.1 ↔ v2.6.0.1" to "v0.9 ↔ v2.8.0". Upgrading Agda generally means upgrading every library at once.

---

## 4. Documentation tooling: literate Agda, HTML, LaTeX

Literate files type-check and render: `.lagda.tex`, `.lagda.md`, `.lagda.rst`, `.lagda.org`, `.lagda.typ` (Typst) and `.lagda.tree` (Forester, 2.8–2.9). The user manual is itself literate reStructuredText checked by CI, and the agda2hs paper says "This paper is a literate Agda script, hence all rendered (Agda) code has been typechecked." `agda --html` emits hyperlinked, highlighted source (the standard library and cubical library publish clickable versions); `agda --latex` emits typeset code for the `agda.sty` package. These are the reason most Agda papers' code is real code.

---

## 5. Diagnostics

Errors have names and GNU-format locations since 2.8 (`file:line.col-line.col: error: [ErrorName]`); 2.9 replaced the remaining `GenericError`s with specific errors and added warnings such as `UnusedImports` (experimental) and `FixityDeclarationForNonOperator`. Performance tools are `--profile=definitions|modules|internal|…`, interactive highlighting of the definition being checked, and GHC's profiler on compiled code (with `agda-ghc-names` to map names back).

---

## 6. Release cadence and project health

| Version | Date | Highlights |
| --- | --- | --- |
| 2.7.0 | 2024-08-16 | Mimer replaces Agsy; `using x ← e`; discrimination-tree instance search; PVP versioning |
| 2.7.0.1 | 2024-09-12 | Fixes |
| 2.8.0 | 2025-07 (GitHub release date 2025-07-05; rc builds published later) | Single self-contained binary; `--build-library`; polarity; ES6 JS; GNU-style errors |
| 2.8.0.1 / 2.8.0.2 | 2026-08-31 / 2026-09-13 | GHC 9.14 support; binary fixes |
| 2.9.0 | 2026-11-13 | `-j` parallel checking; performance; Agda on WASM; qualified `do`; local rewriting; ~60 inconsistency/internal-error/regression fixes; ~130 other issues |
| 2.10.0 | development (master, nightly builds) | Internal checker checks cubical boundaries; new warnings |

Agda follows the Haskell PVP since 2.7 ("Major releases will now bump the second number"), and every major release has breaking changes (2.9: `--erased-matches` arguments, named `where` under `with`, `R.constructor` resolution, lambda inference under `--erasure`, instance search eta-expansion, JS data representation, mismatched Unicode/ASCII delimiters). Agda supports GHC 9.2.8–9.14.1 as a build compiler. Development is by an academic community (Chalmers, Gothenburg, TU Delft, Stockholm and others; release-note highlights credit Abel, Liao, Kovács, Mullanix, Cockx, Burke and others), with nightly builds and a public `false` label for soundness bugs (94 closed, 10 open on 2026-12-20).

---

## 7. Agents and automation

Nothing Agda-specific for AI agents was found in the official repositories (no MCP server or agent mode documented; unverified for third-party projects). The interaction protocol is nonetheless an agent-shaped API: load, read goals and contexts, split, refine and auto by hole id, with JSON output. The reflection primitive `checkFromStringTC` (2.8) lets a metaprogram parse and check text, and Mimer's re-checked solutions are cheap to try. `agda2train` (Melkonian) is "an Agda backend to generate training data for machine learning".

---

## Comparison

| | Lean 4 | Agda | Idris 2 |
| --- | --- | --- | --- |
| Build tool | Lake (content-hashed traces, remote cache) | `agda` + `.agda-lib`; `--build-library`, `-j` | `idris2 --build` with `.ipkg` |
| Package manager | Lake + Reservoir | none (paths in a file) | pack (community) |
| Editor | LSP built in, VS Code first | Emacs mode built in; ALS separate | LSP (community) |
| Interactive editing | tactic state, goals | holes, case split, refine, auto | holes, case split, proof search |
| Literate | Verso | six literate formats + HTML/LaTeX | Markdown/LaTeX literate |
| Release model | monthly | ~yearly major with breaking changes | irregular |

## Takeaways as options

| Option | Gives | Costs |
| --- | --- | --- |
| Editor ↔ checker command protocol with holes as ids | Editors and agents are thin clients | Protocol churn breaks clients |
| Literate source as a first-class input format | Checked documentation and papers | Parser complexity per format |
| Libraries as paths, no registry | Zero infrastructure | Manual version coupling; no reproducible builds |
| Interface files per compiler version | Switch versions without rebuilding | Disk use; no sharing across machines |

## Sources

- Agda user manual: `tools/emacs-mode.rst`, `tools/package-system.rst`, `tools/interface-files.rst`, `tools/literate-programming.rst`, `tools/generating-html.rst`, `tools/generating-latex.rst` (skimmed), `tools/performance.rst`, `tools/debugging.rst`, `tools/search-about.lagda.rst`, `tools/command-line-options.rst` (`--parallel`, `--build-library`, `--interaction-json`), `getting-started/*`: https://agda.readthedocs.io/en/latest/
- Agda source `src/full/Agda/Interaction/Base.hs` (command list).
- Release notes 2.7.0, 2.8.0, 2.8.0.1, 2.8.0.2, 2.9.0, `CHANGELOG.md` (2.10.0): `doc/release-notes/`.
- GitHub releases API for `agda/agda`, `agda/agda-stdlib`, `agda/cubical`, `agda/agda-language-server` (dates), queried 2026-12-20.
- Agda Language Server README: https://github.com/agda/agda-language-server; VS Code mode: https://github.com/banacorn/agda-mode-vscode
- `agda/cubical` README and `cubical.agda-lib`; `agda/agda-stdlib` `standard-library.agda-lib`, `CHANGELOG.md`.
- agda2hs README and docs; agda2train README (search result description).
