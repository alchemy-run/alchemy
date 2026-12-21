# TLA+, PlusCal and Quint: tooling

TLA+'s tools ship as one Java jar (`tla2tools.jar`: SANY, TLC, the PlusCal translator, a REPL, TLATeX); the Eclipse-based Toolbox IDE is officially unmaintained and replaced by a VS Code extension. Apalache is a separate JVM tool with a server mode. TLAPS is an OCaml proof manager plus backend provers. Quint is an npm package with a CLI (`repl`, `run`, `test`, `verify`, `compile`, `typecheck`, `docs`), an LSP-based VS Code extension, a Rust evaluator, a REPL, literate specs, and since 2026 agent skills and a desktop "Quint Studio". There is no package manager in any of them; specs import files by path. The stability policies differ sharply: TLA+ the language has barely changed since the book (2002) and the TLA+2 revision that added the proof language (late 2000s; exact year not verified), while Quint is 0.x with breaking changes. Back to [overview](overview.md).

---

## Build and run

There is no build. The commands are checkers (the TLA+ lines are real, from the tlaplus README; the Apalache, TLAPS and Quint lines are a sketch assembled from their docs and not run):

```sh
# TLA+ (real, tlaplus README)
java -cp tla2tools.jar tla2sany.SANY -help  # The TLA⁺ parser
java -cp tla2tools.jar tlc2.TLC -help       # The TLA⁺ model checker
java -cp tla2tools.jar tlc2.REPL            # Enter the TLA⁺ REPL
java -cp tla2tools.jar pcal.trans -help     # The PlusCal-to-TLA⁺ translator
java -cp tla2tools.jar tla2tex.TLA -help    # The TLA⁺-to-LaTeX translator

# Apalache
apalache-mc check --inv=Inv --length=10 Spec.tla
apalache-mc server                       # what Quint talks to

# TLAPS
tlapm examples/Euclid.tla

# Quint (real, CLI manual and CHANGELOG)
quint                                    # REPL
quint typecheck spec.qnt
quint run spec.qnt --max-samples=10000 --max-steps=20 --seed=0x...
quint test spec.qnt --match Test
quint verify spec.qnt [--backend apalache|tlc|veil] [--inductive-invariant I] [--temporal P]
quint compile --target tlaplus spec.qnt
```

Java is required for TLC (11+) and Apalache (21+ since 0.62.0); Quint downloads Apalache on first `verify` and Lean, Veil and its own library on first `--backend veil` ("installs Lean, Veil and this library on first use"). Version pinning between Quint and Apalache is a known friction point (ADR008 is entirely about obtaining and launching Apalache from Quint).

## Editors and language servers

| Tool | Status 2026-12 |
| --- | --- |
| TLA+ Toolbox (Eclipse) | "The TLA+ Toolbox is no longer actively maintained" (1.8.0 notes); migration guide to VS Code |
| TLA+ VS Code extension (`tlaplus.vscode-ide`) | The recommended IDE; parsing, TLC runs, a TLA+ debugger (used for trace validation debugging, per Cirstea et al.) |
| TLAPS in an editor | Historically through the Toolbox; the repo contains an `lsp/` directory (not evaluated) |
| Quint VS Code extension (`informal.quint-vscode`) | LSP server with types and effects on hover; moved to a worker thread in v0.31.0 |
| ITF Trace Viewer | VS Code extension that renders `.itf.json` traces |
| Veil Verifier | VS Code extension that runs compiled Veil model checkers |
| Quint editor plugins | Emacs, Vim, highlight.js (`editor-plugins/`) |

Quint's FAQ lists "near-instant feedback as you type the code, CLI-first executable, an easy way to obtain one execution of your spec in the terminal, a REPL, located error messages" as differences from TLA+ tooling.

## REPL

Quint's REPL loads a spec and lets you step actions by hand, printing state diffs since v0.29.0. Its tutorial is itself a literate document whose REPL session is extracted and replayed in CI.

```
// (real, repl.md)
$ quint -r kettle.qnt::kettle
>>> 1 + 3
4
>>> Set(1, 2, 3).map(i => i * 2)
Set(2, 4, 6)
```

TLC gained a prototype REPL in 1.8.0 (`tlc2.REPL`, "Prototype: Add an interactive TLA+ REPL"). Informal Systems' Alpenglow post uses the REPL to construct a Byzantine counterexample by hand before asking the simulator for one.

## Tests

Quint `run` definitions are tests; `quint test` runs names ending in `Test` with random choices (`--max-samples` per randomized test) and exits non-zero "when no definitions match" (v0.34.0). TLA+ has no test construct; Apalache's RFC-006 discussed unit and property tests, and its trace invariants serve as tests. Both projects test themselves heavily with literate, executable docs (`io.md` integration tests in Quint; `mdx-test.py` in Apalache).

## Codebase organization, packages, community specs

No package manager. Quint imports files by relative path (`import choreo(processes = NODES) as choreo from "./choreo"`); the Choreo tutorial downloads the framework with `curl -O`. TLC finds modules on the classpath or next to the spec; CommunityModules (a jar) is bundled with the Toolbox. Shared specs live in:

| Collection | Content |
| --- | --- |
| tlaplus/Examples | 113 specification directories (counted 2026-12-20), with a `manifest.json` per spec listing models and expected results; includes every *Specifying Systems* example, Paxos, Raft-family specs, KV stores |
| tlaplus/CommunityModules | Operators beyond the standard modules (JSON, IO, Functions, ...) with Java overrides |
| Quint `examples/` | 77 `.qnt` files (counted 2026-12-20): classic algorithms, Cosmos, games, puzzles, Solidity, `spells/` |
| Quint posts and repos | Tendermint/Malachite, Alpenglow, MonadBFT, ChonkyBFT, Emerald, SEACAST and others |

The Examples repo's README and manifest are used by TLC's CI and by third-party checkers as a conformance corpus (everystate reports "122 of 122" matching).

## Formatter and pretty printers

TLA+ is traditionally typeset (`tla2tex`) rather than formatted. Apalache's `PrettyWriter` prints TLA+ and is what Quint's TLA+ output goes through; its 2026 changelog is full of parenthesization fixes found by FuzzTLA (operator precedences aligned "with the corrected tla2tools precedence" in 0.63.0, a breaking change). Quint's `indent` and `lint` commands are listed in the CLI manual as "not implemented yet".

## CI use

The published CI uses are trace validation in Microsoft CCF ("integrated into CCF's CI pipeline so contributors can continuously validate changes", NSDI 2025) and etcd raft (a `tla/` directory in the repo), MBT tests via Quint Connect (`cargo test` runs generated scenarios), and literate Quint docs. TLC and Apalache both return non-zero exit codes on violations and write JSON traces, which is what CI needs. Long model checks are not run per commit in any source read for this page.

## AI and agent workflow

This changed more in 2025–2026 than anything else in the ecosystem ([practice](practice.md#llms-writing-specs)).

| Artifact | What it is |
| --- | --- |
| Quint agent skills (`skills/quint-lang`, `quint-modeling`, `quint-verification`) | Installable with `gh skill install quint-co/quint --all --pin main` or as a Claude Code plugin; `quint-verification` "plans and runs the verification of a spec" choosing model checking, induction, a Lean proof or simulation per property |
| Quint Studio (open beta) | Desktop app: splits a codebase into components, "Agents automatically write a Quint spec from your code and documentation", judges violations, reproduces real bugs as tests, plugs into a coding agent over MCP |
| Quint Connect | MBT library whose interface was tightened iteratively to keep LLMs on track |
| Veil skills | Veil "ships agent skills for AI coding agents, e.g. for translating TLA+ specs" (veil.dev) |
| Apalache `prompts/type-annotation-assistant.md` | A prompt template for LLM-written Snowcat annotations |
| Apalache `AI_POLICY.md` | "All AI usage in any form must be disclosed"; "Issues and discussions must be written by humans" |
| TLA+ Foundation TLAi+Bench, GenAI challenge (2025) | Benchmarks and a challenge; winners included Specula (code-to-spec) |
| FuzzTLA | Built with "Anthropic Claude Code, OpenAI Codex, and Moonshot Kimi" (its report) |

The Quint team's stated division of labour, from "Reliable Software in the LLM Era": "LLMs don't think, they translate. Quint's deterministic tools do the reasoning." The workflow they report on Malachite: AI edits the spec from an English description; `quint parse`/`typecheck` give "a tight feedback loop"; humans spend most time on validation (reachability witnesses, deliberately broken fault assumptions); AI generates code from "the old Quint spec, the new Quint spec, and the **diff between them**"; MBT glue code checks the result. Reported effort: "about **2 days for the spec modifications and validation**, plus **~1 week for code generation and testing**" against a "traditional estimate" of "a couple of months".

## Stability policy

| Tool | Policy |
| --- | --- |
| TLA+ language | Stable; TLA+2 added the proof language; the 2026 precedence change for `SUBSET`/`UNION`/`DOMAIN` is a parser correction that broke printers |
| TLC | One rolling 1.8.0 release; Java 11+ |
| Apalache | Semver-ish 0.x with "Breaking changes" sections (Java 21 in 0.62.0; precedence in 0.63.0) |
| TLAPS | Last versioned release 2020; rolling 1.6.0 pre-release |
| Quint | 0.x, Keep a Changelog; CLI manual warns "The language is still in active development, and breaking changes are to be expected" |

## What a new language could take (options)

| Idea | Trade-off |
| --- | --- |
| JSON IR at every stage, with types and effects keyed by source ID | Lets agents and external tools participate; becomes an API to keep stable |
| Seeds printed on every random run, replayable | Trivial to do, essential for counterexamples |
| Literate specs whose code and REPL sessions are extracted and checked in CI | Docs never rot; needs a tangle tool |
| Agent skills shipped in the repo next to the language | Cheap; skills drift with the language |
| A corpus with expected results (Examples `manifest.json`) used for conformance of every engine | Requires curation; pays off as soon as there are two engines |

## Sources

- tlaplus `README.md`, `changelogs/ch1_8_0.md`, `general/docs/current-tools.md`
- Apalache `README.md`, `CHANGES.md`, `AI_POLICY.md`, `prompts/type-annotation-assistant.md`, `docs/src/SUMMARY.md`
- tlapm `README.md`, repository tree
- Quint `README.md`, `quint.md` (CLI), `repl.md`, `literate.md`, `faq.mdx`, ADR008, CHANGELOG, `skills/README.md`, `skills/quint-verification/SKILL.md`, `editor-plugins/`, `examples/` (file count)
- Quint posts "Reliable Software in the LLM Era" and "A new LLM-friendly library for Model-Based Testing"
- https://quint.sh/ (Quint Studio), https://veil.dev (Veil)
- tlaplus/Examples repository tree (directory count)
- Howard et al., NSDI 2025, https://arxiv.org/abs/2406.17455 (abstract)
- Search results on the TLA+ Foundation GenAI challenge and TLAi+Bench (https://github.com/tlaplus/TLAiBench, not opened)
