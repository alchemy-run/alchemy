# Links: tooling

Links is a research compiler distributed through opam: one OCaml executable (`linx`) that is at once REPL, script runner, web server and JavaScript compiler, configured by a settings file and command-line flags, with optional database drivers as separate opam packages. There is no package manager for Links code, no language server, no formatter for Links source, and an Emacs mode and a Vim plugin from 2019. Releases have stopped since 0.9.8 (2023-11); development continues on branches. Back to [overview](overview.md).

Version read: Links `master` at `7100e28` (2025-06-20); `eio` branch (2026-12-13); GitHub metadata read 2026-12-20. Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not compiled.

---

## 1. Install and build

**(real, `doc/install.rst` and `doc/getting-started.rst`, abridged)**

```sh
opam install links                 # plus links-postgresql / links-mysql / links-sqlite3
linx                               # REPL
linx helloWorld.links              # run a file
linx --path=$OPAM_SWITCH_PREFIX/share/links/examples \
     $OPAM_SWITCH_PREFIX/share/links/examples/webserver/examples-nodb.links   # serve the examples
```

The source builds with Dune; releases are cut with `dune-release` and published to opam-repository, which lists `links.0.9.1` through `links.0.9.8`. The project site still announced 0.9.7 as latest on 2026-12-20. `master` requires OCaml 5.1.1 (CHANGES.md "Unreleased"); the `eio` branch requires 5.3.0 and drops Lwt, Cohttp and Conduit for Eio, Piaf and Httpun-ws.

## 2. Configuration

Most language features are switched by settings rather than by the language. **(real, `doc/settings.rst`, abridged)**

| Flag | Meaning |
| --- | --- |
| `--enable-handlers` | Effect handlers |
| `--session-exceptions` | Exceptions over session channels |
| `--track-control-flow-linearity` | Control-flow linearity (sound multi-shot handlers with linear values) |
| `--path=<path>` | Module search path |
| `--config=<path>` | Settings file |
| `-e <ex>` | Evaluate an expression |
| `--measure_performance` | "Prints measurements for memory and execution time" |
| `-c`, `-o` | Compile to JavaScript only (0.9.6) |

Settings files hold the rest (`database_driver`, `database_args`, `relational_lenses=true`, `mixing_norm=on`, `effect_sugar`, `effect_sugar_policy`, `mailbox_receiver_first` on `eio`). (analysis) The semantics of a Links program therefore depends on a configuration file: whether handlers exist, whether the effect system is sound for linear values, which query normaliser runs.

## 3. REPL

The REPL prints every result with its type and has directives: `@directives`, `@settings`, `@set`, `@builtins`, `@quit`, `@typeenv`, `@tyconenv`, `@env`, `@load`, `@dload`, `@withtype`, `@help` (`bin/repl.ml`). `@withtype` searches the environment for functions of a given type. **(real, getting-started)**

```
links> 1 + 2 + 3;;
6 : Int
links> @load "helloWorld.links";
() : ()
```

## 4. Web server

The built-in server keeps a routing table of Links functions. **(real, wiki "AppServer")**

```links
sig serveThis : (() ~> Page) ~> ()
sig serveThese : ([(String,() ~> Page)]) ~> ()
```

`addRoute(uri, f)`, `addStaticRoute(uri, path, mimeTypes)`, `serveWebsockets()`, `servePages()`; SSL since 0.9.6. The `eio` branch rewrote the server on Piaf with TLS via Eio SSL streams.

## 5. Editors and the web IDE

| Tool | Status |
| --- | --- |
| `links-mode.el` (Emacs) | In the repository |
| `vim-links` | Separate repository, last push 2019-05 |
| TryLinks (browser IDE: client v1, v2, server) | Repositories last pushed 2024-07 |
| Language server | None found |
| Formatter for Links code | None found (`ocamlformat` is for the OCaml implementation) |

## 6. Tests and CI

`./run-tests` runs the interpreter suite (stdin expressions or files against stdout/stderr regexes and exit codes); `./run-database-tests` the per-driver suites (`tests/database`, `tests/shredding`, `tests/relational-lenses`). GitHub Actions runs a matrix of OCaml versions. Repository rules (`tools/rules/`) check that test files are registered, no tabs, no trailing whitespace.

## 7. Documentation

| Document | State |
| --- | --- |
| `doc/` Sphinx manual | Partial: many pages are `TODO` or a single heading (`lang-ref/typing.rst`, `concurrency.rst`, `web.rst`, all of `advanced/`) |
| `doc/old/quick-help.pod` | The most complete reference; written for 0.5-era Links and stale in places (`String` as `[Char]`, old handler syntax absent) |
| GitHub wiki | The real feature documentation (handlers sugar, CFL, distribution, FFI, lenses, temporal, MVU); 29 pages |
| Papers | The specifications |

## 8. Project status and activity

| Signal | Value (2026-12-20) |
| --- | --- |
| Last release | 0.9.8, 2023-11-16 (GitHub release; opam) |
| Last commit on `master` | 2025-06-20 ("Fix higher-order CPS (#1217)") |
| Active branch | `eio`, 25 commits ahead of `master`, last commit 2026-12-13, with a 815-line `HANDOVER.md` |
| `wasm` branch | Last commit 2025-08-21 (2025 internship) |
| Open pull requests | e.g. #1214 (dependency chasing, 2025-04), #1207 (`Numeric` subkind, 2025-02), #1211 |
| Open issues | 166 (GitHub count includes pull requests) |
| Core team listed on the site | Cheney, Fowler, Galpin, Hillerström, Lindley, Ricciotti, Tang, Wadler |
| Funding listed | EHOP (UKRI) for handlers, Skye (ERC, 2016–2021), ABCD (EPSRC, 2013–2020) |

## 9. AI and agent workflow

Nothing specific. (analysis) The REPL's typed output and `@withtype` are the closest thing to a machine-queryable interface.

## 10. Stability policy

None stated. Breaking changes ship in point releases and are listed in CHANGES.md: `Option` → `Maybe` (0.9.7), the handler clause syntax (0.9.8), `import` vs `open` semantics (0.9), `-m` removed after 0.9. The `eio` branch changes the OCaml embedding API ("OCaml applications embedding Links need to update their runtime entry points and remove promise handling").

## Sources

- Repository (`master` at `7100e28`): `doc/install.rst`, `doc/getting-started.rst`, `doc/settings.rst`, `doc/index.rst` and `doc/lang-ref/*`, `doc/old/quick-help.pod`, `bin/repl.ml` (directives), `links-mode.el`, `tools/rule-check`, `.github/workflows/default.yml`, `CHANGES.md`.
- `eio` branch: `HANDOVER.md`, `CHANGES.md`.
- Wiki (all 29 page titles; "AppServer", "Release checklist", "Running the test suite" read).
- GitHub API (2026-12-20): releases, branches, recent commits and pull requests of `links-lang/links`; repository list of the `links-lang` organisation; `ocaml/opam-repository` `packages/links`.
- Project site https://links-lang.org/ (latest release shown, team, grants).
