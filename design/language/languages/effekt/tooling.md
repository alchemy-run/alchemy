# Effekt: tooling

Effekt is a research language with the tooling of one that wants users: a single `effekt` command (compiler, runner, REPL, language server) written in Scala 3 and distributed through npm, a VS Code extension that installs it, a browser playground, literate `.effekt.md` files, generated API documentation, and Nix packaging that drives a community build. It has no package manager, no formatter, no codebase store and no stability promise: releases are numbered 0.x and have shipped almost every week since late 2024 (v0.89.0 on 2026-12-14). Back to [overview](overview.md).

---

## Installation and the `effekt` command

The compiler runs on the JVM, so users need "Java (>= 17), Node.js (>= 16), and npm", plus Clang and libuv for the LLVM backend (website "Getting Started"). **(real, docs)**

```bash
npm install -g @effekt-lang/effekt
effekt hello.effekt                       # compile to ./out and run (JavaScript by default)
effekt --build hello.effekt && ./out/hello
effekt --backend llvm --build hello.effekt
effekt                                    # REPL
```

Other flags (from `EffektConfig.scala`): `--compile`, `--out`, `--includes`, `--lib`, `--llvm-version` (default 18), `--clang-target`, `--clang-flags` (v0.88.0), `--native` (optimize for the host CPU), `--optimize`, `--ir-show`/`--write-ir`, `--show-prelude`, `--write-docs`, `--time`, `--valgrind`. Nix users can install from `effekt-nix`; `npx @effekt-lang/effekt` runs without installing.

## Build and packages

There is no package manager, no lock file, no registry. A program is a set of modules resolved by path ("the qualified module name coincides with the path from the project root / include path"); libraries are added with `--includes`. A project template (`jiribenes/effekt-template`) provides a main file, tests and CI. The compiler is whole-program (monomorphization, optimization across modules), so there is no separate compilation.

The **community build** fills part of a package ecosystem's role: `flake.nix` in the compiler repository lists 22 projects from `github.com/effekt-community` (a chess engine, an STM library, a JIT, games, a Python-subset interpreter, "Linguistic-Effects"), and every compiler PR builds them with the new compiler (CI job "Community Build", v0.81.0), checking that broken ones stay broken until fixed. **(real, `flake.nix`)**

```nix
description = "Local Effekt build including the community repos";
…
    # === COMMUNITY BUILD ===
    AnsatzLite = { url = "github:effekt-community/AnsatzLite"; … };
    effekt-stm = { url = "github:effekt-community/effekt-stm"; … };
    EffektChess = { url = "github:effekt-community/EffektChess"; … };
```

## Editor and language server

The VS Code extension (`effekt-lang.effekt`) installs and updates the compiler and starts the language server (a standalone server since v0.25.0, built on LSP4J and Kiama). Capabilities from `Server.scala`: diagnostics with related information, hover (types, documentation, holes), go to definition, references, document symbols, code actions (infer return type and effects, close a hole), and **inlay hints** for omitted return types and for **captures**, which shows the otherwise invisible capture sets of definitions (`"inlayHints": { "captures": …, "returnTypes": … }`). A Neovim plugin exists (`effekt-lang/effekt-neovim`). The 2025–2026 releases spend much of their effort on diagnostics: "Did you mean?" for typos (v0.86.0), notes for terms used after their scope ended, overload candidates drawn in the error (v0.85.0), "explain missing resume", phase-of-origin in each diagnostic (v0.84.0), resilient lexing and parsing for the LSP (v0.37.0).

## Holes for editors and agents

`<>` is a typed hole; `<{ code }>` wraps code; `<" prose ">` is a **natural-language hole** (v0.36.0). The server publishes every hole through a custom LSP notification (v0.31.0 "Publish holes info via custom LSP notification"), with its expected type, the type of its contents and every binding in scope, and the editor shows them in a "holes panel" (v0.86.0 added `resume`, `var`s and type parameters to it). **(real, `Intelligence.scala`)**

```scala
case class HoleInfo(
   id: String,
   span: Span,
   /** If the hole contains a single expression, this is the type of that expression. */
   innerType: Option[String],
   /** The expected type of the hole, if available. */
   expectedType: Option[String],
   /** The scope in which the hole is defined, including all bindings. */
   scope: ScopeInfo,
   /** The body of the hole: a list of natural language and code. */
   body: List[HoleItem]
)
```

The releases do not state what natural-language holes are for; their shape (prose plus the typed context of the gap) is what a code-completing agent needs as input. No agent integration, edit protocol or MCP server was found in the repositories.

## REPL, playground, literate programs, docs

The REPL compiles each entry to JavaScript and runs it with Node.js, recompiling changed imports. The website's tour and docs are literate `.effekt.md` files whose code blocks are type-checked and runnable in the browser (`effekt:repl`, `effekt:sketch`, `effekt:hide` fences); the compiler is also built to JavaScript with Scala.js for this. API documentation is generated from doc comments (`--write-docs`, v0.33.1) and published at `effekt-lang/effekt-api`.

## Formatter

None found (no formatting provider in the language server, no formatter command). The lexer warns about suspicious whitespace around binary operators (v0.56.0).

## Testing and benchmarking

Golden `.check` tests across backends, negative tests for error messages, the community build ([verification](verification.md#testing-as-evidence)); the `test` stdlib module for users. Benchmarks live in `examples/benchmarks` (are-we-fast-yet, effect-handlers-bench, nofib, "duality of compilation", Advent of Code 2025) and are tracked monthly per backend in `effekt-lang/effekt-plots`.

## Codebase store

None. Code is files and git. Nothing is content-addressed.

## Stability policy

None stated. The language tour opens with a disclaimer: "Since Effekt is a research language, everything is subject to change and it may happen that documentation found here does not reflect the current state of the language." The website keeps a "Language Evolution" page for researchers comparing against papers. Releases are automatic and frequent (102 tags from v0.1.13 in 2020 to v0.89.0; weekly from v0.7.0 in October 2024), and breaking changes (box inference removed in v0.48.0, subtyping removed in v0.56.0, renamed stdlib operations) land in ordinary releases.

## Ideas to take (options)

| Idea | Cost |
| --- | --- |
| Inlay hints for inferred capture sets | Makes invisible scope information visible on demand, as the ECB design intends |
| Holes that carry prose plus typed context, published as structured data | A protocol to maintain |
| Literate docs whose examples are compiled in CI | Docs build depends on the compiler |
| A community build gating compiler changes | Needs Nix (or similar) and maintained downstream projects |

## Sources

All read 2026-12-20.

- Website: `docs/getting-started.md`, `_includes/install.md`, `docs/index.md`, tour "Hello World": <https://effekt-lang.org>.
- Compiler at `7a76a63`: `effekt/jvm/src/main/scala/effekt/EffektConfig.scala`, `Server.scala` (capabilities, hover, inlay hints), `effekt/shared/src/main/scala/effekt/Intelligence.scala`, `flake.nix`, `.github/workflows/*.yml`, `package.json`. <https://github.com/effekt-lang/effekt>
- Release notes v0.1.13–v0.89.0: <https://github.com/effekt-lang/effekt/releases>.
- GitHub organisation listing: <https://github.com/effekt-lang> (effekt-vscode, effekt-neovim, effekt-api, effekt-plots, prague-tutorial).
