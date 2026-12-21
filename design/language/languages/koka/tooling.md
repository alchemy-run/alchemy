# Koka: tooling

Koka's tooling is a single compiler binary (`koka`) that is also a build system, a REPL and a language server, plus a VS Code extension that installs the compiler for you. It is a research project: there is no package manager, no formatter, and no codebase store; source lives in files and modules, and dependencies on C libraries come through vcpkg or conan. Releases are frequent and minor versions make breaking changes. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## Install and build

Binary releases cover Windows (x64, arm64 via the emulated x64 compiler producing native arm64 code), macOS (x64, arm64) and Linux (x64, arm64) (v3.2.9 release notes). The recommended route is the VS Code extension ("It is recommended to install the binary compiler via the VS Code Koka extension"). **(real, v3.2.9 release notes)**

```sh
curl -sSL https://github.com/koka-lang/koka/releases/download/v3.2.9/install.sh | sh
```

Building from source needs GHC via `stack` or `cabal` (or `util/minbuild.sh` calling `ghc` directly), and a C compiler; Node.js for the JS backend; Emscripten and wasmtime for Wasm. An install bundle precompiles the standard library "in three build variants (`debug`, `drelease` (release with debug info), and `release`)" (README).

## The compiler as build tool

`koka` follows imports, compiles dependencies, and links. Builds are concurrent since v3.1.0 (`-j`, default 16). Output goes to `.koka/<version>/<cc>-<variant>/`; `-o` copies the final executable. **(real, book "Command line usage")**

```
$ koka -O2 -o kk-rbtree samples/basic/rbtree.kk
...
linking: samples_basic_rbtree
created: .koka/v2.3.1/gcc-drelease/samples_basic_rbtree
created: kk-rbtree
```

Main flags (`src/Compile/Options.hs`): `-e` compile and run, `-O0..3`, `--target`, `-l` build a library, `-i` include paths, `--cc`, `--ccopts`, `--vcpkg`, `--conan`, `--buildcfg`, `--html` documentation, `--showcore`/`--showfcore`/`--showc`/`--showjs` to inspect output, `--showtime`, `--language-server`, `--lsstdio`. Hidden flags switch individual optimisations (`--fno-reuse`, `--fno-trmc`, `--fbinference`, …) and runtime instrumentation (`--fasan`, `--fstdalloc`, `--fallocstats`, `--fprofile`).

Modules map to files; module paths are directories (`module std/async/async`). Since v3.2.9 imports inside a module with a parent directory are relative ("if a module has a name that includes a parent directory (like `module async/os/file`) then the imports are relative to that parent directory"), and imports can be conditional on the build configuration (`[host=libc|jsnode]`).

## Packages

There are none. README task list: "[ ] Package management of Koka modules." and the getting-started note: "The main things lacking at the moment are (async) libraries and package management." Code is shared by copying modules or adding include paths. C dependencies are declared in `extern import` with vcpkg/conan names (`std/text/regex` uses `c { conan="pcre2/[>=10.37]"; vcpkg="pcre2"; library="pcre2-8" }`).

## Editor and language server

The language server is built into the compiler (Haskell `lsp` library; `src/Main/langserver`), with a VS Code client. Supported, per the extension README: diagnostics, completion, hover, find definitions, inlay hints for inferred types, document outline, folding, and "run debug | optimized" code lenses for `main`, `test…` and `example…` functions. Since v3.0.1, holding `ctrl+alt` shows inlay hints with inferred types, fully qualified names and resolved implicit arguments, which is how users see what overload resolution chose. Code actions generate `show`, `(==)`, `cmp`, `order2` and `map` functions for a type ([metaprogramming](metaprogramming.md#derivation-as-an-editor-action)). README LSP to-do list: "Generate completions for effect handlers", "Find References". Syntax highlighting also exists for Emacs, Vim, Sublime Text, Atom and Pygments (`support/`).

## Playground

`web/playground` (2024–2026) is a browser editor in which "The compiler and LSP server run as WASM in Web Workers", built with GHC's WebAssembly backend (GHC 9.12) and Monaco. Its CI workflow triggers on the `dev` branch; I did not find a public deployment URL in the repository and did not verify one exists.

## REPL

`koka` with no arguments starts an interactive compiler (`:l` load, `:r` reload, `:t` type, `:set` flags, `:q`); each expression is compiled to C and executed, so it is a compile-and-run loop rather than an interpreter. **(real, book "Running the interactive compiler")**

```
> :t println("hi")
console ()
```

## Formatting, linting, documentation

No formatter exists in the repository. The layout rule is specified precisely (braces and semicolons inserted from indentation, with errors for layouts that "would not visually correspond to how the compiler interprets the tokens"), and `--nolayout` turns it off "to facilitate code generation or source code compression" (spec). Documentation comments are rendered by `--html`; the standard library documentation at <https://koka-lang.github.io/koka/doc/toc.html> is generated this way.

## Testing and profiling

The compiler's own suite compares outputs with checked-in `.kk.out` files ([verification](verification.md#8-testing-as-evidence)). For user programs there is `assert`, `trace`, and running `test…` functions from the editor; no test framework module ships in the stdlib. Profiling: `--fprofile` with gprof or LLVM instrumentation, Linux `perf` on the binaries, and `util/profile.kk` (README "Profiling"); memory debugging with `--fasan` and valgrind (`.valgrindrc` in the repository).

## Codebase store

None. Code is text files in a directory tree; identity is module path plus (locally qualified) name. There is no content addressing, no structured edits, and no store. Compiled interface files (`.kki`) cache types and inlinable Core per module.

## AI and agent workflow

Nothing specific to agents in the repository (no agent instructions file, no machine-readable diagnostics format beyond the LSP). The inlay-hint and LSP features are what an agent would use. The structured error messages (`context`, `term`, `inferred type`, `expected type`, `hint`) are regular enough to parse ([effects](effects.md#15-effect-inference-and-its-error-messages)).

## Stability policy

The README's first line: "_Koka v3 is a research language that is currently under development and not quite ready for production use_." Minor releases change syntax and semantics; examples from the release notes:

| Version | Change |
| --- | --- |
| v2.4.0 (2022-02) | `pub` replaces `public`; `final ctl` replaces `brk`; `double` renamed `float64` |
| v3.0.1 (2024-01) | Implicit parameters and locally qualified names introduced |
| v3.0.4 (2024-01) | `std/core` split into modules |
| v3.1.0 (2024-02) | "Internal redesign of (named) effect generation" |
| v3.1.3 (2025-07) | `reference type` replaces `ref type`; `div type/effect` replaces `rec type/effect` |
| v3.2.0 (2025-07) | "Breaking change: the hole in a constructor context must now be denoted with the `hole` keyword"; implicit resolution "must be unambigious now"; qualified types removed in favour of implicits |
| v3.2.3 (2026-03) | New implicit resolving algorithm |
| v3.2.9 (2026-09) | Relative imports; conditional imports; initial `std/async` |

The book's news and the repository's news disagree on the September 2026 version (book page: "Koka v3.2.8 released"; repository `news.mdk` and GitHub releases: v3.2.9). `package.yaml` on `master` says 3.3.0, whose release-notes entry reads "Todo".

## Ideas to take (options)

| Idea | Cost |
| --- | --- |
| One binary = compiler + build tool + LSP + REPL | The compiler must be fast and incremental enough to serve the editor |
| Editor installs the toolchain | Version skew between editor and project |
| Inlay hints that show resolved overloads and implicit arguments | Only as good as the editor integration |
| Run any `test…`/`example…` function from the editor | Conventions instead of a test framework |
| Browser playground running the real compiler compiled to Wasm | A second build of the compiler to maintain |

## Ideas to leave (options)

| Koka choice | Trade-off |
| --- | --- |
| No package manager after six years of v2/v3 | Ecosystem stays in one repository |
| No formatter | Style drift; the precise layout rule makes one easy to build |
| Breaking changes in minor versions | Acceptable for research; a cost for users |

## Questions it raises

1. **[Open question 18](../../design.md#open-question-18-where-code-lives).** Koka shows how far a file-based, single-binary toolchain goes; what would its inlay hints (resolved overloads, inferred effects) look like if they were stored facts in a codebase store instead of editor decorations?
2. **[§13.1 Identity](../../design.md#131-identity).** Koka's locally qualified names (`int/show`) are a human-readable disambiguation scheme. Could the same scheme be the display form for content-addressed definitions?

## Sources

All read 2026-12-20.

- Koka repository `master` at `d370c014eb875fa8c6aaf269a6eedf6fbb21b6d2`: <https://github.com/koka-lang/koka> — `readme.md` (install, build, tasks, profiling), `support/vscode/koka.language-koka/README.md` and `whatsnew.md`, `src/Compile/Options.hs`, `src/Main/README.md`, `src/Main/langserver/LanguageServer/Handler/CodeAction.hs`, `web/playground/PLAYGROUND.md`, `.github/workflows/playground.yml`, `test/readme.md`, `util/`, `doc/spec/getstarted.kk.md`, `spec.kk.md`, `news.mdk`, `package.yaml`
- GitHub releases (v3.2.9 notes): <https://github.com/koka-lang/koka/releases>
- Koka book (rendered): <https://koka-lang.github.io/koka/doc/book.html>; library docs: <https://koka-lang.github.io/koka/doc/toc.html>
