# P: tooling

P ships as one .NET global tool, `p`, with two main commands (`compile` and `check`), an XML project file (`.pproj`), a VS Code extension (Peasy) with syntax highlighting, trace and state-machine visualisation, and since 2026 an MCP server (PeasyAI) for LLM agents and an official Docker image. It has no language server: an open issue asks for one. Builds are whole-program. There is no package registry beyond `<IncludeProject>` copying files, and no formatter. Checker runs produce replayable schedules, traces, graphs and coverage reports. This page covers each tool, the AI workflow, and the stability record.

Back to [overview](overview.md).

## Install and toolchain

The compiler is C#, PEx and PObserve are Java, and PVerifier adds SBT, UCLID5 and Z3. **(real, `getstarted/install.md`)**

```shell
dotnet tool install --global P          # needs .NET SDK 8.0 and Java ≥ 11
docker pull ghcr.io/p-org/p:latest      # alternative since Aug 2026; bundles .NET, JDK, Maven, graphviz
```

| Tool | Needs |
| --- | --- |
| `p compile` (PChecker target) | .NET 8 |
| PEx | Java 17+, Maven 3.7+ |
| PObserve | Java, Gradle; packages `io.github.p-org:pobserve-commons:1.0.0` and `pobserve-java-unit-test:1.0.0` |
| PVerifier | Java 11, SBT, .NET 8, Z3 built from source, UCLID5 (Amazon Linux instructions only) |

## Build: `p compile` and `.pproj`

A project names its source folders and dependencies. Dependencies are copied, not linked. **(real, `advanced/PProject.md`)**

```xml
<Project>
  <ProjectName>TwoPhaseCommit</ProjectName>
  <InputFiles>
    <PFile>./PSrc/</PFile>
    <PFile>./PSpec/</PFile>
    <PFile>./PTst/</PFile>
    <PFile>./PForeign/</PFile>
  </InputFiles>
  <OutputDir>./PGenerated/</OutputDir>
  <IncludeProject>../Common/Timer/Timer.pproj</IncludeProject>
  <IncludeProject>../Common/FailureInjector/FailureInjector.pproj</IncludeProject>
</Project>
```

> The P compiler does not support advanced project management features like separate compilation and dependency analysis. … The P compiler simply recursively copies all the P files in the dependency projects (transitively including all P files in dependent projects) and compiles them together. (`getstarted/usingP.md`)

There is no package manager and no versioned library ecosystem. The reusable pieces (Timer, FailureInjector, SharedMemory) live in `Tutorial/Common` and are included by relative path. The recommended layout is `PSrc/` (models), `PSpec/` (specs), `PTst/` (drivers and tests) and `PForeign/` (foreign code), but "The P compiler does not require any particular folder structure".

## Diagnostics

Since 3.1.0 every type error is reported in one pass, one per line. **(real, `README.md`)**

```
$ p compile
[Error:] [bad.p:6:4] got type: bool, expected: int

[Error:] [bad.p:8:13] could not find name 'undeclaredVar'

[Error:] [bad.p:9:16] operator '+' requires both operands to be int or both float; got int and string
```

The 3.1.0 polish PR set the conventions: "Standardized on clang/rustc-style conventions: lowercase first letter, no trailing period, single-quoted user identifiers, no internal jargon". It also renamed the internal "spec machine" to "spec monitor" in messages (PR #973). Internal errors still leak as .NET stack traces (issue #971).

## Check: `p check`

```shell
p check                                  # lists test cases
p check -tc tcSingleClient -s 1000       # 1,000 schedules
p check -tc tcSingleClient --sch-pct 10 --seed 1
p check --mode pex -tc tcSingleClient --timeout 60 --checker-args :--nproc:32
p check --replay <bug>.schedule -tc <test> -v
p merge-scenario-coverage <dir>          # master only (Fest)
```

**(real, from `getstarted/usingP.md`, `advanced/pex.md`, `advanced/debuggingerror.md`, `eval/fest-scenario-coverage/README.md`)**

| Artefact | Use |
| --- | --- |
| `*.txt` trace | Readable steps to the bug |
| `*.trace.json` | Machine-readable trace (used by Peasy and PeasyAI's trace tools) |
| `*.schedule` | Exact replay |
| `*.dgml` | Graph of the buggy run (`--graph-bug`) or of all runs (`--graph`) |
| `*.coverage.txt`, `*.sci` | Per-state and per-event coverage |
| `*_scenario_coverage.json` | Fest scenario coverage (on `master`) |

On `master` (unreleased), output moved to `PCheckerOutput/<testCase>/<Mode>/`. PR #985 calls this a "**Behaviour change:** … anything scripting `PCheckerOutput/BugFinding/…` should update."

There is also a portfolio runner for running many checker configurations in parallel (`Tutorial/1_ClientServer/portfolio-config.json`: partitions, timeouts, 100,000 schedules per method, a PSym jar path). It is undocumented, and the PSym jar path is stale after PSym's removal.

## Editor: Peasy, and no LSP

Peasy is a VS Code extension with "Syntax Highlighting", "Automated Compilation & Testing", "Trace Visualization" and "State Machine Visualization" (`getstarted/PeasyIDE.md`). There is no language server for go-to-definition or rename. **(real, issue [#942](https://github.com/p-org/P/issues/942), opened 2026-05-15, open)**

> a feature that I am missing in my editor is symbolic renaming, jump to reference/definition, etc. This is a feature request to see if there's any possibiliy for a language server implementation for P specifications. A treesitter grammar would be a great runner-up.

## AI and agent workflow: PeasyAI

PeasyAI (v1.0.0, March 2026) is a Python MCP server with 27 tools in seven groups (generation, compilation, fixing, workflows, query, RAG, trace exploration) and 14 resources (syntax guides, common errors). It works with Cursor and Claude Code. **(real, `getstarted/peasyai.md`)**

```bash
pip install https://github.com/p-org/P/releases/download/peasyai-v1.0.0/peasyai_mcp-1.0.0-py3-none-any.whl
peasyai-mcp init
claude mcp add peasyai -- peasyai-mcp
```

The recommended flow: create project, then generate types and events, each machine, the spec and the test driver, reviewing and saving each; then compile, auto-fix, check, and auto-fix bugs, or run `peasy-ai-run-workflow("full_verification", …)`. Two tools query traces (`peasy-ai-explore-trace`, `peasy-ai-query-trace`), which makes the checker's JSON trace an agent interface. LLM providers: Snowflake Cortex, AWS Bedrock, Anthropic.

Several 2026 compiler PRs (#949, #973, #985) were written with Claude Code, according to their footers.

## Codebase store, formatter, documentation tooling: none

Plain `.p` files in git. No formatter, linter or doc generator. The website is MkDocs over `Docs/docs/`. The `Tutorial/` folder doubles as a regression suite: a CI workflow `tutorials.yml` compiles and checks the tutorials, and the README shows its badge. The compiler has golden tests for generated code (PR #964) and a regression corpus under `Tst/RegressionTests` (the 3.1.0 polish PR reports "719 passed" unit tests, and #985 reports a "Full Release regression green (759/759)").

## Stability policy

No written policy was found. The record:

| Change | Breaks |
| --- | --- |
| P 1.x → 2.x | CLI `pc -proj:` → `p compile`; separate "old" docs kept for 1.x |
| 3.0.0 (Aug 2025) | PSym removed; targets renamed to PChecker/PObserve/…; `--mode` values |
| May 2026 | Stately backend removed (`--mode stately` now errors) |
| 3.1.0 (Jun 2026) | Multi-error output by default (`--strict-errors` restores the old behaviour); message wording |
| `master` (Jul 2026) | Checker output paths |

Versions on NuGet go 2.0.x through 2.4.0 to 3.0.0 to 3.1.0, roughly monthly through 2025 and about quarterly in 2026. The language core (machines, events, specs, modules, tests) has been stable since ModP; the churn is in backends and tooling.

## Sources

- Docs: `getstarted/{install,usingP,PeasyIDE,peasyai,build}.md`, `advanced/{PProject,structureOfPProgram,debuggingerror,pex}.md`, `advanced/pobserve/{package-setup,pobservecli,pobservejunit}.md`, `advanced/PVerifierLanguageExtensions/install-pverifier.md`; read 2026-12-20
- Repo: `README.md`, `ChangeList.md`, `Tutorial/1_ClientServer/portfolio-config.json`, `eval/fest-scenario-coverage/README.md`, `Src/PCompiler/PCommandLine/Options/PCheckerOptions.cs`
- GitHub: PRs [#949](https://github.com/p-org/P/pull/949), [#964](https://github.com/p-org/P/pull/964), [#970](https://github.com/p-org/P/pull/970), [#973](https://github.com/p-org/P/pull/973), [#983](https://github.com/p-org/P/pull/983), [#985](https://github.com/p-org/P/pull/985); issues [#942](https://github.com/p-org/P/issues/942), [#971](https://github.com/p-org/P/issues/971); releases (PeasyAI); NuGet registration for `P`
- Not checked: the Peasy extension's own repository and docs ([p-org.github.io/peasy-ide-vscode](https://p-org.github.io/peasy-ide-vscode/)), the CI workflow files themselves
