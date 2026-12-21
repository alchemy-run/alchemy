# Rocq: tooling

Rocq's tooling is organized around opam packages, a curated distribution (the Rocq Platform), dune or `rocq makefile` builds, several editors speaking either an XML protocol or LSP, literate documentation (`rocq doc`, Alectryon), and above all a continuous-integration contract with about 80 external projects that keeps proof libraries compiling across prover releases. In 2025–2026 the language server gained an AI-oriented protocol (Pétanque), MCP servers appeared, and AI-assisted reviews started finding kernel bugs. This page covers each piece, the stability policy and governance, and compares with Lean's Lake/Mathlib model. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written here.

---

## Opam, the Rocq Platform, and packages

Rocq packages are opam packages in the `rocq-released` repository (`https://rocq-prover.org/opam/released`). Since 9.0 the split is: `rocq-runtime` (the `rocq` binary, no Gallina), `rocq-core` (`Corelib`, Ltac2, primitives), `rocq-stdlib` (the standard library, now a separate repository), `rocq-prover` (a user metapackage). Packages ported to the new names are `rocq-*`; those relying on compatibility shims stay `coq-*`. **(real, 9.0 release notes)**

> "Opam packages that depend on the compatibility shims should remain named as `coq-*`, whereas ported packages should be named `rocq-*`, with the `coq` dependency being replaced by a `rocq-core` and `rocq-stdlib` dependency … but **not** `rocq-prover` which is only a user-oriented metapackage."

The **Rocq Platform** is "a distribution of the Rocq Prover together with a selection of libraries and plugins", built on opam with installers for macOS and Windows, in levels: base, IDE, full (MathComp, Iris, Equations, Flocq, QuickChick…), optional (VST, UniMath, CompCert: long builds or non-open-source licenses), extended (MetaCoq, Fiat-Crypto, bedrock2…). Releases (GitHub, `rocq-prover/platform`):

| Platform release | Date | Rocq pick |
| --- | --- | --- |
| 2025.01.0 | 2025-02-06 | 8.20 |
| 2025.08.0 → 2025.08.3 | 2026-01-07 → 2026-03-19 | 9.0 |
| 2026.07.0 | 2026-07-30 | 9.1.0 |

So in December 2026 the curated distribution is two minor releases behind the prover (9.3.1), and the Platform web page still listed `coq.8.20.1` when read.

9.3 introduced **Rocq packages** and a `-package DEP` option that adds the right `-Q` load paths for a dependency and its transitive dependencies, replacing the shared `coq/user-contrib` directory layout.

## Building: `rocq compile`, `rocq makefile`, dune

Since 9.0 one `rocq` binary dispatches subcommands (`rocq compile`, `rocq repl`, `rocq doc`, `rocq dep`, `rocq makefile`, `rocq check`). Projects build with `rocq makefile` (from a `_RocqProject` file) or dune; 9.3 requires dune 3.21 for the `rocq.theory` stanza. **(sketch)**

```lisp
; dune
(rocq.theory
 (name MyProject)
 (package my-project)
 (theories Stdlib Iris))
```

Build performance levers: `-vos` (interfaces only, skip opaque proofs) and `-vok` (check them later), parallel async proof checking (`-async-proofs`), `Instructions` and profiling traces (8.19), `AllocLimit` (9.3). `.vo` files record digests of their dependencies and refuse mismatches ([runtime](runtime.md#9-serialization-of-values-and-closures)); there is no content-addressed store of definitions and no shared remote cache comparable to Lake's.

## Editors and language servers

| Front end | Protocol | Status (Dec 2026) |
| --- | --- | --- |
| RocqIDE (formerly CoqIDE) | XML protocol to `rocqide-server` | Shipped with Rocq; GTK |
| VsRocq (formerly VsCoq) | Its own language server (`vsrocq-language-server`) | v2.6.1 (2026-12-17); recommended by Rocq-Elpi's README |
| rocq-lsp (formerly coq-lsp) | LSP with extensions, plus **Pétanque** (a low-latency protocol for programmatic and AI use) and MCP (marked "upcoming") | Moved to `rocq-community`; releases per Rocq version (0.2.5 for 8.20/9.0/9.1, Dec 2025) |
| Proof General | Emacs, text protocol | Maintained; does not handle Elpi quotations correctly per Rocq-Elpi's README |
| Coqtail | Vim | Maintained |
| jsCoq / jsRocq | Rocq compiled to JavaScript with `js_of_ocaml`, in the browser | Used for interactive tutorials (Equations, Platform docs) |

The interaction model is the same everywhere: the user steps through a file and the editor shows the **goal** (hypotheses above a line, conclusion below) after each tactic. Lean's single LSP with info trees is more uniform; Rocq's split between XML-protocol and LSP front ends is historical.

## Documentation tools

| Tool | What it does |
| --- | --- |
| `rocq doc` (formerly coqdoc) | HTML/LaTeX from `.v` files with comments; hyperlinks to definitions |
| Alectryon (Pit-Claudel) | Literate proofs with recorded goals after each sentence; 9.3 adds an "Alectryon Markdown backend" for `rocq doc` |
| Sphinx manual with `rocqtop` directives | The reference manual's examples are executed at build time, so their outputs are real |
| Platform docs (`rocq-prover/platform-docs`) | Interactive tutorials for Equations, Hierarchy Builder, etc. |

## CI of reverse dependencies as a stability mechanism

The prover's own CI (`Makefile.ci`) builds about 80 external projects on every change: among them `aac_tactics`, `bedrock2`, `bignums`, `category_theory`, `coqhammer`, `coquelicot`, `elpi`, `hb`, `equations`, `fiat_crypto`, `flocq`, `fourcolor`, `hott`, `iris`, `itree`, `jasmin`, `math_classes`, `mathcomp`, `menhir`, `mtac2`, `oddorder`, `paco`, `quickchick`, `rewriter`, `simple_io`, `stdlib`, `unicoq`, and a `platform_full` job. A change that breaks one ships with an **overlay** (a script pointing the job at a fixed branch of that project). The contract for project owners: **(real, `dev/ci/README-users.md`)**

> "Any time that a proposed change is breaking your project, Rocq developers and contributors will send you patches to adapt it (systematically only for plugins) or will explain how to adapt it and work with you to ensure that you manage to do it.
>
> On the condition that: … You react in a timely manner to adapt to the few requested changes required by Rocq developers or to integrate their patches (in a 7 days timeframe …). … In case you forget to comply with these last four conditions, we would reach out to you and give you a 30-day grace period during which your project would be moved into our 'allow failure' category."

The CI is run by a bot (coqbot) that also triggers a bug **minimizer**, which shrinks a failing development to a small `.v` file. Lean reaches the same goal differently: Mathlib is one repository that is bumped to each Lean release by its own maintainers.

| | Rocq | Lean 4 |
| --- | --- | --- |
| What stays compiling | ~80 independent projects in the prover's CI | Mathlib (one monorepo) and Reservoir packages |
| Who fixes breakage | Prover developers write overlays; owners merge within 7 days | Mathlib maintainers bump on each release |
| Distribution | Rocq Platform (lags prover by months) | `elan` toolchains + Lake |
| Package registry | opam `rocq-released` | Reservoir |

## Proof repair and AI

### Proof repair

**Proof repair** updates proofs after a change to definitions or the prover. Rocq-specific tools: PUMPKIN PATCH and PUMPKIN Pi (Ringer et al.; "Proof repair across type equivalences", PLDI 2021) repair proofs across changes of datatypes; the coqbot minimizer isolates regressions. *QED at Large* (2019) names maintenance as the biggest open problem of proof engineering.

### Datasets and learned provers

| System | Year | What | Reported result |
| --- | --- | --- | --- |
| CoqGym / ASTactic (Yang, Deng) | 2019 | Dataset of 71K proofs from 123 projects; neural tactic generator | — (dataset pinned to old Coq versions, per a 2025 case study) |
| Proverbot9001 (Sanchez-Stern et al.) | 2020 | RNN tactic predictor with search | Baseline in later work |
| Tactician (Blaauwbroek et al.) | 2020→ | Online learning (k-NN over tactic traces) inside the prover | Baseline; strong on in-project reuse |
| Graph2Tac | 2024 | Graph neural network over definitions | Baseline |
| Copra | 2023–24 | GPT-4 agent in a proof-state loop | Baseline |
| Rango (Thompson et al., ICSE 2025) | 2024–25 | Retrieval-augmented LLM; CoqStoq dataset (10,396 theorems that still build on Coq 8.18) | 32.0% on CoqStoq; 29% more than Tactician, 66% more than Proverbot9001 |
| CoqPilot / RocqStar (JetBrains) | 2024–26 | Benchmark harness; retrieval + agentic system (AAMAS 2026) | Harness used by others |
| AutoRocq (FSE 2026), Cobblestone (ICSE 2026), Quarry ("Planning to Hammer", 2026) | 2025–26 | Agentic provers combining LLMs and CoqHammer-style search | Quarry reports that a 58-problem set translated from Rust/Verus defeats CoqHammer, Proverbot9001 and Tactician entirely |

Numbers are as reported by the papers' abstracts and search summaries, not re-measured.

### Agent interfaces

`rocq-lsp`'s Pétanque protocol and the Python client Pytanque underpin several **MCP** servers (Model Context Protocol, a standard tool interface for LLM agents) for Rocq: `LLM4Rocq/rocq-mcp` (Rocq 9.0–9.3, now on a `pyrocq-server` backend), Boulodrome (OCaml, on opam), `mcp-coq-lsp`, and JetBrains' RocqStar agent. The LLM4Rocq organization also publishes "Rocq Skills" (prove/review/golf workflows for coding agents) and MathComp skills.

### AI as a reviewer of the kernel

In 2026 AI systems became a significant source of kernel soundness bugs: 18 entries of the critical-bugs list credit OpenAI, Gemini, Claude or "AI agents run by Sami Jawhar (code review)" ([verification](verification.md#the-critical-bugs-list-as-evidence-about-the-tcb)). A December 2026 paper on verifying CertiRocq's garbage collector reports using OpenAI Codex to continue proof development after the manual part ([memory](memory.md#16-performance-evidence)).

## Stability policy and release cadence

Time-based releases about twice a year (8.19 Jan 2024, 8.20 Sep 2024, 9.0 Mar 2025, 9.1 Sep 2025, 9.2 Mar 2026, 9.3 Sep 2026), with patch releases. Breaking changes are marked **Changed** in the changelog, usually after a deprecation period with a warning that names the replacement. The OCaml plugin API is explicitly unstable. Supporting the "last two stable Rocq releases" is the common library policy (Iris's README says so).

## Governance

The Rocq Governance document (v1.0, 15 June 2026) is descriptive: a **Core Team** of co-opted maintainers governs official projects; a **Project Leader** elected yearly by the Core Team (re-elected each 12 March, the anniversary of 9.0; currently Matthieu Sozeau) keeps the roadmap and arbitrates; maintainers decide within their projects by "rough consensus and running code"; a binary Core Team vote (2/3, online, anonymous) is the last resort. The **Consortium** funds engineering, and its members "get a voice in the evolution of Rocq, by determining where some engineering resources are allocated". The rename to Rocq was decided by the Core Team after a user poll; the 9.0 release notes leave project renaming to each project's authors.

## Options and questions

- **An option is CI over reverse dependencies with overlays** as the stability mechanism for proofs, instead of semantic versioning. It works at Rocq's scale (~80 projects) at a large CI cost and a social contract.
- **A curated distribution (Platform) eases installation** but lags; a toolchain manager plus lock files (Lean's elan + Lake) keeps users current.
- **An agent-facing protocol (Pétanque) beside LSP** is a sign that agents need cheaper, stateless access to proof states than editors do. A new language could design that interface first.
- **Content addressing is absent**: `.vo` digests detect inconsistency but do not give early cutoff by signature or a shared cache.

## Sources

- Rocq source (master 2026-12-19): `Makefile.ci` (CI job list), `dev/ci/README-users.md` (read in full), `doc/sphinx/changes.rst` (9.0 porting and packaging notes, 9.3 summary), `doc/sphinx/practical-tools/coq-commands.rst` (`rocq` subcommands, `-vos`/`-vok`), `doc/sphinx/using/tools/coqdoc.rst` (skimmed)
- GitHub releases API for `rocq-prover/platform`, `rocq-prover/vsrocq`, `ejgallego/coq-lsp` (dates and versions)
- https://rocq-prover.org/platform (Platform levels and contents), https://rocq-prover.org/policies/governance (governance v1.0), https://rocq-prover.org/about (rename)
- Rocq-Elpi README (editor notes), Iris README (version policy)
- Search summaries (Dec 2026) for: Rango (arXiv 2412.14063, ICSE 2025), AutoRocq (arXiv 2511.17330), Quarry (arXiv 2606.17981), RocqStar (AAMAS 2026), *A Case Study on the Effectiveness of LLMs in Verification with Proof Assistants* (arXiv 2508.18587, CoqGym figures), rocq-lsp, LLM4Rocq/rocq-mcp, Boulodrome, mcp-coq-lsp
- Ringer et al., *QED at Large* (2019); *Proof Repair across Type Equivalences*, PLDI 2021 (cited, not re-read)
- Wang, Stark, Appel, *Verification of a Generational Garbage Collector*, arXiv 2609.13186 (Codex use, via abstract)
