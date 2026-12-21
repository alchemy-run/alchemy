# Idris 2: tooling

Idris 2's tools are a compiler with a REPL and a machine protocol (the **IDE protocol**: S-expressions over stdin or a socket) that exposes the interactive-editing commands, a package format (`.ipkg`), and a community package manager (**pack**) built on curated, compiler-pinned package collections. An LSP server (`idris2-lsp`, community) wraps the same compiler API and exposes case split, proof search and definition generation as code actions. There is no formatter in the distribution, no content-addressed store, and the REPL has no line editing. The project is maintained by a volunteer community around Edwin Brady's research group; releases are roughly yearly (v0.8.0, 2025-10-31, is the latest), and the main branch was active the day before this page was written. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page.

---

## 1. Build: the compiler and `.ipkg`

A package file lists modules, dependencies with version ranges, and optional executable, directories and metadata. `idris2 --init` creates one interactively; `--build`, `--install`, `--install-with-src`, `--clean`, `--typecheck`, `--repl` take it as argument; `--dump-ipkg-json` (v0.8.0) prints it as JSON for other tools.

```
package test                                  -- (real, docs "Packages")
version = 0.0.1
modules = Foo, Bar

-- other fields: depends = contrib >= 0.3.0 && < 0.4, langversion >= 0.5.1,
-- sourcedir, builddir, outputdir, executable, main, opts, datadir (after 0.8.0)
```

Checked modules are saved as `.ttc` files under `build/ttc`, executables under `build/exec`. Installed libraries are found per TTC version, and since v0.8.0 `idris2 --list-packages` reports which TTC versions each installed package has, so stale binaries are visible. One open issue (#3927, Nov 2026) reports that changes to private definitions affecting dependent modules are not detected by incremental builds.

The standard distribution has five libraries: `prelude` (imported automatically), `base`, `contrib` (less stable), `linear`, `network`, plus `test` and `papers` (code from papers). The compiler itself is about 88,000 lines of Idris (`src/`, counted at `0f3cee3`) and is also a library (`idris2api`) used for custom backends and the LSP.

## 2. Packages: pack

The FAQ: "Idris doesn't have an official package manager, but there are a number of community-maintained package managers… (pack… is particularly widely used and actively maintained)". pack pins a **collection**: a set of packages "linked to a specific version and commit of Idris2" that are expected to build together (stack-style, "it avoids dependency hell by design"). Collections are named by date (`nightly-YYMMDD`); install paths include both the compiler commit and the package commit, so several compilers and builds coexist.

```
pack switch latest          # (real, pack README)
pack install-app idris2-lsp
pack new lib my-lib
```

The `idris2-pack-db` status page, read 2026-12-20, lists 247 packages building against Idris2 0.8.0 at commit `0f3cee3` (the commit we read), 0 failing to build, 13 with failing test suites. Project-local `pack.toml` files add or override packages pinned to a git commit.

## 3. REPL

The REPL evaluates with the type checker's normaliser (which surprises users: an FAQ entry explains it), `:exec` compiles and runs. Commands include `:t`, `:doc`, `:total`, `:di` (debug info: multiplicity, erasable arguments, compiled form, size-change graph), `:set showimplicits`, `:set cg <backend>`, `:c` (compile), the editing commands below, and `:log`. "The Idris2 REPL does not support readline in the interest of keeping dependencies minimal"; the docs recommend `rlwrap`. `idris2 --client ':t plus'` runs one command against a loaded session for scripting.

## 4. Editors: the IDE protocol and LSP

### IDE protocol

`idris2 --ide-mode` (stdin/stdout) or `--ide-mode-socket [host:port]`. Messages are length-prefixed S-expressions with request ids; replies stream intermediate output then `:return`.

```
00002a((:load-file "/home/hannes/empty.idr") 1)          ; (real, docs "The IDE Protocol")
000039(:write-string "Type checking /home/hannes/empty.idr" 1)
000025(:set-prompt "/home/hannes/empty" 1)
000032(:return (:ok "Loaded /home/hannes/empty.idr") 1)
```

Commands: `:load-file`, `:type-of`, `:case-split`, `:add-clause`, `:add-missing`, `:make-with`, `:make-case`, `:make-lemma`, `:proof-search`, `:refine`, `generate-def`, `:docs-for`, `:apropos`, `:metavariables` (all holes with types), `:who-calls`, `:calls-who`, `:browse-namespace`, `:normalise-term`, `:elaborate-term`, `:print-definition`, `:repl-completions`. This is a complete programmatic interface to hole-driven development; it is the obvious substrate for an AI agent driving the type checker ([verification](verification.md#3-interactive-hole-driven-development)).

### LSP and editor modes

`idris-community/idris2-lsp` provides diagnostics, hover (with options for implicits and namespaces), go-to-definition (into other packages if installed with source), completions, and code actions `CaseSplit`, `ExprSearch`, `GenerateDef`, `Intro`, `MakeCase`, `MakeClause`, `MakeLemma`, `MakeWith`, `RefineHole`. It "requires an ipkg file to work correctly", is tested only against the compiler commit in its submodule (pinned to `0f3cee3` when read), and its README admits "Many of the existing functionality still needs to be documented." Install with `pack install-app idris2-lsp`. Vim (`idris2-vim`) and Emacs (`idris2-mode`, now under `idris-community`) modes drive the IDE protocol directly.

Compared with Lean ([Lean tooling](../lean4/tooling.md#editor)): Lean's server is part of the distribution and incremental per command; Idris's LSP is a separate project tracking compiler `main`, and reloading is per module.

## 5. Documentation

`|||` comments before a declaration are stored with it, with `@ name` annotations for parameters; `:doc` shows them; `--mkdoc` generates HTML for a package (module docstrings, and since after v0.8.0 attributes that let external tools link documentation to source). Literate files (`.lidr`, Markdown, Org, and since v0.8.0 Typst and Djot) are supported. The language docs (idris2.readthedocs.io) are a tutorial, a reference that labels some pages "work in progress" and "not always completely up to date" (implementation notes), and a book (*Type-Driven Development with Idris*, Manning 2017, written for Idris 1, with a page of required changes). The community tutorial by Stefan Höck is the most complete modern introduction (linked from "Further Reading"; not read for these pages).

## 6. Formatter, linter, tests

No formatter ships with Idris 2 (the repository has a `lint/` directory for its own CI checks, not a user formatter). Warnings exist for deprecation (`%deprecate`), unexported fixities, ignored `impossible` clauses (after v0.8.0) and `--warnpartial`. The `test` package provides the golden-test runner the compiler uses (990 `expected` files in the compiler's suite at `0f3cee3`).

## 7. Codebase store

None. Source is files and modules; module name must match the file path. No content addressing, no hashing of definitions, no structured store.

## 8. Stability, release cadence and project health (2026-12-20)

| Fact | Value | Source |
| --- | --- | --- |
| Latest release | v0.8.0, "2025 Hallowe'en Release", 31 Oct 2025 | GitHub releases |
| Previous releases | v0.7.0 (22 Dec 2023), v0.6.0, v0.5.1, v0.5.0, v0.4.0 | GitHub releases (older dates not shown on the page) |
| Version scheme | 0.x; TTC binary format versioned separately; "breaking changes" called out per release | CHANGELOG |
| Main branch | Last commit 2026-12-19 at clone time; CHANGELOG_NEXT has ~70 merged unreleased items (coverage fixes, RefC fixes, docs move to MyST/Markdown) | Clone |
| Contributors | 106 names in `CONTRIBUTORS` | Repository |
| Open issues | 659 | GitHub, 2026-12-20 |
| Soundness bugs | 12 open with "safety: proof of false" | GitHub label |
| Leadership | "primarily a research project, led by Edwin Brady at the University of St Andrews" | FAQ |
| Future core | Brady's **Yaffle** ("A core language of quantitative dependent types and an elaborator for an intermediate language, and an API", WITS 2024 talk) is developed in a separate repository, not merged; a secondary source mentions a possible "Idris3" on it | GitHub, WITS 2024 programme, Haskell Discourse |

The stability promise is implicit: 0.x versions, deprecations announced in the changelog (`%nomangle`, old `parameters` syntax, unexported fixities becoming private), and pack collections as the practical way to get a consistent compiler-plus-libraries set.

## 9. AI and agent workflow

Nothing official. The IDE protocol's commands (case split, make lemma, proof search, metavariables, generate definition) are well suited to an agent loop: they return small source edits and typed goals. The error messages are short and located (`file:line:col--line:col`), with source excerpts in recent versions.

---

## Options to take

- **A machine protocol for every interactive command**, versioned separately from the compiler, as the primary interface for editors and agents.
- **Compiler-pinned package collections** (pack) instead of version solving.
- **Golden-file tests of compiler output**, including expected type errors.

## Options to leave

- **An LSP outside the distribution** that must chase compiler `main`.
- **No formatter and no readline in the REPL.**

## Questions it raises

- If definitions are content-addressed, which of the IDE protocol's commands (case split, make lemma) become operations on the store rather than on text?

## Sources

- Idris 2 documentation at `0f3cee3` (https://idris2.readthedocs.io/en/latest/): `reference/packages`, `tutorial/packages`, `tutorial/interactive`, `implementation/ide-protocol`, `reference/documenting`, `reference/literate`, `reference/debugging`, `reference/envvars`, `tutorial/conclusions`, `faq/faq`, `typedd/typedd`.
- Repository at `0f3cee3`: `CHANGELOG.md`, `CHANGELOG_NEXT.md`, `CONTRIBUTORS`, `idris2api.ipkg`, `tests/`, `src/` (line count).
- GitHub releases page, https://github.com/idris-lang/Idris2/releases (release list and dates, read 2026-12-20); issues page counts.
- pack, https://github.com/stefan-hoeck/idris2-pack (README); pack-db status, https://github.com/stefan-hoeck/idris2-pack-db/blob/main/STATUS.md (read 2026-12-20).
- idris2-lsp, https://github.com/idris-community/idris2-lsp (README).
- Yaffle, https://github.com/edwinb/Yaffle (README, one sentence); WITS 2024 programme entry *Yaffle: A New Core for Idris 2*, https://popl24.sigplan.org/details/wits-2024-papers/4/Yaffle-A-New-Core-for-Idris-2 (abstract via search results; talk not watched).
- Haskell Discourse, https://discourse.haskell.org/t/comparing-dependent-haskell-and-idris2/11754 (secondary, "Idris3" remark only).
