# Racket: tooling

Racket's tools are built on the same thing its languages are: binding information in syntax objects. `raco` builds, tests, documents and packages; DrRacket draws arrows from every use to its binding through macro expansions, for any `#lang` that preserves syntax properties; racket-langserver exposes the same analysis over LSP; Scribble documentation is itself a Racket program whose identifiers link to their definitions. The project's culture is strong backwards compatibility, recently tested by a signing-key compromise. Back to [overview](overview.md).

Snippets are **(real)** when copied or lightly abridged from a cited source, **(sketch)** when written for this page and not run.

---

## 1. `raco`: build, test, package

`raco` is the command-line hub: `raco make` (compile modules and dependencies to `compiled/*.zo`), `raco setup` (build installed collections and docs), `raco test` (run `test` submodules), `raco pkg` (install/update packages from the catalog at pkgs.racket-lang.org or git), `raco exe`/`raco distribute` (standalone executables), `raco doc`, `raco decompile`. Recent additions: `raco setup --doc-markdown` generates Markdown documentation (9.3); `raco pkg install` gained `--adjacent-deps`, `--destdir`, `--attach` (9.3); `raco pkg migrate` copies packages from a previous version (release notes).

Dependencies are per module: a module's `.zo` is recompiled when its source or a dependency's compiled form changes (SHA-1 checksums in `.dep` files; not re-verified for this page). There is no content-addressed store of definitions.

## 2. Packages

The package catalog lists packages by name, git source and checksum, with a build server that compiles and tests every package against the current release (the Rosette and RacketScript entries on [pkgs.racket-lang.org](https://pkgs.racket-lang.org/) show "last updated", build and test status). Packages declare dependencies in `info.rkt`; versions are mostly coordinated by "don't break compatibility" rather than semver ranges.

## 3. DrRacket, Check Syntax and the macro stepper

DrRacket (formerly DrScheme) is the IDE that the project grew from. Its *Check Syntax* expands a module and uses binding information plus the `'origin`, `'disappeared-use` and `'disappeared-binding` properties that macros leave behind to draw an arrow from each use to its binding, rename consistently, and jump to definitions, "even complex ones and those used to make new languages" (racket-lang.org). Version history: 9.0 made Check Syntax track identifiers "more deeply nested in the 'origin' field"; 9.1 drew curved arrows; 9.3 disabled errortrace annotations in background expansion "for faster syntax checking". The macro stepper shows expansion step by step with scope coloring ([metaprogramming §13](metaprogramming.md#13-debugging-macros)). A language advertises its own colorer, indenter and toolbar buttons through `get-info` ([metaprogramming §7.3](metaprogramming.md#73-readers-lang-chooses-the-parser-too)), so DrRacket supports Scribble, Rhombus and the teaching languages without hard-coding them.

## 4. Editors and the language server

racket-langserver "seeks to use DrRacket's public APIs to provide functionality that mimics DrRacket's code tools as closely as possible": completion, definition, hover, signature help, references, highlights, rename, code actions, diagnostics, symbols, semantic tokens, formatting and inlay hints (Racket and Typed Racket only), with reduced support for Rhombus and Scribble; it declares compatibility with Racket 7.6 to 9.2 ([README](https://github.com/jeapostrophe/racket-langserver), via summary). Magic Racket (VS Code), racket-mode (Emacs, including `racket-hash-lang-mode` for non-S-expression languages) and Vim integrations exist (racket-lang.org; Guide, "Command-Line Tools and Your Editor").

## 5. Scribble: documentation as programs

`#lang scribble/manual` is a Racket language with an `@`-expression reader, so a document is a module whose body builds a document value; `@racket[map]` in prose is a *linked identifier*, resolved by binding (via `for-label` imports), not by name. **(real, Guide §17.3.5)**

```racket
#lang scribble/base
@(define (get-name) "Self-Describing Document")
@title[(get-name)]
The title of this document is ``@(get-name).''
```

Examples in the manuals are evaluated when the docs are built, so the outputs shown on this research's pages (`(real)` snippets with `>` prompts) are recorded program output. All Racket documentation, including this research's sources, is Scribble. 9.1 let documentation navigation be specialized per language family (used by Rhombus); 9.3 can emit Markdown.

## 6. Debugging, profiling and inspection

`errortrace` adds precise stack traces (on by default in DrRacket, at a cost: Guide §19.1); the profiler, the futures visualizer (also for parallel threads), `raco decompile` (machine code, or S-expressions via 9.0's `decompile-linklet`), GC logging (`-W debug@GC`), `dump-memory-stats`, Rosette's `raco symprofile`.

## 7. Stability policy and culture

Racket's releases come roughly every three months (9.0 Nov 2025, 9.1 Feb 2026, 9.2 May 2026, 9.3 Aug 2026). Changes that may break code are announced explicitly: 9.2's `match` non-linear pattern fix and Typed Racket's `asin`/`acos` types each "could cause existing code to fail". Parallel threads were added as an opt-in argument to `thread` "to maintain backwards compatibility" ([parallel threads post](https://blog.racket-lang.org/2025/11/parallel-threads.html)). The set-of-scopes expander switch is the model of a large change: 43 of 7,501 modules broke and were fixed before release (POPL 2016 §5.1). BC is still maintained after CS became the only distributed build.

### The 2026 infrastructure compromise

On or before 2026-08-10, a macOS machine at Northwestern that built and hosted snapshots was compromised to run a crypto miner. The project found "no evidence that the attackers did anything other than install a crypto miner" and "no changes were made to any Racket installers or package catalogs", but the machine had access to the Apple and Windows signing keys, so all keys were regenerated and binaries re-signed; macOS users of 8.12 through 9.3 were advised to reinstall before the old Apple certificate is revoked at the end of the semester. Snapshot and release signing are now separated ([announcement, 2026-10-13](https://blog.racket-lang.org/2026/10/infrastructure-compromise.html)).

## 8. AI and agents

The Rhombus 1.0 FAQ reports that "as of May 2026 ... coding agents are pretty good at writing idiomatic Rhombus code", and one shipped Rhombus package (the HTML 5 parser) was "AI-implemented following the HTML 5 specification". Nothing else agent-specific was found in the Racket tooling.

## Options this suggests

| Option | Cost |
| --- | --- |
| Every macro and language preserves binding provenance (`'origin`, disappeared uses) so one IDE analysis works for all DSLs | Macro authors must cooperate; the language must define these properties |
| Languages answer tool queries (`get-info`) for coloring, indentation, buttons | A tool protocol to version |
| Documentation as a language whose references are bindings, with evaluated examples | Docs build runs code |
| Explicit "could cause existing code to fail" lines in every release note | Discipline |

## Sources

All fetched 2026-12-20.

- [racket-lang.org](https://racket-lang.org/) front page; release notes [9.0](https://blog.racket-lang.org/2025/11/racket-v9-0.html), [9.1](https://blog.racket-lang.org/2026/02/racket-v9-1.html), [9.2](https://blog.racket-lang.org/2026/05/racket-v9-2.html), [9.3](https://blog.racket-lang.org/2026/08/racket-v9-3.html); [Racket Infrastructure Compromise](https://blog.racket-lang.org/2026/10/infrastructure-compromise.html); [download page](https://download.racket-lang.org/).
- Racket Guide [17.3.5 Source-Handling Configuration](https://docs.racket-lang.org/guide/language-get-info.html), [19.1 Performance in DrRacket](https://docs.racket-lang.org/guide/performance.html), [Command-Line Tools and Your Editor](https://docs.racket-lang.org/guide/other-editors.html) (table of contents only).
- [racket-langserver README](https://github.com/jeapostrophe/racket-langserver) (via WebFetch summary).
- [Macro debugger docs](https://docs.racket-lang.org/macro-debugger/index.html).
- Flatt, *Binding as Sets of Scopes*, POPL 2016, §5.1.

Not read: the raco, pkg and Scribble manuals in full; DrRacket's manual; the `.dep` file format (the SHA-1 claim is from memory and marked unverified).
