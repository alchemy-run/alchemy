# F*: tooling

F* is a command-line compiler (`fstar.exe`) that checks one module at a time and caches each result in a `.checked` file. Projects build with GNU Make over dependency rules F* generates. Editing is interactive: Emacs (`fstar-mode.el`) or VS Code checks a file prefix by prefix through an IDE protocol, and an MCP server now offers the same incremental checking to AI agents. A great deal of the tooling exists to manage SMT proofs: query statistics, re-running a goal several times, solver logs and profiles. Hint files, once the main stabilizer, were removed in 2026. Since late 2025 the F* team has treated AI agents as primary users, with an agent plugin, an agent guide on the website and a part of the book on agentic proof engineering. Back to [overview](overview.md). Proof-maintenance practice is on [verification](verification.md#5-proof-engineering-and-maintenance-cost); SMT-stability options are on [type-system](type-system.md#11-proof-instability).

Snippets are **(real)** when copied from a cited source, **(sketch)** when written for this page.

---

## 1. Installing and versions

F* ships as dated releases (`v2026.12.20`), and in 2026 a new one came out roughly every week. The project does not maintain old releases: "We don't maintain old releases, so if possible please use the online F* editor or directly the GitHub sources to check that your problem still exists on the `master` branch" (README). Binary packages bundle Pulse, KaRaMeL and the expected Z3 versions. **(real, `doc/book/PoP-in-FStar/book/agentic/agentic_getting_started.rst`; proof-copilot README)**

```bash
curl -fsSL https://aka.ms/install-fstar | bash -s -- --release     # or --nightly
# "It installs in ~/.local/bin/fstar.exe, by default."
```

Other routes are opam, Nix, Docker, building from source, and a browser environment (TryFStar on GitHub Codespaces). Z3 is pinned per release. The default was 4.8.5 for years, became 4.13.3 in 2025 and 5.3.0 in October 2026, and a changed default "may need additional hints" (CHANGES.md). `--z3version` selects another installed version.

The compiler itself is written in F* and bootstrapped in stages (stage0 is a checked-in snapshot; stage 3 adds the Pulse plugin). Its sources are only lax-checked: type-checked without discharging proofs (`doc/ref/bootstrapping.md`). Since 14 December 2026 the default build compiles the compiler to C with the Cherry backend instead of OCaml. From scratch, "a plain `make -j16` builds and installs the Cherry compiler in about 20 minutes" (PR #4988).

---

## 2. Checking, caching and building

### One module, one `.checked` file

`fstar.exe M.fst` checks a module (and its interface `M.fsti` first). With `--cache_checked_modules`, the result goes into `M.fst.checked`, which records the type-checked declarations and their SMT encoding (`doc/ref/simplified_effect_system.md` §8.3). Dependents load it instead of re-checking. In December 2026 the format moved from OCaml `Marshal` to serializers written in F*, so the OCaml-built and C-built compilers read the same bytes. **(real, PR #4847)**

| | Marshal | New format |
| --- | --- | --- |
| Size of `.checked` files (all 220 ulib modules) | 125.8 MB | 59.5 MB |
| Load time | 0.86 s | 1.19 s |
| Peak RSS | 255 MB | 293 MB |

A checked file is keyed on the source digest and a cache version number, not on the compiler binary. Before this change, "a stale artifact **segfaults** the compiler rather than failing to load" (`simplified_effect_system.md` §14).

### Dependency analysis and Make

`fstar.exe --dep full` prints Make rules for checking, using the module graph. Since the 2026 Custard change it no longer emits extraction rules, and each program needs "one explicit extraction rule" (CHANGES.md). `--already_cached 'Prims FStar LowStar'` marks library modules as trusted-checked. The Everest retrospective describes the build practice: GNU Make ("despite its many quirks, it was familiar to everyone"), many enhancements to F* "to enable separate compilation, with incremental and parallel builds", a hierarchical CI that combined repositories four times a day, and "at least one dedicated person maintaining the system for several years … overhauled completely at least 3 times" (Everest perspectives §2.1.8).

### Target-tagged files (2026)

A module can have per-target implementations such as `A-ocaml.fst` and `A-s3-c.fst`, chosen by `--target` and the `--codegen` language (CHANGES.md "Compilation targets", `doc/ref/targets.md`). The standard library uses this for model and native implementations: `FStar.String-ocaml.fst`, `FStar.String-c.cherry.fst`, `FStar.IO-model.fst`.

### Scale and time

| Build | Time | Source |
| --- | --- | --- |
| ulib (319 modules) from scratch | "~1m35s wall at `-j16`, or 13.2 CPU-minutes" | `simplified_effect_system.md` §14.5 |
| Project Everest, full single-threaded build | "about 2 hours on a build server with 24 threads" over ~1.3M lines; "A parallel build takes around 40 minutes" | Everest perspectives §1, §4.3.1 |
| Everest CI | "about 2.5 hours" | Everest perspectives §2.1.8 |
| PulseCore formalization | "checkable in about 2.5 minutes on a modern laptop using 12 threads" | PulseCore paper |
| EverCBOR | "verifies in 10 minutes and extracts and compiles to both C and Rust in 1 minute" | EverCBOR paper (arXiv 2505.17335) |

---

## 3. Editors and the IDE protocol

`fstar.exe --ide file.fst` speaks a JSON protocol that both editors use. A client pushes declarations one at a time, gets errors back per declaration, and can pop back to an earlier point. **(real, fstar-vscode-assistant README)**

```json
{"kind":"protocol-info","version":2,"features":["autocomplete","autocomplete/context","compute","compute/reify","compute/pure-subterms","describe-protocol","describe-repl","exit","lookup","lookup/context","lookup/documentation","lookup/definition","peek","pop","push","search","segment","vfs-add","tactic-ranges","interrupt","progress","full-buffer","format","restart-solver", "cancel"]}
```

| Client | Notes |
| --- | --- |
| `fstar-mode.el` (Emacs) | "the main IDE for F★ and remains useful" (Everest perspectives); evaluate an expression with `C-c C-s C-e`, shown as `↓βδιζ` |
| `fstar-vscode-assistant` (VS Code) | Light checking (lax, no proofs) on every edit, full checking on request; gutter markers for in-progress, checked and lax-only prefixes; runs two F* processes per document |
| Online editor, TryFStar (Codespaces) | For learning |
| `fstar-mcp` (Rust, created January 2026) | "an HTTP API wrapping F*'s `--ide` protocol. It enables **incremental typechecking**: create a session once, then re-typecheck modified code without restarting F* or reloading dependencies" (proof-copilot `fstarmcp` skill) |

The incremental model is prefix-based: everything above the cursor is checked, and editing a line invalidates everything after it. The Everest team's main complaint concerns what the editor shows during proofs: SMT proofs show no intermediate proof state, so users "assert intermediate facts, checking to see what the solver is able to prove", which visitors from tactic-based provers found "alien" (Everest perspectives §4.4). Pulse answers this by printing the separation-logic context and typing environment at each step (`show_proof_state`).

Project configuration for editors goes in `*.fst.config.json`. **(real, F* repository root `FStar.fst.config.json`)**

```json
{
  "fstar_exe": "./out/bin/fstar.exe",
  "options": [
  ],
  "include_dirs": [
  ]
}
```

`fstar.exe --print` and `--print_in_place` pretty-print source, and the IDE protocol has a `format` feature. There is no separate formatter project.

---

## 4. Diagnosing proofs

| Tool | Use |
| --- | --- |
| `--query_stats` | Per-goal result, fuel, ifuel, rlimit used, Z3 statistics (`quant-instantiations`) |
| `--quake N/k` | Re-run each goal N times; "Quake: query … succeeded 4/5 times" |
| `--z3seed`, `--z3refresh`, `#restart-solver` | Vary or reset the solver state |
| `--log_queries` | Write `queries-<Module>.smt2` with the per-goal `rlimit` embedded, so an offline Z3 replay is faithful |
| `z3 smt.qi.profile=true`, Z3 axiom profiler | Find quantifiers instantiated tens of thousands of times |
| `--using_facts_from`, `--ext context_pruning` | Control what is in the solver context |
| `--admit_smt_queries true` / `--lax` | Elaborate without proving: separates type-inference problems from proof problems |
| `--debug Core`, `CoreTop`, `CoreFacts`, `Elab` | Trace the Core checker's VC generation (`doc/ref/core_typechecking.md` §11) |
| `--profile M --profile_component '*'` | Time spent per compiler phase; the source of the "37 ms of Z3 out of 6 s" diagnosis in `simplified_effect_system.md` §13.6 |
| `--report_assumes error` | Make `assume`/`admit` a hard error (used with agents) |
| `[@@expect_failure [19]]` | Check that a definition fails with given error codes; used throughout the book and tests |
| `show_proof_state` (Pulse) | Print the separation-logic context and environment, then stop |

Removed in 2026: `--record_hints`, `--use_hints` and the other hint options, `--split_queries` and `--detail_errors` (CHANGES.md "SMT"). The book's SMT chapter has a worked example of profiling a "matching loop" from 57,046 quantifier instantiations down to a few hundred (`under_the_hood/uth_smt.rst`).

---

## 5. Agents as users

The F* README now says "AI agents are proficient at using F* and Pulse". It recommends the **proof-copilot** plugin for Copilot CLI and Claude Code, which provides an `fstar-coder` agent and nine skills: `smtprofiling`, `proofdebugging`, `fstarverifier`, `specreview`, `fstarmcp`, `projectsetup`, `sourcebuild`, `extraction` and `pal`. The website publishes a machine-readable agent guide. **(real, https://fstar-lang.org/agent-guide.txt)**

```
1. Review the intended specification and input preconditions.
2. Implement against that specification.
3. Run F* and use its actual diagnostics to repair failures.
4. Re-run verification after source changes, before extraction.
5. Extract, compile, and run the relevant backend tests.

Do not weaken the intended specification just to obtain a successful check.
Do not introduce admits, lax mode, or admitted SMT queries and describe the
result as verified. Report unresolved obligations and assumptions explicitly.
```

The `smtprofiling` skill contains "a catalog of 10 proven stabilization techniques mined from real verification projects", taken from the commit history of AlgoStar (agent-written CLRS algorithms in Pulse). Examples: "`Impl.fst`: 445s → 241s (46% reduction)" from one `#restart-solver`; fuel set per lemma, "Full build: 7min → 1min (7× speedup)"; rlimits cut after a proof works, "`max_flow`: 600 → 50". The book's agentic part describes the method: **rubrics** (specifications written as dependently typed interfaces, often type classes, so that checking an agent's work means reading one instance line), **templates** (earlier verified code to copy from), and **audits**, including **SPOTs** ("small proof-oriented tests": small proofs that a specification is precise enough). Results and costs are on [verification](verification.md#6-ai-assisted-proof).

---

## 6. Stability policy

F* changes fast and breaks code on purpose. CHANGES.md gives each breaking change a migration note. The 2026 list:

- operator mangling (`op_Addition` → `op_Plus`)
- the `introduce`/`eliminate` syntax
- machine-integer operators (`+^` → `+`, the old names kept as deprecated aliases with warning 288)
- removal of the legacy extraction pipeline, the F# library and `pulse2rust`
- removal of hints
- removal of Low* from the standard library (moved to the FStarLang/LowStar repository)
- the effect-system simplification

Downstream projects either track `master` or freeze. HACL* "builds and verifies using a frozen F* version, prior to the removal of the Low* toolchain". The Everest retrospective describes the cost: "HACL★ was pinned to an older version of F★ in 2017-2018 because the language was changing too quickly. Eventually, we had to upgrade HACL★ to the latest version and then keep it up to date, which took nearly a year" (§4.1).

---

## 7. Options this suggests

| Option | Gain | Cost |
| --- | --- | --- |
| Per-module checked artifacts with cached SMT encodings | Fast reloads; separate checking | Cache-invalidation bugs; artifacts tied to compiler internals |
| Prefix-incremental IDE protocol shared by every editor and by agents (MCP) | One protocol for humans and agents | Editing invalidates everything after the cursor; no per-definition caching inside a file |
| Generated Make rules instead of a dedicated build tool | Familiar; composes with C/OCaml builds | Every large project rebuilt its own CI and orchestration |
| Solver diagnostics as first-class compiler options (`--query_stats`, `--quake`, `--log_queries`) | Instability is measurable | Users must learn the solver's internals |
| An agent plugin, agent guide and rubric methodology maintained by the language team | Agents produce large verified artifacts (see verification) | Reviewing specifications becomes the bottleneck |
| Weekly dated releases, breaking changes with migration notes | The language improves quickly | Large proof bases freeze or pay continuous migration costs |

## Sources

- F* repository, tag `v2026.12.20`: `README.md`, `INSTALL.md`, `CHANGES.md`, `FStar.fst.config.json`, `doc/ref/bootstrapping.md`, `doc/ref/targets.md`, `doc/ref/simplified_effect_system.md` §8.3, §13.6, §14, `doc/ref/core_typechecking.md` §11, `src/basic/FStarC.Options.fst` (option names and defaults): https://github.com/FStarLang/FStar
- F* releases list 2025–2026: https://github.com/FStarLang/FStar/releases
- PR descriptions: #4847 (checked-file serialization), #4988 (Cherry-built compiler)
- fstar-vscode-assistant README: https://github.com/FStarLang/fstar-vscode-assistant
- fstar-mcp (repository metadata) and the proof-copilot `fstarmcp` and `smtprofiling` skills: https://github.com/FStarLang/proof-copilot
- F* agent guide: https://fstar-lang.org/agent-guide.txt; site front page: https://fstar-lang.org/
- *Proof-Oriented Programming in F\**: `agentic/*.rst`, `under_the_hood/uth_smt.rst`, `part1/part1_execution.rst`
- Ahman et al., *Project Everest: Perspectives…*, TOPLAS 2026, §2.1.8, §4.1, §4.4: https://project-everest.github.io/assets/everest-perspectives-2025.pdf
- hacl-star README (frozen F* version): https://github.com/hacl-star/hacl-star
